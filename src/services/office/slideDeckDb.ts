// ============================================
// Panvas — Slide Deck Persistence (Dexie + Node Fallback)
// Isolated DB `panvas-slides` + Backup Extension Adapter
// ============================================

import Dexie, { type Table } from 'dexie';
import type { PptxDeckData } from './pptxTypes.ts';
import { registerSlideDeckBackupAdapter, type BackupEntityIdMaps, type SlideDeckBackupAdapter } from '../backup/backupExtensions.ts';

export class PanvasSlidesDatabase extends Dexie {
  decks!: Table<PptxDeckData, string>;

  constructor() {
    super('panvas-slides');
    this.version(1).stores({
      decks: 'id, workspaceId, folderId, updatedAt, deletedAt',
    });
  }
}

let dbInstance: PanvasSlidesDatabase | null = null;
let dbUnavailable = false;

const memoryDecks = new Map<string, PptxDeckData>();
const listeners = new Set<() => void>();

function notifySlideDecksChanged(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // Ignore subscriber errors.
    }
  }
}

export function subscribeSlideDecks(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getSlideDeckDb(): PanvasSlidesDatabase | null {
  if (dbUnavailable) return null;
  if (dbInstance) return dbInstance;
  if (typeof indexedDB === 'undefined') {
    dbUnavailable = true;
    return null;
  }
  try {
    dbInstance = new PanvasSlidesDatabase();
    return dbInstance;
  } catch {
    dbUnavailable = true;
    return null;
  }
}

export function resetMemorySlideDecks(): void {
  memoryDecks.clear();
}

function cloneDeck(deck: PptxDeckData): PptxDeckData {
  return structuredClone(deck);
}

export async function listSlideDecks(workspaceId?: string): Promise<PptxDeckData[]> {
  const db = getSlideDeckDb();
  const all = db ? await db.decks.toArray() : [...memoryDecks.values()].map(cloneDeck);
  return all
    .filter(deck => !deck.deletedAt && (!workspaceId || deck.workspaceId === workspaceId))
    .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
}

export const listSlideDecksByWorkspace = listSlideDecks;

export async function getSlideDeck(id: string): Promise<PptxDeckData | undefined> {
  if (!id) return undefined;
  const db = getSlideDeckDb();
  if (db) {
    const found = await db.decks.get(id);
    return found ? cloneDeck(found) : undefined;
  }
  const mem = memoryDecks.get(id);
  return mem ? cloneDeck(mem) : undefined;
}

export async function saveSlideDeck(deck: PptxDeckData): Promise<PptxDeckData> {
  if (!deck || typeof deck.id !== 'string' || !deck.id.trim()) {
    throw new Error('Cannot save slide deck: invalid deck ID.');
  }
  const now = Date.now();
  const normalized: PptxDeckData = cloneDeck({
    ...deck,
    notebookId: deck.notebookId ?? null,
    sectionId: deck.sectionId ?? null,
    title: deck.title?.trim() || 'Untitled Presentation',
    slideWidth: Number.isFinite(deck.slideWidth) && deck.slideWidth > 0 ? deck.slideWidth : 960,
    slideHeight: Number.isFinite(deck.slideHeight) && deck.slideHeight > 0 ? deck.slideHeight : 540,
    slides: Array.isArray(deck.slides) ? deck.slides.map((s, idx) => ({ ...s, order: idx })) : [],
    createdAt: deck.createdAt || now,
    updatedAt: now,
    deletedAt: deck.deletedAt ?? null,
  });

  const db = getSlideDeckDb();
  if (db) {
    await db.decks.put(normalized);
  } else {
    memoryDecks.set(normalized.id, normalized);
  }
  notifySlideDecksChanged();
  return cloneDeck(normalized);
}

export async function renameSlideDeck(id: string, title: string): Promise<PptxDeckData> {
  const trimmed = title.trim();
  if (!trimmed) throw new Error('Presentation title cannot be empty.');
  const existing = await getSlideDeck(id);
  if (!existing) throw new Error(`Slide deck "${id}" not found.`);
  return saveSlideDeck({ ...existing, title: trimmed });
}

export async function moveSlideDeckLocation(
  id: string,
  location: { notebookId?: string | null; sectionId?: string | null; folderId?: string | null },
): Promise<PptxDeckData> {
  const existing = await getSlideDeck(id);
  if (!existing) throw new Error(`Slide deck "${id}" not found.`);
  const nextNotebookId = location.notebookId !== undefined ? location.notebookId : (existing.notebookId ?? null);
  const nextSectionId = location.sectionId !== undefined ? location.sectionId : (existing.sectionId ?? null);
  const nextFolderId = location.folderId !== undefined
    ? location.folderId
    : (nextNotebookId || nextSectionId ? null : existing.folderId);
  return saveSlideDeck({
    ...existing,
    notebookId: nextNotebookId,
    sectionId: nextSectionId,
    folderId: nextFolderId,
  });
}

export async function softDeleteSlideDecksByHierarchy(filter: {
  workspaceId?: string;
  notebookIds?: ReadonlySet<string>;
  sectionIds?: ReadonlySet<string>;
}): Promise<number> {
  const decks = await listSlideDecks(filter.workspaceId);
  let deleted = 0;
  for (const deck of decks) {
    const matchNb = Boolean(deck.notebookId && filter.notebookIds?.has(deck.notebookId));
    const matchSec = Boolean(deck.sectionId && filter.sectionIds?.has(deck.sectionId));
    if (matchNb || matchSec) {
      await softDeleteSlideDeck(deck.id);
      deleted += 1;
    }
  }
  return deleted;
}

export async function togglePinSlideDeck(id: string): Promise<PptxDeckData> {
  const existing = await getSlideDeck(id);
  if (!existing) throw new Error(`Slide deck "${id}" not found.`);
  return saveSlideDeck({ ...existing, isPinned: !existing.isPinned });
}

export async function softDeleteSlideDeck(id: string): Promise<void> {
  const existing = await getSlideDeck(id);
  if (!existing) return;
  const updated: PptxDeckData = {
    ...existing,
    deletedAt: Date.now(),
    updatedAt: Date.now(),
  };
  const db = getSlideDeckDb();
  if (db) await db.decks.put(updated);
  else memoryDecks.set(id, updated);
  notifySlideDecksChanged();
}

export async function restoreSlideDeck(id: string): Promise<void> {
  const existing = await getSlideDeck(id);
  if (!existing) return;
  const updated: PptxDeckData = {
    ...existing,
    deletedAt: null,
    updatedAt: Date.now(),
  };
  const db = getSlideDeckDb();
  if (db) await db.decks.put(updated);
  else memoryDecks.set(id, updated);
  notifySlideDecksChanged();
}

export async function permanentlyDeleteSlideDeck(id: string): Promise<void> {
  const db = getSlideDeckDb();
  if (db) await db.decks.delete(id);
  else memoryDecks.delete(id);
  notifySlideDecksChanged();
}

export function validateSlideDecksBackup(input: unknown): PptxDeckData[] {
  if (!Array.isArray(input)) {
    throw new Error('Backup slideDecks field must be an array.');
  }
  const validated: PptxDeckData[] = [];
  for (const item of input) {
    if (!item || typeof item !== 'object') {
      throw new Error('Backup contains an invalid slide deck entry.');
    }
    const rec = item as Partial<PptxDeckData>;
    if (typeof rec.id !== 'string' || typeof rec.workspaceId !== 'string' || typeof rec.title !== 'string' || !Array.isArray(rec.slides)) {
      throw new Error('Backup slide deck is missing required fields (id, workspaceId, title, slides).');
    }
    validated.push(cloneDeck(rec as PptxDeckData));
  }
  return validated;
}

export function remapSlideDecksBackup(
  decks: readonly unknown[],
  workspaceIdMap: ReadonlyMap<string, string>,
  idFactory: (prefix: string) => string,
  now: number,
  entityMaps?: BackupEntityIdMaps,
): PptxDeckData[] {
  return decks.map(raw => {
    const deck = cloneDeck(raw as PptxDeckData);
    const remappedNotebookId = deck.notebookId ? (entityMaps?.notebooks?.get(deck.notebookId) ?? null) : null;
    const remappedSectionId = deck.sectionId ? (entityMaps?.sections?.get(deck.sectionId) ?? null) : null;
    return {
      ...deck,
      id: idFactory('deck'),
      workspaceId: workspaceIdMap.get(deck.workspaceId) ?? deck.workspaceId,
      folderId: null,
      notebookId: remappedNotebookId,
      sectionId: remappedNotebookId ? remappedSectionId : null,
      createdAt: deck.createdAt || now,
      updatedAt: now,
      deletedAt: deck.deletedAt ?? null,
    };
  });
}

export const slideDeckBackupAdapter: SlideDeckBackupAdapter = {
  validate: validateSlideDecksBackup,
  remap: remapSlideDecksBackup,
  exportForWorkspace: async (workspaceId: string) => listSlideDecks(workspaceId),
  importForWorkspace: async (decks: readonly unknown[]) => {
    const validated = validateSlideDecksBackup(decks);
    for (const deck of validated) {
      await saveSlideDeck(deck);
    }
  },
};

export function ensureSlideDeckBackupRegistered(): void {
  registerSlideDeckBackupAdapter(slideDeckBackupAdapter);
}

ensureSlideDeckBackupRegistered();
