import { FloatingLineControls } from './FloatingLineControls';
import { StickyGallery } from './StickyGallery';
import { LINE_STYLES, buildLineStyleGeometry, type LineStyle } from './engine/lineStyleGeometry';
import type { InkFamily } from './engine/drawingTypes';
import { INK_FAMILIES, buildInkFamilyGeometry, inkPolygonsPath } from './engine/inkFamilyGeometry';
import React, { useState, useRef, useEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { useShallow } from 'zustand/react/shallow';
import {
  Bold, Italic, Underline, Heading1, Heading2, Heading3,
  List, ListChecks, Quote, Code2, Plus, ArrowUpDown,
  Highlighter, Eraser, MousePointer2, Square, Circle, ArrowRight, Minus, Slash, Type, Hand,
  Undo2, Redo2, X, MoreHorizontal, ChevronLeft, ChevronRight, ChevronUp, Maximize2, Minimize2, PanelLeft, PanelRight,
  Strikethrough, AlignLeft, AlignCenter, AlignRight, AlignJustify, ListOrdered, Palette, PaintBucket, Image as ImageIcon, Ruler, StickyNote, Languages,
  CircleDot, Crosshair, LassoSelect, ScanLine, Shapes, Spline, Check, Link2,
  Triangle, Diamond, Star, Pentagon, Hexagon, ArrowLeftRight, Sigma, Wand2, Eye, EyeOff, Layers
} from 'lucide-react';
import {
  RECALL_TAPE_SWATCHES,
  isRecallTapeRevealed,
  isRecallTapeShape,
  setAllRecallTapeRevealed,
  setRecallTapeRevealed,
} from './engine/recallTape';
import { WritingToolIcon } from './WritingToolIcons';
import { FloatingImageControls } from './FloatingImageControls';
import { FloatingInkSelectionToolbar } from './FloatingInkSelectionToolbar';
import { UNIFIED_PEN_QUICK_THICKNESS_PRESETS } from './strokeSizePresets';
import { DocumentationControls, DocumentationTabs, type DocumentationSection } from './DocumentationControls';
import { runDocumentLayoutHistory } from './documentLayoutTransition';
import { requestDocumentationLink } from './notebookLinkEditing';
import { TextFontPicker } from './TextFontPicker';
import { TextColorPalette } from './TextColorPalette';
import { useTextHighlightMode } from './useTextHighlightMode';
import { NotebookWorkspaceControls } from './NotebookWorkspaceControls';
import {
  applyNotebookTextFont,
  applyNotebookTextSpacing,
  clampTextLineHeight,
  clampTextParagraphSpacing,
  DEFAULT_TEXT_LINE_HEIGHT,
  DEFAULT_TEXT_PARAGRAPH_SPACING,
  TEXT_LINE_HEIGHT_PRESETS,
} from './textTypography';
import type { Editor } from '@tiptap/react';
import type { NotebookEngine } from './engine/NotebookEngine';
import { isLinearShapeType, type DrawingToolId, type EraserMode, type ShapeType, type StrokePattern, type ToolState } from './engine/drawingTypes';
import { useUIStore } from '@/stores/uiStore';
import { useAuthStore } from '@/stores/authStore';
import { useLayoutStore } from '@/stores/layoutStore';
import { useWorkspaceStore } from '@/stores/workspaceStore';
import { notebookRepository } from '@/repositories/NotebookRepository';
import { NEURAL_STATUS_EVENT, type NeuralStatusDetail } from '@/services/recognition';
import { OverlayManager } from '@/components/ui/OverlayManager';
import { useIsMobileViewport } from '@/hooks/useIsMobileViewport';
import { hasProFeature, useProExtensionRegistry } from '@/lib/proExtensionRegistry';
import { useIsCompactTouchViewport } from '@/hooks/useIsCompactTouchViewport';
import { useViewportTier } from '@/hooks/useViewportTier';
import { useToolState } from './useEngineState';
import {
  captureFormattingSelection,
  mapFormattingSelection,
  formattingColorValue,
  formattingColorIsMixed,
  hasLowContrastFormatting,
  isUsableFormattingEditor,
  resolveFormattingEditor,
  runFormattingCommand,
  type FormattingCommand,
  type FormattingSelection,
} from './textFormatting';
import {
  resolveToolbarLayout,
  resolveFullscreenToolbarLayout,
  resolveMobileQuickTools,
  TOOLBAR_GROUP_ORDER,
  MOBILE_DOCK_GROUP_ORDER,
  recordRecentColor,
  shouldShowInlineWritingPresets,
  type ToolbarGroupId,
} from './toolbarLayout';
import {
  DEFAULT_HANDWRITING_TOOL_PREFERENCES,
  SUPPORTED_HANDWRITING_RECOGNITION_LANGUAGES,
  applyHandwritingInkPreferences,
  sanitizeHandwritingToolPreferences,
  type HandwritingToolPreferences,
} from '@/services/beautification/handwritingBeautification';

const DRAWING_TOOLS = ['pen', 'pencil', 'highlighter', 'marker'] as const;
type DrawingTool = typeof DRAWING_TOOLS[number];

const ACTIVE_TOOL_LABELS: Record<string, string> = {
  pen: 'Pen',
  pencil: 'Pencil',
  highlighter: 'Highlighter',
  marker: 'Marker',
  eraser: 'Eraser',
  text: 'Text',
  select: 'Select',
  hand: 'Hand',
  rectangle: 'Rectangle',
  'rounded-rectangle': 'Rounded Rectangle',
  ellipse: 'Ellipse',
  triangle: 'Triangle',
  diamond: 'Diamond',
  star: 'Star',
  pentagon: 'Pentagon',
  hexagon: 'Hexagon',
  arrow: 'Arrow',
  'double-arrow': 'Double Arrow',
  line: 'Line',
  laser: 'Laser Pointer',
  'handwriting-to-text': 'Handwriting to Text',
  tape: 'Recall Tape',
};

const DEFAULT_COLORS = [
  '#000000', '#333333', '#666666', '#999999',
  '#CC0000', '#FF4444', '#FF8800', '#FFCC00',
  '#00AA00', '#44CC44', '#0066CC', '#4488FF',
  '#6600CC', '#AA44FF', '#CC0066', '#FF4488',
];

interface ToolSettings {
  color: string;
  thickness: number;
  opacity: number;
  pressureSensitivity: boolean;
  stabilization: number;
  strokePattern: StrokePattern;
  inkFamily?: InkFamily;
}

const DEFAULT_TOOL_SETTINGS: Record<DrawingTool, ToolSettings> = {
  pen: { color: '#000000', thickness: 2.4, opacity: 100, pressureSensitivity: true, stabilization: 52, strokePattern: 'solid' },
  pencil: { color: '#333333', thickness: 1.5, opacity: 85, pressureSensitivity: true, stabilization: 30, strokePattern: 'solid' },
  highlighter: { color: '#FFCC00', thickness: 12, opacity: 40, pressureSensitivity: false, stabilization: 20, strokePattern: 'solid' },
  marker: { color: '#CC0000', thickness: 5, opacity: 90, pressureSensitivity: false, stabilization: 40, strokePattern: 'solid' },
};

// Small, per-tool palettes keep common writing changes one tap away without
// replacing the full settings popover. These values are intentionally scoped
// by tool so a pen choice never silently changes a pencil or highlighter.
const QUICK_COLOR_PRESETS: Record<DrawingTool, readonly string[]> = {
  pen: ['#000000', '#2563eb', '#dc2626', '#16a34a', '#7c3aed'],
  pencil: ['#333333', '#2563eb', '#7c3aed', '#b45309', '#64748b'],
  marker: ['#dc2626', '#f97316', '#2563eb', '#16a34a', '#7c3aed'],
  highlighter: ['#facc15', '#22c55e', '#f9a8d4', '#67e8f9', '#c4b5fd'],
};

const QUICK_THICKNESS_PRESETS: Record<DrawingTool, readonly number[]> = {
  pen: UNIFIED_PEN_QUICK_THICKNESS_PRESETS,
  pencil: [1, 1.5, 2.5],
  marker: [3, 5, 8],
  highlighter: [8, 12, 16],
};

const HANDWRITING_THICKNESS_PRESETS = QUICK_THICKNESS_PRESETS.pen;

const GLYPH_ICONS: Record<string, React.ComponentType<any>> = {
  text: Type, select: MousePointer2, hand: Hand, rectangle: Square, 'rounded-rectangle': Square,
  ellipse: Circle, triangle: Triangle, diamond: Diamond, star: Star, pentagon: Pentagon, hexagon: Hexagon,
  arrow: ArrowRight, 'double-arrow': ArrowLeftRight, line: Minus, laser: Crosshair, 'handwriting-to-text': Languages,
  tape: EyeOff,
};

function ToolGlyph({ tool, color, size = 18, active = false }: { tool: string; color?: string; size?: number; active?: boolean }) {
  const Icon = GLYPH_ICONS[tool];
  if (!Icon) return <WritingToolIcon tool={isConfigurableToolName(tool) || tool === 'eraser' ? tool : 'pen'} size={size} color={color} active={active} />;
  const style = color ? { color, filter: color.toLowerCase() === '#ffffff' ? 'drop-shadow(0 0 1px rgba(35, 31, 24, .8))' : undefined } : undefined;
  return <Icon size={size} style={style} strokeWidth={1.8} className="panvas-tool-glyph" />;
}

function getActiveToolColor(tool: string, settings: Record<DrawingTool, ToolSettings>): string | undefined {
  if (tool === 'laser') return '#ef4444';
  return isConfigurableToolName(tool) ? settings[tool].color : undefined;
}

function isConfigurableToolName(tool: string): tool is DrawingTool {
  return (DRAWING_TOOLS as readonly string[]).includes(tool);
}

interface EraserSettings {
  thickness: number;
  mode: Exclude<EraserMode, 'all'>;
}
const DEFAULT_ERASER_SETTINGS: EraserSettings = { thickness: 10, mode: 'pixel' };

export interface LaserSettings {
  duration: number;
  connectSeparateStrokes: boolean;
}
const DEFAULT_LASER_SETTINGS: LaserSettings = { duration: 3000, connectSeparateStrokes: true };

interface NotebookFloatingToolbarProps {
  editor: Editor | null;
  engine: NotebookEngine;
  saveKey?: string; // Optional custom key for persistence (e.g. PDF composite key)
  workspaceId?: string;
  onConvertHandwriting?: () => void;
  onConvertHandwritingToMath?: () => void;
  onTidyHandwriting?: () => void;
  embedded?: boolean;
  hideCollapseButton?: boolean;
  fullscreenToolOnly?: boolean;
  availableWidth?: number | null;
  pageUtilities?: React.ReactNode;
  overflowActions?: React.ReactNode;
  /** Keeps the mobile dock on screen while a host-owned surface (sheet,
      inspector) is open, so it never slides away underneath one. */
  holdDockVisible?: boolean;
  /** Document surface tuning (PDF adds a Text vs Lasso sub-option on Select). */
  surfaceKind?: 'notebook' | 'pdf';
  pdfSelectionMode?: 'text' | 'lasso';
  onPdfSelectionModeChange?: (mode: 'text' | 'lasso') => void;
}

export const NotebookFloatingToolbar: React.FC<NotebookFloatingToolbarProps> = ({ editor, engine, saveKey, workspaceId, onConvertHandwriting, onConvertHandwritingToMath, onTidyHandwriting, embedded = false, hideCollapseButton = false, fullscreenToolOnly = false, availableWidth, pageUtilities, overflowActions, holdDockVisible = false, surfaceKind = 'notebook', pdfSelectionMode = 'text', onPdfSelectionModeChange }) => {
  const isPhone = useIsMobileViewport();
  const compactTouchViewport = useIsCompactTouchViewport();
  const viewportTier = useViewportTier();
  // Derive the displayed tool from the same ToolManager snapshot used by input routing.
  const toolState = useToolState(engine);
  const activeTool =
    toolState.mode === 'erase' ? 'eraser' :
    toolState.mode === 'draw' ? toolState.drawingTool :
    toolState.mode === 'shape' ? toolState.shapeTool :
    toolState.mode;
  // The toolbar already subscribes to selection changes below. Deriving this
  // locally keeps selection updates out of the whole NotebookRenderer subtree.
  const hasSelectedStrokes = engine.selection.hasSelectedStrokes();

  // Reading-mode dock auto-hide. Inside a mobile tool dock, hand/select are
  // reading tools: the dock slides away after a short idle so the document owns
  // the screen. A small handle at the bottom edge — or a tap anywhere on the
  // document — brings it back. Drawing tools, open menus, an active selection,
  // or a host sheet hold the dock in place. The dock itself is a positioned
  // overlay, so this never resizes the scroll viewport or relayouts pages.
  const [inMobileDock, setInMobileDock] = useState(false);
  const compactTools = isPhone || compactTouchViewport || inMobileDock;
  // Phone viewports (< 640px) keep Pen -> Eraser -> Hand -> Select -> Text -> Undo -> Redo;
  // all Tablet and Desktop tiers render Undo -> Redo first.
  const usePhoneToolOrder = isPhone || viewportTier === 'phone';
  const [dockHidden, setDockHidden] = useState(false);
  const [dockRevealTick, setDockRevealTick] = useState(0);
  const dockElementRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const dock = containerRef.current?.closest<HTMLElement>('.panvas-mobile-tool-dock') ?? null;
    dockElementRef.current = dock;
    setInMobileDock(Boolean(dock));
  }, []);
  const revealMobileDock = useCallback(() => {
    setDockHidden(false);
    setDockRevealTick(tick => tick + 1);
  }, []);
  useEffect(() => {
    if (!inMobileDock) return undefined;
    const reveal = () => {
      if (dockElementRef.current?.dataset.dockHidden !== 'true') return;
      revealMobileDock();
    };
    window.addEventListener('panvas:dock-reveal', reveal);
    return () => window.removeEventListener('panvas:dock-reveal', reveal);
  }, [inMobileDock, revealMobileDock]);

  const [showPopup, setShowPopup] = useState(false);
  const [showHandwritingPalette, setShowHandwritingPalette] = useState(false);
  const [showOverflow, setShowOverflow] = useState(false);
  const [showPdfSelectStrip, setShowPdfSelectStrip] = useState(false);
  const [showGesturePopup, setShowGesturePopup] = useState(false);
  const dockMenusOpen = showPopup || showHandwritingPalette || showOverflow || showGesturePopup;
  const dockIdleReading = inMobileDock
    && (activeTool === 'hand' || activeTool === 'select')
    && !dockMenusOpen
    && !hasSelectedStrokes
    && !holdDockVisible;
  useEffect(() => {
    if (!dockIdleReading) {
      setDockHidden(false);
      return undefined;
    }
    const timer = setTimeout(() => setDockHidden(true), 2400);
    return () => clearTimeout(timer);
  }, [dockIdleReading, dockRevealTick]);
  useEffect(() => {
    const dock = dockElementRef.current;
    if (dock) dock.dataset.dockHidden = dockHidden ? 'true' : 'false';
  }, [dockHidden, inMobileDock]);

  const { isToolbarCollapsed, setToolbarCollapsed } = useLayoutStore(useShallow(state => ({
    isToolbarCollapsed: state.isToolbarCollapsed,
    setToolbarCollapsed: state.setToolbarCollapsed,
  })));

  const [toolSettings, setToolSettings] = useState<Record<DrawingTool, ToolSettings>>(() => ({ ...DEFAULT_TOOL_SETTINGS }));
  const [recentToolColors, setRecentToolColors] = useState<Record<DrawingTool, string[]>>(() => ({
    pen: [...QUICK_COLOR_PRESETS.pen],
    pencil: [...QUICK_COLOR_PRESETS.pencil],
    marker: [...QUICK_COLOR_PRESETS.marker],
    highlighter: [...QUICK_COLOR_PRESETS.highlighter],
  }));
  const [eraserSettings, setEraserSettings] = useState<EraserSettings>(() => ({ ...DEFAULT_ERASER_SETTINGS }));
  const [laserSettings, setLaserSettings] = useState<LaserSettings>(() => ({ ...DEFAULT_LASER_SETTINGS }));
  const [handwritingSettings, setHandwritingSettings] = useState<HandwritingToolPreferences>(() => ({ ...DEFAULT_HANDWRITING_TOOL_PREFERENCES }));
  const [, setSelectionRevision] = useState(0);
  const preferencesLoadedRef = useRef(false);

  const containerRef = useRef<HTMLDivElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const overflowAnchorRef = useRef<HTMLButtonElement>(null);
  const gestureAnchorRef = useRef<HTMLButtonElement>(null);

  const [containerWidth, setContainerWidth] = useState<number | null>(null);

  // Sheets share the actual dock boundary, including safe-area padding and
  // contextual rows. Keep this layout measurement out of document engines.
  useEffect(() => {
    const dock = containerRef.current?.closest<HTMLElement>('.panvas-mobile-tool-dock');
    if (!dock) return;
    const root = document.documentElement;
    let frame = 0;
    let lastInset = '';
    let lastHeight = '';
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const bounds = dock.getBoundingClientRect();
        const nextInset = `${Math.max(0, window.innerHeight - bounds.top + 8)}px`;
        const nextHeight = `${bounds.height + 8}px`;
        if (nextInset !== lastInset) {
          lastInset = nextInset;
          root.style.setProperty('--panvas-tool-dock-inset', nextInset);
        }
        if (nextHeight !== lastHeight) {
          lastHeight = nextHeight;
          root.style.setProperty('--panvas-tool-dock-height', nextHeight);
        }
      });
    };
    const observer = new ResizeObserver(update);
    observer.observe(dock);
    window.addEventListener('resize', update, { passive: true });
    window.visualViewport?.addEventListener('resize', update);
    window.visualViewport?.addEventListener('scroll', update);
    update();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener('resize', update);
      window.visualViewport?.removeEventListener('resize', update);
      window.visualViewport?.removeEventListener('scroll', update);
      root.style.removeProperty('--panvas-tool-dock-inset');
      root.style.removeProperty('--panvas-tool-dock-height');
    };
  }, [compactTools, inMobileDock]);

  useEffect(() => engine.selection.subscribe(() => {
    setSelectionRevision(revision => revision + 1);
  }), [engine]);

  useEffect(() => {
    const computeSceneSignature = () => {
      const shapes = engine.shapes.getShapes();
      let tapeCount = 0;
      let tapeRevealed = 0;
      for (let i = 0; i < shapes.length; i += 1) {
        if (isRecallTapeShape(shapes[i])) {
          tapeCount += 1;
          if (isRecallTapeRevealed(shapes[i])) tapeRevealed += 1;
        }
      }
      const selected = engine.selection.getSelectedElements();
      const selSig = selected.length === 1 ? `${selected[0].type}:${selected[0].id}` : String(selected.length);
      return `${tapeCount}:${tapeRevealed}:${selSig}`;
    };
    let lastSig = computeSceneSignature();
    const syncIfChanged = () => {
      const nextSig = computeSceneSignature();
      if (nextSig !== lastSig) {
        lastSig = nextSig;
        setSelectionRevision(revision => revision + 1);
      }
    };
    const unsubScene = engine.onSceneMutation(syncIfChanged);
    const unsubHistory = engine.history.subscribe(syncIfChanged);
    return () => {
      unsubScene();
      unsubHistory();
    };
  }, [engine]);

  useEffect(() => {
    preferencesLoadedRef.current = false;
    if (!workspaceId) return;
    let cancelled = false;
    const load = async () => {
      let raw: any = null;
      try {
        raw = window.panvas
          ? await window.panvas.settings.get(workspaceId, 'toolbar.presets.v1')
          : JSON.parse(localStorage.getItem(`panvas.${workspaceId}.toolbar.presets.v1`) ?? 'null');
      } catch { raw = null; }
      if (cancelled) return;
      const clampNum = (v: unknown, lo: number, hi: number, fb: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : fb);
      if (raw?.toolSettings && typeof raw.toolSettings === 'object') {
        setToolSettings(previous => {
          const next = { ...previous };
          for (const tool of DRAWING_TOOLS) {
            const c = raw.toolSettings[tool];
            if (!c || typeof c !== 'object') continue;
            next[tool] = {
              color: /^#[0-9a-f]{6}$/i.test(c.color) ? c.color : previous[tool].color,
              thickness: clampNum(c.thickness, 0.5, 20, previous[tool].thickness),
              opacity: clampNum(c.opacity, 5, 100, previous[tool].opacity),
              pressureSensitivity: c.pressureSensitivity !== false,
              stabilization: clampNum(c.stabilization, 0, 100, previous[tool].stabilization),
              inkFamily: INK_FAMILIES.includes(c.inkFamily as InkFamily) ? c.inkFamily : undefined,
              strokePattern: c.strokePattern === 'dashed' || c.strokePattern === 'dotted' ? c.strokePattern : 'solid',
            };
          }
          return next;
        });
      }
      if (raw?.eraserSettings && typeof raw.eraserSettings === 'object') {
        const m = raw.eraserSettings.mode;
        setEraserSettings({
          thickness: clampNum(raw.eraserSettings.thickness, 2, 50, DEFAULT_ERASER_SETTINGS.thickness),
          mode: m === 'stroke' || m === 'highlighter' ? m : 'pixel',
        });
      }
      if (raw?.laserSettings && typeof raw.laserSettings === 'object') {
        const savedDuration = clampNum(raw.laserSettings.duration, 500, 10000, DEFAULT_LASER_SETTINGS.duration);
        const savedConnect = raw.laserSettings.connectSeparateStrokes !== false;
        setLaserSettings({ duration: savedDuration, connectSeparateStrokes: savedConnect });
        engine.laser.setDecayMs(savedDuration);
        engine.laser.setConnectSeparateStrokes(savedConnect);
      }
      if (raw?.recentToolColors && typeof raw.recentToolColors === 'object') {
        setRecentToolColors(previous => {
          const next = { ...previous };
          for (const tool of DRAWING_TOOLS) {
            const colors = raw.recentToolColors[tool];
            if (!Array.isArray(colors)) continue;
            const valid = colors.filter((color: unknown): color is string =>
              typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color));
            if (valid.length > 0) next[tool] = valid.slice(0, 5);
          }
          return next;
        });
      }
      const savedHandwritingSettings = sanitizeHandwritingToolPreferences(raw?.handwritingSettings);
      setHandwritingSettings(savedHandwritingSettings);
      engine.handwriting.setPreferences(savedHandwritingSettings);
      const v2 = Number(raw?.version ?? 1) >= 2, gs = raw?.gestureSettings;
      engine.tools.setScribbleToErase(gs?.scribbleToErase === true);
      engine.tools.setCircleToSelect(gs?.circleToSelect === true);
      engine.tools.setStraightLineRecognition(v2 ? gs?.straightLineRecognition !== false : true);
      engine.tools.setSnapRecognizedLines(gs?.snapRecognizedLines !== false);
      engine.tools.setRoughShapeRecognition(v2 ? gs?.roughShapeRecognition !== false : true);
      engine.tools.setSnapRecognizedShapes(v2 ? gs?.snapRecognizedShapes !== false : true);
      engine.tools.setRulerEnabled(gs?.rulerEnabled === true);
      engine.tools.setAutoTidyHandwriting(gs?.autoTidyHandwriting === true);
      preferencesLoadedRef.current = true;
    };
    void load();
    return () => { cancelled = true; };
  }, [engine, workspaceId]);

  useEffect(() => {
    if (!workspaceId || !preferencesLoadedRef.current) return;
    const timeout = setTimeout(() => {
      const value = {
        version: 2,
        toolSettings,
        recentToolColors,
        eraserSettings,
        laserSettings,
        handwritingSettings,
        gestureSettings: {
          scribbleToErase: toolState.scribbleToErase,
          circleToSelect: toolState.circleToSelect,
          straightLineRecognition: toolState.straightLineRecognition,
          snapRecognizedLines: toolState.snapRecognizedLines,
          roughShapeRecognition: toolState.roughShapeRecognition,
          snapRecognizedShapes: toolState.snapRecognizedShapes,
          rulerEnabled: toolState.rulerEnabled,
          autoTidyHandwriting: toolState.autoTidyHandwriting,
        },
      };
      if (window.panvas) void window.panvas.settings.set(workspaceId, 'toolbar.presets.v1', value);
      else localStorage.setItem(`panvas.${workspaceId}.toolbar.presets.v1`, JSON.stringify(value));
    }, 300);
    return () => clearTimeout(timeout);
  }, [eraserSettings, handwritingSettings, laserSettings, recentToolColors, toolSettings, toolState.autoTidyHandwriting, toolState.circleToSelect, toolState.roughShapeRecognition, toolState.rulerEnabled, toolState.scribbleToErase, toolState.snapRecognizedLines, toolState.snapRecognizedShapes, toolState.straightLineRecognition, workspaceId]);

  useEffect(() => {
    engine.laser.setDecayMs(laserSettings.duration);
    engine.laser.setConnectSeparateStrokes(laserSettings.connectSeparateStrokes);
  }, [engine, laserSettings]);

  useEffect(() => {
    engine.handwriting.setPreferences(handwritingSettings);
    applyHandwritingInkPreferences(engine.tools, handwritingSettings);
  }, [engine, handwritingSettings]);

  useEffect(() => engine.handwriting.subscribeFeedback(feedback => {
    if (feedback.kind === 'error') console.error('[Panvas handwriting recognition]', feedback.message);
    useUIStore.getState().showToast(feedback.message, 'error');
  }), [engine]);

  // Local neural fallback status (EXPERIMENTAL): first-use preparation and
  // download notices. The provider dedupes these; the toolbar only relays.
  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<NeuralStatusDetail>).detail;
      if (!detail) return;
      useUIStore.getState().showToast(detail.message, detail.state === 'error' ? 'error' : 'info');
    };
    document.addEventListener(NEURAL_STATUS_EVENT, handler);
    return () => document.removeEventListener(NEURAL_STATUS_EVENT, handler);
  }, []);

  useEffect(() => {
    if (!toolState.handwritingToTextEnabled) setShowHandwritingPalette(false);
  }, [toolState.handwritingToTextEnabled]);

  const imageSelected = engine.selection.getSelectedElements().length === 1 && engine.selection.getSelectedElements()[0].type === 'image';

  useEffect(() => {
    const node = containerRef.current;
    if (!node) return;
    let frame = 0;
    let pendingWidth = node.getBoundingClientRect().width;
    const commit = () => {
      frame = 0;
      setContainerWidth(prev => (prev !== null && Math.abs(prev - pendingWidth) < 0.5 ? prev : pendingWidth));
    };
    if (pendingWidth > 0) {
      commit();
    }
    const observer = new ResizeObserver((entries) => {
      if (entries[0]) {
        pendingWidth = entries[0].contentRect.width;
        if (frame === 0) frame = requestAnimationFrame(commit);
      }
    });
    observer.observe(node);
    return () => {
      if (frame !== 0) cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [isToolbarCollapsed, imageSelected, compactTools]);

  useEffect(() => {
    if (activeTool !== 'select') {
      setShowPdfSelectStrip(false);
    }
  }, [activeTool]);



  const isConfigurableDrawingTool = (tool: string): tool is DrawingTool => DRAWING_TOOLS.includes(tool as DrawingTool);
  const isDrawingTool = (tool: string): tool is DrawingToolId => tool === 'laser' || isConfigurableDrawingTool(tool);
  const isShapeTool = (tool: string): tool is ShapeType => ['rectangle', 'rounded-rectangle', 'ellipse', 'triangle', 'diamond', 'star', 'pentagon', 'hexagon', 'arrow', 'double-arrow', 'line'].includes(tool);

  const handleToolClick = (toolId: string) => {
    if (toolId !== 'text' && editor && !editor.isDestroyed && editor.isFocused) {
      editor.commands.blur();
    }

    if (isConfigurableDrawingTool(toolId) || toolId === 'eraser' || toolId === 'laser' || isShapeTool(toolId)) {
      setShowHandwritingPalette(false);
      if (activeTool === toolId) {
        setShowPopup(prev => !prev);
      } else {
        setShowPopup(prev => prev);
      }
    } else {
      setShowPopup(false);
      setShowHandwritingPalette(false);
    }

    // Set engine state directly
    if (toolId === 'handwriting-to-text') {
      const turningOff = toolState.handwritingToTextEnabled
        && toolState.mode === 'draw'
        && (toolState.drawingTool === 'pen' || toolState.drawingTool === 'pencil');
      if (turningOff) {
        engine.tools.toggleHandwritingToText();
      } else {
        applyHandwritingInkPreferences(engine.tools, handwritingSettings);
        engine.tools.setDrawingTool(toolState.drawingTool === 'pencil' ? 'pencil' : 'pen');
        if (!toolState.handwritingToTextEnabled) engine.tools.toggleHandwritingToText();
      }
    } else if (toolId === 'select') {
      if (surfaceKind === 'pdf') {
        if (activeTool === 'select') {
          setShowPdfSelectStrip(prev => !prev);
        } else {
          setShowPdfSelectStrip(false);
        }
      }
      engine.tools.setMode('select');
    } else if (toolId === 'hand') {
      engine.selection.clearSelection?.();
      engine.selection.flushPendingSelectionRedraw?.();
      engine.tools.setMode('hand');
    } else if (toolId === 'text') {
      engine.tools.setMode('text');
    } else if (toolId === 'tape') {
      engine.tools.setMode('tape');
    } else if (toolId === 'eraser') {
      engine.tools.batch(() => {
        engine.tools.setEraserMode(eraserSettings.mode);
        engine.tools.setThickness(eraserSettings.thickness);
      });
    } else if (isShapeTool(toolId)) {
      engine.tools.setShapeTool(toolId as any);
    } else if (toolId === 'laser') {
      engine.tools.setDrawingTool('laser');
    } else if (isConfigurableDrawingTool(toolId)) {
      const settings = toolSettings[toolId as DrawingTool];
      engine.tools.batch(() => {
        engine.tools.setDrawingTool(toolId);
        engine.tools.setColor(settings.color);
        engine.tools.setThickness(settings.thickness);
        engine.tools.setOpacity(settings.opacity / 100);
        engine.tools.setPressureSensitivity(settings.pressureSensitivity);
        engine.tools.setStabilization(settings.stabilization);
        engine.tools.setStrokePattern(settings.strokePattern);
        engine.tools.setInkFamily(settings.inkFamily);
      });
    }

    // Close the overflow menu on activation (roadmap section 7). Done at the
    // end of the handler and not via a capture-phase wrapper: unmounting the
    // menu mid-dispatch prevented the clicked button's own handler from running.
    setShowOverflow(false);
  };

  const updateSetting = <K extends keyof ToolSettings>(key: K, value: ToolSettings[K]) => {
    if (!isDrawingTool(activeTool)) return;
    setToolSettings(prev => ({
      ...prev,
      [activeTool]: { ...prev[activeTool as DrawingTool], [key]: value },
    }));

    // Synchronously update engine
    if (key === 'thickness') {
      engine.tools.setThickness(value as number);
      engine.selection.changeThickness(value as number, activeTool);
    }
    if (key === 'opacity') {
      engine.tools.setOpacity((value as number) / 100);
      engine.selection.changeOpacity((value as number) / 100, activeTool);
    }
    if (key === 'color') {
      const color = value as string;
      engine.tools.setColor(color);
      engine.selection.changeColor(color, activeTool);
      if (isConfigurableDrawingTool(activeTool)) {
        setRecentToolColors(previous => ({
          ...previous,
          [activeTool]: recordRecentColor(previous[activeTool], color),
        }));
      }
      if (activeTool === 'pen' || activeTool === 'pencil') {
        const next = sanitizeHandwritingToolPreferences({
          ...handwritingSettings,
          color,
          recentColors: recordRecentColor(handwritingSettings.recentColors, color),
        });
        setHandwritingSettings(next);
        engine.handwriting.setPreferences(next);
        applyHandwritingInkPreferences(engine.tools, next);
      }
    }
    if (key === 'pressureSensitivity') engine.tools.setPressureSensitivity(value as boolean);
    if (key === 'stabilization') engine.tools.setStabilization(value as number);
    if (key === 'inkFamily') engine.tools.setInkFamily(value as InkFamily | undefined);
    if (key === 'strokePattern') engine.tools.setStrokePattern(value as StrokePattern);
  };

  const updateHandwritingSettings = (updates: Partial<HandwritingToolPreferences>) => {
    if (updates.fontFamily) applyNotebookTextFont(engine, updates.fontFamily, editor);
    const recentColors = updates.color
      ? recordRecentColor(handwritingSettings.recentColors, updates.color)
      : handwritingSettings.recentColors;
    const next = sanitizeHandwritingToolPreferences({ ...handwritingSettings, ...updates, recentColors });
    setHandwritingSettings(next);
    engine.handwriting.setPreferences(next);
    applyHandwritingInkPreferences(engine.tools, next);
    if (updates.color && (activeTool === 'pen' || activeTool === 'pencil')) {
      const color = next.color;
      setToolSettings(previous => ({
        ...previous,
        [activeTool]: { ...previous[activeTool], color },
      }));
      setRecentToolColors(previous => ({
        ...previous,
        [activeTool]: recordRecentColor(previous[activeTool], color),
      }));
      engine.tools.setColor(color);
    }
  };

  const currentSettings = isConfigurableDrawingTool(activeTool) ? toolSettings[activeTool] : null;

  if (isToolbarCollapsed && !imageSelected && !compactTools) {
    return (
      <div
        className="pointer-events-auto flex items-start justify-center"
      >
        <button
          type="button"
          data-testid="floating-toolbar-expand"
          onClick={() => setToolbarCollapsed(false)}
          className="panvas-layer-toolbar panvas-floating-surface flex h-10 w-10 items-center justify-center rounded-2xl text-panvas-text-secondary hover:text-panvas-text-primary hover:bg-panvas-bg-hover/70 active:scale-[0.97] transition-[transform,background-color,color] duration-150 focus-ring"
          title="Show toolbar"
          aria-label="Expand toolbar"
        >
          <MoreHorizontal size={18} />
        </button>
      </div>
    );
  }

  const handleImageImport = () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*,.png,.jpg,.jpeg,.webp,.gif,.svg,.bmp';
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return;
      const { activeWorkspaceId, activeNotebookId, activePageId } = useWorkspaceStore.getState();
      const effectivePageId = saveKey || activePageId;
      if (!effectivePageId) return;
      try {
        const buffer = await file.arrayBuffer();
        const { canvasRepository } = await import('@/repositories/CanvasRepository');
        const imgData = await canvasRepository.storeImage(useAuthStore.getState().user?.id || null, effectivePageId, file.name, file.type || 'image/png', buffer, workspaceId ?? activeWorkspaceId ?? undefined);
        const imgUrl = URL.createObjectURL(file);
        const img = new Image();
        img.onload = () => {
          const r = Math.min(1, 450 / Math.max(img.width, img.height, 1));
          const width = Math.round(img.width * r), height = Math.round(img.height * r);
          const newImg = { type: 'image' as const, id: imgData.id, x: Math.max(20, 397 - width / 2), y: Math.max(40, 300 - height / 2), width, height, fileId: imgData.id, rotation: 0, createdAt: Date.now() };
          engine.images.cacheImage(imgData.id, img);
          URL.revokeObjectURL(imgUrl);
          engine.images.addImage(newImg);
          engine.drawing.redraw();
          engine.tools.setMode('select');
          engine.selection.clearSelection();
          engine.selection.selectAt(newImg.x + 10, newImg.y + 10, false);
          engine.history.pushExecuted({
            description: 'Insert image',
            execute: () => { engine.images.addImage(newImg); engine.drawing.redraw(); },
            undo: () => { engine.images.removeImage(imgData.id); engine.drawing.redraw(); },
          });
          const { notebookPages, notebooks } = useWorkspaceStore.getState();
          const targetNotebookId = notebookPages.find(p => p.id === effectivePageId)?.notebookId || activeNotebookId;
          const targetWorkspaceId = (targetNotebookId ? notebooks.find(n => n.id === targetNotebookId)?.workspaceId : null) || activeWorkspaceId;
          if (targetWorkspaceId && targetNotebookId) notebookRepository.saveDrawingData(targetWorkspaceId, targetNotebookId, effectivePageId, engine.getDrawingData());
        };
        img.onerror = () => URL.revokeObjectURL(imgUrl);
        img.src = imgUrl;
      } catch (err) { console.error('Failed to store inserted image:', err); }
    };
    input.click();
  };

  // Desktop & Tablet chronology:
  // history (Undo, Redo) -> core (Pen, Eraser, Hand, Select, Text) ->
  // highlighter -> marker -> pencil -> handwriting -> trailing utilities in More.
  // Phone keeps core first before Undo/Redo in its bottom dock.
  const toolGroups: { id: ToolbarGroupId; items: React.ReactNode[] }[] = [
    {
      id: 'history',
      items: [
        <ToolButton key="undo" icon={<Undo2 size={16} />} active={false} onClick={() => { if (activeTool === 'text' && editor?.isFocused) { if (!editor.chain().focus().undo().run()) runDocumentLayoutHistory(engine, 'undo', editor); } else engine.history.undo(); }} tooltip="Undo (Ctrl+Z)" />,
        <ToolButton key="redo" icon={<Redo2 size={16} />} active={false} onClick={() => { if (activeTool === 'text' && editor?.isFocused) { if (!editor.chain().focus().redo().run()) runDocumentLayoutHistory(engine, 'redo', editor); } else engine.history.redo(); }} tooltip="Redo (Ctrl+Y)" />,
      ],
    },
    {
      id: 'core',
      items: [
        <ToolButton key="pen" icon={<ToolGlyph tool="pen" color={toolSettings.pen.color} active={activeTool === 'pen'} />} active={activeTool === 'pen'} onClick={() => handleToolClick('pen')} tooltip="Pen (P)" hasPopup />,
        <ToolButton key="eraser" icon={<ToolGlyph tool="eraser" active={activeTool === 'eraser'} />} active={activeTool === 'eraser'} onClick={() => handleToolClick('eraser')} tooltip="Eraser (E)" hasPopup />,
        <ToolButton key="hand" icon={<Hand size={16} />} active={activeTool === 'hand'} onClick={() => handleToolClick('hand')} tooltip="Hand (Space)" />,
        <ToolButton key="select" icon={<MousePointer2 size={16} />} active={activeTool === 'select'} onClick={() => handleToolClick('select')} tooltip="Select (V)" />,
        <ToolButton key="text" icon={<Type size={16} />} active={activeTool === 'text'} onClick={() => handleToolClick('text')} tooltip="Text (T)" />,
      ],
    },
    {
      id: 'highlighter',
      items: [
        <ToolButton key="highlighter" icon={<ToolGlyph tool="highlighter" color={toolSettings.highlighter.color} active={activeTool === 'highlighter'} />} active={activeTool === 'highlighter'} onClick={() => handleToolClick('highlighter')} tooltip="Highlighter (H)" hasPopup />,
      ],
    },
    {
      id: 'marker',
      items: [
        <ToolButton key="marker" icon={<ToolGlyph tool="marker" color={toolSettings.marker.color} active={activeTool === 'marker'} />} active={activeTool === 'marker'} onClick={() => handleToolClick('marker')} tooltip="Marker (M)" hasPopup />,
      ],
    },
    {
      id: 'pencil',
      items: [
        <ToolButton key="pencil" icon={<ToolGlyph tool="pencil" color={toolSettings.pencil.color} active={activeTool === 'pencil'} />} active={activeTool === 'pencil'} onClick={() => handleToolClick('pencil')} tooltip="Pencil (N)" hasPopup />,
      ],
    },
    {
      id: 'handwriting',
      items: [
        <ToolButton
          key="handwriting-to-text"
          icon={<Languages size={17} />}
          active={toolState.handwritingToTextEnabled}
          onClick={() => handleToolClick('handwriting-to-text')}
          tooltip="Handwriting to Text"
        />,
      ],
    },
    {
      id: 'tape',
      items: [
        <ToolButton
          key="tape"
          icon={<EyeOff size={16} />}
          active={activeTool === 'tape'}
          onClick={() => handleToolClick('tape')}
          tooltip="Active Recall Tape"
        />,
      ],
    },
    {
      id: 'image',
      items: [
        <ToolButton key="image" icon={<ImageIcon size={16} />} active={false} onClick={() => { handleImageImport(); setShowOverflow(false); }} tooltip="Insert Image" />,
        <StickyGallery key="sticky-note" engine={engine} />,
      ],
    },
    {
      id: 'shapes',
      items: [
        <ToolButton key="shapes-family" icon={<Shapes size={16} />} active={isShapeTool(activeTool)} onClick={() => handleToolClick(toolState.shapeTool)} tooltip="Shapes" hasPopup />,
      ],
    },
    {
      id: 'ruler',
      items: [
        <ToolButton
          key="ruler"
          icon={<Ruler size={16} />}
          active={toolState.rulerEnabled}
          onClick={() => {
            engine.tools.setRulerEnabled(!toolState.rulerEnabled);
            setShowPopup(false);
            setShowOverflow(false);
          }}
          tooltip={toolState.rulerEnabled ? 'Hide Ruler' : 'Show Ruler'}
        />,
      ],
    },
    {
      id: 'laser',
      items: [
        <ToolButton key="laser" icon={<ToolGlyph tool="laser" color="#ef4444" />} active={activeTool === 'laser'} onClick={() => handleToolClick('laser')} tooltip="Laser Pointer" hasPopup />,
      ],
    },
    {
      id: 'gestures',
      items: [
        <button
          key="ink-gestures"
          ref={gestureAnchorRef}
          type="button"
          onMouseDown={event => event.preventDefault()}
          onClick={() => {
            setShowGesturePopup(open => !open);
            setShowPopup(false);
            setShowOverflow(false);
          }}
          className="panvas-icon-control h-10 w-10 rounded-xl focus-ring"
          title="Ink Gestures"
          aria-label="Ink Gestures"
          aria-expanded={showGesturePopup}
        >
          <Spline size={17} strokeWidth={1.8} />
        </button>,
      ],
    },
    {
      id: 'format',
      items: [
        <FormatMenuTrigger key="format" editor={editor} engine={engine} />,
      ],
    },
  ];

  const layoutWidth = fullscreenToolOnly && availableWidth !== undefined
    ? availableWidth
    : containerWidth;
  const activeToolGroupId: ToolbarGroupId =
    activeTool === 'highlighter' ? 'highlighter' :
    activeTool === 'marker' ? 'marker' :
    activeTool === 'pencil' ? 'pencil' :
    activeTool === 'tape' ? 'tape' :
    activeTool === 'laser' ? 'laser' :
    activeTool === 'pen' || activeTool === 'eraser' || activeTool === 'hand' || activeTool === 'select' || activeTool === 'text' ? 'core' :
    'shapes';
  const tapeShapes = engine.shapes.getShapes().filter(isRecallTapeShape);
  const tapeCount = tapeShapes.length;
  const anyMaskedTape = tapeShapes.some(shape => !isRecallTapeRevealed(shape));
  const anyRevealedTape = tapeShapes.some(shape => isRecallTapeRevealed(shape));
  const handleSetAllTapeRevealed = (revealed: boolean) => {
    const targets = engine.shapes.getShapes().filter(isRecallTapeShape);
    const previousStates = targets.map(shape => ({
      id: shape.id,
      revealed: isRecallTapeRevealed(shape),
    }));
    if (!previousStates.some(item => item.revealed !== revealed)) return;

    const applyTarget = (nextRevealed: boolean) => {
      setAllRecallTapeRevealed(engine.shapes.getShapes(), nextRevealed);
      engine.drawing.redraw();
      engine.input.notifyChange();
    };
    const restorePrevious = () => {
      for (const prev of previousStates) {
        const shape = engine.shapes.getShape(prev.id);
        if (shape && isRecallTapeShape(shape)) {
          setRecallTapeRevealed(shape, prev.revealed);
        }
      }
      engine.drawing.redraw();
      engine.input.notifyChange();
    };

    applyTarget(revealed);
    engine.history.pushExecuted({
      description: revealed ? 'Reveal all recall tape' : 'Hide all recall tape',
      execute: () => applyTarget(revealed),
      undo: restorePrevious,
    });
  };
  const mobileQuickTools = resolveMobileQuickTools(containerWidth);
  const baseLayout: ReturnType<typeof resolveToolbarLayout> = usePhoneToolOrder
    ? {
        visible: [] as ToolbarGroupId[],
        overflow: MOBILE_DOCK_GROUP_ORDER.filter(
          group => group !== 'core' && !(group === 'history' && mobileQuickTools.includes('history')),
        ),
        compact: true,
      }
    : fullscreenToolOnly
    ? resolveFullscreenToolbarLayout(layoutWidth, activeToolGroupId)
    : resolveToolbarLayout(layoutWidth, activeToolGroupId);
  const ownsTextFormatting = activeTool === 'text' && Boolean(resolveFormattingEditor(editor, engine));
  const layout = { ...baseLayout, visible: baseLayout.visible.filter(group => group !== 'format' || !ownsTextFormatting), overflow: baseLayout.overflow.filter(group => group !== 'format' || !ownsTextFormatting) };
  const groupById = new Map(toolGroups.map(group => [group.id, group]));
  const activeToolInOverflow = layout.overflow.includes(activeToolGroupId)
    || (toolState.handwritingToTextEnabled && layout.overflow.includes('handwriting'))
    || (toolState.rulerEnabled && layout.overflow.includes('ruler'));
  const showInlineWritingPresets = shouldShowInlineWritingPresets(
    activeTool,
    toolState.handwritingToTextEnabled,
  );
  const showHandwritingSettings = !compactTools && toolState.handwritingToTextEnabled
    && toolState.mode === 'draw'
    && (toolState.drawingTool === 'pen' || toolState.drawingTool === 'pencil');
  const selectedElements = engine.selection.getSelectedElements();
  const selectedImage = activeTool === 'select' && selectedElements.length === 1 && selectedElements[0].type === 'image'
    ? engine.images.getImages().find(image => image.id === selectedElements[0].id)
    : undefined;
  const selectedLine = activeTool === 'select' && selectedElements.length === 1 && selectedElements[0].type === 'shape' ? engine.shapes.getShapes().find(shape => shape.id === selectedElements[0].id && isLinearShapeType(shape.shapeType)) : undefined;
  const showSelectionGuide = !isPhone && activeTool === 'select' && !selectedImage && !selectedLine && (surfaceKind !== 'pdf' || showPdfSelectStrip);

  return (
    <div
      className={`panvas-floating-toolbar relative select-none min-w-0 flex justify-center pointer-events-none ${fullscreenToolOnly ? 'w-auto max-w-full' : 'w-full'}`}
      ref={containerRef}
    >
      <OverlayManager
        isOpen={showPopup && currentSettings !== null && activeTool !== 'eraser'}
        onClose={() => setShowPopup(false)}
        anchorRef={toolbarRef}
        placement="bottom-start"
        asSheet={viewportTier === 'phone'}
      >
        <DrawingToolPopup
          toolName={activeTool}
          settings={currentSettings as ToolSettings}
          onUpdate={updateSetting}
          onClose={() => setShowPopup(false)}
          onOpenGestures={() => {
            setShowPopup(false);
            setShowGesturePopup(true);
          }}
          autoTidyHandwriting={toolState.autoTidyHandwriting}
          onAutoTidyHandwritingChange={enabled => engine.tools.setAutoTidyHandwriting(enabled)}
        />
      </OverlayManager>

      <OverlayManager
        isOpen={showHandwritingPalette && toolState.handwritingToTextEnabled}
        onClose={() => setShowHandwritingPalette(false)}
        anchorRef={toolbarRef}
        placement="bottom-start"
      >
        <ColorPaletteDialog
          label="Handwriting to Text"
          color={handwritingSettings.color}
          onColor={color => updateHandwritingSettings({ color })}
          onClose={() => setShowHandwritingPalette(false)}
        />
      </OverlayManager>

      <OverlayManager isOpen={showGesturePopup} onClose={() => setShowGesturePopup(false)} anchorRef={toolbarRef} placement="bottom-end">
        <GestureSettingsPopup engine={engine} toolState={toolState} onClose={() => setShowGesturePopup(false)} />
      </OverlayManager>

      <OverlayManager
        isOpen={showPopup && activeTool === 'eraser'}
        onClose={() => setShowPopup(false)}
        anchorRef={toolbarRef}
        placement="bottom-start"
      >
        <EraserPopup
          settings={eraserSettings}
          onUpdate={(key: keyof EraserSettings | 'mode', val: any) => {
            setEraserSettings(s => {
              const next = { ...s, [key]: val };
              if (key === 'mode') {
                engine.tools.setEraserMode(val);
              }
              if (key === 'thickness') {
                engine.tools.setThickness(val);
              }
              return next;
            });
          }}
          onClose={() => setShowPopup(false)}
        />
      </OverlayManager>

      <OverlayManager
        isOpen={showPopup && isShapeTool(activeTool)}
        onClose={() => setShowPopup(false)}
        anchorRef={toolbarRef}
        placement="bottom-start"
      >
        <ShapePopup
          activeShape={activeTool as ShapeType}
          color={toolState.color}
          thickness={toolState.thickness}
          opacity={toolState.opacity}
          lineStyle={toolState.lineStyle ?? 'solid'}
          onLineStyle={style => { engine.tools.setLineStyle(style); engine.selection.changeLineStyle(style); }}
          fillEnabled={toolState.shapeFillEnabled}
          onShape={shape => {
            engine.tools.setShapeTool(shape);
            setShowPopup(true);
          }}
          onColor={value => {
            engine.tools.setColor(value);
            engine.selection.changeColor(value);
            if (toolState.shapeFillEnabled) engine.selection.changeShapeFill(value);
          }}
          onThickness={value => { engine.tools.setThickness(value); engine.selection.changeThickness(value); }}
          onOpacity={value => { engine.tools.setOpacity(value); engine.selection.changeOpacity(value); }}
          onFill={enabled => {
            engine.tools.setShapeFillEnabled(enabled);
            engine.selection.changeShapeFill(enabled ? toolState.color : null);
          }}
          onRotate={degrees => engine.selection.rotateSelection(degrees)}
          onClose={() => setShowPopup(false)}
        />
      </OverlayManager>

      <OverlayManager
        isOpen={showPopup && activeTool === 'laser'}
        onClose={() => setShowPopup(false)}
        anchorRef={toolbarRef}
        placement="bottom-start"
      >
        <LaserPopup
          settings={laserSettings}
          onUpdate={(key, val) => {
            setLaserSettings(prev => ({ ...prev, [key]: val }));
          }}
          onClose={() => setShowPopup(false)}
        />
      </OverlayManager>

      <div ref={toolbarRef} className={`pointer-events-auto flex items-center justify-center gap-1 text-panvas-text-primary max-[599px]:gap-0.5 ${usePhoneToolOrder ? 'panvas-compact-toolbar' : compactTools ? 'panvas-tablet-dock-toolbar' : ''} ${embedded ? 'px-1 py-1' : 'panvas-toolbar-surface panvas-floating-surface px-3 py-2 max-[599px]:px-1.5 max-[599px]:py-1'}`}>
        {usePhoneToolOrder && <>
          {groupById.get('core')?.items}
          {mobileQuickTools.includes('history') && groupById.get('history')?.items}
        </>}

        {layout.visible.map((groupId, index) => (
          <React.Fragment key={groupId}>
            {groupId === 'active-tool' ? (
              <ToolButton
                icon={<ToolGlyph tool={activeTool} color={getActiveToolColor(activeTool, toolSettings)} active />}
                active
                hasPopup={isConfigurableDrawingTool(activeTool) || activeTool === 'eraser' || activeTool === 'laser' || isShapeTool(activeTool)}
                onClick={() => {
                  if (isConfigurableDrawingTool(activeTool) || activeTool === 'eraser' || activeTool === 'laser' || isShapeTool(activeTool)) {
                    handleToolClick(activeTool);
                  } else {
                    setShowOverflow(true);
                  }
                }}
                tooltip={`${ACTIVE_TOOL_LABELS[activeTool] ?? 'Tool'} — active`}
              />
            ) : (
              groupById.get(groupId)?.items
            )}
            {index < layout.visible.length - 1 && <Divider />}
          </React.Fragment>
        ))}

        {(layout.overflow.length > 0 || overflowActions) && (
          <>
            {!usePhoneToolOrder && <Divider />}
            <button
              ref={overflowAnchorRef}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setShowOverflow(!showOverflow)}
              className="panvas-icon-control relative h-10 w-10 rounded-xl focus-ring max-[599px]:h-9 max-[599px]:w-9 max-[599px]:rounded-lg"
              title="More Tools"
              aria-label="More Tools"
              data-active-overflow-tool={activeToolInOverflow ? activeTool : undefined}
              aria-expanded={showOverflow}
            >
              <MoreHorizontal size={16} />
              {activeToolInOverflow && (
                <span className="absolute right-1 top-1 h-[5px] w-[5px] rounded-full bg-panvas-accent-blue" />
              )}
            </button>

            <OverlayManager isOpen={showOverflow} onClose={() => setShowOverflow(false)} anchorRef={overflowAnchorRef} placement={compactTools ? 'top-end' : 'bottom-end'} asSheet>
              <div
                className="panvas-more-menu panvas-floating-surface flex w-max flex-col gap-2 p-2 max-[1023px]:gap-1 max-[1023px]:w-[min(20rem,calc(100vw-1.5rem))]"
                role="menu"
                aria-label="More Tools"
              >
                {(overflowActions || compactTools) && <div className="flex flex-col" onClick={() => setShowOverflow(false)}>
                  {overflowActions ?? <>
                    <NotebookWorkspaceControls focusOnly embedded showLabel />
                    <button type="button" className="flex min-h-11 w-full items-center gap-3 rounded-lg px-3 text-left text-sm hover:bg-panvas-bg-hover focus-ring" aria-label="Open page and view inspector" onClick={() => useUIStore.getState().togglePropertiesPanel()}><PanelRight size={18} />Page and view</button>
                  </>}
                  <div className="my-1 h-px bg-panvas-border-subtle" />
                </div>}
                {pageUtilities && (
                  <div>
                    {(isPhone || inMobileDock) && <div className="px-2 pb-1 text-xs font-medium text-panvas-text-secondary">Page actions</div>}
                    <div className="flex items-center gap-1 max-[1023px]:flex-wrap max-[1023px]:justify-start">
                      {pageUtilities}
                    </div>
                    {layout.overflow.length > 0 && <div className="h-[1px] w-full bg-panvas-border-subtle my-1" />}
                  </div>
                )}
                {compactTools && toolState.handwritingToTextEnabled && <HandwritingSettingsStrip
                  settings={handwritingSettings}
                  onChange={updateHandwritingSettings}
                  onPalette={() => { setShowOverflow(false); setShowHandwritingPalette(true); }}
                />}
                {isConfigurableDrawingTool(activeTool) && !toolState.handwritingToTextEnabled && !showInlineWritingPresets && currentSettings && (
                  <>
                     <WritingPresetStrip
                       tool={activeTool}
                       settings={currentSettings}
                       recentColors={recentToolColors[activeTool]}
                       onColor={value => updateSetting('color', value)}
                       onThickness={value => updateSetting('thickness', value)}
                       onPalette={() => { setShowOverflow(false); setShowPopup(true); }}
                     />
                    {layout.overflow.length > 0 && <div className="h-[1px] w-full bg-panvas-border-subtle my-1" />}
                  </>
                )}
                {layout.overflow.map((groupId, index) => (
                  <React.Fragment key={groupId}>
                    {/* Tool buttons close the menu themselves at the end of
                        handleToolClick; the format group opens its own submenu
                        instead and stays put. */}
                    {groupId === 'gestures' ? (
                      <button
                        type="button"
                        onMouseDown={event => event.preventDefault()}
                        onClick={() => {
                          setShowGesturePopup(true);
                          setShowPopup(false);
                          setShowOverflow(false);
                        }}
                        className="flex h-10 w-full min-w-48 items-center gap-3 rounded-xl px-3 text-left text-sm text-panvas-text-primary transition-colors hover:bg-panvas-bg-hover focus-ring"
                        title="Ink Gestures"
                        aria-label="Ink Gestures"
                        aria-haspopup="dialog"
                      >
                        <Spline size={18} strokeWidth={1.8} className="text-panvas-text-secondary" aria-hidden="true" />
                        <span className="flex-1 font-medium">Ink gestures</span>
                        <ChevronRight size={15} className="text-panvas-text-tertiary" aria-hidden="true" />
                      </button>
                    ) : (
                      <div>
                      {(isPhone || inMobileDock) && <div className="px-2 pb-1 text-xs font-medium text-panvas-text-secondary">{({ core: 'Core tools', history: 'History', highlighter: 'Highlighter', marker: 'Marker', pencil: 'Pencil', handwriting: 'Handwriting to text', tape: 'Active recall tape', image: 'Insert image or sticky note', shapes: 'Shapes', ruler: 'Ruler', laser: 'Presentation pointer', format: 'Formatting' } as Record<string, string>)[groupId]}</div>}
                      <div className="flex items-center justify-center gap-1 max-[1023px]:flex-wrap max-[1023px]:justify-start">
                        {groupById.get(groupId)?.items.filter(item => !(layout.visible.includes('active-tool') && groupId === 'core' && React.isValidElement(item) && item.key === activeTool))}
                      </div>
                      </div>
                    )}
                    {index < layout.overflow.length - 1 && <div className="h-[1px] w-full bg-panvas-border-subtle my-1" />}
                  </React.Fragment>
                ))}
                {tapeCount > 0 && (
                  <>
                    <div className="h-[1px] w-full bg-panvas-border-subtle my-1" />
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        disabled={!anyRevealedTape}
                        onMouseDown={event => event.preventDefault()}
                        onClick={() => {
                          handleSetAllTapeRevealed(false);
                          setShowOverflow(false);
                        }}
                        className="flex h-9 flex-1 items-center justify-center gap-1.5 rounded-xl px-2.5 text-xs font-medium text-panvas-text-primary transition-colors hover:bg-panvas-bg-hover disabled:cursor-not-allowed disabled:opacity-45 focus-ring"
                        title="Hide All Tape"
                      >
                        <EyeOff size={14} aria-hidden="true" />
                        <span>Hide All Tape</span>
                      </button>
                      <button
                        type="button"
                        disabled={!anyMaskedTape}
                        onMouseDown={event => event.preventDefault()}
                        onClick={() => {
                          handleSetAllTapeRevealed(true);
                          setShowOverflow(false);
                        }}
                        className="flex h-9 flex-1 items-center justify-center gap-1.5 rounded-xl px-2.5 text-xs font-medium text-panvas-text-primary transition-colors hover:bg-panvas-bg-hover disabled:cursor-not-allowed disabled:opacity-45 focus-ring"
                        title="Reveal All Tape"
                      >
                        <Eye size={14} aria-hidden="true" />
                        <span>Reveal All Tape</span>
                      </button>
                    </div>
                  </>
                )}
              </div>
            </OverlayManager>
          </>
        )}

        {!compactTools && !hideCollapseButton && <><Divider />
          <button type="button" data-testid="floating-toolbar-collapse" onClick={() => setToolbarCollapsed(true)} className="panvas-icon-control focus-ring active:scale-[0.97]" title="Hide toolbar" aria-label="Hide toolbar">
            <ChevronLeft size={16} />
          </button></>}
      </div>

      {activeTool === 'tape' && (
        <div
          className="panvas-writing-preset-host pointer-events-auto absolute left-1/2 top-full mt-2 -translate-x-1/2 max-[599px]:mt-1.5"
          aria-label="Active Recall Tape options"
        >
          <div className="panvas-floating-surface panvas-toolbar-surface panvas-writing-preset-strip flex min-h-10 shrink-0 items-center gap-1.5 py-1 px-2 max-[599px]:min-h-9 max-[599px]:gap-1 max-[599px]:px-1.5">
            <div className="flex shrink-0 items-center gap-1" role="group" aria-label="Recall tape colors">
              {RECALL_TAPE_SWATCHES.map(swatch => {
                const selected = (toolState.recallTapeColorId ?? 'amber') === swatch.id;
                return (
                  <button
                    key={swatch.id}
                    type="button"
                    onMouseDown={event => event.preventDefault()}
                    onClick={() => engine.tools.setRecallTapeColor(swatch.id)}
                    aria-pressed={selected}
                    title={`${swatch.label} tape`}
                    aria-label={`${swatch.label} tape`}
                    className={`panvas-toolbar-swatch relative inline-flex h-7 w-7 shrink-0 aspect-square items-center justify-center rounded-full transition-transform duration-150 ease-out hover:scale-105 active:scale-[0.97] focus-ring ${selected ? 'ring-2 ring-panvas-accent-blue bg-panvas-accent-blue/10' : ''}`}
                  >
                    <span
                      className="h-4 w-4 rounded-sm border shadow-sm"
                      style={{ backgroundColor: swatch.fill, borderColor: swatch.border }}
                    />
                  </button>
                );
              })}
            </div>
            {tapeCount > 0 && (
              <>
                <Divider />
                <div className="flex shrink-0 items-center gap-1" role="group" aria-label="Bulk recall tape visibility">
                  <button
                    type="button"
                    disabled={!anyRevealedTape}
                    onMouseDown={event => event.preventDefault()}
                    onClick={() => handleSetAllTapeRevealed(false)}
                    className="flex h-7 items-center gap-1 rounded-md px-2 text-xs font-medium text-panvas-text-primary transition-colors hover:bg-panvas-bg-hover active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-45 focus-ring max-[599px]:px-1.5 max-[599px]:text-2xs"
                    title="Mask all recall tape on this page"
                  >
                    <EyeOff size={13} aria-hidden="true" />
                    <span>Hide All</span>
                  </button>
                  <button
                    type="button"
                    disabled={!anyMaskedTape}
                    onMouseDown={event => event.preventDefault()}
                    onClick={() => handleSetAllTapeRevealed(true)}
                    className="flex h-7 items-center gap-1 rounded-md px-2 text-xs font-medium text-panvas-text-primary transition-colors hover:bg-panvas-bg-hover active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-45 focus-ring max-[599px]:px-1.5 max-[599px]:text-2xs"
                    title="Reveal all recall tape on this page"
                  >
                    <Eye size={13} aria-hidden="true" />
                    <span>Reveal All</span>
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {showInlineWritingPresets && currentSettings && isConfigurableDrawingTool(activeTool) && (
        <div className="panvas-writing-preset-host pointer-events-auto absolute left-1/2 top-full mt-2 -translate-x-1/2 max-[599px]:mt-1.5">
          <WritingPresetStrip
            tool={activeTool}
            settings={currentSettings}
            recentColors={recentToolColors[activeTool]}
            onColor={value => updateSetting('color', value)}
            onThickness={value => updateSetting('thickness', value)}
            onPalette={() => setShowPopup(true)}
            showToolChip={usePhoneToolOrder && activeTool !== 'pen'}
          />
        </div>
      )}

      {showHandwritingSettings && (
        <div className="panvas-writing-preset-host pointer-events-auto absolute left-1/2 top-full mt-2 -translate-x-1/2 max-[599px]:mt-1.5">
          <HandwritingSettingsStrip
            settings={handwritingSettings}
            onChange={updateHandwritingSettings}
            onPalette={() => setShowHandwritingPalette(true)}
          />
        </div>
      )}

      {selectedLine && <FloatingLineControls engine={engine} shape={selectedLine} />}
      {selectedImage && <FloatingImageControls key={selectedImage.id} image={selectedImage} engine={engine} />}
      {hasSelectedStrokes && <FloatingInkSelectionToolbar engine={engine} />}

      {showSelectionGuide && (
        <div
          className="panvas-writing-preset-host panvas-floating-surface panvas-toolbar-surface pointer-events-auto absolute left-1/2 top-full mt-2 -translate-x-1/2 max-[599px]:mt-1.5 flex items-center gap-2 whitespace-nowrap rounded-xl px-3 py-1.5 text-xs text-panvas-text-secondary"
          aria-label="Select tool options"
        >
          <span className="flex items-center gap-1.5 font-medium text-panvas-text-primary">
            <LassoSelect size={14} className="text-panvas-accent-blue" aria-hidden="true" />
            {surfaceKind === 'pdf' && pdfSelectionMode === 'text' ? 'PDF Select' : 'Lasso Select'}
          </span>
          <div className="flex items-center gap-0.5 rounded-md bg-panvas-bg-secondary p-0.5" role="group" aria-label="Selection shape">
            {surfaceKind === 'pdf' && (
              <button
                type="button"
                data-testid="pdf-select-mode-text"
                onClick={() => {
                  onPdfSelectionModeChange?.('text');
                  engine.tools.setMode('select');
                }}
                aria-pressed={pdfSelectionMode === 'text'}
                title="Select PDF text and click links"
                className={`flex h-6 items-center gap-1 rounded px-2 text-2xs font-medium transition-colors focus-ring ${pdfSelectionMode === 'text' ? 'bg-panvas-bg-primary text-panvas-text-primary shadow-sm' : 'text-panvas-text-tertiary hover:text-panvas-text-secondary'}`}
              >
                <MousePointer2 size={12} aria-hidden="true" /> Text
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                onPdfSelectionModeChange?.('lasso');
                engine.tools.setSelectionShape('freeform');
              }}
              aria-pressed={(surfaceKind !== 'pdf' || pdfSelectionMode === 'lasso') && (toolState.selectionShape ?? 'freeform') === 'freeform'}
              title="Freeform lasso (hold Shift while dragging a rectangle for a square)"
              className={`flex h-6 items-center gap-1 rounded px-2 text-2xs font-medium transition-colors focus-ring ${(surfaceKind !== 'pdf' || pdfSelectionMode === 'lasso') && (toolState.selectionShape ?? 'freeform') === 'freeform' ? 'bg-panvas-bg-primary text-panvas-text-primary shadow-sm' : 'text-panvas-text-tertiary hover:text-panvas-text-secondary'}`}
            >
              <LassoSelect size={12} aria-hidden="true" /> Freeform
            </button>
            <button
              type="button"
              onClick={() => {
                onPdfSelectionModeChange?.('lasso');
                engine.tools.setSelectionShape('rectangle');
              }}
              aria-pressed={(surfaceKind !== 'pdf' || pdfSelectionMode === 'lasso') && toolState.selectionShape === 'rectangle'}
              title="Rectangular selection — hold Shift for a square"
              className={`flex h-6 items-center gap-1 rounded px-2 text-2xs font-medium transition-colors focus-ring ${(surfaceKind !== 'pdf' || pdfSelectionMode === 'lasso') && toolState.selectionShape === 'rectangle' ? 'bg-panvas-bg-primary text-panvas-text-primary shadow-sm' : 'text-panvas-text-tertiary hover:text-panvas-text-secondary'}`}
            >
              <Square size={12} aria-hidden="true" /> Rectangle
            </button>
          </div>
          <span>
            {surfaceKind === 'pdf' && pdfSelectionMode === 'text'
              ? 'Drag text to highlight, or click links'
              : toolState.selectionShape === 'rectangle'
              ? 'Drag a rectangle around content'
              : 'Click an object, or drag a freeform boundary'}
          </span>
        </div>
      )}

      {/* Contextual rich-text surface belongs exclusively to Text mode. A selected
          text object may remain selected when switching tools, but its formatter must
          yield to the active pen/pencil presets instead of stacking over them. */}
      <TextFormattingStrip editor={editor} engine={engine} enabled={activeTool === 'text'} />

      {hasSelectedStrokes && (
        <div
          className={`panvas-floating-surface pointer-events-auto absolute left-1/2 top-full flex -translate-x-1/2 items-center gap-1 whitespace-nowrap p-1 ${showInlineWritingPresets || showHandwritingSettings || showSelectionGuide ? 'mt-14 max-[599px]:mt-12' : 'mt-2'}`}
        >
          <button
            type="button"
            onClick={() => (onTidyHandwriting ? onTidyHandwriting() : engine.selection.tidySelectedHandwriting())}
            className="flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium text-panvas-text-primary hover:bg-panvas-bg-hover focus-ring max-[599px]:py-1 max-[599px]:text-2xs"
            title="Gently straighten & smooth selected handwriting strokes"
          >
            <Wand2 size={14} className="text-panvas-text-secondary" aria-hidden="true" />
            Tidy
          </button>
          {(onConvertHandwriting || onConvertHandwritingToMath) && <div className="h-4 w-px bg-panvas-border-subtle" aria-hidden="true" />}
          {onConvertHandwriting && (
            <button
              type="button"
              onClick={onConvertHandwriting}
              className="flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium text-panvas-text-primary hover:bg-panvas-bg-hover focus-ring max-[599px]:py-1 max-[599px]:text-2xs"
              title="Convert selected handwriting to text"
            >
              <Languages size={14} className="text-panvas-accent-blue" aria-hidden="true" />
              Convert to Text
            </button>
          )}
          {onConvertHandwriting && onConvertHandwritingToMath && <div className="h-4 w-px bg-panvas-border-subtle" aria-hidden="true" />}
          {onConvertHandwritingToMath && (
            <button
              type="button"
              onClick={onConvertHandwritingToMath}
              className="flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium text-panvas-text-primary hover:bg-panvas-bg-hover focus-ring max-[599px]:py-1 max-[599px]:text-2xs"
              title="Convert selected handwriting to math equation"
            >
              <Sigma size={14} className="text-panvas-accent-purple" aria-hidden="true" />
              Convert to Math
            </button>
          )}
        </div>
      )}

      {inMobileDock && dockHidden && createPortal(
        <button
          type="button"
          className="panvas-mobile-dock-reveal focus-ring"
          aria-label="Show tools"
          title="Show tools"
          onClick={revealMobileDock}
        >
          <ChevronUp size={16} />
        </button>,
        document.body,
      )}
    </div>
  );
};

function FormatMenuTrigger({ editor, engine }: { editor: Editor | null, engine: NotebookEngine }) {
  const [showSlashMenu, setShowSlashMenu] = useState(false);
  const anchorRef = useRef<HTMLButtonElement>(null);
  const sessionEditorRef = useRef<Editor | null>(null);
  const sessionSelectionRef = useRef<FormattingSelection | null>(null);

  const resolvedEditor = resolveFormattingEditor(editor, engine);
  const commandEditor = showSlashMenu && isUsableFormattingEditor(sessionEditorRef.current)
    ? sessionEditorRef.current
    : resolvedEditor;
  useEffect(() => {
    if (!showSlashMenu || !commandEditor) return;
    const map = ({ transaction }: { transaction: import('@tiptap/pm/state').Transaction }) => { sessionSelectionRef.current = mapFormattingSelection(sessionSelectionRef.current, transaction); };
    commandEditor.on('transaction', map);
    return () => { commandEditor.off('transaction', map); };
  }, [showSlashMenu, commandEditor]);

  const ensureSession = () => {
    const target = resolveFormattingEditor(editor, engine);
    sessionEditorRef.current = target;
    sessionSelectionRef.current = target ? captureFormattingSelection(target) : null;
    return target;
  };
  const closeFormattingMenu = () => { setShowSlashMenu(false); sessionEditorRef.current = null; sessionSelectionRef.current = null; };
  const applyTextCommand = (commandFn: (chain: any) => any) => {
    const targetEditor = isUsableFormattingEditor(sessionEditorRef.current) ? sessionEditorRef.current : ensureSession();
    if (targetEditor) sessionSelectionRef.current = runFormattingCommand(targetEditor, sessionSelectionRef.current, commandFn);
  };

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => { if (showSlashMenu) closeFormattingMenu(); else { ensureSession(); setShowSlashMenu(true); } }}
        className={`flex h-10 items-center justify-center p-1.5 rounded-lg transition-colors ${
          showSlashMenu ? 'bg-panvas-bg-hover text-panvas-text-primary' : 'text-panvas-text-secondary hover:text-panvas-text-primary hover:bg-panvas-bg-hover'
        }`}
        title="Text Formatting"
      >
        <span className="text-xs font-semibold px-1">Aa</span>
      </button>

      <OverlayManager isOpen={showSlashMenu} onClose={closeFormattingMenu} anchorRef={anchorRef} placement="bottom-start" exclusiveGroup="documentation">
        <div
          className="w-[288px] rounded-xl bg-panvas-bg-primary border border-panvas-border-strong shadow-2xl overflow-y-auto max-h-[min(400px,calc(100dvh-8rem))] py-2 max-[599px]:w-[min(17rem,calc(100vw-1.5rem))]"
          onMouseDown={(event) => event.stopPropagation()}
        >
          <TextFormatMenuContent engine={engine} commandEditor={commandEditor} applyTextCommand={applyTextCommand} onDismiss={closeFormattingMenu} />
        </div>
      </OverlayManager>
    </>
  );
}

/**
 * The one full text-formatting surface, shared by the toolbar's Aa trigger
 * and the contextual text-formatting strip. Every control runs through the
 * session command runner, so formatting applies to the live caret or the
 * retained selected range — never the whole object.
 */
function TextFormatMenuContent({ engine, commandEditor, applyTextCommand, onDismiss }: {
  engine: NotebookEngine;
  commandEditor: Editor | null;
  applyTextCommand: (command: FormattingCommand) => void;
  onDismiss: () => void;
}) {
  const [section, setSection] = useState<DocumentationSection>('text');
  const [fontOpen, setFontOpen] = useState(false);
  const panelId = React.useId();
  return (
    <>
      <DocumentationTabs value={section} onChange={value => { setSection(value); setFontOpen(false); }} panelId={panelId} includeText table={commandEditor?.isActive('table') ?? false} />
      <div role="tabpanel" id={panelId} aria-labelledby={`${panelId}-${section}`} data-document-editor={commandEditor && !commandEditor.isDestroyed ? commandEditor.view.dom.closest<HTMLElement>('[data-document-body],[data-text-object-id]')?.dataset.documentBody ?? commandEditor.view.dom.closest<HTMLElement>('[data-text-object-id]')?.dataset.textObjectId : undefined}>
      {section === 'text' ? <>
      {fontOpen ? <button type="button" className="mx-3 mb-1 min-h-7 text-xs text-panvas-text-secondary hover:text-panvas-text-primary focus-ring" onMouseDown={event => event.preventDefault()} onClick={() => setFontOpen(false)}>Typography</button> : <div className="flex justify-end px-3 mb-1">
        <ToolButton icon={<Code2 size={16} />} active={commandEditor?.isActive('code') ?? false} onClick={() => applyTextCommand(c => c.toggleCode())} tooltip="Inline code" />
      </div>}

      {!fontOpen && <div className="px-3 mb-1 text-2xs font-medium text-panvas-text-secondary">Typography</div>}
      <div className="px-2 mb-2 grid grid-cols-2 gap-2">
        <div className="col-span-2 flex gap-2">
          <TextFontPicker
            presentation="inline" open={fontOpen} onOpenChange={setFontOpen}
            value={commandEditor?.getAttributes('textStyle').fontFamily || engine.texts.getDefaultFontFamily()}
            onChange={font => {
              if (commandEditor && (!commandEditor.state.selection.empty || commandEditor.view.dom.closest('[data-document-body]'))) {
                engine.texts.setDefaultFontFamily(font);
                applyTextCommand(c => c.setFontFamily(font || 'Inter, sans-serif'));
              } else applyNotebookTextFont(engine, font, commandEditor);
            }}
          />
          {!fontOpen && <input type="number" min="8" max="384" step="1" key={commandEditor?.getAttributes('textStyle').fontSize || 'auto'}
            aria-label="Font size"
            className="h-8 w-16 rounded-md border border-panvas-border-default bg-panvas-bg-primary px-2 text-xs text-panvas-text-primary focus-ring"
            defaultValue={parseFloat(commandEditor?.getAttributes('textStyle').fontSize || '16')}
            onBlur={event => {
              const value = event.target.value;
              if (!value) applyTextCommand(c => c.unsetFontSize());
              else if (event.target.validity.valid && Number(value) !== parseFloat(commandEditor?.getAttributes('textStyle').fontSize || '16')) applyTextCommand(c => c.setFontSize(`${value}px`));
            }}
            onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur(); commandEditor?.view.focus(); } }}
          />}
        </div>
      </div>

      {!fontOpen && <div className="mx-3 mb-2 grid gap-1 text-xs">
        {hasLowContrastFormatting(commandEditor) && <p role="status" className="px-2 py-1 text-panvas-text-secondary">Low contrast. Clear the highlight or reset the text color for readability.</p>}
        <button type="button" className="min-h-8 rounded px-2 text-left text-panvas-text-primary hover:bg-panvas-bg-hover focus-ring" onMouseDown={event => event.preventDefault()} onClick={() => applyTextCommand(c => c.unsetColor())}>Reset text color</button>
        <button type="button" title="Remove inline styling; keep headings, links and block colors" className="min-h-8 rounded px-2 text-left text-panvas-text-primary hover:bg-panvas-bg-hover focus-ring" onMouseDown={event => event.preventDefault()} onClick={() => applyTextCommand(c => c.unsetBold().unsetItalic().unsetUnderline().unsetStrike().unsetCode().unsetColor().unsetHighlight().unsetFontFamily().unsetFontSize())}>Reset text formatting</button>
      </div>}

      {!fontOpen && <><div className="px-3 mb-1 mt-1 text-2xs font-medium text-panvas-text-secondary">Alignment</div>
      <div className="flex justify-center gap-1 px-2 mb-2">
        <ToolButton icon={<AlignLeft size={16} />} active={commandEditor?.isActive({ textAlign: 'left' }) ?? false} onClick={() => applyTextCommand(c => c.setTextAlign('left'))} tooltip="Align Left" />
        <ToolButton icon={<AlignCenter size={16} />} active={commandEditor?.isActive({ textAlign: 'center' }) ?? false} onClick={() => applyTextCommand(c => c.setTextAlign('center'))} tooltip="Align Center" />
        <ToolButton icon={<AlignRight size={16} />} active={commandEditor?.isActive({ textAlign: 'right' }) ?? false} onClick={() => applyTextCommand(c => c.setTextAlign('right'))} tooltip="Align Right" />
        <ToolButton icon={<AlignJustify size={16} />} active={commandEditor?.isActive({ textAlign: 'justify' }) ?? false} onClick={() => applyTextCommand(c => c.setTextAlign('justify'))} tooltip="Justify" />
      </div></>}

      </> : section === 'paragraph' ? <div className="px-3 pb-2">
        <div className="mb-2 text-xs font-medium text-panvas-text-secondary">Headings</div>
        <div className="mb-3 flex gap-1">
          <ToolButton icon={<span className="font-bold">H1</span>} active={commandEditor?.isActive('heading', { level: 1 }) ?? false} onClick={() => applyTextCommand(c => c.toggleHeading({ level: 1 }))} tooltip="Heading 1" />
          <ToolButton icon={<span className="font-bold">H2</span>} active={commandEditor?.isActive('heading', { level: 2 }) ?? false} onClick={() => applyTextCommand(c => c.toggleHeading({ level: 2 }))} tooltip="Heading 2" />
          <ToolButton icon={<span className="font-bold">H3</span>} active={commandEditor?.isActive('heading', { level: 3 }) ?? false} onClick={() => applyTextCommand(c => c.toggleHeading({ level: 3 }))} tooltip="Heading 3" />
        </div>
        <div className="mb-2 text-xs font-medium text-panvas-text-secondary">Lists and blocks</div>
        <div className="flex gap-1">
          {([['bulletList', List, 'toggleBulletList', 'Bullet List'], ['orderedList', ListOrdered, 'toggleOrderedList', 'Numbered List'], ['taskList', ListChecks, 'toggleTaskList', 'Checklist'], ['blockquote', Quote, 'toggleBlockquote', 'Quote'], ['codeBlock', Code2, 'toggleCodeBlock', 'Code Block']] as const).map(([n, Icon, fn, tip]) => (
            <ToolButton key={n} icon={<Icon size={16} />} active={commandEditor?.isActive(n) ?? false} onClick={() => applyTextCommand(c => (c as any)[fn]())} tooltip={tip} />
          ))}
        </div>
      </div> : <DocumentationControls editor={commandEditor} section={section} onDismiss={onDismiss} />}
      </div>
    </>
  );
}

/**
 * The main toolbar owns this stationary secondary row while Text is active.
 * Only formatting state follows the editor; Aa and palettes anchor to buttons.
 * Retain the editor's native selection while their inputs take focus.
 */
function TextFormattingStrip({ editor, engine, enabled }: { editor: Editor | null; engine: NotebookEngine; enabled: boolean }) {
  useProExtensionRegistry();
  const hasProFlashcards = hasProFeature('flashcards');
  const resolvedEditor = enabled ? resolveFormattingEditor(editor, engine) : null;
  const textHighlighter = useTextHighlightMode(engine, enabled);
  const [openMenu, setOpenMenu] = useState<'aa' | 'textStyle' | 'highlight' | 'spacing' | null>(null);
  const menuAnchorRef = useRef<HTMLButtonElement>(null);
  const textColorRef = useRef<HTMLButtonElement>(null);
  const highlightRef = useRef<HTMLButtonElement>(null);
  const spacingRef = useRef<HTMLButtonElement>(null);
  const sessionSelectionRef = useRef<FormattingSelection | null>(null);
  const [, refreshOnFormattingChange] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const refresh = () => refreshOnFormattingChange(value => value + 1);
    const unsubSelection = engine.selection.subscribe(refresh);
    const onFocusText = () => requestAnimationFrame(refresh);
    document.addEventListener('panvas:focus-text', onFocusText);
    return () => {
      unsubSelection();
      document.removeEventListener('panvas:focus-text', onFocusText);
    };
  }, [engine, enabled]);
  useEffect(() => {
    if (!enabled || !resolvedEditor) return;
    sessionSelectionRef.current = captureFormattingSelection(resolvedEditor);
    const signature = () => JSON.stringify([
      ...['bold', 'italic', 'underline', 'strike', 'code', 'link', 'table', 'blockMath', 'inlineMath', 'bulletList', 'orderedList', 'taskList', 'blockquote', 'codeBlock'].map(mark => resolvedEditor.isActive(mark)),
      ...[1, 2, 3].map(level => resolvedEditor.isActive('heading', { level })),
      resolvedEditor.getAttributes('textStyle'), resolvedEditor.getAttributes('highlight'),
      formattingColorIsMixed(resolvedEditor, 'textStyle'), formattingColorIsMixed(resolvedEditor, 'highlight'),
      ...['left', 'center', 'right', 'justify'].map(textAlign => resolvedEditor.isActive({ textAlign })), resolvedEditor.isEditable, resolvedEditor.isInitialized,
    ]);
    let previous = signature();
    const update = ({ transaction }: { transaction: import('@tiptap/pm/state').Transaction }) => {
      if (transaction.selectionSet || transaction.docChanged) {
        sessionSelectionRef.current = captureFormattingSelection(resolvedEditor);
      } else {
        sessionSelectionRef.current = mapFormattingSelection(sessionSelectionRef.current, transaction);
      }
      if (!transaction.docChanged && !transaction.selectionSet && !transaction.storedMarksSet) return;
      const next = signature();
      if (next !== previous) { previous = next; refreshOnFormattingChange(value => value + 1); }
    };
    const onFocusOrSel = () => {
      sessionSelectionRef.current = captureFormattingSelection(resolvedEditor);
      refreshOnFormattingChange(value => value + 1);
    };
    const onStyleChanged = () => refreshOnFormattingChange(value => value + 1);
    resolvedEditor.on('transaction', update);
    resolvedEditor.on('focus', onFocusOrSel);
    resolvedEditor.on('selectionUpdate', onFocusOrSel);
    document.addEventListener('panvas:text-style-changed', onStyleChanged);
    return () => {
      resolvedEditor.off('transaction', update);
      resolvedEditor.off('focus', onFocusOrSel);
      resolvedEditor.off('selectionUpdate', onFocusOrSel);
      document.removeEventListener('panvas:text-style-changed', onStyleChanged);
    };
  }, [enabled, resolvedEditor]);
  useEffect(() => { setOpenMenu(null); sessionSelectionRef.current = resolvedEditor ? captureFormattingSelection(resolvedEditor) : null; }, [resolvedEditor, enabled]);
  // Mount the existing row when Text mode starts, before the first mouse drag.
  // Mounting it on editor focus moves the paper under the pointer mid-selection.
  if (!enabled) return null;
  const canFormat = Boolean(resolvedEditor?.isInitialized && resolvedEditor.isEditable && resolvedEditor.view.dom.isConnected);
  const active = (mark: string | { textAlign: string }) => canFormat && Boolean(resolvedEditor?.isActive(mark as any));
  const restoreFocus = () => { if (resolvedEditor && !resolvedEditor.isDestroyed && resolvedEditor.isEditable) resolvedEditor.view.focus(); };
  const open = (menu: 'aa' | 'textStyle' | 'highlight' | 'spacing') => {
    if (menu !== 'highlight' && (!canFormat || !resolvedEditor)) return;
    textHighlighter.disarm();
    sessionSelectionRef.current = canFormat && resolvedEditor ? captureFormattingSelection(resolvedEditor) : null;
    setOpenMenu(previous => previous === menu ? null : menu);
  };
  const apply = (command: FormattingCommand) => {
    if (!canFormat || !resolvedEditor) return;
    const targetSelection = !resolvedEditor.state.selection.empty
      ? captureFormattingSelection(resolvedEditor)
      : sessionSelectionRef.current;
    sessionSelectionRef.current = runFormattingCommand(resolvedEditor, targetSelection, command);
    refreshOnFormattingChange(value => value + 1);
  };
  const colorButton = 'flex h-9 w-[34px] shrink-0 flex-col items-center justify-center gap-0.5 rounded-lg text-panvas-text-secondary hover:bg-panvas-bg-hover focus-ring';
  const textColor = canFormat ? resolvedEditor?.getAttributes('textStyle').color : undefined;
  const highlight = canFormat ? resolvedEditor?.getAttributes('highlight').color : undefined;
  const currentFontSizeRaw = canFormat ? parseFloat(resolvedEditor?.getAttributes('textStyle').fontSize || '14') : 14;
  const currentFontSize = Number.isFinite(currentFontSizeRaw) ? Math.round(currentFontSizeRaw) : 14;
  const stepFontSize = (delta: number) => {
    const nextSize = Math.max(8, Math.min(384, currentFontSize + delta));
    apply(c => c.setFontSize(`${nextSize}px`));
  };
  const targetTextObj = (() => {
    const selectedIds = new Set(engine.selection.getSelectedElements().filter(e => e.type === 'text').map(e => e.id));
    const foundSelected = engine.texts.getTexts().find(t => selectedIds.has(t.id));
    if (foundSelected) return foundSelected;
    if (resolvedEditor) return engine.texts.getTexts().find(t => engine.texts.getEditor(t.id) === resolvedEditor) ?? null;
    return null;
  })();
  const activeLineHeight = clampTextLineHeight(targetTextObj?.lineHeight ?? DEFAULT_TEXT_LINE_HEIGHT);
  const activeParaSpacing = clampTextParagraphSpacing(targetTextObj?.paragraphSpacing ?? DEFAULT_TEXT_PARAGRAPH_SPACING);
  const hasTextRange = canFormat && resolvedEditor && !resolvedEditor.state.selection.empty;
  const paletteHighlight = hasTextRange ? highlight : textHighlighter.color;
  const displayedHighlight = textHighlighter.armed ? textHighlighter.color : active('highlight') ? formattingColorValue(highlight, '#fff4b8') : null;
  const chooseHighlight = (color: string | null) => {
    // Choosing a color at a cursor arms the gesture, without setting a typing mark.
    const range = sessionSelectionRef.current;
    if (range && range.from !== range.to) apply(c => color === null ? c.unsetHighlight() : c.setHighlight({ color }));
    textHighlighter.arm(color);
    restoreFocus();
  };
  return <div role="toolbar" aria-label="Text formatting" data-floating-text-toolbar="true" onPointerDown={e => e.stopPropagation()} onMouseDown={e => { if (!(e.target instanceof HTMLInputElement)) e.preventDefault(); }} className="panvas-text-formatting-strip panvas-floating-surface pointer-events-auto flex max-w-full flex-wrap items-center justify-center gap-0.5 px-1.5 py-0.5">
    <ToolButton disabled={!canFormat} icon={<Bold size={15} />} active={active('bold')} onClick={() => apply(c => c.toggleBold())} tooltip="Bold (Ctrl+B)" />
    <ToolButton disabled={!canFormat} icon={<Italic size={15} />} active={active('italic')} onClick={() => apply(c => c.toggleItalic())} tooltip="Italic (Ctrl+I)" />
    <ToolButton disabled={!canFormat} icon={<Underline size={15} />} active={active('underline')} onClick={() => apply(c => c.toggleUnderline())} tooltip="Underline (Ctrl+U)" />
    <ToolButton disabled={!canFormat} icon={<Strikethrough size={15} />} active={active('strike')} onClick={() => apply(c => c.toggleStrike())} tooltip="Strikethrough" />
    <ToolButton disabled={!canFormat} icon={<List size={15} />} active={active('bulletList')} onClick={() => apply(c => c.toggleBulletList())} tooltip="Bullet list" />
    <ToolButton disabled={!canFormat} icon={<Link2 size={15} />} active={active('link')} onClick={() => { if (canFormat && resolvedEditor) requestDocumentationLink(resolvedEditor); }} tooltip="Edit link (Ctrl+K)" />
    <div aria-hidden="true" className="mx-0.5 h-6 w-px bg-panvas-border-subtle" />
    <div className="flex items-center gap-0.5" role="group" aria-label="Font size controls">
      <button disabled={!canFormat} type="button" aria-label="Decrease font size" title="Decrease font size" className="flex h-8 w-7 items-center justify-center rounded-md text-panvas-text-secondary hover:bg-panvas-bg-hover hover:text-panvas-text-primary focus-ring disabled:opacity-40" onMouseDown={e => e.preventDefault()} onClick={() => stepFontSize(-2)}><Minus size={13} /></button>
      <span className="min-w-[26px] text-center text-xs font-medium tabular-nums text-panvas-text-primary select-none" data-testid="text-font-size-value">{currentFontSize}</span>
      <button disabled={!canFormat} type="button" aria-label="Increase font size" title="Increase font size" className="flex h-8 w-7 items-center justify-center rounded-md text-panvas-text-secondary hover:bg-panvas-bg-hover hover:text-panvas-text-primary focus-ring disabled:opacity-40" onMouseDown={e => e.preventDefault()} onClick={() => stepFontSize(2)}><Plus size={13} /></button>
    </div>
    <div aria-hidden="true" className="mx-0.5 h-6 w-px bg-panvas-border-subtle" />
    <ToolButton disabled={!canFormat} icon={<AlignLeft size={15} />} active={active({ textAlign: 'left' })} onClick={() => apply(c => c.setTextAlign('left'))} tooltip="Align left" />
    <ToolButton disabled={!canFormat} icon={<AlignCenter size={15} />} active={active({ textAlign: 'center' })} onClick={() => apply(c => c.setTextAlign('center'))} tooltip="Align center" />
    <ToolButton disabled={!canFormat} icon={<AlignRight size={15} />} active={active({ textAlign: 'right' })} onClick={() => apply(c => c.setTextAlign('right'))} tooltip="Align right" />
    <ToolButton disabled={!canFormat} icon={<AlignJustify size={15} />} active={active({ textAlign: 'justify' })} onClick={() => apply(c => c.setTextAlign('justify'))} tooltip="Justify" />
    <div aria-hidden="true" className="mx-0.5 h-6 w-px bg-panvas-border-subtle" />
    <button disabled={!canFormat} ref={spacingRef} type="button" aria-label="Line and paragraph spacing" title={`Line spacing (${activeLineHeight.toFixed(2)})`} aria-haspopup="dialog" aria-expanded={openMenu === 'spacing'} className={`${colorButton} w-auto px-1.5 flex-row gap-1 text-2xs font-medium tabular-nums`} onMouseDown={event => event.preventDefault()} onClick={() => open('spacing')}>
      <ArrowUpDown size={13} /><span>{activeLineHeight.toFixed(2).replace(/\.00$/, '')}</span>
    </button>
    <button disabled={!canFormat} ref={textColorRef} type="button" aria-label="Text color" title={formattingColorIsMixed(resolvedEditor, 'textStyle') ? 'Text color (mixed)' : 'Text color'} aria-haspopup="menu" aria-expanded={openMenu === 'textStyle'} className={colorButton} onMouseDown={event => event.preventDefault()} onClick={() => open('textStyle')}>
      <Type size={15} /><span aria-hidden="true" className="h-0.5 w-4 rounded" style={{ backgroundColor: formattingColorValue(textColor, '#20242a') }} />
    </button>
    <button ref={highlightRef} type="button" aria-label="Highlight color" aria-pressed={textHighlighter.armed} title={textHighlighter.armed ? `Text highlighter active — drag to ${textHighlighter.color === null ? 'remove highlights' : 'highlight'}; click or Esc to exit` : formattingColorIsMixed(resolvedEditor, 'highlight') ? 'Highlight color (mixed)' : 'Highlight color'} aria-haspopup="menu" aria-expanded={openMenu === 'highlight'} className={`${colorButton} ${textHighlighter.armed ? 'bg-panvas-accent-blue/10 text-panvas-accent-blue font-bold shadow-sm ring-1 ring-panvas-accent-blue/50' : ''}`} onMouseDown={event => event.preventDefault()} onClick={() => open('highlight')}>
      <Highlighter size={15} /><span aria-hidden="true" className={`h-1 w-4 rounded ${displayedHighlight === null ? 'panvas-transparent-swatch' : ''}`} style={displayedHighlight === null ? undefined : { backgroundColor: displayedHighlight }} />
    </button>
    <button disabled={!canFormat} ref={menuAnchorRef} type="button" aria-label="More text formatting" title="More text formatting" aria-haspopup="dialog" aria-expanded={openMenu === 'aa'} className={`${colorButton} text-xs font-semibold`} onMouseDown={event => event.preventDefault()} onClick={() => open('aa')}>Aa</button>
    {hasProFlashcards && (
      <>
        <div aria-hidden="true" className="mx-0.5 h-6 w-px bg-panvas-border-subtle" />
        <button
          type="button"
          aria-label="Create flashcard from selected text"
          title="Create flashcard from selected text"
          className={colorButton}
          onMouseDown={event => event.preventDefault()}
          onClick={() => {
            let selectedText = '';
            if (resolvedEditor && !resolvedEditor.isDestroyed && !resolvedEditor.state.selection.empty) {
              const { from, to } = resolvedEditor.state.selection;
              selectedText = resolvedEditor.state.doc.textBetween(from, to, ' ').trim();
            }
            if (!selectedText && typeof window !== 'undefined') {
              selectedText = window.getSelection()?.toString().trim() ?? '';
            }
            const { activeNotebookId, activePageId } = useWorkspaceStore.getState();
            window.dispatchEvent(new CustomEvent('panvas:create-flashcard', {
              detail: {
                front: selectedText || undefined,
                notebookId: activeNotebookId ?? undefined,
                pageId: activePageId ?? undefined,
              },
            }));
          }}
        >
          <Layers size={15} />
        </button>
      </>
    )}
    <OverlayManager isOpen={openMenu === 'spacing'} onClose={() => setOpenMenu(null)} onEscape={restoreFocus} anchorRef={spacingRef} placement="bottom-end" exclusiveGroup="documentation">
      <div role="dialog" aria-label="Line and paragraph spacing" className="w-[224px] rounded-xl border border-panvas-border-strong bg-panvas-bg-primary p-3 shadow-xl space-y-2.5" onPointerDown={e => e.stopPropagation()} onMouseDown={e => { e.stopPropagation(); if (!(e.target instanceof HTMLInputElement)) e.preventDefault(); }}>
        <div>
          <div className="mb-1.5 flex items-center justify-between text-2xs font-medium text-panvas-text-secondary">
            <span>Line spacing</span>
            <span className="tabular-nums text-panvas-text-primary">{activeLineHeight.toFixed(2)}</span>
          </div>
          <div className="grid grid-cols-5 gap-1">
            {TEXT_LINE_HEIGHT_PRESETS.map(preset => (
              <button
                key={preset}
                type="button"
                aria-pressed={Math.abs(activeLineHeight - preset) < 0.01}
                onMouseDown={e => e.preventDefault()}
                onClick={() => applyNotebookTextSpacing(engine, { lineHeight: preset }, resolvedEditor)}
                className={`rounded-md border px-1 py-1 text-2xs tabular-nums transition-colors ${Math.abs(activeLineHeight - preset) < 0.01 ? 'border-panvas-accent-blue bg-panvas-accent-blue/12 text-panvas-accent-blue font-semibold' : 'border-panvas-border-subtle bg-panvas-bg-secondary text-panvas-text-secondary hover:bg-panvas-bg-hover'}`}
              >
                {preset}
              </button>
            ))}
          </div>
          <div className="mt-1.5 flex items-center gap-1.5">
            <label className="text-2xs text-panvas-text-tertiary">Custom</label>
            <input
              type="number"
              min={0.9}
              max={3.0}
              step={0.05}
              aria-label="Custom line spacing"
              defaultValue={activeLineHeight}
              key={`lh-${activeLineHeight}`}
              onBlur={e => {
                const v = Number.parseFloat(e.target.value);
                if (Number.isFinite(v)) applyNotebookTextSpacing(engine, { lineHeight: v }, resolvedEditor);
              }}
              onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); restoreFocus(); } }}
              className="h-7 w-20 rounded-md border border-panvas-border-default bg-panvas-bg-secondary px-2 text-xs tabular-nums text-panvas-text-primary focus-ring"
            />
          </div>
        </div>
        <div className="border-t border-panvas-border-subtle pt-2">
          <div className="mb-1 flex items-center justify-between text-2xs font-medium text-panvas-text-secondary">
            <span>Paragraph gap</span>
            <span className="tabular-nums text-panvas-text-primary">{activeParaSpacing.toFixed(2)}em</span>
          </div>
          <input
            type="range"
            min={0}
            max={1.5}
            step={0.05}
            aria-label="Paragraph spacing"
            value={activeParaSpacing}
            onChange={e => applyNotebookTextSpacing(engine, { paragraphSpacing: Number.parseFloat(e.target.value) }, resolvedEditor)}
            className="w-full h-1.5 rounded-full bg-panvas-border-default appearance-none cursor-pointer accent-panvas-accent-blue"
          />
        </div>
      </div>
    </OverlayManager>
    {openMenu === 'textStyle' && <TextColorPalette kind="textStyle" anchorRef={textColorRef} value={textColor} mixed={formattingColorIsMixed(resolvedEditor, 'textStyle')} noneSelected={!textColor} onChange={color => apply(c => color === null ? c.unsetColor() : c.setColor(color))} onClose={() => setOpenMenu(null)} onEscape={() => { setOpenMenu(null); restoreFocus(); }} />}
    {openMenu === 'highlight' && <TextColorPalette kind="highlight" anchorRef={highlightRef} value={paletteHighlight ?? undefined} mixed={formattingColorIsMixed(resolvedEditor, 'highlight')} noneSelected={paletteHighlight == null} onChange={chooseHighlight} onClose={() => setOpenMenu(null)} onEscape={() => { setOpenMenu(null); restoreFocus(); }} />}
    <OverlayManager isOpen={openMenu === 'aa'} onClose={() => setOpenMenu(null)} onEscape={restoreFocus} anchorRef={menuAnchorRef} placement="bottom-end" exclusiveGroup="documentation">
      <div role="dialog" aria-label="Text formatting options" className="w-[288px] rounded-xl border border-panvas-border-strong bg-panvas-bg-primary shadow-xl overflow-y-auto max-h-[min(400px,calc(100dvh-8rem))] py-2" onPointerDown={event => event.stopPropagation()} onMouseDown={event => { event.stopPropagation(); if (!(event.target instanceof HTMLInputElement)) event.preventDefault(); }}>
        <TextFormatMenuContent engine={engine} commandEditor={resolvedEditor} applyTextCommand={apply} onDismiss={() => { setOpenMenu(null); restoreFocus(); }} />
      </div>
    </OverlayManager>
  </div>;
}

function TogglePill({ on }: { on: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={`relative inline-block h-5 w-9 shrink-0 overflow-hidden rounded-full transition-colors ${on ? 'bg-panvas-accent-blue' : 'bg-panvas-border-default'}`}
    >
      <span
        className={`absolute left-0.5 top-0.5 h-4 w-4 rounded-full bg-white shadow-sm transition-transform duration-150 ease-out ${on ? 'translate-x-4' : 'translate-x-0'}`}
      />
    </span>
  );
}

function PopupHeader({ title, closeLabel, onClose, left }: { title: React.ReactNode; closeLabel: string; onClose: () => void; left?: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between px-4 py-3 border-b border-panvas-border-subtle bg-panvas-bg-secondary/50">
      <div className="flex items-center gap-2">{left}<span className="text-sm font-semibold text-panvas-text-primary">{title}</span></div>
      <button type="button" onClick={onClose} className="text-panvas-text-secondary hover:text-panvas-text-primary transition-colors focus-ring" aria-label={closeLabel} title={closeLabel}><X size={14} /></button>
    </div>
  );
}

function RangeField({ label, valueLabel, min, max, step, value, onChange, ariaLabel }: { label: string; valueLabel: string; min: number; max: number; step: number; value: number; onChange: (n: number) => void; ariaLabel?: string }) {
  return (
    <div>
      <div className="flex justify-between text-xs mb-1.5">
        <span className="text-panvas-text-secondary">{label}</span>
        <span className="text-panvas-text-tertiary">{valueLabel}</span>
      </div>
      <input type="range" min={min} max={max} step={step} value={value} aria-label={ariaLabel} onChange={e => onChange(parseFloat(e.target.value))} className="w-full h-1.5 rounded-full bg-panvas-border-default appearance-none cursor-pointer accent-panvas-accent-blue" />
    </div>
  );
}

function DrawingToolPopup({ toolName, settings, onUpdate, onClose, onOpenGestures, autoTidyHandwriting, onAutoTidyHandwritingChange }: {
  toolName: string;
  settings: ToolSettings;
  onUpdate: <K extends keyof ToolSettings>(key: K, value: ToolSettings[K]) => void;
  onClose: () => void;
  onOpenGestures: () => void;
  autoTidyHandwriting: boolean;
  onAutoTidyHandwritingChange: (enabled: boolean) => void;
}) {
  const toolLabel = toolName.charAt(0).toUpperCase() + toolName.slice(1);

  return (
    <section
      role="dialog"
      aria-label={`${toolLabel} settings`}
      className="flex w-[min(26.25rem,calc(100vw-1.5rem))] max-h-[min(42rem,var(--panvas-overlay-max-height,calc(100dvh-5rem)))] min-h-0 flex-col overflow-hidden rounded-2xl border border-panvas-border-strong bg-panvas-bg-primary text-panvas-text-primary shadow-2xl"
    >
      <div className="sticky top-0 z-10 shrink-0 bg-panvas-bg-primary/95 backdrop-blur-md">
        <PopupHeader
          title={`${toolLabel} Settings`}
          closeLabel={`Close ${toolLabel} settings`}
          onClose={onClose}
          left={isConfigurableToolName(toolName) && <span className="grid h-7 w-7 place-items-center rounded-lg border border-panvas-border-subtle bg-panvas-bg-primary text-panvas-text-primary"><WritingToolIcon tool={toolName} size={17} color={settings.color} active /></span>}
        />
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-1 gap-0 overflow-y-auto overscroll-contain sm:grid-cols-2">
        <div className="space-y-3 border-b border-panvas-border-subtle p-3.5 sm:border-b-0 sm:border-r">
          <div className="text-2xs font-semibold uppercase tracking-widest text-panvas-text-secondary">Stroke Style</div>

          {toolName === 'pen' && <div className="grid grid-cols-2 gap-1.5" role="group" aria-label="Pen nib">
            {([undefined, ...INK_FAMILIES] as const).map(family => <button key={family ?? 'legacy'} type="button" aria-pressed={settings.inkFamily === family} onClick={() => onUpdate('inkFamily', family)} className={`rounded-lg border px-2 py-1 text-left focus-ring ${settings.inkFamily === family ? 'border-panvas-accent-blue bg-panvas-bg-active' : 'border-panvas-border-subtle hover:bg-panvas-bg-hover'}`}>
              <NibPreview family={family} color={settings.color} />
              <span className="text-2xs capitalize">{family ?? 'Classic pen'}</span>
            </button>)}
          </div>}
          <RangeField label="Thickness" valueLabel={`${settings.thickness.toFixed(1)} mm`} min={0.5} max={20} step={0.1} value={settings.thickness} onChange={v => onUpdate('thickness', v)} />

          <div>
            <div className="mb-1.5 text-xs text-panvas-text-secondary">Stroke pattern</div>
            <div className="grid grid-cols-3 gap-1" role="group" aria-label="Stroke pattern">
              {(['solid', 'dashed', 'dotted'] as const).map(pattern => (
                <button
                  key={pattern}
                  type="button"
                  aria-pressed={settings.strokePattern === pattern}
                  onClick={() => onUpdate('strokePattern', pattern)}
                  className={`rounded-md border px-2 py-1.5 text-2xs capitalize transition-colors ${settings.strokePattern === pattern ? 'border-panvas-accent-blue/50 bg-panvas-accent-blue/10 text-panvas-accent-blue' : 'border-panvas-border-subtle bg-panvas-bg-secondary text-panvas-text-secondary hover:bg-panvas-bg-hover'}`}
                >{pattern}</button>
              ))}
            </div>
          </div>

          <RangeField label="Opacity" valueLabel={`${settings.opacity}%`} min={5} max={100} step={1} value={settings.opacity} onChange={v => onUpdate('opacity', v)} />
          <RangeField label="Stabilization" valueLabel={`${settings.stabilization}%`} min={0} max={100} step={1} value={settings.stabilization} onChange={v => onUpdate('stabilization', v)} />

          {/* Brush Preview */}
          <div className="rounded-lg bg-panvas-bg-secondary p-2.5 border border-panvas-border-subtle">
            <div className="text-2xs text-panvas-text-tertiary mb-1">Preview</div>
            {toolName === 'pen' && settings.inkFamily ? <NibPreview family={settings.inkFamily} color={settings.color} thickness={Math.min(settings.thickness, 10)} pattern={settings.strokePattern} opacity={settings.opacity / 100} pressure={settings.pressureSensitivity} /> : <svg className="w-full h-8" viewBox="0 0 200 32" fill="none">
              <path
                d="M4 24C30 4 55 28 90 14S140 6 196 20"
                stroke={settings.color}
                strokeWidth={Math.min(settings.thickness, 6)}
                strokeLinecap="round"
                strokeDasharray={settings.strokePattern === 'dashed' ? '12 8' : settings.strokePattern === 'dotted' ? '0.1 8' : undefined}
                opacity={settings.opacity / 100}
              />
            </svg>}
          </div>
        </div>

        {/* Right: Color & Pressure */}
        <div className="p-3 space-y-2.5">
          <ColorPaletteControl
            label={toolLabel}
            color={settings.color}
            onColor={color => onUpdate('color', color)}
          />

          {/* Pressure Sensitivity */}
          <div>
            <div className="text-2xs font-semibold uppercase tracking-widest text-panvas-text-secondary mb-1.5">Pressure Sensitivity</div>
            <button
              type="button"
              role="switch"
              aria-label="Pressure Sensitivity"
              aria-checked={settings.pressureSensitivity}
              onClick={() => onUpdate('pressureSensitivity', !settings.pressureSensitivity)}
              className={`w-full flex items-center justify-between rounded-lg px-3 py-1.5 text-left text-xs transition-colors border focus-ring ${
                settings.pressureSensitivity
                  ? 'bg-panvas-accent-blue/10 text-panvas-accent-blue border-panvas-accent-blue/30'
                  : 'bg-panvas-bg-secondary text-panvas-text-secondary border-panvas-border-subtle'
              }`}
            >
              <span>{settings.pressureSensitivity ? 'Enabled' : 'Disabled'}</span>
              <TogglePill on={settings.pressureSensitivity} />
            </button>
          </div>

          {/* Pressure Curve Preview */}
          <div className="rounded-lg bg-panvas-bg-secondary p-2 border border-panvas-border-subtle">
            <div className="text-2xs text-panvas-text-tertiary mb-0.5">Test Area</div>
            <svg className="w-full h-8" viewBox="0 0 180 40" fill="none">
              <path
                d="M8 32C40 28 60 8 90 12S140 30 172 10"
                stroke={settings.color}
                strokeWidth={settings.pressureSensitivity ? '2' : String(Math.min(settings.thickness, 4))}
                strokeLinecap="round"
                opacity={settings.opacity / 100}
              />
            </svg>
          </div>

          {(toolName === 'pen' || toolName === 'pencil') && (
            <>
              <button
                type="button"
                role="switch"
                aria-label="Auto-Tidy Handwriting"
                aria-checked={autoTidyHandwriting}
                onClick={() => onAutoTidyHandwritingChange(!autoTidyHandwriting)}
                className={`flex w-full items-center justify-between rounded-lg border px-3 py-2 text-left text-xs transition-colors focus-ring ${
                  autoTidyHandwriting
                    ? 'border-panvas-accent-blue/30 bg-panvas-accent-blue/10 text-panvas-accent-blue'
                    : 'border-panvas-border-subtle bg-panvas-bg-secondary text-panvas-text-primary hover:bg-panvas-bg-hover'
                }`}
              >
                <span className="pr-2">
                  <span className="flex items-center gap-1.5 font-medium">
                    <Wand2 size={14} strokeWidth={1.75} aria-hidden="true" />
                    Auto-Tidy Handwriting
                  </span>
                  <span className="mt-0.5 block text-2xs text-panvas-text-tertiary">
                    Gently straightens baseline &amp; smooths jitter in-place
                  </span>
                </span>
                <TogglePill on={autoTidyHandwriting} />
              </button>
              <button
                type="button"
                onClick={onOpenGestures}
                className="flex w-full items-center justify-between rounded-lg border border-panvas-border-strong bg-panvas-bg-secondary px-3 py-2 text-left text-xs text-panvas-text-primary transition-colors hover:bg-panvas-bg-hover focus-ring"
                aria-label="Open ink gesture settings"
              >
                <span className="flex items-center gap-2 font-medium"><Spline size={16} strokeWidth={1.8} className="text-panvas-text-secondary" aria-hidden="true" />Ink gestures</span>
                <span className="text-2xs text-panvas-text-tertiary">Scribble, select &amp; shapes</span>
              </button>
            </>
          )}

          {/* Legacy duplicated in-panel gesture controls were replaced by the shared GestureSettingsPopup. */}
          {/* <details className="group rounded-lg border border-panvas-border-subtle bg-panvas-bg-secondary/45">
            <summary className="cursor-pointer list-none px-3 py-2 text-2xs font-semibold uppercase tracking-widest text-panvas-text-secondary marker:hidden focus-ring">
              <span className="flex items-center justify-between">Ink gestures <span className="text-panvas-text-tertiary transition-transform group-open:rotate-45">+</span></span>
            </summary>
            <div className="border-t border-panvas-border-subtle p-2.5">
            {(toolName === 'pen' || toolName === 'pencil') && (
              <>
                <button
                  type="button"
                  aria-pressed={scribbleToErase}
                  onClick={() => onScribbleToEraseChange(!scribbleToErase)}
                  className={`w-full rounded-lg border px-3 py-2 text-left transition-colors ${
                    scribbleToErase
                      ? 'border-panvas-accent-blue/30 bg-panvas-accent-blue/10 text-panvas-accent-blue'
                      : 'border-panvas-border-subtle bg-panvas-bg-secondary text-panvas-text-secondary'
                  }`}
                >
                  <span className="flex items-center justify-between text-xs font-medium">
                    Scribble to erase
                    <span>{scribbleToErase ? 'On' : 'Off'}</span>
                  </span>
                  <span className="mt-1 block text-2xs leading-4 text-panvas-text-tertiary">
                    Scratch repeatedly across existing ink to remove it.
                  </span>
                </button>
                <button
                  type="button"
                  aria-pressed={circleToSelect}
                  onClick={() => onCircleToSelectChange(!circleToSelect)}
                  className={`mt-2 w-full rounded-lg border px-3 py-2 text-left transition-colors ${
                    circleToSelect
                      ? 'border-panvas-accent-blue/30 bg-panvas-accent-blue/10 text-panvas-accent-blue'
                      : 'border-panvas-border-subtle bg-panvas-bg-secondary text-panvas-text-secondary'
                  }`}
                >
                  <span className="flex items-center justify-between text-xs font-medium">
                    Circle to select
                    <span>{circleToSelect ? 'On' : 'Off'}</span>
                  </span>
                  <span className="mt-1 block text-2xs leading-4 text-panvas-text-tertiary">
                    Draw a closed loop around objects, then move or resize them.
                  </span>
                </button>
              </>
            )}
            <button
                type="button"
                aria-pressed={straightLineRecognition}
                onClick={() => onStraightLineRecognitionChange(!straightLineRecognition)}
                className={`w-full rounded-lg border px-3 py-2 text-left transition-colors ${
                  toolName === 'pen' || toolName === 'pencil' ? 'mt-2 ' : ''
                }${
                  straightLineRecognition
                    ? 'border-panvas-accent-blue/30 bg-panvas-accent-blue/10 text-panvas-accent-blue'
                    : 'border-panvas-border-subtle bg-panvas-bg-secondary text-panvas-text-secondary'
                }`}
              >
                <span className="flex items-center justify-between text-xs font-medium">
                  Straight-line recognition
                  <span>{straightLineRecognition ? 'On' : 'Off'}</span>
                </span>
                <span className="mt-1 block text-2xs leading-4 text-panvas-text-tertiary">
                  Cleans up only long, genuinely straight strokes.
                </span>
              </button>
            {straightLineRecognition && (
              <button
                  type="button"
                  aria-pressed={snapRecognizedLines}
                  onClick={() => onSnapRecognizedLinesChange(!snapRecognizedLines)}
                  className={`mt-2 w-full rounded-lg border px-3 py-2 text-left transition-colors ${
                    snapRecognizedLines
                      ? 'border-panvas-accent-blue/30 bg-panvas-accent-blue/10 text-panvas-accent-blue'
                      : 'border-panvas-border-subtle bg-panvas-bg-secondary text-panvas-text-secondary'
                  }`}
                >
                  <span className="flex items-center justify-between text-xs font-medium">
                    Snap angles
                    <span>{snapRecognizedLines ? 'On' : 'Off'}</span>
                  </span>
                  <span className="mt-1 block text-2xs leading-4 text-panvas-text-tertiary">
                    Snaps near-horizontal, vertical, and 45° lines within 4°.
                  </span>
              </button>
            )}
            {(toolName === 'pen' || toolName === 'pencil') && (
              <>
                <button
                  type="button"
                  aria-pressed={roughShapeRecognition}
                  onClick={() => onRoughShapeRecognitionChange(!roughShapeRecognition)}
                  className={`mt-2 w-full rounded-lg border px-3 py-2 text-left transition-colors ${
                    roughShapeRecognition
                      ? 'border-panvas-accent-blue/30 bg-panvas-accent-blue/10 text-panvas-accent-blue'
                      : 'border-panvas-border-subtle bg-panvas-bg-secondary text-panvas-text-secondary'
                  }`}
                >
                  <span className="flex items-center justify-between text-xs font-medium">
                    Shape recognition
                    <span>{roughShapeRecognition ? 'On' : 'Off'}</span>
                  </span>
                  <span className="mt-1 block text-2xs leading-4 text-panvas-text-tertiary">
                    Converts only deliberate closed circles, ellipses, and rectangles.
                  </span>
                </button>
                {roughShapeRecognition && (
                  <button
                    type="button"
                    aria-pressed={snapRecognizedShapes}
                    onClick={() => onSnapRecognizedShapesChange(!snapRecognizedShapes)}
                    className={`mt-2 w-full rounded-lg border px-3 py-2 text-left transition-colors ${
                      snapRecognizedShapes
                        ? 'border-panvas-accent-blue/30 bg-panvas-accent-blue/10 text-panvas-accent-blue'
                        : 'border-panvas-border-subtle bg-panvas-bg-secondary text-panvas-text-secondary'
                    }`}
                  >
                    <span className="flex items-center justify-between text-xs font-medium">
                      Snap circles &amp; squares
                      <span>{snapRecognizedShapes ? 'On' : 'Off'}</span>
                    </span>
                    <span className="mt-1 block text-2xs leading-4 text-panvas-text-tertiary">
                      Equalizes near-square shapes while preserving clear ellipses and rectangles.
                    </span>
                  </button>
                )}
              </>
            )}
            </div>
          </details> */}
        </div>
      </div>
    </section>
  );
}

function ColorPaletteControl({ label, color, onColor }: {
  label: string;
  color: string;
  onColor: (color: string) => void;
}) {
  return (
    <div>
      <div className="mb-2 flex items-center justify-between">
        <div className="text-2xs font-semibold uppercase tracking-widest text-panvas-text-secondary">Colors</div>
        <input
          aria-label={`${label} custom color`}
          type="color"
          value={color}
          onChange={event => onColor(event.target.value)}
          className="panvas-ink-palette h-6 w-6 cursor-pointer rounded border-0 p-0"
        />
      </div>
      <div className="panvas-ink-palette grid grid-cols-4 gap-2">
        {DEFAULT_COLORS.map(preset => (
          <button
            key={preset}
            type="button"
            onClick={() => onColor(preset)}
            className={`panvas-color-swatch relative inline-flex h-9 w-9 shrink-0 aspect-square items-center justify-center rounded-full border-2 transition-transform hover:scale-105 active:scale-95 focus-ring ${
              color.toLowerCase() === preset.toLowerCase()
                ? 'border-panvas-accent-blue bg-panvas-accent-blue/10 ring-2 ring-panvas-accent-blue/30'
                : 'border-transparent hover:border-panvas-border-default'
            }`}
            title={`${label} color ${preset}`}
            aria-label={`${label} color ${preset}`}
          >
            <span
              className="h-6 w-6 rounded-full border border-panvas-border-strong shadow-sm"
              style={{ backgroundColor: preset }}
            />
          </button>
        ))}
      </div>
    </div>
  );
}

function ColorPaletteDialog({ label, color, onColor, onClose }: {
  label: string;
  color: string;
  onColor: (color: string) => void;
  onClose: () => void;
}) {
  return (
    <section role="dialog" aria-label={`${label} palette`} className="w-52 rounded-2xl border border-panvas-border-strong bg-panvas-bg-primary text-panvas-text-primary shadow-2xl">
      <PopupHeader title={`${label} colors`} closeLabel={`Close ${label} palette`} onClose={onClose} />
      <div className="p-4">
        <ColorPaletteControl label={label} color={color} onColor={onColor} />
      </div>
    </section>
  );
}

function GestureSettingsPopup({ engine, toolState, onClose }: { engine: NotebookEngine; toolState: ToolState; onClose: () => void }) {
  const rows: Array<[React.ReactNode, string, boolean, (v: boolean) => void, boolean?]> = [
    [<Eraser size={15} />, 'Scribble to erase', toolState.scribbleToErase, v => engine.tools.setScribbleToErase(v)],
    [<LassoSelect size={15} />, 'Circle to select', toolState.circleToSelect, v => engine.tools.setCircleToSelect(v)],
    [<Minus size={16} />, 'Straight-line recognition', toolState.straightLineRecognition, v => engine.tools.setStraightLineRecognition(v)],
    [<ScanLine size={15} />, 'Snap line angles', toolState.snapRecognizedLines, v => engine.tools.setSnapRecognizedLines(v), !toolState.straightLineRecognition],
    [<Shapes size={15} />, 'Draw to shape', toolState.roughShapeRecognition, v => engine.tools.setRoughShapeRecognition(v)],
    [<CircleDot size={15} />, 'Snap circles and squares', toolState.snapRecognizedShapes, v => engine.tools.setSnapRecognizedShapes(v), !toolState.roughShapeRecognition],
  ];
  return (
    <section role="dialog" aria-label="Ink Gestures" className="w-[min(20rem,calc(100vw-1.5rem))] max-h-[min(30rem,calc(100vh-1.5rem))] overflow-y-auto rounded-2xl border border-panvas-border-strong bg-panvas-bg-primary text-panvas-text-primary shadow-2xl">
      <div className="flex items-center justify-between border-b border-panvas-border-subtle bg-panvas-bg-secondary/50 px-4 py-3">
        <div className="flex items-center gap-2.5"><span className="grid h-8 w-8 place-items-center rounded-lg border border-panvas-border-subtle bg-panvas-bg-primary"><Spline size={17} strokeWidth={1.8} aria-hidden="true" /></span><div><h2 className="text-sm font-semibold">Ink Gestures</h2><p className="mt-0.5 text-2xs text-panvas-text-tertiary">Optional recognition and ink shortcuts</p></div></div>
        <button type="button" onClick={onClose} className="panvas-icon-control focus-ring" aria-label="Close Ink Gestures"><X size={14} /></button>
      </div>
      <div className="space-y-2 p-3">
        {rows.map(([icon, label, enabled, onChange, disabled]) => <GestureToggle key={label} icon={icon} label={label} enabled={enabled} onChange={onChange} disabled={disabled} />)}
      </div>
    </section>
  );
}

function GestureToggle({ icon, label, enabled, disabled = false, onChange }: { icon: React.ReactNode; label: string; enabled: boolean; disabled?: boolean; onChange: (enabled: boolean) => void }) {
  return <button type="button" role="switch" aria-label={label} aria-checked={enabled} disabled={disabled} onClick={() => onChange(!enabled)} className="flex w-full items-center justify-between rounded-xl border border-panvas-border-subtle bg-panvas-bg-secondary px-3 py-2.5 text-left text-xs text-panvas-text-primary transition-colors hover:bg-panvas-bg-hover disabled:cursor-not-allowed disabled:opacity-50 focus-ring"><span className="flex items-center gap-2.5 font-medium"><span className="grid h-7 w-7 shrink-0 place-items-center rounded-lg border border-panvas-border-subtle bg-panvas-bg-primary text-panvas-text-secondary">{icon}</span>{label}</span><TogglePill on={enabled} /></button>;
}

function LaserPopup({ settings, onUpdate, onClose }: {
  settings: LaserSettings;
  onUpdate: <K extends keyof LaserSettings>(key: K, value: LaserSettings[K]) => void;
  onClose: () => void;
}) {
  return (
    <div
      role="dialog"
      aria-label="Laser Pointer Settings"
      className="w-[280px] rounded-2xl bg-panvas-bg-primary border border-panvas-border-strong shadow-2xl backdrop-blur-xl overflow-hidden text-panvas-text-primary"
    >
      <PopupHeader
        title="Laser Pointer"
        closeLabel="Close Laser Pointer settings"
        onClose={onClose}
        left={<span className="grid h-7 w-7 place-items-center rounded-lg border border-panvas-border-subtle bg-panvas-bg-primary text-[#ef4444]"><Crosshair size={15} /></span>}
      />

      <div className="p-4 space-y-4">
        <div>
          <div className="flex justify-between items-center text-xs mb-1.5">
            <span className="text-panvas-text-secondary font-medium">Trail Duration</span>
            <span className="text-panvas-accent-blue font-semibold">
              {(settings.duration / 1000).toFixed(1)}s
            </span>
          </div>
          <input
            type="range"
            min="500"
            max="10000"
            step="100"
            value={settings.duration}
            onChange={e => onUpdate('duration', parseInt(e.target.value, 10))}
            className="w-full h-1.5 rounded-full bg-panvas-border-default appearance-none cursor-pointer accent-panvas-accent-blue"
            aria-label="Laser trail duration"
          />
          <div className="mt-2 grid grid-cols-4 gap-1.5" role="group" aria-label="Duration presets">
            {[1000, 3000, 5000, 10000].map(val => (
              <button
                key={val}
                type="button"
                onClick={() => onUpdate('duration', val)}
                className={`rounded-lg border px-2 py-1 text-center text-xs transition-colors focus-ring ${
                  settings.duration === val
                    ? 'border-panvas-accent-blue bg-panvas-accent-blue/10 text-panvas-accent-blue font-semibold'
                    : 'border-panvas-border-subtle bg-panvas-bg-secondary text-panvas-text-secondary hover:bg-panvas-bg-hover hover:text-panvas-text-primary'
                }`}
                aria-pressed={settings.duration === val}
              >
                {val / 1000}s
              </button>
            ))}
          </div>
        </div>

        <div>
          <button
            type="button"
            role="switch"
            aria-label="Connect separate strokes"
            aria-checked={settings.connectSeparateStrokes}
            onClick={() => onUpdate('connectSeparateStrokes', !settings.connectSeparateStrokes)}
            className="flex w-full items-center justify-between rounded-xl border border-panvas-border-subtle bg-panvas-bg-secondary px-3 py-2.5 text-left text-xs text-panvas-text-primary transition-colors hover:bg-panvas-bg-hover focus-ring"
          >
            <div>
              <div className="font-medium">Connect separate strokes</div>
              <div className="text-2xs text-panvas-text-tertiary">
                {settings.connectSeparateStrokes ? 'Continuous trail across gestures' : 'Segmented independent strokes'}
              </div>
            </div>
            <TogglePill on={settings.connectSeparateStrokes} />
          </button>
        </div>
      </div>
    </div>
  );
}

function EraserPopup({ settings, onUpdate, onClose }: {
  settings: EraserSettings;
  onUpdate: (key: keyof EraserSettings | 'mode', value: any) => void;
  onClose: () => void;
}) {
  return (
    <div className="w-[260px] rounded-2xl bg-panvas-bg-primary border border-panvas-border-strong shadow-2xl backdrop-blur-xl overflow-hidden text-panvas-text-primary">
      <PopupHeader title="Eraser Settings" closeLabel="Close Eraser settings" onClose={onClose} />
      <div className="p-4 space-y-4">
        <div>
          <div className="text-xs mb-1.5 text-panvas-text-secondary">Mode</div>
          <div className="grid grid-cols-3 rounded-md border border-panvas-border-subtle bg-panvas-bg-secondary p-1">
            {([['pixel', 'Pixel'], ['stroke', 'Stroke'], ['highlighter', 'Highlighter', 'Erase highlighter strokes without affecting ink or shapes']] as const).map(([m, label, tip]) => (
              <button key={m} type="button" onClick={() => onUpdate('mode', m)} aria-pressed={settings.mode === m} title={tip} className={`rounded px-1 py-1 text-2xs transition-colors ${settings.mode === m ? 'bg-panvas-bg-primary shadow text-panvas-text-primary font-medium' : 'text-panvas-text-secondary'}`}>
                {label}
              </button>
            ))}
          </div>
          {settings.mode === 'highlighter' && (
            <p className="mt-2 text-2xs leading-4 text-panvas-text-tertiary">
              Removes only highlighter strokes beneath the eraser.
            </p>
          )}
        </div>

        <RangeField label="Size" valueLabel={`${settings.thickness.toFixed(1)} mm`} min={2} max={50} step={0.5} value={settings.thickness} onChange={v => onUpdate('thickness', v)} />
        <div className="rounded-lg bg-panvas-bg-secondary border border-panvas-border-subtle p-3 flex items-center justify-center">
          <div
            className="rounded-full border-2 border-panvas-border-strong bg-panvas-bg-primary"
            style={{ width: Math.min(settings.thickness * 3, 80), height: Math.min(settings.thickness * 3, 80) }}
          />
        </div>
      </div>
    </div>
  );
}

function ShapePopup({ lineStyle, onLineStyle, activeShape, color, thickness, opacity, fillEnabled, onShape, onColor, onThickness, onOpacity, onFill, onRotate, onClose }: {
  lineStyle: LineStyle;
  onLineStyle: (style: LineStyle) => void;
  activeShape: ShapeType;
  color: string;
  thickness: number;
  opacity: number;
  fillEnabled: boolean;
  onShape: (shape: ShapeType) => void;
  onColor: (value: string) => void;
  onThickness: (value: number) => void;
  onOpacity: (value: number) => void;
  onFill: (enabled: boolean) => void;
  onRotate: (degrees: number) => void;
  onClose: () => void;
}) {
  const shapes: Array<{ id: ShapeType; label: string }> = [
    { id: 'rectangle', label: 'Rectangle' }, { id: 'rounded-rectangle', label: 'Rounded' },
    { id: 'ellipse', label: 'Ellipse' }, { id: 'triangle', label: 'Triangle' },
    { id: 'diamond', label: 'Diamond' }, { id: 'star', label: 'Star' },
    { id: 'pentagon', label: 'Pentagon' }, { id: 'hexagon', label: 'Hexagon' },
    { id: 'line', label: 'Line' }, { id: 'arrow', label: 'Arrow' },
    { id: 'double-arrow', label: '2x Arrow' },
  ];
  return (
    <div className="w-[310px] rounded-2xl border border-panvas-border-strong bg-panvas-bg-primary text-panvas-text-primary shadow-2xl">
      <PopupHeader title="Shape settings" closeLabel="Close shape settings" onClose={onClose} />
      <div className="space-y-4 p-4">
        <div className="grid grid-cols-3 gap-1">
          {shapes.map(shape => <button key={shape.id} type="button" onClick={() => onShape(shape.id)} className={`flex items-center justify-center gap-1 rounded-md px-2 py-1.5 text-2xs focus-ring ${activeShape === shape.id ? 'bg-panvas-accent-blue/15 text-panvas-accent-blue ring-1 ring-panvas-accent-blue/40' : 'bg-panvas-bg-secondary text-panvas-text-secondary hover:bg-panvas-bg-hover'}`}><ToolGlyph tool={shape.id} size={12} /><span>{shape.label}</span></button>)}
        </div>
        {isLinearShapeType(activeShape) && <div className="grid grid-cols-3 gap-1" role="group" aria-label="Line style">
          {LINE_STYLES.map(style => <button key={style} type="button" aria-pressed={lineStyle === style} onClick={() => onLineStyle(style)} className={`rounded-md border p-1.5 text-2xs capitalize focus-ring ${lineStyle === style ? 'border-panvas-accent-blue bg-panvas-bg-active' : 'border-panvas-border-subtle hover:bg-panvas-bg-hover'}`}>
            <svg viewBox="0 0 80 24" className="h-6 w-full" aria-hidden="true">{(() => { const g = buildLineStyleGeometry({ id: 'preview', type: 'shape', createdAt: 0, shapeType: 'line', x: 5, y: 12, width: 70, height: 0, rotation: 0, strokeWidth: 1.5, color, fill: null, lineStyle: style }); return <g stroke="currentColor" strokeWidth="1.5" fill="none">{g.paths.map((path, i) => <polyline key={i} points={path.map(p => `${p.x},${p.y}`).join(' ')} />)}{g.dots.map((p, i) => <circle key={i} cx={p.x} cy={p.y} r={g.radius} fill="currentColor" />)}</g>; })()}</svg>{style}
          </button>)}
        </div>}
        <div className="grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-3 text-xs">
          <span className="text-panvas-text-secondary">Stroke</span>
          <div className="flex items-center gap-2"><input type="color" value={color} onChange={event => onColor(event.target.value)} className="h-7 w-9 rounded border-0 bg-transparent" /><input aria-label="Shape stroke width" type="range" min="1" max="16" step="1" value={thickness} onChange={event => onThickness(Number(event.target.value))} className="min-w-0 flex-1 accent-panvas-accent-blue" /></div>
          <span className="text-panvas-text-secondary">Opacity</span>
          <input aria-label="Shape opacity" type="range" min="10" max="100" step="5" value={Math.round(opacity * 100)} onChange={event => onOpacity(Number(event.target.value) / 100)} className="w-full accent-panvas-accent-blue" />
          <span className="text-panvas-text-secondary">Fill</span>
          <button type="button" onClick={() => onFill(!fillEnabled)} className={`rounded-md px-2 py-1.5 text-xs focus-ring ${fillEnabled ? 'bg-panvas-accent-blue/15 text-panvas-accent-blue' : 'bg-panvas-bg-secondary text-panvas-text-secondary'}`}>{fillEnabled ? 'Filled' : 'Outline'}</button>
          <span className="text-panvas-text-secondary">Rotate</span>
          <div className="flex gap-2"><button type="button" onClick={() => onRotate(-15)} className="flex-1 rounded-md bg-panvas-bg-secondary px-2 py-1.5 hover:bg-panvas-bg-hover">−15°</button><button type="button" onClick={() => onRotate(15)} className="flex-1 rounded-md bg-panvas-bg-secondary px-2 py-1.5 hover:bg-panvas-bg-hover">+15°</button></div>
        </div>
        <p className="text-2xs text-panvas-text-tertiary">Hold Shift while drawing to constrain proportions or snap lines to 15°.</p>
      </div>
    </div>
  );
}

const HANDWRITING_LANGUAGES = SUPPORTED_HANDWRITING_RECOGNITION_LANGUAGES;

function HandwritingSettingsStrip({ settings, onChange, onPalette }: {
  settings: HandwritingToolPreferences;
  onChange: (updates: Partial<HandwritingToolPreferences>) => void;
  onPalette: () => void;
}) {
  const isMobileViewport = useIsMobileViewport(1023);
  const [isTextSettingsOpen, setIsTextSettingsOpen] = useState(false);
  const textSettingsAnchorRef = useRef<HTMLButtonElement>(null);

  const presetControls = (
    <WritingPresetControls
      label="Handwriting"
      settings={settings}
      recentColors={settings.recentColors}
      thicknesses={HANDWRITING_THICKNESS_PRESETS}
      onColor={color => onChange({ color })}
      onThickness={thickness => onChange({ thickness })}
      onPalette={onPalette}
    />
  );

  const fontSelect = <TextFontPicker
    ariaLabel="Output font"
    value={settings.fontFamily}
    onChange={font => onChange({ fontFamily: (font || 'Inter, sans-serif') as HandwritingToolPreferences['fontFamily'] })}
    className={isMobileViewport ? 'w-full' : 'w-40'}
  />;

  const sizeSelect = (
    <select
      aria-label="Output text size"
      title="Output text size"
      value={String(settings.fontSize)}
      onChange={event => onChange({ fontSize: event.target.value === 'auto' ? 'auto' : Number(event.target.value) })}
      className={`h-7 rounded-md border border-panvas-border-default bg-panvas-bg-primary px-1.5 text-2xs text-panvas-text-primary focus-ring ${isMobileViewport ? 'w-full' : 'w-20'}`}
    >
      <option value="auto">Size: Auto</option>
      {[12, 14, 16, 18, 20, 24, 28, 32, 40, 48].map(size => <option key={size} value={size}>{size}px</option>)}
    </select>
  );

  const languageSelect = (
    <select
      aria-label="Recognition language"
      title="Recognition language"
      value={settings.language || HANDWRITING_LANGUAGES[0].value}
      onChange={event => onChange({ language: event.target.value })}
      className={`h-7 rounded-md border border-panvas-border-default bg-panvas-bg-primary px-1.5 text-2xs text-panvas-text-primary focus-ring ${isMobileViewport ? 'w-full' : 'max-w-36'}`}
    >
      {HANDWRITING_LANGUAGES.map(language => <option key={language.value || 'system'} value={language.value}>{language.label}</option>)}
    </select>
  );

  // On phones the font/size/language controls cannot share the strip with
  // the color and thickness controls without scrolling the important ones
  // off-screen. Colors, palette, and thickness lead; text output settings
  // collapse into a compact anchored popover.
  if (isMobileViewport) {
    return (
      <div className="panvas-floating-surface flex min-h-9 max-w-full flex-wrap items-center gap-0.5 px-1.5 py-1" aria-label="Handwriting to Text settings">
        {presetControls}
        <Divider />
        <button
          ref={textSettingsAnchorRef}
          type="button"
          onMouseDown={event => event.preventDefault()}
          onClick={() => setIsTextSettingsOpen(open => !open)}
          aria-expanded={isTextSettingsOpen}
          aria-haspopup="dialog"
          className={`flex h-7 w-7 items-center justify-center rounded-md focus-ring ${isTextSettingsOpen ? 'bg-panvas-bg-hover text-panvas-text-primary' : 'text-panvas-text-secondary hover:bg-panvas-bg-hover hover:text-panvas-text-primary'}`}
          title="Text output settings"
        >
          <Type size={15} />
        </button>
        <OverlayManager isOpen={isTextSettingsOpen} onClose={() => setIsTextSettingsOpen(false)} anchorRef={textSettingsAnchorRef} placement="bottom-end">
          <div role="dialog" aria-label="Text output settings" className="flex max-h-[min(400px,calc(100dvh-8rem))] w-[min(16rem,calc(100vw-1.5rem))] flex-col gap-2 overflow-y-auto rounded-xl border border-panvas-border-strong bg-panvas-bg-primary p-2 text-panvas-text-primary shadow-2xl">
            {fontSelect}{sizeSelect}{languageSelect}
          </div>
        </OverlayManager>
      </div>
    );
  }
  return (
    <div className="panvas-floating-surface flex h-10 max-w-[calc(100vw-1rem)] items-center gap-1 overflow-x-auto px-2" aria-label="Handwriting to Text settings">
      {fontSelect}<Divider />{sizeSelect}<Divider />{presetControls}<Divider />{languageSelect}
    </div>
  );
}

function WritingPresetStrip({
  tool,
  settings,
  recentColors,
  onColor,
  onThickness,
  onPalette,
  showToolChip = false,
}: {
  tool: DrawingTool;
  settings: ToolSettings;
  recentColors: readonly string[];
  onColor: (value: string) => void;
  onThickness: (value: number) => void;
  onPalette: () => void;
  showToolChip?: boolean;
}) {
  return (
    <div
      className="panvas-floating-surface panvas-toolbar-surface panvas-writing-preset-strip flex min-h-10 shrink-0 items-center gap-1 py-1 px-2 max-[599px]:min-h-9 max-[599px]:gap-0.5 max-[599px]:py-1 max-[599px]:px-1.5"
      aria-label={`${ACTIVE_TOOL_LABELS[tool]} quick presets`}
    >
      {showToolChip && (
        <>
          <span
            className="inline-flex h-7 shrink-0 items-center justify-center rounded-md border border-panvas-border-subtle bg-panvas-bg-secondary/80 px-1.5 text-panvas-text-primary"
            title={`Active tool: ${ACTIVE_TOOL_LABELS[tool]}`}
            aria-label={`Active tool: ${ACTIVE_TOOL_LABELS[tool]}`}
          >
            <WritingToolIcon tool={tool} size={14} color={settings.color} active />
          </span>
          <Divider />
        </>
      )}
      <WritingPresetControls
        label={ACTIVE_TOOL_LABELS[tool]}
        settings={settings}
        recentColors={recentColors}
        thicknesses={QUICK_THICKNESS_PRESETS[tool]}
        onColor={onColor}
        onThickness={onThickness}
        onPalette={onPalette}
      />
    </div>
  );
}

function WritingPresetControls({
  label,
  settings,
  recentColors,
  thicknesses,
  onColor,
  onThickness,
  onPalette,
}: {
  label: string;
  settings: Pick<ToolSettings, 'color' | 'thickness'>;
  recentColors: readonly string[];
  thicknesses: readonly number[];
  onColor: (value: string) => void;
  onThickness: (value: number) => void;
  onPalette: () => void;
}) {
  return (
    <>
      <div className="flex shrink-0 items-center gap-1 max-[599px]:gap-0.5" role="group" aria-label={`${label} colors`}>
        {recentColors.slice(0, 5).map(color => (
          <button
            key={color}
            type="button"
            onMouseDown={event => event.preventDefault()}
            onClick={() => onColor(color)}
            className={`panvas-toolbar-swatch relative inline-flex h-7 w-7 shrink-0 aspect-square items-center justify-center rounded-full transition-transform duration-150 ease-out hover:scale-105 active:scale-[0.97] focus-ring ${settings.color.toLowerCase() === color.toLowerCase() ? 'ring-2 ring-panvas-accent-blue bg-panvas-accent-blue/10' : ''}`}
            title={`${label} color ${color}`}
            aria-label={`${label} color ${color}`}
          >
            <span
              className="h-4 w-4 rounded-full border border-panvas-border-strong shadow-sm"
              style={{ backgroundColor: color }}
            />
          </button>
        ))}
        <button
          type="button"
          onMouseDown={event => event.preventDefault()}
          onClick={onPalette}
          className="panvas-preset-control flex h-7 w-7 items-center justify-center rounded-md text-panvas-text-secondary transition-colors active:scale-[0.97] hover:bg-panvas-bg-hover hover:text-panvas-text-primary focus-ring"
          title={`Open ${label} palette`}
          aria-label={`Open ${label} palette`}
        >
          <Palette size={15} />
        </button>
      </div>
      <div className="flex shrink-0 items-center gap-0.5" role="group" aria-label={`${label} thickness`}>
        {thicknesses.map(thickness => (
          <button
            key={thickness}
            type="button"
            onMouseDown={event => event.preventDefault()}
            onClick={() => onThickness(thickness)}
            aria-pressed={Math.abs(settings.thickness - thickness) < 0.01}
            className={`panvas-preset-control flex h-7 w-6 items-center justify-center rounded-md text-panvas-text-secondary transition-colors active:scale-[0.97] hover:bg-panvas-bg-hover focus-ring ${Math.abs(settings.thickness - thickness) < 0.01 ? 'bg-panvas-bg-hover text-panvas-text-primary' : ''}`}
            title={`${label} thickness ${thickness}`}
            aria-label={`${label} thickness ${thickness}`}
          >
            <span className="rounded-full bg-current" style={{ width: Math.min(14, Math.max(3, thickness * 2)), height: Math.min(8, Math.max(2, thickness)) }} />
          </button>
        ))}
      </div>
    </>
  );
}

function ToolButton({ icon, active, onClick, tooltip, hasPopup, disabled }: { icon: React.ReactNode; active: boolean; onClick: () => void; tooltip: string; hasPopup?: boolean; disabled?: boolean }) {
  return (
    <button
      type="button"
      disabled={disabled}
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      title={tooltip}
      aria-label={tooltip}
      aria-pressed={active}
      className={`panvas-tool-control relative flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-xl p-2 transition-[background-color,color,transform,box-shadow] duration-150 ease-out active:scale-[0.97] focus-ring max-[599px]:h-9 max-[599px]:w-9 max-[599px]:rounded-lg max-[599px]:p-1.5 ${
        active
          ? 'bg-panvas-accent-blue/10 text-panvas-accent-blue font-bold shadow-sm ring-1 ring-panvas-accent-blue/50'
          : 'text-panvas-text-secondary hover:bg-panvas-bg-hover hover:text-panvas-text-primary'
      }`}
    >
      <div className="pointer-events-none flex items-center justify-center w-full h-full">
        {icon}
      </div>
      {hasPopup && active && (
        <span className="absolute -bottom-0.5 left-1/2 h-[3px] w-[3px] -translate-x-1/2 rounded-full bg-panvas-accent-blue" />
      )}
    </button>
  );
}

function Divider() {
  return <div className="panvas-toolbar-divider w-[1px] h-5 bg-panvas-border-subtle mx-1 flex-shrink-0 max-[599px]:h-4 max-[599px]:mx-0.5" />;
}

function NibPreview({ family, color, thickness = 3, pattern = 'solid', opacity = 1, pressure = true }: { family?: InkFamily; color: string; thickness?: number; pattern?: StrokePattern; opacity?: number; pressure?: boolean }) {
  const points = Array.from({ length: 65 }, (_, i) => ({ x: 5 + i * 190 / 64, y: 20 - 10 * Math.sin(i / 64 * Math.PI * 3), pressure: pressure ? 0.2 + 0.65 * Math.sin(i / 64 * Math.PI) : 0.5, t: i }));
  return <svg className="panvas-colored-content h-8 w-full" viewBox="0 0 200 40" aria-hidden="true">
    {family ? <path d={inkPolygonsPath(buildInkFamilyGeometry({ id: 'preview', type: 'stroke', createdAt: 0, tool: 'pen', points, color, thickness, opacity, inkFamily: family, pattern }))} fill={color} opacity={opacity} /> : <path d="M5 20Q35 0 65 20T130 20T195 20" fill="none" stroke={color} strokeWidth={thickness} strokeLinecap="round" />}
  </svg>;
}
