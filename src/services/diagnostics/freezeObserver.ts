import { isDrawingActive } from '@/services/cloudsync/drawingActivity';

const STALL_THRESHOLD_MS = 100;
const MAX_BREADCRUMBS = 16;
const SAFE_TAG = /^[a-zA-Z0-9_.:/-]{1,48}$/;

let installed = false;
let observer: PerformanceObserver | null = null;
const recentPhases: string[] = [];
let cachedCanvasMB = 0;
let lastCanvasScanAt = 0;
let syncStateProvider: (() => { active: boolean; stage: string }) | null = null;

export function recordFreezeBreadcrumb(tag: string): void {
  const clean = tag.trim().slice(0, 48);
  if (!SAFE_TAG.test(clean)) return;
  recentPhases.push(clean);
  if (recentPhases.length > MAX_BREADCRUMBS) {
    recentPhases.splice(0, recentPhases.length - MAX_BREADCRUMBS);
  }
}

export function setFreezeObserverSyncProvider(provider: (() => { active: boolean; stage: string }) | null): void {
  syncStateProvider = provider;
}

export function updateCachedCanvasVramMB(mb: number): void {
  if (Number.isFinite(mb) && mb >= 0) {
    cachedCanvasMB = Math.round(mb * 10) / 10;
    lastCanvasScanAt = Date.now();
  }
}

function resolveCurrentSurface(): 'library' | 'pdf' | 'notebook' | 'canvas' | 'settings' | 'other' {
  if (typeof window === 'undefined') return 'other';
  const pathname = window.location?.pathname ?? '';
  if (pathname.includes('/settings')) return 'settings';
  if (pathname.includes('/canvas')) return 'canvas';
  if (pathname.includes('/library') || pathname === '/' || pathname === '/app') return 'library';
  if (typeof document !== 'undefined') {
    if (document.querySelector('[data-pdf-source-page], .panvas-pdf-scroll-viewport')) return 'pdf';
    if (document.querySelector('.notebook-viewport')) return 'notebook';
  }
  if (pathname.includes('/notebook')) return 'notebook';
  return 'other';
}

function maybeEstimateCanvasMB(durMs: number): number {
  const now = Date.now();
  if (durMs < 200 || now - lastCanvasScanAt < 5_000 || typeof document === 'undefined') {
    return cachedCanvasMB;
  }
  lastCanvasScanAt = now;
  let bytes = 0;
  const canvases = document.querySelectorAll('canvas');
  for (let i = 0; i < canvases.length; i += 1) {
    const c = canvases[i];
    if (c.width > 0 && c.height > 0) {
      bytes += c.width * c.height * 4;
    }
  }
  cachedCanvasMB = Math.round((bytes / (1024 * 1024)) * 10) / 10;
  return cachedCanvasMB;
}

function dispatchStallReport(durMs: number): void {
  const recordStall = window.panvas?.diag?.recordStall;
  if (typeof recordStall !== 'function') return;

  const send = () => {
    try {
      const syncInfo = syncStateProvider?.();
      const perfMem = (performance as Performance & { memory?: { usedJSHeapSize?: number } }).memory;
      const jsHeapMB = typeof perfMem?.usedJSHeapSize === 'number'
        ? Math.round((perfMem.usedJSHeapSize / (1024 * 1024)) * 10) / 10
        : undefined;
      recordStall({
        durMs: Math.round(durMs * 10) / 10,
        surface: resolveCurrentSurface(),
        syncActive: syncInfo?.active ?? false,
        syncStage: syncInfo?.stage ?? 'idle',
        drawingActive: isDrawingActive(),
        recentPhases: recentPhases.slice(-16),
        canvasMB: maybeEstimateCanvasMB(durMs),
        ...(jsHeapMB !== undefined ? { jsHeapMB } : {}),
      });
    } catch {
      // Never interfere with renderer stability.
    }
  };

  if (typeof requestIdleCallback === 'function') {
    requestIdleCallback(send, { timeout: 2_000 });
  } else {
    setTimeout(send, 0);
  }
}

export function installFreezeObserver(): () => void {
  if (installed || typeof window === 'undefined' || typeof PerformanceObserver === 'undefined') {
    return () => undefined;
  }
  if (!window.panvas?.diag?.recordStall) {
    return () => undefined;
  }
  installed = true;
  try {
    observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (entry.duration >= STALL_THRESHOLD_MS) {
          dispatchStallReport(entry.duration);
        }
      }
    });
    observer.observe({ type: 'longtask', buffered: false });
  } catch {
    installed = false;
    observer = null;
  }
  return () => {
    if (observer) {
      try { observer.disconnect(); } catch { /* ignore */ }
      observer = null;
    }
    installed = false;
  };
}
