import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
  computeElapsedSessionSeconds,
  MIN_LOGGABLE_SESSION_SECONDS,
  startFocusForSubject,
  subscribeStartFocusRequests,
  type StartFocusRequest,
} from '../src/lib/focusTimer.ts';
import {
  aggregateFocusStats,
  buildYearlyHeatmap,
  computeBestWeekdayAndPeakWindow,
  computeDailyGoalProgress,
  computeStreaks,
  findDueReminders,
  formatStudyDuration,
  formatStudyMinutes,
  resolvePeakWindowId,
  shiftPeriodAnchor,
  toLocalDateKey,
} from '../src/lib/studyStatsAnalytics.ts';
import {
  resetMemoryStudyStore,
  type StudySessionRecord,
  type StudyTaskRecord,
  type SubjectGoalRecord,
} from '../src/lib/studyStatsDb.ts';
import {
  createStudyTask,
  deleteStudyTask,
  deleteSubjectGoal,
  exportStudyBackupData,
  importStudyBackupData,
  listSessions,
  listStudyTasks,
  listSubjectGoals,
  markTaskReminded,
  recordSession,
  snoozeTaskReminder,
  toggleStudyTask,
  upsertSubjectGoal,
} from '../src/services/studyStatsService.ts';
import {
  buildWorkspaceBackup,
  parseWorkspaceBackup,
  remapWorkspaceBackup,
  serializeWorkspaceBackup,
  type BackupSource,
} from '../src/services/backup/backupService.ts';

function readSource(relativePath: string): Promise<string> {
  return readFile(new URL(relativePath, import.meta.url), 'utf8');
}

function makeSession(
  id: string,
  phase: 'focus' | 'break',
  year: number,
  month: number, // 1-12
  day: number,
  hour: number,
  durationMin: number,
  subjectName = 'Algorithms',
  notebookId?: string,
): StudySessionRecord {
  const start = new Date(year, month - 1, day, hour, 0, 0, 0);
  const durationSec = durationMin * 60;
  return {
    id,
    phase,
    startedAt: start.getTime(),
    endedAt: start.getTime() + durationSec * 1000,
    durationSec,
    dateKey: toLocalDateKey(start),
    dayOfWeek: start.getDay(),
    hourOfDay: start.getHours(),
    subjectName,
    ...(notebookId ? { notebookId } : {}),
  };
}

test('aggregateFocusStats aggregates Week, Month, and Year Focus vs. Break totals, ratios, and subjects', () => {
  const anchor = new Date(2026, 10, 26, 12, 0, 0, 0); // Thu Nov 26, 2026
  const sessions: StudySessionRecord[] = [
    makeSession('s1', 'focus', 2026, 11, 23, 9, 50, 'Linear Algebra', 'nb-lin'),
    makeSession('s2', 'break', 2026, 11, 23, 10, 10, 'Linear Algebra', 'nb-lin'),
    makeSession('s3', 'focus', 2026, 11, 26, 19, 100, 'Operating Systems', 'nb-os'),
    makeSession('s4', 'break', 2026, 11, 26, 21, 20, 'Operating Systems', 'nb-os'),
    // Earlier in same month, outside week
    makeSession('s5', 'focus', 2026, 11, 5, 14, 60, 'Linear Algebra', 'nb-lin'),
    // Earlier in same year, outside month
    makeSession('s6', 'focus', 2026, 3, 12, 15, 120, 'Calculus'),
    makeSession('s7', 'break', 2026, 3, 12, 17, 30, 'Calculus'),
  ];

  // Week view (Mon Nov 23 - Sun Nov 29, 2026)
  const week = aggregateFocusStats(sessions, 'week', anchor);
  assert.equal(week.buckets.length, 7);
  assert.equal(week.totalFocusSec, 150 * 60);
  assert.equal(week.totalBreakSec, 30 * 60);
  assert.equal(week.focusRatioPct, 83);
  assert.equal(week.focusSessions, 2);
  assert.equal(week.breakSessions, 2);
  assert.equal(week.totalSessions, 4);
  assert.equal(week.buckets[0].label, 'Mon');
  assert.equal(week.buckets[0].focusSec, 50 * 60);
  assert.equal(week.buckets[3].label, 'Thu');
  assert.equal(week.buckets[3].focusSec, 100 * 60);
  assert.equal(week.subjectBreakdown[0].subjectName, 'Operating Systems');
  assert.equal(week.subjectBreakdown[0].sharePct, 67);
  assert.equal(week.subjectBreakdown[1].subjectName, 'Linear Algebra');
  assert.equal(week.subjectBreakdown[1].sharePct, 33);

  // Month view (Nov 2026 = 30 days)
  const month = aggregateFocusStats(sessions, 'month', anchor);
  assert.equal(month.buckets.length, 30);
  assert.equal(month.totalFocusSec, 210 * 60);
  assert.equal(month.totalBreakSec, 30 * 60);
  assert.equal(month.focusRatioPct, 88);

  // Year view (2026 = 12 months)
  const year = aggregateFocusStats(sessions, 'year', anchor);
  assert.equal(year.buckets.length, 12);
  assert.equal(year.totalFocusSec, 330 * 60);
  assert.equal(year.totalBreakSec, 60 * 60);
  assert.equal(year.focusRatioPct, 85);
  assert.equal(year.buckets[2].label, 'Mar');
  assert.equal(year.buckets[2].focusSec, 120 * 60);
  assert.equal(year.buckets[10].label, 'Nov');
  assert.equal(year.buckets[10].focusSec, 210 * 60);

  // Period shifting & formatting
  assert.equal(toLocalDateKey(shiftPeriodAnchor(anchor, 'week', -1)), '2026-11-19');
  assert.equal(shiftPeriodAnchor(anchor, 'month', 1).getMonth(), 11);
  assert.equal(shiftPeriodAnchor(anchor, 'year', -1).getFullYear(), 2025);
  assert.equal(formatStudyDuration(14 * 3600 + 25 * 60), '14h 25m');
  assert.equal(formatStudyMinutes(90), '1h 30m');
  assert.equal(formatStudyMinutes(45), '45m');
});

test('computeStreaks, computeBestWeekdayAndPeakWindow, and buildYearlyHeatmap compute accurate productivity patterns', () => {
  const sessions: StudySessionRecord[] = [
    // Longest past streak: Nov 10, 11, 12, 13 (4 days)
    makeSession('h1', 'focus', 2026, 11, 10, 8, 40),
    makeSession('h2', 'focus', 2026, 11, 11, 9, 45),
    makeSession('h3', 'focus', 2026, 11, 12, 18, 120), // Thursday
    makeSession('h4', 'focus', 2026, 11, 13, 23, 30), // Late night
    // Current streak: Nov 24, 25, 26 (3 days)
    makeSession('c1', 'focus', 2026, 11, 24, 13, 50),
    makeSession('c2', 'focus', 2026, 11, 25, 19, 60),
    makeSession('c3', 'focus', 2026, 11, 26, 20, 150), // Thursday evening
    // Breaks mostly in Afternoon
    makeSession('b1', 'break', 2026, 11, 24, 14, 25),
    makeSession('b2', 'break', 2026, 11, 25, 15, 20),
    // Break-only day should NOT count toward focus streak
    makeSession('b3', 'break', 2026, 11, 23, 10, 15),
  ];

  const streakToday = computeStreaks(sessions, '2026-11-26');
  assert.equal(streakToday.currentStreakDays, 3);
  assert.equal(streakToday.longestStreakDays, 4);
  assert.equal(streakToday.activeDaysCount, 7);

  // Streak stays alive the next morning before today's first session
  const streakNextMorning = computeStreaks(sessions, '2026-11-27');
  assert.equal(streakNextMorning.currentStreakDays, 3);

  // Streak resets if a full day is missed
  const streakMissed = computeStreaks(sessions, '2026-11-28');
  assert.equal(streakMissed.currentStreakDays, 0);
  assert.equal(streakMissed.longestStreakDays, 4);

  const patterns = computeBestWeekdayAndPeakWindow(sessions);
  assert.equal(patterns.bestWeekday?.fullLabel, 'Thursdays');
  assert.equal(patterns.bestWeekday?.avgFocusSec, 135 * 60); // (120 + 150)/2
  assert.equal(patterns.peakFocusWindow?.id, 'evening');
  assert.equal(patterns.peakBreakWindow?.id, 'afternoon');
  assert.equal(resolvePeakWindowId(5), 'morning');
  assert.equal(resolvePeakWindowId(12), 'afternoon');
  assert.equal(resolvePeakWindowId(17), 'evening');
  assert.equal(resolvePeakWindowId(22), 'night');
  assert.equal(resolvePeakWindowId(2), 'night');

  const heatmap = buildYearlyHeatmap(sessions, '2026-11-26');
  assert.equal(heatmap.length, 52 * 7);
  const nov26 = heatmap.find((c) => c.dateKey === '2026-11-26');
  assert.ok(nov26);
  assert.equal(nov26.focusSec, 150 * 60);
  assert.equal(nov26.intensity, 4);
});

test('computeDailyGoalProgress calculates partial, exact, exceeded, and uncapped daily subject targets', () => {
  const todayKey = '2026-11-26';
  const goals: SubjectGoalRecord[] = [
    { id: 'g1', subjectName: 'Digital Image & Video Processing', notebookId: 'nb-dip', dailyTargetMinutes: 90, createdAt: 1, updatedAt: 1 },
    { id: 'g2', subjectName: 'Linear Algebra', dailyTargetMinutes: 60, createdAt: 2, updatedAt: 2 },
    { id: 'g3', subjectName: 'Thesis Deep Work', dailyTargetMinutes: 240, createdAt: 3, updatedAt: 3 },
  ];
  const sessions: StudySessionRecord[] = [
    // Matches g1 by notebookId (45m of 90m -> partial, 45m left)
    makeSession('s1', 'focus', 2026, 11, 26, 9, 45, 'DIP Notes', 'nb-dip'),
    // Break session should NOT count toward focus goal
    makeSession('s2', 'break', 2026, 11, 26, 10, 15, 'DIP Notes', 'nb-dip'),
    // Matches g2 case-insensitively (60m of 60m -> exact met)
    makeSession('s3', 'focus', 2026, 11, 26, 11, 60, 'linear algebra'),
    // Matches g3 (260m of 240m -> exceeded, capped at 100%, 0m left)
    makeSession('s4', 'focus', 2026, 11, 26, 13, 260, 'Thesis Deep Work'),
    // Yesterday's session must NOT count for today
    makeSession('s5', 'focus', 2026, 11, 25, 10, 90, 'Digital Image & Video Processing', 'nb-dip'),
  ];

  const summary = computeDailyGoalProgress(goals, sessions, todayKey);
  assert.equal(summary.items.length, 3);

  const [dip, lin, thesis] = summary.items;
  assert.equal(dip.loggedMinutes, 45);
  assert.equal(dip.remainingMinutes, 45);
  assert.equal(dip.progressPct, 50);
  assert.equal(dip.isMet, false);

  assert.equal(lin.loggedMinutes, 60);
  assert.equal(lin.remainingMinutes, 0);
  assert.equal(lin.progressPct, 100);
  assert.equal(lin.isMet, true);

  assert.equal(thesis.loggedMinutes, 260);
  assert.equal(thesis.remainingMinutes, 0);
  assert.equal(thesis.progressPct, 100);
  assert.equal(thesis.isMet, true);

  assert.equal(summary.totalTargetMinutes, 390);
  assert.equal(summary.totalCompletedMinutes, 345); // 45 + 60 + 240
  assert.equal(summary.totalRemainingMinutes, 45);
  assert.equal(summary.metCount, 2);
  assert.equal(summary.pendingCount, 1);
});

test('findDueReminders, snooze, and studyStatsService prevent duplicate firing and persist CRUD cleanly', async () => {
  resetMemoryStudyStore();
  const baseNow = 1_764_200_000_000;

  const dueTask = await createStudyTask({
    title: 'Review Fourier transforms',
    subjectName: 'Signals',
    priority: 'high',
    dueDate: '2026-11-26',
    reminderAt: baseNow - 60_000,
  });
  const futureTask = await createStudyTask({
    title: 'Read Chapter 7',
    priority: 'normal',
    reminderAt: baseNow + 300_000,
  });
  const completedTask = await createStudyTask({
    title: 'Already finished',
    reminderAt: baseNow - 120_000,
  });
  await toggleStudyTask(completedTask.id, true);

  const allTasks: StudyTaskRecord[] = await listStudyTasks();
  assert.equal(allTasks.length, 3);

  // Only the uncompleted past-due task fires
  const firstDue = findDueReminders(allTasks, baseNow);
  assert.deepEqual(firstDue.map((t) => t.id), [dueTask.id]);

  // Marking reminded prevents duplicate firing
  await markTaskReminded(dueTask.id, baseNow);
  const afterMark = findDueReminders(await listStudyTasks(), baseNow + 30_000);
  assert.equal(afterMark.length, 0);

  // Snoozing 10m schedules reminderAt = baseNow + 10m and clears remindedAt
  await snoozeTaskReminder(dueTask.id, 10, baseNow);
  assert.equal(findDueReminders(await listStudyTasks(), baseNow + 9 * 60_000).length, 1); // futureTask (+5m) is due, snoozed (+10m) not yet
  assert.deepEqual(
    findDueReminders(await listStudyTasks(), baseNow + 9 * 60_000).map((t) => t.id),
    [futureTask.id],
  );
  assert.deepEqual(
    findDueReminders(await listStudyTasks(), baseNow + 10 * 60_000).map((t) => t.id),
    [futureTask.id, dueTask.id],
  );

  // Session & Goal CRUD
  const goal = await upsertSubjectGoal({ subjectName: 'Signals', dailyTargetMinutes: 200 });
  assert.equal((await listSubjectGoals()).length, 1);
  const sess = await recordSession({
    phase: 'focus',
    startedAt: baseNow - 1800_000,
    endedAt: baseNow,
    durationSec: 1800,
    subjectName: 'Signals',
  });
  assert.equal((await listSessions())[0].id, sess.id);

  await deleteSubjectGoal(goal.id);
  await deleteStudyTask(dueTask.id);
  assert.equal((await listSubjectGoals()).length, 0);
  assert.equal((await listStudyTasks()).length, 2);
});

test('Focus Timer bridge dispatches subject start requests and enforces 60s partial session floor', () => {
  assert.equal(MIN_LOGGABLE_SESSION_SECONDS, 60);
  assert.equal(computeElapsedSessionSeconds({ remainingSeconds: 1450, totalSeconds: 1500 }, false), 50);
  assert.equal(computeElapsedSessionSeconds({ remainingSeconds: 1400, totalSeconds: 1500 }, false), 100);
  assert.equal(computeElapsedSessionSeconds({ remainingSeconds: 1, totalSeconds: 1500 }, true), 1500);

  const received: StartFocusRequest[] = [];
  const unsub = subscribeStartFocusRequests((req) => received.push(req));
  try {
    startFocusForSubject({ subjectName: '  Algorithms  ', notebookId: 'nb-alg', durationMinutes: 45 });
    assert.deepEqual(received, [{ subjectName: 'Algorithms', notebookId: 'nb-alg', durationMinutes: 45 }]);
  } finally {
    unsub();
  }
});

test('Workspace backup preserves optional studyData, remaps notebookIds, and stays backward-compatible with older backups', async () => {
  resetMemoryStudyStore();
  const baseSource: BackupSource = {
    workspace: { id: 'ws-1', name: 'Study', createdAt: 1, updatedAt: 2, isPinned: false, syncStatus: 'local', userId: null, deletedAt: null },
    folders: [],
    notebooks: [{ id: 'nb-1', workspaceId: 'ws-1', folderId: null, name: 'Physics', createdAt: 1, updatedAt: 2, order: 0, isExpanded: true, userId: null }],
    sections: [{ id: 'sec-1', notebookId: 'nb-1', name: 'Mechanics', createdAt: 1, updatedAt: 2, order: 0, isExpanded: true, userId: null }],
    pages: [{ id: 'pg-1', notebookId: 'nb-1', sectionId: 'sec-1', title: 'Page 1', createdAt: 1, updatedAt: 2, order: 0, userId: null }],
    canvases: [],
    pagePayloads: { 'pg-1': { drawing: {}, content: null } },
    canvasPayloads: {},
  };

  // 1. Older backup without studyData remains 100% valid
  const legacyBackup = buildWorkspaceBackup(baseSource, 100);
  assert.equal(legacyBackup.studyData, undefined);
  const parsedLegacy = parseWorkspaceBackup(serializeWorkspaceBackup(legacyBackup));
  assert.equal(parsedLegacy.studyData, undefined);

  // 2. Backup with studyData round-trips cleanly and remaps notebookIds
  const now = new Date(2026, 10, 26, 10, 0, 0, 0).getTime();
  await recordSession({ phase: 'focus', startedAt: now - 1500_000, endedAt: now, durationSec: 1500, subjectName: 'Physics', notebookId: 'nb-1' });
  await upsertSubjectGoal({ subjectName: 'Physics', notebookId: 'nb-1', dailyTargetMinutes: 90 });
  await createStudyTask({ title: 'Solve kinematics set', subjectName: 'Physics', notebookId: 'nb-1', priority: 'high', dueDate: '2026-11-26' });

  const exportedStudy = await exportStudyBackupData();
  assert.ok(exportedStudy);
  const withStudy = buildWorkspaceBackup({ ...baseSource, studyData: exportedStudy }, 200);
  const parsedWithStudy = parseWorkspaceBackup(serializeWorkspaceBackup(withStudy));
  assert.equal(parsedWithStudy.studyData?.sessions.length, 1);
  assert.equal(parsedWithStudy.studyData?.subjectGoals.length, 1);
  assert.equal(parsedWithStudy.studyData?.studyTasks.length, 1);

  const remapped = remapWorkspaceBackup(parsedWithStudy, { idFactory: (prefix) => `${prefix}-remapped` });
  const newNotebookId = remapped.notebooks[0].id;
  assert.notEqual(newNotebookId, 'nb-1');
  assert.equal(remapped.studyData?.sessions[0].notebookId, newNotebookId);
  assert.equal(remapped.studyData?.subjectGoals[0].notebookId, newNotebookId);
  assert.equal(remapped.studyData?.studyTasks[0].notebookId, newNotebookId);

  // 3. Re-import restores cleanly into studyStatsDb
  resetMemoryStudyStore();
  await importStudyBackupData(remapped.studyData!);
  assert.equal((await listSessions()).length, 1);
  assert.equal((await listSubjectGoals()).length, 1);
  assert.equal((await listStudyTasks()).length, 1);
});

test('Library rail wiring, lazy dashboard loading, and idle-gated reminder watcher isolation are intact', async () => {
  const [librarySrc, watcherSrc, appShellSrc, controlSrc] = await Promise.all([
    readSource('../src/components/library/LibraryWorkspace.tsx'),
    readSource('../src/components/layout/StudyReminderWatcher.tsx'),
    readSource('../src/components/layout/AppShell.tsx'),
    readSource('../src/components/layout/FocusTimerControl.tsx'),
  ]);

  assert.match(librarySrc, /id: 'study', label: 'Study & Stats'/);
  assert.match(librarySrc, /const StudyStatsDashboard = lazy\(\(\) => import\('\.\/StudyStatsDashboard'\)\)/);
  assert.match(watcherSrc, /isUserInteracting\(\)/);
  assert.match(watcherSrc, /waitUntilUserIdle\(/);
  assert.match(watcherSrc, /playFocusTimerChime\(/);
  assert.match(appShellSrc, /<StudyReminderWatcher \/>/);
  assert.match(controlSrc, /subscribeStartFocusRequests\(/);
  assert.match(controlSrc, /recordSession\(/);
});
