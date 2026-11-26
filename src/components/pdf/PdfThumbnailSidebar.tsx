import React, { useState, useEffect, useRef } from 'react';
import { Bookmark, ChevronDown, ChevronUp, Download, ListFilter, PanelLeftClose, PanelLeftOpen, RotateCcw, RotateCw } from 'lucide-react';
import type { PdfPageRotation } from '@/types/notebook';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { NotebookEngine } from '@/components/notebook/engine/NotebookEngine';
import { useBookmarkStore } from '@/stores/bookmarkStore';
import { isPdfCancel } from './PdfPageRenderer';

interface Props {
  pdfDocument: PDFDocumentProxy | null; numPages: number; currentPage: number; onPageChange: (page: number) => void;
  isSidebarOpen: boolean; setIsSidebarOpen: React.Dispatch<React.SetStateAction<boolean>>; engine: NotebookEngine;
  documentId?: string; pageOrder?: number[]; rotations?: Record<number, PdfPageRotation>;
  onRotatePage?: (p: number, d: 1 | -1) => void; onExtractPage?: (p: number) => void; onMovePage?: (a: number, b: number) => void;
}

export function PdfThumbnailSidebar({ pdfDocument, numPages, currentPage, onPageChange, isSidebarOpen, setIsSidebarOpen, documentId, pageOrder, rotations = {}, onRotatePage, onExtractPage, onMovePage }: Props) {
  const [tab, setTab] = useState<'Thumbnails' | 'Outline'>('Thumbnails');
  const [bmOnly, setBmOnly] = useState(false);
  const [outline, setOutline] = useState<any[] | null>(null);
  const refs = useRef(new Map<number, HTMLDivElement>());
  const scroller = useRef<HTMLDivElement>(null);
  const bookmarks = useBookmarkStore(s => (documentId ? s.bookmarks : []));
  const bmSet = React.useMemo(() => {
    const s = new Set<number>();
    for (const b of bookmarks) if (b.documentId === documentId && b.pageNumber) s.add(b.pageNumber);
    return s;
  }, [bookmarks, documentId]);
  const [visible, setVisible] = useState(() => new Set<number>());

  useEffect(() => { if (isSidebarOpen && tab === 'Thumbnails') refs.current.get(currentPage)?.scrollIntoView({ block: 'nearest' }); }, [tab, currentPage, isSidebarOpen]);
  useEffect(() => {
    const root = scroller.current;
    if (tab !== 'Thumbnails' || !root || typeof IntersectionObserver === 'undefined') return;
    const obs = new IntersectionObserver(entries => {
      setVisible(prev => {
        const next = new Set(prev); let dirty = false;
        for (const e of entries) {
          const p = Number((e.target as HTMLElement).dataset.thumbnailPage);
          if (Number.isFinite(p) && e.isIntersecting !== next.has(p)) {
            if (e.isIntersecting) next.add(p); else next.delete(p);
            dirty = true;
          }
        }
        return dirty ? next : prev;
      });
    }, { root, rootMargin: '200px 0px' });
    refs.current.forEach(el => obs.observe(el));
    return () => obs.disconnect();
  }, [tab, numPages, pageOrder, bmOnly]);

  useEffect(() => {
    let on = true;
    if (!pdfDocument) return void setOutline(null);
    pdfDocument.getOutline().then(d => on && setOutline(d || [])).catch(e => on && !isPdfCancel(e) && setOutline([]));
    return () => { on = false; };
  }, [pdfDocument]);

  const ordered = pageOrder?.length === numPages ? pageOrder : Array.from({ length: numPages }, (_, i) => i + 1);
  const list = bmOnly ? ordered.filter(p => bmSet.has(p)) : ordered;

  const renderOutline = (items: any[], lvl: number): React.ReactNode => items.map((it, i) => (
    <div key={`${it.title}-${i}`}>
      <button type="button" className="panvas-pdf-outline-btn" style={{ paddingLeft: 8 + lvl * 12 }} title={it.title} onClick={async () => {
        if (!pdfDocument || !it.dest) return;
        try {
          const d = typeof it.dest === 'string' ? await pdfDocument.getDestination(it.dest) : it.dest;
          if (Array.isArray(d) && d.length) onPageChange((await pdfDocument.getPageIndex(d[0])) + 1);
        } catch {}
      }}><span className="line-clamp-2">{it.title}</span></button>
      {it.items?.length > 0 && renderOutline(it.items, lvl + 1)}
    </div>
  ));

  return (
    <aside className="panvas-pdf-sidebar-aside" aria-label="PDF page thumbnails">
      <div className="panvas-pdf-sidebar-head">
        <div className="flex items-center gap-1">
          <button type="button" onClick={() => setTab('Thumbnails')} className={`panvas-pdf-tab ${tab === 'Thumbnails' ? 'panvas-pdf-tab--active' : ''}`}>Thumbnails</button>
          <button type="button" onClick={() => setTab('Outline')} className={`panvas-pdf-tab ${tab === 'Outline' ? 'panvas-pdf-tab--active' : ''}`}>Outline</button>
        </div>
        <div className="flex items-center gap-1">
          {tab === 'Thumbnails' && (
            <button type="button" onClick={() => setBmOnly(v => !v)} aria-pressed={bmOnly} className={`panvas-pdf-mini-btn ${bmOnly ? 'bg-panvas-bg-active text-panvas-accent-blue' : ''}`} aria-label={bmOnly ? 'Show all pages' : 'Filter bookmarked pages'}><ListFilter size={13} /></button>
          )}
          <button type="button" onClick={() => setIsSidebarOpen(!isSidebarOpen)} className="panvas-pdf-mini-btn h-7 w-7" aria-label="Toggle Sidebar">{isSidebarOpen ? <PanelLeftClose size={15} /> : <PanelLeftOpen size={15} />}</button>
        </div>
      </div>
      {tab === 'Thumbnails' ? (
        <div ref={scroller} className="panvas-pdf-sidebar-list">
          {!list.length ? <div className="panvas-pdf-empty-msg">{bmOnly ? 'No bookmarked pages yet.' : 'No pages available.'}</div>
            : list.map(p => {
              const idx = ordered.indexOf(p), active = currentPage === p;
              return (
                <div ref={el => { if (el) refs.current.set(p, el); else refs.current.delete(p); }} key={p} data-thumbnail-page={p} className={`group panvas-pdf-thumb-item ${active ? 'bg-panvas-bg-active' : 'hover:bg-panvas-bg-hover'}`}>
                  <button type="button" onClick={() => onPageChange(p)} aria-pressed={active} className="panvas-pdf-thumb-trigger">
                    <Thumbnail page={p} pdfDocument={pdfDocument} rotation={rotations[p] ?? 0} documentId={documentId} isVisible={isSidebarOpen && (visible.has(p) || Math.abs(p - currentPage) <= 3)} />
                    <span className={`panvas-pdf-thumb-label ${active ? 'panvas-pdf-thumb-label--active' : ''}`}>Page {idx + 1}</span>
                  </button>
                  {(onRotatePage || onExtractPage || onMovePage) && (
                    <div className="panvas-pdf-thumb-actions">
                      <button type="button" aria-label="Rotate counter-clockwise" onClick={() => onRotatePage?.(p, -1)} className="panvas-pdf-mini-btn"><RotateCcw size={12} /></button>
                      <button type="button" aria-label="Rotate clockwise" onClick={() => onRotatePage?.(p, 1)} className="panvas-pdf-mini-btn"><RotateCw size={12} /></button>
                      <button type="button" aria-label="Extract page" onClick={() => onExtractPage?.(p)} className="panvas-pdf-mini-btn"><Download size={12} /></button>
                      <button type="button" aria-label="Move page earlier" disabled={idx === 0} onClick={() => onMovePage?.(idx, idx - 1)} className="panvas-pdf-mini-btn"><ChevronUp size={12} /></button>
                      <button type="button" aria-label="Move page later" disabled={idx === ordered.length - 1} onClick={() => onMovePage?.(idx, idx + 1)} className="panvas-pdf-mini-btn"><ChevronDown size={12} /></button>
                    </div>
                  )}
                </div>
              );
            })}
        </div>
      ) : (
        <div className="panvas-pdf-outline-list">
          {!outline ? <div className="panvas-pdf-empty-msg">Loading outline...</div> : !outline.length ? <div className="panvas-pdf-empty-msg">No document outline available.</div> : renderOutline(outline, 0)}
        </div>
      )}
    </aside>
  );
}

export function Thumbnail({ page, pdfDocument, rotation, documentId, isVisible = true }: { page: number; pdfDocument: PDFDocumentProxy | null; rotation: number; documentId?: string; isVisible?: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const isBookmarked = useBookmarkStore(s => documentId ? s.isBookmarked(documentId, page) : false);
  useEffect(() => {
    let on = true, task: any = null, loaded: import('pdfjs-dist').PDFPageProxy | null = null;
    const zero = () => { if (canvasRef.current) canvasRef.current.width = canvasRef.current.height = 0; };
    if (!pdfDocument || !isVisible) return zero();
    (async () => {
      try {
        const pg = await pdfDocument.getPage(page); loaded = pg;
        if (!on) return;
        const vp = pg.getViewport({ scale: 150 / pg.getViewport({ scale: 1, rotation }).width, rotation });
        const canvas = canvasRef.current, ctx = canvas?.getContext('2d');
        if (!canvas || !ctx) return;
        const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
        canvas.width = Math.max(1, Math.floor(vp.width * dpr)); canvas.height = Math.max(1, Math.floor(vp.height * dpr));
        canvas.style.width = `${Math.floor(vp.width)}px`; canvas.style.height = `${Math.floor(vp.height)}px`;
        task = pg.render({ canvasContext: ctx, transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined, viewport: vp });
        await task.promise;
      } catch (e) { if (on && !isPdfCancel(e)) console.error('[Thumbnail] Render error:', e); }
    })();
    return () => { on = false; try { task?.cancel(); } catch {} try { loaded?.cleanup?.(); } catch {} zero(); };
  }, [pdfDocument, page, rotation, isVisible]);
  return (
    <div className="panvas-pdf-thumb-frame">
      <canvas ref={canvasRef} className="max-w-full" dir="ltr" />
      {isBookmarked && <div className="absolute top-1.5 right-1.5 pointer-events-none z-10" aria-label={`Page ${page} bookmarked`} data-testid={`thumbnail-bookmark-${page}`}><Bookmark size={15} className="text-panvas-accent-blue fill-panvas-accent-blue drop-shadow-sm" /></div>}
    </div>
  );
}
