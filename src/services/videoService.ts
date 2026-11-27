// ============================================
// Panvas — Lecture Video & Timestamp Service
// CRUD, Progress Persistence, Pub/Sub & Metadata-Only Backup Adapter
// ============================================

import {
  getMemoryVideosStore,
  getVideoDb,
  releaseVideoObjectUrl,
  type LectureVideoRecord,
  type VideoLecturesBackupPayload,
  type VideoTimestampNote,
} from '../lib/videoDb.ts';
import {
  VIDEO_SOFT_SIZE_WARN_BYTES,
  clampPlaybackRate,
  parseYouTubeUrl,
} from '../lib/videoUtils.ts';
import {
  registerVideoBackupAdapter,
  type BackupEntityIdMaps,
  type VideoBackupAdapter,
} from './backup/backupExtensions.ts';

const listeners = new Set<() => void>();

function notifyVideosChanged(): void {
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch {
      // Never break sibling subscribers
    }
  }
}

export function subscribeVideos(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

let idCounter = 0;
function makeVideoId(prefix: string): string {
  idCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${idCounter}-${Math.random().toString(36).slice(2, 6)}`;
}

function stripBlob(record: LectureVideoRecord): Omit<LectureVideoRecord, 'blob'> {
  const { blob: _ignored, ...metadata } = record;
  return { ...metadata };
}

function cloneVideoRecord(record: LectureVideoRecord): LectureVideoRecord {
  // Keep Blob reference intact instead of JSON-cloning binary data
  return { ...record };
}

function cloneTimestampNote(note: VideoTimestampNote): VideoTimestampNote {
  return { ...note };
}

export interface CreateYouTubeVideoInput {
  workspaceId: string;
  url: string;
  title?: string;
  notebookId?: string | null;
  sectionId?: string | null;
}

export interface CreateLocalVideoInput {
  workspaceId: string;
  file: Blob & { name?: string; type?: string; size?: number };
  title?: string;
  notebookId?: string | null;
  sectionId?: string | null;
}

export interface CreateLocalVideoResult {
  video: LectureVideoRecord;
  sizeWarning?: string;
}

export async function createYouTubeVideo(input: CreateYouTubeVideoInput): Promise<LectureVideoRecord> {
  const workspaceId = input.workspaceId?.trim();
  if (!workspaceId) throw new Error('Workspace ID is required.');

  const parsed = parseYouTubeUrl(input.url);
  if (!parsed) {
    throw new Error('Please enter a valid YouTube URL (youtube.com or youtu.be).');
  }

  const now = Date.now();
  const title = input.title?.trim() || `YouTube Lecture (${parsed.videoId})`;
  const record: LectureVideoRecord = {
    id: makeVideoId('vid'),
    workspaceId,
    notebookId: input.notebookId ?? null,
    sectionId: input.sectionId ?? null,
    title: title.slice(0, 160),
    sourceType: 'youtube',
    youtubeId: parsed.videoId,
    youtubeUrl: input.url.trim(),
    lastPositionSec: parsed.startSec ?? 0,
    playbackRate: 1,
    createdAt: now,
    updatedAt: now,
  };

  const db = getVideoDb();
  if (db) {
    await db.videos.put(record);
  } else {
    getMemoryVideosStore().videos.set(record.id, record);
  }
  notifyVideosChanged();
  return cloneVideoRecord(record);
}

export async function createLocalVideo(input: CreateLocalVideoInput): Promise<CreateLocalVideoResult> {
  const workspaceId = input.workspaceId?.trim();
  if (!workspaceId) throw new Error('Workspace ID is required.');
  if (!input.file) throw new Error('A local video file is required.');

  const fileSizeBytes = typeof input.file.size === 'number' ? input.file.size : undefined;
  const fileName = typeof input.file.name === 'string' && input.file.name.trim()
    ? input.file.name.trim()
    : 'lecture-video.mp4';
  const baseName = fileName.replace(/\.[^/.]+$/, '').trim();
  const title = (input.title?.trim() || baseName || 'Local Lecture Video').slice(0, 160);
  const now = Date.now();

  const record: LectureVideoRecord = {
    id: makeVideoId('vid'),
    workspaceId,
    notebookId: input.notebookId ?? null,
    sectionId: input.sectionId ?? null,
    title,
    sourceType: 'local-blob',
    fileName,
    fileSizeBytes,
    mimeType: input.file.type || 'video/mp4',
    blob: input.file,
    lastPositionSec: 0,
    playbackRate: 1,
    createdAt: now,
    updatedAt: now,
  };

  const db = getVideoDb();
  if (db) {
    await db.videos.put(record);
  } else {
    getMemoryVideosStore().videos.set(record.id, record);
  }
  notifyVideosChanged();

  const sizeWarning =
    fileSizeBytes !== undefined && fileSizeBytes > VIDEO_SOFT_SIZE_WARN_BYTES
      ? `This video is ${(fileSizeBytes / (1024 * 1024)).toFixed(0)} MB. Large files may approach browser storage quotas.`
      : undefined;

  return { video: cloneVideoRecord(record), sizeWarning };
}

export async function relinkLocalVideoBlob(
  videoId: string,
  file: Blob & { name?: string; type?: string; size?: number },
): Promise<LectureVideoRecord> {
  const existing = await getVideo(videoId);
  if (!existing) throw new Error(`Video "${videoId}" not found.`);
  if (existing.sourceType !== 'local-blob') {
    throw new Error('Only local videos can have a local file relinked.');
  }

  releaseVideoObjectUrl(videoId, true);
  const updated: LectureVideoRecord = {
    ...existing,
    blob: file,
    fileName: typeof file.name === 'string' && file.name.trim() ? file.name.trim() : existing.fileName,
    fileSizeBytes: typeof file.size === 'number' ? file.size : existing.fileSizeBytes,
    mimeType: file.type || existing.mimeType || 'video/mp4',
    updatedAt: Date.now(),
  };

  const db = getVideoDb();
  if (db) {
    await db.videos.put(updated);
  } else {
    getMemoryVideosStore().videos.set(updated.id, updated);
  }
  notifyVideosChanged();
  return cloneVideoRecord(updated);
}

export async function listVideos(workspaceId?: string): Promise<LectureVideoRecord[]> {
  const db = getVideoDb();
  const rows = db
    ? (workspaceId
        ? await db.videos.where('workspaceId').equals(workspaceId).toArray()
        : await db.videos.toArray())
    : [...getMemoryVideosStore().videos.values()].filter(
        v => !workspaceId || v.workspaceId === workspaceId,
      );

  return rows
    .map(cloneVideoRecord)
    .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
}

export async function getVideo(videoId: string): Promise<LectureVideoRecord | undefined> {
  if (!videoId) return undefined;
  const db = getVideoDb();
  const found = db ? await db.videos.get(videoId) : getMemoryVideosStore().videos.get(videoId);
  return found ? cloneVideoRecord(found) : undefined;
}

export async function renameVideo(videoId: string, title: string): Promise<LectureVideoRecord> {
  const trimmed = title.trim();
  if (!trimmed) throw new Error('Video title cannot be empty.');
  const existing = await getVideo(videoId);
  if (!existing) throw new Error(`Video "${videoId}" not found.`);

  const updated: LectureVideoRecord = {
    ...existing,
    title: trimmed.slice(0, 160),
    updatedAt: Date.now(),
  };
  const db = getVideoDb();
  if (db) {
    await db.videos.put(updated);
  } else {
    getMemoryVideosStore().videos.set(updated.id, updated);
  }
  notifyVideosChanged();
  return cloneVideoRecord(updated);
}

export async function updateVideoProgress(
  videoId: string,
  progress: { lastPositionSec?: number; durationSec?: number; playbackRate?: number },
): Promise<LectureVideoRecord | undefined> {
  const existing = await getVideo(videoId);
  if (!existing) return undefined;

  const nextPos =
    typeof progress.lastPositionSec === 'number' && Number.isFinite(progress.lastPositionSec)
      ? Math.max(0, progress.lastPositionSec)
      : existing.lastPositionSec;
  const nextDuration =
    typeof progress.durationSec === 'number' && Number.isFinite(progress.durationSec) && progress.durationSec > 0
      ? progress.durationSec
      : existing.durationSec;
  const nextRate =
    typeof progress.playbackRate === 'number'
      ? clampPlaybackRate(progress.playbackRate)
      : existing.playbackRate;

  const updated: LectureVideoRecord = {
    ...existing,
    lastPositionSec: nextPos,
    durationSec: nextDuration,
    playbackRate: nextRate,
    updatedAt: Date.now(),
  };

  const db = getVideoDb();
  if (db) {
    await db.videos.put(updated);
  } else {
    getMemoryVideosStore().videos.set(updated.id, updated);
  }
  // Progress saves intentionally do NOT broadcast global UI refreshes when position ticks;
  // metadata/rate changes are read fresh when lists reopen.
  return cloneVideoRecord(updated);
}

export async function deleteVideo(videoId: string): Promise<void> {
  if (!videoId) return;
  releaseVideoObjectUrl(videoId, true);

  const db = getVideoDb();
  if (db) {
    await db.transaction('rw', db.videos, db.timestamps, async () => {
      await db.videos.delete(videoId);
      await db.timestamps.where('videoId').equals(videoId).delete();
    });
  } else {
    const store = getMemoryVideosStore();
    store.videos.delete(videoId);
    for (const [tsId, note] of store.timestamps.entries()) {
      if (note.videoId === videoId) store.timestamps.delete(tsId);
    }
  }
  notifyVideosChanged();
}

export async function listTimestamps(videoId: string): Promise<VideoTimestampNote[]> {
  if (!videoId) return [];
  const db = getVideoDb();
  const rows = db
    ? await db.timestamps.where('videoId').equals(videoId).toArray()
    : [...getMemoryVideosStore().timestamps.values()].filter(t => t.videoId === videoId);

  return rows
    .map(cloneTimestampNote)
    .sort((a, b) => a.timeSec - b.timeSec || a.createdAt - b.createdAt);
}

export async function listTimestampsForWorkspace(workspaceId: string): Promise<VideoTimestampNote[]> {
  if (!workspaceId) return [];
  const db = getVideoDb();
  const rows = db
    ? await db.timestamps.where('workspaceId').equals(workspaceId).toArray()
    : [...getMemoryVideosStore().timestamps.values()].filter(t => t.workspaceId === workspaceId);
  return rows.map(cloneTimestampNote);
}

export async function addTimestampNote(input: {
  videoId: string;
  workspaceId: string;
  timeSec: number;
  label: string;
  notebookId?: string | null;
  pageId?: string | null;
}): Promise<VideoTimestampNote> {
  const videoId = input.videoId?.trim();
  const workspaceId = input.workspaceId?.trim();
  if (!videoId || !workspaceId) {
    throw new Error('Video ID and Workspace ID are required.');
  }
  const timeSec = Number.isFinite(input.timeSec) ? Math.max(0, Math.floor(input.timeSec)) : 0;
  const label = input.label?.trim() || 'Bookmark';

  const note: VideoTimestampNote = {
    id: makeVideoId('vts'),
    videoId,
    workspaceId,
    timeSec,
    label: label.slice(0, 280),
    notebookId: input.notebookId ?? null,
    pageId: input.pageId ?? null,
    createdAt: Date.now(),
  };

  const db = getVideoDb();
  if (db) {
    await db.timestamps.put(note);
  } else {
    getMemoryVideosStore().timestamps.set(note.id, note);
  }
  notifyVideosChanged();
  return cloneTimestampNote(note);
}

export async function deleteTimestampNote(timestampId: string): Promise<void> {
  if (!timestampId) return;
  const db = getVideoDb();
  if (db) {
    await db.timestamps.delete(timestampId);
  } else {
    getMemoryVideosStore().timestamps.delete(timestampId);
  }
  notifyVideosChanged();
}

export function validateVideoBackupPayload(input: unknown): VideoLecturesBackupPayload {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Backup videoLectures must be an object.');
  }
  const raw = input as Partial<VideoLecturesBackupPayload>;
  if (!Array.isArray(raw.videos) || !Array.isArray(raw.timestamps)) {
    throw new Error('Backup videoLectures must contain videos and timestamps arrays.');
  }

  const videos: Array<Omit<LectureVideoRecord, 'blob'>> = [];
  for (const item of raw.videos) {
    if (!item || typeof item !== 'object') {
      throw new Error('Backup contains an invalid lecture video record.');
    }
    const rec = item as Partial<LectureVideoRecord>;
    if (
      typeof rec.id !== 'string' ||
      typeof rec.workspaceId !== 'string' ||
      typeof rec.title !== 'string' ||
      (rec.sourceType !== 'youtube' && rec.sourceType !== 'local-blob')
    ) {
      throw new Error('Backup lecture video is missing required fields.');
    }
    videos.push(
      stripBlob({
        id: rec.id,
        workspaceId: rec.workspaceId,
        notebookId: rec.notebookId ?? null,
        sectionId: rec.sectionId ?? null,
        title: rec.title,
        sourceType: rec.sourceType,
        youtubeId: typeof rec.youtubeId === 'string' ? rec.youtubeId : undefined,
        youtubeUrl: typeof rec.youtubeUrl === 'string' ? rec.youtubeUrl : undefined,
        fileName: typeof rec.fileName === 'string' ? rec.fileName : undefined,
        fileSizeBytes: typeof rec.fileSizeBytes === 'number' ? rec.fileSizeBytes : undefined,
        mimeType: typeof rec.mimeType === 'string' ? rec.mimeType : undefined,
        durationSec: typeof rec.durationSec === 'number' ? rec.durationSec : undefined,
        lastPositionSec: typeof rec.lastPositionSec === 'number' && Number.isFinite(rec.lastPositionSec) ? Math.max(0, rec.lastPositionSec) : 0,
        playbackRate: typeof rec.playbackRate === 'number' ? clampPlaybackRate(rec.playbackRate) : 1,
        createdAt: typeof rec.createdAt === 'number' ? rec.createdAt : Date.now(),
        updatedAt: typeof rec.updatedAt === 'number' ? rec.updatedAt : Date.now(),
      }),
    );
  }

  const timestamps: VideoTimestampNote[] = [];
  for (const item of raw.timestamps) {
    if (!item || typeof item !== 'object') {
      throw new Error('Backup contains an invalid video timestamp note.');
    }
    const note = item as Partial<VideoTimestampNote>;
    if (
      typeof note.id !== 'string' ||
      typeof note.videoId !== 'string' ||
      typeof note.workspaceId !== 'string' ||
      typeof note.timeSec !== 'number' ||
      !Number.isFinite(note.timeSec)
    ) {
      throw new Error('Backup video timestamp note is missing required fields.');
    }
    timestamps.push({
      id: note.id,
      videoId: note.videoId,
      workspaceId: note.workspaceId,
      timeSec: Math.max(0, Math.floor(note.timeSec)),
      label: typeof note.label === 'string' ? note.label : '',
      notebookId: note.notebookId ?? null,
      pageId: note.pageId ?? null,
      createdAt: typeof note.createdAt === 'number' ? note.createdAt : Date.now(),
    });
  }

  return { videos, timestamps };
}

export function remapVideoBackupPayload(
  payload: { videos: readonly unknown[]; timestamps: readonly unknown[] },
  workspaceIdMap: ReadonlyMap<string, string>,
  idFactory: (prefix: string) => string,
  now: number,
  entityMaps?: BackupEntityIdMaps,
): VideoLecturesBackupPayload {
  const validated = validateVideoBackupPayload(payload);
  const videoIdMap = new Map<string, string>();

  const videos = validated.videos.map((v) => {
    const newId = idFactory('vid');
    videoIdMap.set(v.id, newId);
    const nextNotebookId = v.notebookId ? (entityMaps?.notebooks?.get(v.notebookId) ?? null) : null;
    const nextSectionId = v.sectionId ? (entityMaps?.sections?.get(v.sectionId) ?? null) : null;
    return stripBlob({
      ...v,
      id: newId,
      workspaceId: workspaceIdMap.get(v.workspaceId) ?? v.workspaceId,
      notebookId: nextNotebookId,
      sectionId: nextNotebookId ? nextSectionId : null,
      updatedAt: now,
    });
  });

  const timestamps = validated.timestamps
    .filter((t) => videoIdMap.has(t.videoId))
    .map((t) => ({
      ...t,
      id: idFactory('vts'),
      videoId: videoIdMap.get(t.videoId)!,
      workspaceId: workspaceIdMap.get(t.workspaceId) ?? t.workspaceId,
      notebookId: t.notebookId ? (entityMaps?.notebooks?.get(t.notebookId) ?? null) : null,
      pageId: t.pageId ? (entityMaps?.pages?.get(t.pageId) ?? null) : null,
    }));

  return { videos, timestamps };
}

export function createVideoBackupAdapter(): VideoBackupAdapter {
  return {
    validate: (input: unknown) => validateVideoBackupPayload(input),
    remap: (payload, workspaceIdMap, idFactory, now, entityMaps) =>
      remapVideoBackupPayload(payload, workspaceIdMap, idFactory, now, entityMaps),
    exportForWorkspace: async (workspaceId: string) => {
      const [videos, timestamps] = await Promise.all([
        listVideos(workspaceId),
        listTimestampsForWorkspace(workspaceId),
      ]);
      if (videos.length === 0 && timestamps.length === 0) return null;
      return {
        videos: videos.map(stripBlob),
        timestamps,
      };
    },
    importForWorkspace: async (payload) => {
      const validated = validateVideoBackupPayload(payload);
      const db = getVideoDb();
      if (db) {
        await db.transaction('rw', db.videos, db.timestamps, async () => {
          for (const v of validated.videos) {
            await db.videos.put(stripBlob(v));
          }
          for (const t of validated.timestamps) {
            await db.timestamps.put(t);
          }
        });
      } else {
        const store = getMemoryVideosStore();
        for (const v of validated.videos) {
          store.videos.set(v.id, stripBlob(v));
        }
        for (const t of validated.timestamps) {
          store.timestamps.set(t.id, t);
        }
      }
      notifyVideosChanged();
    },
  };
}

export function ensureVideoBackupRegistered(): void {
  registerVideoBackupAdapter(createVideoBackupAdapter());
}

ensureVideoBackupRegistered();
