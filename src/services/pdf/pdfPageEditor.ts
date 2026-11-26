import {
  createEmptyDrawingData,
  type DrawingData,
  type ImageObject,
  type NotebookObject,
  type Shape,
  type Stroke,
  type TextObject,
} from '../../components/notebook/engine/drawingTypes.ts';
import {
  sourceRectToVisual,
  sourceToVisual,
  type PdfPageDimensions,
} from '../../components/notebook/engine/pdfCoordinates.ts';
import { pdfAnnotationStorageId } from '../../lib/pdfAnnotationStorage.ts';
import type { PdfPageRotation, PdfPageState } from '../../types/notebook.ts';

export const DEFAULT_BLANK_PDF_PAGE_SIZE = { width: 595, height: 842 } as const; // A4 in PDF points

export type PdfPageEditOperation =
  | { type: 'reorder'; fromIndex: number; toIndex: number } // 0-based indices
  | { type: 'rotate'; pageNumber: number; deltaDegrees: 90 | -90 } // 1-based page
  | { type: 'insert-blank'; pageNumber: number; position: 'before' | 'after' } // 1-based page
  | { type: 'insert-pdf'; pageNumber: number; position: 'before' | 'after'; externalBytes: Uint8Array; externalPageCount?: number }
  | { type: 'duplicate'; pageNumber: number } // 1-based page
  | { type: 'delete'; pageNumber: number }; // 1-based page

export interface PdfAnnotationRemapEntry {
  newPageNumber: number; // 1-based
  sourcePageNumber: number | null; // null for newly inserted blank or external PDF pages
  cloneIds: boolean;
  rotateDelta?: 90 | 270;
}

export interface PdfAnnotationRemapPlan {
  oldPageCount: number;
  newPageCount: number;
  entries: PdfAnnotationRemapEntry[];
  clearedTrailingPages: number[];
  nextActivePage: number;
  pageOneChanged: boolean;
}

export interface PdfPageEditUndoSnapshot {
  description: string;
  previousPdfBytes: Uint8Array;
  previousPageCount: number;
  previousPageNumber: number;
  previousAnnotations: Record<number, DrawingData | null>;
  previousBookmarkedPages: number[];
  previousPageState?: PdfPageState;
}

let freshIdSeq = 0;
function nextFreshId(prefix: string): string {
  freshIdSeq += 1;
  return `${prefix}-${Date.now().toString(36)}-${freshIdSeq}-${Math.random().toString(36).slice(2, 6)}`;
}

/**
 * Pure deterministic remapping planner for PDF page editing operations.
 * Maps every surviving 1-based source page to its new 1-based page index, marks
 * cloned pages for fresh ID regeneration, records rotation deltas, and lists
 * trailing orphaned annotation slots to clear.
 */
export function planPdfAnnotationRemap(
  oldPageCount: number,
  operation: PdfPageEditOperation,
  currentPage = 1,
): PdfAnnotationRemapPlan {
  if (!Number.isInteger(oldPageCount) || oldPageCount < 1) {
    throw new Error('PDF must have at least 1 page.');
  }
  const safeCurrent = Math.max(1, Math.min(oldPageCount, Math.round(currentPage)));
  const base: Array<{ sourcePageNumber: number | null; cloneIds: boolean; rotateDelta?: 90 | 270 }> =
    Array.from({ length: oldPageCount }, (_, i) => ({
      sourcePageNumber: i + 1,
      cloneIds: false,
    }));

  let nextActivePage = safeCurrent;
  let pageOneChanged = false;

  switch (operation.type) {
    case 'reorder': {
      const from = Math.round(operation.fromIndex);
      const to = Math.round(operation.toIndex);
      if (from < 0 || from >= oldPageCount || to < 0 || to >= oldPageCount) {
        throw new Error('Reorder page index out of bounds.');
      }
      if (from !== to) {
        const [moved] = base.splice(from, 1);
        base.splice(to, 0, moved);
        if (from === 0 || to === 0) pageOneChanged = true;
        const trackedIdx = base.findIndex((item) => item.sourcePageNumber === safeCurrent);
        nextActivePage = trackedIdx >= 0 ? trackedIdx + 1 : safeCurrent;
      }
      break;
    }

    case 'rotate': {
      const pageNum = Math.round(operation.pageNumber);
      if (pageNum < 1 || pageNum > oldPageCount) {
        throw new Error(`Page ${pageNum} does not exist.`);
      }
      const delta: 90 | 270 = operation.deltaDegrees === -90 ? 270 : 90;
      base[pageNum - 1] = { ...base[pageNum - 1], rotateDelta: delta };
      if (pageNum === 1) pageOneChanged = true;
      nextActivePage = safeCurrent;
      break;
    }

    case 'insert-blank': {
      const anchor = Math.max(1, Math.min(oldPageCount, Math.round(operation.pageNumber)));
      const insertIdx = operation.position === 'before' ? anchor - 1 : anchor;
      base.splice(insertIdx, 0, { sourcePageNumber: null, cloneIds: false });
      if (insertIdx === 0) pageOneChanged = true;
      nextActivePage = insertIdx + 1;
      break;
    }

    case 'insert-pdf': {
      const addedCount = Math.max(0, Math.round(operation.externalPageCount ?? 0));
      if (addedCount < 1) {
        throw new Error('Selected PDF has no pages to insert.');
      }
      const anchor = Math.max(1, Math.min(oldPageCount, Math.round(operation.pageNumber)));
      const insertIdx = operation.position === 'before' ? anchor - 1 : anchor;
      const inserted = Array.from({ length: addedCount }, () => ({
        sourcePageNumber: null as number | null,
        cloneIds: false,
      }));
      base.splice(insertIdx, 0, ...inserted);
      if (insertIdx === 0) pageOneChanged = true;
      nextActivePage = insertIdx + 1;
      break;
    }

    case 'duplicate': {
      const pageNum = Math.round(operation.pageNumber);
      if (pageNum < 1 || pageNum > oldPageCount) {
        throw new Error(`Page ${pageNum} does not exist.`);
      }
      base.splice(pageNum, 0, { sourcePageNumber: pageNum, cloneIds: true });
      nextActivePage = pageNum + 1;
      break;
    }

    case 'delete': {
      if (oldPageCount <= 1) {
        throw new Error('Cannot delete the last remaining page of a PDF.');
      }
      const pageNum = Math.round(operation.pageNumber);
      if (pageNum < 1 || pageNum > oldPageCount) {
        throw new Error(`Page ${pageNum} does not exist.`);
      }
      base.splice(pageNum - 1, 1);
      if (pageNum === 1) pageOneChanged = true;
      if (safeCurrent === pageNum) {
        nextActivePage = Math.min(pageNum, base.length);
      } else if (safeCurrent > pageNum) {
        nextActivePage = safeCurrent - 1;
      } else {
        nextActivePage = safeCurrent;
      }
      break;
    }
  }

  const newPageCount = base.length;
  const entries: PdfAnnotationRemapEntry[] = base.map((item, idx) => ({
    newPageNumber: idx + 1,
    sourcePageNumber: item.sourcePageNumber,
    cloneIds: item.cloneIds,
    ...(item.rotateDelta ? { rotateDelta: item.rotateDelta } : {}),
  }));

  const clearedTrailingPages: number[] = [];
  for (let p = newPageCount + 1; p <= oldPageCount; p += 1) {
    clearedTrailingPages.push(p);
  }

  return {
    oldPageCount,
    newPageCount,
    entries,
    clearedTrailingPages,
    nextActivePage: Math.max(1, Math.min(newPageCount, nextActivePage)),
    pageOneChanged,
  };
}

/** Deep-clone a DrawingData payload assigning fresh IDs to all objects so duplicates stay independent. */
export function cloneDrawingDataWithFreshIds(drawing: DrawingData): DrawingData {
  const cloned = structuredClone(drawing);
  if (Array.isArray(cloned.objects)) {
    cloned.objects = cloned.objects.map((obj) => ({
      ...obj,
      id: nextFreshId(obj.type),
    }));
  }
  if (Array.isArray(cloned.strokes)) {
    cloned.strokes = cloned.strokes.map((stroke) => ({ ...stroke, id: nextFreshId('stroke') }));
  }
  if (Array.isArray(cloned.shapes)) {
    cloned.shapes = cloned.shapes.map((shape) => ({ ...shape, id: nextFreshId('shape') }));
  }
  return cloned;
}

function rotateObjectByDelta(
  obj: NotebookObject,
  dimensions: PdfPageDimensions,
  delta: 90 | 270,
): NotebookObject {
  const angleRad = delta === 90 ? Math.PI / 2 : -Math.PI / 2;
  if (obj.type === 'stroke') {
    const stroke = obj as Stroke;
    const points = stroke.points.map((pt) => {
      const mapped = sourceToVisual({ x: pt.x, y: pt.y }, dimensions, delta);
      return { ...pt, x: mapped.x, y: mapped.y };
    });
    const nextStroke: Stroke = { ...stroke, points };
    if (stroke.inkClip && stroke.points.length > 0) {
      const orig0 = stroke.points[0];
      const new0 = points[0];
      nextStroke.inkClip = stroke.inkClip.map((poly) =>
        poly.map((ring) =>
          ring.map(([dx, dy]) => {
            const abs = sourceToVisual({ x: orig0.x + dx, y: orig0.y + dy }, dimensions, delta);
            return [abs.x - new0.x, abs.y - new0.y] as [number, number];
          }),
        ),
      );
    }
    return nextStroke;
  }

  if (obj.type === 'shape') {
    const shape = obj as Shape;
    if (shape.shapeType === 'line' || shape.shapeType === 'arrow' || shape.shapeType === 'double-arrow') {
      const p1 = sourceToVisual({ x: shape.x, y: shape.y }, dimensions, delta);
      const p2 = sourceToVisual({ x: shape.x + shape.width, y: shape.y + shape.height }, dimensions, delta);
      return { ...shape, x: p1.x, y: p1.y, width: p2.x - p1.x, height: p2.y - p1.y };
    }
    const rect = sourceRectToVisual(
      { x: shape.x, y: shape.y, width: shape.width, height: shape.height },
      dimensions,
      delta,
    );
    return {
      ...shape,
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
      rotation: (shape.rotation ?? 0) + angleRad,
    };
  }

  if (obj.type === 'image') {
    const img = obj as ImageObject;
    const rect = sourceRectToVisual(
      { x: img.x, y: img.y, width: img.width, height: img.height },
      dimensions,
      delta,
    );
    return {
      ...img,
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
      rotation: (img.rotation ?? 0) + angleRad,
    };
  }

  // TextObject
  const txt = obj as TextObject;
  const h = txt.height ?? 60;
  const rect = sourceRectToVisual({ x: txt.x, y: txt.y, width: txt.width, height: h }, dimensions, delta);
  return {
    ...txt,
    x: rect.x,
    y: rect.y,
    width: Math.max(60, txt.width),
    ...(txt.height !== undefined ? { height: rect.height } : {}),
    rotation: (txt.rotation ?? 0) + angleRad,
  };
}

/**
 * Transform persisted annotation coordinates on a PDF page when that page's
 * `/Rotate` dictionary entry is permanently rotated by 90° CW (`90`) or 90° CCW (`270`).
 */
export function rotateDrawingDataCoordinates(
  drawing: DrawingData,
  dimensions: PdfPageDimensions,
  delta: 90 | 270,
): DrawingData {
  const next = structuredClone(drawing);
  if (Array.isArray(next.objects)) {
    next.objects = next.objects.map((obj) => rotateObjectByDelta(obj, dimensions, delta));
  }
  if (Array.isArray(next.strokes)) {
    next.strokes = next.strokes.map((s) => rotateObjectByDelta(s, dimensions, delta) as Stroke);
  }
  if (Array.isArray(next.shapes)) {
    next.shapes = next.shapes.map((s) => rotateObjectByDelta(s, dimensions, delta) as Shape);
  }
  return next;
}

/** Remap 1-based bookmarked page numbers through a PdfAnnotationRemapPlan. */
export function remapPdfBookmarkPages(
  bookmarkedPages: ReadonlyArray<number>,
  plan: PdfAnnotationRemapPlan,
): number[] {
  const bmSet = new Set(bookmarkedPages);
  const next: number[] = [];
  for (const entry of plan.entries) {
    if (entry.sourcePageNumber !== null && !entry.cloneIds && bmSet.has(entry.sourcePageNumber)) {
      next.push(entry.newPageNumber);
    }
  }
  return next;
}

export interface BinaryEditResult {
  bytes: Uint8Array;
  oldPageCount: number;
  newPageCount: number;
  externalPageCount?: number;
  rotatedPageOldDimensions?: PdfPageDimensions;
}

/**
 * Apply a page-level edit directly to PDF binary bytes using dynamically loaded `pdf-lib`.
 *
 * Always rebuilds through a fresh `PDFDocument.create()` + `copyPages()` and saves with
 * `{ useObjectStreams: false, addDefaultPage: false, updateFieldAppearances: false }` so
 * complex real-world PDFs (e.g. Microsoft OneNote / Word exports with object streams or
 * nested page trees) never suffer in-place XRef/PageTree corruption or silent 1-page blank
 * fallbacks. Reloads and verifies the output page count before returning.
 */
export async function applyPdfBinaryPageEdit(
  originalBytes: ArrayBuffer | Uint8Array,
  operation: PdfPageEditOperation,
): Promise<BinaryEditResult> {
  const { PDFDocument, degrees } = await import('pdf-lib');
  const safeInput =
    originalBytes instanceof Uint8Array
      ? originalBytes.slice()
      : new Uint8Array(originalBytes.slice(0));
  if (safeInput.byteLength === 0) {
    throw new Error('PDF file data is empty or unavailable.');
  }

  const srcDoc = await PDFDocument.load(safeInput, { ignoreEncryption: false });
  const oldPageCount = srcDoc.getPageCount();
  if (oldPageCount < 1) {
    throw new Error('PDF document has no pages.');
  }

  const allIndices = Array.from({ length: oldPageCount }, (_, i) => i);
  const outDoc = await PDFDocument.create();
  let rotatedPageOldDimensions: PdfPageDimensions | undefined;
  let externalPageCount: number | undefined;
  let expectedPageCount = oldPageCount;
  let expectedRotatedPageIndex: number | undefined;
  let expectedRotatedAngle: number | undefined;

  switch (operation.type) {
    case 'reorder': {
      const from = Math.round(operation.fromIndex);
      const to = Math.round(operation.toIndex);
      if (from < 0 || from >= oldPageCount || to < 0 || to >= oldPageCount) {
        throw new Error('Reorder page index out of bounds.');
      }
      const order = [...allIndices];
      if (from !== to) {
        const [moved] = order.splice(from, 1);
        order.splice(to, 0, moved);
      }
      const copied = await outDoc.copyPages(srcDoc, order);
      for (const p of copied) outDoc.addPage(p);
      expectedPageCount = oldPageCount;
      break;
    }

    case 'rotate': {
      const idx = Math.round(operation.pageNumber) - 1;
      if (idx < 0 || idx >= oldPageCount) {
        throw new Error(`Page ${operation.pageNumber} does not exist.`);
      }
      const srcPage = srcDoc.getPage(idx);
      const currentDeg = ((srcPage.getRotation().angle % 360) + 360) % 360;
      const rawSize = srcPage.getSize();
      rotatedPageOldDimensions =
        currentDeg === 90 || currentDeg === 270
          ? { width: rawSize.height, height: rawSize.width }
          : { width: rawSize.width, height: rawSize.height };
      const nextDeg = (((currentDeg + operation.deltaDegrees) % 360) + 360) % 360;

      const copied = await outDoc.copyPages(srcDoc, allIndices);
      for (let i = 0; i < copied.length; i += 1) {
        const p = copied[i];
        if (i === idx) p.setRotation(degrees(nextDeg));
        outDoc.addPage(p);
      }
      expectedPageCount = oldPageCount;
      expectedRotatedPageIndex = idx;
      expectedRotatedAngle = nextDeg;
      break;
    }

    case 'insert-blank': {
      const anchorIdx = Math.max(0, Math.min(oldPageCount - 1, Math.round(operation.pageNumber) - 1));
      const insertIdx = operation.position === 'before' ? anchorIdx : anchorIdx + 1;
      const refPage = srcDoc.getPage(anchorIdx);
      const refSize = refPage?.getSize();
      const refDeg = refPage ? ((refPage.getRotation().angle % 360) + 360) % 360 : 0;
      const rawW = refSize && Number.isFinite(refSize.width) && refSize.width > 0
        ? refSize.width
        : DEFAULT_BLANK_PDF_PAGE_SIZE.width;
      const rawH = refSize && Number.isFinite(refSize.height) && refSize.height > 0
        ? refSize.height
        : DEFAULT_BLANK_PDF_PAGE_SIZE.height;
      const [width, height] = refDeg === 90 || refDeg === 270 ? [rawH, rawW] : [rawW, rawH];

      const copied = await outDoc.copyPages(srcDoc, allIndices);
      for (let i = 0; i < insertIdx; i += 1) outDoc.addPage(copied[i]);
      outDoc.addPage([width, height]);
      for (let i = insertIdx; i < copied.length; i += 1) outDoc.addPage(copied[i]);
      expectedPageCount = oldPageCount + 1;
      break;
    }

    case 'insert-pdf': {
      const extSafe = operation.externalBytes.slice();
      if (extSafe.byteLength === 0) {
        throw new Error('The selected PDF is empty.');
      }
      const extDoc = await PDFDocument.load(extSafe, { ignoreEncryption: false });
      externalPageCount = extDoc.getPageCount();
      if (externalPageCount < 1) {
        throw new Error('The selected PDF has no pages to insert.');
      }
      const anchorIdx = Math.max(0, Math.min(oldPageCount - 1, Math.round(operation.pageNumber) - 1));
      const insertIdx = operation.position === 'before' ? anchorIdx : anchorIdx + 1;

      const srcCopied = await outDoc.copyPages(srcDoc, allIndices);
      const extCopied = await outDoc.copyPages(extDoc, extDoc.getPageIndices());
      for (let i = 0; i < insertIdx; i += 1) outDoc.addPage(srcCopied[i]);
      for (const p of extCopied) outDoc.addPage(p);
      for (let i = insertIdx; i < srcCopied.length; i += 1) outDoc.addPage(srcCopied[i]);
      expectedPageCount = oldPageCount + externalPageCount;
      break;
    }

    case 'duplicate': {
      const idx = Math.round(operation.pageNumber) - 1;
      if (idx < 0 || idx >= oldPageCount) {
        throw new Error(`Page ${operation.pageNumber} does not exist.`);
      }
      const order = [...allIndices];
      order.splice(idx + 1, 0, idx);
      const copied = await outDoc.copyPages(srcDoc, order);
      for (const p of copied) outDoc.addPage(p);
      expectedPageCount = oldPageCount + 1;
      break;
    }

    case 'delete': {
      if (oldPageCount <= 1) {
        throw new Error('Cannot delete the last remaining page of a PDF.');
      }
      const idx = Math.round(operation.pageNumber) - 1;
      if (idx < 0 || idx >= oldPageCount) {
        throw new Error(`Page ${operation.pageNumber} does not exist.`);
      }
      const order = allIndices.filter((i) => i !== idx);
      const copied = await outDoc.copyPages(srcDoc, order);
      for (const p of copied) outDoc.addPage(p);
      expectedPageCount = oldPageCount - 1;
      break;
    }
  }

  const savedBytes = await outDoc.save({
    useObjectStreams: false,
    addDefaultPage: false,
    updateFieldAppearances: false,
  });

  if (!savedBytes || savedBytes.byteLength === 0) {
    throw new Error('PDF page edit produced an empty file; original PDF was preserved.');
  }

  // Strict post-save verification: never overwrite a stored PDF if page count collapsed.
  const verifyDoc = await PDFDocument.load(savedBytes.slice(), { ignoreEncryption: false });
  const verifiedCount = verifyDoc.getPageCount();
  if (verifiedCount !== expectedPageCount) {
    throw new Error(
      `PDF page edit verification failed (expected ${expectedPageCount} pages, got ${verifiedCount}); original PDF was preserved.`,
    );
  }
  if (expectedRotatedPageIndex !== undefined && expectedRotatedAngle !== undefined) {
    const verifiedAngle = ((verifyDoc.getPage(expectedRotatedPageIndex).getRotation().angle % 360) + 360) % 360;
    if (verifiedAngle !== expectedRotatedAngle) {
      throw new Error('PDF rotation could not be verified; original PDF was preserved.');
    }
  }

  return {
    bytes: savedBytes,
    oldPageCount,
    newPageCount: verifiedCount,
    ...(externalPageCount !== undefined ? { externalPageCount } : {}),
    ...(rotatedPageOldDimensions ? { rotatedPageOldDimensions } : {}),
  };
}

/**
 * Bake any legacy non-canonical `pdfPageState` (custom pageOrder / rotations) into
 * real PDF bytes before performing binary page edits so annotations and binary pages stay 1:1.
 */
async function bakeLegacyPageStateIfNeeded(
  originalBytes: Uint8Array,
  pageState: PdfPageState | undefined,
  pageCount: number,
): Promise<Uint8Array> {
  if (!pageState) return originalBytes;
  const isCanonicalOrder =
    pageState.pageOrder.length === pageCount
    && pageState.pageOrder.every((p, idx) => p === idx + 1);
  const hasRotations = Object.values(pageState.rotations ?? {}).some((r) => Boolean(r));
  if (isCanonicalOrder && !hasRotations) return originalBytes;

  const { PDFDocument, degrees } = await import('pdf-lib');
  const src = await PDFDocument.load(originalBytes.slice(), { ignoreEncryption: false });
  const out = await PDFDocument.create();
  const order = pageState.pageOrder.length === pageCount
    ? pageState.pageOrder
    : Array.from({ length: pageCount }, (_, i) => i + 1);
  const copied = await out.copyPages(src, order.map((p) => p - 1));
  copied.forEach((p, idx) => {
    const srcPageNum = order[idx];
    const extraRot = (pageState.rotations?.[srcPageNum] ?? 0) as PdfPageRotation;
    if (extraRot) {
      const cur = ((p.getRotation().angle % 360) + 360) % 360;
      p.setRotation(degrees((cur + extraRot) % 360));
    }
    out.addPage(p);
  });
  return out.save({
    useObjectStreams: false,
    addDefaultPage: false,
    updateFieldAppearances: false,
  });
}

export interface ExecutePdfPageEditParams {
  userId: string | null;
  workspaceId: string;
  notebookId: string;
  ownerPageId: string;
  pdfDataId: string;
  fileName: string;
  currentPage: number;
  currentPageCount: number;
  operation: PdfPageEditOperation;
  currentPageState?: PdfPageState;
  currentActiveDrawing?: DrawingData | null;
}

export interface ExecutePdfPageEditResult {
  plan: PdfAnnotationRemapPlan;
  undoSnapshot: PdfPageEditUndoSnapshot;
  nextPageState: PdfPageState;
}

function describePdfEditOperation(op: PdfPageEditOperation): string {
  switch (op.type) {
    case 'reorder': return `Moved page ${op.fromIndex + 1} to position ${op.toIndex + 1}`;
    case 'rotate': return `Rotated page ${op.pageNumber} ${op.deltaDegrees === 90 ? '90° CW' : '90° CCW'}`;
    case 'insert-blank': return `Inserted blank page ${op.position} page ${op.pageNumber}`;
    case 'insert-pdf': return `Inserted PDF pages ${op.position} page ${op.pageNumber}`;
    case 'duplicate': return `Duplicated page ${op.pageNumber}`;
    case 'delete': return `Deleted page ${op.pageNumber}`;
  }
}

export async function executePdfPageEdit(
  params: ExecutePdfPageEditParams,
): Promise<ExecutePdfPageEditResult> {
  const {
    userId,
    workspaceId,
    notebookId,
    ownerPageId,
    pdfDataId,
    fileName,
    currentPage,
    currentPageCount,
    operation,
    currentPageState,
    currentActiveDrawing,
  } = params;

  const [
    { canvasRepository },
    { notebookRepository },
    { evictPdfCoverThumbnail },
    { invalidatePdfSearchCache },
    { useBookmarkStore },
  ] = await Promise.all([
    import('@/repositories/CanvasRepository'),
    import('@/repositories/NotebookRepository'),
    import('@/services/pdf/pdfCoverThumbnail'),
    import('@/services/search/LocalSearchIndex'),
    import('@/stores/bookmarkStore'),
  ]);

  const stored = await canvasRepository.getPdf(userId, pdfDataId);
  if (!stored?.data?.byteLength) {
    throw new Error('PDF file data could not be loaded.');
  }
  const previousPdfBytes = new Uint8Array(stored.data.slice(0));

  // Snapshot all existing annotations before mutating anything
  const previousAnnotations: Record<number, DrawingData | null> = {};
  for (let p = 1; p <= currentPageCount; p += 1) {
    if (p === currentPage && currentActiveDrawing) {
      previousAnnotations[p] = structuredClone(currentActiveDrawing);
    } else {
      const loaded = await notebookRepository
        .loadDrawingData(workspaceId, notebookId, pdfAnnotationStorageId(ownerPageId, p))
        .catch(() => null);
      previousAnnotations[p] = loaded ? structuredClone(loaded as DrawingData) : null;
    }
  }

  // Snapshot bookmarks for this PDF
  const bmStore = useBookmarkStore.getState();
  const docBookmarks = bmStore.getBookmarksForDocument(ownerPageId);
  const previousBookmarkedPages = docBookmarks
    .map((b) => b.pageNumber)
    .filter((n): n is number => typeof n === 'number' && n >= 1);

  const undoSnapshot: PdfPageEditUndoSnapshot = {
    description: describePdfEditOperation(operation),
    previousPdfBytes,
    previousPageCount: currentPageCount,
    previousPageNumber: currentPage,
    previousAnnotations,
    previousBookmarkedPages,
    ...(currentPageState ? { previousPageState: structuredClone(currentPageState) } : {}),
  };

  // Bake legacy visual-only pageState if present so edits are strictly 1:1
  const workingBytes = await bakeLegacyPageStateIfNeeded(previousPdfBytes, currentPageState, currentPageCount);

  // Apply binary PDF edit
  const binaryRes = await applyPdfBinaryPageEdit(workingBytes, operation);
  const resolvedOp: PdfPageEditOperation =
    operation.type === 'insert-pdf'
      ? { ...operation, externalPageCount: binaryRes.externalPageCount }
      : operation;
  const plan = planPdfAnnotationRemap(binaryRes.oldPageCount, resolvedOp, currentPage);

  // Persist updated PDF bytes atomically across Electron IPC and Web Dexie
  const outBuf = binaryRes.bytes.buffer.slice(
    binaryRes.bytes.byteOffset,
    binaryRes.bytes.byteOffset + binaryRes.bytes.byteLength,
  ) as ArrayBuffer;
  await canvasRepository.savePdf(userId, pdfDataId, fileName, outBuf, ownerPageId, workspaceId);

  // Atomically write remapped annotations to their new 1-based storage slots
  for (const entry of plan.entries) {
    const storageId = pdfAnnotationStorageId(ownerPageId, entry.newPageNumber);
    if (entry.sourcePageNumber === null) {
      await notebookRepository.saveDrawingData(
        workspaceId,
        notebookId,
        storageId,
        createEmptyDrawingData(),
        { pdfOwnerPageId: ownerPageId, pdfSourcePage: entry.newPageNumber },
      );
      continue;
    }
    const srcDrawing = previousAnnotations[entry.sourcePageNumber];
    if (!srcDrawing) {
      // Clear target slot if an annotation existed previously at newPageNumber
      if (previousAnnotations[entry.newPageNumber]) {
        await notebookRepository.saveDrawingData(
          workspaceId,
          notebookId,
          storageId,
          createEmptyDrawingData(),
          { pdfOwnerPageId: ownerPageId, pdfSourcePage: entry.newPageNumber },
        );
      }
      continue;
    }
    let nextDrawing = entry.cloneIds ? cloneDrawingDataWithFreshIds(srcDrawing) : structuredClone(srcDrawing);
    if (entry.rotateDelta && binaryRes.rotatedPageOldDimensions) {
      nextDrawing = rotateDrawingDataCoordinates(nextDrawing, binaryRes.rotatedPageOldDimensions, entry.rotateDelta);
    }
    await notebookRepository.saveDrawingData(
      workspaceId,
      notebookId,
      storageId,
      nextDrawing,
      { pdfOwnerPageId: ownerPageId, pdfSourcePage: entry.newPageNumber },
    );
  }

  // Clear orphaned trailing annotation slots beyond newPageCount
  for (const trailingPage of plan.clearedTrailingPages) {
    const storageId = pdfAnnotationStorageId(ownerPageId, trailingPage);
    await notebookRepository.saveDrawingData(
      workspaceId,
      notebookId,
      storageId,
      createEmptyDrawingData(),
      { pdfOwnerPageId: ownerPageId, pdfSourcePage: trailingPage },
    );
  }

  // Reset pdfPageState to canonical order/rotations
  const nextPageState: PdfPageState = {
    version: 1,
    pageOrder: Array.from({ length: plan.newPageCount }, (_, i) => i + 1),
    rotations: {},
  };
  await notebookRepository.setPdfPageState(workspaceId, ownerPageId, nextPageState);

  // Remap PDF bookmarks cleanly
  if (previousBookmarkedPages.length > 0) {
    const nextBookmarks = remapPdfBookmarkPages(previousBookmarkedPages, plan);
    await bmStore.deleteBookmarksForDocument(ownerPageId, workspaceId);
    for (const pg of nextBookmarks) {
      await bmStore.addBookmark(ownerPageId, pg, 'pdf', pg, `Page ${pg}`, workspaceId);
    }
  }

  // Invalidate Library/Bookshelf Page-1 cover cache & LocalSearchIndex
  await evictPdfCoverThumbnail(pdfDataId);
  invalidatePdfSearchCache(pdfDataId);

  return { plan, undoSnapshot, nextPageState };
}

/** Restore the previous PDF binary, annotations, bookmarks, and page state from a 1-step session undo snapshot. */
export async function restorePdfPageEditSnapshot(params: {
  userId: string | null;
  workspaceId: string;
  notebookId: string;
  ownerPageId: string;
  pdfDataId: string;
  fileName: string;
  currentPageCount: number;
  snapshot: PdfPageEditUndoSnapshot;
}): Promise<void> {
  const { userId, workspaceId, notebookId, ownerPageId, pdfDataId, fileName, currentPageCount, snapshot } = params;
  const [
    { canvasRepository },
    { notebookRepository },
    { evictPdfCoverThumbnail },
    { invalidatePdfSearchCache },
    { useBookmarkStore },
  ] = await Promise.all([
    import('@/repositories/CanvasRepository'),
    import('@/repositories/NotebookRepository'),
    import('@/services/pdf/pdfCoverThumbnail'),
    import('@/services/search/LocalSearchIndex'),
    import('@/stores/bookmarkStore'),
  ]);

  const outBuf = snapshot.previousPdfBytes.buffer.slice(
    snapshot.previousPdfBytes.byteOffset,
    snapshot.previousPdfBytes.byteOffset + snapshot.previousPdfBytes.byteLength,
  ) as ArrayBuffer;
  await canvasRepository.savePdf(userId, pdfDataId, fileName, outBuf, ownerPageId, workspaceId);

  const maxSlots = Math.max(currentPageCount, snapshot.previousPageCount);
  for (let p = 1; p <= maxSlots; p += 1) {
    const storageId = pdfAnnotationStorageId(ownerPageId, p);
    const prev = p <= snapshot.previousPageCount ? snapshot.previousAnnotations[p] : null;
    await notebookRepository.saveDrawingData(
      workspaceId,
      notebookId,
      storageId,
      prev ? structuredClone(prev) : createEmptyDrawingData(),
      { pdfOwnerPageId: ownerPageId, pdfSourcePage: p },
    );
  }

  const restoredPageState: PdfPageState = snapshot.previousPageState ?? {
    version: 1,
    pageOrder: Array.from({ length: snapshot.previousPageCount }, (_, i) => i + 1),
    rotations: {},
  };
  await notebookRepository.setPdfPageState(workspaceId, ownerPageId, restoredPageState);

  const bmStore = useBookmarkStore.getState();
  await bmStore.deleteBookmarksForDocument(ownerPageId, workspaceId);
  for (const pg of snapshot.previousBookmarkedPages) {
    await bmStore.addBookmark(ownerPageId, pg, 'pdf', pg, `Page ${pg}`, workspaceId);
  }

  await evictPdfCoverThumbnail(pdfDataId);
  invalidatePdfSearchCache(pdfDataId);
}
