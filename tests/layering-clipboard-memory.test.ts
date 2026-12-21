import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { createServer } from 'vite';
import {
  DEFAULT_PAGE_LAYER_ID,
  DEFAULT_PAGE_PROPERTIES,
  type DrawingData,
  type HistoryCommand,
  type ImageObject,
  type PageLayer,
  type Shape,
  type Stroke,
  type TextObject,
} from '../src/components/notebook/engine/drawingTypes.ts';
import {
  compareZOrder,
  computeLayerZBands,
  getNextLayerZIndex,
  normalizeDrawingZOrder,
  reorderUnifiedLayerObjects,
  buildObjectsRenderSignature,
} from '../src/components/notebook/engine/zOrder.ts';
import { HistoryManager } from '../src/components/notebook/engine/HistoryManager.ts';
import { ImageAssetCache } from '../src/components/notebook/engine/ImageAssetCache.ts';
import { ViewportManager } from '../src/components/notebook/engine/ViewportManager.ts';
import { LayerManager } from '../src/components/notebook/engine/LayerManager.ts';
import { ShapeManager } from '../src/components/notebook/engine/ShapeManager.ts';
import { TextManager } from '../src/components/notebook/engine/TextManager.ts';
import { ImageManager } from '../src/components/notebook/engine/ImageManager.ts';
import { DrawingEngine } from '../src/components/notebook/engine/DrawingEngine.ts';
import { SelectionEngine } from '../src/components/notebook/engine/SelectionEngine.ts';
import { DrawingPersistenceQueue } from '../src/components/notebook/drawingPersistenceQueue.ts';
import { createStickyNote } from '../src/components/notebook/stickyNotes.ts';
import {
  clearLastCopiedPngSignature,
  copyNotebookVisualAsPng,
  renderNotebookVisualPngBlob,
} from '../src/services/notebook/notebookPageSnapshot.ts';
import { runCloudSyncV2 } from '../src/services/cloudsync/v2/engine.ts';
import { sha256Bytes } from '../src/services/cloudsync/hash.ts';

function makeLayer(id: string, order: number, visible = true, locked = false): PageLayer {
  return { id, name: id, visible, locked, opacity: 1, order } as PageLayer;
}

function makeImage(id: string, x: number, y: number, w: number, h: number, zIndex?: number, layerId = DEFAULT_PAGE_LAYER_ID, createdAt = 1000): ImageObject {
  return { id, type: 'image', fileId: `file-${id}`, x, y, width: w, height: h, rotation: 0, layerId, zIndex, createdAt };
}

function makeStroke(id: string, x1: number, y1: number, x2: number, y2: number, zIndex?: number, layerId = DEFAULT_PAGE_LAYER_ID, createdAt = 1000): Stroke {
  return {
    id,
    type: 'stroke',
    tool: 'pen',
    color: '#dc2626',
    thickness: 3,
    opacity: 1,
    layerId,
    zIndex,
    createdAt,
    points: [
      { x: x1, y: y1, pressure: 0.5, t: 0 },
      { x: x2, y: y2, pressure: 0.5, t: 10 },
    ],
  };
}

function makeShape(id: string, x: number, y: number, w: number, h: number, zIndex?: number, layerId = DEFAULT_PAGE_LAYER_ID, createdAt = 1000): Shape {
  return {
    id,
    type: 'shape',
    shapeType: 'rectangle',
    x,
    y,
    width: w,
    height: h,
    strokeColor: '#1d4ed8',
    strokeWidth: 2,
    fillColor: 'transparent',
    opacity: 1,
    rotation: 0,
    layerId,
    zIndex,
    createdAt,
  } as Shape;
}

function makeSticky(id: string, x: number, y: number, zIndex?: number, layerId = DEFAULT_PAGE_LAYER_ID, createdAt = 1000): TextObject {
  const note = createStickyNote({ id, x, y, createdAt });
  note.layerId = layerId;
  note.zIndex = zIndex;
  return note;
}

function makeCanvasStub() {
  const stub: any = {
    width: 100,
    height: 100,
    isConnected: true,
    style: {},
    clientWidth: 100,
    clientHeight: 100,
    getContext: () => ({
      save() {},
      restore() {},
      setTransform() {},
      translate() {},
      clearRect() {},
      fillRect() {},
      drawImage() {},
      beginPath() {},
      rect() {},
      ellipse() {},
      moveTo() {},
      lineTo() {},
      quadraticCurveTo() {},
      closePath() {},
      fill() {},
      stroke() {},
      clip() {},
      measureText: (t: string) => ({ width: t.length * 7 }),
      fillText() {},
      canvas: stub,
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      globalAlpha: 1,
      font: '',
      textBaseline: 'top',
      imageSmoothingEnabled: true,
      imageSmoothingQuality: 'high',
    }),
  };
  return stub;
}

test('unified z-order: paste-on-top monotonicity and legacy normalization preserve backward compatibility', () => {
  const legacy: Array<ImageObject | Stroke | Shape | TextObject> = [
    makeShape('sh1', 0, 0, 50, 50, undefined, DEFAULT_PAGE_LAYER_ID, 300),
    makeImage('im1', 0, 0, 50, 50, undefined, DEFAULT_PAGE_LAYER_ID, 100),
    makeStroke('st1', 0, 0, 50, 50, undefined, DEFAULT_PAGE_LAYER_ID, 200),
    makeSticky('tx1', 0, 0, undefined, DEFAULT_PAGE_LAYER_ID, 400),
  ];

  // Legacy sort keeps historical image -> stroke -> shape -> text order
  const sortedLegacy = [...legacy].sort((a, b) => compareZOrder(a, b));
  assert.deepEqual(sortedLegacy.map(o => o.id), ['im1', 'st1', 'sh1', 'tx1']);

  normalizeDrawingZOrder(legacy);
  const byId = new Map(legacy.map(o => [o.id, o.zIndex]));
  assert.equal(byId.get('im1'), 1);
  assert.equal(byId.get('st1'), 2);
  assert.equal(byId.get('sh1'), 3);
  assert.equal(byId.get('tx1'), 4);

  // Roundtrip through JSON preserves exact persisted zIndex
  const roundtripped = JSON.parse(JSON.stringify(legacy));
  assert.deepEqual(roundtripped.map((o: any) => ({ id: o.id, zIndex: o.zIndex })), legacy.map(o => ({ id: o.id, zIndex: o.zIndex })));

  // Rapid paste-on-top allocations always increase strictly
  const z1 = getNextLayerZIndex(legacy, DEFAULT_PAGE_LAYER_ID);
  legacy.push(makeImage('im2', 10, 10, 50, 50, z1));
  const z2 = getNextLayerZIndex(legacy, DEFAULT_PAGE_LAYER_ID);
  legacy.push(makeImage('im3', 20, 20, 50, 50, z2));
  assert.ok(z1 > 4, `expected z1 > 4, got ${z1}`);
  assert.ok(z2 > z1, `expected z2 > z1, got ${z2} vs ${z1}`);

  // Render signature distinguishes reordering even when first/last IDs match
  const a = [makeImage('a', 0, 0, 50, 50, 1), makeImage('b', 0, 0, 50, 50, 2), makeImage('c', 0, 0, 50, 50, 3), makeImage('d', 0, 0, 50, 50, 4)];
  const b = [makeImage('a', 0, 0, 50, 50, 1), makeImage('c', 0, 0, 50, 50, 2), makeImage('b', 0, 0, 50, 50, 3), makeImage('d', 0, 0, 50, 50, 4)];
  assert.notEqual(buildObjectsRenderSignature(a), buildObjectsRenderSignature(b));
});

test('reorderUnifiedLayerObjects supports mixed types, overlap step-past, and never crosses PageLayer', () => {
  const imgA = makeImage('imgA', 0, 0, 100, 100, 1, 'layer-1');
  const farShape = makeShape('farShape', 500, 500, 40, 40, 2, 'layer-1');
  const imgB = makeImage('imgB', 20, 20, 100, 100, 3, 'layer-1');
  const sticky = makeSticky('sticky1', 30, 30, 4, 'layer-1');
  const otherLayerImg = makeImage('otherImg', 0, 0, 100, 100, 1, 'layer-2');

  const getBounds = (obj: any) => obj.type === 'stroke'
    ? { x: 0, y: 0, width: 10, height: 10 }
    : { x: obj.x, y: obj.y, width: obj.width, height: obj.height ?? 100 };

  const all = [imgA, farShape, imgB, sticky, otherLayerImg];

  // Send sticky to back inside layer-1 (does not touch layer-2)
  const sentBack = reorderUnifiedLayerObjects(all, new Set(['sticky1']), 'back', getBounds);
  assert.equal(sentBack.changed, true);
  assert.deepEqual(sentBack.orderedIdsByLayer.get('layer-1'), ['sticky1', 'imgA', 'farShape', 'imgB']);
  assert.deepEqual(sentBack.orderedIdsByLayer.get('layer-2'), ['otherImg']);

  // Bring imgA forward steps past non-overlapping farShape to sit right above overlapping imgB
  const stepForward = reorderUnifiedLayerObjects(all, new Set(['imgA']), 'forward', getBounds);
  assert.equal(stepForward.changed, true);
  assert.deepEqual(stepForward.orderedIdsByLayer.get('layer-1'), ['farShape', 'imgB', 'imgA', 'sticky1']);

  // Send imgB backward steps past non-overlapping farShape to sit below overlapping imgA
  const stepBackward = reorderUnifiedLayerObjects(all, new Set(['imgB']), 'backward', getBounds);
  assert.equal(stepBackward.changed, true);
  assert.deepEqual(stepBackward.orderedIdsByLayer.get('layer-1'), ['imgB', 'imgA', 'farShape', 'sticky1']);

  // Bring imgA to front
  const front = reorderUnifiedLayerObjects(all, new Set(['imgA']), 'front', getBounds);
  assert.equal(front.changed, true);
  assert.deepEqual(front.orderedIdsByLayer.get('layer-1'), ['farShape', 'imgB', 'sticky1', 'imgA']);
});

test('computeLayerZBands allocates minimal bands and keeps wet ink strictly above stickies and images', () => {
  const img1 = makeImage('im1', 0, 0, 100, 100, 1);
  const img2 = makeImage('im2', 10, 10, 100, 100, 2);
  const stickyTop = makeSticky('stTop', 20, 20, 3);

  // When no sticky exists -> exactly 1 band
  const noSticky = computeLayerZBands(DEFAULT_PAGE_LAYER_ID, 0, [img1, img2], []);
  assert.equal(noSticky.bands.length, 1);
  assert.ok(noSticky.wetInkZIndex > noSticky.bands[0].zIndex);

  // When sticky sits on top -> STILL exactly 1 band, sticky zIndex > band 0 zIndex, wet ink above both
  const topSticky = computeLayerZBands(DEFAULT_PAGE_LAYER_ID, 0, [img1, img2], [stickyTop]);
  assert.equal(topSticky.bands.length, 1);
  const stickyZ = topSticky.textZIndices.get('stTop')!;
  assert.ok(stickyZ > topSticky.bands[0].zIndex, 'sticky must sit above band 0 canvas');
  assert.ok(topSticky.wetInkZIndex > stickyZ, 'wet ink must sit above sticky');

  // When image moves above sticky -> minimal 2 bands emitted with sticky strictly between them
  const stickyBack = makeSticky('stBack', 20, 20, 1);
  const imgAbove = makeImage('imAbove', 10, 10, 100, 100, 2);
  const interleaved = computeLayerZBands(DEFAULT_PAGE_LAYER_ID, 0, [imgAbove], [stickyBack]);
  assert.equal(interleaved.bands.length, 2);
  const backZ = interleaved.textZIndices.get('stBack')!;
  assert.ok(interleaved.bands[0].zIndex < backZ && backZ < interleaved.bands[1].zIndex);
  assert.equal(interleaved.objectBandKey.get('imAbove'), interleaved.bands[1].canvasKey);
  assert.ok(interleaved.wetInkZIndex > interleaved.bands[1].zIndex);
});

test('SelectionEngine.reorderSelected executes unified reorder as 1-step Undo/Redo and bumps TextManager.version', () => {
  const viewport = new ViewportManager();
  const layers = new LayerManager();
  const history = new HistoryManager();
  const shapes = new ShapeManager(viewport, layers);
  const texts = new TextManager(layers);
  const images = new ImageManager(viewport, layers);
  const drawing = new DrawingEngine(viewport, shapes, images, layers);
  const selection = new SelectionEngine(drawing, shapes, history, viewport, texts, images, layers);

  const img = makeImage('im1', 20, 20, 200, 200, 1);
  const sticky = makeSticky('st1', 40, 40, 2);
  images.addImage(img);
  texts.addText(sticky);

  const vBefore = texts.getVersion();
  selection.select('st1', 'text', false);
  const changed = selection.reorderSelected('back');
  assert.equal(changed, true);
  assert.ok(texts.getVersion() > vBefore, 'TextManager.version must bump on z-order change');
  assert.ok((texts.getTexts()[0].zIndex ?? 0) < (images.getImages()[0].zIndex ?? 0));

  const vAfterReorder = texts.getVersion();
  assert.equal(history.canUndo(), true);
  history.undo();
  assert.ok(texts.getVersion() > vAfterReorder, 'Undo must bump TextManager.version');
  assert.ok((texts.getTexts()[0].zIndex ?? 0) > (images.getImages()[0].zIndex ?? 0));

  history.redo();
  assert.ok((texts.getTexts()[0].zIndex ?? 0) < (images.getImages()[0].zIndex ?? 0));
});

test('ImageAssetCache enforces Pass 3 hard byte cap on pinned entries, closes evicted bitmaps, and drops blobs', async () => {
  let closed = 0;
  const origBitmap = globalThis.createImageBitmap;
  const makeFakeBitmap = (w: number, h: number) => ({
    width: w,
    height: h,
    close() { closed += 1; },
  });

  (globalThis as any).createImageBitmap = async (_blob: Blob, opts?: { resizeWidth?: number; resizeHeight?: number }) => {
    const w = opts?.resizeWidth ?? 1024;
    const h = opts?.resizeHeight ?? 1024;
    return makeFakeBitmap(w, h);
  };

  try {
    // 8 MB cap; each 1024x1024 mip = 4 MB RGBA
    const cache = new ImageAssetCache({ maxBytes: 8 * 1024 * 1024 });
    const blob = new Blob([new Uint8Array(64)], { type: 'image/png' });

    await cache.seedFromBlob('img-1', blob, 1024, 1024, 1024);
    await cache.seedFromBlob('img-2', blob, 1024, 1024, 1024);
    await cache.seedFromBlob('img-3', blob, 1024, 1024, 1024);
    cache.pin('page-a', ['img-1', 'img-2', 'img-3']);

    // Force an extra original tier into entry 1 while all remain pinned
    await cache.seedFromBlob('img-4', blob, 1024, 1024, 1024);
    cache.pin('page-a', ['img-1', 'img-2', 'img-3', 'img-4']);

    const stats = cache.getStats();
    assert.ok(stats.totalBytes <= stats.budgetBytes, `expected ${stats.totalBytes} <= ${stats.budgetBytes}`);
    assert.ok(stats.closedBitmapCount > 0 && closed > 0, `expected evicted bitmaps to call .close() (${closed})`);

    // Unpinning releases cached blobs for unpinned entries
    cache.pin('page-a', []);
    assert.equal(cache.getStats().cachedBlobBytes, 0, 'unpinned entries must release retained blobs');
  } finally {
    if (origBitmap === undefined) delete (globalThis as any).createImageBitmap;
    else (globalThis as any).createImageBitmap = origBitmap;
  }
});

test('HistoryManager caps undo memory at 24 MB while keeping MIN_HISTORY_ENTRIES = 10', () => {
  const history = new HistoryManager();
  let counter = 0;
  for (let i = 0; i < 20; i += 1) {
    const cmd: HistoryCommand = {
      description: `heavy-${i}`,
      estimatedBytes: 4 * 1024 * 1024, // 4 MB each -> 80 MB total without cap
      execute: () => { counter += 1; },
      undo: () => { counter -= 1; },
    };
    history.pushExecuted(cmd);
  }
  const bytes = history.getEstimatedBytes();
  assert.ok(bytes <= 40 * 1024 * 1024, `expected bounded history bytes, got ${bytes}`);
  // At least MIN_HISTORY_ENTRIES = 10 must remain even when each command is 4 MB
  let undoCount = 0;
  while (history.canUndo()) {
    history.undo();
    undoCount += 1;
  }
  assert.equal(undoCount, 10, `expected MIN_HISTORY_ENTRIES (10) kept, got ${undoCount}`);
  assert.equal(counter, -10);
});

test('DrawingEngine zeroes backing canvases on detachCanvas(true), endSelectionDrag, and endLasso', () => {
  const viewport = new ViewportManager();
  const layers = new LayerManager();
  const shapes = new ShapeManager(viewport, layers);
  const images = new ImageManager(viewport, layers);
  const drawing = new DrawingEngine(viewport, shapes, images, layers);

  const mainCanvas = makeCanvasStub();
  const layerCanvas = makeCanvasStub();
  drawing.setCanvas(mainCanvas, 100, 100);
  const unregister = drawing.registerLayerCanvas(DEFAULT_PAGE_LAYER_ID, layerCanvas);

  // Inject non-zero selection/lasso backing canvases to prove teardown zeroes them
  const selBacking = makeCanvasStub();
  const lassoBacking = makeCanvasStub();
  (drawing as any).selectionBackingCanvases.set(DEFAULT_PAGE_LAYER_ID, selBacking);
  (drawing as any).lassoBackingCanvas = lassoBacking;

  drawing.endSelectionDrag();
  assert.equal(selBacking.width, 0);
  assert.equal(selBacking.height, 0);

  drawing.endLasso();
  assert.equal(lassoBacking.width, 0);
  assert.equal(lassoBacking.height, 0);

  unregister();
  assert.equal(layerCanvas.width, 0);
  assert.equal(layerCanvas.height, 0);

  const layerCanvas2 = makeCanvasStub();
  drawing.registerLayerCanvas(DEFAULT_PAGE_LAYER_ID, layerCanvas2);
  drawing.detachCanvas(true);
  assert.equal(mainCanvas.width, 0);
  assert.equal(mainCanvas.height, 0);
  assert.equal(layerCanvas2.width, 0);
  assert.equal(layerCanvas2.height, 0);
});

test('DrawingPersistenceQueue clears scheduled snapshot entry once latest save finishes', async () => {
  const drawingData: DrawingData = {
    version: 3,
    objects: [],
    properties: { ...DEFAULT_PAGE_PROPERTIES },
    layers: [makeLayer(DEFAULT_PAGE_LAYER_ID, 0)],
    activeLayerId: DEFAULT_PAGE_LAYER_ID,
  };
  const callbacks = {
    resolveTarget: () => ({ workspaceId: 'ws-1', notebookId: 'nb-1' }),
    encode: (snap: any) => JSON.stringify(snap.data),
    save: async (_target: any, data: DrawingData) => data,
  };
  const queue = new DrawingPersistenceQueue(() => callbacks);
  const status = queue.persist({
    documentId: 'nb-1',
    sheetId: 'p-1',
    renderedSheetId: 'p-1',
    sceneOwnerSheetId: 'p-1',
    saveTargetSheetId: 'p-1',
    drawingRevision: 1,
    sequence: 1,
    data: drawingData,
  });
  assert.equal(status, 'scheduled');
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(queue.getScheduledSequence('p-1'), 1, 'sequence metadata must stay intact for monotonicity checks');
  assert.equal((queue as any).scheduled.get('p-1')?.data, null, 'completed DrawingData payload must be released');
});

test('Cloud Sync v2 does not pin large asset bytes on ScannedSyncEntity during upload-only sync', async () => {
  const bigAsset = new Uint8Array(300 * 1024); // > 256 KiB threshold
  bigAsset.fill(7);
  const bigHash = await sha256Bytes(bigAsset);
  const entity: any = {
    workspaceId: 'ws-1',
    entityType: 'asset',
    entityId: 'img-big',
    parentId: 'ws-1',
    tombstone: false,
    ownership: 'owned',
    byteLength: bigAsset.byteLength,
    precomputedHash: bigHash,
    loadBytes: async () => new Uint8Array(bigAsset),
  };
  const objects = new Map<string, Uint8Array>();
  let manifest: any = null;
  let profile: any = null;
  let catalog: any = null;
  const provider: any = {
    async readProfile() { return { value: profile, etag: profile ? 'p1' : null }; },
    async writeProfile(v: any) { profile = v; return { etag: 'p1' }; },
    async readCatalog() { return { value: catalog, etag: catalog ? 'c1' : null }; },
    async writeCatalog(v: any) { catalog = v; return { etag: 'c1' }; },
    async readManifest() { return { value: manifest, etag: manifest ? `m${manifest.revision}` : null }; },
    async writeManifest(_id: string, m: any) { manifest = m; return { etag: `m${m.revision}` }; },
    async getObjectMetadata(h: string) { const b = objects.get(h); return b ? { size: b.byteLength } : null; },
    async getObject(h: string) { return objects.get(h)!; },
    async putObjectIfAbsent(h: string, b: Uint8Array) { objects.set(h, new Uint8Array(b)); return 'uploaded'; },
  };
  const wsEntity: any = {
    workspaceId: 'ws-1',
    entityType: 'workspace' as const,
    entityId: 'ws-1',
    parentId: null,
    tombstone: false,
    ownership: 'owned',
    bytes: new TextEncoder().encode(JSON.stringify({ id: 'ws-1', name: 'Test' })),
  };
  const source: any = {
    listWorkspaceIds: async () => ['ws-1'],
    scanWorkspace: async () => [wsEntity, entity],
    scanFreshWorkspace: async () => [wsEntity, entity],
  };
  const res = await runCloudSyncV2({
    accountIdentifier: 'mem-test@panvas.local',
    deviceMode: 'upload-only',
    provider,
    source,
    adapter: { applyRecord: async () => {} },
    baselines: {
      loadProfile: () => null,
      saveProfile: () => {},
      loadWorkspace: () => [],
      saveWorkspace: () => {},
    },
    conflictStore: {
      preserve: async () => 'created',
      hasUnresolved: async () => false,
    },
    environment: 'desktop',
  });
  assert.equal(res.status, 'synced', `Expected synced, got ${res.status}: ${res.error ?? ''} ${JSON.stringify(res.diagnostic ?? {})}`);
  assert.equal(res.uploaded, 2);
  assert.equal(entity.bytes, undefined, 'large asset bytes must not remain pinned on ScannedSyncEntity');
});

test('Electron clipboard:writeImage IPC enforces requireTrustedSender and PNG validation', async () => {
  const validPng = new Uint8Array([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3, 4]);
  const handlers = new Map<string, (event: any, ...args: any[]) => any>();
  let writtenBuf: Buffer | null = null;

  const mockDir = await mkdtemp(path.join(tmpdir(), 'panvas-mock-electron-'));
  const mockElectronFile = path.join(mockDir, 'electron.mjs');
  await writeFile(mockElectronFile, `
    export const ipcMain = globalThis.__testIpcMain;
    export const clipboard = globalThis.__testClipboard;
    export const nativeImage = globalThis.__testNativeImage;
    export const app = { getPath: () => '.', isPackaged: false, getVersion: () => '0.17.1' };
    export const dialog = {};
    export const BrowserWindow = { fromWebContents: () => null, getAllWindows: () => [] };
    export const shell = {};
  `);

  (globalThis as any).__testIpcMain = {
    handle: (ch: string, fn: any) => { handlers.set(ch, fn); },
  };
  (globalThis as any).__testClipboard = {
    writeText: () => {},
    readText: () => '',
    writeImage: (img: any) => { writtenBuf = img.buf; },
  };
  (globalThis as any).__testNativeImage = {
    createFromBuffer: (buf: Buffer) => ({ isEmpty: () => buf.length < 8, buf }),
  };

  const server = await createServer({
    configFile: false,
    appType: 'custom',
    resolve: { alias: { electron: mockElectronFile } },
    ssr: { noExternal: ['electron'] },
    server: { middlewareMode: true, hmr: false },
    optimizeDeps: { noDiscovery: true },
  });
  const trustedUrl = pathToFileURL(path.join(process.cwd(), 'dist', 'index.html')).href;
  try {
    const { registerDomainHandlers } = await server.ssrLoadModule('/electron/ipc/domain-handlers.ts');
    registerDomainHandlers();
    const writeImageHandler = handlers.get('clipboard:writeImage');
    assert.ok(writeImageHandler, 'clipboard:writeImage handler must be registered');

    await assert.rejects(
      () => writeImageHandler({ senderFrame: { url: 'https://evil.test', parent: null } }, validPng),
      /Untrusted IPC sender/,
    );
    assert.equal(writtenBuf, null);

    await assert.rejects(
      () => writeImageHandler({ senderFrame: { url: trustedUrl, parent: null } }, new Uint8Array([1, 2, 3, 4])),
      /size out of bounds/,
    );
    await assert.rejects(
      () => writeImageHandler({ senderFrame: { url: trustedUrl, parent: null } }, new Uint8Array([0xFF, 0xD8, 0xFF, 0xE0, 0, 0, 0, 0])),
      /valid PNG/,
    );
    await assert.rejects(
      () => writeImageHandler({ senderFrame: { url: trustedUrl, parent: null } }, new Uint8Array(32 * 1024 * 1024 + 1)),
      /size out of bounds/,
    );

    const ok = await writeImageHandler({ senderFrame: { url: trustedUrl, parent: null } }, validPng);
    assert.equal(ok, true);
    assert.ok(writtenBuf && Buffer.from(writtenBuf).equals(Buffer.from(validPng)));
  } finally {
    delete (globalThis as any).__testIpcMain;
    delete (globalThis as any).__testClipboard;
    delete (globalThis as any).__testNativeImage;
    await server.close();
    await rm(mockDir, { recursive: true, force: true });
  }
});

test('copyNotebookVisualAsPng uses Electron native IPC when available and composites mixed z-order', async () => {
  clearLastCopiedPngSignature();
  const origDoc = (globalThis as any).document;
  const origWin = (globalThis as any).window;
  const drawCalls: string[] = [];
  let ipcBytes: ArrayBuffer | null = null;
  const fakePng = new Uint8Array([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 9, 8, 7, 6]);

  const fakeCanvas: any = {
    width: 0,
    height: 0,
    getContext: () => ({
      save() {},
      restore() {},
      setTransform() {},
      translate() {},
      rotate() {},
      fillRect() {},
      drawImage() {},
      beginPath() {},
      rect() {},
      ellipse() {},
      moveTo() {},
      lineTo() {},
      quadraticCurveTo() {},
      closePath() {},
      fill() { drawCalls.push('sticky-fill'); },
      stroke() {},
      clip() {},
      measureText: (t: string) => ({ width: t.length * 7 }),
      fillText() { drawCalls.push('sticky-text'); },
      fillStyle: '',
      strokeStyle: '',
      shadowColor: '',
      shadowBlur: 0,
      shadowOffsetX: 0,
      shadowOffsetY: 0,
      lineWidth: 1,
      font: '',
      textBaseline: 'top',
      imageSmoothingEnabled: true,
      imageSmoothingQuality: 'high',
    }),
    toBlob: (cb: (b: Blob | null) => void) => queueMicrotask(() => cb(new Blob([fakePng], { type: 'image/png' }))),
  };

  try {
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: {
        documentElement: { classList: { contains: () => false } },
        createElement: (tag: string) => (tag === 'canvas' ? fakeCanvas : {}),
      },
    });
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        panvas: {
          clipboard: {
            writeImage: async (bytes: ArrayBuffer) => {
              ipcBytes = bytes;
              return true;
            },
          },
        },
      },
    });

    const sticky = makeSticky('st-1', 40, 40, 2);
    const img = makeImage('im-1', 20, 20, 120, 120, 1);
    const engine: any = {
      layers: { getLayers: () => [makeLayer(DEFAULT_PAGE_LAYER_ID, 0)], isVisible: () => true },
      images: {
        getImages: () => [img],
        renderImage: () => { drawCalls.push('image'); },
      },
      drawing: {
        getStrokes: () => [],
        renderStroke: () => { drawCalls.push('stroke'); },
      },
      shapes: {
        getShapes: () => [],
        renderShape: () => { drawCalls.push('shape'); },
      },
      texts: {
        getTexts: () => [sticky],
      },
      selection: {
        getSelectedElements: () => [],
        getSelectionSnapshotBounds: () => null,
      },
    };

    // Image (z=1) then sticky (z=2)
    const ok = await copyNotebookVisualAsPng({
      pageElement: null,
      engine,
      properties: { ...DEFAULT_PAGE_PROPERTIES },
      mode: 'page',
    });
    assert.equal(ok, true);
    assert.ok(ipcBytes && new Uint8Array(ipcBytes).byteLength === fakePng.byteLength);
    assert.equal(drawCalls[0], 'image');
    assert.equal(drawCalls[1], 'sticky-fill');
    assert.equal(fakeCanvas.width, 0);
    assert.equal(fakeCanvas.height, 0);

    // Flip order: sticky (z=1) then image (z=2)
    drawCalls.length = 0;
    sticky.zIndex = 1;
    img.zIndex = 2;
    const blob = await renderNotebookVisualPngBlob({
      pageElement: null,
      engine,
      properties: { ...DEFAULT_PAGE_PROPERTIES },
      mode: 'page',
    });
    assert.ok(blob);
    assert.equal(drawCalls[0], 'sticky-fill');
    assert.equal(drawCalls[1], 'image');
  } finally {
    clearLastCopiedPngSignature();
    Object.defineProperty(globalThis, 'document', { configurable: true, value: origDoc });
    Object.defineProperty(globalThis, 'window', { configurable: true, value: origWin });
  }
});
