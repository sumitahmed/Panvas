import assert from 'node:assert/strict';
import test from 'node:test';
import type { Notebook, NotebookSection } from '../src/types/notebook.ts';
import {
  MAX_HIERARCHY_DEPTH,
  buildNotebookTree,
  buildSectionTree,
  collapseBreadcrumbSegments,
  getDescendantNotebookIds,
  getDescendantSectionIds,
  getNestingDepth,
  getNotebookAncestorChain,
  getSectionAncestorChain,
  getSubtreeHeight,
  wouldCreateNotebookCycle,
  wouldCreateSectionCycle,
  type BreadcrumbSegment,
} from '../src/lib/hierarchyTree.ts';
import {
  backfillLegacyHierarchyLinksToDisk,
  deleteHierarchyLinks,
  getAllHierarchyLinks,
  hydrateNotebookParents,
  hydrateSectionParents,
  resetMemoryHierarchyLinks,
  setNotebookParentLink,
  setSectionParentLink,
  type HierarchyBackfillChange,
} from '../src/services/storage/hierarchyLinksStore.ts';
import { readFile, mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { loadCanonicalPayloadOnDisk, scanWorkspaceOnDisk } from '../electron/services/cloudSyncWorker.mjs';
import {
  getTrashRoots,
  markDeletedByAncestor,
  markDirectlyDeleted,
  type TrashWorkspaceData,
} from '../src/services/library/trashModel.ts';
import {
  buildWorkspaceBackup,
  parseWorkspaceBackup,
  remapWorkspaceBackup,
  serializeWorkspaceBackup,
  validateWorkspaceBackup,
  type BackupSource,
} from '../src/services/backup/backupService.ts';
import {
  getSlideDeckBackupAdapter,
  registerSlideDeckBackupAdapter,
} from '../src/services/backup/backupExtensions.ts';

function nb(
  id: string,
  overrides: Partial<Notebook> = {},
): Notebook {
  return {
    id,
    workspaceId: 'ws-1',
    folderId: null,
    parentNotebookId: null,
    name: id,
    createdAt: 1,
    updatedAt: 1,
    order: 0,
    isExpanded: true,
    userId: null,
    deletedAt: null,
    ...overrides,
  };
}

function sec(
  id: string,
  overrides: Partial<NotebookSection> = {},
): NotebookSection {
  return {
    id,
    notebookId: 'nb-1',
    parentSectionId: null,
    name: id,
    createdAt: 1,
    updatedAt: 1,
    order: 0,
    isExpanded: true,
    userId: null,
    deletedAt: null,
    ...overrides,
  };
}

test('buildNotebookTree orders siblings, builds multi-level hierarchy, and promotes orphans', () => {
  const notebooks: Notebook[] = [
    nb('nb-b', { order: 2, createdAt: 10 }),
    nb('nb-a', { order: 1, createdAt: 20 }),
    nb('nb-a1', { parentNotebookId: 'nb-a', order: 1 }),
    nb('nb-a1a', { parentNotebookId: 'nb-a1', order: 0 }),
    nb('nb-a0', { parentNotebookId: 'nb-a', order: 0 }),
    // Orphans: missing parent, deleted parent, cross-workspace parent
    nb('nb-orphan-missing', { parentNotebookId: 'does-not-exist', order: 3 }),
    nb('nb-deleted-parent', { deletedAt: 500 }),
    nb('nb-orphan-deleted', { parentNotebookId: 'nb-deleted-parent', order: 4 }),
    nb('nb-foreign', { workspaceId: 'ws-2' }),
    nb('nb-orphan-cross-ws', { parentNotebookId: 'nb-foreign', order: 5 }),
  ];

  const tree = buildNotebookTree(notebooks, { workspaceId: 'ws-1' });
  assert.deepEqual(
    tree.map(node => node.item.id),
    ['nb-a', 'nb-b', 'nb-orphan-missing', 'nb-orphan-deleted', 'nb-orphan-cross-ws'],
  );
  assert.equal(tree[0].depth, 0);
  assert.deepEqual(tree[0].children.map(c => c.item.id), ['nb-a0', 'nb-a1']);
  assert.equal(tree[0].children[1].depth, 1);
  assert.deepEqual(tree[0].children[1].children.map(c => c.item.id), ['nb-a1a']);
  assert.equal(tree[0].children[1].children[0].depth, 2);
});

test('buildSectionTree builds multi-level sections, breaks cycles, and promotes cross-notebook orphans', () => {
  const sections: NotebookSection[] = [
    sec('s-root', { order: 0 }),
    sec('s-child', { parentSectionId: 's-root', order: 0 }),
    sec('s-grand', { parentSectionId: 's-child', order: 0 }),
    sec('s-foreign', { notebookId: 'nb-2' }),
    sec('s-cross-nb-orphan', { parentSectionId: 's-foreign', order: 1 }),
    // Pure cycle should not disappear
    sec('s-cyc-1', { parentSectionId: 's-cyc-2', order: 2 }),
    sec('s-cyc-2', { parentSectionId: 's-cyc-1', order: 3 }),
  ];

  const tree = buildSectionTree(sections, 'nb-1');
  assert.equal(tree[0].item.id, 's-root');
  assert.equal(tree[0].children[0].item.id, 's-child');
  assert.equal(tree[0].children[0].children[0].item.id, 's-grand');
  const flatIds = new Set<string>();
  const walk = (nodes: typeof tree) => {
    for (const node of nodes) {
      flatIds.add(node.item.id);
      walk(node.children);
    }
  };
  walk(tree);
  assert.deepEqual(flatIds, new Set(['s-root', 's-child', 's-grand', 's-cross-nb-orphan', 's-cyc-1', 's-cyc-2']));
});

test('wouldCreateNotebookCycle and wouldCreateSectionCycle catch self, direct, and 3-level descendants', () => {
  const notebooks = [
    nb('n0'),
    nb('n1', { parentNotebookId: 'n0' }),
    nb('n2', { parentNotebookId: 'n1' }),
    nb('n3', { parentNotebookId: 'n2' }),
    nb('n-other'),
  ];
  assert.equal(wouldCreateNotebookCycle('n0', 'n0', notebooks), true);
  assert.equal(wouldCreateNotebookCycle('n0', 'n1', notebooks), true);
  assert.equal(wouldCreateNotebookCycle('n0', 'n3', notebooks), true);
  assert.equal(wouldCreateNotebookCycle('n3', 'n-other', notebooks), false);
  assert.equal(wouldCreateNotebookCycle('n3', null, notebooks), false);

  const sections = [
    sec('s0'),
    sec('s1', { parentSectionId: 's0' }),
    sec('s2', { parentSectionId: 's1' }),
    sec('s3', { parentSectionId: 's2' }),
    sec('s-other'),
  ];
  assert.equal(wouldCreateSectionCycle('s0', 's0', sections), true);
  assert.equal(wouldCreateSectionCycle('s0', 's1', sections), true);
  assert.equal(wouldCreateSectionCycle('s0', 's3', sections), true);
  assert.equal(wouldCreateSectionCycle('s3', 's-other', sections), false);
});

test('MAX_HIERARCHY_DEPTH (6) enforces depth + subtreeHeight budget when reparenting subtrees', () => {
  assert.equal(MAX_HIERARCHY_DEPTH, 6);
  const notebooks = [
    nb('d0'),
    nb('d1', { parentNotebookId: 'd0' }),
    nb('d2', { parentNotebookId: 'd1' }),
    nb('d3', { parentNotebookId: 'd2' }),
    nb('d4', { parentNotebookId: 'd3' }),
    nb('d5', { parentNotebookId: 'd4' }),
    // Separate subtree of height 2 (root -> child -> grandchild)
    nb('sub-root'),
    nb('sub-child', { parentNotebookId: 'sub-root' }),
    nb('sub-grand', { parentNotebookId: 'sub-child' }),
  ];

  assert.equal(getNestingDepth('d0', notebooks, 'notebook'), 0);
  assert.equal(getNestingDepth('d5', notebooks, 'notebook'), 5);
  assert.equal(getSubtreeHeight('sub-root', notebooks, 'notebook'), 2);
  assert.equal(getSubtreeHeight('sub-grand', notebooks, 'notebook'), 0);

  // Moving sub-root (height 2) under d3 (depth 3) produces max depth 3 + 1 + 2 = 6 >= MAX_HIERARCHY_DEPTH -> disallowed
  const depthUnderD3 = getNestingDepth('d3', notebooks, 'notebook') + 1 + getSubtreeHeight('sub-root', notebooks, 'notebook');
  assert.equal(depthUnderD3 < MAX_HIERARCHY_DEPTH, false);

  // Moving sub-root (height 2) under d2 (depth 2) produces max depth 2 + 1 + 2 = 5 < MAX_HIERARCHY_DEPTH -> allowed
  const depthUnderD2 = getNestingDepth('d2', notebooks, 'notebook') + 1 + getSubtreeHeight('sub-root', notebooks, 'notebook');
  assert.equal(depthUnderD2 < MAX_HIERARCHY_DEPTH, true);

  assert.deepEqual(getDescendantNotebookIds('sub-root', notebooks), ['sub-child', 'sub-grand']);
});

test('ancestor chains and collapseBreadcrumbSegments preserve root-to-target path and middle collapse', () => {
  const notebooks = [
    nb('nb-0'),
    nb('nb-1', { parentNotebookId: 'nb-0' }),
    nb('nb-2', { parentNotebookId: 'nb-1' }),
  ];
  const sections = [
    sec('sec-0', { notebookId: 'nb-2' }),
    sec('sec-1', { notebookId: 'nb-2', parentSectionId: 'sec-0' }),
  ];

  assert.deepEqual(getNotebookAncestorChain('nb-2', notebooks).map(n => n.id), ['nb-0', 'nb-1', 'nb-2']);
  assert.deepEqual(getNotebookAncestorChain('nb-2', notebooks, false).map(n => n.id), ['nb-0', 'nb-1']);
  assert.deepEqual(getSectionAncestorChain('sec-1', sections).map(s => s.id), ['sec-0', 'sec-1']);
  assert.deepEqual(getDescendantSectionIds('sec-0', sections), ['sec-1']);

  const shortSegs: BreadcrumbSegment[] = [
    { id: '1', name: 'One', type: 'notebook' },
    { id: '2', name: 'Two', type: 'section' },
    { id: '3', name: 'Three', type: 'page' },
  ];
  const shortView = collapseBreadcrumbSegments(shortSegs, 4);
  assert.equal(shortView.leading.length, 3);
  assert.equal(shortView.collapsed.length, 0);
  assert.equal(shortView.trailing.length, 0);

  const longSegs: BreadcrumbSegment[] = [
    { id: 'f1', name: 'Folder', type: 'folder' },
    { id: 'n0', name: 'Parent NB', type: 'notebook' },
    { id: 'n1', name: 'Sub NB', type: 'notebook' },
    { id: 's0', name: 'Parent Sec', type: 'section' },
    { id: 's1', name: 'Sub Sec', type: 'section' },
    { id: 'p1', name: 'Page 1', type: 'page' },
  ];
  const longView = collapseBreadcrumbSegments(longSegs, 4);
  assert.deepEqual(longView.leading.map(s => s.id), ['f1']);
  assert.deepEqual(longView.collapsed.map(s => s.id), ['n0', 'n1']);
  assert.deepEqual(longView.trailing.map(s => s.id), ['s0', 's1', 'p1']);
});

test('getTrashRoots hides deleted child sub-notebooks and sub-sections under deleted ancestors', () => {
  const ws: TrashWorkspaceData = {
    workspaces: [{ id: 'ws-1', deletedAt: null }],
    folders: [],
    canvasFiles: [],
    notebooks: [
      markDirectlyDeleted({ id: 'nb-root', workspaceId: 'ws-1', folderId: null, parentNotebookId: null }, 100),
      markDeletedByAncestor({ id: 'nb-child', workspaceId: 'ws-1', folderId: null, parentNotebookId: 'nb-root' }, 100, 'nb-root'),
      markDeletedByAncestor({ id: 'nb-grand', workspaceId: 'ws-1', folderId: null, parentNotebookId: 'nb-child' }, 100, 'nb-root'),
      { id: 'nb-live', workspaceId: 'ws-1', folderId: null, parentNotebookId: null, deletedAt: null },
    ],
    notebookSections: [
      markDeletedByAncestor({ id: 'sec-under-deleted-nb', notebookId: 'nb-child', parentSectionId: null }, 100, 'nb-root'),
      markDirectlyDeleted({ id: 'sec-root-del', notebookId: 'nb-live', parentSectionId: null }, 200),
      markDeletedByAncestor({ id: 'sec-child-del', notebookId: 'nb-live', parentSectionId: 'sec-root-del' }, 200, 'sec-root-del'),
      { id: 'sec-live', notebookId: 'nb-live', parentSectionId: null, deletedAt: null },
      markDirectlyDeleted({ id: 'sec-independent-del', notebookId: 'nb-live', parentSectionId: 'sec-live' }, 300),
    ],
    notebookPages: [],
  };

  const roots = getTrashRoots(ws);
  assert.deepEqual(roots.notebooks.map(n => n.id), ['nb-root']);
  assert.deepEqual(roots.sections.map(s => s.id), ['sec-root-del', 'sec-independent-del']);
});

test('backup validation & remap preserves nested parents, rejects cycles, and stays compatible with legacy backups', () => {
  const source: BackupSource = {
    workspace: { id: 'ws-1', name: 'Tree', createdAt: 1, updatedAt: 2, isPinned: false, syncStatus: 'local', userId: null, deletedAt: null },
    folders: [],
    notebooks: [
      nb('nb-root', { order: 0 }),
      nb('nb-child', { parentNotebookId: 'nb-root', order: 1 }),
    ],
    sections: [
      sec('sec-root', { notebookId: 'nb-child', order: 0 }),
      sec('sec-child', { notebookId: 'nb-child', parentSectionId: 'sec-root', order: 1 }),
    ],
    pages: [
      { id: 'page-1', notebookId: 'nb-child', sectionId: 'sec-child', title: 'Nested Page', createdAt: 1, updatedAt: 2, order: 0, userId: null },
    ],
    canvases: [],
    pagePayloads: {
      'page-1': { drawing: { objects: [] }, content: { type: 'doc', content: [{ type: 'paragraph' }] } },
    },
    canvasPayloads: {},
  };

  const built = buildWorkspaceBackup(source, 555);
  const parsed = parseWorkspaceBackup(serializeWorkspaceBackup(built));
  let idx = 0;
  const restored = remapWorkspaceBackup(parsed, { idFactory: prefix => `${prefix}-r-${++idx}`, now: 777 });
  const restoredRootNb = restored.notebooks.find(n => n.name === 'nb-root')!;
  const restoredChildNb = restored.notebooks.find(n => n.name === 'nb-child')!;
  const restoredRootSec = restored.sections.find(s => s.name === 'sec-root')!;
  const restoredChildSec = restored.sections.find(s => s.name === 'sec-child')!;

  assert.equal(restoredChildNb.parentNotebookId, restoredRootNb.id);
  assert.equal(restoredChildSec.parentSectionId, restoredRootSec.id);
  assert.notEqual(restoredChildNb.parentNotebookId, 'nb-root');
  assert.notEqual(restoredChildSec.parentSectionId, 'sec-root');

  // Reject cyclic parentNotebookId
  const cyclicNbBackup = structuredClone(built);
  cyclicNbBackup.notebooks[0].parentNotebookId = cyclicNbBackup.notebooks[1].id;
  assert.throws(() => validateWorkspaceBackup(cyclicNbBackup), /notebook relationships are invalid/);

  // Reject cyclic parentSectionId
  const cyclicSecBackup = structuredClone(built);
  cyclicSecBackup.sections[0].parentSectionId = cyclicSecBackup.sections[1].id;
  assert.throws(() => validateWorkspaceBackup(cyclicSecBackup), /section relationships are invalid/);

  // Backward compatibility: v1/v2 without parentNotebookId / parentSectionId
  const legacy = structuredClone(built);
  delete legacy.notebooks[0].parentNotebookId;
  delete legacy.notebooks[1].parentNotebookId;
  delete legacy.sections[0].parentSectionId;
  delete legacy.sections[1].parentSectionId;
  const legacyParsed = parseWorkspaceBackup(serializeWorkspaceBackup(legacy));
  assert.equal(legacyParsed.notebooks.length, 2);

  // SlideDeckBackupAdapter hook round-trip
  try {
    registerSlideDeckBackupAdapter({
      validate: (input) => {
        if (!Array.isArray(input)) throw new Error('bad slideDecks');
        return input as unknown[];
      },
      remap: (decks, wsMap, idFactory) => decks.map((d: any) => ({
        ...d,
        id: idFactory('deck'),
        workspaceId: wsMap.get(d.workspaceId) ?? d.workspaceId,
      })),
      exportForWorkspace: async () => [],
      importForWorkspace: async () => {},
    });
    assert.ok(getSlideDeckBackupAdapter());
    const withDecks = buildWorkspaceBackup({
      ...source,
      slideDecks: [{ id: 'deck-1', workspaceId: 'ws-1', title: 'Lecture 1' }],
    });
    let deckSeq = 0;
    const remappedWithDecks = remapWorkspaceBackup(withDecks, { idFactory: p => `${p}-x-${++deckSeq}` });
    assert.equal((remappedWithDecks.slideDecks?.[0] as any).workspaceId, remappedWithDecks.workspace.id);
    assert.notEqual((remappedWithDecks.slideDecks?.[0] as any).id, 'deck-1');
  } finally {
    registerSlideDeckBackupAdapter(null);
  }
});

test('hierarchyLinksStore persists, hydrates, deletes, and preserves existing parent fields', async () => {
  resetMemoryHierarchyLinks();
  await setNotebookParentLink('nb-child', 'nb-root');
  await setSectionParentLink('sec-child', 'sec-root');

  const links = await getAllHierarchyLinks();
  assert.equal(links.notebookParents.get('nb-child'), 'nb-root');
  assert.equal(links.sectionParents.get('sec-child'), 'sec-root');

  const rawNotebooks: Notebook[] = [
    { ...nb('nb-root'), parentNotebookId: undefined },
    { ...nb('nb-child'), parentNotebookId: undefined },
    nb('nb-explicit', { parentNotebookId: 'nb-custom' }),
  ];
  const hydratedNotebooks = await hydrateNotebookParents(rawNotebooks);
  assert.equal(hydratedNotebooks.find(n => n.id === 'nb-child')?.parentNotebookId, 'nb-root');
  assert.equal(hydratedNotebooks.find(n => n.id === 'nb-explicit')?.parentNotebookId, 'nb-custom');

  const rawSections: NotebookSection[] = [
    { ...sec('sec-root'), parentSectionId: undefined },
    { ...sec('sec-child'), parentSectionId: undefined },
  ];
  const hydratedSections = await hydrateSectionParents(rawSections);
  assert.equal(hydratedSections.find(s => s.id === 'sec-child')?.parentSectionId, 'sec-root');

  await deleteHierarchyLinks('notebook', ['nb-child']);
  await deleteHierarchyLinks('section', ['sec-child']);
  const afterDelete = await getAllHierarchyLinks();
  assert.equal(afterDelete.notebookParents.has('nb-child'), false);
  assert.equal(afterDelete.sectionParents.has('sec-child'), false);
});

test('backfillLegacyHierarchyLinksToDisk persists legacy Desktop links once and notifies Cloud Sync', async () => {
  resetMemoryHierarchyLinks();
  await setNotebookParentLink('nb-sem', 'nb-embedded');
  await setSectionParentLink('sec-mod1', 'sec-yt');
  await setSectionParentLink('sec-mod2', 'sec-yt');

  const nbUpdates: Array<{ wsId: string; id: string; updates: { parentNotebookId: string | null } }> = [];
  const secUpdates: Array<{ wsId: string; id: string; updates: { parentSectionId: string | null } }> = [];
  const syncChanges: HierarchyBackfillChange[] = [];

  const api = {
    notebook: {
      update: async (wsId: string, id: string, updates: { parentNotebookId: string | null }) => {
        nbUpdates.push({ wsId, id, updates });
      },
    },
    notebookSection: {
      update: async (wsId: string, id: string, updates: { parentSectionId: string | null }) => {
        secUpdates.push({ wsId, id, updates });
      },
    },
  };

  const rawNotebooks: Notebook[] = [
    { ...nb('nb-embedded', { workspaceId: 'ws-7th' }), parentNotebookId: undefined },
    { ...nb('nb-sem', { workspaceId: 'ws-7th' }), parentNotebookId: undefined },
    // Already persisted on disk -> must not be overwritten or dirtied
    nb('nb-already-synced', { workspaceId: 'ws-7th', parentNotebookId: null }),
  ];
  const rawSections: NotebookSection[] = [
    { ...sec('sec-yt', { notebookId: 'nb-sem' }), parentSectionId: undefined },
    { ...sec('sec-mod1', { notebookId: 'nb-sem' }), parentSectionId: undefined },
    { ...sec('sec-mod2', { notebookId: 'nb-sem' }), parentSectionId: undefined },
  ];

  const first = await backfillLegacyHierarchyLinksToDisk(rawNotebooks, rawSections, {
    api,
    onBackfilled: (change) => syncChanges.push(change),
  });
  assert.deepEqual(first, { notebooksBackfilled: 1, sectionsBackfilled: 2 });
  assert.deepEqual(nbUpdates, [{ wsId: 'ws-7th', id: 'nb-sem', updates: { parentNotebookId: 'nb-embedded' } }]);
  assert.deepEqual(secUpdates, [
    { wsId: 'ws-7th', id: 'sec-mod1', updates: { parentSectionId: 'sec-yt' } },
    { wsId: 'ws-7th', id: 'sec-mod2', updates: { parentSectionId: 'sec-yt' } },
  ]);
  assert.equal(syncChanges.length, 3);

  // Idempotent on subsequent loads in the same session
  const second = await backfillLegacyHierarchyLinksToDisk(rawNotebooks, rawSections, { api });
  assert.deepEqual(second, { notebooksBackfilled: 0, sectionsBackfilled: 0 });
  assert.equal(nbUpdates.length, 1);
  assert.equal(secUpdates.length, 2);
});

test('Electron IPC allowlists and Cloud Sync disk scan preserve nested notebooks, sections, and folders for Web parity', async () => {
  const domainHandlers = await readFile(path.resolve('electron/ipc/domain-handlers.ts'), 'utf8');
  assert.match(domainHandlers, /'notebook:update': \[[^\]]*'parentNotebookId'/);
  assert.match(domainHandlers, /'notebookSection:update': \[[^\]]*'parentSectionId'/);
  assert.match(domainHandlers, /'parentNotebookId', 'sectionId', 'parentSectionId'/);

  const workspaceDb = await readFile(path.resolve('src/database/workspaceDB.ts'), 'utf8');
  assert.match(workspaceDb, /getAllFolders[\s\S]*?\(f\.userId \?\? null\) === \(userId \?\? null\)/);
  assert.match(workspaceDb, /getFoldersByWorkspace[\s\S]*?\(f\.userId \?\? null\) === \(userId \?\? null\)/);

  const workspaceTree = await readFile(path.resolve('src/components/workspace/WorkspaceTree.tsx'), 'utf8');
  assert.match(workspaceTree, /workspaceFolderIds/);

  // Verify cloudSyncWorker disk scan emits exact parentNotebookId / parentSectionId / folder.parentId
  const tempRoot = await mkdtemp(path.join(tmpdir(), 'panvas-hierarchy-sync-'));
  try {
    const panvasDir = path.join(tempRoot, '.panvas');
    await mkdir(panvasDir, { recursive: true });
    const workspaceJson = {
      id: 'ws-7th',
      name: '7th Sem',
      createdAt: 1,
      updatedAt: 2,
      deletedAt: null,
      folders: [
        { id: 'f-root', workspaceId: 'ws-7th', parentId: null, name: 'Courses', order: 0, createdAt: 1, updatedAt: 2, deletedAt: null },
        { id: 'f-child', workspaceId: 'ws-7th', parentId: 'f-root', name: 'ECE', order: 1, createdAt: 1, updatedAt: 2, deletedAt: null },
      ],
      notebooks: [
        { id: 'nb-embedded', workspaceId: 'ws-7th', folderId: 'f-child', parentNotebookId: null, name: 'Embedded System', order: 0, createdAt: 1, updatedAt: 2, deletedAt: null },
        { id: 'nb-sem', workspaceId: 'ws-7th', folderId: 'f-child', parentNotebookId: 'nb-embedded', name: 'SEMESTER', order: 1, createdAt: 1, updatedAt: 2, deletedAt: null },
      ],
      notebookSections: [
        { id: 'sec-exam', notebookId: 'nb-sem', parentSectionId: null, name: 'exam pdf', order: 0, createdAt: 1, updatedAt: 2, deletedAt: null },
        { id: 'sec-yt', notebookId: 'nb-sem', parentSectionId: null, name: 'youtube videos', order: 1, createdAt: 1, updatedAt: 2, deletedAt: null },
        { id: 'sec-mod1', notebookId: 'nb-sem', parentSectionId: 'sec-yt', name: 'mod1', order: 2, createdAt: 1, updatedAt: 2, deletedAt: null },
        { id: 'sec-mod2', notebookId: 'nb-sem', parentSectionId: 'sec-yt', name: 'mod2', order: 3, createdAt: 1, updatedAt: 2, deletedAt: null },
      ],
      notebookPages: [],
      canvasFiles: [],
    };
    await writeFile(path.join(panvasDir, 'workspace.json'), JSON.stringify(workspaceJson, null, 2), 'utf8');

    const workerCtx = {
      workspaceId: 'ws-7th',
      workspaceDir: tempRoot,
      isDeletedWorkspace: false,
      assetReadDirs: [],
    };
    const scanned = await scanWorkspaceOnDisk(workerCtx);

    const loadEntityJson = async (entity: any) => {
      const loaded = await loadCanonicalPayloadOnDisk(workerCtx, entity.directUploadSpec);
      assert.ok(loaded && loaded.bytes, `expected payload bytes for ${entity.entityType}:${entity.entityId}`);
      assert.equal(loaded.hash, entity.precomputedHash);
      return JSON.parse(new TextDecoder().decode(loaded.bytes));
    };

    const syncedNotebooks = await Promise.all(
      scanned.filter((e: any) => e.entityType === 'notebook').map(loadEntityJson),
    ) as Notebook[];
    const syncedSections = await Promise.all(
      scanned.filter((e: any) => e.entityType === 'notebookSection').map(loadEntityJson),
    ) as NotebookSection[];
    const syncedFolders = await Promise.all(
      scanned.filter((e: any) => e.entityType === 'folder').map(loadEntityJson),
    );

    assert.equal(syncedFolders.find((f: any) => f.id === 'f-child')?.parentId, 'f-root');
    const nbTree = buildNotebookTree(syncedNotebooks, { workspaceId: 'ws-7th' });
    assert.deepEqual(nbTree.map(n => n.item.id), ['nb-embedded']);
    assert.deepEqual(nbTree[0].children.map(n => n.item.id), ['nb-sem']);

    const secTree = buildSectionTree(syncedSections, 'nb-sem');
    assert.deepEqual(secTree.map(s => s.item.id), ['sec-exam', 'sec-yt']);
    assert.deepEqual(secTree[1].children.map(s => s.item.id), ['sec-mod1', 'sec-mod2']);
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});
