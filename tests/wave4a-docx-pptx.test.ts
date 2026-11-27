import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { readZipEntries, parseXml, serializeXml, writeZipEntries } from '../src/services/office/ooxmlZip.ts';
import {
  buildDocxArchive,
  createBlankWordDoc,
  importDocxToWordDoc,
  parseDocxArchive,
} from '../src/services/office/docxCodec.ts';
import {
  getWordDoc,
  listWordDocs,
  listWordDocsByWorkspace,
  moveWordDocLocation,
  permanentlyDeleteWordDoc,
  remapWordDocsBackup,
  renameWordDoc,
  resetMemoryWordDocs,
  restoreWordDoc,
  saveWordDoc,
  softDeleteWordDoc,
  softDeleteWordDocsByHierarchy,
  togglePinWordDoc,
  validateWordDocsBackup,
} from '../src/services/office/wordDocDb.ts';
import {
  createBlankDeck,
  createBlankSlide,
  exportPptxDeck,
  importPptxFile,
} from '../src/services/office/pptxCodec.ts';
import {
  getSlideDeck,
  listSlideDecks,
  listSlideDecksByWorkspace,
  moveSlideDeckLocation,
  permanentlyDeleteSlideDeck,
  remapSlideDecksBackup,
  renameSlideDeck,
  resetMemorySlideDecks,
  restoreSlideDeck,
  saveSlideDeck,
  softDeleteSlideDeck,
  softDeleteSlideDecksByHierarchy,
  togglePinSlideDeck,
  validateSlideDecksBackup,
} from '../src/services/office/slideDeckDb.ts';
import { resolveOfficeBreadcrumbs } from '../src/lib/hierarchyTree.ts';

// 1x1 transparent PNG bytes
const SAMPLE_PNG_BYTES = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41,
  0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
  0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

test('pure-TS XML parser preserves whitespace, namespaces, and entities without DOMParser', () => {
  const xml = '<w:p xmlns:w="http://example.com"><w:r><w:t xml:space="preserve">  Hello &amp; &lt;World&gt;  </w:t></w:r></w:p>';
  const parsed = parseXml(xml);
  assert.equal(parsed.tag, 'w:p');
  assert.equal(parsed.children[0].children[0].text, '  Hello & <World>  ');
  const reserialized = serializeXml(parsed, false);
  assert.ok(reserialized.includes('  Hello &amp; &lt;World&gt;  '));
});

test('readZipEntries rejects corrupt and non-ZIP bytes cleanly', async () => {
  await assert.rejects(() => readZipEntries(new Uint8Array([1, 2, 3, 4])), /missing ZIP header/i);
  await assert.rejects(() => readZipEntries(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0xff, 0xff])), /corrupted ZIP/i);
});

test('binary .docx round-trip preserves headings, alignment, marks, safe links, lists, tables, and PNG bytes', async () => {
  const tiptapDoc = {
    type: 'doc',
    content: [
      { type: 'heading', attrs: { level: 1, textAlign: 'center' }, content: [{ type: 'text', text: 'Quarterly Report' }] },
      { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Summary' }] },
      { type: 'heading', attrs: { level: 3 }, content: [{ type: 'text', text: 'Details' }] },
      {
        type: 'paragraph',
        attrs: { textAlign: 'right' },
        content: [
          { type: 'text', text: 'Bold', marks: [{ type: 'bold' }] },
          { type: 'text', text: ' ' },
          { type: 'text', text: 'Italic', marks: [{ type: 'italic' }] },
          { type: 'text', text: ' ' },
          { type: 'text', text: 'Underline', marks: [{ type: 'underline' }] },
          { type: 'text', text: ' ' },
          { type: 'text', text: 'Strike', marks: [{ type: 'strike' }] },
          { type: 'text', text: ' ' },
          { type: 'text', text: 'const x = 1', marks: [{ type: 'code' }] },
          { type: 'text', text: ' ' },
          { type: 'text', text: 'Red', marks: [{ type: 'textStyle', attrs: { color: '#dc2626' } }] },
          { type: 'text', text: ' ' },
          { type: 'text', text: 'Marked', marks: [{ type: 'highlight', attrs: { color: '#fef08a' } }] },
          { type: 'text', text: ' ' },
          { type: 'text', text: 'SafeLink', marks: [{ type: 'link', attrs: { href: 'https://panvas.app/docs' } }] },
          { type: 'text', text: ' ' },
          { type: 'text', text: 'BadLink', marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }] },
        ],
      },
      {
        type: 'bulletList',
        content: [
          { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Bullet A' }] }] },
          { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Bullet B' }] }] },
        ],
      },
      {
        type: 'orderedList',
        content: [
          { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Step 1' }] }] },
          { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Step 2' }] }] },
        ],
      },
      {
        type: 'table',
        content: [
          {
            type: 'tableRow',
            content: [
              { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Metric' }] }] },
              { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Value' }] }] },
            ],
          },
          {
            type: 'tableRow',
            content: [
              { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Latency' }] }] },
              { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: '12ms' }] }] },
            ],
          },
        ],
      },
      {
        type: 'image',
        attrs: { fileId: 'img-sample', alt: 'Diagram', width: 240, height: 120 },
      },
    ],
  };

  const docxBytes = await buildDocxArchive({
    title: 'Quarterly Report',
    tiptapDoc,
    resolveImage: async (fileId) =>
      fileId === 'img-sample'
        ? { bytes: SAMPLE_PNG_BYTES, mimeType: 'image/png', fileName: 'diagram.png' }
        : null,
  });

  const parsed = await parseDocxArchive(docxBytes);
  assert.equal(parsed.title, 'Quarterly Report');
  assert.equal(parsed.images.length, 1);
  assert.deepEqual(parsed.images[0].bytes, SAMPLE_PNG_BYTES);

  const content = (parsed.tiptapDoc as { content: any[] }).content;
  const headings = content.filter(n => n.type === 'heading');
  assert.deepEqual(headings.map(h => h.attrs.level), [1, 2, 3]);
  assert.equal(headings[0].attrs.textAlign, 'center');

  const richPara = content.find(n => n.type === 'paragraph' && n.attrs?.textAlign === 'right');
  assert.ok(richPara);
  const runs = richPara.content as any[];
  assert.ok(runs.some(r => r.text === 'Bold' && r.marks?.some((m: any) => m.type === 'bold')));
  assert.ok(runs.some(r => r.text === 'Italic' && r.marks?.some((m: any) => m.type === 'italic')));
  assert.ok(runs.some(r => r.text === 'Underline' && r.marks?.some((m: any) => m.type === 'underline')));
  assert.ok(runs.some(r => r.text === 'Strike' && r.marks?.some((m: any) => m.type === 'strike')));
  assert.ok(runs.some(r => r.text === 'const x = 1' && r.marks?.some((m: any) => m.type === 'code')));
  assert.ok(runs.some(r => r.text === 'Red' && r.marks?.some((m: any) => m.type === 'textStyle' && m.attrs.color === '#dc2626')));
  assert.ok(runs.some(r => r.text === 'Marked' && r.marks?.some((m: any) => m.type === 'highlight')));
  assert.ok(runs.some(r => r.text === 'SafeLink' && r.marks?.some((m: any) => m.type === 'link' && m.attrs.href === 'https://panvas.app/docs')));
  const badLinkRun = runs.find(r => r.text === 'BadLink');
  assert.ok(badLinkRun);
  assert.equal(Boolean(badLinkRun.marks?.some((m: any) => m.type === 'link')), false);

  const bulletList = content.find(n => n.type === 'bulletList');
  assert.equal(bulletList?.content.length, 2);
  const orderedList = content.find(n => n.type === 'orderedList');
  assert.equal(orderedList?.content.length, 2);

  const table = content.find(n => n.type === 'table');
  assert.equal(table?.content.length, 2);
  assert.equal(table?.content[0].content[0].type, 'tableHeader');
  assert.equal(table?.content[1].content[0].type, 'tableCell');

  const imgNode = content.find(n => n.type === 'image');
  assert.equal(imgNode?.attrs.fileId, parsed.images[0].relId);
});

test('parseDocxArchive blocks unsafe javascript: hyperlinks inside raw OOXML archives', async () => {
  const bytes = await writeZipEntries({
    'word/document.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <w:body>
    <w:p>
      <w:hyperlink r:id="rIdBad"><w:r><w:t>Click</w:t></w:r></w:hyperlink>
    </w:p>
  </w:body>
</w:document>`,
    'word/_rels/document.xml.rels': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdBad" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="javascript:alert(1)" TargetMode="External"/>
</Relationships>`,
  });
  const parsed = await parseDocxArchive(bytes, 'UnsafeLinkTest');
  const para = (parsed.tiptapDoc as { content: any[] }).content[0];
  assert.equal(para.content[0].marks, undefined);
  assert.ok(parsed.warnings.some(w => w.includes('Blocked unsafe hyperlink')));
});

test('binary .pptx round-trip preserves slide order, text, shapes, images, speaker notes, and Dexie/memory CRUD', async () => {
  resetMemorySlideDecks();

  const deck = createBlankDeck({ workspaceId: 'ws-office', title: 'Architecture Review' });
  const slide2 = createBlankSlide('title-content', 1);
  const slide3 = createBlankSlide('two-column', 2);

  slide2.elements.push(
    {
      id: 'shp-rect',
      kind: 'shape',
      shapeType: 'rect',
      x: 80,
      y: 200,
      width: 180,
      height: 100,
      fillColor: '#DBEAFE',
      strokeColor: '#2563EB',
      strokeWidth: 2,
    },
    {
      id: 'shp-ellipse',
      kind: 'shape',
      shapeType: 'ellipse',
      x: 300,
      y: 200,
      width: 120,
      height: 120,
      fillColor: '#DCFCE7',
      strokeColor: '#059669',
      strokeWidth: 2,
    },
    {
      id: 'shp-arrow',
      kind: 'shape',
      shapeType: 'arrow',
      x: 460,
      y: 240,
      width: 140,
      height: 24,
      fillColor: null,
      strokeColor: '#111827',
      strokeWidth: 3,
    },
    {
      id: 'img-1',
      kind: 'image',
      x: 640,
      y: 180,
      width: 220,
      height: 160,
      mimeType: 'image/png',
      dataUrl: `data:image/png;base64,${Buffer.from(SAMPLE_PNG_BYTES).toString('base64')}`,
      alt: 'Logo',
    },
  );
  slide2.speakerNotes = 'Remember to mention latency budget.\nSecond line of notes.';
  slide2.inkStrokes.push({
    id: 'ink-1',
    tool: 'pen',
    color: '#DC2626',
    thickness: 3,
    opacity: 1,
    points: [
      { x: 100, y: 100 },
      { x: 200, y: 150 },
    ],
  });

  // Duplicate slide3 then delete the duplicate, and reorder slide2 & slide3
  const duplicate = { ...structuredClone(slide3), id: 'slide-dup' };
  deck.slides = [deck.slides[0], slide3, slide2, duplicate].filter(s => s.id !== 'slide-dup');
  // Put slide2 before slide3
  const reordered = [deck.slides[0], slide2, slide3].map((s, idx) => ({ ...s, order: idx }));
  deck.slides = reordered;

  await saveSlideDeck(deck);
  const renamed = await renameSlideDeck(deck.id, 'Architecture Review v2');
  assert.equal(renamed.title, 'Architecture Review v2');
  const pinned = await togglePinSlideDeck(deck.id);
  assert.equal(pinned.isPinned, true);
  assert.equal((await listSlideDecks('ws-office')).length, 1);

  const pptxBytes = await exportPptxDeck(pinned, { includeInkOverlay: true });
  const storedImages: Uint8Array[] = [];
  const { deck: imported, warnings } = await importPptxFile(pptxBytes, {
    workspaceId: 'ws-office',
    storeImage: async (imgBytes) => {
      storedImages.push(imgBytes);
      return `stored-img-${storedImages.length}`;
    },
  });

  assert.equal(warnings.length, 0);
  assert.equal(imported.title, 'Architecture Review v2');
  assert.equal(imported.slides.length, 3);
  assert.equal(imported.slides[0].order, 0);
  assert.equal(imported.slides[1].order, 1);
  assert.equal(imported.slides[2].order, 2);

  const importedSlide2 = imported.slides[1];
  assert.equal(importedSlide2.speakerNotes, 'Remember to mention latency budget.\nSecond line of notes.');
  assert.equal(storedImages.length, 1);
  assert.deepEqual(storedImages[0], SAMPLE_PNG_BYTES);

  const shapes = importedSlide2.elements.filter(el => el.kind === 'shape');
  assert.ok(shapes.some(s => s.shapeType === 'rect'));
  assert.ok(shapes.some(s => s.shapeType === 'ellipse'));
  assert.ok(shapes.some(s => s.shapeType === 'arrow'));

  const imgEl = importedSlide2.elements.find(el => el.kind === 'image');
  assert.equal(imgEl?.fileId, 'stored-img-1');

  // Soft delete / restore / permanent delete + backup validate & remap
  await softDeleteSlideDeck(deck.id);
  assert.equal((await listSlideDecks('ws-office')).length, 0);
  await restoreSlideDeck(deck.id);
  assert.equal((await listSlideDecks('ws-office')).length, 1);

  const validated = validateSlideDecksBackup([await getSlideDeck(deck.id)]);
  const remapped = remapSlideDecksBackup(validated, new Map([['ws-office', 'ws-restored']]), p => `${p}-new`, 12345);
  assert.equal(remapped[0].workspaceId, 'ws-restored');
  assert.equal(remapped[0].id, 'deck-new');

  await permanentlyDeleteSlideDeck(deck.id);
  assert.equal(await getSlideDeck(deck.id), undefined);
});

test('parseDocxArchive recovers real-world w:sdt, mc:AlternateContent, w:ins, w:txbxContent, case-insensitive parts, and w:sectPr pageSetup (never blank)', async () => {
  const bytes = await writeZipEntries({
    '_rels/.rels': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="Word/Document.xml"/>
</Relationships>`,
    'Word/Document.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
            xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
            xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"
            xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">
  <w:background w:color="FEFCE8"/>
  <w:body>
    <w:sdt>
      <w:sdtContent>
        <w:p>
          <w:pPr><w:pStyle w:val="Title"/><w:jc w:val="center"/></w:pPr>
          <w:r><w:rPr><w:b/><w:sz w:val="36"/><w:rFonts w:ascii="Georgia"/></w:rPr><w:t>Maulana Abul Kalam Azad University</w:t></w:r>
        </w:p>
      </w:sdtContent>
    </w:sdt>
    <w:p>
      <w:ins w:id="1"><w:r><w:t>Tracked syllabus update </w:t></w:r></w:ins>
      <w:smartTag><w:r><w:t>2026</w:t></w:r></w:smartTag>
      <w:del w:id="2"><w:r><w:delText>OLD DELETED</w:delText></w:r></w:del>
    </w:p>
    <mc:AlternateContent>
      <mc:Choice Requires="wps">
        <w:p>
          <w:r>
            <w:drawing>
              <wps:txbx>
                <w:txbxContent>
                  <w:p><w:r><w:t>Inside TextBox Callout</w:t></w:r></w:p>
                </w:txbxContent>
              </wps:txbx>
            </w:drawing>
          </w:r>
        </w:p>
      </mc:Choice>
      <mc:Fallback>
        <w:p><w:r><w:t>Fallback Should Not Duplicate</w:t></w:r></w:p>
      </mc:Fallback>
    </mc:AlternateContent>
    <w:sectPr>
      <w:pgSz w:w="12240" w:h="15840"/>
      <w:pgMar w:top="1080" w:right="1080" w:bottom="1080" w:left="1080"/>
    </w:sectPr>
  </w:body>
</w:document>`,
  });

  const parsed = await parseDocxArchive(bytes, 'MAKAUT Syllabus');
  const fullText = JSON.stringify(parsed.tiptapDoc);

  assert.ok(fullText.includes('Maulana Abul Kalam Azad University'), 'must extract text inside w:sdt/w:sdtContent');
  assert.ok(fullText.includes('Tracked syllabus update'), 'must extract text inside w:ins');
  assert.ok(fullText.includes('2026'), 'must extract text inside w:smartTag');
  assert.ok(fullText.includes('Inside TextBox Callout'), 'must extract text inside mc:AlternateContent + w:txbxContent');
  assert.equal(fullText.includes('OLD DELETED'), false, 'must exclude deleted tracked changes');
  assert.equal(fullText.includes('Fallback Should Not Duplicate'), false, 'must not duplicate Choice + Fallback');

  // Verify US Letter page setup & custom paper background extracted from w:sectPr + w:background
  assert.equal(parsed.pageSetup.pageWidthPx, 816);
  assert.equal(parsed.pageSetup.pageHeightPx, 1056);
  assert.equal(parsed.pageSetup.margins.leftPx, 72);
  assert.equal(parsed.pageSetup.backgroundColor, '#fefce8');

  // Verify fontSize + fontFamily preserved in TipTap textStyle mark
  const h1 = (parsed.tiptapDoc as { content: any[] }).content[0];
  assert.equal(h1.type, 'heading');
  assert.equal(h1.attrs.level, 1);
  const styleMark = h1.content[0].marks.find((m: any) => m.type === 'textStyle');
  assert.equal(styleMark.attrs.fontSize, '18pt');
  assert.equal(styleMark.attrs.fontFamily, 'Georgia');
});

test('Standalone Word Docs persist in panvas-docs DB, round-trip pageSetup, backup/remap, and route to /app/docs/:docId', async () => {
  resetMemoryWordDocs();

  const blank = createBlankWordDoc({ workspaceId: 'ws-docs', title: 'Research Paper' });
  assert.equal(blank.pageSetup.backgroundColor, '#ffffff');
  assert.equal(blank.pageSetup.pageWidthPx, 794);
  await saveWordDoc(blank);

  const renamed = await renameWordDoc(blank.id, 'Research Paper v2');
  assert.equal(renamed.title, 'Research Paper v2');
  const pinned = await togglePinWordDoc(blank.id);
  assert.equal(pinned.isPinned, true);
  assert.equal((await listWordDocs('ws-docs')).length, 1);

  // Round-trip through binary .docx with custom landscape Letter pageSetup
  const exportedBytes = await buildDocxArchive({
    title: pinned.title,
    tiptapDoc: pinned.tiptapDoc,
    pageSetup: {
      pageWidthPx: 1056,
      pageHeightPx: 816,
      orientation: 'landscape',
      margins: { topPx: 48, rightPx: 48, bottomPx: 48, leftPx: 48 },
      backgroundColor: '#fdfbf7',
    },
  });
  const imported = await importDocxToWordDoc({
    fileName: 'Research Paper v2.docx',
    bytes: exportedBytes,
    workspaceId: 'ws-docs',
  });
  assert.equal(imported.doc.pageSetup.orientation, 'landscape');
  assert.equal(imported.doc.pageSetup.pageWidthPx, 1056);
  assert.equal(imported.doc.pageSetup.margins.leftPx, 48);
  assert.equal(imported.doc.pageSetup.backgroundColor, '#fdfbf7');

  // Soft delete / restore / backup validate & remap / permanent delete
  await softDeleteWordDoc(blank.id);
  assert.equal((await listWordDocs('ws-docs')).length, 0);
  await restoreWordDoc(blank.id);
  assert.equal((await listWordDocs('ws-docs')).length, 1);

  const validated = validateWordDocsBackup([await getWordDoc(blank.id)]);
  const remapped = remapWordDocsBackup(validated, new Map([['ws-docs', 'ws-restored']]), p => `${p}-new`, 99999);
  assert.equal(remapped[0].workspaceId, 'ws-restored');
  assert.equal(remapped[0].id, 'doc-new');

  await permanentlyDeleteWordDoc(blank.id);
  assert.equal(await getWordDoc(blank.id), undefined);

  // Verify App.tsx mounts lazy /app/docs/:docId and OfficeActionHost routes .docx to /app/docs/:docId (not notebook)
  const [appSrc, hostSrc] = await Promise.all([
    readFile(new URL('../src/app/App.tsx', import.meta.url), 'utf8'),
    readFile(new URL('../src/components/office/OfficeActionHost.tsx', import.meta.url), 'utf8'),
  ]);
  assert.match(appSrc, /path="\/app\/docs\/:docId"/);
  assert.match(appSrc, /React\.lazy\(\(\) => import\('@\/components\/office\/DocxDocumentWorkspace'\)/);
  assert.match(hostSrc, /navigate\(`\/app\/docs\/\$\{doc\.id\}`\)/);
  assert.doesNotMatch(hostSrc, /importDocxToWorkspace|createNewWordDocPage/);
});

test('Word Docs and Slide Decks attach to (notebookId, sectionId), move cleanly, cascade-delete, remap on backup, and resolve TopBar breadcrumbs', async () => {
  resetMemoryWordDocs();
  resetMemorySlideDecks();

  const doc = createBlankWordDoc({
    workspaceId: 'ws-1',
    notebookId: 'nb-child',
    sectionId: 'sec-child',
    title: 'Lecture Summary',
  });
  const deck = createBlankDeck({
    workspaceId: 'ws-1',
    notebookId: 'nb-child',
    sectionId: 'sec-child',
    title: 'Week 4 Slides',
  });
  await saveWordDoc(doc);
  await saveSlideDeck(deck);

  assert.equal((await listWordDocsByWorkspace('ws-1'))[0].sectionId, 'sec-child');
  assert.equal((await listSlideDecksByWorkspace('ws-1'))[0].sectionId, 'sec-child');

  // Move to another section and back to standalone
  const movedDoc = await moveWordDocLocation(doc.id, { notebookId: 'nb-root', sectionId: 'sec-root' });
  assert.equal(movedDoc.notebookId, 'nb-root');
  assert.equal(movedDoc.sectionId, 'sec-root');
  const standaloneDeck = await moveSlideDeckLocation(deck.id, { notebookId: null, sectionId: null });
  assert.equal(standaloneDeck.notebookId, null);
  assert.equal(standaloneDeck.sectionId, null);

  // Move deck back into section for backup remap test
  await moveSlideDeckLocation(deck.id, { notebookId: 'nb-child', sectionId: 'sec-child' });
  await moveWordDocLocation(doc.id, { notebookId: 'nb-child', sectionId: 'sec-child' });

  const nbMap = new Map([['nb-child', 'nb-child-restored']]);
  const secMap = new Map([['sec-child', 'sec-child-restored']]);
  const remappedDocs = remapWordDocsBackup(
    [await getWordDoc(doc.id)],
    new Map([['ws-1', 'ws-restored']]),
    p => `${p}-r`,
    12345,
    { notebooks: nbMap, sections: secMap },
  );
  assert.equal(remappedDocs[0].notebookId, 'nb-child-restored');
  assert.equal(remappedDocs[0].sectionId, 'sec-child-restored');

  const remappedDecks = remapSlideDecksBackup(
    [await getSlideDeck(deck.id)],
    new Map([['ws-1', 'ws-restored']]),
    p => `${p}-r`,
    12345,
    { notebooks: new Map(), sections: new Map() },
  );
  // Missing parent in backup clears to standalone null
  assert.equal(remappedDecks[0].notebookId, null);
  assert.equal(remappedDecks[0].sectionId, null);

  // Breadcrumb resolution: section-attached nested chain vs standalone
  const notebooks = [
    { id: 'nb-root', workspaceId: 'ws-1', folderId: null, parentNotebookId: null, name: 'Computer Science', createdAt: 1, updatedAt: 1, order: 0, isExpanded: true, userId: null },
    { id: 'nb-child', workspaceId: 'ws-1', folderId: null, parentNotebookId: 'nb-root', name: 'Algorithms', createdAt: 2, updatedAt: 2, order: 0, isExpanded: true, userId: null },
  ];
  const sections = [
    { id: 'sec-root', notebookId: 'nb-child', parentSectionId: null, name: 'Graphs', createdAt: 1, updatedAt: 1, order: 0, isExpanded: true, userId: null },
    { id: 'sec-child', notebookId: 'nb-child', parentSectionId: 'sec-root', name: 'Shortest Paths', createdAt: 2, updatedAt: 2, order: 0, isExpanded: true, userId: null },
  ];

  const nestedCrumbs = resolveOfficeBreadcrumbs({
    id: doc.id,
    title: doc.title,
    type: 'document',
    notebookId: 'nb-child',
    sectionId: 'sec-child',
    notebooks,
    sections,
  });
  assert.deepEqual(
    nestedCrumbs.map(c => `${c.type}:${c.name}`),
    ['notebook:Computer Science', 'notebook:Algorithms', 'section:Graphs', 'section:Shortest Paths', 'document:Lecture Summary'],
  );

  const standaloneCrumbs = resolveOfficeBreadcrumbs({
    id: deck.id,
    title: deck.title,
    type: 'presentation',
    notebookId: null,
    sectionId: null,
    notebooks,
    sections,
  });
  assert.deepEqual(standaloneCrumbs.map(c => `${c.type}:${c.name}`), ['presentation:Week 4 Slides']);

  // Hierarchy cascade soft-delete
  assert.equal(await softDeleteWordDocsByHierarchy({ workspaceId: 'ws-1', sectionIds: new Set(['sec-child']) }), 1);
  assert.equal(await softDeleteSlideDecksByHierarchy({ workspaceId: 'ws-1', notebookIds: new Set(['nb-child']) }), 1);
  assert.equal((await listWordDocsByWorkspace('ws-1')).length, 0);
  assert.equal((await listSlideDecksByWorkspace('ws-1')).length, 0);

  // Verify Import PDF (.pdf) is wired in Library, Sidebar, and ContextMenu
  const [libSrc, sidebarSrc, menuSrc] = await Promise.all([
    readFile(new URL('../src/components/library/LibraryWorkspace.tsx', import.meta.url), 'utf8'),
    readFile(new URL('../src/components/layout/Sidebar.tsx', import.meta.url), 'utf8'),
    readFile(new URL('../src/components/ui/ContextMenu.tsx', import.meta.url), 'utf8'),
  ]);
  assert.match(libSrc, /Import PDF \(\.pdf\)/);
  assert.match(sidebarSrc, /Import PDF \(\.pdf\)/);
  assert.match(menuSrc, /Import PDF \(\.pdf\)/);
});
