import Dexie, { type Table } from 'dexie';
import type { Notebook, NotebookSection } from '../../types/notebook.ts';

export type HierarchyLinkKind = 'notebook' | 'section';

export interface HierarchyLinkRecord {
  key: string;
  kind: HierarchyLinkKind;
  entityId: string;
  parentId: string | null;
  updatedAt: number;
}

class PanvasHierarchyLinksDatabase extends Dexie {
  links!: Table<HierarchyLinkRecord, string>;

  constructor() {
    super('panvas-hierarchy-links');
    this.version(1).stores({
      links: 'key, kind, parentId',
    });
  }
}

let dbInstance: PanvasHierarchyLinksDatabase | null = null;
let dbUnavailable = false;

const memoryLinks = new Map<string, HierarchyLinkRecord>();

function getLinksDb(): PanvasHierarchyLinksDatabase | null {
  if (dbUnavailable) return null;
  if (dbInstance) return dbInstance;
  if (typeof indexedDB === 'undefined') {
    dbUnavailable = true;
    return null;
  }
  try {
    dbInstance = new PanvasHierarchyLinksDatabase();
    return dbInstance;
  } catch {
    dbUnavailable = true;
    return null;
  }
}

function makeKey(kind: HierarchyLinkKind, entityId: string): string {
  return `${kind}:${entityId}`;
}

export async function setNotebookParentLink(notebookId: string, parentNotebookId: string | null): Promise<void> {
  const key = makeKey('notebook', notebookId);
  const record: HierarchyLinkRecord = {
    key,
    kind: 'notebook',
    entityId: notebookId,
    parentId: parentNotebookId ?? null,
    updatedAt: Date.now(),
  };
  const db = getLinksDb();
  if (db) {
    await db.links.put(record);
    return;
  }
  memoryLinks.set(key, record);
}

export async function setSectionParentLink(sectionId: string, parentSectionId: string | null): Promise<void> {
  const key = makeKey('section', sectionId);
  const record: HierarchyLinkRecord = {
    key,
    kind: 'section',
    entityId: sectionId,
    parentId: parentSectionId ?? null,
    updatedAt: Date.now(),
  };
  const db = getLinksDb();
  if (db) {
    await db.links.put(record);
    return;
  }
  memoryLinks.set(key, record);
}

export async function deleteHierarchyLinks(kind: HierarchyLinkKind, ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  const keys = ids.map(id => makeKey(kind, id));
  const db = getLinksDb();
  if (db) {
    await db.links.bulkDelete(keys);
    return;
  }
  for (const key of keys) {
    memoryLinks.delete(key);
  }
}

export async function getAllHierarchyLinks(): Promise<{
  notebookParents: Map<string, string | null>;
  sectionParents: Map<string, string | null>;
}> {
  const db = getLinksDb();
  const records = db ? await db.links.toArray() : [...memoryLinks.values()];
  const notebookParents = new Map<string, string | null>();
  const sectionParents = new Map<string, string | null>();

  for (const record of records) {
    if (record.kind === 'notebook') {
      notebookParents.set(record.entityId, record.parentId ?? null);
    } else if (record.kind === 'section') {
      sectionParents.set(record.entityId, record.parentId ?? null);
    }
  }

  return { notebookParents, sectionParents };
}

export async function hydrateNotebookParents(notebooks: Notebook[]): Promise<Notebook[]> {
  if (notebooks.length === 0) return notebooks;
  const { notebookParents } = await getAllHierarchyLinks();
  return notebooks.map((notebook) => {
    if (notebook.parentNotebookId !== undefined) return notebook;
    if (!notebookParents.has(notebook.id)) return notebook;
    return {
      ...notebook,
      parentNotebookId: notebookParents.get(notebook.id) ?? null,
    };
  });
}

export async function hydrateSectionParents(sections: NotebookSection[]): Promise<NotebookSection[]> {
  if (sections.length === 0) return sections;
  const { sectionParents } = await getAllHierarchyLinks();
  return sections.map((section) => {
    if (section.parentSectionId !== undefined) return section;
    if (!sectionParents.has(section.id)) return section;
    return {
      ...section,
      parentSectionId: sectionParents.get(section.id) ?? null,
    };
  });
}

export function resetMemoryHierarchyLinks(): void {
  memoryLinks.clear();
  backfilledHierarchyKeys.clear();
}

const backfilledHierarchyKeys = new Set<string>();

export interface HierarchyBackfillApi {
  notebook: {
    update: (workspaceId: string, notebookId: string, updates: { parentNotebookId: string | null }) => Promise<unknown>;
  };
  notebookSection: {
    update: (workspaceId: string, sectionId: string, updates: { parentSectionId: string | null }) => Promise<unknown>;
  };
}

export interface HierarchyBackfillChange {
  entityType: 'notebook' | 'notebookSection';
  entityId: string;
  workspaceId: string;
  parentId: string;
}

/**
 * One-time idempotent backfill for legacy Desktop profiles whose nested
 * sub-notebook / sub-section links were stored only in local
 * `panvas-hierarchy-links` IndexedDB and omitted from `.panvas/workspace.json`.
 * Persisting them to disk ensures Cloud Sync uploads the exact nested tree.
 */
export async function backfillLegacyHierarchyLinksToDisk(
  rawNotebooks: readonly Notebook[],
  rawSections: readonly NotebookSection[],
  options: {
    api: HierarchyBackfillApi;
    sectionWorkspaceIds?: ReadonlyMap<string, string>;
    onBackfilled?: (change: HierarchyBackfillChange) => void;
  },
): Promise<{ notebooksBackfilled: number; sectionsBackfilled: number }> {
  const { notebookParents, sectionParents } = await getAllHierarchyLinks();
  if (notebookParents.size === 0 && sectionParents.size === 0) {
    return { notebooksBackfilled: 0, sectionsBackfilled: 0 };
  }

  let notebooksBackfilled = 0;
  let sectionsBackfilled = 0;
  const notebookWorkspaceById = new Map<string, string>();
  for (const nb of rawNotebooks) {
    if (nb.workspaceId) notebookWorkspaceById.set(nb.id, nb.workspaceId);
  }

  for (const nb of rawNotebooks) {
    if (nb.deletedAt || nb.parentNotebookId !== undefined) continue;
    const linkedParentId = notebookParents.get(nb.id);
    if (!linkedParentId) continue;
    const key = `notebook:${nb.id}`;
    if (backfilledHierarchyKeys.has(key)) continue;
    backfilledHierarchyKeys.add(key);
    try {
      await options.api.notebook.update(nb.workspaceId, nb.id, { parentNotebookId: linkedParentId });
      options.onBackfilled?.({
        entityType: 'notebook',
        entityId: nb.id,
        workspaceId: nb.workspaceId,
        parentId: linkedParentId,
      });
      notebooksBackfilled += 1;
    } catch {
      backfilledHierarchyKeys.delete(key);
    }
  }

  for (const sec of rawSections) {
    if (sec.deletedAt || sec.parentSectionId !== undefined) continue;
    const linkedParentId = sectionParents.get(sec.id);
    if (!linkedParentId) continue;
    const workspaceId = options.sectionWorkspaceIds?.get(sec.id) ?? notebookWorkspaceById.get(sec.notebookId);
    if (!workspaceId) continue;
    const key = `section:${sec.id}`;
    if (backfilledHierarchyKeys.has(key)) continue;
    backfilledHierarchyKeys.add(key);
    try {
      await options.api.notebookSection.update(workspaceId, sec.id, { parentSectionId: linkedParentId });
      options.onBackfilled?.({
        entityType: 'notebookSection',
        entityId: sec.id,
        workspaceId,
        parentId: linkedParentId,
      });
      sectionsBackfilled += 1;
    } catch {
      backfilledHierarchyKeys.delete(key);
    }
  }

  return { notebooksBackfilled, sectionsBackfilled };
}
