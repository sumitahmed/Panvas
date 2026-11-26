import type { Stroke, StrokePoint } from './drawingTypes.ts';

export interface TidyHandwritingResult { changed: boolean; before: Stroke[]; after: Stroke[]; }
type Box = [number, number, number, number, number];

const COS = Math.cos(55 * Math.PI / 180);
const cl = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
const clone = (s: Stroke): Stroke => ({ ...s, points: s.points.map(p => ({ ...p })), ...(s.inkClip ? { inkClip: structuredClone(s.inkClip) } : {}) });
const med = (a: number[]) => { a.sort((x, y) => x - y); const m = a.length >> 1; return !a.length ? 0 : a.length & 1 ? a[m] : (a[m - 1] + a[m]) / 2; };
const boxOf = (pts: StrokePoint[], i: number): Box => {
  let l = 1e9, t = 1e9, r = -1e9, b = -1e9;
  for (const p of pts) { l = Math.min(l, p.x); t = Math.min(t, p.y); r = Math.max(r, p.x); b = Math.max(b, p.y); }
  return [i, l, t, r, b];
};

export function tidyHandwritingStrokes(strokes: readonly Stroke[]): TidyHandwritingResult {
  if (!strokes.length) return { changed: false, before: [], after: [] };
  const before = strokes.map(clone), after = strokes.map(clone), idx: number[] = [];
  let changed = false;
  after.forEach((s, i) => {
    const pts = s.points, n = pts.length;
    if ((s.tool !== 'pen' && s.tool !== 'pencil' && s.tool !== 'marker') || !n) return;
    idx.push(i);
    if (n < 3) return;
    const pin = pts.map((_, k) => k === 0 || k === n - 1);
    for (let k = 1; k < n - 1; k++) {
      const x1 = pts[k].x - pts[k - 1].x, y1 = pts[k].y - pts[k - 1].y, x2 = pts[k + 1].x - pts[k].x, y2 = pts[k + 1].y - pts[k].y;
      const l1 = Math.hypot(x1, y1), l2 = Math.hypot(x2, y2);
      if (l1 > 1e-4 && l2 > 1e-4 && (l1 >= 4 || l2 >= 4) && (x1 * x2 + y1 * y2) / (l1 * l2) < COS) pin[k] = true;
    }
    for (let pass = 0; pass < 2; pass++) {
      let px = pts[0].x, py = pts[0].y;
      for (let k = 1; k < n - 1; k++) {
        const ox = pts[k].x, oy = pts[k].y;
        if (!pin[k]) {
          pts[k].x = 0.2 * px + 0.6 * ox + 0.2 * pts[k + 1].x;
          pts[k].y = 0.2 * py + 0.6 * oy + 0.2 * pts[k + 1].y;
          if (Math.abs(pts[k].x - ox) > 1e-4 || Math.abs(pts[k].y - oy) > 1e-4) changed = true;
        }
        px = ox; py = oy;
      }
    }
  });
  if (!idx.length) return { changed: false, before, after: before.map(clone) };

  const b0 = idx.map(i => boxOf(after[i].points, i)).sort((a, b) => a[1] + a[3] - b[1] - b[3]);
  const mh = cl(med(b0.map(b => b[4] - b[2]).filter(h => h >= 4)) || 24, 12, 96);
  const par = b0.map((_, i) => i), find = (x: number): number => (par[x] === x ? x : (par[x] = find(par[x])));
  for (let i = 0, gMax = Math.max(mh * 3.5, 96), pY = Math.max(mh * 0.38, 8), tY = Math.max(mh * 0.7, 16); i < b0.length; i++) {
    for (let j = i + 1; j < b0.length; j++) {
      const a = b0[i], b = b0[j];
      if (Math.max(0, Math.max(a[1], b[1]) - Math.min(a[3], b[3])) > gMax) { if (b[1] - a[3] > gMax) break; continue; }
      const dx = Math.abs((b[1] + b[3] - a[1] - a[3]) / 2), dy = Math.abs((b[2] + b[4] - a[2] - a[4]) / 2);
      if (Math.min(a[4], b[4]) - Math.max(a[2], b[2]) >= -pY || (dy <= tY + 0.325 * dx && (dx < mh || dy / dx <= 0.34))) par[find(j)] = find(i);
    }
  }
  const groups = new Map<number, Box[]>();
  b0.forEach((b, i) => { const r = find(i); (groups.get(r) ?? groups.set(r, []).get(r)!).push(b); });

  for (const c of groups.values()) {
    if (c.length < 2) continue;
    let sw = 0, sx0 = 0, sy0 = 0, cy0 = 0, sxx = 0, sxy = 0, rotated = false;
    const xRef = (c[0][1] + c[0][3]) / 2;
    for (const [, l, t, r, b] of c) {
      const w = Math.max(6, r - l), dx = (l + r) / 2 - xRef;
      sw += w; sx0 += w * dx; sy0 += w * b; cy0 += w * (t + b) / 2; sxx += w * dx * dx; sxy += w * dx * b;
    }
    const mx = sx0 / sw, my = sy0 / sw, vx = sxx - sw * mx * mx, cxy = sxy - sw * mx * my;
    if (vx >= 100) {
      const tilt = Math.atan(cxy / vx), deg = Math.abs(tilt * 180 / Math.PI);
      if (deg > 18) continue;
      if (deg >= 1.2) {
        rotated = changed = true;
        const cx = xRef + mx, cy = cy0 / sw, cos = Math.cos(-0.75 * tilt), sin = Math.sin(-0.75 * tilt);
        for (const [i] of c) {
          const s = after[i];
          for (const p of s.points) { const dx = p.x - cx, dy = p.y - cy; p.x = cx + dx * cos - dy * sin; p.y = cy + dx * sin + dy * cos; }
          if (s.inkClip) s.inkClip = s.inkClip.map(poly => poly.map(ring => ring.map(([x, y]) => [x * cos - y * sin, x * sin + y * cos])));
        }
      }
    }
    const boxes = (rotated ? c.map(b => boxOf(after[b[0]].points, b[0])) : c).sort((a, b) => a[1] - b[1]);
    const letters = boxes.filter(b => b[4] - b[2] >= mh * 0.35), ty = med((letters.length >= 2 ? letters : boxes).map(b => b[4]));
    const xg: Array<[number, number, Stroke[]]> = [];
    for (const [i, l, t, r, b] of boxes) {
      const dy = b - t >= mh * 0.35 ? cl((ty - b) * 0.35, -mh * 0.45, mh * 0.45) : 0;
      if (Math.abs(dy) > 1e-3) { changed = true; for (const p of after[i].points) p.y += dy; }
      const last = xg[xg.length - 1];
      if (last && l <= last[1] + 2) { last[1] = Math.max(last[1], r); last[2].push(after[i]); } else xg.push([l, r, [after[i]]]);
    }
    const gaps = xg.slice(1).map((g, i) => g[0] - xg[i][1]).filter(g => g > 0 && g < mh * 2.5);
    if (xg.length >= 3 && gaps.length >= 2) {
      for (let i = 1, sx = 0, tg = med(gaps); i < xg.length; i++) {
        const g = xg[i][0] - xg[i - 1][1];
        if (g > 0 && g < mh * 2.5) sx += cl((tg - g) * 0.25, -mh * 0.35, mh * 0.35);
        if (Math.abs(sx) > 1e-3) { changed = true; for (const st of xg[i][2]) for (const p of st.points) p.x += sx; }
      }
    }
  }
  return { changed, before, after: changed ? after : before.map(clone) };
}
