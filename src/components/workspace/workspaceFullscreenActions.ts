// ============================================
// Panvas — Unified Fullscreen & Split-Restore Helpers
// Guarantees every fullscreen/focus trigger preserves and restores Split View cleanly.
// ============================================

import type { SplitPaneTarget } from '@/lib/splitScreenState';
import { useLayoutStore } from '@/stores/layoutStore';
import { useWorkspaceStore } from '@/stores/workspaceStore';

/** Enter full-page / focus mode on the primary pane while preserving any active Split View. */
export function enterPrimaryWorkspaceFullscreen(currentRoute = '/app'): void {
  const ws = useWorkspaceStore.getState();
  useLayoutStore.getState().enterFocusFullscreen({
    primaryPageId: ws.activePageId,
    primaryCanvasId: ws.activeCanvasId,
    primaryRoute: currentRoute,
    maximizedPane: 'primary',
  });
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
 * Exit all active fullscreen/focus/presentation states (including browser DOM
 * fullscreen if active) and cleanly restore any pre-fullscreen Split View.
 */
export function exitFullscreenSession(navigate?: (to: string) => void): void {
  if (typeof document !== 'undefined' && document.fullscreenElement && typeof document.exitFullscreen === 'function') {
    void document.exitFullscreen().catch(() => {});
  }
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
