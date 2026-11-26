import type { BoundingBox, PageProperties } from '../../components/notebook/engine/drawingTypes.ts';
import { DEFAULT_PAGE_LAYER_ID } from '../../components/notebook/engine/drawingTypes.ts';
import type { NotebookEngine } from '../../components/notebook/engine/NotebookEngine.ts';
import { resolvePageTemplateRenderModel } from '../../lib/pageProperties.ts';
import { fullDarkSurfaceColor } from '../../lib/fullDarkView.ts';

export const MAX_SNAPSHOT_CANVAS_PIXELS = 16_777_216;
export const SELECTION_SNAPSHOT_PADDING = 16;

export interface PageSnapshotOptions {
  pageElement: HTMLElement | null;
  engine: NotebookEngine;
  properties: PageProperties;
  mode: 'page' | 'selection';
  maxScale?: number;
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

export async function renderNotebookVisualPngBlob(opts: PageSnapshotOptions): Promise<Blob | null> {
  if (typeof document === 'undefined') return null;
  const { pageElement: el, engine, properties, mode, maxScale = 2 } = opts;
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
    ctx.fillStyle = document.documentElement?.classList?.contains('dark') && el?.closest?.('.panvas-full-dark-view')
      ? fullDarkSurfaceColor(m.paperColor)
      : m.paperColor;
    ctx.fillRect(0, 0, pw, ph);

    const sel = engine.selection.getSelectedElements();
    const selIds = new Set(sel.map(e => e.id));
    const selTxt = new Set(sel.filter(e => e.type === 'text').map(e => e.id));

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

    let domOk = false;
    if (el && typeof XMLSerializer !== 'undefined') {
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

      const nodes = [...el.querySelectorAll<HTMLElement>(
        mode === 'page' ? '.panvas-template-field-editor,[data-document-body],[data-text-object-id]' : '[data-text-object-id]',
      )].filter(n => mode === 'page' || selTxt.has(n.dataset.textObjectId || ''));

      if (!nodes.length) {
        domOk = true;
      } else {
        try {
          const wrap = document.createElement('div');
          const pr = el.getBoundingClientRect();
          const sx = pr.width > 0 ? m.width / pr.width : 1;
          const sy = pr.height > 0 ? m.height / pr.height : 1;
          wrap.style.cssText = `position:relative;width:${m.width}px;height:${m.height}px;overflow:hidden`;
          for (const n of nodes) {
            const c = n.cloneNode(true) as HTMLElement;
            const r = n.getBoundingClientRect();
            c.querySelectorAll('img').forEach(i => !(i.getAttribute('src') || '').startsWith('data:') && i.remove());
            if (pr.width > 0 && r.width > 0) {
              c.style.cssText += `;position:absolute;left:${(r.left - pr.left) * sx}px;top:${(r.top - pr.top) * sy}px;width:${r.width * sx}px;margin:0;transform:none`;
            }
            wrap.appendChild(c);
          }
          let css = '';
          for (const s of document.styleSheets || []) {
            try {
              for (const r of s.cssRules || []) {
                if (!/^@font-face|url\(['"]?https?:/i.test(r.cssText)) css += r.cssText;
              }
            } catch { /* ignore cross-origin stylesheet */ }
          }
          domOk = await drawSvg(
            `<svg xmlns="http://www.w3.org/2000/svg" width="${m.width}" height="${m.height}"><foreignObject width="100%" height="100%"><div xmlns="http://www.w3.org/1999/xhtml"><style>${css}</style>${xs.serializeToString(wrap)}</div></foreignObject></svg>`,
          );
        } catch { /* fallback to canvas text below */ }
      }
    }

    if (mode === 'page' && el) {
      const pdf = el.querySelector<HTMLCanvasElement>('canvas[data-committed-page-id]');
      if (pdf?.width && pdf.height) ctx.drawImage(pdf, 0, 0, m.width * scale, m.height * scale);
    }

    ctx.save();
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.translate(m.source.left - b.x, m.source.top - b.y);
    if (!domOk) {
      const txt = (n: any): string => n?.attrs?.latex ?? n?.text ?? n?.content?.map(txt).join(' ') ?? '';
      ctx.fillStyle = '#1f2937';
      ctx.font = '14px Inter, sans-serif';
      ctx.textBaseline = 'top';
      for (const t of engine.texts.getTexts()) {
        if (engine.layers.isVisible(t.layerId) && (mode === 'page' || selTxt.has(t.id))) {
          const s = txt(t.content).trim();
          if (s) ctx.fillText(s, t.x + 8, t.y + 8, Math.max(24, (t.width || 200) - 16));
        }
      }
    }
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    const vis = <T extends { id: string; layerId?: string }>(a: readonly T[], lid: string) =>
      a.filter(i => (i.layerId ?? DEFAULT_PAGE_LAYER_ID) === lid && (mode === 'page' || selIds.has(i.id)));
    for (const l of engine.layers.getLayers()) {
      if (!l.visible) continue;
      vis(engine.images.getImages(), l.id).forEach(im => engine.images.renderImage(ctx, im));
      vis(engine.drawing.getStrokes(), l.id).forEach(s => engine.drawing.renderStroke(ctx, s));
      vis(engine.shapes.getShapes(), l.id).forEach(sh => engine.shapes.renderShape(ctx, sh));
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
 * Calls `navigator.clipboard.write([new ClipboardItem({ 'image/png': blobPromise })])`
 * SYNCHRONOUSLY inside the user gesture before any `await`, so transient user activation
 * never expires in Chromium / Safari / Electron.
 */
export function copyNotebookVisualAsPng(opts: PageSnapshotOptions): Promise<boolean> {
  if (typeof document === 'undefined') return Promise.resolve(false);
  const Clip = globalThis.ClipboardItem;
  const clip = navigator?.clipboard;
  if (!Clip || typeof clip?.write !== 'function') return Promise.resolve(false);

  const m = resolvePageTemplateRenderModel(opts.properties);
  const bounds = opts.mode === 'page'
    ? { x: 0, y: 0, width: m.width, height: m.height }
    : computeSelectionSnapshotBounds(opts.engine, SELECTION_SNAPSHOT_PADDING, opts.pageElement, m.source.left, m.source.top);
  if (!bounds || bounds.width <= 0 || bounds.height <= 0) return Promise.resolve(false);

  const trackSig = opts.mode === 'selection' || opts.engine.selection.getSelectedElements().length > 0;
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
