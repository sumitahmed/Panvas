import React, { useCallback, useRef } from 'react';
import { useLocation } from 'wouter';
import { useShallow } from 'zustand/react/shallow';
import { ArrowLeftRight, ArrowUpDown, BookOpen, Columns2, Maximize2, MousePointer2, Pencil, Presentation, Rows2, X } from 'lucide-react';
import { isAnyWorkspaceFullscreen, planSplitPaneSwap, type SplitPaneTarget } from '@/lib/splitScreenState';
import { useLayoutStore, type PaneLayoutMode } from '@/stores/layoutStore';
import {
  DEFAULT_INSPECTOR_WIDTH,
  MAX_INSPECTOR_WIDTH,
  MIN_INSPECTOR_WIDTH,
  useUIStore,
} from '@/stores/uiStore';
import { useWorkspaceStore } from '@/stores/workspaceStore';
import { PanelResizeHandle } from '@/components/ui/PanelResizeHandle';
import { enterPrimaryWorkspaceFullscreen } from './workspaceFullscreenActions';

const layouts: Array<{ value: PaneLayoutMode; label: string }> = [
  { value: 'single', label: 'Single pane' },
  { value: 'vertical-split', label: 'Side-by-side' },
  { value: 'horizontal-split', label: 'Top and bottom' },
  { value: 'two-page', label: 'Two-page spread' },
];

/** The contextual view section is shared by notebook and PDF inspectors. */
export function WorkspaceViewInspector() {
  const [location, setLocation] = useLocation();
  const showToast = useUIStore(s => s.showToast);
  const {
    workspaceViewMode,
    setWorkspaceViewMode,
    scrollDirection,
    setScrollDirection,
    notebookModeLevel,
    splitFullscreenSnapshot,
    isBrowserFullscreen,
    paneLayout,
    setPaneLayout,
    secondaryPageId,
    secondaryTarget,
    setSecondaryTarget,
    toggleSplitOrientation,
    closeSplitPane,
    laserMode,
    setLaserMode,
  } = useLayoutStore(useShallow(s => ({
    workspaceViewMode: s.workspaceViewMode,
    setWorkspaceViewMode: s.setWorkspaceViewMode,
    scrollDirection: s.scrollDirection,
    setScrollDirection: s.setScrollDirection,
    notebookModeLevel: s.notebookModeLevel,
    splitFullscreenSnapshot: s.splitFullscreenSnapshot,
    isBrowserFullscreen: s.isBrowserFullscreen,
    paneLayout: s.paneLayout,
    setPaneLayout: s.setPaneLayout,
    secondaryPageId: s.secondaryPageId,
    secondaryTarget: s.secondaryTarget,
    setSecondaryTarget: s.setSecondaryTarget,
    toggleSplitOrientation: s.toggleSplitOrientation,
    closeSplitPane: s.closeSplitPane,
    laserMode: s.laserMode,
    setLaserMode: s.setLaserMode,
  })));
  const isFullscreenActive = isAnyWorkspaceFullscreen({
    notebookModeLevel,
    workspaceViewMode,
    splitFullscreenSnapshot,
    isBrowserFullscreen,
  });
  const { activePageId, notebookPages, notebooks, notebookSections, setActivePage } = useWorkspaceStore(useShallow(s => ({
    activePageId: s.activePageId,
    notebookPages: s.notebookPages,
    notebooks: s.notebooks,
    notebookSections: s.notebookSections,
    setActivePage: s.setActivePage,
  })));
  const pages = notebookPages.filter(page => !page.deletedAt);
  const isSplit = paneLayout === 'vertical-split' || paneLayout === 'horizontal-split';
  const activePage = pages.find(page => page.id === activePageId);
  const selectValue =
    secondaryTarget && (secondaryTarget.kind === 'notebook-page' || secondaryTarget.kind === 'pdf')
      ? secondaryTarget.id
      : secondaryTarget
        ? ''
        : secondaryPageId ?? '';

  const handleSwap = () => {
    const primaryTarget: SplitPaneTarget | null = activePage
      ? { kind: activePage.type === 'pdf' ? 'pdf' : 'notebook-page', id: activePage.id, title: activePage.title }
      : null;
    const plan = planSplitPaneSwap(primaryTarget, secondaryTarget);
    if (!plan.ok) {
      if (plan.reason === 'unsupported-primary') {
        showToast('Video lectures stay in the split pane or floating mini-player.', 'info');
      }
      return;
    }
    if (plan.mode === 'swap-pages') {
      void setActivePage(plan.nextPrimary.id);
      setSecondaryTarget(plan.nextSecondary);
    } else if (plan.mode === 'promote-secondary') {
      void setActivePage(plan.nextPrimary.id);
      setSecondaryTarget(null);
      closeSplitPane();
    } else if (plan.mode === 'navigate-primary') {
      if (plan.nextSecondary) setSecondaryTarget(plan.nextSecondary);
      else closeSplitPane();
      setLocation(plan.route);
    }
  };

  return (
    <div className="space-y-4 text-xs">
      <section aria-labelledby="workspace-view-mode-heading">
        <h3 id="workspace-view-mode-heading" className="mb-2 text-[11px] font-semibold uppercase tracking-[0.12em] text-panvas-text-tertiary">Document mode</h3>
        <div className="grid grid-cols-3 gap-1 rounded-lg border border-panvas-border-subtle bg-panvas-bg-secondary p-1" role="group" aria-label="Document mode">
          <ModeButton label="Edit" active={workspaceViewMode === 'edit'} onClick={() => setWorkspaceViewMode('edit')}><Pencil size={14} /></ModeButton>
          <ModeButton label="Read" active={workspaceViewMode === 'read'} onClick={() => setWorkspaceViewMode(workspaceViewMode === 'read' ? 'edit' : 'read')}><BookOpen size={14} /></ModeButton>
          <ModeButton label="Present" active={workspaceViewMode === 'present'} onClick={() => setWorkspaceViewMode(workspaceViewMode === 'present' ? 'edit' : 'present')} emphasis={workspaceViewMode === 'present'}><Presentation size={14} /></ModeButton>
        </div>
        {!isFullscreenActive && (
          <button
            type="button"
            data-testid="workspace-view-fullscreen-toggle"
            aria-pressed={false}
            onClick={() => enterPrimaryWorkspaceFullscreen(location)}
            className="mt-2 flex h-8 w-full items-center justify-center gap-1.5 rounded-lg border border-panvas-border-subtle bg-panvas-bg-secondary px-2 text-xs font-medium text-panvas-text-secondary transition-colors hover:bg-panvas-bg-hover hover:text-panvas-text-primary focus-ring"
          >
            <Maximize2 size={13} aria-hidden="true" />
            <span>Full screen</span>
          </button>
        )}
      </section>

      <section aria-labelledby="workspace-layout-heading">
        <h3 id="workspace-layout-heading" className="mb-2 text-[11px] font-semibold uppercase tracking-[0.12em] text-panvas-text-tertiary">Layout</h3>
        <div className="flex items-center gap-2">
          {paneLayout === 'vertical-split' ? <Columns2 aria-hidden="true" size={14} className="shrink-0 text-panvas-text-tertiary" /> : paneLayout === 'horizontal-split' ? <Rows2 aria-hidden="true" size={14} className="shrink-0 text-panvas-text-tertiary" /> : <MousePointer2 aria-hidden="true" size={14} className="shrink-0 text-panvas-text-tertiary" />}
          <label className="sr-only" htmlFor="pane-layout">Pane layout</label>
          <select id="pane-layout" value={paneLayout} onChange={event => setPaneLayout(event.target.value as PaneLayoutMode)} className="panvas-control h-8 min-w-0 flex-1 px-2 text-xs focus-ring" title="Pane layout">
            {layouts.map(layout => <option key={layout.value} value={layout.value}>{layout.label}</option>)}
          </select>
        </div>
        <div className="mt-2.5">
          <span className="mb-1.5 block text-[11px] font-medium text-panvas-text-secondary">Scrolling</span>
          <div className="grid grid-cols-2 gap-1 rounded-lg border border-panvas-border-subtle bg-panvas-bg-secondary p-1" role="group" aria-label="Scroll direction">
            <button
              type="button"
              onClick={() => setScrollDirection('vertical')}
              aria-pressed={scrollDirection === 'vertical'}
              data-testid="scroll-direction-vertical"
              className={`flex h-7 items-center justify-center gap-1.5 rounded-md px-2 text-xs transition-[background-color,color,transform] duration-150 ease-out active:scale-[0.97] focus-ring ${
                scrollDirection === 'vertical'
                  ? 'bg-panvas-bg-active font-medium text-panvas-text-primary shadow-sm'
                  : 'text-panvas-text-secondary hover:bg-panvas-bg-hover hover:text-panvas-text-primary'
              }`}
            >
              <ArrowUpDown size={13} aria-hidden="true" />
              <span>Vertical</span>
            </button>
            <button
              type="button"
              onClick={() => setScrollDirection('horizontal')}
              aria-pressed={scrollDirection === 'horizontal'}
              data-testid="scroll-direction-horizontal"
              className={`flex h-7 items-center justify-center gap-1.5 rounded-md px-2 text-xs transition-[background-color,color,transform] duration-150 ease-out active:scale-[0.97] focus-ring ${
                scrollDirection === 'horizontal'
                  ? 'bg-panvas-bg-active font-medium text-panvas-text-primary shadow-sm'
                  : 'text-panvas-text-secondary hover:bg-panvas-bg-hover hover:text-panvas-text-primary'
              }`}
            >
              <ArrowLeftRight size={13} aria-hidden="true" />
              <span>Horizontal</span>
            </button>
          </div>
        </div>
        {isSplit && <div className="mt-2 space-y-2">
          <div>
            <label className="mb-1 block text-[11px] text-panvas-text-secondary" htmlFor="reference-page">Reference page</label>
            <select
              id="reference-page"
              value={selectValue}
              onChange={event => {
                const nextId = event.target.value;
                if (!nextId) {
                  setSecondaryTarget(null);
                  return;
                }
                const picked = pages.find(item => item.id === nextId);
                setSecondaryTarget({
                  kind: picked?.type === 'pdf' ? 'pdf' : 'notebook-page',
                  id: nextId,
                  ...(picked?.title ? { title: picked.title } : {}),
                });
              }}
              className="panvas-control h-8 w-full px-2 text-xs focus-ring"
              title="Reference page"
            >
              <option value="">Choose a page…</option>
              {pages.filter(page => page.id !== activePageId).map(page => {
                const notebook = notebooks.find(item => item.id === page.notebookId);
                const section = notebookSections.find(item => item.id === page.sectionId);
                const context = [notebook?.name, section?.name].filter(Boolean).join(' · ');
                return <option key={page.id} value={page.id}>{context ? `${context} · ${page.title}` : page.title}</option>;
              })}
            </select>
          </div>
          <div className="flex items-center gap-1" role="group" aria-label="Split pane quick actions">
            <button
              type="button"
              disabled={!secondaryTarget || secondaryTarget.kind === 'video'}
              onClick={handleSwap}
              className="panvas-control flex h-7 flex-1 items-center justify-center gap-1 px-2 text-[11px] text-panvas-text-secondary hover:bg-panvas-bg-hover hover:text-panvas-text-primary disabled:opacity-40 focus-ring"
              title="Swap primary and split panes"
              aria-label="Swap panes"
            >
              <ArrowLeftRight size={12} />
              <span>Swap</span>
            </button>
            <button
              type="button"
              onClick={toggleSplitOrientation}
              className="panvas-control flex h-7 flex-1 items-center justify-center gap-1 px-2 text-[11px] text-panvas-text-secondary hover:bg-panvas-bg-hover hover:text-panvas-text-primary focus-ring"
              title="Flip split orientation"
              aria-label="Flip split"
            >
              {paneLayout === 'horizontal-split' ? <Columns2 size={12} /> : <Rows2 size={12} />}
              <span>Flip</span>
            </button>
            <button
              type="button"
              onClick={closeSplitPane}
              className="panvas-control flex h-7 items-center justify-center gap-1 px-2 text-[11px] text-panvas-text-secondary hover:bg-panvas-bg-hover hover:text-panvas-text-primary focus-ring"
              title="Close split view"
              aria-label="Close split"
            >
              <X size={12} />
              <span>Close</span>
            </button>
          </div>
        </div>}
      </section>

      {workspaceViewMode === 'present' && <section aria-labelledby="workspace-laser-heading">
        <h3 id="workspace-laser-heading" className="mb-2 text-[11px] font-semibold uppercase tracking-[0.12em] text-panvas-text-tertiary">Presentation pointer</h3>
        <div className="grid grid-cols-2 gap-1 rounded-lg border border-panvas-border-subtle bg-panvas-bg-secondary p-1" role="group" aria-label="Presentation laser">
          <button type="button" onClick={() => setLaserMode('dot')} aria-pressed={laserMode === 'dot'} className="panvas-icon-control h-8 w-auto px-2 text-xs focus-ring">Dot</button>
          <button type="button" onClick={() => setLaserMode('trail')} aria-pressed={laserMode === 'trail'} className="panvas-icon-control h-8 w-auto px-2 text-xs focus-ring">Trail</button>
        </div>
      </section>}
    </div>
  );
}

/** A side inspector for document types without the notebook page-properties controls. */
export function WorkspaceViewInspectorPanel({ onClose, children }: { onClose: () => void; children?: React.ReactNode }) {
  const { inspectorWidth, setInspectorWidth } = useUIStore(useShallow(s => ({
    inspectorWidth: s.inspectorWidth,
    setInspectorWidth: s.setInspectorWidth,
  })));
  const asideRef = useRef<HTMLElement>(null);
  const handleResize = useCallback((nextWidth: number, commit: boolean) => {
    if (asideRef.current) {
      asideRef.current.style.width = `${nextWidth}px`;
    }
    if (commit) setInspectorWidth(nextWidth);
  }, [setInspectorWidth]);

  return (
    <aside
      ref={asideRef}
      style={{ '--panvas-panel-width': `${inspectorWidth}px` } as React.CSSProperties}
      className="panvas-view-inspector panvas-layer-sheet absolute inset-y-0 right-0 flex w-[var(--panvas-panel-width,18rem)] max-w-[calc(100%-1rem)] flex-col overflow-y-auto border-l border-panvas-border-subtle bg-panvas-bg-primary shadow-2xl max-[599px]:fixed max-[599px]:inset-x-0 max-[599px]:top-auto max-[599px]:bottom-0 max-[599px]:h-auto max-[599px]:max-h-[70vh] max-[599px]:w-full max-[599px]:rounded-t-2xl max-[599px]:border-l-0 max-[599px]:border-t"
      role="dialog"
      aria-modal="false"
      aria-labelledby="workspace-view-inspector-title"
    >
      <PanelResizeHandle
        side="left"
        width={inspectorWidth}
        minWidth={MIN_INSPECTOR_WIDTH}
        maxWidth={MAX_INSPECTOR_WIDTH}
        defaultWidth={DEFAULT_INSPECTOR_WIDTH}
        getMaxWidth={() => Math.max(MIN_INSPECTOR_WIDTH, Math.min(MAX_INSPECTOR_WIDTH, Math.floor(window.innerWidth * 0.42)))}
        ariaLabel="Resize page and view inspector"
        testId="inspector-resize-handle"
        onResize={handleResize}
        className="max-[599px]:hidden"
      />
      <div className="flex items-center justify-between gap-2 border-b border-panvas-border-subtle p-4">
        <div className="min-w-0">
          <h2 id="workspace-view-inspector-title" className="text-sm font-semibold text-panvas-text-primary">Page &amp; view</h2>
          <p className="mt-0.5 text-2xs text-panvas-text-tertiary">Mode and layout for this document</p>
        </div>
        <button type="button" onClick={onClose} className="panvas-icon-control shrink-0 active:scale-[0.97] focus-ring" aria-label="Close page and view inspector" title="Close page and view inspector"><X size={15} /></button>
      </div>
      <div className="p-4"><WorkspaceViewInspector />{children && <div className="mt-4 border-t border-panvas-border-subtle pt-4">{children}</div>}</div>
    </aside>
  );
}

/** @deprecated Kept as a compatibility export; callers should use the inspector. */
export function WorkspaceViewControls() {
  return <WorkspaceViewInspectorPanel onClose={() => undefined} />;
}

function ModeButton({ label, active, emphasis = false, onClick, children }: { label: string; active: boolean; emphasis?: boolean; onClick: () => void; children: React.ReactNode }) {
  // Deliberate segmented control: equal segments, a clean selected pill, a
  // subtle hover, and one shared tone so the emphasis variant never fights
  // the selected background.
  const tone = emphasis && active
    ? 'text-panvas-accent-rose'
    : active
      ? 'text-panvas-text-primary'
      : 'text-panvas-text-secondary';
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={`${label} mode`}
      aria-pressed={active}
      title={`${label} mode`}
      className={`flex h-8 w-full items-center justify-center gap-1.5 rounded-md px-2 text-xs transition-colors focus-ring ${tone} ${
        active ? 'bg-panvas-bg-active font-medium shadow-sm' : 'hover:bg-panvas-bg-hover hover:text-panvas-text-primary'
      }`}
    >
      {children}<span className="workspace-mode-label sr-only sm:not-sr-only">{label}</span>
    </button>
  );
}
