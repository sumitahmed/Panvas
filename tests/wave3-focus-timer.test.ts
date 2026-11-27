import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import {
  clampCustomBreakMinutes,
  clampCustomFocusMinutes,
  createInitialTimerState,
  FOCUS_TIMER_PRESETS,
  FOCUS_TIMER_SOUNDS,
  FOCUS_TIMER_STORAGE_KEYS,
  formatTimerClock,
  loadFocusTimerPreferences,
  loadFocusTimerSessions,
  normalizeFocusTimerSoundId,
  playFocusTimerChime,
  saveFocusTimerPreferences,
  saveFocusTimerSessions,
  tickFocusTimer,
  unlockFocusTimerAudio,
} from '../src/lib/focusTimer.ts';

function readSource(relativePath: string): Promise<string> {
  return readFile(new URL(relativePath, import.meta.url), 'utf8');
}

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, String(value)); },
    dump: () => Object.fromEntries(map.entries()),
  };
}

function setupBrowserGlobals() {
  (globalThis as any).window = {
    innerWidth: 1280,
    innerHeight: 800,
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    addEventListener() {},
    removeEventListener() {},
  };
  (globalThis as any).document = {
    body: {},
    querySelector: () => null,
    addEventListener() {},
    removeEventListener() {},
  };
}

let sharedServerPromise: Promise<ViteDevServer> | null = null;

function getTestServer(): Promise<ViteDevServer> {
  if (sharedServerPromise) return sharedServerPromise;
  sharedServerPromise = createServer({
    configFile: false,
    root: process.cwd(),
    logLevel: 'silent',
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, watch: null, ws: false, hmr: false },
    resolve: { alias: { '@': path.resolve('src') } },
    plugins: [
      {
        name: 'wave3-focus-timer-stubs',
        enforce: 'pre',
        resolveId(id) {
          const norm = id.replaceAll('\\', '/');
          if (norm.includes('OverlayManager')) return '\0mock-overlay-manager';
          if (norm.includes('stores/workspaceStore')) return '\0mock-workspace-store';
          return null;
        },
        load(id) {
          if (id === '\0mock-overlay-manager') {
            return 'export function OverlayManager({ isOpen, children }) { return isOpen ? children : null; }';
          }
          if (id === '\0mock-workspace-store') {
            return `
              const state = { activeWorkspaceId: 'ws-1', activePageId: null, activeNotebookId: 'nb-1', notebooks: [{ id: 'nb-1', workspaceId: 'ws-1', name: 'Linear Algebra', deletedAt: null }], notebookPages: [] };
              export const useWorkspaceStore = { getState: () => state, subscribe: () => () => {} };
            `;
          }
          return null;
        },
      },
    ],
  });
  return sharedServerPromise;
}

test.after(async () => {
  if (sharedServerPromise) {
    const server = await sharedServerPromise;
    await server.close();
  }
});

test('focusTimer presets, uncapped durations, HH:MM:SS formatting, soundId, and storage round-trip', () => {
  assert.deepEqual(FOCUS_TIMER_PRESETS.pomodoro, { label: 'Pomodoro', focusMinutes: 25, breakMinutes: 5 });
  assert.deepEqual(FOCUS_TIMER_PRESETS['deep-study'], { label: 'Deep Study', focusMinutes: 50, breakMinutes: 10 });
  assert.deepEqual(
    FOCUS_TIMER_SOUNDS.map((s) => s.id),
    ['bell', 'chord', 'chime'],
  );

  // Positive integers are never capped at 180m or 60m
  assert.equal(clampCustomFocusMinutes(0), 1);
  assert.equal(clampCustomFocusMinutes(240), 240);
  assert.equal(clampCustomFocusMinutes(600), 600);
  assert.equal(clampCustomFocusMinutes(45.4), 45);
  assert.equal(clampCustomFocusMinutes(Number.NaN), 25);

  assert.equal(clampCustomBreakMinutes(-5), 1);
  assert.equal(clampCustomBreakMinutes(90), 90);
  assert.equal(clampCustomBreakMinutes(120), 120);
  assert.equal(clampCustomBreakMinutes(12), 12);
  assert.equal(clampCustomBreakMinutes(Number.NaN), 5);

  // MM:SS below 60 minutes, HH:MM:SS at/above 60 minutes
  assert.equal(formatTimerClock(0), '00:00');
  assert.equal(formatTimerClock(65), '01:05');
  assert.equal(formatTimerClock(25 * 60), '25:00');
  assert.equal(formatTimerClock(59 * 60 + 59), '59:59');
  assert.equal(formatTimerClock(60 * 60), '01:00:00');
  assert.equal(formatTimerClock(180 * 60), '03:00:00');
  assert.equal(formatTimerClock(245 * 60 + 9), '04:05:09');
  assert.equal(formatTimerClock(-10), '00:00');

  assert.equal(normalizeFocusTimerSoundId('bell'), 'bell');
  assert.equal(normalizeFocusTimerSoundId('chord'), 'chord');
  assert.equal(normalizeFocusTimerSoundId('chime'), 'chime');
  assert.equal(normalizeFocusTimerSoundId('invalid'), 'bell');

  const storage = createMemoryStorage();
  assert.deepEqual(loadFocusTimerPreferences(storage), {
    presetId: 'pomodoro',
    customFocusMinutes: 25,
    customBreakMinutes: 5,
    soundEnabled: true,
    soundId: 'bell',
  });

  saveFocusTimerPreferences(
    { presetId: 'custom', customFocusMinutes: 240, customBreakMinutes: 90, soundEnabled: false, soundId: 'chord' },
    storage,
  );
  assert.equal(storage.getItem(FOCUS_TIMER_STORAGE_KEYS.presetId), 'custom');
  assert.equal(storage.getItem(FOCUS_TIMER_STORAGE_KEYS.customFocusMinutes), '240');
  assert.equal(storage.getItem(FOCUS_TIMER_STORAGE_KEYS.customBreakMinutes), '90');
  assert.equal(storage.getItem(FOCUS_TIMER_STORAGE_KEYS.soundEnabled), 'false');
  assert.equal(storage.getItem(FOCUS_TIMER_STORAGE_KEYS.soundId), 'chord');
  assert.deepEqual(loadFocusTimerPreferences(storage), {
    presetId: 'custom',
    customFocusMinutes: 240,
    customBreakMinutes: 90,
    soundEnabled: false,
    soundId: 'chord',
  });

  saveFocusTimerSessions(4, storage);
  assert.equal(loadFocusTimerSessions(storage), 4);
  assert.equal(loadFocusTimerPreferences(null).presetId, 'pomodoro');
});

test('tickFocusTimer transitions focus -> break -> focus and supports uncapped custom phases', () => {
  const prefs = {
    presetId: 'custom' as const,
    customFocusMinutes: 210,
    customBreakMinutes: 75,
    soundEnabled: true,
    soundId: 'chime' as const,
  };
  const initial = createInitialTimerState(prefs, 2);
  assert.equal(initial.phase, 'focus');
  assert.equal(initial.status, 'idle');
  assert.equal(initial.remainingSeconds, 210 * 60);
  assert.equal(initial.totalSeconds, 210 * 60);
  assert.equal(initial.completedSessions, 2);

  // Can initialize directly in break phase
  const breakInitial = createInitialTimerState(prefs, 2, 'break');
  assert.equal(breakInitial.phase, 'break');
  assert.equal(breakInitial.remainingSeconds, 75 * 60);

  // Idle timer does not tick
  const idleTick = tickFocusTimer(initial, prefs);
  assert.equal(idleTick.phaseCompleted, null);
  assert.equal(idleTick.nextState.remainingSeconds, 210 * 60);

  // Running decrement
  const runningTick = tickFocusTimer({ ...initial, status: 'running', remainingSeconds: 10 }, prefs);
  assert.equal(runningTick.phaseCompleted, null);
  assert.equal(runningTick.nextState.remainingSeconds, 9);

  // Focus completion transitions to Break and increments completedSessions
  const focusDone = tickFocusTimer({ ...initial, status: 'running', remainingSeconds: 1 }, prefs);
  assert.equal(focusDone.phaseCompleted, 'focus');
  assert.equal(focusDone.nextState.phase, 'break');
  assert.equal(focusDone.nextState.status, 'running');
  assert.equal(focusDone.nextState.remainingSeconds, 75 * 60);
  assert.equal(focusDone.nextState.totalSeconds, 75 * 60);
  assert.equal(focusDone.nextState.completedSessions, 3);

  // Break completion transitions back to Focus without incrementing completedSessions
  const breakDone = tickFocusTimer({ ...focusDone.nextState, remainingSeconds: 1 }, prefs);
  assert.equal(breakDone.phaseCompleted, 'break');
  assert.equal(breakDone.nextState.phase, 'focus');
  assert.equal(breakDone.nextState.remainingSeconds, 210 * 60);
  assert.equal(breakDone.nextState.completedSessions, 3);
});

test('playFocusTimerChime synthesizes all 3 longer sound presets and unlockFocusTimerAudio resumes AudioContext', () => {
  const prevAudio = (globalThis as any).AudioContext;
  const prevWebkit = (globalThis as any).webkitAudioContext;
  try {
    delete (globalThis as any).AudioContext;
    delete (globalThis as any).webkitAudioContext;
    assert.doesNotThrow(() => unlockFocusTimerAudio());
    assert.doesNotThrow(() => playFocusTimerChime('focus', 'bell'));

    let resumeCalls = 0;
    let scheduledNotes: Array<{ freq: number; start: number; stop: number }> = [];

    (globalThis as any).AudioContext = class MockAudioContext {
      currentTime = 10;
      state: AudioContextState = 'suspended';
      destination = {};
      resume() {
        resumeCalls += 1;
        this.state = 'running';
        return Promise.resolve();
      }
      createOscillator() {
        const entry = { freq: 0, start: 0, stop: 0 };
        scheduledNotes.push(entry);
        return {
          type: 'sine',
          frequency: { setValueAtTime: (freq: number) => { entry.freq = freq; } },
          connect() {},
          start: (t: number) => { entry.start = t; },
          stop: (t: number) => { entry.stop = t; },
        };
      }
      createGain() {
        return {
          gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} },
          connect() {},
        };
      }
    };

    unlockFocusTimerAudio();
    assert.equal(resumeCalls, 1);

    for (const soundId of ['bell', 'chord', 'chime'] as const) {
      scheduledNotes = [];
      playFocusTimerChime('focus', soundId);
      assert.ok(scheduledNotes.length >= 4, `${soundId} should schedule layered musical tones`);
      const maxEnd = Math.max(...scheduledNotes.map((n) => n.stop - 10));
      assert.ok(maxEnd >= 1.8 && maxEnd <= 2.8, `${soundId} should last ~1.8s-2.6s (got ${maxEnd.toFixed(2)}s)`);

      const focusFreqs = scheduledNotes.map((n) => n.freq);
      scheduledNotes = [];
      playFocusTimerChime('break', soundId);
      const breakFreqs = scheduledNotes.map((n) => n.freq);
      assert.notDeepEqual(focusFreqs, breakFreqs, `${soundId} should vary subtly between Focus and Break`);
    }
  } finally {
    if (prevAudio === undefined) delete (globalThis as any).AudioContext;
    else (globalThis as any).AudioContext = prevAudio;
    if (prevWebkit === undefined) delete (globalThis as any).webkitAudioContext;
    else (globalThis as any).webkitAudioContext = prevWebkit;
  }
});

test('FocusTimerControl and FocusTimerPopover highlight active phase, remove duration caps, and expose 3 sounds', async () => {
  setupBrowserGlobals();
  const server = await getTestServer();
  const { FocusTimerControl } = await server.ssrLoadModule('/src/components/layout/FocusTimerControl.tsx');
  const { FocusTimerPopover } = await server.ssrLoadModule('/src/components/layout/FocusTimerPopover.tsx');

  const idleHtml = renderToStaticMarkup(React.createElement(FocusTimerControl));
  assert.match(idleHtml, /aria-label="Focus timer"/);
  assert.match(idleHtml, /h-8 w-8/);

  const focusPopoverHtml = renderToStaticMarkup(
    React.createElement(FocusTimerPopover, {
      isOpen: true,
      onClose: () => {},
      anchorRef: { current: null },
      prefs: {
        presetId: 'custom',
        customFocusMinutes: 240,
        customBreakMinutes: 90,
        soundEnabled: true,
        soundId: 'chord',
      },
      timerState: {
        phase: 'focus',
        status: 'paused',
        remainingSeconds: 240 * 60,
        totalSeconds: 240 * 60,
        completedSessions: 3,
      },
      onSelectPreset: () => {},
      onSelectPhase: () => {},
      onUpdateCustomMinutes: () => {},
      onToggleStartPause: () => {},
      onReset: () => {},
      onSkipPhase: () => {},
      onToggleSound: () => {},
      onSelectSound: () => {},
      onPreviewSound: () => {},
    }),
  );
  assert.match(focusPopoverHtml, /Pomodoro/);
  assert.match(focusPopoverHtml, /Deep Study/);
  assert.match(focusPopoverHtml, /Custom/);
  assert.match(focusPopoverHtml, /Focus \(min\)/);
  assert.match(focusPopoverHtml, /Break \(min\)/);
  assert.doesNotMatch(focusPopoverHtml, /1–180m|1–60m|max="180"|max="60"/);
  assert.match(focusPopoverHtml, /Focus Session · Paused/);
  assert.match(focusPopoverHtml, /04:00:00/);
  assert.match(focusPopoverHtml, /Sessions: 3/);
  assert.match(focusPopoverHtml, /Resume/);
  assert.match(focusPopoverHtml, /Warm Bell/);
  assert.match(focusPopoverHtml, /Soft Chord/);
  assert.match(focusPopoverHtml, /Gentle Chime/);
  assert.match(focusPopoverHtml, /aria-label="Preview completion sound"/);
  assert.match(focusPopoverHtml, /aria-label="Reset timer"/);
  assert.match(focusPopoverHtml, /aria-label="Skip phase"/);
  assert.match(focusPopoverHtml, /aria-label="Mute timer chime"/);

  const breakPopoverHtml = renderToStaticMarkup(
    React.createElement(FocusTimerPopover, {
      isOpen: true,
      onClose: () => {},
      anchorRef: { current: null },
      prefs: {
        presetId: 'custom',
        customFocusMinutes: 240,
        customBreakMinutes: 90,
        soundEnabled: true,
        soundId: 'chime',
      },
      timerState: {
        phase: 'break',
        status: 'running',
        remainingSeconds: 90 * 60,
        totalSeconds: 90 * 60,
        completedSessions: 4,
      },
      onSelectPreset: () => {},
      onSelectPhase: () => {},
      onUpdateCustomMinutes: () => {},
      onToggleStartPause: () => {},
      onReset: () => {},
      onSkipPhase: () => {},
      onToggleSound: () => {},
      onSelectSound: () => {},
      onPreviewSound: () => {},
    }),
  );
  assert.match(breakPopoverHtml, /Break Time · Running/);
  assert.match(breakPopoverHtml, /01:30:00/);
  assert.match(breakPopoverHtml, /bg-panvas-accent-emerald/);

  const [controlSrc, topBarSrc] = await Promise.all([
    readSource('../src/components/layout/FocusTimerControl.tsx'),
    readSource('../src/components/layout/TopBar.tsx'),
  ]);
  assert.match(controlSrc, /React\.lazy\(\(\) => import\('\.\/FocusTimerPopover'\)\)/);
  assert.match(controlSrc, /setInterval\(/);
  assert.match(controlSrc, /unlockFocusTimerAudio\(/);
  assert.match(controlSrc, /\{phaseLabel\}/);
  assert.match(topBarSrc, /<FocusTimerControl \/>/);
  assert.doesNotMatch(topBarSrc, /focusTimer|setInterval/);
});
