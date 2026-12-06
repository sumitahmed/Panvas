/** Serializes sync requests while coalescing every in-flight request into one rerun. */
export class SinglePendingRunner {
  private active: Promise<void> | null = null;
  private pending = false;
  private pendingManualRun: (() => Promise<void>) | null = null;
  private pendingBackgroundRun: (() => Promise<void>) | null = null;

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

  request(run: () => Promise<void>, options?: { manual?: boolean }): Promise<void> {
    if (this.active) {
      if (options?.manual === true) {
        this.pendingManualRun = run;
      } else if (options?.manual === false) {
        this.pendingBackgroundRun = run;
      } else {
        // Legacy callers without an explicit manual flag keep the active
        // callback as owner of the coalesced rerun.
        this.pending = true;
      }
      return this.active;
    }
    this.active = (async () => {
      let currentRun = run;
      try {
        while (true) {
          this.pending = false;
          this.pendingManualRun = null;
          this.pendingBackgroundRun = null;
          await currentRun();
          if (this.pendingManualRun) {
            currentRun = this.pendingManualRun;
            continue;
          }
          if (this.pendingBackgroundRun) {
            currentRun = this.pendingBackgroundRun;
            continue;
          }
          if (!this.pending) break;
        }
      } finally {
        this.pending = false;
        this.pendingManualRun = null;
        this.pendingBackgroundRun = null;
        this.active = null;
      }
    })();
    return this.active;
  }
}
