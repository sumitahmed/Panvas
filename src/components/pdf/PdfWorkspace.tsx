import React, { useEffect, useLayoutEffect, useRef, useState, useMemo, useCallback } from 'react';
import { flushSync } from 'react-dom';
import { useShallow } from 'zustand/react/shallow';
import { Bookmark, BookOpen, CalendarClock, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Copy, Download, FileText, Hand, Maximize2, MessageCircle, Minus, PanelLeftClose, PanelLeftOpen, PanelRight, Pencil, Plus, Redo2, Scan, Undo2 } from 'lucide-react';
import { PdfThumbnailSidebar } from './PdfThumbnailSidebar';
import { PdfPageRenderer } from './PdfPageRenderer';
import { PdfStaticAnnotationLayer } from './PdfStaticAnnotationLayer';
import { usePdfViewportZoom } from './usePdfViewportZoom';
import { resolveDocumentToolCursor } from '@/components/notebook/documentToolCursor';
import { usePdfDocument } from '@/hooks/usePdfDocument';
import type { NotebookPage, PdfPageState, PdfPageRotation } from '@/types/notebook';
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
import { canvasRepository } from '@/repositories/CanvasRepository';
import { extractPdfSourcePage, movePdfPage, normalizePdfPageState, rotatePdfPage } from '@/services/pdf/pdfPageOperations';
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
import { useFullDarkView } from '@/hooks/useFullDarkView';
import { fullDarkSurfaceColor } from '@/lib/fullDarkView';
import { savePdfPosition, getPdfPosition } from '@/lib/readingPosition';
import { useBookmarkStore } from '@/stores/bookmarkStore';
import { toggleBookmarkWithHistory } from '@/services/bookmarks/bookmarkHistory';
import { isEventOrSelectionInsideAi, registerActiveSurface } from '@/ai/activeSurfaceRegistry';
import { downscaleCanvasToJpeg, truncateSurfaceText } from '@/ai/surfaceSnapshot';
import { createStickyNote, DEFAULT_STICKY_NOTE_COLOR, isLegacyStickyPlaceholderContent, isStickyNote } from '@/components/notebook/stickyNotes';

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

const iconButtonClass = 'flex h-8 w-8 items-center justify-center rounded-md text-panvas-text-secondary transition-colors hover:bg-panvas-bg-hover hover:text-panvas-text-primary active:bg-panvas-bg-active focus-ring';
interface PdfPageDescriptor {
  source: { width: number; height: number };
  noteSpace: PageNoteSpace;
  drawing: DrawingData;
}
const settledPdfScale = (current: number, next: number) => Math.abs(current - next) < 1e-7 ? current : next;

function isPdfCancellationError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const name = String((err as { name?: unknown }).name ?? '');
  if (name === 'RenderingCancelledException' || name === 'AbortException' || name === 'PromiseCancelledException') {
    return true;
  }
  const message = String((err as { message?: unknown }).message ?? '');
  return /cancel|destroy|abort/i.test(message);
}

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
  const residentCenterRef = useRef(1);
  const visiblePageRef = useRef(visiblePage);
  visiblePageRef.current = visiblePage;
  const currentPageRef = useRef(currentPage);
  currentPageRef.current = currentPage;
  const hydratingScene = useRef(false);
  
  const { pdfDocument, numPages, isLoading, error } = usePdfDocument(page?.pdfDataId);
  const pdfDocRef = useRef(pdfDocument);
  pdfDocRef.current = pdfDocument;
  const { workspaces, notebooks, loadWorkspaceContents, setActivePage } = useWorkspaceStore(useShallow(s => ({
    workspaces: s.workspaces,
    notebooks: s.notebooks,
    loadWorkspaceContents: s.loadWorkspaceContents,
    setActivePage: s.setActivePage,
  })));
  const { notebookModeLevel, setNotebookModeLevel, workspaceViewMode, setWorkspaceViewMode, paneLayout } = useLayoutStore(useShallow(s => ({
    notebookModeLevel: s.notebookModeLevel,
    setNotebookModeLevel: s.setNotebookModeLevel,
    workspaceViewMode: s.workspaceViewMode,
    setWorkspaceViewMode: s.setWorkspaceViewMode,
    paneLayout: s.paneLayout,
  })));
  const useToolDock = isPhone || compactTouchViewport;
  const pdfResidentRadius = resolvePdfResidentRadius({ isCompactViewport: useToolDock, hasTouchInput });
  const { isPropertiesPanelOpen, togglePropertiesPanel } = useUIStore(useShallow(s => ({
    isPropertiesPanelOpen: s.isPropertiesPanelOpen,
    togglePropertiesPanel: s.togglePropertiesPanel,
  })));
  
  const notebook = page ? notebooks.find(item => item.id === page.notebookId) : undefined;
  const workspace = notebook ? workspaces.find(item => item.id === notebook.workspaceId) : undefined;

  // Engine setup
  const notebookEngine = useMemo(() => new NotebookEngine(), []);
  const staticPageImages = useRef(new Map<number, ImageManager>());
  const registerStaticImages = useCallback((sourcePage: number, images: ImageManager | null) => {
    if (images) staticPageImages.current.set(sourcePage, images);
    else staticPageImages.current.delete(sourcePage);
  }, []);
  useEffect(() => () => notebookEngine.destroy(), [notebookEngine]);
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
  const activeSurfaceMetaRef = useRef({
    workspaceId: workspace?.id ?? null,
    notebookId: notebook?.id ?? null,
    sectionId: page?.sectionId ?? null,
    pageId: page?.id ?? null,
    title: page?.title ?? null,
    editor: activeEditor as Editor | null,
    totalPages: numPages > 0 ? numPages : null,
  });
  activeSurfaceMetaRef.current = {
    workspaceId: workspace?.id ?? null,
    notebookId: notebook?.id ?? null,
    sectionId: page?.sectionId ?? null,
    pageId: page?.id ?? null,
    title: page?.title ?? null,
    editor: activeEditor,
    totalPages: numPages > 0 ? numPages : null,
  };
  useEffect(() => registerActiveSurface({
    kind: 'pdf',
    get workspaceId() { return activeSurfaceMetaRef.current.workspaceId; },
    get notebookId() { return activeSurfaceMetaRef.current.notebookId; },
    get pageId() { return activeSurfaceMetaRef.current.pageId; },
    get title() { return activeSurfaceMetaRef.current.title; },
    getEngine: () => notebookEngine,
    getEditor: () => activeSurfaceMetaRef.current.editor,
    getPageNumber: () => currentPageRef.current,
    getTotalPages: () => activeSurfaceMetaRef.current.totalPages,
    captureSnapshot: async (options) => {
      const meta = activeSurfaceMetaRef.current;
      const pageNum = currentPageRef.current;
      const pdfDoc = pdfDocRef.current;
      if (!meta.pageId) return null;

      const parts: string[] = [
        `[PDF: ${meta.title || 'Document'} · Page ${pageNum}${meta.totalPages ? `/${meta.totalPages}` : ''}]`,
      ];

      let pdfPage: Awaited<ReturnType<NonNullable<typeof pdfDoc>['getPage']>> | null = null;
      if (pdfDoc) {
        try {
          pdfPage = await pdfDoc.getPage(pageNum);
          const tc = await pdfPage.getTextContent();
          let pdfText = '';
          for (const item of tc.items as Array<{ str?: string; hasEOL?: boolean }>) {
            if (typeof item.str === 'string') {
              pdfText += item.str;
              pdfText += item.hasEOL ? '\n' : ' ';
            }
          }
          const cleaned = pdfText.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
          if (cleaned) parts.push(`[PDF text]\n${cleaned}`);
        } catch {
          // Proceed with annotation/metadata context if PDF text extraction fails.
        }
      }

      const drawingData = notebookEngine.getDrawingData();
      const objects = drawingData.objects ?? [];
      const textObjs = objects.filter((o): o is TextObject => o.type === 'text');
      const extractedNotes: string[] = [];
      for (const obj of textObjs) {
        if (isLegacyStickyPlaceholderContent(obj.content)) continue;
        const txt = extractTipTapJsonText(obj.content).trim();
        if (!txt) continue;
        extractedNotes.push(txt);
        parts.push(isStickyNote(obj) ? `[Sticky note]\n${txt}` : `[Annotation note]\n${txt}`);
      }
      const editorText = meta.editor && !meta.editor.isDestroyed ? meta.editor.getText().trim() : '';
      if (editorText) {
        const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
        if (!extractedNotes.some(note => norm(note) === norm(editorText))) {
          parts.push(`[Active annotation editor]\n${editorText}`);
        }
      }

      const strokeCount = drawingData.version === 1 ? (drawingData.strokes?.length ?? 0) : objects.filter(o => o.type === 'stroke').length;
      const shapeCount = drawingData.version === 1 ? (drawingData.shapes?.length ?? 0) : objects.filter(o => o.type === 'shape').length;
      const imageCount = objects.filter(o => o.type === 'image').length;
      const summaryParts = [`PDF page ${pageNum}${meta.totalPages ? `/${meta.totalPages}` : ''}`];
      const annCount = strokeCount + shapeCount + imageCount + textObjs.length;
      if (annCount > 0) summaryParts.push(`${annCount} annotation${annCount === 1 ? '' : 's'}`);

      let imageSnapshot: ReturnType<typeof downscaleCanvasToJpeg> = null;
      if (options?.includeImage !== false && pdfPage) {
        let outCanvas: HTMLCanvasElement | null = null;
        let pdfCanvas: HTMLCanvasElement | null = null;
        try {
          const maxEdge = options?.maxImageEdgePx ?? 1536;
          const rotation = rotationRef.current;
          const geom = geometryRef.current;
          const unscaled = pdfPage.getViewport({ scale: 1, rotation });
          const visualW = geom.visual.width || unscaled.width;
          const visualH = geom.visual.height || unscaled.height;
          const scale = Math.max(0.1, Math.min(3, maxEdge / Math.max(visualW, visualH)));
          const outW = Math.max(1, Math.round(visualW * scale));
          const outH = Math.max(1, Math.round(visualH * scale));

          outCanvas = document.createElement('canvas');
          outCanvas.width = outW;
          outCanvas.height = outH;
          const outCtx = outCanvas.getContext('2d');
          if (outCtx) {
            outCtx.fillStyle = '#ffffff';
            outCtx.fillRect(0, 0, outW, outH);

            pdfCanvas = document.createElement('canvas');
            const pdfViewport = pdfPage.getViewport({ scale, rotation });
            pdfCanvas.width = Math.max(1, Math.round(pdfViewport.width));
            pdfCanvas.height = Math.max(1, Math.round(pdfViewport.height));
            const pdfCtx = pdfCanvas.getContext('2d');
            if (pdfCtx) {
              await pdfPage.render({ canvasContext: pdfCtx, viewport: pdfViewport }).promise;
              outCtx.drawImage(
                pdfCanvas,
                geom.pdf.x * scale,
                geom.pdf.y * scale,
                (geom.pdf.width || unscaled.width) * scale,
                (geom.pdf.height || unscaled.height) * scale,
              );
            }

            const pageEl = pageElementRefs.current.get(pageNum);
            if (pageEl) {
              const pageRect = pageEl.getBoundingClientRect();
              if (pageRect.width > 0 && pageRect.height > 0) {
                for (const c of pageEl.querySelectorAll('canvas')) {
                  if (c.hasAttribute('data-pdf-raster') || !c.width || !c.height) continue;
                  const st = getComputedStyle(c);
                  const r = c.getBoundingClientRect();
                  if (st.display === 'none' || st.visibility !== 'visible' || +(st.opacity || 1) <= 0 || r.width <= 0 || r.height <= 0) continue;
                  try {
                    outCtx.drawImage(
                      c,
                      ((r.left - pageRect.left) / pageRect.width) * outW,
                      ((r.top - pageRect.top) / pageRect.height) * outH,
                      (r.width / pageRect.width) * outW,
                      (r.height / pageRect.height) * outH,
                    );
                  } catch {
                    // Ignore unreadable annotation canvas.
                  }
                }
              }
            } else if (canvasRef.current && canvasRef.current.width > 0 && canvasRef.current.height > 0) {
              try {
                outCtx.drawImage(canvasRef.current, 0, 0, outW, outH);
              } catch {
                // Ignore unreadable annotation canvas.
              }
            }

            imageSnapshot = downscaleCanvasToJpeg(outCanvas, maxEdge);
          }
        } catch {
          // Keep text snapshot even if offscreen PDF render fails.
        } finally {
          if (pdfCanvas) {
            pdfCanvas.width = 0;
            pdfCanvas.height = 0;
          }
          if (outCanvas) {
            outCanvas.width = 0;
            outCanvas.height = 0;
          }
        }
      }

      const { text } = truncateSurfaceText(parts.join('\n\n'), options?.maxTextChars ?? 24000);
      return {
        kind: 'pdf',
        label: meta.title || 'PDF document',
        workspaceId: meta.workspaceId,
        notebookId: meta.notebookId,
        sectionId: meta.sectionId,
        pageId: meta.pageId,
        pageNumber: pageNum,
        totalPages: meta.totalPages,
        textContent: text,
        summary: summaryParts.join(' · '),
        ...(imageSnapshot ?? {}),
      };
    },
    applyPdfAnnotation: async (req) => {
      const meta = activeSurfaceMetaRef.current;
      const mountedPage = currentPageRef.current;
      if (!meta.pageId || req.pageNumber !== mountedPage) {
        return { ok: false, summary: '', error: 'page_not_mounted' };
      }
      const pdfPageId = pdfAnnotationStorageId(meta.pageId, mountedPage);
      if (notebookEngine.getDrawingOwnership().pageId !== pdfPageId) {
        return { ok: false, summary: '', error: 'page_not_mounted' };
      }
      if (!notebookEngine.drawing.canEditActiveLayer()) {
        return { ok: false, summary: '', error: 'active_layer_locked' };
      }

      const source = geometryRef.current.source;
      const activeLayerId = notebookEngine.layers.getActiveLayerId();
      const persistPdfScene = () => {
        if (!meta.workspaceId || !meta.notebookId || !meta.pageId) return;
        void pageAudioPersistence.saveDrawing(
          { workspaceId: meta.workspaceId, notebookId: meta.notebookId, pageId: pdfPageId },
          notebookEngine.getDrawingData(),
          { pdfOwnerPageId: meta.pageId, pdfSourcePage: mountedPage },
        );
      };

      const lines = (req.text || '').split(/\r?\n/);
      const paragraphs = (lines.length > 0 ? lines : ['']).map(line => ({
        type: 'paragraph',
        content: line ? [{ type: 'text', text: line }] : [],
      }));

      let createdShape: Shape | null = null;
      let createdText: TextObject | null = null;

      if (req.kind === 'highlight') {
        const width = Math.max(24, req.width ?? Math.min(260, Math.round(source.width * 0.4)));
        const height = Math.max(12, req.height ?? 28);
        const x = req.x ?? 48;
        const y = req.y ?? 72;
        const color = req.color || '#facc15';
        createdShape = {
          id: generateId('shape'),
          type: 'shape',
          shapeType: 'rectangle',
          x,
          y,
          width,
          height,
          color,
          strokeWidth: 1,
          fill: color,
          rotation: 0,
          opacity: 0.35,
          createdAt: Date.now(),
          layerId: activeLayerId,
          metadata: { pdfAnnotationKind: 'highlight', ...(req.text ? { noteText: req.text } : {}) },
        };
      } else if (req.kind === 'callout') {
        const width = Math.max(160, req.width ?? 240);
        const x = req.x ?? Math.max(24, Math.round(source.width - width - 32));
        const y = req.y ?? 64;
        createdText = {
          id: generateId('txt'),
          type: 'text',
          x,
          y,
          width,
          height: req.height ?? 120,
          content: {
            type: 'doc',
            content: [{ type: 'callout', attrs: { icon: 'ℹ', tone: 'note' }, content: paragraphs }],
          },
          createdAt: Date.now(),
          layerId: activeLayerId,
          metadata: { richTextSchemaVersion: 3, pdfAnnotationKind: 'callout' },
        };
      } else {
        const width = Math.max(160, req.width ?? 220);
        const x = req.x ?? Math.max(24, Math.round(source.width - width - 32));
        const y = req.y ?? 64;
        const note = createStickyNote({
          id: generateId('txt'),
          x,
          y,
          color: req.color || DEFAULT_STICKY_NOTE_COLOR,
        });
        createdText = {
          ...note,
          width,
          height: req.height ?? note.height,
          layerId: activeLayerId,
          content: { type: 'doc', content: paragraphs },
          metadata: { ...note.metadata, pdfAnnotationKind: 'note' },
        };
      }

      const command: HistoryCommand = {
        description: req.kind === 'highlight'
          ? `Highlight on PDF page ${mountedPage}`
          : req.kind === 'callout'
            ? `Add PDF callout on page ${mountedPage}`
            : `Add PDF note on page ${mountedPage}`,
        execute: () => {
          if (notebookEngine.getDrawingOwnership().pageId !== pdfPageId) return;
          if (createdShape) {
            if (!notebookEngine.shapes.getShape(createdShape.id)) {
              notebookEngine.shapes.addShape(structuredClone(createdShape));
            }
          } else if (createdText) {
            if (!notebookEngine.texts.getTexts().some(t => t.id === createdText!.id)) {
              notebookEngine.texts.addText(structuredClone(createdText));
            }
            setTextObjects([...notebookEngine.texts.getTexts()]);
          }
          notebookEngine.drawing.redraw();
          persistPdfScene();
        },
        undo: () => {
          if (notebookEngine.getDrawingOwnership().pageId !== pdfPageId) return;
          if (createdShape) {
            notebookEngine.shapes.removeShape(createdShape.id);
          } else if (createdText) {
            notebookEngine.texts.removeText(createdText.id);
            setTextObjects([...notebookEngine.texts.getTexts()]);
          }
          notebookEngine.selection.clearSelection();
          notebookEngine.drawing.redraw();
          persistPdfScene();
        },
      };

      notebookEngine.history.push(command);
      let undone = false;
      return {
        ok: true,
        summary: `Added ${req.kind} on ${meta.title || 'PDF'} p.${mountedPage}`,
        undo: () => {
          if (undone || currentPageRef.current !== mountedPage || notebookEngine.getDrawingOwnership().pageId !== pdfPageId) {
            return false;
          }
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
  const [noteSpace, setNoteSpace] = useState<PageNoteSpace>(() => resolvePageNoteSpace({}));
  const [sourcePaperDimensions, setSourcePaperDimensions] = useState({ width: 794, height: 1123 });
  const [dimensionsSourceId, setDimensionsSourceId] = useState<string | undefined>();
  const [pageDescriptors, setPageDescriptors] = useState<Record<number, PdfPageDescriptor>>({});
  const descriptorsRef = useRef(pageDescriptors);
  descriptorsRef.current = pageDescriptors;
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
  const rotationRef = useRef(currentRotation);
  rotationRef.current = currentRotation;
  const geometryRef = useRef(primaryGeometry);
  geometryRef.current = primaryGeometry;
  const paperDimensions = primaryGeometry.visual;
  useEffect(() => notebookEngine.onPropertiesChange(props => {
    if (hydratingScene.current) return;
    const nextNoteSpace = resolvePageNoteSpace(props);
    setNoteSpace(nextNoteSpace);
    setPageDescriptors(current => current[currentPage]
      ? { ...current, [currentPage]: { ...current[currentPage], noteSpace: nextNoteSpace, drawing: notebookEngine.getDrawingData() } }
      : current);
  }), [currentPage, notebookEngine]);
  useEffect(() => {
    notebookEngine.viewport.setPageCoordinateTransform(currentRotation, primaryGeometry.sheet.width, primaryGeometry.sheet.height, primaryGeometry.offset.x, primaryGeometry.offset.y);
    notebookEngine.drawing.redraw();
  }, [notebookEngine, currentRotation, primaryGeometry]);


  const handlePrimaryEditorFocus = useCallback((editor: Editor) => {
    setActiveEditor(editor);
  }, []);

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
  useEffect(() => {
    setCurrentPage(1);
    setVisiblePage(1);
    residentCenterRef.current = 1;
    setResidentCenter(1);
    commandedPageRef.current = null;
    setDimensionsSourceId(undefined);
    loadedDrawingPagesRef.current.clear();
    setPageDescriptors({});
  }, [page?.id, page?.pdfDataId]);

  // Lazy/batched page loading: prioritize the resident window immediately so
  // large PDFs (100+ pages) render without stalling mount or loading all pages upfront.
  useEffect(() => {
    if (!pdfDocument || !page || !workspace || !notebook || numPages < 1) return;
    let cancelled = false;
    let batchTimer: ReturnType<typeof setTimeout> | null = null;

    const loadSinglePage = async (sourcePage: number, includeDrawing: boolean) => {
      const pdfPage = await pdfDocument.getPage(sourcePage);
      const sourceViewport = pdfPage.getViewport({ scale: 1, rotation: 0 });
      try { pdfPage.cleanup(); } catch { /* ignore */ }
      let drawing: DrawingData | null = null;
      if (includeDrawing) {
        drawing = await notebookRepository.loadDrawingData(workspace.id, notebook.id, pdfAnnotationStorageId(page.id, sourcePage));
        loadedDrawingPagesRef.current.add(sourcePage);
      }
      const existing = descriptorsRef.current[sourcePage];
      return [sourcePage, {
        source: { width: sourceViewport.width, height: sourceViewport.height },
        noteSpace: drawing ? resolvePageNoteSpace(drawing.properties ?? {}) : (existing?.noteSpace ?? resolvePageNoteSpace({})),
        drawing: drawing ?? existing?.drawing ?? createEmptyDrawingData(),
      }] as const;
    };

    const run = async () => {
      try {
        const order = pdfPageState.pageOrder;
        const centerIdx = Math.max(0, order.indexOf(residentCenter));
        const windowRadius = Math.max(pdfResidentRadius + 1, 2);
        const residentWindow: number[] = [];
        for (let i = Math.max(0, centerIdx - windowRadius); i <= Math.min(order.length - 1, centerIdx + windowRadius); i += 1) {
          const p = order[i];
          if (p !== undefined && (!descriptorsRef.current[p] || !loadedDrawingPagesRef.current.has(p))) {
            residentWindow.push(p);
          }
        }
        if (!descriptorsRef.current[currentPage] || !loadedDrawingPagesRef.current.has(currentPage)) {
          if (!residentWindow.includes(currentPage)) residentWindow.unshift(currentPage);
        }

        if (residentWindow.length > 0) {
          const entries = await Promise.all(residentWindow.map(p => loadSinglePage(p, true)));
          if (!cancelled && entries.length > 0) {
            setPageDescriptors(prev => ({ ...prev, ...Object.fromEntries(entries) }));
          }
        }

        const remaining = order.filter(p => !descriptorsRef.current[p]);
        const BATCH_SIZE = 4;
        for (let offset = 0; offset < remaining.length; offset += BATCH_SIZE) {
          if (cancelled) return;
          const batch = remaining.slice(offset, offset + BATCH_SIZE).filter(p => !descriptorsRef.current[p]);
          if (batch.length > 0) {
            const entries = await Promise.all(batch.map(p => loadSinglePage(p, false)));
            if (!cancelled && entries.length > 0) {
              setPageDescriptors(prev => ({ ...prev, ...Object.fromEntries(entries) }));
            }
          }
          if (offset + BATCH_SIZE < remaining.length && !cancelled) {
            await new Promise<void>(resolve => {
              batchTimer = setTimeout(resolve, 16);
            });
          }
        }
      } catch (loadError) {
        if (!cancelled && !isPdfCancellationError(loadError)) {
          console.error('[PdfWorkspace] PDF page geometry load failed:', loadError);
        }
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
    const fileIds = (descriptorsRef.current[target]?.drawing.objects ?? []).flatMap(object => object.type === 'image' ? [object.fileId] : []);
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
      const scroller = documentScrollRef.current;
      const element = pageElementRefs.current.get(target);
      if (scroller && element) {
        const scrollerBounds = scroller.getBoundingClientRect();
        const elementBounds = element.getBoundingClientRect();
        const top = scroller.scrollTop + elementBounds.top - scrollerBounds.top;
        scroller.scrollTo({ top: Math.max(0, top - 28), behavior: 'auto' });
      }
      requestAnimationFrame(() => { commandedPageRef.current = null; });
    });
  }, [numPages, activatePage]);


  useEffect(() => {
    if (!page?.id || numPages < 1) return;
    const key = `panvas.pdfTargetPage.${page.id}`;
    const requested = Number(sessionStorage.getItem(key));
    sessionStorage.removeItem(key);
    if (Number.isInteger(requested) && requested >= 1) {
      const target = Math.min(numPages, requested);
      commandedPageRef.current = target;
      setCurrentPage(target);
      setVisiblePage(target);
    } else {
      const saved = getPdfPosition(page.id);
      if (saved && typeof saved.pdfPage === 'number' && Number.isFinite(saved.pdfPage)) {
        const target = Math.max(1, Math.min(numPages, Math.floor(saved.pdfPage)));
        commandedPageRef.current = target;
        setCurrentPage(target);
        setVisiblePage(target);
      }
    }
  }, [numPages, page?.id]);

  useEffect(() => {
    if (geometryReady && commandedPageRef.current) navigateToPage(commandedPageRef.current);
  }, [geometryReady, navigateToPage]);

  useEffect(() => {
    notebookEngine.viewport.setRenderTransform({ pan: false, scale: false });
    return () => notebookEngine.viewport.setRenderTransform({ pan: true, scale: false });
  }, [notebookEngine]);

  // Determine PDF Page Dimensions
  useEffect(() => {
    if (!pdfDocument || numPages === 0) return;
    let isMounted = true;
    pdfDocument.getPage(currentPage).then(pdfPage => {
      if (!isMounted) return;
      const sourceViewport = pdfPage.getViewport({ scale: 1.0, rotation: 0 });
      const sourceDimensions = { width: sourceViewport.width, height: sourceViewport.height };
      setSourcePaperDimensions(sourceDimensions);

      setDimensionsSourceId(page?.pdfDataId);
    }).catch(err => {
      if (!isMounted || isPdfCancellationError(err)) return;
      console.error('[PdfWorkspace] Failed to read current page dimensions:', err);
    });
    return () => { isMounted = false; };
  }, [currentRotation, pdfDocument, currentPage, numPages, notebookEngine]);


  // Sync Engine state to React
  useEffect(() => {
    const unsubViewport = notebookEngine.viewport.subscribe(setViewport);
    const unsubDrawing = notebookEngine.input.onDrawingChange(() => {
      if (hydratingScene.current) return;
      setTextObjects([...notebookEngine.texts.getTexts()]);
      setPageDescriptors(current => current[currentPage]
        ? { ...current, [currentPage]: { ...current[currentPage], drawing: notebookEngine.getDrawingData() } }
        : current);
    });
    const unsubHistory = notebookEngine.history.subscribe(() => {
      if (hydratingScene.current) return;
      setTextObjects([...notebookEngine.texts.getTexts()]);
      setPageDescriptors(current => current[currentPage]
        ? { ...current, [currentPage]: { ...current[currentPage], drawing: notebookEngine.getDrawingData() } }
        : current);
    });
    return () => {
      unsubViewport();
      unsubDrawing();
      unsubHistory();
    };
  }, [currentPage, notebookEngine]);

  // Container and Sidebar ResizeObservers
  useEffect(() => {
    const container = containerRef.current;
    const sidebar = sidebarRef.current;
    if (!isSidebarOpen || workspaceViewMode === 'present') {
      setSidebarWidth(prev => (prev === 0 ? prev : 0));
    }

    let rafId: number | null = null;
    let pendingContainer: { width: number; height: number } | null = null;
    let pendingSidebarWidth: number | null = null;

    const flush = () => {
      rafId = null;
      if (pendingContainer) {
        const next = pendingContainer;
        pendingContainer = null;
        setContainerSize(prev => (
          Math.abs(prev.width - next.width) < 0.5 && Math.abs(prev.height - next.height) < 0.5
            ? prev
            : next
        ));
      }
      if (pendingSidebarWidth !== null) {
        const nextWidth = pendingSidebarWidth;
        pendingSidebarWidth = null;
        setSidebarWidth(prev => (Math.abs(prev - nextWidth) < 0.5 ? prev : nextWidth));
      }
    };

    const observer = new ResizeObserver(entries => {
      for (const entry of entries) {
        if (entry.target === container) {
          pendingContainer = {
            width: entry.contentRect.width,
            height: entry.contentRect.height,
          };
        } else if (entry.target === sidebar) {
          pendingSidebarWidth = entry.contentRect.width;
        }
      }
      if (rafId === null) {
        rafId = requestAnimationFrame(flush);
      }
    });

    if (container) observer.observe(container);
    if (sidebar) observer.observe(sidebar);

    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      observer.disconnect();
    };
  }, [isLoading, error, isSidebarOpen, workspaceViewMode]);

  // Each PDF viewer session owns one stable zoom level. Page changes within the
  // same document must not re-run fit-to-width and overwrite it.
  const fittedDocumentRef = useRef<string | null>(null);
  const documentSessionId = page?.id ?? page?.pdfDataId ?? null;

  useEffect(() => {
    fittedDocumentRef.current = null;
    positionedDocumentRef.current = null;
  }, [documentSessionId]);

  const handleToggleBookmark = useCallback(async () => {
    if (!documentSessionId || !currentPage) return;
    if (notebookEngine?.history) {
      await toggleBookmarkWithHistory(notebookEngine.history, {
        documentId: documentSessionId,
        pageIdOrNumber: currentPage,
        documentType: 'pdf',
        pageNumber: currentPage,
        title: `Page ${currentPage}`,
        workspaceId: workspace?.id,
      });
    } else {
      await useBookmarkStore.getState().toggleBookmark(
        documentSessionId,
        currentPage,
        'pdf',
        currentPage,
        `Page ${currentPage}`,
        workspace?.id
      );
    }
  }, [documentSessionId, currentPage, notebookEngine, workspace?.id]);

  useLayoutEffect(() => {
    const scroller = documentScrollRef.current;
    const first = pageElementRefs.current.get(pdfPageState.pageOrder[0]);
    if (!scroller || !first || !geometryReady || !containerSize.width || !fittedDocumentRef.current || positionedDocumentRef.current === documentSessionId) return;
    // Writable scroll room around a fitted page keeps an off-center zoom anchor
    // attainable, rather than clamping it away until horizontal overflow starts.
    const bounds = scroller.getBoundingClientRect();
    const pageBounds = first.getBoundingClientRect();
    scroller.scrollLeft += pageBounds.left + pageBounds.width / 2 - bounds.left - bounds.width / 2;
    const saved = page?.id ? getPdfPosition(page.id) : null;
    if (saved && !commandedPageRef.current && typeof saved.scrollY === 'number' && saved.scrollY > 0) {
      scroller.scrollTop = Math.min(saved.scrollY, Math.max(0, scroller.scrollHeight - scroller.clientHeight));
    } else {
      scroller.scrollTop = containerSize.height / 2;
    }
    positionedDocumentRef.current = documentSessionId;
  }, [containerSize, documentSessionId, geometryReady, page?.id, pdfPageState.pageOrder, viewport.scale]);

  useEffect(() => {
    const fitKey = useToolDock ? `${documentSessionId}:${containerSize.width}` : documentSessionId;
    if (!documentSessionId || fittedDocumentRef.current === fitKey) return;
    if (!useToolDock && isSidebarOpen && sidebarWidth === 0) return; // Wait for the sidebar ResizeObserver to finish
    if (containerSize.width === 0 || paperDimensions.width === 0 || dimensionsSourceId !== page?.pdfDataId) return;

    // Docked sessions refit whenever the layout width changes: rotating a
    // phone must re-fit to the new width instead of keeping the portrait
    // scale that leaves the page tiny in the middle of the screen. Desktop
    // keeps one stable zoom level per document session.
    const wasFitted = fittedDocumentRef.current !== null;
    const isRotationRefit = useToolDock && wasFitted;
    const scroller = documentScrollRef.current;
    const scrollFraction = isRotationRefit && scroller && scroller.scrollHeight > 0
      ? scroller.scrollTop / scroller.scrollHeight
      : null;

    const availableWidth = Math.max(100, containerSize.width - (!useToolDock && isSidebarOpen ? sidebarWidth : 0));
    const fitZoom = (availableWidth - (useToolDock ? 16 : 40)) / paperDimensions.width;

    notebookEngine.viewport.setZoom(fitZoom);
    notebookEngine.viewport.setPan(0, 0);
    fittedDocumentRef.current = fitKey;

    // Return the reader to the same relative document position after the
    // refit, and re-center the visible page horizontally (the grown layout
    // padding would otherwise leave it half off-screen). The second frame
    // waits for the new scale's layout to commit.
    if (isRotationRefit && scroller) {
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          const pageElement = pageElementRefs.current.get(visiblePageRef.current) ?? pageElementRefs.current.get(1);
          if (pageElement) {
            const bounds = scroller.getBoundingClientRect();
            const pageBounds = pageElement.getBoundingClientRect();
            scroller.scrollLeft += pageBounds.left + pageBounds.width / 2 - bounds.left - bounds.width / 2;
          }
          if (scrollFraction !== null) scroller.scrollTop = scrollFraction * scroller.scrollHeight;
        });
      });
    }
  }, [documentSessionId, dimensionsSourceId, page?.pdfDataId, isSidebarOpen, sidebarWidth, containerSize.width, paperDimensions.width, notebookEngine, useToolDock]);

  // Cache document geometry on layout changes, not on each native scroll rAF.
  const pageFrames = useRef<Array<{ page: number; top: number; bottom: number }>>([]);
  const refreshVisiblePage = useRef<(() => void) | null>(null);
  const frameGeometry = pdfPageState.pageOrder.map(sourcePage => {
    const descriptor = pageDescriptors[sourcePage];
    if (!descriptor) return '';
    const geometry = pdfSurroundingGeometry(descriptor.source, pdfPageState.rotations[sourcePage] ?? 0, descriptor.noteSpace);
    return `${sourcePage}:${geometry.visual.width}:${geometry.visual.height}`;
  }).join('|');
  useLayoutEffect(() => {
    const scroller = documentScrollRef.current;
    if (!scroller) return;
    const bounds = scroller.getBoundingClientRect();
    pageFrames.current = pdfPageState.pageOrder.flatMap(sourcePage => {
      const element = pageElementRefs.current.get(sourcePage);
      if (!element) return [];
      const rect = element.getBoundingClientRect();
      const top = scroller.scrollTop + rect.top - bounds.top;
      return [{ page: sourcePage, top, bottom: top + rect.height }];
    });
    refreshVisiblePage.current?.();
  }, [frameGeometry, viewport.scale, containerSize.width, containerSize.height, paneLayout, geometryReady, isPhone, useToolDock]);

  // Page indication is cheap. Retain editing ownership until scrolling and
  // pointer gestures settle, then load exactly the latest visible page.
  useEffect(() => {
    const scroller = documentScrollRef.current;
    if (!scroller) return;
    let scrollTimer: ReturnType<typeof setTimeout> | null = null;
    const promoteVisiblePage = () => {
      scrollTimer = null;
      if (notebookEngine.input.navigationGestures.active || annotationGestureActive.current || isZooming()) {
        scrollTimer = setTimeout(promoteVisiblePage, 180);
        return;
      }
      if (visiblePageRef.current !== currentPageRef.current) {
        activatePage(visiblePageRef.current);
      }
      if (page?.id) {
        savePdfPosition(page.id, {
          pdfPage: visiblePageRef.current,
          scrollX: scroller.scrollLeft,
          scrollY: scroller.scrollTop,
        });
      }
    };
    const resolveVisiblePage = () => {
      scrollFrameRef.current = null;
      if (commandedPageRef.current) return;
      const top = scroller.scrollTop;
      const bottom = top + scroller.clientHeight;
      const resolved = resolveActivePdfPage(pageFrames.current, top, bottom, visiblePageRef.current);
      if (resolved) retainNearbyPages(resolved);
      if (resolved && resolved !== visiblePageRef.current) { visiblePageRef.current = resolved; setVisiblePage(resolved); }
    };
    const handleScroll = () => {
      if (scrollTimer !== null) clearTimeout(scrollTimer);
      if (isZooming()) {
        scrollTimer = setTimeout(handleScroll, 180);
        return;
      }
      if (scrollFrameRef.current === null) scrollFrameRef.current = requestAnimationFrame(resolveVisiblePage);
      scrollTimer = setTimeout(promoteVisiblePage, 180);
    };
    const handleWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const nextScale = getZoomScale() * Math.exp(-event.deltaY * 0.0015);
      setZoomStable(nextScale, { x: event.clientX, y: event.clientY });
    };
    scroller.addEventListener('scroll', handleScroll, { passive: true });
    scroller.addEventListener('wheel', handleWheel, { passive: false });
    refreshVisiblePage.current = handleScroll;
    const unsubscribeIdle = notebookEngine.input.navigationGestures.onIdle(handleScroll);
    handleScroll();
    return () => {
      scroller.removeEventListener('scroll', handleScroll);
      scroller.removeEventListener('wheel', handleWheel);
      refreshVisiblePage.current = null;
      unsubscribeIdle();
      if (scrollTimer !== null) clearTimeout(scrollTimer);
      if (scrollFrameRef.current !== null) cancelAnimationFrame(scrollFrameRef.current);
      scrollFrameRef.current = null;
    };
  }, [notebookEngine, activatePage, retainNearbyPages, pdfPageState.pageOrder, getZoomScale, setZoomStable, isZooming, geometryReady]);



  // Global Keyboard Shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (isEventOrSelectionInsideAi(e.target)) return;
      if (
        e.target instanceof HTMLInputElement || 
        e.target instanceof HTMLTextAreaElement ||
        (e.target as HTMLElement).isContentEditable
      ) {
        return;
      }

      if (e.key === 'F11') {
        e.preventDefault();
        setNotebookModeLevel(notebookModeLevel === 2 ? 0 : 2);
        return;
      }
      
      if (e.key === 'Escape' && notebookModeLevel > 0) {
        setNotebookModeLevel(0);
      }

      if (workspaceViewMode !== 'edit') {
        if (e.key === 'Escape' && workspaceViewMode === 'present') setWorkspaceViewMode('edit');
        const isZoom = (e.ctrlKey || e.metaKey) && (e.key === '=' || e.key === '+' || e.key === '-' || e.code === 'Equal' || e.code === 'Minus' || e.code === 'NumpadAdd' || e.code === 'NumpadSubtract');
        const isNavigation = e.key === 'ArrowLeft' || e.key === 'ArrowRight';
        if (!isZoom && !isNavigation) return;
      }

      if (e.ctrlKey || e.metaKey || e.altKey) {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
          e.preventDefault();
          if (e.shiftKey) {
            notebookEngine.history.redo();
          } else {
            notebookEngine.history.undo();
          }
        }
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
          e.preventDefault();
          notebookEngine.history.redo();
        }
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c') {
          e.preventDefault();
          notebookEngine.selection.copySelection();
        }
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'x') {
          e.preventDefault();
          notebookEngine.selection.cutSelection();
        }
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v') {
          e.preventDefault();
          notebookEngine.selection.pasteSelection();
        }
        if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === 'b' || e.code === 'KeyB')) {
          if (documentSessionId && currentPage) {
            e.preventDefault();
            void handleToggleBookmark();
          }
        }
        
        // Bug 4: Robust zoom shortcuts
        const isZoomIn = e.key === '=' || e.key === '+' || e.code === 'Equal' || e.code === 'NumpadAdd';
        const isZoomOut = e.key === '-' || e.code === 'Minus' || e.code === 'NumpadSubtract';
        const isZoomFit = e.key === '0' || e.code === 'Digit0' || e.code === 'Numpad0';

        if ((e.ctrlKey || e.metaKey) && isZoomIn) {
          e.preventDefault();
          setZoomStable(notebookEngine.viewport.getState().scale + 0.25);
        }
        if ((e.ctrlKey || e.metaKey) && isZoomOut) {
          e.preventDefault();
          setZoomStable(notebookEngine.viewport.getState().scale - 0.25);
        }
        if ((e.ctrlKey || e.metaKey) && isZoomFit) {
          e.preventDefault();
          notebookEngine.viewport.setPan(0, 0);
          const availableWidth = Math.max(100, containerSize.width - (isSidebarOpen ? sidebarWidth : 0));
          notebookEngine.viewport.setZoom((availableWidth - 40) / paperDimensions.width);
        }
        return;
      }

      const key = e.key.toLowerCase();
      
      switch (key) {
        case 'arrowleft':
          navigateToPage(pdfPageState.pageOrder[Math.max(0, currentOrderIndex - 1)] ?? currentPage);
          break;
        case 'arrowright':
          navigateToPage(pdfPageState.pageOrder[Math.min(pdfPageState.pageOrder.length - 1, currentOrderIndex + 1)] ?? currentPage);
          break;
        case 'v': notebookEngine.tools.setMode('select'); break;
        case 't': notebookEngine.tools.setMode('text'); break;
        case 'p': notebookEngine.tools.setDrawingTool('pen'); break;
        case 'n': notebookEngine.tools.setDrawingTool('pencil'); break;
        case 'h': notebookEngine.tools.setDrawingTool('highlighter'); break;
        case 'm': notebookEngine.tools.setDrawingTool('marker'); break;
        case 'e': notebookEngine.tools.setMode('erase'); break;
        case 'r': notebookEngine.tools.setShapeTool('rectangle'); break;
        case 'o': notebookEngine.tools.setShapeTool('ellipse'); break;
        case 'a': notebookEngine.tools.setShapeTool('arrow'); break;
        case 'l': notebookEngine.tools.setShapeTool('line'); break;
        case 'delete':
        case 'backspace':
          notebookEngine.selection.deleteSelection();
          break;
        case 'escape':
          notebookEngine.selection.clearSelection();
          break;
      }
    };
    
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [currentOrderIndex, currentPage, navigateToPage, notebookEngine, notebookModeLevel, pdfPageState.pageOrder, setNotebookModeLevel, setWorkspaceViewMode, setZoomStable, workspaceViewMode]);

  // Load and Save PDF Page Data
  useLayoutEffect(() => {
    let cancelled = false;
    async function loadPageData() {
      if (!workspace || !notebook || !page) return;
      const pdfPageId = pdfAnnotationStorageId(page.id, currentPage);
      const drawingData = descriptorsRef.current[currentPage]?.drawing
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
  useEffect(() => {
    const timer = setTimeout(() => {
      rasterPending.current = true;
      if (!annotationGestureActive.current) {
        setRasterScale(current => settledPdfScale(current, viewport.scale));
        rasterPending.current = false;
      }
    }, 180);
    return () => clearTimeout(timer);
  }, [viewport.scale]);
  useEffect(() => notebookEngine.onDrawingGestureLifecycle(active => {
    annotationGestureActive.current = active;
    if (!active && rasterPending.current) {
      setRasterScale(current => settledPdfScale(current, notebookEngine.viewport.getState().scale));
      rasterPending.current = false;
    }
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

  useEffect(() => {
    if (!workspace || !notebook || !page) return;

    let drawingSaveTimeout: NodeJS.Timeout | null = null;
    let hasPendingSave = false;
    let pendingData: DrawingData | null = null;

    const flushSave = () => {
      if (hasPendingSave && pendingData) {
        const pdfPageId = pdfAnnotationStorageId(page.id, currentPage);
        useCanvasStore.getState().setSaveStatus('saving');
        void pageAudioPersistence.saveDrawing({ workspaceId: workspace.id, notebookId: notebook.id, pageId: pdfPageId }, pendingData, {
          pdfOwnerPageId: page.id,
          pdfSourcePage: currentPage,
        })
          .then(() => useCanvasStore.getState().setSaveStatus('saved'))
          .catch(error => {
            console.error('[PdfWorkspace] annotation save failed:', error);
            useCanvasStore.getState().setSaveStatus('error');
            useUIStore.getState().showToast('PDF annotations could not be saved.', 'error');
          });
        hasPendingSave = false;
        pendingData = null;
        if (drawingSaveTimeout) {
          clearTimeout(drawingSaveTimeout);
          drawingSaveTimeout = null;
        }
      }
    };

    const scheduleSave = () => {
      if (hydratingScene.current || notebookEngine.getDrawingOwnership().pageId !== pdfAnnotationStorageId(page.id, currentPage)) return;
      hasPendingSave = true;
      pendingData = notebookEngine.getDrawingData();
      if (drawingSaveTimeout) clearTimeout(drawingSaveTimeout);
      
      drawingSaveTimeout = setTimeout(() => {
        flushSave();
      }, 1000);
    };
    const unsubHistory = notebookEngine.history.subscribe((_canUndo, _canRedo, source) => { if (source === 'user') scheduleSave(); });
    const unsubDrawing = notebookEngine.input.onDrawingChange(scheduleSave);

    return () => {
      unsubHistory();
      unsubDrawing();
      flushSave(); // Ensure pending saves are written to disk before unmounting/changing pages
    };
  }, [notebookEngine, workspace, notebook, page, currentPage]);

  // Fit the whole page inside the visible document area (clearing the tool
  // dock and safe-area padding), unlike Fit width which fills horizontally.
  const handleFitPage = useCallback(() => {
    const scroller = documentScrollRef.current;
    if (!scroller || paperDimensions.width === 0 || paperDimensions.height === 0) return;
    const styles = window.getComputedStyle(scroller);
    const availableWidth = scroller.clientWidth - parseFloat(styles.paddingLeft || '0') - parseFloat(styles.paddingRight || '0');
    const availableHeight = scroller.clientHeight - parseFloat(styles.paddingTop || '0') - parseFloat(styles.paddingBottom || '0');
    if (availableWidth <= 0 || availableHeight <= 0) return;
    const fitZoom = Math.min(availableWidth / paperDimensions.width, availableHeight / paperDimensions.height);
    setZoomStable(fitZoom);
    notebookEngine.viewport.setPan(0, 0);
  }, [notebookEngine, paperDimensions.height, paperDimensions.width, setZoomStable]);

  // A quick tap (not a scroll or pinch) on the document in reading mode asks
  // the mobile tool dock to reveal itself.
  const dockTapRef = useRef<{ pointerId: number; x: number; y: number; time: number } | null>(null);
  const handleDockTapStart = useCallback((event: React.PointerEvent) => {
    if (event.pointerType !== 'touch') return;
    dockTapRef.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, time: performance.now() };
  }, []);
  const handleDockTapEnd = useCallback((event: React.PointerEvent) => {
    if (event.pointerType !== 'touch') return;
    const tap = dockTapRef.current;
    dockTapRef.current = null;
    if (!tap || tap.pointerId !== event.pointerId) return;
    const moved = Math.hypot(event.clientX - tap.x, event.clientY - tap.y);
    if (moved > 12 || performance.now() - tap.time > 350) return;
    window.dispatchEvent(new CustomEvent('panvas:dock-reveal'));
  }, []);

  const handleExport = useCallback(async () => {
    if (!workspace || !notebook || !page?.pdfDataId) return;
    try {
      setIsExporting(true);
      await pageAudioPersistence.saveDrawing(
        { workspaceId: workspace.id, notebookId: notebook.id, pageId: pdfAnnotationStorageId(page.id, currentPage) },
        notebookEngine.getDrawingData(),
        { pdfOwnerPageId: page.id, pdfSourcePage: currentPage },
      );
      const result = await exportAnnotatedPdf({
        userId,
        workspaceId: workspace.id,
        notebookId: notebook.id,
        pageId: page.id,
        pdfDataId: page.pdfDataId,
        fileName: page.title,
        pageState: pdfPageState,
      });
      const bytes = new Uint8Array(result.bytes.byteLength);
      bytes.set(result.bytes);
      const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = result.fileName;
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 1_000);
      const message = result.warnings.length > 0
        ? `Exported with warning: ${result.warnings.join(' ')}`
        : `Exported ${result.exportedObjects} annotation object(s).`;
      useUIStore.getState().showToast(message, result.warnings.length > 0 ? 'info' : 'success');
    } catch (error) {
      console.error('[PdfWorkspace] Export failed:', error);
      useUIStore.getState().showToast(error instanceof Error ? error.message : 'PDF export failed.', 'error');
    } finally {
      setIsExporting(false);
    }
  }, [currentPage, notebook, notebookEngine, page, pdfPageState, userId, workspace]);

  const savePdfPageState = useCallback(async (nextState: PdfPageState) => {
    if (!workspace || !page) return;
    await notebookRepository.setPdfPageState(workspace.id, page.id, nextState);
    await loadWorkspaceContents(workspace.id);
  }, [loadWorkspaceContents, page, workspace]);

  const handleRotatePage = useCallback((sourcePage: number, direction: 1 | -1) => {
    void savePdfPageState(rotatePdfPage(pdfPageState, sourcePage, direction)).catch(() => useUIStore.getState().showToast('Page rotation could not be saved.', 'error'));
  }, [pdfPageState, savePdfPageState]);

  const handleMovePage = useCallback((from: number, to: number) => {
    void savePdfPageState(movePdfPage(pdfPageState, from, to)).catch(() => useUIStore.getState().showToast('Page order could not be saved.', 'error'));
  }, [pdfPageState, savePdfPageState]);

  const handleExtractPage = useCallback(async (sourcePage: number) => {
    if (!workspace || !notebook || !page || !pdfDocument) return;
    try {
      const extracted = await extractPdfSourcePage(await pdfDocument.getData(), sourcePage);
      const buffer = extracted.buffer.slice(extracted.byteOffset, extracted.byteOffset + extracted.byteLength) as ArrayBuffer;
      const title = `${page.title.replace(/\.pdf$/i, '')}-page-${sourcePage}.pdf`;
      const stored = await canvasRepository.storePdf(userId, 'temp', title, buffer);
      const created = await notebookRepository.createPage(userId, workspace.id, notebook.id, page.sectionId, title, 'pdf', stored.id);
      await loadWorkspaceContents(workspace.id);
      setActivePage(created.id);
      useUIStore.getState().showToast(`Extracted page ${sourcePage} as a new PDF.`, 'success');
    } catch (extractError) {
      console.error('[PdfWorkspace] page extraction failed:', extractError);
      useUIStore.getState().showToast('PDF page extraction failed.', 'error');
    }
  }, [loadWorkspaceContents, notebook, page, pdfDocument, setActivePage, userId, workspace]);

  const handleLayersChange = useCallback(() => {
    if (hydratingScene.current) return;
    setTextObjects([...notebookEngine.texts.getTexts()]);
    if (!workspace || !notebook || !page) return;
    void pageAudioPersistence.saveDrawing(
      { workspaceId: workspace.id, notebookId: notebook.id, pageId: pdfAnnotationStorageId(page.id, currentPage) },
      notebookEngine.getDrawingData(),
      { pdfOwnerPageId: page.id, pdfSourcePage: currentPage },
    ).catch(error => {
      console.error('[PdfWorkspace] layer save failed:', error);
      useUIStore.getState().showToast('PDF layers could not be saved.', 'error');
    });
  }, [currentPage, notebook, notebookEngine, page, workspace]);

  const handlePageAudioPersisted = useCallback((storagePageId: string, data: DrawingData) => {
    if (!page || storagePageId !== pdfAnnotationStorageId(page.id, currentPage)) return;
    notebookEngine.audio.setAll(data.audioNotes);
  }, [currentPage, notebookEngine, page]);

  // Keep the PDF chrome out of the way while the page is actively edited.
  // Navigation remains available in hand/select mode and is omitted in Present.
  const isPdfInteractionActive = workspaceViewMode === 'present'
    || activeEditor !== null
    || !['hand', 'select'].includes(toolState.mode);
  const showBottomNavigation = workspaceViewMode !== 'present' && !isPdfInteractionActive && !isBottomNavCollapsed;

  if (isLoading) {
    return (
      <main className="h-full bg-panvas-bg-secondary/40 flex items-center justify-center">
        <div className="flex flex-col items-center justify-center text-panvas-text-tertiary">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-panvas-text-primary mb-4"></div>
          Loading PDF...
        </div>
      </main>
    );
  }

  if (error || !pdfDocument) {
    return (
      <main className="h-full bg-panvas-bg-secondary/40 flex items-center justify-center">
        <div className="flex flex-col items-center justify-center text-panvas-text-error">
          {error ? 'Failed to load PDF.' : 'No PDF document attached.'}
        </div>
      </main>
    );
  }

  return (
    <main
      className={`relative flex h-full w-full flex-col overflow-hidden bg-panvas-bg-secondary select-none ${useToolDock ? 'panvas-mobile-docked' : ''}`}
      ref={containerRef}
    >
      {/* Floating Full Page exit control: with the dock auto-hidden in reading
          mode this pill is the always-visible way out of Full Page. */}
      {useToolDock && workspaceViewMode !== 'present' && notebookModeLevel === 2 && (
        <div className="panvas-layer-toolbar absolute right-2 top-2 z-40 pointer-events-auto">
          <NotebookWorkspaceControls focusOnly />
        </div>
      )}
      {!useToolDock && workspaceViewMode !== 'present' && notebookModeLevel === 2 && <div className="panvas-pdf-fullpage-controls panvas-layer-toolbar panvas-floating-surface absolute z-40 flex items-center gap-1 p-1">
        <button type="button" aria-label="PDF pages" className="panvas-icon-control" onClick={() => setIsSidebarOpen(value => !value)}><PanelLeftOpen size={18} /></button>
        <button type="button" className="min-w-0 whitespace-nowrap px-2 text-xs" onClick={() => setMobileControlsOpen(value => !value)} aria-label="PDF page controls">{currentOrderIndex + 1} / {numPages}</button>
        <button type="button" aria-label="Open page and view inspector" className="panvas-icon-control" onClick={togglePropertiesPanel}><PanelRight size={18} /></button>
        <NotebookWorkspaceControls focusOnly embedded />
      </div>}
      {useToolDock && mobileControlsOpen && <div className="panvas-pdf-controls-sheet panvas-mobile-sheet panvas-overlay">
        <button type="button" className="panvas-sheet-close" onClick={() => setMobileControlsOpen(false)}>Done</button>
        <BottomNavigation
          page={currentOrderIndex + 1}
          totalPages={numPages}
          onPageChange={orderPage => navigateToPage(pdfPageState.pageOrder[orderPage - 1] ?? currentPage)}
          engine={notebookEngine}
          zoom={viewport.scale}
          onZoom={setZoomStable}
          onExport={handleExport}
          isExporting={isExporting}
          documentId={documentSessionId ?? undefined}
          currentPage={currentPage}
          workspaceId={workspace?.id}
          onToggleBookmark={handleToggleBookmark}
        />
      </div>}
      {/* UI Overlays */}
      <div className="panvas-layer-toolbar pointer-events-none absolute inset-0 flex p-4 justify-between pointer-events-none">
        
        {/* Left: Sidebar (mounted only when open) */}
        {workspaceViewMode !== 'present' && isSidebarOpen && <div
          ref={sidebarRef}
          className={`panvas-pdf-sidebar panvas-floating-surface pointer-events-auto h-full max-h-[calc(100vh-2rem)] w-48 overflow-y-auto xl:w-64 ${isPhone ? 'panvas-mobile-sheet panvas-overlay' : ''}`}
        >
          <PdfThumbnailSidebar 
            pdfDocument={pdfDocument} 
            numPages={numPages} 
            currentPage={visiblePage}
            onPageChange={sourcePage => { navigateToPage(sourcePage); if (isPhone) setIsSidebarOpen(false); }}
            isSidebarOpen={isSidebarOpen}
            setIsSidebarOpen={setIsSidebarOpen}
            engine={notebookEngine}
            documentId={documentSessionId ?? undefined}
            pageOrder={pdfPageState.pageOrder}
            rotations={pdfPageState.rotations}
            onRotatePage={handleRotatePage}
            onExtractPage={handleExtractPage}
            onMovePage={handleMovePage}
          />
        </div>}

        {/* Bug 1: Persistent Reopen Button when sidebar is closed */}
        {!useToolDock && !isSidebarOpen && workspaceViewMode !== 'present' && (
          <div className="absolute left-4 top-4 pointer-events-auto">
            <button 
              type="button"
              onClick={() => setIsSidebarOpen(true)}
              className="panvas-floating-surface panvas-icon-control h-10 w-10 rounded-lg focus-ring"
              title="Open Sidebar"
              aria-label="Open Sidebar"
            >
              <PanelLeftOpen size={18} />
            </button>
          </div>
        )}
        
        {/* Center: Top Toolbar */}
        {!useToolDock && <div className="flex-1 flex flex-col justify-between items-center min-w-0 px-4 h-full">
          {/* Top: Notebook Floating Toolbar */}
          <div className="pointer-events-auto mt-2 w-full flex justify-center">
            {workspaceViewMode === 'edit' && <NotebookFloatingToolbar
              engine={notebookEngine}
              editor={activeEditor} 
              saveKey={page ? pdfAnnotationStorageId(page.id, currentPage) : undefined}
              workspaceId={workspace?.id}
            />}
          </div>
          
        </div>

        }
        {/* Dock controls in the reserved bottom chrome band. */}
        {!useToolDock && workspaceViewMode !== 'present' && !isPdfInteractionActive && (
          <div className="pointer-events-auto absolute bottom-3 left-1/2 z-30 flex -translate-x-1/2 items-end gap-1">
            {showBottomNavigation && <BottomNavigation
              page={currentOrderIndex + 1}
              totalPages={numPages}
              onPageChange={orderPage => navigateToPage(pdfPageState.pageOrder[orderPage - 1] ?? currentPage)}
              engine={notebookEngine}
              zoom={viewport.scale}
              onZoom={setZoomStable}
              onExport={handleExport}
              isExporting={isExporting}
              documentId={documentSessionId ?? undefined}
              currentPage={currentPage}
              workspaceId={workspace?.id}
              onToggleBookmark={handleToggleBookmark}
            />}
            <button
              type="button"
              onClick={() => setIsBottomNavCollapsed(value => !value)}
              className="panvas-floating-surface flex h-8 w-8 items-center justify-center text-panvas-text-secondary transition-colors hover:bg-panvas-bg-hover hover:text-panvas-text-primary focus-ring"
              aria-expanded={showBottomNavigation}
              aria-label={showBottomNavigation ? 'Collapse PDF controls' : 'Expand PDF controls'}
              title={showBottomNavigation ? 'Collapse PDF controls' : 'Expand PDF controls'}
            >
              {showBottomNavigation ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
            </button>
          </div>
        )}

        {!useToolDock && workspaceViewMode !== 'present' && <div className="pointer-events-auto mt-2 flex self-start items-start gap-1.5">
          <NotebookPageUtilities engine={notebookEngine} workspaceId={workspace?.id} notebookId={notebook?.id} ownerId={page ? pdfAnnotationStorageId(page.id, currentPage) : undefined} editable={workspaceViewMode === 'edit'} onPageDataPersisted={handlePageAudioPersisted} onChange={handleLayersChange} compact={containerSize.width < 900} />
          <button
            type="button"
            onClick={togglePropertiesPanel}
            aria-pressed={isPropertiesPanelOpen}
            className={`${iconButtonClass} panvas-floating-surface ${isPropertiesPanelOpen ? 'bg-panvas-bg-active text-panvas-text-primary' : ''}`}
            title="Toggle Page Properties"
            aria-label="Open page and view inspector"
          >
            <PanelRight size={16} />
          </button>
          {notebookModeLevel !== 2 && <NotebookWorkspaceControls focusOnly embedded />}
        </div>}
      </div>

      {useToolDock && workspaceViewMode !== 'present' && notebookModeLevel !== 2 && (
        <div className="panvas-mobile-document-header">
          <button
            type="button"
            className="min-w-0 flex-1 truncate text-left text-xs font-medium focus-ring"
            onClick={() => setMobileControlsOpen(value => !value)}
            aria-label="PDF page controls"
            title="PDF page controls"
          >
            {currentOrderIndex + 1} / {numPages}
          </button>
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
          <button
            type="button"
            onClick={() => setZoomStable((containerSize.width - 16) / paperDimensions.width)}
            className="shrink-0 whitespace-nowrap px-2 max-[419px]:px-1.5 text-xs focus-ring"
            aria-label="Fit PDF width"
          >
            <span className="max-[419px]:hidden">Fit width</span>
            <span className="hidden max-[419px]:inline">Fit</span>
          </button>
          <button
            type="button"
            className="panvas-icon-control focus-ring"
            onClick={togglePropertiesPanel}
            aria-label="Open page and view inspector"
            aria-expanded={isPropertiesPanelOpen}
          >
            <PanelRight size={18} />
          </button>
          <NotebookPageUtilities
            engine={notebookEngine}
            workspaceId={workspace?.id}
            notebookId={notebook?.id}
            ownerId={page ? pdfAnnotationStorageId(page.id, currentPage) : undefined}
            editable={workspaceViewMode === 'edit'}
            onPageDataPersisted={handlePageAudioPersisted}
            onChange={handleLayersChange}
            compact
          />
          <NotebookWorkspaceControls focusOnly embedded />
        </div>
      )}

      <div
        ref={documentScrollRef}
        data-panvas-scroll-viewport
        style={{ overflowAnchor: 'none' }}
        onPointerDownCapture={handleDockTapStart}
        onPointerUp={handleDockTapEnd}
        className={useToolDock ? 'panvas-pdf-docked-viewport relative min-h-0 flex-1 overflow-auto p-2' : 'absolute inset-0 overflow-auto px-8 pb-28 pt-28'} aria-label="PDF document pages">
        <div className="mx-auto flex min-w-max flex-col items-center gap-8" style={{ width: 'max-content', paddingInline: containerSize.width / 2, paddingBlock: containerSize.height / 2 }}>
          {!geometryReady && <div className="flex min-h-[40vh] items-center justify-center text-sm text-panvas-text-tertiary">Preparing stable page layout…</div>}
          {geometryReady && (!isPhone && paneLayout === 'two-page'
            ? pdfPageState.pageOrder.reduce<number[][]>((rows, sourcePage, index) => {
                if (index % 2 === 0) rows.push([sourcePage]); else rows[rows.length - 1].push(sourcePage);
                return rows;
              }, [])
            : pdfPageState.pageOrder.map(sourcePage => [sourcePage])
          ).map(row => (
            <div key={row.join('-')} className="flex items-start justify-center gap-6">
              {row.map(sourcePage => {
                const descriptor = pageDescriptors[sourcePage] ?? { source: { width: 794, height: 1123 }, noteSpace: resolvePageNoteSpace({}), drawing: createEmptyDrawingData() };
                const rotation = pdfPageState.rotations[sourcePage] ?? 0;
                const active = sourcePage === currentPage;
                const geometry = pdfSurroundingGeometry(descriptor.source, rotation, active && activeSceneReady ? noteSpace : descriptor.noteSpace);
                return <div
                  key={sourcePage}
                  ref={element => { if (element) pageElementRefs.current.set(sourcePage, element); else pageElementRefs.current.delete(sourcePage); }}
                  data-pdf-source-page={sourcePage}
                  onPointerDownCapture={event => {
                    if (active || annotationGestureActive.current || notebookEngine.input.navigationGestures.active || isZooming()) return;
                    // A native Hand flick must not snap the page to its top or
                    // transfer an editing runtime while the finger is scrolling.
                    if (event.pointerType === 'touch' && toolState.mode === 'hand') return;
                    flushSync(() => activatePage(sourcePage));
                    // The original target was the static surface. Route this
                    // first event to the newly mounted owner so no stroke is lost.
                    notebookEngine.input.routeOverlayPointerDown(event.nativeEvent);
                  }}
                  className={`relative shrink-0 bg-white shadow-2xl ${active ? 'ring-2 ring-panvas-accent-blue/35' : ''}`}
                  style={{ width: geometry.visual.width * viewport.scale, height: geometry.visual.height * viewport.scale, backgroundColor: fullDarkView ? fullDarkSurfaceColor('#ffffff') : '#ffffff', contain: 'layout style' }}
                >
                  <LazyPdfPageContent resident={active || Math.abs(pdfPageState.pageOrder.indexOf(sourcePage) - residentOrderIndex) <= pdfResidentRadius}>
                    <div className="absolute" style={{ left: geometry.pdf.x * viewport.scale, top: geometry.pdf.y * viewport.scale, width: geometry.pdf.width * viewport.scale, height: geometry.pdf.height * viewport.scale }}>
                      <div style={{ width: geometry.pdf.width * rasterScale, height: geometry.pdf.height * rasterScale, transform: `scale(${viewport.scale / rasterScale})`, transformOrigin: 'top left' }}>
                        <PdfPageRenderer pdfDocument={pdfDocument} pageNumber={sourcePage} scale={rasterScale} rotation={rotation} />
                      </div>
                    </div>
                    {active && <>
                      <div className="absolute left-0 top-0" style={{ width: geometry.visual.width, height: geometry.visual.height, transform: `scale(${viewport.scale})`, transformOrigin: 'top left' }}>
                      <canvas
                        ref={canvasRef}
                        className={`panvas-colored-content panvas-layer-canvas-decoration absolute inset-0 h-full w-full touch-none ${toolState.mode === 'hand' ? 'cursor-grab active:cursor-grabbing' : toolState.mode === 'text' ? 'cursor-text' : toolState.mode === 'select' ? 'cursor-default' : ''}`}
                        style={{ cursor: resolveDocumentToolCursor(toolState), visibility: activeSceneReady ? 'visible' : 'hidden' }}
                      />
                      </div>
                      {activeSceneReady && textObjects.filter(object => notebookEngine.layers.isVisible(object.layerId)).map(obj => (
                        <FloatingTextEditor
                          key={obj.id}
                          object={obj}
                          engine={notebookEngine}
                          scale={viewport.scale}
                          pdfPlacement={{ rotation, sourceDimensions: geometry.sheet, sourceOffset: geometry.offset }}
                          toolMode={notebookEngine.layers.isEditable(obj.layerId) ? toolState.mode : 'hand'}
                          onFocus={handlePrimaryEditorFocus}
                          onBlur={() => setActiveEditor(null)}
                        />
                      ))}
                    </>}
                    <PdfStaticAnnotationLayer drawing={descriptor.drawing} geometry={geometry} rotation={rotation} scale={viewport.scale} rasterScale={rasterScale} sourcePage={sourcePage} decodedSource={notebookEngine.images} onImagesReady={registerStaticImages} hidden={active && activeSceneReady} />
                  </LazyPdfPageContent>
                  {geometry.noteSpace.top + geometry.noteSpace.right + geometry.noteSpace.bottom + geometry.noteSpace.left > 0 && <div className="pointer-events-none absolute border border-panvas-border-subtle" style={{ left: geometry.pdf.x * viewport.scale, top: geometry.pdf.y * viewport.scale, width: geometry.pdf.width * viewport.scale, height: geometry.pdf.height * viewport.scale }} />}
                </div>;
              })}
            </div>
          ))}
        </div>
      </div>
      {useToolDock && workspaceViewMode === 'edit' && <div className="panvas-mobile-tool-dock"><NotebookFloatingToolbar
        engine={notebookEngine} editor={activeEditor} saveKey={page ? pdfAnnotationStorageId(page.id, currentPage) : undefined} workspaceId={workspace?.id}
        holdDockVisible={mobileControlsOpen || isPropertiesPanelOpen}
        overflowActions={<>
          <NotebookWorkspaceControls focusOnly embedded showLabel />
          <button type="button" className="flex min-h-11 w-full items-center gap-3 rounded-lg px-3 text-left text-sm hover:bg-panvas-bg-hover focus-ring" aria-label="PDF pages" onClick={() => setIsSidebarOpen(value => !value)}><PanelLeftOpen size={18} />PDF pages</button>
          <button type="button" className="flex min-h-11 w-full items-center gap-3 rounded-lg px-3 text-left text-sm hover:bg-panvas-bg-hover focus-ring" aria-label="PDF page controls" onClick={() => setMobileControlsOpen(true)}><BookOpen size={18} />Page {currentOrderIndex + 1} of {numPages} · Zoom and export</button>
          <button type="button" className="flex min-h-11 w-full items-center gap-3 rounded-lg px-3 text-left text-sm hover:bg-panvas-bg-hover focus-ring" aria-label="Fit PDF width" onClick={() => setZoomStable((containerSize.width - 16) / paperDimensions.width)}><Maximize2 size={18} />Fit width</button>
          <button type="button" className="flex min-h-11 w-full items-center gap-3 rounded-lg px-3 text-left text-sm hover:bg-panvas-bg-hover focus-ring" aria-label="Fit PDF page" onClick={handleFitPage}><Scan size={18} />Fit page</button>
          <button type="button" className="flex min-h-11 w-full items-center gap-3 rounded-lg px-3 text-left text-sm hover:bg-panvas-bg-hover focus-ring" aria-label="Open page and view inspector" onClick={togglePropertiesPanel}><PanelRight size={18} />Page and view</button>
        </>}
        pageUtilities={<NotebookPageUtilities engine={notebookEngine} workspaceId={workspace?.id} notebookId={notebook?.id} ownerId={page ? pdfAnnotationStorageId(page.id, currentPage) : undefined} editable onPageDataPersisted={handlePageAudioPersisted} onChange={handleLayersChange} compact />}
      /></div>}
      {isPropertiesPanelOpen && workspaceViewMode !== 'present' && <WorkspaceViewInspectorPanel onClose={togglePropertiesPanel}><PdfNoteSpaceControl engine={notebookEngine} /></WorkspaceViewInspectorPanel>}
      {workspaceViewMode === 'present' && <PresentationOverlay />}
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
  onExport: () => void;
  isExporting: boolean;
  documentId?: string | null;
  currentPage?: number;
  workspaceId?: string | null;
  onToggleBookmark?: () => void;
}

export function BottomNavigation({ 
  page, totalPages, onPageChange, engine, zoom, onZoom, onExport, isExporting,
  documentId, currentPage, workspaceId, onToggleBookmark
}: BottomNavigationProps) { 
  const total = totalPages > 0 ? totalPages : 1;
  const zoomPercent = Math.round(zoom * 100);

  const handleZoomOut = () => onZoom(zoom - 0.25);
  const handleZoomIn = () => onZoom(zoom + 0.25);

  // Subscribed, not a bare render-time read. `engine.tools.getState()` on its own gives the
  // value at first paint and never updates: this button showed a stale highlight, and its
  // toggle then computed the wrong target mode from it.
  const isHandTool = useToolState(engine).mode === 'hand';

  // Active page to check for bookmark: prefer explicit currentPage prop, fallback to page (1-based order)
  const activeBookmarkPage = currentPage ?? page;
  const isBookmarked = useBookmarkStore((s) =>
    documentId && activeBookmarkPage ? s.isBookmarked(documentId, activeBookmarkPage) : false
  );

  const handleToggle = onToggleBookmark ?? (() => {
    if (!documentId || !activeBookmarkPage) return;
    if (engine?.history) {
      void toggleBookmarkWithHistory(engine.history, {
        documentId,
        pageIdOrNumber: activeBookmarkPage,
        documentType: 'pdf',
        pageNumber: activeBookmarkPage,
        title: `Page ${activeBookmarkPage}`,
        workspaceId,
      });
    } else {
      void useBookmarkStore.getState().toggleBookmark(
        documentId,
        activeBookmarkPage,
        'pdf',
        activeBookmarkPage,
        `Page ${activeBookmarkPage}`,
        workspaceId
      );
    }
  });

  return (
    <div className="panvas-floating-surface flex max-w-[calc(100vw-2rem)] flex-wrap items-center justify-center gap-1.5 p-1.5" role="toolbar" aria-label="PDF page controls">
      <div className="panvas-control-group" role="group" aria-label="Page navigation">
        <button type="button" onClick={() => onPageChange(Math.max(1, page - 1))} className={iconButtonClass} aria-label="Previous page"><ChevronLeft size={16} /></button>
        <span className="min-w-[60px] text-center text-xs text-panvas-text-secondary">{page} / {total}</span>
        <button type="button" onClick={() => onPageChange(Math.min(total, page + 1))} className={iconButtonClass} aria-label="Next page"><ChevronRight size={16} /></button>
      </div>
      <div className="panvas-control-group" role="group" aria-label="Zoom">
        <button type="button" onClick={handleZoomOut} className={iconButtonClass} aria-label="Zoom out"><Minus size={16} /></button>
        <span className="min-w-[48px] text-center text-xs text-panvas-text-secondary">{zoomPercent}%</span>
        <button type="button" onClick={handleZoomIn} className={iconButtonClass} aria-label="Zoom in"><Plus size={16} /></button>
      </div>
      <div className="panvas-control-group" role="group" aria-label="PDF utilities">
        <button
          type="button"
          onClick={() => {
            engine.tools.setMode(isHandTool ? 'select' : 'hand');
          }}
          className={`${iconButtonClass} ${isHandTool ? 'bg-panvas-bg-active text-panvas-text-primary' : ''}`}
          title="Pan Tool"
          aria-label="Pan Tool"
        >
          <Hand size={15} />
        </button>
        <button
          type="button"
          onClick={handleToggle}
          className={`${iconButtonClass} ${isBookmarked ? 'text-panvas-accent-blue bg-panvas-bg-active' : ''}`}
          title={isBookmarked ? 'Remove bookmark' : 'Bookmark this page'}
          aria-label={isBookmarked ? 'Remove bookmark' : 'Bookmark this page'}
          aria-pressed={isBookmarked}
          data-testid="pdf-bookmark-toggle-button"
        >
          <Bookmark size={15} className={isBookmarked ? 'text-panvas-accent-blue fill-current' : ''} />
        </button>
        <button type="button" onClick={onExport} disabled={isExporting} className={iconButtonClass} title="Export annotated PDF" aria-label="Export annotated PDF">
          <Download size={15} />
        </button>
      </div>
    </div>
  ); 
}

/** A page-local command for the currently active source page. */
function PdfNoteSpaceControl({ engine }: { engine: NotebookEngine }) {
  const [properties, setProperties] = useState(engine.getProperties());
  useEffect(() => { setProperties(engine.getProperties()); return engine.onPropertiesChange(setProperties); }, [engine]);
  const update = (updates: Partial<typeof properties>) => {
    const before = engine.getProperties();
    const after = { ...before, ...updates };
    engine.history.push({ description: 'Change PDF research space', execute: () => engine.setProperties(after), undo: () => engine.setProperties(before) });
  };
  return <NoteSpaceControl properties={properties} onChange={update} />;
}
