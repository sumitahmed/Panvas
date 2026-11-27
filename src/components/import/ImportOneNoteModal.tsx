import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  FileUp,
  FolderOpen,
  Loader2,
  Trash2,
  X,
} from 'lucide-react';
import { useAuthStore } from '@/stores/authStore';
import { useWorkspaceStore } from '@/stores/workspaceStore';
import type { InkColorMode } from '@/services/pdf/pdfToNotebookConverter';
import { importOneNoteFiles } from '@/services/import/oneNoteImporter';
import { ONENOTE_ENCRYPTED_ERROR, sniffOneNoteFile } from '@/services/import/oneNoteWasmBridge';
import type {
  OneNoteFileKind,
  OneNoteImportProgress,
  OneNoteImportResult,
  OneNoteInputFile,
} from '@/services/import/oneNoteTypes';

export interface ImportOneNoteModalProps {
  open: boolean;
  onClose: () => void;
  defaultTargetNotebookId?: string;
  onOpenImportedNotebook?: (result: OneNoteImportResult) => void | Promise<void>;
}

interface SelectedOneNoteEntry {
  id: string;
  file: OneNoteInputFile;
  kind: OneNoteFileKind;
  sizeBytes: number;
}

const RECOLOR_SWATCHES = [
  { hex: '#18181b', label: 'Ink Charcoal' },
  { hex: '#1d4ed8', label: 'Cobalt Blue' },
  { hex: '#0f766e', label: 'Teal' },
  { hex: '#b91c1c', label: 'Crimson' },
  { hex: '#6d28d9', label: 'Plum' },
  { hex: '#f4f4f5', label: 'Chalk White' },
] as const;

const KIND_LABELS: Record<OneNoteFileKind, string> = {
  one: 'Section (.one)',
  onetoc2: 'Notebook TOC (.onetoc2)',
  onepkg: 'Package (.onepkg)',
  encrypted: 'Password-protected',
  unknown: 'Unsupported',
};

function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 102.4) / 10} KB`;
  return `${Math.round(bytes / (1024 * 102.4)) / 10} MB`;
}

function inferDefaultNotebookName(entries: readonly SelectedOneNoteEntry[]): string {
  if (entries.length === 0) return 'Imported OneNote';
  const pkg = entries.find((e) => e.kind === 'onepkg');
  if (pkg) {
    return pkg.file.name.replace(/\.onepkg$/i, '').trim() || 'Imported OneNote';
  }
  const toc = entries.find((e) => e.kind === 'onetoc2');
  if (toc?.file.relativePath) {
    const parts = toc.file.relativePath.replace(/\\/g, '/').split('/').filter(Boolean);
    if (parts.length >= 2) return parts[0];
  }
  const firstRel = entries[0].file.relativePath;
  if (firstRel) {
    const parts = firstRel.replace(/\\/g, '/').split('/').filter(Boolean);
    if (parts.length >= 2) return parts[0];
  }
  return entries[0].file.name.replace(/\.(one|onetoc2|onepkg)$/i, '').trim() || 'Imported OneNote';
}

export default function ImportOneNoteModal({
  open,
  onClose,
  defaultTargetNotebookId,
  onOpenImportedNotebook,
}: ImportOneNoteModalProps) {
  const userId = useAuthStore((s) => s.user?.id ?? null);
  const workspaces = useWorkspaceStore((s) => s.workspaces);
  const notebooks = useWorkspaceStore((s) => s.notebooks);
  const activeWorkspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);

  const targetWorkspaceId = activeWorkspaceId || workspaces[0]?.id || '';
  const workspaceNotebooks = useMemo(
    () => notebooks.filter((n) => n.workspaceId === targetWorkspaceId && !n.deletedAt),
    [notebooks, targetWorkspaceId],
  );

  const [entries, setEntries] = useState<SelectedOneNoteEntry[]>([]);
  const [destination, setDestination] = useState<'new-notebook' | 'existing-notebook'>('new-notebook');
  const [newNotebookName, setNewNotebookName] = useState('Imported OneNote');
  const [nameEditedManually, setNameEditedManually] = useState(false);
  const [targetNotebookId, setTargetNotebookId] = useState<string>(
    defaultTargetNotebookId || workspaceNotebooks[0]?.id || '',
  );
  const [inkColorMode, setInkColorMode] = useState<InkColorMode>('keep');
  const [recolorHex, setRecolorHex] = useState<string>('#18181b');
  const [isDragOver, setIsDragOver] = useState(false);

  const [isImporting, setIsImporting] = useState(false);
  const [progress, setProgress] = useState<OneNoteImportProgress | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [result, setResult] = useState<OneNoteImportResult | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const dialogRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!open) return;
    setEntries([]);
    setDestination('new-notebook');
    setNewNotebookName('Imported OneNote');
    setNameEditedManually(false);
    setTargetNotebookId(defaultTargetNotebookId || workspaceNotebooks[0]?.id || '');
    setErrorMsg(null);
    setResult(null);
    setProgress(null);
  }, [open, defaultTargetNotebookId, workspaceNotebooks]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !isImporting) {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, isImporting, onClose]);

  useEffect(() => () => {
    abortRef.current?.abort();
  }, []);

  const ingestFileList = useCallback(async (fileList: FileList | readonly File[]) => {
    const incoming = Array.from(fileList);
    if (incoming.length === 0) return;

    setErrorMsg(null);
    setResult(null);

    const nextEntries: SelectedOneNoteEntry[] = [];
    for (let i = 0; i < incoming.length; i += 1) {
      const f = incoming[i];
      const lower = f.name.toLowerCase();
      if (!lower.endsWith('.one') && !lower.endsWith('.onetoc2') && !lower.endsWith('.onepkg')) {
        continue;
      }
      const buffer = await f.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      const kind = sniffOneNoteFile(bytes, f.name);
      const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath;
      nextEntries.push({
        id: `${f.name}-${f.size}-${i}-${Date.now()}`,
        file: {
          name: f.name,
          relativePath: rel && rel.length > 0 ? rel : undefined,
          bytes,
        },
        kind,
        sizeBytes: f.size,
      });
    }

    if (nextEntries.length === 0) {
      setErrorMsg('No .one, .onetoc2, or .onepkg files were found in your selection.');
      return;
    }

    setEntries((prev) => {
      const merged = [...prev, ...nextEntries];
      if (!nameEditedManually) {
        setNewNotebookName(inferDefaultNotebookName(merged));
      }
      return merged;
    });

    const encrypted = nextEntries.find((e) => e.kind === 'encrypted');
    if (encrypted) {
      setErrorMsg(`${ONENOTE_ENCRYPTED_ERROR} (${encrypted.file.name})`);
    }
  }, [nameEditedManually]);

  if (!open) return null;

  const hasEncrypted = entries.some((e) => e.kind === 'encrypted');
  const recognizedEntries = entries.filter((e) => e.kind === 'one' || e.kind === 'onetoc2' || e.kind === 'onepkg');
  const canImport =
    !isImporting
    && Boolean(targetWorkspaceId)
    && recognizedEntries.length > 0
    && !hasEncrypted
    && (destination === 'new-notebook' ? newNotebookName.trim().length > 0 : Boolean(targetNotebookId));

  const progressPct = progress && progress.totalItems > 0
    ? Math.max(6, Math.min(100, Math.round((progress.currentItem / progress.totalItems) * 100)))
    : progress?.phase === 'parsing'
      ? 24
      : 8;

  const handleStartImport = async () => {
    if (!canImport) return;
    setErrorMsg(null);
    setResult(null);
    setIsImporting(true);
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const res = await importOneNoteFiles({
        files: recognizedEntries.map((e) => e.file),
        workspaceId: targetWorkspaceId,
        userId,
        destination,
        newNotebookName: newNotebookName.trim(),
        targetNotebookId: destination === 'existing-notebook' ? targetNotebookId : undefined,
        inkColorMode,
        recolorHex,
        paperColor: '#ffffff',
        signal: controller.signal,
        onProgress: setProgress,
      });
      setResult(res);
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') {
        setErrorMsg('OneNote import cancelled.');
      } else {
        setErrorMsg(err instanceof Error ? err.message : 'Failed to import OneNote files.');
      }
    } finally {
      setIsImporting(false);
      abortRef.current = null;
    }
  };

  const handleCancelOrClose = () => {
    if (isImporting) {
      abortRef.current?.abort();
    } else {
      onClose();
    }
  };

  return (
    <div
      className="panvas-layer-modal panvas-dialog-backdrop fixed inset-0 flex items-center justify-center p-4"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !isImporting) onClose();
      }}
    >
      <section
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="panvas-onenote-import-title"
        className="panvas-dialog animate-scale-in w-full max-w-[560px] max-h-[88vh] flex flex-col overflow-hidden text-panvas-text-primary"
      >
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept=".one,.onetoc2,.onepkg"
          className="hidden"
          onChange={(e) => {
            if (e.target.files) void ingestFileList(e.target.files);
            e.target.value = '';
          }}
        />
        <input
          ref={folderInputRef}
          type="file"
          multiple
          // @ts-expect-error webkitdirectory is supported in Chromium/Electron/modern browsers
          webkitdirectory=""
          directory=""
          className="hidden"
          onChange={(e) => {
            if (e.target.files) void ingestFileList(e.target.files);
            e.target.value = '';
          }}
        />

        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-panvas-border-subtle bg-panvas-bg-primary px-5 py-3.5">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <FileUp size={16} strokeWidth={1.75} className="shrink-0 text-panvas-accent-blue" />
              <h2 id="panvas-onenote-import-title" className="truncate text-sm font-semibold text-panvas-text-primary">
                Import OneNote
              </h2>
            </div>
            <p className="mt-0.5 truncate text-xs text-panvas-text-tertiary">
              Convert .one sections, .onetoc2 notebooks, or .onepkg packages into editable Panvas pages
            </p>
          </div>
          <button
            type="button"
            disabled={isImporting}
            onClick={onClose}
            aria-label="Close Import OneNote modal"
            className="panvas-icon-control shrink-0 active:scale-[0.98] transition-transform duration-150 ease-out focus-ring disabled:opacity-45"
          >
            <X size={16} strokeWidth={1.75} />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {result ? (
            <div className="rounded-lg border border-panvas-border-subtle bg-panvas-bg-primary p-4 space-y-3">
              <div className="flex items-center gap-2 text-panvas-accent-emerald">
                <CheckCircle2 size={18} strokeWidth={1.75} className="shrink-0" />
                <span className="text-sm font-semibold text-panvas-text-primary">
                  Imported “{result.notebookName}”
                </span>
              </div>
              <p className="text-xs text-panvas-text-secondary tabular-nums">
                {result.sectionCount} {result.sectionCount === 1 ? 'section' : 'sections'}
                {result.subSectionCount > 0 ? ` · ${result.subSectionCount} sub-sections` : ''}
                {' · '}
                {result.pageCount} {result.pageCount === 1 ? 'page' : 'pages'}
                {' · '}
                {result.strokeCount} {result.strokeCount === 1 ? 'stroke' : 'strokes'}
                {' · '}
                {result.imageCount} {result.imageCount === 1 ? 'image' : 'images'}
              </p>

              <div className="grid grid-cols-2 gap-2 text-xs">
                <div className="rounded-md border border-panvas-border-subtle bg-panvas-bg-secondary/60 px-3 py-2">
                  <div className="text-panvas-text-tertiary">Sections &amp; Groups</div>
                  <div className="mt-0.5 text-sm font-semibold tabular-nums text-panvas-text-primary">
                    {result.sectionCount + result.subSectionCount}
                  </div>
                </div>
                <div className="rounded-md border border-panvas-border-subtle bg-panvas-bg-secondary/60 px-3 py-2">
                  <div className="text-panvas-text-tertiary">Pages</div>
                  <div className="mt-0.5 text-sm font-semibold tabular-nums text-panvas-text-primary">
                    {result.pageCount}
                  </div>
                </div>
                <div className="rounded-md border border-panvas-border-subtle bg-panvas-bg-secondary/60 px-3 py-2">
                  <div className="text-panvas-text-tertiary">Editable Ink Strokes</div>
                  <div className="mt-0.5 text-sm font-semibold tabular-nums text-panvas-text-primary">
                    {result.strokeCount}
                  </div>
                </div>
                <div className="rounded-md border border-panvas-border-subtle bg-panvas-bg-secondary/60 px-3 py-2">
                  <div className="text-panvas-text-tertiary">Text &amp; Images</div>
                  <div className="mt-0.5 text-sm font-semibold tabular-nums text-panvas-text-primary">
                    {result.textObjectCount + result.imageCount}
                  </div>
                </div>
              </div>

              {result.warnings.length > 0 && (
                <details className="rounded-md border border-panvas-border-subtle bg-panvas-bg-secondary/50 px-3 py-2 text-xs">
                  <summary className="flex cursor-pointer list-none items-center justify-between gap-2 font-medium text-panvas-accent-amber">
                    <span className="inline-flex items-center gap-1.5">
                      <AlertTriangle size={14} strokeWidth={1.75} />
                      {result.warnings.length} non-fatal {result.warnings.length === 1 ? 'warning' : 'warnings'}
                    </span>
                    <ChevronDown size={14} strokeWidth={1.75} />
                  </summary>
                  <ul className="mt-2 max-h-32 space-y-1 overflow-y-auto border-t border-panvas-border-subtle pt-2 text-[11px] text-panvas-text-secondary">
                    {result.warnings.map((w, idx) => (
                      <li key={idx} className="leading-relaxed">{w}</li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
          ) : (
            <>
              {/* Dropzone */}
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  if (!isImporting) setIsDragOver(true);
                }}
                onDragLeave={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setIsDragOver(false);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setIsDragOver(false);
                  if (!isImporting && e.dataTransfer.files?.length) {
                    void ingestFileList(e.dataTransfer.files);
                  }
                }}
                className={`rounded-lg border-2 border-dashed p-4 text-center transition-colors duration-150 ${
                  isDragOver
                    ? 'border-panvas-accent-blue bg-panvas-accent-blue/10'
                    : 'border-panvas-border-default bg-panvas-bg-primary'
                }`}
              >
                <div className="mx-auto flex h-9 w-9 items-center justify-center rounded-lg bg-panvas-bg-secondary text-panvas-accent-blue">
                  <FileUp size={18} strokeWidth={1.75} />
                </div>
                <p className="mt-2 text-xs font-medium text-panvas-text-primary">
                  Drop .one, .onetoc2, or .onepkg files here
                </p>
                <p className="mt-0.5 text-[11px] text-panvas-text-tertiary">
                  Section groups become nested Panvas sub-sections automatically
                </p>
                <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    disabled={isImporting}
                    onClick={() => fileInputRef.current?.click()}
                    className="panvas-control inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium active:scale-[0.98] transition-transform duration-150 ease-out focus-ring disabled:opacity-45"
                  >
                    <FileUp size={13} strokeWidth={1.75} />
                    <span>Choose Files</span>
                  </button>
                  <button
                    type="button"
                    disabled={isImporting}
                    onClick={() => folderInputRef.current?.click()}
                    className="panvas-control inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium active:scale-[0.98] transition-transform duration-150 ease-out focus-ring disabled:opacity-45"
                  >
                    <FolderOpen size={13} strokeWidth={1.75} />
                    <span>Choose Notebook Folder</span>
                  </button>
                </div>
              </div>

              {/* Selected files list */}
              {entries.length > 0 && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-semibold uppercase tracking-wide text-panvas-text-tertiary">
                      Selected Files ({entries.length})
                    </span>
                    <button
                      type="button"
                      disabled={isImporting}
                      onClick={() => setEntries([])}
                      className="text-[11px] text-panvas-text-tertiary hover:text-panvas-text-primary disabled:opacity-45"
                    >
                      Clear all
                    </button>
                  </div>
                  <div className="max-h-32 overflow-y-auto rounded-lg border border-panvas-border-subtle bg-panvas-bg-primary divide-y divide-panvas-border-subtle/70">
                    {entries.map((entry) => (
                      <div key={entry.id} className="flex items-center justify-between gap-2 px-3 py-1.5 text-xs">
                        <div className="min-w-0 flex-1">
                          <div className="truncate font-medium text-panvas-text-primary">
                            {entry.file.relativePath || entry.file.name}
                          </div>
                          <div className="flex items-center gap-2 text-[10px] text-panvas-text-tertiary tabular-nums">
                            <span
                              className={
                                entry.kind === 'encrypted' || entry.kind === 'unknown'
                                  ? 'text-panvas-accent-rose font-medium'
                                  : 'text-panvas-accent-blue'
                              }
                            >
                              {KIND_LABELS[entry.kind]}
                            </span>
                            <span>·</span>
                            <span>{formatByteSize(entry.sizeBytes)}</span>
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={isImporting}
                          aria-label={`Remove ${entry.file.name}`}
                          onClick={() => setEntries((prev) => prev.filter((item) => item.id !== entry.id))}
                          className="panvas-icon-control shrink-0 active:scale-[0.98] transition-transform duration-150 ease-out"
                        >
                          <Trash2 size={13} strokeWidth={1.75} />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Destination */}
              <div className="space-y-2">
                <span className="block text-[11px] font-semibold uppercase tracking-wide text-panvas-text-tertiary">
                  Destination
                </span>
                <div className="grid grid-cols-2 gap-1.5 rounded-lg border border-panvas-border-subtle bg-panvas-bg-secondary p-1">
                  <button
                    type="button"
                    disabled={isImporting}
                    onClick={() => setDestination('new-notebook')}
                    className={`rounded-md px-2.5 py-1.5 text-xs font-medium active:scale-[0.98] transition-transform duration-150 ease-out ${
                      destination === 'new-notebook'
                        ? 'bg-panvas-bg-elevated text-panvas-text-primary shadow-sm'
                        : 'text-panvas-text-secondary hover:text-panvas-text-primary'
                    }`}
                  >
                    New Notebook
                  </button>
                  <button
                    type="button"
                    disabled={isImporting || workspaceNotebooks.length === 0}
                    onClick={() => setDestination('existing-notebook')}
                    className={`rounded-md px-2.5 py-1.5 text-xs font-medium active:scale-[0.98] transition-transform duration-150 ease-out disabled:opacity-45 ${
                      destination === 'existing-notebook'
                        ? 'bg-panvas-bg-elevated text-panvas-text-primary shadow-sm'
                        : 'text-panvas-text-secondary hover:text-panvas-text-primary'
                    }`}
                  >
                    Existing Notebook
                  </button>
                </div>

                {destination === 'new-notebook' ? (
                  <input
                    type="text"
                    value={newNotebookName}
                    disabled={isImporting}
                    onChange={(e) => {
                      setNameEditedManually(true);
                      setNewNotebookName(e.target.value);
                    }}
                    placeholder="Notebook name"
                    aria-label="New notebook name"
                    className="w-full rounded-lg border border-panvas-border-default bg-panvas-bg-primary px-3 py-2 text-xs text-panvas-text-primary placeholder:text-panvas-text-tertiary focus:border-panvas-accent-blue focus:outline-none"
                  />
                ) : (
                  <select
                    value={targetNotebookId}
                    disabled={isImporting}
                    onChange={(e) => setTargetNotebookId(e.target.value)}
                    aria-label="Existing notebook"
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

              {/* Ink Color & Smart Contrast */}
              <div className="space-y-2">
                <span className="block text-[11px] font-semibold uppercase tracking-wide text-panvas-text-tertiary">
                  Ink Contrast
                </span>
                <div className="grid grid-cols-3 gap-1.5">
                  {([
                    ['auto-contrast', 'Auto-Contrast', 'Adapts light ink for paper'],
                    ['keep', 'Keep Original', 'Exact OneNote ink colors'],
                    ['recolor', 'Recolor All Ink', 'Unified pen swatch'],
                  ] as const).map(([id, label, desc]) => (
                    <button
                      key={id}
                      type="button"
                      disabled={isImporting}
                      onClick={() => setInkColorMode(id)}
                      className={`rounded-lg border px-2.5 py-2 text-left active:scale-[0.98] transition-transform duration-150 ease-out ${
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
                        disabled={isImporting}
                        onClick={() => setRecolorHex(sw.hex)}
                        aria-label={sw.label}
                        title={sw.label}
                        className={`h-6 w-6 rounded-full border active:scale-[0.95] transition-transform duration-150 ease-out ${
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

              {/* Live Progress */}
              {isImporting && (
                <div className="rounded-lg border border-panvas-border-subtle bg-panvas-bg-primary p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="inline-flex min-w-0 items-center gap-1.5 font-medium text-panvas-text-primary">
                      <Loader2 size={14} className="shrink-0 animate-spin text-panvas-accent-blue" />
                      <span className="truncate">{progress?.label || 'Importing OneNote…'}</span>
                    </span>
                    <span className="shrink-0 tabular-nums text-panvas-text-tertiary">{progressPct}%</span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-panvas-bg-secondary">
                    <div
                      className="h-full rounded-full bg-panvas-accent-blue transition-[width] duration-150 ease-out"
                      style={{ width: `${progressPct}%` }}
                    />
                  </div>
                </div>
              )}

              {errorMsg && (
                <div className="flex items-start gap-2 rounded-lg border border-panvas-accent-rose/35 bg-panvas-accent-rose/10 px-3 py-2 text-xs text-panvas-accent-rose">
                  <AlertCircle size={14} strokeWidth={1.75} className="mt-0.5 shrink-0" />
                  <span>{errorMsg}</span>
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 border-t border-panvas-border-subtle bg-panvas-bg-primary px-5 py-3">
          {result ? (
            <>
              <button
                type="button"
                onClick={onClose}
                className="panvas-action-button panvas-action-button--secondary active:scale-[0.98] transition-transform duration-150 ease-out focus-ring"
              >
                Close
              </button>
              <button
                type="button"
                onClick={() => {
                  void onOpenImportedNotebook?.(result);
                  onClose();
                }}
                className="panvas-action-button panvas-action-button--primary active:scale-[0.98] transition-transform duration-150 ease-out focus-ring"
              >
                <BookOpen size={14} strokeWidth={1.75} />
                <span>Open Notebook</span>
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={handleCancelOrClose}
                className="panvas-action-button panvas-action-button--secondary active:scale-[0.98] transition-transform duration-150 ease-out focus-ring"
              >
                {isImporting ? 'Cancel' : 'Close'}
              </button>
              <button
                type="button"
                disabled={!canImport}
                onClick={() => void handleStartImport()}
                className="panvas-action-button panvas-action-button--primary active:scale-[0.98] transition-transform duration-150 ease-out focus-ring disabled:opacity-45"
              >
                <FileUp size={14} strokeWidth={1.75} />
                <span>{isImporting ? 'Importing…' : 'Import OneNote'}</span>
              </button>
            </>
          )}
        </div>
      </section>
    </div>
  );
}
