import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';

function readSource(relativePath: string): Promise<string> {
  return readFile(new URL(relativePath, import.meta.url), 'utf8');
}

function setupBrowserGlobalsForTest() {
  const storage = new Map<string, string>();
  const localStorageStub = {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => { storage.set(k, String(v)); },
    removeItem: (k: string) => { storage.delete(k); },
    clear: () => { storage.clear(); },
    key: (i: number) => Array.from(storage.keys())[i] ?? null,
    get length() { return storage.size; },
  } as unknown as Storage;

  const createdCanvases: Array<{ width: number; height: number; zeroedAfterEncode: boolean }> = [];

  (globalThis as any).localStorage = localStorageStub;
  (globalThis as any).window = {
    devicePixelRatio: 1,
    localStorage: localStorageStub,
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  };
  (globalThis as any).document = {
    documentElement: { style: {} },
    createElement: (tag: string) => {
      if (tag !== 'canvas') {
        return { style: {}, setAttribute() {}, getAttribute() { return null; }, appendChild() {}, remove() {}, classList: { add() {}, remove() {} } };
      }
      const record = { width: 0, height: 0, zeroedAfterEncode: false };
      createdCanvases.push(record);
      const canvasObj: any = {
        get width() { return record.width; },
        set width(v: number) {
          record.width = v;
          if (v === 0 && record.height === 0) record.zeroedAfterEncode = true;
        },
        get height() { return record.height; },
        set height(v: number) {
          record.height = v;
          if (v === 0 && record.width === 0) record.zeroedAfterEncode = true;
        },
        style: {},
        getContext: () => ({
          fillStyle: '',
          fillRect() {},
          drawImage() {},
        }),
        toDataURL: (mime: string) => {
          assert.ok(record.width > 0 && record.width <= 320, `thumbnail width ${record.width} must be <= 320`);
          assert.ok(record.height > 0 && record.height <= 440, `thumbnail height ${record.height} must be <= 440`);
          return mime === 'image/webp'
            ? `data:image/webp;base64,thumb_${record.width}x${record.height}`
            : `data:image/jpeg;base64,thumb_${record.width}x${record.height}`;
        },
      };
      return canvasObj;
    },
  };

  return { createdCanvases };
}

const metrics = {
  activeRenders: 0,
  maxConcurrentRenders: 0,
  renderCalls: 0,
  cleanupCalls: 0,
  destroyCalls: 0,
  delayMs: 20,
  getDelayMs() { return this.delayMs; },
  setDelayMs(ms: number) { this.delayMs = ms; },
};
(globalThis as any).__TEST_PDFJS_METRICS__ = metrics;

let sharedServerPromise: Promise<ViteDevServer> | null = null;

function getTestServer(): Promise<ViteDevServer> {
  if (sharedServerPromise) return sharedServerPromise;
  sharedServerPromise = createServer({
    configFile: false,
    root: process.cwd(),
    logLevel: 'silent',
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, watch: null, ws: false, hmr: false },
    resolve: { alias: { '@': path.resolve('src') } },
    ssr: {
      noExternal: ['pdfjs-dist', '@supabase/supabase-js', 'dompurify'],
    },
    plugins: [
      {
        name: 'test-pdf-stubs',
        enforce: 'pre',
        resolveId(id) {
          const normalized = id.replaceAll('\\', '/');
          if (normalized === 'pdfjs-dist' || normalized.endsWith('/pdfjs-dist')) return '\0mock-pdfjs-dist';
          if (normalized.includes('pdf.worker.min.mjs?url')) return '\0mock-pdf-worker';
          if (normalized === 'dompurify') return '\0mock-dompurify';
          if (normalized.includes('supabase/client') || normalized === '@supabase/supabase-js') return '\0mock-supabase';
          if (normalized.includes('useEngineState')) return '\0mock-engine-state';
          return null;
        },
        load(id) {
          if (id === '\0mock-engine-state') {
            return 'export function useToolState(engine) { return engine?.tools?.getState ? engine.tools.getState() : { mode: "hand" }; }';
          }
          if (id === '\0mock-pdf-worker') return 'export default "mock-worker-url";';
          if (id === '\0mock-dompurify') {
            return 'const p = () => ({ addHook: () => {}, sanitize: (s) => s, isSupported: true }); p.addHook = () => {}; p.sanitize = (s) => s; p.isSupported = true; export default p;';
          }
          if (id === '\0mock-supabase') {
            return 'export const supabase = { auth: { getSession: async () => ({ data: { session: null }, error: null }), onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }) } }; export const isSupabaseConfigured = false; export const supabaseConfigError = null; export const createClient = () => supabase; export default supabase;';
          }
          if (id === '\0mock-pdfjs-dist') {
            return `
              export const GlobalWorkerOptions = { workerSrc: '' };
              export class TextLayer { constructor() {} async render() {} cancel() {} }
              export function getDocument({ data }) {
                const m = globalThis.__TEST_PDFJS_METRICS__;
                if (data && data[0] === 0xff) {
                  return { destroyed: false, destroy: async () => {}, promise: Promise.reject(new Error('Corrupt PDF')) };
                }
                const doc = {
                  numPages: 3,
                  async getPage(pageNumber) {
                    if (pageNumber !== 1) throw new Error('Only page 1 may be rendered for cover thumbnails');
                    return {
                      getViewport({ scale }) {
                        return { width: 600 * scale, height: 800 * scale };
                      },
                      render() {
                        m.activeRenders += 1;
                        m.renderCalls += 1;
                        if (m.activeRenders > m.maxConcurrentRenders) m.maxConcurrentRenders = m.activeRenders;
                        const promise = new Promise((resolve) => setTimeout(resolve, m.getDelayMs())).finally(() => {
                          m.activeRenders -= 1;
                        });
                        return { promise, cancel() {} };
                      },
                      cleanup() { m.cleanupCalls += 1; },
                    };
                  },
                  async destroy() { m.destroyCalls += 1; },
                };
                return { destroyed: false, destroy: async () => { m.destroyCalls += 1; }, promise: Promise.resolve(doc) };
              }
            `;
          }
          return null;
        },
      },
    ],
  });
  return sharedServerPromise;
}

test.after(async () => {
  delete (globalThis as any).__TEST_PDFJS_METRICS__;
  if (sharedServerPromise) {
    const server = await sharedServerPromise;
    await server.close();
  }
});

test('computeThumbnailDimensions targets 260px width and caps strictly within 320x440', async () => {
  const server = await getTestServer();
  const mod = await server.ssrLoadModule('/src/services/pdf/pdfCoverThumbnail.ts');
  const standard = mod.computeThumbnailDimensions(612, 792);
  assert.deepEqual(standard, {
    scale: 260 / 612,
    width: 260,
    height: Math.round((792 * 260) / 612),
  });

  const ultraTall = mod.computeThumbnailDimensions(200, 1000);
  assert.ok(ultraTall);
  assert.ok(ultraTall.width <= 320 && ultraTall.height <= 440);
  assert.equal(ultraTall.height, 440);

  const landscape = mod.computeThumbnailDimensions(1600, 900);
  assert.ok(landscape);
  assert.equal(landscape.width, 260);
  assert.ok(landscape.height <= 440);

  assert.equal(mod.computeThumbnailDimensions(0, 500), null);
  assert.equal(mod.computeThumbnailDimensions(500, -1), null);
  assert.equal(mod.computeThumbnailDimensions(Number.NaN, 500), null);
});

test('Contract A enforces max-2 concurrency, deduplication, max-40 LRU, canvas/doc teardown, eviction, and silent error handling', async () => {
  const { createdCanvases } = setupBrowserGlobalsForTest();
  const server = await getTestServer();
  const repoMod = await server.ssrLoadModule('/src/repositories/CanvasRepository.ts');
  const thumbMod = await server.ssrLoadModule('/src/services/pdf/pdfCoverThumbnail.ts');

  const pdfBytesById = new Map<string, ArrayBuffer>();
  const validBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46]).buffer; // %PDF
  const corruptBytes = new Uint8Array([0xff, 0x00, 0x01, 0x02]).buffer;

  for (let i = 1; i <= 45; i += 1) {
    pdfBytesById.set(`pdf-${i}`, validBytes);
  }
  pdfBytesById.set('pdf-corrupt', corruptBytes);

  let repoGetCalls = 0;
  const origGetPdf = repoMod.canvasRepository.getPdf.bind(repoMod.canvasRepository);
  repoMod.canvasRepository.getPdf = async (_userId: string | null, id: string) => {
    repoGetCalls += 1;
    const data = pdfBytesById.get(id);
    if (!data) return undefined;
    return { id, canvasFileId: 'c1', fileName: `${id}.pdf`, data, createdAt: 1, userId: '' };
  };

  const loggedErrors: unknown[][] = [];
  const origConsoleError = console.error;
  console.error = (...args: unknown[]) => { loggedErrors.push(args); };

  try {
    // 1. Missing & corrupt PDFs return null cleanly with zero console errors
    assert.equal(await thumbMod.getPdfCoverThumbnail('pdf-missing'), null);
    assert.equal(await thumbMod.getPdfCoverThumbnail('pdf-corrupt'), null);
    assert.equal(loggedErrors.length, 0, 'Missing/corrupt PDFs must log zero console errors');

    // 2. In-flight deduplication: 4 concurrent calls for the same ID share 1 render
    metrics.setDelayMs(25);
    const dupResults = await Promise.all([
      thumbMod.getPdfCoverThumbnail('pdf-1'),
      thumbMod.getPdfCoverThumbnail('pdf-1'),
      thumbMod.getPdfCoverThumbnail('pdf-1'),
      thumbMod.getPdfCoverThumbnail('pdf-1'),
    ]);
    assert.equal(dupResults[0], 'data:image/webp;base64,thumb_260x347');
    assert.ok(dupResults.every(v => v === dupResults[0]));
    assert.equal(metrics.renderCalls, 1, 'In-flight requests must deduplicate to 1 render');

    // 3. Concurrency cap: 6 distinct parallel requests never exceed 2 concurrent PDF.js renders
    await Promise.all([
      thumbMod.getPdfCoverThumbnail('pdf-2'),
      thumbMod.getPdfCoverThumbnail('pdf-3'),
      thumbMod.getPdfCoverThumbnail('pdf-4'),
      thumbMod.getPdfCoverThumbnail('pdf-5'),
      thumbMod.getPdfCoverThumbnail('pdf-6'),
      thumbMod.getPdfCoverThumbnail('pdf-7'),
    ]);
    assert.ok(metrics.maxConcurrentRenders <= 2, `Max concurrent renders ${metrics.maxConcurrentRenders} must be <= 2`);
    assert.equal(metrics.maxConcurrentRenders, 2, 'Semaphore should saturate at 2 concurrent renders');

    // 4. Always tears down canvas + page + pdfDoc in finally
    assert.ok(createdCanvases.length >= 7);
    assert.ok(createdCanvases.every(c => c.width === 0 && c.height === 0 && c.zeroedAfterEncode));
    assert.equal(metrics.cleanupCalls, metrics.renderCalls);
    assert.equal(metrics.destroyCalls, metrics.renderCalls);

    // 5. Bounded memory LRU (max 40): render pdf-8..pdf-45 (total 45 items > 40)
    metrics.setDelayMs(1);
    for (let i = 8; i <= 45; i += 1) {
      await thumbMod.getPdfCoverThumbnail(`pdf-${i}`);
    }
    const rendersBeforeCacheHit = metrics.renderCalls;
    // pdf-45 is MRU -> hits memory cache without re-render
    await thumbMod.getPdfCoverThumbnail('pdf-45');
    assert.equal(metrics.renderCalls, rendersBeforeCacheHit, 'MRU entry must hit memory cache');
    // pdf-2 was among oldest 5 (1..5 evicted when 41..45 inserted) -> must re-render
    await thumbMod.getPdfCoverThumbnail('pdf-2');
    assert.equal(metrics.renderCalls, rendersBeforeCacheHit + 1, 'Evicted LRU entry beyond 40 must re-fetch');

    // 6. evictPdfCoverThumbnail clears cached entry
    const rendersBeforeEvict = metrics.renderCalls;
    await thumbMod.evictPdfCoverThumbnail('pdf-45');
    await thumbMod.getPdfCoverThumbnail('pdf-45');
    assert.equal(metrics.renderCalls, rendersBeforeEvict + 1, 'Evicted thumbnail must re-render on next request');
    assert.ok(repoGetCalls >= 45);
  } finally {
    console.error = origConsoleError;
    repoMod.canvasRepository.getPdf = origGetPdf;
  }
});

test('BottomNavigation renders page-jump, Prev/Next, zoom controls, Fit width, Fit page, Hand, Bookmark, and Export', async () => {
  setupBrowserGlobalsForTest();

  const server = await getTestServer();
  const { BottomNavigation } = await server.ssrLoadModule('/src/components/pdf/PdfWorkspace.tsx');
  const mockEngine = {
    tools: {
      getState: () => ({ mode: 'hand' }),
      subscribe: () => () => {},
      setMode() {},
    },
    history: {
      push() {},
      pushExecuted() {},
    },
  };

  const html = renderToStaticMarkup(
    React.createElement(BottomNavigation, {
      page: 3,
      totalPages: 35,
      onPageChange: () => {},
      engine: mockEngine,
      zoom: 1.25,
      onZoom: () => {},
      onFitWidth: () => {},
      onFitPage: () => {},
      onExport: () => {},
      isExporting: false,
      documentId: 'doc-1',
      currentPage: 3,
      onCollapse: () => {},
    }),
  );

  assert.match(html, /aria-label="Previous page"/);
  assert.match(html, /aria-label="Jump to page"/);
  assert.match(html, /value="3"/);
  assert.match(html, /\/ 35/);
  assert.match(html, /aria-label="Next page"/);
  assert.match(html, /aria-label="Zoom out"/);
  assert.match(html, /aria-label="Reset zoom to 100%"/);
  assert.match(html, /125%/);
  assert.match(html, /aria-label="Zoom in"/);
  assert.match(html, /aria-label="Fit PDF width"/);
  assert.match(html, /aria-label="Fit PDF page"/);
  assert.match(html, /aria-label="Pan Tool"/);
  assert.match(html, /aria-pressed="true"/);
  assert.match(html, /data-testid="pdf-bookmark-toggle-button"/);
  assert.match(html, /data-testid="pdf-bottom-tools-button"/);
  assert.match(html, /aria-label="PDF document tools"/);
  assert.match(html, /aria-label="Collapse PDF controls"/);
  assert.doesNotMatch(html, /pdf-footer-fullscreen-button/);

  // Sheet variant (mobile Controls sheet) exposes Export and workflow actions directly
  const sheetHtml = renderToStaticMarkup(
    React.createElement(BottomNavigation, {
      page: 3,
      totalPages: 35,
      onPageChange: () => {},
      engine: mockEngine,
      zoom: 1.25,
      onZoom: () => {},
      onFitWidth: () => {},
      onFitPage: () => {},
      onExport: () => {},
      isExporting: false,
      documentId: 'doc-1',
      currentPage: 3,
      variant: 'sheet',
    }),
  );
  assert.match(sheetHtml, /aria-label="Export annotated PDF"/);
});

test('useLayoutStore keeps toolbar expanded in fullscreen and reference-counts surface exit pills', async () => {
  setupBrowserGlobalsForTest();
  const server = await getTestServer();
  const { useLayoutStore } = await server.ssrLoadModule('/src/stores/layoutStore.ts');

  useLayoutStore.getState().setToolbarCollapsed(false);
  useLayoutStore.getState().enterFocusFullscreen();
  assert.equal(useLayoutStore.getState().notebookModeLevel, 2);
  assert.equal(useLayoutStore.getState().isToolbarCollapsed, false);

  const releaseA = useLayoutStore.getState().registerSurfaceFullscreenExit();
  assert.equal(useLayoutStore.getState().surfaceFullscreenExitCount, 1);
  const releaseB = useLayoutStore.getState().registerSurfaceFullscreenExit();
  assert.equal(useLayoutStore.getState().surfaceFullscreenExitCount, 2);
  releaseA();
  assert.equal(useLayoutStore.getState().surfaceFullscreenExitCount, 1);
  releaseB();
  assert.equal(useLayoutStore.getState().surfaceFullscreenExitCount, 0);

  useLayoutStore.getState().exitWorkspaceFullscreen();
  assert.equal(useLayoutStore.getState().notebookModeLevel, 0);
});

test('PdfThumbnailSidebar renders Thumbnails/Outline tabs, bookmarked filter, and active page state', async () => {
  setupBrowserGlobalsForTest();
  const server = await getTestServer();
  const { PdfThumbnailSidebar } = await server.ssrLoadModule('/src/components/pdf/PdfThumbnailSidebar.tsx');
  const { useBookmarkStore } = await server.ssrLoadModule('/src/stores/bookmarkStore.ts');

  await useBookmarkStore.getState().clearBookmarks();
  await useBookmarkStore.getState().addBookmark('doc-sidebar', 2, 'pdf', 2, 'Page 2');

  const html = renderToStaticMarkup(
    React.createElement(PdfThumbnailSidebar, {
      pdfDocument: null,
      numPages: 3,
      currentPage: 2,
      onPageChange: () => {},
      isSidebarOpen: true,
      setIsSidebarOpen: () => {},
      engine: { tools: { getState: () => ({ mode: 'hand' }), subscribe: () => () => {} } },
      documentId: 'doc-sidebar',
    }),
  );

  assert.match(html, /Thumbnails/);
  assert.match(html, /Outline/);
  assert.match(html, /aria-label="Filter bookmarked pages"/);
  assert.match(html, /data-testid="thumbnail-bookmark-2"/);
  assert.match(html, /bg-panvas-bg-active/);
  assert.match(html, /Page 1/);
  assert.match(html, /Page 2/);
  assert.match(html, /Page 3/);
});

test('PdfWorkspace removes overlapping bottom floating pill and uses docked non-overlapping footer + calm CSS', async () => {
  const [workspaceSrc, sidebarSrc, pageRendererSrc, readerCss] = await Promise.all([
    readSource('../src/components/pdf/PdfWorkspace.tsx'),
    readSource('../src/components/pdf/PdfThumbnailSidebar.tsx'),
    readSource('../src/components/pdf/PdfPageRenderer.tsx'),
    readSource('../src/styles/pdf-reader.css'),
  ]);

  // Overlapping bottom pill eliminated
  assert.doesNotMatch(workspaceSrc, /bottom-3 left-1\/2/);
  assert.doesNotMatch(workspaceSrc, /absolute inset-0 overflow-auto px-8 pb-28/);

  // Calm docked non-overlapping footer bar below scroll stage
  assert.match(workspaceSrc, /import '@\/styles\/pdf-reader\.css';/);
  assert.match(workspaceSrc, /className="panvas-pdf-stage"/);
  assert.match(workspaceSrc, /className=\{`panvas-pdf-footer/);
  assert.match(workspaceSrc, /showDesktopFooter = !useToolDock && workspaceViewMode !== 'present' && notebookModeLevel !== 2/);

  // Compact viewport thumbnail drawer: header toggle, tap-outside backdrop, Escape close
  assert.match(workspaceSrc, /className="panvas-pdf-sidebar-backdrop"/);
  assert.match(workspaceSrc, /useToolDock && isSidebarOpen/);
  assert.match(workspaceSrc, /aria-label="PDF pages"/);

  // Smooth GPU sidebar slide + reduced-motion + calm Dark/Ink tokens in pdf-reader.css
  assert.match(readerCss, /\.panvas-pdf-sidebar[\s\S]*220ms cubic-bezier\(0\.23, 1, 0\.32, 1\)/);
  assert.match(readerCss, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(readerCss, /\.dark \.panvas-pdf-page-card/);
  assert.match(readerCss, /\.theme-ink \.panvas-pdf-footer/);
  assert.match(readerCss, /\.panvas-pdf-footer\s*\{[\s\S]*height:\s*40px;/);

  // Dead placeholder buttons removed from PdfThumbnailSidebar
  assert.doesNotMatch(sidebarSrc, /Grid thumbnails/);
  assert.match(sidebarSrc, /Filter bookmarked pages/);

  // Wave 1 virtualization & canvas backing-store teardown preserved
  assert.match(workspaceSrc, /resolvePdfResidentRadius/);
  assert.match(workspaceSrc, /LazyPdfPageContent/);
  assert.match(pageRendererSrc, /canvas\.width = 0;\s*\n\s*canvas\.height = 0;/);
  assert.match(pageRendererSrc, /loadedPage\?\.cleanup\?\.\(\)/);
});

test('Split View PDF+Notebook -> promote secondary fullscreen -> Exit Fullscreen restores Split View with zero errors', async () => {
  setupBrowserGlobalsForTest();
  const prevLocation = (globalThis as { location?: unknown }).location;
  (globalThis as { location?: unknown }).location = { pathname: '/app', search: '', hash: '' };
  try {
    const server = await getTestServer();
    const [{ useLayoutStore }, { NotebookWorkspaceControls }, { isAnyWorkspaceFullscreen }] = await Promise.all([
      server.ssrLoadModule('/src/stores/layoutStore.ts'),
      server.ssrLoadModule('/src/components/notebook/NotebookWorkspaceControls.tsx'),
      server.ssrLoadModule('/src/lib/splitScreenState.ts'),
    ]);

    // 1. Start in PDF (primary) + Notebook (secondary) vertical split at 0.42 ratio
    useLayoutStore.setState({
      notebookModeLevel: 0,
      workspaceViewMode: 'edit',
      paneLayout: 'vertical-split',
      splitRatio: 0.42,
      secondaryTarget: { kind: 'notebook-page', id: 'nb-page-81', title: '81. Search in Rotated Sorted Array II' },
      secondaryPageId: 'nb-page-81',
      hasExplicitReferenceSelection: true,
      splitFullscreenSnapshot: null,
      isBrowserFullscreen: false,
    });

    assert.equal(isAnyWorkspaceFullscreen(useLayoutStore.getState()), false);
    const beforeHtml = renderToStaticMarkup(
      React.createElement(NotebookWorkspaceControls, { focusOnly: true, embedded: true }),
    );
    assert.match(beforeHtml, /Enter Full Page View/);

    // 2. Promote secondary notebook page to fullscreen
    const snapshot = useLayoutStore.getState().maximizeSecondaryToFullscreen({
      primaryPageId: 'pdf-resume-2',
      primaryCanvasId: null,
      primaryRoute: '/app',
    });
    assert.ok(snapshot, 'split fullscreen snapshot should be captured');
    assert.equal(useLayoutStore.getState().notebookModeLevel, 2);
    assert.equal(useLayoutStore.getState().paneLayout, 'single');
    assert.equal(isAnyWorkspaceFullscreen(useLayoutStore.getState()), true);

    // 3. Exit fullscreen and verify exact Split View restoration
    const restored = useLayoutStore.getState().exitWorkspaceFullscreen();
    assert.equal(restored?.primaryPageId, 'pdf-resume-2');
    assert.equal(useLayoutStore.getState().notebookModeLevel, 0);
    assert.equal(useLayoutStore.getState().paneLayout, 'vertical-split');
    assert.equal(useLayoutStore.getState().splitRatio, 0.42);
    assert.equal(useLayoutStore.getState().secondaryTarget?.id, 'nb-page-81');
    assert.equal(useLayoutStore.getState().splitFullscreenSnapshot, null);
    assert.equal(isAnyWorkspaceFullscreen(useLayoutStore.getState()), false);
  } finally {
    if (prevLocation === undefined) delete (globalThis as { location?: unknown }).location;
    else (globalThis as { location?: unknown }).location = prevLocation;
  }
});

test('PdfWorkspace maintains identical React hook order across loading -> loaded PDF transitions in OSS Free, Registered Expired, and Split View modes', async () => {
  setupBrowserGlobalsForTest();
  const prevLocation = (globalThis as { location?: unknown }).location;
  (globalThis as { location?: unknown }).location = { pathname: '/app', search: '', hash: '' };
  (globalThis as any).window.location = (globalThis as { location?: unknown }).location;
  (globalThis as any).window.addEventListener = () => {};
  (globalThis as any).window.removeEventListener = () => {};
  (globalThis as any).document.addEventListener = () => {};
  (globalThis as any).document.removeEventListener = () => {};
  (globalThis as any).document.body = { appendChild() {}, removeChild() {} };
  (globalThis as any).ResizeObserver = class {
    observe() {}
    disconnect() {}
  };

  let mockPdfState: {
    pdfDocument: any;
    numPages: number;
    isLoading: boolean;
    error: Error | null;
  } = {
    pdfDocument: null,
    numPages: 0,
    isLoading: true,
    error: null,
  };
  (globalThis as any).__TEST_USE_PDF_DOC__ = () => mockPdfState;

  const pdfServer = await createServer({
    configFile: false,
    root: process.cwd(),
    logLevel: 'silent',
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, watch: null, ws: false, hmr: false },
    resolve: { alias: { '@': path.resolve('src') } },
    ssr: {
      noExternal: ['pdfjs-dist', '@supabase/supabase-js', 'dompurify'],
    },
    plugins: [
      {
        name: 'test-pdf-workspace-stubs',
        enforce: 'pre',
        resolveId(id) {
          const normalized = id.replaceAll('\\', '/');
          if (normalized === 'pdfjs-dist' || normalized.endsWith('/pdfjs-dist')) return '\0mock-pdfjs-dist';
          if (normalized.includes('pdf.worker.min.mjs?url')) return '\0mock-pdf-worker';
          if (normalized === 'dompurify') return '\0mock-dompurify';
          if (normalized.includes('supabase/client') || normalized === '@supabase/supabase-js') return '\0mock-supabase';
          if (normalized.includes('useEngineState')) return '\0mock-engine-state';
          if (normalized.includes('hooks/usePdfDocument')) return '\0mock-use-pdf-document';
          return null;
        },
        load(id) {
          if (id === '\0mock-use-pdf-document') {
            return 'export function usePdfDocument() { return globalThis.__TEST_USE_PDF_DOC__(); }';
          }
          if (id === '\0mock-engine-state') {
            return 'export function useToolState(engine) { return engine?.tools?.getState ? engine.tools.getState() : { mode: "hand", tool: 1, strokeColor: "#111", strokeWidth: 2 }; }';
          }
          if (id === '\0mock-pdf-worker') return 'export default "mock-worker-url";';
          if (id === '\0mock-dompurify') {
            return 'const p = () => ({ addHook: () => {}, sanitize: (s) => s, isSupported: true }); p.addHook = () => {}; p.sanitize = (s) => s; p.isSupported = true; export default p;';
          }
          if (id === '\0mock-supabase') {
            return 'export const supabase = { auth: { getSession: async () => ({ data: { session: null }, error: null }), onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }) } }; export const isSupabaseConfigured = false; export const supabaseConfigError = null; export const createClient = () => supabase; export default supabase;';
          }
          if (id === '\0mock-pdfjs-dist') {
            return 'export const GlobalWorkerOptions = { workerSrc: "" }; export class TextLayer { constructor() {} async render() {} cancel() {} } export function getDocument() { return { destroyed: false, destroy: async () => {}, promise: Promise.resolve({ numPages: 0 }) }; }';
          }
          return null;
        },
      },
    ],
  });

  try {
    const {
      PdfWorkspace,
    } = await pdfServer.ssrLoadModule('/src/components/pdf/PdfWorkspace.tsx');
    const [
      registryMod,
      { useLayoutStore },
      { ViewportErrorFallback },
    ] = await Promise.all([
      pdfServer.ssrLoadModule('/src/lib/proExtensionRegistry.ts'),
      pdfServer.ssrLoadModule('/src/stores/layoutStore.ts'),
      pdfServer.ssrLoadModule('/src/components/ui/ErrorBoundary.tsx'),
    ]);

    // Verify referential stability of getProExtensionSnapshot (no React #185 loop)
    assert.equal(registryMod.getProExtensionSnapshot(), registryMod.getProExtensionSnapshot());

    // Verify ViewportErrorFallback exposes error details in dev
    const errHtml = renderToStaticMarkup(
      React.createElement(ViewportErrorFallback, {
        surface: 'PDF workspace',
        error: new Error('Test boundary message'),
        onRetry: () => {},
      }),
    );
    assert.match(errHtml, /PDF workspace is unavailable/);
    assert.match(errHtml, /Test boundary message/);

    const samplePdfPage = {
      id: 'page-pdf-5',
      notebookId: 'nb-1',
      sectionId: 'sec-1',
      title: 'college_resume (2).pdf',
      type: 'pdf' as const,
      pdfDataId: 'pdf-blob-5',
      order: 5,
      createdAt: 1,
      updatedAt: 1,
    };

    const { createRequire } = await import('node:module');
    const cjsReact = createRequire(import.meta.url)('react');
    const reactInternals =
      cjsReact.__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED
      ?? (React as any).__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED;
    const captureHookSequence = (renderFn: () => unknown) => {
      const hookLog: string[] = [];
      let stateIdx = 0;
      const states: unknown[] = [];
      const refIdx = 0;
      const prevDispatcher = reactInternals?.ReactCurrentDispatcher?.current;
      const hookDispatcher = {
        useState: (init: any) => {
          hookLog.push('useState');
          const idx = stateIdx++;
          if (!(idx in states)) states[idx] = typeof init === 'function' ? init() : init;
          return [states[idx], () => {}];
        },
        useReducer: (_r: any, init: any) => {
          hookLog.push('useReducer');
          return [init, () => {}];
        },
        useEffect: () => {
          hookLog.push('useEffect');
        },
        useLayoutEffect: () => {
          hookLog.push('useLayoutEffect');
        },
        useCallback: (fn: any) => {
          hookLog.push('useCallback');
          return fn;
        },
        useMemo: (fn: any) => {
          hookLog.push('useMemo');
          return fn();
        },
        useRef: (init: any) => {
          hookLog.push(`useRef:${refIdx}`);
          return { current: init };
        },
        useContext: (ctx: any) => {
          hookLog.push('useContext');
          return ctx?._currentValue;
        },
        useId: () => {
          hookLog.push('useId');
          return ':r0:';
        },
        useDebugValue: () => {},
        useSyncExternalStore: (_sub: any, getSnap: any) => {
          hookLog.push('useSyncExternalStore');
          return getSnap();
        },
        useTransition: () => {
          hookLog.push('useTransition');
          return [false, (fn: any) => fn()];
        },
        useDeferredValue: (v: any) => {
          hookLog.push('useDeferredValue');
          return v;
        },
        useInsertionEffect: () => {
          hookLog.push('useInsertionEffect');
        },
      };
      if (reactInternals?.ReactCurrentDispatcher) {
        reactInternals.ReactCurrentDispatcher.current = hookDispatcher;
      }
      try {
        renderFn();
      } finally {
        if (reactInternals?.ReactCurrentDispatcher) {
          reactInternals.ReactCurrentDispatcher.current = prevDispatcher;
        }
      }
      return hookLog;
    };

    const mockLoadedDoc = {
      numPages: 2,
      getOutline: async () => null,
      getPage: async () => ({
        getViewport: ({ scale }: { scale: number }) => ({ width: 612 * scale, height: 792 * scale }),
        getAnnotations: async () => [],
        cleanup: () => {},
      }),
    };

    // 1. Unregistered OSS Free mode: loading -> loaded render & hook invariance
    registryMod.registerProFeaturesExtension(null);
    useLayoutStore.setState({ paneLayout: 'single' });
    mockPdfState = { pdfDocument: null, numPages: 0, isLoading: true, error: null };
    const loadingFreeMarkup = renderToStaticMarkup(React.createElement(PdfWorkspace, { page: samplePdfPage }));
    assert.match(loadingFreeMarkup, /Loading PDF\.\.\./);
    const loadingFreeHooks = captureHookSequence(() => PdfWorkspace({ page: samplePdfPage }));

    mockPdfState = { pdfDocument: mockLoadedDoc, numPages: 2, isLoading: false, error: null };
    const loadedFreeMarkup = renderToStaticMarkup(React.createElement(PdfWorkspace, { page: samplePdfPage }));
    assert.match(loadedFreeMarkup, /panvas-pdf-workspace/);
    assert.doesNotMatch(loadedFreeMarkup, /Convert to Notebook/);
    const loadedFreeHooks = captureHookSequence(() => PdfWorkspace({ page: samplePdfPage }));
    assert.deepEqual(
      loadedFreeHooks,
      loadingFreeHooks,
      'PdfWorkspace hook sequence MUST stay identical from loading -> loaded (no React #310)',
    );

    // 2. Registered Pro Extension (Expired / Split View mode): loading -> loaded render & hook invariance
    const Stub = () => null;
    const dispose = registryMod.registerProFeaturesExtension({
      features: ['word', 'pdf-convert'],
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
    try {
      useLayoutStore.setState({ paneLayout: 'vertical-split', splitRatio: 0.5 });
      mockPdfState = { pdfDocument: null, numPages: 0, isLoading: true, error: null };
      const loadingSplitHooks = captureHookSequence(() => PdfWorkspace({ page: samplePdfPage }));

      mockPdfState = { pdfDocument: mockLoadedDoc, numPages: 2, isLoading: false, error: null };
      const loadedSplitMarkup = renderToStaticMarkup(React.createElement(PdfWorkspace, { page: samplePdfPage }));
      assert.match(loadedSplitMarkup, /panvas-pdf-workspace/);
      assert.match(loadedSplitMarkup, /data-testid="pdf-bottom-tools-button"/);
      assert.match(loadedSplitMarkup, /toolsOpen|PDF document tools/);
      const loadedSplitHooks = captureHookSequence(() => PdfWorkspace({ page: samplePdfPage }));
      assert.deepEqual(
        loadedSplitHooks,
        loadingSplitHooks,
        'PdfWorkspace hook sequence MUST stay identical in Split View + Registered Pro mode',
      );
    } finally {
      dispose();
    }
  } finally {
    delete (globalThis as any).__TEST_USE_PDF_DOC__;
    if (prevLocation === undefined) delete (globalThis as { location?: unknown }).location;
    else (globalThis as { location?: unknown }).location = prevLocation;
    await pdfServer.close();
  }
});
