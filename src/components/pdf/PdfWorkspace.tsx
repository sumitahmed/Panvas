import React, { Suspense, lazy, useEffect, useLayoutEffect, useRef, useState, useMemo, useCallback } from 'react';
import { flushSync } from 'react-dom';
import { useLocation } from 'wouter';
import { Bookmark, BookOpen, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Download, FileEdit, Hand, Maximize2, Minus, MoreHorizontal, PanelLeftOpen, PanelRight, Pencil, Plus, RotateCcw, Scan, X } from 'lucide-react';
import '@/styles/pdf-reader.css';
import { PdfThumbnailSidebar } from './PdfThumbnailSidebar';
import { isPdfCancel, PdfPageRenderer } from './PdfPageRenderer';
import { PdfStaticAnnotationLayer } from './PdfStaticAnnotationLayer';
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
import { useBookmarkStore } from '@/stores/bookmarkStore';
import { toggleBookmarkWithHistory } from '@/services/bookmarks/bookmarkHistory';
import { isEventOrSelectionInsideAi, registerActiveSurface } from '@/ai/activeSurfaceRegistry';
import { downscaleCanvasToJpeg, truncateSurfaceText } from '@/ai/surfaceSnapshot';
import { createStickyNote, DEFAULT_STICKY_NOTE_COLOR, isLegacyStickyPlaceholderContent, isStickyNote } from '@/components/notebook/stickyNotes';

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
  const residentCenterRef = useRef(1);
  const hydratingScene = useRef(false);

  const { pdfDocument, numPages, isLoading, error } = usePdfDocument(page?.pdfDataId, pdfRevision);
  const workspaces = useWorkspaceStore(s => s.workspaces), notebooks = useWorkspaceStore(s => s.notebooks), { loadWorkspaceContents, setActiveNotebook, setActiveNotebookSection, setActivePage } = useWorkspaceStore.getState();
  const [location, setLocation] = useLocation();
  const notebookModeLevel = useLayoutStore(s => s.notebookModeLevel), workspaceViewMode = useLayoutStore(s => s.workspaceViewMode), paneLayout = useLayoutStore(s => s.paneLayout), splitFullscreenSnapshot = useLayoutStore(s => s.splitFullscreenSnapshot), isBrowserFullscreen = useLayoutStore(s => s.isBrowserFullscreen), { setWorkspaceViewMode } = useLayoutStore.getState();
  const isFullscreenActive = isAnyWorkspaceFullscreen({
    notebookModeLevel,
    workspaceViewMode,
    splitFullscreenSnapshot,
    isBrowserFullscreen,
  });
  const useToolDock = isPhone || compactTouchViewport;
  const { features: proFeatures } = useProExtensionRegistry();
  const canConvertToNotebook = hasProFeature('pdf-convert') && Boolean(proFeatures?.ConvertPdfToNotebookModalComponent);
  const pdfResidentRadius = resolvePdfResidentRadius({ isCompactViewport: useToolDock, hasTouchInput, lowRam: isLowRamDevice() });
  const isPropertiesPanelOpen = useUIStore(s => s.isPropertiesPanelOpen), { togglePropertiesPanel } = useUIStore.getState();

  const notebook = page ? notebooks.find(item => item.id === page.notebookId) : undefined;
  const workspace = notebook ? workspaces.find(item => item.id === notebook.workspaceId) : undefined;

  // Engine setup
  const notebookEngine = useMemo(() => new NotebookEngine(), []);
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
  const [textObjects, setTextObjects] = useState<TextObject[]>([]);
  const [loadedAnnotationId, setLoadedAnnotationId] = useState<string | null>(null);
  const activeAnnotationId = page ? pdfAnnotationStorageId(page.id, currentPage) : null;
  const activeSceneReady = activeAnnotationId !== null && loadedAnnotationId === activeAnnotationId;
  const [activeEditor, setActiveEditor] = useState<Editor | null>(null);
  const liveRef = useRef<{
    workspaceId: string | null; notebookId: string | null; sectionId: string | null; pageId: string | null;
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

      const drawingData = notebookEngine.getDrawingData(), objects = drawingData.objects ?? [];
      const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
      const notes = new Set<string>();
      let textCount = 0, ssCount = drawingData.version === 1 ? (drawingData.strokes?.length ?? 0) + (drawingData.shapes?.length ?? 0) : 0, imgCount = 0;
      for (const obj of objects) {
        if (obj.type === 'text') {
          textCount++;
          if (isLegacyStickyPlaceholderContent(obj.content)) continue;
          const t = extractTipTapJsonText(obj.content).trim();
          if (t) { notes.add(norm(t)); parts.push(`${isStickyNote(obj) ? '[Sticky note]' : '[Annotation note]'}\n${t}`); }
        } else if (obj.type === 'image') imgCount++;
        else if (drawingData.version !== 1 && (obj.type === 'stroke' || obj.type === 'shape')) ssCount++;
      }
      const edText = meta.editor && !meta.editor.isDestroyed ? meta.editor.getText().trim() : '';
      if (edText && !notes.has(norm(edText))) parts.push(`[Active annotation editor]\n${edText}`);

      const annCount = ssCount + imgCount + textCount;
      const summary = `PDF page ${pageLabel}${annCount > 0 ? ` · ${annCount} annotation${annCount === 1 ? '' : 's'}` : ''}`;

      let imageSnapshot: ReturnType<typeof downscaleCanvasToJpeg> = null;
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
            imageSnapshot = downscaleCanvasToJpeg(outCanvas, maxEdge);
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
  const currentRotation = pdfPageState.rotations[currentPage] ?? 0;
  const currentOrderIndex = Math.max(0, pdfPageState.pageOrder.indexOf(visiblePage));
  const residentOrderIndex = Math.max(0, pdfPageState.pageOrder.indexOf(residentCenter));
  const retainNearbyPages = useCallback((sourcePage: number) => {
    // Keep two pages of slack before sliding the window. Boundary oscillation
    // must not repeatedly evict/rebuild its outer raster and image previews.
    if (Math.abs(pdfPageState.pageOrder.indexOf(sourcePage) - pdfPageState.pageOrder.indexOf(residentCenterRef.current)) <= 2) return;
    residentCenterRef.current = sourcePage;
    setResidentCenter(sourcePage);
  }, [pdfPageState.pageOrder]);
  const currentSource = pageDescriptors[currentPage]?.source ?? sourcePaperDimensions;
  const currentNoteSpace = activeSceneReady ? noteSpace : pageDescriptors[currentPage]?.noteSpace ?? noteSpace;
  const primaryGeometry = useMemo(() => pdfSurroundingGeometry(currentSource, currentRotation, currentNoteSpace), [currentSource, currentRotation, currentNoteSpace]);
  const paperDimensions = primaryGeometry.visual;
  const patchDescriptor = (p: number, patch: Partial<PdfPageDescriptor>) =>
    setPageDescriptors(cur => cur[p] ? { ...cur, [p]: { ...cur[p], ...patch } } : cur);
  useEffect(() => notebookEngine.onPropertiesChange(props => {
    if (hydratingScene.current) return;
    const nextNoteSpace = resolvePageNoteSpace(props);
    setNoteSpace(nextNoteSpace);
    patchDescriptor(currentPage, { noteSpace: nextNoteSpace, drawing: notebookEngine.getDrawingData() });
  }), [currentPage, notebookEngine]);
  useEffect(() => {
    notebookEngine.viewport.setPageCoordinateTransform(currentRotation, primaryGeometry.sheet.width, primaryGeometry.sheet.height, primaryGeometry.offset.x, primaryGeometry.offset.y);
    notebookEngine.drawing.redraw();
  }, [notebookEngine, currentRotation, primaryGeometry]);

  const handlePrimaryEditorFocus = (editor: Editor) => setActiveEditor(editor);

  const containerRef = useRef<HTMLDivElement>(null);
  const documentScrollRef = useRef<HTMLDivElement>(null);
  const pageElementRefs = useRef(new Map<number, HTMLDivElement>());
  const { setZoom: setZoomStable, getScale: getZoomScale, isZooming, captureTouchAnchor } = usePdfViewportZoom(notebookEngine.viewport, documentScrollRef, pageElementRefs, currentPage);
  const commandedPageRef = useRef<number | null>(null);
  const scrollFrameRef = useRef<number | null>(null);
  const sidebarRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [containerSize, setContainerSize] = useState({ width: 0, height: 0 });
  const [sidebarWidth, setSidebarWidth] = useState(0);
  const positionedDocumentRef = useRef<string | null>(null);
  const [isBottomNavCollapsed, setIsBottomNavCollapsed] = useState(false);
  const loadedDrawingPagesRef = useRef<Set<number>>(new Set());
  const geometryReady = numPages > 0 && Boolean(pageDescriptors[currentPage] || Object.keys(pageDescriptors).length > 0);
  

  
  // Sidebar toggle
  const [isSidebarOpen, setIsSidebarOpen] = useState(() => !useToolDock);
  liveRef.current = {
    workspaceId: workspace?.id ?? null, notebookId: notebook?.id ?? null, sectionId: page?.sectionId ?? null,
    pageId: page?.id ?? null, title: page?.title ?? null, editor: activeEditor,
    totalPages: numPages > 0 ? numPages : null, currentPage, visiblePage, pdfDoc: pdfDocument,
    descriptors: pageDescriptors, rotation: currentRotation, geometry: primaryGeometry, isSidebarOpen,
  };
  useEffect(() => { if (useToolDock) setIsSidebarOpen(false); }, [useToolDock]);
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

  useEffect(() => {
    if (workspaceViewMode !== 'edit') {
      notebookEngine.tools.setMode('hand');
      setActiveEditor(null);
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
  useEffect(() => {
    setCurrentPage(1); setVisiblePage(1); residentCenterRef.current = 1; setResidentCenter(1);
    commandedPageRef.current = null; fittedDocumentRef.current = null; positionedDocumentRef.current = null;
    setDimensionsSourceId(undefined); loadedDrawingPagesRef.current.clear(); setPageDescriptors({});
    setUndoSnapshot(null); setConvertModalOpen(false);
  }, [page?.id, page?.pdfDataId]);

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
      const entries = await Promise.all(pages.map(async sourcePage => {
        const pdfPage = await pdfDocument.getPage(sourcePage);
        const vp = pdfPage.getViewport({ scale: 1 });
        try { pdfPage.cleanup(); } catch {}
        let drawing: DrawingData | null = null;
        if (includeDrawing) {
          drawing = await notebookRepository.loadDrawingData(workspace.id, notebook.id, pdfAnnotationStorageId(page.id, sourcePage));
          loadedDrawingPagesRef.current.add(sourcePage);
        }
        const base = liveRef.current.descriptors[sourcePage] ?? FALLBACK_DESC;
        return [sourcePage, {
          source: { width: vp.width, height: vp.height },
          noteSpace: drawing ? resolvePageNoteSpace(drawing.properties ?? {}) : base.noteSpace,
          drawing: drawing ?? base.drawing,
        }] as const;
      }));
      if (!cancelled && entries.length) setPageDescriptors(prev => ({ ...prev, ...Object.fromEntries(entries) }));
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

        const remaining = order.filter(p => !liveRef.current.descriptors[p]);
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

  const activatePage = useCallback((sourcePage: number) => {
    const target = Math.max(1, Math.min(numPages || 1, sourcePage));
    const images = staticPageImages.current.get(target);
    const fileIds = (liveRef.current.descriptors[target]?.drawing.objects ?? []).flatMap(object => object.type === 'image' ? [object.fileId] : []);
    if (images) notebookEngine.images.adoptDecodedImages(images, fileIds);
    retainNearbyPages(target);
    setVisiblePage(target);
    setCurrentPage(target);
  }, [numPages, notebookEngine, retainNearbyPages]);

  const navigateToPage = useCallback((sourcePage: number) => {
    const target = Math.max(1, Math.min(numPages || 1, sourcePage));
    commandedPageRef.current = target;
    activatePage(target);
    requestAnimationFrame(() => {
      const scroller = documentScrollRef.current, element = pageElementRefs.current.get(target);
      if (scroller && element) scroller.scrollTo({ top: Math.max(0, offsetTopInScroller(scroller, element) - 28), behavior: 'auto' });
      requestAnimationFrame(() => { commandedPageRef.current = null; });
    });
  }, [numPages, activatePage]);


  useEffect(() => {
    if (!page?.id || numPages < 1 || commandedPageRef.current) return;
    const key = `panvas.pdfTargetPage.${page.id}`;
    const requested = Number(sessionStorage.getItem(key));
    sessionStorage.removeItem(key);
    const saved = Number.isInteger(requested) && requested >= 1 ? requested : getPdfPosition(page.id)?.pdfPage;
    if (typeof saved === 'number' && Number.isFinite(saved)) {
      const target = Math.max(1, Math.min(numPages, Math.floor(saved)));
      commandedPageRef.current = target;
      setCurrentPage(target);
      setVisiblePage(target);
    }
  }, [numPages, page?.id]);

  useEffect(() => {
    if (geometryReady && commandedPageRef.current) navigateToPage(commandedPageRef.current);
  }, [geometryReady, navigateToPage]);

  useEffect(() => {
    const syncDrawing = () => {
      if (hydratingScene.current) return;
      setTextObjects([...notebookEngine.texts.getTexts()]);
      patchDescriptor(currentPage, { drawing: notebookEngine.getDrawingData() });
    };
    const uV = notebookEngine.viewport.subscribe(setViewport), uD = notebookEngine.input.onDrawingChange(syncDrawing), uH = notebookEngine.history.subscribe(syncDrawing);
    return () => { uV(); uD(); uH(); };
  }, [currentPage, notebookEngine]);

  // Container and Sidebar ResizeObservers
  useEffect(() => {
    const container = containerRef.current, sidebar = sidebarRef.current;
    if (!isSidebarOpen || workspaceViewMode === 'present') setSidebarWidth(p => (p === 0 ? p : 0));
    let rafId: number | null = null, pendC: { width: number; height: number } | null = null, pendS: number | null = null;
    const approx = (a: number, b: number) => Math.abs(a - b) < 0.5;
    const flush = () => {
      rafId = null;
      if (pendC) { const n = pendC; pendC = null; setContainerSize(p => (approx(p.width, n.width) && approx(p.height, n.height) ? p : n)); }
      if (pendS !== null) { const nw = liveRef.current.isSidebarOpen && workspaceViewMode !== 'present' ? pendS : 0; pendS = null; setSidebarWidth(p => (approx(p, nw) ? p : nw)); }
    };
    const obs = new ResizeObserver(entries => {
      for (const e of entries) {
        if (e.target === container) pendC = { width: e.contentRect.width, height: e.contentRect.height };
        else if (e.target === sidebar) pendS = e.contentRect.width;
      }
      if (rafId === null) rafId = requestAnimationFrame(flush);
    });
    if (container) obs.observe(container);
    if (sidebar) obs.observe(sidebar);
    return () => { if (rafId !== null) cancelAnimationFrame(rafId); obs.disconnect(); };
  }, [isLoading, error, isSidebarOpen, workspaceViewMode]);

  const handleToggleBookmark = useCallback(async () => {
    if (!documentSessionId || !currentPage) return;
    await togglePdfPageBookmark(notebookEngine, documentSessionId, currentPage, workspace?.id);
  }, [documentSessionId, currentPage, notebookEngine, workspace?.id]);

  useLayoutEffect(() => {
    const scroller = documentScrollRef.current;
    const first = pageElementRefs.current.get(pdfPageState.pageOrder[0]);
    if (!scroller || !first || !geometryReady || !containerSize.width || !fittedDocumentRef.current || positionedDocumentRef.current === documentSessionId) return;
    // Writable scroll room around a fitted page keeps an off-center zoom anchor
    // attainable, rather than clamping it away until horizontal overflow starts.
    centerElementHorizontally(scroller, first);
    const saved = page?.id ? getPdfPosition(page.id) : null;
    scroller.scrollTop = saved?.scrollY && !commandedPageRef.current && saved.scrollY > 0
      ? Math.min(saved.scrollY, Math.max(0, scroller.scrollHeight - scroller.clientHeight))
      : containerSize.height / 2;
    positionedDocumentRef.current = documentSessionId;
  }, [containerSize, documentSessionId, geometryReady, page?.id, pdfPageState.pageOrder, viewport.scale]);

  const getFitWidthZoom = () =>
    (Math.max(100, containerSize.width - (!useToolDock && isSidebarOpen ? sidebarWidth : 0)) - (useToolDock ? 16 : 40)) / paperDimensions.width;

  useEffect(() => {
    const fitKey = useToolDock ? `${documentSessionId}:${containerSize.width}` : documentSessionId;
    if (!documentSessionId || fittedDocumentRef.current === fitKey) return;
    if (!useToolDock && isSidebarOpen && sidebarWidth === 0) return; // Wait for the sidebar ResizeObserver to finish
    if (containerSize.width === 0 || paperDimensions.width === 0 || dimensionsSourceId !== page?.pdfDataId) return;

    // Docked sessions refit whenever the layout width changes: rotating a
    // phone must re-fit to the new width instead of keeping the portrait
    // scale that leaves the page tiny in the middle of the screen. Desktop
    // keeps one stable zoom level per document session.
    const isRotationRefit = useToolDock && fittedDocumentRef.current !== null;
    const scroller = documentScrollRef.current;
    const scrollFraction = isRotationRefit && scroller && scroller.scrollHeight > 0 ? scroller.scrollTop / scroller.scrollHeight : null;

    notebookEngine.viewport.setZoom(getFitWidthZoom());
    notebookEngine.viewport.setPan(0, 0);
    fittedDocumentRef.current = fitKey;

    // Return the reader to the same relative document position after the
    // refit, and re-center the visible page horizontally (the grown layout
    // padding would otherwise leave it half off-screen). The second frame
    // waits for the new scale's layout to commit.
    if (isRotationRefit && scroller) {
      requestAnimationFrame(() => requestAnimationFrame(() => {
        const el = pageElementRefs.current.get(liveRef.current.visiblePage) ?? pageElementRefs.current.get(1);
        if (el) centerElementHorizontally(scroller, el);
        if (scrollFraction !== null) scroller.scrollTop = scrollFraction * scroller.scrollHeight;
      }));
    }
  }, [documentSessionId, dimensionsSourceId, page?.pdfDataId, isSidebarOpen, sidebarWidth, containerSize.width, paperDimensions.width, notebookEngine, useToolDock]);

  // Cache document geometry on layout changes, not on each native scroll rAF.
  const pageFrames = useRef<Array<{ page: number; top: number; bottom: number }>>([]);
  const refreshVisiblePage = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    const scroller = documentScrollRef.current;
    if (!scroller) return;
    pageFrames.current = pdfPageState.pageOrder.flatMap(sourcePage => {
      const element = pageElementRefs.current.get(sourcePage);
      if (!element) return [];
      const top = offsetTopInScroller(scroller, element);
      return [{ page: sourcePage, top, bottom: top + element.getBoundingClientRect().height }];
    });
    refreshVisiblePage.current?.();
  }, [pageDescriptors, pdfPageState, viewport.scale, containerSize.width, containerSize.height, paneLayout, geometryReady, isPhone, useToolDock]);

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
      if (page?.id) savePdfPosition(page.id, { pdfPage: vp, scrollX: scroller.scrollLeft, scrollY: scroller.scrollTop });
    };
    const resolveVis = () => {
      scrollFrameRef.current = null;
      if (commandedPageRef.current) return;
      const top = scroller.scrollTop, resolved = resolveActivePdfPage(pageFrames.current, top, top + scroller.clientHeight, liveRef.current.visiblePage);
      if (resolved) retainNearbyPages(resolved);
      if (resolved && resolved !== liveRef.current.visiblePage) { liveRef.current.visiblePage = resolved; setVisiblePage(resolved); }
    };
    const onScroll = () => {
      if (timer !== null) clearTimeout(timer);
      if (isZooming()) { timer = setTimeout(onScroll, 180); return; }
      if (scrollFrameRef.current === null) scrollFrameRef.current = requestAnimationFrame(resolveVis);
      timer = setTimeout(promote, 180);
    };
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      setZoomStable(getZoomScale() * Math.exp(-e.deltaY * 0.0015), { x: e.clientX, y: e.clientY });
    };
    scroller.addEventListener('scroll', onScroll, { passive: true });
    scroller.addEventListener('wheel', onWheel, { passive: false });
    refreshVisiblePage.current = onScroll;
    const unIdle = notebookEngine.input.navigationGestures.onIdle(onScroll);
    onScroll();
    return () => {
      scroller.removeEventListener('scroll', onScroll); scroller.removeEventListener('wheel', onWheel);
      refreshVisiblePage.current = null; unIdle();
      if (timer !== null) clearTimeout(timer);
      if (scrollFrameRef.current !== null) cancelAnimationFrame(scrollFrameRef.current);
      scrollFrameRef.current = null;
    };
  }, [notebookEngine, activatePage, retainNearbyPages, pdfPageState.pageOrder, getZoomScale, setZoomStable, isZooming, geometryReady]);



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
        if (useToolDock && (isSidebarOpen || mobileControlsOpen)) { e.preventDefault(); isSidebarOpen ? setIsSidebarOpen(false) : setMobileControlsOpen(false); return; }
        if (isFullscreenActive) { e.preventDefault(); exitFullscreenSession(setLocation); return; }
      }
      const mod = e.ctrlKey || e.metaKey, key = e.key.toLowerCase();
      const zoomDelta = (e.key === '=' || e.key === '+' || e.code === 'Equal' || e.code === 'NumpadAdd') ? 0.25 : (e.key === '-' || e.code === 'Minus' || e.code === 'NumpadSubtract') ? -0.25 : 0;
      const v = notebookEngine.viewport, h = notebookEngine.history, s = notebookEngine.selection, t = notebookEngine.tools;
      if (workspaceViewMode !== 'edit') {
        if (e.key === 'Escape' && workspaceViewMode === 'present') setWorkspaceViewMode('edit');
        if (!(mod && zoomDelta) && e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      }
      if (mod || e.altKey) {
        if (!mod) return;
        const act: (() => void) | null =
          key === 'z' ? () => (e.shiftKey ? h.redo() : h.undo())
          : key === 'y' ? () => h.redo()
          : key === 'c' ? () => s.copySelection()
          : key === 'x' ? () => s.cutSelection()
          : key === 'v' ? () => s.pasteSelection()
          : (key === 'b' || e.code === 'KeyB') && documentSessionId && currentPage ? () => void handleToggleBookmark()
          : zoomDelta ? () => setZoomStable(v.getState().scale + zoomDelta)
          : e.key === '0' || e.code === 'Digit0' || e.code === 'Numpad0' ? () => { v.setPan(0, 0); if (paperDimensions.width > 0) v.setZoom(getFitWidthZoom()); }
          : null;
        if (act) { e.preventDefault(); act(); }
        return;
      }
      const tk = KEY_TOOLS[key];
      if (key === 'arrowleft') navigateToPage(pdfPageState.pageOrder[Math.max(0, currentOrderIndex - 1)] ?? currentPage);
      else if (key === 'arrowright') navigateToPage(pdfPageState.pageOrder[Math.min(pdfPageState.pageOrder.length - 1, currentOrderIndex + 1)] ?? currentPage);
      else if (tk) ([t.setMode, t.setDrawingTool, t.setShapeTool][tk[0]] as (x: any) => void)(tk[1]);
      else if (key === 'delete' || key === 'backspace') s.deleteSelection();
      else if (key === 'escape') s.clearSelection();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [currentOrderIndex, currentPage, isFullscreenActive, isSidebarOpen, location, mobileControlsOpen, navigateToPage, notebookEngine, pdfPageState.pageOrder, setLocation, setZoomStable, useToolDock, workspaceViewMode]);

  // Load and Save PDF Page Data
  useLayoutEffect(() => {
    let cancelled = false;
    async function loadPageData() {
      if (!workspace || !notebook || !page) return;
      const pdfPageId = pdfAnnotationStorageId(page.id, currentPage);
      const drawingData = liveRef.current.descriptors[currentPage]?.drawing
        ?? await notebookRepository.loadDrawingData(workspace.id, notebook.id, pdfPageId);
      if (cancelled) return;
      hydratingScene.current = true;
      try { notebookEngine.setDrawingData(drawingData || createEmptyDrawingData(), pdfPageId); }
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
  useEffect(() => notebookEngine.onDrawingGestureLifecycle(active => {
    annotationGestureActive.current = active;
    if (!active && rasterPending.current) commitRasterScale();
  }), [notebookEngine]);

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

  useEffect(() => {
    if (!workspace || !notebook || !page) return;
    let drawingSaveTimeout: ReturnType<typeof setTimeout> | null = null;
    let pendingData: DrawingData | null = null;

    const flushSave = () => {
      if (!pendingData) return;
      useCanvasStore.getState().setSaveStatus('saving');
      void savePdfPageDrawing(workspace.id, notebook.id, page.id, currentPage, pendingData)
        .then(() => useCanvasStore.getState().setSaveStatus('saved'))
        .catch(err => { useCanvasStore.getState().setSaveStatus('error'); toast('PDF annotations could not be saved.', 'error', err); });
      pendingData = null;
      if (drawingSaveTimeout) { clearTimeout(drawingSaveTimeout); drawingSaveTimeout = null; }
    };

    const scheduleSave = () => {
      if (hydratingScene.current || notebookEngine.getDrawingOwnership().pageId !== pdfAnnotationStorageId(page.id, currentPage)) return;
      pendingData = notebookEngine.getDrawingData();
      if (drawingSaveTimeout) clearTimeout(drawingSaveTimeout);
      drawingSaveTimeout = setTimeout(flushSave, 1000);
    };
    const unsubHistory = notebookEngine.history.subscribe((_canUndo, _canRedo, source) => { if (source === 'user') scheduleSave(); });
    const unsubDrawing = notebookEngine.input.onDrawingChange(scheduleSave);
    return () => { unsubHistory(); unsubDrawing(); flushSave(); };
  }, [notebookEngine, workspace, notebook, page, currentPage]);

  const handleFitWidth = () => {
    if (!documentScrollRef.current || paperDimensions.width === 0) return;
    setZoomStable(getFitWidthZoom());
    notebookEngine.viewport.setPan(0, 0);
  };

  // Fit the whole page inside the visible document area (clearing the tool
  // dock and safe-area padding), unlike Fit width which fills horizontally.
  const handleFitPage = () => {
    const scroller = documentScrollRef.current;
    if (!scroller || paperDimensions.width === 0 || paperDimensions.height === 0) return;
    const st = getComputedStyle(scroller);
    const aw = scroller.clientWidth - parseFloat(st.paddingLeft || '0') - parseFloat(st.paddingRight || '0');
    const ah = scroller.clientHeight - parseFloat(st.paddingTop || '0') - parseFloat(st.paddingBottom || '0');
    if (aw <= 0 || ah <= 0) return;
    setZoomStable(Math.min(aw / paperDimensions.width, ah / paperDimensions.height));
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
  const interactiveLinks = workspaceViewMode !== 'edit' || toolState.mode === 'hand';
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
  const notPresent = workspaceViewMode !== 'present', isFocus = notebookModeLevel === 2;
  const pageBg = fullDarkView ? fullDarkSurfaceColor('#ffffff') : '#ffffff';
  const ownerId = page ? pdfAnnotationStorageId(page.id, currentPage) : undefined;
  const toggleSidebar = () => setIsSidebarOpen(v => !v);
  const goToOrderPage = (orderPage: number) => navigateToPage(pdfPageState.pageOrder[orderPage - 1] ?? currentPage);
  const renderPageUtils = (compact: boolean, editable = workspaceViewMode === 'edit') => (
    <NotebookPageUtilities engine={notebookEngine} workspaceId={workspace?.id} notebookId={notebook?.id} ownerId={ownerId} editable={editable} onPageDataPersisted={handlePageAudioPersisted} onChange={handleLayersChange} compact={compact} />
  );
  const desktopInspectorDocked = !useToolDock && isPropertiesPanelOpen && notPresent;
  const effectiveFooterWidth = containerSize.width > 0
    ? Math.max(240, containerSize.width - (desktopInspectorDocked ? 288 : 0))
    : 0;
  const renderBottomNav = (isSheet?: boolean) => (
    <BottomNavigation page={currentOrderIndex + 1} totalPages={numPages} onPageChange={goToOrderPage} engine={notebookEngine} zoom={viewport.scale} onZoom={setZoomStable} onFitWidth={handleFitWidth} onFitPage={handleFitPage} onExport={handleExport} isExporting={isExporting} onConvertToNotebook={page?.pdfDataId && canConvertToNotebook ? () => setConvertModalOpen(true) : undefined} documentId={documentSessionId ?? undefined} currentPage={currentPage} workspaceId={workspace?.id} onToggleBookmark={handleToggleBookmark} onCollapse={isSheet ? undefined : () => setIsBottomNavCollapsed(true)} onToggleFullscreen={isSheet ? undefined : handleToggleFullscreen} isFullscreen={isFullscreenActive} variant={isSheet ? 'sheet' : 'footer'} containerWidth={effectiveFooterWidth} />
  );

  return (
    <main className={`panvas-pdf-workspace ${useToolDock ? 'panvas-mobile-docked' : ''}`} ref={containerRef}>
      {!useToolDock && notPresent && isFocus && (
        <div
          className="panvas-pdf-fullpage-controls panvas-layer-toolbar panvas-floating-surface"
          style={{ left: 'max(12px, env(safe-area-inset-left))', right: 'auto' }}
        >
          <button type="button" aria-label="PDF pages" className="panvas-icon-control" onClick={toggleSidebar}><PanelLeftOpen size={18} /></button>
          <span className="panvas-pdf-header-fit-btn">{currentOrderIndex + 1} / {numPages}</span>
          <button type="button" aria-label="Open page and view inspector" className="panvas-icon-control" onClick={togglePropertiesPanel}><PanelRight size={18} /></button>
        </div>
      )}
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
        <div
          ref={documentScrollRef}
          data-panvas-scroll-viewport
          onPointerDownCapture={handleDockTapStart}
          onPointerUp={handleDockTapEnd}
          className={useToolDock ? 'panvas-pdf-docked-viewport panvas-pdf-docked-scroll' : 'panvas-pdf-scroll-viewport'}
          aria-label="PDF document pages"
        >
          <div className="panvas-pdf-pages-col" style={{ paddingInline: containerSize.width / 2, paddingBlock: containerSize.height / 2 }}>
            {!geometryReady && <div className="panvas-pdf-preparing">Preparing stable page layout…</div>}
            {geometryReady && pdfPageState.pageOrder.reduce<number[][]>((rows, sp, i) => (!isPhone && paneLayout === 'two-page' && i % 2 ? rows[rows.length - 1].push(sp) : rows.push([sp]), rows), []).map(row => (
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
                      if (active || annotationGestureActive.current || notebookEngine.input.navigationGestures.active || isZooming()) return;
                      if (e.pointerType === 'touch' && toolState.mode === 'hand') return;
                      flushSync(() => activatePage(sourcePage));
                      notebookEngine.input.routeOverlayPointerDown(e.nativeEvent);
                    }}
                    className={`panvas-pdf-page-card ${active ? 'panvas-pdf-page-card--active' : ''}`}
                    style={{ width: geometry.visual.width * s, height: geometry.visual.height * s, backgroundColor: pageBg }}
                  >
                    <LazyPdfPageContent resident={active || Math.abs(pdfPageState.pageOrder.indexOf(sourcePage) - residentOrderIndex) <= pdfResidentRadius}>
                      <div className="panvas-pdf-raster-wrap" style={pdfBox}>
                        <div className="panvas-pdf-raster-scale" style={{ width: geometry.pdf.width * rasterScale, height: geometry.pdf.height * rasterScale, transform: `scale(${s / rasterScale})` }}>
                          <PdfPageRenderer
                            pdfDocument={pdfDocument}
                            pageNumber={sourcePage}
                            scale={rasterScale}
                            rotation={rotation}
                            onNavigatePage={navigateToPage}
                            interactiveLinks={interactiveLinks}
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
                        {activeSceneReady && textObjects.filter(o => notebookEngine.layers.isVisible(o.layerId)).map(obj => (
                          <FloatingTextEditor key={obj.id} object={obj} engine={notebookEngine} scale={s} pdfPlacement={{ rotation, sourceDimensions: geometry.sheet, sourceOffset: geometry.offset }} toolMode={notebookEngine.layers.isEditable(obj.layerId) ? toolState.mode : 'hand'} onFocus={handlePrimaryEditorFocus} onBlur={() => setActiveEditor(null)} />
                        ))}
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

        {useToolDock && isSidebarOpen && notPresent && (
          <button type="button" className="panvas-pdf-sidebar-backdrop" data-open="true" aria-label="Close PDF thumbnails" onClick={() => setIsSidebarOpen(false)} />
        )}

        <div className="panvas-layer-toolbar panvas-pdf-chrome-layer">
          {notPresent && (
            <div ref={sidebarRef} data-open={isSidebarOpen ? 'true' : 'false'} aria-hidden={!isSidebarOpen} className={`panvas-pdf-sidebar panvas-floating-surface ${isPhone ? 'panvas-mobile-sheet panvas-overlay' : ''}`}>
              <PdfThumbnailSidebar
                pdfDocument={pdfDocument}
                numPages={numPages}
                currentPage={visiblePage}
                onPageChange={sp => { navigateToPage(sp); if (useToolDock) setIsSidebarOpen(false); }}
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

          {!useToolDock && !isSidebarOpen && notPresent && (
            <div className="panvas-pdf-reopen-host">
              <button type="button" onClick={() => setIsSidebarOpen(true)} className="panvas-floating-surface panvas-pdf-reopen-btn" aria-label="Open Sidebar"><PanelLeftOpen size={18} /></button>
            </div>
          )}

          {!useToolDock && (
            <div className="panvas-pdf-top-center">
              <div className="panvas-pdf-top-toolbar-host">
                {workspaceViewMode === 'edit' && <NotebookFloatingToolbar engine={notebookEngine} editor={activeEditor} saveKey={ownerId} workspaceId={workspace?.id} />}
              </div>
              {undoSnapshot && (
                <div className="mt-2" role="status" aria-live="polite">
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
            </div>
          )}

          {!useToolDock && notPresent && (
            <div className="panvas-pdf-top-right">
              {renderPageUtils(containerSize.width < 900)}
              <button type="button" onClick={togglePropertiesPanel} aria-pressed={isPropertiesPanelOpen} className={`${iconButtonClass} panvas-floating-surface ${isPropertiesPanelOpen ? 'panvas-pdf-btn--active' : ''}`} aria-label="Open page and view inspector"><PanelRight size={16} /></button>
              {!isFocus && <NotebookWorkspaceControls focusOnly embedded />}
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
            engine={notebookEngine} editor={activeEditor} saveKey={ownerId} workspaceId={workspace?.id}
            holdDockVisible={mobileControlsOpen || isPropertiesPanelOpen}
            overflowActions={<>
              <NotebookWorkspaceControls focusOnly embedded showLabel />
              <button type="button" className="panvas-pdf-sheet-action" aria-label="PDF pages" onClick={toggleSidebar}><PanelLeftOpen size={18} />PDF pages</button>
              <button type="button" className="panvas-pdf-sheet-action" aria-label="PDF page controls" onClick={() => setMobileControlsOpen(true)}><BookOpen size={18} />Page {currentOrderIndex + 1} of {numPages} · Zoom and export</button>
              {page?.pdfDataId && canConvertToNotebook && <button type="button" className="panvas-pdf-sheet-action" aria-label="Convert to Editable Notebook" onClick={() => setConvertModalOpen(true)}><FileEdit size={18} />Convert to Notebook</button>}
              <button type="button" className="panvas-pdf-sheet-action" aria-label="Fit PDF width" onClick={handleFitWidth}><Maximize2 size={18} />Fit width</button>
              <button type="button" className="panvas-pdf-sheet-action" aria-label="Fit PDF page" onClick={handleFitPage}><Scan size={18} />Fit page</button>
              <button type="button" className="panvas-pdf-sheet-action" aria-label="Open page and view inspector" onClick={togglePropertiesPanel}><PanelRight size={18} />Page and view</button>
            </>}
            pageUtilities={renderPageUtils(true, true)}
          />
        </div>
      )}
      {isPropertiesPanelOpen && notPresent && <WorkspaceViewInspectorPanel onClose={togglePropertiesPanel}><PdfNoteSpaceControl engine={notebookEngine} /></WorkspaceViewInspectorPanel>}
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
  documentId?: string | null;
  currentPage?: number;
  workspaceId?: string | null;
  onToggleBookmark?: () => void;
  onCollapse?: () => void;
  onToggleFullscreen?: () => void;
  isFullscreen?: boolean;
  variant?: 'footer' | 'sheet';
  containerWidth?: number;
}

export function BottomNavigation({
  page, totalPages, onPageChange, engine, zoom, onZoom, onFitWidth, onFitPage, onExport, isExporting,
  onConvertToNotebook, documentId, currentPage, workspaceId, onToggleBookmark, onCollapse, onToggleFullscreen, isFullscreen = false, variant = 'footer',
  containerWidth,
}: BottomNavigationProps) {
  const total = totalPages > 0 ? totalPages : 1;
  const zoomPercent = Math.round(zoom * 100);
  const [pageDraft, setPageDraft] = useState(String(page));
  const [moreOpen, setMoreOpen] = useState(false);
  const moreRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setPageDraft(String(page));
  }, [page]);

  useEffect(() => {
    if (!moreOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (moreRef.current && !moreRef.current.contains(e.target as Node)) setMoreOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMoreOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [moreOpen]);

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
  const showLongConvertLabel = variant === 'sheet' || effectiveWidth >= 960;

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

        {!isNarrow ? (
          <>
            {onConvertToNotebook && (
              <button
                type="button"
                onClick={onConvertToNotebook}
                className={isCompactLabels ? iconButtonClass : 'panvas-pdf-pill-btn'}
                aria-label="Convert to Editable Notebook"
                title="Convert PDF to editable Panvas notebook"
              >
                <FileEdit size={14} />
                {!isCompactLabels && <span>{showLongConvertLabel ? 'Convert to Notebook' : 'Convert'}</span>}
              </button>
            )}
            <button
              type="button"
              onClick={onExport}
              disabled={isExporting}
              className={isCompactLabels ? iconButtonClass : 'panvas-pdf-pill-btn'}
              aria-label="Export annotated PDF"
              title="Export annotated PDF"
            >
              <Download size={14} />
              {!isCompactLabels && <span>Export</span>}
            </button>
            {onToggleFullscreen && !isFullscreen && (
              <button
                type="button"
                onClick={onToggleFullscreen}
                aria-pressed={false}
                data-testid="pdf-footer-fullscreen-button"
                className={iconButtonClass}
                aria-label="Enter Fullscreen"
                title="Enter Fullscreen"
              >
                <Maximize2 size={14} />
              </button>
            )}
            {onCollapse && (
              <>
                <span className="panvas-pdf-divider" aria-hidden="true" />
                <button type="button" onClick={onCollapse} aria-expanded className={iconButtonClass} aria-label="Collapse PDF controls" title="Collapse PDF controls"><ChevronDown size={14} /></button>
              </>
            )}
          </>
        ) : (
          <div ref={moreRef} className="panvas-pdf-more-wrap">
            <button
              type="button"
              onClick={() => setMoreOpen(v => !v)}
              aria-expanded={moreOpen}
              aria-haspopup="menu"
              aria-label="More PDF controls"
              title="More PDF controls"
              className={`${iconButtonClass} ${moreOpen ? 'panvas-pdf-btn--active' : ''}`}
            >
              <MoreHorizontal size={15} />
            </button>
            {moreOpen && (
              <div role="menu" aria-label="More PDF controls" className="panvas-pdf-more-menu">
                {onFitWidth && (
                  <button type="button" role="menuitem" onClick={() => { setMoreOpen(false); onFitWidth(); }} className="panvas-pdf-more-item">
                    <Maximize2 size={14} /><span>Fit width</span>
                  </button>
                )}
                {onFitPage && (
                  <button type="button" role="menuitem" onClick={() => { setMoreOpen(false); onFitPage(); }} className="panvas-pdf-more-item">
                    <Scan size={14} /><span>Fit page</span>
                  </button>
                )}
                <button type="button" role="menuitem" onClick={() => { setMoreOpen(false); engine.tools.setMode(isHandTool ? 'select' : 'hand'); }} className="panvas-pdf-more-item">
                  <Hand size={14} /><span>{isHandTool ? 'Switch to Select tool' : 'Pan Tool'}</span>
                </button>
                {onConvertToNotebook && (
                  <button type="button" role="menuitem" onClick={() => { setMoreOpen(false); onConvertToNotebook(); }} className="panvas-pdf-more-item">
                    <FileEdit size={14} /><span>Convert to Notebook</span>
                  </button>
                )}
                <button type="button" role="menuitem" disabled={isExporting} onClick={() => { setMoreOpen(false); onExport(); }} className="panvas-pdf-more-item">
                  <Download size={14} /><span>Export annotated PDF</span>
                </button>
                {onToggleFullscreen && !isFullscreen && (
                  <button type="button" role="menuitem" onClick={() => { setMoreOpen(false); onToggleFullscreen(); }} className="panvas-pdf-more-item">
                    <Maximize2 size={14} /><span>Enter Fullscreen</span>
                  </button>
                )}
                {onCollapse && (
                  <button type="button" role="menuitem" onClick={() => { setMoreOpen(false); onCollapse(); }} className="panvas-pdf-more-item">
                    <ChevronDown size={14} /><span>Collapse controls</span>
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/** A page-local command for the currently active source page. */
function PdfNoteSpaceControl({ engine }: { engine: NotebookEngine }) {
  const [properties, setProperties] = useState(engine.getProperties());
  useEffect(() => { setProperties(engine.getProperties()); return engine.onPropertiesChange(setProperties); }, [engine]);
  const update = (u: Partial<typeof properties>) => {
    const b = engine.getProperties();
    engine.history.push({ description: 'Change PDF research space', execute: () => engine.setProperties({ ...b, ...u }), undo: () => engine.setProperties(b) });
  };
  return <NoteSpaceControl properties={properties} onChange={update} />;
}
