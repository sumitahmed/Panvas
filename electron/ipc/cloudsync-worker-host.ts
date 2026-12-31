import { utilityProcess, type UtilityProcess } from 'electron';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AssetEnvelopeMetadata } from '../../src/services/cloudsync/assetEnvelope.js';
import type { SyncEntityKind } from '../../src/services/cloudsync/types.js';

export interface DirectUploadSpec {
  kind: SyncEntityKind;
  entityId: string;
  hash: string;
  sizeBytes: number;
  notebookId?: string;
  canvasId?: string;
  assetKind?: 'pdf' | 'image' | 'audio';
  ownerId?: string;
  fileName?: string;
  mimeType?: string;
  createdAt?: number;
}

export interface WorkerAssetReference {
  id: string;
  ownerId: string;
  kind: 'pdf' | 'image' | 'audio';
  fileName?: string;
  mimeType?: string;
  createdAt?: number;
  userId?: string | null;
}

export interface SyncWorkerWorkspaceContext {
  workspaceId: string;
  workspaceDir: string | null;
  isDeletedWorkspace: boolean;
  workspaceSnapshotForDeleted: any | null;
  assetReadDirs: {
    pdf: string[];
    image: string[];
    audio: string[];
  };
  extraAssetRefs?: WorkerAssetReference[];
  candidateExtraAssetRefs?: WorkerAssetReference[];
}

export interface WorkerScannedEntity {
  entityType: SyncEntityKind;
  entityId: string;
  workspaceId: string;
  parentId: string | null;
  precomputedHash?: string;
  bootstrapIdentityHash?: string | null;
  byteLength: number;
  tombstone: boolean;
  deletedAt: number | null;
  directUploadSpec?: DirectUploadSpec;
}

export interface WorkerLoadedPayload {
  bytes: Uint8Array;
  hash: string;
  byteLength: number;
}

const WORKER_IDLE_TIMEOUT_MS = 30 * 60 * 1000;
const __dirname = path.dirname(fileURLToPath(import.meta.url));

let worker: UtilityProcess | null = null;
let idleTimer: ReturnType<typeof setTimeout> | null = null;
let resolvedWorkerPath: string | null = null;
let requestCounter = 0;
let workerCallTail: Promise<unknown> = Promise.resolve();
const pending = new Map<number, { resolve: (value: any) => void; reject: (err: Error) => void }>();

function resetIdleTimer(): void {
  if (idleTimer !== null) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    idleTimer = null;
    if (pending.size === 0) {
      shutdownCloudSyncWorker();
    }
  }, WORKER_IDLE_TIMEOUT_MS);
}

function ensureWorker(): UtilityProcess {
  if (worker) {
    resetIdleTimer();
    return worker;
  }
  if (!resolvedWorkerPath) {
    const rawPath = path.join(__dirname, 'cloudSyncWorker.mjs');
    const unpackedPath = rawPath.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
    resolvedWorkerPath = unpackedPath !== rawPath && existsSync(unpackedPath) ? unpackedPath : rawPath;
  }
  const child = utilityProcess.fork(resolvedWorkerPath, [], {
    serviceName: 'panvas-cloud-sync',
    execArgv: ['--max-old-space-size=512'],
  });
  worker = child;

  child.on('message', (msg: any) => {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'response' && typeof msg.requestId === 'number') {
      const entry = pending.get(msg.requestId);
      if (!entry) return;
      pending.delete(msg.requestId);
      resetIdleTimer();
      if (msg.ok) entry.resolve(msg.result);
      else entry.reject(new Error(typeof msg.error === 'string' ? msg.error : 'Cloud Sync worker error'));
    }
  });

  child.on('exit', () => {
    if (worker === child) worker = null;
    if (idleTimer !== null) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
    for (const entry of pending.values()) {
      entry.reject(new Error('Cloud Sync worker exited before responding.'));
    }
    pending.clear();
  });

  resetIdleTimer();
  return child;
}

function callWorker<T>(action: string, payload: unknown): Promise<T> {
  // Serialize worker requests in FIFO order so concurrent heavy scans and
  // envelope decodes never stack inside the worker V8 heap.
  const run = workerCallTail.catch(() => undefined).then(() => {
    const child = ensureWorker();
    const requestId = ++requestCounter;
    return new Promise<T>((resolve, reject) => {
      pending.set(requestId, { resolve, reject });
      child.postMessage({ requestId, action, payload });
    });
  });
  workerCallTail = run;
  return run;
}

export function scanWorkspaceInWorker(ctx: SyncWorkerWorkspaceContext): Promise<WorkerScannedEntity[]> {
  return callWorker<WorkerScannedEntity[]>('scanWorkspace', ctx);
}

export function loadCanonicalPayloadFromWorker(
  ctx: SyncWorkerWorkspaceContext,
  spec: DirectUploadSpec,
): Promise<WorkerLoadedPayload | null> {
  return callWorker<WorkerLoadedPayload | null>('loadCanonicalPayload', { ctx, spec });
}

export function decodeAssetEnvelopeInWorker(
  bytes: Uint8Array,
  expectedHash?: string,
): Promise<{ metadata: AssetEnvelopeMetadata; bytes: Uint8Array } | null> {
  return callWorker<{ metadata: AssetEnvelopeMetadata; bytes: Uint8Array } | null>('decodeAssetEnvelope', {
    bytes,
    ...(expectedHash ? { expectedHash } : {}),
  });
}

export function shutdownCloudSyncWorker(): void {
  if (idleTimer !== null) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
  if (worker) {
    const target = worker;
    worker = null;
    try { target.kill(); } catch { /* ignore */ }
  }
  for (const entry of pending.values()) {
    entry.reject(new Error('Cloud Sync worker shut down.'));
  }
  pending.clear();
}
