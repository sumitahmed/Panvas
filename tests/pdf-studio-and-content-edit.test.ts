import assert from 'node:assert/strict';
import test from 'node:test';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { unzipSync, strFromU8 } from 'fflate';
import * as pdfjsLegacy from 'pdfjs-dist/legacy/build/pdf.mjs';

import {
  extractAcroFormFieldsForPage,
  extractImageBlocksFromOperatorList,
  extractTextBlocksFromContent,
} from '../src/components/pdf/studio/pdfContentExtractor.ts';
import { applyPdfContentEditsToBytes } from '../src/components/pdf/studio/pdfContentCommitter.ts';
import {
  exportPdfPagesToDocxBytes,
  exportPdfPagesToPptxBytes,
} from '../src/components/pdf/studio/miniOoxmlExport.ts';
import {
  addPageNumbersToPdf,
  compressPdfDocument,
  imagesToPdf,
  mergePdfDocuments,
  readPdfMetadata,
  splitOrExtractPdf,
  updateOrScrubPdfMetadata,
  watermarkPdfDocument,
} from '../src/components/pdf/studio/pdfToolkitEngine.ts';
import { parsePageRanges } from '../src/components/pdf/studio/pdfStudioShared.ts';

// Minimal valid 2x2 red PNG (decoded cleanly by pdf-lib & Office readers)
const TINY_PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEklEQVR42mP8z8DwHwyZGBgAAAYAAf//9k8AAAAASUVORK5CYII=',
  'base64',
);

async function createSamplePdf(pagesSpec: Array<{ lines: string[]; addForm?: boolean; withImage?: boolean }>): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle('Sample Title');
  doc.setAuthor('Panvas Author');
  doc.setSubject('Testing');
  doc.setKeywords(['pdf', 'studio']);

  const font = await doc.embedFont(StandardFonts.Helvetica);
  const embeddedImg = await doc.embedPng(TINY_PNG_BYTES);

  for (let i = 0; i < pagesSpec.length; i += 1) {
    const spec = pagesSpec[i];
    const page = doc.addPage([595, 842]);
    let y = 760;
    for (const line of spec.lines) {
      page.drawText(line, { x: 54, y, size: 14, font, color: rgb(0.1, 0.1, 0.1) });
      y -= 28;
    }
    if (spec.withImage) {
      page.drawImage(embeddedImg, { x: 60, y: 500, width: 120, height: 90 });
    }
    if (spec.addForm) {
      const form = doc.getForm();
      const tf = form.createTextField(`applicantName_${i + 1}`);
      tf.setText('Initial Applicant');
      tf.addToPage(page, { x: 54, y: 400, width: 220, height: 28 });

      const cb = form.createCheckBox(`acceptedTerms_${i + 1}`);
      cb.uncheck();
      cb.addToPage(page, { x: 54, y: 350, width: 20, height: 20 });
    }
  }
  return new Uint8Array(await doc.save());
}

async function extractPdfTextLinesViaPdfjs(bytes: Uint8Array): Promise<string[]> {
  const loadingTask = pdfjsLegacy.getDocument({ data: bytes.slice(0), useWorkerFetch: false, isEvalSupported: false });
  const doc = await loadingTask.promise;
  try {
    const lines: string[] = [];
    for (let p = 1; p <= doc.numPages; p += 1) {
      const page = await doc.getPage(p);
      const vp = page.getViewport({ scale: 1 });
      const tc = await page.getTextContent();
      const blocks = extractTextBlocksFromContent(
        tc as { items: readonly unknown[]; styles?: Record<string, { fontFamily?: string }> },
        p,
        vp.height,
        vp.width,
      );
      for (const b of blocks) lines.push(b.text);
    }
    return lines;
  } finally {
    await loadingTask.destroy();
  }
}

test('Stage 3: Extracts text/images/forms, commits inline edits, additions, redactions, form flattening & verifies reload', async () => {
  const sample = await createSamplePdf([
    { lines: ['Original confidential heading', 'Replace this draft sentence'], addForm: true, withImage: true },
  ]);

  // 1. Verify AcroForm extraction
  const forms = await extractAcroFormFieldsForPage(sample, 1);
  assert.equal(forms.length, 2);
  assert.equal(forms[0].name, 'applicantName_1');
  assert.equal(forms[0].textValue, 'Initial Applicant');
  assert.equal(forms[1].name, 'acceptedTerms_1');
  assert.equal(forms[1].checked, false);

  // 2. Extract real text blocks via pdfjs-dist legacy
  const loadingTask = pdfjsLegacy.getDocument({ data: sample.slice(0), useWorkerFetch: false, isEvalSupported: false });
  const pdfDoc = await loadingTask.promise;
  const page = await pdfDoc.getPage(1);
  const vp = page.getViewport({ scale: 1 });
  const textContent = await page.getTextContent();
  const blocks = extractTextBlocksFromContent(
    textContent as { items: readonly unknown[]; styles?: Record<string, { fontFamily?: string }> },
    1,
    vp.height,
    vp.width,
  );
  const opList = await page.getOperatorList();
  const imgBlocks = extractImageBlocksFromOperatorList(
    opList as { fnArray: number[]; argsArray: unknown[] },
    pdfjsLegacy.OPS as unknown as Record<string, number>,
    1,
    vp.width,
    vp.height,
  );
  await loadingTask.destroy();

  assert.ok(blocks.length >= 2);
  assert.equal(imgBlocks.length, 1);

  const editTarget = blocks.find((b) => b.text.includes('Replace this draft sentence'));
  assert.ok(editTarget);

  // 3. Commit: replace text, add new text, insert PNG signature, apply redaction box, update & flatten AcroForms
  const committed = await applyPdfContentEditsToBytes(
    sample,
    {
      textReplacements: [
        {
          id: editTarget.id,
          pageNumber: 1,
          originalBbox: editTarget.bbox,
          newText: 'Approved final copy',
          fontSizePt: editTarget.fontSizePt,
          fontFamily: 'helvetica',
          isBold: true,
          isItalic: false,
          colorHex: '#111827',
          backgroundHex: '#ffffff',
        },
      ],
      textAdditions: [
        {
          id: 'add-1',
          pageNumber: 1,
          x: 72,
          y: 220,
          text: 'Signed offline by Panvas',
          fontSizePt: 13,
          fontFamily: 'times',
          isBold: false,
          isItalic: false,
          colorHex: '#18181b',
        },
      ],
      imageEdits: [
        {
          id: 'sig-1',
          pageNumber: 1,
          action: 'insert',
          targetBbox: { x: 340, y: 660, width: 140, height: 50 },
          imageBytes: new Uint8Array(TINY_PNG_BYTES),
          mimeType: 'image/png',
        },
      ],
      whiteoutRedacts: [
        {
          id: 'wo-1',
          pageNumber: 1,
          bbox: { x: 50, y: 70, width: 120, height: 22 },
          mode: 'whiteout',
          fillHex: '#ffffff',
        },
      ],
      formUpdates: [
        { pageNumber: 1, name: 'applicantName_1', kind: 'text', textValue: 'Ada Lovelace' },
        { pageNumber: 1, name: 'acceptedTerms_1', kind: 'checkbox', checked: true },
      ],
      flattenForms: true,
    },
  );

  assert.equal(committed.pageCount, 1);
  assert.deepEqual(committed.modifiedPages, [1]);

  // Verify forms were flattened and updated text exists cleanly in reloaded PDF
  const postForms = await extractAcroFormFieldsForPage(committed.bytes, 1);
  assert.equal(postForms.length, 0);

  const extractedLines = await extractPdfTextLinesViaPdfjs(committed.bytes);
  const joined = extractedLines.join('\n');
  assert.ok(joined.includes('Approved final copy'), 'Expected replacement text in committed PDF');
  assert.ok(joined.includes('Signed offline by Panvas'), 'Expected added text in committed PDF');
});

test('Stage 4: Merge, Split/Extract, Lossless Compress, Images->PDF, Watermark, Page Numbers & Metadata Scrub', async () => {
  const pdfA = await createSamplePdf([{ lines: ['Alpha Page 1'] }, { lines: ['Alpha Page 2'] }]);
  const pdfB = await createSamplePdf([{ lines: ['Beta Page 1'] }]);

  // Page range parser checks
  assert.deepEqual(parsePageRanges('1, 3-5', 6), [1, 3, 4, 5]);
  assert.throws(() => parsePageRanges('12-15', 4), /No valid pages/);

  // 1. Merge
  const merged = await mergePdfDocuments([
    { name: 'a.pdf', bytes: pdfA },
    { name: 'b.pdf', bytes: pdfB },
  ], { title: 'Combined Study Pack' });
  assert.equal(merged.pageCount, 3);
  const mergedLines = await extractPdfTextLinesViaPdfjs(merged.bytes);
  assert.ok(mergedLines.join('\n').includes('Beta Page 1'));

  // 2. Split & Extract + ZIP
  const extracted = await splitOrExtractPdf(merged.bytes, { mode: 'extract-ranges', rangeSpec: '2-3', baseName: 'pack' });
  assert.equal(extracted.chunks.length, 1);
  assert.equal(extracted.chunks[0].pageCount, 2);

  const splitAll = await splitOrExtractPdf(merged.bytes, { mode: 'split-all-single', baseName: 'pack' });
  assert.equal(splitAll.chunks.length, 3);
  assert.ok(splitAll.zipBytes);
  const splitZipEntries = unzipSync(splitAll.zipBytes!);
  assert.equal(Object.keys(splitZipEntries).length, 3);

  // 3. Compress (Lossless)
  const compressed = await compressPdfDocument(merged.bytes, 'lossless');
  assert.equal(compressed.pageCount, 3);
  assert.ok(compressed.compressedBytes > 0);

  // 4. Images -> PDF
  const imgPdfBytes = await imagesToPdf([
    { name: 'slide1.png', bytes: new Uint8Array(TINY_PNG_BYTES), mimeType: 'image/png' },
    { name: 'slide2.png', bytes: new Uint8Array(TINY_PNG_BYTES), mimeType: 'image/png' },
  ]);
  const reloadedImgPdf = await PDFDocument.load(imgPdfBytes);
  assert.equal(reloadedImgPdf.getPageCount(), 2);

  // 5. Watermark & Page Numbers
  const watermarked = await watermarkPdfDocument(merged.bytes, {
    kind: 'text',
    text: 'PANVAS DRAFT',
    opacity: 0.25,
    position: 'center',
  });
  const numbered = await addPageNumbersToPdf(watermarked, {
    placement: 'bottom-center',
    format: 'page-n-of-total',
    skipFirstPage: true,
  });
  const numLines = await extractPdfTextLinesViaPdfjs(numbered);
  assert.ok(numLines.some((l) => l.includes('PANVAS DRAFT')));
  assert.ok(!numLines.some((l) => l.includes('Page 1 of 3')));
  assert.ok(numLines.some((l) => l.includes('Page 2 of 3')));

  // 6. Metadata Read, Update & Privacy Scrub
  const initialMeta = await readPdfMetadata(pdfA);
  assert.equal(initialMeta.title, 'Sample Title');
  assert.equal(initialMeta.author, 'Panvas Author');

  const updatedMeta = await updateOrScrubPdfMetadata(pdfA, {
    mode: 'update',
    metadata: { title: 'New Lecture Deck', author: 'Dr. Grace Hopper' },
  });
  const afterUpdate = await readPdfMetadata(updatedMeta);
  assert.equal(afterUpdate.title, 'New Lecture Deck');
  assert.equal(afterUpdate.author, 'Dr. Grace Hopper');

  const scrubbed = await updateOrScrubPdfMetadata(updatedMeta, { mode: 'scrub' });
  const afterScrub = await readPdfMetadata(scrubbed);
  assert.equal(afterScrub.title, '');
  assert.equal(afterScrub.author, '');
  assert.equal(afterScrub.subject, '');
});

test('Stage 4 Free Offline OOXML Exporter creates valid .docx and .pptx archives', () => {
  const samplePages = [
    {
      pageNumber: 1,
      title: 'Attention Is All You Need',
      lines: [
        { text: 'Scaled Dot-Product Attention', isHeading: true },
        { text: 'Multi-head attention allows joint subspace attending.' },
      ],
    },
    {
      pageNumber: 2,
      title: 'Decoder Architecture',
      lines: [
        { text: 'Masked self-attention prevents leftward information flow.' },
      ],
    },
  ];

  const docxBytes = exportPdfPagesToDocxBytes(samplePages, { title: 'Attention Paper' });
  const docxFiles = unzipSync(docxBytes);
  assert.ok(docxFiles['[Content_Types].xml']);
  assert.ok(docxFiles['word/document.xml']);
  const docXml = strFromU8(docxFiles['word/document.xml']);
  assert.ok(docXml.includes('Attention Is All You Need'));
  assert.ok(docXml.includes('Multi-head attention allows joint subspace attending.'));

  const pptxBytes = exportPdfPagesToPptxBytes(samplePages, { title: 'Attention Deck' });
  const pptxFiles = unzipSync(pptxBytes);
  assert.ok(pptxFiles['[Content_Types].xml']);
  assert.ok(pptxFiles['ppt/presentation.xml']);
  assert.ok(pptxFiles['ppt/slides/slide1.xml']);
  assert.ok(pptxFiles['ppt/slides/slide2.xml']);
  const slide1Xml = strFromU8(pptxFiles['ppt/slides/slide1.xml']);
  assert.ok(slide1Xml.includes('Scaled Dot-Product Attention'));
  const slide2Xml = strFromU8(pptxFiles['ppt/slides/slide2.xml']);
  assert.ok(slide2Xml.includes('Masked self-attention prevents leftward information flow.'));
});
