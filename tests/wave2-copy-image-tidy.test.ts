import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { DEFAULT_PAGE_PROPERTIES, DEFAULT_TOOL_STATE, type Stroke } from '../src/components/notebook/engine/drawingTypes.ts';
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
import { tidyHandwritingStrokes } from '../src/components/notebook/engine/handwritingTidy.ts';
import {
  clearLastCopiedPngSignature,
  computeSelectionSnapshotBounds,
  copyNotebookVisualAsPng,
  matchesLastCopiedPng,
  MAX_SNAPSHOT_CANVAS_PIXELS,
  resolveSnapshotScaleAndSize,
  SELECTION_SNAPSHOT_PADDING,
} from '../src/services/notebook/notebookPageSnapshot.ts';

function makeStroke(id: string, points: Array<{ x: number; y: number; pressure?: number; t?: number }>, tool: Stroke['tool'] = 'pen'): Stroke {
  return {
    id,
    type: 'stroke',
    tool,
    color: '#111827',
    thickness: 2,
    opacity: 1,
    points: points.map((p, idx) => ({
      x: p.x,
      y: p.y,
      pressure: p.pressure ?? 0.6,
      t: p.t ?? idx * 12,
    })),
    createdAt: 1000,
  };
}

function createHarness() {
  const viewport = new ViewportManager();
  const layers = new LayerManager();
  const history = new HistoryManager();
  const tools = new ToolManager();
  const shapes = new ShapeManager(viewport, layers);
  const texts = new TextManager(layers);
  const images = new ImageManager(viewport, layers);
  let strokes: Stroke[] = [];
  const drawing: any = {
    getStrokes: () => strokes,
    getStrokeById: (id: string) => strokes.find(s => s.id === id),
    setStrokes: (next: Stroke[]) => { strokes = [...next]; },
    addStroke: (stroke: Stroke) => { strokes.push(stroke); },
    removeStroke: (id: string) => {
      const idx = strokes.findIndex(s => s.id === id);
      if (idx >= 0) return strokes.splice(idx, 1)[0];
      return undefined;
    },
    removeStrokes: (ids: Set<string>) => {
      const removed = strokes.filter(s => ids.has(s.id));
      strokes = strokes.filter(s => !ids.has(s.id));
      return removed;
    },
    renderStroke: () => {},
    redraw: () => {},
    beginLiveStroke: () => {},
    renderLiveStroke: () => {},
    commitLiveStroke: () => {},
    endLiveStroke: () => {},
    invalidateStrokeGeometry: () => {},
    primeStrokeSnapshot: () => {},
    findStrokesNearPoint: () => [],
    canEditActiveLayer: () => true,
    syncStrokesIndex: () => {},
    getStrokeBounds: (stroke: Stroke) => {
      let left = Infinity;
      let top = Infinity;
      let right = -Infinity;
      let bottom = -Infinity;
      for (const p of stroke.points) {
        if (p.x < left) left = p.x;
        if (p.y < top) top = p.y;
        if (p.x > right) right = p.x;
        if (p.y > bottom) bottom = p.y;
      }
      return { left, top, right, bottom };
    },
  };
  const selection = new SelectionEngine(drawing, shapes, history, viewport, texts, images, layers);
  const eraser = new EraserEngine(drawing, history);
  const ruler = new RulerManager();
  const laser = new LaserManager();
  const input = new InputManager(tools, viewport, drawing, eraser, shapes, selection, history, texts, ruler, laser);

  const engine: any = { viewport, layers, history, tools, shapes, texts, images, drawing, selection, input, eraser, ruler, laser };
  return { engine, drawing, selection, history, tools, shapes, texts, images, input };
}

test('DEFAULT_TOOL_STATE.autoTidyHandwriting is strictly false by default and toggles cleanly', () => {
  assert.equal(DEFAULT_TOOL_STATE.autoTidyHandwriting, false);
  const tools = new ToolManager();
  assert.equal(tools.getState().autoTidyHandwriting, false);

  tools.setAutoTidyHandwriting(true);
  assert.equal(tools.getState().autoTidyHandwriting, true);

  tools.toggleAutoTidyHandwriting();
  assert.equal(tools.getState().autoTidyHandwriting, false);

  tools.setAutoTidyHandwriting(true);
  tools.reset();
  assert.equal(tools.getState().autoTidyHandwriting, false);
});

test('InputManager leaves raw stroke points untouched when autoTidyHandwriting is false and smooths when true', () => {
  const { drawing, tools, history, input } = createHarness();
  const jittery = [
    { x: 10, y: 100, pressure: 0.4, t: 0 },
    { x: 20, y: 97, pressure: 0.55, t: 10 },
    { x: 30, y: 103, pressure: 0.7, t: 20 },
    { x: 40, y: 98, pressure: 0.65, t: 30 },
    { x: 50, y: 100, pressure: 0.5, t: 40 },
  ];

  const runFinishDrawing = (autoTidy: boolean) => {
    tools.setDrawingTool('pen');
    tools.setAutoTidyHandwriting(autoTidy);
    (input as any).isDrawing = true;
    (input as any).strokeModeAtStart = 'draw';
    (input as any).strokeContextAtStart = {
      tool: 'pen',
      color: '#111827',
      thickness: 2,
      opacity: 1,
      recognitionEligible: false,
      pressureSensitivity: true,
      stabilization: 0,
      strokePattern: 'solid',
    };
    (input as any).currentPoints = jittery.map(p => ({ ...p }));
    (input as any).inkRawPoints = jittery.map(p => ({ ...p }));
    (input as any).inkRulerSnapped = false;
    (input as any).finishDrawing({ type: 'pointerup' } as any);
  };

  runFinishDrawing(false);
  assert.equal(drawing.getStrokes().length, 1);
  assert.deepEqual(drawing.getStrokes()[0].points, jittery, 'OFF mode must perform zero stroke mutation');

  runFinishDrawing(true);
  assert.equal(drawing.getStrokes().length, 2);
  const tidied = drawing.getStrokes()[1];
  assert.deepEqual(tidied.points[0], jittery[0]);
  assert.deepEqual(tidied.points[tidied.points.length - 1], jittery[jittery.length - 1]);
  assert.notEqual(tidied.points[1].y, jittery[1].y);
  assert.ok(Math.abs(tidied.points[1].y - 100) < Math.abs(jittery[1].y - 100), 'ON mode should smooth jitter toward centerline');
  assert.equal(history.canUndo(), true);
  history.undo();
  assert.equal(drawing.getStrokes().length, 1, 'single Ctrl+Z undoes auto-tidied stroke');
});

test('tidyHandwritingStrokes smooths jitter, preserves sharp corners/endpoints/pressure, and straightens tilted baseline', () => {
  const empty = tidyHandwritingStrokes([]);
  assert.equal(empty.changed, false);
  assert.deepEqual(empty.after, []);

  // Corner-preserving stroke (L-shape with 90° bend at index 2)
  const cornerStroke = makeStroke('corner', [
    { x: 10, y: 10, pressure: 0.3, t: 0 },
    { x: 10, y: 30, pressure: 0.5, t: 10 },
    { x: 10, y: 50, pressure: 0.9, t: 20 },
    { x: 30, y: 50, pressure: 0.6, t: 30 },
    { x: 50, y: 50, pressure: 0.4, t: 40 },
  ]);
  const cornerResult = tidyHandwritingStrokes([cornerStroke]);
  assert.deepEqual(cornerResult.after[0].points[0], cornerStroke.points[0]);
  assert.deepEqual(cornerResult.after[0].points[2], cornerStroke.points[2]);
  assert.deepEqual(cornerResult.after[0].points[4], cornerStroke.points[4]);

  // Tilted line of handwritten strokes (~10° downward slope, within [1.2°, 18°])
  const tiltSlope = Math.tan((10 * Math.PI) / 180);
  const tiltedStrokes: Stroke[] = [0, 1, 2, 3].map(idx => {
    const baseX = 40 + idx * 70;
    const baseY = 120 + (baseX - 40) * tiltSlope;
    return makeStroke(`w-${idx}`, [
      { x: baseX, y: baseY - 18, pressure: 0.45, t: 0 },
      { x: baseX + 12, y: baseY - 2, pressure: 0.72, t: 15 },
      { x: baseX + 26, y: baseY - 14, pressure: 0.68, t: 30 },
      { x: baseX + 38, y: baseY, pressure: 0.52, t: 45 },
    ]);
  });

  const beforeMaxYs = tiltedStrokes.map(s => Math.max(...s.points.map(p => p.y)));
  const beforeTiltSpan = Math.max(...beforeMaxYs) - Math.min(...beforeMaxYs);

  const tidyResult = tidyHandwritingStrokes(tiltedStrokes);
  assert.equal(tidyResult.changed, true);
  assert.equal(tidyResult.after.length, tiltedStrokes.length);

  // Keeps editable vector ink properties and pressures intact
  tidyResult.after.forEach((s, i) => {
    assert.equal(s.type, 'stroke');
    assert.equal(s.id, tiltedStrokes[i].id);
    assert.equal(s.tool, 'pen');
    assert.deepEqual(s.points.map(p => p.pressure), tiltedStrokes[i].points.map(p => p.pressure));
  });

  const afterMaxYs = tidyResult.after.map(s => Math.max(...s.points.map(p => p.y)));
  const afterTiltSpan = Math.max(...afterMaxYs) - Math.min(...afterMaxYs);
  assert.ok(afterTiltSpan < beforeTiltSpan * 0.45, `expected tilt span ${afterTiltSpan} < ${beforeTiltSpan * 0.45}`);

  // Extreme tilt (> 18°) is NOT flattened
  const steepSlope = Math.tan((28 * Math.PI) / 180);
  const steepStrokes: Stroke[] = [0, 1, 2].map(idx => {
    const baseX = 40 + idx * 60;
    const baseY = 80 + (baseX - 40) * steepSlope;
    return makeStroke(`steep-${idx}`, [
      { x: baseX, y: baseY - 10 },
      { x: baseX + 20, y: baseY },
    ]);
  });
  const steepResult = tidyHandwritingStrokes(steepStrokes);
  assert.equal(steepResult.changed, false);
});

test('SelectionEngine.tidySelectedHandwriting executes as a single atomic HistoryManager undo/redo step', () => {
  const { drawing, selection, history } = createHarness();
  const s1 = makeStroke('t1', [{ x: 20, y: 100 }, { x: 35, y: 90 }, { x: 50, y: 100 }]);
  const s2 = makeStroke('t2', [{ x: 90, y: 112 }, { x: 105, y: 102 }, { x: 120, y: 112 }]);
  const s3 = makeStroke('t3', [{ x: 160, y: 124 }, { x: 175, y: 114 }, { x: 190, y: 124 }]);
  drawing.setStrokes([s1, s2, s3]);
  const rawSnapshot = [s1, s2, s3].map(s => s.points.map(p => ({ ...p })));

  selection.select('t1', 'stroke', false);
  selection.select('t2', 'stroke', true);
  selection.select('t3', 'stroke', true);

  const changed = selection.tidySelectedHandwriting();
  assert.equal(changed, true);
  const tidiedSnapshot = drawing.getStrokes().map((s: Stroke) => s.points.map(p => ({ ...p })));
  assert.notDeepEqual(tidiedSnapshot, rawSnapshot);

  assert.equal(history.canUndo(), true);
  history.undo();
  assert.deepEqual(drawing.getStrokes().map((s: Stroke) => s.points), rawSnapshot, 'single Ctrl+Z restores exact raw strokes');

  history.redo();
  assert.deepEqual(drawing.getStrokes().map((s: Stroke) => s.points), tidiedSnapshot);
});

test('resolveSnapshotScaleAndSize enforces 2x DPI and clamps area <= 16,777,216 px', () => {
  const a4 = resolveSnapshotScaleAndSize(794, 1123, 2);
  assert.equal(a4.scale, 2);
  assert.equal(a4.width, 1588);
  assert.equal(a4.height, 2246);
  assert.ok(a4.width * a4.height <= MAX_SNAPSHOT_CANVAS_PIXELS);

  const huge = resolveSnapshotScaleAndSize(3000, 4000, 2);
  assert.ok(huge.scale < 2);
  assert.ok(huge.width * huge.height <= MAX_SNAPSHOT_CANVAS_PIXELS, `area ${huge.width * huge.height} exceeded cap`);
});

test('computeSelectionSnapshotBounds computes tight bounds + 16px padding', () => {
  const { drawing, selection } = createHarness();
  assert.equal(computeSelectionSnapshotBounds({ drawing, selection, shapes: { getShapes: () => [] }, images: { getImages: () => [] }, texts: { getTexts: () => [] } } as any), null);

  const stroke = makeStroke('sel-1', [{ x: 100, y: 150 }, { x: 220, y: 210 }]);
  drawing.setStrokes([stroke]);
  selection.select('sel-1', 'stroke', false);

  const bounds = computeSelectionSnapshotBounds({
    drawing,
    selection,
    shapes: { getShapes: () => [] },
    images: { getImages: () => [] },
    texts: { getTexts: () => [] },
  } as any, SELECTION_SNAPSHOT_PADDING, null, 0, 0);

  assert.ok(bounds);
  assert.ok(bounds.x <= 100 - SELECTION_SNAPSHOT_PADDING);
  assert.ok(bounds.y <= 150 - SELECTION_SNAPSHOT_PADDING);
  assert.ok(bounds.x + bounds.width >= 220 + SELECTION_SNAPSHOT_PADDING);
  assert.ok(bounds.y + bounds.height >= 210 + SELECTION_SNAPSHOT_PADDING);
});

test('copyNotebookVisualAsPng writes image/png via ClipboardItem synchronously without JSON leak, zeroes canvas, and retains internal Panvas paste', async () => {
  clearLastCopiedPngSignature();
  const { engine, drawing, selection } = createHarness();
  const s1 = makeStroke('p1', [{ x: 40, y: 60 }, { x: 140, y: 90 }]);
  const s2 = makeStroke('p2', [{ x: 200, y: 200 }, { x: 260, y: 240 }]);
  drawing.setStrokes([s1, s2]);

  const createdCanvases: any[] = [];
  const writtenItems: any[] = [];
  const writeTextCalls: string[] = [];
  const revokedUrls: string[] = [];
  let toBlobResolvedCount = 0;
  let clipboardWriteCalledBeforeToBlob = false;

  const origDocument = (globalThis as any).document;
  const origNavigator = (globalThis as any).navigator;
  const origClipboardItem = (globalThis as any).ClipboardItem;
  const origURL = globalThis.URL;

  class MockClipboardItem {
    items: Record<string, Blob | Promise<Blob>>;
    constructor(items: Record<string, Blob | Promise<Blob>>) {
      this.items = items;
    }
  }

  const fakePngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);
  const makeMockCanvas = () => {
    const canvas: any = {
      width: 0,
      height: 0,
      getContext: () => ({
        save: () => {},
        restore: () => {},
        setTransform: () => {},
        translate: () => {},
        fillRect: () => {},
        drawImage: () => {},
        fillStyle: '',
        imageSmoothingEnabled: true,
        imageSmoothingQuality: 'high',
      }),
      toBlob: (cb: (b: Blob | null) => void, type: string) => {
        queueMicrotask(() => {
          toBlobResolvedCount++;
          cb(new Blob([fakePngBytes], { type: type || 'image/png' }));
        });
      },
    };
    createdCanvases.push(canvas);
    return canvas;
  };

  try {
    (globalThis as any).ClipboardItem = MockClipboardItem;
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: {
        documentElement: { classList: { contains: () => false } },
        createElement: (tag: string) => (tag === 'canvas' ? makeMockCanvas() : {}),
      },
    });
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        clipboard: {
          write: async (items: any[]) => {
            if (toBlobResolvedCount === 0) clipboardWriteCalledBeforeToBlob = true;
            // Resolve any Promise<Blob> inside ClipboardItem just like Chromium/Safari do
            for (const item of items) {
              const entry = item.items['image/png'];
              if (entry && typeof (entry as any).then === 'function') {
                item.items['image/png'] = await entry;
              }
            }
            writtenItems.push(...items);
          },
          writeText: async (text: string) => {
            writeTextCalls.push(text);
          },
          readText: async () => '',
        },
      },
    });
    (globalThis as any).URL = {
      ...origURL,
      createObjectURL: () => 'blob:mock-url',
      revokeObjectURL: (u: string) => { revokedUrls.push(u); },
    };

    // Wire PNG handler on SelectionEngine just like NotebookRenderer does
    selection.setPngCopyHandler(mode => copyNotebookVisualAsPng({
      pageElement: null,
      engine,
      properties: { ...DEFAULT_PAGE_PROPERTIES },
      mode,
    }));

    // 1. Partial selection Ctrl+C -> calls clipboard.write SYNCHRONOUSLY before toBlob resolves, never writes JSON, zeroes canvas, preserves internal paste
    selection.select('p1', 'stroke', false);
    assert.equal(selection.areAllEditableElementsSelected(), false);
    await selection.copySelection();

    assert.equal(clipboardWriteCalledBeforeToBlob, true, 'navigator.clipboard.write must be invoked synchronously inside the user gesture before async toBlob resolves');
    assert.equal(writtenItems.length, 1);
    assert.ok(writtenItems[0].items['image/png'] instanceof Blob);
    assert.equal(writeTextCalls.length, 0, 'must NEVER leak raw panvas/elements JSON to OS clipboard');
    assert.equal(createdCanvases[0].width, 0);
    assert.equal(createdCanvases[0].height, 0);
    assert.equal(selection.hasInternalClipboard(), true);
    assert.equal(await matchesLastCopiedPng(writtenItems[0].items['image/png']), true);
    assert.equal(await matchesLastCopiedPng(new Blob([new Uint8Array([9, 9, 9])], { type: 'image/png' })), false);

    // Internal Ctrl+V / pasteSelection still pastes editable Panvas stroke!
    await selection.pasteSelection();
    assert.equal(drawing.getStrokes().length, 3);

    // 2. Ctrl+A -> Ctrl+C selects all and triggers 'page' snapshot mode
    selection.selectAll();
    assert.equal(selection.areAllEditableElementsSelected(), true);
    await selection.copySelection();
    assert.equal(writtenItems.length, 2);
    assert.equal(writeTextCalls.length, 0);
    assert.equal(createdCanvases[1].width, 0);
    assert.equal(createdCanvases[1].height, 0);

    // 3. Even if OS clipboard.write rejects, NEVER fall back to writeText with panvas/elements JSON
    (globalThis.navigator.clipboard as any).write = async () => { throw new Error('NotAllowedError'); };
    await selection.copySelection();
    assert.equal(writeTextCalls.length, 0, 'must NEVER write raw JSON to OS text/plain even when PNG write fails');
  } finally {
    clearLastCopiedPngSignature();
    Object.defineProperty(globalThis, 'document', { configurable: true, value: origDocument });
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: origNavigator });
    (globalThis as any).ClipboardItem = origClipboardItem;
    globalThis.URL = origURL;
  }
});

test('UI wiring preserves AI/TipTap copy guards and exposes Auto-Tidy + Copy Image actions', async () => {
  const [rendererSrc, toolbarSrc, menuSrc, pkgSrc] = await Promise.all([
    readFile('src/components/notebook/NotebookRenderer.tsx', 'utf8'),
    readFile('src/components/notebook/NotebookFloatingToolbar.tsx', 'utf8'),
    readFile('src/components/notebook/NotebookContextMenu.tsx', 'utf8'),
    readFile('package.json', 'utf8'),
  ]);

  // AI & TipTap text copy guards remain intact
  assert.match(rendererSrc, /if \(isEventOrSelectionInsideAi\(e\.target\)\) return;/);
  assert.match(rendererSrc, /if \(isTextEditing\) \{\s*document\.execCommand\('copy'\);/);
  assert.match(rendererSrc, /Copied page as PNG image/);
  assert.match(rendererSrc, /Copied selection as PNG image/);
  assert.match(rendererSrc, /matchesLastCopiedPng/);

  // Toolbar Auto-Tidy switch & Tidy button
  assert.match(toolbarSrc, /Auto-Tidy Handwriting/);
  assert.match(toolbarSrc, /Gently straightens baseline &amp; smooths jitter in-place/);
  assert.match(toolbarSrc, /tidySelectedHandwriting/);

  // Context menu actions
  assert.match(menuSrc, /Copy Page as Image/);
  assert.match(menuSrc, /Copy Selection as Image/);
  assert.match(menuSrc, /Tidy Handwriting/);

  // Package.json test registration
  const pkg = JSON.parse(pkgSrc);
  for (const testPath of [
    'tests/writing-tool-icons.test.ts',
    'tests/perf-ram-virtualization.test.ts',
    'tests/wave2-bookshelf-covers-templates.test.ts',
    'tests/wave2-pdf-thumbnails-reader.test.ts',
    'tests/wave2-copy-image-tidy.test.ts',
  ]) {
    assert.ok(pkg.scripts.test.includes(testPath), `package.json test script must include ${testPath}`);
  }
});
