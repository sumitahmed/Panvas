import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'wouter';
import { useShallow } from 'zustand/react/shallow';
import {
  ArrowLeftRight,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Maximize2,
  Minus,
  Plus,
  Rows2,
  Search,
  X,
} from 'lucide-react';
import { InactivePagePreview } from '@/components/notebook/InactivePagePreview';
import { PdfPageRenderer } from '@/components/pdf/PdfPageRenderer';
import { ViewportErrorBoundary } from '@/components/ui/ErrorBoundary';
import { usePdfDocument } from '@/hooks/usePdfDocument';
import { resolvePageDimensions, resolvePageProperties } from '@/lib/pageProperties';
import {
  clampSecondaryZoom,
  DEFAULT_SECONDARY_ZOOM,
  getSecondaryTargetKey,
  normalizeSecondaryTarget,
  planSplitPaneSwap,
  type SplitPaneTarget,
  type SplitPaneTargetKind,
} from '@/lib/splitScreenState';
import { normalizePdfPageState } from '@/services/pdf/pdfPageState';
import { useLayoutStore } from '@/stores/layoutStore';
import { useUIStore } from '@/stores/uiStore';
import { useWorkspaceStore } from '@/stores/workspaceStore';
import { getSuggestedReferencePage } from './ReferencePagePane';
import { promoteSplitTargetFullscreen } from './workspaceFullscreenActions';
import type { NotebookPage, PdfPageRotation } from '@/types/notebook';

const DocxDocumentWorkspace = lazy(() =>
  import('@/components/office/DocxDocumentWorkspace').then(m => ({ default: m.DocxDocumentWorkspace })),
);
const PptxSlideWorkspace = lazy(() =>
  import('@/components/slides/PptxSlideWorkspace').then(m => ({ default: m.PptxSlideWorkspace })),
);
const LectureVideoPlayer = lazy(() =>
  import('@/components/video/LectureVideoPlayer').then(m => ({ default: m.LectureVideoPlayer })),
);

interface PickerItem {
  id: string;
  kind: SplitPaneTargetKind;
  title: string;
  subtitle?: string;
}

const KIND_BADGE: Record<SplitPaneTargetKind, { label: string; className: string }> = {
  'notebook-page': {
    label: 'NOTE',
    className: 'border-panvas-accent-blue/30 bg-panvas-accent-blue/10 text-panvas-accent-blue',
  },
  pdf: {
    label: 'PDF',
    className: 'border-panvas-accent-rose/30 bg-panvas-accent-rose/10 text-panvas-accent-rose',
  },
  'word-doc': {
    label: 'DOCX',
    className: 'border-panvas-accent-violet/30 bg-panvas-accent-violet/10 text-panvas-accent-violet',
  },
  'slide-deck': {
    label: 'SLIDES',
    className: 'border-panvas-accent-amber/30 bg-panvas-accent-amber/10 text-panvas-accent-amber',
  },
  video: {
    label: 'VIDEO',
    className: 'border-panvas-accent-emerald/30 bg-panvas-accent-emerald/10 text-panvas-accent-emerald',
  },
};

function PdfSplitPageSlot({
  pdfDocument,
  pageNumber,
  displayIndex,
  rotation,
  zoom,
  fallbackSize,
  scrollRoot,
  onBecameVisible,
  registerRef,
}: {
  pdfDocument: NonNullable<ReturnType<typeof usePdfDocument>['pdfDocument']>;
  pageNumber: number;
  displayIndex: number;
  rotation: PdfPageRotation;
  zoom: number;
  fallbackSize: { width: number; height: number };
  scrollRoot: HTMLDivElement | null;
  onBecameVisible: (displayIndex: number, visible: boolean) => void;
  registerRef: (displayIndex: number, node: HTMLDivElement | null) => void;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [isVisible, setIsVisible] = useState(displayIndex <= 2);
  const [pageSize, setPageSize] = useState(fallbackSize);

  useEffect(() => {
    setPageSize(fallbackSize);
  }, [fallbackSize.width, fallbackSize.height]);

  useEffect(() => {
    const node = hostRef.current;
    if (!node) return;
    const observer = new IntersectionObserver(
      entries => {
        for (const entry of entries) {
          setIsVisible(entry.isIntersecting);
          onBecameVisible(displayIndex, entry.isIntersecting);
        }
      },
      {
        root: scrollRoot,
        rootMargin: '420px 0px',
        threshold: 0.05,
      },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [displayIndex, onBecameVisible, scrollRoot]);

  useEffect(() => {
    if (!isVisible) return;
    let mounted = true;
    void pdfDocument.getPage(pageNumber).then(pdfPage => {
      if (!mounted) return;
      const viewport = pdfPage.getViewport({ scale: 1, rotation: ((pdfPage.rotate ?? 0) + rotation) % 360 });
      setPageSize({ width: viewport.width, height: viewport.height });
    }).catch(() => {});
    return () => {
      mounted = false;
    };
  }, [isVisible, pageNumber, pdfDocument, rotation]);

  const setNodeRef = useCallback(
    (node: HTMLDivElement | null) => {
      hostRef.current = node;
      registerRef(displayIndex, node);
    },
    [displayIndex, registerRef],
  );

  return (
    <div
      ref={setNodeRef}
      data-split-pdf-page={displayIndex}
      className="mx-auto shrink-0 overflow-hidden rounded-sm border border-panvas-border-subtle bg-panvas-bg-elevated shadow-sm"
      style={{ width: Math.max(1, Math.round(pageSize.width * zoom)), height: Math.max(1, Math.round(pageSize.height * zoom)) }}
    >
      {isVisible ? (
        <PdfPageRenderer pdfDocument={pdfDocument} pageNumber={pageNumber} scale={zoom} rotation={rotation} />
      ) : (
        <div className="flex h-full w-full items-center justify-center text-xs font-mono tabular-nums text-panvas-text-tertiary">
          Page {displayIndex}
        </div>
      )}
    </div>
  );
}

function PdfSplitPreview({ page, zoom }: { page: NotebookPage; zoom: number }) {
  const { pdfDocument, numPages, isLoading, error } = usePdfDocument(page.pdfDataId);
  const [fallbackSize, setFallbackSize] = useState({ width: 794, height: 1123 });
  const [currentDisplayPage, setCurrentDisplayPage] = useState(1);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const slotRefs = useRef(new Map<number, HTMLDivElement>());
  const visibleMapRef = useRef(new Map<number, boolean>());

  const pdfState = useMemo(() => normalizePdfPageState(page.pdfPageState, numPages), [numPages, page.pdfPageState]);
  const orderedPages = pdfState.pageOrder;
  const firstPageNum = orderedPages[0] ?? 1;
  const firstRotation = pdfState.rotations[firstPageNum] ?? 0;

  useEffect(() => {
    setCurrentDisplayPage(1);
    visibleMapRef.current.clear();
  }, [page.id, page.pdfDataId]);

  useEffect(() => {
    if (!pdfDocument) return;
    let mounted = true;
    void pdfDocument.getPage(firstPageNum).then(pdfPage => {
      if (!mounted) return;
      const viewport = pdfPage.getViewport({ scale: 1, rotation: ((pdfPage.rotate ?? 0) + firstRotation) % 360 });
      setFallbackSize({ width: viewport.width, height: viewport.height });
    }).catch(() => {});
    return () => {
      mounted = false;
    };
  }, [firstPageNum, firstRotation, pdfDocument]);

  const registerRef = useCallback((displayIndex: number, node: HTMLDivElement | null) => {
    if (node) slotRefs.current.set(displayIndex, node);
    else slotRefs.current.delete(displayIndex);
  }, []);

  const handleVisible = useCallback((displayIndex: number, visible: boolean) => {
    visibleMapRef.current.set(displayIndex, visible);
    const activeEntries = [...visibleMapRef.current.entries()]
      .filter(([, isVis]) => isVis)
      .map(([idx]) => idx)
      .sort((a, b) => a - b);
    if (activeEntries.length > 0) {
      setCurrentDisplayPage(activeEntries[0]);
    }
  }, []);

  const jumpToPage = useCallback((nextIndex: number) => {
    const clamped = Math.max(1, Math.min(orderedPages.length || 1, nextIndex));
    setCurrentDisplayPage(clamped);
    const target = slotRefs.current.get(clamped);
    target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [orderedPages.length]);

  if (isLoading) {
    return <div className="flex h-full items-center justify-center text-xs text-panvas-text-tertiary">Loading PDF split view…</div>;
  }
  if (error || !pdfDocument) {
    return <div className="flex h-full items-center justify-center px-6 text-center text-xs text-panvas-accent-rose">Unable to render this PDF in split view.</div>;
  }

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden">
      <div className="flex h-8 shrink-0 items-center justify-between border-b border-panvas-border-subtle bg-panvas-bg-primary/90 px-3 text-2xs text-panvas-text-secondary">
        <span className="truncate">{page.title}</span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={currentDisplayPage <= 1}
            onClick={() => jumpToPage(currentDisplayPage - 1)}
            className="panvas-icon-control h-6 w-6 disabled:opacity-40 focus-ring"
            aria-label="Previous PDF split page"
            title="Previous page"
          >
            <ChevronLeft size={13} />
          </button>
          <span className="min-w-[3.5rem] text-center font-mono tabular-nums text-[11px] text-panvas-text-primary">
            {currentDisplayPage} / {Math.max(1, orderedPages.length)}
          </span>
          <button
            type="button"
            disabled={currentDisplayPage >= orderedPages.length}
            onClick={() => jumpToPage(currentDisplayPage + 1)}
            className="panvas-icon-control h-6 w-6 disabled:opacity-40 focus-ring"
            aria-label="Next PDF split page"
            title="Next page"
          >
            <ChevronRight size={13} />
          </button>
        </div>
      </div>
      <div ref={scrollContainerRef} className="flex-1 space-y-4 overflow-auto p-4">
        {orderedPages.map((pageNumber, idx) => (
          <PdfSplitPageSlot
            key={`${page.id}:${pageNumber}`}
            pdfDocument={pdfDocument}
            pageNumber={pageNumber}
            displayIndex={idx + 1}
            rotation={pdfState.rotations[pageNumber] ?? 0}
            zoom={zoom}
            fallbackSize={fallbackSize}
            scrollRoot={scrollContainerRef.current}
            onBecameVisible={handleVisible}
            registerRef={registerRef}
          />
        ))}
      </div>
    </div>
  );
}

function PaneLoadingFallback({ label }: { label: string }) {
  return (
    <div role="status" aria-live="polite" className="flex h-full w-full items-center justify-center bg-panvas-bg-secondary p-6 text-xs text-panvas-text-tertiary">
      {label}
    </div>
  );
}

export function SplitSecondaryPane() {
  const [location, setLocation] = useLocation();
  const showToast = useUIStore(s => s.showToast);

  const {
    paneLayout,
    secondaryPageId,
    secondaryTarget,
    hasExplicitReferenceSelection,
    secondaryZoomByKey,
    setSecondaryTarget,
    setSuggestedSecondaryPageId,
    setSecondaryZoom,
    toggleSplitOrientation,
    closeSplitPane,
  } = useLayoutStore(
    useShallow(s => ({
      paneLayout: s.paneLayout,
      secondaryPageId: s.secondaryPageId,
      secondaryTarget: s.secondaryTarget,
      hasExplicitReferenceSelection: s.hasExplicitReferenceSelection,
      secondaryZoomByKey: s.secondaryZoomByKey,
      setSecondaryTarget: s.setSecondaryTarget,
      setSuggestedSecondaryPageId: s.setSuggestedSecondaryPageId,
      setSecondaryZoom: s.setSecondaryZoom,
      toggleSplitOrientation: s.toggleSplitOrientation,
      closeSplitPane: s.closeSplitPane,
    })),
  );

  const {
    activePageId,
    activeWorkspaceId,
    notebookPages,
    notebooks,
    notebookSections,
    workspaces,
    setActivePage,
  } = useWorkspaceStore(
    useShallow(s => ({
      activePageId: s.activePageId,
      activeWorkspaceId: s.activeWorkspaceId,
      notebookPages: s.notebookPages,
      notebooks: s.notebooks,
      notebookSections: s.notebookSections,
      workspaces: s.workspaces,
      setActivePage: s.setActivePage,
    })),
  );

  const [isPickerOpen, setIsPickerOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [wordDocItems, setWordDocItems] = useState<PickerItem[]>([]);
  const [slideDeckItems, setSlideDeckItems] = useState<PickerItem[]>([]);
  const [videoItems, setVideoItems] = useState<PickerItem[]>([]);
  const [isLoadingExternal, setIsLoadingExternal] = useState(false);
  const pickerRef = useRef<HTMLDivElement>(null);
  const pickerTriggerRef = useRef<HTMLButtonElement>(null);

  const activePage = useMemo(() => notebookPages.find(page => page.id === activePageId), [activePageId, notebookPages]);
  const suggestedPage = useMemo(() => getSuggestedReferencePage(activePage, notebookPages), [activePage, notebookPages]);

  const resolvedTarget = useMemo<SplitPaneTarget | null>(() => {
    const normalized = normalizeSecondaryTarget(secondaryTarget, secondaryPageId, notebookPages);
    if (hasExplicitReferenceSelection && normalized) {
      if ((normalized.kind === 'notebook-page' || normalized.kind === 'pdf') && normalized.id === activePageId) {
        return suggestedPage
          ? { kind: suggestedPage.type === 'pdf' ? 'pdf' : 'notebook-page', id: suggestedPage.id, title: suggestedPage.title }
          : null;
      }
      return normalized;
    }
    if (normalized && normalized.kind !== 'notebook-page' && normalized.kind !== 'pdf') {
      return normalized;
    }
    if (suggestedPage) {
      return {
        kind: suggestedPage.type === 'pdf' ? 'pdf' : 'notebook-page',
        id: suggestedPage.id,
        title: suggestedPage.title,
      };
    }
    return normalized;
  }, [activePageId, hasExplicitReferenceSelection, notebookPages, secondaryPageId, secondaryTarget, suggestedPage]);

  useEffect(() => {
    if (!hasExplicitReferenceSelection && !secondaryTarget && suggestedPage && suggestedPage.id !== secondaryPageId) {
      setSuggestedSecondaryPageId(suggestedPage.id);
    }
  }, [hasExplicitReferenceSelection, secondaryPageId, secondaryTarget, setSuggestedSecondaryPageId, suggestedPage]);

  // Lazily load Word docs, Slide decks, and Lecture videos when the Document Picker opens
  // (or when resolving a title for a non-page target).
  useEffect(() => {
    const needsExternalTitles = Boolean(
      resolvedTarget && (resolvedTarget.kind === 'word-doc' || resolvedTarget.kind === 'slide-deck' || resolvedTarget.kind === 'video') && !resolvedTarget.title,
    );
    if (!isPickerOpen && !needsExternalTitles) return;
    let cancelled = false;
    setIsLoadingExternal(true);

    const wsFilter = activeWorkspaceId ?? undefined;
    void Promise.allSettled([
      import('@/services/office/wordDocDb').then(m => m.listWordDocs(wsFilter)),
      import('@/services/office/slideDeckDb').then(m => m.listSlideDecks(wsFilter)),
      import('@/services/videoService').then(m => m.listVideos(wsFilter)),
    ]).then(([docsResult, decksResult, videosResult]) => {
      if (cancelled) return;
      if (docsResult.status === 'fulfilled') {
        setWordDocItems(
          docsResult.value.map(doc => ({
            id: doc.id,
            kind: 'word-doc',
            title: doc.title || 'Untitled Document',
            subtitle: 'Word Document',
          })),
        );
      }
      if (decksResult.status === 'fulfilled') {
        setSlideDeckItems(
          decksResult.value.map(deck => ({
            id: deck.id,
            kind: 'slide-deck',
            title: deck.title || 'Untitled Presentation',
            subtitle: `${deck.slides?.length ?? 0} slide${deck.slides?.length === 1 ? '' : 's'}`,
          })),
        );
      }
      if (videosResult.status === 'fulfilled') {
        setVideoItems(
          videosResult.value.map(video => ({
            id: video.id,
            kind: 'video',
            title: video.title || 'Lecture Video',
            subtitle: video.sourceType === 'youtube' ? 'YouTube Lecture' : 'Local Video',
          })),
        );
      }
      setIsLoadingExternal(false);
    });

    return () => {
      cancelled = true;
    };
  }, [activeWorkspaceId, isPickerOpen, resolvedTarget]);

  // Dismiss picker on outside click or Escape.
  useEffect(() => {
    if (!isPickerOpen) return;
    const handlePointerDown = (event: PointerEvent) => {
      const node = event.target as Node;
      if (pickerRef.current?.contains(node) || pickerTriggerRef.current?.contains(node)) return;
      setIsPickerOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setIsPickerOpen(false);
        pickerTriggerRef.current?.focus();
      }
    };
    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isPickerOpen]);

  const pageItems = useMemo<PickerItem[]>(() => {
    return notebookPages
      .filter(p => !p.deletedAt && p.id !== activePageId)
      .map(p => {
        const nb = notebooks.find(item => item.id === p.notebookId);
        const sec = notebookSections.find(item => item.id === p.sectionId);
        return {
          id: p.id,
          kind: p.type === 'pdf' ? 'pdf' : 'notebook-page',
          title: p.title,
          subtitle: [nb?.name, sec?.name].filter(Boolean).join(' · ') || undefined,
        };
      });
  }, [activePageId, notebookPages, notebookSections, notebooks]);

  const filteredGroups = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    const matches = (item: PickerItem) =>
      !query || item.title.toLowerCase().includes(query) || (item.subtitle?.toLowerCase().includes(query) ?? false);

    return [
      { label: 'Notebook Pages', items: pageItems.filter(i => i.kind === 'notebook-page' && matches(i)) },
      { label: 'PDFs', items: pageItems.filter(i => i.kind === 'pdf' && matches(i)) },
      { label: 'Word Docs', items: wordDocItems.filter(matches) },
      { label: 'Slide Decks', items: slideDeckItems.filter(matches) },
      { label: 'Lecture Videos', items: videoItems.filter(matches) },
    ].filter(group => group.items.length > 0);
  }, [pageItems, searchQuery, slideDeckItems, videoItems, wordDocItems]);

  const selectedPage = useMemo(() => {
    if (!resolvedTarget || (resolvedTarget.kind !== 'notebook-page' && resolvedTarget.kind !== 'pdf')) return undefined;
    return notebookPages.find(page => page.id === resolvedTarget.id && !page.deletedAt);
  }, [notebookPages, resolvedTarget]);

  const selectedNotebook = selectedPage ? notebooks.find(item => item.id === selectedPage.notebookId) : undefined;
  const selectedWorkspace = selectedNotebook ? workspaces.find(item => item.id === selectedNotebook.workspaceId) : undefined;

  const resolvedTitle = useMemo(() => {
    if (!resolvedTarget) return 'Choose document';
    if (resolvedTarget.title) return resolvedTarget.title;
    if (selectedPage?.title) return selectedPage.title;
    const external = [...wordDocItems, ...slideDeckItems, ...videoItems].find(
      item => item.kind === resolvedTarget.kind && item.id === resolvedTarget.id,
    );
    return external?.title ?? 'Split document';
  }, [resolvedTarget, selectedPage?.title, slideDeckItems, videoItems, wordDocItems]);

  const targetKey = resolvedTarget ? getSecondaryTargetKey(resolvedTarget) : 'none';
  const defaultZoom = resolvedTarget?.kind === 'pdf' ? 0.85 : DEFAULT_SECONDARY_ZOOM;
  const zoom = clampSecondaryZoom(secondaryZoomByKey[targetKey] ?? defaultZoom);
  const supportsZoom = resolvedTarget?.kind === 'notebook-page' || resolvedTarget?.kind === 'pdf';

  const primaryTarget = useMemo<SplitPaneTarget | null>(() => {
    if (!activePage) return null;
    return {
      kind: activePage.type === 'pdf' ? 'pdf' : 'notebook-page',
      id: activePage.id,
      title: activePage.title,
    };
  }, [activePage]);

  const handleSwapPanes = useCallback(() => {
    const plan = planSplitPaneSwap(primaryTarget, resolvedTarget);
    if (!plan.ok) {
      if (plan.reason === 'unsupported-primary') {
        showToast('Video lectures stay in the split pane or floating mini-player.', 'info');
      }
      return;
    }
    if (plan.mode === 'swap-pages') {
      void setActivePage(plan.nextPrimary.id);
      setSecondaryTarget(plan.nextSecondary);
      return;
    }
    if (plan.mode === 'promote-secondary') {
      void setActivePage(plan.nextPrimary.id);
      setSecondaryTarget(null);
      closeSplitPane();
      return;
    }
    if (plan.mode === 'navigate-primary') {
      if (plan.nextSecondary) setSecondaryTarget(plan.nextSecondary);
      else closeSplitPane();
      setLocation(plan.route);
    }
  }, [closeSplitPane, primaryTarget, resolvedTarget, setActivePage, setLocation, setSecondaryTarget, showToast]);

  const handleOpenFullscreen = useCallback(() => {
    if (!resolvedTarget) return;
    promoteSplitTargetFullscreen(resolvedTarget, location, setLocation);
  }, [location, resolvedTarget, setLocation]);

  const badge = resolvedTarget ? KIND_BADGE[resolvedTarget.kind] : null;

  const pageGeometry = useMemo(() => {
    if (!selectedPage || !selectedNotebook) return null;
    const props = resolvePageProperties(selectedNotebook, selectedPage);
    return resolvePageDimensions(props);
  }, [selectedNotebook, selectedPage]);

  return (
    <section
      className="relative flex h-full min-h-0 flex-col overflow-hidden bg-panvas-bg-secondary"
      aria-label={`Split pane: ${resolvedTitle}`}
    >
      <header className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-panvas-border-subtle bg-panvas-bg-primary px-2.5">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          {badge && (
            <span className={`shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-semibold tracking-wider ${badge.className}`}>
              {badge.label}
            </span>
          )}
          <span className="truncate text-xs font-medium text-panvas-text-primary" title={resolvedTitle}>
            {resolvedTitle}
          </span>
          <button
            ref={pickerTriggerRef}
            type="button"
            onClick={() => setIsPickerOpen(prev => !prev)}
            aria-expanded={isPickerOpen}
            aria-label="Pick document for split pane"
            title="Pick document"
            className="ml-1 inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-panvas-border-subtle bg-panvas-bg-secondary px-2 text-[11px] font-medium text-panvas-text-secondary transition-transform duration-150 hover:bg-panvas-bg-hover hover:text-panvas-text-primary active:scale-[0.97] focus-ring"
          >
            <span className="hidden sm:inline">Pick</span>
            <ChevronDown size={12} className={`transition-transform duration-150 ${isPickerOpen ? 'rotate-180' : ''}`} />
          </button>
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          {supportsZoom && (
            <div className="mr-1 flex items-center gap-0.5 rounded-md border border-panvas-border-subtle bg-panvas-bg-secondary px-1 py-0.5">
              <button
                type="button"
                onClick={() => setSecondaryZoom(targetKey, zoom - 0.1)}
                className="flex h-6 w-6 items-center justify-center rounded text-panvas-text-secondary hover:bg-panvas-bg-hover hover:text-panvas-text-primary active:scale-[0.97] focus-ring"
                title="Zoom out split pane"
                aria-label="Zoom out split pane"
              >
                <Minus size={12} />
              </button>
              <button
                type="button"
                onClick={() => setSecondaryZoom(targetKey, 1)}
                className="min-w-[2.65rem] rounded px-1 text-center font-mono text-[11px] tabular-nums text-panvas-text-secondary hover:bg-panvas-bg-hover hover:text-panvas-text-primary focus-ring"
                title="Reset split zoom to 100%"
                aria-label="Reset split zoom to 100%"
              >
                {Math.round(zoom * 100)}%
              </button>
              <button
                type="button"
                onClick={() => setSecondaryZoom(targetKey, zoom + 0.1)}
                className="flex h-6 w-6 items-center justify-center rounded text-panvas-text-secondary hover:bg-panvas-bg-hover hover:text-panvas-text-primary active:scale-[0.97] focus-ring"
                title="Zoom in split pane"
                aria-label="Zoom in split pane"
              >
                <Plus size={12} />
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={toggleSplitOrientation}
            className="panvas-icon-control h-7 w-7 active:scale-[0.97] focus-ring"
            title={paneLayout === 'horizontal-split' ? 'Switch to side-by-side' : 'Switch to top and bottom'}
            aria-label="Toggle split orientation"
          >
            {paneLayout === 'horizontal-split' ? <Columns2 size={14} /> : <Rows2 size={14} />}
          </button>

          <button
            type="button"
            disabled={!resolvedTarget || resolvedTarget.kind === 'video'}
            onClick={handleSwapPanes}
            className="panvas-icon-control h-7 w-7 active:scale-[0.97] disabled:opacity-40 focus-ring"
            title="Swap primary and split panes"
            aria-label="Swap primary and split panes"
          >
            <ArrowLeftRight size={14} />
          </button>

          <button
            type="button"
            disabled={!resolvedTarget}
            onClick={handleOpenFullscreen}
            className="panvas-icon-control h-7 w-7 active:scale-[0.97] disabled:opacity-40 focus-ring"
            title="Open fullscreen"
            aria-label="Open split document fullscreen"
          >
            <Maximize2 size={13} />
          </button>

          <button
            type="button"
            onClick={closeSplitPane}
            className="panvas-icon-control h-7 w-7 active:scale-[0.97] focus-ring"
            title="Close split pane"
            aria-label="Close split pane"
          >
            <X size={14} />
          </button>
        </div>
      </header>

      {isPickerOpen && (
        <div
          ref={pickerRef}
          role="dialog"
          aria-label="Pick document for split view"
          style={{ transformOrigin: 'top left' }}
          className="panvas-layer-popover absolute left-2.5 top-11 flex max-h-[min(24rem,calc(100%-3.5rem))] w-[min(22rem,calc(100%-1.25rem))] flex-col overflow-hidden rounded-xl border border-panvas-border-default bg-panvas-bg-elevated shadow-floating animate-scale-in"
        >
          <div className="flex items-center gap-2 border-b border-panvas-border-subtle px-2.5 py-2">
            <Search size={13} className="shrink-0 text-panvas-text-tertiary" />
            <input
              type="text"
              autoFocus
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              placeholder="Search pages, PDFs, docs, slides, videos…"
              aria-label="Search documents for split view"
              className="w-full bg-transparent text-xs text-panvas-text-primary placeholder:text-panvas-text-tertiary focus:outline-none"
            />
          </div>
          <div className="flex-1 overflow-y-auto p-1.5">
            {filteredGroups.length === 0 ? (
              <div className="px-3 py-6 text-center text-xs text-panvas-text-tertiary">
                {isLoadingExternal ? 'Loading workspace items…' : 'No matching documents found.'}
              </div>
            ) : (
              filteredGroups.map(group => (
                <div key={group.label} className="mb-2 last:mb-0">
                  <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-panvas-text-tertiary">
                    {group.label}
                  </div>
                  {group.items.map(item => {
                    const isSelected = resolvedTarget?.kind === item.kind && resolvedTarget.id === item.id;
                    return (
                      <button
                        key={`${item.kind}:${item.id}`}
                        type="button"
                        onClick={() => {
                          setSecondaryTarget({ kind: item.kind, id: item.id, title: item.title });
                          setIsPickerOpen(false);
                          setSearchQuery('');
                        }}
                        className={`flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left transition-colors focus-ring ${
                          isSelected
                            ? 'bg-panvas-bg-active text-panvas-text-primary'
                            : 'text-panvas-text-secondary hover:bg-panvas-bg-hover hover:text-panvas-text-primary'
                        }`}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-xs font-medium text-panvas-text-primary">{item.title}</div>
                          {item.subtitle && (
                            <div className="truncate text-[10px] text-panvas-text-tertiary">{item.subtitle}</div>
                          )}
                        </div>
                        <span className={`shrink-0 rounded border px-1 py-0.5 text-[9px] font-semibold ${KIND_BADGE[item.kind].className}`}>
                          {KIND_BADGE[item.kind].label}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ))
            )}
          </div>
        </div>
      )}

      <div className="relative flex-1 min-h-0 min-w-0 overflow-hidden">
        {!resolvedTarget && (
          <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-sm text-panvas-text-tertiary">
            <p>Choose a page, PDF, Word doc, slide deck, or lecture video to open side-by-side.</p>
            <button
              type="button"
              onClick={() => setIsPickerOpen(true)}
              className="rounded-lg border border-panvas-border-default bg-panvas-bg-primary px-3 py-1.5 text-xs font-medium text-panvas-text-primary hover:bg-panvas-bg-hover focus-ring"
            >
              Pick Document
            </button>
          </div>
        )}

        {resolvedTarget?.kind === 'notebook-page' && selectedPage && selectedNotebook && selectedWorkspace && pageGeometry && (
          <div className="h-full w-full overflow-auto p-5">
            <div
              className="mx-auto overflow-hidden"
              style={{
                width: Math.max(1, Math.round(pageGeometry.width * zoom)),
                height: Math.max(1, Math.round(pageGeometry.height * zoom)),
              }}
            >
              <div
                style={{
                  width: pageGeometry.width,
                  height: pageGeometry.height,
                  transform: `scale(${zoom})`,
                  transformOrigin: 'top left',
                }}
              >
                <InactivePagePreview
                  workspaceId={selectedWorkspace.id}
                  notebookId={selectedNotebook.id}
                  notebook={selectedNotebook}
                  page={selectedPage}
                  width={pageGeometry.width}
                  height={pageGeometry.height}
                  scale={1}
                  pageNumberText="Split"
                />
              </div>
            </div>
          </div>
        )}

        {resolvedTarget?.kind === 'pdf' && selectedPage && (
          <PdfSplitPreview page={selectedPage} zoom={zoom} />
        )}

        {(resolvedTarget?.kind === 'notebook-page' || resolvedTarget?.kind === 'pdf') && !selectedPage && (
          <div className="flex h-full items-center justify-center p-6 text-center text-xs text-panvas-text-tertiary">
            This page is no longer available. Pick another document above.
          </div>
        )}

        {resolvedTarget?.kind === 'word-doc' && (
          <ViewportErrorBoundary surface="Split Word document" resetKey={`split-doc:${resolvedTarget.id}`}>
            <Suspense fallback={<PaneLoadingFallback label="Loading Word document…" />}>
              <DocxDocumentWorkspace key={resolvedTarget.id} docId={resolvedTarget.id} />
            </Suspense>
          </ViewportErrorBoundary>
        )}

        {resolvedTarget?.kind === 'slide-deck' && (
          <ViewportErrorBoundary surface="Split slide deck" resetKey={`split-deck:${resolvedTarget.id}`}>
            <Suspense fallback={<PaneLoadingFallback label="Loading slide deck…" />}>
              <PptxSlideWorkspace key={resolvedTarget.id} deckId={resolvedTarget.id} />
            </Suspense>
          </ViewportErrorBoundary>
        )}

        {resolvedTarget?.kind === 'video' && (
          <ViewportErrorBoundary surface="Split lecture video" resetKey={`split-video:${resolvedTarget.id}`}>
            <Suspense fallback={<PaneLoadingFallback label="Loading lecture video…" />}>
              <LectureVideoPlayer key={resolvedTarget.id} videoId={resolvedTarget.id} mode="embedded" onClose={closeSplitPane} />
            </Suspense>
          </ViewportErrorBoundary>
        )}
      </div>
    </section>
  );
}

export default SplitSecondaryPane;
