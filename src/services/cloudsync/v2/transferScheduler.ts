import type { SyncTimeSlicer } from '../drawingActivity.ts';

export const LARGE_TRANSFER_THRESHOLD_BYTES = 2 * 1024 * 1024;

export interface AdaptiveTransferPolicy {
  readonly smallConcurrency: number;
  readonly largeConcurrency: number;
  readonly minSmallConcurrency: number;
  readonly minLargeConcurrency: number;
}

export function transferPolicyForMode(manual: boolean | undefined): AdaptiveTransferPolicy {
  if (manual === true) {
    return {
      smallConcurrency: 6,
      largeConcurrency: 2,
      minSmallConcurrency: 2,
      minLargeConcurrency: 1,
    };
  }
  if (manual === false) {
    // Background auto-sync uses bounded concurrency (1 large asset in flight at
    // a time) so memory stays flat while uploading/downloading in the background.
    return {
      smallConcurrency: 4,
      largeConcurrency: 1,
      minSmallConcurrency: 1,
      minLargeConcurrency: 1,
    };
  }
  // Unspecified mode retains the deterministic 4-worker contract used by legacy tests.
  return {
    smallConcurrency: 4,
    largeConcurrency: 4,
    minSmallConcurrency: 2,
    minLargeConcurrency: 1,
  };
}

export class AdaptiveConcurrencyController {
  private smallLimit: number;
  private largeLimit: number;
  private readonly minSmall: number;
  private readonly minLarge: number;

  constructor(policy: AdaptiveTransferPolicy) {
    this.smallLimit = Math.max(1, policy.smallConcurrency);
    this.largeLimit = Math.max(1, policy.largeConcurrency);
    this.minSmall = Math.max(1, Math.min(policy.minSmallConcurrency, this.smallLimit));
    this.minLarge = Math.max(1, Math.min(policy.minLargeConcurrency, this.largeLimit));
  }

  get currentSmallLimit(): number { return this.smallLimit; }
  get currentLargeLimit(): number { return this.largeLimit; }

  /** Smoothly step down concurrency on HTTP 429 or 403 userRateLimitExceeded (6 -> 3 -> 2). */
  onRateLimit(): void {
    if (this.smallLimit > this.minSmall) {
      this.smallLimit = Math.max(this.minSmall, Math.floor(this.smallLimit / 2));
    }
    if (this.largeLimit > this.minLarge) {
      this.largeLimit = Math.max(this.minLarge, this.largeLimit - 1);
    }
  }
}

export function formatTransferRate(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return '';
  if (bytesPerSec >= 1024 * 1024) return `${(bytesPerSec / (1024 * 1024)).toFixed(1)} MB/s`;
  return `${Math.max(1, Math.round(bytesPerSec / 1024))} KB/s`;
}

export function formatMegabytes(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    const mb = bytes / (1024 * 1024);
    return mb >= 10 ? `${Math.round(mb)} MB` : `${mb.toFixed(1)} MB`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export class TransferThroughputTracker {
  private readonly startedAt: number;
  private bytes = 0;

  constructor(now = Date.now()) {
    this.startedAt = now;
  }

  addBytes(delta: number): void {
    if (Number.isFinite(delta) && delta > 0) this.bytes += delta;
  }

  get totalBytes(): number { return this.bytes; }

  bytesPerSecond(now = Date.now()): number {
    const elapsedSec = (now - this.startedAt) / 1000;
    if (elapsedSec < 0.25 || this.bytes <= 0) return 0;
    return this.bytes / elapsedSec;
  }
}

/**
 * Dual-lane adaptive runner: processes lightweight items (<= 2 MiB) in a fast
 * parallel lane while running large blobs (> 2 MiB) concurrently in a bounded
 * large lane so multi-megabyte PDFs never starve small notes.
 * On failure, drains every active worker cleanly before rejecting with the first error.
 */
export async function runDualLaneAdaptive<T>(
  items: readonly T[],
  options: {
    isLarge: (item: T) => boolean;
    controller: AdaptiveConcurrencyController;
    slicer?: SyncTimeSlicer;
    worker: (item: T) => Promise<void>;
  },
): Promise<void> {
  if (items.length === 0) return;
  const smallQueue: T[] = [];
  const largeQueue: T[] = [];
  for (const item of items) {
    if (options.isLarge(item)) largeQueue.push(item);
    else smallQueue.push(item);
  }

  // If the policy gives both lanes identical concurrency (unspecified legacy mode)
  // and there are no separated limits, run a unified pool up to smallLimit.
  const unified = options.controller.currentSmallLimit === options.controller.currentLargeLimit
    && largeQueue.length > 0 && smallQueue.length > 0
    && options.controller.currentLargeLimit >= 4;

  let firstError: unknown = null;
  let failed = false;

  const drainLane = async (queue: T[], limitOf: () => number): Promise<void> => {
    if (queue.length === 0) return;
    let cursor = 0;
    let active = 0;
    await new Promise<void>(resolve => {
      const launch = () => {
        while (!failed && cursor < queue.length && active < Math.max(1, limitOf())) {
          const item = queue[cursor++];
          active += 1;
          void (async () => {
            try {
              if (options.slicer) await options.slicer.checkpoint();
              if (failed) return;
              await options.worker(item);
              if (options.slicer?.shouldYield()) await options.slicer.checkpoint();
            } catch (error) {
              if (!failed) {
                failed = true;
                firstError = error;
              }
            } finally {
              active -= 1;
              if (failed || cursor >= queue.length) {
                if (active === 0) resolve();
              } else {
                launch();
              }
            }
          })();
        }
        if (active === 0) resolve();
      };
      launch();
    });
  };

  if (unified) {
    await drainLane([...smallQueue, ...largeQueue], () => options.controller.currentSmallLimit);
  } else {
    await Promise.all([
      drainLane(smallQueue, () => options.controller.currentSmallLimit),
      drainLane(largeQueue, () => options.controller.currentLargeLimit),
    ]);
  }

  if (failed) throw firstError;
}
