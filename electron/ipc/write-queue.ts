import { promises as fsPromises } from 'fs';
import path from 'path';
import { performance } from 'node:perf_hooks';

export type AtomicWriteData = string | Uint8Array;
export type WritePriority = 'foreground' | 'background';

export interface SlowWriteEvent {
  filePath: string;
  priority: WritePriority;
  durMs: number;
  retries: number;
  errCode?: string;
  fgDepth: number;
  bgDepth: number;
}

interface PendingPathEntry {
  key: string;
  filePath: string;
  data: AtomicWriteData;
  priority: WritePriority;
  maxSeq: number;
  waiters: Array<{ resolve: () => void; reject: (err: Error) => void }>;
}

interface FlushWaiter {
  resolve: () => void;
  reject: (err: Error) => void;
}

const MAX_CONCURRENT_FOREGROUND = 2;
const MAX_CONCURRENT_BACKGROUND = 1;
const FOREGROUND_LOCK_RETRIES = 10;
const BACKGROUND_LOCK_RETRIES = 6;

function normalizePathKey(filePath: string): string {
  const resolved = path.resolve(filePath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export class WriteQueue {
  private readonly pendingByPath = new Map<string, PendingPathEntry>();
  private readonly foregroundOrder: string[] = [];
  private readonly backgroundOrder: string[] = [];
  private readonly activePaths = new Set<string>();
  private activeForeground = 0;
  private activeBackground = 0;
  private tempSequence = 0;
  private taskSequence = 0;
  private acceptingWrites = true;
  private lastForegroundFailure: Error | null = null;
  private flushWaiters: FlushWaiter[] = [];
  private slowWriteObserver: ((event: SlowWriteEvent) => void) | null = null;

  setSlowWriteObserver(observer: ((event: SlowWriteEvent) => void) | null): void {
    this.slowWriteObserver = observer;
  }

  private get totalActive(): number {
    return this.activeForeground + this.activeBackground;
  }

  private get totalPending(): number {
    return this.pendingByPath.size;
  }

  async enqueue(filePath: string, data: AtomicWriteData, priority: WritePriority = 'foreground'): Promise<void> {
    if (!this.acceptingWrites) throw new Error('Write queue is shutting down.');
    const key = normalizePathKey(filePath);
    const seq = ++this.taskSequence;

    return new Promise((resolve, reject) => {
      const existing = this.pendingByPath.get(key);
      if (existing) {
        // Immediate per-path coalescing inside enqueue() prevents multi-MB
        // drawing snapshots from stacking in memory during a slow fsync/lock.
        existing.data = data;
        existing.maxSeq = seq;
        existing.waiters.push({ resolve, reject });
        if (priority === 'foreground' && existing.priority !== 'foreground') {
          existing.priority = 'foreground';
          const bgIdx = this.backgroundOrder.indexOf(key);
          if (bgIdx !== -1) this.backgroundOrder.splice(bgIdx, 1);
          if (!this.foregroundOrder.includes(key)) this.foregroundOrder.push(key);
        }
      } else {
        const entry: PendingPathEntry = {
          key,
          filePath,
          data,
          priority,
          maxSeq: seq,
          waiters: [{ resolve, reject }],
        };
        this.pendingByPath.set(key, entry);
        if (priority === 'foreground') {
          this.foregroundOrder.push(key);
        } else {
          this.backgroundOrder.push(key);
        }
      }
      this.pump();
    });
  }

  beginShutdown(): void {
    this.acceptingWrites = false;
  }

  async flush(): Promise<void> {
    if (this.totalActive === 0 && this.totalPending === 0) {
      const failure = this.takeFailure();
      if (failure) throw failure;
      return;
    }
    return new Promise((resolve, reject) => {
      this.flushWaiters.push({ resolve, reject });
    });
  }

  private takeNextAvailable(order: string[]): PendingPathEntry | null {
    for (let i = 0; i < order.length; i += 1) {
      const key = order[i];
      if (this.activePaths.has(key)) continue;
      order.splice(i, 1);
      const entry = this.pendingByPath.get(key);
      if (!entry) {
        i -= 1;
        continue;
      }
      this.pendingByPath.delete(key);
      return entry;
    }
    return null;
  }

  private pump(): void {
    // Foreground interactive saves run in their own lane (up to 2 distinct
    // paths concurrently) and are never blocked behind a slow/locked background
    // sync write to a different path.
    while (this.activeForeground < MAX_CONCURRENT_FOREGROUND && this.foregroundOrder.length > 0) {
      const next = this.takeNextAvailable(this.foregroundOrder);
      if (!next) break;
      this.launchEntry(next, 'foreground');
    }
    // Background writes run at concurrency 1 on paths distinct from active writes.
    while (this.activeBackground < MAX_CONCURRENT_BACKGROUND && this.backgroundOrder.length > 0) {
      const next = this.takeNextAvailable(this.backgroundOrder);
      if (!next) break;
      this.launchEntry(next, 'background');
    }
    if (this.totalActive === 0 && this.totalPending === 0) {
      this.settleFlushWaiters();
    }
  }

  private launchEntry(entry: PendingPathEntry, lane: WritePriority): void {
    this.activePaths.add(entry.key);
    if (lane === 'foreground') this.activeForeground += 1;
    else this.activeBackground += 1;

    const startedAt = performance.now();
    const maxRetries = lane === 'foreground' ? FOREGROUND_LOCK_RETRIES : BACKGROUND_LOCK_RETRIES;

    void this.atomicWrite(entry.filePath, entry.data, maxRetries)
      .then((metrics) => {
        const durMs = performance.now() - startedAt;
        if (durMs >= 150 && this.slowWriteObserver) {
          this.slowWriteObserver({
            filePath: entry.filePath,
            priority: lane,
            durMs,
            retries: metrics.retries,
            errCode: metrics.lastErrCode,
            fgDepth: this.foregroundOrder.length,
            bgDepth: this.backgroundOrder.length,
          });
        }
        for (const waiter of entry.waiters) waiter.resolve();
      })
      .catch((error: any) => {
        const durMs = performance.now() - startedAt;
        const failure = error instanceof Error ? error : new Error('Atomic write failed.');
        if (this.slowWriteObserver) {
          this.slowWriteObserver({
            filePath: entry.filePath,
            priority: lane,
            durMs,
            retries: maxRetries,
            errCode: typeof error?.code === 'string' ? error.code : failure.name,
            fgDepth: this.foregroundOrder.length,
            bgDepth: this.backgroundOrder.length,
          });
        }
        // Only foreground durability failures poison flush(); transient
        // background download EBUSY errors reject their own callers without
        // breaking later backup exports or shutdown flushes.
        if (lane === 'foreground') {
          this.lastForegroundFailure ??= failure;
        }
        for (const waiter of entry.waiters) waiter.reject(failure);
      })
      .finally(() => {
        this.activePaths.delete(entry.key);
        if (lane === 'foreground') this.activeForeground -= 1;
        else this.activeBackground -= 1;
        this.pump();
      });
  }

  private takeFailure(): Error | null {
    const failure = this.lastForegroundFailure;
    this.lastForegroundFailure = null;
    return failure;
  }

  private settleFlushWaiters(): void {
    if (this.totalActive > 0 || this.totalPending > 0 || this.flushWaiters.length === 0) return;
    const waiters = this.flushWaiters.splice(0);
    const failure = this.takeFailure();
    for (const waiter of waiters) {
      if (failure) waiter.reject(failure);
      else waiter.resolve();
    }
  }

  // DATA SAFETY: Atomic file replacement invariant.
  // 1. Write payload to unique PID-sequenced temporary file.
  // 2. Call fsync() to guarantee hardware disk flush before rename.
  // 3. Rename over target path atomically (if write fails, previous target remains untouched).
  // 4. Retry boundedly on Windows EBUSY/EPERM lock collisions with exponential backoff & jitter.
  private async atomicWrite(
    targetPath: string,
    data: AtomicWriteData,
    maxRetries: number,
  ): Promise<{ retries: number; lastErrCode?: string }> {
    const tempPath = `${targetPath}.tmp-${process.pid}-${++this.tempSequence}`;
    let handle: Awaited<ReturnType<typeof fsPromises.open>> | null = null;
    let retriesUsed = 0;
    let lastErrCode: string | undefined;
    try {
      handle = await fsPromises.open(tempPath, 'w');
      await handle.writeFile(data, typeof data === 'string' ? { encoding: 'utf8' } : undefined);
      await handle.sync();
      await handle.close();
      handle = null;

      let retries = 10;
      if (maxRetries < retries) retries = maxRetries;
      let delay = 50;
      const capDelay = maxRetries <= BACKGROUND_LOCK_RETRIES ? 400 : 1000;
      while (retries > 0) {
        try {
          await fsPromises.rename(tempPath, targetPath);
          return { retries: retriesUsed, lastErrCode };
        } catch (err: any) {
          if (err.code === 'EPERM' || err.code === 'EBUSY' || err.code === 'EACCES') {
            lastErrCode = err.code;
            retries--;
            retriesUsed++;
            if (retries === 0) throw err;
            const jitter = Math.floor(Math.random() * 25);
            await new Promise(resolve => setTimeout(resolve, Math.min(1000, delay + jitter)));
            delay = Math.min(capDelay, delay * 2);
          } else {
            throw err;
          }
        }
      }
      return { retries: retriesUsed, lastErrCode };
    } finally {
      await handle?.close().catch(() => undefined);
      await fsPromises.rm(tempPath, { force: true }).catch(() => undefined);
    }
  }
}

export const writeQueue = new WriteQueue();
