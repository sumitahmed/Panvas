import {
  PDFCheckBox,
  PDFDocument,
  PDFDropdown,
  PDFRadioGroup,
  PDFTextField,
  StandardFonts,
  rgb,
  type PDFFont,
} from 'pdf-lib';
import type { PdfNormalizedBox } from './pdfContentExtractor.ts';

export type PdfStandardFontFamily = 'helvetica' | 'times' | 'courier';

export interface PdfTextReplacementEdit {
  id: string;
  pageNumber: number;
  originalBbox: PdfNormalizedBox;
  newText: string;
  fontSizePt: number;
  fontFamily: PdfStandardFontFamily;
  isBold: boolean;
  isItalic: boolean;
  colorHex: string;
  backgroundHex: string;
  deleted?: boolean;
}

export interface PdfTextAdditionEdit {
  id: string;
  pageNumber: number;
  x: number;
  y: number;
  text: string;
  fontSizePt: number;
  fontFamily: PdfStandardFontFamily;
  isBold: boolean;
  isItalic: boolean;
  colorHex: string;
}

export interface PdfImageContentEdit {
  id: string;
  pageNumber: number;
  action: 'replace' | 'move' | 'delete' | 'insert';
  originalBbox?: PdfNormalizedBox;
  targetBbox: PdfNormalizedBox;
  backgroundHex?: string;
  imageBytes?: Uint8Array;
  mimeType?: 'image/png' | 'image/jpeg' | 'image/webp' | string;
}

export interface PdfWhiteoutRedactEdit {
  id: string;
  pageNumber: number;
  bbox: PdfNormalizedBox;
  mode: 'whiteout' | 'redact';
  fillHex: string;
}

export interface PdfFormFieldEdit {
  pageNumber: number;
  name: string;
  kind: 'text' | 'checkbox' | 'dropdown' | 'radio' | 'button';
  textValue?: string;
  checked?: boolean;
}

export interface PdfContentEditRequest {
  textReplacements?: PdfTextReplacementEdit[];
  textAdditions?: PdfTextAdditionEdit[];
  imageEdits?: PdfImageContentEdit[];
  whiteoutRedacts?: PdfWhiteoutRedactEdit[];
  formUpdates?: PdfFormFieldEdit[];
  flattenForms?: boolean;
}

export interface PdfContentCommitResult {
  bytes: Uint8Array;
  pageCount: number;
  modifiedPages: number[];
  redactedPages: number[];
  warnings: string[];
}

export type RedactedPageRasterizer = (
  currentPdfBytes: Uint8Array,
  pageNumber: number,
  redactBoxes: PdfNormalizedBox[],
) => Promise<Uint8Array>;

export function parseHexRgb(hex: string | undefined, fallback = { r: 0.094, g: 0.094, b: 0.106 }) {
  if (!hex) return rgb(fallback.r, fallback.g, fallback.b);
  const clean = hex.trim().replace(/^#/, '');
  const full = clean.length === 3
    ? clean.split('').map((c) => c + c).join('')
    : clean.slice(0, 6);
  if (!/^[0-9a-fA-F]{6}$/.test(full)) {
    return rgb(fallback.r, fallback.g, fallback.b);
  }
  const r = parseInt(full.slice(0, 2), 16) / 255;
  const g = parseInt(full.slice(2, 4), 16) / 255;
  const b = parseInt(full.slice(4, 6), 16) / 255;
  return rgb(r, g, b);
}

/**
 * Normalize Unicode punctuation/whitespace to WinAnsi-safe text for StandardFonts
 * so PDF generation never throws on curly quotes, em-dashes, or NBSP.
 */
export function sanitizeWinAnsiText(input: string): string {
  return input
    .replace(/\u00a0/g, ' ')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\u2013/g, '-')
    .replace(/\u2014/g, '--')
    .replace(/\u2026/g, '...')
    .replace(/[^\x09\x0a\x0d\x20-\x7e\xa1-\xff]/g, '?');
}

function resolveStandardFontEnum(family: PdfStandardFontFamily, isBold: boolean, isItalic: boolean): StandardFonts {
  if (family === 'courier') {
    if (isBold && isItalic) return StandardFonts.CourierBoldOblique;
    if (isBold) return StandardFonts.CourierBold;
    if (isItalic) return StandardFonts.CourierOblique;
    return StandardFonts.Courier;
  }
  if (family === 'times') {
    if (isBold && isItalic) return StandardFonts.TimesRomanBoldItalic;
    if (isBold) return StandardFonts.TimesRomanBold;
    if (isItalic) return StandardFonts.TimesRomanItalic;
    return StandardFonts.TimesRoman;
  }
  if (isBold && isItalic) return StandardFonts.HelveticaBoldOblique;
  if (isBold) return StandardFonts.HelveticaBold;
  if (isItalic) return StandardFonts.HelveticaOblique;
  return StandardFonts.Helvetica;
}

/** Convert image bytes (PNG, JPEG, or WebP/GIF via browser canvas) into PNG or JPEG bytes accepted by `pdf-lib`. */
export async function normalizeImageForPdfEmbed(
  bytes: Uint8Array,
  mimeType?: string,
): Promise<{ kind: 'png' | 'jpg'; bytes: Uint8Array }> {
  const isPngHeader = bytes.length >= 8
    && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  if (isPngHeader || mimeType === 'image/png') {
    return { kind: 'png', bytes };
  }
  const isJpegHeader = bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (isJpegHeader || mimeType === 'image/jpeg' || mimeType === 'image/jpg') {
    return { kind: 'jpg', bytes };
  }

  if (typeof document === 'undefined' || typeof createImageBitmap !== 'function') {
    throw new Error('Only PNG and JPEG images can be embedded in headless environments.');
  }

  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy], { type: mimeType || 'image/webp' });
  const bitmap = await createImageBitmap(blob);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, bitmap.width);
    canvas.height = Math.max(1, bitmap.height);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('2D canvas unavailable for image conversion.');
    ctx.drawImage(bitmap, 0, 0);
    const pngBlob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!pngBlob) throw new Error('Failed to encode image as PNG.');
    return { kind: 'png', bytes: new Uint8Array(await pngBlob.arrayBuffer()) };
  } finally {
    bitmap.close();
  }
}

/** Wrap text conservatively to stay cleanly inside `maxWidthPt`. */
function wrapLineToWidth(text: string, font: PDFFont, fontSizePt: number, maxWidthPt: number): string[] {
  const safeMax = Math.max(24, maxWidthPt);
  const paragraphs = text.split(/\r?\n/);
  const lines: string[] = [];

  for (const para of paragraphs) {
    if (!para) {
      lines.push('');
      continue;
    }
    const words = para.split(/\s+/);
    let current = '';
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (font.widthOfTextAtSize(candidate, fontSizePt) <= safeMax || !current) {
        current = candidate;
      } else {
        lines.push(current);
        current = word;
      }
    }
    if (current) lines.push(current);
  }
  return lines;
}

/** Default browser PDF.js 200-DPI JPEG rasterizer that physically burns opaque redaction bars into a flat raster page. */
export async function defaultBrowserRedactRasterizer(
  currentPdfBytes: Uint8Array,
  pageNumber: number,
  redactBoxes: PdfNormalizedBox[],
): Promise<Uint8Array> {
  if (typeof document === 'undefined') {
    throw new Error('Canvas raster redaction requires a browser context.');
  }
  const pdfjs = await import('pdfjs-dist');
  if (typeof window !== 'undefined' && !pdfjs.GlobalWorkerOptions.workerSrc) {
    try {
      const m = await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
      if (m?.default) pdfjs.GlobalWorkerOptions.workerSrc = m.default;
    } catch {
      // worker optional fallback
    }
  }

  const copy = currentPdfBytes.slice(0);
  const loadingTask = pdfjs.getDocument({ data: copy });
  const doc = await loadingTask.promise;
  try {
    const page = await doc.getPage(pageNumber);
    const dpiScale = 200 / 72; // 200 DPI
    const unscaled = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: dpiScale });

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(viewport.width));
    canvas.height = Math.max(1, Math.round(viewport.height));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Unable to obtain 2D context for irreversible redaction.');

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    const renderTask = page.render({ canvasContext: ctx, viewport });
    await renderTask.promise;

    // Physically overwrite every redacted region with solid opaque black in raster pixels.
    ctx.fillStyle = '#000000';
    for (const box of redactBoxes) {
      const rx = Math.max(0, Math.floor((box.x / unscaled.width) * canvas.width) - 1);
      const ry = Math.max(0, Math.floor((box.y / unscaled.height) * canvas.height) - 1);
      const rw = Math.max(2, Math.ceil((box.width / unscaled.width) * canvas.width) + 2);
      const rh = Math.max(2, Math.ceil((box.height / unscaled.height) * canvas.height) + 2);
      ctx.fillRect(rx, ry, rw, rh);
    }

    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.92));
    if (!blob) throw new Error('Failed to encode redacted raster page.');
    return new Uint8Array(await blob.arrayBuffer());
  } finally {
    try {
      await loadingTask.destroy();
    } catch {
      // ignore destroy errors
    }
  }
}

/**
 * Commit direct PDF text edits, additions, image replacements/moves/deletes,
 * whiteout/irreversible redaction, and AcroForm field updates + reload verification.
 */
export async function applyPdfContentEditsToBytes(
  pdfBytes: Uint8Array,
  request: PdfContentEditRequest,
  options?: { renderRedactedPageJpeg?: RedactedPageRasterizer },
): Promise<PdfContentCommitResult> {
  const warnings: string[] = [];
  const doc = await PDFDocument.load(pdfBytes.slice(0), { ignoreEncryption: false });
  const totalPages = doc.getPageCount();
  if (totalPages < 1) {
    throw new Error('PDF contains no pages.');
  }

  const fontCache = new Map<StandardFonts, PDFFont>();
  const getFont = async (family: PdfStandardFontFamily, bold: boolean, italic: boolean): Promise<PDFFont> => {
    const key = resolveStandardFontEnum(family, bold, italic);
    let cached = fontCache.get(key);
    if (!cached) {
      cached = await doc.embedFont(key);
      fontCache.set(key, cached);
    }
    return cached;
  };

  const modifiedPages = new Set<number>();

  // 1. Apply AcroForm field value updates first (before optional flattening or redaction)
  if (request.formUpdates && request.formUpdates.length > 0) {
    const form = doc.getForm();
    for (const upd of request.formUpdates) {
      try {
        const field = form.getField(upd.name);
        if (field instanceof PDFTextField && upd.textValue !== undefined) {
          field.setText(sanitizeWinAnsiText(upd.textValue));
        } else if (field instanceof PDFCheckBox && upd.checked !== undefined) {
          if (upd.checked) field.check();
          else field.uncheck();
        } else if (field instanceof PDFDropdown && upd.textValue !== undefined) {
          field.select(upd.textValue);
        } else if (field instanceof PDFRadioGroup && upd.textValue !== undefined) {
          field.select(upd.textValue);
        }
        modifiedPages.add(upd.pageNumber);
      } catch (err) {
        warnings.push(`Could not update form field "${upd.name}": ${err instanceof Error ? err.message : 'unknown error'}`);
      }
    }
  }

  if (request.flattenForms) {
    try {
      doc.getForm().flatten();
    } catch {
      // Document may not contain AcroForm dictionary.
    }
  }

  // 2. Apply image deletes/moves/replacements/inserts
  for (const imgEdit of request.imageEdits ?? []) {
    if (imgEdit.pageNumber < 1 || imgEdit.pageNumber > totalPages) continue;
    const page = doc.getPage(imgEdit.pageNumber - 1);
    const pageH = page.getHeight();
    modifiedPages.add(imgEdit.pageNumber);

    if (imgEdit.originalBbox && (imgEdit.action === 'delete' || imgEdit.action === 'move' || imgEdit.action === 'replace')) {
      const ob = imgEdit.originalBbox;
      page.drawRectangle({
        x: Math.max(0, ob.x - 1),
        y: Math.max(0, pageH - ob.y - ob.height - 1),
        width: ob.width + 2,
        height: ob.height + 2,
        color: parseHexRgb(imgEdit.backgroundHex ?? '#ffffff', { r: 1, g: 1, b: 1 }),
      });
    }

    if (imgEdit.action !== 'delete' && imgEdit.imageBytes && imgEdit.imageBytes.byteLength > 0) {
      const normalized = await normalizeImageForPdfEmbed(imgEdit.imageBytes, imgEdit.mimeType);
      const embedded = normalized.kind === 'png'
        ? await doc.embedPng(normalized.bytes)
        : await doc.embedJpg(normalized.bytes);
      const tb = imgEdit.targetBbox;
      page.drawImage(embedded, {
        x: tb.x,
        y: pageH - tb.y - tb.height,
        width: Math.max(4, tb.width),
        height: Math.max(4, tb.height),
      });
    }
  }

  // 3. Apply inline text block edits / deletions
  for (const txtEdit of request.textReplacements ?? []) {
    if (txtEdit.pageNumber < 1 || txtEdit.pageNumber > totalPages) continue;
    const page = doc.getPage(txtEdit.pageNumber - 1);
    const pageH = page.getHeight();
    const ob = txtEdit.originalBbox;
    modifiedPages.add(txtEdit.pageNumber);

    // Mask out original glyphs cleanly with sampled background paper hex.
    page.drawRectangle({
      x: Math.max(0, ob.x - 1.5),
      y: Math.max(0, pageH - ob.y - ob.height - 1.5),
      width: ob.width + 3,
      height: ob.height + 3,
      color: parseHexRgb(txtEdit.backgroundHex, { r: 1, g: 1, b: 1 }),
    });

    if (!txtEdit.deleted && txtEdit.newText.trim().length > 0) {
      const font = await getFont(txtEdit.fontFamily, txtEdit.isBold, txtEdit.isItalic);
      const safeText = sanitizeWinAnsiText(txtEdit.newText);
      const lines = wrapLineToWidth(safeText, font, txtEdit.fontSizePt, Math.max(ob.width, 160));
      const lineStep = txtEdit.fontSizePt * 1.18;
      let baselineY = pageH - ob.y - txtEdit.fontSizePt * 0.9;
      for (const line of lines) {
        if (line.length > 0) {
          page.drawText(line, {
            x: ob.x,
            y: Math.max(4, baselineY),
            size: txtEdit.fontSizePt,
            font,
            color: parseHexRgb(txtEdit.colorHex),
          });
        }
        baselineY -= lineStep;
      }
    }
  }

  // 4. Apply newly added text annotations/blocks
  for (const addEdit of request.textAdditions ?? []) {
    if (addEdit.pageNumber < 1 || addEdit.pageNumber > totalPages) continue;
    if (!addEdit.text.trim()) continue;
    const page = doc.getPage(addEdit.pageNumber - 1);
    const pageH = page.getHeight();
    modifiedPages.add(addEdit.pageNumber);

    const font = await getFont(addEdit.fontFamily, addEdit.isBold, addEdit.isItalic);
    const safeLines = sanitizeWinAnsiText(addEdit.text).split(/\r?\n/);
    let baselineY = pageH - addEdit.y - addEdit.fontSizePt * 0.9;
    for (const line of safeLines) {
      if (line.length > 0) {
        page.drawText(line, {
          x: Math.max(4, addEdit.x),
          y: Math.max(4, baselineY),
          size: addEdit.fontSizePt,
          font,
          color: parseHexRgb(addEdit.colorHex),
        });
      }
      baselineY -= addEdit.fontSizePt * 1.18;
    }
  }

  // 5. Apply reversible whiteouts cleanly, and collect irreversible redaction pages
  const redactsByPage = new Map<number, PdfNormalizedBox[]>();
  for (const wr of request.whiteoutRedacts ?? []) {
    if (wr.pageNumber < 1 || wr.pageNumber > totalPages) continue;
    modifiedPages.add(wr.pageNumber);
    if (wr.mode === 'whiteout') {
      const page = doc.getPage(wr.pageNumber - 1);
      const pageH = page.getHeight();
      page.drawRectangle({
        x: Math.max(0, wr.bbox.x),
        y: Math.max(0, pageH - wr.bbox.y - wr.bbox.height),
        width: Math.max(2, wr.bbox.width),
        height: Math.max(2, wr.bbox.height),
        color: parseHexRgb(wr.fillHex, { r: 1, g: 1, b: 1 }),
      });
    } else {
      const list = redactsByPage.get(wr.pageNumber) ?? [];
      list.push(wr.bbox);
      redactsByPage.set(wr.pageNumber, list);
    }
  }

  let intermediateBytes = await doc.save();
  const redactedPages: number[] = [];

  // 6. Irreversible Redaction: destroy underlying streams/text on redacted pages by rasterizing
  if (redactsByPage.size > 0) {
    const rasterizer = options?.renderRedactedPageJpeg
      ?? (typeof document !== 'undefined' ? defaultBrowserRedactRasterizer : null);

    const redactDoc = await PDFDocument.load(intermediateBytes, { ignoreEncryption: false });
    for (const [pageNumber, boxes] of redactsByPage.entries()) {
      const pageIdx = pageNumber - 1;
      const oldPage = redactDoc.getPage(pageIdx);
      const widthPt = oldPage.getWidth();
      const heightPt = oldPage.getHeight();
      redactedPages.push(pageNumber);

      if (rasterizer) {
        const jpegBytes = await rasterizer(intermediateBytes, pageNumber, boxes);
        const jpgImg = await redactDoc.embedJpg(jpegBytes);
        redactDoc.removePage(pageIdx);
        const flatPage = redactDoc.insertPage(pageIdx, [widthPt, heightPt]);
        flatPage.drawImage(jpgImg, {
          x: 0,
          y: 0,
          width: widthPt,
          height: heightPt,
        });
      } else {
        // Headless fallback: copy into fresh blank page or paint solid black bar & warn
        warnings.push(`Page ${pageNumber}: rasterizer unavailable; drew opaque black redaction bar.`);
        for (const box of boxes) {
          oldPage.drawRectangle({
            x: Math.max(0, box.x),
            y: Math.max(0, heightPt - box.y - box.height),
            width: Math.max(2, box.width),
            height: Math.max(2, box.height),
            color: rgb(0, 0, 0),
          });
        }
      }
    }
    intermediateBytes = await redactDoc.save();
  }

  // Reload verification to confirm well-formed non-empty output
  const verified = await PDFDocument.load(intermediateBytes, { ignoreEncryption: false });
  if (verified.getPageCount() !== totalPages) {
    throw new Error('Edited PDF page count verification failed.');
  }

  return {
    bytes: new Uint8Array(intermediateBytes),
    pageCount: verified.getPageCount(),
    modifiedPages: Array.from(modifiedPages).sort((a, b) => a - b),
    redactedPages: redactedPages.sort((a, b) => a - b),
    warnings,
  };
}
