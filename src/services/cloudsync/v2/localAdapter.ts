import { defaultRemoteRecordLocalAdapter } from '../applyRemoteChanges.ts';
import { applyBrowserWorkspaceBatch } from '../browserApply.ts';
import { LocalSyncPayloadSource } from '../payloadSource.ts';
import { db } from '../../../database/schema.ts';
import { sha256Bytes } from '../hash.ts';
import { BackgroundSyncPreemptedError } from '../drawingActivity.ts';
import { StaleSyncRunError } from '../runAuthority.ts';
import { cloudApplyFailure, CloudOperationError } from '../errors.ts';
import { contentIdentity } from './contentIdentity.ts';
import { anonymizeWorkspaceId, traceSyncStage } from './syncTrace.ts';
import type { SyncEntityKind } from '../types.ts';
import type { SyncV2LocalAdapter, SyncV2LocalSource } from './types.ts';

const payloadSource = new LocalSyncPayloadSource();

export const syncV2LocalSource: SyncV2LocalSource = {
  beginCycle: () => payloadSource.beginCycle(),
  endCycle: () => payloadSource.endCycle(),
  canRepairMissingRemoteObjects: () => typeof window !== 'undefined' && Boolean(window.panvas),
  listWorkspaceIds: (options) => payloadSource.listWorkspaceIds(options),
  scanWorkspace: (workspaceId, options) => payloadSource.scanWorkspace(workspaceId, options),
  scanWorkspaceSnapshot: (workspaceId, options) => payloadSource.scanWorkspaceSnapshot(workspaceId, options),
  scanWorkspaceIncludingUnowned: (workspaceId, options) => payloadSource.scanWorkspaceIncludingUnowned!(workspaceId, options),
  scanFreshWorkspace: (workspaceId, options) => payloadSource.scanFreshWorkspaceIncludingUnowned(workspaceId, options),
  invalidateWorkspaceSnapshot: (workspaceId) => payloadSource.invalidateWorkspaceSnapshot(workspaceId),
  getRecoveryWorkspaceRoot: workspaceId => payloadSource.getRecoveryWorkspaceRoot(workspaceId),
};

export const syncV2LocalAdapter: SyncV2LocalAdapter = {
  async applyWorkspace({ workspaceId, expected, expectedHashes, downloads, allowStaleOwnershipRepair = false, assertCurrent = () => {}, slicer }) {
    const skipped: Array<{ kind: SyncEntityKind; id: string }> = [];
    try {
      assertCurrent();
      traceSyncStage('adapter', 'apply-start', { workspace: anonymizeWorkspaceId(workspaceId), expected: expected.length, downloads: downloads.length, allowStaleOwnershipRepair });
      // Validate outside the write transaction using the reused payload source
      // so digest caches survive across scan and apply without redundant re-hashing.
      const fresh = await payloadSource.scanFreshWorkspaceIncludingUnowned(workspaceId, { slicer });
      const byKey = new Map(fresh.map(item => [`${item.entityType}:${item.entityId}`, item]));
      for (const item of expected) {
        if (slicer?.shouldYield()) await slicer.checkpoint();
        const current = byKey.get(`${item.entityType}:${item.entityId}`);
        let unchanged = Boolean(current && current.tombstone === item.tombstone && item.tombstone);
        if (current && !item.tombstone && !current.tombstone) {
          const resolveHash = async (entity: typeof item, cachedHash?: string) => {
            if (cachedHash) return cachedHash;
            if (entity.precomputedHash) return entity.precomputedHash;
            const bytes = entity.bytes ?? (await entity.loadBytes?.() ?? null);
            return bytes ? sha256Bytes(bytes) : null;
          };
          const [currentHash, expectedHash] = await Promise.all([
            resolveHash(current),
            resolveHash(item, expectedHashes?.get(`${item.entityType}:${item.entityId}`) ?? undefined),
          ]);
          unchanged = Boolean(currentHash && expectedHash && currentHash === expectedHash);
          // The live browser writes row-level bookkeeping (updatedAt,
          // lastOpenedAt, isExpanded, syncStatus) between the cycle snapshot
          // and this check. That is not an edit of the content being replaced,
          // so compare semantic content identities before failing the whole
          // workspace apply. A genuine content change still mismatches here.
          if (!unchanged) {
            const [currentBytes, itemBytes] = await Promise.all([
              current.bytes ?? (await current.loadBytes?.() ?? null),
              item.bytes ?? (await item.loadBytes?.() ?? null),
            ]);
            if (currentBytes && itemBytes) {
              const [currentIdentity, expectedIdentity] = await Promise.all([
                contentIdentity(item.entityType, currentBytes, slicer),
                contentIdentity(item.entityType, itemBytes, slicer),
              ]);
              unchanged = currentIdentity !== null && currentIdentity === expectedIdentity;
              if (!unchanged && allowStaleOwnershipRepair
                && (current.ownership === 'unowned-recovery' || current.ownership === 'foreign-recovery')
                && (item.ownership === 'unowned-recovery' || item.ownership === 'foreign-recovery')) {
                unchanged = currentIdentity !== null && currentIdentity === expectedIdentity;
              }
            }
          }
        }
        if (!unchanged) throw new CloudOperationError('conflict', { stage: 'local-recovery-check', reason: 'local-edit-during-sync', workspaceId, entityKind: item.entityType, entityId: item.entityId, retryable: false });
        byKey.delete(`${item.entityType}:${item.entityId}`);
      }
      if (byKey.size) {
        const item = byKey.values().next().value!;
        throw new CloudOperationError('conflict', { stage: 'local-recovery-check', reason: 'local-edit-during-sync', workspaceId, entityKind: item.entityType, entityId: item.entityId, retryable: false });
      }
      const apply = async () => {
        assertCurrent();
        downloads = [...downloads].sort((a, b) => {
          const phase = { workspace: 0, folder: 1, notebook: 2, notebookSection: 3, notebookPage: 4, canvasFile: 4, pageContent: 5, pageDrawing: 5, canvasScene: 5, customBlock: 6, asset: 7 };
          return phase[a.record.kind] - phase[b.record.kind];
        });
        const incomingRoot = downloads.find(item => item.record.kind === 'workspace' && item.record.id === workspaceId);
        const liveChildren = downloads.some(item => item.record.kind !== 'workspace' && !item.record.tombstone);
        if (liveChildren && incomingRoot?.record.tombstone) throw new CloudOperationError('remote-workspace', { stage: 'workspace-preflight', reason: 'remote-workspace-root-deleted-with-live-children', workspaceId, retryable: false });
        if (!(typeof window !== 'undefined' && window.panvas)) {
          // Check inside the same transaction that applies the graph. No
          // child reaches applyBrowserRecord unless a root exists or a valid
          // root heads this batch. A missing parent is an integrity issue.
          const currentRoot = await db.workspaces.get(workspaceId);
          if (!currentRoot && !downloads.some(item => !item.record.tombstone)) return;
          if (liveChildren && (!currentRoot || currentRoot.deletedAt)) {
            let root: any = null;
            try { root = incomingRoot?.bytes ? JSON.parse(new TextDecoder().decode(incomingRoot.bytes)) : null; } catch { /* reported below */ }
            if (!root || root.id !== workspaceId || root.deletedAt || incomingRoot?.record.tombstone) throw new CloudOperationError('remote-workspace', { stage: 'workspace-preflight', reason: 'remote-workspace-root-missing', workspaceId, entityKind: 'workspace', entityId: workspaceId, retryable: false });
          }
        }
        const nativeBatch = typeof window !== 'undefined' && window.panvas?.cloudsync?.applyRemoteRecords;
        if (nativeBatch) {
            const metadata: Array<{ kind: typeof downloads[number]['record']['kind']; id: string; parentId: string | null; payload: unknown; tombstone: boolean }> = [];
          const assets: typeof downloads = [];
          for (const download of downloads) {
            if (download.record.kind === 'asset') { assets.push(download); continue; }
            let payload: unknown = null;
            if (!download.record.tombstone) {
              try { payload = JSON.parse(new TextDecoder().decode(download.bytes ?? new Uint8Array())); }
              catch (error) {
                throw cloudApplyFailure(error, { workspaceId, entityKind: download.record.kind, entityId: download.record.id, parentId: download.record.parentId, schemaVersion: 2, stage: 'local-record-apply', operation: 'decode', throwingFunction: 'syncV2LocalAdapter.applyWorkspace' });
              }
            }
            metadata.push({ kind: download.record.kind, id: download.record.id, parentId: download.record.parentId, payload, tombstone: download.record.tombstone });
          }
          // WorkspaceService snapshots and rolls back the complete native
          // workspace directory for this metadata batch. Binary assets remain
          // last and are independently idempotent; a retry repairs an asset
          // without reapplying or corrupting the hierarchy.
          if (metadata.length) {
            const applied = await window.panvas.cloudsync.applyRemoteRecords(workspaceId, metadata);
            if (!applied.success) throw new CloudOperationError(applied.errorCode, applied.diagnostic);
          }
          for (const download of assets) {
            assertCurrent();
            if ((download as { alreadyWrittenToDisk?: boolean }).alreadyWrittenToDisk) continue;
            await syncV2LocalAdapter.applyRecord({ workspaceId, ...download, allowStaleOwnershipRepair });
          }
        } else {
          const batchResult = await applyBrowserWorkspaceBatch(
            workspaceId,
            downloads.map(download => ({
              pointer: {
                kind: download.record.kind,
                id: download.record.id,
                parentId: download.record.parentId,
                revision: 1,
                baseRevision: null,
                contentHash: download.record.hash ?? 'tombstone',
                tombstone: download.record.tombstone,
                encoding: download.record.encoding,
              },
              bytes: download.bytes,
            })),
            { allowStaleOwnershipRepair, schemaVersion: 2, assertCurrent },
          );
          for (const item of batchResult.skipped) {
            skipped.push(item);
            traceSyncStage('adapter', 'record-skipped', { workspace: anonymizeWorkspaceId(workspaceId), entityKind: item.kind, reason: 'parent-unavailable' });
          }
        }
        assertCurrent();
        traceSyncStage('adapter', 'apply-committed', { workspace: anonymizeWorkspaceId(workspaceId), nativeBatch: Boolean(nativeBatch), skipped: skipped.length });
        return { skipped };
      };
      if (typeof window !== 'undefined' && window.panvas) await apply();
      else await db.transaction('rw', db.tables, apply);
      return { skipped };
    } catch (error) {
      if (error instanceof BackgroundSyncPreemptedError || error instanceof StaleSyncRunError) {
        throw error;
      }
      // Sanitized trace only: the CloudOperationError reason class (e.g.
      // 'local-edit-during-sync'), or the error name for unexpected failures.
      // Raw messages never enter the trace.
      traceSyncStage('adapter', 'apply-rollback', {
        workspace: anonymizeWorkspaceId(workspaceId),
        reason: error instanceof CloudOperationError ? error.diagnostic.reason : (error as { name?: string })?.name,
      });
      throw cloudApplyFailure(error, {
        workspaceId,
        entityKind: 'workspace',
        entityId: workspaceId,
        operation: 'apply-workspace',
        stage: 'local-record-apply',
        schemaVersion: 2,
        throwingFunction: 'syncV2LocalAdapter.applyWorkspace',
      });
    }
  },
  applyRecord({ workspaceId, record, bytes, allowStaleOwnershipRepair = false }) {
    return defaultRemoteRecordLocalAdapter.applyRecord({
      workspaceId,
      pointer: {
        kind: record.kind,
        id: record.id,
        parentId: record.parentId,
        revision: 1,
        baseRevision: null,
        contentHash: record.hash ?? 'tombstone',
        tombstone: record.tombstone,
        encoding: record.encoding,
      },
      bytes,
      allowStaleOwnershipRepair,
      schemaVersion: 2,
    });
  },
};
