import { useState, useEffect } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
// @ts-ignore
import pdfjsWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { canvasRepository } from '@/repositories/CanvasRepository';
import { useAuthStore } from '@/stores/authStore';

// Initialize the PDF.js worker using the Vite URL import
if (!pdfjsLib.GlobalWorkerOptions.workerSrc) {
  pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorkerUrl;
}

export function usePdfDocument(pdfDataId?: string, revision = 0) {
  const [pdfDocument, setPdfDocument] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [numPages, setNumPages] = useState<number>(0);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [error, setError] = useState<Error | null>(null);

  const userId = useAuthStore(state => state.user?.id) || null;

  useEffect(() => {
    let isMounted = true;
    let loadingTask: pdfjsLib.PDFDocumentLoadingTask | null = null;
    let loadedDoc: pdfjsLib.PDFDocumentProxy | null = null;

    const loadPdf = async () => {
      if (!pdfDataId) {
        setPdfDocument(null);
        setNumPages(0);
        return;
      }

      // Clear any previous document handle before tearing it down and reloading
      // so renderers never call getPage() on a destroyed PDFDocumentProxy.
      setPdfDocument(null);
      setIsLoading(true);
      setError(null);

      try {
        const pdfData = await canvasRepository.getPdf(userId, pdfDataId);
        if (!pdfData || !pdfData.data || pdfData.data.byteLength === 0) {
          throw new Error(`PDF data not found for id: ${pdfDataId}`);
        }

        // Pass a fresh copy of the bytes directly: pdf.js transfers/detaches the
        // buffer it receives when posting to the worker.
        const rawSrc = pdfData.data as ArrayBuffer | Uint8Array;
        let rawBytes: Uint8Array | null = rawSrc instanceof Uint8Array
          ? rawSrc.slice()
          : new Uint8Array(rawSrc.slice(0));
        loadingTask = pdfjsLib.getDocument({ data: rawBytes });
        rawBytes = null;

        const doc = await loadingTask.promise;
        loadedDoc = doc;

        if (isMounted) {
          setPdfDocument(doc);
          setNumPages(doc.numPages);
        } else {
          await doc.destroy().catch(() => {});
        }
      } catch (err: any) {
        if (isMounted && err.name !== 'RenderingCancelledException' && err.name !== 'PromiseCancelledException') {
          console.error('[usePdfDocument] Failed to load PDF:', err);
          setError(err);
        }
      } finally {
        if (isMounted) {
          setIsLoading(false);
        }
      }
    };

    void loadPdf();

    return () => {
      isMounted = false;
      const docToDestroy = loadedDoc;
      loadedDoc = null;
      if (docToDestroy) {
        void docToDestroy.destroy().catch(() => {});
      } else if (loadingTask && !loadingTask.destroyed) {
        void loadingTask.destroy().catch(() => {});
      }
    };
  }, [pdfDataId, userId, revision]);

  return { pdfDocument, numPages, isLoading, error };
}
