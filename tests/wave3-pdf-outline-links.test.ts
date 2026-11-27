import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import {
  buildPdfOutlineTree,
  extractPdfPageLinks,
  findActiveOutlineNodeId,
  findOutlineAncestorIds,
  resolvePdfDestinationPage,
  sanitizePdfExternalUrl,
  type PdfOutlineNode,
} from '../src/components/pdf/pdfLinksAndOutline.ts';

function readSource(relativePath: string): Promise<string> {
  return readFile(new URL(relativePath, import.meta.url), 'utf8');
}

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
    ssr: { noExternal: ['pdfjs-dist'] },
    plugins: [
      {
        name: 'wave3-pdf-stubs',
        enforce: 'pre',
        resolveId(id) {
          const norm = id.replaceAll('\\', '/');
          if (norm === 'pdfjs-dist' || norm.endsWith('/pdfjs-dist')) return '\0mock-pdfjs-dist';
          if (norm.includes('useEngineState')) return '\0mock-engine-state';
          return null;
        },
        load(id) {
          if (id === '\0mock-pdfjs-dist') {
            return 'export class TextLayer { constructor() {} async render() {} cancel() {} }';
          }
          if (id === '\0mock-engine-state') {
            return 'export function useToolState(engine) { return engine?.tools?.getState ? engine.tools.getState() : { mode: "hand" }; }';
          }
          return null;
        },
      },
    ],
  });
  return sharedServerPromise;
}

test.after(async () => {
  if (sharedServerPromise) {
    const server = await sharedServerPromise;
    await server.close();
  }
});

test('sanitizePdfExternalUrl enforces strict https:, http:, and mailto: whitelist', () => {
  assert.equal(sanitizePdfExternalUrl('https://panvas.app/docs?page=2#sec'), 'https://panvas.app/docs?page=2#sec');
  assert.equal(sanitizePdfExternalUrl('  HTTP://Example.COM/path  '), 'http://example.com/path');
  assert.equal(sanitizePdfExternalUrl('mailto:study@panvas.app'), 'mailto:study@panvas.app');

  for (const unsafe of [
    'javascript:alert(1)',
    'JAVASCRIPT:void(0)',
    'java\tscript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
    'file:///C:/Users/secret.txt',
    '/relative/path',
    'relative.html',
    '//evil.example.com/phish',
    'mailto:',
    '   ',
    '',
    null,
    undefined,
    123,
  ]) {
    assert.equal(sanitizePdfExternalUrl(unsafe), null, `Expected unsafe URL to be rejected: ${String(unsafe)}`);
  }
});

test('resolvePdfDestinationPage resolves named string, explicit array, and handles errors cleanly', async () => {
  const refA = { num: 10, gen: 0 };
  const refB = { num: 24, gen: 0 };
  const refBad = { num: 999, gen: 0 };
  const mockDoc = {
    async getDestination(name: string) {
      if (name === 'sec-intro') return [refA, { name: 'XYZ' }, 0, 700, null];
      return null;
    },
    async getPageIndex(ref: unknown) {
      if (ref === refA) return 0;
      if (ref === refB) return 4;
      throw new Error('Unknown ref');
    },
  };

  assert.equal(await resolvePdfDestinationPage(mockDoc as any, 'sec-intro'), 1);
  assert.equal(await resolvePdfDestinationPage(mockDoc as any, [refB, { name: 'Fit' }]), 5);
  assert.equal(await resolvePdfDestinationPage(mockDoc as any, [2]), 3);
  assert.equal(await resolvePdfDestinationPage(mockDoc as any, 'missing'), null);
  assert.equal(await resolvePdfDestinationPage(mockDoc as any, [refBad]), null);
  assert.equal(await resolvePdfDestinationPage(mockDoc as any, null), null);
});

test('buildPdfOutlineTree normalizes hierarchy, sanitizes URLs, and findActiveOutlineNodeId picks deepest matching node', async () => {
  const refs = new Map<string, number>([
    ['r1', 0],
    ['r2', 2],
    ['r3', 4],
    ['r4', 8],
  ]);
  const mockDoc = {
    async getOutline() {
      return [
        {
          title: 'Chapter 1',
          dest: [{ id: 'r1' }],
          url: null,
          items: [
            { title: '1.1 Overview', dest: 'dest-1-1', url: null, items: [] },
            { title: '1.2 Deep Dive', dest: [{ id: 'r3' }], url: null, items: [] },
          ],
        },
        {
          title: 'External Reference',
          dest: null,
          url: 'https://example.org/reference',
          items: [],
        },
        {
          title: 'Unsafe Script Link',
          dest: null,
          url: null,
          unsafeUrl: 'javascript:alert(1)',
          items: [],
        },
        {
          title: 'Chapter 2',
          dest: [{ id: 'r4' }],
          url: null,
          items: [],
        },
      ];
    },
    async getDestination(name: string) {
      if (name === 'dest-1-1') return [{ id: 'r2' }];
      return null;
    },
    async getPageIndex(ref: { id: string }) {
      const idx = refs.get(ref.id);
      if (idx === undefined) throw new Error('missing');
      return idx;
    },
  };

  const tree = await buildPdfOutlineTree(mockDoc as any);
  assert.equal(tree.length, 4);
  assert.equal(tree[0].pageNumber, 1);
  assert.equal(tree[0].items[0].pageNumber, 3);
  assert.equal(tree[0].items[1].pageNumber, 5);
  assert.equal(tree[1].url, 'https://example.org/reference');
  assert.equal(tree[2].url, null);
  assert.equal(tree[3].pageNumber, 9);

  assert.equal(findActiveOutlineNodeId(tree, 0), null);
  assert.equal(findActiveOutlineNodeId(tree, 1), tree[0].id);
  assert.equal(findActiveOutlineNodeId(tree, 3), tree[0].items[0].id);
  assert.equal(findActiveOutlineNodeId(tree, 4), tree[0].items[0].id);
  assert.equal(findActiveOutlineNodeId(tree, 5), tree[0].items[1].id);
  assert.equal(findActiveOutlineNodeId(tree, 12), tree[3].id);
  assert.deepEqual(findOutlineAncestorIds(tree, tree[0].items[1].id), [tree[0].id]);

  // Same-page parent + child picks deeper child
  const samePageTree: PdfOutlineNode[] = [
    {
      id: 'p1',
      title: 'Part 1',
      pageNumber: 4,
      url: null,
      items: [{ id: 'p1-1', title: 'Section 1.1', pageNumber: 4, url: null, items: [] }],
    },
  ];
  assert.equal(findActiveOutlineNodeId(samePageTree, 4), 'p1-1');
});

test('extractPdfPageLinks projects rects, handles internal/external links, and drops unsafe URLs', () => {
  const viewport = {
    convertToViewportRectangle(rect: number[]) {
      // Simulate Y-flip in a 800px-tall page
      return [rect[0], 800 - rect[3], rect[2], 800 - rect[1]];
    },
  };

  const links = extractPdfPageLinks(
    [
      { id: 'l1', subtype: 'Link', rect: [50, 700, 150, 720], dest: 'fig-2' },
      { id: 'l2', subtype: 'Link', rect: [100, 600, 220, 620], url: 'https://arxiv.org/abs/1234.5678' },
      { id: 'l3', subtype: 'Link', rect: [100, 500, 220, 520], unsafeUrl: 'javascript:alert(1)' },
      { id: 'l4', subtype: 'Link', rect: [100, 400, 220, 420], url: 'data:text/html,evil' },
      { id: 'l5', subtype: 'Widget', rect: [10, 10, 40, 40], url: 'https://ignored.com' },
      { id: 'l6', subtype: 'Link', rect: [10, 10, 10, 40], url: 'https://zero-width.com' },
    ],
    viewport,
  );

  assert.equal(links.length, 2);
  assert.deepEqual(links[0], {
    id: 'l1',
    rect: { left: 50, top: 80, width: 100, height: 20 },
    kind: 'internal',
    dest: 'fig-2',
    pageNumber: null,
    title: 'Jump to linked section',
  });
  assert.deepEqual(links[1], {
    id: 'l2',
    rect: { left: 100, top: 180, width: 120, height: 20 },
    kind: 'external',
    url: 'https://arxiv.org/abs/1234.5678',
    title: 'https://arxiv.org/abs/1234.5678',
  });
});

test('PdfLinkLayer renders safe interactive/non-interactive overlays and PdfWorkspace preserves Edit-mode ink safety', async () => {
  const server = await getTestServer();
  const { PdfLinkLayer } = await server.ssrLoadModule('/src/components/pdf/PdfLinkLayer.tsx');

  const sampleLinks = [
    { id: 'ext-1', rect: { left: 10, top: 20, width: 80, height: 16 }, kind: 'external', url: 'https://panvas.app', title: 'Panvas' },
    { id: 'int-1', rect: { left: 10, top: 50, width: 80, height: 16 }, kind: 'internal', dest: 'ch-2', title: 'Chapter 2' },
  ];

  const interactiveHtml = renderToStaticMarkup(
    React.createElement(PdfLinkLayer, { links: sampleLinks, scale: 2, interactive: true }),
  );
  assert.match(interactiveHtml, /panvas-pdf-link-layer--interactive/);
  assert.match(interactiveHtml, /rel="noopener noreferrer"/);
  assert.match(interactiveHtml, /href="https:\/\/panvas\.app\/"/);
  assert.match(interactiveHtml, /left:20px;top:40px;width:160px;height:32px/);

  const nonInteractiveHtml = renderToStaticMarkup(
    React.createElement(PdfLinkLayer, { links: sampleLinks, scale: 1, interactive: false }),
  );
  assert.doesNotMatch(nonInteractiveHtml, /panvas-pdf-link-layer--interactive/);
  assert.match(nonInteractiveHtml, /aria-hidden="true"/);

  const [workspaceSrc, pageRendererSrc, sidebarSrc] = await Promise.all([
    readSource('../src/components/pdf/PdfWorkspace.tsx'),
    readSource('../src/components/pdf/PdfPageRenderer.tsx'),
    readSource('../src/components/pdf/PdfThumbnailSidebar.tsx'),
  ]);

  assert.match(workspaceSrc, /interactiveLinks = workspaceViewMode !== 'edit' \|\| toolState\.mode === 'hand'/);
  assert.match(workspaceSrc, /onNavigatePage=\{navigateToPage\}/);
  assert.match(workspaceSrc, /interactiveLinks=\{interactiveLinks\}/);
  assert.match(workspaceSrc, /pointerEvents: workspaceViewMode !== 'edit' \? 'none' : undefined/);
  assert.match(pageRendererSrc, /page\.getAnnotations/);
  assert.match(pageRendererSrc, /canvas\.width = 0;\s*\n\s*canvas\.height = 0;/);
  assert.match(pageRendererSrc, /loadedPage\?\.cleanup\?\.\(\)/);
  assert.match(sidebarSrc, /No outline in this PDF\./);
  assert.match(sidebarSrc, /panvas-pdf-outline-btn--active/);
  assert.equal((sidebarSrc.match(/setTab\('Outline'\)/g) ?? []).length, 1);
});
