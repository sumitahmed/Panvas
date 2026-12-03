import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

import type {
  WritingToolIconKind,
  WritingToolIconProps,
} from '../src/components/notebook/WritingToolIcons.tsx';

type WritingToolIconsModule = {
  WRITING_TOOL_ICON_META: Record<
    WritingToolIconKind,
    { label: string; silhouette: string }
  >;
  WritingToolIcon: React.ComponentType<WritingToolIconProps>;
  PenToolSvg: React.ComponentType<Omit<WritingToolIconProps, 'tool'>>;
  MarkerToolSvg: React.ComponentType<Omit<WritingToolIconProps, 'tool'>>;
  HighlighterToolSvg: React.ComponentType<Omit<WritingToolIconProps, 'tool'>>;
  PencilToolSvg: React.ComponentType<Omit<WritingToolIconProps, 'tool'>>;
  EraserToolSvg: React.ComponentType<Omit<WritingToolIconProps, 'tool'>>;
};

async function loadIconsModule(): Promise<WritingToolIconsModule> {
  const server = await createServer({
    configFile: false,
    root: process.cwd(),
    logLevel: 'silent',
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, watch: null, ws: false, hmr: false },
    resolve: { alias: { '@': path.resolve('src') } },
  });
  try {
    return (await server.ssrLoadModule(
      '/src/components/notebook/WritingToolIcons.tsx',
    )) as WritingToolIconsModule;
  } finally {
    await server.close();
  }
}

function extractPathDs(svgMarkup: string): string[] {
  return [...svgMarkup.matchAll(/<path[^>]*\sd="([^"]+)"/g)].map((m) => m[1]);
}

const ALL_TOOLS: WritingToolIconKind[] = [
  'pen',
  'marker',
  'highlighter',
  'pencil',
  'eraser',
];

const INK_TOOLS: WritingToolIconKind[] = [
  'pen',
  'marker',
  'highlighter',
  'pencil',
];

test('WRITING_TOOL_ICON_META declares 5 distinct silhouettes and labels', async () => {
  const { WRITING_TOOL_ICON_META } = await loadIconsModule();

  assert.deepEqual(Object.keys(WRITING_TOOL_ICON_META).sort(), [...ALL_TOOLS].sort());
  const silhouettes = ALL_TOOLS.map((tool) => WRITING_TOOL_ICON_META[tool].silhouette);
  assert.equal(new Set(silhouettes).size, 5);
  assert.deepEqual(silhouettes, [
    'fountain-nib',
    'chisel-marker',
    'wedge-highlighter',
    'graphite-pencil',
    'angled-eraser',
  ]);
  for (const tool of ALL_TOOLS) {
    assert.ok(WRITING_TOOL_ICON_META[tool].label.trim().length > 0);
  }
});

test('WritingToolIcons uses native lucide-react icons with distinct silhouettes for Pen and Marker', async () => {
  const source = await readFile(
    path.resolve('src/components/notebook/WritingToolIcons.tsx'),
    'utf8',
  );
  assert.match(source, /from 'lucide-react'/);
  for (const iconName of ['PenTool', 'Brush', 'Highlighter', 'Pencil', 'Eraser']) {
    assert.match(source, new RegExp(`\\b${iconName}\\b`));
  }

  const { PenToolSvg, MarkerToolSvg } = await loadIconsModule();
  const penMarkup = renderToStaticMarkup(React.createElement(PenToolSvg, { color: '#2563eb' }));
  const markerMarkup = renderToStaticMarkup(React.createElement(MarkerToolSvg, { color: '#2563eb' }));

  assert.notEqual(penMarkup, markerMarkup);
  assert.match(penMarkup, /lucide-pen-tool/);
  assert.match(markerMarkup, /lucide-brush/);
  const penPaths = new Set(extractPathDs(penMarkup));
  const markerPaths = extractPathDs(markerMarkup);
  assert.ok(penPaths.size >= 1, 'PenToolSvg should render native Lucide paths');
  assert.ok(markerPaths.length >= 1, 'MarkerToolSvg should render native Lucide paths');
  for (const d of markerPaths) {
    assert.equal(penPaths.has(d), false, `Marker path "${d}" must not duplicate Pen path`);
  }
  assert.match(penMarkup, /data-silhouette="fountain-nib"/);
  assert.match(markerMarkup, /data-silhouette="chisel-marker"/);
});

test('all 5 writing tool icons satisfy uniform Lucide geometry, panvas-tool-glyph, accessibility, ink bar, and active state', async () => {
  const mod = await loadIconsModule();
  const directComponents: Record<WritingToolIconKind, React.ComponentType<Omit<WritingToolIconProps, 'tool'>>> = {
    pen: mod.PenToolSvg,
    marker: mod.MarkerToolSvg,
    highlighter: mod.HighlighterToolSvg,
    pencil: mod.PencilToolSvg,
    eraser: mod.EraserToolSvg,
  };

  const monochromeMarkups = new Set<string>();

  for (const tool of ALL_TOOLS) {
    const DirectSvg = directComponents[tool];
    const viaWrapper = renderToStaticMarkup(React.createElement(mod.WritingToolIcon, { tool }));
    const direct = renderToStaticMarkup(React.createElement(DirectSvg, {}));

    assert.equal(viaWrapper, direct, `WritingToolIcon({ tool: '${tool}' }) must match its dedicated component`);
    monochromeMarkups.add(direct);

    // Uniform Lucide geometry, accessibility, and .dark/.theme-ink glyph hook
    assert.match(direct, /^<svg\b/);
    assert.match(direct, /viewBox="0 0 24 24"/);
    assert.match(direct, /width="18"/);
    assert.match(direct, /height="18"/);
    assert.match(direct, /stroke="currentColor"/);
    assert.match(direct, /stroke-width="1\.75"/);
    assert.match(direct, /stroke-linecap="round"/);
    assert.match(direct, /stroke-linejoin="round"/);
    assert.match(direct, /aria-hidden="true"/);
    assert.match(direct, /focusable="false"/);
    assert.match(direct, /class="[^"]*\bpanvas-tool-glyph\b[^"]*"/);
    assert.match(direct, new RegExp(`data-tool="${tool}"`));

    // Custom className preserves panvas-tool-glyph and respects size/strokeWidth overrides
    const custom = renderToStaticMarkup(
      React.createElement(mod.WritingToolIcon, {
        tool,
        size: 20,
        strokeWidth: 2,
        className: 'shrink-0',
      }),
    );
    assert.match(custom, /\bpanvas-tool-glyph\b/);
    assert.match(custom, /\bshrink-0\b/);
    assert.match(custom, /width="20"/);
    assert.match(custom, /height="20"/);
    assert.match(custom, /stroke-width="2"/);

    // Ink accent bar is rendered on ink tools while keeping SVG stroke on currentColor
    const colored = renderToStaticMarkup(
      React.createElement(mod.WritingToolIcon, {
        tool,
        color: '#dc2626',
      }),
    );
    assert.match(colored, /stroke="currentColor"/);
    if (INK_TOOLS.includes(tool)) {
      assert.match(colored, /^<span class="relative inline-flex flex-col items-center justify-center">/);
      assert.match(colored, /class="[^"]*\bpanvas-tool-ink-bar\b[^"]*"/);
      assert.match(colored, /background-color:#dc2626/);
    } else {
      assert.doesNotMatch(colored, /panvas-tool-ink-bar/);
    }

    // Active state sets data-active="true" on the SVG glyph
    const active = renderToStaticMarkup(
      React.createElement(mod.WritingToolIcon, {
        tool,
        color: '#dc2626',
        active: true,
      }),
    );
    assert.match(active, /data-active="true"/);
    assert.notEqual(active, colored, `${tool} active state must render distinct data-active attribute`);
  }

  assert.equal(monochromeMarkups.size, 5, 'All 5 tools must produce distinct monochrome SVG silhouettes');
});

test('WritingToolIcons.tsx contains zero hardcoded hex colors or TODO placeholders', async () => {
  const source = await readFile(
    path.resolve('src/components/notebook/WritingToolIcons.tsx'),
    'utf8',
  );
  assert.doesNotMatch(source, /#[0-9a-fA-F]{3,8}\b/);
  assert.doesNotMatch(source, /\b(TODO|FIXME|XXX|PLACEHOLDER)\b/i);
});
