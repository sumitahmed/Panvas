import { promises as fsPromises } from 'node:fs';
import path from 'node:path';
import { monitorEventLoopDelay, performance, type IntervalHistogram } from 'node:perf_hooks';
import type { IpcMain, IpcMainEvent } from 'electron';
import { requireTrustedSender } from '../ipc/security.js';

export type FreezeSource = 'main' | 'renderer' | 'gpu' | 'ipc' | 'writeq';

export interface FreezeIpcSample {
  ch: string;
  ms: number;
  ok: boolean;
  ts: number;
}

export interface FreezeWriteQueueInfo {
  entityKind: string;
  priority: 'foreground' | 'background';
  retries: number;
  errCode?: string;
  fgDepth: number;
  bgDepth: number;
}

export interface FreezeDiagRecord {
  v: 1;
  ts: number;
  src: FreezeSource;
  durMs: number;
  surface?: string;
  syncActive?: boolean;
  syncStage?: string;
  drawingActive?: boolean;
  recentPhases?: string[];
  recentIpcs?: FreezeIpcSample[];
  memMB?: {
    browser?: number;
    gpu?: number;
    renderer?: number;
    syncWorker?: number;
  };
  canvasMB?: number;
  jsHeapMB?: number;
  writeQ?: FreezeWriteQueueInfo;
  detail?: string;
}

const LOG_FILENAME = 'freeze-diag.jsonl';
const ROTATED_FILENAME = 'freeze-diag.1.jsonl';
const MAX_LOG_BYTES = 2 * 1024 * 1024;
const FLUSH_INTERVAL_MS = 5_000;
const MAIN_HEARTBEAT_MS = 500;
const MAIN_STALL_THRESHOLD_MS = 100;
const IPC_SLOW_THRESHOLD_MS = 150;
const MAX_RECENT_IPCS = 32;
const MAX_PENDING_LINES = 256;
const MAX_RENDERER_PAYLOAD_BYTES = 2_048;
const MAX_RENDERER_EVENTS_PER_MIN = 10;

const ALLOWED_SURFACES = new Set(['library', 'pdf', 'notebook', 'canvas', 'settings', 'other']);
const ALLOWED_SYNC_STAGES = new Set(['idle', 'preparing', 'scanning', 'uploading', 'downloading', 'committing', 'other']);
const SAFE_TAG = /^[a-zA-Z0-9_.:/-]{1,48}$/;

function sanitizeTag(raw: unknown, fallback = 'other'): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim().slice(0, 48);
  return SAFE_TAG.test(trimmed) ? trimmed : fallback;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

export class FreezeFlightRecorder {
  private logDir: string | null = null;
  private initialized = false;
  private eld: IntervalHistogram | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private flushing = false;
  private pendingLines: string[] = [];
  private recentIpcs: FreezeIpcSample[] = [];
  private rendererEventTimestamps: number[] = [];
  private lastHeartbeatAt = 0;
  private lastEldMaxNs = 0;
  private memSampler: (() => FreezeDiagRecord['memMB'] | undefined) | null = null;

  init(userDataDir: string, options?: {
    memSampler?: () => FreezeDiagRecord['memMB'] | undefined;
    enableEventLoopMonitor?: boolean;
  }): void {
    if (this.initialized) return;
    this.initialized = true;
    this.logDir = path.resolve(userDataDir);
    this.memSampler = options?.memSampler ?? null;

    if (options?.enableEventLoopMonitor !== false) {
      try {
        this.eld = monitorEventLoopDelay({ resolution: 20 });
        this.eld.enable();
      } catch {
        this.eld = null;
      }
      this.lastHeartbeatAt = performance.now();
      this.heartbeatTimer = setInterval(() => {
        const now = performance.now();
        const driftMs = now - this.lastHeartbeatAt - MAIN_HEARTBEAT_MS;
        this.lastHeartbeatAt = now;
        const eldMaxNs = this.eld ? this.eld.max : 0;
        const eldDeltaMs = eldMaxNs > this.lastEldMaxNs ? eldMaxNs / 1e6 : 0;
        this.lastEldMaxNs = eldMaxNs;
        if (this.eld && eldMaxNs > 0) {
          this.eld.reset();
          this.lastEldMaxNs = 0;
        }
        const stallMs = Math.max(driftMs, eldDeltaMs);
        if (stallMs >= MAIN_STALL_THRESHOLD_MS) {
          this.record({
            v: 1,
            ts: Date.now(),
            src: 'main',
            durMs: round1(stallMs),
            recentIpcs: this.recentIpcs.slice(-8),
            memMB: this.safeSampleMem(),
          });
        }
      }, MAIN_HEARTBEAT_MS);
      this.heartbeatTimer.unref?.();
    }
  }

  private safeSampleMem(): FreezeDiagRecord['memMB'] | undefined {
    try {
      return this.memSampler?.();
    } catch {
      return undefined;
    }
  }

  recordIpcTiming(channel: string, durMs: number, ok: boolean): void {
    const sample: FreezeIpcSample = {
      ch: sanitizeTag(channel, 'ipc'),
      ms: round1(Math.max(0, durMs)),
      ok,
      ts: Date.now(),
    };
    this.recentIpcs.push(sample);
    if (this.recentIpcs.length > MAX_RECENT_IPCS) {
      this.recentIpcs.splice(0, this.recentIpcs.length - MAX_RECENT_IPCS);
    }
    if (durMs >= IPC_SLOW_THRESHOLD_MS && this.initialized) {
      this.record({
        v: 1,
        ts: sample.ts,
        src: 'ipc',
        durMs: sample.ms,
        detail: `${sample.ch}:${ok ? 'ok' : 'err'}`,
        recentIpcs: this.recentIpcs.slice(-6),
      });
    }
  }

  recordWriteQueueSlow(durMs: number, info: FreezeWriteQueueInfo): void {
    if (!this.initialized || durMs < IPC_SLOW_THRESHOLD_MS) return;
    this.record({
      v: 1,
      ts: Date.now(),
      src: 'writeq',
      durMs: round1(durMs),
      writeQ: {
        entityKind: sanitizeTag(info.entityKind, 'other'),
        priority: info.priority === 'background' ? 'background' : 'foreground',
        retries: Math.max(0, Math.min(100, Math.floor(info.retries))),
        ...(info.errCode ? { errCode: sanitizeTag(info.errCode, 'ERR') } : {}),
        fgDepth: Math.max(0, Math.floor(info.fgDepth)),
        bgDepth: Math.max(0, Math.floor(info.bgDepth)),
      },
    });
  }

  recordProcessEvent(src: 'gpu' | 'renderer', detail: string): void {
    if (!this.initialized) return;
    this.record({
      v: 1,
      ts: Date.now(),
      src,
      durMs: 0,
      detail: sanitizeTag(detail, 'event'),
      recentIpcs: this.recentIpcs.slice(-8),
      memMB: this.safeSampleMem(),
    });
  }

  recordRendererStall(rawPayload: unknown): boolean {
    if (!this.initialized || !rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
      return false;
    }
    const serializedCheck = (() => {
      try {
        return JSON.stringify(rawPayload);
      } catch {
        return '';
      }
    })();
    if (!serializedCheck || Buffer.byteLength(serializedCheck, 'utf8') > MAX_RENDERER_PAYLOAD_BYTES) {
      return false;
    }

    const now = Date.now();
    this.rendererEventTimestamps = this.rendererEventTimestamps.filter(ts => now - ts < 60_000);
    if (this.rendererEventTimestamps.length >= MAX_RENDERER_EVENTS_PER_MIN) {
      return false;
    }
    this.rendererEventTimestamps.push(now);

    const input = rawPayload as Record<string, unknown>;
    const durMs = typeof input.durMs === 'number' && Number.isFinite(input.durMs) ? input.durMs : 0;
    if (durMs < MAIN_STALL_THRESHOLD_MS || durMs > 600_000) return false;

    const surface = typeof input.surface === 'string' && ALLOWED_SURFACES.has(input.surface)
      ? input.surface
      : 'other';
    const syncStage = typeof input.syncStage === 'string' && ALLOWED_SYNC_STAGES.has(input.syncStage)
      ? input.syncStage
      : undefined;
    const recentPhases = Array.isArray(input.recentPhases)
      ? input.recentPhases.slice(-16).map(item => sanitizeTag(item, 'phase'))
      : undefined;

    this.record({
      v: 1,
      ts: now,
      src: 'renderer',
      durMs: round1(durMs),
      surface,
      ...(typeof input.syncActive === 'boolean' ? { syncActive: input.syncActive } : {}),
      ...(syncStage ? { syncStage } : {}),
      ...(typeof input.drawingActive === 'boolean' ? { drawingActive: input.drawingActive } : {}),
      ...(recentPhases && recentPhases.length > 0 ? { recentPhases } : {}),
      ...(typeof input.canvasMB === 'number' && Number.isFinite(input.canvasMB) && input.canvasMB >= 0
        ? { canvasMB: round1(input.canvasMB) }
        : {}),
      ...(typeof input.jsHeapMB === 'number' && Number.isFinite(input.jsHeapMB) && input.jsHeapMB >= 0
        ? { jsHeapMB: round1(input.jsHeapMB) }
        : {}),
      recentIpcs: this.recentIpcs.slice(-6),
      memMB: this.safeSampleMem(),
    });
    return true;
  }

  private record(entry: FreezeDiagRecord): void {
    if (!this.logDir) return;
    let line: string;
    try {
      line = JSON.stringify(entry);
    } catch {
      return;
    }
    if (Buffer.byteLength(line, 'utf8') > 1_024) {
      // Drop verbose recentIpcs first to stay cleanly under the 1 KB line budget.
      const compact: FreezeDiagRecord = { ...entry, recentIpcs: entry.recentIpcs?.slice(-2) };
      line = JSON.stringify(compact).slice(0, 1_024);
    }
    this.pendingLines.push(line);
    if (this.pendingLines.length > MAX_PENDING_LINES) {
      this.pendingLines.splice(0, this.pendingLines.length - MAX_PENDING_LINES);
    }
    this.scheduleFlush();
  }

  private scheduleFlush(): void {
    if (this.flushTimer !== null) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      void this.flushNow();
    }, FLUSH_INTERVAL_MS);
    this.flushTimer.unref?.();
  }

  async flushNow(): Promise<void> {
    if (this.flushing || !this.logDir || this.pendingLines.length === 0) return;
    this.flushing = true;
    const batch = this.pendingLines.splice(0, this.pendingLines.length);
    const logPath = path.join(this.logDir, LOG_FILENAME);
    const rotatedPath = path.join(this.logDir, ROTATED_FILENAME);
    try {
      await fsPromises.mkdir(this.logDir, { recursive: true });
      const stat = await fsPromises.stat(logPath).catch(() => null);
      if (stat && stat.size >= MAX_LOG_BYTES) {
        await fsPromises.rm(rotatedPath, { force: true }).catch(() => undefined);
        await fsPromises.rename(logPath, rotatedPath).catch(() => undefined);
      }
      await fsPromises.appendFile(logPath, `${batch.join('\n')}\n`, 'utf8');
    } catch {
      // Diagnostic logging must never disturb user workflows or throw.
    } finally {
      this.flushing = false;
      if (this.pendingLines.length > 0 && this.flushTimer === null) {
        this.scheduleFlush();
      }
    }
  }

  dispose(): void {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.flushTimer !== null) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (this.eld) {
      try { this.eld.disable(); } catch { /* ignore */ }
      this.eld = null;
    }
    this.initialized = false;
  }
}

export const freezeFlightRecorder = new FreezeFlightRecorder();

export function registerFreezeDiagHandler(registrar: Pick<IpcMain, 'on'>): void {
  registrar.on('diag:recordStall', (event: IpcMainEvent, payload: unknown) => {
    try {
      requireTrustedSender(event);
      freezeFlightRecorder.recordRendererStall(payload);
    } catch {
      // Reject untrusted/malformed telemetry silently.
    }
  });
}

export function classifyWriteEntityKind(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/').toLowerCase();
  if (normalized.endsWith('.drawing.json')) return 'drawing';
  if (normalized.endsWith('.content.json')) return 'content';
  if (normalized.endsWith('/workspace.json') || normalized.endsWith('/workspace.last-good.json')) return 'workspace-meta';
  if (normalized.endsWith('/settings.json')) return 'settings';
  if (normalized.endsWith('.bin') || normalized.endsWith('.meta.json')) return 'asset';
  if (normalized.includes('/canvas/')) return 'canvas';
  return 'other';
}
