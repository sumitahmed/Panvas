import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { useUIStore } from './uiStore';
import { closeDocumentTab, cycleDocumentTab, openDocumentTab, reorderDocumentTabs, splitDocumentTab, type DocumentTab } from './documentTabs';
import {
  clampSecondaryZoom,
  clampSplitRatio,
  createSplitFullscreenSnapshot,
  MAX_REMEMBERED_SECONDARY_ZOOMS,
  type ActiveWorkspacePane,
  type SplitFullscreenSnapshot,
  type SplitOrientation,
  type SplitPaneTarget,
} from '@/lib/splitScreenState';
export type { DocumentTab } from './documentTabs';

export type WorkspaceViewMode = 'edit' | 'read' | 'present';
export type PaneLayoutMode = 'single' | 'vertical-split' | 'horizontal-split' | 'two-page';
export type ScrollDirection = 'vertical' | 'horizontal';
export type LaserMode = 'dot' | 'trail';

export interface FullscreenSurfaceControls {
  pageLabel?: string | null;
  isAnnotateOpen?: boolean;
  onToggleAnnotate?: (() => void) | null;
  showScrollDirection?: boolean;
  showInspector?: boolean;
}

function isPageSplitKind(target: SplitPaneTarget | null): boolean {
  return Boolean(target && (target.kind === 'notebook-page' || target.kind === 'pdf'));
}

function recordBoundedZoom(map: Record<string, number>, key: string, zoom: number): Record<string, number> {
  const next: Record<string, number> = {};
  for (const [entryKey, entryVal] of Object.entries(map)) {
    if (entryKey !== key) next[entryKey] = entryVal;
  }
  next[key] = clampSecondaryZoom(zoom);
  const keys = Object.keys(next);
  if (keys.length > MAX_REMEMBERED_SECONDARY_ZOOMS) {
    const excess = keys.length - MAX_REMEMBERED_SECONDARY_ZOOMS;
    for (let i = 0; i < excess; i += 1) {
      delete next[keys[i]];
    }
  }
  return next;
}

interface LayoutState {
  // 0: standard chrome, 1: notebook navigator, 2: full page.
  notebookModeLevel: 0 | 1 | 2;
  setNotebookModeLevel: (level: 0 | 1 | 2) => void;
  previousPanelState: { libraryVisible: boolean; propertiesVisible: boolean } | null;
  setPreviousPanelState: (state: { libraryVisible: boolean; propertiesVisible: boolean } | null) => void;
  isNotebookPaneVisible: boolean;
  setNotebookPaneVisible: (visible: boolean) => void;
  toggleNotebookPane: () => void;
  isToolbarPinned: boolean;
  setToolbarPinned: (pinned: boolean) => void;
  isToolbarCollapsed: boolean;
  setToolbarCollapsed: (collapsed: boolean) => void;

  // View and pane state is deliberately UI-only. It never enters a page drawing,
  // undo history, export, or sync payload.
  workspaceViewMode: WorkspaceViewMode;
  setWorkspaceViewMode: (mode: WorkspaceViewMode) => void;
  scrollDirection: ScrollDirection;
  setScrollDirection: (direction: ScrollDirection) => void;
  toggleScrollDirection: () => void;
  paneLayout: PaneLayoutMode;
  setPaneLayout: (layout: PaneLayoutMode) => void;
  secondaryPageId: string | null;
  setSecondaryPageId: (pageId: string | null) => void;
  /** Sets an automatic same-document reference without treating it as a user choice. */
  setSuggestedSecondaryPageId: (pageId: string | null) => void;
  hasExplicitReferenceSelection: boolean;
  secondaryTarget: SplitPaneTarget | null;
  setSecondaryTarget: (target: SplitPaneTarget | null) => void;
  activePane: ActiveWorkspacePane;
  setActivePane: (pane: ActiveWorkspacePane) => void;
  secondaryZoomByKey: Record<string, number>;
  setSecondaryZoom: (key: string, zoom: number) => void;
  openInSplitPane: (target: SplitPaneTarget, orientation?: SplitOrientation) => void;
  toggleSplitOrientation: () => void;
  closeSplitPane: () => void;
  splitRatio: number;
  setSplitRatio: (ratio: number) => void;
  splitFullscreenSnapshot: SplitFullscreenSnapshot | null;
  isBrowserFullscreen: boolean;
  setBrowserFullscreen: (active: boolean) => void;
  isElectronFullScreen: boolean;
  setElectronFullScreen: (active: boolean) => void;
  fullscreenSurfaceControls: FullscreenSurfaceControls | null;
  setFullscreenSurfaceControls: (controls: FullscreenSurfaceControls | null) => void;
  enterFocusFullscreen: (context?: {
    primaryPageId?: string | null;
    primaryCanvasId?: string | null;
    primaryRoute?: string;
    maximizedPane?: 'primary' | 'secondary';
  }) => SplitFullscreenSnapshot | null;
  maximizeSecondaryToFullscreen: (context?: {
    primaryPageId?: string | null;
    primaryCanvasId?: string | null;
    primaryRoute?: string;
  }) => SplitFullscreenSnapshot | null;
  exitWorkspaceFullscreen: () => SplitFullscreenSnapshot | null;
  laserMode: LaserMode;
  setLaserMode: (mode: LaserMode) => void;
  openTabs: DocumentTab[];
  activeTabId: string | null;
  openTab: (tab: DocumentTab) => void;
  closeTab: (tabId: string) => void;
  setActiveTab: (tabId: string | null) => void;
  reorderTabs: (from: number, to: number) => void;
  cycleTabs: (direction: 1 | -1) => void;
  openTabInSplit: (tabId: string) => void;
}

export const useLayoutStore = create<LayoutState>()(
  persist(
    (set, get) => ({
      previousPanelState: null,
      setPreviousPanelState: state => set({ previousPanelState: state }),
      notebookModeLevel: 0,
      setNotebookModeLevel: level => set(state => {
        if (level === 0 && state.splitFullscreenSnapshot) {
          const snap = state.splitFullscreenSnapshot;
          return {
            notebookModeLevel: 0,
            isNotebookPaneVisible: false,
            paneLayout: snap.paneLayout,
            splitRatio: clampSplitRatio(snap.splitRatio),
            secondaryTarget: snap.secondaryTarget,
            secondaryPageId: snap.secondaryPageId,
            hasExplicitReferenceSelection: snap.hasExplicitReferenceSelection,
            activePane: 'primary',
            splitFullscreenSnapshot: null,
          };
        }
        return { notebookModeLevel: level, isNotebookPaneVisible: level === 1 };
      }),
      isNotebookPaneVisible: true,
      setNotebookPaneVisible: visible => set({ isNotebookPaneVisible: visible }),
      toggleNotebookPane: () => {
        const { notebookModeLevel, isNotebookPaneVisible } = get();
        if (notebookModeLevel === 0) useUIStore.getState().toggleSidebar();
        else set({ isNotebookPaneVisible: !isNotebookPaneVisible });
      },
      isToolbarPinned: true,
      setToolbarPinned: pinned => set({ isToolbarPinned: pinned }),
      isToolbarCollapsed: false,
      setToolbarCollapsed: collapsed => set({ isToolbarCollapsed: collapsed }),
      workspaceViewMode: 'edit',
      setWorkspaceViewMode: mode => set({ workspaceViewMode: mode }),
      scrollDirection: 'vertical',
      setScrollDirection: direction => set({ scrollDirection: direction }),
      toggleScrollDirection: () => set(state => ({
        scrollDirection: state.scrollDirection === 'horizontal' ? 'vertical' : 'horizontal',
      })),
      paneLayout: 'single',
      setPaneLayout: layout => set({
        paneLayout: layout,
        ...(layout === 'vertical-split' || layout === 'horizontal-split' ? { splitFullscreenSnapshot: null } : {}),
      }),
      secondaryPageId: null,
      hasExplicitReferenceSelection: false,
      setSecondaryPageId: pageId => set(state => ({
        secondaryPageId: pageId,
        hasExplicitReferenceSelection: Boolean(pageId),
        secondaryTarget: pageId
          ? {
              kind: state.secondaryTarget?.id === pageId && state.secondaryTarget.kind === 'pdf' ? 'pdf' : 'notebook-page',
              id: pageId,
              ...(state.secondaryTarget?.id === pageId && state.secondaryTarget.title ? { title: state.secondaryTarget.title } : {}),
            }
          : null,
      })),
      setSuggestedSecondaryPageId: pageId => set(state => ({
        secondaryPageId: pageId,
        ...(state.secondaryTarget && !isPageSplitKind(state.secondaryTarget)
          ? {}
          : {
              secondaryTarget: pageId
                ? {
                    kind: state.secondaryTarget?.id === pageId && state.secondaryTarget.kind === 'pdf' ? 'pdf' : 'notebook-page',
                    id: pageId,
                  }
                : null,
            }),
      })),
      secondaryTarget: null,
      setSecondaryTarget: target => set({
        secondaryTarget: target,
        secondaryPageId: isPageSplitKind(target) ? target!.id : null,
        hasExplicitReferenceSelection: Boolean(target),
      }),
      activePane: 'primary',
      setActivePane: pane => set({ activePane: pane }),
      secondaryZoomByKey: {},
      setSecondaryZoom: (key, zoom) => set(state => ({
        secondaryZoomByKey: recordBoundedZoom(state.secondaryZoomByKey, key, zoom),
      })),
      openInSplitPane: (target, orientation) => set({
        secondaryTarget: target,
        secondaryPageId: isPageSplitKind(target) ? target.id : null,
        hasExplicitReferenceSelection: true,
        paneLayout: orientation === 'horizontal' ? 'horizontal-split' : 'vertical-split',
        activePane: 'secondary',
      }),
      toggleSplitOrientation: () => set(state => ({
        paneLayout: state.paneLayout === 'horizontal-split' ? 'vertical-split' : 'horizontal-split',
      })),
      closeSplitPane: () => set({
        paneLayout: 'single',
        activePane: 'primary',
        splitFullscreenSnapshot: null,
      }),
      splitRatio: 0.5,
      setSplitRatio: ratio => set({ splitRatio: clampSplitRatio(ratio) }),
      splitFullscreenSnapshot: null,
      isBrowserFullscreen: false,
      setBrowserFullscreen: active => set({ isBrowserFullscreen: active }),
      isElectronFullScreen: false,
      setElectronFullScreen: active => set({ isElectronFullScreen: active }),
      fullscreenSurfaceControls: null,
      setFullscreenSurfaceControls: controls => set({ fullscreenSurfaceControls: controls }),
      enterFocusFullscreen: (context) => {
        const state = get();
        const ui = useUIStore.getState();
        const prevPanels =
          state.previousPanelState ??
          (state.notebookModeLevel !== 2
            ? {
                libraryVisible: state.notebookModeLevel === 0 ? ui.isSidebarOpen : state.isNotebookPaneVisible,
                propertiesVisible: ui.isPropertiesPanelOpen,
              }
            : null);
        const snapshot =
          state.splitFullscreenSnapshot ??
          createSplitFullscreenSnapshot({
            paneLayout: state.paneLayout,
            splitRatio: state.splitRatio,
            secondaryTarget: state.secondaryTarget,
            secondaryPageId: state.secondaryPageId,
            hasExplicitReferenceSelection: state.hasExplicitReferenceSelection,
            primaryPageId: context?.primaryPageId ?? null,
            primaryCanvasId: context?.primaryCanvasId ?? null,
            primaryRoute: context?.primaryRoute ?? '/app',
            maximizedPane: context?.maximizedPane ?? 'primary',
          });

        if (ui.isSidebarOpen) ui.toggleSidebar();
        if (ui.isPropertiesPanelOpen) ui.togglePropertiesPanel();

        set({
          previousPanelState: prevPanels,
          notebookModeLevel: 2,
          isNotebookPaneVisible: false,
          isToolbarCollapsed: true,
          paneLayout: snapshot ? 'single' : state.paneLayout,
          ...(snapshot ? { splitFullscreenSnapshot: snapshot } : {}),
        });
        return snapshot;
      },
      maximizeSecondaryToFullscreen: (context) =>
        get().enterFocusFullscreen({
          primaryPageId: context?.primaryPageId ?? null,
          primaryCanvasId: context?.primaryCanvasId ?? null,
          primaryRoute: context?.primaryRoute ?? '/app',
          maximizedPane: 'secondary',
        }),
      exitWorkspaceFullscreen: () => {
        const state = get();
        const snapshot = state.splitFullscreenSnapshot;
        const prevPanels = state.previousPanelState;
        const ui = useUIStore.getState();

        set({
          notebookModeLevel: 0,
          isNotebookPaneVisible: false,
          previousPanelState: null,
          fullscreenSurfaceControls: null,
          workspaceViewMode: state.workspaceViewMode === 'present' ? 'edit' : state.workspaceViewMode,
          ...(snapshot
            ? {
                paneLayout: snapshot.paneLayout,
                splitRatio: clampSplitRatio(snapshot.splitRatio),
                secondaryTarget: snapshot.secondaryTarget,
                secondaryPageId: snapshot.secondaryPageId,
                hasExplicitReferenceSelection: snapshot.hasExplicitReferenceSelection,
                activePane: 'primary' as const,
                splitFullscreenSnapshot: null,
              }
            : {}),
        });

        if (prevPanels) {
          const latestUi = useUIStore.getState();
          if (prevPanels.libraryVisible !== latestUi.isSidebarOpen) latestUi.toggleSidebar();
          if (prevPanels.propertiesVisible !== latestUi.isPropertiesPanelOpen) latestUi.togglePropertiesPanel();
        } else {
          void ui;
        }
        return snapshot;
      },
      laserMode: 'trail',
      setLaserMode: mode => set({ laserMode: mode }),
      openTabs: [],
      activeTabId: null,
      openTab: tab => set(state => openDocumentTab(state.openTabs, tab)),
      closeTab: tabId => set(state => {
        const result = closeDocumentTab(state.openTabs, state.activeTabId, tabId);
        const closedPageId = result.closed?.pageId;
        const matchesSecondary = Boolean(
          closedPageId && (state.secondaryPageId === closedPageId || state.secondaryTarget?.id === closedPageId),
        );
        return {
          openTabs: result.tabs,
          activeTabId: result.activeTabId,
          ...(matchesSecondary ? { secondaryPageId: null, secondaryTarget: null, hasExplicitReferenceSelection: false } : {}),
        };
      }),
      setActiveTab: tabId => set({ activeTabId: tabId }),
      reorderTabs: (from, to) => set(state => ({ openTabs: reorderDocumentTabs(state.openTabs, from, to) })),
      cycleTabs: direction => set(state => ({ activeTabId: cycleDocumentTab(state.openTabs, state.activeTabId, direction) })),
      openTabInSplit: tabId => set(state => {
        const split = splitDocumentTab(state.openTabs, tabId);
        if (!split) return {};
        const tab = state.openTabs.find(item => item.id === tabId);
        return {
          secondaryPageId: split.pageId,
          secondaryTarget: {
            kind: tab?.type === 'pdf' ? 'pdf' : 'notebook-page',
            id: split.pageId,
            ...(tab?.title ? { title: tab.title } : {}),
          },
          hasExplicitReferenceSelection: true,
          paneLayout: 'vertical-split',
        };
      }),
    }),
    {
      name: 'panvas-layout-store',
      partialize: state => ({
        scrollDirection: state.scrollDirection,
        paneLayout: state.paneLayout,
        secondaryPageId: state.secondaryPageId,
        secondaryTarget: state.secondaryTarget,
        secondaryZoomByKey: state.secondaryZoomByKey,
        hasExplicitReferenceSelection: state.hasExplicitReferenceSelection,
        splitRatio: state.splitRatio,
        laserMode: state.laserMode,
        openTabs: state.openTabs,
        activeTabId: state.activeTabId,
        // Always restart in Edit Mode. Restoring a presentation/read state can
        // otherwise make the app appear uneditable after a crash or upgrade.
        workspaceViewMode: 'edit' as const,
      }),
    },
  ),
);
