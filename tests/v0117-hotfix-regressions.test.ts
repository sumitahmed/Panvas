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
