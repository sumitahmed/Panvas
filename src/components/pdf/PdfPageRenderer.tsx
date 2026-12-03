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
  canvas.width = sw;
  canvas.height = sh;
  ctx.clearRect(0, 0, sw, sh);
  ctx.drawImage(surface, 0, 0, sw, sh);
  return true;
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
  if (signal?.aborted) {
    try {
      page.cleanup();
    } catch {
      /* ignore */
    }
    return null;
  }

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
    try {
      page.cleanup();
    } catch {
      /* ignore */
    }
    return cacheHit;
  }

  const renderKey = `${docKey}:${pageNumber}:${backingScale.toFixed(4)}:${effectiveRotation}`;
  try {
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
          cache.set(pageNumber, entry);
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
  } finally {
    try {
      page.cleanup();
    } catch {
      /* ignore */
    }
  }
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

  // Step A / B (0 ms synchronous paint): Blit cached full-res bitmap or thumbnail snapshot
  // immediately before paint so scrolling back or into prefetched pages never flashes white.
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
    const thumb = getPdfThumbnailSnapshot(docKey, pageNumber);
    if (thumb && drawSurfaceToCanvas(canvas, thumb)) {
      setRendered(true);
    }
  }, [docKey, lowRam, pageNumber, rotation]);

  useEffect(() => {
    let isMounted = true;
    let textLayer: TextLayer | null = null;
    let loadedPage: PDFPageProxy | null = null;
    const abortController = new AbortController();
    setError(null);
    setLinks([]);

    (async () => {
      try {
        const entry = await renderPdfPageToCache({
          pdfDocument,
          docKey,
          pageNumber,
          scale,
          rotation,
          isCompactOrTouch,
          lowRam,
          signal: abortController.signal,
        });
        const canvas = canvasRef.current;
        if (!isMounted || !canvas) return;
        if (entry && drawSurfaceToCanvas(canvas, entry.bitmap)) {
          setRendered(true);
          const ui = useUIStore.getState();
          if (ui.theme === 'dark' && ui.fullDarkView && !ui.isPrinting) {
            setBrightDocument(isBrightDocumentCanvas(canvas));
          }
        }

        const page = await pdfDocument.getPage(pageNumber);
        loadedPage = page;
        if (!isMounted) {
          try {
            page.cleanup();
          } catch {
            /* ignore */
          }
          return;
        }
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
      try {
        loadedPage?.cleanup?.();
      } catch {
        /* ignore */
      }
      const canvas = canvasRef.current;
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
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
