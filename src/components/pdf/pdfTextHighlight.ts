// ============================================
// Panvas — PDF Text-Selection Highlight Geometry Helpers
// ============================================

import type { PdfPageRotation } from '../../types/notebook';
import { visualToSource, type PdfPageDimensions, type PdfSourceRect } from '../notebook/engine/pdfCoordinates.ts';

export interface HighlightColorSwatch {
  id: string;
  label: string;
  hex: string;
}

export const PDF_HIGHLIGHT_SWATCHES: readonly HighlightColorSwatch[] = [
  { id: 'yellow', label: 'Yellow', hex: '#facc15' },
  { id: 'green', label: 'Green', hex: '#4ade80' },
  { id: 'blue', label: 'Blue', hex: '#60a5fa' },
  { id: 'pink', label: 'Pink', hex: '#f472b6' },
  { id: 'purple', label: 'Purple', hex: '#c084fc' },
] as const;

export const DEFAULT_PDF_HIGHLIGHT_COLOR = '#facc15';

export interface SimpleRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

/**
 * Filter degenerate browser selection rects and merge horizontally adjacent
 * spans on the same visual text line into clean, continuous highlight bars.
 */
export function mergeSelectionClientRects(rects: ReadonlyArray<SimpleRect>): SimpleRect[] {
  const valid = rects
    .filter(r => Number.isFinite(r.width) && Number.isFinite(r.height) && r.width >= 2 && r.height >= 2)
    .map(r => ({
      left: r.left,
      top: r.top,
      right: r.right,
      bottom: r.bottom,
      width: r.width,
      height: r.height,
    }))
    .sort((a, b) => (Math.abs(a.top - b.top) <= 4 ? a.left - b.left : a.top - b.top));

  if (valid.length <= 1) return valid;

  const merged: SimpleRect[] = [];
  for (const rect of valid) {
    const prev = merged[merged.length - 1];
    if (!prev) {
      merged.push(rect);
      continue;
    }
    const overlapY = Math.min(prev.bottom, rect.bottom) - Math.max(prev.top, rect.top);
    const minH = Math.min(prev.height, rect.height);
    const sameLine = overlapY >= minH * 0.45 && Math.abs(prev.top - rect.top) <= Math.max(6, minH * 0.5);
    const horizontallyClose = rect.left <= prev.right + 8 && rect.right >= prev.left - 8;

    if (sameLine && horizontallyClose) {
      const left = Math.min(prev.left, rect.left);
      const top = Math.min(prev.top, rect.top);
      const right = Math.max(prev.right, rect.right);
      const bottom = Math.max(prev.bottom, rect.bottom);
      merged[merged.length - 1] = {
        left,
        top,
        right,
        bottom,
        width: right - left,
        height: bottom - top,
      };
    } else {
      merged.push(rect);
    }
  }
  return merged;
}

/**
 * Convert a visual-page rectangle (in unscaled page-card pixels, before zoom)
 * into persisted PDF source coordinates, preserving alignment across all four
 * rotations (0, 90, 180, 270) and Research Space margins.
 */
export function visualRectToPdfSourceRect(
  visualRect: PdfSourceRect,
  sheet: PdfPageDimensions,
  offset: { x: number; y: number },
  rotation: PdfPageRotation,
): PdfSourceRect {
  const visualCorners = [
    { x: visualRect.x, y: visualRect.y },
    { x: visualRect.x + visualRect.width, y: visualRect.y },
    { x: visualRect.x, y: visualRect.y + visualRect.height },
    { x: visualRect.x + visualRect.width, y: visualRect.y + visualRect.height },
  ];
  const sourceCorners = visualCorners.map(pt => {
    const s = visualToSource(pt, sheet, rotation);
    return { x: s.x - offset.x, y: s.y - offset.y };
  });
  const xs = sourceCorners.map(p => p.x);
  const ys = sourceCorners.map(p => p.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return {
    x,
    y,
    width: Math.max(2, Math.max(...xs) - x),
    height: Math.max(2, Math.max(...ys) - y),
  };
}

export interface PdfTextSelectionPayload {
  sourcePage: number;
  text: string;
  visualRects: PdfSourceRect[];
  anchorRect: { left: number; top: number; right: number; bottom: number };
}

/**
 * Inspect the current DOM selection and return clean, merged visual rectangles
 * relative to the owning `[data-pdf-source-page]` card at scale 1.
 */
export function extractPdfSelectionPayload(
  selection: Selection | null,
  scale: number,
): PdfTextSelectionPayload | null {
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const text = selection.toString().replace(/\s+/g, ' ').trim();
  if (!text) return null;

  const range = selection.getRangeAt(0);
  const ancestorEl =
    range.commonAncestorContainer instanceof Element
      ? range.commonAncestorContainer
      : range.commonAncestorContainer.parentElement;
  const pageCard = ancestorEl?.closest<HTMLElement>('[data-pdf-source-page]');
  if (!pageCard) return null;

  const sourcePage = Number.parseInt(pageCard.dataset.pdfSourcePage ?? '', 10);
  if (!Number.isFinite(sourcePage) || sourcePage < 1) return null;

  const cardRect = pageCard.getBoundingClientRect();
  if (cardRect.width <= 0 || cardRect.height <= 0) return null;

  const rawRects: SimpleRect[] = [];
  const domRects = range.getClientRects();
  for (let i = 0; i < domRects.length; i += 1) {
    const r = domRects[i];
    if (!r || r.width < 2 || r.height < 2) continue;
    // Clamp rects inside the owning page card to avoid stray cross-page spans.
    const left = Math.max(cardRect.left, r.left);
    const top = Math.max(cardRect.top, r.top);
    const right = Math.min(cardRect.right, r.right);
    const bottom = Math.min(cardRect.bottom, r.bottom);
    if (right - left >= 2 && bottom - top >= 2) {
      rawRects.push({ left, top, right, bottom, width: right - left, height: bottom - top });
    }
  }

  const merged = mergeSelectionClientRects(rawRects);
  if (merged.length === 0) return null;

  const safeScale = Number.isFinite(scale) && scale > 0.05 ? scale : 1;
  const visualRects: PdfSourceRect[] = merged.map(r => ({
    x: (r.left - cardRect.left) / safeScale,
    y: (r.top - cardRect.top) / safeScale,
    width: r.width / safeScale,
    height: r.height / safeScale,
  }));

  const last = merged[merged.length - 1];
  const first = merged[0];
  return {
    sourcePage,
    text,
    visualRects,
    anchorRect: {
      left: Math.min(first.left, last.left),
      top: Math.min(first.top, last.top),
      right: Math.max(first.right, last.right),
      bottom: Math.max(first.bottom, last.bottom),
    },
  };
}
