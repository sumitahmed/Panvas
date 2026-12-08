import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import {
  clampSecondaryZoom,
  clampSplitRatio,
  createSplitFullscreenSnapshot,
  DEFAULT_SPLIT_RATIO,
  isAnyWorkspaceFullscreen,
  MAX_SPLIT_RATIO,
  MIN_SPLIT_RATIO,
  normalizeSecondaryTarget,
  planSplitPaneSwap,
  resolveEffectiveSplitLayout,
  type SplitPaneTarget,
} from '../src/lib/splitScreenState.ts';

function read(relativePath: string): Promise<string> {
  return readFile(new URL(relativePath, import.meta.url), 'utf8');
}

test('clampSplitRatio enforces [0.25, 0.75] and falls back to 0.5 for non-finite values', () => {
  assert.equal(clampSplitRatio(0.1), MIN_SPLIT_RATIO);
  assert.equal(clampSplitRatio(-5), MIN_SPLIT_RATIO);
  assert.equal(clampSplitRatio(0.92), MAX_SPLIT_RATIO);
  assert.equal(clampSplitRatio(10), MAX_SPLIT_RATIO);
  assert.equal(clampSplitRatio(0.42), 0.42);
  assert.equal(clampSplitRatio(Number.NaN), DEFAULT_SPLIT_RATIO);
  assert.equal(clampSplitRatio(Number.POSITIVE_INFINITY), DEFAULT_SPLIT_RATIO);
  assert.equal(clampSplitRatio(Number.NEGATIVE_INFINITY), DEFAULT_SPLIT_RATIO);
});

test('clampSecondaryZoom enforces [0.35, 2.0] cleanly', () => {
  assert.equal(clampSecondaryZoom(0.1), 0.35);
  assert.equal(clampSecondaryZoom(3.5), 2.0);
  assert.equal(clampSecondaryZoom(1.15), 1.15);
  assert.equal(clampSecondaryZoom(Number.NaN), 0.75);
});

test('resolveEffectiveSplitLayout handles desktop, narrow tablet auto-stacking, and phone collapse', () => {
  assert.deepEqual(resolveEffectiveSplitLayout('single', 1280), {
    effectiveLayout: 'single',
    isSplitActive: false,
    isAutoStacked: false,
  });
  assert.deepEqual(resolveEffectiveSplitLayout('two-page', 1280), {
    effectiveLayout: 'single',
    isSplitActive: false,
    isAutoStacked: false,
  });
  assert.deepEqual(resolveEffectiveSplitLayout('vertical-split', 1280), {
    effectiveLayout: 'vertical-split',
    isSplitActive: true,
    isAutoStacked: false,
  });
  assert.deepEqual(resolveEffectiveSplitLayout('vertical-split', 700), {
    effectiveLayout: 'horizontal-split',
    isSplitActive: true,
    isAutoStacked: true,
  });
  assert.deepEqual(resolveEffectiveSplitLayout('horizontal-split', 700), {
    effectiveLayout: 'horizontal-split',
    isSplitActive: true,
    isAutoStacked: false,
  });
  assert.deepEqual(resolveEffectiveSplitLayout('vertical-split', 480), {
    effectiveLayout: 'single',
    isSplitActive: false,
    isAutoStacked: false,
  });
});

test('planSplitPaneSwap handles all 5 SplitPaneTargetKind variants cleanly', () => {
  const noteA: SplitPaneTarget = { kind: 'notebook-page', id: 'page-a', title: 'Notes A' };
  const pdfB: SplitPaneTarget = { kind: 'pdf', id: 'page-b', title: 'Slides.pdf' };
  const docC: SplitPaneTarget = { kind: 'word-doc', id: 'doc-1', title: 'Essay' };
  const deckD: SplitPaneTarget = { kind: 'slide-deck', id: 'deck-1', title: 'Lecture 4' };
  const vidE: SplitPaneTarget = { kind: 'video', id: 'vid-1', title: 'Organic Chem' };

  assert.deepEqual(planSplitPaneSwap(noteA, pdfB), {
    ok: true,
    mode: 'swap-pages',
    nextPrimary: pdfB,
    nextSecondary: noteA,
  });

  assert.deepEqual(planSplitPaneSwap(noteA, noteA), {
    ok: false,
    reason: 'same-target',
  });

  assert.deepEqual(planSplitPaneSwap(null, noteA), {
    ok: true,
    mode: 'promote-secondary',
    nextPrimary: noteA,
    nextSecondary: null,
  });

  assert.deepEqual(planSplitPaneSwap(noteA, docC), {
    ok: true,
    mode: 'navigate-primary',
    route: '/app/docs/doc-1',
    nextPrimary: docC,
    nextSecondary: noteA,
  });

  assert.deepEqual(planSplitPaneSwap(pdfB, deckD), {
    ok: true,
    mode: 'navigate-primary',
    route: '/app/slides/deck-1',
    nextPrimary: deckD,
    nextSecondary: pdfB,
  });

  assert.deepEqual(planSplitPaneSwap(noteA, vidE), {
    ok: false,
    reason: 'unsupported-primary',
  });

  assert.deepEqual(planSplitPaneSwap(noteA, null), {
    ok: false,
    reason: 'no-secondary',
  });
});

test('normalizeSecondaryTarget migrates legacy secondaryPageId and resolves deleted pages', () => {
  const pages = [
    { id: 'p1', type: 'default' as const, title: 'Bio Notes' },
    { id: 'p2', type: 'pdf' as const, title: 'Lab.pdf' },
    { id: 'p3', type: 'default' as const, title: 'Trashed', deletedAt: 12345 },
  ];

  assert.deepEqual(normalizeSecondaryTarget(null, 'p1', pages), {
    kind: 'notebook-page',
    id: 'p1',
    title: 'Bio Notes',
  });
  assert.deepEqual(normalizeSecondaryTarget(null, 'p2', pages), {
    kind: 'pdf',
    id: 'p2',
    title: 'Lab.pdf',
  });
  assert.equal(normalizeSecondaryTarget(null, 'p3', pages), null);
  assert.deepEqual(
    normalizeSecondaryTarget({ kind: 'video', id: 'vid-9', title: 'Lec 9' }, 'p1', pages),
    { kind: 'video', id: 'vid-9', title: 'Lec 9' },
  );
  assert.deepEqual(
    normalizeSecondaryTarget({ kind: 'word-doc', id: 'doc-2' }, null, pages),
    { kind: 'word-doc', id: 'doc-2' },
  );
});

test('WorkspaceContent preserves contracts and uses rAF + CSS variable + lazy SplitSecondaryPane', async () => {
  const source = await read('../src/components/workspace/WorkspaceContent.tsx');

  // Preserved contracts
  assert.match(source, /shouldFallBackToLibrary\(/);
  assert.match(source, /data-pane-layout=\{paneLayout\}/);
  assert.match(source, /role="separator"/);
  assert.match(source, /aria-label="Resize reference pane"/);
  assert.match(source, /surface="Reference pane"/);
  assert.match(source, /safeSetPointerCapture\(/);
  assert.match(source, /isPropertiesPanelOpen && \(enteringSplit \|\| initialSplit\)/);

  // Zero-thrash drag + keyboard + event contracts
  assert.match(source, /requestAnimationFrame\(/);
  assert.match(source, /--panvas-split-basis/);
  assert.match(source, /data-split-dragging|dataset\.splitDragging/);
  assert.match(source, /aria-valuenow=/);
  assert.match(source, /aria-valuemin=/);
  assert.match(source, /aria-valuemax=/);
  assert.match(source, /panvas:open-in-split/);

  // Lazy SplitSecondaryPane and zero static heavy imports
  assert.match(source, /lazy\(\(\)\s*=>\s*import\(['"]\.\/SplitSecondaryPane['"]\)/);
  for (const forbidden of [
    'DocxDocumentWorkspace',
    'PptxSlideWorkspace',
    'LectureVideoPlayer',
    'wordDocDb',
    'slideDeckDb',
    'videoService',
  ]) {
    assert.doesNotMatch(source, new RegExp(forbidden));
  }
});

test('SplitSecondaryPane delegates Pro external items and studios through proExtensionRegistry with zero direct Pro imports', async () => {
  const source = await read('../src/components/workspace/SplitSecondaryPane.tsx');
  assert.match(source, /useProExtensionRegistry/);
  assert.match(source, /listSplitExternalItems/);
  assert.match(source, /proFeatures\.DocxWorkspaceComponent/);
  assert.match(source, /proFeatures\.PptxWorkspaceComponent/);
  assert.match(source, /proFeatures\.SplitVideoPlayerComponent/);
  for (const forbidden of [
    'DocxDocumentWorkspace',
    'PptxSlideWorkspace',
    'LectureVideoPlayer',
    'wordDocDb',
    'slideDeckDb',
    'videoService',
  ]) {
    assert.doesNotMatch(source, new RegExp(`@/[^'"]*${forbidden}`));
  }
});

test('ContextMenu and WorkspaceViewControls expose Wave 4B split & flashcard actions', async () => {
  const [contextMenu, viewControls, refPane] = await Promise.all([
    read('../src/components/ui/ContextMenu.tsx'),
    read('../src/components/workspace/WorkspaceViewControls.tsx'),
    read('../src/components/workspace/ReferencePagePane.tsx'),
  ]);
  assert.match(contextMenu, /Open in Split View/);
  assert.match(contextMenu, /Add Flashcard/);
  assert.match(contextMenu, /panvas:create-flashcard/);
  assert.match(viewControls, /Swap/);
  assert.match(viewControls, /Flip/);
  assert.match(viewControls, /Close/);
  assert.match(viewControls, /workspace-view-fullscreen-toggle/);
  assert.match(refPane, /export function getSuggestedReferencePage/);
});

test('split fullscreen snapshots preserve prior Split View state and fullscreen chrome exposes Exit Fullscreen + PDF tree pill', async () => {
  const targetPdf: SplitPaneTarget = { kind: 'pdf', id: 'pdf-1', title: 'Lecture 3.pdf' };
  const snap = createSplitFullscreenSnapshot({
    paneLayout: 'vertical-split',
    splitRatio: 0.36,
    secondaryTarget: targetPdf,
    secondaryPageId: 'pdf-1',
    hasExplicitReferenceSelection: true,
    primaryPageId: 'page-1',
    primaryCanvasId: null,
    primaryRoute: '/app',
    maximizedPane: 'secondary',
  });
  assert.deepEqual(snap, {
    paneLayout: 'vertical-split',
    splitRatio: 0.36,
    secondaryTarget: targetPdf,
    secondaryPageId: 'pdf-1',
    hasExplicitReferenceSelection: true,
    primaryPageId: 'page-1',
    primaryCanvasId: null,
    primaryRoute: '/app',
    maximizedPane: 'secondary',
  });

  assert.equal(
    createSplitFullscreenSnapshot({
      paneLayout: 'single',
      splitRatio: 0.5,
      secondaryTarget: null,
      secondaryPageId: null,
      hasExplicitReferenceSelection: false,
      primaryPageId: 'page-1',
      primaryCanvasId: null,
      maximizedPane: 'primary',
    }),
    null,
  );

  assert.equal(
    isAnyWorkspaceFullscreen({
      notebookModeLevel: 0,
      workspaceViewMode: 'edit',
      splitFullscreenSnapshot: null,
      isBrowserFullscreen: false,
    }),
    false,
  );
  assert.equal(
    isAnyWorkspaceFullscreen({
      notebookModeLevel: 0,
      workspaceViewMode: 'edit',
      splitFullscreenSnapshot: snap,
      isBrowserFullscreen: false,
    }),
    true,
  );
  assert.equal(
    isAnyWorkspaceFullscreen({
      notebookModeLevel: 0,
      workspaceViewMode: 'present',
      splitFullscreenSnapshot: null,
      isBrowserFullscreen: false,
    }),
    true,
  );

  const [appShell, secondaryPane, pdfWorkspace, workspaceTree] = await Promise.all([
    read('../src/components/layout/AppShell.tsx'),
    read('../src/components/workspace/SplitSecondaryPane.tsx'),
    read('../src/components/pdf/PdfWorkspace.tsx'),
    read('../src/components/workspace/WorkspaceTree.tsx'),
  ]);

  assert.match(appShell, /data-testid="exit-fullscreen-pill"/);
  assert.match(appShell, /Exit Fullscreen/);
  assert.match(appShell, /Return to Split/);
  assert.match(appShell, /fullscreenchange/);
  assert.match(appShell, /exitFullscreenSession/);

  assert.match(secondaryPane, /promoteSplitTargetFullscreen/);
  assert.match(pdfWorkspace, /data-testid=\{isFocus \? 'exit-fullscreen-pill' : 'pdf-top-fullscreen-toggle'\}/);
  assert.doesNotMatch(pdfWorkspace, /pdf-footer-fullscreen-button/);

  // PDF sidebar tree node distinction (rose accent icon + compact PDF pill badge)
  assert.match(workspaceTree, /isPdf\s*\?\s*<FileText[^>]*text-panvas-accent-rose/);
  assert.match(workspaceTree, /bg-panvas-accent-rose\/15 text-panvas-accent-rose/);
  assert.match(workspaceTree, />\s*PDF\s*</);
});

test('PdfWorkspace declares zero React hooks after its loading/error early return guard', async () => {
  const source = await read('../src/components/pdf/PdfWorkspace.tsx');
  const fnStart = source.indexOf('export function PdfWorkspace');
  const fnEnd = source.indexOf('function LazyPdfPageContent', fnStart);
  assert.ok(fnStart >= 0 && fnEnd > fnStart, 'PdfWorkspace component body should exist');
  const body = source.slice(fnStart, fnEnd);

  const earlyReturnIdx = body.indexOf('if (isLoading || error || !pdfDocument)');
  assert.ok(earlyReturnIdx > 0, 'loading/error early return guard should exist');
  const afterEarlyReturn = body.slice(earlyReturnIdx);

  assert.doesNotMatch(
    afterEarlyReturn,
    /\buse[A-Z]\w*\s*\(/,
    'No React hooks (including custom hooks like useProExtensionRegistry) may be called after PdfWorkspace early return (prevents React #310 crash)',
  );
});

test('strictly one Exit Fullscreen control is visible across Notebook, PDF, Inspector, and Canvas fullscreen modes', async () => {
  const [controls, viewControls, pdfWorkspace, canvasToolbar, canvasView, appShell] = await Promise.all([
    read('../src/components/notebook/NotebookWorkspaceControls.tsx'),
    read('../src/components/workspace/WorkspaceViewControls.tsx'),
    read('../src/components/pdf/PdfWorkspace.tsx'),
    read('../src/components/canvas/CanvasToolbar.tsx'),
    read('../src/components/canvas/CanvasView.tsx'),
    read('../src/components/layout/AppShell.tsx'),
  ]);

  // AppShell owns the single floating Exit Fullscreen pill outside element fullscreen
  assert.match(appShell, /data-testid="exit-fullscreen-pill"/);
  assert.match(appShell, /!document\.fullscreenElement \|\| document\.fullscreenElement === document\.documentElement/);

  // Secondary/toolbar controls hide their enter-fullscreen triggers while fullscreen is active,
  // and PDF renders a single top-right toggle that flips cleanly between Enter & Exit Fullscreen.
  assert.match(controls, /if \(focusOnly && isFullscreenActive\)\s*\{\s*return null;\s*\}/);
  assert.match(controls, /\{!isFullscreenActive && \(/);
  assert.match(viewControls, /\{!isFullscreenActive && \(\s*<button[\s\S]*data-testid="workspace-view-fullscreen-toggle"/);
  assert.match(pdfWorkspace, /registerSurfaceFullscreenExit\(\)/);
  assert.match(pdfWorkspace, /data-testid=\{isFocus \? 'exit-fullscreen-pill' : 'pdf-top-fullscreen-toggle'\}/);
  assert.doesNotMatch(pdfWorkspace, /pdf-footer-fullscreen-button/);
  assert.match(canvasToolbar, /\{!props\.isFullscreen && <button[^>]*onClick=\{\(\) => void props\.onToggleFullscreen\(\)\}/);
  assert.match(canvasView, /data-testid="canvas-exit-fullscreen-pill"/);
});
