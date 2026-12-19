import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { createServer, type ViteDevServer } from 'vite';
import { recognizeRoughShape } from '../src/components/notebook/engine/roughShapeGesture.ts';
import { InkSamples } from '../src/components/notebook/engine/inkSamples.ts';
import type { StrokePoint } from '../src/components/notebook/engine/drawingTypes.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

function makeStarStroke(count: number): StrokePoint[] {
  const pts: StrokePoint[] = [];
  const cx = 300;
  const cy = 300;
  const rOuter = 120;
  const rInner = 48;
  for (let i = 0; i < count; i += 1) {
    const u = i / Math.max(1, count - 1);
    const segFloat = u * 10;
    const seg = Math.min(9, Math.floor(segFloat));
    const localT = segFloat - seg;
    const a0 = -Math.PI / 2 + (seg * Math.PI) / 5;
    const a1 = -Math.PI / 2 + ((seg + 1) * Math.PI) / 5;
    const r0 = seg % 2 === 0 ? rOuter : rInner;
    const r1 = (seg + 1) % 2 === 0 ? rOuter : rInner;
    const x0 = cx + Math.cos(a0) * r0;
    const y0 = cy + Math.sin(a0) * r0;
    const x1 = cx + Math.cos(a1) * r1;
    const y1 = cy + Math.sin(a1) * r1;
    pts.push({
      x: x0 + (x1 - x0) * localT,
      y: y0 + (y1 - y0) * localT,
      pressure: 0.5,
      t: i * 2, // 500 Hz
    });
  }
  return pts;
}

function makeCircleStroke(count: number): StrokePoint[] {
  const pts: StrokePoint[] = [];
  for (let i = 0; i < count; i += 1) {
    const theta = (i / Math.max(1, count - 1)) * Math.PI * 2;
    pts.push({
      x: 300 + Math.cos(theta) * 90,
      y: 300 + Math.sin(theta) * 90,
      pressure: 0.5,
      t: i * 2,
    });
  }
  return pts;
}

test('recognizeRoughShape runs well under 25ms on 1,200-pt 500Hz strokes', () => {
  const starPts = makeStarStroke(1200);
  const circlePts = makeCircleStroke(1200);

  // Warm up JIT once.
  recognizeRoughShape(starPts, true, 1, { deliberateHold: true });
  recognizeRoughShape(circlePts, true, 1, { deliberateHold: true });

  const starStart = performance.now();
  const starResult = recognizeRoughShape(starPts, true, 1, { deliberateHold: true });
  const starMs = performance.now() - starStart;

  const circleStart = performance.now();
  const circleResult = recognizeRoughShape(circlePts, true, 1, { deliberateHold: true });
  const circleMs = performance.now() - circleStart;

  assert.equal(starResult.isShape, true);
  assert.equal(starResult.shapeType, 'star');
  assert.ok(starMs < 25, `star recognition took ${starMs.toFixed(2)}ms (expected < 25ms)`);

  assert.equal(circleResult.isShape, true);
  assert.equal(circleResult.shapeType, 'ellipse');
  assert.ok(circleMs < 25, `circle recognition took ${circleMs.toFixed(2)}ms (expected < 25ms)`);
  console.log(`[bench] recognizeRoughShape 1200-pt 500Hz: star=${starMs.toFixed(2)}ms, circle=${circleMs.toFixed(2)}ms`);
});

test('InkSamples monotonic fast path avoids rebuilds and still handles out-of-order samples', () => {
  const down = {
    pointerId: 1,
    pointerType: 'pen',
    clientX: 10,
    clientY: 10,
    pressure: 0.5,
    timeStamp: 100,
    type: 'pointerdown',
  };
  const stream = new InkSamples(down);
  const r0 = stream.consume(down);
  assert.equal(r0.added, 1);
  assert.equal(r0.rebuild, false);

  const r1 = stream.consume({
    pointerId: 1,
    pointerType: 'pen',
    clientX: 20,
    clientY: 15,
    pressure: 0.6,
    timeStamp: 106,
    type: 'pointermove',
    getCoalescedEvents: () => [
      { pointerId: 1, pointerType: 'pen', clientX: 13, clientY: 11, pressure: 0.52, timeStamp: 102, type: 'pointermove' },
      { pointerId: 1, pointerType: 'pen', clientX: 16, clientY: 13, pressure: 0.55, timeStamp: 104, type: 'pointermove' },
    ],
  });
  assert.equal(r1.added, 3);
  assert.equal(r1.rebuild, false);
  assert.deepEqual(stream.samples.map((s) => s.timeStamp), [100, 102, 104, 106]);

  // Late out-of-order sample should still trigger binary insertion and rebuild.
  const r2 = stream.consume({
    pointerId: 1,
    pointerType: 'pen',
    clientX: 18,
    clientY: 14,
    pressure: 0.58,
    timeStamp: 105,
    type: 'pointermove',
  });
  assert.equal(r2.added, 1);
  assert.equal(r2.rebuild, true);
  assert.deepEqual(stream.samples.map((s) => s.timeStamp), [100, 102, 104, 105, 106]);

  // Stationary pointerup at the exact same XY should be ignored.
  const r3 = stream.consume({
    pointerId: 1,
    pointerType: 'pen',
    clientX: 20,
    clientY: 15,
    pressure: 0,
    timeStamp: 108,
    type: 'pointerup',
  });
  assert.equal(r3.stationaryUp, 1);
  assert.equal(r3.added, 0);
});

test('InputManager omits sync hold-snap backstop/retry loop and explicit hand tool switches clear selection', () => {
  const inputSrc = readFileSync(
    path.join(repoRoot, 'src/components/notebook/engine/InputManager.ts'),
    'utf8',
  );
  const toolbarSrc = readFileSync(
    path.join(repoRoot, 'src/components/notebook/NotebookFloatingToolbar.tsx'),
    'utf8',
  );
  const rendererSrc = readFileSync(
    path.join(repoRoot, 'src/components/notebook/NotebookRenderer.tsx'),
    'utf8',
  );
  // Spacebar temporary hand pan must keep selection alive inside InputManager.
  assert.doesNotMatch(inputSrc, /\|\|\s*state\.mode === 'hand'/);
  // Explicit Hand tool button and exiting Edit mode must clear active selection.
  assert.match(toolbarSrc, /toolId === 'hand'[\s\S]{0,160}clearSelection/);
  assert.match(rendererSrc, /workspaceViewMode !== 'edit'[\s\S]{0,180}clearSelection/);
  assert.match(inputSrc, /private holdAttemptedForAnchor = false;/);
  assert.match(inputSrc, /private liveArcLength = 0;/);
  assert.doesNotMatch(inputSrc, /this\.scheduleHoldSnapTimer\(HOLD_SNAP_RETRY_MS\)/);
  assert.doesNotMatch(inputSrc, /now - anchor\.sincePerfMs >= HOLD_SNAP_DELAY_MS \+ 40/);
});

test('NotebookEngine.getDrawingSummary returns counts and text without deep-cloning strokes', async () => {
  const server: ViteDevServer = await createServer({
    root: repoRoot,
    logLevel: 'silent',
    server: { middlewareMode: true, watch: null, ws: false, hmr: false },
  });
  try {
    const { NotebookEngine } = (await server.ssrLoadModule(
      '/src/components/notebook/engine/NotebookEngine.ts',
    )) as typeof import('../src/components/notebook/engine/NotebookEngine.ts');

    const engine = new NotebookEngine();
    engine.drawing.addStroke({
      id: 's1',
      type: 'stroke',
      tool: 'pen',
      points: [
        { x: 0, y: 0, pressure: 0.5, t: 0 },
        { x: 50, y: 50, pressure: 0.5, t: 10 },
      ],
      color: '#000000',
      thickness: 2,
      opacity: 1,
      createdAt: 1,
    });
    engine.texts.addText({
      id: 't1',
      type: 'text',
      x: 10,
      y: 10,
      width: 120,
      height: 40,
      content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hello summary' }] }] },
      fontSize: 16,
      color: '#000000',
      createdAt: 2,
    });

    const origClone = globalThis.structuredClone;
    let cloneCalls = 0;
    globalThis.structuredClone = ((value: unknown, options?: StructuredSerializeOptions) => {
      cloneCalls += 1;
      return origClone(value, options);
    }) as typeof structuredClone;
    try {
      const summary = engine.getDrawingSummary();
      assert.equal(cloneCalls, 0, 'getDrawingSummary must not call structuredClone');
      assert.equal(summary.strokeCount, 1);
      assert.equal(summary.textCount, 1);
      assert.equal(summary.shapeCount, 0);
      assert.equal(summary.imageCount, 0);
      assert.equal(summary.texts.length, 1);
    } finally {
      globalThis.structuredClone = origClone;
    }
  } finally {
    await server.close();
  }
});

test('DrawingEngine checks shape intersection on solid-pen commit and tracks legacy dirty rects', () => {
  const drawingSrc = readFileSync(
    path.join(repoRoot, 'src/components/notebook/engine/DrawingEngine.ts'),
    'utf8',
  );
  assert.match(drawingSrc, /objectIntersectsBounds\(shape,\s*strokeBounds\)/);
  assert.match(drawingSrc, /private lastLegacyDirtyRect:/);
  assert.match(drawingSrc, /this\.overviewSyncTimer = setTimeout\(runSync,\s*250\)/);
  assert.match(drawingSrc, /imageSmoothingQuality = dirty \? 'medium' : 'high'/);

  const imageSrc = readFileSync(
    path.join(repoRoot, 'src/components/notebook/engine/ImageManager.ts'),
    'utf8',
  );
  assert.match(imageSrc, /isDrawingRecentlyActive\(400\)/);
});
