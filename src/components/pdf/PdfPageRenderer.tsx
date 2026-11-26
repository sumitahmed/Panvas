import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import { TextLayer } from 'pdfjs-dist';
import 'pdfjs-dist/web/pdf_viewer.css';
import {
  MAX_ACTIVE_CANVAS_PIXELS,
  MAX_MOBILE_ACTIVE_CANVAS_PIXELS,
  resolveCanvasBackingScale,
  resolveMobileSafeDpr,
} from '@/components/notebook/engine/ViewportManager';
import { useFullDarkView } from '@/hooks/useFullDarkView';
import { useHasTouchInput } from '@/hooks/useHasTouchInput';
import { useIsMobileViewport } from '@/hooks/useIsMobileViewport';
import { FULL_DARK_PDF_FILTER, isBrightDocumentCanvas } from '@/lib/fullDarkView';
import { useUIStore } from '@/stores/uiStore';

function isPdfCancellationError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const name = String((err as { name?: unknown }).name ?? '');
  if (name === 'RenderingCancelledException' || name === 'AbortException' || name === 'PromiseCancelledException') {
    return true;
  }
  const message = String((err as { message?: unknown }).message ?? '');
  return /cancel|destroy|abort/i.test(message);
}

interface PdfPageRendererProps {
  pdfDocument: PDFDocumentProxy;
  pageNumber: number;
  scale: number;
  rotation?: number;
}

export const PdfPageRenderer = React.memo(function PdfPageRenderer({ pdfDocument, pageNumber, scale, rotation = 0 }: PdfPageRendererProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fullDarkView = useFullDarkView();
  const isCompactViewport = useIsMobileViewport(1023);
  const hasTouchInput = useHasTouchInput();
  const isCompactOrTouch = isCompactViewport || hasTouchInput;
  const [brightDocument, setBrightDocument] = useState(false);
  useLayoutEffect(() => {
    if (fullDarkView && canvasRef.current) setBrightDocument(isBrightDocumentCanvas(canvasRef.current));
  }, [fullDarkView]);
  const textLayerRef = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<Error | null>(null);

  useEffect(() => {
    let isMounted = true;
    let renderTask: any = null;
    let textLayer: TextLayer | null = null;
    let loadedPage: PDFPageProxy | null = null;
    let rendering = false;
    setError(null);

    const renderPage = async () => {
      let nextCanvas: HTMLCanvasElement | null = null;
      try {
        const page = await pdfDocument.getPage(pageNumber);
        loadedPage = page;
        if (!isMounted) {
          try { page.cleanup(); } catch { /* ignore */ }
          return;
        }

        const baseViewport = page.getViewport({ scale: 1, rotation });
        const viewport = page.getViewport({ scale, rotation });
        const canvas = canvasRef.current;
        if (!canvas) return;

        // Keep the previous sharp raster visible until its replacement is ready.
        nextCanvas = document.createElement('canvas');
        const context = nextCanvas.getContext('2d');
        if (!context) return;

        const rawDpr = window.devicePixelRatio || 1;
        const outputScale = resolveMobileSafeDpr(rawDpr, isCompactOrTouch, 2);
        const maxPixels = isCompactOrTouch ? MAX_MOBILE_ACTIVE_CANVAS_PIXELS : MAX_ACTIVE_CANVAS_PIXELS;
        const backingScale = resolveCanvasBackingScale(
          outputScale,
          scale,
          baseViewport.width,
          baseViewport.height,
          1,
          maxPixels,
        );
        const renderViewport = page.getViewport({ scale: backingScale, rotation });
        nextCanvas.width = Math.max(1, Math.floor(renderViewport.width));
        nextCanvas.height = Math.max(1, Math.floor(renderViewport.height));

        const renderContext = {
          canvasContext: context,
          viewport: renderViewport,
        };

        renderTask = page.render(renderContext);
        rendering = true;
        await renderTask.promise;
        rendering = false;
        if (!isMounted) return;
        const targetCtx = canvas.getContext('2d');
        if (!targetCtx) return;
        canvas.width = nextCanvas.width;
        canvas.height = nextCanvas.height;
        targetCtx.drawImage(nextCanvas, 0, 0);
        nextCanvas.width = 0;
        nextCanvas.height = 0;
        const appearance = useUIStore.getState();
        if (appearance.theme === 'dark' && appearance.fullDarkView && !appearance.isPrinting) setBrightDocument(isBrightDocumentCanvas(canvas));

        // Render Text Layer
        const textLayerDiv = textLayerRef.current;
        if (textLayerDiv && isMounted) {
          textLayerDiv.innerHTML = '';
          const textContent = await page.getTextContent();
          if (!isMounted) return;
          textLayer = new TextLayer({
            textContentSource: textContent,
            container: textLayerDiv,
            viewport: viewport
          });
          await textLayer.render();
        }
      } catch (err: any) {
        if (isMounted && !isPdfCancellationError(err)) {
          console.error('[PdfPageRenderer] Render error:', err);
          setError(err);
        }
      } finally {
        if (nextCanvas) {
          nextCanvas.width = 0;
          nextCanvas.height = 0;
        }
      }
    };

    void renderPage();

    return () => {
      isMounted = false;
      textLayer?.cancel();
      if (renderTask && rendering) {
        try { renderTask.cancel(); } catch { /* ignore */ }
      }
      try { loadedPage?.cleanup?.(); } catch { /* ignore */ }
      const canvas = canvasRef.current;
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
    };
  }, [pdfDocument, pageNumber, rotation, scale, isCompactOrTouch]);

  if (error) {
    return (
      <div className="flex h-full w-full items-center justify-center bg-panvas-bg-elevated text-panvas-text-error">
        Failed to render page {pageNumber}
      </div>
    );
  }

  return (
    <div className="relative w-full h-full">
      <canvas 
        ref={canvasRef} 
        className="block w-full h-full"
        data-pdf-raster
        data-bright-document={brightDocument}
        style={{ filter: fullDarkView && brightDocument ? FULL_DARK_PDF_FILTER : undefined }}
        dir="ltr"
      />
      <div 
        ref={textLayerRef} 
        className="textLayer absolute inset-0 w-full h-full" 
        style={{ '--scale-factor': scale } as React.CSSProperties}
      />
    </div>
  );
});
