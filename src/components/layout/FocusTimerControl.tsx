import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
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

export function FocusTimerControl() {
  const [prefs, setPrefs] = useState<FocusTimerPreferences>(() => loadFocusTimerPreferences());
  const [timerState, setTimerState] = useState<FocusTimerState>(() =>
    createInitialTimerState(loadFocusTimerPreferences(), loadFocusTimerSessions()),
  );
  const [isOpen, setIsOpen] = useState(false);
  const [autoSubject, setAutoSubject] = useState<FocusSubjectOption>(() => resolveAutoNotebookSubject());
  const [manualSubject, setManualSubject] = useState<FocusSubjectOption | null>(null);
  const [goalSubjects, setGoalSubjects] = useState<FocusSubjectOption[]>([]);
  const [workspaceNotebooks, setWorkspaceNotebooks] = useState<FocusSubjectOption[]>([]);
  const anchorRef = useRef<HTMLButtonElement>(null);

  const activeSubject = manualSubject ?? autoSubject;
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const activeSubjectRef = useRef(activeSubject);
  activeSubjectRef.current = activeSubject;
  const sessionStartedAtRef = useRef<number | null>(null);

  const persistSessionIfEligible = useCallback(
    (state: FocusTimerState, completedNaturally: boolean) => {
      const elapsedSec = computeElapsedSessionSeconds(state, completedNaturally);
      if (!completedNaturally && elapsedSec < MIN_LOGGABLE_SESSION_SECONDS) {
        return;
      }
      if (elapsedSec < 1) return;
      const endedAt = Date.now();
      const startedAt = sessionStartedAtRef.current ?? Math.max(0, endedAt - elapsedSec * 1000);
      const subject = activeSubjectRef.current;
      void recordSession({
        phase: state.phase,
        startedAt,
        endedAt,
        durationSec: elapsedSec,
        subjectName: subject.subjectName,
        notebookId: subject.notebookId,
      }).catch(() => {});
    },
    [],
  );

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

  // Bridge: "Start Focus" from Daily Subject Goals, Study To-Dos, or Reminders
  useEffect(() => {
    return subscribeStartFocusRequests((req) => {
      unlockFocusTimerAudio();
      setTimerState((prev) => {
        if (prev.status !== 'idle') {
          persistSessionIfEligible(prev, false);
        }
        const totalSeconds = req.durationMinutes
          ? Math.max(1, Math.round(req.durationMinutes)) * 60
          : resolvePhaseDurationSeconds(prefsRef.current, 'focus');
        sessionStartedAtRef.current = Date.now();
        return {
          ...prev,
          phase: 'focus',
          status: 'running',
          remainingSeconds: totalSeconds,
          totalSeconds,
        };
      });
      const nextSubject: FocusSubjectOption = {
        subjectName: req.subjectName.trim() || DEFAULT_STUDY_SUBJECT,
        notebookId: req.notebookId,
      };
      activeSubjectRef.current = nextSubject;
      setManualSubject(nextSubject);
    });
  }, [persistSessionIfEligible]);

  // Isolated 1-second tick interval
  useEffect(() => {
    if (timerState.status !== 'running') return;
    if (sessionStartedAtRef.current === null) {
      sessionStartedAtRef.current = Date.now();
    }
    const id = window.setInterval(() => {
      setTimerState((prev) => {
        const currentPrefs = prefsRef.current;
        const { nextState, phaseCompleted } = tickFocusTimer(prev, currentPrefs);
        if (phaseCompleted) {
          persistSessionIfEligible(prev, true);
          sessionStartedAtRef.current = Date.now();
          if (phaseCompleted === 'focus') {
            saveFocusTimerSessions(nextState.completedSessions);
          }
          if (currentPrefs.soundEnabled) {
            playFocusTimerChime(phaseCompleted, currentPrefs.soundId);
          }
        }
        return nextState;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [timerState.status, persistSessionIfEligible]);

  const handleClose = useCallback(() => setIsOpen(false), []);

  const handleSelectPreset = useCallback((presetId: FocusTimerPresetId) => {
    setPrefs((prev) => {
      const next: FocusTimerPreferences = { ...prev, presetId };
      saveFocusTimerPreferences(next);
      setTimerState((cur) => {
        if (cur.status !== 'idle') persistSessionIfEligible(cur, false);
        sessionStartedAtRef.current = null;
        return createInitialTimerState(next, cur.completedSessions, cur.phase);
      });
      return next;
    });
  }, [persistSessionIfEligible]);

  const handleUpdateCustomMinutes = useCallback((focusMinutes: number, breakMinutes: number) => {
    setPrefs((prev) => {
      const next: FocusTimerPreferences = {
        ...prev,
        presetId: 'custom',
        customFocusMinutes: clampCustomFocusMinutes(focusMinutes),
        customBreakMinutes: clampCustomBreakMinutes(breakMinutes),
      };
      saveFocusTimerPreferences(next);
      setTimerState((cur) => {
        if (cur.status !== 'idle') return cur;
        const totalSeconds = resolvePhaseDurationSeconds(next, cur.phase);
        return { ...cur, remainingSeconds: totalSeconds, totalSeconds };
      });
      return next;
    });
  }, []);

  const handleSelectPhase = useCallback((phase: FocusTimerPhase) => {
    setTimerState((prev) => {
      if (prev.phase === phase) return prev;
      if (prev.status !== 'idle') persistSessionIfEligible(prev, false);
      const totalSeconds = resolvePhaseDurationSeconds(prefsRef.current, phase);
      const nextStatus = prev.status === 'running' ? 'running' : 'idle';
      sessionStartedAtRef.current = nextStatus === 'running' ? Date.now() : null;
      return {
        ...prev,
        phase,
        status: nextStatus,
        remainingSeconds: totalSeconds,
        totalSeconds,
      };
    });
  }, [persistSessionIfEligible]);

  const handleToggleStartPause = useCallback(() => {
    setTimerState((prev) => {
      if (prev.status === 'running') return { ...prev, status: 'paused' };
      unlockFocusTimerAudio();
      if (prev.status === 'idle' || sessionStartedAtRef.current === null) {
        sessionStartedAtRef.current = Date.now();
      }
      return { ...prev, status: 'running' };
    });
  }, []);

  const handleReset = useCallback(() => {
    setTimerState((prev) => {
      if (prev.status !== 'idle') persistSessionIfEligible(prev, false);
      sessionStartedAtRef.current = null;
      return createInitialTimerState(prefsRef.current, prev.completedSessions, prev.phase);
    });
  }, [persistSessionIfEligible]);

  const handleSkipPhase = useCallback(() => {
    setTimerState((prev) => {
      if (prev.status !== 'idle') persistSessionIfEligible(prev, false);
      const nextPhase: FocusTimerPhase = prev.phase === 'focus' ? 'break' : 'focus';
      const totalSeconds = resolvePhaseDurationSeconds(prefsRef.current, nextPhase);
      const nextStatus = prev.status === 'running' ? 'running' : 'idle';
      sessionStartedAtRef.current = nextStatus === 'running' ? Date.now() : null;
      return {
        ...prev,
        phase: nextPhase,
        status: nextStatus,
        remainingSeconds: totalSeconds,
        totalSeconds,
      };
    });
  }, [persistSessionIfEligible]);

  const handleToggleSound = useCallback(() => {
    unlockFocusTimerAudio();
    setPrefs((prev) => {
      const next: FocusTimerPreferences = { ...prev, soundEnabled: !prev.soundEnabled };
      saveFocusTimerPreferences(next);
      return next;
    });
  }, []);

  const handleSelectSound = useCallback((soundId: FocusTimerSoundId) => {
    unlockFocusTimerAudio();
    setPrefs((prev) => {
      const next: FocusTimerPreferences = { ...prev, soundId };
      saveFocusTimerPreferences(next);
      return next;
    });
  }, []);

  const handlePreviewSound = useCallback(
    (soundIdOverride?: FocusTimerSoundId) => {
      unlockFocusTimerAudio();
      const targetSound = soundIdOverride ?? prefsRef.current.soundId;
      playFocusTimerChime(timerState.phase, targetSound);
    },
    [timerState.phase],
  );

  const handleSelectSubject = useCallback((opt: FocusSubjectOption) => {
    activeSubjectRef.current = opt;
    setManualSubject(opt);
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
          <span className={`font-sans text-[11px] font-semibold ${isFocus ? 'text-panvas-accent-blue' : 'text-panvas-accent-emerald'}`}>
            {phaseLabel}
          </span>
          <span aria-hidden="true" className="text-panvas-text-tertiary">·</span>
          <span className="font-mono">{clockLabel}</span>
        </button>
      )}

      {isOpen && (
        <Suspense fallback={null}>
          <FocusTimerPopover
            isOpen={isOpen}
            onClose={handleClose}
            anchorRef={anchorRef}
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
