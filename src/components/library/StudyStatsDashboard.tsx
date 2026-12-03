import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Bell,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Flame,
  Pencil,
  Play,
  Plus,
  Target,
  Trash2,
  X,
} from 'lucide-react';
import { startFocusForSubject } from '@/lib/focusTimer';
import {
  aggregateFocusStats,
  buildYearlyHeatmap,
  computeBestWeekdayAndPeakWindow,
  computeDailyGoalProgress,
  computeStreaks,
  formatStudyDuration,
  formatStudyMinutes,
  shiftPeriodAnchor,
  toLocalDateKey,
  type AnalyticsPeriod,
  type PeriodBarBucket,
  type YearlyHeatmapCell,
} from '@/lib/studyStatsAnalytics';
import type {
  StudySessionRecord,
  StudyTaskPriority,
  StudyTaskRecord,
  SubjectGoalRecord,
} from '@/lib/studyStatsDb';
import {
  createStudyTask,
  DEFAULT_STUDY_SUBJECT_NAME,
  deleteStudyTask,
  deleteSubjectGoal,
  loadStudyDashboardSnapshot,
  subscribeStudyStats,
  toggleStudyTask,
  updateStudyTask,
  upsertSubjectGoal,
} from '@/services/studyStatsService';
import { useWorkspaceStore } from '@/stores/workspaceStore';

type TaskFilterTab = 'today' | 'upcoming' | 'all' | 'completed';

const PRIORITY_STYLE: Record<StudyTaskPriority, { label: string; className: string }> = {
  low: {
    label: 'Low',
    className: 'border-panvas-border-subtle bg-panvas-bg-secondary text-panvas-text-tertiary',
  },
  normal: {
    label: 'Normal',
    className: 'border-panvas-accent-blue/30 bg-panvas-accent-blue/10 text-panvas-accent-blue',
  },
  high: {
    label: 'High',
    className: 'border-panvas-accent-rose/35 bg-panvas-accent-rose/10 text-panvas-accent-rose',
  },
};

const HEATMAP_OPACITY: Record<0 | 1 | 2 | 3 | 4, string> = {
  0: 'rgb(var(--bg-secondary))',
  1: 'rgb(var(--accent-blue) / 0.24)',
  2: 'rgb(var(--accent-blue) / 0.48)',
  3: 'rgb(var(--accent-blue) / 0.72)',
  4: 'rgb(var(--accent-blue) / 0.96)',
};

function buildReminderTimestamp(dateStr: string, timeStr: string): number | null {
  const cleanTime = timeStr.trim();
  if (!cleanTime) return null;
  const match = /^(\d{2}):(\d{2})$/.exec(cleanTime);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null;
  const baseKey = /^\d{4}-\d{2}-\d{2}$/.test(dateStr.trim()) ? dateStr.trim() : toLocalDateKey();
  const [y, m, d] = baseKey.split('-').map(Number);
  return new Date(y, m - 1, d, hours, minutes, 0, 0).getTime();
}

function formatReminderClock(timestamp?: number | null): string | null {
  if (typeof timestamp !== 'number' || !Number.isFinite(timestamp)) return null;
  const d = new Date(timestamp);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function StudyStatsDashboard() {
  const notebooks = useWorkspaceStore((state) => state.notebooks);
  const activeWorkspaceId = useWorkspaceStore((state) => state.activeWorkspaceId);

  const [sessions, setSessions] = useState<StudySessionRecord[]>([]);
  const [goals, setGoals] = useState<SubjectGoalRecord[]>([]);
  const [tasks, setTasks] = useState<StudyTaskRecord[]>([]);
  const [loading, setLoading] = useState(true);

  // Analytics controls
  const [period, setPeriod] = useState<AnalyticsPeriod>('week');
  const [anchorDate, setAnchorDate] = useState<Date>(() => new Date());
  const [hoveredBucket, setHoveredBucket] = useState<PeriodBarBucket | null>(null);
  const [hoveredHeatmapCell, setHoveredHeatmapCell] = useState<YearlyHeatmapCell | null>(null);

  // Goal form state
  const [isGoalFormOpen, setIsGoalFormOpen] = useState(false);
  const [editingGoalId, setEditingGoalId] = useState<string | null>(null);
  const [goalNotebookId, setGoalNotebookId] = useState<string>('');
  const [goalSubjectInput, setGoalSubjectInput] = useState('');
  const [goalTargetInput, setGoalTargetInput] = useState('60');
  const [goalError, setGoalError] = useState<string | null>(null);

  // Task form & filter state
  const [taskFilter, setTaskFilter] = useState<TaskFilterTab>('today');
  const [editingTaskId, setEditingTaskId] = useState<string | null>(null);
  const [taskTitleInput, setTaskTitleInput] = useState('');
  const [taskSubjectInput, setTaskSubjectInput] = useState('');
  const [taskPriority, setTaskPriority] = useState<StudyTaskPriority>('normal');
  const [taskDueDate, setTaskDueDate] = useState<string>(() => toLocalDateKey());
  const [taskReminderTime, setTaskReminderTime] = useState('');
  const [taskError, setTaskError] = useState<string | null>(null);

  const reload = useCallback(() => {
    void loadStudyDashboardSnapshot()
      .then((snap) => {
        setSessions(snap.sessions);
        setGoals(snap.subjectGoals);
        setTasks(snap.studyTasks);
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    reload();
    return subscribeStudyStats(reload);
  }, [reload]);

  const workspaceNotebooks = useMemo(
    () =>
      notebooks
        .filter((nb) => !nb.deletedAt && (!activeWorkspaceId || nb.workspaceId === activeWorkspaceId))
        .sort((a, b) => a.name.localeCompare(b.name)),
    [notebooks, activeWorkspaceId],
  );

  const knownSubjects = useMemo(() => {
    const map = new Map<string, { subjectName: string; notebookId?: string }>();
    for (const nb of workspaceNotebooks) {
      map.set(nb.name.trim().toLocaleLowerCase(), { subjectName: nb.name.trim(), notebookId: nb.id });
    }
    for (const goal of goals) {
      const key = goal.subjectName.trim().toLocaleLowerCase();
      if (!map.has(key)) map.set(key, { subjectName: goal.subjectName.trim(), notebookId: goal.notebookId });
    }
    return [...map.values()];
  }, [workspaceNotebooks, goals]);

  const todayDateKey = toLocalDateKey();

  const stats = useMemo(
    () => aggregateFocusStats(sessions, period, anchorDate),
    [sessions, period, anchorDate],
  );
  const streaks = useMemo(() => computeStreaks(sessions, todayDateKey), [sessions, todayDateKey]);
  const patterns = useMemo(() => computeBestWeekdayAndPeakWindow(sessions), [sessions]);
  const heatmapCells = useMemo(() => buildYearlyHeatmap(sessions, todayDateKey), [sessions, todayDateKey]);
  const dailyGoals = useMemo(
    () => computeDailyGoalProgress(goals, sessions, todayDateKey),
    [goals, sessions, todayDateKey],
  );

  const filteredTasks = useMemo(() => {
    return tasks.filter((task) => {
      if (taskFilter === 'completed') return task.completed;
      if (taskFilter === 'all') return !task.completed;
      if (taskFilter === 'upcoming') return !task.completed && Boolean(task.dueDate && task.dueDate > todayDateKey);
      // 'today': due today, overdue, or undated pending tasks
      return !task.completed && (!task.dueDate || task.dueDate <= todayDateKey);
    });
  }, [tasks, taskFilter, todayDateKey]);

  const taskCounts = useMemo(() => {
    let today = 0;
    let upcoming = 0;
    let all = 0;
    let completed = 0;
    for (const t of tasks) {
      if (t.completed) {
        completed += 1;
      } else {
        all += 1;
        if (t.dueDate && t.dueDate > todayDateKey) upcoming += 1;
        else today += 1;
      }
    }
    return { today, upcoming, all, completed };
  }, [tasks, todayDateKey]);

  // Reset goal form helper
  const resetGoalForm = () => {
    setEditingGoalId(null);
    setGoalNotebookId('');
    setGoalSubjectInput('');
    setGoalTargetInput('60');
    setGoalError(null);
    setIsGoalFormOpen(false);
  };

  const handleSaveGoal = async (event: React.FormEvent) => {
    event.preventDefault();
    setGoalError(null);
    const chosenNotebook = workspaceNotebooks.find((n) => n.id === goalNotebookId);
    const subjectName = (goalSubjectInput.trim() || chosenNotebook?.name.trim() || '');
    const targetMinutes = Number.parseInt(goalTargetInput, 10);
    if (!subjectName) {
      setGoalError('Pick a notebook or enter a subject name.');
      return;
    }
    if (!Number.isFinite(targetMinutes) || targetMinutes < 1) {
      setGoalError('Daily target must be at least 1 minute.');
      return;
    }
    try {
      await upsertSubjectGoal({
        id: editingGoalId ?? undefined,
        subjectName,
        notebookId: chosenNotebook?.id,
        dailyTargetMinutes: targetMinutes,
      });
      resetGoalForm();
    } catch (err) {
      setGoalError(err instanceof Error ? err.message : 'Could not save goal.');
    }
  };

  const startEditingGoal = (goal: SubjectGoalRecord) => {
    setEditingGoalId(goal.id);
    setGoalNotebookId(goal.notebookId ?? '');
    setGoalSubjectInput(goal.subjectName);
    setGoalTargetInput(String(goal.dailyTargetMinutes));
    setGoalError(null);
    setIsGoalFormOpen(true);
  };

  const resetTaskForm = () => {
    setEditingTaskId(null);
    setTaskTitleInput('');
    setTaskSubjectInput('');
    setTaskPriority('normal');
    setTaskDueDate(todayDateKey);
    setTaskReminderTime('');
    setTaskError(null);
  };

  const handleSaveTask = async (event: React.FormEvent) => {
    event.preventDefault();
    setTaskError(null);
    const title = taskTitleInput.trim();
    if (!title) {
      setTaskError('Enter a study task title.');
      return;
    }
    const cleanSubject = taskSubjectInput.trim();
    const matchedNotebook = workspaceNotebooks.find(
      (n) => n.name.trim().toLocaleLowerCase() === cleanSubject.toLocaleLowerCase(),
    );
    const reminderAt = buildReminderTimestamp(taskDueDate, taskReminderTime);
    try {
      if (editingTaskId) {
        await updateStudyTask(editingTaskId, {
          title,
          subjectName: cleanSubject || null,
          notebookId: matchedNotebook?.id ?? null,
          priority: taskPriority,
          dueDate: taskDueDate || null,
          reminderAt,
        });
      } else {
        await createStudyTask({
          title,
          subjectName: cleanSubject || undefined,
          notebookId: matchedNotebook?.id,
          priority: taskPriority,
          dueDate: taskDueDate || undefined,
          reminderAt,
        });
      }
      resetTaskForm();
    } catch (err) {
      setTaskError(err instanceof Error ? err.message : 'Could not save task.');
    }
  };

  const startEditingTask = (task: StudyTaskRecord) => {
    setEditingTaskId(task.id);
    setTaskTitleInput(task.title);
    setTaskSubjectInput(task.subjectName ?? '');
    setTaskPriority(task.priority);
    setTaskDueDate(task.dueDate ?? todayDateKey);
    setTaskReminderTime(formatReminderClock(task.reminderAt) ?? '');
    setTaskError(null);
  };

  const maxBucketSec = useMemo(() => {
    let peak = 0;
    for (const b of stats.buckets) {
      if (b.focusSec > peak) peak = b.focusSec;
      if (b.breakSec > peak) peak = b.breakSec;
    }
    return Math.max(peak, 60);
  }, [stats.buckets]);

  const maxWeekdaySec = useMemo(() => {
    let peak = 0;
    for (const w of patterns.weekdayStats) {
      if (w.avgFocusSec > peak) peak = w.avgFocusSec;
      if (w.avgBreakSec > peak) peak = w.avgBreakSec;
    }
    return Math.max(peak, 60);
  }, [patterns.weekdayStats]);

  const maxWindowSec = useMemo(() => {
    let peak = 0;
    for (const w of patterns.windows) {
      if (w.focusSec > peak) peak = w.focusSec;
      if (w.breakSec > peak) peak = w.breakSec;
    }
    return Math.max(peak, 60);
  }, [patterns.windows]);

  const chartSvgWidth = 640;
  const chartSvgHeight = 196;
  const chartPadLeft = 36;
  const chartPadRight = 10;
  const chartPadTop = 14;
  const chartPadBottom = 26;
  const plotW = chartSvgWidth - chartPadLeft - chartPadRight;
  const plotH = chartSvgHeight - chartPadTop - chartPadBottom;
  const slotW = plotW / Math.max(1, stats.buckets.length);

  return (
    <div className="mt-4 space-y-5 pb-10">
      {/* ================================================================
          SECTION A — Focus & Break Analytics
         ================================================================ */}
      <section aria-label="Focus and break analytics" className="space-y-3.5">
        {/* Period Switcher + Date Range Navigator */}
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div
            role="group"
            aria-label="Analytics period"
            className="inline-flex items-center gap-0.5 rounded-lg border border-panvas-border-subtle bg-panvas-bg-secondary p-0.5"
          >
            {(['week', 'month', 'year'] as const).map((p) => {
              const active = period === p;
              return (
                <button
                  key={p}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    setPeriod(p);
                    setHoveredBucket(null);
                  }}
                  className={`rounded-md px-3 py-1 text-xs font-medium capitalize transition-colors active:scale-[0.97] motion-reduce:active:scale-100 focus-ring ${
                    active
                      ? 'bg-panvas-bg-elevated text-panvas-text-primary shadow-sm'
                      : 'text-panvas-text-secondary hover:text-panvas-text-primary'
                  }`}
                >
                  {p}
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setAnchorDate((cur) => shiftPeriodAnchor(cur, period, -1))}
              aria-label={`Previous ${period}`}
              className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-panvas-border-subtle bg-panvas-bg-elevated text-panvas-text-secondary transition-colors hover:bg-panvas-bg-hover hover:text-panvas-text-primary active:scale-[0.97] focus-ring"
            >
              <ChevronLeft size={14} />
            </button>
            <button
              type="button"
              onClick={() => setAnchorDate(new Date())}
              className="h-7 rounded-md border border-panvas-border-subtle bg-panvas-bg-elevated px-2.5 text-xs font-medium text-panvas-text-primary transition-colors hover:bg-panvas-bg-hover active:scale-[0.97] focus-ring"
              title="Jump to current period"
            >
              {stats.rangeLabel}
            </button>
            <button
              type="button"
              onClick={() => setAnchorDate((cur) => shiftPeriodAnchor(cur, period, 1))}
              aria-label={`Next ${period}`}
              className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-panvas-border-subtle bg-panvas-bg-elevated text-panvas-text-secondary transition-colors hover:bg-panvas-bg-hover hover:text-panvas-text-primary active:scale-[0.97] focus-ring"
            >
              <ChevronRight size={14} />
            </button>
          </div>
        </div>

        {/* KPI Strip (4 compact cards) */}
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <div className="rounded-xl border border-panvas-border-subtle bg-panvas-bg-elevated p-3.5 shadow-sm">
            <div className="flex items-center justify-between text-[11px] font-medium text-panvas-text-tertiary">
              <span>Total Focus</span>
              <span className="h-2 w-2 rounded-full bg-panvas-accent-blue" aria-hidden="true" />
            </div>
            <div className="mt-1.5 font-mono text-xl font-semibold tracking-tight tabular-nums text-panvas-text-primary">
              {formatStudyDuration(stats.totalFocusSec)}
            </div>
            <p className="mt-0.5 text-[11px] text-panvas-text-tertiary">
              {stats.focusSessions} focus {stats.focusSessions === 1 ? 'session' : 'sessions'}
            </p>
          </div>

          <div className="rounded-xl border border-panvas-border-subtle bg-panvas-bg-elevated p-3.5 shadow-sm">
            <div className="flex items-center justify-between text-[11px] font-medium text-panvas-text-tertiary">
              <span>Break &amp; Ratio</span>
              <span className="h-2 w-2 rounded-full bg-panvas-accent-emerald" aria-hidden="true" />
            </div>
            <div className="mt-1.5 font-mono text-xl font-semibold tracking-tight tabular-nums text-panvas-text-primary">
              {formatStudyDuration(stats.totalBreakSec)}
            </div>
            <p className="mt-0.5 text-[11px] tabular-nums text-panvas-text-tertiary">
              {stats.totalFocusSec + stats.totalBreakSec > 0
                ? `${stats.focusRatioPct}% focus · ${100 - stats.focusRatioPct}% break`
                : 'No ratio yet'}
            </p>
          </div>

          <div className="rounded-xl border border-panvas-border-subtle bg-panvas-bg-elevated p-3.5 shadow-sm">
            <div className="flex items-center justify-between text-[11px] font-medium text-panvas-text-tertiary">
              <span>Sessions</span>
              <Clock size={13} className="text-panvas-text-tertiary" aria-hidden="true" />
            </div>
            <div className="mt-1.5 font-mono text-xl font-semibold tracking-tight tabular-nums text-panvas-text-primary">
              {stats.totalSessions}
            </div>
            <p className="mt-0.5 text-[11px] tabular-nums text-panvas-text-tertiary">
              {stats.focusSessions} focus · {stats.breakSessions} break
            </p>
          </div>

          <div className="rounded-xl border border-panvas-border-subtle bg-panvas-bg-elevated p-3.5 shadow-sm">
            <div className="flex items-center justify-between text-[11px] font-medium text-panvas-text-tertiary">
              <span>Study Streak</span>
              <Flame size={13} className="text-panvas-accent-amber" aria-hidden="true" />
            </div>
            <div className="mt-1.5 font-mono text-xl font-semibold tracking-tight tabular-nums text-panvas-text-primary">
              {streaks.currentStreakDays} {streaks.currentStreakDays === 1 ? 'day' : 'days'}
            </div>
            <p className="mt-0.5 text-[11px] tabular-nums text-panvas-text-tertiary">
              Longest: {streaks.longestStreakDays} {streaks.longestStreakDays === 1 ? 'day' : 'days'}
            </p>
          </div>
        </div>

        {/* Focus vs. Break Activity Chart (Pure SVG) */}
        <div className="rounded-xl border border-panvas-border-subtle bg-panvas-bg-elevated p-4 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-panvas-text-primary">Focus vs. Break Activity</h2>
              <p className="text-[11px] text-panvas-text-tertiary">
                {hoveredBucket
                  ? `${hoveredBucket.fullLabel} · Focus ${formatStudyDuration(hoveredBucket.focusSec)} · Break ${formatStudyDuration(hoveredBucket.breakSec)} (${hoveredBucket.focusSessions + hoveredBucket.breakSessions} sessions)`
                  : 'Hover or focus a column to inspect exact Focus and Break totals.'}
              </p>
            </div>
            <div className="flex items-center gap-3 text-[11px] text-panvas-text-secondary">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-sm bg-panvas-accent-blue" aria-hidden="true" />
                Focus
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-sm bg-panvas-accent-emerald" aria-hidden="true" />
                Break
              </span>
            </div>
          </div>

          {stats.totalSessions === 0 && !loading ? (
            <div className="mt-4 flex flex-col items-center justify-center rounded-lg border border-dashed border-panvas-border-subtle bg-panvas-bg-secondary/40 px-4 py-8 text-center">
              <p className="text-xs font-medium text-panvas-text-primary">No sessions recorded in this {period}</p>
              <p className="mt-1 max-w-sm text-[11px] text-panvas-text-tertiary">
                Start the Focus Timer in the top bar or launch Focus from a subject goal below. Sessions log automatically.
              </p>
            </div>
          ) : (
            <div className="mt-3 w-full overflow-x-auto">
              <svg
                viewBox={`0 0 ${chartSvgWidth} ${chartSvgHeight}`}
                role="img"
                aria-label={`Focus vs. Break activity chart for ${stats.rangeLabel}`}
                className="h-[196px] w-full min-w-[360px]"
              >
                {[0, 0.5, 1].map((frac) => {
                  const y = chartPadTop + plotH * (1 - frac);
                  const valLabel = formatStudyDuration(Math.round(maxBucketSec * frac));
                  return (
                    <g key={frac}>
                      <line
                        x1={chartPadLeft}
                        x2={chartSvgWidth - chartPadRight}
                        y1={y}
                        y2={y}
                        stroke="rgb(var(--border-subtle))"
                        strokeDasharray={frac === 0 ? undefined : '2 3'}
                        strokeWidth={1}
                      />
                      <text
                        x={chartPadLeft - 6}
                        y={y + 3}
                        textAnchor="end"
                        fill="rgb(var(--text-tertiary))"
                        fontSize="9.5"
                      >
                        {valLabel}
                      </text>
                    </g>
                  );
                })}

                {stats.buckets.map((bucket, idx) => {
                  const x = chartPadLeft + idx * slotW;
                  const barGap = period === 'month' ? 1 : 3;
                  const maxPairW = Math.min(period === 'week' ? 36 : period === 'year' ? 28 : 14, slotW * 0.72);
                  const singleBarW = Math.max(2, (maxPairW - barGap) / 2);
                  const pairStart = x + (slotW - (singleBarW * 2 + barGap)) / 2;
                  const focusH = bucket.focusSec > 0 ? Math.max(3, (bucket.focusSec / maxBucketSec) * plotH) : 0;
                  const breakH = bucket.breakSec > 0 ? Math.max(3, (bucket.breakSec / maxBucketSec) * plotH) : 0;
                  const isHovered = hoveredBucket?.key === bucket.key;
                  const showLabel = period !== 'month' || idx === 0 || idx === stats.buckets.length - 1 || (idx + 1) % 5 === 0;

                  return (
                    <g
                      key={bucket.key}
                      tabIndex={0}
                      role="button"
                      aria-label={`${bucket.fullLabel}: Focus ${formatStudyDuration(bucket.focusSec)}, Break ${formatStudyDuration(bucket.breakSec)}`}
                      onMouseEnter={() => setHoveredBucket(bucket)}
                      onMouseLeave={() => setHoveredBucket((cur) => (cur?.key === bucket.key ? null : cur))}
                      onFocus={() => setHoveredBucket(bucket)}
                      onBlur={() => setHoveredBucket((cur) => (cur?.key === bucket.key ? null : cur))}
                      className="cursor-pointer focus:outline-none"
                    >
                      <rect
                        x={x + 1}
                        y={chartPadTop}
                        width={Math.max(2, slotW - 2)}
                        height={plotH}
                        rx={4}
                        fill={isHovered ? 'rgb(var(--bg-hover) / 0.55)' : 'transparent'}
                      />
                      {focusH > 0 && (
                        <rect
                          x={pairStart}
                          y={chartPadTop + plotH - focusH}
                          width={singleBarW}
                          height={focusH}
                          rx={Math.min(3, singleBarW / 2)}
                          fill="rgb(var(--accent-blue))"
                        />
                      )}
                      {breakH > 0 && (
                        <rect
                          x={pairStart + singleBarW + barGap}
                          y={chartPadTop + plotH - breakH}
                          width={singleBarW}
                          height={breakH}
                          rx={Math.min(3, singleBarW / 2)}
                          fill="rgb(var(--accent-emerald))"
                        />
                      )}
                      {showLabel && (
                        <text
                          x={x + slotW / 2}
                          y={chartSvgHeight - 8}
                          textAnchor="middle"
                          fill={isHovered ? 'rgb(var(--text-primary))' : 'rgb(var(--text-tertiary))'}
                          fontWeight={isHovered ? 600 : 400}
                          fontSize="10"
                        >
                          {bucket.label}
                        </text>
                      )}
                    </g>
                  );
                })}
              </svg>
            </div>
          )}
        </div>

        {/* Patterns & Peak Productivity (3-column card row) */}
        <div className="grid grid-cols-1 gap-3.5 lg:grid-cols-3">
          {/* Best Day of Week */}
          <div className="rounded-xl border border-panvas-border-subtle bg-panvas-bg-elevated p-4 shadow-sm">
            <h3 className="text-xs font-semibold uppercase tracking-[0.06em] text-panvas-text-tertiary">
              Best Day of the Week
            </h3>
            <p className="mt-1 text-sm font-semibold text-panvas-text-primary">
              {patterns.bestWeekday
                ? `${patterns.bestWeekday.fullLabel} · avg ${formatStudyDuration(patterns.bestWeekday.avgFocusSec)}`
                : 'No weekday pattern yet'}
            </p>
            <div className="mt-3 space-y-2">
              {patterns.weekdayStats.map((day) => {
                const focusW = day.avgFocusSec > 0 ? Math.max(4, Math.round((day.avgFocusSec / maxWeekdaySec) * 100)) : 0;
                const breakW = day.avgBreakSec > 0 ? Math.max(4, Math.round((day.avgBreakSec / maxWeekdaySec) * 100)) : 0;
                const isBest = patterns.bestWeekday?.dayOfWeek === day.dayOfWeek;
                return (
                  <div key={day.dayOfWeek} className="grid grid-cols-[28px_1fr_44px] items-center gap-2 text-[11px]">
                    <span className={isBest ? 'font-semibold text-panvas-accent-blue' : 'text-panvas-text-secondary'}>
                      {day.shortLabel}
                    </span>
                    <div className="space-y-0.5">
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-panvas-bg-secondary">
                        <div className="h-full rounded-full bg-panvas-accent-blue" style={{ width: `${focusW}%` }} />
                      </div>
                      <div className="h-1 w-full overflow-hidden rounded-full bg-panvas-bg-secondary/70">
                        <div className="h-full rounded-full bg-panvas-accent-emerald/85" style={{ width: `${breakW}%` }} />
                      </div>
                    </div>
                    <span className="text-right font-mono text-[10px] tabular-nums text-panvas-text-tertiary">
                      {formatStudyDuration(day.avgFocusSec)}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Peak Study Window */}
          <div className="rounded-xl border border-panvas-border-subtle bg-panvas-bg-elevated p-4 shadow-sm">
            <h3 className="text-xs font-semibold uppercase tracking-[0.06em] text-panvas-text-tertiary">
              Peak Study Window
            </h3>
            <p className="mt-1 text-sm font-semibold text-panvas-text-primary">
              {patterns.peakFocusWindow
                ? `Focus peaks in ${patterns.peakFocusWindow.label} (${patterns.peakFocusWindow.rangeLabel})`
                : 'Log sessions to see peak hours'}
            </p>
            {patterns.peakBreakWindow && (
              <p className="mt-0.5 text-[11px] text-panvas-text-tertiary">
                Most breaks taken in {patterns.peakBreakWindow.label} ({patterns.peakBreakWindow.rangeLabel})
              </p>
            )}
            <div className="mt-3 space-y-2.5">
              {patterns.windows.map((win) => {
                const focusPct = win.focusSec > 0 ? Math.max(4, Math.round((win.focusSec / maxWindowSec) * 100)) : 0;
                const breakPct = win.breakSec > 0 ? Math.max(4, Math.round((win.breakSec / maxWindowSec) * 100)) : 0;
                const isPeak = patterns.peakFocusWindow?.id === win.id;
                return (
                  <div key={win.id} className="space-y-1">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className={isPeak ? 'font-semibold text-panvas-text-primary' : 'text-panvas-text-secondary'}>
                        {win.label} <span className="text-panvas-text-tertiary">({win.rangeLabel})</span>
                      </span>
                      <span className="font-mono text-[10px] tabular-nums text-panvas-text-tertiary">
                        {formatStudyDuration(win.focusSec)} / {formatStudyDuration(win.breakSec)}
                      </span>
                    </div>
                    <div className="grid grid-cols-1 gap-0.5">
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-panvas-bg-secondary">
                        <div className="h-full rounded-full bg-panvas-accent-blue" style={{ width: `${focusPct}%` }} />
                      </div>
                      <div className="h-1 w-full overflow-hidden rounded-full bg-panvas-bg-secondary/70">
                        <div className="h-full rounded-full bg-panvas-accent-emerald/85" style={{ width: `${breakPct}%` }} />
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Subject Breakdown */}
          <div className="rounded-xl border border-panvas-border-subtle bg-panvas-bg-elevated p-4 shadow-sm">
            <h3 className="text-xs font-semibold uppercase tracking-[0.06em] text-panvas-text-tertiary">
              Subject Breakdown
            </h3>
            <p className="mt-1 text-sm font-semibold text-panvas-text-primary">
              {stats.subjectBreakdown.length > 0
                ? `${stats.subjectBreakdown.length} active ${stats.subjectBreakdown.length === 1 ? 'subject' : 'subjects'}`
                : 'No subjects logged in period'}
            </p>
            <div className="mt-3 space-y-2.5">
              {stats.subjectBreakdown.length === 0 ? (
                <p className="text-[11px] leading-relaxed text-panvas-text-tertiary">
                  Sessions tag automatically to your active notebook or any subject chosen in the Focus Timer.
                </p>
              ) : (
                stats.subjectBreakdown.slice(0, 6).map((item) => (
                  <div key={item.subjectName} className="space-y-1">
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="truncate font-medium text-panvas-text-primary">{item.subjectName}</span>
                      <span className="shrink-0 font-mono text-[10px] tabular-nums text-panvas-text-tertiary">
                        {formatStudyDuration(item.focusSec)} · {item.sharePct}%
                      </span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-panvas-bg-secondary">
                      <div
                        className="h-full rounded-full bg-panvas-accent-blue"
                        style={{ width: `${Math.max(4, item.sharePct)}%` }}
                      />
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>

        {/* Yearly Consistency Heatmap */}
        <div className="rounded-xl border border-panvas-border-subtle bg-panvas-bg-elevated p-4 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-[0.06em] text-panvas-text-tertiary">
                Yearly Consistency
              </h3>
              <p className="mt-0.5 text-[11px] text-panvas-text-secondary">
                {hoveredHeatmapCell
                  ? `${hoveredHeatmapCell.label} · ${formatStudyDuration(hoveredHeatmapCell.focusSec)} focus · ${formatStudyDuration(hoveredHeatmapCell.breakSec)} break`
                  : `${streaks.activeDaysCount} active study ${streaks.activeDaysCount === 1 ? 'day' : 'days'} recorded`}
              </p>
            </div>
            <div className="flex items-center gap-1 text-[10px] text-panvas-text-tertiary">
              <span>Less</span>
              {([0, 1, 2, 3, 4] as const).map((lvl) => (
                <span
                  key={lvl}
                  className="inline-block h-2.5 w-2.5 rounded-[2px] border border-panvas-border-subtle/50"
                  style={{ backgroundColor: HEATMAP_OPACITY[lvl] }}
                  aria-hidden="true"
                />
              ))}
              <span>More</span>
            </div>
          </div>

          <div className="mt-3 overflow-x-auto pb-1">
            <div
              className="grid grid-flow-col grid-rows-7 gap-[3px]"
              style={{ width: 'max-content', minWidth: '100%' }}
              role="grid"
              aria-label="52-week study consistency heatmap"
            >
              {heatmapCells.map((cell) => (
                <button
                  key={cell.dateKey}
                  type="button"
                  title={`${cell.label} · ${formatStudyDuration(cell.focusSec)} focus · ${formatStudyDuration(cell.breakSec)} break`}
                  aria-label={`${cell.label}: ${formatStudyDuration(cell.focusSec)} focus, ${formatStudyDuration(cell.breakSec)} break`}
                  onMouseEnter={() => setHoveredHeatmapCell(cell)}
                  onMouseLeave={() => setHoveredHeatmapCell((cur) => (cur?.dateKey === cell.dateKey ? null : cur))}
                  onFocus={() => setHoveredHeatmapCell(cell)}
                  onBlur={() => setHoveredHeatmapCell((cur) => (cur?.dateKey === cell.dateKey ? null : cur))}
                  className="h-[11px] w-[11px] rounded-[2px] border border-panvas-border-subtle/40 transition-transform hover:scale-125 focus-ring"
                  style={{ backgroundColor: HEATMAP_OPACITY[cell.intensity] }}
                />
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* ================================================================
          SECTION B & C — Daily Subject Goals + Study To-Do & Reminders
         ================================================================ */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        {/* SECTION B — Daily Subject Goals ("What's Left Today") */}
        <section
          aria-label="Daily subject goals"
          className="rounded-xl border border-panvas-border-subtle bg-panvas-bg-elevated p-4 shadow-sm"
        >
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <div className="flex items-center gap-1.5">
                <Target size={14} className="text-panvas-accent-blue" aria-hidden="true" />
                <h2 className="text-sm font-semibold text-panvas-text-primary">Daily Subject Goals</h2>
              </div>
              <p className="mt-0.5 text-[11px] tabular-nums text-panvas-text-secondary">
                {dailyGoals.items.length > 0
                  ? `${formatStudyMinutes(dailyGoals.totalCompletedMinutes)} / ${formatStudyMinutes(dailyGoals.totalTargetMinutes)} completed · ${dailyGoals.totalRemainingMinutes > 0 ? `${formatStudyMinutes(dailyGoals.totalRemainingMinutes)} left today` : 'All goals met today'}`
                  : 'Set a daily target per subject to see exactly what is left today.'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                if (isGoalFormOpen) resetGoalForm();
                else setIsGoalFormOpen(true);
              }}
              className="inline-flex h-7 items-center gap-1 rounded-lg border border-panvas-border-default bg-panvas-bg-secondary px-2.5 text-xs font-medium text-panvas-text-primary transition-colors hover:bg-panvas-bg-hover active:scale-[0.97] focus-ring"
            >
              {isGoalFormOpen ? <X size={13} /> : <Plus size={13} />}
              <span>{isGoalFormOpen ? 'Cancel' : 'Add Goal'}</span>
            </button>
          </div>

          {isGoalFormOpen && (
            <form
              onSubmit={(e) => void handleSaveGoal(e)}
              className="mt-3 space-y-2.5 rounded-lg border border-panvas-border-subtle bg-panvas-bg-secondary/60 p-3"
            >
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <div className="flex flex-col gap-1">
                  <label htmlFor="study-goal-notebook" className="text-[10px] font-medium text-panvas-text-tertiary">
                    Pick Notebook (optional)
                  </label>
                  <select
                    id="study-goal-notebook"
                    value={goalNotebookId}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      setGoalNotebookId(nextId);
                      const nb = workspaceNotebooks.find((n) => n.id === nextId);
                      if (nb) setGoalSubjectInput(nb.name);
                    }}
                    className="h-8 rounded-md border border-panvas-border-default bg-panvas-bg-elevated px-2 text-xs text-panvas-text-primary focus-ring"
                  >
                    <option value="">Custom subject…</option>
                    {workspaceNotebooks.map((nb) => (
                      <option key={nb.id} value={nb.id}>
                        {nb.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="flex flex-col gap-1">
                  <label htmlFor="study-goal-subject" className="text-[10px] font-medium text-panvas-text-tertiary">
                    Subject Name
                  </label>
                  <input
                    id="study-goal-subject"
                    type="text"
                    value={goalSubjectInput}
                    onChange={(e) => setGoalSubjectInput(e.target.value)}
                    placeholder="e.g. Digital Image Processing"
                    className="h-8 rounded-md border border-panvas-border-default bg-panvas-bg-elevated px-2.5 text-xs text-panvas-text-primary placeholder:text-panvas-text-tertiary focus-ring"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-end justify-between gap-2">
                <div className="flex flex-col gap-1">
                  <label htmlFor="study-goal-target" className="text-[10px] font-medium text-panvas-text-tertiary">
                    Daily Target (min)
                  </label>
                  <input
                    id="study-goal-target"
                    type="number"
                    inputMode="numeric"
                    min={1}
                    value={goalTargetInput}
                    onChange={(e) => setGoalTargetInput(e.target.value)}
                    className="h-8 w-28 rounded-md border border-panvas-border-default bg-panvas-bg-elevated px-2.5 text-xs tabular-nums text-panvas-text-primary focus-ring"
                  />
                </div>

                <button
                  type="submit"
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-panvas-text-primary px-3 text-xs font-medium text-panvas-bg-primary transition-opacity hover:opacity-90 active:scale-[0.97] focus-ring"
                >
                  <Check size={13} />
                  <span>{editingGoalId ? 'Save Goal' : 'Create Goal'}</span>
                </button>
              </div>
              {goalError && <p className="text-[11px] text-panvas-accent-rose">{goalError}</p>}
            </form>
          )}

          <div className="mt-3 space-y-2.5">
            {dailyGoals.items.length === 0 ? (
              <div className="rounded-lg border border-dashed border-panvas-border-subtle bg-panvas-bg-secondary/35 px-4 py-6 text-center">
                <p className="text-xs font-medium text-panvas-text-primary">No daily subject goals yet</p>
                <p className="mt-1 text-[11px] text-panvas-text-tertiary">
                  Add a notebook or subject target to track remaining study minutes every day.
                </p>
              </div>
            ) : (
              dailyGoals.items.map((item) => (
                <div
                  key={item.goal.id}
                  className="rounded-lg border border-panvas-border-subtle bg-panvas-bg-secondary/45 p-3 transition-colors hover:border-panvas-border-default"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate text-xs font-semibold text-panvas-text-primary">
                          {item.goal.subjectName}
                        </span>
                        <span className="font-mono text-[10px] tabular-nums text-panvas-text-tertiary">
                          {formatStudyMinutes(item.targetMinutes)}/day
                        </span>
                      </div>
                      <div className="mt-1 flex items-center gap-2 text-[11px] tabular-nums">
                        <span className="text-panvas-text-secondary">
                          {formatStudyMinutes(item.loggedMinutes)} logged today
                        </span>
                        <span aria-hidden="true" className="text-panvas-text-tertiary">·</span>
                        {item.isMet ? (
                          <span className="inline-flex items-center gap-1 font-medium text-panvas-accent-emerald">
                            <CheckCircle2 size={11} aria-hidden="true" />
                            Goal met
                          </span>
                        ) : (
                          <span className="font-medium text-panvas-accent-blue">
                            {formatStudyMinutes(item.remainingMinutes)} left
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() =>
                          startFocusForSubject({
                            subjectName: item.goal.subjectName,
                            notebookId: item.goal.notebookId,
                          })
                        }
                        className="inline-flex h-7 items-center gap-1 rounded-md border border-panvas-accent-blue/35 bg-panvas-accent-blue/10 px-2 text-[11px] font-medium text-panvas-accent-blue transition-colors hover:bg-panvas-accent-blue/20 active:scale-[0.97] focus-ring"
                      >
                        <Play size={10} className="fill-current" aria-hidden="true" />
                        <span>Start Focus</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => startEditingGoal(item.goal)}
                        aria-label={`Edit goal ${item.goal.subjectName}`}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-md text-panvas-text-tertiary hover:bg-panvas-bg-hover hover:text-panvas-text-primary focus-ring"
                      >
                        <Pencil size={12} />
                      </button>
                      <button
                        type="button"
                        onClick={() => void deleteSubjectGoal(item.goal.id)}
                        aria-label={`Delete goal ${item.goal.subjectName}`}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-md text-panvas-text-tertiary hover:bg-panvas-bg-hover hover:text-panvas-accent-rose focus-ring"
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  </div>

                  <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-panvas-bg-secondary">
                    <div
                      className={`h-full rounded-full transition-[width] duration-300 motion-reduce:transition-none ${
                        item.isMet ? 'bg-panvas-accent-emerald' : 'bg-panvas-accent-blue'
                      }`}
                      style={{ width: `${item.progressPct}%` }}
                    />
                  </div>
                </div>
              ))
            )}
          </div>
        </section>

        {/* SECTION C — Study To-Do List & Non-Intrusive Reminders */}
        <section
          aria-label="Study to-do list and reminders"
          className="rounded-xl border border-panvas-border-subtle bg-panvas-bg-elevated p-4 shadow-sm"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="flex items-center gap-1.5">
                <Bell size={14} className="text-panvas-accent-emerald" aria-hidden="true" />
                <h2 className="text-sm font-semibold text-panvas-text-primary">Study To-Dos &amp; Reminders</h2>
              </div>
              <p className="mt-0.5 text-[11px] text-panvas-text-secondary">
                Plan what to study next. Reminders wait until you pause drawing.
              </p>
            </div>
          </div>

          {/* Quick-Add / Edit Form */}
          <form
            onSubmit={(e) => void handleSaveTask(e)}
            className="mt-3 space-y-2 rounded-lg border border-panvas-border-subtle bg-panvas-bg-secondary/60 p-3"
          >
            <div className="flex gap-2">
              <input
                type="text"
                aria-label="Study task title"
                value={taskTitleInput}
                onChange={(e) => setTaskTitleInput(e.target.value)}
                placeholder="What do you want to study next?"
                className="h-8 min-w-0 flex-1 rounded-md border border-panvas-border-default bg-panvas-bg-elevated px-2.5 text-xs text-panvas-text-primary placeholder:text-panvas-text-tertiary focus-ring"
              />
              <button
                type="submit"
                className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg bg-panvas-text-primary px-3 text-xs font-medium text-panvas-bg-primary transition-opacity hover:opacity-90 active:scale-[0.97] focus-ring"
              >
                {editingTaskId ? <Check size={13} /> : <Plus size={13} />}
                <span>{editingTaskId ? 'Save' : 'Add'}</span>
              </button>
              {editingTaskId && (
                <button
                  type="button"
                  onClick={resetTaskForm}
                  aria-label="Cancel editing task"
                  className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-panvas-border-default bg-panvas-bg-elevated text-panvas-text-secondary hover:bg-panvas-bg-hover focus-ring"
                >
                  <X size={13} />
                </button>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <div className="flex flex-col gap-0.5">
                <label htmlFor="study-task-subject" className="text-[10px] text-panvas-text-tertiary">
                  Subject
                </label>
                <input
                  id="study-task-subject"
                  list="study-known-subjects"
                  value={taskSubjectInput}
                  onChange={(e) => setTaskSubjectInput(e.target.value)}
                  placeholder="Optional tag"
                  className="h-7 rounded-md border border-panvas-border-default bg-panvas-bg-elevated px-2 text-[11px] text-panvas-text-primary placeholder:text-panvas-text-tertiary focus-ring"
                />
                <datalist id="study-known-subjects">
                  {knownSubjects.map((opt) => (
                    <option key={opt.subjectName} value={opt.subjectName} />
                  ))}
                </datalist>
              </div>

              <div className="flex flex-col gap-0.5">
                <label htmlFor="study-task-priority" className="text-[10px] text-panvas-text-tertiary">
                  Priority
                </label>
                <select
                  id="study-task-priority"
                  value={taskPriority}
                  onChange={(e) => setTaskPriority(e.target.value as StudyTaskPriority)}
                  className="h-7 rounded-md border border-panvas-border-default bg-panvas-bg-elevated px-1.5 text-[11px] text-panvas-text-primary focus-ring"
                >
                  <option value="low">Low</option>
                  <option value="normal">Normal</option>
                  <option value="high">High</option>
                </select>
              </div>

              <div className="flex flex-col gap-0.5">
                <label htmlFor="study-task-due" className="text-[10px] text-panvas-text-tertiary">
                  Due Date
                </label>
                <input
                  id="study-task-due"
                  type="date"
                  value={taskDueDate}
                  onChange={(e) => setTaskDueDate(e.target.value)}
                  className="h-7 rounded-md border border-panvas-border-default bg-panvas-bg-elevated px-1.5 text-[11px] text-panvas-text-primary focus-ring"
                />
              </div>

              <div className="flex flex-col gap-0.5">
                <label htmlFor="study-task-reminder" className="text-[10px] text-panvas-text-tertiary">
                  Reminder
                </label>
                <input
                  id="study-task-reminder"
                  type="time"
                  value={taskReminderTime}
                  onChange={(e) => setTaskReminderTime(e.target.value)}
                  className="h-7 rounded-md border border-panvas-border-default bg-panvas-bg-elevated px-1.5 text-[11px] text-panvas-text-primary focus-ring"
                />
              </div>
            </div>
            {taskError && <p className="text-[11px] text-panvas-accent-rose">{taskError}</p>}
          </form>

          {/* Filter Pills */}
          <div className="mt-3 flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter study tasks">
            {(
              [
                ['today', 'Today', taskCounts.today],
                ['upcoming', 'Upcoming', taskCounts.upcoming],
                ['all', 'All', taskCounts.all],
                ['completed', 'Completed', taskCounts.completed],
              ] as const
            ).map(([tab, label, count]) => {
              const active = taskFilter === tab;
              return (
                <button
                  key={tab}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setTaskFilter(tab)}
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors focus-ring ${
                    active
                      ? 'border-panvas-border-strong bg-panvas-text-primary text-panvas-bg-primary'
                      : 'border-panvas-border-subtle bg-panvas-bg-secondary text-panvas-text-secondary hover:bg-panvas-bg-hover hover:text-panvas-text-primary'
                  }`}
                >
                  <span>{label}</span>
                  <span className="font-mono text-[10px] tabular-nums opacity-80">{count}</span>
                </button>
              );
            })}
          </div>

          {/* Task List */}
          <div className="mt-3 space-y-2">
            {filteredTasks.length === 0 ? (
              <div className="rounded-lg border border-dashed border-panvas-border-subtle bg-panvas-bg-secondary/35 px-4 py-6 text-center">
                <p className="text-xs font-medium text-panvas-text-primary">
                  {taskFilter === 'completed' ? 'No completed study tasks yet' : 'All clear here'}
                </p>
                <p className="mt-1 text-[11px] text-panvas-text-tertiary">
                  {taskFilter === 'completed'
                    ? 'Checked-off study tasks will appear here.'
                    : 'Add a topic above and optionally schedule a gentle reminder.'}
                </p>
              </div>
            ) : (
              filteredTasks.map((task) => {
                const prio = PRIORITY_STYLE[task.priority];
                const reminderClock = formatReminderClock(task.reminderAt);
                return (
                  <div
                    key={task.id}
                    className="flex items-start gap-2.5 rounded-lg border border-panvas-border-subtle bg-panvas-bg-secondary/45 px-3 py-2.5 transition-colors hover:border-panvas-border-default"
                  >
                    <button
                      type="button"
                      role="checkbox"
                      aria-checked={task.completed}
                      aria-label={task.completed ? `Mark "${task.title}" incomplete` : `Complete "${task.title}"`}
                      onClick={() => void toggleStudyTask(task.id)}
                      className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border transition-colors focus-ring ${
                        task.completed
                          ? 'border-panvas-accent-emerald bg-panvas-accent-emerald text-white'
                          : 'border-panvas-border-strong bg-panvas-bg-elevated hover:border-panvas-accent-blue'
                      }`}
                    >
                      {task.completed && <Check size={11} strokeWidth={2.5} />}
                    </button>

                    <div className="min-w-0 flex-1">
                      <p
                        className={`text-xs font-medium leading-snug break-words ${
                          task.completed ? 'line-through text-panvas-text-tertiary' : 'text-panvas-text-primary'
                        }`}
                      >
                        {task.title}
                      </p>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px]">
                        <span className={`rounded border px-1.5 py-0 font-medium ${prio.className}`}>
                          {prio.label}
                        </span>
                        {task.subjectName && (
                          <span className="rounded border border-panvas-border-subtle bg-panvas-bg-elevated px-1.5 py-0 text-panvas-text-secondary">
                            {task.subjectName}
                          </span>
                        )}
                        {task.dueDate && (
                          <span className="font-mono tabular-nums text-panvas-text-tertiary">
                            {task.dueDate === todayDateKey ? 'Today' : task.dueDate}
                          </span>
                        )}
                        {reminderClock && (
                          <span className="inline-flex items-center gap-0.5 font-mono tabular-nums text-panvas-accent-amber">
                            <Bell size={9} aria-hidden="true" />
                            {reminderClock}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-0.5">
                      {!task.completed && (
                        <button
                          type="button"
                          title={`Start Focus for ${task.subjectName || task.title}`}
                          aria-label={`Start Focus for ${task.title}`}
                          onClick={() =>
                            startFocusForSubject({
                              subjectName: task.subjectName || DEFAULT_STUDY_SUBJECT_NAME,
                              notebookId: task.notebookId,
                            })
                          }
                          className="inline-flex h-7 items-center gap-1 rounded-md border border-panvas-accent-blue/30 bg-panvas-accent-blue/10 px-2 text-[10px] font-medium text-panvas-accent-blue transition-colors hover:bg-panvas-accent-blue/20 active:scale-[0.97] focus-ring"
                        >
                          <Play size={9} className="fill-current" aria-hidden="true" />
                          <span className="hidden sm:inline">Focus</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => startEditingTask(task)}
                        aria-label={`Edit task ${task.title}`}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-md text-panvas-text-tertiary hover:bg-panvas-bg-hover hover:text-panvas-text-primary focus-ring"
                      >
                        <Pencil size={12} />
                      </button>
                      <button
                        type="button"
                        onClick={() => void deleteStudyTask(task.id)}
                        aria-label={`Delete task ${task.title}`}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-md text-panvas-text-tertiary hover:bg-panvas-bg-hover hover:text-panvas-accent-rose focus-ring"
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </section>
      </div>
    </div>
  );
}

export default StudyStatsDashboard;
