import type { WebContents, ipcMain } from 'electron';
import { performance } from 'node:perf_hooks';
import { GoogleAuthDiagnosticError, googleAuthService } from './google-auth-service.js';
import { freezeFlightRecorder } from '../services/freezeFlightRecorder.js';
import { GoogleDriveSyncProvider, type DriveTransferActivity } from '../../src/services/cloudsync/googleDriveProvider.js';
import { presentCloudError } from '../../src/services/cloudsync/errors.js';
import { validateRemoteManifest } from '../../src/services/cloudsync/manifest.js';
import type { ObjectUpload, SyncManifestV1 } from '../../src/services/cloudsync/types.js';
import { requireTrustedSender } from './security.js';
import { SyncRunAuthority } from '../../src/services/cloudsync/runAuthority.js';
import type { DirectUploadSpec, WorkerAssetReference } from './cloudsync-worker-host.js';

const WORKSPACE_ID = /^ws-[A-Za-z0-9_-]+$/;
const OBJECT_HASH = /^[a-f0-9]{64}$/i;
const ENTITY_ID = /^[A-Za-z0-9_-]{1,128}$/;
const VALID_ENTITY_KINDS = new Set([
  'workspace', 'folder', 'notebook', 'notebookSection', 'notebookPage',
  'pageContent', 'pageDrawing', 'canvasFile', 'canvasScene', 'customBlock', 'asset',
]);

function assertWorkspaceId(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !WORKSPACE_ID.test(value)) throw new Error('Invalid workspace identifier.');
}

function assertObjectHash(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !OBJECT_HASH.test(value)) throw new Error('Invalid object identifier.');
}

function assertRootFile(name: unknown): asserts name is string {
  if (name !== 'profile.json' && name !== 'catalog.json') throw new Error('Invalid V2 root file.');
}

function assertDirectUploadSpec(value: unknown): asserts value is DirectUploadSpec {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid direct upload spec.');
  const spec = value as Record<string, unknown>;
  if (typeof spec.kind !== 'string' || !VALID_ENTITY_KINDS.has(spec.kind)) throw new Error('Invalid direct upload entity kind.');
  if (typeof spec.entityId !== 'string' || !ENTITY_ID.test(spec.entityId)) throw new Error('Invalid direct upload entity identifier.');
  assertObjectHash(spec.hash);
  if (typeof spec.sizeBytes !== 'number' || !Number.isFinite(spec.sizeBytes) || spec.sizeBytes < 0) {
    throw new Error('Invalid direct upload size.');
  }
  if ((spec.kind === 'pageContent' || spec.kind === 'pageDrawing') && (typeof spec.notebookId !== 'string' || !ENTITY_ID.test(spec.notebookId))) {
    throw new Error('Invalid direct upload notebook identifier.');
  }
  if (spec.kind === 'customBlock' && (typeof spec.canvasId !== 'string' || !ENTITY_ID.test(spec.canvasId))) {
    throw new Error('Invalid direct upload canvas identifier.');
  }
  if (spec.kind === 'asset') {
    if (spec.assetKind !== 'pdf' && spec.assetKind !== 'image' && spec.assetKind !== 'audio') {
      throw new Error('Invalid direct upload asset kind.');
    }
    if (typeof spec.ownerId !== 'string' || !ENTITY_ID.test(spec.ownerId)) {
      throw new Error('Invalid direct upload asset owner.');
    }
  }
}

function validateExtraAssetRefs(value: unknown): WorkerAssetReference[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.length > 50_000) throw new Error('Invalid extra asset references.');
  const out: WorkerAssetReference[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('Invalid asset reference.');
    const ref = item as Record<string, unknown>;
    if ((ref.kind !== 'pdf' && ref.kind !== 'image' && ref.kind !== 'audio')
      || typeof ref.id !== 'string' || !ENTITY_ID.test(ref.id)
      || typeof ref.ownerId !== 'string' || !ENTITY_ID.test(ref.ownerId)) {
      throw new Error('Invalid asset reference entry.');
    }
    out.push({
      kind: ref.kind,
      id: ref.id,
      ownerId: ref.ownerId,
      ...(typeof ref.fileName === 'string' ? { fileName: ref.fileName.slice(0, 260) } : {}),
      ...(typeof ref.mimeType === 'string' ? { mimeType: ref.mimeType.slice(0, 160) } : {}),
      ...(typeof ref.createdAt === 'number' && Number.isFinite(ref.createdAt) ? { createdAt: ref.createdAt } : {}),
      userId: null,
    });
  }
  return out;
}

let activeTransferSender: WebContents | null = null;
let lastActivityEmitAt = 0;
function emitTransferActivity(event: DriveTransferActivity): void {
  const sender = activeTransferSender;
  if (!sender || sender.isDestroyed()) return;
  const now = Date.now();
  const force = event.op.endsWith('-done') || event.op === 'retry' || event.op === 'putObject-chunk';
  if (!force && now - lastActivityEmitAt < 200) return;
  lastActivityEmitAt = now;
  const safe: DriveTransferActivity = {
    op: String(event.op || 'transfer').replace(/[^a-zA-Z0-9_.:-]+/g, '_').slice(0, 48),
    ...(typeof event.bytesDone === 'number' && Number.isFinite(event.bytesDone) ? { bytesDone: event.bytesDone } : {}),
    ...(typeof event.bytesTotal === 'number' && Number.isFinite(event.bytesTotal) ? { bytesTotal: event.bytesTotal } : {}),
    ...(typeof event.detail === 'string' && event.detail ? { detail: event.detail.replace(/[^\w\s()./:-]/g, ' ').trim().slice(0, 80) } : {}),
  };
  sender.send('cloudsync:transferActivity', safe);
}

function emitRateLimit(): void {
  const sender = activeTransferSender;
  if (sender && !sender.isDestroyed()) sender.send('cloudsync:rateLimit');
}

const driveAuthority = new SyncRunAuthority();
let driveProvider = createDriveProvider(undefined, 'drive');
let driveV2Provider = createDriveProvider('sync-v2', 'drive');

function createDriveProvider(remoteNamespace?: string, storageSpace?: 'appDataFolder' | 'drive'): GoogleDriveSyncProvider {
  return new GoogleDriveSyncProvider({
    tokenProvider: () => googleAuthService.getValidAccessToken(),
    tokenRefresher: () => googleAuthService.forceRefreshAccessToken(),
    remoteNamespace,
    storageSpace,
    assertCurrent: driveAuthority.capture(),
    onTransferActivity: emitTransferActivity,
    onRateLimit: emitRateLimit,
  });
}

function resetDriveProvider(): void {
  driveAuthority.invalidate();
  driveProvider = createDriveProvider(undefined, 'drive');
  driveV2Provider = createDriveProvider('sync-v2', 'drive');
}

async function safeDriveCall<T>(stage: string, operation: () => Promise<T>) {
  try {
    return { success: true as const, value: await operation() };
  } catch (error) {
    const shown = presentCloudError(error, stage);
    return { success: false as const, errorCode: shown.code, diagnostic: shown.diagnostic };
  }
}

type IpcHandleRegistrar = Pick<typeof ipcMain, 'handle'>;

export function registerCloudSyncHandlers(registrar: IpcHandleRegistrar) {
  const registerPrivilegedHandler = (channel: string, handler: (...args: any[]) => unknown): void => {
    registrar.handle(channel, (event, ...args) => {
      requireTrustedSender(event);
      if (event?.sender && typeof event.sender.send === 'function') {
        activeTransferSender = event.sender;
      }
      const startedAt = performance.now();
      try {
        const out = handler(...args);
        if (out && typeof (out as PromiseLike<unknown>).then === 'function') {
          return (out as Promise<unknown>).then(
            (res) => {
              freezeFlightRecorder.recordIpcTiming(channel, performance.now() - startedAt, true);
              return res;
            },
            (err) => {
              freezeFlightRecorder.recordIpcTiming(channel, performance.now() - startedAt, false);
              throw err;
            },
          );
        }
        freezeFlightRecorder.recordIpcTiming(channel, performance.now() - startedAt, true);
        return out;
      } catch (err) {
        freezeFlightRecorder.recordIpcTiming(channel, performance.now() - startedAt, false);
        throw err;
      }
    });
  };

  registerPrivilegedHandler('cloudsync:connect', async (provider: string) => {
    if (provider === 'googledrive') {
      try {
        resetDriveProvider();
        const connection = await googleAuthService.startAuthFlow();
        resetDriveProvider();
        return { success: true, connection };
      } catch (error) {
        resetDriveProvider();
        const diagnostic = error instanceof GoogleAuthDiagnosticError
          ? { provider: 'googledrive', stage: error.stage, status: error.status, reason: error.reason, retryable: error.status === 408 || error.status === 429 || Boolean(error.status && error.status >= 500) }
          : { provider: 'googledrive', stage: 'authorization', reason: (error as Error)?.name || 'unknown', retryable: false };
        return { success: false, errorCode: error instanceof GoogleAuthDiagnosticError && error.stage === 'configuration' ? 'configuration' : 'connection', diagnostic };
      }
    }
    return { success: false, errorCode: 'connection', diagnostic: { provider: 'googledrive', stage: 'authorization', reason: 'unsupported_provider', retryable: false } };
  });

  registerPrivilegedHandler('cloudsync:disconnect', async (provider: string) => {
    if (provider === 'googledrive') {
      driveAuthority.invalidate();
      await googleAuthService.disconnect();
      resetDriveProvider();
    }
    return { success: true };
  });

  registerPrivilegedHandler('cloudsync:getConnection', async (provider: string) => {
    if (provider === 'googledrive') return await googleAuthService.getConnectionInfo();
    return null;
  });

  // Keep the filesystem service out of the renderer/SSR import graph. The
  // trusted sender guard runs before this lazy import, so an untrusted invoke
  // cannot initialize or reach privileged filesystem code.
  registerPrivilegedHandler('cloudsync:resetLocalData', async () => {
    const { workspaceService } = await import('./WorkspaceService.js');
    return workspaceService.resetLocalData();
  });

  registerPrivilegedHandler('cloudsync:drive:ensureAppRoot', () => safeDriveCall('drive-root', () => driveProvider.ensureAppRoot()));
  registerPrivilegedHandler('cloudsync:drive:listRemoteWorkspaces', () => safeDriveCall('workspace-discovery', () => driveProvider.listRemoteWorkspaces()));
  registerPrivilegedHandler('cloudsync:drive:readManifest', (workspaceId: unknown) => safeDriveCall('manifest-read', async () => {
    assertWorkspaceId(workspaceId);
    return driveProvider.readManifest(workspaceId);
  }));
  registerPrivilegedHandler('cloudsync:drive:writeManifest', (workspaceId: unknown, manifestValue: unknown, ifMatch: unknown) => safeDriveCall('manifest-publication', async () => {
    assertWorkspaceId(workspaceId);
    const manifest = validateRemoteManifest(manifestValue);
    if (!manifest || manifest.workspaceId !== workspaceId) throw new Error('Invalid sync manifest.');
    if (ifMatch !== null && typeof ifMatch !== 'string') throw new Error('Invalid manifest precondition.');
    return driveProvider.writeManifest(workspaceId, manifest as SyncManifestV1, ifMatch);
  }));
  registerPrivilegedHandler('cloudsync:drive:getObject', (workspaceId: unknown, hash: unknown) => safeDriveCall('object-download', async () => {
    assertWorkspaceId(workspaceId); assertObjectHash(hash);
    return driveProvider.getObject(workspaceId, hash);
  }));
  registerPrivilegedHandler('cloudsync:drive:putObjectIfAbsent', (workspaceId: unknown, uploadValue: unknown) => safeDriveCall('object-transfer', async () => {
    assertWorkspaceId(workspaceId);
    const upload = uploadValue as Partial<ObjectUpload>;
    assertObjectHash(upload?.hash);
    if (!(upload?.bytes instanceof Uint8Array)) throw new Error('Invalid object payload.');
    return driveProvider.putObjectIfAbsent(workspaceId, { hash: upload.hash, bytes: upload.bytes });
  }));
  registerPrivilegedHandler('cloudsync:drive:deleteObject', (workspaceId: unknown, hash: unknown) => safeDriveCall('object-delete', async () => {
    assertWorkspaceId(workspaceId); assertObjectHash(hash);
    await driveProvider.deleteObject(workspaceId, hash);
    return true;
  }));
  registerPrivilegedHandler('cloudsync:drive:moveObject', (workspaceId: unknown, fromHash: unknown, toHash: unknown) => safeDriveCall('object-move', async () => {
    assertWorkspaceId(workspaceId); assertObjectHash(fromHash); assertObjectHash(toHash);
    await driveProvider.moveObject(workspaceId, fromHash, toHash);
    return true;
  }));
  registerPrivilegedHandler('cloudsync:drive:getMetadata', (workspaceId: unknown, hash: unknown) => safeDriveCall('object-metadata', async () => {
    assertWorkspaceId(workspaceId); assertObjectHash(hash);
    return driveProvider.getMetadata(workspaceId, hash);
  }));
  registerPrivilegedHandler('cloudsync:drive:findCandidatePanvasRoots', () => safeDriveCall('candidate-roots', () => driveProvider.findCandidatePanvasRoots()));
  registerPrivilegedHandler('cloudsync:drive:readRootJson', (name: unknown) => safeDriveCall('drive-root-read', async () => {
    assertRootFile(name); return driveProvider.readRootJson(name);
  }));
  registerPrivilegedHandler('cloudsync:drive:readWorkspaceJson', (workspaceId: unknown, name: unknown) => safeDriveCall('drive-workspace-read', async () => {
    assertWorkspaceId(workspaceId); if (name !== 'manifest.json') throw new Error('Invalid workspace file.');
    return driveProvider.readWorkspaceJson(workspaceId, name);
  }));
  registerPrivilegedHandler('cloudsync:drive:readCandidateRootJson', (rootFolderId: unknown, name: unknown) => safeDriveCall('candidate-root-read', async () => {
    if (typeof rootFolderId !== 'string') throw new Error('Invalid root folder ID.');
    assertRootFile(name);
    const candidate = new GoogleDriveSyncProvider({
      tokenProvider: () => googleAuthService.getValidAccessToken(),
      tokenRefresher: () => googleAuthService.forceRefreshAccessToken(),
      remoteNamespace: 'sync-v2',
      storageSpace: 'drive',
      rootFolderId,
      assertCurrent: driveAuthority.capture(),
    });
    return candidate.readRootJson(name);
  }));
  registerPrivilegedHandler('cloudsync:drive:readCandidateWorkspaceJson', (rootFolderId: unknown, workspaceId: unknown, name: unknown) => safeDriveCall('candidate-ws-read', async () => {
    if (typeof rootFolderId !== 'string') throw new Error('Invalid root folder ID.');
    assertWorkspaceId(workspaceId);
    if (name !== 'manifest.json') throw new Error('Invalid workspace file.');
    const candidate = new GoogleDriveSyncProvider({
      tokenProvider: () => googleAuthService.getValidAccessToken(),
      tokenRefresher: () => googleAuthService.forceRefreshAccessToken(),
      remoteNamespace: 'sync-v2',
      storageSpace: 'drive',
      rootFolderId,
      assertCurrent: driveAuthority.capture(),
    });
    return candidate.readWorkspaceJson(workspaceId, name);
  }));
  registerPrivilegedHandler('cloudsync:drive:getCandidateObject', (rootFolderId: unknown, hash: unknown) => safeDriveCall('candidate-object', async () => {
    if (typeof rootFolderId !== 'string') throw new Error('Invalid root folder ID.');
    assertObjectHash(hash);
    const candidate = new GoogleDriveSyncProvider({
      tokenProvider: () => googleAuthService.getValidAccessToken(),
      tokenRefresher: () => googleAuthService.forceRefreshAccessToken(),
      remoteNamespace: 'sync-v2',
      storageSpace: 'drive',
      rootFolderId,
      assertCurrent: driveAuthority.capture(),
    });
    return candidate.getObject('v2', hash);
  }));

  registerPrivilegedHandler('cloudsync:driveV2:readRootJson', (name: unknown) => safeDriveCall('v2-root-read', async () => {
    assertRootFile(name); return driveV2Provider.readRootJson(name);
  }));
  registerPrivilegedHandler('cloudsync:driveV2:writeRootJson', (name: unknown, value: unknown, ifMatch: unknown) => safeDriveCall('v2-root-write', async () => {
    assertRootFile(name); if (!value || typeof value !== 'object' || (ifMatch !== null && typeof ifMatch !== 'string')) throw new Error('Invalid V2 root payload.');
    return driveV2Provider.writeRootJson(name, value, ifMatch);
  }));
  registerPrivilegedHandler('cloudsync:driveV2:readWorkspaceJson', (workspaceId: unknown, name: unknown) => safeDriveCall('v2-manifest-read', async () => {
    assertWorkspaceId(workspaceId); if (name !== 'manifest.json') throw new Error('Invalid V2 workspace file.');
    return driveV2Provider.readWorkspaceJson(workspaceId, name);
  }));
  registerPrivilegedHandler('cloudsync:driveV2:writeWorkspaceJson', (workspaceId: unknown, name: unknown, value: unknown, ifMatch: unknown) => safeDriveCall('v2-manifest-write', async () => {
    assertWorkspaceId(workspaceId); if (name !== 'manifest.json' || !value || typeof value !== 'object' || (ifMatch !== null && typeof ifMatch !== 'string')) throw new Error('Invalid V2 manifest payload.');
    return driveV2Provider.writeWorkspaceJson(workspaceId, name, value, ifMatch);
  }));
  registerPrivilegedHandler('cloudsync:driveV2:getObject', (hash: unknown) => safeDriveCall('v2-object-download', async () => {
    assertObjectHash(hash); return driveV2Provider.getObject('v2', hash);
  }));
  registerPrivilegedHandler('cloudsync:driveV2:putObjectIfAbsent', (uploadValue: unknown, optionsValue?: unknown) => safeDriveCall('v2-object-transfer', async () => {
    const upload = uploadValue as Partial<ObjectUpload>; assertObjectHash(upload?.hash);
    if (!(upload?.bytes instanceof Uint8Array)) throw new Error('Invalid V2 object payload.');
    const skipExistenceCheck = Boolean(optionsValue && typeof optionsValue === 'object' && (optionsValue as { skipExistenceCheck?: unknown }).skipExistenceCheck === true);
    return driveV2Provider.putObjectIfAbsent('v2', { hash: upload.hash, bytes: upload.bytes }, skipExistenceCheck ? { skipExistenceCheck: true } : undefined);
  }));
  registerPrivilegedHandler('cloudsync:driveV2:getMetadata', (hash: unknown) => safeDriveCall('v2-object-metadata', async () => {
    assertObjectHash(hash); return driveV2Provider.getMetadata('v2', hash);
  }));
  registerPrivilegedHandler('cloudsync:driveV2:getMetadataBatch', (hashes: unknown) => safeDriveCall('v2-object-metadata', async () => {
    if (!Array.isArray(hashes) || hashes.length > 100_000) throw new Error('Invalid V2 metadata query.');
    hashes.forEach(hash => assertObjectHash(hash));
    return driveV2Provider.getMetadataBatch(hashes);
  }));

  registerPrivilegedHandler('cloudsync:worker:scanWorkspace', async (workspaceId: unknown, extraAssetRefs?: unknown, candidateExtraAssetRefs?: unknown) => {
    assertWorkspaceId(workspaceId);
    const validatedExtras = validateExtraAssetRefs(extraAssetRefs);
    const validatedCandidates = validateExtraAssetRefs(candidateExtraAssetRefs);
    const [{ workspaceService }, { scanWorkspaceInWorker }] = await Promise.all([
      import('./WorkspaceService.js'),
      import('./cloudsync-worker-host.js'),
    ]);
    const ctx = await workspaceService.getSyncWorkerWorkspaceContext(workspaceId);
    return scanWorkspaceInWorker({
      ...ctx,
      ...(validatedExtras ? { extraAssetRefs: validatedExtras } : {}),
      ...(validatedCandidates ? { candidateExtraAssetRefs: validatedCandidates } : {}),
    });
  });

  registerPrivilegedHandler('cloudsync:driveV2:putLocalObjectIfAbsent', (workspaceId: unknown, specValue: unknown, optionsValue?: unknown) => safeDriveCall('v2-object-transfer', async () => {
    assertWorkspaceId(workspaceId);
    assertDirectUploadSpec(specValue);
    const [{ workspaceService }, { loadCanonicalPayloadFromWorker }] = await Promise.all([
      import('./WorkspaceService.js'),
      import('./cloudsync-worker-host.js'),
    ]);
    const ctx = await workspaceService.getSyncWorkerWorkspaceContext(workspaceId);
    const loaded = await loadCanonicalPayloadFromWorker(ctx, specValue);
    if (!loaded || !loaded.bytes) {
      throw new Error('Local sync payload is unavailable on disk.');
    }
    if (loaded.hash !== specValue.hash) {
      throw new Error('Local sync payload changed during upload.');
    }
    const skipExistenceCheck = Boolean(optionsValue && typeof optionsValue === 'object' && (optionsValue as { skipExistenceCheck?: unknown }).skipExistenceCheck === true);
    const bytes = loaded.bytes instanceof Uint8Array ? loaded.bytes : new Uint8Array(loaded.bytes);
    return driveV2Provider.putObjectIfAbsent('v2', { hash: loaded.hash, bytes }, skipExistenceCheck ? { skipExistenceCheck: true } : undefined);
  }));

  registerPrivilegedHandler('cloudsync:driveV2:downloadAssetToDisk', (hash: unknown) => safeDriveCall('v2-object-download', async () => {
    assertObjectHash(hash);
    const [{ workspaceService }, { decodeAssetEnvelopeInWorker }] = await Promise.all([
      import('./WorkspaceService.js'),
      import('./cloudsync-worker-host.js'),
    ]);
    const envelopeBytes = await driveV2Provider.getObject('v2', hash);
    // Perform SHA-256 verification and envelope decoding inside the isolated
    // utilityProcess worker so multi-MB hashing never stalls the Main thread.
    const decoded = await decodeAssetEnvelopeInWorker(envelopeBytes, hash);
    if (!decoded || !ENTITY_ID.test(decoded.metadata.id)) {
      throw new Error('Downloaded asset envelope is invalid.');
    }
    const rawBytes = decoded.bytes instanceof Uint8Array ? decoded.bytes : new Uint8Array(decoded.bytes);
    await workspaceService.writeBinaryAssetBackground(
      decoded.metadata.assetKind,
      decoded.metadata.id,
      decoded.metadata.fileName || decoded.metadata.id,
      decoded.metadata.mimeType || 'application/octet-stream',
      rawBytes,
      decoded.metadata.createdAt ?? Date.now(),
    );
    return { metadata: decoded.metadata, byteLength: envelopeBytes.byteLength };
  }));
}
