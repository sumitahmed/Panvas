export const DEFAULT_PDF_SIDEBAR_WIDTH = 224;
export const MIN_PDF_SIDEBAR_WIDTH = 180;
export const MAX_PDF_SIDEBAR_WIDTH = 420;
export const PDF_SIDEBAR_WIDTH_SETTING_KEY = 'panvas.pdf.sidebarWidth';

export const DESKTOP_PDF_CACHE_MAX_PAGES = 6;
export const DESKTOP_PDF_CACHE_MAX_BYTES = 48 * 1024 * 1024;
export const LOW_RAM_PDF_CACHE_MAX_PAGES = 3;
export const LOW_RAM_PDF_CACHE_MAX_BYTES = 24 * 1024 * 1024;
const THUMBNAIL_SNAPSHOT_MAX_ENTRIES = 24;

export function clampPdfSidebarWidth(width: number): number {
  if (!Number.isFinite(width)) return DEFAULT_PDF_SIDEBAR_WIDTH;
  return Math.max(MIN_PDF_SIDEBAR_WIDTH, Math.min(MAX_PDF_SIDEBAR_WIDTH, Math.round(width)));
}

export interface PdfRenderCacheLimits {
  maxPages: number;
  maxBytes: number;
}

export function resolvePdfRenderCacheLimits(lowRam: boolean): PdfRenderCacheLimits {
  return lowRam
    ? { maxPages: LOW_RAM_PDF_CACHE_MAX_PAGES, maxBytes: LOW_RAM_PDF_CACHE_MAX_BYTES }
    : { maxPages: DESKTOP_PDF_CACHE_MAX_PAGES, maxBytes: DESKTOP_PDF_CACHE_MAX_BYTES };
}

export type PdfCachedSurface = ImageBitmap | HTMLCanvasElement;

export interface PdfRenderCacheEntry {
  pageNumber: number;
  bitmap: PdfCachedSurface;
  width: number;
  height: number;
  scale: number;
  rotation: number;
  bytes: number;
  darkFiltered?: boolean;
}

export function disposeCachedPdfSurface(surface: PdfCachedSurface | null | undefined): void {
  if (!surface) return;
  if ('close' in surface && typeof surface.close === 'function') {
    try {
      surface.close();
    } catch {
      // Ignore already-closed ImageBitmap
    }
    return;
  }
  if ('width' in surface && 'height' in surface) {
    try {
      (surface as HTMLCanvasElement).width = 0;
      (surface as HTMLCanvasElement).height = 0;
    } catch {
      // Ignore detached canvas cleanup errors
    }
  }
}

export class PdfRenderCache {
  private readonly entries = new Map<number, PdfRenderCacheEntry>();
  private readonly protectedPages = new Set<number>();
  private totalBytes = 0;
  private maxPages: number;
  private maxBytes: number;

  constructor(limits: PdfRenderCacheLimits) {
    this.maxPages = Math.max(1, limits.maxPages);
    this.maxBytes = Math.max(1, limits.maxBytes);
  }

  setProtectedPages(pages: Iterable<number>): void {
    this.protectedPages.clear();
    for (const p of pages) {
      if (Number.isInteger(p) && p > 0) this.protectedPages.add(p);
    }
  }

  /** Drop cached bitmaps rendered at stale zoom scales once zoom settles. */
  evictStaleScale(targetScale: number, tolerance = 0.08): void {
    if (!Number.isFinite(targetScale) || targetScale <= 0) return;
    for (const [pageNumber, entry] of [...this.entries.entries()]) {
      if (Math.abs(entry.scale - targetScale) > tolerance) {
        this.delete(pageNumber);
      }
    }
  }

  setLimits(limits: PdfRenderCacheLimits): void {
    this.maxPages = Math.max(1, limits.maxPages);
    this.maxBytes = Math.max(1, limits.maxBytes);
    this.evictToFit(0);
  }

  peek(pageNumber: number): PdfRenderCacheEntry | null {
    return this.entries.get(pageNumber) ?? null;
  }

  get(pageNumber: number): PdfRenderCacheEntry | null {
    const existing = this.entries.get(pageNumber);
    if (!existing) return null;
    // Refresh LRU recency cleanly by re-inserting at the tail of Map order.
    this.entries.delete(pageNumber);
    this.entries.set(pageNumber, existing);
    return existing;
  }

  set(pageNumber: number, entry: Omit<PdfRenderCacheEntry, 'pageNumber'> & { pageNumber?: number }): boolean {
    const width = Math.max(1, Math.round(entry.width));
    const height = Math.max(1, Math.round(entry.height));
    const bytes = entry.bytes > 0 ? Math.round(entry.bytes) : width * height * 4;
    const normalized: PdfRenderCacheEntry = {
      ...entry,
      pageNumber,
      width,
      height,
      bytes,
    };

    const existing = this.entries.get(pageNumber);
    if (existing) {
      this.totalBytes = Math.max(0, this.totalBytes - existing.bytes);
      this.entries.delete(pageNumber);
      if (existing.bitmap !== normalized.bitmap) {
        disposeCachedPdfSurface(existing.bitmap);
      }
    }

    if (bytes > this.maxBytes) {
      disposeCachedPdfSurface(normalized.bitmap);
      return false;
    }

    this.evictToFit(bytes);
    this.entries.set(pageNumber, normalized);
    this.totalBytes += bytes;
    return true;
  }

  delete(pageNumber: number): boolean {
    const existing = this.entries.get(pageNumber);
    if (!existing) return false;
    this.entries.delete(pageNumber);
    this.totalBytes = Math.max(0, this.totalBytes - existing.bytes);
    disposeCachedPdfSurface(existing.bitmap);
    return true;
  }

  clear(): void {
    for (const entry of this.entries.values()) {
      disposeCachedPdfSurface(entry.bitmap);
    }
    this.entries.clear();
    this.totalBytes = 0;
  }

  stats() {
    return {
      count: this.entries.size,
      totalBytes: this.totalBytes,
      maxPages: this.maxPages,
      maxBytes: this.maxBytes,
    };
  }

  private evictToFit(incomingBytes: number): void {
    const pageLimit = incomingBytes > 0 ? this.maxPages - 1 : this.maxPages;
    while (
      this.entries.size > 0 &&
      (this.entries.size > pageLimit || this.totalBytes + incomingBytes > this.maxBytes)
    ) {
      let victimKey: number | undefined;
      for (const key of this.entries.keys()) {
        if (!this.protectedPages.has(key)) {
          victimKey = key;
          break;
        }
      }
      if (victimKey === undefined) {
        victimKey = this.entries.keys().next().value;
      }
      if (victimKey === undefined) break;
      this.delete(victimKey);
    }
  }
}

const documentCaches = new Map<string, PdfRenderCache>();
const thumbnailSnapshots = new Map<string, Map<number, PdfCachedSurface>>();
const inFlightPageRenders = new Map<string, { promise: Promise<PdfRenderCacheEntry | null>; refs: number }>();

export function getPdfRenderCache(docKey: string, lowRam: boolean): PdfRenderCache {
  const key = docKey || 'default';
  const limits = resolvePdfRenderCacheLimits(lowRam);
  let cache = documentCaches.get(key);
  if (!cache) {
    cache = new PdfRenderCache(limits);
    documentCaches.set(key, cache);
  } else {
    cache.setLimits(limits);
  }
  return cache;
}

export function clearPdfRenderCache(docKey: string): void {
  const key = docKey || 'default';
  const cache = documentCaches.get(key);
  if (cache) {
    cache.clear();
    documentCaches.delete(key);
  }
  const thumbs = thumbnailSnapshots.get(key);
  if (thumbs) {
    for (const surface of thumbs.values()) {
      disposeCachedPdfSurface(surface);
    }
    thumbs.clear();
    thumbnailSnapshots.delete(key);
  }
  const prefix = `${key}:`;
  for (const renderKey of [...inFlightPageRenders.keys()]) {
    if (renderKey.startsWith(prefix)) {
      inFlightPageRenders.delete(renderKey);
    }
  }
}

export function clearAllPdfRenderCaches(): void {
  for (const key of [...documentCaches.keys(), ...thumbnailSnapshots.keys()]) {
    clearPdfRenderCache(key);
  }
  inFlightPageRenders.clear();
}

export function storePdfThumbnailSnapshot(
  docKey: string,
  pageNumber: number,
  sourceCanvas: HTMLCanvasElement,
): void {
  if (typeof document === 'undefined' || !sourceCanvas.width || !sourceCanvas.height) return;
  const key = docKey || 'default';
  let docThumbs = thumbnailSnapshots.get(key);
  if (!docThumbs) {
    docThumbs = new Map<number, PdfCachedSurface>();
    thumbnailSnapshots.set(key, docThumbs);
  }
  const copy = document.createElement('canvas');
  copy.width = sourceCanvas.width;
  copy.height = sourceCanvas.height;
  const ctx = copy.getContext('2d');
  if (!ctx) return;
  ctx.drawImage(sourceCanvas, 0, 0);

  const prev = docThumbs.get(pageNumber);
  if (prev) {
    docThumbs.delete(pageNumber);
    disposeCachedPdfSurface(prev);
  }
  while (docThumbs.size >= THUMBNAIL_SNAPSHOT_MAX_ENTRIES) {
    const oldest = docThumbs.keys().next().value;
    if (oldest === undefined) break;
    const oldSurface = docThumbs.get(oldest);
    docThumbs.delete(oldest);
    disposeCachedPdfSurface(oldSurface);
  }
  docThumbs.set(pageNumber, copy);
}

export function getPdfThumbnailSnapshot(
  docKey: string,
  pageNumber: number,
): PdfCachedSurface | null {
  const key = docKey || 'default';
  const docThumbs = thumbnailSnapshots.get(key);
  if (!docThumbs) return null;
  const existing = docThumbs.get(pageNumber) ?? null;
  if (existing) {
    docThumbs.delete(pageNumber);
    docThumbs.set(pageNumber, existing);
  }
  return existing;
}

export function getOrStartPdfPageRender(
  renderKey: string,
  factory: (canCancel: () => boolean) => Promise<PdfRenderCacheEntry | null>,
  signal?: AbortSignal,
): Promise<PdfRenderCacheEntry | null> {
  let entry = inFlightPageRenders.get(renderKey);
  if (!entry) {
    let refCount = 0;
    const record = {
      refs: 0,
      promise: Promise.resolve<PdfRenderCacheEntry | null>(null),
    };
    const canCancel = () => record.refs <= 0;
    record.promise = factory(canCancel).finally(() => {
      if (inFlightPageRenders.get(renderKey) === record) {
        inFlightPageRenders.delete(renderKey);
      }
      refCount = 0;
      void refCount;
    });
    entry = record;
    inFlightPageRenders.set(renderKey, entry);
  }
  entry.refs += 1;
  if (signal) {
    if (signal.aborted) {
      entry.refs = Math.max(0, entry.refs - 1);
    } else {
      signal.addEventListener(
        'abort',
        () => {
          if (entry) entry.refs = Math.max(0, entry.refs - 1);
        },
        { once: true },
      );
    }
  }
  return entry.promise;
}
