export type FocusTimerPresetId = 'pomodoro' | 'deep-study' | 'custom';
export type FocusTimerPhase = 'focus' | 'break';
export type FocusTimerSoundId = 'bell' | 'chord' | 'chime';

export interface FocusTimerSoundOption {
  id: FocusTimerSoundId;
  label: string;
  description: string;
}

export const FOCUS_TIMER_SOUNDS: ReadonlyArray<FocusTimerSoundOption> = [
  { id: 'bell', label: 'Warm Bell', description: 'Resonant meditation bell' },
  { id: 'chord', label: 'Soft Chord', description: 'Warm major-7th arpeggio' },
  { id: 'chime', label: 'Gentle Chime', description: 'Two-phrase marimba motif' },
];

export interface FocusTimerPreferences {
  presetId: FocusTimerPresetId;
  customFocusMinutes: number;
  customBreakMinutes: number;
  soundEnabled: boolean;
  soundId: FocusTimerSoundId;
}

export interface FocusTimerState {
  phase: FocusTimerPhase;
  status: 'idle' | 'running' | 'paused';
  remainingSeconds: number;
  totalSeconds: number;
  completedSessions: number;
}

export const FOCUS_TIMER_PRESETS: Record<
  Exclude<FocusTimerPresetId, 'custom'>,
  { label: string; focusMinutes: number; breakMinutes: number }
> = {
  pomodoro: { label: 'Pomodoro', focusMinutes: 25, breakMinutes: 5 },
  'deep-study': { label: 'Deep Study', focusMinutes: 50, breakMinutes: 10 },
};

export const FOCUS_TIMER_STORAGE_KEYS = {
  presetId: 'panvas.focusTimer.presetId',
  customFocusMinutes: 'panvas.focusTimer.customFocusMinutes',
  customBreakMinutes: 'panvas.focusTimer.customBreakMinutes',
  soundEnabled: 'panvas.focusTimer.soundEnabled',
  soundId: 'panvas.focusTimer.soundId',
  completedSessions: 'panvas.focusTimer.completedSessions',
} as const;

export const DEFAULT_FOCUS_TIMER_PREFERENCES: FocusTimerPreferences = {
  presetId: 'pomodoro',
  customFocusMinutes: 25,
  customBreakMinutes: 5,
  soundEnabled: true,
  soundId: 'bell',
};

export function normalizeFocusTimerSoundId(value: unknown): FocusTimerSoundId {
  if (value === 'bell' || value === 'chord' || value === 'chime') {
    return value;
  }
  return DEFAULT_FOCUS_TIMER_PREFERENCES.soundId;
}

export function clampCustomFocusMinutes(value: unknown): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return 25;
  return Math.max(1, Math.round(num));
}

export function clampCustomBreakMinutes(value: unknown): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return 5;
  return Math.max(1, Math.round(num));
}

export function resolvePhaseDurationMinutes(
  prefs: FocusTimerPreferences,
  phase: FocusTimerPhase,
): number {
  if (prefs.presetId === 'custom') {
    return phase === 'focus'
      ? clampCustomFocusMinutes(prefs.customFocusMinutes)
      : clampCustomBreakMinutes(prefs.customBreakMinutes);
  }
  const preset = FOCUS_TIMER_PRESETS[prefs.presetId] ?? FOCUS_TIMER_PRESETS.pomodoro;
  return phase === 'focus' ? preset.focusMinutes : preset.breakMinutes;
}

export function resolvePhaseDurationSeconds(
  prefs: FocusTimerPreferences,
  phase: FocusTimerPhase,
): number {
  return resolvePhaseDurationMinutes(prefs, phase) * 60;
}

function resolveReadableStorage(storage?: Pick<Storage, 'getItem'> | null): Pick<Storage, 'getItem'> | null {
  if (storage !== undefined) return storage;
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

function resolveWritableStorage(storage?: Pick<Storage, 'setItem'> | null): Pick<Storage, 'setItem'> | null {
  if (storage !== undefined) return storage;
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function loadFocusTimerPreferences(
  storage?: Pick<Storage, 'getItem'> | null,
): FocusTimerPreferences {
  const store = resolveReadableStorage(storage);
  if (!store) return { ...DEFAULT_FOCUS_TIMER_PREFERENCES };

  try {
    const rawPreset = store.getItem(FOCUS_TIMER_STORAGE_KEYS.presetId);
    const presetId: FocusTimerPresetId =
      rawPreset === 'pomodoro' || rawPreset === 'deep-study' || rawPreset === 'custom'
        ? rawPreset
        : DEFAULT_FOCUS_TIMER_PREFERENCES.presetId;
    const rawFocus = store.getItem(FOCUS_TIMER_STORAGE_KEYS.customFocusMinutes);
    const rawBreak = store.getItem(FOCUS_TIMER_STORAGE_KEYS.customBreakMinutes);
    const rawSound = store.getItem(FOCUS_TIMER_STORAGE_KEYS.soundEnabled);
    const rawSoundId = store.getItem(FOCUS_TIMER_STORAGE_KEYS.soundId);

    return {
      presetId,
      customFocusMinutes: rawFocus !== null ? clampCustomFocusMinutes(rawFocus) : DEFAULT_FOCUS_TIMER_PREFERENCES.customFocusMinutes,
      customBreakMinutes: rawBreak !== null ? clampCustomBreakMinutes(rawBreak) : DEFAULT_FOCUS_TIMER_PREFERENCES.customBreakMinutes,
      soundEnabled: rawSound === null ? DEFAULT_FOCUS_TIMER_PREFERENCES.soundEnabled : rawSound !== 'false',
      soundId: normalizeFocusTimerSoundId(rawSoundId),
    };
  } catch {
    return { ...DEFAULT_FOCUS_TIMER_PREFERENCES };
  }
}

export function saveFocusTimerPreferences(
  prefs: FocusTimerPreferences,
  storage?: Pick<Storage, 'setItem'> | null,
): void {
  const store = resolveWritableStorage(storage);
  if (!store) return;

  try {
    store.setItem(FOCUS_TIMER_STORAGE_KEYS.presetId, prefs.presetId);
    store.setItem(FOCUS_TIMER_STORAGE_KEYS.customFocusMinutes, String(clampCustomFocusMinutes(prefs.customFocusMinutes)));
    store.setItem(FOCUS_TIMER_STORAGE_KEYS.customBreakMinutes, String(clampCustomBreakMinutes(prefs.customBreakMinutes)));
    store.setItem(FOCUS_TIMER_STORAGE_KEYS.soundEnabled, prefs.soundEnabled ? 'true' : 'false');
    store.setItem(FOCUS_TIMER_STORAGE_KEYS.soundId, normalizeFocusTimerSoundId(prefs.soundId));
  } catch {
    // Ignore storage quota or sandbox errors
  }
}

export function loadFocusTimerSessions(storage?: Pick<Storage, 'getItem'> | null): number {
  const store = resolveReadableStorage(storage);
  if (!store) return 0;
  try {
    const raw = store.getItem(FOCUS_TIMER_STORAGE_KEYS.completedSessions);
    const parsed = raw !== null ? Number.parseInt(raw, 10) : 0;
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  } catch {
    return 0;
  }
}

export function saveFocusTimerSessions(
  completedSessions: number,
  storage?: Pick<Storage, 'setItem'> | null,
): void {
  const store = resolveWritableStorage(storage);
  if (!store) return;
  try {
    const safe = Number.isFinite(completedSessions) ? Math.max(0, Math.floor(completedSessions)) : 0;
    store.setItem(FOCUS_TIMER_STORAGE_KEYS.completedSessions, String(safe));
  } catch {
    // Ignore storage quota or sandbox errors
  }
}

export function createInitialTimerState(
  prefs: FocusTimerPreferences,
  completedSessions = 0,
  phase: FocusTimerPhase = 'focus',
): FocusTimerState {
  const totalSeconds = resolvePhaseDurationSeconds(prefs, phase);
  return {
    phase,
    status: 'idle',
    remainingSeconds: totalSeconds,
    totalSeconds,
    completedSessions: Number.isFinite(completedSessions) ? Math.max(0, Math.floor(completedSessions)) : 0,
  };
}

export function tickFocusTimer(
  state: FocusTimerState,
  prefs: FocusTimerPreferences,
): { nextState: FocusTimerState; phaseCompleted: FocusTimerPhase | null } {
  if (state.status !== 'running') {
    return { nextState: state, phaseCompleted: null };
  }

  if (state.remainingSeconds > 1) {
    return {
      nextState: {
        ...state,
        remainingSeconds: state.remainingSeconds - 1,
      },
      phaseCompleted: null,
    };
  }

  const phaseCompleted = state.phase;
  const nextPhase: FocusTimerPhase = state.phase === 'focus' ? 'break' : 'focus';
  const nextTotalSeconds = resolvePhaseDurationSeconds(prefs, nextPhase);
  const completedSessions = state.phase === 'focus'
    ? state.completedSessions + 1
    : state.completedSessions;

  return {
    nextState: {
      phase: nextPhase,
      status: 'running',
      remainingSeconds: nextTotalSeconds,
      totalSeconds: nextTotalSeconds,
      completedSessions,
    },
    phaseCompleted,
  };
}

export const DEFAULT_STUDY_SUBJECT = 'General Study';
export const MIN_LOGGABLE_SESSION_SECONDS = 60;

export interface StartFocusRequest {
  subjectName: string;
  notebookId?: string;
  durationMinutes?: number;
}

const startFocusListeners = new Set<(req: StartFocusRequest) => void>();

/**
 * Lightweight event bridge allowing Daily Subject Goals, Study To-Dos, and Reminders
 * to launch the TopBar Focus Timer tagged to an exact subject without coupling stores.
 */
export function startFocusForSubject(request: StartFocusRequest): void {
  const normalized: StartFocusRequest = {
    subjectName: request.subjectName.trim() || DEFAULT_STUDY_SUBJECT,
    ...(request.notebookId?.trim() ? { notebookId: request.notebookId.trim() } : {}),
    ...(typeof request.durationMinutes === 'number' && Number.isFinite(request.durationMinutes) && request.durationMinutes >= 1
      ? { durationMinutes: Math.round(request.durationMinutes) }
      : {}),
  };
  for (const listener of [...startFocusListeners]) {
    try {
      listener(normalized);
    } catch {
      // Isolate listener errors
    }
  }
}

export function subscribeStartFocusRequests(listener: (req: StartFocusRequest) => void): () => void {
  startFocusListeners.add(listener);
  return () => {
    startFocusListeners.delete(listener);
  };
}

export function computeElapsedSessionSeconds(
  state: Pick<FocusTimerState, 'remainingSeconds' | 'totalSeconds'>,
  completedNaturally = false,
): number {
  if (completedNaturally) {
    return Number.isFinite(state.totalSeconds) ? Math.max(0, Math.round(state.totalSeconds)) : 0;
  }
  const elapsed = state.totalSeconds - state.remainingSeconds;
  return Number.isFinite(elapsed) ? Math.max(0, Math.round(elapsed)) : 0;
}

export function formatTimerClock(seconds: number): string {
  const safe = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  if (safe >= 3600) {
    const hours = Math.floor(safe / 3600);
    const mins = Math.floor((safe % 3600) / 60);
    const secs = safe % 60;
    return `${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

type AudioContextCtor = typeof AudioContext;

let sharedAudioCtx: AudioContext | null = null;
let sharedAudioCtor: AudioContextCtor | null = null;

function getAudioContextConstructor(): AudioContextCtor | null {
  const audioWindow = globalThis as typeof globalThis & {
    AudioContext?: AudioContextCtor;
    webkitAudioContext?: AudioContextCtor;
  };
  const Ctor = audioWindow.AudioContext ?? audioWindow.webkitAudioContext;
  return typeof Ctor === 'function' ? Ctor : null;
}

function getOrCreateAudioContext(): AudioContext | null {
  const AudioCtx = getAudioContextConstructor();
  if (!AudioCtx) return null;

  if (
    !sharedAudioCtx
    || sharedAudioCtor !== AudioCtx
    || sharedAudioCtx.state === 'closed'
  ) {
    sharedAudioCtx = new AudioCtx();
    sharedAudioCtor = AudioCtx;
  }
  return sharedAudioCtx;
}

/**
 * Synchronously unlocks or resumes Web Audio playback inside a user gesture
 * (Start, Resume, Preview) so completion sounds are never silenced by autoplay rules.
 */
export function unlockFocusTimerAudio(): void {
  try {
    const ctx = getOrCreateAudioContext();
    if (!ctx) return;
    if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
      void ctx.resume().catch(() => {});
    }
  } catch {
    // Gracefully no-op when Web Audio API is unavailable
  }
}

function scheduleTone(
  ctx: AudioContext,
  destination: AudioNode,
  opts: {
    freq: number;
    start: number;
    duration: number;
    peakGain: number;
    attack?: number;
    type?: OscillatorType;
  },
): void {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  const attack = Math.min(opts.attack ?? 0.02, opts.duration * 0.35);
  const stop = opts.start + opts.duration;

  osc.type = opts.type ?? 'sine';
  osc.frequency.setValueAtTime(opts.freq, opts.start);

  gain.gain.setValueAtTime(0.0001, opts.start);
  gain.gain.exponentialRampToValueAtTime(Math.max(0.0005, opts.peakGain), opts.start + attack);
  gain.gain.exponentialRampToValueAtTime(0.0001, stop);

  osc.connect(gain);
  gain.connect(destination);
  osc.start(opts.start);
  osc.stop(stop + 0.02);
}

export function playFocusTimerChime(
  phaseCompleted: FocusTimerPhase,
  soundId: FocusTimerSoundId = 'bell',
): void {
  try {
    const ctx = getOrCreateAudioContext();
    if (!ctx) return;
    if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
      void ctx.resume().catch(() => {});
    }

    const now = ctx.currentTime;
    const master = ctx.createGain();
    master.gain.setValueAtTime(0.85, now);
    master.connect(ctx.destination);

    const resolvedSound = normalizeFocusTimerSoundId(soundId);

    if (resolvedSound === 'bell') {
      // Warm resonant meditation/singing bell (~2.5s decay)
      const root = phaseCompleted === 'focus' ? 528 : 440;
      scheduleTone(ctx, master, { freq: root, start: now, duration: 2.5, peakGain: 0.2, attack: 0.018, type: 'sine' });
      scheduleTone(ctx, master, { freq: root * 0.5, start: now + 0.01, duration: 2.1, peakGain: 0.055, attack: 0.03, type: 'sine' });
      scheduleTone(ctx, master, { freq: root * 2, start: now, duration: 1.8, peakGain: 0.06, attack: 0.015, type: 'sine' });
      scheduleTone(ctx, master, { freq: root * 2.756, start: now + 0.008, duration: 1.35, peakGain: 0.032, attack: 0.015, type: 'sine' });
      return;
    }

    if (resolvedSound === 'chord') {
      // Gentle staggered warm major-7th arpeggio (~2.25s total)
      const notes = phaseCompleted === 'focus'
        ? [523.25, 659.25, 783.99, 987.77] // C5 -> E5 -> G5 -> B5
        : [349.23, 440.0, 523.25, 659.25]; // F4 -> A4 -> C5 -> E5
      notes.forEach((freq, idx) => {
        const start = now + idx * 0.14;
        const duration = 1.85 - idx * 0.04;
        scheduleTone(ctx, master, { freq, start, duration, peakGain: 0.11, attack: 0.045, type: 'sine' });
        scheduleTone(ctx, master, { freq: freq * 2, start: start + 0.01, duration: duration * 0.6, peakGain: 0.022, attack: 0.04, type: 'triangle' });
      });
      return;
    }

    // Gentle Chime: two-phrase warm marimba/chime motif (~1.95s total)
    const motif = phaseCompleted === 'focus'
      ? [
          { freq: 783.99, offset: 0.0, duration: 0.52, gain: 0.14 },  // G5
          { freq: 987.77, offset: 0.18, duration: 0.58, gain: 0.15 }, // B5
          { freq: 880.0, offset: 0.68, duration: 0.52, gain: 0.14 },  // A5
          { freq: 1174.66, offset: 0.86, duration: 1.08, gain: 0.16 }, // D6
        ]
      : [
          { freq: 659.25, offset: 0.0, duration: 0.52, gain: 0.14 },  // E5
          { freq: 783.99, offset: 0.18, duration: 0.58, gain: 0.15 }, // G5
          { freq: 739.99, offset: 0.68, duration: 0.52, gain: 0.14 }, // F#5
          { freq: 880.0, offset: 0.86, duration: 1.08, gain: 0.16 },  // A5
        ];

    motif.forEach((step) => {
      const start = now + step.offset;
      scheduleTone(ctx, master, { freq: step.freq, start, duration: step.duration, peakGain: step.gain, attack: 0.014, type: 'sine' });
      scheduleTone(ctx, master, { freq: step.freq * 2, start, duration: step.duration * 0.45, peakGain: 0.028, attack: 0.01, type: 'triangle' });
    });
  } catch {
    // Gracefully no-op when Web Audio API is unavailable or blocked
  }
}
