import React, { useState, useEffect, useRef, useMemo } from 'react';
import {
  Bookmark,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Copy,
  Download,
  ExternalLink,
  FilePlus2,
  FileUp,
  GripVertical,
  LayoutGrid,
  ListFilter,
  PanelLeftClose,
  PanelLeftOpen,
  RotateCcw,
  RotateCw,
  Trash2,
  X,
} from 'lucide-react';
import type { PdfPageRotation } from '@/types/notebook';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { NotebookEngine } from '@/components/notebook/engine/NotebookEngine';
import { useBookmarkStore } from '@/stores/bookmarkStore';
import { isPdfCancel } from './PdfPageRenderer';
import {
  clampPdfSidebarWidth,
  DEFAULT_PDF_SIDEBAR_WIDTH,
  MAX_PDF_SIDEBAR_WIDTH,
  MIN_PDF_SIDEBAR_WIDTH,
  storePdfThumbnailSnapshot,
} from './pdfRenderCache';
import {
  buildPdfOutlineTree,
  findActiveOutlineNodeId,
  findOutlineAncestorIds,
  resolvePdfDestinationPage,
  sanitizePdfExternalUrl,
  type PdfOutlineNode,
} from './pdfLinksAndOutline';

interface Props {
  pdfDocument: PDFDocumentProxy | null;
  numPages: number;
  currentPage: number;
  onPageChange: (page: number) => void;
  isSidebarOpen: boolean;
  setIsSidebarOpen: React.Dispatch<React.SetStateAction<boolean>>;
  engine: NotebookEngine;
  documentId?: string;
  pageOrder?: number[];
  rotations?: Record<number, PdfPageRotation>;
  docked?: boolean;
  sidebarWidth?: number;
  onResizeWidth?: (width: number, commit: boolean) => void;
  onResetWidth?: () => void;
  onRotatePage?: (p: number, d: 1 | -1) => void;
  onExtractPage?: (p: number) => void;
  onMovePage?: (a: number, b: number) => void;
  onReorderPage?: (fromIndex: number, toIndex: number) => void;
  onInsertBlankPage?: (pageNumber: number, position: 'before' | 'after') => void;
  onInsertPdfFile?: (pageNumber: number, position: 'before' | 'after', file: File) => void;
  onDuplicatePage?: (pageNumber: number) => void;
  onDeletePage?: (pageNumber: number) => void;
  isEditingPages?: boolean;
}

export function PdfThumbnailSidebar({
  pdfDocument,
  numPages,
  currentPage,
  onPageChange,
  isSidebarOpen,
  setIsSidebarOpen,
  documentId,
  pageOrder,
  rotations = {},
  docked = false,
  sidebarWidth = DEFAULT_PDF_SIDEBAR_WIDTH,
  onResizeWidth,
  onResetWidth,
  onRotatePage,
  onExtractPage,
  onMovePage,
  onReorderPage,
  onInsertBlankPage,
  onInsertPdfFile,
  onDuplicatePage,
  onDeletePage,
  isEditingPages = false,
}: Props) {
  const [tab, setTab] = useState<'Thumbnails' | 'Outline'>('Thumbnails');
  const [bmOnly, setBmOnly] = useState(false);
  const [outline, setOutline] = useState<PdfOutlineNode[] | null>(null);
  const [expandedOutlineIds, setExpandedOutlineIds] = useState<Set<string>>(() => new Set());
  const [organizeOpen, setOrganizeOpen] = useState(false);
  const [dragFromIdx, setDragFromIdx] = useState<number | null>(null);
  const [dropTarget, setDropTarget] = useState<{ idx: number; pos: 'before' | 'after' } | null>(null);
  const [insertAnchor, setInsertAnchor] = useState<{ pageNumber: number; position: 'before' | 'after' }>({
    pageNumber: currentPage,
    position: 'after',
  });

  const refs = useRef(new Map<number, HTMLDivElement>());
  const scroller = useRef<HTMLDivElement>(null);
  const pdfInsertInputRef = useRef<HTMLInputElement>(null);
  const bookmarks = useBookmarkStore(s => (documentId ? s.bookmarks : []));
  const bmSet = useMemo(() => {
    const s = new Set<number>();
    for (const b of bookmarks) if (b.documentId === documentId && b.pageNumber) s.add(b.pageNumber);
    return s;
  }, [bookmarks, documentId]);
  const [visible, setVisible] = useState(() => new Set<number>());

  useEffect(() => {
    if (isSidebarOpen && tab === 'Thumbnails') refs.current.get(currentPage)?.scrollIntoView({ block: 'nearest' });
  }, [tab, currentPage, isSidebarOpen]);

  useEffect(() => {
    const root = scroller.current;
    if (tab !== 'Thumbnails' || !root || typeof IntersectionObserver === 'undefined') return;
    const obs = new IntersectionObserver(entries => {
      setVisible(prev => {
        const next = new Set(prev);
        let dirty = false;
        for (const e of entries) {
          const p = Number((e.target as HTMLElement).dataset.thumbnailPage);
          if (Number.isFinite(p) && e.isIntersecting !== next.has(p)) {
            if (e.isIntersecting) next.add(p);
            else next.delete(p);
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
  const reorderHandler = onReorderPage ?? onMovePage;
  const canDragReorder = !bmOnly && Boolean(reorderHandler) && !isEditingPages && ordered.length > 1;
  const hasPageEditTools = Boolean(onInsertBlankPage || onInsertPdfFile || onDuplicatePage || onDeletePage || reorderHandler);

  const openInsertPdfPicker = (pageNumber: number, position: 'before' | 'after') => {
    setInsertAnchor({ pageNumber, position });
    pdfInsertInputRef.current?.click();
  };

  const handleInsertPdfInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !onInsertPdfFile) return;
    onInsertPdfFile(insertAnchor.pageNumber, insertAnchor.position, file);
  };

  const commitDropReorder = (fromIdx: number, targetIdx: number, pos: 'before' | 'after') => {
    if (!reorderHandler || fromIdx < 0 || targetIdx < 0) return;
    let destination = pos === 'before' ? targetIdx : targetIdx + 1;
    if (fromIdx < destination) destination -= 1;
    destination = Math.max(0, Math.min(ordered.length - 1, destination));
    if (destination !== fromIdx) {
      reorderHandler(fromIdx, destination);
    }
  };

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

  const handleResizerPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!docked || !onResizeWidth || e.button > 0) return;
    e.preventDefault();
    const el = e.currentTarget;
    const startX = e.clientX;
    const startWidth = clampPdfSidebarWidth(sidebarWidth);
    let latestWidth = startWidth;
    try {
      el.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    const onMove = (moveEvent: PointerEvent) => {
      latestWidth = clampPdfSidebarWidth(startWidth + (moveEvent.clientX - startX));
      onResizeWidth(latestWidth, false);
    };
    const finish = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      try {
        if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
      onResizeWidth(latestWidth, true);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
  };

  const handleResizerKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!docked || !onResizeWidth) return;
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      onResizeWidth(clampPdfSidebarWidth(sidebarWidth + 16), true);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      onResizeWidth(clampPdfSidebarWidth(sidebarWidth - 16), true);
    } else if (e.key === 'Home') {
      e.preventDefault();
      onResizeWidth(MIN_PDF_SIDEBAR_WIDTH, true);
    } else if (e.key === 'End') {
      e.preventDefault();
      onResizeWidth(MAX_PDF_SIDEBAR_WIDTH, true);
    }
  };

  return (
    <aside className="panvas-pdf-sidebar-aside" aria-label="PDF page thumbnails">
      <input
        ref={pdfInsertInputRef}
        type="file"
        accept=".pdf,application/pdf"
        className="hidden"
        onChange={handleInsertPdfInputChange}
        aria-label="Insert pages from another PDF"
      />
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
        <>
          {hasPageEditTools && numPages > 0 && (
            <div className="panvas-pdf-sidebar-editbar" role="toolbar" aria-label="PDF page editing">
              {onInsertBlankPage && (
                <button
                  type="button"
                  disabled={isEditingPages}
                  onClick={() => onInsertBlankPage(currentPage, 'after')}
                  className="panvas-pdf-sidebar-editbtn"
                  title="Insert blank page after current page"
                  aria-label="Insert blank page"
                >
                  <FilePlus2 size={12} />
                  <span>Blank</span>
                </button>
              )}
              {onInsertPdfFile && (
                <button
                  type="button"
                  disabled={isEditingPages}
                  onClick={() => openInsertPdfPicker(currentPage, 'after')}
                  className="panvas-pdf-sidebar-editbtn"
                  title="Insert pages from another PDF after current page"
                  aria-label="Insert pages from PDF"
                >
                  <FileUp size={12} />
                  <span>PDF</span>
                </button>
              )}
              <button
                type="button"
                disabled={isEditingPages}
                onClick={() => setOrganizeOpen(true)}
                className="panvas-pdf-sidebar-editbtn"
                title="Open Organize Pages grid"
                aria-label="Organize pages"
              >
                <LayoutGrid size={12} />
                <span>Organize</span>
              </button>
            </div>
          )}

          <div ref={scroller} className="panvas-pdf-sidebar-list">
            {!list.length ? <div className="panvas-pdf-empty-msg">{bmOnly ? 'No bookmarked pages yet.' : 'No pages available.'}</div>
              : list.map(p => {
                const idx = ordered.indexOf(p);
                const active = currentPage === p;
                const isDragging = dragFromIdx === idx;
                const isDropBefore = dropTarget?.idx === idx && dropTarget.pos === 'before' && dragFromIdx !== idx;
                const isDropAfter = dropTarget?.idx === idx && dropTarget.pos === 'after' && dragFromIdx !== idx;
                return (
                  <div
                    ref={el => { if (el) refs.current.set(p, el); else refs.current.delete(p); }}
                    key={p}
                    data-thumbnail-page={p}
                    draggable={canDragReorder}
                    onDragStart={e => {
                      if (!canDragReorder) return;
                      setDragFromIdx(idx);
                      e.dataTransfer.effectAllowed = 'move';
                      e.dataTransfer.setData('text/plain', String(idx));
                    }}
                    onDragOver={e => {
                      if (!canDragReorder || dragFromIdx === null) return;
                      e.preventDefault();
                      e.dataTransfer.dropEffect = 'move';
                      const rect = e.currentTarget.getBoundingClientRect();
                      const pos = e.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
                      setDropTarget(prev => (prev?.idx === idx && prev.pos === pos ? prev : { idx, pos }));
                    }}
                    onDrop={e => {
                      if (!canDragReorder) return;
                      e.preventDefault();
                      const from = dragFromIdx ?? Number.parseInt(e.dataTransfer.getData('text/plain'), 10);
                      const pos = dropTarget?.idx === idx ? dropTarget.pos : 'after';
                      setDragFromIdx(null);
                      setDropTarget(null);
                      if (Number.isInteger(from)) commitDropReorder(from, idx, pos);
                    }}
                    onDragEnd={() => {
                      setDragFromIdx(null);
                      setDropTarget(null);
                    }}
                    className={`group panvas-pdf-thumb-item ${active ? 'bg-panvas-bg-active' : 'hover:bg-panvas-bg-hover'} ${isDragging ? 'panvas-pdf-thumb-item--dragging' : ''} ${isDropBefore ? 'panvas-pdf-thumb-item--drop-before' : ''} ${isDropAfter ? 'panvas-pdf-thumb-item--drop-after' : ''}`}
                  >
                    <button type="button" onClick={() => onPageChange(p)} aria-pressed={active} className="panvas-pdf-thumb-trigger">
                      <Thumbnail page={p} pdfDocument={pdfDocument} rotation={rotations[p] ?? 0} documentId={documentId} isVisible={isSidebarOpen && (visible.has(p) || Math.abs(p - currentPage) <= 3)} />
                      <span className={`panvas-pdf-thumb-label ${active ? 'panvas-pdf-thumb-label--active' : ''}`}>
                        {canDragReorder && <GripVertical size={10} className="mr-0.5 inline-block align-middle text-panvas-text-tertiary opacity-60" aria-hidden="true" />}
                        Page {idx + 1}
                      </span>
                    </button>
                    {(onRotatePage || onExtractPage || reorderHandler || onDuplicatePage || onDeletePage) && (
                      <div className="panvas-pdf-thumb-actions">
                        {onRotatePage && <button type="button" disabled={isEditingPages} aria-label="Rotate counter-clockwise" title="Rotate 90° CCW" onClick={() => onRotatePage(p, -1)} className="panvas-pdf-mini-btn"><RotateCcw size={12} /></button>}
                        {onRotatePage && <button type="button" disabled={isEditingPages} aria-label="Rotate clockwise" title="Rotate 90° CW" onClick={() => onRotatePage(p, 1)} className="panvas-pdf-mini-btn"><RotateCw size={12} /></button>}
                        {onDuplicatePage && <button type="button" disabled={isEditingPages} aria-label="Duplicate page" title="Duplicate page" onClick={() => onDuplicatePage(p)} className="panvas-pdf-mini-btn"><Copy size={12} /></button>}
                        {reorderHandler && <button type="button" disabled={isEditingPages || idx === 0} aria-label="Move page earlier" title="Move page up" onClick={() => reorderHandler(idx, idx - 1)} className="panvas-pdf-mini-btn"><ChevronUp size={12} /></button>}
                        {reorderHandler && <button type="button" disabled={isEditingPages || idx === ordered.length - 1} aria-label="Move page later" title="Move page down" onClick={() => reorderHandler(idx, idx + 1)} className="panvas-pdf-mini-btn"><ChevronDown size={12} /></button>}
                        {onExtractPage && <button type="button" disabled={isEditingPages} aria-label="Extract page" title="Extract page as new PDF" onClick={() => onExtractPage(p)} className="panvas-pdf-mini-btn"><Download size={12} /></button>}
                        {onDeletePage && (
                          <button
                            type="button"
                            disabled={isEditingPages || numPages <= 1}
                            aria-label="Delete page"
                            title={numPages <= 1 ? 'Cannot delete the last page' : 'Delete page'}
                            onClick={() => onDeletePage(p)}
                            className="panvas-pdf-mini-btn panvas-pdf-mini-btn--danger"
                          >
                            <Trash2 size={12} />
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
          </div>
        </>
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

      {organizeOpen && (
        <OrganizePagesModal
          pdfDocument={pdfDocument}
          ordered={ordered}
          currentPage={currentPage}
          rotations={rotations}
          documentId={documentId}
          isEditingPages={isEditingPages}
          onClose={() => setOrganizeOpen(false)}
          onSelectPage={(p) => {
            onPageChange(p);
            setOrganizeOpen(false);
          }}
          onRotatePage={onRotatePage}
          onDuplicatePage={onDuplicatePage}
          onDeletePage={onDeletePage}
          onInsertBlankPage={onInsertBlankPage}
          onInsertPdfPicker={onInsertPdfFile ? openInsertPdfPicker : undefined}
          onReorderPage={reorderHandler}
        />
      )}

      {docked && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize PDF sidebar"
          aria-valuemin={MIN_PDF_SIDEBAR_WIDTH}
          aria-valuemax={MAX_PDF_SIDEBAR_WIDTH}
          aria-valuenow={clampPdfSidebarWidth(sidebarWidth)}
          tabIndex={0}
          className="panvas-pdf-sidebar-resizer"
          onPointerDown={handleResizerPointerDown}
          onDoubleClick={() => onResetWidth?.()}
          onKeyDown={handleResizerKeyDown}
        />
      )}
    </aside>
  );
}

function OrganizePagesModal({
  pdfDocument,
  ordered,
  currentPage,
  rotations,
  documentId,
  isEditingPages,
  onClose,
  onSelectPage,
  onRotatePage,
  onDuplicatePage,
  onDeletePage,
  onInsertBlankPage,
  onInsertPdfPicker,
  onReorderPage,
}: {
  pdfDocument: PDFDocumentProxy | null;
  ordered: number[];
  currentPage: number;
  rotations: Record<number, PdfPageRotation>;
  documentId?: string;
  isEditingPages: boolean;
  onClose: () => void;
  onSelectPage: (page: number) => void;
  onRotatePage?: (p: number, d: 1 | -1) => void;
  onDuplicatePage?: (p: number) => void;
  onDeletePage?: (p: number) => void;
  onInsertBlankPage?: (p: number, pos: 'before' | 'after') => void;
  onInsertPdfPicker?: (p: number, pos: 'before' | 'after') => void;
  onReorderPage?: (fromIndex: number, toIndex: number) => void;
}) {
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const [overIdx, setOverIdx] = useState<number | null>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const cardRefs = useRef(new Map<number, HTMLDivElement>());
  const [visiblePages, setVisiblePages] = useState<Set<number>>(() => new Set(ordered.slice(0, 12)));

  useEffect(() => {
    const root = gridRef.current;
    if (!root || typeof IntersectionObserver === 'undefined') {
      setVisiblePages(new Set(ordered));
      return;
    }
    const obs = new IntersectionObserver(entries => {
      setVisiblePages(prev => {
        const next = new Set(prev);
        let dirty = false;
        for (const e of entries) {
          const p = Number((e.target as HTMLElement).dataset.organizePage);
          if (Number.isFinite(p) && e.isIntersecting !== next.has(p)) {
            if (e.isIntersecting) next.add(p);
            else next.delete(p);
            dirty = true;
          }
        }
        return dirty ? next : prev;
      });
    }, { root, rootMargin: '200px 0px' });
    cardRefs.current.forEach(el => obs.observe(el));
    return () => obs.disconnect();
  }, [ordered]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="panvas-pdf-organize-overlay" role="presentation" onClick={onClose}>
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="panvas-pdf-organize-title"
        className="panvas-pdf-organize-dialog"
        onClick={e => e.stopPropagation()}
      >
        <div className="panvas-pdf-organize-head">
          <div>
            <h2 id="panvas-pdf-organize-title" className="text-sm font-semibold text-panvas-text-primary">
              Organize Pages
            </h2>
            <p className="text-xs text-panvas-text-tertiary">
              {ordered.length} {ordered.length === 1 ? 'page' : 'pages'} · Drag cards to reorder; annotations stay synced.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {onInsertBlankPage && (
              <button
                type="button"
                disabled={isEditingPages}
                onClick={() => onInsertBlankPage(currentPage, 'after')}
                className="panvas-pdf-pill-btn border border-panvas-border-subtle bg-panvas-bg-secondary"
              >
                <FilePlus2 size={13} />
                <span>Add Blank Page</span>
              </button>
            )}
            {onInsertPdfPicker && (
              <button
                type="button"
                disabled={isEditingPages}
                onClick={() => onInsertPdfPicker(currentPage, 'after')}
                className="panvas-pdf-pill-btn border border-panvas-border-subtle bg-panvas-bg-secondary"
              >
                <FileUp size={13} />
                <span>Insert PDF…</span>
              </button>
            )}
            <button type="button" onClick={onClose} className="panvas-pdf-btn" aria-label="Close Organize Pages">
              <X size={16} />
            </button>
          </div>
        </div>

        <div ref={gridRef} className="panvas-pdf-organize-grid">
          {ordered.map((p, idx) => {
            const active = p === currentPage;
            return (
              <div
                key={p}
                ref={el => { if (el) cardRefs.current.set(p, el); else cardRefs.current.delete(p); }}
                data-organize-page={p}
                draggable={Boolean(onReorderPage) && !isEditingPages && ordered.length > 1}
                onDragStart={e => {
                  setDragIdx(idx);
                  e.dataTransfer.effectAllowed = 'move';
                  e.dataTransfer.setData('text/plain', String(idx));
                }}
                onDragOver={e => {
                  if (!onReorderPage || dragIdx === null) return;
                  e.preventDefault();
                  setOverIdx(idx);
                }}
                onDrop={e => {
                  e.preventDefault();
                  const from = dragIdx ?? Number.parseInt(e.dataTransfer.getData('text/plain'), 10);
                  setDragIdx(null);
                  setOverIdx(null);
                  if (Number.isInteger(from) && from !== idx) {
                    onReorderPage?.(from, idx);
                  }
                }}
                onDragEnd={() => {
                  setDragIdx(null);
                  setOverIdx(null);
                }}
                className={`panvas-pdf-organize-card ${active ? 'panvas-pdf-organize-card--active' : ''} ${overIdx === idx && dragIdx !== idx ? 'panvas-pdf-organize-card--drop' : ''}`}
              >
                <button
                  type="button"
                  onClick={() => onSelectPage(p)}
                  className="panvas-pdf-thumb-trigger"
                >
                  <Thumbnail page={p} pdfDocument={pdfDocument} rotation={rotations[p] ?? 0} documentId={documentId} isVisible={visiblePages.has(p)} />
                </button>
                <div className="mt-2 flex items-center justify-between gap-1">
                  <span className="text-[11px] font-medium tabular-nums text-panvas-text-secondary">Page {idx + 1}</span>
                  <div className="flex items-center gap-0.5">
                    {onRotatePage && <button type="button" disabled={isEditingPages} aria-label={`Rotate page ${idx + 1} counter-clockwise`} onClick={() => onRotatePage(p, -1)} className="panvas-pdf-mini-btn"><RotateCcw size={12} /></button>}
                    {onRotatePage && <button type="button" disabled={isEditingPages} aria-label={`Rotate page ${idx + 1} clockwise`} onClick={() => onRotatePage(p, 1)} className="panvas-pdf-mini-btn"><RotateCw size={12} /></button>}
                    {onInsertBlankPage && <button type="button" disabled={isEditingPages} aria-label={`Insert blank page after ${idx + 1}`} title="Insert blank after" onClick={() => onInsertBlankPage(p, 'after')} className="panvas-pdf-mini-btn"><FilePlus2 size={12} /></button>}
                    {onDuplicatePage && <button type="button" disabled={isEditingPages} aria-label={`Duplicate page ${idx + 1}`} onClick={() => onDuplicatePage(p)} className="panvas-pdf-mini-btn"><Copy size={12} /></button>}
                    {onDeletePage && (
                      <button
                        type="button"
                        disabled={isEditingPages || ordered.length <= 1}
                        aria-label={`Delete page ${idx + 1}`}
                        onClick={() => onDeletePage(p)}
                        className="panvas-pdf-mini-btn panvas-pdf-mini-btn--danger"
                      >
                        <Trash2 size={12} />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}

const THUMBNAIL_INITIAL_DEFERRAL_MS = 450;
const docMountedAt = new WeakMap<PDFDocumentProxy, number>();

interface QueuedThumbnailJob {
  isCancelled: () => boolean;
  run: () => Promise<void>;
}

const thumbnailQueue: QueuedThumbnailJob[] = [];
let thumbnailQueueRunning = false;

function yieldToIdle(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof window !== 'undefined' && typeof (window as unknown as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => void }).requestIdleCallback === 'function') {
      (window as unknown as { requestIdleCallback: (cb: () => void, opts?: { timeout: number }) => void }).requestIdleCallback(() => resolve(), { timeout: 200 });
    } else {
      setTimeout(resolve, 16);
    }
  });
}

function drainThumbnailQueue(): void {
  if (thumbnailQueueRunning) return;
  thumbnailQueueRunning = true;
  void (async () => {
    try {
      while (thumbnailQueue.length > 0) {
        const next = thumbnailQueue.shift();
        if (!next || next.isCancelled()) continue;
        try {
          await next.run();
        } catch {
          // Individual thumbnail errors are handled inside the job.
        }
        if (thumbnailQueue.length > 0) {
          await yieldToIdle();
        }
      }
    } finally {
      thumbnailQueueRunning = false;
      if (thumbnailQueue.length > 0) drainThumbnailQueue();
    }
  })();
}

function enqueueThumbnailRender(pdfDocument: PDFDocumentProxy, isCancelled: () => boolean, run: () => Promise<void>): () => void {
  const mountedAt = docMountedAt.get(pdfDocument) ?? (() => {
    const now = Date.now();
    docMountedAt.set(pdfDocument, now);
    return now;
  })();
  const initialDelay = Math.max(0, THUMBNAIL_INITIAL_DEFERRAL_MS - (Date.now() - mountedAt));
  let timer: ReturnType<typeof setTimeout> | null = null;
  const job: QueuedThumbnailJob = { isCancelled, run };

  const pushJob = () => {
    timer = null;
    if (isCancelled()) return;
    thumbnailQueue.push(job);
    drainThumbnailQueue();
  };

  if (initialDelay > 0) {
    timer = setTimeout(pushJob, initialDelay);
  } else {
    pushJob();
  }

  return () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    const idx = thumbnailQueue.indexOf(job);
    if (idx !== -1) thumbnailQueue.splice(idx, 1);
  };
}

export function Thumbnail({ page, pdfDocument, rotation, documentId, isVisible = true }: { page: number; pdfDocument: PDFDocumentProxy | null; rotation: number; documentId?: string; isVisible?: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const isBookmarked = useBookmarkStore(s => documentId ? s.isBookmarked(documentId, page) : false);
  useEffect(() => {
    let on = true, task: any = null;
    const zero = () => { if (canvasRef.current) canvasRef.current.width = canvasRef.current.height = 0; };
    if (!pdfDocument || !isVisible) return zero();
    const cancelQueued = enqueueThumbnailRender(pdfDocument, () => !on, async () => {
      try {
        const pg = await pdfDocument.getPage(page);
        if (!on) return;
        const effectiveRotation = (((pg.rotate ?? 0) + rotation) % 360 + 360) % 360;
        const baseVp = pg.getViewport({ scale: 1, rotation: effectiveRotation });
        const vp = pg.getViewport({ scale: 150 / Math.max(1, baseVp.width), rotation: effectiveRotation });
        const canvas = canvasRef.current, ctx = canvas?.getContext('2d');
        if (!canvas || !ctx) return;
        const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
        canvas.width = Math.max(1, Math.floor(vp.width * dpr));
        canvas.height = Math.max(1, Math.floor(vp.height * dpr));
        canvas.style.width = `${Math.floor(vp.width)}px`;
        canvas.style.height = `${Math.floor(vp.height)}px`;
        task = pg.render({ canvasContext: ctx, transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined, viewport: vp });
        await task.promise;
        if (on) {
          storePdfThumbnailSnapshot(documentId ?? 'default', page, canvas);
        }
      } catch (e) { if (on && !isPdfCancel(e)) console.error('[Thumbnail] Render error:', e); }
    });
    return () => { on = false; cancelQueued(); try { task?.cancel(); } catch {} zero(); };
  }, [pdfDocument, page, rotation, isVisible]);
  return (
    <div className="panvas-pdf-thumb-frame">
      <canvas ref={canvasRef} className="max-w-full" dir="ltr" />
      {isBookmarked && <div className="absolute top-1.5 right-1.5 pointer-events-none z-10" aria-label={`Page ${page} bookmarked`} data-testid={`thumbnail-bookmark-${page}`}><Bookmark size={15} className="text-panvas-accent-blue fill-panvas-accent-blue drop-shadow-sm" /></div>}
    </div>
  );
}
