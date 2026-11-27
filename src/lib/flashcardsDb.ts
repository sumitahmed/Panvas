// ============================================
// Panvas — Isolated Flashcards & SM-2 Dexie Store
// Database `panvas-flashcards` + Node/SSR memory fallback
// ============================================

import Dexie, { type Table } from 'dexie';
import type { Sm2State } from './flashcardsSm2.ts';

export interface FlashcardDeck {
  id: string;
  workspaceId: string;
  name: string;
  description?: string;
  notebookId?: string | null;
  subjectName?: string;
  createdAt: number;
  updatedAt: number;
}

export interface FlashcardItem extends Sm2State {
  id: string;
  deckId: string;
  workspaceId: string;
  front: string;
  back: string;
  hint?: string;
  tags?: string[];
  sourceNotebookId?: string | null;
  sourcePageId?: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface FlashcardsBackupPayload {
  decks: FlashcardDeck[];
  cards: FlashcardItem[];
}

export class PanvasFlashcardsDatabase extends Dexie {
  decks!: Table<FlashcardDeck, string>;
  cards!: Table<FlashcardItem, string>;

  constructor() {
    super('panvas-flashcards');
    this.version(1).stores({
      decks: 'id, workspaceId, notebookId, updatedAt',
      cards: 'id, deckId, workspaceId, dueAt, sourceNotebookId, sourcePageId, updatedAt',
    });
  }
}

let dbInstance: PanvasFlashcardsDatabase | null = null;
let dbUnavailable = false;

export function getFlashcardsDb(): PanvasFlashcardsDatabase | null {
  if (dbUnavailable) return null;
  if (dbInstance) return dbInstance;
  if (typeof indexedDB === 'undefined') {
    dbUnavailable = true;
    return null;
  }
  try {
    dbInstance = new PanvasFlashcardsDatabase();
    return dbInstance;
  } catch {
    dbUnavailable = true;
    return null;
  }
}

export interface MemoryFlashcardsStore {
  decks: Map<string, FlashcardDeck>;
  cards: Map<string, FlashcardItem>;
}

const memoryStore: MemoryFlashcardsStore = {
  decks: new Map(),
  cards: new Map(),
};

export function getMemoryFlashcardsStore(): MemoryFlashcardsStore {
  return memoryStore;
}

export function resetMemoryFlashcardsStore(): void {
  memoryStore.decks.clear();
  memoryStore.cards.clear();
}
