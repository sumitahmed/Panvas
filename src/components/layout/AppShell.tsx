// ============================================
// Panvas — App Shell (Main Layout)
// ============================================

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { ArrowLeftRight, ArrowUpDown, Minimize2, PanelRight, PenTool } from 'lucide-react';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { PanelResizeHandle, clampPanelWidth } from '@/components/ui/PanelResizeHandle';
import { applyFullDarkViewClass } from '@/lib/theme';
import { isAnyWorkspaceFullscreen } from '@/lib/splitScreenState';
import { useLocation } from 'wouter';
import { Sidebar } from './Sidebar';
import { TopBar } from './TopBar';
import { StatusBar } from './StatusBar';
import {
  DEFAULT_SIDEBAR_WIDTH,
  MAX_SIDEBAR_WIDTH,
  MIN_SIDEBAR_WIDTH,
  useUIStore,
} from '@/stores/uiStore';
import { useLayoutStore } from '@/stores/layoutStore';
import { useWorkspaceStore } from '@/stores/workspaceStore';
import { exitFullscreenSession } from '@/components/workspace/workspaceFullscreenActions';
import { useShallow } from 'zustand/react/shallow';
import { useIsMobileViewport } from '@/hooks/useIsMobileViewport';
import { useIsCompactTouchViewport } from '@/hooks/useIsCompactTouchViewport';
import { useViewportTier } from '@/hooks/useViewportTier';
import { useMobileVisualViewport } from '@/hooks/useMobileVisualViewport';
import { useHasTouchInput } from '@/hooks/useHasTouchInput';
import { PanvasAiHost } from '@/ai/PanvasAiHost';
import { StudyReminderWatcher } from './StudyReminderWatcher';

const isElectronShell = typeof window !== 'undefined' && Boolean(window.panvas);
const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPod|iPad/i.test(navigator.userAgent || navigator.platform);
const isElectronOnWindows = isElectronShell && !isMac;
const ELECTRON_CAPTION_SAFE_WIDTH = 156;

interface AppShellProps {
  children: React.ReactNode;
}

export function AppShell({ children }: AppShellProps) {
  const {
    isSidebarOpen,
    sidebarWidth,
    setSidebarWidth,
    inspectorWidth,
    isPropertiesPanelOpen,
    isFullDarkViewChoiceOpen,
    setFullDarkView,
  } = useUIStore(useShallow(state => ({
    isSidebarOpen: state.isSidebarOpen,
    sidebarWidth: state.sidebarWidth,
    setSidebarWidth: state.setSidebarWidth,
    inspectorWidth: state.inspectorWidth,
    isPropertiesPanelOpen: state.isPropertiesPanelOpen,
    isFullDarkViewChoiceOpen: state.isFullDarkViewChoiceOpen,
    setFullDarkView: state.setFullDarkView,
  })));
  const sidebarHostRef = useRef<HTMLDivElement>(null);
  const [viewportWidth, setViewportWidth] = useState(() => (typeof window !== 'undefined' ? window.innerWidth : 1280));
  const [isSidebarResizing, setIsSidebarResizing] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener('resize', onResize, { passive: true });
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const maxResponsiveSidebarWidth =
    viewportWidth <= 1023
      ? 224
      : Math.max(
          MIN_SIDEBAR_WIDTH,
          Math.min(MAX_SIDEBAR_WIDTH, Math.floor(viewportWidth * 0.42)),
        );
  const effectiveSidebarWidth = clampPanelWidth(sidebarWidth, MIN_SIDEBAR_WIDTH, maxResponsiveSidebarWidth);

  const handleSidebarResize = useCallback((nextWidth: number, commit: boolean) => {
    setIsSidebarResizing(!commit);
    if (sidebarHostRef.current) {
      sidebarHostRef.current.style.width = `${nextWidth}px`;
    }
    if (commit) {
      setSidebarWidth(nextWidth);
    }
  }, [setSidebarWidth]);
  const {
    notebookModeLevel,
    workspaceViewMode,
    splitFullscreenSnapshot,
    isBrowserFullscreen,
    isElectronFullScreen,
    scrollDirection,
    toggleScrollDirection,
    fullscreenSurfaceControls,
  } = useLayoutStore(useShallow(state => ({
    notebookModeLevel: state.notebookModeLevel,
    workspaceViewMode: state.workspaceViewMode,
    splitFullscreenSnapshot: state.splitFullscreenSnapshot,
    isBrowserFullscreen: state.isBrowserFullscreen,
    isElectronFullScreen: state.isElectronFullScreen,
    scrollDirection: state.scrollDirection,
    toggleScrollDirection: state.toggleScrollDirection,
    fullscreenSurfaceControls: state.fullscreenSurfaceControls,
  })));
  const isMobileViewport = useIsMobileViewport();
  const hasTouchInput = useHasTouchInput();
  const useLibraryDrawer = useIsMobileViewport(819);
  const compactTouchViewport = useIsCompactTouchViewport();
  const viewportTier = useViewportTier();
  useMobileVisualViewport(hasTouchInput || isMobileViewport);

  // Landscape phones and small touch tablets (600–1023px, coarse pointer) share
  // the phone chrome contract. Expose the state for stylesheet scoping so the
  // dock, sheets, and status bar rules follow the device, not just the width.
  useEffect(() => {
    document.documentElement.dataset.panvasCompactTouch = compactTouchViewport ? 'true' : 'false';
    document.documentElement.dataset.electronWin = isElectronOnWindows ? 'true' : 'false';
  }, [compactTouchViewport]);

  const [location, setLocation] = useLocation();
  const hideAppChrome = notebookModeLevel > 0 || workspaceViewMode === 'present';
  const isFullscreenActive = isAnyWorkspaceFullscreen({
    notebookModeLevel,
    workspaceViewMode,
    splitFullscreenSnapshot,
    isBrowserFullscreen,
  });
  const wasBrowserFullscreenRef = useRef(
    typeof document !== 'undefined' ? Boolean(document.fullscreenElement) : false,
  );
  const wasElectronFullScreenRef = useRef(false);

  // Keep native Electron OS fullscreen in sync with Panvas UI & Split View state.
  useEffect(() => {
    const wc = typeof window !== 'undefined' ? window.panvas?.windowControls : undefined;
    if (!wc) return undefined;
    let activeListener = true;
    void wc.isFullScreen().then((active) => {
      if (!activeListener) return;
      wasElectronFullScreenRef.current = active;
      useLayoutStore.getState().setElectronFullScreen(active);
    }).catch(() => {});
    const unsubscribe = wc.onFullScreenChange((active) => {
      const wasActive = wasElectronFullScreenRef.current;
      wasElectronFullScreenRef.current = active;
      useLayoutStore.getState().setElectronFullScreen(active);
      if (wasActive && !active) {
        const state = useLayoutStore.getState();
        if (
          state.notebookModeLevel > 0 ||
          state.workspaceViewMode === 'present' ||
          state.splitFullscreenSnapshot !== null
        ) {
          exitFullscreenSession(setLocation);
        }
      }
    });
    return () => {
      activeListener = false;
      unsubscribe();
    };
  }, [setLocation]);

  // Keep native browser fullscreen (F11 / requestFullscreen) in sync with Panvas UI & Split View state.
  useEffect(() => {
    const syncNativeFullscreen = () => {
      const active = Boolean(document.fullscreenElement);
      const wasActive = wasBrowserFullscreenRef.current;
      wasBrowserFullscreenRef.current = active;
      useLayoutStore.getState().setBrowserFullscreen(active);
      if (wasActive && !active) {
        const state = useLayoutStore.getState();
        if (
          state.notebookModeLevel > 0 ||
          state.workspaceViewMode === 'present' ||
          state.splitFullscreenSnapshot !== null
        ) {
          exitFullscreenSession(setLocation);
        }
      }
    };
    syncNativeFullscreen();
    document.addEventListener('fullscreenchange', syncNativeFullscreen);
    return () => document.removeEventListener('fullscreenchange', syncNativeFullscreen);
  }, [setLocation]);

  // Allow Escape to exit fullscreen / focus / present / promoted split pane cleanly.
  useEffect(() => {
    if (!isFullscreenActive) return undefined;
    const handleFullscreenEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      const target = event.target as HTMLElement | null;
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        target?.isContentEditable
      ) {
        return;
      }
      if (document.querySelector('[role="dialog"][aria-modal="true"]:not([aria-label="Presentation mode"])')) {
        return;
      }
      event.preventDefault();
      exitFullscreenSession(setLocation);
    };
    window.addEventListener('keydown', handleFullscreenEscape);
    return () => window.removeEventListener('keydown', handleFullscreenEscape);
  }, [isFullscreenActive, setLocation]);
  useEffect(() => {
    const printing = (active: boolean) => {
      document.documentElement.classList[active ? 'add' : 'remove']('panvas-printing');
      flushSync(() => useUIStore.setState({ isPrinting: active }));
      const state = useUIStore.getState();
      applyFullDarkViewClass(state.theme, state.fullDarkView && !active);
    };
    const before = () => printing(true), after = () => printing(false);
    window.addEventListener('beforeprint', before);
    window.addEventListener('afterprint', after);
    return () => { window.removeEventListener('beforeprint', before); window.removeEventListener('afterprint', after); };
  }, []);

  // On phones the library sidebar is an overlay rather than a flex column.
  // Picking a destination (route navigation or opening a document) dismisses
  // it, Escape closes it, and the scrim tap closes it. Desktop and tablet
  // keep the inline sidebar untouched.
  const getDismissSignal = (pathname: string, state = useWorkspaceStore.getState()) =>
    `${pathname}|${state.activePageId ?? ''}|${state.activeCanvasId ?? ''}`;
  const lastDismissSignalRef = useRef(getDismissSignal(location));
  const enteredMobileViewportRef = useRef(false);

  // A persistent desktop sidebar should not obscure a newly opened phone
  // workspace. This runs only when crossing into the phone breakpoint, never
  // when the person intentionally opens the drawer from the top bar.
  useEffect(() => {
    if (!useLibraryDrawer) {
      enteredMobileViewportRef.current = false;
      return;
    }
    if (enteredMobileViewportRef.current) return;
    enteredMobileViewportRef.current = true;
    const { isSidebarOpen: open, toggleSidebar } = useUIStore.getState();
    if (open) toggleSidebar();
  }, [useLibraryDrawer]);

  useEffect(() => {
    if (!useLibraryDrawer) {
      lastDismissSignalRef.current = getDismissSignal(location);
      return undefined;
    }
    const dismissIfChanged = () => {
      const signal = getDismissSignal(location);
      if (lastDismissSignalRef.current === signal) return;
      lastDismissSignalRef.current = signal;
      const { isSidebarOpen: open, toggleSidebar } = useUIStore.getState();
      if (open) toggleSidebar();
    };
    dismissIfChanged();
    return useWorkspaceStore.subscribe((state, prevState) => {
      if (state.activePageId === prevState.activePageId && state.activeCanvasId === prevState.activeCanvasId) return;
      dismissIfChanged();
    });
  }, [location, useLibraryDrawer]);

  useEffect(() => {
    if (!useLibraryDrawer || !isSidebarOpen) return undefined;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      const { isSidebarOpen: open, toggleSidebar } = useUIStore.getState();
      if (open) toggleSidebar();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [useLibraryDrawer, isSidebarOpen]);

  const showShellExitPill =
    isFullscreenActive &&
    (typeof document === 'undefined' || !document.fullscreenElement || document.fullscreenElement === document.documentElement);
  const isFullscreenAnnotateOpen = Boolean(fullscreenSurfaceControls?.isAnnotateOpen);
  const showAutoHideHoverBar = showShellExitPill && !isFullscreenAnnotateOpen;
  // When Electron OS fullscreen is active, native Windows caption buttons (- [] X)
  // are completely hidden. Only reserve caption clearance in the rare fallback case
  // where a Windows Electron window stays non-OS-fullscreen during focus mode.
  const needsWindowsCaptionClearance = isElectronOnWindows && !isElectronFullScreen && !isBrowserFullscreen;
  const shiftFullscreenHoverForInspector = isPropertiesPanelOpen && !isMobileViewport && workspaceViewMode !== 'present';

  const [isFullscreenBarVisible, setIsFullscreenBarVisible] = useState(false);
  const fullscreenHideTimerRef = useRef<number | null>(null);
  const isHoveringFullscreenPillRef = useRef(false);

  const clearFullscreenHideTimer = useCallback(() => {
    if (fullscreenHideTimerRef.current !== null) {
      window.clearTimeout(fullscreenHideTimerRef.current);
      fullscreenHideTimerRef.current = null;
    }
  }, []);

  const revealFullscreenBar = useCallback((autoHideAfterMs?: number) => {
    clearFullscreenHideTimer();
    setIsFullscreenBarVisible(true);
    if (autoHideAfterMs && autoHideAfterMs > 0) {
      fullscreenHideTimerRef.current = window.setTimeout(() => {
        if (!isHoveringFullscreenPillRef.current) {
          setIsFullscreenBarVisible(false);
        }
      }, autoHideAfterMs);
    }
  }, [clearFullscreenHideTimer]);

  const scheduleHideFullscreenBar = useCallback((delayMs = 650) => {
    clearFullscreenHideTimer();
    fullscreenHideTimerRef.current = window.setTimeout(() => {
      if (!isHoveringFullscreenPillRef.current) {
        setIsFullscreenBarVisible(false);
      }
    }, delayMs);
  }, [clearFullscreenHideTimer]);

  useEffect(() => {
    if (!showAutoHideHoverBar) {
      clearFullscreenHideTimer();
      isHoveringFullscreenPillRef.current = false;
      setIsFullscreenBarVisible(false);
      return undefined;
    }
    const handlePointerMove = (event: PointerEvent) => {
      if (event.pointerType === 'touch') return;
      if (event.clientY <= 18) {
        revealFullscreenBar();
      } else if (event.clientY > 72 && !isHoveringFullscreenPillRef.current) {
        setIsFullscreenBarVisible((visible) => {
          if (visible) scheduleHideFullscreenBar(600);
          return visible;
        });
      }
    };
    const handleScrollOrWheel = () => {
      if (isHoveringFullscreenPillRef.current) return;
      clearFullscreenHideTimer();
      setIsFullscreenBarVisible(false);
    };
    window.addEventListener('pointermove', handlePointerMove, { passive: true });
    window.addEventListener('wheel', handleScrollOrWheel, { passive: true });
    return () => {
      clearFullscreenHideTimer();
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('wheel', handleScrollOrWheel);
    };
  }, [showAutoHideHoverBar, clearFullscreenHideTimer, revealFullscreenBar, scheduleHideFullscreenBar]);

  const hasFullscreenSurfaceActions = Boolean(
    fullscreenSurfaceControls?.pageLabel ||
    fullscreenSurfaceControls?.onToggleAnnotate ||
    fullscreenSurfaceControls?.showScrollDirection ||
    fullscreenSurfaceControls?.showInspector,
  );

  return (
    <div
      data-touch-input={hasTouchInput}
      data-viewport-tier={viewportTier}
      data-electron-win={isElectronOnWindows ? 'true' : 'false'}
      data-electron-fullscreen={isElectronFullScreen ? 'true' : 'false'}
      data-fullscreen={isFullscreenActive ? 'true' : 'false'}
      style={{ '--panvas-inspector-width': `${inspectorWidth}px` } as React.CSSProperties}
      className="panvas-app-shell h-[100dvh] w-full min-w-0 flex flex-col overflow-hidden bg-panvas-bg-primary"
    >
      <ConfirmDialog open={isFullDarkViewChoiceOpen} title="Enable Full Dark View?" description="Darken notebook pages and PDFs too for easier low-light reading. Your original files, page colors and ink are not changed." confirmLabel="Full Dark View" cancelLabel="Standard Dark" tone="neutral" onConfirm={() => setFullDarkView(true)} onCancel={() => setFullDarkView(false)} />
      {/* Top Bar */}
      <div className={hideAppChrome ? 'hidden' : ''}>
        <TopBar />
      </div>

      {/* Main Content */}
      <div className="flex-1 flex overflow-hidden relative">
        {/* Mobile scrim: phones & narrow tablets only; desktop never renders it visible. */}
        {isSidebarOpen && !hideAppChrome && (
          <button
            type="button"
            onClick={() => useUIStore.getState().toggleSidebar()}
            aria-label="Close library sidebar"
            className="fixed inset-0 z-30 bg-black/25 backdrop-blur-[1px] hidden max-[819px]:block"
          />
        )}
        {/* Main Sidebar. Draggable/resizable on desktop/tablet; overlays content as a drawer on <820px. */}
        <div
          ref={sidebarHostRef}
          data-resizing={isSidebarResizing ? 'true' : 'false'}
          className={(hideAppChrome || !isSidebarOpen) ? 'hidden' : 'panvas-sidebar-host relative h-full flex-shrink-0 overflow-visible max-[1023px]:max-w-[14rem] max-[599px]:absolute max-[819px]:absolute max-[819px]:inset-y-0 max-[819px]:left-0 max-[819px]:z-40 max-[819px]:h-full max-[819px]:max-w-[min(20rem,86vw)] max-[819px]:shadow-2xl'}
          style={{ width: useLibraryDrawer ? Math.min(effectiveSidebarWidth, 300) : effectiveSidebarWidth }}
        >
          <Sidebar />
          {!useLibraryDrawer && (
            <PanelResizeHandle
              side="right"
              width={effectiveSidebarWidth}
              minWidth={MIN_SIDEBAR_WIDTH}
              maxWidth={MAX_SIDEBAR_WIDTH}
              defaultWidth={DEFAULT_SIDEBAR_WIDTH}
              getMaxWidth={() =>
                window.innerWidth <= 1023
                  ? 224
                  : Math.max(MIN_SIDEBAR_WIDTH, Math.min(MAX_SIDEBAR_WIDTH, Math.floor(window.innerWidth * 0.42)))
              }
              ariaLabel="Resize library sidebar"
              testId="sidebar-resize-handle"
              onResize={handleSidebarResize}
              className="max-[819px]:hidden"
            />
          )}
        </div>

        {/* Canvas Area */}
        <div className="flex-1 min-w-0 min-h-0 relative overflow-hidden">
          {children}
        </div>
        <PanvasAiHost hideAppChrome={hideAppChrome} />
        <StudyReminderWatcher />
      </div>

      {/* Status Bar. Phones and landscape touch sessions read documents
          without a desktop status band. */}
      <div className={hideAppChrome || compactTouchViewport ? 'hidden' : 'max-[599px]:hidden'}>
        <StatusBar />
      </div>

      {/* Auto-hide top-edge hover reveal pill in fullscreen:
          100% pure unobstructed document while reading/scrolling; glides down smoothly
          when moving the pointer to the top edge (or tapping top edge on touch). */}
      {showAutoHideHoverBar && (
        <>
          <div
            aria-hidden="true"
            data-testid="fullscreen-top-edge-sensor"
            onMouseEnter={() => revealFullscreenBar()}
            onPointerDown={(event) => {
              if (event.pointerType === 'touch') {
                revealFullscreenBar(4000);
              }
            }}
            style={{
              right: shiftFullscreenHoverForInspector
                ? `${inspectorWidth}px`
                : needsWindowsCaptionClearance
                  ? `${ELECTRON_CAPTION_SAFE_WIDTH}px`
                  : '0px',
            }}
            className="fixed top-0 left-0 z-50 h-4 touch-manipulation"
          />
          <div
            data-testid="fullscreen-hover-bar"
            data-visible={isFullscreenBarVisible ? 'true' : 'false'}
            style={{
              right: shiftFullscreenHoverForInspector
                ? `${inspectorWidth}px`
                : needsWindowsCaptionClearance
                  ? `${ELECTRON_CAPTION_SAFE_WIDTH}px`
                  : 'max(0px, env(safe-area-inset-right))',
              top: 'max(0.625rem, env(safe-area-inset-top))',
            }}
            className={`panvas-layer-sheet fixed left-0 z-50 flex justify-center px-3 transition-[transform,opacity] duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-opacity pointer-events-none ${
              isFullscreenBarVisible ? 'opacity-100 translate-y-0' : 'opacity-0 -translate-y-3'
            }`}
          >
            <div
              role="toolbar"
              aria-label="Fullscreen quick controls"
              onMouseEnter={() => {
                isHoveringFullscreenPillRef.current = true;
                revealFullscreenBar();
              }}
              onMouseLeave={() => {
                isHoveringFullscreenPillRef.current = false;
                scheduleHideFullscreenBar(650);
              }}
              onFocusCapture={() => revealFullscreenBar()}
              onBlurCapture={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                  scheduleHideFullscreenBar(400);
                }
              }}
              style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
              className={`inline-flex max-w-[calc(100vw-1.5rem)] items-center gap-0.5 rounded-full border border-panvas-border-default/90 bg-panvas-bg-elevated/92 p-1 text-panvas-text-primary shadow-floating backdrop-blur-xl ${
                isFullscreenBarVisible ? 'pointer-events-auto' : 'pointer-events-none'
              }`}
            >
              {fullscreenSurfaceControls?.pageLabel && (
                <>
                  <span className="px-2.5 text-[11px] font-medium tabular-nums text-panvas-text-secondary select-none whitespace-nowrap">
                    {fullscreenSurfaceControls.pageLabel}
                  </span>
                  <span className="h-3.5 w-px bg-panvas-border-subtle shrink-0" aria-hidden="true" />
                </>
              )}

              {fullscreenSurfaceControls?.onToggleAnnotate && (
                <button
                  type="button"
                  data-testid="fullscreen-annotate-toggle"
                  onClick={() => {
                    isHoveringFullscreenPillRef.current = false;
                    setIsFullscreenBarVisible(false);
                    fullscreenSurfaceControls.onToggleAnnotate?.();
                  }}
                  title="Annotate"
                  aria-label="Annotate"
                  className="inline-flex h-7 w-7 items-center justify-center rounded-full text-panvas-text-secondary transition-[background-color,color,transform] duration-150 ease-out hover:bg-panvas-bg-hover hover:text-panvas-text-primary active:scale-[0.95] motion-reduce:active:scale-100 focus-ring"
                >
                  <PenTool size={14} aria-hidden="true" />
                </button>
              )}

              {fullscreenSurfaceControls?.showScrollDirection && (
                <button
                  type="button"
                  data-testid="fullscreen-scroll-direction-toggle"
                  onClick={toggleScrollDirection}
                  aria-pressed={scrollDirection === 'horizontal'}
                  title={scrollDirection === 'horizontal' ? 'Switch to vertical scrolling' : 'Switch to horizontal scrolling'}
                  aria-label={scrollDirection === 'horizontal' ? 'Switch to vertical scrolling' : 'Switch to horizontal scrolling'}
                  className={`inline-flex h-7 w-7 items-center justify-center rounded-full transition-[background-color,color,transform] duration-150 ease-out active:scale-[0.95] motion-reduce:active:scale-100 focus-ring ${
                    scrollDirection === 'horizontal'
                      ? 'bg-panvas-accent-blue/15 text-panvas-accent-blue'
                      : 'text-panvas-text-secondary hover:bg-panvas-bg-hover hover:text-panvas-text-primary'
                  }`}
                >
                  {scrollDirection === 'horizontal' ? <ArrowLeftRight size={14} aria-hidden="true" /> : <ArrowUpDown size={14} aria-hidden="true" />}
                </button>
              )}

              {fullscreenSurfaceControls?.showInspector && (
                <button
                  type="button"
                  data-testid="fullscreen-inspector-toggle"
                  onClick={() => useUIStore.getState().togglePropertiesPanel()}
                  aria-pressed={isPropertiesPanelOpen}
                  title="Page & view"
                  aria-label="Open page and view inspector"
                  className={`inline-flex h-7 w-7 items-center justify-center rounded-full transition-[background-color,color,transform] duration-150 ease-out active:scale-[0.95] motion-reduce:active:scale-100 focus-ring ${
                    isPropertiesPanelOpen
                      ? 'bg-panvas-accent-blue/15 text-panvas-accent-blue'
                      : 'text-panvas-text-secondary hover:bg-panvas-bg-hover hover:text-panvas-text-primary'
                  }`}
                >
                  <PanelRight size={14} aria-hidden="true" />
                </button>
              )}

              {hasFullscreenSurfaceActions && (
                <span className="mx-0.5 h-3.5 w-px bg-panvas-border-subtle shrink-0" aria-hidden="true" />
              )}

              <button
                type="button"
                data-testid="exit-fullscreen-pill"
                onClick={() => exitFullscreenSession(setLocation)}
                aria-label="Exit Fullscreen"
                title={splitFullscreenSnapshot ? 'Exit Fullscreen · Return to Split (Esc)' : 'Exit Fullscreen (Esc)'}
                data-electron-caption-safe-width={ELECTRON_CAPTION_SAFE_WIDTH}
                style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
                className="inline-flex h-7 w-7 items-center justify-center rounded-full text-panvas-text-secondary transition-[background-color,color,transform] duration-150 ease-out hover:bg-panvas-bg-hover hover:text-panvas-text-primary active:scale-[0.95] motion-reduce:active:scale-100 focus-ring"
              >
                <Minimize2 size={14} aria-hidden="true" />
                <span className="sr-only truncate">
                  {splitFullscreenSnapshot ? 'Exit Fullscreen · Return to Split' : 'Exit Fullscreen'}
                </span>
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
