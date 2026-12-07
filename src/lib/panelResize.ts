// ============================================
// Panvas — Panel Resize Bounds & Clamping Helpers
// ============================================

export const DEFAULT_SIDEBAR_WIDTH = 286;
export const MIN_SIDEBAR_WIDTH = 200;
export const MAX_SIDEBAR_WIDTH = 480;

export const DEFAULT_INSPECTOR_WIDTH = 288;
export const MIN_INSPECTOR_WIDTH = 260;
export const MAX_INSPECTOR_WIDTH = 420;

export function clampPanelWidth(width: number, minWidth: number, maxWidth: number): number {
  const safeMax = Math.max(minWidth, maxWidth);
  if (!Number.isFinite(width)) return minWidth;
  return Math.round(Math.max(minWidth, Math.min(safeMax, width)));
}

export function resolveMaxSidebarWidthForViewport(viewportWidth: number): number {
  if (!Number.isFinite(viewportWidth)) return MAX_SIDEBAR_WIDTH;
  if (viewportWidth <= 1023) return 224;
  return Math.max(MIN_SIDEBAR_WIDTH, Math.min(MAX_SIDEBAR_WIDTH, Math.floor(viewportWidth * 0.42)));
}

export function resolveMaxInspectorWidthForViewport(viewportWidth: number): number {
  if (!Number.isFinite(viewportWidth)) return MAX_INSPECTOR_WIDTH;
  return Math.max(MIN_INSPECTOR_WIDTH, Math.min(MAX_INSPECTOR_WIDTH, Math.floor(viewportWidth * 0.42)));
}
