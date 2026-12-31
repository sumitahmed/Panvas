import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { getExactSectionNotebookPages } from '../src/lib/sectionScope.ts';
import {
  UNIFIED_PEN_QUICK_THICKNESS_PRESETS,
  UNIFIED_STROKE_SIZE_MAX,
  UNIFIED_STROKE_SIZE_MIN,
  UNIFIED_STROKE_SIZE_PRESETS,
  UNIFIED_STROKE_SIZE_STEP,
} from '../src/components/notebook/strokeSizePresets.ts';
import { analyzeCircleGesture } from '../src/components/notebook/engine/circleSelectGesture.ts';
import { PdfRenderCache } from '../src/components/pdf/pdfRenderCache.ts';
import { drawingSnapshotJson, rememberDrawingSnapshotJson } from '../src/services/storage/drawingSnapshotJson.ts';
import { exportNotebookPdf } from '../src/services/pdf/notebookPdfExport.ts';
import { planPdfAnnotationRemap } from '../src/services/pdf/pdfPageEditor.ts';
import { WriteQueue } from '../electron/ipc/write-queue.ts';
import type { NotebookPage } from '../src/types/notebook.ts';
import type { Stroke } from '../src/components/notebook/engine/drawingTypes.ts';

function makePage(id: string, sectionId: string, overrides: Partial<NotebookPage> = {}): NotebookPage {
  return {
    id,
    notebookId: 'nb-1',
    sectionId,
    title: id,
    type: 'default',
    order: 0,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

test('getExactSectionNotebookPages updates only direct section pages (no sub-sections, parents, or siblings)', () => {
  const pages: NotebookPage[] = [
    makePage('parent-1', 'sec-parent'),
    makePage('parent-2', 'sec-parent'),
    makePage('parent-pdf', 'sec-parent', { type: 'pdf', pdfDataId: 'pdf-1' }),
    makePage('parent-deleted', 'sec-parent', { deletedAt: 123 }),
    makePage('child-1', 'sec-child'),
    makePage('grandchild-1', 'sec-grandchild'),
    makePage('sibling-1', 'sec-sibling'),
  ];
  const matched = getExactSectionNotebookPages(pages, 'sec-parent').map(p => p.id);
  assert.deepEqual(matched, ['parent-1', 'parent-2']);
  assert.deepEqual(getExactSectionNotebookPages(pages, 'sec-child').map(p => p.id), ['child-1']);
  assert.deepEqual(getExactSectionNotebookPages(pages, null), []);
});

test('pen and lasso/selection share identical stroke size presets and 0.1px step', () => {
  assert.deepEqual([...UNIFIED_PEN_QUICK_THICKNESS_PRESETS], [1.2, 2.4, 3.6]);
  assert.deepEqual([...UNIFIED_STROKE_SIZE_PRESETS], [1.2, 2.4, 3.6, 6]);
  assert.equal(UNIFIED_STROKE_SIZE_MIN, 0.5);
  assert.equal(UNIFIED_STROKE_SIZE_MAX, 20);
  assert.equal(UNIFIED_STROKE_SIZE_STEP, 0.1);
});

test('analyzeCircleGesture rejects small handwriting loops like o/0/circled digits', () => {
  const smallLoop = Array.from({ length: 18 }, (_, i) => {
    const a = (i / 17) * Math.PI * 2;
    return { x: 100 + Math.cos(a) * 18, y: 100 + Math.sin(a) * 14, pressure: 0.5, t: i * 16 };
  });
  assert.equal(analyzeCircleGesture(smallLoop, 1).isCircle, false);

  const deliberateLoop = Array.from({ length: 32 }, (_, i) => {
    const a = (i / 31) * Math.PI * 2;
    return { x: 100 + Math.cos(a) * 60, y: 100 + Math.sin(a) * 50, pressure: 0.5, t: i * 20 };
  });
  assert.equal(analyzeCircleGesture(deliberateLoop, 1).isCircle, true);
});

test('PdfRenderCache protects visible pages from eviction and clears stale zoom scales', () => {
  const closed: number[] = [];
  const makeBitmap = (id: number) => ({ width: 100, height: 100, close: () => { closed.push(id); } }) as unknown as ImageBitmap;

  const cache = new PdfRenderCache({ maxPages: 3, maxBytes: 12_000 });
  assert.equal(cache.set(1, { bitmap: makeBitmap(1), width: 100, height: 100, scale: 1.5, rotation: 0, bytes: 4_000 }), true);
  assert.equal(cache.set(2, { bitmap: makeBitmap(2), width: 100, height: 100, scale: 1.5, rotation: 0, bytes: 4_000 }), true);
  assert.equal(cache.set(3, { bitmap: makeBitmap(3), width: 100, height: 100, scale: 1.5, rotation: 0, bytes: 4_000 }), true);
  cache.setProtectedPages([1]);
  assert.equal(cache.set(4, { bitmap: makeBitmap(4), width: 100, height: 100, scale: 2.0, rotation: 0, bytes: 4_000 }), true);
  assert.ok(cache.peek(1), 'protected page 1 must survive eviction');
  assert.equal(cache.peek(2), null, 'oldest unprotected page 2 must be evicted');
  assert.ok(closed.includes(2));

  cache.evictStaleScale(2.0, 0.08);
  assert.equal(cache.peek(1), null, 'stale 1.5x entry evicted when zoom moves to 2.0x');
  assert.ok(cache.peek(4), 'matching 2.0x entry preserved');
  cache.clear();
});

test('drawingSnapshotJson caps retained cached strings to 4 entries', () => {
  const objs = Array.from({ length: 6 }, (_, i) => ({ marker: i }));
  objs.forEach((o, i) => rememberDrawingSnapshotJson(o, `{"cached":${i}}`));
  assert.equal(drawingSnapshotJson(objs[0]), '{"marker":0}', 'oldest entry evicted from WeakMap ring');
  assert.equal(drawingSnapshotJson(objs[1]), '{"marker":1}', 'second oldest entry evicted from WeakMap ring');
  assert.equal(drawingSnapshotJson(objs[5]), '{"cached":5}', 'newest entry remains cached');
});

test('WriteQueue allows newly queued foreground save to preempt remaining background writes', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'panvas-wq-'));
  try {
    const queue = new WriteQueue();
    const order: string[] = [];
    const bg1 = queue.enqueue(path.join(dir, 'bg1.txt'), 'b1', 'background').then(() => order.push('bg1'));
    const bg2 = queue.enqueue(path.join(dir, 'bg2.txt'), 'b2', 'background').then(() => order.push('bg2'));
    const bg3 = queue.enqueue(path.join(dir, 'bg3.txt'), 'b3', 'background').then(() => order.push('bg3'));
    const fg = queue.enqueue(path.join(dir, 'fg.txt'), 'f1', 'foreground').then(() => order.push('fg'));
    await Promise.all([bg1, bg2, bg3, fg]);
    const bgOrder = order.filter((item) => item.startsWith('bg'));
    assert.deepEqual(bgOrder, ['bg1', 'bg2', 'bg3'], `background writes must remain FIFO, got ${order.join(',')}`);
    assert.ok(
      order.indexOf('fg') < order.indexOf('bg2') && order.indexOf('fg') < order.indexOf('bg3'),
      `expected foreground write to preempt bg2/bg3, got ${order.join(',')}`,
    );
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('planPdfAnnotationRemap preserves page mappings for reorder, duplicate, and delete', () => {
  const reorder = planPdfAnnotationRemap(4, { type: 'reorder', fromIndex: 0, toIndex: 2 }, 1);
  assert.deepEqual(reorder.entries.map(s => s.sourcePageNumber), [2, 3, 1, 4]);
  const dup = planPdfAnnotationRemap(3, { type: 'duplicate', pageNumber: 2 }, 2);
  assert.equal(dup.entries.length, 4);
  assert.equal(dup.entries[2].cloneIds, true);
  assert.equal(dup.entries[2].sourcePageNumber, 2);
  const del = planPdfAnnotationRemap(3, { type: 'delete', pageNumber: 2 }, 2);
  assert.deepEqual(del.entries.map(s => s.sourcePageNumber), [1, 3]);
});

test('exportNotebookPdf handles 10-page 5,000-stroke (>500k point) notebook without stack overflow', async () => {
  const pages = Array.from({ length: 10 }, (_, pageIdx) => {
    const strokes: Stroke[] = Array.from({ length: 500 }, (_, sIdx) => ({
      id: `st-${pageIdx}-${sIdx}`,
      type: 'stroke' as const,
      tool: sIdx % 7 === 0 ? 'highlighter' : 'pen',
      centerline: sIdx % 7 === 0 ? undefined : 'polyline',
      color: sIdx % 2 === 0 ? '#111827' : '#2563eb',
      thickness: sIdx % 7 === 0 ? 12 : 2.4,
      opacity: sIdx % 7 === 0 ? 0.4 : 1,
      layerId: 'layer-default',
      points: Array.from({ length: 105 }, (_, k) => ({
        x: 30 + (k * 4.5),
        y: 30 + ((sIdx % 30) * 24) + Math.sin(k * 0.4) * 5,
        pressure: 0.5,
        t: k * 8,
      })),
    }));
    return {
      id: `page-${pageIdx + 1}`,
      title: `Page ${pageIdx + 1}`,
      properties: {
        paperColor: '#ffffff',
        template: 'Blank' as const,
        ruleLineColor: '#e0e0e0',
        orientation: 'portrait' as const,
        pageSize: 'A4' as const,
        margins: 'Normal' as const,
      },
      drawing: {
        version: 3 as const,
        objects: strokes,
        layers: [{ id: 'layer-default', name: 'Layer 1', visible: true, locked: false, opacity: 1, order: 0 }],
        activeLayerId: 'layer-default',
      },
    };
  });

  const t0 = performance.now();
  const res = await exportNotebookPdf({ pages });
  const elapsedMs = performance.now() - t0;
  assert.equal(res.success, true, res.error);
  assert.ok(res.bytes && res.bytes.byteLength > 10_000, 'exported PDF must be non-empty');
  assert.equal(new TextDecoder().decode(res.bytes.slice(0, 5)), '%PDF-');
  assert.equal(res.pageCount, 10);
  assert.equal(res.exportedObjects, 5_000);
  console.log(`[Issue8 Stress] 10-page 5,000-stroke (525k pts) export: ${(res.bytes.byteLength / 1048576).toFixed(2)} MB in ${elapsedMs.toFixed(0)} ms`);
});
