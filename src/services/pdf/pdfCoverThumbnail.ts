import { useEffect, useState } from 'react';
import Dexie from 'dexie';
import { canvasRepository } from '@/repositories/CanvasRepository';
import { useAuthStore } from '@/stores/authStore';

export interface PdfCoverThumbnailState { status: 'idle' | 'loading' | 'ready' | 'error'; dataUrl: string | null; }
type Row = { pdfDataId: string; dataUrl: string; updatedAt: number };

let dbRef: Dexie | null | undefined;
const table = () => {
  if (dbRef === undefined) try { dbRef = typeof indexedDB === 'undefined' ? null : (d => (d.version(1).stores({ thumbnails: 'pdfDataId, updatedAt' }), d))(new Dexie('panvas-pdf-thumb-cache')); } catch { dbRef = null; }
  return dbRef?.table<Row, string>('thumbnails') ?? null;
};

const mem = new Map<string, string>(), inFlight = new Map<string, Promise<string | null>>(), queue: Array<() => void> = [];
let active = 0;

const getMem = (id: string) => { const v = mem.get(id); if (v !== undefined) { mem.delete(id); mem.set(id, v); } return v ?? null; };

export function computeThumbnailDimensions(w: number, h: number) {
  if (!(w > 0 && h > 0 && Number.isFinite(w + h))) return null;
  const s = Math.min(260 / w, 440 / h);
  return s > 0 && Number.isFinite(s) ? { scale: s, width: Math.max(1, Math.min(320, Math.round(w * s))), height: Math.max(1, Math.min(440, Math.round(h * s))) } : null;
}

async function renderPageOne(id: string): Promise<string | null> {
  if (typeof document === 'undefined') return null;
  const pdf = await canvasRepository.getPdf(useAuthStore.getState().user?.id ?? null, id).catch(() => undefined);
  if (!pdf?.data?.byteLength) return null;
  if (active >= 2) await new Promise<void>(r => queue.push(r));
  active += 1;
  let task: any = null, doc: any = null, page: any = null, canvas: HTMLCanvasElement | null = null;
  try {
    const pdfjs = await import('pdfjs-dist');
    // @ts-ignore Vite worker URL import
    if (typeof window !== 'undefined' && !pdfjs.GlobalWorkerOptions.workerSrc) try { const m = await import('pdfjs-dist/build/pdf.worker.min.mjs?url'); if (m?.default) pdfjs.GlobalWorkerOptions.workerSrc = m.default; } catch {}
    doc = await (task = pdfjs.getDocument({ data: new Uint8Array(pdf.data.slice(0)) })).promise;
    if (!doc || doc.numPages < 1) return null;
    page = await doc.getPage(1);
    const vp0 = page.getViewport({ scale: 1 }), dims = computeThumbnailDimensions(vp0.width, vp0.height);
    if (!dims) return null;
    canvas = document.createElement('canvas'); canvas.width = dims.width; canvas.height = dims.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, dims.width, dims.height);
    await page.render({ canvasContext: ctx, viewport: page.getViewport({ scale: dims.scale }) }).promise;
    for (const [m, q] of [['image/webp', 0.78], ['image/jpeg', 0.8]] as const) {
      try { const u = canvas.toDataURL(m, q); if (u?.startsWith(`data:${m}`)) return u; } catch {}
    }
    return null;
  } catch { return null; }
  finally {
    if (canvas) canvas.width = canvas.height = 0;
    try { page?.cleanup(); } catch {}
    try { await (doc ? doc.destroy() : task && !task.destroyed ? task.destroy() : null); } catch {}
    active = Math.max(0, active - 1); queue.shift()?.();
  }
}

export function getPdfCoverThumbnail(pdfDataId: string): Promise<string | null> {
  if (!pdfDataId) return Promise.resolve(null);
  const hit = getMem(pdfDataId);
  if (hit) return Promise.resolve(hit);
  let job = inFlight.get(pdfDataId);
  if (!job) {
    job = (async () => {
      const t = table(), row = await t?.get(pdfDataId).catch(() => undefined);
      const url = row?.dataUrl ?? await renderPageOne(pdfDataId);
      if (url) {
        mem.delete(pdfDataId);
        if (mem.size >= 40) mem.delete(mem.keys().next().value!);
        mem.set(pdfDataId, url);
        if (!row?.dataUrl) await t?.put({ pdfDataId, dataUrl: url, updatedAt: Date.now() }).catch(() => {});
      }
      return url;
    })().finally(() => { inFlight.delete(pdfDataId); });
    inFlight.set(pdfDataId, job);
  }
  return job;
}

export function usePdfCoverThumbnail(pdfDataId?: string, enabled = true): PdfCoverThumbnailState {
  const [state, setState] = useState<PdfCoverThumbnailState>(() => {
    if (!pdfDataId || !enabled) return { status: 'idle', dataUrl: null };
    const hit = getMem(pdfDataId);
    return hit ? { status: 'ready', dataUrl: hit } : { status: 'loading', dataUrl: null };
  });
  useEffect(() => {
    if (!pdfDataId || !enabled) return setState({ status: 'idle', dataUrl: null });
    const hit = getMem(pdfDataId);
    if (hit) return setState({ status: 'ready', dataUrl: hit });
    let off = false;
    setState({ status: 'loading', dataUrl: null });
    void getPdfCoverThumbnail(pdfDataId).then(dataUrl => !off && setState({ status: dataUrl ? 'ready' : 'error', dataUrl }), () => !off && setState({ status: 'error', dataUrl: null }));
    return () => { off = true; };
  }, [pdfDataId, enabled]);
  return state;
}

export async function evictPdfCoverThumbnail(pdfDataId: string): Promise<void> {
  if (!pdfDataId) return;
  mem.delete(pdfDataId); inFlight.delete(pdfDataId);
  await table()?.delete(pdfDataId).catch(() => {});
}
