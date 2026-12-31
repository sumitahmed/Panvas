import { buildInkFamilyGeometry, inkSampleWidths } from './inkFamilyGeometry.ts';
import type { InkFamily } from './drawingTypes.ts';
// ============================================
// Panvas — Drawing Engine
// ============================================
// Renders strokes onto an HTML5 Canvas.
// No React dependency — pure TypeScript class.

import type { Stroke, StrokePoint, Shape, ImageObject, TextObject, DrawingToolId, StrokePattern, DrawingData } from './drawingTypes.ts';
import { DEFAULT_PAGE_LAYER_ID } from './drawingTypes.ts';
import type { TextManager } from './TextManager.ts';
import {
  buildObjectsRenderSignature,
  compareZOrder,
  computeLayerZBands,
  type CanvasDrawableObject,
  type ComputedLayerZBands,
} from './zOrder.ts';

/**
 * A 3 ms JS budget is not a GPU budget: once paths are warm a slice can record
 * hundreds of strokes, and rasterizing that batch blocks the renderer main
 * thread for 40-100 ms. Bound each preview slice by stroke count as well.
 */
const MAX_PREVIEW_STROKES_PER_SLICE = 160;
const MAX_PREVIEW_SLICE_BUDGET_MS = 6;
import { MAX_ACTIVE_CANVAS_PIXELS, resolveDeviceCanvasPixelBudget, ViewportManager } from './ViewportManager.ts';
import { ShapeManager } from './ShapeManager.ts';
import type { ImageManager } from './ImageManager.ts';
import { SelectionEngine } from './SelectionEngine.ts';
import { getPencilRenderPoint, getStrokeRenderHalfWidth } from './strokeGeometry.ts';
import { traceInkClip, strokeRegion, eraserCapsule, regionIntersects } from './inkRegion.ts';
import { LayerManager } from './LayerManager.ts';
import { RulerManager } from './RulerManager.ts';
import { LaserManager } from './LaserManager.ts';
import { buildStrokePatternGeometry } from './strokePatternGeometry.ts';
import { gate0Profiler } from '../../../dev/gate0Profiler.ts';
import { boundsOverlap, eraseBounds, eraseBoundsWithHalfWidth, type EraseBounds } from './capsuleErase.ts';
import { StrokeSpatialIndex, intersectBounds, isEmptyBounds, objectIntersectsBounds } from './strokeSpatialIndex.ts';
import { PenGeometry, type InkBounds } from './penGeometry.ts';
import { WetInkSurface } from './WetInkSurface.ts';
import { invalidateStrokeSnapshot as invalidateCachedStrokeSnapshot, primeStrokeSnapshot as primeCachedStrokeSnapshot } from './cloneStrokeSnapshot.ts';
import type { HandwritingTrace } from '../../../dev/handwritingTrace.ts';
import { fullDarkInkColor } from '../../../lib/fullDarkView.ts';

type InkPathEntry = {
  key: string;
  path: Path2D;
  x: number;
  y: number;
  length: number;
  firstX: number;
  firstY: number;
  firstPressure?: number;
  firstT?: number;
  lastX: number;
  lastY: number;
  lastPressure?: number;
  lastT?: number;
};

type StrokeMetricsEntry = {
  key: string;
  firstX: number;
  firstY: number;
  lastX: number;
  lastY: number;
  length: number;
  bounds: EraseBounds;
  halfWidth: number;
  pointBounds: { x: number; y: number; width: number; height: number };
};

// Committed numeric samples are immutable between explicit selection/undo
// invalidations. Page handoffs clone stroke headers but preserve the sample
// array, so key process-wide geometry by that array rather than by the header
// identity. Weak keys let entries die with the page cache instead of retaining
// evicted pages.
const sharedInkPaths = new WeakMap<StrokePoint[], InkPathEntry>();
const sharedStrokeMetrics = new WeakMap<StrokePoint[], StrokeMetricsEntry>();

export class DrawingEngine {
  private strokes: Stroke[] = [];
  private strokeMap = new Map<string, Stroke>();
  private ctx: CanvasRenderingContext2D | null = null;
  private viewport: ViewportManager;
  private shapeManager: ShapeManager;
  private imageManager: ImageManager;
  private textManager?: TextManager;
  private staticTexts: readonly TextObject[] = [];
  private zIndexAllocator?: (layerId?: string) => number;
  private bandSignatureListener?: () => void;
  private lastBandSignature = '';
  private selectionEngine?: SelectionEngine;
  private canvas: HTMLCanvasElement | null = null;
  private layerManager: LayerManager;
  private rulerManager: RulerManager;
  private laserManager: LaserManager;
  private laserCanvas: HTMLCanvasElement | null = null;
  private laserContext: CanvasRenderingContext2D | null = null;
  private _scaleMultiplier = 1;
  private canvasCssWidth = 0;
  private canvasCssHeight = 0;
  private useLayerPresentationOnly = false;
  private pendingLayerRedraw = false;
  private layerRedrawMicrotask = false;
  private configuredWidth = 0;
  private configuredHeight = 0;
  private configuredOriginX = 0;
  private configuredOriginY = 0;
  private layerCanvases = new Map<string, CanvasRenderingContext2D>();
  /** Identity of the scene payload whose pixels currently live on this surface. */
  private renderedSurfaceKey: unknown = null;
  /** Content identities used to match equivalent data snapshots without relying on wrapper identity. */
  private renderedSurfaceObjects: unknown = null;
  private renderedSurfaceLayers: unknown = null;
  private renderedSurfaceActiveLayerId: unknown = null;
  private renderedSurfaceVersion: unknown = null;
  private renderedSurfaceRevision: unknown = null;
  private renderedSurfaceSignature = '';
  private renderedSurfaceOriginX = 0;
  private renderedSurfaceOriginY = 0;
  private renderedSurfaceCssWidth = 0;
  private renderedSurfaceCssHeight = 0;
  private pendingPaintKey: unknown = null;
  private pendingPaintObjects: unknown = null;
  private pendingPaintRevision: unknown = null;
  private pendingPaintSignature = '';
  private pendingPaintOriginX = 0;
  private pendingPaintOriginY = 0;
  private pendingPaintCssWidth = 0;
  private pendingPaintCssHeight = 0;
  /** Page-owned static previews coalesce every setup redraw into one microtask. */
  private coalesceRedraws = false;
  private redrawScheduled = false;
  private redrawCompletion: (() => void) | null = null;
  private progressivePaintFrame: number | null = null;
  private progressivePaintTimer: ReturnType<typeof setTimeout> | null = null;
  private progressivePaintToken = 0;
  private progressivePaintRestart = false;
  /** Pixels prepared by a page-owned preview for adoption at the next mount. */
  private pendingSurfaceSource: DrawingEngine | null = null;
  private pendingSurfaceKey: unknown = null;
  /** Listeners waiting for this engine to finish (or lose) a painted surface. */
  private surfaceChangeListeners = new Set<(current: boolean) => void>();
  /** A mount waiting for its prepared preview to finish painting. */
  private deferredSurfaceReady: ((adopted: boolean) => void) | null = null;
  private deferredSurfaceUnsubscribe: (() => void) | null = null;
  private deferredSurfaceTimer: ReturnType<typeof setTimeout> | null = null;
  private liveSnapshotCanvas: HTMLCanvasElement | null = null;
  private lastLegacyDirtyRect: { left: number; top: number; right: number; bottom: number } | null = null;
  private isLiveDrawing = false;
  private wetInk: WetInkSurface | null = null;
  private spareWetInk: WetInkSurface | null = null;
  private spareWetInkTimer: ReturnType<typeof setTimeout> | null = null;
  private liveFrame: number | null = null;
  private pendingInk: Stroke | null = null;
  private pendingLiveRevisionFrom = Infinity;
  private pendingPredictedPoints: readonly StrokePoint[] | undefined = undefined;
  private lastLiveInk: Stroke | null = null;
  private readonly liveStrokeScratch: Stroke = {
    id: '__live__',
    type: 'stroke',
    points: [],
    tool: 'pen',
    color: '#000000',
    thickness: 2,
    opacity: 1,
    pattern: 'solid',
    centerline: 'polyline',
    createdAt: 0,
  };
  private readonly displayStrokeScratch: Stroke = {
    id: '__live__',
    type: 'stroke',
    points: [],
    tool: 'pen',
    color: '#000000',
    thickness: 2,
    opacity: 1,
    pattern: 'solid',
    centerline: 'polyline',
    createdAt: 0,
  };
  private livePreviewShape: Shape | null = null;
  private liveTrace: HandwritingTrace | null = null;
  private frameQueuedAt = 0;
  private lastFrameAt = 0;
  private fullDarkView = false;
  private selectionBackingCanvases = new Map<HTMLCanvasElement, HTMLCanvasElement>();
  private isSelectionDragging = false;
  private selectionBackingReady = false;
  private selectionExcludeIds = new Set<string>();
  private lassoBackingCanvas: HTMLCanvasElement | null = null;
  private isLassoActive = false;
  private spatialIndex = new StrokeSpatialIndex(stroke => this.getCachedEraseBounds(stroke));
  private retainedOffscreen = false;
  private canvasWasConnected = false;
  private overviewCanvas: HTMLCanvasElement | null = null;
  private overviewPageWidth = 0;
  private overviewPageHeight = 0;
  private overviewSyncFrame: number | null = null;
  private overviewSyncTimer: ReturnType<typeof setTimeout> | null = null;

  private isSurfaceDetached(): boolean {
    return this.retainedOffscreen || (this.canvasWasConnected && !this.canvas?.isConnected);
  }

  /**
   * Mark this engine as retained only off-screen for pixel adoption.
   * Stops any queued/progressive paints and prevents detached layer-canvas
   * cleanup from triggering stray redraws on unmounted DOM surfaces.
   */
  setRetainedOffscreen(retained: boolean): void {
    this.retainedOffscreen = retained;
    if (retained) {
      this.cancelPaint();
      this.pendingLayerRedraw = false;
      this.releaseSpareWetInk();
      this.releasePencilSurface();
    }
  }

  setTextManager(textManager?: TextManager): void {
    this.textManager = textManager;
  }

  setStaticTexts(texts: readonly TextObject[]): void {
    this.staticTexts = texts;
  }

  setZIndexAllocator(allocator?: (layerId?: string) => number): void {
    this.zIndexAllocator = allocator;
  }

  onBandLayoutChange(listener?: () => void): void {
    this.bandSignatureListener = listener;
  }

  private getTextsForBands(): readonly TextObject[] {
    return this.textManager ? this.textManager.getTexts() : this.staticTexts;
  }

  private collectLayerCanvasObjects(layerId: string): CanvasDrawableObject[] {
    const items: CanvasDrawableObject[] = [];
    for (const img of this.imageManager.getImages()) {
      if ((img.layerId ?? DEFAULT_PAGE_LAYER_ID) === layerId) items.push(img);
    }
    for (const stroke of this.strokes) {
      if ((stroke.layerId ?? DEFAULT_PAGE_LAYER_ID) === layerId) items.push(stroke);
    }
    for (const shape of this.shapeManager.getShapes()) {
      if ((shape.layerId ?? DEFAULT_PAGE_LAYER_ID) === layerId) items.push(shape);
    }
    return items;
  }

  getLayerZBands(layerId: string, layerOrder: number, canvasObjects?: readonly CanvasDrawableObject[]): ComputedLayerZBands {
    return computeLayerZBands(
      layerId,
      layerOrder,
      canvasObjects ?? this.collectLayerCanvasObjects(layerId),
      this.getTextsForBands(),
    );
  }

  getCombinedBandSignature(): string {
    const layers = this.layerManager.getLayers();
    return layers.filter(l => l.visible).map((l, order) => this.getLayerZBands(l.id, order).signature).join(';;');
  }

  private notifyIfBandLayoutChanged(signature: string): void {
    if (signature !== this.lastBandSignature) {
      this.lastBandSignature = signature;
      this.bandSignatureListener?.();
    }
  }

  private getBandCtx(layerId: string, bandKey: string): CanvasRenderingContext2D | null {
    return this.layerCanvases.get(bandKey) ?? this.layerCanvases.get(layerId) ?? this.ctx;
  }

  private getTopBandSurfaceForLayer(layerId: string): { ctx: CanvasRenderingContext2D; wetInkZIndex: number } | null {
    const layers = this.layerManager.getLayers();
    const order = Math.max(0, layers.findIndex(l => l.id === layerId));
    const computed = this.getLayerZBands(layerId, order);
    for (let i = computed.bands.length - 1; i >= 0; i -= 1) {
      const ctx = this.layerCanvases.get(computed.bands[i].canvasKey);
      if (ctx) return { ctx, wetInkZIndex: computed.wetInkZIndex };
    }
    const fallback = this.layerCanvases.get(layerId) ?? this.ctx;
    return fallback ? { ctx: fallback, wetInkZIndex: computed.wetInkZIndex } : null;
  }

  releaseSelectionBackings(): void {
    for (const backing of this.selectionBackingCanvases.values()) {
      backing.width = 0;
      backing.height = 0;
    }
    this.selectionBackingCanvases.clear();
    this.selectionBackingReady = false;
  }

  releaseLassoBacking(): void {
    if (this.lassoBackingCanvas) {
      this.lassoBackingCanvas.width = 0;
      this.lassoBackingCanvas.height = 0;
      this.lassoBackingCanvas = null;
    }
    this.isLassoActive = false;
  }

  releasePencilSurface(): void {
    if (this.pencilSurface) {
      this.pencilSurface.width = 0;
      this.pencilSurface.height = 0;
      this.pencilSurface = undefined;
    }
  }

  releaseSelectionSurfaces(): void {
    this.releaseSelectionBackings();
    this.releaseLassoBacking();
  }

  queryStrokesInBounds(bounds: EraseBounds): readonly Stroke[] {
    return this.spatialIndex.query(bounds, this.strokes).strokes;
  }

  destroy(): void {
    this.setOverviewCanvas(null, 0, 0);
    this.detachCanvas(true);
    this.spatialIndex.reset();
    this.surfaceChangeListeners.clear();
    this.retainedInkPaths.clear();
    this.retainedStrokeMetrics.clear();
  }

  private cancelOverviewSync(): void {
    if (this.overviewSyncTimer !== null) {
      clearTimeout(this.overviewSyncTimer);
      this.overviewSyncTimer = null;
    }
    if (this.overviewSyncFrame !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.overviewSyncFrame);
      this.overviewSyncFrame = null;
    }
  }

  setOverviewCanvas(canvas: HTMLCanvasElement | null, pageWidth: number, pageHeight: number): void {
    this.cancelOverviewSync();
    if (!canvas) {
      if (this.overviewCanvas) {
        this.overviewCanvas.width = 0;
        this.overviewCanvas.height = 0;
      }
      this.overviewCanvas = null;
      this.overviewPageWidth = 0;
      this.overviewPageHeight = 0;
      return;
    }
    this.overviewCanvas = canvas;
    this.overviewPageWidth = pageWidth;
    this.overviewPageHeight = pageHeight;
    this.paintOverviewCanvas(canvas, pageWidth, pageHeight);
  }

  paintOverviewCanvas(canvas: HTMLCanvasElement, pageWidth: number, pageHeight: number): void {
    if (!canvas || pageWidth <= 0 || pageHeight <= 0) return;
    const MAX_OVERVIEW_PIXELS = 2_000_000;
    const area = Math.max(1, pageWidth * pageHeight);
    const scale = Math.min(1, Math.sqrt(MAX_OVERVIEW_PIXELS / area));
    const targetW = Math.max(1, Math.round(pageWidth * scale));
    const targetH = Math.max(1, Math.round(pageHeight * scale));
    if (canvas.width !== targetW) canvas.width = targetW;
    if (canvas.height !== targetH) canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, targetW, targetH);
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    this.viewport.applyFullPageTransform(ctx);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'medium';
    for (const layer of this.layerManager.getLayers()) {
      if (!layer.visible) continue;
      const ordered = this.collectLayerCanvasObjects(layer.id)
        .map((obj, index) => ({ obj, index }))
        .sort((a, b) => compareZOrder(a.obj, b.obj, a.index, b.index));
      for (const { obj } of ordered) {
        if (obj.type === 'image') this.imageManager.renderImage(ctx, obj);
        else if (obj.type === 'stroke') this.renderStroke(ctx, obj);
        else this.shapeManager.renderShape(ctx, obj);
      }
    }
    ctx.restore();
  }

  scheduleOverviewSync(): void {
    if (!this.overviewCanvas || this.isSelectionDragging) return;
    this.cancelOverviewSync();
    const runSync = () => {
      this.overviewSyncTimer = null;
      if (!this.overviewCanvas || this.isSelectionDragging || this.isLiveDrawing) return;
      if (typeof requestAnimationFrame !== 'function') {
        this.paintOverviewCanvas(this.overviewCanvas, this.overviewPageWidth, this.overviewPageHeight);
        return;
      }
      this.overviewSyncFrame = requestAnimationFrame(() => {
        this.overviewSyncFrame = null;
        if (!this.overviewCanvas || this.isSelectionDragging || this.isLiveDrawing) return;
        this.paintOverviewCanvas(this.overviewCanvas, this.overviewPageWidth, this.overviewPageHeight);
      });
    };
    this.overviewSyncTimer = setTimeout(runSync, 250);
  }

  private selectionSurfaces(): Array<{ layerId: string; bandKey: string; ctx: CanvasRenderingContext2D; canvas: HTMLCanvasElement }> {
    const surfaces: Array<{ layerId: string; bandKey: string; ctx: CanvasRenderingContext2D; canvas: HTMLCanvasElement }> = [];
    const layers = this.layerManager.getLayers();
    for (let order = 0; order < layers.length; order += 1) {
      const layer = layers[order];
      const bands = this.getLayerZBands(layer.id, order).bands;
      const seenKeys = new Set<string>();
      for (const band of bands) {
        const ctx = this.layerCanvases.get(band.canvasKey);
        if (ctx) {
          seenKeys.add(band.canvasKey);
          surfaces.push({ layerId: layer.id, bandKey: band.canvasKey, ctx, canvas: ctx.canvas });
        }
      }
      if (seenKeys.size === 0) {
        const ctx = this.layerCanvases.get(layer.id);
        if (ctx) surfaces.push({ layerId: layer.id, bandKey: layer.id, ctx, canvas: ctx.canvas });
      }
    }
    if (surfaces.length === 0 && this.ctx && this.canvas) {
      const lid = this.layerManager.getActiveLayerId();
      surfaces.push({ layerId: lid, bandKey: lid, ctx: this.ctx, canvas: this.canvas });
    }
    return surfaces;
  }

  private selectionBackingFor(canvas: HTMLCanvasElement): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
    let backing = this.selectionBackingCanvases.get(canvas);
    if (!backing) {
      backing = document.createElement('canvas');
      this.selectionBackingCanvases.set(canvas, backing);
    }
    if (backing.width !== canvas.width || backing.height !== canvas.height) {
      backing.width = canvas.width;
      backing.height = canvas.height;
    }
    const ctx = backing.getContext('2d');
    return ctx ? { canvas: backing, ctx } : null;
  }

  /**
   * Allocate and prime the selection snapshot surfaces outside the pointerdown
   * task. The first backing-canvas allocation plus GPU copy can delay the first
   * drag frame by tens of milliseconds; later drags reuse them.
   */
  warmSelectionBacking(): void {
    if (!this.canvas || !this.ctx || typeof document === 'undefined') return;
    for (const surface of this.selectionSurfaces()) {
      const backing = this.selectionBackingFor(surface.canvas);
      if (!backing) continue;
      backing.ctx.resetTransform();
      backing.ctx.clearRect(0, 0, backing.canvas.width, backing.canvas.height);
      backing.ctx.drawImage(surface.canvas, 0, 0);
    }
  }

  beginSelectionDrag(selectedElements: { id: string; type: string }[]): void {
    if (!this.canvas || !this.ctx || typeof document === 'undefined') return;
    this.isSelectionDragging = true;
    this.selectionBackingReady = false;
    this.selectionExcludeIds = new Set(selectedElements.map(e => e.id));
    for (const el of selectedElements) {
      if (el.type === 'stroke') {
        const stroke = this.getStrokeById(el.id);
        if (stroke) {
          const path = this.inkPaths.get(stroke) ?? this.retainedInkPaths.get(stroke.id);
          if (path) this.retainedInkPaths.set(stroke.id, path);
        }
      }
    }
  }

  private rotatedBoxBounds(
    x: number,
    y: number,
    width: number,
    height: number,
    rotationDeg = 0,
    pad = 0,
  ): EraseBounds {
    const x1 = Math.min(x, x + width);
    const x2 = Math.max(x, x + width);
    const y1 = Math.min(y, y + height);
    const y2 = Math.max(y, y + height);
    if (!rotationDeg) {
      return { left: x1 - pad, top: y1 - pad, right: x2 + pad, bottom: y2 + pad };
    }
    const cx = (x1 + x2) / 2;
    const cy = (y1 + y2) / 2;
    const angle = (rotationDeg * Math.PI) / 180;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
    for (const [px, py] of [[x1 - pad, y1 - pad], [x2 + pad, y1 - pad], [x2 + pad, y2 + pad], [x1 - pad, y2 + pad]]) {
      const dx = px - cx, dy = py - cy;
      const rx = cx + dx * cos - dy * sin;
      const ry = cy + dx * sin + dy * cos;
      if (rx < left) left = rx;
      if (rx > right) right = rx;
      if (ry < top) top = ry;
      if (ry > bottom) bottom = ry;
    }
    return { left, top, right, bottom };
  }

  /**
   * Build the drag snapshots on the first paint frame. Doing this in the
   * pointerdown task made a 1,200-stroke page block the event handler for a
   * full frame; the gesture state is already usable before the first move.
   */
  private prepareSelectionBacking(): void {
    if (!this.canvas || !this.ctx || typeof document === 'undefined') return;
    const surfaces = this.selectionSurfaces();
    if (surfaces.length === 0) return;

    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const expand = (b: EraseBounds) => {
      if (b.left < minX) minX = b.left;
      if (b.right > maxX) maxX = b.right;
      if (b.top < minY) minY = b.top;
      if (b.bottom > maxY) maxY = b.bottom;
    };
    const selectionDamage = this.selectionEngine?.getSelectionDamage?.();
    if (selectionDamage) expand(selectionDamage);

    for (const id of this.selectionExcludeIds) {
      const origBox = this.selectionEngine?.getOriginalElementBox?.(id);
      if (origBox) {
        const origPos = this.selectionEngine?.getOriginalPosition?.(id);
        const origRot = origPos && typeof origPos === 'object' && !Array.isArray(origPos) ? (origPos.rotation ?? 0) : 0;
        expand(this.rotatedBoxBounds(origBox.x, origBox.y, origBox.width, origBox.height ?? 0, origRot, 8));
      }
      const s = this.getStrokeById(id);
      if (s) {
        expand(this.getCachedEraseBounds(s));
        continue;
      }
      const shape = this.shapeManager.getShape(id);
      if (shape) {
        expand(this.rotatedBoxBounds(shape.x, shape.y, shape.width, shape.height, shape.rotation, (shape.strokeWidth || 2) / 2 + 2));
        continue;
      }
      const img = this.imageManager.getImage(id);
      if (img) {
        expand(this.rotatedBoxBounds(img.x, img.y, img.width, img.height ?? 0, img.rotation || 0, 2));
      }
    }

    this.selectionBackingReady = true;
    if (!Number.isFinite(minX) || !Number.isFinite(minY)) {
      for (const surface of surfaces) {
        const backing = this.selectionBackingFor(surface.canvas);
        if (!backing) continue;
        backing.ctx.resetTransform();
        backing.ctx.clearRect(0, 0, backing.canvas.width, backing.canvas.height);
        backing.ctx.drawImage(surface.canvas, 0, 0);
      }
      return;
    }

    const scale = this.viewport.getState().scale;
    const padding = Math.max(48, 48 / Math.max(0.05, scale));
    const damage: EraseBounds = {
      left: minX - padding,
      top: minY - padding,
      right: maxX + padding,
      bottom: maxY + padding,
    };

    for (const surface of surfaces) {
      const backing = this.selectionBackingFor(surface.canvas);
      if (!backing) continue;
      const snapCtx = backing.ctx;
      const baseTransform = surface.ctx.getTransform();

      snapCtx.resetTransform();
      snapCtx.clearRect(0, 0, backing.canvas.width, backing.canvas.height);
      snapCtx.drawImage(surface.canvas, 0, 0);

      snapCtx.save();
      snapCtx.setTransform(baseTransform);
      this.viewport.applyTransform(snapCtx);
      const transform = snapCtx.getTransform();

      const corners = [
        [damage.left, damage.top],
        [damage.right, damage.top],
        [damage.right, damage.bottom],
        [damage.left, damage.bottom],
      ].map(([x, y]) => ({
        x: transform.a * x + transform.c * y + transform.e,
        y: transform.b * x + transform.d * y + transform.f,
      }));
      const left = Math.max(0, Math.floor(Math.min(...corners.map(p => p.x)) - 2));
      const top = Math.max(0, Math.floor(Math.min(...corners.map(p => p.y)) - 2));
      const right = Math.min(backing.canvas.width, Math.ceil(Math.max(...corners.map(p => p.x)) + 2));
      const bottom = Math.min(backing.canvas.height, Math.ceil(Math.max(...corners.map(p => p.y)) + 2));

      snapCtx.resetTransform();
      if (right > left && bottom > top) {
        snapCtx.clearRect(left, top, right - left, bottom - top);
        snapCtx.beginPath();
        snapCtx.rect(left, top, right - left, bottom - top);
        snapCtx.clip();

        snapCtx.setTransform(baseTransform);
        this.viewport.applyTransform(snapCtx);

        const layerOrder = Math.max(0, this.layerManager.getLayers().findIndex(l => l.id === surface.layerId));
        const bandInfo = this.getLayerZBands(surface.layerId, layerOrder);
        const damageStrokeIds = new Set(this.spatialIndex.query(damage, this.strokes).strokes.map(s => s.id));
        const surfaceItems: Array<{ obj: CanvasDrawableObject; index: number }> = [];
        let index = 0;
        for (const img of this.imageManager.getImages()) {
          if ((img.layerId ?? DEFAULT_PAGE_LAYER_ID) !== surface.layerId) continue;
          const objBand = bandInfo.objectBandKey.get(img.id) ?? surface.layerId;
          if (objBand !== surface.bandKey && this.layerCanvases.has(objBand)) continue;
          surfaceItems.push({ obj: img, index: index++ });
        }
        for (const stroke of this.strokes) {
          if ((stroke.layerId ?? DEFAULT_PAGE_LAYER_ID) !== surface.layerId) continue;
          const objBand = bandInfo.objectBandKey.get(stroke.id) ?? surface.layerId;
          if (objBand !== surface.bandKey && this.layerCanvases.has(objBand)) continue;
          surfaceItems.push({ obj: stroke, index: index++ });
        }
        for (const shape of this.shapeManager.getShapes()) {
          if ((shape.layerId ?? DEFAULT_PAGE_LAYER_ID) !== surface.layerId) continue;
          const objBand = bandInfo.objectBandKey.get(shape.id) ?? surface.layerId;
          if (objBand !== surface.bandKey && this.layerCanvases.has(objBand)) continue;
          surfaceItems.push({ obj: shape, index: index++ });
        }
        surfaceItems.sort((a, b) => compareZOrder(a.obj, b.obj, a.index, b.index));
        for (const { obj } of surfaceItems) {
          if (this.selectionExcludeIds.has(obj.id)) continue;
          if (obj.type === 'image') {
            if (!boundsOverlap(damage, this.rotatedBoxBounds(obj.x, obj.y, obj.width, obj.height ?? 0, obj.rotation || 0, 2))) continue;
            this.imageManager.renderImage(snapCtx, obj);
          } else if (obj.type === 'stroke') {
            if (!damageStrokeIds.has(obj.id) && !boundsOverlap(damage, this.getCachedEraseBounds(obj))) continue;
            this.renderStroke(snapCtx, obj);
          } else {
            if (!boundsOverlap(damage, this.rotatedBoxBounds(obj.x, obj.y, obj.width, obj.height, obj.rotation, (obj.strokeWidth || 2) / 2 + 2))) continue;
            this.shapeManager.renderShape(snapCtx, obj);
          }
        }
      }
      snapCtx.restore();
    }
  }

  isSelectionDragActive(): boolean {
    return this.isSelectionDragging;
  }

  endSelectionDrag(): void {
    this.isSelectionDragging = false;
    this.selectionExcludeIds.clear();
    this.releaseSelectionBackings();
    this.scheduleOverviewSync();
  }

  private renderSceneToContext(targetCtx: CanvasRenderingContext2D, excludeIds?: Set<string>): void {
    const windowBounds = this.viewport.getRenderWindowBounds();
    if (windowBounds && isEmptyBounds(windowBounds)) return;
    targetCtx.save();
    this.viewport.applyTransform(targetCtx);
    targetCtx.imageSmoothingEnabled = true;
    targetCtx.imageSmoothingQuality = 'high';
    const strokeQuery = this.spatialIndex.query(windowBounds, this.strokes);
    for (const layer of this.layerManager.getLayers()) {
      if (!layer.visible) continue;
      const ordered = this.collectLayerCanvasObjects(layer.id)
        .map((obj, index) => ({ obj, index }))
        .sort((a, b) => compareZOrder(a.obj, b.obj, a.index, b.index));
      const strokeSet = new Set(strokeQuery.strokes.map(s => s.id));
      for (const { obj } of ordered) {
        if (excludeIds && excludeIds.has(obj.id)) continue;
        if (obj.type === 'image') {
          if (!this.viewport.intersectsRenderWindow(obj)) continue;
          if (windowBounds && !objectIntersectsBounds(obj, windowBounds)) continue;
          this.imageManager.renderImage(targetCtx, obj);
        } else if (obj.type === 'stroke') {
          if (!strokeSet.has(obj.id)) continue;
          if (!strokeQuery.exactFilterApplied && windowBounds && !boundsOverlap(windowBounds, this.getCachedEraseBounds(obj))) continue;
          this.renderStroke(targetCtx, obj);
        } else {
          if (!this.viewport.intersectsRenderWindow(obj)) continue;
          if (windowBounds && !objectIntersectsBounds(obj, windowBounds)) continue;
          this.shapeManager.renderShape(targetCtx, obj);
        }
      }
    }
    targetCtx.restore();
  }

  setFullDarkView(enabled: boolean): void {
    if (enabled === this.fullDarkView) return;
    this.fullDarkView = enabled;
    this.invalidateRenderedSurface();
    this.shapeManager.setFullDarkView(enabled);
    this.requestRedraw();
    this.scheduleOverviewSync();
  }

  private displayStroke(stroke: Stroke): Stroke {
    if (!this.fullDarkView) return stroke;
    const mappedColor = fullDarkInkColor(stroke.color);
    if (mappedColor === stroke.color) return stroke;
    this.displayStrokeScratch.id = stroke.id;
    this.displayStrokeScratch.points = stroke.points;
    this.displayStrokeScratch.tool = stroke.tool;
    this.displayStrokeScratch.color = mappedColor;
    this.displayStrokeScratch.thickness = stroke.thickness;
    this.displayStrokeScratch.opacity = stroke.opacity;
    this.displayStrokeScratch.pattern = stroke.pattern;
    this.displayStrokeScratch.inkFamily = stroke.inkFamily;
    this.displayStrokeScratch.centerline = stroke.centerline;
    this.displayStrokeScratch.createdAt = stroke.createdAt;
    this.displayStrokeScratch.layerId = stroke.layerId;
    return this.displayStrokeScratch;
  }

  setUseLayerPresentationOnly(enabled: boolean): void {
    this.useLayerPresentationOnly = enabled;
  }

  getActiveLayerCanvasElement(): HTMLCanvasElement | null {
    return (
      this.layerCanvases.get(this.layerManager.getActiveLayerId())?.canvas
      ?? this.layerCanvases.values().next().value?.canvas
      ?? this.canvas
    );
  }

  private configureBaseCanvas(canvas: HTMLCanvasElement, cssWidth: number, cssHeight: number): CanvasRenderingContext2D | null {
    if (this.useLayerPresentationOnly) {
      if (canvas.width !== 1 || canvas.height !== 1) {
        canvas.width = 1;
        canvas.height = 1;
      }
      const cssWidthStr = `${cssWidth}px`;
      const cssHeightStr = `${cssHeight}px`;
      if (canvas.style.width !== cssWidthStr) canvas.style.width = cssWidthStr;
      if (canvas.style.height !== cssHeightStr) canvas.style.height = cssHeightStr;
      return canvas.getContext('2d');
    }
    return this.viewport.configureCanvas(canvas, cssWidth, cssHeight, this._scaleMultiplier);
  }

  private hasProgressivePaintInFlight(): boolean {
    return this.progressivePaintFrame !== null || this.progressivePaintTimer !== null;
  }

  private scheduleDeferredLayerRedraw(): void {
    if (this.layerRedrawMicrotask || !this.canvas || this.isSurfaceDetached()) return;
    this.layerRedrawMicrotask = true;
    queueMicrotask(() => {
      this.layerRedrawMicrotask = false;
      if (!this.pendingLayerRedraw || this.isSurfaceDetached() || !this.canvas || !this.canvas.isConnected) {
        this.pendingLayerRedraw = false;
        return;
      }
      this.pendingLayerRedraw = false;
      if (this.redrawScheduled || this.hasProgressivePaintInFlight()) return;
      if (!this.coalesceRedraws) this.invalidateRenderedSurface();
      this.requestRedraw();
    });
  }

  registerLayerCanvas(id: string, canvas: HTMLCanvasElement): () => void {
    const ctx = canvas.getContext('2d');
    if (!ctx) return () => {};
    this.layerCanvases.set(id, ctx);
    return () => {
      if (this.layerCanvases.get(id) === ctx) {
        this.layerCanvases.delete(id);
        if (!this.retainedOffscreen) {
          ctx.canvas.width = 0;
          ctx.canvas.height = 0;
        }
        if (this.isSurfaceDetached()) {
          this.cancelPaint();
          this.pendingLayerRedraw = false;
          return;
        }
        if (this.canvas) {
          if (this.hasProgressivePaintInFlight()) {
            this.progressivePaintRestart = true;
          }
          this.pendingLayerRedraw = true;
          this.scheduleDeferredLayerRedraw();
        }
      }
    };
  }

  configureLayerCanvas(
    id: string,
    canvas: HTMLCanvasElement,
    width: number,
    height: number,
    scale: number,
    layerCount?: number,
  ): void {
    const count = Math.max(1, layerCount ?? this.layerManager.getLayers().length);
    const maxPixels = Math.floor(resolveDeviceCanvasPixelBudget(MAX_ACTIVE_CANVAS_PIXELS) / count);
    if (this.layerCanvases.has(id) && this.viewport.isCanvasBackingUnchanged(canvas, width, height, scale, maxPixels)) {
      return;
    }
    const ctx = this.viewport.configureCanvas(canvas, width, height, scale, maxPixels);
    if (!ctx) return;
    this.layerCanvases.set(id, ctx);
    const source = this.pendingSurfaceSource?.layerCanvases.get(id);
    const sourceOrigin = this.pendingSurfaceSource?.viewport.getRenderWindowOrigin();
    const myOrigin = this.viewport.getRenderWindowOrigin();
    if (
      source
      && sourceOrigin
      && sourceOrigin.x === myOrigin.x
      && sourceOrigin.y === myOrigin.y
      && source.canvas.width === canvas.width
      && source.canvas.height === canvas.height
    ) {
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(source.canvas, 0, 0);
      ctx.restore();
      return;
    }
    if (this.canvas) {
      // configureCanvas resized/cleared the layer backing buffer; any sliced
      // progressive paint already in flight must restart cleanly from step 0.
      if (this.hasProgressivePaintInFlight()) {
        this.progressivePaintRestart = true;
      }
      this.pendingLayerRedraw = true;
      this.scheduleDeferredLayerRedraw();
    }
  }

  flushPendingLayerRedraw(): boolean {
    if (!this.pendingLayerRedraw || !this.canvas) return false;
    this.pendingLayerRedraw = false;
    this.invalidateRenderedSurface();
    this.requestRedraw();
    return true;
  }

  attachLayerCanvas(id: string, canvas: HTMLCanvasElement, width: number, height: number, scale: number, layerCount?: number): () => void {
    const unregister = this.registerLayerCanvas(id, canvas);
    this.configureLayerCanvas(id, canvas, width, height, scale, layerCount);
    return unregister;
  }

  constructor(
    viewport: ViewportManager,
    shapeManager: ShapeManager,
    imageManager: ImageManager,
    layerManager: LayerManager = new LayerManager(),
    rulerManager: RulerManager = new RulerManager(),
    laserManager: LaserManager = new LaserManager(),
  ) {
    this.viewport = viewport;
    this.shapeManager = shapeManager;
    this.imageManager = imageManager;
    this.layerManager = layerManager;
    this.rulerManager = rulerManager;
    this.laserManager = laserManager;
    this.laserManager.setRedrawCallback(() => this.redrawLaserFrame());
  }

  setScaleMultiplier(mult: number) {
    this._scaleMultiplier = mult;
  }

  getRulerManager(): RulerManager {
    return this.rulerManager;
  }

  getLaserManager(): LaserManager {
    return this.laserManager;
  }

  setSelectionEngine(selectionEngine: SelectionEngine) {
    this.selectionEngine = selectionEngine;
  }

  /** Bind to a canvas element. Call after mount. */
  setCanvas(canvas: HTMLCanvasElement, cssWidth: number, cssHeight: number): void {
    this.releaseLaserSurface();
    this.releaseSpareWetInk();
    this.releaseSelectionSurfaces();
    this.releasePencilSurface();
    this.cancelPaint();
    this.retainedOffscreen = false;
    this.canvasWasConnected = Boolean(canvas.isConnected);
    this.pendingLayerRedraw = false;
    this.canvas = canvas;
    this.canvasCssWidth = cssWidth;
    this.canvasCssHeight = cssHeight;
    const origin = this.viewport.getRenderWindowOrigin();
    this.configuredWidth = cssWidth;
    this.configuredHeight = cssHeight;
    this.configuredOriginX = origin.x;
    this.configuredOriginY = origin.y;
    this.invalidateRenderedSurface(true);
    this.ctx = this.configureBaseCanvas(canvas, cssWidth, cssHeight);
    // Any deferred mount must not copy pixels into a different backing surface.
    this.notifySurfaceChange(false);
  }

  /** Detach from canvas element. */
  detachCanvas(zeroSurfaces = false): void {
    this.laserManager.clear();
    this.releaseLaserSurface();
    this.cancelPaint();
    this.releaseSelectionSurfaces();
    this.releasePencilSurface();
    // Clear the currently owned surface before releasing it. Page activation
    // can replace the engine scene before React commits the next page shell;
    // leaving these pixels alive would expose the outgoing scene for one
    // compositor frame on the incoming page.
    if (this.canvas) {
      if (this.ctx) {
        this.ctx.save();
        this.ctx.setTransform(1, 0, 0, 1, 0, 0);
        this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
        this.ctx.restore();
      }
      if (zeroSurfaces) {
        this.canvas.width = 0;
        this.canvas.height = 0;
      }
    }
    for (const context of this.layerCanvases.values()) {
      context.save();
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.clearRect(0, 0, context.canvas.width, context.canvas.height);
      context.restore();
      if (zeroSurfaces) {
        context.canvas.width = 0;
        context.canvas.height = 0;
      }
    }
    if (zeroSurfaces) {
      this.setOverviewCanvas(null, 0, 0);
    }
    this.layerCanvases.clear();
    this.canvas = null;
    this.ctx = null;
    this.retainedOffscreen = false;
    this.canvasWasConnected = false;
    this.useLayerPresentationOnly = false;
    this.pendingLayerRedraw = false;
    this.configuredWidth = 0;
    this.configuredHeight = 0;
    this.configuredOriginX = 0;
    this.configuredOriginY = 0;
    this.invalidateRenderedSurface(true);
    this.cancelDeferredSurfaceAdoption();
    this.pendingSurfaceSource = null;
    this.pendingSurfaceKey = null;
    this.canvasCssWidth = 0;
    this.canvasCssHeight = 0;
    this.endLiveStroke();
    this.releaseSpareWetInk();
    this.notifySurfaceChange(false);
  }

  /** Resize the canvas (e.g., on window resize). */
  resize(cssWidth: number, cssHeight: number): void {
    if (!this.canvas) return;
    const origin = this.viewport.getRenderWindowOrigin();
    const deviceBudget = resolveDeviceCanvasPixelBudget(MAX_ACTIVE_CANVAS_PIXELS);
    const layerCount = Math.max(1, this.layerCanvases.size || this.layerManager.getLayers().length);
    const layerBudget = Math.floor(deviceBudget / layerCount);
    const baseUnchanged = this.useLayerPresentationOnly
      ? (this.canvasCssWidth === cssWidth && this.canvasCssHeight === cssHeight && this.canvas.width === 1 && this.canvas.height === 1)
      : this.viewport.isCanvasBackingUnchanged(this.canvas, cssWidth, cssHeight, this._scaleMultiplier, deviceBudget);
    let anyLayerChanged = this.pendingLayerRedraw;
    for (const layerCtx of this.layerCanvases.values()) {
      if (!this.viewport.isCanvasBackingUnchanged(layerCtx.canvas, cssWidth, cssHeight, this._scaleMultiplier, layerBudget)) {
        this.viewport.configureCanvas(layerCtx.canvas, cssWidth, cssHeight, this._scaleMultiplier, layerBudget);
        anyLayerChanged = true;
      }
    }
    const originChanged = this.configuredOriginX !== origin.x || this.configuredOriginY !== origin.y;
    const sizeChanged = this.configuredWidth !== cssWidth || this.configuredHeight !== cssHeight;
    if (baseUnchanged && !anyLayerChanged && !originChanged && !sizeChanged) {
      this.pendingLayerRedraw = false;
      return;
    }
    this.pendingLayerRedraw = false;
    this.configuredWidth = cssWidth;
    this.configuredHeight = cssHeight;
    this.configuredOriginX = origin.x;
    this.configuredOriginY = origin.y;
    this.releaseLaserSurface();
    this.releaseSelectionSurfaces();
    this.releasePencilSurface();
    this.releaseSpareWetInk();
    this.invalidateRenderedSurface();
    this.canvasCssWidth = cssWidth;
    this.canvasCssHeight = cssHeight;
    this.ctx = this.configureBaseCanvas(this.canvas, cssWidth, cssHeight);
    this.requestRedraw();
  }

  getCanvasElement(): HTMLCanvasElement | null { return this.canvas; }

  getEstimatedBackingBytes(): number {
    let bytes = this.canvas ? this.canvas.width * this.canvas.height * 4 : 0;
    for (const layerCtx of this.layerCanvases.values()) {
      bytes += layerCtx.canvas.width * layerCtx.canvas.height * 4;
    }
    if (this.overviewCanvas) {
      bytes += this.overviewCanvas.width * this.overviewCanvas.height * 4;
    }
    for (const backing of this.selectionBackingCanvases.values()) {
      bytes += backing.width * backing.height * 4;
    }
    if (this.lassoBackingCanvas) {
      bytes += this.lassoBackingCanvas.width * this.lassoBackingCanvas.height * 4;
    }
    if (this.pencilSurface) {
      bytes += this.pencilSurface.width * this.pencilSurface.height * 4;
    }
    if (this.wetInk) {
      bytes += this.wetInk.canvas.width * this.wetInk.canvas.height * 4 * 2;
    }
    if (this.spareWetInk) {
      bytes += this.spareWetInk.canvas.width * this.spareWetInk.canvas.height * 4 * 2;
    }
    return bytes;
  }

  /** Record that the attached surfaces currently represent this scene payload. */
  markSurfaceCurrent(key: unknown): void {
    this.renderedSurfaceKey = key;
    const data = key as any;
    this.renderedSurfaceObjects = data?.objects ?? null;
    this.renderedSurfaceLayers = data?.layers ?? null;
    this.renderedSurfaceActiveLayerId = data?.activeLayerId ?? null;
    this.renderedSurfaceVersion = data?.version ?? null;
    this.renderedSurfaceRevision = data?.drawingRevision ?? data?.revision ?? null;
    this.renderedSurfaceSignature = buildObjectsRenderSignature(data?.objects);
    const origin = this.viewport.getRenderWindowOrigin();
    this.renderedSurfaceOriginX = origin.x;
    this.renderedSurfaceOriginY = origin.y;
    this.renderedSurfaceCssWidth = this.canvasCssWidth;
    this.renderedSurfaceCssHeight = this.canvasCssHeight;
    this.pendingPaintKey = null;
    this.pendingPaintObjects = null;
    this.pendingPaintRevision = null;
    this.pendingPaintSignature = '';
    this.pendingPaintOriginX = 0;
    this.pendingPaintOriginY = 0;
    this.pendingPaintCssWidth = 0;
    this.pendingPaintCssHeight = 0;
    this.notifySurfaceChange(true);
  }

  /** Notify a waiting mount when this surface becomes current or is torn down. */
  onSurfaceChange(listener: (current: boolean) => void): () => void {
    this.surfaceChangeListeners.add(listener);
    return () => { this.surfaceChangeListeners.delete(listener); };
  }

  private notifySurfaceChange(current: boolean): void {
    for (const listener of [...this.surfaceChangeListeners]) listener(current);
  }

  /** True while a redraw is queued, slicing, or waiting to report completion. */
  isSurfacePaintPending(): boolean {
    return (
      this.redrawScheduled
      || this.progressivePaintFrame !== null
      || this.progressivePaintTimer !== null
      || this.redrawCompletion !== null
    );
  }

  hasPendingSurfaceAdoption(): boolean {
    return this.pendingSurfaceSource !== null;
  }

  isSurfaceAdoptionDeferred(): boolean {
    return this.deferredSurfaceUnsubscribe !== null;
  }

  /** Complete a pending handoff before a user gesture needs live pixels. */
  ensureSurfaceReadyForInteraction(): void {
    if (!this.deferredSurfaceReady) return;
    // The source may be most of the way through its sliced paint. Finishing
    // only the remaining slices is cheaper than replaying the whole page here,
    // and the source's completion callback copies its pixels synchronously.
    const source = this.pendingSurfaceSource;
    if (source?.finishProgressivePaintNow?.() && !this.deferredSurfaceReady) return;
    this.redraw();
  }

  invalidateRenderedSurface(clearCompletion = false): void {
    this.renderedSurfaceKey = null;
    this.renderedSurfaceObjects = null;
    this.renderedSurfaceLayers = null;
    this.renderedSurfaceActiveLayerId = null;
    this.renderedSurfaceVersion = null;
    this.renderedSurfaceRevision = null;
    this.renderedSurfaceSignature = '';
    this.renderedSurfaceOriginX = 0;
    this.renderedSurfaceOriginY = 0;
    this.renderedSurfaceCssWidth = 0;
    this.renderedSurfaceCssHeight = 0;
    this.pendingPaintKey = null;
    this.pendingPaintObjects = null;
    this.pendingPaintRevision = null;
    this.pendingPaintSignature = '';
    this.pendingPaintOriginX = 0;
    this.pendingPaintOriginY = 0;
    this.pendingPaintCssWidth = 0;
    this.pendingPaintCssHeight = 0;
    if (clearCompletion) {
      this.redrawCompletion = null;
    }
  }

  isSurfaceCurrent(key: unknown): boolean {
    if (this.canvas === null) return false;
    const origin = this.viewport.getRenderWindowOrigin();
    if (
      this.renderedSurfaceOriginX !== origin.x
      || this.renderedSurfaceOriginY !== origin.y
      || this.renderedSurfaceCssWidth !== this.canvasCssWidth
      || this.renderedSurfaceCssHeight !== this.canvasCssHeight
    ) {
      return false;
    }
    if (this.renderedSurfaceKey === key) return true;
    // The renderer can hand the same content through different wrapper objects
    // (a live capture, a save snapshot, and a resolved cache entry). The pixels
    // are current when the content-bearing arrays are unchanged, even if the
    // outer DrawingData identity differs.
    const data = key as any;
    if (!data) return false;
    if (this.renderedSurfaceRevision !== null && (data.drawingRevision ?? data.revision) !== undefined) {
      if (this.renderedSurfaceRevision === (data.drawingRevision ?? data.revision)) return true;
    }
    if (this.renderedSurfaceObjects === (data.objects ?? null)
      && this.renderedSurfaceLayers === (data.layers ?? null)
      && this.renderedSurfaceActiveLayerId === (data.activeLayerId ?? null)
      && this.renderedSurfaceVersion === (data.version ?? null)) {
      return true;
    }
    const currentObjs = this.renderedSurfaceObjects as any[] | null;
    const nextObjs = data.objects as any[] | null;
    if (currentObjs && nextObjs && currentObjs.length === nextObjs.length
      && this.renderedSurfaceLayers === (data.layers ?? null)
      && this.renderedSurfaceActiveLayerId === (data.activeLayerId ?? null)
      && this.renderedSurfaceVersion === (data.version ?? null)) {
      if (currentObjs.length === 0) return true;
      const nextSig = buildObjectsRenderSignature(nextObjs);
      if (this.renderedSurfaceSignature && this.renderedSurfaceSignature === nextSig) {
        return true;
      }
    }
    return false;
  }

  /**
   * Record that a page-owned static preview is painting this payload.
   * If re-renders happen while slices yield to animation frames, callers
   * can recognize that the current work already represents this scene.
   */
  schedulePreviewPaint(data: unknown, onComplete?: () => void): void {
    this.pendingPaintKey = data;
    const d = data as any;
    this.pendingPaintObjects = d?.objects ?? null;
    this.pendingPaintRevision = d?.drawingRevision ?? d?.revision ?? null;
    this.pendingPaintSignature = buildObjectsRenderSignature(d?.objects);
    const origin = this.viewport.getRenderWindowOrigin();
    this.pendingPaintOriginX = origin.x;
    this.pendingPaintOriginY = origin.y;
    this.pendingPaintCssWidth = this.canvasCssWidth;
    this.pendingPaintCssHeight = this.canvasCssHeight;
    this.scheduleRedraw(() => {
      this.markSurfaceCurrent(data);
      onComplete?.();
    });
  }

  isSurfacePaintCurrent(key: unknown): boolean {
    if (!this.isSurfacePaintPending()) return false;
    const origin = this.viewport.getRenderWindowOrigin();
    if (
      this.pendingPaintOriginX !== origin.x
      || this.pendingPaintOriginY !== origin.y
      || this.pendingPaintCssWidth !== this.canvasCssWidth
      || this.pendingPaintCssHeight !== this.canvasCssHeight
    ) {
      return false;
    }
    if (this.pendingPaintKey === key) return true;
    const data = key as any;
    if (!data) return false;
    if (this.pendingPaintRevision !== null && (data.drawingRevision ?? data.revision) !== undefined) {
      if (this.pendingPaintRevision === (data.drawingRevision ?? data.revision)) return true;
    }
    if (this.pendingPaintObjects === (data.objects ?? null)) return true;
    const currentObjs = this.pendingPaintObjects as any[] | null;
    const nextObjs = data.objects as any[] | null;
    if (currentObjs && nextObjs && currentObjs.length === nextObjs.length) {
      if (currentObjs.length === 0) return true;
      const nextSig = buildObjectsRenderSignature(nextObjs);
      if (this.pendingPaintSignature && this.pendingPaintSignature === nextSig) {
        return true;
      }
    }
    return false;
  }

  /** Page-owned static previews can batch setup redraws into a single paint. */
  setCoalesceRedraws(enabled: boolean): void {
    this.coalesceRedraws = enabled;
  }

  /** Coalesce all redraws requested in the current task into one microtask. */
  scheduleRedraw(onComplete?: () => void): void {
    if (onComplete) this.redrawCompletion = onComplete;
    // Do not tear down a paint that is already yielding between slices. Dense
    // pages repaint in dozens of slices; cancelling for every image decode
    // restarts the raster from scratch and multiplies GPU work. Mark the pass
    // dirty and repaint once more after it completes instead.
    if (this.hasProgressivePaintInFlight()) {
      this.progressivePaintRestart = true;
      return;
    }
    this.cancelProgressivePaint();
    if (this.redrawScheduled) return;
    this.redrawScheduled = true;
    queueMicrotask(() => {
      if (!this.redrawScheduled) return;
      this.redrawScheduled = false;
      if (this.coalesceRedraws) {
        this.paintStaticPreview();
        return;
      }
      this.redraw();
      const complete = this.redrawCompletion;
      this.redrawCompletion = null;
      complete?.();
    });
  }

  /** Stop any queued or sliced paint without marking partial pixels current. */
  cancelPaint(): void {
    this.cancelProgressivePaint();
    this.redrawScheduled = false;
    this.redrawCompletion = null;
    this.progressivePaintRestart = false;
    this.pendingPaintKey = null;
    this.pendingPaintObjects = null;
    this.pendingPaintRevision = null;
    this.pendingPaintOriginX = 0;
    this.pendingPaintOriginY = 0;
    this.pendingPaintCssWidth = 0;
    this.pendingPaintCssHeight = 0;
  }

  /**
   * Paint a live surface in the same bounded slices as a page preview. Used
   * when a handoff preview missed the mount deadline: replaying 1,200 strokes
   * synchronously there blocks scroll frames for hundreds of milliseconds.
   */
  paintProgressive(onComplete?: () => void): void {
    this.cancelDeferredSurfaceAdoption();
    if (onComplete) this.redrawCompletion = onComplete;
    this.paintStaticPreview();
  }

  private progressivePaintFlush: (() => void) | null = null;

  private cancelProgressivePaint(): void {
    this.progressivePaintToken++;
    this.progressivePaintRestart = false;
    this.progressivePaintFlush = null;
    if (this.progressivePaintFrame !== null) {
      cancelAnimationFrame(this.progressivePaintFrame);
      this.progressivePaintFrame = null;
    }
    if (this.progressivePaintTimer !== null) {
      clearTimeout(this.progressivePaintTimer);
      this.progressivePaintTimer = null;
    }
  }

  /**
   * Complete the current sliced paint synchronously. A first user gesture can
   * arrive while a page preview is still painting; finishing its remaining
   * slices and copying the finished surface avoids replaying the whole scene
   * on the live canvas inside the pointerdown task.
   */
  finishProgressivePaintNow(): boolean {
    const flush = this.progressivePaintFlush;
    if (!flush) return false;
    if (this.progressivePaintFrame !== null) {
      cancelAnimationFrame(this.progressivePaintFrame);
      this.progressivePaintFrame = null;
    }
    if (this.progressivePaintTimer !== null) {
      clearTimeout(this.progressivePaintTimer);
      this.progressivePaintTimer = null;
    }
    flush();
    return true;
  }

  /**
   * Paint a page-owned static preview in small slices. A cold 1,200-stroke page
   * needs ~90 ms to build every Path2D, so keeping that work inside a React
   * commit or image onload task blocks scrolling. Each slice draws for a few
   * milliseconds and yields to the next animation frame; the final pixels are
   * identical to redraw().
   */
  private paintStaticPreview(): void {
    if (!this.ctx || !this.canvas || this.isSurfaceDetached()) {
      this.cancelPaint();
      return;
    }
    this.cancelProgressivePaint();
    const completion = this.redrawCompletion;
    const paintKey = this.pendingPaintKey;
    const paintObjects = this.pendingPaintObjects;
    const paintRevision = this.pendingPaintRevision;
    const paintOrigin = this.viewport.getRenderWindowOrigin();
    const paintCssWidth = this.canvasCssWidth;
    const paintCssHeight = this.canvasCssHeight;
    this.invalidateRenderedSurface();
    this.pendingPaintKey = paintKey;
    this.pendingPaintObjects = paintObjects;
    this.pendingPaintRevision = paintRevision;
    this.pendingPaintOriginX = paintOrigin.x;
    this.pendingPaintOriginY = paintOrigin.y;
    this.pendingPaintCssWidth = paintCssWidth;
    this.pendingPaintCssHeight = paintCssHeight;
    this.redrawCompletion = completion;
    const token = ++this.progressivePaintToken;
    const mainCtx = this.ctx;
    for (const ctx of [mainCtx, ...this.layerCanvases.values()]) {
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
      ctx.restore();
    }
    type PaintStep =
      | { kind: 'image'; image: ImageObject; layerId: string; ctx: CanvasRenderingContext2D }
      | { kind: 'shape'; shape: Shape; layerId: string; ctx: CanvasRenderingContext2D }
      | { kind: 'stroke'; stroke: Stroke; ctx: CanvasRenderingContext2D }
      | { kind: 'overlays' };
    const steps: PaintStep[] = [];
    const windowBounds = this.viewport.getRenderWindowBounds();
    const strokeQuery = this.spatialIndex.query(windowBounds, this.strokes);
    const strokeSet = new Set(strokeQuery.strokes.map(s => s.id));
    const layers = this.layerManager.getLayers();
    const bandSigs: string[] = [];
    for (let order = 0; order < layers.length; order += 1) {
      const layer = layers[order];
      if (!layer.visible) continue;
      const canvasItems = this.collectLayerCanvasObjects(layer.id);
      const bandInfo = this.getLayerZBands(layer.id, order, canvasItems);
      bandSigs.push(bandInfo.signature);
      const ordered = canvasItems
        .map((obj, idx) => ({ obj, idx }))
        .sort((a, b) => compareZOrder(a.obj, b.obj, a.idx, b.idx));
      for (const { obj } of ordered) {
        const bandKey = bandInfo.objectBandKey.get(obj.id) ?? layer.id;
        const ctx = this.getBandCtx(layer.id, bandKey) ?? mainCtx;
        if (obj.type === 'image') {
          if (!this.viewport.intersectsRenderWindow(obj)) continue;
          if (windowBounds && !objectIntersectsBounds(obj, windowBounds)) continue;
          steps.push({ kind: 'image', image: obj, layerId: layer.id, ctx });
        } else if (obj.type === 'stroke') {
          if (!strokeSet.has(obj.id)) continue;
          if (!strokeQuery.exactFilterApplied && windowBounds && !boundsOverlap(windowBounds, this.getCachedEraseBounds(obj))) continue;
          steps.push({ kind: 'stroke', stroke: obj, ctx });
        } else {
          if (!this.viewport.intersectsRenderWindow(obj)) continue;
          if (windowBounds && !objectIntersectsBounds(obj, windowBounds)) continue;
          steps.push({ kind: 'shape', shape: obj, layerId: layer.id, ctx });
        }
      }
    }
    this.notifyIfBandLayoutChanged(bandSigs.join(';;'));
    steps.push({ kind: 'overlays' });
    let index = 0;

    let batchCtx: CanvasRenderingContext2D | null = null;
    const beginBatchCtx = (ctx: CanvasRenderingContext2D) => {
      if (batchCtx === ctx) return;
      if (batchCtx) batchCtx.restore();
      batchCtx = ctx;
      ctx.save();
      this.viewport.applyTransform(ctx);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
    };
    const endBatchCtx = () => {
      if (!batchCtx) return;
      batchCtx.restore();
      batchCtx = null;
    };

    const scheduleNextSlice = (cb: () => void) => {
      if (typeof requestAnimationFrame === 'function') {
        this.progressivePaintFrame = requestAnimationFrame(cb);
      } else {
        this.progressivePaintTimer = setTimeout(cb, 0);
      }
    };

    const finish = () => {
      endBatchCtx();
      this.progressivePaintFrame = null;
      this.progressivePaintTimer = null;
      this.progressivePaintFlush = null;
      if (token !== this.progressivePaintToken || !this.ctx || !this.canvas || this.isSurfaceDetached()) {
        this.cancelPaint();
        return;
      }
      if (this.progressivePaintRestart) {
        this.progressivePaintRestart = false;
        // Keep the completion callback for the pass that includes the new
        // request; this pass is already stale. Restart in slices even on the
        // live engine: a coalesced redraw here would replay the whole scene
        // synchronously inside the finishing animation frame.
        this.paintStaticPreview();
        return;
      }
      if (index < steps.length) {
        scheduleNextSlice(run);
        return;
      }
      if (this.pendingPaintKey) {
        this.markSurfaceCurrent(this.pendingPaintKey);
      }
      const complete = this.redrawCompletion;
      this.redrawCompletion = null;
      complete?.();
    };
    const paintStep = (step: PaintStep) => {
      if (step.kind === 'overlays') {
        endBatchCtx();
        const surfaces = this.selectionSurfaces();
        this.renderTransientOverlays(surfaces[surfaces.length - 1]?.ctx ?? this.ctx);
        return;
      }
      const ctx = step.ctx;
      beginBatchCtx(ctx);
      ctx.save();
      try {
        if (step.kind === 'image') this.imageManager.renderImage(ctx, step.image);
        else if (step.kind === 'shape') this.shapeManager.renderShape(ctx, step.shape);
        else if (step.kind === 'stroke') this.renderStroke(ctx, step.stroke);
      } finally {
        ctx.restore();
      }
    };
    const flush = () => {
      if (token !== this.progressivePaintToken) return;
      if (!this.ctx || !this.canvas || this.isSurfaceDetached()) {
        this.cancelPaint();
        return;
      }
      this.progressivePaintFrame = null;
      this.progressivePaintTimer = null;
      this.progressivePaintFlush = null;
      try {
        while (index < steps.length) paintStep(steps[index++]);
      } finally {
        endBatchCtx();
      }
      finish();
    };
    this.progressivePaintFlush = flush;
    const run = () => {
      if (token !== this.progressivePaintToken) return;
      if (!this.ctx || !this.canvas || this.isSurfaceDetached()) {
        this.cancelPaint();
        return;
      }
      this.progressivePaintFrame = null;
      this.progressivePaintTimer = null;
      const started = performance.now();
      let strokesThisSlice = 0;
      try {
        do {
          const step = steps[index++];
          if (!step) { finish(); return; }
          if (step.kind === 'stroke') strokesThisSlice++;
          else if (step.kind === 'image') strokesThisSlice += 4;
          paintStep(step);
        } while (strokesThisSlice < MAX_PREVIEW_STROKES_PER_SLICE
          && performance.now() - started < MAX_PREVIEW_SLICE_BUDGET_MS
          && index < steps.length);
      } finally {
        endBatchCtx();
      }
      if (index >= steps.length) { finish(); return; }
      scheduleNextSlice(run);
    };
    // Yield initial slice of coalesced off-focus page previews to the next
    // animation frame so React page mounts never race raster work in the same frame.
    if (this.coalesceRedraws) {
      scheduleNextSlice(run);
    } else {
      // Paint live fallback synchronously so the first slice has ink before its
      // first composited frame; the remaining slices yield to animation frames.
      run();
    }
  }

  private requestRedraw(): void {
    if (this.coalesceRedraws) this.scheduleRedraw();
    else this.redraw();
  }

  /** Offer page-owned preview pixels to the next canvas mount. */
  prepareSurfaceAdoption(source: DrawingEngine | null, key?: unknown): void {
    this.cancelDeferredSurfaceAdoption();
    this.pendingSurfaceSource = source;
    this.pendingSurfaceKey = key;
  }

  /**
   * Adopt prepared preview pixels after setCanvas(). Returns true when pixels
   * were copied. A preview that is still painting keeps the adoption pending
   * instead of forcing the caller into a synchronous full-scene replay; the
   * deferred callback receives true once those pixels arrive, or false when
   * the source cannot complete and the caller should paint progressively.
   */
  adoptPendingSurface(onDeferred?: (adopted: boolean) => void): boolean {
    const source = this.pendingSurfaceSource;
    const key = this.pendingSurfaceKey;
    if (!source) return false;
    if (source.isSurfaceCurrent(key)) {
      this.pendingSurfaceSource = null;
      this.pendingSurfaceKey = null;
      return source.copySurfacesTo(this, key);
    }
    if (source.isSurfacePaintPending()) {
      this.beginDeferredSurfaceAdoption(source, onDeferred);
      return false;
    }
    this.pendingSurfaceSource = null;
    this.pendingSurfaceKey = null;
    return false;
  }

  private beginDeferredSurfaceAdoption(
    source: DrawingEngine,
    onDeferred?: (adopted: boolean) => void,
  ): void {
    this.clearDeferredSurfaceAdoption();
    this.deferredSurfaceReady = onDeferred ?? null;
    const settle = (adopted: boolean) => {
      if (this.pendingSurfaceSource !== source) return;
      const ready = this.deferredSurfaceReady;
      this.clearDeferredSurfaceAdoption();
      this.pendingSurfaceSource = null;
      this.pendingSurfaceKey = null;
      ready?.(adopted);
    };
    const tryAdopt = () => {
      if (this.pendingSurfaceSource !== source) return;
      const key = this.pendingSurfaceKey;
      if (source.isSurfaceCurrent(key)) {
        settle(source.copySurfacesTo(this, key));
        return;
      }
      if (!source.isSurfacePaintPending() && !source.getCanvasElement()) {
        settle(false);
      }
    };
    this.deferredSurfaceUnsubscribe = source.onSurfaceChange(current => {
      if (!current) {
        // A replaced/detached source can only recover if it queued another
        // paint. Otherwise the caller must paint this canvas itself.
        if (!source.isSurfacePaintPending()) settle(false);
        return;
      }
      tryAdopt();
    });
    // A preview that never reports completion must not leave the live canvas
    // blank forever. Fall back to the caller's sliced live paint.
    this.deferredSurfaceTimer = setTimeout(() => {
      this.deferredSurfaceTimer = null;
      if (this.pendingSurfaceSource !== source) return;
      settle(false);
    }, 1200);
  }

  private clearDeferredSurfaceAdoption(): void {
    this.deferredSurfaceUnsubscribe?.();
    this.deferredSurfaceUnsubscribe = null;
    if (this.deferredSurfaceTimer !== null) {
      clearTimeout(this.deferredSurfaceTimer);
      this.deferredSurfaceTimer = null;
    }
    this.deferredSurfaceReady = null;
  }

  private cancelDeferredSurfaceAdoption(): void {
    this.clearDeferredSurfaceAdoption();
    this.pendingSurfaceSource = null;
    this.pendingSurfaceKey = null;
  }

  /**
   * Copy the complete rendered surface (main canvas plus every attached layer)
   * into another engine. Page-owned previews may be rasterized at a lower
   * backing scale than the focused live surface, so compatible aspect ratios
   * are resampled instead of forcing a full scene replay. A genuinely
   * different page geometry returns false and the caller redraws normally.
   */
  copySurfacesTo(target: DrawingEngine, key?: unknown): boolean {
    if (!this.canvas || !target.canvas || !target.ctx) return false;
    if (this.canvasCssWidth !== target.canvasCssWidth || this.canvasCssHeight !== target.canvasCssHeight) {
      return false;
    }
    const sourceOrigin = this.viewport.getRenderWindowOrigin();
    const targetOrigin = target.viewport.getRenderWindowOrigin();
    if (sourceOrigin.x !== targetOrigin.x || sourceOrigin.y !== targetOrigin.y) {
      return false;
    }

    const useLayerOnly = this.useLayerPresentationOnly || target.useLayerPresentationOnly;
    if (useLayerOnly && (this.layerCanvases.size === 0 || target.layerCanvases.size === 0)) return false;
    if (this.layerCanvases.size !== target.layerCanvases.size) return false;
    const pairs: Array<[HTMLCanvasElement, CanvasRenderingContext2D]> = useLayerOnly ? [] : [[this.canvas, target.ctx]];
    for (const [id, targetLayer] of target.layerCanvases) {
      const sourceLayer = this.layerCanvases.get(id);
      if (!sourceLayer) return false;
      pairs.push([sourceLayer.canvas, targetLayer]);
    }
    if (pairs.length === 0) return false;

    const compatible = ([source, destination]: [HTMLCanvasElement, CanvasRenderingContext2D]) => {
      const width = source.width, height = source.height;
      const targetWidth = destination.canvas.width, targetHeight = destination.canvas.height;
      if (!width || !height || !targetWidth || !targetHeight) return false;
      // Avoid blurry upscaling when adopting a lower-res preview into a high-zoom target.
      if (targetWidth > width * 1.15 || targetHeight > height * 1.15) return false;
      return Math.abs(width / height - targetWidth / targetHeight) <= 0.01;
    };
    if (!pairs.every(compatible)) return false;

    for (const [source, destination] of pairs) {
      const width = source.width, height = source.height;
      const targetWidth = destination.canvas.width, targetHeight = destination.canvas.height;
      destination.save();
      destination.setTransform(1, 0, 0, 1, 0, 0);
      destination.clearRect(0, 0, targetWidth, targetHeight);
      if (width === targetWidth && height === targetHeight) destination.drawImage(source, 0, 0);
      else destination.drawImage(source, 0, 0, width, height, 0, 0, targetWidth, targetHeight);
      destination.restore();
    }
    target.cancelPaint();
    target.markSurfaceCurrent(key);
    return true;
  }

  /** Get all strokes (for serialization). */
  getStrokes(): Stroke[] {
    return this.strokes;
  }

  getStrokeById(id: string): Stroke | undefined {
    return this.strokeMap.get(id);
  }

  getStrokeBounds(stroke: Stroke): EraseBounds {
    return this.getCachedEraseBounds(stroke);
  }

  syncStrokesDelta(updated: Iterable<Stroke>, removedIds: Iterable<string>): void {
    const deleted: string[] = [];
    for (const id of removedIds) {
      this.strokeMap.delete(id);
      this.retainedStrokeMetrics.delete(id);
      this.retainedInkPaths.delete(id);
      deleted.push(id);
    }
    for (const stroke of updated) {
      this.strokeMap.set(stroke.id, stroke);
      if (!this.strokeBoundsCache.has(stroke)) {
        this.retainedStrokeMetrics.delete(stroke.id);
        this.retainedInkPaths.delete(stroke.id);
        this.spatialIndex.invalidateStroke(stroke.id);
      }
    }
    if (deleted.length > 0) this.spatialIndex.removeStrokeIds(deleted);
    this.invalidateRenderedSurface();
    this.scheduleOverviewSync();
  }

  /** Reconcile stroke lookup maps and retained geometry caches after in-place splicing or undo/redo. */
  syncStrokesIndex(): void {
    this.strokeMap.clear();
    for (const stroke of this.strokes) {
      this.strokeMap.set(stroke.id, stroke);
      if (!this.strokeBoundsCache.has(stroke)) {
        this.retainedStrokeMetrics.delete(stroke.id);
        this.retainedInkPaths.delete(stroke.id);
        this.spatialIndex.invalidateStroke(stroke.id);
      }
    }
    const deletedIds: string[] = [];
    for (const id of [...this.retainedStrokeMetrics.keys()]) {
      if (!this.strokeMap.has(id)) {
        this.retainedStrokeMetrics.delete(id);
        deletedIds.push(id);
      }
    }
    for (const id of [...this.retainedInkPaths.keys()]) {
      if (!this.strokeMap.has(id)) this.retainedInkPaths.delete(id);
    }
    if (deletedIds.length > 0) this.spatialIndex.removeStrokeIds(deletedIds);
    this.spatialIndex.markStructureDirty();
    this.invalidateRenderedSurface();
    this.scheduleOverviewSync();
  }

  getStrokePointBounds(stroke: Stroke): { x: number; y: number; width: number; height: number } | null {
    if (!stroke || stroke.points.length === 0) return null;
    return this.getCachedStrokeMetrics(stroke).pointBounds;
  }

  /** Set strokes (from deserialization). Redraws. */
  setStrokes(strokes: Stroke[], pathSource?: DrawingEngine, repaint = true): void {
    // Snapshot cloning deliberately detaches mutable scene data. Retain only
    // validated geometry across those clones, bounded to the incoming page.
    this.retainStrokePaths(this);
    if (pathSource) this.retainStrokePaths(pathSource);
    const ids = new Set(strokes.map(stroke => stroke.id));
    for (const id of this.retainedInkPaths.keys()) if (!ids.has(id)) this.retainedInkPaths.delete(id);
    for (const id of this.retainedStrokeMetrics.keys()) if (!ids.has(id)) this.retainedStrokeMetrics.delete(id);
    this.strokes = strokes;
    this.strokeMap.clear();
    for (const stroke of strokes) {
      this.strokeMap.set(stroke.id, stroke);
      // Incoming strokes are already detached from persisted/page-cache data.
      // Register the detached header now so the first autosave does not walk
      // every sample of a dense page.
      primeCachedStrokeSnapshot(stroke);
    }
    this.spatialIndex.reset();
    this.invalidateRenderedSurface();
    this.scheduleOverviewSync();
    if (repaint) this.requestRedraw();
  }

  retainStrokePaths(source: DrawingEngine): void {
    for (const stroke of source.strokes) {
      const path = source.inkPaths.get(stroke) ?? source.retainedInkPaths.get(stroke.id) ?? sharedInkPaths.get(stroke.points);
      if (path) this.retainedInkPaths.set(stroke.id, path);
      const metrics = source.strokeBoundsCache.get(stroke)
        ?? source.retainedStrokeMetrics.get(stroke.id)
        ?? sharedStrokeMetrics.get(stroke.points);
      if (metrics) this.retainedStrokeMetrics.set(stroke.id, metrics);
    }
  }

  /** Drop geometry caches for one stroke after an in-place point/clip edit. */
  invalidateStrokeGeometry(id: string): void {
    const stroke = this.strokeMap.get(id);
    if (!stroke) return;
    this.inkPaths.delete(stroke);
    this.retainedInkPaths.delete(id);
    this.strokeBoundsCache.delete(stroke);
    this.retainedStrokeMetrics.delete(id);
    this.spatialIndex.invalidateStroke(id);
    sharedInkPaths.delete(stroke.points);
    sharedStrokeMetrics.delete(stroke.points);
    invalidateCachedStrokeSnapshot(stroke);
  }

  /** Drop the persistence snapshot after an appearance-only stroke edit. */
  invalidateStrokeSnapshot(id: string): void {
    const stroke = this.strokeMap.get(id);
    if (stroke) invalidateCachedStrokeSnapshot(stroke);
  }

  /** Register a just-replaced, detached stroke as its own snapshot. */
  primeStrokeSnapshot(id: string): void {
    const stroke = this.strokeMap.get(id);
    if (stroke) primeCachedStrokeSnapshot(stroke);
  }

  getLayerManager(): LayerManager { return this.layerManager; }

  /** Add a completed stroke. Does NOT redraw — caller should call redraw() or render incrementally. */
  addStroke(stroke: Stroke): void {
    const startedAt = gate0Profiler.isEnabled() ? performance.now() : 0;
    stroke.layerId ??= this.layerManager.getActiveLayerId();
    if (!Number.isFinite(stroke.zIndex) && this.zIndexAllocator) {
      stroke.zIndex = this.zIndexAllocator(stroke.layerId);
    }
    this.strokes.push(stroke);
    this.strokeMap.set(stroke.id, stroke);
    this.spatialIndex.appendStroke(stroke, this.strokes.length);
    // A completed stroke is detached from page-cache/persistence data. Sharing
    // its numeric arrays with the next snapshot avoids re-cloning every sample.
    primeCachedStrokeSnapshot(stroke);
    this.invalidateRenderedSurface();
    this.scheduleOverviewSync();
    if (startedAt) gate0Profiler.event('add-stroke', performance.now() - startedAt, { points: stroke.points.length });
  }

  canEditActiveLayer(): boolean {
    return this.layerManager.isEditable(this.layerManager.getActiveLayerId());
  }

  /** Place reusable content in the visible part of this mounted page. */
  getInsertionPoint(width = 220, height = 180): { x: number; y: number } {
    if (!this.canvas) return { x: 40, y: 40 };
    const rect = this.canvas.getBoundingClientRect();
    if (!(rect.width > 0 && rect.height > 0)) return { x: 40, y: 40 };
    const vw = typeof window !== 'undefined' ? window.innerWidth : rect.right;
    const vh = typeof window !== 'undefined' ? window.innerHeight : rect.bottom;
    const x = (Math.max(0, rect.left) + Math.min(vw, rect.right)) / 2 - rect.left;
    const y = (Math.max(0, rect.top) + Math.min(vh, rect.bottom)) / 2 - rect.top;
    const point = this.viewport.canvasToPage(x * this.canvasCssWidth / rect.width, y * this.canvasCssHeight / rect.height);
    return { x: Math.max(20, point.x - width / 2), y: Math.max(20, point.y - height / 2) };
  }

  /** Remove a stroke by ID. Returns the removed stroke or undefined. */
  removeStroke(id: string): Stroke | undefined {
    const index = this.strokes.findIndex(s => s.id === id);
    if (index === -1) return undefined;
    const [removed] = this.strokes.splice(index, 1);
    this.strokeMap.delete(id);
    this.retainedInkPaths.delete(id);
    this.retainedStrokeMetrics.delete(id);
    this.spatialIndex.removeStrokeIds([id]);
    this.invalidateRenderedSurface();
    return removed;
  }

  /** Remove multiple strokes by ID. Returns removed strokes. */
  removeStrokes(ids: Set<string>): Stroke[] {
    const removed: Stroke[] = [];
    this.strokes = this.strokes.filter(s => {
      if (ids.has(s.id)) {
        this.strokeMap.delete(s.id);
        this.retainedInkPaths.delete(s.id);
        this.retainedStrokeMetrics.delete(s.id);
        removed.push(s);
        return false;
      }
      return true;
    });
    if (removed.length) {
      this.spatialIndex.removeStrokeIds(ids);
      this.invalidateRenderedSurface();
    }
    return removed;
  }

  /** Clear all strokes. Returns removed strokes for undo. */
  clearStrokes(): Stroke[] {
    const removed = this.strokes;
    this.strokes = [];
    this.strokeMap.clear();
    this.retainedInkPaths.clear();
    this.retainedStrokeMetrics.clear();
    this.spatialIndex.reset();
    this.invalidateRenderedSurface();
    return removed;
  }

  private strokeBoundsCache = new WeakMap<Stroke, StrokeMetricsEntry>();
  private retainedStrokeMetrics = new Map<string, StrokeMetricsEntry>();
  private getCachedStrokeMetrics(stroke: Stroke): StrokeMetricsEntry {
    const first = stroke.points[0];
    const last = stroke.points[stroke.points.length - 1];
    const key = this.strokeGeometryKey(stroke);
    const cached = this.strokeBoundsCache.get(stroke)
      ?? this.retainedStrokeMetrics.get(stroke.id)
      ?? sharedStrokeMetrics.get(stroke.points);
    if (cached && cached.key === key && first && last
      && cached.firstX === first.x && cached.firstY === first.y
      && cached.lastX === last.x && cached.lastY === last.y
      && cached.length === stroke.points.length) {
      return cached;
    }
    const halfWidth = getStrokeRenderHalfWidth(stroke);
    const bounds = eraseBounds(stroke);
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const p of stroke.points) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    const pointBounds = first
      ? { x: minX, y: minY, width: Math.max(0, maxX - minX), height: Math.max(0, maxY - minY) }
      : { x: 0, y: 0, width: 0, height: 0 };
    const metrics: StrokeMetricsEntry = {
      key,
      firstX: first?.x ?? 0, firstY: first?.y ?? 0,
      lastX: last?.x ?? 0, lastY: last?.y ?? 0,
      length: stroke.points.length, bounds, halfWidth, pointBounds,
    };
    if (first) {
      this.strokeBoundsCache.set(stroke, metrics);
      this.retainedStrokeMetrics.set(stroke.id, metrics);
      sharedStrokeMetrics.set(stroke.points, metrics);
    }
    return metrics;
  }
  private getCachedEraseBounds(stroke: Stroke): EraseBounds {
    return this.getCachedStrokeMetrics(stroke).bounds;
  }
  private getCachedRenderHalfWidth(stroke: Stroke): number {
    return this.getCachedStrokeMetrics(stroke).halfWidth;
  }

  /** Full redraw of all strokes. */
  redraw(dirty?: EraseBounds, boundsForStroke?: (stroke: Stroke) => EraseBounds, excludeIds?: Set<string>): void {
    const deferredReady = this.deferredSurfaceReady;
    const completion = this.redrawCompletion;
    this.redrawCompletion = null;
    if (deferredReady) {
      // Interaction arrived before the preview finished. The live surface has
      // no pixels yet, so a dirty-only repaint would leave it mostly blank.
      this.clearDeferredSurfaceAdoption();
      this.pendingSurfaceSource = null;
      this.pendingSurfaceKey = null;
      dirty = undefined;
      boundsForStroke = undefined;
    }
    this.cancelProgressivePaint();
    if (!this.ctx || !this.canvas || this.isSurfaceDetached()) {
      deferredReady?.(false);
      completion?.();
      return;
    }

    if (this.isSelectionDragging && !dirty) {
      if (!this.selectionBackingReady) this.prepareSelectionBacking();
      const surfaces = this.selectionSurfaces();
      if (surfaces.length > 0) {
        const t = this.selectionEngine?.getCurrentDragTransform();
        for (const surface of surfaces) {
          const backing = this.selectionBackingFor(surface.canvas);
          if (!backing) continue;
          surface.ctx.save();
          surface.ctx.resetTransform();
          surface.ctx.clearRect(0, 0, surface.canvas.width, surface.canvas.height);
          surface.ctx.drawImage(backing.canvas, 0, 0);
          surface.ctx.restore();
          surface.ctx.save();
          this.viewport.applyTransform(surface.ctx);
          const layerOrder = Math.max(0, this.layerManager.getLayers().findIndex(l => l.id === surface.layerId));
          const bandInfo = this.getLayerZBands(surface.layerId, layerOrder);
          const allSurfaceItems = this.collectLayerCanvasObjects(surface.layerId)
            .filter(obj => {
              const objBand = bandInfo.objectBandKey.get(obj.id) ?? surface.layerId;
              return objBand === surface.bandKey || !this.layerCanvases.has(objBand);
            })
            .map((obj, index) => ({ obj, index }))
            .sort((a, b) => compareZOrder(a.obj, b.obj, a.index, b.index));

          const draggedList = allSurfaceItems.filter(entry => this.selectionExcludeIds.has(entry.obj.id));
          let dragBounds: EraseBounds | null = null;
          let minDraggedPos = Number.POSITIVE_INFINITY;
          for (let i = 0; i < allSurfaceItems.length; i += 1) {
            const entry = allSurfaceItems[i];
            if (!this.selectionExcludeIds.has(entry.obj.id)) continue;
            if (i < minDraggedPos) minDraggedPos = i;
            const b = entry.obj.type === 'stroke'
              ? this.getCachedEraseBounds(entry.obj)
              : this.rotatedBoxBounds(entry.obj.x, entry.obj.y, entry.obj.width, entry.obj.height ?? 0, entry.obj.rotation || 0, entry.obj.type === 'shape' ? (entry.obj.strokeWidth || 2) / 2 + 2 : 2);
            dragBounds = dragBounds
              ? { left: Math.min(dragBounds.left, b.left), top: Math.min(dragBounds.top, b.top), right: Math.max(dragBounds.right, b.right), bottom: Math.max(dragBounds.bottom, b.bottom) }
              : b;
          }
          for (const { obj } of draggedList) {
            if (obj.type === 'image') this.imageManager.renderImage(surface.ctx, obj);
            else if (obj.type === 'stroke') this.renderTransformingStroke(surface.ctx, obj, t);
            else this.shapeManager.renderShape(surface.ctx, obj);
          }
          // Preserve exact visual stacking during drag: overpaint any non-selected
          // objects on this same surface that sit above the dragged item and overlap it.
          if (dragBounds && Number.isFinite(minDraggedPos)) {
            for (let i = minDraggedPos + 1; i < allSurfaceItems.length; i += 1) {
              const { obj } = allSurfaceItems[i];
              if (this.selectionExcludeIds.has(obj.id)) continue;
              const objBounds = obj.type === 'stroke'
                ? this.getCachedEraseBounds(obj)
                : this.rotatedBoxBounds(obj.x, obj.y, obj.width, obj.height ?? 0, obj.rotation || 0, obj.type === 'shape' ? (obj.strokeWidth || 2) / 2 + 2 : 2);
              if (!boundsOverlap(dragBounds, objBounds)) continue;
              if (obj.type === 'image') this.imageManager.renderImage(surface.ctx, obj);
              else if (obj.type === 'stroke') this.renderStroke(surface.ctx, obj);
              else this.shapeManager.renderShape(surface.ctx, obj);
            }
          }
          surface.ctx.restore();
        }
        const top = surfaces[surfaces.length - 1];
        if (this.selectionEngine) this.selectionEngine.renderSelection(top.ctx);
        this.renderTransientOverlays(top.ctx);
        deferredReady?.(true);
        completion?.();
        return;
      }
    }

    const profileStartedAt = gate0Profiler.isEnabled() ? performance.now() : 0;
    const historicalPoints = profileStartedAt
      ? this.strokes.reduce((sum, stroke) => sum + stroke.points.length, 0)
      : 0;
    // Clip every backing surface in page space, keeping its existing DPR transform.
    // Repaint all contributors inside the damage, preserving transparency and z-order.
    const skipBaseClear = this.useLayerPresentationOnly && this.layerCanvases.size > 0;
    const surfaces = dirty
      ? (skipBaseClear ? [...this.layerCanvases.values()] : [this.ctx, ...this.layerCanvases.values()])
      : [];
    const clearSurfaceDevice = (surface: CanvasRenderingContext2D) => {
      if (surface.canvas && surface.canvas.width > 0 && surface.canvas.height > 0 && typeof surface.resetTransform === 'function') {
        surface.save();
        surface.resetTransform();
        surface.clearRect(0, 0, surface.canvas.width, surface.canvas.height);
        surface.restore();
      } else {
        surface.clearRect(0, 0, this.canvasCssWidth, this.canvasCssHeight);
      }
    };
    let cullBounds = dirty;
    for (const surface of surfaces) {
      surface.save();
      const transform = surface.getTransform();
      this.viewport.applyTransform(surface);
      const pageTransform = surface.getTransform();
      const corners = [[dirty!.left,dirty!.top],[dirty!.right,dirty!.top],[dirty!.right,dirty!.bottom],[dirty!.left,dirty!.bottom]]
        .map(([x,y]) => ({x:pageTransform.a*x+pageTransform.c*y+pageTransform.e,y:pageTransform.b*x+pageTransform.d*y+pageTransform.f}));
      const maxW = surface.canvas?.width || Infinity;
      const maxH = surface.canvas?.height || Infinity;
      const left = Math.max(0, Math.floor(Math.min(...corners.map(p=>p.x)) - 2));
      const top = Math.max(0, Math.floor(Math.min(...corners.map(p=>p.y)) - 2));
      const right = Math.min(maxW, Math.ceil(Math.max(...corners.map(p=>p.x)) + 2));
      const bottom = Math.min(maxH, Math.ceil(Math.max(...corners.map(p=>p.y)) + 2));
      const inverse = pageTransform.inverse();
      const pageCorners = [[left,top],[right,top],[right,bottom],[left,bottom]].map(([x,y]) => ({
        x:inverse.a*x+inverse.c*y+inverse.e,y:inverse.b*x+inverse.d*y+inverse.f,
      }));
      cullBounds = {left:Math.min(cullBounds!.left,...pageCorners.map(p=>p.x)),top:Math.min(cullBounds!.top,...pageCorners.map(p=>p.y)),
        right:Math.max(cullBounds!.right,...pageCorners.map(p=>p.x)),bottom:Math.max(cullBounds!.bottom,...pageCorners.map(p=>p.y))};
      surface.resetTransform();
      if (right > left && bottom > top) surface.clearRect(left, top, right - left, bottom - top);
      surface.beginPath();
      surface.rect(left,top,Math.max(0, right-left),Math.max(0, bottom-top));
      surface.clip();
      surface.setTransform(transform);
    }
    if (!dirty && !skipBaseClear) clearSurfaceDevice(this.ctx);

    // Save context state before applying viewport transform
    // INVARIANT: All stroke points, shape bounds, and image rectangles exist strictly in Page Space.
    // Viewport zoom, pan offsets, and device pixel ratio (DPR) are applied via viewport.applyTransform(ctx).
    this.ctx.save();
    this.viewport.applyTransform(this.ctx);

    this.ctx.imageSmoothingEnabled = true;
    this.ctx.imageSmoothingQuality = dirty ? 'medium' : 'high';

    const windowBounds = this.viewport.getRenderWindowBounds();
    const sceneCullBounds = intersectBounds(windowBounds, cullBounds);
    const getBounds = boundsForStroke ?? (s => this.getCachedEraseBounds(s));
    const strokeQuery = boundsForStroke ? null : this.spatialIndex.query(sceneCullBounds, this.strokes);
    const candidateStrokes = strokeQuery ? strokeQuery.strokes : this.strokes;
    const exactStrokeFilter = strokeQuery ? strokeQuery.exactFilterApplied : false;

    // INVARIANT: Layer render order determines Z-index. Bottom layer (0) renders first.
    // Within each layer, objects render in unified ascending zIndex order across
    // images, strokes, and shapes, routed to their minimal DOM-interleaved band canvas.
    const layers = this.layerManager.getLayers();
    const bandSigs: string[] = [];
    const candidateStrokeIds = new Set(candidateStrokes.map(s => s.id));
    for (let order = 0; order < layers.length; order += 1) {
      const layer = layers[order];
      const canvasItems = this.collectLayerCanvasObjects(layer.id);
      const bandInfo = this.getLayerZBands(layer.id, order, canvasItems);
      if (layer.visible) bandSigs.push(bandInfo.signature);
      const layerCtxSet = new Set<CanvasRenderingContext2D>();
      for (const band of bandInfo.bands) {
        const bCtx = this.layerCanvases.get(band.canvasKey);
        if (bCtx) {
          if (!dirty) clearSurfaceDevice(bCtx);
          layerCtxSet.add(bCtx);
        }
      }
      const primaryLayerCtx = this.layerCanvases.get(layer.id);
      if (primaryLayerCtx && !dirty && !layerCtxSet.has(primaryLayerCtx)) {
        clearSurfaceDevice(primaryLayerCtx);
        layerCtxSet.add(primaryLayerCtx);
      }
      if (!layer.visible) continue;
      for (const c of layerCtxSet) {
        c.save();
        this.viewport.applyTransform(c);
        c.imageSmoothingEnabled = true;
        c.imageSmoothingQuality = dirty ? 'medium' : 'high';
      }
      const ordered = canvasItems
        .map((obj, index) => ({ obj, index }))
        .sort((a, b) => compareZOrder(a.obj, b.obj, a.index, b.index));
      for (const { obj } of ordered) {
        if (excludeIds && excludeIds.has(obj.id)) continue;
        const bandKey = bandInfo.objectBandKey.get(obj.id) ?? layer.id;
        const ctx = this.getBandCtx(layer.id, bandKey) ?? this.ctx;
        if (obj.type === 'image') {
          if (!this.viewport.intersectsRenderWindow(obj)) continue;
          if (sceneCullBounds && !objectIntersectsBounds(obj, sceneCullBounds)) continue;
          this.imageManager.renderImage(ctx, obj);
        } else if (obj.type === 'stroke') {
          if (!candidateStrokeIds.has(obj.id)) continue;
          if (!exactStrokeFilter && sceneCullBounds && !boundsOverlap(sceneCullBounds, getBounds(obj))) continue;
          this.renderStroke(ctx, obj);
        } else {
          if (!this.viewport.intersectsRenderWindow(obj)) continue;
          if (sceneCullBounds && !objectIntersectsBounds(obj, sceneCullBounds)) continue;
          this.shapeManager.renderShape(ctx, obj);
        }
      }
      if (this.livePreviewShape && (this.livePreviewShape.layerId ?? this.layerManager.getActiveLayerId()) === layer.id) {
        const topCtx = this.getTopBandSurfaceForLayer(layer.id)?.ctx ?? primaryLayerCtx ?? this.ctx;
        this.shapeManager.renderShape(topCtx, this.livePreviewShape);
      }
      for (const c of layerCtxSet) c.restore();
    }
    this.notifyIfBandLayoutChanged(bandSigs.join(';;'));

    // Restore context to undo viewport transform before rendering selection boxes
    // Actually SelectionEngine handles viewport transform internally, so we restore first.
    this.ctx.restore();

    const selectionSurfaces = this.selectionSurfaces();
    const topSurface = selectionSurfaces[selectionSurfaces.length - 1];
    if (this.selectionEngine) {
      this.selectionEngine.renderSelection(topSurface?.ctx ?? this.ctx);
    }
    this.renderTransientOverlays(topSurface?.ctx);
    for (const surface of surfaces) surface.restore();
    if (profileStartedAt) {
      const duration = performance.now() - profileStartedAt;
      gate0Profiler.event('drawing-redraw', duration, {
        strokes: this.strokes.length,
        points: historicalPoints,
        layers: this.layerManager.getLayers().length,
      });
      const active = gate0Profiler.getActive('ink-gesture') ?? gate0Profiler.getActive('eraser-gesture');
      gate0Profiler.increment(active, 'redrawCount');
      gate0Profiler.sample(active, 'redrawDurationMs', duration);
      gate0Profiler.increment(active, 'historicalStrokesTraversed', this.strokes.length);
      gate0Profiler.increment(active, 'historicalPointsTraversed', historicalPoints);
    }
    deferredReady?.(true);
    completion?.();
  }

  private renderTransientOverlays(context: CanvasRenderingContext2D | null | undefined = this.ctx): void {
    if (!context) return;
    this.renderRulerOverlay(context);
    this.renderLaserOverlay(context);
  }

  private redrawLaserFrame(): void {
    if (!this.ctx || !this.canvas) return;
    // Like wet ink, a DOM-backed laser owns a temporary presentation surface.
    // The committed scene stays untouched throughout motion and decay. Bare
    // canvas/export callers keep their existing composite rendering path.
    if (!this.canvas.parentElement || typeof document === 'undefined') {
      this.redraw();
      return;
    }
    if (!this.laserManager.getActiveTrail().length) {
      this.releaseLaserSurface();
      return;
    }
    const presentation = this.selectionSurfaces();
    const anchor = presentation[presentation.length - 1]?.canvas ?? this.canvas;
    if (!this.laserCanvas) {
      const canvas = document.createElement('canvas');
      canvas.width = anchor.width;
      canvas.height = anchor.height;
      canvas.setAttribute('aria-hidden', 'true');
      canvas.dataset.panvasLaserOverlay = '';
      const anchorZ = Number.parseInt(anchor.style.zIndex || '100', 10);
      Object.assign(canvas.style, { position: 'absolute', left: anchor.style.left || '0px',
        top: anchor.style.top || '0px', width: anchor.style.width || '100%',
        height: anchor.style.height || '100%', pointerEvents: 'none',
        zIndex: String(Number.isFinite(anchorZ) ? anchorZ + 1 : 100) });
      this.laserContext = canvas.getContext('2d');
      this.laserCanvas = canvas;
      anchor.insertAdjacentElement('afterend', canvas);
    } else if (this.laserCanvas.previousElementSibling !== anchor) {
      anchor.insertAdjacentElement('afterend', this.laserCanvas);
    }
    const context = this.laserContext;
    if (!context) return;
    context.resetTransform();
    context.clearRect(0, 0, this.laserCanvas.width, this.laserCanvas.height);
    context.setTransform(anchor.width / Math.max(1, anchor.clientWidth), 0, 0, anchor.height / Math.max(1, anchor.clientHeight), 0, 0);
    this.viewport.applyTransform(context);
    this.laserManager.render(context, this.viewport.getState().scale);
  }

  private releaseLaserSurface(): void {
    if (this.laserCanvas) {
      this.laserCanvas.remove();
      this.laserCanvas.width = this.laserCanvas.height = 0;
    }
    this.laserCanvas = null;
    this.laserContext = null;
  }

  private renderRulerOverlay(context: CanvasRenderingContext2D): void {
    if (!this.rulerManager.getState().enabled) return;
    const themeMode = typeof document !== 'undefined' && document.documentElement.classList.contains('dark')
      ? 'dark'
      : 'light';
    context.save();
    this.viewport.applyTransform(context);
    this.rulerManager.render(context, this.viewport.getState().scale, themeMode);
    context.restore();
  }

  private renderLaserOverlay(context: CanvasRenderingContext2D): void {
    if (this.canvas?.parentElement) {
      this.redrawLaserFrame();
      return;
    }
    if (this.laserManager.getActiveTrail().length === 0) return;
    context.save();
    this.viewport.applyTransform(context);
    this.laserManager.render(context, this.viewport.getState().scale);
    context.restore();
  }

  /**
   * Render a single stroke onto a context.
   * Used for both full redraws and live drawing previews.
   */
  private pencilSurface?: HTMLCanvasElement;
  // Geometry-only cache. Validation is O(1): selection commits and undo call
  // invalidateStrokeGeometry(), while every other scene edit replaces stroke
  // objects. Sampling every point here used to dominate dense-page redraws.
  private inkPaths = new WeakMap<Stroke, InkPathEntry>();
  private retainedInkPaths = new Map<string, InkPathEntry>();
  private strokeGeometryKey(stroke: Stroke): string {
    return `${stroke.centerline}/${stroke.tool}/${stroke.inkFamily}/${stroke.pattern}/${stroke.thickness}`;
  }
  private inkPath(stroke: Stroke): { path: Path2D; x: number; y: number } | null {
    if (stroke.id === '__live__' || typeof Path2D === 'undefined') return null;
    const key = this.strokeGeometryKey(stroke);
    const cached = this.inkPaths.get(stroke)
      ?? this.retainedInkPaths.get(stroke.id)
      ?? sharedInkPaths.get(stroke.points);
    if (cached && this.inkPathMatches(cached, stroke, key)) {
      this.inkPaths.set(stroke, cached);
      return cached;
    }
    // Path2D retains large coordinates with insufficient precision for narrow
    // pen caps, especially when intersecting a damage clip. Keep distant paths
    // local to their first sample; the existing viewport applies their origin.
    // Ordinary notebook paths retain their exact established rendering.
    const x = Math.abs(stroke.points[0].x) >= 2 ** 20 ? Math.trunc(stroke.points[0].x) : 0;
    const y = Math.abs(stroke.points[0].y) >= 2 ** 20 ? Math.trunc(stroke.points[0].y) : 0;
    const path = new Path2D();
    if (stroke.centerline === 'polyline' && stroke.tool === 'pen' && (!stroke.pattern || stroke.pattern === 'solid')) {
      const geometry = new PenGeometry();
      geometry.update(x || y ? stroke.points.map(point => ({ ...point, x: point.x - x, y: point.y - y })) : stroke.points, stroke.inkFamily === 'brush');
      geometry.trace(path, stroke, 0, stroke.points.length, false);
    } else {
      for (const polygon of buildInkFamilyGeometry(stroke)) {
        polygon.forEach((p,i) => i ? path.lineTo(p.x - x,p.y - y) : path.moveTo(p.x - x,p.y - y));
        path.closePath();
      }
    }
    const first = stroke.points[0];
    const last = stroke.points[stroke.points.length - 1];
    const entry: InkPathEntry = {
      key, path, x, y,
      length: stroke.points.length,
      firstX: first.x, firstY: first.y, firstPressure: first.pressure, firstT: first.t,
      lastX: last.x, lastY: last.y, lastPressure: last.pressure, lastT: last.t,
    };
    this.inkPaths.set(stroke, entry);
    sharedInkPaths.set(stroke.points, entry);
    // The path traversal already touched every sample. Warm the hit-testing
    // metrics here so the first selection/erase click does not pay a second
    // full-page scan after a page mount.
    this.getCachedStrokeMetrics(stroke);
    return { path, x, y };
  }
  private inkPathMatches(cached: InkPathEntry, stroke: Stroke, key: string): boolean {
    if (cached.key !== key || cached.length !== stroke.points.length) return false;
    const first = stroke.points[0];
    const last = stroke.points[stroke.points.length - 1];
    return cached.firstX === first.x && cached.firstY === first.y
      && cached.firstPressure === first.pressure && cached.firstT === first.t
      && cached.lastX === last.x && cached.lastY === last.y
      && cached.lastPressure === last.pressure && cached.lastT === last.t;
  }
  private fillInkPath(ctx: CanvasRenderingContext2D, path: { path: Path2D; x: number; y: number }): void {
    if (path.x || path.y) {
      // Compose the cancelling origins in double precision before sending the
      // small final matrix to the canvas rasterizer.
      const transform = ctx.getTransform();
      transform.translateSelf(path.x, path.y);
      ctx.setTransform(transform);
    }
    ctx.fill(path.path);
  }

  private renderTransformingStroke(ctx: CanvasRenderingContext2D, stroke: Stroke, t?: any): void {
    const cached = this.retainedInkPaths.get(stroke.id) ?? this.inkPaths.get(stroke);
    const color = this.fullDarkView ? fullDarkInkColor(stroke.color) : stroke.color;
    ctx.save();
    if (t) {
      if (t.mode === 'move') {
        ctx.translate(t.dx, t.dy);
      } else if (t.mode === 'rotate' && t.center && t.cos !== undefined && t.sin !== undefined) {
        const deltaRad = Math.atan2(t.sin, t.cos);
        ctx.translate(t.center.x, t.center.y);
        ctx.rotate(deltaRad);
        ctx.translate(-t.center.x, -t.center.y);
      } else if (t.mode === 'scale' && t.scaleX !== undefined && t.scaleY !== undefined && t.transX !== undefined && t.transY !== undefined) {
        ctx.translate(t.transX, t.transY);
        ctx.scale(t.scaleX, t.scaleY);
        ctx.translate(-t.transX, -t.transY);
      }
    }
    if (!cached) {
      this.renderStroke(ctx, stroke);
      ctx.restore();
      return;
    }
    traceInkClip(ctx, stroke);
    ctx.globalAlpha = stroke.opacity;
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = color;
    this.fillInkPath(ctx, cached);
    ctx.restore();
  }

  private renderDot(
    ctx: CanvasRenderingContext2D,
    point: StrokePoint,
    tool: DrawingToolId,
    color: string,
    thickness: number,
    opacity: number,
    _inkFamily?: InkFamily,
  ): void {
    ctx.save();
    ctx.globalAlpha = opacity;
    ctx.fillStyle = color;
    ctx.strokeStyle = color;

    if (tool === 'highlighter') {
      ctx.globalCompositeOperation = 'multiply';
      ctx.globalAlpha *= 0.4;
      const size = Math.max(8, thickness * 6);
      ctx.fillRect(point.x - size / 2, point.y - size / 2, size, size);
    } else if (tool === 'pencil') {
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha *= 0.75;
      const radius = Math.max(0.3, thickness * (point.pressure ?? 0.5) * 0.75);
      ctx.beginPath();
      ctx.arc(point.x, point.y, radius, 0, Math.PI * 2);
      ctx.fill();
    } else if (tool === 'marker') {
      ctx.globalCompositeOperation = 'source-over';
      const radius = Math.max(2, thickness * 1.5);
      ctx.beginPath();
      ctx.arc(point.x, point.y, radius, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.globalCompositeOperation = 'source-over';
      const radius = Math.max(0.5, thickness * (point.pressure ?? 0.5));
      ctx.beginPath();
      ctx.arc(point.x, point.y, radius, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();
  }

  renderStroke(ctx: CanvasRenderingContext2D, stroke: Stroke): void {
    const { points, thickness, opacity, tool } = stroke;
    const color = this.fullDarkView ? fullDarkInkColor(stroke.color) : stroke.color;
    if (!points || points.length === 0) return;
    if (stroke.centerline === 'polyline' && tool === 'pen' && (!stroke.pattern || stroke.pattern === 'solid')) {
      ctx.save();
      traceInkClip(ctx, stroke);
      ctx.globalAlpha = opacity;
      ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = color;
      const path = this.inkPath(stroke);
      if (path) this.fillInkPath(ctx, path);
      else {
        const geometry = new PenGeometry();
        geometry.update(points);
        ctx.beginPath();
        geometry.trace(ctx, stroke);
        ctx.fill();
      }
      ctx.restore();
      return;
    }
    if (points.length === 1) {
      ctx.save();
      traceInkClip(ctx, stroke);
      if (stroke.inkFamily) {
        ctx.globalCompositeOperation = 'source-over';
        ctx.globalAlpha = opacity;
        ctx.fillStyle = color;
        const width = inkSampleWidths(stroke)[0];
        const point = points[0];
        if (stroke.inkFamily === 'felt') ctx.fillRect(point.x - width / 2, point.y - width / 2, width, width);
        else {
          ctx.beginPath();
          ctx.arc(point.x, point.y, width / 2, 0, Math.PI * 2);
          ctx.fill();
        }
      } else this.renderDot(ctx, points[0], tool, color, thickness, opacity);
      ctx.restore();
      return;
    }

    ctx.save();
    traceInkClip(ctx, stroke);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.globalAlpha = opacity;
    ctx.setLineDash([]);

    if (stroke.inkFamily) {
      ctx.fillStyle = color;
      const path = this.inkPath(stroke);
      if (path) { this.fillInkPath(ctx, path); ctx.restore(); return; }
      ctx.beginPath();
      for (const polygon of buildInkFamilyGeometry(stroke)) {
        polygon.forEach((point, i) => i === 0 ? ctx.moveTo(point.x, point.y) : ctx.lineTo(point.x, point.y));
        ctx.closePath();
      }
      ctx.fill(); ctx.restore(); return;
    }
    if (stroke.pattern === 'dashed'  || stroke.pattern === 'dotted') {
      this.renderPatternedStroke(ctx, this.displayStroke(stroke));
      ctx.restore();
      return;
    }

    switch (tool) {
      case 'pen':
        this.renderPenStroke(ctx, points, color, thickness);
        break;
      case 'pencil':
        if (!stroke.inkClip?.length) {
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          this.renderPencilStroke(ctx, points, color, thickness);
          break;
        }
        // Rasterize the original grain before applying the retained vector domain.
        // Skia clips stroked thin lines before rasterizing, changing their grain
        // even far inside a clip. This transient surface keeps that coverage stable;
        // only vector contours (never this bitmap) are persisted.
        this.pencilSurface ??= document.createElement('canvas');
        if (this.pencilSurface.width !== ctx.canvas.width) this.pencilSurface.width = ctx.canvas.width;
        if (this.pencilSurface.height !== ctx.canvas.height) this.pencilSurface.height = ctx.canvas.height;
        {
          const pencil = this.pencilSurface.getContext('2d');
          if (!pencil) break;
          pencil.resetTransform();
          pencil.clearRect(0, 0, pencil.canvas.width, pencil.canvas.height);
          pencil.save();
          pencil.setTransform(ctx.getTransform());
          pencil.globalAlpha = opacity;
          pencil.lineCap = 'round';
          pencil.lineJoin = 'round';
          this.renderPencilStroke(pencil, points, color, thickness);
          pencil.restore();
          ctx.resetTransform();
          ctx.globalAlpha = 1;
          ctx.drawImage(this.pencilSurface, 0, 0);
        }
        break;
      case 'highlighter':
        this.renderHighlighterStroke(ctx, points, color, thickness);
        break;
      case 'marker':
        this.renderMarkerStroke(ctx, points, color, thickness);
        break;
      case 'eraser':
        this.renderEraserStroke(ctx, points, thickness);
        break;
      case 'laser':
        // Laser trails are rendered only by LaserManager and are never strokes.
        break;
    }

    ctx.restore();
  }

  private renderPatternedStroke(ctx: CanvasRenderingContext2D, stroke: Stroke): void {
    const pattern = stroke.pattern as Exclude<StrokePattern, 'solid'>;
    const geometry = buildStrokePatternGeometry(stroke.points, pattern, stroke.thickness);
    const pressureAware = stroke.tool === 'pen' || stroke.tool === 'pencil';
    const widthMultiplier = stroke.tool === 'highlighter' ? 6 : stroke.tool === 'marker' ? 3 : stroke.tool === 'pencil' ? 1.5 : 2;
    const minimumWidth = stroke.tool === 'highlighter' ? 8 : stroke.tool === 'marker' ? 4 : 0.5;
    const renderedWidth = (pressure: number) => Math.max(
      minimumWidth,
      stroke.thickness * widthMultiplier * (pressureAware ? pressure : 1),
    );

    ctx.strokeStyle = stroke.color;
    ctx.fillStyle = stroke.color;
    ctx.globalCompositeOperation = stroke.tool === 'highlighter' ? 'multiply' : 'source-over';
    if (stroke.tool === 'highlighter') ctx.globalAlpha *= 0.4;
    if (stroke.tool === 'pencil') ctx.globalAlpha *= 0.75;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (pattern === 'dotted') {
      for (const point of geometry.dots) {
        ctx.beginPath();
        ctx.arc(point.x, point.y, renderedWidth(point.pressure) / 2, 0, Math.PI * 2);
        ctx.fill();
      }
      return;
    }

    for (const dash of geometry.dashes) {
      if (dash.length < 2) continue;
      ctx.beginPath();
      ctx.lineWidth = renderedWidth(dash.reduce((sum, point) => sum + point.pressure, 0) / dash.length);
      ctx.moveTo(dash[0].x, dash[0].y);
      for (let index = 1; index < dash.length; index += 1) ctx.lineTo(dash[index].x, dash[index].y);
      ctx.stroke();
    }
  }

  // ---- Pen: smooth pressure-variable strokes ----

  private renderPenStroke(ctx: CanvasRenderingContext2D, points: StrokePoint[], color: string, baseThickness: number): void {
    ctx.strokeStyle = color;
    ctx.globalCompositeOperation = 'source-over';

    // Draw variable-width segments
    for (let i = 1; i < points.length; i++) {
      const prev = points[i - 1];
      const curr = points[i];
      const width = baseThickness * curr.pressure * 2;

      ctx.beginPath();
      ctx.lineWidth = Math.max(0.5, width);
      ctx.moveTo(prev.x, prev.y);

      // Use quadratic curve for smoothness if we have a next point
      if (i + 1 < points.length) {
        const next = points[i + 1];
        const midX = (curr.x + next.x) / 2;
        const midY = (curr.y + next.y) / 2;
        ctx.quadraticCurveTo(curr.x, curr.y, midX, midY);
      } else {
        ctx.lineTo(curr.x, curr.y);
      }

      ctx.stroke();
    }
  }

  // ---- Pencil: jittered edges, slightly grainy ----

  private renderPencilStroke(ctx: CanvasRenderingContext2D, points: StrokePoint[], color: string, baseThickness: number): void {
    ctx.strokeStyle = color;
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha *= 0.75; // Pencil is slightly transparent

    // Draw multiple thin overlapping lines for grainy effect
    const passes = 2;
    for (let pass = 0; pass < passes; pass++) {
      ctx.beginPath();
      for (let i = 0; i < points.length; i++) {
        const p = points[i];
        const width = baseThickness * p.pressure * 1.5;
        ctx.lineWidth = Math.max(0.3, width / passes);

        // Point identity, not the local array index, owns the grain. Splitting a stroke
        // therefore cannot change the appearance of points outside the erased region.
        const jittered = getPencilRenderPoint(p, pass);

        if (i === 0) {
          ctx.moveTo(jittered.x, jittered.y);
        } else {
          ctx.lineTo(jittered.x, jittered.y);
        }
      }
      ctx.stroke();
    }
  }

  // ---- Highlighter: multiply blending, wide semi-transparent ----

  private renderHighlighterStroke(ctx: CanvasRenderingContext2D, points: StrokePoint[], color: string, baseThickness: number): void {
    ctx.strokeStyle = color;
    ctx.globalCompositeOperation = 'multiply';
    ctx.globalAlpha *= 0.4;
    ctx.lineWidth = Math.max(8, baseThickness * 6);
    ctx.lineCap = 'square';

    ctx.beginPath();
    for (let i = 0; i < points.length; i++) {
      const p = points[i];
      if (i === 0) {
        ctx.moveTo(p.x, p.y);
      } else {
        ctx.lineTo(p.x, p.y);
      }
    }
    ctx.stroke();
  }

  // ---- Marker: solid wide strokes, flat caps, no pressure ----

  private renderMarkerStroke(ctx: CanvasRenderingContext2D, points: StrokePoint[], color: string, baseThickness: number): void {
    ctx.strokeStyle = color;
    ctx.globalCompositeOperation = 'source-over';
    ctx.lineWidth = Math.max(4, baseThickness * 3);
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'bevel';

    ctx.beginPath();
    for (let i = 0; i < points.length; i++) {
      const p = points[i];
      if (i === 0) {
        ctx.moveTo(p.x, p.y);
      } else {
        ctx.lineTo(p.x, p.y);
      }
    }
    ctx.stroke();
  }

  // ---- Eraser: pixel punch-out ----

  private renderEraserStroke(ctx: CanvasRenderingContext2D, points: StrokePoint[], baseThickness: number): void {
    ctx.globalCompositeOperation = 'destination-out';
    ctx.lineWidth = Math.max(2, baseThickness * 3);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.globalAlpha = 1;

    ctx.beginPath();
    for (let i = 0; i < points.length; i++) {
      const p = points[i];
      if (i === 0) {
        ctx.moveTo(p.x, p.y);
      } else {
        ctx.lineTo(p.x, p.y);
      }
    }
    ctx.stroke();
  }

  // ---- Live Drawing Preview ----

  /** Start a wet-ink session. Solid pens leave the committed scene untouched;
   * patterned/non-pen previews allocate their legacy snapshot lazily. */
  beginLiveStroke(trace: HandwritingTrace | null = null): void {
    this.endLiveStroke();
    this.cancelOverviewSync();
    this.isLiveDrawing = true;
    this.liveTrace = trace;
    this.lastFrameAt = 0;
    this.lastLegacyDirtyRect = null;
  }

  private ensureLegacySnapshot(): void {
    if (!this.canvas || !this.ctx) return;
    if (this.liveSnapshotCanvas) return;
    const startedAt = gate0Profiler.isEnabled() ? performance.now() : 0;
    this.isLiveDrawing = true;
    const topBand = this.getTopBandSurfaceForLayer(this.layerManager.getActiveLayerId());
    const targetCtx = topBand?.ctx ?? this.ctx;
    const targetCanvas = targetCtx.canvas;
    if (!this.liveSnapshotCanvas) {
      this.liveSnapshotCanvas = document.createElement('canvas');
    }
    if (this.liveSnapshotCanvas.width !== targetCanvas.width || this.liveSnapshotCanvas.height !== targetCanvas.height) {
      this.liveSnapshotCanvas.width = targetCanvas.width;
      this.liveSnapshotCanvas.height = targetCanvas.height;
    }
    const snapCtx = this.liveSnapshotCanvas.getContext('2d');
    if (snapCtx) {
      snapCtx.resetTransform();
      const clearStartedAt = gate0Profiler.isEnabled() ? performance.now() : 0;
      snapCtx.clearRect(0, 0, targetCanvas.width, targetCanvas.height);
      const clearMs = clearStartedAt ? performance.now() - clearStartedAt : 0;
      const drawStartedAt = gate0Profiler.isEnabled() ? performance.now() : 0;
      snapCtx.drawImage(targetCanvas, 0, 0);
      const active = gate0Profiler.getActive('ink-gesture');
      gate0Profiler.sample(active, 'beginSnapshotClearMs', clearMs);
      gate0Profiler.sample(active, 'beginSnapshotDrawImageMs', drawStartedAt ? performance.now() - drawStartedAt : 0);
      gate0Profiler.increment(active, 'snapshotPixelsCopied', targetCanvas.width * targetCanvas.height);
      gate0Profiler.annotate(active, {
        canvasBackingWidth: targetCanvas.width,
        canvasBackingHeight: targetCanvas.height,
        canvasBackingPixels: targetCanvas.width * targetCanvas.height,
        effectiveDpr: window.devicePixelRatio || 1,
        layerCount: this.layerManager.getLayers().length,
        beginLiveStrokeMs: startedAt ? performance.now() - startedAt : 0,
      });
    }
  }

  releaseSpareWetInk(): void {
    if (this.spareWetInkTimer !== null) clearTimeout(this.spareWetInkTimer);
    this.spareWetInkTimer = null;
    this.spareWetInk?.dispose();
    this.spareWetInk = null;
  }

  /** Remove wet presentation immediately; reuse its buffers only during a
   * short handwriting burst, then release the backing memory when idle. */
  endLiveStroke(): void {
    if (this.liveFrame !== null) cancelAnimationFrame(this.liveFrame);
    this.liveFrame = null;
    this.pendingInk = null;
    this.lastLiveInk = null;
    this.livePreviewShape = null;
    if (this.wetInk) {
      this.releaseSpareWetInk();
      if (this.wetInk.target.canvas.isConnected) {
        this.wetInk.pause();
        this.spareWetInk = this.wetInk;
        this.spareWetInkTimer = setTimeout(() => this.releaseSpareWetInk(), 5_000);
      } else this.wetInk.dispose();
    }
    this.wetInk = null;
    this.liveTrace = null;
    this.isLiveDrawing = false;
    this.lastLegacyDirtyRect = null;
    this.releasePencilSurface();
    if (this.liveSnapshotCanvas) {
      this.liveSnapshotCanvas.width = 0;
      this.liveSnapshotCanvas.height = 0;
      this.liveSnapshotCanvas = null;
    }
  }

  private ensureWetInk(ctx: CanvasRenderingContext2D, zIndexOverride?: string): WetInkSurface {
    ctx.save();
    this.viewport.applyTransform(ctx);
    const transform = ctx.getTransform();
    ctx.restore();
    if (this.wetInk && !this.wetInk.matches(ctx)) {
      this.wetInk.dispose();
      this.wetInk = null;
    }
    if (!this.wetInk) {
      if (this.spareWetInk?.matches(ctx)) {
        if (this.spareWetInkTimer !== null) clearTimeout(this.spareWetInkTimer);
        this.spareWetInkTimer = null;
        this.wetInk = this.spareWetInk;
        this.spareWetInk = null;
        this.wetInk.resume(transform);
      } else {
        this.releaseSpareWetInk();
        this.wetInk = new WetInkSurface(ctx, transform, zIndexOverride);
      }
    } else {
      this.wetInk.resume(transform);
    }
    if (zIndexOverride) this.wetInk.setZIndex(zIndexOverride);
    return this.wetInk;
  }

  private shapePreviewBounds(shape: Shape): InkBounds {
    let minX = Math.min(shape.x, shape.x + shape.width);
    let maxX = Math.max(shape.x, shape.x + shape.width);
    let minY = Math.min(shape.y, shape.y + shape.height);
    let maxY = Math.max(shape.y, shape.y + shape.height);
    if (shape.rotation) {
      const cx = (minX + maxX) / 2;
      const cy = (minY + maxY) / 2;
      const r = Math.hypot((maxX - minX) / 2, (maxY - minY) / 2);
      minX = cx - r;
      maxX = cx + r;
      minY = cy - r;
      maxY = cy + r;
    }
    const pad = Math.max(8, (shape.strokeWidth ?? 2) * 3 + 24);
    return { left: minX - pad, top: minY - pad, right: maxX + pad, bottom: maxY + pad };
  }

  /** Present a transient snapped shape while the pointer is held, before commit. */
  renderLiveShapePreview(shape: Shape): void {
    if (!this.ctx || !this.canvas) return;
    if (this.liveFrame !== null) {
      cancelAnimationFrame(this.liveFrame);
      this.liveFrame = null;
    }
    this.pendingInk = null;
    this.livePreviewShape = shape;
    const topBand = this.getTopBandSurfaceForLayer(this.layerManager.getActiveLayerId());
    const ctx = topBand?.ctx ?? this.ctx;
    if (ctx.canvas?.parentElement && !this.liveSnapshotCanvas) {
      const surface = this.ensureWetInk(ctx, topBand ? String(topBand.wetInkZIndex) : undefined);
      surface.renderPreview(
        previewCtx => this.shapeManager.renderShape(previewCtx, shape),
        this.shapePreviewBounds(shape),
      );
      return;
    }
    if (this.liveSnapshotCanvas) {
      ctx.save();
      ctx.resetTransform();
      ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
      ctx.drawImage(this.liveSnapshotCanvas, 0, 0);
      ctx.restore();
      ctx.save();
      this.viewport.applyTransform(ctx);
      this.shapeManager.renderShape(ctx, shape);
      ctx.restore();
      const surfaces = this.selectionSurfaces();
      this.renderTransientOverlays(surfaces[surfaces.length - 1]?.ctx ?? this.ctx);
      return;
    }
    this.redraw();
  }

  clearLiveShapePreview(): void {
    if (this.liveFrame !== null) {
      cancelAnimationFrame(this.liveFrame);
      this.liveFrame = null;
    }
    this.pendingInk = null;
    const hadPreview = this.livePreviewShape !== null;
    this.livePreviewShape = null;
    if (this.wetInk) {
      this.wetInk.pause();
      return;
    }
    if (this.liveSnapshotCanvas && this.ctx) {
      const ctx = this.layerCanvases.get(this.layerManager.getActiveLayerId()) ?? this.ctx;
      ctx.save();
      ctx.resetTransform();
      ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
      ctx.drawImage(this.liveSnapshotCanvas, 0, 0);
      ctx.restore();
      const surfaces = this.selectionSurfaces();
      this.renderTransientOverlays(surfaces[surfaces.length - 1]?.ctx ?? this.ctx);
      return;
    }
    if (hadPreview) this.redraw();
  }

  /** One presentation per frame; all accepted geometry remains in points. */
  renderLiveStroke(points: StrokePoint[], tool: DrawingToolId, color: string, thickness: number,
    opacity: number, pattern: StrokePattern = 'solid', inkFamily?: InkFamily, _liveTip?: StrokePoint, revisedFrom = Infinity,
    predictedPoints?: readonly StrokePoint[]): void {
    if (!this.ctx || !this.canvas) return;
    this.livePreviewShape = null;
    this.liveStrokeScratch.points = points;
    this.liveStrokeScratch.tool = tool;
    this.liveStrokeScratch.color = color;
    this.liveStrokeScratch.thickness = thickness;
    this.liveStrokeScratch.opacity = opacity;
    this.liveStrokeScratch.pattern = pattern;
    this.liveStrokeScratch.inkFamily = inkFamily;
    this.pendingInk = this.liveStrokeScratch;
    this.pendingLiveRevisionFrom = Math.min(this.pendingLiveRevisionFrom, revisedFrom);
    this.pendingPredictedPoints = predictedPoints;
    this.lastLiveInk = this.pendingInk;
    const ctx = this.layerCanvases.get(this.layerManager.getActiveLayerId()) ?? this.ctx;
    const isFastWetInk = tool === 'pen' && pattern === 'solid' && Boolean(ctx.canvas.parentElement);
    // Paint pen-down immediately (0ms initial mark), then coalesce high-Hz
    // pointerrawupdate/pointermove bursts to 1 GPU flush per vsync so Skia's
    // command buffer never saturates across continuous writing while all 240Hz
    // coalesced samples remain intact in points.
    if (typeof requestAnimationFrame !== 'function' || (isFastWetInk && (!this.wetInk || points.length <= 1))) {
      if (this.liveFrame !== null) {
        cancelAnimationFrame(this.liveFrame);
        this.liveFrame = null;
      }
      this.frameQueuedAt = 0;
      this.flushLiveInk();
      return;
    }
    if (this.liveFrame !== null) return;
    this.frameQueuedAt = performance.now();
    this.liveFrame = requestAnimationFrame(() => {
      this.liveFrame = null;
      this.flushLiveInk();
    });
  }
  /** Rebuild presentation atomically; logical samples and pointer capture stay owned. */
  rebaseLiveSurface(skipRedraw = false): void {
    const stroke = this.lastLiveInk, trace = this.liveTrace, previewShape = this.livePreviewShape;
    this.endLiveStroke(); this.releaseSpareWetInk();
    if (!skipRedraw) this.redraw();
    if (previewShape) {
      this.liveTrace = trace;
      this.renderLiveShapePreview(previewShape);
      return;
    }
    if (!stroke) return;
    this.liveTrace = trace;
    this.renderLiveStroke(stroke.points, stroke.tool, stroke.color, stroke.thickness, stroke.opacity, stroke.pattern, stroke.inkFamily);
    this.flushLiveInk();
  }

  private overlayCompositeFor(stroke: Stroke): { opacity: number; blendMode: 'source-over' | 'multiply' } {
    if (stroke.tool === 'highlighter') {
      return { opacity: stroke.opacity * 0.4, blendMode: 'multiply' };
    }
    return { opacity: stroke.opacity, blendMode: 'source-over' };
  }

  private overlayStrokeBounds(stroke: Stroke): InkBounds | null {
    const halfWidth = stroke.tool === 'highlighter'
      ? Math.max(8, stroke.thickness * 6) * 0.5 + 8
      : stroke.tool === 'marker'
        ? Math.max(4, stroke.thickness * 3) * 0.5 + 8
        : Math.max(4, stroke.thickness * 2.5 + 8);
    const bounds = eraseBoundsWithHalfWidth(stroke, halfWidth);
    return isEmptyBounds(bounds) ? null : bounds;
  }

  private drawOverlayStroke(ctx: CanvasRenderingContext2D, stroke: Stroke): void {
    const display = this.displayStroke(stroke);
    const color = this.fullDarkView ? fullDarkInkColor(display.color) : display.color;
    const { points, thickness, tool } = display;
    if (!points || points.length === 0) return;

    ctx.save();
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.setLineDash([]);

    if (points.length === 1) {
      if (tool === 'highlighter') {
        ctx.fillStyle = color;
        const size = Math.max(8, thickness * 6);
        ctx.fillRect(points[0].x - size / 2, points[0].y - size / 2, size, size);
      } else {
        this.renderDot(ctx, points[0], tool, color, thickness, 1, display.inkFamily);
      }
      ctx.restore();
      return;
    }

    if (display.pattern === 'dashed' || display.pattern === 'dotted') {
      const pattern = display.pattern as Exclude<StrokePattern, 'solid'>;
      const geometry = buildStrokePatternGeometry(points, pattern, thickness);
      const pressureAware = tool === 'pen' || tool === 'pencil';
      const widthMultiplier = tool === 'highlighter' ? 6 : tool === 'marker' ? 3 : tool === 'pencil' ? 1.5 : 2;
      const minimumWidth = tool === 'highlighter' ? 8 : tool === 'marker' ? 4 : 0.5;
      const renderedWidth = (pressure: number) => Math.max(
        minimumWidth,
        thickness * widthMultiplier * (pressureAware ? pressure : 1),
      );
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      if (tool === 'pencil') ctx.globalAlpha = 0.75;
      if (pattern === 'dotted') {
        for (const point of geometry.dots) {
          ctx.beginPath();
          ctx.arc(point.x, point.y, renderedWidth(point.pressure) / 2, 0, Math.PI * 2);
          ctx.fill();
        }
      } else {
        for (const dash of geometry.dashes) {
          if (dash.length < 2) continue;
          ctx.beginPath();
          ctx.lineWidth = renderedWidth(dash.reduce((sum, point) => sum + point.pressure, 0) / dash.length);
          ctx.moveTo(dash[0].x, dash[0].y);
          for (let index = 1; index < dash.length; index += 1) ctx.lineTo(dash[index].x, dash[index].y);
          ctx.stroke();
        }
      }
      ctx.restore();
      return;
    }

    switch (tool) {
      case 'highlighter': {
        ctx.strokeStyle = color;
        ctx.lineWidth = Math.max(8, thickness * 6);
        ctx.lineCap = 'square';
        ctx.beginPath();
        for (let i = 0; i < points.length; i++) {
          const p = points[i];
          if (i === 0) ctx.moveTo(p.x, p.y);
          else ctx.lineTo(p.x, p.y);
        }
        ctx.stroke();
        break;
      }
      case 'marker':
        this.renderMarkerStroke(ctx, points, color, thickness);
        break;
      case 'pencil':
        this.renderPencilStroke(ctx, points, color, thickness);
        break;
      case 'pen':
        this.renderPenStroke(ctx, points, color, thickness);
        break;
    }
    ctx.restore();
  }

  private flushLiveInk(finalizing = false): void {
    const stroke = this.pendingInk;
    if (!stroke || !this.ctx || !this.canvas) return;
    this.pendingInk = null;
    const revisedFrom = this.pendingLiveRevisionFrom;
    this.pendingLiveRevisionFrom = Infinity;
    const predictedPoints = this.pendingPredictedPoints;
    this.pendingPredictedPoints = undefined;
    const start = performance.now();
    const activeLayerId = this.layerManager.getActiveLayerId();
    const topBand = this.getTopBandSurfaceForLayer(activeLayerId);
    const ctx = topBand?.ctx ?? this.ctx;
    const wetZ = topBand ? String(topBand.wetInkZIndex) : undefined;
    const trace = this.liveTrace;
    if (stroke.tool === 'pen' && stroke.pattern === 'solid' && ctx.canvas.parentElement) {
      const work = this.ensureWetInk(ctx, wetZ).render(this.displayStroke(stroke), revisedFrom, predictedPoints);
      if (trace) {
        trace.counters.wetPrimitives = (trace.counters.wetPrimitives ?? 0) + work.primitives;
        trace.counters.wetDirtyPixels = (trace.counters.wetDirtyPixels ?? 0) + work.dirtyPixels;
        trace.counters.wetRebuilds = (trace.counters.wetRebuilds ?? 0) + Number(work.rebuilt);
      }
    } else if (
      ctx.canvas.parentElement
      && !this.liveSnapshotCanvas
      && stroke.tool !== 'eraser'
      && stroke.tool !== 'laser'
    ) {
      // Route highlighter, marker, pencil, and patterned pen through the same
      // isolated GPU WetInkSurface overlay so images are never copied or mutated
      // during live writing.
      const composite = this.overlayCompositeFor(stroke);
      const bounds = this.overlayStrokeBounds(stroke);
      this.ensureWetInk(ctx, wetZ).renderOverlayStroke(
        overlayCtx => this.drawOverlayStroke(overlayCtx, stroke),
        bounds,
        composite.opacity,
        composite.blendMode,
      );
    } else {
      // Headless / offscreen fallback without DOM overlay support.
      this.ensureLegacySnapshot();
      this.paintLegacyLiveStroke(stroke.points, stroke.tool, stroke.color, stroke.thickness,
        stroke.opacity, stroke.pattern, stroke.inkFamily);
    }
    if (trace) {
      const sample = (name: string, value: number) => (trace.timings[name] ??= []).push(value);
      sample('wetRenderMs', performance.now() - start);
      if (!finalizing) sample('scheduledFrameDelayMs', this.frameQueuedAt ? start - this.frameQueuedAt : 0);
      const raw = trace.raw[trace.raw.length - 1];
      if (raw && start >= raw.timeStamp) sample('eventToFrameMs', start - raw.timeStamp);
      if (this.lastFrameAt && !finalizing) sample('activeFrameIntervalMs', start - this.lastFrameAt);
      trace.frames.push({ time: start, phase: finalizing ? 'commit' : 'frame', points: stroke.points.length,
        terminal: { ...stroke.points[stroke.points.length - 1] } });
      // Preserve exactly what the renderer consumed, including chronological rebuilds.
      if (trace.renderedSource !== stroke.points) trace.rendered = [];
      trace.renderedSource = stroke.points;
      for (let i = trace.rendered.length; i < stroke.points.length; i++) trace.rendered.push({ ...stroke.points[i] });
    }
    this.lastFrameAt = start;
  }

  /** Commit the new mark once. Existing page pixels remain authoritative. */
  commitLiveStroke(stroke: Stroke): void {
    if (!this.ctx || !this.canvas) return;
    const strokeLayerId = stroke.layerId ?? this.layerManager.getActiveLayerId();
    const layerOrder = Math.max(0, this.layerManager.getLayers().findIndex(l => l.id === strokeLayerId));
    const bandInfo = this.getLayerZBands(strokeLayerId, layerOrder);
    const targetBandKey = bandInfo.objectBandKey.get(stroke.id) ?? strokeLayerId;
    const targetBandCtx = this.layerCanvases.get(targetBandKey);
    const needsBandMount = Boolean(targetBandKey !== strokeLayerId && !targetBandCtx);
    const ctx = targetBandCtx ?? this.layerCanvases.get(strokeLayerId) ?? this.ctx;
    const strokeBounds = eraseBounds(stroke);
    const isSolidPen = stroke.tool === 'pen' && (!stroke.pattern || stroke.pattern === 'solid');
    const canUseDomOverlay = Boolean(ctx.canvas.parentElement)
      && !this.liveSnapshotCanvas
      && stroke.tool !== 'eraser'
      && stroke.tool !== 'laser';
    // Offscreen / legacy fallback modifies the dry surface directly.
    if (!canUseDomOverlay || needsBandMount) {
      this.notifyIfBandLayoutChanged(this.getCombinedBandSignature());
      this.redraw(strokeBounds);
      return;
    }
    // Shapes or objects strictly above this stroke overlapping its bounds require dirty repaint.
    if (this.shapeManager.getShapes().some(shape =>
      (shape.layerId ?? DEFAULT_PAGE_LAYER_ID) === strokeLayerId
      && compareZOrder(shape, stroke) > 0
      && objectIntersectsBounds(shape, strokeBounds))) {
      this.redraw(strokeBounds);
      return;
    }
    if (this.liveFrame !== null) {
      cancelAnimationFrame(this.liveFrame);
      this.liveFrame = null;
    }
    this.pendingInk = stroke;
    this.flushLiveInk(true);
    if (isSolidPen) {
      if (this.wetInk && this.wetInk.target === ctx) this.wetInk.commit(this.displayStroke(stroke));
      else {
        ctx.save();
        this.viewport.applyTransform(ctx);
        this.renderStroke(ctx, stroke);
        ctx.restore();
      }
    } else if (this.wetInk && this.wetInk.target === ctx) {
      const composite = this.overlayCompositeFor(stroke);
      this.wetInk.commitOverlay(composite.opacity, composite.blendMode);
    } else {
      ctx.save();
      this.viewport.applyTransform(ctx);
      this.renderStroke(ctx, stroke);
      ctx.restore();
    }
    if (this.rulerManager.getState().enabled || this.laserManager.getActiveTrail().length > 0) {
      const surfaces = this.selectionSurfaces();
      this.renderTransientOverlays(surfaces[surfaces.length - 1]?.ctx ?? this.ctx);
    }
  }

  /**
   * Draw a stroke-in-progress onto the canvas without adding it to the stroke list.
   * Call this during pointerdown and pointermove for immediate live feedback.
   * After pointerup, call addStroke() and redraw().
   */
  private paintLegacyLiveStroke(
    points: StrokePoint[],
    tool: DrawingToolId,
    color: string,
    thickness: number,
    opacity: number,
    pattern: StrokePattern = 'solid',
    inkFamily?: InkFamily,
    liveTip?: StrokePoint,
  ): void {
    if (!this.ctx || !this.canvas) return;
    const active = gate0Profiler.getActive('ink-gesture');
    const liveStartedAt = gate0Profiler.isEnabled() ? performance.now() : 0;

    const ctx = this.layerCanvases.get(this.layerManager.getActiveLayerId()) ?? this.ctx;
    const strokePoints = liveTip && points.length > 0 && (points[points.length - 1].x !== liveTip.x || points[points.length - 1].y !== liveTip.y)
      ? [...points, liveTip]
      : points;

    const halfWidth = Math.max(2, thickness * 0.5 + 4);
    const pageBounds = eraseBoundsWithHalfWidth({ points: strokePoints, thickness, tool, pattern, inkFamily } as Stroke, halfWidth);

    if (this.isLiveDrawing && this.liveSnapshotCanvas) {
      let currentDeviceRect: { left: number; top: number; right: number; bottom: number } | null = null;
      if (!isEmptyBounds(pageBounds) && typeof ctx.getTransform === 'function') {
        ctx.save();
        this.viewport.applyTransform(ctx);
        const m = ctx.getTransform();
        ctx.restore();
        const x1 = m.a * pageBounds.left + m.c * pageBounds.top + m.e;
        const y1 = m.b * pageBounds.left + m.d * pageBounds.top + m.f;
        const x2 = m.a * pageBounds.right + m.c * pageBounds.top + m.e;
        const y2 = m.b * pageBounds.right + m.d * pageBounds.top + m.f;
        const x3 = m.a * pageBounds.right + m.c * pageBounds.bottom + m.e;
        const y3 = m.b * pageBounds.right + m.d * pageBounds.bottom + m.f;
        const x4 = m.a * pageBounds.left + m.c * pageBounds.bottom + m.e;
        const y4 = m.b * pageBounds.left + m.d * pageBounds.bottom + m.f;
        const pad = 4;
        currentDeviceRect = {
          left: Math.max(0, Math.floor(Math.min(x1, x2, x3, x4) - pad)),
          top: Math.max(0, Math.floor(Math.min(y1, y2, y3, y4) - pad)),
          right: Math.min(ctx.canvas.width, Math.ceil(Math.max(x1, x2, x3, x4) + pad)),
          bottom: Math.min(ctx.canvas.height, Math.ceil(Math.max(y1, y2, y3, y4) + pad)),
        };
      }
      const prevRect = this.lastLegacyDirtyRect;
      const restoreRect = prevRect && currentDeviceRect
        ? {
            left: Math.min(prevRect.left, currentDeviceRect.left),
            top: Math.min(prevRect.top, currentDeviceRect.top),
            right: Math.max(prevRect.right, currentDeviceRect.right),
            bottom: Math.max(prevRect.bottom, currentDeviceRect.bottom),
          }
        : (prevRect ?? currentDeviceRect ?? { left: 0, top: 0, right: ctx.canvas.width, bottom: ctx.canvas.height });
      const rw = restoreRect.right - restoreRect.left;
      const rh = restoreRect.bottom - restoreRect.top;

      ctx.save();
      ctx.resetTransform();
      const clearStartedAt = gate0Profiler.isEnabled() ? performance.now() : 0;
      if (rw > 0 && rh > 0) {
        ctx.clearRect(restoreRect.left, restoreRect.top, rw, rh);
      }
      const clearMs = clearStartedAt ? performance.now() - clearStartedAt : 0;
      const drawStartedAt = gate0Profiler.isEnabled() ? performance.now() : 0;
      if (rw > 0 && rh > 0) {
        ctx.drawImage(
          this.liveSnapshotCanvas,
          restoreRect.left, restoreRect.top, rw, rh,
          restoreRect.left, restoreRect.top, rw, rh,
        );
      }
      const drawMs = drawStartedAt ? performance.now() - drawStartedAt : 0;
      ctx.restore();
      this.lastLegacyDirtyRect = currentDeviceRect;
      gate0Profiler.sample(active, 'liveSnapshotClearMs', clearMs);
      gate0Profiler.sample(active, 'liveSnapshotDrawImageMs', drawMs);
      gate0Profiler.increment(active, 'snapshotPixelsCopied', Math.max(0, rw * rh));
    } else {
      this.redraw(isEmptyBounds(pageBounds) ? undefined : pageBounds);
    }

    // Then draw the live stroke on top
    ctx.save();
    this.viewport.applyTransform(ctx);
    const geometryStartedAt = gate0Profiler.isEnabled() ? performance.now() : 0;
    this.renderStroke(ctx, {
      id: '__live__',
      type: 'stroke',
      tool,
      points: strokePoints,
      color,
      thickness,
      opacity,
      pattern,
      inkFamily,
      createdAt: 0,
    });
    if (geometryStartedAt) gate0Profiler.sample(active, 'liveStrokeGeometryRenderMs', performance.now() - geometryStartedAt);
    gate0Profiler.increment(active, 'renderStrokeCalls');
    gate0Profiler.increment(active, 'renderStrokePointIterations', strokePoints.length);
    ctx.restore();
    const surfaces = this.selectionSurfaces();
    this.renderTransientOverlays(surfaces[surfaces.length - 1]?.ctx ?? this.ctx);
    if (liveStartedAt) {
      gate0Profiler.sample(active, 'liveRenderDurationMs', performance.now() - liveStartedAt);
      gate0Profiler.sample(active, 'liveRenderPointCount', strokePoints.length);
    }
  }

  startLasso(): void {
    if (!this.canvas || !this.ctx || typeof document === 'undefined') return;
    const surfaces = this.selectionSurfaces();
    const target = surfaces[surfaces.length - 1]?.ctx ?? this.ctx;
    if (!target) return;
    if (!this.lassoBackingCanvas) {
      this.lassoBackingCanvas = document.createElement('canvas');
    }
    if (this.lassoBackingCanvas.width !== target.canvas.width || this.lassoBackingCanvas.height !== target.canvas.height) {
      this.lassoBackingCanvas.width = target.canvas.width;
      this.lassoBackingCanvas.height = target.canvas.height;
    }
    const snapCtx = this.lassoBackingCanvas.getContext('2d');
    if (!snapCtx) return;
    snapCtx.resetTransform();
    snapCtx.clearRect(0, 0, this.lassoBackingCanvas.width, this.lassoBackingCanvas.height);
    snapCtx.drawImage(target.canvas, 0, 0);
    this.isLassoActive = true;
  }

  endLasso(): void {
    this.releaseLassoBacking();
  }

  /** Render the transient freehand selection enclosure without persisting page content. */
  renderLasso(points: StrokePoint[]): void {
    if (!this.ctx || !this.canvas) return;
    const surfaces = this.selectionSurfaces();
    const target = surfaces[surfaces.length - 1]?.ctx ?? this.ctx;
    if (!target) return;

    if (this.isLassoActive && this.lassoBackingCanvas) {
      target.save();
      target.resetTransform();
      target.clearRect(0, 0, target.canvas.width, target.canvas.height);
      target.drawImage(this.lassoBackingCanvas, 0, 0);
      target.restore();
    } else {
      this.redraw();
    }
    if (points.length < 2) return;

    const scale = this.viewport.getState().scale;
    target.save();
    this.viewport.applyTransform(target);
    const dpr = Math.max(1, this.viewport.getDevicePixelRatio());
    const m = typeof target.getTransform === 'function' ? target.getTransform() : null;
    const uiScale = m ? Math.min(scale, Math.max(0.25, Math.hypot(m.a, m.b) / dpr)) : scale;
    target.beginPath();
    target.moveTo(points[0].x, points[0].y);
    for (const point of points.slice(1)) {
      target.lineTo(point.x, point.y);
    }
    target.closePath();
    target.fillStyle = 'rgba(59, 130, 246, 0.08)';
    target.strokeStyle = '#3b82f6';
    target.lineWidth = 1.5 / uiScale;
    target.setLineDash([4 / uiScale, 4 / uiScale]);
    target.fill();
    target.stroke();
    target.restore();
    this.renderTransientOverlays(target);
  }

  // ---- Hit Testing (for eraser and selection) ----

  /**
   * Find topmost stroke ID near point in reverse z-order, early exiting on first hit.
   */
  findTopmostStrokeNearPoint(x: number, y: number, radius: number, layerId?: string): string | null {
    const queryBounds = { left: x - radius, top: y - radius, right: x + radius, bottom: y + radius };
    const { strokes: candidates, exactFilterApplied } = this.spatialIndex.query(queryBounds, this.strokes);
    for (let i = candidates.length - 1; i >= 0; i--) {
      const stroke = candidates[i];
      const strokeLayer = stroke.layerId ?? DEFAULT_PAGE_LAYER_ID;
      if (layerId !== undefined && strokeLayer !== layerId) continue;
      if (!this.layerManager.isEditable(stroke.layerId)) continue;

      const effectiveRadius = radius + this.getCachedRenderHalfWidth(stroke);
      if (!exactFilterApplied) {
        const bounds = this.getCachedEraseBounds(stroke);
        if (
          x + effectiveRadius < bounds.left ||
          x - effectiveRadius > bounds.right ||
          y + effectiveRadius < bounds.top ||
          y - effectiveRadius > bounds.bottom
        ) {
          continue;
        }
      }

      if (stroke.inkClip && !regionIntersects(strokeRegion(stroke), eraserCapsule({ x, y }, { x, y }, Math.max(radius, 0.01)))) {
        continue;
      }

      const effRadiusSq = effectiveRadius * effectiveRadius;
      const pts = stroke.points;
      if (!pts || pts.length === 0) continue;

      if (pts.length === 1) {
        const dx = pts[0].x - x;
        const dy = pts[0].y - y;
        if (dx * dx + dy * dy <= effRadiusSq) {
          return stroke.id;
        }
        continue;
      }

      for (let j = 0; j < pts.length - 1; j++) {
        const p1 = pts[j];
        const p2 = pts[j + 1];
        const dx = p2.x - p1.x;
        const dy = p2.y - p1.y;
        const lenSq = dx * dx + dy * dy;

        let dpx: number;
        let dpy: number;

        if (lenSq === 0) {
          dpx = x - p1.x;
          dpy = y - p1.y;
        } else {
          let t = ((x - p1.x) * dx + (y - p1.y) * dy) / lenSq;
          t = Math.max(0, Math.min(1, t));
          dpx = x - (p1.x + t * dx);
          dpy = y - (p1.y + t * dy);
        }

        if (dpx * dpx + dpy * dpy <= effRadiusSq) {
          return stroke.id;
        }
      }
    }
    return null;
  }

  /**
   * Find all stroke IDs that are within `radius` CSS pixels of the given point,
   * checking proximity to each line segment plus the stroke's half-thickness.
   */
  findStrokesNearPoint(x: number, y: number, radius: number): string[] {
    const hits: string[] = [];
    const active = gate0Profiler.getActive('eraser-gesture');
    const queryBounds = { left: x - radius, top: y - radius, right: x + radius, bottom: y + radius };
    const { strokes: candidates, exactFilterApplied } = this.spatialIndex.query(queryBounds, this.strokes);

    for (const stroke of candidates) {
      gate0Profiler.increment(active, 'strokesScanned');
      if (!this.layerManager.isEditable(stroke.layerId)) continue;
      const effectiveRadius = radius + this.getCachedRenderHalfWidth(stroke);
      // Fast AABB rejection using cached stroke bounds
      if (!exactFilterApplied) {
        const bounds = this.getCachedEraseBounds(stroke);
        if (
          x + effectiveRadius < bounds.left ||
          x - effectiveRadius > bounds.right ||
          y + effectiveRadius < bounds.top ||
          y - effectiveRadius > bounds.bottom
        ) {
          continue;
        }
      }
      if (stroke.inkClip && !regionIntersects(strokeRegion(stroke), eraserCapsule({ x, y }, { x, y }, Math.max(radius, 0.01)))) continue;
      const effRadiusSq = effectiveRadius * effectiveRadius;
      const pts = stroke.points;
      gate0Profiler.increment(active, 'strokePointsInspected', pts?.length ?? 0);
      if (!pts || pts.length === 0) continue;

      if (pts.length === 1) {
        const dx = pts[0].x - x;
        const dy = pts[0].y - y;
        if (dx * dx + dy * dy <= effRadiusSq) {
          hits.push(stroke.id);
        }
        continue;
      }

      let hit = false;
      for (let i = 0; i < pts.length - 1; i++) {
        gate0Profiler.increment(active, 'strokeSegmentsInspected');
        const p1 = pts[i];
        const p2 = pts[i + 1];
        const dx = p2.x - p1.x;
        const dy = p2.y - p1.y;
        const lenSq = dx * dx + dy * dy;

        let dpx: number;
        let dpy: number;

        if (lenSq === 0) {
          dpx = x - p1.x;
          dpy = y - p1.y;
        } else {
          let t = ((x - p1.x) * dx + (y - p1.y) * dy) / lenSq;
          t = Math.max(0, Math.min(1, t));
          dpx = x - (p1.x + t * dx);
          dpy = y - (p1.y + t * dy);
        }

        if (dpx * dpx + dpy * dpy <= effRadiusSq) {
          hit = true;
          break;
        }
      }

      if (hit) {
        hits.push(stroke.id);
        gate0Profiler.increment(active, 'candidateHits');
      }
    }

    return hits;
  }

  /**
   * Find all stroke IDs that have any point inside the given bounding box.
   */
  findStrokesInRect(x: number, y: number, width: number, height: number): string[] {
    const x2 = x + width;
    const y2 = y + height;
    const hits: string[] = [];
    const queryBounds = { left: x, top: y, right: x2, bottom: y2 };
    const { strokes: candidates } = this.spatialIndex.query(queryBounds, this.strokes);

    for (const stroke of candidates) {
      if (!this.layerManager.isEditable(stroke.layerId)) continue;
      for (const point of stroke.points) {
        if (point.x >= x && point.x <= x2 && point.y >= y && point.y <= y2) {
          hits.push(stroke.id);
          break;
        }
      }
    }

    return hits;
  }
}
