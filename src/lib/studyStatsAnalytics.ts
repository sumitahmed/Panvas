import type {
  StudyBackupPayload,
  StudySessionRecord,
  StudyTaskPriority,
  StudyTaskRecord,
  SubjectGoalRecord,
} from './studyStatsDb.ts';

export type AnalyticsPeriod = 'week' | 'month' | 'year';
export type PeakWindowId = 'morning' | 'afternoon' | 'evening' | 'night';

export interface PeriodBarBucket {
  key: string;
  label: string;
  fullLabel: string;
  focusSec: number;
  breakSec: number;
  focusSessions: number;
  breakSessions: number;
}

export interface SubjectShareItem {
  subjectName: string;
  notebookId?: string;
  focusSec: number;
  breakSec: number;
  sharePct: number;
}

export interface AggregatedFocusStats {
  period: AnalyticsPeriod;
  rangeLabel: string;
  startDateKey: string;
  endDateKey: string;
  totalFocusSec: number;
  totalBreakSec: number;
  focusRatioPct: number;
  focusSessions: number;
  breakSessions: number;
  totalSessions: number;
  buckets: PeriodBarBucket[];
  subjectBreakdown: SubjectShareItem[];
}

export interface StudyStreakSummary {
  currentStreakDays: number;
  longestStreakDays: number;
  activeDaysCount: number;
}

export interface WeekdayPatternItem {
  dayOfWeek: number; // 0 (Sun) - 6 (Sat)
  shortLabel: string;
  fullLabel: string;
  totalFocusSec: number;
  totalBreakSec: number;
  activeDays: number;
  avgFocusSec: number;
  avgBreakSec: number;
}

export interface TimeWindowStat {
  id: PeakWindowId;
  label: string;
  rangeLabel: string;
  focusSec: number;
  breakSec: number;
  focusSharePct: number;
  breakSharePct: number;
}

export interface ProductivityPatternSummary {
  weekdayStats: WeekdayPatternItem[];
  bestWeekday: WeekdayPatternItem | null;
  windows: TimeWindowStat[];
  peakFocusWindow: TimeWindowStat | null;
  peakBreakWindow: TimeWindowStat | null;
}

export interface YearlyHeatmapCell {
  dateKey: string;
  label: string;
  focusSec: number;
  breakSec: number;
  intensity: 0 | 1 | 2 | 3 | 4;
}

export interface DailyGoalProgressItem {
  goal: SubjectGoalRecord;
  loggedFocusSec: number;
  loggedMinutes: number;
  targetMinutes: number;
  remainingMinutes: number;
  progressPct: number;
  isMet: boolean;
}

export interface DailyGoalSummary {
  items: DailyGoalProgressItem[];
  totalTargetMinutes: number;
  totalCompletedMinutes: number;
  totalLoggedMinutes: number;
  totalRemainingMinutes: number;
  metCount: number;
  pendingCount: number;
}

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;
const FULL_MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
] as const;

const WEEKDAY_META: ReadonlyArray<{ dayOfWeek: number; shortLabel: string; fullLabel: string }> = [
  { dayOfWeek: 1, shortLabel: 'Mon', fullLabel: 'Mondays' },
  { dayOfWeek: 2, shortLabel: 'Tue', fullLabel: 'Tuesdays' },
  { dayOfWeek: 3, shortLabel: 'Wed', fullLabel: 'Wednesdays' },
  { dayOfWeek: 4, shortLabel: 'Thu', fullLabel: 'Thursdays' },
  { dayOfWeek: 5, shortLabel: 'Fri', fullLabel: 'Fridays' },
  { dayOfWeek: 6, shortLabel: 'Sat', fullLabel: 'Saturdays' },
  { dayOfWeek: 0, shortLabel: 'Sun', fullLabel: 'Sundays' },
];

export function toLocalDateKey(input: number | Date = Date.now()): string {
  const date = input instanceof Date ? input : new Date(input);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function parseLocalDateKey(dateKey: string): Date {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey.trim());
  if (!match) return new Date(NaN);
  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day = Number(match[3]);
  return new Date(year, month, day, 12, 0, 0, 0);
}

export function addDaysToDateKey(dateKey: string, deltaDays: number): string {
  const base = parseLocalDateKey(dateKey);
  if (Number.isNaN(base.getTime())) return dateKey;
  base.setDate(base.getDate() + deltaDays);
  return toLocalDateKey(base);
}

export function shiftPeriodAnchor(anchor: Date, period: AnalyticsPeriod, delta: number): Date {
  const next = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate(), 12, 0, 0, 0);
  if (period === 'week') {
    next.setDate(next.getDate() + delta * 7);
    return next;
  }
  if (period === 'month') {
    next.setDate(1);
    next.setMonth(next.getMonth() + delta);
    return next;
  }
  next.setMonth(0, 1);
  next.setFullYear(next.getFullYear() + delta);
  return next;
}

export function formatStudyDuration(seconds: number): string {
  const safe = Number.isFinite(seconds) ? Math.max(0, Math.round(seconds)) : 0;
  if (safe === 0) return '0m';
  const totalMinutes = Math.round(safe / 60);
  if (totalMinutes === 0) return '<1m';
  return formatStudyMinutes(totalMinutes);
}

export function formatStudyMinutes(minutes: number): string {
  const safe = Number.isFinite(minutes) ? Math.max(0, Math.round(minutes)) : 0;
  if (safe < 60) return `${safe}m`;
  const hours = Math.floor(safe / 60);
  const mins = safe % 60;
  return mins === 0 ? `${hours}h` : `${hours}h ${mins}m`;
}

export function resolvePeakWindowId(hourOfDay: number): PeakWindowId {
  const hour = ((Math.floor(hourOfDay) % 24) + 24) % 24;
  if (hour >= 5 && hour < 12) return 'morning';
  if (hour >= 12 && hour < 17) return 'afternoon';
  if (hour >= 17 && hour < 22) return 'evening';
  return 'night';
}

function getMondayOfWeek(anchor: Date): Date {
  const d = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate(), 12, 0, 0, 0);
  const day = d.getDay(); // 0 = Sun, 1 = Mon, ...
  const diffToMonday = day === 0 ? -6 : 1 - day;
  d.setDate(d.getDate() + diffToMonday);
  return d;
}

function formatReadableDate(date: Date): string {
  return `${SHORT_MONTHS[date.getMonth()]} ${date.getDate()}, ${date.getFullYear()}`;
}

export function aggregateFocusStats(
  sessions: ReadonlyArray<StudySessionRecord>,
  period: AnalyticsPeriod,
  anchorInput: Date | number = new Date(),
): AggregatedFocusStats {
  const anchor = anchorInput instanceof Date ? anchorInput : new Date(anchorInput);
  const buckets: PeriodBarBucket[] = [];
  const bucketMap = new Map<string, PeriodBarBucket>();
  let startDateKey = '';
  let endDateKey = '';
  let rangeLabel = '';

  if (period === 'week') {
    const monday = getMondayOfWeek(anchor);
    const sunday = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 6, 12, 0, 0, 0);
    startDateKey = toLocalDateKey(monday);
    endDateKey = toLocalDateKey(sunday);
    rangeLabel = monday.getFullYear() === sunday.getFullYear()
      ? `${SHORT_MONTHS[monday.getMonth()]} ${monday.getDate()} – ${SHORT_MONTHS[sunday.getMonth()]} ${sunday.getDate()}, ${sunday.getFullYear()}`
      : `${formatReadableDate(monday)} – ${formatReadableDate(sunday)}`;

    for (let i = 0; i < 7; i += 1) {
      const day = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + i, 12, 0, 0, 0);
      const key = toLocalDateKey(day);
      const meta = WEEKDAY_META[i];
      const bucket: PeriodBarBucket = {
        key,
        label: meta.shortLabel,
        fullLabel: `${meta.shortLabel}, ${formatReadableDate(day)}`,
        focusSec: 0,
        breakSec: 0,
        focusSessions: 0,
        breakSessions: 0,
      };
      buckets.push(bucket);
      bucketMap.set(key, bucket);
    }
  } else if (period === 'month') {
    const year = anchor.getFullYear();
    const month = anchor.getMonth();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    startDateKey = `${year}-${String(month + 1).padStart(2, '0')}-01`;
    endDateKey = `${year}-${String(month + 1).padStart(2, '0')}-${String(daysInMonth).padStart(2, '0')}`;
    rangeLabel = `${FULL_MONTHS[month]} ${year}`;

    for (let dayNum = 1; dayNum <= daysInMonth; dayNum += 1) {
      const date = new Date(year, month, dayNum, 12, 0, 0, 0);
      const key = toLocalDateKey(date);
      const bucket: PeriodBarBucket = {
        key,
        label: String(dayNum),
        fullLabel: formatReadableDate(date),
        focusSec: 0,
        breakSec: 0,
        focusSessions: 0,
        breakSessions: 0,
      };
      buckets.push(bucket);
      bucketMap.set(key, bucket);
    }
  } else {
    const year = anchor.getFullYear();
    startDateKey = `${year}-01-01`;
    endDateKey = `${year}-12-31`;
    rangeLabel = String(year);

    for (let monthIdx = 0; monthIdx < 12; monthIdx += 1) {
      const key = `${year}-${String(monthIdx + 1).padStart(2, '0')}`;
      const bucket: PeriodBarBucket = {
        key,
        label: SHORT_MONTHS[monthIdx],
        fullLabel: `${FULL_MONTHS[monthIdx]} ${year}`,
        focusSec: 0,
        breakSec: 0,
        focusSessions: 0,
        breakSessions: 0,
      };
      buckets.push(bucket);
      bucketMap.set(key, bucket);
    }
  }

  let totalFocusSec = 0;
  let totalBreakSec = 0;
  let focusSessions = 0;
  let breakSessions = 0;

  const subjectMap = new Map<string, { subjectName: string; notebookId?: string; focusSec: number; breakSec: number }>();

  for (const session of sessions) {
    if (!session || !Number.isFinite(session.durationSec) || session.durationSec <= 0) continue;
    if (session.dateKey < startDateKey || session.dateKey > endDateKey) continue;

    const bucketKey = period === 'year' ? session.dateKey.slice(0, 7) : session.dateKey;
    const bucket = bucketMap.get(bucketKey);
    if (!bucket) continue;

    if (session.phase === 'focus') {
      bucket.focusSec += session.durationSec;
      bucket.focusSessions += 1;
      totalFocusSec += session.durationSec;
      focusSessions += 1;
    } else {
      bucket.breakSec += session.durationSec;
      bucket.breakSessions += 1;
      totalBreakSec += session.durationSec;
      breakSessions += 1;
    }

    const cleanName = session.subjectName.trim() || 'General Study';
    const subjectKey = cleanName.toLocaleLowerCase();
    const existing = subjectMap.get(subjectKey);
    if (existing) {
      if (session.phase === 'focus') existing.focusSec += session.durationSec;
      else existing.breakSec += session.durationSec;
      if (!existing.notebookId && session.notebookId) existing.notebookId = session.notebookId;
    } else {
      subjectMap.set(subjectKey, {
        subjectName: cleanName,
        notebookId: session.notebookId,
        focusSec: session.phase === 'focus' ? session.durationSec : 0,
        breakSec: session.phase === 'break' ? session.durationSec : 0,
      });
    }
  }

  const totalTimeSec = totalFocusSec + totalBreakSec;
  const focusRatioPct = totalTimeSec > 0 ? Math.round((totalFocusSec / totalTimeSec) * 100) : 0;

  const subjectBreakdown: SubjectShareItem[] = [...subjectMap.values()]
    .filter((entry) => entry.focusSec > 0)
    .sort((a, b) => b.focusSec - a.focusSec || a.subjectName.localeCompare(b.subjectName))
    .map((entry) => ({
      ...entry,
      sharePct: totalFocusSec > 0 ? Math.round((entry.focusSec / totalFocusSec) * 100) : 0,
    }));

  return {
    period,
    rangeLabel,
    startDateKey,
    endDateKey,
    totalFocusSec,
    totalBreakSec,
    focusRatioPct,
    focusSessions,
    breakSessions,
    totalSessions: focusSessions + breakSessions,
    buckets,
    subjectBreakdown,
  };
}

export function computeStreaks(
  sessions: ReadonlyArray<StudySessionRecord>,
  todayDateKey: string = toLocalDateKey(),
): StudyStreakSummary {
  const activeDates = new Set<string>();
  for (const session of sessions) {
    if (session.phase === 'focus' && session.durationSec > 0 && /^\d{4}-\d{2}-\d{2}$/.test(session.dateKey)) {
      activeDates.add(session.dateKey);
    }
  }

  if (activeDates.size === 0) {
    return { currentStreakDays: 0, longestStreakDays: 0, activeDaysCount: 0 };
  }

  const sorted = [...activeDates].sort();
  let longestStreakDays = 0;
  let run = 0;
  let prevKey: string | null = null;

  for (const key of sorted) {
    if (prevKey && addDaysToDateKey(prevKey, 1) === key) {
      run += 1;
    } else {
      run = 1;
    }
    if (run > longestStreakDays) longestStreakDays = run;
    prevKey = key;
  }

  const yesterdayDateKey = addDaysToDateKey(todayDateKey, -1);
  let cursor = activeDates.has(todayDateKey)
    ? todayDateKey
    : activeDates.has(yesterdayDateKey)
      ? yesterdayDateKey
      : null;

  let currentStreakDays = 0;
  while (cursor && activeDates.has(cursor)) {
    currentStreakDays += 1;
    cursor = addDaysToDateKey(cursor, -1);
  }

  return {
    currentStreakDays,
    longestStreakDays,
    activeDaysCount: activeDates.size,
  };
}

export function computeBestWeekdayAndPeakWindow(
  sessions: ReadonlyArray<StudySessionRecord>,
): ProductivityPatternSummary {
  const weekdayTotals = new Map<number, { focusSec: number; breakSec: number; dates: Set<string> }>();
  for (const meta of WEEKDAY_META) {
    weekdayTotals.set(meta.dayOfWeek, { focusSec: 0, breakSec: 0, dates: new Set() });
  }

  const windowMap = new Map<PeakWindowId, { focusSec: number; breakSec: number }>([
    ['morning', { focusSec: 0, breakSec: 0 }],
    ['afternoon', { focusSec: 0, breakSec: 0 }],
    ['evening', { focusSec: 0, breakSec: 0 }],
    ['night', { focusSec: 0, breakSec: 0 }],
  ]);

  let totalFocusSec = 0;
  let totalBreakSec = 0;

  for (const session of sessions) {
    if (!session || !Number.isFinite(session.durationSec) || session.durationSec <= 0) continue;
    const dow = ((Math.floor(session.dayOfWeek) % 7) + 7) % 7;
    const dayAcc = weekdayTotals.get(dow);
    if (dayAcc) {
      if (session.phase === 'focus') {
        dayAcc.focusSec += session.durationSec;
      } else {
        dayAcc.breakSec += session.durationSec;
      }
      dayAcc.dates.add(session.dateKey);
    }

    const winId = resolvePeakWindowId(session.hourOfDay);
    const winAcc = windowMap.get(winId)!;
    if (session.phase === 'focus') {
      winAcc.focusSec += session.durationSec;
      totalFocusSec += session.durationSec;
    } else {
      winAcc.breakSec += session.durationSec;
      totalBreakSec += session.durationSec;
    }
  }

  const weekdayStats: WeekdayPatternItem[] = WEEKDAY_META.map((meta) => {
    const acc = weekdayTotals.get(meta.dayOfWeek)!;
    const activeDays = acc.dates.size;
    return {
      dayOfWeek: meta.dayOfWeek,
      shortLabel: meta.shortLabel,
      fullLabel: meta.fullLabel,
      totalFocusSec: acc.focusSec,
      totalBreakSec: acc.breakSec,
      activeDays,
      avgFocusSec: activeDays > 0 ? Math.round(acc.focusSec / activeDays) : 0,
      avgBreakSec: activeDays > 0 ? Math.round(acc.breakSec / activeDays) : 0,
    };
  });

  const bestWeekday = weekdayStats
    .filter((item) => item.totalFocusSec > 0)
    .sort((a, b) => b.avgFocusSec - a.avgFocusSec || b.totalFocusSec - a.totalFocusSec)[0] ?? null;

  const WINDOW_DEFS: ReadonlyArray<{ id: PeakWindowId; label: string; rangeLabel: string }> = [
    { id: 'morning', label: 'Morning', rangeLabel: '5–12' },
    { id: 'afternoon', label: 'Afternoon', rangeLabel: '12–17' },
    { id: 'evening', label: 'Evening', rangeLabel: '17–22' },
    { id: 'night', label: 'Late Night', rangeLabel: '22–5' },
  ];

  const windows: TimeWindowStat[] = WINDOW_DEFS.map((def) => {
    const acc = windowMap.get(def.id)!;
    return {
      id: def.id,
      label: def.label,
      rangeLabel: def.rangeLabel,
      focusSec: acc.focusSec,
      breakSec: acc.breakSec,
      focusSharePct: totalFocusSec > 0 ? Math.round((acc.focusSec / totalFocusSec) * 100) : 0,
      breakSharePct: totalBreakSec > 0 ? Math.round((acc.breakSec / totalBreakSec) * 100) : 0,
    };
  });

  const peakFocusWindow = windows
    .filter((item) => item.focusSec > 0)
    .sort((a, b) => b.focusSec - a.focusSec)[0] ?? null;
  const peakBreakWindow = windows
    .filter((item) => item.breakSec > 0)
    .sort((a, b) => b.breakSec - a.breakSec)[0] ?? null;

  return {
    weekdayStats,
    bestWeekday,
    windows,
    peakFocusWindow,
    peakBreakWindow,
  };
}

export function buildYearlyHeatmap(
  sessions: ReadonlyArray<StudySessionRecord>,
  todayDateKey: string = toLocalDateKey(),
): YearlyHeatmapCell[] {
  const byDate = new Map<string, { focusSec: number; breakSec: number }>();
  for (const session of sessions) {
    if (!session || session.durationSec <= 0) continue;
    const prev = byDate.get(session.dateKey) ?? { focusSec: 0, breakSec: 0 };
    if (session.phase === 'focus') prev.focusSec += session.durationSec;
    else prev.breakSec += session.durationSec;
    byDate.set(session.dateKey, prev);
  }

  const today = parseLocalDateKey(todayDateKey);
  const currentWeekMonday = getMondayOfWeek(today);
  const startMonday = new Date(
    currentWeekMonday.getFullYear(),
    currentWeekMonday.getMonth(),
    currentWeekMonday.getDate() - 51 * 7,
    12,
    0,
    0,
    0,
  );

  const cells: YearlyHeatmapCell[] = [];
  for (let offset = 0; offset < 52 * 7; offset += 1) {
    const d = new Date(startMonday.getFullYear(), startMonday.getMonth(), startMonday.getDate() + offset, 12, 0, 0, 0);
    const dateKey = toLocalDateKey(d);
    const totals = byDate.get(dateKey) ?? { focusSec: 0, breakSec: 0 };
    const focusMins = totals.focusSec / 60;
    const intensity: 0 | 1 | 2 | 3 | 4 = focusMins <= 0
      ? 0
      : focusMins < 30
        ? 1
        : focusMins < 60
          ? 2
          : focusMins < 120
            ? 3
            : 4;
    cells.push({
      dateKey,
      label: formatReadableDate(d),
      focusSec: totals.focusSec,
      breakSec: totals.breakSec,
      intensity,
    });
  }
  return cells;
}

export function computeDailyGoalProgress(
  goals: ReadonlyArray<SubjectGoalRecord>,
  sessions: ReadonlyArray<StudySessionRecord>,
  todayDateKey: string = toLocalDateKey(),
): DailyGoalSummary {
  const todayFocusSessions = sessions.filter(
    (s) => s.phase === 'focus' && s.dateKey === todayDateKey && s.durationSec > 0,
  );

  let totalTargetMinutes = 0;
  let totalCompletedMinutes = 0;
  let totalLoggedMinutes = 0;
  let totalRemainingMinutes = 0;
  let metCount = 0;

  const items: DailyGoalProgressItem[] = goals.map((goal) => {
    const normGoalName = goal.subjectName.trim().toLocaleLowerCase();
    let loggedFocusSec = 0;
    for (const session of todayFocusSessions) {
      const matchedByNotebook = Boolean(goal.notebookId && session.notebookId && goal.notebookId === session.notebookId);
      const matchedByName = session.subjectName.trim().toLocaleLowerCase() === normGoalName;
      if (matchedByNotebook || matchedByName) {
        loggedFocusSec += session.durationSec;
      }
    }

    const targetMinutes = Math.max(1, Math.round(goal.dailyTargetMinutes));
    const loggedMinutes = Math.round(loggedFocusSec / 60);
    const remainingMinutes = Math.max(0, Math.ceil((targetMinutes * 60 - loggedFocusSec) / 60));
    const isMet = loggedFocusSec >= targetMinutes * 60;
    const progressPct = Math.max(0, Math.min(100, Math.round((loggedFocusSec / (targetMinutes * 60)) * 100)));

    totalTargetMinutes += targetMinutes;
    totalCompletedMinutes += Math.min(targetMinutes, loggedMinutes);
    totalLoggedMinutes += loggedMinutes;
    totalRemainingMinutes += remainingMinutes;
    if (isMet) metCount += 1;

    return {
      goal,
      loggedFocusSec,
      loggedMinutes,
      targetMinutes,
      remainingMinutes,
      progressPct,
      isMet,
    };
  });

  return {
    items,
    totalTargetMinutes,
    totalCompletedMinutes,
    totalLoggedMinutes,
    totalRemainingMinutes,
    metCount,
    pendingCount: items.length - metCount,
  };
}

export function findDueReminders(
  tasks: ReadonlyArray<StudyTaskRecord>,
  now: number = Date.now(),
): StudyTaskRecord[] {
  return tasks
    .filter((task) => {
      if (task.completed) return false;
      if (typeof task.reminderAt !== 'number' || !Number.isFinite(task.reminderAt)) return false;
      if (task.reminderAt > now) return false;
      if (typeof task.remindedAt === 'number' && Number.isFinite(task.remindedAt) && task.remindedAt >= task.reminderAt) {
        return false;
      }
      return true;
    })
    .sort((a, b) => (a.reminderAt ?? 0) - (b.reminderAt ?? 0) || a.createdAt - b.createdAt);
}

const isRecordObj = (value: unknown): value is Record<string, unknown> =>
  Boolean(value && typeof value === 'object' && !Array.isArray(value));

function cleanOptionalBackupText(raw?: unknown, maxLen = 120): string | undefined {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  return trimmed.length > 0 ? trimmed.slice(0, maxLen) : undefined;
}

function normalizeBackupPriority(raw: unknown): StudyTaskPriority {
  if (raw === 'low' || raw === 'high' || raw === 'normal') return raw;
  return 'normal';
}

export function validateStudyBackupPayload(input: unknown): StudyBackupPayload {
  if (!isRecordObj(input)) {
    throw new Error('studyData must be an object');
  }
  const rawSessions = input.sessions ?? [];
  const rawGoals = input.subjectGoals ?? [];
  const rawTasks = input.studyTasks ?? [];
  if (!Array.isArray(rawSessions)) throw new Error('studyData.sessions must be an array');
  if (!Array.isArray(rawGoals)) throw new Error('studyData.subjectGoals must be an array');
  if (!Array.isArray(rawTasks)) throw new Error('studyData.studyTasks must be an array');

  const sessions: StudySessionRecord[] = rawSessions.map((entry) => {
    if (!isRecordObj(entry) || typeof entry.id !== 'string' || !entry.id.trim()) {
      throw new Error('studyData.sessions contains an invalid record');
    }
    const durationSec = Math.round(Number(entry.durationSec));
    const startedAt = Number(entry.startedAt);
    const endedAt = Number(entry.endedAt);
    if (!Number.isFinite(durationSec) || durationSec < 1 || !Number.isFinite(startedAt) || !Number.isFinite(endedAt)) {
      throw new Error(`studyData.sessions[${entry.id}] has invalid timing`);
    }
    const d = new Date(startedAt);
    const dateKey = typeof entry.dateKey === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(entry.dateKey)
      ? entry.dateKey
      : toLocalDateKey(d);
    const notebookId = cleanOptionalBackupText(entry.notebookId, 96);
    const subjectName = cleanOptionalBackupText(entry.subjectName, 120) ?? 'General Study';
    return {
      id: entry.id.trim(),
      phase: entry.phase === 'break' ? 'break' : 'focus',
      startedAt: Math.round(startedAt),
      endedAt: Math.round(endedAt),
      durationSec,
      dateKey,
      dayOfWeek: typeof entry.dayOfWeek === 'number' && entry.dayOfWeek >= 0 && entry.dayOfWeek <= 6 ? Math.floor(entry.dayOfWeek) : d.getDay(),
      hourOfDay: typeof entry.hourOfDay === 'number' && entry.hourOfDay >= 0 && entry.hourOfDay <= 23 ? Math.floor(entry.hourOfDay) : d.getHours(),
      ...(notebookId ? { notebookId } : {}),
      subjectName,
    };
  });

  const subjectGoals: SubjectGoalRecord[] = rawGoals.map((entry) => {
    if (!isRecordObj(entry) || typeof entry.id !== 'string' || !entry.id.trim()) {
      throw new Error('studyData.subjectGoals contains an invalid record');
    }
    const subjectName = cleanOptionalBackupText(entry.subjectName, 120);
    const dailyTargetMinutes = Math.round(Number(entry.dailyTargetMinutes));
    if (!subjectName || !Number.isFinite(dailyTargetMinutes) || dailyTargetMinutes < 1) {
      throw new Error(`studyData.subjectGoals[${entry.id}] is invalid`);
    }
    const createdAt = Number.isFinite(Number(entry.createdAt)) ? Math.round(Number(entry.createdAt)) : Date.now();
    const updatedAt = Number.isFinite(Number(entry.updatedAt)) ? Math.round(Number(entry.updatedAt)) : createdAt;
    const notebookId = cleanOptionalBackupText(entry.notebookId, 96);
    const colorToken = cleanOptionalBackupText(entry.colorToken, 48);
    return {
      id: entry.id.trim(),
      subjectName,
      ...(notebookId ? { notebookId } : {}),
      dailyTargetMinutes,
      ...(colorToken ? { colorToken } : {}),
      createdAt,
      updatedAt,
    };
  });

  const studyTasks: StudyTaskRecord[] = rawTasks.map((entry) => {
    if (!isRecordObj(entry) || typeof entry.id !== 'string' || !entry.id.trim()) {
      throw new Error('studyData.studyTasks contains an invalid record');
    }
    const title = cleanOptionalBackupText(entry.title, 200);
    if (!title) {
      throw new Error(`studyData.studyTasks[${entry.id}] is missing title`);
    }
    const createdAt = Number.isFinite(Number(entry.createdAt)) ? Math.round(Number(entry.createdAt)) : Date.now();
    const dueDate = typeof entry.dueDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(entry.dueDate.trim())
      ? entry.dueDate.trim()
      : undefined;
    const reminderAt = typeof entry.reminderAt === 'number' && Number.isFinite(entry.reminderAt)
      ? Math.round(entry.reminderAt)
      : null;
    const remindedAt = typeof entry.remindedAt === 'number' && Number.isFinite(entry.remindedAt)
      ? Math.round(entry.remindedAt)
      : null;
    const completed = Boolean(entry.completed);
    const completedAt = completed && typeof entry.completedAt === 'number' && Number.isFinite(entry.completedAt)
      ? Math.round(entry.completedAt)
      : completed
        ? createdAt
        : null;
    const subjectName = cleanOptionalBackupText(entry.subjectName, 120);
    const notebookId = cleanOptionalBackupText(entry.notebookId, 96);
    return {
      id: entry.id.trim(),
      title,
      ...(subjectName ? { subjectName } : {}),
      ...(notebookId ? { notebookId } : {}),
      priority: normalizeBackupPriority(entry.priority),
      ...(dueDate ? { dueDate } : {}),
      reminderAt,
      remindedAt,
      completed,
      completedAt,
      createdAt,
    };
  });

  return { sessions, subjectGoals, studyTasks };
}
