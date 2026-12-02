import assert from 'node:assert/strict';
import test from 'node:test';
import { InkSamples } from '../src/components/notebook/engine/inkSamples.ts';
import { InkInputFilter } from '../src/components/notebook/engine/inkInput.ts';
import { InkCenterline } from '../src/components/notebook/engine/inkCenterline.ts';
import { PenGeometry } from '../src/components/notebook/engine/penGeometry.ts';
import { WetInkSurface } from '../src/components/notebook/engine/WetInkSurface.ts';
import { InputManager } from '../src/components/notebook/engine/InputManager.ts';
import { ViewportManager } from '../src/components/notebook/engine/ViewportManager.ts';
import { ToolManager } from '../src/components/notebook/engine/ToolManager.ts';
import { RulerManager } from '../src/components/notebook/engine/RulerManager.ts';
import { cloneStrokeSnapshot } from '../src/components/notebook/engine/cloneStrokeSnapshot.ts';
import {
  resolveToolCursorDescriptor,
  StylusCursorOverlayController,
} from '../src/components/notebook/documentToolCursor.ts';
import type { InkFamily, Stroke, StrokePoint } from '../src/components/notebook/engine/drawingTypes.ts';

function createTrackedCanvas(initialWidth = 800, initialHeight = 600) {
  let _w = initialWidth;
  let _h = initialHeight;
  let resizeCount = 0;
  const ops: Array<{ op: string; args: unknown[] }> = [];
  const canvas: any = {
    get width() { return _w; },
    set width(v: number) { _w = v; resizeCount++; },
    get height() { return _h; },
    set height(v: number) { _h = v; resizeCount++; },
    style: { zIndex: '10', opacity: '1', left: '0px', top: '0px', width: `${initialWidth}px`, height: `${initialHeight}px` },
    dataset: {},
    isConnected: true,
    attributes: {} as Record<string, string>,
    setAttribute(k: string, v: string) { this.attributes[k] = v; },
    insertAdjacentElement() {},
    remove() { this.isConnected = false; },
    getContext() { return ctx; },
  };
  const ctx: any = {
    canvas,
    fillStyle: '#000',
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    save() { ops.push({ op: 'save', args: [] }); },
    restore() { ops.push({ op: 'restore', args: [] }); },
    resetTransform() { ops.push({ op: 'resetTransform', args: [] }); },
    setTransform(...args: unknown[]) { ops.push({ op: 'setTransform', args }); },
    transform() {},
    translate() {},
    scale() {},
    rotate() {},
    beginPath() { ops.push({ op: 'beginPath', args: [] }); },
    rect(...args: unknown[]) { ops.push({ op: 'rect', args }); },
    clip() { ops.push({ op: 'clip', args: [] }); },
    clearRect(...args: unknown[]) { ops.push({ op: 'clearRect', args }); },
    drawImage(...args: unknown[]) { ops.push({ op: 'drawImage', args }); },
    moveTo(...args: unknown[]) { ops.push({ op: 'moveTo', args }); },
    lineTo(...args: unknown[]) { ops.push({ op: 'lineTo', args }); },
    arc(...args: unknown[]) { ops.push({ op: 'arc', args }); },
    closePath() {},
    fill() { ops.push({ op: 'fill', args: [] }); },
  };
  return {
    canvas,
    ctx,
    ops,
    getResizeCount: () => resizeCount,
    resetResizeCount: () => { resizeCount = 0; },
  };
}

test('120–240 Hz coalesced circles & multi-loop cursive preserve 100% of samples, smooth curvature, zero aliasing, and zero mid-stroke canvas reallocations', () => {
  const prevDoc = (globalThis as any).document;
  const created: Array<ReturnType<typeof createTrackedCanvas>> = [];
  (globalThis as any).document = {
    createElement(tag: string) {
      assert.equal(tag, 'canvas');
      const c = createTrackedCanvas(800, 600);
      created.push(c);
      return c.canvas;
    },
  };
  try {
    const target = createTrackedCanvas(800, 600);
    const matrix = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 } as DOMMatrix;
    const surface = new WetInkSurface(target.ctx, matrix);
    const [liveBuf, prefixBuf] = created;
    // Reset counts after initial construction: ZERO mid-stroke or inter-stroke reallocations allowed.
    liveBuf.resetResizeCount();
    prefixBuf.resetResizeCount();

    const families: Array<InkFamily | undefined> = ['fountain', 'ballpoint', undefined, 'brush', 'felt'];
    const committedSnapshots: Stroke[] = [];

    for (let sIdx = 0; sIdx < families.length; sIdx += 1) {
      const hz = sIdx % 2 === 0 ? 240 : 120;
      const dt = 1000 / hz;
      const totalSamples = hz === 240 ? 96 : 60;
      const cx = 240;
      const cy = 220;
      const radius = 65;

      const ptAt = (i: number, tBase: number) => {
        const theta = (i / totalSamples) * Math.PI * 2;
        return {
          pointerId: 7,
          pointerType: 'pen',
          clientX: cx + Math.cos(theta) * radius,
          clientY: cy + Math.sin(theta) * radius,
          pressure: 0.4 + 0.35 * Math.sin(theta * 2),
          timeStamp: tBase + i * dt,
        };
      };

      const tBase = 1000 + sIdx * 2000;
      const down = { ...ptAt(0, tBase), type: 'pointerdown' };
      const stream = new InkSamples(down);
      const downRes = stream.consume(down);
      assert.equal(downRes.added, 1);
      assert.equal(downRes.raw.length, 1, 'default consume() must retain raw sample trace contract');

      const filter = new InkInputFilter();
      const centerline = new InkCenterline();
      const livePoints: StrokePoint[] = [];
      const pushPoint = (s: { clientX: number; clientY: number; pressure: number; timeStamp: number }) => {
        const filtered = filter.push({ x: s.clientX, y: s.clientY, pressure: s.pressure, t: s.timeStamp - tBase }, 35, 1);
        centerline.append(filtered, livePoints, 1);
      };
      pushPoint(stream.samples[0]);

      const stroke: Stroke = {
        id: `circle-${sIdx}`,
        type: 'stroke',
        tool: 'pen',
        inkFamily: families[sIdx],
        color: '#881337',
        thickness: 2.2,
        opacity: 1,
        pattern: 'solid',
        centerline: 'polyline',
        createdAt: tBase,
        points: livePoints,
      };

      // Deliver samples in coalesced batches of 4 (simulating 240Hz stylus over 60Hz frames)
      for (let i = 1; i <= totalSamples; i += 4) {
        const batchEnd = Math.min(totalSamples, i + 3);
        const coalesced = [];
        for (let k = i; k < batchEnd; k += 1) coalesced.push(ptAt(k, tBase));
        const mainSample = ptAt(batchEnd, tBase);
        const prevLen = stream.samples.length;
        const res = stream.consume({
          ...mainSample,
          type: 'pointermove',
          getCoalescedEvents: () => coalesced,
        });
        assert.equal(res.added, batchEnd - i + 1, 'zero coalesced sample loss');
        assert.equal(res.raw.length, batchEnd - i + 1);
        for (let k = prevLen; k < stream.samples.length; k += 1) {
          pushPoint(stream.samples[k]);
        }
        // Include ephemeral predicted tail on even batches to exercise prediction + prefix path
        const predicted: StrokePoint[] | undefined = (i % 8 === 1 && livePoints.length >= 2)
          ? [{ x: mainSample.clientX + 2, y: mainSample.clientY + 1, pressure: mainSample.pressure, t: mainSample.timeStamp - tBase + 4 }]
          : undefined;
        surface.render(stroke, Infinity, predicted);
      }

      // Verify strict chronological order and 100% unique sample count
      assert.equal(stream.samples.length, totalSamples + 1);
      for (let i = 1; i < stream.samples.length; i += 1) {
        assert.ok(stream.samples[i].timeStamp >= stream.samples[i - 1].timeStamp, 'samples must stay strictly chronological');
      }

      // Verify smooth circle geometry (no polygonal flat kinks / radial error < 2.2 px)
      let maxRadialErr = 0;
      for (const p of livePoints) {
        maxRadialErr = Math.max(maxRadialErr, Math.abs(Math.hypot(p.x - cx, p.y - cy) - radius));
      }
      assert.ok(maxRadialErr < 2.2, `family=${families[sIdx]} circle must stay smooth with no kinks, got maxRadialErr=${maxRadialErr}`);

      // Verify WetInkSurface commit parity with fresh PenGeometry trace
      surface.commit(stroke);
      const refGeom = new PenGeometry();
      refGeom.update(stroke.points, true);
      const refBounds = refGeom.bounds(stroke, 0, stroke.points.length);
      assert.ok(refBounds && (refBounds.right - refBounds.left) > radius * 1.9);

      // Verify snapshot cloning detaches stroke.points from later mutations
      const snapshot = cloneStrokeSnapshot(stroke);
      const beforeX = snapshot.points[10].x;
      livePoints[10].x += 999;
      assert.equal(snapshot.points[10].x, beforeX, 'committed snapshot points must never alias live mutable array');
      committedSnapshots.push(snapshot);

      surface.pause();
      surface.resume(matrix);
    }

    assert.equal(liveBuf.getResizeCount(), 0, 'WetInkSurface live canvas must have 0 mid-stroke/inter-stroke reallocations');
    assert.equal(prefixBuf.getResizeCount(), 0, 'WetInkSurface prefix canvas must have 0 mid-stroke/inter-stroke reallocations across fountain/predicted bursts');
    assert.equal(committedSnapshots.length, families.length);

    surface.dispose();
  } finally {
    (globalThis as any).document = prevDoc;
  }
});

test('StylusCursorOverlayController performs 0 layout reads and 0 .closest() walks during 200 pen-down moves and skips duplicate hover writes', () => {
  let rectCalls = 0;
  let closestCalls = 0;
  const transforms: string[] = [];
  let visible = false;

  const container: any = {
    getBoundingClientRect() {
      rectCalls += 1;
      return { left: 0, top: 0, right: 1200, bottom: 800 };
    },
  };
  const canvasTarget: any = {
    closest() {
      closestCalls += 1;
      return null;
    },
  };

  const toolState: any = {
    mode: 'draw',
    drawingTool: 'pen',
    color: '#9d174d',
    handwritingToTextEnabled: false,
    handwritingInkColor: '#111',
  };
  const desc = resolveToolCursorDescriptor(toolState);
  assert.ok(desc);

  const controller = new StylusCursorOverlayController({
    getDescriptor: () => desc,
    getContainer: () => container,
    onVisibilityChange: v => { visible = v; },
    onPositionChange: t => { transforms.push(t); },
  });

  controller.handlePointerDown({ pointerType: 'pen', clientX: 100, clientY: 100, target: canvasTarget });
  assert.equal(visible, true);

  // Reset counters after pointerdown, then send 200 rapid pen-down moves
  rectCalls = 0;
  closestCalls = 0;
  transforms.length = 0;

  for (let i = 1; i <= 200; i += 1) {
    controller.handlePointerMove({ pointerType: 'pen', clientX: 100 + i, clientY: 100 + (i % 15), target: canvasTarget });
  }
  assert.equal(rectCalls, 0, 'pen-down moves must trigger 0 getBoundingClientRect() layout reads');
  assert.equal(closestCalls, 0, 'pen-down moves must trigger 0 .closest() DOM ancestor walks');
  assert.equal(transforms.length, 200, 'each distinct coordinate must update cursor transform 1:1');

  // Duplicate pen-down coordinates must not issue redundant DOM transform writes
  controller.handlePointerMove({ pointerType: 'pen', clientX: 300, clientY: 105, target: canvasTarget });
  assert.equal(transforms.length, 200, 'identical coordinate must skip redundant style.transform write');

  // Hover path: caching target avoids repeated .closest() walks on identical target
  controller.handlePointerUp({ pointerType: 'pen', clientX: 300, clientY: 105, target: canvasTarget });
  closestCalls = 0;
  transforms.length = 0;
  for (let i = 0; i < 50; i += 1) {
    controller.handlePointerMove({ pointerType: 'pen', clientX: 310 + i, clientY: 120, target: canvasTarget });
  }
  assert.equal(closestCalls, 1, 'hover over same canvas element must resolve .closest() only once');
  assert.equal(transforms.length, 50);

  // Duplicate hover event must skip transform write
  controller.handlePointerMove({ pointerType: 'pen', clientX: 359, clientY: 120, target: canvasTarget });
  assert.equal(transforms.length, 50);

  controller.destroy();
});

test('InputManager keeps per-dispatch checkpoints so out-of-order coalesced samples stay intact', () => {
  const toolManager = new ToolManager();
  toolManager.setMode('draw');
  toolManager.setDrawingTool('pen');
  const viewport = new ViewportManager();
  const committed: Stroke[] = [];
  const drawingEngine: any = {
    beginLiveStroke() {},
    endLiveStroke() {},
    renderLiveStroke() {},
    commitLiveStroke() {},
    addStroke(stroke: Stroke) { committed.push(structuredClone(stroke)); },
    getStrokes() { return committed; },
    redraw() {},
    canEditActiveLayer() { return true; },
    ensureSurfaceReadyForInteraction() {},
    warmSelectionBacking() {},
    releaseSelectionSurfaces() {},
    startLasso() {},
    endLasso() {},
    renderLasso() {},
    renderLiveShapePreview() {},
    clearLiveShapePreview() {},
  };
  const eraserEngine: any = { setRulerManager() {}, setHistoryChangeCallback() {}, startErasing() {}, eraseSweep() { return false; }, present() {}, finishErasing() { return false; } };
  const input = new InputManager(
    toolManager,
    viewport,
    drawingEngine,
    eraserEngine,
    { getShapes: () => [], addShape() {}, removeShape() {} } as any,
    { clearSelection() {}, getSelectedElements: () => [], withDeferredSelectionNotifications: (fn: () => boolean) => fn() } as any,
    { execute() {}, pushExecuted() {} } as any,
    { getTexts: () => [], clearActiveTextId() {} } as any,
    new RulerManager(),
    { addPoint() {}, clear() {} } as any,
  );
  const canvas: any = {
    width: 800, height: 600, clientWidth: 800, clientHeight: 600, isConnected: true, style: {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
    addEventListener() {}, removeEventListener() {}, setPointerCapture() {}, releasePointerCapture() {}, hasPointerCapture: () => false,
  };
  input.attach(canvas);
  (input as any).handlePointerDown({ pointerId: 1, pointerType: 'pen', button: 0, buttons: 1, clientX: 50, clientY: 50, pressure: 0.5, timeStamp: 10, preventDefault() {} });
  (input as any).handlePointerMove({ pointerId: 1, pointerType: 'pen', button: 0, buttons: 1, clientX: 80, clientY: 60, pressure: 0.6, timeStamp: 20 });
  // Out-of-order earlier sample (t=15) arrives late — must be spliced chronologically without losing t=20
  (input as any).handlePointerMove({ pointerId: 1, pointerType: 'pen', button: 0, buttons: 1, clientX: 65, clientY: 54, pressure: 0.55, timeStamp: 15 });
  (input as any).handlePointerUp({ pointerId: 1, pointerType: 'pen', button: 0, buttons: 0, clientX: 95, clientY: 70, pressure: 0, timeStamp: 30 });
  assert.equal(committed.length, 1);
  assert.ok(committed[0].points.length >= 4);
  for (let i = 1; i < committed[0].points.length; i += 1) {
    assert.ok(committed[0].points[i].t >= committed[0].points[i - 1].t, 'committed stroke timestamps must be monotonic');
  }
  input.detach();
});

test('120-stroke continuous writing invariant: stalled circles keep smooth curves (0 flat-chord bends), DrawingEngine coalesces 240Hz wet-ink to 1 paint/rAF, and cursor caches rect across strokes', async () => {
  const { DrawingEngine } = await import('../src/components/notebook/engine/DrawingEngine.ts');
  const { ShapeManager } = await import('../src/components/notebook/engine/ShapeManager.ts');
  const { ImageManager } = await import('../src/components/notebook/engine/ImageManager.ts');
  const { LayerManager } = await import('../src/components/notebook/engine/LayerManager.ts');
  const { LaserManager } = await import('../src/components/notebook/engine/LaserManager.ts');

  // 1. Verify InkCenterline keeps smooth curved arcs across transient 30-50ms frame stalls & sub-pixel jitter
  const cx = 200, cy = 200, r = 42;
  for (let strokeIdx = 0; strokeIdx < 120; strokeIdx += 1) {
    if (strokeIdx % 4 !== 3) continue; // 30 circles across 120 strokes
    const centerline = new InkCenterline();
    const out: StrokePoint[] = [];
    // Simulate 240Hz samples (every 4.5 deg) with TWO injected 35ms stalls (32 deg gap = ~23px jump = 7x prev length!)
    // plus sub-pixel 0.2px digitizer jitter right before a curve.
    const angles: number[] = [];
    for (let deg = 0; deg <= 360; deg += 4.5) {
      if ((deg > 72 && deg < 104) || (deg > 225 && deg < 257)) continue; // 32 deg stall gaps!
      angles.push(deg);
    }
    for (let i = 0; i < angles.length; i += 1) {
      const rad = (angles[i] * Math.PI) / 180;
      const p: StrokePoint = {
        x: cx + Math.cos(rad) * r,
        y: cy + Math.sin(rad) * r,
        pressure: 0.55,
        t: i * 4,
      };
      centerline.append(p, out, 1);
      if (i === 5) {
        // Inject tiny 0.15px sub-pixel jitter step — must not poison next curved tangent
        centerline.append({ x: p.x + 0.15, y: p.y, pressure: 0.55, t: p.t + 1 }, out, 1);
      }
    }
    // Across the 32-deg (~23px) stall gaps, InkCenterline MUST emit smooth curved subdivisions (max segment < 10px, radial err < 2.2px)
    let maxSeg = 0;
    let maxErr = 0;
    for (let i = 1; i < out.length; i += 1) {
      const seg = Math.hypot(out[i].x - out[i - 1].x, out[i].y - out[i - 1].y);
      if (seg > maxSeg) maxSeg = seg;
      const err = Math.abs(Math.hypot(out[i].x - cx, out[i].y - cy) - r);
      if (err > maxErr) maxErr = err;
    }
    assert.ok(maxSeg < 10, `stroke ${strokeIdx}: stalled circular arc collapsed into flat chord (maxSeg=${maxSeg.toFixed(2)}px)`);
    assert.ok(maxErr < 2.2, `stroke ${strokeIdx}: radial error too high (${maxErr.toFixed(2)}px)`);
  }

  // 2. Verify DrawingEngine.renderLiveStroke coalesces 240Hz bursts to strictly 1 GPU WetInkSurface.render per rAF
  const prevDoc = (globalThis as any).document;
  const prevRaf = (globalThis as any).requestAnimationFrame;
  const prevCaf = (globalThis as any).cancelAnimationFrame;
  let rafId = 0;
  const rafQueue = new Map<number, (ts: number) => void>();
  (globalThis as any).requestAnimationFrame = (cb: (ts: number) => void) => {
    const id = ++rafId;
    rafQueue.set(id, cb);
    return id;
  };
  (globalThis as any).cancelAnimationFrame = (id: number) => {
    rafQueue.delete(id);
  };
  const createdCanvases: Array<ReturnType<typeof createTrackedCanvas>> = [];
  (globalThis as any).document = {
    createElement() {
      const c = createTrackedCanvas(800, 600);
      c.canvas.parentElement = {};
      c.ctx.getTransform = () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0, inverse: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }) });
      createdCanvases.push(c);
      return c.canvas;
    },
  };
  try {
    const viewport = new ViewportManager();
    const layers = new LayerManager();
    const shapes = new ShapeManager(viewport, layers);
    const images = new ImageManager(viewport, layers);
    const engine = new DrawingEngine(viewport, shapes, images, layers, new RulerManager(), new LaserManager());
    const main = createTrackedCanvas(800, 600);
    main.canvas.parentElement = {};
    main.ctx.getTransform = () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0, inverse: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }) });
    engine.setCanvas(main.canvas, 800, 600);
    engine.beginLiveStroke();

    const pts: StrokePoint[] = [{ x: 100, y: 100, pressure: 0.5, t: 0 }];
    // Pen-down paints immediately (1 fill)
    engine.renderLiveStroke(pts, 'pen', '#9d174d', 2.2, 1, 'solid', 'fountain');
    const liveBuf = createdCanvases[0];
    assert.ok(liveBuf, 'WetInkSurface created on pen-down');
    liveBuf.ops.length = 0;

    // Dispatch 8 rapid 240Hz pointerrawupdate bursts within a single display frame
    for (let i = 1; i <= 8; i += 1) {
      pts.push({ x: 100 + i * 4, y: 100 + Math.sin(i) * 3, pressure: 0.5, t: i * 4 });
      engine.renderLiveStroke(pts, 'pen', '#9d174d', 2.2, 1, 'solid', 'fountain');
    }
    assert.equal(liveBuf.ops.filter(o => o.op === 'fill').length, 0, '240Hz bursts must not synchronously flood GPU before vsync');
    assert.equal(rafQueue.size, 1, 'all 8 bursts must coalesce into exactly 1 rAF paint');

    // Run the single rAF -> exactly 1 WetInkSurface fill covering all 8 captured points
    const cb = [...rafQueue.values()][0];
    rafQueue.clear();
    cb(performance.now());
    assert.equal(liveBuf.ops.filter(o => o.op === 'fill').length, 1, 'single rAF must execute exactly 1 GPU fill');

    // Commit cancels any queued rAF and flushes synchronously
    pts.push({ x: 140, y: 102, pressure: 0.5, t: 40 });
    engine.renderLiveStroke(pts, 'pen', '#9d174d', 2.2, 1, 'solid', 'fountain');
    assert.equal(rafQueue.size, 1);
    const stroke: Stroke = {
      id: 'strk-raf-coalesce', type: 'stroke', tool: 'pen', inkFamily: 'fountain',
      color: '#9d174d', thickness: 2.2, opacity: 1, pattern: 'solid', centerline: 'polyline', createdAt: 1, points: pts,
    };
    engine.addStroke(stroke);
    engine.commitLiveStroke(stroke);
    assert.equal(rafQueue.size, 0, 'commitLiveStroke must cancel pending rAF');
    engine.endLiveStroke();
  } finally {
    (globalThis as any).document = prevDoc;
    (globalThis as any).requestAnimationFrame = prevRaf;
    (globalThis as any).cancelAnimationFrame = prevCaf;
  }

  // 3. Verify StylusCursorOverlayController does not force getBoundingClientRect across 120 rapid stroke down/up cycles
  let rectReads = 0;
  const container: any = {
    getBoundingClientRect() { rectReads += 1; return { left: 0, top: 0, right: 1200, bottom: 900 }; },
  };
  const canvasTarget: any = { closest: () => null };
  const desc = resolveToolCursorDescriptor({
    mode: 'draw', drawingTool: 'pen', color: '#9d174d', handwritingToTextEnabled: false, handwritingInkColor: '#111',
  } as any);
  const controller = new StylusCursorOverlayController({
    getDescriptor: () => desc,
    getContainer: () => container,
    onVisibilityChange() {},
    onPositionChange() {},
  });
  for (let s = 0; s < 120; s += 1) {
    controller.handlePointerDown({ pointerType: 'pen', clientX: 100 + s, clientY: 120, target: canvasTarget });
    controller.handlePointerMove({ pointerType: 'pen', clientX: 110 + s, clientY: 130, target: canvasTarget });
    controller.handlePointerUp({ pointerType: 'pen', clientX: 115 + s, clientY: 135, target: canvasTarget });
  }
  assert.equal(rectReads, 1, `120 rapid strokes must read container rect only once when cached (got ${rectReads})`);
  controller.destroy();
});
