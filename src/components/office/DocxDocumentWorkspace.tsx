// ============================================
// Panvas — Native Word (.docx) Document Studio Workspace
// Lazy-loaded via React.lazy on /app/docs/:docId
// ============================================

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Underline from '@tiptap/extension-underline';
import Link from '@tiptap/extension-link';
import Highlight from '@tiptap/extension-highlight';
import TextAlign from '@tiptap/extension-text-align';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import { TextStyle } from '@tiptap/extension-text-style';
import Color from '@tiptap/extension-color';
import FontFamily from '@tiptap/extension-font-family';
import { Table } from '@tiptap/extension-table';
import { TableRow } from '@tiptap/extension-table-row';
import { TableCell } from '@tiptap/extension-table-cell';
import { TableHeader } from '@tiptap/extension-table-header';
import {
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  ArrowLeft,
  Bold,
  Download,
  Eraser,
  FileText,
  Highlighter,
  ImagePlus,
  Italic,
  List,
  ListOrdered,
  PenLine,
  Printer,
  Redo2,
  SlidersHorizontal,
  Strikethrough,
  Table as TableIcon,
  Type,
  Underline as UnderlineIcon,
  Undo2,
  X,
} from 'lucide-react';
import { useLocation } from 'wouter';
import { FontSize } from '@/components/notebook/FontSizeExtension';
import { NotebookImage, NotebookInlineImage } from '@/components/notebook/notebookAssetImage';
import { getSafeNotebookLink } from '@/components/notebook/notebookClipboard';
import { exportWordDocToDocx } from '@/services/office/docxCodec';
import { getWordDoc, saveWordDoc } from '@/services/office/wordDocDb';
import type { DocxInkStroke, DocxPageSetup, WordDocumentData } from '@/services/office/docxTypes';
import { canvasRepository } from '@/repositories/CanvasRepository';
import { useAuthStore } from '@/stores/authStore';
import { useUIStore } from '@/stores/uiStore';

type DocTool = 'text' | 'pen' | 'highlighter' | 'eraser';

const INK_SWATCHES = ['#111827', '#2563EB', '#DC2626', '#059669', '#D97706', '#7C3AED'] as const;
const PAPER_SWATCHES = ['#ffffff', '#fdfbf7', '#f8fafc', '#fefce8', '#f0fdf4'] as const;
const FONT_OPTIONS = ['Inter', 'Georgia', 'Times New Roman', 'Arial', 'Calibri', 'JetBrains Mono'] as const;
const SIZE_OPTIONS = ['10pt', '11pt', '12pt', '14pt', '16pt', '18pt', '24pt', '32pt'] as const;
const PAGE_PRESETS = [
  { id: 'a4', label: 'A4 (210 × 297 mm)', w: 794, h: 1123 },
  { id: 'letter', label: 'US Letter (8.5 × 11 in)', w: 816, h: 1056 },
  { id: 'legal', label: 'US Legal (8.5 × 14 in)', w: 816, h: 1344 },
] as const;
const MARGIN_PRESETS = [
  { id: 'narrow', label: 'Narrow (0.5 in)', px: 48 },
  { id: 'normal', label: 'Normal (1 in)', px: 96 },
  { id: 'wide', label: 'Wide (1.25 in)', px: 120 },
] as const;

let inkIdSeq = 0;
function nextInkId(): string {
  inkIdSeq += 1;
  return `doc-ink-${Date.now().toString(36)}-${inkIdSeq.toString(36)}`;
}

function isDarkHex(hex: string): boolean {
  const clean = hex.replace('#', '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return false;
  const r = Number.parseInt(clean.slice(0, 2), 16) / 255;
  const g = Number.parseInt(clean.slice(2, 4), 16) / 255;
  const b = Number.parseInt(clean.slice(4, 6), 16) / 255;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.35;
}

export function DocxDocumentWorkspace({ docId }: { docId: string }) {
  const [, navigate] = useLocation();
  const userId = useAuthStore(s => s.user?.id ?? null);
  const showToast = useUIStore(s => s.showToast);

  const [doc, setDoc] = useState<WordDocumentData | null>(null);
  const [loading, setLoading] = useState(true);
  const [titleInput, setTitleInput] = useState('');
  const [tool, setTool] = useState<DocTool>('text');
  const [inkColor, setInkColor] = useState<string>(INK_SWATCHES[0]);
  const [showPageSetup, setShowPageSetup] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [draftStroke, setDraftStroke] = useState<DocxInkStroke | null>(null);

  const latestDocRef = useRef<WordDocumentData | null>(null);
  const saveTimerRef = useRef<number | null>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const drawingRef = useRef(false);
  const draftStrokeRef = useRef<DocxInkStroke | null>(null);
  const loadedDocIdRef = useRef<string | null>(null);

  latestDocRef.current = doc;

  const scheduleSave = useCallback((nextDoc: WordDocumentData) => {
    if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      void saveWordDoc(nextDoc).catch(err => console.warn('[DocxDocumentWorkspace] Save failed:', err));
    }, 400);
  }, []);

  const flushSave = useCallback(async (target?: WordDocumentData | null) => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const candidate = target ?? latestDocRef.current;
    if (!candidate) return;
    try {
      await saveWordDoc(candidate);
    } catch (err) {
      console.warn('[DocxDocumentWorkspace] Flush save failed:', err);
    }
  }, []);

  useEffect(() => {
    let active = true;
    setLoading(true);
    void getWordDoc(docId).then(found => {
      if (!active) return;
      if (!found) {
        setDoc(null);
        setLoading(false);
        return;
      }
      loadedDocIdRef.current = null;
      setDoc(found);
      setTitleInput(found.title);
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [docId]);

  useEffect(() => {
    return () => {
      void flushSave();
    };
  }, [flushSave]);

  const extensions = useMemo(
    () => [
      StarterKit.configure({
        heading: { levels: [1, 2, 3, 4, 5, 6] },
        link: false,
        underline: false,
      }),
      Underline,
      TextStyle,
      Color,
      FontFamily,
      FontSize,
      Highlight.configure({ multicolor: true }),
      TextAlign.configure({ types: ['heading', 'paragraph'] }),
      Link.configure({
        openOnClick: true,
        protocols: ['http', 'https', 'mailto'],
        isAllowedUri: url => getSafeNotebookLink(url) !== null,
        HTMLAttributes: { class: 'text-blue-700 underline underline-offset-2', target: '_blank', rel: 'noopener noreferrer' },
      }),
      TaskList,
      TaskItem.configure({ nested: true }),
      Table.configure({
        resizable: true,
        HTMLAttributes: { class: 'border-collapse w-full my-3 border border-neutral-300' },
      }),
      TableRow,
      TableHeader.configure({
        HTMLAttributes: { class: 'bg-neutral-100 font-semibold border border-neutral-300 px-2.5 py-1.5 text-left align-top' },
      }),
      TableCell.configure({
        HTMLAttributes: { class: 'border border-neutral-300 px-2.5 py-1.5 align-top' },
      }),
      NotebookImage,
      NotebookInlineImage,
    ],
    [],
  );

  const editor = useEditor({
    extensions,
    content: { type: 'doc', content: [{ type: 'paragraph' }] },
    editable: tool === 'text',
    editorProps: {
      attributes: {
        class: 'outline-none min-h-[420px] leading-relaxed [&_h1]:text-3xl [&_h1]:font-bold [&_h1]:mb-3 [&_h2]:text-2xl [&_h2]:font-semibold [&_h2]:mt-5 [&_h2]:mb-2 [&_h3]:text-xl [&_h3]:font-semibold [&_h3]:mt-4 [&_h3]:mb-1.5 [&_p]:mb-2.5 [&_ul]:list-disc [&_ul]:pl-6 [&_ul]:mb-2.5 [&_ol]:list-decimal [&_ol]:pl-6 [&_ol]:mb-2.5 [&_blockquote]:border-l-4 [&_blockquote]:border-neutral-300 [&_blockquote]:pl-4 [&_blockquote]:italic [&_code]:font-mono [&_code]:bg-neutral-100 [&_code]:px-1 [&_code]:rounded [&_img]:max-w-full [&_img]:h-auto',
        role: 'textbox',
        'aria-multiline': 'true',
        'aria-label': 'Word document editor',
      },
    },
    onUpdate: ({ editor: current }) => {
      const currentDoc = latestDocRef.current;
      if (!currentDoc) return;
      const next: WordDocumentData = {
        ...currentDoc,
        tiptapDoc: current.getJSON() as Record<string, unknown>,
        updatedAt: Date.now(),
      };
      setDoc(next);
      scheduleSave(next);
    },
  });

  useEffect(() => {
    if (!editor || !doc || loadedDocIdRef.current === doc.id) return;
    loadedDocIdRef.current = doc.id;
    editor.commands.setContent(doc.tiptapDoc as any, { emitUpdate: false });
  }, [editor, doc]);

  useEffect(() => {
    editor?.setEditable(tool === 'text', false);
  }, [editor, tool]);

  const updateDoc = useCallback(
    (updater: (prev: WordDocumentData) => WordDocumentData) => {
      setDoc(prev => {
        if (!prev) return prev;
        const next = updater(prev);
        scheduleSave(next);
        return next;
      });
    },
    [scheduleSave],
  );

  const commitTitle = () => {
    if (!doc) return;
    const trimmed = titleInput.trim() || 'Untitled Document';
    setTitleInput(trimmed);
    if (trimmed !== doc.title) {
      updateDoc(prev => ({ ...prev, title: trimmed, updatedAt: Date.now() }));
    }
  };

  const updatePageSetup = (patch: Partial<DocxPageSetup>) => {
    updateDoc(prev => ({
      ...prev,
      pageSetup: {
        ...prev.pageSetup,
        ...patch,
        margins: patch.margins ? { ...prev.pageSetup.margins, ...patch.margins } : prev.pageSetup.margins,
      },
      updatedAt: Date.now(),
    }));
  };

  const handleInsertImage = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !doc || !editor) return;
    try {
      const buffer = await file.arrayBuffer();
      const stored = await canvasRepository.storeImage(
        userId,
        doc.id,
        file.name,
        file.type || 'image/png',
        buffer,
        doc.workspaceId,
      );
      editor.chain().focus().insertContent({
        type: 'image',
        attrs: { fileId: stored.id, alt: file.name, width: 480 },
      }).run();
      showToast(`Inserted "${file.name}".`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to insert image.', 'error');
    }
  };

  const handleExport = async () => {
    const current = latestDocRef.current;
    if (!current || isExporting) return;
    setIsExporting(true);
    try {
      await flushSave(current);
      const result = await exportWordDocToDocx(current, {
        download: true,
        resolveImage: async fileId => {
          const file = await canvasRepository.getImage(fileId);
          if (!file?.data) return null;
          return {
            bytes: new Uint8Array(file.data),
            mimeType: file.mimeType || 'image/png',
            fileName: file.fileName || `${fileId}.png`,
          };
        },
      });
      showToast(`Exported "${result.fileName}".`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not export .docx file.', 'error');
    } finally {
      setIsExporting(false);
    }
  };

  const sheetPointFromEvent = (e: React.PointerEvent<SVGSVGElement>): { x: number; y: number } | null => {
    const rect = sheetRef.current?.getBoundingClientRect();
    if (!rect) return null;
    return {
      x: Math.round((e.clientX - rect.left) * 10) / 10,
      y: Math.round((e.clientY - rect.top) * 10) / 10,
    };
  };

  const handleInkPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (tool === 'text' || !doc) return;
    const pt = sheetPointFromEvent(e);
    if (!pt) return;
    e.currentTarget.setPointerCapture(e.pointerId);

    if (tool === 'eraser') {
      const hitRadius = 18;
      const remaining = doc.inkStrokes.filter(
        st => !st.points.some(p => Math.hypot(p.x - pt.x, p.y - pt.y) <= hitRadius),
      );
      if (remaining.length !== doc.inkStrokes.length) {
        updateDoc(prev => ({ ...prev, inkStrokes: remaining, updatedAt: Date.now() }));
      }
      return;
    }

    drawingRef.current = true;
    const stroke: DocxInkStroke = {
      id: nextInkId(),
      tool: tool === 'highlighter' ? 'highlighter' : 'pen',
      color: tool === 'highlighter' ? '#fde047' : inkColor,
      thickness: tool === 'highlighter' ? 16 : 2.5,
      opacity: tool === 'highlighter' ? 0.38 : 1,
      points: [pt],
    };
    draftStrokeRef.current = stroke;
    setDraftStroke(stroke);
  };

  const handleInkPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!drawingRef.current || !draftStrokeRef.current) return;
    const pt = sheetPointFromEvent(e);
    if (!pt) return;
    const updated: DocxInkStroke = {
      ...draftStrokeRef.current,
      points: [...draftStrokeRef.current.points, pt],
    };
    draftStrokeRef.current = updated;
    setDraftStroke(updated);
  };

  const handleInkPointerUp = () => {
    if (!drawingRef.current || !draftStrokeRef.current) return;
    const finalized = draftStrokeRef.current;
    drawingRef.current = false;
    draftStrokeRef.current = null;
    setDraftStroke(null);
    updateDoc(prev => ({
      ...prev,
      inkStrokes: [...prev.inkStrokes, finalized],
      updatedAt: Date.now(),
    }));
  };

  if (loading) {
    return (
      <div className="flex h-full w-full items-center justify-center bg-panvas-bg-primary text-sm text-panvas-text-secondary">
        Loading Word document…
      </div>
    );
  }

  if (!doc) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-panvas-bg-primary p-6 text-center">
        <FileText size={28} className="text-panvas-text-tertiary" />
        <p className="text-sm font-medium text-panvas-text-primary">Word document not found</p>
        <button
          type="button"
          onClick={() => navigate('/app/library')}
          className="panvas-action-button panvas-action-button--secondary focus-ring"
        >
          <ArrowLeft size={14} />
          Back to Library
        </button>
      </div>
    );
  }

  const sheetBg = doc.pageSetup.backgroundColor || '#ffffff';
  const sheetTextColor = isDarkHex(sheetBg) ? '#f8fafc' : '#111827';
  const allStrokes = draftStroke ? [...doc.inkStrokes, draftStroke] : doc.inkStrokes;

  const toolBtn = (active: boolean) =>
    `inline-flex h-7 items-center justify-center rounded-md px-2 text-xs transition-colors focus-ring ${
      active
        ? 'bg-panvas-bg-active text-panvas-text-primary font-medium'
        : 'text-panvas-text-secondary hover:bg-panvas-bg-hover hover:text-panvas-text-primary'
    }`;

  return (
    <div className="flex h-full w-full flex-col bg-panvas-bg-secondary text-panvas-text-primary overflow-hidden">
      <input
        ref={imageInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        onChange={e => void handleInsertImage(e)}
        className="hidden"
      />

      {/* Top Studio Header */}
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-panvas-border-subtle bg-panvas-bg-primary px-3 py-2 print:hidden">
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            onClick={() => {
              void flushSave();
              navigate('/app/library');
            }}
            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-panvas-text-secondary hover:bg-panvas-bg-hover hover:text-panvas-text-primary focus-ring"
            aria-label="Back to Library"
            title="Back to Library"
          >
            <ArrowLeft size={15} />
          </button>
          <span className="inline-flex h-6 items-center rounded bg-panvas-accent-blue/15 px-1.5 font-mono text-[10px] font-semibold tracking-wider text-panvas-accent-blue">
            DOCX
          </span>
          <input
            type="text"
            aria-label="Document title"
            value={titleInput}
            onChange={e => setTitleInput(e.target.value)}
            onBlur={commitTitle}
            onKeyDown={e => {
              if (e.key === 'Enter') {
                e.currentTarget.blur();
              }
            }}
            className="min-w-[140px] max-w-[340px] truncate rounded-md border border-transparent bg-transparent px-2 py-1 text-sm font-semibold text-panvas-text-primary hover:border-panvas-border-subtle focus:border-panvas-accent-blue focus:bg-panvas-bg-secondary focus:outline-none"
          />
        </div>

        <div className="flex items-center gap-1.5">
          <div className="relative">
            <button
              type="button"
              onClick={() => setShowPageSetup(v => !v)}
              aria-expanded={showPageSetup}
              className={toolBtn(showPageSetup)}
              title="Page Setup"
            >
              <SlidersHorizontal size={14} className="mr-1.5" />
              Page Setup
            </button>
            {showPageSetup && (
              <div className="panvas-overlay absolute right-0 top-[calc(100%+6px)] z-30 w-[min(18rem,calc(100vw-1.5rem))] max-h-[calc(100dvh-6rem)] overflow-y-auto overscroll-contain rounded-xl border border-panvas-border-default bg-panvas-bg-elevated p-3.5 shadow-glass-lg">
                <div className="mb-2.5 flex items-center justify-between">
                  <span className="text-xs font-semibold text-panvas-text-primary">Page Setup</span>
                  <button
                    type="button"
                    onClick={() => setShowPageSetup(false)}
                    className="rounded p-0.5 text-panvas-text-tertiary hover:bg-panvas-bg-hover hover:text-panvas-text-primary"
                    aria-label="Close page setup"
                  >
                    <X size={13} />
                  </button>
                </div>
                <div className="space-y-3 text-xs">
                  <div>
                    <span className="mb-1 block text-[11px] font-medium text-panvas-text-secondary">Paper Size</span>
                    <div className="space-y-1">
                      {PAGE_PRESETS.map(preset => {
                        const w = doc.pageSetup.orientation === 'landscape' ? preset.h : preset.w;
                        const h = doc.pageSetup.orientation === 'landscape' ? preset.w : preset.h;
                        const active = Math.abs(doc.pageSetup.pageWidthPx - w) < 12 && Math.abs(doc.pageSetup.pageHeightPx - h) < 12;
                        return (
                          <button
                            key={preset.id}
                            type="button"
                            onClick={() => updatePageSetup({ pageWidthPx: w, pageHeightPx: h })}
                            className={`flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left ${active ? 'bg-panvas-accent-blue/15 text-panvas-accent-blue font-medium' : 'hover:bg-panvas-bg-hover text-panvas-text-secondary'}`}
                          >
                            <span>{preset.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <div>
                    <span className="mb-1 block text-[11px] font-medium text-panvas-text-secondary">Orientation</span>
                    <div className="grid grid-cols-2 gap-1.5">
                      {(['portrait', 'landscape'] as const).map(orient => (
                        <button
                          key={orient}
                          type="button"
                          onClick={() => {
                            if (doc.pageSetup.orientation === orient) return;
                            updatePageSetup({
                              orientation: orient,
                              pageWidthPx: doc.pageSetup.pageHeightPx,
                              pageHeightPx: doc.pageSetup.pageWidthPx,
                            });
                          }}
                          className={`rounded-md border px-2 py-1 capitalize ${doc.pageSetup.orientation === orient ? 'border-panvas-accent-blue bg-panvas-accent-blue/10 text-panvas-accent-blue font-medium' : 'border-panvas-border-subtle text-panvas-text-secondary hover:bg-panvas-bg-hover'}`}
                        >
                          {orient}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div>
                    <span className="mb-1 block text-[11px] font-medium text-panvas-text-secondary">Margins</span>
                    <div className="grid grid-cols-3 gap-1">
                      {MARGIN_PRESETS.map(m => (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => updatePageSetup({ margins: { topPx: m.px, rightPx: m.px, bottomPx: m.px, leftPx: m.px } })}
                          className={`rounded-md border px-1.5 py-1 text-[11px] capitalize ${doc.pageSetup.margins.leftPx === m.px ? 'border-panvas-accent-blue bg-panvas-accent-blue/10 text-panvas-accent-blue font-medium' : 'border-panvas-border-subtle text-panvas-text-secondary hover:bg-panvas-bg-hover'}`}
                        >
                          {m.id}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div>
                    <span className="mb-1 block text-[11px] font-medium text-panvas-text-secondary">Paper Color</span>
                    <div className="flex items-center gap-1.5">
                      {PAPER_SWATCHES.map(hex => (
                        <button
                          key={hex}
                          type="button"
                          aria-label={`Paper color ${hex}`}
                          onClick={() => updatePageSetup({ backgroundColor: hex })}
                          className={`h-6 w-6 rounded-full border ${doc.pageSetup.backgroundColor.toLowerCase() === hex ? 'ring-2 ring-panvas-accent-blue border-panvas-accent-blue' : 'border-panvas-border-default'}`}
                          style={{ backgroundColor: hex }}
                        />
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() => window.print()}
            className={toolBtn(false)}
            title="Print document"
          >
            <Printer size={14} className="mr-1.5" />
            Print
          </button>
          <button
            type="button"
            disabled={isExporting}
            onClick={() => void handleExport()}
            className="panvas-action-button panvas-action-button--primary h-7 px-3 text-xs focus-ring"
          >
            <Download size={13} />
            {isExporting ? 'Exporting…' : 'Export .docx'}
          </button>
        </div>
      </header>

      {/* Word Formatting & Ink Ribbon */}
      <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-panvas-border-subtle bg-panvas-bg-primary/95 px-3 py-1.5 print:hidden">
        <button type="button" onClick={() => editor?.chain().focus().undo().run()} className={toolBtn(false)} aria-label="Undo" title="Undo"><Undo2 size={14} /></button>
        <button type="button" onClick={() => editor?.chain().focus().redo().run()} className={toolBtn(false)} aria-label="Redo" title="Redo"><Redo2 size={14} /></button>
        <span className="mx-1 h-4 w-px bg-panvas-border-subtle" />

        <select
          aria-label="Block style"
          value={
            editor?.isActive('heading', { level: 1 }) ? 'h1'
              : editor?.isActive('heading', { level: 2 }) ? 'h2'
                : editor?.isActive('heading', { level: 3 }) ? 'h3'
                  : 'p'
          }
          onChange={e => {
            const v = e.target.value;
            if (v === 'p') editor?.chain().focus().setParagraph().run();
            else editor?.chain().focus().toggleHeading({ level: Number(v[1]) as 1 | 2 | 3 }).run();
          }}
          className="h-7 rounded-md border border-panvas-border-subtle bg-panvas-bg-secondary px-2 text-xs text-panvas-text-primary focus-ring"
        >
          <option value="p">Normal</option>
          <option value="h1">Heading 1</option>
          <option value="h2">Heading 2</option>
          <option value="h3">Heading 3</option>
        </select>

        <select
          aria-label="Font family"
          defaultValue=""
          onChange={e => {
            if (!e.target.value) editor?.chain().focus().unsetFontFamily().run();
            else editor?.chain().focus().setFontFamily(e.target.value).run();
          }}
          className="h-7 rounded-md border border-panvas-border-subtle bg-panvas-bg-secondary px-2 text-xs text-panvas-text-primary focus-ring"
        >
          <option value="">Font</option>
          {FONT_OPTIONS.map(f => <option key={f} value={f}>{f}</option>)}
        </select>

        <select
          aria-label="Font size"
          defaultValue=""
          onChange={e => {
            if (!e.target.value) editor?.chain().focus().unsetFontSize().run();
            else editor?.chain().focus().setFontSize(e.target.value).run();
          }}
          className="h-7 rounded-md border border-panvas-border-subtle bg-panvas-bg-secondary px-1.5 text-xs text-panvas-text-primary focus-ring"
        >
          <option value="">Size</option>
          {SIZE_OPTIONS.map(s => <option key={s} value={s}>{s}</option>)}
        </select>

        <span className="mx-1 h-4 w-px bg-panvas-border-subtle" />

        <button type="button" onClick={() => editor?.chain().focus().toggleBold().run()} className={toolBtn(Boolean(editor?.isActive('bold')))} aria-label="Bold"><Bold size={14} /></button>
        <button type="button" onClick={() => editor?.chain().focus().toggleItalic().run()} className={toolBtn(Boolean(editor?.isActive('italic')))} aria-label="Italic"><Italic size={14} /></button>
        <button type="button" onClick={() => editor?.chain().focus().toggleUnderline().run()} className={toolBtn(Boolean(editor?.isActive('underline')))} aria-label="Underline"><UnderlineIcon size={14} /></button>
        <button type="button" onClick={() => editor?.chain().focus().toggleStrike().run()} className={toolBtn(Boolean(editor?.isActive('strike')))} aria-label="Strikethrough"><Strikethrough size={14} /></button>
        <button type="button" onClick={() => editor?.chain().focus().toggleHighlight({ color: '#fef08a' }).run()} className={toolBtn(Boolean(editor?.isActive('highlight')))} aria-label="Highlight text" title="Highlight"><Highlighter size={14} /></button>

        <span className="mx-1 h-4 w-px bg-panvas-border-subtle" />

        <button type="button" onClick={() => editor?.chain().focus().setTextAlign('left').run()} className={toolBtn(Boolean(editor?.isActive({ textAlign: 'left' })))} aria-label="Align left"><AlignLeft size={14} /></button>
        <button type="button" onClick={() => editor?.chain().focus().setTextAlign('center').run()} className={toolBtn(Boolean(editor?.isActive({ textAlign: 'center' })))} aria-label="Align center"><AlignCenter size={14} /></button>
        <button type="button" onClick={() => editor?.chain().focus().setTextAlign('right').run()} className={toolBtn(Boolean(editor?.isActive({ textAlign: 'right' })))} aria-label="Align right"><AlignRight size={14} /></button>
        <button type="button" onClick={() => editor?.chain().focus().setTextAlign('justify').run()} className={toolBtn(Boolean(editor?.isActive({ textAlign: 'justify' })))} aria-label="Justify"><AlignJustify size={14} /></button>

        <span className="mx-1 h-4 w-px bg-panvas-border-subtle" />

        <button type="button" onClick={() => editor?.chain().focus().toggleBulletList().run()} className={toolBtn(Boolean(editor?.isActive('bulletList')))} aria-label="Bullet list"><List size={14} /></button>
        <button type="button" onClick={() => editor?.chain().focus().toggleOrderedList().run()} className={toolBtn(Boolean(editor?.isActive('orderedList')))} aria-label="Numbered list"><ListOrdered size={14} /></button>
        <button type="button" onClick={() => editor?.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()} className={toolBtn(false)} aria-label="Insert table" title="Insert 3×3 table"><TableIcon size={14} /></button>
        <button type="button" onClick={() => imageInputRef.current?.click()} className={toolBtn(false)} aria-label="Insert image" title="Insert image"><ImagePlus size={14} /></button>

        <span className="mx-1 h-4 w-px bg-panvas-border-subtle" />

        {/* Ink Annotation Controls */}
        <button type="button" onClick={() => setTool('text')} className={toolBtn(tool === 'text')} title="Edit text"><Type size={14} className="mr-1" />Edit</button>
        <button type="button" onClick={() => setTool('pen')} className={toolBtn(tool === 'pen')} title="Annotate with Pen"><PenLine size={14} className="mr-1" />Ink</button>
        <button type="button" onClick={() => setTool('highlighter')} className={toolBtn(tool === 'highlighter')} title="Annotate with Highlighter"><Highlighter size={14} /></button>
        <button type="button" onClick={() => setTool('eraser')} className={toolBtn(tool === 'eraser')} title="Erase ink strokes"><Eraser size={14} /></button>
        {tool === 'pen' && (
          <div className="ml-1 flex items-center gap-1">
            {INK_SWATCHES.map(hex => (
              <button
                key={hex}
                type="button"
                onClick={() => setInkColor(hex)}
                aria-label={`Ink color ${hex}`}
                className={`h-4 w-4 rounded-full border ${inkColor === hex ? 'ring-2 ring-panvas-accent-blue border-white' : 'border-panvas-border-default'}`}
                style={{ backgroundColor: hex }}
              />
            ))}
          </div>
        )}
      </div>

      {/* Document Viewport — Native Crisp Paper Sheet */}
      <div className="min-w-0 flex-1 overflow-auto px-2 py-3 sm:p-6">
        <div
          ref={sheetRef}
          className="relative mx-auto rounded-[2px] border border-panvas-border-default/80 shadow-[0_8px_30px_rgba(0,0,0,0.14)] print:border-0 print:shadow-none"
          style={{
            width: `${doc.pageSetup.pageWidthPx}px`,
            minHeight: `${doc.pageSetup.pageHeightPx}px`,
            backgroundColor: sheetBg,
            color: sheetTextColor,
            paddingTop: `${doc.pageSetup.margins.topPx}px`,
            paddingRight: `${doc.pageSetup.margins.rightPx}px`,
            paddingBottom: `${doc.pageSetup.margins.bottomPx}px`,
            paddingLeft: `${doc.pageSetup.margins.leftPx}px`,
          }}
        >
          {doc.headerText && (
            <div className="mb-4 border-b border-neutral-200 pb-2 text-xs text-neutral-500 select-none">
              {doc.headerText}
            </div>
          )}

          <EditorContent editor={editor} />

          {doc.footerText && (
            <div className="mt-8 border-t border-neutral-200 pt-2 text-xs text-neutral-500 select-none">
              {doc.footerText}
            </div>
          )}

          {/* Optional SVG Ink Annotation Layer */}
          <svg
            onPointerDown={handleInkPointerDown}
            onPointerMove={handleInkPointerMove}
            onPointerUp={handleInkPointerUp}
            onPointerCancel={handleInkPointerUp}
            className={`absolute inset-0 h-full w-full ${tool === 'text' ? 'pointer-events-none' : 'cursor-crosshair touch-none'}`}
          >
            {allStrokes
              .filter(s => s.tool === 'highlighter')
              .map(stroke => (
                <polyline
                  key={stroke.id}
                  points={stroke.points.map(p => `${p.x},${p.y}`).join(' ')}
                  fill="none"
                  stroke={stroke.color}
                  strokeWidth={stroke.thickness}
                  strokeOpacity={stroke.opacity}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              ))}
            {allStrokes
              .filter(s => s.tool !== 'highlighter')
              .map(stroke => (
                <polyline
                  key={stroke.id}
                  points={stroke.points.map(p => `${p.x},${p.y}`).join(' ')}
                  fill="none"
                  stroke={stroke.color}
                  strokeWidth={stroke.thickness}
                  strokeOpacity={stroke.opacity}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              ))}
          </svg>
        </div>
      </div>
    </div>
  );
}
