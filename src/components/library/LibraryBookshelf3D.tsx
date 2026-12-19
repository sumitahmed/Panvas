import React, { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, FileEdit, FileText, FolderTree, LayoutDashboard, Palette, Presentation, Star } from 'lucide-react';
import type { LibraryFile } from './libraryModel';
import { getNotebookSpineStyle } from './notebookCovers';
import { NotebookCoverThumbnail } from './NotebookCoverThumbnail';
import { isDraggableLibraryFileType, observeOnce, setLibraryDragData } from './FilePreviewCards';
import { usePdfCoverThumbnail } from '@/services/pdf/pdfCoverThumbnail';
import '../../styles/bookshelf.css';

interface LibraryBookshelf3DProps {
  files: LibraryFile[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onOpen: (file: LibraryFile) => void;
  onContextMenu: (event: React.MouseEvent, file: LibraryFile) => void;
  onToggleFavorite: (file: LibraryFile) => void;
  onCustomizeCover: (file: LibraryFile) => void;
  onConvertPdf?: (file: LibraryFile) => void;
  onOpenNested?: (file: LibraryFile) => void;
}

function PdfShelfCover({ title, pdfDataId, visible }: { title: string; pdfDataId?: string; visible: boolean }) {
  const thumb = usePdfCoverThumbnail(pdfDataId, visible);
  if (thumb.status === 'ready' && thumb.dataUrl) {
    return (
      <div className="panvas-shelf-pdf-img">
        <img src={thumb.dataUrl} alt="" className="panvas-shelf-pdf-page" draggable={false} />
        <div className="panvas-cover-plate panvas-cover-plate--full panvas-cover-plate--bottom panvas-shelf-pdf-plate">
          <span className="panvas-cover-tag panvas-cover-tag--full text-panvas-accent-blue">PDF DOCUMENT</span>
          <span className="line-clamp-2 panvas-cover-title panvas-cover-title--full">{title}</span>
        </div>
      </div>
    );
  }
  return (
    <div className="panvas-shelf-pdf">
      <div className="panvas-shelf-pdf-hdr">
        <span className="panvas-shelf-pdf-tag">PDF</span>
        <FileText size={14} strokeWidth={1.75} className="text-panvas-text-tertiary" />
      </div>
      <div className="panvas-shelf-pdf-lines" aria-hidden="true" />
      <span className="line-clamp-3 text-xs font-semibold">{title}</span>
    </div>
  );
}

function CanvasShelfCover({ title }: { title: string }) {
  return (
    <div className="panvas-shelf-canvas">
      <div className="panvas-shelf-cv-hdr">
        <span className="panvas-shelf-tag panvas-shelf-tag--blue">CANVAS</span>
        <LayoutDashboard size={14} strokeWidth={1.75} className="text-panvas-text-tertiary" />
      </div>
      <div className="panvas-shelf-canvas-box" aria-hidden="true" />
      <span className="line-clamp-2 text-xs font-semibold">{title}</span>
    </div>
  );
}

function SlidesShelfCover({ title, slideCount }: { title: string; slideCount?: number }) {
  return (
    <div className="panvas-shelf-canvas">
      <div className="panvas-shelf-cv-hdr">
        <span className="panvas-shelf-tag panvas-shelf-tag--blue">SLIDES</span>
        <Presentation size={14} strokeWidth={1.75} className="text-panvas-accent-blue" />
      </div>
      <div className="flex flex-1 items-center justify-center rounded-md border border-panvas-border-subtle bg-panvas-bg-primary p-2" aria-hidden="true">
        <div className="aspect-video w-full rounded-sm border border-panvas-border-default bg-panvas-bg-elevated p-1.5 flex flex-col justify-between">
          <span className="h-1.5 w-3/4 rounded-full bg-panvas-accent-blue/40" />
          <span className="h-1 w-1/2 rounded-full bg-panvas-border-default" />
        </div>
      </div>
      <div className="flex items-center justify-between gap-2">
        <span className="line-clamp-2 text-xs font-semibold">{title}</span>
        {typeof slideCount === 'number' && (
          <span className="shrink-0 font-mono text-[10px] text-panvas-text-tertiary">{slideCount}s</span>
        )}
      </div>
    </div>
  );
}

function WordDocShelfCover({ title }: { title: string }) {
  return (
    <div className="panvas-shelf-pdf">
      <div className="panvas-shelf-pdf-hdr">
        <span className="panvas-shelf-tag panvas-shelf-tag--blue">DOCX</span>
        <FileText size={14} strokeWidth={1.75} className="text-panvas-accent-blue" />
      </div>
      <div className="panvas-shelf-pdf-lines" aria-hidden="true" />
      <span className="line-clamp-3 text-xs font-semibold">{title}</span>
    </div>
  );
}

function ShelfBook({ file, index, focusedIndex, rowHasFocus, onFocus, onOpen, onContextMenu }: {
  file: LibraryFile; index: number; focusedIndex: number; rowHasFocus: boolean;
  onFocus: () => void; onOpen: () => void; onContextMenu: (e: React.MouseEvent) => void;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const [visible, setVisible] = useState(false);
  const isFocused = index === focusedIndex;

  useEffect(() => observeOnce(ref.current, () => setVisible(true), '120px'), []);

  useEffect(() => {
    if (!isFocused || !ref.current) return;
    const track = ref.current.closest<HTMLElement>('.panvas-shelf-track');
    if (track && typeof track.scrollTo === 'function') {
      const targetLeft = ref.current.offsetLeft + ref.current.offsetWidth / 2 - track.clientWidth / 2;
      track.scrollTo({ left: Math.max(0, targetLeft), behavior: 'smooth' });
    } else {
      ref.current.scrollIntoView?.({ behavior: 'smooth', block: 'nearest', inline: 'center' });
    }
  }, [isFocused]);

  const sp = file.type === 'notebook' ? getNotebookSpineStyle(file.cover) : null;
  const spineBg = sp ? sp.background : file.type === 'pdf' || file.type === 'presentation' || file.type === 'document' ? 'rgb(var(--bg-elevated))' : 'rgb(var(--bg-tertiary))';
  const backBg = sp ? sp.background : file.type === 'pdf' || file.type === 'document' ? 'rgb(var(--bg-tertiary))' : 'rgb(var(--bg-secondary))';
  const bandBg = sp ? sp.bandBg : file.type === 'pdf' || file.type === 'presentation' || file.type === 'document' ? 'rgb(var(--accent-blue) / 0.22)' : 'rgb(var(--border-strong) / 0.32)';
  const part = !rowHasFocus || isFocused ? '' : index < focusedIndex ? 'panvas-shelf-book--part-left' : 'panvas-shelf-book--part-right';

  const canDrag = isDraggableLibraryFileType(file.type);

  return (
    <button
      ref={ref}
      type="button"
      draggable={canDrag}
      onDragStart={canDrag ? event => setLibraryDragData(event, file) : undefined}
      data-shelf-book-id={file.id}
      aria-pressed={isFocused}
      aria-label={`${file.title} (${file.type})`}
      onClick={e => {
        e.stopPropagation();
        if (isFocused) onOpen();
        else onFocus();
      }}
      onDoubleClick={onOpen}
      onContextMenu={onContextMenu}
      style={{ '--book-pages': file.pageCount ?? 4 } as React.CSSProperties}
      className={`panvas-shelf-book focus-ring ${file.type === 'canvas' ? 'panvas-shelf-book--canvas' : ''} ${isFocused ? 'panvas-shelf-book--focused' : ''} ${part}`}
    >
      <span className="panvas-book-rotor">
        <span className="panvas-book-face panvas-book-spine" style={{ background: spineBg, color: sp ? sp.ink : 'rgb(var(--text-primary))' }}>
          <span className="panvas-book-spine-lighting" />
          <span className="panvas-book-spine-groove" />
          <span className="panvas-book-spine-tag" style={{ background: bandBg }}>
            {file.type === 'notebook' ? String(index + 1).padStart(2, '0') : file.type === 'pdf' ? 'PDF' : file.type === 'presentation' ? 'PPTX' : file.type === 'document' ? 'DOCX' : 'ART'}
          </span>
          <span className="panvas-book-spine-title line-clamp-1">{file.title}</span>
          <span className="panvas-shelf-spine-cnt">{file.type === 'notebook' ? `${file.pageCount ?? 0}p` : file.type === 'pdf' ? 'PDF' : file.type === 'presentation' ? `${file.pageCount ?? 1}s` : file.type === 'document' ? 'DOC' : '∞'}</span>
        </span>
        <span className="panvas-book-face panvas-book-cover">
          {file.type === 'notebook' ? <NotebookCoverThumbnail title={file.title} cover={file.cover} variant="full" />
            : file.type === 'pdf' ? <PdfShelfCover title={file.title} pdfDataId={file.pdfDataId} visible={visible || isFocused} />
            : file.type === 'presentation' ? <SlidesShelfCover title={file.title} slideCount={file.pageCount} />
            : file.type === 'document' ? <WordDocShelfCover title={file.title} />
            : <CanvasShelfCover title={file.title} />}
        </span>
        <span className="panvas-book-face panvas-book-back" style={{ background: backBg }} />
        <span className="panvas-book-face panvas-book-pages-top" />
        <span className="panvas-book-face panvas-book-pages-fore" />
      </span>
    </button>
  );
}

export function LibraryBookshelf3D({ files, selectedId, onSelect, onOpen, onContextMenu, onToggleFavorite, onCustomizeCover, onConvertPdf, onOpenNested }: LibraryBookshelf3DProps) {
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const initialAnimatedRef = useRef(false);

  useEffect(() => {
    if (!files.length) {
      setFocusedId(null);
      return;
    }
    if (selectedId && files.some(item => item.id === selectedId)) {
      setFocusedId(selectedId);
      initialAnimatedRef.current = true;
      return;
    }
    if (!initialAnimatedRef.current) {
      const targetId = files[0].id;
      const prefersReduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      if (prefersReduced || typeof requestAnimationFrame !== 'function') {
        initialAnimatedRef.current = true;
        setFocusedId(targetId);
        return;
      }
      let raf2 = 0;
      const raf1 = requestAnimationFrame(() => {
        raf2 = requestAnimationFrame(() => {
          initialAnimatedRef.current = true;
          setFocusedId(targetId);
        });
      });
      return () => {
        cancelAnimationFrame(raf1);
        if (raf2) cancelAnimationFrame(raf2);
      };
    }
    setFocusedId(cur => (cur && files.some(item => item.id === cur) ? cur : files[0].id));
  }, [files, selectedId]);

  const focusedIndex = focusedId ? files.findIndex(item => item.id === focusedId) : -1;
  const activeMetaIndex = focusedIndex >= 0 ? focusedIndex : (files.length > 0 ? 0 : -1);
  const focusedFile = activeMetaIndex >= 0 ? files[activeMetaIndex] : null;

  const focusAt = (i: number) => {
    if (!files.length) return;
    const target = files[Math.max(0, Math.min(files.length - 1, i))];
    setFocusedId(target.id);
    onSelect(target.id);
  };

  const rows: Array<{ start: number; items: LibraryFile[] }> = [];
  for (let i = 0; i < files.length; i += 10) rows.push({ start: i, items: files.slice(i, i + 10) });

  return (
    <div
      className="panvas-shelf-stage"
      tabIndex={0}
      role="region"
      aria-label="3D Library Bookshelf"
      onKeyDown={e => {
        if (e.key === 'ArrowLeft') { e.preventDefault(); focusAt((focusedIndex >= 0 ? focusedIndex : 0) - 1); }
        else if (e.key === 'ArrowRight') { e.preventDefault(); focusAt((focusedIndex >= 0 ? focusedIndex : -1) + 1); }
        else if (e.key === 'Escape') { setFocusedId(null); }
        else if (e.key === 'Enter' && focusedFile) { e.preventDefault(); onOpen(focusedFile); }
      }}
    >
      <div className="space-y-6">
        {rows.map(row => (
          <div key={row.start} className="panvas-shelf-row" onClick={() => setFocusedId(null)}>
            <div className="panvas-shelf-track">
              {row.items.map((file, i) => (
                <ShelfBook
                  key={`${file.type}-${file.id}`}
                  file={file}
                  index={row.start + i}
                  focusedIndex={focusedIndex}
                  rowHasFocus={focusedIndex >= row.start && focusedIndex < row.start + row.items.length}
                  onFocus={() => focusAt(row.start + i)}
                  onOpen={() => onOpen(file)}
                  onContextMenu={event => onContextMenu(event, file)}
                />
              ))}
            </div>
            <div className="panvas-shelf-ledge" aria-hidden="true" />
          </div>
        ))}
      </div>

      {focusedFile && (
        <div className="panvas-shelf-meta-bar">
          <div className="min-w-0 flex-1">
            <div className="panvas-shelf-meta-title">
              <span className="panvas-shelf-meta-h truncate">{focusedFile.title}</span>
              <span className="panvas-shelf-badge">
                {focusedFile.type === 'pdf' ? 'PDF' : focusedFile.type === 'canvas' ? 'Canvas' : focusedFile.type === 'presentation' ? 'Slides' : focusedFile.type === 'document' ? 'Word Doc' : 'Notebook'}
              </span>
              {focusedFile.type === 'notebook' && (focusedFile.subNotebookCount ?? 0) > 0 && (
                <button
                  type="button"
                  onClick={() => onOpenNested?.(focusedFile)}
                  className="inline-flex items-center gap-1 rounded-full border border-panvas-accent-blue/30 bg-panvas-accent-blue/10 px-2 py-0.5 text-[11px] font-medium text-panvas-accent-blue hover:bg-panvas-accent-blue/15 focus-ring"
                  title="Browse nested sub-notebooks"
                >
                  <FolderTree size={11} strokeWidth={1.75} />
                  <span>+{focusedFile.subNotebookCount} nested</span>
                </button>
              )}
            </div>
            <p className="panvas-shelf-meta-sub">{focusedFile.modified} · {focusedFile.size}</p>
          </div>
          <div className="panvas-shelf-acts">
            <button type="button" onClick={() => onOpen(focusedFile)} className="panvas-action-button panvas-action-button--primary panvas-shelf-pill panvas-shelf-open focus-ring">Open</button>
            {focusedFile.type !== 'pdf' && (
              <button type="button" onClick={() => onToggleFavorite(focusedFile)} className="panvas-control panvas-shelf-pill panvas-shelf-fav focus-ring" aria-label={focusedFile.isFavorite ? 'Remove from favorites' : 'Add to favorites'}>
                <Star size={14} strokeWidth={1.75} className={focusedFile.isFavorite ? 'fill-panvas-accent-amber text-panvas-accent-amber' : 'text-panvas-text-secondary'} />
              </button>
            )}
            {focusedFile.type === 'notebook' && (
              <button type="button" onClick={() => onCustomizeCover(focusedFile)} className="panvas-control panvas-shelf-pill panvas-shelf-cov-btn focus-ring" aria-label={`Customize ${focusedFile.title} cover`}>
                <Palette size={13} strokeWidth={1.75} /><span className="hidden sm:inline">Cover</span>
              </button>
            )}
            {focusedFile.type === 'pdf' && focusedFile.pdfDataId && onConvertPdf && (
              <button type="button" onClick={() => onConvertPdf(focusedFile)} className="panvas-control panvas-shelf-pill panvas-shelf-cov-btn focus-ring" aria-label={`Convert ${focusedFile.title} to editable notebook`}>
                <FileEdit size={13} strokeWidth={1.75} /><span className="hidden sm:inline">Convert</span>
              </button>
            )}
            <div className="panvas-shelf-div">
              <button type="button" onClick={() => focusAt(activeMetaIndex - 1)} disabled={activeMetaIndex <= 0} aria-label="Previous" className="panvas-control panvas-shelf-step focus-ring"><ArrowLeft size={14} strokeWidth={1.75} /></button>
              <span className="panvas-shelf-count">{activeMetaIndex + 1} / {files.length}</span>
              <button type="button" onClick={() => focusAt(activeMetaIndex + 1)} disabled={activeMetaIndex >= files.length - 1} aria-label="Next" className="panvas-control panvas-shelf-step focus-ring"><ArrowRight size={14} strokeWidth={1.75} /></button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
