import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
  DEFAULT_PAGE_PROPERTIES,
  DEFAULT_TOOL_STATE,
  type DrawingData,
  type Shape,
} from '../src/components/notebook/engine/drawingTypes.ts';
import { ToolManager } from '../src/components/notebook/engine/ToolManager.ts';
import { HistoryManager } from '../src/components/notebook/engine/HistoryManager.ts';
import { ViewportManager } from '../src/components/notebook/engine/ViewportManager.ts';
import { LayerManager } from '../src/components/notebook/engine/LayerManager.ts';
import { ShapeManager } from '../src/components/notebook/engine/ShapeManager.ts';
import { TextManager } from '../src/components/notebook/engine/TextManager.ts';
import { ImageManager } from '../src/components/notebook/engine/ImageManager.ts';
import { SelectionEngine } from '../src/components/notebook/engine/SelectionEngine.ts';
import { EraserEngine } from '../src/components/notebook/engine/EraserEngine.ts';
import { RulerManager } from '../src/components/notebook/engine/RulerManager.ts';
import { LaserManager } from '../src/components/notebook/engine/LaserManager.ts';
import { InputManager } from '../src/components/notebook/engine/InputManager.ts';
import {
  DEFAULT_RECALL_TAPE_COLOR,
  MIN_RECALL_TAPE_HEIGHT,
  RECALL_TAPE_SWATCHES,
  createRecallTapeShape,
  getRecallTapeSwatch,
  isRecallTapeRevealed,
  isRecallTapeShape,
  renderRecallTape,
  setAllRecallTapeRevealed,
  setRecallTapeRevealed,
  toggleRecallTapeShape,
} from '../src/components/notebook/engine/recallTape.ts';
import {
  MOBILE_DOCK_GROUP_ORDER,
  TOOLBAR_GROUP_ORDER,
  resolveMobileQuickTools,
  resolveToolbarLayout,
} from '../src/components/notebook/toolbarLayout.ts';
import { resolveDocumentToolCursor, resolveToolCursorDescriptor } from '../src/components/notebook/documentToolCursor.ts';
import { renderNotebookVisualPngBlob } from '../src/services/notebook/notebookPageSnapshot.ts';

function createMockCanvasContext() {
  const ops: Array<{ op: string; args: unknown[]; alpha: number; fillStyle: unknown; strokeStyle: unknown }> = [];
  const ctx: any = {
    globalAlpha: 1,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    save: () => ops.push({ op: 'save', args: [], alpha: ctx.globalAlpha, fillStyle: ctx.fillStyle, strokeStyle: ctx.strokeStyle }),
    restore: () => ops.push({ op: 'restore', args: [], alpha: ctx.globalAlpha, fillStyle: ctx.fillStyle, strokeStyle: ctx.strokeStyle }),
    translate: (x: number, y: number) => ops.push({ op: 'translate', args: [x, y], alpha: ctx.globalAlpha, fillStyle: ctx.fillStyle, strokeStyle: ctx.strokeStyle }),
    rotate: (rad: number) => ops.push({ op: 'rotate', args: [rad], alpha: ctx.globalAlpha, fillStyle: ctx.fillStyle, strokeStyle: ctx.strokeStyle }),
    setTransform: (...args: number[]) => ops.push({ op: 'setTransform', args, alpha: ctx.globalAlpha, fillStyle: ctx.fillStyle, strokeStyle: ctx.strokeStyle }),
    beginPath: () => ops.push({ op: 'beginPath', args: [], alpha: ctx.globalAlpha, fillStyle: ctx.fillStyle, strokeStyle: ctx.strokeStyle }),
    closePath: () => ops.push({ op: 'closePath', args: [], alpha: ctx.globalAlpha, fillStyle: ctx.fillStyle, strokeStyle: ctx.strokeStyle }),
    roundRect: (...args: number[]) => ops.push({ op: 'roundRect', args, alpha: ctx.globalAlpha, fillStyle: ctx.fillStyle, strokeStyle: ctx.strokeStyle }),
    rect: (...args: number[]) => ops.push({ op: 'rect', args, alpha: ctx.globalAlpha, fillStyle: ctx.fillStyle, strokeStyle: ctx.strokeStyle }),
    moveTo: (x: number, y: number) => ops.push({ op: 'moveTo', args: [x, y], alpha: ctx.globalAlpha, fillStyle: ctx.fillStyle, strokeStyle: ctx.strokeStyle }),
    lineTo: (x: number, y: number) => ops.push({ op: 'lineTo', args: [x, y], alpha: ctx.globalAlpha, fillStyle: ctx.fillStyle, strokeStyle: ctx.strokeStyle }),
    quadraticCurveTo: (...args: number[]) => ops.push({ op: 'quadraticCurveTo', args, alpha: ctx.globalAlpha, fillStyle: ctx.fillStyle, strokeStyle: ctx.strokeStyle }),
    clip: () => ops.push({ op: 'clip', args: [], alpha: ctx.globalAlpha, fillStyle: ctx.fillStyle, strokeStyle: ctx.strokeStyle }),
    setLineDash: (dash: number[]) => ops.push({ op: 'setLineDash', args: [dash], alpha: ctx.globalAlpha, fillStyle: ctx.fillStyle, strokeStyle: ctx.strokeStyle }),
    fill: () => ops.push({ op: 'fill', args: [], alpha: ctx.globalAlpha, fillStyle: ctx.fillStyle, strokeStyle: ctx.strokeStyle }),
    stroke: () => ops.push({ op: 'stroke', args: [], alpha: ctx.globalAlpha, fillStyle: ctx.fillStyle, strokeStyle: ctx.strokeStyle }),
    fillRect: (...args: number[]) => ops.push({ op: 'fillRect', args, alpha: ctx.globalAlpha, fillStyle: ctx.fillStyle, strokeStyle: ctx.strokeStyle }),
  };
  return { ctx, ops };
}

function createHarness() {
  const viewport = new ViewportManager();
  const layers = new LayerManager();
  const history = new HistoryManager();
  const tools = new ToolManager();
  const shapes = new ShapeManager(viewport, layers);
  const texts = new TextManager(layers);
  const images = new ImageManager(viewport, layers);
  let redrawCount = 0;
  const drawing: any = {
    getStrokes: () => [],
    setStrokes: () => {},
    addStroke: () => {},
    removeStroke: () => undefined,
    removeStrokes: () => [],
    renderStroke: () => {},
    redraw: () => { redrawCount += 1; },
    beginLiveStroke: () => {},
    renderLiveStroke: () => {},
    commitLiveStroke: () => {},
    endLiveStroke: () => {},
    findStrokesNearPoint: () => [],
    canEditActiveLayer: () => true,
    syncStrokesIndex: () => {},
    ensureSurfaceReadyForInteraction: () => {},
  };
  const selection = new SelectionEngine(drawing, shapes, history, viewport, texts, images, layers);
  const eraser = new EraserEngine(drawing, history);
  eraser.setShapeManager(shapes);
  const ruler = new RulerManager();
  const laser = new LaserManager();
  const input = new InputManager(tools, viewport, drawing, eraser, shapes, selection, history, texts, ruler, laser);

  let notifyCount = 0;
  input.onDrawingChange(() => { notifyCount += 1; });

  const mockCanvas: any = {
    isConnected: true,
    width: 800,
    height: 1100,
    clientWidth: 800,
    clientHeight: 1100,
    style: { cursor: '', touchAction: 'none', removeProperty: (prop: string) => { if (prop === 'cursor') mockCanvas.style.cursor = ''; } },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 1100, right: 800, bottom: 1100 }),
    setPointerCapture: () => {},
    releasePointerCapture: () => {},
    hasPointerCapture: () => false,
    closest: () => null,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  (input as any).canvas = mockCanvas;

  const engine: any = { viewport, layers, history, tools, shapes, texts, images, drawing, selection, input, eraser, ruler, laser };
  return {
    engine,
    tools,
    history,
    shapes,
    selection,
    eraser,
    input,
    getRedrawCount: () => redrawCount,
    getNotifyCount: () => notifyCount,
  };
}

function makePointerEvent(type: string, x: number, y: number, overrides: Partial<PointerEvent> = {}): PointerEvent {
  return {
    type,
    clientX: x,
    clientY: y,
    button: 0,
    buttons: type === 'pointerup' ? 0 : 1,
    pointerId: 1,
    pointerType: 'mouse',
    pressure: 0.5,
    shiftKey: false,
    preventDefault: () => {},
    ...overrides,
  } as unknown as PointerEvent;
}

test('createRecallTapeShape builds backward-compatible rectangle Shapes with 4 stationery swatches', () => {
  assert.equal(DEFAULT_RECALL_TAPE_COLOR, 'amber');
  assert.deepEqual(RECALL_TAPE_SWATCHES.map(s => s.id), ['amber', 'sage', 'cobalt', 'rose']);
  assert.equal(getRecallTapeSwatch('unknown-color').id, 'amber');

  const tape = createRecallTapeShape({
    id: 'tape-1',
    x: 200,
    y: 120,
    width: -120,
    height: -24,
    colorId: 'sage',
    createdAt: 42,
  });

  assert.equal(tape.type, 'shape');
  assert.equal(tape.shapeType, 'rectangle');
  assert.equal(tape.x, 80);
  assert.equal(tape.y, 96);
  assert.equal(tape.width, 120);
  assert.equal(tape.height, 24);
  assert.equal(tape.createdAt, 42);
  assert.equal(isRecallTapeShape(tape), true);
  assert.equal(isRecallTapeRevealed(tape), false);
  assert.deepEqual(tape.metadata, {
    recallTape: true,
    revealed: false,
    tapeColorId: 'sage',
  });

  const plainRect: Shape = {
    id: 'rect-1',
    type: 'shape',
    shapeType: 'rectangle',
    x: 10,
    y: 10,
    width: 50,
    height: 20,
    color: '#000',
    strokeWidth: 2,
    fill: null,
    rotation: 0,
    createdAt: 1,
  };
  assert.equal(isRecallTapeShape(plainRect), false);
});

test('toggleRecallTapeShape, setAllRecallTapeRevealed, and DrawingData JSON round-trip preserve tape state', () => {
  const t1 = createRecallTapeShape({ id: 't1', x: 20, y: 20, width: 100, height: 22, colorId: 'amber' });
  const t2 = createRecallTapeShape({ id: 't2', x: 20, y: 60, width: 140, height: 24, colorId: 'cobalt' });
  const plain: Shape = {
    id: 'plain',
    type: 'shape',
    shapeType: 'rectangle',
    x: 0,
    y: 0,
    width: 10,
    height: 10,
    color: '#000',
    strokeWidth: 1,
    fill: null,
    rotation: 0,
    createdAt: 1,
  };

  assert.equal(toggleRecallTapeShape(t1), true);
  assert.equal(isRecallTapeRevealed(t1), true);
  assert.equal(toggleRecallTapeShape(t1), false);
  assert.equal(isRecallTapeRevealed(t1), false);

  assert.equal(setAllRecallTapeRevealed([t1, t2, plain], true), 2);
  assert.equal(isRecallTapeRevealed(t1), true);
  assert.equal(isRecallTapeRevealed(t2), true);
  assert.equal(setAllRecallTapeRevealed([t1, t2, plain], true), 0);
  assert.equal(setAllRecallTapeRevealed([t1, t2, plain], false), 2);
  assert.equal(plain.metadata, undefined);

  setRecallTapeRevealed(t2, true);
  const drawingData: DrawingData = {
    version: 3,
    objects: [t1, t2, plain],
    properties: { ...DEFAULT_PAGE_PROPERTIES },
  };
  const roundTripped = JSON.parse(JSON.stringify(drawingData)) as DrawingData;
  const restored = (roundTripped.objects ?? []) as Shape[];
  assert.equal(isRecallTapeShape(restored[0]), true);
  assert.equal(isRecallTapeRevealed(restored[0]), false);
  assert.equal(isRecallTapeShape(restored[1]), true);
  assert.equal(isRecallTapeRevealed(restored[1]), true);
  assert.equal(restored[1].metadata?.tapeColorId, 'cobalt');
});

test('ToolManager supports tape mode and recallTapeColorId without altering default hand startup', () => {
  assert.equal(DEFAULT_TOOL_STATE.mode, 'hand');
  assert.equal(DEFAULT_TOOL_STATE.recallTapeColorId, 'amber');

  const tools = new ToolManager();
  assert.equal(tools.getState().mode, 'hand');
  tools.setMode('tape');
  tools.setRecallTapeColor('rose');
  assert.equal(tools.getState().mode, 'tape');
  assert.equal(tools.getState().recallTapeColorId, 'rose');

  assert.equal(resolveDocumentToolCursor(tools.getState()), 'crosshair');
  assert.equal(resolveToolCursorDescriptor(tools.getState()), undefined);

  tools.reset();
  assert.equal(tools.getState().mode, 'hand');
  assert.equal(tools.getState().recallTapeColorId, 'amber');
});

test('InputManager places recall tape strips with min 18px height, toggles on tap in tape/hand modes, and supports 1-step Undo/Redo', () => {
  const { tools, history, shapes, input, getNotifyCount } = createHarness();

  tools.setMode('tape');
  tools.setRecallTapeColor('cobalt');

  // Horizontal swipe over a line of text (dy = 4 < 18px) snaps to MIN_RECALL_TAPE_HEIGHT (18px)
  (input as any).handlePointerDown(makePointerEvent('pointerdown', 100, 200));
  (input as any).handlePointerMove(makePointerEvent('pointermove', 240, 204));
  (input as any).handlePointerUp(makePointerEvent('pointerup', 240, 204));

  assert.equal(shapes.getShapes().length, 1);
  const placed = shapes.getShapes()[0];
  assert.equal(isRecallTapeShape(placed), true);
  assert.equal(placed.metadata?.tapeColorId, 'cobalt');
  assert.equal(placed.width, 140);
  assert.equal(placed.height, MIN_RECALL_TAPE_HEIGHT);
  assert.equal(isRecallTapeRevealed(placed), false);
  assert.equal(getNotifyCount(), 1);
  assert.equal(history.canUndo(), true);

  // Undo & Redo placement in 1 step
  history.undo();
  assert.equal(shapes.getShapes().length, 0);
  history.redo();
  assert.equal(shapes.getShapes().length, 1);

  // Tap existing tape in 'tape' mode (< 6px drag) toggles masked <-> revealed with 1-step Undo/Redo
  const placedNow = shapes.getShapes()[0];
  const centerX = placedNow.x + placedNow.width / 2;
  const centerY = placedNow.y + placedNow.height / 2;
  (input as any).handlePointerDown(makePointerEvent('pointerdown', centerX, centerY));
  (input as any).handlePointerUp(makePointerEvent('pointerup', centerX + 2, centerY + 1));

  assert.equal(isRecallTapeRevealed(shapes.getShapes()[0]), true);
  history.undo();
  assert.equal(isRecallTapeRevealed(shapes.getShapes()[0]), false);
  history.redo();
  assert.equal(isRecallTapeRevealed(shapes.getShapes()[0]), true);

  // Tap in 'hand' mode (< 6px, < 350ms) toggles tape back to masked
  tools.setMode('hand');
  (input as any).handlePointerDown(makePointerEvent('pointerdown', centerX, centerY));
  (input as any).handlePointerUp(makePointerEvent('pointerup', centerX + 1, centerY));
  assert.equal(isRecallTapeRevealed(shapes.getShapes()[0]), false);

  // Dragging >= 6px in 'hand' mode pans without toggling tape
  (input as any).handlePointerDown(makePointerEvent('pointerdown', centerX, centerY));
  (input as any).handlePointerMove(makePointerEvent('pointermove', centerX + 24, centerY + 10));
  (input as any).handlePointerUp(makePointerEvent('pointerup', centerX + 24, centerY + 10));
  assert.equal(isRecallTapeRevealed(shapes.getShapes()[0]), false);
});

test('Recall tape integrates with EraserEngine and SelectionEngine', () => {
  const { shapes, eraser, selection, history } = createHarness();
  const tape = createRecallTapeShape({ id: 'erase-me', x: 50, y: 50, width: 120, height: 22, colorId: 'rose' });
  shapes.addShape(tape);

  // SelectionEngine selects and moves tape cleanly
  assert.equal(selection.selectAt(100, 60, false), true);
  assert.equal(selection.getSelectedElements()[0]?.id, 'erase-me');
  selection.clearSelection();

  // EraserEngine erases tape strip with 1-step Undo/Redo
  eraser.startErasing('pixel', false);
  const changed = eraser.eraseSweep({ x: 80, y: 60, pressure: 0.5, t: 0 }, { x: 110, y: 60, pressure: 0.5, t: 10 }, 'pixel', 8, false);
  assert.equal(changed, true);
  assert.equal(eraser.finishErasing(), true);
  assert.equal(shapes.getShapes().length, 0);

  history.undo();
  assert.equal(shapes.getShapes().length, 1);
  assert.equal(isRecallTapeShape(shapes.getShapes()[0]), true);
});

test('renderRecallTape renders masked weave/notch vs revealed dashed wash across Light and fullDarkView, and composes into PNG snapshots', async () => {
  const masked = createRecallTapeShape({ id: 'snap-masked', x: 40, y: 50, width: 120, height: 22, colorId: 'amber' });
  const revealed = createRecallTapeShape({ id: 'snap-revealed', x: 40, y: 100, width: 120, height: 22, colorId: 'amber' });
  setRecallTapeRevealed(revealed, true);

  const maskedMock = createMockCanvasContext();
  renderRecallTape(maskedMock.ctx, masked, false);
  assert.ok(maskedMock.ops.some(o => o.op === 'fill' && Math.abs(o.alpha - 0.98) < 1e-6));
  assert.ok(maskedMock.ops.some(o => o.op === 'clip'), 'masked tape should clip diagonal weave lines');
  assert.ok(maskedMock.ops.some(o => o.op === 'quadraticCurveTo'), 'masked tape >= 36x16 draws subtle eye-off notch');

  const revealedMock = createMockCanvasContext();
  renderRecallTape(revealedMock.ctx, revealed, false);
  assert.ok(revealedMock.ops.some(o => o.op === 'fill' && Math.abs(o.alpha - 0.14) < 1e-6));
  assert.ok(revealedMock.ops.some(o => o.op === 'setLineDash' && JSON.stringify(o.args[0]) === '[5,4]'));

  const darkMock = createMockCanvasContext();
  renderRecallTape(darkMock.ctx, masked, true);
  assert.ok(darkMock.ops.some(o => o.op === 'fill' && o.fillStyle === getRecallTapeSwatch('amber').darkFill));

  // Snapshot integration: ShapeManager.renderShape delegates recall tape to renderRecallTape inside renderNotebookVisualPngBlob
  const { engine, shapes } = createHarness();
  shapes.addShape(masked);
  shapes.addShape(revealed);

  const snapshotOps: any[] = [];
  const origDocument = (globalThis as any).document;
  try {
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: {
        documentElement: { classList: { contains: () => false } },
        createElement: (tag: string) => {
          if (tag !== 'canvas') return {};
          const mock = createMockCanvasContext();
          const originalFill = mock.ctx.fill;
          const originalSetLineDash = mock.ctx.setLineDash;
          mock.ctx.fill = () => {
            snapshotOps.push({ fill: mock.ctx.fillStyle, alpha: mock.ctx.globalAlpha });
            originalFill();
          };
          mock.ctx.setLineDash = (d: number[]) => {
            snapshotOps.push({ dash: d });
            originalSetLineDash(d);
          };
          return {
            width: 0,
            height: 0,
            getContext: () => mock.ctx,
            toBlob: (cb: (b: Blob | null) => void) => cb(new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' })),
          };
        },
      },
    });

    const blob = await renderNotebookVisualPngBlob({
      pageElement: null,
      engine,
      properties: { ...DEFAULT_PAGE_PROPERTIES },
      mode: 'page',
      maxScale: 1,
    });
    assert.ok(blob instanceof Blob);
    assert.ok(snapshotOps.some(entry => typeof entry === 'object' && entry.fill === '#E8C56E' && Math.abs(entry.alpha - 0.98) < 1e-6));
    assert.ok(snapshotOps.some(entry => typeof entry === 'object' && Array.isArray(entry.dash) && entry.dash[0] === 5));
  } finally {
    Object.defineProperty(globalThis, 'document', { configurable: true, value: origDocument });
  }
});

test('Wave 1.5 toolbar chronology stays locked and NotebookFloatingToolbar exposes contextual tape controls', async () => {
  // Desktop/Tablet visible primary/secondary groups remain strictly locked
  assert.deepEqual(resolveToolbarLayout(1280).visible, [
    'history',
    'core',
    'highlighter',
    'marker',
    'pencil',
    'handwriting',
  ]);
  assert.equal(TOOLBAR_GROUP_ORDER.indexOf('tape'), TOOLBAR_GROUP_ORDER.indexOf('handwriting') + 1);
  assert.equal(MOBILE_DOCK_GROUP_ORDER.indexOf('tape'), MOBILE_DOCK_GROUP_ORDER.indexOf('handwriting') + 1);
  assert.deepEqual(resolveMobileQuickTools(375), ['pen', 'eraser', 'hand', 'select', 'text', 'history']);

  const toolbarSrc = await readFile('src/components/notebook/NotebookFloatingToolbar.tsx', 'utf8');
  assert.match(toolbarSrc, /tooltip="Active Recall Tape"/);
  assert.match(toolbarSrc, /aria-label="Active Recall Tape options"/);
  assert.match(toolbarSrc, /Hide All Tape/);
  assert.match(toolbarSrc, /Reveal All Tape/);
});
