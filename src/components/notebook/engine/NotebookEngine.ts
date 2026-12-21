// ============================================
// Panvas — Notebook Engine (Orchestrator)
// ============================================
// Ties all managers together into one notebook engine instance.
// React components interact with this single object.

import type { DrawingData, Stroke, Shape, PageProperties, NotebookObject, TextObject } from './drawingTypes';
import { createEmptyDrawingData, DEFAULT_PAGE_LAYER_ID } from './drawingTypes';
import { ViewportManager } from './ViewportManager';
import { ToolManager } from './ToolManager';
import { HistoryManager } from './HistoryManager';
import { DrawingEngine } from './DrawingEngine';
import { EraserEngine } from './EraserEngine';
import { adoptPageStrokeSnapshot, cloneStrokeSnapshot } from './cloneStrokeSnapshot.ts';
import { ShapeManager } from './ShapeManager';
import { TextManager } from './TextManager';
import { ImageManager } from './ImageManager';
import { SelectionEngine } from './SelectionEngine';
import { InputManager } from './InputManager';
import { LayerManager } from './LayerManager';
import { AudioNoteManager } from './AudioNoteManager';
import type { RulerManager } from './RulerManager.ts';
import type { LaserManager } from './LaserManager.ts';
import {
  createBeautifiedTextPlacement,
  createHandwritingTipTapContent,
  getHandwritingBounds,
  type ExistingHandwritingLinePlacement,
  type HandwritingToolPreferences,
} from '@/services/beautification/handwritingBeautification';
import { generateId } from '@/lib/utils/id';
import { resolvePageDimensions } from '@/lib/pageProperties';
import { getHandwritingRecognitionProvider } from '@/services/recognition';
import type { HandwritingRecognitionProvider } from '@/services/recognition/types';
import {
  createHandwritingConversionCommand,
} from '@/services/recognition/conversion';
import {
  createBulkHandwritingLinePlacements,
  type HandwritingLineBatch,
  type ReviewedHandwritingLine,
} from '@/services/recognition/bulkConversion';
import { buildEditedTextPlacements } from '@/services/handwriting/multiLineOrdering';
import {
  RealTimeHandwritingSession,
  type HandwritingRecognitionCommit,
} from '@/services/recognition/RealTimeHandwritingSession';
import type { PagePropertyChangeSource } from '../notebookPageRenderState';
import { gate0Profiler } from '../../../dev/gate0Profiler.ts';
import { SceneMutationCoordinator } from './sceneMutationCoordinator';
import { getNextLayerZIndex } from './zOrder';

export interface NotebookEngineOptions {
  recognitionProvider?: HandwritingRecognitionProvider;
}

function existingHandwritingLines(texts: readonly TextObject[], layerId: string | undefined): ExistingHandwritingLinePlacement[] {
  return texts.flatMap(text => {
    const metadata = text.metadata;
    const sourceBounds = metadata?.sourceBounds as Partial<ExistingHandwritingLinePlacement['sourceBounds']> | undefined;
    const sourceBaseline = metadata?.sourceBaseline;
    const lineHeight = metadata?.handwritingLineHeight;
    if (
      metadata?.generatedFrom !== 'handwriting-recognition'
      || text.layerId !== layerId
      || !sourceBounds
      || !Number.isFinite(sourceBounds.x)
      || !Number.isFinite(sourceBounds.y)
      || !Number.isFinite(sourceBounds.width)
      || !Number.isFinite(sourceBounds.height)
      || !Number.isFinite(sourceBaseline)
      || !Number.isFinite(lineHeight)
    ) return [];
    return [{
      x: text.x,
      y: text.y,
      width: text.width,
      lineHeight: lineHeight as number,
      sourceBounds: sourceBounds as ExistingHandwritingLinePlacement['sourceBounds'],
      sourceBaseline: sourceBaseline as number,
    }];
  });
}

export class NotebookEngine {
  readonly viewport: ViewportManager;
  readonly tools: ToolManager;
  readonly history: HistoryManager;
  readonly drawing: DrawingEngine;
  readonly eraser: EraserEngine;
  readonly shapes: ShapeManager;
  readonly texts: TextManager;
  readonly images: ImageManager;
  readonly selection: SelectionEngine;
  readonly input: InputManager;
  readonly layers: LayerManager;
  readonly audio: AudioNoteManager;
  readonly ruler: RulerManager;
  readonly laser: LaserManager;
  readonly handwriting: RealTimeHandwritingSession;

  private properties: PageProperties;
  private sceneOwnerPageId: string | null = null;
  private drawingRevision = 0;
  private propertiesListeners: Set<(props: Readonly<PageProperties>, source: PagePropertyChangeSource) => void> = new Set();
  private unsubscribeHandwritingLifecycle: (() => void) | null = null;
  private unsubscribeHandwritingTool: (() => void) | null = null;
  private unsubscribeDrawingRevision: (() => void) | null = null;
  private unsubscribeHistoryRevision: (() => void) | null = null;
  private sceneMutations = new SceneMutationCoordinator();
  private sceneMutationListeners = new Set<(reason?: 'document-text') => void>();
  private pendingMaxZByLayer = new Map<string, number>();

  /** Reserve a strictly increasing intra-layer zIndex, safe across async image decodes. */
  allocateNextZIndex(layerId?: string): number {
    const targetLayerId = layerId ?? this.layers.getActiveLayerId();
    const allObjects: NotebookObject[] = [
      ...this.drawing.getStrokes(),
      ...this.shapes.getShapes(),
      ...this.texts.getTexts(),
      ...this.images.getImages(),
    ];
    const floor = this.pendingMaxZByLayer.get(targetLayerId) ?? 0;
    const nextZ = getNextLayerZIndex(allObjects, targetLayerId, floor);
    this.pendingMaxZByLayer.set(targetLayerId, nextZ);
    return nextZ;
  }

  constructor(options: NotebookEngineOptions = {}) {
    this.viewport = new ViewportManager();
    this.tools = new ToolManager();
    this.history = new HistoryManager();
    this.layers = new LayerManager();
    this.audio = new AudioNoteManager();
    this.shapes = new ShapeManager(this.viewport, this.layers);
    this.texts = new TextManager(this.layers);
    this.images = new ImageManager(this.viewport, this.layers);
    this.drawing = new DrawingEngine(this.viewport, this.shapes, this.images, this.layers);
    this.drawing.setTextManager(this.texts);
    const allocateZ = (layerId?: string) => this.allocateNextZIndex(layerId);
    this.drawing.setZIndexAllocator(allocateZ);
    this.shapes.setZIndexAllocator(allocateZ);
    this.texts.setZIndexAllocator(allocateZ);
    this.images.setZIndexAllocator(allocateZ);
    this.ruler = this.drawing.getRulerManager();
    this.laser = this.drawing.getLaserManager();
    this.eraser = new EraserEngine(this.drawing, this.history);
    this.eraser.setShapeManager(this.shapes);
    this.selection = new SelectionEngine(this.drawing, this.shapes, this.history, this.viewport, this.texts, this.images, this.layers);
    this.drawing.setSelectionEngine(this.selection);
    this.input = new InputManager(this.tools, this.viewport, this.drawing, this.eraser, this.shapes, this.selection, this.history, this.texts, this.ruler, this.laser);
    this.input.setLayoutModeGetter(() => this.properties.layoutMode ?? 'freeform');
    this.handwriting = new RealTimeHandwritingSession(
      options.recognitionProvider ?? getHandwritingRecognitionProvider(),
      conversion => this.commitRecognizedHandwriting(conversion),
      strokes => {
        const current = new Map(this.drawing.getStrokes().map(stroke => [stroke.id, stroke]));
        return strokes.every(source => {
          const candidate = current.get(source.id);
          return candidate !== undefined && JSON.stringify(candidate) === JSON.stringify(source);
        });
      },
    );
    this.unsubscribeHandwritingLifecycle = this.input.onInkStrokeLifecycle(event => {
      if (event.type === 'start') this.handwriting.beginStroke();
      else if (event.type === 'cancel') this.handwriting.cancelStroke();
      else this.handwriting.completeStroke(event.stroke, event.physicalPoints);
    });
    this.unsubscribeHandwritingTool = this.tools.subscribe(state => {
      this.handwriting.setActive(state.handwritingToTextEnabled);
    });
    this.unsubscribeDrawingRevision = this.input.onDrawingChange(reason => {
      this.publishSceneMutation('drawing', reason);
    });
    this.unsubscribeHistoryRevision = this.history.subscribe((_canUndo, _canRedo, source) => {
      if (source === 'user') {
        this.publishSceneMutation('history');
      }
    });
    this.properties = createEmptyDrawingData().properties;

    // Wire up redraw callback. Coalesce decoded-image repaints into a
    // microtask so a batch of page images cannot synchronously replay the
    // whole scene inside each onload task.
    this.images.setRedrawCallback(() => this.drawing.scheduleRedraw());
    this.layers.subscribe(() => {
      this.selection.clearSelection();
      this.drawing.redraw();
    });
  }

  // ---- Canvas Lifecycle ----

  /** Bind the engine to a canvas element. Call once after the canvas mounts. */
  mount(
    canvas: HTMLCanvasElement,
    cssWidth: number,
    cssHeight: number,
    surfaceSource?: DrawingEngine,
    surfaceKey?: unknown,
    onSurfaceReady?: () => void,
  ): 'adopted' | 'deferred' | 'painting' {
    // React Strict Mode replays effect cleanup/setup against the same engine.
    // Restore the owned listeners that destroy() released.
    this.handwriting.revive();
    if (!this.unsubscribeHandwritingLifecycle) {
      this.unsubscribeHandwritingLifecycle = this.input.onInkStrokeLifecycle(event => {
        if (event.type === 'start') this.handwriting.beginStroke();
        else if (event.type === 'cancel') this.handwriting.cancelStroke();
        else this.handwriting.completeStroke(event.stroke, event.physicalPoints);
      });
    }
    if (!this.unsubscribeHandwritingTool) {
      this.unsubscribeHandwritingTool = this.tools.subscribe(state => {
        this.handwriting.setActive(state.handwritingToTextEnabled);
      });
      this.handwriting.setActive(this.tools.getState().handwritingToTextEnabled);
    }
    if (!this.unsubscribeDrawingRevision) {
      this.unsubscribeDrawingRevision = this.input.onDrawingChange(reason => {
        this.publishSceneMutation('drawing', reason);
      });
    }
    if (!this.unsubscribeHistoryRevision) {
      this.unsubscribeHistoryRevision = this.history.subscribe((_canUndo, _canRedo, source) => {
        if (source === 'user') this.publishSceneMutation('history');
      });
    }
    this.drawing.setCanvas(canvas, cssWidth, cssHeight);
    // A freshly created page-owned preview has no pixels yet; keep the source
    // prepared by the renderer (a retained preview from the resident window)
    // so a return handoff can adopt it. Only replace that source when this
    // engine actually represents the incoming payload, or when the renderer
    // did not prepare one.
    if (surfaceSource && (!this.drawing.hasPendingSurfaceAdoption() || surfaceSource.isSurfaceCurrent(surfaceKey))) {
      this.drawing.prepareSurfaceAdoption(surfaceSource, surfaceKey);
    }
    this.input.attach(canvas);
    const paintFallback = () => this.drawing.paintProgressive(onSurfaceReady);
    if (this.drawing.adoptPendingSurface(adopted => {
      if (adopted) onSurfaceReady?.();
      else paintFallback();
    })) {
      onSurfaceReady?.();
      return 'adopted';
    }
    if (this.drawing.isSurfaceAdoptionDeferred()) return 'deferred';
    paintFallback();
    return 'painting';
  }

  /** Unbind input and detach canvas from a canvas remount. */
  unmount(): void {
    this.handwriting.invalidateScope();
    this.laser.clear();
    this.input.detach();
    this.drawing.detachCanvas(true);
    this.viewport.setRenderWindowOrigin(0);
  }

  /** Handle canvas resize. */
  resize(cssWidth: number, cssHeight: number): void {
    this.drawing.resize(cssWidth, cssHeight);
  }

  // ---- Data Serialization ----

  /** Lightweight read-only summary for AI context snapshots without cloning strokes or objects. */
  getDrawingSummary(): {
    strokeCount: number;
    shapeCount: number;
    imageCount: number;
    textCount: number;
    texts: ReadonlyArray<TextObject>;
    templateFields: Record<string, string> | undefined;
    audioNotes: ReadonlyArray<{ title?: string; fileName: string }>;
  } {
    const texts = this.texts.getTexts();
    return {
      strokeCount: this.drawing.getStrokes().length,
      shapeCount: this.shapes.getShapes().length,
      imageCount: this.images.getImages().length,
      textCount: texts.length,
      texts,
      templateFields: this.properties.templateFields,
      audioNotes: this.audio.getAll(),
    };
  }

  /** Get all drawing data for persistence. */
  getDrawingData(): DrawingData {
    const startedAt = gate0Profiler.isEnabled() ? performance.now() : 0;
    const captured: DrawingData = structuredClone({
      version: 3,
      objects: [
        ...this.shapes.getShapes(),
        ...this.texts.getTexts(),
        ...this.images.getImages(),
      ],
      layers: this.layers.getLayers().map(layer => ({ ...layer })),
      activeLayerId: this.layers.getActiveLayerId(),
      audioNotes: this.audio.getAll().map(note => ({ ...note })),
      properties: { ...this.properties },
    });
    captured.objects = [...this.drawing.getStrokes().map(cloneStrokeSnapshot), ...captured.objects!];
    if (startedAt) {
      const duration = performance.now() - startedAt;
      gate0Profiler.event('get-drawing-data', duration, {
        objects: captured.objects?.length ?? 0,
      });
    }
    return captured;
  }

  getDrawingOwnership(): Readonly<{ pageId: string | null; revision: number }> {
    return { pageId: this.sceneOwnerPageId, revision: this.drawingRevision };
  }

  /** One notification per logical committed scene mutation. */
  onSceneMutation(listener: (reason?: 'document-text') => void): () => void {
    this.sceneMutationListeners.add(listener);
    return () => this.sceneMutationListeners.delete(listener);
  }

  onDrawingGestureLifecycle(listener: (active: boolean) => void): () => void {
    return this.input.onDrawingGestureLifecycle(listener);
  }

  private publishSceneMutation(channel: 'drawing' | 'history', reason?: 'document-text'): void {
    // Commands can intentionally notify both managers in one stack. The first channel is
    // the committed boundary; its paired compatibility notification is not a new mutation.
    // Snapshot listeners still run synchronously here, before any mutable state can drift.
    if (!this.sceneMutations.accept(channel)) return;
    this.drawingRevision += 1;
    this.sceneMutationListeners.forEach(listener => listener(reason));
  }

  /** Load drawing data (e.g., from disk). Replaces current state. */
  setDrawingData(data: DrawingData | null, pageId: string | null = null, pathSource?: DrawingEngine): void {
    this.input.setEraserPageOwner(pageId);
    // A new scene must never inherit preview pixels prepared for the old one.
    this.drawing.prepareSurfaceAdoption(null);
    // Numeric stroke samples already have a detached, lossless snapshot path.
    // Generic structuredClone of the entire populated scene stalls navigation.
    const cloneNonStrokeObject = (object: any) => {
      if (!object || typeof object !== 'object') return object;
      if (object.type === 'shape') return { ...object };
      if (object.type === 'image') {
        return object.crop ? { ...object, crop: { ...object.crop } } : { ...object };
      }
      if (object.type === 'text') {
        return {
          ...object,
          content: object.content && typeof object.content === 'object' ? structuredClone(object.content) : object.content,
        };
      }
      return structuredClone(object);
    };
    const ownedData = data ? (() => {
      const { objects, strokes, layers, properties, shapes, audioNotes, ...rest } = data;
      return {
        ...rest,
        ...(layers ? { layers: layers.map(layer => ({ ...layer })) } : {}),
        ...(properties ? {
          properties: {
            ...properties,
            ...(properties.templateFields ? { templateFields: { ...properties.templateFields } } : {}),
          },
        } : {}),
        ...(shapes ? { shapes: shapes.map(shape => ({ ...shape })) } : {}),
        ...(audioNotes ? { audioNotes: audioNotes.map(note => ({ ...note })) } : {}),
        ...(objects ? { objects: objects.map(object => object.type === 'stroke' ? adoptPageStrokeSnapshot(object) : cloneNonStrokeObject(object)) } : {}),
        ...(strokes ? { strokes: strokes.map(adoptPageStrokeSnapshot) } : {}),
      };
    })() : null;
    this.sceneOwnerPageId = pageId;
    this.drawingRevision += 1;
    this.pendingMaxZByLayer.clear();
    this.selection.resetPageScope();
    this.handwriting.setPageId(pageId);
    if (!ownedData) {
      this.layers.setData(undefined, undefined);
      this.audio.setAll(undefined);
      this.drawing.setStrokes([]);
      this.shapes.setShapes([]);
      this.texts.setTexts([]);
      this.images.clearImages();
      this.properties = createEmptyDrawingData().properties;
    } else {
      this.layers.setData(ownedData.layers, ownedData.activeLayerId);
      this.audio.setAll(ownedData.audioNotes);
      const validLayerIds = new Set(this.layers.getLayers().map(layer => layer.id));
      const fallbackLayerId = validLayerIds.has(DEFAULT_PAGE_LAYER_ID)
        ? DEFAULT_PAGE_LAYER_ID
        : this.layers.getLayers()[0].id;
      const normalizeLayer = <T extends NotebookObject>(object: T): T => ({
        ...object,
        layerId: object.layerId && validLayerIds.has(object.layerId) ? object.layerId : fallbackLayerId,
      });
      if (ownedData.version === 1) {
        const legacyObjects = [
          ...(ownedData.strokes || []).map(normalizeLayer),
          ...(ownedData.shapes || []).map(normalizeLayer),
        ];
        this.drawing.setStrokes(legacyObjects.filter(o => o.type === 'stroke') as Stroke[], pathSource, false);
        this.shapes.setShapes(legacyObjects.filter(o => o.type === 'shape') as Shape[]);
        this.texts.setTexts([]);
        this.images.clearImages();
      } else {
        const objects = (ownedData.objects || []).map(normalizeLayer);
        this.drawing.setStrokes(objects.filter(o => o.type === 'stroke') as Stroke[], pathSource, false);
        this.shapes.setShapes(objects.filter(o => o.type === 'shape') as Shape[]);
        this.texts.setTexts(objects.filter(o => o.type === 'text') as any[]);
        this.images.setImages(objects.filter(o => o.type === 'image') as any[]);
      }
      this.properties = { ...createEmptyDrawingData().properties, ...(ownedData.properties || {}) };
    }
    const dimensions = resolvePageDimensions(this.properties);
    this.ruler.setMaxLength(Math.max(dimensions.width, dimensions.height));
    this.history.clear();
    this.drawing.redraw();
    this.notifyPropertiesChange('load');
  }

  /** Remove a layer while preserving its objects on the nearest editable layer. */
  removeLayer(layerId: string): boolean {
    const result = this.layers.remove(layerId);
    if (!result) return false;
    const move = <T extends { layerId?: string }>(items: T[]) => {
      items.forEach(item => { if (item.layerId === layerId) item.layerId = result.fallbackId; });
    };
    move(this.drawing.getStrokes());
    move(this.shapes.getShapes());
    move(this.texts.getTexts());
    move(this.images.getImages());
    this.drawing.syncStrokesIndex();
    this.drawing.redraw();
    return true;
  }

  // ---- Selection arrangement ----

  bringSelectionToFront(): boolean {
    return this.selection.bringToFront();
  }

  sendSelectionToBack(): boolean {
    return this.selection.sendToBack();
  }

  bringSelectionForward(): boolean {
    return this.selection.bringForward();
  }

  sendSelectionBackward(): boolean {
    return this.selection.sendBackward();
  }

  /** Commit all user-reviewed lines as one atomic selected-ink conversion. */
  convertSelectedHandwritingLinesToText(
    lines: readonly ReviewedHandwritingLine[],
    preferences: HandwritingToolPreferences,
    providerId: string,
  ): boolean {
    if (lines.length === 0 || lines.some(line => !line.text.trim())) return false;
    const sourceStrokes = lines.flatMap(line => line.strokes).filter((stroke, index, values) => (
      values.findIndex(candidate => candidate.id === stroke.id) === index
    ));
    const placements = createBulkHandwritingLinePlacements(
      lines,
      preferences,
      line => existingHandwritingLines(this.texts.getTexts(), line.layerId),
    );
    if (placements.length !== lines.length) return false;

    const conversionId = generateId('handwriting-bulk');
    const createdAt = Date.now();
    const textObjects: TextObject[] = placements.map(({ line, placement }, lineIndex) => ({
      id: generateId('txt'),
      type: 'text',
      x: placement.x,
      y: placement.y,
      width: placement.width,
      height: placement.height,
      content: createHandwritingTipTapContent(line.text.trim(), {
        fontFamily: preferences.fontFamily,
        fontSize: placement.fontSize,
        color: preferences.color,
      }),
      createdAt: createdAt + lineIndex,
      layerId: line.layerId ?? this.layers.getActiveLayerId(),
      metadata: {
        generatedFrom: 'handwriting-recognition',
        recognitionProvider: providerId,
        recognitionLanguage: line.language ?? (preferences.language || undefined),
        recognitionBatchId: `${conversionId}-line-${lineIndex + 1}`,
        handwritingLineId: `${conversionId}-line-${lineIndex + 1}`,
        bulkConversionId: conversionId,
        bulkLineIndex: lineIndex,
        bulkLineCount: lines.length,
        blankLinesBefore: line.blankLinesBefore,
        sourceStrokeIds: line.strokes.map(stroke => stroke.id),
        sourceBounds: line.bounds,
        sourceBaseline: placement.baseline,
        sourceLineHeight: line.bounds.height,
        sourceLeftX: line.bounds.x,
        sourceRightX: line.bounds.x + line.bounds.width,
        handwritingLineHeight: placement.lineHeight,
        handwritingFontSize: placement.fontSize,
        autoConverted: false,
      },
    }));
    return this.selection.replaceSelectedStrokesWithTexts(sourceStrokes, textObjects);
  }

  /** Commit reviewed/edited multi-line handwriting text as one atomic Undo/Redo step. */
  convertSelectedHandwritingToEditedText(
    editedText: string,
    originalLines: readonly ReviewedHandwritingLine[],
    preferences: HandwritingToolPreferences,
    providerId: string,
  ): boolean {
    if (!editedText.trim() || originalLines.length === 0) return false;
    const seen = new Set<string>();
    const sourceStrokes: Stroke[] = [];
    for (const line of originalLines) {
      for (const stroke of line.strokes) {
        if (!seen.has(stroke.id)) {
          seen.add(stroke.id);
          sourceStrokes.push(stroke);
        }
      }
    }
    if (sourceStrokes.length === 0) return false;
    const placements = buildEditedTextPlacements(
      editedText,
      [...originalLines] as HandwritingLineBatch[],
      preferences,
      this.texts.getTexts(),
    );
    if (placements.length === 0) return false;
    for (const item of placements) {
      item.metadata = {
        ...item.metadata,
        recognitionProvider: providerId,
      };
      item.layerId ??= this.layers.getActiveLayerId();
    }
    return this.selection.replaceSelectedStrokesWithTexts(sourceStrokes, placements);
  }

  /** Commit recognized/edited LaTeX equation as a freeform TipTap math TextObject (1 Undo step). */
  convertSelectedHandwritingToMath(
    latex: string,
    strokes: readonly Stroke[],
    preferences: HandwritingToolPreferences,
  ): boolean {
    const cleanLatex = latex.trim();
    if (!cleanLatex || strokes.length === 0) return false;
    const bounds = getHandwritingBounds(strokes);
    if (!bounds) return false;
    const longestLine = cleanLatex
      .replace(/\\begin\{[^}]+\}|\\end\{[^}]+\}/g, '')
      .split('\\\\')
      .reduce((max, part) => Math.max(max, part.replace(/\\[a-zA-Z]+/g, 'xx').replace(/[{}&^_\s]/g, '').length), 0);
    const estimatedWidth = Math.max(108, Math.ceil(longestLine * 13 + 56));
    const width = Math.max(96, Math.min(Math.ceil(bounds.width + 24), estimatedWidth));
    const x = Math.max(0, Math.round(bounds.x + Math.max(0, (bounds.width - width) / 2)));
    const height = Math.max(44, Math.ceil(bounds.height + 16));
    const mathObject: TextObject = {
      id: generateId('math'),
      type: 'text',
      x,
      y: bounds.y,
      width,
      height,
      content: {
        type: 'doc',
        content: [{ type: 'blockMath', attrs: { latex: cleanLatex } }],
      },
      createdAt: Date.now(),
      layerId: strokes[0]?.layerId ?? this.layers.getActiveLayerId(),
      metadata: {
        generatedFrom: 'handwriting-math',
        latex: cleanLatex,
        recognitionLanguage: preferences.language || undefined,
        sourceStrokeIds: strokes.map(stroke => stroke.id),
        sourceBounds: structuredClone(bounds),
        richTextSchemaVersion: 3,
        autoConverted: false,
      },
    };
    return this.selection.replaceSelectedStrokesWithTexts(strokes, [mathObject]);
  }

  /** Update an existing freeform math TextObject with 1 atomic Undo/Redo step. */
  updateMathTextObject(textId: string, nextLatex: string): boolean {
    const cleanLatex = nextLatex.trim();
    if (!cleanLatex) return false;
    const target = this.texts.getTexts().find(item => item.id === textId);
    if (!target || !this.texts.isEditable(target)) return false;

    const beforeContent = structuredClone(target.content);
    const beforeMeta = target.metadata ? structuredClone(target.metadata) : undefined;
    const afterContent = {
      type: 'doc',
      content: [{ type: 'blockMath', attrs: { latex: cleanLatex } }],
    };
    const afterMeta = {
      ...(beforeMeta ?? {}),
      generatedFrom: 'handwriting-math',
      latex: cleanLatex,
      richTextSchemaVersion: 3,
    };

    const applyState = (content: any, metadata: Record<string, any> | undefined) => {
      const liveTarget = this.texts.getTexts().find(item => item.id === textId);
      if (!liveTarget) return;
      liveTarget.content = structuredClone(content);
      liveTarget.metadata = metadata ? structuredClone(metadata) : undefined;
      this.texts.updateTextContent(textId, liveTarget.content);
      const editor = this.texts.getEditor(textId);
      if (editor && !editor.isDestroyed) {
        editor.commands.setContent(liveTarget.content, { emitUpdate: false });
      }
      this.drawing.redraw();
    };

    this.history.push({
      description: 'Edit math equation',
      execute: () => applyState(afterContent, afterMeta),
      undo: () => applyState(beforeContent, beforeMeta),
    });
    return true;
  }

  private commitRecognizedHandwriting(conversion: HandwritingRecognitionCommit): boolean {
    // Automatic H2T is intentionally one idle batch -> one fresh text object.
    // Do not inspect or merge with previously generated text: the source stroke
    // geometry is the only placement input for this commit.
    const placement = createBeautifiedTextPlacement(conversion.result.text, conversion.strokes, conversion.preferences);
    if (!placement) return false;
    const sourceLayerId = conversion.strokes[0]?.layerId;
    const textObject: TextObject = {
      id: generateId('txt'),
      type: 'text',
      x: placement.x,
      y: placement.y,
      width: placement.width,
      height: placement.height,
      content: createHandwritingTipTapContent(conversion.result.text, {
        fontFamily: conversion.preferences.fontFamily,
        fontSize: placement.fontSize,
        color: conversion.preferences.color,
      }),
      createdAt: Date.now(),
      layerId: sourceLayerId ?? this.layers.getActiveLayerId(),
      metadata: {
        generatedFrom: 'handwriting-recognition',
        recognitionProvider: conversion.providerId,
        recognitionLanguage: conversion.result.language ?? (conversion.preferences.language || undefined),
        recognitionBatchId: conversion.batchId,
        handwritingLineId: conversion.batchId,
        sourcePageId: conversion.pageId ?? undefined,
        sourceStrokeIds: conversion.strokes.map(stroke => stroke.id),
        sourceBounds: conversion.sourceBounds,
        sourceBaseline: placement.baseline,
        sourceLineHeight: conversion.sourceBounds.height,
        sourceLeftX: conversion.sourceBounds.x,
        sourceRightX: conversion.sourceBounds.x + conversion.sourceBounds.width,
        handwritingLineHeight: placement.lineHeight,
        handwritingFontSize: placement.fontSize,
        autoConverted: true,
      },
    };
    this.history.pushReplacingCreations(createHandwritingConversionCommand({
      getStrokes: () => this.drawing.getStrokes(),
      setStrokes: strokes => this.drawing.setStrokes(strokes),
      addText: text => this.texts.addText(text),
      removeText: id => { this.texts.removeText(id); },
      // Real-time conversion must not steal a later selection while recognition
      // resolves asynchronously. Manual conversion retains its existing behavior.
      setSelection: () => {},
      redraw: () => this.drawing.redraw(),
    }, conversion.strokes, textObject, { updateSelection: false }), conversion.strokes.map(stroke => stroke.id));
    return true;
  }

  // ---- Page Properties ----

  getProperties(): Readonly<PageProperties> {
    return this.properties;
  }

  setProperties(updates: Partial<PageProperties>, source: PagePropertyChangeSource = 'user'): void {
    this.properties = { ...this.properties, ...updates };
    // A paper-color-only update changes the page shell, not the committed scene.
    // Keep the scene revision stable so a later page handoff does not recapture
    // thousands of unchanged ink points just to persist metadata.
    if (source !== 'appearance') this.drawingRevision += 1;
    const dimensions = resolvePageDimensions(this.properties);
    this.ruler.setMaxLength(Math.max(dimensions.width, dimensions.height));
    this.notifyPropertiesChange(source);
  }

  onPropertiesChange(listener: (props: Readonly<PageProperties>, source: PagePropertyChangeSource) => void): () => void {
    this.propertiesListeners.add(listener);
    return () => this.propertiesListeners.delete(listener);
  }

  private notifyPropertiesChange(source: PagePropertyChangeSource): void {
    this.propertiesListeners.forEach(listener => listener(this.properties, source));
  }

  // ---- Cleanup ----

  destroy(): void {
    this.laser.clear();
    this.input.flushPendingErasing('destroy');
    this.unsubscribeDrawingRevision?.();
    this.unsubscribeDrawingRevision = null;
    this.unsubscribeHistoryRevision?.();
    this.unsubscribeHistoryRevision = null;
    this.sceneMutations.clear();
    this.sceneMutationListeners.clear();
    this.unsubscribeHandwritingLifecycle?.();
    this.unsubscribeHandwritingLifecycle = null;
    this.unsubscribeHandwritingTool?.();
    this.unsubscribeHandwritingTool = null;
    this.handwriting.destroy();
    this.unmount();
    this.drawing.destroy();
    this.images.destroy();
    this.history.clear();
    this.tools.reset();
  }
}
