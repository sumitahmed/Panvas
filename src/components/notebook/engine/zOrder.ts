// ============================================
// Panvas — Unified Intra-Layer Z-Order & Z-Band Model
// ============================================
// Provides backward-compatible, persisted numeric zIndex ordering across
// images, strokes, shapes, and floating DOM text/sticky notes inside each
// PageLayer, plus minimal z-band partitioning so sticky notes naturally sit
// on top and can move freely behind or in front of screenshots/canvas items
// without allocating extra canvases when no canvas item sits above a DOM note.

import type {
  BoundingBox,
  ImageObject,
  NotebookObject,
  PageLayer,
  Shape,
  Stroke,
  TextObject,
} from './drawingTypes.ts';
import { DEFAULT_PAGE_LAYER_ID } from './drawingTypes.ts';
import type { ZOrderAction } from './mixedPlacement.ts';

export const DEFAULT_LEGACY_TYPE_RANK: Readonly<Record<string, number>> = {
  image: 0,
  stroke: 1,
  shape: 2,
  text: 3,
};

export type CanvasDrawableObject = ImageObject | Stroke | Shape;
export type UnifiedLayerObject = CanvasDrawableObject | TextObject;

export interface LayerZBand {
  bandIndex: number;
  /** band 0 uses the layer id directly; upper bands use `${layerId}::band:${bandIndex}`. */
  canvasKey: string;
  zIndex: number;
  objectIds: Set<string>;
}

export interface ComputedLayerZBands {
  layerId: string;
  layerBase: number;
  bands: LayerZBand[];
  objectBandKey: Map<string, string>;
  textZIndices: Map<string, number>;
  wetInkZIndex: number;
  signature: string;
}

export const LAYER_Z_STRIDE = 200;
export const LAYER_Z_BASE_OFFSET = 20;

export function layerBandCanvasKey(layerId: string, bandIndex: number): string {
  return bandIndex <= 0 ? layerId : `${layerId}::band:${bandIndex}`;
}

export function layerIdFromBandCanvasKey(canvasKey: string): string {
  const marker = canvasKey.indexOf('::band:');
  return marker === -1 ? canvasKey : canvasKey.slice(0, marker);
}

export function isFreeformZObject(obj: { type: string; metadata?: Record<string, any> }): boolean {
  return !(obj.type === 'text' && obj.metadata?.documentRole === 'body');
}

export function hasFiniteZIndex(obj: { zIndex?: number }): obj is { zIndex: number } {
  return typeof obj.zIndex === 'number' && Number.isFinite(obj.zIndex);
}

/** Deterministic comparator for intra-layer stacking order (ascending = back to front). */
export function compareZOrder(
  a: { type: string; zIndex?: number; createdAt?: number; id?: string },
  b: { type: string; zIndex?: number; createdAt?: number; id?: string },
  fallbackIndexA = 0,
  fallbackIndexB = 0,
): number {
  const aHas = hasFiniteZIndex(a);
  const bHas = hasFiniteZIndex(b);
  if (aHas && bHas) {
    if (a.zIndex !== b.zIndex) return a.zIndex - b.zIndex;
  } else if (aHas !== bHas) {
    // Legacy objects without explicit zIndex sit below explicitly z-indexed objects
    // so pasting/creating a new item on top of a legacy page always lands above it.
    return aHas ? 1 : -1;
  }
  const rankA = DEFAULT_LEGACY_TYPE_RANK[a.type] ?? 1;
  const rankB = DEFAULT_LEGACY_TYPE_RANK[b.type] ?? 1;
  if (rankA !== rankB) return rankA - rankB;
  if (fallbackIndexA !== fallbackIndexB) return fallbackIndexA - fallbackIndexB;
  const createdA = typeof a.createdAt === 'number' && Number.isFinite(a.createdAt) ? a.createdAt : 0;
  const createdB = typeof b.createdAt === 'number' && Number.isFinite(b.createdAt) ? b.createdAt : 0;
  if (createdA !== createdB) return createdA - createdB;
  return (a.id ?? '').localeCompare(b.id ?? '');
}

/** Assign contiguous integer zIndex values within each layer when missing, preserving legacy order. */
export function normalizeDrawingZOrder<T extends NotebookObject>(
  objects: readonly T[],
  layers?: readonly PageLayer[],
): T[] {
  const fallbackLayerId = layers?.some(l => l.id === DEFAULT_PAGE_LAYER_ID)
    ? DEFAULT_PAGE_LAYER_ID
    : (layers?.[0]?.id ?? DEFAULT_PAGE_LAYER_ID);

  const byLayer = new Map<string, Array<{ obj: T; index: number }>>();
  objects.forEach((obj, index) => {
    if (!isFreeformZObject(obj)) return;
    const lid = obj.layerId ?? fallbackLayerId;
    const bucket = byLayer.get(lid);
    if (bucket) bucket.push({ obj, index });
    else byLayer.set(lid, [{ obj, index }]);
  });

  for (const bucket of byLayer.values()) {
    const allHaveZ = bucket.every(entry => hasFiniteZIndex(entry.obj));
    if (allHaveZ) continue;
    bucket.sort((a, b) => compareZOrder(a.obj, b.obj, a.index, b.index));
    let nextZ = 1;
    for (const entry of bucket) {
      if (!hasFiniteZIndex(entry.obj)) {
        entry.obj.zIndex = nextZ++;
      } else if (entry.obj.zIndex < nextZ) {
        entry.obj.zIndex = nextZ++;
      } else {
        nextZ = entry.obj.zIndex + 1;
      }
    }
  }
  return objects as T[];
}

export function getNextLayerZIndex(
  objects: readonly { layerId?: string; zIndex?: number; type: string; metadata?: Record<string, any> }[],
  layerId: string,
  minFloor = 0,
): number {
  let maxZ = minFloor;
  let countOnLayer = 0;
  for (const obj of objects) {
    if (!isFreeformZObject(obj)) continue;
    if ((obj.layerId ?? DEFAULT_PAGE_LAYER_ID) !== layerId) continue;
    countOnLayer += 1;
    if (hasFiniteZIndex(obj) && obj.zIndex > maxZ) {
      maxZ = obj.zIndex;
    }
  }
  // If legacy unindexed objects exist on this layer, start strictly above their count.
  if (maxZ === minFloor && countOnLayer > 0) {
    maxZ = Math.max(maxZ, countOnLayer);
  }
  return maxZ + 1;
}

function boxesOverlap(a: BoundingBox | null | undefined, b: BoundingBox | null | undefined): boolean {
  if (!a || !b) return false;
  const ax1 = Math.min(a.x, a.x + a.width);
  const ax2 = Math.max(a.x, a.x + a.width);
  const ay1 = Math.min(a.y, a.y + a.height);
  const ay2 = Math.max(a.y, a.y + a.height);
  const bx1 = Math.min(b.x, b.x + b.width);
  const bx2 = Math.max(b.x, b.x + b.width);
  const by1 = Math.min(b.y, b.y + b.height);
  const by2 = Math.max(b.y, b.y + b.height);
  return ax1 < bx2 && ax2 > bx1 && ay1 < by2 && ay2 > by1;
}

function objectBounds(obj: UnifiedLayerObject): BoundingBox {
  if (obj.type === 'stroke') {
    if (!obj.points || obj.points.length === 0) return { x: 0, y: 0, width: 0, height: 0 };
    const pad = (obj.thickness || 2) / 2;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const p of obj.points) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
    return { x: minX - pad, y: minY - pad, width: maxX - minX + pad * 2, height: maxY - minY + pad * 2 };
  }
  const metaHeight = typeof (obj as any).metadata?.estimatedHeight === 'number' && Number.isFinite((obj as any).metadata.estimatedHeight)
    ? (obj as any).metadata.estimatedHeight
    : (obj.type === 'text' ? 180 : 0);
  return {
    x: obj.x ?? 0,
    y: obj.y ?? 0,
    width: obj.width || 0,
    height: obj.height ?? metaHeight,
  };
}

export interface ReorderUnifiedResult {
  changed: boolean;
  nextZById: Map<string, number>;
  orderedIdsByLayer: Map<string, string[]>;
}

/**
 * Reorder selected editable objects across ALL object types (images, strokes,
 * shapes, sticky notes, text boxes) within each owning PageLayer.
 * Never crosses a PageLayer boundary.
 *
 * For 'forward' / 'backward', if bounds are provided and an overlapping unselected
 * peer exists in that direction, the selected item jumps past non-overlapping
 * items so a single click visibly crosses the nearest overlapping object.
 */
export function reorderUnifiedLayerObjects(
  allObjects: readonly UnifiedLayerObject[],
  selectedEditableIds: ReadonlySet<string>,
  action: ZOrderAction,
  getBounds?: (obj: UnifiedLayerObject) => BoundingBox | null,
): ReorderUnifiedResult {
  const byLayer = new Map<string, Array<{ obj: UnifiedLayerObject; index: number }>>();
  allObjects.forEach((obj, index) => {
    if (!isFreeformZObject(obj)) return;
    const lid = obj.layerId ?? DEFAULT_PAGE_LAYER_ID;
    const bucket = byLayer.get(lid);
    if (bucket) bucket.push({ obj, index });
    else byLayer.set(lid, [{ obj, index }]);
  });

  const nextZById = new Map<string, number>();
  const orderedIdsByLayer = new Map<string, string[]>();
  let changed = false;

  for (const [layerId, bucket] of byLayer) {
    const sorted = [...bucket].sort((a, b) => compareZOrder(a.obj, b.obj, a.index, b.index)).map(entry => entry.obj);
    const hasSelected = sorted.some(obj => selectedEditableIds.has(obj.id));
    if (!hasSelected) {
      orderedIdsByLayer.set(layerId, sorted.map(obj => obj.id));
      sorted.forEach((obj, i) => nextZById.set(obj.id, hasFiniteZIndex(obj) ? obj.zIndex : i + 1));
      continue;
    }

    const beforeIds = sorted.map(obj => obj.id);
    const isSel = (obj: UnifiedLayerObject) => selectedEditableIds.has(obj.id);
    let reordered = [...sorted];

    if (action === 'front') {
      reordered = [...reordered.filter(obj => !isSel(obj)), ...reordered.filter(isSel)];
    } else if (action === 'back') {
      reordered = [...reordered.filter(isSel), ...reordered.filter(obj => !isSel(obj))];
    } else if (action === 'forward') {
      const movedSingle = getBounds && reordered.filter(isSel).length === 1;
      if (movedSingle) {
        const idx = reordered.findIndex(isSel);
        const selObj = reordered[idx];
        const selBounds = getBounds(selObj);
        let targetIdx = -1;
        for (let i = idx + 1; i < reordered.length; i += 1) {
          if (boxesOverlap(selBounds, getBounds(reordered[i]))) {
            targetIdx = i;
            break;
          }
        }
        if (targetIdx > idx) {
          reordered.splice(idx, 1);
          reordered.splice(targetIdx, 0, selObj);
        } else if (idx < reordered.length - 1) {
          [reordered[idx], reordered[idx + 1]] = [reordered[idx + 1], reordered[idx]];
        }
      } else {
        for (let i = reordered.length - 2; i >= 0; i -= 1) {
          if (isSel(reordered[i]) && !isSel(reordered[i + 1])) {
            [reordered[i], reordered[i + 1]] = [reordered[i + 1], reordered[i]];
          }
        }
      }
    } else {
      const movedSingle = getBounds && reordered.filter(isSel).length === 1;
      if (movedSingle) {
        const idx = reordered.findIndex(isSel);
        const selObj = reordered[idx];
        const selBounds = getBounds(selObj);
        let targetIdx = -1;
        for (let i = idx - 1; i >= 0; i -= 1) {
          if (boxesOverlap(selBounds, getBounds(reordered[i]))) {
            targetIdx = i;
            break;
          }
        }
        if (targetIdx >= 0 && targetIdx < idx) {
          reordered.splice(idx, 1);
          reordered.splice(targetIdx, 0, selObj);
        } else if (idx > 0) {
          [reordered[idx], reordered[idx - 1]] = [reordered[idx - 1], reordered[idx]];
        }
      } else {
        for (let i = 1; i < reordered.length; i += 1) {
          if (isSel(reordered[i]) && !isSel(reordered[i - 1])) {
            [reordered[i], reordered[i - 1]] = [reordered[i - 1], reordered[i]];
          }
        }
      }
    }

    const afterIds = reordered.map(obj => obj.id);
    if (afterIds.some((id, i) => id !== beforeIds[i])) {
      changed = true;
    }
    orderedIdsByLayer.set(layerId, afterIds);
    reordered.forEach((obj, i) => {
      const z = i + 1;
      nextZById.set(obj.id, z);
      if (obj.zIndex !== z) changed = true;
    });
  }

  return { changed, nextZById, orderedIdsByLayer };
}

/**
 * Partitions a single PageLayer's canvas objects (images, strokes, shapes) and
 * freeform DOM text/sticky note objects into minimal CSS z-index bands.
 *
 * Invariant:
 * - Band 0 ALWAYS exists (canvasKey = layerId) even when empty, so live drawing
 *   always has a base layer canvas without spawning extra canvases.
 * - When all DOM sticky notes sit on top of canvas objects (the default!), or
 *   when there are no sticky notes, ONLY band 0 is returned (0 extra VRAM!).
 * - When one or more canvas objects sit above a DOM sticky note, additional
 *   upper band(s) are emitted strictly between adjacent DOM text runs so the
 *   exact interleaved visual z-stack is preserved on screen.
 */
export function computeLayerZBands(
  layerId: string,
  layerOrder: number,
  canvasObjects: readonly CanvasDrawableObject[],
  domTextObjects: readonly TextObject[],
): ComputedLayerZBands {
  const layerBase = LAYER_Z_BASE_OFFSET + layerOrder * LAYER_Z_STRIDE;
  const freeformTexts = domTextObjects
    .filter(t => isFreeformZObject(t) && (t.layerId ?? DEFAULT_PAGE_LAYER_ID) === layerId)
    .map((obj, index) => ({ obj, index }))
    .sort((a, b) => compareZOrder(a.obj, b.obj, a.index, b.index))
    .map(entry => entry.obj);

  const layerCanvasItems = canvasObjects
    .filter(c => (c.layerId ?? DEFAULT_PAGE_LAYER_ID) === layerId)
    .map((obj, index) => ({ obj, index }))
    .sort((a, b) => compareZOrder(a.obj, b.obj, a.index, b.index))
    .map(entry => entry.obj);

  const objectBandKey = new Map<string, string>();
  const textZIndices = new Map<string, number>();

  if (freeformTexts.length === 0) {
    const ids = new Set<string>();
    for (const c of layerCanvasItems) {
      ids.add(c.id);
      objectBandKey.set(c.id, layerId);
    }
    const band0: LayerZBand = {
      bandIndex: 0,
      canvasKey: layerId,
      zIndex: layerBase + 1,
      objectIds: ids,
    };
    return {
      layerId,
      layerBase,
      bands: [band0],
      objectBandKey,
      textZIndices,
      wetInkZIndex: layerBase + 2,
      signature: `${layerId}:0`,
    };
  }

  // Merge all items in exact ascending unified z-order and group consecutive
  // canvas runs separated by DOM text/sticky objects.
  type Tagged =
    | { kind: 'canvas'; obj: CanvasDrawableObject; idx: number }
    | { kind: 'text'; obj: TextObject; idx: number };

  const merged: Tagged[] = [
    ...layerCanvasItems.map((obj, idx) => ({ kind: 'canvas' as const, obj, idx })),
    ...freeformTexts.map((obj, idx) => ({ kind: 'text' as const, obj, idx: layerCanvasItems.length + idx })),
  ].sort((a, b) => compareZOrder(a.obj, b.obj, a.idx, b.idx));

  const bands: LayerZBand[] = [
    { bandIndex: 0, canvasKey: layerId, zIndex: layerBase + 1, objectIds: new Set() },
  ];
  let currentBand = bands[0];
  let slot = 2;
  let pendingTexts: Array<{ id: string; bounds: BoundingBox }> = [];
  const sigParts: string[] = [`${layerId}`];

  for (const item of merged) {
    if (item.kind === 'canvas') {
      if (pendingTexts.length > 0) {
        const cBounds = objectBounds(item.obj);
        if (pendingTexts.some(t => boxesOverlap(cBounds, t.bounds))) {
          const nextBandIndex = bands.length;
          currentBand = {
            bandIndex: nextBandIndex,
            canvasKey: layerBandCanvasKey(layerId, nextBandIndex),
            zIndex: layerBase + slot,
            objectIds: new Set(),
          };
          slot += 1;
          bands.push(currentBand);
          pendingTexts = [];
        }
      }
      currentBand.objectIds.add(item.obj.id);
      objectBandKey.set(item.obj.id, currentBand.canvasKey);
    } else {
      const textZ = layerBase + slot;
      slot += 1;
      textZIndices.set(item.obj.id, textZ);
      pendingTexts.push({ id: item.obj.id, bounds: objectBounds(item.obj) });
      sigParts.push(`t:${item.obj.id}=${textZ}`);
    }
  }

  const wetInkZIndex = layerBase + slot + 1;
  for (const band of bands) {
    sigParts.push(`b:${band.bandIndex}=${band.zIndex}#${band.objectIds.size}`);
  }

  return {
    layerId,
    layerBase,
    bands,
    objectBandKey,
    textZIndices,
    wetInkZIndex,
    signature: sigParts.join('|'),
  };
}

/** Deterministic scene order/geometry signature for invalidation checks. */
export function buildObjectsRenderSignature(objects: readonly NotebookObject[] | null | undefined): string {
  if (!objects || objects.length === 0) return '0';
  let h = 2166136261;
  const mix = (n: number) => {
    h ^= Math.trunc(n * 100) | 0;
    h = Math.imul(h, 16777619) >>> 0;
  };
  const mixStr = (s: string) => {
    for (let i = 0; i < s.length; i += 1) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
  };
  mix(objects.length);
  for (let i = 0; i < objects.length; i += 1) {
    const obj = objects[i];
    mixStr(obj.id);
    mixStr(obj.layerId ?? '');
    mix(hasFiniteZIndex(obj) ? obj.zIndex : -1);
    if (obj.type !== 'stroke') {
      mix(obj.x ?? 0);
      mix(obj.y ?? 0);
      mix(obj.width ?? 0);
      mix(obj.height ?? 0);
      mix((obj as any).rotation ?? 0);
      mix((obj as any).opacity ?? 1);
    }
  }
  return `${objects.length}:${h.toString(16)}`;
}
