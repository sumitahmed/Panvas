import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFOperator,
  PDFOperatorNames,
  StandardFonts,
  closePath,
  fill,
  lineTo,
  moveTo,
  popGraphicsState,
  pushGraphicsState,
  rectangle,
  rgb,
  setFillingRgbColor,
  setGraphicsState,
  setLineWidth,
  setStrokingRgbColor,
  stroke,
} from 'pdf-lib';
import * as pdfjsLegacy from 'pdfjs-dist/legacy/build/pdf.mjs';
import { createServer } from 'vite';

import {
  applyPdfBinaryPageEdit,
  cloneDrawingDataWithFreshIds,
  planPdfAnnotationRemap,
  remapPdfBookmarkPages,
  rotateDrawingDataCoordinates,
} from '../src/services/pdf/pdfPageEditor.ts';
import { createEmptyDrawingData, type Stroke } from '../src/components/notebook/engine/drawingTypes.ts';

function readSource(relativePath: string): Promise<string> {
  return readFile(new URL(relativePath, import.meta.url), 'utf8');
}
// ============================================================================
// Part 1 & Bug 2: PDF Page Editing — Remap, Content Preservation, Rotate & Blank
// ============================================================================

test('planPdfAnnotationRemap handles reorder, rotate, insert-blank, insert-pdf, duplicate, delete, and last-page guard', () => {
  const reorderPlan = planPdfAnnotationRemap(3, { type: 'reorder', fromIndex: 2, toIndex: 0 }, 3);
  assert.equal(reorderPlan.newPageCount, 3);
  assert.equal(reorderPlan.pageOneChanged, true);
  assert.equal(reorderPlan.nextActivePage, 1);
  assert.deepEqual(reorderPlan.entries.map((e) => e.sourcePageNumber), [3, 1, 2]);
  assert.deepEqual(remapPdfBookmarkPages([1, 3], reorderPlan), [1, 2]);

  const rotatePlan = planPdfAnnotationRemap(3, { type: 'rotate', pageNumber: 2, deltaDegrees: 90 }, 2);
  assert.equal(rotatePlan.pageOneChanged, false);
  assert.equal(rotatePlan.entries[1].rotateDelta, 90);
  assert.equal(rotatePlan.entries[0].rotateDelta, undefined);

  const insertBlankPlan = planPdfAnnotationRemap(2, { type: 'insert-blank', pageNumber: 1, position: 'before' }, 1);
  assert.equal(insertBlankPlan.newPageCount, 3);
  assert.equal(insertBlankPlan.pageOneChanged, true);
  assert.equal(insertBlankPlan.nextActivePage, 1);
  assert.deepEqual(insertBlankPlan.entries.map((e) => e.sourcePageNumber), [null, 1, 2]);

  const insertPdfPlan = planPdfAnnotationRemap(
    3,
    { type: 'insert-pdf', pageNumber: 2, position: 'after', externalBytes: new Uint8Array(), externalPageCount: 2 },
    2,
  );
  assert.equal(insertPdfPlan.newPageCount, 5);
  assert.equal(insertPdfPlan.nextActivePage, 3);
  assert.deepEqual(insertPdfPlan.entries.map((e) => e.sourcePageNumber), [1, 2, null, null, 3]);

  const dupPlan = planPdfAnnotationRemap(3, { type: 'duplicate', pageNumber: 2 }, 2);
  assert.equal(dupPlan.newPageCount, 4);
  assert.equal(dupPlan.nextActivePage, 3);
  assert.deepEqual(
    dupPlan.entries.map((e) => ({ src: e.sourcePageNumber, clone: e.cloneIds })),
    [
      { src: 1, clone: false },
      { src: 2, clone: false },
      { src: 2, clone: true },
      { src: 3, clone: false },
    ],
  );

  const delPlan = planPdfAnnotationRemap(3, { type: 'delete', pageNumber: 2 }, 3);
  assert.equal(delPlan.newPageCount, 2);
  assert.equal(delPlan.nextActivePage, 2);
  assert.deepEqual(delPlan.entries.map((e) => e.sourcePageNumber), [1, 3]);
  assert.deepEqual(delPlan.clearedTrailingPages, [3]);

  assert.throws(
    () => planPdfAnnotationRemap(1, { type: 'delete', pageNumber: 1 }, 1),
    /Cannot delete the last remaining page/i,
  );
});

test('cloneDrawingDataWithFreshIds regenerates independent IDs and rotateDrawingDataCoordinates aligns strokes', () => {
  const drawing = createEmptyDrawingData();
  const stroke: Stroke = {
    id: 'orig-stroke-1',
    type: 'stroke',
    tool: 'pen',
    points: [
      { x: 100, y: 50, pressure: 0.5, t: 0 },
      { x: 200, y: 50, pressure: 0.6, t: 10 },
    ],
    color: '#18181b',
    thickness: 2,
    opacity: 1,
    centerline: 'polyline',
    createdAt: 1,
  };
  drawing.objects = [stroke];

  const cloned = cloneDrawingDataWithFreshIds(drawing);
  assert.equal(cloned.objects?.length, 1);
  assert.notEqual(cloned.objects?.[0].id, 'orig-stroke-1');
  assert.equal(drawing.objects[0].id, 'orig-stroke-1');

  const rotated = rotateDrawingDataCoordinates(drawing, { width: 600, height: 800 }, 90);
  const rotStroke = rotated.objects?.[0] as Stroke;
  assert.equal(rotStroke.points[0].x, 750);
  assert.equal(rotStroke.points[0].y, 100);
  assert.equal(rotStroke.points[1].x, 750);
  assert.equal(rotStroke.points[1].y, 200);
});

test('Bug 2 regression: applyPdfBinaryPageEdit preserves all pages & content streams on rotate & insert-blank (never 1/1 blank) and guards detached buffers', async () => {
  const baseDoc = await PDFDocument.create();
  const p1 = baseDoc.addPage([500, 700]);
  p1.drawText('Page One Content', { x: 40, y: 620 });
  const p2 = baseDoc.addPage([600, 800]);
  p2.drawText('Page Two Content', { x: 40, y: 720 });
  const p3 = baseDoc.addPage([400, 600]);
  p3.drawText('Page Three Content', { x: 40, y: 520 });
  const originalBytes = await baseDoc.save({ useObjectStreams: true });
  const originalLen = originalBytes.byteLength;

  // 1. Rotate page 1 by 90 CW -> MUST keep exact page count 3 AND preserve /Contents streams
  const rotRes = await applyPdfBinaryPageEdit(originalBytes, { type: 'rotate', pageNumber: 1, deltaDegrees: 90 });
  assert.equal(originalBytes.byteLength, originalLen, 'Caller input buffer must never be detached or mutated');
  assert.equal(rotRes.newPageCount, 3);
  assert.deepEqual(rotRes.rotatedPageOldDimensions, { width: 500, height: 700 });
  let inspect = await PDFDocument.load(rotRes.bytes);
  assert.equal(inspect.getPageCount(), 3);
  assert.equal(inspect.getPage(0).getRotation().angle, 90);
  assert.ok(inspect.getPage(0).node.get(PDFName.of('Contents')), 'Rotated page 1 must retain its /Contents stream');
  assert.ok(inspect.getPage(1).node.get(PDFName.of('Contents')), 'Page 2 must retain its /Contents stream');
  assert.ok(inspect.getPage(2).node.get(PDFName.of('Contents')), 'Page 3 must retain its /Contents stream');

  // 2. Insert blank page after page 1 -> MUST produce exact page count 4 with original pages intact
  const blankRes = await applyPdfBinaryPageEdit(rotRes.bytes, { type: 'insert-blank', pageNumber: 1, position: 'after' });
  assert.equal(blankRes.newPageCount, 4);
  inspect = await PDFDocument.load(blankRes.bytes);
  assert.equal(inspect.getPageCount(), 4);
  // Page 1 was rotated 90 CW (visual 700x500), so inserted blank page matches visual orientation
  assert.deepEqual(inspect.getPage(1).getSize(), { width: 700, height: 500 });
  assert.ok(inspect.getPage(0).node.get(PDFName.of('Contents')), 'Page 1 content preserved after insert-blank');
  assert.ok(inspect.getPage(2).node.get(PDFName.of('Contents')), 'Shifted Page 2 content preserved after insert-blank');
  assert.ok(inspect.getPage(3).node.get(PDFName.of('Contents')), 'Shifted Page 3 content preserved after insert-blank');

  // 3. Insert external 2-page PDF, duplicate, reorder, delete
  const extDoc = await PDFDocument.create();
  extDoc.addPage([300, 400]);
  extDoc.addPage([320, 420]);
  const extBytes = await extDoc.save();
  const insertRes = await applyPdfBinaryPageEdit(blankRes.bytes, {
    type: 'insert-pdf',
    pageNumber: 1,
    position: 'before',
    externalBytes: extBytes,
  });
  assert.equal(insertRes.externalPageCount, 2);
  assert.equal(insertRes.newPageCount, 6);

  const dupRes = await applyPdfBinaryPageEdit(insertRes.bytes, { type: 'duplicate', pageNumber: 1 });
  assert.equal(dupRes.newPageCount, 7);

  const reorderRes = await applyPdfBinaryPageEdit(dupRes.bytes, { type: 'reorder', fromIndex: 6, toIndex: 0 });
  assert.equal(reorderRes.newPageCount, 7);

  const delRes = await applyPdfBinaryPageEdit(reorderRes.bytes, { type: 'delete', pageNumber: 1 });
  assert.equal(delRes.newPageCount, 6);

  // 4. Empty/detached buffer throws clearly and single-page PDF refuses delete
  await assert.rejects(
    () => applyPdfBinaryPageEdit(new Uint8Array(0), { type: 'rotate', pageNumber: 1, deltaDegrees: 90 }),
    /empty|unavailable/i,
  );
  const singleDoc = await PDFDocument.create();
  singleDoc.addPage([595, 842]);
  const singleBytes = await singleDoc.save();
  await assert.rejects(
    () => applyPdfBinaryPageEdit(singleBytes, { type: 'delete', pageNumber: 1 }),
    /Cannot delete the last remaining page/i,
  );
});

// ============================================================================
// Part 2 & Bug 1: Convert PDF -> Editable Panvas Notebook (EDT + Zhang-Suen)
// ============================================================================
test('Bug 3 regression: notebookDB & NotebookRepository never query unindexed canvasFiles notebookId/sectionId, and store deleteNotebook/deleteNotebookSection clear active state cleanly', async () => {
  const [notebookDbSrc, notebookRepoSrc, storeSrc, ctxSrc] = await Promise.all([
    readSource('../src/database/notebookDB.ts'),
    readSource('../src/repositories/NotebookRepository.ts'),
    readSource('../src/stores/workspaceStore.ts'),
    readSource('../src/components/ui/ContextMenu.tsx'),
  ]);

  // Zero unindexed Dexie .where('notebookId'|'sectionId') calls on db.canvasFiles
  assert.doesNotMatch(notebookDbSrc, /db\.canvasFiles\.where\(['"](notebookId|sectionId)['"]\)/);
  assert.doesNotMatch(notebookRepoSrc, /db\.canvasFiles\.where\(['"](notebookId|sectionId)['"]\)/);
  assert.match(notebookDbSrc, /db\.canvasFiles\.filter\(canvas => canvas\.notebookId === id\)/);
  assert.match(notebookDbSrc, /db\.canvasFiles\.filter\(canvas => canvas\.sectionId === id\)/);

  // Store deletes clear active notebook/section/page cleanly
  assert.match(storeSrc, /deleteNotebook: async[\s\S]*?activeNotebookSectionId\s*[=:]\s*null[\s\S]*?activePageId\s*[=:]\s*null/);
  assert.match(storeSrc, /deleteNotebookSection: async[\s\S]*?activeNotebookSectionId\s*[=:]\s*null[\s\S]*?activePageId\s*[=:]\s*null/);

  // ContextMenu catches and surfaces any delete error instead of silently swallowing it
  assert.match(ctxSrc, /Could not delete \$\{targetType\}/);

  // Runtime verification: useWorkspaceStore.deleteNotebookSection and deleteNotebook both invoke
  // repository deletes, clear active pointers, and refresh contents without silent no-ops.
  const storeServer = await createServer({
    configFile: false,
    root: process.cwd(),
    logLevel: 'silent',
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, watch: null, ws: false, hmr: false },
    resolve: { alias: { '@': path.resolve('src') } },
    ssr: { noExternal: ['@supabase/supabase-js'] },
    plugins: [
      {
        name: 'test-store-delete-stubs',
        enforce: 'pre',
        resolveId(id) {
          const norm = id.replaceAll('\\', '/');
          if (norm.includes('supabase/client') || norm === '@supabase/supabase-js') return '\0mock-supabase';
          return null;
        },
        load(id) {
          if (id === '\0mock-supabase') return 'export const supabase = { auth: { getSession: async () => ({ data: { session: null }, error: null }), onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }) } }; export const isSupabaseConfigured = false; export const supabaseConfigError = null; export const createClient = () => supabase; export default supabase;';
          return null;
        },
      },
    ],
  });
  try {
    const [{ useWorkspaceStore }, { notebookRepository }] = await Promise.all([
      storeServer.ssrLoadModule('/src/stores/workspaceStore.ts'),
      storeServer.ssrLoadModule('/src/repositories/NotebookRepository.ts'),
    ]);
    const deletedLog: Array<{ kind: string; wsId: string; id: string }> = [];
    const origDelNb = notebookRepository.delete.bind(notebookRepository);
    const origDelSec = notebookRepository.deleteSection.bind(notebookRepository);
    notebookRepository.delete = async (wsId: string, id: string) => {
      deletedLog.push({ kind: 'notebook', wsId, id });
    };
    notebookRepository.deleteSection = async (wsId: string, id: string) => {
      deletedLog.push({ kind: 'section', wsId, id });
    };
    const origLoadWs = useWorkspaceStore.getState().loadWorkspaceContents;
    const origLoadRecent = useWorkspaceStore.getState().loadRecentFiles;
    const origLoadTrash = useWorkspaceStore.getState().loadTrash;
    useWorkspaceStore.setState({
      activeWorkspaceId: 'ws-1',
      activeNotebookId: 'nb-1',
      activeNotebookSectionId: 'sec-1',
      activePageId: 'page-1',
      activeCanvasId: null,
      notebooks: [{ id: 'nb-1', workspaceId: 'ws-1', folderId: null, name: 'OS Notes', order: 0, isExpanded: true, createdAt: 1, updatedAt: 1, userId: null }],
      notebookSections: [{ id: 'sec-1', notebookId: 'nb-1', name: 'Section 1', order: 0, isExpanded: true, createdAt: 1, updatedAt: 1, userId: null }],
      notebookPages: [{ id: 'page-1', notebookId: 'nb-1', sectionId: 'sec-1', title: 'Page 1', order: 0, createdAt: 1, updatedAt: 1, userId: null }],
      canvasFiles: [],
      loadWorkspaceContents: async () => {
        useWorkspaceStore.setState((s: any) => ({
          notebooks: s.notebooks.filter((n: any) => !deletedLog.some(d => d.kind === 'notebook' && d.id === n.id)),
          notebookSections: s.notebookSections.filter((sec: any) => !deletedLog.some(d => d.kind === 'section' && d.id === sec.id)),
        }));
      },
      loadRecentFiles: async () => {},
      loadTrash: async () => {},
    });

    try {
      await useWorkspaceStore.getState().deleteNotebookSection('sec-1');
      assert.equal(deletedLog.length, 1);
      assert.deepEqual(deletedLog[0], { kind: 'section', wsId: 'ws-1', id: 'sec-1' });
      assert.equal(useWorkspaceStore.getState().activeNotebookSectionId, null);
      assert.equal(useWorkspaceStore.getState().activePageId, null);
      assert.equal(useWorkspaceStore.getState().notebookSections.length, 0);

      await useWorkspaceStore.getState().deleteNotebook('nb-1');
      assert.equal(deletedLog.length, 2);
      assert.deepEqual(deletedLog[1], { kind: 'notebook', wsId: 'ws-1', id: 'nb-1' });
      assert.equal(useWorkspaceStore.getState().activeNotebookId, null);
      assert.equal(useWorkspaceStore.getState().notebooks.length, 0);
    } finally {
      notebookRepository.delete = origDelNb;
      notebookRepository.deleteSection = origDelSec;
      useWorkspaceStore.setState({
        loadWorkspaceContents: origLoadWs,
        loadRecentFiles: origLoadRecent,
        loadTrash: origLoadTrash,
      });
    }
  } finally {
    await storeServer.close();
  }
});

test('Bug 4 regression: BottomNavigation adapts across wide, medium (Sidebar + Page & view), and narrow container widths without overflow', async () => {
  const server = await createServer({
    configFile: false,
    root: process.cwd(),
    logLevel: 'silent',
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, watch: null, ws: false, hmr: false },
    resolve: { alias: { '@': path.resolve('src') } },
    ssr: { noExternal: ['pdfjs-dist', '@supabase/supabase-js', 'dompurify'] },
    plugins: [
      {
        name: 'test-footer-stubs',
        enforce: 'pre',
        resolveId(id) {
          const norm = id.replaceAll('\\', '/');
          if (norm === 'pdfjs-dist' || norm.endsWith('/pdfjs-dist')) return '\0mock-pdfjs';
          if (norm.includes('pdf.worker.min.mjs?url')) return '\0mock-worker';
          if (norm === 'dompurify') return '\0mock-dompurify';
          if (norm.includes('supabase/client') || norm === '@supabase/supabase-js') return '\0mock-supabase';
          if (norm.includes('useEngineState')) return '\0mock-engine-state';
          return null;
        },
        load(id) {
          if (id === '\0mock-engine-state') return 'export function useToolState() { return { mode: "hand" }; }';
          if (id === '\0mock-worker') return 'export default "mock-worker";';
          if (id === '\0mock-dompurify') return 'const p = () => ({ addHook() {}, sanitize: (s) => s, isSupported: true }); p.addHook = () => {}; p.sanitize = (s) => s; p.isSupported = true; export default p;';
          if (id === '\0mock-supabase') return 'export const supabase = { auth: { getSession: async () => ({ data: { session: null }, error: null }), onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }) } }; export const isSupabaseConfigured = false; export const supabaseConfigError = null; export const createClient = () => supabase; export default supabase;';
          if (id === '\0mock-pdfjs') return 'export const GlobalWorkerOptions = { workerSrc: "" }; export class TextLayer { constructor() {} async render() {} cancel() {} } export function getDocument() { return { promise: Promise.resolve({ numPages: 1 }), destroy: async () => {} }; }';
          return null;
        },
      },
    ],
  });

  try {
    const { BottomNavigation } = await server.ssrLoadModule('/src/components/pdf/PdfWorkspace.tsx');
    const mockEngine = {
      tools: { getState: () => ({ mode: 'hand' }), subscribe: () => () => {}, setMode() {} },
      history: { push() {}, pushExecuted() {} },
    };
    const baseProps = {
      page: 1,
      totalPages: 26,
      onPageChange: () => {},
      engine: mockEngine,
      zoom: 1,
      onZoom: () => {},
      onFitWidth: () => {},
      onFitPage: () => {},
      onExport: () => {},
      onConvertToNotebook: () => {},
      isExporting: false,
      documentId: 'doc-footer',
      currentPage: 1,
      onCollapse: () => {},
    };

    // Wide container (>= 960px): full Fit labels + single compact Tools dropdown trigger
    const wideHtml = renderToStaticMarkup(React.createElement(BottomNavigation, { ...baseProps, containerWidth: 1080 }));
    assert.match(wideHtml, /data-footer-tier="wide"/);
    assert.match(wideHtml, /Fit width/);
    assert.match(wideHtml, /data-testid="pdf-bottom-tools-button"/);
    assert.match(wideHtml, />Tools</);
    assert.doesNotMatch(wideHtml, /pdf-footer-fullscreen-button/);

    // Medium container (560–859px, e.g., Sidebar + Page & view open): compact Fit icons + Tools dropdown trigger
    const mediumHtml = renderToStaticMarkup(React.createElement(BottomNavigation, { ...baseProps, containerWidth: 700 }));
    assert.match(mediumHtml, /data-footer-tier="medium"/);
    assert.match(mediumHtml, /aria-label="Fit PDF width"/);
    assert.match(mediumHtml, /data-testid="pdf-bottom-tools-button"/);
    assert.doesNotMatch(mediumHtml, />Fit width</);

    // Narrow container (< 560px): icon-only Tools & secondary controls trigger cleanly tucked
    const narrowHtml = renderToStaticMarkup(React.createElement(BottomNavigation, { ...baseProps, containerWidth: 460 }));
    assert.match(narrowHtml, /data-footer-tier="narrow"/);
    assert.match(narrowHtml, /aria-label="PDF document tools"/);
    assert.doesNotMatch(narrowHtml, />Tools</);
  } finally {
    await server.close();
  }
});

test('UI & storage wiring enforces atomic persistence, lazy imports, cleanup, and zero reverse imports', async () => {
  const [sidebarSrc, workspaceSrc, usePdfSrc, repoSrc, shelfSrc, libSrc, ctxSrc] = await Promise.all([
    readSource('../src/components/pdf/PdfThumbnailSidebar.tsx'),
    readSource('../src/components/pdf/PdfWorkspace.tsx'),
    readSource('../src/hooks/usePdfDocument.ts'),
    readSource('../src/repositories/CanvasRepository.ts'),
    readSource('../src/components/library/LibraryBookshelf3D.tsx'),
    readSource('../src/components/library/LibraryWorkspace.tsx'),
    readSource('../src/components/ui/ContextMenu.tsx'),
  ]);

  assert.match(usePdfSrc, /revision = 0/);
  assert.match(usePdfSrc, /destroy\(\)/);
  assert.match(repoSrc, /async savePdf\(/);
  assert.match(sidebarSrc, /OrganizePagesModal/);
  assert.match(sidebarSrc, /onInsertBlankPage/);
  assert.match(sidebarSrc, /onDeletePage/);
  assert.match(sidebarSrc, /onDuplicatePage/);
  assert.match(workspaceSrc, /import\('@\/services\/pdf\/pdfPageEditor'\)/);
  assert.match(workspaceSrc, /handleUndoPdfPageEdit/);
  assert.match(workspaceSrc, /panvas-pdf-footer--inspector-open/);
  assert.match(workspaceSrc, /effectiveFooterWidth/);

  for (const src of [sidebarSrc, workspaceSrc, usePdfSrc, repoSrc, shelfSrc, libSrc, ctxSrc]) {
    assert.doesNotMatch(src, /Panvas-AI|@panvas\/ai-module/);
  }
});

// ============================================================================
test('DrawingEngine paintStaticPreview renders 100% of 2500 strokes across slices and never marks partial cancelled paint current', async () => {
  const [drawingEngineSrc, rendererSrc] = await Promise.all([
    readSource('../src/components/notebook/engine/DrawingEngine.ts'),
    readSource('../src/components/notebook/NotebookRenderer.tsx'),
  ]);
  assert.match(drawingEngineSrc, /if \(this\.hasProgressivePaintInFlight\(\)\) \{\s*this\.progressivePaintRestart = true;/);
  assert.match(rendererSrc, /residentIdsRef\.current\.has\(id\)\) continue;/);

  const server = await createServer({
    configFile: false,
    root: process.cwd(),
    appType: 'custom',
    logLevel: 'silent',
    optimizeDeps: { noDiscovery: true },
    resolve: { alias: { '@': path.resolve(process.cwd(), 'src') } },
    server: { middlewareMode: true, watch: null, ws: false, hmr: false },
  });

  const origWindow = (globalThis as any).window;
  const origDocument = (globalThis as any).document;
  const origRAF = (globalThis as any).requestAnimationFrame;
  const origCAF = (globalThis as any).cancelAnimationFrame;

  try {
    const renderedYCoords: number[] = [];
    let strokeCalls = 0;

    const makeMockCtx = (canvas: any) => ({
      canvas,
      imageSmoothingEnabled: true,
      imageSmoothingQuality: 'high',
      globalAlpha: 1,
      strokeStyle: '#000000',
      fillStyle: '#000000',
      lineWidth: 1,
      lineCap: 'round',
      lineJoin: 'round',
      globalCompositeOperation: 'source-over',
      save() {},
      restore() {},
      transform() {},
      setTransform() {},
      resetTransform() {},
      getTransform() {
        return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0, inverse: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }) };
      },
      clearRect() {},
      fillRect() {},
      beginPath() {},
      rect() {},
      clip() {},
      moveTo(_x: number, y: number) { renderedYCoords.push(y); },
      lineTo(_x: number, y: number) { renderedYCoords.push(y); },
      quadraticCurveTo(_cx: number, _cy: number, _x: number, y: number) { renderedYCoords.push(y); },
      ellipse() {},
      arc() {},
      closePath() {},
      stroke() { strokeCalls += 1; },
      strokeRect() {},
      fill() { strokeCalls += 1; },
      translate() {},
      rotate() {},
      scale() {},
    });

    const createCanvas = () => {
      const c: any = {
        width: 800,
        height: 1123,
        isConnected: true,
        style: {},
        getContext: () => ctx,
      };
      const ctx = makeMockCtx(c);
      return c;
    };

    const scheduledFrames = new Map<number, ReturnType<typeof setTimeout>>();
    let nextFrameId = 1;
    (globalThis as any).window = { devicePixelRatio: 1, addEventListener() {}, removeEventListener() {} };
    (globalThis as any).document = { createElement: () => createCanvas() };
    (globalThis as any).requestAnimationFrame = (cb: () => void) => {
      const id = nextFrameId++;
      const timer = setTimeout(() => {
        scheduledFrames.delete(id);
        cb();
      }, 0);
      scheduledFrames.set(id, timer);
      return id;
    };
    (globalThis as any).cancelAnimationFrame = (id: number) => {
      const timer = scheduledFrames.get(id);
      if (timer) {
        clearTimeout(timer);
        scheduledFrames.delete(id);
      }
    };

    const [
      { DrawingEngine },
      { ViewportManager },
      { ShapeManager },
      { ImageManager },
      { LayerManager },
    ] = await Promise.all([
      server.ssrLoadModule('/src/components/notebook/engine/DrawingEngine.ts'),
      server.ssrLoadModule('/src/components/notebook/engine/ViewportManager.ts'),
      server.ssrLoadModule('/src/components/notebook/engine/ShapeManager.ts'),
      server.ssrLoadModule('/src/components/notebook/engine/ImageManager.ts'),
      server.ssrLoadModule('/src/components/notebook/engine/LayerManager.ts'),
    ]);

    const strokes = Array.from({ length: 2500 }, (_, i) => {
      const y = 20 + (i / 2499) * 1060;
      return {
        id: `st-${i}`,
        type: 'stroke',
        tool: 'pen',
        centerline: 'polyline',
        color: '#111827',
        thickness: 2,
        opacity: 1,
        createdAt: i,
        points: [
          { x: 40 + (i % 10) * 60, y, pressure: 0.5, t: 0 },
          { x: 75 + (i % 10) * 60, y: y + 4, pressure: 0.5, t: 10 },
        ],
      };
    });

    const viewport = new ViewportManager();
    viewport.setZoom(1);
    const layers = new LayerManager();
    const shapes = new ShapeManager(viewport, layers);
    const images = new ImageManager(viewport, layers);
    const engine = new DrawingEngine(viewport, shapes, images, layers);
    engine.setCoalesceRedraws(true);
    engine.setStrokes(strokes, undefined, false);
    const canvas = createCanvas();
    engine.setCanvas(canvas, 794, 1123);

    const renderedStrokeIds = new Set<string>();
    const origRenderStroke = (engine as any).renderStroke.bind(engine);
    (engine as any).renderStroke = (ctx: any, stroke: any) => {
      renderedStrokeIds.add(stroke.id);
      return origRenderStroke(ctx, stroke);
    };

    const sceneData = { version: 3, objects: strokes, layers: layers.getLayers(), activeLayerId: layers.getActiveLayerId() };
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('paintStaticPreview timed out on 2500 strokes')), 5000);
      engine.schedulePreviewPaint(sceneData, () => {
        clearTimeout(timeout);
        resolve();
      });
    });

    assert.equal(strokeCalls, 2500, `Expected all 2500 strokes rendered, got ${strokeCalls}`);
    assert.equal(renderedStrokeIds.size, 2500, `Expected all 2500 unique stroke IDs rendered, got ${renderedStrokeIds.size}`);
    assert.equal(engine.isSurfaceCurrent(sceneData), true);
    assert.equal(engine.isSurfacePaintCurrent(sceneData), false);
    assert.equal(renderedStrokeIds.has('st-0'), true, 'Expected top stroke st-0 painted');
    assert.equal(renderedStrokeIds.has('st-2499'), true, 'Expected bottom stroke st-2499 painted');

    // Now start another progressive paint and cancel it mid-flight
    strokeCalls = 0;
    renderedStrokeIds.clear();
    const sceneData2 = { version: 3, objects: [...strokes], layers: layers.getLayers(), activeLayerId: layers.getActiveLayerId(), drawingRevision: 99 };
    engine.setCanvas(canvas, 794, 1123);
    engine.schedulePreviewPaint(sceneData2);
    // Allow microtask + first slice only, then cancel before remaining slices complete
    await new Promise(resolve => setTimeout(resolve, 1));
    engine.cancelPaint();
    await new Promise(resolve => setTimeout(resolve, 40));

    assert.ok(strokeCalls < 2500, `Expected cancelled paint to stop before 2500 strokes, got ${strokeCalls}`);
    assert.equal(engine.isSurfaceCurrent(sceneData2), false);
    assert.equal(engine.isSurfacePaintCurrent(sceneData2), false);
  } finally {
    if (origWindow === undefined) delete (globalThis as any).window;
    else (globalThis as any).window = origWindow;
    if (origDocument === undefined) delete (globalThis as any).document;
    else (globalThis as any).document = origDocument;
    if (origRAF === undefined) delete (globalThis as any).requestAnimationFrame;
    else (globalThis as any).requestAnimationFrame = origRAF;
    if (origCAF === undefined) delete (globalThis as any).cancelAnimationFrame;
    else (globalThis as any).cancelAnimationFrame = origCAF;
    await server.close();
  }
});
