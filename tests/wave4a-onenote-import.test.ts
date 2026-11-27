import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import type { DrawingData } from '../src/components/notebook/engine/drawingTypes.ts';
import {
  buildTipTapDocFromOneNoteOutline,
  calibrateOneNoteStroke,
  estimateOneNoteOutlineHeight,
  hasVisibleOneNoteOutlineContent,
  importOneNoteFiles,
  resolveOneNotePageLayout,
  type OneNoteImportAdapters,
} from '../src/services/import/oneNoteImporter.ts';
import type { OneNoteParsedOutline, OneNoteParserBackend } from '../src/services/import/oneNoteTypes.ts';
import {
  createOneNoteWasmBackendFromInstance,
  ONENOTE_ENCRYPTED_ERROR,
  ONENOTE_ENCRYPTED_GUID,
  ONENOTE_SECTION_GUID,
  ONENOTE_TOC_GUID,
  type OneNoteWasmExports,
  sniffOneNoteFile,
} from '../src/services/import/oneNoteWasmBridge.ts';

function makeBinaryFixture(header: Uint8Array, extraBytes = 64): Uint8Array {
  const out = new Uint8Array(header.length + extraBytes);
  out.set(header, 0);
  return out;
}

test('sniffOneNoteFile identifies .one, .onetoc2, .onepkg, encrypted sections, and unknown bytes without mutating input', () => {
  const oneBytes = makeBinaryFixture(ONENOTE_SECTION_GUID);
  const oneSnapshot = oneBytes.slice();
  assert.equal(sniffOneNoteFile(oneBytes, 'Notes.one'), 'one');
  assert.deepEqual(oneBytes, oneSnapshot);

  const tocBytes = makeBinaryFixture(ONENOTE_TOC_GUID);
  assert.equal(sniffOneNoteFile(tocBytes, 'Open Notebook.onetoc2'), 'onetoc2');

  const pkgBytes = new Uint8Array([0x4d, 0x53, 0x43, 0x46, 0x00, 0x00, 0x00, 0x00]);
  assert.equal(sniffOneNoteFile(pkgBytes, 'Archive.onepkg'), 'onepkg');

  const encryptedDirect = makeBinaryFixture(ONENOTE_ENCRYPTED_GUID);
  assert.equal(sniffOneNoteFile(encryptedDirect, 'Secret.one'), 'encrypted');

  const encryptedEmbedded = makeBinaryFixture(ONENOTE_SECTION_GUID, 128);
  encryptedEmbedded.set(ONENOTE_ENCRYPTED_GUID, 48);
  assert.equal(sniffOneNoteFile(encryptedEmbedded, 'Locked.one'), 'encrypted');

  const junk = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]); // %PDF-1.7
  assert.equal(sniffOneNoteFile(junk, 'fake.one'), 'unknown');
  assert.equal(sniffOneNoteFile(new Uint8Array([1, 2]), 'tiny.one'), 'unknown');
});

test('calibrateOneNoteStroke applies 1/6 highlighter width, 1/0.4 opacity, and WCAG Auto-Contrast with highlighter exemption', () => {
  const highlighter = calibrateOneNoteStroke(
    {
      points: [
        { x: 20, y: 40 },
        { x: 140, y: 42 },
      ],
      color: '#fde047',
      width: 18,
      opacity: 0.36,
      isHighlighter: true,
    },
    {
      inkColorMode: 'auto-contrast',
      paperColor: '#ffffff',
      scale: 1,
      offsetX: 0,
      offsetY: 0,
      layerId: 'layer-default',
    },
  );

  assert.equal(highlighter.tool, 'highlighter');
  assert.equal(highlighter.thickness, 3); // 18 / 6
  assert.equal(highlighter.opacity, 0.9); // 0.36 / 0.4
  assert.equal(highlighter.color, '#fde047'); // strictly exempt from auto-contrast darkening

  const darkModeWhitePen = calibrateOneNoteStroke(
    {
      points: [
        { x: 10, y: 10, pressure: 0.7 },
        { x: 50, y: 20, pressure: 0.8 },
      ],
      color: '#f5f5f5',
      width: 2.5,
      opacity: 1,
      isHighlighter: false,
    },
    {
      inkColorMode: 'auto-contrast',
      paperColor: '#ffffff',
      scale: 1,
      offsetX: 0,
      offsetY: 0,
      layerId: 'layer-default',
    },
  );

  assert.equal(darkModeWhitePen.tool, 'pen');
  assert.equal(darkModeWhitePen.color, '#111827');

  const keptWhitePen = calibrateOneNoteStroke(
    {
      points: [{ x: 0, y: 0 }, { x: 10, y: 10 }],
      color: '#f5f5f5',
      width: 2,
      isHighlighter: false,
    },
    {
      inkColorMode: 'keep',
      paperColor: '#ffffff',
      scale: 1,
      offsetX: 0,
      offsetY: 0,
      layerId: 'layer-default',
    },
  );
  assert.equal(keptWhitePen.color, '#f5f5f5');

  const recoloredPen = calibrateOneNoteStroke(
    {
      points: [{ x: 0, y: 0 }, { x: 10, y: 10 }],
      color: '#f5f5f5',
      width: 2,
      isHighlighter: false,
    },
    {
      inkColorMode: 'recolor',
      paperColor: '#ffffff',
      recolorHex: '#1d4ed8',
      scale: 1,
      offsetX: 0,
      offsetY: 0,
      layerId: 'layer-default',
    },
  );
  assert.equal(recoloredPen.color, '#1d4ed8');
});

test('buildTipTapDocFromOneNoteOutline converts headings, rich marks, lists, math, safe links, and strips unsafe javascript: links', () => {
  const doc = buildTipTapDocFromOneNoteOutline({
    x: 36,
    y: 72,
    width: 480,
    paragraphs: [
      { kind: 'heading', headingLevel: 1, runs: [{ text: 'Algorithms', bold: true }] },
      { kind: 'heading', headingLevel: 2, runs: [{ text: 'Complexity', italic: true }] },
      { kind: 'heading', headingLevel: 3, runs: [{ text: 'Notes', underline: true }] },
      {
        kind: 'paragraph',
        runs: [
          { text: 'Check ', strikethrough: true, code: true },
          { text: 'docs', href: 'https://panvas.app/docs' },
          { text: ' and ' },
          { text: 'bad', href: 'javascript:alert(1)' },
          { text: ' ' },
          { text: 'O(n \\log n)', isMath: true },
        ],
      },
      { kind: 'bulletItem', runs: [{ text: 'First bullet' }] },
      { kind: 'bulletItem', runs: [{ text: 'Second bullet' }] },
      { kind: 'orderedItem', runs: [{ text: 'Step 1' }] },
      { kind: 'orderedItem', runs: [{ text: 'Step 2' }] },
      { kind: 'codeBlock', runs: [{ text: 'const x = 1;' }] },
    ],
  }) as { type: string; content: Array<Record<string, any>> };

  assert.equal(doc.type, 'doc');
  assert.equal(doc.content[0].type, 'heading');
  assert.equal(doc.content[0].attrs.level, 1);
  assert.equal(doc.content[1].attrs.level, 2);
  assert.equal(doc.content[2].attrs.level, 3);

  const para = doc.content[3];
  assert.equal(para.type, 'paragraph');
  assert.deepEqual(para.content[0].marks, [{ type: 'strike' }, { type: 'code' }]);
  assert.equal(
    para.content[1].marks.some((m: { type: string; attrs?: { href?: string } }) => m.type === 'link' && m.attrs?.href === 'https://panvas.app/docs'),
    true,
  );
  // Unsafe javascript: link must be stripped
  assert.equal(para.content[3].marks, undefined);
  assert.equal(para.content[5].type, 'inlineMath');
  assert.equal(para.content[5].attrs.latex, 'O(n \\log n)');

  assert.equal(doc.content[4].type, 'bulletList');
  assert.equal(doc.content[4].content.length, 2);
  assert.equal(doc.content[5].type, 'orderedList');
  assert.equal(doc.content[5].content.length, 2);
  assert.equal(doc.content[6].type, 'codeBlock');
});

test('importOneNoteFiles maps nested SectionGroups to parentSectionId, saves strokes/text/images, surfaces warnings, and supports AbortSignal', async () => {
  const createdSections: Array<{ id: string; name: string; parentSectionId: string | null }> = [];
  const savedDrawings = new Map<string, DrawingData>();
  let seq = 0;

  const adapters: OneNoteImportAdapters = {
    createNotebook: async (_userId, _wsId, name) => ({ id: 'nb-imported', name }),
    createSection: async (_userId, _wsId, _nbId, name, parentSectionId = null) => {
      seq += 1;
      const rec = { id: `sec-${seq}`, name, parentSectionId: parentSectionId ?? null };
      createdSections.push(rec);
      return rec;
    },
    createPage: async (_userId, _wsId, _nbId, sectionId, title) => {
      seq += 1;
      return { id: `page-${seq}-${sectionId}`, title };
    },
    storeImage: async (_userId, _pageId, _fileName) => {
      seq += 1;
      return { id: `img-${seq}` };
    },
    saveDrawingData: async (_wsId, _nbId, pageId, data) => {
      savedDrawings.set(pageId, data as DrawingData);
    },
  };

  const fixtureBackend: OneNoteParserBackend = {
    async parseFiles() {
      return {
        notebookName: 'CS Study Notebook',
        warnings: ['Notebook-level non-fatal note'],
        sections: [
          {
            name: 'Overview',
            warnings: [],
            pages: [
              {
                title: 'Syllabus',
                outlines: [
                  {
                    x: 40,
                    y: 60,
                    width: 400,
                    paragraphs: [{ kind: 'heading', headingLevel: 1, runs: [{ text: 'Week 1' }] }],
                  },
                ],
                strokes: [
                  {
                    points: [{ x: 10, y: 10 }, { x: 80, y: 12 }],
                    color: '#f5f5f5',
                    width: 2,
                    opacity: 1,
                    isHighlighter: false,
                  },
                  {
                    points: [{ x: 10, y: 20 }, { x: 80, y: 22 }],
                    color: '#fde047',
                    width: 18,
                    opacity: 0.36,
                    isHighlighter: true,
                  },
                ],
                images: [
                  {
                    x: 50,
                    y: 200,
                    width: 160,
                    height: 120,
                    mimeType: 'image/png',
                    fileName: 'diagram.png',
                    bytes: new Uint8Array([137, 80, 78, 71]),
                  },
                ],
                warnings: ['Skipped unsupported OLE attachment'],
              },
            ],
          },
        ],
        sectionGroups: [
          {
            name: 'Data Structures',
            sections: [
              {
                name: 'Graphs',
                warnings: ['Minor ink pressure fallback'],
                pages: [
                  {
                    title: 'BFS vs DFS',
                    outlines: [],
                    strokes: [],
                    images: [],
                    warnings: [],
                  },
                ],
              },
            ],
            sectionGroups: [
              {
                name: 'Advanced Trees',
                sections: [
                  {
                    name: 'Segment Trees',
                    warnings: [],
                    pages: [],
                  },
                ],
                sectionGroups: [],
              },
            ],
          },
        ],
      };
    },
  };

  const oneBytes = makeBinaryFixture(ONENOTE_SECTION_GUID);
  const result = await importOneNoteFiles({
    files: [{ name: 'Overview.one', bytes: oneBytes }],
    workspaceId: 'ws-1',
    userId: null,
    destination: 'new-notebook',
    inkColorMode: 'auto-contrast',
    parserBackend: fixtureBackend,
    adapters,
  });

  assert.equal(result.notebookId, 'nb-imported');
  assert.equal(result.notebookName, 'CS Study Notebook');
  assert.equal(result.sectionCount, 2); // Overview + Data Structures group
  assert.equal(result.subSectionCount, 3); // Graphs + Advanced Trees + Segment Trees
  assert.equal(result.pageCount, 3);
  assert.equal(result.strokeCount, 2);
  assert.equal(result.textObjectCount, 1);
  assert.equal(result.imageCount, 1);
  assert.deepEqual(result.warnings, [
    'Notebook-level non-fatal note',
    'Skipped unsupported OLE attachment',
    'Minor ink pressure fallback',
  ]);

  // Verify nested parentSectionId links
  const overview = createdSections.find((s) => s.name === 'Overview')!;
  const dataStructures = createdSections.find((s) => s.name === 'Data Structures')!;
  const graphs = createdSections.find((s) => s.name === 'Graphs')!;
  const advTrees = createdSections.find((s) => s.name === 'Advanced Trees')!;
  const segTrees = createdSections.find((s) => s.name === 'Segment Trees')!;
  assert.equal(overview.parentSectionId, null);
  assert.equal(dataStructures.parentSectionId, null);
  assert.equal(graphs.parentSectionId, dataStructures.id);
  assert.equal(advTrees.parentSectionId, dataStructures.id);
  assert.equal(segTrees.parentSectionId, advTrees.id);

  // Verify first page drawing object ordering: image -> highlighter -> pen -> text
  const firstDrawing = savedDrawings.get(result.firstPageId)!;
  assert.equal(firstDrawing.properties.layoutMode, 'freeform');
  assert.equal(firstDrawing.objects!.length, 4);
  assert.equal(firstDrawing.objects![0].type, 'image');
  assert.equal(firstDrawing.objects![1].type, 'stroke');
  assert.equal((firstDrawing.objects![1] as any).tool, 'highlighter');
  assert.equal(firstDrawing.objects![2].type, 'stroke');
  assert.equal((firstDrawing.objects![2] as any).tool, 'pen');
  assert.equal((firstDrawing.objects![2] as any).color, '#111827');
  assert.equal(firstDrawing.objects![3].type, 'text');

  // Verify encrypted rejection
  const encryptedBytes = makeBinaryFixture(ONENOTE_ENCRYPTED_GUID);
  await assert.rejects(
    () =>
      importOneNoteFiles({
        files: [{ name: 'Locked.one', bytes: encryptedBytes }],
        workspaceId: 'ws-1',
        userId: null,
        destination: 'new-notebook',
        inkColorMode: 'auto-contrast',
        parserBackend: fixtureBackend,
        adapters,
      }),
    new RegExp(ONENOTE_ENCRYPTED_ERROR.slice(0, 32)),
  );

  // Verify AbortSignal cancellation
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(
    () =>
      importOneNoteFiles({
        files: [{ name: 'Overview.one', bytes: oneBytes }],
        workspaceId: 'ws-1',
        userId: null,
        destination: 'new-notebook',
        inkColorMode: 'auto-contrast',
        signal: ac.signal,
        parserBackend: fixtureBackend,
        adapters,
      }),
    (err: Error) => err.name === 'AbortError',
  );
});

test('Sidebar + New item menu dispatches OneNote/Office CustomEvents without static OneNote/Office imports', async () => {
  const sidebarSource = await readFile(new URL('../src/components/layout/Sidebar.tsx', import.meta.url), 'utf8');
  assert.match(sidebarSource, /panvas:open-onenote-import/);
  assert.match(sidebarSource, /panvas:new-docx/);
  assert.match(sidebarSource, /panvas:new-pptx/);
  assert.match(sidebarSource, /panvas:import-office-file/);
  assert.doesNotMatch(sidebarSource, /ImportOneNoteModal|oneNoteImporter|oneNoteWasmBridge|docxCodec|pptxCodec/);
});

test('compiled public/wasm/panvas-onenote.wasm instantiates cleanly and exposes required C-ABI exports', async () => {
  const wasmPath = new URL('../public/wasm/panvas-onenote.wasm', import.meta.url);
  assert.ok(existsSync(wasmPath), 'public/wasm/panvas-onenote.wasm must exist on disk');

  const wasmBytes = await readFile(wasmPath);
  const { instance } = await WebAssembly.instantiate(wasmBytes, {});
  const exports = instance.exports as unknown as OneNoteWasmExports;

  assert.ok(exports.memory instanceof WebAssembly.Memory);
  assert.equal(typeof exports.alloc, 'function');
  assert.equal(typeof exports.dealloc, 'function');
  assert.equal(typeof exports.parse_bundle, 'function');
  assert.equal(typeof exports.free_result, 'function');

  // Exercise the real WASM C-ABI bridge with invalid input to confirm clean error JSON + memory lifecycle
  const backend = createOneNoteWasmBackendFromInstance(exports);
  await assert.rejects(
    () =>
      backend.parseFiles([
        {
          name: 'invalid.one',
          bytes: new Uint8Array([0x00, 0x01, 0x02, 0x03]),
        },
      ]),
    /Failed to parse OneNote section|NotASectionFile|Malformed|invalid/i,
  );
});

test('OneNote importer preserves unified 1:1 ink/image coordinates, wide Infinite pages, and per-page property overrides without shrink-fit', async () => {
  const savedDrawings = new Map<string, DrawingData>();
  const savedOverrides = new Map<string, Record<string, unknown>>();
  let notebookDefaults: Record<string, unknown> | null = null;
  let seq = 0;

  // Wide OneNote page (1450px wide) with two distinct images and ink strokes anchored over image #1
  const widePage = {
    title: 'Wide Lecture Board',
    width: 1200,
    height: 1100,
    pageSizeKind: 'auto' as const,
    orientation: 'portrait' as const,
    backgroundColor: '#fdf6e3',
    template: 'Large grid' as const,
    ruleLineColor: '#cbd5e1',
    outlines: [],
    images: [
      {
        x: 48,
        y: 130,
        width: 555,
        height: 152,
        mimeType: 'image/png',
        fileName: 'question.png',
        bytes: new Uint8Array([137, 80, 78, 71]),
      },
      {
        x: 720,
        y: 340,
        width: 680,
        height: 220,
        mimeType: 'image/png',
        fileName: 'solution.png',
        bytes: new Uint8Array([137, 80, 78, 71]),
      },
    ],
    strokes: [
      {
        points: [
          { x: 120, y: 180 },
          { x: 240, y: 210 },
        ],
        color: '#ebe04b',
        width: 2,
        opacity: 1,
        isHighlighter: false,
      },
    ],
    warnings: [],
  };

  const layout = resolveOneNotePageLayout(widePage);
  assert.equal(layout.scale, 1);
  assert.equal(layout.offsetX, 0);
  assert.equal(layout.offsetY, 0);
  assert.equal(layout.properties.pageSize, 'Infinite');
  assert.ok((layout.properties.infiniteWidth ?? 0) >= 1448, 'wide page must NOT shrink-fit to 794px A4');
  assert.equal(layout.properties.paperColor, '#fdf6e3');
  assert.equal(layout.properties.template, 'Large grid');
  assert.equal(layout.properties.ruleLineColor, '#cbd5e1');

  const adapters: OneNoteImportAdapters = {
    createNotebook: async (_u, _w, name) => ({ id: 'nb-wide', name }),
    createSection: async (_u, _w, _nb, name) => ({ id: `sec-${++seq}`, name }),
    createPage: async (_u, _w, _nb, _sec, title) => ({ id: `page-${++seq}`, title }),
    storeImage: async () => ({ id: `img-${++seq}` }),
    saveDrawingData: async (_w, _nb, pageId, data) => {
      savedDrawings.set(pageId, data as DrawingData);
    },
    setPagePropertyOverrides: async (_w, pageId, overrides) => {
      savedOverrides.set(pageId, overrides as Record<string, unknown>);
    },
    setNotebookPageDefaults: async (_w, _nb, defaults) => {
      notebookDefaults = defaults as unknown as Record<string, unknown>;
    },
  };

  const oneBytes = makeBinaryFixture(ONENOTE_SECTION_GUID);
  const res = await importOneNoteFiles({
    files: [{ name: 'Lecture.one', bytes: oneBytes }],
    workspaceId: 'ws-1',
    userId: null,
    destination: 'new-notebook',
    inkColorMode: 'keep',
    parserBackend: {
      async parseFiles() {
        return {
          notebookName: 'Aptitude',
          sections: [{ name: 'Ages', pages: [widePage], warnings: [] }],
          sectionGroups: [],
          warnings: [],
        };
      },
    },
    adapters,
  });

  const drawing = savedDrawings.get(res.firstPageId)!;
  const imgObjs = drawing.objects!.filter((o) => o.type === 'image') as any[];
  const strokeObjs = drawing.objects!.filter((o) => o.type === 'stroke') as any[];

  // Images stay at exact non-overlapping 1:1 coordinates
  assert.equal(imgObjs.length, 2);
  assert.equal(imgObjs[0].x, 48);
  assert.equal(imgObjs[0].y, 130);
  assert.equal(imgObjs[0].width, 555);
  assert.equal(imgObjs[1].x, 720);
  assert.equal(imgObjs[1].y, 340);
  assert.ok(imgObjs[0].y + imgObjs[0].height < imgObjs[1].y, 'separate images must not overlap');

  // Ink stroke stays anchored at exact relative offset inside image #1 with original color preserved
  assert.equal(strokeObjs[0].points[0].x - imgObjs[0].x, 72);
  assert.equal(strokeObjs[0].points[0].y - imgObjs[0].y, 50);
  assert.equal(strokeObjs[0].color, '#ebe04b');

  // Per-page overrides + notebook defaults persisted so Panvas default paper never overrides OneNote
  const overrides = savedOverrides.get(res.firstPageId)!;
  assert.equal(overrides.paperColor, '#fdf6e3');
  assert.equal(overrides.template, 'Large grid');
  assert.equal(overrides.pageSize, 'Infinite');
  assert.equal(notebookDefaults?.paperColor, '#fdf6e3');

  // Verify ImportOneNoteModal defaults inkColorMode to 'keep'
  const modalSource = await readFile(new URL('../src/components/import/ImportOneNoteModal.tsx', import.meta.url), 'utf8');
  assert.match(modalSource, /useState<InkColorMode>\('keep'\)/);
});

test('OneNote importer eliminates code-token fragmentation, converts tables, prunes empty outlines, and avoids text-vs-ink collisions', async () => {
  const problemOutline: OneNoteParsedOutline = {
    x: 85.8,
    y: 113.7,
    width: 682.2,
    paragraphs: [
      { kind: 'heading', headingLevel: 2, runs: [{ text: '81. Search in Rotated Sorted Array II', bold: true, fontSize: 18 }] },
      { kind: 'paragraph', runs: [{ text: 'Medium', fontSize: 9 }, { text: '  ' }, { text: 'Topics', fontSize: 9 }] },
      { kind: 'paragraph', runs: [{ text: '\u00a0' }] },
      { kind: 'paragraph', runs: [{ text: '\u00a0' }] },
      { kind: 'paragraph', runs: [{ text: 'There is an integer array nums sorted in non-decreasing order.\rBefore being passed to your function, nums is rotated at an unknown pivot index k.', fontSize: 10 }] },
      { kind: 'paragraph', runs: [{ text: 'Example 1:', bold: true, fontSize: 10 }] },
      { kind: 'paragraph', runs: [{ text: 'Input: ', bold: true, fontSize: 10 }, { text: 'nums = [2,5,6,0,0,1,2], target = 0', code: true, fontSize: 10 }, { text: ' ', code: true }] },
      { kind: 'bulletItem', runs: [{ text: '1 <= nums.length <= 5000', fontSize: 10 }] },
      { kind: 'bulletItem', runs: [{ text: '-10^4 <= nums[i] <= 10^4', fontSize: 10 }] },
    ],
  };

  const javaCodeOutline: OneNoteParsedOutline = {
    x: 255.9,
    y: 4422.3,
    width: 624,
    paragraphs: [
      { kind: 'paragraph', runs: [{ text: '\u00a0' }] },
      { kind: 'paragraph', runs: [{ text: 'class', code: true, fontSize: 9 }, { text: ' ', code: true }, { text: 'Solution', code: true, fontSize: 9 }, { text: ' {', code: true }] },
      { kind: 'paragraph', runs: [{ text: '\u00a0\u00a0\u00a0\u00a0', code: true }, { text: 'public', code: true, fontSize: 9 }, { text: ' ', code: true }, { text: 'int', code: true, fontSize: 9 }, { text: ' ', code: true }, { text: 'splitArray', code: true, fontSize: 9 }, { text: '(int[] nums, int k) {', code: true }] },
      { kind: 'paragraph', runs: [{ text: '        int lo = 0, hi = 0;', code: true, fontSize: 9 }] },
      { kind: 'paragraph', runs: [{ text: '        for (int n : nums) { lo = Math.max(lo, n); hi += n; }', code: true, fontSize: 9 }] },
      { kind: 'paragraph', runs: [{ text: '        return lo;', code: true, fontSize: 9 }] },
      { kind: 'paragraph', runs: [{ text: '    }', code: true, fontSize: 9 }] },
      { kind: 'paragraph', runs: [{ text: '}', code: true, fontSize: 9 }] },
    ],
  };

  const tableAndMultilineCodeOutline: OneNoteParsedOutline = {
    x: 1080,
    y: 918.4,
    width: 602.6,
    paragraphs: [
      {
        kind: 'table',
        runs: [],
        tableRows: [
          [
            [{ kind: 'paragraph', runs: [{ text: 'Step', bold: true }] }],
            [{ kind: 'paragraph', runs: [{ text: 'Window', bold: true }] }],
          ],
          [
            [{ kind: 'paragraph', runs: [{ text: '1' }] }],
            [{ kind: 'paragraph', runs: [{ text: '[1, 2, 3]' }] }],
          ],
          [
            [{ kind: 'paragraph', runs: [{ text: '2' }] }],
            [{ kind: 'paragraph', runs: [{ text: '[2, 3, 4]' }] }],
          ],
        ],
      },
      {
        kind: 'paragraph',
        runs: [
          {
            text: 'int left = 0;\rint right = arr.length - k;\rreturn left;\r',
            code: true,
            fontSize: 10,
          },
        ],
      },
    ],
  };

  const strayEmptyOutline: OneNoteParsedOutline = {
    x: 427.1,
    y: 4154.6,
    width: 624,
    paragraphs: [{ kind: 'paragraph', runs: [{ text: ' \u00a0\r\n' }] }],
  };

  assert.equal(hasVisibleOneNoteOutlineContent(problemOutline), true);
  assert.equal(hasVisibleOneNoteOutlineContent(javaCodeOutline), true);
  assert.equal(hasVisibleOneNoteOutlineContent(tableAndMultilineCodeOutline), true);
  assert.equal(hasVisibleOneNoteOutlineContent(strayEmptyOutline), false);

  // 1. Problem outline preserves compact pt->px font sizes, hardBreak for \r, and collapses duplicate blank spacers
  const problemDoc = buildTipTapDocFromOneNoteOutline(problemOutline) as { type: string; content: Array<Record<string, any>> };
  const paraWithBreak = problemDoc.content.find(
    (node) => node.type === 'paragraph' && Array.isArray(node.content) && node.content.some((c: any) => c.type === 'hardBreak'),
  );
  assert.ok(paraWithBreak, 'internal \\r line breaks must convert to TipTap hardBreak nodes');
  const sizedText = paraWithBreak.content.find((c: any) => c.type === 'text');
  assert.ok(
    sizedText.marks?.some((m: any) => m.type === 'textStyle' && m.attrs?.fontSize === '13.3px'),
    '10pt OneNote text must emit 13.3px fontSize textStyle mark',
  );
  // Consecutive blank paragraphs collapsed to at most one
  let maxConsecutiveEmpty = 0;
  let curEmpty = 0;
  for (const block of problemDoc.content) {
    if (block.type === 'paragraph' && (!block.content || block.content.length === 0)) {
      curEmpty += 1;
      maxConsecutiveEmpty = Math.max(maxConsecutiveEmpty, curEmpty);
    } else {
      curEmpty = 0;
    }
  }
  assert.equal(maxConsecutiveEmpty, 1, 'duplicate blank paragraphs must be collapsed');
  // Whitespace-only run never gets inline code mark
  const exampleInputPara = problemDoc.content.find(
    (node) => node.type === 'paragraph' && Array.isArray(node.content) && node.content.some((c: any) => c.text === 'Input: '),
  )!;
  const trailingSpaceNode = exampleInputPara.content[exampleInputPara.content.length - 1];
  assert.equal(trailingSpaceNode.marks?.some((m: any) => m.type === 'code') ?? false, false);

  // 2. Java code outline collapses into a SINGLE TipTap codeBlock with language 'java' and clean spaces
  const codeDoc = buildTipTapDocFromOneNoteOutline(javaCodeOutline) as { type: string; content: Array<Record<string, any>> };
  assert.equal(codeDoc.content.length, 1);
  assert.equal(codeDoc.content[0].type, 'codeBlock');
  assert.equal(codeDoc.content[0].attrs.language, 'java');
  const codeText = codeDoc.content[0].content[0].text as string;
  assert.match(codeText, /^class Solution \{\n    public int splitArray\(int\[\] nums, int k\) \{/);
  assert.doesNotMatch(codeText, /\u00a0|\r/);

  // 3. Table + multi-line \r code paragraph produce real TipTap table and codeBlock
  const tableDoc = buildTipTapDocFromOneNoteOutline(tableAndMultilineCodeOutline) as { type: string; content: Array<Record<string, any>> };
  assert.equal(tableDoc.content[0].type, 'table');
  assert.equal(tableDoc.content[0].content.length, 3);
  assert.equal(tableDoc.content[0].content[0].content[0].type, 'tableHeader');
  assert.equal(tableDoc.content[0].content[1].content[0].type, 'tableCell');
  assert.equal(tableDoc.content[1].type, 'codeBlock');
  assert.equal(tableDoc.content[1].content[0].text, 'int left = 0;\nint right = arr.length - k;\nreturn left;');

  // 4. Problem outline sits strictly above ink starting at y=693, and page layout covers full code outline bottom
  const problemHeight = estimateOneNoteOutlineHeight(problemOutline);
  assert.ok(problemOutline.y + problemHeight < 693, `problem outline bottom (${problemOutline.y + problemHeight}) must stay above ink at y=693`);

  const codeHeight = estimateOneNoteOutlineHeight(javaCodeOutline);
  assert.ok(codeHeight > 140, 'code outline height estimate must cover all lines plus code block chrome');

  const page = {
    title: '410. Split Array Largest Sum',
    width: 1005.3,
    height: 1044,
    pageSizeKind: 'auto' as const,
    orientation: 'portrait' as const,
    backgroundColor: '#1e1e1e',
    template: 'Blank' as const,
    outlines: [problemOutline, javaCodeOutline, tableAndMultilineCodeOutline, strayEmptyOutline],
    strokes: [
      { points: [{ x: 20, y: 693 }, { x: 870, y: 4365 }], color: '#ffffff', width: 2, opacity: 1, isHighlighter: false },
    ],
    images: [],
    warnings: [],
  };

  const layout = resolveOneNotePageLayout(page);
  assert.equal(layout.properties.pageSize, 'Infinite');
  assert.ok((layout.properties.infiniteWidth ?? 0) >= 1682 + 48);
  assert.ok((layout.properties.layoutExtent ?? 0) >= javaCodeOutline.y + codeHeight + 96);

  // 5. importOneNoteFiles prunes stray empty outlines and persists estimatedHeight metadata
  const savedDrawings = new Map<string, DrawingData>();
  let seq = 0;
  const res = await importOneNoteFiles({
    files: [{ name: 'DSA.one', bytes: makeBinaryFixture(ONENOTE_SECTION_GUID) }],
    workspaceId: 'ws-1',
    userId: null,
    destination: 'new-notebook',
    inkColorMode: 'keep',
    parserBackend: {
      async parseFiles() {
        return {
          notebookName: 'DSA',
          sections: [{ name: 'Binary Search', pages: [page], warnings: [] }],
          sectionGroups: [],
          warnings: [],
        };
      },
    },
    adapters: {
      createNotebook: async (_u, _w, name) => ({ id: 'nb-dsa', name }),
      createSection: async (_u, _w, _nb, name) => ({ id: `sec-${++seq}`, name }),
      createPage: async (_u, _w, _nb, _sec, title) => ({ id: `page-${++seq}`, title }),
      storeImage: async () => ({ id: `img-${++seq}` }),
      saveDrawingData: async (_w, _nb, pageId, data) => {
        savedDrawings.set(pageId, data as DrawingData);
      },
    },
  });

  assert.equal(res.textObjectCount, 3, 'stray empty outline must be pruned during import');
  const drawing = savedDrawings.get(res.firstPageId)!;
  const textObjs = drawing.objects!.filter((o) => o.type === 'text') as any[];
  assert.equal(textObjs.length, 3);
  for (const obj of textObjs) {
    assert.equal(obj.metadata.importedFrom, 'onenote');
    assert.ok(typeof obj.metadata.estimatedHeight === 'number' && obj.metadata.estimatedHeight > 0);
  }
});

test('Mixed A4 + wide/tall Infinite pages preserve dimensions, clamp canvas backing <= 8192px, and invalidate stale render-window bitmaps without dropping paint completion', async () => {
  const { resolveNotebookPageLayout, resolvePageProperties } = await import('../src/lib/pageProperties.ts');
  const { positionedContentBottom } = await import('../src/components/notebook/documentFlowGeometry.ts');
  const { MAX_CANVAS_DIMENSION, ViewportManager, resolveCanvasBackingScale } = await import('../src/components/notebook/engine/ViewportManager.ts');
  const { DrawingEngine } = await import('../src/components/notebook/engine/DrawingEngine.ts');
  const { ShapeManager } = await import('../src/components/notebook/engine/ShapeManager.ts');
  const { ImageManager } = await import('../src/components/notebook/engine/ImageManager.ts');
  const { DEFAULT_PAGE_PROPERTY_SET } = await import('../src/types/notebook.ts');

  // 1. Mixed section: A4 + wide Infinite + very tall Infinite (>5000px)
  const mixedLayout = resolveNotebookPageLayout([
    { id: 'p-a4', properties: { ...DEFAULT_PAGE_PROPERTY_SET, pageSize: 'A4' } },
    { id: 'p-wide', properties: { ...DEFAULT_PAGE_PROPERTY_SET, pageSize: 'Infinite', infiniteWidth: 1746, layoutExtent: 1800 } },
    { id: 'p-tall', properties: { ...DEFAULT_PAGE_PROPERTY_SET, pageSize: 'Infinite', infiniteWidth: 1020, layoutExtent: 5400 } },
  ]);
  assert.equal(mixedLayout.totalWidth, 1746);
  assert.deepEqual(
    mixedLayout.positions.map((p) => ({ id: p.id, w: p.width, h: p.height })),
    [
      { id: 'p-a4', w: 794, h: 1123 },
      { id: 'p-wide', w: 1746, h: 1800 },
      { id: 'p-tall', w: 1020, h: 5400 },
    ],
  );
  assert.equal(mixedLayout.positions[0].x, (1746 - 794) / 2);
  assert.equal(mixedLayout.positions[1].x, 0);
  assert.equal(mixedLayout.positions[2].x, (1746 - 1020) / 2);

  // 2. resolvePageProperties preserves infiniteWidth + layoutExtent from persisted drawing properties
  const resolvedInfinite = resolvePageProperties(
    undefined,
    { id: 'p-inf', notebookId: 'n', sectionId: 's', title: 'Inf', createdAt: 1, updatedAt: 1, order: 0, userId: null, pagePropertyOverrides: { pageSize: 'Infinite' } },
    { pageSize: 'Infinite', infiniteWidth: 1680, layoutExtent: 5200 },
  );
  assert.equal(resolvedInfinite.infiniteWidth, 1680);
  assert.equal(resolvedInfinite.layoutExtent, 5200);

  // 3. positionedContentBottom accounts for unmeasured OneNote text estimatedHeight
  assert.equal(
    positionedContentBottom([
      {
        id: 't1',
        type: 'text',
        x: 256,
        y: 4422,
        width: 624,
        content: { type: 'doc', content: [] },
        createdAt: 1,
        metadata: { importedFrom: 'onenote', estimatedHeight: 620 },
      },
    ]),
    5042,
  );

  // 4. High-DPR tall canvas backing clamps strictly <= MAX_CANVAS_DIMENSION (8192)
  const scale = resolveCanvasBackingScale(3, 2, 1800, 5600);
  assert.ok(Math.floor(1800 * scale) <= MAX_CANVAS_DIMENSION);
  assert.ok(Math.floor(5600 * scale) <= MAX_CANVAS_DIMENSION);

  const mockCtx = () => ({
    save() {},
    restore() {},
    scale() {},
    transform() {},
    setTransform() {},
    resetTransform() {},
    translate() {},
    clearRect() {},
    fillRect() {},
    beginPath() {},
    rect() {},
    clip() {},
    moveTo() {},
    lineTo() {},
    closePath() {},
    fill() {},
    stroke() {},
    drawImage() {},
    getTransform() {
      return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0, inverse: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }) };
    },
    canvas: null as any,
  });
  const makeMockCanvas = () => {
    const ctx = mockCtx();
    const canvas = {
      width: 0,
      height: 0,
      isConnected: true,
      style: { width: '', height: '' },
      getContext: () => ctx,
    } as unknown as HTMLCanvasElement;
    ctx.canvas = canvas;
    return canvas;
  };

  const vp = new ViewportManager();
  const tallCanvas = makeMockCanvas();
  vp.configureCanvas(tallCanvas, 1800, 9000, 4);
  assert.ok(tallCanvas.width <= MAX_CANVAS_DIMENSION && tallCanvas.height <= MAX_CANVAS_DIMENSION);

  // 5. DrawingEngine invalidates stale render-window bitmaps on origin shift & preserves completion across resize()
  const drawing = new DrawingEngine(vp, new ShapeManager(), new ImageManager());
  const baseCanvas = makeMockCanvas();
  vp.setRenderWindowRect({ left: 0, top: 0, width: 800, height: 1200 });
  drawing.setCanvas(baseCanvas, 800, 1200);
  const sceneKey = { version: 2, objects: [], layers: [], activeLayerId: 'default' };
  drawing.markSurfaceCurrent(sceneKey);
  assert.equal(drawing.isSurfaceCurrent(sceneKey), true);

  // Moving the render window to y=2400 must invalidate the y=0 bitmap immediately
  vp.setRenderWindowRect({ left: 0, top: 2400, width: 800, height: 1200 });
  assert.equal(drawing.isSurfaceCurrent(sceneKey), false);

  // Resize during a pending live paint must NOT swallow the redrawCompletion callback
  let completed = 0;
  drawing.setCoalesceRedraws(false);
  drawing.scheduleRedraw(() => { completed += 1; });
  drawing.resize(800, 1300);
  assert.equal(completed, 1, 'resize() must preserve redrawCompletion so first-pass live painting becomes visible without clicking');

  // 6. Verify NotebookRenderer, NotebookPageView, and PageRenderer guards stay intact
  const [notebookRendererSrc, pageViewSrc, pageRendererSrc] = await Promise.all([
    readFile(new URL('../src/components/notebook/NotebookRenderer.tsx', import.meta.url), 'utf8'),
    readFile(new URL('../src/components/notebook/NotebookPageView.tsx', import.meta.url), 'utf8'),
    readFile(new URL('../src/components/notebook/PageRenderer.tsx', import.meta.url), 'utf8'),
  ]);
  assert.match(notebookRendererSrc, /pageSize === 'Infinite' && drawingGestureActiveRef\.current/);
  assert.match(pageRendererSrc, /properties\.pageSize !== 'Infinite'/);
  assert.match(pageViewSrc, /staticConfiguration = `\$\{staticRasterLeft\}:\$\{staticRasterTop\}:\$\{staticRasterWidth\}:\$\{staticRasterHeight\}/);
});
