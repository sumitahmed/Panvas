import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { gzipSync } from 'node:zlib';
import {
  getProAccountExtension,
  getProFeaturesExtension,
  hasProFeature,
  registerProAccountExtension,
  registerProFeaturesExtension,
} from '../src/lib/proExtensionRegistry.ts';

async function collectFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map((entry) =>
      entry.isDirectory()
        ? collectFiles(path.join(dir, entry.name))
        : Promise.resolve([path.join(dir, entry.name)]),
    ),
  );
  return nested.flat();
}

test('OSS Core has zero reverse imports into Panvas-AI or @panvas/ai-module', async () => {
  const root = path.resolve(import.meta.dirname, '..');
  const files = [
    ...(await collectFiles(path.join(root, 'src'))),
    ...(await collectFiles(path.join(root, 'electron'))),
  ];

  for (const file of files) {
    if (!/\.(ts|tsx|js|mjs|cjs)$/.test(file)) continue;
    const text = await readFile(file, 'utf8');
    assert.doesNotMatch(
      text,
      /Panvas-AI|@panvas\/ai-module/,
      `Reverse Pro import leak found in ${path.relative(root, file)}`,
    );
  }
});

test('OSS Core has zero moved Pro feature source files or OneNote WASM assets', () => {
  const root = path.resolve(import.meta.dirname, '..');
  const removedPaths = [
    'tools/onenote-wasm',
    'public/wasm/panvas-onenote.wasm',
    'src/services/import/oneNoteTypes.ts',
    'src/services/import/oneNoteWasmBridge.ts',
    'src/services/import/oneNoteImporter.ts',
    'src/components/import/ImportOneNoteModal.tsx',
    'src/components/import/OneNoteImportHost.tsx',
    'src/services/office',
    'src/components/office',
    'src/components/slides',
    'src/services/pdf/pdfToNotebookConverter.ts',
    'src/components/pdf/ConvertPdfToNotebookModal.tsx',
    'src/lib/flashcardsSm2.ts',
    'src/lib/flashcardsDb.ts',
    'src/services/flashcardsService.ts',
    'src/components/flashcards',
    'src/lib/videoUtils.ts',
    'src/lib/videoDb.ts',
    'src/services/videoService.ts',
    'src/components/video',
  ];

  for (const rel of removedPaths) {
    assert.equal(
      existsSync(path.join(root, rel)),
      false,
      `Removed Pro path should not exist in OSS Core: ${rel}`,
    );
  }
});

test('src/ai/*.{ts,tsx} contract stays strictly <= 5,120 B combined gzip', async () => {
  const aiDir = path.resolve(import.meta.dirname, '../src/ai');
  const entries = (await readdir(aiDir)).filter((name) => /\.(ts|tsx)$/.test(name)).sort();
  const buffers = await Promise.all(
    entries.map((name) => readFile(path.join(aiDir, name))),
  );
  const totalGzip = gzipSync(Buffer.concat(buffers)).byteLength;
  assert.ok(totalGzip <= 5_120, `src/ai combined gzip (${totalGzip} B) exceeded 5,120 B cap`);
});

test('proExtensionRegistry degrades cleanly when empty in OSS-only builds and unregisters properly', () => {
  assert.equal(getProFeaturesExtension(), null);
  assert.equal(getProAccountExtension(), null);
  assert.equal(hasProFeature('word'), false);
  assert.equal(hasProFeature('slides'), false);
  assert.equal(hasProFeature('onenote'), false);
  assert.equal(hasProFeature('flashcards'), false);
  assert.equal(hasProFeature('video'), false);
  assert.equal(hasProFeature('pdf-convert'), false);

  const Stub = () => null;
  const disposeFeatures = registerProFeaturesExtension({
    features: ['word', 'flashcards'],
    DocxWorkspaceComponent: Stub,
    PptxWorkspaceComponent: Stub,
    FlashcardsDashboardComponent: Stub,
    VideoLibraryViewComponent: Stub,
    SplitVideoPlayerComponent: Stub,
    ConvertPdfToNotebookModalComponent: Stub,
    GlobalProHostsComponent: Stub,
    listWordDocs: async () => [],
    listSlideDecks: async () => [],
    getWordDocSummary: async () => null,
    getSlideDeckSummary: async () => null,
    subscribeWordDocs: () => () => {},
    subscribeSlideDecks: () => () => {},
    renameWordDoc: async () => {},
    renameSlideDeck: async () => {},
    moveWordDocLocation: async () => {},
    moveSlideDeckLocation: async () => {},
    togglePinWordDoc: async () => {},
    togglePinSlideDeck: async () => {},
    softDeleteWordDoc: async () => {},
    exportWordDocById: async () => {},
    softDeleteOfficeByHierarchy: async () => {},
    getDueFlashcardCount: async () => 0,
    subscribeFlashcards: () => () => {},
    listSplitExternalItems: async () => ({ wordDocs: [], slideDecks: [], videos: [] }),
  });

  const disposeAccount = registerProAccountExtension({
    AccountPlanSectionComponent: Stub,
    SidebarAccountChipComponent: Stub,
    LifecycleHostComponent: Stub,
    openUpgradeModal: () => {},
  });

  assert.equal(hasProFeature('word'), true);
  assert.equal(hasProFeature('flashcards'), true);
  assert.equal(hasProFeature('video'), false);
  assert.ok(getProAccountExtension());

  disposeFeatures();
  disposeAccount();
  assert.equal(getProFeaturesExtension(), null);
  assert.equal(getProAccountExtension(), null);
});

test('PdfImportHost retains Free panvas:import-pdf-file support in Core without Pro Office deps', async () => {
  const root = path.resolve(import.meta.dirname, '..');
  const [pdfImportSrc, appSrc] = await Promise.all([
    readFile(path.join(root, 'src/components/pdf/PdfImportHost.tsx'), 'utf8'),
    readFile(path.join(root, 'src/app/App.tsx'), 'utf8'),
  ]);
  assert.match(pdfImportSrc, /panvas:import-pdf-file/);
  assert.match(pdfImportSrc, /validatePdfImport/);
  assert.doesNotMatch(pdfImportSrc, /docxCodec|pptxCodec|wordDocDb|slideDeckDb/);
  assert.match(appSrc, /<PdfImportHost\s*\/>/);
});

test('Electron secureStore IPC is lazy-loaded in main.ts and exposed in preload.ts', async () => {
  const root = path.resolve(import.meta.dirname, '..');
  const [mainSrc, preloadSrc, secureStoreSrc] = await Promise.all([
    readFile(path.join(root, 'electron/main.ts'), 'utf8'),
    readFile(path.join(root, 'electron/preload.ts'), 'utf8'),
    readFile(path.join(root, 'electron/ipc/secure-store.ts'), 'utf8'),
  ]);
  assert.match(mainSrc, /import\(['"]\.\/ipc\/secure-store\.js['"]\)/);
  assert.match(mainSrc, /ipcMain\.handle\('secureStore:get'/);
  assert.match(mainSrc, /ipcMain\.handle\('secureStore:set'/);
  assert.match(mainSrc, /ipcMain\.handle\('secureStore:delete'/);
  assert.match(preloadSrc, /secureStore:\s*\{/);
  assert.match(secureStoreSrc, /safeStorage/);
});
