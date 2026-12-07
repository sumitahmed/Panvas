import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import {
  clampPanelWidth,
  DEFAULT_INSPECTOR_WIDTH,
  DEFAULT_SIDEBAR_WIDTH,
  MAX_INSPECTOR_WIDTH,
  MAX_SIDEBAR_WIDTH,
  MIN_INSPECTOR_WIDTH,
  MIN_SIDEBAR_WIDTH,
  resolveMaxInspectorWidthForViewport,
  resolveMaxSidebarWidthForViewport,
} from '../src/lib/panelResize.ts';
import { resolveNotebookPageLayout } from '../src/lib/pageProperties.ts';
import { dominantPageId, residentPageIds } from '../src/components/notebook/pageVisualWindow.ts';
import {
  mergeSelectionClientRects,
  PDF_HIGHLIGHT_SWATCHES,
  visualRectToPdfSourceRect,
} from '../src/components/pdf/pdfTextHighlight.ts';

function read(relativePath: string): Promise<string> {
  return readFile(new URL(relativePath, import.meta.url), 'utf8');
}

test('clampPanelWidth clamps panel widths cleanly within dynamic min/max bounds', () => {
  assert.equal(clampPanelWidth(120, MIN_SIDEBAR_WIDTH, MAX_SIDEBAR_WIDTH), MIN_SIDEBAR_WIDTH);
  assert.equal(clampPanelWidth(999, MIN_SIDEBAR_WIDTH, MAX_SIDEBAR_WIDTH), MAX_SIDEBAR_WIDTH);
  assert.equal(clampPanelWidth(312.6, MIN_SIDEBAR_WIDTH, MAX_SIDEBAR_WIDTH), 313);
  assert.equal(clampPanelWidth(Number.NaN, MIN_SIDEBAR_WIDTH, MAX_SIDEBAR_WIDTH), MIN_SIDEBAR_WIDTH);
  // If dynamic viewport max drops below min, min wins safely.
  assert.equal(clampPanelWidth(300, 220, 180), 220);
  assert.ok(DEFAULT_SIDEBAR_WIDTH >= MIN_SIDEBAR_WIDTH && DEFAULT_SIDEBAR_WIDTH <= MAX_SIDEBAR_WIDTH);
  assert.ok(DEFAULT_INSPECTOR_WIDTH >= MIN_INSPECTOR_WIDTH && DEFAULT_INSPECTOR_WIDTH <= MAX_INSPECTOR_WIDTH);
  // Viewport-aware upper bounds across iPad, laptop, desktop, and ultrawide
  assert.equal(resolveMaxSidebarWidthForViewport(900), 224);
  assert.equal(resolveMaxSidebarWidthForViewport(1024), 430);
  assert.equal(resolveMaxSidebarWidthForViewport(1920), MAX_SIDEBAR_WIDTH);
  assert.equal(resolveMaxInspectorWidthForViewport(768), 322);
  assert.equal(resolveMaxInspectorWidthForViewport(1440), MAX_INSPECTOR_WIDTH);
});

test('PDF fullscreen removes double header bar, hides always-visible pills, and uses on-demand tool-only bar', async () => {
  const [pdfWorkspace, pdfCss, indexCss] = await Promise.all([
    read('../src/components/pdf/PdfWorkspace.tsx'),
    read('../src/styles/pdf-reader.css'),
    read('../src/styles/index.css'),
  ]);

  assert.doesNotMatch(pdfWorkspace, /panvas-pdf-fullpage-controls/);
  assert.doesNotMatch(indexCss, /\.panvas-pdf-fullpage-controls/);
  assert.doesNotMatch(pdfWorkspace, /data-testid="pdf-fullscreen-expand-toolbar"/);
  assert.match(pdfWorkspace, /setFullscreenSurfaceControls/);
  assert.match(pdfWorkspace, /data-testid="pdf-fullscreen-close-annotate"/);
  assert.match(pdfWorkspace, /fullscreenToolOnly/);
  // Top-right utilities (Voice/Layers/Elements/Bookmarks) and left reopen icon stay hidden in fullscreen.
  assert.match(pdfWorkspace, /\{!useToolDock && !isSidebarOpen && notPresent && !isFocus && \(/);
  assert.match(pdfWorkspace, /\{!useToolDock && notPresent && !isFocus && \(/);
  assert.match(pdfCss, /var\(--panvas-inspector-width, 18rem\)/);
});

test('True OS/browser fullscreen removes horizontal winbar and uses auto-hide top-edge hover reveal pill', async () => {
  const [appShell, actions, mainTs, domainHandlers, settingsLayout, indexCss] = await Promise.all([
    read('../src/components/layout/AppShell.tsx'),
    read('../src/components/workspace/workspaceFullscreenActions.ts'),
    read('../electron/main.ts'),
    read('../electron/ipc/domain-handlers.ts'),
    read('../src/components/settings/SettingsLayout.tsx'),
    read('../src/styles/index.css'),
  ]);

  // No permanent full-width top bar in fullscreen.
  assert.doesNotMatch(appShell, /panvas-fullscreen-winbar/);
  assert.match(appShell, /data-testid="fullscreen-top-edge-sensor"/);
  assert.match(appShell, /data-testid="fullscreen-hover-bar"/);
  assert.match(appShell, /data-testid="fullscreen-annotate-toggle"/);
  assert.match(appShell, /shiftFullscreenHoverForInspector/);
  assert.match(appShell, /needsWindowsCaptionClearance/);
  assert.match(appShell, /testId="sidebar-resize-handle"/);
  // Real OS fullscreen wired on Electron + requestFullscreen on Web.
  assert.match(actions, /windowControls\?\.setFullScreen/);
  assert.match(actions, /requestFullscreen/);
  assert.match(mainTs, /window:fullScreenChanged/);
  assert.match(domainHandlers, /registerHandler\('window:setFullScreen'/);
  assert.match(settingsLayout, /isElectronOnWindows/);
  assert.match(indexCss, /html\[data-electron-win='true'\] \.panvas-ai-docked-panel\.fixed/);
});

test('Main sidebar and right Page & view inspectors expose accessible drag resize handles', async () => {
  const [appShell, viewControls, propsPanel, indexCss] = await Promise.all([
    read('../src/components/layout/AppShell.tsx'),
    read('../src/components/workspace/WorkspaceViewControls.tsx'),
    read('../src/components/notebook/NotebookToolPropertiesPanel.tsx'),
    read('../src/styles/index.css'),
  ]);

  assert.match(appShell, /<PanelResizeHandle[\s\S]*side="right"/);
  assert.match(viewControls, /<PanelResizeHandle[\s\S]*side="left"/);
  assert.match(propsPanel, /<PanelResizeHandle[\s\S]*side="left"/);
  assert.match(indexCss, /\.panvas-panel-resizer\s*\{/);
  assert.match(indexCss, /html\[data-panvas-panel-resizing='true'\]/);
});

test('mergeSelectionClientRects merges same-line PDF text spans and preserves separate lines', () => {
  const merged = mergeSelectionClientRects([
    { left: 100, top: 200, right: 160, bottom: 216, width: 60, height: 16 },
    { left: 162, top: 201, right: 240, bottom: 216, width: 78, height: 15 },
    { left: 100, top: 224, right: 210, bottom: 240, width: 110, height: 16 },
    { left: 0, top: 0, right: 1, bottom: 1, width: 1, height: 1 }, // degenerate noise
  ]);
  assert.equal(merged.length, 2);
  assert.deepEqual(merged[0], { left: 100, top: 200, right: 240, bottom: 216, width: 140, height: 16 });
  assert.deepEqual(merged[1], { left: 100, top: 224, right: 210, bottom: 240, width: 110, height: 16 });
  assert.ok(PDF_HIGHLIGHT_SWATCHES.length >= 5);
});

test('visualRectToPdfSourceRect maps selection rects cleanly across 0/90/180/270 rotations and note-space offsets', () => {
  const sheet = { width: 600, height: 800 };
  const offset = { x: 20, y: 30 };
  const r0 = visualRectToPdfSourceRect({ x: 100, y: 150, width: 120, height: 18 }, sheet, offset, 0);
  assert.deepEqual(r0, { x: 80, y: 120, width: 120, height: 18 });

  const r90 = visualRectToPdfSourceRect({ x: 100, y: 150, width: 120, height: 18 }, sheet, offset, 90);
  assert.ok(r90.width > 0 && r90.height > 0);
  const r180 = visualRectToPdfSourceRect({ x: 100, y: 150, width: 120, height: 18 }, sheet, offset, 180);
  assert.equal(r180.width, 120);
  assert.equal(r180.height, 18);
  const r270 = visualRectToPdfSourceRect({ x: 100, y: 150, width: 120, height: 18 }, sheet, offset, 270);
  assert.ok(r270.width > 0 && r270.height > 0);
});

test('resolveNotebookPageLayout, residentPageIds, and dominantPageId support horizontal scrolling', () => {
  const pages = [
    { id: 'p1', properties: { pageSize: 'A4' as const, orientation: 'portrait' as const } },
    { id: 'p2', properties: { pageSize: 'A4' as const, orientation: 'portrait' as const } },
    { id: 'p3', properties: { pageSize: 'A4' as const, orientation: 'portrait' as const } },
  ];
  const layout = resolveNotebookPageLayout(pages, false, 'horizontal');
  assert.equal(layout.positions.length, 3);
  assert.ok(layout.positions[1].x > layout.positions[0].x + layout.positions[0].width);
  assert.ok(layout.positions[2].x > layout.positions[1].x + layout.positions[1].width);
  assert.equal(layout.positions[0].y, layout.positions[1].y);

  const resident = residentPageIds(layout.positions, layout.positions[0].x, 500, 'horizontal');
  assert.ok(resident.has('p1'));
  assert.ok(resident.has('p2'));
  assert.equal(resident.has('p3'), false);

  const dom = dominantPageId(
    layout.positions,
    layout.positions[1].x + layout.positions[1].width / 2,
    'p1',
    24,
    'horizontal',
  );
  assert.equal(dom, 'p2');
});

test('PDF workspace exposes calm reader pill, text-selection & right-click highlight menus, and horizontal scrolling', async () => {
  const [pdfWorkspace, viewControls] = await Promise.all([
    read('../src/components/pdf/PdfWorkspace.tsx'),
    read('../src/components/workspace/WorkspaceViewControls.tsx'),
  ]);
  assert.match(pdfWorkspace, /data-testid="pdf-annotate-toggle"/);
  assert.match(pdfWorkspace, /data-testid="pdf-scroll-direction-toggle"/);
  assert.match(pdfWorkspace, /pdf-text-selection-popover/);
  assert.match(pdfWorkspace, /pdf-text-context-menu/);
  assert.match(pdfWorkspace, /onContextMenu=\{handleStageContextMenu\}/);
  assert.match(viewControls, /data-testid="scroll-direction-horizontal"/);
  assert.match(viewControls, /data-testid="scroll-direction-vertical"/);
});
