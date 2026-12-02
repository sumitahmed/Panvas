import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import { TextLayer } from 'pdfjs-dist';
import 'pdfjs-dist/web/pdf_viewer.css';
import { isLowRamDevice, MAX_ACTIVE_CANVAS_PIXELS, MAX_LOW_RAM_ACTIVE_CANVAS_PIXELS, MAX_MOBILE_ACTIVE_CANVAS_PIXELS, resolveCanvasBackingScale, resolveMobileSafeDpr } from '@/components/notebook/engine/ViewportManager';
import { useFullDarkView } from '@/hooks/useFullDarkView';
import { useHasTouchInput } from '@/hooks/useHasTouchInput';
import { useIsMobileViewport } from '@/hooks/useIsMobileViewport';
import { FULL_DARK_PDF_FILTER, isBrightDocumentCanvas } from '@/lib/fullDarkView';
import { useUIStore } from '@/stores/uiStore';
import { extractPdfPageLinks, type PdfLinkAnnotationItem } from './pdfLinksAndOutline';
import { PdfLinkLayer } from './PdfLinkLayer';

export const isPdfCancel = (err: unknown) => Boolean(err && typeof err === 'object' && (/^(RenderingCancelledException|AbortException|PromiseCancelledException)$/.test(String((err as { name?: unknown }).name ?? '')) || /cancel|destroy|abort/i.test(String((err as { message?: unknown }).message ?? ''))));

export interface PdfPageRendererProps {
  pdfDocument: PDFDocumentProxy;
  pageNumber: number;
  scale: number;
  rotation?: number;
  onNavigatePage?: (pageNumber: number) => void;
  interactiveLinks?: boolean;
}

export const PdfPageRenderer = React.memo(function PdfPageRenderer({
  pdfDocument,
  pageNumber,
  scale,
  rotation = 0,
  onNavigatePage,
  interactiveLinks = true,
}: PdfPageRendererProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fullDarkView = useFullDarkView();
  const isCompactOrTouch = useIsMobileViewport(1023) || useHasTouchInput() || isLowRamDevice();
  const [brightDocument, setBrightDocument] = useState(false);
  const [rendered, setRendered] = useState(false);
  const [links, setLinks] = useState<PdfLinkAnnotationItem[]>([]);
  useLayoutEffect(() => { if (fullDarkView && canvasRef.current) setBrightDocument(isBrightDocumentCanvas(canvasRef.current)); }, [fullDarkView]);
  const textLayerRef = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<Error | null>(null);

  useEffect(() => {
    let isMounted = true, renderTask: any = null, textLayer: TextLayer | null = null, loadedPage: PDFPageProxy | null = null, rendering = false;
    setError(null);
    setLinks([]);

    (async () => {
      let nextCanvas: HTMLCanvasElement | null = null;
      try {
        const page = await pdfDocument.getPage(pageNumber);
        loadedPage = page;
        if (!isMounted) { try { page.cleanup(); } catch { /* ignore */ } return; }
        const effectiveRotation = (((page.rotate ?? 0) + rotation) % 360 + 360) % 360;
        const base = page.getViewport({ scale: 1, rotation: effectiveRotation }), viewport = page.getViewport({ scale, rotation: effectiveRotation }), canvas = canvasRef.current;
        if (!canvas) return;

        nextCanvas = document.createElement('canvas');
        const ctx = nextCanvas.getContext('2d');
        if (!ctx) return;

        const backingScale = resolveCanvasBackingScale(
          resolveMobileSafeDpr(window.devicePixelRatio || 1, isCompactOrTouch, 2),
          scale, base.width, base.height, 1,
          isLowRamDevice()
            ? MAX_LOW_RAM_ACTIVE_CANVAS_PIXELS
            : isCompactOrTouch
              ? MAX_MOBILE_ACTIVE_CANVAS_PIXELS
              : MAX_ACTIVE_CANVAS_PIXELS,
        );
        const renderViewport = page.getViewport({ scale: backingScale, rotation: effectiveRotation });
        nextCanvas.width = Math.max(1, Math.floor(renderViewport.width));
        nextCanvas.height = Math.max(1, Math.floor(renderViewport.height));

        renderTask = page.render({ canvasContext: ctx, viewport: renderViewport });
        rendering = true;
        await renderTask.promise;
        rendering = false;
        const targetCtx = isMounted ? canvas.getContext('2d') : null;
        if (!targetCtx) return;
        canvas.width = nextCanvas.width;
        canvas.height = nextCanvas.height;
        targetCtx.drawImage(nextCanvas, 0, 0);
        nextCanvas.width = 0;
        nextCanvas.height = 0;
        setRendered(true);
        const ui = useUIStore.getState();
        if (ui.theme === 'dark' && ui.fullDarkView && !ui.isPrinting) setBrightDocument(isBrightDocumentCanvas(canvas));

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
      } catch (err: any) {
        if (isMounted && !isPdfCancel(err)) { console.error('[PdfPageRenderer] Render error:', err); setError(err); }
      } finally {
        if (nextCanvas) { nextCanvas.width = 0; nextCanvas.height = 0; }
      }
    })();

    return () => {
      isMounted = false;
      textLayer?.cancel();
      if (renderTask && rendering) try { renderTask.cancel(); } catch { /* ignore */ }
      try { loadedPage?.cleanup?.(); } catch { /* ignore */ }
      const canvas = canvasRef.current;
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
    };
  }, [pdfDocument, pageNumber, rotation, scale, isCompactOrTouch]);

  if (error) return <div className="panvas-pdf-page-error">Failed to render page {pageNumber}</div>;

  return (
    <div className="relative w-full h-full">
      <canvas
        ref={canvasRef}
        className="panvas-pdf-raster-canvas"
        data-pdf-raster
        data-rendered={rendered ? 'true' : 'false'}
        data-bright-document={brightDocument}
        style={{ filter: fullDarkView && brightDocument ? FULL_DARK_PDF_FILTER : undefined }}
        dir="ltr"
      />
      <div ref={textLayerRef} className="textLayer panvas-pdf-text-layer" style={{ '--scale-factor': scale } as React.CSSProperties} />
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
