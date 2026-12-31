import type { ImageManager } from './engine/ImageManager';
import React, { useEffect, useLayoutEffect, useRef, useState, useMemo, useCallback, startTransition } from 'react';
import { flushSync } from 'react-dom';
import { NotebookEngine } from './engine/NotebookEngine';
import type { ViewportState } from './engine/drawingTypes';
import { useUIStore } from '@/stores/uiStore';
import { useCanvasStore } from '@/stores/canvasStore';
import { useAuthStore } from '@/stores/authStore';
import { UniversalDropRouter } from '@/services/drop/UniversalDropRouter';
import { useLayoutStore } from '@/stores/layoutStore';
import { useWorkspaceStore } from '@/stores/workspaceStore';
import { useLocation } from 'wouter';
import { useShallow } from 'zustand/react/shallow';
import { NotebookToolPropertiesPanel } from './NotebookToolPropertiesPanel';
import { NotebookFloatingToolbar } from './NotebookFloatingToolbar';
import { NotebookNavigator } from './NotebookNavigator';
import { NotebookWorkspaceControls } from './NotebookWorkspaceControls';
import { createDocumentLayoutTransition, runDocumentLayoutHistory, documentConversionSource } from './documentLayoutTransition';
import { unsupportedNotebookContent, NOTEBOOK_RICH_TEXT_SCHEMA_VERSION } from './notebookContentCompatibility';
import { getNotebookSchema } from './tiptapExtensions';
import { NotebookPageUtilities } from './NotebookPageUtilities';
import { resolveNotebookNavigationDelta, shouldNotebookHandleNavigationKey } from './notebookNavigation';
import { NotebookPageView } from './NotebookPageView';
import { LOGICAL_SCROLL_WINDOW } from './logicalScrollWindow';
import { residentPageIds, reuseResidentPageIds, dominantPageId, resolveNotebookResidencyLimits } from './pageVisualWindow';
import { isLowRamDevice } from './engine/ViewportManager';
import { NotebookContextMenu, type ContextMenuState } from './NotebookContextMenu';
import { enterPrimaryWorkspaceFullscreen, exitFullscreenSession } from '@/components/workspace/workspaceFullscreenActions';
import type { Editor } from '@tiptap/react';
import { notebookRepository } from '@/repositories/NotebookRepository';

const PresentationOverlay = React.lazy(() => import('@/components/workspace/PresentationOverlay').then(m => ({ default: m.PresentationOverlay })));
const DocumentationLinkDialog = React.lazy(() => import('./DocumentationLinkDialog').then(m => ({ default: m.DocumentationLinkDialog })));
const DocumentationMarkdownDialog = React.lazy(() => import('./DocumentationMarkdownDialog').then(m => ({ default: m.DocumentationMarkdownDialog })));
const HandwritingConversionDialog = React.lazy(() => import('./HandwritingConversionDialog').then(m => ({ default: m.HandwritingConversionDialog })));
const HandwritingConversionBar = React.lazy(() => import('./HandwritingConversionBar').then(m => ({ default: m.HandwritingConversionBar })));
import { type HistoryCommand, type AudioNote, type TextObject, type Stroke, createEmptyDrawingData, type DrawingData, type NotebookMode } from './engine/drawingTypes';
import { canvasRepository } from '@/repositories/CanvasRepository';
import { generateId } from '@/lib/utils/id';
import { htmlToTipTapJson } from './tiptapExtensions';
import { parsePlainTextClipboard, textContentWithSafeLinks } from './notebookClipboard';
import { installNotebookReferenceNavigation } from './notebookReferences';
import { useToolState } from './useEngineState';
import { attachTwoFingerViewportGesture } from './engine/touchViewportGesture';
import { useIsMobileViewport } from '@/hooks/useIsMobileViewport';
import { useIsCompactTouchViewport } from '@/hooks/useIsCompactTouchViewport';
import { useHasTouchInput } from '@/hooks/useHasTouchInput';
import { getExactSectionNotebookPages } from '@/lib/sectionScope';
import { capturePageGeometryAnchor, derivePagePropertyOverrides, getNotebookPageDefaults, hasAuthoritativePageAppearance, resolveNotebookPageLayout, resolvePageDimensions, resolvePageGeometryScrollDelta, resolvePageNoteSpace, resolvePageProperties, resolvePageRenderProperties, resolvePageSourceViewportFrame, resolveBasePageDimensions, type PageGeometryAnchor } from '@/lib/pageProperties';
import type { NotebookPropertyBatchSnapshot, PagePropertySet } from '@/types/notebook';
import { createStickyNote, isLegacyStickyPlaceholderContent, isStickyNote, STICKY_NOTE_MIN_HEIGHT, STICKY_NOTE_WIDTH } from './stickyNotes';
import { getHandwritingBounds, type HandwritingToolPreferences } from '@/services/beautification/handwritingBeautification';
import type { ReviewedHandwritingLine } from '@/services/recognition/bulkConversion';
import { getEligibleSelectedHandwritingStrokes } from '@/services/recognition/bulkConversion';
import { getHandwritingRecognitionProvider } from '@/services/recognition';
import { BookOpen, Minimize2, PanelRight, Pencil, Plus } from 'lucide-react';
import { pageAudioPersistence } from '@/services/audio/pageAudioPersistenceInstance';
import { drawingSnapshotJson, rememberDrawingSnapshotJson } from '@/services/storage/drawingSnapshotJson';
import { changeVoiceNote, type VoiceState } from '@/services/audio/voiceNoteCommands';
import { formatPageIndicator } from './pageIndicator';
import { doesContentFitHorizontally, lockScrollDelta } from '@/lib/scrollAxisLock';
import { installWorkspaceWheelFallback } from '@/lib/workspaceWheelFallback';
import {
  captureFreshPageOwnedDrawing,
  mayApplyPageLoadToEngine,
  mayPersistPagePropertyChange,
  isPaperColorOnlyUpdate,
  mergeLoadedPageData,
  resolveNotebookPageRenderData,
  type PageOwnedDrawing,
} from './notebookPageRenderState';
import { gate0Profiler } from '@/dev/gate0Profiler';
import { recordHandwritingTraceMarker } from '@/dev/handwritingTrace';
import { DrawingSaveScheduler } from './drawingSaveScheduler';
import {
  DrawingPersistenceQueue,
  type DrawingPersistenceCallbacks,
  type DrawingSaveTarget,
} from './drawingPersistenceQueue';
import { setDrawingGestureActive, markNavigationActivity, isDrawingRecentlyActive } from '@/services/cloudsync/drawingActivity';
import { resolveDocumentToolCursor } from './documentToolCursor';
import { DocumentToolCursorOverlay } from './DocumentToolCursorOverlay';
import { saveNotebookPosition, getNotebookPosition } from '@/lib/readingPosition';
import { isEventOrSelectionInsideAi, registerActiveSurface } from '@/ai/activeSurfaceRegistry';
import { truncateSurfaceText } from '@/ai/surfaceSnapshot';
import { compositeContainerCanvasesToJpegAsync } from '@/lib/surfaceSnapshotAsync';
import { copyNotebookVisualAsPng, matchesLastCopiedPng } from '@/services/notebook/notebookPageSnapshot';
import {
  captureClipboardEventFingerprint,
  captureOsClipboardFingerprint,
  emptyOsFingerprint,
  hasSharedElementClipboard,
  shouldPreferInternalClipboard,
} from '@/services/clipboard/sharedElementClipboard';
import { imageAssetCache } from './engine/ImageAssetCache';

function extractTipTapJsonText(node: unknown): string {
  if (!node || typeof node !== 'object') return '';
  const n = node as { type?: unknown; text?: unknown; content?: unknown[] };
  if (n.type === 'hardBreak') return '\n';
  if (typeof n.text === 'string') return n.text;
  if (!Array.isArray(n.content) || n.content.length === 0) return '';
  const hasInline = n.content.some(
    (c) => c && typeof c === 'object' && (typeof (c as { text?: unknown }).text === 'string' || (c as { type?: unknown }).type === 'hardBreak'),
  );
  return n.content.map(extractTipTapJsonText).filter(Boolean).join(hasInline ? '' : '\n');
}

function arePagePropertiesShallowEqual(a: PagePropertySet | undefined, b: PagePropertySet | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  for (const k of ['paperColor', 'template', 'ruleLineColor', 'orientation', 'pageSize', 'layoutMode', 'layoutExtent', 'infiniteWidth', 'margins', 'extraHeight', 'extraTop', 'extraRight', 'extraBottom', 'extraLeft'] as const) {
    if (a[k] !== b[k]) return false;
  }
  const fa = a.templateFields, fb = b.templateFields;
  if (fa === fb) return true;
  if (!fa || !fb) return false;
  const ka = Object.keys(fa);
  return ka.length === Object.keys(fb).length && ka.every(k => fa[k] === fb[k]);
}

function isEditingElement(target?: EventTarget | null): boolean {
  const el = target instanceof HTMLElement ? target : null;
  const act = document.activeElement;
  return Boolean(
    el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el?.isContentEditable ||
    act instanceof HTMLInputElement || act instanceof HTMLTextAreaElement || (act as HTMLElement)?.isContentEditable,
  );
}

function captureEngineOwnedDrawing(
  notebookEngine: NotebookEngine,
  documentId: string | undefined,
  sheetId: string | undefined,
  renderedSheetId = sheetId,
): PageOwnedDrawing | null {
  if (!documentId || !sheetId || !renderedSheetId) return null;
  // DATA SAFETY: This ownership check prevents one notebook page from rendering or saving another page's scene.
  const owner = notebookEngine.getDrawingOwnership();
  if (owner.pageId !== sheetId || renderedSheetId !== sheetId) {
    if (import.meta.env.DEV) {
      console.warn('[NotebookRenderer] blocked cross-sheet drawing save', {
        documentId,
        sheetId,
        renderedSheetId,
        sceneOwnerSheetId: owner.pageId,
        drawingRevision: owner.revision,
      });
    }
    return null;
  }
  return captureFreshPageOwnedDrawing(
    documentId,
    sheetId,
    owner.pageId ?? '',
    owner.revision,
    () => notebookEngine.getDrawingData(),
    renderedSheetId,
  );
}

/**
 * Presentation is stored on the existing TextObject metadata, rather than in
 * the TipTap document. This keeps pasted prose editable with the same editor
 * while ensuring fenced code retains its existing codeBlock rendering.
 */
function getPlainTextPastePresentation(content: any): 'sticky-note' | 'mixed-paste' | undefined {
  const nodes = content?.content;
  if (!Array.isArray(nodes)) return undefined;

  const hasCode = nodes.some(node => node?.type === 'codeBlock');
  const hasProse = nodes.some(node => node?.type !== 'codeBlock');

  if (!hasProse) return undefined;
  return hasCode ? 'mixed-paste' : 'sticky-note';
}

export function NotebookRenderer({ spreadMode = false, onEngineReady }: { spreadMode?: boolean; onEngineReady?: (engine: NotebookEngine) => void }) {
  gate0Profiler.resource('reactRenders.NotebookRenderer', 1);
  useEffect(() => {
    gate0Profiler.resource('reactCommits.NotebookRenderer', 1);
  });
  const gate0OnRender = useCallback((_id: string, phase: 'mount' | 'update' | 'nested-update', actualDuration: number, baseDuration: number) => {
    gate0Profiler.event('react-profiler-commit', actualDuration, { phase, baseDuration });
  }, []);
  const { activePageId, notebookPages, notebookSections, notebooks, workspaces, activeNotebookSectionId } = useWorkspaceStore(useShallow(state => ({
    activePageId: state.activePageId,
    notebookPages: state.notebookPages,
    notebookSections: state.notebookSections,
    notebooks: state.notebooks,
    workspaces: state.workspaces,
    activeNotebookSectionId: state.activeNotebookSectionId,
  })));
  const page = notebookPages.find(item => item.id === activePageId);
  const notebook = page ? notebooks.find(item => item.id === page.notebookId) : undefined;
  const workspace = notebook ? workspaces.find(item => item.id === notebook.workspaceId) : undefined;
  const isMobileViewport = useIsMobileViewport();
  const hasTouchInput = useHasTouchInput();
  const isCompactWorkspace = useIsMobileViewport(1023);
  const compactTouchViewport = useIsCompactTouchViewport();
  const residencyLimits = useMemo(
    () => resolveNotebookResidencyLimits({
      isCompactViewport: isMobileViewport || isCompactWorkspace,
      hasTouchInput,
      lowRam: isLowRamDevice(),
    }),
    [isMobileViewport, isCompactWorkspace, hasTouchInput],
  );
  const residencyLimitsRef = useRef(residencyLimits);
  residencyLimitsRef.current = residencyLimits;

  // Engine setup
  const notebookEngine = useMemo(() => new NotebookEngine(), []);
  // The renderer owns this engine for its full mounted lifetime. Re-renders
  // keep the same instance; a replacement instance or genuine unmount tears
  // down the old one exactly once through NotebookEngine's idempotent cleanup.
  useEffect(() => {
    return () => notebookEngine.destroy();
  }, [notebookEngine]);
  useEffect(() => {
    onEngineReady?.(notebookEngine);
  }, [notebookEngine, onEngineReady]);
  useEffect(() => {
    (window as any).__PANVAS_GATE0_ENGINE__ = notebookEngine;
    return () => {
      if ((window as any).__PANVAS_GATE0_ENGINE__ === notebookEngine) delete (window as any).__PANVAS_GATE0_ENGINE__;
    };
  }, [notebookEngine]);
  const [viewport, setViewport] = useState<Readonly<ViewportState>>(() => notebookEngine.viewport.getState());
  // Read straight from the engine rather than mirroring it. The previous
  // `useState(getState()) + subscribe(setToolState)` pair was resubscribed by the effect
  // below on every workspace/notebook/page change without re-reading the engine, so any
  // notification emitted across a resubscribe was silently dropped and never recovered.
  const toolState = useToolState(notebookEngine);
  const [pageProperties, setPageProperties] = useState(() => notebookEngine.getProperties());
  // Stable callbacks can retain earlier render contexts through each other.
  // Keep large scene payloads only in the live ref, not in those contexts;
  // a scalar revision still publishes every required visual update.
  const [sectionDataRevision, setSectionDataRevision] = useState(0);
  const pendingSectionPublishRef = useRef(false);
  const sectionDataCacheRef = useRef<Record<string, DrawingData>>({});
  const pagePropertiesCacheRef = useRef<Record<string, PagePropertySet>>({});
  const sectionDataOrderRef = useRef<string[]>([]);
  const loadingSectionPagesRef = useRef(new Set<string>());
  const publishedSectionDataRef = useRef(sectionDataCacheRef.current);
  const focusedPageIdRef = useRef<string>(activePageId || '');
  const currentActivePageIdRef = useRef<string | null>(activePageId);
  const deferredPageSavesRef = useRef(new Map<string, PageOwnedDrawing>());
  const drawingSaveSchedulerRef = useRef<DrawingSaveScheduler<PageOwnedDrawing> | null>(null);
  const residentIdsRef = useRef<Set<string>>(new Set());

  const recordAndTrimSectionDataCache = useCallback((candidate: Record<string, DrawingData>): Record<string, DrawingData> => {
    const order = sectionDataOrderRef.current;
    const keys = Object.keys(candidate);
    for (const id of keys) {
      const entry = candidate[id];
      if (entry?.properties) {
        pagePropertiesCacheRef.current[id] = entry.properties;
      }
      if (!order.includes(id)) {
        order.push(id);
      }
    }
    sectionDataOrderRef.current = order.filter(id => candidate[id] !== undefined);
    const maxCacheEntries = residencyLimitsRef.current.maxSectionCacheEntries;
    if (keys.length <= maxCacheEntries) {
      return candidate;
    }

    const trimmed: Record<string, DrawingData> = { ...candidate };
    const protectedIds = new Set<string>(residentIdsRef.current);
    if (focusedPageIdRef.current) protectedIds.add(focusedPageIdRef.current);
    if (currentActivePageIdRef.current) protectedIds.add(currentActivePageIdRef.current);
    const liveOwnerId = notebookEngine.getDrawingOwnership().pageId;
    if (liveOwnerId) protectedIds.add(liveOwnerId);
    for (const pendingId of deferredPageSavesRef.current.keys()) protectedIds.add(pendingId);
    const scheduledId = drawingSaveSchedulerRef.current?.peek()?.sheetId;
    if (scheduledId) protectedIds.add(scheduledId);

    const remainingOrder: string[] = [];
    let count = keys.length;
    for (const id of sectionDataOrderRef.current) {
      if (count > maxCacheEntries && !protectedIds.has(id) && trimmed[id] !== undefined) {
        const evicted = trimmed[id];
        if (evicted?.properties) {
          pagePropertiesCacheRef.current[id] = evicted.properties;
        }
        delete trimmed[id];
        delete sectionDataRevisionRef.current[id];
        latestCapturedDrawingRef.current.delete(id);
        count -= 1;
      } else if (trimmed[id] !== undefined) {
        remainingOrder.push(id);
      }
    }
    sectionDataOrderRef.current = remainingOrder;
    return trimmed;
  }, [notebookEngine]);

  const touchSectionDataOrder = useCallback((pageId: string) => {
    const order = sectionDataOrderRef.current;
    const existingIdx = order.indexOf(pageId);
    if (existingIdx !== -1) order.splice(existingIdx, 1);
    order.push(pageId);
  }, []);

  const updateSectionDataCache = useCallback((update: (current: Record<string, DrawingData>) => Record<string, DrawingData>, publish = true) => {
    const rawNext = update(sectionDataCacheRef.current);
    if (rawNext === sectionDataCacheRef.current) {
      return;
    }
    const next = recordAndTrimSectionDataCache(rawNext);
    sectionDataCacheRef.current = next;
    if (publish && next !== publishedSectionDataRef.current) {
      publishedSectionDataRef.current = next;
      if (drawingGestureActiveRef.current) {
        pendingSectionPublishRef.current = true;
      } else {
        setSectionDataRevision(revision => revision + 1);
      }
    }
  }, [recordAndTrimSectionDataCache]);
  // A save snapshot contains the same scene at the same drawing revision but
  // freshly cloned object arrays. Replacing a page-cache entry with it would
  // invalidate an already-current page-owned preview and replay 1,200 strokes.
  // Preserve the content-bearing arrays unless the engine actually advanced.
  const sectionDataRevisionRef = useRef<Record<string, number>>({});
  const publishSnapshotPageData = useCallback((snapshot: PageOwnedDrawing, data: DrawingData) => {
    const pageId = snapshot.saveTargetSheetId;
    const knownRevision = sectionDataRevisionRef.current[pageId];
    if (knownRevision !== undefined && knownRevision > snapshot.drawingRevision) return;
    if (knownRevision === snapshot.drawingRevision) {
      updateSectionDataCache(previous => {
        const current = previous[pageId];
        if (!current) return { ...previous, [pageId]: data };
        return {
          ...previous,
          [pageId]: {
            ...current,
            version: data.version,
            properties: data.properties,
            audioNotes: data.audioNotes,
          },
        };
      }, false);
      return;
    }
    sectionDataRevisionRef.current[pageId] = snapshot.drawingRevision;
    updateSectionDataCache(previous => ({ ...previous, [pageId]: data }));
  }, [updateSectionDataCache]);
  const focusedPageLoadGenerationRef = useRef(0);
  const loadedSceneRevisionRef = useRef<number | null>(null);
  const residentImageManagersRef = useRef(new Map<string, ImageManager>());
  const residentDrawingEnginesRef = useRef(new Map<string, NotebookEngine['drawing']>());
  const pruneOffscreenDrawingEngines = useCallback((protectedPageId?: string) => {
    const sampleCount = (id: string, engine: NotebookEngine['drawing']) => {
      const strokes = engine.getStrokes();
      if (strokes.length) return strokes.reduce((count, stroke) => count + stroke.points.length, 0);
      const data = sectionDataCacheRef.current[id];
      return (data?.strokes ?? data?.objects?.filter(object => object.type === 'stroke') ?? [])
        .reduce((count, stroke) => count + stroke.points.length, 0);
    };

    const entries = [...residentDrawingEnginesRef.current.entries()];
    let offscreenCount = 0;
    let offscreenBytes = 0;
    let totalSamples = 0;
    for (const [id, engine] of entries) {
      totalSamples += sampleCount(id, engine);
      if (id !== protectedPageId && id !== focusedPageIdRef.current && !residentIdsRef.current.has(id)) {
        offscreenCount += 1;
        offscreenBytes += engine.getEstimatedBackingBytes?.() ?? 0;
      }
    }

    const {
      maxOffscreenEngines,
      maxOffscreenVramBytes,
      maxTotalEngines,
    } = residencyLimitsRef.current;

    for (const [id, engine] of entries) {
      if (offscreenCount <= maxOffscreenEngines
        && offscreenBytes <= maxOffscreenVramBytes
        && totalSamples <= 1_000_000) {
        break;
      }
      if (id === protectedPageId || id === focusedPageIdRef.current || residentIdsRef.current.has(id)) continue;
      offscreenCount -= 1;
      offscreenBytes -= engine.getEstimatedBackingBytes?.() ?? 0;
      totalSamples -= sampleCount(id, engine);
      residentDrawingEnginesRef.current.delete(id);
      if (engine !== notebookEngine.drawing) {
        engine.detachCanvas(true);
      }
    }

    if (residentDrawingEnginesRef.current.size > maxTotalEngines || totalSamples > 1_000_000) {
      for (const [id, engine] of [...residentDrawingEnginesRef.current.entries()]) {
        if (residentDrawingEnginesRef.current.size <= maxTotalEngines && totalSamples <= 1_000_000) break;
        // Never detach or zero canvases that belong to currently mounted resident pages.
        if (id === protectedPageId || id === focusedPageIdRef.current || residentIdsRef.current.has(id)) continue;
        totalSamples -= sampleCount(id, engine);
        residentDrawingEnginesRef.current.delete(id);
        if (engine !== notebookEngine.drawing) {
          engine.detachCanvas(true);
        }
      }
    }
  }, [notebookEngine]);

  const registerPageImages = useCallback((pageId: string, images: ImageManager | null, drawing?: NotebookEngine['drawing']) => {
    if (images) residentImageManagersRef.current.set(pageId, images);
    else residentImageManagersRef.current.delete(pageId);
    if (drawing) {
      const cached = residentDrawingEnginesRef.current.get(pageId);
      if (cached && cached !== drawing) drawing.retainStrokePaths(cached);
      residentDrawingEnginesRef.current.delete(pageId);
      residentDrawingEnginesRef.current.set(pageId, drawing);
    }
    pruneOffscreenDrawingEngines(drawing ? pageId : undefined);
  }, [pruneOffscreenDrawingEngines]);

  useEffect(() => () => {
    for (const engine of residentDrawingEnginesRef.current.values()) {
      if (engine !== notebookEngine.drawing) {
        engine.detachCanvas(true);
      }
    }
    residentDrawingEnginesRef.current.clear();
    residentImageManagersRef.current.clear();
    latestCapturedDrawingRef.current.clear();
    sectionDataCacheRef.current = {};
    publishedSectionDataRef.current = sectionDataCacheRef.current;
    pagePropertiesCacheRef.current = {};
    sectionDataOrderRef.current = [];
    sectionDataRevisionRef.current = {};
    // Do not clear prevResolvedSectionPropsRef.current in place: it aliases the
    // memoized Map returned by resolvedSectionProperties, so .clear() wipes a
    // live Map across StrictMode remounts and section switches.
  }, [workspace?.id, notebook?.id, activeNotebookSectionId, notebookEngine]);

  // The focused page owns the live engine. Keep its identity available while
  // resolving the visible page props so a metadata snapshot cannot briefly
  // overwrite an in-memory property change during a render.
  const [focusedPageId, setFocusedPageId] = useState<string>(activePageId || '');
  // An urgent external-store render (e.g. Zustand activePageId) can run before
  // handleActivatePage's startTransition(setFocusedPageId) commits. Never
  // clobber focusedPageIdRef back to the outgoing page once the engine already
  // owns the incoming page.
  if (
    !focusedPageIdRef.current
    || focusedPageId === focusedPageIdRef.current
    || notebookEngine.getDrawingOwnership().pageId !== focusedPageIdRef.current
  ) {
    focusedPageIdRef.current = focusedPageId;
  }
  const propertySaveTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingPropertySaveRef = useRef<PageOwnedDrawing | null>(null);
  const persistDrawingRef = useRef<(snapshot: PageOwnedDrawing | null) => void>(() => {});
  const drawingGestureActiveRef = useRef(false);
  // Scrolling a dense page is also a gesture that must not compete with the
  // synchronous multi-megabyte snapshot encode. The save scheduler already
  // understands deferral and a hard 10s checkpoint, so extending its active
  // window to scroll keeps persistence safe without serializing mid-fling.
  const scrollGestureActiveRef = useRef(false);
  const deferredSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  if (!drawingSaveSchedulerRef.current) {
    drawingSaveSchedulerRef.current = new DrawingSaveScheduler<PageOwnedDrawing>(
      snapshot => {
        if (snapshot) {
          updateSectionDataCache(current => current, false);
        }
        persistDrawingRef.current(snapshot);
      },
      {
        debounceMs: 1800,
        quietMs: 1800,
        maxDeferralMs: 60_000,
        onEvent: event => recordHandwritingTraceMarker(event.type, event),
      },
    );
  }
  const syncSaveGestureActive = useCallback(() => {
    drawingSaveSchedulerRef.current?.setGestureActive(
      drawingGestureActiveRef.current || scrollGestureActiveRef.current,
    );
  }, []);
  const latestCapturedDrawingRef = useRef(new Map<string, PageOwnedDrawing>());
  const drawingPersistenceCallbacksRef = useRef<DrawingPersistenceCallbacks | null>(null);
  const drawingPersistenceRef = useRef<DrawingPersistenceQueue | null>(null);
  if (!drawingPersistenceRef.current) {
    drawingPersistenceRef.current = new DrawingPersistenceQueue(
      () => drawingPersistenceCallbacksRef.current,
    );
  }
  const [, setTextObjects] = useState<TextObject[]>([]);
  const [handwritingStrokes, setHandwritingStrokes] = useState<Stroke[]>([]);
  const [isHandwritingDialogOpen, setIsHandwritingDialogOpen] = useState(false);
  const [conversionBarState, setConversionBarState] = useState<{
    open: boolean;
    mode: 'text' | 'math';
    isRecognizing: boolean;
    initialValue: string;
    lines: ReviewedHandwritingLine[];
    strokes: Stroke[];
    providerId: string;
    lineCount: number;
    strokeCount: number;
    statusMessage: string | null;
    editingTextId: string | null;
  }>({
    open: false,
    mode: 'text',
    isRecognizing: false,
    initialValue: '',
    lines: [],
    strokes: [],
    providerId: 'unknown',
    lineCount: 0,
    strokeCount: 0,
    statusMessage: null,
    editingTextId: null,
  });
  const conversionRequestGenRef = useRef(0);
  const [activeEditor, setActiveEditor] = useState<Editor | null>(null);
  const [, setLayerRevision] = useState(0);
  const { isPropertiesPanelOpen, isSidebarOpen, inspectorWidth } = useUIStore(useShallow(state => ({
    isPropertiesPanelOpen: state.isPropertiesPanelOpen,
    isSidebarOpen: state.isSidebarOpen,
    inspectorWidth: state.inspectorWidth,
  })));
  const { notebookModeLevel, workspaceViewMode, setWorkspaceViewMode, scrollDirection, isToolbarCollapsed, setToolbarCollapsed, isNotebookPaneVisible, isElectronFullScreen, isBrowserFullscreen } = useLayoutStore(useShallow(state => ({
    notebookModeLevel: state.notebookModeLevel,
    workspaceViewMode: state.workspaceViewMode,
    setWorkspaceViewMode: state.setWorkspaceViewMode,
    scrollDirection: state.scrollDirection,
    isToolbarCollapsed: state.isToolbarCollapsed,
    setToolbarCollapsed: state.setToolbarCollapsed,
    isNotebookPaneVisible: state.isNotebookPaneVisible,
    isElectronFullScreen: state.isElectronFullScreen,
    isBrowserFullscreen: state.isBrowserFullscreen,
  })));
  const [, setLocation] = useLocation();
  const isElectronOnWindows = typeof window !== 'undefined' && Boolean(window.panvas) && !/Mac|iPhone|iPod|iPad/i.test(navigator.userAgent || navigator.platform);
  const needsWindowsCaptionClearance = isElectronOnWindows && !isElectronFullScreen && !isBrowserFullscreen;
  const isHorizontalScroll = scrollDirection === 'horizontal';
  const setActivePage = useWorkspaceStore(s => s.setActivePage);
  useEffect(() => installNotebookReferenceNavigation(
    notebookEngine, () => useWorkspaceStore.getState().notebookPages,
    id => useWorkspaceStore.getState().setActivePage(id),
  ), [notebookEngine]);

  const containerRef = useRef<HTMLDivElement>(null);
  const sizerRef = useRef<HTMLDivElement>(null);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const fullscreenToolbarHostRef = useRef<HTMLDivElement>(null);
  const [containerSize, setContainerSize] = useState({ width: 0, height: 0 });
  const containerSizeRef = useRef(containerSize);
  containerSizeRef.current = containerSize;
  const [fullscreenToolbarHostWidth, setFullscreenToolbarHostWidth] = useState<number | null>(null);
  const [isExportingPdf, setIsExportingPdf] = useState(false);
  const [debouncedScale, setDebouncedScale] = useState(1.0);
  const [isTouchDevice, setIsTouchDevice] = useState(false);
  const containerToolCursor = (!isTouchDevice && (toolState.mode === 'draw' || toolState.mode === 'erase'))
    ? resolveDocumentToolCursor(toolState)
    : undefined;
  const initialRestoredNotebookRef = useRef<string | null>(null);
  const zoomGestureActiveRef = useRef(false);
  const wheelContainerRectRef = useRef<DOMRect | null>(null);
  const wheelZoomReleaseRef = useRef<(() => void) | null>(null);
  const wheelZoomIdleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const layoutTotalRef = useRef({ width: 0, height: 0 });
  const isMobileViewportRef = useRef(false);

  const notebookFitsHorizontallyRef = useRef(true);

  const applyImperativeZoomDom = useCallback((scale: number, activeGesture: boolean, knownContainerWidth?: number) => {
    const sizer = sizerRef.current;
    const surface = surfaceRef.current;
    const { width: totalWidth, height: totalHeight } = layoutTotalRef.current;
    if (!sizer || !surface || totalWidth <= 0 || totalHeight <= 0) return;
    const container = containerRef.current;
    const containerWidth = knownContainerWidth ?? container?.clientWidth ?? containerSizeRef.current.width;
    const pad = isMobileViewportRef.current ? 16 : 64;
    const scaledWidth = totalWidth * scale;
    const fitsHorizontally = containerWidth > 0 && doesContentFitHorizontally(scaledWidth, containerWidth, 1);
    notebookFitsHorizontallyRef.current = fitsHorizontally || containerWidth <= 0;
    sizer.style.width = `${fitsHorizontally ? containerWidth : scaledWidth + pad}px`;
    sizer.style.height = `${totalHeight * scale}px`;
    if (container && containerWidth > 0) {
      const nextOverflowX = fitsHorizontally ? 'hidden' : 'auto';
      if (container.style.overflowX !== nextOverflowX) container.style.overflowX = nextOverflowX;
    }
    surface.style.transform = `scale(${scale})`;
    const nextWillChange = activeGesture ? 'transform' : '';
    if (surface.style.willChange !== nextWillChange) {
      surface.style.willChange = nextWillChange;
    }
  }, []);

  useEffect(() => {
    if (workspaceViewMode !== 'edit') {
      notebookEngine.selection.clearSelection?.();
      notebookEngine.selection.flushPendingSelectionRedraw?.();
      notebookEngine.tools.setMode('hand');
      setActiveEditor(null);
    }
  }, [notebookEngine, workspaceViewMode]);

  // Every manual pan owner shares this synchronous lifecycle. Focus handoff
  // unmounts/detaches the live canvas, so ALL activation requests must defer.
  const navigationGestures = notebookEngine.input.navigationGestures;
  const navigationGesturesRef = useRef(navigationGestures);
  navigationGesturesRef.current = navigationGestures;
  const pendingContainerSizeRef = useRef<{ width: number; height: number } | null>(null);
  const pendingFocusPageIdRef = useRef<string | null>(null);
  const pendingActivationPageIdRef = useRef<string | null>(null);
  // Passive scroll coalesces its focus transfer until motion settles. Running a
  // handoff at every intermediate page boundary would commit the whole notebook
  // subtree repeatedly while the user is still scrolling past those pages.
  const passiveActivationTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingPassiveActivationRef = useRef<string | null>(null);
  const flushNavigationScrollRef = useRef<() => void>(() => {});
  const endWheelZoomGesture = useCallback(() => {
    if (wheelZoomIdleTimerRef.current !== null) {
      clearTimeout(wheelZoomIdleTimerRef.current);
      wheelZoomIdleTimerRef.current = null;
    }
    zoomGestureActiveRef.current = false;
    wheelContainerRectRef.current = null;
    const state = notebookEngine.viewport.getState();
    applyImperativeZoomDom(state.scale, false);
    const release = wheelZoomReleaseRef.current;
    wheelZoomReleaseRef.current = null;
    if (release) {
      release();
    } else {
      flushNavigationScrollRef.current();
      const pendingSize = pendingContainerSizeRef.current;
      pendingContainerSizeRef.current = null;
      if (pendingSize) {
        setContainerSize(prev =>
          prev.width === pendingSize.width && prev.height === pendingSize.height
            ? prev
            : pendingSize,
        );
      }
      setViewport(prev => (prev === state ? prev : state));
      setDebouncedScale(prev => (prev === state.scale ? prev : state.scale));
    }
  }, [notebookEngine, applyImperativeZoomDom]);

  const beginWheelZoomGesture = useCallback((_isZoomOutFromWindow = false) => {
    zoomGestureActiveRef.current = true;
    wheelZoomReleaseRef.current ??= navigationGestures.begin();
    if (wheelZoomIdleTimerRef.current !== null) clearTimeout(wheelZoomIdleTimerRef.current);
    wheelZoomIdleTimerRef.current = setTimeout(endWheelZoomGesture, 220);
  }, [navigationGestures, endWheelZoomGesture]);

  useEffect(() => () => {
    if (wheelZoomIdleTimerRef.current !== null) {
      clearTimeout(wheelZoomIdleTimerRef.current);
      wheelZoomIdleTimerRef.current = null;
    }
    zoomGestureActiveRef.current = false;
    const release = wheelZoomReleaseRef.current;
    wheelZoomReleaseRef.current = null;
    release?.();
  }, []);

  // Clear before child layout cleanup detaches the focused canvas on teardown.
  useLayoutEffect(() => () => {
    pendingFocusPageIdRef.current = null;
    pendingActivationPageIdRef.current = null;
    if (passiveActivationTimerRef.current !== null) {
      clearTimeout(passiveActivationTimerRef.current);
      passiveActivationTimerRef.current = null;
    }
    pendingPassiveActivationRef.current = null;
    flushNavigationScrollRef.current = () => {};
  }, []);
  const pageGeometryTransitionRef = useRef<{ pageId: string; anchor: PageGeometryAnchor; useSourceFrame?: boolean } | null>(null);
  const pageGeometryReleaseRafRef = useRef<number | null>(null);
  const [pageGeometryTransitionRevision, setPageGeometryTransitionRevision] = useState(0);
  // handleActivatePage is defined further down (it needs the section cache) and is rebuilt
  // whenever that cache changes. Effects that outlive those rebuilds must always call the
  // latest version — a captured stale copy would flush the wrong outgoing page — so they go
  // through this ref, which is reassigned on every render right after the callback is created.
  const handleActivatePageRef = useRef<(targetPageId: string, recordOpen?: boolean) => void>(() => {});
  useEffect(() => navigationGestures.onIdle(() => {
    if (wheelZoomIdleTimerRef.current === null) {
      zoomGestureActiveRef.current = false;
    }
    // The final pointermove can precede the observer's rAF. Resolve that final
    // position before flushing, avoiding a stale-page handoff followed by another.
    flushNavigationScrollRef.current();
    const pendingSize = pendingContainerSizeRef.current;
    pendingContainerSizeRef.current = null;
    if (pendingSize) {
      setContainerSize(prev =>
        prev.width === pendingSize.width && prev.height === pendingSize.height
          ? prev
          : pendingSize,
      );
    }
    const state = notebookEngine.viewport.getState();
    applyImperativeZoomDom(state.scale, false);
    setViewport(prev => (prev === state ? prev : state));
    setDebouncedScale(prev => (prev === state.scale ? prev : state.scale));
    const targetPageId = pendingFocusPageIdRef.current;
    pendingFocusPageIdRef.current = null;
    if (targetPageId) handleActivatePageRef.current(targetPageId);
  }), [navigationGestures, notebookEngine, applyImperativeZoomDom]);

  // The scroll viewport is only rendered when a page is active (see the guard just before the
  // JSX), so this boolean — not the page id — is what listener-binding effects depend on.
  const hasActivePage = Boolean(activePageId);

  // Sync Engine state to React
  useEffect(() => {
    const unsubViewport = notebookEngine.viewport.subscribe(state => {
      if (zoomGestureActiveRef.current || navigationGestures.active) return;
      applyImperativeZoomDom(state.scale, false);
      setViewport(state);
      setDebouncedScale(state.scale);
    });

    const unsubProps = notebookEngine.onPropertiesChange((newProps, source) => {
      // 1. Immediately update React state for instant UI response
      setPageProperties(prev => arePagePropertiesShallowEqual(prev, newProps) ? prev : newProps);

      const sceneOwnerPageId = notebookEngine.getDrawingOwnership().pageId;
      const currentPageId = source === 'load'
        ? sceneOwnerPageId
        : focusedPageIdRef.current || sceneOwnerPageId;
      if (currentPageId) {
        pagePropertiesCacheRef.current[currentPageId] = { ...newProps };
        updateSectionDataCache(prev => {
          const prevEntry = prev[currentPageId];
          if (source === 'load' && prevEntry && arePagePropertiesShallowEqual(prevEntry.properties, newProps)) {
            return prev;
          }
          const prevData = prevEntry || createEmptyDrawingData();
          return {
            ...prev,
            [currentPageId]: {
              ...prevData,
              properties: { ...newProps },
            }
          };
        });
      }

      // Page loads publish properties for rendering, but they are not edits.
      // Persisting a load notification can write whichever page owns the live
      // engine 500 ms later into the page that originally emitted the event.
      if (!mayPersistPagePropertyChange(source) || !currentPageId) return;
      recordHandwritingTraceMarker('snapshot/captureStarted', { pageId: currentPageId });
      const pageOwnedSnapshot = captureEngineOwnedDrawing(notebookEngine, notebook?.id, currentPageId);
      recordHandwritingTraceMarker('snapshot/captureEnded', {
        pageId: currentPageId,
        revision: pageOwnedSnapshot?.drawingRevision,
      });
      if (!pageOwnedSnapshot) return;
      latestCapturedDrawingRef.current.set(currentPageId, pageOwnedSnapshot);

      // 2. Debounce persistence so serialization and disk/IPC never block the UI render
      if (propertySaveTimeoutRef.current) clearTimeout(propertySaveTimeoutRef.current);
      pendingPropertySaveRef.current = pageOwnedSnapshot;
      propertySaveTimeoutRef.current = setTimeout(() => {
        const pending = pendingPropertySaveRef.current;
        pendingPropertySaveRef.current = null;
        propertySaveTimeoutRef.current = null;
        if (pending) persistDrawingRef.current(pending);
      }, 500);
    });

    return () => {
      unsubViewport();
      unsubProps();
    };
  }, [notebookEngine, notebook?.id, updateSectionDataCache]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let rafId = 0;
    let pendingWidth = 0;
    let pendingHeight = 0;
    const flush = () => {
      rafId = 0;
      if (zoomGestureActiveRef.current || navigationGesturesRef.current.active) {
        pendingContainerSizeRef.current = { width: pendingWidth, height: pendingHeight };
        return;
      }
      pendingContainerSizeRef.current = null;
      setContainerSize(prev =>
        Math.abs(prev.width - pendingWidth) < 0.5 && Math.abs(prev.height - pendingHeight) < 0.5
          ? prev
          : { width: pendingWidth, height: pendingHeight },
      );
    };
    const observer = new ResizeObserver(entries => {
      const entry = entries[0];
      if (!entry) return;
      wheelContainerRectRef.current = null;
      pendingWidth = entry.contentRect.width;
      pendingHeight = entry.contentRect.height;
      if (rafId === 0) rafId = requestAnimationFrame(flush);
    });
    observer.observe(container);
    return () => {
      if (rafId !== 0) cancelAnimationFrame(rafId);
      observer.disconnect();
    };
  }, []);

  useLayoutEffect(() => {
    const host = fullscreenToolbarHostRef.current;
    if (!host || notebookModeLevel !== 2) return;
    let rafId = 0;
    let pendingWidth = host.getBoundingClientRect().width;
    const updateWidth = (width: number) => setFullscreenToolbarHostWidth(previous =>
      Math.abs((previous ?? -1) - width) < 0.5 ? previous : width);
    updateWidth(pendingWidth);
    const observer = new ResizeObserver(entries => {
      const entry = entries[0];
      if (!entry) return;
      wheelContainerRectRef.current = null;
      pendingWidth = entry.contentRect.width;
      if (rafId === 0) {
        rafId = requestAnimationFrame(() => {
          rafId = 0;
          updateWidth(pendingWidth);
        });
      }
    });
    observer.observe(host);
    return () => {
      if (rafId !== 0) cancelAnimationFrame(rafId);
      observer.disconnect();
    };
  }, [isToolbarCollapsed, notebookModeLevel, workspaceViewMode]);

  // Below this notebook width the pinned chrome cannot hold the properties
  // drawer (288px) + workspace controls (~141px) + even the minimal toolbar
  // (~172px) without overlap, so the drawer auto-closes on resize. Explicit
  // user opens get a grace period (lastPropertiesPanelToggleAt) and the
  // effect only re-runs on resize, so an intentionally re-opened drawer is
  // left alone until the window is resized again. On phones the panel is a
  // viewport-level bottom sheet that never reserves chrome width, so the
  // auto-close protection does not apply there.
  isMobileViewportRef.current = isMobileViewport;
  // Landscape phones and small touch tablets read on the mobile dock instead
  // of the desktop floating chrome.
  const useCompactDocumentChrome = isMobileViewport || compactTouchViewport;
  const useMobileDock = useCompactDocumentChrome && workspaceViewMode === 'edit';
  const dockFitViewport = useCompactDocumentChrome;
  // Quick-tap tracking on the document scroller, used to reveal the auto-hidden mobile dock.
  const dockTapRef = useRef<{ pointerId: number; x: number; y: number; time: number } | null>(null);
  const PROPERTIES_DRAWER_AUTOCLOSE_WIDTH = 680;
  const prevPropertiesAutoCloseWidthRef = useRef(0);
  useEffect(() => {
    const prevWidth = prevPropertiesAutoCloseWidthRef.current;
    prevPropertiesAutoCloseWidthRef.current = containerSize.width;
    if (!isPropertiesPanelOpen) return;
    if (isMobileViewport) return;
    if (containerSize.width === 0 || containerSize.width >= PROPERTIES_DRAWER_AUTOCLOSE_WIDTH) return;
    // Only auto-close when shrinking across the threshold from a wider layout;
    // keep a drawer open when the user explicitly toggles it on a narrow window.
    if (prevWidth > 0 && prevWidth < PROPERTIES_DRAWER_AUTOCLOSE_WIDTH) return;
    const { lastPropertiesPanelToggleAt, togglePropertiesPanel } = useUIStore.getState();
    if (Date.now() - lastPropertiesPanelToggleAt < 2500) return;
    togglePropertiesPanel();
  }, [containerSize.width, isPropertiesPanelOpen, isMobileViewport]);

  const paperDimensions = useMemo(
    () => resolvePageDimensions(pageProperties),
    [pageProperties],
  );

  const marginPaddingClass = useMemo(() => {
    if (pageProperties.margins === 'Narrow') return 'px-[5%] py-[5%]';
    if (pageProperties.margins === 'Wide') return 'px-[18%] py-[12%]';
    return 'px-[10%] py-[10%]';
  }, [pageProperties.margins]);

  // 6B: Calculate current page position
  const currentSectionPages = useMemo(() => {
    const rawPages = notebookPages
      .filter(p => p.sectionId === activeNotebookSectionId && !p.deletedAt)
      .sort((a, b) => a.order - b.order);

    const seen = new Set<string>();
    const uniquePages: typeof rawPages = [];
    for (const p of rawPages) {
      if (!seen.has(p.id)) {
        seen.add(p.id);
        uniquePages.push(p);
      } else {
        console.error('[PAGE DUPLICATE DETECTED IN STORE]', { id: p.id, title: p.title });
      }
    }

    return uniquePages;
  }, [notebookPages, activeNotebookSectionId]);
  const currentSectionPageIdsKey = useMemo(
    () => currentSectionPages.map(sectionPage => sectionPage.id).join('\u0000'),
    [currentSectionPages],
  );
  const currentSectionPageById = useMemo(
    () => new Map(currentSectionPages.map(sectionPage => [sectionPage.id, sectionPage])),
    [currentSectionPages],
  );

  // Compute the canonical section layout in stable base-document coordinates.
  // Two-page mode is a real spread (paired columns), not a global UI scale.
  const prevResolvedSectionPropsRef = useRef<Map<string, PagePropertySet>>(new Map());
  const resolvedSectionProperties = useMemo(() => {
    const prev = prevResolvedSectionPropsRef.current;
    const next = new Map<string, PagePropertySet>();
    let allEqual = prev.size === currentSectionPages.length;
    for (const sectionPage of currentSectionPages) {
      const cachedProperties = sectionDataCacheRef.current[sectionPage.id]?.properties
        ?? pagePropertiesCacheRef.current[sectionPage.id];
      // On first load there is no cache yet, so persisted metadata remains the
      // source until the engine finishes loading.
      const resolved = resolvePageRenderProperties(notebook, sectionPage, cachedProperties);
      const existing = prev.get(sectionPage.id);
      if (existing && arePagePropertiesShallowEqual(existing, resolved)) {
        next.set(sectionPage.id, existing);
      } else {
        allEqual = false;
        next.set(sectionPage.id, resolved);
      }
    }
    return allEqual ? prev : next;
  }, [currentSectionPages, notebook, sectionDataRevision]);
  useLayoutEffect(() => {
    prevResolvedSectionPropsRef.current = resolvedSectionProperties;
  }, [resolvedSectionProperties]);

  const [logicalScrollBases, setLogicalScrollBases] = useState<Record<string, number>>({});
  const rebaseLogicalScroll = useCallback((pageId: string, base: number, delta: number) => {
    const container = containerRef.current;
    // Only the editing owner can recenter the shared scroll viewport. An
    // inactive Infinite neighbor must not pull a manually selected page away.
    if (!container || focusedPageIdRef.current !== pageId || notebookEngine.getDrawingOwnership().pageId !== pageId) return;
    const scrollTop = container.scrollTop;
    flushSync(() => setLogicalScrollBases(previous => ({ ...previous, [pageId]: base })));
    container.scrollTop = scrollTop - delta * notebookEngine.viewport.getState().scale;
  }, [notebookEngine]);
  const layoutConfig = useMemo(() => resolveNotebookPageLayout(
    currentSectionPages.map(sectionPage => {
      const props = resolvedSectionProperties.get(sectionPage.id) ?? pageProperties;
      return {
        id: sectionPage.id,
        properties: props.pageSize === 'Infinite' || props.layoutMode === 'document'
          ? { ...props, layoutExtent: Math.min(LOGICAL_SCROLL_WINDOW, props.layoutExtent ?? 1123) }
          : props,
      };
    }),
    spreadMode,
    scrollDirection,
  ), [currentSectionPages, resolvedSectionProperties, spreadMode, scrollDirection]);
  layoutTotalRef.current = { width: layoutConfig.totalWidth, height: layoutConfig.totalHeight };
  const sectionAppearanceReady = currentSectionPages.every(sectionPage =>
    hasAuthoritativePageAppearance(sectionPage, sectionDataCacheRef.current[sectionPage.id]?.properties)
    || hasAuthoritativePageAppearance(sectionPage, pagePropertiesCacheRef.current[sectionPage.id]),
  );
  // Auto-fit zoom to fill ~85% of workspace width on initial section load.
  // Exclude paperDimensions.width so Research Space expansion and scrolling
  // between pages of differing widths never rescale or ping-pong zoom.
  const hasAutoZoomed = useRef(false);
  const fittedViewportRef = useRef('');
  const fittedScaleRef = useRef<number | null>(null);
  const fittedPaperWidthRef = useRef<number | null>(null);
  const fittedSectionRef = useRef('');
  const hasSectionPages = currentSectionPages.length > 0;
  useEffect(() => {
    if (!sectionAppearanceReady || !hasSectionPages || containerSize.width === 0) return;
    const sectionKey = `${notebook?.id ?? ''}:${activeNotebookSectionId ?? ''}`;
    if (fittedSectionRef.current !== sectionKey) {
      hasAutoZoomed.current = false;
      fittedPaperWidthRef.current = null;
    }

    // ResizeObserver's content box also changes when scrollbars appear during
    // zoom or page expansion. Use the stable layout width (excluding page width)
    // to decide whether the viewport itself resized.
    const layoutWidth = containerRef.current?.offsetWidth ?? containerSize.width;
    const fitKey = `${dockFitViewport}:${layoutWidth}:${sectionKey}`;
    const viewportChanged = fittedViewportRef.current !== fitKey;
    const phoneResized = dockFitViewport && viewportChanged;
    const wasAutoFitted = fittedScaleRef.current !== null
      && Math.abs(notebookEngine.viewport.getState().scale - fittedScaleRef.current) < 0.001;
    const changedComposition = fittedViewportRef.current !== ''
      && !fittedViewportRef.current.startsWith(`${dockFitViewport}:`);
    if (hasAutoZoomed.current && (!viewportChanged || (!phoneResized && !wasAutoFitted && !changedComposition))) return;

    const initialProperties = (activePageId ? resolvedSectionProperties.get(activePageId) : undefined)
      ?? (focusedPageId ? resolvedSectionProperties.get(focusedPageId) : undefined)
      ?? (currentSectionPages[0] ? resolvedSectionProperties.get(currentSectionPages[0].id) : undefined)
      ?? pageProperties;
    const fitPaperWidth = fittedPaperWidthRef.current ?? resolvePageDimensions(initialProperties).width;
    if (fitPaperWidth <= 0) return;

    const targetWidth = dockFitViewport ? containerSize.width - 16 : containerSize.width * 0.85;
    const fitZoom = Math.max(0.25, Math.min(1.75, targetWidth / fitPaperWidth));
    notebookEngine.viewport.setZoom(fitZoom);
    if (dockFitViewport && containerRef.current) containerRef.current.scrollLeft = 0;
    fittedViewportRef.current = fitKey;
    fittedScaleRef.current = fitZoom;
    fittedPaperWidthRef.current = fitPaperWidth;
    fittedSectionRef.current = sectionKey;
    hasAutoZoomed.current = true;
  }, [sectionAppearanceReady, hasSectionPages, containerSize.width, notebookEngine, dockFitViewport, activeNotebookSectionId, notebook?.id]);
  useEffect(() => {
    const goToPosition = (event: Event) => {
      const y = Number((event as CustomEvent).detail?.y);
      const id = focusedPageIdRef.current, container = containerRef.current;
      const props = id ? resolvedSectionProperties.get(id) : undefined;
      if (!id || !container || !Number.isFinite(y) || y < 0 || !(props?.pageSize === 'Infinite' || props?.layoutMode === 'document')) return;
      const extent = props.layoutExtent ?? 1123;
      const point = Math.min(extent - 1, y);
      const base = Math.max(0, Math.min(extent - LOGICAL_SCROLL_WINDOW, point - LOGICAL_SCROLL_WINDOW / 2));
      flushSync(() => setLogicalScrollBases(previous => ({ ...previous, [id]: base })));
      const root = document.getElementById(`page-${id}`);
      if (root) container.scrollTop += root.getBoundingClientRect().top - container.getBoundingClientRect().top + (point - base) * notebookEngine.viewport.getState().scale;
    };
    document.addEventListener('panvas:go-to-logical-y', goToPosition);
    return () => document.removeEventListener('panvas:go-to-logical-y', goToPosition);
  }, [resolvedSectionProperties, notebookEngine]);

  useLayoutEffect(() => {
    const pending = pageGeometryTransitionRef.current;
    const container = containerRef.current;
    if (!pending || !container) return;
    const pageElement = document.getElementById(`page-${pending.pageId}`);
    if (pageElement) {
      const pageRect = pageElement.getBoundingClientRect();
      const nextProperties = resolvedSectionProperties.get(pending.pageId) ?? notebookEngine.getProperties();
      const targetFrame = pending.useSourceFrame
        ? resolvePageSourceViewportFrame(pageRect, nextProperties)
        : pageRect;
      const delta = resolvePageGeometryScrollDelta(pending.anchor, targetFrame);
      container.scrollTo({
        left: Math.max(0, container.scrollLeft + delta.x),
        top: Math.max(0, container.scrollTop + delta.y),
        behavior: 'instant',
      });
    }

    if (pageGeometryReleaseRafRef.current !== null) cancelAnimationFrame(pageGeometryReleaseRafRef.current);
    pageGeometryReleaseRafRef.current = requestAnimationFrame(() => {
      pageGeometryReleaseRafRef.current = requestAnimationFrame(() => {
        if (pageGeometryTransitionRef.current === pending) pageGeometryTransitionRef.current = null;
        pageGeometryReleaseRafRef.current = null;
      });
    });
  }, [pageGeometryTransitionRevision]);

  useEffect(() => () => {
    if (pageGeometryReleaseRafRef.current !== null) cancelAnimationFrame(pageGeometryReleaseRafRef.current);
  }, []);

  // ---- Zoom: imperative GPU-transform anchor-based scroll correction ----
  // Drive active zoom directly on the `.origin-top` surface, outer sizer, and
  // scroll offsets so wheel/pinch ticks trigger zero React re-renders, then settle
  // backing rasters once on idle.
  const applyZoom = useCallback((factor: number, originX: number, originY: number, isGesture = true): boolean => {
    const container = containerRef.current;
    if (!container) return false;

    const oldScale = notebookEngine.viewport.getState().scale;
    const newScale = Math.max(0.25, Math.min(8.0, oldScale * factor));
    if (newScale === oldScale) return false;

    const totalWidth = layoutTotalRef.current.width;
    const pad = isMobileViewportRef.current ? 16 : 64;
    const containerWidth = container.clientWidth || containerSizeRef.current.width;
    const oldW = totalWidth * oldScale;
    const offsetX = Math.max(pad / 2, (containerWidth - oldW) / 2);

    const contentX = container.scrollLeft + originX - offsetX;
    const contentY = container.scrollTop + originY;
    const docX = contentX / oldScale;
    const docY = contentY / oldScale;

    if (isGesture) {
      beginWheelZoomGesture(newScale < oldScale && notebookEngine.viewport.hasRenderWindow());
    } else {
      if (wheelZoomIdleTimerRef.current !== null) {
        clearTimeout(wheelZoomIdleTimerRef.current);
        wheelZoomIdleTimerRef.current = null;
      }
      zoomGestureActiveRef.current = false;
      wheelContainerRectRef.current = null;
      markNavigationActivity();
      const release = wheelZoomReleaseRef.current;
      wheelZoomReleaseRef.current = null;
      release?.();
    }

    applyImperativeZoomDom(newScale, isGesture, containerWidth);
    notebookEngine.viewport.setZoom(newScale);

    const newW = totalWidth * newScale;
    const newOffsetX = Math.max(pad / 2, (containerWidth - newW) / 2);
    container.scrollLeft = Math.max(0, docX * newScale + newOffsetX - originX);
    container.scrollTop = Math.max(0, docY * newScale - originY);
    return true;
  }, [notebookEngine, applyImperativeZoomDom, beginWheelZoomGesture]);

  // Direct panel zoom button (+, -, fit)
  const handlePanelZoom = useCallback((zoomFactor: number) => {
    const container = containerRef.current;
    if (!container) return;
    const currentScale = notebookEngine.viewport.getState().scale;
    const clampedZoom = Math.max(0.25, Math.min(8.0, currentScale * zoomFactor));
    const factor = clampedZoom / currentScale;
    if (factor === 1) return;
    applyZoom(factor, container.clientWidth / 2, container.clientHeight / 2, false);
  }, [notebookEngine, applyZoom]);

  // Continuously flushes accumulated pinch-zoom deltas on animation frames.
  const CONTINUOUS_PINCH_MAX_ABS_DELTA = 50; // px; below this, treat as a touchpad pinch sample
  const pinchAccumulatedDeltaYRef = useRef(0);
  const pinchOriginRef = useRef({ x: 0, y: 0 });
  const pinchFrameRef = useRef<number | null>(null);

  const flushPinchZoom = useCallback(() => {
    pinchFrameRef.current = null;
    const deltaY = pinchAccumulatedDeltaYRef.current;
    if (deltaY === 0) return;
    pinchAccumulatedDeltaYRef.current = 0;

    const factor = Math.exp(-deltaY / 100);
    applyZoom(factor, pinchOriginRef.current.x, pinchOriginRef.current.y, true);
  }, [applyZoom]);

  const schedulePinchFlush = useCallback(() => {
    if (pinchFrameRef.current !== null) return;
    pinchFrameRef.current = requestAnimationFrame(flushPinchZoom);
  }, [flushPinchZoom]);

  useEffect(() => {
    return () => {
      if (pinchFrameRef.current !== null) {
        cancelAnimationFrame(pinchFrameRef.current);
      }
    };
  }, []);

  // Wheel handler: capture zoom with cursor as anchor
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const handleWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();

        const rect = (zoomGestureActiveRef.current && wheelContainerRectRef.current)
          ? wheelContainerRectRef.current
          : (wheelContainerRectRef.current = container.getBoundingClientRect());
        const originX = e.clientX - rect.left;
        const originY = e.clientY - rect.top;

        if (Math.abs(e.deltaY) < CONTINUOUS_PINCH_MAX_ABS_DELTA) {
          pinchAccumulatedDeltaYRef.current += e.deltaY;
          pinchOriginRef.current = { x: originX, y: originY };
          schedulePinchFlush();
        } else {
          const factor = e.deltaY < 0 ? 1.1 : 0.9;
          applyZoom(factor, originX, originY, true);
        }
        return;
      }

      const target = e.target as HTMLElement | null;
      if (target?.closest('pre, .panvas-table-scroll, .tableWrapper, [data-panvas-horizontal-scroll]')) return;
      if (isHorizontalScroll) {
        if (e.deltaY !== 0 && Math.abs(e.deltaX) < Math.abs(e.deltaY)) {
          e.preventDefault();
          const deltaScale = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? container.clientWidth : 1;
          container.scrollLeft += e.deltaY * deltaScale;
        }
        return;
      }
      if (e.deltaX !== 0) {
        const fitsHorizontally = doesContentFitHorizontally(container.scrollWidth, container.clientWidth, 1);
        const locked = lockScrollDelta(e.deltaX, e.deltaY, fitsHorizontally);
        if (locked.dx === 0) {
          e.preventDefault();
          const deltaScale = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? container.clientHeight : 1;
          container.scrollTop += locked.dy * deltaScale;
        }
      }
    };
    container.addEventListener('wheel', handleWheel, { passive: false });
    return () => {
      wheelContainerRectRef.current = null;
      container.removeEventListener('wheel', handleWheel);
    };
  }, [applyZoom, isHorizontalScroll, schedulePinchFlush]);



  // Space held = temporary Hand tool. The override has to be strictly symmetric: it is the
  // only code path that writes a tool mode the user did not choose, so a lost restore shows
  // up as exactly the reported symptom — the engine in one mode, the toolbar labelled with
  // another. Previously the keyup listener was registered on `window` from inside the keydown
  // handler and removed only by a matching Space keyup, so the effect's cleanup could not
  // reclaim it. Losing focus before the keyup (alt-tab, or the native file dialog the image
  // importer opens) left an orphaned listener holding a stale `prevMode` that fired on the
  // next Space, silently reverting the mode with no user action.
  useEffect(() => {
    if (workspaceViewMode !== 'edit') return undefined;
    // Non-null only while the override is engaged; also the restore-once guard.
    let overriddenFrom: NotebookMode | null = null;

    const restore = () => {
      if (overriddenFrom === null) return;
      const previous = overriddenFrom;
      overriddenFrom = null;
      notebookEngine.tools.setMode(previous);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || e.repeat) return;
      if (isEventOrSelectionInsideAi(e.target)) return;
      const target = e.target;
      if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || (target as HTMLElement)?.isContentEditable) return;
      if (overriddenFrom !== null) return;

      const currentMode = notebookEngine.tools.getState().mode;
      if (currentMode === 'hand') return;

      overriddenFrom = currentMode;
      notebookEngine.tools.setMode('hand');
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') restore();
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    // A keyup that lands on another window never reaches us, so blur is the backstop.
    window.addEventListener('blur', restore);

    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', restore);
      restore();
    };
  }, [notebookEngine, workspaceViewMode]);

  // Viewport-level panning: Hand tool (left button).
  //
  // These listeners belong on the `.notebook-viewport` scroll container, NOT on a page
  // canvas. Panning is a viewport concern: the gesture must work when it starts on an
  // inter-page gap, a side margin, or a page that is not the focused one. The previous
  // design bound panning to the single focused page's <canvas> inside InputManager, so a
  // drag only panned when it happened to begin inside that one rectangle — and starting
  // on a non-focused page instead triggered page activation, which tore the engine down
  // mid-gesture. The container is an ancestor of every page, gap and margin, so ordinary
  // event bubbling covers all of them with one binding (this is scoped delegation on an
  // element we already own, not a global window listener).
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    // Anchors are captured once per gesture and each move computes an ABSOLUTE target
    // from them. Accumulating per-move deltas — and rebasing the anchor each move, as the
    // old code did — permanently discards whatever the scroller clamps at a boundary or
    // rounds off at fractional display scaling, which is what made the content lag
    // behind the cursor and stutter on scaled displays.
    let activePointerId: number | null = null;
    let releaseNavigation: (() => void) | null = null;
    let startClientX = 0;
    let startClientY = 0;
    let startScrollLeft = 0;
    let startScrollTop = 0;

    const isPanGesture = (e: PointerEvent): boolean => {
      // Touch is left to the container's native scrolling; capturing it here would apply
      // the gesture twice. Touch over the focused canvas (where `touch-action: none`
      // suppresses native scrolling) is still handled by InputManager.
      if (e.pointerType === 'touch') return false;
      return e.button === 0 && notebookEngine.tools.getState().mode === 'hand';
    };

    const onPointerDown = (e: PointerEvent) => {
      if (activePointerId !== null || !isPanGesture(e)) return;

      // Suppress text selection, drag-start and focus changes for the duration
      // of the Hand drag. Middle-click is deliberately left untouched so the
      // scroll container keeps Chromium's native autoscroll, as the PDF viewer does.
      e.preventDefault();

      activePointerId = e.pointerId;
      container.dataset.panActive = 'true';
      container.dataset.panSource = 'hand';
      container.dataset.panPointer = String(e.pointerId);
      releaseNavigation = navigationGestures.begin();
      startClientX = e.clientX;
      startClientY = e.clientY;
      startScrollLeft = container.scrollLeft;
      startScrollTop = container.scrollTop;

      // Capture on the container keeps the gesture alive when the pointer moves over a
      // child, leaves the viewport, or is released outside the window.
      try {
        container.setPointerCapture(e.pointerId);
      } catch (err) {
        // Ignore DOMException if the pointer is already gone
      }
    };

    const finishGesture = (pointerId?: number, releaseCapture = true) => {
      if (activePointerId === null || (pointerId !== undefined && pointerId !== activePointerId)) return;
      const finishedPointerId = activePointerId;
      activePointerId = null;
      container.dataset.panActive = 'false';
      delete container.dataset.panSource;
      delete container.dataset.panPointer;
      if (releaseCapture) {
        try {
          if (container.hasPointerCapture(finishedPointerId)) {
            container.releasePointerCapture(finishedPointerId);
          }
        } catch (err) {
          // Ignore DOMException if capture is already lost
        }
      }
      const release = releaseNavigation;
      releaseNavigation = null;
      release?.();
    };

    const onPointerMove = (e: PointerEvent) => {
      if (e.pointerId !== activePointerId) return;
      // Some display/window transitions drop pointerup but still deliver a final move with
      // no button held. End the capture instead of leaving an old Hand gesture in charge of
      // later pointer events (including toolbar clicks).
      if (e.pointerType !== 'touch' && e.buttons === 0) {
        finishGesture(e.pointerId);
        return;
      }
      const fitsHorizontally = doesContentFitHorizontally(container.scrollWidth, container.clientWidth, 1);
      const locked = lockScrollDelta(e.clientX - startClientX, e.clientY - startClientY, fitsHorizontally);
      container.scrollLeft = fitsHorizontally ? 0 : startScrollLeft - locked.dx;
      container.scrollTop = startScrollTop - locked.dy;
    };

    const endGesture = (e: PointerEvent) => finishGesture(e.pointerId);
    const onLostPointerCapture = (e: PointerEvent) => finishGesture(e.pointerId, false);
    const onWindowBlur = () => finishGesture();
    const unsubscribeTools = notebookEngine.tools.subscribe((state) => {
      // A Hand gesture cannot remain authoritative after the user selects
      // another tool.
      if (state.mode !== 'hand') finishGesture();
    });

    container.addEventListener('pointerdown', onPointerDown);
    container.addEventListener('pointermove', onPointerMove);
    container.addEventListener('pointerup', endGesture);
    container.addEventListener('pointercancel', endGesture);
    container.addEventListener('lostpointercapture', onLostPointerCapture);
    window.addEventListener('blur', onWindowBlur);

    return () => {
      container.removeEventListener('pointerdown', onPointerDown);
      container.removeEventListener('pointermove', onPointerMove);
      container.removeEventListener('pointerup', endGesture);
      container.removeEventListener('pointercancel', endGesture);
      container.removeEventListener('lostpointercapture', onLostPointerCapture);
      window.removeEventListener('blur', onWindowBlur);
      unsubscribeTools();
      // If the effect is torn down mid-gesture, also release capture and flush any deferred
      // focus transfer instead of leaving either state latched.
      finishGesture();
    };
    // `activePageId` was in this dependency list but nothing in the effect reads it. Because
    // the scroll observer updates activePageId while a Hand drag is scrolling the container,
    // that dependency re-ran the effect *during* the gesture: the cleanup removed the
    // listeners and the fresh closure started with `activePointerId = null`, so the drag went
    // dead the moment it crossed a page boundary. The gesture state lives in this closure, so
    // the effect must only re-run when the engine identity changes, or when the viewport
    // element itself appears or disappears.
  }, [notebookEngine, hasActivePage, navigationGestures]);

  // The page canvas opts out of browser gestures so single-finger ink and
  // selection stay exact. Put a two-finger viewport controller on the actual
  // scroll surface so pinch/pan starts naturally on paper rather than only in
  // the surrounding margin.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let mode = notebookEngine.tools.getState().mode;
    return attachTwoFingerViewportGesture({
      target: container,
      minScale: 0.25,
      maxScale: 8,
      getScale: () => notebookEngine.viewport.getState().scale,
      setScale: scale => {
        zoomGestureActiveRef.current = true;
        applyImperativeZoomDom(scale, true);
        notebookEngine.viewport.setZoom(scale);
      },
      cancelActivePointerInteraction: () => notebookEngine.input.cancelActivePointerInteraction(),
      navigationGestures,
      subscribeCancellation: cancel => notebookEngine.tools.subscribe(state => {
        if (state.mode === mode) return;
        mode = state.mode;
        cancel();
      }),
      getContentOffset: scale => ({ x: Math.max((container.clientWidth - layoutConfig.totalWidth * scale) / 2, dockFitViewport ? 8 : 32), y: 0 }),
    });
  }, [notebookEngine, hasActivePage, layoutConfig.totalWidth, dockFitViewport, navigationGestures, applyImperativeZoomDom]);


  // Central persistence writer for drawing data. Every notebook save goes
  // through the persistence queue so a failed target lookup, a failed write,
  // and a later retry all share one ordered state machine. The queue marks a
  // revision scheduled only after the target resolves, and it keeps failed
  // immutable snapshots for automatic and lifecycle-boundary retries.
  const lastSaveErrorToastAtRef = useRef(0);
  drawingPersistenceCallbacksRef.current = {
    resolveTarget: (snapshot): DrawingSaveTarget | 'stale' | null => {
      const pageId = snapshot.saveTargetSheetId;
      const { notebookPages: allPages, notebooks: allNotebooks, workspaces: allWorkspaces } = useWorkspaceStore.getState();
      const targetPage = allPages.find(p => p.id === pageId) ?? notebookPages.find(p => p.id === pageId);
      if (!targetPage) return null;
      if (targetPage.deletedAt) return 'stale';
      const targetNotebook = allNotebooks.find(n => n.id === targetPage.notebookId) ?? notebooks.find(n => n.id === targetPage.notebookId);
      if (!targetNotebook) return null;
      if (targetNotebook.deletedAt) return 'stale';
      if (targetNotebook.id !== snapshot.documentId) return 'stale';
      const targetWorkspace = allWorkspaces.find(w => w.id === targetNotebook.workspaceId) ?? workspaces.find(w => w.id === targetNotebook.workspaceId);
      if (!targetWorkspace) return null;
      if (targetWorkspace.deletedAt) return 'stale';
      return { workspaceId: targetWorkspace.id, notebookId: targetNotebook.id };
    },
    encode: snapshot => {
      const pageId = snapshot.saveTargetSheetId;
      recordHandwritingTraceMarker('stringifyStarted', { pageId, revision: snapshot.drawingRevision });
      // Immutable snapshots retain their already computed JSON. This is the
      // same encoding sent through notebook:saveDrawing, so retries do not
      // re-serialize a multi-megabyte page while the user is drawing.
      const json = drawingSnapshotJson(snapshot.data);
      rememberDrawingSnapshotJson(snapshot.data, json);
      recordHandwritingTraceMarker('stringifyEnded', { pageId, revision: snapshot.drawingRevision });
      return json;
    },
    save: (target, data, snapshot) => pageAudioPersistence.saveDrawing({
      ...target,
      pageId: snapshot.saveTargetSheetId,
    }, data),
    onSaveStarted: snapshot => recordHandwritingTraceMarker('saveStarted', {
      pageId: snapshot.sheetId,
      revision: snapshot.drawingRevision,
    }),
    onScheduled: (snapshot) => {
      const pageId = snapshot.saveTargetSheetId;
      publishSnapshotPageData(snapshot, snapshot.data);
      recordHandwritingTraceMarker('ipcSaveStart', { pageId, revision: snapshot.drawingRevision });
    },
    onSaved: (snapshot, savedData, completion) => {
      const pageId = snapshot.saveTargetSheetId;
      recordHandwritingTraceMarker('ipcSaveEnd', { pageId, revision: snapshot.drawingRevision, ok: true });
      // The persisted result belongs to this exact snapshot. If the live
      // engine has produced a newer cache entry while the write was in
      // flight, keep that newer entry visible instead of rolling the page
      // back until the next interaction.
      publishSnapshotPageData(snapshot, savedData);
      if (!completion.latestScheduled || !completion.latestPersisted) return;
      if (latestCapturedDrawingRef.current.get(snapshot.sheetId)?.drawingRevision === snapshot.drawingRevision) {
        latestCapturedDrawingRef.current.delete(snapshot.sheetId);
      }
      if (focusedPageIdRef.current === pageId) notebookEngine.audio.setAll(savedData.audioNotes);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('panvas:notebook-content-changed', { detail: { pageId } }));
      }
    },
    onFailed: (snapshot, err, context) => {
      const pageId = snapshot.saveTargetSheetId;
      recordHandwritingTraceMarker('ipcSaveEnd', { pageId, revision: snapshot.drawingRevision, ok: false });
      console.error('[NotebookRenderer] drawing save failed:', err);
      const now = Date.now();
      if (now - lastSaveErrorToastAtRef.current > 10000) {
        lastSaveErrorToastAtRef.current = now;
        useUIStore.getState().showToast(
          context.willRetry
            ? 'Save failed. Your changes are kept in memory and will retry automatically.'
            : 'Save failed. Your changes are kept in memory and will retry when you edit or leave the page.',
          'error',
        );
      }
    },
    onStatus: (snapshot, status) => {
      useCanvasStore.getState().setSaveStatusForPage(snapshot.saveTargetSheetId, snapshot.sequence, status);
    },
  };
  const persistDrawing = useCallback((snapshot: PageOwnedDrawing | null) => {
    if (snapshot) drawingPersistenceRef.current?.persist(snapshot);
  }, []);
  persistDrawingRef.current = persistDrawing;

  // Debounced writes belong to immutable page snapshots, not to a particular
  // render/effect instance. Rebinding subscriptions while scrolling must not
  // discard the final sheet's pending edit. A genuine unmount flushes both
  // queues before their timers are cleared.
  useEffect(() => {
    drawingPersistenceRef.current?.setRetriesEnabled(true);
    const flushNow = () => {
      drawingSaveSchedulerRef.current?.flush();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flushNow();
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('blur', flushNow);
      window.addEventListener('beforeunload', flushNow);
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibility);
    }
    return () => {
      if (typeof window !== 'undefined') {
        window.removeEventListener('blur', flushNow);
        window.removeEventListener('beforeunload', flushNow);
      }
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibility);
      }
      const pendingProperty = pendingPropertySaveRef.current;
      pendingPropertySaveRef.current = null;
      if (propertySaveTimeoutRef.current) clearTimeout(propertySaveTimeoutRef.current);
      propertySaveTimeoutRef.current = null;
      if (pendingProperty) persistDrawingRef.current(pendingProperty);
      drawingSaveSchedulerRef.current?.flush();
      if (deferredSaveTimerRef.current) clearTimeout(deferredSaveTimerRef.current);
      for (const snapshot of deferredPageSavesRef.current.values()) persistDrawingRef.current(snapshot);
      deferredPageSavesRef.current.clear();
      // Lifecycle boundary: attempt failed snapshots immediately, then stop
      // scheduling timers so an unmounted renderer cannot retry forever.
      drawingPersistenceRef.current?.flushFailed();
      drawingPersistenceRef.current?.setRetriesEnabled(false);
    };
  }, [notebookEngine]);

  // In-Memory Section Data Cache
  const focusedPage = notebookPages.find(item => item.id === focusedPageId) ?? page;
  const focusedSectionTitle = notebookSections.find(s => s.id === focusedPage?.sectionId)?.name ?? null;
  const focusedPageIdx = currentSectionPages.findIndex(p => p.id === focusedPage?.id);

  const activeSurfaceMetaRef = useRef({
    workspaceId: workspace?.id ?? null,
    notebookId: notebook?.id ?? null,
    sectionId: focusedPage?.sectionId ?? null,
    pageId: focusedPage?.id ?? null,
    title: focusedPage?.title ?? null,
    notebookTitle: notebook?.name ?? null,
    sectionTitle: focusedSectionTitle,
    pageNumber: focusedPageIdx >= 0 ? focusedPageIdx + 1 : null,
    totalPages: currentSectionPages.length > 0 ? currentSectionPages.length : null,
    editor: activeEditor as Editor | null,
  });
  activeSurfaceMetaRef.current = {
    workspaceId: workspace?.id ?? null,
    notebookId: notebook?.id ?? null,
    sectionId: focusedPage?.sectionId ?? null,
    pageId: focusedPage?.id ?? null,
    title: focusedPage?.title ?? null,
    notebookTitle: notebook?.name ?? null,
    sectionTitle: focusedSectionTitle,
    pageNumber: focusedPageIdx >= 0 ? focusedPageIdx + 1 : null,
    totalPages: currentSectionPages.length > 0 ? currentSectionPages.length : null,
    editor: activeEditor,
  };
  const getSensiblePastePositionRef = useRef<(contentWidth?: number, contentHeight?: number) => { x: number; y: number }>(
    () => ({ x: 48, y: 48 }),
  );
  useEffect(() => registerActiveSurface({
    kind: 'notebook',
    get workspaceId() { return activeSurfaceMetaRef.current.workspaceId; },
    get notebookId() { return activeSurfaceMetaRef.current.notebookId; },
    get pageId() { return activeSurfaceMetaRef.current.pageId; },
    get title() { return activeSurfaceMetaRef.current.title; },
    getEngine: () => notebookEngine,
    getEditor: () => activeSurfaceMetaRef.current.editor,
    getPageNumber: () => activeSurfaceMetaRef.current.pageNumber,
    getTotalPages: () => activeSurfaceMetaRef.current.totalPages,
    captureSnapshot: async (options) => {
      const meta = activeSurfaceMetaRef.current;
      if (!meta.pageId) return null;
      const summaryData = notebookEngine.getDrawingSummary();
      const parts: string[] = [
        `[Notebook: ${meta.notebookTitle || 'Untitled'} · Section: ${meta.sectionTitle || 'Default'} · Page: ${meta.title || 'Untitled'}${meta.pageNumber && meta.totalPages ? ` (${meta.pageNumber}/${meta.totalPages})` : ''}]`,
      ];

      const templateFields = summaryData.templateFields;
      if (templateFields) {
        const fieldLines = Object.entries(templateFields)
          .map(([key, raw]) => {
            const clean = typeof raw === 'string' ? raw.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() : '';
            return clean ? `${key}: ${clean}` : '';
          })
          .filter(Boolean);
        if (fieldLines.length > 0) parts.push(`[Template fields]\n${fieldLines.join('\n')}`);
      }

      const textObjs = summaryData.texts;
      const extractedTextBlocks: string[] = [];
      for (const obj of textObjs) {
        if (isLegacyStickyPlaceholderContent(obj.content)) continue;
        const txt = extractTipTapJsonText(obj.content).trim();
        if (!txt) continue;
        extractedTextBlocks.push(txt);
        parts.push(isStickyNote(obj) ? `[Sticky note]\n${txt}` : txt);
      }

      const editorText = meta.editor && !meta.editor.isDestroyed ? meta.editor.getText().trim() : '';
      if (editorText) {
        const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
        const normEditor = norm(editorText);
        if (!extractedTextBlocks.some(block => norm(block) === normEditor)) {
          parts.push(`[Active editor]\n${editorText}`);
        }
      }

      if (summaryData.audioNotes.length > 0) {
        parts.push(`[Audio notes: ${summaryData.audioNotes.map(n => n.title || n.fileName).join(', ')}]`);
      }

      const { strokeCount, shapeCount, imageCount } = summaryData;
      const summaryParts = ['Notebook page'];
      if (strokeCount > 0) summaryParts.push(`${strokeCount} stroke${strokeCount === 1 ? '' : 's'}`);
      if (shapeCount > 0) summaryParts.push(`${shapeCount} shape${shapeCount === 1 ? '' : 's'}`);
      if (imageCount > 0) summaryParts.push(`${imageCount} image${imageCount === 1 ? '' : 's'}`);
      if (textObjs.length > 0) summaryParts.push(`${textObjs.length} text block${textObjs.length === 1 ? '' : 's'}`);

      let imageSnapshot: Awaited<ReturnType<typeof compositeContainerCanvasesToJpegAsync>> = null;
      if (options?.includeImage !== false) {
        const escapedId = meta.pageId.replace(/"/g, '\\"');
        const pageEl = containerRef.current?.querySelector(`[id="page-${escapedId}"]`)
          ?? containerRef.current?.querySelector(`[data-page-id="${escapedId}"]`);
        if (pageEl instanceof HTMLElement) {
          imageSnapshot = await compositeContainerCanvasesToJpegAsync(pageEl, {
            maxEdgePx: options?.maxImageEdgePx ?? 1536,
          });
        }
      }

      const { text } = truncateSurfaceText(parts.join('\n\n'), options?.maxTextChars ?? 24000);
      return {
        kind: 'notebook',
        label: meta.title || 'Notebook page',
        workspaceId: meta.workspaceId,
        notebookId: meta.notebookId,
        sectionId: meta.sectionId,
        pageId: meta.pageId,
        pageNumber: meta.pageNumber,
        totalPages: meta.totalPages,
        textContent: text,
        summary: summaryParts.join(' · '),
        ...(imageSnapshot ?? {}),
      };
    },
    applyNotebookEdit: async (req) => {
      const meta = activeSurfaceMetaRef.current;
      const targetPageId = meta.pageId;
      if (!targetPageId || notebookEngine.getDrawingOwnership().pageId !== targetPageId) {
        return { ok: false, summary: '', error: 'page_not_mounted' };
      }
      if (!notebookEngine.drawing.canEditActiveLayer()) {
        return { ok: false, summary: '', error: 'active_layer_locked' };
      }

      const rawContent = Array.isArray((req.tiptapDoc as { content?: unknown[] })?.content)
        ? structuredClone((req.tiptapDoc as { content: any[] }).content)
        : [];
      const incomingBlocks: any[] = rawContent.length > 0
        ? rawContent
        : req.plainText?.trim()
          ? req.plainText.split(/\r?\n/).map(line => ({
              type: 'paragraph',
              content: line ? [{ type: 'text', text: line }] : [],
            }))
          : [];
      if (incomingBlocks.length === 0) {
        return { ok: false, summary: '', error: 'empty_edit_content' };
      }

      const props = notebookEngine.getProperties();
      const allTexts = notebookEngine.texts.getTexts();
      const docBody = allTexts.find(text => text.metadata?.documentRole === 'body');
      const isDocMode = props.layoutMode === 'document' || Boolean(docBody);
      const focusedText = notebookEngine.texts.getFocusedText();
      const editableFreeform = allTexts.filter(
        text => !text.metadata?.audioNoteId
          && !text.metadata?.isVoiceNote
          && !text.metadata?.documentDormantBody
          && notebookEngine.texts.isEditable(text),
      );
      const existingTarget = isDocMode
        ? docBody
        : (focusedText && !focusedText.metadata?.audioNoteId && notebookEngine.texts.isEditable(focusedText)
          ? focusedText
          : editableFreeform[editableFreeform.length - 1]);

      if (existingTarget && !notebookEngine.texts.isEditable(existingTarget)) {
        return { ok: false, summary: '', error: 'target_text_locked' };
      }

      const isSingleEmptyParagraph = (blocks: any[]) =>
        blocks.length === 1
        && blocks[0]?.type === 'paragraph'
        && (!Array.isArray(blocks[0].content) || blocks[0].content.length === 0);

      const liveEditor = existingTarget ? notebookEngine.texts.getEditor(existingTarget.id) : undefined;
      const beforeDoc = liveEditor && !liveEditor.isDestroyed
        ? liveEditor.getJSON()
        : existingTarget?.content;
      const existingBlocks = Array.isArray((beforeDoc as { content?: unknown[] })?.content)
        ? structuredClone((beforeDoc as { content: any[] }).content)
        : [];
      const baseBlocks = isSingleEmptyParagraph(existingBlocks) ? [] : existingBlocks;

      const nextBlocks = req.mode === 'replace'
        ? incomingBlocks
        : req.mode === 'insert_callout'
          ? [...baseBlocks, { type: 'callout', attrs: { icon: 'ℹ', tone: 'note' }, content: incomingBlocks }]
          : [...baseBlocks, ...incomingBlocks];

      let afterContent: Record<string, any> = { type: 'doc', content: nextBlocks };
      try {
        const schema = getNotebookSchema();
        const validated = schema.nodeFromJSON(afterContent);
        validated.check();
        afterContent = validated.toJSON();
      } catch {
        return { ok: false, summary: '', error: 'invalid_tiptap_content' };
      }

      const allStrokes = notebookEngine.drawing.getStrokes();
      const requestedStrokeIds = Array.isArray(req.strokeIds) ? new Set(req.strokeIds) : null;
      const strokesToClear = req.clearInk
        ? allStrokes.filter(
            stroke => notebookEngine.layers.isEditable(stroke.layerId)
              && (!requestedStrokeIds || requestedStrokeIds.has(stroke.id)),
          )
        : [];
      const clearedIdSet = new Set(strokesToClear.map(stroke => stroke.id));
      const originalStrokeOrder = strokesToClear.length > 0 ? structuredClone(allStrokes) : [];
      const sourceStrokes = new Map(strokesToClear.map(stroke => [stroke.id, structuredClone(stroke)]));
      const originalStrokeIds = new Set(originalStrokeOrder.map(stroke => stroke.id));

      const prevDocBodyId = notebookEngine.texts.getDocumentBodyId();
      const activeLayerId = notebookEngine.layers.getActiveLayerId();
      const createdText: TextObject | null = existingTarget
        ? null
        : (() => {
            if (isDocMode) {
              return {
                id: generateId('document'),
                type: 'text',
                x: 0,
                y: 0,
                width: 0,
                height: 0,
                content: structuredClone(afterContent),
                createdAt: Date.now(),
                layerId: activeLayerId,
                metadata: { documentRole: 'body', richTextSchemaVersion: NOTEBOOK_RICH_TEXT_SCHEMA_VERSION },
              };
            }
            const strokeBounds = strokesToClear.length > 0 ? getHandwritingBounds(strokesToClear) : null;
            const boxWidth = strokeBounds
              ? Math.max(320, Math.min(640, Math.ceil(strokeBounds.width + 40)))
              : 420;
            const pos = strokeBounds
              ? { x: Math.max(20, Math.round(strokeBounds.x)), y: Math.max(20, Math.round(strokeBounds.y)) }
              : getSensiblePastePositionRef.current(boxWidth, 140);
            return {
              id: generateId('txt'),
              type: 'text',
              x: pos.x,
              y: pos.y,
              width: boxWidth,
              content: structuredClone(afterContent),
              createdAt: Date.now(),
              layerId: activeLayerId,
              metadata: { richTextSchemaVersion: NOTEBOOK_RICH_TEXT_SCHEMA_VERSION },
            };
          })();

      const targetId = existingTarget ? existingTarget.id : createdText!.id;
      const beforeContentSnapshot = existingTarget ? structuredClone(beforeDoc) : null;
      const beforeMetaSnapshot = existingTarget?.metadata ? structuredClone(existingTarget.metadata) : undefined;
      const afterMetaSnapshot = existingTarget
        ? { ...(beforeMetaSnapshot ?? {}), richTextSchemaVersion: NOTEBOOK_RICH_TEXT_SCHEMA_VERSION }
        : undefined;

      const syncAndPersist = (contentToSync?: any) => {
        if (contentToSync !== undefined) {
          const editor = notebookEngine.texts.getEditor(targetId);
          if (editor && !editor.isDestroyed) {
            editor.commands.setContent(contentToSync, { emitUpdate: false });
          }
        }
        setTextObjects([...notebookEngine.texts.getTexts()]);
        notebookEngine.drawing.redraw();
        persistDrawingRef.current(
          captureEngineOwnedDrawing(notebookEngine, meta.notebookId ?? undefined, targetPageId),
        );
      };

      const command: HistoryCommand = {
        description: req.description
          || (req.clearInk
            ? 'Convert handwriting to notes'
            : req.mode === 'replace'
              ? 'Replace notebook content'
              : req.mode === 'insert_callout'
                ? 'Insert callout'
                : 'Append notebook content'),
        execute: () => {
          if (notebookEngine.getDrawingOwnership().pageId !== targetPageId) return;
          if (clearedIdSet.size > 0) {
            notebookEngine.drawing.setStrokes(
              notebookEngine.drawing.getStrokes().filter(stroke => !clearedIdSet.has(stroke.id)),
              undefined,
              false,
            );
          }
          if (createdText) {
            if (!notebookEngine.texts.getTexts().some(text => text.id === createdText.id)) {
              notebookEngine.texts.addText(structuredClone(createdText));
            }
            if (isDocMode) notebookEngine.texts.setDocumentBodyId(createdText.id);
            syncAndPersist(createdText.content);
          } else {
            const liveTarget = notebookEngine.texts.getTexts().find(text => text.id === targetId);
            if (liveTarget) {
              const nextContent = structuredClone(afterContent);
              liveTarget.content = nextContent;
              liveTarget.metadata = afterMetaSnapshot ? structuredClone(afterMetaSnapshot) : undefined;
              notebookEngine.texts.updateTextContent(targetId, nextContent);
              syncAndPersist(nextContent);
            } else {
              syncAndPersist();
            }
          }
        },
        undo: () => {
          if (notebookEngine.getDrawingOwnership().pageId !== targetPageId) return;
          if (clearedIdSet.size > 0) {
            const currentStrokes = notebookEngine.drawing.getStrokes().filter(stroke => !clearedIdSet.has(stroke.id));
            const currentById = new Map(currentStrokes.map(stroke => [stroke.id, stroke]));
            const restoredOriginalOrder = originalStrokeOrder.flatMap(original => {
              const source = sourceStrokes.get(original.id);
              if (source) return [structuredClone(source)];
              const current = currentById.get(original.id);
              return current ? [structuredClone(current)] : [];
            });
            const laterStrokes = currentStrokes
              .filter(stroke => !originalStrokeIds.has(stroke.id))
              .map(stroke => structuredClone(stroke));
            notebookEngine.drawing.setStrokes([...restoredOriginalOrder, ...laterStrokes], undefined, false);
          }
          if (createdText) {
            notebookEngine.texts.removeText(createdText.id);
            if (isDocMode) notebookEngine.texts.setDocumentBodyId(prevDocBodyId);
            notebookEngine.selection.clearSelection();
            syncAndPersist();
          } else {
            const liveTarget = notebookEngine.texts.getTexts().find(text => text.id === targetId);
            if (liveTarget && beforeContentSnapshot !== null) {
              const prevContent = structuredClone(beforeContentSnapshot);
              liveTarget.content = prevContent;
              liveTarget.metadata = beforeMetaSnapshot ? structuredClone(beforeMetaSnapshot) : undefined;
              notebookEngine.texts.updateTextContent(targetId, prevContent);
              syncAndPersist(prevContent);
            } else {
              syncAndPersist();
            }
          }
        },
      };

      notebookEngine.history.push(command);
      let undone = false;
      const summary = req.clearInk
        ? `Converted ${strokesToClear.length} stroke${strokesToClear.length === 1 ? '' : 's'} into notes on ${meta.title || 'active page'}`
        : `${req.mode === 'replace' ? 'Replaced' : req.mode === 'insert_callout' ? 'Inserted callout on' : 'Updated'} ${meta.title || 'active page'}`;

      return {
        ok: true,
        summary,
        undo: () => {
          if (undone || notebookEngine.getDrawingOwnership().pageId !== targetPageId) return false;
          undone = true;
          if (notebookEngine.history.nextCommand('undo') === command) {
            notebookEngine.history.undo();
          } else {
            command.undo();
          }
          return true;
        },
      };
    },
  }), [notebookEngine]);

  // Keep focusedPageId in sync when activePageId changes
  useEffect(() => {
    const targetPageId = activePageId && currentSectionPages.some(p => p.id === activePageId)
      ? activePageId
      : !focusedPageId
        ? currentSectionPages[0]?.id
        : undefined;
    // A scroll can advance the store and live owner before an older render's
    // passive effect runs. That stale snapshot must not activate the old page.
    if (!targetPageId || activePageId !== useWorkspaceStore.getState().activePageId) return;
    // Focus owns the shared engine and may only move once target data is
    // available. The section preload will update this effect when a cache gap
    // is filled; until then the existing focused page remains authoritative.
    if (notebookEngine.getDrawingOwnership().pageId === targetPageId) {
      if (focusedPageId !== targetPageId) setFocusedPageId(targetPageId);
      return;
    }
    if (sectionDataCacheRef.current[targetPageId]) {
      handleActivatePageRef.current(targetPageId);
    }
  }, [activePageId, focusedPageId, currentSectionPages, sectionDataRevision]);

  const handlePagePropertiesUpdate = useCallback((updates: Partial<PagePropertySet>, sourceTextId?: string) => {
    if (updates.layoutMode && (workspaceViewMode !== 'edit' || focusedPage?.type === 'pdf')) return;
    if (updates.layoutMode === 'document' && !sourceTextId) {
      const texts = notebookEngine.texts.getTexts();
      if (!texts.some(text => text.metadata?.documentRole === 'body' || text.metadata?.documentDormantBody) && texts.some(text => !text.metadata?.audioNoteId)) {
        sourceTextId = documentConversionSource(notebookEngine)?.id;
        if (!sourceTextId) { useUIStore.getState().showToast('Select or edit a text box to use as the document.', 'info'); return; }
      }
    }
    const previousProperties = notebookEngine.getProperties();
    if (updates.pageSize === 'Infinite' && previousProperties.pageSize !== 'Infinite') updates = { ...updates, infiniteWidth: resolveBasePageDimensions(previousProperties).width };
    const noteSpaceKeys: (keyof PagePropertySet)[] = ['extraHeight', 'extraTop', 'extraRight', 'extraBottom', 'extraLeft'];
    const isNoteSpaceChange = noteSpaceKeys.some(key => key in updates);
    const isLineColorChange = updates.ruleLineColor !== undefined;
    const changesDimensions =
      (updates.orientation !== undefined && updates.orientation !== previousProperties.orientation)
      || (updates.pageSize !== undefined && updates.pageSize !== previousProperties.pageSize)
      || isNoteSpaceChange;
    const shouldAnchorGeometry = changesDimensions
      && (isNoteSpaceChange || (updates.pageSize !== 'Infinite' && previousProperties.pageSize !== 'Infinite'));
    const pageId = focusedPageIdRef.current;
    const isPaperColorOnlyChange = isPaperColorOnlyUpdate(updates);
    const applyProperties = (properties: PagePropertySet) => {
      if (shouldAnchorGeometry && pageId) {
        const container = containerRef.current;
        const pageElement = document.getElementById(`page-${pageId}`);
        if (container && pageElement) {
          const containerRect = container.getBoundingClientRect();
          const currentProperties = notebookEngine.getProperties();
          const anchorFrame = isNoteSpaceChange
            ? resolvePageSourceViewportFrame(pageElement.getBoundingClientRect(), currentProperties)
            : pageElement.getBoundingClientRect();
          pageGeometryTransitionRef.current = {
            pageId,
            useSourceFrame: isNoteSpaceChange,
            anchor: capturePageGeometryAnchor(anchorFrame, {
              x: containerRect.left + container.clientWidth / 2,
              y: containerRect.top + container.clientHeight / 2,
            }),
          };
        }
      }
      notebookEngine.setProperties(properties, isPaperColorOnlyChange ? 'appearance' : 'user');
      setPageProperties({ ...properties });
      if (pageId) {
        updateSectionDataCache(previous => {
          const previousData = previous[pageId] || createEmptyDrawingData();
          return { ...previous, [pageId]: { ...previousData, properties: { ...properties } } };
        });
      }
      if (changesDimensions) setPageGeometryTransitionRevision(revision => revision + 1);
      if (!workspace || !notebook || !pageId) return;
      const overrides = derivePagePropertyOverrides(properties, notebook);
      useWorkspaceStore.setState(state => ({
        notebookPages: state.notebookPages.map(item => item.id === pageId
          ? { ...item, pagePropertyOverrides: overrides, updatedAt: Date.now() }
          : item),
      }));
      void notebookRepository.setPagePropertyOverrides(workspace.id, pageId, overrides).then(() => {
        if (useCanvasStore.getState().legacySaveStatus === 'error') {
          useCanvasStore.getState().setSaveStatus('idle');
        }
      }).catch(error => {
        console.error('[NotebookRenderer] page-property metadata save failed:', error);
        useCanvasStore.getState().setSaveStatus('error');
        useUIStore.getState().showToast('Page properties could not be saved.', 'error');
      });
    };
    const nextProperties = { ...previousProperties, ...updates };
    if (updates.layoutMode) {
      const source = sourceTextId ? notebookEngine.texts.getTexts().find(text => text.id === sourceTextId) : undefined;
      if (source && notebookEngine.texts.getEditor(source.id)?.view.composing) {
        useUIStore.getState().showToast('Finish the current text composition before converting.', 'info');
        return;
      }
      if (sourceTextId && (!source || Number(source.metadata?.richTextSchemaVersion ?? 1) > NOTEBOOK_RICH_TEXT_SCHEMA_VERSION || unsupportedNotebookContent(source.content, getNotebookSchema()).length)) {
        useUIStore.getState().showToast('This text requires a compatible Panvas version. Its original content is protected.', 'info');
        return;
      }
      const transition = createDocumentLayoutTransition(notebookEngine, updates.layoutMode, properties => {
        setActiveEditor(null);
        applyProperties(properties);
        if (properties.layoutMode === 'document' && pageId) {
          notebookEngine.tools.setMode('text');
          useUIStore.getState().setDocumentFocusPageId(pageId);
        }
      }, sourceTextId);
      if (transition) { notebookEngine.history.push(transition); return; }
      if (sourceTextId) { useUIStore.getState().showToast('Select an editable text box on a Freeform page to convert.', 'info'); return; }
      if (Object.keys(updates).length === 1 && updates.layoutMode === (previousProperties.layoutMode ?? 'freeform')) return;
    }
    if (isNoteSpaceChange || isLineColorChange) {
      notebookEngine.history.push({
        description: isNoteSpaceChange ? 'Change research space' : 'Change line color',
        execute: () => applyProperties(nextProperties),
        undo: () => applyProperties(previousProperties),
      });
    } else applyProperties(nextProperties);
  }, [notebookEngine, notebook, workspace, updateSectionDataCache, workspaceViewMode, focusedPage?.type]);

  const getConversionText = useCallback(() => {
    return documentConversionSource(notebookEngine);
  }, [notebookEngine]);
  const handleConvertText = useCallback(() => {
    const source = getConversionText();
    if (source) handlePagePropertiesUpdate({ layoutMode: 'document' }, source.id);
  }, [getConversionText, handlePagePropertiesUpdate]);

  const handleApplyPropertiesToAll = useCallback(async (updates: Partial<PagePropertySet>) => {
    if (!workspace || !notebook) throw new Error('No active notebook.');
    const activePage = activePageId ? useWorkspaceStore.getState().notebookPages.find(p => p.id === activePageId && !p.deletedAt) : undefined;
    const targetSectionId = activePage?.sectionId ?? activeNotebookSectionId ?? null;
    if (!targetSectionId) throw new Error('No active section.');
    const targetPages = getExactSectionNotebookPages(useWorkspaceStore.getState().notebookPages, targetSectionId);
    const snapshot: NotebookPropertyBatchSnapshot = {
      notebookId: notebook.id,
      defaultPageProperties: { ...getNotebookPageDefaults(notebook) },
      pages: targetPages.map(item => ({
        pageId: item.id,
        overrides: { ...(item.pagePropertyOverrides ?? {}) },
      })),
    };
    const previousProperties = notebookEngine.getProperties();
    const changesDimensions =
      (updates.orientation !== undefined && updates.orientation !== previousProperties.orientation)
      || (updates.pageSize !== undefined && updates.pageSize !== previousProperties.pageSize);
    if (changesDimensions) {
      const container = containerRef.current;
      const pageId = focusedPageIdRef.current;
      const pageElement = pageId ? document.getElementById(`page-${pageId}`) : null;
      if (container && pageId && pageElement) {
        const containerRect = container.getBoundingClientRect();
        pageGeometryTransitionRef.current = {
          pageId,
          anchor: capturePageGeometryAnchor(pageElement.getBoundingClientRect(), {
            x: containerRect.left + container.clientWidth / 2,
            y: containerRect.top + container.clientHeight / 2,
          }),
        };
      }
    }
    const targetIds = new Set(targetPages.map(item => item.id));
    await Promise.all(targetPages.map(item => {
      const nextOverrides = { ...(item.pagePropertyOverrides ?? {}), ...updates };
      return notebookRepository.setPagePropertyOverrides(workspace.id, item.id, nextOverrides);
    }));
    const now = Date.now();
    useWorkspaceStore.setState(state => ({
      notebookPages: state.notebookPages.map(item => {
        if (!targetIds.has(item.id)) return item;
        return { ...item, pagePropertyOverrides: { ...(item.pagePropertyOverrides ?? {}), ...updates }, updatedAt: now };
      }),
    }));
    updateSectionDataCache(previous => Object.fromEntries(Object.entries(previous).map(([id, data]) => [
      id,
      targetIds.has(id) ? { ...data, properties: { ...data.properties, ...updates } } : data,
    ])));
    notebookEngine.setProperties(updates, isPaperColorOnlyUpdate(updates) ? 'appearance' : 'user');
    setPageProperties(prev => ({ ...prev, ...updates }));
    if (changesDimensions) setPageGeometryTransitionRevision(revision => revision + 1);
    return snapshot;
  }, [activePageId, activeNotebookSectionId, notebookEngine, notebook, workspace, updateSectionDataCache]);

  const handleApplyNoteSpaceToSection = useCallback(async (noteSpace: ReturnType<typeof resolvePageNoteSpace>) => {
    if (!workspace || !notebook) return;
    const activePage = activePageId ? useWorkspaceStore.getState().notebookPages.find(p => p.id === activePageId && !p.deletedAt) : undefined;
    const targetSectionId = activePage?.sectionId ?? activeNotebookSectionId ?? null;
    if (!targetSectionId) {
      useUIStore.getState().showToast('No active section selected', 'error');
      return;
    }
    const targetPages = getExactSectionNotebookPages(useWorkspaceStore.getState().notebookPages, targetSectionId);
    if (!targetPages.length) {
      useUIStore.getState().showToast('No eligible pages in this section', 'info');
      return;
    }
    const updates: Partial<PagePropertySet> = {
      extraTop: noteSpace.top,
      extraRight: noteSpace.right,
      extraBottom: noteSpace.bottom,
      extraLeft: noteSpace.left,
      extraHeight: 0,
    };
    const targetIds = new Set(targetPages.map(item => item.id));
    await Promise.all(targetPages.map(item => {
      const nextOverrides = { ...(item.pagePropertyOverrides ?? {}), ...updates };
      return notebookRepository.setPagePropertyOverrides(workspace.id, item.id, nextOverrides);
    }));
    const now = Date.now();
    useWorkspaceStore.setState(state => ({
      notebookPages: state.notebookPages.map(item => {
        if (!targetIds.has(item.id)) return item;
        return { ...item, pagePropertyOverrides: { ...(item.pagePropertyOverrides ?? {}), ...updates }, updatedAt: now };
      }),
    }));
    updateSectionDataCache(previous => Object.fromEntries(Object.entries(previous).map(([id, data]) => [
      id,
      targetIds.has(id) ? { ...data, properties: { ...data.properties, ...updates } } : data,
    ])));
    notebookEngine.setProperties(updates, 'user');
    setPageProperties(prev => ({ ...prev, ...updates }));
    useUIStore.getState().showToast(`Applied Research Space to ${targetPages.length} ${targetPages.length === 1 ? 'page' : 'pages'} in this section`, 'success');
  }, [activePageId, activeNotebookSectionId, notebook, notebookEngine, updateSectionDataCache, workspace]);

  const handleRestorePropertiesBatch = useCallback(async (snapshot: NotebookPropertyBatchSnapshot) => {
    if (!workspace) throw new Error('No active workspace.');
    await notebookRepository.restorePageDefaults(workspace.id, snapshot);
    const restoredPages = new Map(snapshot.pages.map(entry => [entry.pageId, entry.overrides]));
    useWorkspaceStore.setState(state => ({
      notebooks: state.notebooks.map(item => item.id === snapshot.notebookId
        ? { ...item, defaultPageProperties: { ...snapshot.defaultPageProperties }, updatedAt: Date.now() }
        : item),
      notebookPages: state.notebookPages.map(item => restoredPages.has(item.id)
        ? { ...item, pagePropertyOverrides: { ...restoredPages.get(item.id) }, updatedAt: Date.now() }
        : item),
    }));
    updateSectionDataCache(previous => Object.fromEntries(Object.entries(previous).map(([id, data]) => {
      const overrides = restoredPages.get(id);
      return [id, overrides === undefined ? data : {
        ...data,
        properties: { ...snapshot.defaultPageProperties, ...overrides },
      }];
    })));
    const focusedOverrides = restoredPages.get(focusedPageIdRef.current);
    if (focusedOverrides !== undefined) {
      notebookEngine.setProperties({ ...snapshot.defaultPageProperties, ...focusedOverrides });
    }
  }, [notebookEngine, workspace, updateSectionDataCache]);

  const activeSectionLoadKeyRef = useRef('');
  activeSectionLoadKeyRef.current = `${workspace?.id ?? ''}:${notebook?.id ?? ''}:${activeNotebookSectionId ?? ''}`;

  // Preload section drawing data into memory cache when section changes
  useEffect(() => {
    if (!workspace || !notebook || currentSectionPages.length === 0) return;
    let mounted = true;
    const sectionKey = `${workspace.id}:${notebook.id}:${activeNotebookSectionId ?? ''}`;

    async function preloadSection() {
      const pages = currentSectionPages;
      if (pages.length <= residencyLimitsRef.current.maxSectionCacheEntries) {
        const entries = await Promise.all(
          pages.map(async (p) => {
            const d = await notebookRepository.loadDrawingData(workspace!.id, notebook!.id, p.id);
            const loaded = (d || createEmptyDrawingData()) as DrawingData;
            const data = { ...loaded, properties: resolvePageProperties(notebook, p, loaded.properties) };
            return [p.id, data] as const;
          }),
        );
        if (!mounted || activeSectionLoadKeyRef.current !== sectionKey) return;
        const map: Record<string, DrawingData> = {};
        for (const [id, d] of entries) {
          map[id] = d;
          pagePropertiesCacheRef.current[id] = d.properties;
          // Repository data has no engine revision; a later save from a new
          // engine must replace it rather than matching a stale page revision.
          delete sectionDataRevisionRef.current[id];
        }
        updateSectionDataCache(prev => mergeLoadedPageData(prev, map));
        return;
      }

      // Large section (>24 pages): prioritize active ±3 pages immediately into
      // the full drawing cache, then chunk-scan distant pages' lightweight
      // properties into `pagePropertiesCacheRef` without pinning all strokes.
      const focusIdx = Math.max(
        0,
        pages.findIndex(p => p.id === (currentActivePageIdRef.current ?? focusedPageIdRef.current)),
      );
      const priorityStart = Math.max(0, focusIdx - 3);
      const priorityEnd = Math.min(pages.length - 1, focusIdx + 3);
      const priorityPages: typeof pages = [];
      const distantPages: typeof pages = [];
      for (let i = 0; i < pages.length; i++) {
        if (i >= priorityStart && i <= priorityEnd) priorityPages.push(pages[i]);
        else distantPages.push(pages[i]);
      }

      const priorityEntries = await Promise.all(
        priorityPages.map(async (p) => {
          const d = await notebookRepository.loadDrawingData(workspace!.id, notebook!.id, p.id);
          const loaded = (d || createEmptyDrawingData()) as DrawingData;
          const data = { ...loaded, properties: resolvePageProperties(notebook, p, loaded.properties) };
          return [p.id, data] as const;
        }),
      );
      if (!mounted || activeSectionLoadKeyRef.current !== sectionKey) return;
      const priorityMap: Record<string, DrawingData> = {};
      for (const [id, d] of priorityEntries) {
        priorityMap[id] = d;
        pagePropertiesCacheRef.current[id] = d.properties;
        delete sectionDataRevisionRef.current[id];
      }
      updateSectionDataCache(prev => mergeLoadedPageData(prev, priorityMap));

      let propsChanged = false;
      const CHUNK_SIZE = 8;
      for (let i = 0; i < distantPages.length; i += CHUNK_SIZE) {
        if (!mounted || activeSectionLoadKeyRef.current !== sectionKey) return;
        const batch = distantPages.slice(i, i + CHUNK_SIZE);
        const batchProps = await Promise.all(
          batch.map(async (p) => {
            const existing = sectionDataCacheRef.current[p.id];
            if (existing) {
              return [p.id, existing.properties] as const;
            }
            const d = await notebookRepository.loadDrawingData(workspace!.id, notebook!.id, p.id);
            const loaded = (d || createEmptyDrawingData()) as DrawingData;
            return [p.id, resolvePageProperties(notebook, p, loaded.properties)] as const;
          }),
        );
        if (!mounted || activeSectionLoadKeyRef.current !== sectionKey) return;
        for (const [id, props] of batchProps) {
          if (!arePagePropertiesShallowEqual(pagePropertiesCacheRef.current[id], props)) {
            pagePropertiesCacheRef.current[id] = props;
            propsChanged = true;
          }
        }
        if (i + CHUNK_SIZE < distantPages.length) {
          await new Promise<void>(resolve => setTimeout(resolve, 0));
        }
      }
      if (mounted && propsChanged && activeSectionLoadKeyRef.current === sectionKey) {
        setSectionDataRevision(revision => revision + 1);
      }
    }

    void preloadSection();
    return () => { mounted = false; };
  }, [workspace?.id, notebook?.id, activeNotebookSectionId, currentSectionPageIdsKey, updateSectionDataCache]);

  // Sync focused page data with notebookEngine
  useEffect(() => {
    if (!focusedPageId || !workspace || !notebook) return;
    const requestedPageId = focusedPageId;
    const pageMetadata = currentSectionPageById.get(requestedPageId);
    // Switching notebooks or sections can briefly leave focusedPageId on the
    // outgoing page until the incoming section cache loads and activates.
    if (!pageMetadata || pageMetadata.notebookId !== notebook.id) return;
    let cancelled = false;
    // handleActivatePage binds cached data synchronously before React commits
    // focusedPageId. Re-applying that pre-edit cache from this passive effect can
    // erase a stroke made immediately after a fast scroll/focus transfer.
    if (notebookEngine.getDrawingOwnership().pageId === requestedPageId) return;
    const requestGeneration = ++focusedPageLoadGenerationRef.current;
    const cachedData = sectionDataCacheRef.current[requestedPageId];
    if (cachedData) {
      if (!mayApplyPageLoadToEngine(
        requestedPageId,
        focusedPageIdRef.current,
        requestGeneration,
        focusedPageLoadGenerationRef.current,
      )) return;
      handleActivatePageRef.current(requestedPageId);
    } else {
      notebookRepository.loadDrawingData(workspace.id, notebook.id, requestedPageId).then(loaded => {
        if (cancelled) return;
        const raw = (loaded || createEmptyDrawingData()) as DrawingData;
        const d = { ...raw, properties: resolvePageProperties(notebook, pageMetadata, raw.properties) };
        updateSectionDataCache(prev => prev[requestedPageId] ? prev : { ...prev, [requestedPageId]: d });
        if (!mayApplyPageLoadToEngine(
          requestedPageId,
          focusedPageIdRef.current,
          requestGeneration,
          focusedPageLoadGenerationRef.current,
        )) return;
        handleActivatePageRef.current(requestedPageId);
      }).catch((error) => {
        if (!cancelled) console.warn('[NotebookRenderer] failed to load focused page data:', error);
      });
    }
    return () => { cancelled = true; };
  }, [focusedPageId, workspace?.id, notebook?.id, notebookEngine, currentSectionPageById, updateSectionDataCache]);

  // Safe Autosave: debounced write strictly on user drawing actions
  useEffect(() => {
    const onUserDrawingAction = (reason?: 'document-text') => {
      const currentPageId = focusedPageIdRef.current;
      if (!currentPageId) return;
      const { notebookPages: allPages } = useWorkspaceStore.getState();
      const pageOwner = allPages.find(p => p.id === currentPageId);
      if (!pageOwner || (notebook && pageOwner.notebookId !== notebook.id)) return;
      recordHandwritingTraceMarker('snapshot/captureStarted', { pageId: currentPageId });
      const pageOwnedSnapshot = captureEngineOwnedDrawing(notebookEngine, notebook?.id, currentPageId);
      recordHandwritingTraceMarker('snapshot/captureEnded', {
        pageId: currentPageId,
        revision: pageOwnedSnapshot?.drawingRevision,
      });
      if (!pageOwnedSnapshot) return;
      latestCapturedDrawingRef.current.set(currentPageId, pageOwnedSnapshot);
      sectionDataRevisionRef.current[currentPageId] = pageOwnedSnapshot.drawingRevision;
      // Capture and enqueue every document edit synchronously. Its live editor
      // owns the DOM; publishing identical geometry would rerender the whole
      // notebook per keystroke. Properties, save completion and handoff publish.
      updateSectionDataCache(prev => prev[currentPageId] === pageOwnedSnapshot.data
        ? prev
        : { ...prev, [currentPageId]: pageOwnedSnapshot.data }, false);
      drawingSaveSchedulerRef.current?.enqueue(pageOwnedSnapshot);
    };

    const unsubscribe = notebookEngine.onSceneMutation(onUserDrawingAction);

    return () => {
      unsubscribe();
    };
  }, [notebookEngine, notebook?.id, updateSectionDataCache]);

  useEffect(() => {
    const unsubscribe = notebookEngine.onDrawingGestureLifecycle(active => {
      drawingGestureActiveRef.current = active;
      setDrawingGestureActive(notebookEngine, active);
      recordHandwritingTraceMarker(active ? 'penDown' : 'penUp');
      syncSaveGestureActive();
      if (!active && pendingActivationPageIdRef.current) {
        const deferredTargetId = pendingActivationPageIdRef.current;
        pendingActivationPageIdRef.current = null;
        handleActivatePageRef.current(deferredTargetId);
      }
      if (!active && pendingSectionPublishRef.current) {
        pendingSectionPublishRef.current = false;
        setSectionDataRevision(revision => revision + 1);
      }
    });
    return () => {
      unsubscribe();
      drawingGestureActiveRef.current = false;
      setDrawingGestureActive(notebookEngine, false);
      syncSaveGestureActive();
      pendingActivationPageIdRef.current = null;
    };
  }, [notebookEngine, syncSaveGestureActive]);

  // NOTE: no early return may be placed above this point, and none between here and the JSX.
  // Seventeen hooks are declared below, so bailing out early changes the hook count for the
  // render and React throws "Rendered fewer hooks than during the previous render", tearing
  // down the whole subtree. The `if (!activePageId) return null` guard that used to sit here
  // now lives immediately before the JSX return. Same defect class as the conditional hook
  // already fixed in FloatingTextEditor.
  const currentPageIndex = currentSectionPages.findIndex(p => p.id === activePageId);
  const totalPages = currentSectionPages.length;

  // Keep track of activePageId for asynchronous scroll/pointer callbacks
  currentActivePageIdRef.current = activePageId;
  const isNavigatingRef = useRef<boolean>(false);
  const lastNavigatedPageIdRef = useRef<string>('');
  const currentSectionPagesRef = useRef(currentSectionPages);
  currentSectionPagesRef.current = currentSectionPages;
  // The activePageId this layout effect last observed, so re-runs driven by
  // zoom/positions/section data are not mistaken for navigation requests.
  const layoutActivePageIdRef = useRef<string | null>(null);

  const flushOwnedPageDrawing = useCallback((pageId: string) => {
    // Complete the outgoing gesture before consulting Stage C's revision-keyed capture.
    if (notebookEngine.getDrawingOwnership().pageId === pageId) notebookEngine.input.flushPendingErasing();
    const owner = notebookEngine.getDrawingOwnership();
    const latest = latestCapturedDrawingRef.current.get(pageId);
    const snapshot = latest && latest.drawingRevision === owner.revision
      ? latest
      : captureEngineOwnedDrawing(notebookEngine, notebook?.id, pageId);
    if (snapshot && drawingSaveSchedulerRef.current?.peek()?.sheetId === pageId) drawingSaveSchedulerRef.current.clear();
    persistDrawing(snapshot);
  }, [notebook?.id, notebookEngine, persistDrawing]);

  // Flush any pending drawing changes immediately
  const flushActivePageDrawing = useCallback(() => {
    const pageId = focusedPageIdRef.current;
    if (pageId) flushOwnedPageDrawing(pageId);
  }, [flushOwnedPageDrawing]);

  // Handle immediate page activation on pointerdown or click without jumping the view
  const handleActivatePage = useCallback((targetPageId: string, recordOpen = true) => {
    // Any explicit activation supersedes a passive scroll handoff that has not
    // fired yet. The pending page is no longer the user's current target.
    if (passiveActivationTimerRef.current !== null) {
      clearTimeout(passiveActivationTimerRef.current);
      passiveActivationTimerRef.current = null;
    }
    pendingPassiveActivationRef.current = null;
    // Central protection covers scroll observation, active-page synchronization,
    // direct navigation, and late cache/load arrivals. Queue even the current
    // page: returning to A must replace an earlier pending request for B.
    if (navigationGestures.active) {
      pendingFocusPageIdRef.current = targetPageId;
      return;
    }
    pendingFocusPageIdRef.current = null;
    const activationStartedAt = gate0Profiler.isEnabled() ? performance.now() : 0;
    if (targetPageId === focusedPageIdRef.current && notebookEngine.getDrawingOwnership().pageId === targetPageId) return;

    const activeMemoryData = latestCapturedDrawingRef.current.get(targetPageId)?.data
      ?? deferredPageSavesRef.current.get(targetPageId)?.data;
    if (activeMemoryData) {
      const cached = sectionDataCacheRef.current[targetPageId];
      // The cache entry refreshed at the previous handoff is at least as new as
      // an earlier mutation capture. Keep its identity when the page-owned
      // preview already represents it, so the incoming mount can adopt those
      // pixels instead of replaying the scene. A larger memory snapshot still
      // wins, preserving the recovery path for pages missing cached objects.
      const previewCurrent = Boolean(cached
        && residentDrawingEnginesRef.current.get(targetPageId)?.isSurfaceCurrent(cached));
      if (!cached || (!previewCurrent
        && (activeMemoryData.objects?.length ?? 0) >= (cached.objects?.length ?? 0))) {
        sectionDataCacheRef.current[targetPageId] = activeMemoryData;
        if (activeMemoryData.properties) pagePropertiesCacheRef.current[targetPageId] = activeMemoryData.properties;
        touchSectionDataOrder(targetPageId);
      }
    }

    const incomingData = sectionDataCacheRef.current[targetPageId];
    if (!incomingData) {
      // Never install an empty placeholder into the shared engine for a page
      // that may have persisted objects. Mark it active and let the existing
      // section preload fill this page-ID cache gap before transferring focus.
      // Scroll observation already publishes the passive activation, so only
      // call the store when it is actually behind (explicit pointer activation).
      if (useWorkspaceStore.getState().activePageId !== targetPageId) setActivePage(targetPageId, recordOpen);
      return;
    }

    // Mutations already captured an immutable, page-owned snapshot. Transfer
    // the scheduler's single pending slot to a page-keyed task queue, so an edit
    // on B cannot overwrite A's pending save. Keep the lifecycle fallback for
    // an uncaptured revision; never trade persistence safety for smooth scroll.
    const outgoingPageId = focusedPageIdRef.current;
    if (outgoingPageId) {
      updateSectionDataCache(current => current, true);
      notebookEngine.input.flushPendingErasing();
      const owner = notebookEngine.getDrawingOwnership();
      const latest = latestCapturedDrawingRef.current.get(outgoingPageId);
      if (latest && latest.drawingRevision === owner.revision) {
        if (drawingSaveSchedulerRef.current?.peek()?.sheetId === outgoingPageId) drawingSaveSchedulerRef.current.clear();
        if (drawingPersistenceRef.current?.getScheduledSequence(outgoingPageId) !== latest.sequence) {
          deferredPageSavesRef.current.set(outgoingPageId, latest);
          if (deferredSaveTimerRef.current === null) deferredSaveTimerRef.current = setTimeout(() => {
            deferredSaveTimerRef.current = null;
            const pending = [...deferredPageSavesRef.current.values()];
            deferredPageSavesRef.current.clear();
            for (const snapshot of pending) persistDrawingRef.current(snapshot);
          }, 0);
        }
      } else if (owner.revision !== loadedSceneRevisionRef.current) {
        flushOwnedPageDrawing(outgoingPageId);
      }
    }

    // The previous page's FloatingTextEditor is about to unmount. Its TipTap
    // instance must not remain as the toolbar target while the new page mounts.
    // The next focused editor registers itself through its existing onFocus path.
    setActiveEditor(null);

    // 2. Load the already page-ID-resolved data synchronously. Load-originated
    // history/property notifications carry the engine's new owner and cannot be
    // mistaken for edits to either the outgoing or incoming sheet.
    // React may defer its commit. Reveal the page-owned backing before the
    // engine detaches/clears its old interaction canvas, even in that interval.
    const oldCanvas = notebookEngine.drawing.getCanvasElement();
    const oldSlot = oldCanvas?.closest('[data-page-id]');
    if (outgoingPageId && notebookEngine.getDrawingOwnership().pageId === outgoingPageId) {
      if (notebookEngine.getDrawingOwnership().revision !== loadedSceneRevisionRef.current) {
        const snapshotData = notebookEngine.getDrawingData();
        sectionDataCacheRef.current[outgoingPageId] = snapshotData;
        if (snapshotData.properties) pagePropertiesCacheRef.current[outgoingPageId] = snapshotData.properties;
        touchSectionDataOrder(outgoingPageId);
        sectionDataRevisionRef.current[outgoingPageId] = notebookEngine.getDrawingOwnership().revision;
      }
    }
    const outgoingDrawing = outgoingPageId ? residentDrawingEnginesRef.current.get(outgoingPageId) : undefined;
    const outgoingData = outgoingPageId ? sectionDataCacheRef.current[outgoingPageId] : undefined;
    // Copy the focused live surfaces into the outgoing page-owned preview
    // before unmount clears them. Unlike the DOM fallback below this also
    // preserves every layer canvas. When the preview already represents the
    // outgoing payload, skip the blit: during pure scrolling the live surface
    // was itself adopted from that preview, so a copy would only resample the
    // same pixels and queue another GPU raster.
    const previewCurrent = Boolean(outgoingDrawing && outgoingData
      && outgoingDrawing.isSurfaceCurrent(outgoingData));
    const previewCopied = previewCurrent || Boolean(outgoingDrawing && outgoingData
      && notebookEngine.drawing.copySurfacesTo(outgoingDrawing, outgoingData));
    if (oldSlot?.getAttribute('data-page-id') === outgoingPageId) {
      const backing = oldSlot.querySelector<HTMLElement>('[data-stable-page-visual]');
      const interaction = oldSlot.querySelector<HTMLElement>('[data-live-page-visual]');
      if (!previewCopied && backing && oldCanvas) {
        const backingCanvas = backing.querySelector<HTMLCanvasElement>('canvas[data-committed-page-id]');
        if (backingCanvas && backingCanvas.width > 0 && backingCanvas.height > 0) {
          const backingCtx = backingCanvas.getContext('2d');
          if (backingCtx) {
            backingCtx.clearRect(0, 0, backingCanvas.width, backingCanvas.height);
            backingCtx.drawImage(oldCanvas, 0, 0);
          }
        }
      }
      if (backing) backing.style.visibility = 'visible';
      if (interaction) interaction.style.visibility = 'hidden';
    }
    if (outgoingPageId) residentDrawingEnginesRef.current.get(outgoingPageId)?.retainStrokePaths(notebookEngine.drawing);
    notebookEngine.unmount();
    const incomingImages = residentImageManagersRef.current.get(targetPageId);
    if (incomingImages) notebookEngine.images.adoptDecodedImages(incomingImages,
      (incomingData.objects ?? []).filter(object => object.type === 'image').map(object => object.fileId));
    const incomingDrawing = residentDrawingEnginesRef.current.get(targetPageId);
    notebookEngine.setDrawingData(incomingData, targetPageId, incomingDrawing);
    touchSectionDataOrder(targetPageId);
    // Offer the incoming page-owned preview to the live canvas mount so the
    // focus handoff does not replay the whole scene behind React's commit.
    if (incomingDrawing) notebookEngine.drawing.prepareSurfaceAdoption(incomingDrawing, incomingData);
    if (incomingDrawing) {
      residentDrawingEnginesRef.current.delete(targetPageId);
      residentDrawingEnginesRef.current.set(targetPageId, incomingDrawing);
    }
    loadedSceneRevisionRef.current = notebookEngine.getDrawingOwnership().revision;
    sectionDataRevisionRef.current[targetPageId] = loadedSceneRevisionRef.current;
    focusedPageIdRef.current = targetPageId;

    // 3. Switch focusedPageId & activePageId. Passive scroll has already
    // published activePageId (with recordOpen=false), so avoid a duplicate
    // store write that would rerender every store subscriber and repeat the
    // last-opened IPC update for the same page.
    setFocusedPageId(targetPageId);
    if (useWorkspaceStore.getState().activePageId !== targetPageId) setActivePage(targetPageId, recordOpen);
    if (activationStartedAt) gate0Profiler.event('page-focus-transfer', performance.now() - activationStartedAt, { targetPageId });
  }, [flushOwnedPageDrawing, notebookEngine, setActivePage, navigationGestures, touchSectionDataOrder]);

  handleActivatePageRef.current = handleActivatePage;

  // Passive scroll coalesces its focus transfer until motion settles. The armed
  // timer deliberately lives at component scope: the observer effect re-runs on
  // zoom, page-property, and container changes, and tearing the pending handoff
  // down there silently cancelled the active-page commit (the viewport then
  // snapped back to the originally selected page on the next effect pass).
  const runPassiveActivation = () => {
    passiveActivationTimerRef.current = null;
    const pendingPageId = pendingPassiveActivationRef.current;
    if (!pendingPageId) return;
    // Never transfer focus mid-gesture: a pen-down on the outgoing page must
    // finish before the engine can hand ownership to the dominant page.
    if (drawingGestureActiveRef.current || isNavigatingRef.current) {
      passiveActivationTimerRef.current = setTimeout(runPassiveActivation, 220);
      return;
    }
    pendingPassiveActivationRef.current = null;
    // Compare against the store, not currentActivePageIdRef: the observer's
    // claim already wrote the pending page into that ref, and comparing here
    // skipped the commit whenever no render intervened between the claim and
    // this timer — intermediate pages then never became active.
    if (pendingPageId === useWorkspaceStore.getState().activePageId) return;
    const dominantPage = currentSectionPagesRef.current.find(page => page.id === pendingPageId);
    if (!dominantPage || dominantPage.type === 'pdf') return;
    currentActivePageIdRef.current = dominantPage.id;
    startTransition(() => {
      if (useWorkspaceStore.getState().activePageId !== dominantPage.id) setActivePage(dominantPage.id, false);
      handleActivatePageRef.current(dominantPage.id, false);
    });
  };
  const armPassiveActivation = () => {
    if (passiveActivationTimerRef.current !== null) clearTimeout(passiveActivationTimerRef.current);
    passiveActivationTimerRef.current = setTimeout(runPassiveActivation, 140);
  };
  const schedulePassiveActivation = (dominantPageId: string) => {
    pendingPassiveActivationRef.current = dominantPageId;
    armPassiveActivation();
  };

  const [residentIds, setResidentIds] = useState(() => {
    const initial = residentPageIds(
      layoutConfig.positions,
      0,
      containerSize.height > 0 ? containerSize.height / viewport.scale : 1200,
    );
    if (initial.size === 0 && activePageId) initial.add(activePageId);
    return initial;
  });
  residentIdsRef.current = residentIds;
  useEffect(() => {
    pruneOffscreenDrawingEngines();
  }, [residentIds, focusedPageId, pruneOffscreenDrawingEngines]);

  // On-demand resident loader: ensure scrolling or jumping to any page fetches
  // full drawing payloads for active/focused/resident pages first, plus nearby
  // prefetch neighbors in a single coalesced cache batch.
  useEffect(() => {
    if (!workspace || !notebook || currentSectionPages.length === 0) return;
    const sectionKey = `${workspace.id}:${notebook.id}:${activeNotebookSectionId ?? ''}`;
    let minIdx = Infinity;
    let maxIdx = -1;
    const priorityIds = new Set<string>();
    const activePageIdState = useWorkspaceStore.getState().activePageId;
    if (activePageIdState && currentSectionPageById.has(activePageIdState)) {
      priorityIds.add(activePageIdState);
    }
    if (focusedPageIdRef.current && currentSectionPageById.has(focusedPageIdRef.current)) {
      priorityIds.add(focusedPageIdRef.current);
    }
    for (let i = 0; i < currentSectionPages.length; i += 1) {
      const id = currentSectionPages[i].id;
      if (residentIds.has(id)) {
        priorityIds.add(id);
        if (i < minIdx) minIdx = i;
        if (i > maxIdx) maxIdx = i;
      }
    }

    const prefetchIds = new Set<string>();
    if (maxIdx >= minIdx) {
      const prefetchStart = Math.max(0, minIdx - 2);
      const prefetchEnd = Math.min(currentSectionPages.length - 1, maxIdx + 8);
      for (let i = prefetchStart; i <= prefetchEnd; i += 1) {
        const id = currentSectionPages[i].id;
        if (!priorityIds.has(id)) prefetchIds.add(id);
      }
    }

    const missingIds: string[] = [];
    for (const id of priorityIds) {
      if (sectionDataCacheRef.current[id] || loadingSectionPagesRef.current.has(id)) continue;
      if (currentSectionPageById.has(id)) {
        missingIds.push(id);
      }
    }
    let prefetchCount = 0;
    for (const id of prefetchIds) {
      if (prefetchCount >= 10) break;
      if (sectionDataCacheRef.current[id] || loadingSectionPagesRef.current.has(id)) continue;
      if (currentSectionPageById.has(id)) {
        missingIds.push(id);
        prefetchCount += 1;
      }
    }
    if (missingIds.length === 0) return;
    for (const id of missingIds) loadingSectionPagesRef.current.add(id);
    void Promise.all(
      missingIds.map(async (id) => {
        try {
          const pageMeta = currentSectionPageById.get(id);
          const d = await notebookRepository.loadDrawingData(workspace.id, notebook.id, id);
          const raw = (d || createEmptyDrawingData()) as DrawingData;
          const resolved = { ...raw, properties: resolvePageProperties(notebook, pageMeta, raw.properties) };
          if (activeSectionLoadKeyRef.current !== sectionKey) return null;
          pagePropertiesCacheRef.current[id] = resolved.properties;
          return [id, resolved] as const;
        } finally {
          loadingSectionPagesRef.current.delete(id);
        }
      }),
    ).then((entries) => {
      if (activeSectionLoadKeyRef.current !== sectionKey) return;
      const loadedBatch = entries.filter((entry): entry is readonly [string, DrawingData] => entry !== null);
      if (loadedBatch.length === 0) return;
      const touchesMounted = loadedBatch.some(([id, resolved]) => {
        if (residentIdsRef.current.has(id) || focusedPageIdRef.current === id) return true;
        const prevProps = prevResolvedSectionPropsRef.current.get(id);
        return !prevProps || !arePagePropertiesShallowEqual(prevProps, resolved.properties);
      });
      updateSectionDataCache((prev) => {
        let next: Record<string, DrawingData> | null = null;
        for (const [id, resolved] of loadedBatch) {
          if (prev[id]) continue;
          if (!next) next = { ...prev };
          delete sectionDataRevisionRef.current[id];
          next[id] = resolved;
        }
        return next ?? prev;
      }, touchesMounted);
    });
  }, [residentIds, activePageId, workspace?.id, notebook?.id, activeNotebookSectionId, currentSectionPages, currentSectionPageById, updateSectionDataCache]);

  // Complete pending page activation when switching via sidebar to an uncached page
  // whose drawing payload just arrived from the on-demand resident loader.
  useEffect(() => {
    if (!sectionAppearanceReady || !activePageId) return;
    if (drawingGestureActiveRef.current) return;
    if (notebookEngine.getDrawingOwnership().pageId === activePageId) return;
    if (!sectionDataCacheRef.current[activePageId]) return;
    handleActivatePage(activePageId);
  }, [sectionAppearanceReady, sectionDataRevision, activePageId, notebookEngine, handleActivatePage]);

  const savePositionTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingPositionWriteRef = useRef<{ notebookId: string; pageId: string; scrollX: number; scrollY: number } | null>(null);
  const flushPendingPosition = useCallback(() => {
    if (savePositionTimeoutRef.current !== null) {
      clearTimeout(savePositionTimeoutRef.current);
      savePositionTimeoutRef.current = null;
    }
    const pending = pendingPositionWriteRef.current;
    pendingPositionWriteRef.current = null;
    if (pending) {
      saveNotebookPosition(pending.notebookId, {
        pageId: pending.pageId,
        scrollX: pending.scrollX,
        scrollY: pending.scrollY,
      });
    }
  }, []);
  useEffect(() => () => {
    flushPendingPosition();
  }, [flushPendingPosition]);

  // Real-time visible page detection on vertical scroll (Passive Observational Update)
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let scrollRafId: number | null = null;
    let scrollSaveReleaseTimer: ReturnType<typeof setTimeout> | null = null;

    const holdSaveDuringScroll = () => {
      if (!scrollGestureActiveRef.current) {
        scrollGestureActiveRef.current = true;
        syncSaveGestureActive();
      }
      if (scrollSaveReleaseTimer !== null) clearTimeout(scrollSaveReleaseTimer);
      scrollSaveReleaseTimer = setTimeout(() => {
        scrollSaveReleaseTimer = null;
        scrollGestureActiveRef.current = false;
        syncSaveGestureActive();
      }, 160);
    };

    const updateResidency = (viewportStart: number, viewportSpan: number) => {
      const previous = residentIdsRef.current;
      const next = reuseResidentPageIds(previous, residentPageIds(layoutConfig.positions, viewportStart, viewportSpan, scrollDirection));
      if (next === previous) return;
      residentIdsRef.current = next;
      setResidentIds(next);
    };

    // Focus has to follow the dominant page once scrolling settles. The handoff
    // itself lives at component scope (schedulePassiveActivation above) so an
    // effect re-run from zoom or page-property changes cannot cancel it.
    const observeScroll = () => {
      const scrollStartedAt = gate0Profiler.isEnabled() ? performance.now() : 0;
      let geometryReads = 0;
      if (!container) return;

      const scale = notebookEngine.viewport.getState().scale;
      const viewportStart = (isHorizontalScroll ? container.scrollLeft : container.scrollTop) / scale;
      const viewportSpan = (isHorizontalScroll ? container.clientWidth : container.clientHeight) / scale;
      updateResidency(viewportStart, viewportSpan);
      // The newest scroll-derived claim wins: a pending handoff target counts as
      // current even if a render reset the ref from the (stale) store value.
      const claimedPageId = pendingPassiveActivationRef.current ?? (currentActivePageIdRef.current || '');
      const dominantId = dominantPageId(layoutConfig.positions, viewportStart + viewportSpan / 2,
        claimedPageId, 24 / scale, scrollDirection);
      const dominantPage = dominantId ? currentSectionPageById.get(dominantId) : undefined;

      if (isNavigatingRef.current || pageGeometryTransitionRef.current) return;
      if (notebookEngine.getProperties().pageSize === 'Infinite' && drawingGestureActiveRef.current) return;
      if (notebookEngine.getProperties().layoutMode === 'document' && drawingGestureActiveRef.current) return;
      // Caret scrolling and reflow must not replace the editor's page. This
      // applies to freeform text as well as the flowing document body.
      const textId = notebookEngine.texts.getActiveTextId();
      const textEditor = textId && notebookEngine.texts.getEditor(textId);
      const editingControl = document.activeElement?.closest<HTMLElement>('[data-document-editor]');
      if (textEditor?.view.dom.isConnected && (textEditor.isFocused || textEditor.view.dom.contains(document.activeElement)
        || editingControl?.dataset.documentEditor === textId)) return;

      if (dominantPage && dominantPage.id !== claimedPageId) {
        if (dominantPage.type === 'pdf') {
          // Never allow passive scroll over a PDF preview in NotebookRenderer to hijack activePageId!
          return;
        }
        currentActivePageIdRef.current = dominantPage.id;
        // Suppresses the scroll-to-page layout effect below, which is only meant to react
        // to sidebar/navigator navigation, not to the user's own scrolling.
        lastNavigatedPageIdRef.current = dominantPage.id;
        // Passive scroll must not repeat the last-opened IPC/database write on
        // every page boundary. Explicit pointer/sidebar activation still records.
        // Coalesce the handoff itself until motion settles: committing a focus
        // transfer at every intermediate boundary rerenders the notebook subtree
        // while the user is still scrolling past those pages.
        schedulePassiveActivation(dominantPage.id);
      }
      if (scrollStartedAt) gate0Profiler.event('notebook-scroll-handler', performance.now() - scrollStartedAt, {
        pages: currentSectionPages.length,
        geometryReads,
      });
    };

    const persistPositionDebounced = () => {
      if (notebook?.id && currentActivePageIdRef.current) {
        pendingPositionWriteRef.current = {
          notebookId: notebook.id,
          pageId: currentActivePageIdRef.current,
          scrollX: container.scrollLeft,
          scrollY: container.scrollTop,
        };
      }
      if (savePositionTimeoutRef.current !== null) clearTimeout(savePositionTimeoutRef.current);
      savePositionTimeoutRef.current = setTimeout(() => {
        savePositionTimeoutRef.current = null;
        if (notebook?.id && currentActivePageIdRef.current) {
          pendingPositionWriteRef.current = {
            notebookId: notebook.id,
            pageId: currentActivePageIdRef.current,
            scrollX: container.scrollLeft,
            scrollY: container.scrollTop,
          };
        }
        flushPendingPosition();
      }, 450);
    };

    const onScroll = () => {
      if (wheelZoomIdleTimerRef.current !== null) return;
      holdSaveDuringScroll();
      markNavigationActivity();
      persistPositionDebounced();
      // Keep deferring while wheel/touch motion continues. The handoff runs
      // after the last scroll event, not between two pages the user is passing.
      if (pendingPassiveActivationRef.current) armPassiveActivation();
      if (scrollRafId !== null) return;
      scrollRafId = requestAnimationFrame(() => {
        scrollRafId = null;
        observeScroll();
      });
    };
    const flushScroll = () => {
      if (scrollRafId !== null) cancelAnimationFrame(scrollRafId);
      scrollRafId = null;
      observeScroll();
      if (pendingPassiveActivationRef.current) runPassiveActivation();
      flushPendingPosition();
    };
    flushNavigationScrollRef.current = flushScroll;

    const liveScale = notebookEngine.viewport.getState().scale || 1;
    updateResidency(
      (isHorizontalScroll ? container.scrollLeft : container.scrollTop) / liveScale,
      (isHorizontalScroll ? container.clientWidth : container.clientHeight) / liveScale,
    );
    container.addEventListener('scroll', onScroll, { passive: true });
    const removeWheelFallback = installWorkspaceWheelFallback(() => containerRef.current, {
      isHorizontal: () => isHorizontalScroll,
      onForwardedScroll: () => markNavigationActivity(),
    });
    return () => {
      if (flushNavigationScrollRef.current === flushScroll) flushNavigationScrollRef.current = () => {};
      container.removeEventListener('scroll', onScroll);
      removeWheelFallback();
      if (scrollRafId !== null) {
        cancelAnimationFrame(scrollRafId);
      }
      // The passive-activation and reading-position timers survive observer
      // re-runs cleanly; only component unmount flushes reading position.
      if (scrollSaveReleaseTimer !== null) {
        clearTimeout(scrollSaveReleaseTimer);
        scrollSaveReleaseTimer = null;
      }
      if (scrollGestureActiveRef.current) {
        scrollGestureActiveRef.current = false;
        syncSaveGestureActive();
      }
    };
  }, [currentSectionPages, setActivePage, layoutConfig.positions, containerSize.height, containerSize.width, isHorizontalScroll, scrollDirection, notebookEngine, syncSaveGestureActive, flushPendingPosition]);

  // Scroll to active page when activePageId changes from sidebar/navigator clicks
  useLayoutEffect(() => {
    if (!sectionAppearanceReady) return;
    if (!activePageId) return;
    // Re-runs driven by zoom, layout, or section data are not navigation: the
    // viewport must stay where the user put it. Record every observed page
    // change BEFORE the claimed-navigation skip — a passive commit that skips
    // here still changes the active page, and a later sidebar/navigator click
    // on the previously active page must navigate to it.
    if (layoutActivePageIdRef.current === activePageId) return;
    layoutActivePageIdRef.current = activePageId;
    if (activePageId === lastNavigatedPageIdRef.current) return;

    if (drawingGestureActiveRef.current) {
      pendingActivationPageIdRef.current = activePageId;
      return;
    }

    handleActivatePage(activePageId);

    const isDrawingActive = drawingGestureActiveRef.current || isDrawingRecentlyActive(2000);

    const scrollToTarget = () => {
      if (isDrawingActive) {
        lastNavigatedPageIdRef.current = activePageId;
        return true;
      }

      const pageElem = document.getElementById(`page-${activePageId}`);
      const container = containerRef.current;
      if (!container) return false;

      if (pageElem) {
        const containerRect = container.getBoundingClientRect();
        const pageRect = pageElem.getBoundingClientRect();
        const relativeTop = pageRect.top - containerRect.top;
        const relativeBottom = pageRect.bottom - containerRect.top;

        // If the page element is already fully or comfortably visible in the viewport,
        // avoid instant scroll snap so we don't jump 400px and push lines off-screen.
        const isComfortablyVisible = relativeTop >= -24 && relativeBottom <= containerRect.height + 60;
        const pageOutsideHorizontalViewport = pageRect.left < containerRect.left || pageRect.right > containerRect.right;

        if (isComfortablyVisible && !pageOutsideHorizontalViewport) {
          lastNavigatedPageIdRef.current = activePageId;
          return true;
        }

        const shouldTryInitialRestore = Boolean(notebook?.id && initialRestoredNotebookRef.current !== notebook.id);
        if (shouldTryInitialRestore && notebook?.id) {
          initialRestoredNotebookRef.current = notebook.id;
        }
        const savedPosition = shouldTryInitialRestore && notebook?.id
          ? getNotebookPosition(notebook.id)
          : null;
        if (savedPosition && savedPosition.pageId === activePageId) {
          const targetScrollLeft = typeof savedPosition.scrollX === 'number' ? savedPosition.scrollX : container.scrollLeft;
          const targetScrollTop = typeof savedPosition.scrollY === 'number' ? savedPosition.scrollY : (container.scrollTop + relativeTop - 24);
          isNavigatingRef.current = true;
          container.scrollTo({ left: targetScrollLeft, top: Math.max(0, targetScrollTop), behavior: 'instant' });
          lastNavigatedPageIdRef.current = activePageId;
          setTimeout(() => {
            isNavigatingRef.current = false;
          }, 150);
          return true;
        }

        const targetScrollLeft = pageOutsideHorizontalViewport
          ? Math.max(0, container.scrollLeft + pageRect.left - containerRect.left - (container.clientWidth - pageRect.width) / 2)
          : container.scrollLeft;
        const targetScrollTop = container.scrollTop + relativeTop - 24;

        isNavigatingRef.current = true;
        container.scrollTo({ left: targetScrollLeft, top: Math.max(0, targetScrollTop), behavior: 'instant' });
        lastNavigatedPageIdRef.current = activePageId;
        setTimeout(() => {
          isNavigatingRef.current = false;
        }, 150);
        return true;
      } else {
        const pos = layoutConfig.positions.find(p => p.id === activePageId);
        if (pos && container) {
          const liveScale = notebookEngine.viewport.getState().scale;
          const targetScrollTop = isHorizontalScroll ? container.scrollTop : Math.max(0, pos.y * liveScale - 24);
          const targetScrollLeft = isHorizontalScroll
            ? Math.max(0, pos.x * liveScale - 24)
            : spreadMode
              ? Math.max(0, pos.x * liveScale - (container.clientWidth - pos.width * liveScale) / 2)
              : container.scrollLeft;
          isNavigatingRef.current = true;
          container.scrollTo({ left: targetScrollLeft, top: targetScrollTop, behavior: 'instant' });
          lastNavigatedPageIdRef.current = activePageId;
          setTimeout(() => {
            isNavigatingRef.current = false;
          }, 150);
          return true;
        }
      }
      return false;
    };

    if (!scrollToTarget()) {
      const raf = requestAnimationFrame(() => {
        scrollToTarget();
      });
      return () => cancelAnimationFrame(raf);
    }
  }, [activePageId, currentSectionPages, handleActivatePage, layoutConfig.positions, sectionAppearanceReady, spreadMode, isHorizontalScroll, notebookEngine]);

  // Track stylus contact so Windows press-and-hold never pops open a context
  // menu while writing with a pen, pencil, marker, highlighter, shape, or eraser.
  const lastPenPointerAtRef = useRef(0);
  const lastPointerTypeRef = useRef<string>('');

  // Context Menu State
  const [contextMenu, setContextMenu] = useState<ContextMenuState>({
    isOpen: false,
    x: 0,
    y: 0,
    hasSelection: false,
    isTextEditing: false,
    canUndo: false,
    canRedo: false,
    canConvertHandwriting: false,
  });
  useEffect(() => { setContextMenu(previous => (previous.isOpen || previous.editor ? { ...previous, isOpen: false, editor: null } : previous)); }, [activePageId]);

  // Sensible position for pasted content (viewport center on focused/active page)
  const getSensiblePastePosition = useCallback((contentWidth = 300, contentHeight = 100): { x: number; y: number } => {
    const container = containerRef.current;
    const targetPageId = focusedPageId || activePageId;
    const pageElem = targetPageId ? document.getElementById(`page-${targetPageId}`) : null;

    if (!container || !pageElem) {
      return {
        x: Math.max(20, Math.round((paperDimensions.width - contentWidth) / 2)),
        y: Math.max(20, Math.round(paperDimensions.height / 3))
      };
    }

    const pageRect = pageElem.getBoundingClientRect();
    const viewportRect = container.getBoundingClientRect();

    const visibleTop = Math.max(pageRect.top, viewportRect.top);
    const visibleBottom = Math.min(pageRect.bottom, viewportRect.bottom);

    let pageCenterY = paperDimensions.height / 3;
    if (visibleBottom > visibleTop) {
      const visibleCenterY = (visibleTop + visibleBottom) / 2;
      pageCenterY = (visibleCenterY - pageRect.top) / (notebookEngine.viewport.getState().scale || 1) + (targetPageId ? logicalScrollBases[targetPageId] ?? 0 : 0);
    }

    const x = Math.max(20, Math.min(paperDimensions.width - contentWidth - 20, Math.round((paperDimensions.width - contentWidth) / 2)));
    const y = Math.max(20, Math.min(paperDimensions.height - contentHeight - 20, Math.round(pageCenterY - contentHeight / 2)));

    return { x, y };
  }, [focusedPageId, activePageId, paperDimensions, notebookEngine, logicalScrollBases]);
  getSensiblePastePositionRef.current = getSensiblePastePosition;

  // Sticky notes use the existing text/selection/persistence pipeline. The
  // toolbar and slash menu intentionally communicate through a narrow DOM
  // event so neither surface needs to know about page storage internals.
  useEffect(() => {
    const createSticky = () => {
      if (!notebookEngine.drawing.canEditActiveLayer()) return;
      const targetPageId = focusedPageIdRef.current || activePageId;
      if (!targetPageId) return;

      const position = getSensiblePastePosition(STICKY_NOTE_WIDTH, STICKY_NOTE_MIN_HEIGHT);
      const sticky = createStickyNote({
        id: generateId('txt'),
        x: position.x,
        y: position.y,
      });
      sticky.zIndex = notebookEngine.allocateNextZIndex();

      const insert = () => {
        if (!notebookEngine.texts.getTexts().some(text => text.id === sticky.id)) {
          notebookEngine.texts.addText(sticky);
        }
        setTextObjects([...notebookEngine.texts.getTexts()]);
        setLayerRevision(v => v + 1);
        notebookEngine.selection.clearSelection();
        notebookEngine.selection.select(sticky.id, 'text', false);
        notebookEngine.tools.setMode('text');
        notebookEngine.drawing.redraw();
        notebookEngine.input.notifyChange();
      };

      insert();
      notebookEngine.history.pushExecuted({
        description: 'Create sticky note',
        execute: insert,
        undo: () => {
          notebookEngine.texts.removeText(sticky.id);
          notebookEngine.selection.clearSelection();
          setTextObjects([...notebookEngine.texts.getTexts()]);
          setLayerRevision(v => v + 1);
          notebookEngine.drawing.redraw();
          notebookEngine.input.notifyChange();
        },
      });
      persistDrawing(captureEngineOwnedDrawing(notebookEngine, notebook?.id, targetPageId));
    };

    const persistStickyChange = (event: Event) => {
      const id = (event as CustomEvent<{ id?: string }>).detail?.id;
      if (!id || !notebookEngine.texts.getTexts().some(text => text.id === id)) return;
      setTextObjects([...notebookEngine.texts.getTexts()]);
      const targetPageId = focusedPageIdRef.current || activePageId;
      if (targetPageId) persistDrawing(captureEngineOwnedDrawing(notebookEngine, notebook?.id, targetPageId));
    };

    document.addEventListener('panvas:create-sticky-note', createSticky);
    document.addEventListener('panvas:sticky-note-changed', persistStickyChange);
    return () => {
      document.removeEventListener('panvas:create-sticky-note', createSticky);
      document.removeEventListener('panvas:sticky-note-changed', persistStickyChange);
    };
  }, [activePageId, getSensiblePastePosition, notebookEngine, persistDrawing]);

  // Import image (used by drag-and-drop and clipboard paste)
  const importImage = useCallback(async (file: File, clientX?: number, clientY?: number) => {
    if (!notebookEngine.drawing.canEditActiveLayer()) return;
    const targetPageId = focusedPageIdRef.current || activePageId;
    if (!targetPageId) return;
    // Reserve strictly monotonic zIndex synchronously before any await so rapid
    // back-to-back pastes always land in exact paste order (Image 2 on top of Image 1).
    const assignedZIndex = notebookEngine.allocateNextZIndex();
    try {
      const storedId = await (async () => {
        const buffer = await file.arrayBuffer();
        const stored = await canvasRepository.storeImage(
          useAuthStore.getState().user?.id || null,
          targetPageId,
          file.name || `image_${Date.now()}.png`,
          file.type || 'image/png',
          buffer,
          workspace?.id,
        );
        return stored.id;
      })();
      const imageId = storedId;

      let natW = 0;
      let natH = 0;
      if (typeof createImageBitmap === 'function') {
        let bmp: ImageBitmap | null = null;
        try {
          bmp = await createImageBitmap(file);
          natW = bmp.width;
          natH = bmp.height;
        } finally {
          try { bmp?.close(); } catch { /* ignore */ }
        }
      }
      if (!natW || !natH) {
        const imgUrl = URL.createObjectURL(file);
        const img = new Image();
        try {
          await new Promise<void>((resolve, reject) => {
            img.onload = () => resolve();
            img.onerror = () => reject(new Error('Failed to decode pasted image'));
            img.src = imgUrl;
          });
          natW = img.naturalWidth || img.width;
          natH = img.naturalHeight || img.height;
        } finally {
          img.src = '';
          URL.revokeObjectURL(imgUrl);
        }
      }
      if (!natW || !natH) return;

      await notebookEngine.images.cacheImageFromBlob(imageId, file, natW, natH);
      if ((focusedPageIdRef.current || activePageId) !== targetPageId || !notebookEngine.drawing.canEditActiveLayer()) return;

      const r = Math.min(1, 450 / Math.max(natW, natH, 1));
      const width = Math.round(natW * r);
      const height = Math.round(natH * r);
      let pageX = paperDimensions.width / 2;
      let pageY = paperDimensions.height / 3;
      const pageElem = document.getElementById(`page-${targetPageId}`);
      if (clientX !== undefined && clientY !== undefined && pageElem) {
        const rect = pageElem.getBoundingClientRect();
        const pt = notebookEngine.viewport.screenToPage(clientX - rect.left, clientY - rect.top);
        pageX = pt.x;
        pageY = pt.y + (logicalScrollBases[targetPageId] ?? 0);
      } else {
        const pos = getSensiblePastePosition(width, height);
        pageX = pos.x + width / 2;
        pageY = pos.y + height / 2;
      }
      const newImg = {
        type: 'image' as const,
        id: imageId,
        x: Math.max(10, Math.min(paperDimensions.width - width - 10, pageX - width / 2)),
        y: Math.max(10, Math.min(paperDimensions.height - height - 10, pageY - height / 2)),
        width,
        height,
        fileId: imageId,
        rotation: 0,
        zIndex: assignedZIndex,
        createdAt: Date.now(),
      };
      const snapshot = { ...newImg };
      notebookEngine.images.addImage(snapshot);
      notebookEngine.drawing.invalidateRenderedSurface();
      notebookEngine.drawing.redraw();
      setLayerRevision(v => v + 1);
      notebookEngine.tools.setMode('select');
      notebookEngine.selection.clearSelection();
      notebookEngine.selection.select(snapshot.id, 'image', false);
      notebookEngine.input.notifyChange();
      notebookEngine.history.pushExecuted({
        description: 'Insert image',
        estimatedBytes: 1024,
        execute: () => {
          notebookEngine.images.addImage({ ...snapshot });
          notebookEngine.drawing.invalidateRenderedSurface();
          notebookEngine.drawing.redraw();
          setLayerRevision(v => v + 1);
          notebookEngine.input.notifyChange();
        },
        undo: () => {
          notebookEngine.images.removeImage(imageId);
          notebookEngine.drawing.invalidateRenderedSurface();
          notebookEngine.drawing.redraw();
          setLayerRevision(v => v + 1);
          notebookEngine.input.notifyChange();
        },
      });
      if (workspace && notebook && targetPageId) {
        persistDrawing(captureEngineOwnedDrawing(notebookEngine, notebook.id, targetPageId));
      }
    } catch (err) {
      console.error('Failed to store image:', err);
    }
  }, [activePageId, notebookEngine, paperDimensions, getSensiblePastePosition, workspace, notebook, logicalScrollBases, persistDrawing]);

  const commitPastedText = useCallback((targetPageId: string, newText: TextObject, description: string) => {
    if (typeof newText.zIndex !== 'number') {
      newText.zIndex = notebookEngine.allocateNextZIndex(newText.layerId);
    }
    notebookEngine.texts.addText(newText);
    setTextObjects([...notebookEngine.texts.getTexts()]);
    setLayerRevision(v => v + 1);
    notebookEngine.tools.setMode('select');
    notebookEngine.selection.clearSelection();
    notebookEngine.selection.select(newText.id, 'text', false);
    notebookEngine.drawing.invalidateRenderedSurface();
    notebookEngine.drawing.redraw();
    notebookEngine.input.notifyChange();
    notebookEngine.history.pushExecuted({
      description,
      execute: () => {
        notebookEngine.texts.addText(newText);
        setTextObjects([...notebookEngine.texts.getTexts()]);
        setLayerRevision(v => v + 1);
        notebookEngine.drawing.invalidateRenderedSurface();
        notebookEngine.drawing.redraw();
        notebookEngine.input.notifyChange();
      },
      undo: () => {
        notebookEngine.texts.removeText(newText.id);
        notebookEngine.selection.clearSelection();
        setTextObjects([...notebookEngine.texts.getTexts()]);
        setLayerRevision(v => v + 1);
        notebookEngine.drawing.invalidateRenderedSurface();
        notebookEngine.drawing.redraw();
        notebookEngine.input.notifyChange();
      },
    });
    if (workspace && notebook && targetPageId) persistDrawing(captureEngineOwnedDrawing(notebookEngine, notebook.id, targetPageId));
  }, [notebook, notebookEngine, workspace, persistDrawing]);

  // Import rich text formatted content as editable TextObject (OneNote style paste)
  const importRichText = useCallback((content: any, customX?: number, customY?: number, pastePresentation?: 'sticky-note' | 'mixed-paste') => {
    if (!notebookEngine.drawing.canEditActiveLayer()) return;
    if (!content || !content.content || content.content.length === 0) return;
    const targetPageId = focusedPageId || activePageId;
    if (!targetPageId) return;

    const currentProperties = notebookEngine.getProperties();
    const existingTexts = notebookEngine.texts.getTexts();
    const existingNonAudioTexts = existingTexts.filter(text => !text.metadata?.audioNoteId);
    const contentStr = JSON.stringify(content);
    const isMultiBlock = Array.isArray(content.content) && (
      content.content.length > 1 ||
      content.content.some((b: any) => b.type === 'heading' || b.type === 'bulletList' || b.type === 'orderedList' || b.type === 'codeBlock') ||
      contentStr.length > 300
    );

    if (currentProperties.layoutMode === 'document') {
      let body = existingTexts.find(text => text.metadata?.documentRole === 'body');
      if (!body) {
        body = {
          id: generateId('document'),
          type: 'text',
          x: 0,
          y: 0,
          width: 0,
          height: 0,
          content,
          createdAt: Date.now(),
          metadata: { documentRole: 'body', richTextSchemaVersion: 3 },
        };
        notebookEngine.texts.addText(body);
        setTextObjects([...notebookEngine.texts.getTexts()]);
        notebookEngine.texts.setDocumentBodyId(body.id);
        notebookEngine.tools.setMode('text');
        if (workspace && notebook && targetPageId) {
          persistDrawing(captureEngineOwnedDrawing(notebookEngine, notebook?.id, targetPageId));
        }
        return;
      }
      const editor = body && notebookEngine.texts.getEditor(body.id);
      if (editor && !editor.isDestroyed && editor.view.dom.dataset.protectedContent !== 'true' && notebookEngine.layers.isEditable(body.layerId)) {
        notebookEngine.tools.setMode('text');
        editor.setEditable(true, false);
        editor.chain().focus().pasteDocumentationContent(content).run();
        return;
      }
      notebookEngine.texts.updateTextContent(body.id, content);
      notebookEngine.input.notifyChange('document-text');
      notebookEngine.tools.setMode('text');
      if (workspace && notebook && targetPageId) {
        persistDrawing(captureEngineOwnedDrawing(notebookEngine, notebook?.id, targetPageId));
      }
      return;
    }

    // Auto-promote to document flow on fixed-size pages (A4, A3, etc.) when pasting onto a fresh page or multi-block document
    if ((existingNonAudioTexts.length === 0 || isMultiBlock) && currentProperties.pageSize !== 'Infinite') {
      const newBody: TextObject = {
        id: generateId('document'),
        type: 'text',
        x: 0,
        y: 0,
        width: 0,
        height: 0,
        content,
        createdAt: Date.now(),
        metadata: { documentRole: 'body', richTextSchemaVersion: 3 },
      };
      notebookEngine.texts.addText(newBody);
      setTextObjects([...notebookEngine.texts.getTexts()]);
      notebookEngine.texts.setDocumentBodyId(newBody.id);
      handlePagePropertiesUpdate({ layoutMode: 'document' });
      notebookEngine.tools.setMode('text');
      if (workspace && notebook && targetPageId) {
        persistDrawing(captureEngineOwnedDrawing(notebookEngine, notebook?.id, targetPageId));
      }
      return;
    }

    // Check if content has codeBlock or large elements to size appropriately
    const hasCodeBlock = contentStr.includes('"type":"codeBlock"');
    const hasHeading = contentStr.includes('"type":"heading"');
    const boxWidth = hasCodeBlock ? 520 : (hasHeading ? 420 : 360);
    const boxHeight = 120;

    let { x, y } = getSensiblePastePosition(boxWidth, boxHeight);
    if (customX !== undefined && customY !== undefined) {
      x = customX;
      y = customY;
    }

    commitPastedText(targetPageId, {
      id: generateId('txt'), type: 'text', x, y, width: boxWidth, content, createdAt: Date.now(),
      metadata: pastePresentation ? { pastePresentation } : undefined,
    }, 'Paste formatted text');
  }, [focusedPageId, activePageId, getSensiblePastePosition, notebookEngine, handlePagePropertiesUpdate, commitPastedText]);

  // Import text as editable TextObject (plain text fallback)
  const importText = useCallback((rawText: string, customX?: number, customY?: number, pastePresentation?: 'sticky-note') => {
    if (!notebookEngine.drawing.canEditActiveLayer()) return;
    if (!rawText.trim()) return;
    const targetPageId = focusedPageId || activePageId;
    if (!targetPageId) return;

    const lines = rawText.split(/\r?\n/);
    if (notebookEngine.getProperties().layoutMode === 'document') {
      importRichText({ type: 'doc', content: lines.map(line => ({ type: 'paragraph', content: line ? textContentWithSafeLinks(line) : [] })) });
      return;
    }
    const toolColor = toolState.color || '#20242a';

    const content = {
      type: 'doc',
      content: lines.map(line => ({
        type: 'paragraph',
        content: line ? textContentWithSafeLinks(line).map(node => ({
          ...node,
          marks: [
            ...(node.marks || []),
            { type: 'textStyle', attrs: { color: toolColor } },
          ],
        })) : []
      }))
    };

    let { x, y } = getSensiblePastePosition(320, Math.min(400, Math.max(80, lines.length * 24)));
    if (customX !== undefined && customY !== undefined) {
      x = customX;
      y = customY;
    }

    commitPastedText(targetPageId, {
      id: generateId('txt'), type: 'text', x, y, width: 320, content, createdAt: Date.now(),
      metadata: pastePresentation ? { pastePresentation } : undefined,
    }, 'Paste text');
  }, [focusedPageId, activePageId, toolState.color, getSensiblePastePosition, notebookEngine, importRichText, commitPastedText]);

  const handledPasteEvents = useRef(new WeakSet<Event>());

  // Unified clipboard paste handler (strictly obeys live OS clipboard precedence)
  const pasteIntoDocument = useCallback((html: string, text: string, original?: DataTransfer): boolean => {
    const owner = notebookEngine.getDrawingOwnership().pageId;
    if (!owner) return false;
    const currentProps = notebookEngine.getProperties();
    if (currentProps.layoutMode !== 'document') return false;
    let body = notebookEngine.texts.getTexts().find(object => object.metadata?.documentRole === 'body');
    if (!body) {
      body = {
        id: generateId('document'),
        type: 'text',
        x: 0,
        y: 0,
        width: 0,
        height: 0,
        content: { type: 'doc', content: [{ type: 'paragraph' }] },
        createdAt: Date.now(),
        metadata: { documentRole: 'body', richTextSchemaVersion: 3 },
      };
      notebookEngine.texts.addText(body);
      setTextObjects([...notebookEngine.texts.getTexts()]);
      notebookEngine.texts.setDocumentBodyId(body.id);
    }
    // Native clipboard data is readable during its event. Copy every textual
    // format before replaying it after the Text tool becomes editable.
    const clipboard = new DataTransfer();
    if (original) for (const type of original.types) if (type !== 'Files') clipboard.setData(type, original.getData(type));
    if (html) clipboard.setData('text/html', html);
    if (text) clipboard.setData('text/plain', text);
    notebookEngine.tools.setMode('text');
    const deliver = (attempt = 0) => {
      const editor = notebookEngine.texts.getEditor(body.id);
      if (notebookEngine.getDrawingOwnership().pageId !== owner || notebookEngine.tools.getState().mode !== 'text') return;
      if (!editor?.isEditable || !editor.view.dom.isConnected) {
        if (attempt < 3) requestAnimationFrame(() => deliver(attempt + 1));
        else useUIStore.getState().showToast('The document is not editable yet. Paste when the writing cursor appears.', 'info');
        return;
      }
      editor.view.focus();
      editor.view.dom.dispatchEvent(new ClipboardEvent('paste', { clipboardData: clipboard, bubbles: true, cancelable: true }));
    };
    requestAnimationFrame(() => deliver());
    return true;
  }, [notebookEngine]);

  const handlePasteFromClipboard = useCallback(async (e?: React.ClipboardEvent | ClipboardEvent) => {
    const isTextEditing = isEditingElement(e?.target);
    const nativeEvent = e ? ('nativeEvent' in e ? e.nativeEvent : e) : null;
    if (nativeEvent && handledPasteEvents.current.has(nativeEvent)) return;

    // Synchronously snapshot DataTransfer payloads BEFORE any await (Chromium
    // clears event.clipboardData as soon as the event dispatch turn yields).
    const dt = e && 'clipboardData' in e ? e.clipboardData : null;
    let snapImageFile: File | null = null;
    let snapHtml = '';
    let snapText = '';
    if (dt) {
      const items = Array.from(dt.items || []);
      const imageItem = items.find(item => item.type.startsWith('image/'));
      if (imageItem) snapImageFile = imageItem.getAsFile();
      if (!snapImageFile && dt.files && dt.files.length > 0) {
        snapImageFile = Array.from(dt.files).find(f => f.type.startsWith('image/')) ?? null;
      }
      snapHtml = dt.getData('text/html') || '';
      snapText = dt.getData('text/plain') || '';
    }

    // If inside a native input / TipTap text editor and no standalone image is
    // being pasted, let the editor handle text paste natively.
    if (isTextEditing && !snapImageFile) return;

    if (nativeEvent) handledPasteEvents.current.add(nativeEvent);
    if (e) e.preventDefault();

    const tryPasteSharedInternal = async (): Promise<boolean> => {
      const ok = await notebookEngine.selection.pasteSharedClipboard(() => {
        setTextObjects([...notebookEngine.texts.getTexts()]);
        setLayerRevision(v => v + 1);
        notebookEngine.input.notifyChange();
      });
      if (!ok) return false;
      setTextObjects([...notebookEngine.texts.getTexts()]);
      setLayerRevision(v => v + 1);
      notebookEngine.input.notifyChange();
      return true;
    };
    const tryPasteMatchedPng = async (blob: Blob): Promise<boolean> => {
      if (!notebookEngine.selection.hasInternalClipboard() || !(await matchesLastCopiedPng(blob))) return false;
      return tryPasteSharedInternal();
    };

    const pastePageId = focusedPageIdRef.current;
    const stillOnPage = () => focusedPageIdRef.current === pastePageId;

    // 0. If not editing text and internal shared clipboard still matches live
    // OS clipboard fingerprint, paste editable Panvas elements (covers PDF->Notebook
    // and Notebook->Notebook even when OS clipboard holds stale text/images or
    // Electron re-encoded PNG bytes).
    if (!isTextEditing && hasSharedElementClipboard()) {
      const liveFp = dt
        ? await captureClipboardEventFingerprint(dt)
        : await captureOsClipboardFingerprint().catch(() => emptyOsFingerprint(true));
      if (!stillOnPage()) return;
      if (shouldPreferInternalClipboard(liveFp)) {
        if (await tryPasteSharedInternal()) return;
      }
    }

    // 1. A genuine image payload always becomes a standalone canvas image —
    // even when a text editor is focused. Deferring to native paste here made
    // editors consume image clipboards as base64 text (data URLs landing in
    // code blocks instead of an image object on the canvas).
    if (snapImageFile) {
      if (!isTextEditing && (await tryPasteMatchedPng(snapImageFile))) return;
      await importImage(snapImageFile);
      return;
    }

    // 2. If inside a native input / TipTap text editor, nothing left to do.
    if (isTextEditing) return;

    const pasteTextOrHtml = (htmlData: string, textData: string, original?: DataTransfer): boolean => {
      if (textData.trim().startsWith('{"type":"panvas/elements"')) {
        try {
          const parsed = JSON.parse(textData);
          if (parsed?.type === 'panvas/elements' && notebookEngine.selection.pasteElements(parsed)) {
            setTextObjects([...notebookEngine.texts.getTexts()]);
            return true;
          }
        } catch { /* ignore */ }
      }
      if ((htmlData || textData) && pasteIntoDocument(htmlData, textData, original)) return true;
      if (htmlData.trim()) {
        const json = htmlToTipTapJson(htmlData);
        if (json?.content?.length) { importRichText(json, undefined, undefined, getPlainTextPastePresentation(json)); return true; }
      }
      if (textData.trim()) {
        const content = parsePlainTextClipboard(textData);
        if (content) importRichText(content, undefined, undefined, getPlainTextPastePresentation(content));
        else importText(textData, undefined, undefined, 'sticky-note');
        return true;
      }
      return false;
    };

    // 3. Check snapshotted ClipboardEvent items if provided (from onPaste or window paste event)
    if (dt) {
      if (pasteTextOrHtml(snapHtml, snapText, dt)) {
        return;
      }
      await tryPasteSharedInternal();
      return;
    }

    // 4. Programmatic clipboard read (e.g. from context menu click)
    try {
      const electronReadImage = window.panvas?.clipboard?.readImage;
      if (typeof electronReadImage === 'function') {
        const nativeImg = await electronReadImage();
        if (!stillOnPage()) return;
        if (nativeImg?.data?.byteLength) {
          const blob = new Blob([nativeImg.data], { type: nativeImg.mimeType || 'image/png' });
          if (await tryPasteMatchedPng(blob)) return;
          await importImage(new File([blob], `pasted_image_${Date.now()}.png`, { type: nativeImg.mimeType || 'image/png' }));
          return;
        }
        const nativeText = await window.panvas?.clipboard?.readText?.();
        if (!stillOnPage()) return;
        if (nativeText && nativeText.trim() && pasteTextOrHtml('', nativeText)) return;
      } else if (navigator.clipboard?.read) {
        try {
          const clipboardItems = await navigator.clipboard.read();
          if (!stillOnPage()) return;
          for (const item of clipboardItems) {
            const imageType = item.types.find(t => t.startsWith('image/'));
            if (imageType) {
              const blob = await item.getType(imageType);
              if (!stillOnPage()) return;
              if (await tryPasteMatchedPng(blob)) return;
              await importImage(new File([blob], `pasted_image_${Date.now()}.${imageType.split('/')[1] || 'png'}`, { type: imageType }));
              return;
            }
            if (item.types.includes('text/html')) {
              const htmlText = await (await item.getType('text/html')).text();
              if (!stillOnPage()) return;
              if (htmlText.trim() && pasteTextOrHtml(htmlText, '')) return;
            }
          }
        } catch { /* navigator.clipboard.read() might fail */ }
      }
      const text = navigator.clipboard?.readText ? await navigator.clipboard.readText().catch(() => '') : '';
      if (!stillOnPage()) return;
      if (text.trim() && pasteTextOrHtml('', text)) return;
      await tryPasteSharedInternal();
    } catch (err) {
      console.error('Failed to paste from clipboard:', err);
    }
  }, [importImage, importRichText, importText, notebookEngine, pasteIntoDocument]);

  const openHandwritingConversion = useCallback(async (mode: 'text' | 'math' = 'text') => {
    let strokes = notebookEngine.selection.getSelectedStrokes();
    if (strokes.length === 0) {
      const allStrokes = notebookEngine.drawing.getStrokes();
      const allIds = new Set(allStrokes.map(stroke => stroke.id));
      const allPageStrokes = getEligibleSelectedHandwritingStrokes(allStrokes, allIds, stroke => notebookEngine.layers.isEditable(stroke.layerId));
      if (allPageStrokes.length > 0) {
        notebookEngine.selection.clearSelection(false);
        allPageStrokes.forEach((stroke, idx) => notebookEngine.selection.select(stroke.id, 'stroke', idx > 0));
        strokes = allPageStrokes;
      }
    }
    if (strokes.length === 0) {
      useUIStore.getState().showToast('Select handwriting strokes to convert them.', 'error');
      return;
    }

    const requestGen = ++conversionRequestGenRef.current;
    const preferences = notebookEngine.handwriting.getPreferences();
    setIsHandwritingDialogOpen(false);
    setHandwritingStrokes(strokes);
    setConversionBarState({
      open: true,
      mode,
      isRecognizing: true,
      initialValue: '',
      lines: [],
      strokes,
      providerId: 'unknown',
      lineCount: 0,
      strokeCount: strokes.length,
      statusMessage: null,
      editingTextId: null,
    });

    const patchBar = (patch: Record<string, unknown>, requireRecognizing = false) => setConversionBarState(prev => (
      prev.open && prev.mode === mode && (!requireRecognizing || prev.isRecognizing) ? { ...prev, ...patch } : prev
    ));
    try {
      const provider = getHandwritingRecognitionProvider();
      if (mode === 'math') {
        const { recognizeHandwritingToMath } = await import('@/services/handwriting/mathRecognizer');
        const result = await recognizeHandwritingToMath(strokes, {
          provider,
          language: preferences.language,
          onProgress: ({ currentLine, totalLines }) => {
            if (requestGen === conversionRequestGenRef.current) {
              patchBar({ lineCount: totalLines, statusMessage: totalLines > 1 ? `Recognizing line ${currentLine} of ${totalLines}…` : null }, true);
            }
          },
        });
        if (requestGen !== conversionRequestGenRef.current) return;
        patchBar({ isRecognizing: false, initialValue: result.latex, lineCount: result.lineCount, strokeCount: result.strokeCount || strokes.length, statusMessage: result.warnings[0] ?? null });
        return;
      }

      const { recognizeSelectedHandwritingMultiLine } = await import('@/services/handwriting/multiLineOrdering');
      const result = await recognizeSelectedHandwritingMultiLine(provider, strokes, { language: preferences.language });
      if (requestGen !== conversionRequestGenRef.current) return;
      patchBar({
        isRecognizing: false, initialValue: result.fullText, lines: result.lines, providerId: result.providerId,
        lineCount: result.lines.length, strokeCount: result.strokeCount || strokes.length,
        statusMessage: !result.isAvailable
          ? (result.error ?? 'Handwriting recognition is unavailable on this device. Edit text below to apply.')
          : (result.status === 'error' ? 'Recognition partially failed — review and edit below.' : null),
      });
    } catch (err) {
      if (requestGen !== conversionRequestGenRef.current) return;
      console.error(err);
      setConversionBarState(prev => ({
        ...prev,
        isRecognizing: false,
        statusMessage: 'Recognition failed — you can enter text manually below.',
      }));
    }
  }, [notebookEngine]);

  const openEditMathObject = useCallback(async (object: TextObject) => {
    const requestGen = ++conversionRequestGenRef.current;
    let latex = typeof object.metadata?.latex === 'string' ? object.metadata.latex : '';
    if (!latex.trim()) {
      const { extractLatexFromTipTapContent } = await import('@/services/handwriting/mathRecognizer');
      latex = extractLatexFromTipTapContent(object.content) ?? '';
      if (requestGen !== conversionRequestGenRef.current) return;
    }
    setConversionBarState({
      open: true,
      mode: 'math',
      isRecognizing: false,
      initialValue: latex,
      lines: [],
      strokes: [],
      providerId: 'math',
      lineCount: 1,
      strokeCount: 0,
      statusMessage: null,
      editingTextId: object.id,
    });
  }, []);

  const cancelConversionBar = useCallback(() => {
    conversionRequestGenRef.current += 1;
    setConversionBarState(prev => ({ ...prev, open: false, isRecognizing: false, editingTextId: null }));
  }, []);

  const convertHandwritingToText = useCallback(() => {
    void openHandwritingConversion('text');
  }, [openHandwritingConversion]);

  const convertHandwritingToMath = useCallback(() => {
    void openHandwritingConversion('math');
  }, [openHandwritingConversion]);

  const applyConversionBar = useCallback((editedValue: string) => {
    const trimmed = editedValue.trim();
    if (!trimmed) return;
    const preferences = notebookEngine.handwriting.getPreferences();

    if (conversionBarState.editingTextId) {
      if (!notebookEngine.updateMathTextObject(conversionBarState.editingTextId, trimmed)) {
        useUIStore.getState().showToast('Unable to update the math equation.', 'error');
        return;
      }
      const targetPageId = focusedPageIdRef.current || activePageId;
      notebookEngine.selection.clearSelection();
      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
      setTextObjects([...notebookEngine.texts.getTexts()]);
      if (targetPageId) persistDrawing(captureEngineOwnedDrawing(notebookEngine, notebook?.id, targetPageId));
      conversionRequestGenRef.current += 1;
      setConversionBarState(prev => ({ ...prev, open: false, editingTextId: null }));
      return;
    }

    const sourceStrokes = conversionBarState.strokes;
    let appliedOk = false;
    if (conversionBarState.mode === 'math') {
      appliedOk = notebookEngine.convertSelectedHandwritingToMath(trimmed, sourceStrokes, preferences);
    } else {
      let targetLines = conversionBarState.lines;
      if (targetLines.length === 0 && sourceStrokes.length > 0) {
        const bounds = getHandwritingBounds(sourceStrokes);
        if (bounds) {
          targetLines = [{
            id: 'handwriting-line-1',
            strokes: sourceStrokes,
            bounds,
            baseline: bounds.y + bounds.height * 0.82,
            blankLinesBefore: 0,
            layerId: sourceStrokes[0]?.layerId,
            text: editedValue,
            candidates: [editedValue],
            status: 'success',
          }];
        }
      }
      appliedOk = notebookEngine.convertSelectedHandwritingToEditedText(
        editedValue,
        targetLines,
        preferences,
        conversionBarState.providerId,
      );
    }
    if (!appliedOk) {
      useUIStore.getState().showToast('The selected handwriting is no longer available for conversion.', 'error');
      return;
    }

    const targetPageId = focusedPageIdRef.current || activePageId;
    notebookEngine.selection.clearSelection();
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    setTextObjects([...notebookEngine.texts.getTexts()]);
    if (targetPageId) persistDrawing(captureEngineOwnedDrawing(notebookEngine, notebook?.id, targetPageId));
    conversionRequestGenRef.current += 1;
    setConversionBarState(prev => ({ ...prev, open: false, isRecognizing: false, editingTextId: null }));
    setHandwritingStrokes([]);
  }, [activePageId, conversionBarState, notebook?.id, notebookEngine, persistDrawing]);

  const confirmHandwritingConversion = useCallback((
    lines: ReviewedHandwritingLine[],
    preferences: HandwritingToolPreferences,
    providerId: string,
  ) => {
    if (!notebookEngine.convertSelectedHandwritingLinesToText(lines, preferences, providerId)) {
      useUIStore.getState().showToast('The selected handwriting is no longer available for conversion.', 'error');
      return;
    }
    const targetPageId = focusedPageIdRef.current || activePageId;
    setTextObjects([...notebookEngine.texts.getTexts()]);
    if (targetPageId) persistDrawing(captureEngineOwnedDrawing(notebookEngine, notebook?.id, targetPageId));
    setIsHandwritingDialogOpen(false);
    setHandwritingStrokes([]);
  }, [activePageId, notebook?.id, notebookEngine, persistDrawing]);

  const selectAllPendingRef = useRef(false);
  const copySnapshotForMode = useCallback(async (mode: 'page' | 'selection'): Promise<boolean> => {
    const targetPageId = focusedPageIdRef.current || activePageId;
    const ok = await copyNotebookVisualAsPng({
      pageElement: targetPageId ? document.getElementById(`page-${targetPageId}`) : null,
      engine: notebookEngine,
      properties: notebookEngine.getProperties(),
      mode,
    });
    if (ok) useUIStore.getState().showToast(mode === 'page' ? 'Copied page as PNG image' : 'Copied selection as PNG image', 'info');
    else useUIStore.getState().showToast('Could not copy image to clipboard. Check clipboard permissions and try again.', 'error');
    return ok;
  }, [activePageId, notebookEngine]);

  useEffect(() => {
    notebookEngine.selection.setPngCopyHandler(mode => copySnapshotForMode(mode));
    notebookEngine.selection.setClipboardContextProvider(() => {
      const targetPageId = focusedPageIdRef.current || activePageId || null;
      const dims = resolvePageDimensions(notebookEngine.getProperties());
      return {
        sourceKind: 'notebook',
        sourcePageId: targetPageId,
        sheetBounds: { left: 0, top: 0, width: dims.width, height: dims.height },
        userId: useAuthStore.getState().user?.id ?? null,
        workspaceId: notebook?.workspaceId,
        imageStorage: {
          getImage: (fileId) => canvasRepository.getImage(fileId),
          storeImage: (uid, owner, name, mime, buf, wsId) => canvasRepository.storeImage(uid, owner, name, mime, buf, wsId),
          primeImage: (fileId) => { void imageAssetCache.ensureOriginalLoaded(fileId).catch(() => null); },
        },
        onClipboardError: (msg) => useUIStore.getState().showToast(msg, 'error'),
      };
    });
    const unsub = notebookEngine.selection.subscribe(() => {
      if (!notebookEngine.selection.getSelectedElements().length) selectAllPendingRef.current = false;
    });
    return () => {
      notebookEngine.selection.setPngCopyHandler(undefined);
      notebookEngine.selection.setClipboardContextProvider(undefined);
      unsub();
    };
  }, [activePageId, copySnapshotForMode, notebook?.workspaceId, notebookEngine]);

  const getFocusedFloatingTextId = useCallback((): string | null => {
    const active = document.activeElement as HTMLElement | null;
    if (!active || active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) return null;
    if (active.closest('[data-document-body]')) return null;
    const textHost = active.closest<HTMLElement>('[data-text-object-id]');
    const textId = textHost?.dataset.textObjectId;
    if (!textId) return null;
    const textObj = notebookEngine.texts.getTexts().find(t => t.id === textId);
    if (!textObj || textObj.metadata?.documentRole === 'body') return null;
    return textId;
  }, [notebookEngine]);

  // Centralized command dispatcher shared between context menu & keyboard
  const executeCommand = useCallback(async (command: 'undo' | 'redo' | 'cut' | 'copy' | 'copyPageAsImage' | 'copySelectionAsImage' | 'paste' | 'duplicate' | 'delete' | 'selectAll' | 'bringToFront' | 'bringForward' | 'sendBackward' | 'sendToBack' | 'convertHandwriting' | 'convertHandwritingMath' | 'tidyHandwriting') => {
    const isTextEditing = isEditingElement();
    const floatingTextId = getFocusedFloatingTextId();

    switch (command) {
      case 'undo':
      case 'redo':
        if ((document.activeElement as HTMLElement)?.closest('.ProseMirror')) {
          const text = notebookEngine.texts.getFocusedText(), editor = text && notebookEngine.texts.getEditor(text.id);
          if (!editor?.commands[command]()) runDocumentLayoutHistory(notebookEngine, command, editor);
        } else if (isTextEditing) {
          document.execCommand(command);
        } else if (command === 'undo' ? notebookEngine.history.canUndo() : notebookEngine.history.canRedo()) {
          notebookEngine.history[command]();
          setTextObjects([...notebookEngine.texts.getTexts()]);
          setLayerRevision(v => v + 1);
          notebookEngine.drawing.invalidateRenderedSurface();
          notebookEngine.drawing.redraw();
        }
        break;
      case 'cut':
        if (isTextEditing) {
          document.execCommand('cut');
        } else {
          await notebookEngine.selection.cutSelection();
          setTextObjects([...notebookEngine.texts.getTexts()]);
          setLayerRevision(v => v + 1);
          notebookEngine.drawing.invalidateRenderedSurface();
          notebookEngine.drawing.redraw();
        }
        break;
      case 'copy':
        if (isTextEditing) {
          document.execCommand('copy');
        } else if (notebookEngine.selection.getSelectedElements().length > 0) {
          selectAllPendingRef.current = false;
          await notebookEngine.selection.copySelection();
        } else if (selectAllPendingRef.current) {
          selectAllPendingRef.current = false;
          await copySnapshotForMode('page');
        }
        break;
      case 'copyPageAsImage':
        if (!isTextEditing || floatingTextId) await copySnapshotForMode('page');
        break;
      case 'copySelectionAsImage':
        if (!isTextEditing || floatingTextId) {
          if (notebookEngine.selection.getSelectedElements().length === 0 && floatingTextId) {
            notebookEngine.selection.select(floatingTextId, 'text', false);
          }
          if (notebookEngine.selection.getSelectedElements().length > 0) {
            await copySnapshotForMode('selection');
          }
        }
        break;
      case 'paste':
        if (isTextEditing) {
          document.execCommand('paste');
        } else {
          await handlePasteFromClipboard();
        }
        break;
      case 'duplicate':
        if (!isTextEditing) {
          await notebookEngine.selection.duplicateSelection();
          setTextObjects([...notebookEngine.texts.getTexts()]);
          setLayerRevision(v => v + 1);
          notebookEngine.drawing.invalidateRenderedSurface();
          notebookEngine.drawing.redraw();
        }
        break;
      case 'bringToFront':
      case 'bringForward':
      case 'sendBackward':
      case 'sendToBack': {
        if (!isTextEditing || floatingTextId) {
          if (notebookEngine.selection.getSelectedElements().length === 0 && floatingTextId) {
            notebookEngine.selection.select(floatingTextId, 'text', false);
          }
          const zFn = command === 'bringToFront' ? notebookEngine.bringSelectionToFront : command === 'bringForward' ? notebookEngine.bringSelectionForward : command === 'sendBackward' ? notebookEngine.sendSelectionBackward : notebookEngine.sendSelectionToBack;
          if (zFn.call(notebookEngine)) {
            setTextObjects([...notebookEngine.texts.getTexts()]);
            setLayerRevision(v => v + 1);
            notebookEngine.input.notifyChange();
            const targetPageId = focusedPageIdRef.current || activePageId;
            if (targetPageId) persistDrawing(captureEngineOwnedDrawing(notebookEngine, notebook?.id, targetPageId));
          }
        }
        break;
      }
      case 'delete':
        if (!isTextEditing) {
          notebookEngine.selection.deleteSelection();
          setTextObjects([...notebookEngine.texts.getTexts()]);
          setLayerRevision(v => v + 1);
          notebookEngine.drawing.invalidateRenderedSurface();
          notebookEngine.drawing.redraw();
        }
        break;
      case 'selectAll':
        if (isTextEditing) {
          document.execCommand('selectAll');
        } else {
          notebookEngine.selection.selectAll();
          selectAllPendingRef.current = true;
        }
        break;
      case 'convertHandwriting':
        if (!isTextEditing) void openHandwritingConversion('text');
        break;
      case 'convertHandwritingMath':
        if (!isTextEditing) void openHandwritingConversion('math');
        break;
      case 'tidyHandwriting':
        if (!isTextEditing) {
          const changed = notebookEngine.selection.tidySelectedHandwriting();
          if (changed) {
            notebookEngine.input.notifyChange();
            useUIStore.getState().showToast('Handwriting tidied', 'info');
          } else {
            useUIStore.getState().showToast('Selected handwriting already looks tidy', 'info');
          }
        }
        break;
    }
  }, [activePageId, copySnapshotForMode, getFocusedFloatingTextId, handlePasteFromClipboard, notebook?.id, notebookEngine, openHandwritingConversion, persistDrawing]);

  const handleTidyHandwriting = useCallback(() => {
    void executeCommand('tidyHandwriting');
  }, [executeCommand]);

  // Global Keyboard Shortcuts (Consolidated)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (isEventOrSelectionInsideAi(e.target)) return;
      const isTextEditing = isEditingElement(e.target);

      if (e.key === 'F11') {
        e.preventDefault();
        const st = useLayoutStore.getState();
        if (notebookModeLevel === 2 || st.splitFullscreenSnapshot !== null || st.isBrowserFullscreen) {
          exitFullscreenSession();
        } else {
          enterPrimaryWorkspaceFullscreen('/app');
        }
        return;
      }

      if (e.key === 'Escape' && (notebookModeLevel > 0 || useLayoutStore.getState().splitFullscreenSnapshot !== null)) {
        exitFullscreenSession();
      }

      const isMod = e.ctrlKey || e.metaKey;

      const navigationDelta = shouldNotebookHandleNavigationKey(e)
        ? resolveNotebookNavigationDelta(e, workspaceViewMode, containerRef.current?.clientHeight ?? 0)
        : null;
      if (navigationDelta !== null) {
        const container = containerRef.current;
        if (container) {
          e.preventDefault();
          container.scrollBy({ top: navigationDelta, behavior: 'auto' });
        }
        return;
      }

      if (workspaceViewMode !== 'edit') {
        if (e.key === 'Escape' && workspaceViewMode === 'present') setWorkspaceViewMode('edit');
        const isReadingZoom = isMod && (e.key === '+' || e.key === '=' || e.key === '-' || e.code === 'Equal' || e.code === 'Minus' || e.code === 'NumpadAdd' || e.code === 'NumpadSubtract');
        if (!isReadingZoom) return;
      }

      if (isMod) {
        const isZoomIn = e.key === '+' || e.key === '=' || e.code === 'Equal' || e.code === 'NumpadAdd';
        const isZoomOut = e.key === '-' || e.code === 'Minus' || e.code === 'NumpadSubtract';

        if (isZoomIn || isZoomOut) {
          e.preventDefault();
          handlePanelZoom(isZoomIn ? 1.1 : 0.9);
          return;
        }

        if (e.code === 'BracketRight' || e.code === 'BracketLeft') {
          if (!isTextEditing || Boolean(getFocusedFloatingTextId())) {
            e.preventDefault();
            if (e.code === 'BracketRight') {
              executeCommand(e.shiftKey ? 'bringToFront' : 'bringForward');
            } else {
              executeCommand(e.shiftKey ? 'sendToBack' : 'sendBackward');
            }
          }
          return;
        }

        if (e.key.toLowerCase() === 'z') {
          if (!isTextEditing) {
            e.preventDefault();
            if (e.shiftKey) {
              executeCommand('redo');
            } else {
              executeCommand('undo');
            }
          }
          return;
        }

        if (e.key.toLowerCase() === 'y') {
          if (!isTextEditing) {
            e.preventDefault();
            executeCommand('redo');
          }
          return;
        }

        if (e.key.toLowerCase() === 'c') {
          if (!isTextEditing) {
            const hasCanvasTarget = notebookEngine.selection.getSelectedElements().length > 0 || selectAllPendingRef.current;
            const hasDomTextSelection = Boolean(window.getSelection?.()?.toString().trim());
            if (hasCanvasTarget || !hasDomTextSelection) {
              e.preventDefault();
              void executeCommand('copy');
            }
          }
          return;
        }

        if (e.key.toLowerCase() === 'x') {
          if (!isTextEditing) {
            e.preventDefault();
            executeCommand('cut');
          }
          return;
        }

        if (e.key.toLowerCase() === 'v') {
          if (!isTextEditing) {
            if (typeof window !== 'undefined' && Boolean(window.panvas?.clipboard)) {
              e.preventDefault();
              void executeCommand('paste');
            }
            // On Web, allow native paste event to fire so onWindowPaste receives ClipboardEvent without permission prompts.
          }
          return;
        }

        if (e.key.toLowerCase() === 'd') {
          if (!isTextEditing) {
            e.preventDefault();
            executeCommand('duplicate');
          }
          return;
        }

        if (e.key.toLowerCase() === 'a') {
          if (!isTextEditing) {
            e.preventDefault();
            executeCommand('selectAll');
          }
          return;
        }

        return;
      }

      if (isTextEditing) return;

      const key = e.key.toLowerCase();
      const tools = notebookEngine.tools;
      const toolAction: Record<string, () => void> = {
        v: () => tools.setMode('select'), t: () => tools.setMode('text'), e: () => tools.setMode('erase'),
        p: () => tools.setDrawingTool('pen'), n: () => tools.setDrawingTool('pencil'), h: () => tools.setDrawingTool('highlighter'), m: () => tools.setDrawingTool('marker'),
        r: () => tools.setShapeTool('rectangle'), o: () => tools.setShapeTool('ellipse'), a: () => tools.setShapeTool('arrow'), l: () => tools.setShapeTool('line'),
        escape: () => notebookEngine.selection.clearSelection(),
      };
      if (toolAction[key]) toolAction[key]();
      else if ((key === 'delete' || key === 'backspace') && notebookEngine.selection.getSelectedElements().length > 0) {
        e.preventDefault();
        executeCommand('delete');
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [notebookEngine, notebookModeLevel, handlePanelZoom, executeCommand, getFocusedFloatingTextId, setWorkspaceViewMode, workspaceViewMode]);

  // Window paste event listener
  useEffect(() => {
    if (workspaceViewMode !== 'edit') return;
    const onWindowPaste = (e: ClipboardEvent) => {
      if (!isEditingElement(e.target)) handlePasteFromClipboard(e);
    };

    window.addEventListener('paste', onWindowPaste);
    return () => window.removeEventListener('paste', onWindowPaste);
  }, [handlePasteFromClipboard, workspaceViewMode, notebookEngine]);

  const handleContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    const nativePointerType = (e.nativeEvent as unknown as { pointerType?: string }).pointerType;
    const activeMode = notebookEngine.tools.getState().mode;
    const isDrawingMode = activeMode === 'draw' || activeMode === 'erase' || activeMode === 'shape' || activeMode === 'tape';
    const recentPen = nativePointerType === 'pen'
      || (lastPointerTypeRef.current === 'pen' && Date.now() - lastPenPointerAtRef.current < 2_500);
    if (isDrawingMode && recentPen) {
      return;
    }
    const target = e.target as HTMLElement;
    const docBodyEditor = notebookEngine.texts.getTexts()
      .filter(object => object.metadata?.documentRole === 'body')
      .map(object => notebookEngine.texts.getEditor(object.id))
      .find(candidate => candidate && !candidate.isDestroyed && candidate.isEditable && candidate.view.dom.contains(target));
    const blockId = target.closest<HTMLElement>('[data-block-id]')?.dataset.blockId;
    if (docBodyEditor && blockId && !target.closest('[data-block-id]')?.contains(docBodyEditor.view.domAtPos(docBodyEditor.state.selection.from).node)) {
      docBodyEditor.commands.focusDocumentationBlock(blockId);
    }

    if (!docBodyEditor) {
      const targetPageId = focusedPageIdRef.current || activePageId;
      const pageElem = targetPageId ? document.getElementById(`page-${targetPageId}`) : null;
      let hit: { id: string; type: 'stroke' | 'shape' | 'text' | 'image' } | null = null;
      if (pageElem) {
        const rect = pageElem.getBoundingClientRect();
        const pt = notebookEngine.viewport.screenToPage(e.clientX - rect.left, e.clientY - rect.top);
        const pageY = pt.y + (targetPageId ? (logicalScrollBases[targetPageId] ?? 0) : 0);
        hit = notebookEngine.selection.hitTest(pt.x, pageY);
      }
      if (!hit) {
        const textId = target.closest<HTMLElement>('[data-text-object-id]')?.dataset.textObjectId;
        if (textId) {
          const textObj = notebookEngine.texts.getTexts().find(t => t.id === textId);
          if (textObj && textObj.metadata?.documentRole !== 'body') {
            hit = { id: textId, type: 'text' };
          }
        }
      }
      if (hit) {
        const currentSelected = notebookEngine.selection.getSelectedElements();
        if (!currentSelected.some(el => el.id === hit!.id)) {
          notebookEngine.selection.select(hit.id, hit.type, false);
        }
      }
    }

    const hasActiveTextRange = isEditingElement()
      && Boolean(window.getSelection?.()?.toString().trim())
      && Boolean(target.closest('.ProseMirror, input, textarea'));

    setContextMenu({
      isOpen: true,
      x: e.clientX,
      y: e.clientY,
      hasSelection: notebookEngine.selection.getSelectedElements().length > 0,
      isTextEditing: docBodyEditor ? isEditingElement() : hasActiveTextRange,
      canUndo: notebookEngine.history.canUndo(),
      canRedo: notebookEngine.history.canRedo(),
      canConvertHandwriting: notebookEngine.selection.hasSelectedStrokes(),
      editor: docBodyEditor ?? null,
      blockId,
    });
  };

  const handlePaste = async (e: React.ClipboardEvent) => {
    await handlePasteFromClipboard(e);
  };

  const handleDropImplRef = useRef<(e: React.DragEvent) => Promise<void>>(async () => {});
  handleDropImplRef.current = async (e: React.DragEvent) => {
    await UniversalDropRouter.handleExternalDrop(e, {
      onImageDrop: async (file) => {
        await importImage(file, e.clientX, e.clientY);
      },
      onPdfDrop: () => {
        useUIStore.getState().showToast('PDFs cannot be inserted into notebook pages directly.', 'error');
      },
      onUnsupportedDrop: (file) => {
        if (file) {
          useUIStore.getState().showToast(`Unsupported file type: ${file.name}`, 'error');
        }
      }
    });
  };
  const handleDrop = useCallback(async (e: React.DragEvent) => {
    await handleDropImplRef.current(e);
  }, []);

  const handleDragOver = useCallback((e: React.DragEvent) => {
    UniversalDropRouter.handleDragOver(e, ['IMAGE']);
  }, []);

  const activePageRef = useRef(page);
  activePageRef.current = page;
  const handleLayersChange = useCallback(() => {
    setLayerRevision(value => value + 1);
    setTextObjects([...notebookEngine.texts.getTexts()]);
    const currentPageId = focusedPageIdRef.current || activePageRef.current?.id;
    if (!currentPageId) return;
    const snapshot = captureEngineOwnedDrawing(notebookEngine, notebook?.id, currentPageId);
    if (!snapshot) return;
    sectionDataRevisionRef.current[currentPageId] = snapshot.drawingRevision;
    updateSectionDataCache(previous => ({ ...previous, [currentPageId]: snapshot.data }));
    persistDrawing(snapshot);
  }, [notebook?.id, notebookEngine, persistDrawing, updateSectionDataCache]);

  const rebaseLogicalScrollRef = useRef(rebaseLogicalScroll);
  rebaseLogicalScrollRef.current = rebaseLogicalScroll;
  const pageActivateHandlersRef = useRef(new Map<string, () => void>());
  const pageLogicalRebaseHandlersRef = useRef(new Map<string, (base: number, delta: number) => void>());
  useEffect(() => {
    const valid = new Set(currentSectionPages.map(p => p.id));
    for (const key of pageActivateHandlersRef.current.keys()) {
      if (!valid.has(key)) pageActivateHandlersRef.current.delete(key);
    }
    for (const key of pageLogicalRebaseHandlersRef.current.keys()) {
      if (!valid.has(key)) pageLogicalRebaseHandlersRef.current.delete(key);
    }
  }, [currentSectionPageIdsKey]);
  const getActivatePageHandler = (pageId: string) => {
    let fn = pageActivateHandlersRef.current.get(pageId);
    if (!fn) {
      fn = () => handleActivatePageRef.current(pageId);
      pageActivateHandlersRef.current.set(pageId, fn);
    }
    return fn;
  };
  const getLogicalRebaseHandler = (pageId: string) => {
    let fn = pageLogicalRebaseHandlersRef.current.get(pageId);
    if (!fn) {
      fn = (base: number, delta: number) => rebaseLogicalScrollRef.current(pageId, base, delta);
      pageLogicalRebaseHandlersRef.current.set(pageId, fn);
    }
    return fn;
  };

  const handlePageAudioPersisted = useCallback((pageId: string, data: DrawingData) => {
    updateSectionDataCache(previous => ({ ...previous, [pageId]: data }));
    if (focusedPageIdRef.current === pageId) {
      notebookEngine.audio.setAll(data.audioNotes);
      const persistedVoice = (data.objects ?? []).filter(object => object.type === 'text' && object.metadata?.isVoiceNote === true) as TextObject[];
      const ordinary = notebookEngine.texts.getTexts().filter(object => object.metadata?.isVoiceNote !== true);
      const live = new Map(notebookEngine.texts.getTexts().map(object => [object.id, object]));
      const merged = [...ordinary, ...persistedVoice.map(object => live.get(object.id) ?? object)];
      notebookEngine.texts.setTexts(merged);
      setTextObjects(merged);
      notebookEngine.input.notifyChange();
    }
  }, [notebookEngine, updateSectionDataCache]);

  const handleVoiceCommand = useCallback((note: AudioNote, change: { delete: true } | { title: string }) => {
    if (!workspace?.id || !notebook?.id || !focusedPageIdRef.current) return;
    const owner = { workspaceId: workspace.id, notebookId: notebook.id, pageId: focusedPageIdRef.current };
    const persist = (state: VoiceState) => {
      void pageAudioPersistence.replaceVoiceState(owner, state.notes, state.objects).catch(() =>
        useUIStore.getState().showToast('Voice note changes could not be saved.', 'error'));
    };
    changeVoiceNote(notebookEngine, note.id, change, persist);
    handleLayersChange();
  }, [notebookEngine, notebook?.id, workspace?.id, handleLayersChange]);
  const handleDeleteVoiceNote = useCallback((note: AudioNote) => handleVoiceCommand(note, { delete: true }), [handleVoiceCommand]);
  const handleRenameVoiceNote = useCallback((note: AudioNote, title: string) => handleVoiceCommand(note, { title }), [handleVoiceCommand]);
  useEffect(() => {
    notebookEngine.selection.setVoiceDeleteHandler(id => {
      const note = notebookEngine.audio.getAll().find(item => item.id === id);
      if (note) handleDeleteVoiceNote(note);
    });
    return () => notebookEngine.selection.setVoiceDeleteHandler(undefined);
  }, [notebookEngine, handleDeleteVoiceNote]);

  const handleInsertPage = useCallback(async () => {
    const sectionId = page?.sectionId ?? activeNotebookSectionId;
    if (!sectionId) return;

    const layoutMode = pageProperties.layoutMode ?? 'document';
    await useWorkspaceStore.getState().createNotebookPage(sectionId, '', {
      layoutMode,
      pageSize: pageProperties.pageSize,
      orientation: pageProperties.orientation,
      paperColor: pageProperties.paperColor,
      template: pageProperties.template,
      ruleLineColor: pageProperties.ruleLineColor,
      margins: pageProperties.margins,
      infiniteWidth: pageProperties.infiniteWidth,
      titleProvenance: 'default',
      insertAfterPageId: activePageId ?? undefined,
    });
  }, [activePageId, activeNotebookSectionId, page?.sectionId, pageProperties]);

  const runPdfCmd = useCallback(async (kind: 'exportPageToPdf' | 'exportNotebookToPdf' | 'printPage' | 'printNotebook') => {
    const isNb = kind === 'exportNotebookToPdf' || kind === 'printNotebook';
    const targetId = isNb ? notebook?.id : page?.id;
    if (!targetId || (kind === 'exportPageToPdf' && !notebook)) return;
    setIsExportingPdf(true);
    try {
      const cmds = await import('@/services/pdf/notebookExportCommands');
      const activeId = isNb ? focusedPageIdRef.current : page?.id;
      const drawingOverrides = activeId ? { [activeId]: notebookEngine.getDrawingData() } : undefined;
      await cmds[kind](targetId, { drawingOverrides });
    } finally { setIsExportingPdf(false); }
  }, [notebook, notebookEngine, page]);
  const handleExportPagePdf = () => runPdfCmd('exportPageToPdf');
  const handleExportNotebookPdf = () => runPdfCmd('exportNotebookToPdf');
  const handlePrintPage = () => runPdfCmd('printPage');
  const handlePrintNotebook = () => runPdfCmd('printNotebook');

  if (!activePageId) return null;

  // The floating header has three independent control clusters. When the page
  // properties drawer reserves its width, keeping the utilities beside the
  // workspace controls can leave less than the toolbar's compact footprint.
  // Stack those two secondary clusters instead of letting the toolbar overflow
  // into them; every control remains available and the paper viewport is not
  // globally scaled or remounted.
  // On phones the properties panel is a viewport-level bottom sheet that
  // overlays the paper, so it never reserves header width. Mobile detection
  // is viewport-based (matching the max-[599px] styles) rather than pane
  // width, so narrow desktop split panes keep the desktop/tablet contract.
  const defaultPropertiesWidth = !isMobileViewport ? 288 : 0;
  const reservedPropertiesWidth = isPropertiesPanelOpen && workspaceViewMode !== 'present' && !isMobileViewport ? (inspectorWidth || defaultPropertiesWidth) : 0;
  const effectiveHeaderWidth = containerSize.width > 0 ? containerSize.width - reservedPropertiesWidth : 0;
  const isConstrainedHeader = effectiveHeaderWidth > 0 && effectiveHeaderWidth < 560;
  // Desktop Notebook fullscreen owns a quiet top-right utility & Exit Fullscreen pill
  // beside the unified collapsible floating toolbar, suppressing AppShell's fallback pill.
  useEffect(() => {
    if (notebookModeLevel !== 2 || workspaceViewMode === 'present' || useCompactDocumentChrome) {
      return undefined;
    }
    return useLayoutStore.getState().registerSurfaceFullscreenExit();
  }, [notebookModeLevel, workspaceViewMode, useCompactDocumentChrome]);

  const hasInlineNavigator = notebookModeLevel === 0 ? !isSidebarOpen : isNotebookPaneVisible;
  const useTwoTierHeader = (hasInlineNavigator && effectiveHeaderWidth > 0 && effectiveHeaderWidth < 1120)
    || (effectiveHeaderWidth > 0 && effectiveHeaderWidth < 680);
  const pageUtilProps = {
    engine: notebookEngine,
    workspaceId: workspace?.id,
    notebookId: notebook?.id,
    ownerId: focusedPage?.id,
    editable: workspaceViewMode === 'edit',
    onPageDataPersisted: handlePageAudioPersisted,
    onVoiceDelete: handleDeleteVoiceNote,
    onVoiceRename: handleRenameVoiceNote,
    onChange: handleLayersChange,
    onExportPage: () => void handleExportPagePdf(),
    onExportNotebook: () => void handleExportNotebookPdf(),
    onPrintPage: () => void handlePrintPage(),
    onPrintNotebook: () => void handlePrintNotebook(),
    isExporting: isExportingPdf,
  };
  const landscapePageUtilities = !isMobileViewport && hasTouchInput && isCompactWorkspace
    ? <NotebookPageUtilities {...pageUtilProps} embedded />
    : undefined;
  const toolbarProps = {
    editor: activeEditor,
    engine: notebookEngine,
    workspaceId: workspace?.id,
    onConvertHandwriting: convertHandwritingToText,
    onConvertHandwritingToMath: convertHandwritingToMath,
    onTidyHandwriting: handleTidyHandwriting,
    pageUtilities: landscapePageUtilities,
  };

  return (
    <React.Profiler id="NotebookSurface" onRender={gate0OnRender}>
    <div
      data-scroll-direction={scrollDirection}
      className={`panvas-notebook-workspace relative flex h-full w-full min-w-0 overflow-hidden bg-panvas-bg-primary ${isCompactWorkspace ? 'flex-col' : ''} ${useMobileDock ? 'panvas-mobile-docked' : ''}`}
      onPaste={workspaceViewMode === 'edit' ? handlePaste : undefined}
      onDrop={workspaceViewMode === 'edit' ? handleDrop : undefined}
      onDragOver={workspaceViewMode === 'edit' ? handleDragOver : undefined}
      onDragEnter={workspaceViewMode === 'edit' ? handleDragOver : undefined}
      tabIndex={0}
    >
      {/* Responsive Floating Header (Fixed, outside scroll viewport) */}
      {/* Reserve space matching the Page Properties <aside> (w-72) whenever the
          panel is open. Below the xl breakpoint the panel renders as an overlay
          drawer; reserving space only at xl let that drawer cover the floating
          toolbar's right side and the workspace controls on smaller windows. */}
      {/* The three wrappers below are layout only and must stay `pointer-events-none`: they
          are full-height flex cells spanning the width of the header, so making them
          interactive turned the whole top band into an invisible click sink over the top of
          page 1 and over anything scrolled beneath it. Each child re-enables pointer events
          on its own visible chrome. */}
      {useCompactDocumentChrome && workspaceViewMode !== 'present' && notebookModeLevel !== 2 && <div className="panvas-mobile-document-header">
        <button type="button" className="min-w-0 flex-1 truncate text-left text-xs font-medium focus-ring" onClick={() => useUIStore.getState().toggleSidebar()} title="Browse notebook pages">{focusedPage?.title ?? 'Notebook'}</button>
        <div className="panvas-mode-segmented inline-flex shrink-0 items-center rounded-lg border border-panvas-border-subtle bg-panvas-bg-secondary p-0.5" role="group" aria-label="Document mode">
          <button
            type="button"
            aria-label="Read mode"
            aria-pressed={workspaceViewMode === 'read'}
            onClick={() => setWorkspaceViewMode('read')}
            className={`inline-flex h-8 min-h-8 items-center gap-1 rounded-md px-2 max-[419px]:px-1.5 text-xs transition-[background-color,color,transform] duration-150 ease-out active:scale-[0.97] focus-ring ${
              workspaceViewMode === 'read'
                ? 'bg-panvas-bg-elevated text-panvas-text-primary shadow-sm font-semibold'
                : 'text-panvas-text-secondary hover:text-panvas-text-primary font-medium'
            }`}
          >
            <BookOpen size={13} aria-hidden="true" />
            <span>Read</span>
          </button>
          <button
            type="button"
            aria-label="Edit mode"
            aria-pressed={workspaceViewMode === 'edit'}
            onClick={() => setWorkspaceViewMode('edit')}
            className={`inline-flex h-8 min-h-8 items-center gap-1 rounded-md px-2 max-[419px]:px-1.5 text-xs transition-[background-color,color,transform] duration-150 ease-out active:scale-[0.97] focus-ring ${
              workspaceViewMode === 'edit'
                ? 'bg-panvas-accent-blue/15 text-panvas-accent-blue shadow-sm font-semibold'
                : 'text-panvas-text-secondary hover:text-panvas-text-primary font-medium'
            }`}
          >
            <Pencil size={13} aria-hidden="true" />
            <span>Edit</span>
          </button>
        </div>
        <button type="button" onClick={() => handlePanelZoom((containerSize.width - 16) / paperDimensions.width / (notebookEngine.viewport.getState().scale || 1))} className="shrink-0 whitespace-nowrap px-2 max-[419px]:px-1.5 text-xs focus-ring" aria-label="Fit page width">
          <span className="max-[419px]:hidden">Fit width</span>
          <span className="hidden max-[419px]:inline">Fit</span>
        </button>
        <button type="button" className="panvas-icon-control focus-ring" onClick={() => useUIStore.getState().togglePropertiesPanel()} aria-label="Open page and view inspector" aria-expanded={isPropertiesPanelOpen}><PanelRight size={18} /></button>
        <NotebookPageUtilities {...pageUtilProps} compact />
        <NotebookWorkspaceControls focusOnly embedded />
      </div>}
      {!useCompactDocumentChrome && workspaceViewMode !== 'present' && notebookModeLevel === 2 && (
        <div
          style={{
            left: 148,
            right: reservedPropertiesWidth + (needsWindowsCaptionClearance ? 156 : 12),
          }}
          className="panvas-fullscreen-toolbar-host absolute top-3 z-40 flex min-w-0 items-start gap-3 overflow-visible pointer-events-none"
        >
          <div
            ref={fullscreenToolbarHostRef}
            className="min-w-0 flex-1 flex justify-center overflow-visible pointer-events-none"
            aria-label="Fullscreen notebook tools"
          >
            {workspaceViewMode === 'edit' && (
              <NotebookFloatingToolbar
                {...toolbarProps}
                fullscreenToolOnly
                availableWidth={fullscreenToolbarHostWidth === null ? null : Math.max(0, fullscreenToolbarHostWidth - 48)}
              />
            )}
          </div>
          <div
            className="panvas-workspace-controls panvas-floating-surface pointer-events-auto shrink-0 flex items-center gap-1 p-1.5"
            style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
            role="toolbar"
            aria-label="Fullscreen workspace controls"
          >
            <button
              type="button"
              onClick={() => useUIStore.getState().togglePropertiesPanel()}
              aria-pressed={isPropertiesPanelOpen}
              className={`panvas-icon-control shrink-0 focus-ring ${
                isPropertiesPanelOpen
                  ? 'bg-panvas-bg-hover text-panvas-text-primary'
                  : 'text-panvas-text-secondary hover:text-panvas-text-primary hover:bg-panvas-bg-hover'
              }`}
              title="Page & view"
              aria-label="Open page and view inspector"
            >
              <PanelRight size={16} />
            </button>
            <button
              type="button"
              data-testid="exit-fullscreen-pill"
              onClick={() => exitFullscreenSession(setLocation)}
              className="panvas-icon-control shrink-0 focus-ring text-panvas-text-secondary hover:text-panvas-text-primary hover:bg-panvas-bg-hover active:scale-[0.97]"
              title="Exit Fullscreen (Esc)"
              aria-label="Exit Fullscreen"
            >
              <Minimize2 size={15} />
            </button>
          </div>
        </div>
      )}
      {!useCompactDocumentChrome && workspaceViewMode !== 'present' && notebookModeLevel !== 2 && (
        useTwoTierHeader ? (
          <div
            className="panvas-notebook-chrome panvas-notebook-chrome--two-tier panvas-layer-toolbar relative shrink-0 flex flex-col gap-2 px-4 pt-3 pb-2 pointer-events-none border-b border-panvas-border-subtle bg-panvas-bg-primary"
          >
            <div className="flex items-center justify-between gap-3 min-w-0">
              <div className="pointer-events-auto flex flex-shrink items-center gap-1 min-w-0 overflow-hidden max-w-[65%]">
                <NotebookNavigator />
              </div>
              <div className="pointer-events-auto flex flex-shrink-0 items-center gap-2">
                <NotebookPageUtilities {...pageUtilProps} compact={containerSize.width <= 1280} />
                <NotebookWorkspaceControls />
              </div>
            </div>
            {workspaceViewMode === 'edit' && (
              <div className="pointer-events-none flex w-full justify-center min-w-0">
                <NotebookFloatingToolbar {...toolbarProps} />
              </div>
            )}
          </div>
        ) : (
          <div
            style={{
              ...(isCompactWorkspace ? { marginRight: reservedPropertiesWidth } : {}),
              ...(reservedPropertiesWidth > 0 && !isCompactWorkspace ? { right: reservedPropertiesWidth } : {}),
            }}
            className={`panvas-notebook-chrome panvas-layer-toolbar absolute top-0 left-0 right-0 p-4 flex justify-between items-start pointer-events-none gap-4 ${isPropertiesPanelOpen ? 'right-72 max-[599px]:right-0' : ''}`}
          >
            {/* Below ~500px of notebook width the navigator's minimum footprint
                (~116px even fully truncated) starves the toolbar cell below the
                minimal tier and the bar overlaps the workspace controls. Tool
                access wins: the navigator is hidden and navigation stays available
                through the library toggle in the workspace controls. */}
            {hasInlineNavigator && !isCompactWorkspace && !isConstrainedHeader && (containerSize.width === 0 || containerSize.width >= 500) && (
              <div className="pointer-events-auto flex flex-shrink items-start gap-1 min-w-0 overflow-hidden max-w-[24%] xl:max-w-[28%]">
                <NotebookNavigator />
              </div>
            )}

            <div className="pointer-events-none flex-1 flex justify-center items-start min-w-0">
              {workspaceViewMode === 'edit' && <NotebookFloatingToolbar {...toolbarProps} />}
            </div>

            <div className={`pointer-events-auto flex flex-shrink-0 items-end gap-2 ${isConstrainedHeader ? 'flex-col gap-1' : 'items-start'}`}>
              <NotebookPageUtilities {...pageUtilProps} compact={containerSize.width <= 1280} />
              <NotebookWorkspaceControls />
            </div>
          </div>
        )
      )}

      {/* Native Scrolling Viewport: one-finger margin scrolling stays enabled;
          the notebook controller owns pinch even on an inactive page. */}
      <main
        ref={containerRef}
        tabIndex={0}
        aria-label="Notebook pages"
        style={{
          overscrollBehaviorX: 'none',
          overflowX: isHorizontalScroll || (containerSize.width > 0 && !doesContentFitHorizontally(layoutConfig.totalWidth * notebookEngine.viewport.getState().scale, containerSize.width, 1)) ? 'auto' : 'hidden',
          ...(hasTouchInput ? { touchAction: 'pan-x pan-y' } : {}),
          ...(containerToolCursor ? { cursor: containerToolCursor } : {}),
        }}
        className={`panvas-notebook-viewport notebook-viewport relative flex-1 min-w-0 min-h-0 overflow-auto bg-panvas-bg-secondary ${
          toolState.mode === 'hand' ? 'cursor-grab active:cursor-grabbing' : ''
        }`}
        onDrop={handleDrop}
        onDragOver={handleDragOver}
        onDragEnter={handleDragOver}
        onContextMenu={workspaceViewMode === 'edit' ? handleContextMenu : event => event.preventDefault()}
        onPointerDown={e => {
          lastPointerTypeRef.current = e.pointerType;
          if (e.pointerType === 'pen') lastPenPointerAtRef.current = Date.now();
          const nextTouch = e.pointerType === 'touch';
          if (nextTouch !== isTouchDevice) setIsTouchDevice(nextTouch);
          if (containerRef.current && document.activeElement !== containerRef.current) {
            containerRef.current.focus({ preventScroll: true });
          }
          if (contextMenu.isOpen) {
            setContextMenu(prev => (prev.isOpen ? { ...prev, isOpen: false } : prev));
          }
          if (e.pointerType === 'touch') {
            dockTapRef.current = { pointerId: e.pointerId, x: e.clientX, y: e.clientY, time: performance.now() };
          }
        }}
        onPointerUp={e => {
          // A quick tap (not a scroll or pinch) on the document in reading
          // mode asks the mobile tool dock to reveal itself.
          if (e.pointerType !== 'touch') return;
          const tap = dockTapRef.current;
          dockTapRef.current = null;
          if (!tap || tap.pointerId !== e.pointerId) return;
          const moved = Math.hypot(e.clientX - tap.x, e.clientY - tap.y);
          if (moved > 12 || performance.now() - tap.time > 350) return;
          window.dispatchEvent(new CustomEvent('panvas:dock-reveal'));
        }}
        onPointerMove={e => {
          lastPointerTypeRef.current = e.pointerType;
          if (e.pointerType === 'pen') lastPenPointerAtRef.current = Date.now();
          if (e.pointerType === 'touch' && !isTouchDevice) setIsTouchDevice(true);
          else if (e.pointerType !== 'touch' && isTouchDevice) setIsTouchDevice(false);
        }}
      >
        <DocumentToolCursorOverlay toolState={toolState} containerRef={containerRef} />
        {!sectionAppearanceReady ? (
          <div className="flex min-h-full w-full items-center justify-center text-xs text-panvas-text-secondary" role="status">
            Preparing notebook appearance…
          </div>
        ) : (() => {
        const liveScale = notebookEngine.viewport.getState().scale;
        const scaledWidth = layoutConfig.totalWidth * liveScale;
        const fitsHorizontally = containerSize.width > 0 && doesContentFitHorizontally(scaledWidth, containerSize.width, 1);
        const pad = isMobileViewport ? 16 : 64;
        return (
        <div
          ref={sizerRef}
          className="flex flex-col items-center mx-auto"
          style={{
            width: `${fitsHorizontally ? containerSize.width : scaledWidth + pad}px`,
            minHeight: '100%',
            height: `${layoutConfig.totalHeight * liveScale}px`,
            position: 'relative'
          }}
        >
          <div
            ref={surfaceRef}
            className="relative origin-top"
            style={{
              width: `${layoutConfig.totalWidth}px`,
              height: `${layoutConfig.totalHeight}px`,
              transform: `scale(${liveScale})`,
              transformOrigin: 'top center',
            }}
          >
            {layoutConfig.positions.map((pos, index) => {
              const pageNumText = formatPageIndicator(index + 1, totalPages);
              const isFocused = pos.id === focusedPageId;
              const pageItem = currentSectionPageById.get(pos.id)!;
              const sceneOwnerPageId = notebookEngine.getDrawingOwnership().pageId;
              const cachedData = sectionDataCacheRef.current[pos.id];
              // A page-owned preview is marked current for the exact cache entry
              // that was blitted into it at handoff. Prefer that identity for the
              // mount so the incoming live canvas can adopt the preview pixels.
              // Falling back to an older captured snapshot with the same content
              // but different array identities would force a full scene replay.
              const previewCurrent = sceneOwnerPageId === pos.id && Boolean(cachedData)
                && residentDrawingEnginesRef.current.get(pos.id)?.isSurfaceCurrent(cachedData);
              const focusedData = sceneOwnerPageId === pos.id
                ? (previewCurrent ? cachedData : (latestCapturedDrawingRef.current.get(pos.id)?.data ?? cachedData))
                : undefined;
              const renderData = resolveNotebookPageRenderData(
                pos.id,
                focusedPageId,
                sectionDataCacheRef.current,
                focusedData,
                sceneOwnerPageId ?? '',
              );

              const isResident = residentIds.has(pos.id) || isFocused;

              return (
                <div
                  key={pos.id}
                  data-page-id={pos.id}
                  data-page-index={index}
                  data-focused-sheet={isFocused ? 'true' : 'false'}
                  data-scene-owner-sheet-id={isFocused ? notebookEngine.getDrawingOwnership().pageId ?? '' : ''}
                  className="absolute"
                  style={{
                    left: pos.x,
                    top: pos.y,
                    width: pos.width,
                    height: pos.height,
                    contain: 'layout style',
                  }}
                >
                  {isResident ? (
                    <NotebookPageView
                      key={pos.id}
                      page={pageItem}
                      logicalBase={resolvedSectionProperties.get(pos.id)?.pageSize === 'Infinite' || resolvedSectionProperties.get(pos.id)?.layoutMode === 'document' ? logicalScrollBases[pos.id] ?? 0 : 0}
                      onLogicalRebase={getLogicalRebaseHandler(pos.id)}
                      onImageManagerReady={registerPageImages}
                      data={renderData}
                      properties={resolvedSectionProperties.get(pos.id)!}
                      width={pos.width}
                      height={pos.height}
                      pageX={pos.x}
                      pageY={pos.y}
                      layoutTotalWidth={layoutConfig.totalWidth}
                      horizontalPadding={isMobileViewport ? 16 : 64}
                      renderScale={debouncedScale}
                      pageNumberText={pageNumText}
                      isFocused={isFocused}
                      toolState={toolState}
                      notebookEngine={notebookEngine}
                      sceneOwnerPageId={isFocused ? notebookEngine.getDrawingOwnership().pageId ?? '' : ''}
                      previewSource={residentDrawingEnginesRef.current.get(pos.id)}
                      activeEditor={activeEditor}
                      setActiveEditor={setActiveEditor}
                      onActivatePage={getActivatePageHandler(pos.id)}
                      handleDrop={handleDrop}
                      handleDragOver={handleDragOver}
                      editable={workspaceViewMode === 'edit'}
                      onVoiceNoteChange={handleLayersChange}
                      onVoiceNoteDelete={handleDeleteVoiceNote}
                      onVoiceNoteRename={handleRenameVoiceNote}
                      onUpdateProperties={handlePagePropertiesUpdate}
                      onEditMathObject={openEditMathObject}
                    />
                  ) : (
                    <div
                      id={`page-${pos.id}`}
                      data-page-id={pos.id}
                      className="relative shadow-md rounded border border-panvas-border/20 bg-panvas-bg-card/30 flex items-center justify-center text-xs text-panvas-text-tertiary select-none"
                      style={{ width: `${pos.width}px`, height: `${pos.height}px` }}
                    >
                      <span className="font-mono opacity-50">{pageNumText}</span>
                    </div>
                  )}
                  {isFocused && workspaceViewMode === 'edit' && !isMobileViewport && (
                    <button
                      type="button"
                      onPointerDownCapture={event => event.stopPropagation()}
                      onClick={() => void handleInsertPage()}
                      className="panvas-insert-page-button panvas-floating-surface panvas-icon-control absolute bottom-0 left-full ml-3 z-30 h-8 w-8 rounded-full p-0 pointer-events-auto focus-ring"
                      aria-label="Insert page after current page"
                      title="Insert page after current page"
                    >
                      <Plus size={15} />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
        );
        })()}
      </main>

      {useMobileDock && <div className="panvas-mobile-tool-dock">
        <NotebookFloatingToolbar
          {...toolbarProps}
          holdDockVisible={isPropertiesPanelOpen}
          pageUtilities={<NotebookPageUtilities {...pageUtilProps} embedded />}
        />
      </div>}

      {/* Static properties panel on the right */}
      {isPropertiesPanelOpen && workspaceViewMode !== 'present' && (
        <NotebookToolPropertiesPanel
          viewportEngine={notebookEngine.viewport}
          zoom={notebookEngine.viewport.getState().scale}
          properties={pageProperties}
          onUpdateProperties={handlePagePropertiesUpdate}
          onConvertText={handleConvertText}
          canConvertText={Boolean(getConversionText())}
          onApplyPropertiesToAll={handleApplyPropertiesToAll}
          onRestorePropertiesBatch={handleRestorePropertiesBatch}
          onApplyNoteSpaceToSection={handleApplyNoteSpaceToSection}
          onZoom={handlePanelZoom}
        />
      )}

      {/* Right-click Context Menu */}
      <React.Suspense fallback={null}>
        <DocumentationLinkDialog />
        <DocumentationMarkdownDialog />
      </React.Suspense>
      <NotebookContextMenu
        engine={notebookEngine}
        state={contextMenu}
        onClose={() => setContextMenu(prev => (prev.isOpen ? { ...prev, isOpen: false } : prev))}
        onCommand={executeCommand}
      />
      {conversionBarState.open && (
        <React.Suspense fallback={null}>
          <HandwritingConversionBar
            open={conversionBarState.open}
            mode={conversionBarState.mode}
            isRecognizing={conversionBarState.isRecognizing}
            initialValue={conversionBarState.initialValue}
            lineCount={conversionBarState.lineCount}
            strokeCount={conversionBarState.strokeCount}
            statusMessage={conversionBarState.statusMessage}
            isEditingExisting={Boolean(conversionBarState.editingTextId)}
            onApply={applyConversionBar}
            onCancel={cancelConversionBar}
            onRetryMathRecognition={conversionBarState.mode === 'math' ? () => void openHandwritingConversion('math') : undefined}
            onOpenLineOptions={conversionBarState.mode === 'text' && handwritingStrokes.length > 0 ? () => {
              conversionRequestGenRef.current += 1;
              setConversionBarState(prev => ({ ...prev, open: false, isRecognizing: false }));
              setIsHandwritingDialogOpen(true);
            } : undefined}
          />
        </React.Suspense>
      )}
      {isHandwritingDialogOpen && (
        <React.Suspense fallback={null}>
          <HandwritingConversionDialog
            open={isHandwritingDialogOpen}
            strokes={handwritingStrokes}
            initialPreferences={notebookEngine.handwriting.getPreferences()}
            onCancel={() => {
              setIsHandwritingDialogOpen(false);
              setHandwritingStrokes([]);
            }}
            onConfirm={confirmHandwritingConversion}
          />
        </React.Suspense>
      )}
      {workspaceViewMode === 'present' && (
        <React.Suspense fallback={null}>
          <PresentationOverlay onWheel={event => {
            const container = containerRef.current;
            if (!container || event.ctrlKey || event.metaKey) return;
            event.preventDefault();
            container.scrollBy({ left: event.deltaX, top: event.deltaY, behavior: 'auto' });
          }} />
        </React.Suspense>
      )}
    </div>
    </React.Profiler>
  );
}
