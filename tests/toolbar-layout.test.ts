import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
  MOBILE_DOCK_GROUP_ORDER,
  resolveToolbarLayout,
  resolveFullscreenToolbarLayout,
  resolveMobileQuickTools,
  TOOLBAR_COMPACT_BREAKPOINT,
  TOOLBAR_CORE_COLLAPSE_FLOOR,
  TOOLBAR_FULL_BREAKPOINT,
  TOOLBAR_MEDIUM_BREAKPOINT,
  TOOLBAR_MINIMAL_CELL_WIDTH,
  TOOLBAR_GROUP_ORDER,
  TOOLBAR_GROUP_WIDTHS,
  recordRecentColor,
  shouldShowInlineWritingPresets,
} from '../src/components/notebook/toolbarLayout.ts';
import { DEFAULT_TOOL_STATE } from '../src/components/notebook/engine/drawingTypes.ts';
import { ToolManager } from '../src/components/notebook/engine/ToolManager.ts';
import { resolveViewportTier } from '../src/hooks/useViewportTier.ts';
import {
  MAX_ACTIVE_CANVAS_PIXELS,
  MAX_CANVAS_DIMENSION,
  MAX_INACTIVE_PAGE_RENDER_ZOOM,
  resolveCanvasBackingScale,
} from '../src/components/notebook/engine/ViewportManager.ts';

const ALL_GROUPS = [...TOOLBAR_GROUP_ORDER];
const LOCKED_DIRECT_GROUPS = ['history', 'core', 'highlighter', 'marker', 'pencil', 'handwriting'] as const;
const LOCKED_OVERFLOW_GROUPS = ['tape', 'image', 'shapes', 'ruler', 'laser', 'gestures', 'format'] as const;

test('TOOLBAR_GROUP_ORDER locks Undo/Redo first on desktop & tablet and MOBILE_DOCK_GROUP_ORDER keeps 5 tools first on phone', () => {
  assert.deepEqual(TOOLBAR_GROUP_ORDER, [
    'history',
    'core',
    'highlighter',
    'marker',
    'pencil',
    'handwriting',
    'tape',
    'image',
    'shapes',
    'ruler',
    'laser',
    'gestures',
    'format',
  ]);
  assert.deepEqual(MOBILE_DOCK_GROUP_ORDER, [
    'core',
    'history',
    'highlighter',
    'marker',
    'pencil',
    'handwriting',
    'tape',
    'image',
    'shapes',
    'ruler',
    'laser',
    'gestures',
    'format',
  ]);
  assert.equal(TOOLBAR_CORE_COLLAPSE_FLOOR, 448);
  assert.equal(TOOLBAR_GROUP_WIDTHS.core, 232);
  assert.equal(TOOLBAR_GROUP_WIDTHS.history, 98);
  assert.equal(TOOLBAR_GROUP_WIDTHS.highlighter, 54);
  assert.equal(TOOLBAR_GROUP_WIDTHS.marker, 54);
  assert.equal(TOOLBAR_GROUP_WIDTHS.pencil, 54);
  assert.equal(TOOLBAR_GROUP_WIDTHS.handwriting, 54);
});

test('mobile quick tools keep all 5 core tools direct even below 352px and include history at >= 352px', () => {
  for (const width of [132, 176, 220, 280, 308, 351]) {
    const tools = resolveMobileQuickTools(width);
    assert.deepEqual(tools, ['pen', 'eraser', 'hand', 'select', 'text'], `width ${width}`);
  }
  for (const width of [352, 360, 375, 390, 412, 430, 440]) {
    const tools = resolveMobileQuickTools(width);
    assert.deepEqual(tools, ['pen', 'eraser', 'hand', 'select', 'text', 'history'], `width ${width}`);
    assert.equal(new Set(tools).size, tools.length);
    assert.ok((tools.length + 2) * 44 <= width || width === 352, `8 controls fit at ${width}`);
  }
  // Default null width (375px iPhone SE) shows all 5 core tools + Undo/Redo + More (8 * 44 = 352 <= 367).
  assert.deepEqual(resolveMobileQuickTools(null), ['pen', 'eraser', 'hand', 'select', 'text', 'history']);
  assert.equal((resolveMobileQuickTools(375).length + 2) * 44, 352);
});

// Smallest width at which the fit check can still show every group:
// chrome + all group widths.
const FULL_FIT_WIDTH =
  70 + ALL_GROUPS.reduce((sum, id) => sum + TOOLBAR_GROUP_WIDTHS[id], 0);

test('unknown width (before first measurement) renders locked 6 primary/secondary groups', () => {
  const layout = resolveToolbarLayout(null);
  assert.deepEqual(layout.visible, [...LOCKED_DIRECT_GROUPS]);
  assert.deepEqual(layout.overflow, [...LOCKED_OVERFLOW_GROUPS]);
  assert.equal(layout.compact, false);
});

test('desktop and tablet landscape brackets (752, 1000, 1212, >= full breakpoint) fit all 6 locked groups directly', () => {
  for (const width of [712, 752, 960, 1000, TOOLBAR_FULL_BREAKPOINT, 1212, 1280, 1492, 1600]) {
    const layout = resolveToolbarLayout(width);
    assert.deepEqual(layout.visible, [...LOCKED_DIRECT_GROUPS], `width ${width}`);
    assert.deepEqual(layout.overflow, [...LOCKED_OVERFLOW_GROUPS], `width ${width}`);
    assert.equal(layout.compact, false, `width ${width}`);
  }
});

test('mid-width brackets (448-663px) keep history + core directly visible and never collapse into active-tool', () => {
  for (const width of [TOOLBAR_CORE_COLLAPSE_FLOOR, 502, TOOLBAR_COMPACT_BREAKPOINT, 610, 640]) {
    const layout = resolveToolbarLayout(width);
    assert.equal(layout.compact, false, `width ${width}`);
    assert.deepEqual(layout.visible.slice(0, 2), ['history', 'core'], `width ${width}`);
    assert.ok(!layout.visible.includes('active-tool'), `core must not collapse at width ${width}`);
  }
  assert.deepEqual(resolveToolbarLayout(448).visible, ['history', 'core']);
  assert.deepEqual(resolveToolbarLayout(502).visible, ['history', 'core', 'highlighter']);
  assert.deepEqual(resolveToolbarLayout(560).visible, ['history', 'core', 'highlighter', 'marker']);
  assert.deepEqual(resolveToolbarLayout(610).visible, ['history', 'core', 'highlighter', 'marker', 'pencil']);
});

test('sub-448px bracket (< 448px) degrades gracefully to history + active-tool or active-tool + More for narrow splits', () => {
  for (const width of [100, TOOLBAR_MINIMAL_CELL_WIDTH, 195, 269]) {
    const layout = resolveToolbarLayout(width);
    assert.equal(layout.compact, true, `width ${width}`);
    assert.deepEqual(layout.visible, ['active-tool'], `width ${width}`);
    assert.ok(layout.overflow.includes('core'), `width ${width}`);
    assert.ok(layout.overflow.includes('history'), `width ${width}`);
  }
  for (const width of [270, 320, 400, 447]) {
    const withHistory = resolveToolbarLayout(width);
    assert.equal(withHistory.compact, true, `width ${width}`);
    assert.deepEqual(withHistory.visible, ['history', 'active-tool'], `width ${width}`);
    assert.ok(withHistory.overflow.includes('core'), `width ${width}`);
    assert.ok(!withHistory.overflow.includes('history'), `width ${width}`);
  }
});

test('compact active secondary tool is represented once and not duplicated in More', () => {
  for (const width of [195, 269, 300, 400]) {
    for (const activeGroup of ['highlighter', 'marker', 'pencil', 'shapes', 'laser'] as const) {
      const layout = resolveToolbarLayout(width, activeGroup);
      assert.ok(layout.visible.includes('active-tool'), `width ${width} group ${activeGroup}`);
      assert.ok(!layout.visible.includes(activeGroup), `width ${width} group ${activeGroup}`);
      assert.ok(!layout.overflow.includes(activeGroup), `width ${width} group ${activeGroup}`);
      assert.ok(layout.overflow.includes('core'), `width ${width} group ${activeGroup}`);
    }
  }
});

test('every tool group is always either visible or in the overflow menu', () => {
  const widths = [null, 100, 150, 195, 270, 319, 320, 360, 447, 448, 480, 559, 560, 640, 712, 752, 960, 1000, 1212, 1600];
  for (const width of widths) {
    const layout = resolveToolbarLayout(width);
    const accounted = new Set<string>(layout.visible);
    for (const group of layout.overflow) accounted.add(group);
    for (const group of ALL_GROUPS) {
      assert.ok(accounted.has(group), `group ${group} missing at width ${width}`);
    }
  }
});

test('the rendered toolbar never exceeds the measured container width above core fit floor or below collapse floor', () => {
  const PADDING_AND_HIDE = 70;
  const MORE_BUTTON = 48;
  for (let width = 180; width <= 1600; width += 20) {
    const layout = resolveToolbarLayout(width);
    const inlineWidth = layout.visible.reduce(
      (sum, id) => sum + TOOLBAR_GROUP_WIDTHS[id],
      0,
    );
    const chrome = PADDING_AND_HIDE + (layout.overflow.length > 0 ? MORE_BUTTON : 0);
    assert.ok(
      chrome + inlineWidth <= width,
      `toolbar (${chrome + inlineWidth}px) exceeds container at width ${width}`,
    );
  }
});

test('group order overflows trailing utility tools before core writing tools', () => {
  assert.equal(TOOLBAR_GROUP_ORDER.indexOf('core') < TOOLBAR_GROUP_ORDER.indexOf('format'), true);
  const layout = resolveToolbarLayout(TOOLBAR_MEDIUM_BREAKPOINT);
  assert.equal(layout.overflow.includes('format'), true);
  assert.equal(layout.overflow.includes('core'), false);
  assert.equal(layout.overflow.includes('history'), false);
});

test('desktop primary sequence fits before the More button', () => {
  const layout = resolveToolbarLayout(TOOLBAR_FULL_BREAKPOINT);
  const directWidth = 70 + 48 + layout.visible.reduce((sum, id) => sum + TOOLBAR_GROUP_WIDTHS[id], 0);
  assert.ok(directWidth <= TOOLBAR_FULL_BREAKPOINT);
  assert.ok(FULL_FIT_WIDTH > directWidth);
});

test('desktop/tablet toolbar places Undo/Redo first while phone dock keeps 5 tools first', async () => {
  const toolbar = await readFile(new URL('../src/components/notebook/NotebookFloatingToolbar.tsx', import.meta.url), 'utf8');
  const keys = [
    'key="undo"',
    'key="redo"',
    'key="pen"',
    'key="eraser"',
    'key="hand"',
    'key="select"',
    'key="text"',
    'key="highlighter"',
    'key="marker"',
    'key="pencil"',
    'key="handwriting-to-text"',
  ];
  const positions = keys.map(key => toolbar.indexOf(key));
  assert.ok(positions.every(position => position >= 0));
  assert.deepEqual([...positions].sort((left, right) => left - right), positions);

  // Phone dock renders core (Pen, Eraser, Hand, Select, Text) then history,
  // while tablet/desktop docks resolve Undo/Redo first via TOOLBAR_GROUP_ORDER.
  assert.match(toolbar, /const usePhoneToolOrder = isPhone \|\| viewportTier === 'phone'/);
  assert.match(toolbar, /\{usePhoneToolOrder && <>\s*\{groupById\.get\('core'\)\?\.items\}\s*\{mobileQuickTools\.includes\('history'\) && groupById\.get\('history'\)\?\.items\}/);
  assert.match(toolbar, /MOBILE_DOCK_GROUP_ORDER\.filter/);
  assert.match(toolbar, /group !== 'core' && !\(group === 'history' && mobileQuickTools\.includes\('history'\)\)/);
});

test('toolbar exposes one Shapes family trigger backed by the complete existing picker', async () => {
  const toolbar = await readFile(new URL('../src/components/notebook/NotebookFloatingToolbar.tsx', import.meta.url), 'utf8');
  assert.equal((toolbar.match(/key="shapes-family"/g) ?? []).length, 1);
  for (const shape of ['rectangle', 'rounded-rectangle', 'ellipse', 'triangle', 'diamond', 'line', 'arrow']) {
    assert.match(toolbar, new RegExp(`id: '${shape}'`));
  }
});

test('fullscreen notebook chrome unifies collapsible floating toolbar and quiet top-right pill', async () => {
  const [renderer, toolbar, appShell] = await Promise.all([
    readFile(new URL('../src/components/notebook/NotebookRenderer.tsx', import.meta.url), 'utf8'),
    readFile(new URL('../src/components/notebook/NotebookFloatingToolbar.tsx', import.meta.url), 'utf8'),
    readFile(new URL('../src/components/layout/AppShell.tsx', import.meta.url), 'utf8'),
  ]);
  const start = renderer.indexOf('aria-label="Fullscreen notebook tools"');
  // Stop before the normal-mode utility header so the assertions only inspect
  // the fullscreen branch itself.
  const end = renderer.indexOf("{!useCompactDocumentChrome && workspaceViewMode !== 'present' && notebookModeLevel !== 2", start);
  assert.ok(start >= 0 && end > start, 'fullscreen toolbar block should be present');
  const fullscreen = renderer.slice(start, end);
  assert.match(renderer, /aria-label="Fullscreen notebook tools"/);
  assert.match(fullscreen, /<NotebookFloatingToolbar[\s\S]*fullscreenToolOnly[\s\S]*availableWidth=\{fullscreenToolbarHostWidth/);
  assert.doesNotMatch(fullscreen, /<NotebookPageUtilities/);
  assert.doesNotMatch(fullscreen, /aria-label="Hide fullscreen tools"/);
  assert.match(fullscreen, /aria-label="Fullscreen workspace controls"/);
  assert.match(fullscreen, /data-testid="exit-fullscreen-pill"/);
  // Desktop fullscreen registers its own Exit Fullscreen pill so AppShell yields its fallback pill cleanly.
  assert.match(renderer, /registerSurfaceFullscreenExit\(\)/);
  assert.doesNotMatch(appShell, /data-testid="fullscreen-hover-bar"/);
  assert.match(appShell, /data-testid="exit-fullscreen-pill"/);
  assert.match(toolbar, /embedded \? 'px-1 py-1' : 'panvas-toolbar-surface panvas-floating-surface px-3 py-2 max-\[599px\]:px-1\.5 max-\[599px\]:py-1'/);
  assert.match(toolbar, /resolveFullscreenToolbarLayout/);
  assert.match(toolbar, /WritingPresetStrip/);
});

test('fullscreen layout prioritizes core, history, and secondary writing tools before trailing utilities', () => {
  const layout = resolveFullscreenToolbarLayout(820);
  assert.deepEqual(layout.visible, [...LOCKED_DIRECT_GROUPS]);
  assert.deepEqual(layout.overflow, [...LOCKED_OVERFLOW_GROUPS]);

  const narrow = resolveFullscreenToolbarLayout(620);
  assert.ok(narrow.visible.includes('core'));
  assert.ok(narrow.visible.includes('pencil'));
  assert.ok(narrow.overflow.includes('shapes'));

  const coreWithHistory = resolveFullscreenToolbarLayout(448);
  assert.deepEqual(coreWithHistory.visible, ['history', 'core']);
  assert.equal(coreWithHistory.compact, false);

  const sub448WithHistory = resolveFullscreenToolbarLayout(340);
  assert.deepEqual(sub448WithHistory.visible, ['history', 'active-tool']);
  assert.equal(sub448WithHistory.compact, true);

  const sub270 = resolveFullscreenToolbarLayout(240, 'laser');
  assert.deepEqual(sub270.visible, ['active-tool']);
  assert.equal(sub270.compact, true);
  assert.ok(!sub270.overflow.includes('laser'));
});

test('fullscreen desktop host exposes all writing tools from available host width', async () => {
  const renderer = await readFile(new URL('../src/components/notebook/NotebookRenderer.tsx', import.meta.url), 'utf8');
  const layout = resolveFullscreenToolbarLayout(900);
  assert.deepEqual(layout.visible, [...LOCKED_DIRECT_GROUPS]);
  assert.match(renderer, /panvas-fullscreen-toolbar-host absolute top-3[^\"]*min-w-0/);
  assert.match(renderer, /left:\s*148/);
  assert.match(renderer, /availableWidth=\{fullscreenToolbarHostWidth/);
  assert.doesNotMatch(renderer, /aria-label="Fullscreen notebook tools"[^>]+left-1\/2/);
});

test('fullscreen measurement host is flex-1 within full header while the painted toolbar surface stays content-width', async () => {
  const [renderer, toolbar] = await Promise.all([
    readFile(new URL('../src/components/notebook/NotebookRenderer.tsx', import.meta.url), 'utf8'),
    readFile(new URL('../src/components/notebook/NotebookFloatingToolbar.tsx', import.meta.url), 'utf8'),
  ]);
  assert.match(renderer, /panvas-fullscreen-toolbar-host[^\"]*top-3[^\"]*items-start/);
  assert.match(renderer, /ref=\{fullscreenToolbarHostRef\}[\s\S]*min-w-0 flex-1 flex justify-center/);
  assert.doesNotMatch(renderer, /panvas-layer-toolbar panvas-floating-surface absolute left-3 right-3/);
  assert.match(toolbar, /fullscreenToolOnly \? 'w-auto max-w-full' : 'w-full'/);
});

test('fullscreen keeps floating toolbar expanded with native < / ... collapse and clean top-right utility pill', async () => {
  const [layoutStore, toolbar, renderer, appShell] = await Promise.all([
    readFile(new URL('../src/stores/layoutStore.ts', import.meta.url), 'utf8'),
    readFile(new URL('../src/components/notebook/NotebookFloatingToolbar.tsx', import.meta.url), 'utf8'),
    readFile(new URL('../src/components/notebook/NotebookRenderer.tsx', import.meta.url), 'utf8'),
    readFile(new URL('../src/components/layout/AppShell.tsx', import.meta.url), 'utf8'),
  ]);
  const start = renderer.indexOf("!useCompactDocumentChrome && workspaceViewMode !== 'present' && notebookModeLevel === 2");
  const end = renderer.indexOf("!useCompactDocumentChrome && workspaceViewMode !== 'present' && notebookModeLevel !== 2", start);
  assert.ok(start > -1 && end > start, 'inspect the desktop fullscreen branch, independently of the mobile header');
  const fullscreen = renderer.slice(start, end);
  // Entering fullscreen preserves expanded toolbar by default and re-observes width when uncollapsing from ...
  assert.doesNotMatch(layoutStore, /enterFocusFullscreen[\s\S]*?isToolbarCollapsed:\s*true/);
  assert.match(toolbar, /data-testid="floating-toolbar-expand"/);
  assert.match(toolbar, /data-testid="floating-toolbar-collapse"/);
  assert.match(toolbar, /\[isToolbarCollapsed,\s*imageSelected,\s*compactTools\]/);
  // Fullscreen Notebook uses unified collapsible toolbar (zero separate Close X) + top-right Page & view + Exit Fullscreen pill
  assert.doesNotMatch(fullscreen, /aria-label="Hide fullscreen tools"/);
  assert.doesNotMatch(renderer, /setFullscreenSurfaceControls/);
  assert.match(renderer, /registerSurfaceFullscreenExit\(\)/);
  assert.match(fullscreen, /data-testid="exit-fullscreen-pill"/);
  assert.doesNotMatch(appShell, /data-testid="fullscreen-top-edge-sensor"/);
  assert.match(appShell, /data-testid="exit-fullscreen-pill"/);
});

test('writing presets are outside the primary toolbar flex flow and prevent swatch ring clipping', async () => {
  const toolbar = await readFile(new URL('../src/components/notebook/NotebookFloatingToolbar.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(toolbar, /groupId === 'core' && showInlineWritingPresets/);
  assert.match(toolbar, /panvas-writing-preset-host[^\"]*absolute[^\"]*top-full/);
  assert.match(toolbar, /panvas-writing-preset-strip flex min-h-10 shrink-0 items-center gap-1 py-1 px-2 max-\[599px\]:min-h-9/);
  assert.match(toolbar, /panvas-toolbar-swatch relative inline-flex h-7 w-7/);
  assert.match(toolbar, /showToolChip=\{usePhoneToolOrder && activeTool !== 'pen'\}/);
  assert.match(toolbar, /asSheet=\{viewportTier === 'phone'\}/);
  assert.match(toolbar, /active:scale-\[0\.97\]/);
});

test('text formatting and writing presets are mutually exclusive contextual surfaces', async () => {
  const toolbar = await readFile(new URL('../src/components/notebook/NotebookFloatingToolbar.tsx', import.meta.url), 'utf8');
  assert.match(toolbar, /<TextFormattingStrip editor=\{editor\} engine=\{engine\} enabled=\{activeTool === 'text'\}/);
  assert.match(toolbar, /if \(!enabled\) return null/);
});

test('Select exposes the existing freehand lasso behavior contextually without adding a primary tool', async () => {
  const toolbar = await readFile(new URL('../src/components/notebook/NotebookFloatingToolbar.tsx', import.meta.url), 'utf8');
  assert.match(toolbar, /showSelectionGuide = !isPhone && activeTool === 'select'/);
  assert.match(toolbar, /aria-label="Select tool options"/);
  assert.match(toolbar, /Lasso Select/);
  assert.match(toolbar, /Click an object, or drag a freeform boundary/);
  assert.equal((toolbar.match(/key="select"/g) ?? []).length, 1);
});

test('recent writing colors stay tool-local, unique, and capped at five', () => {
  const pen = recordRecentColor(['#000000', '#2563eb', '#dc2626', '#16a34a', '#7c3aed'], '#F97316');
  const pencil = recordRecentColor(['#333333', '#2563eb'], '#333333');
  assert.deepEqual(pen, ['#F97316', '#000000', '#2563eb', '#dc2626', '#16a34a']);
  assert.deepEqual(pencil, ['#333333', '#2563eb']);
  assert.notDeepEqual(pen, pencil);
});

test('A5 at 400% and DPR1 renders at native 400% backing resolution', () => {
  const scale = resolveCanvasBackingScale(1, 4, 595, 842);
  assert.equal(scale, 4);
  assert.equal(Math.floor(595 * scale), 2380);
  assert.equal(Math.floor(842 * scale), 3368);
});

test('canvas backing dimensions never exceed dimension or pixel budgets', () => {
  for (const [width, height, dpr, zoom] of [
    [794, 1123, 1, 4],
    [1123, 794, 2, 4],
    [595, 842, 3, 4],
    [4000, 3000, 2, 4],
  ]) {
    const scale = resolveCanvasBackingScale(dpr, zoom, width, height);
    const backingWidth = Math.floor(width * scale);
    const backingHeight = Math.floor(height * scale);
    assert.ok(backingWidth <= MAX_CANVAS_DIMENSION);
    assert.ok(backingHeight <= MAX_CANVAS_DIMENSION);
    assert.ok(backingWidth * backingHeight <= MAX_ACTIVE_CANVAS_PIXELS);
  }
});

test('high-DPR 400% backing remains bounded and active pages exceed inactive previews', async () => {
  const active = resolveCanvasBackingScale(3, 4, 595, 842);
  const inactive = resolveCanvasBackingScale(3, Math.min(4, MAX_INACTIVE_PAGE_RENDER_ZOOM), 595, 842);
  assert.ok(active < 12);
  assert.ok(active > inactive);
  assert.ok(Math.floor(595 * active) * Math.floor(842 * active) <= MAX_ACTIVE_CANVAS_PIXELS);

  const pageView = await readFile(new URL('../src/components/notebook/NotebookPageView.tsx', import.meta.url), 'utf8');
  assert.match(pageView, /notebookEngine\.drawing\.setScaleMultiplier\(renderScale\)/);
  assert.match(pageView, /Math\.min\(renderScale, MAX_INACTIVE_PAGE_RENDER_ZOOM\)/);
  assert.match(pageView, /drawing\.setScaleMultiplier\(Math\.min\(renderScale, MAX_INACTIVE_PAGE_RENDER_ZOOM\)\)/);
});

test('fullscreen utility controls remain toggle buttons rather than drawing-tool state', async () => {
  const utilities = await readFile(new URL('../src/components/notebook/NotebookPageUtilities.tsx', import.meta.url), 'utf8');
  const layers = await readFile(new URL('../src/components/notebook/NotebookLayersControl.tsx', import.meta.url), 'utf8');
  const elements = await readFile(new URL('../src/components/notebook/NotebookElementsControl.tsx', import.meta.url), 'utf8');
  assert.match(utilities, /setIsPdfMenuOpen\(value => !value\)/);
  assert.match(layers, /setIsOpen\(value => !value\)/);
  assert.match(elements, /setIsOpen\(value => !value\)/);
  assert.doesNotMatch(utilities, /setMode|setDrawingTool/);
});

test('insert-page affordance is page-anchored fully outside the paper bounds', async () => {
  const renderer = await readFile(new URL('../src/components/notebook/NotebookRenderer.tsx', import.meta.url), 'utf8');
  assert.match(renderer, /isFocused && workspaceViewMode === 'edit'/);
  assert.match(renderer, /panvas-insert-page-button[^\"]*absolute bottom-0 left-full ml-3[^\"]*h-8 w-8 rounded-full/);
  assert.doesNotMatch(renderer, /<span>Insert page<\/span>/);
  const headerBeforeViewport = renderer.slice(renderer.indexOf('Responsive Floating Header'), renderer.indexOf('Native Scrolling Viewport'));
  assert.doesNotMatch(headerBeforeViewport, /aria-label="Insert page after current page"/);
});

test('resolveViewportTier maps all 5 target device widths and tier boundaries accurately', () => {
  assert.equal(resolveViewportTier(440), 'phone');
  assert.equal(resolveViewportTier(639), 'phone');
  assert.equal(resolveViewportTier(640), 'tablet-portrait');
  assert.equal(resolveViewportTier(960), 'tablet-portrait');
  assert.equal(resolveViewportTier(1024), 'tablet-portrait');
  assert.equal(resolveViewportTier(1025), 'tablet-landscape');
  assert.equal(resolveViewportTier(1032), 'tablet-landscape');
  assert.equal(resolveViewportTier(1280), 'tablet-landscape');
  assert.equal(resolveViewportTier(1281), 'desktop');
  assert.equal(resolveViewportTier(1492), 'desktop');
});

test('inline color and thickness presets stay active for pen, marker, highlighter, and pencil independently of core group visibility', async () => {
  for (const tool of ['pen', 'marker', 'highlighter', 'pencil']) {
    assert.equal(shouldShowInlineWritingPresets(tool, false), true, `${tool} shows inline presets`);
    assert.equal(shouldShowInlineWritingPresets(tool, true), false, `${tool} hides inline presets in H2T`);
  }
  for (const tool of ['eraser', 'text', 'select', 'hand', 'laser']) {
    assert.equal(shouldShowInlineWritingPresets(tool, false), false, `${tool} does not show writing presets`);
  }

  const toolbar = await readFile(new URL('../src/components/notebook/NotebookFloatingToolbar.tsx', import.meta.url), 'utf8');
  assert.match(toolbar, /shouldShowInlineWritingPresets\(/);
  assert.doesNotMatch(toolbar, /showInlineWritingPresets\s*=[\s\S]*layout\.visible\.includes\('(?:primary|core)'\)/);
  assert.match(toolbar, /<WritingToolIcon\s+tool=\{tool\}/);
  assert.match(toolbar, /<WritingToolIcon\s+tool=\{toolName\}/);
});

test('universal startup defaults start in Edit mode with Hand tool selected across all devices', async () => {
  assert.equal(DEFAULT_TOOL_STATE.mode, 'hand');
  assert.equal(new ToolManager().getState().mode, 'hand');
  assert.equal(shouldShowInlineWritingPresets(DEFAULT_TOOL_STATE.mode, false), false);

  const [layoutStoreSource, notebookRendererSource, pdfWorkspaceSource] = await Promise.all([
    readFile(new URL('../src/stores/layoutStore.ts', import.meta.url), 'utf8'),
    readFile(new URL('../src/components/notebook/NotebookRenderer.tsx', import.meta.url), 'utf8'),
    readFile(new URL('../src/components/pdf/PdfWorkspace.tsx', import.meta.url), 'utf8'),
  ]);
  assert.match(layoutStoreSource, /workspaceViewMode:\s*'edit'/);
  assert.match(layoutStoreSource, /workspaceViewMode:\s*'edit'\s*as\s*const/);
  // Every switch to 'read' must be an explicit user button click (no startup/viewport auto-switch).
  for (const source of [notebookRendererSource, pdfWorkspaceSource]) {
    const matches = [...source.matchAll(/setWorkspaceViewMode\('read'\)/g)];
    assert.ok(matches.length >= 1, 'explicit Read mode toggle button should exist');
    for (const match of matches) {
      const idx = match.index ?? 0;
      const context = source.slice(Math.max(0, idx - 30), idx + 40);
      assert.match(context, /onClick=\{\(\)\s*=>\s*setWorkspaceViewMode\('read'\)/);
    }
  }
});
