import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import {
  canonicalizeJson as workerCanonicalizeJson,
  encodeAssetEnvelope as workerEncodeAssetEnvelope,
  decodeAssetEnvelope as workerDecodeAssetEnvelope,
  sha256Bytes as workerSha256Bytes,
  scanWorkspaceOnDisk,
  loadCanonicalPayloadOnDisk,
  clearWorkerCaches,
} from '../electron/services/cloudSyncWorker.mjs';
import { canonicalizeJson, sha256Bytes } from '../src/services/cloudsync/hash.ts';
import { encodeAssetEnvelope, decodeAssetEnvelope } from '../src/services/cloudsync/assetEnvelope.ts';
import {
  DEFAULT_TEXT_LINE_HEIGHT,
  DEFAULT_TEXT_PARAGRAPH_SPACING,
  TEXT_LINE_HEIGHT_PRESETS,
  clampTextLineHeight,
  clampTextParagraphSpacing,
  textObjectStyle,
} from '../src/components/notebook/textTypography.ts';
import { exportNotebookPdf } from '../src/services/pdf/notebookPdfExport.ts';
import { planPdfAnnotationRemap } from '../src/services/pdf/pdfPageEditor.ts';
import { runFormattingCommand, captureFormattingSelection } from '../src/components/notebook/textFormatting.ts';
import type { TextObject } from '../src/components/notebook/engine/drawingTypes.ts';

test('cloudSyncWorker canonicalization, SHA-256, and asset envelope match renderer sync core byte-for-byte', async () => {
  const sample = {
    b: 2,
    a: [{ y: 20, x: 10, pressure: 0.5, t: 100 }, { x: 12, y: 22 }],
    nested: { z: true, m: null, k: 'hello' },
  };
  const wJson = workerCanonicalizeJson(sample);
  const rJson = canonicalizeJson(sample);
  assert.equal(wJson, rJson);

  const bytes = new TextEncoder().encode(wJson);
  assert.equal(workerSha256Bytes(bytes), await sha256Bytes(bytes));

  const meta = {
    id: 'img-parity-1',
    ownerId: 'page-1',
    fileName: 'shot.png',
    mimeType: 'image/png',
    assetKind: 'image' as const,
    createdAt: 1700000000000,
    userId: null,
  };
  const raw = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);
  const wEnv = workerEncodeAssetEnvelope(meta, raw);
  const rEnv = encodeAssetEnvelope(meta, raw);
  assert.deepEqual(Array.from(wEnv), Array.from(rEnv));

  const wDec = workerDecodeAssetEnvelope(wEnv);
  const rDec = decodeAssetEnvelope(rEnv);
  assert.ok(wDec && rDec);
  assert.deepEqual(wDec.metadata, rDec.metadata);
  assert.deepEqual(Array.from(wDec.bytes), Array.from(rDec.bytes));
});

test('cloudSyncWorker scanWorkspaceOnDisk returns zero payload bytes and loadCanonicalPayloadOnDisk reproduces exact hashes', async () => {
  clearWorkerCaches();
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'panvas-worker-test-'));
  try {
    const wsId = 'ws-worker-test-1';
    const wsDir = path.join(root, 'Study');
    const imgDir = path.join(root, 'Assets', 'image-store');
    const pdfDir = path.join(root, 'Assets', 'pdf-store');
    const audioDir = path.join(root, 'Assets', 'audio-store');
    await fs.mkdir(path.join(wsDir, '.panvas', 'recovery'), { recursive: true });
    await fs.mkdir(path.join(wsDir, 'Notebooks', 'nb-1', 'pages'), { recursive: true });
    await fs.mkdir(path.join(wsDir, 'Canvas'), { recursive: true });
    await fs.mkdir(imgDir, { recursive: true });
    await fs.mkdir(pdfDir, { recursive: true });
    await fs.mkdir(audioDir, { recursive: true });

    const wsJson = {
      id: wsId,
      name: 'Study',
      createdAt: 1000,
      updatedAt: 1000,
      isPinned: false,
      syncStatus: 'local',
      userId: 'stale-user',
      deletedAt: null,
      isSystem: false,
      version: 1,
      folders: [],
      notebooks: [{ id: 'nb-1', workspaceId: wsId, folderId: null, name: 'Physics', createdAt: 1000, updatedAt: 1000, lastOpenedAt: 1000, order: 0, isPinned: false, deletedAt: null }],
      notebookSections: [{ id: 'sec-1', notebookId: 'nb-1', name: 'Ch1', createdAt: 1000, updatedAt: 1000, order: 0, deletedAt: null }],
      notebookPages: [
        { id: 'page-1', notebookId: 'nb-1', sectionId: 'sec-1', title: 'Notes', type: 'default', createdAt: 1000, updatedAt: 1000, lastOpenedAt: 1000, order: 0, deletedAt: null },
        { id: 'page-pdf', notebookId: 'nb-1', sectionId: 'sec-1', title: 'Lecture.pdf', type: 'pdf', pdfDataId: 'pdf-1', createdAt: 1000, updatedAt: 1000, lastOpenedAt: 1000, order: 1, deletedAt: null },
      ],
      canvasFiles: [],
    };
    await fs.writeFile(path.join(wsDir, '.panvas', 'workspace.json'), JSON.stringify(wsJson));
    await fs.writeFile(path.join(wsDir, 'Notebooks', 'nb-1', 'pages', 'page-1.drawing.json'), JSON.stringify({
      version: 3,
      objects: [{ id: 'img-obj-1', type: 'image', fileId: 'img-1', x: 0, y: 0, width: 100, height: 100, rotation: 0, zIndex: 1 }],
      layers: [{ id: 'layer-default', name: 'Layer 1', visible: true, locked: false, opacity: 1, order: 0 }],
      activeLayerId: 'layer-default',
    }));
    await fs.writeFile(path.join(wsDir, 'Notebooks', 'nb-1', 'pages', 'page-pdf_pdf_2.drawing.json'), JSON.stringify({
      version: 3,
      objects: [{ id: 'txt-1', type: 'text', x: 10, y: 20, width: 200, lineHeight: 1.5, paragraphSpacing: 0.4, content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'PDF pasted note' }] }] }, zIndex: 1 }],
      layers: [{ id: 'layer-default', name: 'Layer 1', visible: true, locked: false, opacity: 1, order: 0 }],
      activeLayerId: 'layer-default',
    }));
    await fs.writeFile(path.join(imgDir, 'img-1.bin'), Buffer.from([137, 80, 78, 71, 1, 2, 3, 4]));
    await fs.writeFile(path.join(imgDir, 'img-1.meta.json'), JSON.stringify({ id: 'img-1', fileName: 'shot.png', mimeType: 'image/png', createdAt: 2000 }));
    await fs.writeFile(path.join(pdfDir, 'pdf-1.bin'), Buffer.from('%PDF-1.7\n'));
    await fs.writeFile(path.join(pdfDir, 'pdf-1.meta.json'), JSON.stringify({ id: 'pdf-1', fileName: 'Lecture.pdf', createdAt: 2000 }));

    const ctx = {
      workspaceId: wsId,
      workspaceDir: wsDir,
      isDeletedWorkspace: false,
      workspaceSnapshotForDeleted: null,
      assetReadDirs: { pdf: [pdfDir], image: [imgDir], audio: [audioDir] },
    };

    const scanned = await scanWorkspaceOnDisk(ctx);
    assert.ok(scanned.length >= 8, `Expected >= 8 entities, got ${scanned.length}`);
    for (const item of scanned) {
      assert.equal('bytes' in item, false, 'Worker scan must never attach raw bytes');
      assert.ok(item.precomputedHash && /^[a-f0-9]{64}$/.test(item.precomputedHash));
      assert.ok(item.directUploadSpec);
      const loaded = await loadCanonicalPayloadOnDisk(ctx, item.directUploadSpec);
      assert.ok(loaded && loaded.bytes instanceof Uint8Array);
      assert.equal(loaded.hash, item.precomputedHash, `Hash mismatch for ${item.entityType}:${item.entityId}`);
      assert.equal(loaded.byteLength, item.byteLength);
    }
    const pdfAnn = scanned.find((e) => e.entityType === 'pageDrawing' && e.entityId === 'page-pdf_pdf_2');
    assert.ok(pdfAnn && pdfAnn.parentId === 'page-pdf');
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('new Cloud Sync worker and clipboard:readText IPC handlers enforce requireTrustedSender and strict validation', async () => {
  const cloudSyncSrc = await fs.readFile(path.join(process.cwd(), 'electron', 'ipc', 'cloudsync-handlers.ts'), 'utf8');
  assert.match(cloudSyncSrc, /registerPrivilegedHandler\('cloudsync:worker:scanWorkspace'/);
  assert.match(cloudSyncSrc, /registerPrivilegedHandler\('cloudsync:driveV2:putLocalObjectIfAbsent'/);
  assert.match(cloudSyncSrc, /registerPrivilegedHandler\('cloudsync:driveV2:downloadAssetToDisk'/);
  assert.match(cloudSyncSrc, /assertDirectUploadSpec/);
  assert.match(cloudSyncSrc, /assertWorkspaceId/);
  assert.match(cloudSyncSrc, /assertObjectHash/);

  const domainSrc = await fs.readFile(path.join(process.cwd(), 'electron', 'ipc', 'domain-handlers.ts'), 'utf8');
  assert.match(domainSrc, /registerHandler\('clipboard:readText'/);
  assert.match(domainSrc, /win\.setBackgroundColor\(backgroundColor\)/);
});

test('InputManager cancels transient interaction on tool mode or drawingTool switch', async () => {
  const inputSrc = await fs.readFile(path.join(process.cwd(), 'src', 'components', 'notebook', 'engine', 'InputManager.ts'), 'utf8');
  assert.match(inputSrc, /const modeChanged = state\.mode !== previousToolMode;/);
  assert.match(inputSrc, /if \(modeChanged \|\| drawingToolChanged\)\s*\{[\s\S]*?this\.cancelTransientInteraction\(\);/);
});

test('TextObject spacing presets, clamping, PDF export, and planPdfAnnotationRemap preserve spacing metadata', async () => {
  assert.equal(DEFAULT_TEXT_LINE_HEIGHT, 1.3);
  assert.equal(DEFAULT_TEXT_PARAGRAPH_SPACING, 0.25);
  assert.deepEqual([...TEXT_LINE_HEIGHT_PRESETS], [1.0, 1.15, 1.3, 1.5, 1.8]);
  assert.equal(clampTextLineHeight(0.2), 0.9);
  assert.equal(clampTextLineHeight(9.9), 3.0);
  assert.equal(clampTextParagraphSpacing(-1), 0);
  assert.equal(clampTextParagraphSpacing(5), 2.0);

  const textObj: TextObject = {
    id: 'txt-spacing-1',
    type: 'text',
    x: 40,
    y: 40,
    width: 300,
    lineHeight: 1.5,
    paragraphSpacing: 0.4,
    content: {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'Line one' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'Line two' }] },
      ],
    },
    createdAt: 1,
  };
  const style = textObjectStyle(textObj);
  assert.equal(style['--panvas-text-line-height'], '1.5');
  assert.equal(style['--panvas-text-para-gap'], '0.4em');

  const exported = await exportNotebookPdf({
    title: 'Spacing Export Test',
    pages: [{
      id: 'p1',
      title: 'Page 1',
      properties: {
        paperColor: '#ffffff',
        template: 'Blank',
        ruleLineColor: '#e0e0e0',
        orientation: 'portrait',
        pageSize: 'A4',
        margins: 'Normal',
      },
      drawing: {
        version: 3,
        objects: [textObj],
        layers: [{ id: 'layer-default', name: 'Layer 1', visible: true, locked: false, opacity: 1, order: 0 }],
        activeLayerId: 'layer-default',
      },
    }],
  });
  assert.equal(exported.success, true);
  assert.ok(exported.bytes && exported.bytes.byteLength > 200);

  const remapped = planPdfAnnotationRemap(3, { type: 'reorder', fromIndex: 1, toIndex: 0 }, 1);
  assert.deepEqual(remapped.entries.map(e => e.sourcePageNumber), [2, 1, 3]);
});

test('runFormattingCommand clamps stale-doc selection instead of dropping click #1', () => {
  const docA = { content: { size: 30 } };
  const docB = { content: { size: 22 } };
  let appliedSelection: { from: number; to: number } | null = null;
  let boldRan = false;
  const fakeEditor: any = {
    isDestroyed: false,
    isInitialized: true,
    isEditable: true,
    view: { dom: { isConnected: true }, focus: () => {} },
    state: {
      doc: docA,
      selection: { from: 2, to: 25, toJSON: () => ({ from: 2, to: 25 }) },
    },
    chain() {
      const chainApi: any = {
        setTextSelection(sel: { from: number; to: number }) { appliedSelection = sel; return chainApi; },
        command() { return chainApi; },
        focus() { return chainApi; },
        toggleBold() { boldRan = true; return chainApi; },
        run() { return true; },
      };
      return chainApi;
    },
  };
  const captured = captureFormattingSelection(fakeEditor);
  // Mutate doc so retained.doc !== editor.state.doc
  fakeEditor.state.doc = docB;
  const next = runFormattingCommand(fakeEditor, captured, c => c.toggleBold());
  assert.equal(boldRan, true, 'Command must still execute even when doc changed');
  assert.deepEqual(appliedSelection, { from: 2, to: 22 }, 'Selection must clamp to new doc size');
  assert.ok(next !== null);
});

test('cold-start startup auto-sync deferral, sequential PDF thumbnails, and packaged worker asarUnpack invariants', async () => {
  const [cloudSyncStoreSrc, thumbSidebarSrc, workerHostSrc, pkgText] = await Promise.all([
    fs.readFile(path.join(process.cwd(), 'src', 'stores', 'cloudSyncStore.ts'), 'utf8'),
    fs.readFile(path.join(process.cwd(), 'src', 'components', 'pdf', 'PdfThumbnailSidebar.tsx'), 'utf8'),
    fs.readFile(path.join(process.cwd(), 'electron', 'ipc', 'cloudsync-worker-host.ts'), 'utf8'),
    fs.readFile(path.join(process.cwd(), 'package.json'), 'utf8'),
  ]);

  const delayMatch = /export const AUTO_CLOUD_SYNC_STARTUP_DELAY_MS\s*=\s*([0-9_]+);/.exec(cloudSyncStoreSrc);
  assert.ok(delayMatch, 'AUTO_CLOUD_SYNC_STARTUP_DELAY_MS must be exported');
  const startupDelayMs = Number(delayMatch[1].replaceAll('_', ''));
  assert.ok(startupDelayMs >= 15_000 && startupDelayMs <= 30_000, `Expected startup delay in [15s, 30s], got ${startupDelayMs}`);
  assert.match(cloudSyncStoreSrc, /remainingStartupSyncDelayMs\(\)/);
  assert.doesNotMatch(cloudSyncStoreSrc, /if \(isOnline\(\) && get\(\)\.autoSync && tokenReady\) void get\(\)\.triggerSync/);

  assert.match(thumbSidebarSrc, /THUMBNAIL_INITIAL_DEFERRAL_MS/);
  assert.match(thumbSidebarSrc, /enqueueThumbnailRender\(/);

  assert.match(workerHostSrc, /app\\\.asar\(\[\\\\\/\]\)/);
  assert.match(workerHostSrc, /app\.asar\.unpacked\$1/);

  const pkg = JSON.parse(pkgText);
  assert.ok(Array.isArray(pkg.build?.asarUnpack), 'package.json build.asarUnpack must be an array');
  assert.ok(pkg.build.asarUnpack.includes('dist-electron/cloudSyncWorker.mjs'), 'cloudSyncWorker.mjs must be listed in build.asarUnpack');
});
