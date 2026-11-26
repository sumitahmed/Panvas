import type { Shape } from './drawingTypes.ts';

export type RecallTapeColorId = 'amber' | 'sage' | 'cobalt' | 'rose';

export interface RecallTapePaletteSwatch {
  id: RecallTapeColorId;
  label: string;
  /** Tactile matte stationery tape fill (opaque masking color) */
  fill: string;
  /** Subtle woven tape border / dashed peek outline */
  border: string;
  /** Subtle diagonal grip hatching tone on masked tape */
  stripe: string;
  /** High-contrast fill adapted for fullDarkView */
  darkFill: string;
  darkBorder: string;
}

export const DEFAULT_RECALL_TAPE_COLOR: RecallTapeColorId = 'amber';

export const RECALL_TAPE_SWATCHES: readonly RecallTapePaletteSwatch[] = [
  { id: 'amber',  label: 'Warm Ochre',   fill: '#E8C56E', border: '#B8913A', stripe: 'rgba(130, 96, 22, 0.14)',  darkFill: '#B38E3E', darkBorder: '#DFBA63' },
  { id: 'sage',   label: 'Sage Washi',   fill: '#9FC2A9', border: '#5D8669', stripe: 'rgba(42, 76, 52, 0.14)',   darkFill: '#4F7A5E', darkBorder: '#82B092' },
  { id: 'cobalt', label: 'Slate Blue',   fill: '#9BB8DC', border: '#5579A8', stripe: 'rgba(35, 64, 102, 0.14)',  darkFill: '#496A94', darkBorder: '#7EA2CF' },
  { id: 'rose',   label: 'Dusty Rose',   fill: '#DFA8AE', border: '#A5636B', stripe: 'rgba(118, 48, 56, 0.14)',  darkFill: '#8E535B', darkBorder: '#C78A92' },
] as const;

export const MIN_RECALL_TAPE_HEIGHT = 18;

export function getRecallTapeSwatch(colorId?: unknown): RecallTapePaletteSwatch {
  if (typeof colorId === 'string') {
    const match = RECALL_TAPE_SWATCHES.find(swatch => swatch.id === colorId);
    if (match) return match;
  }
  return RECALL_TAPE_SWATCHES[0];
}

export function isRecallTapeShape(
  shape: Pick<Shape, 'type' | 'metadata'> | null | undefined,
): boolean {
  return Boolean(shape && shape.type === 'shape' && shape.metadata?.recallTape === true);
}

export function isRecallTapeRevealed(
  shape: Pick<Shape, 'metadata'> | null | undefined,
): boolean {
  return shape?.metadata?.revealed === true;
}

export function createRecallTapeShape(params: {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  colorId?: RecallTapeColorId;
  layerId?: string;
  createdAt?: number;
}): Shape {
  const x = params.width < 0 ? params.x + params.width : params.x;
  const y = params.height < 0 ? params.y + params.height : params.y;
  const width = Math.max(1, Math.abs(params.width));
  const height = Math.max(1, Math.abs(params.height));
  const swatch = getRecallTapeSwatch(params.colorId);

  return {
    id: params.id,
    type: 'shape',
    shapeType: 'rectangle',
    x,
    y,
    width,
    height,
    color: swatch.border,
    strokeWidth: 1,
    fill: swatch.fill,
    rotation: 0,
    opacity: 1,
    createdAt: params.createdAt ?? Date.now(),
    ...(params.layerId ? { layerId: params.layerId } : {}),
    metadata: {
      recallTape: true,
      revealed: false,
      tapeColorId: swatch.id,
    },
  };
}

export function setRecallTapeRevealed(shape: Shape, revealed: boolean): Shape {
  const nextRevealed = Boolean(revealed);
  shape.metadata = {
    ...(shape.metadata ?? {}),
    recallTape: true,
    revealed: nextRevealed,
  };
  return shape;
}

export function toggleRecallTapeShape(shape: Shape): boolean {
  const next = !isRecallTapeRevealed(shape);
  setRecallTapeRevealed(shape, next);
  return next;
}

export function setAllRecallTapeRevealed(shapes: readonly Shape[], revealed: boolean): number {
  const next = Boolean(revealed);
  let changed = 0;
  for (const shape of shapes) {
    if (!isRecallTapeShape(shape)) continue;
    if (isRecallTapeRevealed(shape) !== next) {
      setRecallTapeRevealed(shape, next);
      changed += 1;
    }
  }
  return changed;
}

function traceRoundedStrip(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(x, y, width, height, radius);
    return;
  }
  const r = Math.max(0, Math.min(radius, width / 2, height / 2));
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + width - r, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + r);
  ctx.lineTo(x + width, y + height - r);
  ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
  ctx.lineTo(x + r, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath?.();
}

export function renderRecallTape(
  ctx: CanvasRenderingContext2D,
  shape: Shape,
  fullDarkView = false,
): void {
  const x0 = Math.min(shape.x, shape.x + shape.width);
  const y0 = Math.min(shape.y, shape.y + shape.height);
  const w = Math.abs(shape.width);
  const h = Math.abs(shape.height);
  if (w <= 0 || h <= 0) return;

  const swatch = getRecallTapeSwatch(shape.metadata?.tapeColorId);
  const revealed = isRecallTapeRevealed(shape);
  const fill = fullDarkView ? swatch.darkFill : swatch.fill;
  const border = fullDarkView ? swatch.darkBorder : swatch.border;
  const stripe = fullDarkView ? 'rgba(255, 255, 255, 0.12)' : swatch.stripe;
  const baseAlpha = Math.max(0, Math.min(1, shape.opacity ?? 1));
  const radius = Math.min(2, w / 4, h / 4);

  ctx.save();

  if (shape.rotation) {
    const cx = x0 + w / 2;
    const cy = y0 + h / 2;
    ctx.translate(cx, cy);
    ctx.rotate((shape.rotation * Math.PI) / 180);
    ctx.translate(-cx, -cy);
  }

  if (revealed) {
    ctx.globalAlpha = baseAlpha * 0.14;
    ctx.fillStyle = fill;
    ctx.beginPath();
    traceRoundedStrip(ctx, x0, y0, w, h, radius);
    ctx.fill();

    ctx.globalAlpha = baseAlpha * 0.85;
    ctx.strokeStyle = border;
    ctx.lineWidth = 1.25;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.setLineDash?.([5, 4]);
    ctx.beginPath();
    traceRoundedStrip(ctx, x0 + 0.5, y0 + 0.5, Math.max(1, w - 1), Math.max(1, h - 1), radius);
    ctx.stroke();
  } else {
    ctx.globalAlpha = baseAlpha * 0.98;
    ctx.fillStyle = fill;
    ctx.beginPath();
    traceRoundedStrip(ctx, x0, y0, w, h, radius);
    ctx.fill();

    ctx.save();
    ctx.beginPath();
    traceRoundedStrip(ctx, x0, y0, w, h, radius);
    ctx.clip?.();
    ctx.strokeStyle = stripe;
    ctx.lineWidth = 1;
    ctx.setLineDash?.([]);
    ctx.beginPath();
    const step = 10;
    for (let d = -h; d < w + h; d += step) {
      ctx.moveTo(x0 + d, y0 + h);
      ctx.lineTo(x0 + d + h, y0);
    }
    ctx.stroke();
    ctx.restore();

    ctx.globalAlpha = baseAlpha * 0.98;
    ctx.strokeStyle = border;
    ctx.lineWidth = 1;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.setLineDash?.([]);
    ctx.beginPath();
    traceRoundedStrip(ctx, x0 + 0.5, y0 + 0.5, Math.max(1, w - 1), Math.max(1, h - 1), radius);
    ctx.stroke();

    if (w >= 36 && h >= 16) {
      const cx = x0 + w / 2;
      const cy = y0 + h / 2;
      ctx.globalAlpha = baseAlpha * 0.55;
      ctx.strokeStyle = border;
      ctx.lineWidth = 1.25;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(cx - 6, cy - 0.5);
      ctx.quadraticCurveTo(cx, cy + 3.2, cx + 6, cy - 0.5);
      ctx.moveTo(cx - 3.5, cy + 2.5);
      ctx.lineTo(cx + 3.5, cy - 2.5);
      ctx.stroke();
    }
  }

  ctx.restore();
}
