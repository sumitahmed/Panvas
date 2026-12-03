import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  Download,
  Eraser,
  FilePlus2,
  ImagePlus,
  PenTool,
  Redo2,
  RotateCcw,
  Save,
  ShieldAlert,
  Trash2,
  Type,
  Undo2,
  X,
} from 'lucide-react';
import {
  applyPdfContentEditsToBytes,
  defaultBrowserRedactRasterizer,
  type PdfContentEditRequest,
  type PdfFormFieldEdit,
  type PdfImageContentEdit,
  type PdfStandardFontFamily,
  type PdfTextAdditionEdit,
  type PdfTextReplacementEdit,
  type PdfWhiteoutRedactEdit,
} from './pdfContentCommitter';
import {
  extractPdfPageContent,
  type ExtractedFormField,
  type ExtractedImageBlock,
  type ExtractedPdfPageContent,
  type ExtractedTextBlock,
  type PdfNormalizedBox,
} from './pdfContentExtractor';
import { loadBrowserPdfjs, persistPdfBytesInWorkspace, triggerBrowserDownload } from './pdfStudioShared';
import { useAuthStore } from '@/stores/authStore';
import { useUIStore } from '@/stores/uiStore';

type EditorTool = 'edit-text' | 'add-text' | 'images' | 'sign' | 'whiteout' | 'forms';

interface PendingEditBundle {
  textReplacements: Record<string, PdfTextReplacementEdit>;
  textAdditions: PdfTextAdditionEdit[];
  imageEdits: PdfImageContentEdit[];
  whiteoutRedacts: PdfWhiteoutRedactEdit[];
  formUpdates: Record<string, PdfFormFieldEdit>;
}

function emptyPendingEdits(): PendingEditBundle {
  return {
    textReplacements: {},
    textAdditions: [],
    imageEdits: [],
    whiteoutRedacts: [],
    formUpdates: {},
  };
}

function cloneBundle(b: PendingEditBundle): PendingEditBundle {
  return {
    textReplacements: { ...b.textReplacements },
    textAdditions: b.textAdditions.map((a) => ({ ...a })),
    imageEdits: b.imageEdits.map((img) => ({
      ...img,
      originalBbox: img.originalBbox ? { ...img.originalBbox } : undefined,
      targetBbox: { ...img.targetBbox },
    })),
    whiteoutRedacts: b.whiteoutRedacts.map((w) => ({ ...w, bbox: { ...w.bbox } })),
    formUpdates: { ...b.formUpdates },
  };
}

export interface PdfContentEditorProps {
  open: boolean;
  onClose: () => void;
  embedded?: boolean;
  pdfBytes: Uint8Array | null;
  fileName: string;
  initialPage?: number;
  workspaceId?: string | null;
  notebookId?: string | null;
  sectionId?: string | null;
  ownerPageId?: string | null;
  pdfDataId?: string | null;
  onPdfBytesSaved?: (result: { mode: 'replace' | 'new-page'; nextBytes: Uint8Array; nextPdfDataId?: string; nextPageId?: string }) => void;
}

export default function PdfContentEditorModal({
  open,
  onClose,
  embedded = false,
  pdfBytes,
  fileName,
  initialPage = 1,
  workspaceId,
  notebookId,
  sectionId,
  ownerPageId,
  pdfDataId,
  onPdfBytesSaved,
}: PdfContentEditorProps) {
  const userId = useAuthStore((s) => s.user?.id ?? null);
  const showToast = useUIStore((s) => s.showToast);

  const [workingBytes, setWorkingBytes] = useState<Uint8Array | null>(pdfBytes);
  const [previousSavedBytes, setPreviousSavedBytes] = useState<Uint8Array | null>(null);
  const [totalPages, setTotalPages] = useState(1);
  const [pageNumber, setPageNumber] = useState(Math.max(1, initialPage));
  const [zoom, setZoom] = useState(1.1);
  const [activeTool, setActiveTool] = useState<EditorTool>('edit-text');
  const [redactMode, setRedactMode] = useState<'whiteout' | 'redact'>('whiteout');
  const [flattenForms, setFlattenForms] = useState(false);

  const [extracted, setExtracted] = useState<ExtractedPdfPageContent | null>(null);
  const [isLoadingPage, setIsLoadingPage] = useState(false);
  const [isCommitting, setIsCommitting] = useState(false);

  const [pending, setPending] = useState<PendingEditBundle>(emptyPendingEdits);
  const [undoStack, setUndoStack] = useState<PendingEditBundle[]>([]);
  const [redoStack, setRedoStack] = useState<PendingEditBundle[]>([]);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [marqueeBox, setMarqueeBox] = useState<PdfNormalizedBox | null>(null);

  // Signature pad state
  const sigCanvasRef = useRef<HTMLCanvasElement>(null);
  const sigDrawingRef = useRef(false);
  const [sigHasInk, setSigHasInk] = useState(false);
  const [sigColor, setSigColor] = useState('#111827');

  const previewCanvasRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const replaceImageInputRef = useRef<HTMLInputElement>(null);
  const insertImageInputRef = useRef<HTMLInputElement>(null);
  const replaceTargetImageRef = useRef<ExtractedImageBlock | null>(null);
  const dragStateRef = useRef<{
    kind: 'marquee' | 'move-image' | 'move-add-text';
    id?: string;
    startXPt: number;
    startYPt: number;
    origBox?: PdfNormalizedBox;
  } | null>(null);

  useEffect(() => {
    setWorkingBytes(pdfBytes);
    setPending(emptyPendingEdits());
    setUndoStack([]);
    setRedoStack([]);
    setPreviousSavedBytes(null);
    setPageNumber(Math.max(1, initialPage));
    setSelectedId(null);
  }, [pdfBytes, initialPage, open]);

  const commitChange = useCallback((mutator: (draft: PendingEditBundle) => void) => {
    setPending((prev) => {
      const snapshot = cloneBundle(prev);
      setUndoStack((u) => [...u.slice(-24), snapshot]);
      setRedoStack([]);
      const next = cloneBundle(prev);
      mutator(next);
      return next;
    });
  }, []);

  const handleUndo = useCallback(() => {
    setUndoStack((u) => {
      if (u.length === 0) return u;
      const last = u[u.length - 1];
      setPending((cur) => {
        setRedoStack((r) => [...r, cloneBundle(cur)]);
        return last;
      });
      return u.slice(0, -1);
    });
  }, []);

  const handleRedo = useCallback(() => {
    setRedoStack((r) => {
      if (r.length === 0) return r;
      const next = r[r.length - 1];
      setPending((cur) => {
        setUndoStack((u) => [...u, cloneBundle(cur)]);
        return next;
      });
      return r.slice(0, -1);
    });
  }, []);

  // Load, render & extract active page
  useEffect(() => {
    if (!open || !workingBytes || workingBytes.byteLength === 0) return;
    let cancelled = false;
    let loadingTask: { promise: Promise<any>; destroy: () => Promise<void> } | null = null;
    let renderTask: { promise: Promise<void>; cancel?: () => void } | null = null;

    const loadAndRender = async () => {
      setIsLoadingPage(true);
      try {
        const pdfjs = await loadBrowserPdfjs();
        loadingTask = pdfjs.getDocument({ data: workingBytes.slice(0) });
        const doc = await loadingTask.promise;
        if (cancelled) return;

        const num = doc.numPages || 1;
        setTotalPages(num);
        const clamped = Math.max(1, Math.min(num, pageNumber));
        if (clamped !== pageNumber) {
          setPageNumber(clamped);
          return;
        }

        const pdfPage = await doc.getPage(clamped);
        if (cancelled) return;

        const dpr = Math.min(2, window.devicePixelRatio || 1);
        const renderViewport = pdfPage.getViewport({ scale: zoom * dpr });
        const canvas = previewCanvasRef.current;
        if (canvas) {
          canvas.width = Math.max(1, Math.round(renderViewport.width));
          canvas.height = Math.max(1, Math.round(renderViewport.height));
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            const activeTask = pdfPage.render({ canvasContext: ctx, viewport: renderViewport });
            renderTask = activeTask;
            await activeTask.promise;
          }
        }
        if (cancelled) return;

        const content = await extractPdfPageContent({
          pdfPage,
          pdfBytes: workingBytes,
          pageNumber: clamped,
          ops: pdfjs.OPS as unknown as Record<string, number>,
          sampledCanvas: canvas,
        });
        if (!cancelled) {
          setExtracted(content);
        }
      } catch (err) {
        if (!cancelled) {
          console.warn('[PdfContentEditor] Failed loading page:', err);
          showToast(err instanceof Error ? err.message : 'Could not load PDF page for editing.', 'error');
        }
      } finally {
        if (!cancelled) setIsLoadingPage(false);
      }
    };

    void loadAndRender();

    return () => {
      cancelled = true;
      const activeRender = renderTask;
      try {
        activeRender?.cancel?.();
      } catch {
        // ignore cancel error
      }
      if (loadingTask) {
        void loadingTask.destroy().catch(() => {});
      }
    };
  }, [open, workingBytes, pageNumber, zoom, showToast]);

  // Clear preview canvas backing buffer cleanly on unmount
  useEffect(() => () => {
    const canvas = previewCanvasRef.current;
    if (canvas) {
      canvas.width = 0;
      canvas.height = 0;
    }
  }, []);

  const totalPendingChanges = useMemo(() => {
    return (
      Object.keys(pending.textReplacements).length
      + pending.textAdditions.length
      + pending.imageEdits.length
      + pending.whiteoutRedacts.length
      + Object.keys(pending.formUpdates).length
      + (flattenForms ? 1 : 0)
    );
  }, [pending, flattenForms]);

  const hasIrreversibleRedact = useMemo(
    () => pending.whiteoutRedacts.some((w) => w.mode === 'redact'),
    [pending.whiteoutRedacts],
  );

  const pageWidthPt = extracted?.pageWidthPt ?? 612;
  const pageHeightPt = extracted?.pageHeightPt ?? 792;
  const displayWidthPx = Math.round(pageWidthPt * zoom);
  const displayHeightPx = Math.round(pageHeightPt * zoom);

  const clientToPdfPt = useCallback((clientX: number, clientY: number): { x: number; y: number } => {
    const rect = overlayRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return { x: 0, y: 0 };
    return {
      x: Math.max(0, Math.min(pageWidthPt, ((clientX - rect.left) / rect.width) * pageWidthPt)),
      y: Math.max(0, Math.min(pageHeightPt, ((clientY - rect.top) / rect.height) * pageHeightPt)),
    };
  }, [pageWidthPt, pageHeightPt]);

  const pageTextAdditions = useMemo(
    () => pending.textAdditions.filter((t) => t.pageNumber === pageNumber),
    [pending.textAdditions, pageNumber],
  );
  const pageImageEdits = useMemo(
    () => pending.imageEdits.filter((i) => i.pageNumber === pageNumber),
    [pending.imageEdits, pageNumber],
  );
  const pageWhiteouts = useMemo(
    () => pending.whiteoutRedacts.filter((w) => w.pageNumber === pageNumber),
    [pending.whiteoutRedacts, pageNumber],
  );

  const handleOverlayPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.target !== overlayRef.current) return;
    const pt = clientToPdfPt(e.clientX, e.clientY);

    if (activeTool === 'add-text') {
      const id = `add-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const entry: PdfTextAdditionEdit = {
        id,
        pageNumber,
        x: Math.max(12, Math.min(pageWidthPt - 140, pt.x)),
        y: Math.max(12, Math.min(pageHeightPt - 28, pt.y)),
        text: 'New text',
        fontSizePt: 14,
        fontFamily: 'helvetica',
        isBold: false,
        isItalic: false,
        colorHex: '#18181b',
      };
      commitChange((draft) => {
        draft.textAdditions.push(entry);
      });
      setSelectedId(id);
      return;
    }

    if (activeTool === 'whiteout') {
      e.currentTarget.setPointerCapture(e.pointerId);
      dragStateRef.current = {
        kind: 'marquee',
        startXPt: pt.x,
        startYPt: pt.y,
      };
      setMarqueeBox({ x: pt.x, y: pt.y, width: 1, height: 1 });
      return;
    }

    setSelectedId(null);
  };

  const handleOverlayPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragStateRef.current;
    if (!drag) return;
    const pt = clientToPdfPt(e.clientX, e.clientY);

    if (drag.kind === 'marquee') {
      const x = Math.min(drag.startXPt, pt.x);
      const y = Math.min(drag.startYPt, pt.y);
      const width = Math.abs(pt.x - drag.startXPt);
      const height = Math.abs(pt.y - drag.startYPt);
      setMarqueeBox({ x, y, width, height });
    } else if (drag.kind === 'move-image' && drag.id && drag.origBox) {
      const dx = pt.x - drag.startXPt;
      const dy = pt.y - drag.startYPt;
      const orig = drag.origBox;
      setPending((prev) => ({
        ...prev,
        imageEdits: prev.imageEdits.map((item) =>
          item.id === drag.id
            ? {
                ...item,
                targetBbox: {
                  ...item.targetBbox,
                  x: Math.max(0, Math.min(pageWidthPt - item.targetBbox.width, orig.x + dx)),
                  y: Math.max(0, Math.min(pageHeightPt - item.targetBbox.height, orig.y + dy)),
                },
              }
            : item,
        ),
      }));
    } else if (drag.kind === 'move-add-text' && drag.id && drag.origBox) {
      const dx = pt.x - drag.startXPt;
      const dy = pt.y - drag.startYPt;
      const orig = drag.origBox;
      setPending((prev) => ({
        ...prev,
        textAdditions: prev.textAdditions.map((item) =>
          item.id === drag.id
            ? {
                ...item,
                x: Math.max(0, Math.min(pageWidthPt - 40, orig.x + dx)),
                y: Math.max(0, Math.min(pageHeightPt - 20, orig.y + dy)),
              }
            : item,
        ),
      }));
    }
  };

  const handleOverlayPointerUp = () => {
    const drag = dragStateRef.current;
    dragStateRef.current = null;
    if (!drag) return;

    if (drag.kind === 'marquee' && marqueeBox) {
      if (marqueeBox.width >= 8 && marqueeBox.height >= 6) {
        const id = `wo-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        const box = { ...marqueeBox };
        commitChange((draft) => {
          draft.whiteoutRedacts.push({
            id,
            pageNumber,
            bbox: box,
            mode: redactMode,
            fillHex: redactMode === 'redact' ? '#000000' : '#ffffff',
          });
        });
        setSelectedId(id);
      }
      setMarqueeBox(null);
    }
  };

  const selectOrCreateTextEdit = (block: ExtractedTextBlock) => {
    if (!pending.textReplacements[block.id]) {
      commitChange((draft) => {
        draft.textReplacements[block.id] = {
          id: block.id,
          pageNumber: block.pageNumber,
          originalBbox: { ...block.bbox },
          newText: block.text,
          fontSizePt: block.fontSizePt,
          fontFamily: block.fontFamily,
          isBold: block.isBold,
          isItalic: block.isItalic,
          colorHex: block.colorHex,
          backgroundHex: block.backgroundHex,
          deleted: false,
        };
      });
    }
    setSelectedId(block.id);
  };

  const handleInsertImageBytes = async (file: File, targetExtracted?: ExtractedImageBlock | null) => {
    try {
      const buf = new Uint8Array(await file.arrayBuffer());
      const mimeType = file.type || (file.name.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg');

      if (targetExtracted) {
        const id = `img-edit-${targetExtracted.id}`;
        commitChange((draft) => {
          draft.imageEdits = draft.imageEdits.filter((i) => i.id !== id);
          draft.imageEdits.push({
            id,
            pageNumber: targetExtracted.pageNumber,
            action: 'replace',
            originalBbox: { ...targetExtracted.bbox },
            targetBbox: { ...targetExtracted.bbox },
            backgroundHex: targetExtracted.backgroundHex,
            imageBytes: buf,
            mimeType,
          });
        });
        setSelectedId(id);
      } else {
        const id = `img-ins-${Date.now()}`;
        const defaultW = Math.min(200, pageWidthPt * 0.35);
        const defaultH = Math.round(defaultW * 0.65);
        commitChange((draft) => {
          draft.imageEdits.push({
            id,
            pageNumber,
            action: 'insert',
            targetBbox: {
              x: Math.max(24, (pageWidthPt - defaultW) / 2),
              y: Math.max(24, (pageHeightPt - defaultH) / 2),
              width: defaultW,
              height: defaultH,
            },
            imageBytes: buf,
            mimeType,
          });
        });
        setSelectedId(id);
      }
      showToast(`Placed "${file.name}" on Page ${pageNumber}.`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not insert image.', 'error');
    }
  };

  // Signature pad pointer handlers
  const handleSigPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const c = sigCanvasRef.current;
    if (!c) return;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    c.setPointerCapture(e.pointerId);
    const rect = c.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * c.width;
    const y = ((e.clientY - rect.top) / rect.height) * c.height;
    sigDrawingRef.current = true;
    ctx.strokeStyle = sigColor;
    ctx.lineWidth = 3;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(x, y);
  };

  const handleSigPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!sigDrawingRef.current) return;
    const c = sigCanvasRef.current;
    if (!c) return;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    const rect = c.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * c.width;
    const y = ((e.clientY - rect.top) / rect.height) * c.height;
    ctx.lineTo(x, y);
    ctx.stroke();
    setSigHasInk(true);
  };

  const handleSigPointerUp = () => {
    sigDrawingRef.current = false;
  };

  const handleClearSignaturePad = () => {
    const c = sigCanvasRef.current;
    if (!c) return;
    const ctx = c.getContext('2d');
    ctx?.clearRect(0, 0, c.width, c.height);
    setSigHasInk(false);
  };

  const handlePlaceDrawnSignature = async () => {
    const c = sigCanvasRef.current;
    if (!c || !sigHasInk) {
      showToast('Draw your signature first.', 'info');
      return;
    }
    const blob = await new Promise<Blob | null>((resolve) => c.toBlob(resolve, 'image/png'));
    if (!blob) return;
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const id = `sig-${Date.now()}`;
    const width = 160;
    const height = 64;
    commitChange((draft) => {
      draft.imageEdits.push({
        id,
        pageNumber,
        action: 'insert',
        targetBbox: {
          x: Math.max(36, (pageWidthPt - width) / 2),
          y: Math.max(36, pageHeightPt - 140),
          width,
          height,
        },
        imageBytes: bytes,
        mimeType: 'image/png',
      });
    });
    setSelectedId(id);
    setActiveTool('images');
    showToast('Signature placed. Drag to position or resize.', 'success');
  };

  const buildCommitRequest = (): PdfContentEditRequest => ({
    textReplacements: Object.values(pending.textReplacements),
    textAdditions: pending.textAdditions,
    imageEdits: pending.imageEdits,
    whiteoutRedacts: pending.whiteoutRedacts,
    formUpdates: Object.values(pending.formUpdates),
    flattenForms,
  });

  const handleSave = async (target: 'replace' | 'new-page' | 'download') => {
    if (!workingBytes) return;
    setIsCommitting(true);
    try {
      const committed = await applyPdfContentEditsToBytes(workingBytes, buildCommitRequest(), {
        renderRedactedPageJpeg: defaultBrowserRedactRasterizer,
      });

      const base = fileName.replace(/\.pdf$/i, '') || 'document';
      if (target === 'download') {
        triggerBrowserDownload(committed.bytes, `${base}-edited.pdf`, 'application/pdf');
        showToast('Downloaded edited PDF.', 'success');
        return;
      }

      if (!workspaceId) {
        triggerBrowserDownload(committed.bytes, `${base}-edited.pdf`, 'application/pdf');
        showToast('Downloaded edited PDF.', 'success');
        return;
      }

      const savedSnapshot = target === 'replace' ? workingBytes.slice(0) : null;
      const persisted = await persistPdfBytesInWorkspace({
        mode: target,
        bytes: committed.bytes,
        fileName: target === 'new-page' ? `${base} (Edited).pdf` : fileName,
        userId,
        workspaceId,
        notebookId,
        sectionId,
        ownerPageId,
        pdfDataId,
      });

      if (target === 'replace') {
        if (savedSnapshot) setPreviousSavedBytes(savedSnapshot);
        setWorkingBytes(committed.bytes);
        setPending(emptyPendingEdits());
        setUndoStack([]);
        setRedoStack([]);
        showToast('Saved edits into current PDF.', 'success');
      } else {
        showToast(`Created "${base} (Edited).pdf".`, 'success');
      }

      onPdfBytesSaved?.({
        mode: target,
        nextBytes: committed.bytes,
        nextPdfDataId: persisted.pdfDataId,
        nextPageId: persisted.pageId,
      });
    } catch (err) {
      console.warn('[PdfContentEditor] Commit failed:', err);
      showToast(err instanceof Error ? err.message : 'Failed to save PDF edits.', 'error');
    } finally {
      setIsCommitting(false);
    }
  };

  const handleRestorePreviousSaved = async () => {
    if (!previousSavedBytes || !workspaceId || !pdfDataId) return;
    setIsCommitting(true);
    try {
      await persistPdfBytesInWorkspace({
        mode: 'replace',
        bytes: previousSavedBytes,
        fileName,
        userId,
        workspaceId,
        notebookId,
        sectionId,
        ownerPageId,
        pdfDataId,
      });
      setWorkingBytes(previousSavedBytes);
      setPreviousSavedBytes(null);
      setPending(emptyPendingEdits());
      onPdfBytesSaved?.({ mode: 'replace', nextBytes: previousSavedBytes, nextPdfDataId: pdfDataId, nextPageId: ownerPageId ?? undefined });
      showToast('Restored PDF to before the last save.', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not restore previous PDF.', 'error');
    } finally {
      setIsCommitting(false);
    }
  };

  if (!open) return null;

  const selectedTextEdit = selectedId ? pending.textReplacements[selectedId] : undefined;
  const selectedAddition = selectedId ? pending.textAdditions.find((a) => a.id === selectedId) : undefined;
  const selectedImageEdit = selectedId ? pending.imageEdits.find((i) => i.id === selectedId) : undefined;
  const selectedExtractedImg = selectedId ? extracted?.imageBlocks.find((i) => i.id === selectedId) : undefined;
  const selectedWhiteout = selectedId ? pending.whiteoutRedacts.find((w) => w.id === selectedId) : undefined;
  const pageForms: ExtractedFormField[] = extracted?.formFields ?? [];

  const body = (
    <div className="flex h-full min-h-0 flex-col bg-panvas-bg-primary text-panvas-text-primary">
      {/* Top Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-panvas-border-default bg-panvas-bg-elevated px-4 py-2.5">
        <div className="flex items-center gap-2">
          {!embedded && (
            <span className="text-sm font-semibold tracking-tight text-panvas-text-primary">Edit PDF Content</span>
          )}
          <div className="flex items-center gap-1 rounded-lg border border-panvas-border-default bg-panvas-bg-secondary px-1.5 py-0.5 text-xs">
            <button
              type="button"
              disabled={pageNumber <= 1 || isLoadingPage}
              onClick={() => setPageNumber((p) => Math.max(1, p - 1))}
              className="rounded p-1 hover:bg-panvas-bg-hover disabled:opacity-40"
              aria-label="Previous PDF page"
            >
              <ChevronLeft size={14} />
            </button>
            <span className="px-1.5 tabular-nums font-medium">Page {pageNumber} / {totalPages}</span>
            <button
              type="button"
              disabled={pageNumber >= totalPages || isLoadingPage}
              onClick={() => setPageNumber((p) => Math.min(totalPages, p + 1))}
              className="rounded p-1 hover:bg-panvas-bg-hover disabled:opacity-40"
              aria-label="Next PDF page"
            >
              <ChevronRight size={14} />
            </button>
          </div>

          <select
            aria-label="Editor zoom"
            value={String(zoom)}
            onChange={(e) => setZoom(Number(e.target.value))}
            className="rounded-lg border border-panvas-border-default bg-panvas-bg-secondary px-2 py-1 text-xs font-medium text-panvas-text-primary"
          >
            <option value="0.75">75%</option>
            <option value="1">100%</option>
            <option value="1.1">110%</option>
            <option value="1.35">135%</option>
            <option value="1.6">160%</option>
          </select>

          <button
            type="button"
            disabled={undoStack.length === 0}
            onClick={handleUndo}
            className="rounded-lg border border-panvas-border-default bg-panvas-bg-secondary p-1.5 hover:bg-panvas-bg-hover disabled:opacity-40"
            title="Undo edit"
            aria-label="Undo edit"
          >
            <Undo2 size={14} />
          </button>
          <button
            type="button"
            disabled={redoStack.length === 0}
            onClick={handleRedo}
            className="rounded-lg border border-panvas-border-default bg-panvas-bg-secondary p-1.5 hover:bg-panvas-bg-hover disabled:opacity-40"
            title="Redo edit"
            aria-label="Redo edit"
          >
            <Redo2 size={14} />
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {previousSavedBytes && (
            <button
              type="button"
              disabled={isCommitting}
              onClick={() => void handleRestorePreviousSaved()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-panvas-border-default bg-panvas-bg-secondary px-2.5 py-1.5 text-xs font-medium hover:bg-panvas-bg-hover"
            >
              <RotateCcw size={13} />
              <span>Restore Last</span>
            </button>
          )}
          <button
            type="button"
            disabled={isCommitting || !workingBytes}
            onClick={() => void handleSave('download')}
            className="inline-flex items-center gap-1.5 rounded-lg border border-panvas-border-default bg-panvas-bg-secondary px-2.5 py-1.5 text-xs font-medium hover:bg-panvas-bg-hover disabled:opacity-50"
          >
            <Download size={13} />
            <span>Download</span>
          </button>
          {workspaceId && (
            <>
              <button
                type="button"
                disabled={isCommitting || totalPendingChanges === 0}
                onClick={() => void handleSave('new-page')}
                className="inline-flex items-center gap-1.5 rounded-lg border border-panvas-border-default bg-panvas-bg-secondary px-2.5 py-1.5 text-xs font-medium hover:bg-panvas-bg-hover disabled:opacity-50"
              >
                <FilePlus2 size={13} />
                <span>Save as New PDF</span>
              </button>
              {pdfDataId && (
                <button
                  type="button"
                  disabled={isCommitting || totalPendingChanges === 0}
                  onClick={() => void handleSave('replace')}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-panvas-accent-blue px-3 py-1.5 text-xs font-semibold text-white hover:opacity-95 disabled:opacity-50"
                >
                  <Save size={13} />
                  <span>{isCommitting ? 'Saving…' : `Save to PDF (${totalPendingChanges})`}</span>
                </button>
              )}
            </>
          )}
          {!embedded && (
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-panvas-border-default p-1.5 text-panvas-text-secondary hover:bg-panvas-bg-hover"
              aria-label="Close PDF content editor"
            >
              <X size={15} />
            </button>
          )}
        </div>
      </div>

      {/* Tool Selector Strip */}
      <div className="flex flex-wrap items-center gap-1.5 border-b border-panvas-border-subtle bg-panvas-bg-secondary px-4 py-2 text-xs">
        {(
          [
            { id: 'edit-text', label: 'Edit Text', icon: Type },
            { id: 'add-text', label: 'Add Text', icon: FilePlus2 },
            { id: 'images', label: 'Images', icon: ImagePlus },
            { id: 'sign', label: 'Sign', icon: PenTool },
            { id: 'whiteout', label: 'Whiteout / Redact', icon: Eraser },
            { id: 'forms', label: `Forms (${pageForms.length})`, icon: CheckSquare },
          ] as const
        ).map((t) => {
          const active = activeTool === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setActiveTool(t.id)}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 font-medium transition-colors ${
                active
                  ? 'border-panvas-accent-blue/40 bg-panvas-accent-blue/12 text-panvas-accent-blue'
                  : 'border-panvas-border-subtle bg-panvas-bg-elevated text-panvas-text-secondary hover:bg-panvas-bg-hover'
              }`}
            >
              <t.icon size={13} />
              <span>{t.label}</span>
            </button>
          );
        })}

        {activeTool === 'whiteout' && (
          <div className="ml-auto flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setRedactMode('whiteout')}
              className={`rounded-md border px-2 py-1 text-xs ${redactMode === 'whiteout' ? 'border-panvas-accent-blue bg-panvas-accent-blue/10 text-panvas-accent-blue font-medium' : 'border-panvas-border-default'}`}
            >
              Whiteout
            </button>
            <button
              type="button"
              onClick={() => setRedactMode('redact')}
              className={`rounded-md border px-2 py-1 text-xs ${redactMode === 'redact' ? 'border-red-500/50 bg-red-500/10 text-red-600 font-medium' : 'border-panvas-border-default'}`}
            >
              Redact (Irreversible)
            </button>
          </div>
        )}
      </div>

      {/* Main Split Area: Interactive PDF Canvas + Side Inspector */}
      <div className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-[1fr_320px]">
        <div className="min-h-0 overflow-auto bg-panvas-bg-tertiary/50 p-6">
          {hasIrreversibleRedact && (
            <div className="mx-auto mb-4 flex max-w-2xl items-center gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-panvas-text-primary">
              <ShieldAlert size={15} className="shrink-0 text-amber-600" />
              <span>
                Irreversible redaction queued: saving flattens redacted pages at 200 DPI and permanently destroys underlying text under black bars.
              </span>
            </div>
          )}

          <div
            className="relative mx-auto rounded border border-panvas-border-strong bg-white shadow-md"
            style={{ width: displayWidthPx, height: displayHeightPx }}
          >
            <canvas ref={previewCanvasRef} style={{ width: displayWidthPx, height: displayHeightPx, display: 'block' }} />

            <div
              ref={overlayRef}
              onPointerDown={handleOverlayPointerDown}
              onPointerMove={handleOverlayPointerMove}
              onPointerUp={handleOverlayPointerUp}
              className="absolute inset-0 select-none"
              style={{
                cursor: activeTool === 'add-text' ? 'text' : activeTool === 'whiteout' ? 'crosshair' : 'default',
              }}
            >
              {/* Extracted Text Blocks */}
              {(activeTool === 'edit-text' || Object.keys(pending.textReplacements).length > 0) &&
                extracted?.textBlocks.map((block) => {
                  const edited = pending.textReplacements[block.id];
                  if (activeTool !== 'edit-text' && !edited) return null;
                  const isSelected = selectedId === block.id;
                  return (
                    <button
                      key={block.id}
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        selectOrCreateTextEdit(block);
                      }}
                      style={{
                        left: block.bbox.x * zoom,
                        top: block.bbox.y * zoom,
                        width: Math.max(24, block.bbox.width * zoom),
                        height: Math.max(14, block.bbox.height * zoom),
                        backgroundColor: edited
                          ? (edited.deleted ? 'rgba(239,68,68,0.16)' : edited.backgroundHex)
                          : 'transparent',
                        color: edited ? edited.colorHex : 'transparent',
                        fontSize: edited ? edited.fontSizePt * zoom : undefined,
                      }}
                      className={`absolute overflow-hidden text-left leading-tight transition-colors ${
                        isSelected
                          ? 'ring-2 ring-panvas-accent-blue bg-panvas-accent-blue/10'
                          : edited
                            ? 'ring-1 ring-panvas-accent-blue/60'
                            : 'hover:ring-1 hover:ring-panvas-accent-blue/50 hover:bg-panvas-accent-blue/5'
                      }`}
                      title={block.text}
                    >
                      {edited && !edited.deleted ? (
                        <span className="block truncate whitespace-pre">{edited.newText}</span>
                      ) : null}
                    </button>
                  );
                })}

              {/* Extracted Image Blocks */}
              {activeTool === 'images' &&
                extracted?.imageBlocks.map((img) => {
                  const isSelected = selectedId === img.id;
                  return (
                    <button
                      key={img.id}
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedId(img.id);
                      }}
                      style={{
                        left: img.bbox.x * zoom,
                        top: img.bbox.y * zoom,
                        width: img.bbox.width * zoom,
                        height: img.bbox.height * zoom,
                      }}
                      className={`absolute border-2 transition-colors ${
                        isSelected
                          ? 'border-panvas-accent-blue bg-panvas-accent-blue/15'
                          : 'border-dashed border-panvas-accent-blue/60 bg-panvas-accent-blue/5 hover:border-panvas-accent-blue'
                      }`}
                      title="Image object — click to replace, move, or delete"
                    />
                  );
                })}

              {/* Pending Added Text Overlays */}
              {pageTextAdditions.map((add) => {
                const isSelected = selectedId === add.id;
                return (
                  <div
                    key={add.id}
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      setSelectedId(add.id);
                      const pt = clientToPdfPt(e.clientX, e.clientY);
                      dragStateRef.current = {
                        kind: 'move-add-text',
                        id: add.id,
                        startXPt: pt.x,
                        startYPt: pt.y,
                        origBox: { x: add.x, y: add.y, width: 100, height: 24 },
                      };
                    }}
                    style={{
                      left: add.x * zoom,
                      top: add.y * zoom,
                      fontSize: add.fontSizePt * zoom,
                      color: add.colorHex,
                      fontWeight: add.isBold ? 700 : 400,
                      fontStyle: add.isItalic ? 'italic' : 'normal',
                    }}
                    className={`absolute cursor-move rounded px-1 whitespace-pre-wrap ${
                      isSelected ? 'ring-2 ring-panvas-accent-blue bg-white/85' : 'ring-1 ring-panvas-accent-blue/50 bg-white/60'
                    }`}
                  >
                    {add.text}
                  </div>
                );
              })}

              {/* Pending Image Edits / Signatures */}
              {pageImageEdits.map((imgEdit) => {
                if (imgEdit.action === 'delete') {
                  const ob = imgEdit.originalBbox ?? imgEdit.targetBbox;
                  return (
                    <div
                      key={imgEdit.id}
                      style={{
                        left: ob.x * zoom,
                        top: ob.y * zoom,
                        width: ob.width * zoom,
                        height: ob.height * zoom,
                        backgroundColor: imgEdit.backgroundHex ?? '#ffffff',
                      }}
                      className="absolute border border-dashed border-red-500/60 opacity-90"
                    />
                  );
                }
                const tb = imgEdit.targetBbox;
                const isSelected = selectedId === imgEdit.id;
                return (
                  <div
                    key={imgEdit.id}
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      setSelectedId(imgEdit.id);
                      const pt = clientToPdfPt(e.clientX, e.clientY);
                      dragStateRef.current = {
                        kind: 'move-image',
                        id: imgEdit.id,
                        startXPt: pt.x,
                        startYPt: pt.y,
                        origBox: { ...tb },
                      };
                    }}
                    style={{
                      left: tb.x * zoom,
                      top: tb.y * zoom,
                      width: tb.width * zoom,
                      height: tb.height * zoom,
                    }}
                    className={`absolute flex cursor-move items-center justify-center border-2 bg-panvas-accent-blue/10 text-[11px] font-medium text-panvas-accent-blue ${
                      isSelected ? 'border-panvas-accent-blue' : 'border-panvas-accent-blue/60'
                    }`}
                  >
                    Image
                  </div>
                );
              })}

              {/* Pending Whiteout / Redact Boxes */}
              {pageWhiteouts.map((wo) => (
                <div
                  key={wo.id}
                  onClick={(e) => {
                    e.stopPropagation();
                    setSelectedId(wo.id);
                  }}
                  style={{
                    left: wo.bbox.x * zoom,
                    top: wo.bbox.y * zoom,
                    width: wo.bbox.width * zoom,
                    height: wo.bbox.height * zoom,
                    backgroundColor: wo.mode === 'redact' ? '#000000' : wo.fillHex,
                  }}
                  className={`absolute border ${selectedId === wo.id ? 'border-2 border-panvas-accent-blue' : 'border-panvas-border-strong'}`}
                />
              ))}

              {/* Active Drag Marquee */}
              {marqueeBox && (
                <div
                  style={{
                    left: marqueeBox.x * zoom,
                    top: marqueeBox.y * zoom,
                    width: marqueeBox.width * zoom,
                    height: marqueeBox.height * zoom,
                  }}
                  className={`absolute border-2 ${redactMode === 'redact' ? 'border-red-500 bg-black/50' : 'border-panvas-accent-blue bg-white/70'}`}
                />
              )}

              {/* Interactive Form Fields Overlay */}
              {activeTool === 'forms' &&
                pageForms.map((f) => {
                  const upd = pending.formUpdates[f.name];
                  const val = upd?.textValue ?? f.textValue;
                  const chk = upd?.checked ?? f.checked;
                  return (
                    <div
                      key={f.id}
                      style={{
                        left: f.bbox.x * zoom,
                        top: f.bbox.y * zoom,
                        width: Math.max(20, f.bbox.width * zoom),
                        height: Math.max(18, f.bbox.height * zoom),
                      }}
                      className="absolute"
                    >
                      {f.kind === 'checkbox' ? (
                        <input
                          type="checkbox"
                          checked={chk}
                          disabled={f.readOnly}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            commitChange((d) => {
                              d.formUpdates[f.name] = { pageNumber, name: f.name, kind: 'checkbox', checked };
                            });
                          }}
                          className="h-full w-full cursor-pointer accent-panvas-accent-blue"
                        />
                      ) : f.kind === 'dropdown' || f.kind === 'radio' ? (
                        <select
                          value={val}
                          disabled={f.readOnly}
                          onChange={(e) => {
                            const textValue = e.target.value;
                            commitChange((d) => {
                              d.formUpdates[f.name] = { pageNumber, name: f.name, kind: f.kind, textValue };
                            });
                          }}
                          className="h-full w-full border border-panvas-accent-blue bg-white px-1 text-xs text-zinc-900"
                        >
                          {f.options.map((opt) => (
                            <option key={opt} value={opt}>{opt}</option>
                          ))}
                        </select>
                      ) : (
                        <input
                          type="text"
                          value={val}
                          disabled={f.readOnly}
                          onChange={(e) => {
                            const textValue = e.target.value;
                            commitChange((d) => {
                              d.formUpdates[f.name] = { pageNumber, name: f.name, kind: 'text', textValue };
                            });
                          }}
                          className="h-full w-full border border-panvas-accent-blue/70 bg-white/95 px-1 text-xs text-zinc-900"
                        />
                      )}
                    </div>
                  );
                })}
            </div>
          </div>
        </div>

        {/* Right Side Inspector */}
        <aside className="flex min-h-0 flex-col gap-4 overflow-y-auto border-t border-panvas-border-default bg-panvas-bg-elevated p-4 text-xs lg:border-t-0 lg:border-l">
          {activeTool === 'edit-text' && (
            <div className="space-y-3">
              <div className="font-semibold text-panvas-text-primary">Text Block Inspector</div>
              {!selectedTextEdit ? (
                <p className="text-panvas-text-secondary">
                  Click any highlighted text block on the PDF page to edit its copy, font, size, color, or delete it. ({extracted?.textBlocks.length ?? 0} text blocks detected on Page {pageNumber}.)
                </p>
              ) : (
                <>
                  <label className="block space-y-1">
                    <span className="text-panvas-text-secondary">Replacement text</span>
                    <textarea
                      rows={3}
                      value={selectedTextEdit.newText}
                      onChange={(e) => {
                        const val = e.target.value;
                        commitChange((d) => {
                          if (d.textReplacements[selectedTextEdit.id]) {
                            d.textReplacements[selectedTextEdit.id].newText = val;
                          }
                        });
                      }}
                      className="w-full rounded-lg border border-panvas-border-default bg-panvas-bg-secondary p-2 text-panvas-text-primary"
                    />
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="space-y-1">
                      <span className="text-panvas-text-secondary">Font</span>
                      <select
                        value={selectedTextEdit.fontFamily}
                        onChange={(e) => {
                          const fontFamily = e.target.value as PdfStandardFontFamily;
                          commitChange((d) => {
                            if (d.textReplacements[selectedTextEdit.id]) {
                              d.textReplacements[selectedTextEdit.id].fontFamily = fontFamily;
                            }
                          });
                        }}
                        className="w-full rounded-lg border border-panvas-border-default bg-panvas-bg-secondary px-2 py-1.5"
                      >
                        <option value="helvetica">Helvetica</option>
                        <option value="times">Times Roman</option>
                        <option value="courier">Courier</option>
                      </select>
                    </label>
                    <label className="space-y-1">
                      <span className="text-panvas-text-secondary">Size (pt)</span>
                      <input
                        type="number"
                        min={6}
                        max={72}
                        value={Math.round(selectedTextEdit.fontSizePt)}
                        onChange={(e) => {
                          const fontSizePt = Math.max(6, Math.min(72, Number(e.target.value) || 12));
                          commitChange((d) => {
                            if (d.textReplacements[selectedTextEdit.id]) {
                              d.textReplacements[selectedTextEdit.id].fontSizePt = fontSizePt;
                            }
                          });
                        }}
                        className="w-full rounded-lg border border-panvas-border-default bg-panvas-bg-secondary px-2 py-1.5"
                      />
                    </label>
                  </div>
                  <div className="flex items-center gap-2">
                    <label className="inline-flex items-center gap-1">
                      <input
                        type="checkbox"
                        checked={selectedTextEdit.isBold}
                        onChange={(e) => commitChange((d) => { if (d.textReplacements[selectedTextEdit.id]) d.textReplacements[selectedTextEdit.id].isBold = e.target.checked; })}
                      />
                      <span>Bold</span>
                    </label>
                    <label className="inline-flex items-center gap-1">
                      <input
                        type="checkbox"
                        checked={selectedTextEdit.isItalic}
                        onChange={(e) => commitChange((d) => { if (d.textReplacements[selectedTextEdit.id]) d.textReplacements[selectedTextEdit.id].isItalic = e.target.checked; })}
                      />
                      <span>Italic</span>
                    </label>
                    <input
                      type="color"
                      aria-label="Text color"
                      value={selectedTextEdit.colorHex}
                      onChange={(e) => commitChange((d) => { if (d.textReplacements[selectedTextEdit.id]) d.textReplacements[selectedTextEdit.id].colorHex = e.target.value; })}
                      className="ml-auto h-7 w-9 cursor-pointer rounded border border-panvas-border-default bg-transparent"
                    />
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        commitChange((d) => {
                          if (d.textReplacements[selectedTextEdit.id]) {
                            d.textReplacements[selectedTextEdit.id].deleted = !selectedTextEdit.deleted;
                          }
                        });
                      }}
                      className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-red-500/40 bg-red-500/10 px-2.5 py-1.5 font-medium text-red-600 hover:bg-red-500/15"
                    >
                      <Trash2 size={13} />
                      <span>{selectedTextEdit.deleted ? 'Restore Text' : 'Delete Text'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        commitChange((d) => { delete d.textReplacements[selectedTextEdit.id]; });
                        setSelectedId(null);
                      }}
                      className="rounded-lg border border-panvas-border-default px-2.5 py-1.5 hover:bg-panvas-bg-hover"
                    >
                      Revert
                    </button>
                  </div>
                </>
              )}
            </div>
          )}

          {activeTool === 'add-text' && (
            <div className="space-y-3">
              <div className="font-semibold text-panvas-text-primary">Add Text</div>
              {!selectedAddition ? (
                <p className="text-panvas-text-secondary">
                  Click anywhere on the PDF page to place a new text annotation, or select an added box to customize it.
                </p>
              ) : (
                <>
                  <textarea
                    rows={3}
                    value={selectedAddition.text}
                    onChange={(e) => {
                      const val = e.target.value;
                      commitChange((d) => {
                        const t = d.textAdditions.find((x) => x.id === selectedAddition.id);
                        if (t) t.text = val;
                      });
                    }}
                    className="w-full rounded-lg border border-panvas-border-default bg-panvas-bg-secondary p-2"
                  />
                  <div className="grid grid-cols-2 gap-2">
                    <select
                      value={selectedAddition.fontFamily}
                      onChange={(e) => {
                        const ff = e.target.value as PdfStandardFontFamily;
                        commitChange((d) => {
                          const t = d.textAdditions.find((x) => x.id === selectedAddition.id);
                          if (t) t.fontFamily = ff;
                        });
                      }}
                      className="rounded-lg border border-panvas-border-default bg-panvas-bg-secondary px-2 py-1.5"
                    >
                      <option value="helvetica">Helvetica</option>
                      <option value="times">Times Roman</option>
                      <option value="courier">Courier</option>
                    </select>
                    <input
                      type="number"
                      min={6}
                      max={72}
                      value={selectedAddition.fontSizePt}
                      onChange={(e) => {
                        const sz = Math.max(6, Math.min(72, Number(e.target.value) || 14));
                        commitChange((d) => {
                          const t = d.textAdditions.find((x) => x.id === selectedAddition.id);
                          if (t) t.fontSizePt = sz;
                        });
                      }}
                      className="rounded-lg border border-panvas-border-default bg-panvas-bg-secondary px-2 py-1.5"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      commitChange((d) => { d.textAdditions = d.textAdditions.filter((x) => x.id !== selectedAddition.id); });
                      setSelectedId(null);
                    }}
                    className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-red-500/40 bg-red-500/10 py-1.5 font-medium text-red-600"
                  >
                    <Trash2 size={13} /><span>Remove Text Box</span>
                  </button>
                </>
              )}
            </div>
          )}

          {activeTool === 'images' && (
            <div className="space-y-3">
              <div className="font-semibold text-panvas-text-primary">Images & Logos</div>
              <button
                type="button"
                onClick={() => insertImageInputRef.current?.click()}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-panvas-border-default bg-panvas-bg-secondary py-2 font-medium hover:bg-panvas-bg-hover"
              >
                <ImagePlus size={14} /><span>Insert Image (PNG/JPG/WebP)</span>
              </button>
              {selectedExtractedImg && (
                <div className="space-y-2 rounded-lg border border-panvas-border-default bg-panvas-bg-secondary p-3">
                  <div className="font-medium">Detected Page Image</div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        replaceTargetImageRef.current = selectedExtractedImg;
                        replaceImageInputRef.current?.click();
                      }}
                      className="flex-1 rounded-lg border border-panvas-border-default bg-panvas-bg-elevated py-1.5 font-medium hover:bg-panvas-bg-hover"
                    >
                      Replace
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const id = `img-del-${selectedExtractedImg.id}`;
                        commitChange((d) => {
                          d.imageEdits.push({
                            id,
                            pageNumber: selectedExtractedImg.pageNumber,
                            action: 'delete',
                            originalBbox: { ...selectedExtractedImg.bbox },
                            targetBbox: { ...selectedExtractedImg.bbox },
                            backgroundHex: selectedExtractedImg.backgroundHex,
                          });
                        });
                        setSelectedId(null);
                      }}
                      className="flex-1 rounded-lg border border-red-500/40 bg-red-500/10 py-1.5 font-medium text-red-600"
                    >
                      Delete
                    </button>
                  </div>
                </div>
              )}
              {selectedImageEdit && selectedImageEdit.action !== 'delete' && (
                <div className="space-y-2 rounded-lg border border-panvas-border-default bg-panvas-bg-secondary p-3">
                  <div className="font-medium">Placed Image Size</div>
                  <label className="block space-y-1">
                    <span className="text-panvas-text-secondary">Width ({Math.round(selectedImageEdit.targetBbox.width)} pt)</span>
                    <input
                      type="range"
                      min={24}
                      max={Math.round(pageWidthPt)}
                      value={Math.round(selectedImageEdit.targetBbox.width)}
                      onChange={(e) => {
                        const nextW = Number(e.target.value);
                        const ratio = selectedImageEdit.targetBbox.height / Math.max(1, selectedImageEdit.targetBbox.width);
                        commitChange((d) => {
                          const target = d.imageEdits.find((x) => x.id === selectedImageEdit.id);
                          if (target) {
                            target.targetBbox.width = nextW;
                            target.targetBbox.height = Math.max(16, Math.round(nextW * ratio));
                          }
                        });
                      }}
                      className="w-full"
                    />
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      commitChange((d) => { d.imageEdits = d.imageEdits.filter((x) => x.id !== selectedImageEdit.id); });
                      setSelectedId(null);
                    }}
                    className="inline-flex w-full items-center justify-center gap-1 rounded-lg border border-red-500/40 bg-red-500/10 py-1.5 text-red-600"
                  >
                    <Trash2 size={13} /><span>Remove Placed Image</span>
                  </button>
                </div>
              )}
            </div>
          )}

          {activeTool === 'sign' && (
            <div className="space-y-3">
              <div className="font-semibold text-panvas-text-primary">Signature Pad</div>
              <p className="text-panvas-text-secondary">Draw a handwritten signature or upload an image stamp to embed onto Page {pageNumber}.</p>
              <canvas
                ref={sigCanvasRef}
                width={260}
                height={110}
                onPointerDown={handleSigPointerDown}
                onPointerMove={handleSigPointerMove}
                onPointerUp={handleSigPointerUp}
                onPointerLeave={handleSigPointerUp}
                className="w-full touch-none rounded-lg border border-panvas-border-default bg-white"
              />
              <div className="flex items-center gap-2">
                <input
                  type="color"
                  aria-label="Signature ink color"
                  value={sigColor}
                  onChange={(e) => setSigColor(e.target.value)}
                  className="h-7 w-9 cursor-pointer rounded border border-panvas-border-default"
                />
                <button
                  type="button"
                  onClick={handleClearSignaturePad}
                  className="rounded-lg border border-panvas-border-default px-2.5 py-1.5 hover:bg-panvas-bg-hover"
                >
                  Clear
                </button>
                <button
                  type="button"
                  disabled={!sigHasInk}
                  onClick={() => void handlePlaceDrawnSignature()}
                  className="ml-auto rounded-lg bg-panvas-accent-blue px-3 py-1.5 font-medium text-white disabled:opacity-40"
                >
                  Place on Page
                </button>
              </div>
              <button
                type="button"
                onClick={() => insertImageInputRef.current?.click()}
                className="w-full rounded-lg border border-panvas-border-default bg-panvas-bg-secondary py-1.5 font-medium hover:bg-panvas-bg-hover"
              >
                Or Upload Signature Image…
              </button>
            </div>
          )}

          {activeTool === 'whiteout' && (
            <div className="space-y-3">
              <div className="font-semibold text-panvas-text-primary">Whiteout & Redact</div>
              <p className="text-panvas-text-secondary">
                Drag rectangles across sensitive content. Redact mode permanently flattens underlying text & vectors on save.
              </p>
              {selectedWhiteout && (
                <button
                  type="button"
                  onClick={() => {
                    commitChange((d) => { d.whiteoutRedacts = d.whiteoutRedacts.filter((w) => w.id !== selectedWhiteout.id); });
                    setSelectedId(null);
                  }}
                  className="inline-flex w-full items-center justify-center gap-1 rounded-lg border border-red-500/40 bg-red-500/10 py-1.5 text-red-600"
                >
                  <Trash2 size={13} /><span>Remove Selected Box</span>
                </button>
              )}
              {pageWhiteouts.length > 0 && (
                <div className="text-panvas-text-tertiary">
                  {pageWhiteouts.length} box(es) queued on Page {pageNumber}.
                </div>
              )}
            </div>
          )}

          {activeTool === 'forms' && (
            <div className="space-y-3">
              <div className="font-semibold text-panvas-text-primary">AcroForm Fields</div>
              <label className="flex items-center gap-2 rounded-lg border border-panvas-border-default bg-panvas-bg-secondary p-2.5">
                <input
                  type="checkbox"
                  checked={flattenForms}
                  onChange={(e) => setFlattenForms(e.target.checked)}
                />
                <span>Flatten form fields on save</span>
              </label>
              {pageForms.length === 0 ? (
                <p className="text-panvas-text-secondary">No interactive AcroForm fields detected on Page {pageNumber}.</p>
              ) : (
                <div className="space-y-2">
                  {pageForms.map((f) => {
                    const upd = pending.formUpdates[f.name];
                    return (
                      <div key={f.id} className="space-y-1 rounded-lg border border-panvas-border-default bg-panvas-bg-secondary p-2">
                        <div className="font-medium text-panvas-text-primary truncate">{f.name}</div>
                        {f.kind === 'checkbox' ? (
                          <label className="inline-flex items-center gap-2">
                            <input
                              type="checkbox"
                              checked={upd?.checked ?? f.checked}
                              disabled={f.readOnly}
                              onChange={(e) => {
                                const checked = e.target.checked;
                                commitChange((d) => {
                                  d.formUpdates[f.name] = { pageNumber, name: f.name, kind: 'checkbox', checked };
                                });
                              }}
                            />
                            <span>Checked</span>
                          </label>
                        ) : f.kind === 'dropdown' || f.kind === 'radio' ? (
                          <select
                            value={upd?.textValue ?? f.textValue}
                            disabled={f.readOnly}
                            onChange={(e) => {
                              const textValue = e.target.value;
                              commitChange((d) => {
                                d.formUpdates[f.name] = { pageNumber, name: f.name, kind: f.kind, textValue };
                              });
                            }}
                            className="w-full rounded border border-panvas-border-default bg-panvas-bg-elevated px-2 py-1"
                          >
                            {f.options.map((opt) => <option key={opt} value={opt}>{opt}</option>)}
                          </select>
                        ) : (
                          <input
                            type="text"
                            value={upd?.textValue ?? f.textValue}
                            disabled={f.readOnly}
                            onChange={(e) => {
                              const textValue = e.target.value;
                              commitChange((d) => {
                                d.formUpdates[f.name] = { pageNumber, name: f.name, kind: 'text', textValue };
                              });
                            }}
                            className="w-full rounded border border-panvas-border-default bg-panvas-bg-elevated px-2 py-1"
                          />
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </aside>
      </div>

      {/* Hidden File Inputs for Insert & Replace Image */}
      <input
        ref={insertImageInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) void handleInsertImageBytes(f, null);
        }}
        className="hidden"
      />
      <input
        ref={replaceImageInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          const target = replaceTargetImageRef.current;
          replaceTargetImageRef.current = null;
          if (f && target) void handleInsertImageBytes(f, target);
        }}
        className="hidden"
      />
    </div>
  );

  if (embedded) return body;

  return (
    <div className="fixed inset-0 z-[1200] flex items-center justify-center bg-black/50 p-3 sm:p-5" role="dialog" aria-modal="true" aria-label="Edit PDF Content">
      <div className="flex h-[90vh] w-full max-w-6xl overflow-hidden rounded-2xl border border-panvas-border-default bg-panvas-bg-primary shadow-2xl">
        {body}
      </div>
    </div>
  );
}
