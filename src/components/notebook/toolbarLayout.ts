// ============================================
// Panvas — Notebook toolbar responsive contract
// ============================================
// Pure width-to-groups mapping for NotebookFloatingToolbar, kept free of React
// so the breakpoints can be unit-tested (tests/toolbar-layout.test.ts).
//
// Locked Desktop & Tablet chronology:
//   1. history: [Undo, Redo]
//   2. core: [Pen, Eraser, Hand, Select, Text]
//   3. secondary writing tools: Highlighter, Marker, Pencil, Handwriting-to-Text
//   4. trailing utilities (More): Recall Tape, Image/Sticky, Shapes, Ruler, Laser, Gestures, Format
//
// Phone (< 640px) keeps core first in the bottom dock:
//   Pen, Eraser, Hand, Select, Text, Undo, Redo, More

export type ToolbarGroupId =
  | 'history'     // undo / redo
  | 'core'        // pen, eraser, hand, select, text
  | 'highlighter'
  | 'marker'
  | 'pencil'
  | 'handwriting' // real-time handwriting to editable text
  | 'tape'        // active recall masking tape
  | 'image'       // image + sticky note
  | 'shapes'      // rectangle, ellipse, arrow, line
  | 'ruler'
  | 'laser'
  | 'gestures'
  | 'format';     // text formatting menu

/** 'active-tool' only exists below 448px when history + core cannot both fit:
 *  shows the currently active tool so narrow Electron splits stay functional. */
export type CompactGroupId = 'active-tool';

export const TOOLBAR_GROUP_ORDER: readonly ToolbarGroupId[] = [
  'history',
  'core',
  'highlighter',
  'marker',
  'pencil',
  'handwriting',
  'tape',
  'image',
  'shapes',
  'ruler',
  'laser',
  'gestures',
  'format',
] as const;

/** Overflow menu group ordering for the Phone dock (core is already on the dock). */
export const MOBILE_DOCK_GROUP_ORDER: readonly ToolbarGroupId[] = [
  'core',
  'history',
  'highlighter',
  'marker',
  'pencil',
  'handwriting',
  'tape',
  'image',
  'shapes',
  'ruler',
  'laser',
  'gestures',
  'format',
] as const;

// Rendered widths in px, including the inter-group separator. Button size is
// 40px with 4px gaps, so single-tool groups are 40 + ~14 separator = 54.
// Rounded up so the fit check never underestimates a group.
export const TOOLBAR_GROUP_WIDTHS: Record<ToolbarGroupId | CompactGroupId, number> = {
  core: 232,       // 5 x 40px buttons + gaps + separator
  history: 98,     // 2 x 40px buttons + gap + separator
  highlighter: 54,
  marker: 54,
  pencil: 54,
  handwriting: 54,
  tape: 54,
  image: 98,       // image + sticky note buttons + separator
  shapes: 54,      // one Shapes-family button + separator
  ruler: 54,
  laser: 54,
  gestures: 54,
  format: 54,
  'active-tool': 54,
};

// Toolbar chrome, measured against the rendered bar: px-3 side padding,
// the hide button, and (when anything overflows) the More button plus its
// divider. Rounded up so the fit check never underestimates.
const CHROME_WIDTH = 70;
const OVERFLOW_BUTTON_WIDTH = 48;

export const TOOLBAR_COMPACT_BREAKPOINT = 560;
export const TOOLBAR_MEDIUM_BREAKPOINT = 720;
export const TOOLBAR_FULL_BREAKPOINT = 1160;
export const TOOLBAR_CORE_COLLAPSE_FLOOR = 448;

// Below 448px the Undo/Redo + core 5-tool row degrades to active-tool + More. With
// Electron's 680px window minimum and the 280px sidebar, the toolbar cell is
// never smaller than ~195px, which this tier still fits.
export const TOOLBAR_MINIMAL_CELL_WIDTH =
  CHROME_WIDTH + OVERFLOW_BUTTON_WIDTH + TOOLBAR_GROUP_WIDTHS['active-tool'];

export interface ToolbarLayout {
  /** Groups rendered directly on the toolbar bar, in display order. */
  visible: readonly (ToolbarGroupId | CompactGroupId)[];
  /** Groups reachable only through the overflow ("More Tools") menu. */
  overflow: readonly ToolbarGroupId[];
  /** Minimal degraded layout (< 448px) where core collapses to active-tool. */
  compact: boolean;
}

export type MobileQuickTool = 'pen' | 'eraser' | 'hand' | 'select' | 'text' | 'history';

const MOBILE_CORE_TOOLS: readonly MobileQuickTool[] = ['pen', 'eraser', 'hand', 'select', 'text'];
const MOBILE_CORE_WITH_HISTORY: readonly MobileQuickTool[] = ['pen', 'eraser', 'hand', 'select', 'text', 'history'];

/**
 * Eight 44px touch controls (Pen, Eraser, Hand, Select, Text, Undo, Redo, More)
 * fit the 352px+ mobile dock (375px iPhone SE has 367px dock inner width).
 * Below 352px, Undo/Redo move to More while all 5 core tools remain direct.
 */
export function resolveMobileQuickTools(width: number | null): readonly MobileQuickTool[] {
  return (width ?? 375) >= 352 ? MOBILE_CORE_WITH_HISTORY : MOBILE_CORE_TOOLS;
}

/** Keep a most-recent-first, case-insensitive color history for one tool. */
export function recordRecentColor(
  colors: readonly string[],
  selectedColor: string,
  limit = 5,
): string[] {
  const normalized = selectedColor.toLowerCase();
  return [selectedColor, ...colors.filter(color => color.toLowerCase() !== normalized)].slice(0, limit);
}

const INLINE_PRESET_TOOLS = new Set(['pen', 'marker', 'highlighter', 'pencil']);

/**
 * Color and thickness presets stay directly reachable across all 4 viewport
 * tiers whenever a configurable drawing tool is active (outside H->Text).
 */
export function shouldShowInlineWritingPresets(
  activeTool: string,
  handwritingToTextEnabled: boolean,
): boolean {
  return !handwritingToTextEnabled && INLINE_PRESET_TOOLS.has(activeTool);
}

/**
 * Resolve the fullscreen notebook tool-only layout.
 *
 * Keeps core [Pen, Eraser, Hand, Select, Text] visible whenever containerWidth >= 320
 * (or unknown), then fits history, highlighter, marker, pencil, and handwriting
 * in strict chronology. Trailing utility groups remain in More.
 */
export function resolveFullscreenToolbarLayout(
  containerWidth: number | null,
  activeToolGroupId?: ToolbarGroupId,
): ToolbarLayout {
  const full: ToolbarGroupId[] = ['history', 'core', 'highlighter', 'marker', 'pencil', 'handwriting'];
  const finish = (visible: (ToolbarGroupId | CompactGroupId)[], compact: boolean): ToolbarLayout => ({
    visible,
    overflow: TOOLBAR_GROUP_ORDER.filter(
      group => !visible.includes(group)
        && !(visible.includes('active-tool') && group === activeToolGroupId && group !== 'core'),
    ),
    compact,
  });

  if (containerWidth === null) return finish(full, false);

  const canFit = (groups: readonly ToolbarGroupId[]) =>
    CHROME_WIDTH + OVERFLOW_BUTTON_WIDTH
    + groups.reduce((sum, group) => sum + TOOLBAR_GROUP_WIDTHS[group], 0) <= containerWidth;

  for (let len = full.length; len >= 2; len--) {
    const candidate = full.slice(0, len);
    if (canFit(candidate)) return finish(candidate, false);
  }

  const withHistory = CHROME_WIDTH + OVERFLOW_BUTTON_WIDTH
    + TOOLBAR_GROUP_WIDTHS['active-tool'] + TOOLBAR_GROUP_WIDTHS.history;
  if (containerWidth >= withHistory) {
    return finish(['history', 'active-tool'], true);
  }

  return finish(['active-tool'], true);
}

/**
 * Resolve the deterministic toolbar layout for the width actually available to
 * the toolbar container.
 *
 * Fits `history` (`Undo`, `Redo`) and `core` (`Pen`, `Eraser`, `Hand`, `Select`,
 * `Text`) first, then `highlighter`, `marker`, `pencil`, and `handwriting` in
 * strict chronology. Never drops `history` or `core` into More while
 * `containerWidth >= 448`.
 */
export function resolveToolbarLayout(
  containerWidth: number | null,
  activeToolGroupId?: ToolbarGroupId,
): ToolbarLayout {
  const ceiling = TOOLBAR_GROUP_ORDER.indexOf('handwriting');
  if (containerWidth === null) {
    return {
      visible: TOOLBAR_GROUP_ORDER.slice(0, ceiling + 1),
      overflow: TOOLBAR_GROUP_ORDER.slice(ceiling + 1),
      compact: false,
    };
  }

  if (containerWidth < TOOLBAR_CORE_COLLAPSE_FLOOR) {
    const withHistory = CHROME_WIDTH + OVERFLOW_BUTTON_WIDTH
      + TOOLBAR_GROUP_WIDTHS['active-tool'] + TOOLBAR_GROUP_WIDTHS.history;
    if (containerWidth >= withHistory) {
      return {
        visible: ['history', 'active-tool'],
        overflow: TOOLBAR_GROUP_ORDER.filter(
          group => group !== 'history' && (group !== activeToolGroupId || group === 'core'),
        ),
        compact: true,
      };
    }
    return {
      visible: ['active-tool'],
      overflow: TOOLBAR_GROUP_ORDER.filter(
        group => group !== activeToolGroupId || group === 'core',
      ),
      compact: true,
    };
  }

  // Measured-fit ceiling: last group index that fits in the container.
  let used = CHROME_WIDTH + OVERFLOW_BUTTON_WIDTH;
  let fit = TOOLBAR_GROUP_ORDER.length - 1;
  for (let i = 0; i < TOOLBAR_GROUP_ORDER.length; i++) {
    const group = TOOLBAR_GROUP_ORDER[i];
    if (used + TOOLBAR_GROUP_WIDTHS[group] > containerWidth) {
      fit = i - 1;
      break;
    }
    used += TOOLBAR_GROUP_WIDTHS[group];
  }

  const lastVisible = Math.max(1, Math.min(ceiling, fit));
  const visible: (ToolbarGroupId | CompactGroupId)[] = [...TOOLBAR_GROUP_ORDER.slice(0, lastVisible + 1)];

  return {
    visible,
    overflow: TOOLBAR_GROUP_ORDER.filter(group => !visible.includes(group)),
    compact: false,
  };
}
