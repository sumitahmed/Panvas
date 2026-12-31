import React, { Suspense, lazy, useEffect, useLayoutEffect, useRef, useState, useMemo, useCallback } from 'react';
import { flushSync } from 'react-dom';
import { useLocation } from 'wouter';
import { ArrowLeftRight, ArrowUpDown, Bookmark, BookOpen, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Copy, Download, FileEdit, Hand, Highlighter, Maximize2, Minimize2, Minus, MoreHorizontal, Palette, PanelLeftOpen, PanelRight, Pencil, Plus, RotateCcw, Scan, Wrench, X } from 'lucide-react';
import '@/styles/pdf-reader.css';

const LazyPdfContentEditorModal = lazy(() => import('./studio/PdfContentEditorModal'));
const LazyPdfStudioModal = lazy(() => import('./studio/PdfStudioModal'));
const HandwritingConversionBar = lazy(() => import('@/components/notebook/HandwritingConversionBar').then(m => ({ default: m.HandwritingConversionBar })));
const HandwritingConversionDialog = lazy(() => import('@/components/notebook/HandwritingConversionDialog').then(m => ({ default: m.HandwritingConversionDialog })));
import { PdfThumbnailSidebar } from './PdfThumbnailSidebar';
import { isPdfCancel, PdfPageRenderer, renderPdfPageToCache, resolvePdfBackingScale, resolvePdfDocCacheKey } from './PdfPageRenderer';
import { PdfStaticAnnotationLayer } from './PdfStaticAnnotationLayer';
import {
  clampPdfSidebarWidth,
  clearPdfRenderCache,
  DEFAULT_PDF_SIDEBAR_WIDTH,
  getPdfRenderCache,
  PDF_SIDEBAR_WIDTH_SETTING_KEY,
} from './pdfRenderCache';
import { settingsRepository } from '@/repositories/SettingsRepository';
import { doesContentFitHorizontally, lockScrollDelta } from '@/lib/scrollAxisLock';
import { installWorkspaceWheelFallback } from '@/lib/workspaceWheelFallback';
import { isDrawingRecentlyActive, markNavigationActivity, setDrawingGestureActive } from '@/services/cloudsync/drawingActivity';
import { usePdfViewportZoom } from './usePdfViewportZoom';
import { resolveDocumentToolCursor } from '@/components/notebook/documentToolCursor';
import { usePdfDocument } from '@/hooks/usePdfDocument';
import type { NotebookPage, PdfPageRotation } from '@/types/notebook';
import { NotebookEngine } from '@/components/notebook/engine/NotebookEngine';
import type { ImageManager } from '@/components/notebook/engine/ImageManager';
import { createEmptyDrawingData, type DrawingData, type HistoryCommand, type Shape, type ViewportState, type TextObject } from '@/components/notebook/engine/drawingTypes';
import { generateId } from '@/lib/utils/id';
import { useWorkspaceStore } from '@/stores/workspaceStore';
import { useLayoutStore } from '@/stores/layoutStore';
import { notebookRepository } from '@/repositories/NotebookRepository';
import { NotebookFloatingToolbar } from '@/components/notebook/NotebookFloatingToolbar';
import { FloatingTextEditor } from '@/components/notebook/FloatingTextEditor';
import { NotebookContextMenu, type ContextMenuState } from '@/components/notebook/NotebookContextMenu';
import { useHandwritingConversion } from '@/components/notebook/useHandwritingConversion';
import { imageAssetCache } from '@/components/notebook/engine/ImageAssetCache';
import { computeLayerZBands } from '@/components/notebook/engine/zOrder';
import { copyNotebookVisualAsPng, matchesLastCopiedPng } from '@/services/notebook/notebookPageSnapshot';
import {
  captureClipboardEventFingerprint,
  captureOsClipboardFingerprint,
  emptyOsFingerprint,
  hasSharedElementClipboard,
  shouldPreferInternalClipboard,
} from '@/services/clipboard/sharedElementClipboard';
import { useToolState } from '@/components/notebook/useEngineState';
import type { Editor } from '@tiptap/react';
import { useCanvasStore } from '@/stores/canvasStore';
import { useUIStore } from '@/stores/uiStore';
import { useAuthStore } from '@/stores/authStore';
import { exportAnnotatedPdf } from '@/services/pdf/exportAnnotatedPdf';
import { NotebookPageUtilities } from '@/components/notebook/NotebookPageUtilities';
import { NotebookWorkspaceControls } from '@/components/notebook/NotebookWorkspaceControls';
import { PresentationOverlay } from '@/components/workspace/PresentationOverlay';
import { WorkspaceViewInspectorPanel } from '@/components/workspace/WorkspaceViewControls';
import { enterPrimaryWorkspaceFullscreen, exitFullscreenSession } from '@/components/workspace/workspaceFullscreenActions';
import { isAnyWorkspaceFullscreen } from '@/lib/splitScreenState';
import { canvasRepository } from '@/repositories/CanvasRepository';
import { extractPdfSourcePage, normalizePdfPageState } from '@/services/pdf/pdfPageOperations';
import type { PdfPageStateWithSync } from '@/services/pdf/pdfPageState';
import type { PdfPageEditOperation, PdfPageEditUndoSnapshot } from '@/services/pdf/pdfPageEditor';
import { hasProFeature, useProExtensionRegistry } from '@/lib/proExtensionRegistry';
import { pdfAnnotationStorageId } from '@/services/search/searchIndexEvents';
import { pdfSurroundingGeometry } from '@/components/notebook/engine/pdfCoordinates';
import { pageAudioPersistence } from '@/services/audio/pageAudioPersistenceInstance';
import { resolvePageNoteSpace, type PageNoteSpace } from '@/lib/pageProperties';
import { NoteSpaceControl } from '@/components/notebook/NoteSpaceControl';
import { resolveActivePdfPage } from './pdfNavigation';
import { attachTwoFingerViewportGesture } from '@/components/notebook/engine/touchViewportGesture';
import { useIsMobileViewport } from '@/hooks/useIsMobileViewport';
import { useIsCompactTouchViewport } from '@/hooks/useIsCompactTouchViewport';
import { useHasTouchInput } from '@/hooks/useHasTouchInput';
import { resolvePdfResidentRadius } from '@/components/notebook/pageVisualWindow';
import { isLowRamDevice } from '@/components/notebook/engine/ViewportManager';
import { useFullDarkView } from '@/hooks/useFullDarkView';
import { fullDarkSurfaceColor } from '@/lib/fullDarkView';
import { savePdfPosition, getPdfPosition } from '@/lib/readingPosition';
import {
  getPdfReadingPosition,
  savePdfReadingPosition,
} from '@/lib/pdfReadingPosition';
import { useBookmarkStore } from '@/stores/bookmarkStore';
import { toggleBookmarkWithHistory } from '@/services/bookmarks/bookmarkHistory';
import { isEventOrSelectionInsideAi, registerActiveSurface } from '@/ai/activeSurfaceRegistry';
import { truncateSurfaceText } from '@/ai/surfaceSnapshot';
import { downscaleCanvasToJpegAsync } from '@/lib/surfaceSnapshotAsync';
import { createStickyNote, DEFAULT_STICKY_NOTE_COLOR, isLegacyStickyPlaceholderContent, isStickyNote, STICKY_NOTE_MIN_HEIGHT, STICKY_NOTE_WIDTH } from '@/components/notebook/stickyNotes';
import {
  DEFAULT_PDF_HIGHLIGHT_COLOR,
  extractPdfSelectionPayload,
  getPdfHighlightColorLabel,
  loadRecentPdfHighlightColors,
  normalizePdfHighlightHex,
  recordRecentPdfHighlightColor,
  saveRecentPdfHighlightColors,
  visualRectToPdfSourceRect,
  type PdfTextSelectionPayload,
} from './pdfTextHighlight';

function extractTipTapJsonText(node: any): string {
  if (!node || typeof node !== 'object') return '';
  if (node.type === 'hardBreak') return '\n';
  if (typeof node.text === 'string') return node.text;
  if (!Array.isArray(node.content)) return '';
  const inline = node.content.some((c: any) => typeof c?.text === 'string' || c?.type === 'hardBreak');
  return node.content.map(extractTipTapJsonText).filter(Boolean).join(inline ? '' : '\n');
}

const iconButtonClass = 'panvas-pdf-btn';
interface PdfPageDescriptor {
  source: { width: number; height: number };
  noteSpace: PageNoteSpace;
  drawing: DrawingData;
}
const FALLBACK_DESC: PdfPageDescriptor = { source: { width: 794, height: 1123 }, noteSpace: resolvePageNoteSpace({}), drawing: createEmptyDrawingData() };
const settledPdfScale = (current: number, next: number) => Math.abs(current - next) < 1e-7 ? current : next;

function togglePdfPageBookmark(
  engine: NotebookEngine,
  documentId: string,
  pageNumber: number,
  workspaceId?: string | null,
) {
  if (engine?.history) {
    return toggleBookmarkWithHistory(engine.history, {
      documentId,
      pageIdOrNumber: pageNumber,
      documentType: 'pdf',
      pageNumber,
      title: `Page ${pageNumber}`,
      workspaceId,
    });
  }
  return useBookmarkStore.getState().toggleBookmark(documentId, pageNumber, 'pdf', pageNumber, `Page ${pageNumber}`, workspaceId);
}

function savePdfPageDrawing(
  workspaceId: string,
  notebookId: string,
  ownerPageId: string,
  sourcePage: number,
  data: DrawingData,
) {
  return pageAudioPersistence.saveDrawing(
    { workspaceId, notebookId, pageId: pdfAnnotationStorageId(ownerPageId, sourcePage) },
    data,
    { pdfOwnerPageId: ownerPageId, pdfSourcePage: sourcePage },
  );
}

function centerElementHorizontally(scroller: HTMLElement, element: HTMLElement) {
  const b = scroller.getBoundingClientRect(), e = element.getBoundingClientRect();
  scroller.scrollLeft += e.left + e.width / 2 - b.left - b.width / 2;
}

const offsetTopInScroller = (scroller: HTMLElement, element: HTMLElement) =>
  scroller.scrollTop + element.getBoundingClientRect().top - scroller.getBoundingClientRect().top;

const offsetLeftInScroller = (scroller: HTMLElement, element: HTMLElement) =>
  scroller.scrollLeft + element.getBoundingClientRect().left - scroller.getBoundingClientRect().left;

const KEY_TOOLS: Record<string, [0 | 1 | 2, any]> = {
  v: [0, 'select'], t: [0, 'text'], e: [0, 'erase'],
  p: [1, 'pen'], n: [1, 'pencil'], h: [1, 'highlighter'], m: [1, 'marker'],
  r: [2, 'rectangle'], o: [2, 'ellipse'], a: [2, 'arrow'], l: [2, 'line'],
};

export function PdfWorkspace({ page }: { page?: NotebookPage }) {
  const isPhone = useIsMobileViewport();
  // Landscape phones and small touch tablets read on the mobile dock too.
  const compactTouchViewport = useIsCompactTouchViewport();
  const hasTouchInput = useHasTouchInput();
  const fullDarkView = useFullDarkView();
  const [mobileControlsOpen, setMobileControlsOpen] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const [visiblePage, setVisiblePage] = useState(1);
  const [residentCenter, setResidentCenter] = useState(1);
  const [pdfRevision, setPdfRevision] = useState(0);
  const [isEditingPages, setIsEditingPages] = useState(false);
  const [undoSnapshot, setUndoSnapshot] = useState<PdfPageEditUndoSnapshot | null>(null);
  const [convertModalOpen, setConvertModalOpen] = useState(false);
  const [contentEditorModal, setContentEditorModal] = useState<{ open: boolean; bytes: Uint8Array | null }>({ open: false, bytes: null });
  const [pdfStudioModal, setPdfStudioModal] = useState<{ open: boolean; bytes: Uint8Array | null }>({ open: false, bytes: null });
  const [resumedBannerPage, setResumedBannerPage] = useState<number | null>(null);
  const [pdfSelectMode, setPdfSelectMode] = useState<'text' | 'lasso'>('text');
  const [isFullscreenPageEditing, setIsFullscreenPageEditing] = useState(false);
  const [fullscreenPageDraft, setFullscreenPageDraft] = useState('');
  const [pdfTopCenterWidth, setPdfTopCenterWidth] = useState<number | null>(null);
  const pdfTopCenterRef = useRef<HTMLDivElement>(null);
  const [recentHighlightColors, setRecentHighlightColors] = useState<string[]>(() => loadRecentPdfHighlightColors());
  const [highlightColor, setHighlightColor] = useState<string>(() => loadRecentPdfHighlightColors()[0] ?? DEFAULT_PDF_HIGHLIGHT_COLOR);
  const [isHighlightTrayOpen, setIsHighlightTrayOpen] = useState(false);
  const [textSelectionMenu, setTextSelectionMenu] = useState<{
    mode: 'popover' | 'context';
    payload: PdfTextSelectionPayload;
    x: number;
    y: number;
  } | null>(null);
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
  const [layerRevision, setLayerRevision] = useState(0);
  const handledPasteEventsRef = useRef<WeakSet<Event>>(new WeakSet());
  const lastPenTouchAtRef = useRef(0);
  const selectAllPendingRef = useRef(false);
  const selectionMenuRef = useRef<HTMLDivElement>(null);
  const activeSelectionMenuRef = useRef(textSelectionMenu);
  activeSelectionMenuRef.current = textSelectionMenu;
  const customColorInputRef = useRef<HTMLInputElement>(null);
  const customColorPendingRef = useRef(false);
  const applyTextSelectionHighlightRef = useRef<(payload: PdfTextSelectionPayload, color: string) => void>(() => {});
  const residentCenterRef = useRef(1);
  const hydratingScene = useRef(false);
  const annoDraggingRef = useRef(false);
  const cleanupAnnoDragRef = useRef<(() => void) | null>(null);
  const syncNoteSpaceSeqRef = useRef(0);
  const pendingScrollAnchorRef = useRef<{ page: number; top: number; left: number } | null>(null);

  const { pdfDocument, numPages, isLoading, error } = usePdfDocument(page?.pdfDataId, pdfRevision);
  const workspaces = useWorkspaceStore(s => s.workspaces), notebooks = useWorkspaceStore(s => s.notebooks), { loadWorkspaceContents, setActiveNotebook, setActiveNotebookSection, setActivePage } = useWorkspaceStore.getState();
  const [location, setLocation] = useLocation();
  const notebookModeLevel = useLayoutStore(s => s.notebookModeLevel), workspaceViewMode = useLayoutStore(s => s.workspaceViewMode), scrollDirection = useLayoutStore(s => s.scrollDirection), paneLayout = useLayoutStore(s => s.paneLayout), splitFullscreenSnapshot = useLayoutStore(s => s.splitFullscreenSnapshot), isBrowserFullscreen = useLayoutStore(s => s.isBrowserFullscreen), isElectronFullScreen = useLayoutStore(s => s.isElectronFullScreen), isToolbarCollapsed = useLayoutStore(s => s.isToolbarCollapsed), { setWorkspaceViewMode, toggleScrollDirection } = useLayoutStore.getState();
  const isHorizontalScroll = scrollDirection === 'horizontal';
  const isElectronOnWindows = typeof window !== 'undefined' && Boolean(window.panvas) && !/Mac|iPhone|iPod|iPad/i.test(navigator.userAgent || navigator.platform);
  const needsWindowsCaptionClearance = isElectronOnWindows && !isElectronFullScreen && !isBrowserFullscreen;
  const isFullscreenActive = isAnyWorkspaceFullscreen({
    notebookModeLevel,
    workspaceViewMode,
    splitFullscreenSnapshot,
    isBrowserFullscreen,
  });
  const useToolDock = isPhone || compactTouchViewport;
  const isMobilePdfDrawer = useIsMobileViewport(767);
  const useOverlaySidebar = useToolDock || isMobilePdfDrawer;
  const { features: proFeatures } = useProExtensionRegistry();
  const canConvertToNotebook = hasProFeature('pdf-convert') && Boolean(proFeatures?.ConvertPdfToNotebookModalComponent);
  const pdfResidentRadius = resolvePdfResidentRadius({ isCompactViewport: useToolDock, hasTouchInput, lowRam: isLowRamDevice() });
  const isPropertiesPanelOpen = useUIStore(s => s.isPropertiesPanelOpen), inspectorWidth = useUIStore(s => s.inspectorWidth), { togglePropertiesPanel } = useUIStore.getState();

  const notebook = page ? notebooks.find(item => item.id === page.notebookId) : undefined;
  const workspace = notebook ? workspaces.find(item => item.id === notebook.workspaceId) : undefined;

  // Engine setup — PDF opens in cursor Select mode so text selection and hyperlinks work immediately
  // while the unified annotation toolbar sits ready above the document.
  const notebookEngine = useMemo(() => {
    const engine = new NotebookEngine();
    engine.tools.setMode('select');
    return engine;
  }, []);
  const staticPageImages = useRef(new Map<number, ImageManager>());
  const registerStaticImages = useCallback((sourcePage: number, images: ImageManager | null) => {
    if (images) staticPageImages.current.set(sourcePage, images);
    else staticPageImages.current.delete(sourcePage);
  }, []);
  useEffect(() => {
    notebookEngine.viewport.setRenderTransform({ pan: false, scale: false });
    return () => { notebookEngine.viewport.setRenderTransform({ pan: true, scale: false }); notebookEngine.destroy(); };
  }, [notebookEngine]);
  useLayoutEffect(() => { notebookEngine.drawing.setFullDarkView(fullDarkView); }, [notebookEngine, fullDarkView]);
  const [rasterScale, setRasterScale] = useState(1);
  const annotationGestureActive = useRef(false);
  const rasterPending = useRef(false);
  const [viewport, setViewport] = useState<Readonly<ViewportState>>(() => notebookEngine.viewport.getState());
  // Read the engine directly instead of mirroring it — see useEngineState.ts.
  const toolState = useToolState(notebookEngine);
  const isTextSelectable = workspaceViewMode !== 'present' && (workspaceViewMode === 'read' || (toolState.mode === 'select' && pdfSelectMode === 'text'));
  const [textObjects, setTextObjects] = useState<TextObject[]>([]);
  const [loadedAnnotationId, setLoadedAnnotationId] = useState<string | null>(null);
  const activeAnnotationId = page ? pdfAnnotationStorageId(page.id, currentPage) : null;
  const activeSceneReady = activeAnnotationId !== null && loadedAnnotationId === activeAnnotationId;
  const [activeEditor, setActiveEditor] = useState<Editor | null>(null);
  const liveRef = useRef<{
    workspaceId: string | null; notebookId: string | null; sectionId: string | null; pageId: string | null;
    pdfDataId: string | null; documentSessionId: string | null;
    title: string | null; editor: Editor | null; totalPages: number | null;
    currentPage: number; visiblePage: number; pdfDoc: typeof pdfDocument;
    descriptors: Record<number, PdfPageDescriptor>; rotation: PdfPageRotation;
    geometry: ReturnType<typeof pdfSurroundingGeometry>; isSidebarOpen: boolean;
  }>({} as never);
  useEffect(() => registerActiveSurface({
    kind: 'pdf',
    get workspaceId() { return liveRef.current.workspaceId; },
    get notebookId() { return liveRef.current.notebookId; },
    get pageId() { return liveRef.current.pageId; },
    get title() { return liveRef.current.title; },
    getEngine: () => notebookEngine,
    getEditor: () => liveRef.current.editor,
    getPageNumber: () => liveRef.current.currentPage,
    getTotalPages: () => liveRef.current.totalPages,
    captureSnapshot: async (options) => {
      const meta = liveRef.current, pageNum = meta.currentPage, pdfDoc = meta.pdfDoc;
      if (!meta.pageId) return null;
      const pageLabel = `${pageNum}${meta.totalPages ? `/${meta.totalPages}` : ''}`;
      const parts: string[] = [`[PDF: ${meta.title || 'Document'} · Page ${pageLabel}]`];

      let pdfPage: Awaited<ReturnType<NonNullable<typeof pdfDoc>['getPage']>> | null = null;
      if (pdfDoc) {
        try {
          pdfPage = await pdfDoc.getPage(pageNum);
          const tc = await pdfPage.getTextContent();
          const txt = (tc.items as any[]).map(it => typeof it.str === 'string' ? it.str + (it.hasEOL ? '\n' : ' ') : '').join('').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
          if (txt) parts.push(`[PDF text]\n${txt}`);
        } catch {}
      }

      const summaryData = notebookEngine.getDrawingSummary();
      const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
      const notes = new Set<string>();
      const ssCount = summaryData.strokeCount + summaryData.shapeCount;
      const imgCount = summaryData.imageCount;
      const textCount = summaryData.textCount;
      for (const obj of summaryData.texts) {
        if (isLegacyStickyPlaceholderContent(obj.content)) continue;
        const t = extractTipTapJsonText(obj.content).trim();
        if (t) { notes.add(norm(t)); parts.push(`${isStickyNote(obj) ? '[Sticky note]' : '[Annotation note]'}\n${t}`); }
      }
      const edText = meta.editor && !meta.editor.isDestroyed ? meta.editor.getText().trim() : '';
      if (edText && !notes.has(norm(edText))) parts.push(`[Active annotation editor]\n${edText}`);

      const annCount = ssCount + imgCount + textCount;
      const summary = `PDF page ${pageLabel}${annCount > 0 ? ` · ${annCount} annotation${annCount === 1 ? '' : 's'}` : ''}`;

      let imageSnapshot: Awaited<ReturnType<typeof downscaleCanvasToJpegAsync>> = null;
      if (options?.includeImage !== false && pdfPage) {
        let outCanvas: HTMLCanvasElement | null = null, pdfCanvas: HTMLCanvasElement | null = null;
        try {
          const maxEdge = options?.maxImageEdgePx ?? 1536, rotation = meta.rotation, geom = meta.geometry;
          const effRot = (((pdfPage.rotate ?? 0) + rotation) % 360 + 360) % 360;
          const unscaled = pdfPage.getViewport({ scale: 1, rotation: effRot });
          const visualW = geom.visual.width || unscaled.width, visualH = geom.visual.height || unscaled.height;
          const scale = Math.max(0.1, Math.min(3, maxEdge / Math.max(visualW, visualH)));
          const mk = (w: number, h: number) => { const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h)); return c; };
          outCanvas = mk(visualW * scale, visualH * scale);
          const outCtx = outCanvas.getContext('2d'), outW = outCanvas.width, outH = outCanvas.height;
          if (outCtx) {
            outCtx.fillStyle = '#ffffff'; outCtx.fillRect(0, 0, outW, outH);
            const pdfVp = pdfPage.getViewport({ scale, rotation: effRot });
            pdfCanvas = mk(pdfVp.width, pdfVp.height);
            const pdfCtx = pdfCanvas.getContext('2d');
            if (pdfCtx) {
              await pdfPage.render({ canvasContext: pdfCtx, viewport: pdfVp }).promise;
              outCtx.drawImage(pdfCanvas, geom.pdf.x * scale, geom.pdf.y * scale, (geom.pdf.width || unscaled.width) * scale, (geom.pdf.height || unscaled.height) * scale);
            }
            const pageEl = pageElementRefs.current.get(pageNum), pr = pageEl?.getBoundingClientRect();
            if (pageEl && pr?.width && pr.height) {
              for (const c of pageEl.querySelectorAll('canvas')) {
                if (c.hasAttribute('data-pdf-raster') || !c.width || !c.height) continue;
                const st = getComputedStyle(c), r = c.getBoundingClientRect();
                if (st.display !== 'none' && st.visibility === 'visible' && +(st.opacity || 1) > 0 && r.width > 0 && r.height > 0) {
                  try { outCtx.drawImage(c, ((r.left - pr.left) / pr.width) * outW, ((r.top - pr.top) / pr.height) * outH, (r.width / pr.width) * outW, (r.height / pr.height) * outH); } catch {}
                }
              }
            } else if (canvasRef.current?.width && canvasRef.current?.height) {
              try { outCtx.drawImage(canvasRef.current, 0, 0, outW, outH); } catch {}
            }
            imageSnapshot = await downscaleCanvasToJpegAsync(outCanvas, maxEdge);
          }
        } catch {} finally {
          if (pdfCanvas) pdfCanvas.width = pdfCanvas.height = 0;
          if (outCanvas) outCanvas.width = outCanvas.height = 0;
        }
      }

      const { text } = truncateSurfaceText(parts.join('\n\n'), options?.maxTextChars ?? 24000);
      return {
        kind: 'pdf', label: meta.title || 'PDF document', workspaceId: meta.workspaceId, notebookId: meta.notebookId,
        sectionId: meta.sectionId, pageId: meta.pageId, pageNumber: pageNum, totalPages: meta.totalPages,
        textContent: text, summary, ...(imageSnapshot ?? {}),
      };
    },
    applyPdfAnnotation: async (req) => {
      const meta = liveRef.current, mountedPage = meta.currentPage;
      const pdfPageId = meta.pageId ? pdfAnnotationStorageId(meta.pageId, mountedPage) : '';
      if (!meta.pageId || req.pageNumber !== mountedPage || notebookEngine.getDrawingOwnership().pageId !== pdfPageId) return { ok: false, summary: '', error: 'page_not_mounted' };
      if (!notebookEngine.drawing.canEditActiveLayer()) return { ok: false, summary: '', error: 'active_layer_locked' };

      const source = meta.geometry.source, activeLayerId = notebookEngine.layers.getActiveLayerId();
      const isHighlight = req.kind === 'highlight', isCallout = req.kind === 'callout';
      const paragraphs = (req.text || '').split(/\r?\n/).map(line => ({ type: 'paragraph', content: line ? [{ type: 'text', text: line }] : [] }));
      const width = Math.max(isHighlight ? 24 : 160, req.width ?? (isHighlight ? Math.min(260, Math.round(source.width * 0.4)) : isCallout ? 240 : 220));
      const x = req.x ?? (isHighlight ? 48 : Math.max(24, Math.round(source.width - width - 32))), y = req.y ?? (isHighlight ? 72 : 64);
      const id = generateId(isHighlight ? 'shape' : 'txt'), createdAt = Date.now();
      let createdShape: Shape | null = null, createdText: TextObject | null = null;

      if (isHighlight) {
        const color = req.color || '#facc15';
        createdShape = {
          id, type: 'shape', shapeType: 'rectangle', x, y, width, height: Math.max(12, req.height ?? 28),
          color, strokeWidth: 1, fill: color, rotation: 0, opacity: 0.35, createdAt, layerId: activeLayerId,
          metadata: { pdfAnnotationKind: 'highlight', ...(req.text ? { noteText: req.text } : {}) },
        };
      } else {
        const content = { type: 'doc', content: isCallout ? [{ type: 'callout', attrs: { icon: 'ℹ', tone: 'note' }, content: paragraphs }] : paragraphs };
        const base = isCallout
          ? { id, type: 'text' as const, x, y, width, height: req.height ?? 120, createdAt, metadata: { richTextSchemaVersion: 3, pdfAnnotationKind: 'callout' } }
          : (() => { const n = createStickyNote({ id, x, y, color: req.color || DEFAULT_STICKY_NOTE_COLOR }); return { ...n, width, height: req.height ?? n.height, metadata: { ...n.metadata, pdfAnnotationKind: 'note' } }; })();
        createdText = { ...base, layerId: activeLayerId, content };
      }

      const finishMutation = (isUndo: boolean) => {
        if (notebookEngine.getDrawingOwnership().pageId !== pdfPageId) return;
        if (createdShape) {
          if (isUndo) notebookEngine.shapes.removeShape(createdShape.id);
          else if (!notebookEngine.shapes.getShape(createdShape.id)) notebookEngine.shapes.addShape(structuredClone(createdShape));
        } else if (createdText) {
          if (isUndo) notebookEngine.texts.removeText(createdText.id);
          else if (!notebookEngine.texts.getTexts().some(t => t.id === createdText!.id)) notebookEngine.texts.addText(structuredClone(createdText));
          setTextObjects([...notebookEngine.texts.getTexts()]);
        }
        if (isUndo) notebookEngine.selection.clearSelection();
        notebookEngine.drawing.redraw();
        if (meta.workspaceId && meta.notebookId && meta.pageId) void savePdfPageDrawing(meta.workspaceId, meta.notebookId, meta.pageId, mountedPage, notebookEngine.getDrawingData());
      };

      const command: HistoryCommand = {
        description: `${isHighlight ? 'Highlight on PDF' : `Add PDF ${req.kind} on`} page ${mountedPage}`,
        execute: () => finishMutation(false),
        undo: () => finishMutation(true),
      };
      notebookEngine.history.push(command);
      let undone = false;
      return {
        ok: true,
        summary: `Added ${req.kind} on ${meta.title || 'PDF'} p.${mountedPage}`,
        undo: () => {
          if (undone || liveRef.current.currentPage !== mountedPage || notebookEngine.getDrawingOwnership().pageId !== pdfPageId) return false;
          undone = true;
          if (notebookEngine.history.nextCommand('undo') === command) notebookEngine.history.undo(); else command.undo();
          return true;
        },
      };
    },
  }), [notebookEngine]);
  const [noteSpace, setNoteSpace] = useState<PageNoteSpace>(() => resolvePageNoteSpace({}));
  const [sourcePaperDimensions, setSourcePaperDimensions] = useState({ width: 794, height: 1123 });
  const [dimensionsSourceId, setDimensionsSourceId] = useState<string | undefined>();
  const [pageDescriptors, setPageDescriptors] = useState<Record<number, PdfPageDescriptor>>({});
  const [isExporting, setIsExporting] = useState(false);
  const userId = useAuthStore(state => state.user?.id ?? null);
  const pdfPageState = useMemo(() => normalizePdfPageState(page?.pdfPageState, numPages), [numPages, page?.pdfPageState]);
  const [syncResearchSpaceAllPages, setSyncResearchSpaceAllPages] = useState<boolean>(
    () => Boolean((page?.pdfPageState as PdfPageStateWithSync | undefined)?.syncResearchSpaceAllPages),
  );
  useEffect(() => {
    setSyncResearchSpaceAllPages(Boolean((page?.pdfPageState as PdfPageStateWithSync | undefined)?.syncResearchSpaceAllPages));
  }, [page?.id, page?.pdfPageState]);
  const currentRotation = pdfPageState.rotations[currentPage] ?? 0;
  const currentOrderIndex = Math.max(0, pdfPageState.pageOrder.indexOf(visiblePage));
  const residentOrderIndex = Math.max(0, pdfPageState.pageOrder.indexOf(residentCenter));
  const retainNearbyPages = useCallback((sourcePage: number) => {
    // Slide residency early enough (radius - 1) so the next pages mount and
    // begin background bitmap rendering before the reader reaches them.
    const slack = Math.max(0, pdfResidentRadius - 1);
    if (Math.abs(pdfPageState.pageOrder.indexOf(sourcePage) - pdfPageState.pageOrder.indexOf(residentCenterRef.current)) <= slack) return;
    residentCenterRef.current = sourcePage;
    setResidentCenter(sourcePage);
  }, [pdfPageState.pageOrder, pdfResidentRadius]);
  const currentSource = pageDescriptors[currentPage]?.source ?? sourcePaperDimensions;
  const currentNoteSpace = activeSceneReady ? noteSpace : pageDescriptors[currentPage]?.noteSpace ?? noteSpace;
  const primaryGeometry = useMemo(() => pdfSurroundingGeometry(currentSource, currentRotation, currentNoteSpace), [currentSource, currentRotation, currentNoteSpace]);
  const paperDimensions = primaryGeometry.visual;
  const patchDescriptor = (p: number, patch: Partial<PdfPageDescriptor>) => {
    if (patch.drawing && loadedDrawingPagesRef.current.has(p)) {
      latestDrawingByPageRef.current.set(p, patch.drawing);
    }
    setPageDescriptors(cur => cur[p] ? { ...cur, [p]: { ...cur[p], ...patch } } : cur);
  };
  useEffect(() => notebookEngine.onPropertiesChange(props => {
    if (hydratingScene.current) return;
    const nextNoteSpace = resolvePageNoteSpace(props);
    setNoteSpace(nextNoteSpace);
    patchDescriptor(currentPage, { noteSpace: nextNoteSpace, drawing: notebookEngine.getDrawingData() });
  }), [currentPage, notebookEngine]);
  useLayoutEffect(() => {
    notebookEngine.viewport.setPageCoordinateTransform(currentRotation, primaryGeometry.sheet.width, primaryGeometry.sheet.height, primaryGeometry.offset.x, primaryGeometry.offset.y);
    notebookEngine.drawing.redraw();
  }, [notebookEngine, currentRotation, primaryGeometry]);

  useEffect(() => () => {
    cleanupAnnoDragRef.current?.();
  }, []);

  const handlePrimaryEditorFocus = (editor: Editor) => setActiveEditor(editor);

  const containerRef = useRef<HTMLDivElement>(null);
  const documentScrollRef = useRef<HTMLDivElement>(null);
  const pageElementRefs = useRef(new Map<number, HTMLDivElement>());
  const { setZoom: setZoomStable, getScale: getZoomScale, isZooming, captureTouchAnchor } = usePdfViewportZoom(notebookEngine.viewport, documentScrollRef, pageElementRefs, currentPage);
  const commandedPageRef = useRef<number | null>(null);
  const scrollFrameRef = useRef<number | null>(null);
  const chromeLayerRef = useRef<HTMLDivElement>(null);
  const sidebarRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [containerSize, setContainerSize] = useState({ width: 0, height: 0 });
  const [scrollViewportSize, setScrollViewportSize] = useState({ width: 0, height: 0 });
  const [pdfSidebarWidth, setPdfSidebarWidth] = useState(DEFAULT_PDF_SIDEBAR_WIDTH);
  const [sidebarWidth, setSidebarWidth] = useState(() => (!useOverlaySidebar ? DEFAULT_PDF_SIDEBAR_WIDTH : 0));
  const [isSidebarResizing, setIsSidebarResizing] = useState(false);
  const isResizingSidebarRef = useRef(false);
  const scrollDirectionRef = useRef<1 | -1>(1);
  const prevScrollTopRef = useRef(0);
  const pdfFitsHorizontallyRef = useRef(true);
  const positionedDocumentRef = useRef<string | null>(null);
  const pendingResumeRef = useRef<{
    sessionId: string;
    page: number;
    scrollTop: number;
    zoom: number | null;
    fromSessionJump: boolean;
  } | null>(null);
  const [isBottomNavCollapsed, setIsBottomNavCollapsed] = useState(false);
  const loadedDrawingPagesRef = useRef<Set<number>>(new Set());
  const latestDrawingByPageRef = useRef<Map<number, DrawingData>>(new Map());
  const geometryReady = numPages > 0 && Boolean(pageDescriptors[currentPage] || Object.keys(pageDescriptors).length > 0);
  

  
  // Sidebar toggle
  const [isSidebarOpen, setIsSidebarOpen] = useState(() => !useOverlaySidebar);
  const computedSessionId = page?.id ?? page?.pdfDataId ?? null;
  liveRef.current = {
    workspaceId: workspace?.id ?? null, notebookId: notebook?.id ?? null, sectionId: page?.sectionId ?? null,
    pageId: page?.id ?? null, pdfDataId: page?.pdfDataId ?? null, documentSessionId: computedSessionId,
    title: page?.title ?? null, editor: activeEditor,
    totalPages: numPages > 0 ? numPages : null, currentPage, visiblePage, pdfDoc: pdfDocument,
    descriptors: pageDescriptors, rotation: currentRotation, geometry: primaryGeometry, isSidebarOpen,
  };
  useEffect(() => { if (useOverlaySidebar) setIsSidebarOpen(false); }, [useOverlaySidebar]);

  useEffect(() => {
    let cancelled = false;
    void settingsRepository.get(PDF_SIDEBAR_WIDTH_SETTING_KEY).then(saved => {
      if (cancelled) return;
      const parsed = typeof saved === 'number' ? saved : Number(saved);
      if (Number.isFinite(parsed) && parsed > 0) {
        const clamped = clampPdfSidebarWidth(parsed);
        setPdfSidebarWidth(clamped);
        if (!useOverlaySidebar && isSidebarOpen && workspaceViewMode !== 'present') {
          setSidebarWidth(clamped);
        }
      }
    });
    return () => { cancelled = true; };
  }, []);

  const handleSidebarResizeWidth = useCallback((nextWidth: number, commit: boolean) => {
    const clamped = clampPdfSidebarWidth(nextWidth);
    if (!commit) {
      isResizingSidebarRef.current = true;
      setIsSidebarResizing(prev => (prev ? prev : true));
      if (sidebarRef.current) sidebarRef.current.style.width = `${clamped}px`;
      if (chromeLayerRef.current && !useOverlaySidebar && isSidebarOpen && workspaceViewMode !== 'present') {
        chromeLayerRef.current.style.left = `${clamped}px`;
      }
      return;
    }
    isResizingSidebarRef.current = false;
    setIsSidebarResizing(false);
    setPdfSidebarWidth(clamped);
    setSidebarWidth(!useOverlaySidebar && isSidebarOpen && workspaceViewMode !== 'present' ? clamped : 0);
    if (sidebarRef.current) sidebarRef.current.style.width = `${clamped}px`;
    if (chromeLayerRef.current) {
      chromeLayerRef.current.style.left = !useOverlaySidebar && isSidebarOpen && workspaceViewMode !== 'present' ? `${clamped}px` : '0px';
    }
    void settingsRepository.set(PDF_SIDEBAR_WIDTH_SETTING_KEY, clamped);
  }, [isSidebarOpen, useOverlaySidebar, workspaceViewMode]);

  const handleResetSidebarWidth = useCallback(() => {
    handleSidebarResizeWidth(DEFAULT_PDF_SIDEBAR_WIDTH, true);
  }, [handleSidebarResizeWidth]);
  const previousPdfSidebar = useRef<boolean | null>(null);
  useEffect(() => {
    if (notebookModeLevel === 2) {
      previousPdfSidebar.current = isSidebarOpen;
      setIsSidebarOpen(false);
    } else if (previousPdfSidebar.current !== null) {
      setIsSidebarOpen(previousPdfSidebar.current);
      previousPdfSidebar.current = null;
    }
  }, [notebookModeLevel]);

  const prevPdfViewModeRef = useRef(workspaceViewMode);
  const savedPdfEditToolRef = useRef<{
    mode: ReturnType<NotebookEngine['tools']['getState']>['mode'];
    drawingTool: ReturnType<NotebookEngine['tools']['getState']>['drawingTool'];
    shapeTool: ReturnType<NotebookEngine['tools']['getState']>['shapeTool'];
  } | null>(null);
  useEffect(() => {
    const prev = prevPdfViewModeRef.current;
    prevPdfViewModeRef.current = workspaceViewMode;
    if (workspaceViewMode !== 'edit') {
      if (prev === 'edit') {
        const current = notebookEngine.tools.getState();
        savedPdfEditToolRef.current = {
          mode: current.mode,
          drawingTool: current.drawingTool,
          shapeTool: current.shapeTool,
        };
      }
      notebookEngine.tools.setMode('hand');
      setActiveEditor(null);
    } else if (prev !== 'edit') {
      const saved = savedPdfEditToolRef.current;
      if (!saved || saved.mode === 'select') notebookEngine.tools.setMode('select');
      else if (saved.mode === 'draw') notebookEngine.tools.setDrawingTool(saved.drawingTool);
      else if (saved.mode === 'shape') notebookEngine.tools.setShapeTool(saved.shapeTool);
      else notebookEngine.tools.setMode(saved.mode);
    }
  }, [notebookEngine, workspaceViewMode]);

  // Annotation canvases use the same touch-action contract as notebook pages.
  // Restore two-finger pan/pinch on the document scroller itself, preserving
  // direct one-finger draw/select and the existing PDF persistence path.
  useEffect(() => {
    const scroller = documentScrollRef.current;
    if (!scroller) return;
    return attachTwoFingerViewportGesture({
      target: scroller,
      getScale: () => notebookEngine.viewport.getState().scale,
      setScale: scale => setZoomStable(scale),
      captureContentAnchor: captureTouchAnchor,
      cancelActivePointerInteraction: () => notebookEngine.input.cancelActivePointerInteraction(),
      navigationGestures: notebookEngine.input.navigationGestures,
      subscribeCancellation: cancel => notebookEngine.tools.subscribe(cancel),
    });
  }, [notebookEngine, isLoading, numPages, setZoomStable, captureTouchAnchor]);

  // PdfWorkspace is reused when moving directly between PDF pages. A page number
  // from the previous document is not meaningful for the newly selected document.
  const fittedDocumentRef = useRef<string | null>(null);
  const documentSessionId = page?.id ?? page?.pdfDataId ?? null;
  const pdfDocCacheKey = useMemo(
    () => resolvePdfDocCacheKey(pdfDocument, documentSessionId ?? undefined),
    [pdfDocument, documentSessionId],
  );
  const readingPositionFlushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flushReadingPosition = useCallback((override?: { pageId: string | null; pdfDataId: string | null; sessionId: string | null }) => {
    if (readingPositionFlushTimerRef.current !== null) {
      clearTimeout(readingPositionFlushTimerRef.current);
      readingPositionFlushTimerRef.current = null;
    }
    const session = override ? override.sessionId : liveRef.current.documentSessionId;
    if (!session || positionedDocumentRef.current !== session || commandedPageRef.current) return;
    const targetPageId = override ? override.pageId : liveRef.current.pageId;
    const targetPdfDataId = override ? override.pdfDataId : liveRef.current.pdfDataId;
    if (!targetPageId && !targetPdfDataId) return;
    const scroller = documentScrollRef.current;
    const activePageNum = Math.max(1, liveRef.current.visiblePage || liveRef.current.currentPage || 1);
    const scrollTop = scroller?.scrollTop ?? 0;
    const zoomScale = notebookEngine.viewport.getState().scale;
    const maxPages = liveRef.current.totalPages ?? undefined;
    savePdfReadingPosition({
      pageId: targetPageId,
      pdfDataId: targetPdfDataId,
      page: activePageNum,
      scrollTop,
      zoom: zoomScale,
      maxPages,
    });
    if (targetPageId && scroller) {
      savePdfPosition(targetPageId, { pdfPage: activePageNum, scrollX: scroller.scrollLeft, scrollY: scrollTop });
    }
  }, [notebookEngine]);

  const scheduleReadingPositionSave = useCallback(() => {
    if (readingPositionFlushTimerRef.current !== null) {
      clearTimeout(readingPositionFlushTimerRef.current);
    }
    readingPositionFlushTimerRef.current = setTimeout(() => {
      readingPositionFlushTimerRef.current = null;
      flushReadingPosition();
    }, 250);
  }, [flushReadingPosition]);

  useEffect(() => {
    const onPageHide = () => flushReadingPosition();
    const onBeforeUnload = () => flushReadingPosition();
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') flushReadingPosition();
    };
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('beforeunload', onBeforeUnload);
    document.addEventListener('visibilitychange', onVisibilityChange);
    const snapPageId = page?.id ?? null;
    const snapPdfDataId = page?.pdfDataId ?? null;
    const snapSessionId = documentSessionId;
    return () => {
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('beforeunload', onBeforeUnload);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      flushReadingPosition({ pageId: snapPageId, pdfDataId: snapPdfDataId, sessionId: snapSessionId });
    };
  }, [documentSessionId, page?.id, page?.pdfDataId, flushReadingPosition]);

  useEffect(() => {
    if (!documentSessionId || positionedDocumentRef.current !== documentSessionId || commandedPageRef.current) return;
    scheduleReadingPositionSave();
  }, [viewport.scale, documentSessionId, scheduleReadingPositionSave]);

  useEffect(() => {
    if (resumedBannerPage === null) return;
    const timer = window.setTimeout(() => setResumedBannerPage(null), 2500);
    return () => window.clearTimeout(timer);
  }, [resumedBannerPage]);

  useEffect(() => {
    setCurrentPage(1); setVisiblePage(1); residentCenterRef.current = 1; setResidentCenter(1);
    commandedPageRef.current = null; fittedDocumentRef.current = null; positionedDocumentRef.current = null;
    pendingResumeRef.current = null; setResumedBannerPage(null);
    prevScrollTopRef.current = 0; scrollDirectionRef.current = 1;
    setDimensionsSourceId(undefined); loadedDrawingPagesRef.current.clear(); latestDrawingByPageRef.current.clear(); setPageDescriptors({});
    setUndoSnapshot(null); setConvertModalOpen(false);
    setContentEditorModal({ open: false, bytes: null }); setPdfStudioModal({ open: false, bytes: null });
  }, [page?.id, page?.pdfDataId]);

  useEffect(() => () => {
    clearPdfRenderCache(pdfDocCacheKey);
  }, [pdfDocCacheKey, pdfRevision]);

  // Clear bounded session PDF edit undo snapshot on unmount
  useEffect(() => () => { setUndoSnapshot(null); }, []);

  // Open conversion modal if triggered via context menu while viewing this PDF
  useEffect(() => {
    const onConvertEvent = (e: Event) => {
      const detail = (e as CustomEvent<{ pageId?: string; pdfDataId?: string }>).detail;
      if (!detail || !page) return;
      if (detail.pageId === page.id || (detail.pdfDataId && detail.pdfDataId === page.pdfDataId)) {
        setConvertModalOpen(true);
      }
    };
    window.addEventListener('panvas:convert-pdf-to-notebook', onConvertEvent);
    return () => window.removeEventListener('panvas:convert-pdf-to-notebook', onConvertEvent);
  }, [page?.id, page?.pdfDataId]);

  // Lazy/batched page loading: prioritize the resident window immediately so
  // large PDFs (100+ pages) render without stalling mount or loading all pages upfront.
  useEffect(() => {
    if (!pdfDocument || !page || !workspace || !notebook || numPages < 1) return;
    let cancelled = false;
    let batchTimer: ReturnType<typeof setTimeout> | null = null;

    const loadPages = async (pages: number[], includeDrawing: boolean) => {
      if (!pages.length) return;
      const startSyncSeq = syncNoteSpaceSeqRef.current;
      const entries = await Promise.all(pages.map(async sourcePage => {
        const pdfPage = await pdfDocument.getPage(sourcePage);
        const vp = pdfPage.getViewport({ scale: 1 });
        let drawing: DrawingData | null = null;
        if (includeDrawing) {
          drawing = await notebookRepository.loadDrawingData(workspace.id, notebook.id, pdfAnnotationStorageId(page.id, sourcePage));
          if (!cancelled) loadedDrawingPagesRef.current.add(sourcePage);
        }
        const base = liveRef.current.descriptors[sourcePage] ?? FALLBACK_DESC;
        const staleSync = syncNoteSpaceSeqRef.current !== startSyncSeq;
        const resolvedNoteSpace = staleSync
          ? base.noteSpace
          : drawing ? resolvePageNoteSpace(drawing.properties ?? {}) : base.noteSpace;
        const resolvedDrawing = drawing
          ? (staleSync ? { ...drawing, properties: { ...(drawing.properties ?? {}), extraTop: base.noteSpace.top, extraRight: base.noteSpace.right, extraBottom: base.noteSpace.bottom, extraLeft: base.noteSpace.left, extraHeight: 0 } } : drawing)
          : base.drawing;
        return [sourcePage, {
          source: { width: vp.width, height: vp.height },
          noteSpace: resolvedNoteSpace,
          drawing: resolvedDrawing,
        }, includeDrawing] as const;
      }));
      if (!cancelled && entries.length) {
        const merged = { ...liveRef.current.descriptors };
        for (const [sourcePage, desc, hasDrawing] of entries) {
          if (!hasDrawing && merged[sourcePage] && loadedDrawingPagesRef.current.has(sourcePage)) {
            continue;
          }
          if (hasDrawing) {
            const existingLatest = latestDrawingByPageRef.current.get(sourcePage);
            if (!existingLatest) {
              latestDrawingByPageRef.current.set(sourcePage, desc.drawing);
            } else {
              merged[sourcePage] = { ...desc, drawing: existingLatest, noteSpace: resolvePageNoteSpace(existingLatest.properties ?? desc.noteSpace) };
              continue;
            }
          }
          merged[sourcePage] = desc;
        }
        liveRef.current.descriptors = merged;
        setPageDescriptors(prev => {
          const next = { ...prev };
          for (const [sourcePage, desc, hasDrawing] of entries) {
            if (!hasDrawing && next[sourcePage] && loadedDrawingPagesRef.current.has(sourcePage)) {
              continue;
            }
            const existingLatest = hasDrawing ? latestDrawingByPageRef.current.get(sourcePage) : undefined;
            next[sourcePage] = existingLatest
              ? { ...desc, drawing: existingLatest, noteSpace: resolvePageNoteSpace(existingLatest.properties ?? desc.noteSpace) }
              : desc;
          }
          return next;
        });
      }
    };

    const run = async () => {
      try {
        const order = pdfPageState.pageOrder, centerIdx = Math.max(0, order.indexOf(residentCenter)), r = Math.max(pdfResidentRadius + 1, 2);
        const needs = (p: number) => !liveRef.current.descriptors[p] || !loadedDrawingPagesRef.current.has(p);
        const win: number[] = [];
        for (let i = Math.max(0, centerIdx - r); i <= Math.min(order.length - 1, centerIdx + r); i += 1) {
          const p = order[i];
          if (p !== undefined && needs(p)) win.push(p);
        }
        if (needs(currentPage) && !win.includes(currentPage)) win.unshift(currentPage);
        await loadPages(win, true);

        const loadedWin = new Set(win);
        const remaining = order.filter(p => !loadedWin.has(p) && !liveRef.current.descriptors[p]);
        for (let i = 0; i < remaining.length && !cancelled; i += 4) {
          await loadPages(remaining.slice(i, i + 4).filter(p => !liveRef.current.descriptors[p]), false);
          if (i + 4 < remaining.length && !cancelled) await new Promise<void>(res => { batchTimer = setTimeout(res, 16); });
        }
      } catch (e) {
        if (!cancelled && !isPdfCancel(e)) console.error('[PdfWorkspace] PDF page geometry load failed:', e);
      }
    };

    void run();
    return () => {
      cancelled = true;
      if (batchTimer !== null) clearTimeout(batchTimer);
    };
  }, [notebook?.id, numPages, page?.id, pdfDocument, workspace?.id, residentCenter, pdfResidentRadius, currentPage, pdfPageState.pageOrder]);

  useEffect(() => {
    const descriptor = pageDescriptors[currentPage];
    if (!descriptor) return;
    setSourcePaperDimensions(descriptor.source);
    setNoteSpace(descriptor.noteSpace);
    setDimensionsSourceId(page?.pdfDataId);
  }, [currentPage, page?.pdfDataId, pageDescriptors]);

  const textObjectsSignatureRef = useRef('');
  const syncTextObjectsIfChanged = useCallback(() => {
    const next = notebookEngine.texts.getTexts();
    let sig = `${next.length}`;
    for (let i = 0; i < next.length; i += 1) {
      const t = next[i];
      sig += `|${t.id}:${t.x}:${t.y}:${t.width}:${t.height}:${t.layerId}:${t.zIndex ?? 0}:${t.fontFamily ?? ''}:${t.lineHeight ?? ''}:${t.paragraphSpacing ?? ''}:${String(t.metadata?.isStickyNote ?? '')}:${String(t.metadata?.color ?? '')}:${String(t.metadata?.opacity ?? '')}:${String(t.metadata?.shape ?? '')}:${String(t.metadata?.paper ?? '')}:${String(t.metadata?.latex ?? '')}:${String(t.metadata?.elementBackground ?? '')}:${t.rotation ?? 0}`;
    }
    if (sig === textObjectsSignatureRef.current) return;
    textObjectsSignatureRef.current = sig;
    setTextObjects([...next]);
    setLayerRevision(v => v + 1);
  }, [notebookEngine]);

  const activatePage = useCallback((sourcePage: number) => {
    const target = Math.max(1, Math.min(numPages || 1, sourcePage));
    const outgoing = liveRef.current.currentPage;
    const activePageId = liveRef.current.pageId;
    if (activePageId && outgoing !== target && notebookEngine.getDrawingOwnership().pageId === pdfAnnotationStorageId(activePageId, outgoing)) {
      const outgoingDrawing = notebookEngine.getDrawingData();
      latestDrawingByPageRef.current.set(outgoing, outgoingDrawing);
      patchDescriptor(outgoing, { drawing: outgoingDrawing });
    }
    const images = staticPageImages.current.get(target);
    const cachedDesc = liveRef.current.descriptors[target];
    const cachedDrawing = latestDrawingByPageRef.current.get(target) ?? cachedDesc?.drawing;
    const fileIds = (cachedDrawing?.objects ?? []).flatMap(object => object.type === 'image' ? [object.fileId] : []);
    if (images) notebookEngine.images.adoptDecodedImages(images, fileIds);
    if (activePageId && cachedDrawing && loadedDrawingPagesRef.current.has(target)) {
      const targetStorageId = pdfAnnotationStorageId(activePageId, target);
      if (notebookEngine.getDrawingOwnership().pageId !== targetStorageId) {
        hydratingScene.current = true;
        try { notebookEngine.setDrawingData(cachedDrawing, targetStorageId); }
        finally { hydratingScene.current = false; }
        syncTextObjectsIfChanged();
      }
      setLoadedAnnotationId(targetStorageId);
    }
    retainNearbyPages(target);
    setVisiblePage(target);
    setCurrentPage(target);
  }, [numPages, notebookEngine, retainNearbyPages, syncTextObjectsIfChanged]);

  const topClearance = workspaceViewMode === 'present' ? 24 : (isToolbarCollapsed ? 72 : 84);
  const navigateToPage = useCallback((sourcePage: number) => {
    const target = Math.max(1, Math.min(numPages || 1, sourcePage));
    commandedPageRef.current = target;
    activatePage(target);
    requestAnimationFrame(() => {
      const scroller = documentScrollRef.current, element = pageElementRefs.current.get(target);
      if (scroller && element) {
        if (isHorizontalScroll) {
          scroller.scrollTo({ left: Math.max(0, offsetLeftInScroller(scroller, element) - 28), behavior: 'auto' });
        } else {
          scroller.scrollTo({ top: Math.max(0, offsetTopInScroller(scroller, element) - topClearance), behavior: 'auto' });
        }
      }
      requestAnimationFrame(() => { commandedPageRef.current = null; });
    });
  }, [numPages, activatePage, isHorizontalScroll, topClearance]);


  useEffect(() => {
    if (!documentSessionId || numPages < 1) return;
    const key = page?.id ? `panvas.pdfTargetPage.${page.id}` : null;
    const rawRequested = key ? sessionStorage.getItem(key) : null;
    if (key) sessionStorage.removeItem(key);
    const requested = rawRequested !== null ? Number(rawRequested) : NaN;
    const hasSessionJump = Number.isInteger(requested) && requested >= 1;

    if (positionedDocumentRef.current === documentSessionId) {
      if (hasSessionJump) {
        const target = Math.max(1, Math.min(numPages, Math.floor(requested)));
        navigateToPage(target);
      }
      return;
    }

    if (pendingResumeRef.current?.sessionId === documentSessionId && !hasSessionJump) return;

    const stored = !hasSessionJump
      ? getPdfReadingPosition({ pageId: page?.id, pdfDataId: page?.pdfDataId, maxPages: numPages })
      : null;
    const legacy = !hasSessionJump && !stored && page?.id ? getPdfPosition(page.id) : null;

    let targetPage = 1;
    let targetScrollTop = 0;
    let targetZoom: number | null = null;

    if (hasSessionJump) {
      targetPage = Math.max(1, Math.min(numPages, Math.floor(requested)));
    } else if (stored) {
      targetPage = stored.page;
      targetScrollTop = stored.scrollTop;
      targetZoom = stored.zoom;
    } else if (legacy && typeof legacy.pdfPage === 'number' && Number.isFinite(legacy.pdfPage)) {
      targetPage = Math.max(1, Math.min(numPages, Math.floor(legacy.pdfPage)));
      targetScrollTop = typeof legacy.scrollY === 'number' && Number.isFinite(legacy.scrollY) ? Math.max(0, legacy.scrollY) : 0;
    }

    pendingResumeRef.current = {
      sessionId: documentSessionId,
      page: targetPage,
      scrollTop: targetScrollTop,
      zoom: targetZoom,
      fromSessionJump: hasSessionJump,
    };

    if (targetPage > 1 || hasSessionJump) {
      commandedPageRef.current = targetPage;
      setCurrentPage(targetPage);
      setVisiblePage(targetPage);
      residentCenterRef.current = targetPage;
      setResidentCenter(targetPage);
    }
  }, [documentSessionId, navigateToPage, numPages, page?.id, page?.pdfDataId]);

  useEffect(() => {
    if (geometryReady && commandedPageRef.current && positionedDocumentRef.current === documentSessionId) {
      navigateToPage(commandedPageRef.current);
    }
  }, [documentSessionId, geometryReady, navigateToPage]);

  useEffect(() => {
    const syncDrawing = () => {
      if (hydratingScene.current) return;
      // Avoid per-stroke React re-renders and double getDrawingData() clones:
      // only update textObjects when a text box actually changed; static page
      // descriptors are snapshotted when leaving the page or during idle save.
      syncTextObjectsIfChanged();
    };
    const uV = notebookEngine.viewport.subscribe(setViewport), uD = notebookEngine.input.onDrawingChange(syncDrawing), uH = notebookEngine.history.subscribe(syncDrawing);
    return () => { uV(); uD(); uH(); };
  }, [notebookEngine, syncTextObjectsIfChanged]);

  // Keep Pen <-> Select / annotation tools strictly synchronized with PDF view
  // mode and native text selection so switching tools never desyncs canvas input.
  useLayoutEffect(() => {
    const isAnnotationMode = toolState.mode === 'draw'
      || toolState.mode === 'erase'
      || toolState.mode === 'shape'
      || toolState.mode === 'text'
      || toolState.mode === 'tape';
    if (isAnnotationMode) {
      if (activeSelectionMenuRef.current) {
        customColorPendingRef.current = false;
        setIsHighlightTrayOpen(false);
        setTextSelectionMenu(null);
      }
      if (typeof window !== 'undefined') {
        const sel = window.getSelection?.();
        if (sel && !sel.isCollapsed) {
          const anchorEl = sel.anchorNode instanceof Element ? sel.anchorNode : sel.anchorNode?.parentElement;
          if (anchorEl?.closest('.panvas-pdf-text-layer')) {
            sel.removeAllRanges();
          }
        }
      }
      if (workspaceViewMode !== 'edit') {
        setWorkspaceViewMode('edit');
      }
    }
  }, [toolState.mode, workspaceViewMode, setWorkspaceViewMode]);

  // Container, Scroller, and Sidebar ResizeObservers
  useEffect(() => {
    const container = containerRef.current, scroller = documentScrollRef.current, sidebar = sidebarRef.current;
    if (!isSidebarOpen || useOverlaySidebar || workspaceViewMode === 'present') setSidebarWidth(p => (p === 0 ? p : 0));
    let rafId: number | null = null, pendC: { width: number; height: number } | null = null, pendV: { width: number; height: number } | null = null, pendS: number | null = null;
    const approx = (a: number, b: number) => Math.abs(a - b) < 0.5;
    const flush = () => {
      rafId = null;
      if (pendC) { const n = pendC; pendC = null; setContainerSize(p => (approx(p.width, n.width) && approx(p.height, n.height) ? p : n)); }
      if (pendV) { const n = pendV; pendV = null; setScrollViewportSize(p => (approx(p.width, n.width) && approx(p.height, n.height) ? p : n)); }
      if (pendS !== null) { const nw = liveRef.current.isSidebarOpen && !useOverlaySidebar && workspaceViewMode !== 'present' ? pendS : 0; pendS = null; setSidebarWidth(p => (approx(p, nw) ? p : nw)); }
    };
    const obs = new ResizeObserver(entries => {
      if (isResizingSidebarRef.current) return;
      for (const e of entries) {
        if (e.target === container) pendC = { width: e.contentRect.width, height: e.contentRect.height };
        else if (e.target === scroller) pendV = { width: e.contentRect.width, height: e.contentRect.height };
        else if (e.target === sidebar) pendS = e.contentRect.width;
      }
      if (rafId === null) rafId = requestAnimationFrame(flush);
    });
    if (container) obs.observe(container);
    if (scroller) obs.observe(scroller);
    if (sidebar) obs.observe(sidebar);
    return () => { if (rafId !== null) cancelAnimationFrame(rafId); obs.disconnect(); };
  }, [isLoading, error, isSidebarOpen, useOverlaySidebar, workspaceViewMode]);

  const handleToggleBookmark = useCallback(async () => {
    if (!documentSessionId || !currentPage) return;
    await togglePdfPageBookmark(notebookEngine, documentSessionId, currentPage, workspace?.id);
  }, [documentSessionId, currentPage, notebookEngine, workspace?.id]);

  useLayoutEffect(() => {
    const scroller = documentScrollRef.current;
    const first = pageElementRefs.current.get(pdfPageState.pageOrder[0]);
    if (!scroller || !first || !geometryReady || !containerSize.width || !fittedDocumentRef.current || positionedDocumentRef.current === documentSessionId) return;
    if (pdfFitsHorizontallyRef.current) scroller.scrollLeft = 0;
    else centerElementHorizontally(scroller, first);

    const pending = pendingResumeRef.current?.sessionId === documentSessionId ? pendingResumeRef.current : null;
    const targetPage = Math.max(1, Math.min(numPages || 1, commandedPageRef.current ?? pending?.page ?? 1));
    const targetEl = pageElementRefs.current.get(targetPage) ?? first;
    const pageTop = Math.max(0, offsetTopInScroller(scroller, targetEl) - topClearance);
    const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight);

    let nextScrollTop = 0;
    if (pending && !pending.fromSessionJump && pending.scrollTop > 0 && maxScroll > 0) {
      const elHeight = targetEl.getBoundingClientRect().height;
      const withinTargetWindow = targetPage === 1
        || (pending.scrollTop >= Math.max(0, pageTop - 240) && pending.scrollTop <= pageTop + Math.max(elHeight, 400) + 240);
      nextScrollTop = withinTargetWindow ? Math.min(pending.scrollTop, maxScroll) : Math.min(pageTop, maxScroll);
    } else if (targetPage > 1) {
      nextScrollTop = Math.min(pageTop, maxScroll);
    }

    scroller.scrollTop = nextScrollTop;
    positionedDocumentRef.current = documentSessionId;
    commandedPageRef.current = targetPage;
    if (targetPage > 1) {
      retainNearbyPages(targetPage);
      setVisiblePage(targetPage);
      setCurrentPage(targetPage);
    }
    if (pending && !pending.fromSessionJump && targetPage > 1) {
      setResumedBannerPage(targetPage);
    }
    requestAnimationFrame(() => {
      const s = documentScrollRef.current;
      const el = pageElementRefs.current.get(targetPage) ?? pageElementRefs.current.get(pdfPageState.pageOrder[0]);
      if (s && el) {
        const refreshedMax = Math.max(0, s.scrollHeight - s.clientHeight);
        if (pending && !pending.fromSessionJump && pending.scrollTop > 0 && refreshedMax > 0) {
          const refreshedPageTop = Math.max(0, offsetTopInScroller(s, el) - topClearance);
          const elHeight = el.getBoundingClientRect().height;
          const ok = targetPage === 1 || (pending.scrollTop >= Math.max(0, refreshedPageTop - 240) && pending.scrollTop <= refreshedPageTop + Math.max(elHeight, 400) + 240);
          s.scrollTop = ok ? Math.min(pending.scrollTop, refreshedMax) : Math.min(refreshedPageTop, refreshedMax);
        } else if (targetPage > 1) {
          s.scrollTop = Math.min(Math.max(0, offsetTopInScroller(s, el) - topClearance), refreshedMax);
        }
      }
      requestAnimationFrame(() => { commandedPageRef.current = null; });
    });
  }, [containerSize, documentSessionId, geometryReady, numPages, pdfPageState.pageOrder, retainNearbyPages, topClearance, viewport.scale]);

  const getVisibleReadingBox = useCallback(() => {
    const scroller = documentScrollRef.current;
    const inspectorReserve = !useToolDock && isPropertiesPanelOpen && workspaceViewMode !== 'present' ? (inspectorWidth || 288) : 0;
    if (scroller) {
      const st = getComputedStyle(scroller);
      const padH = parseFloat(st.paddingLeft || '0') + parseFloat(st.paddingRight || '0');
      const padV = parseFloat(st.paddingTop || '0') + parseFloat(st.paddingBottom || '0');
      const baseWidth = scroller.clientWidth > 0
        ? scroller.clientWidth
        : Math.max(100, containerSize.width - (!useOverlaySidebar && isSidebarOpen && workspaceViewMode !== 'present' ? (sidebarWidth || pdfSidebarWidth) : 0));
      const baseHeight = scroller.clientHeight > 0 ? scroller.clientHeight : containerSize.height;
      return {
        width: Math.max(100, baseWidth - padH - inspectorReserve),
        height: Math.max(100, baseHeight - padV),
      };
    }
    const baseWidth = Math.max(100, containerSize.width - (!useOverlaySidebar && isSidebarOpen && workspaceViewMode !== 'present' ? (sidebarWidth || pdfSidebarWidth) : 0));
    const horizontalMargin = useToolDock ? 16 : 64;
    const verticalMargin = useToolDock ? 96 : 140;
    return {
      width: Math.max(100, baseWidth - horizontalMargin - inspectorReserve),
      height: Math.max(100, containerSize.height - verticalMargin),
    };
  }, [containerSize.height, containerSize.width, isPropertiesPanelOpen, isSidebarOpen, pdfSidebarWidth, sidebarWidth, useOverlaySidebar, useToolDock, workspaceViewMode]);

  const getFitWidthZoom = () => getVisibleReadingBox().width / paperDimensions.width;

  useEffect(() => {
    const fitKey = useToolDock ? `${documentSessionId}:${containerSize.width}` : documentSessionId;
    if (!documentSessionId || fittedDocumentRef.current === fitKey) return;
    if (!useOverlaySidebar && isSidebarOpen && sidebarWidth === 0) return; // Wait for the docked sidebar ResizeObserver to finish
    if (containerSize.width === 0 || paperDimensions.width === 0 || dimensionsSourceId !== page?.pdfDataId) return;

    // Docked sessions refit whenever the layout width changes: rotating a
    // phone must re-fit to the new width instead of keeping the portrait
    // scale that leaves the page tiny in the middle of the screen. Desktop
    // keeps one stable zoom level per document session.
    const isRotationRefit = useToolDock && fittedDocumentRef.current !== null;
    const scroller = documentScrollRef.current;
    const scrollFraction = isRotationRefit && scroller && scroller.scrollHeight > 0 ? scroller.scrollTop / scroller.scrollHeight : null;

    const pendingZoom = !isRotationRefit
      ? (pendingResumeRef.current?.sessionId === documentSessionId ? pendingResumeRef.current.zoom : null)
        ?? getPdfReadingPosition({ pageId: page?.id, pdfDataId: page?.pdfDataId })?.zoom
        ?? null
      : null;

    notebookEngine.viewport.setZoom(pendingZoom !== null && pendingZoom > 0 ? pendingZoom : getFitWidthZoom());
    notebookEngine.viewport.setPan(0, 0);
    fittedDocumentRef.current = fitKey;

    // Return the reader to the same relative document position after the
    // refit, and re-center the visible page horizontally when wider than the viewport.
    if (isRotationRefit && scroller) {
      requestAnimationFrame(() => requestAnimationFrame(() => {
        const el = pageElementRefs.current.get(liveRef.current.visiblePage) ?? pageElementRefs.current.get(1);
        if (!pdfFitsHorizontallyRef.current && el) centerElementHorizontally(scroller, el);
        else scroller.scrollLeft = 0;
        if (scrollFraction !== null) scroller.scrollTop = scrollFraction * scroller.scrollHeight;
      }));
    }
  }, [documentSessionId, dimensionsSourceId, page?.pdfDataId, isSidebarOpen, sidebarWidth, containerSize.width, paperDimensions.width, notebookEngine, useOverlaySidebar, useToolDock]);

  // Cache document geometry on layout changes, not on each native scroll rAF
  // or ink stroke drawing update (decoupled from descriptor.drawing).
  const pageGeometrySignature = useMemo(() => {
    return pdfPageState.pageOrder.map(sp => {
      const d = pageDescriptors[sp];
      if (!d) return `${sp}:0`;
      const ns = d.noteSpace;
      return `${sp}:${d.source.width}x${d.source.height}:${ns.top},${ns.right},${ns.bottom},${ns.left}`;
    }).join('|');
  }, [pageDescriptors, pdfPageState.pageOrder]);
  const pageFrames = useRef<Array<{ page: number; top: number; bottom: number }>>([]);
  const refreshVisiblePage = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    const scroller = documentScrollRef.current;
    if (!scroller) return;
    const anchor = pendingScrollAnchorRef.current;
    if (anchor) {
      pendingScrollAnchorRef.current = null;
      const anchorEl = pageElementRefs.current.get(anchor.page);
      if (anchorEl) {
        const sr = scroller.getBoundingClientRect();
        const er = anchorEl.getBoundingClientRect();
        const deltaTop = (er.top - sr.top) - anchor.top;
        const deltaLeft = (er.left - sr.left) - anchor.left;
        if (Math.abs(deltaTop) >= 0.5) scroller.scrollTop += deltaTop;
        if (Math.abs(deltaLeft) >= 0.5 && (isHorizontalScroll || !pdfFitsHorizontallyRef.current)) {
          scroller.scrollLeft += deltaLeft;
        }
      }
    }
    pageFrames.current = pdfPageState.pageOrder.flatMap(sourcePage => {
      const element = pageElementRefs.current.get(sourcePage);
      if (!element) return [];
      const rect = element.getBoundingClientRect();
      if (isHorizontalScroll) {
        const left = offsetLeftInScroller(scroller, element);
        return [{ page: sourcePage, top: left, bottom: left + rect.width }];
      }
      const top = offsetTopInScroller(scroller, element);
      return [{ page: sourcePage, top, bottom: top + rect.height }];
    });
    refreshVisiblePage.current?.();
  }, [pageGeometrySignature, pdfPageState, viewport.scale, containerSize.width, containerSize.height, paneLayout, geometryReady, isPhone, useToolDock, isHorizontalScroll]);

  // Page indication is cheap. Retain editing ownership until scrolling and
  // pointer gestures settle, then load exactly the latest visible page.
  useEffect(() => {
    const scroller = documentScrollRef.current;
    if (!scroller) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const promote = () => {
      timer = null;
      if (notebookEngine.input.navigationGestures.active || annotationGestureActive.current || isZooming()) { timer = setTimeout(promote, 180); return; }
      const { visiblePage: vp, currentPage: cp } = liveRef.current;
      if (vp !== cp) activatePage(vp);
      flushReadingPosition();
    };
    const resolveVis = () => {
      scrollFrameRef.current = null;
      if (commandedPageRef.current) return;
      const start = isHorizontalScroll ? scroller.scrollLeft : scroller.scrollTop;
      const span = isHorizontalScroll ? scroller.clientWidth : scroller.clientHeight;
      const resolved = resolveActivePdfPage(pageFrames.current, start, start + span, liveRef.current.visiblePage);
      if (resolved) retainNearbyPages(resolved);
      if (resolved && resolved !== liveRef.current.visiblePage) { liveRef.current.visiblePage = resolved; setVisiblePage(resolved); }
    };
    const onScroll = () => {
      markNavigationActivity();
      const nextOffset = isHorizontalScroll ? scroller.scrollLeft : scroller.scrollTop;
      if (Math.abs(nextOffset - prevScrollTopRef.current) > 2) {
        scrollDirectionRef.current = nextOffset >= prevScrollTopRef.current ? 1 : -1;
        prevScrollTopRef.current = nextOffset;
      }
      if (timer !== null) clearTimeout(timer);
      if (isZooming()) { timer = setTimeout(onScroll, 180); return; }
      if (scrollFrameRef.current === null) scrollFrameRef.current = requestAnimationFrame(resolveVis);
      timer = setTimeout(promote, 180);
      scheduleReadingPositionSave();
    };
    const onWheel = (e: WheelEvent) => {
      markNavigationActivity();
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        setZoomStable(getZoomScale() * Math.exp(-e.deltaY * 0.0015), { x: e.clientX, y: e.clientY });
        return;
      }
      const target = e.target as HTMLElement | null;
      if (target?.closest('pre, .panvas-table-scroll, .tableWrapper, [data-panvas-horizontal-scroll]')) return;
      if (isHorizontalScroll) {
        // In horizontal reading mode, map standard vertical mouse wheel directly to horizontal page glide.
        if (e.deltaY !== 0 && Math.abs(e.deltaX) < Math.abs(e.deltaY)) {
          e.preventDefault();
          const deltaScale = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? scroller.clientWidth : 1;
          scroller.scrollLeft += e.deltaY * deltaScale;
        }
        return;
      }
      if (e.deltaX !== 0) {
        const fitsHorizontally = pdfFitsHorizontallyRef.current
          || doesContentFitHorizontally(scroller.scrollWidth, scroller.clientWidth, 2);
        const locked = lockScrollDelta(e.deltaX, e.deltaY, fitsHorizontally);
        if (locked.dx === 0) {
          e.preventDefault();
          const deltaScale = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? scroller.clientHeight : 1;
          scroller.scrollTop += locked.dy * deltaScale;
        }
      }
    };
    scroller.addEventListener('scroll', onScroll, { passive: true });
    scroller.addEventListener('wheel', onWheel, { passive: false });
    const removeWheelFallback = installWorkspaceWheelFallback(() => documentScrollRef.current, {
      isHorizontal: () => isHorizontalScroll,
      onForwardedScroll: () => markNavigationActivity(),
    });
    refreshVisiblePage.current = onScroll;
    const unIdle = notebookEngine.input.navigationGestures.onIdle(onScroll);
    onScroll();
    return () => {
      scroller.removeEventListener('scroll', onScroll); scroller.removeEventListener('wheel', onWheel);
      removeWheelFallback();
      refreshVisiblePage.current = null; unIdle();
      if (timer !== null) clearTimeout(timer);
      if (scrollFrameRef.current !== null) cancelAnimationFrame(scrollFrameRef.current);
      scrollFrameRef.current = null;
    };
  }, [notebookEngine, activatePage, retainNearbyPages, pdfPageState.pageOrder, getZoomScale, setZoomStable, isZooming, geometryReady, isHorizontalScroll]);

  // Direction-aware idle lookahead pre-render into bounded PdfRenderCache.
  // Yields whenever active drawing, navigation gestures, or pinch-zoom is in flight.
  useEffect(() => {
    if (!pdfDocument || !geometryReady || isLoading || numPages <= 0) return;
    const order = pdfPageState.pageOrder;
    const visIdx = order.indexOf(visiblePage);
    if (visIdx < 0) return;

    const lowRam = isLowRamDevice();
    const isCompactOrTouch = useToolDock || hasTouchInput || lowRam;
    const cache = getPdfRenderCache(pdfDocCacheKey, lowRam);
    const activeDesc = pageDescriptors[visiblePage] ?? pageDescriptors[currentPage] ?? FALLBACK_DESC;
    const clampedTargetScale = resolvePdfBackingScale(
      activeDesc.source.width,
      activeDesc.source.height,
      rasterScale,
      isCompactOrTouch,
      lowRam,
    );
    cache.evictStaleScale(clampedTargetScale, 0.12);
    const effectiveRadius = rasterScale >= 1.1 ? Math.min(pdfResidentRadius, 1) : pdfResidentRadius;
    const aheadCount = lowRam || useToolDock ? 1 : 1;
    const dir = scrollDirectionRef.current;
    const protectedPages = new Set<number>([visiblePage, currentPage]);
    const targets: number[] = [];
    // Prefetch only immediate unmounted pages outside the DOM resident window
    // so mounted pages never hold a duplicate full-res ImageBitmap in VRAM.
    const firstOutside = order[visIdx + dir * (effectiveRadius + 1)];
    if (firstOutside !== undefined) {
      targets.push(firstOutside);
      protectedPages.add(firstOutside);
    }
    for (let step = 2; step <= effectiveRadius + aheadCount; step += 1) {
      const p = order[visIdx + dir * step];
      if (p !== undefined && !targets.includes(p) && step > effectiveRadius) {
        targets.push(p);
        protectedPages.add(p);
      }
    }
    cache.setProtectedPages(protectedPages);
    if (targets.length === 0) return;

    const controller = new AbortController();
    let timerId: number | null = null;
    let idleId: number | null = null;

    const runPrefetch = async () => {
      if (controller.signal.aborted) return;
      if (
        isDrawingRecentlyActive(2000) ||
        annotationGestureActive.current ||
        notebookEngine.input.navigationGestures.active ||
        isZooming()
      ) {
        timerId = window.setTimeout(() => { void runPrefetch(); }, 180);
        return;
      }
      for (const pageNumber of targets) {
        if (controller.signal.aborted) break;
        if (
          isDrawingRecentlyActive(2000) ||
          annotationGestureActive.current ||
          notebookEngine.input.navigationGestures.active ||
          isZooming()
        ) {
          break;
        }
        try {
          await renderPdfPageToCache({
            pdfDocument,
            docKey: pdfDocCacheKey,
            pageNumber,
            scale: rasterScale,
            rotation: pdfPageState.rotations[pageNumber] ?? 0,
            isCompactOrTouch,
            lowRam,
            signal: controller.signal,
          });
        } catch (err) {
          if (!isPdfCancel(err) && !controller.signal.aborted) {
            console.warn('[PdfWorkspace] Lookahead pre-render skipped:', err);
          }
        }
      }
    };

    const schedulePrefetch = () => {
      const ric = (window as Window & {
        requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      }).requestIdleCallback;
      if (typeof ric === 'function') {
        idleId = ric(() => { void runPrefetch(); }, { timeout: 220 });
      } else {
        timerId = window.setTimeout(() => { void runPrefetch(); }, 45);
      }
    };

    schedulePrefetch();
    return () => {
      controller.abort();
      if (timerId !== null) window.clearTimeout(timerId);
      const cic = (window as Window & { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback;
      if (idleId !== null && typeof cic === 'function') cic(idleId);
    };
  }, [
    geometryReady,
    hasTouchInput,
    isLoading,
    isZooming,
    notebookEngine,
    numPages,
    pdfDocCacheKey,
    pdfDocument,
    pdfPageState.pageOrder,
    pdfPageState.rotations,
    rasterScale,
    useToolDock,
    visiblePage,
    currentPage,
    pdfResidentRadius,
  ]);



  const importImageToPdfPage = useCallback(async (file: File | Blob) => {
    if (!workspace || !notebook || !page || !notebookEngine.drawing.canEditActiveLayer()) return;
    const targetAnnotationId = pdfAnnotationStorageId(page.id, currentPage);
    if (notebookEngine.getDrawingOwnership().pageId !== targetAnnotationId) return;
    const assignedZIndex = notebookEngine.allocateNextZIndex();
    try {
      const mimeType = file.type || 'image/png';
      const fileName = 'name' in file && file.name ? file.name : `pdf_image_${Date.now()}.png`;
      const buffer = await file.arrayBuffer();
      const stored = await canvasRepository.storeImage(
        useAuthStore.getState().user?.id || null,
        targetAnnotationId,
        fileName,
        mimeType,
        buffer,
        workspace.id,
      );
      const imageId = stored.id;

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
        const url = URL.createObjectURL(file);
        const img = new Image();
        try {
          await new Promise<void>((resolve, reject) => {
            img.onload = () => resolve();
            img.onerror = () => reject(new Error('Failed to decode pasted image'));
            img.src = url;
          });
          natW = img.naturalWidth || img.width;
          natH = img.naturalHeight || img.height;
        } finally {
          img.src = '';
          URL.revokeObjectURL(url);
        }
      }
      if (!natW || !natH) return;

      await notebookEngine.images.cacheImageFromBlob(imageId, file, natW, natH);
      if (notebookEngine.getDrawingOwnership().pageId !== targetAnnotationId || !notebookEngine.drawing.canEditActiveLayer()) return;

      const maxDim = Math.max(120, Math.min(420, Math.min(currentSource.width, currentSource.height) * 0.6));
      const r = Math.min(1, maxDim / Math.max(natW, natH, 1));
      const width = Math.round(natW * r);
      const height = Math.round(natH * r);
      const x = Math.max(10, Math.round((currentSource.width - width) / 2));
      const y = Math.max(10, Math.round((currentSource.height - height) / 2));

      const snapshot = {
        type: 'image' as const,
        id: imageId,
        x,
        y,
        width,
        height,
        fileId: imageId,
        rotation: 0,
        zIndex: assignedZIndex,
        createdAt: Date.now(),
      };
      notebookEngine.images.addImage({ ...snapshot });
      notebookEngine.drawing.invalidateRenderedSurface();
      notebookEngine.drawing.redraw();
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
          notebookEngine.input.notifyChange();
        },
        undo: () => {
          notebookEngine.images.removeImage(imageId);
          notebookEngine.drawing.invalidateRenderedSurface();
          notebookEngine.drawing.redraw();
          notebookEngine.input.notifyChange();
        },
      });
      const updated = notebookEngine.getDrawingData();
      if (loadedDrawingPagesRef.current.has(currentPage)) {
        latestDrawingByPageRef.current.set(currentPage, updated);
      }
      setPageDescriptors(prev => {
        const existing = prev[currentPage];
        if (!existing) return prev;
        return { ...prev, [currentPage]: { ...existing, drawing: updated } };
      });
      void savePdfPageDrawing(workspace.id, notebook.id, page.id, currentPage, updated).catch(() => {});
    } catch (err) {
      console.error('[PdfWorkspace] Failed to paste image:', err);
      useUIStore.getState().showToast('Could not paste image onto PDF page', 'error');
    }
  }, [currentPage, currentSource.height, currentSource.width, notebook, notebookEngine, page, workspace]);

  const importTextToPdfPage = useCallback((rawText: string) => {
    if (!workspace || !notebook || !page || !notebookEngine.drawing.canEditActiveLayer()) return false;
    const normalized = rawText.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    if (!normalized) return false;
    const targetAnnotationId = pdfAnnotationStorageId(page.id, currentPage);
    if (notebookEngine.getDrawingOwnership().pageId !== targetAnnotationId) return false;

    const lines = normalized.split('\n');
    const paragraphs = lines.map(line => ({
      type: 'paragraph',
      content: line ? [{ type: 'text', text: line }] : [],
    }));
    const width = Math.max(180, Math.min(420, Math.round(currentSource.width * 0.55)));
    const estimatedHeight = Math.max(44, Math.min(360, lines.length * 22 + 24));
    const x = Math.max(16, Math.round((currentSource.width - width) / 2));
    const y = Math.max(16, Math.round((currentSource.height - estimatedHeight) / 2));
    const textId = generateId('txt');
    const activeLayerId = notebookEngine.layers.getActiveLayerId();
    const zIndex = notebookEngine.allocateNextZIndex();
    const created: TextObject = {
      id: textId,
      type: 'text',
      x,
      y,
      width,
      height: estimatedHeight,
      layerId: activeLayerId,
      zIndex,
      lineHeight: 1.3,
      paragraphSpacing: 0.25,
      content: { type: 'doc', content: paragraphs },
      createdAt: Date.now(),
    };

    const applyAdd = () => {
      if (!notebookEngine.texts.getTexts().some(t => t.id === textId)) {
        notebookEngine.texts.addText(structuredClone(created));
      }
      notebookEngine.drawing.redraw();
      syncTextObjectsIfChanged();
      notebookEngine.input.notifyChange();
    };
    const applyRemove = () => {
      notebookEngine.texts.removeText(textId);
      notebookEngine.selection.clearSelection();
      notebookEngine.drawing.redraw();
      syncTextObjectsIfChanged();
      notebookEngine.input.notifyChange();
    };

    applyAdd();
    notebookEngine.tools.setMode('text');
    notebookEngine.selection.clearSelection();
    notebookEngine.selection.select(textId, 'text', false);
    notebookEngine.history.pushExecuted({
      description: 'Paste text onto PDF',
      execute: applyAdd,
      undo: applyRemove,
    });
    const updated = notebookEngine.getDrawingData();
    patchDescriptor(currentPage, { drawing: updated });
    void savePdfPageDrawing(workspace.id, notebook.id, page.id, currentPage, updated).catch(() => {});
    return true;
  }, [currentPage, currentSource.height, currentSource.width, notebook, notebookEngine, page, syncTextObjectsIfChanged, workspace]);

  const persistActivePdfDrawingNow = useCallback(() => {
    syncTextObjectsIfChanged();
    setLayerRevision(v => v + 1);
    notebookEngine.input.notifyChange();
    if (!workspace || !notebook || !page) return;
    const expectedId = pdfAnnotationStorageId(page.id, currentPage);
    if (notebookEngine.getDrawingOwnership().pageId !== expectedId) return;
    const updated = notebookEngine.getDrawingData();
    latestDrawingByPageRef.current.set(currentPage, updated);
    patchDescriptor(currentPage, { drawing: updated });
    void savePdfPageDrawing(workspace.id, notebook.id, page.id, currentPage, updated).catch(() => {});
  }, [currentPage, notebook, notebookEngine, page, syncTextObjectsIfChanged, workspace]);

  const {
    isHandwritingDialogOpen,
    handwritingStrokes,
    conversionBarState,
    openHandwritingConversion,
    openEditMathObject,
    cancelConversionBar,
    convertHandwritingToText,
    convertHandwritingToMath,
    applyConversionBar,
    confirmHandwritingConversion,
    closeHandwritingDialog,
    tidyHandwriting,
  } = useHandwritingConversion({
    engine: notebookEngine,
    onAfterMutate: persistActivePdfDrawingNow,
  });

  const copyPdfSnapshotForMode = useCallback(async (mode: 'page' | 'selection'): Promise<boolean> => {
    const pageEl = pageElementRefs.current.get(currentPage) ?? null;
    const desc = pageDescriptors[currentPage] ?? FALLBACK_DESC;
    const pageRot = pdfPageState.rotations[currentPage] ?? 0;
    const activeGeom = pdfSurroundingGeometry(desc.source, pageRot, noteSpace);
    const pdfPage = mode === 'page' && pdfDocument
      ? await pdfDocument.getPage(currentPage).catch(() => null)
      : null;
    const ok = await copyNotebookVisualAsPng({
      pageElement: pageEl,
      engine: notebookEngine,
      properties: notebookEngine.getProperties(),
      mode,
      pdf: {
        pdfPage,
        geometry: activeGeom,
        rotation: pageRot,
        includePdfRaster: mode === 'page',
      },
    });
    if (ok) {
      useUIStore.getState().showToast(mode === 'page' ? 'Copied page as PNG image' : 'Copied selection as PNG image', 'info');
    } else {
      useUIStore.getState().showToast('Could not copy image to clipboard. Check clipboard permissions and try again.', 'error');
    }
    return ok;
  }, [currentPage, noteSpace, notebookEngine, pageDescriptors, pdfDocument, pdfPageState.rotations]);

  useEffect(() => {
    notebookEngine.selection.setPngCopyHandler(mode => copyPdfSnapshotForMode(mode));
    notebookEngine.selection.setClipboardContextProvider(() => {
      const targetPageId = page ? pdfAnnotationStorageId(page.id, currentPage) : null;
      const desc = liveRef.current.descriptors[currentPage] ?? FALLBACK_DESC;
      const ns = activeSceneReady ? noteSpace : desc.noteSpace;
      return {
        sourceKind: 'pdf',
        sourcePageId: targetPageId,
        sheetBounds: {
          left: -ns.left,
          top: -ns.top,
          width: desc.source.width + ns.left + ns.right,
          height: desc.source.height + ns.top + ns.bottom,
        },
        userId: useAuthStore.getState().user?.id ?? null,
        workspaceId: workspace?.id,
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
  }, [activeSceneReady, copyPdfSnapshotForMode, currentPage, noteSpace, notebookEngine, page, workspace?.id]);

  // Listen for /sticky slash command and sticky-note style mutations (matching NotebookRenderer)
  useEffect(() => {
    const onCreateSticky = (event: Event) => {
      if (workspaceViewMode !== 'edit') return;
      const detail = (event as CustomEvent<{ color?: string; shape?: any; paper?: any; opacity?: number }>).detail ?? {};
      const pt = notebookEngine.drawing.getInsertionPoint(STICKY_NOTE_WIDTH, STICKY_NOTE_MIN_HEIGHT);
      const sticky = createStickyNote({
        id: `sticky-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        x: pt.x,
        y: pt.y,
        color: detail.color,
        shape: detail.shape,
        opacity: detail.opacity,
      });
      if (detail.paper === 'lined' || detail.paper === 'grid' || detail.paper === 'plain') {
        sticky.metadata = { ...(sticky.metadata ?? {}), paper: detail.paper };
      }
      sticky.layerId = notebookEngine.layers.getActiveLayerId();
      notebookEngine.history.push({
        description: 'Add sticky note',
        execute: () => {
          notebookEngine.texts.addText(sticky);
          notebookEngine.selection.select(sticky.id, 'text', false);
          syncTextObjectsIfChanged();
          notebookEngine.drawing.redraw();
        },
        undo: () => {
          notebookEngine.texts.removeText(sticky.id);
          notebookEngine.selection.clearSelection();
          syncTextObjectsIfChanged();
          notebookEngine.drawing.redraw();
        },
      });
      persistActivePdfDrawingNow();
    };
    const onStickyChanged = () => {
      syncTextObjectsIfChanged();
      notebookEngine.input.notifyChange();
    };
    window.addEventListener('panvas:create-sticky-note', onCreateSticky);
    window.addEventListener('panvas:sticky-note-changed', onStickyChanged);
    return () => {
      window.removeEventListener('panvas:create-sticky-note', onCreateSticky);
      window.removeEventListener('panvas:sticky-note-changed', onStickyChanged);
    };
  }, [notebookEngine, persistActivePdfDrawingNow, syncTextObjectsIfChanged, workspaceViewMode]);

  // Track recent stylus contact for press-and-hold contextmenu suppression
  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      if (e.pointerType === 'pen') lastPenTouchAtRef.current = Date.now();
    };
    window.addEventListener('pointerdown', onPointerDown, { capture: true, passive: true });
    return () => window.removeEventListener('pointerdown', onPointerDown, true);
  }, []);

  // Dismiss canvas context menu on page or document switch
  useEffect(() => {
    setContextMenu(prev => (prev.isOpen ? { ...prev, isOpen: false } : prev));
  }, [currentPage, page?.id]);

  const tryPasteSharedInternalPdf = useCallback(async (): Promise<boolean> => {
    const ok = await notebookEngine.selection.pasteSharedClipboard(() => {
      syncTextObjectsIfChanged();
      setLayerRevision(v => v + 1);
      notebookEngine.input.notifyChange();
    });
    if (!ok) return false;
    persistActivePdfDrawingNow();
    return true;
  }, [notebookEngine, persistActivePdfDrawingNow, syncTextObjectsIfChanged]);

  const handlePdfPaste = useCallback(async (nativeEvent?: ClipboardEvent) => {
    if (nativeEvent) {
      if (handledPasteEventsRef.current.has(nativeEvent)) return true;
      handledPasteEventsRef.current.add(nativeEvent);
    }

    // 1. Deterministic shared clipboard vs OS clipboard priority
    if (hasSharedElementClipboard()) {
      const liveFp = nativeEvent?.clipboardData
        ? await captureClipboardEventFingerprint(nativeEvent.clipboardData)
        : await captureOsClipboardFingerprint().catch(() => emptyOsFingerprint(true));
      if (shouldPreferInternalClipboard(liveFp)) {
        nativeEvent?.preventDefault();
        if (await tryPasteSharedInternalPdf()) return true;
      }
    }

    // 2. Native paste event DataTransfer (external image / text)
    if (nativeEvent?.clipboardData) {
      const items = Array.from(nativeEvent.clipboardData.items ?? []);
      const imgItem = items.find(item => item.type.startsWith('image/'));
      const file = imgItem?.getAsFile() ?? Array.from(nativeEvent.clipboardData.files ?? []).find(f => f.type.startsWith('image/')) ?? null;
      if (file) {
        nativeEvent.preventDefault();
        if (hasSharedElementClipboard() && await matchesLastCopiedPng(file)) {
          if (await tryPasteSharedInternalPdf()) return true;
        }
        await importImageToPdfPage(file);
        return true;
      }
      const plainText = nativeEvent.clipboardData.getData('text/plain') ?? '';
      if (plainText.trim()) {
        nativeEvent.preventDefault();
        return importTextToPdfPage(plainText);
      }
      return tryPasteSharedInternalPdf();
    }

    // 3. Programmatic clipboard read (Ctrl+V keydown or context menu Paste)
    try {
      const electronRead = window.panvas?.clipboard?.readImage;
      if (electronRead) {
        const img = await electronRead();
        if (img?.data?.byteLength) {
          const blob = new Blob([img.data], { type: img.mimeType || 'image/png' });
          if (hasSharedElementClipboard() && await matchesLastCopiedPng(blob)) {
            if (await tryPasteSharedInternalPdf()) return true;
          }
          await importImageToPdfPage(blob);
          return true;
        }
        const electronText = await window.panvas?.clipboard?.readText?.();
        if (electronText && electronText.trim()) {
          return importTextToPdfPage(electronText);
        }
      } else if (typeof navigator !== 'undefined') {
        if (typeof navigator.clipboard?.read === 'function') {
          const items = await navigator.clipboard.read();
          for (const item of items) {
            const imgType = item.types.find(t => t.startsWith('image/'));
            if (imgType) {
              const blob = await item.getType(imgType);
              if (hasSharedElementClipboard() && await matchesLastCopiedPng(blob)) {
                if (await tryPasteSharedInternalPdf()) return true;
              }
              await importImageToPdfPage(blob);
              return true;
            }
          }
        }
        if (typeof navigator.clipboard?.readText === 'function') {
          const text = await navigator.clipboard.readText();
          if (text && text.trim()) return importTextToPdfPage(text);
        }
      }
    } catch {
      // Fall back to shared internal clipboard below
    }
    return tryPasteSharedInternalPdf();
  }, [importImageToPdfPage, importTextToPdfPage, tryPasteSharedInternalPdf]);

  useEffect(() => {
    if (workspaceViewMode !== 'edit') return undefined;
    const onPaste = (e: ClipboardEvent) => {
      if (isEventOrSelectionInsideAi(e.target)) return;
      const target = e.target as HTMLElement | null;
      if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target?.isContentEditable) return;
      void handlePdfPaste(e);
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [handlePdfPaste, workspaceViewMode]);

  const executePdfCommand = useCallback(async (command: 'undo' | 'redo' | 'cut' | 'copy' | 'copyPageAsImage' | 'copySelectionAsImage' | 'paste' | 'duplicate' | 'delete' | 'selectAll' | 'bringToFront' | 'bringForward' | 'sendBackward' | 'sendToBack' | 'convertHandwriting' | 'convertHandwritingMath' | 'tidyHandwriting') => {
    const s = notebookEngine.selection;
    const h = notebookEngine.history;
    switch (command) {
      case 'undo':
        if (h.canUndo()) {
          h.undo();
          persistActivePdfDrawingNow();
          notebookEngine.drawing.invalidateRenderedSurface();
          notebookEngine.drawing.redraw();
        }
        break;
      case 'redo':
        if (h.canRedo()) {
          h.redo();
          persistActivePdfDrawingNow();
          notebookEngine.drawing.invalidateRenderedSurface();
          notebookEngine.drawing.redraw();
        }
        break;
      case 'cut':
        await s.cutSelection();
        persistActivePdfDrawingNow();
        notebookEngine.drawing.invalidateRenderedSurface();
        notebookEngine.drawing.redraw();
        break;
      case 'copy':
        if (s.getSelectedElements().length > 0) {
          selectAllPendingRef.current = false;
          await s.copySelection();
        } else if (selectAllPendingRef.current) {
          selectAllPendingRef.current = false;
          await copyPdfSnapshotForMode('page');
        }
        break;
      case 'copyPageAsImage':
        await copyPdfSnapshotForMode('page');
        break;
      case 'copySelectionAsImage':
        if (s.getSelectedElements().length > 0) {
          await copyPdfSnapshotForMode('selection');
        }
        break;
      case 'paste':
        await handlePdfPaste();
        break;
      case 'duplicate':
        await s.duplicateSelection();
        persistActivePdfDrawingNow();
        notebookEngine.drawing.invalidateRenderedSurface();
        notebookEngine.drawing.redraw();
        break;
      case 'bringToFront':
      case 'bringForward':
      case 'sendBackward':
      case 'sendToBack': {
        const zFn = command === 'bringToFront'
          ? notebookEngine.bringSelectionToFront
          : command === 'bringForward'
            ? notebookEngine.bringSelectionForward
            : command === 'sendBackward'
              ? notebookEngine.sendSelectionBackward
              : notebookEngine.sendSelectionBackward;
        const ok = command === 'sendToBack' ? notebookEngine.sendSelectionToBack() : zFn.call(notebookEngine);
        if (ok) {
          persistActivePdfDrawingNow();
          notebookEngine.drawing.invalidateRenderedSurface();
          notebookEngine.drawing.redraw();
        }
        break;
      }
      case 'delete':
        s.deleteSelection();
        persistActivePdfDrawingNow();
        notebookEngine.drawing.invalidateRenderedSurface();
        notebookEngine.drawing.redraw();
        break;
      case 'selectAll':
        s.selectAll();
        selectAllPendingRef.current = true;
        break;
      case 'convertHandwriting':
        void openHandwritingConversion('text');
        break;
      case 'convertHandwritingMath':
        void openHandwritingConversion('math');
        break;
      case 'tidyHandwriting':
        tidyHandwriting();
        break;
    }
  }, [copyPdfSnapshotForMode, handlePdfPaste, notebookEngine, openHandwritingConversion, persistActivePdfDrawingNow, syncTextObjectsIfChanged, tidyHandwriting]);

  // Global Keyboard Shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isEventOrSelectionInsideAi(e.target)) return;
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || (e.target as HTMLElement).isContentEditable) return;
      if (e.key === 'F11') {
        e.preventDefault();
        if (isFullscreenActive) exitFullscreenSession(setLocation);
        else enterPrimaryWorkspaceFullscreen(location);
        return;
      }
      if (e.key === 'Escape') {
        if (contextMenu.isOpen) { e.preventDefault(); setContextMenu(prev => ({ ...prev, isOpen: false })); return; }
        if (useToolDock && (isSidebarOpen || mobileControlsOpen)) { e.preventDefault(); isSidebarOpen ? setIsSidebarOpen(false) : setMobileControlsOpen(false); return; }
        if (isFullscreenActive) { e.preventDefault(); exitFullscreenSession(setLocation); return; }
      }
      const mod = e.ctrlKey || e.metaKey, key = e.key.toLowerCase();
      const zoomDelta = (e.key === '=' || e.key === '+' || e.code === 'Equal' || e.code === 'NumpadAdd') ? 0.25 : (e.key === '-' || e.code === 'Minus' || e.code === 'NumpadSubtract') ? -0.25 : 0;
      const v = notebookEngine.viewport, s = notebookEngine.selection, t = notebookEngine.tools;
      if (workspaceViewMode !== 'edit') {
        if (e.key === 'Escape' && workspaceViewMode === 'present') setWorkspaceViewMode('edit');
        if (!(mod && zoomDelta) && e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      }
      if (mod || e.altKey) {
        if (!mod) return;
        if (key === 'c' || key === 'x') {
          const domSel = window.getSelection?.();
          const selectedText = domSel?.toString() ?? '';
          const anchorNode = domSel?.anchorNode;
          const anchorEl = anchorNode instanceof Element ? anchorNode : anchorNode?.parentElement ?? null;
          if (selectedText.trim() && anchorEl?.closest('.panvas-pdf-text-layer')) {
            return;
          }
        }
        if (e.code === 'BracketRight') {
          if (s.getSelectedElements().length > 0) {
            e.preventDefault();
            void executePdfCommand(e.shiftKey ? 'bringToFront' : 'bringForward');
          }
          return;
        }
        if (e.code === 'BracketLeft') {
          if (s.getSelectedElements().length > 0) {
            e.preventDefault();
            void executePdfCommand(e.shiftKey ? 'sendToBack' : 'sendBackward');
          }
          return;
        }
        if (key === 'a') {
          // Preserve native PDF text select-all when in text-selection mode with no canvas selection.
          if (t.getState().mode === 'select' && pdfSelectMode === 'text' && s.getSelectedElements().length === 0) {
            return;
          }
          e.preventDefault();
          void executePdfCommand('selectAll');
          return;
        }
        const act: (() => void) | null =
          key === 'z' ? () => void executePdfCommand(e.shiftKey ? 'redo' : 'undo')
          : key === 'y' ? () => void executePdfCommand('redo')
          : key === 'c' ? () => void executePdfCommand('copy')
          : key === 'x' ? () => void executePdfCommand('cut')
          : key === 'v' ? () => void executePdfCommand('paste')
          : key === 'd' ? () => void executePdfCommand('duplicate')
          : (key === 'b' || e.code === 'KeyB') && documentSessionId && currentPage ? () => void handleToggleBookmark()
          : zoomDelta ? () => setZoomStable(v.getState().scale + zoomDelta)
          : e.key === '0' || e.code === 'Digit0' || e.code === 'Numpad0' ? () => { v.setPan(0, 0); if (paperDimensions.width > 0) v.setZoom(getFitWidthZoom()); }
          : null;
        if (act) { e.preventDefault(); act(); }
        return;
      }
      const tk = KEY_TOOLS[key];
      if (key === 'pageup' || key === 'pagedown') {
        const scroller = documentScrollRef.current;
        if (scroller) {
          e.preventDefault();
          const dir = key === 'pagedown' ? 1 : -1;
          if (isHorizontalScroll) scroller.scrollBy({ left: dir * Math.max(120, Math.round(scroller.clientWidth * 0.85)), behavior: 'auto' });
          else scroller.scrollBy({ top: dir * Math.max(120, Math.round(scroller.clientHeight * 0.85)), behavior: 'auto' });
          markNavigationActivity();
        }
      }
      else if (key === 'arrowleft') navigateToPage(pdfPageState.pageOrder[Math.max(0, currentOrderIndex - 1)] ?? currentPage);
      else if (key === 'arrowright') navigateToPage(pdfPageState.pageOrder[Math.min(pdfPageState.pageOrder.length - 1, currentOrderIndex + 1)] ?? currentPage);
      else if (tk) {
        // Bind method calls directly to `t` so `this` is preserved (fixes unbound TypeError crash).
        if (tk[0] === 0) t.setMode(tk[1]);
        else if (tk[0] === 1) t.setDrawingTool(tk[1]);
        else t.setShapeTool(tk[1]);
      }
      else if (key === 'delete' || key === 'backspace') {
        if (s.getSelectedElements().length > 0) {
          e.preventDefault();
          void executePdfCommand('delete');
        }
      }
      else if (key === 'escape') s.clearSelection();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [contextMenu.isOpen, currentOrderIndex, currentPage, documentSessionId, executePdfCommand, getFitWidthZoom, handleToggleBookmark, isFullscreenActive, isHorizontalScroll, isSidebarOpen, location, mobileControlsOpen, navigateToPage, notebookEngine, paperDimensions.width, pdfPageState.pageOrder, pdfSelectMode, setLocation, setZoomStable, useToolDock, workspaceViewMode]);

  // Load and Save PDF Page Data
  useLayoutEffect(() => {
    let cancelled = false;
    async function loadPageData() {
      if (!workspace || !notebook || !page) return;
      const pdfPageId = pdfAnnotationStorageId(page.id, currentPage);
      // Never hydrate from a FALLBACK_DESC geometry-only placeholder; wait for the real drawing load.
      const hasLoadedDrawing = loadedDrawingPagesRef.current.has(currentPage);
      let drawingData: DrawingData | null = hasLoadedDrawing
        ? latestDrawingByPageRef.current.get(currentPage) ?? liveRef.current.descriptors[currentPage]?.drawing ?? null
        : null;
      if (!hasLoadedDrawing || drawingData === null) {
        drawingData = await notebookRepository.loadDrawingData(workspace.id, notebook.id, pdfPageId);
        if (cancelled) return;
        loadedDrawingPagesRef.current.add(currentPage);
      }
      if (cancelled) return;
      const resolvedDrawing = drawingData || createEmptyDrawingData();
      latestDrawingByPageRef.current.set(currentPage, resolvedDrawing);
      const existingDesc = liveRef.current.descriptors[currentPage];
      if (existingDesc) {
        liveRef.current.descriptors = {
          ...liveRef.current.descriptors,
          [currentPage]: {
            ...existingDesc,
            noteSpace: resolvePageNoteSpace(resolvedDrawing.properties ?? existingDesc.noteSpace),
            drawing: resolvedDrawing,
          },
        };
      }
      hydratingScene.current = true;
      try { notebookEngine.setDrawingData(resolvedDrawing, pdfPageId); }
      finally { hydratingScene.current = false; }
      setTextObjects([...notebookEngine.texts.getTexts()]);
      setLoadedAnnotationId(pdfPageId);
    }
    void loadPageData();
    return () => { cancelled = true; };
  }, [workspace?.id, notebook?.id, page?.id, currentPage, notebookEngine, geometryReady]);

  // Input stays attached while the document's DOM frame zooms. Raster detail
  // catches up after navigation settles, without losing pointer capture.
  const commitRasterScale = () => { setRasterScale(c => settledPdfScale(c, notebookEngine.viewport.getState().scale)); rasterPending.current = false; };
  useEffect(() => {
    const t = setTimeout(() => { rasterPending.current = true; if (!annotationGestureActive.current) commitRasterScale(); }, 180);
    return () => clearTimeout(t);
  }, [viewport.scale]);
  useEffect(() => {
    const unsub = notebookEngine.onDrawingGestureLifecycle(active => {
      annotationGestureActive.current = active;
      setDrawingGestureActive(notebookEngine, active);
      if (!active && rasterPending.current) commitRasterScale();
    });
    return () => {
      unsub();
      setDrawingGestureActive(notebookEngine, false);
    };
  }, [notebookEngine]);

  const annotationConfiguration = useRef('');
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !activeSceneReady) return;
    notebookEngine.drawing.setScaleMultiplier(rasterScale);
    notebookEngine.mount(canvas, paperDimensions.width, paperDimensions.height);
    annotationConfiguration.current = `${paperDimensions.width}:${paperDimensions.height}:${rasterScale}`;
    return () => {
      annotationConfiguration.current = '';
      if (notebookEngine.drawing.getCanvasElement() === canvas) notebookEngine.unmount();
    };
  }, [notebookEngine, currentPage, page?.id, geometryReady, isLoading, activeSceneReady]);
  useLayoutEffect(() => {
    if (!annotationConfiguration.current) return;
    const next = `${paperDimensions.width}:${paperDimensions.height}:${rasterScale}`;
    if (next === annotationConfiguration.current) return;
    notebookEngine.drawing.setScaleMultiplier(rasterScale);
    notebookEngine.resize(paperDimensions.width, paperDimensions.height);
    annotationConfiguration.current = next;
  }, [notebookEngine, paperDimensions.width, paperDimensions.height, rasterScale]);

  const toast = (msg: string, type: 'info' | 'success' | 'error' = 'error', err?: unknown) => {
    if (err) console.error('[PdfWorkspace]', msg, err);
    useUIStore.getState().showToast(msg, type);
  };

  const getActiveCanvasPagePoint = useCallback((clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    const cssWidth = canvas.clientWidth || parseFloat(canvas.style.width) || (canvas.width / dpr);
    const cssHeight = canvas.clientHeight || parseFloat(canvas.style.height) || (canvas.height / dpr);
    if (cssWidth <= 0 || cssHeight <= 0) return null;
    const canvasX = ((clientX - rect.left) / rect.width) * cssWidth;
    const canvasY = ((clientY - rect.top) / rect.height) * cssHeight;
    return notebookEngine.viewport.canvasToPage(canvasX, canvasY);
  }, [notebookEngine]);

  const shouldInterceptPdfTextSelectPointer = useCallback((point: { x: number; y: number }) => {
    if (notebookEngine.selection.getHandleAt(point.x, point.y)) return true;
    if (notebookEngine.selection.shouldDragFreeformRegion(point.x, point.y)) return true;
    const hit = notebookEngine.selection.hitTest(point.x, point.y);
    if (!hit) return false;
    // Allow normal text selection/copying across non-selected PDF text highlights.
    if (hit.type === 'shape') {
      const selected = notebookEngine.selection.getSelectedElements();
      if (!selected.some(el => el.id === hit.id)) {
        const shape = notebookEngine.shapes.getShape(hit.id);
        if (shape?.metadata?.pdfAnnotationKind === 'text-highlight') return false;
      }
    }
    return true;
  }, [notebookEngine]);

  const beginPdfAnnoDragBridge = useCallback(() => {
    cleanupAnnoDragRef.current?.();
    annoDraggingRef.current = true;
    containerRef.current?.setAttribute('data-anno-dragging', 'true');
    const canvas = canvasRef.current;
    const finish = () => {
      cleanupAnnoDragRef.current = null;
      annoDraggingRef.current = false;
      containerRef.current?.removeAttribute('data-anno-dragging');
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      canvas?.removeEventListener('lostpointercapture', finish);
    };
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
    canvas?.addEventListener('lostpointercapture', finish);
    cleanupAnnoDragRef.current = finish;
  }, []);

  const handleToggleSyncResearchSpaceAllPages = useCallback(async (enabled: boolean) => {
    if (!workspace || !page) return;
    setSyncResearchSpaceAllPages(enabled);
    const nextState: PdfPageStateWithSync = {
      ...normalizePdfPageState(page.pdfPageState, numPages),
      ...(enabled ? { syncResearchSpaceAllPages: true } : {}),
    };
    if (!enabled) delete nextState.syncResearchSpaceAllPages;
    try {
      await notebookRepository.setPdfPageState(workspace.id, page.id, nextState);
      await loadWorkspaceContents(workspace.id);
    } catch (err) {
      setSyncResearchSpaceAllPages(!enabled);
      toast('Could not update Research Space sync preference.', 'error', err);
    }
  }, [loadWorkspaceContents, numPages, page, workspace]);

  const handleApplyResearchSpaceToAllPages = useCallback(async (
    targetNoteSpace: PageNoteSpace,
    options?: { silent?: boolean },
  ) => {
    if (!workspace || !notebook || !page || numPages < 1) return;
    const seq = ++syncNoteSpaceSeqRef.current;
    const resolved: PageNoteSpace = {
      top: Math.max(0, Math.min(6000, Math.round(targetNoteSpace.top || 0))),
      right: Math.max(0, Math.min(6000, Math.round(targetNoteSpace.right || 0))),
      bottom: Math.max(0, Math.min(6000, Math.round(targetNoteSpace.bottom || 0))),
      left: Math.max(0, Math.min(6000, Math.round(targetNoteSpace.left || 0))),
    };
    const propPatch = {
      extraTop: resolved.top,
      extraRight: resolved.right,
      extraBottom: resolved.bottom,
      extraLeft: resolved.left,
      extraHeight: 0,
    };

    const anyMarginChanged = Array.from({ length: numPages }, (_, i) => i + 1).some(p => {
      const existing = liveRef.current.descriptors[p]?.noteSpace;
      return !existing
        || existing.top !== resolved.top
        || existing.right !== resolved.right
        || existing.bottom !== resolved.bottom
        || existing.left !== resolved.left;
    });
    if (anyMarginChanged) {
      const scroller = documentScrollRef.current;
      const anchorPage = liveRef.current.visiblePage || liveRef.current.currentPage;
      const anchorEl = pageElementRefs.current.get(anchorPage);
      if (scroller && anchorEl) {
        const sr = scroller.getBoundingClientRect();
        const er = anchorEl.getBoundingClientRect();
        pendingScrollAnchorRef.current = {
          page: anchorPage,
          top: er.top - sr.top,
          left: er.left - sr.left,
        };
      }
    } else {
      pendingScrollAnchorRef.current = null;
    }

    const activeStorageId = pdfAnnotationStorageId(page.id, currentPage);
    const activeOwned = notebookEngine.getDrawingOwnership().pageId === activeStorageId;
    const activeDrawingSnapshot = activeOwned ? notebookEngine.getDrawingData() : null;

    setNoteSpace(resolved);
    setPageDescriptors(prev => {
      let changed = false;
      const next = { ...prev };
      for (let p = 1; p <= numPages; p += 1) {
        const existing = next[p] ?? FALLBACK_DESC;
        const alreadyMatches = existing.noteSpace.top === resolved.top
          && existing.noteSpace.right === resolved.right
          && existing.noteSpace.bottom === resolved.bottom
          && existing.noteSpace.left === resolved.left
          && p !== currentPage;
        if (alreadyMatches) continue;
        changed = true;
        const baseDrawing = p === currentPage && activeDrawingSnapshot
          ? activeDrawingSnapshot
          : latestDrawingByPageRef.current.get(p) ?? existing.drawing;
        const updatedDrawing: DrawingData = {
          ...baseDrawing,
          properties: { ...(baseDrawing.properties ?? {}), ...propPatch },
        };
        if (loadedDrawingPagesRef.current.has(p)) {
          latestDrawingByPageRef.current.set(p, updatedDrawing);
        }
        next[p] = {
          ...existing,
          noteSpace: resolved,
          drawing: updatedDrawing,
        };
      }
      return changed ? next : prev;
    });

    try {
      const allPages = Array.from({ length: numPages }, (_, i) => i + 1);
      const BATCH_SIZE = 6;
      for (let i = 0; i < allPages.length; i += BATCH_SIZE) {
        if (syncNoteSpaceSeqRef.current !== seq) return;
        const batch = allPages.slice(i, i + BATCH_SIZE);
        await Promise.all(batch.map(async sourcePage => {
          let baseDrawing: DrawingData;
          if (sourcePage === currentPage && activeDrawingSnapshot) {
            baseDrawing = activeDrawingSnapshot;
          } else if (loadedDrawingPagesRef.current.has(sourcePage) && (latestDrawingByPageRef.current.has(sourcePage) || liveRef.current.descriptors[sourcePage])) {
            baseDrawing = latestDrawingByPageRef.current.get(sourcePage) ?? liveRef.current.descriptors[sourcePage].drawing;
          } else {
            baseDrawing = (await notebookRepository.loadDrawingData(
              workspace.id,
              notebook.id,
              pdfAnnotationStorageId(page.id, sourcePage),
            )) ?? createEmptyDrawingData();
            loadedDrawingPagesRef.current.add(sourcePage);
          }
          const updatedDrawing: DrawingData = {
            ...baseDrawing,
            properties: { ...(baseDrawing.properties ?? {}), ...propPatch },
          };
          if (syncNoteSpaceSeqRef.current !== seq) return;
          latestDrawingByPageRef.current.set(sourcePage, updatedDrawing);
          await savePdfPageDrawing(workspace.id, notebook.id, page.id, sourcePage, updatedDrawing);
        }));
      }
      if (syncNoteSpaceSeqRef.current === seq && !options?.silent) {
        toast(`Applied Research Space to ${numPages} PDF page${numPages === 1 ? '' : 's'}`, 'success');
      }
    } catch (err) {
      if (syncNoteSpaceSeqRef.current === seq) {
        toast('Could not apply Research Space to all PDF pages.', 'error', err);
      }
    }
  }, [currentPage, notebook, notebookEngine, numPages, page, workspace]);

  useEffect(() => {
    if (!workspace || !notebook || !page) return;
    let drawingSaveTimeout: ReturnType<typeof setTimeout> | null = null;
    let pendingDirty = false;
    const expectedStorageId = pdfAnnotationStorageId(page.id, currentPage);

    const flushSave = (force = false) => {
      if (!pendingDirty) return;
      if (!force && (annotationGestureActive.current || isDrawingRecentlyActive(1800))) {
        if (drawingSaveTimeout) clearTimeout(drawingSaveTimeout);
        drawingSaveTimeout = setTimeout(() => flushSave(false), 800);
        return;
      }
      // Never overwrite persisted annotations with an unhydrated placeholder.
      if (
        !loadedDrawingPagesRef.current.has(currentPage)
        || notebookEngine.getDrawingOwnership().pageId !== expectedStorageId
      ) {
        pendingDirty = false;
        return;
      }
      pendingDirty = false;
      if (drawingSaveTimeout) { clearTimeout(drawingSaveTimeout); drawingSaveTimeout = null; }
      const snapshot = notebookEngine.getDrawingData();
      // Keep the latest snapshot in a ref so idle ink autosave never re-renders all 22 PDF pages.
      latestDrawingByPageRef.current.set(currentPage, snapshot);
      const existingDesc = liveRef.current.descriptors[currentPage];
      if (existingDesc) {
        liveRef.current.descriptors = {
          ...liveRef.current.descriptors,
          [currentPage]: { ...existingDesc, drawing: snapshot },
        };
      }
      useCanvasStore.getState().setSaveStatus('saving');
      void savePdfPageDrawing(workspace.id, notebook.id, page.id, currentPage, snapshot)
        .then(() => useCanvasStore.getState().setSaveStatus('saved'))
        .catch(err => { useCanvasStore.getState().setSaveStatus('error'); toast('PDF annotations could not be saved.', 'error', err); });
    };

    const scheduleSave = () => {
      if (
        hydratingScene.current
        || !loadedDrawingPagesRef.current.has(currentPage)
        || notebookEngine.getDrawingOwnership().pageId !== expectedStorageId
      ) return;
      pendingDirty = true;
      if (drawingSaveTimeout) clearTimeout(drawingSaveTimeout);
      drawingSaveTimeout = setTimeout(() => flushSave(false), 1800);
    };
    const unsubHistory = notebookEngine.history.subscribe((_canUndo, _canRedo, source) => { if (source === 'user') scheduleSave(); });
    const unsubDrawing = notebookEngine.input.onDrawingChange(scheduleSave);
    return () => { unsubHistory(); unsubDrawing(); flushSave(true); };
  }, [notebookEngine, workspace, notebook, page, currentPage]);

  const handleFitWidth = () => {
    if (!documentScrollRef.current || paperDimensions.width === 0) return;
    setZoomStable(getFitWidthZoom());
    notebookEngine.viewport.setPan(0, 0);
  };

  // Fit the whole page inside the visible document area (clearing the tool
  // dock and safe-area padding), unlike Fit width which fills horizontally.
  const handleFitPage = () => {
    if (!documentScrollRef.current || paperDimensions.width === 0 || paperDimensions.height === 0) return;
    const box = getVisibleReadingBox();
    if (box.width <= 0 || box.height <= 0) return;
    setZoomStable(Math.min(box.width / paperDimensions.width, box.height / paperDimensions.height));
    notebookEngine.viewport.setPan(0, 0);
  };

  // A quick tap (not a scroll or pinch) on the document in reading mode asks
  // the mobile tool dock to reveal itself.
  const dockTapRef = useRef<{ pointerId: number; x: number; y: number; time: number } | null>(null);
  const handLinkTapRef = useRef<{ pointerId: number; x: number; y: number; time: number } | null>(null);
  const handleDockTapStart = (e: React.PointerEvent) => {
    if (e.pointerType === 'touch') dockTapRef.current = { pointerId: e.pointerId, x: e.clientX, y: e.clientY, time: performance.now() };
  };
  const handleDockTapEnd = (e: React.PointerEvent) => {
    if (e.pointerType !== 'touch') return;
    const tap = dockTapRef.current; dockTapRef.current = null;
    if (!tap || tap.pointerId !== e.pointerId) return;
    if (Math.hypot(e.clientX - tap.x, e.clientY - tap.y) <= 12 && performance.now() - tap.time <= 350) window.dispatchEvent(new CustomEvent('panvas:dock-reveal'));
  };
  const interactiveLinks = workspaceViewMode !== 'edit' || toolState.mode === 'hand' || (toolState.mode === 'select' && pdfSelectMode === 'text');
  const handleAnnoWrapPointerDown = (e: React.PointerEvent) => {
    if (workspaceViewMode !== 'edit' || toolState.mode !== 'hand' || e.button > 0) {
      handLinkTapRef.current = null;
      return;
    }
    handLinkTapRef.current = { pointerId: e.pointerId, x: e.clientX, y: e.clientY, time: performance.now() };
  };
  const handleAnnoWrapPointerUp = (e: React.PointerEvent) => {
    const tap = handLinkTapRef.current;
    handLinkTapRef.current = null;
    if (!tap || tap.pointerId !== e.pointerId || !interactiveLinks || workspaceViewMode !== 'edit' || toolState.mode !== 'hand') return;
    if (Math.hypot(e.clientX - tap.x, e.clientY - tap.y) > 6 || performance.now() - tap.time > 350) return;
    const stack = typeof document.elementsFromPoint === 'function' ? document.elementsFromPoint(e.clientX, e.clientY) : [];
    const anchor = stack.find((el): el is HTMLElement => el instanceof HTMLElement && el.classList.contains('panvas-pdf-link-anchor'));
    anchor?.click();
  };

  const handleExport = async () => {
    if (!workspace || !notebook || !page?.pdfDataId) return;
    try {
      setIsExporting(true);
      await savePdfPageDrawing(workspace.id, notebook.id, page.id, currentPage, notebookEngine.getDrawingData());
      const res = await exportAnnotatedPdf({ userId, workspaceId: workspace.id, notebookId: notebook.id, pageId: page.id, pdfDataId: page.pdfDataId, fileName: page.title, pageState: pdfPageState });
      const url = URL.createObjectURL(new Blob([new Uint8Array(res.bytes)], { type: 'application/pdf' }));
      const a = document.createElement('a'); a.href = url; a.download = res.fileName; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1_000);
      toast(res.warnings.length ? `Exported with warning: ${res.warnings.join(' ')}` : `Exported ${res.exportedObjects} annotation object(s).`, res.warnings.length ? 'info' : 'success');
    } catch (error) { toast(error instanceof Error ? error.message : 'PDF export failed.', 'error', error); }
    finally { setIsExporting(false); }
  };

  const handleEditPdfPage = async (operation: PdfPageEditOperation) => {
    if (!workspace || !notebook || !page?.pdfDataId || isEditingPages || numPages < 1) return;
    try {
      setIsEditingPages(true);
      const activeDrawing =
        notebookEngine.getDrawingOwnership().pageId === pdfAnnotationStorageId(page.id, currentPage)
          ? notebookEngine.getDrawingData()
          : null;
      if (activeDrawing) {
        await savePdfPageDrawing(workspace.id, notebook.id, page.id, currentPage, activeDrawing);
      }
      const { executePdfPageEdit } = await import('@/services/pdf/pdfPageEditor');
      const res = await executePdfPageEdit({
        userId,
        workspaceId: workspace.id,
        notebookId: notebook.id,
        ownerPageId: page.id,
        pdfDataId: page.pdfDataId,
        fileName: page.title,
        currentPage,
        currentPageCount: numPages,
        operation,
        currentPageState: pdfPageState,
        currentActiveDrawing: activeDrawing,
      });
      setUndoSnapshot(res.undoSnapshot);
      loadedDrawingPagesRef.current.clear();
      latestDrawingByPageRef.current.clear();
      setPageDescriptors({});
      setLoadedAnnotationId(null);
      fittedDocumentRef.current = null;
      commandedPageRef.current = res.plan.nextActivePage;
      setCurrentPage(res.plan.nextActivePage);
      setVisiblePage(res.plan.nextActivePage);
      residentCenterRef.current = res.plan.nextActivePage;
      setResidentCenter(res.plan.nextActivePage);
      setPdfRevision(v => v + 1);
      await loadWorkspaceContents(workspace.id);
      toast(res.undoSnapshot.description, 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'PDF page edit failed.', 'error', err);
    } finally {
      setIsEditingPages(false);
    }
  };

  const handleUndoPdfPageEdit = async () => {
    if (!undoSnapshot || !workspace || !notebook || !page?.pdfDataId || isEditingPages) return;
    const snap = undoSnapshot;
    try {
      setIsEditingPages(true);
      const { restorePdfPageEditSnapshot } = await import('@/services/pdf/pdfPageEditor');
      await restorePdfPageEditSnapshot({
        userId,
        workspaceId: workspace.id,
        notebookId: notebook.id,
        ownerPageId: page.id,
        pdfDataId: page.pdfDataId,
        fileName: page.title,
        currentPageCount: numPages,
        snapshot: snap,
      });
      setUndoSnapshot(null);
      loadedDrawingPagesRef.current.clear();
      latestDrawingByPageRef.current.clear();
      setPageDescriptors({});
      setLoadedAnnotationId(null);
      fittedDocumentRef.current = null;
      const restorePage = Math.max(1, Math.min(snap.previousPageCount, snap.previousPageNumber));
      commandedPageRef.current = restorePage;
      setCurrentPage(restorePage);
      setVisiblePage(restorePage);
      residentCenterRef.current = restorePage;
      setResidentCenter(restorePage);
      setPdfRevision(v => v + 1);
      await loadWorkspaceContents(workspace.id);
      toast('Undid PDF page edit.', 'info');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not undo PDF page edit.', 'error', err);
    } finally {
      setIsEditingPages(false);
    }
  };

  const handleRotatePage = (p: number, d: 1 | -1) =>
    void handleEditPdfPage({ type: 'rotate', pageNumber: p, deltaDegrees: d === 1 ? 90 : -90 });
  const handleMovePage = (a: number, b: number) =>
    void handleEditPdfPage({ type: 'reorder', fromIndex: a, toIndex: b });
  const handleInsertBlankPage = (pageNumber: number, position: 'before' | 'after') =>
    void handleEditPdfPage({ type: 'insert-blank', pageNumber, position });
  const handleInsertPdfFile = async (pageNumber: number, position: 'before' | 'after', file: File) => {
    try {
      const buf = await file.arrayBuffer();
      if (!buf.byteLength) {
        toast('Selected PDF file is empty.', 'error');
        return;
      }
      await handleEditPdfPage({ type: 'insert-pdf', pageNumber, position, externalBytes: new Uint8Array(buf) });
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not read selected PDF.', 'error', err);
    }
  };
  const handleDuplicatePage = (pageNumber: number) =>
    void handleEditPdfPage({ type: 'duplicate', pageNumber });
  const handleDeletePage = (pageNumber: number) =>
    void handleEditPdfPage({ type: 'delete', pageNumber });

  const handleOpenConvertedNotebook = async (res: {
    notebookId: string;
    notebookName?: string;
    sectionId: string;
    firstPageId: string;
    pageCount: number;
  }) => {
    if (workspace) await loadWorkspaceContents(workspace.id);
    await setActiveNotebook(res.notebookId);
    await setActiveNotebookSection(res.sectionId);
    if (res.firstPageId) await setActivePage(res.firstPageId);
    toast(res.notebookName ? `Opened "${res.notebookName}".` : 'Opened converted notebook.', 'success');
  };

  const handleExtractPage = async (sourcePage: number) => {
    if (!workspace || !notebook || !page || !pdfDocument) return;
    try {
      const ext = await extractPdfSourcePage(await pdfDocument.getData(), sourcePage);
      const title = `${page.title.replace(/\.pdf$/i, '')}-page-${sourcePage}.pdf`;
      const stored = await canvasRepository.storePdf(userId, 'temp', title, new Uint8Array(ext).buffer);
      const created = await notebookRepository.createPage(userId, workspace.id, notebook.id, page.sectionId, title, 'pdf', stored.id);
      await loadWorkspaceContents(workspace.id);
      setActivePage(created.id);
      toast(`Extracted page ${sourcePage} as a new PDF.`, 'success');
    } catch (err) { toast('PDF page extraction failed.', 'error', err); }
  };

  const handleLayersChange = useCallback(() => {
    if (hydratingScene.current) return;
    setTextObjects([...notebookEngine.texts.getTexts()]);
    if (!workspace || !notebook || !page) return;
    void savePdfPageDrawing(workspace.id, notebook.id, page.id, currentPage, notebookEngine.getDrawingData()).catch(err => toast('PDF layers could not be saved.', 'error', err));
  }, [currentPage, notebook, notebookEngine, page, workspace]);

  const handlePageAudioPersisted = (storagePageId: string, data: DrawingData) => {
    if (page && storagePageId === pdfAnnotationStorageId(page.id, currentPage)) notebookEngine.audio.setAll(data.audioNotes);
  };

  const handleToggleFullscreen = useCallback(() => {
    if (isFullscreenActive) exitFullscreenSession(setLocation);
    else enterPrimaryWorkspaceFullscreen(location);
  }, [isFullscreenActive, location, setLocation]);

  const notPresent = workspaceViewMode !== 'present';
  const desktopInspectorDocked = !useToolDock && isPropertiesPanelOpen && notPresent;
  const maxScaledRowWidth = useMemo(() => {
    if (!geometryReady) return paperDimensions.width * viewport.scale;
    const twoPage = !isPhone && paneLayout === 'two-page';
    const order = pdfPageState.pageOrder;
    let max = 0;
    for (let i = 0; i < order.length; i += twoPage ? 2 : 1) {
      const sp1 = order[i];
      const d1 = pageDescriptors[sp1] ?? FALLBACK_DESC;
      const g1 = pdfSurroundingGeometry(
        d1.source,
        pdfPageState.rotations[sp1] ?? 0,
        sp1 === currentPage && activeSceneReady ? noteSpace : d1.noteSpace,
      );
      let rowW = g1.visual.width * viewport.scale;
      if (twoPage && i + 1 < order.length) {
        const sp2 = order[i + 1];
        const d2 = pageDescriptors[sp2] ?? FALLBACK_DESC;
        const g2 = pdfSurroundingGeometry(
          d2.source,
          pdfPageState.rotations[sp2] ?? 0,
          sp2 === currentPage && activeSceneReady ? noteSpace : d2.noteSpace,
        );
        rowW += 24 + g2.visual.width * viewport.scale;
      }
      if (rowW > max) max = rowW;
    }
    return max || paperDimensions.width * viewport.scale;
  }, [
    activeSceneReady,
    currentPage,
    geometryReady,
    isPhone,
    noteSpace,
    pageDescriptors,
    paneLayout,
    paperDimensions.width,
    pdfPageState.pageOrder,
    pdfPageState.rotations,
    viewport.scale,
  ]);
  const scrollerHorizPadding = useToolDock ? 16 : 64;
  const rawScrollerWidth = scrollViewportSize.width > 0
    ? scrollViewportSize.width
    : Math.max(100, containerSize.width - (!useOverlaySidebar && isSidebarOpen && notPresent ? (sidebarWidth || pdfSidebarWidth) : 0));
  const availableReadingWidth = Math.max(100, rawScrollerWidth - scrollerHorizPadding - (desktopInspectorDocked ? inspectorWidth : 0));
  const pdfFitsHorizontally = !isHorizontalScroll && (containerSize.width <= 0 || doesContentFitHorizontally(maxScaledRowWidth, availableReadingWidth, 2));
  pdfFitsHorizontallyRef.current = pdfFitsHorizontally;
  useLayoutEffect(() => {
    if (pdfFitsHorizontally && documentScrollRef.current && documentScrollRef.current.scrollLeft !== 0) {
      documentScrollRef.current.scrollLeft = 0;
    }
  }, [pdfFitsHorizontally]);

  const loadActivePdfBytesForStudio = useCallback(async (): Promise<Uint8Array | null> => {
    if (pdfDocument) {
      try {
        const raw = await pdfDocument.getData();
        if (raw?.byteLength) return new Uint8Array(raw.slice(0));
      } catch {
        // Fallback to repository bytes below
      }
    }
    if (!page?.pdfDataId) return null;
    const stored = await canvasRepository.getPdf(useAuthStore.getState().user?.id ?? null, page.pdfDataId);
    return stored?.data?.byteLength ? new Uint8Array(stored.data.slice(0)) : null;
  }, [page?.pdfDataId, pdfDocument]);

  const handleOpenContentEditor = useCallback(async () => {
    const bytes = await loadActivePdfBytesForStudio();
    if (!bytes) {
      toast('PDF bytes could not be loaded.', 'error');
      return;
    }
    setContentEditorModal({ open: true, bytes });
  }, [loadActivePdfBytesForStudio]);

  const handleOpenPdfStudio = useCallback(async () => {
    const bytes = await loadActivePdfBytesForStudio();
    setPdfStudioModal({ open: true, bytes });
  }, [loadActivePdfBytesForStudio]);

  const handleStudioPdfUpdated = useCallback((res: { mode: 'replace' | 'new-page'; nextBytes: Uint8Array }) => {
    if (res.mode === 'replace') {
      clearPdfRenderCache(pdfDocCacheKey);
      setPdfRevision((r) => r + 1);
    }
  }, [pdfDocCacheKey]);

  // Dismiss the text-selection highlight menu on outside click, Escape, or scroll.
  useEffect(() => {
    if (!textSelectionMenu) return undefined;
    const onPointerDown = (event: PointerEvent) => {
      if (selectionMenuRef.current?.contains(event.target as Node)) return;
      if (customColorPendingRef.current && customColorInputRef.current && activeSelectionMenuRef.current) {
        const pendingHex = normalizePdfHighlightHex(customColorInputRef.current.value);
        customColorPendingRef.current = false;
        if (pendingHex) {
          applyTextSelectionHighlightRef.current(activeSelectionMenuRef.current.payload, pendingHex);
          return;
        }
      }
      customColorPendingRef.current = false;
      setIsHighlightTrayOpen(false);
      setTextSelectionMenu(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        customColorPendingRef.current = false;
        setIsHighlightTrayOpen(false);
        setTextSelectionMenu(null);
      }
    };
    const scroller = documentScrollRef.current;
    const onScroll = () => {
      customColorPendingRef.current = false;
      setIsHighlightTrayOpen(false);
      setTextSelectionMenu(null);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    scroller?.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
      scroller?.removeEventListener('scroll', onScroll);
    };
  }, [textSelectionMenu]);

  // Keep the selection popover and its expandable MRU color tray strictly within viewport bounds.
  useLayoutEffect(() => {
    const el = selectionMenuRef.current;
    if (!el || !textSelectionMenu || typeof window === 'undefined') return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const clampedX = Math.max(12, Math.min(window.innerWidth - rect.width - 12, textSelectionMenu.x));
    const clampedY = Math.max(12, Math.min(window.innerHeight - rect.height - 12, textSelectionMenu.y));
    if (Math.abs(clampedX - textSelectionMenu.x) >= 1 || Math.abs(clampedY - textSelectionMenu.y) >= 1) {
      setTextSelectionMenu(prev => (prev ? { ...prev, x: clampedX, y: clampedY } : null));
    }
  }, [textSelectionMenu, isHighlightTrayOpen]);

  const openSelectionPopoverFromDom = useCallback(() => {
    if (!isTextSelectable || typeof window === 'undefined') return;
    const payload = extractPdfSelectionPayload(window.getSelection(), getZoomScale());
    if (!payload) {
      if (!customColorPendingRef.current) {
        setIsHighlightTrayOpen(false);
        setTextSelectionMenu(null);
      }
      return;
    }
    const pillWidth = 84;
    const x = Math.max(12, Math.min(window.innerWidth - pillWidth - 12, (payload.anchorRect.left + payload.anchorRect.right) / 2 - pillWidth / 2));
    const preferBelow = payload.anchorRect.bottom + 54 < window.innerHeight - 16;
    const y = preferBelow ? payload.anchorRect.bottom + 8 : Math.max(12, payload.anchorRect.top - 48);
    customColorPendingRef.current = false;
    setIsHighlightTrayOpen(false);
    setTextSelectionMenu({ mode: 'popover', payload, x, y });
  }, [getZoomScale, isTextSelectable]);

  const handleStageContextMenu = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    if (typeof window === 'undefined') return;
    const targetEl = event.target instanceof Element ? event.target : null;
    if (targetEl?.closest('[data-panvas-ai-root], .panvas-ai-root, input, textarea, [contenteditable="true"]')) {
      return;
    }

    // Suppress accidental Windows stylus press-and-hold contextmenu while inking/erasing.
    const mode = notebookEngine.tools.getState().mode;
    const nativePointerType = (event.nativeEvent as unknown as { pointerType?: string })?.pointerType;
    if (
      (mode === 'draw' || mode === 'erase')
      && (nativePointerType === 'pen' || Date.now() - lastPenTouchAtRef.current < 800)
    ) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }

    // Coexistence with PDF text selection menu: if DOM PDF text is selected and
    // right-click is NOT on a floating text/sticky note or already-selected canvas object,
    // keep PdfTextSelectionMenu.
    const textHost = targetEl?.closest<HTMLElement>('[data-text-object-id]');
    const payload = !textHost ? extractPdfSelectionPayload(window.getSelection(), getZoomScale()) : null;
    if (payload) {
      let overSelectedCanvasObj = false;
      const canvas = canvasRef.current;
      if (canvas && notebookEngine.selection.getSelectedElements().length > 0) {
        const rect = canvas.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0 && canvas.clientWidth > 0 && canvas.clientHeight > 0) {
          const cx = ((event.clientX - rect.left) / rect.width) * canvas.clientWidth;
          const cy = ((event.clientY - rect.top) / rect.height) * canvas.clientHeight;
          const pt = notebookEngine.viewport.canvasToPage(cx, cy);
          const hit = notebookEngine.selection.hitTest(pt.x, pt.y);
          if (hit && notebookEngine.selection.getSelectedElements().some(sel => sel.id === hit.id)) {
            overSelectedCanvasObj = true;
          }
        }
      }
      if (!overSelectedCanvasObj) {
        event.preventDefault();
        event.stopPropagation();
        setContextMenu(prev => (prev.isOpen ? { ...prev, isOpen: false } : prev));
        const menuWidth = 232;
        const menuHeight = 168;
        const x = Math.max(10, Math.min(window.innerWidth - menuWidth - 10, event.clientX));
        const y = Math.max(10, Math.min(window.innerHeight - menuHeight - 10, event.clientY));
        customColorPendingRef.current = false;
        setIsHighlightTrayOpen(false);
        setTextSelectionMenu({ mode: 'context', payload, x, y });
        return;
      }
    }

    if (workspaceViewMode !== 'edit') return;
    event.preventDefault();
    event.stopPropagation();
    setTextSelectionMenu(null);

    const card = targetEl?.closest<HTMLElement>('[data-pdf-source-page]');
    const clickedPage = card ? Number(card.dataset.pdfSourcePage) : currentPage;
    if (Number.isInteger(clickedPage) && clickedPage >= 1 && clickedPage !== currentPage) {
      activatePage(clickedPage);
    }

    if (textHost?.dataset.textObjectId) {
      const tid = textHost.dataset.textObjectId;
      if (!notebookEngine.selection.getSelectedElements().some(sel => sel.id === tid)) {
        notebookEngine.selection.select(tid, 'text', false);
      }
    } else if (canvasRef.current && clickedPage === currentPage) {
      const canvas = canvasRef.current;
      const rect = canvas.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0 && canvas.clientWidth > 0 && canvas.clientHeight > 0) {
        const cx = ((event.clientX - rect.left) / rect.width) * canvas.clientWidth;
        const cy = ((event.clientY - rect.top) / rect.height) * canvas.clientHeight;
        const pt = notebookEngine.viewport.canvasToPage(cx, cy);
        const hit = notebookEngine.selection.hitTest(pt.x, pt.y);
        if (hit && !notebookEngine.selection.getSelectedElements().some(sel => sel.id === hit.id)) {
          notebookEngine.selection.select(hit.id, hit.type, false);
        }
      }
    }

    const selected = notebookEngine.selection.getSelectedElements();
    const hasConvertibleStrokes = selected.some(el => el.type === 'stroke');
    setContextMenu({
      isOpen: true,
      x: event.clientX,
      y: event.clientY,
      hasSelection: selected.length > 0,
      isTextEditing: false,
      canUndo: notebookEngine.history.canUndo(),
      canRedo: notebookEngine.history.canRedo(),
      canConvertHandwriting: hasConvertibleStrokes,
    });
  }, [activatePage, currentPage, getZoomScale, notebookEngine, workspaceViewMode]);

  const applyTextSelectionHighlight = useCallback((
    payload: PdfTextSelectionPayload,
    color: string,
  ) => {
    const appliedColor = normalizePdfHighlightHex(color) ?? DEFAULT_PDF_HIGHLIGHT_COLOR;
    const meta = liveRef.current;
    if (!meta.workspaceId || !meta.notebookId || !meta.pageId) return;
    const targetPage = payload.sourcePage;
    const desc = meta.descriptors[targetPage] ?? FALLBACK_DESC;
    const pageRotation = pdfPageState.rotations[targetPage] ?? 0;
    const pageNoteSpace = targetPage === currentPage && activeSceneReady ? noteSpace : desc.noteSpace;
    const geom = pdfSurroundingGeometry(desc.source, pageRotation, pageNoteSpace);
    const createdAt = Date.now();
    const activeLayerId = notebookEngine.layers.getActiveLayerId();

    const createdShapes: Shape[] = payload.visualRects.map(vRect => {
      const sRect = visualRectToPdfSourceRect(vRect, geom.sheet, geom.offset, pageRotation);
      return {
        id: generateId('shape'),
        type: 'shape',
        shapeType: 'rectangle',
        x: sRect.x,
        y: sRect.y,
        width: sRect.width,
        height: sRect.height,
        color: appliedColor,
        strokeWidth: 0,
        fill: appliedColor,
        rotation: 0,
        opacity: 0.36,
        createdAt,
        layerId: activeLayerId,
        metadata: {
          pdfAnnotationKind: 'text-highlight',
          selectedText: payload.text.slice(0, 600),
        },
      };
    });

    const storageId = pdfAnnotationStorageId(meta.pageId, targetPage);
    const engineOwnsTarget = targetPage === currentPage && notebookEngine.getDrawingOwnership().pageId === storageId;

    if (engineOwnsTarget) {
      const applyMutation = (isUndo: boolean) => {
        if (notebookEngine.getDrawingOwnership().pageId !== storageId) return;
        for (const shape of createdShapes) {
          if (isUndo) notebookEngine.shapes.removeShape(shape.id);
          else if (!notebookEngine.shapes.getShape(shape.id)) notebookEngine.shapes.addShape(structuredClone(shape));
        }
        if (isUndo) notebookEngine.selection.clearSelection();
        notebookEngine.drawing.redraw();
        const nextData = notebookEngine.getDrawingData();
        patchDescriptor(targetPage, { drawing: nextData });
        void savePdfPageDrawing(meta.workspaceId!, meta.notebookId!, meta.pageId!, targetPage, nextData);
      };

      const command: HistoryCommand = {
        description: `Highlight text on PDF page ${targetPage}`,
        execute: () => applyMutation(false),
        undo: () => applyMutation(true),
      };
      notebookEngine.history.push(command);
    } else {
      const baseDrawing = desc.drawing ?? createEmptyDrawingData();
      const nextObjects = [
        ...(baseDrawing.objects ?? []),
        ...createdShapes.map(s => structuredClone(s)),
      ];
      const nextDrawing: DrawingData = {
        ...baseDrawing,
        version: 2,
        objects: nextObjects,
      };
      patchDescriptor(targetPage, { drawing: nextDrawing });
      void savePdfPageDrawing(meta.workspaceId, meta.notebookId, meta.pageId, targetPage, nextDrawing);
    }

    setRecentHighlightColors(prev => {
      const next = recordRecentPdfHighlightColor(prev, appliedColor);
      saveRecentPdfHighlightColors(next);
      return next;
    });
    setHighlightColor(appliedColor);
    customColorPendingRef.current = false;
    setIsHighlightTrayOpen(false);
    setTextSelectionMenu(null);
    try {
      window.getSelection()?.removeAllRanges();
    } catch {
      // Ignore selection clear failures.
    }
  }, [activeSceneReady, currentPage, noteSpace, notebookEngine, pdfPageState.rotations]);
  applyTextSelectionHighlightRef.current = applyTextSelectionHighlight;

  // Commit native `<input type="color">` confirmation using DOM `change` (not preview `input` drag).
  useEffect(() => {
    const input = customColorInputRef.current;
    if (!input || !textSelectionMenu) return undefined;
    const onCommitCustom = () => {
      customColorPendingRef.current = false;
      const hex = normalizePdfHighlightHex(input.value);
      const currentMenu = activeSelectionMenuRef.current;
      if (!hex || !currentMenu) return;
      applyTextSelectionHighlightRef.current(currentMenu.payload, hex);
    };
    input.addEventListener('change', onCommitCustom);
    return () => input.removeEventListener('change', onCommitCustom);
  }, [textSelectionMenu, isHighlightTrayOpen]);

  const copySelectedPdfText = useCallback((text: string) => {
    const runCopy = async () => {
      try {
        if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(text);
          useUIStore.getState().showToast('Copied selected text', 'success');
          return;
        }
      } catch {
        // Fallback to native Electron IPC / execCommand below.
      }
      try {
        if (window.panvas?.clipboard?.writeText) {
          await window.panvas.clipboard.writeText(text);
          useUIStore.getState().showToast('Copied selected text', 'success');
          return;
        }
      } catch {
        // Fallback to hidden textarea copy below.
      }
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.left = '-9999px';
        ta.style.top = '0';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        ta.setSelectionRange(0, text.length);
        const ok = document.execCommand('copy');
        document.body.removeChild(ta);
        if (ok) {
          useUIStore.getState().showToast('Copied selected text', 'success');
          return;
        }
      } catch {
        // Report error only when all clipboard strategies failed.
      }
      useUIStore.getState().showToast('Could not copy text', 'error');
    };
    void runCopy();
    customColorPendingRef.current = false;
    setIsHighlightTrayOpen(false);
    setTextSelectionMenu(null);
  }, []);

  // Measure center toolbar slot so fullscreen floating toolbar fits cleanly beside the
  // top-right pill, open Page & view inspector, and docked Panvas AI panel.
  const isPdfDocReady = !isLoading && !error && Boolean(pdfDocument);
  useLayoutEffect(() => {
    const node = pdfTopCenterRef.current;
    if (!node || !isPdfDocReady || useToolDock || workspaceViewMode === 'present') return;
    let rafId = 0;
    let pendingWidth = node.getBoundingClientRect().width;
    const updateWidth = (width: number) =>
      setPdfTopCenterWidth(previous => (Math.abs((previous ?? -1) - width) < 0.5 ? previous : width));
    if (pendingWidth > 0) updateWidth(pendingWidth);
    const observer = new ResizeObserver(entries => {
      const entry = entries[0];
      if (!entry) return;
      pendingWidth = entry.contentRect.width;
      if (rafId === 0) {
        rafId = requestAnimationFrame(() => {
          rafId = 0;
          updateWidth(pendingWidth);
        });
      }
    });
    observer.observe(node);
    return () => {
      if (rafId !== 0) cancelAnimationFrame(rafId);
      observer.disconnect();
    };
  }, [isPdfDocReady, useToolDock, workspaceViewMode, notebookModeLevel, isToolbarCollapsed]);

  // Desktop PDF fullscreen owns a quiet top-right pill beside the collapsible toolbar,
  // suppressing AppShell's fallback Exit Fullscreen pill.
  useEffect(() => {
    if (notebookModeLevel !== 2 || workspaceViewMode === 'present' || useToolDock) {
      return undefined;
    }
    return useLayoutStore.getState().registerSurfaceFullscreenExit();
  }, [notebookModeLevel, workspaceViewMode, useToolDock]);

  useEffect(() => {
    if (notebookModeLevel !== 2) {
      setIsFullscreenPageEditing(false);
    }
  }, [notebookModeLevel]);

  if (isLoading || error || !pdfDocument) {
    return (
      <main className="panvas-pdf-status-screen">
        <div className={`panvas-pdf-spinner-wrap ${!isLoading ? 'panvas-pdf-spinner-wrap--error' : ''}`}>
          {isLoading && <div className="panvas-pdf-spinner" />}
          {isLoading ? 'Loading PDF...' : error ? 'Failed to load PDF.' : 'No PDF document attached.'}
        </div>
      </main>
    );
  }

  const showDesktopFooter = !useToolDock && workspaceViewMode !== 'present' && notebookModeLevel !== 2;
  const isFocus = notebookModeLevel === 2;
  const pageBg = fullDarkView ? fullDarkSurfaceColor('#ffffff') : '#ffffff';
  const ownerId = page ? pdfAnnotationStorageId(page.id, currentPage) : undefined;
  const toggleSidebar = () => setIsSidebarOpen(v => !v);
  const goToOrderPage = (orderPage: number) => navigateToPage(pdfPageState.pageOrder[orderPage - 1] ?? currentPage);
  const renderPageUtils = (compact: boolean, editable = workspaceViewMode === 'edit') => (
    <NotebookPageUtilities engine={notebookEngine} workspaceId={workspace?.id} notebookId={notebook?.id} ownerId={ownerId} editable={editable} onPageDataPersisted={handlePageAudioPersisted} onChange={handleLayersChange} compact={compact} />
  );
  const effectiveFooterWidth = containerSize.width > 0
    ? Math.max(240, containerSize.width - (desktopInspectorDocked ? inspectorWidth : 0))
    : 0;
  const pdfFullscreenToolbarAvailableWidth = containerSize.width > 0
    ? Math.max(240, containerSize.width - (desktopInspectorDocked ? inspectorWidth : 0) - 180)
    : null;

  const renderBottomNav = (isSheet?: boolean) => (
    <BottomNavigation page={currentOrderIndex + 1} totalPages={numPages} onPageChange={goToOrderPage} engine={notebookEngine} zoom={viewport.scale} onZoom={setZoomStable} onFitWidth={handleFitWidth} onFitPage={handleFitPage} onExport={handleExport} isExporting={isExporting} onConvertToNotebook={page?.pdfDataId && canConvertToNotebook ? () => setConvertModalOpen(true) : undefined} onEditContent={page?.pdfDataId ? () => void handleOpenContentEditor() : undefined} onOpenPdfTools={page?.pdfDataId ? () => void handleOpenPdfStudio() : undefined} documentId={documentSessionId ?? undefined} currentPage={currentPage} workspaceId={workspace?.id} onToggleBookmark={handleToggleBookmark} onCollapse={isSheet ? undefined : () => setIsBottomNavCollapsed(true)} scrollDirection={scrollDirection} onToggleScrollDirection={toggleScrollDirection} variant={isSheet ? 'sheet' : 'footer'} containerWidth={effectiveFooterWidth} />
  );

  return (
    <main
      className={`panvas-pdf-workspace ${useToolDock ? 'panvas-mobile-docked' : ''}`}
      data-focus={isFocus ? 'true' : 'false'}
      data-present={notPresent ? 'false' : 'true'}
      data-text-selectable={isTextSelectable ? 'true' : 'false'}
      data-scroll-direction={scrollDirection}
      data-toolbar-collapsed={isToolbarCollapsed ? 'true' : 'false'}
      ref={containerRef}
    >
      {useToolDock && mobileControlsOpen && (
        <div className="panvas-pdf-controls-sheet panvas-mobile-sheet panvas-overlay">
          <button type="button" className="panvas-sheet-close" onClick={() => setMobileControlsOpen(false)}>Done</button>
          {renderBottomNav(true)}
        </div>
      )}

      {useToolDock && notPresent && !isFocus && (
        <div className="panvas-mobile-document-header">
          <button type="button" className="panvas-icon-control shrink-0" onClick={toggleSidebar} aria-label="PDF pages" aria-pressed={isSidebarOpen}><PanelLeftOpen size={17} /></button>
          <button type="button" className="panvas-pdf-header-page-btn" onClick={() => setMobileControlsOpen(v => !v)} aria-label="PDF page controls">{currentOrderIndex + 1} / {numPages}</button>
          <div className="panvas-mode-segmented panvas-pdf-segment-group" role="group" aria-label="Document mode">
            <button type="button" aria-label="Read mode" aria-pressed={workspaceViewMode === 'read'} onClick={() => setWorkspaceViewMode('read')} className={`panvas-pdf-segment-btn focus-ring ${workspaceViewMode === 'read' ? 'panvas-pdf-segment-btn--read' : ''}`}><BookOpen size={13} aria-hidden="true" /><span>Read</span></button>
            <button type="button" aria-label="Edit mode" aria-pressed={workspaceViewMode === 'edit'} onClick={() => setWorkspaceViewMode('edit')} className={`panvas-pdf-segment-btn focus-ring ${workspaceViewMode === 'edit' ? 'panvas-pdf-segment-btn--edit' : ''}`}><Pencil size={13} aria-hidden="true" /><span>Edit</span></button>
          </div>
          <button type="button" onClick={handleFitWidth} className="panvas-pdf-header-fit-btn" aria-label="Fit PDF width"><span className="max-[419px]:hidden">Fit width</span><span className="hidden max-[419px]:inline">Fit</span></button>
          <button type="button" className="panvas-icon-control" onClick={togglePropertiesPanel} aria-label="Open page and view inspector" aria-expanded={isPropertiesPanelOpen}><PanelRight size={18} /></button>
          {renderPageUtils(true)}
          <NotebookWorkspaceControls focusOnly embedded />
        </div>
      )}

      <div className="panvas-pdf-stage">
        {!useOverlaySidebar && notPresent && !isFocus && (
          <div
            ref={sidebarRef}
            data-open={isSidebarOpen ? 'true' : 'false'}
            aria-hidden={!isSidebarOpen}
            style={{ width: isSidebarOpen ? pdfSidebarWidth : 0 }}
            className={`panvas-pdf-sidebar panvas-pdf-sidebar--docked ${isSidebarResizing ? 'panvas-pdf-sidebar--resizing' : ''}`}
          >
            <PdfThumbnailSidebar
              pdfDocument={pdfDocument}
              numPages={numPages}
              currentPage={visiblePage}
              onPageChange={sp => { navigateToPage(sp); }}
              isSidebarOpen={isSidebarOpen}
              setIsSidebarOpen={setIsSidebarOpen}
              engine={notebookEngine}
              documentId={documentSessionId ?? undefined}
              pageOrder={pdfPageState.pageOrder}
              rotations={pdfPageState.rotations}
              docked
              sidebarWidth={pdfSidebarWidth}
              onResizeWidth={handleSidebarResizeWidth}
              onResetWidth={handleResetSidebarWidth}
              onRotatePage={handleRotatePage}
              onExtractPage={handleExtractPage}
              onMovePage={handleMovePage}
              onReorderPage={handleMovePage}
              onInsertBlankPage={handleInsertBlankPage}
              onInsertPdfFile={handleInsertPdfFile}
              onDuplicatePage={handleDuplicatePage}
              onDeletePage={handleDeletePage}
              isEditingPages={isEditingPages}
            />
          </div>
        )}
        <div
          ref={documentScrollRef}
          data-panvas-scroll-viewport
          onPointerDownCapture={handleDockTapStart}
          onPointerUp={e => {
            handleDockTapEnd(e);
            if (isTextSelectable && !annoDraggingRef.current) {
              requestAnimationFrame(() => openSelectionPopoverFromDom());
            }
          }}
          onContextMenu={handleStageContextMenu}
          style={{
            overscrollBehaviorX: 'none',
            overflowX: isHorizontalScroll || !pdfFitsHorizontally ? 'auto' : 'hidden',
            ...(hasTouchInput ? { touchAction: isHorizontalScroll || !pdfFitsHorizontally ? 'pan-x pan-y' : 'pan-y' } : {}),
          }}
          className={useToolDock ? 'panvas-pdf-docked-viewport panvas-pdf-docked-scroll' : 'panvas-pdf-scroll-viewport'}
          aria-label="PDF document pages"
        >
          <div
            className={`panvas-pdf-pages-col ${isHorizontalScroll ? 'panvas-pdf-pages-col--horizontal' : ''}`}
            style={{
              boxSizing: 'border-box',
              paddingBlock: 0,
              paddingBottom: '2rem',
              paddingRight: desktopInspectorDocked ? inspectorWidth : undefined,
            }}
          >
            {!geometryReady && <div className="panvas-pdf-preparing">Preparing stable page layout…</div>}
            {geometryReady && pdfPageState.pageOrder.reduce<number[][]>((rows, sp, i) => (!isPhone && !isHorizontalScroll && paneLayout === 'two-page' && i % 2 ? rows[rows.length - 1].push(sp) : rows.push([sp]), rows), []).map(row => (
              <div key={row.join('-')} className="panvas-pdf-pages-row">
                {row.map(sourcePage => {
                  const descriptor = pageDescriptors[sourcePage] ?? FALLBACK_DESC;
                  const rotation = pdfPageState.rotations[sourcePage] ?? 0, active = sourcePage === currentPage;
                  const geometry = pdfSurroundingGeometry(descriptor.source, rotation, active && activeSceneReady ? noteSpace : descriptor.noteSpace);
                  const s = viewport.scale, pdfBox = { left: geometry.pdf.x * s, top: geometry.pdf.y * s, width: geometry.pdf.width * s, height: geometry.pdf.height * s };
                  return <div
                    key={sourcePage}
                    ref={el => { if (el) pageElementRefs.current.set(sourcePage, el); else pageElementRefs.current.delete(sourcePage); }}
                    data-pdf-source-page={sourcePage}
                    onPointerDownCapture={e => {
                      if (e.button !== 0) return;
                      if ((e.target as HTMLElement | null)?.closest('[data-text-object-id]')) return;
                      if (isTextSelectable) {
                        if (workspaceViewMode !== 'edit' || toolState.mode !== 'select') return;
                        if (!active || !activeSceneReady || annotationGestureActive.current || notebookEngine.input.navigationGestures.active || isZooming()) return;
                        const point = getActiveCanvasPagePoint(e.clientX, e.clientY);
                        if (point && shouldInterceptPdfTextSelectPointer(point)) {
                          if (activeSelectionMenuRef.current) {
                            customColorPendingRef.current = false;
                            setIsHighlightTrayOpen(false);
                            setTextSelectionMenu(null);
                          }
                          try {
                            const sel = window.getSelection?.();
                            if (sel && !sel.isCollapsed) sel.removeAllRanges();
                          } catch {
                            // Ignore selection clear failures.
                          }
                          e.preventDefault();
                          e.stopPropagation();
                          e.currentTarget.removeAttribute('data-anno-hover-cursor');
                          e.currentTarget.style.removeProperty('cursor');
                          beginPdfAnnoDragBridge();
                          notebookEngine.input.routeOverlayPointerDown(e.nativeEvent);
                          return;
                        }
                        if (
                          notebookEngine.selection.getSelectedElements().length > 0
                          && !(e.target as HTMLElement | null)?.closest('.panvas-pdf-link-anchor')
                        ) {
                          notebookEngine.selection.clearSelection();
                        }
                        return;
                      }
                      if (active || annotationGestureActive.current || notebookEngine.input.navigationGestures.active || isZooming()) return;
                      if (e.pointerType === 'touch' && toolState.mode === 'hand') return;
                      flushSync(() => activatePage(sourcePage));
                      notebookEngine.input.routeOverlayPointerDown(e.nativeEvent);
                    }}
                    onPointerMove={e => {
                      if (!isTextSelectable || workspaceViewMode !== 'edit' || toolState.mode !== 'select' || !active || !activeSceneReady || annoDraggingRef.current) {
                        if (e.currentTarget.hasAttribute('data-anno-hover-cursor')) {
                          e.currentTarget.removeAttribute('data-anno-hover-cursor');
                          e.currentTarget.style.removeProperty('cursor');
                        }
                        return;
                      }
                      if (notebookEngine.selection.getSelectedElements().length === 0) {
                        if (e.currentTarget.hasAttribute('data-anno-hover-cursor')) {
                          e.currentTarget.removeAttribute('data-anno-hover-cursor');
                          e.currentTarget.style.removeProperty('cursor');
                        }
                        return;
                      }
                      const point = getActiveCanvasPagePoint(e.clientX, e.clientY);
                      const handleHit = point ? notebookEngine.selection.getHandleAt(point.x, point.y) : null;
                      let nextCursor: string | null = null;
                      if (handleHit) {
                        switch (handleHit.handle) {
                          case 'tl':
                          case 'br':
                            nextCursor = 'nwse-resize';
                            break;
                          case 'tr':
                          case 'bl':
                            nextCursor = 'nesw-resize';
                            break;
                          case 'tc':
                          case 'bc':
                            nextCursor = 'ns-resize';
                            break;
                          case 'ml':
                          case 'mr':
                            nextCursor = 'ew-resize';
                            break;
                          case 'rotate':
                            nextCursor = 'grab';
                            break;
                        }
                      } else if (point && shouldInterceptPdfTextSelectPointer(point)) {
                        nextCursor = 'move';
                      }
                      if (nextCursor) {
                        e.currentTarget.setAttribute('data-anno-hover-cursor', nextCursor);
                        e.currentTarget.style.cursor = nextCursor;
                      } else if (e.currentTarget.hasAttribute('data-anno-hover-cursor')) {
                        e.currentTarget.removeAttribute('data-anno-hover-cursor');
                        e.currentTarget.style.removeProperty('cursor');
                      }
                    }}
                    onPointerLeave={e => {
                      if (e.currentTarget.hasAttribute('data-anno-hover-cursor')) {
                        e.currentTarget.removeAttribute('data-anno-hover-cursor');
                        e.currentTarget.style.removeProperty('cursor');
                      }
                    }}
                    className={`panvas-pdf-page-card ${active ? 'panvas-pdf-page-card--active' : ''}`}
                    style={{ width: geometry.visual.width * s, height: geometry.visual.height * s, backgroundColor: pageBg }}
                  >
                    <LazyPdfPageContent resident={active || Math.abs(pdfPageState.pageOrder.indexOf(sourcePage) - residentOrderIndex) <= (rasterScale >= 1.1 ? Math.min(pdfResidentRadius, 1) : pdfResidentRadius)}>
                      <div className="panvas-pdf-raster-wrap" style={pdfBox}>
                        <div className="panvas-pdf-raster-scale" style={{ width: geometry.pdf.width * rasterScale, height: geometry.pdf.height * rasterScale, transform: `scale(${s / rasterScale})` }}>
                          <PdfPageRenderer
                            pdfDocument={pdfDocument}
                            pageNumber={sourcePage}
                            scale={rasterScale}
                            rotation={rotation}
                            cacheKey={documentSessionId ?? undefined}
                            onNavigatePage={navigateToPage}
                            interactiveLinks={interactiveLinks}
                            isActivePage={active}
                          />
                        </div>
                      </div>
                      {active && <>
                        <div
                          className="panvas-pdf-anno-wrap"
                          onPointerDown={handleAnnoWrapPointerDown}
                          onPointerUp={handleAnnoWrapPointerUp}
                          style={{
                            width: geometry.visual.width,
                            height: geometry.visual.height,
                            transform: `scale(${s})`,
                            pointerEvents: workspaceViewMode !== 'edit' ? 'none' : undefined,
                          }}
                        >
                          <canvas
                            ref={canvasRef}
                            data-mode={toolState.mode}
                            className="panvas-colored-content panvas-layer-canvas-decoration panvas-pdf-anno-canvas"
                            style={{
                              cursor: resolveDocumentToolCursor(toolState),
                              visibility: activeSceneReady ? 'visible' : 'hidden',
                              pointerEvents: workspaceViewMode !== 'edit' ? 'none' : undefined,
                            }}
                          />
                        </div>
                        {activeSceneReady && (() => {
                          const zMap = new Map<string, number>();
                          const layers = notebookEngine.layers.getLayers();
                          const canvasObjs = [
                            ...notebookEngine.images.getImages(),
                            ...notebookEngine.drawing.getStrokes(),
                            ...notebookEngine.shapes.getShapes(),
                          ];
                          const visibleTexts = textObjects.filter(o => notebookEngine.layers.isVisible(o.layerId));
                          for (let li = 0; li < layers.length; li += 1) {
                            const layer = layers[li];
                            const computed = computeLayerZBands(
                              layer.id,
                              li,
                              canvasObjs,
                              visibleTexts,
                            );
                            for (const [id, z] of computed.textZIndices.entries()) {
                              zMap.set(id, z);
                            }
                          }
                          void layerRevision;
                          return visibleTexts.map(obj => (
                            <FloatingTextEditor
                              key={obj.id}
                              object={obj}
                              engine={notebookEngine}
                              scale={s}
                              zIndex={zMap.get(obj.id)}
                              pdfPlacement={{ rotation, sourceDimensions: geometry.sheet, sourceOffset: geometry.offset }}
                              toolMode={notebookEngine.layers.isEditable(obj.layerId) ? toolState.mode : 'hand'}
                              onFocus={handlePrimaryEditorFocus}
                              onBlur={() => {}}
                              onEditMathObject={openEditMathObject}
                            />
                          ));
                        })()}
                      </>}
                      <PdfStaticAnnotationLayer drawing={descriptor.drawing} geometry={geometry} rotation={rotation} scale={s} rasterScale={rasterScale} sourcePage={sourcePage} decodedSource={notebookEngine.images} onImagesReady={registerStaticImages} hidden={active && activeSceneReady} />
                    </LazyPdfPageContent>
                    {geometry.noteSpace.top + geometry.noteSpace.right + geometry.noteSpace.bottom + geometry.noteSpace.left > 0 && <div className="panvas-pdf-note-frame" style={pdfBox} />}
                  </div>;
                })}
              </div>
            ))}
          </div>
        </div>

        {((useToolDock && isSidebarOpen) || (useOverlaySidebar && isSidebarOpen)) && notPresent && (
          <button type="button" className="panvas-pdf-sidebar-backdrop" data-open="true" aria-label="Close PDF thumbnails" onClick={() => setIsSidebarOpen(false)} />
        )}

        <div
          ref={chromeLayerRef}
          className="panvas-layer-toolbar panvas-pdf-chrome-layer"
          style={{
            left: isFocus ? 148 : (!useOverlaySidebar && isSidebarOpen && notPresent ? pdfSidebarWidth : 0),
            right: (desktopInspectorDocked ? inspectorWidth : 0) + (isFocus && needsWindowsCaptionClearance ? 156 : 0),
          }}
        >
          {useOverlaySidebar && notPresent && (
            <div ref={sidebarRef} data-open={isSidebarOpen ? 'true' : 'false'} aria-hidden={!isSidebarOpen} className={`panvas-pdf-sidebar panvas-floating-surface ${isPhone ? 'panvas-mobile-sheet panvas-overlay' : ''}`}>
              <PdfThumbnailSidebar
                pdfDocument={pdfDocument}
                numPages={numPages}
                currentPage={visiblePage}
                onPageChange={sp => { navigateToPage(sp); setIsSidebarOpen(false); }}
                isSidebarOpen={isSidebarOpen}
                setIsSidebarOpen={setIsSidebarOpen}
                engine={notebookEngine}
                documentId={documentSessionId ?? undefined}
                pageOrder={pdfPageState.pageOrder}
                rotations={pdfPageState.rotations}
                onRotatePage={handleRotatePage}
                onExtractPage={handleExtractPage}
                onMovePage={handleMovePage}
                onReorderPage={handleMovePage}
                onInsertBlankPage={handleInsertBlankPage}
                onInsertPdfFile={handleInsertPdfFile}
                onDuplicatePage={handleDuplicatePage}
                onDeletePage={handleDeletePage}
                isEditingPages={isEditingPages}
              />
            </div>
          )}

          {!useToolDock && !isSidebarOpen && notPresent && !isFocus && (
            <div className="panvas-pdf-reopen-host">
              <button type="button" onClick={() => setIsSidebarOpen(true)} className="panvas-floating-surface panvas-pdf-reopen-btn" aria-label="Open Sidebar"><PanelLeftOpen size={18} /></button>
            </div>
          )}

          {!useToolDock && notPresent && (
            <div ref={pdfTopCenterRef} className="panvas-pdf-top-center">
              {workspaceViewMode === 'edit' && (
                <div className="panvas-pdf-top-toolbar-host">
                  <NotebookFloatingToolbar
                    engine={notebookEngine}
                    editor={activeEditor}
                    saveKey={ownerId}
                    workspaceId={workspace?.id}
                    surfaceKind="pdf"
                    pdfSelectionMode={pdfSelectMode}
                    onPdfSelectionModeChange={setPdfSelectMode}
                    onConvertHandwriting={convertHandwritingToText}
                    onConvertHandwritingToMath={convertHandwritingToMath}
                    onTidyHandwriting={tidyHandwriting}
                    fullscreenToolOnly={isFocus}
                    availableWidth={isFocus ? (pdfTopCenterWidth === null ? null : Math.max(0, pdfTopCenterWidth - 48)) : undefined}
                  />
                </div>
              )}
              {undoSnapshot && (
                <div className="mt-2 pointer-events-auto" role="status" aria-live="polite">
                  <div className="panvas-pdf-undo-banner">
                    <span className="truncate max-w-[240px]">{undoSnapshot.description}</span>
                    <button
                      type="button"
                      disabled={isEditingPages}
                      onClick={() => void handleUndoPdfPageEdit()}
                      className="panvas-pdf-undo-action"
                      aria-label="Undo PDF page edit"
                    >
                      <RotateCcw size={12} />
                      <span>Undo</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setUndoSnapshot(null)}
                      className="panvas-pdf-mini-btn"
                      aria-label="Dismiss undo notice"
                    >
                      <X size={12} />
                    </button>
                  </div>
                </div>
              )}
              {resumedBannerPage !== null && !undoSnapshot && (
                <div className="mt-2 pointer-events-auto" role="status" aria-live="polite" data-testid="pdf-resumed-page-banner">
                  <div className="panvas-pdf-undo-banner">
                    <span>Resumed · Page {resumedBannerPage}</span>
                  </div>
                </div>
              )}
            </div>
          )}

          {!useToolDock && notPresent && (
            <div className="panvas-pdf-top-right">
              <div
                className="panvas-workspace-controls panvas-floating-surface panvas-pdf-reader-pill"
                style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
                role="toolbar"
                aria-label="PDF reader actions"
              >
                {isFocus && numPages > 0 && (
                  <>
                    {isFullscreenPageEditing ? (
                      <form
                        className="inline-flex items-center gap-1 px-1.5"
                        onSubmit={(e) => {
                          e.preventDefault();
                          const parsed = Number.parseInt(fullscreenPageDraft.trim(), 10);
                          if (Number.isFinite(parsed)) {
                            goToOrderPage(Math.max(1, Math.min(numPages, parsed)));
                          }
                          setIsFullscreenPageEditing(false);
                        }}
                      >
                        <input
                          type="text"
                          inputMode="numeric"
                          autoFocus
                          value={fullscreenPageDraft}
                          data-testid="pdf-fullscreen-page-jump-input"
                          aria-label="Jump to page"
                          onChange={(e) => setFullscreenPageDraft(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Escape') {
                              e.stopPropagation();
                              setIsFullscreenPageEditing(false);
                            }
                          }}
                          onBlur={() => {
                            const parsed = Number.parseInt(fullscreenPageDraft.trim(), 10);
                            if (Number.isFinite(parsed)) {
                              goToOrderPage(Math.max(1, Math.min(numPages, parsed)));
                            }
                            setIsFullscreenPageEditing(false);
                          }}
                          className="w-10 rounded-md border border-panvas-border-default bg-panvas-bg-primary px-1 py-0.5 text-center text-xs tabular-nums text-panvas-text-primary focus-ring"
                        />
                        <span className="text-xs tabular-nums text-panvas-text-tertiary">/ {numPages}</span>
                      </form>
                    ) : (
                      <button
                        type="button"
                        data-testid="pdf-fullscreen-page-jump"
                        onClick={() => {
                          setFullscreenPageDraft(String(currentOrderIndex + 1));
                          setIsFullscreenPageEditing(true);
                        }}
                        className="inline-flex h-8 items-center rounded-lg px-2 text-xs font-medium tabular-nums text-panvas-text-secondary hover:bg-panvas-bg-hover hover:text-panvas-text-primary transition-colors focus-ring"
                        title="Jump to page"
                        aria-label={`Page ${currentOrderIndex + 1} of ${numPages}, click to jump`}
                      >
                        {currentOrderIndex + 1} / {numPages}
                      </button>
                    )}
                    <span className="panvas-pdf-divider my-0 mx-0.5" aria-hidden="true" />
                  </>
                )}
                <button
                  type="button"
                  data-testid="pdf-scroll-direction-toggle"
                  onClick={toggleScrollDirection}
                  aria-pressed={isHorizontalScroll}
                  className={`${iconButtonClass} ${isHorizontalScroll ? 'panvas-pdf-btn--active' : ''}`}
                  title={isHorizontalScroll ? 'Horizontal scrolling (click for vertical)' : 'Vertical scrolling (click for horizontal)'}
                  aria-label={isHorizontalScroll ? 'Switch to vertical scrolling' : 'Switch to horizontal scrolling'}
                >
                  {isHorizontalScroll ? <ArrowLeftRight size={15} /> : <ArrowUpDown size={15} />}
                </button>
                <button
                  type="button"
                  onClick={togglePropertiesPanel}
                  aria-pressed={isPropertiesPanelOpen}
                  className={`${iconButtonClass} ${isPropertiesPanelOpen ? 'panvas-pdf-btn--active' : ''}`}
                  title="Page & view"
                  aria-label="Open page and view inspector"
                >
                  <PanelRight size={15} />
                </button>
                <button
                  type="button"
                  data-testid={isFocus ? 'exit-fullscreen-pill' : 'pdf-top-fullscreen-toggle'}
                  onClick={handleToggleFullscreen}
                  className={`${iconButtonClass} active:scale-[0.97]`}
                  title={isFocus ? 'Exit Fullscreen (Esc)' : 'Enter Full Page View'}
                  aria-label={isFocus ? 'Exit Fullscreen' : 'Enter Full Page View'}
                >
                  {isFocus ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {showDesktopFooter && (
        <footer className={`panvas-pdf-footer ${isBottomNavCollapsed ? 'panvas-pdf-footer--collapsed' : ''} ${desktopInspectorDocked ? 'panvas-pdf-footer--inspector-open' : ''}`} aria-label="PDF reader status and controls">
          {isBottomNavCollapsed ? (
            <div className="panvas-pdf-footer-collapsed-row">
              <span className="text-panvas-text-tertiary">Page {currentOrderIndex + 1} / {numPages} · {Math.round(viewport.scale * 100)}%</span>
              <button type="button" onClick={() => setIsBottomNavCollapsed(false)} className="panvas-pdf-pill-btn" aria-expanded={false} aria-label="Expand PDF controls"><ChevronUp size={14} /><span>Controls</span></button>
            </div>
          ) : (
            renderBottomNav()
          )}
        </footer>
      )}

      {useToolDock && workspaceViewMode === 'edit' && (
        <div className="panvas-mobile-tool-dock">
          <NotebookFloatingToolbar
            engine={notebookEngine}
            editor={activeEditor}
            saveKey={ownerId}
            workspaceId={workspace?.id}
            surfaceKind="pdf"
            pdfSelectionMode={pdfSelectMode}
            onPdfSelectionModeChange={setPdfSelectMode}
            onConvertHandwriting={convertHandwritingToText}
            onConvertHandwritingToMath={convertHandwritingToMath}
            onTidyHandwriting={tidyHandwriting}
            holdDockVisible={mobileControlsOpen || isPropertiesPanelOpen}
            overflowActions={<>
              <NotebookWorkspaceControls focusOnly embedded showLabel />
              <button type="button" className="panvas-pdf-sheet-action" aria-label="PDF pages" onClick={toggleSidebar}><PanelLeftOpen size={18} />PDF pages</button>
              <button type="button" className="panvas-pdf-sheet-action" aria-label="PDF page controls" onClick={() => setMobileControlsOpen(true)}><BookOpen size={18} />Page {currentOrderIndex + 1} of {numPages} · Zoom and export</button>
              {page?.pdfDataId && <button type="button" className="panvas-pdf-sheet-action" aria-label="Edit PDF Content" onClick={() => void handleOpenContentEditor()}><Pencil size={18} />Edit PDF</button>}
              {page?.pdfDataId && <button type="button" className="panvas-pdf-sheet-action" aria-label="Open PDF Tools" onClick={() => void handleOpenPdfStudio()}><Wrench size={18} />PDF Tools</button>}
              {page?.pdfDataId && canConvertToNotebook && <button type="button" className="panvas-pdf-sheet-action" aria-label="Convert to Editable Notebook" onClick={() => setConvertModalOpen(true)}><FileEdit size={18} />Convert to Notebook</button>}
              <button type="button" className="panvas-pdf-sheet-action" aria-label="Fit PDF width" onClick={handleFitWidth}><Maximize2 size={18} />Fit width</button>
              <button type="button" className="panvas-pdf-sheet-action" aria-label="Fit PDF page" onClick={handleFitPage}><Scan size={18} />Fit page</button>
              <button type="button" className="panvas-pdf-sheet-action" aria-label="Open page and view inspector" onClick={togglePropertiesPanel}><PanelRight size={18} />Page and view</button>
            </>}
            pageUtilities={renderPageUtils(true, true)}
          />
        </div>
      )}
      {/* Floating Text-Selection Highlight Popover & Right-Click Highlight Context Menu */}
      {textSelectionMenu && (
        <PdfTextSelectionMenu
          menuRef={selectionMenuRef}
          mode={textSelectionMenu.mode}
          x={textSelectionMenu.x}
          y={textSelectionMenu.y}
          activeColor={highlightColor}
          recentColors={recentHighlightColors}
          isTrayOpen={isHighlightTrayOpen}
          customColorInputRef={customColorInputRef}
          onToggleTray={() => setIsHighlightTrayOpen(open => !open)}
          onSelectColor={(hex) => applyTextSelectionHighlight(textSelectionMenu.payload, hex)}
          onCustomColorInput={() => { customColorPendingRef.current = true; }}
          onCopy={() => copySelectedPdfText(textSelectionMenu.payload.text)}
          onDismiss={() => {
            customColorPendingRef.current = false;
            setIsHighlightTrayOpen(false);
            setTextSelectionMenu(null);
            try { window.getSelection()?.removeAllRanges(); } catch {}
          }}
        />
      )}

      {contextMenu.isOpen && (
        <NotebookContextMenu
          state={contextMenu}
          engine={notebookEngine}
          onClose={() => setContextMenu(prev => ({ ...prev, isOpen: false }))}
          onCommand={(cmd) => void executePdfCommand(cmd)}
        />
      )}

      {conversionBarState.open && (
        <Suspense fallback={null}>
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
          />
        </Suspense>
      )}

      {isHandwritingDialogOpen && (
        <Suspense fallback={null}>
          <HandwritingConversionDialog
            open={isHandwritingDialogOpen}
            strokes={handwritingStrokes}
            initialPreferences={notebookEngine.handwriting.getPreferences()}
            onCancel={closeHandwritingDialog}
            onConfirm={confirmHandwritingConversion}
          />
        </Suspense>
      )}

      {isPropertiesPanelOpen && notPresent && (
        <WorkspaceViewInspectorPanel onClose={togglePropertiesPanel}>
          <PdfNoteSpaceControl
            engine={notebookEngine}
            totalPages={numPages}
            syncAllPages={syncResearchSpaceAllPages}
            onToggleSyncAllPages={handleToggleSyncResearchSpaceAllPages}
            onApplyToAllPages={handleApplyResearchSpaceToAllPages}
          />
        </WorkspaceViewInspectorPanel>
      )}
      {!notPresent && <PresentationOverlay />}
      {convertModalOpen && page?.pdfDataId && proFeatures?.ConvertPdfToNotebookModalComponent && (
        <proFeatures.ConvertPdfToNotebookModalComponent
          open={convertModalOpen}
          onClose={() => setConvertModalOpen(false)}
          pdfDataId={page.pdfDataId}
          pdfTitle={page.title}
          totalPages={numPages}
          sourcePageId={page.id}
          sourceNotebookId={notebook?.id}
          sourceWorkspaceId={workspace?.id}
          onOpenConvertedNotebook={res => void handleOpenConvertedNotebook(res)}
        />
      )}
      {contentEditorModal.open && (
        <Suspense fallback={null}>
          <LazyPdfContentEditorModal
            open={contentEditorModal.open}
            onClose={() => setContentEditorModal({ open: false, bytes: null })}
            pdfBytes={contentEditorModal.bytes}
            fileName={page?.title ?? 'document.pdf'}
            initialPage={currentPage}
            workspaceId={workspace?.id}
            notebookId={notebook?.id}
            sectionId={page?.sectionId}
            ownerPageId={page?.id}
            pdfDataId={page?.pdfDataId}
            onPdfBytesSaved={handleStudioPdfUpdated}
          />
        </Suspense>
      )}
      {pdfStudioModal.open && (
        <Suspense fallback={null}>
          <LazyPdfStudioModal
            open={pdfStudioModal.open}
            onClose={() => setPdfStudioModal({ open: false, bytes: null })}
            initialTool="merge"
            initialPage={currentPage}
            pdfBytes={pdfStudioModal.bytes}
            fileName={page?.title ?? 'document.pdf'}
            workspaceId={workspace?.id}
            notebookId={notebook?.id}
            sectionId={page?.sectionId}
            ownerPageId={page?.id}
            pdfDataId={page?.pdfDataId}
            pageState={pdfPageState}
            onActivePdfUpdated={handleStudioPdfUpdated}
          />
        </Suspense>
      )}
    </main>
  );
}

function LazyPdfPageContent({ resident, children }: { resident: boolean; children: React.ReactNode }) {
  return <div className="absolute inset-0">{resident ? children : null}</div>;
}

export interface BottomNavigationProps {
  page: number;
  totalPages: number;
  onPageChange: (page: number) => void;
  engine: NotebookEngine;
  zoom: number;
  onZoom: (zoom: number) => void;
  onFitWidth?: () => void;
  onFitPage?: () => void;
  onExport: () => void;
  isExporting: boolean;
  onConvertToNotebook?: () => void;
  onEditContent?: () => void;
  onOpenPdfTools?: () => void;
  documentId?: string | null;
  currentPage?: number;
  workspaceId?: string | null;
  onToggleBookmark?: () => void;
  onCollapse?: () => void;
  scrollDirection?: 'vertical' | 'horizontal';
  onToggleScrollDirection?: () => void;
  variant?: 'footer' | 'sheet';
  containerWidth?: number;
}

export function BottomNavigation({
  page, totalPages, onPageChange, engine, zoom, onZoom, onFitWidth, onFitPage, onExport, isExporting,
  onConvertToNotebook, onEditContent, onOpenPdfTools, documentId, currentPage, workspaceId, onToggleBookmark, onCollapse, scrollDirection = 'vertical', onToggleScrollDirection, variant = 'footer',
  containerWidth,
}: BottomNavigationProps) {
  const total = totalPages > 0 ? totalPages : 1;
  const zoomPercent = Math.round(zoom * 100);
  const [pageDraft, setPageDraft] = useState(String(page));
  const [toolsOpen, setToolsOpen] = useState(false);
  const toolsRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setPageDraft(String(page));
  }, [page]);

  useEffect(() => {
    if (!toolsOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (toolsRef.current && !toolsRef.current.contains(e.target as Node)) setToolsOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setToolsOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [toolsOpen]);

  const commitPageDraft = () => {
    const p = Number.parseInt(pageDraft.trim(), 10), clamped = Number.isFinite(p) ? Math.max(1, Math.min(total, p)) : page;
    setPageDraft(String(clamped));
    if (clamped !== page) onPageChange(clamped);
  };

  // Subscribed, not a bare render-time read. `engine.tools.getState()` on its own gives the
  // value at first paint and never updates: this button showed a stale highlight, and its
  // toggle then computed the wrong target mode from it.
  const isHandTool = useToolState(engine).mode === 'hand';

  // Active page to check for bookmark: prefer explicit currentPage prop, fallback to page (1-based order)
  const activeBookmarkPage = currentPage ?? page;
  const isBookmarked = useBookmarkStore(s => (documentId ? s.isBookmarked(documentId, activeBookmarkPage) : false));

  const handleToggle = onToggleBookmark ?? (() => {
    if (documentId) void togglePdfPageBookmark(engine, documentId, activeBookmarkPage, workspaceId);
  });

  // Strictly container-width driven tiers so opening Sidebar + Page & view never clips controls.
  const effectiveWidth = variant === 'sheet'
    ? 1024
    : (containerWidth && containerWidth > 0 ? containerWidth : 1024);
  const isNarrow = variant === 'footer' && effectiveWidth < 560;
  const isCompactLabels = variant === 'footer' && effectiveWidth < 860;

  return (
    <div
      className={`panvas-pdf-footer-nav ${variant === 'sheet' ? 'panvas-pdf-footer-nav--sheet' : ''}`}
      role="toolbar"
      aria-label="PDF page controls"
      data-footer-tier={isNarrow ? 'narrow' : isCompactLabels ? 'medium' : 'wide'}
    >
      <div className="panvas-pdf-footer-cluster" role="group" aria-label="Page navigation">
        <button type="button" onClick={() => onPageChange(Math.max(1, page - 1))} disabled={page <= 1} className={iconButtonClass} aria-label="Previous page" title="Previous page"><ChevronLeft size={15} /></button>
        <div className="panvas-pdf-page-jump">
          <input
            type="text"
            inputMode="numeric"
            value={pageDraft}
            onChange={e => setPageDraft(e.target.value)}
            onBlur={commitPageDraft}
            onKeyDown={e => {
              if (e.key === 'Enter') e.currentTarget.blur();
              else if (e.key === 'Escape') { setPageDraft(String(page)); e.currentTarget.blur(); }
            }}
            className="panvas-pdf-page-input"
            aria-label="Jump to page"
          />
          <span className="whitespace-nowrap">/ {total}</span>
        </div>
        <button type="button" onClick={() => onPageChange(Math.min(total, page + 1))} disabled={page >= total} className={iconButtonClass} aria-label="Next page" title="Next page"><ChevronRight size={15} /></button>
      </div>

      <div className="panvas-pdf-footer-cluster" role="group" aria-label="Zoom">
        <button type="button" onClick={() => onZoom(zoom - 0.25)} className={iconButtonClass} aria-label="Zoom out" title="Zoom out"><Minus size={15} /></button>
        <button type="button" onClick={() => onZoom(1)} className="panvas-pdf-pill-btn" aria-label="Reset zoom to 100%" title="Reset zoom to 100%">{zoomPercent}%</button>
        <button type="button" onClick={() => onZoom(zoom + 0.25)} className={iconButtonClass} aria-label="Zoom in" title="Zoom in"><Plus size={15} /></button>
        {!isNarrow && onFitWidth && (
          <>
            <span className="panvas-pdf-divider" aria-hidden="true" />
            <button
              type="button"
              onClick={onFitWidth}
              className={isCompactLabels ? iconButtonClass : 'panvas-pdf-pill-btn'}
              aria-label="Fit PDF width"
              title="Fit PDF width"
            >
              <Maximize2 size={13} />
              {!isCompactLabels && <span>Fit width</span>}
            </button>
          </>
        )}
        {!isNarrow && onFitPage && (
          <button
            type="button"
            onClick={onFitPage}
            className={isCompactLabels ? iconButtonClass : 'panvas-pdf-pill-btn'}
            aria-label="Fit PDF page"
            title="Fit PDF page"
          >
            <Scan size={13} />
            {!isCompactLabels && <span>Fit page</span>}
          </button>
        )}
      </div>

      <div className="panvas-pdf-footer-cluster" role="group" aria-label="PDF utilities">
        {!isNarrow && (
          <button
            type="button"
            onClick={() => engine.tools.setMode(isHandTool ? 'select' : 'hand')}
            aria-pressed={isHandTool}
            className={`${iconButtonClass} ${isHandTool ? 'panvas-pdf-btn--active' : ''}`}
            aria-label="Pan Tool"
            title="Pan Tool"
          >
            <Hand size={15} />
          </button>
        )}
        <button
          type="button"
          onClick={handleToggle}
          className={`${iconButtonClass} ${isBookmarked ? 'text-panvas-accent-blue panvas-pdf-btn--active' : ''}`}
          title={isBookmarked ? 'Remove bookmark' : 'Bookmark this page'}
          aria-label={isBookmarked ? 'Remove bookmark' : 'Bookmark this page'}
          aria-pressed={isBookmarked}
          data-testid="pdf-bookmark-toggle-button"
        >
          <Bookmark size={15} className={isBookmarked ? 'text-panvas-accent-blue fill-current' : ''} />
        </button>

        {variant === 'sheet' ? (
          <>
            {onEditContent && (
              <button type="button" onClick={onEditContent} className="panvas-pdf-pill-btn" aria-label="Edit PDF Content">
                <Pencil size={13} /><span>Edit PDF</span>
              </button>
            )}
            {onOpenPdfTools && (
              <button type="button" onClick={onOpenPdfTools} className="panvas-pdf-pill-btn" aria-label="Open PDF Tools">
                <Wrench size={13} /><span>PDF Tools</span>
              </button>
            )}
            {onConvertToNotebook && (
              <button type="button" onClick={onConvertToNotebook} className="panvas-pdf-pill-btn" aria-label="Convert to Editable Notebook">
                <FileEdit size={14} /><span>Convert to Notebook</span>
              </button>
            )}
            <button type="button" onClick={onExport} disabled={isExporting} className="panvas-pdf-pill-btn" aria-label="Export annotated PDF">
              <Download size={14} /><span>Export</span>
            </button>
          </>
        ) : (
          <div ref={toolsRef} className="panvas-pdf-more-wrap">
            <button
              type="button"
              data-testid="pdf-bottom-tools-button"
              onClick={() => setToolsOpen(v => !v)}
              aria-expanded={toolsOpen}
              aria-haspopup="menu"
              aria-label="PDF document tools"
              title="PDF document tools"
              className={`${isNarrow ? iconButtonClass : 'panvas-pdf-pill-btn'} ${toolsOpen ? 'panvas-pdf-btn--active' : ''}`}
            >
              {isNarrow ? (
                <MoreHorizontal size={15} />
              ) : (
                <>
                  <Wrench size={13} aria-hidden="true" />
                  <span>Tools</span>
                  <ChevronDown size={12} aria-hidden="true" />
                </>
              )}
            </button>
            {toolsOpen && (
              <div role="menu" data-testid="pdf-tools-menu" aria-label="PDF document tools" className="panvas-pdf-more-menu panvas-pdf-tools-menu">
                {isNarrow && (
                  <>
                    {onFitWidth && (
                      <button type="button" role="menuitem" onClick={() => { setToolsOpen(false); onFitWidth(); }} className="panvas-pdf-more-item">
                        <Maximize2 size={14} className="shrink-0 text-panvas-text-secondary" /><span>Fit width</span>
                      </button>
                    )}
                    {onFitPage && (
                      <button type="button" role="menuitem" onClick={() => { setToolsOpen(false); onFitPage(); }} className="panvas-pdf-more-item">
                        <Scan size={14} className="shrink-0 text-panvas-text-secondary" /><span>Fit page</span>
                      </button>
                    )}
                    {onToggleScrollDirection && (
                      <button type="button" role="menuitem" onClick={() => { setToolsOpen(false); onToggleScrollDirection(); }} className="panvas-pdf-more-item">
                        {scrollDirection === 'horizontal' ? <ArrowUpDown size={14} className="shrink-0 text-panvas-text-secondary" /> : <ArrowLeftRight size={14} className="shrink-0 text-panvas-text-secondary" />}
                        <span>{scrollDirection === 'horizontal' ? 'Vertical Scrolling' : 'Horizontal Scrolling'}</span>
                      </button>
                    )}
                    <button type="button" role="menuitem" onClick={() => { setToolsOpen(false); engine.tools.setMode(isHandTool ? 'select' : 'hand'); }} className="panvas-pdf-more-item">
                      <Hand size={14} className="shrink-0 text-panvas-text-secondary" /><span>{isHandTool ? 'Switch to Select tool' : 'Pan Tool'}</span>
                    </button>
                    <div className="panvas-pdf-menu-sep" role="separator" />
                  </>
                )}
                {onEditContent && (
                  <button
                    type="button"
                    role="menuitem"
                    data-testid="pdf-tools-edit-content"
                    aria-label="Edit PDF Content"
                    onClick={() => { setToolsOpen(false); onEditContent(); }}
                    className="panvas-pdf-more-item panvas-pdf-tools-item"
                  >
                    <Pencil size={14} className="shrink-0 text-panvas-text-secondary" />
                    <span className="panvas-pdf-tools-item-copy">
                      <span className="panvas-pdf-tools-item-title">Edit PDF</span>
                      <span className="panvas-pdf-tools-item-desc">Modify text, images &amp; forms</span>
                    </span>
                  </button>
                )}
                {onOpenPdfTools && (
                  <button
                    type="button"
                    role="menuitem"
                    data-testid="pdf-tools-studio"
                    aria-label="Open PDF Tools"
                    onClick={() => { setToolsOpen(false); onOpenPdfTools(); }}
                    className="panvas-pdf-more-item panvas-pdf-tools-item"
                  >
                    <Wrench size={14} className="shrink-0 text-panvas-text-secondary" />
                    <span className="panvas-pdf-tools-item-copy">
                      <span className="panvas-pdf-tools-item-title">PDF Tools</span>
                      <span className="panvas-pdf-tools-item-desc">Merge, split, compress &amp; watermark</span>
                    </span>
                  </button>
                )}
                {onConvertToNotebook && (
                  <button
                    type="button"
                    role="menuitem"
                    data-testid="pdf-tools-convert-notebook"
                    aria-label="Convert to Editable Notebook"
                    onClick={() => { setToolsOpen(false); onConvertToNotebook(); }}
                    className="panvas-pdf-more-item panvas-pdf-tools-item"
                  >
                    <FileEdit size={14} className="shrink-0 text-panvas-text-secondary" />
                    <span className="panvas-pdf-tools-item-copy">
                      <span className="panvas-pdf-tools-item-title">Convert to Notebook</span>
                      <span className="panvas-pdf-tools-item-desc">Create editable notebook pages</span>
                    </span>
                  </button>
                )}
                <button
                  type="button"
                  role="menuitem"
                  data-testid="pdf-tools-export"
                  aria-label="Export annotated PDF"
                  disabled={isExporting}
                  onClick={() => { setToolsOpen(false); onExport(); }}
                  className="panvas-pdf-more-item panvas-pdf-tools-item"
                >
                  <Download size={14} className="shrink-0 text-panvas-text-secondary" />
                  <span className="panvas-pdf-tools-item-copy">
                    <span className="panvas-pdf-tools-item-title">Export</span>
                    <span className="panvas-pdf-tools-item-desc">Save PDF with ink &amp; highlights</span>
                  </span>
                </button>
                {isNarrow && onCollapse && (
                  <>
                    <div className="panvas-pdf-menu-sep" role="separator" />
                    <button type="button" role="menuitem" onClick={() => { setToolsOpen(false); onCollapse(); }} className="panvas-pdf-more-item">
                      <ChevronDown size={14} className="shrink-0 text-panvas-text-secondary" /><span>Collapse controls</span>
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        )}

        {!isNarrow && onCollapse && (
          <>
            <span className="panvas-pdf-divider" aria-hidden="true" />
            <button type="button" onClick={onCollapse} aria-expanded className={iconButtonClass} aria-label="Collapse PDF controls" title="Collapse PDF controls"><ChevronDown size={14} /></button>
          </>
        )}
      </div>
    </div>
  );
}

/** A page-local command for the currently active source page, with optional apply-to-all & live sync. */
function PdfNoteSpaceControl({
  engine,
  totalPages,
  syncAllPages,
  onToggleSyncAllPages,
  onApplyToAllPages,
}: {
  engine: NotebookEngine;
  totalPages: number;
  syncAllPages: boolean;
  onToggleSyncAllPages: (enabled: boolean) => void;
  onApplyToAllPages: (noteSpace: PageNoteSpace, options?: { silent?: boolean }) => Promise<void> | void;
}) {
  const [properties, setProperties] = useState(engine.getProperties());
  const syncAllRef = useRef(syncAllPages);
  const applyAllRef = useRef(onApplyToAllPages);
  syncAllRef.current = syncAllPages;
  applyAllRef.current = onApplyToAllPages;
  useEffect(() => { setProperties(engine.getProperties()); return engine.onPropertiesChange(setProperties); }, [engine]);
  const update = (u: Partial<typeof properties>) => {
    const b = engine.getProperties();
    const next = { ...b, ...u };
    engine.history.push({
      description: 'Change PDF research space',
      execute: () => {
        engine.setProperties(next);
        if (syncAllRef.current) {
          void applyAllRef.current(resolvePageNoteSpace(next), { silent: true });
        }
      },
      undo: () => {
        engine.setProperties(b);
        if (syncAllRef.current) {
          void applyAllRef.current(resolvePageNoteSpace(b), { silent: true });
        }
      },
    });
  };
  return (
    <NoteSpaceControl
      properties={properties}
      onChange={update}
      totalPages={totalPages}
      syncAllPages={syncAllPages}
      onToggleSyncAllPages={onToggleSyncAllPages}
      onApplyToAllPages={noteSpace => onApplyToAllPages(noteSpace)}
    />
  );
}

export interface PdfTextSelectionMenuProps {
  menuRef?: React.RefObject<HTMLDivElement>;
  mode: 'popover' | 'context';
  x: number;
  y: number;
  activeColor: string;
  recentColors: ReadonlyArray<string>;
  isTrayOpen: boolean;
  customColorInputRef?: React.RefObject<HTMLInputElement>;
  onToggleTray: () => void;
  onSelectColor: (hex: string) => void;
  onCustomColorInput?: () => void;
  onCopy: () => void;
  onDismiss: () => void;
}

function PdfHighlightSwatchRow({
  activeColor,
  recentColors,
  customColorInputRef,
  onSelectColor,
  onCustomColorInput,
  role,
}: {
  activeColor: string;
  recentColors: ReadonlyArray<string>;
  customColorInputRef?: React.RefObject<HTMLInputElement>;
  onSelectColor: (hex: string) => void;
  onCustomColorInput?: () => void;
  role?: 'menuitem';
}) {
  const normalizedActive = normalizePdfHighlightHex(activeColor);
  return (
    <div className="flex items-center gap-0.5" role="group" aria-label="Recent highlight colors">
      {recentColors.slice(0, 5).map(hex => {
        const norm = normalizePdfHighlightHex(hex) ?? hex;
        const isActive = normalizedActive === norm;
        const label = getPdfHighlightColorLabel(norm);
        return (
          <button
            key={norm}
            type="button"
            role={role}
            data-testid={`pdf-selection-swatch-${norm.slice(1)}`}
            onMouseDown={e => e.preventDefault()}
            onClick={() => onSelectColor(norm)}
            aria-label={`Highlight ${label}`}
            title={`Highlight ${label}`}
            className={`panvas-pdf-hl-swatch-btn focus-ring ${isActive ? 'panvas-pdf-hl-swatch-btn--active' : ''}`}
          >
            <span className="panvas-pdf-hl-swatch-dot" style={{ backgroundColor: norm }} aria-hidden="true" />
          </button>
        );
      })}
      <label
        title="Custom color"
        aria-label="Custom highlight color"
        data-testid="pdf-selection-custom-color-btn"
        onMouseDown={(e) => {
          if (!(e.target instanceof HTMLInputElement)) e.preventDefault();
        }}
        className="panvas-pdf-hl-swatch-btn relative cursor-pointer text-panvas-text-secondary hover:text-panvas-text-primary focus-within:ring-2 focus-within:ring-panvas-accent-blue"
      >
        <Palette size={13} aria-hidden="true" />
        <input
          ref={customColorInputRef}
          type="color"
          aria-label="Custom highlight color"
          defaultValue={normalizedActive ?? DEFAULT_PDF_HIGHLIGHT_COLOR}
          onInput={onCustomColorInput}
          className="panvas-ink-palette absolute inset-0 h-full w-full cursor-pointer opacity-0"
        />
      </label>
    </div>
  );
}

/**
 * Floating text-selection popover & right-click context menu for PDF reading.
 * Default selection renders Highlight + Copy icon buttons only; clicking Highlight
 * expands the compact 5-color MRU tray with a native custom color palette trigger.
 */
export function PdfTextSelectionMenu({
  menuRef,
  mode,
  x,
  y,
  activeColor,
  recentColors,
  isTrayOpen,
  customColorInputRef,
  onToggleTray,
  onSelectColor,
  onCustomColorInput,
  onCopy,
  onDismiss,
}: PdfTextSelectionMenuProps) {
  const accentColor = normalizePdfHighlightHex(activeColor) ?? DEFAULT_PDF_HIGHLIGHT_COLOR;

  return (
    <div
      ref={menuRef}
      role={mode === 'context' ? 'menu' : 'toolbar'}
      aria-label="Selected PDF text actions"
      data-testid={mode === 'context' ? 'pdf-text-context-menu' : 'pdf-text-selection-popover'}
      style={{ left: x, top: y }}
      className={
        mode === 'context'
          ? 'panvas-pdf-text-context-menu panvas-floating-surface panvas-toolbar-surface panvas-layer-popover fixed z-[10050] w-[232px] rounded-xl border border-panvas-border-default bg-panvas-bg-elevated/98 p-1.5 shadow-floating'
          : 'panvas-pdf-selection-popover panvas-floating-surface panvas-toolbar-surface panvas-layer-popover fixed z-[10050] inline-flex flex-col items-center gap-1 rounded-2xl border border-panvas-border-default bg-panvas-bg-elevated/98 p-1 shadow-floating'
      }
      onMouseDown={(e) => {
        if (!(e.target instanceof HTMLInputElement)) e.preventDefault();
      }}
    >
      {mode === 'popover' ? (
        <>
          <div className="inline-flex items-center gap-0.5">
            <button
              type="button"
              data-testid="pdf-selection-highlight-btn"
              onMouseDown={e => e.preventDefault()}
              onClick={onToggleTray}
              aria-expanded={isTrayOpen}
              aria-pressed={isTrayOpen}
              className={`panvas-pdf-btn h-8 w-8 rounded-xl focus-ring ${isTrayOpen ? 'panvas-pdf-btn--active' : ''}`}
              title="Highlight"
              aria-label="Highlight"
            >
              <span className="flex flex-col items-center justify-center gap-0.5">
                <Highlighter size={14} aria-hidden="true" />
                <span
                  data-testid="pdf-selection-highlight-accent"
                  className="h-[2px] w-3.5 rounded-full"
                  style={{ backgroundColor: accentColor }}
                  aria-hidden="true"
                />
              </span>
            </button>
            <button
              type="button"
              data-testid="pdf-selection-copy-btn"
              onMouseDown={e => e.preventDefault()}
              onClick={onCopy}
              className="panvas-pdf-btn h-8 w-8 rounded-xl focus-ring"
              title="Copy"
              aria-label="Copy"
            >
              <Copy size={14} aria-hidden="true" />
            </button>
          </div>
          {isTrayOpen && (
            <div
              data-testid="pdf-selection-highlight-tray"
              className="flex items-center border-t border-panvas-border-subtle/80 pt-1 px-0.5"
            >
              <PdfHighlightSwatchRow
                activeColor={accentColor}
                recentColors={recentColors}
                customColorInputRef={customColorInputRef}
                onSelectColor={onSelectColor}
                onCustomColorInput={onCustomColorInput}
              />
            </div>
          )}
        </>
      ) : (
        <div className="flex flex-col gap-0.5">
          <button
            type="button"
            role="menuitem"
            data-testid="pdf-context-highlight-btn"
            onClick={() => onSelectColor(accentColor)}
            className="panvas-pdf-more-item"
          >
            <Highlighter size={14} />
            <span className="flex-1">Highlight</span>
            <span className="h-2.5 w-2.5 rounded-full border border-panvas-text-primary/20" style={{ backgroundColor: accentColor }} aria-hidden="true" />
          </button>
          <div className="px-1.5 py-1">
            <PdfHighlightSwatchRow
              activeColor={accentColor}
              recentColors={recentColors}
              customColorInputRef={customColorInputRef}
              onSelectColor={onSelectColor}
              onCustomColorInput={onCustomColorInput}
              role="menuitem"
            />
          </div>
          <div className="my-1 h-px bg-panvas-border-subtle" role="separator" />
          <button
            type="button"
            role="menuitem"
            data-testid="pdf-context-copy-btn"
            onClick={onCopy}
            className="panvas-pdf-more-item"
          >
            <Copy size={14} />
            <span>Copy text</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={onDismiss}
            className="panvas-pdf-more-item text-panvas-text-tertiary"
          >
            <X size={14} />
            <span>Clear selection</span>
          </button>
        </div>
      )}
    </div>
  );
}
