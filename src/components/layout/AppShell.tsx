// ============================================
// Panvas — App Shell (Main Layout)
// ============================================

import React, { useEffect, useRef } from 'react';
import { flushSync } from 'react-dom';
import { Minimize2 } from 'lucide-react';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { applyFullDarkViewClass } from '@/lib/theme';
import { isAnyWorkspaceFullscreen } from '@/lib/splitScreenState';
import { useLocation } from 'wouter';
import { Sidebar } from './Sidebar';
import { TopBar } from './TopBar';
import { StatusBar } from './StatusBar';
import { useUIStore } from '@/stores/uiStore';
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
  const { isSidebarOpen, sidebarWidth, isFullDarkViewChoiceOpen, setFullDarkView } = useUIStore(useShallow(state => ({
    isSidebarOpen: state.isSidebarOpen,
    sidebarWidth: state.sidebarWidth,
    isFullDarkViewChoiceOpen: state.isFullDarkViewChoiceOpen,
    setFullDarkView: state.setFullDarkView,
  })));
  const { notebookModeLevel, workspaceViewMode, splitFullscreenSnapshot, isBrowserFullscreen } = useLayoutStore(useShallow(state => ({
    notebookModeLevel: state.notebookModeLevel,
    workspaceViewMode: state.workspaceViewMode,
    splitFullscreenSnapshot: state.splitFullscreenSnapshot,
    isBrowserFullscreen: state.isBrowserFullscreen,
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

  return (
    <div data-touch-input={hasTouchInput} data-viewport-tier={viewportTier} className="panvas-app-shell h-[100dvh] w-full min-w-0 flex flex-col overflow-hidden bg-panvas-bg-primary">
      <ConfirmDialog open={isFullDarkViewChoiceOpen} title="Enable Full Dark View?" description="Darken notebook pages and PDFs too for easier low-light reading. Your original files, page colors and ink are not changed." confirmLabel="Full Dark View" cancelLabel="Standard Dark" tone="neutral" onConfirm={() => setFullDarkView(true)} onCancel={() => setFullDarkView(false)} />
      {/* Top Bar */}
      <div className={hideAppChrome ? 'hidden' : ''}>
        <TopBar />
      </div>

      {/* Main Content */}
      <div className="flex-1 flex overflow-hidden relative">
        {/* Mobile scrim: phones only; desktop/tablet never render it visible. */}
        {isSidebarOpen && !hideAppChrome && (
          <button
            type="button"
            onClick={() => useUIStore.getState().toggleSidebar()}
            aria-label="Close library sidebar"
            className="fixed inset-0 z-30 bg-black/20 hidden max-[819px]:block"
          />
        )}
        {/* Main Sidebar. On phones it overlays the full-width content row
            instead of squeezing it, so document layout never changes. */}
        <div className={(hideAppChrome || !isSidebarOpen) ? 'hidden' : 'h-full flex-shrink-0 overflow-hidden max-[1023px]:max-w-[14rem] max-[599px]:absolute max-[819px]:absolute max-[819px]:inset-y-0 max-[819px]:left-0 max-[819px]:z-40 max-[819px]:h-full max-[819px]:shadow-2xl'} style={{ width: sidebarWidth }}>
          <Sidebar />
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

      {/* Always-visible Exit Fullscreen floating pill across Focus, Present, Browser Fullscreen, and Promoted Split Panes */}
      {isFullscreenActive && (typeof document === 'undefined' || !document.fullscreenElement || document.fullscreenElement === document.documentElement) && (
        <button
          type="button"
          data-testid="exit-fullscreen-pill"
          onClick={() => exitFullscreenSession(setLocation)}
          aria-label="Exit Fullscreen"
          title={splitFullscreenSnapshot ? 'Exit Fullscreen and restore Split View (Esc)' : 'Exit Fullscreen (Esc)'}
          data-electron-caption-safe-width={ELECTRON_CAPTION_SAFE_WIDTH}
          style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
          className={`panvas-layer-sheet fixed z-50 inline-flex h-8 max-w-[calc(100vw-1.5rem)] truncate items-center gap-1.5 rounded-full border border-panvas-border-default bg-panvas-bg-elevated/95 px-3 text-xs font-medium text-panvas-text-primary shadow-floating backdrop-blur-md transition-colors hover:bg-panvas-bg-hover active:scale-[0.97] motion-reduce:active:scale-100 focus-ring ${
            hideAppChrome && isElectronOnWindows
              ? 'right-[156px] top-[6px]'
              : hideAppChrome
                ? 'right-[max(0.75rem,env(safe-area-inset-right))] top-[max(0.75rem,env(safe-area-inset-top))]'
                : 'right-[max(0.75rem,env(safe-area-inset-right))] top-[calc(3rem+env(safe-area-inset-top))]'
          }`}
        >
          <Minimize2 size={13} className="shrink-0 text-panvas-text-secondary" aria-hidden="true" />
          <span className="truncate">{splitFullscreenSnapshot ? 'Exit Fullscreen · Return to Split' : 'Exit Fullscreen'}</span>
        </button>
      )}
    </div>
  );
}
