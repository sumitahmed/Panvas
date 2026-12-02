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
  isLowRamDevice,
  MAX_LOW_RAM_ACTIVE_CANVAS_PIXELS,
  MAX_MOBILE_ACTIVE_CANVAS_PIXELS,
  resolveDeviceCanvasPixelBudget,
  resolveMobileSafeDpr,
  ViewportManager,
} from '../src/components/notebook/engine/ViewportManager.ts';
import { ImageAssetCache } from '../src/components/notebook/engine/ImageAssetCache.ts';
import { ExactPayloadHashCache } from '../src/services/cloudsync/v2/exactPayloadHashCache.ts';
import { LocalSyncPayloadSource } from '../src/services/cloudsync/payloadSource.ts';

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

test('WetInkSurface keeps canvas+prefix warm across pause() with zero mid-stroke reallocs, dispose() zeroes both, and DrawingEngine.detachCanvas(true) zeroes all surfaces', () => {
  withFakeCanvasDom((created) => {
    const targetCanvas = fakeCanvas(640, 480, true);
    const targetCtx = targetCanvas.getContext();
    const surface = new WetInkSurface(targetCtx, { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 } as any);
    assert.equal(surface.canvas.width, 640);
    assert.equal(surface.canvas.height, 480);
    assert.equal(created.length, 2); // canvas + pre-allocated prefix
    assert.equal(created[1].width, 640);
    assert.equal(created[1].height, 480);

    // Fountain & translucent strokes render cleanly without reallocating prefix across pause()
    surface.render({
      id: 'fountain-1', type: 'stroke', tool: 'pen', inkFamily: 'fountain', color: '#111', opacity: 1, thickness: 2, createdAt: 0,
      points: [{ x: 10, y: 10, pressure: 0.5, t: 0 }, { x: 40, y: 20, pressure: 0.5, t: 8 }],
    } as any);
    surface.pause();
    assert.equal(created[1].width, 640, 'pause() keeps prefix warm during burst to prevent per-stroke GPU allocations');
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

test('mobile DPR cap, low-RAM adaptive budgets, ImageAssetCache <= 32 MiB, and Cloud Sync zero-byte Electron cache hits', async () => {
  assert.equal(MAX_MOBILE_ACTIVE_CANVAS_PIXELS, 8_000_000);
  assert.equal(MAX_LOW_RAM_ACTIVE_CANVAS_PIXELS, 6_000_000);
  assert.equal(resolveMobileSafeDpr(3, true), 2);
  assert.equal(resolveMobileSafeDpr(1.5, true), 1.5);
  assert.equal(resolveMobileSafeDpr(3, false), 3);

  const prevNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile', deviceMemory: 2, maxTouchPoints: 5 },
  });
  try {
    assert.equal(isLowRamDevice(), true);
    assert.equal(resolveDeviceCanvasPixelBudget(), 6_000_000);
    assert.equal(resolvePdfResidentRadius({ isCompactViewport: false, hasTouchInput: false, lowRam: true }), 1);
    assert.equal(resolveNotebookResidencyLimits({ isCompactViewport: false, hasTouchInput: false, lowRam: true }).maxOffscreenEngines, 1);

    const mobileCache = new ImageAssetCache();
    assert.equal(mobileCache.getStats().budgetBytes, 32 * 1024 * 1024);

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

    // ExactPayloadHashCache respects 4 MiB low-RAM budget and clears cleanly on idle
    const hashCache = new ExactPayloadHashCache();
    await hashCache.hash('k1', new Uint8Array(1024));
    assert.equal(hashCache.byteSize, 1024);
    hashCache.clear();
    assert.equal(hashCache.byteSize, 0);
  } finally {
    if (prevNav) Object.defineProperty(globalThis, 'navigator', prevNav);
    else delete (globalThis as any).navigator;
  }

  // Desktop touchscreen laptop (deviceMemory=8, fine primary pointer) keeps 96 MiB desktop budget
  const prevWinForDesktop = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const prevNavForDesktop = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/134.0.0.0', deviceMemory: 8, maxTouchPoints: 10 },
  });
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { matchMedia: () => ({ matches: false }) },
  });
  try {
    const desktopTouchCache = new ImageAssetCache();
    assert.equal(desktopTouchCache.getStats().budgetBytes, 96 * 1024 * 1024);
  } finally {
    if (prevNavForDesktop) Object.defineProperty(globalThis, 'navigator', prevNavForDesktop);
    else delete (globalThis as any).navigator;
    if (prevWinForDesktop) Object.defineProperty(globalThis, 'window', prevWinForDesktop);
    else delete (globalThis as any).window;
  }

  // Electron LocalSyncPayloadSource caches hash-only metadata (never pinning Uint8Array bytes on warm scans)
  const prevWin = Object.getOwnPropertyDescriptor(globalThis, 'window');
  let drawingLoads = 0;
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      panvas: {
        workspace: { getAll: async () => [{ id: 'ws-mem', userId: null, deletedAt: null }] },
        folder: { getAll: async () => [] },
        notebook: {
          getAll: async () => [{ id: 'nb-mem', workspaceId: 'ws-mem', deletedAt: null }],
          loadPage: async () => null,
          loadDrawing: async () => { drawingLoads++; return { version: 2, objects: [{ id: 's1', type: 'stroke', points: [{ x: 1, y: 2 }] }] }; },
        },
        notebookSection: { getAll: async () => [{ id: 'sec-mem', notebookId: 'nb-mem', deletedAt: null }] },
        notebookPage: { getAll: async () => [{ id: 'pg-mem', notebookId: 'nb-mem', sectionId: 'sec-mem', deletedAt: null }] },
        canvasFile: { getAll: async () => [] },
        cloudsync: {
          listPageDrawingRecords: async () => [],
          getWorkspaceEntityStats: async () => ({ 'pageDrawing:pg-mem': { mtimeMs: 12345, size: 888 } }),
        },
      },
    },
  });
  try {
    const src = new LocalSyncPayloadSource();
    src.beginCycle();
    const first = await src.scanWorkspace('ws-mem');
    const firstDrawing = first.find(e => e.entityType === 'pageDrawing' && e.entityId === 'pg-mem')!;
    assert.ok(firstDrawing.precomputedHash && firstDrawing.precomputedHash.length === 64);
    assert.equal(drawingLoads, 1);
    src.endCycle();

    src.beginCycle();
    const second = await src.scanWorkspace('ws-mem');
    const secondDrawing = second.find(e => e.entityType === 'pageDrawing' && e.entityId === 'pg-mem')!;
    assert.equal(secondDrawing.bytes, null, 'warm Electron entity cache hit must not pin Uint8Array payload bytes');
    assert.equal(secondDrawing.precomputedHash, firstDrawing.precomputedHash);
    assert.equal(drawingLoads, 1, 'warm Electron entity cache hit must not re-read unchanged drawing from disk');
    const lazy = await secondDrawing.loadBytes?.();
    assert.ok(lazy && lazy.byteLength > 0, 'lazy loadBytes reloads exact payload on demand');
    assert.equal(drawingLoads, 2);
    src.endCycle();
  } finally {
    if (prevWin) Object.defineProperty(globalThis, 'window', prevWin);
    else delete (globalThis as any).window;
  }
});
