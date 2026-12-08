import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import {
  DEFAULT_PDF_HIGHLIGHT_COLOR,
  DEFAULT_PDF_RECENT_HIGHLIGHT_COLORS,
  getPdfHighlightColorLabel,
  loadRecentPdfHighlightColors,
  normalizePdfHighlightHex,
  PDF_RECENT_HIGHLIGHT_STORAGE_KEY,
  recordRecentPdfHighlightColor,
  saveRecentPdfHighlightColors,
} from '../src/components/pdf/pdfTextHighlight.ts';

function readSource(relativePath: string): Promise<string> {
  return readFile(new URL(relativePath, import.meta.url), 'utf8');
}

test('normalizePdfHighlightHex and recordRecentPdfHighlightColor maintain a deduplicated 5-color MRU list', () => {
  assert.equal(normalizePdfHighlightHex(' #F0A '), '#ff00aa');
  assert.equal(normalizePdfHighlightHex('  #4ADE80 '), '#4ade80');
  assert.equal(normalizePdfHighlightHex('not-a-hex'), null);

  // Promoting an existing swatch moves it to index 0 case-insensitively without duplicates
  const promoted = recordRecentPdfHighlightColor(DEFAULT_PDF_RECENT_HIGHLIGHT_COLORS, '#60A5FA');
  assert.deepEqual(promoted, ['#60a5fa', '#facc15', '#4ade80', '#f472b6', '#c084fc']);

  // Inserting a custom hex puts it at index 0 and drops the oldest (5th) swatch
  const withCustom = recordRecentPdfHighlightColor(promoted, '#FF6B00');
  assert.deepEqual(withCustom, ['#ff6b00', '#60a5fa', '#facc15', '#4ade80', '#f472b6']);
  assert.equal(withCustom.length, 5);

  // Promoting shorthand #0f0 normalizes before deduplicating
  const withShort = recordRecentPdfHighlightColor(['#00ff00', '#111111', '#222222', '#333333', '#444444'], '#222222');
  assert.deepEqual(withShort, ['#222222', '#00ff00', '#111111', '#333333', '#444444']);

  assert.equal(getPdfHighlightColorLabel('#4ADE80'), 'Green');
  assert.equal(getPdfHighlightColorLabel('#ff6b00'), 'Custom #FF6B00');
});

test('loadRecentPdfHighlightColors and saveRecentPdfHighlightColors persist cleanly with corrupt fallback', () => {
  const map = new Map<string, string>();
  const storage = {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v); },
  };

  assert.deepEqual(loadRecentPdfHighlightColors(storage), [...DEFAULT_PDF_RECENT_HIGHLIGHT_COLORS]);

  const saved = saveRecentPdfHighlightColors(['#ff5500', '#4ade80', '#FF5500', '#123'], storage);
  assert.deepEqual(saved, ['#ff5500', '#4ade80', '#112233']);
  assert.deepEqual(
    loadRecentPdfHighlightColors(storage),
    ['#ff5500', '#4ade80', '#112233', '#facc15', '#60a5fa'],
  );

  map.set(PDF_RECENT_HIGHLIGHT_STORAGE_KEY, '{not-json');
  assert.deepEqual(loadRecentPdfHighlightColors(storage), [...DEFAULT_PDF_RECENT_HIGHLIGHT_COLORS]);
});

test('PdfTextSelectionMenu renders minimal Highlight + Copy popover by default and expands 5 MRU swatches + custom palette on click', async () => {
  const storageMap = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (k: string) => storageMap.get(k) ?? null,
    setItem: (k: string, v: string) => { storageMap.set(k, String(v)); },
    removeItem: (k: string) => { storageMap.delete(k); },
    clear: () => { storageMap.clear(); },
    key: () => null,
    get length() { return storageMap.size; },
  };
  (globalThis as any).window = (globalThis as any).window ?? { devicePixelRatio: 1, localStorage: (globalThis as any).localStorage };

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
        name: 'pdf-selection-popover-stubs',
        enforce: 'pre',
        resolveId(id) {
          const norm = id.replaceAll('\\', '/');
          if (norm === 'pdfjs-dist' || norm.endsWith('/pdfjs-dist')) return '\0mock-pdfjs';
          if (norm.includes('pdf.worker.min.mjs?url')) return '\0mock-worker';
          if (norm === 'dompurify') return '\0mock-dompurify';
          if (norm.includes('supabase/client') || norm === '@supabase/supabase-js') return '\0mock-supabase';
          return null;
        },
        load(id) {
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
    const { PdfTextSelectionMenu } = await server.ssrLoadModule('/src/components/pdf/PdfWorkspace.tsx');

    // 1. Default collapsed popover: Highlight + Copy icons ONLY, no swatches, no Comment button
    const defaultHtml = renderToStaticMarkup(
      React.createElement(PdfTextSelectionMenu, {
        mode: 'popover',
        x: 120,
        y: 220,
        activeColor: DEFAULT_PDF_HIGHLIGHT_COLOR,
        recentColors: DEFAULT_PDF_RECENT_HIGHLIGHT_COLORS,
        isTrayOpen: false,
        onToggleTray: () => {},
        onSelectColor: () => {},
        onCopy: () => {},
        onDismiss: () => {},
      }),
    );

    assert.match(defaultHtml, /data-testid="pdf-text-selection-popover"/);
    assert.match(defaultHtml, /data-testid="pdf-selection-highlight-btn"/);
    assert.match(defaultHtml, /aria-label="Highlight"/);
    assert.match(defaultHtml, /data-testid="pdf-selection-highlight-accent"/);
    assert.match(defaultHtml, /data-testid="pdf-selection-copy-btn"/);
    assert.match(defaultHtml, /aria-label="Copy"/);
    assert.doesNotMatch(defaultHtml, /data-testid="pdf-selection-highlight-tray"/);
    assert.doesNotMatch(defaultHtml, /pdf-selection-swatch-/);
    assert.doesNotMatch(defaultHtml, /pdf-selection-custom-color-btn/);
    assert.doesNotMatch(defaultHtml, /pdf-selection-note-btn|MessageSquarePlus|Highlight and add note/);

    // 2. Expanded tray: 5 MRU swatches + 1 custom color palette trigger + native color input
    const mruColors = ['#ff6b00', '#60a5fa', '#facc15', '#4ade80', '#f472b6'];
    const expandedHtml = renderToStaticMarkup(
      React.createElement(PdfTextSelectionMenu, {
        mode: 'popover',
        x: 120,
        y: 220,
        activeColor: '#ff6b00',
        recentColors: mruColors,
        isTrayOpen: true,
        onToggleTray: () => {},
        onSelectColor: () => {},
        onCopy: () => {},
        onDismiss: () => {},
      }),
    );

    assert.match(expandedHtml, /data-testid="pdf-selection-highlight-tray"/);
    const swatchMatches = expandedHtml.match(/data-testid="pdf-selection-swatch-/g) ?? [];
    assert.equal(swatchMatches.length, 5, 'Expanded highlight tray renders strictly 5 MRU swatches');
    assert.match(expandedHtml, /data-testid="pdf-selection-swatch-ff6b00"/);
    assert.match(expandedHtml, /panvas-pdf-hl-swatch-btn--active/);
    assert.match(expandedHtml, /data-testid="pdf-selection-custom-color-btn"/);
    assert.match(expandedHtml, /type="color"/);
    assert.match(expandedHtml, /aria-label="Custom highlight color"/);
  } finally {
    await server.close();
  }
});

test('PdfWorkspace preserves captured selection payload across custom color commits and removes Comment button completely', async () => {
  const pdfWorkspace = await readSource('../src/components/pdf/PdfWorkspace.tsx');
  assert.doesNotMatch(pdfWorkspace, /MessageSquarePlus|pdf-selection-note-btn|pdf-context-note-btn|Highlight &amp; Add Note/);
  assert.match(pdfWorkspace, /applyTextSelectionHighlightRef\.current\(currentMenu\.payload, hex\)/);
  assert.match(pdfWorkspace, /applyTextSelectionHighlight\(textSelectionMenu\.payload, hex\)/);
  assert.match(pdfWorkspace, /useLayoutEffect\(/);
});
