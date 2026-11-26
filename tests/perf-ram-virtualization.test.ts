import assert from 'node:assert/strict';
import test from 'node:test';
import {
  residentPageIds,
  resolveNotebookResidencyLimits,
  resolvePdfResidentRadius,
} from '../src/components/notebook/pageVisualWindow.ts';
import {
  safeReleasePointerCapture,
  safeSetPointerCapture,
} from '../src/components/notebook/engine/InputManager.ts';
import { WetInkSurface } from '../src/components/notebook/engine/WetInkSurface.ts';
import { DrawingEngine } from '../src/components/notebook/engine/DrawingEngine.ts';
import { ShapeManager } from '../src/components/notebook/engine/ShapeManager.ts';
import { ImageManager } from '../src/components/notebook/engine/ImageManager.ts';
import { LayerManager } from '../src/components/notebook/engine/LayerManager.ts';
import {
  MAX_MOBILE_ACTIVE_CANVAS_PIXELS,
  resolveMobileSafeDpr,
  ViewportManager,
} from '../src/components/notebook/engine/ViewportManager.ts';
import { ImageAssetCache } from '../src/components/notebook/engine/ImageAssetCache.ts';

function fakeContext(canvas: any) {
  return {
    canvas,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    imageSmoothingEnabled: true,
    imageSmoothingQuality: 'high',
    resetTransform() {},
    clearRect() {},
    save() {},
    restore() {},
    scale() {},
    transform() {},
    setTransform() {},
    translate() {},
    getTransform() {
      return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
    },
    beginPath() {},
    rect() {},
    clip() {},
    drawImage() {},
    fill() {},
    stroke() {},
    moveTo() {},
    lineTo() {},
    arc() {},
    closePath() {},
  };
}

function fakeCanvas(width = 320, height = 240, connected = true) {
  const style: Record<string, string> = {};
  const canvas: any = {
    width,
    height,
    clientWidth: width,
    clientHeight: height,
    style,
    dataset: {},
    isConnected: connected,
    parentElement: connected ? {} : null,
    setAttribute() {},
    remove() {
      canvas.isConnected = false;
      canvas.parentElement = null;
    },
    insertAdjacentElement() {},
    getContext() {
      return fakeContext(canvas);
    },
  };
  return canvas;
}

function withFakeCanvasDom(run: (created: any[]) => void) {
  const created: any[] = [];
  const prevDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const prevWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { devicePixelRatio: 2, matchMedia: () => ({ matches: false }) },
  });
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      createElement: () => {
        const c = fakeCanvas(100, 100, false);
        created.push(c);
        return c;
      },
    },
  });
  try {
    run(created);
  } finally {
    if (prevDoc) Object.defineProperty(globalThis, 'document', prevDoc);
    else delete (globalThis as any).document;
    if (prevWindow) Object.defineProperty(globalThis, 'window', prevWindow);
    else delete (globalThis as any).window;
  }
}

test('Contract B: resolveNotebookResidencyLimits & resolvePdfResidentRadius enforce mobile/tablet vs desktop budgets', () => {
  for (const opts of [
    { isCompactViewport: true, hasTouchInput: false },
    { isCompactViewport: false, hasTouchInput: true },
    { isCompactViewport: true, hasTouchInput: true },
  ]) {
    assert.equal(resolvePdfResidentRadius(opts), 1);
    const limits = resolveNotebookResidencyLimits(opts);
    assert.equal(limits.maxOffscreenEngines, 1);
    assert.equal(limits.maxOffscreenVramBytes, 12 * 1024 * 1024);
    assert.ok(limits.maxOffscreenVramBytes <= 12 * 1024 * 1024);
    assert.equal(limits.maxTotalEngines, 4);
    assert.equal(limits.maxSectionCacheEntries, 10);
  }

  const desktopOpts = { isCompactViewport: false, hasTouchInput: false };
  assert.equal(resolvePdfResidentRadius(desktopOpts), 2);
  assert.deepEqual(resolveNotebookResidencyLimits(desktopOpts), {
    maxOffscreenEngines: 4,
    maxOffscreenVramBytes: 32 * 1024 * 1024,
    maxTotalEngines: 8,
    maxSectionCacheEntries: 20,
  });
});

test('residentPageIds keeps strictly visible ± 1 rows on a 50-page notebook', () => {
  const positions = Array.from({ length: 50 }, (_, index) => ({
    id: `page-${index + 1}`,
    x: 0,
    y: index * 1150,
    width: 794,
    height: 1123,
  }));

  const topWindow = residentPageIds(positions, 0, 1000);
  assert.deepEqual([...topWindow], ['page-1', 'page-2']);

  const middleTop = 25 * 1150 + 10;
  const middleWindow = residentPageIds(positions, middleTop, 900);
  // Visible: page-26 -> resident: page-25, page-26, page-27 (strictly 3 pages)
  assert.deepEqual([...middleWindow], ['page-25', 'page-26', 'page-27']);

  const endTop = 49 * 1150;
  const endWindow = residentPageIds(positions, endTop, 900);
  assert.deepEqual([...endWindow], ['page-49', 'page-50']);

  // Two-page spread rows (25 rows of 2 pages = 50 pages)
  const spreadPositions = Array.from({ length: 50 }, (_, index) => ({
    id: `spread-${index + 1}`,
    x: (index % 2) * 820,
    y: Math.floor(index / 2) * 1150,
    width: 794,
    height: 1123,
  }));
  const spreadMid = residentPageIds(spreadPositions, 10 * 1150 + 20, 800);
  // Row 10 visible (pages 21, 22) -> rows 9, 10, 11 resident (pages 19..24 = 6 pages)
  assert.deepEqual([...spreadMid], [
    'spread-19', 'spread-20',
    'spread-21', 'spread-22',
    'spread-23', 'spread-24',
  ]);
});

test('WetInkSurface.dispose() and DrawingEngine.detachCanvas(true) zero both width and height on all owned canvases', () => {
  withFakeCanvasDom((created) => {
    const targetCanvas = fakeCanvas(640, 480, true);
    const targetCtx = targetCanvas.getContext();
    const surface = new WetInkSurface(targetCtx, { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 } as any);
    assert.equal(surface.canvas.width, 640);
    assert.equal(surface.canvas.height, 480);
    assert.equal(created.length, 2); // canvas + prefix
    assert.equal(created[1].width, 640);
    assert.equal(created[1].height, 480);

    surface.dispose();
    assert.equal(surface.canvas.width, 0);
    assert.equal(surface.canvas.height, 0);
    assert.equal(created[1].width, 0);
    assert.equal(created[1].height, 0);

    const viewport = new ViewportManager();
    const layers = new LayerManager();
    const shapes = new ShapeManager(viewport, layers);
    const images = new ImageManager(viewport, layers);
    const engine = new DrawingEngine(viewport, shapes, images, layers);
    const baseCanvas = fakeCanvas(800, 600, true);
    const layerCanvas = fakeCanvas(800, 600, true);
    const overviewCanvas = fakeCanvas(400, 300, true);

    engine.setCanvas(baseCanvas, 800, 600);
    engine.attachLayerCanvas(layers.getActiveLayerId(), layerCanvas, 800, 600, 1, 1);
    engine.setOverviewCanvas(overviewCanvas, 800, 600);

    assert.ok(baseCanvas.width > 0 && baseCanvas.height > 0);
    assert.ok(layerCanvas.width > 0 && layerCanvas.height > 0);
    assert.ok(overviewCanvas.width > 0 && overviewCanvas.height > 0);

    engine.detachCanvas(true);
    assert.equal(baseCanvas.width, 0);
    assert.equal(baseCanvas.height, 0);
    assert.equal(layerCanvas.width, 0);
    assert.equal(layerCanvas.height, 0);
    assert.equal(overviewCanvas.width, 0);
    assert.equal(overviewCanvas.height, 0);
  });
});

test('safeSetPointerCapture and safeReleasePointerCapture handle disconnected elements and missing pointer IDs without throwing', () => {
  let setCalls = 0;
  let releaseCalls = 0;

  // Null/undefined elements
  assert.equal(safeSetPointerCapture(null, 1), false);
  assert.equal(safeReleasePointerCapture(undefined, 1), false);

  // Disconnected elements must be skipped without invoking capture APIs
  const disconnected = {
    isConnected: false,
    setPointerCapture() {
      setCalls++;
      throw new DOMException('Not connected', 'InvalidStateError');
    },
    hasPointerCapture() {
      return true;
    },
    releasePointerCapture() {
      releaseCalls++;
      throw new DOMException('Not found', 'NotFoundError');
    },
  };
  assert.equal(safeSetPointerCapture(disconnected as any, 7), false);
  assert.equal(safeReleasePointerCapture(disconnected as any, 7), false);
  assert.equal(setCalls, 0);
  assert.equal(releaseCalls, 0);

  // Connected element with missing pointer ID must skip releasePointerCapture
  const missingPointer = {
    isConnected: true,
    hasPointerCapture: () => false,
    releasePointerCapture() {
      releaseCalls++;
      throw new DOMException('Missing pointer', 'NotFoundError');
    },
  };
  assert.equal(safeReleasePointerCapture(missingPointer as any, 99), false);
  assert.equal(releaseCalls, 0);

  // Connected element that throws DOMException on capture/release is caught cleanly
  const throwingConnected = {
    isConnected: true,
    setPointerCapture() {
      throw new DOMException('No active pointer', 'NotFoundError');
    },
    hasPointerCapture: () => true,
    releasePointerCapture() {
      throw new DOMException('Already lost', 'NotFoundError');
    },
  };
  assert.equal(safeSetPointerCapture(throwingConnected as any, 5), false);
  assert.equal(safeReleasePointerCapture(throwingConnected as any, 5), false);

  // Happy path on connected element
  const valid = {
    isConnected: true,
    setPointerCapture() {
      setCalls++;
    },
    hasPointerCapture: () => true,
    releasePointerCapture() {
      releaseCalls++;
    },
  };
  assert.equal(safeSetPointerCapture(valid as any, 3), true);
  assert.equal(safeReleasePointerCapture(valid as any, 3), true);
  assert.equal(setCalls, 1);
  assert.equal(releaseCalls, 1);
});

test('mobile DPR cap, mobile pixel budget, and ImageAssetCache bitmap disposal stay bounded', () => {
  assert.equal(MAX_MOBILE_ACTIVE_CANVAS_PIXELS, 8_000_000);
  assert.equal(resolveMobileSafeDpr(3, true), 2);
  assert.equal(resolveMobileSafeDpr(1.5, true), 1.5);
  assert.equal(resolveMobileSafeDpr(3, false), 3);

  const prevNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile' },
  });
  try {
    const mobileCache = new ImageAssetCache();
    assert.equal(mobileCache.getStats().budgetBytes, 48 * 1024 * 1024);

    let closed = 0;
    const fakeBitmap = {
      width: 512,
      height: 512,
      close() {
        closed++;
      },
    };
    const entry = (mobileCache as any).getOrCreateEntry('img-1');
    (mobileCache as any).setMip(entry, 512, fakeBitmap, true);
    mobileCache.dispose();
    assert.equal(closed, 1);
    assert.equal(mobileCache.getStats().totalBytes, 0);
  } finally {
    if (prevNav) Object.defineProperty(globalThis, 'navigator', prevNav);
    else delete (globalThis as any).navigator;
  }
});
