/** Serializes sync requests while coalescing in-flight requests and skipping
 *  redundant background reruns when no new local dirty epoch occurred. */
export class SinglePendingRunner {
  private active: Promise<void> | null = null;
  private activeStartEpoch: number | undefined = undefined;
  private pending = false;
  private pendingManualRun: (() => Promise<void>) | null = null;
  private pendingBackgroundRun: { run: () => Promise<void>; epoch?: number; getEpoch?: () => number } | null = null;

  get hasPending(): boolean {
    return this.pending || this.pendingManualRun !== null || this.pendingBackgroundRun !== null;
  }
  get hasPendingManual(): boolean { return this.pendingManualRun !== null; }

  cancelPending(options?: { preserveManual?: boolean }): void {
    this.pending = false;
    this.pendingBackgroundRun = null;
    if (!options?.preserveManual) {
      this.pendingManualRun = null;
    }
  }

  async whenIdle(): Promise<void> { await this.active; }

  request(
    run: () => Promise<void>,
    options?: { manual?: boolean; getEpoch?: () => number },
  ): Promise<void> {
    if (this.active) {
      if (options?.manual === true) {
        this.pendingManualRun = run;
      } else if (options?.manual === false) {
        const incomingEpoch = options.getEpoch?.();
        if (
          incomingEpoch !== undefined
          && this.activeStartEpoch !== undefined
          && incomingEpoch === this.activeStartEpoch
        ) {
          // Redundant background trigger with no new local dirty epoch: drop immediately.
          return this.active;
        }
        this.pendingBackgroundRun = {
          run,
          epoch: incomingEpoch,
          getEpoch: options.getEpoch,
        };
      } else {
        // Legacy callers without an explicit manual flag keep the active
        // callback as owner of the coalesced rerun.
        this.pending = true;
      }
      return this.active;
    }
    this.active = (async () => {
      let currentRun = run;
      let currentGetEpoch = options?.getEpoch;
      try {
        while (true) {
          const startEpoch = currentGetEpoch?.();
          this.activeStartEpoch = startEpoch;
          this.pending = false;
          this.pendingManualRun = null;
          this.pendingBackgroundRun = null;
          await currentRun();
          if (this.pendingManualRun) {
            currentRun = this.pendingManualRun;
            currentGetEpoch = undefined;
            continue;
          }
          const pendingBg = this.pendingBackgroundRun as { run: () => Promise<void>; epoch?: number; getEpoch?: () => number } | null;
          if (pendingBg) {
            const latestEpoch = (pendingBg.getEpoch ?? currentGetEpoch)?.();
            if (
              startEpoch !== undefined
              && latestEpoch !== undefined
              && latestEpoch === startEpoch
              && (pendingBg.epoch === undefined || pendingBg.epoch === startEpoch)
            ) {
              // No new local dirty epoch arrived during the active run: drop the redundant rerun.
              this.pendingBackgroundRun = null;
              if (!this.pending) break;
              continue;
            }
            currentRun = pendingBg.run;
            currentGetEpoch = pendingBg.getEpoch ?? currentGetEpoch;
            continue;
          }
          if (!this.pending) break;
        }
      } finally {
        this.activeStartEpoch = undefined;
        this.pending = false;
        this.pendingManualRun = null;
        this.pendingBackgroundRun = null;
        this.active = null;
      }
    })();
    return this.active;
  }
}
