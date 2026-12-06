import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  isValidNotebookCoverTemplateId,
  isValidPageTemplate,
  requireName,
  requireNotebookCover,
  requirePagePropertyPatch,
} from '../electron/ipc/domain-validation.ts';
import {
  BackgroundSyncPreemptedError,
  createSyncTimeSlicer,
  resetDrawingActivityForTests,
  setDrawingGestureActive,
  waitUntilUserIdle,
} from '../src/services/cloudsync/drawingActivity.ts';
import { SinglePendingRunner } from '../src/services/cloudsync/v2/singlePendingRunner.ts';
import { runCloudSyncV2 } from '../src/services/cloudsync/v2/engine.ts';
import { copyWorkspaceGraph } from '../src/services/cloudsync/v2/workspaceCopy.ts';
import { canonicalizeJson, canonicalizeJsonAsync, sha256Bytes } from '../src/services/cloudsync/hash.ts';
import { GoogleDriveApiError, GoogleDriveSyncProvider, RESUMABLE_CHUNK_GRANULARITY, type DriveTransferActivity } from '../src/services/cloudsync/googleDriveProvider.ts';
import { GoogleDriveSyncV2Provider } from '../src/services/cloudsync/v2/googleDriveV2Provider.ts';
import { AdaptiveConcurrencyController, runDualLaneAdaptive, transferPolicyForMode } from '../src/services/cloudsync/v2/transferScheduler.ts';
import { FakeCloudDrive } from './helpers/fakeCloudDrive.ts';
import { CloudOperationError, logCloudDiagnostic, presentCloudError } from '../src/services/cloudsync/errors.ts';
import { refreshBrowserGoogleToken } from '../src/services/cloudsync/browserGoogleAuth.ts';
import { summarizeCloudFailure } from '../src/services/cloudsync/errorSummary.ts';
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

const encode = (value: unknown) => new TextEncoder().encode(canonicalizeJson(value));

class MemoryV2Provider implements SyncV2Provider {
  profile: SyncV2Profile | null = null;
  catalog: SyncV2Catalog | null = null;
  manifests = new Map<string, SyncV2Manifest>();
  objects = new Map<string, Uint8Array>();
  etagSeq = 0;

  async readProfile() { return { value: this.profile ? structuredClone(this.profile) : null, etag: this.profile ? 'p1' : null }; }
  async writeProfile(value: SyncV2Profile) { this.profile = structuredClone(value); return { etag: `p-${++this.etagSeq}` }; }
  async readCatalog() { return { value: this.catalog ? structuredClone(this.catalog) : null, etag: this.catalog ? 'c1' : null }; }
  async writeCatalog(value: SyncV2Catalog) { this.catalog = structuredClone(value); return { etag: `c-${++this.etagSeq}` }; }
  async readManifest(workspaceId: string) {
    const manifest = this.manifests.get(workspaceId) ?? null;
    return { value: manifest ? structuredClone(manifest) : null, etag: manifest ? `m-${workspaceId}` : null };
  }
  async writeManifest(workspaceId: string, value: SyncV2Manifest) {
    this.manifests.set(workspaceId, structuredClone(value));
    return { etag: `m-${workspaceId}-${++this.etagSeq}` };
  }
  async getObjectMetadata(hash: string) {
    const bytes = this.objects.get(hash);
    return bytes ? { size: bytes.byteLength } : null;
  }
  async getObject(hash: string) {
    const bytes = this.objects.get(hash);
    if (!bytes) throw new Error('missing object');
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

test('Electron IPC notebook cover validation accepts Core Classic + Pro slug IDs and rejects unsafe inputs', async () => {
  const validSlugs = [
    'linen',
    'leather',
    'midnight',
    'sage',
    'plum',
    'sand',
    'stationery-enclosed-graphite',
    'stationery-enclosed-terracotta',
    'stationery-kraft-band',
    'stationery-botanical-mist',
    'ascii-crane',
    'mosaic-terrazzo',
    'halftone-sunburst',
    'cyber-matrix_01',
    'subject-physics',
    'a'.repeat(64),
  ];
  for (const id of validSlugs) {
    assert.equal(isValidNotebookCoverTemplateId(id), true, `expected valid slug: ${id}`);
    assert.doesNotThrow(() => requireNotebookCover({ kind: 'template', id }));
  }

  const invalidSlugs = [
    '',
    '../evil',
    'foo/bar',
    'foo\\bar',
    'has space',
    'UPPERCASE',
    'a'.repeat(65),
    'bad\u0000char',
    'bad\nline',
    '-leading-dash',
    '_leading_underscore',
    'colon:id',
    'pipe|id',
    'question?id',
    '.',
    '..',
  ];
  for (const id of invalidSlugs) {
    assert.equal(isValidNotebookCoverTemplateId(id), false, `expected invalid slug: ${JSON.stringify(id)}`);
    assert.throws(() => requireNotebookCover({ kind: 'template', id }), /Invalid notebook cover template/);
  }

  assert.throws(
    () => requireNotebookCover({ kind: 'template', id: 'ascii-crane', extra: 'nope' }),
    /Invalid notebook cover template/,
  );

  assert.doesNotThrow(() => requireNotebookCover({
    kind: 'image',
    dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
    position: '50% 50%',
  }));

  const handlersSrc = await readFile(new URL('../electron/ipc/domain-handlers.ts', import.meta.url), 'utf8');
  assert.ok(handlersSrc.includes('requireNotebookCover(args[3])'), 'notebook:create must validate optional cover');
  assert.ok(handlersSrc.includes('if (key === \'cover\') requireNotebookCover(value)'), 'notebook:update must validate cover');
  assert.equal(/Panvas-AI|@panvas\/ai-module|ascii-crane/.test(handlersSrc), false, 'OSS handlers must not hardcode Pro cover IDs');
});

test('Electron IPC PAGE_TEMPLATES accepts all built-in templates and custom:<id> templates', async () => {
  const handlersSrc = await readFile(new URL('../electron/ipc/domain-handlers.ts', import.meta.url), 'utf8');
  const match = handlersSrc.match(/const PAGE_TEMPLATES = new Set\(\[([\s\S]*?)\]\)/);
  assert.ok(match, 'PAGE_TEMPLATES set must remain present in domain-handlers.ts');
  const accepted = new Set([...match[1].matchAll(/'([^']+)'/g)].map(m => m[1]));

  const expectedBuiltins = [
    'Blank', 'Ruled', 'Narrow ruled', 'Wide ruled', 'Large ruled with margin', 'Double margin ruled',
    'Legal', 'Single column', 'Single column mix', 'Two column', 'Two column left', 'Two column right', 'Three column',
    'Small grid', 'Large grid', 'Dotted', 'Engineering',
    'Cornell', 'Lecture Notes', 'Assignment', 'Checklist', 'To-do', 'Daily planner',
    'Weekly planner', 'Weekly planner A', 'Weekly planner B',
    'Monthly planner', 'Monthly planner B', 'Monthly planner C', 'Accounting',
    'Journal', 'Music', 'Guitar tablature', 'Guitar score', 'Calendar',
  ];
  for (const tpl of expectedBuiltins) {
    assert.equal(isValidPageTemplate(tpl, accepted), true, `missing built-in template: ${tpl}`);
    assert.doesNotThrow(() => requirePagePropertyPatch({ template: tpl }, 'page overrides', accepted));
  }

  assert.equal(isValidPageTemplate('custom:tpl-user_01', accepted), true);
  assert.doesNotThrow(() => requirePagePropertyPatch({ template: 'custom:tpl-user_01' }, 'page overrides', accepted));
  assert.throws(() => requirePagePropertyPatch({ template: 'custom:../evil' }, 'page overrides', accepted), /Invalid template/);
  assert.throws(() => requirePagePropertyPatch({ template: 'NonExistentTemplate' }, 'page overrides', accepted), /Invalid template/);
});

test('Cloud Sync V2 converges cleanly with tombstoned remote workspaces and unpushed local trashed workspaces', async () => {
  const provider = new MemoryV2Provider();
  const baselines = new MemoryBaselines();
  const conflicts = new MemoryConflicts();

  const liveWsBytes = encode({ id: 'ws-live', name: 'Live Workspace', isSystem: false, deletedAt: null });
  const liveWsHash = await sha256Bytes(liveWsBytes);
  provider.objects.set(liveWsHash, liveWsBytes);
  provider.profile = {
    format: 'panvas-sync-v2-profile',
    schemaVersion: 2,
    profileId: 'prof-1',
    accountIdentifier: 'acct-1',
  };
  provider.catalog = {
    format: 'panvas-sync-v2-catalog',
    schemaVersion: 2,
    revision: 2,
    workspaces: [
      { workspaceId: 'ws-live', manifestRevision: 1 },
      { workspaceId: 'ws-deleted-remote', manifestRevision: 2 },
    ],
  };
  provider.manifests.set('ws-live', {
    format: 'panvas-sync-v2-manifest',
    schemaVersion: 2,
    workspaceId: 'ws-live',
    revision: 1,
    records: [{ kind: 'workspace', id: 'ws-live', parentId: null, hash: liveWsHash, baseHash: null, tombstone: false }],
  });
  provider.manifests.set('ws-deleted-remote', {
    format: 'panvas-sync-v2-manifest',
    schemaVersion: 2,
    workspaceId: 'ws-deleted-remote',
    revision: 2,
    records: [{ kind: 'workspace', id: 'ws-deleted-remote', parentId: null, hash: null, baseHash: 'a'.repeat(64), tombstone: true }],
  });

  const localWorkspaces = new Map<string, ScannedSyncEntity[]>([
    ['ws-live', [{ entityType: 'workspace', entityId: 'ws-live', workspaceId: 'ws-live', parentId: null, bytes: liveWsBytes, tombstone: false, deletedAt: null, ownership: 'current' }]],
    ['ws-local-trash-never-pushed', [{ entityType: 'workspace', entityId: 'ws-local-trash-never-pushed', workspaceId: 'ws-local-trash-never-pushed', parentId: null, bytes: null, tombstone: true, deletedAt: 1000, ownership: 'current' }]],
  ]);

  const source: SyncV2LocalSource = {
    async listWorkspaceIds() { return [...localWorkspaces.keys()]; },
    async scanWorkspace(id) { return localWorkspaces.get(id) ?? []; },
  };
  const adapter: SyncV2LocalAdapter = {
    async applyRecord() {},
    async applyWorkspace() { return { skipped: [] }; },
  };

  const result = await runCloudSyncV2({
    accountIdentifier: 'acct-1',
    provider,
    source,
    adapter,
    baselines,
    conflictStore: conflicts,
    environment: 'desktop',
    manual: true,
  });

  assert.equal(result.status, 'synced', `expected synced, got ${result.status} (${result.diagnostic?.reason})`);
});

test('Cloud Sync V2 repairs unowned-recovery browser ownership stamps matching remote so Web Pro sign-in converges', async () => {
  const provider = new MemoryV2Provider();
  const baselines = new MemoryBaselines();
  const conflicts = new MemoryConflicts();

  const wsBytes = encode({ id: 'ws-pro', name: 'My Workspace', isSystem: false, deletedAt: null, userId: null });
  const wsHash = await sha256Bytes(wsBytes);
  provider.objects.set(wsHash, wsBytes);
  provider.profile = {
    format: 'panvas-sync-v2-profile',
    schemaVersion: 2,
    profileId: 'prof-web',
    accountIdentifier: 'acct-web',
  };
  provider.catalog = {
    format: 'panvas-sync-v2-catalog',
    schemaVersion: 2,
    revision: 1,
    workspaces: [{ workspaceId: 'ws-pro', manifestRevision: 1 }],
  };
  provider.manifests.set('ws-pro', {
    format: 'panvas-sync-v2-manifest',
    schemaVersion: 2,
    workspaceId: 'ws-pro',
    revision: 1,
    records: [{ kind: 'workspace', id: 'ws-pro', parentId: null, hash: wsHash, baseHash: null, tombstone: false }],
  });

  let stampedToCurrentUser = false;
  let sawOwnershipRepairFlag = false;
  const source: SyncV2LocalSource = {
    async listWorkspaceIds() { return stampedToCurrentUser ? ['ws-pro'] : []; },
    async scanWorkspace() { return []; },
    async scanWorkspaceSnapshot() {
      const entity: ScannedSyncEntity = {
        entityType: 'workspace',
        entityId: 'ws-pro',
        workspaceId: 'ws-pro',
        parentId: null,
        bytes: wsBytes,
        tombstone: false,
        deletedAt: null,
        ownership: stampedToCurrentUser ? 'current' : 'unowned-recovery',
      };
      return {
        owned: stampedToCurrentUser ? [entity] : [],
        all: [entity],
      };
    },
    async scanFreshWorkspace() {
      return [{
        entityType: 'workspace',
        entityId: 'ws-pro',
        workspaceId: 'ws-pro',
        parentId: null,
        bytes: wsBytes,
        tombstone: false,
        deletedAt: null,
        ownership: 'current',
      }];
    },
  };
  const adapter: SyncV2LocalAdapter = {
    async applyRecord() {},
    async applyWorkspace(input) {
      sawOwnershipRepairFlag = Boolean(input.allowStaleOwnershipRepair);
      if (input.downloads.some(d => d.record.kind === 'workspace' && d.record.id === 'ws-pro')) {
        stampedToCurrentUser = true;
      }
      return { skipped: [] };
    },
  };

  const result = await runCloudSyncV2({
    accountIdentifier: 'acct-web',
    provider,
    source,
    adapter,
    baselines,
    conflictStore: conflicts,
    environment: 'web',
    manual: true,
  });

  assert.equal(result.status, 'synced', `expected synced, got ${result.status} (${result.diagnostic?.reason})`);
  assert.equal(sawOwnershipRepairFlag, true, 'must allow stale ownership repair for verified remote match');
  assert.equal(stampedToCurrentUser, true, 'local Dexie row must be re-stamped to active Pro user');
});

test('waitUntilUserIdle and createSyncTimeSlicer do not abort during commit phase when signal was preempted', async () => {
  resetDrawingActivityForTests();
  const owner = {};
  try {
    const controller = new AbortController();
    controller.abort(new BackgroundSyncPreemptedError());

    setDrawingGestureActive(owner, true, Date.now());
    const slicer = createSyncTimeSlicer({
      budgetMs: 3,
      pauseOnInteraction: true,
      signal: controller.signal,
      shouldPreempt: () => false,
    });

    setTimeout(() => {
      setDrawingGestureActive(owner, false, Date.now() - 5_000);
    }, 30);

    await assert.doesNotReject(async () => {
      await slicer.checkpoint();
    }, 'commit-phase checkpoint must wait for idle instead of throwing BackgroundSyncPreemptedError');

    await assert.doesNotReject(async () => {
      await waitUntilUserIdle(controller.signal, { ignorePreemption: true });
    });
  } finally {
    setDrawingGestureActive(owner, false, 0);
    resetDrawingActivityForTests();
  }
});

test('SinglePendingRunner upgrades pending rerun to manual and preserves it across background cancellation', async () => {
  const runner = new SinglePendingRunner();
  const executed: string[] = [];
  let releaseFirst!: () => void;

  const first = runner.request(async () => {
    executed.push('background-1');
    await new Promise<void>(resolve => { releaseFirst = resolve; });
  }, { manual: false });

  while (!releaseFirst) await new Promise(resolve => setTimeout(resolve, 0));

  const manualReq = runner.request(async () => {
    executed.push('manual-sync-now');
  }, { manual: true });

  // A subsequent background request must not downgrade or overwrite the manual rerun.
  const bgReq = runner.request(async () => {
    executed.push('background-2-ignored');
  }, { manual: false });

  // Interaction preemption cancels background reruns but must preserve manual "Sync now".
  runner.cancelPending({ preserveManual: true });
  assert.equal(runner.hasPending, true);
  assert.equal(runner.hasPendingManual, true);

  releaseFirst();
  await Promise.all([first, manualReq, bgReq]);

  assert.deepEqual(executed, ['background-1', 'manual-sync-now']);
});

test('copyWorkspaceGraph resolves lazily loaded Electron entities without local-payload-unavailable', async () => {
  const rootBytes = encode({ id: 'ws-lazy', name: 'Lazy Workspace', deletedAt: null });
  const pageBytes = encode({ pageId: 'page-1', workspaceId: 'ws-lazy', notebookId: 'nb-1', data: { objects: [] }, version: 1 });
  const pageHash = await sha256Bytes(pageBytes);

  const entities: ScannedSyncEntity[] = [
    { entityType: 'workspace', entityId: 'ws-lazy', workspaceId: 'ws-lazy', parentId: null, bytes: rootBytes, tombstone: false, deletedAt: null },
    {
      entityType: 'pageDrawing',
      entityId: 'page-1',
      workspaceId: 'ws-lazy',
      parentId: 'page-1',
      bytes: null,
      precomputedHash: pageHash,
      loadBytes: async () => pageBytes,
      tombstone: false,
      deletedAt: null,
    },
  ];

  const copy = await copyWorkspaceGraph('profile-1', 'ws-lazy', entities);
  assert.equal(copy.entities.length, 2);
  assert.ok(copy.entities.every(item => item.bytes instanceof Uint8Array));
});

test('canonicalizeJson and canonicalizeJsonAsync handle non-finite stroke point values safely', async () => {
  const badPoint = { x: Number.NaN, y: 10, pressure: Number.POSITIVE_INFINITY };
  const syncOut = canonicalizeJson(badPoint);
  const asyncOut = await canonicalizeJsonAsync(badPoint, createSyncTimeSlicer({ pauseOnInteraction: false }));
  assert.equal(syncOut, asyncOut);
  assert.deepEqual(JSON.parse(syncOut), { pressure: null, x: null, y: 10 });
});

test('requireName rejects unsafe characters and accepts sanitized titles', () => {
  assert.doesNotThrow(() => requireName('Topic 2 - Test - Q1', 'page title'));
  assert.throws(() => requireName('Topic 2: Test | Q1?', 'page title'), /Invalid page title/);
  assert.throws(() => requireName('', 'page title'), /Invalid page title/);
  assert.throws(() => requireName('.', 'page title'), /Invalid page title/);
  assert.throws(() => requireName('..', 'page title'), /Invalid page title/);
  assert.throws(() => requireName('A'.repeat(161), 'page title'), /Invalid page title/);
});

test('Cloud Sync V2 reports activity across multi-workspace transfers so inactivity watchdog survives active syncs', async () => {
  const provider = new MemoryV2Provider();
  const baselines = new MemoryBaselines();
  const conflicts = new MemoryConflicts();

  const wsA = encode({ id: 'ws-a', name: 'Workspace A', isSystem: false, deletedAt: null });
  const wsB = encode({ id: 'ws-b', name: 'Workspace B', isSystem: false, deletedAt: null });
  const localWorkspaces = new Map<string, ScannedSyncEntity[]>([
    ['ws-a', [{ entityType: 'workspace', entityId: 'ws-a', workspaceId: 'ws-a', parentId: null, bytes: wsA, tombstone: false, deletedAt: null, ownership: 'current' }]],
    ['ws-b', [{ entityType: 'workspace', entityId: 'ws-b', workspaceId: 'ws-b', parentId: null, bytes: wsB, tombstone: false, deletedAt: null, ownership: 'current' }]],
  ]);

  const slowProvider: SyncV2Provider = {
    readProfile: () => provider.readProfile(),
    writeProfile: (v, e) => provider.writeProfile(v, e),
    readCatalog: () => provider.readCatalog(),
    writeCatalog: (v, e) => provider.writeCatalog(v, e),
    readManifest: async id => { await new Promise(r => setTimeout(r, 25)); return provider.readManifest(id); },
    writeManifest: async (id, v, e) => { await new Promise(r => setTimeout(r, 25)); return provider.writeManifest(id, v, e); },
    getObjectMetadata: h => provider.getObjectMetadata(h),
    getObject: h => provider.getObject(h),
    putObjectIfAbsent: async (h, b) => { await new Promise(r => setTimeout(r, 25)); return provider.putObjectIfAbsent(h, b); },
  };

  // Inactivity watchdog at 90ms would abort a >150ms total sync if it were fixed wall-clock,
  // but must succeed when reset on each onActivity heartbeat.
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let activityTicks = 0;
  const arm = () => {
    activityTicks += 1;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      controller.abort(new CloudOperationError('sync', { stage: 'sync-v2', reason: 'sync-watchdog-timeout', retryable: true }));
    }, 90);
  };
  arm();
  try {
    const result = await runCloudSyncV2({
      accountIdentifier: 'acct-watchdog',
      provider: slowProvider,
      source: {
        async listWorkspaceIds() { return [...localWorkspaces.keys()]; },
        async scanWorkspace(id) { return localWorkspaces.get(id) ?? []; },
      },
      adapter: { async applyRecord() {}, async applyWorkspace() { return { skipped: [] }; } },
      baselines,
      conflictStore: conflicts,
      environment: 'desktop',
      manual: true,
      signal: controller.signal,
      onActivity: arm,
    });
    assert.equal(result.status, 'synced', `expected synced, got ${result.status} (${result.diagnostic?.reason})`);
    assert.ok(activityTicks >= 6, `expected multiple activity heartbeats, saw ${activityTicks}`);
  } finally {
    if (timer) clearTimeout(timer);
  }
});

test('Cloud Sync V2 isolates unavailable local workspaces without aborting healthy workspaces', async () => {
  const provider = new MemoryV2Provider();
  const baselines = new MemoryBaselines();
  const conflicts = new MemoryConflicts();

  const healthyBytes = encode({ id: 'ws-healthy', name: 'Healthy', isSystem: false, deletedAt: null });
  const localWorkspaces = new Map<string, ScannedSyncEntity[]>([
    ['ws-healthy', [{ entityType: 'workspace', entityId: 'ws-healthy', workspaceId: 'ws-healthy', parentId: null, bytes: healthyBytes, tombstone: false, deletedAt: null, ownership: 'current' }]],
    ['ws-gone', []],
  ]);

  const result = await runCloudSyncV2({
    accountIdentifier: 'acct-isolate',
    provider,
    source: {
      async listWorkspaceIds() { return ['ws-gone', 'ws-healthy']; },
      async scanWorkspace(id) { return localWorkspaces.get(id) ?? []; },
    },
    adapter: { async applyRecord() {}, async applyWorkspace() { return { skipped: [] }; } },
    baselines,
    conflictStore: conflicts,
    environment: 'desktop',
    manual: true,
  });

  assert.equal(result.status, 'synced-review', 'unavailable local workspace must quarantine without aborting healthy workspaces');
  const healthyOutcome = result.workspaceOutcomes.find(o => o.workspaceId === 'ws-healthy');
  const goneOutcome = result.workspaceOutcomes.find(o => o.workspaceId === 'ws-gone');
  assert.equal(healthyOutcome?.status, 'synced');
  assert.equal(goneOutcome?.classification, 'ambiguous');
  assert.equal(goneOutcome?.diagnostic?.reason, 'local-workspace-unavailable');
});

test('GoogleDriveSyncProvider V2 getObject skips redundant metadata round-trip after getMetadataBatch and recovers on 404', async () => {
  const hash = 'a'.repeat(64);
  const payload = new TextEncoder().encode('{"ok":true}');
  const calls: string[] = [];
  let failFirstMedia404 = false;
  let currentFileId = 'file-v1';

  const fetchFn: typeof fetch = async (input) => {
    const url = String(input);
    const q = new URL(url).searchParams.get('q') ?? '';
    calls.push(url);
    if (q.includes("name = 'Panvas'")) return new Response(JSON.stringify({ files: [{ id: 'root-panvas', name: 'Panvas' }] }), { status: 200 });
    if (q.includes("name = 'sync-v2'")) return new Response(JSON.stringify({ files: [{ id: 'root-v2', name: 'sync-v2' }] }), { status: 200 });
    if (q.includes("name = 'objects'")) return new Response(JSON.stringify({ files: [{ id: 'dir-objects', name: 'objects' }] }), { status: 200 });
    if (q.includes("name = 'workspaces'")) return new Response(JSON.stringify({ files: [{ id: 'dir-workspaces', name: 'workspaces' }] }), { status: 200 });
    if (q.includes(`name = '${hash}'`)) {
      return new Response(JSON.stringify({
        files: [{ id: currentFileId, name: hash, size: String(payload.byteLength), md5Checksum: 'm1', version: '1', modifiedTime: '2026-12-06T00:00:00Z' }],
      }), { status: 200 });
    }
    if (url.includes('/files/file-v1?alt=media')) {
      if (failFirstMedia404) {
        failFirstMedia404 = false;
        currentFileId = 'file-v2';
        return new Response('Not Found', { status: 404 });
      }
      return new Response(payload, { status: 200 });
    }
    if (url.includes('/files/file-v2?alt=media')) {
      return new Response(payload, { status: 200 });
    }
    if (url.includes('/files/file-v1?fields=')) {
      return new Response('Not Found', { status: 404 });
    }
    throw new Error(`Unexpected fetch URL: ${url}`);
  };

  const drive = new GoogleDriveSyncProvider({
    remoteNamespace: 'sync-v2',
    tokenProvider: async () => 'test-token',
    fetchFn,
  });

  const batch = await drive.getMetadataBatch([hash]);
  assert.equal(batch.length, 1);
  const callsAfterBatch = calls.length;

  // Freshly validated by getMetadataBatch: getObject must issue ONLY the alt=media download (no extra /files/<id>?fields= call).
  const bytes1 = await drive.getObject('v2', hash);
  assert.deepEqual(bytes1, payload);
  const downloadCalls = calls.slice(callsAfterBatch);
  assert.equal(downloadCalls.length, 1, `expected 1 download call without extra metadata GET, saw ${JSON.stringify(downloadCalls)}`);
  assert.match(downloadCalls[0], /\?alt=media/);

  // Simulate stale cached ID returning 404: provider must invalidate, re-resolve, and fetch file-v2 cleanly.
  drive.clearCaches();
  await drive.getMetadataBatch([hash]);
  failFirstMedia404 = true;
  const bytes2 = await drive.getObject('v2', hash);
  assert.deepEqual(bytes2, payload);
});

test('Cloud Sync diagnostics map 403 quota/rate/auth errors, always console.warn in Electron, and redact Details summary', () => {
  const quotaErr = presentCloudError(new GoogleDriveApiError({
    stage: 'object-upload',
    status: 403,
    reason: 'storageQuotaExceeded',
    message: 'The user has exceeded their Drive storage quota.',
  }));
  assert.equal(quotaErr.status, 'error');
  assert.match(quotaErr.message, /Google Drive storage is full/);

  const rateErr = presentCloudError(new GoogleDriveApiError({
    stage: 'object-download',
    status: 403,
    reason: 'userRateLimitExceeded',
    message: 'User rate limit exceeded.',
  }));
  assert.equal(rateErr.status, 'rate-limited');

  const authErr = presentCloudError(new GoogleDriveApiError({
    stage: 'object-download',
    status: 403,
    reason: 'appNotAuthorizedToFile',
    message: 'App not authorized.',
  }));
  assert.equal(authErr.status, 'auth-expired');

  // summarizeCloudFailure shows sanitized code/stage/status on error and stays hidden on conflict/synced-review/synced.
  const errSummary = summarizeCloudFailure('error', {
    stage: 'sync-v2',
    reason: 'sync-watchdog-timeout',
    status: 504,
    errorMessage: 'Failed with ya29.secret_token and GOCSPX-secret',
    workspaceId: 'ws-private',
    entityId: 'page-private',
  });
  assert.ok(errSummary);
  assert.equal(errSummary.code, 'sync-watchdog-timeout');
  assert.equal(errSummary.stage, 'sync-v2');
  assert.equal(errSummary.httpStatus, 504);
  assert.doesNotMatch(errSummary.detail ?? '', /ya29\.|GOCSPX-|ws-private|page-private/);
  assert.equal(summarizeCloudFailure('conflict', { stage: 'sync-v2', reason: 'conflict' }), null);
  assert.equal(summarizeCloudFailure('synced-review', { stage: 'sync-v2', reason: 'orphaned' }), null);
  assert.equal(summarizeCloudFailure('synced', { stage: 'sync-v2', reason: 'ok' }), null);

  // logCloudDiagnostic must still call console.warn when Electron bridge is present.
  const origWindow = (globalThis as any).window;
  const origWarn = console.warn;
  let bridgeCalls = 0;
  let warnCalls = 0;
  try {
    (globalThis as any).window = {
      panvas: { cloudsync: { logDiagnostic: () => { bridgeCalls += 1; } } },
    };
    console.warn = () => { warnCalls += 1; };
    logCloudDiagnostic({ provider: 'googledrive', stage: 'sync-v2', reason: 'test-log', retryable: false });
    assert.equal(bridgeCalls, 1);
    assert.equal(warnCalls, 1);
  } finally {
    console.warn = origWarn;
    (globalThis as any).window = origWindow;
  }
});

test('refreshBrowserGoogleToken invokes GIS synchronously when loaded and propagates popup errors when requested', async () => {
  const origLocalStorage = (globalThis as any).localStorage;
  const origGoogle = (globalThis as any).google;
  const origWindow = (globalThis as any).window;
  let syncInvoked = false;
  try {
    const store = new Map<string, string>([
      ['panvas_browser_google_connection', JSON.stringify({ provider: 'googledrive', accountIdentifier: 'acct-1', email: 'u@example.com', connectedAt: 1 })],
    ]);
    (globalThis as any).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k),
    };
    (globalThis as any).window = {};
    (globalThis as any).google = {
      accounts: {
        oauth2: {
          initTokenClient: (config: any) => ({
            requestAccessToken: () => {
              syncInvoked = true;
              config.error_callback({ type: 'popup_failed_to_open', message: 'Blocked' });
            },
          }),
        },
      },
    };

    const promise = refreshBrowserGoogleToken({ propagateErrors: true });
    assert.equal(syncInvoked, true, 'GIS requestAccessToken must be invoked synchronously within the user click gesture');
    await assert.rejects(
      promise,
      (err: unknown) => err instanceof CloudOperationError && err.diagnostic.reason === 'popup_failed_to_open',
    );
  } finally {
    (globalThis as any).localStorage = origLocalStorage;
    (globalThis as any).google = origGoogle;
    (globalThis as any).window = origWindow;
  }
});

test('Chunked resumable upload aligns to 256 KiB, handles 308 + Range + transient offset recovery, and fires per-chunk activity', async () => {
  const drive = new FakeCloudDrive();
  const ranges: string[] = [];
  const activities: DriveTransferActivity[] = [];
  let injectChunk503 = true;

  const fetchFn: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = init?.method?.toUpperCase() ?? 'GET';
    const headers = new Headers(init?.headers);
    const range = headers.get('Content-Range');
    if (url.includes('/resumable/') && method === 'PUT' && range) {
      ranges.push(range);
      // Inject a transient 503 on the second chunk to verify bytes */total offset probe & resume.
      if (injectChunk503 && range.startsWith('bytes 2097152-')) {
        injectChunk503 = false;
        return new Response(JSON.stringify({ error: { message: 'Temporary backend error' } }), { status: 503 });
      }
    }
    return drive.fetch(input, init);
  };

  const payload = new Uint8Array(5 * 1024 * 1024 + 12345); // ~5.01 MiB -> 3 chunks (2M, 2M, ~1.01M)
  for (let i = 0; i < payload.length; i += 4096) payload[i] = (i >>> 12) & 0xff;
  const hash = await sha256Bytes(payload);

  const provider = new GoogleDriveSyncProvider({
    remoteNamespace: 'sync-v2',
    tokenProvider: async () => 'test-token',
    fetchFn,
    sleepFn: async () => {},
    randomFn: () => 0.25,
    onTransferActivity: event => activities.push(event),
  });

  const putResult = await provider.putObjectIfAbsent('v2', { hash, bytes: payload }, { skipExistenceCheck: true });
  assert.equal(putResult, 'uploaded');

  // Verify every non-final chunk is an exact 256 KiB multiple and ends cleanly at total - 1.
  const dataRanges = ranges.filter(r => !r.startsWith('bytes */'));
  assert.ok(dataRanges.length >= 3, `expected >= 3 chunk PUTs, saw ${JSON.stringify(dataRanges)}`);
  for (const r of dataRanges) {
    const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(r);
    assert.ok(m, `invalid Content-Range: ${r}`);
    const start = Number(m[1]);
    const end = Number(m[2]);
    const total = Number(m[3]);
    assert.equal(total, payload.byteLength);
    assert.equal(start % RESUMABLE_CHUNK_GRANULARITY, 0, `chunk start ${start} must be 256 KiB aligned`);
    if (end + 1 < total) {
      assert.equal((end - start + 1) % RESUMABLE_CHUNK_GRANULARITY, 0, `non-final chunk length must be 256 KiB multiple: ${r}`);
    }
  }
  assert.ok(ranges.some(r => r === `bytes */${payload.byteLength}`), 'transient chunk failure must probe exact server offset via bytes */total');

  // Verify per-chunk activity heartbeats fired with sanitized MB details and assembled bytes match 100%.
  const chunkEvents = activities.filter(e => e.op === 'putObject-chunk' || e.op === 'putObject-chunk-done');
  assert.ok(chunkEvents.length >= 4, `expected per-chunk activity heartbeats, saw ${chunkEvents.length}`);
  assert.ok(chunkEvents.some(e => e.detail?.includes('MB')));
  const downloaded = await provider.getObject('v2', hash);
  assert.equal(downloaded.byteLength, payload.byteLength);
  assert.equal(await sha256Bytes(downloaded), hash);
});

test('Adaptive dual-lane transfer scheduler runs 6 small + 2 large on manual, steps down 6->3->2 on 429/403, and keeps background conservative', async () => {
  // 1. Policy assertions
  const manualPolicy = transferPolicyForMode(true);
  assert.equal(manualPolicy.smallConcurrency, 6);
  assert.equal(manualPolicy.largeConcurrency, 2);

  const bgPolicy = transferPolicyForMode(false);
  assert.equal(bgPolicy.largeConcurrency, 1);
  assert.equal(bgPolicy.smallConcurrency, 2);

  // 2. Step-down 6 -> 3 -> 2 on rate limits
  const controller = new AdaptiveConcurrencyController(manualPolicy);
  assert.equal(controller.currentSmallLimit, 6);
  assert.equal(controller.currentLargeLimit, 2);
  controller.onRateLimit();
  assert.equal(controller.currentSmallLimit, 3);
  assert.equal(controller.currentLargeLimit, 1);
  controller.onRateLimit();
  assert.equal(controller.currentSmallLimit, 2);
  assert.equal(controller.currentLargeLimit, 1);
  controller.onRateLimit();
  assert.equal(controller.currentSmallLimit, 2, 'must stay clamped at minimum floor');

  // 3. Dual-lane concurrency proof: small notes reach 6 parallel while large blobs cap at 2 and never starve small lane
  const liveController = new AdaptiveConcurrencyController(manualPolicy);
  let activeSmall = 0; let maxSmall = 0;
  let activeLarge = 0; let maxLarge = 0;
  const items = [
    ...Array.from({ length: 4 }, (_, i) => ({ id: `large-${i}`, large: true })),
    ...Array.from({ length: 12 }, (_, i) => ({ id: `small-${i}`, large: false })),
  ];
  await runDualLaneAdaptive(items, {
    isLarge: item => item.large,
    controller: liveController,
    worker: async item => {
      if (item.large) {
        activeLarge += 1; maxLarge = Math.max(maxLarge, activeLarge);
        await new Promise(r => setTimeout(r, 25));
        activeLarge -= 1;
      } else {
        activeSmall += 1; maxSmall = Math.max(maxSmall, activeSmall);
        await new Promise(r => setTimeout(r, 10));
        activeSmall -= 1;
      }
    },
  });
  assert.equal(maxSmall, 6, `expected 6 concurrent small transfers, saw ${maxSmall}`);
  assert.equal(maxLarge, 2, `expected 2 concurrent large transfers, saw ${maxLarge}`);

  // 4. Verify GoogleDriveSyncProvider fires onRateLimit + retries on HTTP 403 userRateLimitExceeded
  let rateLimits = 0;
  let attempts = 0;
  const drive = new FakeCloudDrive();
  const provider = new GoogleDriveSyncProvider({
    remoteNamespace: 'sync-v2',
    tokenProvider: async () => 'test-token',
    sleepFn: async () => {},
    randomFn: () => 0.5,
    onRateLimit: () => { rateLimits += 1; },
    fetchFn: async (input, init) => {
      if ((init?.method ?? 'GET').toUpperCase() === 'GET' && String(input).includes('files?q=')) {
        attempts += 1;
        if (attempts === 1) {
          return new Response(JSON.stringify({ error: { errors: [{ reason: 'userRateLimitExceeded' }] } }), { status: 403 });
        }
      }
      return drive.fetch(input, init);
    },
  });
  await provider.ensureAppRoot();
  assert.equal(rateLimits, 1, 'HTTP 403 userRateLimitExceeded must trigger adaptive concurrency step-down');
  assert.ok(provider.getRequestMetrics().retries >= 1);
});

test('V2 upload batch pre-check + pooled generateIds eliminate per-upload files.list and generateIds round-trips', async () => {
  const drive = new FakeCloudDrive();
  const remote = new GoogleDriveSyncV2Provider({
    fetchFn: drive.fetch,
    tokenProvider: async () => 'test-token',
    sleepFn: async () => {},
    randomFn: () => 0.5,
  });
  const baselines = new MemoryBaselines();
  const conflicts = new MemoryConflicts();

  const wsId = 'ws-batch-opt';
  const entities: ScannedSyncEntity[] = [
    { entityType: 'workspace', entityId: wsId, workspaceId: wsId, parentId: null, bytes: encode({ id: wsId, name: 'Batch Test', deletedAt: null }), tombstone: false, deletedAt: null, ownership: 'current' },
    { entityType: 'notebook', entityId: 'nb-1', workspaceId: wsId, parentId: wsId, bytes: encode({ id: 'nb-1', workspaceId: wsId, name: 'NB' }), tombstone: false, deletedAt: null, ownership: 'current' },
    { entityType: 'notebookSection', entityId: 'sec-1', workspaceId: wsId, parentId: 'nb-1', bytes: encode({ id: 'sec-1', notebookId: 'nb-1', name: 'S1' }), tombstone: false, deletedAt: null, ownership: 'current' },
  ];
  for (let i = 0; i < 20; i += 1) {
    entities.push({
      entityType: 'notebookPage',
      entityId: `page-${i}`,
      workspaceId: wsId,
      parentId: 'sec-1',
      bytes: encode({ id: `page-${i}`, notebookId: 'nb-1', sectionId: 'sec-1', title: `Page ${i}` }),
      tombstone: false,
      deletedAt: null,
      ownership: 'current',
    });
  }

  // Run full fresh V2 sync from scratch so the single pooled generateIds?count=100 call is measured directly.
  const result = await runCloudSyncV2({
    accountIdentifier: 'acct-batch',
    provider: remote,
    source: {
      async listWorkspaceIds() { return [wsId]; },
      async scanWorkspace() { return entities; },
    },
    adapter: { async applyRecord() {}, async applyWorkspace() { return { skipped: [] }; } },
    baselines,
    conflictStore: conflicts,
    environment: 'desktop',
    manual: true,
  });

  assert.equal(result.status, 'synced');
  assert.equal(result.uploaded, 23);

  const generateIdCalls = drive.requests.filter(r => r.url.pathname === '/drive/v3/files/generateIds').length;
  const perFileObjectLists = drive.requests.filter(
    r => r.method === 'GET' && r.url.pathname === '/drive/v3/files' && (r.url.searchParams.get('q') ?? '').includes('name =') && ![...(r.url.searchParams.get('q') ?? '').matchAll(/name =/g)].slice(1).length && /[a-f0-9]{64}/.test(r.url.searchParams.get('q') ?? ''),
  ).length;
  assert.equal(generateIdCalls, 1, `pooled generateIds must allocate all 23+ IDs in 1 call, saw ${generateIdCalls}`);
  assert.equal(perFileObjectLists, 0, `batch pre-check must eliminate per-upload files.list lookups, saw ${perFileObjectLists}`);
  assert.equal(drive.counts().maxUploads, 6, 'manual Sync now must upload small objects at concurrency 6');
});

test('Active workspace syncs first and commits catalog + baseline incrementally even if a later workspace fails', async () => {
  const provider = new MemoryV2Provider();
  const baselines = new MemoryBaselines();
  const conflicts = new MemoryConflicts();
  const manifestOrder: string[] = [];

  const wsAlpha = encode({ id: 'ws-alpha', name: 'Alpha', isSystem: false, deletedAt: null });
  const wsActive = encode({ id: 'ws-zeta-active', name: 'Active Workspace', isSystem: false, deletedAt: null });
  const localWorkspaces = new Map<string, ScannedSyncEntity[]>([
    ['ws-alpha', [{ entityType: 'workspace', entityId: 'ws-alpha', workspaceId: 'ws-alpha', parentId: null, bytes: wsAlpha, tombstone: false, deletedAt: null, ownership: 'current' }]],
    ['ws-zeta-active', [{ entityType: 'workspace', entityId: 'ws-zeta-active', workspaceId: 'ws-zeta-active', parentId: null, bytes: wsActive, tombstone: false, deletedAt: null, ownership: 'current' }]],
  ]);

  const instrumentedProvider: SyncV2Provider = {
    readProfile: () => provider.readProfile(),
    writeProfile: (v, e) => provider.writeProfile(v, e),
    readCatalog: () => provider.readCatalog(),
    writeCatalog: (v, e) => provider.writeCatalog(v, e),
    readManifest: id => {
      manifestOrder.push(id);
      if (id === 'ws-alpha') {
        return Promise.reject(new CloudOperationError('offline', { stage: 'manifest-read', reason: 'network-dropped', retryable: true }));
      }
      return provider.readManifest(id);
    },
    writeManifest: (id, v, e) => provider.writeManifest(id, v, e),
    getObjectMetadata: h => provider.getObjectMetadata(h),
    getObject: h => provider.getObject(h),
    putObjectIfAbsent: (h, b) => provider.putObjectIfAbsent(h, b),
  };

  const result = await runCloudSyncV2({
    accountIdentifier: 'acct-priority',
    provider: instrumentedProvider,
    source: {
      async listWorkspaceIds() { return ['ws-alpha', 'ws-zeta-active']; },
      async scanWorkspace(id) { return localWorkspaces.get(id) ?? []; },
    },
    adapter: { async applyRecord() {}, async applyWorkspace() { return { skipped: [] }; } },
    baselines,
    conflictStore: conflicts,
    environment: 'desktop',
    manual: true,
    priorityWorkspaceId: 'ws-zeta-active',
  });

  // Later workspace failed with network drop, so overall run ends in error...
  assert.equal(result.status, 'error');
  // ...but active workspace was scheduled FIRST and ALREADY committed its manifest, catalog entry, and local baseline!
  assert.deepEqual(manifestOrder, ['ws-zeta-active', 'ws-alpha']);
  assert.ok(provider.manifests.has('ws-zeta-active'), 'active workspace manifest must already be published');
  assert.ok(provider.catalog?.workspaces.some(w => w.workspaceId === 'ws-zeta-active'), 'active workspace must already be committed to catalog.json');
  assert.ok((baselines.workspaces.get('ws-zeta-active')?.length ?? 0) > 0, 'active workspace local baseline must already be saved');
});
