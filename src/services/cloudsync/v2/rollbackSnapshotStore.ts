/**
 * Device-local rollback snapshot store for Cloud Sync V2.
 *
 * Captures lightweight workspace metadata and content records (referencing
 * existing local binary assets by ID rather than copying PDF/media blobs)
 * before risky overwrites or pushes, retaining up to 5 snapshots.
 */
import { db } from '../../../database/schema.ts';
import { parsePdfAnnotationStorageId } from '../../../lib/pdfAnnotationStorage.ts';
import type {
  CloudSyncRollbackSnapshotReason,
  CloudSyncRollbackSnapshotSummary,
  DeviceSyncMode,
  SyncEntityKind,
} from '../types.ts';

export const ROLLBACK_SNAPSHOT_DB_NAME = 'panvas-sync-v2-snapshots';
export const ROLLBACK_SNAPSHOT_STORE = 'snapshots';
export const ROLLBACK_SNAPSHOT_SUMMARY_STORE = 'snapshot_summaries';
const ROLLBACK_SNAPSHOT_DB_VERSION = 2;
export const MAX_ROLLBACK_SNAPSHOTS = 5;

export interface CloudSyncRollbackSnapshotRecord {
  workspaceId: string;
  kind: Exclude<SyncEntityKind, 'asset'>;
  id: string;
  parentId: string | null;
  tombstone: boolean;
  payload: unknown;
}

export interface CloudSyncRollbackSnapshot extends CloudSyncRollbackSnapshotSummary {
  records: CloudSyncRollbackSnapshotRecord[];
}

export interface SaveRollbackSnapshotInput {
  id?: string;
  createdAt?: number;
  reason: CloudSyncRollbackSnapshotReason;
  deviceMode: DeviceSyncMode;
  workspaceIds: string[];
  workspaceNames: string[];
  records: CloudSyncRollbackSnapshotRecord[];
  summary?: string;
}

const memorySnapshots = new Map<string, CloudSyncRollbackSnapshot>();
let dbPromise: Promise<IDBDatabase> | null = null;
let legacyElectronIdbPurged = false;

/** On Desktop Electron, rollback snapshots live on disk in Main process (zero Renderer RAM).
 * Purge any legacy v1 IndexedDB snapshot database so older profiles never retain GBs in IDB. */
function purgeLegacyElectronIdbOnce(): void {
  if (legacyElectronIdbPurged) return;
  legacyElectronIdbPurged = true;
  if (typeof indexedDB === 'undefined') return;
  try {
    if (dbPromise) {
      void dbPromise.then(database => { try { database.close(); } catch { /* ignore */ } }).catch(() => {});
      dbPromise = null;
    }
    const req = indexedDB.deleteDatabase(ROLLBACK_SNAPSHOT_DB_NAME);
    req.onerror = () => undefined;
    req.onblocked = () => undefined;
  } catch {
    // Ignore IDB purge errors in restricted contexts.
  }
}

function getNativeRollbackBridge() {
  if (typeof window === 'undefined') return null;
  const bridge = window.panvas?.rollbackSnapshot;
  return bridge && typeof bridge.capture === 'function' && typeof bridge.list === 'function' ? bridge : null;
}

function openSnapshotDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable.'));
      return;
    }
    const request = indexedDB.open(ROLLBACK_SNAPSHOT_DB_NAME, ROLLBACK_SNAPSHOT_DB_VERSION);
    request.onupgradeneeded = (event) => {
      const database = request.result;
      // Upgrading from legacy v1 (which had no separate summary store and caused multi-GB
      // getAll() freezes): drop bloated v1 store cleanly and create dual summary+payload stores.
      if (event.oldVersion > 0 && event.oldVersion < 2 && database.objectStoreNames.contains(ROLLBACK_SNAPSHOT_STORE)) {
        database.deleteObjectStore(ROLLBACK_SNAPSHOT_STORE);
      }
      if (!database.objectStoreNames.contains(ROLLBACK_SNAPSHOT_STORE)) {
        database.createObjectStore(ROLLBACK_SNAPSHOT_STORE, { keyPath: 'id' });
      }
      if (!database.objectStoreNames.contains(ROLLBACK_SNAPSHOT_SUMMARY_STORE)) {
        database.createObjectStore(ROLLBACK_SNAPSHOT_SUMMARY_STORE, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      dbPromise = null;
      reject(request.error ?? new Error('Snapshot DB open failed.'));
    };
    request.onblocked = () => {
      dbPromise = null;
      reject(new Error('Snapshot DB open blocked.'));
    };
  });
  return dbPromise;
}

function toSummary(snapshot: CloudSyncRollbackSnapshot): CloudSyncRollbackSnapshotSummary {
  return {
    id: snapshot.id,
    createdAt: snapshot.createdAt,
    reason: snapshot.reason,
    deviceMode: snapshot.deviceMode,
    workspaceIds: [...snapshot.workspaceIds],
    workspaceNames: [...snapshot.workspaceNames],
    recordCount: snapshot.recordCount,
    summary: snapshot.summary,
  };
}

function buildSnapshotSummaryText(
  reason: CloudSyncRollbackSnapshotReason,
  workspaceNames: readonly string[],
  recordCount: number,
): string {
  const scope = workspaceNames.length === 1
    ? workspaceNames[0]
    : `${workspaceNames.length} workspaces`;
  const action = reason === 'download-only-overwrite'
    ? 'Before download-only overwrite'
    : reason === 'upload-only-push'
      ? 'Before upload-only push'
      : reason === 'conflict-resolve'
        ? 'Before conflict resolution'
        : 'Before sync merge';
  return `${action} (${scope}, ${recordCount} ${recordCount === 1 ? 'record' : 'records'})`;
}

function createSnapshotId(createdAt: number): string {
  const suffix = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID().slice(0, 8)
    : Math.random().toString(36).slice(2, 10);
  return `snap-${createdAt}-${suffix}`;
}

function cloneRecord(record: CloudSyncRollbackSnapshotRecord): CloudSyncRollbackSnapshotRecord {
  try {
    return structuredClone(record);
  } catch {
    return JSON.parse(JSON.stringify(record)) as CloudSyncRollbackSnapshotRecord;
  }
}

/** Reads ONLY lightweight summary metadata — NEVER calls getAll() on full snapshot payloads. */
async function readAllSummariesFromBackend(): Promise<CloudSyncRollbackSnapshotSummary[]> {
  if (typeof indexedDB !== 'undefined') {
    try {
      const database = await openSnapshotDB();
      return await new Promise<CloudSyncRollbackSnapshotSummary[]>((resolve, reject) => {
        const request = database
          .transaction(ROLLBACK_SNAPSHOT_SUMMARY_STORE, 'readonly')
          .objectStore(ROLLBACK_SNAPSHOT_SUMMARY_STORE)
          .getAll();
        request.onsuccess = () => resolve(Array.isArray(request.result) ? request.result : []);
        request.onerror = () => reject(request.error ?? new Error('Snapshot summary read failed.'));
      });
    } catch {
      // Fall back to in-memory store in restricted environments.
    }
  }
  return [...memorySnapshots.values()].map(toSummary);
}

async function putToBackend(snapshot: CloudSyncRollbackSnapshot): Promise<void> {
  const summary = toSummary(snapshot);
  if (typeof indexedDB !== 'undefined') {
    try {
      const database = await openSnapshotDB();
      await new Promise<void>((resolve, reject) => {
        const tx = database.transaction([ROLLBACK_SNAPSHOT_STORE, ROLLBACK_SNAPSHOT_SUMMARY_STORE], 'readwrite');
        tx.objectStore(ROLLBACK_SNAPSHOT_STORE).put(snapshot);
        tx.objectStore(ROLLBACK_SNAPSHOT_SUMMARY_STORE).put(summary);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error('Snapshot write failed.'));
        tx.onabort = () => reject(tx.error ?? new Error('Snapshot write aborted.'));
      });
      return;
    } catch {
      // Fall back to in-memory store.
    }
  }
  memorySnapshots.set(snapshot.id, structuredClone(snapshot));
}

async function deleteFromBackend(snapshotId: string): Promise<void> {
  if (typeof indexedDB !== 'undefined') {
    try {
      const database = await openSnapshotDB();
      await new Promise<void>((resolve, reject) => {
        const tx = database.transaction([ROLLBACK_SNAPSHOT_STORE, ROLLBACK_SNAPSHOT_SUMMARY_STORE], 'readwrite');
        tx.objectStore(ROLLBACK_SNAPSHOT_STORE).delete(snapshotId);
        tx.objectStore(ROLLBACK_SNAPSHOT_SUMMARY_STORE).delete(snapshotId);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error('Snapshot delete failed.'));
        tx.onabort = () => reject(tx.error ?? new Error('Snapshot delete aborted.'));
      });
      return;
    } catch {
      // Fall back to in-memory store.
    }
  }
  memorySnapshots.delete(snapshotId);
}

/** Saves a lightweight rollback snapshot and prunes oldest entries past MAX_ROLLBACK_SNAPSHOTS. */
export async function saveRollbackSnapshot(
  input: SaveRollbackSnapshotInput,
): Promise<CloudSyncRollbackSnapshotSummary> {
  const createdAt = input.createdAt ?? Date.now();
  const nowMs = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  const yieldCooperatively = () => new Promise<void>(resolve => setTimeout(resolve, 0));
  // Defensively drop any asset records so large binary blobs are never copied,
  // and yield cooperatively so cloning many records cannot starve ink frames.
  const lightweightRecords: CloudSyncRollbackSnapshotRecord[] = [];
  let sliceStart = nowMs();
  let copiedCount = 0;
  for (const record of input.records) {
    if ((record.kind as string) === 'asset') continue;
    if (copiedCount > 0 && (copiedCount % 4 === 0 || nowMs() - sliceStart >= 4)) {
      await yieldCooperatively();
      sliceStart = nowMs();
    }
    lightweightRecords.push(cloneRecord(record));
    copiedCount += 1;
  }
  const workspaceIds = [...new Set(input.workspaceIds)];
  const workspaceNames = input.workspaceNames.length > 0 ? [...input.workspaceNames] : [...workspaceIds];
  const recordCount = lightweightRecords.length;
  const snapshot: CloudSyncRollbackSnapshot = {
    id: input.id ?? createSnapshotId(createdAt),
    createdAt,
    reason: input.reason,
    deviceMode: input.deviceMode,
    workspaceIds,
    workspaceNames,
    recordCount,
    summary: input.summary ?? buildSnapshotSummaryText(input.reason, workspaceNames, recordCount),
    records: lightweightRecords,
  };

  await putToBackend(snapshot);

  const all = (await readAllSummariesFromBackend()).sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id));
  if (all.length > MAX_ROLLBACK_SNAPSHOTS) {
    for (const stale of all.slice(MAX_ROLLBACK_SNAPSHOTS)) {
      await deleteFromBackend(stale.id);
    }
  }
  return toSummary(snapshot);
}

/**
 * Captures and persists a workspace rollback snapshot. On Desktop Electron,
 * runs 100% off-Renderer on disk via Main IPC (0 MB Renderer heap, 0 ms freeze).
 */
export async function captureAndSaveRollbackSnapshot(options: {
  workspaceId: string;
  reason: CloudSyncRollbackSnapshotReason;
  deviceMode: DeviceSyncMode;
}): Promise<CloudSyncRollbackSnapshotSummary | null> {
  const native = getNativeRollbackBridge();
  if (native) {
    purgeLegacyElectronIdbOnce();
    return native.capture(options.workspaceId, options.reason, options.deviceMode);
  }
  const captured = await captureLocalWorkspaceRecords(options.workspaceId);
  if (captured.records.length === 0) return null;
  return saveRollbackSnapshot({
    reason: options.reason,
    deviceMode: options.deviceMode,
    workspaceIds: [options.workspaceId],
    workspaceNames: [captured.workspaceName],
    records: captured.records,
  });
}

export async function listRollbackSnapshots(): Promise<CloudSyncRollbackSnapshotSummary[]> {
  const native = getNativeRollbackBridge();
  if (native) {
    purgeLegacyElectronIdbOnce();
    return native.list();
  }
  const all = await readAllSummariesFromBackend();
  return all.sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id));
}

export async function getRollbackSnapshot(snapshotId: string): Promise<CloudSyncRollbackSnapshot | null> {
  if (typeof indexedDB !== 'undefined') {
    try {
      const database = await openSnapshotDB();
      const record = await new Promise<CloudSyncRollbackSnapshot | null>((resolve, reject) => {
        const request = database
          .transaction(ROLLBACK_SNAPSHOT_STORE, 'readonly')
          .objectStore(ROLLBACK_SNAPSHOT_STORE)
          .get(snapshotId);
        request.onsuccess = () => resolve((request.result as CloudSyncRollbackSnapshot | undefined) ?? null);
        request.onerror = () => reject(request.error ?? new Error('Snapshot get failed.'));
      });
      if (record) return record;
    } catch {
      // Fall back to in-memory store.
    }
  }
  const found = memorySnapshots.get(snapshotId);
  return found ? structuredClone(found) : null;
}

export async function deleteRollbackSnapshot(snapshotId: string): Promise<void> {
  const native = getNativeRollbackBridge();
  if (native) {
    await native.delete(snapshotId);
    return;
  }
  await deleteFromBackend(snapshotId);
}

export async function clearRollbackSnapshots(): Promise<void> {
  memorySnapshots.clear();
  if (typeof indexedDB !== 'undefined') {
    try {
      const database = await openSnapshotDB();
      await new Promise<void>((resolve, reject) => {
        const tx = database.transaction([ROLLBACK_SNAPSHOT_STORE, ROLLBACK_SNAPSHOT_SUMMARY_STORE], 'readwrite');
        tx.objectStore(ROLLBACK_SNAPSHOT_STORE).clear();
        tx.objectStore(ROLLBACK_SNAPSHOT_SUMMARY_STORE).clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error('Snapshot clear failed.'));
        tx.onabort = () => reject(tx.error ?? new Error('Snapshot clear aborted.'));
      });
    } catch {
      // Ignore cleanup errors when IndexedDB is unavailable.
    }
  }
}

/** Captures lightweight local workspace records (no PDF/image blobs) for rollback. */
export async function captureLocalWorkspaceRecords(
  workspaceId: string,
  yieldEvery = 4,
): Promise<{ workspaceName: string; records: CloudSyncRollbackSnapshotRecord[] }> {
  const nowMs = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  const yieldCooperatively = () => new Promise<void>(resolve => setTimeout(resolve, 0));
  let sliceStart = nowMs();
  const maybeYield = async (index: number) => {
    if (index > 0 && (index % yieldEvery === 0 || nowMs() - sliceStart >= 4)) {
      await yieldCooperatively();
      sliceStart = nowMs();
    }
  };
  const records: CloudSyncRollbackSnapshotRecord[] = [];
  let workspaceName = workspaceId;

  if (typeof window !== 'undefined' && window.panvas) {
    const api = window.panvas;
    const workspaces = await api.workspace.getAll();
    const workspace = workspaces.find(item => item.id === workspaceId);
    if (!workspace) {
      return { workspaceName, records };
    }
    workspaceName = workspace.name || workspaceId;
    records.push({
      workspaceId,
      kind: 'workspace',
      id: workspace.id,
      parentId: null,
      tombstone: Boolean(workspace.deletedAt),
      payload: workspace,
    });
    const [folders, notebooks, sections, pages, canvases] = await Promise.all([
      api.folder.getAll(workspaceId),
      api.notebook.getAll(workspaceId),
      api.notebookSection.getAll(workspaceId),
      api.notebookPage.getAll(workspaceId),
      api.canvasFile.getAll(workspaceId),
    ]);
    for (const folder of folders) {
      records.push({ workspaceId, kind: 'folder', id: folder.id, parentId: folder.parentId ?? workspaceId, tombstone: Boolean(folder.deletedAt), payload: folder });
    }
    for (const notebook of notebooks) {
      records.push({ workspaceId, kind: 'notebook', id: notebook.id, parentId: notebook.folderId ?? workspaceId, tombstone: Boolean(notebook.deletedAt), payload: notebook });
    }
    for (const section of sections) {
      records.push({ workspaceId, kind: 'notebookSection', id: section.id, parentId: section.notebookId, tombstone: Boolean(section.deletedAt), payload: section });
    }
    const loadDrawingSafe = async (notebookId: string, id: string) => {
      if (api.notebook.loadDrawingJson) {
        const raw = await api.notebook.loadDrawingJson(workspaceId, notebookId, id).catch(() => null);
        return raw != null ? JSON.parse(raw) : null;
      }
      return api.notebook.loadDrawing(workspaceId, notebookId, id).catch(() => null);
    };
    let pageIndex = 0;
    for (const page of pages) {
      await maybeYield(pageIndex);
      pageIndex += 1;
      records.push({ workspaceId, kind: 'notebookPage', id: page.id, parentId: page.sectionId ?? page.notebookId, tombstone: Boolean(page.deletedAt), payload: page });
      if (page.deletedAt) continue;
      const [content, drawing] = await Promise.all([
        api.notebook.loadPage(workspaceId, page.notebookId, page.id).catch(() => null),
        loadDrawingSafe(page.notebookId, page.id),
      ]);
      if (content != null) {
        records.push({
          workspaceId,
          kind: 'pageContent',
          id: page.id,
          parentId: page.id,
          tombstone: false,
          payload: { pageId: page.id, workspaceId, notebookId: page.notebookId, data: content, version: 1 },
        });
      }
      if (drawing != null) {
        records.push({
          workspaceId,
          kind: 'pageDrawing',
          id: page.id,
          parentId: page.id,
          tombstone: false,
          payload: { pageId: page.id, workspaceId, notebookId: page.notebookId, data: drawing, version: 1 },
        });
      }
    }
    const drawingRecords = await api.cloudsync?.listPageDrawingRecords?.(workspaceId).catch(() => []) ?? [];
    let drawingRecordIndex = 0;
    for (const entry of drawingRecords) {
      if (entry.id === entry.ownerPageId) continue;
      await maybeYield(drawingRecordIndex);
      drawingRecordIndex += 1;
      const drawing = await loadDrawingSafe(entry.notebookId, entry.id);
      if (drawing != null) {
        records.push({
          workspaceId,
          kind: 'pageDrawing',
          id: entry.id,
          parentId: entry.ownerPageId,
          tombstone: false,
          payload: { pageId: entry.id, workspaceId, notebookId: entry.notebookId, data: drawing, version: 1 },
        });
      }
    }
    let canvasIndex = 0;
    for (const canvas of canvases) {
      await maybeYield(canvasIndex);
      canvasIndex += 1;
      records.push({ workspaceId, kind: 'canvasFile', id: canvas.id, parentId: canvas.folderId ?? canvas.notebookId ?? workspaceId, tombstone: Boolean(canvas.deletedAt), payload: canvas });
      if (canvas.deletedAt) continue;
      const scene = await api.canvas.load(workspaceId, canvas.id).catch(() => null);
      if (scene != null) {
        records.push({ workspaceId, kind: 'canvasScene', id: canvas.id, parentId: canvas.id, tombstone: false, payload: scene });
        for (const block of Array.isArray(scene.customBlocks) ? scene.customBlocks : []) {
          records.push({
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
    return { workspaceName, records };
  }

  if (typeof indexedDB === 'undefined') {
    return { workspaceName, records };
  }

  const workspace = await db.workspaces.get(workspaceId);
  if (!workspace) {
    return { workspaceName, records };
  }
  workspaceName = workspace.name || workspaceId;
  const [folders, notebooks, canvases] = await Promise.all([
    db.folders.where('workspaceId').equals(workspaceId).toArray(),
    db.notebooks.where('workspaceId').equals(workspaceId).toArray(),
    db.canvasFiles.where('workspaceId').equals(workspaceId).toArray(),
  ]);
  const notebookIds = new Set(notebooks.map(item => item.id));
  const canvasIds = new Set(canvases.map(item => item.id));
  const [allSections, allPages, allBlocks, allScenes] = await Promise.all([
    db.notebookSections.toArray(),
    db.notebookPages.toArray(),
    db.customBlocks.toArray(),
    db.canvasData.toArray(),
  ]);
  const sections = allSections.filter(item => notebookIds.has(item.notebookId));
  const pages = allPages.filter(item => notebookIds.has(item.notebookId));
  const pageIds = new Set(pages.map(item => item.id));
  const [allContents, allDrawings] = await Promise.all([
    db.notebookPageContents.toArray(),
    db.notebookPageDrawings.toArray(),
  ]);

  records.push({ workspaceId, kind: 'workspace', id: workspace.id, parentId: null, tombstone: Boolean(workspace.deletedAt), payload: workspace });
  for (const folder of folders) {
    records.push({ workspaceId, kind: 'folder', id: folder.id, parentId: folder.parentId ?? workspaceId, tombstone: Boolean(folder.deletedAt), payload: folder });
  }
  for (const notebook of notebooks) {
    records.push({ workspaceId, kind: 'notebook', id: notebook.id, parentId: notebook.folderId ?? workspaceId, tombstone: Boolean(notebook.deletedAt), payload: notebook });
  }
  for (const section of sections) {
    records.push({ workspaceId, kind: 'notebookSection', id: section.id, parentId: section.notebookId, tombstone: Boolean(section.deletedAt), payload: section });
  }
  for (const page of pages) {
    records.push({ workspaceId, kind: 'notebookPage', id: page.id, parentId: page.sectionId ?? page.notebookId, tombstone: Boolean(page.deletedAt), payload: page });
  }
  for (const content of allContents.filter(item => pageIds.has(item.pageId))) {
    records.push({ workspaceId, kind: 'pageContent', id: content.pageId, parentId: content.pageId, tombstone: false, payload: content });
  }
  let browserDrawingIndex = 0;
  for (const drawing of allDrawings) {
    await maybeYield(browserDrawingIndex);
    browserDrawingIndex += 1;
    const ownerPageId = parsePdfAnnotationStorageId(drawing.pageId)?.ownerPageId ?? drawing.pageId;
    if (!pageIds.has(ownerPageId)) continue;
    records.push({ workspaceId, kind: 'pageDrawing', id: drawing.pageId, parentId: ownerPageId, tombstone: false, payload: drawing });
  }
  for (const canvas of canvases) {
    records.push({ workspaceId, kind: 'canvasFile', id: canvas.id, parentId: canvas.folderId ?? canvas.notebookId ?? workspaceId, tombstone: Boolean(canvas.deletedAt), payload: canvas });
  }
  for (const scene of allScenes.filter(item => canvasIds.has(item.canvasFileId))) {
    records.push({ workspaceId, kind: 'canvasScene', id: scene.canvasFileId, parentId: scene.canvasFileId, tombstone: false, payload: scene });
  }
  for (const block of allBlocks.filter(item => canvasIds.has(item.canvasFileId))) {
    records.push({ workspaceId, kind: 'customBlock', id: block.id, parentId: block.canvasFileId, tombstone: Boolean((block as { deletedAt?: number | null }).deletedAt), payload: block });
  }

  return { workspaceName, records };
}

const RESTORE_PHASE: Record<Exclude<SyncEntityKind, 'asset'>, number> = {
  workspace: 0,
  folder: 1,
  notebook: 2,
  notebookSection: 3,
  notebookPage: 4,
  canvasFile: 4,
  pageContent: 5,
  pageDrawing: 5,
  canvasScene: 5,
  customBlock: 6,
};

/**
 * Restores a rollback snapshot's records back into Dexie (browser/mobile) or
 * via the Electron workspace adapter (`applyRemoteRecords`) on desktop.
 */
export async function restoreRollbackSnapshotRecords(
  snapshot: CloudSyncRollbackSnapshot,
): Promise<boolean> {
  if (!snapshot || snapshot.records.length === 0) return false;
  const sorted = [...snapshot.records].sort(
    (a, b) => (RESTORE_PHASE[a.kind] ?? 99) - (RESTORE_PHASE[b.kind] ?? 99),
  );
  const byWorkspace = new Map<string, CloudSyncRollbackSnapshotRecord[]>();
  for (const record of sorted) {
    const bucket = byWorkspace.get(record.workspaceId) ?? [];
    bucket.push(record);
    byWorkspace.set(record.workspaceId, bucket);
  }

  const guardMod = await import('../recordLocalChange.ts').catch(() => null);
  guardMod?.setApplyingRemoteSync(true);
  try {
    if (typeof window !== 'undefined' && window.panvas?.cloudsync?.applyRemoteRecords) {
      for (const [workspaceId, wsRecords] of byWorkspace) {
        const applied = await window.panvas.cloudsync.applyRemoteRecords(
          workspaceId,
          wsRecords.map(record => ({
            kind: record.kind,
            id: record.id,
            parentId: record.parentId,
            payload: record.payload,
            tombstone: record.tombstone,
          })),
        );
        if (!applied.success) return false;
      }
      return true;
    }

    if (typeof indexedDB === 'undefined') return false;

    const affectedTables = [
      db.workspaces,
      db.folders,
      db.notebooks,
      db.notebookSections,
      db.notebookPages,
      db.notebookPageContents,
      db.notebookPageDrawings,
      db.canvasFiles,
      db.canvasData,
      db.customBlocks,
    ];

    await db.transaction('rw', affectedTables, async () => {
      for (const record of sorted) {
        const payload = record.payload as any;
        switch (record.kind) {
          case 'workspace':
            if (payload) await db.workspaces.put(payload);
            break;
          case 'folder':
            if (payload) await db.folders.put(payload);
            break;
          case 'notebook':
            if (payload) await db.notebooks.put(payload);
            break;
          case 'notebookSection':
            if (payload) await db.notebookSections.put(payload);
            break;
          case 'notebookPage':
            if (payload) await db.notebookPages.put(payload);
            break;
          case 'pageContent':
            if (record.tombstone || !payload) await db.notebookPageContents.delete(record.id);
            else await db.notebookPageContents.put(payload);
            break;
          case 'pageDrawing':
            if (record.tombstone || !payload) await db.notebookPageDrawings.delete(record.id);
            else await db.notebookPageDrawings.put(payload);
            break;
          case 'canvasFile':
            if (payload) await db.canvasFiles.put(payload);
            break;
          case 'canvasScene':
            if (record.tombstone || !payload) await db.canvasData.delete(record.id);
            else await db.canvasData.put(payload);
            break;
          case 'customBlock':
            if (record.tombstone || !payload) await db.customBlocks.delete(record.id);
            else await db.customBlocks.put(payload);
            break;
        }
      }
    });
    return true;
  } finally {
    guardMod?.setApplyingRemoteSync(false);
  }
}
