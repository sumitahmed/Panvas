import Dexie, { type Table } from 'dexie';

export type StudySessionPhase = 'focus' | 'break';
export type StudyTaskPriority = 'low' | 'normal' | 'high';

export interface StudySessionRecord {
  id: string;
  phase: StudySessionPhase;
  startedAt: number;
  endedAt: number;
  durationSec: number;
  dateKey: string; // 'YYYY-MM-DD' local
  dayOfWeek: number; // 0 (Sun) - 6 (Sat)
  hourOfDay: number; // 0 - 23
  notebookId?: string;
  subjectName: string;
}

export interface SubjectGoalRecord {
  id: string;
  subjectName: string;
  notebookId?: string;
  dailyTargetMinutes: number;
  colorToken?: string;
  createdAt: number;
  updatedAt: number;
}

export interface StudyTaskRecord {
  id: string;
  title: string;
  subjectName?: string;
  notebookId?: string;
  priority: StudyTaskPriority;
  dueDate?: string; // 'YYYY-MM-DD'
  reminderAt?: number | null;
  remindedAt?: number | null;
  completed: boolean;
  completedAt?: number | null;
  createdAt: number;
}

export interface StudyBackupPayload {
  sessions: StudySessionRecord[];
  subjectGoals: SubjectGoalRecord[];
  studyTasks: StudyTaskRecord[];
}

export class PanvasStudyStatsDatabase extends Dexie {
  sessions!: Table<StudySessionRecord, string>;
  subjectGoals!: Table<SubjectGoalRecord, string>;
  studyTasks!: Table<StudyTaskRecord, string>;

  constructor() {
    super('panvas-study-stats');
    this.version(1).stores({
      sessions: 'id, dateKey, phase, startedAt, endedAt, subjectName, notebookId',
      subjectGoals: 'id, subjectName, notebookId, updatedAt',
      studyTasks: 'id, completed, dueDate, reminderAt, subjectName, createdAt',
    });
  }
}

let dbInstance: PanvasStudyStatsDatabase | null = null;
let dbUnavailable = false;

export function getStudyStatsDb(): PanvasStudyStatsDatabase | null {
  if (dbUnavailable) return null;
  if (dbInstance) return dbInstance;
  if (typeof indexedDB === 'undefined') {
    dbUnavailable = true;
    return null;
  }
  try {
    dbInstance = new PanvasStudyStatsDatabase();
    return dbInstance;
  } catch {
    dbUnavailable = true;
    return null;
  }
}

export interface MemoryStudyStore {
  sessions: Map<string, StudySessionRecord>;
  subjectGoals: Map<string, SubjectGoalRecord>;
  studyTasks: Map<string, StudyTaskRecord>;
}

const memoryStore: MemoryStudyStore = {
  sessions: new Map(),
  subjectGoals: new Map(),
  studyTasks: new Map(),
};

export function getMemoryStudyStore(): MemoryStudyStore {
  return memoryStore;
}

export function resetMemoryStudyStore(): void {
  memoryStore.sessions.clear();
  memoryStore.subjectGoals.clear();
  memoryStore.studyTasks.clear();
}
