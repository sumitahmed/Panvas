// ============================================
// Panvas — Pure SM-2 Spaced Repetition Engine
// Zero DOM / Dexie dependencies (Node-testable)
// ============================================

export type Sm2ReviewRating = 'again' | 'hard' | 'good' | 'easy';

export interface Sm2State {
  easeFactor: number;     // default 2.5, floor 1.3
  intervalDays: number;   // 0 for new/lapsed
  repetitions: number;    // consecutive successful reviews
  lapses: number;         // count of 'again' ratings
  dueAt: number;          // epoch ms
  lastReviewedAt?: number | null;
}

export interface Sm2ReviewOutcome extends Sm2State {
  nextLabel: string;      // e.g. '10m', '1d', '4d', '6d', '15d'
}

export interface DeckStatsSummary {
  total: number;
  newCount: number;
  dueCount: number;
  learningCount: number;
  masteredCount: number;
  retentionPct: number;
}

export const MIN_EASE_FACTOR = 1.3;
export const DEFAULT_EASE_FACTOR = 2.5;
export const DAY_MS = 86_400_000;
export const AGAIN_RELEARN_MS = 10 * 60_000;

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function normalizeState(state: Sm2State, now: number): Sm2State {
  const easeFactor = Number.isFinite(state.easeFactor)
    ? Math.max(MIN_EASE_FACTOR, round2(state.easeFactor))
    : DEFAULT_EASE_FACTOR;
  const intervalDays = Number.isFinite(state.intervalDays)
    ? Math.max(0, state.intervalDays)
    : 0;
  const repetitions = Number.isFinite(state.repetitions)
    ? Math.max(0, Math.floor(state.repetitions))
    : 0;
  const lapses = Number.isFinite(state.lapses)
    ? Math.max(0, Math.floor(state.lapses))
    : 0;
  const dueAt = Number.isFinite(state.dueAt) ? state.dueAt : now;
  const lastReviewedAt = typeof state.lastReviewedAt === 'number' && Number.isFinite(state.lastReviewedAt)
    ? state.lastReviewedAt
    : null;
  return { easeFactor, intervalDays, repetitions, lapses, dueAt, lastReviewedAt };
}

export function createInitialSm2State(now = Date.now()): Sm2State {
  const safeNow = Number.isFinite(now) ? Math.round(now) : Date.now();
  return {
    easeFactor: DEFAULT_EASE_FACTOR,
    intervalDays: 0,
    repetitions: 0,
    lapses: 0,
    dueAt: safeNow,
    lastReviewedAt: null,
  };
}

export function formatIntervalLabel(intervalDays: number, dueDeltaMs?: number): string {
  if (!Number.isFinite(intervalDays) || intervalDays <= 0) {
    if (typeof dueDeltaMs === 'number' && Number.isFinite(dueDeltaMs) && dueDeltaMs > 0) {
      const minutes = Math.max(1, Math.round(dueDeltaMs / 60_000));
      if (minutes < 60) return `${minutes}m`;
      const hours = Math.max(1, Math.round(minutes / 60));
      return `${hours}h`;
    }
    return '10m';
  }
  const roundedDays = Math.max(1, Math.round(intervalDays));
  if (roundedDays < 30) {
    return `${roundedDays}d`;
  }
  if (roundedDays < 365) {
    const months = Math.round((roundedDays / 30) * 10) / 10;
    return `${months}mo`;
  }
  const years = Math.round((roundedDays / 365) * 10) / 10;
  return `${years}y`;
}

export function computeNextSm2Review(
  state: Sm2State,
  rating: Sm2ReviewRating,
  now = Date.now(),
): Sm2ReviewOutcome {
  const safeNow = Number.isFinite(now) ? Math.round(now) : Date.now();
  const base = normalizeState(state, safeNow);

  if (rating === 'again') {
    const easeFactor = Math.max(MIN_EASE_FACTOR, round2(base.easeFactor - 0.2));
    return {
      easeFactor,
      intervalDays: 0,
      repetitions: 0,
      lapses: base.lapses + 1,
      dueAt: safeNow + AGAIN_RELEARN_MS,
      lastReviewedAt: safeNow,
      nextLabel: '10m',
    };
  }

  if (rating === 'hard') {
    const easeFactor = Math.max(MIN_EASE_FACTOR, round2(base.easeFactor - 0.15));
    const repetitions = base.repetitions === 0 ? 1 : base.repetitions + 1;
    const intervalDays = base.intervalDays <= 0
      ? 1
      : Math.max(1, Math.round(base.intervalDays * 1.2));
    const deltaMs = intervalDays * DAY_MS;
    return {
      easeFactor,
      intervalDays,
      repetitions,
      lapses: base.lapses,
      dueAt: safeNow + deltaMs,
      lastReviewedAt: safeNow,
      nextLabel: formatIntervalLabel(intervalDays, deltaMs),
    };
  }

  if (rating === 'good') {
    const repetitions = base.repetitions + 1;
    const easeFactor = Math.max(MIN_EASE_FACTOR, round2(base.easeFactor));
    const intervalDays = base.repetitions === 0
      ? 1
      : base.repetitions === 1
        ? 6
        : Math.max(1, Math.round(base.intervalDays * easeFactor));
    const deltaMs = intervalDays * DAY_MS;
    return {
      easeFactor,
      intervalDays,
      repetitions,
      lapses: base.lapses,
      dueAt: safeNow + deltaMs,
      lastReviewedAt: safeNow,
      nextLabel: formatIntervalLabel(intervalDays, deltaMs),
    };
  }

  // 'easy'
  const easeFactor = Math.max(MIN_EASE_FACTOR, round2(base.easeFactor + 0.15));
  const repetitions = base.repetitions + 1;
  const intervalDays = base.repetitions === 0
    ? 4
    : Math.max(base.intervalDays + 1, Math.round((base.intervalDays || 1) * easeFactor * 1.3));
  const deltaMs = intervalDays * DAY_MS;
  return {
    easeFactor,
    intervalDays,
    repetitions,
    lapses: base.lapses,
    dueAt: safeNow + deltaMs,
    lastReviewedAt: safeNow,
    nextLabel: formatIntervalLabel(intervalDays, deltaMs),
  };
}

export function previewRatingIntervals(
  state: Sm2State,
  now = Date.now(),
): Record<Sm2ReviewRating, string> {
  return {
    again: computeNextSm2Review(state, 'again', now).nextLabel,
    hard: computeNextSm2Review(state, 'hard', now).nextLabel,
    good: computeNextSm2Review(state, 'good', now).nextLabel,
    easy: computeNextSm2Review(state, 'easy', now).nextLabel,
  };
}

export function isNewFlashcard(card: Sm2State): boolean {
  return card.repetitions === 0 && card.lapses === 0 && card.lastReviewedAt == null;
}

export function isMasteredFlashcard(card: Sm2State): boolean {
  return card.intervalDays >= 21 && card.repetitions >= 3;
}

export function getDueFlashcards<T extends Sm2State & { createdAt?: number }>(
  cards: readonly T[],
  now = Date.now(),
): T[] {
  const safeNow = Number.isFinite(now) ? now : Date.now();
  return cards
    .filter((card) => card.dueAt <= safeNow)
    .slice()
    .sort((a, b) => {
      const aIsNew = a.repetitions === 0;
      const bIsNew = b.repetitions === 0;
      if (aIsNew !== bIsNew) return aIsNew ? 1 : -1;
      if (aIsNew && bIsNew) {
        return (a.createdAt ?? 0) - (b.createdAt ?? 0) || a.dueAt - b.dueAt;
      }
      return a.dueAt - b.dueAt || (a.createdAt ?? 0) - (b.createdAt ?? 0);
    });
}

export function computeDeckStats(
  cards: readonly Sm2State[],
  now = Date.now(),
): DeckStatsSummary {
  const safeNow = Number.isFinite(now) ? now : Date.now();
  let newCount = 0;
  let dueCount = 0;
  let learningCount = 0;
  let masteredCount = 0;
  let totalReps = 0;
  let totalLapses = 0;

  for (const card of cards) {
    const isNew = isNewFlashcard(card);
    const isMastered = isMasteredFlashcard(card);
    if (isNew) newCount += 1;
    else if (isMastered) masteredCount += 1;
    else learningCount += 1;

    if (card.dueAt <= safeNow) dueCount += 1;
    totalReps += Math.max(0, card.repetitions);
    totalLapses += Math.max(0, card.lapses);
  }

  const totalOutcomes = totalReps + totalLapses;
  const retentionPct = totalOutcomes === 0
    ? 0
    : Math.max(0, Math.min(100, Math.round((totalReps / totalOutcomes) * 100)));

  return {
    total: cards.length,
    newCount,
    dueCount,
    learningCount,
    masteredCount,
    retentionPct,
  };
}
