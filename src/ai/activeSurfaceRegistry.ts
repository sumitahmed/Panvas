import type {
  ActiveCanvasElementsRequest,
  ActiveNotebookEditRequest,
  ActivePdfAnnotationRequest,
  ActiveSurfaceEditResult,
  ActiveSurfaceHandle,
  ActiveSurfaceSnapshot,
  CaptureActiveSurfaceOptions,
} from './types';

export const aiTriggerRef: { current: HTMLButtonElement | null } = { current: null };

const surfaces: ActiveSurfaceHandle[] = [];
const listeners = new Set<() => void>();

const notify = () => { for (const l of [...listeners]) l(); };

export function registerActiveSurface(handle: ActiveSurfaceHandle): () => void {
  const i = surfaces.indexOf(handle);
  if (i !== -1) surfaces.splice(i, 1);
  surfaces.push(handle);
  notify();
  return () => unregisterActiveSurface(handle);
}

export function unregisterActiveSurface(handle: ActiveSurfaceHandle): void {
  const i = surfaces.indexOf(handle);
  if (i === -1) return;
  surfaces.splice(i, 1);
  notify();
}

export const getActiveSurface = (): ActiveSurfaceHandle | null => surfaces[surfaces.length - 1] ?? null;

export function subscribeActiveSurface(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

const isRoot = (n: unknown) => !n || n === document.body || n === document.documentElement;
const inAi = (n: Node | null | undefined) => Boolean((n instanceof Element ? n : n?.parentElement)?.closest('[data-panvas-ai-root],.panvas-ai-root'));

export function isEventOrSelectionInsideAi(target: EventTarget | null): boolean {
  if (target instanceof Node && inAi(target)) return true;
  if (typeof document === 'undefined') return false;
  const active = document.activeElement;
  const focusInAi = inAi(active);
  if (!focusInAi && !isRoot(active)) return false;
  const s = globalThis.getSelection?.();
  return Boolean(s && !s.isCollapsed && s.toString() && (inAi(s.anchorNode) || inAi(s.focusNode)) && (focusInAi || isRoot(target)));
}

export async function captureActiveSurfaceSnapshot(options?: CaptureActiveSurfaceOptions): Promise<ActiveSurfaceSnapshot | null> {
  try { return (await getActiveSurface()?.captureSnapshot?.(options)) ?? null; } catch { return null; }
}

async function run(fn: (h: ActiveSurfaceHandle) => Promise<ActiveSurfaceEditResult> | undefined): Promise<ActiveSurfaceEditResult> {
  const h = getActiveSurface();
  const p = h ? fn(h) : undefined;
  if (!p) return { ok: false, summary: '', error: 'surface_unavailable' };
  try { return await p; } catch (e) { return { ok: false, summary: '', error: e instanceof Error ? e.message : 'surface_error' }; }
}

export const applyActiveNotebookEdit = (req: ActiveNotebookEditRequest) => run((h) => h.applyNotebookEdit?.(req));
export const applyActivePdfAnnotation = (req: ActivePdfAnnotationRequest) => run((h) => h.applyPdfAnnotation?.(req));
export const applyActiveCanvasElements = (req: ActiveCanvasElementsRequest) => run((h) => h.applyCanvasElements?.(req));
