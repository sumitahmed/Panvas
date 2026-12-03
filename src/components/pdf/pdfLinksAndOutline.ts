import type { PDFDocumentProxy } from 'pdfjs-dist';

export interface PdfOutlineNode {
  id: string;
  title: string;
  pageNumber: number | null;
  url: string | null;
  dest?: string | unknown[] | null;
  items: PdfOutlineNode[];
}

export interface PdfLinkAnnotationItem {
  id: string;
  /** Normalized box in viewport CSS coordinates at scale=1 (post-rotation) */
  rect: { left: number; top: number; width: number; height: number };
  kind: 'internal' | 'external';
  dest?: string | unknown[] | null;
  pageNumber?: number | null;
  url?: string | null;
  title?: string;
}

const ALLOWED_EXTERNAL_PROTOCOLS = new Set(['https:', 'http:', 'mailto:']);
const CONTROL_CHAR_REGEX = /[\u0000-\u001F\u007F]/;

/**
 * Strict external URL protocol whitelist.
 * Allows ONLY `https:`, `http:`, and `mailto:`.
 * Rejects `javascript:`, `data:`, `vbscript:`, `file:`, relative paths, and malformed URLs.
 */
export function sanitizePdfExternalUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || CONTROL_CHAR_REGEX.test(trimmed)) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (!ALLOWED_EXTERNAL_PROTOCOLS.has(parsed.protocol)) return null;
  if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && !parsed.hostname) return null;
  if (parsed.protocol === 'mailto:' && !parsed.pathname && !parsed.search) return null;

  return parsed.href;
}

/**
 * Resolves a PDF.js outline/annotation destination (`string | unknown[]`) to a 1-based page number.
 * Returns `null` cleanly if unresolvable or if pdfDocument throws.
 */
export async function resolvePdfDestinationPage(
  pdfDocument: Pick<PDFDocumentProxy, 'getDestination' | 'getPageIndex'>,
  dest: unknown,
): Promise<number | null> {
  if (!pdfDocument || !dest) return null;
  try {
    let resolvedDest: unknown[] | null = null;
    if (typeof dest === 'string') {
      resolvedDest = await pdfDocument.getDestination(dest);
    } else if (Array.isArray(dest)) {
      resolvedDest = dest;
    }
    if (!Array.isArray(resolvedDest) || resolvedDest.length === 0) return null;

    const ref = resolvedDest[0];
    if (typeof ref === 'number') {
      return Number.isInteger(ref) && ref >= 0 ? ref + 1 : null;
    }
    if (!ref || typeof ref !== 'object') return null;

    const pageIndex = await pdfDocument.getPageIndex(ref as Parameters<PDFDocumentProxy['getPageIndex']>[0]);
    return Number.isInteger(pageIndex) && pageIndex >= 0 ? pageIndex + 1 : null;
  } catch {
    return null;
  }
}

async function normalizeOutlineItems(
  pdfDocument: Pick<PDFDocumentProxy, 'getDestination' | 'getPageIndex'>,
  items: readonly any[],
  prefix: string,
): Promise<PdfOutlineNode[]> {
  return Promise.all(
    items.map(async (item, index): Promise<PdfOutlineNode> => {
      const id = `${prefix}-${index}`;
      const title = typeof item?.title === 'string' && item.title.trim() ? item.title.trim() : 'Untitled section';
      const hasDest = item?.dest !== undefined && item?.dest !== null;
      const pageNumber = hasDest ? await resolvePdfDestinationPage(pdfDocument, item.dest) : null;
      const url = sanitizePdfExternalUrl(item?.url ?? item?.unsafeUrl ?? null);
      const childItems = Array.isArray(item?.items) && item.items.length > 0
        ? await normalizeOutlineItems(pdfDocument, item.items, id)
        : [];

      const node: PdfOutlineNode = {
        id,
        title,
        pageNumber,
        url,
        items: childItems,
      };
      if (pageNumber === null && hasDest) {
        node.dest = item.dest;
      }
      return node;
    }),
  );
}

/**
 * Normalizes `pdfDocument.getOutline()` into a tree of `PdfOutlineNode`, resolving
 * destination page numbers and sanitizing any external `url` entries.
 */
export async function buildPdfOutlineTree(
  pdfDocument: Pick<PDFDocumentProxy, 'getOutline' | 'getDestination' | 'getPageIndex'>,
): Promise<PdfOutlineNode[]> {
  if (!pdfDocument) return [];
  try {
    const raw = await pdfDocument.getOutline();
    if (!Array.isArray(raw) || raw.length === 0) return [];
    return await normalizeOutlineItems(pdfDocument, raw, 'outline');
  } catch {
    return [];
  }
}

/**
 * Returns the deepest outline node ID whose resolved `pageNumber <= currentPage`
 * (matching the nearest preceding/current heading in reading order), or `null`.
 */
export function findActiveOutlineNodeId(
  nodes: readonly PdfOutlineNode[],
  currentPage: number,
): string | null {
  if (!Array.isArray(nodes) || nodes.length === 0 || !Number.isFinite(currentPage) || currentPage < 1) {
    return null;
  }

  let bestId: string | null = null;
  let bestPage = -1;

  const visit = (list: readonly PdfOutlineNode[]) => {
    for (const node of list) {
      if (node.pageNumber !== null && node.pageNumber <= currentPage && node.pageNumber >= bestPage) {
        bestPage = node.pageNumber;
        bestId = node.id;
      }
      if (node.items.length > 0) {
        visit(node.items);
      }
    }
  };

  visit(nodes);
  return bestId;
}

/**
 * Finds the chain of ancestor outline node IDs leading to `targetId` (excluding `targetId` itself).
 */
export function findOutlineAncestorIds(
  nodes: readonly PdfOutlineNode[],
  targetId: string | null,
): string[] {
  if (!targetId) return [];
  const walk = (list: readonly PdfOutlineNode[], ancestors: string[]): string[] | null => {
    for (const node of list) {
      if (node.id === targetId) return ancestors;
      if (node.items.length > 0) {
        const found = walk(node.items, [...ancestors, node.id]);
        if (found) return found;
      }
    }
    return null;
  };
  return walk(nodes, []) ?? [];
}

/**
 * Extracts `subtype === 'Link'` annotations from `page.getAnnotations()`, projecting PDF
 * rects via `viewport.convertToViewportRectangle(ann.rect)` and sanitizing external URLs.
 */
export function extractPdfPageLinks(
  annotations: readonly any[],
  viewport: { convertToViewportRectangle(rect: number[]): number[] },
): PdfLinkAnnotationItem[] {
  if (!Array.isArray(annotations) || !viewport || typeof viewport.convertToViewportRectangle !== 'function') {
    return [];
  }

  const seenIds = new Set<string>();
  const results: PdfLinkAnnotationItem[] = [];

  for (let i = 0; i < annotations.length; i += 1) {
    const ann = annotations[i];
    if (!ann || ann.subtype !== 'Link' || !Array.isArray(ann.rect) || ann.rect.length < 4) continue;

    const coords = ann.rect.slice(0, 4).map(Number);
    if (coords.some((v: number) => !Number.isFinite(v))) continue;

    const projected = viewport.convertToViewportRectangle(coords);
    if (!Array.isArray(projected) || projected.length < 4) continue;
    const [x1, y1, x2, y2] = projected.map(Number);
    if (![x1, y1, x2, y2].every(Number.isFinite)) continue;

    const left = Math.min(x1, x2);
    const top = Math.min(y1, y2);
    const width = Math.abs(x2 - x1);
    const height = Math.abs(y2 - y1);
    if (width <= 0 || height <= 0) continue;

    const rawId = typeof ann.id === 'string' && ann.id.trim() ? ann.id.trim() : `link-${i}`;
    const id = seenIds.has(rawId) ? `${rawId}-${i}` : rawId;
    seenIds.add(id);

    const hasExplicitUrl = ann.url !== undefined && ann.url !== null || ann.unsafeUrl !== undefined && ann.unsafeUrl !== null;
    const safeUrl = hasExplicitUrl ? sanitizePdfExternalUrl(ann.url ?? ann.unsafeUrl) : null;
    if (safeUrl) {
      results.push({
        id,
        rect: { left, top, width, height },
        kind: 'external',
        url: safeUrl,
        title: typeof ann.title === 'string' && ann.title.trim() ? ann.title.trim() : safeUrl,
      });
      continue;
    }

    const hasValidDest = typeof ann.dest === 'string'
      ? ann.dest.length > 0
      : Array.isArray(ann.dest) && ann.dest.length > 0;
    if (hasValidDest) {
      results.push({
        id,
        rect: { left, top, width, height },
        kind: 'internal',
        dest: ann.dest,
        pageNumber: null,
        title: typeof ann.title === 'string' && ann.title.trim() ? ann.title.trim() : 'Jump to linked section',
      });
    }
  }

  return results;
}
