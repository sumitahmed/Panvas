import type { PDFPageProxy } from 'pdfjs-dist';
import type { BoundingBox, ImageObject, PageProperties, Shape, Stroke, TextObject } from '../../components/notebook/engine/drawingTypes.ts';
import { DEFAULT_PAGE_LAYER_ID } from '../../components/notebook/engine/drawingTypes.ts';
import { imageAssetCache } from '../../components/notebook/engine/ImageAssetCache.ts';
import type { NotebookEngine } from '../../components/notebook/engine/NotebookEngine.ts';
import { pdfRotationMatrix, sourceRectToVisual, type pdfSurroundingGeometry } from '../../components/notebook/engine/pdfCoordinates.ts';
import { compareZOrder } from '../../components/notebook/engine/zOrder.ts';
import { isDocumentBody } from '../../components/notebook/documentFlowGeometry.ts';
import {
  getStickyNoteColor,
  getStickyNoteOpacity,
  getStickyNoteShape,
  getStickyPaper,
  hexToRgba,
  isStickyNote,
} from '../../components/notebook/stickyNotes.ts';
import { resolvePageTemplateRenderModel } from '../../lib/pageProperties.ts';
import { FULL_DARK_PDF_FILTER, fullDarkSurfaceColor, isBrightDocumentCanvas } from '../../lib/fullDarkView.ts';
import type { PdfPageRotation } from '../../types/notebook.ts';

export const MAX_SNAPSHOT_CANVAS_PIXELS = 16_777_216;
export const SELECTION_SNAPSHOT_PADDING = 16;

export interface PdfSnapshotContext {
  pdfPage?: PDFPageProxy | null;
  geometry: ReturnType<typeof pdfSurroundingGeometry>;
  rotation: PdfPageRotation;
  includePdfRaster?: boolean;
}

export interface PageSnapshotOptions {
  pageElement: HTMLElement | null;
  engine: NotebookEngine;
  properties: PageProperties;
  mode: 'page' | 'selection';
  maxScale?: number;
  pdf?: PdfSnapshotContext;
}

let lastSig = '';
export const clearLastCopiedPngSignature = () => { lastSig = ''; };

async function pngSig(b: Blob) {
  const u = new Uint8Array(await (b.slice ? b.slice(0, 1024) : b).arrayBuffer());
  let h = b.size;
  for (let i = 0; i < u.length; i++) h = Math.imul(h ^ u[i], 16777619);
  return `${b.size}:${h >>> 0}`;
}

export async function matchesLastCopiedPng(b: Blob): Promise<boolean> {
  return Boolean(lastSig && lastSig.startsWith(`${b.size}:`) && (await pngSig(b).catch(() => '')) === lastSig);
}

export function resolveSnapshotScaleAndSize(lw: number, lh: number, maxScale = 2) {
  const sw = Math.max(1, Math.ceil(lw)), sh = Math.max(1, Math.ceil(lh));
  const s = Math.max(0.1, Math.min(maxScale > 0 ? maxScale : 2, 8192 / sw, 8192 / sh, Math.sqrt(MAX_SNAPSHOT_CANVAS_PIXELS / (sw * sh))));
  const k = Math.min(1, Math.sqrt(MAX_SNAPSHOT_CANVAS_PIXELS / Math.max(1, Math.floor(sw * s) * Math.floor(sh * s))));
  return { width: Math.max(1, Math.floor(sw * s * k)), height: Math.max(1, Math.floor(sh * s * k)), scale: s };
}

export function computeSelectionSnapshotBounds(
  engine: NotebookEngine, padding = SELECTION_SNAPSHOT_PADDING, pageEl: HTMLElement | null = null, ox = 0, oy = 0,
): BoundingBox | null {
  const b = engine.selection.getSelectionSnapshotBounds(pageEl);
  if (!b) return null;
  const p = Math.max(0, padding);
  return { x: b.x + ox - p, y: b.y + oy - p, width: b.width + p * 2, height: b.height + p * 2 };
}

interface TextRun {
  text: string;
  bold?: boolean;
  italic?: boolean;
  color?: string;
}

interface TextParagraph {
  runs: TextRun[];
  headingLevel?: number;
  prefix?: string;
}

function collectNodeRuns(node: any, marks: { bold?: boolean; italic?: boolean; color?: string }, out: TextRun[]): void {
  if (!node || typeof node !== 'object') return;
  if (node.type === 'hardBreak') {
    out.push({ text: '\n', ...marks });
    return;
  }
  if (node.type === 'inlineMath' || node.type === 'blockMath') {
    const latex = typeof node.attrs?.latex === 'string' ? node.attrs.latex : '';
    if (latex) out.push({ text: latex, italic: true, color: marks.color });
    return;
  }
  if (node.type === 'text' && typeof node.text === 'string') {
    const nextMarks = { ...marks };
    if (Array.isArray(node.marks)) {
      for (const mark of node.marks) {
        if (mark?.type === 'bold') nextMarks.bold = true;
        else if (mark?.type === 'italic') nextMarks.italic = true;
        else if (mark?.type === 'textStyle' && typeof mark?.attrs?.color === 'string') {
          nextMarks.color = mark.attrs.color;
        }
      }
    }
    out.push({ text: node.text, ...nextMarks });
    return;
  }
  if (Array.isArray(node.content)) {
    for (const child of node.content) collectNodeRuns(child, marks, out);
  }
}

function extractParagraphs(content: any): TextParagraph[] {
  const paragraphs: TextParagraph[] = [];
  if (!content || typeof content !== 'object') return paragraphs;

  const visitBlock = (node: any, prefix = '') => {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'paragraph' || node.type === 'heading' || node.type === 'codeBlock') {
      const runs: TextRun[] = [];
      collectNodeRuns(node, {}, runs);
      paragraphs.push({
        runs,
        headingLevel: node.type === 'heading' ? Number(node.attrs?.level ?? 2) : undefined,
        prefix: prefix || undefined,
      });
      return;
    }
    if (node.type === 'blockMath') {
      const latex = typeof node.attrs?.latex === 'string' ? node.attrs.latex : '';
      paragraphs.push({ runs: latex ? [{ text: latex, italic: true }] : [] });
      return;
    }
    if (node.type === 'bulletList' && Array.isArray(node.content)) {
      for (const item of node.content) {
        const blocks = Array.isArray(item?.content) ? item.content : [];
        blocks.forEach((b: any, idx: number) => visitBlock(b, idx === 0 ? '• ' : '  '));
      }
      return;
    }
    if (node.type === 'orderedList' && Array.isArray(node.content)) {
      node.content.forEach((item: any, itemIdx: number) => {
        const blocks = Array.isArray(item?.content) ? item.content : [];
        blocks.forEach((b: any, idx: number) => visitBlock(b, idx === 0 ? `${itemIdx + 1}. ` : '   '));
      });
      return;
    }
    if (Array.isArray(node.content)) {
      for (const child of node.content) visitBlock(child, prefix);
    }
  };

  visitBlock(content);
  return paragraphs;
}

function traceRoundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function traceStickyShape(
  ctx: CanvasRenderingContext2D,
  shape: ReturnType<typeof getStickyNoteShape>,
  w: number,
  h: number,
): void {
  if (shape === 'star') {
    const pts: Array<[number, number]> = [
      [50, 0], [63, 38], [100, 38], [69, 59], [82, 100],
      [50, 75], [18, 100], [31, 59], [0, 38], [37, 38],
    ];
    ctx.beginPath();
    pts.forEach(([px, py], i) => {
      const sx = (px / 100) * w;
      const sy = (py / 100) * h;
      if (i === 0) ctx.moveTo(sx, sy);
      else ctx.lineTo(sx, sy);
    });
    ctx.closePath();
    return;
  }
  if (shape === 'circle' || shape === 'oval') {
    ctx.beginPath();
    ctx.ellipse(w / 2, h / 2, Math.max(1, w / 2), Math.max(1, h / 2), 0, 0, Math.PI * 2);
    ctx.closePath();
    return;
  }
  if (shape === 'square' || shape === 'rectangle') {
    ctx.beginPath();
    ctx.rect(0, 0, w, h);
    ctx.closePath();
    return;
  }
  traceRoundedRect(ctx, 0, 0, w, h, 12);
}

function renderTextObjectOnCanvas(ctx: CanvasRenderingContext2D, obj: TextObject, isDarkView: boolean): void {
  const sticky = isStickyNote(obj);
  const w = Math.max(24, obj.width || (sticky ? 220 : 200));
  const h = Math.max(24, obj.height || (sticky ? 180 : 64));
  const rotation = ((obj.rotation ?? 0) * Math.PI) / 180;

  ctx.save();
  ctx.translate(obj.x + w / 2, obj.y + h / 2);
  if (rotation) ctx.rotate(rotation);
  ctx.translate(-w / 2, -h / 2);

  let padLeft = 6;
  let padRight = 6;
  let padTop = 6;
  let padBottom = 6;

  if (sticky) {
    const color = getStickyNoteColor(obj);
    const opacity = getStickyNoteOpacity(obj);
    const shape = getStickyNoteShape(obj);
    const paper = getStickyPaper(obj);
    const fillRgba = hexToRgba(isDarkView ? fullDarkSurfaceColor(color, true) : color, opacity);

    // Paint sticky shadow and shape fill
    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.16)';
    ctx.shadowBlur = 10;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 4;
    traceStickyShape(ctx, shape, w, h);
    ctx.fillStyle = fillRgba;
    ctx.fill();
    ctx.restore();

    if (paper === 'lined' || paper === 'grid') {
      ctx.save();
      traceStickyShape(ctx, shape, w, h);
      ctx.clip();
      const spacing = 24;
      ctx.strokeStyle = `rgba(40,45,50,${0.14 * opacity})`;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let y = spacing; y < h; y += spacing) {
        ctx.moveTo(0, y - 0.5);
        ctx.lineTo(w, y - 0.5);
      }
      if (paper === 'grid') {
        for (let x = spacing; x < w; x += spacing) {
          ctx.moveTo(x - 0.5, 0);
          ctx.lineTo(x - 0.5, h);
        }
      }
      ctx.stroke();
      ctx.restore();
    }

    if (shape === 'star') {
      padLeft = w * 0.24;
      padRight = w * 0.24;
      padTop = h * 0.34;
      padBottom = h * 0.2;
    } else if (shape === 'circle' || shape === 'oval') {
      padLeft = w * 0.18;
      padRight = w * 0.18;
      padTop = h * 0.2;
      padBottom = h * 0.2;
    } else {
      padLeft = 16;
      padRight = 16;
      padTop = 14;
      padBottom = 14;
    }
  } else if (/^#[0-9a-f]{6}$/i.test(String(obj.metadata?.elementBackground ?? ''))) {
    ctx.fillStyle = String(obj.metadata?.elementBackground);
    ctx.fillRect(0, 0, w, h);
  }

  // Render rich-text paragraphs wrapped cleanly inside the box bounds
  if (typeof ctx.fillText === 'function' && typeof ctx.measureText === 'function') {
    const paragraphs = extractParagraphs(obj.content);
    const maxTextWidth = Math.max(16, w - padLeft - padRight);
    const baseColor = isDarkView && !sticky ? '#f3f4f6' : '#1f2937';
    const baseSize = typeof obj.metadata?.fontSize === 'number' && Number.isFinite(obj.metadata.fontSize) ? obj.metadata.fontSize : 14;
    const fontFamily = obj.fontFamily || 'Inter, sans-serif';
    ctx.textBaseline = 'top';
    let cursorY = padTop;

    for (const para of paragraphs) {
      const fontSize = para.headingLevel === 1 ? baseSize * 1.45 : para.headingLevel === 2 ? baseSize * 1.25 : para.headingLevel ? baseSize * 1.1 : baseSize;
      const lineHeight = Math.ceil(fontSize * 1.4);
      const isHeading = Boolean(para.headingLevel);
      const runs = para.prefix ? [{ text: para.prefix, bold: isHeading }, ...para.runs] : para.runs;
      const rawText = runs.map(r => r.text).join('');
      if (!rawText) {
        cursorY += lineHeight * 0.7;
        continue;
      }

      // Build word-wrapped lines preserving explicit newlines
      const explicitLines = rawText.split('\n');
      const defaultColor = runs.find(r => r.color)?.color || (typeof obj.metadata?.color === 'string' && !sticky ? obj.metadata.color : '') || baseColor;
      const hasBold = isHeading || runs.some(r => r.bold);
      const hasItalic = runs.every(r => r.italic || !r.text.trim()) && runs.some(r => r.italic);
      ctx.font = `${hasItalic ? 'italic ' : ''}${hasBold ? '600 ' : ''}${fontSize}px ${fontFamily}`;
      ctx.fillStyle = defaultColor;

      for (const explicitLine of explicitLines) {
        const words = explicitLine.split(/(\s+)/);
        let current = '';
        for (const token of words) {
          const candidate = current + token;
          if (current && ctx.measureText(candidate).width > maxTextWidth) {
            if (cursorY + lineHeight <= h - padBottom + lineHeight) {
              ctx.fillText(current.trimEnd(), padLeft, cursorY, maxTextWidth);
            }
            cursorY += lineHeight;
            current = token.trimStart();
          } else {
            current = candidate;
          }
        }
        if (current) {
          if (cursorY + lineHeight <= h - padBottom + lineHeight) {
            ctx.fillText(current.trimEnd(), padLeft, cursorY, maxTextWidth);
          }
          cursorY += lineHeight;
        }
      }
      cursorY += Math.round(fontSize * 0.25);
      if (sticky && cursorY > h - padBottom) break;
    }
  }

  ctx.restore();
}

export async function renderNotebookVisualPngBlob(opts: PageSnapshotOptions): Promise<Blob | null> {
  if (typeof document === 'undefined') return null;
  const { pageElement: el, engine, properties, mode, maxScale = 2, pdf } = opts;

  if (pdf) {
    const geom = pdf.geometry;
    const rawSelBounds = mode === 'selection'
      ? computeSelectionSnapshotBounds(engine, SELECTION_SNAPSHOT_PADDING, el, 0, 0)
      : null;
    if (mode === 'selection' && !rawSelBounds) return null;
    const visualBounds: BoundingBox = mode === 'page'
      ? { x: 0, y: 0, width: geom.visual.width, height: geom.visual.height }
      : sourceRectToVisual(
          {
            x: rawSelBounds!.x + geom.offset.x,
            y: rawSelBounds!.y + geom.offset.y,
            width: rawSelBounds!.width,
            height: rawSelBounds!.height,
          },
          geom.sheet,
          pdf.rotation,
        );
    if (visualBounds.width <= 0 || visualBounds.height <= 0) return null;

    const { width: pw, height: ph, scale } = resolveSnapshotScaleAndSize(visualBounds.width, visualBounds.height, maxScale);
    const canvas = document.createElement('canvas');
    canvas.width = pw;
    canvas.height = ph;
    let tempPdfCanvas: HTMLCanvasElement | null = null;
    try {
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      const isDarkView = Boolean(
        document.documentElement?.classList?.contains('dark')
        && (el?.closest?.('.panvas-full-dark-view') || document.documentElement.classList.contains('full-dark-view')),
      );

      if (mode === 'page') {
        ctx.fillStyle = isDarkView ? fullDarkSurfaceColor('#ffffff') : '#ffffff';
        ctx.fillRect(0, 0, pw, ph);
      }

      const sel = engine.selection.getSelectedElements();
      const selIds = new Set(sel.map(e => e.id));
      const layers = engine.layers.getLayers();
      const visibleLayerIds = new Set(layers.filter(l => l.visible).map(l => l.id));

      const targetImages = engine.images.getImages().filter(im =>
        visibleLayerIds.has(im.layerId ?? DEFAULT_PAGE_LAYER_ID) && (mode === 'page' || selIds.has(im.id)),
      );
      if (targetImages.length > 0) {
        await Promise.all(
          targetImages.map(im => imageAssetCache.ensureOriginalLoaded(im.fileId).catch(() => null)),
        );
      }

      if (mode === 'page' && pdf.includePdfRaster !== false) {
        let drewPdf = false;
        if (pdf.pdfPage) {
          try {
            const effRot = (((pdf.pdfPage.rotate ?? 0) + pdf.rotation) % 360 + 360) % 360;
            const vp = pdf.pdfPage.getViewport({ scale, rotation: effRot });
            tempPdfCanvas = document.createElement('canvas');
            tempPdfCanvas.width = Math.max(1, Math.floor(vp.width));
            tempPdfCanvas.height = Math.max(1, Math.floor(vp.height));
            const pdfCtx = tempPdfCanvas.getContext('2d');
            if (pdfCtx) {
              pdfCtx.fillStyle = '#ffffff';
              pdfCtx.fillRect(0, 0, tempPdfCanvas.width, tempPdfCanvas.height);
              await pdf.pdfPage.render({ canvasContext: pdfCtx, viewport: vp }).promise;
              const applyDark = isDarkView && isBrightDocumentCanvas(tempPdfCanvas);
              ctx.save();
              if (applyDark && 'filter' in ctx) ctx.filter = FULL_DARK_PDF_FILTER;
              ctx.drawImage(
                tempPdfCanvas,
                geom.pdf.x * scale,
                geom.pdf.y * scale,
                geom.pdf.width * scale,
                geom.pdf.height * scale,
              );
              ctx.restore();
              drewPdf = true;
            }
          } catch {
            // Fall back to mounted DOM PDF raster canvas below
          }
        }
        if (!drewPdf && el) {
          const domPdf = el.querySelector<HTMLCanvasElement>('canvas[data-pdf-raster]');
          if (domPdf && domPdf.width > 0 && domPdf.height > 0) {
            const alreadyDarkBaked = domPdf.dataset.darkBaked === 'true';
            const applyDark = isDarkView && !alreadyDarkBaked && domPdf.dataset.brightDocument === 'true';
            ctx.save();
            if (applyDark && 'filter' in ctx) ctx.filter = FULL_DARK_PDF_FILTER;
            ctx.drawImage(
              domPdf,
              geom.pdf.x * scale,
              geom.pdf.y * scale,
              geom.pdf.width * scale,
              geom.pdf.height * scale,
            );
            ctx.restore();
          }
        }
      }

      ctx.save();
      ctx.setTransform(scale, 0, 0, scale, -visualBounds.x * scale, -visualBounds.y * scale);
      const matrix = pdfRotationMatrix(pdf.rotation, geom.sheet);
      ctx.transform(matrix[0], matrix[1], matrix[2], matrix[3], matrix[4], matrix[5]);
      ctx.translate(geom.offset.x, geom.offset.y);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';

      const include = (obj: { id: string; layerId?: string }, lid: string) =>
        (obj.layerId ?? DEFAULT_PAGE_LAYER_ID) === lid && (mode === 'page' || selIds.has(obj.id));

      type DrawEntry = { obj: ImageObject | Stroke | Shape | TextObject; idx: number };
      const allImages = engine.images.getImages();
      const allStrokes = engine.drawing.getStrokes();
      const allShapes = engine.shapes.getShapes();
      const allTexts = engine.texts.getTexts().filter(t => !isDocumentBody(t));

      for (const l of layers) {
        if (!l.visible) continue;
        const entries: DrawEntry[] = [];
        let idx = 0;
        for (const im of allImages) if (include(im, l.id)) entries.push({ obj: im, idx: idx++ });
        for (const s of allStrokes) if (include(s, l.id)) entries.push({ obj: s, idx: idx++ });
        for (const sh of allShapes) if (include(sh, l.id)) entries.push({ obj: sh, idx: idx++ });
        for (const t of allTexts) if (include(t, l.id)) entries.push({ obj: t, idx: idx++ });
        entries.sort((a, bItem) => compareZOrder(a.obj, bItem.obj, a.idx, bItem.idx));

        for (const { obj } of entries) {
          if (obj.type === 'image') engine.images.renderImage(ctx, obj);
          else if (obj.type === 'stroke') engine.drawing.renderStroke(ctx, obj);
          else if (obj.type === 'shape') engine.shapes.renderShape(ctx, obj);
          else renderTextObjectOnCanvas(ctx, obj, isDarkView);
        }
      }
      ctx.restore();

      return await new Promise<Blob | null>(res => {
        try {
          if (typeof canvas.toBlob === 'function') canvas.toBlob(x => res(x), 'image/png');
          else res(null);
        } catch {
          res(null);
        }
      });
    } catch {
      return null;
    } finally {
      canvas.width = canvas.height = 0;
      if (tempPdfCanvas) tempPdfCanvas.width = tempPdfCanvas.height = 0;
    }
  }

  const m = resolvePageTemplateRenderModel(properties);
  const b = mode === 'page'
    ? { x: 0, y: 0, width: m.width, height: m.height }
    : computeSelectionSnapshotBounds(engine, SELECTION_SNAPSHOT_PADDING, el, m.source.left, m.source.top);
  if (!b || b.width <= 0 || b.height <= 0) return null;

  const { width: pw, height: ph, scale } = resolveSnapshotScaleAndSize(b.width, b.height, maxScale);
  const canvas = document.createElement('canvas');
  canvas.width = pw;
  canvas.height = ph;
  const urls: string[] = [];
  try {
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    const isDarkView = Boolean(
      document.documentElement?.classList?.contains('dark') && el?.closest?.('.panvas-full-dark-view'),
    );
    ctx.fillStyle = isDarkView ? fullDarkSurfaceColor(m.paperColor) : m.paperColor;
    ctx.fillRect(0, 0, pw, ph);

    const sel = engine.selection.getSelectedElements();
    const selIds = new Set(sel.map(e => e.id));
    const layers = engine.layers.getLayers();
    const visibleLayerIds = new Set(layers.filter(l => l.visible).map(l => l.id));

    // Pre-decode full-resolution originals for every included image so pasted
    // screenshots are crisp and never omitted during snapshot export.
    const targetImages = engine.images.getImages().filter(im =>
      visibleLayerIds.has(im.layerId ?? DEFAULT_PAGE_LAYER_ID) && (mode === 'page' || selIds.has(im.id)),
    );
    if (targetImages.length > 0) {
      await Promise.all(
        targetImages.map(im => imageAssetCache.ensureOriginalLoaded(im.fileId).catch(() => null)),
      );
    }

    const drawSvg = async (svg: string) => {
      if (typeof URL?.createObjectURL !== 'function' || typeof Image === 'undefined') return false;
      const u = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }));
      urls.push(u);
      const im = await new Promise<HTMLImageElement | null>(res => {
        const i = new Image();
        i.onload = () => res(i);
        i.onerror = () => res(null);
        i.src = u;
      });
      if (im) ctx.drawImage(im, -b.x * scale, -b.y * scale, m.width * scale, m.height * scale);
      return !!im;
    };

    if (mode === 'page' && el && typeof XMLSerializer !== 'undefined') {
      const xs = new XMLSerializer();
      const svgEl = el.querySelector('svg.panvas-colored-content');
      if (svgEl) {
        try {
          const c = svgEl.cloneNode(true) as SVGSVGElement;
          c.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
          c.setAttribute('width', `${m.width}`);
          c.setAttribute('height', `${m.height}`);
          if (!c.getAttribute('viewBox')) c.setAttribute('viewBox', `0 0 ${m.width} ${m.height}`);
          await drawSvg(xs.serializeToString(c));
        } catch { /* ignore SVG template serialize error */ }
      }

      const pdf = el.querySelector<HTMLCanvasElement>('canvas[data-committed-page-id]');
      if (pdf?.width && pdf.height) ctx.drawImage(pdf, 0, 0, m.width * scale, m.height * scale);

      // Render Document Flow body and template fields underneath freeform layers
      const docNodes = [...el.querySelectorAll<HTMLElement>('.panvas-template-field-editor,[data-document-body]')];
      if (docNodes.length > 0) {
        try {
          const wrap = document.createElement('div');
          const pr = el.getBoundingClientRect();
          const sx = pr.width > 0 ? m.width / pr.width : 1;
          const sy = pr.height > 0 ? m.height / pr.height : 1;
          wrap.style.cssText = `position:relative;width:${m.width}px;height:${m.height}px;overflow:hidden`;
          for (const n of docNodes) {
            const c = n.cloneNode(true) as HTMLElement;
            const r = n.getBoundingClientRect();
            c.querySelectorAll('img').forEach(i => !(i.getAttribute('src') || '').startsWith('data:') && i.remove());
            if (pr.width > 0 && r.width > 0) {
              c.style.cssText += `;position:absolute;left:${(r.left - pr.left) * sx}px;top:${(r.top - pr.top) * sy}px;width:${r.width * sx}px;margin:0;transform:none`;
            }
            wrap.appendChild(c);
          }
          await drawSvg(
            `<svg xmlns="http://www.w3.org/2000/svg" width="${m.width}" height="${m.height}"><foreignObject width="100%" height="100%"><div xmlns="http://www.w3.org/1999/xhtml">${xs.serializeToString(wrap)}</div></foreignObject></svg>`,
          );
        } catch { /* ignore optional doc-body foreignObject failure */ }
      }
    }

    ctx.save();
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.translate(m.source.left - b.x, m.source.top - b.y);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    const include = (obj: { id: string; layerId?: string }, lid: string) =>
      (obj.layerId ?? DEFAULT_PAGE_LAYER_ID) === lid && (mode === 'page' || selIds.has(obj.id));

    type DrawEntry = { obj: ImageObject | Stroke | Shape | TextObject; idx: number };
    const allImages = engine.images.getImages();
    const allStrokes = engine.drawing.getStrokes();
    const allShapes = engine.shapes.getShapes();
    const allTexts = engine.texts.getTexts().filter(t => !isDocumentBody(t));

    for (const l of layers) {
      if (!l.visible) continue;
      const entries: DrawEntry[] = [];
      let idx = 0;
      for (const im of allImages) if (include(im, l.id)) entries.push({ obj: im, idx: idx++ });
      for (const s of allStrokes) if (include(s, l.id)) entries.push({ obj: s, idx: idx++ });
      for (const sh of allShapes) if (include(sh, l.id)) entries.push({ obj: sh, idx: idx++ });
      for (const t of allTexts) if (include(t, l.id)) entries.push({ obj: t, idx: idx++ });
      entries.sort((a, bItem) => compareZOrder(a.obj, bItem.obj, a.idx, bItem.idx));

      for (const { obj } of entries) {
        if (obj.type === 'image') engine.images.renderImage(ctx, obj);
        else if (obj.type === 'stroke') engine.drawing.renderStroke(ctx, obj);
        else if (obj.type === 'shape') engine.shapes.renderShape(ctx, obj);
        else renderTextObjectOnCanvas(ctx, obj, isDarkView);
      }
    }
    ctx.restore();

    return await new Promise<Blob | null>(res => {
      try {
        if (typeof canvas.toBlob === 'function') {
          canvas.toBlob(x => res(x), 'image/png');
        } else {
          res(null);
        }
      } catch {
        res(null);
      }
    });
  } catch {
    return null;
  } finally {
    canvas.width = canvas.height = 0;
    urls.forEach(u => {
      try { URL.revokeObjectURL(u); } catch { /* ignore */ }
    });
  }
}

/**
 * Copies the page or selection as an OS-level `image/png` clipboard item.
 * - Electron Desktop: writes PNG bytes through the sender-checked native IPC
 *   `window.panvas.clipboard.writeImage` so context menu close / user-gesture
 *   expiry never causes silent failures.
 * - Web Browser: calls `navigator.clipboard.write([new ClipboardItem({ 'image/png': blobPromise })])`
 *   SYNCHRONOUSLY inside the user gesture before any `await`, so transient user activation
 *   never expires in Chromium / Safari.
 */
export function copyNotebookVisualAsPng(opts: PageSnapshotOptions): Promise<boolean> {
  if (typeof document === 'undefined') return Promise.resolve(false);

  let bounds: BoundingBox | null;
  if (opts.pdf) {
    bounds = opts.mode === 'page'
      ? { x: 0, y: 0, width: opts.pdf.geometry.visual.width, height: opts.pdf.geometry.visual.height }
      : computeSelectionSnapshotBounds(opts.engine, SELECTION_SNAPSHOT_PADDING, opts.pageElement, 0, 0);
  } else {
    const m = resolvePageTemplateRenderModel(opts.properties);
    bounds = opts.mode === 'page'
      ? { x: 0, y: 0, width: m.width, height: m.height }
      : computeSelectionSnapshotBounds(opts.engine, SELECTION_SNAPSHOT_PADDING, opts.pageElement, m.source.left, m.source.top);
  }
  if (!bounds || bounds.width <= 0 || bounds.height <= 0) return Promise.resolve(false);

  const trackSig = opts.mode === 'selection' || opts.engine.selection.getSelectedElements().length > 0;
  const nativeWriteImage = typeof window !== 'undefined' ? window.panvas?.clipboard?.writeImage : undefined;

  if (typeof nativeWriteImage === 'function') {
    return (async () => {
      try {
        const blob = await renderNotebookVisualPngBlob(opts);
        if (!blob) return false;
        const buf = await blob.arrayBuffer();
        const ok = await nativeWriteImage(buf);
        if (ok) {
          lastSig = trackSig ? await pngSig(blob) : '';
          return true;
        }
        return false;
      } catch {
        return false;
      }
    })();
  }

  const Clip = globalThis.ClipboardItem;
  const clip = navigator?.clipboard;
  if (!Clip || typeof clip?.write !== 'function') return Promise.resolve(false);

  let renderedBlob: Blob | null = null;

  const pngBlobPromise = renderNotebookVisualPngBlob(opts).then(blob => {
    if (!blob) throw new Error('PNG snapshot render failed');
    renderedBlob = blob;
    return blob;
  });

  // Prevent unhandled rejection if clipboard write fails synchronously
  pngBlobPromise.catch(() => {});

  let syncWritePromise: Promise<void> | null = null;
  try {
    // CRITICAL: Synchronous call inside user gesture — zero awaits before clip.write()
    const item = new Clip({ 'image/png': pngBlobPromise });
    syncWritePromise = clip.write([item]);
  } catch {
    syncWritePromise = null;
  }

  return (async () => {
    if (syncWritePromise) {
      try {
        await syncWritePromise;
        const blob = renderedBlob ?? (await pngBlobPromise);
        lastSig = trackSig ? await pngSig(blob) : '';
        return true;
      } catch {
        // Fall through to resolved-Blob write for environments whose ClipboardItem does not accept Promise<Blob>
      }
    }

    try {
      const blob = renderedBlob ?? (await pngBlobPromise);
      await clip.write([new Clip({ 'image/png': blob })]);
      lastSig = trackSig ? await pngSig(blob) : '';
      return true;
    } catch {
      return false;
    }
  })();
}
