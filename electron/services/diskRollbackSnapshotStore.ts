import { promises as fsPromises } from 'node:fs';
import { createReadStream, createWriteStream } from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import type {
  CloudSyncRollbackSnapshotReason,
  CloudSyncRollbackSnapshotSummary,
  DeviceSyncMode,
  SyncEntityKind,
} from '../../src/services/cloudsync/types.js';
import { parsePdfAnnotationStorageId } from '../../src/lib/pdfAnnotationStorage.js';

export const MAX_DISK_ROLLBACK_SNAPSHOTS = 5;
const VALID_SNAPSHOT_ID = /^snap-[a-z0-9_-]{4,80}$/i;

export interface DiskRollbackRecord {
  workspaceId: string;
  kind: Exclude<SyncEntityKind, 'asset'>;
  id: string;
  parentId: string | null;
  tombstone: boolean;
  payload?: unknown;
  /** Raw unparsed JSON string for large page drawings (avoids V8 AST bloat during capture). */
  rawDrawingJson?: string;
  drawingNotebookId?: string;
}

export interface CaptureDiskRollbackInput {
  workspaceId: string;
  workspaceDir: string;
  reason: CloudSyncRollbackSnapshotReason;
  deviceMode: DeviceSyncMode;
  baseDir: string;
  createdAt?: number;
}

function getSnapshotsRootDir(baseDir: string): string {
  return path.join(baseDir, 'sync-rollback-snapshots');
}

function getIndexPath(rootDir: string): string {
  return path.join(rootDir, 'index.json');
}

function assertValidSnapshotId(snapshotId: string): void {
  if (typeof snapshotId !== 'string' || !VALID_SNAPSHOT_ID.test(snapshotId)) {
    throw new Error('Invalid rollback snapshot identifier.');
  }
}

function buildSummaryText(
  reason: CloudSyncRollbackSnapshotReason,
  workspaceName: string,
  recordCount: number,
): string {
  const action = reason === 'download-only-overwrite'
    ? 'Before download-only overwrite'
    : reason === 'upload-only-push'
      ? 'Before upload-only push'
      : reason === 'conflict-resolve'
        ? 'Before conflict resolution'
        : 'Before sync merge';
  return `${action} (${workspaceName}, ${recordCount} ${recordCount === 1 ? 'record' : 'records'})`;
}

function yieldTurn(): Promise<void> {
  return new Promise(resolve => setImmediate(resolve));
}

async function readJsonSafe<T = any>(filePath: string): Promise<T | null> {
  try {
    const raw = await fsPromises.readFile(filePath, 'utf8');
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

async function readTextSafe(filePath: string): Promise<string | null> {
  try {
    return await fsPromises.readFile(filePath, 'utf8');
  } catch {
    return null;
  }
}

async function writeLine(stream: ReturnType<typeof createWriteStream>, line: string): Promise<void> {
  if (stream.write(line)) return;
  await new Promise<void>((resolve, reject) => {
    const onDrain = () => {
      stream.off('error', onError);
      resolve();
    };
    const onError = (err: Error) => {
      stream.off('drain', onDrain);
      reject(err);
    };
    stream.once('drain', onDrain);
    stream.once('error', onError);
  });
}

async function writeIndexAtomic(rootDir: string, entries: CloudSyncRollbackSnapshotSummary[]): Promise<void> {
  await fsPromises.mkdir(rootDir, { recursive: true });
  const indexPath = getIndexPath(rootDir);
  const tempPath = `${indexPath}.tmp-${process.pid}-${Date.now()}`;
  try {
    await fsPromises.writeFile(tempPath, JSON.stringify(entries, null, 2), 'utf8');
    await fsPromises.rename(tempPath, indexPath);
  } finally {
    await fsPromises.rm(tempPath, { force: true }).catch(() => undefined);
  }
}

export async function listDiskRollbackSnapshots(baseDir: string): Promise<CloudSyncRollbackSnapshotSummary[]> {
  const rootDir = getSnapshotsRootDir(baseDir);
  const parsed = await readJsonSafe<unknown>(getIndexPath(rootDir));
  if (!Array.isArray(parsed)) return [];
  return (parsed as CloudSyncRollbackSnapshotSummary[])
    .filter(item => item && typeof item.id === 'string' && VALID_SNAPSHOT_ID.test(item.id))
    .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0) || b.id.localeCompare(a.id));
}

export async function deleteDiskRollbackSnapshot(snapshotId: string, baseDir: string): Promise<void> {
  assertValidSnapshotId(snapshotId);
  const rootDir = getSnapshotsRootDir(baseDir);
  const snapDir = path.join(rootDir, snapshotId);
  await fsPromises.rm(snapDir, { recursive: true, force: true }).catch(() => undefined);
  const existing = await listDiskRollbackSnapshots(baseDir);
  const next = existing.filter(item => item.id !== snapshotId);
  if (next.length !== existing.length) {
    await writeIndexAtomic(rootDir, next);
  }
}

/**
 * Streams a workspace rollback snapshot directly on disk in Main process.
 * Zero drawing payloads cross IPC into Renderer V8 heap and large `.drawing.json`
 * files are copied as raw UTF-8 strings without JSON.parse/structuredClone bloat.
 */
export async function captureDiskRollbackSnapshot(
  input: CaptureDiskRollbackInput,
): Promise<CloudSyncRollbackSnapshotSummary | null> {
  const { workspaceId, workspaceDir, reason, deviceMode, baseDir } = input;
  const wsPath = path.join(workspaceDir, '.panvas', 'workspace.json');
  const ws = await readJsonSafe<any>(wsPath);
  if (!ws || typeof ws !== 'object') return null;

  const createdAt = input.createdAt ?? Date.now();
  const suffix = Math.random().toString(36).slice(2, 10);
  const snapshotId = `snap-${createdAt}-${suffix}`;
  const workspaceName = typeof ws.name === 'string' && ws.name.trim() ? ws.name.trim() : workspaceId;

  const rootDir = getSnapshotsRootDir(baseDir);
  const snapDir = path.join(rootDir, snapshotId);
  const ndjsonPath = path.join(snapDir, 'records.ndjson');
  await fsPromises.mkdir(snapDir, { recursive: true });

  let recordCount = 0;
  const stream = createWriteStream(ndjsonPath, { encoding: 'utf8' });
  const appendRecord = async (rec: DiskRollbackRecord) => {
    await writeLine(stream, `${JSON.stringify(rec)}\n`);
    recordCount += 1;
  };

  try {
    await appendRecord({
      workspaceId,
      kind: 'workspace',
      id: ws.id ?? workspaceId,
      parentId: null,
      tombstone: Boolean(ws.deletedAt),
      payload: {
        id: ws.id ?? workspaceId,
        name: workspaceName,
        createdAt: ws.createdAt,
        updatedAt: ws.updatedAt,
        isPinned: Boolean(ws.isPinned),
        syncStatus: ws.syncStatus ?? 'local',
        userId: ws.userId ?? null,
        deletedAt: ws.deletedAt ?? null,
        isSystem: Boolean(ws.isSystem),
      },
    });

    for (const folder of Array.isArray(ws.folders) ? ws.folders : []) {
      await appendRecord({
        workspaceId,
        kind: 'folder',
        id: folder.id,
        parentId: folder.parentId ?? workspaceId,
        tombstone: Boolean(folder.deletedAt),
        payload: folder,
      });
    }

    const activeNotebookIds = new Set<string>();
    for (const nb of Array.isArray(ws.notebooks) ? ws.notebooks : []) {
      if (!nb.deletedAt) activeNotebookIds.add(nb.id);
      await appendRecord({
        workspaceId,
        kind: 'notebook',
        id: nb.id,
        parentId: nb.folderId ?? workspaceId,
        tombstone: Boolean(nb.deletedAt),
        payload: nb,
      });
    }

    for (const sec of Array.isArray(ws.notebookSections) ? ws.notebookSections : []) {
      await appendRecord({
        workspaceId,
        kind: 'notebookSection',
        id: sec.id,
        parentId: sec.notebookId,
        tombstone: Boolean(sec.deletedAt),
        payload: sec,
      });
    }

    const pageById = new Map<string, any>();
    const pages = Array.isArray(ws.notebookPages) ? ws.notebookPages : [];
    for (let i = 0; i < pages.length; i += 1) {
      const page = pages[i];
      if (i > 0 && i % 8 === 0) await yieldTurn();
      pageById.set(page.id, page);
      await appendRecord({
        workspaceId,
        kind: 'notebookPage',
        id: page.id,
        parentId: page.sectionId ?? page.notebookId,
        tombstone: Boolean(page.deletedAt),
        payload: page,
      });
      if (page.deletedAt) continue;

      const pagesDir = path.join(workspaceDir, 'Notebooks', page.notebookId, 'pages');
      const content = await readJsonSafe(path.join(pagesDir, `${page.id}.content.json`));
      if (content != null) {
        await appendRecord({
          workspaceId,
          kind: 'pageContent',
          id: page.id,
          parentId: page.id,
          tombstone: false,
          payload: { pageId: page.id, workspaceId, notebookId: page.notebookId, data: content, version: 1 },
        });
      }
      const rawDrawing = await readTextSafe(path.join(pagesDir, `${page.id}.drawing.json`));
      if (rawDrawing !== null) {
        await appendRecord({
          workspaceId,
          kind: 'pageDrawing',
          id: page.id,
          parentId: page.id,
          tombstone: false,
          rawDrawingJson: rawDrawing,
          drawingNotebookId: page.notebookId,
        });
      }
    }

    // Stream PDF annotation drawings (<ownerPageId>_pdf_<n>.drawing.json) directly from disk.
    for (const notebookId of activeNotebookIds) {
      const pagesDir = path.join(workspaceDir, 'Notebooks', notebookId, 'pages');
      let entries: string[] = [];
      try {
        entries = await fsPromises.readdir(pagesDir);
      } catch {
        continue;
      }
      let idx = 0;
      for (const name of entries) {
        if (!name.endsWith('.drawing.json')) continue;
        const storageId = name.slice(0, -'.drawing.json'.length);
        const parsedPdf = parsePdfAnnotationStorageId(storageId);
        if (!parsedPdf) continue;
        const owner = pageById.get(parsedPdf.ownerPageId);
        if (!owner || owner.deletedAt) continue;
        if (idx > 0 && idx % 6 === 0) await yieldTurn();
        idx += 1;
        const rawDrawing = await readTextSafe(path.join(pagesDir, name));
        if (rawDrawing !== null) {
          await appendRecord({
            workspaceId,
            kind: 'pageDrawing',
            id: storageId,
            parentId: parsedPdf.ownerPageId,
            tombstone: false,
            rawDrawingJson: rawDrawing,
            drawingNotebookId: notebookId,
          });
        }
      }
    }

    const canvases = Array.isArray(ws.canvasFiles) ? ws.canvasFiles : [];
    for (let i = 0; i < canvases.length; i += 1) {
      const canvas = canvases[i];
      if (i > 0 && i % 6 === 0) await yieldTurn();
      await appendRecord({
        workspaceId,
        kind: 'canvasFile',
        id: canvas.id,
        parentId: canvas.folderId ?? canvas.notebookId ?? workspaceId,
        tombstone: Boolean(canvas.deletedAt),
        payload: canvas,
      });
      if (canvas.deletedAt) continue;
      const scene = await readJsonSafe<any>(path.join(workspaceDir, 'Canvas', `${canvas.id}.json`));
      if (scene != null) {
        await appendRecord({
          workspaceId,
          kind: 'canvasScene',
          id: canvas.id,
          parentId: canvas.id,
          tombstone: false,
          payload: scene,
        });
        for (const block of Array.isArray(scene.customBlocks) ? scene.customBlocks : []) {
          await appendRecord({
            workspaceId,
            kind: 'customBlock',
            id: block.id,
            parentId: canvas.id,
            tombstone: Boolean(block.deletedAt),
            payload: { ...block, canvasFileId: canvas.id },
          });
        }
      }
    }

    await new Promise<void>((resolve, reject) => {
      stream.once('finish', resolve);
      stream.once('error', reject);
      stream.end();
    });
  } catch (err) {
    stream.destroy();
    await fsPromises.rm(snapDir, { recursive: true, force: true }).catch(() => undefined);
    throw err;
  }

  const summary: CloudSyncRollbackSnapshotSummary = {
    id: snapshotId,
    createdAt,
    reason,
    deviceMode,
    workspaceIds: [workspaceId],
    workspaceNames: [workspaceName],
    recordCount,
    summary: buildSummaryText(reason, workspaceName, recordCount),
  };

  const existing = await listDiskRollbackSnapshots(baseDir);
  const next = [summary, ...existing].sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id));
  const retained = next.slice(0, MAX_DISK_ROLLBACK_SNAPSHOTS);
  const evicted = next.slice(MAX_DISK_ROLLBACK_SNAPSHOTS);
  await writeIndexAtomic(rootDir, retained);
  for (const stale of evicted) {
    await fsPromises.rm(path.join(rootDir, stale.id), { recursive: true, force: true }).catch(() => undefined);
  }
  return summary;
}

/**
 * Streams a disk-backed rollback snapshot back into `applyBatch` in bounded chunks
 * so restoring never holds an entire workspace snapshot in memory at once.
 */
export async function restoreDiskRollbackSnapshot(
  snapshotId: string,
  applyBatch: (
    workspaceId: string,
    records: Array<{
      kind: Exclude<SyncEntityKind, 'asset'>;
      id: string;
      parentId?: string | null;
      payload: unknown;
      tombstone: boolean;
    }>,
  ) => Promise<void>,
  baseDir: string,
): Promise<{ workspaceIds: string[]; recordCount: number }> {
  assertValidSnapshotId(snapshotId);
  const rootDir = getSnapshotsRootDir(baseDir);
  const ndjsonPath = path.join(rootDir, snapshotId, 'records.ndjson');
  await fsPromises.access(ndjsonPath);

  const rl = readline.createInterface({
    input: createReadStream(ndjsonPath, { encoding: 'utf8' }),
    crlfDelay: Infinity,
  });

  const touchedWorkspaces = new Set<string>();
  let totalRestored = 0;
  let currentWorkspaceId: string | null = null;
  let batch: Array<{
    kind: Exclude<SyncEntityKind, 'asset'>;
    id: string;
    parentId?: string | null;
    payload: unknown;
    tombstone: boolean;
  }> = [];

  const flushBatch = async () => {
    if (!currentWorkspaceId || batch.length === 0) return;
    await applyBatch(currentWorkspaceId, batch);
    totalRestored += batch.length;
    batch = [];
    await yieldTurn();
  };

  try {
    for await (const rawLine of rl) {
      const line = rawLine.trim();
      if (!line) continue;
      const parsed = JSON.parse(line) as DiskRollbackRecord;
      if (currentWorkspaceId && currentWorkspaceId !== parsed.workspaceId) {
        await flushBatch();
      }
      currentWorkspaceId = parsed.workspaceId;
      touchedWorkspaces.add(parsed.workspaceId);

      let payload = parsed.payload;
      if (parsed.kind === 'pageDrawing' && typeof parsed.rawDrawingJson === 'string') {
        payload = {
          pageId: parsed.id,
          workspaceId: parsed.workspaceId,
          notebookId: parsed.drawingNotebookId ?? '',
          data: JSON.parse(parsed.rawDrawingJson),
          version: 1,
        };
      }
      batch.push({
        kind: parsed.kind,
        id: parsed.id,
        parentId: parsed.parentId,
        payload,
        tombstone: Boolean(parsed.tombstone),
      });

      // Flush every 12 records (or immediately on heavy pageDrawing records) to keep RAM bounded.
      if (batch.length >= 12 || parsed.kind === 'pageDrawing') {
        await flushBatch();
      }
    }
    await flushBatch();
  } finally {
    rl.close();
  }

  return { workspaceIds: [...touchedWorkspaces], recordCount: totalRestored };
}
