import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Timer } from 'lucide-react';
import {
  clampCustomBreakMinutes,
  clampCustomFocusMinutes,
  computeElapsedSessionSeconds,
  createInitialTimerState,
  DEFAULT_STUDY_SUBJECT,
  formatTimerClock,
  loadFocusTimerPreferences,
  loadFocusTimerSessions,
  MIN_LOGGABLE_SESSION_SECONDS,
  playFocusTimerChime,
  resolvePhaseDurationSeconds,
  saveFocusTimerPreferences,
  saveFocusTimerSessions,
  subscribeStartFocusRequests,
  tickFocusTimer,
  unlockFocusTimerAudio,
  type FocusTimerPhase,
  type FocusTimerPreferences,
  type FocusTimerPresetId,
  type FocusTimerSoundId,
  type FocusTimerState,
} from '@/lib/focusTimer';
import {
  listSubjectGoals,
  recordSession,
  subscribeStudyStats,
} from '@/services/studyStatsService';
import { useWorkspaceStore } from '@/stores/workspaceStore';

const FocusTimerPopover = React.lazy(() => import('./FocusTimerPopover'));

export interface FocusSubjectOption {
  subjectName: string;
  notebookId?: string;
}

export interface FocusTimerControlProps {
  popoverPlacement?: 'bottom-start' | 'bottom-end';
}

function resolveAutoNotebookSubject(): FocusSubjectOption {
  try {
    const state = useWorkspaceStore.getState();
    if (!state) return { subjectName: DEFAULT_STUDY_SUBJECT };
    const activePage = state.activePageId
      ? state.notebookPages.find((p) => p.id === state.activePageId && !p.deletedAt)
      : undefined;
    const notebookId = activePage?.notebookId ?? state.activeNotebookId ?? null;
    if (notebookId) {
      const notebook = state.notebooks.find((n) => n.id === notebookId && !n.deletedAt);
      if (notebook?.name?.trim()) {
        return { subjectName: notebook.name.trim(), notebookId: notebook.id };
      }
    }
  } catch {
    // Fallback cleanly in SSR/unit tests
  }
  return { subjectName: DEFAULT_STUDY_SUBJECT };
}

// ============================================================================
// Single shared module-scoped Focus Timer store so TopBar (hidden in fullscreen)
// and the Fullscreen Focus Timer pill always share ONE live countdown, ONE
// 1-second interval, and ONE completion chime — while keeping 1s ticks 100%
// isolated from AppShell / NotebookRenderer / PdfWorkspace.
// ============================================================================

interface SharedFocusTimerSnapshot {
  prefs: FocusTimerPreferences;
  timerState: FocusTimerState;
  manualSubject: FocusSubjectOption | null;
}

let sharedSnapshot: SharedFocusTimerSnapshot | null = null;
let sharedSessionStartedAt: number | null = null;
let sharedIntervalId: number | null = null;
let sharedStartFocusUnsub: (() => void) | null = null;
const sharedListeners = new Set<() => void>();

function ensureSharedSnapshot(): SharedFocusTimerSnapshot {
  if (!sharedSnapshot) {
    const prefs = loadFocusTimerPreferences();
    sharedSnapshot = {
      prefs,
      timerState: createInitialTimerState(prefs, loadFocusTimerSessions()),
      manualSubject: null,
    };
  }
  return sharedSnapshot;
}

function emitSharedSnapshot(next: SharedFocusTimerSnapshot): void {
  sharedSnapshot = next;
  syncSharedInterval();
  for (const listener of sharedListeners) listener();
}

function persistSharedSessionIfEligible(state: FocusTimerState, completedNaturally: boolean): void {
  const elapsedSec = computeElapsedSessionSeconds(state, completedNaturally);
  if (!completedNaturally && elapsedSec < MIN_LOGGABLE_SESSION_SECONDS) return;
  if (elapsedSec < 1) return;
  const endedAt = Date.now();
  const startedAt = sharedSessionStartedAt ?? Math.max(0, endedAt - elapsedSec * 1000);
  const subject = ensureSharedSnapshot().manualSubject ?? resolveAutoNotebookSubject();
  void recordSession({
    phase: state.phase,
    startedAt,
    endedAt,
    durationSec: elapsedSec,
    subjectName: subject.subjectName,
    notebookId: subject.notebookId,
  }).catch(() => {});
}

function syncSharedInterval(): void {
  if (typeof window === 'undefined') return;
  const snap = ensureSharedSnapshot();
  const shouldRun = snap.timerState.status === 'running' && sharedListeners.size > 0;
  if (shouldRun && sharedIntervalId === null) {
    if (sharedSessionStartedAt === null) sharedSessionStartedAt = Date.now();
    sharedIntervalId = window.setInterval(() => {
      const current = ensureSharedSnapshot();
      if (current.timerState.status !== 'running') {
        syncSharedInterval();
        return;
      }
      const { nextState, phaseCompleted } = tickFocusTimer(current.timerState, current.prefs);
      if (phaseCompleted) {
        persistSharedSessionIfEligible(current.timerState, true);
        sharedSessionStartedAt = Date.now();
        if (phaseCompleted === 'focus') {
          saveFocusTimerSessions(nextState.completedSessions);
        }
        if (current.prefs.soundEnabled) {
          playFocusTimerChime(phaseCompleted, current.prefs.soundId);
        }
      }
      emitSharedSnapshot({ ...current, timerState: nextState });
    }, 1000);
  } else if (!shouldRun && sharedIntervalId !== null) {
    window.clearInterval(sharedIntervalId);
    sharedIntervalId = null;
  }
}

function ensureStartFocusBridge(): void {
  if (sharedStartFocusUnsub || typeof window === 'undefined') return;
  sharedStartFocusUnsub = subscribeStartFocusRequests((req) => {
    unlockFocusTimerAudio();
    const current = ensureSharedSnapshot();
    if (current.timerState.status !== 'idle') {
      persistSharedSessionIfEligible(current.timerState, false);
    }
    const totalSeconds = req.durationMinutes
      ? Math.max(1, Math.round(req.durationMinutes)) * 60
      : resolvePhaseDurationSeconds(current.prefs, 'focus');
    sharedSessionStartedAt = Date.now();
    const nextSubject: FocusSubjectOption = {
      subjectName: req.subjectName.trim() || DEFAULT_STUDY_SUBJECT,
      notebookId: req.notebookId,
    };
    emitSharedSnapshot({
      ...current,
      manualSubject: nextSubject,
      timerState: {
        ...current.timerState,
        phase: 'focus',
        status: 'running',
        remainingSeconds: totalSeconds,
        totalSeconds,
      },
    });
  });
}

function subscribeSharedFocusTimer(listener: () => void): () => void {
  ensureStartFocusBridge();
  sharedListeners.add(listener);
  syncSharedInterval();
  return () => {
    sharedListeners.delete(listener);
    if (sharedListeners.size === 0) {
      if (sharedIntervalId !== null && typeof window !== 'undefined') {
        window.clearInterval(sharedIntervalId);
        sharedIntervalId = null;
      }
      if (sharedStartFocusUnsub) {
        sharedStartFocusUnsub();
        sharedStartFocusUnsub = null;
      }
    }
  };
}

function getSharedFocusTimerSnapshot(): SharedFocusTimerSnapshot {
  return ensureSharedSnapshot();
}

export function FocusTimerControl({ popoverPlacement = 'bottom-end' }: FocusTimerControlProps = {}) {
  const { prefs, timerState, manualSubject } = useSyncExternalStore(
    subscribeSharedFocusTimer,
    getSharedFocusTimerSnapshot,
    getSharedFocusTimerSnapshot,
  );
  const [isOpen, setIsOpen] = useState(false);
  const [autoSubject, setAutoSubject] = useState<FocusSubjectOption>(() => resolveAutoNotebookSubject());
  const [goalSubjects, setGoalSubjects] = useState<FocusSubjectOption[]>([]);
  const [workspaceNotebooks, setWorkspaceNotebooks] = useState<FocusSubjectOption[]>([]);
  const anchorRef = useRef<HTMLButtonElement>(null);

  const activeSubject = manualSubject ?? autoSubject;

  // Narrow workspace subscription: track active notebook title without re-rendering siblings
  useEffect(() => {
    const syncWorkspaceSubjects = () => {
      const nextAuto = resolveAutoNotebookSubject();
      setAutoSubject((prev) =>
        prev.subjectName === nextAuto.subjectName && prev.notebookId === nextAuto.notebookId
          ? prev
          : nextAuto,
      );
      try {
        const ws = useWorkspaceStore.getState();
        const activeWsId = ws.activeWorkspaceId;
        const nbList = ws.notebooks
          .filter((n) => !n.deletedAt && (!activeWsId || n.workspaceId === activeWsId))
          .map((n) => ({ subjectName: n.name.trim(), notebookId: n.id }))
          .filter((n) => n.subjectName.length > 0);
        setWorkspaceNotebooks(nbList);
      } catch {
        // Ignore in isolated test contexts
      }
    };

    syncWorkspaceSubjects();
    let unsubscribe: (() => void) | undefined;
    try {
      unsubscribe = useWorkspaceStore.subscribe((state, prev) => {
        if (
          state.activePageId !== prev.activePageId
          || state.activeNotebookId !== prev.activeNotebookId
          || state.activeWorkspaceId !== prev.activeWorkspaceId
          || state.notebooks !== prev.notebooks
        ) {
          syncWorkspaceSubjects();
        }
      });
    } catch {
      // Ignore in mocked store contexts
    }
    return () => unsubscribe?.();
  }, []);

  // Load saved goal subjects when popover opens or study stats change
  useEffect(() => {
    if (!isOpen) return;
    let active = true;
    const refreshGoals = () => {
      void listSubjectGoals()
        .then((goals) => {
          if (!active) return;
          setGoalSubjects(
            goals.map((g) => ({ subjectName: g.subjectName, notebookId: g.notebookId })),
          );
        })
        .catch(() => {});
    };
    refreshGoals();
    const unsub = subscribeStudyStats(refreshGoals);
    return () => {
      active = false;
      unsub();
    };
  }, [isOpen]);

  const subjectOptions = useMemo<FocusSubjectOption[]>(() => {
    const seen = new Set<string>();
    const list: FocusSubjectOption[] = [];
    const pushUnique = (opt: FocusSubjectOption) => {
      const clean = opt.subjectName.trim();
      if (!clean) return;
      const key = clean.toLocaleLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      list.push({ subjectName: clean, notebookId: opt.notebookId });
    };
    if (manualSubject) pushUnique(manualSubject);
    if (autoSubject.subjectName !== DEFAULT_STUDY_SUBJECT) pushUnique(autoSubject);
    for (const nb of workspaceNotebooks) pushUnique(nb);
    for (const goal of goalSubjects) pushUnique(goal);
    pushUnique({ subjectName: DEFAULT_STUDY_SUBJECT });
    return list;
  }, [manualSubject, autoSubject, workspaceNotebooks, goalSubjects]);

  const handleClose = useCallback(() => setIsOpen(false), []);

  const handleSelectPreset = useCallback((presetId: FocusTimerPresetId) => {
    const cur = ensureSharedSnapshot();
    const nextPrefs: FocusTimerPreferences = { ...cur.prefs, presetId };
    saveFocusTimerPreferences(nextPrefs);
    if (cur.timerState.status !== 'idle') persistSharedSessionIfEligible(cur.timerState, false);
    sharedSessionStartedAt = null;
    emitSharedSnapshot({
      ...cur,
      prefs: nextPrefs,
      timerState: createInitialTimerState(nextPrefs, cur.timerState.completedSessions, cur.timerState.phase),
    });
  }, []);

  const handleUpdateCustomMinutes = useCallback((focusMinutes: number, breakMinutes: number) => {
    const cur = ensureSharedSnapshot();
    const nextPrefs: FocusTimerPreferences = {
      ...cur.prefs,
      presetId: 'custom',
      customFocusMinutes: clampCustomFocusMinutes(focusMinutes),
      customBreakMinutes: clampCustomBreakMinutes(breakMinutes),
    };
    saveFocusTimerPreferences(nextPrefs);
    const nextTimerState = cur.timerState.status !== 'idle'
      ? cur.timerState
      : (() => {
        const totalSeconds = resolvePhaseDurationSeconds(nextPrefs, cur.timerState.phase);
        return { ...cur.timerState, remainingSeconds: totalSeconds, totalSeconds };
      })();
    emitSharedSnapshot({ ...cur, prefs: nextPrefs, timerState: nextTimerState });
  }, []);

  const handleSelectPhase = useCallback((phase: FocusTimerPhase) => {
    const cur = ensureSharedSnapshot();
    if (cur.timerState.phase === phase) return;
    if (cur.timerState.status !== 'idle') persistSharedSessionIfEligible(cur.timerState, false);
    const totalSeconds = resolvePhaseDurationSeconds(cur.prefs, phase);
    const nextStatus = cur.timerState.status === 'running' ? 'running' : 'idle';
    sharedSessionStartedAt = nextStatus === 'running' ? Date.now() : null;
    emitSharedSnapshot({
      ...cur,
      timerState: {
        ...cur.timerState,
        phase,
        status: nextStatus,
        remainingSeconds: totalSeconds,
        totalSeconds,
      },
    });
  }, []);

  const handleToggleStartPause = useCallback(() => {
    const cur = ensureSharedSnapshot();
    if (cur.timerState.status === 'running') {
      emitSharedSnapshot({ ...cur, timerState: { ...cur.timerState, status: 'paused' } });
      return;
    }
    unlockFocusTimerAudio();
    if (cur.timerState.status === 'idle' || sharedSessionStartedAt === null) {
      sharedSessionStartedAt = Date.now();
    }
    emitSharedSnapshot({ ...cur, timerState: { ...cur.timerState, status: 'running' } });
  }, []);

  const handleReset = useCallback(() => {
    const cur = ensureSharedSnapshot();
    if (cur.timerState.status !== 'idle') persistSharedSessionIfEligible(cur.timerState, false);
    sharedSessionStartedAt = null;
    emitSharedSnapshot({
      ...cur,
      timerState: createInitialTimerState(cur.prefs, cur.timerState.completedSessions, cur.timerState.phase),
    });
  }, []);

  const handleSkipPhase = useCallback(() => {
    const cur = ensureSharedSnapshot();
    if (cur.timerState.status !== 'idle') persistSharedSessionIfEligible(cur.timerState, false);
    const nextPhase: FocusTimerPhase = cur.timerState.phase === 'focus' ? 'break' : 'focus';
    const totalSeconds = resolvePhaseDurationSeconds(cur.prefs, nextPhase);
    const nextStatus = cur.timerState.status === 'running' ? 'running' : 'idle';
    sharedSessionStartedAt = nextStatus === 'running' ? Date.now() : null;
    emitSharedSnapshot({
      ...cur,
      timerState: {
        ...cur.timerState,
        phase: nextPhase,
        status: nextStatus,
        remainingSeconds: totalSeconds,
        totalSeconds,
      },
    });
  }, []);

  const handleToggleSound = useCallback(() => {
    unlockFocusTimerAudio();
    const cur = ensureSharedSnapshot();
    const nextPrefs: FocusTimerPreferences = { ...cur.prefs, soundEnabled: !cur.prefs.soundEnabled };
    saveFocusTimerPreferences(nextPrefs);
    emitSharedSnapshot({ ...cur, prefs: nextPrefs });
  }, []);

  const handleSelectSound = useCallback((soundId: FocusTimerSoundId) => {
    unlockFocusTimerAudio();
    const cur = ensureSharedSnapshot();
    const nextPrefs: FocusTimerPreferences = { ...cur.prefs, soundId };
    saveFocusTimerPreferences(nextPrefs);
    emitSharedSnapshot({ ...cur, prefs: nextPrefs });
  }, []);

  const handlePreviewSound = useCallback((soundIdOverride?: FocusTimerSoundId) => {
    unlockFocusTimerAudio();
    const cur = ensureSharedSnapshot();
    playFocusTimerChime(cur.timerState.phase, soundIdOverride ?? cur.prefs.soundId);
  }, []);

  const handleSelectSubject = useCallback((opt: FocusSubjectOption) => {
    const cur = ensureSharedSnapshot();
    emitSharedSnapshot({ ...cur, manualSubject: opt });
  }, []);

  const isIdle = timerState.status === 'idle';
  const isRunning = timerState.status === 'running';
  const isFocus = timerState.phase === 'focus';
  const clockLabel = formatTimerClock(timerState.remainingSeconds);
  const phaseLabel = isFocus ? 'Focus' : 'Break';
  const ariaLabel = isIdle
    ? 'Focus timer'
    : `Focus timer: ${phaseLabel} ${clockLabel} (${timerState.status})`;

  const activePillTone = isFocus
    ? isRunning
      ? 'border-panvas-accent-blue/40 bg-panvas-accent-blue/10 text-panvas-text-primary hover:bg-panvas-accent-blue/15'
      : 'border-panvas-accent-blue/25 bg-panvas-accent-blue/5 text-panvas-text-secondary hover:bg-panvas-accent-blue/10 hover:text-panvas-text-primary'
    : isRunning
      ? 'border-panvas-accent-emerald/40 bg-panvas-accent-emerald/10 text-panvas-text-primary hover:bg-panvas-accent-emerald/15'
      : 'border-panvas-accent-emerald/25 bg-panvas-accent-emerald/5 text-panvas-text-secondary hover:bg-panvas-accent-emerald/10 hover:text-panvas-text-primary';

  return (
    <>
      {isIdle ? (
        <button
          ref={anchorRef}
          type="button"
          onClick={() => setIsOpen((v) => !v)}
          aria-label={ariaLabel}
          aria-expanded={isOpen}
          title={`Focus timer · ${activeSubject.subjectName}`}
          className={`flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-md text-panvas-text-secondary transition-colors hover:bg-panvas-bg-hover hover:text-panvas-text-primary active:bg-panvas-bg-active focus-ring ${isOpen ? 'bg-panvas-bg-active text-panvas-text-primary' : ''}`}
        >
          <Timer size={16} strokeWidth={1.75} aria-hidden="true" />
        </button>
      ) : (
        <button
          ref={anchorRef}
          type="button"
          onClick={() => setIsOpen((v) => !v)}
          aria-label={ariaLabel}
          aria-expanded={isOpen}
          title={`${phaseLabel} · ${activeSubject.subjectName} · ${clockLabel}${isRunning ? '' : ' (Paused)'}`}
          className={`flex h-8 flex-shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border px-2 text-[11px] font-medium tabular-nums transition-colors focus-ring ${activePillTone}`}
        >
          <span
            className={`h-1.5 w-1.5 shrink-0 rounded-full ${
              isFocus ? 'bg-panvas-accent-blue' : 'bg-panvas-accent-emerald'
            } ${isRunning ? 'animate-pulse-subtle motion-reduce:animate-none' : 'opacity-65'}`}
            aria-hidden="true"
          />
          <span className={`max-[899px]:hidden font-sans text-[11px] font-semibold ${isFocus ? 'text-panvas-accent-blue' : 'text-panvas-accent-emerald'}`}>
            {phaseLabel}
          </span>
          <span aria-hidden="true" className="max-[899px]:hidden text-panvas-text-tertiary">·</span>
          <span className="font-mono">{clockLabel}</span>
        </button>
      )}

      {isOpen && (
        <Suspense fallback={null}>
          <FocusTimerPopover
            isOpen={isOpen}
            onClose={handleClose}
            anchorRef={anchorRef}
            placement={popoverPlacement}
            prefs={prefs}
            timerState={timerState}
            activeSubject={activeSubject}
            subjectOptions={subjectOptions}
            onSelectSubject={handleSelectSubject}
            onSelectPreset={handleSelectPreset}
            onSelectPhase={handleSelectPhase}
            onUpdateCustomMinutes={handleUpdateCustomMinutes}
            onToggleStartPause={handleToggleStartPause}
            onReset={handleReset}
            onSkipPhase={handleSkipPhase}
            onToggleSound={handleToggleSound}
            onSelectSound={handleSelectSound}
            onPreviewSound={handlePreviewSound}
          />
        </Suspense>
      )}
    </>
  );
}
