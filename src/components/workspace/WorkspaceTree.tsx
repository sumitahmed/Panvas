import React from 'react';
import { Bookmark, ChevronRight, FileText, Folder, FolderOpen, Layers, LayoutGrid, MoreHorizontal, Plus, Presentation, Star } from 'lucide-react';
import { useLocation } from 'wouter';
import { useWorkspaceStore } from '@/stores/workspaceStore';
import { useBookmarkStore } from '@/stores/bookmarkStore';
import { useUIStore } from '@/stores/uiStore';
import { useShallow } from 'zustand/react/shallow';
import type { Notebook, NotebookPage, NotebookSection } from '@/types/notebook';
import type { CanvasFile, Folder as WorkspaceFolder } from '@/types/workspace';
import { createNotebookExportTarget, createPageExportTarget, createSectionExportTarget } from '@/services/pdf/notebookExportTargets';
import { validateEntityName } from '@/lib/entityName';
import { NotebookCoverThumbnail } from '@/components/library/NotebookCoverThumbnail';
import { MAX_HIERARCHY_DEPTH } from '@/lib/hierarchyTree';
import { getProFeaturesExtension, useProExtensionRegistry } from '@/lib/proExtensionRegistry';
import { LIBRARY_ITEM_DND_MIME, parseLibraryDragItem } from '@/components/library/FilePreviewCards';

export type DropPosition = 'before' | 'inside' | 'after';

export function getReorderedIds(items: any[], draggedId: string, targetId: string, position: 'before' | 'after') {
  const filtered = items.filter(i => i.id !== draggedId);
  const targetIndex = filtered.findIndex(i => i.id === targetId);
  if (targetIndex === -1) return items.map(i => i.id);
  const draggedItem = items.find(i => i.id === draggedId);
  if (!draggedItem) return items.map(i => i.id);
  filtered.splice(position === 'before' ? targetIndex : targetIndex + 1, 0, draggedItem);
  return filtered.map(i => i.id);
}

interface OfficeTreeEntry {
  id: string;
  title: string;
  notebookId?: string | null;
  sectionId?: string | null;
}

const OfficeTreeContext = React.createContext<{
  wordDocs: OfficeTreeEntry[];
  slideDecks: OfficeTreeEntry[];
}>({ wordDocs: [], slideDecks: [] });

export const WorkspaceTree = React.memo(function WorkspaceTree({ workspaceId }: { workspaceId: string }) {
  const { folders, notebooks, canvasFiles } = useWorkspaceStore(useShallow(state => ({
    folders: state.folders,
    notebooks: state.notebooks,
    canvasFiles: state.canvasFiles,
  })));
  const { moveCanvas, moveNotebook, moveFolder, reorderItems } = useWorkspaceStore.getState();
  const [isDragOverRoot, setIsDragOverRoot] = React.useState(false);
  const inlineCreate = useUIStore(state => state.inlineCreate);
  const [officeItems, setOfficeItems] = React.useState<{ wordDocs: OfficeTreeEntry[]; slideDecks: OfficeTreeEntry[] }>({ wordDocs: [], slideDecks: [] });
  const { features: proFeatures } = useProExtensionRegistry();

  React.useEffect(() => {
    if (!proFeatures) {
      setOfficeItems({ wordDocs: [], slideDecks: [] });
      return;
    }
    let active = true;
    const loadDocs = () => {
      void proFeatures.listWordDocs(workspaceId).then(docs => {
        if (active) setOfficeItems(prev => ({ ...prev, wordDocs: docs.map(d => ({ id: d.id, title: d.title, notebookId: d.notebookId, sectionId: d.sectionId })) }));
      }).catch(() => {});
    };
    const loadDecks = () => {
      void proFeatures.listSlideDecks(workspaceId).then(decks => {
        if (active) setOfficeItems(prev => ({ ...prev, slideDecks: decks.map(d => ({ id: d.id, title: d.title, notebookId: d.notebookId, sectionId: d.sectionId })) }));
      }).catch(() => {});
    };
    loadDocs();
    loadDecks();
    const unsubDocs = proFeatures.subscribeWordDocs(loadDocs);
    const unsubDecks = proFeatures.subscribeSlideDecks(loadDecks);

    return () => {
      active = false;
      unsubDocs();
      unsubDecks();
    };
  }, [proFeatures, workspaceId]);

  const workspaceFolderIds = React.useMemo(
    () => new Set(folders.filter(folder => folder.workspaceId === workspaceId && !folder.deletedAt).map(folder => folder.id)),
    [folders, workspaceId],
  );
  const rootFolders = React.useMemo(
    () => folders.filter(
      folder => folder.workspaceId === workspaceId
        && (!folder.parentId || !workspaceFolderIds.has(folder.parentId)),
    ),
    [folders, workspaceId, workspaceFolderIds],
  );
  const workspaceNotebookIds = React.useMemo(
    () => new Set(notebooks.filter(n => n.workspaceId === workspaceId && !n.deletedAt).map(n => n.id)),
    [notebooks, workspaceId],
  );
  const rootNotebooks = React.useMemo(
    () => notebooks.filter(
      notebook => notebook.workspaceId === workspaceId
        && (!notebook.folderId || !workspaceFolderIds.has(notebook.folderId))
        && (!notebook.parentNotebookId || !workspaceNotebookIds.has(notebook.parentNotebookId)),
    ),
    [notebooks, workspaceId, workspaceFolderIds, workspaceNotebookIds],
  );
  const rootCanvases = React.useMemo(
    () => canvasFiles.filter(
      canvas => canvas.workspaceId === workspaceId
        && (!canvas.folderId || !workspaceFolderIds.has(canvas.folderId))
        && !canvas.notebookId
        && !canvas.sectionId,
    ),
    [canvasFiles, workspaceId, workspaceFolderIds],
  );

  const handleRootDrop = async (event: React.DragEvent) => {
    event.preventDefault();
    setIsDragOverRoot(false);
    const raw = event.dataTransfer.getData('application/json') || event.dataTransfer.getData(LIBRARY_ITEM_DND_MIME);
    if (!raw) return;
    try {
      const data = JSON.parse(raw);
      if (data.type === 'canvas') {
        const item = canvasFiles.find(c => c.id === data.id);
        if (item && (item.folderId !== null || item.notebookId !== null || item.sectionId !== null)) await moveCanvas(data.id, workspaceId, null, null, null);
      }
      else if (data.type === 'notebook') {
        const item = notebooks.find(n => n.id === data.id);
        if (item && (item.folderId !== null || item.parentNotebookId != null)) await moveNotebook(data.id, workspaceId, null, null);
      }
      else if (data.type === 'pdf') {
        const page = useWorkspaceStore.getState().notebookPages.find(p => p.id === data.id);
        const owner = page ? notebooks.find(n => n.id === page.notebookId) : undefined;
        if (owner && (owner.folderId !== null || owner.parentNotebookId != null)) {
          await moveNotebook(owner.id, owner.workspaceId, null, null);
          useUIStore.getState().showToast(`Moved owning notebook "${owner.name}" to root library.`, 'info');
        }
      }
      else if (data.type === 'folder') {
        const item = folders.find(f => f.id === data.id);
        if (item && item.parentId !== null) await moveFolder(data.id, workspaceId, null);
      }
      else if (data.type === 'document') {
        await getProFeaturesExtension()?.moveWordDocLocation(data.id, { notebookId: null, sectionId: null, folderId: null });
      }
      else if (data.type === 'presentation') {
        await getProFeaturesExtension()?.moveSlideDeckLocation(data.id, { notebookId: null, sectionId: null, folderId: null });
      }
    } catch (error) {
      useUIStore.getState().showToast(error instanceof Error ? error.message : 'Could not move item.', 'error');
    }
  };

  return (
    <OfficeTreeContext.Provider value={officeItems}>
      <div
        onDragOver={(e) => { e.preventDefault(); setIsDragOverRoot(true); }}
        onDragLeave={() => setIsDragOverRoot(false)}
        onDrop={handleRootDrop}
        className={`min-h-[28px] rounded ${isDragOverRoot ? 'bg-panvas-bg-hover/60 outline outline-1 outline-dashed outline-panvas-border-strong' : ''}`}
      >
        {rootFolders.map(folder => <FolderNode key={folder.id} folder={folder} depth={0} />)}
        {rootNotebooks.map(notebook => <NotebookNode key={notebook.id} notebook={notebook} depth={0} />)}
        {rootCanvases.map(canvas => <CanvasNode key={canvas.id} canvas={canvas} depth={0} />)}
        {inlineCreate?.type === 'canvas' && !inlineCreate.parentId && <InlineCreateRow type="canvas" depth={0} />}
        {rootFolders.length === 0 && rootNotebooks.length === 0 && rootCanvases.length === 0 && !inlineCreate && (
          <div className="px-2 py-3 text-center text-xs text-panvas-text-tertiary">Empty workspace</div>
        )}
      </div>
    </OfficeTreeContext.Provider>
  );
});

const FolderNode = React.memo(function FolderNode({ folder, depth }: { folder: WorkspaceFolder; depth: number }) {
  const { folders, notebooks, canvasFiles } = useWorkspaceStore(useShallow(state => ({
    folders: state.folders,
    notebooks: state.notebooks,
    canvasFiles: state.canvasFiles,
  })));
  const { toggleFolderExpanded, moveCanvas, renameFolder, moveNotebook, moveFolder, reorderItems } = useWorkspaceStore.getState();
  const isRenaming = useUIStore(state => state.renamingId === folder.id);
  const inlineCreate = useUIStore(state => state.inlineCreate);
  const { openContextMenu, setRenamingId } = useUIStore.getState();
  const [value, setValue] = React.useState(folder.name);
  React.useEffect(() => { setValue(folder.name); }, [folder.name]);
  const save = async () => { if (value.trim() && value !== folder.name) await renameFolder(folder.id, value.trim()); setRenamingId(null); };

  const childFolders = React.useMemo(() => folders.filter(item => item.parentId === folder.id), [folders, folder.id]);
  const workspaceNotebookIds = React.useMemo(
    () => new Set(notebooks.filter(n => n.workspaceId === folder.workspaceId && !n.deletedAt).map(n => n.id)),
    [notebooks, folder.workspaceId],
  );
  const childNotebooks = React.useMemo(
    () => notebooks.filter(
      item => item.folderId === folder.id
        && (!item.parentNotebookId || !workspaceNotebookIds.has(item.parentNotebookId)),
    ),
    [notebooks, folder.id, workspaceNotebookIds],
  );
  const childCanvases = React.useMemo(
    () => canvasFiles.filter(item => item.folderId === folder.id && !item.notebookId && !item.sectionId),
    [canvasFiles, folder.id],
  );
  const isExpanded = folder.isExpanded !== false;

  const handleDropItem = async (data: any, position: DropPosition) => {
    try {
      if (position === 'inside') {
        if (data.type === 'canvas') await moveCanvas(data.id, folder.workspaceId, folder.id, null, null);
        else if (data.type === 'notebook') await moveNotebook(data.id, folder.workspaceId, folder.id, null);
        else if (data.type === 'pdf') {
          const page = useWorkspaceStore.getState().notebookPages.find(p => p.id === data.id);
          const owner = page ? notebooks.find(n => n.id === page.notebookId) : undefined;
          if (owner) {
            await moveNotebook(owner.id, owner.workspaceId, folder.id, null);
            useUIStore.getState().showToast(`Moved owning notebook "${owner.name}" to "${folder.name}".`, 'info');
          }
        }
        else if (data.type === 'folder' && data.id !== folder.id) await moveFolder(data.id, folder.workspaceId, folder.id);
        else if (data.type === 'document') await getProFeaturesExtension()?.moveWordDocLocation(data.id, { notebookId: null, sectionId: null, folderId: folder.id });
        else if (data.type === 'presentation') await getProFeaturesExtension()?.moveSlideDeckLocation(data.id, { notebookId: null, sectionId: null, folderId: folder.id });
      } else {
        if (data.type !== 'folder') return;
        const siblings = folders.filter(f => f.workspaceId === folder.workspaceId && f.parentId === folder.parentId);
        const reorderedIds = getReorderedIds(siblings, data.id, folder.id, position);
        const draggedItem = folders.find(f => f.id === data.id);
        if (draggedItem && draggedItem.parentId !== folder.parentId) {
          await moveFolder(data.id, folder.workspaceId, folder.parentId);
        }
        await reorderItems('folder', reorderedIds);
      }
    } catch (error) {
      useUIStore.getState().showToast(error instanceof Error ? error.message : 'Could not move item.', 'error');
    }
  };

  return (
    <div>
      <TreeRow
        itemId={folder.id}
        groupId={`tree-children-${folder.id}`}
        name={folder.name}
        depth={depth}
        expanded={isExpanded}
        badge={childFolders.length + childNotebooks.length + childCanvases.length || undefined}
        onClick={() => toggleFolderExpanded(folder.id)}
        onToggle={() => toggleFolderExpanded(folder.id)}
        onContextMenu={(event) => openContextMenu(event.clientX, event.clientY, folder.id, 'folder')}
        draggable
        onDragStart={(event) => event.dataTransfer.setData('application/json', JSON.stringify({ type: 'folder', id: folder.id }))}
        onDropItem={handleDropItem}
        acceptsDropInside
        icon={isExpanded ? <FolderOpen size={15} className="text-panvas-text-secondary" /> : <Folder size={15} className="text-panvas-text-tertiary" />}
        label={isRenaming ? <input autoFocus value={value} onChange={event => setValue(event.target.value)} onBlur={save} onKeyDown={event => { if (event.key === 'Enter') save(); if (event.key === 'Escape') setRenamingId(null); }} onClick={event => event.stopPropagation()} className="w-full bg-transparent outline-none" /> : folder.name}
      />
      <Collapsible id={`tree-children-${folder.id}`} depth={depth} open={isExpanded || (inlineCreate?.parentType === 'folder' && inlineCreate.parentId === folder.id)}>
        {childFolders.map(item => <FolderNode key={item.id} folder={item} depth={depth + 1} />)}
        {childNotebooks.map(item => <NotebookNode key={item.id} notebook={item} depth={depth + 1} />)}
        {childCanvases.map(item => <CanvasNode key={item.id} canvas={item} depth={depth + 1} />)}
        {inlineCreate?.type === 'canvas' && inlineCreate.parentType === 'folder' && inlineCreate.parentId === folder.id && <InlineCreateRow type="canvas" depth={depth + 1} />}
      </Collapsible>
    </div>
  );
});

const NotebookNode = React.memo(function NotebookNode({ notebook, depth }: { notebook: Notebook; depth: number }) {
  const [, navigate] = useLocation();
  const { notebooks, notebookSections, notebookPages, canvasFiles, isActive } = useWorkspaceStore(useShallow(state => ({
    notebooks: state.notebooks,
    notebookSections: state.notebookSections,
    notebookPages: state.notebookPages,
    canvasFiles: state.canvasFiles,
    isActive: state.activeNotebookId === notebook.id,
  })));
  const { toggleNotebookExpanded, setActiveNotebook, renameNotebook, moveNotebookSection, moveCanvas, reorderItems, moveNotebook } = useWorkspaceStore.getState();
  const isRenaming = useUIStore(state => state.renamingId === notebook.id);
  const inlineCreate = useUIStore(state => state.inlineCreate);
  const { openContextMenu, setRenamingId } = useUIStore.getState();
  const [value, setValue] = React.useState(notebook.name);
  React.useEffect(() => { setValue(notebook.name); }, [notebook.name]);
  const save = async () => { if (value.trim() && value !== notebook.name) await renameNotebook(notebook.id, value.trim()); setRenamingId(null); };

  const childNotebooks = React.useMemo(
    () => notebooks.filter(item => item.workspaceId === notebook.workspaceId && item.parentNotebookId === notebook.id),
    [notebooks, notebook.workspaceId, notebook.id],
  );
  const allNotebookSections = React.useMemo(
    () => notebookSections.filter(section => section.notebookId === notebook.id),
    [notebookSections, notebook.id],
  );
  const nbSectionIds = React.useMemo(
    () => new Set(allNotebookSections.map(s => s.id)),
    [allNotebookSections],
  );
  const rootSections = React.useMemo(
    () => allNotebookSections.filter(section => !section.parentSectionId || !nbSectionIds.has(section.parentSectionId)),
    [allNotebookSections, nbSectionIds],
  );
  const childCanvases = React.useMemo(
    () => canvasFiles.filter(canvas => canvas.notebookId === notebook.id && !canvas.sectionId),
    [canvasFiles, notebook.id],
  );
  const pagesBySection = React.useMemo(() => {
    const map = new Map<string, NotebookPage[]>();
    for (const section of allNotebookSections) map.set(section.id, []);
    for (const page of notebookPages) {
      const list = map.get(page.sectionId);
      if (list) list.push(page);
    }
    return map;
  }, [allNotebookSections, notebookPages]);

  const handleNotebookClick = async () => {
    // Last-opened writes and tree expansion share native workspace metadata.
    // Finish activation before publishing the expansion update.
    await setActiveNotebook(notebook.id);
    const current = useWorkspaceStore.getState();
    if (current.activeNotebookId !== notebook.id || current.activeWorkspaceId !== notebook.workspaceId) return;
    if (!current.notebooks.find(item => item.id === notebook.id)?.isExpanded) {
      toggleNotebookExpanded(notebook.id);
    }
    navigate('/app');
  };

  const handleDropItem = async (data: any, position: DropPosition) => {
    try {
      if (position === 'inside') {
        if (data.type === 'notebook' && data.id !== notebook.id) {
          await moveNotebook(data.id, notebook.workspaceId, notebook.folderId, notebook.id);
        } else if (data.type === 'section') {
          await moveNotebookSection(data.id, notebook.workspaceId, notebook.id, null);
        } else if (data.type === 'canvas') {
          await moveCanvas(data.id, notebook.workspaceId, null, notebook.id, null);
        }
      } else {
        if (data.type !== 'notebook') return;
        const siblings = notebooks.filter(
          n => n.workspaceId === notebook.workspaceId
            && n.folderId === notebook.folderId
            && (n.parentNotebookId ?? null) === (notebook.parentNotebookId ?? null),
        );
        const reorderedIds = getReorderedIds(siblings, data.id, notebook.id, position);
        const draggedItem = notebooks.find(n => n.id === data.id);
        if (draggedItem && (draggedItem.folderId !== notebook.folderId || (draggedItem.parentNotebookId ?? null) !== (notebook.parentNotebookId ?? null))) {
          await moveNotebook(data.id, notebook.workspaceId, notebook.folderId, notebook.parentNotebookId ?? null);
        }
        await reorderItems('notebook', reorderedIds);
      }
    } catch (error) {
      useUIStore.getState().showToast(error instanceof Error ? error.message : 'Could not move item.', 'error');
    }
  };

  return (
    <div>
      <TreeRow
        itemId={notebook.id}
        groupId={`tree-children-${notebook.id}`}
        name={notebook.name}
        depth={depth}
        active={isActive}
        ancestor
        expanded={notebook.isExpanded}
        badge={(childNotebooks.length + rootSections.length) || undefined}
        onClick={handleNotebookClick}
        onToggle={async () => { await setActiveNotebook(notebook.id); const current = useWorkspaceStore.getState(); if (current.activeNotebookId === notebook.id && current.activeWorkspaceId === notebook.workspaceId) await toggleNotebookExpanded(notebook.id); }}
        onContextMenu={(event) => openContextMenu(
          event.clientX,
          event.clientY,
          notebook.id,
          'notebook',
          createNotebookExportTarget(notebook),
        )}
        draggable
        onDragStart={(event) => event.dataTransfer.setData('application/json', JSON.stringify({ type: 'notebook', id: notebook.id }))}
        onDropItem={handleDropItem}
        acceptsDropInside
        rowVariant="notebook"
        icon={<NotebookCoverThumbnail title={notebook.name} cover={notebook.cover} variant="mini" />}
        label={isRenaming ? <input autoFocus value={value} onChange={event => setValue(event.target.value)} onBlur={save} onKeyDown={event => { if (event.key === 'Enter') save(); if (event.key === 'Escape') setRenamingId(null); }} onClick={event => event.stopPropagation()} className="w-full bg-transparent outline-none" /> : notebook.name}
        trailing={notebook.isPinned ? <Star size={12} className="text-panvas-accent-amber fill-panvas-accent-amber" /> : undefined}
      />
      <Collapsible id={`tree-children-${notebook.id}`} depth={depth} open={notebook.isExpanded || (inlineCreate?.parentType === 'notebook' && inlineCreate.parentId === notebook.id)}>
        {childNotebooks.map(sub => <NotebookNode key={sub.id} notebook={sub} depth={depth + 1} />)}
        {rootSections.map(section => <SectionNode key={section.id} section={section} pages={pagesBySection.get(section.id) ?? []} depth={depth + 1} />)}
        {childCanvases.map(canvas => <CanvasNode key={canvas.id} canvas={canvas} depth={depth + 1} />)}
        {inlineCreate?.type === 'canvas' && inlineCreate.parentType === 'notebook' && inlineCreate.parentId === notebook.id && <InlineCreateRow type="canvas" depth={depth + 1} />}
        {childNotebooks.length === 0 && rootSections.length === 0 && childCanvases.length === 0 && !(inlineCreate?.parentType === 'notebook' && inlineCreate.parentId === notebook.id) && <TreeEmptyState depth={depth + 1} label="No items" />}
      </Collapsible>
    </div>
  );
});

const SectionNode = React.memo(function SectionNode({ section, pages, depth }: { section: NotebookSection; pages: NotebookPage[]; depth: number }) {
  const [, navigate] = useLocation();
  const { notebooks, notebookSections, notebookPages, canvasFiles, isActive } = useWorkspaceStore(useShallow(state => ({
    notebooks: state.notebooks,
    notebookSections: state.notebookSections,
    notebookPages: state.notebookPages,
    canvasFiles: state.canvasFiles,
    isActive: state.activeNotebookSectionId === section.id,
  })));
  const { toggleNotebookSectionExpanded, setActiveNotebookSection, renameNotebookSection, moveNotebookPage, moveCanvas, reorderItems, moveNotebookSection } = useWorkspaceStore.getState();
  const isRenaming = useUIStore(state => state.renamingId === section.id);
  const inlineCreate = useUIStore(state => state.inlineCreate);
  const { openContextMenu, setRenamingId } = useUIStore.getState();
  const [value, setValue] = React.useState(section.name);
  React.useEffect(() => { setValue(section.name); }, [section.name]);
  const save = async () => { if (value.trim() && value !== section.name) await renameNotebookSection(section.id, value.trim()); setRenamingId(null); };

  const workspaceId = notebooks.find(n => n.id === section.notebookId)?.workspaceId || '';
  const { wordDocs, slideDecks } = React.useContext(OfficeTreeContext);
  const childSections = React.useMemo(
    () => notebookSections.filter(s => s.notebookId === section.notebookId && s.parentSectionId === section.id),
    [notebookSections, section.notebookId, section.id],
  );
  const childCanvases = React.useMemo(
    () => canvasFiles.filter(canvas => canvas.sectionId === section.id),
    [canvasFiles, section.id],
  );
  const childWordDocs = React.useMemo(
    () => wordDocs.filter(doc => doc.sectionId === section.id),
    [wordDocs, section.id],
  );
  const childSlideDecks = React.useMemo(
    () => slideDecks.filter(deck => deck.sectionId === section.id),
    [slideDecks, section.id],
  );

  const handleSectionClick = async () => {
    await setActiveNotebookSection(section.id);
    const current = useWorkspaceStore.getState();
    if (current.activeNotebookSectionId !== section.id || current.activeWorkspaceId !== workspaceId) return;
    if (!current.notebookSections.find(item => item.id === section.id)?.isExpanded) {
      toggleNotebookSectionExpanded(section.id);
    }
    navigate('/app');
  };

  const handleDropItem = async (data: any, position: DropPosition) => {
    try {
      if (position === 'inside') {
        if (data.type === 'section' && data.id !== section.id) {
          await moveNotebookSection(data.id, workspaceId, section.notebookId, section.id);
        } else if (data.type === 'page') {
          await moveNotebookPage(data.id, workspaceId, section.id);
        } else if (data.type === 'canvas') {
          await moveCanvas(data.id, workspaceId, null, null, section.id); // For section canvases, Notebook ancestry is derived
        } else if (data.type === 'document') {
          await getProFeaturesExtension()?.moveWordDocLocation(data.id, { notebookId: section.notebookId, sectionId: section.id, folderId: null });
        } else if (data.type === 'presentation') {
          await getProFeaturesExtension()?.moveSlideDeckLocation(data.id, { notebookId: section.notebookId, sectionId: section.id, folderId: null });
        }
      } else {
        if (data.type !== 'section') return;
        const siblings = notebookSections.filter(
          s => s.notebookId === section.notebookId && (s.parentSectionId ?? null) === (section.parentSectionId ?? null),
        );
        const reorderedIds = getReorderedIds(siblings, data.id, section.id, position);
        const draggedItem = notebookSections.find(s => s.id === data.id);
        if (draggedItem && (draggedItem.notebookId !== section.notebookId || (draggedItem.parentSectionId ?? null) !== (section.parentSectionId ?? null))) {
          await moveNotebookSection(data.id, workspaceId, section.notebookId, section.parentSectionId ?? null);
        }
        await reorderItems('section', reorderedIds);
      }
    } catch (error) {
      useUIStore.getState().showToast(error instanceof Error ? error.message : 'Could not move item.', 'error');
    }
  };

  return (
    <div>
      <TreeRow
        itemId={section.id}
        groupId={`tree-children-${section.id}`}
        name={section.name}
        depth={depth}
        active={isActive}
        ancestor
        expanded={section.isExpanded}
        badge={(childSections.length + pages.length + childWordDocs.length + childSlideDecks.length) || undefined}
        onClick={handleSectionClick}
        onToggle={async () => { await setActiveNotebookSection(section.id); const current = useWorkspaceStore.getState(); if (current.activeNotebookSectionId === section.id && current.activeWorkspaceId === workspaceId) await toggleNotebookSectionExpanded(section.id); }}
        onContextMenu={(event) => {
          const notebook = notebooks.find(item => item.id === section.notebookId);
          openContextMenu(
            event.clientX,
            event.clientY,
            section.id,
            'section',
            notebook ? createSectionExportTarget(section, notebook) : null,
          );
        }}
        draggable
        onDragStart={(event) => event.dataTransfer.setData('application/json', JSON.stringify({ type: 'section', id: section.id, notebookId: section.notebookId }))}
        onDropItem={handleDropItem}
        acceptsDropInside
        icon={<Layers size={16} className="text-panvas-text-tertiary" />}
        label={isRenaming ? <input autoFocus value={value} onChange={event => setValue(event.target.value)} onBlur={save} onKeyDown={event => { if (event.key === 'Enter') save(); if (event.key === 'Escape') setRenamingId(null); }} onClick={event => event.stopPropagation()} className="w-full bg-transparent outline-none" /> : section.name}
      />
      <Collapsible id={`tree-children-${section.id}`} depth={depth} open={section.isExpanded || inlineCreate?.parentId === section.id}>
        {childSections.map(sub => <SectionNode key={sub.id} section={sub} pages={notebookPages.filter(p => p.sectionId === sub.id)} depth={depth + 1} />)}
        {pages.map(page => <PageNode key={page.id} page={page} depth={depth + 1} />)}
        {childWordDocs.map(doc => <OfficeTreeNode key={doc.id} item={doc} kind="document" depth={depth + 1} />)}
        {childSlideDecks.map(deck => <OfficeTreeNode key={deck.id} item={deck} kind="presentation" depth={depth + 1} />)}
        {childCanvases.map(canvas => <CanvasNode key={canvas.id} canvas={canvas} depth={depth + 1} />)}
        {inlineCreate?.parentId === section.id && inlineCreate.parentType !== 'folder' && inlineCreate.parentType !== 'notebook' && <InlineCreateRow type={inlineCreate.type} depth={depth + 1} sectionId={section.id} />}
        {childSections.length === 0 && pages.length === 0 && childWordDocs.length === 0 && childSlideDecks.length === 0 && childCanvases.length === 0 && inlineCreate?.parentId !== section.id && <TreeEmptyState depth={depth + 1} label="No items" />}
      </Collapsible>
    </div>
  );
});

const OfficeTreeNode = React.memo(function OfficeTreeNode({
  item,
  kind,
  depth,
}: {
  item: OfficeTreeEntry;
  kind: 'document' | 'presentation';
  depth: number;
}) {
  const [location, navigate] = useLocation();
  const route = kind === 'document' ? `/app/docs/${item.id}` : `/app/slides/${item.id}`;
  const isActive = location === route;
  const isRenaming = useUIStore(state => state.renamingId === item.id);
  const { openContextMenu, setRenamingId, showToast } = useUIStore.getState();
  const [value, setValue] = React.useState(item.title);
  React.useEffect(() => { setValue(item.title); }, [item.title]);

  const save = async () => {
    const trimmed = value.trim();
    if (trimmed && trimmed !== item.title) {
      try {
        if (kind === 'document') {
          await getProFeaturesExtension()?.renameWordDoc(item.id, trimmed);
        } else {
          await getProFeaturesExtension()?.renameSlideDeck(item.id, trimmed);
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Rename failed.', 'error');
      }
    }
    setRenamingId(null);
  };

  return (
    <TreeRow
      itemId={item.id}
      name={item.title}
      depth={depth}
      active={isActive}
      onClick={() => navigate(route)}
      onContextMenu={(event) => openContextMenu(event.clientX, event.clientY, item.id, kind)}
      draggable
      onDragStart={(event) => event.dataTransfer.setData('application/json', JSON.stringify({ type: kind, id: item.id, sectionId: item.sectionId }))}
      icon={
        kind === 'document'
          ? <FileText size={14} className="text-panvas-accent-blue" />
          : <Presentation size={14} className="text-panvas-accent-amber" />
      }
      trailing={
        <span
          className={`shrink-0 rounded px-1 font-mono text-[9px] font-semibold tracking-wider ${
            kind === 'document'
              ? 'bg-panvas-accent-blue/15 text-panvas-accent-blue'
              : 'bg-panvas-accent-amber/15 text-panvas-accent-amber'
          }`}
        >
          {kind === 'document' ? 'DOCX' : 'PPTX'}
        </span>
      }
      label={isRenaming ? <input autoFocus value={value} onChange={event => setValue(event.target.value)} onBlur={() => void save()} onKeyDown={event => { if (event.key === 'Enter') void save(); if (event.key === 'Escape') setRenamingId(null); }} onClick={event => event.stopPropagation()} className="w-full bg-transparent outline-none" /> : item.title}
    />
  );
});

const PageNode = React.memo(function PageNode({ page, depth }: { page: NotebookPage; depth: number }) {
  const [, navigate] = useLocation();
  const isActive = useWorkspaceStore(state => state.activePageId === page.id);
  const isRenaming = useUIStore(state => state.renamingId === page.id);
  const isBookmarked = useBookmarkStore(state => state.isBookmarked(page.notebookId, page.id));
  const { setActivePage, renameNotebookPage, moveNotebookPage, reorderItems } = useWorkspaceStore.getState();
  const { openContextMenu, setRenamingId } = useUIStore.getState();
  const [value, setValue] = React.useState(page.title);
  React.useEffect(() => { setValue(page.title); }, [page.title]);
  const save = async () => { if (value.trim() && value !== page.title) await renameNotebookPage(page.id, value.trim()); setRenamingId(null); };

  const handleDropItem = async (data: any, position: DropPosition) => {
    if (position === 'inside') return;
    if (data.type !== 'page') return;
    const { notebooks, notebookSections, notebookPages } = useWorkspaceStore.getState();
    const section = notebookSections.find(item => item.id === page.sectionId);
    const workspaceId = notebooks.find(item => item.id === section?.notebookId)?.workspaceId ?? '';
    const siblings = notebookPages.filter(p => p.sectionId === page.sectionId);
    const reorderedIds = getReorderedIds(siblings, data.id, page.id, position);
    const draggedItem = notebookPages.find(p => p.id === data.id);
    if (draggedItem && draggedItem.sectionId !== page.sectionId) {
      await moveNotebookPage(data.id, workspaceId, page.sectionId);
    }
    await reorderItems('page', reorderedIds);
  };

  const isPdf = page.type === 'pdf';

  return (
    <TreeRow
      itemId={page.id}
      name={page.title}
      depth={depth}
      active={isActive}
      onClick={() => {
        setActivePage(page.id);
        navigate('/app');
      }}
      onContextMenu={(event) => {
        const { notebooks, notebookSections } = useWorkspaceStore.getState();
        const section = notebookSections.find(item => item.id === page.sectionId);
        const notebook = notebooks.find(item => item.id === section?.notebookId);
        openContextMenu(event.clientX, event.clientY, page.id, 'page', section && notebook ? createPageExportTarget(page, section, notebook) : null);
      }}
      draggable
      onDragStart={(event) => event.dataTransfer.setData('application/json', JSON.stringify({ type: 'page', id: page.id, sectionId: page.sectionId }))}
      onDropItem={handleDropItem}
      icon={
        isPdf
          ? <FileText size={14} className="text-panvas-accent-rose" />
          : <FileText size={15} className="text-panvas-text-tertiary" />
      }
      trailing={
        isPdf || isBookmarked ? (
          <span className="flex shrink-0 items-center gap-1">
            {isBookmarked && (
              <Bookmark size={12} className="text-panvas-accent-blue fill-panvas-accent-blue shrink-0" aria-label="Bookmarked page" />
            )}
            {isPdf && (
              <span className="shrink-0 rounded px-1 font-mono text-[9px] font-semibold tracking-wider bg-panvas-accent-rose/15 text-panvas-accent-rose">
                PDF
              </span>
            )}
          </span>
        ) : undefined
      }
      label={isRenaming ? <input autoFocus value={value} onChange={event => setValue(event.target.value)} onBlur={save} onKeyDown={event => { if (event.key === 'Enter') save(); if (event.key === 'Escape') setRenamingId(null); }} onClick={event => event.stopPropagation()} className="w-full bg-transparent outline-none" /> : page.title}
    />
  );
});

const CanvasNode = React.memo(function CanvasNode({ canvas, depth }: { canvas: CanvasFile; depth: number }) {
  const [, navigate] = useLocation();
  const isActive = useWorkspaceStore(state => state.activeCanvasId === canvas.id);
  const isRenaming = useUIStore(state => state.renamingId === canvas.id);
  const { setActiveCanvas, renameCanvas, moveCanvas, reorderItems } = useWorkspaceStore.getState();
  const { openContextMenu, setRenamingId } = useUIStore.getState();
  const [value, setValue] = React.useState(canvas.name);
  React.useEffect(() => { setValue(canvas.name); }, [canvas.name]);
  const save = async () => { if (value.trim() && value !== canvas.name) await renameCanvas(canvas.id, value.trim()); setRenamingId(null); };

  const handleDropItem = async (data: any, position: DropPosition) => {
    if (position === 'inside') return;
    if (data.type !== 'canvas') return;
    const { canvasFiles } = useWorkspaceStore.getState();
    const siblings = canvasFiles.filter(c => c.workspaceId === canvas.workspaceId && c.folderId === canvas.folderId && c.notebookId === canvas.notebookId && c.sectionId === canvas.sectionId);
    const reorderedIds = getReorderedIds(siblings, data.id, canvas.id, position);
    const draggedItem = canvasFiles.find(c => c.id === data.id);
    if (draggedItem && (draggedItem.folderId !== canvas.folderId || draggedItem.notebookId !== canvas.notebookId || draggedItem.sectionId !== canvas.sectionId)) {
      await moveCanvas(data.id, canvas.workspaceId, canvas.folderId, canvas.notebookId || null, canvas.sectionId || null);
    }
    await reorderItems('canvas', reorderedIds);
  };

  return (
    <TreeRow
      itemId={canvas.id}
        name={canvas.name}
      depth={depth}
      active={isActive}
      onClick={() => {
        setActiveCanvas(canvas.id);
        navigate('/app');
      }}
      onContextMenu={(event) => openContextMenu(event.clientX, event.clientY, canvas.id, 'canvas')}
      draggable
      onDragStart={(event) => event.dataTransfer.setData('application/json', JSON.stringify({ type: 'canvas', id: canvas.id }))}
      onDropItem={handleDropItem}
      icon={<LayoutGrid size={16} className="text-panvas-text-tertiary" />}
      label={isRenaming ? <input autoFocus value={value} onChange={event => setValue(event.target.value)} onBlur={save} onKeyDown={event => { if (event.key === 'Enter') save(); if (event.key === 'Escape') setRenamingId(null); }} onClick={event => event.stopPropagation()} className="w-full bg-transparent outline-none" /> : canvas.name}
      trailing={canvas.isPinned ? <Star size={12} className="text-panvas-accent-amber fill-panvas-accent-amber" /> : undefined}
    />
  );
});

const InlineCreateRow = React.memo(function InlineCreateRow({ type, depth, sectionId }: { type: 'page' | 'canvas'; depth: number; sectionId?: string }) {
  const [, navigate] = useLocation();
  const { createNotebookPage, createCanvas, setActivePage, setActiveCanvas } = useWorkspaceStore.getState();
  const inlineCreate = useUIStore(state => state.inlineCreate);
  const { closeInlineCreate, showToast } = useUIStore.getState();
  const [value, setValue] = React.useState(type === 'page' ? 'New page' : 'New canvas');
  const inputRef = React.useRef<HTMLInputElement>(null);
  const committingRef = React.useRef(false);

  React.useEffect(() => { inputRef.current?.focus(); inputRef.current?.select(); }, []);
  const commit = async () => {
    if (committingRef.current) return;
    try {
      const name = validateEntityName(value.trim(), type);
      committingRef.current = true;
      if (type === 'page') {
        const targetSection = sectionId ?? inlineCreate?.parentId;
        if (!targetSection) throw new Error('Select a section first.');
        const created = await createNotebookPage(targetSection, name);
        setActivePage(created.id);
      } else {
        const parentId = inlineCreate?.parentId ?? null;
        const parentType = inlineCreate?.parentType ?? null;
        const created = await createCanvas(parentType === 'folder' ? parentId : null, parentType === 'notebook' ? parentId : null, parentType === 'section' ? parentId : sectionId ?? null, name);
        setActiveCanvas(created.id);
      }
      closeInlineCreate();
      navigate('/app');
    } catch (error) {
      committingRef.current = false;
      showToast(error instanceof Error ? error.message : `Couldn't create ${type}.`, 'error');
      inputRef.current?.focus();
    }
  };

  const visualDepth = Math.min(depth, MAX_HIERARCHY_DEPTH);
  return <div className="flex h-7 items-center gap-1.5 rounded bg-panvas-bg-hover pr-2" style={{ paddingLeft: `${(visualDepth + 1) * 14 + 26}px` }}>
    {type === 'page'
      ? <FileText size={15} className="shrink-0 text-panvas-text-tertiary" aria-hidden="true" />
      : <LayoutGrid size={15} className="shrink-0 text-panvas-text-tertiary" aria-hidden="true" />}
    <input ref={inputRef} value={value} onChange={event => setValue(event.target.value)} aria-label={`${type === 'page' ? 'Page' : 'Canvas'} name`} className="min-w-0 flex-1 bg-transparent text-xs text-panvas-text-primary outline-none" onBlur={() => { if (!committingRef.current) closeInlineCreate(); }} onKeyDown={event => {
      if (event.key === 'Enter') { event.preventDefault(); void commit(); }
      if (event.key === 'Escape') { event.preventDefault(); closeInlineCreate(); }
    }} />
  </div>;
});

function TreeRow({ itemId, groupId, name, depth, label, icon, rowVariant = 'default', expanded, active = false, ancestor = false, onClick, onToggle, onContextMenu, trailing, badge, draggable, onDragStart, onDropItem, acceptsDropInside = false }: { itemId: string; groupId?: string; name: string; depth: number; label: React.ReactNode; icon: React.ReactNode; rowVariant?: 'default' | 'notebook'; expanded?: boolean; active?: boolean; ancestor?: boolean; onClick?: () => void; onToggle?: () => void; onContextMenu?: (event: React.MouseEvent) => void; trailing?: React.ReactNode; badge?: number; draggable?: boolean; onDragStart?: (event: React.DragEvent) => void; onDropItem?: (data: any | null, position: DropPosition, files?: FileList) => void; acceptsDropInside?: boolean }) {
  const activate = () => onClick?.();
  const [dragPosition, setDragPosition] = React.useState<DropPosition | null>(null);
  const ref = React.useRef<HTMLDivElement>(null);

  // The drop position is derived from the event's own geometry, never from the
  // hover state: a quick flick-drag can release the button before React commits
  // the dragover update, and a stale/null position silently swallowed the drop.
  const computeDropPosition = (e: React.DragEvent): DropPosition => {
    if (!ref.current) return 'inside';
    const rect = ref.current.getBoundingClientRect();
    const y = e.clientY - rect.top;
    if (y < rect.height * 0.25) return 'before';
    if (y > rect.height * 0.75) return 'after';
    return acceptsDropInside ? 'inside' : (y < rect.height / 2 ? 'before' : 'after');
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragPosition(computeDropPosition(e));
  };

  const handleDragLeave = () => setDragPosition(null);

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const pos = computeDropPosition(e);
    setDragPosition(null);
    const raw = e.dataTransfer.getData('application/json') || e.dataTransfer.getData(LIBRARY_ITEM_DND_MIME);
    if (!raw && (!e.dataTransfer.files || e.dataTransfer.files.length === 0)) return;
    try {
      const data = raw ? (parseLibraryDragItem(raw) ?? JSON.parse(raw)) : null;
      onDropItem?.(data, pos, e.dataTransfer.files);
    } catch {}
  };

  let dragClass = '';
  if (dragPosition === 'before') dragClass = 'before:absolute before:inset-x-2 before:top-0 before:h-px before:bg-panvas-text-primary';
  else if (dragPosition === 'after') dragClass = 'before:absolute before:inset-x-2 before:bottom-0 before:h-px before:bg-panvas-text-primary';
  else if (dragPosition === 'inside') dragClass = 'bg-panvas-bg-hover';

  const visualDepth = Math.min(depth, MAX_HIERARCHY_DEPTH);

  return (
    <div
      ref={ref}
      data-tree-id={itemId}
      data-tree-rename-id={itemId}
      role="treeitem"
      aria-level={depth + 2}
      aria-expanded={onToggle ? Boolean(expanded) : undefined}
      aria-owns={expanded ? groupId : undefined}
      aria-selected={active && !ancestor}
      aria-current={active && !ancestor ? 'page' : undefined}
      aria-label={name}
      data-state={active ? ancestor ? 'ancestor' : 'selected' : undefined}
      tabIndex={active && !ancestor ? 0 : -1}
      onClick={activate}
      onKeyDown={event => { if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); activate(); } }}
      onContextMenu={onContextMenu}
      draggable={draggable}
      onDragStart={onDragStart}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className={`panvas-tree-row relative ${rowVariant === 'notebook' ? 'min-h-[38px] py-1.5' : ''} ${dragClass}`}
      style={{ paddingLeft: `${(visualDepth + 1) * 14 + 6}px` }}
    >
      {onToggle ? (
        <button
          type="button"
          data-tree-toggle
          tabIndex={-1}
          aria-label={`${expanded ? 'Collapse' : 'Expand'} ${name}`}
          title={`${expanded ? 'Collapse' : 'Expand'} ${name}`}
          onClick={event => { event.stopPropagation(); onToggle(); }}
          className="flex h-4 w-4 shrink-0 items-center justify-center rounded text-panvas-text-tertiary hover:text-panvas-text-primary focus-ring"
        >
          <ChevronRight size={13} className={expanded ? 'rotate-90' : ''} />
        </button>
      ) : (
        <span className="w-4 shrink-0" />
      )}
      <span className={`flex shrink-0 items-center justify-center ${rowVariant === 'notebook' ? 'w-6' : 'w-4'}`} aria-hidden="true">{icon}</span>
      <span className="min-w-0 flex-1 truncate text-left" title={name}>{label}</span>
      {badge !== undefined && <span className="text-[10px] tabular-nums text-panvas-text-tertiary">{badge}</span>}
      {trailing}
      <button
        type="button"
        tabIndex={-1}
        onClick={event => { event.stopPropagation(); onContextMenu?.(event); }}
        className="panvas-tree-actions flex h-5 w-5 shrink-0 items-center justify-center text-panvas-text-tertiary hover:bg-panvas-bg-active focus-ring"
        aria-label={`More actions for ${name}`}
        title={`More actions for ${name}`}
      >
        <MoreHorizontal size={13} />
      </button>
    </div>
  );
}

function Collapsible({ id, open, depth, children }: { id: string; open: boolean; depth: number; children: React.ReactNode }) {
  const visualDepth = Math.min(depth, MAX_HIERARCHY_DEPTH);
  return open ? <div id={id} role="group" className="panvas-tree-branch" style={{ '--tree-guide-left': `${(visualDepth + 1) * 14 + 14}px` } as React.CSSProperties}>{children}</div> : null;
}

function TreeEmptyState({ depth, label }: { depth: number; label: string }) {
  const visualDepth = Math.min(depth, MAX_HIERARCHY_DEPTH);
  return <div className="h-7 pr-2 text-[11px] leading-7 text-panvas-text-tertiary" style={{ paddingLeft: `${(visualDepth + 1) * 14 + 26}px` }}>{label}</div>;
}
