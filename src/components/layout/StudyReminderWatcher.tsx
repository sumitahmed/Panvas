import React, { useEffect, useRef, useState } from 'react';
import { Bell, Check, Clock, Play, X } from 'lucide-react';
import {
  DEFAULT_STUDY_SUBJECT,
  loadFocusTimerPreferences,
  playFocusTimerChime,
  startFocusForSubject,
  unlockFocusTimerAudio,
} from '@/lib/focusTimer';
import { findDueReminders } from '@/lib/studyStatsAnalytics';
import type { StudyTaskRecord } from '@/lib/studyStatsDb';
import { isUserInteracting, waitUntilUserIdle } from '@/services/cloudsync/drawingActivity';
import {
  listStudyTasks,
  markTaskReminded,
  snoozeTaskReminder,
  subscribeStudyStats,
  toggleStudyTask,
} from '@/services/studyStatsService';

const CHECK_INTERVAL_MS = 30_000;

/**
 * Isolated reminder watcher mounted in AppShell.
 * Polls due un-reminded study tasks every 30s and strictly waits for drawing/interaction
 * idle via drawingActivity.ts before surfacing a calm, dismissible reminder toast.
 */
export function StudyReminderWatcher() {
  const [activeReminder, setActiveReminder] = useState<StudyTaskRecord | null>(null);
  const activeReminderRef = useRef<StudyTaskRecord | null>(null);
  activeReminderRef.current = activeReminder;

  useEffect(() => {
    let disposed = false;
    let waitController: AbortController | null = null;
    let checking = false;

    const checkDue = async () => {
      if (disposed || checking || activeReminderRef.current) return;
      checking = true;
      try {
        const tasks = await listStudyTasks();
        if (disposed) return;
        const due = findDueReminders(tasks, Date.now());
        const nextTask = due[0];
        if (!nextTask) return;

        if (isUserInteracting()) {
          waitController?.abort();
          waitController = new AbortController();
          try {
            await waitUntilUserIdle(waitController.signal);
          } catch {
            return;
          }
          if (disposed || activeReminderRef.current) return;
          // Re-verify the task is still pending & un-reminded after idle wait
          const refreshed = await listStudyTasks();
          const stillDue = findDueReminders(refreshed, Date.now()).find((t) => t.id === nextTask.id);
          if (!stillDue || disposed) return;
        }

        await markTaskReminded(nextTask.id, Date.now());
        if (disposed) return;
        setActiveReminder(nextTask);

        const timerPrefs = loadFocusTimerPreferences();
        if (timerPrefs.soundEnabled) {
          playFocusTimerChime('focus', timerPrefs.soundId);
        }
      } catch {
        // Never interrupt the workspace on reminder storage errors
      } finally {
        checking = false;
      }
    };

    const initialTimerId = window.setTimeout(() => {
      void checkDue();
    }, 5_000);
    const intervalId = window.setInterval(() => {
      void checkDue();
    }, CHECK_INTERVAL_MS);
    const unsub = subscribeStudyStats(() => {
      void checkDue();
    });

    return () => {
      disposed = true;
      waitController?.abort();
      window.clearTimeout(initialTimerId);
      window.clearInterval(intervalId);
      unsub();
    };
  }, []);

  if (!activeReminder) return null;

  const handleComplete = () => {
    const id = activeReminder.id;
    setActiveReminder(null);
    void toggleStudyTask(id, true);
  };

  const handleSnooze = () => {
    const id = activeReminder.id;
    setActiveReminder(null);
    void snoozeTaskReminder(id, 10, Date.now());
  };

  const handleStartFocus = () => {
    unlockFocusTimerAudio();
    const task = activeReminder;
    setActiveReminder(null);
    startFocusForSubject({
      subjectName: task.subjectName || DEFAULT_STUDY_SUBJECT,
      notebookId: task.notebookId,
    });
  };

  return (
    <aside
      role="status"
      aria-live="polite"
      aria-label="Study reminder"
      className="fixed bottom-4 right-4 z-[65] w-[320px] max-w-[calc(100vw-2rem)] rounded-xl border border-panvas-border-default bg-panvas-bg-elevated p-3.5 text-panvas-text-primary shadow-glass-sm"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-start gap-2">
          <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-lg border border-panvas-accent-amber/35 bg-panvas-accent-amber/10 text-panvas-accent-amber">
            <Bell size={13} strokeWidth={1.75} aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <p className="text-[10px] font-semibold uppercase tracking-[0.08em] text-panvas-text-tertiary">
              Study Reminder
            </p>
            <p className="mt-0.5 text-xs font-semibold leading-snug text-panvas-text-primary break-words">
              {activeReminder.title}
            </p>
            {activeReminder.subjectName && (
              <p className="mt-0.5 text-[11px] text-panvas-text-secondary truncate">
                {activeReminder.subjectName}
              </p>
            )}
          </div>
        </div>
        <button
          type="button"
          onClick={() => setActiveReminder(null)}
          aria-label="Dismiss reminder"
          title="Dismiss"
          className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-panvas-text-tertiary hover:bg-panvas-bg-hover hover:text-panvas-text-primary focus-ring"
        >
          <X size={13} />
        </button>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={handleStartFocus}
          className="inline-flex h-7 items-center gap-1 rounded-md bg-panvas-text-primary px-2.5 text-[11px] font-medium text-panvas-bg-primary transition-opacity hover:opacity-90 active:scale-[0.97] focus-ring"
        >
          <Play size={10} className="fill-current" aria-hidden="true" />
          <span>Start Focus</span>
        </button>
        <button
          type="button"
          onClick={handleComplete}
          className="inline-flex h-7 items-center gap-1 rounded-md border border-panvas-border-default bg-panvas-bg-secondary px-2 text-[11px] font-medium text-panvas-text-primary hover:bg-panvas-bg-hover active:scale-[0.97] focus-ring"
        >
          <Check size={11} aria-hidden="true" />
          <span>Complete</span>
        </button>
        <button
          type="button"
          onClick={handleSnooze}
          className="inline-flex h-7 items-center gap-1 rounded-md border border-panvas-border-default bg-panvas-bg-secondary px-2 text-[11px] font-medium text-panvas-text-secondary hover:bg-panvas-bg-hover hover:text-panvas-text-primary active:scale-[0.97] focus-ring"
        >
          <Clock size={11} aria-hidden="true" />
          <span>Snooze 10m</span>
        </button>
      </div>
    </aside>
  );
}
