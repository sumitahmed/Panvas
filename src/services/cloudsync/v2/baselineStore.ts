import type { SyncV2BaselineRecord, SyncV2BaselineStore, SyncV2ProfileState } from './types.ts';

const PROFILE_KEY = 'panvas.cloudSync.v2.profile';
const BASELINE_PREFIX = 'panvas.cloudSync.v2.baseline.';
const CLEAN_REVISIONS_PREFIX = 'panvas.cloudSync.v2.cleanRevisions.';
const DB_NAME = 'panvas-sync-v2-baselines';
const DB_STORE = 'state';

export interface AsyncStringStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  clear?(): Promise<void>;
}

class IndexedDbStringStorage implements AsyncStringStorage {
  private database: Promise<IDBDatabase> | null = null;

  private open(): Promise<IDBDatabase> {
    if (this.database) return this.database;
    this.database = new Promise((resolve, reject) => {
      if (typeof indexedDB === 'undefined') { reject(new Error('IndexedDB unavailable.')); return; }
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(DB_STORE)) request.result.createObjectStore(DB_STORE);
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error('IndexedDB open failed.'));
      request.onblocked = () => reject(new Error('IndexedDB open blocked.'));
    });
    return this.database;
  }

  async getItem(key: string): Promise<string | null> {
    const database = await this.open();
    return new Promise((resolve, reject) => {
      const request = database.transaction(DB_STORE, 'readonly').objectStore(DB_STORE).get(key);
      request.onsuccess = () => resolve(typeof request.result === 'string' ? request.result : null);
      request.onerror = () => reject(request.error ?? new Error('IndexedDB read failed.'));
    });
  }

  async setItem(key: string, value: string): Promise<void> {
    const database = await this.open();
    return new Promise((resolve, reject) => {
      const transaction = database.transaction(DB_STORE, 'readwrite');
      transaction.objectStore(DB_STORE).put(value, key);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error ?? new Error('IndexedDB write failed.'));
      transaction.onabort = () => reject(transaction.error ?? new Error('IndexedDB write aborted.'));
    });
  }

  async clear(): Promise<void> {
    const database = await this.open();
    return new Promise((resolve, reject) => {
      const transaction = database.transaction(DB_STORE, 'readwrite');
      transaction.objectStore(DB_STORE).clear();
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error ?? new Error('IndexedDB clear failed.'));
      transaction.onabort = () => reject(transaction.error ?? new Error('IndexedDB clear aborted.'));
    });
  }
}

function parse<T>(value: string | null): T | null {
  if (!value) return null;
  try { return JSON.parse(value) as T; } catch { return null; }
}

export class LocalStorageSyncV2BaselineStore implements SyncV2BaselineStore {
  private readonly storage: Pick<Storage, 'getItem' | 'setItem'>;
  private readonly durable: AsyncStringStorage | null;
  private readonly rawCache = new Map<string, string>();
  private readonly workspaceCache = new Map<string, SyncV2BaselineRecord[]>();

  constructor(
    storage: Pick<Storage, 'getItem' | 'setItem'> = localStorage,
    durable: AsyncStringStorage | null = typeof indexedDB === 'undefined' ? null : new IndexedDbStringStorage(),
  ) {
    this.storage = storage;
    this.durable = durable;
  }

  private async read(key: string): Promise<string | null> {
    if (this.rawCache.has(key)) {
      return this.rawCache.get(key) ?? null;
    }
    if (this.durable) {
      try {
        const value = await this.durable.getItem(key);
        if (value !== null) {
          this.rawCache.set(key, value);
          return value;
        }
      } catch { /* Fall back to legacy localStorage when IndexedDB is unavailable. */ }
    }
    const fallback = this.storage.getItem(key);
    if (fallback !== null) this.rawCache.set(key, fallback);
    return fallback;
  }

  private async write(key: string, value: string): Promise<void> {
    if (this.rawCache.get(key) === value) return;
    if (this.durable) {
      try {
        await this.durable.setItem(key, value);
        this.rawCache.set(key, value);
        return;
      } catch { /* A real failure is still surfaced if the fallback also fails. */ }
    }
    this.storage.setItem(key, value);
    this.rawCache.set(key, value);
  }

  async loadProfile(): Promise<SyncV2ProfileState | null> {
    const value = parse<SyncV2ProfileState>(await this.read(PROFILE_KEY));
    return value && typeof value.profileId === 'string' && typeof value.accountIdentifier === 'string' ? value : null;
  }

  async saveProfile(profile: SyncV2ProfileState): Promise<void> { await this.write(PROFILE_KEY, JSON.stringify(profile)); }

  async loadWorkspace(workspaceId: string): Promise<SyncV2BaselineRecord[]> {
    const cached = this.workspaceCache.get(workspaceId);
    if (cached) return cached.map(record => ({ ...record }));
    const value = parse<SyncV2BaselineRecord[]>(await this.read(`${BASELINE_PREFIX}${workspaceId}`));
    const normalized = Array.isArray(value) ? value : [];
    this.workspaceCache.set(workspaceId, normalized);
    return normalized.map(record => ({ ...record }));
  }

  async saveWorkspace(workspaceId: string, records: SyncV2BaselineRecord[]): Promise<void> {
    const snapshot = records.map(record => ({ ...record }));
    await this.write(`${BASELINE_PREFIX}${workspaceId}`, JSON.stringify(snapshot));
    this.workspaceCache.set(workspaceId, snapshot);
  }

  async loadCleanWorkspaceRevisions(accountIdentifier: string): Promise<Record<string, number>> {
    const raw = parse<Record<string, unknown>>(await this.read(`${CLEAN_REVISIONS_PREFIX}${encodeURIComponent(accountIdentifier)}`));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const result: Record<string, number> = {};
    for (const [workspaceId, revision] of Object.entries(raw)) {
      if (typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0) {
        result[workspaceId] = revision;
      }
    }
    return result;
  }

  async saveCleanWorkspaceRevisions(accountIdentifier: string, revisions: Record<string, number>): Promise<void> {
    await this.write(`${CLEAN_REVISIONS_PREFIX}${encodeURIComponent(accountIdentifier)}`, JSON.stringify(revisions));
  }

  async clear(): Promise<void> {
    this.rawCache.clear();
    this.workspaceCache.clear();
    if (this.durable?.clear) {
      try { await this.durable.clear(); }
      catch { /* Fall back to the localStorage copy below. */ }
    }
    const storage = this.storage as unknown as Pick<Storage, 'removeItem' | 'key' | 'length'> & { getItem: Storage['getItem'] };
    if (typeof storage.removeItem !== 'function') return;
    const keys: string[] = [];
    if (typeof storage.key === 'function') {
      for (let index = 0; index < (storage.length ?? 0); index += 1) {
        const key = storage.key(index);
        if (key && (key === PROFILE_KEY || key.startsWith(BASELINE_PREFIX) || key.startsWith(CLEAN_REVISIONS_PREFIX))) keys.push(key);
      }
    }
    // A minimal test storage may not implement key/length; the profile key is
    // still safe to remove and workspace BASE keys are removed by callers that
    // provide a complete Storage implementation.
    keys.push(PROFILE_KEY);
    for (const key of new Set(keys)) storage.removeItem(key);
  }
}
