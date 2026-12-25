/** Canonical local entity enumeration and payload retrieval for Cloud Sync. */
import type { Table } from 'dexie';
import type { SyncEntityKind, SyncJournalEntry } from './types.ts';
import type { ScannedSyncEntity, SyncPayloadSource } from './engine.ts';
import type { SyncTimeSlicer } from './drawingActivity.ts';
import { yieldToMainThread } from './drawingActivity.ts';
import { canonicalizeJson, canonicalizeJsonAsync, encodeUtf8Async, sha256Bytes } from './hash.ts';
import { db, SYSTEM_DEFAULT_WORKSPACE_ID, SYSTEM_WELCOME_CANVAS_ID } from '../../database/schema.ts';
import { encodeAssetEnvelope } from './assetEnvelope.ts';
import { parsePdfAnnotationStorageId } from '../../lib/pdfAnnotationStorage.ts';

const encode = (value: unknown): Uint8Array => new TextEncoder().encode(canonicalizeJson(value));
const encodeAsync = async (value: unknown, slicer?: SyncTimeSlicer): Promise<Uint8Array> =>
  encodeUtf8Async(await canonicalizeJsonAsync(value, slicer), slicer);

/**
 * userId is a local ownership stamp, not shared document content. Electron
 * intentionally stores it as null while the browser stamps every downloaded
 * row with the currently authenticated user. Including that field in a V2
 * payload hash makes an unchanged browser replica look like an offline edit
 * and creates a false conflict on the next device sync. Keep the ownership
 * field in local storage and validate it at the database boundary, but
 * canonicalize it to the legacy wire value (`null`) for device exchange.
 * Keeping the key/value shape preserves compatibility with V2 objects already
 * uploaded by Electron before this fix.
 */
function canonicalSyncValue(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  if (!('userId' in (value as object)) || (value as { userId?: unknown }).userId === null) return value;
  const copy = { ...(value as Record<string, unknown>) };
  copy.userId = null;
  return copy;
}

const encodeSyncValue = (value: unknown): Uint8Array => encode(canonicalSyncValue(value));
const encodeSyncValueAsync = (value: unknown, slicer?: SyncTimeSlicer): Promise<Uint8Array> =>
  encodeAsync(canonicalSyncValue(value), slicer);

const normalizeUserId = (userId: string | null | undefined): string | null => userId || null;
type BrowserUserIdReader = () => string | null;
let browserUserIdReader: BrowserUserIdReader = () => null;

/** Installed by the application shell so the sync core stays importable in
 * Node-based tests and non-authenticated browser contexts. */
export function setCurrentBrowserUserIdReader(reader: BrowserUserIdReader): void {
  browserUserIdReader = reader;
}

export const currentBrowserUserId = (): string | null => browserUserIdReader();
const belongsToCurrentBrowserUser = (value: { userId?: string | null }): boolean =>
  normalizeUserId(value.userId) === currentBrowserUserId();

function recoveryOwnership(owner: string | null, recovery: boolean): ScannedSyncEntity['ownership'] {
  const current = currentBrowserUserId();
  // A browser may be authorized with Google Drive while no optional Panvas
  // account session exists. In that mode null ownership is local bookkeeping,
  // not a stable identity; mark it as recovery metadata so a verified cloud
  // download can tolerate metadata-only writes during the run. The engine
  // still compares content identities, so real document edits remain guarded.
  if (recovery && current === null && owner === null) return 'unowned-recovery';
  if (owner === current) return 'current';
  if (!recovery) return undefined;
  // Drive OAuth is valid even when the optional Panvas/Supabase session is
  // absent. In that mode a non-null local stamp is still stale metadata, not
  // proof that the verified Drive account is different.
  return owner === null ? 'unowned-recovery' : 'foreign-recovery';
}

async function readTableSliced<T>(
  table: Table<T, any>,
  slicer?: SyncTimeSlicer,
): Promise<T[]> {
  return readTableProjectedSliced(table, row => row, slicer);
}

/** Stream rows one key at a time and immediately project metadata so large
 *  legacy binary blobs (ArrayBuffers) are never retained concurrently in RAM. */
async function readTableProjectedSliced<T, R>(
  table: Table<T, any>,
  project: (row: T) => R,
  slicer?: SyncTimeSlicer,
): Promise<R[]> {
  if (slicer) await slicer.checkpoint();
  const keys = await table.toCollection().primaryKeys();
  const out: R[] = [];
  for (let i = 0; i < keys.length; i += 1) {
    if (slicer) await slicer.checkpoint();
    else await yieldToMainThread();
    const row = await table.get(keys[i]);
    if (row !== undefined) out.push(project(row));
  }
  return out;
}

async function readBrowserSnapshot(slicer?: SyncTimeSlicer) {
  if (slicer) await slicer.checkpoint();
  const [workspaces, folders, notebooks, sections, pages, canvases, blocks] = await Promise.all([
    db.workspaces.toArray(), db.folders.toArray(), db.notebooks.toArray(),
    db.notebookSections.toArray(), db.notebookPages.toArray(), db.canvasFiles.toArray(),
    db.customBlocks.toArray(),
  ]);
  if (slicer) await slicer.checkpoint();
  const contents = await readTableSliced(db.notebookPageContents, slicer);
  const drawings = await readTableSliced(db.notebookPageDrawings, slicer);
  const scenes = await readTableSliced(db.canvasData, slicer);
  // Only project lightweight binary metadata during snapshot creation so
  // large PDF/screenshot ArrayBuffers are never materialized concurrently in RAM.
  const pdfs = await readTableProjectedSliced(db.pdfFiles, row => ({
    id: row.id,
    canvasFileId: row.canvasFileId,
    fileName: row.fileName,
    createdAt: row.createdAt,
    updatedAt: (row as { updatedAt?: number }).updatedAt,
    userId: row.userId,
    byteLength: row.data?.byteLength ?? 0,
  }), slicer);
  const media = await readTableProjectedSliced(db.imageFiles, row => ({
    id: row.id,
    canvasFileId: row.canvasFileId,
    fileName: row.fileName,
    mimeType: row.mimeType,
    createdAt: row.createdAt,
    updatedAt: (row as { updatedAt?: number }).updatedAt,
    userId: row.userId,
    byteLength: row.data?.byteLength ?? 0,
  }), slicer);
  return {
    // Keep the snapshot complete. Normal scans filter to the authenticated
    // owner; verified returning-device recovery may inspect stale ownership
    // stamps as well so it can prove whether the row belongs to the cloud
    // replica being restored.
    workspaces, folders, notebooks, sections, pages, contents, drawings, canvases,
    scenes, blocks, pdfs, media,
  };
}

export type BrowserSyncSnapshot = Awaited<ReturnType<typeof readBrowserSnapshot>>;

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const isEmptyRecord = (value: unknown): boolean => isRecord(value) && Object.keys(value).length === 0;
const isEmptyArray = (value: unknown): boolean => Array.isArray(value) && value.length === 0;

/** Returns a semantic identity only for an untouched, deterministic system bootstrap record. */
export function semanticSystemBootstrapBytes(entityType: SyncEntityKind, entityId: string, bytes: Uint8Array): Uint8Array | null {
  if (!((entityType === 'workspace' && entityId === SYSTEM_DEFAULT_WORKSPACE_ID)
    || ((entityType === 'canvasFile' || entityType === 'canvasScene') && entityId === SYSTEM_WELCOME_CANVAS_ID))) return null;
  let value: Record<string, unknown>;
  try {
    const parsed = JSON.parse(new TextDecoder().decode(bytes));
    if (!isRecord(parsed)) return null;
    value = parsed;
  } catch { return null; }

  const workspaceUntouched = entityType === 'workspace'
    && entityId === SYSTEM_DEFAULT_WORKSPACE_ID
    && value.id === SYSTEM_DEFAULT_WORKSPACE_ID
    && value.name === 'My Workspace'
    && value.isSystem === true
    && value.systemType === 'default'
    && value.isPinned === false
    && value.color == null
    && value.deletedAt == null
    && value.deletedByAncestorId == null;
  const canvasFileUntouched = entityType === 'canvasFile'
    && entityId === SYSTEM_WELCOME_CANVAS_ID
    && value.id === SYSTEM_WELCOME_CANVAS_ID
    && value.workspaceId === SYSTEM_DEFAULT_WORKSPACE_ID
    && value.name === 'Welcome Canvas'
    && value.isSystem === true
    && value.systemType === 'welcome'
    && value.folderId == null
    && value.notebookId == null
    && value.sectionId == null
    && value.order === 0
    && value.isPinned === false
    && value.deletedAt == null
    && value.deletedByAncestorId == null;
  const canvasSceneUntouched = entityType === 'canvasScene'
    && entityId === SYSTEM_WELCOME_CANVAS_ID
    && value.canvasFileId === SYSTEM_WELCOME_CANVAS_ID
    && isEmptyArray(value.elements)
    && isEmptyRecord(value.appState)
    && isEmptyRecord(value.files)
    && (value.customBlocks === undefined || isEmptyArray(value.customBlocks))
    && value.version === 1;
  if (!workspaceUntouched && !canvasFileUntouched && !canvasSceneUntouched) return null;

  const semantic = { ...value };
  delete semantic.createdAt;
  delete semantic.updatedAt;
  delete semantic.lastOpenedAt;
  delete semantic.syncStatus;
  delete semantic.userId;
  return encode(semantic);
}

type AssetKind = 'pdf' | 'image' | 'audio';
interface AssetReference {
  id: string;
  ownerId: string;
  kind: AssetKind;
  fileName?: string;
  mimeType?: string;
  createdAt?: number;
  userId?: string | null;
}

function rememberAsset(target: Map<string, AssetReference>, reference: AssetReference): void {
  if (!reference.id || !reference.ownerId) return;
  target.set(reference.id, { ...target.get(reference.id), ...reference });
}

function rememberDrawingAssets(target: Map<string, AssetReference>, drawing: any, ownerId: string): void {
  for (const object of Array.isArray(drawing?.objects) ? drawing.objects : []) {
    if (object?.type === 'image' && typeof object.fileId === 'string') rememberAsset(target, { id: object.fileId, ownerId, kind: 'image' });
    if (object?.type === 'text') {
      const pending = [object.content];
      while (pending.length) {
        const node = pending.pop();
        if (!node || typeof node !== 'object') continue;
        if ((node.type === 'image' || node.type === 'inlineImage') && typeof node.attrs?.fileId === 'string'
          && /^[a-zA-Z0-9_-]{1,160}$/.test(node.attrs.fileId)) rememberAsset(target, { id: node.attrs.fileId, ownerId, kind: 'image' });
        if (Array.isArray(node.content)) for (const child of node.content) pending.push(child);
      }
    }
  }
  for (const note of Array.isArray(drawing?.audioNotes) ? drawing.audioNotes : []) {
    if (typeof note?.fileId === 'string') rememberAsset(target, { id: note.fileId, ownerId, kind: 'audio', fileName: note.fileName, mimeType: note.mimeType, createdAt: note.createdAt });
  }
}

function rememberCanvasAssets(target: Map<string, AssetReference>, scene: any, canvasId: string): void {
  for (const block of Array.isArray(scene?.customBlocks) ? scene.customBlocks : []) {
    const metadata = block?.metadata;
    if (block?.type === 'pdf' && typeof metadata?.pdfDataId === 'string') rememberAsset(target, { id: metadata.pdfDataId, ownerId: canvasId, kind: 'pdf', fileName: block.content });
    if (block?.type === 'audio' && typeof metadata?.audioFileId === 'string') rememberAsset(target, { id: metadata.audioFileId, ownerId: canvasId, kind: 'audio', fileName: block.content, mimeType: metadata.mimeType });
  }
}

async function mapBounded<T, R>(
  items: readonly T[],
  worker: (item: T) => Promise<R>,
  concurrency = 2,
  slicer?: SyncTimeSlicer,
): Promise<R[]> {
  const result = new Array<R>(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      if (slicer) await slicer.checkpoint();
      result[index] = await worker(items[index]);
      if (slicer?.shouldYield()) await slicer.checkpoint();
      else await new Promise(resolve => setTimeout(resolve, 0));
    }
  }));
  return result;
}

interface CachedElectronEntityMeta {
  entityType: SyncEntityKind;
  entityId: string;
  parentId: string | null;
  hash: string;
  tombstone: boolean;
  deletedAt: number | null;
  ownership?: ScannedSyncEntity['ownership'];
}

interface CachedDigestEntry {
  updatedAt: number;
  byteLength: number;
  hash: string;
}

function browserEntityMetadataKey(value: unknown): { updatedAt: number; byteLength: number } | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const updatedAt = typeof record.updatedAt === 'number' && Number.isFinite(record.updatedAt) && record.updatedAt > 0
    ? record.updatedAt
    : 0;
  if (updatedAt === 0) return null;
  let byteLength = 0;
  if (typeof record.byteLength === 'number' && Number.isFinite(record.byteLength)) {
    byteLength = record.byteLength;
  } else if (typeof record.size === 'number' && Number.isFinite(record.size)) {
    byteLength = record.size;
  } else {
    const data = record.data as Record<string, unknown> | string | undefined;
    if (typeof data === 'string') byteLength += data.length;
    else if (data && typeof data === 'object') {
      if (Array.isArray(data.objects)) byteLength += data.objects.length * 16;
      if (Array.isArray(data.audioNotes)) byteLength += data.audioNotes.length * 8;
      if (Array.isArray(data.content)) byteLength += data.content.length * 12;
      if (typeof data.text === 'string') byteLength += data.text.length;
      if (typeof data.version === 'number') byteLength += data.version;
    }
    if (Array.isArray(record.elements)) byteLength += record.elements.length * 16;
    if (Array.isArray(record.customBlocks)) byteLength += record.customBlocks.length * 12;
    if (typeof record.version === 'number') byteLength += record.version;
  }
  return { updatedAt, byteLength };
}

export class LocalSyncPayloadSource implements SyncPayloadSource {
  private readonly scanned = new Map<string, ScannedSyncEntity>();
  private readonly snapshotReader: (slicer?: SyncTimeSlicer) => Promise<BrowserSyncSnapshot>;
  private readonly usesDefaultSnapshotReader: boolean;
  private browserSnapshot: Promise<BrowserSyncSnapshot> | null = null;
  private electronIdbAssetsPromise: Promise<{ pdfs: any[]; media: any[] }> | null = null;
  private electronIdbAssetsCache: { pdfCount: number; mediaCount: number; pdfs: any[]; media: any[] } | null = null;
  private readonly electronEntityCache = new Map<string, { mtimeMs: number; size: number; entries: CachedElectronEntityMeta[]; assetRefs: AssetReference[] }>();
  private readonly electronAssetDigestCache = new Map<string, { mtimeMs: number; size: number; hash: string }>();
  private readonly browserEntityDigestCache = new Map<string, CachedDigestEntry>();
  private cycleActive = false;
  private cacheUserId: string | null = currentBrowserUserId();

  private checkCacheOwner(): void {
    const userId = currentBrowserUserId();
    if (this.cacheUserId !== userId) {
      this.scanned.clear();
      this.browserSnapshot = null;
      this.electronIdbAssetsPromise = null;
      this.electronIdbAssetsCache = null;
      this.electronEntityCache.clear();
      this.electronAssetDigestCache.clear();
      this.browserEntityDigestCache.clear();
      this.cacheUserId = userId;
    }
  }

  private setBrowserDigest(key: string, entry: CachedDigestEntry): void {
    if (this.browserEntityDigestCache.size >= 2000 && !this.browserEntityDigestCache.has(key)) {
      const oldest = this.browserEntityDigestCache.keys().next().value;
      if (oldest !== undefined) this.browserEntityDigestCache.delete(oldest);
    }
    this.browserEntityDigestCache.set(key, entry);
  }

  invalidateWorkspaceSnapshot(workspaceId?: string): void {
    this.browserSnapshot = null;
    if (!workspaceId) {
      this.scanned.clear();
      return;
    }
    for (const [key, entity] of this.scanned) {
      if (entity.workspaceId === workspaceId) this.scanned.delete(key);
    }
  }

  constructor(snapshotReader: (slicer?: SyncTimeSlicer) => Promise<BrowserSyncSnapshot> = readBrowserSnapshot) {
    this.snapshotReader = snapshotReader;
    this.usesDefaultSnapshotReader = snapshotReader === readBrowserSnapshot;
  }

  private getBrowserSnapshot(slicer?: SyncTimeSlicer): Promise<BrowserSyncSnapshot> {
    if (this.cycleActive) {
      return (this.browserSnapshot ??= this.snapshotReader(slicer));
    }
    return this.snapshotReader(slicer);
  }

  private getElectronIdbAssets(slicer?: SyncTimeSlicer): Promise<{ pdfs: any[]; media: any[] }> {
    const read = async () => {
      // Canonical Electron binaries live on disk. Check counts before touching
      // IDB rows, reuse lightweight metadata across cycles when legacy IDB
      // counts are unchanged, and project each row immediately so multi-hundred-MB
      // legacy ArrayBuffers are never retained concurrently in renderer RAM.
      const [pdfCount, mediaCount] = await Promise.all([
        db.pdfFiles.count().catch(() => 0),
        db.imageFiles.count().catch(() => 0),
      ]);
      if (this.electronIdbAssetsCache
        && this.electronIdbAssetsCache.pdfCount === pdfCount
        && this.electronIdbAssetsCache.mediaCount === mediaCount) {
        return { pdfs: this.electronIdbAssetsCache.pdfs, media: this.electronIdbAssetsCache.media };
      }
      const pdfs = pdfCount > 0
        ? await readTableProjectedSliced(
          db.pdfFiles,
          ({ id, canvasFileId, fileName, createdAt, userId }: any) => ({ id, canvasFileId, fileName, createdAt, userId }),
          slicer,
        )
        : [];
      const media = mediaCount > 0
        ? await readTableProjectedSliced(
          db.imageFiles,
          ({ id, canvasFileId, fileName, mimeType, createdAt, userId }: any) => ({ id, canvasFileId, fileName, mimeType, createdAt, userId }),
          slicer,
        )
        : [];
      this.electronIdbAssetsCache = { pdfCount, mediaCount, pdfs, media };
      return { pdfs, media };
    };
    if (this.cycleActive) {
      return (this.electronIdbAssetsPromise ??= read());
    }
    return read();
  }

  beginCycle(): void {
    this.checkCacheOwner();
    this.scanned.clear();
    this.browserSnapshot = null;
    this.electronIdbAssetsPromise = null;
    this.cycleActive = true;
  }

  endCycle(): void {
    this.cycleActive = false;
    this.browserSnapshot = null;
    this.electronIdbAssetsPromise = null;
    this.scanned.clear();
  }

  async listWorkspaceIds(options?: { slicer?: SyncTimeSlicer }): Promise<string[]> {
    this.checkCacheOwner();
    if (typeof window !== 'undefined' && window.panvas) {
      const [active, trash] = await Promise.all([window.panvas.workspace.getAll(), window.panvas.trash.getAll(null)]);
      return [...new Set([...active, ...trash.workspaces].map(item => item.id))];
    }
    if (!this.browserSnapshot && this.usesDefaultSnapshotReader) {
      if (options?.slicer) await options.slicer.checkpoint();
      return (await db.workspaces.toArray())
        .filter(item => belongsToCurrentBrowserUser(item))
        .map(item => item.id);
    }
    return (await this.getBrowserSnapshot(options?.slicer)).workspaces
      .filter(item => belongsToCurrentBrowserUser(item))
      .map(item => item.id);
  }

  async scanWorkspace(workspaceId: string, options?: { slicer?: SyncTimeSlicer }): Promise<ScannedSyncEntity[]> {
    this.checkCacheOwner();
    const owner = this.cacheUserId;
    const entities = typeof window !== 'undefined' && window.panvas
      ? await this.scanElectronWorkspace(workspaceId, options?.slicer)
      : await this.scanBrowserWorkspace(workspaceId, false, undefined, undefined, options?.slicer);
    this.checkCacheOwner();
    if (owner !== this.cacheUserId) return [];
    for (const [key, entity] of this.scanned) if (entity.workspaceId === workspaceId) this.scanned.delete(key);
    for (const entity of entities) this.scanned.set(`${entity.entityType}:${entity.entityId}`, entity);
    return entities;
  }

  async scanWorkspaceIncludingUnowned(workspaceId: string, options?: { slicer?: SyncTimeSlicer }): Promise<ScannedSyncEntity[]> {
    this.checkCacheOwner();
    if (typeof window !== 'undefined' && window.panvas) return this.scanWorkspace(workspaceId, options);
    const entities = await this.scanBrowserWorkspace(workspaceId, true, undefined, undefined, options?.slicer);
    for (const [key, entity] of this.scanned) if (entity.workspaceId === workspaceId) this.scanned.delete(key);
    for (const entity of entities) this.scanned.set(`${entity.entityType}:${entity.entityId}`, entity);
    return entities;
  }

  async scanFreshWorkspaceIncludingUnowned(workspaceId: string, options?: { slicer?: SyncTimeSlicer }): Promise<ScannedSyncEntity[]> {
    this.checkCacheOwner();
    if (typeof window !== 'undefined' && window.panvas) return this.scanWorkspace(workspaceId, options);
    const freshSnapshot = await this.snapshotReader(options?.slicer);
    const entities = await this.scanBrowserWorkspace(workspaceId, true, freshSnapshot, undefined, options?.slicer);
    for (const [key, entity] of this.scanned) if (entity.workspaceId === workspaceId) this.scanned.delete(key);
    for (const entity of entities) this.scanned.set(`${entity.entityType}:${entity.entityId}`, entity);
    return entities;
  }

  async scanWorkspaceSnapshot(workspaceId: string, options?: { slicer?: SyncTimeSlicer }): Promise<{ owned: ScannedSyncEntity[]; all: ScannedSyncEntity[] }> {
    this.checkCacheOwner();
    if (typeof window !== 'undefined' && window.panvas) {
      const owned = await this.scanWorkspace(workspaceId, options);
      return { owned, all: owned };
    }
    const owner = this.cacheUserId;
    const snapshot = await this.getBrowserSnapshot(options?.slicer);
    const all = await this.scanBrowserWorkspace(workspaceId, true, snapshot, undefined, options?.slicer);
    // The narrower graph still applies its original ownership/ancestry filters.
    // Only exact payload bytes from this same snapshot are shared.
    const owned = await this.scanBrowserWorkspace(workspaceId, false, snapshot, new Map(all.map(entity => [`${entity.entityType}:${entity.entityId}`, entity])), options?.slicer);
    this.checkCacheOwner();
    if (owner !== this.cacheUserId) return { owned: [], all: [] };
    for (const [key, entity] of this.scanned) if (entity.workspaceId === workspaceId) this.scanned.delete(key);
    for (const entity of all) this.scanned.set(`${entity.entityType}:${entity.entityId}`, entity);
    return { owned, all };
  }

  async getRecoveryWorkspaceRoot(workspaceId: string): Promise<ScannedSyncEntity | null> {
    this.checkCacheOwner();
    if (typeof window === 'undefined' || !window.panvas?.workspace.getRecoveryWorkspaceRoot) return null;
    const workspace = await window.panvas.workspace.getRecoveryWorkspaceRoot(workspaceId);
    if (!workspace || workspace.id !== workspaceId || workspace.deletedAt) return null;
    return this.entity('workspace', workspaceId, workspaceId, null, workspace, null, true);
  }

  async loadPayload(entry: SyncJournalEntry): Promise<Uint8Array | null> {
    this.checkCacheOwner();
    const cached = this.scanned.get(`${entry.entityType}:${entry.entityId}`);
    if (cached) {
      if (cached.workspaceId !== entry.workspaceId) return null;
      return cached.bytes ?? (cached.loadBytes ? await cached.loadBytes() : null);
    }
    try {
      if (typeof window !== 'undefined' && window.panvas) {
        const found = (await this.scanElectronWorkspace(entry.workspaceId))
          .find(item => item.entityType === entry.entityType && item.entityId === entry.entityId);
        return found ? (found.bytes ?? (found.loadBytes ? await found.loadBytes() : null)) : null;
      }
      return await this.loadBrowserPayload(entry);
    } catch { return null; }
  }

  async parentOf(entry: SyncJournalEntry): Promise<string | null> {
    this.checkCacheOwner();
    const cached = this.scanned.get(`${entry.entityType}:${entry.entityId}`);
    if (cached) return cached.workspaceId === entry.workspaceId ? cached.parentId : null;
    try {
      if (typeof window !== 'undefined' && window.panvas) {
        const found = (await this.scanElectronWorkspace(entry.workspaceId))
          .find(item => item.entityType === entry.entityType && item.entityId === entry.entityId);
        return found?.parentId ?? null;
      }
      return await this.browserParent(entry);
    } catch { return null; }
  }

  private entity(entityType: SyncEntityKind, entityId: string, workspaceId: string, parentId: string | null, value: unknown, deletedAt?: number | null, recovery = false): ScannedSyncEntity {
    const tombstone = Boolean(deletedAt);
    const owner = value && typeof value === 'object' && 'userId' in value ? normalizeUserId((value as { userId?: string | null }).userId) : currentBrowserUserId();
    const ownership = recoveryOwnership(owner, recovery);
    return { entityType, entityId, workspaceId, parentId, bytes: tombstone ? null : encodeSyncValue(value), tombstone, deletedAt: deletedAt ?? null, ownership };
  }

  private async entityAsync(entityType: SyncEntityKind, entityId: string, workspaceId: string, parentId: string | null, value: unknown, deletedAt?: number | null, recovery = false, slicer?: SyncTimeSlicer): Promise<ScannedSyncEntity> {
    if (!slicer) return this.entity(entityType, entityId, workspaceId, parentId, value, deletedAt, recovery);
    const tombstone = Boolean(deletedAt);
    const owner = value && typeof value === 'object' && 'userId' in value ? normalizeUserId((value as { userId?: string | null }).userId) : currentBrowserUserId();
    const ownership = recoveryOwnership(owner, recovery);
    return { entityType, entityId, workspaceId, parentId, bytes: tombstone ? null : await encodeSyncValueAsync(value, slicer), tombstone, deletedAt: deletedAt ?? null, ownership };
  }

  private async scanElectronWorkspace(workspaceId: string, slicer?: SyncTimeSlicer): Promise<ScannedSyncEntity[]> {
    const api = window.panvas;
    if (slicer) await slicer.checkpoint();

    // Fast off-thread Electron utilityProcess worker path: scans workspace.json,
    // drawings, canvases, and binary assets sequentially in an isolated process
    // with zero large binary/JSON buffers crossing IPC into the Renderer heap.
    if (api.cloudsync?.worker?.scanWorkspace) {
      let extraAssetRefs: Array<{ id: string; ownerId: string; kind: 'pdf' | 'image' | 'audio'; fileName?: string; mimeType?: string; createdAt?: number; userId?: string | null }> | undefined;
      const workerEntities = await api.cloudsync.worker.scanWorkspace(workspaceId, extraAssetRefs);
      if (typeof indexedDB !== 'undefined' && workerEntities.length > 0) {
        const ownerIds = new Set(
          workerEntities
            .filter(item => !item.tombstone && (item.entityType === 'notebookPage' || item.entityType === 'canvasFile' || item.entityType === 'pageDrawing'))
            .map(item => item.entityId),
        );
        const existingAssetIds = new Set(workerEntities.filter(item => item.entityType === 'asset').map(item => item.entityId));
        const { pdfs, media } = await this.getElectronIdbAssets(slicer);
        const missingExtras: NonNullable<typeof extraAssetRefs> = [];
        for (const item of pdfs) {
          if (ownerIds.has(item.canvasFileId) && !existingAssetIds.has(item.id)) {
            missingExtras.push({ id: item.id, ownerId: item.canvasFileId, kind: 'pdf', fileName: item.fileName, createdAt: item.createdAt, userId: null });
          }
        }
        for (const item of media) {
          if (ownerIds.has(item.canvasFileId) && !existingAssetIds.has(item.id)) {
            missingExtras.push({ id: item.id, ownerId: item.canvasFileId, kind: /^audio\//i.test(item.mimeType) ? 'audio' : 'image', fileName: item.fileName, mimeType: item.mimeType, createdAt: item.createdAt, userId: null });
          }
        }
        if (missingExtras.length > 0) {
          const rescanned = await api.cloudsync.worker.scanWorkspace(workspaceId, missingExtras);
          workerEntities.length = 0;
          workerEntities.push(...rescanned);
        }
      }
      const makeFallbackLoader = (item: typeof workerEntities[number]): (() => Promise<Uint8Array | null>) | undefined => {
        if (item.tombstone || !item.directUploadSpec) return undefined;
        const spec = item.directUploadSpec;
        return async () => {
          if (spec.kind === 'asset' && spec.assetKind && spec.ownerId) {
            const stored = spec.assetKind === 'pdf'
              ? await api.binary.getPdf(spec.entityId)
              : spec.assetKind === 'audio'
                ? await api.binary.getAudio(spec.entityId)
                : await api.binary.getImage(spec.entityId);
            if (!stored?.data) return null;
            const mimeType = spec.assetKind === 'pdf'
              ? 'application/pdf'
              : (stored as any).mimeType ?? spec.mimeType ?? 'application/octet-stream';
            return encodeAssetEnvelope({
              id: spec.entityId,
              ownerId: spec.ownerId,
              fileName: stored.fileName || spec.fileName || spec.entityId,
              mimeType,
              assetKind: spec.assetKind,
              createdAt: spec.createdAt ?? (stored as any).createdAt ?? 0,
              userId: null,
            }, new Uint8Array(stored.data));
          }
          if (spec.kind === 'pageContent' && spec.notebookId) {
            const c = await api.notebook.loadPage(workspaceId, spec.notebookId, spec.entityId);
            return c != null ? encodeSyncValueAsync({ pageId: spec.entityId, workspaceId, notebookId: spec.notebookId, data: c, version: 1 }) : null;
          }
          if (spec.kind === 'pageDrawing' && spec.notebookId) {
            const d = await api.notebook.loadDrawing(workspaceId, spec.notebookId, spec.entityId);
            return d != null ? encodeSyncValueAsync({ pageId: spec.entityId, workspaceId, notebookId: spec.notebookId, data: d, version: 1 }) : null;
          }
          if (spec.kind === 'canvasScene') {
            const s = await api.canvas.load(workspaceId, spec.entityId);
            return s != null ? encodeSyncValueAsync(s) : null;
          }
          if (spec.kind === 'customBlock' && spec.canvasId) {
            const s = await api.canvas.load(workspaceId, spec.canvasId);
            const block = (Array.isArray(s?.customBlocks) ? s.customBlocks : []).find((b: any) => b?.id === spec.entityId);
            return block && !block.deletedAt ? encodeSyncValueAsync({ ...block, canvasFileId: spec.canvasId }) : null;
          }
          if (spec.kind === 'workspace') {
            const ws = (await api.workspace.getAll()).find(w => w.id === workspaceId);
            return ws ? encodeSyncValueAsync(ws) : null;
          }
          if (spec.kind === 'folder') {
            const f = (await api.folder.getAll(workspaceId)).find(x => x.id === spec.entityId);
            return f ? encodeSyncValueAsync(f) : null;
          }
          if (spec.kind === 'notebook') {
            const n = (await api.notebook.getAll(workspaceId)).find(x => x.id === spec.entityId);
            return n ? encodeSyncValueAsync(n) : null;
          }
          if (spec.kind === 'notebookSection') {
            const s = (await api.notebookSection.getAll(workspaceId)).find(x => x.id === spec.entityId);
            return s ? encodeSyncValueAsync(s) : null;
          }
          if (spec.kind === 'notebookPage') {
            const p = (await api.notebookPage.getAll(workspaceId)).find(x => x.id === spec.entityId);
            return p ? encodeSyncValueAsync(p) : null;
          }
          if (spec.kind === 'canvasFile') {
            const c = (await api.canvasFile.getAll(workspaceId)).find(x => x.id === spec.entityId);
            return c ? encodeSyncValueAsync(c) : null;
          }
          return null;
        };
      };
      return workerEntities.map(item => ({
        entityType: item.entityType,
        entityId: item.entityId,
        workspaceId: item.workspaceId,
        parentId: item.parentId,
        bytes: null,
        precomputedHash: item.precomputedHash,
        bootstrapIdentityHash: item.bootstrapIdentityHash ?? null,
        byteLength: item.byteLength,
        directUploadSpec: item.directUploadSpec,
        loadBytes: makeFallbackLoader(item),
        tombstone: item.tombstone,
        deletedAt: item.deletedAt,
        ownership: recoveryOwnership(null, false),
      }));
    }

    const workspaces = await api.workspace.getAll();
    let workspace = workspaces.find(item => item.id === workspaceId);
    if (!workspace) {
      // Deleted workspaces are not registered in the active-workspace IPC
      // registry. Enumerate the global Trash projection, then select the
      // requested root instead of asking the bridge to resolve a deleted ID.
      const trash = await api.trash.getAll(null);
      workspace = trash.workspaces.find(item => item.id === workspaceId);
      if (!workspace) return [];
      // Deleted roots are absent from active workspace APIs. Publish the root
      // tombstone without reopening or exposing deleted descendants.
      return [await this.entityAsync('workspace', workspace.id, workspaceId, null, workspace, workspace.deletedAt, false, slicer)];
    }
    const [folders, notebooks, sections, pages, canvases, entityStats] = await Promise.all([
      api.folder.getAll(workspaceId), api.notebook.getAll(workspaceId),
      api.notebookSection.getAll(workspaceId), api.notebookPage.getAll(workspaceId), api.canvasFile.getAll(workspaceId),
      api.cloudsync?.getWorkspaceEntityStats?.(workspaceId).catch(() => ({} as Record<string, { mtimeMs: number; size: number }>)) ?? Promise.resolve({} as Record<string, { mtimeMs: number; size: number }>),
    ]);
    const result: ScannedSyncEntity[] = [await this.entityAsync('workspace', workspace.id, workspaceId, null, workspace, workspace.deletedAt, false, slicer)];
    for (const item of folders) result.push(await this.entityAsync('folder', item.id, workspaceId, item.parentId ?? workspaceId, item, item.deletedAt, false, slicer));
    for (const item of notebooks) result.push(await this.entityAsync('notebook', item.id, workspaceId, item.folderId ?? workspaceId, item, item.deletedAt, false, slicer));
    for (const item of sections) result.push(await this.entityAsync('notebookSection', item.id, workspaceId, item.notebookId, item, item.deletedAt, false, slicer));
    const referencedAssets = new Map<string, AssetReference>();
    for (const page of pages) if (!page.deletedAt && page.type === 'pdf' && page.pdfDataId) rememberAsset(referencedAssets, { id: page.pdfDataId, ownerId: page.id, kind: 'pdf' });
    const cacheMeta = async (key: string, stat: { mtimeMs: number; size: number } | undefined, entities: ScannedSyncEntity[], assetRefs: AssetReference[]) => {
      if (!stat) return;
      const entries: CachedElectronEntityMeta[] = [];
      for (const e of entities) {
        if (e.tombstone || !e.bytes) continue;
        if (e.entityType === 'canvasScene' && e.entityId === SYSTEM_WELCOME_CANVAS_ID) return;
        const hash = e.precomputedHash ?? await sha256Bytes(e.bytes);
        e.precomputedHash = hash;
        entries.push({ entityType: e.entityType, entityId: e.entityId, parentId: e.parentId, hash, tombstone: false, deletedAt: e.deletedAt, ownership: e.ownership });
        // Release scanned JSON payload bytes immediately once hashed and backed
        // by a lazy reloader so large multi-workspace scans never pin hundreds
        // of MB of Uint8Arrays across scan/reconciliation/upload arrays.
        if (e.loadBytes) {
          e.byteLength = e.bytes.byteLength;
          e.bytes = null;
        }
      }
      if (!entries.length) return;
      if (this.electronEntityCache.size >= 1000 && !this.electronEntityCache.has(key)) {
        const oldest = this.electronEntityCache.keys().next().value;
        if (oldest !== undefined) this.electronEntityCache.delete(oldest);
      }
      this.electronEntityCache.set(key, { mtimeMs: stat.mtimeMs, size: stat.size, entries, assetRefs });
    };
    const hydrate = (entries: CachedElectronEntityMeta[], loaderFor: (m: CachedElectronEntityMeta) => () => Promise<Uint8Array | null>): ScannedSyncEntity[] =>
      entries.map(m => ({ ...m, workspaceId, bytes: null, precomputedHash: m.hash, loadBytes: loaderFor(m) }));
    const encodeDrawingDoc = (pageId: string, notebookId: string, data: unknown, docSlicer?: SyncTimeSlicer) =>
      encodeSyncValueAsync({ pageId, workspaceId, notebookId, data, version: 1 }, docSlicer);
    const pagePayloads = await mapBounded(pages, async page => {
      const entities: ScannedSyncEntity[] = [await this.entityAsync('notebookPage', page.id, workspaceId, page.sectionId ?? page.notebookId, page, page.deletedAt, false, slicer)];
      if (page.deletedAt) return entities;
      const loadContent = async () => { const c = await api.notebook.loadPage(workspaceId, page.notebookId, page.id); return c != null ? encodeDrawingDoc(page.id, page.notebookId, c) : null; };
      const cKey = `${workspaceId}:pageContent:${page.id}`, cStat = entityStats[`pageContent:${page.id}`], cHit = cStat ? this.electronEntityCache.get(cKey) : undefined;
      if (cHit && cHit.mtimeMs === cStat.mtimeMs && cHit.size === cStat.size) {
        entities.push(...hydrate(cHit.entries, () => loadContent));
      } else {
        if (slicer) await slicer.checkpoint();
        const content = await api.notebook.loadPage(workspaceId, page.notebookId, page.id);
        if (slicer) await slicer.checkpoint();
        if (content != null) {
          const e = await this.entityAsync('pageContent', page.id, workspaceId, page.id, { pageId: page.id, workspaceId, notebookId: page.notebookId, data: content, version: 1 }, undefined, false, slicer);
          e.loadBytes = loadContent;
          await cacheMeta(cKey, cStat, [e], []);
          entities.push(e);
        }
      }

      const loadDrawing = async () => { const d = await api.notebook.loadDrawing(workspaceId, page.notebookId, page.id); return d != null ? encodeDrawingDoc(page.id, page.notebookId, d) : null; };
      const dKey = `${workspaceId}:pageDrawing:${page.id}`, dStat = entityStats[`pageDrawing:${page.id}`], dHit = dStat ? this.electronEntityCache.get(dKey) : undefined;
      if (dHit && dHit.mtimeMs === dStat.mtimeMs && dHit.size === dStat.size) {
        entities.push(...hydrate(dHit.entries, () => loadDrawing));
        for (const ref of dHit.assetRefs) rememberAsset(referencedAssets, ref);
      } else {
        if (slicer) await slicer.checkpoint();
        const drawing = await api.notebook.loadDrawing(workspaceId, page.notebookId, page.id);
        if (slicer) await slicer.checkpoint();
        if (drawing != null) {
          const e = await this.entityAsync('pageDrawing', page.id, workspaceId, page.id, { pageId: page.id, workspaceId, notebookId: page.notebookId, data: drawing, version: 1 }, undefined, false, slicer);
          e.loadBytes = loadDrawing;
          const localRefs = new Map<string, AssetReference>();
          rememberDrawingAssets(localRefs, drawing, page.id);
          for (const ref of localRefs.values()) rememberAsset(referencedAssets, ref);
          await cacheMeta(dKey, dStat, [e], [...localRefs.values()]);
          entities.push(e);
        }
      }
      return entities;
    }, 1, slicer);
    result.push(...pagePayloads.flat());
    const drawingRecords = await api.cloudsync?.listPageDrawingRecords?.(workspaceId) ?? [];
    const annotationPayloads = await mapBounded(drawingRecords.filter(record => record.id !== record.ownerPageId), async record => {
      const loadAnn = async () => { const d = await api.notebook.loadDrawing(workspaceId, record.notebookId, record.id); return d != null ? encodeDrawingDoc(record.id, record.notebookId, d) : null; };
      const aKey = `${workspaceId}:pageDrawing:${record.id}`, aStat = entityStats[`pageDrawing:${record.id}`], aHit = aStat ? this.electronEntityCache.get(aKey) : undefined;
      if (aHit && aHit.mtimeMs === aStat.mtimeMs && aHit.size === aStat.size) {
        for (const ref of aHit.assetRefs) rememberAsset(referencedAssets, ref);
        return hydrate(aHit.entries, () => loadAnn)[0] ?? null;
      }
      if (slicer) await slicer.checkpoint();
      const drawing = await api.notebook.loadDrawing(workspaceId, record.notebookId, record.id);
      if (drawing == null) return null;
      const localRefs = new Map<string, AssetReference>();
      rememberDrawingAssets(localRefs, drawing, record.ownerPageId);
      for (const ref of localRefs.values()) rememberAsset(referencedAssets, ref);
      const e = await this.entityAsync('pageDrawing', record.id, workspaceId, record.ownerPageId, { pageId: record.id, workspaceId, notebookId: record.notebookId, data: drawing, version: 1 }, undefined, false, slicer);
      e.loadBytes = loadAnn;
      await cacheMeta(aKey, aStat, [e], [...localRefs.values()]);
      return e;
    }, 1, slicer);
    result.push(...annotationPayloads.filter((item): item is NonNullable<typeof item> => item !== null));
    const canvasPayloads = await mapBounded(canvases, async canvas => {
      const entities: ScannedSyncEntity[] = [await this.entityAsync('canvasFile', canvas.id, workspaceId, canvas.folderId ?? canvas.notebookId ?? workspaceId, canvas, canvas.deletedAt, false, slicer)];
      if (canvas.deletedAt) return entities;
      const loadScene = (m: CachedElectronEntityMeta) => async (): Promise<Uint8Array | null> => {
        const scene = await api.canvas.load(workspaceId, canvas.id);
        if (scene == null) return null;
        if (m.entityType === 'canvasScene') return encodeSyncValueAsync(scene);
        const block = (Array.isArray(scene.customBlocks) ? scene.customBlocks : []).find((b: any) => b?.id === m.entityId);
        return block && !block.deletedAt ? encodeSyncValueAsync({ ...block, canvasFileId: canvas.id }) : null;
      };
      const sKey = `${workspaceId}:canvasScene:${canvas.id}`, sStat = entityStats[`canvasScene:${canvas.id}`], sHit = sStat ? this.electronEntityCache.get(sKey) : undefined;
      if (sHit && sHit.mtimeMs === sStat.mtimeMs && sHit.size === sStat.size) {
        entities.push(...hydrate(sHit.entries, loadScene));
        for (const ref of sHit.assetRefs) rememberAsset(referencedAssets, ref);
        return entities;
      }
      if (slicer) await slicer.checkpoint();
      const scene = await api.canvas.load(workspaceId, canvas.id);
      if (slicer) await slicer.checkpoint();
      if (scene != null) {
        const sceneEntity = await this.entityAsync('canvasScene', canvas.id, workspaceId, canvas.id, scene, undefined, false, slicer);
        sceneEntity.loadBytes = loadScene({ entityType: 'canvasScene', entityId: canvas.id, parentId: canvas.id, hash: '', tombstone: false, deletedAt: null });
        const sceneEntities: ScannedSyncEntity[] = [sceneEntity];
        for (const block of Array.isArray(scene.customBlocks) ? scene.customBlocks : []) {
          const be = await this.entityAsync('customBlock', block.id, workspaceId, canvas.id, { ...block, canvasFileId: canvas.id }, block.deletedAt, false, slicer);
          be.loadBytes = loadScene({ entityType: 'customBlock', entityId: block.id, parentId: canvas.id, hash: '', tombstone: Boolean(block.deletedAt), deletedAt: block.deletedAt ?? null });
          sceneEntities.push(be);
        }
        const localRefs = new Map<string, AssetReference>();
        rememberCanvasAssets(localRefs, scene, canvas.id);
        for (const ref of localRefs.values()) rememberAsset(referencedAssets, ref);
        await cacheMeta(sKey, sStat, sceneEntities, [...localRefs.values()]);
        entities.push(...sceneEntities);
      }
      return entities;
    }, 1, slicer);
    result.push(...canvasPayloads.flat());
    if (typeof indexedDB !== 'undefined') {
      const ownerIds = new Set([...pages.map(item => item.id), ...canvases.map(item => item.id), ...drawingRecords.map(item => item.id)]);
      const { pdfs, media } = await this.getElectronIdbAssets(slicer);
      for (const item of pdfs.filter(item => ownerIds.has(item.canvasFileId))) rememberAsset(referencedAssets, { id: item.id, ownerId: item.canvasFileId, kind: 'pdf', fileName: item.fileName, createdAt: item.createdAt, userId: item.userId });
      for (const item of media.filter(item => ownerIds.has(item.canvasFileId))) rememberAsset(referencedAssets, { id: item.id, ownerId: item.canvasFileId, kind: /^audio\//i.test(item.mimeType) ? 'audio' : 'image', fileName: item.fileName, mimeType: item.mimeType, createdAt: item.createdAt, userId: item.userId });
    }
    const assetRefsList = [...referencedAssets.values()];
    const assetStats = assetRefsList.length > 0 && api.cloudsync?.statBinaryAssets
      ? await api.cloudsync.statBinaryAssets(assetRefsList.map(item => ({ kind: item.kind, id: item.id }))).catch(() => ({} as Record<string, { mtimeMs: number; size: number }>))
      : ({} as Record<string, { mtimeMs: number; size: number }>);
    const loadEncodedAssetBytes = async (item: AssetReference): Promise<Uint8Array | null> => {
      const stored = item.kind === 'pdf' ? await api.binary.getPdf(item.id) : item.kind === 'audio' ? await api.binary.getAudio(item.id) : await api.binary.getImage(item.id);
      if (!stored?.data) return null;
      const mimeType = item.kind === 'pdf' ? 'application/pdf' : (stored as any).mimeType ?? item.mimeType ?? 'application/octet-stream';
      return encodeAssetEnvelope({ id: item.id, ownerId: item.ownerId, fileName: stored.fileName || item.fileName || item.id, mimeType, assetKind: item.kind, createdAt: item.createdAt ?? (stored as any).createdAt ?? 0, userId: null }, new Uint8Array(stored.data));
    };
    const assetEntities = await mapBounded(assetRefsList, async item => {
      if (slicer) await slicer.checkpoint();
      const digestKey = `${workspaceId}:asset:${item.id}:${item.ownerId}`;
      const stat = assetStats[`asset:${item.id}`];
      const cachedDigest = stat ? this.electronAssetDigestCache.get(digestKey) : undefined;
      if (stat && cachedDigest && cachedDigest.mtimeMs === stat.mtimeMs && cachedDigest.size === stat.size) {
        return {
          entityType: 'asset' as const,
          entityId: item.id,
          workspaceId,
          parentId: item.ownerId,
          bytes: null,
          byteLength: stat.size,
          precomputedHash: cachedDigest.hash,
          loadBytes: () => loadEncodedAssetBytes(item),
          tombstone: false,
          deletedAt: null,
        };
      }
      const envelopeBytes = await loadEncodedAssetBytes(item);
      if (!envelopeBytes) return null;
      if (slicer) await slicer.checkpoint();
      const digest = await sha256Bytes(envelopeBytes);
      if (stat) {
        if (this.electronAssetDigestCache.size >= 2000 && !this.electronAssetDigestCache.has(digestKey)) {
          const oldest = this.electronAssetDigestCache.keys().next().value;
          if (oldest !== undefined) this.electronAssetDigestCache.delete(oldest);
        }
        this.electronAssetDigestCache.set(digestKey, { mtimeMs: stat.mtimeMs, size: stat.size, hash: digest });
      }
      // Large binary envelopes (PDFs, high-res images, audio) are freed immediately
      // after hashing when stat-backed, and reloaded lazily only if upload is needed.
      const keepInline = !stat || envelopeBytes.byteLength <= 256 * 1024;
      return {
        entityType: 'asset' as const,
        entityId: item.id,
        workspaceId,
        parentId: item.ownerId,
        bytes: keepInline ? envelopeBytes : null,
        byteLength: envelopeBytes.byteLength,
        precomputedHash: digest,
        loadBytes: () => loadEncodedAssetBytes(item),
        tombstone: false,
        deletedAt: null,
      };
    }, 1, slicer);
    result.push(...assetEntities.filter((item): item is NonNullable<typeof item> => item !== null));
    return result;
  }

  private async scanBrowserWorkspace(workspaceId: string, includeUnowned: boolean, captured?: BrowserSyncSnapshot, reusable?: ReadonlyMap<string, ScannedSyncEntity>, slicer?: SyncTimeSlicer): Promise<ScannedSyncEntity[]> {
    const snapshot = captured ?? await this.getBrowserSnapshot(slicer);
    const eligible = <T extends { userId?: string | null }>(items: T[]): T[] => items.filter(item => belongsToCurrentBrowserUser(item) || includeUnowned);
    const owned = eligible;
    const workspaces = owned(snapshot.workspaces);
    const allFolders = owned(snapshot.folders);
    const allNotebooks = owned(snapshot.notebooks);
    const sections = owned(snapshot.sections);
    const pages = owned(snapshot.pages);
    const contents = owned(snapshot.contents);
    const drawings = owned(snapshot.drawings);
    const allCanvases = owned(snapshot.canvases);
    const scenes = owned(snapshot.scenes);
    const blocks = owned(snapshot.blocks);
    const pdfs = owned(snapshot.pdfs);
    const media = owned(snapshot.media);
    const makeEntity = async (entityType: SyncEntityKind, entityId: string, rowWorkspaceId: string, parentId: string | null, value: unknown, deletedAt?: number | null) => {
      const existing = reusable?.get(`${entityType}:${entityId}`);
      if (existing) return { ...existing, ownership: 'current' as const };
      if (slicer?.shouldYield()) await slicer.checkpoint();
      const tombstone = Boolean(deletedAt);
      const isBootstrapOrRoot = entityType === 'workspace'
        || ((entityType === 'canvasFile' || entityType === 'canvasScene') && entityId === SYSTEM_WELCOME_CANVAS_ID);
      if (!tombstone && !isBootstrapOrRoot) {
        const meta = browserEntityMetadataKey(value);
        if (meta) {
          const digestKey = `${rowWorkspaceId}:${entityType}:${entityId}`;
          const cached = this.browserEntityDigestCache.get(digestKey);
          const owner = value && typeof value === 'object' && 'userId' in value
            ? normalizeUserId((value as { userId?: string | null }).userId)
            : currentBrowserUserId();
          const ownership = recoveryOwnership(owner, includeUnowned);
          if (cached && cached.updatedAt === meta.updatedAt && cached.byteLength === meta.byteLength) {
            return {
              entityType,
              entityId,
              workspaceId: rowWorkspaceId,
              parentId,
              bytes: null,
              precomputedHash: cached.hash,
              loadBytes: () => encodeSyncValueAsync(value, slicer),
              tombstone: false,
              deletedAt: null,
              ownership,
            };
          }
          const bytes = slicer ? await encodeSyncValueAsync(value, slicer) : encodeSyncValue(value);
          const hash = await sha256Bytes(bytes);
          this.setBrowserDigest(digestKey, { updatedAt: meta.updatedAt, byteLength: meta.byteLength, hash });
          return {
            entityType,
            entityId,
            workspaceId: rowWorkspaceId,
            parentId,
            bytes,
            precomputedHash: hash,
            loadBytes: () => encodeSyncValueAsync(value, slicer),
            tombstone: false,
            deletedAt: null,
            ownership,
          };
        }
      }
      return this.entityAsync(entityType, entityId, rowWorkspaceId, parentId, value, deletedAt, includeUnowned, slicer);
    };
    const workspace = workspaces.find(item => item.id === workspaceId);
    if (!workspace) return [];
    const folders = allFolders.filter(item => item.workspaceId === workspaceId);
    const notebooks = allNotebooks.filter(item => item.workspaceId === workspaceId);
    const canvases = allCanvases.filter(item => item.workspaceId === workspaceId);
    const notebookIds = new Set(notebooks.map(item => item.id));
    const pageIds = new Set(pages.filter(item => notebookIds.has(item.notebookId)).map(item => item.id));
    const canvasIds = new Set(canvases.map(item => item.id));
    const result: ScannedSyncEntity[] = [await makeEntity('workspace', workspace.id, workspaceId, null, workspace, workspace.deletedAt)];
    for (const item of folders) result.push(await makeEntity('folder', item.id, workspaceId, item.parentId ?? workspaceId, item, item.deletedAt));
    for (const item of notebooks) result.push(await makeEntity('notebook', item.id, workspaceId, item.folderId ?? workspaceId, item, item.deletedAt));
    for (const item of sections.filter(item => notebookIds.has(item.notebookId))) result.push(await makeEntity('notebookSection', item.id, workspaceId, item.notebookId, item, item.deletedAt));
    for (const item of pages.filter(item => notebookIds.has(item.notebookId))) result.push(await makeEntity('notebookPage', item.id, workspaceId, item.sectionId ?? item.notebookId, item, item.deletedAt));
    for (const item of contents.filter(item => pageIds.has(item.pageId))) result.push(await makeEntity('pageContent', item.pageId, workspaceId, item.pageId, item));
    const drawingIds = new Set<string>();
    for (const item of drawings) {
      const annotation = parsePdfAnnotationStorageId(item.pageId);
      const ownerPageId = annotation?.ownerPageId ?? item.pageId;
      if (!pageIds.has(ownerPageId)) continue;
      result.push(await makeEntity('pageDrawing', item.pageId, workspaceId, ownerPageId, item));
      drawingIds.add(item.pageId);
    }
    for (const item of canvases) result.push(await makeEntity('canvasFile', item.id, workspaceId, item.folderId ?? item.notebookId ?? workspaceId, item, item.deletedAt));
    for (const item of scenes.filter(item => canvasIds.has(item.canvasFileId))) result.push(await makeEntity('canvasScene', item.canvasFileId, workspaceId, item.canvasFileId, item));
    for (const item of blocks.filter(item => canvasIds.has(item.canvasFileId))) result.push(await makeEntity('customBlock', item.id, workspaceId, item.canvasFileId, item));
    const ownerIds = new Set([...pageIds, ...canvasIds, ...drawingIds]);
    for (const item of pdfs.filter(item => ownerIds.has(item.canvasFileId))) {
      if (slicer?.shouldYield()) await slicer.checkpoint();
      const existingAsset = reusable?.get(`asset:${item.id}`);
      if (existingAsset) {
        result.push({ ...existingAsset, ownership: 'current' });
        continue;
      }
      const owner = normalizeUserId(item.userId);
      const ownership = recoveryOwnership(owner, includeUnowned);
      const updatedAt = typeof item.updatedAt === 'number'
        ? item.updatedAt
        : (typeof item.createdAt === 'number' ? item.createdAt : 0);
      const inlinePdfData = (item as { data?: ArrayBuffer }).data;
      const byteLength = item.byteLength ?? inlinePdfData?.byteLength ?? 0;
      const digestKey = `${workspaceId}:asset:${item.id}:${item.canvasFileId}`;
      const loadPdfEnvelope = async (): Promise<Uint8Array | null> => {
        const row = inlinePdfData ? { ...item, data: inlinePdfData } : await db.pdfFiles.get(item.id);
        if (!row) return null;
        return encodeAssetEnvelope(
          { id: row.id, ownerId: row.canvasFileId, fileName: row.fileName, mimeType: 'application/pdf', assetKind: 'pdf', createdAt: row.createdAt, userId: null },
          new Uint8Array(row.data),
        );
      };
      const cached = this.browserEntityDigestCache.get(digestKey);
      if (cached && cached.updatedAt === updatedAt && cached.byteLength === byteLength) {
        result.push({ entityType: 'asset', entityId: item.id, workspaceId, parentId: item.canvasFileId, bytes: null, byteLength, precomputedHash: cached.hash, loadBytes: loadPdfEnvelope, tombstone: false, deletedAt: null, ownership });
        continue;
      }
      const envelopeBytes = await loadPdfEnvelope();
      if (!envelopeBytes) continue;
      const hash = await sha256Bytes(envelopeBytes);
      this.setBrowserDigest(digestKey, { updatedAt, byteLength, hash });
      result.push({ entityType: 'asset', entityId: item.id, workspaceId, parentId: item.canvasFileId, bytes: envelopeBytes.byteLength <= 256 * 1024 ? envelopeBytes : null, byteLength: envelopeBytes.byteLength, precomputedHash: hash, loadBytes: loadPdfEnvelope, tombstone: false, deletedAt: null, ownership });
    }
    for (const item of media.filter(item => ownerIds.has(item.canvasFileId))) {
      if (slicer?.shouldYield()) await slicer.checkpoint();
      const existingAsset = reusable?.get(`asset:${item.id}`);
      if (existingAsset) {
        result.push({ ...existingAsset, ownership: 'current' });
        continue;
      }
      const owner = normalizeUserId(item.userId);
      const ownership = recoveryOwnership(owner, includeUnowned);
      const updatedAt = typeof item.updatedAt === 'number'
        ? item.updatedAt
        : (typeof item.createdAt === 'number' ? item.createdAt : 0);
      const inlineMediaData = (item as { data?: ArrayBuffer }).data;
      const byteLength = item.byteLength ?? inlineMediaData?.byteLength ?? 0;
      const digestKey = `${workspaceId}:asset:${item.id}:${item.canvasFileId}`;
      const loadMediaEnvelope = async (): Promise<Uint8Array | null> => {
        const row = inlineMediaData ? { ...item, data: inlineMediaData } : await db.imageFiles.get(item.id);
        if (!row) return null;
        const assetKind = /^audio\//i.test(row.mimeType) ? 'audio' : 'image';
        return encodeAssetEnvelope(
          { id: row.id, ownerId: row.canvasFileId, fileName: row.fileName, mimeType: row.mimeType, assetKind, createdAt: row.createdAt, userId: null },
          new Uint8Array(row.data),
        );
      };
      const cached = this.browserEntityDigestCache.get(digestKey);
      if (cached && cached.updatedAt === updatedAt && cached.byteLength === byteLength) {
        result.push({ entityType: 'asset', entityId: item.id, workspaceId, parentId: item.canvasFileId, bytes: null, byteLength, precomputedHash: cached.hash, loadBytes: loadMediaEnvelope, tombstone: false, deletedAt: null, ownership });
        continue;
      }
      const envelopeBytes = await loadMediaEnvelope();
      if (!envelopeBytes) continue;
      const hash = await sha256Bytes(envelopeBytes);
      this.setBrowserDigest(digestKey, { updatedAt, byteLength, hash });
      result.push({ entityType: 'asset', entityId: item.id, workspaceId, parentId: item.canvasFileId, bytes: envelopeBytes.byteLength <= 256 * 1024 ? envelopeBytes : null, byteLength: envelopeBytes.byteLength, precomputedHash: hash, loadBytes: loadMediaEnvelope, tombstone: false, deletedAt: null, ownership });
    }
    return result;
  }

  private async loadBrowserPayload(entry: SyncJournalEntry): Promise<Uint8Array | null> {
    let value: unknown;
    switch (entry.entityType) {
      case 'workspace': value = await db.workspaces.get(entry.entityId); break;
      case 'folder': value = await db.folders.get(entry.entityId); break;
      case 'notebook': value = await db.notebooks.get(entry.entityId); break;
      case 'notebookSection': value = await db.notebookSections.get(entry.entityId); break;
      case 'notebookPage': value = await db.notebookPages.get(entry.entityId); break;
      case 'pageContent': value = await db.notebookPageContents.get(entry.entityId); break;
      case 'pageDrawing': value = await db.notebookPageDrawings.get(entry.entityId); break;
      case 'canvasFile': value = await db.canvasFiles.get(entry.entityId); break;
      case 'canvasScene': value = await db.canvasData.get(entry.entityId); break;
      case 'customBlock': value = await db.customBlocks.get(entry.entityId); break;
      case 'asset': {
        const asset = await db.pdfFiles.get(entry.entityId) ?? await db.imageFiles.get(entry.entityId);
        if (!asset || !belongsToCurrentBrowserUser(asset)) return null;
        const isPdf = !('mimeType' in asset);
        const mimeType = isPdf ? 'application/pdf' : String(asset.mimeType);
        return encodeAssetEnvelope({ id: asset.id, ownerId: asset.canvasFileId, fileName: asset.fileName, mimeType, assetKind: isPdf ? 'pdf' : /^audio\//i.test(mimeType) ? 'audio' : 'image', createdAt: asset.createdAt, userId: asset.userId }, new Uint8Array(asset.data));
      }
      default: value = null;
    }
    return value === null || value === undefined || !belongsToCurrentBrowserUser(value as { userId?: string | null }) ? null : encode(value);
  }

  private async browserParent(entry: SyncJournalEntry): Promise<string | null> {
    const ownedParent = async <T extends { userId?: string | null }>(
      itemPromise: Promise<T | undefined>,
      parent: (item: T) => string | null,
    ): Promise<string | null> => {
      const item = await itemPromise;
      return item && belongsToCurrentBrowserUser(item) ? parent(item) : null;
    };
    switch (entry.entityType) {
      case 'folder': return ownedParent(db.folders.get(entry.entityId), item => item.parentId ?? entry.workspaceId);
      case 'notebook': return ownedParent(db.notebooks.get(entry.entityId), item => item.folderId ?? entry.workspaceId);
      case 'notebookSection': return ownedParent(db.notebookSections.get(entry.entityId), item => item.notebookId ?? null);
      case 'notebookPage': return ownedParent(db.notebookPages.get(entry.entityId), item => item.sectionId ?? item.notebookId ?? null);
      case 'pageContent': return ownedParent(db.notebookPageContents.get(entry.entityId), () => entry.entityId);
      case 'canvasScene': return ownedParent(db.canvasData.get(entry.entityId), () => entry.entityId);
      case 'pageDrawing': return ownedParent(db.notebookPageDrawings.get(entry.entityId), () => parsePdfAnnotationStorageId(entry.entityId)?.ownerPageId ?? entry.entityId);
      case 'canvasFile': return ownedParent(db.canvasFiles.get(entry.entityId), item => item.folderId ?? item.notebookId ?? entry.workspaceId);
      case 'customBlock': return ownedParent(db.customBlocks.get(entry.entityId), item => item.canvasFileId ?? null);
      case 'asset': {
        const pdf = await db.pdfFiles.get(entry.entityId);
        if (pdf && belongsToCurrentBrowserUser(pdf)) return pdf.canvasFileId ?? null;
        const image = await db.imageFiles.get(entry.entityId);
        return image && belongsToCurrentBrowserUser(image) ? image.canvasFileId ?? null : null;
      }
      default: return null;
    }
  }
}
