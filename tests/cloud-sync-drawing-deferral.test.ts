import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from 'vite';
import { isDrawingRecentlyActive, setDrawingGestureActive } from '../src/services/cloudsync/drawingActivity.ts';

function resetActivityAt(now: number): void {
  setDrawingGestureActive({}, false, now);
}

test('drawing activity remains recent through contact and the idle window', () => {
  const t0 = 10_000;
  const owner = {};
  resetActivityAt(t0 - 3_000);
  assert.equal(isDrawingRecentlyActive(3_000, t0), false);
  setDrawingGestureActive(owner, true, t0);
  assert.equal(isDrawingRecentlyActive(3_000, t0 + 120_000), true);
  setDrawingGestureActive(owner, false, t0 + 120_000);
  assert.equal(isDrawingRecentlyActive(3_000, t0 + 122_999), true);
  assert.equal(isDrawingRecentlyActive(3_000, t0 + 123_000), false);
});

test('one active drawing owner keeps the gate closed after another owner ends', () => {
  const t0 = 200_000;
  const first = {};
  const second = {};
  resetActivityAt(t0);
  setDrawingGestureActive(first, true, t0);
  setDrawingGestureActive(second, true, t0);
  setDrawingGestureActive(first, false, t0 + 1_000);
  assert.equal(isDrawingRecentlyActive(3_000, t0 + 5_000), true);
  setDrawingGestureActive(second, false, t0 + 5_000);
  assert.equal(isDrawingRecentlyActive(3_000, t0 + 7_999), true);
  assert.equal(isDrawingRecentlyActive(3_000, t0 + 8_000), false);
});

test('auto cloud sync waits for drawing contact and the idle window, then runs', async t => {
  const previousWindow = (globalThis as any).window;
  const previousStorage = (globalThis as any).localStorage;
  const values = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
  (globalThis as any).window = { panvas: {
    workspace: { getAll: async () => [] },
    trash: { getAll: async () => ({ workspaces: [] }) },
    cloudsync: { connect: async () => ({ success: false }), disconnect: async () => ({ success: true }), logDiagnostic: () => {} },
  } };

  const server = await createServer({
    configFile: false,
    server: { middlewareMode: true },
    resolve: { alias: { '@': path.resolve('src') } },
  });
  let store: any;
  let scheduleAutoCloudSync: (() => void) | undefined;
  try {
    const activity = await server.ssrLoadModule('/src/services/cloudsync/drawingActivity.ts');
    const storeModule = await server.ssrLoadModule('/src/stores/cloudSyncStore.ts');
    store = storeModule.useCloudSyncStore;
    scheduleAutoCloudSync = storeModule.scheduleAutoCloudSync;

    let runs = 0;
    store.setState({
      connectionByProvider: { googledrive: { provider: 'googledrive', accountIdentifier: 'synthetic-account', connectedAt: 1 } },
      autoSync: true,
      triggerSync: async () => { runs += 1; },
    });

    const owner = {};
    const t0 = 1_000_000;
    activity.setDrawingGestureActive(owner, true, t0);
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: t0 });
    scheduleAutoCloudSync!();

    t.mock.timers.tick(storeModule.AUTO_CLOUD_SYNC_DELAY_MS);
    assert.equal(runs, 0, 'the initial auto-sync timer must not scan during contact');
    t.mock.timers.tick(storeModule.AUTO_CLOUD_SYNC_DRAWING_RETRY_MS);
    assert.equal(runs, 0, 'the retry must stay deferred while contact is active');

    activity.setDrawingGestureActive(owner, false, t0 + storeModule.AUTO_CLOUD_SYNC_DELAY_MS + storeModule.AUTO_CLOUD_SYNC_DRAWING_RETRY_MS);
    t.mock.timers.tick(storeModule.AUTO_CLOUD_SYNC_DRAWING_IDLE_MS - 1);
    assert.equal(runs, 0, 'pen-up alone must not release the scan before the idle window');
    t.mock.timers.tick(storeModule.AUTO_CLOUD_SYNC_DRAWING_RETRY_MS);
    assert.equal(runs, 1, 'the pending sync runs after drawing has been idle');
    t.diagnostic(`auto-sync deferred through contact and released after ${storeModule.AUTO_CLOUD_SYNC_DRAWING_IDLE_MS}ms idle`);
  } finally {
    store?.setState({ autoSync: false, triggerSync: async () => {} });
    t.mock.timers.reset();
    await server.close();
    (globalThis as any).window = previousWindow;
    (globalThis as any).localStorage = previousStorage;
  }
});

test('in-flight background V2 sync immediately preempts on drawing or zoom navigation, clears Syncing status cleanly, and reschedules after idle', async () => {
  const previousWindow = (globalThis as any).window;
  const previousStorage = (globalThis as any).localStorage;
  const values = new Map<string, string>();
  const connection = { provider: 'googledrive', accountIdentifier: 'preempt-account', connectedAt: 1 };
  (globalThis as any).localStorage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  };
  (globalThis as any).window = { panvas: {
    workspace: { getAll: async () => [{ id: 'ws-preempt' }] },
    trash: { getAll: async () => ({ workspaces: [] }) },
    cloudsync: { connect: async () => ({ success: true, connection }), disconnect: async () => ({ success: true }), logDiagnostic: () => {} },
  } };

  let gateResolve!: () => void;
  const gateReached = new Promise<void>(resolve => { gateResolve = resolve; });
  let releaseScan!: () => void;
  let capturedInput: any = null;
  let runCount = 0;

  const server = await createServer({
    configFile: false,
    server: { middlewareMode: true },
    resolve: { alias: { '@': path.resolve('src') } },
    plugins: [{
      name: 'preempt-cloud-runtime',
      enforce: 'pre',
      transform(code, id) {
        if (id.replaceAll('\\', '/').endsWith('/src/stores/cloudSyncStore.ts')) {
          return code
            .replace(/import \{ runCloudSyncV2 \} from [^;]+;/, 'const runCloudSyncV2 = (globalThis as any).__panvasPreemptSync;')
            .replace(/import \{ CLOUD_SYNC_V2_ENABLED \} from [^;]+;/, 'const CLOUD_SYNC_V2_ENABLED = true;');
        }
      },
    }],
  });

  try {
    const activity = await server.ssrLoadModule('/src/services/cloudsync/drawingActivity.ts');
    activity.resetDrawingActivityForTests();
    (globalThis as any).__panvasPreemptSync = async (input: any) => {
      capturedInput = input;
      runCount += 1;
      const slicer = activity.createSyncTimeSlicer({
        budgetMs: 3,
        pauseOnInteraction: input.manual !== true,
        onPauseChange: input.onInteractionPauseChange,
        shouldPreempt: () => Boolean(input.preemptOnInteraction),
      });
      gateResolve();
      await new Promise<void>(resolve => { releaseScan = resolve; });
      await slicer.checkpoint();
      return { status: 'synced', uploaded: 0, downloaded: 0, workspaceOutcomes: [] };
    };

    const storeModule = await server.ssrLoadModule('/src/stores/cloudSyncStore.ts');
    const store = storeModule.useCloudSyncStore;
    store.setState({
      connectionByProvider: { googledrive: connection },
      statusByProvider: { googledrive: 'synced' },
      lastSyncedByProvider: { googledrive: 12345 },
      autoSync: true,
    });

    const syncPromise = store.getState().triggerSync(undefined, { manual: false });
    await gateReached;
    assert.equal(capturedInput.manual, false);
    assert.equal(capturedInput.preemptOnInteraction, true);
    assert.equal(store.getState().statusByProvider.googledrive, 'syncing');

    // User begins drawing mid-scan: background sync must preempt cleanly with zero error
    const drawOwner = {};
    activity.setDrawingGestureActive(drawOwner, true, Date.now());
    releaseScan();
    await syncPromise;

    assert.equal(runCount, 1);
    assert.equal(store.getState().isSyncing, false, 'preempted background sync must clear isSyncing');
    assert.equal(store.getState().statusByProvider.googledrive, 'synced', 'preempted background sync must restore synced status instead of staying stuck on syncing');
    assert.equal(store.getState().lastError, null, 'preemption must not surface an error');

    // Starting another background sync while zoom/navigation is active must immediately defer without flipping to syncing
    activity.setDrawingGestureActive(drawOwner, false, 0);
    activity.resetDrawingActivityForTests();
    const navOwner = {};
    activity.setNavigationGestureActive(navOwner, true, Date.now());
    await store.getState().triggerSync(undefined, { manual: false });
    assert.equal(runCount, 1, 'active zoom/navigation must prevent background sync from entering runCloudSyncV2');
    assert.equal(store.getState().isSyncing, false);
    assert.notEqual(store.getState().statusByProvider.googledrive, 'syncing');

    activity.setNavigationGestureActive(navOwner, false, 0);
    activity.resetDrawingActivityForTests();
    store.setState({ autoSync: false });
  } finally {
    delete (globalThis as any).__panvasPreemptSync;
    await server.close();
    (globalThis as any).window = previousWindow;
    (globalThis as any).localStorage = previousStorage;
  }
});

test('in-flight hung Google Drive IPC call aborts immediately when user touches pen to page without staying stuck on Syncing...', async () => {
  const { runCloudSyncV2 } = await import('../src/services/cloudsync/v2/engine.ts');
  const {
    BackgroundSyncPreemptedError,
    resetDrawingActivityForTests,
    setDrawingGestureActive,
    subscribeUserInteraction,
  } = await import('../src/services/cloudsync/drawingActivity.ts');

  resetDrawingActivityForTests();
  const abortController = new AbortController();
  let readStartedResolve!: () => void;
  const readStarted = new Promise<void>(resolve => { readStartedResolve = resolve; });

  // Simulate a Drive call that hangs indefinitely (e.g., 30-120s slow network/IPC)
  const hungProvider: any = {
    readProfile: () => {
      readStartedResolve();
      return new Promise(() => {});
    },
    readCatalog: () => new Promise(() => {}),
    readManifest: () => new Promise(() => {}),
    writeProfile: () => new Promise(() => {}),
    writeCatalog: () => new Promise(() => {}),
    writeManifest: () => new Promise(() => {}),
    getObject: () => new Promise(() => {}),
    putObjectIfAbsent: () => new Promise(() => {}),
    getObjectMetadata: () => new Promise(() => {}),
  };

  let uiClearedImmediately = false;
  const unsub = subscribeUserInteraction(interacting => {
    if (interacting) {
      uiClearedImmediately = true;
      abortController.abort(new BackgroundSyncPreemptedError());
    }
  });

  const drawOwner = {};
  try {
    const syncPromise = runCloudSyncV2({
      accountIdentifier: 'hung-ipc-account',
      provider: hungProvider,
      source: { listWorkspaceIds: async () => [], scanWorkspace: async () => [] } as any,
      adapter: { applyRecord: async () => {} } as any,
      baselines: {
        loadProfile: async () => null,
        saveProfile: async () => {},
        loadWorkspace: async () => [],
        saveWorkspace: async () => {},
      },
      conflictStore: { preserve: async () => {}, hasUnresolved: async () => false },
      manual: false,
      preemptOnInteraction: true,
      signal: abortController.signal,
    });

    await readStarted;
    const t0 = performance.now();
    setDrawingGestureActive(drawOwner, true, Date.now());
    assert.equal(uiClearedImmediately, true, 'drawing interaction must immediately notify sync UI listener');

    let caught: unknown = null;
    try {
      await syncPromise;
    } catch (err) {
      caught = err;
    }
    const abortMs = performance.now() - t0;
    assert.ok(caught instanceof BackgroundSyncPreemptedError, `expected BackgroundSyncPreemptedError, got ${String(caught)}`);
    assert.ok(abortMs < 200, `hung Drive IPC must abort immediately on pen-down (took ${abortMs.toFixed(1)}ms)`);
  } finally {
    unsub();
    setDrawingGestureActive(drawOwner, false, 0);
    resetDrawingActivityForTests();
  }
});
