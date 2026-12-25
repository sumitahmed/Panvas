import React, { useEffect, useState } from 'react';
import { BookOpen, Pause, Play, RotateCcw, SkipForward, Volume2, VolumeX } from 'lucide-react';
import { OverlayManager } from '@/components/ui/OverlayManager';
import {
  DEFAULT_STUDY_SUBJECT,
  FOCUS_TIMER_PRESETS,
  FOCUS_TIMER_SOUNDS,
  formatTimerClock,
  resolvePhaseDurationMinutes,
  type FocusTimerPhase,
  type FocusTimerPreferences,
  type FocusTimerPresetId,
  type FocusTimerSoundId,
  type FocusTimerState,
} from '@/lib/focusTimer';
import type { FocusSubjectOption } from './FocusTimerControl';

export interface FocusTimerPopoverProps {
  isOpen: boolean;
  onClose: () => void;
  anchorRef: React.RefObject<HTMLElement | null>;
  placement?: 'bottom-start' | 'bottom-end';
  prefs: FocusTimerPreferences;
  timerState: FocusTimerState;
  activeSubject?: FocusSubjectOption;
  subjectOptions?: ReadonlyArray<FocusSubjectOption>;
  onSelectSubject?: (option: FocusSubjectOption) => void;
  onSelectPreset: (presetId: FocusTimerPresetId) => void;
  onSelectPhase: (phase: FocusTimerPhase) => void;
  onUpdateCustomMinutes: (focusMinutes: number, breakMinutes: number) => void;
  onToggleStartPause: () => void;
  onReset: () => void;
  onSkipPhase: () => void;
  onToggleSound: () => void;
  onSelectSound: (soundId: FocusTimerSoundId) => void;
  onPreviewSound: (soundId?: FocusTimerSoundId) => void;
}

export function FocusTimerPopover({
  isOpen,
  onClose,
  anchorRef,
  placement = 'bottom-end',
  prefs,
  timerState,
  activeSubject,
  subjectOptions,
  onSelectSubject,
  onSelectPreset,
  onSelectPhase,
  onUpdateCustomMinutes,
  onToggleStartPause,
  onReset,
  onSkipPhase,
  onToggleSound,
  onSelectSound,
  onPreviewSound,
}: FocusTimerPopoverProps) {
  const isRunning = timerState.status === 'running';
  const isFocus = timerState.phase === 'focus';
  const total = Math.max(1, timerState.totalSeconds);
  const progressPct = Math.max(0, Math.min(100, Math.round(((total - timerState.remainingSeconds) / total) * 100)));

  const [focusDraft, setFocusDraft] = useState(() => String(prefs.customFocusMinutes));
  const [breakDraft, setBreakDraft] = useState(() => String(prefs.customBreakMinutes));

  useEffect(() => {
    setFocusDraft(String(prefs.customFocusMinutes));
  }, [prefs.customFocusMinutes]);

  useEffect(() => {
    setBreakDraft(String(prefs.customBreakMinutes));
  }, [prefs.customBreakMinutes]);

  const activeFocusMinutes = resolvePhaseDurationMinutes(prefs, 'focus');
  const activeBreakMinutes = resolvePhaseDurationMinutes(prefs, 'break');
  const statusLabel = isRunning ? 'Running' : timerState.status === 'paused' ? 'Paused' : 'Ready';

  return (
    <OverlayManager
      isOpen={isOpen}
      onClose={onClose}
      anchorRef={anchorRef}
      placement={placement}
      offset={{ x: 0, y: 6 }}
    >
      <div
        role="dialog"
        aria-label="Focus timer controls"
        className="w-[300px] max-w-full rounded-xl border border-panvas-border-default bg-panvas-bg-elevated p-3.5 text-panvas-text-primary shadow-glass-sm"
      >
        {/* Header: Interactive Active Phase Switcher + Session counter */}
        <div className="flex items-center justify-between gap-2">
          <div
            role="group"
            aria-label="Active timer phase"
            className="inline-flex items-center gap-1 rounded-lg border border-panvas-border-subtle bg-panvas-bg-secondary p-0.5"
          >
            <button
              type="button"
              aria-pressed={isFocus}
              onClick={() => onSelectPhase('focus')}
              className={`inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-[11px] transition-colors focus-ring ${
                isFocus
                  ? 'border border-panvas-accent-blue/40 bg-panvas-accent-blue/15 font-semibold text-panvas-accent-blue shadow-xs'
                  : 'border border-transparent font-medium text-panvas-text-secondary hover:text-panvas-text-primary'
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  isFocus ? 'bg-panvas-accent-blue' : 'bg-panvas-text-tertiary/50'
                }`}
                aria-hidden="true"
              />
              <span>Focus</span>
            </button>
            <button
              type="button"
              aria-pressed={!isFocus}
              onClick={() => onSelectPhase('break')}
              className={`inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-[11px] transition-colors focus-ring ${
                !isFocus
                  ? 'border border-panvas-accent-emerald/40 bg-panvas-accent-emerald/15 font-semibold text-panvas-accent-emerald shadow-xs'
                  : 'border border-transparent font-medium text-panvas-text-secondary hover:text-panvas-text-primary'
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  !isFocus ? 'bg-panvas-accent-emerald' : 'bg-panvas-text-tertiary/50'
                }`}
                aria-hidden="true"
              />
              <span>Break</span>
            </button>
          </div>
          <span className="text-[11px] font-medium tabular-nums text-panvas-text-tertiary">
            Sessions: {timerState.completedSessions}
          </span>
        </div>

        {/* Compact Subject Tag Selector */}
        {onSelectSubject && (
          <div className="mt-2.5 flex items-center gap-1.5 rounded-lg border border-panvas-border-subtle bg-panvas-bg-secondary/75 px-2 py-1">
            <BookOpen size={12} strokeWidth={1.75} className="shrink-0 text-panvas-text-tertiary" aria-hidden="true" />
            <label htmlFor="focus-timer-subject" className="sr-only">
              Study subject tag
            </label>
            <select
              id="focus-timer-subject"
              aria-label="Study subject tag"
              value={activeSubject?.subjectName ?? DEFAULT_STUDY_SUBJECT}
              onChange={(e) => {
                const chosen = (subjectOptions ?? []).find((opt) => opt.subjectName === e.target.value);
                onSelectSubject(chosen ?? { subjectName: e.target.value || DEFAULT_STUDY_SUBJECT });
              }}
              className="min-w-0 flex-1 truncate bg-transparent text-[11px] font-medium text-panvas-text-primary focus:outline-none"
            >
              {(subjectOptions && subjectOptions.length > 0
                ? subjectOptions
                : [{ subjectName: activeSubject?.subjectName ?? DEFAULT_STUDY_SUBJECT }]
              ).map((opt) => (
                <option
                  key={`${opt.notebookId ?? 'sub'}:${opt.subjectName}`}
                  value={opt.subjectName}
                  className="bg-panvas-bg-elevated text-panvas-text-primary"
                >
                  {opt.subjectName}
                </option>
              ))}
            </select>
          </div>
        )}

        {/* Segmented preset pills */}
        <div
          role="group"
          aria-label="Timer presets"
          className="mt-3 grid grid-cols-3 gap-1 rounded-lg border border-panvas-border-subtle bg-panvas-bg-secondary p-0.5"
        >
          {(['pomodoro', 'deep-study', 'custom'] as const).map((id) => {
            const active = prefs.presetId === id;
            const title = id === 'pomodoro'
              ? `${FOCUS_TIMER_PRESETS.pomodoro.focusMinutes}/${FOCUS_TIMER_PRESETS.pomodoro.breakMinutes}`
              : id === 'deep-study'
                ? `${FOCUS_TIMER_PRESETS['deep-study'].focusMinutes}/${FOCUS_TIMER_PRESETS['deep-study'].breakMinutes}`
                : 'Custom';
            const sub = id === 'pomodoro' ? 'Pomodoro' : id === 'deep-study' ? 'Deep Study' : 'Min';
            return (
              <button
                key={id}
                type="button"
                aria-pressed={active}
                onClick={() => onSelectPreset(id)}
                className={`flex flex-col items-center justify-center rounded-md px-1.5 py-1 text-center transition-colors active:scale-[0.97] motion-reduce:active:scale-100 focus-ring ${
                  active
                    ? 'bg-panvas-bg-elevated text-panvas-text-primary shadow-sm'
                    : 'text-panvas-text-secondary hover:text-panvas-text-primary'
                }`}
              >
                <span className="text-[11px] font-medium leading-tight">{id === 'custom' ? 'Custom' : sub}</span>
                <span className="text-[10px] tabular-nums text-panvas-text-tertiary leading-tight">
                  {id === 'custom' ? `${prefs.customFocusMinutes}/${prefs.customBreakMinutes}` : title}
                </span>
              </button>
            );
          })}
        </div>

        {/* Phase Duration Cards (highlighted for active Focus or Break phase) */}
        {prefs.presetId === 'custom' ? (
          <div className="mt-2.5 grid grid-cols-2 gap-2">
            <div
              className={`flex flex-col gap-1 rounded-lg border p-2 transition-colors ${
                isFocus
                  ? 'border-panvas-accent-blue/45 bg-panvas-accent-blue/10'
                  : 'border-panvas-border-subtle bg-panvas-bg-secondary/60'
              }`}
            >
              <div className="flex items-center justify-between gap-1">
                <label
                  htmlFor="focus-timer-custom-focus"
                  className={`text-[10px] font-semibold ${
                    isFocus ? 'text-panvas-accent-blue' : 'text-panvas-text-tertiary'
                  }`}
                >
                  Focus (min)
                </label>
                {isFocus && (
                  <span className="text-[9px] font-semibold uppercase tracking-wide text-panvas-accent-blue">
                    Active
                  </span>
                )}
              </div>
              <input
                id="focus-timer-custom-focus"
                type="number"
                inputMode="numeric"
                min={1}
                value={focusDraft}
                onChange={(e) => {
                  const raw = e.target.value;
                  setFocusDraft(raw);
                  const val = Number.parseInt(raw, 10);
                  if (Number.isFinite(val) && val >= 1) {
                    onUpdateCustomMinutes(val, prefs.customBreakMinutes);
                  }
                }}
                onBlur={() => {
                  const val = Number.parseInt(focusDraft, 10);
                  const normalized = Number.isFinite(val) && val >= 1 ? val : prefs.customFocusMinutes;
                  setFocusDraft(String(normalized));
                  if (normalized !== prefs.customFocusMinutes) {
                    onUpdateCustomMinutes(normalized, prefs.customBreakMinutes);
                  }
                }}
                className="h-7 w-full rounded-md border border-panvas-border-default bg-panvas-bg-elevated px-2 text-xs tabular-nums text-panvas-text-primary focus-ring"
              />
            </div>
            <div
              className={`flex flex-col gap-1 rounded-lg border p-2 transition-colors ${
                !isFocus
                  ? 'border-panvas-accent-emerald/45 bg-panvas-accent-emerald/10'
                  : 'border-panvas-border-subtle bg-panvas-bg-secondary/60'
              }`}
            >
              <div className="flex items-center justify-between gap-1">
                <label
                  htmlFor="focus-timer-custom-break"
                  className={`text-[10px] font-semibold ${
                    !isFocus ? 'text-panvas-accent-emerald' : 'text-panvas-text-tertiary'
                  }`}
                >
                  Break (min)
                </label>
                {!isFocus && (
                  <span className="text-[9px] font-semibold uppercase tracking-wide text-panvas-accent-emerald">
                    Active
                  </span>
                )}
              </div>
              <input
                id="focus-timer-custom-break"
                type="number"
                inputMode="numeric"
                min={1}
                value={breakDraft}
                onChange={(e) => {
                  const raw = e.target.value;
                  setBreakDraft(raw);
                  const val = Number.parseInt(raw, 10);
                  if (Number.isFinite(val) && val >= 1) {
                    onUpdateCustomMinutes(prefs.customFocusMinutes, val);
                  }
                }}
                onBlur={() => {
                  const val = Number.parseInt(breakDraft, 10);
                  const normalized = Number.isFinite(val) && val >= 1 ? val : prefs.customBreakMinutes;
                  setBreakDraft(String(normalized));
                  if (normalized !== prefs.customBreakMinutes) {
                    onUpdateCustomMinutes(prefs.customFocusMinutes, normalized);
                  }
                }}
                className="h-7 w-full rounded-md border border-panvas-border-default bg-panvas-bg-elevated px-2 text-xs tabular-nums text-panvas-text-primary focus-ring"
              />
            </div>
          </div>
        ) : (
          <div className="mt-2.5 grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => onSelectPhase('focus')}
              className={`flex items-center justify-between rounded-lg border px-2.5 py-1.5 text-left transition-colors focus-ring ${
                isFocus
                  ? 'border-panvas-accent-blue/45 bg-panvas-accent-blue/10 text-panvas-text-primary'
                  : 'border-panvas-border-subtle bg-panvas-bg-secondary/60 text-panvas-text-secondary hover:bg-panvas-bg-hover'
              }`}
            >
              <span className={`text-[11px] font-semibold ${isFocus ? 'text-panvas-accent-blue' : ''}`}>
                Focus
              </span>
              <span className="font-mono text-[11px] tabular-nums text-panvas-text-secondary">
                {activeFocusMinutes}m
              </span>
            </button>
            <button
              type="button"
              onClick={() => onSelectPhase('break')}
              className={`flex items-center justify-between rounded-lg border px-2.5 py-1.5 text-left transition-colors focus-ring ${
                !isFocus
                  ? 'border-panvas-accent-emerald/45 bg-panvas-accent-emerald/10 text-panvas-text-primary'
                  : 'border-panvas-border-subtle bg-panvas-bg-secondary/60 text-panvas-text-secondary hover:bg-panvas-bg-hover'
              }`}
            >
              <span className={`text-[11px] font-semibold ${!isFocus ? 'text-panvas-accent-emerald' : ''}`}>
                Break
              </span>
              <span className="font-mono text-[11px] tabular-nums text-panvas-text-secondary">
                {activeBreakMinutes}m
              </span>
            </button>
          </div>
        )}

        {/* Clock readout & progress bar */}
        <div
          className={`mt-3.5 flex flex-col items-center rounded-xl border px-3 py-3 transition-colors ${
            isFocus
              ? 'border-panvas-accent-blue/25 bg-panvas-accent-blue/5'
              : 'border-panvas-accent-emerald/25 bg-panvas-accent-emerald/5'
          }`}
        >
          <span
            className={`text-[10px] font-semibold uppercase tracking-[0.08em] ${
              isFocus ? 'text-panvas-accent-blue' : 'text-panvas-accent-emerald'
            }`}
          >
            {isFocus ? 'Focus Session' : 'Break Time'} · {statusLabel}
          </span>
          <div className="mt-1 font-mono text-3xl font-semibold tracking-tight tabular-nums text-panvas-text-primary">
            {formatTimerClock(timerState.remainingSeconds)}
          </div>
          <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-panvas-bg-secondary">
            <div
              className={`h-full rounded-full transition-[width] duration-300 motion-reduce:transition-none ${
                isFocus ? 'bg-panvas-accent-blue' : 'bg-panvas-accent-emerald'
              }`}
              style={{ width: `${progressPct}%` }}
            />
          </div>
        </div>

        {/* Action controls */}
        <div className="mt-3 flex items-center gap-1.5">
          <button
            type="button"
            onClick={onToggleStartPause}
            className="flex h-8 flex-1 items-center justify-center gap-1.5 rounded-lg bg-panvas-text-primary px-3 text-xs font-medium text-panvas-bg-primary transition-opacity hover:opacity-90 active:scale-[0.97] motion-reduce:active:scale-100 focus-ring"
          >
            {isRunning ? <Pause size={13} strokeWidth={2} /> : <Play size={13} strokeWidth={2} />}
            <span>{isRunning ? 'Pause' : timerState.status === 'paused' ? 'Resume' : 'Start'}</span>
          </button>

          <button
            type="button"
            onClick={onReset}
            aria-label="Reset timer"
            title="Reset timer"
            className="flex h-8 w-8 items-center justify-center rounded-lg border border-panvas-border-default bg-panvas-bg-secondary text-panvas-text-secondary transition-colors hover:bg-panvas-bg-hover hover:text-panvas-text-primary active:scale-[0.97] motion-reduce:active:scale-100 focus-ring"
          >
            <RotateCcw size={14} strokeWidth={1.75} />
          </button>

          <button
            type="button"
            onClick={onSkipPhase}
            aria-label="Skip phase"
            title="Skip phase"
            className="flex h-8 w-8 items-center justify-center rounded-lg border border-panvas-border-default bg-panvas-bg-secondary text-panvas-text-secondary transition-colors hover:bg-panvas-bg-hover hover:text-panvas-text-primary active:scale-[0.97] motion-reduce:active:scale-100 focus-ring"
          >
            <SkipForward size={14} strokeWidth={1.75} />
          </button>

          <button
            type="button"
            onClick={onToggleSound}
            aria-label={prefs.soundEnabled ? 'Mute timer chime' : 'Enable timer chime'}
            aria-pressed={prefs.soundEnabled}
            title={prefs.soundEnabled ? 'Chime on' : 'Chime muted'}
            className={`flex h-8 w-8 items-center justify-center rounded-lg border border-panvas-border-default transition-colors active:scale-[0.97] motion-reduce:active:scale-100 focus-ring ${
              prefs.soundEnabled
                ? 'bg-panvas-bg-secondary text-panvas-text-primary hover:bg-panvas-bg-hover'
                : 'bg-panvas-bg-secondary/60 text-panvas-text-tertiary hover:bg-panvas-bg-hover hover:text-panvas-text-secondary'
            }`}
          >
            {prefs.soundEnabled ? <Volume2 size={14} strokeWidth={1.75} /> : <VolumeX size={14} strokeWidth={1.75} />}
          </button>
        </div>

        {/* Completion Sound Picker + Preview */}
        <div className="mt-3 border-t border-panvas-border-subtle pt-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] font-semibold uppercase tracking-[0.08em] text-panvas-text-tertiary">
              Completion Sound
            </span>
            <button
              type="button"
              onClick={() => onPreviewSound()}
              aria-label="Preview completion sound"
              title="Preview completion sound"
              className="inline-flex items-center gap-1 rounded-md border border-panvas-border-subtle bg-panvas-bg-secondary px-1.5 py-0.5 text-[10px] font-medium text-panvas-text-secondary transition-colors hover:border-panvas-border-default hover:bg-panvas-bg-hover hover:text-panvas-text-primary active:scale-[0.97] motion-reduce:active:scale-100 focus-ring"
            >
              <Play size={9} strokeWidth={2} aria-hidden="true" />
              <span>Preview</span>
            </button>
          </div>
          <div
            role="group"
            aria-label="Completion sound presets"
            className="mt-1.5 grid grid-cols-3 gap-1 rounded-lg border border-panvas-border-subtle bg-panvas-bg-secondary p-0.5"
          >
            {FOCUS_TIMER_SOUNDS.map((sound) => {
              const selected = prefs.soundId === sound.id;
              return (
                <button
                  key={sound.id}
                  type="button"
                  aria-pressed={selected}
                  title={sound.description}
                  onClick={() => onSelectSound(sound.id)}
                  className={`rounded-md px-1.5 py-1 text-[10px] font-medium leading-tight transition-colors active:scale-[0.97] motion-reduce:active:scale-100 focus-ring ${
                    selected
                      ? 'bg-panvas-bg-elevated text-panvas-text-primary shadow-sm'
                      : 'text-panvas-text-secondary hover:text-panvas-text-primary'
                  } ${!prefs.soundEnabled ? 'opacity-60' : ''}`}
                >
                  {sound.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </OverlayManager>
  );
}

export default FocusTimerPopover;
