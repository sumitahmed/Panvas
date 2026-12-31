/** Google Drive v3 adapter for Panvas-owned folders and immutable objects. */
import type { CloudSyncProvider, ObjectPutResult, ObjectUpload, ProviderConnectionInfo, ProviderRequestMetrics, RemoteManifestRead, RemoteWorkspaceSummary, SyncManifestV1 } from './types.ts';
import { ProviderConflictError } from './engine.ts';
import { connectBrowserGoogle, disconnectBrowserGoogle, getBrowserGoogleConnection, getBrowserGoogleToken, refreshBrowserGoogleToken } from './browserGoogleAuth.ts';
import { CloudOperationError } from './errors.ts';

export class AuthExpiredError extends Error {
  readonly status = 401;
  constructor(message = 'Google authorization expired or revoked.') { super(message); this.name = 'AuthExpiredError'; }
}

export class RateLimitedError extends Error {
  readonly status = 429;
  constructor(message = 'Google Drive is temporarily rate limited. Retry later.') { super(message); this.name = 'RateLimitedError'; }
}

export class GoogleDriveTimeoutError extends Error {
  constructor(stage: string) { super(`${stage} timed out.`); this.name = 'GoogleDriveTimeoutError'; }
}

export class GoogleDriveApiError extends Error {
  readonly status: number; readonly reason: string; readonly stage: string; readonly details?: string;
  constructor(opts: { stage: string; status: number; reason: string; message: string; details?: string }) {
    super(`${opts.stage} failed: ${opts.status} ${opts.reason} — ${opts.message}`);
    this.name = 'GoogleDriveApiError'; this.status = opts.status; this.reason = opts.reason; this.stage = opts.stage; this.details = opts.details;
  }
}

type DriveFile = { id: string; name: string; size?: string; md5Checksum?: string; version?: string; modifiedTime?: string; mimeType?: string };

export interface DriveTransferActivity {
  op: string;
  bytesDone?: number;
  bytesTotal?: number;
  detail?: string;
}

export interface ObjectPutOptions {
  /** Set only when the caller just verified absence via getMetadataBatch in this cycle. */
  skipExistenceCheck?: boolean;
}

export interface GoogleDriveProviderOptions {
  tokenProvider?: () => Promise<string | null>;
  tokenRefresher?: () => Promise<string | null>;
  fetchFn?: typeof fetch;
  apiBaseUrl?: string;
  uploadBaseUrl?: string;
  requestTimeoutMs?: number;
  uploadTimeoutMs?: number;
  maxRetries?: number;
  sleepFn?: (ms: number) => Promise<void>;
  randomFn?: () => number;
  /** Optional child namespace below Panvas/. Legacy sync leaves this unset. */
  remoteNamespace?: string;
  assertCurrent?: () => void;
  storageSpace?: 'appDataFolder' | 'drive';
  rootFolderId?: string;
  onTransferActivity?: (event: DriveTransferActivity) => void;
  onRateLimit?: () => void;
}

const DEFAULT_API_BASE = 'https://www.googleapis.com/drive/v3';
const DEFAULT_UPLOAD_BASE = 'https://www.googleapis.com/upload/drive/v3';
export const LARGE_OBJECT_BYTES = 2 * 1024 * 1024;
export const RESUMABLE_CHUNK_GRANULARITY = 256 * 1024;
export const DEFAULT_RESUMABLE_CHUNK_BYTES = 2 * 1024 * 1024; // 8 * 256 KiB
export const SLOW_RESUMABLE_CHUNK_BYTES = 1 * 1024 * 1024;    // 4 * 256 KiB
const SLOW_CHUNK_THRESHOLD_MS = 25_000;
const METADATA_BATCH_SIZE = 75;
const GENERATED_ID_BATCH_SIZE = 100;
const MAX_OBJECT_FILES_CACHE = 2000;
const OBJECT_METADATA_FRESH_MS = 60_000;
const EMPTY_METRICS = (): ProviderRequestMetrics => ({ requests: 0, retries: 0, backoffMs: 0, timeouts: 0 });
const escapeQuery = (value: string) => value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
const isNodeRuntime = () => typeof window === 'undefined';

function formatMbPair(doneBytes: number, totalBytes: number): string {
  const fmt = (bytes: number) => {
    const mb = bytes / (1024 * 1024);
    return mb >= 10 ? String(Math.round(mb)) : mb.toFixed(1);
  };
  return `${fmt(doneBytes)}/${fmt(totalBytes)} MB`;
}

function parseResumableRangeEnd(rangeHeader: string | null): number | null {
  if (!rangeHeader) return null;
  const match = /bytes=\d+-(\d+)/i.exec(rangeHeader);
  if (!match) return null;
  const end = Number(match[1]);
  return Number.isSafeInteger(end) && end >= 0 ? end : null;
}

export class GoogleDriveSyncProvider implements CloudSyncProvider {
  readonly id = 'googledrive' as const;
  readonly supportsResumableUpload = true;
  private readonly tokenProvider: () => Promise<string | null>;
  private readonly tokenRefresher: () => Promise<string | null>;
  private readonly fetchFn: typeof fetch;
  private readonly apiBaseUrl: string;
  private readonly uploadBaseUrl: string;
  private readonly requestTimeoutMs: number;
  private readonly uploadTimeoutMs: number;
  private readonly maxRetries: number;
  private readonly sleepFn: (ms: number) => Promise<void>;
  private readonly randomFn: () => number;
  private readonly remoteNamespace: string | null;
  private readonly assertCurrent: () => void;
  private readonly storageSpace: 'appDataFolder' | 'drive';
  private readonly optionsRootFolderId: string | null;
  private metrics = EMPTY_METRICS();
  private rootFolderId: string | null = null;
  private objectsFolderId: string | null = null;
  private workspacesFolderId: string | null = null;
  private workspaceFolders = new Map<string, string>();
  private manifestFiles = new Map<string, DriveFile>();
  private missingManifests = new Set<string>();
  private objectFiles = new Map<string, DriveFile>();
  private objectFilesFreshAt = new Map<string, number>();
  private objectIndexPromise: Promise<void> | null = null;
  private objectIndexLoaded = false;
  private rootJsonFiles = new Map<string, DriveFile>();
  private workspaceJsonFiles = new Map<string, DriveFile>();
  private tokenRefreshPromise: Promise<string | null> | null = null;
  private validTokenPromise: Promise<string> | null = null;
  private rootPromise: Promise<string> | null = null;
  private folderPromises = new Map<string, Promise<string>>();
  private creationIds = new Map<string, Promise<string>>();
  private generatedIdPool: string[] = [];
  private generatedIdPoolPromise: Promise<void> | null = null;
  private objectUploads = new Map<string, Promise<ObjectPutResult>>();
  private smallObjectReads = new Map<string, { signature: string; bytes: Uint8Array }>();
  private transferActivityListener?: (event: DriveTransferActivity) => void;
  private rateLimitListener?: () => void;

  constructor(options: GoogleDriveProviderOptions = {}) {
    this.tokenProvider = options.tokenProvider ?? (async () => {
      // Electron Drive operations are executed by the narrow main-process
      // bridge below; an OAuth token must never cross into the renderer.
      if (typeof window !== 'undefined' && window.panvas?.cloudsync?.drive) return null;
      return getBrowserGoogleToken();
    });
    this.tokenRefresher = options.tokenRefresher ?? (async () => {
      if (typeof window !== 'undefined' && window.panvas?.cloudsync?.drive) return null;
      return refreshBrowserGoogleToken();
    });
    this.fetchFn = options.fetchFn ?? globalThis.fetch.bind(globalThis);
    this.apiBaseUrl = options.apiBaseUrl ?? DEFAULT_API_BASE;
    this.uploadBaseUrl = options.uploadBaseUrl ?? DEFAULT_UPLOAD_BASE;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 30_000;
    this.uploadTimeoutMs = options.uploadTimeoutMs ?? 120_000;
    this.maxRetries = Math.max(0, Math.min(5, options.maxRetries ?? 3));
    this.sleepFn = options.sleepFn ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));
    this.randomFn = options.randomFn ?? Math.random;
    this.remoteNamespace = options.remoteNamespace?.trim() || null;
    this.assertCurrent = options.assertCurrent ?? (() => {});
    this.storageSpace = options.storageSpace ?? 'drive';
    this.optionsRootFolderId = options.rootFolderId ?? null;
    this.transferActivityListener = options.onTransferActivity;
    this.rateLimitListener = options.onRateLimit;
  }

  setTransferActivityListener(listener?: (event: DriveTransferActivity) => void): void {
    this.transferActivityListener = listener;
  }

  setRateLimitListener(listener?: () => void): void {
    this.rateLimitListener = listener;
  }

  private emitActivity(event: DriveTransferActivity): void {
    try { this.transferActivityListener?.(event); } catch { /* listener errors must not abort transfer */ }
  }

  private gzipHeaders(token: string): Record<string, string> {
    return isNodeRuntime()
      ? { Authorization: `Bearer ${token}`, 'Accept-Encoding': 'gzip' }
      : { Authorization: `Bearer ${token}` };
  }

  resetRequestMetrics(): void { this.metrics = EMPTY_METRICS(); }
  getRequestMetrics(): ProviderRequestMetrics { return { ...this.metrics }; }

  private electronDrive() {
    if (typeof window === 'undefined') return undefined;
    return this.remoteNamespace === 'sync-v2'
      ? (window.panvas?.cloudsync as any)?.driveV2
      : window.panvas?.cloudsync?.drive;
  }

  private async unwrapElectronDrive<T>(resultPromise: Promise<
    { success: true; value: T }
    | { success: false; errorCode: import('./errors.ts').CloudErrorCode; diagnostic: import('./types.ts').SafeCloudDiagnostic }
  >): Promise<T> {
    const result = await resultPromise;
    if (!result.success) {
      if (result.errorCode === 'conflict') throw new ProviderConflictError();
      if (result.errorCode === 'auth-expired') throw new AuthExpiredError();
      if (result.errorCode === 'rate-limited') throw new RateLimitedError();
      if (result.diagnostic.status) {
        throw new GoogleDriveApiError({
          stage: result.diagnostic.stage,
          status: result.diagnostic.status,
          reason: result.diagnostic.reason,
          message: 'Google Drive operation failed.',
        });
      }
      if (result.errorCode === 'offline' || result.diagnostic.retryable) throw new GoogleDriveTimeoutError(result.diagnostic.stage);
      throw new CloudOperationError(result.errorCode, result.diagnostic);
    }
    return result.value;
  }

  connect(): Promise<ProviderConnectionInfo> {
    if (typeof window !== 'undefined' && window.panvas?.cloudsync?.connect) {
      return (async () => {
        const result = await window.panvas.cloudsync.connect('googledrive');
        if (!result.success || !result.connection) throw new CloudOperationError(result.errorCode ?? 'connection', result.diagnostic ?? { stage: 'authorization', reason: 'connection_failed' });
        this.adoptConnection(result.connection);
        return result.connection;
      })();
    }
    return connectBrowserGoogle().then(connection => {
      this.adoptConnection(connection);
      return connection;
    });
  }

  async disconnect(): Promise<void> {
    this.clearCaches();
    if (typeof localStorage !== 'undefined') for (const key of ['panvas_gdrive_root_id', 'panvas_gdrive_objects_id', 'panvas_gdrive_workspaces_id', 'panvas_gdrive_account_id']) localStorage.removeItem(key);
    if (typeof window !== 'undefined' && window.panvas?.cloudsync?.disconnect) await window.panvas.cloudsync.disconnect('googledrive');
    else await disconnectBrowserGoogle();
  }

  async getAccountInfo(): Promise<ProviderConnectionInfo | null> {
    const connection = typeof window !== 'undefined' && window.panvas?.cloudsync?.getConnection
      ? await window.panvas.cloudsync.getConnection('googledrive')
      : getBrowserGoogleConnection();
    if (connection) this.adoptConnection(connection);
    return connection;
  }

  async ensureAppRoot(): Promise<string> {
    const electronDrive = this.electronDrive();
    if (electronDrive) return this.unwrapElectronDrive(electronDrive.ensureAppRoot());
    if (this.rootFolderId && this.objectsFolderId && this.workspacesFolderId) return this.rootFolderId;
    // Older persistent folder hints were not account-scoped or validated.
    // Discover once per provider lifetime instead of trusting those hints.
    this.rootPromise ??= this.discoverAppRoot().finally(() => { this.rootPromise = null; });
    return this.rootPromise;
  }

  private async discoverAppRoot(): Promise<string> {
    const parent = this.storageSpace === 'appDataFolder' ? 'appDataFolder' : 'root';
    const panvasRootId = this.optionsRootFolderId ?? await this.findOrCreateFolder('Panvas', parent);
    const rootId = this.remoteNamespace ? await this.findOrCreateFolder(this.remoteNamespace, panvasRootId) : panvasRootId;
    const [objectsId, workspacesId] = await Promise.all([this.findOrCreateFolder('objects', rootId), this.findOrCreateFolder('workspaces', rootId)]);
    this.rootFolderId = rootId; this.objectsFolderId = objectsId; this.workspacesFolderId = workspacesId;
    return rootId;
  }

  async findCandidatePanvasRoots(): Promise<DriveFile[]> {
    const electronDrive = this.electronDrive() as any;
    if (electronDrive?.findCandidatePanvasRoots) return this.unwrapElectronDrive(electronDrive.findCandidatePanvasRoots());
    const token = await this.getValidToken();
    const query = `name = 'Panvas' and mimeType = 'application/vnd.google-apps.folder' and trashed = false and 'root' in parents`;
    const response = await this.request('Candidate Panvas roots discovery', `${this.apiBaseUrl}/files?q=${encodeURIComponent(query)}&spaces=drive&fields=files(id,name,modifiedTime)`, { headers: { Authorization: `Bearer ${token}` } });
    if (!response.ok) await this.handleHttpError(response, 'Candidate Panvas roots discovery');
    return (await response.json()).files ?? [];
  }

  async readManifest(workspaceId: string): Promise<RemoteManifestRead> {
    const electronDrive = this.electronDrive();
    if (electronDrive) return this.unwrapElectronDrive(electronDrive.readManifest(workspaceId));
    await this.ensureAppRoot();
    const wsFolderId = await this.ensureWorkspaceFolder(workspaceId);
    // Refresh metadata on every cycle. If file ID is already known, read direct metadata
    // with strong consistency instead of depending on search index latency.
    const cached = this.manifestFiles.get(workspaceId);
    const file = (cached && cached.id)
      ? await this.getFileMetadata(cached.id) ?? await this.findFile('manifest.json', wsFolderId)
      : await this.findFile('manifest.json', wsFolderId);
    if (!file) { this.missingManifests.add(workspaceId); return { manifest: null, etag: null }; }
    this.manifestFiles.set(workspaceId, file); this.missingManifests.delete(workspaceId);
    const token = await this.getValidToken();
    const response = await this.request(`Manifest download for workspace "${workspaceId}"`, `${this.apiBaseUrl}/files/${file.id}?alt=media`, { headers: { Authorization: `Bearer ${token}` } });
    if (response.status === 404) { this.manifestFiles.delete(workspaceId); this.missingManifests.add(workspaceId); return { manifest: null, etag: null }; }
    if (!response.ok) await this.handleHttpError(response, `Manifest download for workspace "${workspaceId}"`);
    const text = await response.text();
    try { return { manifest: JSON.parse(text), etag: this.etag(file) }; }
    catch { return { manifest: { format: 'corrupt' } as any, etag: file.id }; }
  }

  async writeManifest(workspaceId: string, manifest: SyncManifestV1, ifMatch: string | null): Promise<{ etag: string }> {
    const electronDrive = this.electronDrive();
    if (electronDrive) return this.unwrapElectronDrive(electronDrive.writeManifest(workspaceId, manifest, ifMatch));
    await this.ensureAppRoot();
    const wsFolderId = await this.ensureWorkspaceFolder(workspaceId);
    // Re-read current metadata immediately before writing so a manifest changed by
    // another device is rejected instead of being overwritten with stale state.
    const cached = this.manifestFiles.get(workspaceId);
    let file = (cached && cached.id)
      ? await this.getFileMetadata(cached.id) ?? await this.findFile('manifest.json', wsFolderId)
      : await this.findFile('manifest.json', wsFolderId);
    const content = JSON.stringify(manifest, null, 2);
    if (file) {
      if (ifMatch !== null && ifMatch !== this.etag(file)) throw new ProviderConflictError();
      const token = await this.getValidToken();
      const response = await this.request(`Manifest update for workspace "${workspaceId}"`, `${this.uploadBaseUrl}/files/${file.id}?uploadType=media&fields=id,name,size,md5Checksum,version,modifiedTime`, { method: 'PATCH', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json; charset=utf-8' }, body: content });
      if (!response.ok) await this.handleHttpError(response, `Manifest update for workspace "${workspaceId}"`);
      const updated = await response.json() as DriveFile;
      file = { ...file, ...updated }; this.manifestFiles.set(workspaceId, file);
      return { etag: this.etag(file) };
    }
    if (ifMatch !== null) throw new ProviderConflictError();
    const token = await this.getValidToken();
    const created = await this.createFileMultipart({ name: 'manifest.json', parentFolderId: wsFolderId, mimeType: 'application/json', content: new TextEncoder().encode(content), token });
    file = { ...created, name: 'manifest.json' }; this.manifestFiles.set(workspaceId, file); this.missingManifests.delete(workspaceId);
    return { etag: this.etag(file) };
  }

  async readRootJson<T>(name: string): Promise<{ value: T | null; etag: string | null }> {
    const electronDrive = this.electronDrive() as any;
    if (electronDrive?.readRootJson) return this.unwrapElectronDrive(electronDrive.readRootJson(name));
    await this.ensureAppRoot();
    const cached = this.rootJsonFiles.get(name);
    const file = (cached ? await this.getFileMetadata(cached.id) : null) ?? await this.findFile(name, this.rootFolderId!);
    if (!file) return { value: null, etag: null };
    this.rootJsonFiles.set(name, file);
    return this.downloadJson<T>(file, `Root file ${name}`);
  }

  async writeRootJson(name: string, value: unknown, ifMatch: string | null): Promise<{ etag: string }> {
    const electronDrive = this.electronDrive() as any;
    if (electronDrive?.writeRootJson) return this.unwrapElectronDrive(electronDrive.writeRootJson(name, value, ifMatch));
    await this.ensureAppRoot();
    return this.writeJson(name, this.rootFolderId!, value, ifMatch, this.rootJsonFiles);
  }

  async readWorkspaceJson<T>(workspaceId: string, name: string): Promise<{ value: T | null; etag: string | null }> {
    const electronDrive = this.electronDrive() as any;
    if (electronDrive?.readWorkspaceJson) return this.unwrapElectronDrive(electronDrive.readWorkspaceJson(workspaceId, name));
    await this.ensureAppRoot();
    const folderId = await this.ensureWorkspaceFolder(workspaceId);
    const key = `${workspaceId}:${name}`;
    const cached = this.workspaceJsonFiles.get(key);
    const file = (cached ? await this.getFileMetadata(cached.id) : null) ?? await this.findFile(name, folderId);
    if (!file) return { value: null, etag: null };
    this.workspaceJsonFiles.set(key, file);
    return this.downloadJson<T>(file, `Workspace file ${name}`);
  }

  async writeWorkspaceJson(workspaceId: string, name: string, value: unknown, ifMatch: string | null): Promise<{ etag: string }> {
    const electronDrive = this.electronDrive() as any;
    if (electronDrive?.writeWorkspaceJson) return this.unwrapElectronDrive(electronDrive.writeWorkspaceJson(workspaceId, name, value, ifMatch));
    await this.ensureAppRoot();
    const folderId = await this.ensureWorkspaceFolder(workspaceId);
    return this.writeJson(name, folderId, value, ifMatch, this.workspaceJsonFiles, `${workspaceId}:${name}`);
  }

  async getObject(_workspaceId: string, hash: string): Promise<Uint8Array> {
    const electronDrive = this.electronDrive();
    if (electronDrive) return this.unwrapElectronDrive(electronDrive.getObject(_workspaceId, hash));
    await this.ensureAppRoot();
    // V2 prepareObjects() populates fresh object metadata via getMetadataBatch()
    // immediately before downloads. Reuse that verified DriveFile ID directly
    // instead of paying a second metadata HTTP round-trip per object, and fall
    // back to full re-validation if Drive returns 404.
    const freshAt = this.objectFilesFreshAt.get(hash) ?? 0;
    const useFreshCached = this.remoteNamespace === 'sync-v2'
      && this.objectFiles.has(hash)
      && (Date.now() - freshAt) < OBJECT_METADATA_FRESH_MS;
    let objectFile = await this.resolveObjectFile(hash, !useFreshCached);
    if (!objectFile) throw new CloudOperationError('sync', { stage: 'object-download', reason: 'remote-object-missing', operation: 'download', retryable: false });
    // Fresh Drive metadata guards reuse of immutable bytes. A changed checksum,
    // version, size or ID forces a download; mutable JSON is never cached here.
    const signature = JSON.stringify([objectFile.id, objectFile.size, objectFile.md5Checksum, objectFile.version, objectFile.modifiedTime]);
    const cached = this.smallObjectReads.get(hash);
    if (cached?.signature === signature && (objectFile.md5Checksum || objectFile.version)) return cached.bytes.slice();
    const token = await this.getValidToken();
    this.emitActivity({ op: 'getObject', detail: 'getObject' });
    let response = await this.request(`Object download for "${hash}"`, `${this.apiBaseUrl}/files/${objectFile.id}?alt=media`, { headers: this.gzipHeaders(token) }, this.uploadTimeoutMs);
    if (response.status === 404 && useFreshCached) {
      this.objectFiles.delete(hash);
      this.objectFilesFreshAt.delete(hash);
      objectFile = await this.resolveObjectFile(hash, true);
      if (!objectFile) throw new CloudOperationError('sync', { stage: 'object-download', reason: 'remote-object-missing', operation: 'download', retryable: false });
      const retryToken = await this.getValidToken();
      response = await this.request(`Object download for "${hash}"`, `${this.apiBaseUrl}/files/${objectFile.id}?alt=media`, { headers: this.gzipHeaders(retryToken) }, this.uploadTimeoutMs);
    }
    if (!response.ok) await this.handleHttpError(response, `Object download for "${hash}"`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    this.emitActivity({ op: 'getObject-done', bytesDone: bytes.byteLength, bytesTotal: bytes.byteLength, detail: 'getObject' });
    if (bytes.byteLength <= 64 * 1024 && (objectFile.md5Checksum || objectFile.version)) {
      this.smallObjectReads.delete(hash);
      if (this.smallObjectReads.size >= 32) this.smallObjectReads.delete(this.smallObjectReads.keys().next().value!);
      this.smallObjectReads.set(hash, { signature, bytes: bytes.slice() });
    }
    return bytes;
  }

  async putLocalObjectIfAbsent(
    workspaceId: string,
    spec: import('./engine.ts').DirectUploadSpec,
    options?: ObjectPutOptions,
  ): Promise<ObjectPutResult> {
    this.assertCurrent();
    this.smallObjectReads.delete(spec.hash);
    const electronDrive = this.electronDrive() as any;
    if (electronDrive?.putLocalObjectIfAbsent) {
      return this.unwrapElectronDrive(electronDrive.putLocalObjectIfAbsent(workspaceId, spec, options));
    }
    throw new Error('Direct local object upload is unavailable in this runtime.');
  }

  async downloadAssetToDisk(
    hash: string,
  ): Promise<{ metadata: import('./assetEnvelope.ts').AssetEnvelopeMetadata; byteLength: number }> {
    this.assertCurrent();
    const electronDrive = this.electronDrive() as any;
    if (electronDrive?.downloadAssetToDisk) {
      return this.unwrapElectronDrive(electronDrive.downloadAssetToDisk(hash));
    }
    throw new Error('Direct disk asset download is unavailable in this runtime.');
  }

  async putObjectIfAbsent(workspaceId: string, upload: ObjectUpload, options?: ObjectPutOptions): Promise<ObjectPutResult> {
    this.assertCurrent();
    this.smallObjectReads.delete(upload.hash);
    let pending = this.objectUploads.get(upload.hash);
    if (!pending) {
      pending = this.putObject(workspaceId, upload, options).finally(() => {
        if (this.objectUploads.get(upload.hash) === pending) this.objectUploads.delete(upload.hash);
      });
      this.objectUploads.set(upload.hash, pending);
    }
    return pending;
  }

  private async putObject(workspaceId: string, upload: ObjectUpload, options?: ObjectPutOptions): Promise<ObjectPutResult> {
    const electronDrive = this.electronDrive() as any;
    if (electronDrive) {
      return this.unwrapElectronDrive(
        this.remoteNamespace === 'sync-v2'
          ? electronDrive.putObjectIfAbsent(workspaceId, upload, options)
          : electronDrive.putObjectIfAbsent(workspaceId, upload),
      );
    }
    await this.ensureAppRoot();
    // V2 retains positive file IDs, never a durable absence proof. When the
    // caller just ran getMetadataBatch for this upload batch, skip the
    // redundant per-file files.list lookup and rely on cached positive IDs
    // plus idempotent 409 Conflict handling on creation.
    if (this.remoteNamespace === 'sync-v2') {
      const cached = this.objectFiles.get(upload.hash);
      const cachedFresh = cached && (Date.now() - (this.objectFilesFreshAt.get(upload.hash) ?? 0)) < OBJECT_METADATA_FRESH_MS;
      let existing: DriveFile | null = options?.skipExistenceCheck
        ? (cachedFresh ? cached : null)
        : await this.resolveObjectFile(upload.hash);
      if (existing && Number(existing.size) !== upload.bytes.byteLength) {
        const matching = await this.findFile(upload.hash, this.objectsFolderId!, true, upload.bytes.byteLength);
        if (matching) { existing = matching; this.rememberObjectFile(upload.hash, matching); }
      }
      if (existing && Number(existing.size) === upload.bytes.byteLength) return 'present';
      if (existing) throw new CloudOperationError('sync', { stage: 'object-upload', reason: 'existing-object-size-mismatch', operation: 'verify-object', retryable: false });
    } else {
      await this.ensureObjectIndex();
      const existing = this.objectFiles.get(upload.hash);
      if (existing) return 'present';
    }
    if (upload.bytes.byteLength > LARGE_OBJECT_BYTES) await this.uploadLargeObject(workspaceId, upload);
    else {
      this.emitActivity({ op: 'putObject-multipart', bytesDone: 0, bytesTotal: upload.bytes.byteLength, detail: 'putObject-multipart' });
      const token = await this.getValidToken();
      const created = await this.createFileMultipart({
        name: upload.hash,
        parentFolderId: this.objectsFolderId!,
        mimeType: 'application/octet-stream',
        content: upload.bytes,
        token,
        fields: this.remoteNamespace === 'sync-v2' ? 'id,size' : 'id,name,size,md5Checksum,version,modifiedTime',
      });
      this.rememberObjectFile(upload.hash, { ...created, name: upload.hash });
      this.emitActivity({ op: 'putObject-multipart-done', bytesDone: upload.bytes.byteLength, bytesTotal: upload.bytes.byteLength, detail: 'putObject-multipart' });
    }
    return 'uploaded';
  }

  async uploadLargeObject(_workspaceId: string, upload: ObjectUpload): Promise<void> {
    await this.ensureAppRoot();
    const totalBytes = upload.bytes.byteLength;
    let chunkSize = DEFAULT_RESUMABLE_CHUNK_BYTES;
    const maxSessionRestarts = 2;
    const fields = this.remoteNamespace === 'sync-v2' ? 'id,size' : 'id,name,size,md5Checksum,version,modifiedTime';

    for (let sessionAttempt = 0; sessionAttempt <= maxSessionRestarts; sessionAttempt += 1) {
      this.assertCurrent();
      const token = await this.getValidToken();
      const id = await this.creationId(upload.hash, this.objectsFolderId!);
      this.emitActivity({ op: 'putObject-resumable-init', bytesDone: 0, bytesTotal: totalBytes, detail: `putObject-chunk (${formatMbPair(0, totalBytes)})` });
      const initResponse = await this.request(
        `Initiating resumable upload for "${upload.hash}"`,
        `${this.uploadBaseUrl}/files?uploadType=resumable&fields=${fields}`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json; charset=utf-8',
            'X-Upload-Content-Type': 'application/octet-stream',
            'X-Upload-Content-Length': String(totalBytes),
          },
          body: JSON.stringify({ id, name: upload.hash, parents: [this.objectsFolderId!] }),
        },
        this.requestTimeoutMs,
      );
      if (initResponse.status === 409) {
        const existing = await this.getFileMetadata(id);
        if (existing) { this.rememberObjectFile(upload.hash, existing); return; }
      }
      if (!initResponse.ok) await this.handleHttpError(initResponse, `Initiating resumable upload for "${upload.hash}"`);
      const sessionUri = initResponse.headers.get('Location');
      if (!sessionUri) throw new Error('Resumable upload session URI missing from Google Drive response');

      let offset = 0;
      let sessionExpired = false;
      let consecutiveChunkErrors = 0;

      while (offset < totalBytes) {
        this.assertCurrent();
        const remaining = totalBytes - offset;
        const size = remaining <= chunkSize
          ? remaining
          : Math.max(RESUMABLE_CHUNK_GRANULARITY, Math.floor(chunkSize / RESUMABLE_CHUNK_GRANULARITY) * RESUMABLE_CHUNK_GRANULARITY);
        const end = offset + size - 1;
        const chunk = upload.bytes.subarray(offset, end + 1);
        const detail = `putObject-chunk (${formatMbPair(offset, totalBytes)})`;
        this.emitActivity({ op: 'putObject-chunk', bytesDone: offset, bytesTotal: totalBytes, detail });
        const chunkStartedAt = Date.now();

        try {
          const chunkResponse = await this.sendSingleRequest(
            `Uploading resumable chunk for "${upload.hash}"`,
            sessionUri,
            {
              method: 'PUT',
              headers: {
                'Content-Length': String(chunk.byteLength),
                'Content-Type': 'application/octet-stream',
                'Content-Range': `bytes ${offset}-${end}/${totalBytes}`,
              },
              body: chunk as unknown as BodyInit,
            },
            this.uploadTimeoutMs,
          );

          if (chunkResponse.status === 308) {
            consecutiveChunkErrors = 0;
            const rangeEnd = parseResumableRangeEnd(chunkResponse.headers.get('Range'));
            const nextOffset = rangeEnd !== null ? Math.min(totalBytes, rangeEnd + 1) : end + 1;
            const chunkElapsedMs = Date.now() - chunkStartedAt;
            if (chunkElapsedMs > SLOW_CHUNK_THRESHOLD_MS && chunkSize > SLOW_RESUMABLE_CHUNK_BYTES) {
              chunkSize = SLOW_RESUMABLE_CHUNK_BYTES;
            }
            offset = nextOffset;
            this.emitActivity({ op: 'putObject-chunk', bytesDone: offset, bytesTotal: totalBytes, detail: `putObject-chunk (${formatMbPair(offset, totalBytes)})` });
            continue;
          }

          if (chunkResponse.status === 200 || chunkResponse.status === 201) {
            const file = await chunkResponse.json().catch(() => null) as DriveFile | null;
            if (file?.id) this.rememberObjectFile(upload.hash, { ...file, name: upload.hash });
            this.emitActivity({ op: 'putObject-chunk-done', bytesDone: totalBytes, bytesTotal: totalBytes, detail: `putObject-chunk (${formatMbPair(totalBytes, totalBytes)})` });
            return;
          }

          if (chunkResponse.status === 404 || chunkResponse.status === 410) {
            sessionExpired = true;
            break;
          }

          const isRateLimit = chunkResponse.status === 429 || (chunkResponse.status === 403 && await this.isRateLimit403(chunkResponse));
          const retryableStatus = isRateLimit || chunkResponse.status === 408 || chunkResponse.status >= 500;
          if (!retryableStatus || consecutiveChunkErrors >= this.maxRetries) {
            await this.handleHttpError(chunkResponse, `Uploading resumable payload for "${upload.hash}"`);
          }
          if (isRateLimit) this.rateLimitListener?.();
          const delay = this.retryDelay(chunkResponse, consecutiveChunkErrors);
          consecutiveChunkErrors += 1;
          this.metrics.retries += 1;
          this.metrics.backoffMs += Math.round(delay);
          this.emitActivity({ op: 'retry', bytesDone: offset, bytesTotal: totalBytes, detail: `putObject-retry (${formatMbPair(offset, totalBytes)})` });
          await this.sleepFn(delay);
        } catch (error) {
          const timedOut = error instanceof GoogleDriveTimeoutError || (error as Error)?.name === 'AbortError';
          if (timedOut) {
            this.metrics.timeouts += 1;
            if (chunkSize > SLOW_RESUMABLE_CHUNK_BYTES) chunkSize = SLOW_RESUMABLE_CHUNK_BYTES;
          }
          if (consecutiveChunkErrors >= this.maxRetries || (!timedOut && (error as Error)?.name !== 'TypeError')) {
            throw error;
          }
          const delay = Math.min(64_000, 1000 * 2 ** consecutiveChunkErrors) + Math.floor(this.randomFn() * 1000);
          consecutiveChunkErrors += 1;
          this.metrics.retries += 1;
          this.metrics.backoffMs += Math.round(delay);
          this.emitActivity({ op: 'retry', bytesDone: offset, bytesTotal: totalBytes, detail: `putObject-retry (${formatMbPair(offset, totalBytes)})` });
          await this.sleepFn(delay);
        }

        // Probe Google Drive resumable session status to recover the exact server offset.
        const probe = await this.probeResumableOffset(sessionUri, totalBytes, upload.hash);
        if (probe.status === 'complete') {
          if (probe.file?.id) this.rememberObjectFile(upload.hash, { ...probe.file, name: upload.hash });
          this.emitActivity({ op: 'putObject-chunk-done', bytesDone: totalBytes, bytesTotal: totalBytes, detail: `putObject-chunk (${formatMbPair(totalBytes, totalBytes)})` });
          return;
        }
        if (probe.status === 'expired') {
          sessionExpired = true;
          break;
        }
        offset = probe.offset;
      }

      if (!sessionExpired) break;
      this.emitActivity({ op: 'retry', bytesDone: 0, bytesTotal: totalBytes, detail: `putObject-session-restart (${formatMbPair(0, totalBytes)})` });
    }
    throw new CloudOperationError('sync', { stage: 'object-upload', reason: 'resumable-session-expired', operation: 'upload-large-object', retryable: true });
  }

  private async probeResumableOffset(
    sessionUri: string,
    totalBytes: number,
    hash: string,
  ): Promise<{ status: 'resume'; offset: number } | { status: 'complete'; file: DriveFile | null } | { status: 'expired' }> {
    try {
      const response = await this.sendSingleRequest(
        `Checking resumable upload offset for "${hash}"`,
        sessionUri,
        {
          method: 'PUT',
          headers: { 'Content-Length': '0', 'Content-Range': `bytes */${totalBytes}` },
        },
        this.requestTimeoutMs,
      );
      if (response.status === 200 || response.status === 201) {
        const file = await response.json().catch(() => null) as DriveFile | null;
        return { status: 'complete', file };
      }
      if (response.status === 308) {
        const rangeEnd = parseResumableRangeEnd(response.headers.get('Range'));
        return { status: 'resume', offset: rangeEnd !== null ? Math.min(totalBytes, rangeEnd + 1) : 0 };
      }
      if (response.status === 404 || response.status === 410) return { status: 'expired' };
      return { status: 'resume', offset: 0 };
    } catch {
      return { status: 'resume', offset: 0 };
    }
  }

  async deleteObject(_workspaceId: string, hash: string): Promise<void> {
    const electronDrive = this.electronDrive();
    if (electronDrive) { await this.unwrapElectronDrive(electronDrive.deleteObject(_workspaceId, hash)); return; }
    await this.ensureAppRoot(); await this.ensureObjectIndex(); const file = this.objectFiles.get(hash); if (!file) return;
    const token = await this.getValidToken(); const response = await this.request(`Object deletion for "${hash}"`, `${this.apiBaseUrl}/files/${file.id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } });
    if (!response.ok && response.status !== 404) await this.handleHttpError(response, `Object deletion for "${hash}"`); this.objectFiles.delete(hash); this.objectFilesFreshAt.delete(hash);
  }

  async moveObject(_workspaceId: string, fromHash: string, toHash: string): Promise<void> {
    const electronDrive = this.electronDrive();
    if (electronDrive) { await this.unwrapElectronDrive(electronDrive.moveObject(_workspaceId, fromHash, toHash)); return; }
    await this.ensureAppRoot(); await this.ensureObjectIndex(); const file = this.objectFiles.get(fromHash); if (!file) return;
    const token = await this.getValidToken(); const response = await this.request(`Object rename from "${fromHash}"`, `${this.apiBaseUrl}/files/${file.id}`, { method: 'PATCH', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json; charset=utf-8' }, body: JSON.stringify({ name: toHash }) });
    if (!response.ok) await this.handleHttpError(response, `Object rename from "${fromHash}"`); this.objectFiles.delete(fromHash); this.objectFilesFreshAt.delete(fromHash); this.rememberObjectFile(toHash, { ...file, name: toHash });
  }

  async getMetadata(_workspaceId: string, hash: string): Promise<{ size: number } | null> {
    const electronDrive = this.electronDrive();
    if (electronDrive) return this.unwrapElectronDrive(electronDrive.getMetadata(_workspaceId, hash));
    await this.ensureAppRoot();
    // In V2, when the file was just confirmed with an explicit positive size in
    // this cycle (e.g. returned directly by upload or getMetadataBatch), avoid a
    // redundant GET /files/<id> round-trip. Entries without an explicit size
    // (or outside the fresh window) still revalidate directly against Drive.
    if (this.remoteNamespace === 'sync-v2') {
      const cached = this.objectFiles.get(hash);
      const freshAt = this.objectFilesFreshAt.get(hash) ?? 0;
      if (cached && cached.size !== undefined && Number(cached.size) > 0 && (Date.now() - freshAt) < OBJECT_METADATA_FRESH_MS) {
        return { size: Number(cached.size) };
      }
    }
    const file = await this.resolveObjectFile(hash);
    if (!file || file.size === undefined) return null;
    return { size: Number(file.size) };
  }

  /** Validate only manifest objects in bounded name queries. Results expire at
   * the engine's cycle boundary; misses evict stale cached IDs and are never cached as absent. */
  async getMetadataBatch(hashes: readonly string[]): Promise<Array<{ hash: string; size: number }>> {
    if (hashes.some(hash => !/^[a-f0-9]{64}$/.test(hash))) throw new Error('Invalid object hash.');
    const electronDrive = this.electronDrive() as any;
    if (electronDrive?.getMetadataBatch) return this.unwrapElectronDrive(electronDrive.getMetadataBatch(hashes));
    await this.ensureAppRoot();
    const unique = [...new Set(hashes)];
    const found = new Map<string, DriveFile>();
    const chunks: string[][] = [];
    for (let start = 0; start < unique.length; start += METADATA_BATCH_SIZE) {
      chunks.push(unique.slice(start, start + METADATA_BATCH_SIZE));
    }
    const METADATA_BATCH_CONCURRENCY = 4;
    let nextChunkIdx = 0;
    let completedCount = 0;
    const worker = async () => {
      while (nextChunkIdx < chunks.length) {
        const chunkIdx = nextChunkIdx++;
        const names = chunks[chunkIdx];
        const accepted = new Set(names);
        const query = `trashed = false and '${escapeQuery(this.objectsFolderId!)}' in parents and (${names.map(hash => `name = '${hash}'`).join(' or ')})`;
        let pageToken: string | undefined;
        do {
          this.emitActivity({ op: 'metadata-batch', detail: `metadata-batch (${Math.min(unique.length, completedCount + names.length)}/${unique.length})` });
          const token = await this.getValidToken();
          const params = new URLSearchParams({ q: query, spaces: this.storageSpace, pageSize: '1000', fields: 'nextPageToken,incompleteSearch,files(id,name,size,md5Checksum,version)' });
          if (pageToken) params.set('pageToken', pageToken);
          const response = await this.request('Manifest object metadata', `${this.apiBaseUrl}/files?${params}`, { headers: this.gzipHeaders(token) });
          if (!response.ok) await this.handleHttpError(response, 'Manifest object metadata');
          const page = await response.json() as { files?: DriveFile[]; nextPageToken?: string; incompleteSearch?: boolean };
          if (page.incompleteSearch) throw new CloudOperationError('sync', { stage: 'manifest-validation', reason: 'object-search-incomplete', retryable: true });
          for (const file of page.files ?? []) {
            if (!accepted.has(file.name) || !Number.isSafeInteger(Number(file.size)) || Number(file.size) <= 0) continue;
            const previous = found.get(file.name);
            if (!previous || file.id < previous.id) found.set(file.name, file);
          }
          pageToken = page.nextPageToken;
        } while (pageToken);
        completedCount += names.length;
      }
    };
    const workerCount = Math.min(METADATA_BATCH_CONCURRENCY, chunks.length);
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
    // Evict any queried hash that Drive did not return so a deleted remote
    // object can never survive in objectFiles across cycles.
    for (const hash of unique) {
      const file = found.get(hash);
      if (file) this.rememberObjectFile(hash, file);
      else {
        this.objectFiles.delete(hash);
        this.objectFilesFreshAt.delete(hash);
      }
    }
    return [...found].map(([hash, file]) => ({ hash, size: Number(file.size) }));
  }

  async listRemoteWorkspaces(): Promise<RemoteWorkspaceSummary[]> {
    const electronDrive = this.electronDrive();
    if (electronDrive) return this.unwrapElectronDrive(electronDrive.listRemoteWorkspaces());
    await this.ensureAppRoot();
    const token = await this.getValidToken();
    const query = `mimeType = 'application/vnd.google-apps.folder' and trashed = false and '${this.workspacesFolderId}' in parents`;
    const response = await this.request('Remote workspace discovery', `${this.apiBaseUrl}/files?q=${encodeURIComponent(query)}&spaces=${this.storageSpace}&pageSize=1000&fields=files(id,name,modifiedTime)`, { headers: { Authorization: `Bearer ${token}` } });
    if (!response.ok) await this.handleHttpError(response, 'Remote workspace discovery');
    const rawFiles: DriveFile[] = (await response.json()).files ?? [];
    const validFolders = rawFiles.filter((file: DriveFile) => file.name !== 'default' && /^ws-[A-Za-z0-9_-]+$/.test(file.name));
    const uniqueByWorkspace = new Map<string, DriveFile>();
    for (const folder of validFolders) {
      const current = uniqueByWorkspace.get(folder.name);
      if (!current || String(folder.modifiedTime ?? '') > String(current.modifiedTime ?? '')) uniqueByWorkspace.set(folder.name, folder);
    }
    const summaries: RemoteWorkspaceSummary[] = [];
    for (const folder of uniqueByWorkspace.values()) {
      this.workspaceFolders.set(folder.name, folder.id);
      summaries.push({ workspaceId: folder.name, name: folder.name, revision: 0, generatedAt: folder.modifiedTime ?? '', recordCount: 0 });
    }
    return summaries.sort((left, right) => right.generatedAt.localeCompare(left.generatedAt));
  }

  private async downloadJson<T>(file: DriveFile, stage: string): Promise<{ value: T | null; etag: string | null }> {
    const token = await this.getValidToken();
    const response = await this.request(stage, `${this.apiBaseUrl}/files/${file.id}?alt=media`, { headers: this.gzipHeaders(token) });
    if (!response.ok) await this.handleHttpError(response, stage);
    try { return { value: await response.json() as T, etag: this.etag(file) }; }
    catch { throw new Error(`${stage} contains invalid JSON.`); }
  }

  private async writeJson(name: string, parentFolderId: string, value: unknown, ifMatch: string | null, cache: Map<string, DriveFile>, cacheKey = name): Promise<{ etag: string }> {
    let file = cache.get(cacheKey) ?? await this.findFile(name, parentFolderId);
    const content = JSON.stringify(value);
    if (file) {
      let current = await this.getFileMetadata(file.id);
      if (!current) {
        if (ifMatch !== null) throw new ProviderConflictError();
        current = await this.findFile(name, parentFolderId);
      }
      if (current) {
        if (ifMatch !== null && ifMatch !== this.etag(current)) throw new ProviderConflictError();
      } else {
        file = null;
      }
      if (!current) {
        const token = await this.getValidToken();
        file = { ...await this.createFileMultipart({ name, parentFolderId, mimeType: 'application/json', content: new TextEncoder().encode(content), token }), name };
        cache.set(cacheKey, file);
        return { etag: this.etag(file) };
      }
      const token = await this.getValidToken();
      const response = await this.request(`JSON update for ${name}`, `${this.uploadBaseUrl}/files/${current.id}?uploadType=media&fields=id,name,size,md5Checksum,version,modifiedTime`, { method: 'PATCH', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json; charset=utf-8' }, body: content });
      if (!response.ok) await this.handleHttpError(response, `JSON update for ${name}`);
      file = { ...current, ...await response.json() as DriveFile };
    } else {
      if (ifMatch !== null) throw new ProviderConflictError();
      const token = await this.getValidToken();
      file = { ...await this.createFileMultipart({ name, parentFolderId, mimeType: 'application/json', content: new TextEncoder().encode(content), token }), name };
    }
    cache.set(cacheKey, file);
    return { etag: this.etag(file) };
  }

  private rememberObjectFile(hash: string, file: DriveFile): void {
    this.objectFiles.delete(hash);
    this.objectFilesFreshAt.delete(hash);
    if (this.objectFiles.size >= MAX_OBJECT_FILES_CACHE) {
      const oldest = this.objectFiles.keys().next().value;
      if (oldest !== undefined) {
        this.objectFiles.delete(oldest);
        this.objectFilesFreshAt.delete(oldest);
      }
    }
    this.objectFiles.set(hash, file);
    this.objectFilesFreshAt.set(hash, Date.now());
  }

  private async resolveObjectFile(hash: string, validateCached = true): Promise<DriveFile | null> {
    // Incremental V2 sync needs exact hashes, not every historical Drive object.
    if (this.remoteNamespace !== 'sync-v2') await this.ensureObjectIndex();
    const cached = this.objectFiles.get(hash);
    if (cached) {
      if (!validateCached) return cached;
      const current = await this.getFileMetadata(cached.id);
      if (current && (this.remoteNamespace !== 'sync-v2' || (current.name === hash && Number(current.size) > 0))) {
        this.rememberObjectFile(hash, current);
        return current;
      }
      this.objectFiles.delete(hash);
    }
    const file = await this.findFile(hash, this.objectsFolderId!, true);
    if (file) this.rememberObjectFile(hash, file);
    return file;
  }

  private async ensureObjectIndex(): Promise<void> {
    if (this.objectIndexLoaded) return;
    if (this.objectIndexPromise) return this.objectIndexPromise;
    this.objectIndexPromise = (async () => {
      const token = await this.getValidToken();
      let pageToken: string | undefined;
      do {
        const query = `trashed = false and '${escapeQuery(this.objectsFolderId!)}' in parents`;
        const params = new URLSearchParams({ q: query, spaces: this.storageSpace, pageSize: '1000', fields: 'nextPageToken,files(id,name,size,md5Checksum,version,modifiedTime,mimeType)' });
        if (pageToken) params.set('pageToken', pageToken);
        const response = await this.request('Object index discovery', `${this.apiBaseUrl}/files?${params.toString()}`, { headers: { Authorization: `Bearer ${token}` } });
        if (!response.ok) await this.handleHttpError(response, 'Object index discovery');
        const page = await response.json() as { files?: DriveFile[]; nextPageToken?: string };
        for (const file of page.files ?? []) if (/^[a-f0-9]{64}$/i.test(file.name)) this.objectFiles.set(file.name, file);
        pageToken = page.nextPageToken;
      } while (pageToken);
      this.objectIndexLoaded = true;
    })().finally(() => { this.objectIndexPromise = null; });
    return this.objectIndexPromise;
  }

  private async ensureWorkspaceFolder(workspaceId: string): Promise<string> {
    if (workspaceId === 'default') throw new Error('Legacy default workspace is not a canonical sync target.');
    const cached = this.workspaceFolders.get(workspaceId); if (cached) return cached;
    let pending = this.folderPromises.get(workspaceId);
    if (!pending) {
      pending = this.findOrCreateFolder(workspaceId, this.workspacesFolderId!).then(folder => {
        this.workspaceFolders.set(workspaceId, folder); return folder;
      }).finally(() => { this.folderPromises.delete(workspaceId); });
      this.folderPromises.set(workspaceId, pending);
    }
    return pending;
  }

  private async findOrCreateFolder(name: string, parentFolderId: string): Promise<string> {
    const token = await this.getValidToken();
    const parent = parentFolderId === 'root'
      ? "'root' in parents"
      : parentFolderId === 'appDataFolder'
        ? "'appDataFolder' in parents"
        : `'${escapeQuery(parentFolderId)}' in parents`;
    const query = `name = '${escapeQuery(name)}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false and ${parent}`;
    const search = await this.request(`Folder search for "${name}"`, `${this.apiBaseUrl}/files?q=${encodeURIComponent(query)}&spaces=${this.storageSpace}&fields=files(id,name)`, { headers: { Authorization: `Bearer ${token}` } });
    if (!search.ok) await this.handleHttpError(search, `Folder search for "${name}"`);
    const found = ((await search.json()).files ?? []).sort((a: DriveFile, b: DriveFile) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)[0]; if (found) return found.id;
    const id = await this.creationId(name, parentFolderId);
    const metadata: Record<string, unknown> = { id, name, mimeType: 'application/vnd.google-apps.folder' };
    if (parentFolderId !== 'root') metadata.parents = [parentFolderId];
    const created = await this.request(`Folder creation for "${name}"`, `${this.apiBaseUrl}/files?fields=id,name`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json; charset=utf-8' }, body: JSON.stringify(metadata) });
    if (created.status === 409 && await this.getFileMetadata(id)) return id;
    if (!created.ok) await this.handleHttpError(created, `Folder creation for "${name}"`); return (await created.json()).id;
  }

  private async getFileMetadata(fileId: string): Promise<DriveFile | null> {
      const token = await this.getValidToken();
      const response = await this.request(`File metadata for "${fileId}"`, `${this.apiBaseUrl}/files/${fileId}?fields=id,name,size,md5Checksum,version,modifiedTime,trashed,mimeType`, { headers: { Authorization: `Bearer ${token}` } });
      if (response.status === 404) return null;
      if (!response.ok) await this.handleHttpError(response, `File metadata for "${fileId}"`);
      const file = await response.json() as DriveFile & { trashed?: boolean };
      if (file.trashed) return null;
      return file;
  }

  private async findFile(name: string, parentFolderId: string, object = false, expectedSize?: number): Promise<DriveFile | null> {
    const token = await this.getValidToken(); const query = `name = '${escapeQuery(name)}' and trashed = false and '${escapeQuery(parentFolderId)}' in parents`;
    const files: DriveFile[] = [];
    let pageToken: string | undefined;
    do {
      const params = new URLSearchParams({ q: query, spaces: this.storageSpace, pageSize: '1000', fields: 'nextPageToken,files(id,name,size,md5Checksum,version,modifiedTime,mimeType)' });
      if (pageToken) params.set('pageToken', pageToken);
      const response = await this.request(`File search for "${name}"`, `${this.apiBaseUrl}/files?${params}`, { headers: { Authorization: `Bearer ${token}` } });
      if (!response.ok) await this.handleHttpError(response, `File search for "${name}"`);
      const page = await response.json() as { files?: DriveFile[]; nextPageToken?: string };
      files.push(...(page.files ?? [])); pageToken = page.nextPageToken;
    } while (pageToken);
    // Equal hash/name is immutable content. Keep every competing copy, but
    // choose a complete candidate deterministically rather than Map last-wins.
    return files.filter(file => expectedSize === undefined || Number(file.size) === expectedSize).sort((a, b) => {
      if (object && (Number(a.size) > 0) !== (Number(b.size) > 0)) return Number(a.size) > 0 ? -1 : 1;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    })[0] ?? null;
  }

  private async createFileMultipart(input: { name: string; parentFolderId: string; mimeType: string; content: Uint8Array; token: string; fields?: string }): Promise<DriveFile> {
    const id = await this.creationId(input.name, input.parentFolderId);
    const boundary = `-------PanvasBoundary${Date.now()}${Math.floor(this.randomFn() * 1e6)}`;
    const header = new TextEncoder().encode(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ id, name: input.name, parents: [input.parentFolderId] })}\r\n--${boundary}\r\nContent-Type: ${input.mimeType}\r\n\r\n`);
    const footer = new TextEncoder().encode(`\r\n--${boundary}--`);
    const body = new Uint8Array(header.length + input.content.length + footer.length); body.set(header); body.set(input.content, header.length); body.set(footer, header.length + input.content.length);
    const fields = input.fields ?? 'id,name,size,md5Checksum,version,modifiedTime';
    const response = await this.request(`File upload for "${input.name}"`, `${this.uploadBaseUrl}/files?uploadType=multipart&fields=${fields}`, { method: 'POST', headers: { Authorization: `Bearer ${input.token}`, 'Content-Type': `multipart/related; boundary=${boundary}` }, body: body as unknown as BodyInit }, this.uploadTimeoutMs);
    if (response.status === 409) {
      const existing = await this.getFileMetadata(id);
      if (existing) return existing;
    }
    if (!response.ok) await this.handleHttpError(response, `File upload for "${input.name}"`); return response.json();
  }

  private async allocatePooledCreationId(): Promise<string> {
    if (this.generatedIdPool.length > 0) return this.generatedIdPool.pop()!;
    this.generatedIdPoolPromise ??= (async () => {
      const token = await this.getValidToken();
      const response = await this.request('File ID allocation', `${this.apiBaseUrl}/files/generateIds?count=${GENERATED_ID_BATCH_SIZE}&space=${this.storageSpace}&type=files`, { headers: this.gzipHeaders(token) });
      if (!response.ok) await this.handleHttpError(response, 'File ID allocation');
      const ids = (await response.json()).ids;
      if (!Array.isArray(ids) || !ids.length) throw new CloudOperationError('sync', { stage: 'file-id-allocation', reason: 'missing-file-id', retryable: true });
      for (const candidate of ids) {
        if (typeof candidate === 'string' && candidate) this.generatedIdPool.push(candidate);
      }
      if (!this.generatedIdPool.length) throw new CloudOperationError('sync', { stage: 'file-id-allocation', reason: 'missing-file-id', retryable: true });
    })().finally(() => { this.generatedIdPoolPromise = null; });
    await this.generatedIdPoolPromise;
    const allocated = this.generatedIdPool.pop();
    if (!allocated) return this.allocatePooledCreationId();
    return allocated;
  }

  private creationId(name: string, parent: string): Promise<string> {
    const key = `${parent}:${name}`;
    let pending = this.creationIds.get(key);
    if (!pending) {
      pending = (async () => {
        if (this.remoteNamespace === 'sync-v2') {
          return this.allocatePooledCreationId();
        }
        const token = await this.getValidToken();
        const response = await this.request('File ID allocation', `${this.apiBaseUrl}/files/generateIds?count=1&space=${this.storageSpace}&type=files`, { headers: this.gzipHeaders(token) });
        if (!response.ok) await this.handleHttpError(response, 'File ID allocation');
        const id = (await response.json()).ids?.[0];
        if (typeof id !== 'string' || !id) throw new CloudOperationError('sync', { stage: 'file-id-allocation', reason: 'missing-file-id', retryable: true });
        return id;
      })().catch(error => { this.creationIds.delete(key); throw error; });
      this.creationIds.set(key, pending);
    }
    return pending;
  }

  private async refreshToken(): Promise<string | null> {
    this.tokenRefreshPromise ??= this.tokenRefresher().finally(() => { this.tokenRefreshPromise = null; });
    return this.tokenRefreshPromise;
  }

  private async getValidToken(): Promise<string> {
    this.assertCurrent();
    this.validTokenPromise ??= (async () => {
      const token = await this.tokenProvider() ?? await this.refreshToken();
      if (!token) throw new AuthExpiredError();
      return token;
    })().finally(() => { this.validTokenPromise = null; });
    return this.validTokenPromise;
  }
  private etag(file: DriveFile): string { return file.md5Checksum || file.version || file.modifiedTime || file.id; }
  private adoptConnection(connection: ProviderConnectionInfo): void {
    this.clearCaches();
    if (typeof localStorage === 'undefined') return;
    const priorAccount = localStorage.getItem('panvas_gdrive_account_id');
    if (priorAccount !== connection.accountIdentifier) {
      for (const key of ['panvas_gdrive_root_id', 'panvas_gdrive_objects_id', 'panvas_gdrive_workspaces_id']) localStorage.removeItem(key);
    }
    localStorage.setItem('panvas_gdrive_account_id', connection.accountIdentifier);
  }

  clearCaches(): void {
    this.smallObjectReads.clear();
    this.validTokenPromise = null;
    this.tokenRefreshPromise = null;
    this.rootPromise = null;
    this.rootFolderId = null;
    this.objectsFolderId = null;
    this.workspacesFolderId = null;
    this.workspaceFolders.clear();
    this.folderPromises.clear();
    this.creationIds.clear();
    this.generatedIdPool = [];
    this.generatedIdPoolPromise = null;
    this.objectUploads.clear();
    this.manifestFiles.clear();
    this.missingManifests.clear();
    this.objectFiles.clear();
    this.objectFilesFreshAt.clear();
    this.rootJsonFiles.clear();
    this.workspaceJsonFiles.clear();
    this.objectIndexPromise = null;
    this.objectIndexLoaded = false;
  }

  private retryDelay(response: Response, attempt: number): number {
    const retryAfter = response.headers.get('Retry-After');
    if (retryAfter) {
      const seconds = Number(retryAfter); const parsed = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(retryAfter) - Date.now();
      if (Number.isFinite(parsed) && parsed > 0) return Math.min(64_000, parsed);
    }
    // Google Drive API truncated exponential backoff: min(64s, 2^n * 1000ms) + random(0..1000ms) jitter.
    return Math.min(64_000, 1000 * 2 ** attempt) + Math.floor(this.randomFn() * 1000);
  }

  private async isRateLimit403(response: Response): Promise<boolean> {
    if (response.status !== 403) return false;
    try {
      const clone = typeof response.clone === 'function' ? response.clone() : null;
      if (!clone) return false;
      const text = await clone.text();
      return /rateLimitExceeded|userRateLimitExceeded/i.test(text);
    } catch {
      return false;
    }
  }

  private async sendSingleRequest(stage: string, url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
    this.assertCurrent();
    const controller = new AbortController();
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    this.metrics.requests += 1;
    try {
      const response = await Promise.race([
        this.fetchFn(url, { ...init, signal: controller.signal }),
        new Promise<never>((_, reject) => { timeoutId = setTimeout(() => { controller.abort(); reject(new GoogleDriveTimeoutError(stage)); }, timeoutMs); }),
      ]);
      if (timeoutId) clearTimeout(timeoutId);
      return response;
    } catch (error) {
      if (timeoutId) clearTimeout(timeoutId);
      throw error;
    }
  }

  private async request(stage: string, url: string, init: RequestInit = {}, timeoutMs = this.requestTimeoutMs): Promise<Response> {
    let requestInit = init;
    let authRetried = false;
    for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
      try {
        const response = await this.sendSingleRequest(stage, url, requestInit, timeoutMs);
        if (response.status === 401 && !authRetried) {
          authRetried = true;
          const refreshedToken = await this.refreshToken();
          if (refreshedToken) {
            const headers = new Headers(requestInit.headers);
            headers.set('Authorization', `Bearer ${refreshedToken}`);
            requestInit = { ...requestInit, headers };
            this.metrics.retries += 1;
            attempt -= 1;
            continue;
          }
        }
        const isRateLimit = response.status === 429 || (response.status === 403 && await this.isRateLimit403(response));
        if (isRateLimit) this.rateLimitListener?.();
        const retryable = isRateLimit || response.status === 408 || response.status >= 500;
        if (!retryable || attempt === this.maxRetries) return response;
        const delay = this.retryDelay(response, attempt);
        this.metrics.retries += 1;
        this.metrics.backoffMs += Math.round(delay);
        this.emitActivity({ op: 'retry', detail: `retry-http-${response.status}` });
        await this.sleepFn(delay);
      } catch (error) {
        const timedOut = error instanceof GoogleDriveTimeoutError || (error as Error)?.name === 'AbortError';
        if (timedOut) this.metrics.timeouts += 1;
        if (attempt === this.maxRetries || (!timedOut && (error as Error)?.name !== 'TypeError')) throw error;
        const delay = Math.min(64_000, 500 * 2 ** attempt) * (0.8 + this.randomFn() * 0.4);
        this.metrics.retries += 1;
        this.metrics.backoffMs += Math.round(delay);
        this.emitActivity({ op: 'retry', detail: timedOut ? 'retry-timeout' : 'retry-network' });
        await this.sleepFn(delay);
      }
    }
    throw new Error(`${stage} failed after bounded retries.`);
  }

  private async handleHttpError(response: Response, stage: string): Promise<never> {
    if (response.status === 401) throw new AuthExpiredError();
    if (response.status === 412) throw new ProviderConflictError();
    if (response.status === 429) throw new RateLimitedError();
    let reason = response.statusText || 'unknown'; let message = `HTTP ${response.status}`;
    try { const text = await response.text(); if (text) { try { const json = JSON.parse(text); message = json.error?.message || message; reason = json.error?.errors?.[0]?.reason || json.error?.status || reason; } catch { message = text.substring(0, 120).replace(/\s+/g, ' '); } } } catch { /* sanitized fallback */ }
    if (response.status === 403 && (reason === 'ACCESS_TOKEN_SCOPE_INSUFFICIENT' || reason === 'insufficient_scope' || message.includes('ACCESS_TOKEN_SCOPE_INSUFFICIENT') || message.toLowerCase().includes('insufficient scope'))) {
      throw new AuthExpiredError('Google authorization lacks required scope. Re-authentication required.');
    }
    throw new GoogleDriveApiError({ stage, status: response.status, reason, message });
  }
}
