const DEFAULT_SPINE_HEX = '#24272B';
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export interface SpinePalette {
  background: string;
  ink: string;
  accent: string;
  bandBg: string;
  pageEdgeTone: string;
}

export function isValidHexSpineColor(value: unknown): value is string {
  return typeof value === 'string' && HEX_COLOR_RE.test(value);
}

function parseHexRgb(hex: string): [number, number, number] {
  const normalized = isValidHexSpineColor(hex) ? hex : DEFAULT_SPINE_HEX;
  const packed = Number.parseInt(normalized.slice(1), 16);
  return [(packed >> 16) & 255, (packed >> 8) & 255, packed & 255];
}

function toHexRgb(r: number, g: number, b: number): string {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return '#' + [r, g, b].map(v => clamp(v).toString(16).padStart(2, '0')).join('').toUpperCase();
}

function relativeLuminance(r: number, g: number, b: number): number {
  const linear = (channel: number) => {
    const s = channel / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

function contrastRatio(lumA: number, lumB: number): number {
  const lighter = Math.max(lumA, lumB);
  const darker = Math.min(lumA, lumB);
  return (lighter + 0.05) / (darker + 0.05);
}

function mixRgb(a: [number, number, number], b: [number, number, number], ratio: number): [number, number, number] {
  return [
    a[0] + (b[0] - a[0]) * ratio,
    a[1] + (b[1] - a[1]) * ratio,
    a[2] + (b[2] - a[2]) * ratio,
  ];
}

/**
 * Pure pixel-buffer dominant spine colour extractor.
 * Weights the left edge (where a bound spine sits) higher than the cover body
 * and favours saturated/mid-tone hues over plain white or black margins.
 */
export function extractDominantSpineColorFromPixels(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): string {
  if (!rgba.length || width <= 0 || height <= 0) return DEFAULT_SPINE_HEX;

  const leftEdgeCutoff = Math.max(1, Math.ceil(width * 0.28));
  // Coarse 5-bit buckets (32 per channel -> 16-level quantized bins) balance hue fidelity and noise rejection.
  const bins = new Map<number, { weight: number; rSum: number; gSum: number; bSum: number }>();
  let fallbackWeight = 0;
  let fallbackR = 0;
  let fallbackG = 0;
  let fallbackB = 0;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4;
      if (idx + 3 >= rgba.length) continue;
      const alpha = rgba[idx + 3];
      if (alpha < 128) continue;

      const r = rgba[idx];
      const g = rgba[idx + 1];
      const b = rgba[idx + 2];

      const spatialWeight = x < leftEdgeCutoff ? 2.4 : 1.0;
      fallbackWeight += spatialWeight;
      fallbackR += r * spatialWeight;
      fallbackG += g * spatialWeight;
      fallbackB += b * spatialWeight;

      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      const chroma = (max - min) / 255;
      const lum = (max + min) / 510; // fast lightness proxy in [0, 1]

      // Down-weight near-white / near-black margins so border backgrounds do not hijack the spine.
      const isNearWhite = lum > 0.92 && chroma < 0.12;
      const isNearBlack = lum < 0.08 && chroma < 0.12;
      if (isNearWhite || isNearBlack) continue;

      const saturationBoost = 1 + chroma * 2.2;
      const midtoneBoost = 1 - Math.abs(lum - 0.5) * 0.6;
      const weight = spatialWeight * saturationBoost * midtoneBoost;

      const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
      const bucket = bins.get(key);
      if (bucket) {
        bucket.weight += weight;
        bucket.rSum += r * weight;
        bucket.gSum += g * weight;
        bucket.bSum += b * weight;
      } else {
        bins.set(key, {
          weight,
          rSum: r * weight,
          gSum: g * weight,
          bSum: b * weight,
        });
      }
    }
  }

  let best: { weight: number; rSum: number; gSum: number; bSum: number } | null = null;
  for (const bucket of bins.values()) {
    if (!best || bucket.weight > best.weight) best = bucket;
  }

  if (best && best.weight > 0) {
    return toHexRgb(best.rSum / best.weight, best.gSum / best.weight, best.bSum / best.weight);
  }
  if (fallbackWeight > 0) {
    return toHexRgb(fallbackR / fallbackWeight, fallbackG / fallbackWeight, fallbackB / fallbackWeight);
  }
  return DEFAULT_SPINE_HEX;
}

/**
 * Sample a custom cover image data URL on a tiny 24x32 offscreen canvas and
 * return its dominant spine colour as `#RRGGBB`.
 */
export async function extractDominantSpineColor(dataUrl: string): Promise<string> {
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    return DEFAULT_SPINE_HEX;
  }
  return new Promise<string>(resolve => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      let canvas: HTMLCanvasElement | null = null;
      try {
        canvas = document.createElement('canvas');
        canvas.width = 24;
        canvas.height = 32;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) {
          resolve(DEFAULT_SPINE_HEX);
          return;
        }
        ctx.drawImage(img, 0, 0, 24, 32);
        const { data } = ctx.getImageData(0, 0, 24, 32);
        resolve(extractDominantSpineColorFromPixels(data, 24, 32));
      } catch {
        resolve(DEFAULT_SPINE_HEX);
      } finally {
        if (canvas) {
          canvas.width = 0;
          canvas.height = 0;
        }
      }
    };
    img.onerror = () => resolve(DEFAULT_SPINE_HEX);
    img.src = dataUrl;
  });
}

/**
 * Derive a cohesive bookshelf spine palette with WCAG-AA contrast-safe ink.
 */
export function deriveSpinePaletteFromColor(hex: string): SpinePalette {
  const background = isValidHexSpineColor(hex) ? hex.toUpperCase() : DEFAULT_SPINE_HEX;
  const rgb = parseHexRgb(background);
  const bgLum = relativeLuminance(rgb[0], rgb[1], rgb[2]);

  const lightInk = '#F6F5F1';
  const darkInk = '#1F2124';
  const lightLum = relativeLuminance(246, 245, 241);
  const darkLum = relativeLuminance(31, 33, 36);
  const ink = contrastRatio(bgLum, lightLum) >= contrastRatio(bgLum, darkLum) ? lightInk : darkInk;
  const useLightInk = ink === lightInk;

  const accentRgb = useLightInk
    ? mixRgb(rgb, [246, 245, 241], 0.65)
    : mixRgb(rgb, [31, 33, 36], 0.55);

  return {
    background,
    ink,
    accent: toHexRgb(accentRgb[0], accentRgb[1], accentRgb[2]),
    bandBg: useLightInk ? 'rgba(255,255,255,0.2)' : 'rgba(24,26,28,0.16)',
    pageEdgeTone: '#F4F0E7',
  };
}
