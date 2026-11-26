import React, { useState, useEffect, useRef, useMemo } from 'react';
import { Bookmark, ChevronDown, ChevronRight, ChevronUp, Download, ExternalLink, ListFilter, PanelLeftClose, PanelLeftOpen, RotateCcw, RotateCw } from 'lucide-react';
import type { PdfPageRotation } from '@/types/notebook';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { NotebookEngine } from '@/components/notebook/engine/NotebookEngine';
import { useBookmarkStore } from '@/stores/bookmarkStore';
import { isPdfCancel } from './PdfPageRenderer';
import {
  buildPdfOutlineTree,
  findActiveOutlineNodeId,
  findOutlineAncestorIds,
  resolvePdfDestinationPage,
  sanitizePdfExternalUrl,
  type PdfOutlineNode,
} from './pdfLinksAndOutline';

interface Props {
  pdfDocument: PDFDocumentProxy | null; numPages: number; currentPage: number; onPageChange: (page: number) => void;
  isSidebarOpen: boolean; setIsSidebarOpen: React.Dispatch<React.SetStateAction<boolean>>; engine: NotebookEngine;
  documentId?: string; pageOrder?: number[]; rotations?: Record<number, PdfPageRotation>;
  onRotatePage?: (p: number, d: 1 | -1) => void; onExtractPage?: (p: number) => void; onMovePage?: (a: number, b: number) => void;
}

export function PdfThumbnailSidebar({ pdfDocument, numPages, currentPage, onPageChange, isSidebarOpen, setIsSidebarOpen, documentId, pageOrder, rotations = {}, onRotatePage, onExtractPage, onMovePage }: Props) {
  const [tab, setTab] = useState<'Thumbnails' | 'Outline'>('Thumbnails');
  const [bmOnly, setBmOnly] = useState(false);
  const [outline, setOutline] = useState<PdfOutlineNode[] | null>(null);
  const [expandedOutlineIds, setExpandedOutlineIds] = useState<Set<string>>(() => new Set());
  const refs = useRef(new Map<number, HTMLDivElement>());
  const scroller = useRef<HTMLDivElement>(null);
  const bookmarks = useBookmarkStore(s => (documentId ? s.bookmarks : []));
  const bmSet = useMemo(() => {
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
    if (!pdfDocument) {
      setOutline(null);
      setExpandedOutlineIds(new Set());
      return;
    }
    setOutline(null);
    buildPdfOutlineTree(pdfDocument)
      .then((nodes) => {
        if (!on) return;
        setOutline(nodes);
        const initialExpanded = new Set<string>();
        for (const node of nodes) {
          if (node.items.length > 0) initialExpanded.add(node.id);
        }
        setExpandedOutlineIds(initialExpanded);
      })
      .catch((e) => {
        if (on && !isPdfCancel(e)) setOutline([]);
      });
    return () => { on = false; };
  }, [pdfDocument]);

  const activeOutlineId = useMemo(
    () => (outline ? findActiveOutlineNodeId(outline, currentPage) : null),
    [outline, currentPage],
  );

  useEffect(() => {
    if (!outline || !activeOutlineId) return;
    const ancestors = findOutlineAncestorIds(outline, activeOutlineId);
    if (!ancestors.length) return;
    setExpandedOutlineIds((prev) => {
      let changed = false;
      const next = new Set(prev);
      for (const id of ancestors) {
        if (!next.has(id)) {
          next.add(id);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [outline, activeOutlineId]);

  const toggleOutlineBranch = (id: string) => {
    setExpandedOutlineIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleOutlineClick = async (node: PdfOutlineNode) => {
    if (typeof node.pageNumber === 'number' && node.pageNumber >= 1) {
      onPageChange(node.pageNumber);
      return;
    }
    if (pdfDocument && node.dest != null) {
      const resolvedPage = await resolvePdfDestinationPage(pdfDocument, node.dest);
      if (resolvedPage !== null) {
        onPageChange(resolvedPage);
        return;
      }
    }
    if (node.url) {
      const safeUrl = sanitizePdfExternalUrl(node.url);
      if (safeUrl) window.open(safeUrl, '_blank', 'noopener,noreferrer');
    }
  };

  const ordered = pageOrder?.length === numPages ? pageOrder : Array.from({ length: numPages }, (_, i) => i + 1);
  const list = bmOnly ? ordered.filter(p => bmSet.has(p)) : ordered;

  const renderOutline = (items: readonly PdfOutlineNode[], lvl: number): React.ReactNode => items.map((node) => {
    const hasChildren = node.items.length > 0;
    const isExpanded = hasChildren && expandedOutlineIds.has(node.id);
    const isActive = activeOutlineId === node.id;
    return (
      <div key={node.id} className="panvas-pdf-outline-branch">
        <div className="panvas-pdf-outline-row" style={{ paddingLeft: 4 + lvl * 12 }}>
          {hasChildren ? (
            <button
              type="button"
              onClick={() => toggleOutlineBranch(node.id)}
              className="panvas-pdf-outline-toggle"
              aria-label={isExpanded ? `Collapse ${node.title}` : `Expand ${node.title}`}
              aria-expanded={isExpanded}
            >
              {isExpanded ? <ChevronDown size={13} strokeWidth={1.75} /> : <ChevronRight size={13} strokeWidth={1.75} />}
            </button>
          ) : (
            <span className="panvas-pdf-outline-spacer" aria-hidden="true" />
          )}
          <button
            type="button"
            className={`panvas-pdf-outline-btn ${isActive ? 'panvas-pdf-outline-btn--active bg-panvas-bg-active text-panvas-text-primary font-medium' : ''}`}
            title={node.title}
            aria-current={isActive ? 'location' : undefined}
            onClick={() => void handleOutlineClick(node)}
          >
            <span className="panvas-pdf-outline-title line-clamp-2">{node.title}</span>
            {node.pageNumber !== null ? (
              <span className="panvas-pdf-outline-page tabular-nums text-panvas-text-tertiary">{node.pageNumber}</span>
            ) : node.url ? (
              <ExternalLink size={11} strokeWidth={1.75} className="shrink-0 self-center text-panvas-text-tertiary" aria-hidden="true" />
            ) : null}
          </button>
        </div>
        {hasChildren && isExpanded && renderOutline(node.items, lvl + 1)}
      </div>
    );
  });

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
        <div className="panvas-pdf-outline-list" role="tree" aria-label="Document outline">
          {!pdfDocument ? (
            <div className="panvas-pdf-empty-msg">
              <p className="font-medium text-panvas-text-secondary">No outline in this PDF.</p>
              <p className="mt-1 text-[11px] text-panvas-text-tertiary">Use Thumbnails to jump between pages.</p>
            </div>
          ) : !outline ? (
            <div className="panvas-pdf-empty-msg">Loading outline...</div>
          ) : !outline.length ? (
            <div className="panvas-pdf-empty-msg">
              <p className="font-medium text-panvas-text-secondary">No outline in this PDF.</p>
              <p className="mt-1 text-[11px] text-panvas-text-tertiary">Use Thumbnails to jump between pages.</p>
            </div>
          ) : renderOutline(outline, 0)}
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
