import React, { Suspense, lazy, useEffect, useRef, useState } from 'react';
import { useLocation } from 'wouter';
import { useShallow } from 'zustand/react/shallow';
import { NotebookRenderer } from '@/components/notebook/NotebookRenderer';
import { safeSetPointerCapture } from '@/components/notebook/engine/InputManager';
import { shouldFallBackToLibrary } from '@/lib/defaultLanding';
import {
  clampSplitRatio,
  DEFAULT_SPLIT_RATIO,
  MAX_SPLIT_RATIO,
  MIN_SPLIT_RATIO,
  resolveEffectiveSplitLayout,
  type OpenInSplitDetail,
} from '@/lib/splitScreenState';
import { useWorkspaceStore } from '@/stores/workspaceStore';
import { useLayoutStore } from '@/stores/layoutStore';
import { useUIStore } from '@/stores/uiStore';
import { ViewportErrorBoundary } from '@/components/ui/ErrorBoundary';
import { useIsMobileViewport } from '@/hooks/useIsMobileViewport';

const CanvasView = lazy(() => import('@/components/canvas/CanvasView').then((module) => ({ default: module.CanvasView })));
const PdfWorkspace = lazy(() => import('@/components/pdf/PdfWorkspace').then((module) => ({ default: module.PdfWorkspace })));
const SplitSecondaryPane = lazy(() => import('./SplitSecondaryPane').then((module) => ({ default: module.SplitSecondaryPane })));

export function WorkspaceContent() {
  const isMobileViewport = useIsMobileViewport();
  const [viewportWidth, setViewportWidth] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1280,
  );
  const {
    activePageId,
    activeCanvasId,
    notebookPages,
    initialDocumentRestoreComplete,
    isLoading: isWorkspaceContentLoading,
  } = useWorkspaceStore(useShallow(s => ({
    activePageId: s.activePageId,
    activeCanvasId: s.activeCanvasId,
    notebookPages: s.notebookPages,
    initialDocumentRestoreComplete: s.initialDocumentRestoreComplete,
    isLoading: s.isLoading,
  })));
  const [location, setLocation] = useLocation();
  const { paneLayout, splitRatio, setSplitRatio, openInSplitPane, setActivePane } = useLayoutStore(useShallow(s => ({
    paneLayout: s.paneLayout,
    splitRatio: s.splitRatio,
    setSplitRatio: s.setSplitRatio,
    openInSplitPane: s.openInSplitPane,
    setActivePane: s.setActivePane,
  })));
  const { isPropertiesPanelOpen, togglePropertiesPanel } = useUIStore(useShallow(s => ({
    isPropertiesPanelOpen: s.isPropertiesPanelOpen,
    togglePropertiesPanel: s.togglePropertiesPanel,
  })));
  const rootRef = useRef<HTMLDivElement>(null);
  const separatorRef = useRef<HTMLDivElement>(null);
  const liveRatioRef = useRef(splitRatio);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const previousSplitRef = useRef(false);
  const hasNormalisedInitialSplitRef = useRef(false);
  const activePage = notebookPages.find(page => page.id === activePageId);

  useEffect(() => {
    liveRatioRef.current = splitRatio;
  }, [splitRatio]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleResize = () => setViewportWidth(window.innerWidth);
    handleResize();
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
    };
  }, []);

  // Serious-workspace default landing: once the startup restore pass has
  // settled, an /app visit without a valid active document belongs in the
  // Library. The gate never fires while restore/hydration is in flight, so
  // asynchronous workspace, notebook, and document transitions whose active
  // ids are transiently null cannot cause a spurious redirect.
  useEffect(() => {
    if (location !== '/app') return;
    if (shouldFallBackToLibrary({ initialDocumentRestoreComplete, isLoading: isWorkspaceContentLoading, activePageId, activeCanvasId })) {
      setLocation('/app/library');
    }
  }, [location, initialDocumentRestoreComplete, isWorkspaceContentLoading, activePageId, activeCanvasId, setLocation]);

  // Listen for global `panvas:open-in-split` requests from ContextMenu, Library, or Video Player.
  useEffect(() => {
    const handleOpenInSplit = (event: Event) => {
      const detail = (event as CustomEvent<OpenInSplitDetail | undefined>).detail;
      if (!detail?.target?.id || !detail.target.kind) return;
      openInSplitPane(detail.target, detail.orientation);
      if (location === '/app/library' && (activePageId || activeCanvasId)) {
        setLocation('/app');
      }
    };
    window.addEventListener('panvas:open-in-split', handleOpenInSplit);
    return () => window.removeEventListener('panvas:open-in-split', handleOpenInSplit);
  }, [activeCanvasId, activePageId, location, openInSplitPane, setLocation]);

  const primary = activePageId
    ? activePage?.type === 'pdf'
      ? <ViewportErrorBoundary surface="PDF workspace" resetKey={`pdf:${activePageId}`} onNavigate={() => setLocation('/app/library')}><Suspense fallback={null}><PdfWorkspace page={activePage} /></Suspense></ViewportErrorBoundary>
      : <ViewportErrorBoundary surface="Notebook viewport" resetKey={`notebook:${activePageId}`} onNavigate={() => setLocation('/app/library')}><NotebookRenderer spreadMode={!isMobileViewport && paneLayout === 'two-page'} /></ViewportErrorBoundary>
    : <ViewportErrorBoundary surface="Canvas viewport" resetKey={`canvas:${activeCanvasId ?? 'empty'}`} onNavigate={() => setLocation('/app/library')}><Suspense fallback={<div className="flex h-full w-full items-center justify-center bg-panvas-bg-primary text-sm text-panvas-text-tertiary">Loading canvas…</div>}><CanvasView /></Suspense></ViewportErrorBoundary>;

  const resolvedSplit = resolveEffectiveSplitLayout(paneLayout, viewportWidth);
  const split = Boolean(activePageId || activeCanvasId) && resolvedSplit.isSplitActive;
  const isHorizontal = resolvedSplit.effectiveLayout === 'horizontal-split';

  // The Page & View drawer belongs to the primary document. Leaving it open
  // while creating a split turns one half of the workspace into a narrow
  // sliver, as the drawer consumes a second slice of the same pane. Close it
  // on entry only; users may reopen it afterwards without it being forced shut.
  useEffect(() => {
    const enteringSplit = split && !previousSplitRef.current;
    const initialSplit = split && !hasNormalisedInitialSplitRef.current;
    if (isPropertiesPanelOpen && (enteringSplit || initialSplit)) {
      togglePropertiesPanel();
    }
    previousSplitRef.current = Boolean(split);
    hasNormalisedInitialSplitRef.current = true;
  }, [isPropertiesPanelOpen, split, togglePropertiesPanel]);

  const beginResize = (event: React.PointerEvent<HTMLDivElement>) => {
    const root = rootRef.current;
    if (!root) return;
    event.preventDefault();
    dragCleanupRef.current?.();
    safeSetPointerCapture(event.currentTarget, event.pointerId);

    let rafId: number | null = null;
    liveRatioRef.current = splitRatio;
    root.dataset.splitDragging = 'true';

    const flushFrame = () => {
      rafId = null;
      const currentRoot = rootRef.current;
      if (!currentRoot) return;
      currentRoot.style.setProperty('--panvas-split-basis', `${liveRatioRef.current * 100}%`);
      separatorRef.current?.setAttribute('aria-valuenow', String(Math.round(liveRatioRef.current * 100)));
    };

    const update = (pointerEvent: PointerEvent) => {
      const rect = rootRef.current?.getBoundingClientRect();
      if (!rect || rect.width <= 0 || rect.height <= 0) return;
      const rawRatio = isHorizontal
        ? (pointerEvent.clientY - rect.top) / rect.height
        : (pointerEvent.clientX - rect.left) / rect.width;
      liveRatioRef.current = clampSplitRatio(rawRatio);
      if (rafId === null) {
        rafId = window.requestAnimationFrame(flushFrame);
      }
    };

    const cleanupListeners = (commit: boolean) => {
      try {
        if (rafId !== null) {
          window.cancelAnimationFrame(rafId);
          rafId = null;
        }
        window.removeEventListener('pointermove', update);
        window.removeEventListener('pointerup', finish);
        window.removeEventListener('pointercancel', finish);
        if (rootRef.current) {
          delete rootRef.current.dataset.splitDragging;
        }
      } finally {
        dragCleanupRef.current = null;
        if (commit) {
          setSplitRatio(liveRatioRef.current);
        }
      }
    };

    const finish = () => cleanupListeners(true);
    dragCleanupRef.current = () => cleanupListeners(false);

    window.addEventListener('pointermove', update);
    window.addEventListener('pointerup', finish, { once: true });
    window.addEventListener('pointercancel', finish, { once: true });
  };

  const handleSeparatorKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const step = 0.05;
    let nextRatio: number | null = null;
    if (!isHorizontal && event.key === 'ArrowLeft') nextRatio = splitRatio - step;
    else if (!isHorizontal && event.key === 'ArrowRight') nextRatio = splitRatio + step;
    else if (isHorizontal && event.key === 'ArrowUp') nextRatio = splitRatio - step;
    else if (isHorizontal && event.key === 'ArrowDown') nextRatio = splitRatio + step;
    else if (event.key === 'Home') nextRatio = MIN_SPLIT_RATIO;
    else if (event.key === 'End') nextRatio = MAX_SPLIT_RATIO;
    else if (event.key === 'Enter') nextRatio = DEFAULT_SPLIT_RATIO;
    if (nextRatio === null) return;
    event.preventDefault();
    setSplitRatio(clampSplitRatio(nextRatio));
  };

  return (
    <div
      ref={rootRef}
      data-pane-layout={paneLayout}
      className="relative flex h-full min-h-0 w-full min-w-0 overflow-hidden data-[split-dragging=true]:select-none [&[data-split-dragging=true]>[data-split-pane]]:pointer-events-none"
      style={{
        flexDirection: isHorizontal ? 'column' : 'row',
        '--panvas-split-basis': `${splitRatio * 100}%`,
      } as React.CSSProperties}
    >
      <div
        data-split-pane="primary"
        onPointerDownCapture={() => setActivePane('primary')}
        className="relative min-h-0 min-w-0 overflow-hidden"
        style={split ? { flexBasis: 'var(--panvas-split-basis, 50%)', flexGrow: 0, flexShrink: 0 } : { flex: 1 }}
      >
        {primary}
      </div>
      {split && <>
        <div
          ref={separatorRef}
          role="separator"
          tabIndex={0}
          aria-orientation={isHorizontal ? 'horizontal' : 'vertical'}
          aria-label="Resize reference pane"
          aria-valuenow={Math.round(splitRatio * 100)}
          aria-valuemin={Math.round(MIN_SPLIT_RATIO * 100)}
          aria-valuemax={Math.round(MAX_SPLIT_RATIO * 100)}
          onPointerDown={beginResize}
          onDoubleClick={() => setSplitRatio(DEFAULT_SPLIT_RATIO)}
          onKeyDown={handleSeparatorKeyDown}
          title="Drag to resize, double-click to reset 50/50, or use arrow keys"
          className={`${isHorizontal ? 'h-1.5 w-full cursor-row-resize' : 'h-full w-1.5 cursor-col-resize'} panvas-layer-sheet shrink-0 bg-panvas-border-default transition-colors hover:bg-panvas-accent-blue focus-visible:bg-panvas-accent-blue focus-ring`}
        />
        <div
          data-split-pane="secondary"
          onPointerDownCapture={() => setActivePane('secondary')}
          className="min-h-0 min-w-0 flex-1 overflow-hidden"
        >
          <ViewportErrorBoundary surface="Reference pane" resetKey={`${activePageId ?? 'none'}:${activeCanvasId ?? 'none'}`}>
            <Suspense fallback={null}>
              <SplitSecondaryPane />
            </Suspense>
          </ViewportErrorBoundary>
        </div>
      </>}
    </div>
  );
}
