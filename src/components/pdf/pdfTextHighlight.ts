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
export const MAX_PDF_RECENT_HIGHLIGHT_COLORS = 5;
export const PDF_RECENT_HIGHLIGHT_STORAGE_KEY = 'panvas.pdf.recentHighlightColors.v1';

export const DEFAULT_PDF_RECENT_HIGHLIGHT_COLORS: readonly string[] = PDF_HIGHLIGHT_SWATCHES.map(
  swatch => swatch.hex,
);

/** Normalize 3- or 6-digit hex color strings to canonical lowercase `#rrggbb`. */
export function normalizePdfHighlightHex(color: string | null | undefined): string | null {
  if (typeof color !== 'string') return null;
  const trimmed = color.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(trimmed)) return trimmed;
  const short = /^#([0-9a-f]{3})$/.exec(trimmed);
  if (short) {
    const [r, g, b] = short[1];
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  return null;
}

/**
 * Promote a highlight hex color to index 0 of the MRU list, deduplicate
 * case-insensitively, and cap at `max` (default 5).
 */
export function recordRecentPdfHighlightColor(
  recentColors: ReadonlyArray<string>,
  color: string,
  max = MAX_PDF_RECENT_HIGHLIGHT_COLORS,
): string[] {
  const limit = Math.max(1, Math.floor(max));
  const normalizedInput = normalizePdfHighlightHex(color);
  const existing: string[] = [];
  for (const item of recentColors) {
    const hex = normalizePdfHighlightHex(item);
    if (hex && hex !== normalizedInput && !existing.includes(hex)) {
      existing.push(hex);
    }
  }
  const combined = normalizedInput ? [normalizedInput, ...existing] : existing;
  return combined.slice(0, limit);
}

/** Accessible color label for preset swatches or custom hex colors. */
export function getPdfHighlightColorLabel(hex: string): string {
  const normalized = normalizePdfHighlightHex(hex);
  if (!normalized) return 'Custom color';
  const known = PDF_HIGHLIGHT_SWATCHES.find(s => s.hex.toLowerCase() === normalized);
  return known ? known.label : `Custom ${normalized.toUpperCase()}`;
}

export function loadRecentPdfHighlightColors(
  storage?: Pick<Storage, 'getItem'> | null,
): string[] {
  let raw: string | null = null;
  try {
    const store = storage ?? (typeof globalThis !== 'undefined' ? (globalThis as { localStorage?: Pick<Storage, 'getItem'> }).localStorage : undefined);
    raw = store?.getItem(PDF_RECENT_HIGHLIGHT_STORAGE_KEY) ?? null;
  } catch {
    raw = null;
  }
  const parsed: string[] = [];
  if (raw) {
    try {
      const json = JSON.parse(raw);
      if (Array.isArray(json)) {
        for (const item of json) {
          const hex = normalizePdfHighlightHex(typeof item === 'string' ? item : null);
          if (hex && !parsed.includes(hex)) parsed.push(hex);
        }
      }
    } catch {
      // Fall back to default palette when persisted value is corrupt.
    }
  }
  for (const fallback of DEFAULT_PDF_RECENT_HIGHLIGHT_COLORS) {
    if (parsed.length >= MAX_PDF_RECENT_HIGHLIGHT_COLORS) break;
    if (!parsed.includes(fallback)) parsed.push(fallback);
  }
  return parsed.slice(0, MAX_PDF_RECENT_HIGHLIGHT_COLORS);
}

export function saveRecentPdfHighlightColors(
  colors: ReadonlyArray<string>,
  storage?: Pick<Storage, 'setItem'> | null,
): string[] {
  const normalized = recordRecentPdfHighlightColor(colors, colors[0] ?? DEFAULT_PDF_HIGHLIGHT_COLOR);
  try {
    const store = storage ?? (typeof globalThis !== 'undefined' ? (globalThis as { localStorage?: Pick<Storage, 'setItem'> }).localStorage : undefined);
    store?.setItem(PDF_RECENT_HIGHLIGHT_STORAGE_KEY, JSON.stringify(normalized));
  } catch {
    // Persistence is best-effort in restricted storage contexts.
  }
  return normalized;
}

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
