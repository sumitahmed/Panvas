// ============================================
// Panvas — Pure Split-Screen State & Contracts
// Zero DOM / React dependencies so Node tests run directly.
// ============================================

export type SplitPaneTargetKind = 'notebook-page' | 'pdf' | 'word-doc' | 'slide-deck' | 'video';

export interface SplitPaneTarget {
  kind: SplitPaneTargetKind;
  id: string;
  title?: string;
}

export type SplitOrientation = 'vertical' | 'horizontal';
export type ActiveWorkspacePane = 'primary' | 'secondary';

export interface OpenInSplitDetail {
  target: SplitPaneTarget;
  orientation?: SplitOrientation;
}

export const MIN_SPLIT_RATIO = 0.25;
export const MAX_SPLIT_RATIO = 0.75;
export const DEFAULT_SPLIT_RATIO = 0.5;
export const SPLIT_MOBILE_BREAKPOINT_PX = 768;
export const SPLIT_COLLAPSE_BREAKPOINT_PX = 560;
export const MIN_SECONDARY_ZOOM = 0.35;
export const MAX_SECONDARY_ZOOM = 2.0;
export const DEFAULT_SECONDARY_ZOOM = 0.75;
export const MAX_REMEMBERED_SECONDARY_ZOOMS = 30;

export type EffectiveSplitLayout = 'single' | 'vertical-split' | 'horizontal-split';

export interface ResolvedSplitLayout {
  effectiveLayout: EffectiveSplitLayout;
  isSplitActive: boolean;
  isAutoStacked: boolean;
}

export type SplitSwapPlan =
  | {
      ok: true;
      mode: 'swap-pages';
      nextPrimary: SplitPaneTarget;
      nextSecondary: SplitPaneTarget;
    }
  | {
      ok: true;
      mode: 'promote-secondary';
      nextPrimary: SplitPaneTarget;
      nextSecondary: null;
    }
  | {
      ok: true;
      mode: 'navigate-primary';
      route: string;
      nextPrimary: SplitPaneTarget;
      nextSecondary: SplitPaneTarget | null;
    }
  | {
      ok: false;
      reason: 'no-secondary' | 'same-target' | 'unsupported-primary';
    };

export interface LegacySplitPageRef {
  id: string;
  type?: 'default' | 'pdf';
  title?: string;
  deletedAt?: number | null;
}

/** Clamp split divider ratio to [0.25, 0.75], falling back to 0.5 for non-finite values. */
export function clampSplitRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) return DEFAULT_SPLIT_RATIO;
  return Math.max(MIN_SPLIT_RATIO, Math.min(MAX_SPLIT_RATIO, ratio));
}

/** Clamp secondary pane zoom to [0.35, 2.0], falling back to 0.75 for non-finite values. */
export function clampSecondaryZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return DEFAULT_SECONDARY_ZOOM;
  return Math.max(MIN_SECONDARY_ZOOM, Math.min(MAX_SECONDARY_ZOOM, Math.round(zoom * 100) / 100));
}

/** Build a stable cache key for per-target remembered zoom levels. */
export function getSecondaryTargetKey(target: SplitPaneTarget): string {
  return `${target.kind}:${target.id}`;
}

/**
 * Resolve the effective split layout for a viewport width:
 * - 'single' or 'two-page' never renders a split pane
 * - < 560px collapses split mode cleanly
 * - < 768px auto-stacks 'vertical-split' into 'horizontal-split'
 */
export function resolveEffectiveSplitLayout(
  paneLayout: 'single' | 'vertical-split' | 'horizontal-split' | 'two-page',
  viewportWidthPx: number,
): ResolvedSplitLayout {
  if (paneLayout === 'single' || paneLayout === 'two-page') {
    return { effectiveLayout: 'single', isSplitActive: false, isAutoStacked: false };
  }
  const width = Number.isFinite(viewportWidthPx) ? viewportWidthPx : 1280;
  if (width < SPLIT_COLLAPSE_BREAKPOINT_PX) {
    return { effectiveLayout: 'single', isSplitActive: false, isAutoStacked: false };
  }
  if (width < SPLIT_MOBILE_BREAKPOINT_PX) {
    return {
      effectiveLayout: 'horizontal-split',
      isSplitActive: true,
      isAutoStacked: paneLayout === 'vertical-split',
    };
  }
  return {
    effectiveLayout: paneLayout,
    isSplitActive: true,
    isAutoStacked: false,
  };
}

/**
 * Plan a swap between primary and secondary split panes across all 5 target kinds.
 */
export function planSplitPaneSwap(
  primary: SplitPaneTarget | null,
  secondary: SplitPaneTarget | null,
): SplitSwapPlan {
  if (!secondary || !secondary.id) {
    return { ok: false, reason: 'no-secondary' };
  }

  if (secondary.kind === 'notebook-page' || secondary.kind === 'pdf') {
    if (primary && (primary.kind === 'notebook-page' || primary.kind === 'pdf')) {
      if (primary.id === secondary.id) {
        return { ok: false, reason: 'same-target' };
      }
      return {
        ok: true,
        mode: 'swap-pages',
        nextPrimary: secondary,
        nextSecondary: primary,
      };
    }
    return {
      ok: true,
      mode: 'promote-secondary',
      nextPrimary: secondary,
      nextSecondary: null,
    };
  }

  const demotedPrimary =
    primary && (primary.kind === 'notebook-page' || primary.kind === 'pdf') ? primary : null;

  if (secondary.kind === 'word-doc') {
    return {
      ok: true,
      mode: 'navigate-primary',
      route: `/app/docs/${encodeURIComponent(secondary.id)}`,
      nextPrimary: secondary,
      nextSecondary: demotedPrimary,
    };
  }

  if (secondary.kind === 'slide-deck') {
    return {
      ok: true,
      mode: 'navigate-primary',
      route: `/app/slides/${encodeURIComponent(secondary.id)}`,
      nextPrimary: secondary,
      nextSecondary: demotedPrimary,
    };
  }

  return { ok: false, reason: 'unsupported-primary' };
}

/**
 * Normalize a persisted or runtime secondary target, seamlessly migrating
 * legacy `secondaryPageId` strings into typed `SplitPaneTarget` objects.
 */
export function normalizeSecondaryTarget(
  target: SplitPaneTarget | null | undefined,
  legacySecondaryPageId: string | null | undefined,
  pages: ReadonlyArray<LegacySplitPageRef> = [],
): SplitPaneTarget | null {
  if (target && typeof target.id === 'string' && target.id.trim().length > 0) {
    if (target.kind === 'word-doc' || target.kind === 'slide-deck' || target.kind === 'video') {
      return { ...target };
    }
    if (target.kind === 'notebook-page' || target.kind === 'pdf') {
      if (pages.length === 0) return { ...target };
      const matched = pages.find(p => p.id === target.id && !p.deletedAt);
      if (matched) {
        return {
          kind: matched.type === 'pdf' ? 'pdf' : 'notebook-page',
          id: matched.id,
          ...(target.title ?? matched.title ? { title: target.title ?? matched.title } : {}),
        };
      }
    }
  }

  if (typeof legacySecondaryPageId === 'string' && legacySecondaryPageId.trim().length > 0) {
    if (pages.length === 0) {
      return { kind: 'notebook-page', id: legacySecondaryPageId };
    }
    const matched = pages.find(p => p.id === legacySecondaryPageId && !p.deletedAt);
    if (matched) {
      return {
        kind: matched.type === 'pdf' ? 'pdf' : 'notebook-page',
        id: matched.id,
        ...(matched.title ? { title: matched.title } : {}),
      };
    }
  }

  return null;
}

  /** Dispatch the global `panvas:open-in-split` CustomEvent cleanly. */
export function dispatchOpenInSplit(target: SplitPaneTarget, orientation?: SplitOrientation): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent<OpenInSplitDetail>('panvas:open-in-split', {
      detail: orientation ? { target, orientation } : { target },
    }),
  );
}

export interface SplitFullscreenSnapshot {
  paneLayout: 'vertical-split' | 'horizontal-split';
  splitRatio: number;
  secondaryTarget: SplitPaneTarget | null;
  secondaryPageId: string | null;
  hasExplicitReferenceSelection: boolean;
  primaryPageId: string | null;
  primaryCanvasId: string | null;
  primaryRoute: string;
  maximizedPane: 'primary' | 'secondary';
}

export function createSplitFullscreenSnapshot(params: {
  paneLayout: 'single' | 'vertical-split' | 'horizontal-split' | 'two-page';
  splitRatio: number;
  secondaryTarget: SplitPaneTarget | null;
  secondaryPageId: string | null;
  hasExplicitReferenceSelection: boolean;
  primaryPageId: string | null;
  primaryCanvasId: string | null;
  primaryRoute?: string;
  maximizedPane: 'primary' | 'secondary';
}): SplitFullscreenSnapshot | null {
  if (params.paneLayout !== 'vertical-split' && params.paneLayout !== 'horizontal-split') {
    return null;
  }
  return {
    paneLayout: params.paneLayout,
    splitRatio: clampSplitRatio(params.splitRatio),
    secondaryTarget: params.secondaryTarget ? { ...params.secondaryTarget } : null,
    secondaryPageId: params.secondaryPageId,
    hasExplicitReferenceSelection: params.hasExplicitReferenceSelection,
    primaryPageId: params.primaryPageId,
    primaryCanvasId: params.primaryCanvasId,
    primaryRoute: params.primaryRoute || '/app',
    maximizedPane: params.maximizedPane,
  };
}

export function isAnyWorkspaceFullscreen(params: {
  notebookModeLevel: 0 | 1 | 2;
  workspaceViewMode: 'edit' | 'read' | 'present';
  splitFullscreenSnapshot: SplitFullscreenSnapshot | null;
  isBrowserFullscreen: boolean;
}): boolean {
  return (
    params.notebookModeLevel === 2 ||
    params.workspaceViewMode === 'present' ||
    params.splitFullscreenSnapshot !== null ||
    params.isBrowserFullscreen
  );
}
