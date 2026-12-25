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
import { FULL_DARK_PDF_FILTER, isBrightDocumentCanvas } from '@/lib/fullDarkView';
import { useUIStore } from '@/stores/uiStore';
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

function drawSurfaceToCanvas(canvas: HTMLCanvasElement, surface: PdfCachedSurface): boolean {
  const sw = 'width' in surface ? surface.width : 0;
  const sh = 'height' in surface ? surface.height : 0;
  if (!sw || !sh) return false;
  const ctx = canvas.getContext('2d');
  if (!ctx) return false;
  try {
    canvas.width = sw;
    canvas.height = sh;
    ctx.clearRect(0, 0, sw, sh);
    ctx.drawImage(surface, 0, 0, sw, sh);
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
): Promise<PdfRenderCacheEntry> {
  const width = Math.max(1, canvas.width);
  const height = Math.max(1, canvas.height);
  const bytes = width * height * 4;
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(canvas);
      canvas.width = 0;
      canvas.height = 0;
      return { pageNumber, bitmap, width, height, scale, rotation, bytes };
    } catch {
      // Fallback to keeping offscreen canvas in cache if createImageBitmap fails
    }
  }
  return { pageNumber, bitmap: canvas, width, height, scale, rotation, bytes };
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
  signal?: AbortSignal;
}): Promise<boolean> {
  const { pdfDocument, docKey, pageNumber, scale, rotation, isCompactOrTouch, lowRam, canvas, signal } =
    options;
  const cache = getPdfRenderCache(docKey, lowRam);
  const page: PDFPageProxy = await pdfDocument.getPage(pageNumber);
  if (signal?.aborted) return false;

  const effectiveRotation = (((page.rotate ?? 0) + rotation) % 360 + 360) % 360;
  const base = page.getViewport({ scale: 1, rotation: effectiveRotation });
  const backingScale = resolveCanvasBackingScale(
    resolveMobileSafeDpr(
      typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1,
      isCompactOrTouch,
      2,
    ),
    scale,
    base.width,
    base.height,
    1,
    lowRam
      ? MAX_LOW_RAM_ACTIVE_CANVAS_PIXELS
      : isCompactOrTouch
        ? MAX_MOBILE_ACTIVE_CANVAS_PIXELS
        : MAX_ACTIVE_CANVAS_PIXELS,
  );

  // Consume any matching prefetched bitmap straight onto the mounted DOM canvas
  // and release the duplicate ImageBitmap copy so Chromium never double-stores
  // the same full-res PDF page in GPU memory.
  const cacheHit = cache.peek(pageNumber);
  if (
    cacheHit &&
    cacheHit.rotation === effectiveRotation &&
    Math.abs(cacheHit.scale - backingScale) < 1e-4
  ) {
    const drew = drawSurfaceToCanvas(canvas, cacheHit.bitmap);
    if (drew) {
      cache.delete(pageNumber);
      return true;
    }
  }

  // Render double-buffered offscreen so the existing DOM canvas stays sharp
  // throughout zoom/scale changes with zero blank frame flashes.
  const nextCanvas = document.createElement('canvas');
  const ctx = nextCanvas.getContext('2d');
  if (!ctx) return false;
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
        return false;
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }
    await renderTask.promise;
    if (signal?.aborted) return false;
    const drew = drawSurfaceToCanvas(canvas, nextCanvas);
    if (drew) {
      // Remove any stale lower-zoom cache entry for this page once the fresh
      // native-DPR frame is safely painted on the DOM canvas.
      cache.delete(pageNumber);
    }
    return drew;
  } finally {
    signal?.removeEventListener('abort', onAbort);
    nextCanvas.width = 0;
    nextCanvas.height = 0;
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
  const backingScale = resolveCanvasBackingScale(
    resolveMobileSafeDpr(
      typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1,
      isCompactOrTouch,
      2,
    ),
    scale,
    base.width,
    base.height,
    1,
    lowRam
      ? MAX_LOW_RAM_ACTIVE_CANVAS_PIXELS
      : isCompactOrTouch
        ? MAX_MOBILE_ACTIVE_CANVAS_PIXELS
        : MAX_ACTIVE_CANVAS_PIXELS,
  );

  if (
    cacheHit &&
    cacheHit.rotation === effectiveRotation &&
    Math.abs(cacheHit.scale - backingScale) < 1e-4
  ) {
    return cacheHit;
  }

  const renderKey = `${docKey}:${pageNumber}:${backingScale.toFixed(4)}:${effectiveRotation}`;
  return await getOrStartPdfPageRender(
    renderKey,
    async (canCancel) => {
      const nextCanvas = document.createElement('canvas');
      const ctx = nextCanvas.getContext('2d');
      if (!ctx) return null;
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
              // Never cancel if another mount or lookahead still retains this render!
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
        const entry = await surfaceToCachedEntry(
          nextCanvas,
          pageNumber,
          backingScale,
          effectiveRotation,
        );
        ownedByCache = entry.bitmap === nextCanvas;
        const stored = cache.set(pageNumber, entry);
        // Never return a disposed ImageBitmap if cache.set rejected an oversized entry.
        if (!stored) return cache.peek(pageNumber) ?? null;
        return cache.peek(pageNumber) ?? entry;
      } finally {
        if (!ownedByCache) {
          nextCanvas.width = 0;
          nextCanvas.height = 0;
        }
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
}

export const PdfPageRenderer = React.memo(function PdfPageRenderer({
  pdfDocument,
  pageNumber,
  scale,
  rotation = 0,
  cacheKey,
  onNavigatePage,
  interactiveLinks = true,
}: PdfPageRendererProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fullDarkView = useFullDarkView();
  const lowRam = isLowRamDevice();
  const isCompactOrTouch = useIsMobileViewport(1023) || useHasTouchInput() || lowRam;
  const [brightDocument, setBrightDocument] = useState(false);
  const [rendered, setRendered] = useState(false);
  const [links, setLinks] = useState<PdfLinkAnnotationItem[]>([]);
  useLayoutEffect(() => {
    if (fullDarkView && canvasRef.current) {
      setBrightDocument(isBrightDocumentCanvas(canvasRef.current));
    }
  }, [fullDarkView]);
  const textLayerRef = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<Error | null>(null);

  const docKey = resolvePdfDocCacheKey(pdfDocument, cacheKey);

  // 0 ms synchronous paint from full-res cache on mount/page/rotation/scale changes.
  // Never overwrite an already-painted sharp frame with a tiny sidebar thumbnail.
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const cache = getPdfRenderCache(docKey, lowRam);
    const cached = cache.get(pageNumber);
    if (cached && drawSurfaceToCanvas(canvas, cached.bitmap)) {
      setRendered(true);
      const ui = useUIStore.getState();
      if (ui.theme === 'dark' && ui.fullDarkView && !ui.isPrinting) {
        setBrightDocument(isBrightDocumentCanvas(canvas));
      }
      return;
    }
    if (canvas.width === 0 || canvas.height === 0) {
      const thumb = getPdfThumbnailSnapshot(docKey, pageNumber);
      if (thumb && drawSurfaceToCanvas(canvas, thumb)) {
        setRendered(true);
      }
    }
  }, [docKey, lowRam, pageNumber, rotation, scale]);

  // Zero backing canvas strictly on unmount or when switching document/page,
  // never during zoom/scale changes (which previously left blank dark frames).
  useEffect(() => {
    return () => {
      const canvas = canvasRef.current;
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
    };
  }, [docKey, pageNumber]);

  useEffect(() => {
    let isMounted = true;
    let textLayer: TextLayer | null = null;
    const abortController = new AbortController();
    setError(null);
    setLinks([]);

    (async () => {
      try {
        const canvas = canvasRef.current;
        if (!canvas || !isMounted) return;
        const drew = await renderPdfPageToCanvas({
          pdfDocument,
          docKey,
          pageNumber,
          scale,
          rotation,
          isCompactOrTouch,
          lowRam,
          canvas,
          signal: abortController.signal,
        });
        if (!isMounted || !canvasRef.current) return;
        if (drew) {
          setRendered(true);
          const ui = useUIStore.getState();
          if (ui.theme === 'dark' && ui.fullDarkView && !ui.isPrinting) {
            setBrightDocument(isBrightDocumentCanvas(canvasRef.current));
          }
        }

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
          console.error('[PdfPageRenderer] Render error:', err);
          setError(err instanceof Error ? err : new Error(String(err)));
        }
      }
    })();

    return () => {
      isMounted = false;
      abortController.abort();
      textLayer?.cancel();
    };
  }, [pdfDocument, docKey, pageNumber, rotation, scale, isCompactOrTouch, lowRam]);

  if (error) return <div className="panvas-pdf-page-error">Failed to render page {pageNumber}</div>;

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
        style={{ filter: fullDarkView && brightDocument ? FULL_DARK_PDF_FILTER : undefined }}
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
