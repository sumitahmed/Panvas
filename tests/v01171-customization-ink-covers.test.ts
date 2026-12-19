import assert from 'node:assert/strict';
import test from 'node:test';
import { PDFDocument, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import {
  INK_PRESERVE_COLORS_STORAGE_KEY,
  PRINT_THEME_MODE_STORAGE_KEY,
  applyThemeClasses,
  getInkPreserveOriginalColors,
  getPrintThemeMode,
  resolveEffectivePrintTheme,
  setInkPreserveOriginalColors,
  setPrintThemeMode,
} from '../src/lib/theme.ts';
import {
  presentationColor,
  printPresentationColor,
  printPresentationData,
  resolvePrintPresentationTheme,
} from '../src/lib/themePresentation.ts';
import { colorLuminance } from '../src/lib/fullDarkView.ts';
import { exportNotebookPdf } from '../src/services/pdf/notebookPdfExport.ts';
import { createEmptyDrawingData, type Stroke } from '../src/components/notebook/engine/drawingTypes.ts';
import { HistoryManager } from '../src/components/notebook/engine/HistoryManager.ts';
import { SelectionEngine } from '../src/components/notebook/engine/SelectionEngine.ts';
import {
  deriveSpinePaletteFromColor,
  extractDominantSpineColorFromPixels,
} from '../src/lib/coverSpineColor.ts';
import { requireNotebookCover } from '../electron/ipc/domain-validation.ts';

function contrastRatioHex(a: string, b: string): number {
  const lumA = colorLuminance(a);
  const lumB = colorLuminance(b);
  return (Math.max(lumA, lumB) + 0.05) / (Math.min(lumA, lumB) + 0.05);
}

function makeMockSelectionHarness(strokes: Stroke[]) {
  const history = new HistoryManager();
  let redrawCalls = 0;
  const snapshotInvalidations: string[] = [];
  const geometryInvalidations: string[] = [];

  const drawingEngine = {
    getStrokes: () => strokes,
    getCanvasElement: () => null,
    redraw: () => { redrawCalls += 1; },
    invalidateStrokeSnapshot: (id: string) => { snapshotInvalidations.push(id); },
    invalidateStrokeGeometry: (id: string) => { geometryInvalidations.push(id); },
    removeStrokes: (ids: Set<string>) => {
      const removed: Stroke[] = [];
      for (let i = strokes.length - 1; i >= 0; i -= 1) {
        if (ids.has(strokes[i].id)) {
          removed.push(...strokes.splice(i, 1));
        }
      }
      return removed;
    },
    addStroke: (s: Stroke) => { strokes.push(s); },
    getStrokePointBounds: (stroke: Stroke) => {
      const xs = stroke.points.map(p => p.x);
      const ys = stroke.points.map(p => p.y);
      const minX = Math.min(...xs);
      const minY = Math.min(...ys);
      return { x: minX, y: minY, width: Math.max(...xs) - minX, height: Math.max(...ys) - minY };
    },
  };
  const shapeManager = { getShapes: () => [], removeShapes: () => [], addShape: () => {} };
  const viewport = { getScale: () => 1, pageToCanvas: (x: number, y: number) => ({ x, y }) };
  const textManager = { getTexts: () => [], setTexts: () => {}, removeTexts: () => [] };
  const imageManager = { getImages: () => [], removeImages: () => [], addImage: () => {} };

  const selection = new SelectionEngine(
    drawingEngine as any,
    shapeManager as any,
    history,
    viewport as any,
    textManager as any,
    imageManager as any,
  );

  // Select all provided strokes directly for focused style tests.
  (selection as any).selectedElements = strokes.map(s => ({ id: s.id, type: 'stroke' as const }));
  (selection as any).selectedIds = new Set(strokes.map(s => s.id));

  return {
    selection,
    history,
    getRedrawCalls: () => redrawCalls,
    snapshotInvalidations,
    geometryInvalidations,
  };
}

test('resolvePrintPresentationTheme handles all print modes, active themes, and Ink colour preservation', () => {
  // Explicit overrides ignore active theme and preserve toggle.
  for (const active of ['light', 'dark', 'ink'] as const) {
    for (const preserve of [false, true]) {
      assert.equal(resolvePrintPresentationTheme('light', active, preserve), 'light');
      assert.equal(resolvePrintPresentationTheme('dark', active, preserve), 'dark');
      assert.equal(resolvePrintPresentationTheme('ink', active, preserve), 'ink');
    }
  }

  // Follow mode tracks active theme, except Ink + preserve original colours -> light (untouched).
  assert.equal(resolvePrintPresentationTheme('follow', 'light', false), 'light');
  assert.equal(resolvePrintPresentationTheme('follow', 'light', true), 'light');
  assert.equal(resolvePrintPresentationTheme('follow', 'dark', false), 'dark');
  assert.equal(resolvePrintPresentationTheme('follow', 'dark', true), 'dark');
  assert.equal(resolvePrintPresentationTheme('follow', 'ink', false), 'ink');
  assert.equal(resolvePrintPresentationTheme('follow', 'ink', true), 'light');
});

test('printPresentationColor and printPresentationData map light, dark, and ink print themes without mutating source', () => {
  const source = {
    properties: { paperColor: '#ffffff', ruleLineColor: '#e0e0e0' },
    drawing: {
      objects: [{ id: 's1', type: 'stroke', color: '#000000' }, { id: 's2', type: 'stroke', color: '#ff0000' }],
    },
  };
  const snapshot = JSON.stringify(source);

  const light = printPresentationData(source, 'light');
  assert.equal(light.properties.paperColor, '#FFFFFF');
  assert.equal(light.drawing.objects[0].color, '#000000');
  assert.equal(light.drawing.objects[1].color, '#ff0000');

  const dark = printPresentationData(source, 'dark');
  assert.equal(dark.properties.paperColor, '#1A1D21');
  assert.equal(dark.drawing.objects[0].color, '#dce3eb');
  assert.ok(colorLuminance(dark.drawing.objects[1].color) > colorLuminance('#ff0000'));
  assert.ok(colorLuminance(dark.properties.ruleLineColor) < 0.25);

  const ink = printPresentationData(source, 'ink');
  assert.equal(ink.properties.paperColor, '#f1edde');
  assert.equal(ink.drawing.objects[1].color, presentationColor('#ff0000', 'ink'));
  assert.equal(printPresentationColor('#ff0000', 'light', 'color'), '#ff0000');

  // Source untouched
  assert.equal(JSON.stringify(source), snapshot);
});

test('exportNotebookPdf respects explicit printThemeMode light, dark, and ink overrides', async () => {
  const data = createEmptyDrawingData();
  Object.assign(data.properties, { paperColor: '#ffffff', ruleLineColor: '#e0e0e0', template: 'Blank', margins: 'No Margin' });
  data.objects = [{
    id: 'ink-1',
    type: 'stroke',
    tool: 'pen',
    color: '#000000',
    thickness: 2,
    opacity: 1,
    createdAt: 0,
    points: [{ x: 20, y: 20, pressure: 0.5, t: 0 }, { x: 80, y: 80, pressure: 0.5, t: 1 }],
  }];

  const readContent = async (bytes: Uint8Array) => {
    const pdf = await PDFDocument.load(bytes);
    return pdf.getPage(0).node.Contents()!.asArray()
      .map(ref => Buffer.from(decodePDFRawStream(pdf.context.lookup(ref, PDFRawStream)).decode()).toString())
      .join('\n');
  };

  const darkResult = await exportNotebookPdf({
    theme: 'light',
    printThemeMode: 'dark',
    pages: [{ id: 'p1', title: 'Dark Print', drawing: data, properties: data.properties }],
  });
  assert.equal(darkResult.success, true);
  const darkContent = await readContent(darkResult.bytes!);
  // #1A1D21 -> 0.102 0.114 0.129 rg
  assert.match(darkContent, /0\.10\d* 0\.11\d* 0\.12\d* rg/);
  assert.doesNotMatch(darkContent, /^1 1 1 rg$/m);

  const lightResult = await exportNotebookPdf({
    theme: 'dark',
    printThemeMode: 'light',
    pages: [{ id: 'p1', title: 'Light Print', drawing: data, properties: data.properties }],
  });
  assert.equal(lightResult.success, true);
  const lightContent = await readContent(lightResult.bytes!);
  assert.match(lightContent, /1 1 1 rg/);
  assert.match(lightContent, /0 0 0 (?:rg|RG)/);

  const inkPreserveResult = await exportNotebookPdf({
    theme: 'ink',
    printThemeMode: 'follow',
    inkPreserveOriginalColors: true,
    pages: [{ id: 'p1', title: 'Ink Preserved', drawing: data, properties: data.properties }],
  });
  assert.equal(inkPreserveResult.success, true);
  const preservedContent = await readContent(inkPreserveResult.bytes!);
  assert.match(preservedContent, /1 1 1 rg/);
  assert.match(preservedContent, /0 0 0 (?:rg|RG)/);
});

test('theme customization persists print mode and ink preservation and updates DOM class/attribute', () => {
  const prevDoc = globalThis.document;
  const prevStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const classes = new Set<string>();
  const attrs = new Map<string, string>();
  const storage = new Map<string, string>();

  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => { storage.set(key, value); },
    },
  });
  // @ts-expect-error minimal DOM stub
  globalThis.document = {
    documentElement: {
      classList: {
        add: (...names: string[]) => names.forEach(n => classes.add(n)),
        remove: (...names: string[]) => names.forEach(n => classes.delete(n)),
        contains: (name: string) => classes.has(name),
      },
      setAttribute: (key: string, value: string) => { attrs.set(key, value); },
      getAttribute: (key: string) => attrs.get(key) ?? null,
    },
  };

  try {
    assert.equal(getPrintThemeMode(), 'follow');
    assert.equal(getInkPreserveOriginalColors(), false);

    applyThemeClasses('ink');
    assert.ok(classes.has('theme-ink'));
    assert.equal(classes.has('panvas-ink-preserve-colors'), false);
    assert.equal(attrs.get('data-print-theme'), 'ink');

    setInkPreserveOriginalColors(true);
    assert.equal(storage.get(INK_PRESERVE_COLORS_STORAGE_KEY), 'true');
    assert.equal(getInkPreserveOriginalColors(), true);
    assert.ok(classes.has('panvas-ink-preserve-colors'));

    setPrintThemeMode('dark');
    assert.equal(storage.get(PRINT_THEME_MODE_STORAGE_KEY), 'dark');
    assert.equal(getPrintThemeMode(), 'dark');
    assert.equal(attrs.get('data-print-theme'), 'dark');
    assert.equal(resolveEffectivePrintTheme('ink', 'dark'), 'dark');

    applyThemeClasses('light');
    assert.equal(classes.has('panvas-ink-preserve-colors'), false);
    assert.equal(attrs.get('data-print-theme'), 'dark');
  } finally {
    globalThis.document = prevDoc;
    if (prevStorage) Object.defineProperty(globalThis, 'localStorage', prevStorage);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  }
});

test('SelectionEngine changeColor executes once without double-execution and undoes cleanly', () => {
  const strokes: Stroke[] = [{
    id: 'st-1',
    type: 'stroke',
    tool: 'pen',
    color: '#111827',
    thickness: 2,
    opacity: 1,
    createdAt: 0,
    points: [{ x: 10, y: 10, pressure: 0.5, t: 0 }, { x: 40, y: 40, pressure: 0.5, t: 1 }],
  }];
  const { selection, history, snapshotInvalidations } = makeMockSelectionHarness(strokes);

  assert.equal(selection.changeColor('#2563eb'), true);
  assert.equal(strokes[0].color, '#2563eb');
  // Single execution -> invalidated exactly once on initial changeColor call.
  assert.deepEqual(snapshotInvalidations, ['st-1']);

  history.undo();
  assert.equal(strokes[0].color, '#111827');
  assert.deepEqual(snapshotInvalidations, ['st-1', 'st-1']);

  history.redo();
  assert.equal(strokes[0].color, '#2563eb');
  assert.deepEqual(snapshotInvalidations, ['st-1', 'st-1', 'st-1']);
});

test('SelectionEngine batch thickness and color previews commit as one atomic Undo step', () => {
  const strokes: Stroke[] = [
    {
      id: 'st-a',
      type: 'stroke',
      tool: 'pen',
      color: '#111827',
      thickness: 2,
      opacity: 1,
      createdAt: 0,
      points: [{ x: 0, y: 0, pressure: 0.5, t: 0 }, { x: 20, y: 20, pressure: 0.5, t: 1 }],
    },
    {
      id: 'st-b',
      type: 'stroke',
      tool: 'pen',
      color: '#111827',
      thickness: 2,
      opacity: 1,
      createdAt: 1,
      points: [{ x: 10, y: 10, pressure: 0.5, t: 0 }, { x: 50, y: 30, pressure: 0.5, t: 1 }],
    },
  ];
  const { selection, history, geometryInvalidations, snapshotInvalidations } = makeMockSelectionHarness(strokes);

  assert.deepEqual(selection.getSelectedStrokeStyleSummary(), {
    count: 2,
    color: '#111827',
    thickness: 2,
    bounds: { x: 0, y: 0, width: 50, height: 30 },
  });

  selection.beginStrokeStyleBatch();
  assert.equal(selection.previewSelectedStrokeThickness(4), true);
  assert.equal(selection.previewSelectedStrokeThickness(6), true);
  assert.equal(selection.previewSelectedStrokeThickness(8), true);
  assert.equal(selection.previewSelectedStrokeColor('#dc2626'), true);
  assert.equal(history.canUndo(), false);
  assert.equal(strokes[0].thickness, 8);
  assert.equal(strokes[1].thickness, 8);
  assert.equal(strokes[0].color, '#dc2626');

  assert.equal(selection.commitStrokeStyleBatch('Batch edit ink'), true);
  assert.equal(history.canUndo(), true);
  assert.ok(geometryInvalidations.length > 0);
  assert.ok(snapshotInvalidations.length > 0);

  // One single Undo reverts ALL slider previews back to the original thickness & color.
  history.undo();
  assert.equal(strokes[0].thickness, 2);
  assert.equal(strokes[1].thickness, 2);
  assert.equal(strokes[0].color, '#111827');
  assert.equal(strokes[1].color, '#111827');
  assert.equal(history.canUndo(), false);

  history.redo();
  assert.equal(strokes[0].thickness, 8);
  assert.equal(strokes[0].color, '#dc2626');
});

test('extractDominantSpineColorFromPixels prefers left-edge saturated hue over white margins', () => {
  const width = 10;
  const height = 10;
  const pixels = new Uint8ClampedArray(width * height * 4);

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4;
      if (x < 3) {
        // Deep forest teal spine region
        pixels[idx] = 28;
        pixels[idx + 1] = 94;
        pixels[idx + 2] = 88;
        pixels[idx + 3] = 255;
      } else {
        // Plain white body margins
        pixels[idx] = 252;
        pixels[idx + 1] = 252;
        pixels[idx + 2] = 250;
        pixels[idx + 3] = 255;
      }
    }
  }

  assert.equal(extractDominantSpineColorFromPixels(pixels, width, height), '#1C5E58');
  assert.equal(extractDominantSpineColorFromPixels(new Uint8ClampedArray(), 0, 0), '#24272B');
});

test('deriveSpinePaletteFromColor guarantees WCAG-AA contrast-safe ink on light and dark spines', () => {
  const darkPalette = deriveSpinePaletteFromColor('#1C3144');
  assert.equal(darkPalette.background, '#1C3144');
  assert.equal(darkPalette.ink, '#F6F5F1');
  assert.ok(contrastRatioHex(darkPalette.background, darkPalette.ink) >= 4.5);

  const lightPalette = deriveSpinePaletteFromColor('#E8DEC8');
  assert.equal(lightPalette.background, '#E8DEC8');
  assert.equal(lightPalette.ink, '#1F2124');
  assert.ok(contrastRatioHex(lightPalette.background, lightPalette.ink) >= 4.5);

  const fallback = deriveSpinePaletteFromColor('not-a-hex');
  assert.equal(fallback.background, '#24272B');
  assert.equal(fallback.ink, '#F6F5F1');
});

test('requireNotebookCover validates optional spineColor and spineColorMode while keeping templates strict', () => {
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

  assert.doesNotThrow(() => requireNotebookCover({
    kind: 'image',
    dataUrl: png,
    position: '50% 50%',
    spineColor: '#1C5E58',
    spineColorMode: 'auto',
  }));
  assert.doesNotThrow(() => requireNotebookCover({
    kind: 'image',
    dataUrl: png,
    spineColor: '#aabbcc',
    spineColorMode: 'manual',
  }));
  assert.throws(() => requireNotebookCover({
    kind: 'image',
    dataUrl: png,
    spineColor: '#fff',
  }));
  assert.throws(() => requireNotebookCover({
    kind: 'image',
    dataUrl: png,
    spineColor: 'red',
  }));
  assert.throws(() => requireNotebookCover({
    kind: 'image',
    dataUrl: png,
    spineColorMode: 'custom',
  }));
  assert.throws(() => requireNotebookCover({
    kind: 'image',
    dataUrl: png,
    extraKey: true,
  }));
  assert.throws(() => requireNotebookCover({
    kind: 'template',
    id: 'linen',
    spineColor: '#1C5E58',
  }));
});
