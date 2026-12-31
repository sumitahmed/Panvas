import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import { TextLayer } from 'pdfjs-dist';
import 'pdfjs-dist/web/pdf_viewer.css';
import {
  isLowRamDevice,
  MAX_ACTIVE_CANVAS_PIXELS,
  MAX_LOW_RAM_ACTIVE_CANVAS_PIXELS,
  MAX_MOBILE_ACTIVE_CANVAS_PIXELS,
  resolveCanvasBackingScale,
  resolveMobileSafeDpr,
} from '@/components/notebook/engine/ViewportManager';
import { useFullDarkView } from '@/hooks/useFullDarkView';
import { useHasTouchInput } from '@/hooks/useHasTouchInput';
import { useIsMobileViewport } from '@/hooks/useIsMobileViewport';
import {
  FULL_DARK_PDF_FILTER,
  getCachedDocumentBrightness,
  isBrightDocumentCanvasAsync,
  setCachedDocumentBrightness,
} from '@/lib/fullDarkView';
import { extractPdfPageLinks, type PdfLinkAnnotationItem } from './pdfLinksAndOutline';
import { PdfLinkLayer } from './PdfLinkLayer';
import {
  getOrStartPdfPageRender,
  getPdfRenderCache,
  getPdfThumbnailSnapshot,
  type PdfCachedSurface,
  type PdfRenderCacheEntry,
} from './pdfRenderCache';

export const isPdfCancel = (err: unknown) =>
  Boolean(
    err &&
      typeof err === 'object' &&
      (/^(RenderingCancelledException|AbortException|PromiseCancelledException)$/.test(
        String((err as { name?: unknown }).name ?? ''),
      ) ||
        /cancel|destroy|abort/i.test(String((err as { message?: unknown }).message ?? ''))),
  );

const docInstanceIds = new WeakMap<PDFDocumentProxy, number>();
let nextDocInstanceId = 1;

export function resolvePdfDocCacheKey(
  pdfDocument: PDFDocumentProxy | null | undefined,
  explicitKey?: string,
): string {
  if (explicitKey) return explicitKey;
  if (!pdfDocument) return 'default';
  let id = docInstanceIds.get(pdfDocument);
  if (!id) {
    id = nextDocInstanceId++;
    docInstanceIds.set(pdfDocument, id);
  }
  return `pdf-doc-${id}`;
}

// Serialize double-buffered offscreen nextCanvas allocations across mounted PDF
// pages so zoom settles keep at most one extra full-resolution backing buffer
// alive at a time instead of three simultaneously.
let pdfRenderSlotBusy = false;
const pdfRenderSlotQueue: Array<{ priority: number; resolve: () => void }> = [];

async function acquirePdfRenderSlot(priority: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return false;
  if (!pdfRenderSlotBusy) {
    pdfRenderSlotBusy = true;
    return true;
  }
  return new Promise<boolean>((resolve) => {
    const entry = {
      priority,
      resolve: () => {
        signal?.removeEventListener('abort', onAbort);
        resolve(!signal?.aborted);
      },
    };
    const onAbort = () => {
      const idx = pdfRenderSlotQueue.indexOf(entry);
      if (idx !== -1) pdfRenderSlotQueue.splice(idx, 1);
      resolve(false);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    let insertAt = pdfRenderSlotQueue.length;
    for (let i = 0; i < pdfRenderSlotQueue.length; i += 1) {
      if (priority > pdfRenderSlotQueue[i].priority) {
        insertAt = i;
        break;
      }
    }
    pdfRenderSlotQueue.splice(insertAt, 0, entry);
  });
}

function releasePdfRenderSlot(): void {
  const next = pdfRenderSlotQueue.shift();
  if (next) {
    next.resolve();
  } else {
    pdfRenderSlotBusy = false;
  }
}

export function resolvePdfBackingScale(
  baseWidth: number,
  baseHeight: number,
  scale: number,
  isCompactOrTouch: boolean,
  lowRam: boolean,
): number {
  const rawDpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
  const safeDpr = Math.min(resolveMobileSafeDpr(rawDpr, isCompactOrTouch, 2), isCompactOrTouch ? 2 : 3);
  return resolveCanvasBackingScale(
    safeDpr,
    scale,
    baseWidth,
    baseHeight,
    1,
    lowRam
      ? MAX_LOW_RAM_ACTIVE_CANVAS_PIXELS
      : isCompactOrTouch
        ? MAX_MOBILE_ACTIVE_CANVAS_PIXELS
        : MAX_ACTIVE_CANVAS_PIXELS,
  );
}

function drawSurfaceToCanvas(
  canvas: HTMLCanvasElement,
  surface: PdfCachedSurface,
  applyDarkFilter = false,
): boolean {
  const sw = 'width' in surface ? surface.width : 0;
  const sh = 'height' in surface ? surface.height : 0;
  if (!sw || !sh) return false;
  const ctx = canvas.getContext('2d');
  if (!ctx) return false;
  try {
    canvas.width = sw;
    canvas.height = sh;
    ctx.save();
    ctx.clearRect(0, 0, sw, sh);
    if (applyDarkFilter && 'filter' in ctx) {
      ctx.filter = FULL_DARK_PDF_FILTER;
    }
    ctx.drawImage(surface, 0, 0, sw, sh);
    ctx.restore();
    return true;
  } catch {
    return false;
  }
}

async function surfaceToCachedEntry(
  canvas: HTMLCanvasElement,
  pageNumber: number,
  scale: number,
  rotation: number,
  darkFiltered = false,
): Promise<PdfRenderCacheEntry> {
  const width = Math.max(1, canvas.width);
  const height = Math.max(1, canvas.height);
  const bytes = width * height * 4;
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(canvas);
      canvas.width = 0;
      canvas.height = 0;
      return { pageNumber, bitmap, width, height, scale, rotation, bytes, darkFiltered };
    } catch {
      // Fallback to keeping offscreen canvas in cache if createImageBitmap fails
    }
  }
  return { pageNumber, bitmap: canvas, width, height, scale, rotation, bytes, darkFiltered };
}

export async function renderPdfPageToCanvas(options: {
  pdfDocument: PDFDocumentProxy;
  docKey: string;
  pageNumber: number;
  scale: number;
  rotation: number;
  isCompactOrTouch: boolean;
  lowRam: boolean;
  canvas: HTMLCanvasElement;
  fullDarkView?: boolean;
  priority?: number;
  signal?: AbortSignal;
}): Promise<{ drew: boolean; isBright: boolean; darkBaked: boolean }> {
  const {
    pdfDocument,
    docKey,
    pageNumber,
    scale,
    rotation,
    isCompactOrTouch,
    lowRam,
    canvas,
    fullDarkView = false,
    priority = 1,
    signal,
  } = options;
  const cache = getPdfRenderCache(docKey, lowRam);
  const page: PDFPageProxy = await pdfDocument.getPage(pageNumber);
  if (signal?.aborted) return { drew: false, isBright: false, darkBaked: false };

  const effectiveRotation = (((page.rotate ?? 0) + rotation) % 360 + 360) % 360;
  const base = page.getViewport({ scale: 1, rotation: effectiveRotation });
  const backingScale = resolvePdfBackingScale(base.width, base.height, scale, isCompactOrTouch, lowRam);

  const cachedBright = getCachedDocumentBrightness(docKey, pageNumber);
  const wantDarkBaked = Boolean(fullDarkView && cachedBright === true);

  // Consume any matching prefetched bitmap straight onto the mounted DOM canvas
  // and release the duplicate ImageBitmap copy so Chromium never double-stores
  // the same full-res PDF page in GPU memory.
  const cacheHit = cache.peek(pageNumber);
  if (
    cacheHit &&
    cacheHit.rotation === effectiveRotation &&
    Math.abs(cacheHit.scale - backingScale) < 1e-4 &&
    (!fullDarkView || cachedBright !== undefined)
  ) {
    const cachedIsDark = Boolean(cacheHit.darkFiltered);
    // If cached bitmap is raw (unfiltered), we can bake dark filter directly
    // while drawing onto the DOM canvas; if already dark-baked, only use when
    // we also want dark-baked.
    if (!cachedIsDark || wantDarkBaked) {
      const applyFilter = wantDarkBaked && !cachedIsDark;
      const drew = drawSurfaceToCanvas(canvas, cacheHit.bitmap, applyFilter);
      if (drew) {
        cache.delete(pageNumber);
        return { drew: true, isBright: Boolean(cachedBright), darkBaked: wantDarkBaked };
      }
    }
  }

  const acquired = await acquirePdfRenderSlot(priority, signal);
  if (!acquired) return { drew: false, isBright: cachedBright ?? false, darkBaked: false };

  // Render double-buffered offscreen so the existing DOM canvas stays sharp
  // throughout zoom/scale/theme changes with zero blank frame flashes.
  const nextCanvas = document.createElement('canvas');
  const ctx = nextCanvas.getContext('2d');
  if (!ctx) {
    releasePdfRenderSlot();
    return { drew: false, isBright: cachedBright ?? false, darkBaked: false };
  }
  let renderTask: { promise: Promise<unknown>; cancel: () => void } | null = null;
  const onAbort = () => {
    try {
      renderTask?.cancel();
    } catch {
      /* ignore */
    }
  };
  try {
    const renderViewport = page.getViewport({
      scale: backingScale,
      rotation: effectiveRotation,
    });
    nextCanvas.width = Math.max(1, Math.floor(renderViewport.width));
    nextCanvas.height = Math.max(1, Math.floor(renderViewport.height));
    renderTask = page.render({ canvasContext: ctx, viewport: renderViewport });
    if (signal) {
      if (signal.aborted) {
        onAbort();
        return { drew: false, isBright: cachedBright ?? false, darkBaked: false };
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }
    await renderTask.promise;
    if (signal?.aborted) return { drew: false, isBright: cachedBright ?? false, darkBaked: false };

    // Compute brightness asynchronously strictly once per (docKey, pageNumber)
    // and only when Full Dark View is active, offloading GPU downsample via
    // createImageBitmap so large GPU PDF canvases never stall the main thread.
    let isBright = getCachedDocumentBrightness(docKey, pageNumber) ?? false;
    if (fullDarkView && getCachedDocumentBrightness(docKey, pageNumber) === undefined) {
      isBright = await isBrightDocumentCanvasAsync(nextCanvas);
      if (signal?.aborted) return { drew: false, isBright: false, darkBaked: false };
      setCachedDocumentBrightness(docKey, pageNumber, isBright);
    }

    const darkBaked = Boolean(fullDarkView && isBright);
    const drew = drawSurfaceToCanvas(canvas, nextCanvas, darkBaked);
    if (drew) {
      cache.delete(pageNumber);
    }
    return { drew, isBright, darkBaked };
  } finally {
    signal?.removeEventListener('abort', onAbort);
    nextCanvas.width = 0;
    nextCanvas.height = 0;
    releasePdfRenderSlot();
  }
}

export async function renderPdfPageToCache(options: {
  pdfDocument: PDFDocumentProxy;
  docKey: string;
  pageNumber: number;
  scale: number;
  rotation: number;
  isCompactOrTouch: boolean;
  lowRam: boolean;
  signal?: AbortSignal;
}): Promise<PdfRenderCacheEntry | null> {
  const { pdfDocument, docKey, pageNumber, scale, rotation, isCompactOrTouch, lowRam, signal } =
    options;
  const cache = getPdfRenderCache(docKey, lowRam);
  const cacheHit = cache.get(pageNumber);

  const page: PDFPageProxy = await pdfDocument.getPage(pageNumber);
  if (signal?.aborted) return null;

  const effectiveRotation = (((page.rotate ?? 0) + rotation) % 360 + 360) % 360;
  const base = page.getViewport({ scale: 1, rotation: effectiveRotation });
  const backingScale = resolvePdfBackingScale(base.width, base.height, scale, isCompactOrTouch, lowRam);

  if (
    cacheHit &&
    !cacheHit.darkFiltered &&
    cacheHit.rotation === effectiveRotation &&
    Math.abs(cacheHit.scale - backingScale) < 1e-4
  ) {
    return cacheHit;
  }

  // Pre-check byte cap BEFORE rendering so >48 MiB pages are never rendered
  // and immediately discarded by PdfRenderCache.set().
  const estimatedWidth = Math.max(1, Math.floor(base.width * backingScale));
  const estimatedHeight = Math.max(1, Math.floor(base.height * backingScale));
  const estimatedBytes = estimatedWidth * estimatedHeight * 4;
  if (estimatedBytes > cache.stats().maxBytes) {
    return null;
  }

  const renderKey = `${docKey}:${pageNumber}:${backingScale.toFixed(4)}:${effectiveRotation}`;
  return await getOrStartPdfPageRender(
    renderKey,
    async (canCancel) => {
      const acquired = await acquirePdfRenderSlot(0, signal);
      if (!acquired) return null;
      const nextCanvas = document.createElement('canvas');
      const ctx = nextCanvas.getContext('2d');
      if (!ctx) {
        releasePdfRenderSlot();
        return null;
      }
      let renderTask: { promise: Promise<unknown>; cancel: () => void } | null = null;
      let ownedByCache = false;
      try {
        const renderViewport = page.getViewport({
          scale: backingScale,
          rotation: effectiveRotation,
        });
        nextCanvas.width = Math.max(1, Math.floor(renderViewport.width));
        nextCanvas.height = Math.max(1, Math.floor(renderViewport.height));
        renderTask = page.render({ canvasContext: ctx, viewport: renderViewport });
        if (signal) {
          signal.addEventListener(
            'abort',
            () => {
              queueMicrotask(() => {
                if (canCancel()) {
                  try {
                    renderTask?.cancel();
                  } catch {
                    /* ignore */
                  }
                }
              });
            },
            { once: true },
          );
        }
        await renderTask.promise;
        if (getCachedDocumentBrightness(docKey, pageNumber) === undefined) {
          const isBright = await isBrightDocumentCanvasAsync(nextCanvas);
          if (signal?.aborted) return null;
          setCachedDocumentBrightness(docKey, pageNumber, isBright);
        }
        const entry = await surfaceToCachedEntry(
          nextCanvas,
          pageNumber,
          backingScale,
          effectiveRotation,
          false,
        );
        ownedByCache = entry.bitmap === nextCanvas;
        const stored = cache.set(pageNumber, entry);
        if (!stored) return cache.peek(pageNumber) ?? null;
        return cache.peek(pageNumber) ?? entry;
      } finally {
        if (!ownedByCache) {
          nextCanvas.width = 0;
          nextCanvas.height = 0;
        }
        releasePdfRenderSlot();
      }
    },
    signal,
  );
}

export interface PdfPageRendererProps {
  pdfDocument: PDFDocumentProxy;
  pageNumber: number;
  scale: number;
  rotation?: number;
  cacheKey?: string;
  onNavigatePage?: (pageNumber: number) => void;
  interactiveLinks?: boolean;
  isActivePage?: boolean;
}

export const PdfPageRenderer = React.memo(function PdfPageRenderer({
  pdfDocument,
  pageNumber,
  scale,
  rotation = 0,
  cacheKey,
  onNavigatePage,
  interactiveLinks = true,
  isActivePage = false,
}: PdfPageRendererProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fullDarkView = useFullDarkView();
  const lowRam = isLowRamDevice();
  // Always call both hooks unconditionally so resizing across 1023px never triggers React error #311.
  const isCompactViewport = useIsMobileViewport(1023);
  const hasTouchInput = useHasTouchInput();
  const isCompactOrTouch = isCompactViewport || hasTouchInput || lowRam;
  const docKey = resolvePdfDocCacheKey(pdfDocument, cacheKey);
  const [brightDocument, setBrightDocument] = useState<boolean>(
    () => getCachedDocumentBrightness(docKey, pageNumber) ?? false,
  );
  const [darkBaked, setDarkBaked] = useState(false);
  const [rendered, setRendered] = useState(false);
  const [links, setLinks] = useState<PdfLinkAnnotationItem[]>([]);
  const textLayerRef = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<Error | null>(null);

  // 0 ms synchronous paint on mount ONLY when canvas is empty (width === 0).
  // Never overwrite an already-sharp DOM canvas with a lower-zoom cache hit or
  // tiny thumbnail during zoom/theme updates.
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || (canvas.width > 0 && canvas.height > 0)) return;
    const cache = getPdfRenderCache(docKey, lowRam);
    const cached = cache.get(pageNumber);
    const cachedBright = getCachedDocumentBrightness(docKey, pageNumber);
    if (cached && (!cached.darkFiltered || (fullDarkView && cachedBright === true))) {
      const applyFilter = Boolean(fullDarkView && cachedBright === true && !cached.darkFiltered);
      if (drawSurfaceToCanvas(canvas, cached.bitmap, applyFilter)) {
        setRendered(true);
        if (cachedBright !== undefined) setBrightDocument(cachedBright);
        setDarkBaked(Boolean(cached.darkFiltered || applyFilter));
        return;
      }
    }
    const thumb = getPdfThumbnailSnapshot(docKey, pageNumber);
    if (thumb) {
      const applyFilter = Boolean(fullDarkView && cachedBright === true);
      if (drawSurfaceToCanvas(canvas, thumb, applyFilter)) {
        setRendered(true);
        if (cachedBright !== undefined) setBrightDocument(cachedBright);
        setDarkBaked(applyFilter);
      }
    }
  }, [docKey, fullDarkView, lowRam, pageNumber]);

  // Zero backing canvas strictly on unmount or when switching document/page,
  // never during zoom/scale/theme changes.
  useEffect(() => {
    return () => {
      const canvas = canvasRef.current;
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
    };
  }, [docKey, pageNumber]);

  // Raster render effect: re-runs on page/rotation/scale/fullDarkView so dark
  // filter is baked once into the canvas backing store with zero CSS filter pass.
  useEffect(() => {
    let isMounted = true;
    const abortController = new AbortController();
    setError(null);

    (async () => {
      try {
        const canvas = canvasRef.current;
        if (!canvas || !isMounted) return;
        const result = await renderPdfPageToCanvas({
          pdfDocument,
          docKey,
          pageNumber,
          scale,
          rotation,
          isCompactOrTouch,
          lowRam,
          canvas,
          fullDarkView,
          priority: isActivePage ? 2 : 1,
          signal: abortController.signal,
        });
        if (!isMounted || !canvasRef.current) return;
        if (result.drew) {
          setRendered(true);
          setBrightDocument(result.isBright);
          setDarkBaked(result.darkBaked);
        }
      } catch (err: unknown) {
        if (isMounted && !isPdfCancel(err)) {
          console.error('[PdfPageRenderer] Render error:', err);
          setError(err instanceof Error ? err : new Error(String(err)));
        }
      }
    })();

    return () => {
      isMounted = false;
      abortController.abort();
    };
  }, [pdfDocument, docKey, pageNumber, rotation, scale, isCompactOrTouch, lowRam, fullDarkView, isActivePage]);

  // Text layer and link annotations do not depend on fullDarkView, so toggling
  // Full Dark View never rebuilds the PDF text layer DOM.
  useEffect(() => {
    let isMounted = true;
    let textLayer: TextLayer | null = null;
    setLinks([]);

    (async () => {
      try {
        const page = await pdfDocument.getPage(pageNumber);
        if (!isMounted) return;
        const effectiveRotation = (((page.rotate ?? 0) + rotation) % 360 + 360) % 360;
        const base = page.getViewport({ scale: 1, rotation: effectiveRotation });
        const viewport = page.getViewport({ scale, rotation: effectiveRotation });

        if (typeof page.getAnnotations === 'function') {
          try {
            const annotations = await page.getAnnotations();
            if (isMounted) setLinks(extractPdfPageLinks(annotations, base));
          } catch (annErr) {
            if (isMounted && !isPdfCancel(annErr)) setLinks([]);
          }
        }

        const textDiv = textLayerRef.current;
        if (textDiv && isMounted) {
          textDiv.innerHTML = '';
          const textContentSource = await page.getTextContent();
          if (!isMounted) return;
          textLayer = new TextLayer({ textContentSource, container: textDiv, viewport });
          await textLayer.render();
        }
      } catch (err: unknown) {
        if (isMounted && !isPdfCancel(err)) {
          console.error('[PdfPageRenderer] TextLayer error:', err);
        }
      }
    })();

    return () => {
      isMounted = false;
      textLayer?.cancel();
    };
  }, [pdfDocument, pageNumber, rotation, scale]);

  if (error) return <div className="panvas-pdf-page-error">Failed to render page {pageNumber}</div>;

  // CSS filter is applied ONLY as a brief fallback if fullDarkView just flipped
  // before the baked double-buffer swap finishes — steady-state CSS filter is
  // always undefined so Chromium Viz allocates ZERO intermediate filter textures.
  const needsFallbackCssFilter = fullDarkView && brightDocument && !darkBaked;

  return (
    <div className="relative w-full h-full">
      {!rendered && (
        <div className="panvas-pdf-page-loading" aria-hidden="true">
          <div className="panvas-pdf-spinner" />
        </div>
      )}
      <canvas
        ref={canvasRef}
        className="panvas-pdf-raster-canvas"
        data-pdf-raster
        data-rendered={rendered ? 'true' : 'false'}
        data-bright-document={brightDocument}
        data-dark-baked={darkBaked ? 'true' : 'false'}
        style={{ filter: needsFallbackCssFilter ? FULL_DARK_PDF_FILTER : undefined }}
        dir="ltr"
      />
      <div
        ref={textLayerRef}
        className="textLayer panvas-pdf-text-layer"
        style={{ '--scale-factor': scale } as React.CSSProperties}
      />
      <PdfLinkLayer
        links={links}
        scale={scale}
        interactive={interactiveLinks}
        pdfDocument={pdfDocument}
        onNavigatePage={onNavigatePage}
      />
    </div>
  );
});
