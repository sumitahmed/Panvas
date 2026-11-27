// ============================================
// Panvas — Word Document Persistence (Dexie + Node Fallback)
// Isolated DB `panvas-docs` + Backup Extension Adapter
// ============================================

import Dexie, { type Table } from 'dexie';
import { DEFAULT_DOCX_PAGE_SETUP, type WordDocumentData } from './docxTypes.ts';
import { registerWordDocBackupAdapter, type BackupEntityIdMaps, type WordDocBackupAdapter } from '../backup/backupExtensions.ts';

export class PanvasDocsDatabase extends Dexie {
  docs!: Table<WordDocumentData, string>;

  constructor() {
    super('panvas-docs');
    this.version(1).stores({
      docs: 'id, workspaceId, folderId, updatedAt, deletedAt',
    });
  }
}

let dbInstance: PanvasDocsDatabase | null = null;
let dbUnavailable = false;

const memoryDocs = new Map<string, WordDocumentData>();
const listeners = new Set<() => void>();

function notifyWordDocsChanged(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // Ignore subscriber errors.
    }
  }
}

export function subscribeWordDocs(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getWordDocDb(): PanvasDocsDatabase | null {
  if (dbUnavailable) return null;
  if (dbInstance) return dbInstance;
  if (typeof indexedDB === 'undefined') {
    dbUnavailable = true;
    return null;
  }
  try {
    dbInstance = new PanvasDocsDatabase();
    return dbInstance;
  } catch {
    dbUnavailable = true;
    return null;
  }
}

export function resetMemoryWordDocs(): void {
  memoryDocs.clear();
}

function cloneWordDoc(doc: WordDocumentData): WordDocumentData {
  return structuredClone(doc);
}

function normalizePageSetup(setup: WordDocumentData['pageSetup'] | undefined): WordDocumentData['pageSetup'] {
  const base = DEFAULT_DOCX_PAGE_SETUP;
  if (!setup || typeof setup !== 'object') return structuredClone(base);
  return {
    pageWidthPx: Number.isFinite(setup.pageWidthPx) && setup.pageWidthPx >= 240 ? setup.pageWidthPx : base.pageWidthPx,
    pageHeightPx: Number.isFinite(setup.pageHeightPx) && setup.pageHeightPx >= 240 ? setup.pageHeightPx : base.pageHeightPx,
    orientation: setup.orientation === 'landscape' ? 'landscape' : 'portrait',
    margins: {
      topPx: Number.isFinite(setup.margins?.topPx) ? Math.max(0, setup.margins.topPx) : base.margins.topPx,
      rightPx: Number.isFinite(setup.margins?.rightPx) ? Math.max(0, setup.margins.rightPx) : base.margins.rightPx,
      bottomPx: Number.isFinite(setup.margins?.bottomPx) ? Math.max(0, setup.margins.bottomPx) : base.margins.bottomPx,
      leftPx: Number.isFinite(setup.margins?.leftPx) ? Math.max(0, setup.margins.leftPx) : base.margins.leftPx,
    },
    backgroundColor:
      typeof setup.backgroundColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(setup.backgroundColor)
        ? setup.backgroundColor
        : base.backgroundColor,
  };
}

export async function listWordDocs(workspaceId?: string): Promise<WordDocumentData[]> {
  const db = getWordDocDb();
  const all = db ? await db.docs.toArray() : [...memoryDocs.values()].map(cloneWordDoc);
  return all
    .filter(doc => !doc.deletedAt && (!workspaceId || doc.workspaceId === workspaceId))
    .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
}

export const listWordDocsByWorkspace = listWordDocs;

export async function getWordDoc(id: string): Promise<WordDocumentData | undefined> {
  if (!id) return undefined;
  const db = getWordDocDb();
  if (db) {
    const found = await db.docs.get(id);
    return found ? cloneWordDoc(found) : undefined;
  }
  const mem = memoryDocs.get(id);
  return mem ? cloneWordDoc(mem) : undefined;
}

export async function saveWordDoc(doc: WordDocumentData): Promise<WordDocumentData> {
  if (!doc || typeof doc.id !== 'string' || !doc.id.trim()) {
    throw new Error('Cannot save Word document: invalid document ID.');
  }
  const now = Date.now();
  const normalized: WordDocumentData = cloneWordDoc({
    ...doc,
    notebookId: doc.notebookId ?? null,
    sectionId: doc.sectionId ?? null,
    title: doc.title?.trim() || 'Untitled Document',
    tiptapDoc:
      doc.tiptapDoc && typeof doc.tiptapDoc === 'object' && (doc.tiptapDoc as { type?: unknown }).type === 'doc'
        ? doc.tiptapDoc
        : { type: 'doc', content: [{ type: 'paragraph' }] },
    pageSetup: normalizePageSetup(doc.pageSetup),
    inkStrokes: Array.isArray(doc.inkStrokes) ? doc.inkStrokes : [],
    createdAt: doc.createdAt || now,
    updatedAt: now,
    deletedAt: doc.deletedAt ?? null,
  });

  const db = getWordDocDb();
  if (db) {
    await db.docs.put(normalized);
  } else {
    memoryDocs.set(normalized.id, normalized);
  }
  notifyWordDocsChanged();
  return cloneWordDoc(normalized);
}

export async function renameWordDoc(id: string, title: string): Promise<WordDocumentData> {
  const trimmed = title.trim();
  if (!trimmed) throw new Error('Document title cannot be empty.');
  const existing = await getWordDoc(id);
  if (!existing) throw new Error(`Word document "${id}" not found.`);
  return saveWordDoc({ ...existing, title: trimmed });
}

export async function moveWordDocLocation(
  id: string,
  location: { notebookId?: string | null; sectionId?: string | null; folderId?: string | null },
): Promise<WordDocumentData> {
  const existing = await getWordDoc(id);
  if (!existing) throw new Error(`Word document "${id}" not found.`);
  const nextNotebookId = location.notebookId !== undefined ? location.notebookId : (existing.notebookId ?? null);
  const nextSectionId = location.sectionId !== undefined ? location.sectionId : (existing.sectionId ?? null);
  const nextFolderId = location.folderId !== undefined
    ? location.folderId
    : (nextNotebookId || nextSectionId ? null : existing.folderId);
  return saveWordDoc({
    ...existing,
    notebookId: nextNotebookId,
    sectionId: nextSectionId,
    folderId: nextFolderId,
  });
}

export async function softDeleteWordDocsByHierarchy(filter: {
  workspaceId?: string;
  notebookIds?: ReadonlySet<string>;
  sectionIds?: ReadonlySet<string>;
}): Promise<number> {
  const docs = await listWordDocs(filter.workspaceId);
  let deleted = 0;
  for (const doc of docs) {
    const matchNb = Boolean(doc.notebookId && filter.notebookIds?.has(doc.notebookId));
    const matchSec = Boolean(doc.sectionId && filter.sectionIds?.has(doc.sectionId));
    if (matchNb || matchSec) {
      await softDeleteWordDoc(doc.id);
      deleted += 1;
    }
  }
  return deleted;
}

export async function togglePinWordDoc(id: string): Promise<WordDocumentData> {
  const existing = await getWordDoc(id);
  if (!existing) throw new Error(`Word document "${id}" not found.`);
  return saveWordDoc({ ...existing, isPinned: !existing.isPinned });
}

export async function softDeleteWordDoc(id: string): Promise<void> {
  const existing = await getWordDoc(id);
  if (!existing) return;
  const updated: WordDocumentData = {
    ...existing,
    deletedAt: Date.now(),
    updatedAt: Date.now(),
  };
  const db = getWordDocDb();
  if (db) await db.docs.put(updated);
  else memoryDocs.set(id, updated);
  notifyWordDocsChanged();
}

export async function restoreWordDoc(id: string): Promise<void> {
  const existing = await getWordDoc(id);
  if (!existing) return;
  const updated: WordDocumentData = {
    ...existing,
    deletedAt: null,
    updatedAt: Date.now(),
  };
  const db = getWordDocDb();
  if (db) await db.docs.put(updated);
  else memoryDocs.set(id, updated);
  notifyWordDocsChanged();
}

export async function permanentlyDeleteWordDoc(id: string): Promise<void> {
  const db = getWordDocDb();
  if (db) await db.docs.delete(id);
  else memoryDocs.delete(id);
  notifyWordDocsChanged();
}

export function validateWordDocsBackup(input: unknown): WordDocumentData[] {
  if (!Array.isArray(input)) {
    throw new Error('Backup wordDocs field must be an array.');
  }
  const validated: WordDocumentData[] = [];
  for (const item of input) {
    if (!item || typeof item !== 'object') {
      throw new Error('Backup contains an invalid Word document entry.');
    }
    const rec = item as Partial<WordDocumentData>;
    if (
      typeof rec.id !== 'string' ||
      typeof rec.workspaceId !== 'string' ||
      typeof rec.title !== 'string' ||
      !rec.tiptapDoc ||
      typeof rec.tiptapDoc !== 'object'
    ) {
      throw new Error('Backup Word document is missing required fields (id, workspaceId, title, tiptapDoc).');
    }
    validated.push(
      cloneWordDoc({
        ...(rec as WordDocumentData),
        pageSetup: normalizePageSetup(rec.pageSetup),
        inkStrokes: Array.isArray(rec.inkStrokes) ? rec.inkStrokes : [],
      }),
    );
  }
  return validated;
}

export function remapWordDocsBackup(
  docs: readonly unknown[],
  workspaceIdMap: ReadonlyMap<string, string>,
  idFactory: (prefix: string) => string,
  now: number,
  entityMaps?: BackupEntityIdMaps,
): WordDocumentData[] {
  return docs.map(raw => {
    const doc = cloneWordDoc(raw as WordDocumentData);
    const remappedNotebookId = doc.notebookId ? (entityMaps?.notebooks?.get(doc.notebookId) ?? null) : null;
    const remappedSectionId = doc.sectionId ? (entityMaps?.sections?.get(doc.sectionId) ?? null) : null;
    return {
      ...doc,
      id: idFactory('doc'),
      workspaceId: workspaceIdMap.get(doc.workspaceId) ?? doc.workspaceId,
      folderId: null,
      notebookId: remappedNotebookId,
      sectionId: remappedNotebookId ? remappedSectionId : null,
      pageSetup: normalizePageSetup(doc.pageSetup),
      createdAt: doc.createdAt || now,
      updatedAt: now,
      deletedAt: doc.deletedAt ?? null,
    };
  });
}

export const wordDocBackupAdapter: WordDocBackupAdapter = {
  validate: validateWordDocsBackup,
  remap: remapWordDocsBackup,
  exportForWorkspace: async (workspaceId: string) => listWordDocs(workspaceId),
  importForWorkspace: async (docs: readonly unknown[]) => {
    const validated = validateWordDocsBackup(docs);
    for (const doc of validated) {
      await saveWordDoc(doc);
    }
  },
};

export function ensureWordDocBackupRegistered(): void {
  registerWordDocBackupAdapter(wordDocBackupAdapter);
}

ensureWordDocBackupRegistered();
