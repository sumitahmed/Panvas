import { getCoverRegistryRevision, renderExternalCover, type NotebookCoverTemplate } from './notebookCover.ts';

export const COVER_CANVAS_WIDTH = 480;
export const COVER_CANVAS_HEIGHT = 672;
const MAX_CACHE = 80;
const cache = new Map<string, string>();
const grainTileCache = new Map<string, HTMLCanvasElement>();
let scratch: HTMLCanvasElement | null = null;
const pendingAsyncCoverJobs = new Map<string, Promise<string | null>>();
const asyncCoverQueue: Array<() => void> = [];
let asyncCoverScheduled = false;

function scheduleNextAsyncCover(): void {
  if (asyncCoverScheduled || asyncCoverQueue.length === 0) return;
  asyncCoverScheduled = true;
  const run = () => {
    asyncCoverScheduled = false;
    const next = asyncCoverQueue.shift();
    if (next) next();
    if (asyncCoverQueue.length > 0) scheduleNextAsyncCover();
  };
  if (typeof requestIdleCallback === 'function') {
    requestIdleCallback(run, { timeout: 250 });
  } else {
    setTimeout(run, 16);
  }
}

function coverCacheKey(template: NotebookCoverTemplate): string {
  // Core templates do not depend on Pro cover packs, so lazy panvas-ai
  // registration never invalidates or recomputes core notebook covers.
  return template.isPro ? `${template.id}@${getCoverRegistryRevision()}` : template.id;
}

function rngFor(input: string, offset = 0) {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) h = Math.imul(h ^ input.charCodeAt(i), 16777619);
  let a = ((h >>> 0) + offset) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function grain(c: CanvasRenderingContext2D, w: number, h: number, id: string, off: number, aL: number, aD: number) {
  // Render a single 128x128 tileable noise bitmap via ImageData and stamp with
  // createPattern instead of issuing ~45,000 individual fillStyle/fillRect calls.
  const tileKey = `${id}:${off}:${aL.toFixed(2)}:${aD.toFixed(2)}`;
  let tile = grainTileCache.get(tileKey);
  if (!tile) {
    tile = document.createElement('canvas');
    tile.width = 128;
    tile.height = 128;
    const tc = tile.getContext('2d');
    if (tc) {
      const img = tc.createImageData(128, 128);
      const data = img.data;
      const r = rngFor(id, off);
      for (let y = 0; y < 128; y += 2) {
        for (let x = 0; x < 128; x += 2) {
          const v = r();
          let cr = 0, cg = 0, cb = 0, ca = 0;
          if (v > 0.72) {
            cr = 255; cg = 255; cb = 255;
            ca = Math.min(255, Math.round((v - 0.72) * aL * 255));
          } else if (v < 0.28) {
            cr = 18; cg = 14; cb = 10;
            ca = Math.min(255, Math.round((0.28 - v) * aD * 255));
          }
          if (ca > 0) {
            for (let dy = 0; dy < 2; dy += 1) {
              const rowOffset = ((y + dy) * 128 + x) * 4;
              data[rowOffset] = cr; data[rowOffset + 1] = cg; data[rowOffset + 2] = cb; data[rowOffset + 3] = ca;
              data[rowOffset + 4] = cr; data[rowOffset + 5] = cg; data[rowOffset + 6] = cb; data[rowOffset + 7] = ca;
            }
          }
        }
      }
      tc.putImageData(img, 0, 0);
    }
    if (grainTileCache.size >= 24) {
      const oldest = grainTileCache.keys().next().value;
      if (oldest) {
        const oldCanvas = grainTileCache.get(oldest);
        if (oldCanvas) { oldCanvas.width = 0; oldCanvas.height = 0; }
        grainTileCache.delete(oldest);
      }
    }
    grainTileCache.set(tileKey, tile);
  }
  const pat = c.createPattern(tile, 'repeat');
  if (pat) {
    c.fillStyle = pat;
    c.fillRect(0, 0, w, h);
  }
}

function weave(c: CanvasRenderingContext2D, w: number, h: number, id: string, dark: boolean) {
  const r = rngFor(id);
  for (let y = 0; y < h; y += 3) {
    c.fillStyle = dark ? `rgba(255,255,255,${Math.max(0.01, 0.032 + (r() - 0.5) * 0.03)})` : `rgba(55,44,32,${Math.max(0.01, 0.034 + (r() - 0.5) * 0.03)})`;
    c.fillRect(0, y, w, 1);
  }
  for (let x = 0; x < w; x += 4) {
    c.fillStyle = dark ? `rgba(0,0,0,${Math.max(0.01, 0.045 + (r() - 0.5) * 0.025)})` : `rgba(255,255,255,${Math.max(0.01, 0.065 + (r() - 0.5) * 0.025)})`;
    c.fillRect(x, 0, 1, h);
  }
  c.fillStyle = dark ? 'rgba(255,255,255,0.035)' : 'rgba(92,76,56,0.055)';
  for (let i = 0; i < 140; i += 1) c.fillRect(r() * w, r() * h, 10 + r() * 34, 1);
}

function spineGroove(c: CanvasRenderingContext2D, w: number, h: number, spine?: string) {
  if (spine) { c.fillStyle = spine; c.fillRect(0, 0, 26, h); }
  const g = c.createLinearGradient(0, 0, 42, 0);
  g.addColorStop(0, 'rgba(0,0,0,0.26)'); g.addColorStop(0.32, 'rgba(0,0,0,0.07)');
  g.addColorStop(0.58, 'rgba(255,255,255,0.12)'); g.addColorStop(0.7, 'rgba(0,0,0,0.14)');
  g.addColorStop(0.76, 'rgba(255,255,255,0.10)'); g.addColorStop(1, 'rgba(0,0,0,0)');
  c.fillStyle = g; c.fillRect(0, 0, 42, h);
  c.fillStyle = 'rgba(0,0,0,0.22)'; c.fillRect(28, 0, 1.5, h);
  c.fillStyle = 'rgba(255,255,255,0.12)'; c.fillRect(30, 0, 1, h);
  const e = c.createLinearGradient(w - 18, 0, w, 0);
  e.addColorStop(0, 'rgba(0,0,0,0)'); e.addColorStop(1, 'rgba(0,0,0,0.12)');
  c.fillStyle = e; c.fillRect(w - 18, 0, 18, h);
}

function elasticBand(c: CanvasRenderingContext2D, w: number, h: number, color: string) {
  const bx = w - 58;
  c.fillStyle = 'rgba(0,0,0,0.20)'; c.fillRect(bx - 3, 0, 26, h);
  c.fillStyle = color; c.fillRect(bx, 0, 20, h);
  for (let y = 0; y < h; y += 3) { c.fillStyle = y % 6 === 0 ? 'rgba(255,255,255,0.09)' : 'rgba(0,0,0,0.09)'; c.fillRect(bx, y, 20, 1); }
  c.fillStyle = 'rgba(255,255,255,0.15)'; c.fillRect(bx + 1, 0, 1, h);
  c.fillStyle = 'rgba(0,0,0,0.22)'; c.fillRect(bx + 19, 0, 1, h);
}

function renderCoreClassic(c: CanvasRenderingContext2D, tpl: NotebookCoverTemplate, w: number, h: number) {
  const bg = c.createLinearGradient(0, 0, w * 0.85, h);
  bg.addColorStop(0, tpl.startColor); bg.addColorStop(1, tpl.endColor);
  c.fillStyle = bg; c.fillRect(0, 0, w, h);
  const mat = tpl.material ?? 'linen-cloth';

  if (mat === 'saddle-leather') {
    const r = rngFor(tpl.id);
    for (let i = 0; i < 2400; i += 1) {
      c.beginPath(); c.ellipse(r() * w, r() * h, 2.2 + r() * 3.8, 1.6 + r() * 2.8, r() * Math.PI, 0, Math.PI * 2);
      c.fillStyle = r() > 0.5 ? 'rgba(255,220,185,0.045)' : 'rgba(22,8,2,0.09)'; c.fill();
    }
    const sh = c.createRadialGradient(w * 0.24, h * 0.16, 10, w * 0.35, h * 0.32, w * 0.9);
    sh.addColorStop(0, 'rgba(255,214,168,0.16)'); sh.addColorStop(0.55, 'rgba(255,214,168,0.03)'); sh.addColorStop(1, 'rgba(18,7,2,0.22)');
    c.fillStyle = sh; c.fillRect(0, 0, w, h);
    c.strokeStyle = 'rgba(229,189,138,0.28)'; c.lineWidth = 1.4; c.setLineDash([6, 5]);
    c.strokeRect(46, 28, w - 74, h - 196); c.setLineDash([]);
    c.strokeStyle = 'rgba(229,189,138,0.34)'; c.lineWidth = 1.2;
    c.beginPath(); c.moveTo(68, h * 0.36); c.lineTo(w - 50, h * 0.36); c.stroke();
    spineGroove(c, w, h, tpl.spineBg);
  } else if (mat === 'linen-cloth' || mat === 'sage-cloth' || mat === 'sand-cotton') {
    weave(c, w, h, tpl.id, false); grain(c, w, h, tpl.id, 17, 0.24, 0.16);
    c.strokeStyle = mat === 'sage-cloth' ? 'rgba(244,247,242,0.24)' : 'rgba(42,35,28,0.14)'; c.lineWidth = 1.25;
    c.strokeRect(56, 44, w - 102, h * 0.56);
    c.beginPath(); c.arc(w - 92, 92, 16, 0, Math.PI * 2); c.stroke();
    elasticBand(c, w, h, tpl.spineAccentBand);
    spineGroove(c, w, h, mat === 'sand-cotton' ? tpl.spineBg : undefined);
  } else if (mat === 'midnight-buckram' || mat === 'aubergine-cloth') {
    weave(c, w, h, tpl.id, true); grain(c, w, h, tpl.id, 31, 0.14, 0.22);
    c.fillStyle = tpl.spineAccentBand; c.globalAlpha = 0.22; c.fillRect(0, 0, w, 18); c.globalAlpha = 1;
    const tint = mat === 'midnight-buckram' ? '142,170,210' : '204,167,216';
    c.strokeStyle = `rgba(${tint},0.27)`; c.lineWidth = 1.2; c.strokeRect(58, 52, w - 114, h * 0.54);
    c.fillStyle = `rgba(${tint},0.16)`; c.fillRect(78, 86, 68, 3); c.fillRect(78, 96, 38, 2);
    elasticBand(c, w, h, tpl.spineBg); spineGroove(c, w, h, tpl.spineBg);
  } else if (mat === 'enclosed-graphite' || mat === 'enclosed-terracotta') {
    weave(c, w, h, tpl.id, true); grain(c, w, h, tpl.id, 53, 0.16, 0.18);
    const t = mat === 'enclosed-graphite' ? '243,239,230' : '247,242,232';
    c.fillStyle = `rgba(${t},0.08)`; c.fillRect(54, h * 0.34, w - 84, h * 0.56);
    c.strokeStyle = `rgba(${t},0.20)`; c.lineWidth = 1.2; c.strokeRect(54, h * 0.34, w - 84, h * 0.56);
    c.fillStyle = `rgba(${t},0.30)`;
    for (let i = 0; i < 5; i += 1) c.fillRect(w - 58 - i * 11, h * 0.85, 6, 2);
    spineGroove(c, w, h, tpl.spineBg);
  } else if (mat === 'kraft-band') {
    grain(c, w, h, tpl.id, 71, 0.28, 0.24);
    const r = rngFor(tpl.id, 99);
    for (let i = 0; i < 380; i += 1) {
      c.fillStyle = r() > 0.4 ? 'rgba(84,58,34,0.14)' : 'rgba(255,244,224,0.16)';
      c.fillRect(r() * w, r() * h, 1 + r() * 3, 1 + r() * 1.5);
    }
    c.fillStyle = '#25282C'; c.fillRect(28, h * 0.22, w - 28, h * 0.24);
    c.fillStyle = 'rgba(244,239,230,0.16)'; c.fillRect(28, h * 0.22 + 12, w - 28, 1); c.fillRect(28, h * 0.46 - 12, w - 28, 1);
    c.strokeStyle = '#C8583C'; c.lineWidth = 2; c.strokeRect(w - 86, h * 0.28, 34, 34);
    c.fillStyle = '#C8583C'; c.fillRect(w - 76, h * 0.28 + 10, 14, 14);
    spineGroove(c, w, h, tpl.spineBg);
  } else {
    grain(c, w, h, tpl.id, 107, 0.26, 0.14);
    c.fillStyle = 'rgba(255,255,255,0.22)'; c.fillRect(56, 40, w - 88, h * 0.61);
    c.strokeStyle = 'rgba(67,88,76,0.22)'; c.lineWidth = 1.2; c.strokeRect(56, 40, w - 88, h * 0.61);
    const cx = w * 0.54;
    c.strokeStyle = '#3F564A'; c.lineWidth = 2.2; c.lineCap = 'round';
    c.beginPath(); c.moveTo(cx - 12, h * 0.61); c.bezierCurveTo(cx - 26, h * 0.44, cx + 12, h * 0.28, cx + 6, 92); c.stroke();
    for (const [dx, py, ang, len, wid, op] of [[-10, 0.5, -0.78, 72, 26, 0.24], [-2, 0.42, 0.68, 78, 28, 0.32], [-4, 0.32, -0.62, 68, 24, 0.28], [6, 0.24, 0.58, 60, 21, 0.22], [4, 0.16, -0.45, 42, 16, 0.3]]) {
      c.save(); c.translate(cx + dx, h * py); c.rotate(ang);
      c.beginPath(); c.moveTo(0, 0); c.quadraticCurveTo(len * 0.48, -wid, len, 0); c.quadraticCurveTo(len * 0.48, wid, 0, 0);
      c.fillStyle = `rgba(67,92,78,${op})`; c.fill();
      c.strokeStyle = 'rgba(52,72,61,0.58)'; c.lineWidth = 1.1; c.stroke();
      c.beginPath(); c.moveTo(4, 0); c.lineTo(len * 0.84, 0); c.strokeStyle = 'rgba(52,72,61,0.34)'; c.stroke();
      c.restore();
    }
    spineGroove(c, w, h, tpl.spineBg);
  }
}

export function clearCoverArtCache(): void {
  for (const url of cache.values()) {
    if (url.startsWith('blob:')) {
      try { URL.revokeObjectURL(url); } catch { /* ignore */ }
    }
  }
  cache.clear();
  for (const tile of grainTileCache.values()) {
    tile.width = 0;
    tile.height = 0;
  }
  grainTileCache.clear();
}

export function getCachedCoverArtworkUrl(template: NotebookCoverTemplate): string | null {
  const key = coverCacheKey(template);
  const hit = cache.get(key);
  if (!hit) return null;
  cache.delete(key);
  cache.set(key, hit);
  return hit;
}

function storeCoverCacheEntry(key: string, url: string): void {
  if (cache.size >= MAX_CACHE) {
    const oldest = cache.keys().next().value;
    if (oldest) {
      const prev = cache.get(oldest);
      if (prev?.startsWith('blob:')) {
        try { URL.revokeObjectURL(prev); } catch { /* ignore */ }
      }
      cache.delete(oldest);
    }
  }
  cache.set(key, url);
}

export function renderCoverArtworkDataUrl(template: NotebookCoverTemplate): string | null {
  if (typeof document === 'undefined') return null;
  const key = coverCacheKey(template);
  const hit = getCachedCoverArtworkUrl(template);
  if (hit) return hit;
  if (!scratch) scratch = document.createElement('canvas');
  scratch.width = COVER_CANVAS_WIDTH; scratch.height = COVER_CANVAS_HEIGHT;
  const ctx = scratch.getContext('2d');
  if (!ctx) return null;
  try {
    ctx.save(); ctx.clearRect(0, 0, COVER_CANVAS_WIDTH, COVER_CANVAS_HEIGHT);
    const extDone = template.isPro && renderExternalCover(ctx, template, COVER_CANVAS_WIDTH, COVER_CANVAS_HEIGHT);
    if (!extDone) renderCoreClassic(ctx, template, COVER_CANVAS_WIDTH, COVER_CANVAS_HEIGHT);
    ctx.restore();
    let url = '';
    try { url = scratch.toDataURL('image/webp', 0.86); } catch { url = ''; }
    if (!url.startsWith('data:image/')) url = scratch.toDataURL('image/png');
    if (url) {
      storeCoverCacheEntry(key, url);
      return url;
    }
    return null;
  } catch { return null; }
  finally { scratch.width = 0; scratch.height = 0; }
}

/** Idle-queued async cover renderer using canvas.toBlob so React mount never stalls on startup. */
export function renderCoverArtworkAsync(template: NotebookCoverTemplate): Promise<string | null> {
  if (typeof document === 'undefined') return Promise.resolve(null);
  const key = coverCacheKey(template);
  const hit = getCachedCoverArtworkUrl(template);
  if (hit) return Promise.resolve(hit);
  const existing = pendingAsyncCoverJobs.get(key);
  if (existing) return existing;

  const job = new Promise<string | null>((resolve) => {
    asyncCoverQueue.push(() => {
      const cachedNow = getCachedCoverArtworkUrl(template);
      if (cachedNow) {
        resolve(cachedNow);
        return;
      }
      const canvas = document.createElement('canvas');
      canvas.width = COVER_CANVAS_WIDTH;
      canvas.height = COVER_CANVAS_HEIGHT;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) {
        canvas.width = 0; canvas.height = 0;
        resolve(null);
        return;
      }
      try {
        ctx.save();
        ctx.clearRect(0, 0, COVER_CANVAS_WIDTH, COVER_CANVAS_HEIGHT);
        const extDone = template.isPro && renderExternalCover(ctx, template, COVER_CANVAS_WIDTH, COVER_CANVAS_HEIGHT);
        if (!extDone) renderCoreClassic(ctx, template, COVER_CANVAS_WIDTH, COVER_CANVAS_HEIGHT);
        ctx.restore();
        if (typeof canvas.toBlob === 'function' && typeof URL?.createObjectURL === 'function') {
          canvas.toBlob((blob) => {
            canvas.width = 0;
            canvas.height = 0;
            if (blob) {
              const objectUrl = URL.createObjectURL(blob);
              storeCoverCacheEntry(key, objectUrl);
              resolve(objectUrl);
              return;
            }
            resolve(renderCoverArtworkDataUrl(template));
          }, 'image/webp', 0.86);
        } else {
          let url = '';
          try { url = canvas.toDataURL('image/webp', 0.86); } catch { url = ''; }
          if (!url.startsWith('data:image/')) url = canvas.toDataURL('image/png');
          canvas.width = 0;
          canvas.height = 0;
          if (url) storeCoverCacheEntry(key, url);
          resolve(url || null);
        }
      } catch {
        canvas.width = 0;
        canvas.height = 0;
        resolve(null);
      }
    });
    scheduleNextAsyncCover();
  }).finally(() => {
    pendingAsyncCoverJobs.delete(key);
  });

  pendingAsyncCoverJobs.set(key, job);
  return job;
}
