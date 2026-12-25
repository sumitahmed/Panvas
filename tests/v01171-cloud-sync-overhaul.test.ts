import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from 'vite';
import { SinglePendingRunner } from '../src/services/cloudsync/v2/singlePendingRunner.ts';
import { runCloudSyncV2 } from '../src/services/cloudsync/v2/engine.ts';
import { transferPolicyForMode } from '../src/services/cloudsync/v2/transferScheduler.ts';
import { LocalStorageSyncV2BaselineStore } from '../src/services/cloudsync/v2/baselineStore.ts';
import {
  clearRollbackSnapshots,
  deleteRollbackSnapshot,
  getRollbackSnapshot,
  listRollbackSnapshots,
  MAX_ROLLBACK_SNAPSHOTS,
  restoreRollbackSnapshotRecords,
  saveRollbackSnapshot,
} from '../src/services/cloudsync/v2/rollbackSnapshotStore.ts';
import {
  connectBrowserGoogle,
  disconnectBrowserGoogle,
  getBrowserGoogleConnection,
  getBrowserGoogleToken,
  hasBrowserGoogleToken,
} from '../src/services/cloudsync/browserGoogleAuth.ts';
import { canonicalizeJson, sha256Bytes } from '../src/services/cloudsync/hash.ts';
import type { ScannedSyncEntity } from '../src/services/cloudsync/engine.ts';
import type {
  SyncV2BaselineRecord,
  SyncV2BaselineStore,
  SyncV2Catalog,
  SyncV2ConflictStore,
  SyncV2LocalAdapter,
  SyncV2LocalSource,
  SyncV2Manifest,
  SyncV2Profile,
  SyncV2ProfileState,
  SyncV2Provider,
} from '../src/services/cloudsync/v2/types.ts';
import type { CloudSyncRollbackSnapshotReason, DeviceSyncMode } from '../src/services/cloudsync/types.ts';

const encode = (value: unknown) => new TextEncoder().encode(canonicalizeJson(value));

class MemoryV2Provider implements SyncV2Provider {
  profile: SyncV2Profile | null = null;
  catalog: SyncV2Catalog | null = null;
  manifests = new Map<string, SyncV2Manifest>();
  objects = new Map<string, Uint8Array>();
  catalogWrites = 0;
  getObjectCalls: string[] = [];
  getMetadataCalls: string[] = [];
  etagSeq = 0;

  async readProfile() {
    return { value: this.profile ? structuredClone(this.profile) : null, etag: this.profile ? 'p1' : null };
  }
  async writeProfile(value: SyncV2Profile) {
    this.profile = structuredClone(value);
    return { etag: `p-${++this.etagSeq}` };
  }
  async readCatalog() {
    return { value: this.catalog ? structuredClone(this.catalog) : null, etag: this.catalog ? 'c1' : null };
  }
  async writeCatalog(value: SyncV2Catalog) {
    this.catalog = structuredClone(value);
    this.catalogWrites += 1;
    return { etag: `c-${++this.etagSeq}` };
  }
  async readManifest(workspaceId: string) {
    const manifest = this.manifests.get(workspaceId) ?? null;
    return { value: manifest ? structuredClone(manifest) : null, etag: manifest ? `m-${workspaceId}` : null };
  }
  async writeManifest(workspaceId: string, value: SyncV2Manifest) {
    this.manifests.set(workspaceId, structuredClone(value));
    return { etag: `m-${workspaceId}-${++this.etagSeq}` };
  }
  async getObjectMetadata(hash: string) {
    this.getMetadataCalls.push(hash);
    const bytes = this.objects.get(hash);
    return bytes ? { size: bytes.byteLength } : null;
  }
  async getObject(hash: string) {
    this.getObjectCalls.push(hash);
    const bytes = this.objects.get(hash);
    if (!bytes) throw new Error('remote object not found');
    return bytes.slice();
  }
  async putObjectIfAbsent(hash: string, bytes: Uint8Array) {
    if (this.objects.has(hash)) return 'present' as const;
    this.objects.set(hash, bytes.slice());
    return 'uploaded' as const;
  }
}

class MemoryBaselines implements SyncV2BaselineStore {
  profile: SyncV2ProfileState | null = null;
  workspaces = new Map<string, SyncV2BaselineRecord[]>();
  async loadProfile() { return this.profile; }
  async saveProfile(profile: SyncV2ProfileState) { this.profile = profile; }
  async loadWorkspace(workspaceId: string) { return this.workspaces.get(workspaceId) ?? []; }
  async saveWorkspace(workspaceId: string, records: SyncV2BaselineRecord[]) { this.workspaces.set(workspaceId, records); }
}

class MemoryConflicts implements SyncV2ConflictStore {
  async preserve() { return 'created' as const; }
  async hasUnresolved() { return false; }
}

function makeMemoryStorage() {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, value); },
    removeItem: (key: string) => { map.delete(key); },
    key: (index: number) => [...map.keys()][index] ?? null,
    get length() { return map.size; },
  };
}

test('SinglePendingRunner skips redundant background rerun with unchanged dirty epoch and runs when epoch advances', async () => {
  const runner = new SinglePendingRunner();
  let epoch = 10;
  let runs = 0;
  let releaseFirst!: () => void;

  const first = runner.request(async () => {
    runs += 1;
    await new Promise<void>(resolve => { releaseFirst = resolve; });
  }, { manual: false, getEpoch: () => epoch });

  // Duplicate background trigger arrives with identical dirty epoch -> must be dropped.
  const duplicate = runner.request(async () => {
    runs += 1;
  }, { manual: false, getEpoch: () => epoch });

  assert.equal(runner.hasPending, false, 'duplicate background trigger with unchanged epoch must not queue rerun');
  releaseFirst();
  await Promise.all([first, duplicate]);
  assert.equal(runs, 1);

  // When dirty epoch advances during an active run, the follow-up background rerun executes once.
  let releaseSecond!: () => void;
  const second = runner.request(async () => {
    runs += 1;
    await new Promise<void>(resolve => { releaseSecond = resolve; });
  }, { manual: false, getEpoch: () => epoch });

  epoch = 11;
  const followUp = runner.request(async () => {
    runs += 1;
  }, { manual: false, getEpoch: () => epoch });

  assert.equal(runner.hasPending, true, 'background trigger with newer dirty epoch must queue rerun');
  releaseSecond();
  await Promise.all([second, followUp]);
  assert.equal(runs, 3);
});

test('transferPolicyForMode keeps background concurrency bounded at 4 small / 1 large', () => {
  const bg = transferPolicyForMode(false);
  assert.equal(bg.smallConcurrency, 4);
  assert.equal(bg.largeConcurrency, 1);
  assert.equal(bg.minSmallConcurrency, 1);
  assert.equal(bg.minLargeConcurrency, 1);
});

test('isApplyingRemoteSync guard suppresses recordLocalChange re-dirtying with nested try/finally', async () => {
  const server = await createServer({
    configFile: false,
    server: { middlewareMode: true },
    resolve: { alias: { '@': path.resolve('src') } },
  });
  try {
    const { isApplyingRemoteSync, recordLocalChange, setApplyingRemoteSync } = await server.ssrLoadModule('/src/services/cloudsync/recordLocalChange.ts');
    assert.equal(isApplyingRemoteSync(), false);
    setApplyingRemoteSync(true);
    assert.equal(isApplyingRemoteSync(), true);
    setApplyingRemoteSync(true);
    assert.equal(isApplyingRemoteSync(), true);
    await assert.doesNotReject(() => recordLocalChange({
      entityType: 'notebookPage',
      entityId: 'page-remote',
      workspaceId: 'ws-1',
      operation: 'update',
      payload: { id: 'page-remote' },
    }));
    setApplyingRemoteSync(false);
    assert.equal(isApplyingRemoteSync(), true, 'nested guard must remain active until outermost exits');
    setApplyingRemoteSync(false);
    assert.equal(isApplyingRemoteSync(), false);
  } finally {
    await server.close();
  }
});

test('deviceSyncMode supports two-way conflict detection, upload-only push with snapshot, and download-only overwrite with snapshot', async () => {
  const wsId = 'ws-mode';
  const rootBytes = encode({ id: wsId, name: 'Mode WS', deletedAt: null });
  const rootHash = await sha256Bytes(rootBytes);
  const basePage = encode({ pageId: 'p1', workspaceId: wsId, notebookId: 'nb1', data: { text: 'base' }, version: 1 });
  const baseHash = await sha256Bytes(basePage);
  const localPage = encode({ pageId: 'p1', workspaceId: wsId, notebookId: 'nb1', data: { text: 'local-edit' }, version: 2 });
  const localHash = await sha256Bytes(localPage);
  const remotePage = encode({ pageId: 'p1', workspaceId: wsId, notebookId: 'nb1', data: { text: 'remote-edit' }, version: 3 });
  const remoteHash = await sha256Bytes(remotePage);
  const localOnlyPage = encode({ pageId: 'p-local-only', workspaceId: wsId, notebookId: 'nb1', data: { text: 'only-local' }, version: 1 });
  const remoteOnlyPage = encode({ pageId: 'p-remote-only', workspaceId: wsId, notebookId: 'nb1', data: { text: 'only-remote' }, version: 1 });
  const remoteOnlyHash = await sha256Bytes(remoteOnlyPage);

  const seed = async () => {
    const provider = new MemoryV2Provider();
    provider.profile = { format: 'panvas-sync-v2-profile', schemaVersion: 2, profileId: 'prof-1', accountIdentifier: 'acct-1' };
    provider.catalog = { format: 'panvas-sync-v2-catalog', schemaVersion: 2, revision: 1, workspaces: [{ workspaceId: wsId, manifestRevision: 2 }] };
    provider.objects.set(rootHash, rootBytes);
    provider.objects.set(baseHash, basePage);
    provider.objects.set(remoteHash, remotePage);
    provider.objects.set(remoteOnlyHash, remoteOnlyPage);
    provider.manifests.set(wsId, {
      format: 'panvas-sync-v2-manifest',
      schemaVersion: 2,
      workspaceId: wsId,
      revision: 2,
      records: [
        { kind: 'workspace', id: wsId, parentId: null, hash: rootHash, baseHash: null, tombstone: false },
        { kind: 'pageContent', id: 'p1', parentId: 'p1', hash: remoteHash, baseHash, tombstone: false },
        { kind: 'pageContent', id: 'p-remote-only', parentId: 'p-remote-only', hash: remoteOnlyHash, baseHash: null, tombstone: false },
      ],
    });
    const baselines = new MemoryBaselines();
    baselines.profile = { profileId: 'prof-1', accountIdentifier: 'acct-1' };
    baselines.workspaces.set(wsId, [
      { entityId: wsId, entityKind: 'workspace', baseHash: rootHash, localHash: rootHash, remoteHash: rootHash, remoteRevision: 1, tombstone: false },
      { entityId: 'p1', entityKind: 'pageContent', baseHash, localHash: baseHash, remoteHash: baseHash, remoteRevision: 1, tombstone: false },
    ]);
    const localEntities: ScannedSyncEntity[] = [
      { entityType: 'workspace', entityId: wsId, workspaceId: wsId, parentId: null, bytes: rootBytes, tombstone: false, deletedAt: null, ownership: 'current' },
      { entityType: 'pageContent', entityId: 'p1', workspaceId: wsId, parentId: 'p1', bytes: localPage, tombstone: false, deletedAt: null, ownership: 'current' },
      { entityType: 'pageContent', entityId: 'p-local-only', workspaceId: wsId, parentId: 'p-local-only', bytes: localOnlyPage, tombstone: false, deletedAt: null, ownership: 'current' },
    ];
    const downloadedIds: string[] = [];
    const snapshotReasons: Array<{ reason: CloudSyncRollbackSnapshotReason; mode: DeviceSyncMode }> = [];
    const source: SyncV2LocalSource = {
      async listWorkspaceIds() { return [wsId]; },
      async scanWorkspace() { return localEntities; },
    };
    const adapter: SyncV2LocalAdapter = {
      async applyRecord({ record }) { downloadedIds.push(record.id); },
      async applyWorkspace({ downloads }) {
        for (const d of downloads) downloadedIds.push(d.record.id);
        return { skipped: [] };
      },
    };
    return { provider, baselines, source, adapter, downloadedIds, snapshotReasons };
  };

  // 1. two-way detects simultaneous divergence as conflict.
  {
    const env = await seed();
    const res = await runCloudSyncV2({
      accountIdentifier: 'acct-1',
      provider: env.provider,
      source: env.source,
      adapter: env.adapter,
      baselines: env.baselines,
      conflictStore: new MemoryConflicts(),
      deviceMode: 'two-way',
      manual: true,
    });
    assert.equal(res.status, 'conflict');
    assert.equal(env.downloadedIds.length, 0);
  }

  // 2. upload-only pushes local edit + local-only record, saves pre-push snapshot, never overwrites local.
  {
    const env = await seed();
    const res = await runCloudSyncV2({
      accountIdentifier: 'acct-1',
      provider: env.provider,
      source: env.source,
      adapter: env.adapter,
      baselines: env.baselines,
      conflictStore: new MemoryConflicts(),
      deviceMode: 'upload-only',
      manual: true,
      onBeforeOverwriteLocal: async ({ reason, deviceMode }) => {
        env.snapshotReasons.push({ reason, mode: deviceMode });
      },
    });
    assert.equal(res.status, 'synced', `upload-only failed: ${res.diagnostic?.reason}`);
    assert.equal(env.downloadedIds.length, 0, 'upload-only must not overwrite local with remote downloads');
    assert.deepEqual(env.snapshotReasons, [{ reason: 'upload-only-push', mode: 'upload-only' }]);
    const manifest = env.provider.manifests.get(wsId)!;
    assert.equal(manifest.records.find(r => r.id === 'p1')?.hash, localHash, 'local edit must be pushed to remote');
    assert.ok(manifest.records.some(r => r.id === 'p-local-only'), 'local-only entity must be pushed');
    assert.ok(manifest.records.some(r => r.id === 'p-remote-only'), 'untouched remote-only entity must be preserved');
  }

  // 3. download-only applies remote cleanly with no conflict, saves pre-overwrite snapshot, never pushes local-only.
  {
    const env = await seed();
    const res = await runCloudSyncV2({
      accountIdentifier: 'acct-1',
      provider: env.provider,
      source: env.source,
      adapter: env.adapter,
      baselines: env.baselines,
      conflictStore: new MemoryConflicts(),
      deviceMode: 'download-only',
      manual: true,
      onBeforeOverwriteLocal: async ({ reason, deviceMode }) => {
        env.snapshotReasons.push({ reason, mode: deviceMode });
      },
    });
    assert.equal(res.status, 'synced', `download-only failed: ${res.diagnostic?.reason}`);
    assert.ok(env.downloadedIds.includes('p1'));
    assert.ok(env.downloadedIds.includes('p-remote-only'));
    assert.deepEqual(env.snapshotReasons, [{ reason: 'download-only-overwrite', mode: 'download-only' }]);
    const manifest = env.provider.manifests.get(wsId)!;
    assert.equal(manifest.records.find(r => r.id === 'p1')?.hash, remoteHash, 'remote record must stay authoritative');
    assert.ok(!manifest.records.some(r => r.id === 'p-local-only'), 'download-only must not upload local-only records');
  }
});

test('cloudSyncStore persists deviceSyncMode strictly in localStorage panvas.cloudSync.deviceMode', async () => {
  const prevStorage = (globalThis as any).localStorage;
  const storage = makeMemoryStorage();
  (globalThis as any).localStorage = storage;
  const server = await createServer({
    configFile: false,
    server: { middlewareMode: true },
    resolve: { alias: { '@': path.resolve('src') } },
  });
  try {
    const storeModule = await server.ssrLoadModule('/src/stores/cloudSyncStore.ts');
    const store = storeModule.useCloudSyncStore;
    assert.equal(store.getState().deviceSyncMode, 'two-way');
    store.getState().setDeviceSyncMode('download-only');
    assert.equal(store.getState().deviceSyncMode, 'download-only');
    assert.equal(storage.getItem('panvas.cloudSync.deviceMode'), 'download-only');
    store.getState().setDeviceSyncMode('upload-only');
    assert.equal(storage.getItem('panvas.cloudSync.deviceMode'), 'upload-only');
    store.getState().setAutoSync(false);
    assert.equal(storage.getItem('panvas.cloudSync.autoSync'), 'false');
    store.getState().setAutoSync(true);
    assert.equal(storage.getItem('panvas.cloudSync.autoSync'), 'true');
  } finally {
    await server.close();
    (globalThis as any).localStorage = prevStorage;
  }
});

test('rollbackSnapshotStore saves, lists newest-first, prunes to max 5, drops asset blobs, and restores via Electron adapter', async () => {
  await clearRollbackSnapshots();
  const prevWindow = (globalThis as any).window;
  try {
    for (let i = 1; i <= 7; i += 1) {
      await saveRollbackSnapshot({
        id: `snap-test-${i}`,
        createdAt: 1_000 + i * 100,
        reason: i % 2 === 0 ? 'download-only-overwrite' : 'sync-merge',
        deviceMode: i % 2 === 0 ? 'download-only' : 'two-way',
        workspaceIds: ['ws-snap'],
        workspaceNames: ['Snap WS'],
        records: [
          { workspaceId: 'ws-snap', kind: 'workspace', id: 'ws-snap', parentId: null, tombstone: false, payload: { id: 'ws-snap', name: `Snap ${i}` } },
          // Defensively ensure asset records are stripped.
          { workspaceId: 'ws-snap', kind: 'asset' as any, id: 'pdf-giant', parentId: 'ws-snap', tombstone: false, payload: new Uint8Array(1024) },
        ],
      });
    }

    const listed = await listRollbackSnapshots();
    assert.equal(listed.length, MAX_ROLLBACK_SNAPSHOTS, 'must retain at most 5 snapshots');
    assert.deepEqual(listed.map(item => item.id), ['snap-test-7', 'snap-test-6', 'snap-test-5', 'snap-test-4', 'snap-test-3']);
    assert.equal(listed[0].recordCount, 1, 'asset records must be stripped from rollback snapshots');

    const latest = await getRollbackSnapshot('snap-test-7');
    assert.ok(latest);
    const appliedCalls: Array<{ workspaceId: string; records: unknown[] }> = [];
    (globalThis as any).window = {
      panvas: {
        cloudsync: {
          applyRemoteRecords: async (workspaceId: string, records: unknown[]) => {
            appliedCalls.push({ workspaceId, records });
            return { success: true };
          },
        },
      },
    };
    const restored = await restoreRollbackSnapshotRecords(latest);
    assert.equal(restored, true);
    assert.equal(appliedCalls.length, 1);
    assert.equal(appliedCalls[0].workspaceId, 'ws-snap');
    assert.equal(appliedCalls[0].records.length, 1);

    await deleteRollbackSnapshot('snap-test-7');
    const afterDelete = await listRollbackSnapshots();
    assert.equal(afterDelete.length, 4);
    assert.equal(await getRollbackSnapshot('snap-test-7'), null);
  } finally {
    (globalThis as any).window = prevWindow;
    await clearRollbackSnapshots();
  }
});

test('LocalSyncPayloadSource browser metadata digest cache skips re-encoding unchanged entities and PDFs', async () => {
  const server = await createServer({
    configFile: false,
    server: { middlewareMode: true },
    resolve: { alias: { '@': path.resolve('src') } },
  });
  try {
    const { LocalSyncPayloadSource } = await server.ssrLoadModule('/src/services/cloudsync/payloadSource.ts');
    const pdfBytes = new Uint8Array(32 * 1024).fill(7);
    const snapshot = {
      workspaces: [{ id: 'ws-cache', name: 'Cache WS', isSystem: false, deletedAt: null, userId: null }],
      folders: [],
      notebooks: [{ id: 'nb-1', workspaceId: 'ws-cache', name: 'Notes', updatedAt: 1000, userId: null }],
      sections: [],
      pages: [{ id: 'pg-1', notebookId: 'nb-1', title: 'P1', updatedAt: 2000, userId: null }],
      contents: [{ pageId: 'pg-1', data: { text: 'hello' }, updatedAt: 2000, userId: null }],
      drawings: [],
      canvases: [],
      scenes: [],
      blocks: [],
      pdfs: [{ id: 'pdf-1', canvasFileId: 'pg-1', fileName: 'doc.pdf', createdAt: 3000, data: pdfBytes.buffer, userId: null }],
      media: [],
    };
    const source = new LocalSyncPayloadSource(async () => snapshot);

    // First scan encodes and computes precomputedHash.
    const first = await source.scanWorkspace('ws-cache');
    const firstContent = first.find((e: ScannedSyncEntity) => e.entityType === 'pageContent')!;
    const firstPdf = first.find((e: ScannedSyncEntity) => e.entityType === 'asset' && e.entityId === 'pdf-1')!;
    assert.ok(firstContent.precomputedHash);
    assert.ok(firstContent.bytes instanceof Uint8Array);
    assert.ok(firstPdf.precomputedHash);

    // Second scan hits metadata digest cache: returns precomputedHash with bytes: null (no re-encode / re-SHA-256).
    const second = await source.scanWorkspace('ws-cache');
    const secondContent = second.find((e: ScannedSyncEntity) => e.entityType === 'pageContent')!;
    const secondPdf = second.find((e: ScannedSyncEntity) => e.entityType === 'asset' && e.entityId === 'pdf-1')!;
    assert.equal(secondContent.precomputedHash, firstContent.precomputedHash);
    assert.equal(secondContent.bytes, null, 'unchanged browser entity should hit digest cache without re-encoding');
    assert.equal(secondPdf.precomputedHash, firstPdf.precomputedHash);
    assert.equal(secondPdf.bytes, null, 'unchanged browser PDF should hit digest cache without re-encoding');
    assert.ok(await secondPdf.loadBytes?.(), 'lazy loadBytes must still materialize bytes on demand');

    // Mutating updatedAt invalidates the cache entry and produces a new hash.
    snapshot.contents[0] = { ...snapshot.contents[0], data: { text: 'updated' }, updatedAt: 2001 };
    const third = await source.scanWorkspace('ws-cache');
    const thirdContent = third.find((e: ScannedSyncEntity) => e.entityType === 'pageContent')!;
    assert.notEqual(thirdContent.precomputedHash, firstContent.precomputedHash);
    assert.ok(thirdContent.bytes instanceof Uint8Array);
  } finally {
    await server.close();
  }
});

test('browserGoogleAuth survives same-session reload via sessionStorage while keeping localStorage strictly token-free', async () => {
  const prevLocal = (globalThis as any).localStorage;
  const prevSession = (globalThis as any).sessionStorage;
  const prevGoogle = (globalThis as any).google;
  const prevFetch = globalThis.fetch;
  const prevWindow = (globalThis as any).window;
  const local = makeMemoryStorage();
  const session = makeMemoryStorage();
  try {
    (globalThis as any).localStorage = local;
    (globalThis as any).sessionStorage = session;
    (globalThis as any).window = {};
    (globalThis as any).google = {
      accounts: {
        oauth2: {
          initTokenClient: (config: any) => ({
            requestAccessToken: () => {
              config.callback({ access_token: 'session-only-token', expires_in: 3600 });
            },
          }),
        },
      },
    };
    globalThis.fetch = (async () => new Response(JSON.stringify({
      user: { permissionId: 'acct-session', emailAddress: 'u@example.com', displayName: 'User' },
    }), { status: 200 })) as typeof fetch;

    await connectBrowserGoogle();
    assert.equal(hasBrowserGoogleToken(), true);
    assert.equal(await getBrowserGoogleToken(), 'session-only-token');
    assert.doesNotMatch(JSON.stringify([...local.map.entries()]), /session-only-token/, 'localStorage must remain strictly token-free');
    assert.match(JSON.stringify([...session.map.entries()]), /session-only-token/, 'sessionStorage should cache short-lived token');

    // Clear sessionStorage only -> localStorage-only cold reload yields hasBrowserGoogleToken() === false.
    await disconnectBrowserGoogle();
    assert.equal(hasBrowserGoogleToken(), false);
    assert.equal(session.length, 0);
    local.setItem('panvas_browser_google_connection', JSON.stringify({
      provider: 'googledrive',
      accountIdentifier: 'acct-session',
      email: 'u@example.com',
      connectedAt: Date.now(),
    }));
    assert.ok(getBrowserGoogleConnection());
    assert.equal(hasBrowserGoogleToken(), false, 'localStorage alone must never grant a browser token');

    // Restoring matching valid token in sessionStorage hydrates cleanly across reload.
    session.setItem('panvas_browser_google_session_token', JSON.stringify({
      accessToken: 'reloaded-token',
      expiresAt: Date.now() + 60_000,
      connection: { provider: 'googledrive', accountIdentifier: 'acct-session', connectedAt: Date.now() },
    }));
    assert.equal(hasBrowserGoogleToken(), true);
    assert.equal(await getBrowserGoogleToken(), 'reloaded-token');
    await disconnectBrowserGoogle();
  } finally {
    (globalThis as any).localStorage = prevLocal;
    (globalThis as any).sessionStorage = prevSession;
    (globalThis as any).google = prevGoogle;
    globalThis.fetch = prevFetch;
    (globalThis as any).window = prevWindow;
  }
});

test('engine writes catalog.json once across multiple workspaces, preserves root integrity checks, and emits monotonic single-pass progress', async () => {
  const provider = new MemoryV2Provider();
  const baselines = new MemoryBaselines();
  const conflicts = new MemoryConflicts();
  const progressMessages: string[] = [];

  const wsA = encode({ id: 'ws-a', name: 'Workspace A', deletedAt: null });
  const wsB = encode({ id: 'ws-b', name: 'Workspace B', deletedAt: null });
  const wsAHash = await sha256Bytes(wsA);
  const wsBHash = await sha256Bytes(wsB);

  // First sync publishes both workspaces and writes catalog.json EXACTLY ONCE.
  const result1 = await runCloudSyncV2({
    accountIdentifier: 'acct-single-pass',
    provider,
    source: {
      async listWorkspaceIds() { return ['ws-a', 'ws-b']; },
      async scanWorkspace(id) {
        const bytes = id === 'ws-a' ? wsA : wsB;
        return [{ entityType: 'workspace', entityId: id, workspaceId: id, parentId: null, bytes, tombstone: false, deletedAt: null, ownership: 'current' }];
      },
    },
    adapter: { async applyRecord() {}, async applyWorkspace() { return { skipped: [] }; } },
    baselines,
    conflictStore: conflicts,
    manual: false,
    onProgress: msg => progressMessages.push(msg),
  });

  assert.equal(result1.status, 'synced');
  assert.equal(provider.catalogWrites, 1, 'catalog.json must be written strictly ONCE per sync cycle');
  assert.equal(progressMessages[0], 'Checking cloud…');
  assert.ok(progressMessages.includes('Finalizing sync…'));
  assert.ok(progressMessages.every(m => !m.startsWith('Syncing workspace ')), 'must not emit redundant per-workspace counter resets');

  // Second sync still verifies remote root integrity via provider.getObject (which uses fresh-metadata read caching in Drive).
  provider.getObjectCalls.length = 0;
  provider.catalogWrites = 0;
  const result2 = await runCloudSyncV2({
    accountIdentifier: 'acct-single-pass',
    provider,
    source: {
      async listWorkspaceIds() { return ['ws-a', 'ws-b']; },
      async scanWorkspace(id) {
        const bytes = id === 'ws-a' ? wsA : wsB;
        return [{ entityType: 'workspace', entityId: id, workspaceId: id, parentId: null, bytes, tombstone: false, deletedAt: null, ownership: 'current' }];
      },
    },
    adapter: { async applyRecord() {}, async applyWorkspace() { return { skipped: [] }; } },
    baselines,
    conflictStore: conflicts,
    manual: false,
  });

  assert.equal(result2.status, 'synced');
  assert.equal(provider.catalogWrites, 0, 'no-op second sync must not rewrite catalog.json');
  assert.ok(provider.getObjectCalls.includes(wsAHash), 'remote root ws-a must remain integrity-checked via provider cache');
  assert.ok(provider.getObjectCalls.includes(wsBHash), 'remote root ws-b must remain integrity-checked via provider cache');
});

test('LocalStorageSyncV2BaselineStore persists and clears cleanWorkspaceRevisions', async () => {
  const storage = makeMemoryStorage();
  const store = new LocalStorageSyncV2BaselineStore(storage as any, null);
  await store.saveCleanWorkspaceRevisions('acct-1', { 'ws-a': 3, 'ws-b': 7 });
  assert.deepEqual(await store.loadCleanWorkspaceRevisions('acct-1'), { 'ws-a': 3, 'ws-b': 7 });
  assert.deepEqual(await store.loadCleanWorkspaceRevisions('acct-2'), {});
  await store.clear();
  assert.deepEqual(await store.loadCleanWorkspaceRevisions('acct-1'), {});
});
