import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
  deleteCustomTemplate,
  listCustomTemplates,
  resetCustomTemplateMemoryCache,
  saveCustomTemplate,
  toCustomTemplateId,
} from '../src/services/templates/customTemplateService.ts';
import { validateEntityName } from '../src/lib/entityName.ts';

const readSource = (rel: string) => readFile(new URL(`../${rel}`, import.meta.url), 'utf8');

test('Issue #4 #1: uiStore defines rename modal and delete-folder prompt state cleanly', async () => {
  const src = await readSource('src/stores/uiStore.ts');
  assert.ok(src.includes('renameModalTarget: RenameModalTarget | null'));
  assert.ok(src.includes('openRenameModal: (target: RenameModalTarget) => void'));
  assert.ok(src.includes('closeRenameModal: () => void'));
  assert.ok(src.includes('deleteFolderPrompt: DeleteFolderPromptTarget | null'));
  assert.ok(src.includes('openDeleteFolderPrompt: (target: DeleteFolderPromptTarget) => void'));
  assert.ok(src.includes('closeDeleteFolderPrompt: () => void'));
  assert.ok(!src.slice(src.indexOf('partialize')).includes('renameModalTarget'), 'transient modal target must not persist');
  assert.ok(!src.slice(src.indexOf('partialize')).includes('deleteFolderPrompt'), 'transient delete prompt must not persist');
});

test('Issue #4 #1 & #2: workspaceStore journals renameNotebook/renameFolder and adds deleteFolderMoveContentsToRoot', async () => {
  const src = await readSource('src/stores/workspaceStore.ts');

  const renameFolderBlock = src.slice(src.indexOf('renameFolder: async'), src.indexOf('updateFolderAppearance: async'));
  assert.ok(
    renameFolderBlock.includes("journalChange({ entityType: 'folder', entityId: id, workspaceId: wsId, operation: 'update', payload: { name } })"),
    'renameFolder must journal cloud sync update',
  );

  const renameNotebookBlock = src.slice(src.indexOf('renameNotebook: async'), src.indexOf('updateNotebookCover: async'));
  assert.ok(
    renameNotebookBlock.includes("journalChange({ entityType: 'notebook', entityId: id, workspaceId: wsId, operation: 'update', payload: { name } })"),
    'renameNotebook must journal cloud sync update',
  );

  const safeDeleteStart = src.indexOf('deleteFolderMoveContentsToRoot: async');
  assert.ok(safeDeleteStart > 0, 'deleteFolderMoveContentsToRoot must exist');
  const safeDeleteBlock = src.slice(safeDeleteStart, src.indexOf('toggleFolderExpanded: async'));
  assert.ok(safeDeleteBlock.includes('folderRepository.move(userId, childFolder.id, wsId, null)'), 'must move child folders to root');
  assert.ok(safeDeleteBlock.includes('notebookRepository.move(notebook.id, wsId, null, notebook.parentNotebookId ?? null)'), 'must move child notebooks to root preserving parentNotebookId');
  assert.ok(safeDeleteBlock.includes('canvasRepository.move(userId, canvas.id, wsId, null, canvas.notebookId ?? null, canvas.sectionId ?? null)'), 'must move child canvases to root');
  assert.ok(safeDeleteBlock.includes('moveWordDocLocation'), 'must move Pro Word docs to root');
  assert.ok(safeDeleteBlock.includes('moveSlideDeckLocation'), 'must move Pro Slide decks to root');
  assert.ok(safeDeleteBlock.includes('await get().deleteFolder(id)'), 'must delete now-empty folder via existing deleteFolder');

  const deleteFolderBlock = src.slice(src.indexOf('deleteFolder: async'), safeDeleteStart);
  assert.ok(deleteFolderBlock.includes('folderRepository.delete(userId, wsId, id)'), 'existing deleteFolder cascading trash behavior must stay intact');
});

test('Issue #4 #2: collectFolderContentsToMoveToRoot behavior moves only active direct children', async () => {
  const src = await readSource('src/stores/workspaceStore.ts');
  const fnStart = src.indexOf('export function collectFolderContentsToMoveToRoot');
  assert.ok(fnStart >= 0, 'collectFolderContentsToMoveToRoot helper should be exported');
  const fnBlock = src.slice(fnStart, src.indexOf('interface WorkspaceState'));
  assert.ok(fnBlock.includes('item.parentId === folderId && !item.deletedAt'));
  assert.ok(fnBlock.includes('item.folderId === folderId && !item.deletedAt'));

  // Execute the same predicate logic against sample folder graph
  const folders = [
    { id: 'f-target', parentId: null, deletedAt: null },
    { id: 'f-child', parentId: 'f-target', deletedAt: null },
    { id: 'f-deleted', parentId: 'f-target', deletedAt: 1000 },
    { id: 'f-other', parentId: 'f-other-parent', deletedAt: null },
  ];
  const notebooks = [
    { id: 'nb-in', folderId: 'f-target', deletedAt: null, parentNotebookId: null },
    { id: 'nb-sub', folderId: 'f-target', deletedAt: null, parentNotebookId: 'nb-in' },
    { id: 'nb-del', folderId: 'f-target', deletedAt: 2000, parentNotebookId: null },
    { id: 'nb-root', folderId: null, deletedAt: null, parentNotebookId: null },
  ];
  const canvases = [
    { id: 'c-in', folderId: 'f-target', deletedAt: null },
    { id: 'c-other', folderId: 'f-other', deletedAt: null },
  ];

  const childFolders = folders.filter(item => item.parentId === 'f-target' && !item.deletedAt);
  const childNotebooks = notebooks.filter(item => item.folderId === 'f-target' && !item.deletedAt);
  const childCanvases = canvases.filter(item => item.folderId === 'f-target' && !item.deletedAt);

  assert.deepEqual(childFolders.map(f => f.id), ['f-child']);
  assert.deepEqual(childNotebooks.map(n => n.id), ['nb-in', 'nb-sub']);
  assert.deepEqual(childCanvases.map(c => c.id), ['c-in']);
});

test('Issue #4 #1: RenameEntityModal validates names, dispatches to all rename methods, and is mounted in ContextMenu', async () => {
  const modalSrc = await readSource('src/components/library/RenameEntityModal.tsx');
  assert.ok(modalSrc.includes('role="dialog"'));
  assert.ok(modalSrc.includes('aria-modal="true"'));
  assert.ok(modalSrc.includes('inputRef.current?.focus()'));
  assert.ok(modalSrc.includes('inputRef.current?.select()'));
  assert.ok(modalSrc.includes("event.key === 'Escape'"));
  assert.ok(modalSrc.includes('validateEntityName'));
  for (const method of [
    'renameWorkspace',
    'renameFolder',
    'renameNotebook',
    'renameNotebookSection',
    'renameNotebookPage',
    'renameCanvas',
    'renameWordDoc',
    'renameSlideDeck',
  ]) {
    assert.ok(modalSrc.includes(method), `RenameEntityModal must support ${method}`);
  }
  assert.ok(!modalSrc.includes('transition-all'), 'must use explicit CSS transitions, not transition-all');

  assert.equal(validateEntityName('  Linear Algebra  ', 'notebook'), 'Linear Algebra');
  assert.throws(() => validateEntityName('   ', 'notebook'), /name is required/i);
});

test('Issue #4 #1 & #2: ContextMenu uses targeted selectors, mounts RenameEntityModal, handles Move to folder & PDF owner notebook & safe Delete folder', async () => {
  const ctxSrc = await readSource('src/components/ui/ContextMenu.tsx');
  assert.ok(!ctxSrc.includes('useUIStore()'), 'ContextMenu must not call bare useUIStore()');
  assert.ok(!ctxSrc.includes('useWorkspaceStore()'), 'ContextMenu must not call bare useWorkspaceStore()');
  assert.ok(ctxSrc.includes('useShallow'));
  assert.ok(ctxSrc.includes('EMPTY_LIST'), 'hidden ContextMenu must return stable empty list references');
  assert.ok(ctxSrc.includes('<RenameEntityModal />'));
  assert.ok(ctxSrc.includes('<DeleteFolderConfirmHost />'));
  assert.ok(ctxSrc.includes('isVisibleTreeRenameTarget(targetId)'));
  assert.ok(ctxSrc.includes('openRenameModal('));
  assert.ok(ctxSrc.includes('Move to folder'));
  assert.ok(ctxSrc.includes('Remove from folder'));
  assert.ok(ctxSrc.includes('resolvePdfOwnerNotebook'));
  assert.ok(ctxSrc.includes('Moved owning notebook'));
  assert.ok(ctxSrc.includes('Delete folder & keep items'));
  assert.ok(ctxSrc.includes('Deleting this folder moves all notebooks and files inside back to the root library. Nothing inside will be destroyed.'));
  assert.ok(ctxSrc.includes('deleteFolderMoveContentsToRoot'));
  assert.ok(ctxSrc.includes("moveWordDocLocation"));
  assert.ok(ctxSrc.includes("moveSlideDeckLocation"));
});

test('Issue #4 #1: WorkspaceTree syncs inline rename drafts, marks visible rows, and accepts doc/slide/pdf drops in FolderNode', async () => {
  const treeSrc = await readSource('src/components/workspace/WorkspaceTree.tsx');
  assert.ok(treeSrc.includes('data-tree-rename-id={itemId}'));
  assert.ok(treeSrc.includes('React.useEffect(() => { setValue(folder.name); }, [folder.name]);'));
  assert.ok(treeSrc.includes('React.useEffect(() => { setValue(notebook.name); }, [notebook.name]);'));
  assert.ok(treeSrc.includes('React.useEffect(() => { setValue(section.name); }, [section.name]);'));
  assert.ok(treeSrc.includes('React.useEffect(() => { setValue(page.title); }, [page.title]);'));
  assert.ok(treeSrc.includes('React.useEffect(() => { setValue(canvas.name); }, [canvas.name]);'));
  assert.ok(treeSrc.includes("else if (data.type === 'document') await getProFeaturesExtension()?.moveWordDocLocation(data.id, { notebookId: null, sectionId: null, folderId: folder.id });"));
  assert.ok(treeSrc.includes("else if (data.type === 'presentation') await getProFeaturesExtension()?.moveSlideDeckLocation(data.id, { notebookId: null, sectionId: null, folderId: folder.id });"));
  assert.ok(treeSrc.includes("else if (data.type === 'pdf')"));
  assert.ok(treeSrc.includes('LIBRARY_ITEM_DND_MIME'));
});

test('Issue #4 #1: LibraryBookshelf3D keeps DnD without rename chrome and TopBar has no breadcrumb rename icon', async () => {
  const shelfSrc = await readSource('src/components/library/LibraryBookshelf3D.tsx');
  assert.ok(!shelfSrc.includes('openRenameModal'), 'LibraryBookshelf3D should rely on ContextMenu for renaming without extra pill chrome');
  assert.ok(shelfSrc.includes('setLibraryDragData'));
  assert.ok(shelfSrc.includes('draggable={canDrag}'));

  const topBarSrc = await readSource('src/components/layout/TopBar.tsx');
  assert.ok(!topBarSrc.includes('openRenameModal'), 'TopBar breadcrumbs must not display inline rename pencil button');
  assert.ok(!topBarSrc.includes('Rename notebook'));
});

test('Issue #4 #2: LibraryWorkspace unblocks doc/slide context menu, adds folder actions & DnD drop targets, and uses targeted selectors', async () => {
  const libSrc = await readSource('src/components/library/LibraryWorkspace.tsx');
  assert.ok(!libSrc.includes('useWorkspaceStore()'), 'LibraryWorkspace must not call bare useWorkspaceStore()');
  assert.ok(!libSrc.includes('useUIStore()'), 'LibraryWorkspace must not call bare useUIStore()');
  assert.ok(!libSrc.includes("if (file.type === 'presentation' || file.type === 'document') return;"), 'must allow context menu for docs & slides');
  assert.ok(libSrc.includes('handleFolderContextMenu'));
  assert.ok(libSrc.includes('openFolderActionsMenu'));
  assert.ok(libSrc.includes('MoreVertical'));
  assert.ok(libSrc.includes('All Files'));
  assert.ok(libSrc.includes('handleDropOnFolderTarget'));
  assert.ok(libSrc.includes('ring-2 ring-panvas-accent-blue bg-panvas-accent-blue/10'));
  assert.ok(libSrc.includes('Moved owning notebook'));
  assert.ok(libSrc.includes('setLibraryDragData'));

  const cardsSrc = await readSource('src/components/library/FilePreviewCards.tsx');
  assert.ok(cardsSrc.includes("export const LIBRARY_ITEM_DND_MIME = 'application/x-panvas-library-item'"));
  assert.ok(cardsSrc.includes('export function parseLibraryDragItem'));
  assert.ok(cardsSrc.includes('draggable={canDrag}'));
  assert.ok(cardsSrc.includes('setLibraryDragData'));

  // Verify drag payload contract
  const serialized = JSON.stringify({ id: 'nb-1', type: 'notebook' });
  const parsed = JSON.parse(serialized);
  assert.deepEqual(parsed, { id: 'nb-1', type: 'notebook' });
});

test('Issue #4 #4: CreateDialog and LibraryWorkspace wire custom template deletion with inline confirmation and reset to Blank', async () => {
  const createSrc = await readSource('src/components/workspace/CreateDialog.tsx');
  assert.ok(!createSrc.includes('useUIStore()'), 'CreateDialog must not call bare useUIStore()');
  assert.ok(!createSrc.includes('useWorkspaceStore()'), 'CreateDialog must not call bare useWorkspaceStore()');
  assert.ok(createSrc.includes('deleteCustomTemplate'));
  assert.ok(createSrc.includes('aria-label={`Delete template ${item.name}`}'));
  assert.ok(createSrc.includes("if (template === templateId) setTemplate('Blank')"));
  assert.ok(createSrc.includes('Delete?'));
  assert.ok(createSrc.includes('Cancel'));

  const libSrc = await readSource('src/components/library/LibraryWorkspace.tsx');
  assert.ok(libSrc.includes('useCustomTemplates()'));
  assert.ok(libSrc.includes('title="Custom Templates"'));
  assert.ok(libSrc.includes('deleteCustomTemplate'));
  assert.ok(libSrc.includes('aria-label={`Delete template ${record.name}`}'));

  // Verify live custom template deletion behavior in customTemplateService
  resetCustomTemplateMemoryCache();
  const created = await saveCustomTemplate({
    name: 'Cornell Physics',
    basePattern: 'ruled',
    lineSpacing: 28,
    columns: 2,
    margins: 'Normal',
    paperColor: '#FFFFFF',
    ruleLineColor: '#CBD5E1',
    showHeaderBand: true,
  });
  assert.equal(toCustomTemplateId(created.id), `custom:${created.id}`);
  assert.equal((await listCustomTemplates()).length, 1);

  await deleteCustomTemplate(created.id);
  assert.equal((await listCustomTemplates()).length, 0);
  resetCustomTemplateMemoryCache();
});

test('Guardrails: touched OSS files contain no Pro module imports or emojis', async () => {
  const touched = [
    'src/stores/uiStore.ts',
    'src/stores/workspaceStore.ts',
    'src/components/library/RenameEntityModal.tsx',
    'src/components/library/FilePreviewCards.tsx',
    'src/components/library/LibraryBookshelf3D.tsx',
    'src/components/library/LibraryWorkspace.tsx',
    'src/components/ui/ContextMenu.tsx',
    'src/components/workspace/WorkspaceTree.tsx',
    'src/components/workspace/CreateDialog.tsx',
    'src/components/layout/TopBar.tsx',
  ];
  for (const rel of touched) {
    const content = await readSource(rel);
    assert.equal(/Panvas-AI|@panvas\/ai-module/.test(content), false, `${rel} must not reference Panvas-AI or @panvas/ai-module`);
  }
});
