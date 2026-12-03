import {
  PDFButton,
  PDFCheckBox,
  PDFDocument,
  PDFDropdown,
  PDFName,
  PDFRadioGroup,
  PDFTextField,
  type PDFPage,
} from 'pdf-lib';

export interface PdfNormalizedBox {
  /** Top-left CSS-style X coordinate in unscaled PDF points (0 .. pageWidthPt). */
  x: number;
  /** Top-left CSS-style Y coordinate in unscaled PDF points (0 .. pageHeightPt). */
  y: number;
  width: number;
  height: number;
}

export interface ExtractedTextBlock {
  id: string;
  pageNumber: number;
  text: string;
  bbox: PdfNormalizedBox;
  fontSizePt: number;
  fontFamily: 'helvetica' | 'times' | 'courier';
  isBold: boolean;
  isItalic: boolean;
  colorHex: string;
  backgroundHex: string;
}

export interface ExtractedImageBlock {
  id: string;
  pageNumber: number;
  bbox: PdfNormalizedBox;
  backgroundHex: string;
  previewDataUrl?: string;
}

export type ExtractedFormFieldKind = 'text' | 'checkbox' | 'dropdown' | 'radio' | 'button';

export interface ExtractedFormField {
  id: string;
  name: string;
  pageNumber: number;
  kind: ExtractedFormFieldKind;
  bbox: PdfNormalizedBox;
  textValue: string;
  checked: boolean;
  options: string[];
  readOnly: boolean;
}

export interface ExtractedPdfPageContent {
  pageNumber: number;
  pageWidthPt: number;
  pageHeightPt: number;
  textBlocks: ExtractedTextBlock[];
  imageBlocks: ExtractedImageBlock[];
  formFields: ExtractedFormField[];
}

interface TextItemLike {
  str?: string;
  transform?: number[];
  width?: number;
  height?: number;
  fontName?: string;
}

function multiply2DMatrices(m1: readonly number[], m2: readonly number[]): [number, number, number, number, number, number] {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

function inferFontFamily(fontName: string | undefined): {
  family: 'helvetica' | 'times' | 'courier';
  bold: boolean;
  italic: boolean;
} {
  const lower = (fontName ?? '').toLowerCase();
  const bold = lower.includes('bold') || lower.includes('black') || lower.includes('heavy') || lower.includes('semibold');
  const italic = lower.includes('italic') || lower.includes('oblique');
  if (lower.includes('courier') || lower.includes('mono') || lower.includes('consolas')) {
    return { family: 'courier', bold, italic };
  }
  if (lower.includes('times') || lower.includes('serif') || lower.includes('georgia') || lower.includes('garamond')) {
    return { family: 'times', bold, italic };
  }
  return { family: 'helvetica', bold, italic };
}

function clampColorComponent(n: number): string {
  return Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
}

/**
 * Sample a calm edge-average background hex color from an already-rendered canvas
 * around a bounding box in unscaled PDF point coordinates.
 */
export function samplePageRegionColorHex(
  canvas: HTMLCanvasElement | null | undefined,
  bbox: PdfNormalizedBox,
  pageWidthPt: number,
  pageHeightPt: number,
  fallbackHex = '#ffffff',
): string {
  if (!canvas || canvas.width <= 0 || canvas.height <= 0 || pageWidthPt <= 0 || pageHeightPt <= 0) {
    return fallbackHex;
  }
  try {
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return fallbackHex;

    const sx = canvas.width / pageWidthPt;
    const sy = canvas.height / pageHeightPt;
    const x0 = Math.max(0, Math.min(canvas.width - 1, Math.round(bbox.x * sx)));
    const y0 = Math.max(0, Math.min(canvas.height - 1, Math.round(bbox.y * sy)));
    const x1 = Math.max(0, Math.min(canvas.width - 1, Math.round((bbox.x + bbox.width) * sx)));
    const y1 = Math.max(0, Math.min(canvas.height - 1, Math.round((bbox.y + bbox.height) * sy)));

    const probePoints: Array<[number, number]> = [
      [Math.max(0, x0 - 3), y0],
      [Math.min(canvas.width - 1, x1 + 3), y0],
      [x0, Math.max(0, y0 - 3)],
      [x0, Math.min(canvas.height - 1, y1 + 3)],
      [Math.max(0, x0 - 3), y1],
      [Math.min(canvas.width - 1, x1 + 3), y1],
    ];

    let rSum = 0;
    let gSum = 0;
    let bSum = 0;
    let count = 0;
    for (const [px, py] of probePoints) {
      const pixel = ctx.getImageData(px, py, 1, 1).data;
      if (pixel[3] < 200) continue;
      rSum += pixel[0];
      gSum += pixel[1];
      bSum += pixel[2];
      count += 1;
    }
    if (count === 0) return fallbackHex;
    return `#${clampColorComponent(rSum / count)}${clampColorComponent(gSum / count)}${clampColorComponent(bSum / count)}`;
  } catch {
    return fallbackHex;
  }
}

/** Capture a cropped PNG dataURL thumbnail of an extracted image region when a canvas is available. */
export function snapshotRegionDataUrl(
  canvas: HTMLCanvasElement | null | undefined,
  bbox: PdfNormalizedBox,
  pageWidthPt: number,
  pageHeightPt: number,
): string | undefined {
  if (!canvas || canvas.width <= 0 || canvas.height <= 0 || pageWidthPt <= 0 || pageHeightPt <= 0) {
    return undefined;
  }
  try {
    const sx = canvas.width / pageWidthPt;
    const sy = canvas.height / pageHeightPt;
    const px = Math.max(0, Math.round(bbox.x * sx));
    const py = Math.max(0, Math.round(bbox.y * sy));
    const pw = Math.max(4, Math.min(canvas.width - px, Math.round(bbox.width * sx)));
    const ph = Math.max(4, Math.min(canvas.height - py, Math.round(bbox.height * sy)));
    if (pw < 6 || ph < 6) return undefined;

    const thumb = document.createElement('canvas');
    thumb.width = Math.min(360, pw);
    thumb.height = Math.min(360, ph);
    const tCtx = thumb.getContext('2d');
    if (!tCtx) return undefined;
    tCtx.drawImage(canvas, px, py, pw, ph, 0, 0, thumb.width, thumb.height);
    return thumb.toDataURL('image/png');
  } catch {
    return undefined;
  }
}

/**
 * Group individual PDF.js text items on the same horizontal baseline into editable
 * line/phrase blocks expressed in unscaled top-left PDF point coordinates.
 */
export function extractTextBlocksFromContent(
  textContent: { items: readonly unknown[]; styles?: Record<string, { fontFamily?: string }> },
  pageNumber: number,
  pageHeightPt: number,
  pageWidthPt: number,
  sampledCanvas?: HTMLCanvasElement | null,
): ExtractedTextBlock[] {
  interface RawRun {
    text: string;
    x: number;
    y: number;
    width: number;
    height: number;
    fontSizePt: number;
    fontName?: string;
  }

  const runs: RawRun[] = [];
  for (const rawItem of textContent.items) {
    if (!rawItem || typeof rawItem !== 'object') continue;
    const item = rawItem as TextItemLike;
    if (typeof item.str !== 'string' || item.str.length === 0) continue;
    const tr = Array.isArray(item.transform) && item.transform.length >= 6 ? item.transform : null;
    if (!tr) continue;

    const fontSizePt = Math.max(5, Math.min(120, Math.hypot(tr[2], tr[3]) || Math.hypot(tr[0], tr[1]) || 12));
    const height = Math.max(fontSizePt * 1.15, typeof item.height === 'number' && item.height > 0 ? item.height * 1.15 : fontSizePt * 1.15);
    const width = Math.max(4, typeof item.width === 'number' && item.width >= 0 ? item.width : item.str.length * fontSizePt * 0.52);
    const baselineFromBottom = tr[5];
    const x = Math.max(0, Math.min(pageWidthPt - 4, tr[4]));
    // Convert PDF bottom-left baseline into top-left CSS bbox covering ascenders cleanly.
    const topY = Math.max(0, pageHeightPt - baselineFromBottom - fontSizePt * 0.92);

    const styleName = item.fontName ? textContent.styles?.[item.fontName]?.fontFamily : undefined;
    runs.push({
      text: item.str,
      x,
      y: topY,
      width,
      height,
      fontSizePt,
      fontName: styleName || item.fontName,
    });
  }

  // Sort top-to-bottom, then left-to-right before merging same-baseline runs.
  runs.sort((a, b) => {
    if (Math.abs(a.y - b.y) > Math.min(a.fontSizePt, b.fontSizePt) * 0.45) {
      return a.y - b.y;
    }
    return a.x - b.x;
  });

  const blocks: ExtractedTextBlock[] = [];
  let active: {
    texts: string[];
    x: number;
    y: number;
    right: number;
    bottom: number;
    fontSizePt: number;
    fontName?: string;
  } | null = null;

  const flushActive = () => {
    if (!active) return;
    const joined = active.texts.join('').replace(/\s+$/g, '');
    if (!joined.trim()) {
      active = null;
      return;
    }
    const bbox: PdfNormalizedBox = {
      x: Math.max(0, active.x),
      y: Math.max(0, active.y),
      width: Math.max(8, active.right - active.x),
      height: Math.max(active.fontSizePt * 1.15, active.bottom - active.y),
    };
    const meta = inferFontFamily(active.fontName);
    blocks.push({
      id: `txt-${pageNumber}-${blocks.length + 1}`,
      pageNumber,
      text: joined,
      bbox,
      fontSizePt: Math.round(active.fontSizePt * 10) / 10,
      fontFamily: meta.family,
      isBold: meta.bold,
      isItalic: meta.italic,
      colorHex: '#18181b',
      backgroundHex: samplePageRegionColorHex(sampledCanvas, bbox, pageWidthPt, pageHeightPt, '#ffffff'),
    });
    active = null;
  };

  for (const run of runs) {
    if (!active) {
      active = {
        texts: [run.text],
        x: run.x,
        y: run.y,
        right: run.x + run.width,
        bottom: run.y + run.height,
        fontSizePt: run.fontSizePt,
        fontName: run.fontName,
      };
      continue;
    }

    const sameLine = Math.abs(run.y - active.y) <= Math.max(active.fontSizePt, run.fontSizePt) * 0.45;
    const horizontalGap = run.x - active.right;
    const similarSize = Math.abs(run.fontSizePt - active.fontSizePt) <= Math.max(2, active.fontSizePt * 0.35);

    if (sameLine && similarSize && horizontalGap >= -run.fontSizePt * 0.5 && horizontalGap <= run.fontSizePt * 2.2) {
      if (horizontalGap > run.fontSizePt * 0.22 && !active.texts[active.texts.length - 1]?.endsWith(' ') && !run.text.startsWith(' ')) {
        active.texts.push(' ');
      }
      active.texts.push(run.text);
      active.x = Math.min(active.x, run.x);
      active.y = Math.min(active.y, run.y);
      active.right = Math.max(active.right, run.x + run.width);
      active.bottom = Math.max(active.bottom, run.y + run.height);
    } else {
      flushActive();
      active = {
        texts: [run.text],
        x: run.x,
        y: run.y,
        right: run.x + run.width,
        bottom: run.y + run.height,
        fontSizePt: run.fontSizePt,
        fontName: run.fontName,
      };
    }
  }
  flushActive();
  return blocks;
}

/**
 * Walk a PDF.js operatorList CTM stack (`save`, `restore`, `transform`) to recover
 * bounding boxes for embedded XObject / inline images on the page.
 */
export function extractImageBlocksFromOperatorList(
  operatorList: { fnArray: readonly number[] | Uint8Array | Int32Array; argsArray: readonly unknown[] },
  ops: Record<string, number>,
  pageNumber: number,
  pageWidthPt: number,
  pageHeightPt: number,
  sampledCanvas?: HTMLCanvasElement | null,
): ExtractedImageBlock[] {
  const OP_SAVE = ops.save ?? 10;
  const OP_RESTORE = ops.restore ?? 11;
  const OP_TRANSFORM = ops.transform ?? 12;
  const IMAGE_OPS = new Set<number>([
    ops.paintImageXObject ?? 85,
    ops.paintInlineImageXObject ?? 86,
    ops.paintImageMaskXObject ?? 83,
    ops.paintImageXObjectRepeat ?? 88,
  ]);

  let ctm: [number, number, number, number, number, number] = [1, 0, 0, 1, 0, 0];
  const stack: Array<[number, number, number, number, number, number]> = [];
  const images: ExtractedImageBlock[] = [];

  const fnArray = operatorList.fnArray;
  const argsArray = operatorList.argsArray;

  for (let i = 0; i < fnArray.length; i += 1) {
    const fn = fnArray[i];
    if (fn === OP_SAVE) {
      stack.push([...ctm]);
      continue;
    }
    if (fn === OP_RESTORE) {
      const prev = stack.pop();
      if (prev) ctm = prev;
      continue;
    }
    if (fn === OP_TRANSFORM) {
      const m = argsArray[i];
      if (Array.isArray(m) && m.length >= 6 && m.every((v) => typeof v === 'number' && Number.isFinite(v))) {
        ctm = multiply2DMatrices(ctm, m as number[]);
      }
      continue;
    }
    if (!IMAGE_OPS.has(fn)) continue;

    // Unit image square corners in PDF user space (bottom-left origin)
    const corners: Array<[number, number]> = [
      [0, 0],
      [1, 0],
      [0, 1],
      [1, 1],
    ];
    let minX = Infinity;
    let maxX = -Infinity;
    let minBottomY = Infinity;
    let maxBottomY = -Infinity;
    for (const [ux, uy] of corners) {
      const px = ctm[0] * ux + ctm[2] * uy + ctm[4];
      const py = ctm[1] * ux + ctm[3] * uy + ctm[5];
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minBottomY) minBottomY = py;
      if (py > maxBottomY) maxBottomY = py;
    }

    const clampedLeft = Math.max(0, Math.min(pageWidthPt, minX));
    const clampedRight = Math.max(0, Math.min(pageWidthPt, maxX));
    const clampedTop = Math.max(0, Math.min(pageHeightPt, pageHeightPt - maxBottomY));
    const clampedBottom = Math.max(0, Math.min(pageHeightPt, pageHeightPt - minBottomY));
    const width = clampedRight - clampedLeft;
    const height = clampedBottom - clampedTop;

    // Ignore tiny 1-2pt hairline masks/decorations that are not meaningful images.
    if (width < 12 || height < 12) continue;

    const bbox: PdfNormalizedBox = { x: clampedLeft, y: clampedTop, width, height };
    images.push({
      id: `img-${pageNumber}-${images.length + 1}`,
      pageNumber,
      bbox,
      backgroundHex: samplePageRegionColorHex(sampledCanvas, bbox, pageWidthPt, pageHeightPt, '#ffffff'),
      previewDataUrl: snapshotRegionDataUrl(sampledCanvas, bbox, pageWidthPt, pageHeightPt),
    });
  }

  return images;
}

/** Extract interactive AcroForm fields (Text, CheckBox, Dropdown, Radio) belonging to `pageNumber`. */
export async function extractAcroFormFieldsForPage(
  pdfBytes: Uint8Array,
  pageNumber: number,
): Promise<ExtractedFormField[]> {
  try {
    const doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: false });
    const pages = doc.getPages();
    const targetPage: PDFPage | undefined = pages[pageNumber - 1];
    if (!targetPage) return [];

    const pageHeightPt = targetPage.getHeight();
    const targetPageRef = targetPage.ref;
    const form = doc.getForm();
    const fields = form.getFields();
    if (fields.length === 0) return [];

    const extracted: ExtractedFormField[] = [];
    for (const field of fields) {
      const name = field.getName();
      const readOnly = field.isReadOnly();
      const widgets = field.acroField.getWidgets();

      let matchedWidgetRect: { x: number; y: number; width: number; height: number } | null = null;
      for (const widget of widgets) {
        const pRef = widget.P();
        const matchesPage = pRef
          ? pRef.toString() === targetPageRef.toString()
          : (pages.length === 1 || (() => {
              const annots = targetPage.node.lookupMaybe(PDFName.of('Annots'), Array as never);
              void annots;
              const rawAnnots = targetPage.node.Annots();
              if (!rawAnnots) return false;
              const widgetRef = widget.dict.get(PDFName.of('Rect'));
              for (let idx = 0; idx < rawAnnots.size(); idx += 1) {
                const entry = rawAnnots.get(idx);
                if (entry?.toString() === doc.context.getObjectRef(widget.dict)?.toString()) {
                  return true;
                }
                const resolvedDict = rawAnnots.lookup(idx);
                if (resolvedDict === widget.dict || (widgetRef && (resolvedDict as { get?: (n: PDFName) => unknown })?.get?.(PDFName.of('Rect')) === widgetRef)) {
                  return true;
                }
              }
              return false;
            })());
        if (matchesPage) {
          matchedWidgetRect = widget.getRectangle();
          break;
        }
      }

      // Fallback check via widget appearance rect order if /P ref is omitted
      if (!matchedWidgetRect) {
        const annots = targetPage.node.Annots();
        if (annots) {
          const widgetSet = new Set(widgets.map((w) => w.dict));
          for (let i = 0; i < annots.size(); i += 1) {
            const candidate = annots.lookup(i);
            if (widgetSet.has(candidate as never)) {
              const w = widgets.find((item) => item.dict === (candidate as never));
              if (w) {
                matchedWidgetRect = w.getRectangle();
                break;
              }
            }
          }
        }
      }

      if (!matchedWidgetRect) continue;

      const bbox: PdfNormalizedBox = {
        x: Math.max(0, matchedWidgetRect.x),
        y: Math.max(0, pageHeightPt - (matchedWidgetRect.y + matchedWidgetRect.height)),
        width: Math.max(12, matchedWidgetRect.width),
        height: Math.max(12, matchedWidgetRect.height),
      };

      let kind: ExtractedFormFieldKind = 'text';
      let textValue = '';
      let checked = false;
      let options: string[] = [];

      if (field instanceof PDFCheckBox) {
        kind = 'checkbox';
        checked = field.isChecked();
      } else if (field instanceof PDFDropdown) {
        kind = 'dropdown';
        options = field.getOptions();
        const selected = field.getSelected();
        textValue = Array.isArray(selected) ? (selected[0] ?? '') : (selected ?? '');
      } else if (field instanceof PDFRadioGroup) {
        kind = 'radio';
        options = field.getOptions();
        textValue = field.getSelected() ?? '';
      } else if (field instanceof PDFTextField) {
        kind = 'text';
        textValue = field.getText() ?? '';
      } else if (field instanceof PDFButton) {
        kind = 'button';
      }

      extracted.push({
        id: `form-${pageNumber}-${name}`,
        name,
        pageNumber,
        kind,
        bbox,
        textValue,
        checked,
        options,
        readOnly,
      });
    }

    return extracted;
  } catch {
    return [];
  }
}

/**
 * Extract editable text blocks, image bounding boxes, and interactive AcroForm
 * fields for a single PDF page in one pass.
 */
export async function extractPdfPageContent(params: {
  pdfPage: {
    getViewport: (opts: { scale: number }) => { width: number; height: number };
    getTextContent: () => Promise<{ items: readonly unknown[]; styles?: Record<string, { fontFamily?: string }> }>;
    getOperatorList: () => Promise<{ fnArray: readonly number[] | Uint8Array | Int32Array; argsArray: readonly unknown[] }>;
  };
  pdfBytes: Uint8Array;
  pageNumber: number;
  ops?: Record<string, number>;
  sampledCanvas?: HTMLCanvasElement | null;
}): Promise<ExtractedPdfPageContent> {
  const { pdfPage, pdfBytes, pageNumber, ops, sampledCanvas } = params;
  const unscaled = pdfPage.getViewport({ scale: 1 });
  const pageWidthPt = unscaled.width;
  const pageHeightPt = unscaled.height;

  const [textContent, operatorList, formFields] = await Promise.all([
    pdfPage.getTextContent(),
    pdfPage.getOperatorList(),
    extractAcroFormFieldsForPage(pdfBytes, pageNumber),
  ]);

  let resolvedOps = ops;
  if (!resolvedOps) {
    try {
      const pdfjs = await import('pdfjs-dist');
      resolvedOps = (pdfjs.OPS ?? {}) as unknown as Record<string, number>;
    } catch {
      resolvedOps = {};
    }
  }

  const textBlocks = extractTextBlocksFromContent(
    textContent,
    pageNumber,
    pageHeightPt,
    pageWidthPt,
    sampledCanvas,
  );
  const imageBlocks = extractImageBlocksFromOperatorList(
    operatorList,
    resolvedOps,
    pageNumber,
    pageWidthPt,
    pageHeightPt,
    sampledCanvas,
  );

  return {
    pageNumber,
    pageWidthPt,
    pageHeightPt,
    textBlocks,
    imageBlocks,
    formFields,
  };
}
