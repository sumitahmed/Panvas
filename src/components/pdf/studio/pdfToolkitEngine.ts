import { degrees, PDFDocument, StandardFonts } from 'pdf-lib';
import { zipSync } from 'fflate';
import { normalizeImageForPdfEmbed, parseHexRgb, sanitizeWinAnsiText } from './pdfContentCommitter.ts';
import { extractTextBlocksFromContent } from './pdfContentExtractor.ts';
import { exportPdfPagesToDocxBytes, exportPdfPagesToPptxBytes, type PdfExportPageText } from './miniOoxmlExport.ts';
import { loadBrowserPdfjs, parsePageRanges, yieldToMainThread } from './pdfStudioShared.ts';
import type { PdfPageState } from '@/types/notebook';

export interface ToolkitProgress {
  current: number;
  total: number;
  label: string;
}

export interface MergePdfResult {
  bytes: Uint8Array;
  pageCount: number;
  sourceCount: number;
}

export interface SplitPdfChunkResult {
  fileName: string;
  pageRange: string;
  pageCount: number;
  bytes: Uint8Array;
}

export interface SplitPdfOutput {
  chunks: SplitPdfChunkResult[];
  zipBytes: Uint8Array | null;
}

export type CompressPreset = 'lossless' | 'balanced' | 'strong';

export interface CompressPdfResult {
  bytes: Uint8Array;
  originalBytes: number;
  compressedBytes: number;
  savedPercent: number;
  preset: CompressPreset;
  pageCount: number;
}

export interface WatermarkPdfOptions {
  kind: 'text' | 'image';
  text?: string;
  fontSizePt?: number;
  colorHex?: string;
  imageBytes?: Uint8Array;
  imageMimeType?: string;
  imageWidthRatio?: number;
  opacity?: number;
  rotationDeg?: number;
  position?: 'center' | 'tiled' | 'bottom-right' | 'top-right';
  pageRangeSpec?: string;
  signal?: AbortSignal;
  onProgress?: (p: ToolkitProgress) => void;
}

export type PageNumberPlacement =
  | 'bottom-left'
  | 'bottom-center'
  | 'bottom-right'
  | 'top-left'
  | 'top-center'
  | 'top-right';

export type PageNumberFormat = 'n' | 'n-of-total' | 'page-n-of-total';

export interface AddPageNumbersOptions {
  placement: PageNumberPlacement;
  format: PageNumberFormat;
  startNumber?: number;
  skipFirstPage?: boolean;
  fontSizePt?: number;
  colorHex?: string;
  marginPt?: number;
  signal?: AbortSignal;
  onProgress?: (p: ToolkitProgress) => void;
}

export interface PdfMetadataInfo {
  title: string;
  author: string;
  subject: string;
  keywords: string;
  creator: string;
  producer: string;
  pageCount: number;
}

export interface ImagesToPdfItem {
  name: string;
  bytes: Uint8Array;
  mimeType?: string;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new Error('Operation cancelled.');
  }
}

/** Merge two or more PDF files in exact user-supplied order. */
export async function mergePdfDocuments(
  sources: ReadonlyArray<{ name: string; bytes: Uint8Array }>,
  options?: { title?: string; signal?: AbortSignal; onProgress?: (p: ToolkitProgress) => void },
): Promise<MergePdfResult> {
  if (sources.length < 2) {
    throw new Error('Select at least 2 PDF files to merge.');
  }

  const outDoc = await PDFDocument.create();
  if (options?.title?.trim()) {
    outDoc.setTitle(options.title.trim());
  }

  for (let i = 0; i < sources.length; i += 1) {
    throwIfAborted(options?.signal);
    const src = sources[i];
    options?.onProgress?.({ current: i + 1, total: sources.length, label: `Merging ${src.name}…` });
    const parsed = await PDFDocument.load(src.bytes.slice(0), { ignoreEncryption: false });
    const copied = await outDoc.copyPages(parsed, parsed.getPageIndices());
    for (const p of copied) {
      outDoc.addPage(p);
    }
    await yieldToMainThread();
  }

  const outBytes = await outDoc.save({ useObjectStreams: true });
  return {
    bytes: new Uint8Array(outBytes),
    pageCount: outDoc.getPageCount(),
    sourceCount: sources.length,
  };
}

/** Split or extract PDF pages into one or multiple PDFs plus a bundled ZIP when multi-file. */
export async function splitOrExtractPdf(
  pdfBytes: Uint8Array,
  options: {
    mode: 'extract-ranges' | 'split-every-n' | 'split-all-single';
    rangeSpec?: string;
    chunkSize?: number;
    baseName?: string;
    signal?: AbortSignal;
    onProgress?: (p: ToolkitProgress) => void;
  },
): Promise<SplitPdfOutput> {
  const srcDoc = await PDFDocument.load(pdfBytes.slice(0), { ignoreEncryption: false });
  const total = srcDoc.getPageCount();
  if (total < 1) throw new Error('Source PDF has no pages.');

  const base = (options.baseName ?? 'document').replace(/\.pdf$/i, '') || 'document';
  const pageGroups: Array<{ pages: number[]; label: string; fileName: string }> = [];

  if (options.mode === 'extract-ranges') {
    const selected = parsePageRanges(options.rangeSpec, total);
    pageGroups.push({
      pages: selected,
      label: options.rangeSpec?.trim() || `1-${total}`,
      fileName: `${base}-pages.pdf`,
    });
  } else if (options.mode === 'split-all-single') {
    for (let p = 1; p <= total; p += 1) {
      pageGroups.push({
        pages: [p],
        label: String(p),
        fileName: `${base}-page-${String(p).padStart(3, '0')}.pdf`,
      });
    }
  } else {
    const step = Math.max(1, Math.min(total, Math.floor(options.chunkSize ?? 1)));
    for (let start = 1; start <= total; start += step) {
      const end = Math.min(total, start + step - 1);
      const group = Array.from({ length: end - start + 1 }, (_, i) => start + i);
      pageGroups.push({
        pages: group,
        label: start === end ? String(start) : `${start}-${end}`,
        fileName: `${base}-pages-${start}-${end}.pdf`,
      });
    }
  }

  const chunks: SplitPdfChunkResult[] = [];
  for (let i = 0; i < pageGroups.length; i += 1) {
    throwIfAborted(options.signal);
    const group = pageGroups[i];
    options.onProgress?.({ current: i + 1, total: pageGroups.length, label: `Creating ${group.fileName}…` });
    const out = await PDFDocument.create();
    const copied = await out.copyPages(srcDoc, group.pages.map((p) => p - 1));
    for (const p of copied) out.addPage(p);
    const bytes = new Uint8Array(await out.save({ useObjectStreams: true }));
    chunks.push({
      fileName: group.fileName,
      pageRange: group.label,
      pageCount: group.pages.length,
      bytes,
    });
    if (i % 4 === 3) await yieldToMainThread();
  }

  let zipBytes: Uint8Array | null = null;
  if (chunks.length > 1) {
    const entries: Record<string, Uint8Array> = {};
    for (const chunk of chunks) {
      entries[chunk.fileName] = chunk.bytes;
    }
    zipBytes = zipSync(entries, { level: 5 });
  }

  return { chunks, zipBytes };
}

/** Compress PDF bytes using Lossless Structural Optimization or DPI-bounded JPEG raster presets. */
export async function compressPdfDocument(
  pdfBytes: Uint8Array,
  preset: CompressPreset,
  options?: { signal?: AbortSignal; onProgress?: (p: ToolkitProgress) => void },
): Promise<CompressPdfResult> {
  const originalBytes = pdfBytes.byteLength;
  throwIfAborted(options?.signal);

  if (preset === 'lossless' || typeof document === 'undefined') {
    const srcDoc = await PDFDocument.load(pdfBytes.slice(0), { ignoreEncryption: false });
    const outDoc = await PDFDocument.create();
    const copied = await outDoc.copyPages(srcDoc, srcDoc.getPageIndices());
    for (const p of copied) outDoc.addPage(p);
    const bytes = new Uint8Array(await outDoc.save({ useObjectStreams: true, updateFieldAppearances: false }));
    const compressedBytes = bytes.byteLength;
    const savedPercent = originalBytes > 0 ? Math.round(((originalBytes - compressedBytes) / originalBytes) * 100) : 0;
    return {
      bytes,
      originalBytes,
      compressedBytes,
      savedPercent,
      preset: 'lossless',
      pageCount: outDoc.getPageCount(),
    };
  }

  const targetDpi = preset === 'balanced' ? 150 : 110;
  const jpegQuality = preset === 'balanced' ? 0.78 : 0.6;
  const pdfjs = await loadBrowserPdfjs();
  const loadingTask = pdfjs.getDocument({ data: pdfBytes.slice(0) });
  const doc = await loadingTask.promise;

  try {
    const total = doc.numPages;
    const outDoc = await PDFDocument.create();
    const canvas = document.createElement('canvas');

    try {
      for (let pageNum = 1; pageNum <= total; pageNum += 1) {
        throwIfAborted(options?.signal);
        options?.onProgress?.({ current: pageNum, total, label: `Compressing page ${pageNum} / ${total}…` });

        const page = await doc.getPage(pageNum);
        const unscaled = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: targetDpi / 72 });

        canvas.width = Math.max(1, Math.round(viewport.width));
        canvas.height = Math.max(1, Math.round(viewport.height));
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('Canvas 2D context unavailable.');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        await page.render({ canvasContext: ctx, viewport }).promise;
        const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', jpegQuality));
        if (!blob) throw new Error(`Failed to encode compressed page ${pageNum}.`);

        const jpgBytes = new Uint8Array(await blob.arrayBuffer());
        const embedded = await outDoc.embedJpg(jpgBytes);
        const outPage = outDoc.addPage([unscaled.width, unscaled.height]);
        outPage.drawImage(embedded, {
          x: 0,
          y: 0,
          width: unscaled.width,
          height: unscaled.height,
        });

        await yieldToMainThread();
      }
    } finally {
      canvas.width = 0;
      canvas.height = 0;
    }

    const bytes = new Uint8Array(await outDoc.save({ useObjectStreams: true }));
    const compressedBytes = bytes.byteLength;
    const savedPercent = originalBytes > 0 ? Math.round(((originalBytes - compressedBytes) / originalBytes) * 100) : 0;
    return {
      bytes,
      originalBytes,
      compressedBytes,
      savedPercent,
      preset,
      pageCount: outDoc.getPageCount(),
    };
  } finally {
    try {
      await loadingTask.destroy();
    } catch {
      // ignore
    }
  }
}

/** Render PDF pages into PNG or JPEG images and package into a downloadable ZIP archive. */
export async function pdfToImagesZip(
  pdfBytes: Uint8Array,
  options: {
    format: 'png' | 'jpeg';
    dpi?: number;
    rangeSpec?: string;
    baseName?: string;
    signal?: AbortSignal;
    onProgress?: (p: ToolkitProgress) => void;
  },
): Promise<{
  images: Array<{ fileName: string; bytes: Uint8Array; pageNumber: number }>;
  zipBytes: Uint8Array;
}> {
  if (typeof document === 'undefined') {
    throw new Error('Exporting PDF pages to raster images requires a browser canvas.');
  }
  const pdfjs = await loadBrowserPdfjs();
  const loadingTask = pdfjs.getDocument({ data: pdfBytes.slice(0) });
  const doc = await loadingTask.promise;

  try {
    const pages = parsePageRanges(options.rangeSpec, doc.numPages);
    const dpi = Math.max(72, Math.min(300, options.dpi ?? 150));
    const mime = options.format === 'jpeg' ? 'image/jpeg' : 'image/png';
    const ext = options.format === 'jpeg' ? 'jpg' : 'png';
    const base = (options.baseName ?? 'document').replace(/\.pdf$/i, '') || 'document';

    const images: Array<{ fileName: string; bytes: Uint8Array; pageNumber: number }> = [];
    const zipEntries: Record<string, Uint8Array> = {};
    const canvas = document.createElement('canvas');

    try {
      for (let i = 0; i < pages.length; i += 1) {
        throwIfAborted(options.signal);
        const pageNum = pages[i];
        options.onProgress?.({ current: i + 1, total: pages.length, label: `Rendering page ${pageNum}…` });
        const page = await doc.getPage(pageNum);
        const viewport = page.getViewport({ scale: dpi / 72 });
        canvas.width = Math.max(1, Math.round(viewport.width));
        canvas.height = Math.max(1, Math.round(viewport.height));
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('Canvas 2D context unavailable.');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        await page.render({ canvasContext: ctx, viewport }).promise;
        const blob = await new Promise<Blob | null>((resolve) =>
          canvas.toBlob(resolve, mime, options.format === 'jpeg' ? 0.9 : undefined),
        );
        if (!blob) throw new Error(`Failed to export page ${pageNum} image.`);
        const imgBytes = new Uint8Array(await blob.arrayBuffer());
        const fileName = `${base}-page-${String(pageNum).padStart(3, '0')}.${ext}`;
        images.push({ fileName, bytes: imgBytes, pageNumber: pageNum });
        zipEntries[fileName] = imgBytes;
        await yieldToMainThread();
      }
    } finally {
      canvas.width = 0;
      canvas.height = 0;
    }

    return {
      images,
      zipBytes: zipSync(zipEntries, { level: 5 }),
    };
  } finally {
    try {
      await loadingTask.destroy();
    } catch {
      // ignore
    }
  }
}

/** Combine PNG, JPEG, WebP, or GIF image files cleanly into one multi-page PDF. */
export async function imagesToPdf(
  items: readonly ImagesToPdfItem[],
  options?: {
    pageMode?: 'fit-a4' | 'native';
    signal?: AbortSignal;
    onProgress?: (p: ToolkitProgress) => void;
  },
): Promise<Uint8Array> {
  if (items.length === 0) {
    throw new Error('Select at least one image.');
  }

  const outDoc = await PDFDocument.create();
  const mode = options?.pageMode ?? 'fit-a4';

  for (let i = 0; i < items.length; i += 1) {
    throwIfAborted(options?.signal);
    const item = items[i];
    options?.onProgress?.({ current: i + 1, total: items.length, label: `Adding ${item.name}…` });
    const normalized = await normalizeImageForPdfEmbed(item.bytes, item.mimeType);
    const embedded = normalized.kind === 'png'
      ? await outDoc.embedPng(normalized.bytes)
      : await outDoc.embedJpg(normalized.bytes);

    if (mode === 'native') {
      const page = outDoc.addPage([Math.max(100, embedded.width), Math.max(100, embedded.height)]);
      page.drawImage(embedded, { x: 0, y: 0, width: page.getWidth(), height: page.getHeight() });
    } else {
      // Standard A4 portrait (595.28 x 841.89 pt) or landscape if image is wider than tall
      const isLandscape = embedded.width > embedded.height;
      const pageW = isLandscape ? 841.89 : 595.28;
      const pageH = isLandscape ? 595.28 : 841.89;
      const margin = 24;
      const maxW = pageW - margin * 2;
      const maxH = pageH - margin * 2;
      const scale = Math.min(maxW / embedded.width, maxH / embedded.height);
      const drawW = embedded.width * scale;
      const drawH = embedded.height * scale;
      const page = outDoc.addPage([pageW, pageH]);
      page.drawImage(embedded, {
        x: (pageW - drawW) / 2,
        y: (pageH - drawH) / 2,
        width: drawW,
        height: drawH,
      });
    }
    await yieldToMainThread();
  }

  return new Uint8Array(await outDoc.save({ useObjectStreams: true }));
}

/** Apply customizable text or logo watermark across selected or all PDF pages. */
export async function watermarkPdfDocument(
  pdfBytes: Uint8Array,
  options: WatermarkPdfOptions,
): Promise<Uint8Array> {
  const doc = await PDFDocument.load(pdfBytes.slice(0), { ignoreEncryption: false });
  const total = doc.getPageCount();
  const targetPages = parsePageRanges(options.pageRangeSpec, total);
  const opacity = Math.max(0.05, Math.min(1, options.opacity ?? 0.22));
  const rotationDeg = options.rotationDeg ?? 35;
  const position = options.position ?? 'center';

  let embeddedImage: Awaited<ReturnType<PDFDocument['embedPng']>> | null = null;
  let font = null;

  if (options.kind === 'image') {
    if (!options.imageBytes || options.imageBytes.byteLength === 0) {
      throw new Error('Select a watermark logo image.');
    }
    const norm = await normalizeImageForPdfEmbed(options.imageBytes, options.imageMimeType);
    embeddedImage = norm.kind === 'png'
      ? await doc.embedPng(norm.bytes)
      : await doc.embedJpg(norm.bytes);
  } else {
    const cleanText = sanitizeWinAnsiText((options.text ?? '').trim());
    if (!cleanText) {
      throw new Error('Enter watermark text.');
    }
    font = await doc.embedFont(StandardFonts.HelveticaBold);
  }

  const safeText = options.kind === 'text' ? sanitizeWinAnsiText((options.text ?? '').trim()) : '';
  const fontSizePt = Math.max(10, Math.min(144, options.fontSizePt ?? 42));
  const color = parseHexRgb(options.colorHex ?? '#475569');

  for (let i = 0; i < targetPages.length; i += 1) {
    throwIfAborted(options.signal);
    const pageNum = targetPages[i];
    options.onProgress?.({ current: i + 1, total: targetPages.length, label: `Watermarking page ${pageNum}…` });
    const page = doc.getPage(pageNum - 1);
    const pageW = page.getWidth();
    const pageH = page.getHeight();

    if (options.kind === 'image' && embeddedImage) {
      const maxLogoW = pageW * Math.max(0.1, Math.min(0.85, options.imageWidthRatio ?? 0.35));
      const scale = Math.min(maxLogoW / embeddedImage.width, (pageH * 0.6) / embeddedImage.height);
      const drawW = embeddedImage.width * scale;
      const drawH = embeddedImage.height * scale;

      const coords: Array<[number, number]> = position === 'tiled'
        ? [
            [pageW * 0.25 - drawW / 2, pageH * 0.25 - drawH / 2],
            [pageW * 0.72 - drawW / 2, pageH * 0.25 - drawH / 2],
            [pageW * 0.25 - drawW / 2, pageH * 0.72 - drawH / 2],
            [pageW * 0.72 - drawW / 2, pageH * 0.72 - drawH / 2],
          ]
        : position === 'bottom-right'
          ? [[pageW - drawW - 28, 28]]
          : position === 'top-right'
            ? [[pageW - drawW - 28, pageH - drawH - 28]]
            : [[(pageW - drawW) / 2, (pageH - drawH) / 2]];

      for (const [x, y] of coords) {
        page.drawImage(embeddedImage, {
          x,
          y,
          width: drawW,
          height: drawH,
          opacity,
          rotate: degrees(position === 'center' || position === 'tiled' ? rotationDeg : 0),
        });
      }
    } else if (font && safeText) {
      const textW = font.widthOfTextAtSize(safeText, fontSizePt);
      const coords: Array<[number, number]> = position === 'tiled'
        ? [
            [pageW * 0.22 - textW / 3, pageH * 0.25],
            [pageW * 0.66 - textW / 3, pageH * 0.25],
            [pageW * 0.22 - textW / 3, pageH * 0.72],
            [pageW * 0.66 - textW / 3, pageH * 0.72],
          ]
        : position === 'bottom-right'
          ? [[Math.max(20, pageW - textW - 28), 28]]
          : position === 'top-right'
            ? [[Math.max(20, pageW - textW - 28), Math.max(28, pageH - fontSizePt - 28)]]
            : [[Math.max(20, (pageW - textW * Math.cos((rotationDeg * Math.PI) / 180)) / 2), pageH / 2 - fontSizePt / 2]];

      for (const [x, y] of coords) {
        page.drawText(safeText, {
          x,
          y,
          size: fontSizePt,
          font,
          color,
          opacity,
          rotate: degrees(position === 'center' || position === 'tiled' ? rotationDeg : 0),
        });
      }
    }
  }

  return new Uint8Array(await doc.save({ useObjectStreams: true }));
}

/** Add formatted page numbers (`1`, `1 / N`, or `Page 1 of N`) across the PDF. */
export async function addPageNumbersToPdf(
  pdfBytes: Uint8Array,
  options: AddPageNumbersOptions,
): Promise<Uint8Array> {
  const doc = await PDFDocument.load(pdfBytes.slice(0), { ignoreEncryption: false });
  const total = doc.getPageCount();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const fontSizePt = Math.max(8, Math.min(32, options.fontSizePt ?? 10));
  const startNum = Math.max(1, Math.floor(options.startNumber ?? 1));
  const margin = Math.max(8, Math.min(72, options.marginPt ?? 24));
  const color = parseHexRgb(options.colorHex ?? '#3f3f46');

  for (let idx = 0; idx < total; idx += 1) {
    throwIfAborted(options.signal);
    const pageNum = idx + 1;
    options.onProgress?.({ current: pageNum, total, label: `Numbering page ${pageNum}…` });
    if (options.skipFirstPage && pageNum === 1) continue;

    const displayNumber = startNum + idx;
    const displayTotal = startNum + total - 1;
    const label = options.format === 'n'
      ? `${displayNumber}`
      : options.format === 'n-of-total'
        ? `${displayNumber} / ${displayTotal}`
        : `Page ${displayNumber} of ${displayTotal}`;

    const page = doc.getPage(idx);
    const pageW = page.getWidth();
    const pageH = page.getHeight();
    const textW = font.widthOfTextAtSize(label, fontSizePt);

    const isTop = options.placement.startsWith('top-');
    const y = isTop ? pageH - margin - fontSizePt * 0.75 : margin;

    let x = (pageW - textW) / 2;
    if (options.placement.endsWith('-left')) {
      x = margin;
    } else if (options.placement.endsWith('-right')) {
      x = Math.max(margin, pageW - margin - textW);
    }

    page.drawText(label, { x, y, size: fontSizePt, font, color });
  }

  return new Uint8Array(await doc.save({ useObjectStreams: true }));
}

/** Read core PDF document metadata fields cleanly. */
export async function readPdfMetadata(pdfBytes: Uint8Array): Promise<PdfMetadataInfo> {
  const doc = await PDFDocument.load(pdfBytes.slice(0), { ignoreEncryption: false });
  return {
    title: doc.getTitle() ?? '',
    author: doc.getAuthor() ?? '',
    subject: doc.getSubject() ?? '',
    keywords: doc.getKeywords() ?? '',
    creator: doc.getCreator() ?? '',
    producer: doc.getProducer() ?? '',
    pageCount: doc.getPageCount(),
  };
}

/** Update PDF document metadata fields or cleanly scrub ALL metadata & XMP streams. */
export async function updateOrScrubPdfMetadata(
  pdfBytes: Uint8Array,
  action: { mode: 'update'; metadata: Partial<Omit<PdfMetadataInfo, 'pageCount'>> } | { mode: 'scrub' },
): Promise<Uint8Array> {
  const srcDoc = await PDFDocument.load(pdfBytes.slice(0), { ignoreEncryption: false });

  if (action.mode === 'scrub') {
    const cleanDoc = await PDFDocument.create();
    const copied = await cleanDoc.copyPages(srcDoc, srcDoc.getPageIndices());
    for (const p of copied) cleanDoc.addPage(p);
    cleanDoc.setTitle('');
    cleanDoc.setAuthor('');
    cleanDoc.setSubject('');
    cleanDoc.setKeywords([]);
    cleanDoc.setCreator('');
    cleanDoc.setProducer('');
    return new Uint8Array(await cleanDoc.save({ useObjectStreams: true }));
  }

  const m = action.metadata;
  if (m.title !== undefined) srcDoc.setTitle(m.title);
  if (m.author !== undefined) srcDoc.setAuthor(m.author);
  if (m.subject !== undefined) srcDoc.setSubject(m.subject);
  if (m.keywords !== undefined) {
    const kws = m.keywords.split(/[,;]+/).map((k) => k.trim()).filter(Boolean);
    srcDoc.setKeywords(kws);
  }
  if (m.creator !== undefined) srcDoc.setCreator(m.creator);
  if (m.producer !== undefined) srcDoc.setProducer(m.producer);
  return new Uint8Array(await srcDoc.save({ useObjectStreams: true }));
}

/** Convert a PDF document directly offline into `.docx` (Word) or `.pptx` (PowerPoint) bytes. */
export async function convertPdfBytesToOfficeFile(
  pdfBytes: Uint8Array,
  format: 'docx' | 'pptx',
  title: string,
  options?: { signal?: AbortSignal; onProgress?: (p: ToolkitProgress) => void },
): Promise<{ bytes: Uint8Array; fileName: string; mimeType: string; pageCount: number }> {
  const pdfjs = await loadBrowserPdfjs();
  const loadingTask = pdfjs.getDocument({ data: pdfBytes.slice(0) });
  const doc = await loadingTask.promise;

  try {
    const total = doc.numPages;
    const pages: PdfExportPageText[] = [];

    for (let pageNum = 1; pageNum <= total; pageNum += 1) {
      throwIfAborted(options?.signal);
      options?.onProgress?.({ current: pageNum, total, label: `Extracting page ${pageNum} / ${total}…` });
      const pdfPage = await doc.getPage(pageNum);
      const unscaled = pdfPage.getViewport({ scale: 1 });
      const textContent = await pdfPage.getTextContent();
      const blocks = extractTextBlocksFromContent(
        textContent as { items: readonly unknown[]; styles?: Record<string, { fontFamily?: string }> },
        pageNum,
        unscaled.height,
        unscaled.width,
      );

      pages.push({
        pageNumber: pageNum,
        lines: blocks.map((b) => ({
          text: b.text,
          isHeading: b.fontSizePt >= 16 || (b.isBold && b.fontSizePt >= 13),
        })),
      });
      await yieldToMainThread();
    }

    const baseName = (title || 'document').replace(/\.pdf$/i, '') || 'document';
    if (format === 'docx') {
      return {
        bytes: exportPdfPagesToDocxBytes(pages, { title: baseName }),
        fileName: `${baseName}.docx`,
        mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        pageCount: total,
      };
    }

    return {
      bytes: exportPdfPagesToPptxBytes(pages, { title: baseName }),
      fileName: `${baseName}.pptx`,
      mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      pageCount: total,
    };
  } finally {
    try {
      await loadingTask.destroy();
    } catch {
      // ignore
    }
  }
}

/** Flatten all Panvas ink strokes, highlights, shapes, images, and text into permanent PDF bytes. */
export async function flattenWorkspacePdfAnnotations(params: {
  userId: string | null;
  workspaceId: string;
  notebookId: string;
  pageId: string;
  pdfDataId: string;
  fileName: string;
  pageState?: PdfPageState;
}) {
  const { exportAnnotatedPdf } = await import('@/services/pdf/exportAnnotatedPdf');
  return exportAnnotatedPdf(params);
}
