export interface PagePosition { id: string; x: number; y: number; width: number; height: number }

export interface NotebookResidencyLimits {
  maxOffscreenEngines: number;
  maxOffscreenVramBytes: number;
  maxTotalEngines: number;
  maxSectionCacheEntries: number;
}

export function resolveNotebookResidencyLimits(options: {
  isCompactViewport: boolean;
  hasTouchInput: boolean;
  lowRam?: boolean;
}): NotebookResidencyLimits {
  if (options.isCompactViewport || options.hasTouchInput || options.lowRam) {
    return {
      maxOffscreenEngines: 1,
      maxOffscreenVramBytes: 12 * 1024 * 1024,
      maxTotalEngines: 4,
      maxSectionCacheEntries: 10,
    };
  }
  return {
    maxOffscreenEngines: 4,
    maxOffscreenVramBytes: 32 * 1024 * 1024,
    maxTotalEngines: 8,
    maxSectionCacheEntries: 20,
  };
}

export function resolvePdfResidentRadius(options: {
  isCompactViewport: boolean;
  hasTouchInput: boolean;
  lowRam?: boolean;
}): number {
  return options.isCompactViewport || options.hasTouchInput || options.lowRam ? 1 : 2;
}

/** Preserve React state identity when scrolling leaves the resident rows unchanged. */
export function reuseResidentPageIds(previous: Set<string>, next: Set<string>): Set<string> {
  return previous.size === next.size && [...next].every(id => previous.has(id)) ? previous : next;
}

/** Geometry is in document coordinates. Retain the visible rows/columns and one
 * neighbor on either side; focus never removes a visible page from this window. */
export function residentPageIds(
  positions: PagePosition[],
  viewportStart: number,
  viewportSpan: number,
  axis: 'vertical' | 'horizontal' = 'vertical',
): Set<string> {
  const viewportEnd = viewportStart + viewportSpan;
  const startOf = (p: PagePosition) => (axis === 'horizontal' ? p.x : p.y);
  const sizeOf = (p: PagePosition) => (axis === 'horizontal' ? p.width : p.height);
  let first = Infinity;
  let last = -Infinity;
  let hasVisible = false;
  for (let i = 0; i < positions.length; i += 1) {
    const p = positions[i];
    const pStart = startOf(p);
    const pSize = sizeOf(p);
    if (pStart + pSize >= viewportStart && pStart <= viewportEnd) {
      hasVisible = true;
      if (pStart < first) first = pStart;
      if (pStart > last) last = pStart;
    }
  }
  if (!hasVisible) return new Set();

  let before = -Infinity;
  let after = Infinity;
  for (let i = 0; i < positions.length; i += 1) {
    const coord = startOf(positions[i]);
    if (coord < first && coord > before) before = coord;
    if (coord > last && coord < after) after = coord;
  }

  const resident = new Set<string>();
  for (let i = 0; i < positions.length; i += 1) {
    const p = positions[i];
    const coord = startOf(p);
    if (coord >= before && coord <= after) resident.add(p.id);
  }
  return resident;
}

export function dominantPageId(
  positions: PagePosition[],
  center: number,
  currentId: string,
  deadband: number,
  axis: 'vertical' | 'horizontal' = 'vertical',
): string | undefined {
  const startOf = (p: PagePosition) => (axis === 'horizontal' ? p.x : p.y);
  const sizeOf = (p: PagePosition) => (axis === 'horizontal' ? p.width : p.height);
  const current = positions.find(p => p.id === currentId);
  if (current) {
    const cStart = startOf(current);
    const cSize = sizeOf(current);
    if (center >= cStart - deadband && center <= cStart + cSize + deadband) return current.id;
  }
  let nearest: PagePosition | undefined;
  let distance = Infinity;
  for (const page of positions) {
    const pStart = startOf(page);
    const pSize = sizeOf(page);
    const next = Math.abs(pStart + pSize / 2 - center);
    if (next < distance) { nearest = page; distance = next; }
    if (center >= pStart && center <= pStart + pSize) return page.id;
  }
  return nearest?.id;
}
