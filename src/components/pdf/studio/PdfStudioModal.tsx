import React, { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Combine,
  Download,
  FileArchive,
  FileCheck2,
  FilePlus2,
  FileSpreadsheet,
  FileText,
  Hash,
  Images,
  Layers,
  PenLine,
  Scissors,
  ShieldCheck,
  Stamp,
  Trash2,
  Upload,
  X,
  type LucideIcon,
} from 'lucide-react';
import {
  addPageNumbersToPdf,
  compressPdfDocument,
  convertPdfBytesToOfficeFile,
  flattenWorkspacePdfAnnotations,
  imagesToPdf,
  mergePdfDocuments,
  pdfToImagesZip,
  readPdfMetadata,
  splitOrExtractPdf,
  updateOrScrubPdfMetadata,
  watermarkPdfDocument,
  type CompressPreset,
  type ImagesToPdfItem,
  type PageNumberFormat,
  type PageNumberPlacement,
  type PdfMetadataInfo,
  type ToolkitProgress,
} from './pdfToolkitEngine';
import { formatBytesHuman, persistPdfBytesInWorkspace, triggerBrowserDownload } from './pdfStudioShared';
import type { PdfPageState } from '@/types/notebook';
import { useAuthStore } from '@/stores/authStore';
import { useWorkspaceStore } from '@/stores/workspaceStore';
import { useUIStore } from '@/stores/uiStore';
import { hasProFeature } from '@/lib/proExtensionRegistry';

const LazyPdfContentEditorModal = React.lazy(() => import('./PdfContentEditorModal'));

export type PdfStudioToolId =
  | 'edit'
  | 'merge'
  | 'split'
  | 'compress'
  | 'images'
  | 'watermark'
  | 'numbers'
  | 'office'
  | 'metadata';

export interface PdfStudioModalProps {
  open: boolean;
  onClose: () => void;
  initialTool?: PdfStudioToolId;
  initialPage?: number;
  pdfBytes?: Uint8Array | null;
  fileName?: string;
  workspaceId?: string | null;
  notebookId?: string | null;
  sectionId?: string | null;
  ownerPageId?: string | null;
  pdfDataId?: string | null;
  pageState?: PdfPageState;
  onActivePdfUpdated?: (result: { mode: 'replace' | 'new-page'; nextBytes: Uint8Array; nextPdfDataId?: string; nextPageId?: string }) => void;
}

const STUDIO_TOOLS: ReadonlyArray<{ id: PdfStudioToolId; label: string; icon: LucideIcon }> = [
  { id: 'edit', label: 'Edit Content', icon: PenLine },
  { id: 'merge', label: 'Merge PDFs', icon: Combine },
  { id: 'split', label: 'Split & Extract', icon: Scissors },
  { id: 'compress', label: 'Compress PDF', icon: FileArchive },
  { id: 'images', label: 'PDF ↔ Images', icon: Images },
  { id: 'watermark', label: 'Watermark', icon: Stamp },
  { id: 'numbers', label: 'Page Numbers', icon: Hash },
  { id: 'office', label: 'PDF → Word / PPT', icon: FileSpreadsheet },
  { id: 'metadata', label: 'Metadata & Flatten', icon: Layers },
];

export default function PdfStudioModal({
  open,
  onClose,
  initialTool = 'merge',
  initialPage = 1,
  pdfBytes = null,
  fileName = 'document.pdf',
  workspaceId,
  notebookId,
  sectionId,
  ownerPageId,
  pdfDataId,
  pageState,
  onActivePdfUpdated,
}: PdfStudioModalProps) {
  const userId = useAuthStore((s) => s.user?.id ?? null);
  const storeWorkspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
  const notebookPages = useWorkspaceStore((s) => s.notebookPages);
  const showToast = useUIStore((s) => s.showToast);

  const effectiveWorkspaceId = workspaceId ?? storeWorkspaceId;

  const [activeTool, setActiveTool] = useState<PdfStudioToolId>(initialTool);
  const [sourceBytes, setSourceBytes] = useState<Uint8Array | null>(pdfBytes);
  const [sourceName, setSourceName] = useState<string>(fileName);
  const [activePageId, setActivePageId] = useState<string | null | undefined>(ownerPageId);
  const [activePdfDataId, setActivePdfDataId] = useState<string | null | undefined>(pdfDataId);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<ToolkitProgress | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  // Workspace PDFs available in dropdowns/merge
  const workspacePdfPages = React.useMemo(
    () => notebookPages.filter((p) => p.type === 'pdf' && p.pdfDataId && !p.deletedAt),
    [notebookPages],
  );

  useEffect(() => {
    if (!open) return;
    setActiveTool(initialTool);
    setSourceBytes(pdfBytes ?? null);
    setSourceName(fileName || 'document.pdf');
    setActivePageId(ownerPageId);
    setActivePdfDataId(pdfDataId);
    setProgress(null);
  }, [open, initialTool, pdfBytes, fileName, ownerPageId, pdfDataId]);

  useEffect(() => () => {
    abortRef.current?.abort();
  }, []);

  // Merge state
  const [mergeList, setMergeList] = useState<Array<{ id: string; name: string; bytes: Uint8Array }>>([]);
  // Split state
  const [splitMode, setSplitMode] = useState<'extract-ranges' | 'split-every-n' | 'split-all-single'>('extract-ranges');
  const [splitRangeSpec, setSplitRangeSpec] = useState('1-3');
  const [splitChunkSize, setSplitChunkSize] = useState(2);
  // Compress state
  const [compressPreset, setCompressPreset] = useState<CompressPreset>('balanced');
  const [lastCompressStats, setLastCompressStats] = useState<{
    originalBytes: number;
    compressedBytes: number;
    savedPercent: number;
    bytes: Uint8Array;
  } | null>(null);
  // Images state
  const [imgDirection, setImgDirection] = useState<'pdf-to-img' | 'img-to-pdf'>('pdf-to-img');
  const [imgFormat, setImgFormat] = useState<'png' | 'jpeg'>('png');
  const [imgDpi, setImgDpi] = useState(150);
  const [imgRangeSpec, setImgRangeSpec] = useState('');
  const [imgQueue, setImgQueue] = useState<ImagesToPdfItem[]>([]);
  const [imgPageMode, setImgPageMode] = useState<'fit-a4' | 'native'>('fit-a4');
  // Watermark state
  const [wmKind, setWmKind] = useState<'text' | 'image'>('text');
  const [wmText, setWmText] = useState('CONFIDENTIAL');
  const [wmFontSize, setWmFontSize] = useState(44);
  const [wmOpacity, setWmOpacity] = useState(0.22);
  const [wmRotation, setWmRotation] = useState(35);
  const [wmColor, setWmColor] = useState('#475569');
  const [wmPos, setWmPos] = useState<'center' | 'tiled' | 'bottom-right' | 'top-right'>('center');
  const [wmImage, setWmImage] = useState<{ name: string; bytes: Uint8Array; mimeType: string } | null>(null);
  // Page numbers state
  const [numPlacement, setNumPlacement] = useState<PageNumberPlacement>('bottom-center');
  const [numFormat, setNumFormat] = useState<PageNumberFormat>('n-of-total');
  const [numStart, setNumStart] = useState(1);
  const [numSkipFirst, setNumSkipFirst] = useState(false);
  const [numSize, setNumSize] = useState(10);
  const [numColor, setNumColor] = useState('#3f3f46');
  // Metadata state
  const [meta, setMeta] = useState<PdfMetadataInfo>({
    title: '', author: '', subject: '', keywords: '', creator: '', producer: '', pageCount: 0,
  });

  // Load metadata when entering metadata tab or changing sourceBytes
  useEffect(() => {
    if (!open || !sourceBytes || activeTool !== 'metadata') return;
    let cancelled = false;
    void readPdfMetadata(sourceBytes)
      .then((info) => {
        if (!cancelled) setMeta(info);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [open, sourceBytes, activeTool]);

  const loadWorkspacePdfByDataId = useCallback(async (targetPdfDataId: string, title: string, pId?: string) => {
    try {
      const { canvasRepository } = await import('@/repositories/CanvasRepository');
      const stored = await canvasRepository.getPdf(userId, targetPdfDataId);
      if (!stored?.data?.byteLength) {
        showToast('Could not read selected workspace PDF bytes.', 'error');
        return;
      }
      setSourceBytes(new Uint8Array(stored.data.slice(0)));
      setSourceName(title || stored.fileName || 'document.pdf');
      setActivePdfDataId(targetPdfDataId);
      setActivePageId(pId ?? null);
      setLastCompressStats(null);
      showToast(`Loaded "${title}".`, 'info');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed loading workspace PDF.', 'error');
    }
  }, [showToast, userId]);

  const handleLoadLocalSourcePdf = async (file: File) => {
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      setSourceBytes(bytes);
      setSourceName(file.name);
      setActivePdfDataId(null);
      setActivePageId(null);
      setLastCompressStats(null);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not read local PDF file.', 'error');
    }
  };

  const runWithAbort = async <T,>(fn: (signal: AbortSignal) => Promise<T>): Promise<T | null> => {
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setBusy(true);
    setProgress(null);
    try {
      return await fn(ctrl.signal);
    } catch (err) {
      if (!ctrl.signal.aborted) {
        showToast(err instanceof Error ? err.message : 'PDF operation failed.', 'error');
      }
      return null;
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };

  const saveOrDownloadResult = async (
    bytes: Uint8Array,
    mode: 'replace' | 'new-page' | 'download',
    suggestedName: string,
    successToast: string,
  ) => {
    if (mode === 'download' || !effectiveWorkspaceId) {
      triggerBrowserDownload(bytes, suggestedName, 'application/pdf');
      showToast(successToast, 'success');
      return;
    }

    const res = await persistPdfBytesInWorkspace({
      mode,
      bytes,
      fileName: mode === 'replace' ? sourceName : suggestedName,
      userId,
      workspaceId: effectiveWorkspaceId,
      notebookId,
      sectionId,
      ownerPageId: activePageId,
      pdfDataId: activePdfDataId,
    });

    if (mode === 'replace') {
      setSourceBytes(bytes);
    }
    onActivePdfUpdated?.({
      mode,
      nextBytes: bytes,
      nextPdfDataId: res.pdfDataId,
      nextPageId: res.pageId,
    });
    showToast(successToast, 'success');
  };

  const hasProWord = hasProFeature('word');
  const hasProSlides = hasProFeature('slides');

  if (!open) return null;

  const baseName = sourceName.replace(/\.pdf$/i, '') || 'document';

  const requireSourceBanner = (
    <div className="rounded-xl border border-panvas-border-default bg-panvas-bg-secondary p-4 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="font-semibold text-panvas-text-primary">
            {sourceBytes ? `Active PDF: ${sourceName} (${formatBytesHuman(sourceBytes.byteLength)})` : 'Select a source PDF'}
          </div>
          <div className="text-panvas-text-secondary">
            Pick any PDF from your workspace or open a local `.pdf` file. 100% offline inside Panvas.
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {workspacePdfPages.length > 0 && (
            <select
              aria-label="Choose workspace PDF"
              value={activePdfDataId ?? ''}
              onChange={(e) => {
                const chosen = workspacePdfPages.find((p) => p.pdfDataId === e.target.value);
                if (chosen?.pdfDataId) void loadWorkspacePdfByDataId(chosen.pdfDataId, chosen.title, chosen.id);
              }}
              className="max-w-[220px] rounded-lg border border-panvas-border-default bg-panvas-bg-elevated px-2.5 py-1.5 text-xs"
            >
              <option value="">Workspace PDFs…</option>
              {workspacePdfPages.map((p) => (
                <option key={p.id} value={p.pdfDataId ?? ''}>{p.title}</option>
              ))}
            </select>
          )}
          <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-panvas-border-default bg-panvas-bg-elevated px-3 py-1.5 font-medium hover:bg-panvas-bg-hover">
            <Upload size={13} />
            <span>Open Local PDF</span>
            <input
              type="file"
              accept=".pdf,application/pdf"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (f) void handleLoadLocalSourcePdf(f);
              }}
              className="hidden"
            />
          </label>
        </div>
      </div>
    </div>
  );

  return (
    <div className="fixed inset-0 z-[1200] flex items-center justify-center bg-black/50 p-3 sm:p-5" role="dialog" aria-modal="true" aria-label="Panvas Offline PDF Studio">
      <div className="flex h-[90vh] w-full max-w-6xl overflow-hidden rounded-2xl border border-panvas-border-default bg-panvas-bg-primary text-panvas-text-primary shadow-2xl">
        {/* Sidebar Tool Navigation */}
        <aside className="flex w-52 shrink-0 flex-col border-r border-panvas-border-default bg-panvas-bg-secondary p-3">
          <div className="mb-3 px-2">
            <div className="text-sm font-semibold tracking-tight">PDF Studio</div>
            <div className="text-[11px] text-panvas-text-tertiary">100% Free · Offline</div>
          </div>
          <nav className="flex-1 space-y-1 overflow-y-auto" aria-label="PDF Studio tools">
            {STUDIO_TOOLS.map((tool) => {
              const isSelected = activeTool === tool.id;
              return (
                <button
                  key={tool.id}
                  type="button"
                  onClick={() => setActiveTool(tool.id)}
                  className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium transition-colors ${
                    isSelected
                      ? 'bg-panvas-bg-elevated text-panvas-accent-blue shadow-sm border border-panvas-border-default'
                      : 'text-panvas-text-secondary hover:bg-panvas-bg-hover'
                  }`}
                >
                  <tool.icon size={15} />
                  <span className="truncate">{tool.label}</span>
                </button>
              );
            })}
          </nav>
          <button
            type="button"
            onClick={() => { abortRef.current?.abort(); onClose(); }}
            className="mt-3 flex items-center justify-center gap-1.5 rounded-lg border border-panvas-border-default bg-panvas-bg-elevated py-2 text-xs font-medium hover:bg-panvas-bg-hover"
          >
            <X size={14} /><span>Close Studio</span>
          </button>
        </aside>

        {/* Main Tool Content */}
        <section className="flex min-w-0 flex-1 flex-col overflow-hidden bg-panvas-bg-primary">
          {progress && (
            <div className="border-b border-panvas-border-default bg-panvas-bg-secondary px-4 py-2 text-xs">
              <div className="flex items-center justify-between">
                <span>{progress.label}</span>
                <span className="tabular-nums">{progress.current} / {progress.total}</span>
              </div>
              <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-panvas-bg-tertiary">
                <div
                  className="h-full bg-panvas-accent-blue transition-all"
                  style={{ width: `${progress.total > 0 ? Math.round((progress.current / progress.total) * 100) : 0}%` }}
                />
              </div>
            </div>
          )}

          {activeTool === 'edit' ? (
            sourceBytes ? (
              <Suspense fallback={<div className="grid flex-1 place-content-center text-sm text-panvas-text-secondary">Loading Direct PDF Editor…</div>}>
                <LazyPdfContentEditorModal
                  open
                  embedded
                  onClose={onClose}
                  pdfBytes={sourceBytes}
                  fileName={sourceName}
                  initialPage={initialPage}
                  workspaceId={effectiveWorkspaceId}
                  notebookId={notebookId}
                  sectionId={sectionId}
                  ownerPageId={activePageId}
                  pdfDataId={activePdfDataId}
                  onPdfBytesSaved={(r) => {
                    if (r.mode === 'replace') setSourceBytes(r.nextBytes);
                    onActivePdfUpdated?.(r);
                  }}
                />
              </Suspense>
            ) : (
              <div className="p-6 space-y-4">
                {requireSourceBanner}
                <p className="text-xs text-panvas-text-secondary">
                  Choose a PDF above to edit its text blocks, images, signatures, whiteout/redaction bars, or AcroForm fields directly.
                </p>
              </div>
            )
          ) : (
            <div className="min-h-0 flex-1 overflow-y-auto p-6 space-y-5 text-xs">
              {activeTool !== 'merge' && !(activeTool === 'images' && imgDirection === 'img-to-pdf') && requireSourceBanner}

              {/* 1. MERGE PDFs */}
              {activeTool === 'merge' && (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h2 className="text-base font-semibold">Merge PDFs</h2>
                      <p className="text-panvas-text-secondary">Combine multiple PDFs cleanly in exact order.</p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {sourceBytes && !mergeList.some((m) => m.id === 'current-active') && (
                        <button
                          type="button"
                          onClick={() => setMergeList((prev) => [...prev, { id: 'current-active', name: sourceName, bytes: sourceBytes }])}
                          className="rounded-lg border border-panvas-border-default bg-panvas-bg-elevated px-3 py-1.5 font-medium hover:bg-panvas-bg-hover"
                        >
                          + Add Active PDF
                        </button>
                      )}
                      {workspacePdfPages.length > 0 && (
                        <select
                          aria-label="Add workspace PDF to merge queue"
                          value=""
                          onChange={(e) => {
                            const chosen = workspacePdfPages.find((p) => p.pdfDataId === e.target.value);
                            if (!chosen?.pdfDataId) return;
                            void (async () => {
                              const { canvasRepository } = await import('@/repositories/CanvasRepository');
                              const s = await canvasRepository.getPdf(userId, chosen.pdfDataId!);
                              if (s?.data?.byteLength) {
                                setMergeList((prev) => [
                                  ...prev,
                                  { id: `ws-${Date.now()}-${chosen.id}`, name: chosen.title, bytes: new Uint8Array(s.data.slice(0)) },
                                ]);
                              }
                            })();
                          }}
                          className="rounded-lg border border-panvas-border-default bg-panvas-bg-elevated px-2.5 py-1.5"
                        >
                          <option value="">+ Add from Workspace…</option>
                          {workspacePdfPages.map((p) => <option key={p.id} value={p.pdfDataId ?? ''}>{p.title}</option>)}
                        </select>
                      )}
                      <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-panvas-border-default bg-panvas-bg-elevated px-3 py-1.5 font-medium hover:bg-panvas-bg-hover">
                        <Upload size={13} /><span>Add Local PDFs</span>
                        <input
                          type="file"
                          multiple
                          accept=".pdf,application/pdf"
                          onChange={(e) => {
                            const files = Array.from(e.target.files ?? []);
                            e.target.value = '';
                            void Promise.all(
                              files.map(async (f, i) => ({
                                id: `local-${Date.now()}-${i}`,
                                name: f.name,
                                bytes: new Uint8Array(await f.arrayBuffer()),
                              })),
                            ).then((items) => setMergeList((prev) => [...prev, ...items]));
                          }}
                          className="hidden"
                        />
                      </label>
                    </div>
                  </div>

                  {mergeList.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-panvas-border-default p-8 text-center text-panvas-text-secondary">
                      Add two or more PDFs above, reorder them, then merge offline.
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {mergeList.map((item, idx) => (
                        <div key={item.id} className="flex items-center justify-between rounded-lg border border-panvas-border-default bg-panvas-bg-elevated px-3 py-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="w-5 text-panvas-text-tertiary tabular-nums">{idx + 1}.</span>
                            <FileText size={14} className="shrink-0 text-panvas-text-secondary" />
                            <span className="truncate font-medium">{item.name}</span>
                            <span className="text-panvas-text-tertiary">({formatBytesHuman(item.bytes.byteLength)})</span>
                          </div>
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              disabled={idx === 0}
                              onClick={() => setMergeList((prev) => {
                                const next = [...prev];
                                [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
                                return next;
                              })}
                              className="rounded p-1 hover:bg-panvas-bg-hover disabled:opacity-30"
                              aria-label="Move up"
                            >
                              <ArrowUp size={13} />
                            </button>
                            <button
                              type="button"
                              disabled={idx === mergeList.length - 1}
                              onClick={() => setMergeList((prev) => {
                                const next = [...prev];
                                [next[idx + 1], next[idx]] = [next[idx], next[idx + 1]];
                                return next;
                              })}
                              className="rounded p-1 hover:bg-panvas-bg-hover disabled:opacity-30"
                              aria-label="Move down"
                            >
                              <ArrowDown size={13} />
                            </button>
                            <button
                              type="button"
                              onClick={() => setMergeList((prev) => prev.filter((x) => x.id !== item.id))}
                              className="rounded p-1 text-red-600 hover:bg-red-500/10"
                              aria-label="Remove PDF"
                            >
                              <Trash2 size={13} />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={busy || mergeList.length < 2}
                      onClick={() => void runWithAbort(async (signal) => {
                        const res = await mergePdfDocuments(mergeList, { signal, onProgress: setProgress });
                        await saveOrDownloadResult(res.bytes, 'download', 'merged-document.pdf', `Merged ${res.sourceCount} PDFs (${res.pageCount} pages).`);
                      })}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-panvas-border-default bg-panvas-bg-elevated px-3 py-2 font-medium hover:bg-panvas-bg-hover disabled:opacity-40"
                    >
                      <Download size={14} /><span>Merge & Download</span>
                    </button>
                    {effectiveWorkspaceId && (
                      <button
                        type="button"
                        disabled={busy || mergeList.length < 2}
                        onClick={() => void runWithAbort(async (signal) => {
                          const res = await mergePdfDocuments(mergeList, { signal, onProgress: setProgress });
                          await saveOrDownloadResult(res.bytes, 'new-page', 'Merged Document.pdf', `Merged ${res.pageCount} pages into Workspace.`);
                        })}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-panvas-accent-blue px-3 py-2 font-semibold text-white hover:opacity-95 disabled:opacity-40"
                      >
                        <FilePlus2 size={14} /><span>Merge & Save to Workspace</span>
                      </button>
                    )}
                  </div>
                </div>
              )}

              {/* 2. SPLIT & EXTRACT */}
              {activeTool === 'split' && (
                <div className="space-y-4">
                  <h2 className="text-base font-semibold">Split & Extract Pages</h2>
                  <div className="flex flex-wrap gap-2">
                    {([
                      ['extract-ranges', 'Extract Page Ranges'],
                      ['split-every-n', 'Split Every N Pages'],
                      ['split-all-single', 'Separate All Pages (ZIP)'],
                    ] as const).map(([m, label]) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setSplitMode(m)}
                        className={`rounded-lg border px-3 py-1.5 font-medium ${splitMode === m ? 'border-panvas-accent-blue bg-panvas-accent-blue/10 text-panvas-accent-blue' : 'border-panvas-border-default bg-panvas-bg-elevated'}`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  {splitMode === 'extract-ranges' && (
                    <label className="block max-w-sm space-y-1">
                      <span className="text-panvas-text-secondary">Page ranges (e.g. `1-3, 5, 8-10`)</span>
                      <input
                        type="text"
                        value={splitRangeSpec}
                        onChange={(e) => setSplitRangeSpec(e.target.value)}
                        className="w-full rounded-lg border border-panvas-border-default bg-panvas-bg-secondary px-3 py-2"
                      />
                    </label>
                  )}
                  {splitMode === 'split-every-n' && (
                    <label className="block max-w-xs space-y-1">
                      <span className="text-panvas-text-secondary">Pages per output file</span>
                      <input
                        type="number"
                        min={1}
                        max={500}
                        value={splitChunkSize}
                        onChange={(e) => setSplitChunkSize(Math.max(1, Number(e.target.value) || 1))}
                        className="w-full rounded-lg border border-panvas-border-default bg-panvas-bg-secondary px-3 py-2"
                      />
                    </label>
                  )}
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={busy || !sourceBytes}
                      onClick={() => void runWithAbort(async (signal) => {
                        const res = await splitOrExtractPdf(sourceBytes!, {
                          mode: splitMode,
                          rangeSpec: splitRangeSpec,
                          chunkSize: splitChunkSize,
                          baseName,
                          signal,
                          onProgress: setProgress,
                        });
                        if (res.zipBytes) {
                          triggerBrowserDownload(res.zipBytes, `${baseName}-split.zip`, 'application/zip');
                          showToast(`Exported ${res.chunks.length} split PDFs as ZIP.`, 'success');
                        } else if (res.chunks[0]) {
                          triggerBrowserDownload(res.chunks[0].bytes, res.chunks[0].fileName, 'application/pdf');
                          showToast(`Extracted ${res.chunks[0].pageCount} page(s).`, 'success');
                        }
                      })}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-panvas-border-default bg-panvas-bg-elevated px-3 py-2 font-medium hover:bg-panvas-bg-hover disabled:opacity-40"
                    >
                      <Download size={14} /><span>{splitMode === 'extract-ranges' ? 'Download Extracted PDF' : 'Download Split ZIP'}</span>
                    </button>
                    {effectiveWorkspaceId && splitMode === 'extract-ranges' && (
                      <button
                        type="button"
                        disabled={busy || !sourceBytes}
                        onClick={() => void runWithAbort(async (signal) => {
                          const res = await splitOrExtractPdf(sourceBytes!, {
                            mode: 'extract-ranges',
                            rangeSpec: splitRangeSpec,
                            baseName,
                            signal,
                            onProgress: setProgress,
                          });
                          if (res.chunks[0]) {
                            await saveOrDownloadResult(
                              res.chunks[0].bytes,
                              'new-page',
                              `${baseName} (Pages ${res.chunks[0].pageRange}).pdf`,
                              `Saved extracted PDF (${res.chunks[0].pageCount} pages) to Workspace.`,
                            );
                          }
                        })}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-panvas-accent-blue px-3 py-2 font-semibold text-white disabled:opacity-40"
                      >
                        <FilePlus2 size={14} /><span>Extract & Save as New PDF</span>
                      </button>
                    )}
                  </div>
                </div>
              )}

              {/* 3. COMPRESS PDF */}
              {activeTool === 'compress' && (
                <div className="space-y-4">
                  <h2 className="text-base font-semibold">Compress PDF</h2>
                  <div className="grid gap-3 sm:grid-cols-3">
                    {([
                      ['lossless', 'Lossless Optimize', 'Rebuilds streams with zero quality loss; keeps vector text sharp.'],
                      ['balanced', 'Balanced (Recommended)', '150 DPI · 78% JPEG; ideal size/clarity ratio for large scans.'],
                      ['strong', 'Strong Compress', '110 DPI · 60% JPEG; maximum file-size reduction for sharing.'],
                    ] as const).map(([preset, title, desc]) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setCompressPreset(preset)}
                        className={`rounded-xl border p-3 text-left transition-colors ${
                          compressPreset === preset
                            ? 'border-panvas-accent-blue bg-panvas-accent-blue/10'
                            : 'border-panvas-border-default bg-panvas-bg-elevated hover:bg-panvas-bg-hover'
                        }`}
                      >
                        <div className="font-semibold text-panvas-text-primary">{title}</div>
                        <p className="mt-1 text-panvas-text-secondary">{desc}</p>
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    disabled={busy || !sourceBytes}
                    onClick={() => void runWithAbort(async (signal) => {
                      const res = await compressPdfDocument(sourceBytes!, compressPreset, { signal, onProgress: setProgress });
                      setLastCompressStats({
                        originalBytes: res.originalBytes,
                        compressedBytes: res.compressedBytes,
                        savedPercent: res.savedPercent,
                        bytes: res.bytes,
                      });
                    })}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-panvas-accent-blue px-3.5 py-2 font-semibold text-white disabled:opacity-40"
                  >
                    <FileArchive size={14} /><span>Run Compression Preview</span>
                  </button>

                  {lastCompressStats && (
                    <div className="space-y-3 rounded-xl border border-panvas-border-default bg-panvas-bg-elevated p-4">
                      <div className="flex flex-wrap items-center gap-6">
                        <div>
                          <div className="text-panvas-text-tertiary">Original</div>
                          <div className="text-sm font-semibold tabular-nums">{formatBytesHuman(lastCompressStats.originalBytes)}</div>
                        </div>
                        <div>
                          <div className="text-panvas-text-tertiary">Compressed</div>
                          <div className="text-sm font-semibold tabular-nums">{formatBytesHuman(lastCompressStats.compressedBytes)}</div>
                        </div>
                        <div>
                          <div className="text-panvas-text-tertiary">Reduction</div>
                          <div className="text-sm font-semibold text-panvas-accent-blue tabular-nums">{lastCompressStats.savedPercent}% saved</div>
                        </div>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => triggerBrowserDownload(lastCompressStats.bytes, `${baseName}-compressed.pdf`, 'application/pdf')}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-panvas-border-default bg-panvas-bg-secondary px-3 py-1.5 font-medium"
                        >
                          <Download size={13} /><span>Download Compressed</span>
                        </button>
                        {effectiveWorkspaceId && (
                          <button
                            type="button"
                            onClick={() => void saveOrDownloadResult(lastCompressStats.bytes, 'new-page', `${baseName} (Compressed).pdf`, 'Saved compressed copy to Workspace.')}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-panvas-border-default bg-panvas-bg-secondary px-3 py-1.5 font-medium"
                          >
                            <FilePlus2 size={13} /><span>Save as New PDF</span>
                          </button>
                        )}
                        {effectiveWorkspaceId && activePdfDataId && (
                          <button
                            type="button"
                            onClick={() => void saveOrDownloadResult(lastCompressStats.bytes, 'replace', sourceName, 'Replaced active PDF with compressed version.')}
                            className="inline-flex items-center gap-1.5 rounded-lg bg-panvas-accent-blue px-3 py-1.5 font-semibold text-white"
                          >
                            <FileCheck2 size={13} /><span>Replace Active PDF</span>
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* 4. PDF <-> IMAGES */}
              {activeTool === 'images' && (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="text-base font-semibold">PDF ↔ Images Converter</h2>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => setImgDirection('pdf-to-img')}
                        className={`rounded-lg border px-3 py-1.5 font-medium ${imgDirection === 'pdf-to-img' ? 'border-panvas-accent-blue bg-panvas-accent-blue/10 text-panvas-accent-blue' : 'border-panvas-border-default bg-panvas-bg-elevated'}`}
                      >
                        PDF → Images (ZIP)
                      </button>
                      <button
                        type="button"
                        onClick={() => setImgDirection('img-to-pdf')}
                        className={`rounded-lg border px-3 py-1.5 font-medium ${imgDirection === 'img-to-pdf' ? 'border-panvas-accent-blue bg-panvas-accent-blue/10 text-panvas-accent-blue' : 'border-panvas-border-default bg-panvas-bg-elevated'}`}
                      >
                        Images → PDF
                      </button>
                    </div>
                  </div>

                  {imgDirection === 'pdf-to-img' ? (
                    <div className="space-y-3 rounded-xl border border-panvas-border-default bg-panvas-bg-elevated p-4">
                      <div className="grid gap-3 sm:grid-cols-3">
                        <label className="space-y-1">
                          <span className="text-panvas-text-secondary">Image format</span>
                          <select value={imgFormat} onChange={(e) => setImgFormat(e.target.value as 'png' | 'jpeg')} className="w-full rounded-lg border border-panvas-border-default bg-panvas-bg-secondary px-2.5 py-1.5">
                            <option value="png">PNG (Lossless)</option>
                            <option value="jpeg">JPEG (Compact)</option>
                          </select>
                        </label>
                        <label className="space-y-1">
                          <span className="text-panvas-text-secondary">Resolution</span>
                          <select value={String(imgDpi)} onChange={(e) => setImgDpi(Number(e.target.value))} className="w-full rounded-lg border border-panvas-border-default bg-panvas-bg-secondary px-2.5 py-1.5">
                            <option value="110">110 DPI</option>
                            <option value="150">150 DPI (Standard)</option>
                            <option value="220">220 DPI (Crisp)</option>
                          </select>
                        </label>
                        <label className="space-y-1">
                          <span className="text-panvas-text-secondary">Page range (blank = all)</span>
                          <input type="text" placeholder="e.g. 1-5" value={imgRangeSpec} onChange={(e) => setImgRangeSpec(e.target.value)} className="w-full rounded-lg border border-panvas-border-default bg-panvas-bg-secondary px-2.5 py-1.5" />
                        </label>
                      </div>
                      <button
                        type="button"
                        disabled={busy || !sourceBytes}
                        onClick={() => void runWithAbort(async (signal) => {
                          const res = await pdfToImagesZip(sourceBytes!, {
                            format: imgFormat, dpi: imgDpi, rangeSpec: imgRangeSpec, baseName, signal, onProgress: setProgress,
                          });
                          triggerBrowserDownload(res.zipBytes, `${baseName}-images.zip`, 'application/zip');
                          showToast(`Exported ${res.images.length} image(s) as ZIP.`, 'success');
                        })}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-panvas-accent-blue px-3.5 py-2 font-semibold text-white disabled:opacity-40"
                      >
                        <Download size={14} /><span>Export Images ZIP</span>
                      </button>
                    </div>
                  ) : (
                    <div className="space-y-3 rounded-xl border border-panvas-border-default bg-panvas-bg-elevated p-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-panvas-border-default bg-panvas-bg-secondary px-3 py-1.5 font-medium hover:bg-panvas-bg-hover">
                          <Upload size={13} /><span>Select Images (PNG, JPG, WebP)</span>
                          <input
                            type="file"
                            multiple
                            accept="image/png,image/jpeg,image/webp"
                            onChange={(e) => {
                              const files = Array.from(e.target.files ?? []);
                              e.target.value = '';
                              void Promise.all(
                                files.map(async (f) => ({
                                  name: f.name,
                                  bytes: new Uint8Array(await f.arrayBuffer()),
                                  mimeType: f.type,
                                })),
                              ).then((items) => setImgQueue((prev) => [...prev, ...items]));
                            }}
                            className="hidden"
                          />
                        </label>
                        <select value={imgPageMode} onChange={(e) => setImgPageMode(e.target.value as 'fit-a4' | 'native')} className="rounded-lg border border-panvas-border-default bg-panvas-bg-secondary px-2.5 py-1.5">
                          <option value="fit-a4">Fit inside A4 pages</option>
                          <option value="native">Match each image size</option>
                        </select>
                      </div>
                      {imgQueue.length > 0 && (
                        <div className="space-y-1.5">
                          {imgQueue.map((item, idx) => (
                            <div key={`${item.name}-${idx}`} className="flex items-center justify-between rounded-lg border border-panvas-border-subtle bg-panvas-bg-secondary px-3 py-1.5">
                              <span className="truncate">{idx + 1}. {item.name}</span>
                              <div className="flex gap-1">
                                <button type="button" disabled={idx === 0} onClick={() => setImgQueue((p) => { const n = [...p]; [n[idx - 1], n[idx]] = [n[idx], n[idx - 1]]; return n; })} className="rounded p-1 disabled:opacity-30"><ArrowUp size={12} /></button>
                                <button type="button" disabled={idx === imgQueue.length - 1} onClick={() => setImgQueue((p) => { const n = [...p]; [n[idx + 1], n[idx]] = [n[idx], n[idx + 1]]; return n; })} className="rounded p-1 disabled:opacity-30"><ArrowDown size={12} /></button>
                                <button type="button" onClick={() => setImgQueue((p) => p.filter((_, i) => i !== idx))} className="rounded p-1 text-red-600"><Trash2 size={12} /></button>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          disabled={busy || imgQueue.length === 0}
                          onClick={() => void runWithAbort(async (signal) => {
                            const out = await imagesToPdf(imgQueue, { pageMode: imgPageMode, signal, onProgress: setProgress });
                            triggerBrowserDownload(out, 'images-combined.pdf', 'application/pdf');
                            showToast('Downloaded combined PDF.', 'success');
                          })}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-panvas-border-default bg-panvas-bg-secondary px-3 py-2 font-medium disabled:opacity-40"
                        >
                          <Download size={14} /><span>Download PDF</span>
                        </button>
                        {effectiveWorkspaceId && (
                          <button
                            type="button"
                            disabled={busy || imgQueue.length === 0}
                            onClick={() => void runWithAbort(async (signal) => {
                              const out = await imagesToPdf(imgQueue, { pageMode: imgPageMode, signal, onProgress: setProgress });
                              await saveOrDownloadResult(out, 'new-page', 'Images Document.pdf', 'Created PDF from images in Workspace.');
                            })}
                            className="inline-flex items-center gap-1.5 rounded-lg bg-panvas-accent-blue px-3 py-2 font-semibold text-white disabled:opacity-40"
                          >
                            <FilePlus2 size={14} /><span>Create PDF in Workspace</span>
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* 5. WATERMARK */}
              {activeTool === 'watermark' && (
                <div className="space-y-4">
                  <h2 className="text-base font-semibold">Watermark PDF</h2>
                  <div className="grid gap-3 rounded-xl border border-panvas-border-default bg-panvas-bg-elevated p-4 sm:grid-cols-2">
                    <label className="space-y-1">
                      <span className="text-panvas-text-secondary">Watermark Type</span>
                      <select value={wmKind} onChange={(e) => setWmKind(e.target.value as 'text' | 'image')} className="w-full rounded-lg border border-panvas-border-default bg-panvas-bg-secondary px-2.5 py-1.5">
                        <option value="text">Text Watermark</option>
                        <option value="image">Image Logo Watermark</option>
                      </select>
                    </label>
                    <label className="space-y-1">
                      <span className="text-panvas-text-secondary">Placement</span>
                      <select value={wmPos} onChange={(e) => setWmPos(e.target.value as typeof wmPos)} className="w-full rounded-lg border border-panvas-border-default bg-panvas-bg-secondary px-2.5 py-1.5">
                        <option value="center">Center Diagonal</option>
                        <option value="tiled">Tiled Pattern</option>
                        <option value="bottom-right">Bottom Right Stamp</option>
                        <option value="top-right">Top Right Stamp</option>
                      </select>
                    </label>
                    {wmKind === 'text' ? (
                      <>
                        <label className="space-y-1">
                          <span className="text-panvas-text-secondary">Watermark Text</span>
                          <input type="text" value={wmText} onChange={(e) => setWmText(e.target.value)} className="w-full rounded-lg border border-panvas-border-default bg-panvas-bg-secondary px-2.5 py-1.5" />
                        </label>
                        <div className="grid grid-cols-2 gap-2">
                          <label className="space-y-1">
                            <span className="text-panvas-text-secondary">Size (pt)</span>
                            <input type="number" min={12} max={120} value={wmFontSize} onChange={(e) => setWmFontSize(Number(e.target.value) || 44)} className="w-full rounded-lg border border-panvas-border-default bg-panvas-bg-secondary px-2 py-1.5" />
                          </label>
                          <label className="space-y-1">
                            <span className="text-panvas-text-secondary">Color</span>
                            <input type="color" value={wmColor} onChange={(e) => setWmColor(e.target.value)} className="h-8 w-full cursor-pointer rounded border border-panvas-border-default" />
                          </label>
                        </div>
                      </>
                    ) : (
                      <div className="sm:col-span-2">
                        <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-panvas-border-default bg-panvas-bg-secondary px-3 py-2 font-medium">
                          <Upload size={13} /><span>{wmImage ? `Logo: ${wmImage.name}` : 'Upload PNG/JPG Logo'}</span>
                          <input
                            type="file"
                            accept="image/png,image/jpeg,image/webp"
                            onChange={(e) => {
                              const f = e.target.files?.[0];
                              e.target.value = '';
                              if (f) void f.arrayBuffer().then((b) => setWmImage({ name: f.name, bytes: new Uint8Array(b), mimeType: f.type }));
                            }}
                            className="hidden"
                          />
                        </label>
                      </div>
                    )}
                    <label className="space-y-1">
                      <span className="text-panvas-text-secondary">Opacity ({Math.round(wmOpacity * 100)}%)</span>
                      <input type="range" min={0.05} max={0.9} step={0.05} value={wmOpacity} onChange={(e) => setWmOpacity(Number(e.target.value))} className="w-full" />
                    </label>
                    <label className="space-y-1">
                      <span className="text-panvas-text-secondary">Rotation ({wmRotation} deg)</span>
                      <input type="range" min={-60} max={60} step={5} value={wmRotation} onChange={(e) => setWmRotation(Number(e.target.value))} className="w-full" />
                    </label>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={busy || !sourceBytes}
                      onClick={() => void runWithAbort(async (signal) => {
                        const out = await watermarkPdfDocument(sourceBytes!, {
                          kind: wmKind, text: wmText, fontSizePt: wmFontSize, colorHex: wmColor,
                          imageBytes: wmImage?.bytes, imageMimeType: wmImage?.mimeType,
                          opacity: wmOpacity, rotationDeg: wmRotation, position: wmPos, signal, onProgress: setProgress,
                        });
                        await saveOrDownloadResult(out, 'download', `${baseName}-watermarked.pdf`, 'Downloaded watermarked PDF.');
                      })}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-panvas-border-default bg-panvas-bg-elevated px-3 py-2 font-medium disabled:opacity-40"
                    >
                      <Download size={14} /><span>Download</span>
                    </button>
                    {effectiveWorkspaceId && (
                      <button
                        type="button"
                        disabled={busy || !sourceBytes}
                        onClick={() => void runWithAbort(async (signal) => {
                          const out = await watermarkPdfDocument(sourceBytes!, {
                            kind: wmKind, text: wmText, fontSizePt: wmFontSize, colorHex: wmColor,
                            imageBytes: wmImage?.bytes, imageMimeType: wmImage?.mimeType,
                            opacity: wmOpacity, rotationDeg: wmRotation, position: wmPos, signal, onProgress: setProgress,
                          });
                          await saveOrDownloadResult(out, activePdfDataId ? 'replace' : 'new-page', `${baseName} (Watermarked).pdf`, 'Applied watermark to PDF.');
                        })}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-panvas-accent-blue px-3.5 py-2 font-semibold text-white disabled:opacity-40"
                      >
                        <Stamp size={14} /><span>{activePdfDataId ? 'Apply to Current PDF' : 'Save to Workspace'}</span>
                      </button>
                    )}
                  </div>
                </div>
              )}

              {/* 6. PAGE NUMBERS */}
              {activeTool === 'numbers' && (
                <div className="space-y-4">
                  <h2 className="text-base font-semibold">Add Page Numbers</h2>
                  <div className="grid gap-3 rounded-xl border border-panvas-border-default bg-panvas-bg-elevated p-4 sm:grid-cols-2">
                    <label className="space-y-1">
                      <span className="text-panvas-text-secondary">Position</span>
                      <select value={numPlacement} onChange={(e) => setNumPlacement(e.target.value as PageNumberPlacement)} className="w-full rounded-lg border border-panvas-border-default bg-panvas-bg-secondary px-2.5 py-1.5">
                        <option value="bottom-center">Bottom Center</option>
                        <option value="bottom-right">Bottom Right</option>
                        <option value="bottom-left">Bottom Left</option>
                        <option value="top-center">Top Center</option>
                        <option value="top-right">Top Right</option>
                        <option value="top-left">Top Left</option>
                      </select>
                    </label>
                    <label className="space-y-1">
                      <span className="text-panvas-text-secondary">Format</span>
                      <select value={numFormat} onChange={(e) => setNumFormat(e.target.value as PageNumberFormat)} className="w-full rounded-lg border border-panvas-border-default bg-panvas-bg-secondary px-2.5 py-1.5">
                        <option value="n">1</option>
                        <option value="n-of-total">1 / 12</option>
                        <option value="page-n-of-total">Page 1 of 12</option>
                      </select>
                    </label>
                    <label className="space-y-1">
                      <span className="text-panvas-text-secondary">Start Number</span>
                      <input type="number" min={1} value={numStart} onChange={(e) => setNumStart(Math.max(1, Number(e.target.value) || 1))} className="w-full rounded-lg border border-panvas-border-default bg-panvas-bg-secondary px-2.5 py-1.5" />
                    </label>
                    <div className="grid grid-cols-2 gap-2">
                      <label className="space-y-1">
                        <span className="text-panvas-text-secondary">Font Size</span>
                        <input type="number" min={8} max={24} value={numSize} onChange={(e) => setNumSize(Math.max(8, Number(e.target.value) || 10))} className="w-full rounded-lg border border-panvas-border-default bg-panvas-bg-secondary px-2 py-1.5" />
                      </label>
                      <label className="space-y-1">
                        <span className="text-panvas-text-secondary">Color</span>
                        <input type="color" value={numColor} onChange={(e) => setNumColor(e.target.value)} className="h-8 w-full cursor-pointer rounded border border-panvas-border-default" />
                      </label>
                    </div>
                    <label className="flex items-center gap-2 sm:col-span-2">
                      <input type="checkbox" checked={numSkipFirst} onChange={(e) => setNumSkipFirst(e.target.checked)} />
                      <span>Skip first page (cover sheet)</span>
                    </label>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={busy || !sourceBytes}
                      onClick={() => void runWithAbort(async (signal) => {
                        const out = await addPageNumbersToPdf(sourceBytes!, {
                          placement: numPlacement, format: numFormat, startNumber: numStart,
                          skipFirstPage: numSkipFirst, fontSizePt: numSize, colorHex: numColor, signal, onProgress: setProgress,
                        });
                        await saveOrDownloadResult(out, 'download', `${baseName}-numbered.pdf`, 'Downloaded numbered PDF.');
                      })}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-panvas-border-default bg-panvas-bg-elevated px-3 py-2 font-medium disabled:opacity-40"
                    >
                      <Download size={14} /><span>Download</span>
                    </button>
                    {effectiveWorkspaceId && (
                      <button
                        type="button"
                        disabled={busy || !sourceBytes}
                        onClick={() => void runWithAbort(async (signal) => {
                          const out = await addPageNumbersToPdf(sourceBytes!, {
                            placement: numPlacement, format: numFormat, startNumber: numStart,
                            skipFirstPage: numSkipFirst, fontSizePt: numSize, colorHex: numColor, signal, onProgress: setProgress,
                          });
                          await saveOrDownloadResult(out, activePdfDataId ? 'replace' : 'new-page', `${baseName} (Numbered).pdf`, 'Added page numbers to PDF.');
                        })}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-panvas-accent-blue px-3.5 py-2 font-semibold text-white disabled:opacity-40"
                      >
                        <Hash size={14} /><span>{activePdfDataId ? 'Apply to Current PDF' : 'Save to Workspace'}</span>
                      </button>
                    )}
                  </div>
                </div>
              )}

              {/* 7. PDF -> WORD / SLIDES (100% FREE OFFLINE EXPORT) */}
              {activeTool === 'office' && (
                <div className="space-y-4">
                  <div>
                    <h2 className="text-base font-semibold">PDF → Word (.docx) & PowerPoint (.pptx)</h2>
                    <p className="text-panvas-text-secondary">
                      100% free offline conversion directly into open OOXML files — no account or internet required.
                    </p>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="space-y-3 rounded-xl border border-panvas-border-default bg-panvas-bg-elevated p-4">
                      <div className="font-semibold">Word Document (.docx)</div>
                      <p className="text-panvas-text-secondary">Extracts page headings and paragraphs into a clean editable Word document with page breaks.</p>
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          disabled={busy || !sourceBytes}
                          onClick={() => void runWithAbort(async (signal) => {
                            const res = await convertPdfBytesToOfficeFile(sourceBytes!, 'docx', baseName, { signal, onProgress: setProgress });
                            triggerBrowserDownload(res.bytes, res.fileName, res.mimeType);
                            showToast(`Exported "${res.fileName}".`, 'success');
                          })}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-panvas-accent-blue px-3 py-2 font-semibold text-white disabled:opacity-40"
                        >
                          <Download size={13} /><span>Download .docx</span>
                        </button>
                        {hasProWord && (
                          <button
                            type="button"
                            disabled={busy || !sourceBytes}
                            onClick={() => void runWithAbort(async (signal) => {
                              const res = await convertPdfBytesToOfficeFile(sourceBytes!, 'docx', baseName, { signal, onProgress: setProgress });
                              const buf = new Uint8Array(res.bytes.byteLength);
                              buf.set(res.bytes);
                              const file = new File([buf], res.fileName, { type: res.mimeType });
                              window.dispatchEvent(new CustomEvent('panvas:import-office-file', { detail: { accept: '.docx', file }, cancelable: true }));
                              onClose();
                            })}
                            className="rounded-lg border border-panvas-border-default bg-panvas-bg-secondary px-3 py-2 font-medium hover:bg-panvas-bg-hover disabled:opacity-40"
                          >
                            Open in Word Studio
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="space-y-3 rounded-xl border border-panvas-border-default bg-panvas-bg-elevated p-4">
                      <div className="font-semibold">PowerPoint Deck (.pptx)</div>
                      <p className="text-panvas-text-secondary">Converts each PDF page into a crisp 16:9 widescreen slide preserving headings and body lines.</p>
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          disabled={busy || !sourceBytes}
                          onClick={() => void runWithAbort(async (signal) => {
                            const res = await convertPdfBytesToOfficeFile(sourceBytes!, 'pptx', baseName, { signal, onProgress: setProgress });
                            triggerBrowserDownload(res.bytes, res.fileName, res.mimeType);
                            showToast(`Exported "${res.fileName}".`, 'success');
                          })}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-panvas-accent-blue px-3 py-2 font-semibold text-white disabled:opacity-40"
                        >
                          <Download size={13} /><span>Download .pptx</span>
                        </button>
                        {hasProSlides && (
                          <button
                            type="button"
                            disabled={busy || !sourceBytes}
                            onClick={() => void runWithAbort(async (signal) => {
                              const res = await convertPdfBytesToOfficeFile(sourceBytes!, 'pptx', baseName, { signal, onProgress: setProgress });
                              const buf = new Uint8Array(res.bytes.byteLength);
                              buf.set(res.bytes);
                              const file = new File([buf], res.fileName, { type: res.mimeType });
                              window.dispatchEvent(new CustomEvent('panvas:import-office-file', { detail: { accept: '.pptx', file }, cancelable: true }));
                              onClose();
                            })}
                            className="rounded-lg border border-panvas-border-default bg-panvas-bg-secondary px-3 py-2 font-medium hover:bg-panvas-bg-hover disabled:opacity-40"
                          >
                            Open in Slide Studio
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* 8. METADATA EDITOR & ANNOTATIONS FLATTENER */}
              {activeTool === 'metadata' && (
                <div className="space-y-5">
                  <div className="space-y-3 rounded-xl border border-panvas-border-default bg-panvas-bg-elevated p-4">
                    <div className="flex items-center justify-between">
                      <h2 className="text-base font-semibold">PDF Document Metadata</h2>
                      <span className="text-panvas-text-tertiary">{meta.pageCount} page(s)</span>
                    </div>
                    <div className="grid gap-3 sm:grid-cols-2">
                      {([
                        ['title', 'Title'],
                        ['author', 'Author'],
                        ['subject', 'Subject'],
                        ['keywords', 'Keywords (comma-separated)'],
                        ['creator', 'Creator'],
                        ['producer', 'Producer'],
                      ] as const).map(([key, label]) => (
                        <label key={key} className="space-y-1">
                          <span className="text-panvas-text-secondary">{label}</span>
                          <input
                            type="text"
                            value={meta[key]}
                            onChange={(e) => setMeta((prev) => ({ ...prev, [key]: e.target.value }))}
                            className="w-full rounded-lg border border-panvas-border-default bg-panvas-bg-secondary px-2.5 py-1.5"
                          />
                        </label>
                      ))}
                    </div>
                    <div className="flex flex-wrap gap-2 pt-1">
                      <button
                        type="button"
                        disabled={busy || !sourceBytes}
                        onClick={() => void runWithAbort(async () => {
                          const out = await updateOrScrubPdfMetadata(sourceBytes!, { mode: 'update', metadata: meta });
                          await saveOrDownloadResult(out, effectiveWorkspaceId && activePdfDataId ? 'replace' : 'download', `${baseName}-metadata.pdf`, 'Updated PDF metadata.');
                        })}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-panvas-accent-blue px-3 py-2 font-semibold text-white disabled:opacity-40"
                      >
                        <FileCheck2 size={14} /><span>Save Metadata</span>
                      </button>
                      <button
                        type="button"
                        disabled={busy || !sourceBytes}
                        onClick={() => void runWithAbort(async () => {
                          const scrubbed = await updateOrScrubPdfMetadata(sourceBytes!, { mode: 'scrub' });
                          setMeta((m) => ({ ...m, title: '', author: '', subject: '', keywords: '', creator: '', producer: '' }));
                          await saveOrDownloadResult(scrubbed, 'download', `${baseName}-scrubbed.pdf`, 'Scrubbed all identifying metadata & downloaded clean PDF.');
                        })}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 font-medium text-panvas-text-primary disabled:opacity-40"
                      >
                        <ShieldCheck size={14} /><span>Scrub All Metadata (Privacy)</span>
                      </button>
                    </div>
                  </div>

                  {effectiveWorkspaceId && notebookId && activePageId && activePdfDataId && (
                    <div className="space-y-3 rounded-xl border border-panvas-border-default bg-panvas-bg-elevated p-4">
                      <h3 className="text-sm font-semibold">Flatten Panvas Annotations into PDF</h3>
                      <p className="text-panvas-text-secondary">
                        Bake all handwriting ink, highlights, sticky notes, text boxes, shapes, and embedded images into universal static PDF content readable by every PDF viewer.
                      </p>
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void runWithAbort(async () => {
                            const res = await flattenWorkspacePdfAnnotations({
                              userId, workspaceId: effectiveWorkspaceId, notebookId, pageId: activePageId, pdfDataId: activePdfDataId, fileName: sourceName, pageState,
                            });
                            triggerBrowserDownload(res.bytes, res.fileName, 'application/pdf');
                            showToast(`Flattened ${res.exportedObjects} annotation object(s).`, 'success');
                          })}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-panvas-border-default bg-panvas-bg-secondary px-3 py-2 font-medium"
                        >
                          <Download size={14} /><span>Download Flattened PDF</span>
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void runWithAbort(async () => {
                            const res = await flattenWorkspacePdfAnnotations({
                              userId, workspaceId: effectiveWorkspaceId, notebookId, pageId: activePageId, pdfDataId: activePdfDataId, fileName: sourceName, pageState,
                            });
                            await saveOrDownloadResult(res.bytes, 'new-page', `${baseName} (Flattened).pdf`, `Created flattened PDF copy (${res.exportedObjects} annotation object(s)).`);
                          })}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-panvas-accent-blue px-3 py-2 font-semibold text-white"
                        >
                          <FilePlus2 size={14} /><span>Save Flattened as New PDF</span>
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
