import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { createServer } from 'vite';
import { WriteQueue } from '../electron/ipc/write-queue.ts';
import {
  clearWorkerCaches,
  loadCanonicalPayloadOnDisk,
  scanWorkspaceOnDisk,
} from '../electron/services/cloudSyncWorker.mjs';
import {
  clearSharedElementClipboard,
  computeSharedPastePlacement,
  ensureClipboardImagesRestored,
  pinClipboardImages,
  setSharedElementClipboardEntry,
  shouldPreferInternalClipboard,
  validateClipboardSnapshot,
  type OsClipboardFingerprint,
} from '../src/services/clipboard/sharedElementClipboard.ts';
import {
  clearCachedDocumentBrightness,
  getCachedDocumentBrightness,
  setCachedDocumentBrightness,
} from '../src/lib/fullDarkView.ts';
import { DrawingEngine } from '../src/components/notebook/engine/DrawingEngine.ts';
import { ViewportManager } from '../src/components/notebook/engine/ViewportManager.ts';
import { LayerManager } from '../src/components/notebook/engine/LayerManager.ts';
import { ShapeManager } from '../src/components/notebook/engine/ShapeManager.ts';
import { ImageManager } from '../src/components/notebook/engine/ImageManager.ts';
import { TextManager } from '../src/components/notebook/engine/TextManager.ts';
import { HistoryManager } from '../src/components/notebook/engine/HistoryManager.ts';
import { SelectionEngine } from '../src/components/notebook/engine/SelectionEngine.ts';

function makeMockCanvas(width = 1, height = 1) {
  const ctx: any = {
    canvas: null,
    save() {},
    restore() {},
    resetTransform() {},
    setTransform() {},
    transform() {},
    getTransform() {
      const m = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0, inverse() { return m; } };
      return m;
    },
    clearRect() {},
    fillRect() {},
    strokeRect() {},
    drawImage() {},
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    arc() {},
    quadraticCurveTo() {},
    bezierCurveTo() {},
    setLineDash() {},
    stroke() {},
    fill() {},
    clip() {},
    rect() {},
    translate() {},
    scale() {},
    rotate() {},
  };
  const canvas: any = {
    width,
    height,
    clientWidth: width,
    clientHeight: height,
    style: {},
    dataset: {},
    isConnected: false,
    getContext: () => ctx,
    getBoundingClientRect: () => ({ left: 0, top: 0, width, height, right: width, bottom: height }),
    setAttribute() {},
    remove() {},
    insertAdjacentElement() {},
  };
  ctx.canvas = canvas;
  return canvas as HTMLCanvasElement;
}

function makeHeadlessEnginePair() {
  const create = () => {
    const viewport = new ViewportManager();
    const layers = new LayerManager();
    const shapes = new ShapeManager(viewport, layers);
    const images = new ImageManager(viewport, layers);
    const texts = new TextManager();
    const drawing = new DrawingEngine(viewport, shapes, images, layers);
    const history = new HistoryManager();
    const selection = new SelectionEngine(drawing, shapes, history, viewport, texts, images, layers);
    drawing.setCanvas(makeMockCanvas(800, 1000), 800, 1000);
    return { viewport, layers, shapes, images, texts, drawing, history, selection };
  };
  return { pdfEngine: create(), nbEngine: create() };
}

test('WriteQueue isolates foreground saves from slow background writes and scopes flush failures to foreground', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'panvas-wq-lane-'));
  try {
    const queue = new WriteQueue();
    const bgTarget = path.join(root, 'bg.bin');
    const fgTarget = path.join(root, 'fg.drawing.json');

    // Force a failure on background target by placing a directory at its target path.
    await fs.mkdir(bgTarget);
    const bgPromise = queue.enqueue(bgTarget, new Uint8Array([1, 2, 3]), 'background');
    const fgPromise = queue.enqueue(fgTarget, JSON.stringify({ version: 3, objects: [] }), 'foreground');

    await fgPromise;
    assert.equal(await fs.readFile(fgTarget, 'utf8'), '{"version":3,"objects":[]}');
    await assert.rejects(bgPromise);

    // Background failure must NOT poison flush() for subsequent foreground durability checks.
    await queue.flush();
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('FreezeFlightRecorder writes redacted JSONL with zero paths/IDs and rotates cleanly at 2 MiB', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'panvas-flight-'));
  const vite = await createServer({
    configFile: false,
    appType: 'custom',
    server: { middlewareMode: true, hmr: false },
    optimizeDeps: { noDiscovery: true },
  });
  try {
    const { FreezeFlightRecorder, classifyWriteEntityKind } = await vite.ssrLoadModule('/electron/services/freezeFlightRecorder.ts');
    const recorder = new FreezeFlightRecorder();
    recorder.init(root, { enableEventLoopMonitor: false });
    recorder.recordIpcTiming('cloudsync:worker:scanWorkspace', 320.4, true);
    recorder.recordWriteQueueSlow(240.2, {
      entityKind: classifyWriteEntityKind('C:\\Users\\secret\\Documents\\Panvas\\Math\\Notebooks\\nb1\\pages\\p1.drawing.json'),
      priority: 'foreground',
      retries: 2,
      errCode: 'EPERM',
      fgDepth: 1,
      bgDepth: 0,
    });
    const accepted = recorder.recordRendererStall({
      durMs: 184.5,
      surface: 'pdf',
      syncActive: true,
      syncStage: 'scanning',
      drawingActive: true,
      recentPhases: ['pdf:render', 'sync:v2'],
      canvasMB: 42.8,
      jsHeapMB: 96.4,
    });
    assert.equal(accepted, true);
    await recorder.flushNow();

    const logPath = path.join(root, 'freeze-diag.jsonl');
    const raw = await fs.readFile(logPath, 'utf8');
    const lines = raw.trim().split('\n').map(l => JSON.parse(l));
    assert.equal(lines.length, 3);
    assert.equal(lines[0].src, 'ipc');
    assert.equal(lines[1].src, 'writeq');
    assert.equal(lines[1].writeQ.entityKind, 'drawing');
    assert.equal(lines[2].src, 'renderer');
    assert.equal(lines[2].surface, 'pdf');
    assert.doesNotMatch(raw, /Users|Documents|nb1|secret/i);

    // Rotation test: pre-fill > 2 MiB and emit one more record.
    await fs.writeFile(logPath, 'x'.repeat(2 * 1024 * 1024 + 128), 'utf8');
    recorder.recordProcessEvent('gpu', 'gone:crashed:1');
    await recorder.flushNow();
    const rotatedStat = await fs.stat(path.join(root, 'freeze-diag.1.jsonl'));
    assert.ok(rotatedStat.size > 2 * 1024 * 1024);
    const freshLog = await fs.readFile(logPath, 'utf8');
    assert.match(freshLog, /"src":"gpu"/);
    recorder.dispose();
  } finally {
    await vite.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('cloudSyncWorker streaming asset hash matches loadCanonicalPayloadOnDisk and supports candidateExtraAssetRefs in a single pass', async () => {
  clearWorkerCaches();
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'panvas-worker-stream-'));
  try {
    const wsId = 'ws-stream-1';
    const wsDir = path.join(root, 'StreamStudy');
    const imgDir = path.join(root, 'Assets', 'image-store');
    await fs.mkdir(path.join(wsDir, '.panvas', 'recovery'), { recursive: true });
    await fs.mkdir(path.join(wsDir, 'Notebooks', 'nb-1', 'pages'), { recursive: true });
    await fs.mkdir(path.join(wsDir, 'Canvas'), { recursive: true });
    await fs.mkdir(imgDir, { recursive: true });

    const wsJson = {
      id: wsId,
      name: 'StreamStudy',
      createdAt: 1000,
      updatedAt: 1000,
      isPinned: false,
      syncStatus: 'local',
      userId: null,
      deletedAt: null,
      isSystem: false,
      version: 1,
      folders: [],
      notebooks: [{ id: 'nb-1', workspaceId: wsId, folderId: null, name: 'N1', createdAt: 1000, updatedAt: 1000, lastOpenedAt: 1000, order: 0, isPinned: false, deletedAt: null }],
      notebookSections: [{ id: 'sec-1', notebookId: 'nb-1', name: 'S1', createdAt: 1000, updatedAt: 1000, order: 0, deletedAt: null }],
      notebookPages: [{ id: 'page-1', notebookId: 'nb-1', sectionId: 'sec-1', title: 'P1', type: 'default', createdAt: 1000, updatedAt: 1000, lastOpenedAt: 1000, order: 0, deletedAt: null }],
      canvasFiles: [],
    };
    await fs.writeFile(path.join(wsDir, '.panvas', 'workspace.json'), JSON.stringify(wsJson));

    // Write a 600 KB binary asset (multiple stream chunks) only referenced via candidateExtraAssetRefs.
    const binData = Buffer.alloc(600 * 1024);
    for (let i = 0; i < binData.length; i += 97) binData[i] = (i * 31) & 0xff;
    await fs.writeFile(path.join(imgDir, 'img-extra-1.bin'), binData);
    await fs.writeFile(path.join(imgDir, 'img-extra-1.meta.json'), JSON.stringify({ id: 'img-extra-1', fileName: 'big.png', mimeType: 'image/png', createdAt: 5000 }));

    const ctx = {
      workspaceId: wsId,
      workspaceDir: wsDir,
      isDeletedWorkspace: false,
      workspaceSnapshotForDeleted: null,
      assetReadDirs: { pdf: [], image: [imgDir], audio: [] },
      candidateExtraAssetRefs: [
        { id: 'img-extra-1', ownerId: 'page-1', kind: 'image', fileName: 'big.png', mimeType: 'image/png', createdAt: 5000, userId: null },
        { id: 'img-other-ws', ownerId: 'unrelated-page', kind: 'image', fileName: 'ignore.png', mimeType: 'image/png', createdAt: 5000, userId: null },
      ],
    };

    const scanned = await scanWorkspaceOnDisk(ctx);
    const asset = scanned.find(e => e.entityType === 'asset' && e.entityId === 'img-extra-1');
    assert.ok(asset, 'candidateExtraAssetRefs owned by this workspace must be included in single pass');
    assert.equal(scanned.some(e => e.entityId === 'img-other-ws'), false, 'unrelated candidate asset must be filtered out');
    const loaded = await loadCanonicalPayloadOnDisk(ctx, asset.directUploadSpec);
    assert.ok(loaded);
    assert.equal(loaded.hash, asset.precomputedHash);
    assert.equal(loaded.byteLength, asset.byteLength);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('sharedElementClipboard supports >250 strokes, deterministic OS priority, Research-Space clamping, and deleted-source image survival', async () => {
  clearSharedElementClipboard();

  // 1. Over-250 strokes allowed cleanly
  const manyStrokes = Array.from({ length: 320 }, (_, i) => ({
    id: `s-${i}`,
    type: 'stroke' as const,
    tool: 'pen' as const,
    color: '#111111',
    thickness: 2,
    opacity: 1,
    createdAt: i,
    points: [{ x: 10 + i, y: 20 }, { x: 15 + i, y: 25 }],
  }));
  const valid = validateClipboardSnapshot({ type: 'panvas/elements', strokes: manyStrokes, shapes: [], texts: [], images: [] });
  assert.ok(valid.snapshot);
  assert.equal(valid.snapshot.strokes.length, 320);

  // 2. Deterministic OS fingerprint priority (stale OS screenshot does NOT shadow internal copy)
  const staleOsFp: OsClipboardFingerprint = {
    imageSha256: 'aaaa',
    imageByteLength: 4096,
    textSha256: 'bbbb',
    htmlSha256: null,
    sequenceNumber: null,
  };
  const entry = {
    nonce: 'clip-1',
    copiedAt: Date.now(),
    sourceKind: 'pdf' as const,
    sourcePageId: 'doc1_pdf_1',
    sourceBounds: { x: -120, y: 40, width: 100, height: 80 },
    sourceSheetBounds: { left: -140, top: 0, width: 892, height: 792 },
    payload: valid.snapshot,
    osFingerprintAtCopy: staleOsFp,
    wroteOsPng: false,
    pinnedImageIds: [],
  };
  setSharedElementClipboardEntry(entry);
  assert.equal(shouldPreferInternalClipboard(staleOsFp), true, 'unchanged stale OS clipboard must let internal copy win');

  // Research Space placement: copying from LEFT:140 (x=-120) to a page with LEFT:0 centers cleanly in target sheet
  const crossPagePos = computeSharedPastePlacement({
    entry,
    targetPageId: 'doc1_pdf_9',
    targetSheetBounds: { left: 0, top: 0, width: 612, height: 792 },
    samePagePasteCount: 1,
    getInsertionPoint: () => ({ x: 256, y: 356 }),
  });
  assert.deepEqual(crossPagePos, { x: 256, y: 356 });

  // External OS copy changes fingerprint -> external OS wins and clears internal entry
  const newExternalOsFp: OsClipboardFingerprint = { ...staleOsFp, imageSha256: 'cccc' };
  assert.equal(shouldPreferInternalClipboard(newExternalOsFp), false);

  // 3. Deleted-source image survival via pinClipboardImages + ensureClipboardImagesRestored
  const store = new Map<string, { data: ArrayBuffer; mimeType: string; fileName: string }>();
  const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 9, 8, 7]).buffer;
  store.set('img-orig', { data: bytes, mimeType: 'image/png', fileName: 'diag.png' });
  let nextStoredId = 1;
  const bridge = {
    getImage: async (id: string) => store.get(id) ?? null,
    storeImage: async (_u: string | null, _o: string, fileName: string, mimeType: string, data: ArrayBuffer) => {
      const id = `img-restored-${nextStoredId++}`;
      store.set(id, { data, mimeType, fileName });
      return { id };
    },
  };
  const imgPayload = {
    type: 'panvas/elements' as const,
    strokes: [],
    shapes: [],
    texts: [],
    images: [{ id: 'obj-1', type: 'image' as const, fileId: 'img-orig', x: 10, y: 20, width: 100, height: 80, rotation: 0, createdAt: 1 }],
  };
  await pinClipboardImages(imgPayload.images, bridge);
  store.delete('img-orig'); // simulate permanent delete of source page
  const restored = await ensureClipboardImagesRestored(imgPayload, { userId: null, ownerId: 'nb-page-2' }, bridge);
  assert.equal(restored.images[0].fileId, 'img-restored-1');
  assert.ok(store.has('img-restored-1'));
});

test('SelectionEngine copies/cuts across separate PDF and Notebook engine instances', async () => {
  clearSharedElementClipboard();
  const { pdfEngine, nbEngine } = makeHeadlessEnginePair();
  const stroke = {
    id: 'strk-pdf-1',
    type: 'stroke' as const,
    tool: 'pen' as const,
    color: '#2563eb',
    thickness: 2.4,
    opacity: 1,
    createdAt: 1,
    points: [{ x: 40, y: 50 }, { x: 120, y: 90 }],
  };
  pdfEngine.drawing.addStroke(stroke);
  pdfEngine.selection.select(stroke.id, 'stroke', false);
  await pdfEngine.selection.cutSelection();
  assert.equal(pdfEngine.drawing.getStrokes().length, 0);

  const pasted = await nbEngine.selection.pasteSharedClipboard();
  assert.equal(pasted, true);
  assert.equal(nbEngine.drawing.getStrokes().length, 1);
  assert.equal(nbEngine.drawing.getStrokes()[0].color, '#2563eb');
});

test('fullDarkView brightness cache LRU & DrawingEngine.resize multi-band pixel budget', () => {
  clearCachedDocumentBrightness();
  assert.equal(getCachedDocumentBrightness('doc-a', 1), undefined);
  setCachedDocumentBrightness('doc-a', 1, true);
  assert.equal(getCachedDocumentBrightness('doc-a', 1), true);
  clearCachedDocumentBrightness('doc-a');
  assert.equal(getCachedDocumentBrightness('doc-a', 1), undefined);

  // Verify DrawingEngine.resize divides active pixel budget by mounted band count (3 bands on 1 layer).
  const viewport = new ViewportManager();
  const layers = new LayerManager();
  const shapes = new ShapeManager(viewport, layers);
  const images = new ImageManager(viewport, layers);
  const drawing = new DrawingEngine(viewport, shapes, images, layers);
  const baseCanvas = makeMockCanvas(1, 1);
  drawing.setCanvas(baseCanvas, 1074, 1123);
  drawing.setUseLayerPresentationOnly(true);
  drawing.setScaleMultiplier(5); // 2.0 DPR * 2.5 zoom equivalent
  const bands = [makeMockCanvas(), makeMockCanvas(), makeMockCanvas()];
  bands.forEach((c, idx) => drawing.configureLayerCanvas(`band-${idx}`, c, 1074, 1123, 5, 3));
  const pixelsBefore = bands.reduce((acc, c) => acc + c.width * c.height, 0);
  drawing.resize(1074, 1123);
  const pixelsAfter = bands.reduce((acc, c) => acc + c.width * c.height, 0);
  assert.ok(pixelsAfter <= 28_500_000, `3 bands total pixels (${pixelsAfter}) must stay <= ~28 MP, not expand to 84 MP`);
  assert.equal(pixelsAfter, pixelsBefore);
});

test('static guards: PDF shortcuts, context menu, utilities parity, and Image Crop overhaul contracts', async () => {
  const [pdfWs, cropControls, cropEditor, inkToolbar] = await Promise.all([
    fs.readFile(path.join(process.cwd(), 'src', 'components', 'pdf', 'PdfWorkspace.tsx'), 'utf8'),
    fs.readFile(path.join(process.cwd(), 'src', 'components', 'notebook', 'FloatingImageControls.tsx'), 'utf8'),
    fs.readFile(path.join(process.cwd(), 'src', 'components', 'notebook', 'ImageCropEditor.tsx'), 'utf8'),
    fs.readFile(path.join(process.cwd(), 'src', 'components', 'notebook', 'FloatingInkSelectionToolbar.tsx'), 'utf8'),
  ]);

  // Unbound ToolManager crash must be gone
  assert.doesNotMatch(pdfWs, /\[\s*t\.setMode\s*,\s*t\.setDrawingTool\s*,\s*t\.setShapeTool\s*\]/);
  // PDF Notes-utilities parity
  assert.match(pdfWs, /<NotebookContextMenu/);
  assert.match(pdfWs, /<HandwritingConversionBar/);
  assert.match(pdfWs, /onConvertHandwriting=\{convertHandwritingToText\}/);
  assert.match(pdfWs, /onConvertHandwritingToMath=\{convertHandwritingToMath\}/);
  assert.match(pdfWs, /onTidyHandwriting=\{tidyHandwriting\}/);
  assert.match(pdfWs, /panvas:create-sticky-note/);
  assert.match(pdfWs, /e\.code === 'BracketRight'/);
  assert.match(pdfWs, /key === 'd'/);
  assert.match(pdfWs, /setPngCopyHandler/);
  assert.match(pdfWs, /setClipboardContextProvider/);

  // Image Crop overhaul
  assert.match(cropControls, /\[data-panvas-scroll-viewport\]/);
  assert.match(cropControls, /setHiddenForCrop/);
  assert.match(cropControls, /data-panvas-crop-clip-host/);
  assert.match(cropEditor, /data-panvas-crop-interior/);
  assert.match(cropEditor, /data-panvas-crop-readout/);
  assert.match(cropEditor, /16:9/);
  assert.match(cropEditor, /event\.key === 'Enter'/);
  assert.doesNotMatch(cropEditor, /10000px/);

  // FloatingInkSelectionToolbar no longer polls continuous rAF
  assert.match(inkToolbar, /\[data-panvas-scroll-viewport\]/);
  assert.match(inkToolbar, /MutationObserver/);
});

test('diskRollbackSnapshotStore streams large workspace snapshots off-Renderer, prunes to 5, and restores cleanly', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'panvas-disk-snap-'));
  const vite = await createServer({
    configFile: false,
    appType: 'custom',
    server: { middlewareMode: true, hmr: false },
    optimizeDeps: { noDiscovery: true },
  });
  try {
    const mod = await vite.ssrLoadModule('/electron/services/diskRollbackSnapshotStore.ts');
    const wsId = 'ws-snap-disk';
    const wsDir = path.join(root, 'ws');
    const userDataDir = path.join(root, 'userdata');
    const pagesDir = path.join(wsDir, 'Notebooks', 'nb-1', 'pages');
    await fs.mkdir(path.join(wsDir, '.panvas'), { recursive: true });
    await fs.mkdir(pagesDir, { recursive: true });
    await fs.mkdir(path.join(wsDir, 'Canvas'), { recursive: true });

    const wsJson = {
      id: wsId,
      name: 'Study Notes',
      createdAt: 1000,
      updatedAt: 2000,
      isPinned: false,
      syncStatus: 'local',
      userId: null,
      deletedAt: null,
      isSystem: false,
      folders: [],
      notebooks: [{ id: 'nb-1', workspaceId: wsId, folderId: null, name: 'Signals', createdAt: 1000, updatedAt: 2000, order: 0, deletedAt: null }],
      notebookSections: [{ id: 'sec-1', notebookId: 'nb-1', name: 'Unit 1', createdAt: 1000, updatedAt: 2000, order: 0, deletedAt: null }],
      notebookPages: [{ id: 'pg-1', notebookId: 'nb-1', sectionId: 'sec-1', title: 'Lecture 1', type: 'pdf', createdAt: 1000, updatedAt: 2000, order: 0, deletedAt: null }],
      canvasFiles: [],
    };
    await fs.writeFile(path.join(wsDir, '.panvas', 'workspace.json'), JSON.stringify(wsJson), 'utf8');
    await fs.writeFile(path.join(pagesDir, 'pg-1.content.json'), JSON.stringify({ type: 'pdf-state', version: 1 }), 'utf8');
    await fs.writeFile(path.join(pagesDir, 'pg-1_pdf_1.drawing.json'), JSON.stringify({ version: 3, objects: [{ id: 's1', type: 'stroke' }] }), 'utf8');

    for (let i = 0; i < 7; i += 1) {
      const summary = await mod.captureDiskRollbackSnapshot({
        workspaceId: wsId,
        workspaceDir: wsDir,
        reason: 'upload-only-push',
        deviceMode: 'upload-only',
        baseDir: userDataDir,
        createdAt: 10_000 + i * 100,
      });
      assert.ok(summary);
      assert.equal(summary.recordCount, 6);
    }

    const listed = await mod.listDiskRollbackSnapshots(userDataDir);
    assert.equal(listed.length, 5, 'must prune oldest disk snapshots to MAX_DISK_ROLLBACK_SNAPSHOTS');
    assert.equal(listed[0].createdAt, 10_600);

    const restoredBatches: Array<{ wsId: string; kinds: string[] }> = [];
    const restored = await mod.restoreDiskRollbackSnapshot(listed[0].id, async (targetWsId: string, batch: any[]) => {
      restoredBatches.push({ wsId: targetWsId, kinds: batch.map(r => r.kind) });
    }, userDataDir);
    assert.deepEqual(restored.workspaceIds, [wsId]);
    assert.equal(restored.recordCount, 6);
    assert.ok(restoredBatches.flatMap(b => b.kinds).includes('pageDrawing'));

    await mod.deleteDiskRollbackSnapshot(listed[0].id, userDataDir);
    assert.equal((await mod.listDiskRollbackSnapshots(userDataDir)).length, 4);
  } finally {
    await vite.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('v0.17.3 guards: Desktop 404 redirect, PublicPageShell logo/top-button, stylus wheel fallback, and rollback v2 contracts', async () => {
  const [notFound, publicShell, wheelUtil, pdfWs, nbRenderer, rollbackStore, syncStore, pkg] = await Promise.all([
    fs.readFile(path.join(process.cwd(), 'src', 'components', 'marketing', 'NotFoundPage.tsx'), 'utf8'),
    fs.readFile(path.join(process.cwd(), 'src', 'components', 'marketing', 'PublicPageShell.tsx'), 'utf8'),
    fs.readFile(path.join(process.cwd(), 'src', 'lib', 'workspaceWheelFallback.ts'), 'utf8'),
    fs.readFile(path.join(process.cwd(), 'src', 'components', 'pdf', 'PdfWorkspace.tsx'), 'utf8'),
    fs.readFile(path.join(process.cwd(), 'src', 'components', 'notebook', 'NotebookRenderer.tsx'), 'utf8'),
    fs.readFile(path.join(process.cwd(), 'src', 'services', 'cloudsync', 'v2', 'rollbackSnapshotStore.ts'), 'utf8'),
    fs.readFile(path.join(process.cwd(), 'src', 'stores', 'cloudSyncStore.ts'), 'utf8'),
    fs.readFile(path.join(process.cwd(), 'package.json'), 'utf8'),
  ]);

  assert.equal(JSON.parse(pkg).version, '0.17.3');
  assert.match(notFound, /if \(isDesktop\)\s*\{\s*return <Redirect to="\/app\/library" \/>;/);
  assert.doesNotMatch(publicShell, /src="\/panvas_logo\.png"/);
  assert.match(publicShell, /PANVAS_LOGO_SRC/);
  assert.doesNotMatch(publicShell, /href="#top"/);

  assert.match(wheelUtil, /installWorkspaceWheelFallback/);
  assert.match(pdfWs, /installWorkspaceWheelFallback/);
  assert.match(pdfWs, /key === 'pageup' \|\| key === 'pagedown'/);
  assert.match(nbRenderer, /installWorkspaceWheelFallback/);

  // Rollback snapshot store uses v2 separate summary store & native Electron disk bridge (zero snapshots.getAll())
  assert.match(rollbackStore, /ROLLBACK_SNAPSHOT_SUMMARY_STORE/);
  assert.match(rollbackStore, /purgeLegacyElectronIdbOnce/);
  assert.doesNotMatch(rollbackStore, /objectStore\(ROLLBACK_SNAPSHOT_STORE\)\s*\.getAll\(\)/);
  assert.match(syncStore, /UPLOAD_ONLY_SNAPSHOT_COOLDOWN_MS/);
  assert.match(syncStore, /captureAndSaveRollbackSnapshot/);
});

test('v0.17.3 responsive guards: TopBar non-overlapping CSS grid and sub-xl Page Properties drawer visibility', async () => {
  const [topBar, syncIndicator, focusTimer, indexCss, nbRenderer] = await Promise.all([
    fs.readFile(path.join(process.cwd(), 'src', 'components', 'layout', 'TopBar.tsx'), 'utf8'),
    fs.readFile(path.join(process.cwd(), 'src', 'components', 'ui', 'SyncIndicator.tsx'), 'utf8'),
    fs.readFile(path.join(process.cwd(), 'src', 'components', 'layout', 'FocusTimerControl.tsx'), 'utf8'),
    fs.readFile(path.join(process.cwd(), 'src', 'styles', 'index.css'), 'utf8'),
    fs.readFile(path.join(process.cwd(), 'src', 'components', 'notebook', 'NotebookRenderer.tsx'), 'utf8'),
  ]);

  // TopBar uses a 3-track grid where Right reserves minmax(max-content,1fr) so Timer/Sync never collide with Search.
  assert.match(topBar, /grid-cols-\[minmax\(0,1fr\)_auto_minmax\(max-content,1fr\)\]/);
  assert.match(syncIndicator, /max-\[899px\]:sr-only/);
  assert.match(syncIndicator, /max-\[1119px\]:hidden/);
  assert.match(focusTimer, /max-\[899px\]:hidden font-sans/);

  // Below 1280px, .panvas-properties-panel is position:absolute and MUST NOT be pinned to grid-column 2 (0px auto track).
  assert.match(
    indexCss,
    /@media \(min-width: 1280px\)\s*\{\s*\.panvas-notebook-workspace:has\(\.panvas-text-formatting-strip\) > \.panvas-properties-panel,\s*\.panvas-notebook-workspace:has\(> \.panvas-notebook-chrome--two-tier\) > \.panvas-properties-panel\s*\{\s*grid-column:\s*2;\s*grid-row:\s*1 \/ span 2;\s*\}\s*\}/,
  );

  // Narrow-window auto-close only triggers when crossing down from a wider window, not fighting explicit narrow opens.
  assert.match(nbRenderer, /prevPropertiesAutoCloseWidthRef/);
  assert.match(nbRenderer, /if \(prevWidth > 0 && prevWidth < PROPERTIES_DRAWER_AUTOCLOSE_WIDTH\) return;/);

  // Narrow-window PDF overlay sidebar must be out-of-flow (position:absolute) so it never steals 224px
  // from .panvas-pdf-chrome-layer when closed or pushes top-right Page & view controls off-screen.
  const [pdfCss, pdfPageRenderer] = await Promise.all([
    fs.readFile(path.join(process.cwd(), 'src', 'styles', 'pdf-reader.css'), 'utf8'),
    fs.readFile(path.join(process.cwd(), 'src', 'components', 'pdf', 'PdfPageRenderer.tsx'), 'utf8'),
  ]);
  assert.match(pdfCss, /\.panvas-pdf-sidebar:not\(\.panvas-pdf-sidebar--docked\)\s*\{\s*position:\s*absolute;/);
  assert.doesNotMatch(pdfCss, /\.panvas-pdf-sidebar-backdrop\s*\{[^}]*z-index:\s*90/);
  // Never short-circuit React hooks across 1023px resize boundary (prevents React error #311).
  assert.doesNotMatch(pdfPageRenderer, /\|\|\s*useHasTouchInput\(/);
});
