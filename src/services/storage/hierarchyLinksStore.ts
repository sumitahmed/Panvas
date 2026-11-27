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
}
