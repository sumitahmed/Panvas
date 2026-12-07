// ============================================
// Panvas — Unified Fullscreen & Split-Restore Helpers
// Guarantees every fullscreen/focus trigger preserves and restores Split View cleanly.
// ============================================

import type { SplitPaneTarget } from '@/lib/splitScreenState';
import { useLayoutStore } from '@/stores/layoutStore';
import { useWorkspaceStore } from '@/stores/workspaceStore';

function requestNativeFullscreen(): void {
  if (typeof window !== 'undefined' && window.panvas?.windowControls?.setFullScreen) {
    void window.panvas.windowControls.setFullScreen(true).catch(() => {});
    return;
  }
  if (
    typeof document !== 'undefined' &&
    !document.fullscreenElement &&
    typeof document.documentElement?.requestFullscreen === 'function'
  ) {
    void document.documentElement.requestFullscreen().catch(() => {});
  }
}

function releaseNativeFullscreen(): void {
  if (typeof window !== 'undefined' && window.panvas?.windowControls?.setFullScreen) {
    void window.panvas.windowControls.setFullScreen(false).catch(() => {});
  }
  if (typeof document !== 'undefined' && document.fullscreenElement && typeof document.exitFullscreen === 'function') {
    void document.exitFullscreen().catch(() => {});
  }
}

/** Enter full-page / focus mode on the primary pane while preserving any active Split View. */
export function enterPrimaryWorkspaceFullscreen(currentRoute = '/app'): void {
  const ws = useWorkspaceStore.getState();
  useLayoutStore.getState().enterFocusFullscreen({
    primaryPageId: ws.activePageId,
    primaryCanvasId: ws.activeCanvasId,
    primaryRoute: currentRoute,
    maximizedPane: 'primary',
  });
  requestNativeFullscreen();
}

/**
 * Promote a secondary split pane document into fullscreen while saving a snapshot
 * of the active Split View so exiting fullscreen cleanly restores it.
 */
export function promoteSplitTargetFullscreen(
  target: SplitPaneTarget,
  currentRoute: string,
  navigate: (to: string) => void,
): void {
  const ws = useWorkspaceStore.getState();
  useLayoutStore.getState().maximizeSecondaryToFullscreen({
    primaryPageId: ws.activePageId,
    primaryCanvasId: ws.activeCanvasId,
    primaryRoute: currentRoute,
  });
  requestNativeFullscreen();

  if (target.kind === 'notebook-page' || target.kind === 'pdf') {
    void ws.setActivePage(target.id);
    return;
  }
  if (target.kind === 'word-doc') {
    navigate(`/app/docs/${encodeURIComponent(target.id)}`);
    return;
  }
  if (target.kind === 'slide-deck') {
    navigate(`/app/slides/${encodeURIComponent(target.id)}`);
    return;
  }
  if (target.kind === 'video') {
    window.dispatchEvent(
      new CustomEvent('panvas:open-video-player', {
        detail: { videoId: target.id, mode: 'floating' },
      }),
    );
  }
}

/**
 * Exit all active fullscreen/focus/presentation states (including OS / browser
 * fullscreen if active) and cleanly restore any pre-fullscreen Split View.
 */
export function exitFullscreenSession(navigate?: (to: string) => void): void {
  releaseNativeFullscreen();
  const snapshot = useLayoutStore.getState().exitWorkspaceFullscreen();
  if (!snapshot) return;

  const ws = useWorkspaceStore.getState();
  if (snapshot.primaryPageId) {
    void ws.setActivePage(snapshot.primaryPageId);
  } else if (snapshot.primaryCanvasId) {
    ws.setActiveCanvas(snapshot.primaryCanvasId);
  }
  if (navigate && snapshot.primaryRoute) {
    navigate(snapshot.primaryRoute);
  }
}
