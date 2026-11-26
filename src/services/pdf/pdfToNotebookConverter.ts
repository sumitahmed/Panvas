import {
  createDefaultDrawingData,
  createDefaultPageLayer,
  DEFAULT_PAGE_LAYER_ID,
  type DrawingData,
  type ImageObject,
  type NotebookObject,
  type PageLayer,
  type Shape,
  type Stroke,
  type StrokePoint,
  type TextObject,
} from '../../components/notebook/engine/drawingTypes.ts';
import { pdfAnnotationStorageId } from '../../lib/pdfAnnotationStorage.ts';
import type { PageTemplateId } from '../../types/notebook.ts';
import { cloneDrawingDataWithFreshIds } from './pdfPageEditor.ts';

export type InkColorMode = 'keep' | 'auto-contrast' | 'recolor';
export type ConvertPaperStyle = 'blank' | 'ruled' | 'grid' | 'dotted';

export const PANVAS_A4_PORTRAIT = { width: 794, height: 1123 } as const;
export const PANVAS_A4_LANDSCAPE = { width: 1123, height: 794 } as const;

type Matrix6 = [number, number, number, number, number, number];
type Point2D = { x: number; y: number };

let convIdSeq = 0;
function nextConvId(prefix: string): string {
  convIdSeq += 1;
  return `${prefix}-${Date.now().toString(36)}-${convIdSeq}-${Math.random().toString(36).slice(2, 6)}`;
}

/**
 * Parse a user page range selection such as `"all"`, `""`, `"1-5, 8, 12-15"`.
 * Returns a deduplicated ascending list of valid 1-based page numbers.
 */
export function parsePageRangeSelection(input: string, maxPages: number): number[] {
  if (!Number.isInteger(maxPages) || maxPages < 1) {
    throw new Error('PDF has no pages to convert.');
  }
  const trimmed = (input ?? '').trim();
  if (!trimmed || trimmed.toLowerCase() === 'all') {
    return Array.from({ length: maxPages }, (_, i) => i + 1);
  }

  const selected = new Set<number>();
  const tokens = trimmed.split(',');
  for (const rawToken of tokens) {
    const token = rawToken.trim();
    if (!token) continue;
    const rangeMatch = token.match(/^(\d+)\s*[-–—]\s*(\d+)$/);
    if (rangeMatch) {
      const a = Number.parseInt(rangeMatch[1], 10);
      const b = Number.parseInt(rangeMatch[2], 10);
      if (a < 1 || b < 1 || a > maxPages || b > maxPages) {
        throw new Error(`Page range "${token}" is outside 1–${maxPages}.`);
      }
      const start = Math.min(a, b);
      const end = Math.max(a, b);
      for (let p = start; p <= end; p += 1) selected.add(p);
      continue;
    }
    if (/^\d+$/.test(token)) {
      const p = Number.parseInt(token, 10);
      if (p < 1 || p > maxPages) {
        throw new Error(`Page ${p} is outside 1–${maxPages}.`);
      }
      selected.add(p);
      continue;
    }
    throw new Error(`Invalid page range token "${token}". Use formats like 1-5, 8, 12-15.`);
  }

  if (selected.size === 0) {
    throw new Error('Please select at least one page to convert.');
  }
  return Array.from(selected).sort((a, b) => a - b);
}

// ---------------------------------------------------------------------------
// Color, Highlighter Detection & WCAG Auto-Contrast Helpers
// ---------------------------------------------------------------------------

function clampByte(n: number): number {
  return Math.max(0, Math.min(255, Math.round(n)));
}

function rgbToHex(r: number, g: number, b: number): string {
  const hr = clampByte(r).toString(16).padStart(2, '0');
  const hg = clampByte(g).toString(16).padStart(2, '0');
  const hb = clampByte(b).toString(16).padStart(2, '0');
  return `#${hr}${hg}${hb}`;
}

export function parseHexColor(color: string): [number, number, number] | null {
  const s = (color ?? '').trim();
  const hex6 = s.match(/^#([0-9a-f]{6})$/i);
  if (hex6) {
    const v = Number.parseInt(hex6[1], 16);
    return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
  }
  const hex3 = s.match(/^#([0-9a-f]{3})$/i);
  if (hex3) {
    const [r, g, b] = hex3[1].split('').map((c) => Number.parseInt(c + c, 16));
    return [r, g, b];
  }
  const rgb = s.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  if (rgb) {
    return [clampByte(Number(rgb[1])), clampByte(Number(rgb[2])), clampByte(Number(rgb[3]))];
  }
  return null;
}

function rgbToHsl(r: number, g: number, b: number): { h: number; s: number; l: number } {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) * 60;
  else if (max === gn) h = ((bn - rn) / d + 2) * 60;
  else h = ((rn - gn) / d + 4) * 60;
  return { h, s, l };
}

function srgbToLinear(c: number): number {
  const v = c / 255;
  return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

export function relativeLuminance(rgb: [number, number, number]): number {
  return 0.2126 * srgbToLinear(rgb[0]) + 0.7152 * srgbToLinear(rgb[1]) + 0.0722 * srgbToLinear(rgb[2]);
}

export function wcagContrastRatio(c1: [number, number, number], c2: [number, number, number]): number {
  const l1 = relativeLuminance(c1);
  const l2 = relativeLuminance(c2);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

/**
 * Determine whether a color + alpha + width/blend style represents a highlighter band
 * (translucent strokes/fills, Multiply-blended bright colors, or wide bright yellow/orange/
 * lime/cyan/pink highlight bands).
 */
export function isHighlighterStyle(
  hexColor: string,
  opacity: number,
  thickness: number,
  blendMode?: string,
  isBarLike = false,
): boolean {
  const rgb = parseHexColor(hexColor) ?? [0, 0, 0];
  const hsl = rgbToHsl(rgb[0], rgb[1], rgb[2]);
  const isBrightChromatic = hsl.s >= 0.40 && hsl.l >= 0.42 && hsl.l <= 0.94;
  const isVividYellowOrange =
    hsl.s >= 0.48 && hsl.l >= 0.42 && ((hsl.h >= 14 && hsl.h <= 195) || hsl.h >= 280);

  if (opacity < 0.78 && (thickness >= 5.5 || isBarLike || isBrightChromatic)) return true;
  if (opacity < 0.86 && isBrightChromatic && (thickness >= 6 || isBarLike)) return true;
  if (blendMode && /multiply|darken/i.test(blendMode) && isBrightChromatic && (thickness >= 5 || isBarLike)) return true;
  if (isVividYellowOrange && (thickness >= 8.5 || (isBarLike && thickness >= 6.5))) return true;
  return false;
}

/**
 * Resolve ink color under Smart Ink Recolor modes:
 * - Highlighters are STRICTLY EXEMPT from Auto-Contrast darkening and single-color Recolor.
 * - `keep`: preserve original color.
 * - `recolor`: replace pen ink with user-chosen swatch.
 * - `auto-contrast`: only adjust pen ink that genuinely fails readability against `paperColor`
 *   (e.g. near-white `#EAEAEA`–`#FFFFFF` from OneNote dark mode on white paper -> `#111827`;
 *   black/near-black on dark paper -> `#F8FAFC`). Readable colored pen inks stay untouched.
 */
export function resolveSmartInkColor(
  hexColor: string,
  mode: InkColorMode,
  paperColor: string,
  recolorHex = '#111827',
  isHighlighter = false,
): string {
  const src = parseHexColor(hexColor) ?? [24, 24, 27];
  const normalized = rgbToHex(src[0], src[1], src[2]);
  if (isHighlighter) return normalized;
  if (mode === 'keep') return normalized;
  if (mode === 'recolor') {
    const target = parseHexColor(recolorHex) ?? [17, 24, 39];
    return rgbToHex(target[0], target[1], target[2]);
  }

  const paper = parseHexColor(paperColor) ?? [255, 255, 255];
  const currentRatio = wcagContrastRatio(src, paper);
  // Keep readable colored pen ink (blue, red, green, purple, teal, dark orange) intact
  if (currentRatio >= 2.6) return normalized;

  const paperLum = relativeLuminance(paper);
  const maxC = Math.max(src[0], src[1], src[2]);
  const minC = Math.min(src[0], src[1], src[2]);
  const isNeutral = maxC - minC <= 26;

  if (paperLum >= 0.5) {
    if (isNeutral) return '#111827';
    let [r, g, b] = src;
    for (let step = 0; step < 12; step += 1) {
      r *= 0.78;
      g *= 0.78;
      b *= 0.78;
      if (wcagContrastRatio([r, g, b], paper) >= 4.5) break;
    }
    return rgbToHex(r, g, b);
  }

  if (isNeutral) return '#f8fafc';
  let [r, g, b] = src;
  for (let step = 0; step < 12; step += 1) {
    r = r + (255 - r) * 0.28;
    g = g + (255 - g) * 0.28;
    b = b + (255 - b) * 0.28;
    if (wcagContrastRatio([r, g, b], paper) >= 4.5) break;
  }
  return rgbToHex(r, g, b);
}

// ---------------------------------------------------------------------------
// Matrix, Bezier & Polyline Geometry Helpers
// ---------------------------------------------------------------------------

function multiplyMatrix(a: Matrix6, b: Matrix6): Matrix6 {
  return [
    a[0] * b[0] + a[2] * b[1],
    a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3],
    a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4],
    a[1] * b[4] + a[3] * b[5] + a[5],
  ];
}

function applyMatrix(m: Matrix6, x: number, y: number): Point2D {
  return {
    x: m[0] * x + m[2] * y + m[4],
    y: m[1] * x + m[3] * y + m[5],
  };
}

function matrixScale(m: Matrix6): number {
  const sx = Math.hypot(m[0], m[1]);
  const sy = Math.hypot(m[2], m[3]);
  return (sx + sy) * 0.5 || 1;
}

function dist(a: Point2D, b: Point2D): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

function flattenCubicBezier(
  p0: Point2D,
  p1: Point2D,
  p2: Point2D,
  p3: Point2D,
  out: Point2D[],
  depth = 0,
): void {
  const dx = p3.x - p0.x;
  const dy = p3.y - p0.y;
  const lenSq = dx * dx + dy * dy;
  let d1 = 0;
  let d2 = 0;
  if (lenSq > 1e-6) {
    const inv = 1 / Math.sqrt(lenSq);
    d1 = Math.abs((p1.x - p0.x) * dy - (p1.y - p0.y) * dx) * inv;
    d2 = Math.abs((p2.x - p0.x) * dy - (p2.y - p0.y) * dx) * inv;
  } else {
    d1 = dist(p0, p1);
    d2 = dist(p0, p2);
  }
  if (Math.max(d1, d2) <= 0.4 || depth >= 5) {
    out.push(p3);
    return;
  }
  const m01 = { x: (p0.x + p1.x) / 2, y: (p0.y + p1.y) / 2 };
  const m12 = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };
  const m23 = { x: (p2.x + p3.x) / 2, y: (p2.y + p3.y) / 2 };
  const m012 = { x: (m01.x + m12.x) / 2, y: (m01.y + m12.y) / 2 };
  const m123 = { x: (m12.x + m23.x) / 2, y: (m12.y + m23.y) / 2 };
  const mid = { x: (m012.x + m123.x) / 2, y: (m012.y + m123.y) / 2 };
  flattenCubicBezier(p0, m01, m012, mid, out, depth + 1);
  flattenCubicBezier(mid, m123, m23, p3, out, depth + 1);
}

function polygonArea(pts: readonly Point2D[]): number {
  let sum = 0;
  for (let i = 0; i < pts.length; i += 1) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) / 2;
}

interface BBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
}

function boundingBox(pts: readonly Point2D[]): BBox {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY, width: Math.max(0, maxX - minX), height: Math.max(0, maxY - minY) };
}

function boxesOverlap(a: BBox, b: BBox, pad = 1.5): boolean {
  return (
    a.minX - pad <= b.maxX
    && a.maxX + pad >= b.minX
    && a.minY - pad <= b.maxY
    && a.maxY + pad >= b.minY
  );
}

function isAxisAlignedRectPolygon(pts: readonly Point2D[], eps = 1.5): boolean {
  const clean = pts.filter((p, i) => i === 0 || dist(p, pts[i - 1]) > 0.5);
  if (clean.length > 1 && dist(clean[0], clean[clean.length - 1]) <= 0.5) clean.pop();
  if (clean.length !== 4) return false;
  const bb = boundingBox(clean);
  if (bb.width < 0.2 || bb.height < 0.2) return false;
  const onCorner = clean.every(
    (p) =>
      (Math.abs(p.x - bb.minX) <= eps || Math.abs(p.x - bb.maxX) <= eps)
      && (Math.abs(p.y - bb.minY) <= eps || Math.abs(p.y - bb.maxY) <= eps),
  );
  return onCorner && Math.abs(polygonArea(clean) - bb.width * bb.height) <= Math.max(4, bb.width * bb.height * 0.06);
}

/** Extract clean long-axis spine for an oriented rectangular bar (e.g. angled highlighter band). */
function extractOrientedBarSpine(
  pts: readonly Point2D[],
): { start: Point2D; end: Point2D; shortWidth: number; longLength: number } | null {
  const clean = pts.filter((p, i) => i === 0 || dist(p, pts[i - 1]) > 0.5);
  if (clean.length > 1 && dist(clean[0], clean[clean.length - 1]) <= 0.5) clean.pop();
  if (clean.length !== 4) return null;

  const e01 = dist(clean[0], clean[1]);
  const e12 = dist(clean[1], clean[2]);
  const e23 = dist(clean[2], clean[3]);
  const e30 = dist(clean[3], clean[0]);
  if (Math.min(e01, e12, e23, e30) < 0.2) return null;
  // Verify opposite edges match reasonably (parallelogram / rectangle)
  if (Math.abs(e01 - e23) > Math.max(2, Math.max(e01, e23) * 0.15)) return null;
  if (Math.abs(e12 - e30) > Math.max(2, Math.max(e12, e30) * 0.15)) return null;

  const avg01 = (e01 + e23) / 2;
  const avg12 = (e12 + e30) / 2;
  if (avg01 >= avg12) {
    return {
      start: { x: (clean[0].x + clean[3].x) / 2, y: (clean[0].y + clean[3].y) / 2 },
      end: { x: (clean[1].x + clean[2].x) / 2, y: (clean[1].y + clean[2].y) / 2 },
      shortWidth: avg12,
      longLength: avg01,
    };
  }
  return {
    start: { x: (clean[0].x + clean[1].x) / 2, y: (clean[0].y + clean[1].y) / 2 },
    end: { x: (clean[2].x + clean[3].x) / 2, y: (clean[2].y + clean[3].y) / 2 },
    shortWidth: avg01,
    longLength: avg12,
  };
}

// ---------------------------------------------------------------------------
// Stage 4: Pure 2D Scanline Rasterizer + Exact EDT + Zhang-Suen Skeletonizer
// ---------------------------------------------------------------------------

/**
 * Rasterize a contour group (outer rings + inner hole rings) into a binary mask
 * using exact scanline fill (`evenodd` or `nonzero`) without any DOM dependency.
 */
function rasterizeContourGroupToMask(
  polygons: readonly (readonly Point2D[])[],
  bb: BBox,
  scale: number,
  pad: number,
  fillRule: 'evenodd' | 'nonzero',
): { mask: Uint8Array; width: number; height: number; fgCount: number } {
  const width = Math.max(3, Math.ceil(bb.width * scale) + pad * 2 + 1);
  const height = Math.max(3, Math.ceil(bb.height * scale) + pad * 2 + 1);
  const mask = new Uint8Array(width * height);

  // Transform all polygon vertices into mask space once
  const mappedPolys: Point2D[][] = polygons.map((poly) =>
    poly.map((p) => ({
      x: (p.x - bb.minX) * scale + pad,
      y: (p.y - bb.minY) * scale + pad,
    })),
  );

  const crossings: Array<{ x: number; dir: number }> = [];
  let fgCount = 0;

  for (let y = 0; y < height; y += 1) {
    const sy = y + 0.5;
    crossings.length = 0;

    for (const poly of mappedPolys) {
      const n = poly.length;
      if (n < 3) continue;
      for (let i = 0; i < n; i += 1) {
        const a = poly[i];
        const b = poly[(i + 1) % n];
        if (a.y === b.y) continue;
        if (a.y <= sy && b.y > sy) {
          const ix = a.x + ((sy - a.y) * (b.x - a.x)) / (b.y - a.y);
          crossings.push({ x: ix, dir: 1 });
        } else if (b.y <= sy && a.y > sy) {
          const ix = a.x + ((sy - a.y) * (b.x - a.x)) / (b.y - a.y);
          crossings.push({ x: ix, dir: -1 });
        }
      }
    }

    if (crossings.length < 2) continue;
    crossings.sort((a, b) => a.x - b.x);
    const rowOff = y * width;

    const fillSpan = (x0: number, x1: number) => {
      if (x1 <= x0) return;
      let s = Math.max(0, Math.floor(x0 + 0.5));
      let e = Math.min(width - 1, Math.floor(x1 - 0.5));
      if (e < s && x1 - x0 >= 0.15) {
        const mid = Math.max(0, Math.min(width - 1, Math.floor((x0 + x1) * 0.5)));
        s = mid;
        e = mid;
      }
      for (let x = s; x <= e; x += 1) {
        if (mask[rowOff + x] === 0) {
          mask[rowOff + x] = 1;
          fgCount += 1;
        }
      }
    };

    if (fillRule === 'evenodd') {
      for (let i = 0; i + 1 < crossings.length; i += 2) {
        fillSpan(crossings[i].x, crossings[i + 1].x);
      }
    } else {
      let winding = 0;
      for (let i = 0; i + 1 < crossings.length; i += 1) {
        winding += crossings[i].dir;
        if (winding !== 0) {
          fillSpan(crossings[i].x, crossings[i + 1].x);
        }
      }
    }
  }

  return { mask, width, height, fgCount };
}

/**
 * Exact 1D squared Euclidean distance transform (Felzenszwalb & Huttenlocher, O(n)).
 */
function edt1D(f: Float32Array, d: Float32Array, v: Int32Array, z: Float32Array, n: number): void {
  let k = 0;
  v[0] = 0;
  z[0] = -1e20;
  z[1] = 1e20;

  for (let q = 1; q < n; q += 1) {
    let s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    while (s <= z[k]) {
      k -= 1;
      s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    }
    k += 1;
    v[k] = q;
    z[k] = s;
    z[k + 1] = 1e20;
  }

  k = 0;
  for (let q = 0; q < n; q += 1) {
    while (z[k + 1] < q) k += 1;
    const dx = q - v[k];
    d[q] = dx * dx + f[v[k]];
  }
}

/**
 * Fast exact 2-pass 2D Euclidean Distance Transform on a binary foreground mask.
 * Returns `Float32Array` containing exact Euclidean distance (in mask pixels) from each
 * foreground pixel to the nearest background pixel (0 for background pixels).
 */
function computeEuclideanDistanceTransform(mask: Uint8Array, width: number, height: number): Float32Array {
  const INF = 1e12;
  const grid = new Float32Array(width * height);
  for (let i = 0; i < mask.length; i += 1) {
    grid[i] = mask[i] ? INF : 0;
  }

  const maxDim = Math.max(width, height);
  const f = new Float32Array(maxDim);
  const d = new Float32Array(maxDim);
  const v = new Int32Array(maxDim);
  const z = new Float32Array(maxDim + 1);

  // Pass 1: columns
  for (let x = 0; x < width; x += 1) {
    for (let y = 0; y < height; y += 1) f[y] = grid[y * width + x];
    edt1D(f, d, v, z, height);
    for (let y = 0; y < height; y += 1) grid[y * width + x] = d[y];
  }

  // Pass 2: rows
  for (let y = 0; y < height; y += 1) {
    const rowOff = y * width;
    for (let x = 0; x < width; x += 1) f[x] = grid[rowOff + x];
    edt1D(f, d, v, z, width);
    for (let x = 0; x < width; x += 1) grid[rowOff + x] = Math.sqrt(d[x]);
  }

  return grid;
}

/**
 * Zhang-Suen iterative thinning producing an exact 1-pixel-wide 8-connected topological
 * skeleton that preserves every closed loop, hole, branch, and junction.
 */
function zhangSuenThin(sourceMask: Uint8Array, width: number, height: number): Uint8Array {
  const skel = sourceMask.slice();
  const toRemove: number[] = [];
  const maxIter = Math.max(16, Math.min(200, Math.max(width, height)));

  for (let iter = 0; iter < maxIter; iter += 1) {
    let changed = false;

    for (let sub = 0; sub < 2; sub += 1) {
      toRemove.length = 0;
      for (let y = 1; y < height - 1; y += 1) {
        const row = y * width;
        const up = row - width;
        const dn = row + width;
        for (let x = 1; x < width - 1; x += 1) {
          const idx = row + x;
          if (skel[idx] === 0) continue;

          const p2 = skel[up + x];
          const p3 = skel[up + x + 1];
          const p4 = skel[row + x + 1];
          const p5 = skel[dn + x + 1];
          const p6 = skel[dn + x];
          const p7 = skel[dn + x - 1];
          const p8 = skel[row + x - 1];
          const p9 = skel[up + x - 1];

          const b = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9;
          // Require b >= 3 (endpoint-preserving Zhang-Suen) so already-thinned 1px diagonal
          // tips (b === 2, a === 1) never suffer erosion cascades while wider junctions thin.
          if (b < 3 || b > 6) continue;

          const a =
            (p2 === 0 && p3 === 1 ? 1 : 0)
            + (p3 === 0 && p4 === 1 ? 1 : 0)
            + (p4 === 0 && p5 === 1 ? 1 : 0)
            + (p5 === 0 && p6 === 1 ? 1 : 0)
            + (p6 === 0 && p7 === 1 ? 1 : 0)
            + (p7 === 0 && p8 === 1 ? 1 : 0)
            + (p8 === 0 && p9 === 1 ? 1 : 0)
            + (p9 === 0 && p2 === 1 ? 1 : 0);
          if (a !== 1) continue;

          if (sub === 0) {
            if (p2 * p4 * p6 !== 0) continue;
            if (p4 * p6 * p8 !== 0) continue;
          } else {
            if (p2 * p4 * p8 !== 0) continue;
            if (p2 * p6 * p8 !== 0) continue;
          }
          toRemove.push(idx);
        }
      }

      if (toRemove.length > 0) {
        changed = true;
        for (let i = 0; i < toRemove.length; i += 1) skel[toRemove[i]] = 0;
      }
    }

    if (!changed) break;
  }

  return skel;
}

const NEIGHBOR_DX = [0, 1, 0, -1, 1, 1, -1, -1];
const NEIGHBOR_DY = [-1, 0, 1, 0, -1, 1, 1, -1];

/**
 * Prune tiny noise spurs (<= 3 skeleton pixels attached to degree >= 3 junctions)
 * and stitch smooth crossing chains at degree >= 3 junctions whose tangents align
 * within 42 degrees so cursive handwriting and crossings aren't fragmented into micro-strokes.
 */
function traceSkeletonPolylines(
  skel: Uint8Array,
  width: number,
  height: number,
): Array<{ pixels: Array<{ x: number; y: number }>; closed: boolean }> {
  const nodes: number[] = [];
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      if (skel[row + x]) nodes.push(row + x);
    }
  }
  if (nodes.length === 0) return [];

  // Build adjacency with redundant right-angle diagonal pruning so 90° staircases
  // remain clean degree-2 chains instead of spurious 3-pixel triangles.
  const adj = new Map<number, number[]>();
  for (const u of nodes) {
    const ux = u % width;
    const uy = (u - ux) / width;
    const neighbors: number[] = [];
    for (let d = 0; d < 8; d += 1) {
      const nx = ux + NEIGHBOR_DX[d];
      const ny = uy + NEIGHBOR_DY[d];
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
      const v = ny * width + nx;
      if (!skel[v]) continue;
      // Drop diagonal edge if either shared 4-neighbor is also a skeleton pixel
      if (d >= 4) {
        const h = uy * width + nx;
        const vert = ny * width + ux;
        if (skel[h] || skel[vert]) continue;
      }
      neighbors.push(v);
    }
    adj.set(u, neighbors);
  }

  // Track original junction degrees before spur pruning (used only to identify un-stitched micro-chords at junctions)
  const isJunctionNode = (node: number) => (adj.get(node)?.length ?? 0) >= 3;

  // Prune tiny dead-end noise spurs (<= 4 skeleton pixels attached to a degree >= 3 junction)
  const MAX_SPUR_EDGES = 4;
  const tipQueue: number[] = [];
  for (const [u, nbs] of adj) {
    if (nbs.length === 1) tipQueue.push(u);
  }
  while (tipQueue.length > 0) {
    const tip = tipQueue.pop()!;
    const tipNbs = adj.get(tip);
    if (!tipNbs || tipNbs.length !== 1) continue;

    const twig: number[] = [tip];
    let prev = tip;
    let curr = tipNbs[0];
    let hitJunction = false;
    for (let steps = 1; steps <= MAX_SPUR_EDGES; steps += 1) {
      const nbs = adj.get(curr);
      if (!nbs) break;
      if (nbs.length >= 3) {
        hitJunction = true;
        break;
      }
      if (nbs.length !== 2) break;
      twig.push(curr);
      const next = nbs[0] === prev ? nbs[1] : nbs[0];
      prev = curr;
      curr = next;
    }
    if (!hitJunction) continue;

    const junctionNbs = adj.get(curr);
    if (!junctionNbs || junctionNbs.length < 3) continue;
    const attachNode = twig[twig.length - 1];
    adj.set(
      curr,
      junctionNbs.filter((nb) => nb !== attachNode),
    );
    for (const dead of twig) {
      adj.delete(dead);
    }
  }

  interface TracedChain {
    nodes: number[];
    closed: boolean;
  }

  const visitedEdges = new Set<string>();
  const edgeKey = (a: number, b: number) => (a < b ? `${a}:${b}` : `${b}:${a}`);
  const chains: TracedChain[] = [];
  const toXY = (idx: number) => ({ x: idx % width, y: Math.floor(idx / width) });

  const traceFrom = (start: number, firstNext: number) => {
    const chain: number[] = [start, firstNext];
    visitedEdges.add(edgeKey(start, firstNext));
    let prev = start;
    let curr = firstNext;

    while (true) {
      const nbs = adj.get(curr) ?? [];
      if (nbs.length !== 2) break; // Reached endpoint or junction
      const next = nbs[0] === prev ? nbs[1] : nbs[0];
      const key = edgeKey(curr, next);
      if (visitedEdges.has(key)) break;
      visitedEdges.add(key);
      chain.push(next);
      prev = curr;
      curr = next;
      if (curr === start) break; // Completed pure cycle
    }

    const closed = chain.length >= 4 && chain[0] === chain[chain.length - 1];
    chains.push({ nodes: chain, closed });
  };

  // Pass 1: start from endpoints (deg === 1) and junctions (deg >= 3)
  for (const [u, nbs] of adj) {
    if (nbs.length === 0) {
      chains.push({ nodes: [u], closed: false });
      continue;
    }
    if (nbs.length === 2) continue;
    for (const v of nbs) {
      if (!visitedEdges.has(edgeKey(u, v))) {
        traceFrom(u, v);
      }
    }
  }

  // Pass 2: remaining unvisited edges belong to pure closed loops (e.g. 'O', hollow circle)
  for (const [u, nbs] of adj) {
    for (const v of nbs) {
      if (!visitedEdges.has(edgeKey(u, v))) {
        traceFrom(u, v);
      }
    }
  }

  // Pass 3: junction-continuity stitching across degree >= 3 junctions (<= 42° tangent difference).
  // Merge short (<= 5 pixel) central crossing bridges between nearby junctions into one
  // logical intersection cluster so 4-way crossings thinned into two degree-3 nodes still stitch cleanly.
  const MAX_JUNCTION_STITCH_ANGLE_RAD = (42 * Math.PI) / 180;
  const MIN_JUNCTION_STITCH_DOT = Math.cos(MAX_JUNCTION_STITCH_ANGLE_RAD);
  const MAX_BRIDGE_CLUSTER_NODES = 5;
  type ChainEnd = { chainIdx: number; end: 0 | 1 };
  const endKey = (chainIdx: number, end: 0 | 1) => `${chainIdx}:${end}`;
  const outwardTangent = (chainIdx: number, end: 0 | 1): { dx: number; dy: number } | null => {
    const chain = chains[chainIdx];
    if (!chain || chain.closed || chain.nodes.length < 2) return null;
    const step = Math.min(6, chain.nodes.length - 1);
    const a = toXY(end === 0 ? chain.nodes[0] : chain.nodes[chain.nodes.length - 1]);
    const b = toXY(end === 0 ? chain.nodes[step] : chain.nodes[chain.nodes.length - 1 - step]);
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    if (len <= 1e-6) return null;
    return { dx: dx / len, dy: dy / len };
  };

  const bridgeParent = new Map<number, number>();
  const findCluster = (node: number): number => {
    let root = node;
    while (bridgeParent.has(root) && bridgeParent.get(root) !== root) {
      root = bridgeParent.get(root)!;
    }
    let curr = node;
    while (curr !== root) {
      const next = bridgeParent.get(curr) ?? root;
      bridgeParent.set(curr, root);
      curr = next;
    }
    return root;
  };
  const unionClusters = (a: number, b: number) => {
    const ra = findCluster(a);
    const rb = findCluster(b);
    if (ra !== rb) bridgeParent.set(rb, ra);
  };

  const bridgeChainIndices = new Set<number>();
  for (let i = 0; i < chains.length; i += 1) {
    const ch = chains[i];
    if (ch.closed || ch.nodes.length < 2 || ch.nodes.length > MAX_BRIDGE_CLUSTER_NODES) continue;
    const startNode = ch.nodes[0];
    const endNode = ch.nodes[ch.nodes.length - 1];
    if ((adj.get(startNode)?.length ?? 0) >= 3 && (adj.get(endNode)?.length ?? 0) >= 3) {
      bridgeChainIndices.add(i);
      unionClusters(startNode, endNode);
    }
  }

  const junctionEnds = new Map<number, ChainEnd[]>();
  for (let i = 0; i < chains.length; i += 1) {
    if (bridgeChainIndices.has(i)) continue;
    const ch = chains[i];
    if (ch.closed || ch.nodes.length < 2) continue;
    const startNode = ch.nodes[0];
    const endNode = ch.nodes[ch.nodes.length - 1];
    if ((adj.get(startNode)?.length ?? 0) >= 3) {
      const cluster = findCluster(startNode);
      const list = junctionEnds.get(cluster) ?? [];
      list.push({ chainIdx: i, end: 0 });
      junctionEnds.set(cluster, list);
    }
    if ((adj.get(endNode)?.length ?? 0) >= 3) {
      const cluster = findCluster(endNode);
      const list = junctionEnds.get(cluster) ?? [];
      list.push({ chainIdx: i, end: 1 });
      junctionEnds.set(cluster, list);
    }
  }

  const endLinks = new Map<string, ChainEnd>();
  for (const [, ends] of junctionEnds) {
    if (ends.length < 2) continue;
    const candidates: Array<{ a: ChainEnd; b: ChainEnd; align: number }> = [];
    for (let i = 0; i < ends.length; i += 1) {
      const a = ends[i];
      const ta = outwardTangent(a.chainIdx, a.end);
      if (!ta) continue;
      for (let j = i + 1; j < ends.length; j += 1) {
        const b = ends[j];
        if (a.chainIdx === b.chainIdx) continue;
        const tb = outwardTangent(b.chainIdx, b.end);
        if (!tb) continue;
        // Continuation aligns incoming (-ta) with outgoing (tb)
        const align = -(ta.dx * tb.dx + ta.dy * tb.dy);
        if (align >= MIN_JUNCTION_STITCH_DOT) {
          candidates.push({ a, b, align });
        }
      }
    }
    candidates.sort((x, y) => y.align - x.align);
    const used = new Set<string>();
    for (const cand of candidates) {
      const ka = endKey(cand.a.chainIdx, cand.a.end);
      const kb = endKey(cand.b.chainIdx, cand.b.end);
      if (used.has(ka) || used.has(kb) || endLinks.has(ka) || endLinks.has(kb)) continue;
      used.add(ka);
      used.add(kb);
      endLinks.set(ka, cand.b);
      endLinks.set(kb, cand.a);
    }
  }

  const visitedChains = new Set<number>(bridgeChainIndices);
  const results: Array<{ pixels: Array<{ x: number; y: number }>; closed: boolean }> = [];

  const appendWalk = (startChainIdx: number, entryEnd: 0 | 1) => {
    const stitched: number[] = [];
    let currChainIdx = startChainIdx;
    let currEntryEnd = entryEnd;

    while (!visitedChains.has(currChainIdx)) {
      visitedChains.add(currChainIdx);
      const nodesList = chains[currChainIdx].nodes;
      const ordered = currEntryEnd === 0 ? nodesList : [...nodesList].reverse();
      if (stitched.length === 0) {
        stitched.push(...ordered);
      } else if (stitched[stitched.length - 1] === ordered[0]) {
        stitched.push(...ordered.slice(1));
      } else {
        stitched.push(...ordered);
      }
      const exitEnd: 0 | 1 = currEntryEnd === 0 ? 1 : 0;
      const next = endLinks.get(endKey(currChainIdx, exitEnd));
      if (!next) break;
      currChainIdx = next.chainIdx;
      currEntryEnd = next.end;
    }

    const closed =
      stitched.length >= 4 && stitched[0] === stitched[stitched.length - 1];
    // Drop un-stitched <=3px junction micro-twigs or crossing chords when real strokes exist
    if (
      !closed
      && stitched.length <= 3
      && chains.some(c => c.nodes.length >= 6)
      && (isJunctionNode(stitched[0]) || isJunctionNode(stitched[stitched.length - 1]))
    ) {
      return;
    }
    results.push({ pixels: stitched.map(toXY), closed });
  };

  // Emit standalone singletons & pure closed loops unchanged
  for (let i = 0; i < chains.length; i += 1) {
    const ch = chains[i];
    if (ch.closed || ch.nodes.length < 2) {
      visitedChains.add(i);
      results.push({ pixels: ch.nodes.map(toXY), closed: ch.closed });
    }
  }

  // First trace chains that start or end at an unlinked endpoint
  for (let i = 0; i < chains.length; i += 1) {
    if (visitedChains.has(i)) continue;
    if (!endLinks.has(endKey(i, 0))) {
      appendWalk(i, 0);
    } else if (!endLinks.has(endKey(i, 1))) {
      appendWalk(i, 1);
    }
  }

  // Any remaining chains belong to stitched closed loops across junctions
  for (let i = 0; i < chains.length; i += 1) {
    if (visitedChains.has(i)) continue;
    appendWalk(i, 0);
  }

  return results;
}

function pointToSegmentDist(p: Point2D, a: Point2D, b: Point2D): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-8) return dist(p, a);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

function rdpOpen(pts: readonly Point2D[], epsilon: number): Point2D[] {
  if (pts.length <= 2) return [...pts];
  let maxDist = -1;
  let maxIdx = 0;
  const first = pts[0];
  const last = pts[pts.length - 1];
  for (let i = 1; i < pts.length - 1; i += 1) {
    const d = pointToSegmentDist(pts[i], first, last);
    if (d > maxDist) {
      maxDist = d;
      maxIdx = i;
    }
  }
  if (maxDist > epsilon) {
    const left = rdpOpen(pts.slice(0, maxIdx + 1), epsilon);
    const right = rdpOpen(pts.slice(maxIdx), epsilon);
    return [...left.slice(0, -1), ...right];
  }
  return [first, last];
}

function simplifyPolylineRDP(pts: readonly Point2D[], epsilon: number, closed: boolean): Point2D[] {
  if (pts.length <= 3) return [...pts];
  if (!closed) return rdpOpen(pts, epsilon);

  // For a closed loop, split at the vertex farthest from pts[0] so RDP preserves the loop
  const ring = pts.slice(0, -1);
  let farIdx = Math.floor(ring.length / 2);
  let farDist = -1;
  for (let i = 1; i < ring.length; i += 1) {
    const d = dist(ring[0], ring[i]);
    if (d > farDist) {
      farDist = d;
      farIdx = i;
    }
  }
  const half1 = rdpOpen(ring.slice(0, farIdx + 1), epsilon);
  const half2 = rdpOpen([...ring.slice(farIdx), ring[0]], epsilon);
  return [...half1.slice(0, -1), ...half2];
}

function medianOf(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) * 0.5;
}

// ---------------------------------------------------------------------------
// PDF Color & Background Grid / Ruled Line Helpers
// ---------------------------------------------------------------------------

/**
 * Parse color arguments from pdfjs-dist operator lists.
 * Handles plain Arrays, TypedArrays (pdfjs-dist 4.x passes `Uint8ClampedArray` for RGB!),
 * single-element wrapped TypedArrays, and CSS hex strings.
 */
function parseColorArgs(rawArgs: any, kind: 'rgb' | 'gray' | 'cmyk' | 'generic'): string | null {
  if (rawArgs == null) return null;
  if (typeof rawArgs === 'string' && parseHexColor(rawArgs)) return rawArgs;

  let args: any = rawArgs;
  // Unwrap `[Uint8ClampedArray(3)]` or `["#rrggbb"]`
  if (Array.isArray(rawArgs) && rawArgs.length === 1) {
    const first = rawArgs[0];
    if (typeof first === 'string' && parseHexColor(first)) return first;
    if (ArrayBuffer.isView(first) || Array.isArray(first)) args = first;
  }

  const isByteTyped = args instanceof Uint8ClampedArray || args instanceof Uint8Array;
  const isList = Array.isArray(args) || ArrayBuffer.isView(args);
  if (!isList || typeof args.length !== 'number' || args.length === 0) return null;

  if (kind === 'gray' || (kind === 'generic' && args.length === 1)) {
    const v = Number(args[0]);
    if (!Number.isFinite(v)) return null;
    const byte = !isByteTyped && v <= 1 ? v * 255 : v;
    return rgbToHex(byte, byte, byte);
  }
  if (kind === 'rgb' || (kind === 'generic' && args.length === 3)) {
    if (args.length < 3) return null;
    const r = Number(args[0]);
    const g = Number(args[1]);
    const b = Number(args[2]);
    if (![r, g, b].every(Number.isFinite)) return null;
    // Uint8ClampedArray / Uint8Array are ALREADY 0..255 (never scale [1,1,1] up to white!)
    const scale = !isByteTyped && r <= 1 && g <= 1 && b <= 1 ? 255 : 1;
    return rgbToHex(r * scale, g * scale, b * scale);
  }
  if (kind === 'cmyk' || (kind === 'generic' && args.length === 4)) {
    if (args.length < 4) return null;
    let c = Number(args[0]);
    let m = Number(args[1]);
    let y = Number(args[2]);
    let k = Number(args[3]);
    if (![c, m, y, k].every(Number.isFinite)) return null;
    if (c > 1 || m > 1 || y > 1 || k > 1) {
      const denom = isByteTyped ? 255 : 100;
      c /= denom;
      m /= denom;
      y /= denom;
      k /= denom;
    }
    const r = 255 * (1 - c) * (1 - k);
    const g = 255 * (1 - m) * (1 - k);
    const b = 255 * (1 - y) * (1 - k);
    return rgbToHex(r, g, b);
  }
  return null;
}

interface AxisSegmentInfo {
  strokeIndex: number;
  axis: 'h' | 'v';
  coord: number; // y for horizontal, x for vertical
  spanStart: number;
  spanEnd: number;
}

/**
 * Detect repeating uniform OneNote / notebook background grid or ruled paper lines
 * (`>= 6` thin evenly spaced horizontal or vertical lines spanning >= 55% of the page).
 * When `skipBackgroundGrid` is true, strips them so Panvas's own paper template can be used;
 * otherwise softens them to subtle hairlines (`<= 0.75px`, light opacity) instead of thick black bars.
 */
function processBackgroundGridLines(
  strokes: Stroke[],
  pageWidth: number,
  pageHeight: number,
  skipBackgroundGrid: boolean,
): Stroke[] {
  const hLines: AxisSegmentInfo[] = [];
  const vLines: AxisSegmentInfo[] = [];

  for (let i = 0; i < strokes.length; i += 1) {
    const s = strokes[i];
    if (s.tool === 'highlighter' || s.points.length < 2 || s.points.length > 6 || s.thickness > 4.5) continue;
    const bb = boundingBox(s.points);
    if (bb.height <= 2.2 && bb.width >= 18) {
      hLines.push({ strokeIndex: i, axis: 'h', coord: (bb.minY + bb.maxY) * 0.5, spanStart: bb.minX, spanEnd: bb.maxX });
    } else if (bb.width <= 2.2 && bb.height >= 18) {
      vLines.push({ strokeIndex: i, axis: 'v', coord: (bb.minX + bb.maxX) * 0.5, spanStart: bb.minY, spanEnd: bb.maxY });
    }
  }

  const findUniformGridStrokeIndices = (segments: AxisSegmentInfo[], pageDim: number): Set<number> => {
    const flagged = new Set<number>();
    if (segments.length < 5) return flagged;

    // Group collinear segments (within 2.0px) into logical grid lines
    const sorted = [...segments].sort((a, b) => a.coord - b.coord);
    const groups: Array<{ coord: number; minSpan: number; maxSpan: number; indices: number[] }> = [];
    for (const seg of sorted) {
      const last = groups[groups.length - 1];
      if (last && Math.abs(last.coord - seg.coord) <= 2.0) {
        last.minSpan = Math.min(last.minSpan, seg.spanStart);
        last.maxSpan = Math.max(last.maxSpan, seg.spanEnd);
        last.indices.push(seg.strokeIndex);
      } else {
        groups.push({
          coord: seg.coord,
          minSpan: seg.spanStart,
          maxSpan: seg.spanEnd,
          indices: [seg.strokeIndex],
        });
      }
    }

    // Keep lines that span >= 50% of the page width/height
    const longLines = groups.filter((g) => g.maxSpan - g.minSpan >= pageDim * 0.5);
    if (longLines.length < 5) return flagged;

    const gaps: number[] = [];
    for (let i = 1; i < longLines.length; i += 1) {
      const gap = longLines[i].coord - longLines[i - 1].coord;
      if (gap >= 6 && gap <= 140) gaps.push(gap);
    }
    if (gaps.length < 4) return flagged;

    const medGap = medianOf(gaps);
    if (medGap < 8 || medGap > 130) return flagged;
    const tol = Math.max(2.5, medGap * 0.22);
    const uniformCount = gaps.filter((g) => Math.abs(g - medGap) <= tol).length;
    if (uniformCount / gaps.length < 0.55) return flagged;

    for (const line of longLines) {
      for (const idx of line.indices) flagged.add(idx);
    }
    return flagged;
  };

  const gridIndices = new Set<number>([
    ...findUniformGridStrokeIndices(hLines, pageWidth),
    ...findUniformGridStrokeIndices(vLines, pageHeight),
  ]);

  if (gridIndices.size === 0) return strokes;
  if (skipBackgroundGrid) {
    return strokes.filter((_, idx) => !gridIndices.has(idx));
  }
  return strokes.map((s, idx) =>
    gridIndices.has(idx)
      ? {
          ...s,
          thickness: Math.min(s.thickness, 0.75),
          opacity: Math.min(s.opacity, 0.42),
        }
      : s,
  );
}

// ---------------------------------------------------------------------------
// Operator List Vector Extractor
// ---------------------------------------------------------------------------

export interface ExtractedPdfImagePlacement {
  x: number;
  y: number;
  width: number;
  height: number;
  imageName?: string;
  inlineImageData?: any;
  coverage: number;
}

export interface VectorExtractInput {
  fnArray: ReadonlyArray<number>;
  argsArray: ReadonlyArray<any>;
  ops: Record<string, number>;
  viewportTransform: readonly [number, number, number, number, number, number];
  pageWidth: number;
  pageHeight: number;
  inkColorMode: InkColorMode;
  paperColor: string;
  recolorHex?: string;
  layerId?: string;
  extractStrokes?: boolean;
  extractShapes?: boolean;
  skipBackgroundGrid?: boolean;
}

export interface VectorExtractResult {
  strokes: Stroke[];
  shapes: Shape[];
  images: ExtractedPdfImagePlacement[];
  largestImageCoverage: number;
}

interface GraphicsState {
  ctm: Matrix6;
  strokeColor: string;
  fillColor: string;
  strokeTransparent: boolean;
  fillTransparent: boolean;
  lineWidth: number;
  strokeAlpha: number;
  fillAlpha: number;
  blendMode: string;
  smaskDepth: number;
}

interface Subpath {
  points: Point2D[];
  closed: boolean;
}

/**
 * Pure PDF operator-list vector extractor with 2D EDT + Zhang-Suen topological skeletonizer.
 * Converts stroked paths (`OPS.stroke` et al.) and OneNote/GoodNotes filled pressure-ink
 * polygons (`OPS.fill` / `OPS.eoFill`, including looped cursive letters & hollow shapes)
 * into faithful native Panvas `Stroke` objects, protects translucent/bright highlighters,
 * and filters or softens repeating background grid/ruled hairlines.
 */
export function extractVectorObjectsFromOperatorList(input: VectorExtractInput): VectorExtractResult {
  const {
    fnArray,
    argsArray,
    ops,
    viewportTransform,
    pageWidth,
    pageHeight,
    inkColorMode,
    paperColor,
    recolorHex,
    layerId = DEFAULT_PAGE_LAYER_ID,
    extractStrokes = true,
    extractShapes = true,
    skipBackgroundGrid = true,
  } = input;

  const pageArea = Math.max(1, pageWidth * pageHeight);
  const paperRgb = parseHexColor(paperColor) ?? [255, 255, 255];

  const stateStack: GraphicsState[] = [];
  let state: GraphicsState = {
    ctm: [...viewportTransform] as Matrix6,
    strokeColor: '#000000',
    fillColor: '#000000',
    strokeTransparent: false,
    fillTransparent: false,
    lineWidth: 1,
    strokeAlpha: 1,
    fillAlpha: 1,
    blendMode: 'Normal',
    smaskDepth: 0,
  };

  let subpaths: Subpath[] = [];
  let currentSubpath: Subpath | null = null;
  let currentPt: Point2D = { x: 0, y: 0 };

  const strokes: Stroke[] = [];
  const shapes: Shape[] = [];
  const images: ExtractedPdfImagePlacement[] = [];
  let largestImageCoverage = 0;

  const startSubpath = (x: number, y: number) => {
    const pt = applyMatrix(state.ctm, x, y);
    currentSubpath = { points: [pt], closed: false };
    subpaths.push(currentSubpath);
    currentPt = { x, y };
  };

  const addLineTo = (x: number, y: number) => {
    if (!currentSubpath) {
      startSubpath(x, y);
      return;
    }
    const pt = applyMatrix(state.ctm, x, y);
    const last = currentSubpath.points[currentSubpath.points.length - 1];
    if (!last || dist(last, pt) > 0.15) currentSubpath.points.push(pt);
    currentPt = { x, y };
  };

  const addCubicTo = (x1: number, y1: number, x2: number, y2: number, x3: number, y3: number) => {
    if (!currentSubpath) startSubpath(x1, y1);
    const p0 = applyMatrix(state.ctm, currentPt.x, currentPt.y);
    const p1 = applyMatrix(state.ctm, x1, y1);
    const p2 = applyMatrix(state.ctm, x2, y2);
    const p3 = applyMatrix(state.ctm, x3, y3);
    flattenCubicBezier(p0, p1, p2, p3, currentSubpath!.points, 0);
    currentPt = { x: x3, y: y3 };
  };

  const closeCurrentSubpath = () => {
    if (currentSubpath) {
      currentSubpath.closed = true;
      if (currentSubpath.points.length > 0) {
        const first = currentSubpath.points[0];
        const last = currentSubpath.points[currentSubpath.points.length - 1];
        if (dist(first, last) > 0.1) currentSubpath.points.push({ ...first });
      }
    }
  };

  const addRect = (x: number, y: number, w: number, h: number) => {
    startSubpath(x, y);
    addLineTo(x + w, y);
    addLineTo(x + w, y + h);
    addLineTo(x, y + h);
    closeCurrentSubpath();
  };

  const processPathOp = (op: number, coords: ArrayLike<number>, cursorRef: { idx: number }) => {
    if (op === ops.moveTo) {
      const x = coords[cursorRef.idx++];
      const y = coords[cursorRef.idx++];
      startSubpath(x, y);
    } else if (op === ops.lineTo) {
      const x = coords[cursorRef.idx++];
      const y = coords[cursorRef.idx++];
      addLineTo(x, y);
    } else if (op === ops.curveTo) {
      const x1 = coords[cursorRef.idx++];
      const y1 = coords[cursorRef.idx++];
      const x2 = coords[cursorRef.idx++];
      const y2 = coords[cursorRef.idx++];
      const x3 = coords[cursorRef.idx++];
      const y3 = coords[cursorRef.idx++];
      addCubicTo(x1, y1, x2, y2, x3, y3);
    } else if (op === ops.curveTo2) {
      const x2 = coords[cursorRef.idx++];
      const y2 = coords[cursorRef.idx++];
      const x3 = coords[cursorRef.idx++];
      const y3 = coords[cursorRef.idx++];
      addCubicTo(currentPt.x, currentPt.y, x2, y2, x3, y3);
    } else if (op === ops.curveTo3) {
      const x1 = coords[cursorRef.idx++];
      const y1 = coords[cursorRef.idx++];
      const x3 = coords[cursorRef.idx++];
      const y3 = coords[cursorRef.idx++];
      addCubicTo(x1, y1, x3, y3, x3, y3);
    } else if (op === ops.closePath) {
      closeCurrentSubpath();
    } else if (op === ops.rectangle) {
      const x = coords[cursorRef.idx++];
      const y = coords[cursorRef.idx++];
      const w = coords[cursorRef.idx++];
      const h = coords[cursorRef.idx++];
      addRect(x, y, w, h);
    }
  };

  const emitStroke = (
    pts: readonly Point2D[],
    rawColor: string,
    rawOpacity: number,
    rawThickness: number,
    isHighlighter: boolean,
    pressures?: readonly number[],
  ) => {
    if (!extractStrokes || pts.length < 2 || rawOpacity < 0.03) return;
    // Panvas's DrawingEngine.renderHighlighterStroke multiplies `stroke.thickness` by 6
    // (`ctx.lineWidth = Math.max(8, baseThickness * 6)`) and multiplies `globalAlpha` by 0.4.
    // Divide by 6 and calibrate opacity so converted highlighters match OneNote's exact band height & tint 1:1.
    const desiredHighlighterPx = Math.max(8, Math.min(34, rawThickness));
    const thickness = isHighlighter
      ? Math.max(1.35, Math.min(6, Math.round((desiredHighlighterPx / 6) * 100) / 100))
      : Math.max(0.6, Math.min(18, Math.round(rawThickness * 100) / 100));
    const desiredHighlighterAlpha = Math.max(0.28, Math.min(0.45, rawOpacity < 0.78 ? rawOpacity : 0.36));
    const opacity = isHighlighter
      ? Math.max(0.65, Math.min(1, Math.round((desiredHighlighterAlpha / 0.4) * 100) / 100))
      : Math.max(0.05, Math.min(1, Math.round(rawOpacity * 100) / 100));
    const color = resolveSmartInkColor(rawColor, inkColorMode, paperColor, recolorHex, isHighlighter);

    const strokePoints: StrokePoint[] = pts.map((p, idx) => ({
      x: Math.round(p.x * 100) / 100,
      y: Math.round(p.y * 100) / 100,
      pressure: pressures && pressures[idx] !== undefined ? pressures[idx] : 0.5,
      t: idx * 8,
    }));

    strokes.push({
      id: nextConvId('stroke'),
      type: 'stroke',
      tool: isHighlighter ? 'highlighter' : 'pen',
      points: strokePoints,
      color,
      thickness,
      opacity: Math.round(opacity * 100) / 100,
      centerline: 'polyline',
      layerId,
      createdAt: Date.now(),
    });
  };

  const flushStroke = (closeFirst: boolean) => {
    if (state.smaskDepth > 0 || state.strokeTransparent) return;
    const scale = matrixScale(state.ctm);
    const scaledWidth = state.lineWidth * scale;
    const isHi = isHighlighterStyle(state.strokeColor, state.strokeAlpha, scaledWidth, state.blendMode, false);

    for (const sp of subpaths) {
      if (sp.points.length < 2) continue;
      const pts = closeFirst && !sp.closed ? [...sp.points, { ...sp.points[0] }] : sp.points;
      const bb = boundingBox(pts);
      const areaRatio = (bb.width * bb.height) / pageArea;
      // Skip giant full-page border frames
      if (sp.closed && areaRatio > 0.82 && bb.width >= pageWidth * 0.9 && bb.height >= pageHeight * 0.9) {
        continue;
      }

      if (
        !isHi
        && extractShapes
        && (sp.closed || closeFirst)
        && isAxisAlignedRectPolygon(pts)
        && bb.width >= 20
        && bb.height >= 20
        && scaledWidth <= 8
      ) {
        const color = resolveSmartInkColor(state.strokeColor, inkColorMode, paperColor, recolorHex, false);
        shapes.push({
          id: nextConvId('shape'),
          type: 'shape',
          shapeType: 'rectangle',
          x: Math.round(bb.minX * 100) / 100,
          y: Math.round(bb.minY * 100) / 100,
          width: Math.round(bb.width * 100) / 100,
          height: Math.round(bb.height * 100) / 100,
          color,
          strokeWidth: Math.max(0.6, Math.round(scaledWidth * 100) / 100),
          fill: null,
          rotation: 0,
          opacity: Math.max(0.05, Math.min(1, state.strokeAlpha)),
          layerId,
          createdAt: Date.now(),
        });
        continue;
      }

      emitStroke(pts, state.strokeColor, state.strokeAlpha, scaledWidth, isHi);
    }
  };

  const flushFill = (fillRule: 'evenodd' | 'nonzero') => {
    if (state.smaskDepth > 0 || state.fillTransparent) return;
    const opacity = state.fillAlpha;
    if (opacity < 0.03 || subpaths.length === 0) return;
    const fillRgb = parseHexColor(state.fillColor);

    // Filter out full-page / large background rectangles and paper-colored masks first,
    // and peel off standalone hairline bars (e.g. OneNote filled grid lines batched in one OPS.fill)
    // BEFORE contour grouping so crossing grid bars never merge into one giant mask.
    const validSubs: Array<{ pts: Point2D[]; bb: BBox }> = [];
    for (const sp of subpaths) {
      if (sp.points.length < 3) continue;
      const bb = boundingBox(sp.points);
      const bboxArea = bb.width * bb.height;
      const areaRatio = bboxArea / pageArea;
      if (areaRatio > 0.55 || (bb.width >= pageWidth * 0.85 && bb.height >= pageHeight * 0.85)) {
        continue;
      }
      if (areaRatio > 0.12 && fillRgb && wcagContrastRatio(fillRgb, paperRgb) < 1.12) {
        continue;
      }
      const hairline = extractOrientedBarSpine(sp.points);
      if (
        hairline
        && hairline.shortWidth <= 4.5
        && hairline.longLength / Math.max(0.2, hairline.shortWidth) >= 8
      ) {
        const isHi = isHighlighterStyle(state.fillColor, opacity, hairline.shortWidth, state.blendMode, true);
        emitStroke(
          [hairline.start, hairline.end],
          state.fillColor,
          opacity,
          isHi ? hairline.shortWidth : Math.min(4.5, Math.max(0.6, hairline.shortWidth)),
          isHi,
        );
        continue;
      }
      validSubs.push({ pts: sp.points, bb });
    }
    if (validSubs.length === 0) return;

    // Group outer contours with any overlapping/contained inner-hole contours
    // while keeping disconnected handwritten glyphs in separate tight groups.
    const groups: Array<{ polys: Point2D[][]; bb: BBox }> = [];
    const visited = new Uint8Array(validSubs.length);
    for (let i = 0; i < validSubs.length; i += 1) {
      if (visited[i]) continue;
      visited[i] = 1;
      const queue = [i];
      const polys: Point2D[][] = [validSubs[i].pts];
      let gbb: BBox = { ...validSubs[i].bb };

      let head = 0;
      while (head < queue.length) {
        head += 1;
        for (let j = 0; j < validSubs.length; j += 1) {
          if (visited[j]) continue;
          if (boxesOverlap(gbb, validSubs[j].bb, 1.5)) {
            visited[j] = 1;
            queue.push(j);
            polys.push(validSubs[j].pts);
            const minX = Math.min(gbb.minX, validSubs[j].bb.minX);
            const minY = Math.min(gbb.minY, validSubs[j].bb.minY);
            const maxX = Math.max(gbb.maxX, validSubs[j].bb.maxX);
            const maxY = Math.max(gbb.maxY, validSubs[j].bb.maxY);
            gbb = { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
          }
        }
      }
      groups.push({ polys, bb: gbb });
    }

    for (const group of groups) {
      const { polys, bb } = group;
      const maxDim = Math.max(bb.width, bb.height);
      const minDim = Math.min(bb.width, bb.height);
      if (maxDim < 0.4) continue;

      // 1. Tiny ink dots (periods, i-dots, commas): emit crisp tiny 2-point stroke, NEVER a blob
      if (polys.length === 1 && maxDim <= 7) {
        const cx = (bb.minX + bb.maxX) * 0.5;
        const cy = (bb.minY + bb.maxY) * 0.5;
        const dotWidth = Math.max(1.0, Math.min(3.5, maxDim * 0.85));
        const isHi = isHighlighterStyle(state.fillColor, opacity, dotWidth, state.blendMode, false);
        emitStroke(
          [{ x: cx - 0.25, y: cy }, { x: cx + 0.25, y: cy }],
          state.fillColor,
          opacity,
          dotWidth,
          isHi,
        );
        continue;
      }

      // 2. Single 4-corner bar/band/hairline (e.g. horizontal/angled highlighter bar or grid line)
      if (polys.length === 1) {
        const spine = extractOrientedBarSpine(polys[0]);
        if (spine && spine.shortWidth <= 36 && spine.longLength / Math.max(0.2, spine.shortWidth) >= 2.4) {
          const isHi = isHighlighterStyle(state.fillColor, opacity, spine.shortWidth, state.blendMode, true);
          if (isHi || spine.shortWidth <= 6.5) {
            emitStroke(
              [spine.start, spine.end],
              state.fillColor,
              opacity,
              isHi ? spine.shortWidth : Math.min(6.5, Math.max(0.6, spine.shortWidth)),
              isHi,
            );
            continue;
          }
        }
      }

      // 3. True 2D Distance-Transform + Zhang-Suen Topological Skeletonizer
      // Rasterize ONLY this contour group at up to 2.5x (area-capped safely <= 360k pixels).
      const pad = 2;
      const areaCapScale = Math.sqrt(360_000 / Math.max(1, (bb.width + 4) * (bb.height + 4)));
      const scale = Math.max(0.5, Math.min(2.5, 900 / Math.max(1, maxDim), areaCapScale));
      const { mask, width, height, fgCount } = rasterizeContourGroupToMask(polys, bb, scale, pad, fillRule);
      if (fgCount === 0) continue;

      const edt = computeEuclideanDistanceTransform(mask, width, height);
      let maxR = 0;
      for (let idx = 0; idx < mask.length; idx += 1) {
        if (mask[idx] && edt[idx] > maxR) maxR = edt[idx];
      }
      const maxDiameterPage = (2 * Math.max(0.45, maxR - 0.25)) / scale;
      const solidity = fgCount / Math.max(1, bb.width * scale * bb.height * scale);
      const isHi = isHighlighterStyle(state.fillColor, opacity, maxDiameterPage, state.blendMode, maxDim / Math.max(1, minDim) >= 2.2);

      // Guard: Genuine large solid filled non-ink shape (solid block/banner/solid circle)
      // NEVER turn a large solid shape into a giant 40-100px ink stroke!
      if (!isHi && maxDiameterPage > 24 && solidity > 0.52) {
        if (extractShapes && polys.length === 1 && bb.width >= 12 && bb.height >= 12) {
          const color = resolveSmartInkColor(state.fillColor, inkColorMode, paperColor, recolorHex, false);
          if (isAxisAlignedRectPolygon(polys[0])) {
            shapes.push({
              id: nextConvId('shape'),
              type: 'shape',
              shapeType: 'rectangle',
              x: Math.round(bb.minX * 100) / 100,
              y: Math.round(bb.minY * 100) / 100,
              width: Math.round(bb.width * 100) / 100,
              height: Math.round(bb.height * 100) / 100,
              color,
              strokeWidth: 0,
              fill: color,
              rotation: 0,
              opacity: Math.max(0.05, Math.min(1, opacity)),
              layerId,
              createdAt: Date.now(),
            });
          } else {
            const area = polygonArea(polys[0]);
            const ellipseArea = Math.PI * (bb.width / 2) * (bb.height / 2);
            if (polys[0].length >= 10 && Math.abs(area / Math.max(1, ellipseArea) - 1) <= 0.16) {
              shapes.push({
                id: nextConvId('shape'),
                type: 'shape',
                shapeType: 'ellipse',
                x: Math.round(bb.minX * 100) / 100,
                y: Math.round(bb.minY * 100) / 100,
                width: Math.round(bb.width * 100) / 100,
                height: Math.round(bb.height * 100) / 100,
                color,
                strokeWidth: 0,
                fill: color,
                rotation: 0,
                opacity: Math.max(0.05, Math.min(1, opacity)),
                layerId,
                createdAt: Date.now(),
              });
            }
          }
        }
        continue;
      }

      if (!extractStrokes) continue;

      // Run Zhang-Suen iterative thinning -> 1-pixel topological skeleton preserving loops & holes
      const skel = zhangSuenThin(mask, width, height);
      const tracedAll = traceSkeletonPolylines(skel, width, height);
      // For wide translucent highlighter bands, prune tiny corner spurs shorter than the band half-width;
      // also drop isolated 1-pixel thinning specks when the same fill already produced real strokes.
      const maxTracedLen = Math.max(0, ...tracedAll.map((p) => p.pixels.length));
      const traced = tracedAll.filter((p) => {
        if (maxTracedLen >= 4 && p.pixels.length <= 1) return false;
        if (isHi && tracedAll.length > 1 && maxTracedLen > maxR * 1.4) {
          return p.pixels.length >= Math.max(3, maxR * 0.85);
        }
        return true;
      });

      for (const poly of traced) {
        if (poly.pixels.length === 0) continue;

        if (poly.pixels.length === 1) {
          const px = poly.pixels[0];
          const r = edt[px.y * width + px.x] / scale;
          const x = bb.minX + (px.x - pad) / scale;
          const y = bb.minY + (px.y - pad) / scale;
          const w = isHi ? Math.max(6, Math.min(34, 2 * r)) : Math.max(1.0, Math.min(3.5, 2 * r));
          emitStroke([{ x: x - 0.25, y }, { x: x + 0.25, y }], state.fillColor, opacity, w, isHi);
          continue;
        }

        const simplifiedMask = simplifyPolylineRDP(poly.pixels, 0.75, poly.closed);
        if (simplifiedMask.length < 2) continue;

        // Sample EDT half-width along every skeleton point to compute robust median diameter
        // Subtract 0.25px for discrete pixel-center-to-edge offset so odd & even widths are unbiased.
        const radii: number[] = simplifiedMask.map((p) => {
          const ix = Math.max(0, Math.min(width - 1, Math.round(p.x)));
          const iy = Math.max(0, Math.min(height - 1, Math.round(p.y)));
          return Math.max(0.45 / scale, Math.max(0.45, edt[iy * width + ix] - 0.25) / scale);
        });
        const medianR = Math.max(0.4, medianOf(radii));
        const rawDiameter = 2 * medianR;
        const cleanThickness = isHi
          ? Math.max(6, Math.min(34, rawDiameter))
          : Math.max(1.0, Math.min(6.5, rawDiameter));

        // Gentle bounded pressure derived from local r / medianR so junctions never bulge into blobs
        const pressures = isHi
          ? simplifiedMask.map(() => 0.5)
          : radii.map((r) => {
              const ratio = Math.max(0.45, Math.min(1.35, r / medianR));
              // Map [0.45..1.35] smoothly around Panvas's neutral 0.5 pressure -> [0.32..0.68]
              return Math.round((0.5 * (0.64 + 0.36 * ratio)) * 100) / 100;
            });

        const pagePoints: Point2D[] = simplifiedMask.map((p) => ({
          x: bb.minX + (p.x - pad) / scale,
          y: bb.minY + (p.y - pad) / scale,
        }));

        emitStroke(pagePoints, state.fillColor, opacity, cleanThickness, isHi, pressures);
      }
    }
  };

  const clearPath = () => {
    subpaths = [];
    currentSubpath = null;
  };

  const recordImageFromCtm = (imageName?: string, inlineImageData?: any) => {
    const p00 = applyMatrix(state.ctm, 0, 0);
    const p10 = applyMatrix(state.ctm, 1, 0);
    const p01 = applyMatrix(state.ctm, 0, 1);
    const p11 = applyMatrix(state.ctm, 1, 1);
    const bb = boundingBox([p00, p10, p01, p11]);
    if (bb.width < 4 || bb.height < 4) return;
    const coverage = Math.min(1, (bb.width * bb.height) / pageArea);
    if (coverage > largestImageCoverage) largestImageCoverage = coverage;
    images.push({
      x: Math.round(bb.minX * 100) / 100,
      y: Math.round(bb.minY * 100) / 100,
      width: Math.round(bb.width * 100) / 100,
      height: Math.round(bb.height * 100) / 100,
      coverage,
      ...(imageName ? { imageName } : {}),
      ...(inlineImageData ? { inlineImageData } : {}),
    });
  };

  for (let i = 0; i < fnArray.length; i += 1) {
    const fn = fnArray[i];
    const args = argsArray[i];

    if (fn === ops.save) {
      stateStack.push({ ...state, ctm: [...state.ctm] as Matrix6 });
    } else if (fn === ops.restore) {
      const prev = stateStack.pop();
      if (prev) state = prev;
    } else if (fn === ops.paintFormXObjectBegin) {
      stateStack.push({ ...state, ctm: [...state.ctm] as Matrix6 });
      const mat = Array.isArray(args) ? args[0] : null;
      if (mat && typeof mat.length === 'number' && mat.length >= 6) {
        state.ctm = multiplyMatrix(state.ctm, [
          Number(mat[0]),
          Number(mat[1]),
          Number(mat[2]),
          Number(mat[3]),
          Number(mat[4]),
          Number(mat[5]),
        ]);
      }
    } else if (fn === ops.paintFormXObjectEnd) {
      const prev = stateStack.pop();
      if (prev) state = prev;
    } else if (fn === ops.beginGroup) {
      stateStack.push({ ...state, ctm: [...state.ctm] as Matrix6 });
      const group = Array.isArray(args) ? args[0] : args;
      if (group && typeof group === 'object') {
        if (group.smask) state.smaskDepth += 1;
        const mat = group.matrix;
        if (mat && typeof mat.length === 'number' && mat.length >= 6) {
          state.ctm = multiplyMatrix(state.ctm, [
            Number(mat[0]),
            Number(mat[1]),
            Number(mat[2]),
            Number(mat[3]),
            Number(mat[4]),
            Number(mat[5]),
          ]);
        }
      }
    } else if (fn === ops.endGroup) {
      const prev = stateStack.pop();
      if (prev) state = prev;
    } else if (fn === ops.transform && args && typeof args.length === 'number' && args.length >= 6) {
      state.ctm = multiplyMatrix(state.ctm, [
        Number(args[0]),
        Number(args[1]),
        Number(args[2]),
        Number(args[3]),
        Number(args[4]),
        Number(args[5]),
      ]);
    } else if (fn === ops.setLineWidth && args && typeof args.length === 'number') {
      const lw = Number(args[0]);
      if (Number.isFinite(lw) && lw > 0) state.lineWidth = lw;
    } else if (fn === ops.setStrokeTransparent) {
      state.strokeTransparent = true;
    } else if (fn === ops.setFillTransparent) {
      state.fillTransparent = true;
    } else if (fn === ops.setStrokeRGBColor) {
      const c = parseColorArgs(args, 'rgb');
      if (c) {
        state.strokeColor = c;
        state.strokeTransparent = false;
      }
    } else if (fn === ops.setFillRGBColor) {
      const c = parseColorArgs(args, 'rgb');
      if (c) {
        state.fillColor = c;
        state.fillTransparent = false;
      }
    } else if (fn === ops.setStrokeGray) {
      const c = parseColorArgs(args, 'gray');
      if (c) {
        state.strokeColor = c;
        state.strokeTransparent = false;
      }
    } else if (fn === ops.setFillGray) {
      const c = parseColorArgs(args, 'gray');
      if (c) {
        state.fillColor = c;
        state.fillTransparent = false;
      }
    } else if (fn === ops.setStrokeCMYKColor) {
      const c = parseColorArgs(args, 'cmyk');
      if (c) {
        state.strokeColor = c;
        state.strokeTransparent = false;
      }
    } else if (fn === ops.setFillCMYKColor) {
      const c = parseColorArgs(args, 'cmyk');
      if (c) {
        state.fillColor = c;
        state.fillTransparent = false;
      }
    } else if (fn === ops.setStrokeColor || fn === ops.setStrokeColorN) {
      const c = parseColorArgs(args, 'generic');
      if (c) {
        state.strokeColor = c;
        state.strokeTransparent = false;
      }
    } else if (fn === ops.setFillColor || fn === ops.setFillColorN) {
      const c = parseColorArgs(args, 'generic');
      if (c) {
        state.fillColor = c;
        state.fillTransparent = false;
      }
    } else if (fn === ops.setGState && Array.isArray(args) && Array.isArray(args[0])) {
      for (const entry of args[0]) {
        if (!Array.isArray(entry) || entry.length < 2) continue;
        const [key, val] = entry;
        if (key === 'CA' && typeof val === 'number' && Number.isFinite(val)) state.strokeAlpha = val;
        if (key === 'ca' && typeof val === 'number' && Number.isFinite(val)) state.fillAlpha = val;
        if (key === 'LW' && typeof val === 'number' && Number.isFinite(val) && val > 0) state.lineWidth = val;
        if (key === 'BM') {
          if (typeof val === 'string') state.blendMode = val;
          else if (Array.isArray(val) && typeof val[0] === 'string') state.blendMode = val[0];
        }
      }
    } else if (fn === ops.constructPath && Array.isArray(args) && args.length >= 2) {
      const first = args[0];
      const second = args[1];
      if (Array.isArray(first) && second && typeof second.length === 'number') {
        const cursor = { idx: 0 };
        for (let k = 0; k < first.length; k += 1) {
          processPathOp(first[k], second, cursor);
        }
      } else if (typeof first === 'number' && Array.isArray(second) && second[0] && typeof second[0].length === 'number') {
        const data = second[0] as ArrayLike<number>;
        let idx = 0;
        while (idx < data.length) {
          const opCode = data[idx++];
          const cursor = { idx };
          processPathOp(opCode, data, cursor);
          idx = cursor.idx;
        }
        if (first === ops.stroke) {
          flushStroke(false);
          clearPath();
        } else if (first === ops.closeStroke) {
          flushStroke(true);
          clearPath();
        } else if (first === ops.fill) {
          flushFill('nonzero');
          clearPath();
        } else if (first === ops.eoFill) {
          flushFill('evenodd');
          clearPath();
        } else if (first === ops.fillStroke) {
          flushFill('nonzero');
          flushStroke(false);
          clearPath();
        } else if (first === ops.eoFillStroke) {
          flushFill('evenodd');
          flushStroke(false);
          clearPath();
        } else if (first === ops.closeFillStroke) {
          flushFill('nonzero');
          flushStroke(true);
          clearPath();
        } else if (first === ops.closeEOFillStroke) {
          flushFill('evenodd');
          flushStroke(true);
          clearPath();
        } else if (first === ops.endPath) {
          clearPath();
        }
      }
    } else if (
      fn === ops.moveTo
      || fn === ops.lineTo
      || fn === ops.curveTo
      || fn === ops.curveTo2
      || fn === ops.curveTo3
      || fn === ops.closePath
      || fn === ops.rectangle
    ) {
      processPathOp(
        fn,
        Array.isArray(args) || ArrayBuffer.isView(args) ? (args as unknown as ArrayLike<number>) : [],
        { idx: 0 },
      );
    } else if (fn === ops.stroke) {
      flushStroke(false);
      clearPath();
    } else if (fn === ops.closeStroke) {
      flushStroke(true);
      clearPath();
    } else if (fn === ops.fill) {
      flushFill('nonzero');
      clearPath();
    } else if (fn === ops.eoFill) {
      flushFill('evenodd');
      clearPath();
    } else if (fn === ops.fillStroke) {
      flushFill('nonzero');
      flushStroke(false);
      clearPath();
    } else if (fn === ops.eoFillStroke) {
      flushFill('evenodd');
      flushStroke(false);
      clearPath();
    } else if (fn === ops.closeFillStroke) {
      flushFill('nonzero');
      flushStroke(true);
      clearPath();
    } else if (fn === ops.closeEOFillStroke) {
      flushFill('evenodd');
      flushStroke(true);
      clearPath();
    } else if (fn === ops.endPath) {
      clearPath();
    } else if (
      (fn === ops.paintImageXObject || fn === ops.paintJpegXObject || fn === ops.paintImageXObjectRepeat)
      && Array.isArray(args)
      && typeof args[0] === 'string'
    ) {
      recordImageFromCtm(args[0]);
    } else if (fn === ops.paintInlineImageXObject && Array.isArray(args) && args[0]) {
      recordImageFromCtm(undefined, args[0]);
    }
  }

  const finalStrokes = processBackgroundGridLines(strokes, pageWidth, pageHeight, skipBackgroundGrid);
  return { strokes: finalStrokes, shapes, images, largestImageCoverage };
}

/**
 * Determine if a PDF page is scanned / flattened (large page-covering raster image with
 * minimal extractable vector ink and text).
 */
export function detectScannedPdfPage(stats: {
  strokeCount: number;
  shapeCount: number;
  textCharCount: number;
  largestImageCoverage: number;
}): boolean {
  if (stats.largestImageCoverage >= 0.72 && stats.strokeCount < 10 && stats.textCharCount < 90) {
    return true;
  }
  if (stats.largestImageCoverage >= 0.55 && stats.strokeCount < 5 && stats.shapeCount < 4 && stats.textCharCount < 35) {
    return true;
  }
  return false;
}

export interface PdfTextItemLike {
  str?: string;
  transform?: readonly number[];
  width?: number;
  height?: number;
  hasEOL?: boolean;
}

/**
 * Group pdfjs-dist `getTextContent().items` into clean editable TipTap JSON `TextObject` blocks.
 */
export function groupPdfTextItemsToObjects(
  items: ReadonlyArray<PdfTextItemLike>,
  viewportTransform: readonly [number, number, number, number, number, number],
  pageWidth: number,
  layerId = DEFAULT_PAGE_LAYER_ID,
): { textObjects: TextObject[]; totalChars: number } {
  interface PositionedRun {
    text: string;
    x: number;
    y: number;
    width: number;
    fontSize: number;
  }

  const runs: PositionedRun[] = [];
  let totalChars = 0;
  const vpScale = matrixScale([...viewportTransform] as Matrix6);

  for (const item of items) {
    const raw = typeof item?.str === 'string' ? item.str : '';
    const text = raw.replace(/\s+/g, ' ').trim();
    if (!text) continue;
    const tr = Array.isArray(item.transform) && item.transform.length >= 6 ? item.transform : [12, 0, 0, 12, 0, 0];
    const fontSize = Math.max(6, Math.min(72, Math.hypot(tr[0], tr[1]) * vpScale || (item.height ?? 12) * vpScale));
    if (fontSize < 4) continue;
    const pos = applyMatrix([...viewportTransform] as Matrix6, tr[4], tr[5]);
    const width = Math.max(fontSize * 0.5, (item.width ?? text.length * 6) * vpScale);
    runs.push({
      text,
      x: pos.x,
      y: pos.y - fontSize * 0.85,
      width,
      fontSize,
    });
    totalChars += text.length;
  }

  if (runs.length === 0) return { textObjects: [], totalChars: 0 };

  runs.sort((a, b) => (Math.abs(a.y - b.y) > 4 ? a.y - b.y : a.x - b.x));

  interface TextLine {
    x: number;
    y: number;
    maxX: number;
    fontSize: number;
    parts: PositionedRun[];
  }
  const lines: TextLine[] = [];
  for (const run of runs) {
    const targetLine = lines.find(
      (line) => Math.abs(line.y - run.y) <= Math.max(5, Math.min(line.fontSize, run.fontSize) * 0.55),
    );
    if (targetLine) {
      targetLine.parts.push(run);
      targetLine.x = Math.min(targetLine.x, run.x);
      targetLine.maxX = Math.max(targetLine.maxX, run.x + run.width);
      targetLine.fontSize = Math.max(targetLine.fontSize, run.fontSize);
    } else {
      lines.push({ x: run.x, y: run.y, maxX: run.x + run.width, fontSize: run.fontSize, parts: [run] });
    }
  }

  lines.sort((a, b) => a.y - b.y);

  interface TextBlock {
    x: number;
    y: number;
    maxX: number;
    bottomY: number;
    fontSize: number;
    lineTexts: string[];
  }
  const blocks: TextBlock[] = [];
  for (const line of lines) {
    line.parts.sort((a, b) => a.x - b.x);
    let lineText = '';
    let prevEnd = -Infinity;
    for (const part of line.parts) {
      if (lineText) {
        const gap = part.x - prevEnd;
        lineText += gap > part.fontSize * 0.2 ? ' ' : '';
      }
      lineText += part.text;
      prevEnd = Math.max(prevEnd, part.x + part.width);
    }
    const cleanLine = lineText.trim();
    if (!cleanLine) continue;

    const prevBlock = blocks[blocks.length - 1];
    const verticalGap = prevBlock ? line.y - prevBlock.bottomY : Infinity;
    const alignedLeft = prevBlock ? Math.abs(line.x - prevBlock.x) <= Math.max(48, line.fontSize * 3) : false;
    if (prevBlock && verticalGap >= -4 && verticalGap <= Math.max(14, prevBlock.fontSize * 1.15) && alignedLeft) {
      prevBlock.lineTexts.push(cleanLine);
      prevBlock.x = Math.min(prevBlock.x, line.x);
      prevBlock.maxX = Math.max(prevBlock.maxX, line.maxX);
      prevBlock.bottomY = line.y + line.fontSize * 1.35;
    } else {
      blocks.push({
        x: line.x,
        y: line.y,
        maxX: line.maxX,
        bottomY: line.y + line.fontSize * 1.35,
        fontSize: line.fontSize,
        lineTexts: [cleanLine],
      });
    }
  }

  const textObjects: TextObject[] = blocks.map((block) => {
    const clampedX = Math.max(12, Math.min(pageWidth - 100, Math.round(block.x * 100) / 100));
    const width = Math.max(120, Math.min(pageWidth - clampedX - 12, Math.round((block.maxX - block.x + 28) * 100) / 100));
    return {
      id: nextConvId('txt'),
      type: 'text',
      x: clampedX,
      y: Math.max(8, Math.round(block.y * 100) / 100),
      width,
      layerId,
      createdAt: Date.now(),
      content: {
        type: 'doc',
        content: block.lineTexts.map((text) => ({
          type: 'paragraph',
          content: [{ type: 'text', text }],
        })),
      },
      metadata: { richTextSchemaVersion: 3, importedFromPdf: true },
    };
  });

  return { textObjects, totalChars };
}

// ---------------------------------------------------------------------------
// Full Async PDF -> Editable Panvas Notebook Converter
// ---------------------------------------------------------------------------

export interface ConvertPdfProgress {
  currentIndex: number;
  totalPages: number;
  pageNumber: number;
  phase: 'loading' | 'converting' | 'saving';
}

export interface ConvertPdfToNotebookOptions {
  userId: string | null;
  workspaceId: string;
  pdfDataId: string;
  pdfTitle: string;
  sourcePageId?: string;
  sourceNotebookId?: string;
  sourceWorkspaceId?: string;
  destination: 'new-notebook' | 'existing-notebook';
  newNotebookName?: string;
  targetNotebookId?: string;
  targetSectionName?: string;
  pageRangeInput: string;
  inkColorMode: InkColorMode;
  recolorHex?: string;
  includeHandwritingStrokes: boolean;
  includeText: boolean;
  includeImages: boolean;
  includeExistingAnnotations: boolean;
  cleanScannedBackground: boolean;
  skipBackgroundGrid?: boolean;
  paperStyle: ConvertPaperStyle;
  paperColor?: string;
  signal?: AbortSignal;
  onProgress?: (progress: ConvertPdfProgress) => void;
}

export interface ConvertPdfToNotebookResult {
  notebookId: string;
  sectionId: string;
  firstPageId: string;
  notebookName: string;
  convertedPages: number;
  strokeCount: number;
  shapeCount: number;
  textCount: number;
  imageCount: number;
  scannedPages: number;
  annotationObjectsMerged: number;
}

function yieldToMainThread(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function mapPaperStyleToTemplate(style: ConvertPaperStyle): PageTemplateId {
  switch (style) {
    case 'ruled': return 'Ruled';
    case 'grid': return 'Small grid';
    case 'dotted': return 'Dotted';
    default: return 'Blank';
  }
}

async function encodeCanvasToBlob(canvas: HTMLCanvasElement): Promise<{ blob: Blob; mimeType: string }> {
  const tryEncode = (mime: string, quality?: number) =>
    new Promise<Blob | null>((resolve) => {
      if (typeof canvas.toBlob === 'function') {
        canvas.toBlob((blob) => resolve(blob), mime, quality);
      } else {
        resolve(null);
      }
    });

  const webp = await tryEncode('image/webp', 0.9);
  if (webp && webp.size > 0) return { blob: webp, mimeType: 'image/webp' };
  const png = await tryEncode('image/png');
  if (png && png.size > 0) return { blob: png, mimeType: 'image/png' };
  throw new Error('Could not encode image from canvas.');
}

function applyScanCleanupFilter(ctx: CanvasRenderingContext2D, width: number, height: number): void {
  try {
    const imgData = ctx.getImageData(0, 0, width, height);
    const d = imgData.data;
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i];
      const g = d[i + 1];
      const b = d[i + 2];
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      if (lum > 226) {
        d[i] = 255;
        d[i + 1] = 255;
        d[i + 2] = 255;
      } else if (lum < 190) {
        d[i] = clampByte((r - 128) * 1.15 + 128);
        d[i + 1] = clampByte((g - 128) * 1.15 + 128);
        d[i + 2] = clampByte((b - 128) * 1.15 + 128);
      }
    }
    ctx.putImageData(imgData, 0, 0);
  } catch {
    // Tainted canvas fallback: leave render unmodified
  }
}

function drawPdfImageObjToCanvas(canvas: HTMLCanvasElement, imgObj: any): boolean {
  if (!imgObj) return false;
  const ctx = canvas.getContext('2d');
  if (!ctx) return false;

  if (typeof ImageBitmap !== 'undefined' && imgObj.bitmap instanceof ImageBitmap) {
    canvas.width = imgObj.bitmap.width;
    canvas.height = imgObj.bitmap.height;
    ctx.drawImage(imgObj.bitmap, 0, 0);
    return canvas.width > 0 && canvas.height > 0;
  }

  const w = Number(imgObj.width);
  const h = Number(imgObj.height);
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0 || !imgObj.data) return false;
  canvas.width = w;
  canvas.height = h;
  const rgba = new Uint8ClampedArray(w * h * 4);
  const src = imgObj.data as Uint8Array | Uint8ClampedArray;
  if (src.length === w * h * 4) {
    rgba.set(src);
  } else if (src.length === w * h * 3) {
    for (let s = 0, d = 0; s < src.length; s += 3, d += 4) {
      rgba[d] = src[s];
      rgba[d + 1] = src[s + 1];
      rgba[d + 2] = src[s + 2];
      rgba[d + 3] = 255;
    }
  } else if (src.length === w * h) {
    for (let s = 0, d = 0; s < src.length; s += 1, d += 4) {
      const v = src[s];
      rgba[d] = v;
      rgba[d + 1] = v;
      rgba[d + 2] = v;
      rgba[d + 3] = 255;
    }
  } else {
    return false;
  }
  ctx.putImageData(new ImageData(rgba, w, h), 0, 0);
  return true;
}

function scaleAnnotationObject(
  obj: NotebookObject,
  scale: number,
  offsetX: number,
  offsetY: number,
  layerId: string,
): NotebookObject {
  if (obj.type === 'stroke') {
    return {
      ...obj,
      layerId,
      thickness: Math.max(1, obj.thickness * scale),
      points: obj.points.map((pt) => ({
        ...pt,
        x: pt.x * scale + offsetX,
        y: pt.y * scale + offsetY,
      })),
    };
  }
  if (obj.type === 'shape') {
    return {
      ...obj,
      layerId,
      x: obj.x * scale + offsetX,
      y: obj.y * scale + offsetY,
      width: obj.width * scale,
      height: obj.height * scale,
      strokeWidth: Math.max(0.5, obj.strokeWidth * scale),
    };
  }
  if (obj.type === 'image') {
    return {
      ...obj,
      layerId,
      x: obj.x * scale + offsetX,
      y: obj.y * scale + offsetY,
      width: obj.width * scale,
      height: obj.height * scale,
    };
  }
  return {
    ...obj,
    layerId,
    x: obj.x * scale + offsetX,
    y: obj.y * scale + offsetY,
    width: Math.max(80, obj.width * scale),
    ...(obj.height !== undefined ? { height: obj.height * scale } : {}),
  };
}

export async function convertPdfToEditableNotebook(
  options: ConvertPdfToNotebookOptions,
): Promise<ConvertPdfToNotebookResult> {
  const {
    userId,
    workspaceId,
    pdfDataId,
    pdfTitle,
    sourcePageId,
    sourceNotebookId,
    sourceWorkspaceId,
    destination,
    newNotebookName,
    targetNotebookId,
    targetSectionName,
    pageRangeInput,
    inkColorMode,
    recolorHex,
    includeHandwritingStrokes,
    includeText,
    includeImages,
    includeExistingAnnotations,
    cleanScannedBackground,
    skipBackgroundGrid = true,
    paperStyle,
    paperColor = '#ffffff',
    signal,
    onProgress,
  } = options;

  const checkAbort = () => {
    if (signal?.aborted) {
      throw new DOMException('Conversion cancelled.', 'AbortError');
    }
  };

  checkAbort();
  const [
    { canvasRepository },
    { notebookRepository },
    { useWorkspaceStore },
    pdfjsLib,
    workerMod,
  ] = await Promise.all([
    import('@/repositories/CanvasRepository'),
    import('@/repositories/NotebookRepository'),
    import('@/stores/workspaceStore'),
    import('pdfjs-dist'),
    import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
  ]);

  if (!pdfjsLib.GlobalWorkerOptions.workerSrc && workerMod?.default) {
    pdfjsLib.GlobalWorkerOptions.workerSrc = workerMod.default;
  }

  onProgress?.({ currentIndex: 0, totalPages: 1, pageNumber: 1, phase: 'loading' });
  const stored = await canvasRepository.getPdf(userId, pdfDataId);
  if (!stored?.data?.byteLength) {
    throw new Error('Could not load PDF data for conversion.');
  }

  const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(stored.data.slice(0)) });
  let pdfDoc: import('pdfjs-dist').PDFDocumentProxy | null = null;
  let scratchCanvas: HTMLCanvasElement | null = null;

  const getScratchCanvas = () => {
    if (!scratchCanvas && typeof document !== 'undefined') {
      scratchCanvas = document.createElement('canvas');
    }
    return scratchCanvas;
  };
  const zeroScratchCanvas = () => {
    if (scratchCanvas) {
      scratchCanvas.width = 0;
      scratchCanvas.height = 0;
    }
  };

  try {
    pdfDoc = await loadingTask.promise;
    checkAbort();

    const selectedPages = parsePageRangeSelection(pageRangeInput, pdfDoc.numPages);
    const cleanBaseTitle = pdfTitle.replace(/\.pdf$/i, '').trim() || 'Converted PDF';

    let destNotebookId: string;
    let destNotebookName: string;
    let destSectionId: string;

    if (destination === 'existing-notebook' && targetNotebookId) {
      destNotebookId = targetNotebookId;
      const existingNb = useWorkspaceStore.getState().notebooks.find((n) => n.id === targetNotebookId);
      destNotebookName = existingNb?.name ?? cleanBaseTitle;
      const sec = await notebookRepository.createSection(
        userId,
        workspaceId,
        destNotebookId,
        targetSectionName?.trim() || cleanBaseTitle,
      );
      destSectionId = sec.id;
    } else {
      destNotebookName = newNotebookName?.trim() || `${cleanBaseTitle} (Editable)`;
      const nb = await notebookRepository.create(userId, workspaceId, null, destNotebookName);
      destNotebookId = nb.id;
      const sec = await notebookRepository.createSection(
        userId,
        workspaceId,
        destNotebookId,
        targetSectionName?.trim() || 'Converted Pages',
      );
      destSectionId = sec.id;
    }

    let firstPageId = '';
    let totalStrokes = 0;
    let totalShapes = 0;
    let totalText = 0;
    let totalImages = 0;
    let scannedPages = 0;
    let annotationObjectsMerged = 0;

    const templateId = mapPaperStyleToTemplate(paperStyle);

    for (let idx = 0; idx < selectedPages.length; idx += 1) {
      checkAbort();
      const pageNum = selectedPages[idx];
      onProgress?.({
        currentIndex: idx + 1,
        totalPages: selectedPages.length,
        pageNumber: pageNum,
        phase: 'converting',
      });

      const pdfPage = await pdfDoc.getPage(pageNum);
      try {
        const vp1 = pdfPage.getViewport({ scale: 1 });
        const isLandscape = vp1.width > vp1.height;
        const targetSheet = isLandscape ? PANVAS_A4_LANDSCAPE : PANVAS_A4_PORTRAIT;
        const margin = 12;
        const fitScale = Math.min(
          (targetSheet.width - margin * 2) / Math.max(1, vp1.width),
          (targetSheet.height - margin * 2) / Math.max(1, vp1.height),
        );
        const offsetX = (targetSheet.width - vp1.width * fitScale) / 2;
        const offsetY = (targetSheet.height - vp1.height * fitScale) / 2;

        const fitMatrix: Matrix6 = [fitScale, 0, 0, fitScale, offsetX, offsetY];
        const targetTransform = multiplyMatrix(fitMatrix, vp1.transform as Matrix6);

        const opList = await pdfPage.getOperatorList();
        const extracted = extractVectorObjectsFromOperatorList({
          fnArray: opList.fnArray,
          argsArray: opList.argsArray,
          ops: pdfjsLib.OPS as unknown as Record<string, number>,
          viewportTransform: targetTransform,
          pageWidth: targetSheet.width,
          pageHeight: targetSheet.height,
          inkColorMode,
          paperColor,
          recolorHex,
          layerId: DEFAULT_PAGE_LAYER_ID,
          extractStrokes: includeHandwritingStrokes,
          extractShapes: includeHandwritingStrokes,
          skipBackgroundGrid,
        });

        let textObjects: TextObject[] = [];
        let totalChars = 0;
        if (includeText) {
          const textContent = await pdfPage.getTextContent();
          const grouped = groupPdfTextItemsToObjects(
            textContent.items as PdfTextItemLike[],
            targetTransform,
            targetSheet.width,
            DEFAULT_PAGE_LAYER_ID,
          );
          textObjects = grouped.textObjects;
          totalChars = grouped.totalChars;
        }

        const isScanned = detectScannedPdfPage({
          strokeCount: extracted.strokes.length,
          shapeCount: extracted.shapes.length,
          textCharCount: totalChars,
          largestImageCoverage: extracted.largestImageCoverage,
        });

        const pageObjects: NotebookObject[] = [];
        const layers: PageLayer[] = [createDefaultPageLayer()];

        if (isScanned) {
          scannedPages += 1;
          const canvas = getScratchCanvas();
          if (canvas) {
            const renderScale = Math.min(2, 1600 / Math.max(1, vp1.width, vp1.height));
            const renderVp = pdfPage.getViewport({ scale: renderScale });
            canvas.width = Math.max(1, Math.round(renderVp.width));
            canvas.height = Math.max(1, Math.round(renderVp.height));
            const ctx = canvas.getContext('2d');
            if (ctx) {
              ctx.fillStyle = '#ffffff';
              ctx.fillRect(0, 0, canvas.width, canvas.height);
              await pdfPage.render({ canvasContext: ctx, viewport: renderVp }).promise;
              if (cleanScannedBackground) {
                applyScanCleanupFilter(ctx, canvas.width, canvas.height);
              }
              const { blob, mimeType } = await encodeCanvasToBlob(canvas);
              zeroScratchCanvas();
              const buf = await blob.arrayBuffer();
              const storedImg = await canvasRepository.storeImage(
                userId,
                destNotebookId,
                `${cleanBaseTitle}-p${pageNum}-scan.${mimeType === 'image/webp' ? 'webp' : 'png'}`,
                mimeType,
                buf,
              );
              const bgLayerId = 'layer-pdf-background';
              layers.unshift({
                id: bgLayerId,
                name: 'PDF Scan',
                visible: true,
                locked: false,
                order: 0,
              });
              layers[1].order = 1;
              const bgImage: ImageObject = {
                id: nextConvId('img'),
                type: 'image',
                x: Math.round(offsetX * 100) / 100,
                y: Math.round(offsetY * 100) / 100,
                width: Math.round(vp1.width * fitScale * 100) / 100,
                height: Math.round(vp1.height * fitScale * 100) / 100,
                fileId: storedImg.id,
                rotation: 0,
                layerId: bgLayerId,
                createdAt: Date.now(),
              };
              pageObjects.push(bgImage);
              totalImages += 1;
            }
          }
          // Order highlighters beneath pen strokes so ink always reads crisply over highlights
          const hiStrokes = extracted.strokes.filter((s) => s.tool === 'highlighter');
          const inkStrokes = extracted.strokes.filter((s) => s.tool !== 'highlighter');
          pageObjects.push(...extracted.shapes, ...hiStrokes, ...inkStrokes, ...textObjects);
          totalStrokes += extracted.strokes.length;
          totalShapes += extracted.shapes.length;
          totalText += textObjects.length;
        } else {
          if (includeImages && extracted.images.length > 0) {
            const canvas = getScratchCanvas();
            if (canvas) {
              for (let imgIdx = 0; imgIdx < extracted.images.length; imgIdx += 1) {
                const placement = extracted.images[imgIdx];
                if (placement.coverage > 0.88 && (extracted.strokes.length > 0 || textObjects.length > 0)) {
                  continue;
                }
                let rawObj: any = placement.inlineImageData ?? null;
                if (!rawObj && placement.imageName) {
                  try {
                    rawObj = await new Promise<any>((resolve) => {
                      const timer = setTimeout(() => resolve(null), 500);
                      const pool = placement.imageName!.startsWith('g_') ? pdfPage.commonObjs : pdfPage.objs;
                      try {
                        pool.get(placement.imageName!, (resolved: any) => {
                          clearTimeout(timer);
                          resolve(resolved);
                        });
                      } catch {
                        clearTimeout(timer);
                        resolve(null);
                      }
                    });
                  } catch {
                    rawObj = null;
                  }
                }
                if (rawObj && drawPdfImageObjToCanvas(canvas, rawObj)) {
                  try {
                    const { blob, mimeType } = await encodeCanvasToBlob(canvas);
                    zeroScratchCanvas();
                    const buf = await blob.arrayBuffer();
                    const storedImg = await canvasRepository.storeImage(
                      userId,
                      destNotebookId,
                      `${cleanBaseTitle}-p${pageNum}-img${imgIdx + 1}.${mimeType === 'image/webp' ? 'webp' : 'png'}`,
                      mimeType,
                      buf,
                    );
                    pageObjects.push({
                      id: nextConvId('img'),
                      type: 'image',
                      x: placement.x,
                      y: placement.y,
                      width: placement.width,
                      height: placement.height,
                      fileId: storedImg.id,
                      rotation: 0,
                      layerId: DEFAULT_PAGE_LAYER_ID,
                      createdAt: Date.now(),
                    });
                    totalImages += 1;
                  } catch {
                    zeroScratchCanvas();
                  }
                } else {
                  zeroScratchCanvas();
                }
              }
            }
          }

          const hiStrokes = extracted.strokes.filter((s) => s.tool === 'highlighter');
          const inkStrokes = extracted.strokes.filter((s) => s.tool !== 'highlighter');
          pageObjects.push(...extracted.shapes, ...hiStrokes, ...inkStrokes, ...textObjects);
          totalStrokes += extracted.strokes.length;
          totalShapes += extracted.shapes.length;
          totalText += textObjects.length;
        }

        if (includeExistingAnnotations && sourcePageId && sourceWorkspaceId && sourceNotebookId) {
          const existingAnn = (await notebookRepository
            .loadDrawingData(sourceWorkspaceId, sourceNotebookId, pdfAnnotationStorageId(sourcePageId, pageNum))
            .catch(() => null)) as DrawingData | null;
          if (existingAnn) {
            const cloned = cloneDrawingDataWithFreshIds(existingAnn);
            const annObjs = [
              ...(cloned.objects ?? []),
              ...(cloned.version === 1 ? [...(cloned.strokes ?? []), ...(cloned.shapes ?? [])] : []),
            ];
            for (const obj of annObjs) {
              pageObjects.push(scaleAnnotationObject(obj, fitScale, offsetX, offsetY, DEFAULT_PAGE_LAYER_ID));
              annotationObjectsMerged += 1;
            }
          }
        }

        onProgress?.({
          currentIndex: idx + 1,
          totalPages: selectedPages.length,
          pageNumber: pageNum,
          phase: 'saving',
        });

        const pageTitle = `Page ${pageNum}`;
        const createdPage = await notebookRepository.createPage(
          userId,
          workspaceId,
          destNotebookId,
          destSectionId,
          pageTitle,
          'default',
          undefined,
          'custom',
        );
        if (!firstPageId) firstPageId = createdPage.id;

        const drawingData = createDefaultDrawingData({
          layoutMode: 'freeform',
          pageSize: 'A4',
          orientation: isLandscape ? 'landscape' : 'portrait',
          template: templateId,
          paperColor,
        });
        drawingData.layers = layers;
        drawingData.activeLayerId = DEFAULT_PAGE_LAYER_ID;
        drawingData.objects = pageObjects;

        await notebookRepository.saveDrawingData(workspaceId, destNotebookId, createdPage.id, drawingData);
      } finally {
        try {
          pdfPage.cleanup();
        } catch {}
        zeroScratchCanvas();
      }

      await yieldToMainThread();
    }

    await useWorkspaceStore.getState().loadWorkspaceContents(workspaceId);

    return {
      notebookId: destNotebookId,
      sectionId: destSectionId,
      firstPageId,
      notebookName: destNotebookName,
      convertedPages: selectedPages.length,
      strokeCount: totalStrokes,
      shapeCount: totalShapes,
      textCount: totalText,
      imageCount: totalImages,
      scannedPages,
      annotationObjectsMerged,
    };
  } finally {
    zeroScratchCanvas();
    try {
      await pdfDoc?.destroy();
    } catch {}
    try {
      await loadingTask.destroy();
    } catch {}
  }
}
