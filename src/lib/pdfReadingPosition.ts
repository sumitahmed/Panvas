export const PDF_READING_POSITION_STORAGE_KEY = 'panvas.pdf.readingPositions.v1';
export const MAX_PDF_READING_POSITIONS = 200;

export interface PdfReadingPosition {
  page: number;
  scrollTop: number;
  zoom: number;
  updatedAt: number;
}

export interface PdfReadingPositionLookup {
  pageId?: string | null;
  pdfDataId?: string | null;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

interface StoredReadingPositionsState {
  pageOrder: string[];
  byPageId: Record<string, PdfReadingPosition>;
  pdfOrder: string[];
  byPdfDataId: Record<string, PdfReadingPosition>;
}

function getDefaultStorage(): StorageLike | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

function sanitizeId(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 256) return null;
  return trimmed;
}

export function clampPdfZoom(rawZoom: unknown, fallback = 1): number {
  if (typeof rawZoom !== 'number' || !Number.isFinite(rawZoom) || rawZoom <= 0) {
    return fallback;
  }
  return Math.max(0.25, Math.min(5, Math.round(rawZoom * 10000) / 10000));
}

export function normalizePdfReadingPosition(
  input: {
    page?: unknown;
    scrollTop?: unknown;
    zoom?: unknown;
    updatedAt?: unknown;
    maxPages?: number;
  },
): PdfReadingPosition | null {
  if (typeof input.page !== 'number' || !Number.isFinite(input.page)) {
    return null;
  }
  let page = Math.max(1, Math.floor(input.page));
  if (typeof input.maxPages === 'number' && Number.isFinite(input.maxPages) && input.maxPages >= 1) {
    page = Math.min(Math.floor(input.maxPages), page);
  }

  const scrollTop =
    typeof input.scrollTop === 'number' && Number.isFinite(input.scrollTop)
      ? Math.max(0, Math.round(input.scrollTop))
      : 0;

  const zoom = clampPdfZoom(input.zoom, 1);
  const updatedAt =
    typeof input.updatedAt === 'number' && Number.isFinite(input.updatedAt) && input.updatedAt > 0
      ? Math.floor(input.updatedAt)
      : Date.now();

  return { page, scrollTop, zoom, updatedAt };
}

function createEmptyState(): StoredReadingPositionsState {
  return {
    pageOrder: [],
    byPageId: {},
    pdfOrder: [],
    byPdfDataId: {},
  };
}

function readState(storage: StorageLike | null): StoredReadingPositionsState {
  if (!storage) return createEmptyState();
  try {
    const raw = storage.getItem(PDF_READING_POSITION_STORAGE_KEY);
    if (!raw) return createEmptyState();
    const parsed = JSON.parse(raw) as Partial<StoredReadingPositionsState> | null;
    if (!parsed || typeof parsed !== 'object') return createEmptyState();

    const state = createEmptyState();
    const rawPageOrder = Array.isArray(parsed.pageOrder) ? parsed.pageOrder : Object.keys(parsed.byPageId ?? {});
    for (const id of rawPageOrder) {
      if (typeof id !== 'string') continue;
      const normalized = normalizePdfReadingPosition((parsed.byPageId ?? {})[id] ?? {});
      if (normalized) {
        state.byPageId[id] = normalized;
        state.pageOrder.push(id);
      }
    }

    const rawPdfOrder = Array.isArray(parsed.pdfOrder) ? parsed.pdfOrder : Object.keys(parsed.byPdfDataId ?? {});
    for (const id of rawPdfOrder) {
      if (typeof id !== 'string') continue;
      const normalized = normalizePdfReadingPosition((parsed.byPdfDataId ?? {})[id] ?? {});
      if (normalized) {
        state.byPdfDataId[id] = normalized;
        state.pdfOrder.push(id);
      }
    }
    return state;
  } catch {
    return createEmptyState();
  }
}

function writeState(state: StoredReadingPositionsState, storage: StorageLike | null): void {
  if (!storage) return;
  try {
    storage.setItem(PDF_READING_POSITION_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota / privacy mode failures cleanly.
  }
}

function upsertLruEntry(
  order: string[],
  map: Record<string, PdfReadingPosition>,
  key: string,
  value: PdfReadingPosition,
): void {
  const existingIdx = order.indexOf(key);
  if (existingIdx >= 0) {
    order.splice(existingIdx, 1);
  }
  order.push(key);
  map[key] = value;

  while (order.length > MAX_PDF_READING_POSITIONS) {
    const oldest = order.shift();
    if (oldest) {
      delete map[oldest];
    }
  }
}

/** Persist reading position (`page`, `scrollTop`, `zoom`) under both `pageId` and `pdfDataId` (200-entry LRU). */
export function savePdfReadingPosition(
  input: PdfReadingPositionLookup & {
    page: number;
    scrollTop?: number;
    zoom?: number;
    maxPages?: number;
    updatedAt?: number;
  },
  storage: StorageLike | null = getDefaultStorage(),
): PdfReadingPosition | null {
  const pageId = sanitizeId(input.pageId);
  const pdfDataId = sanitizeId(input.pdfDataId);
  if (!pageId && !pdfDataId) return null;

  const entry = normalizePdfReadingPosition(input);
  if (!entry) return null;

  const state = readState(storage);
  if (pageId) {
    upsertLruEntry(state.pageOrder, state.byPageId, pageId, entry);
  }
  if (pdfDataId) {
    upsertLruEntry(state.pdfOrder, state.byPdfDataId, pdfDataId, entry);
  }
  writeState(state, storage);
  return entry;
}

/** Look up saved PDF reading position (`pageId` preferred, `pdfDataId` fallback), clamping to `maxPages`. */
export function getPdfReadingPosition(
  lookup: PdfReadingPositionLookup & { maxPages?: number },
  storage: StorageLike | null = getDefaultStorage(),
): PdfReadingPosition | null {
  const pageId = sanitizeId(lookup.pageId);
  const pdfDataId = sanitizeId(lookup.pdfDataId);
  if (!pageId && !pdfDataId) return null;

  const state = readState(storage);
  const raw = (pageId ? state.byPageId[pageId] : undefined)
    ?? (pdfDataId ? state.byPdfDataId[pdfDataId] : undefined);
  if (!raw) return null;

  return normalizePdfReadingPosition({
    ...raw,
    maxPages: lookup.maxPages,
  });
}

export function getStoredPdfReadingPositionCounts(
  storage: StorageLike | null = getDefaultStorage(),
): { pageCount: number; pdfCount: number } {
  const state = readState(storage);
  return {
    pageCount: state.pageOrder.length,
    pdfCount: state.pdfOrder.length,
  };
}

export function clearPdfReadingPositions(storage: StorageLike | null = getDefaultStorage()): void {
  if (!storage) return;
  try {
    storage.removeItem(PDF_READING_POSITION_STORAGE_KEY);
  } catch {
    // ignore
  }
}
