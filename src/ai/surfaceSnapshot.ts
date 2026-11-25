import type { ActiveSurfaceSnapshot } from './types';

type Img = Pick<ActiveSurfaceSnapshot, 'imageBase64' | 'imageMimeType' | 'imageWidth' | 'imageHeight'>;

function toImg(w: number, h: number, max: number, bg: string, q: number, draw: (c: CanvasRenderingContext2D, s: number, ow: number, oh: number) => boolean): Img | null {
  if (!(w > 0 && h > 0)) return null;
  const s = Math.min(1, Math.max(1, max) / Math.max(w, h));
  const out = document.createElement('canvas');
  const ow = (out.width = Math.max(1, Math.round(w * s)));
  const oh = (out.height = Math.max(1, Math.round(h * s)));
  const ctx = out.getContext('2d');
  if (!ctx) return null;
  ctx.fillStyle = !bg || bg === 'transparent' || bg === 'rgba(0, 0, 0, 0)' ? '#fff' : bg;
  ctx.fillRect(0, 0, ow, oh);
  try {
    if (!draw(ctx, s, ow, oh)) return null;
    const raw = out.toDataURL('image/jpeg', q);
    const jpg = raw.startsWith('data:image/jpeg');
    const imageBase64 = (jpg ? raw : out.toDataURL('image/png')).split(',')[1] || '';
    return imageBase64 ? { imageBase64, imageMimeType: jpg ? 'image/jpeg' : 'image/png', imageWidth: ow, imageHeight: oh } : null;
  } catch { return null; }
}

export const downscaleCanvasToJpeg = (src: HTMLCanvasElement, maxEdgePx = 1536, quality = 0.85, bg = '#fff'): Img | null =>
  toImg(src.width, src.height, maxEdgePx, bg, quality, (c, _s, w, h) => (c.drawImage(src, 0, 0, w, h), true));

export function compositeContainerCanvasesToJpeg(
  container: HTMLElement,
  opts?: { maxEdgePx?: number; backgroundColor?: string; quality?: number },
): Img | null {
  const cr = container.getBoundingClientRect();
  const layers: [number, HTMLCanvasElement, DOMRect][] = [];
  for (const c of container.querySelectorAll('canvas')) {
    const st = getComputedStyle(c);
    const r = c.getBoundingClientRect();
    if (c.width && c.height && r.width && r.height && st.display !== 'none' && st.visibility === 'visible' && st.opacity !== '0')
      layers.push([parseInt(st.zIndex, 10) || 0, c, r]);
  }
  if (!layers.length) return null;
  layers.sort((a, b) => a[0] - b[0]);
  return toImg(cr.width, cr.height, opts?.maxEdgePx ?? 1536, opts?.backgroundColor ?? getComputedStyle(container).backgroundColor, opts?.quality ?? 0.85, (ctx, s) => {
    let ok = false;
    for (const [, c, r] of layers) try { ctx.drawImage(c, (r.left - cr.left) * s, (r.top - cr.top) * s, r.width * s, r.height * s); ok = true; } catch {}
    return ok;
  });
}

export const truncateSurfaceText = (text: string, maxChars = 24000): { text: string; truncated: boolean } =>
  text.length <= maxChars ? { text, truncated: false } : { text: text.slice(0, maxChars), truncated: true };
