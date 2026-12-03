import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  consumePendingOpenedFiles,
  extractSupportedFilePathsFromArgv,
  MAX_OPEN_FILE_BYTES,
  normalizeCandidateOpenFilePath,
  readApprovedOpenedFile,
  registerOpenedFilePaths,
  resetFileOpenStateForTests,
} from '../electron/ipc/file-open.ts';
import {
  clearPdfReadingPositions,
  getPdfReadingPosition,
  getStoredPdfReadingPositionCounts,
  MAX_PDF_READING_POSITIONS,
  savePdfReadingPosition,
  type StorageLike,
} from '../src/lib/pdfReadingPosition.ts';

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => { map.set(k, v); },
    removeItem: (k) => { map.delete(k); },
  };
}

test('extractSupportedFilePathsFromArgv allows supported docs and rejects flags, binaries & URLs', () => {
  const extracted = extractSupportedFilePathsFromArgv([
    'C:\\Program Files\\Panvas\\Panvas.exe',
    '--enable-logging',
    '-v',
    'panvas://auth/callback?code=123',
    'https://evil.example/payload.pdf',
    'file:///C:/temp/fake.pdf',
    '"C:\\Docs\\Lecture Notes.PDF"',
    'C:\\Docs\\paper.docx',
    'C:\\Docs\\slides.pptx',
    'C:\\Docs\\section.one',
    'C:\\Docs\\bundle.onepkg',
    'C:\\Docs\\Open Notebook.onetoc2',
    'C:\\Docs\\malware.exe',
    'C:\\Docs\\notes.txt',
    'C:\\Docs\\Lecture Notes.PDF', // duplicate (case-insensitive on Win / exact)
  ]);

  assert.equal(extracted.length, 6);
  assert.ok(extracted.some((p) => p.toLowerCase().endsWith('lecture notes.pdf')));
  assert.ok(extracted.some((p) => p.toLowerCase().endsWith('paper.docx')));
  assert.ok(extracted.some((p) => p.toLowerCase().endsWith('slides.pptx')));
  assert.ok(extracted.some((p) => p.toLowerCase().endsWith('section.one')));
  assert.ok(extracted.some((p) => p.toLowerCase().endsWith('bundle.onepkg')));
  assert.ok(extracted.some((p) => p.toLowerCase().endsWith('open notebook.onetoc2')));
  assert.equal(normalizeCandidateOpenFilePath('C:\\bad\u0000path.pdf'), null);
});

test('OS file open approves valid regular files, blocks unapproved reads, and enforces one-shot consume', async () => {
  resetFileOpenStateForTests();
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'panvas-fileopen-'));
  try {
    const validPdf = path.join(tmpDir, 'sample.pdf');
    const unapprovedPdf = path.join(tmpDir, 'unapproved.pdf');
    const unsupportedTxt = path.join(tmpDir, 'secret.txt');
    const payload = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]);

    await fs.writeFile(validPdf, payload);
    await fs.writeFile(unapprovedPdf, payload);
    await fs.writeFile(unsupportedTxt, 'hello');

    // Never allow reading unapproved file
    await assert.rejects(() => readApprovedOpenedFile(unapprovedPdf), /not approved/i);
    // Reject unsupported extension and directories
    assert.deepEqual(registerOpenedFilePaths([unsupportedTxt, tmpDir]), []);

    const accepted = registerOpenedFilePaths([validPdf]);
    assert.equal(accepted.length, 1);

    const pending = consumePendingOpenedFiles();
    assert.equal(pending.length, 1);
    assert.deepEqual(consumePendingOpenedFiles(), []);

    const readPayload = await readApprovedOpenedFile(pending[0]);
    assert.equal(readPayload.name, 'sample.pdf');
    assert.equal(readPayload.extension, '.pdf');
    assert.equal(readPayload.mimeType, 'application/pdf');
    assert.deepEqual(Array.from(readPayload.bytes), Array.from(payload));

    // One-shot consumption: re-reading without a new OS open event must be denied
    await assert.rejects(() => readApprovedOpenedFile(pending[0]), /not approved/i);
    assert.equal(MAX_OPEN_FILE_BYTES, 250 * 1024 * 1024);
  } finally {
    resetFileOpenStateForTests();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('Windows NSIS installer.nsh & package.json wire non-destructive Open with Panvas registration', async () => {
  const [nsh, pkgRaw] = await Promise.all([
    fs.readFile(new URL('../build/installer.nsh', import.meta.url), 'utf8'),
    fs.readFile(new URL('../package.json', import.meta.url), 'utf8'),
  ]);
  const pkg = JSON.parse(pkgRaw) as { build?: { nsis?: { include?: string } } };
  assert.equal(pkg.build?.nsis?.include, 'build/installer.nsh');

  for (const needle of [
    'customInstall',
    'customUnInstall',
    'SHCTX',
    'Applications\\Panvas.exe',
    'Panvas.Document',
    'SHChangeNotify',
    '.pdf',
    '.docx',
    '.pptx',
    '.one',
    '.onepkg',
    '.onetoc2',
  ]) {
    assert.ok(nsh.includes(needle), `Missing ${needle} in build/installer.nsh`);
  }
});

test('PDF reading position saves Page 45, restores by pageId/pdfDataId, clamps maxPages, and enforces 200-entry LRU', () => {
  const storage = createMemoryStorage();
  clearPdfReadingPositions(storage);

  const saved = savePdfReadingPosition(
    { pageId: 'note-45', pdfDataId: 'bin-45', page: 45, scrollTop: 32840, zoom: 1.35 },
    storage,
  );
  assert.equal(saved?.page, 45);
  assert.equal(saved?.scrollTop, 32840);
  assert.equal(saved?.zoom, 1.35);

  const byPage = getPdfReadingPosition({ pageId: 'note-45' }, storage);
  assert.equal(byPage?.page, 45);
  assert.equal(byPage?.scrollTop, 32840);
  assert.equal(byPage?.zoom, 1.35);

  // Fallback by pdfDataId when note ID differs
  const byBinary = getPdfReadingPosition({ pageId: 'other-note', pdfDataId: 'bin-45' }, storage);
  assert.equal(byBinary?.page, 45);

  // Clamping if PDF was later trimmed to fewer pages
  const clamped = getPdfReadingPosition({ pageId: 'note-45', maxPages: 12 }, storage);
  assert.equal(clamped?.page, 12);

  // Test 200-entry LRU eviction
  clearPdfReadingPositions(storage);
  for (let i = 1; i <= MAX_PDF_READING_POSITIONS + 10; i += 1) {
    savePdfReadingPosition({ pageId: `doc-${i}`, pdfDataId: `pdf-${i}`, page: i, scrollTop: i * 10, zoom: 1 }, storage);
  }
  const counts = getStoredPdfReadingPositionCounts(storage);
  assert.equal(counts.pageCount, MAX_PDF_READING_POSITIONS);
  assert.equal(counts.pdfCount, MAX_PDF_READING_POSITIONS);
  assert.equal(getPdfReadingPosition({ pageId: 'doc-1' }, storage), null);
  assert.equal(getPdfReadingPosition({ pageId: 'doc-10' }, storage), null);
  assert.equal(getPdfReadingPosition({ pageId: 'doc-11' }, storage)?.page, 11);
  assert.equal(getPdfReadingPosition({ pageId: 'doc-210' }, storage)?.page, 210);
});
