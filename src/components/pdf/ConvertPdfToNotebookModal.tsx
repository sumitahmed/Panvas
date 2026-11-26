import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  CheckCircle2,
  FileEdit,
  Loader2,
  X,
} from 'lucide-react';
import { useWorkspaceStore } from '@/stores/workspaceStore';
import { useAuthStore } from '@/stores/authStore';
import {
  convertPdfToEditableNotebook,
  parsePageRangeSelection,
  type ConvertPaperStyle,
  type ConvertPdfProgress,
  type ConvertPdfToNotebookResult,
  type InkColorMode,
} from '@/services/pdf/pdfToNotebookConverter';

export interface ConvertPdfToNotebookModalProps {
  open: boolean;
  onClose: () => void;
  pdfDataId: string;
  pdfTitle: string;
  totalPages?: number;
  sourcePageId?: string;
  sourceNotebookId?: string;
  sourceWorkspaceId?: string;
  onOpenConvertedNotebook?: (result: ConvertPdfToNotebookResult) => void;
}

const RECOLOR_SWATCHES = [
  { hex: '#18181b', label: 'Ink Charcoal' },
  { hex: '#1d4ed8', label: 'Cobalt Blue' },
  { hex: '#0f766e', label: 'Teal' },
  { hex: '#b91c1c', label: 'Crimson' },
  { hex: '#6d28d9', label: 'Plum' },
  { hex: '#f4f4f5', label: 'Chalk White' },
] as const;

const PAPER_STYLES: Array<{ id: ConvertPaperStyle; label: string }> = [
  { id: 'blank', label: 'Blank' },
  { id: 'ruled', label: 'Ruled' },
  { id: 'grid', label: 'Grid' },
  { id: 'dotted', label: 'Dotted' },
];

export default function ConvertPdfToNotebookModal({
  open,
  onClose,
  pdfDataId,
  pdfTitle,
  totalPages,
  sourcePageId,
  sourceNotebookId,
  sourceWorkspaceId,
  onOpenConvertedNotebook,
}: ConvertPdfToNotebookModalProps) {
  const userId = useAuthStore((s) => s.user?.id ?? null);
  const workspaces = useWorkspaceStore((s) => s.workspaces);
  const notebooks = useWorkspaceStore((s) => s.notebooks);
  const activeWorkspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);

  const targetWorkspaceId = sourceWorkspaceId || activeWorkspaceId || workspaces[0]?.id || '';
  const workspaceNotebooks = useMemo(
    () => notebooks.filter((n) => n.workspaceId === targetWorkspaceId && !n.deletedAt),
    [notebooks, targetWorkspaceId],
  );

  const cleanDefaultName = useMemo(
    () => `${pdfTitle.replace(/\.pdf$/i, '').trim() || 'Document'} (Editable)`,
    [pdfTitle],
  );

  const [destination, setDestination] = useState<'new-notebook' | 'existing-notebook'>('new-notebook');
  const [newNotebookName, setNewNotebookName] = useState(cleanDefaultName);
  const [targetNotebookId, setTargetNotebookId] = useState<string>(workspaceNotebooks[0]?.id ?? '');
  const [pageRangeMode, setPageRangeMode] = useState<'all' | 'custom'>('all');
  const [pageRangeInput, setPageRangeInput] = useState('1-5');
  const [inkColorMode, setInkColorMode] = useState<InkColorMode>('auto-contrast');
  const [recolorHex, setRecolorHex] = useState<string>('#18181b');
  const [paperStyle, setPaperStyle] = useState<ConvertPaperStyle>('blank');

  // Content toggles
  const [includeHandwritingStrokes, setIncludeHandwritingStrokes] = useState(true);
  const [skipBackgroundGrid, setSkipBackgroundGrid] = useState(true);
  const [includeText, setIncludeText] = useState(true);
  const [includeImages, setIncludeImages] = useState(true);
  const [includeExistingAnnotations, setIncludeExistingAnnotations] = useState(true);
  const [cleanScannedBackground, setCleanScannedBackground] = useState(true);

  const [isConverting, setIsConverting] = useState(false);
  const [progress, setProgress] = useState<ConvertPdfProgress | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [result, setResult] = useState<ConvertPdfToNotebookResult | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!open) return;
    setNewNotebookName(cleanDefaultName);
    setTargetNotebookId((prev) => prev || workspaceNotebooks[0]?.id || '');
    setErrorMsg(null);
    setResult(null);
    setProgress(null);
  }, [open, cleanDefaultName, workspaceNotebooks]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isConverting) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, isConverting, onClose]);

  useEffect(() => () => {
    abortRef.current?.abort();
  }, []);

  const rangeValidation = useMemo(() => {
    if (pageRangeMode === 'all') {
      return { valid: true, count: totalPages ?? null, message: null as string | null };
    }
    if (!totalPages || totalPages < 1) {
      const hasChars = pageRangeInput.trim().length > 0;
      return { valid: hasChars, count: null, message: hasChars ? null : 'Enter pages like 1-5, 8' };
    }
    try {
      const list = parsePageRangeSelection(pageRangeInput, totalPages);
      return { valid: true, count: list.length, message: null as string | null };
    } catch (err) {
      return { valid: false, count: 0, message: err instanceof Error ? err.message : 'Invalid page range.' };
    }
  }, [pageRangeMode, pageRangeInput, totalPages]);

  if (!open) return null;

  const canStart =
    !isConverting
    && Boolean(targetWorkspaceId)
    && rangeValidation.valid
    && (destination === 'new-notebook' ? newNotebookName.trim().length > 0 : Boolean(targetNotebookId));

  const handleStart = async () => {
    if (!canStart) return;
    setErrorMsg(null);
    setResult(null);
    setIsConverting(true);
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const res = await convertPdfToEditableNotebook({
        userId,
        workspaceId: targetWorkspaceId,
        pdfDataId,
        pdfTitle,
        sourcePageId,
        sourceNotebookId,
        sourceWorkspaceId: sourceWorkspaceId ?? targetWorkspaceId,
        destination,
        newNotebookName: newNotebookName.trim(),
        targetNotebookId: destination === 'existing-notebook' ? targetNotebookId : undefined,
        pageRangeInput: pageRangeMode === 'all' ? 'all' : pageRangeInput.trim(),
        inkColorMode,
        recolorHex,
        includeHandwritingStrokes,
        skipBackgroundGrid,
        includeText,
        includeImages,
        includeExistingAnnotations,
        cleanScannedBackground,
        paperStyle,
        paperColor: '#ffffff',
        signal: controller.signal,
        onProgress: setProgress,
      });
      setResult(res);
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') {
        setErrorMsg('Conversion cancelled.');
      } else {
        setErrorMsg(err instanceof Error ? err.message : 'PDF conversion failed.');
      }
    } finally {
      setIsConverting(false);
      abortRef.current = null;
    }
  };

  const handleCancel = () => {
    if (isConverting) {
      abortRef.current?.abort();
    } else {
      onClose();
    }
  };

  const progressPct =
    progress && progress.totalPages > 0
      ? Math.max(4, Math.min(100, Math.round((progress.currentIndex / progress.totalPages) * 100)))
      : 8;

  return (
    <div className="panvas-pdf-organize-overlay" role="presentation" onClick={() => !isConverting && onClose()}>
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="panvas-convert-pdf-title"
        className="w-full max-w-[540px] max-h-[88vh] flex flex-col overflow-hidden rounded-xl border border-panvas-border-default bg-panvas-bg-elevated text-panvas-text-primary shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 border-b border-panvas-border-subtle bg-panvas-bg-primary px-5 py-3.5">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <FileEdit size={16} className="shrink-0 text-panvas-accent-blue" />
              <h2 id="panvas-convert-pdf-title" className="truncate text-sm font-semibold text-panvas-text-primary">
                Convert PDF to Editable Notebook
              </h2>
            </div>
            <p className="mt-0.5 truncate text-xs text-panvas-text-tertiary">
              {pdfTitle}{totalPages ? ` · ${totalPages} ${totalPages === 1 ? 'page' : 'pages'}` : ''}
            </p>
          </div>
          <button
            type="button"
            disabled={isConverting}
            onClick={onClose}
            className="panvas-pdf-btn shrink-0"
            aria-label="Close conversion dialog"
          >
            <X size={16} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {result ? (
            <div className="rounded-lg border border-panvas-border-subtle bg-panvas-bg-primary p-4 space-y-3">
              <div className="flex items-center gap-2 text-panvas-accent-emerald">
                <CheckCircle2 size={18} />
                <span className="text-sm font-semibold text-panvas-text-primary">
                  Converted {result.convertedPages} {result.convertedPages === 1 ? 'page' : 'pages'} into “{result.notebookName}”
                </span>
              </div>
              <div className="grid grid-cols-2 gap-2 text-xs">
                <div className="rounded-md border border-panvas-border-subtle bg-panvas-bg-secondary/60 px-3 py-2">
                  <div className="text-panvas-text-tertiary">Editable strokes</div>
                  <div className="mt-0.5 text-sm font-semibold tabular-nums text-panvas-text-primary">{result.strokeCount}</div>
                </div>
                <div className="rounded-md border border-panvas-border-subtle bg-panvas-bg-secondary/60 px-3 py-2">
                  <div className="text-panvas-text-tertiary">Text blocks</div>
                  <div className="mt-0.5 text-sm font-semibold tabular-nums text-panvas-text-primary">{result.textCount}</div>
                </div>
                <div className="rounded-md border border-panvas-border-subtle bg-panvas-bg-secondary/60 px-3 py-2">
                  <div className="text-panvas-text-tertiary">Images &amp; shapes</div>
                  <div className="mt-0.5 text-sm font-semibold tabular-nums text-panvas-text-primary">
                    {result.imageCount + result.shapeCount}
                  </div>
                </div>
                <div className="rounded-md border border-panvas-border-subtle bg-panvas-bg-secondary/60 px-3 py-2">
                  <div className="text-panvas-text-tertiary">Annotations preserved</div>
                  <div className="mt-0.5 text-sm font-semibold tabular-nums text-panvas-text-primary">
                    {result.annotationObjectsMerged}
                  </div>
                </div>
              </div>
              {result.scannedPages > 0 && (
                <p className="rounded-md border border-panvas-border-subtle bg-panvas-bg-secondary/70 px-3 py-2 text-xs text-panvas-text-secondary">
                  {result.scannedPages} {result.scannedPages === 1 ? 'page appeared' : 'pages appeared'} scanned or flattened and {result.scannedPages === 1 ? 'was' : 'were'} placed on a dedicated PDF Scan background layer so you can write over {result.scannedPages === 1 ? 'it' : 'them'} cleanly.
                </p>
              )}
            </div>
          ) : (
            <>
              {/* Destination */}
              <div className="space-y-2">
                <span className="block text-[11px] font-semibold uppercase tracking-wide text-panvas-text-tertiary">
                  Destination
                </span>
                <div className="grid grid-cols-2 gap-1.5 rounded-lg border border-panvas-border-subtle bg-panvas-bg-secondary p-1">
                  <button
                    type="button"
                    disabled={isConverting}
                    onClick={() => setDestination('new-notebook')}
                    className={`rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors ${
                      destination === 'new-notebook'
                        ? 'bg-panvas-bg-elevated text-panvas-text-primary shadow-sm'
                        : 'text-panvas-text-secondary hover:text-panvas-text-primary'
                    }`}
                  >
                    New notebook
                  </button>
                  <button
                    type="button"
                    disabled={isConverting || workspaceNotebooks.length === 0}
                    onClick={() => setDestination('existing-notebook')}
                    className={`rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors disabled:opacity-45 ${
                      destination === 'existing-notebook'
                        ? 'bg-panvas-bg-elevated text-panvas-text-primary shadow-sm'
                        : 'text-panvas-text-secondary hover:text-panvas-text-primary'
                    }`}
                  >
                    New section in notebook
                  </button>
                </div>

                {destination === 'new-notebook' ? (
                  <input
                    type="text"
                    value={newNotebookName}
                    disabled={isConverting}
                    onChange={(e) => setNewNotebookName(e.target.value)}
                    placeholder="Notebook title"
                    aria-label="New notebook title"
                    className="w-full rounded-lg border border-panvas-border-default bg-panvas-bg-primary px-3 py-2 text-xs text-panvas-text-primary placeholder:text-panvas-text-tertiary focus:border-panvas-accent-blue focus:outline-none"
                  />
                ) : (
                  <select
                    value={targetNotebookId}
                    disabled={isConverting}
                    onChange={(e) => setTargetNotebookId(e.target.value)}
                    aria-label="Target notebook"
                    className="w-full rounded-lg border border-panvas-border-default bg-panvas-bg-primary px-3 py-2 text-xs text-panvas-text-primary focus:border-panvas-accent-blue focus:outline-none"
                  >
                    {workspaceNotebooks.map((nb) => (
                      <option key={nb.id} value={nb.id}>
                        {nb.name}
                      </option>
                    ))}
                  </select>
                )}
              </div>

              {/* Page Range */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold uppercase tracking-wide text-panvas-text-tertiary">
                    Pages
                  </span>
                  {rangeValidation.valid && rangeValidation.count !== null && (
                    <span className="text-[11px] tabular-nums text-panvas-text-tertiary">
                      {rangeValidation.count} {rangeValidation.count === 1 ? 'page' : 'pages'} selected
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={isConverting}
                    onClick={() => setPageRangeMode('all')}
                    className={`rounded-md border px-3 py-1.5 text-xs font-medium ${
                      pageRangeMode === 'all'
                        ? 'border-panvas-accent-blue bg-panvas-accent-blue/10 text-panvas-accent-blue'
                        : 'border-panvas-border-subtle bg-panvas-bg-primary text-panvas-text-secondary'
                    }`}
                  >
                    All{totalPages ? ` (${totalPages})` : ''}
                  </button>
                  <button
                    type="button"
                    disabled={isConverting}
                    onClick={() => setPageRangeMode('custom')}
                    className={`rounded-md border px-3 py-1.5 text-xs font-medium ${
                      pageRangeMode === 'custom'
                        ? 'border-panvas-accent-blue bg-panvas-accent-blue/10 text-panvas-accent-blue'
                        : 'border-panvas-border-subtle bg-panvas-bg-primary text-panvas-text-secondary'
                    }`}
                  >
                    Custom range
                  </button>
                  {pageRangeMode === 'custom' && (
                    <input
                      type="text"
                      value={pageRangeInput}
                      disabled={isConverting}
                      onChange={(e) => setPageRangeInput(e.target.value)}
                      placeholder="e.g. 1-5, 8, 12-15"
                      aria-label="Custom page range"
                      className="flex-1 rounded-md border border-panvas-border-default bg-panvas-bg-primary px-2.5 py-1.5 text-xs tabular-nums text-panvas-text-primary focus:border-panvas-accent-blue focus:outline-none"
                    />
                  )}
                </div>
                {!rangeValidation.valid && rangeValidation.message && (
                  <p className="text-[11px] text-panvas-accent-rose">{rangeValidation.message}</p>
                )}
              </div>

              {/* Ink Color Mode */}
              <div className="space-y-2">
                <span className="block text-[11px] font-semibold uppercase tracking-wide text-panvas-text-tertiary">
                  Ink Color &amp; Smart Contrast
                </span>
                <div className="grid grid-cols-3 gap-1.5">
                  {([
                    ['auto-contrast', 'Auto-contrast', 'Fixes white-on-white ink'],
                    ['keep', 'Keep original', 'Exact PDF ink colors'],
                    ['recolor', 'Single color', 'Recolor all strokes'],
                  ] as const).map(([id, label, desc]) => (
                    <button
                      key={id}
                      type="button"
                      disabled={isConverting}
                      onClick={() => setInkColorMode(id)}
                      className={`rounded-lg border px-2.5 py-2 text-left transition-colors ${
                        inkColorMode === id
                          ? 'border-panvas-accent-blue bg-panvas-accent-blue/10 text-panvas-text-primary'
                          : 'border-panvas-border-subtle bg-panvas-bg-primary text-panvas-text-secondary hover:bg-panvas-bg-hover'
                      }`}
                    >
                      <div className="text-xs font-medium">{label}</div>
                      <div className="mt-0.5 text-[10px] text-panvas-text-tertiary">{desc}</div>
                    </button>
                  ))}
                </div>
                {inkColorMode === 'recolor' && (
                  <div className="flex items-center gap-2 pt-1">
                    {RECOLOR_SWATCHES.map((sw) => (
                      <button
                        key={sw.hex}
                        type="button"
                        disabled={isConverting}
                        onClick={() => setRecolorHex(sw.hex)}
                        aria-label={sw.label}
                        title={sw.label}
                        className={`h-6 w-6 rounded-full border transition-transform ${
                          recolorHex === sw.hex
                            ? 'ring-2 ring-panvas-accent-blue ring-offset-2 ring-offset-panvas-bg-elevated border-panvas-border-strong'
                            : 'border-panvas-border-default'
                        }`}
                        style={{ backgroundColor: sw.hex }}
                      />
                    ))}
                  </div>
                )}
              </div>

              {/* Paper Style */}
              <div className="space-y-2">
                <span className="block text-[11px] font-semibold uppercase tracking-wide text-panvas-text-tertiary">
                  Paper Style
                </span>
                <div className="grid grid-cols-4 gap-1.5">
                  {PAPER_STYLES.map((style) => (
                    <button
                      key={style.id}
                      type="button"
                      disabled={isConverting}
                      onClick={() => setPaperStyle(style.id)}
                      className={`rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                        paperStyle === style.id
                          ? 'border-panvas-accent-blue bg-panvas-accent-blue/10 text-panvas-accent-blue'
                          : 'border-panvas-border-subtle bg-panvas-bg-primary text-panvas-text-secondary hover:bg-panvas-bg-hover'
                      }`}
                    >
                      {style.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* 5 Content Toggles */}
              <div className="space-y-1.5">
                <span className="block text-[11px] font-semibold uppercase tracking-wide text-panvas-text-tertiary">
                  Content to Extract
                </span>
                <div className="rounded-lg border border-panvas-border-subtle bg-panvas-bg-primary divide-y divide-panvas-border-subtle/70">
                  {([
                    ['Convert vector handwriting into editable strokes', includeHandwritingStrokes, setIncludeHandwritingStrokes],
                    ['Skip PDF background grid / ruled lines', skipBackgroundGrid, setSkipBackgroundGrid],
                    ['Extract editable text boxes', includeText, setIncludeText],
                    ['Import embedded images', includeImages, setIncludeImages],
                    ['Preserve existing Panvas PDF annotations', includeExistingAnnotations, setIncludeExistingAnnotations],
                    ['Clean gray background on scanned pages', cleanScannedBackground, setCleanScannedBackground],
                  ] as const).map(([label, checked, setter]) => (
                    <label key={label} className="flex cursor-pointer items-center justify-between gap-3 px-3 py-2 text-xs text-panvas-text-primary">
                      <span>{label}</span>
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={isConverting}
                        onChange={(e) => setter(e.target.checked)}
                        className="h-3.5 w-3.5 accent-panvas-accent-blue"
                      />
                    </label>
                  ))}
                </div>
              </div>

              {/* Live Progress */}
              {isConverting && (
                <div className="rounded-lg border border-panvas-border-subtle bg-panvas-bg-primary p-3 space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="inline-flex items-center gap-1.5 font-medium text-panvas-text-primary">
                      <Loader2 size={14} className="animate-spin text-panvas-accent-blue" />
                      {progress?.phase === 'loading'
                        ? 'Loading PDF document…'
                        : `Converting page ${progress?.currentIndex ?? 1} of ${progress?.totalPages ?? 1}…`}
                    </span>
                    <span className="tabular-nums text-panvas-text-tertiary">{progressPct}%</span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-panvas-bg-secondary">
                    <div
                      className="h-full rounded-full bg-panvas-accent-blue transition-[width] duration-150"
                      style={{ width: `${progressPct}%` }}
                    />
                  </div>
                </div>
              )}

              {errorMsg && (
                <div className="flex items-start gap-2 rounded-lg border border-panvas-accent-rose/35 bg-panvas-accent-rose/10 px-3 py-2 text-xs text-panvas-accent-rose">
                  <AlertCircle size={14} className="mt-0.5 shrink-0" />
                  <span>{errorMsg}</span>
                </div>
              )}
            </>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-panvas-border-subtle bg-panvas-bg-primary px-5 py-3">
          {result ? (
            <>
              <button
                type="button"
                onClick={onClose}
                className="panvas-action-button panvas-action-button--secondary focus-ring"
              >
                Close
              </button>
              <button
                type="button"
                onClick={() => {
                  onOpenConvertedNotebook?.(result);
                  onClose();
                }}
                className="panvas-action-button panvas-action-button--primary focus-ring"
              >
                <BookOpen size={14} />
                <span>Open Notebook</span>
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={handleCancel}
                className="panvas-action-button panvas-action-button--secondary focus-ring"
              >
                {isConverting ? 'Cancel conversion' : 'Cancel'}
              </button>
              <button
                type="button"
                disabled={!canStart}
                onClick={() => void handleStart()}
                className="panvas-action-button panvas-action-button--primary focus-ring disabled:opacity-45"
              >
                <FileEdit size={14} />
                <span>{isConverting ? 'Converting…' : 'Convert to Notebook'}</span>
              </button>
            </>
          )}
        </div>
      </section>
    </div>
  );
}
