// ============================================
// Panvas — Isolated Lecture Video Database (`panvas-videos`)
// Includes Node/SSR in-memory fallback + ref-counted Blob URL registry
// ============================================

import Dexie, { type Table } from 'dexie';

export type LectureVideoSourceType = 'local-blob' | 'youtube';

export interface LectureVideoRecord {
  id: string;
  workspaceId: string;
  notebookId?: string | null;
  sectionId?: string | null;
  title: string;
  sourceType: LectureVideoSourceType;
  youtubeId?: string;
  youtubeUrl?: string;
  fileName?: string;
  fileSizeBytes?: number;
  mimeType?: string;
  blob?: Blob;             // Stored locally in panvas-videos IndexedDB; NEVER serialized into JSON backups!
  durationSec?: number;
  lastPositionSec: number;
  playbackRate: number;    // default 1
  createdAt: number;
  updatedAt: number;
}

export interface VideoTimestampNote {
  id: string;
  videoId: string;
  workspaceId: string;
  timeSec: number;
  label: string;
  notebookId?: string | null;
  pageId?: string | null;
  createdAt: number;
}

export interface VideoLecturesBackupPayload {
  videos: Array<Omit<LectureVideoRecord, 'blob'>>; // Metadata only — zero binary blobs!
  timestamps: VideoTimestampNote[];
}

export class PanvasVideosDatabase extends Dexie {
  videos!: Table<LectureVideoRecord, string>;
  timestamps!: Table<VideoTimestampNote, string>;

  constructor() {
    super('panvas-videos');
    this.version(1).stores({
      videos: 'id, workspaceId, notebookId, sectionId, updatedAt',
      timestamps: 'id, videoId, workspaceId, timeSec, createdAt',
    });
  }
}

let dbInstance: PanvasVideosDatabase | null = null;
let dbUnavailable = false;

export function getVideoDb(): PanvasVideosDatabase | null {
  if (dbUnavailable) return null;
  if (dbInstance) return dbInstance;
  if (typeof indexedDB === 'undefined') {
    dbUnavailable = true;
    return null;
  }
  try {
    dbInstance = new PanvasVideosDatabase();
    return dbInstance;
  } catch {
    dbUnavailable = true;
    return null;
  }
}

export interface MemoryVideosStore {
  videos: Map<string, LectureVideoRecord>;
  timestamps: Map<string, VideoTimestampNote>;
}

const memoryStore: MemoryVideosStore = {
  videos: new Map(),
  timestamps: new Map(),
};

export function getMemoryVideosStore(): MemoryVideosStore {
  return memoryStore;
}

export function resetMemoryVideosStore(): void {
  memoryStore.videos.clear();
  memoryStore.timestamps.clear();
}

interface ObjectUrlEntry {
  url: string;
  blob: Blob;
  refCount: number;
}

const activeObjectUrls = new Map<string, ObjectUrlEntry>();

/**
 * Acquires a ref-counted Object URL for a local video Blob.
 * Prevents duplicate createObjectURL calls across floating/split mounts
 * and guarantees URL.revokeObjectURL fires when the last consumer unmounts.
 */
export function acquireVideoObjectUrl(videoId: string, blob: Blob): string {
  if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return '';
  }
  const existing = activeObjectUrls.get(videoId);
  if (existing && existing.blob === blob) {
    existing.refCount += 1;
    return existing.url;
  }
  if (existing) {
    if (typeof URL.revokeObjectURL === 'function') {
      try {
        URL.revokeObjectURL(existing.url);
      } catch {
        // Ignore revoke errors
      }
    }
    activeObjectUrls.delete(videoId);
  }
  const url = URL.createObjectURL(blob);
  activeObjectUrls.set(videoId, { url, blob, refCount: 1 });
  return url;
}

/**
 * Releases one reference to the Object URL for `videoId`.
 * When `force` is true (e.g. on video deletion) or refCount reaches 0, revokes immediately.
 */
export function releaseVideoObjectUrl(videoId: string, force = false): void {
  const existing = activeObjectUrls.get(videoId);
  if (!existing) return;
  existing.refCount -= 1;
  if (force || existing.refCount <= 0) {
    activeObjectUrls.delete(videoId);
    if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      try {
        URL.revokeObjectURL(existing.url);
      } catch {
        // Ignore revoke errors
      }
    }
  }
}

export function getActiveVideoObjectUrlCount(): number {
  return activeObjectUrls.size;
}
