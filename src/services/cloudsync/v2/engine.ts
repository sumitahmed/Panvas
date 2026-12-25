import { sha256Bytes } from '../hash.ts';
import { BackgroundSyncPreemptedError, createSyncTimeSlicer, type SyncTimeSlicer } from '../drawingActivity.ts';
import { contentIdentity } from './contentIdentity.ts';
import { copyWorkspaceGraph } from './workspaceCopy.ts';
import type { DirectUploadSpec, ScannedSyncEntity } from '../engine.ts';
import { CloudOperationError, presentCloudError, sanitizeCloudDiagnostic, type CloudErrorCode } from '../errors.ts';
import { semanticSystemBootstrapBytes } from '../payloadSource.ts';
import { parsePdfAnnotationStorageId } from '../../../lib/pdfAnnotationStorage.ts';
import type { CloudSyncRollbackSnapshotReason, DeviceSyncMode, SafeCloudDiagnostic, SyncEntityKind } from '../types.ts';
import type { SyncV2BaselineRecord, SyncV2BaselineStore, SyncV2Catalog, SyncV2ConflictResolution, SyncV2ConflictStore, SyncV2LocalAdapter, SyncV2LocalSource, SyncV2Manifest, SyncV2Profile, SyncV2Provider, SyncV2Record, SyncV2WorkspaceClassification, SyncV2WorkspaceOutcome } from './types.ts';
import type { LegacyMigrationResult } from './legacyMigration.ts';
import { ExactPayloadHashCache } from './exactPayloadHashCache.ts';
import { anonymizeWorkspaceId, beginSyncTrace, endSyncTrace, traceSyncFailure, traceSyncStage } from './syncTrace.ts';
import {
  AdaptiveConcurrencyController,
  formatTransferRate,
  LARGE_TRANSFER_THRESHOLD_BYTES,
  runDualLaneAdaptive,
  transferPolicyForMode,
  TransferThroughputTracker,
} from './transferScheduler.ts';

const payloadHashes = new WeakMap<SyncV2LocalSource, { account: string; cache: ExactPayloadHashCache; trimTimer: ReturnType<typeof setTimeout> | null }>();
const HASH_CACHE_IDLE_TRIM_MS = 3_000;

const keyOf = (value: { kind?: SyncEntityKind; entityType?: SyncEntityKind; id?: string; entityId?: string }) => `${value.kind ?? value.entityType}:${value.id ?? value.entityId}`;
const phase: Record<SyncEntityKind, number> = { workspace: 0, folder: 1, notebook: 2, notebookSection: 3, notebookPage: 4, canvasFile: 4, pageContent: 5, pageDrawing: 5, canvasScene: 5, customBlock: 6, asset: 7 };

/** Positive proofs and fetched bytes expire at the end of this one run.
 * A repair/upload invalidates the hash; failed/missing reads are never cached.
 * Mutable profile/catalog/manifest reads and ETag guards are never cached here.
 */
function providerForCycle(
  provider: SyncV2Provider,
  slicer?: SyncTimeSlicer,
  signal?: AbortSignal,
  canPreempt?: () => boolean,
  onActivity?: () => void,
): SyncV2Provider & {
  releaseObjects(): void;
  prepareObjects(hashes: readonly string[]): Promise<Map<string, number>>;
  getKnownObjectSize(hash: string): number | undefined;
  hasVerifiedObject(hash: string): boolean;
  readonly supportsBatchMetadata: boolean;
} {
  const metadata = new Map<string, Promise<{ size: number } | null>>();
  const knownSizes = new Map<string, number>();
  const verifiedHashes = new Set<string>();
  const objects = new Map<string, Promise<Uint8Array>>();
  const touch = () => { onActivity?.(); };
  const shouldAbortNow = (): boolean => Boolean(
    signal?.aborted && (!(signal.reason instanceof BackgroundSyncPreemptedError) || (canPreempt ? canPreempt() : true)),
  );
  const raceAbort = <T,>(work: Promise<T>): Promise<T> => {
    touch();
    if (!signal) return work.then(value => { touch(); return value; });
    if (shouldAbortNow()) {
      void work.catch(() => {});
      return Promise.reject(signal.reason ?? new BackgroundSyncPreemptedError());
    }
    return new Promise<T>((resolve, reject) => {
      const onAbort = () => {
        if (!shouldAbortNow()) return;
        cleanup();
        reject(signal.reason ?? new BackgroundSyncPreemptedError());
      };
      const cleanup = () => signal.removeEventListener('abort', onAbort);
      signal.addEventListener('abort', onAbort);
      work.then(
        value => { cleanup(); touch(); resolve(value); },
        error => { cleanup(); reject(error); },
      );
    });
  };
  const gate = async () => {
    if (shouldAbortNow()) throw signal!.reason ?? new BackgroundSyncPreemptedError();
    if (slicer) await slicer.checkpoint();
  };
  const validatedMetadata = async (hash: string) => {
    let pending = metadata.get(hash);
    if (!pending) {
      await gate();
      pending = raceAbort(provider.getObjectMetadata(hash)).then(value => {
        if (!value) { metadata.delete(hash); knownSizes.delete(hash); verifiedHashes.delete(hash); }
        else { knownSizes.set(hash, value.size); verifiedHashes.add(hash); }
        return value;
      }, error => { metadata.delete(hash); verifiedHashes.delete(hash); throw error; });
      metadata.set(hash, pending);
    }
    return pending;
  };
  return {
    supportsBatchMetadata: Boolean(provider.getObjectMetadataBatch),
    async prepareObjects(hashes) {
      const found = new Map<string, number>();
      if (!provider.getObjectMetadataBatch || !hashes.length) return found;
      await gate();
      for (const value of await raceAbort(provider.getObjectMetadataBatch([...new Set(hashes)]))) {
        metadata.set(value.hash, Promise.resolve({ size: value.size }));
        knownSizes.set(value.hash, value.size);
        verifiedHashes.add(value.hash);
        found.set(value.hash, value.size);
      }
      return found;
    },
    getKnownObjectSize: hash => knownSizes.get(hash),
    hasVerifiedObject: hash => verifiedHashes.has(hash),
    releaseObjects: () => objects.clear(),
    readProfile: async () => { await gate(); return raceAbort(provider.readProfile()); },
    writeProfile: async (value, etag) => { await gate(); return raceAbort(provider.writeProfile(value, etag)); },
    readCatalog: async () => { await gate(); return raceAbort(provider.readCatalog()); },
    writeCatalog: async (value, etag) => { await gate(); return raceAbort(provider.writeCatalog(value, etag)); },
    readManifest: async id => { await gate(); return raceAbort(provider.readManifest(id)); },
    writeManifest: async (id, value, etag) => { await gate(); return raceAbort(provider.writeManifest(id, value, etag)); },
    getObjectMetadata: validatedMetadata,
    async getObject(hash) {
      let pending = objects.get(hash);
      if (!pending) {
        await gate();
        pending = raceAbort(provider.getObject(hash)).then(async bytes => {
          const proof = await validatedMetadata(hash);
          if (!proof || proof.size !== bytes.byteLength) throw v2Failure('object-download', 'object-size-mismatch', 'verify-download');
          return bytes;
        }).catch(error => { objects.delete(hash); throw error; });
        objects.set(hash, pending);
      }
      return pending;
    },
    async putObjectIfAbsent(hash, bytes, options) {
      metadata.delete(hash); objects.delete(hash); verifiedHashes.delete(hash);
      await gate();
      try {
        return await raceAbort(provider.putObjectIfAbsent(hash, bytes, options));
      } finally {
        metadata.delete(hash); objects.delete(hash);
      }
    },
    putLocalObjectIfAbsent: provider.putLocalObjectIfAbsent
      ? async (wsId, spec, options) => {
        metadata.delete(spec.hash); objects.delete(spec.hash); verifiedHashes.delete(spec.hash);
        await gate();
        try {
          return await raceAbort(provider.putLocalObjectIfAbsent!(wsId, spec, options));
        } finally {
          metadata.delete(spec.hash); objects.delete(spec.hash);
        }
      }
      : undefined,
    downloadAssetToDisk: provider.downloadAssetToDisk
      ? async (hash) => {
        await gate();
        return await raceAbort(provider.downloadAssetToDisk!(hash));
      }
      : undefined,
  };
}

async function mapBounded<T>(
  items: readonly T[],
  worker: (item: T) => Promise<void>,
  concurrency = 4,
  slicer?: SyncTimeSlicer,
): Promise<void> {
  let next = 0;
  const settled = await Promise.allSettled(Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (next < items.length) {
      const item = items[next++];
      if (slicer) await slicer.checkpoint();
      await worker(item);
      if (slicer?.shouldYield()) await slicer.checkpoint();
    }
  }));
  const failed = settled.find(item => item.status === 'rejected');
  if (failed?.status === 'rejected') throw failed.reason;
}

async function mapBoundedValues<T, R>(
  items: readonly T[],
  worker: (item: T) => Promise<R>,
  concurrency = 2,
  slicer?: SyncTimeSlicer,
): Promise<R[]> {
  const result = new Array<R>(items.length);
  let next = 0;
  const settled = await Promise.allSettled(Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      if (slicer) await slicer.checkpoint();
      result[index] = await worker(items[index]);
      if (slicer?.shouldYield()) await slicer.checkpoint();
    }
  }));
  const failed = settled.find(item => item.status === 'rejected');
  if (failed?.status === 'rejected') throw failed.reason;
  return result;
}

export interface SyncV2Result {
  status: 'synced' | 'synced-review' | 'conflict' | 'blocked' | 'error';
  uploaded: number;
  downloaded: number;
  preservedConflicts: number;
  conflicts: Array<{ workspaceId: string; kind: SyncEntityKind; id: string }>;
  error?: string;
  errorCode?: CloudErrorCode;
  diagnostic?: SafeCloudDiagnostic;
  workspaceOutcomes: SyncV2WorkspaceOutcome[];
}

// SECURITY: Cloud Sync reconciliation must remain scoped to the authenticated Google account and verified local baseline.
function validProfile(value: SyncV2Profile | null): value is SyncV2Profile {
  return Boolean(value && value.format === 'panvas-sync-v2-profile' && value.schemaVersion === 2 && typeof value.profileId === 'string' && value.profileId && typeof value.accountIdentifier === 'string' && value.accountIdentifier);
}
const safeId = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const revisionValid = (value: number) => Number.isSafeInteger(value) && value >= 0;
function validCatalog(value: SyncV2Catalog | null): value is SyncV2Catalog {
  return Boolean(value && value.format === 'panvas-sync-v2-catalog' && value.schemaVersion === 2 && revisionValid(value.revision) && Array.isArray(value.workspaces)
    && value.workspaces.every(item => item && safeId(item.workspaceId) && item.workspaceId.startsWith('ws-') && revisionValid(item.manifestRevision))
    && new Set(value.workspaces.map(item => item.workspaceId)).size === value.workspaces.length);
}
function validManifest(value: SyncV2Manifest | null, workspaceId: string): value is SyncV2Manifest {
  return Boolean(value && value.format === 'panvas-sync-v2-manifest' && value.schemaVersion === 2 && value.workspaceId === workspaceId && revisionValid(value.revision) && Array.isArray(value.records)
    && value.records.every(record => record && safeId(record.id) && Object.prototype.hasOwnProperty.call(phase, record.kind) && (record.parentId === null || safeId(record.parentId))
      && typeof record.tombstone === 'boolean' && (record.tombstone ? record.hash === null : /^[a-f0-9]{64}$/.test(record.hash ?? ''))
      && (record.kind !== 'workspace' || (record.id === workspaceId && record.parentId === null)))
    && new Set(value.records.map(keyOf)).size === value.records.length);
}

async function resolveEntityBytes(entity: ScannedSyncEntity, slicer?: SyncTimeSlicer): Promise<Uint8Array | null> {
  if (entity.tombstone) return null;
  if (entity.bytes) return entity.bytes;
  if (!entity.loadBytes) return null;
  if (slicer) await slicer.checkpoint();
  const loaded = await entity.loadBytes();
  // Never pin large binary assets or payloads >256 KiB on the scanned entity.
  if (loaded && entity.entityType !== 'asset' && loaded.byteLength <= 256 * 1024) {
    entity.bytes = loaded;
  }
  return loaded;
}

async function localRecord(
  entity: ScannedSyncEntity,
  cache: ExactPayloadHashCache,
  slicer?: SyncTimeSlicer,
): Promise<{ entity: ScannedSyncEntity; hash: string | null; bootstrapIdentityHash: string | null }> {
  if (slicer?.shouldYield()) await slicer.checkpoint();
  if (!entity.tombstone && entity.precomputedHash) {
    if (entity.bootstrapIdentityHash !== undefined) {
      return {
        entity,
        hash: entity.precomputedHash,
        bootstrapIdentityHash: entity.bootstrapIdentityHash,
      };
    }
    const bootstrapIdentity = entity.bytes
      ? semanticSystemBootstrapBytes(entity.entityType, entity.entityId, entity.bytes)
      : null;
    return {
      entity,
      hash: entity.precomputedHash,
      bootstrapIdentityHash: bootstrapIdentity ? await sha256Bytes(bootstrapIdentity) : null,
    };
  }
  const bootstrapIdentity = !entity.tombstone && entity.bytes
    ? semanticSystemBootstrapBytes(entity.entityType, entity.entityId, entity.bytes)
    : null;
  const [hash, bootstrapIdentityHash] = await Promise.all([
    entity.tombstone ? null : entity.bytes ? cache.hash(`${entity.workspaceId}:${keyOf(entity)}`, entity.bytes, slicer) : null,
    bootstrapIdentity ? sha256Bytes(bootstrapIdentity) : null,
  ]);
  return { entity, hash, bootstrapIdentityHash };
}

function baselineFor(record: SyncV2Record, localHash: string | null, revision: number): SyncV2BaselineRecord {
  return { entityId: record.id, entityKind: record.kind, baseHash: record.hash, localHash, remoteHash: record.hash, remoteRevision: revision, tombstone: record.tombstone };
}

function v2Failure(stage: string, reason: string, operation: string, entityKind?: SyncEntityKind): CloudOperationError {
  return new CloudOperationError('sync', { stage, reason, operation, entityKind, retryable: false });
}

/**
 * A previously interrupted V2 publication can leave a manifest containing
 * children while its workspace root record was never published.  A root may
 * only be reconstructed when the local canonical root is present and every
 * live remote child has an unambiguous parent chain back to that workspace.
 * Display names are deliberately not consulted here; the stable workspace ID
 * and relationship graph are the authority.
 */
function hasUnambiguousRemoteChildren(workspaceId: string, records: Iterable<SyncV2Record>): boolean {
  const active = [...records].filter(record => !record.tombstone && record.kind !== 'workspace');
  // Content/drawing/scene/block/asset records intentionally reuse their
  // owner's ID. They are leaves, never structural parents, so including them
  // in the parent lookup would make an otherwise valid page ID appear
  // ambiguous.
  const structuralKinds = new Set<SyncEntityKind>([
    'folder', 'notebook', 'notebookSection', 'notebookPage', 'canvasFile',
  ]);
  const byId = new Map<string, SyncV2Record[]>();
  for (const record of active.filter(record => structuralKinds.has(record.kind))) {
    const bucket = byId.get(record.id) ?? [];
    bucket.push(record);
    byId.set(record.id, bucket);
  }
  for (const record of active) {
    let parentId = record.parentId;
    const visited = new Set<string>();
    while (parentId !== workspaceId) {
      if (!parentId || visited.has(parentId)) return false;
      visited.add(parentId);
      const parents = byId.get(parentId);
      if (!parents || parents.length !== 1) return false;
      parentId = parents[0].parentId;
    }
  }
  return true;
}

function canonicalLocalWorkspaceRoot(
  workspaceId: string,
  localByKey: Map<string, { entity: ScannedSyncEntity; hash: string | null; bootstrapIdentityHash: string | null }>,
  trustedRecoveryRoot?: ScannedSyncEntity | null,
): { entity: ScannedSyncEntity; hash: string; bytes: Uint8Array } | null {
  const local = localByKey.get(`workspace:${workspaceId}`);
  if (!local || local.entity.tombstone || !local.entity.bytes || !local.hash) return null;
  // A stale foreign-ownership row is not sufficient authority to create a
  // remote root. It remains eligible for the normal conflict/recovery flow.
  // The one exception is the exact root returned by the native recovery
  // bridge: that artifact was validated by canonical workspace ID and bounded
  // Panvas metadata before it entered this map. Electron may not have an
  // optional Panvas session, so its historical userId stamp is not proof of a
  // different Google Drive account.
  if (local.entity.ownership === 'foreign-recovery' && local.entity !== trustedRecoveryRoot) return null;
  try {
    const payload = JSON.parse(new TextDecoder().decode(local.entity.bytes));
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)
      || payload.id !== workspaceId || payload.deletedAt || payload.parentId !== undefined && payload.parentId !== null) return null;
  } catch {
    return null;
  }
  return { entity: local.entity, hash: local.hash, bytes: local.entity.bytes };
}

/**
 * Providers historically surfaced a missing content-addressed object as a
 * plain Error. Keep that provider detail out of the UI, but retain the exact
 * entity that could not be reconstructed so recovery can be diagnosed and
 * repaired without weakening conflict protection.
 */
async function readRemoteObject(
  provider: SyncV2Provider,
  hash: string,
  context: { workspaceId: string; entityKind: SyncEntityKind; entityId: string },
): Promise<Uint8Array> {
  try {
    return await provider.getObject(hash);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error ?? '');
    const missing = error instanceof CloudOperationError && error.diagnostic.reason === 'remote-object-missing'
      || /remote\s+object\s+not\s+found|missing\s+object|object\s+not\s+found/i.test(message);
    if (missing) {
      throw new CloudOperationError('sync', {
        stage: 'object-download',
        reason: 'remote-object-missing',
        operation: 'download',
        workspaceId: context.workspaceId,
        entityKind: context.entityKind,
        entityId: context.entityId,
        retryable: false,
      });
    }
    throw error;
  }
}

/**
 * Restore a broken immutable object only when this replica already has the
 * exact bytes named by the manifest. The hash match proves this repairs an
 * interrupted upload; a stale local object with a different hash is never
 * uploaded here.
 */
async function readRemoteObjectWithExactReplica(
  provider: SyncV2Provider,
  hash: string,
  context: { workspaceId: string; entityKind: SyncEntityKind; entityId: string },
  local?: { entity: ScannedSyncEntity; hash: string | null },
): Promise<Uint8Array> {
  try {
    return await readRemoteObject(provider, hash, context);
  } catch (error) {
    const missing = error instanceof CloudOperationError && error.diagnostic.reason === 'remote-object-missing';
    const localBytes = missing && local && !local.entity.tombstone && local.hash === hash
      ? await resolveEntityBytes(local.entity)
      : null;
    if (!missing || !localBytes) throw error;
    await provider.putObjectIfAbsent(hash, localBytes);
    const metadata = await provider.getObjectMetadata(hash);
    if (!metadata || metadata.size !== localBytes.byteLength) throw error;
    return readRemoteObject(provider, hash, context);
  }
}

function blocked(result: SyncV2Result, reason: string): SyncV2Result {
  const shown = presentCloudError(new CloudOperationError('account-migration-required', { stage: 'profile-validation', reason, operation: 'adopt', retryable: false }));
  return { ...result, status: 'blocked', error: shown.message, errorCode: shown.code, diagnostic: shown.diagnostic };
}

export async function runCloudSyncV2(input: {
  accountIdentifier: string;
  provider: SyncV2Provider;
  source: SyncV2LocalSource;
  adapter: SyncV2LocalAdapter;
  baselines: SyncV2BaselineStore;
  conflictStore: SyncV2ConflictStore;
  /** Explicit choices are supplied only after the user resolves a real conflict. */
  resolutions?: readonly SyncV2ConflictResolution[];
  onProgress?: (message: string, details?: { completed?: number; total?: number; bytesTransferred?: number; bytesPerSec?: number }) => void;
  assertCurrent?: () => void;
  environment?: 'desktop' | 'web';
  legacyMigrator?: () => Promise<LegacyMigrationResult>;
  manual?: boolean;
  priorityWorkspaceId?: string | null;
  concurrencyController?: AdaptiveConcurrencyController;
  slicer?: SyncTimeSlicer;
  dirtyWorkspaceIds?: ReadonlySet<string>;
  cleanWorkspaceRevisions?: ReadonlyMap<string, number>;
  onWorkspaceCleanSynced?: (workspaceId: string, manifestRevision: number) => void;
  onInteractionPauseChange?: (paused: boolean) => void;
  onActivity?: () => void;
  preemptOnInteraction?: boolean;
  signal?: AbortSignal;
  deviceMode?: DeviceSyncMode;
  onBeforeOverwriteLocal?: (info: {
    reason: CloudSyncRollbackSnapshotReason;
    workspaceId: string;
    deviceMode: DeviceSyncMode;
    affectedCount: number;
  }) => Promise<void>;
}): Promise<SyncV2Result> {
  const deviceMode: DeviceSyncMode = input.deviceMode ?? 'two-way';
  let inCommitPhase = false;
  const canPreempt = () => Boolean(input.preemptOnInteraction && !inCommitPhase);
  const slicer = input.slicer ?? createSyncTimeSlicer({
    budgetMs: 3,
    pauseOnInteraction: input.manual !== true,
    signal: input.signal,
    onPauseChange: input.onInteractionPauseChange,
    shouldPreempt: canPreempt,
  });
  const ioConcurrency = input.manual === false ? 1 : 2;
  const transferController = input.concurrencyController ?? new AdaptiveConcurrencyController(transferPolicyForMode(input.manual));
  const netConcurrency = transferController.currentSmallLimit;
  const cycleProvider = providerForCycle(input.provider, slicer, input.signal, canPreempt, input.onActivity);
  let hashes = payloadHashes.get(input.source);
  if (!hashes || hashes.account !== input.accountIdentifier) {
    if (hashes?.trimTimer) clearTimeout(hashes.trimTimer);
    hashes = { account: input.accountIdentifier, cache: new ExactPayloadHashCache(), trimTimer: null };
    payloadHashes.set(input.source, hashes);
  }
  if (hashes.trimTimer) {
    clearTimeout(hashes.trimTimer);
    hashes.trimTimer = null;
  }
  const hashCache = hashes.cache;
  input = { ...input, provider: cycleProvider };
  // Sanitized, dev-only run trace (syncTrace.ts contract: no tokens, emails,
  // payloads or raw exception text — codes and stage names only).
  const choices = new Set((input.resolutions ?? []).map(item => item.choice));
  const traceOperation = choices.size === 0 ? 'auto' : choices.size > 1 ? 'mixed' : [...choices][0];
  const traceRunId = beginSyncTrace(input.environment ? input.environment === 'desktop' ? 'desktop' : 'web' : 'unknown', traceOperation, 0);
  const endTrace = <T,>(status: string, summary: Record<string, string | number | boolean | undefined>, value: T): T => {
    endSyncTrace(traceRunId, status, summary);
    return value;
  };
  const result: SyncV2Result = { status: 'error', uploaded: 0, downloaded: 0, preservedConflicts: 0, conflicts: [], workspaceOutcomes: [] };
  const workspaceOutcomeById = new Map<string, SyncV2WorkspaceOutcome>();
  const recordWorkspaceOutcome = (workspaceId: string, classification: SyncV2WorkspaceClassification, status: SyncV2WorkspaceOutcome['status'], diagnostic?: SafeCloudDiagnostic) => {
    const outcome: SyncV2WorkspaceOutcome = { workspaceId, classification, status, ...(diagnostic ? { diagnostic } : {}) };
    workspaceOutcomeById.set(workspaceId, outcome);
    result.workspaceOutcomes = [...workspaceOutcomeById.values()].sort((a, b) => a.workspaceId.localeCompare(b.workspaceId));
  };
  const assertCurrent = input.assertCurrent ?? (() => {});
  let currentWorkspaceId: string | undefined;
  let currentEntity: { kind: SyncEntityKind; id: string } | undefined;
  let currentStage = 'profile-read';
  let cycleEnded = false;
  let catalogChanged = false;
  let catalogWriteAttempted = false;
  let flushCatalogOnce: (() => Promise<void>) | null = null;
  let flushCatalogAndBaselinesOnAbort: (() => Promise<void>) | null = null;
  try {
    assertCurrent();
    input.source.beginCycle?.();
    input.onProgress?.('Checking cloud…');
    const localProfile = await input.baselines.loadProfile();
    if (localProfile && localProfile.accountIdentifier !== input.accountIdentifier) return endTrace('blocked', { reason: 'local-account-mismatch' }, blocked(result, 'local-account-mismatch'));

    let [profileRead, catalogRead] = await Promise.all([input.provider.readProfile(), input.provider.readCatalog()]);
    assertCurrent();

    if (!catalogRead.value || catalogRead.value.workspaces.length === 0) {
      if (input.legacyMigrator) {
        input.onProgress?.('Checking for legacy data to migrate…');
        const migrationResult = await input.legacyMigrator();
        if (migrationResult.status === 'migrated') {
          [profileRead, catalogRead] = await Promise.all([input.provider.readProfile(), input.provider.readCatalog()]);
          assertCurrent();
        } else if (migrationResult.status === 'migration-recovery-required') {
          const shown = presentCloudError(new CloudOperationError('account-migration-required', {
            stage: 'legacy-migration',
            reason: migrationResult.reason,
            operation: 'migrate',
            retryable: false,
          }));
          return endTrace('synced-review', { reason: migrationResult.reason }, { ...result, status: 'synced-review', error: shown.message, errorCode: shown.code, diagnostic: shown.diagnostic });
        }
      } else if (input.environment === 'web') {
        const shown = presentCloudError(new CloudOperationError('cloud-not-initialized', {
          stage: 'cloud-validation',
          reason: 'cloud-not-initialized',
          operation: 'initialize-cloud',
          retryable: false,
        }));
        return endTrace('synced-review', { reason: 'cloud-not-initialized' }, { ...result, status: 'synced-review', error: shown.message, errorCode: 'cloud-not-initialized', diagnostic: shown.diagnostic });
      }
    }
    if (profileRead.value && !validProfile(profileRead.value)) throw v2Failure('profile-validation', 'invalid-cloud-profile', 'read-profile');
    if (catalogRead.value && !validCatalog(catalogRead.value)) throw v2Failure('catalog-validation', 'invalid-cloud-catalog', 'read-catalog');
    if (profileRead.value && profileRead.value.accountIdentifier !== input.accountIdentifier) return endTrace('blocked', { reason: 'remote-account-mismatch' }, blocked(result, 'remote-account-mismatch'));
    if (!profileRead.value && catalogRead.value && catalogRead.value.workspaces.length > 0) return endTrace('blocked', { reason: 'remote-account-ambiguous' }, blocked(result, 'remote-account-ambiguous'));
    const profile = profileRead.value ?? { format: 'panvas-sync-v2-profile', schemaVersion: 2, profileId: localProfile?.profileId ?? crypto.randomUUID(), accountIdentifier: input.accountIdentifier };
    if (!profileRead.value) await input.provider.writeProfile(profile, profileRead.etag);
    const sameAccountProfileReplacement = Boolean(localProfile
      && localProfile.accountIdentifier === input.accountIdentifier
      && localProfile.profileId !== profile.profileId);
    if (localProfile && localProfile.profileId !== profile.profileId && !sameAccountProfileReplacement) return endTrace('blocked', { reason: 'profile-id-mismatch' }, blocked(result, 'profile-id-mismatch'));

    const catalog: SyncV2Catalog = catalogRead.value ?? { format: 'panvas-sync-v2-catalog', schemaVersion: 2, revision: 0, workspaces: [] };
    await slicer.checkpoint();
    const localIds = (await input.source.listWorkspaceIds({ slicer })).filter(id => id !== 'default');
    if (localIds.some(id => !safeId(id) || !id.startsWith('ws-'))) throw v2Failure('local-scan', 'invalid-workspace-id', 'list-workspaces');
    const remoteIds = catalog.workspaces.map(item => item.workspaceId);
    const priorityWsId = input.priorityWorkspaceId ?? null;
    const workspaceIds = [...new Set([...localIds, ...remoteIds])].sort((left, right) => {
      if (priorityWsId) {
        if (left === priorityWsId && right !== priorityWsId) return -1;
        if (right === priorityWsId && left !== priorityWsId) return 1;
      }
      return left < right ? -1 : left > right ? 1 : 0;
    });
    traceSyncStage(traceRunId, 'workspaces-enumerated', { workspaceCount: workspaceIds.length, localCount: localIds.length, remoteCount: remoteIds.length, deviceMode });
    if (sameAccountProfileReplacement) {
      // The remote profile is the canonical sync space for this verified
      // Google account. Existing baselines belong to the old local profile;
      // reset only that metadata so the normal first-reconciliation path can
      // preserve divergent local bytes and download the canonical remote
      // records. No workspace content is deleted here.
      await Promise.all(localIds.map(workspaceId => input.baselines.saveWorkspace(workspaceId, [])));
    }
    const stagedBaselines = new Map<string, SyncV2BaselineRecord[]>();
    const pendingCleanSyncs: Array<[string, number]> = [];
    const nextCatalog = new Map(catalog.workspaces.map(item => [item.workspaceId, item]));
    const unpushedLocalTombstoneWorkspaceIds = new Set<string>();
    const tombstonedRemoteWorkspaceIds = new Set<string>();
    catalogChanged = !catalogRead.value;
    let catalogEtag = catalogRead.etag;
    let currentCatalogRevision = catalog.revision;
    catalogWriteAttempted = false;
    let profileSavedLocally = Boolean(localProfile?.profileId === profile.profileId);
    const copiedWorkspaces = new Map<string, ScannedSyncEntity[]>();
    let totalPlannedChanges = 0;
    let completedChanges = 0;
    flushCatalogOnce = async () => {
      if (!catalogChanged || catalogWriteAttempted) return;
      catalogWriteAttempted = true;
      currentCatalogRevision += 1;
      const written = await input.provider.writeCatalog(
        {
          ...catalog,
          revision: currentCatalogRevision,
          workspaces: [...nextCatalog.values()].sort((a, b) => a.workspaceId.localeCompare(b.workspaceId)),
        },
        catalogEtag,
      );
      catalogEtag = written.etag;
      catalogChanged = false;
    };
    flushCatalogAndBaselinesOnAbort = async () => {
      await flushCatalogOnce!();
      if (!profileSavedLocally) {
        await input.baselines.saveProfile({ profileId: profile.profileId, accountIdentifier: input.accountIdentifier });
        profileSavedLocally = true;
      }
      for (const [wsId, records] of stagedBaselines) {
        await input.baselines.saveWorkspace(wsId, records);
      }
    };
    const emitChangeProgress = (rateSuffix = '', bytesTransferred?: number, bytesPerSec?: number) => {
      if (totalPlannedChanges <= 0) return;
      const shownDone = Math.min(completedChanges, totalPlannedChanges);
      input.onProgress?.(
        `Syncing ${shownDone} / ${totalPlannedChanges} changes${rateSuffix}…`,
        { completed: shownDone, total: totalPlannedChanges, bytesTransferred, bytesPerSec },
      );
    };

    for (let workspaceIndex = 0; workspaceIndex < workspaceIds.length; workspaceIndex += 1) {
      const workspaceId = workspaceIds[workspaceIndex];
      let workspaceClassification: SyncV2WorkspaceClassification = 'healthy';
      try {
      assertCurrent();
      currentWorkspaceId = workspaceId;
      currentEntity = undefined;
      currentStage = 'workspace-read';
      const cleanRevision = input.cleanWorkspaceRevisions?.get(workspaceId);
      const workspaceResolutionsForSkip = input.resolutions?.some(item => item.workspaceId === workspaceId) ?? false;
      if (
        input.manual === false
        && !sameAccountProfileReplacement
        && localProfile?.profileId === profile.profileId
        && cleanRevision !== undefined
        && !input.dirtyWorkspaceIds?.has(workspaceId)
        && nextCatalog.get(workspaceId)?.manifestRevision === cleanRevision
        && localIds.includes(workspaceId)
        && !workspaceResolutionsForSkip
      ) {
        recordWorkspaceOutcome(workspaceId, 'healthy', 'synced');
        traceSyncStage(traceRunId, 'workspace-clean-skip', { workspace: anonymizeWorkspaceId(workspaceId), manifestRevision: cleanRevision });
        continue;
      }
      await slicer.checkpoint();
      const loadSnapshot = () => (
        copiedWorkspaces.has(workspaceId)
          ? Promise.resolve({ owned: copiedWorkspaces.get(workspaceId)!, all: copiedWorkspaces.get(workspaceId)! })
          : input.source.scanWorkspaceSnapshot
            ? input.source.scanWorkspaceSnapshot(workspaceId, { slicer })
            : input.source.scanWorkspace(workspaceId, { slicer }).then(owned => ({ owned, all: null }))
      );
      const [manifestRead, snapshot] = await Promise.all([
        input.provider.readManifest(workspaceId),
        loadSnapshot(),
      ]);
      const initialScanned = snapshot.owned;
      // A returning browser may contain rows stamped by an older local auth
      // identity (or no identity at all). Once the Drive profile is verified,
      // inspect the complete workspace so content/base proofs can distinguish
      // stale ownership metadata from a genuine edit. Rows are still guarded
      // at apply time unless this cycle proves the cloud copy is canonical.
      let scanned = !copiedWorkspaces.has(workspaceId) && manifestRead.value && (snapshot.all !== null || Boolean(input.source.scanWorkspaceIncludingUnowned))
        ? snapshot.all ?? await input.source.scanWorkspaceIncludingUnowned!(workspaceId, { slicer })
        : initialScanned;
      if (manifestRead.value && !validManifest(manifestRead.value, workspaceId)) throw v2Failure('manifest-validation', 'invalid-manifest', 'read-manifest');
      const manifest = manifestRead.value;
      await slicer.checkpoint();
      const baselineRecords = await input.baselines.loadWorkspace(workspaceId);
      traceSyncStage(traceRunId, 'workspace-read', { workspace: anonymizeWorkspaceId(workspaceId), manifestRevision: manifest?.revision, remoteRecords: manifest?.records.length ?? 0, localEntities: scanned.length, baselineRecords: baselineRecords.length });
      const remoteByKey = new Map((manifest?.records ?? []).map(record => [keyOf(record), record]));
      let recoveryRoot: ScannedSyncEntity | null = null;
      if (input.source.getRecoveryWorkspaceRoot && (!manifest || !remoteByKey.has(`workspace:${workspaceId}`))) {
        recoveryRoot = await input.source.getRecoveryWorkspaceRoot(workspaceId);
        if (recoveryRoot) {
          scanned = [...scanned.filter(entity => keyOf(entity) !== `workspace:${workspaceId}`), recoveryRoot];
          workspaceClassification = 'repairable';
        }
      }
      if (!manifest && remoteIds.includes(workspaceId) && !scanned.some(entity => keyOf(entity) === `workspace:${workspaceId}` && !entity.tombstone)) {
        // A catalog pointer without a readable manifest is a per-workspace
        // orphan. Preserve the catalog and every remote object, but do not
        // let one damaged workspace abort healthy workspaces in this account.
        workspaceClassification = 'orphaned';
        const diagnostic = sanitizeCloudDiagnostic({ stage: 'remote-recovery', reason: 'catalog-manifest-unavailable', operation: 'quarantine-workspace', workspaceId, entityKind: 'workspace', entityId: workspaceId, retryable: false });
        recordWorkspaceOutcome(workspaceId, 'orphaned', 'orphaned', diagnostic);
        continue;
      }
      if (!manifest && localIds.includes(workspaceId) && scanned.length === 0) {
        if (snapshot.all && snapshot.all.length > 0) {
          scanned = snapshot.all;
        } else {
          // A workspace that disappeared between enumeration and scan (or has
          // no readable local records) must not abort healthy workspaces in
          // the same account.
          workspaceClassification = 'ambiguous';
          const diagnostic = sanitizeCloudDiagnostic({
            stage: 'local-scan',
            reason: 'local-workspace-unavailable',
            operation: 'scan-workspace',
            workspaceId,
            entityKind: 'workspace',
            entityId: workspaceId,
            retryable: true,
          });
          recordWorkspaceOutcome(workspaceId, 'ambiguous', 'error', diagnostic);
          continue;
        }
      }
      input.onActivity?.();
      const localPairs = await mapBoundedValues(scanned, entity => localRecord(entity, hashCache, slicer), ioConcurrency, slicer);
      const localByKey = new Map(localPairs.map(pair => [keyOf(pair.entity), pair]));
      const currentOwnedKeys = new Set(initialScanned.filter(entity => entity.ownership === 'current').map(keyOf));
      const baselineByKey = new Map(baselineRecords.map(record => [`${record.entityKind}:${record.entityId}`, record]));
      await cycleProvider.prepareObjects((manifest?.records ?? []).filter(record => !record.tombstone).map(record => record.hash!));
      let repairedMissingRecords = 0;
      let repairedWorkspaceRoot: { record: SyncV2Record; bytes: Uint8Array } | null = null;

      // A missing root is remote-state integrity damage, not a two-sided edit.
      // Repair only the incomplete-commit shape (children are present, the
      // canonical local root is present, and the child graph is unambiguous).
      // The root is staged through the ordinary upload path below, then added
      // to the apply batch so native reconstruction can enforce root-first
      // ordering without allocating a second workspace directory.
      if (manifest && !remoteByKey.has(`workspace:${workspaceId}`)) {
        const localRoot = canonicalLocalWorkspaceRoot(workspaceId, localByKey, recoveryRoot);
        const childrenUnambiguous = hasUnambiguousRemoteChildren(workspaceId, remoteByKey.values());
        if (localRoot && childrenUnambiguous) {
          workspaceClassification = 'repairable';
          repairedWorkspaceRoot = {
            record: {
              kind: 'workspace',
              id: workspaceId,
              parentId: null,
              hash: localRoot.hash,
              baseHash: baselineByKey.get(`workspace:${workspaceId}`)?.baseHash ?? null,
              tombstone: false,
            },
            bytes: localRoot.bytes,
          };
          input.onProgress?.('Repairing incomplete workspace root…');
        } else {
          // Do not fabricate identity for a remote-only/incomplete workspace.
          // Quarantine it as a unit and keep syncing every other workspace.
          workspaceClassification = localRoot ? 'ambiguous' : 'orphaned';
          const diagnostic = sanitizeCloudDiagnostic({
            stage: 'remote-recovery',
            reason: localRoot ? 'remote-workspace-root-ambiguous' : 'remote-workspace-root-missing',
            operation: 'quarantine-workspace',
            workspaceId,
            entityKind: 'workspace',
            entityId: workspaceId,
            retryable: false,
          });
          recordWorkspaceOutcome(workspaceId, workspaceClassification, workspaceClassification === 'ambiguous' ? 'error' : 'orphaned', diagnostic);
          continue;
        }
      }

      // A pointer is not proof of a usable root. In particular, old manifests
      // can retain live descendants underneath a workspace tombstone. Never
      // reconcile those descendants (even when the user supplied a choice).
      const remoteRoot = remoteByKey.get(`workspace:${workspaceId}`);
      if (remoteRoot) {
        let rootProblem: string | null = null;
        if (remoteRoot.tombstone) {
          if ([...remoteByKey.values()].some(record => record.kind !== 'workspace' && !record.tombstone)) rootProblem = 'remote-workspace-root-deleted-with-live-children';
        } else {
          try {
            const localRoot = localByKey.get(`workspace:${workspaceId}`);
            const rootWasMissing = !cycleProvider.hasVerifiedObject(remoteRoot.hash!) && !(await input.provider.getObjectMetadata(remoteRoot.hash!));
            const bytes = await readRemoteObjectWithExactReplica(input.provider, remoteRoot.hash!, { workspaceId, entityKind: 'workspace', entityId: workspaceId }, localRoot);
            if (rootWasMissing) result.uploaded += 1;
            if (await hashCache.hash(`remote-root:${remoteRoot.hash}`, bytes) !== remoteRoot.hash) rootProblem = 'remote-workspace-root-integrity-failed';
            else {
              const root = JSON.parse(new TextDecoder().decode(bytes));
              if (!root || Array.isArray(root) || root.id !== workspaceId || root.deletedAt
                || (root.parentId != null) || (root.workspaceId != null && root.workspaceId !== workspaceId)) rootProblem = 'remote-workspace-root-invalid';
            }
          } catch (error) {
            if (error instanceof SyntaxError) rootProblem = 'remote-workspace-root-invalid';
            else if (error instanceof CloudOperationError && error.diagnostic.reason === 'object-size-mismatch') rootProblem = 'remote-workspace-root-integrity-failed';
            else if (error instanceof CloudOperationError && error.diagnostic.reason === 'remote-object-missing') rootProblem = 'remote-workspace-root-object-missing';
            else throw error;
          }
        }
        if (rootProblem) {
          recordWorkspaceOutcome(workspaceId, 'orphaned', 'orphaned', sanitizeCloudDiagnostic({ stage: 'workspace-preflight', reason: rootProblem, operation: 'quarantine-workspace', workspaceId, entityKind: 'workspace', entityId: workspaceId, retryable: false }));
          continue;
        }
      }

      // Old/interrupted releases could publish a manifest containing hashes
      // whose immutable objects never reached Drive. Any exact byte replica
      // can restore that pointer safely; only a durable desktop replica may
      // replace a broken pointer with a different hash.
      if (manifest) {
        currentStage = 'missing-object-repair';
        await mapBounded(manifest.records.filter(record => !record.tombstone), async remote => {
          assertCurrent();
          if (cycleProvider.hasVerifiedObject(remote.hash!)) return;
          if (await input.provider.getObjectMetadata(remote.hash!)) return;
          currentEntity = remote;
          const local = localByKey.get(keyOf(remote));
          const localBytes = local && !local.entity.tombstone ? await resolveEntityBytes(local.entity, slicer) : null;
          // Any device may restore an interrupted upload when it has the
          // exact immutable bytes named by the manifest. This is safe even
          // for a browser replica because the hash proves it is not making a
          // stale copy authoritative.
          if (local && !local.entity.tombstone && local.hash === remote.hash && localBytes) {
            const put = await input.provider.putObjectIfAbsent(local.hash!, localBytes);
            if (put === 'uploaded') result.uploaded += 1;
            const metadata = await input.provider.getObjectMetadata(local.hash!);
            if (!metadata || metadata.size !== localBytes.byteLength) {
              throw new CloudOperationError('sync', {
                stage: 'object-upload',
                reason: 'missing-object-repair-failed',
                operation: 'verify-exact-repair',
                workspaceId,
                entityKind: remote.kind,
                entityId: remote.id,
                retryable: false,
              });
            }
            return;
          }
          if (!input.source.canRepairMissingRemoteObjects?.()) {
            throw new CloudOperationError('sync', {
              stage: 'object-download',
              reason: 'remote-object-missing',
              operation: 'download',
              workspaceId,
              entityKind: remote.kind,
              entityId: remote.id,
              retryable: false,
            });
          }
          if (!local || local.entity.tombstone || !local.hash || !localBytes) {
            throw new CloudOperationError('sync', {
              stage: 'object-download',
              reason: 'remote-object-missing',
              operation: 'repair-missing-object',
              workspaceId,
              entityKind: remote.kind,
              entityId: remote.id,
              retryable: false,
            });
          }

          const put = await input.provider.putObjectIfAbsent(local.hash, localBytes);
          if (put === 'uploaded') result.uploaded += 1;
          const metadata = await input.provider.getObjectMetadata(local.hash);
          if (!metadata || metadata.size !== localBytes.byteLength) {
            throw new CloudOperationError('sync', {
              stage: 'object-upload',
              reason: 'missing-object-repair-failed',
              operation: 'verify-repair-upload',
              workspaceId,
              entityKind: remote.kind,
              entityId: remote.id,
              retryable: false,
            });
          }

          // If the desktop still has the exact immutable bytes, restoring the
          // object is sufficient and the existing manifest/history stays valid.
          if (local.hash === remote.hash) return;

          // The old base hash is unusable because its object is absent. The
          // repaired local bytes become both current and base for this one
          // record, so future devices never chase the broken pointer again.
          remoteByKey.set(keyOf(remote), {
            ...remote,
            parentId: local.entity.parentId,
            hash: local.hash,
            baseHash: local.hash,
            ...(remote.kind === 'asset' ? { encoding: 'asset-envelope-v1' as const } : {}),
          });
          repairedMissingRecords += 1;
        }, netConcurrency, slicer);
      }
      // A profile may already have been persisted by the explicit account
      // adoption handoff before its first baseline commits. An empty baseline
      // is therefore the reliable signal for first reconciliation; requiring a
      // null profile would turn an interrupted handoff into false conflicts.
      const initialAdoption = baselineRecords.length === 0;
      const keys = [...new Set([...localByKey.keys(), ...remoteByKey.keys()])].sort();
      const downloads: Array<{ record: SyncV2Record; bytes: Uint8Array; alreadyWrittenToDisk?: boolean }> = [];
      const preservedDuringAdoption = new Set<string>();
      const uploads: Array<{
        record: SyncV2Record;
        bytes: Uint8Array | null;
        byteLength?: number;
        loadBytes?: () => Promise<Uint8Array | null>;
        directUploadSpec?: DirectUploadSpec;
      }> = [];
      let remoteDivergentSkippedInUploadOnly = 0;
      const nextRecords = new Map(remoteByKey);
      const nextBaselines = new Map<string, SyncV2BaselineRecord>();

      // A button chooses the workspace graph, including entities present on
      // only one side. It is considered only after this workspace's root
      // preflight, and cannot admit records from a quarantined workspace.
      // "Use this device" cannot claim a workspace this device does not have:
      // publishing tombstones for it would destroy the cloud copy, so such a
      // workspace falls through to ordinary reconciliation (it downloads).
      const workspaceResolutions = input.resolutions?.filter(item => item.workspaceId === workspaceId) ?? [];
      const selectedChoice = workspaceResolutions[0]?.choice;
      const deviceChoiceWithoutLocalRoot = selectedChoice === 'device' && !localByKey.has(`workspace:${workspaceId}`);
      if (deviceChoiceWithoutLocalRoot) {
        traceSyncStage(traceRunId, 'device-choice-skipped', { workspace: anonymizeWorkspaceId(workspaceId), reason: 'workspace-absent-locally' });
      }
      const choice = deviceChoiceWithoutLocalRoot ? undefined : selectedChoice;
      let hasSelectedDivergence = false;
      for (const selected of workspaceResolutions) {
        const local = localByKey.get(keyOf(selected));
        const remote = remoteByKey.get(keyOf(selected));
        if (!local || !remote || local.entity.tombstone !== remote.tombstone) { hasSelectedDivergence = true; break; }
        if (!local.entity.tombstone && local.hash !== remote.hash) {
          const bytes = await readRemoteObjectWithExactReplica(input.provider, remote.hash!, { workspaceId, entityKind: remote.kind, entityId: remote.id }, local);
          if (await sha256Bytes(bytes) !== remote.hash) throw v2Failure('object-download', 'object-integrity-failed', 'download', remote.kind);
          const localBytes = await resolveEntityBytes(local.entity, slicer);
          const localContent = localBytes ? await contentIdentity(remote.kind, localBytes, slicer) : null;
          const remoteContent = await contentIdentity(remote.kind, bytes, slicer);
          if (localContent === null || remoteContent === null || localContent !== remoteContent) { hasSelectedDivergence = true; break; }
        }
      }
      if (choice && hasSelectedDivergence && manifest && workspaceResolutions.every(item => item.choice === choice)) {
        traceSyncStage(traceRunId, 'choice-branch', { workspace: anonymizeWorkspaceId(workspaceId), choice, keys: keys.length });
        if (choice === 'both') {
          const copy = await copyWorkspaceGraph(profile.profileId, workspaceId, scanned);
          const existing = input.source.scanFreshWorkspace
            ? await input.source.scanFreshWorkspace(copy.workspaceId) : await input.source.scanWorkspace(copy.workspaceId);
          if (existing.length) {
            const root = existing.find(item => item.entityType === 'workspace' && item.entityId === copy.workspaceId);
            const value = root?.bytes ? JSON.parse(new TextDecoder().decode(root.bytes)) : null;
            if (value?.syncCopyFingerprint !== copy.fingerprint) throw v2Failure('conflict-copy', 'copy-identity-collision', 'copy-workspace', 'workspace');
            copiedWorkspaces.set(copy.workspaceId, existing);
          } else {
            const records = await Promise.all(copy.entities.map(async entity => ({ record: { kind: entity.entityType, id: entity.entityId, parentId: entity.parentId, hash: entity.bytes ? await sha256Bytes(entity.bytes) : null, baseHash: null, tombstone: entity.tombstone, ...(entity.entityType === 'asset' ? { encoding: 'asset-envelope-v1' as const } : {}) }, bytes: entity.bytes })));
            records.sort((a, b) => phase[a.record.kind] - phase[b.record.kind]);
            assertCurrent();
            if (input.adapter.applyWorkspace) await input.adapter.applyWorkspace({ workspaceId: copy.workspaceId, expected: [], downloads: records, assertCurrent });
            else for (const record of records) { assertCurrent(); await input.adapter.applyRecord({ workspaceId: copy.workspaceId, ...record }); }
            result.downloaded += records.length;
            copiedWorkspaces.set(copy.workspaceId, input.source.scanFreshWorkspace ? await input.source.scanFreshWorkspace(copy.workspaceId) : copy.entities);
          }
          // This graph was explicitly created by this choice (or identified
          // by its exact retry fingerprint). A logged-out local-first browser
          // reports its null-owner rows as recovery candidates on a fresh scan;
          // those newly created rows are normal local work, not an adoption.
          copiedWorkspaces.set(copy.workspaceId, copiedWorkspaces.get(copy.workspaceId)!.map(entity => ({
            ...entity, ownership: entity.ownership === 'unowned-recovery' ? 'current' : entity.ownership,
          })));
          if (!workspaceIds.includes(copy.workspaceId)) workspaceIds.push(copy.workspaceId);
        }
        // Explicit-choice reconciliation is key-independent (per-record remote
        // reads, integrity checks and recovery preserves), so bounded workers
        // overlap the network round-trips instead of serializing them. The
        // per-record failure still aborts the whole choice: a partial
        // reconciliation must never publish.
        await mapBounded(keys, async key => {
          const local = localByKey.get(key);
          const remote = remoteByKey.get(key);
          // Missing root metadata is integrity repair, never a deletion on
          // the chosen cloud side. All choices retain the proven canonical
          // root and publish it before any descendant objects.
          if (repairedWorkspaceRoot && key === `workspace:${workspaceId}`) {
            uploads.push({ record: repairedWorkspaceRoot.record, bytes: repairedWorkspaceRoot.bytes });
            return;
          }
          const remoteBytes = remote && !remote.tombstone
            ? await readRemoteObjectWithExactReplica(input.provider, remote.hash!, { workspaceId, entityKind: remote.kind, entityId: remote.id }, local) : new Uint8Array();
          if (remote && !remote.tombstone && await sha256Bytes(remoteBytes) !== remote.hash) throw v2Failure('object-download', 'object-integrity-failed', 'download', remote.kind);
          const localChoiceBytes = local && !local.entity.tombstone ? await resolveEntityBytes(local.entity, slicer) : null;
          await input.conflictStore.preserve({
            conflictId: `resolution:${profile.profileId}:${workspaceId}:${key}:${local?.hash ?? 'absent'}:${remote?.hash ?? 'deleted'}`,
            profileId: profile.profileId, workspaceId, entityKind: remote?.kind ?? local!.entity.entityType,
            entityId: remote?.id ?? local!.entity.entityId, parentId: remote?.parentId ?? local?.entity.parentId ?? null,
            localHash: local?.hash ?? 'tombstone', remoteHash: remote?.hash ?? 'tombstone',
            localBytes: localChoiceBytes ?? new Uint8Array(), remoteBytes: choice === 'cloud' ? undefined : remoteBytes,
            resolution: choice, createdAt: Date.now(), resolvedAt: Date.now(),
          });
          preservedDuringAdoption.add(key);
          if (choice === 'device') {
            if (local && !local.entity.tombstone && !localChoiceBytes) {
              throw v2Failure('local-scan', 'local-payload-unavailable', 'load-local', local.entity.entityType);
            }
            const record: SyncV2Record = local
              ? { kind: local.entity.entityType, id: local.entity.entityId, parentId: local.entity.parentId, hash: local.hash, baseHash: remote?.hash ?? null, tombstone: local.entity.tombstone, ...(local.entity.entityType === 'asset' ? { encoding: 'asset-envelope-v1' as const } : {}) }
              : { ...remote!, hash: null, baseHash: remote!.hash, tombstone: true };
            uploads.push({ record, bytes: localChoiceBytes });
          } else if (remote && (!remote.tombstone || local)) downloads.push({ record: remote, bytes: remoteBytes });
          else if (local) downloads.push({ record: { kind: local.entity.entityType, id: local.entity.entityId, parentId: local.entity.parentId, hash: null, baseHash: null, tombstone: true }, bytes: new Uint8Array() });
        }, netConcurrency, slicer);
      } else {

      const downloadTracker = new TransferThroughputTracker();
      const plannedDownloadCount = deviceMode === 'upload-only' ? 0 : keys.reduce((count, key) => {
        const local = localByKey.get(key);
        const remote = remoteByKey.get(key);
        if (!remote || remote.tombstone) return count;
        if (!local || (!local.entity.tombstone && local.hash !== remote.hash)) return count + 1;
        return count;
      }, 0);
      totalPlannedChanges += plannedDownloadCount;
      const noteDownload = (bytesLength: number) => {
        completedChanges += 1;
        downloadTracker.addBytes(bytesLength);
        const rate = formatTransferRate(downloadTracker.bytesPerSecond());
        const suffix = rate ? ` · ${rate}` : '';
        emitChangeProgress(suffix, downloadTracker.totalBytes, downloadTracker.bytesPerSecond());
      };

      await runDualLaneAdaptive(keys, {
        isLarge: key => {
          const remote = remoteByKey.get(key);
          if (!remote || remote.tombstone || !remote.hash) return false;
          const size = cycleProvider.getKnownObjectSize(remote.hash);
          return size !== undefined && size > LARGE_TRANSFER_THRESHOLD_BYTES;
        },
        controller: transferController,
        slicer,
        worker: async key => {
        assertCurrent();
        const local = localByKey.get(key);
        const remote = remoteByKey.get(key);
        const base = baselineByKey.get(key);
        currentEntity = remote ?? (local ? { kind: local.entity.entityType, id: local.entity.entityId } : undefined);
        currentStage = 'record-reconciliation';
        try {
        if (local && !local.entity.tombstone && !local.hash) throw v2Failure('local-scan', 'local-payload-unavailable', 'hash-local', local.entity.entityType);

        if (local && !remote) {
          if (local.entity.tombstone) return;
          if (deviceMode === 'download-only') {
            // Download-only devices never push local-only changes upstream.
            return;
          }
          if (manifest && initialAdoption && !repairedWorkspaceRoot && !local.bootstrapIdentityHash && deviceMode !== 'upload-only') {
            result.conflicts.push({ workspaceId, kind: local.entity.entityType, id: local.entity.entityId });
            return;
          }
          const trustedRecoveryRoot = local.entity.entityType === 'workspace'
            && local.entity.entityId === workspaceId
            && Boolean(recoveryRoot || repairedWorkspaceRoot);
          // The normal scan already proved ownership of newly created local
          // rows. Do not let the broader recovery scan turn those into false
          // conflicts on an established workspace. Foreign rows remain gated.
          const provenNewLocalRecord = !initialAdoption && currentOwnedKeys.has(key);
          if (deviceMode !== 'upload-only' && !trustedRecoveryRoot && !provenNewLocalRecord && (local.entity.ownership === 'unowned-recovery' || local.entity.ownership === 'foreign-recovery')) {
            // A stale-owned row that is absent from the verified cloud
            // manifest must never be uploaded merely because recovery made it
            // visible. Its ancestry is not proven, so keep the local row and
            // surface an exact review item instead of mixing accounts.
            result.conflicts.push({ workspaceId, kind: local.entity.entityType, id: local.entity.entityId });
            return;
          }
          // The upload must carry the record's actual tombstone state: a
          // locally deleted record that was never published is a tombstone
          // upload (null hash), never a live record with a null hash.
          const canDirectUpload = !local.entity.tombstone
            && Boolean(local.entity.directUploadSpec)
            && Boolean(input.provider.putLocalObjectIfAbsent)
            && !local.entity.bytes;
          const isLazyLargeAsset = !local.entity.tombstone && local.entity.entityType === 'asset' && Boolean(local.entity.loadBytes) && !local.entity.bytes;
          const uploadBytes = local.entity.tombstone || canDirectUpload || isLazyLargeAsset ? null : await resolveEntityBytes(local.entity, slicer);
          if (!local.entity.tombstone && !canDirectUpload && !isLazyLargeAsset && !uploadBytes) {
            throw v2Failure('local-scan', 'local-payload-unavailable', 'load-local', local.entity.entityType);
          }
          uploads.push({
            record: { kind: local.entity.entityType, id: local.entity.entityId, parentId: local.entity.parentId, hash: local.hash, baseHash: base?.baseHash ?? null, tombstone: local.entity.tombstone, ...(local.entity.entityType === 'asset' && !local.entity.tombstone ? { encoding: 'asset-envelope-v1' as const } : {}) },
            bytes: uploadBytes,
            byteLength: uploadBytes?.byteLength ?? local.entity.byteLength,
            loadBytes: (canDirectUpload || isLazyLargeAsset) ? () => resolveEntityBytes(local.entity, slicer) : undefined,
            directUploadSpec: canDirectUpload ? local.entity.directUploadSpec : undefined,
          });
          return;
        }
        if (!local && remote) {
          if (remote.tombstone) {
            if (deviceMode !== 'upload-only') nextBaselines.set(key, baselineFor(remote, null, manifest!.revision));
            return;
          }
          if (deviceMode === 'upload-only') {
            remoteDivergentSkippedInUploadOnly += 1;
            return;
          }
          if (remote.kind === 'asset' && input.provider.downloadAssetToDisk) {
            const downloaded = await input.provider.downloadAssetToDisk(remote.hash!);
            downloads.push({ record: remote, bytes: new Uint8Array(0), alreadyWrittenToDisk: true });
            noteDownload(downloaded.byteLength);
            return;
          }
          const bytes = await readRemoteObjectWithExactReplica(input.provider, remote.hash!, { workspaceId, entityKind: remote.kind, entityId: remote.id }, local);
          if (await sha256Bytes(bytes) !== remote.hash) throw v2Failure('object-download', 'object-integrity-failed', 'download', remote.kind);
          downloads.push({ record: remote, bytes });
          noteDownload(bytes.byteLength);
          return;
        }
        if (!local || !remote) return;
        const needsBrowserOwnershipRepair = !remote.tombstone
          && !currentOwnedKeys.has(key)
          && (local.entity.ownership === 'unowned-recovery' || local.entity.ownership === 'foreign-recovery');
        const localMatchesRemote = local.entity.tombstone === remote.tombstone && (remote.tombstone || local.hash === remote.hash);
        if (localMatchesRemote) {
          if (needsBrowserOwnershipRepair && deviceMode !== 'upload-only') {
            const verifiedBytes = await resolveEntityBytes(local.entity, slicer)
              ?? await readRemoteObjectWithExactReplica(input.provider, remote.hash!, { workspaceId, entityKind: remote.kind, entityId: remote.id }, local);
            downloads.push({ record: remote, bytes: verifiedBytes });
            return;
          }
          nextBaselines.set(key, baselineFor(remote, local.hash, manifest!.revision));
          return;
        }

        const canDirectUploadExisting = !local.entity.tombstone
          && Boolean(local.entity.directUploadSpec)
          && Boolean(input.provider.putLocalObjectIfAbsent)
          && !local.entity.bytes
          && Boolean(base);
        const isLazyAssetUploadOnly = deviceMode === 'upload-only'
          && !local.entity.tombstone
          && (canDirectUploadExisting || (local.entity.entityType === 'asset' && Boolean(local.entity.loadBytes) && !local.entity.bytes && Boolean(base)));
        const localBytesForDiff = !local.entity.tombstone && !isLazyAssetUploadOnly ? await resolveEntityBytes(local.entity, slicer) : null;
        // Even with an incomplete baseline, identical document content is
        // proof of convergence. Browser ownership/bookkeeping bytes need not
        // match the desktop wire hash. Do this BEFORE the missing-base branch.
        if (!base && !local.bootstrapIdentityHash && !local.entity.tombstone && localBytesForDiff && !remote.tombstone) {
          const bytes = await readRemoteObjectWithExactReplica(input.provider, remote.hash!, { workspaceId, entityKind: remote.kind, entityId: remote.id }, local);
          if (await sha256Bytes(bytes) !== remote.hash) throw v2Failure('object-download', 'object-integrity-failed', 'download', remote.kind);
          const localContent = await contentIdentity(remote.kind, localBytesForDiff, slicer);
          if (localContent !== null && localContent === await contentIdentity(remote.kind, bytes, slicer)) {
            if (needsBrowserOwnershipRepair && deviceMode !== 'upload-only') {
              downloads.push({ record: remote, bytes });
              return;
            }
            nextBaselines.set(key, baselineFor(remote, local.hash, manifest!.revision));
            return;
          }
        }

        // Download-only mode cleanly pulls remote over divergent local records
        // without surfacing conflict popups; a pre-overwrite rollback snapshot
        // is captured right before applyWorkspace.
        if (deviceMode === 'download-only') {
          if (remote.tombstone) {
            downloads.push({ record: remote, bytes: new Uint8Array() });
          } else {
            const bytes = await readRemoteObjectWithExactReplica(input.provider, remote.hash!, { workspaceId, entityKind: remote.kind, entityId: remote.id }, local);
            if (await sha256Bytes(bytes) !== remote.hash) throw v2Failure('object-download', 'object-integrity-failed', 'download', remote.kind);
            downloads.push({ record: remote, bytes });
            noteDownload(bytes.byteLength);
          }
          return;
        }

        // Upload-only mode never overwrites local records from routine remote
        // downloads. If remote differs from baseline, record that so a rollback
        // snapshot is saved before pushing local changes upstream.
        if (deviceMode === 'upload-only') {
          const remoteMatchesBaseUploadOnly = Boolean(base) && remote.tombstone === base!.tombstone && (remote.tombstone || remote.hash === base!.baseHash);
          const localMatchesBaseUploadOnly = Boolean(base) && local.entity.tombstone === base!.tombstone && (local.entity.tombstone || local.hash === base!.localHash || local.hash === base!.baseHash);
          if (!remoteMatchesBaseUploadOnly) {
            remoteDivergentSkippedInUploadOnly += 1;
          }
          if (localMatchesBaseUploadOnly && !remoteMatchesBaseUploadOnly) {
            // Remote moved ahead while this device didn't edit locally: skip overwriting local.
            return;
          }
          if (!local.entity.tombstone && !isLazyAssetUploadOnly && !localBytesForDiff) {
            throw v2Failure('local-scan', 'local-payload-unavailable', 'load-local', local.entity.entityType);
          }
          uploads.push({
            record: { kind: local.entity.entityType, id: local.entity.entityId, parentId: local.entity.parentId, hash: local.hash, baseHash: remote.hash ?? base?.baseHash ?? null, tombstone: local.entity.tombstone, ...(local.entity.entityType === 'asset' && !local.entity.tombstone ? { encoding: 'asset-envelope-v1' as const } : {}) },
            bytes: localBytesForDiff,
            byteLength: localBytesForDiff?.byteLength ?? local.entity.byteLength,
            loadBytes: isLazyAssetUploadOnly ? () => resolveEntityBytes(local.entity, slicer) : undefined,
            directUploadSpec: canDirectUploadExisting ? local.entity.directUploadSpec : undefined,
          });
          return;
        }

        // A prior interrupted/rejected sync can leave a browser with content
        // but without a complete local baseline. The remote record retains the
        // hash it was based on; compare that immutable historical object before
        // treating the missing baseline as a two-sided edit. This is the
        // returning-browser case: local content is unchanged, so the remote
        // device version can be downloaded safely.
        if (!base && remote.baseHash && !local.entity.tombstone && localBytesForDiff
          && await input.provider.getObjectMetadata(remote.baseHash)) {
          const localContent = await contentIdentity(remote.kind, localBytesForDiff, slicer);
          const historicalBytes = await readRemoteObjectWithExactReplica(input.provider, remote.baseHash, { workspaceId, entityKind: remote.kind, entityId: remote.id }, local);
          if (await sha256Bytes(historicalBytes) !== remote.baseHash) throw v2Failure('object-download', 'object-integrity-failed', 'download', remote.kind);
          const historicalContent = await contentIdentity(remote.kind, historicalBytes, slicer);
          if (localContent !== null && historicalContent !== null && localContent === historicalContent) {
            if (remote.tombstone) downloads.push({ record: remote, bytes: new Uint8Array() });
            else {
              const bytes = await readRemoteObjectWithExactReplica(input.provider, remote.hash!, { workspaceId, entityKind: remote.kind, entityId: remote.id }, local);
              if (await sha256Bytes(bytes) !== remote.hash) throw v2Failure('object-download', 'object-integrity-failed', 'download', remote.kind);
              downloads.push({ record: remote, bytes });
              noteDownload(bytes.byteLength);
            }
            return;
          }
        }

        if (!base && local.bootstrapIdentityHash && !remote.tombstone) {
          const bytes = await readRemoteObjectWithExactReplica(input.provider, remote.hash!, { workspaceId, entityKind: remote.kind, entityId: remote.id }, local);
          if (await sha256Bytes(bytes) !== remote.hash) throw v2Failure('object-download', 'object-integrity-failed', 'download', remote.kind);
          downloads.push({ record: remote, bytes });
          noteDownload(bytes.byteLength);
          return;
        }

        if (initialAdoption && !base && !local.entity.tombstone && !remote.tombstone) {
          // Without a common BASE, neither version has authority. Leave the
          // entire workspace untouched until an explicit workspace choice.
          result.conflicts.push({ workspaceId, kind: local.entity.entityType, id: local.entity.entityId });
          return;
        }

        let localMatchesBase = Boolean(base) && local.entity.tombstone === base!.tombstone && (local.entity.tombstone || local.hash === base!.localHash || local.hash === base!.baseHash);
        let remoteMatchesBase = Boolean(base) && remote.tombstone === base!.tombstone && (remote.tombstone || remote.hash === base!.baseHash);
        // Existing replicas have exact-byte baselines. Reading the immutable
        // baseline object lets us distinguish a real offline edit from local
        // bookkeeping without discarding those baselines or overwriting edits.
        if (base && !base.tombstone && base.baseHash && !local.entity.tombstone && localBytesForDiff
          && await input.provider.getObjectMetadata(base.baseHash)) {
          const localContent = await contentIdentity(remote.kind, localBytesForDiff, slicer);
          const readContent = async (hash: string) => {
            const bytes = await readRemoteObjectWithExactReplica(input.provider, hash, { workspaceId, entityKind: remote.kind, entityId: remote.id }, local);
            if (await sha256Bytes(bytes) !== hash) throw v2Failure('object-download', 'object-integrity-failed', 'download', remote.kind);
            return contentIdentity(remote.kind, bytes, slicer);
          };
          if (localContent !== null) {
            if (base.localContentHash) localMatchesBase ||= await sha256Bytes(new TextEncoder().encode(localContent)) === base.localContentHash;
            const baseContent = await readContent(base.baseHash);
            localMatchesBase ||= baseContent !== null && localContent === baseContent;
            if (!remote.tombstone && remote.hash) {
              const remoteContent = remoteMatchesBase ? baseContent : await readContent(remote.hash);
              remoteMatchesBase ||= baseContent !== null && remoteContent === baseContent;
              if (localContent === remoteContent) {
                nextBaselines.set(key, baselineFor(remote, local.hash, manifest!.revision));
                return;
              }
            }
          }
        }
        if (base && localMatchesBase && !remoteMatchesBase) {
          if (remote.tombstone) {
            if (remote.baseHash !== base.baseHash) result.conflicts.push({ workspaceId, kind: remote.kind, id: remote.id });
            else downloads.push({ record: remote, bytes: new Uint8Array() });
          } else {
            const bytes = await readRemoteObjectWithExactReplica(input.provider, remote.hash!, { workspaceId, entityKind: remote.kind, entityId: remote.id }, local);
            if (await sha256Bytes(bytes) !== remote.hash) throw v2Failure('object-download', 'object-integrity-failed', 'download', remote.kind);
            downloads.push({ record: remote, bytes });
            noteDownload(bytes.byteLength);
          }
        } else if (base && !localMatchesBase && remoteMatchesBase) {
          const tombstoneValid = !local.entity.tombstone || base.baseHash !== null;
          if (!tombstoneValid) result.conflicts.push({ workspaceId, kind: local.entity.entityType, id: local.entity.entityId });
          else {
            if (!local.entity.tombstone && !localBytesForDiff) {
              throw v2Failure('local-scan', 'local-payload-unavailable', 'load-local', local.entity.entityType);
            }
            uploads.push({ record: { kind: local.entity.entityType, id: local.entity.entityId, parentId: local.entity.parentId, hash: local.hash, baseHash: base.baseHash, tombstone: local.entity.tombstone, ...(local.entity.entityType === 'asset' && !local.entity.tombstone ? { encoding: 'asset-envelope-v1' as const } : {}) }, bytes: localBytesForDiff });
          }
        } else {
          result.conflicts.push({ workspaceId, kind: local.entity.entityType, id: local.entity.entityId });
        }
        } catch (error) {
          if (error instanceof CloudOperationError) throw new CloudOperationError(error.code, { ...error.diagnostic, workspaceId, entityKind: remote?.kind ?? local?.entity.entityType, entityId: remote?.id ?? local?.entity.entityId });
          throw error;
        }
      } });
      }

      if (result.conflicts.some(conflict => conflict.workspaceId === workspaceId)) {
        const conflict = result.conflicts.find(item => item.workspaceId === workspaceId)!;
        workspaceClassification = 'conflict';
        const diagnostic = presentCloudError(new CloudOperationError('conflict', { stage: 'record-reconciliation', reason: 'unproven-local-or-simultaneous-edit', operation: 'compare', workspaceId, entityKind: conflict.kind, entityId: conflict.id, retryable: false })).diagnostic;
        recordWorkspaceOutcome(workspaceId, 'conflict', 'conflict', diagnostic);
        continue;
      }
      const liveUploads = uploads.filter(upload => !upload.record.tombstone && upload.record.hash);
      if (deviceMode === 'upload-only' && uploads.length > 0 && remoteDivergentSkippedInUploadOnly > 0 && input.onBeforeOverwriteLocal) {
        await input.onBeforeOverwriteLocal({
          reason: 'upload-only-push',
          workspaceId,
          deviceMode,
          affectedCount: remoteDivergentSkippedInUploadOnly,
        });
      }
      if (liveUploads.length > 0) {
        totalPlannedChanges += liveUploads.length;
        emitChangeProgress();
      }
      // Dependency order is part of the remote commit invariant.  A lexical
      // key order can place a notebook/asset before its workspace root, so
      // always stage roots before descendants and keep deterministic ordering
      // within each phase.
      uploads.sort((left, right) => phase[left.record.kind] - phase[right.record.kind]
        || keyOf(left.record).localeCompare(keyOf(right.record)));
      // Preserve dependency barriers (especially root-first recovery), while
      // batch-checking existence upfront and overlapping immutable objects in
      // dual-lane adaptive pools (small notes fast lane + bounded large lane).
      // Drain every worker on failure before returning; publication remains
      // strictly after all verification.
      // Keep immutable object uploads preemptible so background sync yields
      // cleanly when the user resumes writing; only the manifest/catalog commit
      // phase below is non-preemptible.
      if (uploads.length > 0 || downloads.length > 0 || repairedMissingRecords > 0 || !manifest) {
        await slicer.checkpoint();
      }
      const hasBatchCheck = cycleProvider.supportsBatchMetadata;
      const precheckedUploadHashes = liveUploads.length > 0
        ? await cycleProvider.prepareObjects(liveUploads.map(upload => upload.record.hash!))
        : new Map<string, number>();
      const uploadTracker = new TransferThroughputTracker();
      const uploadOne = async (upload: typeof uploads[number]) => {
        currentEntity = upload.record;
        currentStage = 'object-upload';
        assertCurrent();
        if (!upload.record.tombstone && upload.record.hash && (upload.bytes || upload.loadBytes || upload.directUploadSpec)) {
          const alreadyPresentSize = precheckedUploadHashes.get(upload.record.hash);
          const knownLocalLen = upload.bytes?.byteLength ?? upload.byteLength;
          if (alreadyPresentSize !== undefined && (knownLocalLen === undefined || alreadyPresentSize === knownLocalLen)) {
            upload.bytes = null;
          } else if (upload.directUploadSpec && !upload.bytes && input.provider.putLocalObjectIfAbsent) {
            const put = await input.provider.putLocalObjectIfAbsent(
              workspaceId,
              upload.directUploadSpec,
              hasBatchCheck ? { skipExistenceCheck: true } : undefined,
            );
            if (put === 'uploaded') result.uploaded += 1;
            const metadata = await input.provider.getObjectMetadata(upload.record.hash);
            if (!metadata || (knownLocalLen !== undefined && metadata.size !== knownLocalLen)) {
              throw v2Failure('object-upload', 'uploaded-object-unavailable', 'verify-upload', upload.record.kind);
            }
            uploadTracker.addBytes(knownLocalLen ?? metadata.size);
          } else {
            let loadedBytes = upload.bytes;
            try {
              if (!loadedBytes && upload.loadBytes) {
                loadedBytes = await upload.loadBytes();
              }
              if (!loadedBytes) {
                throw v2Failure('local-scan', 'local-payload-unavailable', 'load-local', upload.record.kind);
              }
              const byteLen = loadedBytes.byteLength;
              if (alreadyPresentSize !== undefined && alreadyPresentSize === byteLen) {
                // Already verified present with matching byte length.
              } else {
                const put = await input.provider.putObjectIfAbsent(
                  upload.record.hash,
                  loadedBytes,
                  hasBatchCheck ? { skipExistenceCheck: true } : undefined,
                );
                if (put === 'uploaded') result.uploaded += 1;
                const metadata = await input.provider.getObjectMetadata(upload.record.hash);
                if (!metadata || metadata.size !== byteLen) throw v2Failure('object-upload', 'uploaded-object-unavailable', 'verify-upload', upload.record.kind);
                uploadTracker.addBytes(byteLen);
              }
            } finally {
              upload.bytes = null;
              loadedBytes = null;
            }
          }
          completedChanges += 1;
          const rate = formatTransferRate(uploadTracker.bytesPerSecond());
          const suffix = rate ? ` · ${rate}` : '';
          emitChangeProgress(suffix, uploadTracker.totalBytes, uploadTracker.bytesPerSecond());
        }
      };

      // Stage workspace roots (phase 0) first to preserve root-first recovery invariant.
      const rootUploads = uploads.filter(upload => phase[upload.record.kind] === 0);
      if (rootUploads.length > 0) {
        await mapBounded(rootUploads, uploadOne, Math.min(2, transferController.currentSmallLimit), slicer);
      }
      // Stage all remaining immutable descendant objects via dual-lane adaptive pool:
      // lightweight JSON notes & metadata fly in the fast parallel lane while bulky
      // >2 MiB PDFs/media stream concurrently in the bounded large lane.
      const childUploads = uploads.filter(upload => phase[upload.record.kind] > 0);
      if (childUploads.length > 0) {
        await runDualLaneAdaptive(childUploads, {
          isLarge: item => !item.record.tombstone && ((item.bytes?.byteLength ?? item.byteLength ?? 0) > LARGE_TRANSFER_THRESHOLD_BYTES || item.record.kind === 'asset' && Boolean(item.loadBytes)),
          controller: transferController,
          slicer,
          worker: uploadOne,
        });
      }
      for (const upload of uploads) nextRecords.set(keyOf(upload.record), upload.record);

      if (repairedWorkspaceRoot) {
        const uploadedRoot = uploads.find(upload => keyOf(upload.record) === `workspace:${workspaceId}`);
        if (!uploadedRoot) {
          throw new CloudOperationError('remote-workspace', {
            stage: 'remote-recovery',
            reason: 'remote-workspace-root-repair-unavailable',
            operation: 'upload-workspace-root',
            workspaceId,
            entityKind: 'workspace',
            entityId: workspaceId,
            retryable: false,
          });
        }
        // Native reconstruction requires a root in the same transaction as
        // child deltas when the filesystem registry has not yet been warmed.
        // Applying the exact local canonical bytes is idempotent and cannot
        // allocate a duplicate directory; the upload above has already
        // verified the immutable object before this batch is applied.
        downloads.unshift({ record: uploadedRoot.record, bytes: repairedWorkspaceRoot.bytes });
      }

      const manifestChanged = deviceMode !== 'download-only' && (repairedMissingRecords > 0 || uploads.length > 0 || (!manifest && scanned.some(entity => !entity.tombstone)));
      if (!manifest && !manifestChanged && scanned.length > 0 && scanned.every(entity => entity.tombstone)) {
        unpushedLocalTombstoneWorkspaceIds.add(workspaceId);
      }
      let committedManifest = manifest;
      if (manifestChanged) {
        const revision = (manifest?.revision ?? 0) + 1;
        committedManifest = { format: 'panvas-sync-v2-manifest', schemaVersion: 2, workspaceId, revision, records: [...nextRecords.values()] };
      }
      const committedRoot = committedManifest?.records.find(record => record.kind === 'workspace' && record.id === workspaceId);
      if (committedRoot?.tombstone) {
        tombstonedRemoteWorkspaceIds.add(workspaceId);
      }

      if (committedManifest) {
        currentStage = 'manifest-validation';
        await mapBounded(committedManifest.records.filter(record => !record.tombstone), async record => {
          assertCurrent();
          if (cycleProvider.hasVerifiedObject(record.hash!)) return;
          if (await input.provider.getObjectMetadata(record.hash!)) return;

          // A previous run may have published a manifest immediately before
          // its content upload completed. Repair only when this device can
          // prove it has the exact bytes named by the manifest. Anything else
          // remains a hard failure; guessing would overwrite a newer remote
          // version or hide a genuine multi-device conflict.
          const local = localByKey.get(keyOf(record));
          const localBytes = local && !local.entity.tombstone ? await resolveEntityBytes(local.entity, slicer) : null;
          if (!local || local.entity.tombstone || local.hash !== record.hash || !localBytes) {
            throw new CloudOperationError('sync', { stage: 'manifest-validation', reason: 'manifest-object-unavailable', operation: 'verify-object', workspaceId, entityKind: record.kind, entityId: record.id, retryable: false });
          }
          currentStage = 'object-upload';
          const put = await input.provider.putObjectIfAbsent(record.hash!, localBytes);
          if (put === 'uploaded') result.uploaded += 1;
          if (!(await input.provider.getObjectMetadata(record.hash!))) throw new CloudOperationError('sync', { stage: 'manifest-validation', reason: 'manifest-object-repair-failed', operation: 'verify-object', workspaceId, entityKind: record.kind, entityId: record.id, retryable: false });
        }, netConcurrency, slicer);
      }

      let workspaceCatalogDirty = false;
      if (manifestChanged && committedManifest) {
        await slicer.checkpoint();
        inCommitPhase = true;
        currentEntity = undefined;
        currentStage = 'manifest-write';
        assertCurrent();
        await input.provider.writeManifest(workspaceId, committedManifest, manifestRead.etag);
        traceSyncStage(traceRunId, 'manifest-published', { workspace: anonymizeWorkspaceId(workspaceId), revision: committedManifest.revision });
        nextCatalog.set(workspaceId, { workspaceId, manifestRevision: committedManifest.revision });
        catalogChanged = true;
        workspaceCatalogDirty = true;
      }

      if (committedManifest) {
        const catalogEntry = nextCatalog.get(workspaceId);
        if (!catalogEntry || catalogEntry.manifestRevision !== committedManifest.revision) {
          nextCatalog.set(workspaceId, { workspaceId, manifestRevision: committedManifest.revision });
          catalogChanged = true;
          workspaceCatalogDirty = true;
        }
      }
      void workspaceCatalogDirty;

      // A published remote graph can contain a live asset whose structural
      // parent no longer exists — a deleted page's PDF-annotation assets
      // survive as live manifest records. Unlike content rows, an asset
      // cannot be materialized without its canonical owner (applyBrowserRecord
      // rejects it and the whole workspace transaction would roll back), so
      // assets whose canonical parent resolves against neither live local
      // state, live remote state, nor this batch are preserved for recovery
      // and reported as a workspace review item instead of aborting.
      const structuralKinds = new Set<SyncEntityKind>(['workspace', 'folder', 'notebook', 'notebookSection', 'notebookPage', 'canvasFile']);
      const liveStructuralIds = new Set<string>([workspaceId]);
      for (const local of localByKey.values()) if (!local.entity.tombstone && structuralKinds.has(local.entity.entityType)) liveStructuralIds.add(local.entity.entityId);
      for (const remote of remoteByKey.values()) if (!remote.tombstone && structuralKinds.has(remote.kind)) liveStructuralIds.add(remote.id);
      for (const download of downloads) if (structuralKinds.has(download.record.kind)) liveStructuralIds.add(download.record.id);
      const applicableDownloads: Array<{ record: SyncV2Record; bytes: Uint8Array }> = [];
      const danglingDownloads: Array<{ record: SyncV2Record; bytes: Uint8Array }> = [];
      for (const download of downloads) {
        if (download.record.tombstone || download.record.kind !== 'asset') { applicableDownloads.push(download); continue; }
        const canonicalParent = parsePdfAnnotationStorageId(download.record.parentId ?? '')?.ownerPageId ?? download.record.parentId;
        if (canonicalParent !== null && liveStructuralIds.has(canonicalParent)) applicableDownloads.push(download);
        else danglingDownloads.push(download);
      }
      for (const dangling of danglingDownloads) {
        currentEntity = dangling.record;
        currentStage = 'dangling-parent-preserve';
        await input.conflictStore.preserve({
          conflictId: `dangling:${profile.profileId}:${workspaceId}:${keyOf(dangling.record)}:${dangling.record.hash ?? 'deleted'}`,
          profileId: profile.profileId, workspaceId,
          entityKind: dangling.record.kind, entityId: dangling.record.id, parentId: dangling.record.parentId,
          localHash: localByKey.get(keyOf(dangling.record))?.hash ?? 'absent',
          remoteHash: dangling.record.hash ?? 'tombstone',
          localBytes: localByKey.get(keyOf(dangling.record))?.entity.bytes ?? new Uint8Array(),
          remoteBytes: dangling.record.tombstone ? undefined : dangling.bytes,
          createdAt: Date.now(), resolvedAt: Date.now(),
        });
      }
      if (danglingDownloads.length) {
        workspaceClassification = 'ambiguous';
        traceSyncStage(traceRunId, 'dangling-parent-preserved', { workspace: anonymizeWorkspaceId(workspaceId), records: danglingDownloads.length, firstKind: danglingDownloads[0].record.kind });
      }
      const unappliedKeys = new Set<string>([...danglingDownloads, ...[]].map(item => keyOf(item.record)));
      downloads.length = 0;
      downloads.push(...applicableDownloads);

      for (const download of downloads.sort((a, b) => phase[a.record.kind] - phase[b.record.kind])) {
        currentEntity = download.record;
        currentStage = 'local-recovery-backup';
        assertCurrent();
        const local = localByKey.get(keyOf(download.record));
        const localRecoveryBytes = local && local.hash && !local.entity.tombstone && !preservedDuringAdoption.has(keyOf(download.record))
          ? await resolveEntityBytes(local.entity, slicer)
          : null;
        if (local && localRecoveryBytes && local.hash && !local.entity.tombstone && !preservedDuringAdoption.has(keyOf(download.record))) {
          // Durable recovery copy BEFORE replacement. Proven unchanged bytes
          // are not a user conflict, so this archive does not block syncing.
          await input.conflictStore.preserve({ conflictId: `recovery:${profile.profileId}:${workspaceId}:${keyOf(download.record)}:${local.hash}:${download.record.hash ?? 'deleted'}`, profileId: profile.profileId, workspaceId, entityKind: local.entity.entityType, entityId: local.entity.entityId, parentId: local.entity.parentId, localHash: local.hash, remoteHash: download.record.hash ?? 'tombstone', localBytes: localRecoveryBytes, createdAt: Date.now(), resolvedAt: Date.now() });
        }
      }
      currentStage = 'local-record-apply';
      await slicer.checkpoint();
      const workspaceHasConflicts = result.conflicts.some(conflict => conflict.workspaceId === workspaceId);
      const hasStaleOwnershipDownload = downloads.some(download => {
        const local = localByKey.get(keyOf(download.record));
        return local?.entity.ownership === 'unowned-recovery' || local?.entity.ownership === 'foreign-recovery';
      });
      // Save a lightweight local rollback snapshot before overwriting local records.
      const overwritingDownloadsCount = downloads.reduce((count, download) => {
        const local = localByKey.get(keyOf(download.record));
        if (!local) return count;
        if (download.record.tombstone) return local.entity.tombstone ? count : count + 1;
        if (local.entity.tombstone || local.hash !== download.record.hash) return count + 1;
        return count;
      }, 0);
      if (overwritingDownloadsCount > 0 && input.onBeforeOverwriteLocal) {
        const snapshotReason: CloudSyncRollbackSnapshotReason = deviceMode === 'download-only'
          ? 'download-only-overwrite'
          : choice
            ? 'conflict-resolve'
            : 'sync-merge';
        await input.onBeforeOverwriteLocal({
          reason: snapshotReason,
          workspaceId,
          deviceMode,
          affectedCount: overwritingDownloadsCount,
        });
      }
      // The per-workspace proof matters here. A conflict preserved in an
      // earlier workspace must not disable safe ownership repair for a later
      // workspace, which was the source of the returning-browser loop.
      const allowStaleOwnershipRepair = !workspaceHasConflicts && hasStaleOwnershipDownload;
      if (input.adapter.applyWorkspace && downloads.length) {
        input.onActivity?.();
        currentEntity = undefined;
        // A recovery root is synthetic input, not an existing local edit. It
        // must not participate in the optimistic edit check before native
        // reconstruction creates the canonical workspace directory.
        const expected = recoveryRoot ? scanned.filter(entity => entity !== recoveryRoot) : scanned;
        const applyResult = await input.adapter.applyWorkspace({ workspaceId, expected, expectedHashes: new Map([...localByKey].map(([key, local]) => [key, local.hash])), downloads: downloads.map(item => ({ record: item.record, bytes: item.record.tombstone ? null : item.bytes })), allowStaleOwnershipRepair, assertCurrent, slicer });
        const adapterSkipped = applyResult?.skipped ?? [];
        for (const skipped of adapterSkipped) {
          // The adapter could not resolve this record's parent; preserve its
          // exact remote bytes for recovery and keep the workspace honestly
          // in review instead of aborting the whole import.
          const download = downloads.find(item => keyOf(item.record) === `${skipped.kind}:${skipped.id}`);
          unappliedKeys.add(`${skipped.kind}:${skipped.id}`);
          await input.conflictStore.preserve({
            conflictId: `dangling:${profile.profileId}:${workspaceId}:${skipped.kind}:${skipped.id}:${download?.record.hash ?? 'deleted'}`,
            profileId: profile.profileId, workspaceId,
            entityKind: skipped.kind, entityId: skipped.id, parentId: download?.record.parentId ?? null,
            localHash: localByKey.get(`${skipped.kind}:${skipped.id}`)?.hash ?? 'absent',
            remoteHash: download?.record.hash ?? 'tombstone',
            localBytes: localByKey.get(`${skipped.kind}:${skipped.id}`)?.entity.bytes ?? new Uint8Array(),
            remoteBytes: download && !download.record.tombstone ? download.bytes : undefined,
            createdAt: Date.now(), resolvedAt: Date.now(),
          });
        }
        if (adapterSkipped.length) {
          workspaceClassification = 'ambiguous';
          traceSyncStage(traceRunId, 'adapter-records-skipped', { workspace: anonymizeWorkspaceId(workspaceId), records: adapterSkipped.length });
        }
        result.downloaded += downloads.length - adapterSkipped.length;
      } else for (const download of downloads) {
        await slicer.checkpoint();
        currentEntity = download.record;
        assertCurrent();
        await input.adapter.applyRecord({ workspaceId, record: download.record, bytes: download.record.tombstone ? null : download.bytes, allowStaleOwnershipRepair });
        result.downloaded += 1;
      }
      if (committedManifest) {
        currentStage = 'local-baseline-rebuild';
        // Only applied downloads need transformed replica bytes. For no-op and
        // upload-only runs, bless the captured upload hash, never a fresh edit.
        const applied = downloads.length && input.source.scanFreshWorkspace ? new Map((await input.source.scanFreshWorkspace(workspaceId, { slicer })).map(entity => [keyOf(entity), entity])) : null;
        for (const record of committedManifest.records) {
          if (slicer.shouldYield()) await slicer.checkpoint();
          // Dangling records were preserved, not applied: leave them without a
          // baseline so a later run can retry them once the remote heals.
          if (unappliedKeys.has(keyOf(record))) continue;
          const local = localByKey.get(keyOf(record));
          const uploaded = uploads.find(item => keyOf(item.record) === keyOf(record));
          const downloaded = downloads.find(item => keyOf(item.record) === keyOf(record));
          const baseline = baselineFor(record, uploaded?.record.hash ?? (downloaded ? record.hash : record.tombstone ? null : local?.hash ?? record.hash), committedManifest.revision);
          const replica = applied?.get(keyOf(record));
          // Capture transformed download bytes, never bless an edit made
          // during upload as already synchronized.
          if (downloaded && replica?.bytes && !replica.tombstone) {
            const identity = await contentIdentity(record.kind, replica.bytes, slicer);
            if (identity !== null && identity === await contentIdentity(record.kind, downloaded.bytes, slicer)) {
              baseline.localHash = await sha256Bytes(replica.bytes);
              baseline.localContentHash = await sha256Bytes(new TextEncoder().encode(identity));
            }
          }
          nextBaselines.set(keyOf(record), baseline);
        }
        // Stage baselines until the single end-of-cycle catalog commit succeeds
        // so local baselines never advance ahead of catalog.json.
        const nextBaselineList = [...nextBaselines.values()];
        stagedBaselines.set(workspaceId, nextBaselineList);
        traceSyncStage(traceRunId, 'baseline-staged', { workspace: anonymizeWorkspaceId(workspaceId), records: nextBaselines.size, downloadsApplied: downloads.length });
      }
      recordWorkspaceOutcome(workspaceId, workspaceClassification, 'synced');
      if (workspaceClassification === 'healthy' && committedManifest && (remoteDivergentSkippedInUploadOnly === 0 || deviceMode === 'upload-only')) {
        pendingCleanSyncs.push([workspaceId, committedManifest.revision]);
      }
      traceSyncStage(traceRunId, 'workspace-done', { workspace: anonymizeWorkspaceId(workspaceId), classification: workspaceClassification, downloads: downloads.length, uploads: uploads.length });
      } catch (error) {
        // Provider/account failures must still stop the run. Workspace-scoped
        // integrity, relationship, and local-apply failures are quarantined so
        // healthy workspaces can finish and report their own outcomes.
        if (!(error instanceof CloudOperationError)
          || ['configuration', 'connection', 'offline', 'auth-expired', 'rate-limited', 'remote-account-conflict', 'account-migration-required'].includes(error.code)) throw error;
        const shown = presentCloudError(error, currentStage);
        const workspaceScopedReason = new Set([
          'catalog-manifest-unavailable',
          'remote-workspace-root-missing',
          'remote-workspace-root-ambiguous',
          'remote-workspace-root-repair-unavailable',
          'invalid-relationship',
          'local-edit-during-sync',
        ]).has(shown.diagnostic.reason)
          // Any local-apply failure belongs to this workspace alone. Aborting
          // the run for it would block every other workspace's uploads and
          // downloads behind one bad record; quarantine instead, with the
          // workspace's outcome carrying the sanitized failure.
          || shown.diagnostic.stage === 'local-record-apply'
          || shown.diagnostic.stage === 'browser-record-apply'
          || shown.diagnostic.stage === 'local-recovery-check';
        if (shown.code !== 'remote-workspace' && !workspaceScopedReason) throw error;
        // An explicit user choice that could not be applied is an unresolved
        // decision, not a background review item. Surface it as a conflict so
        // the run cannot report 'synced-review' — the caller would otherwise
        // acknowledge the choice while the remote data was never applied.
        if (input.resolutions?.some(item => item.workspaceId === workspaceId)) {
          result.conflicts.push({ workspaceId, kind: currentEntity?.kind ?? 'workspace', id: currentEntity?.id ?? workspaceId });
        }
        const diagnostic = sanitizeCloudDiagnostic({ ...shown.diagnostic, workspaceId: shown.diagnostic.workspaceId ?? workspaceId, entityKind: shown.diagnostic.entityKind ?? currentEntity?.kind ?? 'workspace', entityId: shown.diagnostic.entityId ?? currentEntity?.id ?? workspaceId });
        const classification: SyncV2WorkspaceClassification = shown.code === 'conflict' ? 'conflict' : shown.code === 'remote-workspace' ? 'orphaned' : 'ambiguous';
        recordWorkspaceOutcome(workspaceId, classification, classification === 'conflict' ? 'conflict' : 'error', diagnostic);
        continue;
      } finally {
        inCommitPhase = false;
        // Large downloaded assets need not stay alive across all workspaces.
        cycleProvider.releaseObjects();
      }
    }

    inCommitPhase = true;
    input.onProgress?.('Finalizing sync…');
    if (result.conflicts.length) {
      // A conflict is scoped to its workspace. Any other workspace that
      // completed the BASE/LOCAL/REMOTE proof may already have published a
      // manifest; commit its catalog entry and baseline now so one unresolved
      // workspace cannot roll back or re-block unrelated workspaces.
      assertCurrent();
      currentStage = 'baseline-commit';
      await flushCatalogOnce();
      assertCurrent();
      if (!profileSavedLocally) {
        await input.baselines.saveProfile({ profileId: profile.profileId, accountIdentifier: input.accountIdentifier });
        profileSavedLocally = true;
      }
      for (const [workspaceId, records] of stagedBaselines) { assertCurrent(); await input.baselines.saveWorkspace(workspaceId, records); }
      const conflict = result.conflicts[0];
      const shown = presentCloudError(new CloudOperationError('conflict', { stage: 'record-reconciliation', reason: 'unproven-local-or-simultaneous-edit', operation: 'compare', workspaceId: conflict.workspaceId, entityKind: conflict.kind, entityId: conflict.id, retryable: false }));
      return endTrace('conflict', { conflicts: result.conflicts.length }, { ...result, status: 'conflict', error: shown.message, errorCode: shown.code, diagnostic: shown.diagnostic });
    }
    assertCurrent();
    currentWorkspaceId = undefined;
    currentEntity = undefined;
    currentStage = 'baseline-commit';
    await flushCatalogOnce();
    assertCurrent();
    if (!profileSavedLocally) {
      await input.baselines.saveProfile({ profileId: profile.profileId, accountIdentifier: input.accountIdentifier });
      profileSavedLocally = true;
    }
    for (const [workspaceId, records] of stagedBaselines) { assertCurrent(); await input.baselines.saveWorkspace(workspaceId, records); }
    for (const [cleanWorkspaceId, cleanRevision] of pendingCleanSyncs) {
      input.onWorkspaceCleanSynced?.(cleanWorkspaceId, cleanRevision);
    }
    const reviewRequired = await input.conflictStore.hasUnresolved(profile.profileId);
    const workspaceReviewRequired = result.workspaceOutcomes.some(outcome => outcome.classification === 'orphaned' || outcome.classification === 'ambiguous' || outcome.classification === 'conflict');
    input.onProgress?.(reviewRequired || workspaceReviewRequired ? 'Synced - changes need review' : 'Up to date');
    const firstIssue = result.workspaceOutcomes.find(outcome => outcome.diagnostic)?.diagnostic;
    const firstWorkspaceConflict = result.workspaceOutcomes.find(outcome => outcome.classification === 'conflict');
    // Keep the aggregate status reviewable when other workspaces completed,
    // while retaining the conflict code for callers that need to distinguish
    // a genuine two-sided edit from an orphan/recovery warning.

    // Post-sync convergence check: verify local workspaces match remote catalog
    // The reconciliation snapshot predates reconstruction/ownership repairs.
    // End it before checking the live local workspace index.
    input.source.endCycle?.();
    cycleEnded = true;
    const postSyncLocalIds = (await input.source.listWorkspaceIds()).filter(id => id !== 'default').sort();
    const postSyncRemoteIds = [...nextCatalog.values()].map(w => w.workspaceId).sort();
    const postSyncLocalSet = new Set(postSyncLocalIds);
    const postSyncRemoteSet = new Set(postSyncRemoteIds);
    // Unpushed local-only trashed workspaces are intentionally never uploaded,
    // and remote tombstoned workspaces absent locally (purged from Trash or on
    // a fresh device) are intentionally never resurrected. Verify that every
    // live local workspace reached the catalog and every live remote workspace
    // materialized locally.
    const unpushedLiveLocal = postSyncLocalIds.filter(
      id => !unpushedLocalTombstoneWorkspaceIds.has(id) && !postSyncRemoteSet.has(id),
    );
    const unmaterializedLiveRemote = postSyncRemoteIds.filter(
      id => !tombstonedRemoteWorkspaceIds.has(id) && !postSyncLocalSet.has(id),
    );
    const converged = (deviceMode === 'download-only' || unpushedLiveLocal.length === 0)
      && (deviceMode === 'upload-only' || unmaterializedLiveRemote.length === 0);
    traceSyncStage(traceRunId, 'convergence-check', { localWorkspaces: postSyncLocalIds.length, remoteWorkspaces: postSyncRemoteIds.length, converged, deviceMode });
    if (!converged && !reviewRequired && !workspaceReviewRequired) {
      const diagnostic = sanitizeCloudDiagnostic({ stage: 'convergence-check', reason: 'convergence-check-failed', operation: 'verify-convergence', retryable: false });
      return endTrace('error', { reason: 'convergence-check-failed' }, {
        ...result,
        status: 'error',
        errorCode: 'sync',
        diagnostic,
      });
    }

    return endTrace(reviewRequired || workspaceReviewRequired ? 'synced-review' : 'synced', {
      uploaded: result.uploaded, downloaded: result.downloaded, conflicts: result.conflicts.length,
    }, {
      ...result,
      status: reviewRequired || workspaceReviewRequired ? 'synced-review' : 'synced',
      errorCode: firstWorkspaceConflict ? 'conflict' : result.errorCode,
      diagnostic: firstIssue ?? result.diagnostic,
    });
  } catch (error) {
    if (error instanceof BackgroundSyncPreemptedError) {
      endSyncTrace(traceRunId, 'preempted', { stage: currentStage });
      throw error;
    }
    if (catalogChanged && !catalogWriteAttempted && flushCatalogAndBaselinesOnAbort && currentStage !== 'baseline-commit') {
      // Flush any workspace manifests already published earlier in this cycle
      // once before propagating a mid-loop fatal error so none are orphaned,
      // and commit their staged local baselines immediately after.
      try {
        await flushCatalogAndBaselinesOnAbort();
      } catch { /* preserve original error */ }
    }
    const shown = presentCloudError(error, currentStage);
    traceSyncFailure(traceRunId, { ...shown.diagnostic, workspaceId: shown.diagnostic.workspaceId ?? currentWorkspaceId, entityKind: shown.diagnostic.entityKind ?? currentEntity?.kind, entityId: shown.diagnostic.entityId ?? currentEntity?.id }, shown.code);
    return endTrace('error', { reason: shown.diagnostic.reason ?? shown.code }, { ...result, status: 'error', error: shown.message, errorCode: shown.code, diagnostic: sanitizeCloudDiagnostic({ ...shown.diagnostic, workspaceId: shown.diagnostic.workspaceId ?? currentWorkspaceId, entityKind: shown.diagnostic.entityKind ?? currentEntity?.kind, entityId: shown.diagnostic.entityId ?? currentEntity?.id }) });
  } finally {
    if (!cycleEnded) input.source.endCycle?.();
    // Release copied ExactPayloadHashCache buffers once sync sits idle so 0 MB
    // remains pinned between sessions, while preserving instant back-to-back reuse.
    if (hashes.trimTimer) clearTimeout(hashes.trimTimer);
    hashes.trimTimer = setTimeout(() => {
      hashes.trimTimer = null;
      hashes.cache.clear();
    }, HASH_CACHE_IDLE_TRIM_MS);
    (hashes.trimTimer as { unref?: () => void }).unref?.();
  }
}
