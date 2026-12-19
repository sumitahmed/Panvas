import React, { useEffect, useRef, useState } from 'react';
import { Archive, BookOpen, Building2, Code2, FileAudio, FileImage, FileSpreadsheet, FileText, FileVideo, Folder, LayoutDashboard, ListTree, Palette, Presentation, RotateCcw, Star, Trash2, type LucideIcon } from 'lucide-react';
import type { LibraryFile } from './libraryModel';
import { NotebookCoverThumbnail } from './NotebookCoverThumbnail';
import { usePdfCoverThumbnail } from '@/services/pdf/pdfCoverThumbnail';
import '../../styles/bookshelf.css';

export type { LibraryFile } from './libraryModel';

export const LIBRARY_ITEM_DND_MIME = 'application/x-panvas-library-item';

export type LibraryDragItemType = 'notebook' | 'document' | 'canvas' | 'pdf' | 'presentation' | 'folder';

export interface LibraryDragPayload {
  id: string;
  type: LibraryDragItemType;
}

const DRAGGABLE_LIBRARY_TYPES = new Set<string>(['notebook', 'document', 'canvas', 'pdf', 'presentation', 'folder']);

export function serializeLibraryDragItem(payload: LibraryDragPayload): string {
  return JSON.stringify({ id: payload.id, type: payload.type });
}

export function parseLibraryDragItem(raw: string | null | undefined): LibraryDragPayload | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<LibraryDragPayload>;
    if (
      parsed
      && typeof parsed.id === 'string'
      && parsed.id.length > 0
      && typeof parsed.type === 'string'
      && DRAGGABLE_LIBRARY_TYPES.has(parsed.type)
    ) {
      return { id: parsed.id, type: parsed.type as LibraryDragItemType };
    }
  } catch {
    return null;
  }
  return null;
}

export function isDraggableLibraryFileType(type: LibraryFile['type']): type is LibraryDragItemType {
  return DRAGGABLE_LIBRARY_TYPES.has(type);
}

export function setLibraryDragData(event: React.DragEvent, file: Pick<LibraryFile, 'id' | 'type'>): void {
  if (!isDraggableLibraryFileType(file.type)) return;
  const json = serializeLibraryDragItem({ id: file.id, type: file.type });
  event.dataTransfer.effectAllowed = 'move';
  event.dataTransfer.setData(LIBRARY_ITEM_DND_MIME, json);
  event.dataTransfer.setData('application/json', json);
}

export function observeOnce(node: Element | null, onHit: () => void, rootMargin = '100px') {
  if (!node || typeof IntersectionObserver === 'undefined') { onHit(); return; }
  const observer = new IntersectionObserver(entries => {
    if (entries.some(e => e.isIntersecting)) { onHit(); observer.disconnect(); }
  }, { rootMargin });
  observer.observe(node);
  return () => observer.disconnect();
}

const icons: Record<LibraryFile['type'], LucideIcon> = { workspace: Building2, folder: Folder, notebook: BookOpen, section: ListTree, page: FileText, canvas: LayoutDashboard, pdf: FileText, image: FileImage, video: FileVideo, audio: FileAudio, markdown: FileText, code: Code2, sheet: FileSpreadsheet, presentation: Presentation, document: FileText, archive: Archive };

export function FilePreviewCard({
  file, selected = false, onSelect, onOpen, onContextMenu, onToggleFavorite, onRestore, onPermanentDelete, onTagClick, onCustomizeCover,
}: {
  file: LibraryFile; selected?: boolean; onSelect?: () => void; onOpen?: () => void;
  onContextMenu?: (event: React.MouseEvent) => void; onToggleFavorite?: () => void; onRestore?: () => void;
  onPermanentDelete?: () => void; onTagClick?: (tag: string) => void; onCustomizeCover?: () => void;
}) {
  const Icon = icons[file.type], isTrash = Boolean(onRestore || onPermanentDelete);
  const stop = (fn?: () => void) => (e: React.MouseEvent) => { e.stopPropagation(); fn?.(); };

  const canDrag = !isTrash && isDraggableLibraryFileType(file.type);

  return (
    <article
      draggable={canDrag}
      onDragStart={canDrag ? event => setLibraryDragData(event, file) : undefined}
      onClick={onSelect}
      onDoubleClick={onOpen}
      onContextMenu={onContextMenu}
      className={`panvas-library-card panvas-fc-card group ${selected ? 'panvas-fc-card--sel' : ''}`}
    >
      <div className={`panvas-library-preview panvas-fc-preview ${file.type === 'workspace' || file.type === 'folder' || file.type === 'notebook' ? 'bg-panvas-bg-active' : 'bg-panvas-bg-secondary'}`}>
        <PreviewArt type={file.type} title={file.title} cover={file.cover} pdfDataId={file.pdfDataId} />
        <span className="panvas-card-badge panvas-fc-ic"><Icon size={14} /></span>
        <div className="panvas-fc-top">
          {!isTrash && onToggleFavorite && (
            <button type="button" onClick={stop(onToggleFavorite)} className={`panvas-card-badge transition-opacity focus-ring ${file.isFavorite ? 'text-panvas-accent-amber opacity-100' : 'text-panvas-text-tertiary opacity-0 hover:text-panvas-text-primary focus:opacity-100 group-hover:opacity-100'}`} aria-label={file.isFavorite ? 'Remove from favorites' : 'Add to favorites'}>
              <Star size={13} className={file.isFavorite ? 'fill-panvas-accent-amber text-panvas-accent-amber' : ''} />
            </button>
          )}
          {!isTrash && file.type === 'notebook' && onCustomizeCover && (
            <button type="button" onClick={stop(onCustomizeCover)} className="panvas-card-badge text-panvas-text-secondary opacity-0 transition-opacity hover:bg-panvas-bg-hover hover:text-panvas-text-primary focus:opacity-100 group-hover:opacity-100 focus-ring" aria-label={`Customize ${file.title} cover`}>
              <Palette size={13} />
            </button>
          )}
        </div>
      </div>

      <div className="panvas-fc-body">
        <div className="panvas-fc-head">
          <span className="panvas-fc-title" title={file.title}>{file.title}</span>
          {isTrash ? (
            <div className="flex items-center gap-1">
              {onRestore && <button type="button" onClick={stop(onRestore)} className="panvas-fc-restore focus-ring"><RotateCcw size={11} />Restore</button>}
              {onPermanentDelete && <button type="button" onClick={stop(onPermanentDelete)} className="panvas-lw-trash-del h-6 w-6 focus-ring" aria-label={`Delete ${file.title} permanently`}><Trash2 size={11} /></button>}
            </div>
          ) : <span className="panvas-fc-owner">{file.owner}</span>}
        </div>

        <div className="panvas-fc-meta"><span className="shrink-0">{file.modified}</span><span>·</span><span className="truncate">{file.size}</span></div>
        {file.originPath && <div className="panvas-fc-orig">{file.originPath}</div>}

        <div className="panvas-fc-tags">
          {file.tags.map(tag => onTagClick
            ? <button type="button" key={tag} onClick={stop(() => onTagClick(tag))} className="panvas-fc-tag panvas-fc-tag-btn focus-ring">{tag}</button>
            : <span key={tag} className="panvas-fc-tag">{tag}</span>)}
        </div>
      </div>
    </article>
  );
}

function PdfPreviewCardThumb({ pdfDataId }: { pdfDataId?: string }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => observeOnce(hostRef.current, () => setVisible(true)), []);
  const thumb = usePdfCoverThumbnail(pdfDataId, visible);
  return thumb.status === 'ready' && thumb.dataUrl
    ? <div ref={hostRef} className="panvas-fc-pwrap shadow-sm"><img src={thumb.dataUrl} alt="" className="h-full w-full object-cover object-top" draggable={false} /></div>
    : <div ref={hostRef} className="panvas-fc-pdf" />;
}

function PreviewArt({ type, title, cover, pdfDataId }: Pick<LibraryFile, 'type' | 'title' | 'cover' | 'pdfDataId'>) {
  if (type === 'canvas') return <div className="panvas-fc-canvas" />;
  if (type === 'notebook') return <NotebookCoverThumbnail title={title} cover={cover} />;
  if (type === 'pdf') return <PdfPreviewCardThumb pdfDataId={pdfDataId} />;
  if (type === 'code') return <pre className="panvas-fc-code">{'const map =\n  ideas.map()'}</pre>;
  if (type === 'sheet') return <div className="panvas-fc-grid">{Array.from({ length: 16 }, (_, i) => <span key={i} />)}</div>;
  if (type === 'presentation') return <div className="panvas-fc-box"><span className="h-5 w-14 rounded bg-panvas-bg-active" /></div>;
  if (type === 'document') return <div className="panvas-shelf-pdf"><div className="panvas-shelf-pdf-hdr"><span className="panvas-shelf-tag panvas-shelf-tag--blue">DOCX</span></div><div className="panvas-shelf-pdf-lines" aria-hidden="true" /></div>;
  if (type === 'image' || type === 'video') return <div className="panvas-fc-box"><span className="absolute inset-x-0 bottom-0 h-7 bg-panvas-bg-active/80" />{type === 'video' && <span className="relative border-y-[6px] border-l-[9px] border-y-transparent border-l-panvas-text-secondary" />}</div>;
  if (type === 'audio') return <div className="panvas-fc-bars">{[12, 25, 18, 34, 22, 39, 16, 28, 13].map((h, i) => <span key={i} style={{ height: h }} />)}</div>;
  const Icon = icons[type];
  return <Icon size={33} strokeWidth={1.2} className="text-panvas-text-tertiary" />;
}
