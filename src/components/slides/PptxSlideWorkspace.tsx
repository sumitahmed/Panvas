// ============================================
// Panvas — PowerPoint (.pptx) Slide Studio Workspace
// Lazy-loaded via React.lazy on /app/slides/:deckId
// ============================================

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Bold,
  ChevronDown,
  Copy,
  Download,
  Eraser,
  Highlighter,
  ImagePlus,
  Italic,
  List,
  Minus,
  MousePointer2,
  Palette,
  PenLine,
  Play,
  Plus,
  Redo2,
  Shapes,
  Square,
  StickyNote,
  Trash2,
  Type,
  Undo2,
  X,
} from 'lucide-react';
import { useLocation } from 'wouter';
import {
  createBlankSlide,
  exportPptxDeck,
} from '@/services/office/pptxCodec';
import {
  getSlideDeck,
  saveSlideDeck,
} from '@/services/office/slideDeckDb';
import type {
  PptxDeckData,
  PptxImageElement,
  PptxInkStroke,
  PptxShapeElement,
  PptxShapeKind,
  PptxSlide,
  PptxSlideElement,
  PptxSlideLayoutPreset,
  PptxTextElement,
} from '@/services/office/pptxTypes';
import { canvasRepository } from '@/repositories/CanvasRepository';
import { useAuthStore } from '@/stores/authStore';
import { useUIStore } from '@/stores/uiStore';

type StudioTool = 'select' | 'pen' | 'highlighter' | 'eraser';
type ResizeHandle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';

const INK_SWATCHES = ['#111827', '#2563EB', '#DC2626', '#059669', '#D97706', '#7C3AED'] as const;
const SLIDE_BG_SWATCHES = ['#FFFFFF', '#F8FAFC', '#FEFCE8', '#EFF6FF', '#1E293B', '#0F172A'] as const;
const SHAPE_OPTIONS: Array<{ kind: PptxShapeKind; label: string }> = [
  { kind: 'rect', label: 'Rectangle' },
  { kind: 'roundRect', label: 'Rounded Box' },
  { kind: 'ellipse', label: 'Ellipse' },
  { kind: 'triangle', label: 'Triangle' },
  { kind: 'line', label: 'Line' },
  { kind: 'arrow', label: 'Arrow' },
];
const PRESET_OPTIONS: Array<{ preset: PptxSlideLayoutPreset; label: string }> = [
  { preset: 'blank', label: 'Blank Slide' },
  { preset: 'title', label: 'Title Slide' },
  { preset: 'title-content', label: 'Title + Content' },
  { preset: 'two-column', label: 'Two-Column' },
];

let localIdSeq = 0;
function nextLocalId(prefix: string): string {
  localIdSeq += 1;
  return `${prefix}-${Date.now().toString(36)}-${localIdSeq.toString(36)}`;
}

function textElementToPlainString(el: PptxTextElement): string {
  return el.paragraphs
    .map(p => (p.bullet ? '• ' : '') + p.runs.map(r => r.text).join(''))
    .join('\n');
}

function applyPlainStringToTextElement(el: PptxTextElement, raw: string): PptxTextElement {
  const firstRun = el.paragraphs[0]?.runs[0];
  const baseStyle = {
    bold: firstRun?.bold,
    italic: firstRun?.italic,
    color: firstRun?.color ?? '#111827',
    fontSize: firstRun?.fontSize ?? 18,
  };
  const firstAlign = el.paragraphs[0]?.align ?? 'left';
  const lines = raw.split('\n');
  return {
    ...el,
    paragraphs: lines.map((line, idx) => {
      const hasBullet = line.startsWith('• ');
      const text = hasBullet ? line.slice(2) : line;
      return {
        align: el.paragraphs[idx]?.align ?? firstAlign,
        bullet: hasBullet || undefined,
        runs: [{ ...baseStyle, text }],
      };
    }),
  };
}

function SlideImageView({
  element,
  resolvedUrls,
}: {
  element: PptxImageElement;
  resolvedUrls: Record<string, string>;
}) {
  const src = element.dataUrl || (element.fileId ? resolvedUrls[element.fileId] : undefined);
  if (!src) {
    return (
      <div className="h-full w-full flex items-center justify-center rounded border border-dashed border-panvas-border-default bg-panvas-bg-secondary text-xs text-panvas-text-tertiary">
        {element.alt || 'Image'}
      </div>
    );
  }
  return (
    <img
      src={src}
      alt={element.alt || ''}
      draggable={false}
      className="h-full w-full object-contain select-none pointer-events-none"
    />
  );
}

function SlideShapeSvg({ element }: { element: PptxShapeElement }) {
  const w = Math.max(4, element.width);
  const h = Math.max(4, element.height);
  const sw = Math.max(1, element.strokeWidth || 2);
  const fill = element.fillColor ?? 'none';
  const stroke = element.strokeColor || '#1E293B';

  return (
    <div className="relative h-full w-full select-none">
      <svg viewBox={`0 0 ${w} ${h}`} className="h-full w-full overflow-visible">
        {element.shapeType === 'rect' && (
          <rect x={sw / 2} y={sw / 2} width={Math.max(1, w - sw)} height={Math.max(1, h - sw)} fill={fill} stroke={stroke} strokeWidth={sw} />
        )}
        {element.shapeType === 'roundRect' && (
          <rect x={sw / 2} y={sw / 2} width={Math.max(1, w - sw)} height={Math.max(1, h - sw)} rx={Math.min(16, w / 6, h / 6)} fill={fill} stroke={stroke} strokeWidth={sw} />
        )}
        {element.shapeType === 'ellipse' && (
          <ellipse cx={w / 2} cy={h / 2} rx={Math.max(1, (w - sw) / 2)} ry={Math.max(1, (h - sw) / 2)} fill={fill} stroke={stroke} strokeWidth={sw} />
        )}
        {element.shapeType === 'triangle' && (
          <polygon points={`${w / 2},${sw} ${w - sw},${h - sw} ${sw},${h - sw}`} fill={fill} stroke={stroke} strokeWidth={sw} strokeLinejoin="round" />
        )}
        {element.shapeType === 'line' && (
          <line x1={0} y1={h / 2} x2={w} y2={h / 2} stroke={stroke} strokeWidth={sw} strokeLinecap="round" />
        )}
        {element.shapeType === 'arrow' && (
          <g>
            <line x1={0} y1={h / 2} x2={Math.max(0, w - 14)} y2={h / 2} stroke={stroke} strokeWidth={sw} strokeLinecap="round" />
            <polygon points={`${w},${h / 2} ${Math.max(0, w - 16)},${Math.max(0, h / 2 - 9)} ${Math.max(0, w - 16)},${Math.min(h, h / 2 + 9)}`} fill={stroke} />
          </g>
        )}
      </svg>
      {element.text && (
        <div className="absolute inset-0 flex items-center justify-center px-2 text-center text-sm font-medium pointer-events-none" style={{ color: stroke }}>
          {element.text}
        </div>
      )}
    </div>
  );
}

function SlideInkOverlaySvg({
  slide,
  width,
  height,
  draftStroke,
}: {
  slide: PptxSlide;
  width: number;
  height: number;
  draftStroke?: PptxInkStroke | null;
}) {
  const allStrokes = draftStroke ? [...slide.inkStrokes, draftStroke] : slide.inkStrokes;
  const highlighters = allStrokes.filter(s => s.tool === 'highlighter');
  const pens = allStrokes.filter(s => s.tool !== 'highlighter');

  const renderPolyline = (stroke: PptxInkStroke) => {
    if (stroke.points.length === 0) return null;
    const pts = stroke.points.length === 1
      ? `${stroke.points[0].x},${stroke.points[0].y} ${stroke.points[0].x + 0.5},${stroke.points[0].y + 0.5}`
      : stroke.points.map(p => `${p.x},${p.y}`).join(' ');
    return (
      <polyline
        key={stroke.id}
        points={pts}
        fill="none"
        stroke={stroke.color}
        strokeWidth={stroke.thickness}
        strokeOpacity={stroke.opacity}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    );
  };

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className="pointer-events-none absolute inset-0 h-full w-full"
    >
      {highlighters.map(renderPolyline)}
      {pens.map(renderPolyline)}
    </svg>
  );
}

function SlideCanvasContent({
  slide,
  width,
  height,
  resolvedUrls,
  editingElementId,
}: {
  slide: PptxSlide;
  width: number;
  height: number;
  resolvedUrls: Record<string, string>;
  editingElementId?: string | null;
}) {
  return (
    <>
      {slide.elements.map(el => {
        if (editingElementId === el.id) return null;
        return (
          <div
            key={el.id}
            style={{
              position: 'absolute',
              left: el.x,
              top: el.y,
              width: el.width,
              height: el.height,
            }}
          >
            {el.kind === 'text' && (
              <div
                className="h-full w-full overflow-hidden px-2 py-1.5"
                style={{ backgroundColor: el.fillColor ?? 'transparent' }}
              >
                {el.paragraphs.map((para, pIdx) => (
                  <p
                    key={pIdx}
                    className="leading-snug break-words whitespace-pre-wrap"
                    style={{ textAlign: para.align ?? 'left' }}
                  >
                    {para.bullet ? <span className="mr-1.5">•</span> : null}
                    {para.runs.map((run, rIdx) => (
                      <span
                        key={rIdx}
                        style={{
                          fontWeight: run.bold ? 700 : 400,
                          fontStyle: run.italic ? 'italic' : 'normal',
                          color: run.color ?? '#111827',
                          fontSize: `${run.fontSize ?? 18}px`,
                        }}
                      >
                        {run.text || (para.runs.length === 1 ? '\u00A0' : '')}
                      </span>
                    ))}
                  </p>
                ))}
              </div>
            )}
            {el.kind === 'shape' && <SlideShapeSvg element={el} />}
            {el.kind === 'image' && <SlideImageView element={el} resolvedUrls={resolvedUrls} />}
          </div>
        );
      })}
    </>
  );
}

export function PptxSlideWorkspace({ deckId }: { deckId: string }) {
  const [, navigate] = useLocation();
  const userId = useAuthStore(s => s.user?.id ?? null);
  const showToast = useUIStore(s => s.showToast);

  const [deck, setDeck] = useState<PptxDeckData | null>(null);
  const [loading, setLoading] = useState(true);
  const [activeSlideIndex, setActiveSlideIndex] = useState(0);
  const [selectedElementId, setSelectedElementId] = useState<string | null>(null);
  const [editingElementId, setEditingElementId] = useState<string | null>(null);
  const [editingTextValue, setEditingTextValue] = useState('');
  const [tool, setTool] = useState<StudioTool>('select');
  const [inkColor, setInkColor] = useState<string>(INK_SWATCHES[0]);
  const [showNotes, setShowNotes] = useState(true);
  const [isPresentMode, setIsPresentMode] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [titleInput, setTitleInput] = useState('');
  const [shapeMenuOpen, setShapeMenuOpen] = useState(false);
  const [addSlideMenuOpen, setAddSlideMenuOpen] = useState(false);
  const [bgMenuOpen, setBgMenuOpen] = useState(false);
  const [dragSlideIndex, setDragSlideIndex] = useState<number | null>(null);
  const [resolvedImageUrls, setResolvedImageUrls] = useState<Record<string, string>>({});

  const [undoStack, setUndoStack] = useState<PptxDeckData[]>([]);
  const [redoStack, setRedoStack] = useState<PptxDeckData[]>([]);

  const stageContainerRef = useRef<HTMLDivElement>(null);
  const [fitScale, setFitScale] = useState(0.75);
  const saveTimerRef = useRef<number | null>(null);
  const latestDeckRef = useRef<PptxDeckData | null>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const createdUrlsRef = useRef<Record<string, string>>({});

  const [draftStroke, setDraftStroke] = useState<PptxInkStroke | null>(null);
  const draftStrokeRef = useRef<PptxInkStroke | null>(null);
  const isDrawingRef = useRef(false);

  const dragActionRef = useRef<
    | { mode: 'move'; elementId: string; startX: number; startY: number; origX: number; origY: number }
    | { mode: 'resize'; elementId: string; handle: ResizeHandle; startX: number; startY: number; origX: number; origY: number; origW: number; origH: number }
    | null
  >(null);

  latestDeckRef.current = deck;

  useEffect(() => {
    let active = true;
    setLoading(true);
    void getSlideDeck(deckId).then(found => {
      if (!active) return;
      if (!found) {
        setDeck(null);
        setLoading(false);
        return;
      }
      const ordered = [...found.slides].sort((a, b) => a.order - b.order);
      setDeck({ ...found, slides: ordered });
      setTitleInput(found.title);
      setActiveSlideIndex(0);
      setSelectedElementId(null);
      setEditingElementId(null);
      setUndoStack([]);
      setRedoStack([]);
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [deckId]);

  const flushSave = useCallback(async (target?: PptxDeckData | null) => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const candidate = target ?? latestDeckRef.current;
    if (!candidate) return;
    try {
      await saveSlideDeck(candidate);
    } catch (err) {
      console.warn('[PptxSlideWorkspace] Save failed:', err);
    }
  }, []);

  const scheduleSave = useCallback((nextDeck: PptxDeckData) => {
    if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      void saveSlideDeck(nextDeck);
    }, 400);
  }, []);

  useEffect(() => {
    return () => {
      void flushSave();
      Object.values(createdUrlsRef.current).forEach(url => URL.revokeObjectURL(url));
      createdUrlsRef.current = {};
    };
  }, [flushSave]);

  // Hydrate repository image assets referenced by slides
  useEffect(() => {
    if (!deck) return;
    let active = true;
    const neededIds = new Set<string>();
    for (const slide of deck.slides) {
      for (const el of slide.elements) {
        if (el.kind === 'image' && el.fileId && !el.dataUrl && !createdUrlsRef.current[el.fileId]) {
          neededIds.add(el.fileId);
        }
      }
    }
    if (neededIds.size === 0) return;

    void Promise.all(
      [...neededIds].map(async fileId => {
        const stored = await canvasRepository.getImage(fileId);
        if (!active || !stored?.data) return;
        const url = URL.createObjectURL(new Blob([stored.data], { type: stored.mimeType || 'image/png' }));
        createdUrlsRef.current[fileId] = url;
      }),
    ).then(() => {
      if (active) setResolvedImageUrls({ ...createdUrlsRef.current });
    });

    return () => {
      active = false;
    };
  }, [deck]);

  // ResizeObserver for crisp stage scaling without layout thrash
  useEffect(() => {
    const el = stageContainerRef.current;
    if (!el || !deck) return;
    const updateScale = () => {
      const rect = el.getBoundingClientRect();
      const availW = Math.max(200, rect.width - 48);
      const availH = Math.max(160, rect.height - 48);
      const scale = Math.min(availW / deck.slideWidth, availH / deck.slideHeight, 1.35);
      setFitScale(Math.max(0.2, Math.round(scale * 1000) / 1000));
    };
    updateScale();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(updateScale);
    observer.observe(el);
    return () => observer.disconnect();
  }, [deck?.slideWidth, deck?.slideHeight, showNotes]);

  const activeSlide = deck ? (deck.slides[activeSlideIndex] ?? deck.slides[0]) : null;
  const selectedElement = activeSlide?.elements.find(el => el.id === selectedElementId) ?? null;

  const commitDeckChange = useCallback(
    (updater: (prev: PptxDeckData) => PptxDeckData, recordHistory = true) => {
      setDeck(prev => {
        if (!prev) return prev;
        const next = updater(prev);
        if (recordHistory) {
          setUndoStack(u => [...u.slice(-39), structuredClone(prev)]);
          setRedoStack([]);
        }
        scheduleSave(next);
        return next;
      });
    },
    [scheduleSave],
  );

  const handleUndo = useCallback(() => {
    setUndoStack(prevUndo => {
      if (prevUndo.length === 0 || !latestDeckRef.current) return prevUndo;
      const previous = prevUndo[prevUndo.length - 1];
      const current = structuredClone(latestDeckRef.current);
      setRedoStack(r => [...r, current]);
      setDeck(previous);
      setActiveSlideIndex(idx => Math.min(idx, Math.max(0, previous.slides.length - 1)));
      scheduleSave(previous);
      return prevUndo.slice(0, -1);
    });
  }, [scheduleSave]);

  const handleRedo = useCallback(() => {
    setRedoStack(prevRedo => {
      if (prevRedo.length === 0 || !latestDeckRef.current) return prevRedo;
      const next = prevRedo[prevRedo.length - 1];
      const current = structuredClone(latestDeckRef.current);
      setUndoStack(u => [...u, current]);
      setDeck(next);
      setActiveSlideIndex(idx => Math.min(idx, Math.max(0, next.slides.length - 1)));
      scheduleSave(next);
      return prevRedo.slice(0, -1);
    });
  }, [scheduleSave]);

  const updateActiveSlide = useCallback(
    (updater: (slide: PptxSlide) => PptxSlide, recordHistory = true) => {
      commitDeckChange(prev => {
        const slides = prev.slides.map((s, idx) => (idx === activeSlideIndex ? updater(s) : s));
        return { ...prev, slides, updatedAt: Date.now() };
      }, recordHistory);
    },
    [activeSlideIndex, commitDeckChange],
  );

  const commitInlineTextEdit = useCallback(() => {
    if (!editingElementId) return;
    const targetId = editingElementId;
    const textVal = editingTextValue;
    setEditingElementId(null);
    updateActiveSlide(slide => ({
      ...slide,
      elements: slide.elements.map(el =>
        el.id === targetId && el.kind === 'text' ? applyPlainStringToTextElement(el, textVal) : el,
      ),
    }));
  }, [editingElementId, editingTextValue, updateActiveSlide]);

  // Global keyboard shortcuts (Undo/Redo, Delete element, Present navigation)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isPresentMode && deck) {
        if (e.key === 'Escape') {
          e.preventDefault();
          setIsPresentMode(false);
        } else if (e.key === 'ArrowRight' || e.key === ' ' || e.key === 'PageDown') {
          e.preventDefault();
          setActiveSlideIndex(i => Math.min(deck.slides.length - 1, i + 1));
        } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
          e.preventDefault();
          setActiveSlideIndex(i => Math.max(0, i - 1));
        }
        return;
      }

      const targetTag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
      const isTextInput = targetTag === 'input' || targetTag === 'textarea' || editingElementId !== null;
      if (isTextInput) return;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        handleRedo();
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && selectedElementId) {
        e.preventDefault();
        const delId = selectedElementId;
        setSelectedElementId(null);
        updateActiveSlide(slide => ({
          ...slide,
          elements: slide.elements.filter(el => el.id !== delId),
        }));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [deck, editingElementId, handleRedo, handleUndo, isPresentMode, selectedElementId, updateActiveSlide]);

  const handleAddSlide = (preset: PptxSlideLayoutPreset) => {
    setAddSlideMenuOpen(false);
    if (!deck) return;
    const insertAt = activeSlideIndex + 1;
    const created = createBlankSlide(preset, insertAt);
    commitDeckChange(prev => {
      const nextSlides = [...prev.slides];
      nextSlides.splice(insertAt, 0, created);
      return {
        ...prev,
        slides: nextSlides.map((s, i) => ({ ...s, order: i })),
        updatedAt: Date.now(),
      };
    });
    setActiveSlideIndex(insertAt);
    setSelectedElementId(null);
    setEditingElementId(null);
  };

  const handleDuplicateSlide = (idx: number) => {
    if (!deck) return;
    const source = deck.slides[idx];
    if (!source) return;
    const clone: PptxSlide = {
      ...structuredClone(source),
      id: nextLocalId('slide'),
      elements: source.elements.map(el => ({ ...structuredClone(el), id: nextLocalId(el.kind) })),
      inkStrokes: source.inkStrokes.map(st => ({ ...structuredClone(st), id: nextLocalId('ink') })),
    };
    commitDeckChange(prev => {
      const nextSlides = [...prev.slides];
      nextSlides.splice(idx + 1, 0, clone);
      return { ...prev, slides: nextSlides.map((s, i) => ({ ...s, order: i })), updatedAt: Date.now() };
    });
    setActiveSlideIndex(idx + 1);
  };

  const handleDeleteSlide = (idx: number) => {
    if (!deck || deck.slides.length <= 1) return;
    commitDeckChange(prev => {
      const nextSlides = prev.slides.filter((_, i) => i !== idx).map((s, i) => ({ ...s, order: i }));
      return { ...prev, slides: nextSlides, updatedAt: Date.now() };
    });
    setActiveSlideIndex(cur => Math.max(0, Math.min(cur, deck.slides.length - 2)));
    setSelectedElementId(null);
  };

  const handleMoveSlide = (fromIdx: number, toIdx: number) => {
    if (!deck || fromIdx === toIdx || toIdx < 0 || toIdx >= deck.slides.length) return;
    commitDeckChange(prev => {
      const nextSlides = [...prev.slides];
      const [moved] = nextSlides.splice(fromIdx, 1);
      nextSlides.splice(toIdx, 0, moved);
      return { ...prev, slides: nextSlides.map((s, i) => ({ ...s, order: i })), updatedAt: Date.now() };
    });
    setActiveSlideIndex(toIdx);
  };

  const handleAddTextBox = () => {
    if (!activeSlide) return;
    setTool('select');
    const newEl: PptxTextElement = {
      id: nextLocalId('txt'),
      kind: 'text',
      x: 120,
      y: 120,
      width: 360,
      height: 110,
      paragraphs: [{ align: 'left', runs: [{ text: 'Double-click to edit text', fontSize: 18, color: '#111827' }] }],
    };
    updateActiveSlide(slide => ({ ...slide, elements: [...slide.elements, newEl] }));
    setSelectedElementId(newEl.id);
  };

  const handleAddShape = (shapeType: PptxShapeKind) => {
    setShapeMenuOpen(false);
    setTool('select');
    const isLinear = shapeType === 'line' || shapeType === 'arrow';
    const newShape: PptxShapeElement = {
      id: nextLocalId('shp'),
      kind: 'shape',
      shapeType,
      x: 240,
      y: isLinear ? 250 : 170,
      width: 220,
      height: isLinear ? 32 : 140,
      fillColor: isLinear ? null : '#DBEAFE',
      strokeColor: '#2563EB',
      strokeWidth: 2,
    };
    updateActiveSlide(slide => ({ ...slide, elements: [...slide.elements, newShape] }));
    setSelectedElementId(newShape.id);
  };

  const handleImageFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !deck) return;
    try {
      const buf = await file.arrayBuffer();
      const stored = await canvasRepository.storeImage(
        userId,
        deck.id,
        file.name,
        file.type || 'image/png',
        buf,
        deck.workspaceId,
      );
      const url = URL.createObjectURL(new Blob([buf], { type: file.type || 'image/png' }));
      createdUrlsRef.current[stored.id] = url;
      setResolvedImageUrls({ ...createdUrlsRef.current });

      const newImg: PptxImageElement = {
        id: nextLocalId('img'),
        kind: 'image',
        x: 180,
        y: 110,
        width: 360,
        height: 240,
        fileId: stored.id,
        mimeType: file.type || 'image/png',
        alt: file.name,
      };
      setTool('select');
      updateActiveSlide(slide => ({ ...slide, elements: [...slide.elements, newImg] }));
      setSelectedElementId(newImg.id);
    } catch (err) {
      console.warn('[PptxSlideWorkspace] Image insert failed:', err);
      showToast('Could not insert image.', 'error');
    }
  };

  const handleExportPptx = async () => {
    if (!deck || isExporting) return;
    setIsExporting(true);
    try {
      commitInlineTextEdit();
      const snapshot = latestDeckRef.current ?? deck;
      await flushSave(snapshot);
      const bytes = await exportPptxDeck(snapshot, {
        includeInkOverlay: true,
        resolveImage: async (fileId: string) => {
          const img = await canvasRepository.getImage(fileId);
          if (!img?.data) return null;
          return {
            bytes: new Uint8Array(img.data),
            mimeType: img.mimeType || 'image/png',
            fileName: img.fileName || `${fileId}.png`,
          };
        },
      });
      const safeName = snapshot.title.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim() || 'Presentation';
      const blob = new Blob([bytes.slice()], {
        type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = safeName.toLowerCase().endsWith('.pptx') ? safeName : `${safeName}.pptx`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      showToast(`Exported "${a.download}".`, 'success');
    } catch (err) {
      console.warn('[PptxSlideWorkspace] Export failed:', err);
      showToast(err instanceof Error ? err.message : 'Could not export .pptx.', 'error');
    } finally {
      setIsExporting(false);
    }
  };

  const toSlidePoint = useCallback(
    (clientX: number, clientY: number, stageEl: HTMLElement) => {
      const rect = stageEl.getBoundingClientRect();
      return {
        x: Math.round(((clientX - rect.left) / fitScale) * 10) / 10,
        y: Math.round(((clientY - rect.top) / fitScale) * 10) / 10,
      };
    },
    [fitScale],
  );

  const eraseAtPoint = useCallback(
    (pt: { x: number; y: number }) => {
      if (!activeSlide) return;
      const hitRadius = 16;
      const hitIds = new Set<string>();
      for (const st of activeSlide.inkStrokes) {
        if (st.points.some(p => Math.hypot(p.x - pt.x, p.y - pt.y) <= hitRadius)) {
          hitIds.add(st.id);
        }
      }
      if (hitIds.size > 0) {
        updateActiveSlide(slide => ({
          ...slide,
          inkStrokes: slide.inkStrokes.filter(st => !hitIds.has(st.id)),
        }));
      }
    },
    [activeSlide, updateActiveSlide],
  );

  const handleStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!activeSlide) return;
    if (tool === 'select') {
      if (e.target === e.currentTarget) {
        commitInlineTextEdit();
        setSelectedElementId(null);
      }
      return;
    }

    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const pt = toSlidePoint(e.clientX, e.clientY, e.currentTarget);

    if (tool === 'eraser') {
      isDrawingRef.current = true;
      eraseAtPoint(pt);
      return;
    }

    isDrawingRef.current = true;
    const stroke: PptxInkStroke = {
      id: nextLocalId('ink'),
      tool: tool === 'highlighter' ? 'highlighter' : 'pen',
      color: inkColor,
      thickness: tool === 'highlighter' ? 18 : 3,
      opacity: tool === 'highlighter' ? 0.36 : 1,
      points: [pt],
    };
    draftStrokeRef.current = stroke;
    setDraftStroke(stroke);
  };

  const handleStagePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragActionRef.current && deck && activeSlide) {
      const action = dragActionRef.current;
      const dx = (e.clientX - action.startX) / fitScale;
      const dy = (e.clientY - action.startY) / fitScale;

      setDeck(prev => {
        if (!prev) return prev;
        return {
          ...prev,
          slides: prev.slides.map((s, idx) => {
            if (idx !== activeSlideIndex) return s;
            return {
              ...s,
              elements: s.elements.map(el => {
                if (el.id !== action.elementId) return el;
                if (action.mode === 'move') {
                  return { ...el, x: Math.round(action.origX + dx), y: Math.round(action.origY + dy) };
                }
                let nx = action.origX;
                let ny = action.origY;
                let nw = action.origW;
                let nh = action.origH;
                if (action.handle.includes('e')) nw = Math.max(24, Math.round(action.origW + dx));
                if (action.handle.includes('s')) nh = Math.max(20, Math.round(action.origH + dy));
                if (action.handle.includes('w')) {
                  const clampedDx = Math.min(dx, action.origW - 24);
                  nx = Math.round(action.origX + clampedDx);
                  nw = Math.round(action.origW - clampedDx);
                }
                if (action.handle.includes('n')) {
                  const clampedDy = Math.min(dy, action.origH - 20);
                  ny = Math.round(action.origY + clampedDy);
                  nh = Math.round(action.origH - clampedDy);
                }
                return { ...el, x: nx, y: ny, width: nw, height: nh };
              }),
            };
          }),
        };
      });
      return;
    }

    if (!isDrawingRef.current) return;
    const pt = toSlidePoint(e.clientX, e.clientY, e.currentTarget);
    if (tool === 'eraser') {
      eraseAtPoint(pt);
      return;
    }
    const cur = draftStrokeRef.current;
    if (!cur) return;
    const last = cur.points[cur.points.length - 1];
    if (last && Math.hypot(pt.x - last.x, pt.y - last.y) < 1.5) return;
    const updated: PptxInkStroke = { ...cur, points: [...cur.points, pt] };
    draftStrokeRef.current = updated;
    setDraftStroke(updated);
  };

  const handleStagePointerUp = () => {
    if (dragActionRef.current) {
      dragActionRef.current = null;
      if (latestDeckRef.current) scheduleSave(latestDeckRef.current);
    }
    if (!isDrawingRef.current) return;
    isDrawingRef.current = false;
    const finished = draftStrokeRef.current;
    draftStrokeRef.current = null;
    setDraftStroke(null);
    if (finished && finished.points.length > 0) {
      updateActiveSlide(slide => ({
        ...slide,
        inkStrokes: [...slide.inkStrokes, finished],
      }));
    }
  };

  const updateSelectedTextStyle = (patch: {
    bold?: boolean;
    italic?: boolean;
    color?: string;
    fontSizeDelta?: number;
    align?: 'left' | 'center' | 'right';
    toggleBullet?: boolean;
  }) => {
    if (!selectedElement || selectedElement.kind !== 'text') return;
    updateActiveSlide(slide => ({
      ...slide,
      elements: slide.elements.map(el => {
        if (el.id !== selectedElement.id || el.kind !== 'text') return el;
        return {
          ...el,
          paragraphs: el.paragraphs.map(p => ({
            ...p,
            align: patch.align ?? p.align,
            bullet: patch.toggleBullet ? !p.bullet : p.bullet,
            runs: p.runs.map(r => ({
              ...r,
              bold: patch.bold !== undefined ? patch.bold : r.bold,
              italic: patch.italic !== undefined ? patch.italic : r.italic,
              color: patch.color ?? r.color,
              fontSize: patch.fontSizeDelta
                ? Math.max(10, Math.min(72, (r.fontSize ?? 18) + patch.fontSizeDelta))
                : r.fontSize,
            })),
          })),
        };
      }),
    }));
  };

  const presentScale = useMemo(() => {
    if (!deck || typeof window === 'undefined') return 1;
    return Math.min((window.innerWidth - 48) / deck.slideWidth, (window.innerHeight - 48) / deck.slideHeight);
  }, [deck, isPresentMode]);

  if (loading) {
    return (
      <div className="flex h-full w-full items-center justify-center bg-panvas-bg-primary text-sm text-panvas-text-secondary">
        Loading presentation…
      </div>
    );
  }

  if (!deck || !activeSlide) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-panvas-bg-primary p-6 text-center">
        <p className="text-base font-semibold text-panvas-text-primary">Presentation not found</p>
        <p className="text-sm text-panvas-text-secondary">This slide deck may have been deleted or moved.</p>
        <button
          type="button"
          onClick={() => navigate('/app/library')}
          className="panvas-action-button panvas-action-button--primary focus-ring active:scale-[0.98] transition-transform duration-150 ease-out"
        >
          <ArrowLeft size={15} /> Back to Library
        </button>
      </div>
    );
  }

  const firstRun = selectedElement?.kind === 'text' ? selectedElement.paragraphs[0]?.runs[0] : undefined;

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-panvas-bg-primary text-panvas-text-primary">
      <input
        ref={imageInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        onChange={e => void handleImageFileSelected(e)}
        className="hidden"
      />

      {/* Top Studio Bar */}
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-panvas-border-subtle bg-panvas-bg-elevated px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            onClick={() => {
              void flushSave();
              navigate('/app/library');
            }}
            className="panvas-icon-control h-8 w-8 focus-ring active:scale-[0.98] transition-transform duration-150 ease-out"
            title="Back to Library"
            aria-label="Back to Library"
          >
            <ArrowLeft size={16} strokeWidth={1.75} />
          </button>
          <input
            type="text"
            value={titleInput}
            onChange={e => setTitleInput(e.target.value)}
            onBlur={() => {
              const trimmed = titleInput.trim() || 'Untitled Presentation';
              setTitleInput(trimmed);
              if (trimmed !== deck.title) {
                commitDeckChange(prev => ({ ...prev, title: trimmed, updatedAt: Date.now() }));
              }
            }}
            onKeyDown={e => {
              if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
            }}
            aria-label="Presentation title"
            className="min-w-[140px] max-w-[260px] truncate rounded-lg border border-transparent bg-transparent px-2 py-1 text-sm font-semibold text-panvas-text-primary hover:border-panvas-border-subtle focus:border-panvas-accent-blue focus:bg-panvas-bg-primary focus:outline-none"
          />
        </div>

        {/* Insert & Drawing Tools */}
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={handleAddTextBox}
            className="inline-flex items-center gap-1.5 rounded-lg border border-panvas-border-subtle bg-panvas-bg-secondary px-2.5 py-1.5 text-xs font-medium text-panvas-text-primary hover:bg-panvas-bg-hover focus-ring active:scale-[0.98] transition-transform duration-150 ease-out"
          >
            <Type size={14} strokeWidth={1.75} />
            <span>Text Box</span>
          </button>

          <div className="relative">
            <button
              type="button"
              onClick={() => setShapeMenuOpen(o => !o)}
              aria-expanded={shapeMenuOpen}
              className="inline-flex items-center gap-1.5 rounded-lg border border-panvas-border-subtle bg-panvas-bg-secondary px-2.5 py-1.5 text-xs font-medium text-panvas-text-primary hover:bg-panvas-bg-hover focus-ring active:scale-[0.98] transition-transform duration-150 ease-out"
            >
              <Shapes size={14} strokeWidth={1.75} />
              <span>Shape</span>
              <ChevronDown size={12} strokeWidth={1.75} />
            </button>
            {shapeMenuOpen && (
              <div
                role="menu"
                className="panvas-floating-surface absolute left-0 top-full z-30 mt-1.5 w-44 max-w-[calc(100vw-1.5rem)] rounded-xl border border-panvas-border-subtle p-1 shadow-xl transition-transform duration-150 ease-out"
              >
                {SHAPE_OPTIONS.map(opt => (
                  <button
                    key={opt.kind}
                    type="button"
                    role="menuitem"
                    onClick={() => handleAddShape(opt.kind)}
                    className="panvas-menu-item w-full text-xs"
                  >
                    <Square size={13} strokeWidth={1.75} />
                    <span>{opt.label}</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() => imageInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-panvas-border-subtle bg-panvas-bg-secondary px-2.5 py-1.5 text-xs font-medium text-panvas-text-primary hover:bg-panvas-bg-hover focus-ring active:scale-[0.98] transition-transform duration-150 ease-out"
          >
            <ImagePlus size={14} strokeWidth={1.75} />
            <span>Image</span>
          </button>

          <div className="mx-1 h-5 w-px bg-panvas-border-subtle" aria-hidden="true" />

          {/* Ink & Select Tools */}
          {(
            [
              ['select', 'Select', MousePointer2],
              ['pen', 'Pen', PenLine],
              ['highlighter', 'Highlighter', Highlighter],
              ['eraser', 'Eraser', Eraser],
            ] as const
          ).map(([id, label, Icon]) => (
            <button
              key={id}
              type="button"
              onClick={() => {
                if (id !== 'select') commitInlineTextEdit();
                setTool(id);
              }}
              aria-label={label}
              aria-pressed={tool === id}
              title={label}
              className={`panvas-icon-control h-8 w-8 focus-ring active:scale-[0.98] transition-transform duration-150 ease-out ${
                tool === id ? 'bg-panvas-accent-blue/15 text-panvas-accent-blue ring-1 ring-panvas-accent-blue/40' : ''
              }`}
            >
              <Icon size={15} strokeWidth={1.75} />
            </button>
          ))}

          <div className="flex items-center gap-1 px-1" role="group" aria-label="Ink color">
            {INK_SWATCHES.map(swatch => (
              <button
                key={swatch}
                type="button"
                onClick={() => setInkColor(swatch)}
                aria-label={`Ink color ${swatch}`}
                aria-pressed={inkColor === swatch}
                style={{ backgroundColor: swatch }}
                className={`h-4 w-4 rounded-full border transition-transform duration-150 ease-out active:scale-95 ${
                  inkColor === swatch ? 'scale-110 border-panvas-text-primary ring-2 ring-panvas-accent-blue/50' : 'border-panvas-border-default'
                }`}
              />
            ))}
          </div>

          <button
            type="button"
            onClick={handleUndo}
            disabled={undoStack.length === 0}
            aria-label="Undo"
            title="Undo (Ctrl+Z)"
            className="panvas-icon-control h-8 w-8 focus-ring disabled:opacity-40 active:scale-[0.98] transition-transform duration-150 ease-out"
          >
            <Undo2 size={15} strokeWidth={1.75} />
          </button>
          <button
            type="button"
            onClick={handleRedo}
            disabled={redoStack.length === 0}
            aria-label="Redo"
            title="Redo (Ctrl+Y)"
            className="panvas-icon-control h-8 w-8 focus-ring disabled:opacity-40 active:scale-[0.98] transition-transform duration-150 ease-out"
          >
            <Redo2 size={15} strokeWidth={1.75} />
          </button>
        </div>

        {/* Right Actions */}
        <div className="flex items-center gap-1.5">
          <div className="relative">
            <button
              type="button"
              onClick={() => setBgMenuOpen(o => !o)}
              aria-expanded={bgMenuOpen}
              className="inline-flex items-center gap-1.5 rounded-lg border border-panvas-border-subtle bg-panvas-bg-secondary px-2.5 py-1.5 text-xs font-medium text-panvas-text-primary hover:bg-panvas-bg-hover focus-ring active:scale-[0.98] transition-transform duration-150 ease-out"
            >
              <Palette size={14} strokeWidth={1.75} />
              <span className="hidden sm:inline">Slide Bg</span>
            </button>
            {bgMenuOpen && (
              <div className="panvas-floating-surface absolute right-0 top-full z-30 mt-1.5 flex max-w-[calc(100vw-1.5rem)] flex-wrap items-center gap-1.5 rounded-xl border border-panvas-border-subtle p-2 shadow-xl">
                {SLIDE_BG_SWATCHES.map(bg => (
                  <button
                    key={bg}
                    type="button"
                    onClick={() => {
                      setBgMenuOpen(false);
                      updateActiveSlide(s => ({ ...s, backgroundColor: bg }));
                    }}
                    aria-label={`Set slide background ${bg}`}
                    style={{ backgroundColor: bg }}
                    className={`h-5 w-5 rounded-full border ${
                      activeSlide.backgroundColor === bg ? 'border-panvas-accent-blue ring-2 ring-panvas-accent-blue/40' : 'border-panvas-border-default'
                    }`}
                  />
                ))}
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() => setShowNotes(v => !v)}
            aria-pressed={showNotes}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium focus-ring active:scale-[0.98] transition-transform duration-150 ease-out ${
              showNotes
                ? 'border-panvas-accent-blue/40 bg-panvas-accent-blue/10 text-panvas-accent-blue'
                : 'border-panvas-border-subtle bg-panvas-bg-secondary text-panvas-text-primary hover:bg-panvas-bg-hover'
            }`}
          >
            <StickyNote size={14} strokeWidth={1.75} />
            <span className="hidden md:inline">Notes</span>
          </button>

          <button
            type="button"
            onClick={() => void handleExportPptx()}
            disabled={isExporting}
            className="inline-flex items-center gap-1.5 rounded-lg border border-panvas-border-subtle bg-panvas-bg-secondary px-2.5 py-1.5 text-xs font-medium text-panvas-text-primary hover:bg-panvas-bg-hover focus-ring disabled:opacity-50 active:scale-[0.98] transition-transform duration-150 ease-out"
          >
            <Download size={14} strokeWidth={1.75} />
            <span>{isExporting ? 'Exporting…' : 'Export .pptx'}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              commitInlineTextEdit();
              setIsPresentMode(true);
            }}
            className="inline-flex items-center gap-1.5 rounded-lg bg-panvas-accent-blue px-3 py-1.5 text-xs font-semibold text-white hover:opacity-95 focus-ring active:scale-[0.98] transition-transform duration-150 ease-out"
          >
            <Play size={13} strokeWidth={1.75} />
            <span>Present</span>
          </button>
        </div>
      </header>

      {/* Main Split Body */}
      <div className="flex min-h-0 flex-1 flex-col md:flex-row overflow-hidden">
        {/* Left Filmstrip Rail */}
        <aside className="flex shrink-0 flex-col border-b border-panvas-border-subtle bg-panvas-bg-secondary max-h-40 md:max-h-none md:w-52 md:border-b-0 md:border-r">
          <div className="flex items-center justify-between border-b border-panvas-border-subtle px-3 py-1.5 md:py-2">
            <span className="text-xs font-semibold uppercase tracking-wider text-panvas-text-tertiary">
              Slides ({deck.slides.length})
            </span>
            <div className="relative">
              <button
                type="button"
                onClick={() => setAddSlideMenuOpen(o => !o)}
                aria-expanded={addSlideMenuOpen}
                className="inline-flex items-center gap-1 rounded-md bg-panvas-bg-elevated px-2 py-1 text-xs font-medium text-panvas-text-primary border border-panvas-border-subtle hover:bg-panvas-bg-hover focus-ring active:scale-[0.98] transition-transform duration-150 ease-out"
              >
                <Plus size={13} strokeWidth={1.75} />
                <span>Add</span>
              </button>
              {addSlideMenuOpen && (
                <div
                  role="menu"
                  className="panvas-floating-surface absolute right-0 md:left-0 md:right-auto top-full z-30 mt-1.5 w-44 max-w-[calc(100vw-1.5rem)] rounded-xl border border-panvas-border-subtle p-1 shadow-xl"
                >
                  {PRESET_OPTIONS.map(opt => (
                    <button
                      key={opt.preset}
                      type="button"
                      role="menuitem"
                      onClick={() => handleAddSlide(opt.preset)}
                      className="panvas-menu-item w-full text-xs"
                    >
                      <span>{opt.label}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>

          <div className="flex flex-1 flex-row gap-2 overflow-x-auto overflow-y-auto p-2 md:flex-col md:gap-0 md:space-y-2.5 md:overflow-x-hidden md:overflow-y-auto md:p-2.5">
            {deck.slides.map((slide, idx) => {
              const isActive = idx === activeSlideIndex;
              const thumbScale = 160 / deck.slideWidth;
              return (
                <div
                  key={slide.id}
                  draggable
                  onDragStart={() => setDragSlideIndex(idx)}
                  onDragOver={e => e.preventDefault()}
                  onDrop={() => {
                    if (dragSlideIndex !== null) handleMoveSlide(dragSlideIndex, idx);
                    setDragSlideIndex(null);
                  }}
                  onDragEnd={() => setDragSlideIndex(null)}
                  className={`group shrink-0 rounded-xl border p-1.5 transition-colors md:shrink ${
                    isActive
                      ? 'border-panvas-accent-blue bg-panvas-accent-blue/10'
                      : 'border-panvas-border-subtle bg-panvas-bg-elevated hover:border-panvas-border-default'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      commitInlineTextEdit();
                      setActiveSlideIndex(idx);
                      setSelectedElementId(null);
                    }}
                    className="block w-full text-left focus-ring rounded-lg"
                  >
                    <div className="mb-1 flex items-center justify-between px-0.5 text-[11px] font-medium text-panvas-text-secondary">
                      <span className="font-mono tabular-nums">{String(idx + 1).padStart(2, '0')}</span>
                      {slide.speakerNotes.trim() && <StickyNote size={11} className="text-panvas-text-tertiary" />}
                    </div>
                    <div
                      className="relative overflow-hidden rounded border border-panvas-border-subtle shadow-sm"
                      style={{
                        width: 160,
                        height: Math.round(deck.slideHeight * thumbScale),
                        backgroundColor: slide.backgroundColor || '#FFFFFF',
                      }}
                    >
                      <div
                        className="pointer-events-none origin-top-left"
                        style={{
                          width: deck.slideWidth,
                          height: deck.slideHeight,
                          transform: `scale(${thumbScale})`,
                        }}
                      >
                        <SlideCanvasContent
                          slide={slide}
                          width={deck.slideWidth}
                          height={deck.slideHeight}
                          resolvedUrls={resolvedImageUrls}
                        />
                        <SlideInkOverlaySvg slide={slide} width={deck.slideWidth} height={deck.slideHeight} />
                      </div>
                    </div>
                  </button>

                  <div className="mt-1 flex items-center justify-end gap-0.5 opacity-80 group-hover:opacity-100">
                    <button
                      type="button"
                      onClick={() => handleMoveSlide(idx, idx - 1)}
                      disabled={idx === 0}
                      aria-label={`Move slide ${idx + 1} up`}
                      title="Move up"
                      className="rounded p-1 text-panvas-text-tertiary hover:bg-panvas-bg-hover hover:text-panvas-text-primary disabled:opacity-30"
                    >
                      <ArrowUp size={12} strokeWidth={1.75} />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleMoveSlide(idx, idx + 1)}
                      disabled={idx === deck.slides.length - 1}
                      aria-label={`Move slide ${idx + 1} down`}
                      title="Move down"
                      className="rounded p-1 text-panvas-text-tertiary hover:bg-panvas-bg-hover hover:text-panvas-text-primary disabled:opacity-30"
                    >
                      <ArrowDown size={12} strokeWidth={1.75} />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDuplicateSlide(idx)}
                      aria-label={`Duplicate slide ${idx + 1}`}
                      title="Duplicate slide"
                      className="rounded p-1 text-panvas-text-tertiary hover:bg-panvas-bg-hover hover:text-panvas-text-primary"
                    >
                      <Copy size={12} strokeWidth={1.75} />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteSlide(idx)}
                      disabled={deck.slides.length <= 1}
                      aria-label={`Delete slide ${idx + 1}`}
                      title="Delete slide"
                      className="rounded p-1 text-panvas-text-tertiary hover:bg-panvas-accent-rose/10 hover:text-panvas-accent-rose disabled:opacity-30"
                    >
                      <Trash2 size={12} strokeWidth={1.75} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </aside>

        {/* Center Stage + Notes */}
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          {/* Contextual Text Formatting Bar */}
          {selectedElement && (
            <div className="flex flex-wrap items-center gap-1.5 border-b border-panvas-border-subtle bg-panvas-bg-elevated px-3 py-1.5 text-xs">
              {selectedElement.kind === 'text' && (
                <>
                  <button
                    type="button"
                    onClick={() => updateSelectedTextStyle({ bold: !firstRun?.bold })}
                    aria-pressed={Boolean(firstRun?.bold)}
                    title="Bold"
                    className={`rounded p-1.5 focus-ring ${firstRun?.bold ? 'bg-panvas-accent-blue/15 text-panvas-accent-blue' : 'hover:bg-panvas-bg-hover'}`}
                  >
                    <Bold size={13} strokeWidth={1.75} />
                  </button>
                  <button
                    type="button"
                    onClick={() => updateSelectedTextStyle({ italic: !firstRun?.italic })}
                    aria-pressed={Boolean(firstRun?.italic)}
                    title="Italic"
                    className={`rounded p-1.5 focus-ring ${firstRun?.italic ? 'bg-panvas-accent-blue/15 text-panvas-accent-blue' : 'hover:bg-panvas-bg-hover'}`}
                  >
                    <Italic size={13} strokeWidth={1.75} />
                  </button>
                  <button
                    type="button"
                    onClick={() => updateSelectedTextStyle({ fontSizeDelta: -2 })}
                    title="Decrease font size"
                    className="rounded p-1.5 hover:bg-panvas-bg-hover focus-ring"
                  >
                    <Minus size={13} strokeWidth={1.75} />
                  </button>
                  <span className="font-mono text-[11px] tabular-nums text-panvas-text-secondary">
                    {Math.round(firstRun?.fontSize ?? 18)}pt
                  </span>
                  <button
                    type="button"
                    onClick={() => updateSelectedTextStyle({ fontSizeDelta: 2 })}
                    title="Increase font size"
                    className="rounded p-1.5 hover:bg-panvas-bg-hover focus-ring"
                  >
                    <Plus size={13} strokeWidth={1.75} />
                  </button>
                  <div className="mx-1 h-4 w-px bg-panvas-border-subtle" />
                  <button
                    type="button"
                    onClick={() => updateSelectedTextStyle({ align: 'left' })}
                    title="Align left"
                    className="rounded p-1.5 hover:bg-panvas-bg-hover focus-ring"
                  >
                    <AlignLeft size={13} strokeWidth={1.75} />
                  </button>
                  <button
                    type="button"
                    onClick={() => updateSelectedTextStyle({ align: 'center' })}
                    title="Align center"
                    className="rounded p-1.5 hover:bg-panvas-bg-hover focus-ring"
                  >
                    <AlignCenter size={13} strokeWidth={1.75} />
                  </button>
                  <button
                    type="button"
                    onClick={() => updateSelectedTextStyle({ align: 'right' })}
                    title="Align right"
                    className="rounded p-1.5 hover:bg-panvas-bg-hover focus-ring"
                  >
                    <AlignRight size={13} strokeWidth={1.75} />
                  </button>
                  <button
                    type="button"
                    onClick={() => updateSelectedTextStyle({ toggleBullet: true })}
                    title="Toggle bullets"
                    className="rounded p-1.5 hover:bg-panvas-bg-hover focus-ring"
                  >
                    <List size={13} strokeWidth={1.75} />
                  </button>
                  <div className="mx-1 h-4 w-px bg-panvas-border-subtle" />
                  {INK_SWATCHES.map(swatch => (
                    <button
                      key={swatch}
                      type="button"
                      onClick={() => updateSelectedTextStyle({ color: swatch })}
                      aria-label={`Text color ${swatch}`}
                      style={{ backgroundColor: swatch }}
                      className="h-3.5 w-3.5 rounded-full border border-panvas-border-default"
                    />
                  ))}
                </>
              )}
              <button
                type="button"
                onClick={() => {
                  const delId = selectedElement.id;
                  setSelectedElementId(null);
                  setEditingElementId(null);
                  updateActiveSlide(s => ({ ...s, elements: s.elements.filter(el => el.id !== delId) }));
                }}
                className="ml-auto inline-flex items-center gap-1 rounded-md px-2 py-1 text-panvas-accent-rose hover:bg-panvas-accent-rose/10 focus-ring"
              >
                <Trash2 size={13} strokeWidth={1.75} />
                <span>Delete</span>
              </button>
            </div>
          )}

          {/* Responsive Stage */}
          <div
            ref={stageContainerRef}
            className="relative flex flex-1 items-center justify-center overflow-hidden bg-panvas-bg-secondary/60 p-6"
          >
            <div
              className="relative shadow-xl rounded-sm border border-panvas-border-default overflow-hidden"
              style={{
                width: Math.round(deck.slideWidth * fitScale),
                height: Math.round(deck.slideHeight * fitScale),
              }}
            >
              <div
                onPointerDown={handleStagePointerDown}
                onPointerMove={handleStagePointerMove}
                onPointerUp={handleStagePointerUp}
                onPointerCancel={handleStagePointerUp}
                className="relative origin-top-left"
                style={{
                  width: deck.slideWidth,
                  height: deck.slideHeight,
                  transform: `scale(${fitScale})`,
                  backgroundColor: activeSlide.backgroundColor || '#FFFFFF',
                  cursor: tool === 'select' ? 'default' : 'crosshair',
                  touchAction: tool === 'select' ? 'auto' : 'none',
                }}
              >
                <SlideCanvasContent
                  slide={activeSlide}
                  width={deck.slideWidth}
                  height={deck.slideHeight}
                  resolvedUrls={resolvedImageUrls}
                  editingElementId={editingElementId}
                />

                {/* Interactive selection + inline editing overlay */}
                {tool === 'select' &&
                  activeSlide.elements.map(el => {
                    const isSelected = el.id === selectedElementId;
                    const isEditing = el.id === editingElementId && el.kind === 'text';

                    return (
                      <div
                        key={`ctrl-${el.id}`}
                        onPointerDown={e => {
                          if (isEditing) return;
                          e.stopPropagation();
                          if (editingElementId && editingElementId !== el.id) commitInlineTextEdit();
                          setSelectedElementId(el.id);
                          dragActionRef.current = {
                            mode: 'move',
                            elementId: el.id,
                            startX: e.clientX,
                            startY: e.clientY,
                            origX: el.x,
                            origY: el.y,
                          };
                          e.currentTarget.setPointerCapture(e.pointerId);
                        }}
                        onDoubleClick={e => {
                          e.stopPropagation();
                          if (el.kind === 'text') {
                            setSelectedElementId(el.id);
                            setEditingElementId(el.id);
                            setEditingTextValue(textElementToPlainString(el));
                          }
                        }}
                        style={{
                          position: 'absolute',
                          left: el.x,
                          top: el.y,
                          width: el.width,
                          height: el.height,
                        }}
                        className={`cursor-move ${
                          isSelected ? 'ring-2 ring-panvas-accent-blue' : 'hover:ring-1 hover:ring-panvas-accent-blue/50'
                        }`}
                      >
                        {isEditing && el.kind === 'text' && (
                          <textarea
                            autoFocus
                            value={editingTextValue}
                            onChange={e => setEditingTextValue(e.target.value)}
                            onBlur={commitInlineTextEdit}
                            onKeyDown={e => {
                              if (e.key === 'Escape') {
                                e.preventDefault();
                                commitInlineTextEdit();
                              }
                            }}
                            style={{
                              fontSize: `${el.paragraphs[0]?.runs[0]?.fontSize ?? 18}px`,
                              color: el.paragraphs[0]?.runs[0]?.color ?? '#111827',
                              textAlign: el.paragraphs[0]?.align ?? 'left',
                            }}
                            className="h-full w-full resize-none border-none bg-transparent p-1.5 leading-snug focus:outline-none"
                          />
                        )}
                        {isSelected &&
                          !isEditing &&
                          (
                            [
                              ['nw', '-left-1.5 -top-1.5 cursor-nwse-resize'],
                              ['n', 'left-1/2 -top-1.5 -translate-x-1/2 cursor-ns-resize'],
                              ['ne', '-right-1.5 -top-1.5 cursor-nesw-resize'],
                              ['e', '-right-1.5 top-1/2 -translate-y-1/2 cursor-ew-resize'],
                              ['se', '-right-1.5 -bottom-1.5 cursor-nwse-resize'],
                              ['s', 'left-1/2 -bottom-1.5 -translate-x-1/2 cursor-ns-resize'],
                              ['sw', '-left-1.5 -bottom-1.5 cursor-nesw-resize'],
                              ['w', '-left-1.5 top-1/2 -translate-y-1/2 cursor-ew-resize'],
                            ] as Array<[ResizeHandle, string]>
                          ).map(([handle, posCls]) => (
                            <span
                              key={handle}
                              onPointerDown={e => {
                                e.stopPropagation();
                                dragActionRef.current = {
                                  mode: 'resize',
                                  elementId: el.id,
                                  handle,
                                  startX: e.clientX,
                                  startY: e.clientY,
                                  origX: el.x,
                                  origY: el.y,
                                  origW: el.width,
                                  origH: el.height,
                                };
                                e.currentTarget.setPointerCapture(e.pointerId);
                              }}
                              className={`absolute h-3 w-3 rounded-full border border-panvas-accent-blue bg-white shadow ${posCls}`}
                            />
                          ))}
                      </div>
                    );
                  })}

                <SlideInkOverlaySvg
                  slide={activeSlide}
                  width={deck.slideWidth}
                  height={deck.slideHeight}
                  draftStroke={draftStroke}
                />
              </div>
            </div>
          </div>

          {/* Collapsible Speaker Notes Drawer */}
          {showNotes && (
            <section
              aria-label="Speaker Notes"
              className="flex h-28 shrink-0 flex-col border-t border-panvas-border-subtle bg-panvas-bg-elevated px-4 py-2"
            >
              <div className="mb-1 flex items-center justify-between">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-panvas-text-tertiary">
                  Speaker Notes — Slide {activeSlideIndex + 1}
                </span>
                <button
                  type="button"
                  onClick={() => setShowNotes(false)}
                  aria-label="Hide speaker notes"
                  className="rounded p-0.5 text-panvas-text-tertiary hover:bg-panvas-bg-hover hover:text-panvas-text-primary"
                >
                  <X size={13} strokeWidth={1.75} />
                </button>
              </div>
              <textarea
                value={activeSlide.speakerNotes}
                onChange={e => {
                  const val = e.target.value;
                  updateActiveSlide(s => ({ ...s, speakerNotes: val }), false);
                }}
                placeholder="Add speaker notes for this slide…"
                className="flex-1 resize-none rounded-lg border border-panvas-border-subtle bg-panvas-bg-primary px-2.5 py-1.5 text-xs text-panvas-text-primary placeholder:text-panvas-text-tertiary focus:border-panvas-accent-blue focus:outline-none"
              />
            </section>
          )}
        </div>
      </div>

      {/* Fullscreen Present Mode Overlay */}
      {isPresentMode && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Presentation mode"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black"
        >
          <div
            className="relative overflow-hidden shadow-2xl"
            style={{
              width: Math.round(deck.slideWidth * presentScale),
              height: Math.round(deck.slideHeight * presentScale),
            }}
          >
            <div
              className="relative origin-top-left"
              style={{
                width: deck.slideWidth,
                height: deck.slideHeight,
                transform: `scale(${presentScale})`,
                backgroundColor: activeSlide.backgroundColor || '#FFFFFF',
              }}
            >
              <SlideCanvasContent
                slide={activeSlide}
                width={deck.slideWidth}
                height={deck.slideHeight}
                resolvedUrls={resolvedImageUrls}
              />
              <SlideInkOverlaySvg slide={activeSlide} width={deck.slideWidth} height={deck.slideHeight} />
            </div>
          </div>

          <div className="fixed bottom-5 left-1/2 -translate-x-1/2 flex items-center gap-2 rounded-full border border-panvas-border-subtle bg-panvas-bg-elevated/90 px-3 py-1.5 text-xs text-panvas-text-primary shadow-xl backdrop-blur">
            <button
              type="button"
              onClick={() => setActiveSlideIndex(i => Math.max(0, i - 1))}
              disabled={activeSlideIndex === 0}
              aria-label="Previous slide"
              className="rounded-full p-1 hover:bg-panvas-bg-hover disabled:opacity-40"
            >
              <ArrowLeft size={14} />
            </button>
            <span className="font-mono tabular-nums px-1.5">
              {activeSlideIndex + 1} / {deck.slides.length}
            </span>
            <button
              type="button"
              onClick={() => setActiveSlideIndex(i => Math.min(deck.slides.length - 1, i + 1))}
              disabled={activeSlideIndex === deck.slides.length - 1}
              aria-label="Next slide"
              className="rounded-full p-1 hover:bg-panvas-bg-hover disabled:opacity-40"
            >
              <ArrowRight size={14} />
            </button>
            <div className="mx-1 h-4 w-px bg-panvas-border-subtle" />
            <button
              type="button"
              onClick={() => setIsPresentMode(false)}
              aria-label="Exit presentation"
              className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 hover:bg-panvas-bg-hover"
            >
              <X size={13} />
              <span>Exit</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export default PptxSlideWorkspace;
