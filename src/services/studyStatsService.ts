import {
  getMemoryStudyStore,
  getStudyStatsDb,
  type StudyBackupPayload,
  type StudySessionPhase,
  type StudySessionRecord,
  type StudyTaskPriority,
  type StudyTaskRecord,
  type SubjectGoalRecord,
} from '../lib/studyStatsDb.ts';
import { toLocalDateKey, validateStudyBackupPayload } from '../lib/studyStatsAnalytics.ts';

export { validateStudyBackupPayload };

export const DEFAULT_STUDY_SUBJECT_NAME = 'General Study';

const listeners = new Set<() => void>();

function notifyStudyStatsChanged(): void {
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch {
      // Never break sibling subscribers
    }
  }
}

export function subscribeStudyStats(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

let idCounter = 0;
function makeStudyId(prefix: string): string {
  idCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${idCounter}-${Math.random().toString(36).slice(2, 6)}`;
}

function cleanSubjectName(raw?: string | null): string {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  return trimmed.length > 0 ? trimmed.slice(0, 120) : DEFAULT_STUDY_SUBJECT_NAME;
}

function cleanOptionalText(raw?: string | null, maxLen = 120): string | undefined {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  return trimmed.length > 0 ? trimmed.slice(0, maxLen) : undefined;
}

function normalizePriority(raw: unknown): StudyTaskPriority {
  if (raw === 'low' || raw === 'high' || raw === 'normal') return raw;
  return 'normal';
}

export interface RecordSessionInput {
  id?: string;
  phase: StudySessionPhase;
  startedAt: number;
  endedAt: number;
  durationSec: number;
  notebookId?: string;
  subjectName?: string;
}

export async function recordSession(input: RecordSessionInput): Promise<StudySessionRecord> {
  const durationSec = Math.round(Number(input.durationSec));
  if (!Number.isFinite(durationSec) || durationSec < 1) {
    throw new Error('Study session duration must be at least 1 second.');
  }
  const endedAt = Number.isFinite(input.endedAt) ? Math.round(input.endedAt) : Date.now();
  const startedAt = Number.isFinite(input.startedAt)
    ? Math.min(endedAt, Math.round(input.startedAt))
    : Math.max(0, endedAt - durationSec * 1000);
  const anchorDate = new Date(startedAt);
  const record: StudySessionRecord = {
    id: cleanOptionalText(input.id, 96) ?? makeStudyId('study-session'),
    phase: input.phase === 'break' ? 'break' : 'focus',
    startedAt,
    endedAt,
    durationSec,
    dateKey: toLocalDateKey(anchorDate),
    dayOfWeek: anchorDate.getDay(),
    hourOfDay: anchorDate.getHours(),
    ...(cleanOptionalText(input.notebookId, 96) ? { notebookId: cleanOptionalText(input.notebookId, 96) } : {}),
    subjectName: cleanSubjectName(input.subjectName),
  };

  const db = getStudyStatsDb();
  if (db) {
    await db.sessions.put(record);
  } else {
    getMemoryStudyStore().sessions.set(record.id, record);
  }
  notifyStudyStatsChanged();
  return record;
}

export async function listSessions(): Promise<StudySessionRecord[]> {
  const db = getStudyStatsDb();
  const rows = db
    ? await db.sessions.toArray()
    : [...getMemoryStudyStore().sessions.values()];
  return rows.sort((a, b) => b.startedAt - a.startedAt);
}

export async function deleteSession(id: string): Promise<void> {
  const cleanId = id.trim();
  if (!cleanId) return;
  const db = getStudyStatsDb();
  if (db) await db.sessions.delete(cleanId);
  else getMemoryStudyStore().sessions.delete(cleanId);
  notifyStudyStatsChanged();
}

export interface UpsertSubjectGoalInput {
  id?: string;
  subjectName: string;
  notebookId?: string;
  dailyTargetMinutes: number;
  colorToken?: string;
}

export async function upsertSubjectGoal(input: UpsertSubjectGoalInput): Promise<SubjectGoalRecord> {
  const subjectName = typeof input.subjectName === 'string' ? input.subjectName.trim().slice(0, 120) : '';
  if (!subjectName) {
    throw new Error('Subject name is required for a study goal.');
  }
  const target = Math.round(Number(input.dailyTargetMinutes));
  if (!Number.isFinite(target) || target < 1) {
    throw new Error('Daily target must be at least 1 minute.');
  }
  const now = Date.now();
  const db = getStudyStatsDb();
  const existing = input.id
    ? (db ? await db.subjectGoals.get(input.id) : getMemoryStudyStore().subjectGoals.get(input.id))
    : undefined;

  const record: SubjectGoalRecord = {
    id: existing?.id ?? cleanOptionalText(input.id, 96) ?? makeStudyId('study-goal'),
    subjectName,
    ...(cleanOptionalText(input.notebookId, 96) ? { notebookId: cleanOptionalText(input.notebookId, 96) } : {}),
    dailyTargetMinutes: target,
    ...(cleanOptionalText(input.colorToken, 48) ? { colorToken: cleanOptionalText(input.colorToken, 48) } : {}),
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };

  if (db) await db.subjectGoals.put(record);
  else getMemoryStudyStore().subjectGoals.set(record.id, record);
  notifyStudyStatsChanged();
  return record;
}

export async function listSubjectGoals(): Promise<SubjectGoalRecord[]> {
  const db = getStudyStatsDb();
  const rows = db
    ? await db.subjectGoals.toArray()
    : [...getMemoryStudyStore().subjectGoals.values()];
  return rows.sort((a, b) => a.createdAt - b.createdAt);
}

export async function deleteSubjectGoal(id: string): Promise<void> {
  const cleanId = id.trim();
  if (!cleanId) return;
  const db = getStudyStatsDb();
  if (db) await db.subjectGoals.delete(cleanId);
  else getMemoryStudyStore().subjectGoals.delete(cleanId);
  notifyStudyStatsChanged();
}

export interface CreateStudyTaskInput {
  id?: string;
  title: string;
  subjectName?: string;
  notebookId?: string;
  priority?: StudyTaskPriority;
  dueDate?: string;
  reminderAt?: number | null;
}

export async function createStudyTask(input: CreateStudyTaskInput): Promise<StudyTaskRecord> {
  const title = typeof input.title === 'string' ? input.title.trim().slice(0, 200) : '';
  if (!title) {
    throw new Error('Task title is required.');
  }
  const dueDate = input.dueDate && /^\d{4}-\d{2}-\d{2}$/.test(input.dueDate.trim())
    ? input.dueDate.trim()
    : undefined;
  const reminderAt = typeof input.reminderAt === 'number' && Number.isFinite(input.reminderAt)
    ? Math.round(input.reminderAt)
    : null;

  const record: StudyTaskRecord = {
    id: cleanOptionalText(input.id, 96) ?? makeStudyId('study-task'),
    title,
    ...(cleanOptionalText(input.subjectName, 120) ? { subjectName: cleanOptionalText(input.subjectName, 120) } : {}),
    ...(cleanOptionalText(input.notebookId, 96) ? { notebookId: cleanOptionalText(input.notebookId, 96) } : {}),
    priority: normalizePriority(input.priority),
    ...(dueDate ? { dueDate } : {}),
    reminderAt,
    remindedAt: null,
    completed: false,
    completedAt: null,
    createdAt: Date.now(),
  };

  const db = getStudyStatsDb();
  if (db) await db.studyTasks.put(record);
  else getMemoryStudyStore().studyTasks.set(record.id, record);
  notifyStudyStatsChanged();
  return record;
}

export interface UpdateStudyTaskPatch {
  title?: string;
  subjectName?: string | null;
  notebookId?: string | null;
  priority?: StudyTaskPriority;
  dueDate?: string | null;
  reminderAt?: number | null;
  remindedAt?: number | null;
  completed?: boolean;
}

export async function updateStudyTask(id: string, patch: UpdateStudyTaskPatch): Promise<StudyTaskRecord | null> {
  const cleanId = id.trim();
  if (!cleanId) return null;
  const db = getStudyStatsDb();
  const existing = db
    ? await db.studyTasks.get(cleanId)
    : getMemoryStudyStore().studyTasks.get(cleanId);
  if (!existing) return null;

  const nextTitle = patch.title !== undefined ? patch.title.trim().slice(0, 200) : existing.title;
  if (!nextTitle) {
    throw new Error('Task title cannot be empty.');
  }

  const nextCompleted = patch.completed !== undefined ? Boolean(patch.completed) : existing.completed;
  const nextReminderAt = patch.reminderAt !== undefined
    ? (typeof patch.reminderAt === 'number' && Number.isFinite(patch.reminderAt) ? Math.round(patch.reminderAt) : null)
    : existing.reminderAt ?? null;

  // Reset remindedAt if the user rescheduled a reminder to a new timestamp
  const reminderChanged = patch.reminderAt !== undefined && nextReminderAt !== (existing.reminderAt ?? null);
  const nextRemindedAt = patch.remindedAt !== undefined
    ? patch.remindedAt
    : reminderChanged
      ? null
      : existing.remindedAt ?? null;

  const nextSubject = patch.subjectName !== undefined
    ? cleanOptionalText(patch.subjectName, 120)
    : existing.subjectName;
  const nextNotebook = patch.notebookId !== undefined
    ? cleanOptionalText(patch.notebookId, 96)
    : existing.notebookId;
  const nextDueDate = patch.dueDate !== undefined
    ? (patch.dueDate && /^\d{4}-\d{2}-\d{2}$/.test(patch.dueDate.trim()) ? patch.dueDate.trim() : undefined)
    : existing.dueDate;

  const updated: StudyTaskRecord = {
    ...existing,
    title: nextTitle,
    subjectName: nextSubject,
    notebookId: nextNotebook,
    priority: patch.priority !== undefined ? normalizePriority(patch.priority) : existing.priority,
    dueDate: nextDueDate,
    reminderAt: nextReminderAt,
    remindedAt: nextRemindedAt,
    completed: nextCompleted,
    completedAt: nextCompleted ? (existing.completedAt ?? Date.now()) : null,
  };

  if (db) await db.studyTasks.put(updated);
  else getMemoryStudyStore().studyTasks.set(updated.id, updated);
  notifyStudyStatsChanged();
  return updated;
}

export async function toggleStudyTask(id: string, completed?: boolean): Promise<StudyTaskRecord | null> {
  const db = getStudyStatsDb();
  const existing = db
    ? await db.studyTasks.get(id)
    : getMemoryStudyStore().studyTasks.get(id);
  if (!existing) return null;
  return updateStudyTask(id, { completed: completed ?? !existing.completed });
}

export async function markTaskReminded(id: string, remindedAt = Date.now()): Promise<StudyTaskRecord | null> {
  return updateStudyTask(id, { remindedAt: Math.round(remindedAt) });
}

export async function snoozeTaskReminder(
  id: string,
  snoozeMinutes = 10,
  now = Date.now(),
): Promise<StudyTaskRecord | null> {
  const mins = Math.max(1, Math.round(snoozeMinutes));
  return updateStudyTask(id, {
    reminderAt: Math.round(now + mins * 60_000),
    remindedAt: null,
  });
}

export async function listStudyTasks(): Promise<StudyTaskRecord[]> {
  const db = getStudyStatsDb();
  const rows = db
    ? await db.studyTasks.toArray()
    : [...getMemoryStudyStore().studyTasks.values()];
  return rows.sort((a, b) => Number(a.completed) - Number(b.completed) || b.createdAt - a.createdAt);
}

export async function deleteStudyTask(id: string): Promise<void> {
  const cleanId = id.trim();
  if (!cleanId) return;
  const db = getStudyStatsDb();
  if (db) await db.studyTasks.delete(cleanId);
  else getMemoryStudyStore().studyTasks.delete(cleanId);
  notifyStudyStatsChanged();
}

export async function loadStudyDashboardSnapshot(): Promise<StudyBackupPayload> {
  const [sessions, subjectGoals, studyTasks] = await Promise.all([
    listSessions(),
    listSubjectGoals(),
    listStudyTasks(),
  ]);
  return { sessions, subjectGoals, studyTasks };
}

export async function exportStudyBackupData(): Promise<StudyBackupPayload | undefined> {
  const snapshot = await loadStudyDashboardSnapshot();
  if (snapshot.sessions.length === 0 && snapshot.subjectGoals.length === 0 && snapshot.studyTasks.length === 0) {
    return undefined;
  }
  return snapshot;
}

export async function importStudyBackupData(payload: StudyBackupPayload): Promise<void> {
  const validated = validateStudyBackupPayload(payload);
  const db = getStudyStatsDb();
  if (db) {
    await db.transaction('rw', db.sessions, db.subjectGoals, db.studyTasks, async () => {
      if (validated.sessions.length > 0) await db.sessions.bulkPut(validated.sessions);
      if (validated.subjectGoals.length > 0) await db.subjectGoals.bulkPut(validated.subjectGoals);
      if (validated.studyTasks.length > 0) await db.studyTasks.bulkPut(validated.studyTasks);
    });
  } else {
    const mem = getMemoryStudyStore();
    for (const s of validated.sessions) mem.sessions.set(s.id, s);
    for (const g of validated.subjectGoals) mem.subjectGoals.set(g.id, g);
    for (const t of validated.studyTasks) mem.studyTasks.set(t.id, t);
  }
  notifyStudyStatsChanged();
}
