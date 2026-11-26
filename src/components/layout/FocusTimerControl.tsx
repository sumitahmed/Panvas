import React, { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { Timer } from 'lucide-react';
import {
  clampCustomBreakMinutes,
  clampCustomFocusMinutes,
  createInitialTimerState,
  formatTimerClock,
  loadFocusTimerPreferences,
  loadFocusTimerSessions,
  playFocusTimerChime,
  resolvePhaseDurationSeconds,
  saveFocusTimerPreferences,
  saveFocusTimerSessions,
  tickFocusTimer,
  unlockFocusTimerAudio,
  type FocusTimerPhase,
  type FocusTimerPreferences,
  type FocusTimerPresetId,
  type FocusTimerSoundId,
  type FocusTimerState,
} from '@/lib/focusTimer';

const FocusTimerPopover = React.lazy(() => import('./FocusTimerPopover'));

export function FocusTimerControl() {
  const [prefs, setPrefs] = useState<FocusTimerPreferences>(() => loadFocusTimerPreferences());
  const [timerState, setTimerState] = useState<FocusTimerState>(() =>
    createInitialTimerState(loadFocusTimerPreferences(), loadFocusTimerSessions()),
  );
  const [isOpen, setIsOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement>(null);

  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;

  useEffect(() => {
    if (timerState.status !== 'running') return;
    const id = window.setInterval(() => {
      setTimerState((prev) => {
        const currentPrefs = prefsRef.current;
        const { nextState, phaseCompleted } = tickFocusTimer(prev, currentPrefs);
        if (phaseCompleted) {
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
  }, [timerState.status]);

  const handleClose = useCallback(() => setIsOpen(false), []);

  const handleSelectPreset = useCallback((presetId: FocusTimerPresetId) => {
    setPrefs((prev) => {
      const next: FocusTimerPreferences = { ...prev, presetId };
      saveFocusTimerPreferences(next);
      setTimerState((cur) => createInitialTimerState(next, cur.completedSessions, cur.phase));
      return next;
    });
  }, []);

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
      const totalSeconds = resolvePhaseDurationSeconds(prefsRef.current, phase);
      return {
        ...prev,
        phase,
        status: prev.status === 'running' ? 'running' : 'idle',
        remainingSeconds: totalSeconds,
        totalSeconds,
      };
    });
  }, []);

  const handleToggleStartPause = useCallback(() => {
    setTimerState((prev) => {
      if (prev.status === 'running') return { ...prev, status: 'paused' };
      unlockFocusTimerAudio();
      return { ...prev, status: 'running' };
    });
  }, []);

  const handleReset = useCallback(() => {
    setTimerState((prev) => createInitialTimerState(prefsRef.current, prev.completedSessions, prev.phase));
  }, []);

  const handleSkipPhase = useCallback(() => {
    setTimerState((prev) => {
      const nextPhase: FocusTimerPhase = prev.phase === 'focus' ? 'break' : 'focus';
      const totalSeconds = resolvePhaseDurationSeconds(prefsRef.current, nextPhase);
      return {
        ...prev,
        phase: nextPhase,
        status: prev.status === 'running' ? 'running' : 'idle',
        remainingSeconds: totalSeconds,
        totalSeconds,
      };
    });
  }, []);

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
          title="Focus timer"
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
          title={`${phaseLabel} · ${clockLabel}${isRunning ? '' : ' (Paused)'}`}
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
