// ============================================
// Panvas — Flashcards & SM-2 Spaced Repetition Studio
// Calm tactile stationery UI across Light / Dark / Ink themes
// ============================================

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  BookOpen,
  CheckCircle2,
  Columns2,
  ExternalLink,
  Eye,
  EyeOff,
  FolderOpen,
  Layers,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { useLocation } from 'wouter';
import type { FlashcardDeck, FlashcardItem } from '@/lib/flashcardsDb';
import {
  computeDeckStats,
  getDueFlashcards,
  isMasteredFlashcard,
  isNewFlashcard,
  previewRatingIntervals,
  type Sm2ReviewRating,
} from '@/lib/flashcardsSm2';
import { dispatchOpenInSplit } from '@/lib/splitScreenState';
import {
  createCard,
  createDeck,
  deleteCard,
  deleteDeck,
  ensureFlashcardsBackupRegistered,
  listAllCards,
  listDecks,
  reviewCard,
  subscribeFlashcards,
  updateCard,
  updateDeck,
} from '@/services/flashcardsService';
import { useUIStore } from '@/stores/uiStore';
import { useWorkspaceStore } from '@/stores/workspaceStore';
import { QuickAddFlashcardModal } from './QuickAddFlashcardModal';

type DashboardMode = 'overview' | 'deck' | 'study';
type CardFilterTab = 'all' | 'due' | 'new' | 'mastered';

const RATING_CONFIG: ReadonlyArray<{
  rating: Sm2ReviewRating;
  shortcut: string;
  label: string;
  buttonClass: string;
}> = [
  {
    rating: 'again',
    shortcut: '1',
    label: 'Again',
    buttonClass:
      'border-panvas-accent-rose/35 bg-panvas-accent-rose/10 text-panvas-accent-rose hover:bg-panvas-accent-rose/15',
  },
  {
    rating: 'hard',
    shortcut: '2',
    label: 'Hard',
    buttonClass:
      'border-panvas-accent-amber/35 bg-panvas-accent-amber/10 text-panvas-accent-amber hover:bg-panvas-accent-amber/15',
  },
  {
    rating: 'good',
    shortcut: '3',
    label: 'Good',
    buttonClass:
      'border-panvas-accent-blue/35 bg-panvas-accent-blue/10 text-panvas-accent-blue hover:bg-panvas-accent-blue/15',
  },
  {
    rating: 'easy',
    shortcut: '4',
    label: 'Easy',
    buttonClass:
      'border-panvas-accent-emerald/35 bg-panvas-accent-emerald/10 text-panvas-accent-emerald hover:bg-panvas-accent-emerald/15',
  },
];

function formatCardStatusLabel(card: FlashcardItem, now: number): { label: string; className: string } {
  if (isNewFlashcard(card)) {
    return {
      label: 'New',
      className: 'border-panvas-accent-blue/30 bg-panvas-accent-blue/10 text-panvas-accent-blue',
    };
  }
  if (card.dueAt <= now) {
    return {
      label: 'Due now',
      className: 'border-panvas-accent-amber/35 bg-panvas-accent-amber/10 text-panvas-accent-amber',
    };
  }
  if (isMasteredFlashcard(card)) {
    return {
      label: `Mastered · ${card.intervalDays}d`,
      className: 'border-panvas-accent-emerald/35 bg-panvas-accent-emerald/10 text-panvas-accent-emerald',
    };
  }
  return {
    label: `Next ${Math.max(1, Math.round(card.intervalDays))}d`,
    className: 'border-panvas-border-subtle bg-panvas-bg-secondary text-panvas-text-secondary',
  };
}

export function FlashcardsDashboard() {
  const [, navigate] = useLocation();
  const activeWorkspaceId = useWorkspaceStore((state) => state.activeWorkspaceId);
  const notebooks = useWorkspaceStore((state) => state.notebooks);
  const notebookPages = useWorkspaceStore((state) => state.notebookPages);
  const setActivePage = useWorkspaceStore((state) => state.setActivePage);
  const showToast = useUIStore((state) => state.showToast);

  const [decks, setDecks] = useState<FlashcardDeck[]>([]);
  const [cards, setCards] = useState<FlashcardItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [nowTick, setNowTick] = useState(() => Date.now());

  // Navigation mode
  const [mode, setMode] = useState<DashboardMode>('overview');
  const [selectedDeckId, setSelectedDeckId] = useState<string | null>(null);
  const [quickModalOpen, setQuickModalOpen] = useState(false);

  // Deck form
  const [isDeckFormOpen, setIsDeckFormOpen] = useState(false);
  const [editingDeckId, setEditingDeckId] = useState<string | null>(null);
  const [deckNameInput, setDeckNameInput] = useState('');
  const [deckDescInput, setDeckDescInput] = useState('');
  const [deckNotebookId, setDeckNotebookId] = useState('');
  const [deckError, setDeckError] = useState<string | null>(null);
  const [confirmDeleteDeckId, setConfirmDeleteDeckId] = useState<string | null>(null);

  // Deck detail / card browser
  const [cardSearch, setCardSearch] = useState('');
  const [cardFilter, setCardFilter] = useState<CardFilterTab>('all');
  const [isCardFormOpen, setIsCardFormOpen] = useState(false);
  const [editingCardId, setEditingCardId] = useState<string | null>(null);
  const [cardFrontInput, setCardFrontInput] = useState('');
  const [cardBackInput, setCardBackInput] = useState('');
  const [cardHintInput, setCardHintInput] = useState('');
  const [cardTagsInput, setCardTagsInput] = useState('');
  const [cardSourcePageId, setCardSourcePageId] = useState('');
  const [cardError, setCardError] = useState<string | null>(null);

  // Study mode
  const [studyScopeDeckId, setStudyScopeDeckId] = useState<string | null>(null); // null = all due
  const [studyQueue, setStudyQueue] = useState<FlashcardItem[]>([]);
  const [studyIndex, setStudyIndex] = useState(0);
  const [isFlipped, setIsFlipped] = useState(false);
  const [showHint, setShowHint] = useState(false);
  const [sessionCounts, setSessionCounts] = useState<Record<Sm2ReviewRating, number>>({
    again: 0,
    hard: 0,
    good: 0,
    easy: 0,
  });
  const [sessionDone, setSessionDone] = useState(false);
  const [isSubmittingReview, setIsSubmittingReview] = useState(false);

  useEffect(() => {
    ensureFlashcardsBackupRegistered();
  }, []);

  const reload = useCallback(() => {
    if (!activeWorkspaceId) {
      setDecks([]);
      setCards([]);
      setLoading(false);
      return;
    }
    void Promise.all([listDecks(activeWorkspaceId), listAllCards(activeWorkspaceId)])
      .then(([loadedDecks, loadedCards]) => {
        setDecks(loadedDecks);
        setCards(loadedCards);
        setNowTick(Date.now());
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [activeWorkspaceId]);

  useEffect(() => {
    reload();
    return subscribeFlashcards(reload);
  }, [reload]);

  const workspaceNotebooks = useMemo(
    () =>
      notebooks
        .filter((nb) => !nb.deletedAt && (!activeWorkspaceId || nb.workspaceId === activeWorkspaceId))
        .sort((a, b) => a.name.localeCompare(b.name)),
    [notebooks, activeWorkspaceId],
  );

  const notebookNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const nb of workspaceNotebooks) map.set(nb.id, nb.name);
    return map;
  }, [workspaceNotebooks]);

  const workspacePages = useMemo(() => {
    const nbIds = new Set(workspaceNotebooks.map((nb) => nb.id));
    return notebookPages
      .filter((page) => !page.deletedAt && nbIds.has(page.notebookId))
      .sort((a, b) => a.title.localeCompare(b.title));
  }, [notebookPages, workspaceNotebooks]);

  const pageById = useMemo(() => {
    const map = new Map<string, (typeof workspacePages)[number]>();
    for (const page of workspacePages) map.set(page.id, page);
    return map;
  }, [workspacePages]);

  const cardsByDeckId = useMemo(() => {
    const map = new Map<string, FlashcardItem[]>();
    for (const card of cards) {
      const list = map.get(card.deckId);
      if (list) list.push(card);
      else map.set(card.deckId, [card]);
    }
    return map;
  }, [cards]);

  const globalStats = useMemo(() => computeDeckStats(cards, nowTick), [cards, nowTick]);

  const selectedDeck = useMemo(
    () => decks.find((d) => d.id === selectedDeckId) ?? null,
    [decks, selectedDeckId],
  );

  const selectedDeckCards = useMemo(
    () => (selectedDeck ? cardsByDeckId.get(selectedDeck.id) ?? [] : []),
    [cardsByDeckId, selectedDeck],
  );

  const selectedDeckCounts = useMemo(() => {
    let due = 0;
    let fresh = 0;
    let mastered = 0;
    for (const c of selectedDeckCards) {
      if (c.dueAt <= nowTick) due += 1;
      if (isNewFlashcard(c)) fresh += 1;
      if (isMasteredFlashcard(c)) mastered += 1;
    }
    return { all: selectedDeckCards.length, due, new: fresh, mastered };
  }, [selectedDeckCards, nowTick]);

  const filteredDeckCards = useMemo(() => {
    const q = cardSearch.trim().toLocaleLowerCase();
    return selectedDeckCards.filter((card) => {
      if (cardFilter === 'due' && card.dueAt > nowTick) return false;
      if (cardFilter === 'new' && !isNewFlashcard(card)) return false;
      if (cardFilter === 'mastered' && !isMasteredFlashcard(card)) return false;
      if (!q) return true;
      const inFront = card.front.toLocaleLowerCase().includes(q);
      const inBack = card.back.toLocaleLowerCase().includes(q);
      const inHint = card.hint?.toLocaleLowerCase().includes(q) ?? false;
      const inTags = card.tags?.some((t) => t.toLocaleLowerCase().includes(q)) ?? false;
      return inFront || inBack || inHint || inTags;
    });
  }, [selectedDeckCards, cardFilter, cardSearch, nowTick]);

  const deckNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const d of decks) map.set(d.id, d.name);
    return map;
  }, [decks]);

  // Deck CRUD helpers
  const resetDeckForm = () => {
    setEditingDeckId(null);
    setDeckNameInput('');
    setDeckDescInput('');
    setDeckNotebookId('');
    setDeckError(null);
    setIsDeckFormOpen(false);
  };

  const startEditDeck = (deck: FlashcardDeck) => {
    setEditingDeckId(deck.id);
    setDeckNameInput(deck.name);
    setDeckDescInput(deck.description ?? '');
    setDeckNotebookId(deck.notebookId ?? '');
    setDeckError(null);
    setIsDeckFormOpen(true);
  };

  const handleSaveDeck = async (event: React.FormEvent) => {
    event.preventDefault();
    setDeckError(null);
    if (!activeWorkspaceId) {
      setDeckError('Open or create a workspace first.');
      return;
    }
    const trimmedName = deckNameInput.trim();
    if (!trimmedName) {
      setDeckError('Enter a deck name.');
      return;
    }
    const chosenNotebook = workspaceNotebooks.find((n) => n.id === deckNotebookId);
    try {
      if (editingDeckId) {
        await updateDeck(editingDeckId, {
          name: trimmedName,
          description: deckDescInput.trim() || null,
          notebookId: chosenNotebook?.id ?? null,
          subjectName: chosenNotebook?.name ?? null,
        });
        showToast(`Updated deck "${trimmedName}"`, 'success');
      } else {
        await createDeck({
          workspaceId: activeWorkspaceId,
          name: trimmedName,
          description: deckDescInput.trim() || undefined,
          notebookId: chosenNotebook?.id ?? null,
          subjectName: chosenNotebook?.name,
        });
        showToast(`Created deck "${trimmedName}"`, 'success');
      }
      resetDeckForm();
    } catch (err) {
      setDeckError(err instanceof Error ? err.message : 'Could not save deck.');
    }
  };

  const handleDeleteDeck = async (deck: FlashcardDeck) => {
    await deleteDeck(deck.id);
    setConfirmDeleteDeckId(null);
    if (selectedDeckId === deck.id) {
      setSelectedDeckId(null);
      setMode('overview');
    }
    showToast(`Deleted deck "${deck.name}"`, 'info');
  };

  // Card CRUD helpers
  const resetCardForm = () => {
    setEditingCardId(null);
    setCardFrontInput('');
    setCardBackInput('');
    setCardHintInput('');
    setCardTagsInput('');
    setCardSourcePageId('');
    setCardError(null);
    setIsCardFormOpen(false);
  };

  const startEditCard = (card: FlashcardItem) => {
    setEditingCardId(card.id);
    setCardFrontInput(card.front);
    setCardBackInput(card.back);
    setCardHintInput(card.hint ?? '');
    setCardTagsInput((card.tags ?? []).join(', '));
    setCardSourcePageId(card.sourcePageId ?? '');
    setCardError(null);
    setIsCardFormOpen(true);
  };

  const handleSaveCard = async (event: React.FormEvent) => {
    event.preventDefault();
    setCardError(null);
    if (!activeWorkspaceId || !selectedDeck) return;
    if (!cardFrontInput.trim()) {
      setCardError('Enter the front prompt for this card.');
      return;
    }
    if (!cardBackInput.trim()) {
      setCardError('Enter the back answer for this card.');
      return;
    }
    const tags = cardTagsInput
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);
    const linkedPage = cardSourcePageId ? pageById.get(cardSourcePageId) : undefined;
    try {
      if (editingCardId) {
        await updateCard(editingCardId, {
          front: cardFrontInput.trim(),
          back: cardBackInput.trim(),
          hint: cardHintInput.trim() || null,
          tags: tags.length > 0 ? tags : null,
          sourcePageId: linkedPage?.id ?? null,
          sourceNotebookId: linkedPage?.notebookId ?? selectedDeck.notebookId ?? null,
        });
        showToast('Flashcard updated', 'success');
      } else {
        await createCard({
          deckId: selectedDeck.id,
          workspaceId: activeWorkspaceId,
          front: cardFrontInput.trim(),
          back: cardBackInput.trim(),
          hint: cardHintInput.trim() || undefined,
          tags: tags.length > 0 ? tags : undefined,
          sourcePageId: linkedPage?.id ?? null,
          sourceNotebookId: linkedPage?.notebookId ?? selectedDeck.notebookId ?? null,
        });
        showToast(`Flashcard added to ${selectedDeck.name}`, 'success');
      }
      resetCardForm();
    } catch (err) {
      setCardError(err instanceof Error ? err.message : 'Could not save flashcard.');
    }
  };

  // Study session helpers
  const startStudySession = (deckId: string | null, includeAllCardsIfNoneDue = false) => {
    const now = Date.now();
    const pool = deckId ? (cardsByDeckId.get(deckId) ?? []) : cards;
    let queue = getDueFlashcards(pool, now);
    if (queue.length === 0 && includeAllCardsIfNoneDue && pool.length > 0) {
      queue = pool.slice().sort((a, b) => a.dueAt - b.dueAt || a.createdAt - b.createdAt);
    }
    if (queue.length === 0) {
      showToast('No cards due right now.', 'info');
      return;
    }
    setStudyScopeDeckId(deckId);
    setStudyQueue(queue);
    setStudyIndex(0);
    setIsFlipped(false);
    setShowHint(false);
    setSessionCounts({ again: 0, hard: 0, good: 0, easy: 0 });
    setSessionDone(false);
    setMode('study');
  };

  const exitStudySession = useCallback(() => {
    setMode(selectedDeckId ? 'deck' : 'overview');
    setSessionDone(false);
    setIsFlipped(false);
    setShowHint(false);
  }, [selectedDeckId]);

  const currentStudyCard = !sessionDone ? studyQueue[studyIndex] ?? null : null;

  const ratingPreviews = useMemo(
    () => (currentStudyCard ? previewRatingIntervals(currentStudyCard, nowTick) : null),
    [currentStudyCard, nowTick],
  );

  const handleRateCurrentCard = useCallback(
    async (rating: Sm2ReviewRating) => {
      if (!currentStudyCard || isSubmittingReview) return;
      setIsSubmittingReview(true);
      try {
        await reviewCard(currentStudyCard.id, rating, Date.now());
        setSessionCounts((prev) => ({ ...prev, [rating]: prev[rating] + 1 }));
        if (studyIndex + 1 >= studyQueue.length) {
          setSessionDone(true);
          setIsFlipped(false);
          setShowHint(false);
        } else {
          setStudyIndex((i) => i + 1);
          setIsFlipped(false);
          setShowHint(false);
        }
      } finally {
        setIsSubmittingReview(false);
      }
    },
    [currentStudyCard, isSubmittingReview, studyIndex, studyQueue.length],
  );

  // Study mode keyboard shortcuts (Space flip, 1-4 rate, Esc exit)
  useEffect(() => {
    if (mode !== 'study') return;
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      if (event.key === 'Escape') {
        event.preventDefault();
        exitStudySession();
        return;
      }

      if (sessionDone || !currentStudyCard) return;

      if (event.code === 'Space' || event.key === ' ') {
        event.preventDefault();
        setIsFlipped((flipped) => !flipped);
        return;
      }

      if (!isFlipped) return;

      if (event.key === '1') {
        event.preventDefault();
        void handleRateCurrentCard('again');
      } else if (event.key === '2') {
        event.preventDefault();
        void handleRateCurrentCard('hard');
      } else if (event.key === '3') {
        event.preventDefault();
        void handleRateCurrentCard('good');
      } else if (event.key === '4') {
        event.preventDefault();
        void handleRateCurrentCard('easy');
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mode, sessionDone, currentStudyCard, isFlipped, handleRateCurrentCard, exitStudySession]);

  const handleOpenSourcePage = async (pageId: string, split: boolean) => {
    if (split) {
      dispatchOpenInSplit({ kind: 'notebook-page', id: pageId, title: pageById.get(pageId)?.title });
      navigate('/app');
      return;
    }
    await setActivePage(pageId);
    navigate('/app');
  };

  const totalReviewedInSession =
    sessionCounts.again + sessionCounts.hard + sessionCounts.good + sessionCounts.easy;

  return (
    <div className="mt-4 space-y-5 pb-10">
      <style>{`
        .panvas-fc-scene {
          perspective: 1200px;
        }
        .panvas-fc-inner {
          position: relative;
          transform-style: preserve-3d;
          transition: transform 280ms cubic-bezier(0.23, 1, 0.32, 1);
        }
        .panvas-fc-inner.is-flipped {
          transform: rotateY(180deg);
        }
        .panvas-fc-face {
          backface-visibility: hidden;
          -webkit-backface-visibility: hidden;
        }
        .panvas-fc-back {
          transform: rotateY(180deg);
        }
        @media (prefers-reduced-motion: reduce) {
          .panvas-fc-inner {
            transform-style: flat;
            transition: none;
          }
          .panvas-fc-inner.is-flipped {
            transform: none;
          }
          .panvas-fc-back {
            transform: none;
          }
          .panvas-fc-face {
            transition: opacity 150ms ease;
          }
          .panvas-fc-inner:not(.is-flipped) .panvas-fc-back {
            opacity: 0;
            pointer-events: none;
          }
          .panvas-fc-inner.is-flipped .panvas-fc-front {
            opacity: 0;
            pointer-events: none;
          }
        }
      `}</style>

      {/* ================================================================
          KPI Strip — Always visible in Overview & Deck Browser
         ================================================================ */}
      {mode !== 'study' && (
        <section aria-label="Flashcards summary" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <div className="min-w-0 rounded-xl border border-panvas-border-subtle bg-panvas-bg-elevated p-3.5 shadow-sm">
            <div className="flex items-center justify-between text-[11px] font-medium text-panvas-text-tertiary">
              <span>Due Today</span>
              <span className="h-2 w-2 rounded-full bg-panvas-accent-amber" aria-hidden="true" />
            </div>
            <div className="mt-1.5 font-mono text-xl font-semibold tracking-tight tabular-nums text-panvas-text-primary">
              {globalStats.dueCount}
            </div>
            <p className="mt-0.5 text-[11px] tabular-nums text-panvas-text-tertiary">
              {globalStats.learningCount} in learning
            </p>
          </div>

          <div className="min-w-0 rounded-xl border border-panvas-border-subtle bg-panvas-bg-elevated p-3.5 shadow-sm">
            <div className="flex items-center justify-between text-[11px] font-medium text-panvas-text-tertiary">
              <span>New Cards</span>
              <span className="h-2 w-2 rounded-full bg-panvas-accent-blue" aria-hidden="true" />
            </div>
            <div className="mt-1.5 font-mono text-xl font-semibold tracking-tight tabular-nums text-panvas-text-primary">
              {globalStats.newCount}
            </div>
            <p className="mt-0.5 text-[11px] tabular-nums text-panvas-text-tertiary">
              {globalStats.total} total cards
            </p>
          </div>

          <div className="min-w-0 rounded-xl border border-panvas-border-subtle bg-panvas-bg-elevated p-3.5 shadow-sm">
            <div className="flex items-center justify-between text-[11px] font-medium text-panvas-text-tertiary">
              <span>Mastered</span>
              <span className="h-2 w-2 rounded-full bg-panvas-accent-emerald" aria-hidden="true" />
            </div>
            <div className="mt-1.5 font-mono text-xl font-semibold tracking-tight tabular-nums text-panvas-text-primary">
              {globalStats.masteredCount}
            </div>
            <p className="mt-0.5 text-[11px] tabular-nums text-panvas-text-tertiary">
              {globalStats.retentionPct > 0 ? `${globalStats.retentionPct}% recall rate` : '21d+ & 3+ reps'}
            </p>
          </div>

          <div className="min-w-0 rounded-xl border border-panvas-border-subtle bg-panvas-bg-elevated p-3.5 shadow-sm">
            <div className="flex items-center justify-between text-[11px] font-medium text-panvas-text-tertiary">
              <span>Total Decks</span>
              <Layers size={13} className="text-panvas-text-tertiary" aria-hidden="true" />
            </div>
            <div className="mt-1.5 font-mono text-xl font-semibold tracking-tight tabular-nums text-panvas-text-primary">
              {decks.length}
            </div>
            <p className="mt-0.5 text-[11px] text-panvas-text-tertiary">
              SM-2 spaced repetition
            </p>
          </div>
        </section>
      )}

      {/* ================================================================
          MODE 1 — Decks Overview
         ================================================================ */}
      {mode === 'overview' && (
        <section aria-label="Flashcard decks" className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-panvas-text-primary">Your Decks</h2>
              <p className="text-[11px] text-panvas-text-tertiary">
                Review due cards with SM-2 intervals or open a deck to add and edit prompts.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={globalStats.dueCount === 0}
                onClick={() => startStudySession(null)}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-panvas-accent-blue bg-panvas-accent-blue px-3 text-xs font-semibold text-white transition-opacity hover:opacity-95 active:scale-[0.97] motion-reduce:active:scale-100 disabled:cursor-not-allowed disabled:opacity-45 focus-ring"
              >
                <Play size={13} aria-hidden="true" />
                <span>Study All Due</span>
                <span className="rounded bg-white/20 px-1.5 py-0.5 font-mono text-[10px] tabular-nums">
                  {globalStats.dueCount}
                </span>
              </button>
              <button
                type="button"
                onClick={() => setQuickModalOpen(true)}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-panvas-border-default bg-panvas-bg-elevated px-3 text-xs font-medium text-panvas-text-primary transition-colors hover:bg-panvas-bg-hover active:scale-[0.97] motion-reduce:active:scale-100 focus-ring"
              >
                <Plus size={13} aria-hidden="true" />
                Quick Card
              </button>
              <button
                type="button"
                onClick={() => {
                  resetDeckForm();
                  setIsDeckFormOpen(true);
                }}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-panvas-border-default bg-panvas-bg-elevated px-3 text-xs font-medium text-panvas-text-primary transition-colors hover:bg-panvas-bg-hover active:scale-[0.97] motion-reduce:active:scale-100 focus-ring"
              >
                <FolderOpen size={13} aria-hidden="true" />
                New Deck
              </button>
            </div>
          </div>

          {isDeckFormOpen && (
            <form
              onSubmit={handleSaveDeck}
              className="rounded-xl border border-panvas-border-default bg-panvas-bg-elevated p-4 shadow-sm"
            >
              <div className="mb-3 flex items-center justify-between">
                <h3 className="text-xs font-semibold text-panvas-text-primary">
                  {editingDeckId ? 'Edit Deck' : 'Create Flashcard Deck'}
                </h3>
                <button
                  type="button"
                  onClick={resetDeckForm}
                  className="inline-flex h-7 w-7 items-center justify-center rounded-md text-panvas-text-secondary hover:bg-panvas-bg-hover hover:text-panvas-text-primary focus-ring"
                  aria-label="Close deck form"
                >
                  <X size={14} />
                </button>
              </div>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                <div>
                  <label htmlFor="fc-deck-name" className="mb-1 block text-[11px] font-medium text-panvas-text-secondary">
                    Deck Name
                  </label>
                  <input
                    id="fc-deck-name"
                    type="text"
                    value={deckNameInput}
                    onChange={(event) => setDeckNameInput(event.target.value)}
                    placeholder="e.g. Linear Algebra · Eigenvalues"
                    maxLength={140}
                    className="h-9 w-full rounded-lg border border-panvas-border-default bg-panvas-bg-primary px-2.5 text-xs text-panvas-text-primary placeholder:text-panvas-text-tertiary focus-ring"
                  />
                </div>
                <div>
                  <label htmlFor="fc-deck-notebook" className="mb-1 block text-[11px] font-medium text-panvas-text-secondary">
                    Linked Notebook <span className="text-panvas-text-tertiary">(optional)</span>
                  </label>
                  <select
                    id="fc-deck-notebook"
                    value={deckNotebookId}
                    onChange={(event) => setDeckNotebookId(event.target.value)}
                    className="h-9 w-full rounded-lg border border-panvas-border-default bg-panvas-bg-primary px-2.5 text-xs text-panvas-text-primary focus-ring"
                  >
                    <option value="">None (Standalone)</option>
                    {workspaceNotebooks.map((nb) => (
                      <option key={nb.id} value={nb.id}>
                        {nb.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="md:col-span-2">
                  <label htmlFor="fc-deck-desc" className="mb-1 block text-[11px] font-medium text-panvas-text-secondary">
                    Description <span className="text-panvas-text-tertiary">(optional)</span>
                  </label>
                  <input
                    id="fc-deck-desc"
                    type="text"
                    value={deckDescInput}
                    onChange={(event) => setDeckDescInput(event.target.value)}
                    placeholder="Key theorems, definitions, and proofs…"
                    maxLength={500}
                    className="h-9 w-full rounded-lg border border-panvas-border-default bg-panvas-bg-primary px-2.5 text-xs text-panvas-text-primary placeholder:text-panvas-text-tertiary focus-ring"
                  />
                </div>
              </div>
              {deckError && (
                <p role="alert" className="mt-2.5 text-xs text-panvas-accent-rose">
                  {deckError}
                </p>
              )}
              <div className="mt-3 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={resetDeckForm}
                  className="h-8 rounded-lg border border-panvas-border-default bg-panvas-bg-secondary px-3 text-xs font-medium text-panvas-text-primary hover:bg-panvas-bg-hover focus-ring"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="h-8 rounded-lg border border-panvas-accent-blue bg-panvas-accent-blue px-3.5 text-xs font-semibold text-white hover:opacity-95 active:scale-[0.97] motion-reduce:active:scale-100 focus-ring"
                >
                  {editingDeckId ? 'Save Changes' : 'Create Deck'}
                </button>
              </div>
            </form>
          )}

          {loading ? (
            <div className="rounded-xl border border-panvas-border-subtle bg-panvas-bg-elevated p-6 text-center text-xs text-panvas-text-tertiary">
              Loading flashcard decks…
            </div>
          ) : decks.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-panvas-border-default bg-panvas-bg-elevated px-6 py-12 text-center">
              <span className="mb-3 grid h-11 w-11 place-items-center rounded-xl border border-panvas-border-subtle bg-panvas-bg-secondary text-panvas-accent-blue">
                <Layers size={20} aria-hidden="true" />
              </span>
              <h3 className="text-sm font-semibold text-panvas-text-primary">No flashcard decks yet</h3>
              <p className="mt-1 max-w-md text-xs leading-relaxed text-panvas-text-tertiary">
                Create a deck for your subject or highlight text in any notebook and click Add Flashcard to turn notes into spaced-repetition cards.
              </p>
              <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    resetDeckForm();
                    setIsDeckFormOpen(true);
                  }}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-panvas-accent-blue bg-panvas-accent-blue px-3.5 text-xs font-semibold text-white hover:opacity-95 active:scale-[0.97] motion-reduce:active:scale-100 focus-ring"
                >
                  <Plus size={14} aria-hidden="true" />
                  Create First Deck
                </button>
                <button
                  type="button"
                  onClick={() => setQuickModalOpen(true)}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-panvas-border-default bg-panvas-bg-secondary px-3 text-xs font-medium text-panvas-text-primary hover:bg-panvas-bg-hover focus-ring"
                >
                  Quick Add Card
                </button>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2 xl:grid-cols-3">
              {decks.map((deck) => {
                const deckCards = cardsByDeckId.get(deck.id) ?? [];
                const stats = computeDeckStats(deckCards, nowTick);
                const linkedNbName = deck.notebookId ? notebookNameById.get(deck.notebookId) : deck.subjectName;
                const masteredPct = stats.total > 0 ? Math.round((stats.masteredCount / stats.total) * 100) : 0;
                const isConfirmingDelete = confirmDeleteDeckId === deck.id;

                return (
                  <article
                    key={deck.id}
                    className="flex flex-col justify-between rounded-xl border border-panvas-border-subtle bg-panvas-bg-elevated p-4 shadow-sm transition-colors hover:border-panvas-border-default"
                  >
                    <div>
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedDeckId(deck.id);
                              setCardSearch('');
                              setCardFilter('all');
                              resetCardForm();
                              setMode('deck');
                            }}
                            className="block max-w-full truncate text-left text-sm font-semibold text-panvas-text-primary hover:text-panvas-accent-blue focus-ring"
                          >
                            {deck.name}
                          </button>
                          {linkedNbName && (
                            <span className="mt-1 inline-flex items-center gap-1 rounded-md border border-panvas-border-subtle bg-panvas-bg-secondary px-1.5 py-0.5 text-[10px] font-medium text-panvas-text-secondary">
                              <BookOpen size={10} aria-hidden="true" />
                              {linkedNbName}
                            </span>
                          )}
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            onClick={() => startEditDeck(deck)}
                            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-panvas-text-tertiary transition-colors hover:bg-panvas-bg-hover hover:text-panvas-text-primary focus-ring"
                            aria-label={`Edit ${deck.name}`}
                            title="Edit deck"
                          >
                            <Pencil size={13} />
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setConfirmDeleteDeckId((cur) => (cur === deck.id ? null : deck.id))
                            }
                            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-panvas-text-tertiary transition-colors hover:bg-panvas-accent-rose/10 hover:text-panvas-accent-rose focus-ring"
                            aria-label={`Delete ${deck.name}`}
                            title="Delete deck"
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      </div>

                      {deck.description && (
                        <p className="mt-2 line-clamp-2 text-xs text-panvas-text-tertiary">
                          {deck.description}
                        </p>
                      )}

                      <div className="mt-3 grid grid-cols-3 gap-2 rounded-lg border border-panvas-border-subtle bg-panvas-bg-secondary/60 p-2 text-center">
                        <div>
                          <div className="font-mono text-sm font-semibold tabular-nums text-panvas-accent-amber">
                            {stats.dueCount}
                          </div>
                          <div className="text-[10px] text-panvas-text-tertiary">Due</div>
                        </div>
                        <div>
                          <div className="font-mono text-sm font-semibold tabular-nums text-panvas-accent-blue">
                            {stats.newCount}
                          </div>
                          <div className="text-[10px] text-panvas-text-tertiary">New</div>
                        </div>
                        <div>
                          <div className="font-mono text-sm font-semibold tabular-nums text-panvas-accent-emerald">
                            {stats.masteredCount}
                          </div>
                          <div className="text-[10px] text-panvas-text-tertiary">Mastered</div>
                        </div>
                      </div>

                      <div className="mt-2.5">
                        <div className="mb-1 flex items-center justify-between text-[10px] text-panvas-text-tertiary tabular-nums">
                          <span>{stats.total} {stats.total === 1 ? 'card' : 'cards'}</span>
                          <span>{masteredPct}% mastered</span>
                        </div>
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-panvas-bg-secondary">
                          <div
                            className="h-full rounded-full bg-panvas-accent-emerald transition-[width] duration-200"
                            style={{ width: `${masteredPct}%` }}
                          />
                        </div>
                      </div>
                    </div>

                    {isConfirmingDelete ? (
                      <div className="mt-3.5 flex items-center justify-between gap-2 rounded-lg border border-panvas-accent-rose/35 bg-panvas-accent-rose/10 px-2.5 py-2">
                        <span className="text-[11px] font-medium text-panvas-accent-rose">
                          Delete deck &amp; {stats.total} {stats.total === 1 ? 'card' : 'cards'}?
                        </span>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteDeckId(null)}
                            className="rounded px-2 py-1 text-[11px] font-medium text-panvas-text-primary hover:bg-panvas-bg-hover focus-ring"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeleteDeck(deck)}
                            className="rounded bg-panvas-accent-rose px-2 py-1 text-[11px] font-semibold text-white hover:opacity-95 focus-ring"
                          >
                            Delete
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="mt-3.5 flex items-center gap-2">
                        <button
                          type="button"
                          disabled={stats.total === 0}
                          onClick={() => startStudySession(deck.id, stats.dueCount === 0)}
                          className="inline-flex h-8 flex-1 items-center justify-center gap-1.5 rounded-lg border border-panvas-accent-blue bg-panvas-accent-blue px-3 text-xs font-semibold text-white transition-opacity hover:opacity-95 active:scale-[0.97] motion-reduce:active:scale-100 disabled:cursor-not-allowed disabled:opacity-45 focus-ring"
                        >
                          <Play size={12} aria-hidden="true" />
                          <span>{stats.dueCount > 0 ? `Study (${stats.dueCount})` : 'Review Ahead'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedDeckId(deck.id);
                            setCardSearch('');
                            setCardFilter('all');
                            resetCardForm();
                            setMode('deck');
                          }}
                          className="inline-flex h-8 items-center justify-center rounded-lg border border-panvas-border-default bg-panvas-bg-secondary px-3 text-xs font-medium text-panvas-text-primary transition-colors hover:bg-panvas-bg-hover active:scale-[0.97] motion-reduce:active:scale-100 focus-ring"
                        >
                          Cards
                        </button>
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* ================================================================
          MODE 2 — Deck Detail & Card Browser
         ================================================================ */}
      {mode === 'deck' && selectedDeck && (
        <section aria-label={`Deck ${selectedDeck.name}`} className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-panvas-border-subtle bg-panvas-bg-elevated p-4 shadow-sm">
            <div className="min-w-0">
              <button
                type="button"
                onClick={() => {
                  setMode('overview');
                  setSelectedDeckId(null);
                  resetCardForm();
                }}
                className="mb-1.5 inline-flex items-center gap-1 text-xs font-medium text-panvas-text-secondary hover:text-panvas-text-primary focus-ring"
              >
                <ArrowLeft size={13} aria-hidden="true" />
                All Decks
              </button>
              <h2 className="truncate text-base font-semibold text-panvas-text-primary">
                {selectedDeck.name}
              </h2>
              {selectedDeck.description && (
                <p className="mt-0.5 text-xs text-panvas-text-tertiary">{selectedDeck.description}</p>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={selectedDeckCards.length === 0}
                onClick={() =>
                  startStudySession(selectedDeck.id, selectedDeckCounts.due === 0)
                }
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-panvas-accent-blue bg-panvas-accent-blue px-3 text-xs font-semibold text-white transition-opacity hover:opacity-95 active:scale-[0.97] motion-reduce:active:scale-100 disabled:cursor-not-allowed disabled:opacity-45 focus-ring"
              >
                <Play size={13} aria-hidden="true" />
                {selectedDeckCounts.due > 0
                  ? `Study Due (${selectedDeckCounts.due})`
                  : 'Review Ahead'}
              </button>
              <button
                type="button"
                onClick={() => {
                  resetCardForm();
                  setIsCardFormOpen(true);
                }}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-panvas-border-default bg-panvas-bg-secondary px-3 text-xs font-medium text-panvas-text-primary transition-colors hover:bg-panvas-bg-hover active:scale-[0.97] motion-reduce:active:scale-100 focus-ring"
              >
                <Plus size={13} aria-hidden="true" />
                Add Card
              </button>
            </div>
          </div>

          {isCardFormOpen && (
            <form
              onSubmit={handleSaveCard}
              className="rounded-xl border border-panvas-border-default bg-panvas-bg-elevated p-4 shadow-sm"
            >
              <div className="mb-3 flex items-center justify-between">
                <h3 className="text-xs font-semibold text-panvas-text-primary">
                  {editingCardId ? 'Edit Flashcard' : `Add Card to ${selectedDeck.name}`}
                </h3>
                <button
                  type="button"
                  onClick={resetCardForm}
                  className="inline-flex h-7 w-7 items-center justify-center rounded-md text-panvas-text-secondary hover:bg-panvas-bg-hover focus-ring"
                  aria-label="Close card form"
                >
                  <X size={14} />
                </button>
              </div>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                <div>
                  <label htmlFor="fc-card-front" className="mb-1 block text-[11px] font-medium text-panvas-text-secondary">
                    Front (Prompt)
                  </label>
                  <textarea
                    id="fc-card-front"
                    rows={3}
                    value={cardFrontInput}
                    onChange={(event) => setCardFrontInput(event.target.value)}
                    placeholder="Question or concept…"
                    className="w-full rounded-lg border border-panvas-border-default bg-panvas-bg-primary px-2.5 py-2 text-xs text-panvas-text-primary placeholder:text-panvas-text-tertiary focus-ring"
                  />
                </div>
                <div>
                  <label htmlFor="fc-card-back" className="mb-1 block text-[11px] font-medium text-panvas-text-secondary">
                    Back (Answer)
                  </label>
                  <textarea
                    id="fc-card-back"
                    rows={3}
                    value={cardBackInput}
                    onChange={(event) => setCardBackInput(event.target.value)}
                    placeholder="Answer or explanation…"
                    className="w-full rounded-lg border border-panvas-border-default bg-panvas-bg-primary px-2.5 py-2 text-xs text-panvas-text-primary placeholder:text-panvas-text-tertiary focus-ring"
                  />
                </div>
                <div>
                  <label htmlFor="fc-card-hint" className="mb-1 block text-[11px] font-medium text-panvas-text-secondary">
                    Hint <span className="text-panvas-text-tertiary">(optional)</span>
                  </label>
                  <input
                    id="fc-card-hint"
                    type="text"
                    value={cardHintInput}
                    onChange={(event) => setCardHintInput(event.target.value)}
                    placeholder="Memory cue…"
                    className="h-9 w-full rounded-lg border border-panvas-border-default bg-panvas-bg-primary px-2.5 text-xs text-panvas-text-primary placeholder:text-panvas-text-tertiary focus-ring"
                  />
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <div>
                    <label htmlFor="fc-card-tags" className="mb-1 block text-[11px] font-medium text-panvas-text-secondary">
                      Tags
                    </label>
                    <input
                      id="fc-card-tags"
                      type="text"
                      value={cardTagsInput}
                      onChange={(event) => setCardTagsInput(event.target.value)}
                      placeholder="theorem, unit-2"
                      className="h-9 w-full rounded-lg border border-panvas-border-default bg-panvas-bg-primary px-2.5 text-xs text-panvas-text-primary placeholder:text-panvas-text-tertiary focus-ring"
                    />
                  </div>
                  <div>
                    <label htmlFor="fc-card-source" className="mb-1 block text-[11px] font-medium text-panvas-text-secondary">
                      Source Page
                    </label>
                    <select
                      id="fc-card-source"
                      value={cardSourcePageId}
                      onChange={(event) => setCardSourcePageId(event.target.value)}
                      className="h-9 w-full rounded-lg border border-panvas-border-default bg-panvas-bg-primary px-2 text-xs text-panvas-text-primary focus-ring"
                    >
                      <option value="">None</option>
                      {workspacePages.map((page) => (
                        <option key={page.id} value={page.id}>
                          {notebookNameById.get(page.notebookId) ?? 'Notebook'} › {page.title}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>
              {cardError && (
                <p role="alert" className="mt-2.5 text-xs text-panvas-accent-rose">
                  {cardError}
                </p>
              )}
              <div className="mt-3 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={resetCardForm}
                  className="h-8 rounded-lg border border-panvas-border-default bg-panvas-bg-secondary px-3 text-xs font-medium text-panvas-text-primary hover:bg-panvas-bg-hover focus-ring"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="h-8 rounded-lg border border-panvas-accent-blue bg-panvas-accent-blue px-3.5 text-xs font-semibold text-white hover:opacity-95 active:scale-[0.97] motion-reduce:active:scale-100 focus-ring"
                >
                  {editingCardId ? 'Save Card' : 'Add Card'}
                </button>
              </div>
            </form>
          )}

          {/* Filter & Search bar */}
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div
              role="group"
              aria-label="Filter cards"
              className="inline-flex max-w-full flex-wrap items-center gap-0.5 rounded-lg border border-panvas-border-subtle bg-panvas-bg-secondary p-0.5"
            >
              {(['all', 'due', 'new', 'mastered'] as const).map((tab) => {
                const active = cardFilter === tab;
                return (
                  <button
                    key={tab}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setCardFilter(tab)}
                    className={`rounded-md px-2.5 py-1 text-xs font-medium capitalize transition-colors focus-ring ${
                      active
                        ? 'bg-panvas-bg-elevated text-panvas-text-primary shadow-sm'
                        : 'text-panvas-text-secondary hover:text-panvas-text-primary'
                    }`}
                  >
                    {tab}{' '}
                    <span className="font-mono text-[10px] tabular-nums text-panvas-text-tertiary">
                      {selectedDeckCounts[tab]}
                    </span>
                  </button>
                );
              })}
            </div>

            <label className="relative flex w-full min-w-0 flex-1 items-center sm:w-auto sm:min-w-[220px] sm:max-w-xs">
              <Search size={14} className="pointer-events-none absolute left-2.5 text-panvas-text-tertiary" aria-hidden="true" />
              <input
                type="search"
                value={cardSearch}
                onChange={(event) => setCardSearch(event.target.value)}
                placeholder="Search cards or tags…"
                aria-label="Search cards in deck"
                className="h-8 w-full rounded-lg border border-panvas-border-subtle bg-panvas-bg-elevated pl-8 pr-3 text-xs text-panvas-text-primary placeholder:text-panvas-text-tertiary focus-ring"
              />
            </label>
          </div>

          {filteredDeckCards.length === 0 ? (
            <div className="rounded-xl border border-dashed border-panvas-border-default bg-panvas-bg-elevated px-6 py-10 text-center">
              <p className="text-xs font-medium text-panvas-text-primary">
                {selectedDeckCards.length === 0 ? 'No cards in this deck yet' : 'No cards match your filter'}
              </p>
              <p className="mt-1 text-[11px] text-panvas-text-tertiary">
                {selectedDeckCards.length === 0
                  ? 'Add your first flashcard above to start studying with SM-2.'
                  : 'Try clearing the search query or switching to All.'}
              </p>
            </div>
          ) : (
            <div className="space-y-2.5">
              {filteredDeckCards.map((card) => {
                const status = formatCardStatusLabel(card, nowTick);
                const sourcePage = card.sourcePageId ? pageById.get(card.sourcePageId) : undefined;
                return (
                  <article
                    key={card.id}
                    className="rounded-xl border border-panvas-border-subtle bg-panvas-bg-elevated p-3.5 shadow-sm"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className={`rounded-md border px-1.5 py-0.5 text-[10px] font-medium ${status.className}`}>
                            {status.label}
                          </span>
                          <span className="font-mono text-[10px] tabular-nums text-panvas-text-tertiary">
                            EF {card.easeFactor.toFixed(2)} · {card.repetitions} reps
                          </span>
                          {card.tags?.map((tag) => (
                            <span
                              key={tag}
                              className="rounded bg-panvas-bg-secondary px-1.5 py-0.5 text-[10px] text-panvas-text-secondary"
                            >
                              #{tag}
                            </span>
                          ))}
                        </div>
                        <p className="whitespace-pre-wrap text-xs font-semibold text-panvas-text-primary">
                          {card.front}
                        </p>
                        <p className="whitespace-pre-wrap border-t border-panvas-border-subtle/70 pt-1.5 text-xs text-panvas-text-secondary">
                          {card.back}
                        </p>
                        {card.hint && (
                          <p className="text-[11px] italic text-panvas-text-tertiary">
                            Hint: {card.hint}
                          </p>
                        )}
                      </div>

                      <div className="flex shrink-0 items-center gap-1">
                        {sourcePage && (
                          <button
                            type="button"
                            onClick={() => void handleOpenSourcePage(sourcePage.id, false)}
                            className="inline-flex h-7 items-center gap-1 rounded-md border border-panvas-border-subtle bg-panvas-bg-secondary px-2 text-[11px] text-panvas-text-secondary hover:bg-panvas-bg-hover hover:text-panvas-text-primary focus-ring"
                            title={`Open source page: ${sourcePage.title}`}
                          >
                            <ExternalLink size={11} aria-hidden="true" />
                            <span className="max-w-[110px] truncate">{sourcePage.title}</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => startEditCard(card)}
                          className="inline-flex h-7 w-7 items-center justify-center rounded-md text-panvas-text-tertiary hover:bg-panvas-bg-hover hover:text-panvas-text-primary focus-ring"
                          aria-label="Edit flashcard"
                          title="Edit flashcard"
                        >
                          <Pencil size={13} />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            void deleteCard(card.id);
                            showToast('Flashcard deleted', 'info');
                          }}
                          className="inline-flex h-7 w-7 items-center justify-center rounded-md text-panvas-text-tertiary hover:bg-panvas-accent-rose/10 hover:text-panvas-accent-rose focus-ring"
                          aria-label="Delete flashcard"
                          title="Delete flashcard"
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* ================================================================
          MODE 3 — 3D Flip-Card Study Mode
         ================================================================ */}
      {mode === 'study' && (
        <section aria-label="Flashcard study session" className="mx-auto max-w-2xl space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              onClick={exitStudySession}
              className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-panvas-border-default bg-panvas-bg-elevated px-2.5 text-xs font-medium text-panvas-text-primary hover:bg-panvas-bg-hover active:scale-[0.97] motion-reduce:active:scale-100 focus-ring"
            >
              <ArrowLeft size={13} aria-hidden="true" />
              Exit (Esc)
            </button>
            <div className="min-w-0 flex-1 text-center">
              <div className="truncate text-xs font-semibold text-panvas-text-primary">
                {studyScopeDeckId ? deckNameById.get(studyScopeDeckId) ?? 'Deck Study' : 'All Due Flashcards'}
              </div>
              {!sessionDone && studyQueue.length > 0 && (
                <div className="font-mono text-[11px] tabular-nums text-panvas-text-tertiary">
                  Card {studyIndex + 1} of {studyQueue.length}
                </div>
              )}
            </div>
            <div className="shrink-0 text-right font-mono text-[11px] tabular-nums text-panvas-text-tertiary sm:w-20">
              {totalReviewedInSession} done
            </div>
          </div>

          <div className="h-1.5 w-full overflow-hidden rounded-full bg-panvas-bg-secondary">
            <div
              className="h-full rounded-full bg-panvas-accent-blue transition-[width] duration-200"
              style={{
                width: `${
                  studyQueue.length === 0
                    ? 0
                    : sessionDone
                      ? 100
                      : Math.round((studyIndex / studyQueue.length) * 100)
                }%`,
              }}
            />
          </div>

          {sessionDone || !currentStudyCard ? (
            <div className="rounded-2xl border border-panvas-border-default bg-panvas-bg-elevated p-6 text-center shadow-sm">
              <span className="mx-auto mb-3 grid h-11 w-11 place-items-center rounded-full border border-panvas-accent-emerald/35 bg-panvas-accent-emerald/10 text-panvas-accent-emerald">
                <CheckCircle2 size={22} aria-hidden="true" />
              </span>
              <h2 className="text-base font-semibold text-panvas-text-primary">Session Complete</h2>
              <p className="mt-1 text-xs text-panvas-text-secondary tabular-nums">
                Reviewed <span className="font-mono font-semibold text-panvas-text-primary">{totalReviewedInSession}</span>{' '}
                {totalReviewedInSession === 1 ? 'card' : 'cards'} using SM-2 scheduling.
              </p>

              <div className="mx-auto mt-4 grid max-w-md grid-cols-2 gap-2 sm:grid-cols-4">
                {RATING_CONFIG.map((cfg) => (
                  <div
                    key={cfg.rating}
                    className="rounded-lg border border-panvas-border-subtle bg-panvas-bg-secondary/70 p-2"
                  >
                    <div className="font-mono text-base font-semibold tabular-nums text-panvas-text-primary">
                      {sessionCounts[cfg.rating]}
                    </div>
                    <div className="text-[11px] text-panvas-text-tertiary">{cfg.label}</div>
                  </div>
                ))}
              </div>

              <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={exitStudySession}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-panvas-accent-blue bg-panvas-accent-blue px-4 text-xs font-semibold text-white hover:opacity-95 active:scale-[0.97] motion-reduce:active:scale-100 focus-ring"
                >
                  Back to Decks
                </button>
                {getDueFlashcards(
                  studyScopeDeckId ? (cardsByDeckId.get(studyScopeDeckId) ?? []) : cards,
                  Date.now(),
                ).length > 0 && (
                  <button
                    type="button"
                    onClick={() => startStudySession(studyScopeDeckId)}
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-panvas-border-default bg-panvas-bg-secondary px-3.5 text-xs font-medium text-panvas-text-primary hover:bg-panvas-bg-hover focus-ring"
                  >
                    <RotateCcw size={13} aria-hidden="true" />
                    Study Newly Due
                  </button>
                )}
              </div>
            </div>
          ) : (
            <>
              <div className="panvas-fc-scene">
                <div
                  role="button"
                  tabIndex={0}
                  aria-label={isFlipped ? 'Flashcard answer side. Press Space to show prompt.' : 'Flashcard prompt side. Press Space to reveal answer.'}
                  onClick={() => setIsFlipped((f) => !f)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      setIsFlipped((f) => !f);
                    }
                  }}
                  className={`panvas-fc-inner min-h-[290px] w-full cursor-pointer select-text rounded-2xl focus-ring ${
                    isFlipped ? 'is-flipped' : ''
                  }`}
                >
                  {/* FRONT FACE */}
                  <div className="panvas-fc-face panvas-fc-front absolute inset-0 flex flex-col justify-between rounded-2xl border border-panvas-border-default bg-panvas-bg-elevated p-6 shadow-sm">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 rounded-md border border-panvas-border-subtle bg-panvas-bg-secondary px-2 py-0.5 text-[11px] font-medium text-panvas-text-secondary">
                        <Sparkles size={11} className="text-panvas-accent-blue" aria-hidden="true" />
                        {deckNameById.get(currentStudyCard.deckId) ?? 'Flashcard'}
                      </span>
                      <span className="text-[11px] font-medium uppercase tracking-wider text-panvas-text-tertiary">
                        Prompt
                      </span>
                    </div>

                    <div className="my-auto py-4 text-center">
                      <p className="whitespace-pre-wrap text-base font-medium leading-relaxed text-panvas-text-primary sm:text-lg">
                        {currentStudyCard.front}
                      </p>
                      {currentStudyCard.hint && (
                        <div className="mt-4">
                          <button
                            type="button"
                            onClick={(event) => {
                              event.stopPropagation();
                              setShowHint((h) => !h);
                            }}
                            className="inline-flex items-center gap-1 rounded-md border border-panvas-border-subtle bg-panvas-bg-secondary px-2.5 py-1 text-[11px] font-medium text-panvas-text-secondary hover:bg-panvas-bg-hover focus-ring"
                          >
                            {showHint ? <EyeOff size={12} aria-hidden="true" /> : <Eye size={12} aria-hidden="true" />}
                            {showHint ? 'Hide Hint' : 'Show Hint'}
                          </button>
                          {showHint && (
                            <p className="mt-2 text-xs italic text-panvas-text-secondary">
                              {currentStudyCard.hint}
                            </p>
                          )}
                        </div>
                      )}
                    </div>

                    <div className="flex items-center justify-between text-[11px] text-panvas-text-tertiary">
                      <span>Click card or press Space to flip</span>
                      <span className="font-mono tabular-nums">
                        EF {currentStudyCard.easeFactor.toFixed(2)}
                      </span>
                    </div>
                  </div>

                  {/* BACK FACE */}
                  <div className="panvas-fc-face panvas-fc-back absolute inset-0 flex flex-col justify-between rounded-2xl border border-panvas-accent-blue/35 bg-panvas-bg-elevated p-6 shadow-sm">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 rounded-md border border-panvas-accent-blue/25 bg-panvas-accent-blue/10 px-2 py-0.5 text-[11px] font-medium text-panvas-accent-blue">
                        Answer
                      </span>
                      <span className="max-w-[60%] truncate text-[11px] text-panvas-text-tertiary">
                        {currentStudyCard.front}
                      </span>
                    </div>

                    <div className="my-auto py-4 text-center">
                      <p className="whitespace-pre-wrap text-base font-medium leading-relaxed text-panvas-text-primary sm:text-lg">
                        {currentStudyCard.back}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-panvas-border-subtle pt-3">
                      {currentStudyCard.sourcePageId && pageById.has(currentStudyCard.sourcePageId) ? (
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={(event) => {
                              event.stopPropagation();
                              void handleOpenSourcePage(currentStudyCard.sourcePageId!, false);
                            }}
                            className="inline-flex h-7 items-center gap-1 rounded-md border border-panvas-border-subtle bg-panvas-bg-secondary px-2 text-[11px] font-medium text-panvas-text-primary hover:bg-panvas-bg-hover focus-ring"
                          >
                            <ExternalLink size={11} aria-hidden="true" />
                            Open source page
                          </button>
                          <button
                            type="button"
                            onClick={(event) => {
                              event.stopPropagation();
                              void handleOpenSourcePage(currentStudyCard.sourcePageId!, true);
                            }}
                            className="inline-flex h-7 items-center gap-1 rounded-md border border-panvas-border-subtle bg-panvas-bg-secondary px-2 text-[11px] font-medium text-panvas-text-secondary hover:bg-panvas-bg-hover hover:text-panvas-text-primary focus-ring"
                            title="Open source page in Split View"
                          >
                            <Columns2 size={11} aria-hidden="true" />
                            Split
                          </button>
                        </div>
                      ) : (
                        <span className="text-[11px] text-panvas-text-tertiary">
                          Rate recall using keys 1–4
                        </span>
                      )}
                      <span className="font-mono text-[11px] tabular-nums text-panvas-text-tertiary">
                        Reps {currentStudyCard.repetitions} · Lapses {currentStudyCard.lapses}
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              {!isFlipped ? (
                <div className="flex justify-center pt-1">
                  <button
                    type="button"
                    onClick={() => setIsFlipped(true)}
                    className="inline-flex h-10 items-center gap-2 rounded-xl border border-panvas-accent-blue bg-panvas-accent-blue px-6 text-xs font-semibold text-white transition-opacity hover:opacity-95 active:scale-[0.97] motion-reduce:active:scale-100 focus-ring"
                  >
                    Show Answer
                    <span className="rounded bg-white/20 px-1.5 py-0.5 font-mono text-[10px]">
                      Space
                    </span>
                  </button>
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4" role="group" aria-label="Rate flashcard recall">
                  {RATING_CONFIG.map((cfg) => (
                    <button
                      key={cfg.rating}
                      type="button"
                      disabled={isSubmittingReview}
                      onClick={() => void handleRateCurrentCard(cfg.rating)}
                      className={`flex flex-col items-center justify-center rounded-xl border px-3 py-2.5 text-center transition-colors active:scale-[0.97] motion-reduce:active:scale-100 disabled:opacity-50 focus-ring ${cfg.buttonClass}`}
                    >
                      <span className="text-xs font-semibold">
                        <span className="mr-1 font-mono text-[11px] opacity-75">{cfg.shortcut} ·</span>
                        {cfg.label}
                      </span>
                      <span className="mt-0.5 font-mono text-[11px] tabular-nums opacity-90">
                        {ratingPreviews?.[cfg.rating] ?? ''}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </>
          )}
        </section>
      )}

      <QuickAddFlashcardModal
        isOpen={quickModalOpen}
        onClose={() => setQuickModalOpen(false)}
      />
    </div>
  );
}

export default FlashcardsDashboard;
