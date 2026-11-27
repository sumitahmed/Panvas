// ============================================
// Panvas — Flashcards & SM-2 Persistence Service
// Validated CRUD, SM-2 review updates, due counts, & Backup Adapter
// ============================================

import {
  computeNextSm2Review,
  createInitialSm2State,
  DEFAULT_EASE_FACTOR,
  MIN_EASE_FACTOR,
  type Sm2ReviewRating,
} from '../lib/flashcardsSm2.ts';
import {
  getFlashcardsDb,
  getMemoryFlashcardsStore,
  type FlashcardDeck,
  type FlashcardItem,
  type FlashcardsBackupPayload,
} from '../lib/flashcardsDb.ts';
import {
  registerFlashcardsBackupAdapter,
  type BackupEntityIdMaps,
  type FlashcardsBackupAdapter,
} from './backup/backupExtensions.ts';

const listeners = new Set<() => void>();

function notifyFlashcardsChanged(): void {
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch {
      // Never break sibling subscribers
    }
  }
}

export function subscribeFlashcards(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

let idCounter = 0;
function makeFlashcardId(prefix: string): string {
  idCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${idCounter}-${Math.random().toString(36).slice(2, 6)}`;
}

function cleanOptionalText(raw?: string | null, maxLen = 200): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed.slice(0, maxLen) : undefined;
}

function cleanOptionalId(raw?: string | null): string | null | undefined {
  if (raw === null) return null;
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed.slice(0, 128) : null;
}

function cleanTags(raw?: readonly string[] | null): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const tag = item.trim().slice(0, 48);
    if (!tag) continue;
    const key = tag.toLocaleLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
  }
  return out.length > 0 ? out : undefined;
}

function cloneDeck(deck: FlashcardDeck): FlashcardDeck {
  return { ...deck };
}

function cloneCard(card: FlashcardItem): FlashcardItem {
  return {
    ...card,
    ...(card.tags ? { tags: [...card.tags] } : {}),
  };
}

export interface CreateFlashcardDeckInput {
  id?: string;
  workspaceId: string;
  name: string;
  description?: string;
  notebookId?: string | null;
  subjectName?: string;
  now?: number;
}

export interface UpdateFlashcardDeckPatch {
  name?: string;
  description?: string | null;
  notebookId?: string | null;
  subjectName?: string | null;
}

export interface CreateFlashcardItemInput {
  id?: string;
  deckId: string;
  workspaceId: string;
  front: string;
  back: string;
  hint?: string;
  tags?: string[];
  sourceNotebookId?: string | null;
  sourcePageId?: string | null;
  now?: number;
}

export interface UpdateFlashcardItemPatch {
  deckId?: string;
  front?: string;
  back?: string;
  hint?: string | null;
  tags?: string[] | null;
  sourceNotebookId?: string | null;
  sourcePageId?: string | null;
}

export async function listDecks(workspaceId?: string): Promise<FlashcardDeck[]> {
  const db = getFlashcardsDb();
  const cleanWs = cleanOptionalText(workspaceId, 128);
  const rows = db
    ? (cleanWs
        ? await db.decks.where('workspaceId').equals(cleanWs).toArray()
        : await db.decks.toArray())
    : [...getMemoryFlashcardsStore().decks.values()].filter(
        (d) => !cleanWs || d.workspaceId === cleanWs,
      );
  return rows
    .map(cloneDeck)
    .sort((a, b) => b.updatedAt - a.updatedAt || a.name.localeCompare(b.name));
}

export async function getDeck(deckId: string): Promise<FlashcardDeck | undefined> {
  const cleanId = cleanOptionalText(deckId, 128);
  if (!cleanId) return undefined;
  const db = getFlashcardsDb();
  if (db) {
    const found = await db.decks.get(cleanId);
    return found ? cloneDeck(found) : undefined;
  }
  const mem = getMemoryFlashcardsStore().decks.get(cleanId);
  return mem ? cloneDeck(mem) : undefined;
}

export async function createDeck(input: CreateFlashcardDeckInput): Promise<FlashcardDeck> {
  const workspaceId = cleanOptionalText(input.workspaceId, 128);
  if (!workspaceId) {
    throw new Error('Workspace ID is required to create a flashcard deck.');
  }
  const name = cleanOptionalText(input.name, 140);
  if (!name) {
    throw new Error('Deck name cannot be empty.');
  }
  const now = typeof input.now === 'number' && Number.isFinite(input.now)
    ? Math.round(input.now)
    : Date.now();
  const description = cleanOptionalText(input.description, 500);
  const notebookId = cleanOptionalId(input.notebookId);
  const subjectName = cleanOptionalText(input.subjectName, 140);

  const deck: FlashcardDeck = {
    id: cleanOptionalText(input.id, 128) ?? makeFlashcardId('fc-deck'),
    workspaceId,
    name,
    ...(description ? { description } : {}),
    ...(notebookId !== undefined ? { notebookId } : {}),
    ...(subjectName ? { subjectName } : {}),
    createdAt: now,
    updatedAt: now,
  };

  const db = getFlashcardsDb();
  if (db) await db.decks.put(deck);
  else getMemoryFlashcardsStore().decks.set(deck.id, cloneDeck(deck));

  notifyFlashcardsChanged();
  return cloneDeck(deck);
}

export async function updateDeck(
  deckId: string,
  patch: UpdateFlashcardDeckPatch,
): Promise<FlashcardDeck | null> {
  const cleanId = cleanOptionalText(deckId, 128);
  if (!cleanId) return null;
  const existing = await getDeck(cleanId);
  if (!existing) return null;

  let nextName = existing.name;
  if (patch.name !== undefined) {
    const trimmed = cleanOptionalText(patch.name, 140);
    if (!trimmed) {
      throw new Error('Deck name cannot be empty.');
    }
    nextName = trimmed;
  }

  const nextDescription = patch.description !== undefined
    ? cleanOptionalText(patch.description, 500)
    : existing.description;
  const nextNotebookId = patch.notebookId !== undefined
    ? cleanOptionalId(patch.notebookId)
    : existing.notebookId;
  const nextSubjectName = patch.subjectName !== undefined
    ? cleanOptionalText(patch.subjectName, 140)
    : existing.subjectName;

  const updated: FlashcardDeck = {
    id: existing.id,
    workspaceId: existing.workspaceId,
    name: nextName,
    ...(nextDescription ? { description: nextDescription } : {}),
    ...(nextNotebookId !== undefined ? { notebookId: nextNotebookId } : {}),
    ...(nextSubjectName ? { subjectName: nextSubjectName } : {}),
    createdAt: existing.createdAt,
    updatedAt: Date.now(),
  };

  const db = getFlashcardsDb();
  if (db) await db.decks.put(updated);
  else getMemoryFlashcardsStore().decks.set(updated.id, cloneDeck(updated));

  notifyFlashcardsChanged();
  return cloneDeck(updated);
}

export async function deleteDeck(deckId: string): Promise<void> {
  const cleanId = cleanOptionalText(deckId, 128);
  if (!cleanId) return;

  const db = getFlashcardsDb();
  if (db) {
    await db.transaction('rw', db.decks, db.cards, async () => {
      await db.cards.where('deckId').equals(cleanId).delete();
      await db.decks.delete(cleanId);
    });
  } else {
    const store = getMemoryFlashcardsStore();
    store.decks.delete(cleanId);
    for (const [cardId, card] of store.cards.entries()) {
      if (card.deckId === cleanId) {
        store.cards.delete(cardId);
      }
    }
  }
  notifyFlashcardsChanged();
}

export async function listCardsByDeck(deckId: string): Promise<FlashcardItem[]> {
  const cleanDeckId = cleanOptionalText(deckId, 128);
  if (!cleanDeckId) return [];
  const db = getFlashcardsDb();
  const rows = db
    ? await db.cards.where('deckId').equals(cleanDeckId).toArray()
    : [...getMemoryFlashcardsStore().cards.values()].filter((c) => c.deckId === cleanDeckId);
  return rows.map(cloneCard).sort((a, b) => a.createdAt - b.createdAt);
}

export async function listAllCards(workspaceId?: string): Promise<FlashcardItem[]> {
  const cleanWs = cleanOptionalText(workspaceId, 128);
  const db = getFlashcardsDb();
  const rows = db
    ? (cleanWs
        ? await db.cards.where('workspaceId').equals(cleanWs).toArray()
        : await db.cards.toArray())
    : [...getMemoryFlashcardsStore().cards.values()].filter(
        (c) => !cleanWs || c.workspaceId === cleanWs,
      );
  return rows.map(cloneCard).sort((a, b) => a.dueAt - b.dueAt || a.createdAt - b.createdAt);
}

export async function getCard(cardId: string): Promise<FlashcardItem | undefined> {
  const cleanId = cleanOptionalText(cardId, 128);
  if (!cleanId) return undefined;
  const db = getFlashcardsDb();
  if (db) {
    const found = await db.cards.get(cleanId);
    return found ? cloneCard(found) : undefined;
  }
  const mem = getMemoryFlashcardsStore().cards.get(cleanId);
  return mem ? cloneCard(mem) : undefined;
}

export async function createCard(input: CreateFlashcardItemInput): Promise<FlashcardItem> {
  const deckId = cleanOptionalText(input.deckId, 128);
  if (!deckId) {
    throw new Error('Deck ID is required to create a flashcard.');
  }
  const workspaceId = cleanOptionalText(input.workspaceId, 128);
  if (!workspaceId) {
    throw new Error('Workspace ID is required to create a flashcard.');
  }
  const front = cleanOptionalText(input.front, 4000);
  if (!front) {
    throw new Error('Flashcard front cannot be empty.');
  }
  const back = cleanOptionalText(input.back, 8000);
  if (!back) {
    throw new Error('Flashcard back cannot be empty.');
  }

  const deck = await getDeck(deckId);
  if (!deck) {
    throw new Error(`Flashcard deck "${deckId}" does not exist.`);
  }

  const now = typeof input.now === 'number' && Number.isFinite(input.now)
    ? Math.round(input.now)
    : Date.now();
  const sm2 = createInitialSm2State(now);
  const hint = cleanOptionalText(input.hint, 1000);
  const tags = cleanTags(input.tags);
  const sourceNotebookId = cleanOptionalId(input.sourceNotebookId);
  const sourcePageId = cleanOptionalId(input.sourcePageId);

  const card: FlashcardItem = {
    id: cleanOptionalText(input.id, 128) ?? makeFlashcardId('fc-card'),
    deckId,
    workspaceId,
    front,
    back,
    ...(hint ? { hint } : {}),
    ...(tags ? { tags } : {}),
    ...(sourceNotebookId !== undefined ? { sourceNotebookId } : {}),
    ...(sourcePageId !== undefined ? { sourcePageId } : {}),
    ...sm2,
    createdAt: now,
    updatedAt: now,
  };

  const db = getFlashcardsDb();
  if (db) await db.cards.put(card);
  else getMemoryFlashcardsStore().cards.set(card.id, cloneCard(card));

  notifyFlashcardsChanged();
  return cloneCard(card);
}

export async function updateCard(
  cardId: string,
  patch: UpdateFlashcardItemPatch,
): Promise<FlashcardItem | null> {
  const cleanId = cleanOptionalText(cardId, 128);
  if (!cleanId) return null;
  const existing = await getCard(cleanId);
  if (!existing) return null;

  let nextDeckId = existing.deckId;
  if (patch.deckId !== undefined) {
    const candidateDeckId = cleanOptionalText(patch.deckId, 128);
    if (!candidateDeckId) {
      throw new Error('Deck ID cannot be empty.');
    }
    const targetDeck = await getDeck(candidateDeckId);
    if (!targetDeck) {
      throw new Error(`Flashcard deck "${candidateDeckId}" does not exist.`);
    }
    nextDeckId = candidateDeckId;
  }

  let nextFront = existing.front;
  if (patch.front !== undefined) {
    const trimmedFront = cleanOptionalText(patch.front, 4000);
    if (!trimmedFront) {
      throw new Error('Flashcard front cannot be empty.');
    }
    nextFront = trimmedFront;
  }

  let nextBack = existing.back;
  if (patch.back !== undefined) {
    const trimmedBack = cleanOptionalText(patch.back, 8000);
    if (!trimmedBack) {
      throw new Error('Flashcard back cannot be empty.');
    }
    nextBack = trimmedBack;
  }

  const nextHint = patch.hint !== undefined
    ? cleanOptionalText(patch.hint, 1000)
    : existing.hint;
  const nextTags = patch.tags !== undefined
    ? cleanTags(patch.tags)
    : existing.tags;
  const nextSourceNotebookId = patch.sourceNotebookId !== undefined
    ? cleanOptionalId(patch.sourceNotebookId)
    : existing.sourceNotebookId;
  const nextSourcePageId = patch.sourcePageId !== undefined
    ? cleanOptionalId(patch.sourcePageId)
    : existing.sourcePageId;

  const updated: FlashcardItem = {
    ...existing,
    deckId: nextDeckId,
    front: nextFront,
    back: nextBack,
    hint: nextHint,
    tags: nextTags,
    ...(nextSourceNotebookId !== undefined ? { sourceNotebookId: nextSourceNotebookId } : {}),
    ...(nextSourcePageId !== undefined ? { sourcePageId: nextSourcePageId } : {}),
    updatedAt: Date.now(),
  };
  if (nextHint === undefined) delete updated.hint;
  if (nextTags === undefined) delete updated.tags;

  const db = getFlashcardsDb();
  if (db) await db.cards.put(updated);
  else getMemoryFlashcardsStore().cards.set(updated.id, cloneCard(updated));

  notifyFlashcardsChanged();
  return cloneCard(updated);
}

export async function deleteCard(cardId: string): Promise<void> {
  const cleanId = cleanOptionalText(cardId, 128);
  if (!cleanId) return;
  const db = getFlashcardsDb();
  if (db) await db.cards.delete(cleanId);
  else getMemoryFlashcardsStore().cards.delete(cleanId);
  notifyFlashcardsChanged();
}

export async function reviewCard(
  cardId: string,
  rating: Sm2ReviewRating,
  now = Date.now(),
): Promise<FlashcardItem | null> {
  const cleanId = cleanOptionalText(cardId, 128);
  if (!cleanId) return null;
  const existing = await getCard(cleanId);
  if (!existing) return null;

  const safeNow = Number.isFinite(now) ? Math.round(now) : Date.now();
  const outcome = computeNextSm2Review(existing, rating, safeNow);

  const updated: FlashcardItem = {
    ...existing,
    easeFactor: outcome.easeFactor,
    intervalDays: outcome.intervalDays,
    repetitions: outcome.repetitions,
    lapses: outcome.lapses,
    dueAt: outcome.dueAt,
    lastReviewedAt: outcome.lastReviewedAt,
    updatedAt: safeNow,
  };

  const db = getFlashcardsDb();
  if (db) await db.cards.put(updated);
  else getMemoryFlashcardsStore().cards.set(updated.id, cloneCard(updated));

  notifyFlashcardsChanged();
  return cloneCard(updated);
}

export async function getDueFlashcardCount(
  workspaceId?: string,
  now = Date.now(),
): Promise<number> {
  const safeNow = Number.isFinite(now) ? now : Date.now();
  const cleanWs = cleanOptionalText(workspaceId, 128);
  const db = getFlashcardsDb();
  if (db) {
    if (cleanWs) {
      const cards = await db.cards.where('workspaceId').equals(cleanWs).toArray();
      return cards.filter((c) => c.dueAt <= safeNow).length;
    }
    return db.cards.where('dueAt').belowOrEqual(safeNow).count();
  }
  const cards = [...getMemoryFlashcardsStore().cards.values()];
  return cards.filter(
    (c) => (!cleanWs || c.workspaceId === cleanWs) && c.dueAt <= safeNow,
  ).length;
}

export function validateFlashcardsBackup(input: unknown): FlashcardsBackupPayload {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Backup flashcards field must be an object.');
  }
  const raw = input as { decks?: unknown; cards?: unknown };
  if (!Array.isArray(raw.decks)) {
    throw new Error('Backup flashcards.decks must be an array.');
  }
  if (!Array.isArray(raw.cards)) {
    throw new Error('Backup flashcards.cards must be an array.');
  }

  const decks: FlashcardDeck[] = [];
  const deckIds = new Set<string>();
  for (const entry of raw.decks) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error('Backup contains an invalid flashcard deck.');
    }
    const rec = entry as Partial<FlashcardDeck>;
    const id = cleanOptionalText(rec.id, 128);
    const workspaceId = cleanOptionalText(rec.workspaceId, 128);
    const name = cleanOptionalText(rec.name, 140);
    if (!id || !workspaceId || !name) {
      throw new Error('Backup flashcard deck is missing required fields (id, workspaceId, name).');
    }
    if (deckIds.has(id)) {
      throw new Error(`Backup contains duplicate flashcard deck id "${id}".`);
    }
    deckIds.add(id);
    const createdAt = typeof rec.createdAt === 'number' && Number.isFinite(rec.createdAt) ? rec.createdAt : Date.now();
    const updatedAt = typeof rec.updatedAt === 'number' && Number.isFinite(rec.updatedAt) ? rec.updatedAt : createdAt;
    const description = cleanOptionalText(rec.description, 500);
    const notebookId = cleanOptionalId(rec.notebookId);
    const subjectName = cleanOptionalText(rec.subjectName, 140);

    decks.push({
      id,
      workspaceId,
      name,
      ...(description ? { description } : {}),
      ...(notebookId !== undefined ? { notebookId } : {}),
      ...(subjectName ? { subjectName } : {}),
      createdAt,
      updatedAt,
    });
  }

  const cards: FlashcardItem[] = [];
  const cardIds = new Set<string>();
  for (const entry of raw.cards) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error('Backup contains an invalid flashcard item.');
    }
    const rec = entry as Partial<FlashcardItem>;
    const id = cleanOptionalText(rec.id, 128);
    const deckId = cleanOptionalText(rec.deckId, 128);
    const workspaceId = cleanOptionalText(rec.workspaceId, 128);
    const front = cleanOptionalText(rec.front, 4000);
    const back = cleanOptionalText(rec.back, 8000);
    if (!id || !deckId || !workspaceId || !front || !back) {
      throw new Error('Backup flashcard is missing required fields (id, deckId, workspaceId, front, back).');
    }
    if (!deckIds.has(deckId)) {
      throw new Error(`Backup flashcard "${id}" references unknown deck "${deckId}".`);
    }
    if (cardIds.has(id)) {
      throw new Error(`Backup contains duplicate flashcard id "${id}".`);
    }
    cardIds.add(id);

    const createdAt = typeof rec.createdAt === 'number' && Number.isFinite(rec.createdAt) ? rec.createdAt : Date.now();
    const updatedAt = typeof rec.updatedAt === 'number' && Number.isFinite(rec.updatedAt) ? rec.updatedAt : createdAt;
    const easeFactor = typeof rec.easeFactor === 'number' && Number.isFinite(rec.easeFactor)
      ? Math.max(MIN_EASE_FACTOR, Math.round(rec.easeFactor * 100) / 100)
      : DEFAULT_EASE_FACTOR;
    const intervalDays = typeof rec.intervalDays === 'number' && Number.isFinite(rec.intervalDays)
      ? Math.max(0, rec.intervalDays)
      : 0;
    const repetitions = typeof rec.repetitions === 'number' && Number.isFinite(rec.repetitions)
      ? Math.max(0, Math.floor(rec.repetitions))
      : 0;
    const lapses = typeof rec.lapses === 'number' && Number.isFinite(rec.lapses)
      ? Math.max(0, Math.floor(rec.lapses))
      : 0;
    const dueAt = typeof rec.dueAt === 'number' && Number.isFinite(rec.dueAt) ? rec.dueAt : createdAt;
    const lastReviewedAt = typeof rec.lastReviewedAt === 'number' && Number.isFinite(rec.lastReviewedAt)
      ? rec.lastReviewedAt
      : null;
    const hint = cleanOptionalText(rec.hint, 1000);
    const tags = cleanTags(rec.tags);
    const sourceNotebookId = cleanOptionalId(rec.sourceNotebookId);
    const sourcePageId = cleanOptionalId(rec.sourcePageId);

    cards.push({
      id,
      deckId,
      workspaceId,
      front,
      back,
      ...(hint ? { hint } : {}),
      ...(tags ? { tags } : {}),
      ...(sourceNotebookId !== undefined ? { sourceNotebookId } : {}),
      ...(sourcePageId !== undefined ? { sourcePageId } : {}),
      easeFactor,
      intervalDays,
      repetitions,
      lapses,
      dueAt,
      lastReviewedAt,
      createdAt,
      updatedAt,
    });
  }

  return { decks, cards };
}

export function remapFlashcardsBackup(
  payload: { decks: readonly unknown[]; cards: readonly unknown[] },
  workspaceIdMap: ReadonlyMap<string, string>,
  idFactory: (prefix: string) => string,
  now: number,
  entityMaps?: BackupEntityIdMaps,
): FlashcardsBackupPayload {
  const validated = validateFlashcardsBackup(payload);
  const deckIdMap = new Map<string, string>();

  const decks: FlashcardDeck[] = validated.decks.map((deck) => {
    const newDeckId = idFactory('fcdeck');
    deckIdMap.set(deck.id, newDeckId);
    const remappedNotebookId = deck.notebookId
      ? (entityMaps?.notebooks?.get(deck.notebookId) ?? null)
      : null;
    return {
      ...cloneDeck(deck),
      id: newDeckId,
      workspaceId: workspaceIdMap.get(deck.workspaceId) ?? deck.workspaceId,
      ...(deck.notebookId !== undefined ? { notebookId: remappedNotebookId } : {}),
      createdAt: deck.createdAt || now,
      updatedAt: now,
    };
  });

  const cards: FlashcardItem[] = validated.cards.map((card) => {
    const remappedNotebookId = card.sourceNotebookId
      ? (entityMaps?.notebooks?.get(card.sourceNotebookId) ?? null)
      : null;
    const remappedPageId = card.sourcePageId
      ? (entityMaps?.pages?.get(card.sourcePageId) ?? null)
      : null;
    return {
      ...cloneCard(card),
      id: idFactory('fccard'),
      deckId: deckIdMap.get(card.deckId) ?? card.deckId,
      workspaceId: workspaceIdMap.get(card.workspaceId) ?? card.workspaceId,
      ...(card.sourceNotebookId !== undefined ? { sourceNotebookId: remappedNotebookId } : {}),
      ...(card.sourcePageId !== undefined ? { sourcePageId: remappedPageId } : {}),
      createdAt: card.createdAt || now,
      updatedAt: now,
    };
  });

  return { decks, cards };
}

export function createFlashcardsBackupAdapter(): FlashcardsBackupAdapter {
  return {
    validate: (input) => validateFlashcardsBackup(input),
    remap: (payload, workspaceIdMap, idFactory, now, entityMaps) =>
      remapFlashcardsBackup(payload, workspaceIdMap, idFactory, now, entityMaps),
    exportForWorkspace: async (workspaceId: string) => {
      const [decks, cards] = await Promise.all([
        listDecks(workspaceId),
        listAllCards(workspaceId),
      ]);
      if (decks.length === 0 && cards.length === 0) return null;
      return { decks, cards };
    },
    importForWorkspace: async (payload: { decks: readonly unknown[]; cards: readonly unknown[] }) => {
      const validated = validateFlashcardsBackup(payload);
      const db = getFlashcardsDb();
      if (db) {
        await db.transaction('rw', db.decks, db.cards, async () => {
          if (validated.decks.length > 0) await db.decks.bulkPut(validated.decks);
          if (validated.cards.length > 0) await db.cards.bulkPut(validated.cards);
        });
      } else {
        const store = getMemoryFlashcardsStore();
        for (const deck of validated.decks) store.decks.set(deck.id, cloneDeck(deck));
        for (const card of validated.cards) store.cards.set(card.id, cloneCard(card));
      }
      notifyFlashcardsChanged();
    },
  };
}

export function ensureFlashcardsBackupRegistered(): void {
  registerFlashcardsBackupAdapter(createFlashcardsBackupAdapter());
}

export interface BatchFlashcardDraft {
  front: string;
  back: string;
  hint?: string;
  tags?: string[];
}

export interface BatchCreateFlashcardsInput {
  workspaceId: string;
  deckTitle: string;
  notebookId?: string | null;
  pageId?: string | null;
  cards: ReadonlyArray<BatchFlashcardDraft>;
  now?: number;
}

export interface BatchCreateFlashcardsOutcome {
  deck: FlashcardDeck;
  cards: FlashcardItem[];
  createdCount: number;
  reusedDeck: boolean;
}

/**
 * Create or reuse a matching flashcard deck and insert validated cards cleanly
 * in a single batch operation (used by `panvas:batch-create-flashcards`).
 */
export async function batchCreateFlashcards(
  input: BatchCreateFlashcardsInput,
): Promise<BatchCreateFlashcardsOutcome> {
  const workspaceId = cleanOptionalText(input.workspaceId, 128);
  if (!workspaceId) {
    throw new Error('Workspace ID is required to batch create flashcards.');
  }
  const deckTitle = cleanOptionalText(input.deckTitle, 140);
  if (!deckTitle) {
    throw new Error('Deck title cannot be empty.');
  }
  if (!Array.isArray(input.cards) || input.cards.length === 0) {
    throw new Error('At least one flashcard is required.');
  }

  const notebookId = cleanOptionalId(input.notebookId);
  const pageId = cleanOptionalId(input.pageId);
  const now = typeof input.now === 'number' && Number.isFinite(input.now)
    ? Math.round(input.now)
    : Date.now();

  const validDrafts: Array<{
    front: string;
    back: string;
    hint?: string;
    tags?: string[];
  }> = [];
  for (const draft of input.cards) {
    if (!draft || typeof draft !== 'object') continue;
    const front = cleanOptionalText(draft.front, 4000);
    const back = cleanOptionalText(draft.back, 8000);
    if (!front || !back) continue;
    const hint = cleanOptionalText(draft.hint, 1000);
    const tags = cleanTags(draft.tags);
    validDrafts.push({
      front,
      back,
      ...(hint ? { hint } : {}),
      ...(tags ? { tags } : {}),
    });
  }

  if (validDrafts.length === 0) {
    throw new Error('No valid flashcards with both front and back content were provided.');
  }

  const existingDecks = await listDecks(workspaceId);
  const titleKey = deckTitle.toLocaleLowerCase();
  const matchedByNotebook = notebookId
    ? existingDecks.find(
        (d) => d.name.trim().toLocaleLowerCase() === titleKey && d.notebookId === notebookId,
      )
    : undefined;
  const matchedByName =
    matchedByNotebook ??
    existingDecks.find((d) => d.name.trim().toLocaleLowerCase() === titleKey);

  let deck: FlashcardDeck;
  let reusedDeck = false;
  if (matchedByName) {
    deck = matchedByName;
    reusedDeck = true;
  } else {
    deck = await createDeck({
      workspaceId,
      name: deckTitle,
      notebookId: notebookId ?? null,
      now,
    });
  }

  const createdCards: FlashcardItem[] = [];
  for (let i = 0; i < validDrafts.length; i += 1) {
    const item = validDrafts[i];
    const card = await createCard({
      deckId: deck.id,
      workspaceId,
      front: item.front,
      back: item.back,
      hint: item.hint,
      tags: item.tags,
      sourceNotebookId: notebookId ?? null,
      sourcePageId: pageId ?? null,
      now: now + i,
    });
    createdCards.push(card);
  }

  return {
    deck,
    cards: createdCards,
    createdCount: createdCards.length,
    reusedDeck,
  };
}
