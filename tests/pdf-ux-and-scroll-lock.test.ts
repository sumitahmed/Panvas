import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import {
  clampPdfSidebarWidth,
  DEFAULT_PDF_SIDEBAR_WIDTH,
  DESKTOP_PDF_CACHE_MAX_BYTES,
  DESKTOP_PDF_CACHE_MAX_PAGES,
  getOrStartPdfPageRender,
  LOW_RAM_PDF_CACHE_MAX_BYTES,
  LOW_RAM_PDF_CACHE_MAX_PAGES,
  MAX_PDF_SIDEBAR_WIDTH,
  MIN_PDF_SIDEBAR_WIDTH,
  PdfRenderCache,
  resolvePdfRenderCacheLimits,
} from '../src/components/pdf/pdfRenderCache.ts';
import { doesContentFitHorizontally, lockScrollDelta } from '../src/lib/scrollAxisLock.ts';

function readRepoFile(relativePath: string): string {
  return readFileSync(path.resolve(import.meta.dirname, '..', relativePath), 'utf8');
}

function fakeBitmap(label: number) {
  let closed = false;
  return {
    label,
    get isClosed() {
      return closed;
    },
    close() {
      closed = true;
    },
  } as unknown as ImageBitmap & { isClosed: boolean };
}

test('clampPdfSidebarWidth clamps persisted bounds [180..420] with safe fallback', () => {
  assert.equal(clampPdfSidebarWidth(Number.NaN), DEFAULT_PDF_SIDEBAR_WIDTH);
  assert.equal(clampPdfSidebarWidth(Number.POSITIVE_INFINITY), DEFAULT_PDF_SIDEBAR_WIDTH);
  assert.equal(clampPdfSidebarWidth(80), MIN_PDF_SIDEBAR_WIDTH);
  assert.equal(clampPdfSidebarWidth(900), MAX_PDF_SIDEBAR_WIDTH);
  assert.equal(clampPdfSidebarWidth(267.6), 268);
});

test('PdfRenderCache enforces desktop/low-RAM LRU page & byte budgets and disposes evicted bitmaps', () => {
  assert.deepEqual(resolvePdfRenderCacheLimits(false), {
    maxPages: DESKTOP_PDF_CACHE_MAX_PAGES,
    maxBytes: DESKTOP_PDF_CACHE_MAX_BYTES,
  });
  assert.deepEqual(resolvePdfRenderCacheLimits(true), {
    maxPages: LOW_RAM_PDF_CACHE_MAX_PAGES,
    maxBytes: LOW_RAM_PDF_CACHE_MAX_BYTES,
  });

  const cache = new PdfRenderCache({ maxPages: 3, maxBytes: 1000 });
  const b1 = fakeBitmap(1);
  const b2 = fakeBitmap(2);
  const b3 = fakeBitmap(3);
  const b4 = fakeBitmap(4);

  assert.equal(cache.set(1, { bitmap: b1, width: 10, height: 10, scale: 1, rotation: 0, bytes: 300 }), true);
  assert.equal(cache.set(2, { bitmap: b2, width: 10, height: 10, scale: 1, rotation: 0, bytes: 300 }), true);
  assert.equal(cache.set(3, { bitmap: b3, width: 10, height: 10, scale: 1, rotation: 0, bytes: 300 }), true);

  // Access page 1 so page 2 becomes the least-recently-used page.
  assert.ok(cache.get(1));

  // Page 4 adds 300B (1200 > 1000 limit and 4 > 3 limit), evicting page 2 first.
  assert.equal(cache.set(4, { bitmap: b4, width: 10, height: 10, scale: 1, rotation: 0, bytes: 300 }), true);
  assert.equal(cache.peek(2), null);
  assert.equal(b2.isClosed, true);
  assert.equal(b1.isClosed, false);
  assert.ok(cache.peek(1));
  assert.ok(cache.peek(3));
  assert.ok(cache.peek(4));
  assert.equal(cache.stats().totalBytes, 900);

  // Oversized single entry is cleanly rejected and disposed without polluting cache.
  const huge = fakeBitmap(99);
  assert.equal(cache.set(99, { bitmap: huge, width: 100, height: 100, scale: 1, rotation: 0, bytes: 2000 }), false);
  assert.equal(huge.isClosed, true);
  assert.equal(cache.stats().count, 3);

  cache.clear();
  assert.equal(cache.stats().count, 0);
  assert.equal(cache.stats().totalBytes, 0);
  assert.equal(b1.isClosed && b3.isClosed && b4.isClosed, true);
});

test('getOrStartPdfPageRender deduplicates concurrent work and avoids cancelling while another subscriber holds refs', async () => {
  let factoryCalls = 0;
  let capturedCanCancel: (() => boolean) | null = null;
  let resolveRender!: () => void;

  const prefetchCtrl = new AbortController();
  const mountCtrl = new AbortController();

  const factory = (canCancel: () => boolean) => {
    factoryCalls += 1;
    capturedCanCancel = canCancel;
    return new Promise<null>((resolve) => {
      resolveRender = () => resolve(null);
    });
  };

  const p1 = getOrStartPdfPageRender('doc-a:page-4:1.0000:0', factory, prefetchCtrl.signal);
  const p2 = getOrStartPdfPageRender('doc-a:page-4:1.0000:0', factory, mountCtrl.signal);

  assert.equal(factoryCalls, 1);
  assert.equal(capturedCanCancel?.(), false);

  // Lookahead prefetch aborts, yet mounted page still needs the render -> do not cancel.
  prefetchCtrl.abort();
  assert.equal(capturedCanCancel?.(), false);

  // Once the final waiter also aborts, cancellation becomes permitted cleanly.
  mountCtrl.abort();
  assert.equal(capturedCanCancel?.(), true);

  resolveRender();
  await Promise.all([p1, p2]);
});

test('doesContentFitHorizontally and lockScrollDelta enforce straight vertical reading without breaking zoomed panning', () => {
  assert.equal(doesContentFitHorizontally(800, 800), true);
  assert.equal(doesContentFitHorizontally(801, 800), true); // <= 1px rounding tolerance
  assert.equal(doesContentFitHorizontally(804, 800), false);

  // Content fits horizontally -> zero horizontal drift regardless of deltaX magnitude
  assert.deepEqual(lockScrollDelta(18, 42, true), { dx: 0, dy: 42 });
  assert.deepEqual(lockScrollDelta(-9, -30, true), { dx: 0, dy: -30 });

  // Zoomed wider than viewport: small vertical-scroll diagonal wobble locks dx=0
  assert.deepEqual(lockScrollDelta(5, 24, false), { dx: 0, dy: 24 });
  // Zoomed wider than viewport: intentional horizontal or diagonal pan stays live
  assert.deepEqual(lockScrollDelta(24, 10, false), { dx: 24, dy: 10 });
  assert.deepEqual(lockScrollDelta(14, 28, false), { dx: 14, dy: 28 });

  // Non-finite values sanitize safely
  assert.deepEqual(lockScrollDelta(Number.NaN, Number.POSITIVE_INFINITY, false), { dx: 0, dy: 0 });
});

test('Stage 2 & 3 source contracts: docked resizable sidebar, lookahead cache, and scroll axis lock are wired', () => {
  const pdfWorkspace = readRepoFile('src/components/pdf/PdfWorkspace.tsx');
  const pdfReaderCss = readRepoFile('src/styles/pdf-reader.css');
  const inputManager = readRepoFile('src/components/notebook/engine/InputManager.ts');
  const notebookRenderer = readRepoFile('src/components/notebook/NotebookRenderer.tsx');

  assert.ok(pdfWorkspace.includes('useIsMobileViewport(767)'));
  assert.ok(pdfWorkspace.includes('panvas-pdf-sidebar--docked'));
  assert.ok(pdfWorkspace.includes('PDF_SIDEBAR_WIDTH_SETTING_KEY'));
  assert.ok(pdfWorkspace.includes('renderPdfPageToCache'));
  assert.ok(pdfWorkspace.includes('clearPdfRenderCache'));
  assert.ok(pdfWorkspace.includes('doesContentFitHorizontally'));
  assert.ok(pdfWorkspace.includes('lockScrollDelta'));
  assert.equal(pdfWorkspace.includes('paddingInline: containerSize.width / 2'), false);

  assert.ok(pdfReaderCss.includes('.panvas-pdf-sidebar--docked'));
  assert.ok(pdfReaderCss.includes('.panvas-pdf-sidebar-resizer'));
  assert.ok(pdfReaderCss.includes('.panvas-pdf-sidebar-backdrop'));
  assert.ok(pdfReaderCss.includes('.dark .panvas-pdf-sidebar:not(.panvas-pdf-sidebar--docked)'));
  assert.ok(pdfReaderCss.includes('.theme-ink .panvas-pdf-sidebar--docked'));

  assert.ok(inputManager.includes('doesContentFitHorizontally'));
  assert.ok(inputManager.includes('lockScrollDelta'));
  assert.ok(notebookRenderer.includes('doesContentFitHorizontally'));
  assert.ok(notebookRenderer.includes('lockScrollDelta'));
  assert.ok(notebookRenderer.includes("overscrollBehaviorX: 'none'"));
  assert.ok(notebookRenderer.includes('.panvas-table-scroll'));
});
