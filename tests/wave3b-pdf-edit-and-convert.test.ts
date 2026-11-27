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
import {
  detectScannedPdfPage,
  extractVectorObjectsFromOperatorList,
  groupPdfTextItemsToObjects,
  parseHexColor,
  parsePageRangeSelection,
  resolveSmartInkColor,
  wcagContrastRatio,
} from '../src/services/pdf/pdfToNotebookConverter.ts';
import { createEmptyDrawingData, type Stroke } from '../src/components/notebook/engine/drawingTypes.ts';

function readSource(relativePath: string): Promise<string> {
  return readFile(new URL(relativePath, import.meta.url), 'utf8');
}

const TEST_OPS = {
  save: 10,
  restore: 11,
  transform: 12,
  setLineWidth: 2,
  setStrokeRGBColor: 58,
  setFillRGBColor: 59,
  setStrokeTransparent: 64,
  setFillTransparent: 65,
  setStrokeGray: 56,
  setFillGray: 57,
  setGState: 9,
  paintFormXObjectBegin: 74,
  paintFormXObjectEnd: 75,
  beginGroup: 76,
  endGroup: 77,
  constructPath: 91,
  moveTo: 13,
  lineTo: 14,
  curveTo: 15,
  closePath: 18,
  rectangle: 19,
  stroke: 20,
  fill: 22,
  eoFill: 23,
  paintImageXObject: 85,
};

function buildCirclePolygon(cx: number, cy: number, radius: number, segments = 32, ccw = false): Array<[number, number]> {
  const pts: Array<[number, number]> = [];
  for (let i = 0; i < segments; i += 1) {
    const theta = ((ccw ? -1 : 1) * i * 2 * Math.PI) / segments;
    pts.push([cx + Math.cos(theta) * radius, cy + Math.sin(theta) * radius]);
  }
  return pts;
}

function appendPolygonOps(opsOut: number[], coordsOut: number[], pts: ReadonlyArray<[number, number]>): void {
  if (pts.length === 0) return;
  opsOut.push(TEST_OPS.moveTo);
  coordsOut.push(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i += 1) {
    opsOut.push(TEST_OPS.lineTo);
    coordsOut.push(pts[i][0], pts[i][1]);
  }
  opsOut.push(TEST_OPS.closePath);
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

test('parsePageRangeSelection parses ranges, singletons, reversed ranges, deduplicates, and rejects invalid inputs', () => {
  assert.deepEqual(parsePageRangeSelection('all', 4), [1, 2, 3, 4]);
  assert.deepEqual(parsePageRangeSelection('', 3), [1, 2, 3]);
  assert.deepEqual(parsePageRangeSelection('1-3, 5, 8-6, 2', 10), [1, 2, 3, 5, 6, 7, 8]);
  assert.throws(() => parsePageRangeSelection('1-12', 10), /outside 1–10/i);
  assert.throws(() => parsePageRangeSelection('abc', 10), /Invalid page range token/i);
});

test('Bug 1 regression: resolveSmartInkColor preserves highlighters and readable colored ink, fixing only unreadable ink', () => {
  assert.equal(resolveSmartInkColor('#2563eb', 'keep', '#ffffff'), '#2563eb');
  assert.equal(resolveSmartInkColor('#2563eb', 'recolor', '#ffffff', '#0f766e'), '#0f766e');

  // Highlighters MUST NEVER be darkened in auto-contrast OR overwritten by single-color recolor
  assert.equal(resolveSmartInkColor('#ffeb3b', 'auto-contrast', '#ffffff', '#111827', true), '#ffeb3b');
  assert.equal(resolveSmartInkColor('#ffa726', 'auto-contrast', '#ffffff', '#111827', true), '#ffa726');
  assert.equal(resolveSmartInkColor('#ffeb3b', 'recolor', '#ffffff', '#111827', true), '#ffeb3b');

  // Readable blue pen ink stays untouched under auto-contrast
  assert.equal(resolveSmartInkColor('#1d4ed8', 'auto-contrast', '#ffffff'), '#1d4ed8');

  // White ink from OneNote dark mode on white paper -> crisp charcoal with >= 4.5 contrast
  const whiteOnWhite = resolveSmartInkColor('#ffffff', 'auto-contrast', '#ffffff');
  assert.equal(whiteOnWhite, '#111827');
  const ratioLight = wcagContrastRatio(parseHexColor(whiteOnWhite)!, parseHexColor('#ffffff')!);
  assert.ok(ratioLight >= 4.5, `Expected WCAG contrast >= 4.5, got ${ratioLight}`);

  // Black ink on dark paper -> crisp off-white with >= 4.5 contrast
  const blackOnDark = resolveSmartInkColor('#000000', 'auto-contrast', '#18181b');
  assert.equal(blackOnDark, '#f8fafc');
  const ratioDark = wcagContrastRatio(parseHexColor(blackOnDark)!, parseHexColor('#18181b')!);
  assert.ok(ratioDark >= 4.5, `Expected WCAG contrast >= 4.5, got ${ratioDark}`);
});

test('Bug 1 regression: filled annular "O" loop (30x30px, 2px wall) extracts thin circular stroke (<= 6px, NEVER a 30px blob)', () => {
  const vpTransform: [number, number, number, number, number, number] = [1, 0, 0, -1, 0, 800];
  // Outer radius 15 (30x30 box), inner hole radius 13 -> exact 2px wall thickness!
  const outer = buildCirclePolygon(200, 500, 15, 40, false);
  const inner = buildCirclePolygon(200, 500, 13, 40, true);
  const pathOps: number[] = [];
  const pathCoords: number[] = [];
  appendPolygonOps(pathOps, pathCoords, outer);
  appendPolygonOps(pathOps, pathCoords, inner);

  const res = extractVectorObjectsFromOperatorList({
    fnArray: [TEST_OPS.setFillRGBColor, TEST_OPS.constructPath, TEST_OPS.eoFill],
    argsArray: [new Uint8ClampedArray([20, 24, 32]), [pathOps, pathCoords], null],
    ops: TEST_OPS,
    viewportTransform: vpTransform,
    pageWidth: 600,
    pageHeight: 800,
    inkColorMode: 'auto-contrast',
    paperColor: '#ffffff',
  });

  assert.ok(res.strokes.length >= 1, 'Annular "O" loop should produce at least 1 editable stroke');
  for (const s of res.strokes) {
    assert.equal(s.tool, 'pen');
    assert.ok(s.thickness >= 1.0 && s.thickness <= 6.0, `Expected thin ring stroke <= 6px, got ${s.thickness}px`);
  }
  // Verify traced points trace around the 14px-radius ring centered at (200, 300)
  const allPts = res.strokes.flatMap((s) => s.points);
  assert.ok(allPts.length >= 8, `Expected circular loop sampling, got ${allPts.length} points`);
  const avgDistFromCenter =
    allPts.reduce((acc, pt) => acc + Math.hypot(pt.x - 200, pt.y - 300), 0) / allPts.length;
  assert.ok(
    avgDistFromCenter >= 11 && avgDistFromCenter <= 16.5,
    `Ring skeleton radius ${avgDistFromCenter.toFixed(2)} should match true wall centerline ~14px`,
  );
});

test('Bug 1 regression: filled cursive figure-8 / "e" loop extracts thin connected skeleton strokes (<= 6.5px, zero blob explosion)', () => {
  const vpTransform: [number, number, number, number, number, number] = [1, 0, 0, -1, 0, 800];
  // Two touching annular loops forming a figure-8 / cursive 'e' (each ~24x24px, ~2.5px wall)
  const topOuter = buildCirclePolygon(300, 520, 12, 32, false);
  const topInner = buildCirclePolygon(300, 520, 9.5, 32, true);
  const botOuter = buildCirclePolygon(300, 498, 13, 32, false);
  const botInner = buildCirclePolygon(300, 498, 10.5, 32, true);
  const pathOps: number[] = [];
  const pathCoords: number[] = [];
  appendPolygonOps(pathOps, pathCoords, topOuter);
  appendPolygonOps(pathOps, pathCoords, topInner);
  appendPolygonOps(pathOps, pathCoords, botOuter);
  appendPolygonOps(pathOps, pathCoords, botInner);

  const res = extractVectorObjectsFromOperatorList({
    fnArray: [TEST_OPS.setFillRGBColor, TEST_OPS.constructPath, TEST_OPS.eoFill],
    argsArray: [new Uint8ClampedArray([15, 23, 42]), [pathOps, pathCoords], null],
    ops: TEST_OPS,
    viewportTransform: vpTransform,
    pageWidth: 600,
    pageHeight: 800,
    inkColorMode: 'auto-contrast',
    paperColor: '#ffffff',
  });

  assert.ok(res.strokes.length >= 1, 'Figure-8 cursive outline must extract skeleton strokes');
  for (const s of res.strokes) {
    assert.equal(s.tool, 'pen');
    assert.ok(s.thickness <= 6.5, `Figure-8 junction must never bulge > 6.5px, got ${s.thickness}px`);
  }
});

test('Bug 1 regression: translucent yellow highlighter bar (pdfjs Uint8ClampedArray) stays yellow highlighter under Auto-Contrast', () => {
  const vpTransform: [number, number, number, number, number, number] = [1, 0, 0, -1, 0, 800];
  const res = extractVectorObjectsFromOperatorList({
    fnArray: [TEST_OPS.save, TEST_OPS.setGState, TEST_OPS.setFillRGBColor, TEST_OPS.constructPath, TEST_OPS.fill, TEST_OPS.restore],
    argsArray: [
      null,
      [[['ca', 0.45]]],
      new Uint8ClampedArray([255, 235, 59]),
      [[TEST_OPS.rectangle], [80, 620, 220, 18]],
      null,
      null,
    ],
    ops: TEST_OPS,
    viewportTransform: vpTransform,
    pageWidth: 600,
    pageHeight: 800,
    inkColorMode: 'auto-contrast',
    paperColor: '#ffffff',
  });

  assert.equal(res.strokes.length, 1);
  const hi = res.strokes[0];
  assert.equal(hi.tool, 'highlighter');
  assert.equal(hi.color, '#ffeb3b', 'Yellow highlighter must NEVER be darkened to gray or black');
  // DrawingEngine renders highlighters at `baseThickness * 6` and `opacity * 0.4`
  const renderedAlpha = hi.opacity * 0.4;
  const renderedWidth = hi.thickness * 6;
  assert.ok(renderedAlpha >= 0.25 && renderedAlpha <= 0.48, `Expected rendered translucent alpha 0.25..0.48, got ${renderedAlpha}`);
  assert.ok(renderedWidth >= 14 && renderedWidth <= 22, `Expected rendered highlighter band ~18px, got ${renderedWidth}`);
  assert.equal(hi.points.length, 2, 'Rectangular highlighter bar must extract clean horizontal spine (never a triangle)');
  assert.ok(Math.abs(hi.points[0].y - hi.points[1].y) < 0.5, 'Horizontal highlighter spine must be level');
});

test('Bug 1 regression: OneNote uniform background grid hairlines are skipped when skipBackgroundGrid=true and softened when false', () => {
  const vpTransform: [number, number, number, number, number, number] = [1, 0, 0, -1, 0, 800];
  const fnArray: number[] = [];
  const argsArray: any[] = [];

  // 10 evenly spaced horizontal grid lines + 8 evenly spaced vertical grid lines (light blue Uint8ClampedArray)
  fnArray.push(TEST_OPS.setStrokeRGBColor, TEST_OPS.setLineWidth);
  argsArray.push(new Uint8ClampedArray([190, 210, 235]), [1.5]);
  for (let i = 0; i < 10; i += 1) {
    const y = 100 + i * 40;
    fnArray.push(TEST_OPS.constructPath, TEST_OPS.stroke);
    argsArray.push([[TEST_OPS.moveTo, TEST_OPS.lineTo], [20, y, 580, y]], null);
  }
  for (let j = 0; j < 8; j += 1) {
    const x = 60 + j * 60;
    fnArray.push(TEST_OPS.constructPath, TEST_OPS.stroke);
    argsArray.push([[TEST_OPS.moveTo, TEST_OPS.lineTo], [x, 40, x, 760]], null);
  }
  // Plus 1 real handwritten diagonal pen stroke (must NEVER be dropped!)
  fnArray.push(TEST_OPS.setStrokeRGBColor, TEST_OPS.setLineWidth, TEST_OPS.constructPath, TEST_OPS.stroke);
  argsArray.push(new Uint8ClampedArray([24, 24, 27]), [2.2], [[TEST_OPS.moveTo, TEST_OPS.curveTo], [120, 600, 150, 620, 180, 580, 210, 600]], null);

  const skipped = extractVectorObjectsFromOperatorList({
    fnArray,
    argsArray,
    ops: TEST_OPS,
    viewportTransform: vpTransform,
    pageWidth: 600,
    pageHeight: 800,
    inkColorMode: 'auto-contrast',
    paperColor: '#ffffff',
    skipBackgroundGrid: true,
  });
  assert.equal(skipped.strokes.length, 1, 'All 18 background grid lines must be skipped while preserving handwriting');
  assert.equal(skipped.strokes[0].color, '#18181b');

  const keptSoft = extractVectorObjectsFromOperatorList({
    fnArray,
    argsArray,
    ops: TEST_OPS,
    viewportTransform: vpTransform,
    pageWidth: 600,
    pageHeight: 800,
    inkColorMode: 'keep',
    paperColor: '#ffffff',
    skipBackgroundGrid: false,
  });
  assert.equal(keptSoft.strokes.length, 19);
  const gridStrokes = keptSoft.strokes.slice(0, 18);
  assert.ok(gridStrokes.every((g) => g.thickness <= 0.75 && g.opacity <= 0.42), 'Kept grid lines must stay soft hairlines');

  // Also test batched filled-rectangle grid bars in ONE OPS.fill + smask group + setFillTransparent!
  const batchedOps: number[] = [];
  const batchedCoords: number[] = [];
  for (let i = 0; i < 8; i += 1) {
    batchedOps.push(TEST_OPS.rectangle);
    batchedCoords.push(20, 80 + i * 70, 560, 0.8);
  }
  for (let j = 0; j < 7; j += 1) {
    batchedOps.push(TEST_OPS.rectangle);
    batchedCoords.push(50 + j * 75, 40, 0.8, 720);
  }
  const batchedRes = extractVectorObjectsFromOperatorList({
    fnArray: [
      // Batched crossing filled grid bars in a single fill
      TEST_OPS.setFillRGBColor,
      TEST_OPS.constructPath,
      TEST_OPS.fill,
      // Soft-mask group (must be completely skipped, never drawn as black ink!)
      TEST_OPS.beginGroup,
      TEST_OPS.setFillRGBColor,
      TEST_OPS.constructPath,
      TEST_OPS.fill,
      TEST_OPS.endGroup,
      // Transparent fill (must be skipped!)
      TEST_OPS.setFillTransparent,
      TEST_OPS.constructPath,
      TEST_OPS.fill,
      // One real dark handwriting curve
      TEST_OPS.setStrokeRGBColor,
      TEST_OPS.setLineWidth,
      TEST_OPS.constructPath,
      TEST_OPS.stroke,
    ],
    argsArray: [
      new Uint8ClampedArray([180, 195, 215]),
      [batchedOps, batchedCoords],
      null,
      [{ smask: true, bbox: [0, 0, 600, 800] }],
      new Uint8ClampedArray([0, 0, 0]),
      [[TEST_OPS.rectangle], [100, 200, 120, 120]],
      null,
      null,
      null,
      [[TEST_OPS.rectangle], [200, 300, 80, 20]],
      null,
      new Uint8ClampedArray([17, 24, 39]),
      [2],
      [[TEST_OPS.moveTo, TEST_OPS.curveTo], [120, 500, 150, 520, 180, 480, 210, 500]],
      null,
    ],
    ops: TEST_OPS,
    viewportTransform: vpTransform,
    pageWidth: 600,
    pageHeight: 800,
    inkColorMode: 'auto-contrast',
    paperColor: '#ffffff',
    skipBackgroundGrid: true,
  });
  assert.equal(batchedRes.strokes.length, 1, 'Batched filled grid bars, smask groups, and transparent fills must be stripped');
  assert.equal(batchedRes.shapes.length, 0);
});

test('Bug 1 E2E binary round-trip: real pdf-lib -> real pdfjs-dist operator stream preserves yellow/orange highlighters, thin annular loop, and strips OneNote grid', async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  page.drawText('Introduction to Operating System', { x: 60, y: 780, size: 18, font, color: rgb(0.1, 0.1, 0.12) });

  const gsHi = doc.context.obj({ Type: 'ExtGState', ca: PDFNumber.of(0.45), BM: PDFName.of('Multiply') });
  page.node.setExtGState(PDFName.of('GS_HI'), doc.context.register(gsHi));

  // 10 horizontal + 8 vertical light blue OneNote grid hairlines
  for (let i = 0; i < 10; i += 1) {
    const y = 100 + i * 50;
    page.pushOperators(pushGraphicsState(), setStrokingRgbColor(0.72, 0.8, 0.9), setLineWidth(0.75), moveTo(20, y), lineTo(575, y), stroke(), popGraphicsState());
  }
  for (let j = 0; j < 8; j += 1) {
    const x = 40 + j * 70;
    page.pushOperators(pushGraphicsState(), setStrokingRgbColor(0.72, 0.8, 0.9), setLineWidth(0.75), moveTo(x, 60), lineTo(x, 780), stroke(), popGraphicsState());
  }

  // Translucent yellow + orange highlighters
  page.pushOperators(pushGraphicsState(), setGraphicsState(PDFName.of('GS_HI')), setFillingRgbColor(1, 0.92, 0.23), rectangle(60, 700, 220, 20), fill(), popGraphicsState());
  page.pushOperators(pushGraphicsState(), setGraphicsState(PDFName.of('GS_HI')), setFillingRgbColor(1, 0.62, 0.15), rectangle(280, 320, 180, 22), fill(), popGraphicsState());

  // Filled annular 'O' loop (outer r=15, inner r=13 -> 2px wall)
  const ringOps = [pushGraphicsState(), setFillingRgbColor(0.08, 0.09, 0.12)];
  for (const [r, dir] of [[15, 1], [13, -1]] as const) {
    for (let i = 0; i < 32; i += 1) {
      const a = (dir * i * 2 * Math.PI) / 32;
      const x = 200 + Math.cos(a) * r;
      const y = 600 + Math.sin(a) * r;
      ringOps.push(i === 0 ? moveTo(x, y) : lineTo(x, y));
    }
    ringOps.push(closePath());
  }
  ringOps.push(PDFOperator.of(PDFOperatorNames.FillEvenOdd), popGraphicsState());
  page.pushOperators(...ringOps);

  const bytes = await doc.save();
  const pdfDoc = await pdfjsLegacy.getDocument({ data: new Uint8Array(bytes), isEvalSupported: false, useSystemFonts: true }).promise;
  try {
    const p1 = await pdfDoc.getPage(1);
    const vp = p1.getViewport({ scale: 1 });
    const opList = await p1.getOperatorList();
    const extracted = extractVectorObjectsFromOperatorList({
      fnArray: opList.fnArray,
      argsArray: opList.argsArray,
      ops: pdfjsLegacy.OPS as unknown as Record<string, number>,
      viewportTransform: vp.transform as [number, number, number, number, number, number],
      pageWidth: vp.width,
      pageHeight: vp.height,
      inkColorMode: 'auto-contrast',
      paperColor: '#ffffff',
      skipBackgroundGrid: true,
    });

    assert.equal(extracted.strokes.length, 3, 'Expected exactly 2 highlighters + 1 annular pen loop (all 18 grid lines stripped)');
    const highlighters = extracted.strokes.filter((s) => s.tool === 'highlighter');
    const pens = extracted.strokes.filter((s) => s.tool === 'pen');
    assert.equal(highlighters.length, 2);
    assert.equal(pens.length, 1);
    assert.deepEqual(highlighters.map((h) => h.color).sort(), ['#ff9e26', '#ffeb3b']);
    for (const hi of highlighters) {
      assert.ok(hi.thickness * 6 >= 18 && hi.thickness * 6 <= 24, `Rendered highlighter width should be ~20-22px, got ${hi.thickness * 6}`);
      assert.ok(hi.opacity * 0.4 >= 0.3 && hi.opacity * 0.4 <= 0.45);
    }
    assert.ok(pens[0].thickness >= 1.0 && pens[0].thickness <= 4.0, `Annular loop pen thickness must be thin (~2px), got ${pens[0].thickness}px`);
    assert.equal(pens[0].color, '#14171f');
  } finally {
    await pdfDoc.destroy();
  }
});

test('groupPdfTextItemsToObjects builds valid TipTap JSON blocks and detectScannedPdfPage distinguishes scans vs vector pages', () => {
  const vpTransform: [number, number, number, number, number, number] = [1, 0, 0, -1, 0, 800];
  const { textObjects, totalChars } = groupPdfTextItemsToObjects(
    [
      { str: 'Chapter 1:', transform: [16, 0, 0, 16, 60, 740], width: 80, height: 16 },
      { str: 'Thermodynamics', transform: [16, 0, 0, 16, 148, 740], width: 130, height: 16 },
      { str: 'Energy is conserved in closed systems.', transform: [12, 0, 0, 12, 60, 718], width: 220, height: 12 },
    ],
    vpTransform,
    600,
  );
  assert.ok(totalChars > 30);
  assert.equal(textObjects.length, 1);
  assert.equal(textObjects[0].content.type, 'doc');
  assert.equal(textObjects[0].content.content.length, 2);
  assert.equal(textObjects[0].content.content[0].content[0].text, 'Chapter 1: Thermodynamics');

  assert.equal(
    detectScannedPdfPage({ strokeCount: 0, shapeCount: 0, textCharCount: 0, largestImageCoverage: 0.92 }),
    true,
  );
  assert.equal(
    detectScannedPdfPage({ strokeCount: 45, shapeCount: 2, textCharCount: 12, largestImageCoverage: 0.9 }),
    false,
  );
});

// ============================================================================
// Bug 3 & Bug 4 Regression Tests: Sidebar Notebook/Section Delete & Responsive Footer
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

    // Wide container (>= 960px): full labels rendered
    const wideHtml = renderToStaticMarkup(React.createElement(BottomNavigation, { ...baseProps, containerWidth: 1080 }));
    assert.match(wideHtml, /data-footer-tier="wide"/);
    assert.match(wideHtml, /Convert to Notebook/);
    assert.match(wideHtml, /Fit width/);
    assert.match(wideHtml, /Export/);

    // Medium container (560–859px, e.g., Sidebar + Page & view open): compact icon buttons with full aria-labels & tooltips
    const mediumHtml = renderToStaticMarkup(React.createElement(BottomNavigation, { ...baseProps, containerWidth: 700 }));
    assert.match(mediumHtml, /data-footer-tier="medium"/);
    assert.match(mediumHtml, /aria-label="Convert to Editable Notebook"/);
    assert.match(mediumHtml, /aria-label="Export annotated PDF"/);
    assert.doesNotMatch(mediumHtml, />Convert to Notebook</);
    assert.doesNotMatch(mediumHtml, />Fit width</);

    // Narrow container (< 560px): secondary utilities tucked cleanly behind More popover button
    const narrowHtml = renderToStaticMarkup(React.createElement(BottomNavigation, { ...baseProps, containerWidth: 460 }));
    assert.match(narrowHtml, /data-footer-tier="narrow"/);
    assert.match(narrowHtml, /aria-label="More PDF controls"/);
  } finally {
    await server.close();
  }
});

test('UI & storage wiring enforces atomic persistence, lazy imports, cleanup, and zero reverse imports', async () => {
  const [sidebarSrc, workspaceSrc, usePdfSrc, repoSrc, shelfSrc, libSrc, ctxSrc, modalSrc] = await Promise.all([
    readSource('../src/components/pdf/PdfThumbnailSidebar.tsx'),
    readSource('../src/components/pdf/PdfWorkspace.tsx'),
    readSource('../src/hooks/usePdfDocument.ts'),
    readSource('../src/repositories/CanvasRepository.ts'),
    readSource('../src/components/library/LibraryBookshelf3D.tsx'),
    readSource('../src/components/library/LibraryWorkspace.tsx'),
    readSource('../src/components/ui/ContextMenu.tsx'),
    readSource('../src/components/pdf/ConvertPdfToNotebookModal.tsx'),
  ]);

  assert.match(usePdfSrc, /revision = 0/);
  assert.match(usePdfSrc, /destroy\(\)/);
  assert.match(repoSrc, /async savePdf\(/);
  assert.match(sidebarSrc, /OrganizePagesModal/);
  assert.match(sidebarSrc, /onInsertBlankPage/);
  assert.match(sidebarSrc, /onDeletePage/);
  assert.match(sidebarSrc, /onDuplicatePage/);
  assert.match(workspaceSrc, /import\('@\/services\/pdf\/pdfPageEditor'\)/);
  assert.match(workspaceSrc, /lazy\(\(\) => import\('\.\/ConvertPdfToNotebookModal'\)\)/);
  assert.match(workspaceSrc, /handleUndoPdfPageEdit/);
  assert.match(workspaceSrc, /panvas-pdf-footer--inspector-open/);
  assert.match(workspaceSrc, /effectiveFooterWidth/);
  assert.match(workspaceSrc, /Convert to Notebook/);
  assert.match(shelfSrc, /onConvertPdf/);
  assert.match(libSrc, /ConvertPdfToNotebookModal/);
  assert.match(libSrc, /panvas:convert-pdf-to-notebook/);
  assert.match(ctxSrc, /Convert to Editable Notebook/);
  assert.match(modalSrc, /Skip PDF background grid \/ ruled lines/);
  assert.match(modalSrc, /AbortController/);

  for (const src of [sidebarSrc, workspaceSrc, usePdfSrc, repoSrc, shelfSrc, libSrc, ctxSrc, modalSrc]) {
    assert.doesNotMatch(src, /Panvas-AI|@panvas\/ai-module/);
  }
});

// ============================================================================
// Stroke Fragmentation & Multi-Page Static Preview Completion Regression Tests
// ============================================================================

test('skeleton spur pruning and junction-continuity stitching merge crossing strokes without corner fragmentation', () => {
  // Build a single unified X-crossing polygon silhouette (12+ vertices, as exported by OneNote ink)
  // centered at (50,50) with arms to (20,20), (80,20), (80,80), (20,80) plus a small 2px spur notch.
  // Previously a 4-way junction split every crossing into 4+ micro-strokes plus a spur fragment.
  const ops = pdfjsLegacy.OPS;
  const fnArray: number[] = [];
  const argsArray: any[] = [];

  const outline: Array<[number, number]> = [
    [19, 21],
    [21, 19],
    [50, 47],
    [79, 19],
    [81, 21],
    [52, 49],
    [53.4, 49.5], // tiny ~1.4px noise spur protruding from crossing
    [53.4, 50.5],
    [52, 51],
    [81, 79],
    [79, 81],
    [50, 53],
    [21, 81],
    [19, 79],
    [47, 50],
  ];

  fnArray.push(ops.setFillRGBColor);
  argsArray.push([15, 23, 42]);
  fnArray.push(ops.moveTo);
  argsArray.push(outline[0]);
  for (let i = 1; i < outline.length; i += 1) {
    fnArray.push(ops.lineTo);
    argsArray.push(outline[i]);
  }
  fnArray.push(ops.closePath);
  argsArray.push([]);
  fnArray.push(ops.fill);
  argsArray.push([]);

  const result = extractVectorObjectsFromOperatorList({
    fnArray,
    argsArray,
    ops,
    viewportTransform: [1, 0, 0, 1, 0, 0],
    pageWidth: 200,
    pageHeight: 200,
    inkColorMode: 'original',
    paperColor: '#ffffff',
  });

  // Junction stitching + spur pruning merges the X crossing into 2 continuous strokes instead of 4-5 shards
  assert.ok(result.strokes.length >= 1 && result.strokes.length <= 2, `Expected 1-2 stitched strokes for X crossing, got ${result.strokes.length}`);
  const allPoints = result.strokes.flatMap(s => s.points);
  assert.ok(allPoints.some(p => Math.hypot(p.x - 20, p.y - 20) <= 3.5), 'Expected top-left endpoint near (20,20)');
  assert.ok(allPoints.some(p => Math.hypot(p.x - 80, p.y - 80) <= 3.5), 'Expected bottom-right endpoint near (80,80)');
  assert.ok(allPoints.some(p => Math.hypot(p.x - 80, p.y - 20) <= 3.5), 'Expected top-right endpoint near (80,20)');
  assert.ok(allPoints.some(p => Math.hypot(p.x - 20, p.y - 80) <= 3.5), 'Expected bottom-left endpoint near (20,80)');
  for (const s of result.strokes) {
    assert.ok(s.thickness <= 5, `Expected clean thin crossing width, got ${s.thickness}`);
  }
});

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
