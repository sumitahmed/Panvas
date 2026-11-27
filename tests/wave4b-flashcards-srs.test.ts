import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
  AGAIN_RELEARN_MS,
  computeDeckStats,
  computeNextSm2Review,
  createInitialSm2State,
  DAY_MS,
  formatIntervalLabel,
  getDueFlashcards,
  MIN_EASE_FACTOR,
  previewRatingIntervals,
} from '../src/lib/flashcardsSm2.ts';
import { resetMemoryFlashcardsStore } from '../src/lib/flashcardsDb.ts';
import {
  batchCreateFlashcards,
  createCard,
  createDeck,
  createFlashcardsBackupAdapter,
  deleteCard,
  deleteDeck,
  ensureFlashcardsBackupRegistered,
  getCard,
  getDeck,
  getDueFlashcardCount,
  listAllCards,
  listCardsByDeck,
  listDecks,
  reviewCard,
  subscribeFlashcards,
  updateCard,
  updateDeck,
} from '../src/services/flashcardsService.ts';
import { getFlashcardsBackupAdapter } from '../src/services/backup/backupExtensions.ts';

function readSource(relativePath: string): Promise<string> {
  return readFile(new URL(relativePath, import.meta.url), 'utf8');
}

test('SM-2 computes canonical intervals for fresh cards across again, hard, good, and easy', () => {
  const now = 1_700_000_000_000;
  const fresh = createInitialSm2State(now);
  assert.equal(fresh.easeFactor, 2.5);
  assert.equal(fresh.intervalDays, 0);
  assert.equal(fresh.repetitions, 0);
  assert.equal(fresh.lapses, 0);
  assert.equal(fresh.dueAt, now);

  // Again -> 10m relearn, lapses = 1, repetitions = 0
  const again = computeNextSm2Review(fresh, 'again', now);
  assert.equal(again.nextLabel, '10m');
  assert.equal(again.intervalDays, 0);
  assert.equal(again.repetitions, 0);
  assert.equal(again.lapses, 1);
  assert.equal(again.dueAt, now + AGAIN_RELEARN_MS);
  assert.equal(again.easeFactor, 2.3);

  // Hard on fresh -> 1d
  const hard = computeNextSm2Review(fresh, 'hard', now);
  assert.equal(hard.nextLabel, '1d');
  assert.equal(hard.intervalDays, 1);
  assert.equal(hard.repetitions, 1);
  assert.equal(hard.dueAt, now + DAY_MS);
  assert.equal(hard.easeFactor, 2.35);

  // Good sequence on fresh -> 1d -> 6d -> round(6 * 2.5) = 15d
  const g1 = computeNextSm2Review(fresh, 'good', now);
  assert.equal(g1.nextLabel, '1d');
  assert.equal(g1.intervalDays, 1);
  assert.equal(g1.repetitions, 1);

  const g2 = computeNextSm2Review(g1, 'good', now + DAY_MS);
  assert.equal(g2.nextLabel, '6d');
  assert.equal(g2.intervalDays, 6);
  assert.equal(g2.repetitions, 2);

  const g3 = computeNextSm2Review(g2, 'good', now + 7 * DAY_MS);
  assert.equal(g3.nextLabel, '15d');
  assert.equal(g3.intervalDays, 15);
  assert.equal(g3.repetitions, 3);

  // Easy on fresh -> 4d
  const easy = computeNextSm2Review(fresh, 'easy', now);
  assert.equal(easy.nextLabel, '4d');
  assert.equal(easy.intervalDays, 4);
  assert.equal(easy.repetitions, 1);
  assert.equal(easy.easeFactor, 2.65);
});

test('SM-2 easeFactor never drops below 1.3 after repeated again/hard ratings', () => {
  const now = 1_700_000_000_000;
  let state = createInitialSm2State(now);
  for (let i = 0; i < 20; i += 1) {
    state = computeNextSm2Review(state, i % 2 === 0 ? 'again' : 'hard', now + i * 60_000);
    assert.ok(state.easeFactor >= MIN_EASE_FACTOR, `easeFactor ${state.easeFactor} fell below ${MIN_EASE_FACTOR}`);
  }
  assert.equal(state.easeFactor, MIN_EASE_FACTOR);
});

test('previewRatingIntervals, formatIntervalLabel, getDueFlashcards, and computeDeckStats work accurately', () => {
  const now = 1_700_000_000_000;
  const fresh = createInitialSm2State(now);
  assert.deepEqual(previewRatingIntervals(fresh, now), {
    again: '10m',
    hard: '1d',
    good: '1d',
    easy: '4d',
  });

  assert.equal(formatIntervalLabel(0, AGAIN_RELEARN_MS), '10m');
  assert.equal(formatIntervalLabel(1), '1d');
  assert.equal(formatIntervalLabel(6), '6d');
  assert.equal(formatIntervalLabel(45), '1.5mo');
  assert.equal(formatIntervalLabel(438), '1.2y');

  const cards = [
    { ...createInitialSm2State(now - 5000), id: 'new-late', dueAt: now - 5000, createdAt: 200 },
    { ...createInitialSm2State(now - 5000), id: 'new-early', dueAt: now - 5000, createdAt: 100 },
    {
      id: 'review-oldest',
      easeFactor: 2.5,
      intervalDays: 6,
      repetitions: 2,
      lapses: 0,
      dueAt: now - 10_000,
      lastReviewedAt: now - 7 * DAY_MS,
      createdAt: 300,
    },
    {
      id: 'mastered-future',
      easeFactor: 2.6,
      intervalDays: 30,
      repetitions: 4,
      lapses: 0,
      dueAt: now + 10 * DAY_MS,
      lastReviewedAt: now - 5 * DAY_MS,
      createdAt: 50,
    },
  ];

  const due = getDueFlashcards(cards, now);
  assert.deepEqual(
    due.map((c) => c.id),
    ['review-oldest', 'new-early', 'new-late'],
  );

  const stats = computeDeckStats(cards, now);
  assert.equal(stats.total, 4);
  assert.equal(stats.newCount, 2);
  assert.equal(stats.dueCount, 3);
  assert.equal(stats.masteredCount, 1);
  assert.equal(stats.learningCount, 1);
  assert.equal(stats.retentionPct, 100);
});

test('flashcardsService enforces validation, CRUD, cascade delete, reviewCard, due counts, and pub/sub', async () => {
  resetMemoryFlashcardsStore();
  let notifications = 0;
  const unsubscribe = subscribeFlashcards(() => {
    notifications += 1;
  });

  try {
    await assert.rejects(() => createDeck({ workspaceId: 'ws-1', name: '   ' }), /Deck name cannot be empty/);
    await assert.rejects(() => createDeck({ workspaceId: '', name: 'Bio' }), /Workspace ID is required/);

    const deck = await createDeck({
      workspaceId: 'ws-1',
      name: 'Cell Biology',
      description: 'Organelles and pathways',
      notebookId: 'nb-1',
    });
    assert.equal(deck.name, 'Cell Biology');
    assert.equal((await listDecks('ws-1')).length, 1);

    const updatedDeck = await updateDeck(deck.id, { name: 'Molecular Biology' });
    assert.equal(updatedDeck?.name, 'Molecular Biology');
    await assert.rejects(() => updateDeck(deck.id, { name: '  ' }), /Deck name cannot be empty/);

    await assert.rejects(
      () => createCard({ deckId: deck.id, workspaceId: 'ws-1', front: '', back: 'ATP' }),
      /front cannot be empty/i,
    );
    await assert.rejects(
      () => createCard({ deckId: deck.id, workspaceId: 'ws-1', front: 'Mitochondria?', back: '   ' }),
      /back cannot be empty/i,
    );
    await assert.rejects(
      () => createCard({ deckId: 'missing-deck', workspaceId: 'ws-1', front: 'Q', back: 'A' }),
      /does not exist/i,
    );

    const t0 = 1_700_000_000_000;
    const card1 = await createCard({
      deckId: deck.id,
      workspaceId: 'ws-1',
      front: 'Powerhouse of the cell?',
      back: 'Mitochondria',
      hint: 'Produces ATP',
      tags: ['organelles', 'Organelles', 'bio'],
      sourceNotebookId: 'nb-1',
      sourcePageId: 'page-1',
      now: t0,
    });
    assert.deepEqual(card1.tags, ['organelles', 'bio']);
    assert.equal(await getDueFlashcardCount('ws-1', t0), 1);

    const card2 = await createCard({
      deckId: deck.id,
      workspaceId: 'ws-1',
      front: 'Site of photosynthesis?',
      back: 'Chloroplast',
      now: t0,
    });
    assert.equal((await listCardsByDeck(deck.id)).length, 2);
    assert.equal(await getDueFlashcardCount('ws-1', t0), 2);

    const editedCard = await updateCard(card2.id, { front: 'Plant photosynthesis organelle?' });
    assert.equal(editedCard?.front, 'Plant photosynthesis organelle?');

    const reviewed = await reviewCard(card1.id, 'good', t0);
    assert.equal(reviewed?.intervalDays, 1);
    assert.equal(reviewed?.repetitions, 1);
    assert.equal(reviewed?.dueAt, t0 + DAY_MS);
    assert.equal(await getDueFlashcardCount('ws-1', t0), 1);
    assert.equal(await getDueFlashcardCount('ws-1', t0 + DAY_MS), 2);

    await deleteCard(card2.id);
    assert.equal(await getCard(card2.id), undefined);
    assert.equal((await listCardsByDeck(deck.id)).length, 1);

    await deleteDeck(deck.id);
    assert.equal(await getDeck(deck.id), undefined);
    assert.equal((await listAllCards('ws-1')).length, 0);
    assert.ok(notifications >= 6);
  } finally {
    unsubscribe();
    resetMemoryFlashcardsStore();
  }
});

test('flashcards backup adapter validates, remaps deck/workspace/notebook/page IDs, and round-trips', async () => {
  resetMemoryFlashcardsStore();
  ensureFlashcardsBackupRegistered();
  const registered = getFlashcardsBackupAdapter();
  assert.ok(registered, 'FlashcardsBackupAdapter should be registered in backupExtensions');

  const adapter = createFlashcardsBackupAdapter();
  const t0 = 1_700_000_000_000;
  const deck = await createDeck({
    workspaceId: 'ws-old',
    name: 'Calculus',
    notebookId: 'nb-old',
    now: t0,
  });
  await createCard({
    deckId: deck.id,
    workspaceId: 'ws-old',
    front: 'Derivative of sin(x)?',
    back: 'cos(x)',
    sourceNotebookId: 'nb-old',
    sourcePageId: 'page-old',
    now: t0,
  });

  const exported = await adapter.exportForWorkspace('ws-old');
  assert.ok(exported);
  assert.equal(exported.decks.length, 1);
  assert.equal(exported.cards.length, 1);

  const validated = adapter.validate(exported);
  let seq = 0;
  const remapped = adapter.remap(
    validated,
    new Map([['ws-old', 'ws-new']]),
    (prefix) => `${prefix}-restored-${++seq}`,
    t0 + 5000,
    {
      notebooks: new Map([['nb-old', 'nb-new']]),
      pages: new Map([['page-old', 'page-new']]),
    },
  );

  resetMemoryFlashcardsStore();
  await adapter.importForWorkspace(remapped);

  const importedDecks = await listDecks('ws-new');
  const importedCards = await listAllCards('ws-new');
  assert.equal(importedDecks.length, 1);
  assert.equal(importedCards.length, 1);
  assert.equal(importedDecks[0].id, 'fcdeck-restored-1');
  assert.equal(importedDecks[0].notebookId, 'nb-new');
  assert.equal(importedCards[0].id, 'fccard-restored-2');
  assert.equal(importedCards[0].deckId, 'fcdeck-restored-1');
  assert.equal(importedCards[0].sourceNotebookId, 'nb-new');
  assert.equal(importedCards[0].sourcePageId, 'page-new');

  assert.throws(() => adapter.validate({ decks: 'bad', cards: [] }), /decks must be an array/);
  assert.throws(
    () =>
      adapter.validate({
        decks: [],
        cards: [{ id: 'c1', deckId: 'missing', workspaceId: 'ws', front: 'F', back: 'B' }],
      }),
    /unknown deck/,
  );

  resetMemoryFlashcardsStore();
});

test('Flashcards UI components & NotebookFloatingToolbar follow Wave 4B contracts', async () => {
  const [dashboard, host, modal, toolbar] = await Promise.all([
    readSource('../src/components/flashcards/FlashcardsDashboard.tsx'),
    readSource('../src/components/flashcards/FlashcardsHost.tsx'),
    readSource('../src/components/flashcards/QuickAddFlashcardModal.tsx'),
    readSource('../src/components/notebook/NotebookFloatingToolbar.tsx'),
  ]);

  assert.match(dashboard, /export function FlashcardsDashboard/);
  assert.match(dashboard, /export default FlashcardsDashboard/);
  assert.match(dashboard, /prefers-reduced-motion:\s*reduce/);
  assert.match(dashboard, /tabular-nums/);
  assert.match(dashboard, /perspective:\s*1200px/);
  assert.match(dashboard, /rotateY\(180deg\)/);

  assert.match(host, /export function FlashcardsHost/);
  assert.match(host, /export default FlashcardsHost/);
  assert.match(host, /panvas:create-flashcard/);
  assert.match(host, /panvas:batch-create-flashcards/);
  assert.match(host, /panvas:batch-create-flashcards-result/);
  assert.match(host, /ensureFlashcardsBackupRegistered/);

  assert.match(modal, /export function QuickAddFlashcardModal/);
  assert.match(modal, /export default QuickAddFlashcardModal/);

  const stripSection = toolbar.slice(toolbar.indexOf('function TextFormattingStrip'));
  assert.match(stripSection, /panvas-text-formatting-strip/);
  assert.match(stripSection, /aria-label="Create flashcard from selected text"/);
  assert.match(stripSection, /panvas:create-flashcard/);
});

test('batchCreateFlashcards validates input, creates & reuses matching decks cleanly', async () => {
  resetMemoryFlashcardsStore();
  try {
    await assert.rejects(
      () =>
        batchCreateFlashcards({
          workspaceId: 'ws-ai',
          deckTitle: '  ',
          cards: [{ front: 'Q1', back: 'A1' }],
        }),
      /Deck title cannot be empty/,
    );
    await assert.rejects(
      () =>
        batchCreateFlashcards({
          workspaceId: 'ws-ai',
          deckTitle: 'Algorithms',
          cards: [{ front: ' ', back: 'A1' }],
        }),
      /No valid flashcards/,
    );

    const first = await batchCreateFlashcards({
      workspaceId: 'ws-ai',
      deckTitle: 'Dynamic Programming',
      notebookId: 'nb-1',
      pageId: 'page-1',
      cards: [
        { front: 'What is overlapping subproblems?', back: 'Same subproblems solved repeatedly.', tags: ['dp', 'algorithms'] },
        { front: '', back: 'Skipped invalid draft' },
        { front: 'Memoization vs Tabulation?', back: 'Top-down recursive vs bottom-up iterative.', hint: 'Order of evaluation' },
      ],
      now: 1_700_000_000_000,
    });

    assert.equal(first.reusedDeck, false);
    assert.equal(first.createdCount, 2);
    assert.equal(first.deck.name, 'Dynamic Programming');
    assert.equal(first.cards[0].sourceNotebookId, 'nb-1');
    assert.equal(first.cards[0].sourcePageId, 'page-1');
    assert.equal(first.cards[1].hint, 'Order of evaluation');

    // Case-insensitive deck reuse on second batch for same deck title
    const second = await batchCreateFlashcards({
      workspaceId: 'ws-ai',
      deckTitle: 'dynamic programming',
      notebookId: 'nb-1',
      pageId: 'page-2',
      cards: [{ front: 'Optimal substructure?', back: 'Optimal solution constructed from optimal subproblem solutions.' }],
      now: 1_700_000_010_000,
    });

    assert.equal(second.reusedDeck, true);
    assert.equal(second.deck.id, first.deck.id);
    assert.equal(second.createdCount, 1);
    assert.equal((await listDecks('ws-ai')).length, 1);
    assert.equal((await listCardsByDeck(first.deck.id)).length, 3);
  } finally {
    resetMemoryFlashcardsStore();
  }
});
