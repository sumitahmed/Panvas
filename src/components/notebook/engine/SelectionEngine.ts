import type { LineStyle } from './lineStyleGeometry.ts';
import { recropImageGeometry } from './imageAppearance.ts';
// ============================================
// Panvas — Selection Engine
// ============================================
// Handles selecting, moving, resizing, and deleting strokes/shapes.

import { isLinearShapeType, type SelectedElement, type BoundingBox, type ImageObject, type Shape, type Stroke, type StrokePoint, type TextObject } from './drawingTypes.ts';
import type { DrawingEngine } from './DrawingEngine.ts';
import { strokeBoundsPadding, type EraseBounds } from './capsuleErase.ts';
import type { ShapeManager } from './ShapeManager.ts';
import type { HistoryManager } from './HistoryManager.ts';
import type { ViewportManager } from './ViewportManager.ts';
import type { TextManager } from './TextManager.ts';
import type { ImageManager } from './ImageManager.ts';
import { LayerManager } from './LayerManager.ts';
import { generateId } from '../../../lib/utils/id.ts';
import { isPointInsideLoop } from './circleSelectGesture.ts';
import { applyGroupedTranslation, type MixedPlacementObject, type ZOrderAction } from './mixedPlacement.ts';
import { compareZOrder, isFreeformZObject, reorderUnifiedLayerObjects, type UnifiedLayerObject } from './zOrder.ts';
import { buildLineStyleGeometry } from './lineStyleGeometry.ts';
import { hitTestPolygonShape, isPolygonShapeType } from './shapePolygonGeometry.ts';
// Keep this engine import relative: the focused Node interaction suite runs
// without Vite's `@` alias resolver.
import { createHandwritingConversionCommand } from '../../../services/recognition/conversion.ts';
import { getEligibleSelectedHandwritingStrokes } from '../../../services/recognition/bulkConversion.ts';
import { tidyHandwritingStrokes } from './handwritingTidy.ts';
import {
  captureOsClipboardFingerprint,
  computePayloadBounds,
  computeSharedPastePlacement,
  emptyOsFingerprint,
  ensureClipboardImagesRestored,
  getSharedElementClipboardEntry,
  hasSharedElementClipboard,
  pinClipboardImages,
  setSharedElementClipboardEntry,
  shouldPreferInternalClipboard,
  updateSharedElementClipboardOsState,
  validateClipboardSnapshot,
  type ClipboardImageStorageBridge,
  type ClipboardSheetBounds,
} from '../../../services/clipboard/sharedElementClipboard.ts';

type ResizeHandle = 'tl' | 'tc' | 'tr' | 'ml' | 'mr' | 'bl' | 'bc' | 'br' | 'rotate' | null;

// The dashed selection frame is the logical box expanded by this many page
// units. Handle rendering and handle hit-testing MUST derive from the same
// frame, or the visible handle and its grab area drift apart.
const SELECTION_FRAME_EXPANSION = 4;

function normalizeBox(box: BoundingBox): BoundingBox {
  const x = Math.min(box.x, box.x + box.width);
  const y = Math.min(box.y, box.y + box.height);
  return { x, y, width: Math.abs(box.width), height: Math.abs(box.height) };
}

function rotatedBoxAabb(box: BoundingBox, rotationDeg: number, pad = 0): EraseBounds {
  const norm = normalizeBox(box);
  if (!rotationDeg) {
    return {
      left: norm.x - pad,
      top: norm.y - pad,
      right: norm.x + norm.width + pad,
      bottom: norm.y + norm.height + pad,
    };
  }
  const cx = norm.x + norm.width / 2;
  const cy = norm.y + norm.height / 2;
  const angle = (rotationDeg * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const [px, py] of [
    [norm.x - pad, norm.y - pad],
    [norm.x + norm.width + pad, norm.y - pad],
    [norm.x + norm.width + pad, norm.y + norm.height + pad],
    [norm.x - pad, norm.y + norm.height + pad],
  ]) {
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

/** The dashed selection frame drawn around an element's logical box. */
function selectionFrameFor(box: BoundingBox): BoundingBox {
  return {
    x: box.x - SELECTION_FRAME_EXPANSION,
    y: box.y - SELECTION_FRAME_EXPANSION,
    width: box.width + SELECTION_FRAME_EXPANSION * 2,
    height: box.height + SELECTION_FRAME_EXPANSION * 2,
  };
}

/** Exact handle centers on the selection frame — shared by render and hit-test. */
function handleAnchorsFor(box: BoundingBox): { handle: Exclude<ResizeHandle, null>; x: number; y: number }[] {
  const frame = selectionFrameFor(box);
  const midX = frame.x + frame.width / 2;
  const midY = frame.y + frame.height / 2;
  const right = frame.x + frame.width;
  const bottom = frame.y + frame.height;
  return [
    { handle: 'tl', x: frame.x, y: frame.y },
    { handle: 'tc', x: midX, y: frame.y },
    { handle: 'tr', x: right, y: frame.y },
    { handle: 'ml', x: frame.x, y: midY },
    { handle: 'mr', x: right, y: midY },
    { handle: 'bl', x: frame.x, y: bottom },
    { handle: 'bc', x: midX, y: bottom },
    { handle: 'br', x: right, y: bottom },
  ];
}
type DragTransform = {
  mode: string;
  dx: number;
  dy: number;
  scaleX?: number;
  scaleY?: number;
  transX?: number;
  transY?: number;
  cos?: number;
  sin?: number;
  center?: { x: number; y: number };
};
type ObjectOrderSnapshot = {
  strokes: Stroke[];
  shapes: Shape[];
  texts: TextObject[];
  images: ImageObject[];
  zById: Map<string, number | undefined>;
};

export class SelectionEngine {
  private voiceDeleteHandler?: (noteId: string) => void;
  setVoiceDeleteHandler(handler?: (noteId: string) => void): void { this.voiceDeleteHandler = handler; }
  private drawingEngine: DrawingEngine;
  private shapeManager: ShapeManager;
  private historyManager: HistoryManager;
  private viewport: ViewportManager;
  private textManager: TextManager;
  private imageManager: ImageManager;
  private layerManager: LayerManager;

  private selectedIds: Set<string> = new Set();
  private selectedElements: SelectedElement[] = [];
  private selectionListeners: Set<() => void> = new Set();
  private selectionNotifyDeferred = 0;
  private selectionNotifyPending = false;
  private selectionNotifyScheduled = false;
  private selectionNotifyFrame: number | null = null;

  // Selection feedback is canvas-only. Painting the union of the old and new
  // selection bounds can wait one frame on pointerdown so hit testing and drag
  // setup stay in a single short task; a drag repaint cancels the pending one.
  private pendingSelectRedraw: EraseBounds | null = null;
  private pendingSelectRedrawScheduled = false;
  private pendingSelectRedrawFrame: number | null = null;

  // Drag state
  private isDragging = false;
  /** The actual freeform region the user drew, kept so the completed selection
   *  shows the real boundary instead of only the rectangular transform frame.
   *  Ephemeral: cleared when the selection changes or a transform begins (the
   *  region no longer represents moved/resized content). */
  private selectionOutline: StrokePoint[] | null = null;
  private dragMode: 'move' | Exclude<ResizeHandle, null> = 'move';
  private dragStartX = 0;
  private dragStartY = 0;

  // Undo state
  private originalPositions: Map<string, any> = new Map();
  private originalInkClips: Map<string, Stroke['inkClip']> = new Map();
  private originalElementBoxes: Map<string, BoundingBox> = new Map();
  private currentDragTransform: DragTransform | null = null;
  private originalBox: BoundingBox | null = null;
  private rotationStartAngle = 0;
  private pendingStrokeStyleBatch: {
    elements: Array<{
      id: string;
      origColor: string;
      origThickness: number;
    }>;
  } | null = null;

  private cachedCollectiveBoundingBox: BoundingBox | null = null;
  private isCollectiveBoxDirty: boolean = true;

  invalidateCollectiveBoundingBox(): void {
    this.isCollectiveBoxDirty = true;
    this.cachedCollectiveBoundingBox = null;
  }

  constructor(drawingEngine: DrawingEngine, shapeManager: ShapeManager, historyManager: HistoryManager, viewport: ViewportManager, textManager: TextManager, imageManager: ImageManager, layerManager: LayerManager = new LayerManager()) {
    this.drawingEngine = drawingEngine;
    this.shapeManager = shapeManager;
    this.historyManager = historyManager;
    this.viewport = viewport;
    this.textManager = textManager;
    this.imageManager = imageManager;
    this.layerManager = layerManager;
  }

  getSelectedElements(): SelectedElement[] {
    return this.selectedElements;
  }

  subscribe(listener: () => void): () => void {
    this.selectionListeners.add(listener);
    return () => this.selectionListeners.delete(listener);
  }

  private notifySelectionChange(): void {
    this.invalidateCollectiveBoundingBox();
    if (this.selectionNotifyDeferred > 0) {
      this.selectionNotifyPending = true;
      this.scheduleSelectionNotification();
      return;
    }
    this.flushSelectionNotification();
  }

  /**
   * Coalesce UI selection notifications to the next animation frame. Canvas
   * selection feedback is already immediate; deferring the React toolbar
   * commit keeps the pointerdown task short on dense pages.
   */
  withDeferredSelectionNotifications<T>(callback: () => T): T {
    this.selectionNotifyDeferred++;
    try {
      return callback();
    } finally {
      this.selectionNotifyDeferred--;
      if (this.selectionNotifyDeferred === 0 && this.selectionNotifyPending) {
        this.scheduleSelectionNotification();
      }
    }
  }

  private scheduleSelectionNotification(): void {
    if (this.selectionNotifyScheduled) return;
    this.selectionNotifyScheduled = true;
    if (typeof requestAnimationFrame === 'function') {
      this.selectionNotifyFrame = requestAnimationFrame(() => {
        this.selectionNotifyFrame = null;
        this.selectionNotifyScheduled = false;
        if (this.selectionNotifyDeferred === 0) this.flushSelectionNotification();
      });
      return;
    }
    queueMicrotask(() => {
      if (!this.selectionNotifyScheduled) return;
      this.selectionNotifyScheduled = false;
      if (this.selectionNotifyDeferred === 0) this.flushSelectionNotification();
    });
  }

  private flushSelectionNotification(): void {
    if (this.selectionNotifyFrame !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.selectionNotifyFrame);
    }
    this.selectionNotifyFrame = null;
    this.selectionNotifyScheduled = false;
    this.selectionNotifyPending = false;
    this.selectionListeners.forEach(listener => listener());
  }

  private scheduleSelectionRedraw(damage: EraseBounds | null): void {
    if (typeof requestAnimationFrame !== 'function') {
      this.drawingEngine.redraw(damage ?? undefined);
      return;
    }
    // Keep the union of multiple pointerdown updates in the same frame.
    if (this.pendingSelectRedraw && damage) {
      this.pendingSelectRedraw = {
        left: Math.min(this.pendingSelectRedraw.left, damage.left),
        top: Math.min(this.pendingSelectRedraw.top, damage.top),
        right: Math.max(this.pendingSelectRedraw.right, damage.right),
        bottom: Math.max(this.pendingSelectRedraw.bottom, damage.bottom),
      };
    } else {
      this.pendingSelectRedraw = damage;
    }
    if (this.pendingSelectRedrawScheduled) return;
    this.pendingSelectRedrawScheduled = true;
    // Paint one frame after the pointerdown task. The first rAF callback runs in
    // the same rendering turn as the input event on Chromium; a second hop keeps
    // hit testing, drag setup, toolbar notification, and the damage repaint in
    // separate tasks on throttled hardware.
    this.pendingSelectRedrawFrame = requestAnimationFrame(() => {
      this.pendingSelectRedrawFrame = requestAnimationFrame(() => {
        this.pendingSelectRedrawFrame = null;
        this.pendingSelectRedrawScheduled = false;
        const pending = this.pendingSelectRedraw;
        this.pendingSelectRedraw = null;
        this.drawingEngine.redraw(pending ?? undefined);
      });
    });
  }

  private cancelPendingSelectionRedraw(): void {
    if (this.pendingSelectRedrawFrame !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.pendingSelectRedrawFrame);
    }
    this.pendingSelectRedrawFrame = null;
    this.pendingSelectRedrawScheduled = false;
    this.pendingSelectRedraw = null;
  }

  /** Synchronously flush any deferred selection repaint before taking a canvas snapshot. */
  flushPendingSelectionRedraw(): void {
    if (!this.pendingSelectRedrawScheduled) return;
    const pending = this.pendingSelectRedraw;
    this.cancelPendingSelectionRedraw();
    this.drawingEngine.redraw(pending ?? undefined);
  }

  hasSelectedStrokes(): boolean {
    if (this.selectedElements.length === 0) return false;
    for (const el of this.selectedElements) {
      if (el.type === 'stroke') {
        const stroke = this.getStroke(el.id);
        if (stroke && this.layerManager.isEditable(stroke.layerId)) {
          return true;
        }
      }
    }
    return false;
  }

  /** Returns a copied, ordered snapshot suitable for asynchronous recognition. */
  getSelectedStrokes(): Stroke[] {
    const selectedIds = new Set(this.selectedElements.filter(element => element.type === 'stroke').map(element => element.id));
    return getEligibleSelectedHandwritingStrokes(
      this.drawingEngine.getStrokes(),
      selectedIds,
      stroke => this.layerManager.isEditable(stroke.layerId),
    );
  }

  getSelectedStrokeBoundingBox(): BoundingBox | null {
    const strokes = this.getSelectedStrokes();
    if (strokes.length === 0) return null;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const stroke of strokes) {
      const box = typeof (this.drawingEngine as any).getStrokePointBounds === 'function'
        ? (this.drawingEngine as any).getStrokePointBounds(stroke)
        : null;
      if (box) {
        minX = Math.min(minX, box.x);
        minY = Math.min(minY, box.y);
        maxX = Math.max(maxX, box.x + box.width);
        maxY = Math.max(maxY, box.y + box.height);
      } else {
        for (const point of stroke.points) {
          minX = Math.min(minX, point.x);
          minY = Math.min(minY, point.y);
          maxX = Math.max(maxX, point.x);
          maxY = Math.max(maxY, point.y);
        }
      }
    }
    return Number.isFinite(minX)
      ? { x: minX, y: minY, width: maxX - minX, height: maxY - minY }
      : null;
  }

  clearSelection(repaint = true): void {
    const damage = (repaint && this.selectedElements.length > 0) ? this.getSelectionDamage() : null;
    this.drawingEngine.endSelectionDrag?.();
    this.selectedIds.clear();
    this.selectedElements = [];
    this.selectionOutline = null;
    this.invalidateCollectiveBoundingBox();
    this.textManager.setActiveTextId?.(undefined);
    this.notifySelectionChange();
    if (repaint) {
      if (damage) {
        this.scheduleSelectionRedraw(damage);
      } else {
        this.drawingEngine.redraw();
      }
    }
  }

  /**
   * Page-space bounds covering every selected object's box, rotated handles and
   * rotation stem. Selection changes can then repaint only the damaged region
   * instead of replaying the whole page just to move a handle.
   */
  private getViewportScale(): number {
    if (typeof this.viewport?.getState === 'function') {
      return this.viewport.getState()?.scale ?? 1;
    }
    return (this.viewport as any)?.scale ?? 1;
  }

  private getOutlineDamage(): EraseBounds | null {
    if (!this.selectionOutline || this.selectionOutline.length < 3) return null;
    const scale = Math.max(0.05, this.getViewportScale());
    const padding = Math.max(40, 40 / scale);
    const previewDx = this.isDragging && this.currentDragTransform?.mode === 'move' ? this.currentDragTransform.dx : 0;
    const previewDy = this.isDragging && this.currentDragTransform?.mode === 'move' ? this.currentDragTransform.dy : 0;
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
    for (const point of this.selectionOutline) {
      left = Math.min(left, point.x + previewDx);
      top = Math.min(top, point.y + previewDy);
      right = Math.max(right, point.x + previewDx);
      bottom = Math.max(bottom, point.y + previewDy);
    }
    return { left: left - padding, top: top - padding, right: right + padding, bottom: bottom + padding };
  }

  getSelectionDamage(): EraseBounds | null {
    if (this.selectedElements.length === 0) return null;
    const scale = Math.max(0.05, this.getViewportScale());
    const padding = 40 / scale;

    // The drawn freeform region can extend past every selected box; repaint it
    // too (including its live move-preview offset).
    const outlineDamage = this.getOutlineDamage();

    if (this.selectedElements.length > 1) {
      const group = this.getCollectiveSelectionBox() ?? this.getCollectiveBoundingBox();
      if (group) {
        let left = group.x - padding;
        let top = group.y - padding - 36 / scale;
        let right = group.x + group.width + padding;
        let bottom = group.y + group.height + padding;

        for (const el of this.selectedElements) {
          if (el.type === 'stroke') continue;
          const rot = this.getObjectRotation(el);
          if (rot !== 0) {
            const box = this.getBoundingBox(el);
            if (box) {
              const b = rotatedBoxAabb(box, rot, padding);
              left = Math.min(left, b.left);
              top = Math.min(top, b.top);
              right = Math.max(right, b.right);
              bottom = Math.max(bottom, b.bottom);
            }
          }
        }
        return this.unionDamage({ left, top, right, bottom }, outlineDamage);
      }
    }

    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
    for (const el of this.selectedElements) {
      const box = this.getSelectionBox(el) ?? this.getBoundingBox(el);
      if (!box) continue;
      const b = rotatedBoxAabb(box, this.getObjectRotation(el), padding);
      left = Math.min(left, b.left);
      top = Math.min(top, b.top);
      right = Math.max(right, b.right);
      bottom = Math.max(bottom, b.bottom);
    }
    return Number.isFinite(left) ? this.unionDamage({ left, top, right, bottom }, outlineDamage) : outlineDamage;
  }

  private unionDamage(a: EraseBounds | null, b: EraseBounds | null): EraseBounds | null {
    if (!a) return b;
    if (!b) return a;
    return {
      left: Math.min(a.left, b.left),
      top: Math.min(a.top, b.top),
      right: Math.max(a.right, b.right),
      bottom: Math.max(a.bottom, b.bottom),
    };
  }

  selectElement(id: string, type: 'stroke' | 'shape' | 'text' | 'image', multi = false): void {
    const object = type === 'stroke'
      ? this.getStroke(id)
      : type === 'shape'
      ? ((typeof this.shapeManager.getShape === 'function' ? this.shapeManager.getShape(id) : undefined) ?? this.shapeManager.getShapes().find(item => item.id === id))
      : type === 'text'
      ? this.textManager.getTexts().find(item => item.id === id)
      : ((typeof this.imageManager.getImage === 'function' ? this.imageManager.getImage(id) : undefined) ?? this.imageManager.getImages().find(item => item.id === id));
    if (!object || type === 'text' && 'metadata' in object && (object as any).metadata?.documentRole === 'body' || !this.layerManager.isEditable(object.layerId)) return;
    let prevDamage: EraseBounds | null = null;
    if (!multi) {
      prevDamage = this.getSelectionDamage();
      this.clearSelection(false);
    }
    this.selectionOutline = null;
    if (!this.selectedIds.has(id)) {
      this.selectedIds.add(id);
      this.selectedElements.push({ type, id });
      this.notifySelectionChange();
      const damage = this.unionDamage(prevDamage, this.getSelectionDamage());
      if (damage) {
        this.scheduleSelectionRedraw(damage);
      } else {
        this.drawingEngine.redraw();
      }
    }
  }

  select(id: string, type: 'stroke' | 'shape' | 'text' | 'image', multi = false): void {
    this.selectElement(id, type, multi);
  }

  /**
   * Replaces only the currently selected strokes in one history entry. The
   * untouched full stroke order is snapshotted so undo restores every original
   * point, pressure, timestamp, identifier, and layer exactly.
   */
  replaceSelectedStrokesWithText(text: TextObject): boolean {
    const strokes = this.getSelectedStrokes();
    if (strokes.length === 0) return false;
    return this.replaceSelectedStrokesWithTexts(strokes, [text]);
  }

  /** Replaces an exact selected stroke snapshot with one or more text lines. */
  replaceSelectedStrokesWithTexts(strokes: readonly Stroke[], texts: readonly TextObject[]): boolean {
    if (strokes.length === 0 || texts.length === 0) return false;
    const currentById = new Map(this.drawingEngine.getStrokes().map(stroke => [stroke.id, stroke]));
    const sourceStrokes = strokes.map(stroke => structuredClone(stroke));
    const sourceIsStillValid = sourceStrokes.every(source => {
      const current = currentById.get(source.id);
      return current !== undefined
        && this.layerManager.isEditable(current.layerId)
        && JSON.stringify(current) === JSON.stringify(source);
    });
    if (!sourceIsStillValid) return false;

    const convertedIds = new Set(sourceStrokes.map(stroke => stroke.id));
    // Dialog focus can clear the live visual selection after the immutable
    // stroke snapshot has been taken. That does not invalidate unchanged ink.
    // Reconstruct the source selection so undo restores useful selection state.
    const sourceSelection = this.selectedElements.length > 0
      ? this.selectedElements.map(element => ({ ...element }))
      : sourceStrokes.map(stroke => ({ type: 'stroke' as const, id: stroke.id }));
    const retainedSelection = sourceSelection.filter(element => (
      element.type !== 'stroke' || !convertedIds.has(element.id)
    ));
    const replacementSelection: SelectedElement[] = [
      ...retainedSelection,
      ...texts.map(text => ({ type: 'text' as const, id: text.id })),
    ];
    this.historyManager.push(createHandwritingConversionCommand({
      getStrokes: () => this.drawingEngine.getStrokes(),
      setStrokes: next => this.drawingEngine.setStrokes(next),
      addText: next => this.textManager.addText(next),
      removeText: id => { this.textManager.removeText(id); },
      setSelection: elements => {
        this.selectedElements = elements.map(element => ({ ...element }));
        this.selectedIds = new Set(elements.map(element => element.id));
        this.notifySelectionChange();
      },
      redraw: () => this.drawingEngine.redraw(),
    }, sourceStrokes, texts, { sourceSelection, replacementSelection }));
    return true;
  }

  deleteSelection(): void {
    if (this.selectedElements.length === 0) return;
    const selected = [...this.selectedElements];
    const voiceIds = new Set<string>();
    if (this.voiceDeleteHandler) for (const element of selected) {
      const object = this.textManager.getTexts().find(item => item.id === element.id);
      if (object?.metadata?.isVoiceNote) { voiceIds.add(element.id); this.voiceDeleteHandler(String(object.metadata.audioNoteId)); }
    }
    const elements = selected.filter(element => !voiceIds.has(element.id));
    if (!elements.length) return;

    // Store exact references for undo
    const strokesToRestore: any[] = [];
    const shapesToRestore: any[] = [];
    const imagesToRestore: any[] = [];
    const textsToRestore: TextObject[] = [];
    const textPositions = new Map(this.textManager.getTexts().map((text, index) => [text.id, index]));

    this.historyManager.push({
      description: 'Delete selection',
      execute: () => {
        const strokeIds = new Set<string>();
        const shapeIds = new Set<string>();
        const textIds = new Set<string>();
        const imageIds = new Set<string>();
        for (const el of elements) {
          if (el.type === 'stroke') strokeIds.add(el.id);
          else if (el.type === 'shape') shapeIds.add(el.id);
          else if (el.type === 'text') textIds.add(el.id);
          else if (el.type === 'image') imageIds.add(el.id);
        }
        const removedStrokes = this.drawingEngine.removeStrokes(strokeIds);
        strokesToRestore.length = 0;
        strokesToRestore.push(...removedStrokes);

        const removedShapes = this.shapeManager.removeShapes(shapeIds);
        shapesToRestore.length = 0;
        shapesToRestore.push(...removedShapes);

        const removedTexts = this.textManager.removeTexts(textIds);
        textsToRestore.length = 0;
        textsToRestore.push(...removedTexts);

        const removedImages = this.imageManager.removeImages(imageIds);
        imagesToRestore.length = 0;
        imagesToRestore.push(...removedImages);

        this.clearSelection();
      },
      undo: () => {
        for (const s of strokesToRestore) this.drawingEngine.addStroke(s);
        for (const s of shapesToRestore) this.shapeManager.addShape(s);
        for (const img of imagesToRestore) this.imageManager.addImage(img);
        const texts = [...this.textManager.getTexts()];
        for (const text of textsToRestore) texts.splice(textPositions.get(text.id) ?? texts.length, 0, text);
        this.textManager.setTexts(texts);
        this.selectedElements = [...elements];
        this.selectedIds = new Set(elements.map(e => e.id));
        this.notifySelectionChange();
        this.drawingEngine.redraw();
      }
    });
  }

  beginStrokeStyleBatch(): void {
    const strokes = this.getSelectedStrokes();
    if (strokes.length === 0) {
      this.pendingStrokeStyleBatch = null;
      return;
    }
    this.pendingStrokeStyleBatch = {
      elements: strokes.map(stroke => ({
        id: stroke.id,
        origColor: stroke.color,
        origThickness: stroke.thickness,
      })),
    };
  }

  previewSelectedStrokeColor(color: string): boolean {
    if (!this.pendingStrokeStyleBatch) this.beginStrokeStyleBatch();
    const batch = this.pendingStrokeStyleBatch;
    if (!batch || batch.elements.length === 0) return false;
    let changed = false;
    for (const entry of batch.elements) {
      const stroke = this.drawingEngine.getStrokes().find(s => s.id === entry.id);
      if (!stroke) continue;
      if (stroke.color !== color) {
        stroke.color = color;
        this.drawingEngine.invalidateStrokeSnapshot?.(stroke.id);
        changed = true;
      }
    }
    if (changed) this.drawingEngine.redraw();
    return changed;
  }

  previewSelectedStrokeThickness(thickness: number): boolean {
    if (!Number.isFinite(thickness)) return false;
    const clamped = Math.max(0.5, Math.min(16, thickness));
    if (!this.pendingStrokeStyleBatch) this.beginStrokeStyleBatch();
    const batch = this.pendingStrokeStyleBatch;
    if (!batch || batch.elements.length === 0) return false;
    let changed = false;
    for (const entry of batch.elements) {
      const stroke = this.drawingEngine.getStrokes().find(s => s.id === entry.id);
      if (!stroke) continue;
      if (Math.abs(stroke.thickness - clamped) > 0.001) {
        stroke.thickness = clamped;
        this.drawingEngine.invalidateStrokeGeometry?.(stroke.id);
        changed = true;
      }
    }
    if (changed) {
      this.invalidateCollectiveBoundingBox();
      this.drawingEngine.redraw();
    }
    return changed;
  }

  commitStrokeStyleBatch(description = 'Edit stroke style'): boolean {
    const batch = this.pendingStrokeStyleBatch;
    this.pendingStrokeStyleBatch = null;
    if (!batch || batch.elements.length === 0) return false;

    const deltas: Array<{
      id: string;
      origColor: string;
      finalColor: string;
      origThickness: number;
      finalThickness: number;
    }> = [];

    for (const entry of batch.elements) {
      const stroke = this.drawingEngine.getStrokes().find(s => s.id === entry.id);
      if (!stroke) continue;
      const colorChanged = stroke.color !== entry.origColor;
      const thicknessChanged = Math.abs(stroke.thickness - entry.origThickness) > 0.001;
      if (colorChanged || thicknessChanged) {
        deltas.push({
          id: entry.id,
          origColor: entry.origColor,
          finalColor: stroke.color,
          origThickness: entry.origThickness,
          finalThickness: stroke.thickness,
        });
      }
    }

    if (deltas.length === 0) return false;

    const applyDeltas = (target: 'orig' | 'final') => {
      for (const delta of deltas) {
        const stroke = this.drawingEngine.getStrokes().find(s => s.id === delta.id);
        if (!stroke) continue;
        const nextColor = target === 'final' ? delta.finalColor : delta.origColor;
        const nextThickness = target === 'final' ? delta.finalThickness : delta.origThickness;
        const colorChanged = stroke.color !== nextColor;
        const thicknessChanged = Math.abs(stroke.thickness - nextThickness) > 0.001;
        if (colorChanged) {
          stroke.color = nextColor;
          this.drawingEngine.invalidateStrokeSnapshot?.(stroke.id);
        }
        if (thicknessChanged) {
          stroke.thickness = nextThickness;
          this.drawingEngine.invalidateStrokeGeometry?.(stroke.id);
        }
      }
      this.invalidateCollectiveBoundingBox();
      this.drawingEngine.redraw();
    };

    this.historyManager.pushExecuted({
      description,
      execute: () => applyDeltas('final'),
      undo: () => applyDeltas('orig'),
    });
    return true;
  }

  getSelectedStrokeStyleSummary(): {
    count: number;
    color: string | null;
    thickness: number | null;
    bounds: { x: number; y: number; width: number; height: number } | null;
  } {
    const strokes = this.getSelectedStrokes();
    if (strokes.length === 0) {
      return { count: 0, color: null, thickness: null, bounds: null };
    }
    const firstColor = strokes[0].color.toLowerCase();
    const sameColor = strokes.every(stroke => stroke.color.toLowerCase() === firstColor);
    const firstThickness = strokes[0].thickness;
    const sameThickness = strokes.every(stroke => Math.abs(stroke.thickness - firstThickness) < 0.01);
    return {
      count: strokes.length,
      color: sameColor ? strokes[0].color : null,
      thickness: sameThickness ? firstThickness : null,
      bounds: this.getSelectedStrokeBoundingBox(),
    };
  }

  changeColor(color: string, toolFilter?: string): boolean {
    if (this.selectedElements.length === 0) return false;

    const elements = [...this.selectedElements];
    const origMap = new Map<string, string>();
    const finalMap = new Map<string, string>();

    for (const el of elements) {
      if (el.type === 'stroke') {
        const stroke = this.drawingEngine.getStrokes().find(s => s.id === el.id);
        if (stroke && (!toolFilter || stroke.tool === toolFilter)) {
          origMap.set(el.id, stroke.color);
          finalMap.set(el.id, color);
          stroke.color = color;
          this.drawingEngine.invalidateStrokeSnapshot?.(stroke.id);
        }
      } else if (el.type === 'shape' && !toolFilter) {
        const shape = this.shapeManager.getShapes().find(item => item.id === el.id);
        if (shape) {
          origMap.set(el.id, shape.color);
          finalMap.set(el.id, color);
          shape.color = color;
        }
      }
    }

    if (origMap.size === 0) return false;

    this.historyManager.pushExecuted({
      description: 'Change color',
      execute: () => {
        for (const el of elements) {
          const finalColor = finalMap.get(el.id);
          if (!finalColor) continue;
          if (el.type === 'stroke') {
            const stroke = this.drawingEngine.getStrokes().find(s => s.id === el.id);
            if (stroke) {
              stroke.color = finalColor;
              this.drawingEngine.invalidateStrokeSnapshot?.(stroke.id);
            }
          } else if (el.type === 'shape') {
            const shape = this.shapeManager.getShapes().find(item => item.id === el.id);
            if (shape) shape.color = finalColor;
          }
        }
        this.drawingEngine.redraw();
      },
      undo: () => {
        for (const el of elements) {
          const origColor = origMap.get(el.id);
          if (!origColor) continue;
          if (el.type === 'stroke') {
            const stroke = this.drawingEngine.getStrokes().find(s => s.id === el.id);
            if (stroke) {
              stroke.color = origColor;
              this.drawingEngine.invalidateStrokeSnapshot?.(stroke.id);
            }
          } else if (el.type === 'shape') {
            const shape = this.shapeManager.getShapes().find(item => item.id === el.id);
            if (shape) shape.color = origColor;
          }
        }
        this.drawingEngine.redraw();
      }
    });

    this.drawingEngine.redraw();
    return true;
  }

  changeThickness(thickness: number, toolFilter?: string): boolean {
    if (this.selectedElements.length === 0) return false;

    const elements = [...this.selectedElements];
    const origMap = new Map<string, number>();
    const finalMap = new Map<string, number>();

    for (const el of elements) {
      if (el.type === 'stroke') {
        const stroke = this.drawingEngine.getStrokes().find(s => s.id === el.id);
        if (stroke && (!toolFilter || stroke.tool === toolFilter)) {
          origMap.set(el.id, stroke.thickness);
          finalMap.set(el.id, thickness);
          stroke.thickness = thickness;
          this.drawingEngine.invalidateStrokeGeometry?.(stroke.id);
        }
      } else if (el.type === 'shape' && !toolFilter) {
        const shape = this.shapeManager.getShapes().find(item => item.id === el.id);
        if (shape) {
          origMap.set(el.id, shape.strokeWidth);
          finalMap.set(el.id, thickness);
          shape.strokeWidth = thickness;
        }
      }
    }

    if (origMap.size === 0) return false;

    this.historyManager.pushExecuted({
      description: 'Change thickness',
      execute: () => {
        for (const el of elements) {
          const finalThickness = finalMap.get(el.id);
          if (finalThickness === undefined) continue;
          if (el.type === 'stroke') {
            const stroke = this.drawingEngine.getStrokes().find(s => s.id === el.id);
            if (stroke) {
              stroke.thickness = finalThickness;
              this.drawingEngine.invalidateStrokeGeometry?.(stroke.id);
            }
          } else if (el.type === 'shape') {
            const shape = this.shapeManager.getShapes().find(item => item.id === el.id);
            if (shape) shape.strokeWidth = finalThickness;
          }
        }
        this.drawingEngine.redraw();
      },
      undo: () => {
        for (const el of elements) {
          const origThickness = origMap.get(el.id);
          if (origThickness === undefined) continue;
          if (el.type === 'stroke') {
            const stroke = this.drawingEngine.getStrokes().find(s => s.id === el.id);
            if (stroke) {
              stroke.thickness = origThickness;
              this.drawingEngine.invalidateStrokeGeometry?.(stroke.id);
            }
          } else if (el.type === 'shape') {
            const shape = this.shapeManager.getShapes().find(item => item.id === el.id);
            if (shape) shape.strokeWidth = origThickness;
          }
        }
        this.drawingEngine.redraw();
      }
    });

    this.drawingEngine.redraw();
    return true;
  }

  changeOpacity(opacity: number, toolFilter?: string): boolean {
    if (this.selectedElements.length === 0) return false;

    const elements = [...this.selectedElements];
    const origMap = new Map<string, number>();
    const finalMap = new Map<string, number>();

    for (const el of elements) {
      if (el.type === 'stroke') {
        const stroke = this.drawingEngine.getStrokes().find(s => s.id === el.id);
        if (stroke && (!toolFilter || stroke.tool === toolFilter)) {
          origMap.set(el.id, stroke.opacity);
          finalMap.set(el.id, opacity);
          stroke.opacity = opacity;
          this.drawingEngine.invalidateStrokeSnapshot?.(stroke.id);
        }
      } else if (el.type === 'shape' && !toolFilter) {
        const shape = this.shapeManager.getShapes().find(item => item.id === el.id);
        if (shape) {
          origMap.set(el.id, shape.opacity ?? 1);
          finalMap.set(el.id, opacity);
          shape.opacity = opacity;
        }
      } else if (el.type === 'image' && !toolFilter) {
        const image = this.imageManager.getImages().find(item => item.id === el.id);
        if (image) {
          origMap.set(el.id, image.opacity ?? 1);
          finalMap.set(el.id, opacity);
          image.opacity = opacity;
        }
      }
    }

    if (origMap.size === 0) return false;

    this.historyManager.pushExecuted({
      description: 'Change opacity',
      execute: () => {
        for (const el of elements) {
          const finalOpacity = finalMap.get(el.id);
          if (finalOpacity === undefined) continue;
          if (el.type === 'stroke') {
            const stroke = this.drawingEngine.getStrokes().find(s => s.id === el.id);
            if (stroke) {
              stroke.opacity = finalOpacity;
              this.drawingEngine.invalidateStrokeSnapshot?.(stroke.id);
            }
          } else if (el.type === 'shape') {
            const shape = this.shapeManager.getShapes().find(item => item.id === el.id);
            if (shape) shape.opacity = finalOpacity;
          } else if (el.type === 'image') {
            const image = this.imageManager.getImages().find(item => item.id === el.id);
            if (image) image.opacity = finalOpacity;
          }
        }
        this.drawingEngine.redraw();
      },
      undo: () => {
        for (const el of elements) {
          const origOpacity = origMap.get(el.id);
          if (origOpacity === undefined) continue;
          if (el.type === 'stroke') {
            const stroke = this.drawingEngine.getStrokes().find(s => s.id === el.id);
            if (stroke) {
              stroke.opacity = origOpacity;
              this.drawingEngine.invalidateStrokeSnapshot?.(stroke.id);
            }
          } else if (el.type === 'shape') {
            const shape = this.shapeManager.getShapes().find(item => item.id === el.id);
            if (shape) shape.opacity = origOpacity;
          } else if (el.type === 'image') {
            const image = this.imageManager.getImages().find(item => item.id === el.id);
            if (image) image.opacity = origOpacity;
          }
        }
        this.drawingEngine.redraw();
      }
    });

    this.drawingEngine.redraw();
    return true;
  }

  changeShapeFill(fill: string | null): boolean {
    const shapes = this.selectedElements
      .filter(element => element.type === 'shape')
      .map(element => this.shapeManager.getShapes().find(shape => shape.id === element.id))
      .filter((shape): shape is NonNullable<typeof shape> => Boolean(shape));
    if (shapes.length === 0) return false;
    const before = shapes.map(shape => ({ id: shape.id, fill: shape.fill }));
    const apply = (value: string | null) => {
      shapes.forEach(shape => { shape.fill = value; });
      this.drawingEngine.redraw();
    };
    apply(fill);
    this.historyManager.pushExecuted({
      description: 'Change shape fill',
      execute: () => apply(fill),
      undo: () => {
        before.forEach(entry => {
          const shape = this.shapeManager.getShapes().find(item => item.id === entry.id);
          if (shape) shape.fill = entry.fill;
        });
        this.drawingEngine.redraw();
      },
    });
    return true;
  }

  changeLineStyle(style: LineStyle): void {
    const objects = this.selectedElements.filter(el => el.type === 'shape').map(el => this.shapeManager.getShapes().find(shape => shape.id === el.id)).filter((shape): shape is Shape => !!shape && this.layerManager.isEditable(shape.layerId) && isLinearShapeType(shape.shapeType));
    if (!objects.length) return;
    const before = objects.map(shape => shape.lineStyle);
    const apply = (undo = false) => { objects.forEach((entry, i) => { const shape = this.shapeManager.getShapes().find(item => item.id === entry.id); if (shape) { shape.lineStyle = undo ? before[i] : style; if (!shape.lineStyle) delete shape.lineStyle; } }); this.drawingEngine.redraw(); };
    this.historyManager.push({ description: 'Change line style', execute: () => apply(), undo: () => apply(true) });
  }

  cropImage(id: string, crop: BoundingBox): boolean {
    const image = this.imageManager.getImages().find(item => item.id === id);
    if (!image || !this.layerManager.isEditable(image.layerId) ||
      ![crop.x, crop.y, crop.width, crop.height].every(Number.isFinite) ||
      crop.x < 0 || crop.y < 0 || crop.width <= 0 || crop.height <= 0 ||
      crop.x + crop.width > 1 + 1e-6 || crop.y + crop.height > 1 + 1e-6) return false;
    const clampedCrop: BoundingBox = {
      x: Math.max(0, Math.min(1, crop.x)),
      y: Math.max(0, Math.min(1, crop.y)),
      width: Math.max(1e-6, Math.min(1 - Math.max(0, crop.x), crop.width)),
      height: Math.max(1e-6, Math.min(1 - Math.max(0, crop.y), crop.height)),
    };
    const before = { crop: image.crop, x: image.x, y: image.y, width: image.width, height: image.height };
    const after = { crop: clampedCrop, ...recropImageGeometry(image, clampedCrop) };
    if (after.width < 1 || after.height < 1) return false;
    const apply = (value: typeof before) => {
      const current = this.imageManager.getImages().find(item => item.id === id);
      if (!current) return;
      Object.assign(current, value);
      if (!value.crop) delete current.crop;
      this.notifySelectionChange();
      this.drawingEngine.redraw();
    };
    apply(after);
    this.historyManager.pushExecuted({ description: 'Crop image', execute: () => apply(after), undo: () => apply(before) });
    return true;
  }

  rotateSelection(deltaDegrees: number): boolean {
    const objects = this.selectedElements
      .filter(element => element.type === 'shape' || element.type === 'image' || element.type === 'text')
      .map(element => element.type === 'shape'
        ? this.shapeManager.getShapes().find(shape => shape.id === element.id)
        : element.type === 'image'
          ? this.imageManager.getImages().find(image => image.id === element.id)
          : this.textManager.getTexts().find(text => text.id === element.id))
      .filter((object): object is NonNullable<typeof object> => Boolean(object));
    if (objects.length === 0) return false;
    const before = objects.map(object => ({ id: object.id, rotation: object.rotation ?? 0 }));
    const apply = (delta: number) => {
      objects.forEach(object => { object.rotation = ((object.rotation ?? 0) + delta + 360) % 360; });
      this.drawingEngine.redraw();
    };
    apply(deltaDegrees);
    this.historyManager.pushExecuted({
      description: 'Rotate selection',
      execute: () => apply(deltaDegrees),
      undo: () => {
        before.forEach(entry => {
          const shape = this.shapeManager.getShapes().find(item => item.id === entry.id);
          const image = this.imageManager.getImages().find(item => item.id === entry.id);
          const text = this.textManager.getTexts().find(item => item.id === entry.id);
          if (shape) shape.rotation = entry.rotation;
          if (image) image.rotation = entry.rotation;
          if (text) text.rotation = entry.rotation;
        });
        this.drawingEngine.redraw();
      },
    });
    return true;
  }

  getCollectiveBoundingBox(): { x: number; y: number; width: number; height: number } | null {
    if (this.selectedElements.length === 0) return null;
    if (!this.isCollectiveBoxDirty && this.cachedCollectiveBoundingBox) {
      return this.cachedCollectiveBoundingBox;
    }
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const el of this.selectedElements) {
      const raw = this.getBoundingBox(el);
      if (!raw) continue;
      const box = normalizeBox(raw);
      minX = Math.min(minX, box.x);
      minY = Math.min(minY, box.y);
      maxX = Math.max(maxX, box.x + box.width);
      maxY = Math.max(maxY, box.y + box.height);
    }
    if (!Number.isFinite(minX)) {
      this.cachedCollectiveBoundingBox = null;
      this.isCollectiveBoxDirty = false;
      return null;
    }
    this.cachedCollectiveBoundingBox = { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
    this.isCollectiveBoxDirty = false;
    return this.cachedCollectiveBoundingBox;
  }

  /** Collective visual frame using padded line/arrow bounds so handles and selection box align. */
  private getCollectiveSelectionBox(): BoundingBox | null {
    if (this.selectedElements.length === 0) return null;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const el of this.selectedElements) {
      const raw = this.getSelectionBox(el);
      if (!raw) continue;
      const box = normalizeBox(raw);
      minX = Math.min(minX, box.x);
      minY = Math.min(minY, box.y);
      maxX = Math.max(maxX, box.x + box.width);
      maxY = Math.max(maxY, box.y + box.height);
    }
    if (!Number.isFinite(minX)) return null;
    return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
  }

  getHandleAt(x: number, y: number): { id: string, handle: Exclude<ResizeHandle, null> } | null {
    if (this.usesStickyDomControls()) return null;
    if (this.selectedElements.length === 0) return null;
    const scale = this.getViewportScale();
    const handleSize = 12 / scale;
    const h2 = handleSize / 2;
    // Rotation handle is centered at box.y - 32 / scale with hit radius 8 / scale.
    const padding = 44 / scale;

    if (this.selectedElements.length > 1) {
      const box = this.getCollectiveSelectionBox() ?? this.getCollectiveBoundingBox();
      if (box && !(
        x < box.x - padding ||
        x > box.x + box.width + padding ||
        y < box.y - padding ||
        y > box.y + box.height + padding
      )) {
        const midX = box.x + box.width / 2;

        const rotX = midX;
        const rotY = box.y - 32 / scale;
        const rotDistSq = (x - rotX) ** 2 + (y - rotY) ** 2;
        if (rotDistSq <= (8 / scale) ** 2) {
          return { id: 'collective', handle: 'rotate' };
        }

        const handles = handleAnchorsFor(box);

        for (const h of handles) {
          if (x >= h.x - h2 && x <= h.x + h2 && y >= h.y - h2 && y <= h.y + h2) {
            return { id: 'collective', handle: h.handle };
          }
        }
      }

      return null;
    }

    // Check backwards (top-most elements first) for single element
    for (let i = this.selectedElements.length - 1; i >= 0; i--) {
      const el = this.selectedElements[i];
      const rawBox = this.getSelectionBox(el);
      if (!rawBox) continue;
      const box = normalizeBox(rawBox);
      const rotationDeg = this.getObjectRotation(el);
      const fastBounds = rotatedBoxAabb(box, rotationDeg, padding);
      if (
        x < fastBounds.left ||
        x > fastBounds.right ||
        y < fastBounds.top ||
        y > fastBounds.bottom
      ) {
        continue;
      }

      const midX = box.x + box.width / 2;
      const midY = box.y + box.height / 2;

      const rotation = rotationDeg * Math.PI / 180;
      const transform = (px: number, py: number) => {
        const dx = px - midX, dy = py - midY;
        return {
          cx: midX + dx * Math.cos(rotation) - dy * Math.sin(rotation),
          cy: midY + dx * Math.sin(rotation) + dy * Math.cos(rotation),
        };
      };

      const rotPoint = transform(midX, box.y - 32 / scale);
      const rotDistSq = (x - rotPoint.cx) ** 2 + (y - rotPoint.cy) ** 2;
      if (rotDistSq <= (8 / scale) ** 2) {
        return { id: el.id, handle: 'rotate' };
      }

      const handles = handleAnchorsFor(box);

      for (const h of handles) {
        const pt = transform(h.x, h.y);
        if (x >= pt.cx - h2 && x <= pt.cx + h2 && y >= pt.cy - h2 && y <= pt.cy + h2) {
          return { id: el.id, handle: h.handle };
        }
      }
    }

    return null;
  }

  selectAt(x: number, y: number, shiftKey: boolean = false, knownHandleHit?: boolean): boolean {
    const handleHit = knownHandleHit !== undefined ? knownHandleHit : Boolean(this.getHandleAt(x, y));
    if (handleHit) {
      // User clicked a resize handle of an already selected element
      return true;
    }

    const topHit = this.hitTest(x, y);
    if (this.selectedElements.length > 1) {
      const group = this.getCollectiveSelectionBox() ?? this.getCollectiveBoundingBox();
      if ((!topHit || this.selectedIds.has(topHit.id)) && !shiftKey && group && x >= group.x && x <= group.x + group.width && y >= group.y && y <= group.y + group.height) {
        return true;
      }
    } else {
      for (const el of this.selectedElements) {
        const rawBox = this.getBoundingBox(el);
        if ((!topHit || this.selectedIds.has(topHit.id)) && !shiftKey && rawBox) {
          const nbox = normalizeBox(rawBox);
          const cx = nbox.x + nbox.width / 2;
          const cy = nbox.y + nbox.height / 2;
          const angle = -this.getObjectRotation(el) * Math.PI / 180;
          const dx = x - cx, dy = y - cy;
          const lx = dx * Math.cos(angle) - dy * Math.sin(angle);
          const ly = dx * Math.sin(angle) + dy * Math.cos(angle);
          const shape = el.type === 'shape' ? this.shapeManager.getShapes().find(s => s.id === el.id) : undefined;
          const inside = shape && isPolygonShapeType(shape.shapeType)
            ? hitTestPolygonShape(shape, x, y, 5)
            : shape?.shapeType === 'ellipse'
              ? (lx / Math.max(1, nbox.width / 2)) ** 2 + (ly / Math.max(1, nbox.height / 2)) ** 2 <= 1
              : Math.abs(lx) <= nbox.width / 2 && Math.abs(ly) <= nbox.height / 2;
          if (inside) return true;
        }
      }
    }

    const hitId = topHit?.id;
    const hitType = topHit?.type;

    if (hitId && hitType) {
      const previousDamage = this.getSelectionDamage();
      if (!shiftKey) {
        this.clearSelection(false);
      }

      if (this.selectedIds.has(hitId)) {
        if (shiftKey) {
          this.selectedIds.delete(hitId);
          this.selectedElements = this.selectedElements.filter(e => e.id !== hitId);
        }
      } else {
        this.selectedIds.add(hitId);
        this.selectedElements.push({ type: hitType, id: hitId });
      }
      this.notifySelectionChange();
      const damage = this.unionDamage(previousDamage, this.getSelectionDamage());
      this.scheduleSelectionRedraw(damage);
      return true;
    }

    if (!shiftKey) {
      const damage = this.getSelectionDamage();
      this.clearSelection(false);
      if (damage) this.scheduleSelectionRedraw(damage);
    }
    return false;
  }

  /** Same stack as rendering: layer first, then unified ascending zIndex across all types. */
  hitTest(x: number, y: number): SelectedElement | null {
    const shapeHits = new Set(this.shapeManager.findShapesNearPoint(x, y, 5));
    const contains = (item: { x: number; y: number; width: number; height?: number; rotation?: number; shapeType?: string }) => {
      const rawH = item.height ?? 100;
      const x0 = Math.min(item.x, item.x + item.width), w = Math.abs(item.width);
      const y0 = Math.min(item.y, item.y + rawH), h = Math.abs(rawH);
      const cx = x0 + w / 2, cy = y0 + h / 2;
      const angle = -(item.rotation ?? 0) * Math.PI / 180, dx = x - cx, dy = y - cy;
      const lx = dx * Math.cos(angle) - dy * Math.sin(angle);
      const ly = dx * Math.sin(angle) + dy * Math.cos(angle);
      if (item.shapeType === 'ellipse') {
        const rx = Math.max(1, w / 2) + 5;
        const ry = Math.max(1, h / 2) + 5;
        return (lx / rx) ** 2 + (ly / ry) ** 2 <= 1;
      }
      if (item.shapeType === 'triangle') {
        if (ly < -h / 2 - 5 || ly > h / 2 + 5) return false;
        const t = Math.max(0, Math.min(1, (ly + h / 2) / Math.max(1, h)));
        const slopePad = 5 * Math.hypot(1, w / (2 * Math.max(1, h)));
        return Math.abs(lx) <= t * (w / 2) + slopePad;
      }
      return Math.abs(lx) <= w / 2 && Math.abs(ly) <= h / 2;
    };

    const layers = this.layerManager.getLayers();
    const allTexts = this.textManager.getTexts();
    const allShapes = this.shapeManager.getShapes();
    const allStrokes = this.drawingEngine.getStrokes();
    const allImages = this.imageManager.getImages();
    const strokeHits = typeof this.drawingEngine.findStrokesNearPoint === 'function'
      ? new Set(this.drawingEngine.findStrokesNearPoint(x, y, 5))
      : null;

    for (let l = layers.length - 1; l >= 0; l--) {
      const layer = layers[l];
      if (!layer.visible || layer.locked) continue;
      const onLayer = (item: { layerId?: string }) => (item.layerId ?? 'layer-default') === layer.id;

      const hits: Array<{ el: SelectedElement; obj: UnifiedLayerObject; fallbackIndex: number }> = [];

      allImages.forEach((item, index) => {
        if (onLayer(item) && contains(item)) {
          hits.push({ el: { type: 'image', id: item.id }, obj: item, fallbackIndex: index });
        }
      });

      if (strokeHits) {
        if (strokeHits.size > 0) {
          allStrokes.forEach((item, index) => {
            if (onLayer(item) && strokeHits.has(item.id)) {
              hits.push({ el: { type: 'stroke', id: item.id }, obj: item, fallbackIndex: index });
            }
          });
        }
      } else if (typeof (this.drawingEngine as any).findTopmostStrokeNearPoint === 'function') {
        const hitStrokeId = (this.drawingEngine as any).findTopmostStrokeNearPoint(x, y, 5, layer.id);
        if (hitStrokeId) {
          const idx = allStrokes.findIndex(s => s.id === hitStrokeId);
          if (idx >= 0) {
            hits.push({ el: { type: 'stroke', id: hitStrokeId }, obj: allStrokes[idx], fallbackIndex: idx });
          }
        }
      }

      allShapes.forEach((item, index) => {
        if (onLayer(item) && (shapeHits.has(item.id) || (!isLinearShapeType(item.shapeType) && !isPolygonShapeType(item.shapeType) && contains(item)))) {
          hits.push({ el: { type: 'shape', id: item.id }, obj: item, fallbackIndex: index });
        }
      });

      allTexts.forEach((item, index) => {
        if (item.metadata?.documentRole !== 'body' && onLayer(item) && contains(item)) {
          hits.push({ el: { type: 'text', id: item.id }, obj: item, fallbackIndex: index });
        }
      });

      if (hits.length > 0) {
        hits.sort((a, b) => compareZOrder(b.obj, a.obj, b.fallbackIndex, a.fallbackIndex));
        return hits[0].el;
      }
    }
    return null;
  }

  private lastPastePayload = '';
  private pasteCount = 0;
  private pageScope = 0;
  private pngCopyHandler?: (mode: 'page' | 'selection') => Promise<boolean>;
  private clipboardContextProvider?: () => {
    sourceKind: 'notebook' | 'pdf';
    sourcePageId: string | null;
    sheetBounds: ClipboardSheetBounds | null;
    userId: string | null;
    workspaceId?: string;
    imageStorage?: ClipboardImageStorageBridge;
    onClipboardError?: (message: string) => void;
  };

  setPngCopyHandler(handler?: (mode: 'page' | 'selection') => Promise<boolean>): void {
    this.pngCopyHandler = handler;
  }

  setClipboardContextProvider(
    provider?: () => {
      sourceKind: 'notebook' | 'pdf';
      sourcePageId: string | null;
      sheetBounds: ClipboardSheetBounds | null;
      userId: string | null;
      workspaceId?: string;
      imageStorage?: ClipboardImageStorageBridge;
      onClipboardError?: (message: string) => void;
    },
  ): void {
    this.clipboardContextProvider = provider;
  }

  hasInternalClipboard(): boolean {
    return hasSharedElementClipboard();
  }

  areAllEditableElementsSelected(): boolean {
    if (!this.selectedIds.size) return false;
    let n = 0;
    const ok = (id: string, lid?: string) => !this.layerManager.isEditable(lid) || (n++, this.selectedIds.has(id));
    return this.drawingEngine.getStrokes().every(s => ok(s.id, s.layerId))
      && this.shapeManager.getShapes().every(s => ok(s.id, s.layerId))
      && this.textManager.getTexts().every(t => t.metadata?.documentRole === 'body' || ok(t.id, t.layerId))
      && this.imageManager.getImages().every(i => ok(i.id, i.layerId))
      && n > 0;
  }

  resetPageScope(): void {
    this.pageScope++;
    this.lastPastePayload = '';
    this.pasteCount = 0;
  }

  pasteInternalClipboard(onChange?: () => void): boolean {
    const entry = getSharedElementClipboardEntry();
    if (!entry) return false;
    const ctx = this.clipboardContextProvider?.();
    const nextPasteCount = JSON.stringify(entry.payload) === this.lastPastePayload ? this.pasteCount + 1 : 1;
    const placement = computeSharedPastePlacement({
      entry,
      targetPageId: ctx?.sourcePageId ?? null,
      targetSheetBounds: ctx?.sheetBounds ?? null,
      samePagePasteCount: nextPasteCount,
      getInsertionPoint: (w, h) => typeof this.drawingEngine.getInsertionPoint === 'function'
        ? this.drawingEngine.getInsertionPoint(w, h)
        : { x: 40, y: 40 },
    });
    return this.pasteElements(entry.payload, placement, onChange);
  }

  async pasteSharedClipboard(onChange?: () => void): Promise<boolean> {
    const entry = getSharedElementClipboardEntry();
    if (!entry) return false;
    const scope = this.pageScope;
    const ctx = this.clipboardContextProvider?.();
    let payload = entry.payload;
    if (payload.images.length > 0 && ctx?.imageStorage && ctx.sourcePageId) {
      payload = await ensureClipboardImagesRestored(
        payload,
        { userId: ctx.userId, ownerId: ctx.sourcePageId, workspaceId: ctx.workspaceId },
        ctx.imageStorage,
      );
      if (scope !== this.pageScope) return false;
    }
    const nextPasteCount = JSON.stringify(entry.payload) === this.lastPastePayload ? this.pasteCount + 1 : 1;
    const placement = computeSharedPastePlacement({
      entry,
      targetPageId: ctx?.sourcePageId ?? null,
      targetSheetBounds: ctx?.sheetBounds ?? null,
      samePagePasteCount: nextPasteCount,
      getInsertionPoint: (w, h) => typeof this.drawingEngine.getInsertionPoint === 'function'
        ? this.drawingEngine.getInsertionPoint(w, h)
        : { x: 40, y: 40 },
    });
    return this.pasteElements(payload, placement, onChange);
  }

  // ---- Copy / Paste ----

  copySelection(): Promise<void> {
    if (this.selectedElements.length === 0) return Promise.resolve();

    const clipboardData = this.getSelectedElementData();
    if (!clipboardData) return Promise.resolve();
    const validated = validateClipboardSnapshot(clipboardData);
    const ctx = this.clipboardContextProvider?.();
    if (!validated.snapshot) {
      if (validated.error === 'too_many_objects' || validated.error === 'too_large') {
        ctx?.onClipboardError?.('Selection is too large to copy. Select fewer items and try again.');
      }
      return Promise.resolve();
    }

    const bounds = computePayloadBounds(validated.snapshot) ?? { x: 0, y: 0, width: 1, height: 1 };
    const nonce = generateId('clip');
    setSharedElementClipboardEntry({
      nonce,
      copiedAt: Date.now(),
      sourceKind: ctx?.sourceKind ?? 'notebook',
      sourcePageId: ctx?.sourcePageId ?? null,
      sourceBounds: bounds,
      sourceSheetBounds: ctx?.sheetBounds ?? null,
      payload: validated.snapshot,
      osFingerprintAtCopy: emptyOsFingerprint(true),
      wroteOsPng: false,
      pinnedImageIds: validated.snapshot.images.map(img => img.fileId).filter(Boolean),
    });
    this.lastPastePayload = '';
    this.pasteCount = 0;

    // Pin copied image bytes before any cut/delete so source permanent deletion
    // cannot orphan an unpasted clipboard image.
    const pinPromise = validated.snapshot.images.length > 0
      ? pinClipboardImages(validated.snapshot.images, ctx?.imageStorage)
      : Promise.resolve();

    let pngPromise: Promise<boolean> = Promise.resolve(false);
    if (this.pngCopyHandler) {
      // Invoke synchronously inside the user gesture before any await so browser user activation never expires.
      // Never write raw `{"type":"panvas/elements"...}` JSON into OS `text/plain`.
      const mode = this.areAllEditableElementsSelected() ? 'page' : 'selection';
      pngPromise = Promise.resolve(this.pngCopyHandler(mode)).catch(() => false);
    }

    return Promise.all([pinPromise, pngPromise]).then(async ([, wroteOsPng]) => {
      const fp = await captureOsClipboardFingerprint().catch(() => emptyOsFingerprint(true));
      updateSharedElementClipboardOsState(nonce, fp, Boolean(wroteOsPng));
    }).catch(() => undefined);
  }

  getSelectedElementData(): { type: 'panvas/elements'; strokes: Stroke[]; shapes: any[]; texts: any[]; images: any[] } | null {
    if (this.selectedElements.length === 0) return null;
    const strokesToCopy: Stroke[] = [];
    const shapesToCopy: any[] = [];
    const textsToCopy: any[] = [];
    const imagesToCopy: any[] = [];

    const allStrokes = this.drawingEngine.getStrokes();
    const allShapes = this.shapeManager.getShapes();
    const allTexts = this.textManager.getTexts();
    const allImages = this.imageManager.getImages();

    for (const el of this.selectedElements) {
      if (el.type === 'stroke') {
        const stroke = allStrokes.find(s => s.id === el.id);
        if (stroke) strokesToCopy.push(structuredClone(stroke));
      } else if (el.type === 'shape') {
        const shape = allShapes.find(s => s.id === el.id);
        if (shape) shapesToCopy.push(structuredClone(shape));
      } else if (el.type === 'text') {
        const text = allTexts.find(s => s.id === el.id);
        if (text) textsToCopy.push(structuredClone(text));
      } else if (el.type === 'image') {
        const img = allImages.find(s => s.id === el.id);
        if (img) imagesToCopy.push(structuredClone(img));
      }
    }

    return {
      type: 'panvas/elements' as const,
      strokes: strokesToCopy,
      shapes: shapesToCopy,
      texts: textsToCopy,
      images: imagesToCopy,
    };
  }

  async cutSelection(): Promise<void> {
    await this.copySelection();
    this.deleteSelection();
  }

  selectAll(): void {
    this.clearSelection();
    for (const s of this.drawingEngine.getStrokes()) {
      if (!this.layerManager.isEditable(s.layerId)) continue;
      this.selectedIds.add(s.id);
      this.selectedElements.push({ type: 'stroke', id: s.id });
    }
    for (const sh of this.shapeManager.getShapes()) {
      if (!this.layerManager.isEditable(sh.layerId)) continue;
      this.selectedIds.add(sh.id);
      this.selectedElements.push({ type: 'shape', id: sh.id });
    }
    for (const t of this.textManager.getTexts()) {
      if (t.metadata?.documentRole === 'body' || !this.layerManager.isEditable(t.layerId)) continue;
      this.selectedIds.add(t.id);
      this.selectedElements.push({ type: 'text', id: t.id });
    }
    for (const img of this.imageManager.getImages()) {
      if (!this.layerManager.isEditable(img.layerId)) continue;
      this.selectedIds.add(img.id);
      this.selectedElements.push({ type: 'image', id: img.id });
    }
    this.notifySelectionChange();
    this.drawingEngine.redraw();
  }

  /** Move selected items to the top of their own layer and render queue. */
  bringToFront(): boolean {
    return this.reorderSelected('front');
  }

  /** Move selected items to the bottom of their own layer and render queue. */
  sendToBack(): boolean {
    return this.reorderSelected('back');
  }

  /** Move selected items one peer forward within their own layer. */
  bringForward(): boolean {
    return this.reorderSelected('forward');
  }

  /** Move selected items one peer backward within their own layer. */
  sendBackward(): boolean {
    return this.reorderSelected('backward');
  }

  /** Replace the current selection with editable objects whose centers are enclosed. */
  /** The completed freeform selection boundary, when the selection came from a
   *  freeform lasso drag; null for rectangle, gesture, and click selections. */
  getSelectionOutline(): StrokePoint[] | null {
    return this.selectionOutline;
  }

  /** Live move-preview delta used by the selection renderer to translate the
   *  freeform outline with the content during a drag. */
  getMovePreviewDelta(): { dx: number; dy: number } | null {
    return this.isDragging && this.currentDragTransform?.mode === 'move'
      ? { dx: this.currentDragTransform.dx, dy: this.currentDragTransform.dy }
      : null;
  }

  /** True when the pointer lands inside the active freeform region: the drawn
   *  selection itself starts a move, not just its bounding rectangle. */
  shouldDragFreeformRegion(x: number, y: number): boolean {
    if (this.selectedElements.length === 0 || !this.selectionOutline || this.selectionOutline.length < 3) return false;
    if (this.usesStickyDomControls()) return false;
    return isPointInsideLoop(x, y, this.selectionOutline);
  }

  selectWithinLoop(points: StrokePoint[], repaint = true, outline: StrokePoint[] | null = null): number {
    if (points.length < 3) return 0;
    let loopMinX = Infinity, loopMaxX = -Infinity, loopMinY = Infinity, loopMaxY = -Infinity;
    for (const p of points) {
      if (p.x < loopMinX) loopMinX = p.x;
      if (p.x > loopMaxX) loopMaxX = p.x;
      if (p.y < loopMinY) loopMinY = p.y;
      if (p.y > loopMaxY) loopMaxY = p.y;
    }

    const enclosed: SelectedElement[] = [];
    const consider = (element: SelectedElement, rawBox: BoundingBox | null, layerId?: string) => {
      if (!this.layerManager.isEditable(layerId)) return;
      if (!rawBox) return;
      const box = normalizeBox(rawBox);
      if (box.x + box.width < loopMinX || box.x > loopMaxX || box.y + box.height < loopMinY || box.y > loopMaxY) return;
      const centerX = box.x + box.width / 2;
      const centerY = box.y + box.height / 2;
      if (isPointInsideLoop(centerX, centerY, points)) enclosed.push(element);
    };

    for (const stroke of this.drawingEngine.getStrokes()) {
      if (!this.layerManager.isEditable(stroke.layerId)) continue;
      const b = typeof this.drawingEngine.getStrokeBounds === 'function'
        ? this.drawingEngine.getStrokeBounds(stroke)
        : null;
      const box = b ? { x: b.left, y: b.top, width: b.right - b.left, height: b.bottom - b.top } : this.getBoundingBox({ type: 'stroke', id: stroke.id });
      consider({ type: 'stroke', id: stroke.id }, box, stroke.layerId);
    }
    for (const shape of this.shapeManager.getShapes()) {
      consider({ type: 'shape', id: shape.id }, { x: shape.x, y: shape.y, width: shape.width, height: shape.height }, shape.layerId);
    }
    for (const text of this.textManager.getTexts()) {
      if (text.metadata?.documentRole !== 'body') {
        consider({ type: 'text', id: text.id }, { x: text.x, y: text.y, width: text.width, height: text.height || 100 }, text.layerId);
      }
    }
    for (const image of this.imageManager.getImages()) {
      consider({ type: 'image', id: image.id }, { x: image.x, y: image.y, width: image.width, height: image.height }, image.layerId);
    }

    if (enclosed.length === 0) return 0;
    this.selectedElements = enclosed;
    this.selectedIds = new Set(enclosed.map(element => element.id));
    this.selectionOutline = outline && outline.length >= 3 ? outline : null;
    this.notifySelectionChange();
    if (repaint) this.drawingEngine.redraw();
    return enclosed.length;
  }

  async duplicateSelection(): Promise<void> {
    const snapshot = this.getSelectedElementData();
    if (snapshot) this.pasteElements(snapshot);
  }

  pasteElements(data: any, placement?: { x: number; y: number }, onChange?: () => void): boolean {
    const validated = validateClipboardSnapshot(data);
    if (!validated.snapshot) {
      if (validated.error === 'too_many_objects' || validated.error === 'too_large') {
        this.clipboardContextProvider?.().onClipboardError?.('Selection is too large to paste or duplicate.');
      }
      return false;
    }
    if (!this.layerManager.isEditable(this.layerManager.getActiveLayerId())) return false;
    const snapshot = validated.snapshot;
    data = snapshot;
    const payload = JSON.stringify(snapshot);
    this.pasteCount = payload === this.lastPastePayload ? this.pasteCount + 1 : 1;
    this.lastPastePayload = payload;
    const bounds = computePayloadBounds(snapshot);
    const minX = bounds ? bounds.x : 0;
    const minY = bounds ? bounds.y : 0;
    const dx = placement ? placement.x - minX : 20 * this.pasteCount;
    const dy = placement ? placement.y - minY : 20 * this.pasteCount;

    const newStrokes: Stroke[] = [];
    const newShapes: any[] = [];
    const newTexts: any[] = [];
    const newImages: any[] = [];
    const targetLayerId = (_sourceLayerId?: string) => this.layerManager.getActiveLayerId();

    this.clearSelection();

    // Preserve internal relative stacking of pasted/duplicated mixed items while
    // assigning fresh strictly higher zIndex values via the engine allocators.
    const taggedNew: Array<{ kind: 'stroke' | 'shape' | 'text' | 'image'; obj: UnifiedLayerObject; originalIndex: number }> = [];
    let origIdx = 0;

    if (data.strokes) {
      for (const s of data.strokes) {
        const newStroke = { ...s, id: generateId('strk'), layerId: targetLayerId(s.layerId) };
        newStroke.points = newStroke.points.map((p: any) => ({ ...p, x: p.x + dx, y: p.y + dy }));
        taggedNew.push({ kind: 'stroke', obj: newStroke, originalIndex: origIdx++ });
        newStrokes.push(newStroke);
      }
    }

    if (data.shapes) {
      for (const s of data.shapes) {
        const newShape = { ...s, id: generateId('shp'), layerId: targetLayerId(s.layerId), x: s.x + dx, y: s.y + dy };
        taggedNew.push({ kind: 'shape', obj: newShape, originalIndex: origIdx++ });
        newShapes.push(newShape);
      }
    }

    if (data.texts) {
      for (const t of data.texts) {
        const newText = { ...t, id: generateId('txt'), layerId: targetLayerId(t.layerId), x: t.x + dx, y: t.y + dy };
        taggedNew.push({ kind: 'text', obj: newText, originalIndex: origIdx++ });
        newTexts.push(newText);
      }
    }

    if (data.images) {
      for (const img of data.images) {
        const newImg = { ...img, id: generateId('img'), layerId: targetLayerId(img.layerId), x: img.x + dx, y: img.y + dy };
        taggedNew.push({ kind: 'image', obj: newImg, originalIndex: origIdx++ });
        newImages.push(newImg);
      }
    }

    if (taggedNew.length === 0) return false;
    // Sort by original unified z-order ascending, then clear old zIndex so adding
    // assigns strictly higher monotonic z-order while preserving relative stacking.
    taggedNew.sort((a, b) => compareZOrder(a.obj, b.obj, a.originalIndex, b.originalIndex));
    for (const entry of taggedNew) {
      delete entry.obj.zIndex;
    }

    const assignedZ = new Map<string, number | undefined>();
    let hasAssigned = false;

    this.historyManager.push({
      description: 'Paste elements',
      execute: () => {
        for (const entry of taggedNew) {
          if (hasAssigned) entry.obj.zIndex = assignedZ.get(entry.obj.id);
          else delete entry.obj.zIndex;
          if (entry.kind === 'stroke') this.drawingEngine.addStroke(entry.obj as Stroke);
          else if (entry.kind === 'shape') this.shapeManager.addShape(entry.obj as Shape);
          else if (entry.kind === 'text') this.textManager.addText(entry.obj as TextObject);
          else this.imageManager.addImage(entry.obj as ImageObject);
          if (!hasAssigned) assignedZ.set(entry.obj.id, entry.obj.zIndex);
        }
        hasAssigned = true;

        this.clearSelection();
        ([['stroke', newStrokes], ['shape', newShapes], ['text', newTexts], ['image', newImages]] as const).forEach(([type, list]) => {
          list.forEach(s => { this.selectedElements.push({ type, id: s.id }); this.selectedIds.add(s.id); });
        });
        this.notifySelectionChange();
        this.drawingEngine.invalidateRenderedSurface?.();
        this.drawingEngine.redraw();
        onChange?.();
      },
      undo: () => {
        this.clearSelection();
        this.drawingEngine.removeStrokes(new Set(newStrokes.map(s => s.id)));
        this.shapeManager.removeShapes(new Set(newShapes.map(s => s.id)));
        this.textManager.removeTexts(new Set(newTexts.map(s => s.id)));
        this.imageManager.removeImages(new Set(newImages.map(s => s.id)));
        this.drawingEngine.invalidateRenderedSurface?.();
        this.drawingEngine.redraw();
        onChange?.();
      }
    });

    return true;
  }

  async pasteSelection(onChange?: () => void): Promise<void> {
    const scope = this.pageScope;
    try {
      if (hasSharedElementClipboard()) {
        const liveFp = await captureOsClipboardFingerprint().catch(() => emptyOsFingerprint(true));
        if (scope !== this.pageScope) return;
        if (shouldPreferInternalClipboard(liveFp)) {
          await this.pasteSharedClipboard(onChange);
          return;
        }
      }

      let text = '';
      if (typeof navigator !== 'undefined' && navigator.clipboard?.readText) {
        text = await navigator.clipboard.readText();
      }
      if (scope !== this.pageScope) return;

      if (!text) {
        await this.pasteSharedClipboard(onChange);
        return;
      }

      try {
        const data = JSON.parse(text);
        if (data?.type === 'panvas/elements') {
          this.pasteElements(data, undefined, onChange);
        }
      } catch {
        // Not JSON / not panvas elements
      }
    } catch (e) {
      if (scope === this.pageScope) await this.pasteSharedClipboard(onChange);
      console.error('Failed to paste from clipboard', e);
    }
  }

  // ---- Dragging & Resizing ----

  startDrag(x: number, y: number): void {
    if (this.selectedElements.length === 0) return;
    this.isDragging = true;
    this.dragStartX = x;
    this.dragStartY = y;
    this.originalPositions.clear();
    this.originalInkClips.clear();
    this.originalElementBoxes.clear();
    this.currentDragTransform = null;
    for (const el of this.selectedElements) {
      const box = this.getBoundingBox(el);
      if (box) this.originalElementBoxes.set(el.id, box);
    }

    const handleHit = this.getHandleAt(x, y);
    this.dragMode = handleHit ? handleHit.handle : 'move';
    // A move keeps the drawn region (it translates with the content during the
    // preview and is baked at commit). Resize/rotate change the geometry the
    // polygon described, so the region is invalidated for those transforms.
    if (this.dragMode !== 'move') this.selectionOutline = null;
    if (this.dragMode !== 'move') {
      if (this.selectedElements.length === 1) {
        const box = this.getBoundingBox(this.selectedElements[0]);
        this.originalBox = box && (box.width < 1 || box.height < 1) ? this.getSelectionBox(this.selectedElements[0]) : box;
      } else {
        const group = this.getCollectiveBoundingBox();
        this.originalBox = group && (group.width < 1 || group.height < 1) ? this.getCollectiveSelectionBox() : group;
      }
    } else {
      this.originalBox = null;
    }
    if (this.dragMode === 'rotate' && this.originalBox) {
      const center = { x: this.originalBox.x + this.originalBox.width / 2, y: this.originalBox.y + this.originalBox.height / 2 };
      this.rotationStartAngle = Math.atan2(y - center.y, x - center.x);
    }

    // Snapshot original positions for undo
    for (const el of this.selectedElements) {
      if (el.type === 'shape') {
        const shape = this.shapeManager.getShapes().find(s => s.id === el.id);
        if (shape) {
          this.originalPositions.set(el.id, { x: shape.x, y: shape.y, width: shape.width, height: shape.height, rotation: shape.rotation ?? 0 });
        }
      } else if (el.type === 'text') {
        const text = this.textManager.getTexts().find(t => t.id === el.id);
        if (text) {
          this.originalPositions.set(el.id, { x: text.x, y: text.y, width: text.width, height: text.height, rotation: text.rotation ?? 0 });
        }
      } else if (el.type === 'image') {
        const img = this.imageManager.getImages().find(i => i.id === el.id);
        if (img) {
          this.originalPositions.set(el.id, { x: img.x, y: img.y, width: img.width, height: img.height, rotation: img.rotation });
        }
      }
      // Stroke geometry stays canonical during the gesture. The renderer draws
      // retained paths through currentDragTransform, and finishDrag commits the
      // final points once. This avoids O(points) mutation and bounds
      // invalidation on every pointer frame.
    }
    this.flushPendingSelectionRedraw();
    this.drawingEngine.beginSelectionDrag?.(this.selectedElements);
  }

  getCurrentDragTransform(): DragTransform | null {
    return this.currentDragTransform;
  }

  dragTo(x: number, y: number): void {
    if (!this.isDragging) return;
    this.invalidateCollectiveBoundingBox();
    // A pointerup without movement (or a first raw update at the exact start
    // point) has no preview to paint. Keep the pending pointerdown selection
    // damage instead of replaying the page just to draw an identity transform.
    if (!this.currentDragTransform && x === this.dragStartX && y === this.dragStartY) return;
    // The drag repaint covers the pending pointerdown selection damage.
    this.flushPendingSelectionRedraw();

    if (this.dragMode === 'move') {
      const dx = x - this.dragStartX;
      const dy = y - this.dragStartY;
      this.currentDragTransform = { mode: 'move', dx, dy };

      for (const el of this.selectedElements) {
        if (el.type === 'stroke') continue;
        const orig = this.originalPositions.get(el.id);
        if (!orig) continue;
        const object = this.getObject(el);
        if (object) {
          applyGroupedTranslation(object, orig, dx, dy);
        }
      }
    } else if (this.originalBox) {
      const dx = x - this.dragStartX;
      const dy = y - this.dragStartY;
      const box = this.originalBox;

      if (this.dragMode === 'rotate') {
        const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
        const delta = (Math.atan2(y - center.y, x - center.x) - this.rotationStartAngle) * 180 / Math.PI;
        const rad = delta * Math.PI / 180;
        const cos = Math.cos(rad);
        const sin = Math.sin(rad);
        this.currentDragTransform = { mode: 'rotate', dx, dy, cos, sin, center };

        for (const el of this.selectedElements) {
          if (el.type === 'stroke') continue;
          const origPos = this.originalPositions.get(el.id);
          if (!origPos) continue;

          const object = this.getObject(el) as (MixedPlacementObject & { rotation?: number }) | undefined;
          if (object && typeof origPos === 'object' && !Array.isArray(origPos)) {
            if (this.selectedElements.length === 1) {
              object.rotation = ((origPos.rotation ?? 0) + delta + 360) % 360;
            } else {
              const objW = origPos.width ?? 100;
              const objH = origPos.height ?? 40;
              const origObjCx = origPos.x + objW / 2;
              const origObjCy = origPos.y + objH / 2;
              const ox = origObjCx - center.x;
              const oy = origObjCy - center.y;
              const newObjCx = center.x + ox * cos - oy * sin;
              const newObjCy = center.y + ox * sin + oy * cos;
              object.x = newObjCx - objW / 2;
              object.y = newObjCy - objH / 2;
              object.rotation = ((origPos.rotation ?? 0) + delta + 360) % 360;
            }
          }
        }
        this.drawingEngine.redraw();
        return;
      }

      if (this.selectedElements.length === 1 && (this.selectedElements[0].type === 'text' || this.selectedElements[0].type === 'shape' || this.selectedElements[0].type === 'image')) {
        const el = this.selectedElements[0];
        const origPos = this.originalPositions.get(el.id);
        const object = this.getObject(el) as { x: number; y: number; width: number; height?: number; rotation?: number } | undefined;
        if (object && origPos) this.resizeRotatedBox(object, origPos, this.dragMode, dx, dy, el.type === 'text' ? 40 : el.type === 'image' ? 20 : 10);
        this.drawingEngine.redraw();
        return;
      }

      let scaleX = 1;
      let scaleY = 1;
      let transX = box.x;
      let transY = box.y;

      // Corner handles preserve the original aspect ratio; the opposite corner
      // (already the transform origin below) stays fixed. Side handles keep
      // their free single-axis resize.
      const cornerResize = this.dragMode === 'br' || this.dragMode === 'bl' || this.dragMode === 'tr' || this.dragMode === 'tl';
      if (this.dragMode === 'br') {
        scaleX = (box.width + dx) / box.width;
        scaleY = cornerResize ? scaleX : (box.height + dy) / box.height;
      } else if (this.dragMode === 'bl') {
        scaleX = (box.width - dx) / box.width;
        scaleY = cornerResize ? scaleX : (box.height + dy) / box.height;
        transX = box.x + box.width;
      } else if (this.dragMode === 'tr') {
        scaleX = (box.width + dx) / box.width;
        scaleY = cornerResize ? scaleX : (box.height - dy) / box.height;
        transY = box.y + box.height;
      } else if (this.dragMode === 'tl') {
        scaleX = (box.width - dx) / box.width;
        scaleY = cornerResize ? scaleX : (box.height - dy) / box.height;
        transX = box.x + box.width;
        transY = box.y + box.height;
      } else if (this.dragMode === 'mr') {
        scaleX = (box.width + dx) / box.width;
        scaleY = 1;
      } else if (this.dragMode === 'ml') {
        scaleX = (box.width - dx) / box.width;
        scaleY = 1;
        transX = box.x + box.width;
      } else if (this.dragMode === 'bc') {
        scaleX = 1;
        scaleY = (box.height + dy) / box.height;
      } else if (this.dragMode === 'tc') {
        scaleX = 1;
        scaleY = (box.height - dy) / box.height;
        transY = box.y + box.height;
      }

      if (Math.abs(scaleX) < 0.05) scaleX = 0.05 * Math.sign(scaleX) || 0.05;
      if (Math.abs(scaleY) < 0.05) scaleY = 0.05 * Math.sign(scaleY) || 0.05;
      this.currentDragTransform = { mode: 'scale', dx, dy, scaleX, scaleY, transX, transY };

      for (const el of this.selectedElements) {
        if (el.type === 'stroke') continue;
        const origPos = this.originalPositions.get(el.id);
        if (!origPos) continue;

        const object = this.getObject(el) as (MixedPlacementObject & { rotation?: number }) | undefined;
        if (object && typeof origPos === 'object' && !Array.isArray(origPos)) {
          const relX = origPos.x - transX;
          const relY = origPos.y - transY;
          const newX = transX + relX * scaleX;
          const newY = transY + relY * scaleY;
          const newW = Math.max(10, (origPos.width ?? 100) * Math.abs(scaleX));
          const newH = origPos.height ? Math.max(10, origPos.height * Math.abs(scaleY)) : undefined;
          object.x = scaleX >= 0 ? newX : newX - newW;
          object.y = scaleY >= 0 ? newY : newY - (newH ?? 0);
          object.width = newW;
          if (newH !== undefined) object.height = newH;
        }
      }
    }

    this.drawingEngine.redraw();
  }

  finishDrag(x: number, y: number): boolean {
    const oldOutlineDamage = this.getOutlineDamage();
    // Bake the committed move into the drawn region so the polygon stays
    // aligned with the content it selected. Resize/rotate already cleared it.
    if (this.dragMode === 'move' && this.selectionOutline) {
      const dx = x - this.dragStartX, dy = y - this.dragStartY;
      this.selectionOutline = this.selectionOutline.map(point => ({ ...point, x: point.x + dx, y: point.y + dy }));
    }
    if (!this.isDragging) return false;
    const pendingSelectDamage = this.pendingSelectRedraw;
    this.cancelPendingSelectionRedraw();
    const transform = this.currentDragTransform;
    const elements = [...this.selectedElements];
    const dx = x - this.dragStartX;
    const dy = y - this.dragStartY;
    const isClick = Math.abs(dx) < 1 && Math.abs(dy) < 1;

    // Capture the union of the drag-start boxes and the preview boxes before
    // clearing drag state. A full 1,200-stroke replay costs tens of
    // milliseconds; repainting only the damaged page region keeps the pointerup
    // task short while producing identical pixels. The margin covers selection
    // handles and the rotation stem, which live outside the element box.
    let damage: EraseBounds | null = null;
    let damageComplete = !isClick;
    if (!isClick) {
      const margin = Math.max(48, 48 / Math.max(0.05, this.getViewportScale()));
      const includeBounds = (next: EraseBounds | null | undefined) => {
        if (!next) return;
        damage = this.unionDamage(damage, next);
      };
      const include = (box: BoundingBox | null | undefined, rotationDeg = 0, extraPad = 0) => {
        if (!box) { damageComplete = false; return; }
        includeBounds(rotatedBoxAabb(box, rotationDeg, margin + extraPad));
      };
      includeBounds(oldOutlineDamage);
      includeBounds(this.getOutlineDamage());
      for (const el of elements) {
        const origPos = this.originalPositions.get(el.id);
        const origRot = el.type !== 'stroke' && origPos && typeof origPos === 'object' && !Array.isArray(origPos) ? (origPos.rotation ?? 0) : 0;
        const stroke = el.type === 'stroke' ? this.getStroke(el.id) : undefined;
        const strokePad = stroke ? strokeBoundsPadding(stroke) : 0;
        include(this.originalElementBoxes.get(el.id), origRot, strokePad);
        include(this.getBoundingBox(el), el.type === 'stroke' ? 0 : this.getObjectRotation(el), strokePad);
        if (stroke && typeof this.drawingEngine.getStrokeBounds === 'function') {
          const b = this.drawingEngine.getStrokeBounds(stroke);
          includeBounds({ left: b.left - margin, top: b.top - margin, right: b.right + margin, bottom: b.bottom + margin });
        }
      }
      includeBounds(this.getSelectionDamage());
    }

    this.isDragging = false;
    this.currentDragTransform = null;
    this.originalElementBoxes.clear();
    this.invalidateCollectiveBoundingBox();
    this.drawingEngine.endSelectionDrag?.();

    if (isClick) {
      // Clear the preview transform even when the gesture was a click. The only
      // pixels that can differ from the pre-gesture frame are the old/new
      // selection bounds (plus a sub-pixel preview), so avoid a full replay.
      const damage = this.unionDamage(pendingSelectDamage, this.getSelectionDamage());
      if (damage) this.drawingEngine.redraw(damage);
      return false;
    }
    const dirty = damageComplete ? damage ?? undefined : undefined;

    const origMap = new Map(this.originalPositions);
    const originalInkClips = new Map(this.originalInkClips);
    const finalInkClips = new Map<string, Stroke['inkClip']>();

    // Create deep copy of new state to save in history. Stroke points were not
    // mutated during the gesture, so their canonical values are still the
    // drag-start originals and can be captured exactly once here.
    const finalMap = new Map();
    for (const el of elements) {
      if (el.type === 'shape') {
        const shape = this.shapeManager.getShapes().find(s => s.id === el.id);
        if (shape) {
          finalMap.set(el.id, { x: shape.x, y: shape.y, width: shape.width, height: shape.height, rotation: shape.rotation ?? 0 });
        }
      } else if (el.type === 'text') {
        const text = this.textManager.getTexts().find(t => t.id === el.id);
        if (text) {
          finalMap.set(el.id, { x: text.x, y: text.y, width: text.width, height: text.height, rotation: text.rotation ?? 0 });
        }
      } else if (el.type === 'image') {
        const image = this.imageManager.getImages().find(item => item.id === el.id);
        if (image) {
          finalMap.set(el.id, { x: image.x, y: image.y, width: image.width, height: image.height, rotation: image.rotation });
        }
      } else {
        const stroke = this.getStroke(el.id);
        if (stroke) {
          const originalPoints = stroke.points.map(point => ({ ...point }));
          origMap.set(el.id, originalPoints);
          originalInkClips.set(el.id, stroke.inkClip ? structuredClone(stroke.inkClip) : undefined);
          finalMap.set(el.id, this.transformStrokePoints(originalPoints, transform));
          finalInkClips.set(el.id, this.transformStrokeClip(stroke.inkClip, transform));
        }
      }
    }

    const applyStroke = (el: SelectedElement, state: StrokePoint[], clip: Stroke['inkClip']) => {
      const stroke = this.getStroke(el.id);
      if (!stroke) return;
      // Replace whole arrays instead of editing samples in place. Committed ink
      // can then share its numeric arrays with the persistence/history snapshot,
      // making the first autosave O(strokes) instead of O(strokes * points).
      stroke.points = state;
      stroke.inkClip = clip;
      this.drawingEngine.invalidateStrokeGeometry?.(el.id);
      this.drawingEngine.primeStrokeSnapshot?.(el.id);
    };

    // Apply the final canonical geometry before the already-executed history
    // entry publishes its scene mutation/snapshot.
    for (const el of elements) {
      if (el.type !== 'stroke') continue;
      const finalState = finalMap.get(el.id);
      if (finalState) applyStroke(el, finalState, finalInkClips.get(el.id));
    }
    this.drawingEngine.redraw(dirty);

    this.historyManager.pushExecuted({
      description: this.dragMode === 'move' ? 'Move elements' : 'Resize element',
      execute: () => {
        for (const el of elements) {
          const finalState = finalMap.get(el.id);
          if (!finalState) continue;
          if (el.type === 'shape') {
            const shape = this.shapeManager.getShapes().find(s => s.id === el.id);
            if (shape) {
              shape.x = finalState.x;
              shape.y = finalState.y;
              shape.width = finalState.width;
              shape.height = finalState.height;
              shape.rotation = finalState.rotation;
            }
          } else if (el.type === 'text') {
            const text = this.textManager.getTexts().find(t => t.id === el.id);
            if (text) {
              text.x = finalState.x;
              text.y = finalState.y;
              text.width = finalState.width;
              text.height = finalState.height;
              text.rotation = finalState.rotation;
            }
          } else if (el.type === 'image') {
            const image = this.imageManager.getImages().find(item => item.id === el.id);
            if (image) {
              image.x = finalState.x;
              image.y = finalState.y;
              image.width = finalState.width;
              image.height = finalState.height;
              image.rotation = finalState.rotation;
            }
          } else {
            applyStroke(el, finalState, finalInkClips.get(el.id));
          }
        }
        this.drawingEngine.redraw(dirty);
      },
      undo: () => {
        for (const el of elements) {
          const orig = origMap.get(el.id);
          if (!orig) continue;
          if (el.type === 'shape') {
            const shape = this.shapeManager.getShapes().find(s => s.id === el.id);
            if (shape) {
              shape.x = orig.x;
              shape.y = orig.y;
              shape.width = orig.width;
              shape.height = orig.height;
              shape.rotation = orig.rotation;
            }
          } else if (el.type === 'text') {
            const text = this.textManager.getTexts().find(t => t.id === el.id);
            if (text) {
              text.x = orig.x;
              text.y = orig.y;
              text.width = orig.width;
              text.height = orig.height;
              text.rotation = orig.rotation;
            }
          } else if (el.type === 'image') {
            const image = this.imageManager.getImages().find(item => item.id === el.id);
            if (image) {
              image.x = orig.x;
              image.y = orig.y;
              image.width = orig.width;
              image.height = orig.height;
              image.rotation = orig.rotation;
            }
          } else {
            applyStroke(el, orig, originalInkClips.get(el.id));
          }
        }
        this.drawingEngine.redraw(dirty);
      }
    });

    return true;
  }

  private transformStrokePoints(points: StrokePoint[], transform: DragTransform | null): StrokePoint[] {
    if (!transform) return points.map(point => ({ ...point }));
    if (transform.mode === 'move') {
      return points.map(point => ({ ...point, x: point.x + transform.dx, y: point.y + transform.dy }));
    }
    if (transform.mode === 'rotate' && transform.center && transform.cos !== undefined && transform.sin !== undefined) {
      const { center, cos, sin } = transform;
      return points.map(point => {
        const ox = point.x - center.x;
        const oy = point.y - center.y;
        return { ...point, x: center.x + ox * cos - oy * sin, y: center.y + ox * sin + oy * cos };
      });
    }
    if (transform.mode === 'scale' && transform.scaleX !== undefined && transform.scaleY !== undefined
      && transform.transX !== undefined && transform.transY !== undefined) {
      const { scaleX, scaleY, transX, transY } = transform;
      return points.map(point => ({
        ...point,
        x: transX + (point.x - transX) * scaleX,
        y: transY + (point.y - transY) * scaleY,
      }));
    }
    return points.map(point => ({ ...point }));
  }

  private transformStrokeClip(clip: Stroke['inkClip'], transform: DragTransform | null): Stroke['inkClip'] {
    if (!clip) return undefined;
    if (transform?.mode === 'scale' && transform.scaleX !== undefined && transform.scaleY !== undefined) {
      return clip.map(polygon => polygon.map(ring => ring.map(([clipX, clipY]) => [clipX * transform.scaleX!, clipY * transform.scaleY!])));
    }
    return structuredClone(clip);
  }

  // ---- Rendering Selection Bounding Boxes ----

  private selectionControlsVisible = true;

  private usesStickyDomControls(): boolean {
    const selected = this.selectedElements;
    return selected.length === 1 && selected[0].type === 'text'
      && this.textManager.getTexts().some(text => text.id === selected[0].id && text.metadata?.isStickyNote === true);
  }

  /** Single floating text boxes render their own crisp DOM border & resize handles. */
  private usesSingleTextDomControls(): boolean {
    const selected = this.selectedElements;
    return selected.length === 1 && selected[0].type === 'text'
      && this.textManager.getTexts().some(text => text.id === selected[0].id);
  }

  setSelectionControlsVisible(visible: boolean): void {
    this.selectionControlsVisible = visible;
    this.drawingEngine.redraw();
  }

  renderSelection(ctx: CanvasRenderingContext2D): void {
    if (!this.selectionControlsVisible) return;
    if (this.selectedElements.length === 0) return;

    // A single floating text box or sticky note retains logical selection,
    // clipboard and history ownership while its DOM surface owns the single
    // crisp border and resize handles. Multi-selections keep canvas painting.
    if (this.usesSingleTextDomControls()) return;

    ctx.save();
    this.viewport?.applyTransform?.(ctx);

    const viewportScale = this.getViewportScale();
    const dpr = Math.max(
      1,
      (this.viewport as unknown as { getDevicePixelRatio?: () => number } | undefined)?.getDevicePixelRatio?.()
        ?? (typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1),
    );
    const matrix = typeof ctx.getTransform === 'function' ? ctx.getTransform() : null;
    const scale = matrix ? Math.min(viewportScale, Math.max(0.25, Math.hypot(matrix.a, matrix.b) / dpr)) : viewportScale;

    ctx.strokeStyle = '#3b82f6'; // Panvas blue
    ctx.lineWidth = 1.5 / scale;
    ctx.setLineDash([5 / scale, 5 / scale]);

    // The actual region the user drew with the freeform lasso. It is the
    // PRIMARY visible boundary of a freeform selection: it translates with the
    // live move preview, and the ordinary rectangular frame is suppressed so
    // the two never compete. Handles and the rotation stem remain usable.
    const freeformOutline = this.selectionOutline && this.selectionOutline.length >= 3 ? this.selectionOutline : null;
    const previewDx = freeformOutline && this.isDragging && this.currentDragTransform?.mode === 'move' ? this.currentDragTransform.dx : 0;
    const previewDy = freeformOutline && this.isDragging && this.currentDragTransform?.mode === 'move' ? this.currentDragTransform.dy : 0;
    if (freeformOutline) {
      ctx.beginPath();
      ctx.moveTo(freeformOutline[0].x + previewDx, freeformOutline[0].y + previewDy);
      for (let i = 1; i < freeformOutline.length; i++) ctx.lineTo(freeformOutline[i].x + previewDx, freeformOutline[i].y + previewDy);
      ctx.closePath();
      ctx.stroke();
      ctx.setLineDash([5 / scale, 5 / scale]);
    }

    if (this.selectedElements.length > 1) {
      const box = this.getCollectiveSelectionBox() ?? this.getCollectiveBoundingBox();
      if (box) {
        const frame = selectionFrameFor(box);
        if (!freeformOutline) ctx.strokeRect(frame.x, frame.y, frame.width, frame.height);

        ctx.fillStyle = '#ffffff';
        ctx.setLineDash([]);
        const handleSize = 8 / scale;
        const h2 = handleSize / 2;
        const midX = box.x + box.width / 2;

        const handles = handleAnchorsFor(box);

        for (const c of handles) {
          ctx.strokeRect(c.x - h2, c.y - h2, handleSize, handleSize);
          ctx.fillRect(c.x - h2, c.y - h2, handleSize, handleSize);
        }

        ctx.beginPath();
        ctx.moveTo(midX, frame.y);
        ctx.lineTo(midX, box.y - 32 / scale);
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(midX, box.y - 32 / scale, 5 / scale, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    } else {
      for (const el of this.selectedElements) {
        const box = this.getSelectionBox(el);
        if (box) {
          const rotation = this.getObjectRotation(el) * Math.PI / 180;
          const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
          ctx.save();
          ctx.translate(center.x, center.y);
          ctx.rotate(rotation);
          ctx.translate(-center.x, -center.y);
          const frame = selectionFrameFor(box);
          if (!freeformOutline) ctx.strokeRect(frame.x, frame.y, frame.width, frame.height);

          // Draw 8 resize handles on the same frame the hit-test uses
          ctx.fillStyle = '#ffffff';
          ctx.setLineDash([]);
          const handleSize = 8 / scale;
          const h2 = handleSize / 2;
          const midX = box.x + box.width / 2;

          const handles = handleAnchorsFor(box);

          for (const c of handles) {
            ctx.strokeRect(c.x - h2, c.y - h2, handleSize, handleSize);
            ctx.fillRect(c.x - h2, c.y - h2, handleSize, handleSize);
          }

          // Draw rotation handle (circle above top-center)
          ctx.beginPath();
          ctx.moveTo(midX, frame.y);
          ctx.lineTo(midX, box.y - 32 / scale);
          ctx.stroke();

          ctx.beginPath();
          ctx.arc(midX, box.y - 32 / scale, 5 / scale, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();

          ctx.restore();
        }
      }
    }



    ctx.restore();
  }

  private reorderSelected(action: ZOrderAction): boolean {
    if (this.selectedElements.length === 0) return false;

    const before = this.getObjectOrderSnapshot();
    const allObjects: UnifiedLayerObject[] = [
      ...before.images,
      ...before.strokes,
      ...before.shapes,
      ...before.texts.filter(isFreeformZObject),
    ];
    const selectedIds = new Set(this.selectedElements.map(element => element.id));
    const editableIds = new Set(
      allObjects
        .filter(item => selectedIds.has(item.id) && this.layerManager.isEditable(item.layerId))
        .map(item => item.id),
    );
    if (editableIds.size === 0) return false;

    const getBounds = (obj: UnifiedLayerObject): BoundingBox | null => {
      if (obj.type === 'stroke') {
        const b = typeof this.drawingEngine.getStrokeBounds === 'function'
          ? this.drawingEngine.getStrokeBounds(obj)
          : null;
        return b ? { x: b.left, y: b.top, width: Math.max(1, b.right - b.left), height: Math.max(1, b.bottom - b.top) } : this.getBoundingBox({ type: 'stroke', id: obj.id });
      }
      return {
        x: Math.min(obj.x, obj.x + obj.width),
        y: Math.min(obj.y, obj.y + (obj.height ?? 100)),
        width: Math.max(1, Math.abs(obj.width)),
        height: Math.max(1, Math.abs(obj.height ?? 100)),
      };
    };

    const result = reorderUnifiedLayerObjects(allObjects, editableIds, action, getBounds);
    if (!result.changed) return false;

    const sortByNextZ = <T extends UnifiedLayerObject>(items: readonly T[]): T[] => (
      [...items].sort((a, b) => {
        const layerA = a.layerId ?? 'layer-default';
        const layerB = b.layerId ?? 'layer-default';
        if (layerA !== layerB) return 0;
        const za = result.nextZById.get(a.id);
        const zb = result.nextZById.get(b.id);
        if (za !== undefined && zb !== undefined) return za - zb;
        return compareZOrder(a, b);
      })
    );

    const nextZById = new Map<string, number | undefined>();
    for (const [id, z] of result.nextZById) nextZById.set(id, z);

    const next: ObjectOrderSnapshot = {
      strokes: sortByNextZ(before.strokes),
      shapes: sortByNextZ(before.shapes),
      texts: sortByNextZ(before.texts),
      images: sortByNextZ(before.images),
      zById: nextZById,
    };

    this.applyObjectOrder(next);
    this.historyManager.pushExecuted({
      description: `Arrange ${action}`,
      execute: () => this.applyObjectOrder(next),
      undo: () => this.applyObjectOrder(before),
    });
    return true;
  }

  private getObjectOrderSnapshot(): ObjectOrderSnapshot {
    const strokes = [...this.drawingEngine.getStrokes()];
    const shapes = [...this.shapeManager.getShapes()];
    const texts = [...this.textManager.getTexts()];
    const images = [...this.imageManager.getImages()];
    const zById = new Map<string, number | undefined>();
    for (const item of [...strokes, ...shapes, ...texts, ...images]) {
      zById.set(item.id, item.zIndex);
    }
    return { strokes, shapes, texts, images, zById };
  }

  private applyObjectOrder(order: ObjectOrderSnapshot): void {
    const applyCollection = <T extends { id: string; zIndex?: number }>(target: T[], next: T[]) => {
      target.splice(0, target.length, ...next);
      for (const item of target) {
        if (order.zById.has(item.id)) {
          const z = order.zById.get(item.id);
          if (z === undefined) delete item.zIndex;
          else item.zIndex = z;
        }
      }
    };
    applyCollection(this.drawingEngine.getStrokes(), order.strokes);
    applyCollection(this.shapeManager.getShapes(), order.shapes);
    applyCollection(this.textManager.getTexts(), order.texts);
    applyCollection(this.imageManager.getImages(), order.images);
    this.textManager.bumpVersion?.();
    this.drawingEngine.syncStrokesIndex?.();
    this.drawingEngine.invalidateRenderedSurface?.();
    this.drawingEngine.redraw();
  }

  private objectOrderChanged(before: ObjectOrderSnapshot, next: ObjectOrderSnapshot): boolean {
    for (const [id, z] of next.zById) {
      if (before.zById.get(id) !== z) return true;
    }
    return [
      [before.strokes, next.strokes],
      [before.shapes, next.shapes],
      [before.texts, next.texts],
      [before.images, next.images],
    ].some(([previous, current]) => previous.some((item, index) => item.id !== current[index]?.id));
  }

  private getStroke(id: string): Stroke | undefined {
    if (typeof this.drawingEngine.getStrokeById === 'function') {
      return this.drawingEngine.getStrokeById(id);
    }
    return this.drawingEngine.getStrokes?.()?.find(s => s.id === id);
  }

  private getObject(element: SelectedElement): MixedPlacementObject | undefined {
    if (element.type === 'stroke') {
      return this.getStroke(element.id);
    }
    if (element.type === 'shape') {
      return this.shapeManager.getShapes().find(item => item.id === element.id);
    }
    if (element.type === 'text') {
      return this.textManager.getTexts().find(item => item.id === element.id);
    }
    return this.imageManager.getImages().find(item => item.id === element.id);
  }

  private getObjectRotation(element: SelectedElement): number {
    const object = this.getObject(element) as { rotation?: number } | undefined;
    return object?.rotation ?? 0;
  }

  private resizeRotatedBox(object: { x: number; y: number; width: number; height?: number; rotation?: number }, original: any, handle: Exclude<ResizeHandle, null | 'rotate'>, worldDx: number, worldDy: number, minimum: number): void {
    const angle = (original.rotation ?? 0) * Math.PI / 180;
    const dx = worldDx * Math.cos(angle) + worldDy * Math.sin(angle);
    const dy = -worldDx * Math.sin(angle) + worldDy * Math.cos(angle);
    const affectsLeft = handle.includes('l'), affectsRight = handle.includes('r');
    const affectsTop = handle.includes('t'), affectsBottom = handle.includes('b');
    const widthDelta = affectsRight ? dx : affectsLeft ? -dx : 0;
    const heightDelta = affectsBottom ? dy : affectsTop ? -dy : 0;
    const width = Math.max(minimum, original.width + widthDelta);
    // Corner handles preserve the original aspect ratio (the half-shift center
    // update below already anchors the opposite corner); side handles stay free.
    const cornerResize = (affectsLeft || affectsRight) && (affectsTop || affectsBottom);
    const height = cornerResize && original.width > 0
      ? Math.max(minimum, width * ((original.height ?? 40) / original.width))
      : Math.max(minimum, (original.height ?? 40) + heightDelta);
    const appliedWidthDelta = width - original.width;
    const appliedHeightDelta = height - (original.height ?? 40);
    const localShiftX = affectsRight ? appliedWidthDelta / 2 : affectsLeft ? -appliedWidthDelta / 2 : 0;
    const localShiftY = affectsBottom ? appliedHeightDelta / 2 : affectsTop ? -appliedHeightDelta / 2 : 0;
    const centerX = original.x + original.width / 2 + localShiftX * Math.cos(angle) - localShiftY * Math.sin(angle);
    const centerY = original.y + (original.height ?? 40) / 2 + localShiftX * Math.sin(angle) + localShiftY * Math.cos(angle);
    object.x = centerX - width / 2;
    object.y = centerY - height / 2;
    object.width = width;
    object.height = height;
  }

  /**
   * The box the selection UI should frame and anchor handles on. Line and arrow
   * shapes use their visual ink bounds (stroke width, endpoint styles, arrow
   * heads) so horizontal/vertical lines never produce a degenerate zero-height
   * or zero-width handle strip. Resize math keeps operating on the logical
   * endpoint rectangle via getBoundingBox.
   */
  private getSelectionBox(el: SelectedElement): BoundingBox | null {
    if (el.type === 'shape') {
      const shape = (typeof this.shapeManager.getShape === 'function' ? this.shapeManager.getShape(el.id) : undefined) ?? this.shapeManager.getShapes().find(s => s.id === el.id);
      if (shape && isLinearShapeType(shape.shapeType)) {
        const bounds = buildLineStyleGeometry(shape).bounds;
        return { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
      }
    }
    return this.getBoundingBox(el);
  }

  private getBoundingBox(el: SelectedElement): BoundingBox | null {
    if (el.type === 'shape') {
      const shape = (typeof this.shapeManager.getShape === 'function' ? this.shapeManager.getShape(el.id) : undefined) ?? this.shapeManager.getShapes().find(s => s.id === el.id);
      if (!shape) return null;
      return { x: shape.x, y: shape.y, width: shape.width, height: shape.height };
    } else if (el.type === 'text') {
      const text = this.textManager.getTexts().find(t => t.id === el.id);
      if (!text) return null;
      return { x: text.x, y: text.y, width: text.width, height: text.height || 100 };
    } else if (el.type === 'image') {
      const img = (typeof this.imageManager.getImage === 'function' ? this.imageManager.getImage(el.id) : undefined) ?? this.imageManager.getImages().find(i => i.id === el.id);
      if (!img) return null;
      return { x: img.x, y: img.y, width: img.width, height: img.height };
    } else {
      if (this.isDragging && this.currentDragTransform && this.originalElementBoxes.has(el.id)) {
        const origBox = this.originalElementBoxes.get(el.id)!;
        const t = this.currentDragTransform;
        if (t.mode === 'move') {
          return {
            x: origBox.x + t.dx,
            y: origBox.y + t.dy,
            width: origBox.width,
            height: origBox.height,
          };
        }
        if (t.mode === 'scale' && t.scaleX !== undefined && t.scaleY !== undefined && t.transX !== undefined && t.transY !== undefined) {
          const x1 = t.transX + (origBox.x - t.transX) * t.scaleX;
          const x2 = t.transX + (origBox.x + origBox.width - t.transX) * t.scaleX;
          const y1 = t.transY + (origBox.y - t.transY) * t.scaleY;
          const y2 = t.transY + (origBox.y + origBox.height - t.transY) * t.scaleY;
          return {
            x: Math.min(x1, x2),
            y: Math.min(y1, y2),
            width: Math.abs(x2 - x1),
            height: Math.abs(y2 - y1),
          };
        }
        if (t.mode === 'rotate' && t.cos !== undefined && t.sin !== undefined && t.center) {
          const corners = [
            { x: origBox.x, y: origBox.y },
            { x: origBox.x + origBox.width, y: origBox.y },
            { x: origBox.x, y: origBox.y + origBox.height },
            { x: origBox.x + origBox.width, y: origBox.y + origBox.height },
          ];
          let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
          for (const c of corners) {
            const ox = c.x - t.center.x;
            const oy = c.y - t.center.y;
            const rx = t.center.x + ox * t.cos - oy * t.sin;
            const ry = t.center.y + ox * t.sin + oy * t.cos;
            if (rx < minX) minX = rx;
            if (rx > maxX) maxX = rx;
            if (ry < minY) minY = ry;
            if (ry > maxY) maxY = ry;
          }
          return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
        }
      }

      const stroke = this.getStroke(el.id);
      if (!stroke || stroke.points.length === 0) return null;

      if (typeof (this.drawingEngine as any).getStrokePointBounds === 'function') {
        const ptBounds = (this.drawingEngine as any).getStrokePointBounds(stroke);
        if (ptBounds) return ptBounds;
      }

      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const p of stroke.points) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      }
      return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
    }
  }

  getOriginalPosition(id: string): any {
    return this.originalPositions.get(id);
  }

  getOriginalElementBox(id: string): BoundingBox | undefined {
    return this.originalElementBoxes.get(id);
  }

  getSelectionSnapshotBounds(pageEl: HTMLElement | null = null): BoundingBox | null {
    let b: EraseBounds | null = null;
    for (const el of this.selectedElements) {
      const box = this.getSelectionBox(el);
      if (!box) continue;
      const st = el.type === 'stroke' ? this.getStroke(el.id) : undefined;
      const sh = el.type === 'shape' ? this.shapeManager.getShapes().find(s => s.id === el.id) : undefined;
      const pad = st ? strokeBoundsPadding(st) : sh ? (isLinearShapeType(sh.shapeType) ? 0 : (sh.strokeWidth || 2) / 2 + 2) : 2;
      const h = el.type === 'text' ? Math.max(box.height, pageEl?.querySelector<HTMLElement>(`[data-text-object-id="${el.id}"]`)?.offsetHeight ?? 0) : box.height;
      b = this.unionDamage(b, rotatedBoxAabb({ ...box, height: h }, el.type === 'stroke' ? 0 : this.getObjectRotation(el), pad));
    }
    return b ? { x: b.left, y: b.top, width: Math.max(1, b.right - b.left), height: Math.max(1, b.bottom - b.top) } : null;
  }

  tidySelectedHandwriting(): boolean {
    const res = tidyHandwritingStrokes(this.getSelectedStrokes());
    if (!res.changed) return false;
    const apply = (list: Stroke[]) => {
      for (const s of list) {
        const target = this.getStroke(s.id);
        if (!target) continue;
        target.points = s.points.map(p => ({ ...p }));
        target.inkClip = s.inkClip ? structuredClone(s.inkClip) : undefined;
        this.drawingEngine.invalidateStrokeGeometry?.(s.id);
        this.drawingEngine.primeStrokeSnapshot?.(s.id);
      }
      this.invalidateCollectiveBoundingBox();
      this.drawingEngine.redraw();
    };
    this.historyManager.push({ description: 'Tidy handwriting', execute: () => apply(res.after), undo: () => apply(res.before) });
    return true;
  }
}
