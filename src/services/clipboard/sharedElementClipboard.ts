import type { BoundingBox, ImageObject, Shape, Stroke, TextObject } from '../../components/notebook/engine/drawingTypes.ts';

export interface SharedElementClipboardPayload {
  type: 'panvas/elements';
  strokes: Stroke[];
  shapes: Shape[];
  texts: TextObject[];
  images: ImageObject[];
}

export interface OsClipboardFingerprint {
  imageSha256: string | null;
  imageByteLength: number;
  textSha256: string | null;
  htmlSha256: string | null;
  sequenceNumber: number | null;
  unavailable?: boolean;
}

export interface ClipboardSheetBounds {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface SharedElementClipboardEntry {
  nonce: string;
  copiedAt: number;
  sourceKind: 'notebook' | 'pdf';
  sourcePageId: string | null;
  sourceBounds: BoundingBox;
  sourceSheetBounds: ClipboardSheetBounds | null;
  payload: SharedElementClipboardPayload;
  osFingerprintAtCopy: OsClipboardFingerprint;
  wroteOsPng: boolean;
  pinnedImageIds: string[];
}

export interface ClipboardValidationResult {
  snapshot: SharedElementClipboardPayload | null;
  error?: 'empty' | 'too_many_objects' | 'too_large' | 'invalid';
}

export const MAX_CLIPBOARD_OBJECTS = 20_000;
export const MAX_CLIPBOARD_BYTES = 32 * 1024 * 1024;
const MAX_PINNED_BACKUP_IMAGES = 16;
const MAX_PINNED_BACKUP_BYTES = 32 * 1024 * 1024;

interface PinnedImageBackup {
  data: ArrayBuffer;
  mimeType: string;
  fileName: string;
  byteLength: number;
}

let activeEntry: SharedElementClipboardEntry | null = null;
const pinnedImageBackups = new Map<string, PinnedImageBackup>();
let pinnedBackupTotalBytes = 0;

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function validClipboardObject(value: unknown, type: string): boolean {
  if (!value || typeof value !== 'object') return false;
  const obj = value as Record<string, unknown>;
  if (obj.type !== type || typeof obj.id !== 'string') return false;
  if (type === 'stroke') {
    return Array.isArray(obj.points)
      && obj.points.length > 0
      && obj.points.length <= 50_000
      && obj.points.every(p => p && finite((p as { x?: unknown }).x) && finite((p as { y?: unknown }).y));
  }
  return finite(obj.x) && finite(obj.y);
}

export function validateClipboardSnapshot(value: unknown): ClipboardValidationResult {
  if (!value || typeof value !== 'object') return { snapshot: null, error: 'invalid' };
  const raw = value as Record<string, unknown>;
  if (raw.type !== 'panvas/elements') return { snapshot: null, error: 'invalid' };
  const strokes = Array.isArray(raw.strokes) ? raw.strokes.filter(item => validClipboardObject(item, 'stroke')) as Stroke[] : [];
  const shapes = Array.isArray(raw.shapes) ? raw.shapes.filter(item => validClipboardObject(item, 'shape')) as Shape[] : [];
  const texts = Array.isArray(raw.texts) ? raw.texts.filter(item => validClipboardObject(item, 'text')) as TextObject[] : [];
  const images = Array.isArray(raw.images) ? raw.images.filter(item => validClipboardObject(item, 'image')) as ImageObject[] : [];
  const totalCount = strokes.length + shapes.length + texts.length + images.length;
  if (totalCount === 0) return { snapshot: null, error: 'empty' };
  if (totalCount > MAX_CLIPBOARD_OBJECTS) return { snapshot: null, error: 'too_many_objects' };
  const result: SharedElementClipboardPayload = { type: 'panvas/elements', strokes, shapes, texts, images };
  let serializedLength = 0;
  try {
    serializedLength = JSON.stringify(result).length;
  } catch {
    return { snapshot: null, error: 'invalid' };
  }
  if (serializedLength > MAX_CLIPBOARD_BYTES) return { snapshot: null, error: 'too_large' };
  return { snapshot: structuredClone(result) };
}

export function computePayloadBounds(payload: SharedElementClipboardPayload): BoundingBox | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const expand = (x0: number, y0: number, x1: number, y1: number) => {
    if (x0 < minX) minX = x0;
    if (y0 < minY) minY = y0;
    if (x1 > maxX) maxX = x1;
    if (y1 > maxY) maxY = y1;
  };
  for (const stroke of payload.strokes) {
    const pad = Math.max(2, (stroke.thickness || 2) / 2);
    for (const p of stroke.points) {
      expand(p.x - pad, p.y - pad, p.x + pad, p.y + pad);
    }
  }
  for (const shape of payload.shapes) {
    const x0 = Math.min(shape.x, shape.x + shape.width);
    const y0 = Math.min(shape.y, shape.y + shape.height);
    const x1 = Math.max(shape.x, shape.x + shape.width);
    const y1 = Math.max(shape.y, shape.y + shape.height);
    expand(x0, y0, x1, y1);
  }
  for (const text of payload.texts) {
    expand(text.x, text.y, text.x + Math.max(20, text.width || 200), text.y + Math.max(20, text.height || 60));
  }
  for (const img of payload.images) {
    expand(img.x, img.y, img.x + Math.max(10, img.width || 100), img.y + Math.max(10, img.height || 100));
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return null;
  return { x: minX, y: minY, width: Math.max(1, maxX - minX), height: Math.max(1, maxY - minY) };
}

async function sha256Hex(input: ArrayBuffer | Uint8Array | string): Promise<string> {
  const bytes = typeof input === 'string'
    ? new TextEncoder().encode(input)
    : input instanceof Uint8Array
      ? input
      : new Uint8Array(input);
  if (typeof crypto !== 'undefined' && crypto.subtle?.digest) {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const digest = await crypto.subtle.digest('SHA-256', copy.buffer);
    return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
  }
  // Deterministic FNV-1a fallback for minimal non-WebCrypto test runtimes.
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5;
  for (let i = 0; i < bytes.byteLength; i += 1) {
    h1 = Math.imul(h1 ^ bytes[i], 0x01000193);
    h2 = Math.imul(h2 ^ bytes[bytes.byteLength - 1 - i], 0x01000193);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}:${bytes.byteLength}`;
}

export function emptyOsFingerprint(unavailable = false): OsClipboardFingerprint {
  return {
    imageSha256: null,
    imageByteLength: 0,
    textSha256: null,
    htmlSha256: null,
    sequenceNumber: null,
    ...(unavailable ? { unavailable: true } : {}),
  };
}

export function fingerprintsEqual(a: OsClipboardFingerprint, b: OsClipboardFingerprint): boolean {
  if (a.unavailable || b.unavailable) return true;
  if (a.sequenceNumber !== null && b.sequenceNumber !== null) {
    return a.sequenceNumber === b.sequenceNumber;
  }
  return a.imageSha256 === b.imageSha256
    && a.imageByteLength === b.imageByteLength
    && a.textSha256 === b.textSha256
    && a.htmlSha256 === b.htmlSha256;
}

export async function captureOsClipboardFingerprint(): Promise<OsClipboardFingerprint> {
  try {
    const nativeFp = typeof window !== 'undefined' ? window.panvas?.clipboard?.getFingerprint : undefined;
    if (typeof nativeFp === 'function') {
      const fp = await nativeFp();
      if (fp) return fp;
    }
  } catch {
    // Fall through to web clipboard inspection
  }

  if (typeof navigator === 'undefined' || !navigator.clipboard) {
    return emptyOsFingerprint(true);
  }

  let imageSha256: string | null = null;
  let imageByteLength = 0;
  let textSha256: string | null = null;
  let htmlSha256: string | null = null;
  let readSucceeded = false;

  if (typeof navigator.clipboard.read === 'function') {
    try {
      const items = await navigator.clipboard.read();
      readSucceeded = true;
      for (const item of items) {
        if (!imageSha256) {
          const imgType = item.types.find(t => t.startsWith('image/'));
          if (imgType) {
            const blob = await item.getType(imgType);
            const buf = await blob.arrayBuffer();
            imageByteLength = buf.byteLength;
            imageSha256 = await sha256Hex(buf);
          }
        }
        if (!textSha256 && item.types.includes('text/plain')) {
          const text = await (await item.getType('text/plain')).text();
          if (text.length > 0) textSha256 = await sha256Hex(text);
        }
        if (!htmlSha256 && item.types.includes('text/html')) {
          const html = await (await item.getType('text/html')).text();
          if (html.length > 0) htmlSha256 = await sha256Hex(html);
        }
      }
    } catch {
      // Fallback to readText below
    }
  }

  if (!readSucceeded && typeof navigator.clipboard.readText === 'function') {
    try {
      const text = await navigator.clipboard.readText();
      readSucceeded = true;
      if (text.length > 0) textSha256 = await sha256Hex(text);
    } catch {
      return emptyOsFingerprint(true);
    }
  }

  if (!readSucceeded) return emptyOsFingerprint(true);
  return { imageSha256, imageByteLength, textSha256, htmlSha256, sequenceNumber: null };
}

export async function captureClipboardEventFingerprint(dataTransfer: DataTransfer | null | undefined): Promise<OsClipboardFingerprint> {
  // Prefer Electron's native clipboard fingerprint when available so it uses
  // the exact same raw-bitmap hash domain captured during copySelection().
  const nativeFp = typeof window !== 'undefined' ? window.panvas?.clipboard?.getFingerprint : undefined;
  if (typeof nativeFp === 'function') {
    try {
      const fp = await nativeFp();
      if (fp) return fp;
    } catch {
      // Fall back to DataTransfer hashing
    }
  }
  if (!dataTransfer) return emptyOsFingerprint(true);

  let imageSha256: string | null = null;
  let imageByteLength = 0;
  const items = Array.from(dataTransfer.items ?? []);
  const imgItem = items.find(i => i.type.startsWith('image/'));
  const imgFile = imgItem?.getAsFile() ?? Array.from(dataTransfer.files ?? []).find(f => f.type.startsWith('image/')) ?? null;
  if (imgFile) {
    try {
      const buf = await imgFile.arrayBuffer();
      imageByteLength = buf.byteLength;
      imageSha256 = await sha256Hex(buf);
    } catch {
      // Ignore unreadable file
    }
  }
  const plainText = dataTransfer.getData('text/plain') || '';
  const htmlText = dataTransfer.getData('text/html') || '';
  const textSha256 = plainText.length > 0 ? await sha256Hex(plainText) : null;
  const htmlSha256 = htmlText.length > 0 ? await sha256Hex(htmlText) : null;
  return { imageSha256, imageByteLength, textSha256, htmlSha256, sequenceNumber: null };
}

function storePinnedImageBackup(fileId: string, backup: PinnedImageBackup): void {
  if (backup.byteLength <= 0 || backup.byteLength > MAX_PINNED_BACKUP_BYTES) return;
  const prev = pinnedImageBackups.get(fileId);
  if (prev) {
    pinnedBackupTotalBytes = Math.max(0, pinnedBackupTotalBytes - prev.byteLength);
    pinnedImageBackups.delete(fileId);
  }
  while (
    pinnedImageBackups.size > 0
    && (pinnedImageBackups.size >= MAX_PINNED_BACKUP_IMAGES || pinnedBackupTotalBytes + backup.byteLength > MAX_PINNED_BACKUP_BYTES)
  ) {
    const oldest = pinnedImageBackups.keys().next().value;
    if (!oldest) break;
    const removed = pinnedImageBackups.get(oldest);
    if (removed) pinnedBackupTotalBytes = Math.max(0, pinnedBackupTotalBytes - removed.byteLength);
    pinnedImageBackups.delete(oldest);
  }
  pinnedImageBackups.set(fileId, backup);
  pinnedBackupTotalBytes += backup.byteLength;
}

export interface ClipboardImageStorageBridge {
  getImage: (fileId: string) => Promise<{ data?: ArrayBuffer; mimeType?: string; fileName?: string } | null | undefined>;
  storeImage: (
    userId: string | null,
    ownerId: string,
    fileName: string,
    mimeType: string,
    data: ArrayBuffer,
    workspaceId?: string,
  ) => Promise<{ id: string } | null | undefined>;
  primeImage?: (fileId: string) => void;
}

export async function pinClipboardImages(
  images: readonly ImageObject[],
  storage?: ClipboardImageStorageBridge,
): Promise<void> {
  if (images.length === 0 || !storage) return;
  const uniqueIds = [...new Set(images.map(img => img.fileId).filter(Boolean))];
  await Promise.all(uniqueIds.map(async (fileId) => {
    try {
      storage.primeImage?.(fileId);
      const stored = await storage.getImage(fileId);
      if (stored?.data && stored.data.byteLength > 0) {
        storePinnedImageBackup(fileId, {
          data: stored.data.slice(0),
          mimeType: stored.mimeType || 'image/png',
          fileName: stored.fileName || `${fileId}.png`,
          byteLength: stored.data.byteLength,
        });
      }
    } catch {
      // Best-effort asset survival backup
    }
  }));
}

export async function ensureClipboardImagesRestored(
  payload: SharedElementClipboardPayload,
  target: { userId: string | null; ownerId: string; workspaceId?: string },
  storage?: ClipboardImageStorageBridge,
): Promise<SharedElementClipboardPayload> {
  if (payload.images.length === 0 || !storage) return payload;
  const cloned = structuredClone(payload);
  const rehydratedIds = new Map<string, string>();
  for (const img of cloned.images) {
    if (!img.fileId) continue;
    const remapped = rehydratedIds.get(img.fileId);
    if (remapped) {
      img.fileId = remapped;
      continue;
    }
    let exists = false;
    try {
      const stored = await storage.getImage(img.fileId);
      exists = Boolean(stored?.data && stored.data.byteLength > 0);
    } catch {
      exists = false;
    }
    if (exists) continue;
    const backup = pinnedImageBackups.get(img.fileId);
    if (!backup) continue;
    try {
      const restored = await storage.storeImage(
        target.userId,
        target.ownerId,
        backup.fileName,
        backup.mimeType,
        backup.data.slice(0),
        target.workspaceId,
      );
      if (restored?.id) {
        rehydratedIds.set(img.fileId, restored.id);
        img.fileId = restored.id;
        storage.primeImage?.(restored.id);
      }
    } catch {
      // Keep original fileId if re-store fails
    }
  }
  return cloned;
}

export function setSharedElementClipboardEntry(entry: SharedElementClipboardEntry): void {
  activeEntry = entry;
}

export function updateSharedElementClipboardOsState(
  nonce: string,
  osFingerprintAtCopy: OsClipboardFingerprint,
  wroteOsPng: boolean,
): void {
  if (!activeEntry || activeEntry.nonce !== nonce) return;
  activeEntry = { ...activeEntry, osFingerprintAtCopy, wroteOsPng };
}

export function getSharedElementClipboardEntry(): SharedElementClipboardEntry | null {
  return activeEntry;
}

export function hasSharedElementClipboard(): boolean {
  return activeEntry !== null;
}

export function clearSharedElementClipboard(): void {
  activeEntry = null;
}

export function shouldPreferInternalClipboard(liveFingerprint: OsClipboardFingerprint): boolean {
  if (!activeEntry) return false;
  if (liveFingerprint.unavailable || activeEntry.osFingerprintAtCopy.unavailable) {
    return true;
  }
  if (fingerprintsEqual(liveFingerprint, activeEntry.osFingerprintAtCopy)) {
    return true;
  }
  // External OS clipboard changed after our internal copy; external OS wins.
  activeEntry = null;
  return false;
}

export function computeSharedPastePlacement(options: {
  entry: SharedElementClipboardEntry;
  targetPageId: string | null;
  targetSheetBounds: ClipboardSheetBounds | null;
  samePagePasteCount: number;
  getInsertionPoint?: (width: number, height: number) => { x: number; y: number };
}): { x: number; y: number } {
  const { entry, targetPageId, targetSheetBounds, samePagePasteCount, getInsertionPoint } = options;
  const src = entry.sourceBounds;
  const clampToSheet = (x: number, y: number): { x: number; y: number } => {
    if (!targetSheetBounds) return { x, y };
    const maxX = Math.max(targetSheetBounds.left, targetSheetBounds.left + targetSheetBounds.width - src.width);
    const maxY = Math.max(targetSheetBounds.top, targetSheetBounds.top + targetSheetBounds.height - src.height);
    return {
      x: Math.max(targetSheetBounds.left, Math.min(maxX, x)),
      y: Math.max(targetSheetBounds.top, Math.min(maxY, y)),
    };
  };

  const isSamePage = (Boolean(entry.sourcePageId && targetPageId) && entry.sourcePageId === targetPageId)
    || (!entry.sourcePageId && !targetPageId);
  if (isSamePage) {
    const offset = 20 * Math.max(1, samePagePasteCount);
    return clampToSheet(src.x + offset, src.y + offset);
  }

  if (targetSheetBounds) {
    const overlapX = Math.min(src.x + src.width, targetSheetBounds.left + targetSheetBounds.width) - Math.max(src.x, targetSheetBounds.left);
    const overlapY = Math.min(src.y + src.height, targetSheetBounds.top + targetSheetBounds.height) - Math.max(src.y, targetSheetBounds.top);
    const fitsHorizontally = src.x >= targetSheetBounds.left && src.x + src.width <= targetSheetBounds.left + targetSheetBounds.width;
    const fitsVertically = src.y >= targetSheetBounds.top && src.y + src.height <= targetSheetBounds.top + targetSheetBounds.height;
    if (overlapX >= 32 && overlapY >= 32 && fitsHorizontally && fitsVertically) {
      return { x: src.x, y: src.y };
    }
  }

  if (getInsertionPoint) {
    const pt = getInsertionPoint(src.width, src.height);
    return clampToSheet(pt.x, pt.y);
  }
  return clampToSheet(src.x, src.y);
}
