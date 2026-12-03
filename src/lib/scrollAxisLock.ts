export interface ScrollDelta {
  dx: number;
  dy: number;
}

/**
 * True when the scaled content width already fits inside the viewport width
 * (within subpixel rounding tolerance) so horizontal panning should stay locked.
 */
export function doesContentFitHorizontally(
  contentWidth: number,
  viewportWidth: number,
  tolerancePx = 1,
): boolean {
  if (!Number.isFinite(contentWidth) || !Number.isFinite(viewportWidth) || viewportWidth <= 0) {
    return true;
  }
  return contentWidth <= viewportWidth + tolerancePx;
}

/**
 * Eliminates horizontal scroll wobble during vertical reading on trackpads/touchscreens:
 * - When content fits horizontally, locks `dx` unconditionally to `0`.
 * - When zoomed wider than the viewport, suppresses small accidental horizontal jitter
 *   whenever vertical intent dominates (`|dy| > |dx| * 1.8 && |dx| < 12`), while
 *   keeping deliberate horizontal or diagonal pans responsive.
 */
export function lockScrollDelta(
  dx: number,
  dy: number,
  contentFitsHorizontally: boolean,
): ScrollDelta {
  const safeDx = Number.isFinite(dx) ? dx : 0;
  const safeDy = Number.isFinite(dy) ? dy : 0;

  if (contentFitsHorizontally) {
    return { dx: 0, dy: safeDy };
  }

  if (Math.abs(safeDy) > Math.abs(safeDx) * 1.8 && Math.abs(safeDx) < 12) {
    return { dx: 0, dy: safeDy };
  }

  return { dx: safeDx, dy: safeDy };
}
