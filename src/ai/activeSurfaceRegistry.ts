import type {
  ActiveSurfaceHandle,
  ActiveSurfaceSnapshot,
  CaptureActiveSurfaceOptions,
} from './types';

export const aiTriggerRef: { current: HTMLButtonElement | null } = { current: null };

const surfaces: ActiveSurfaceHandle[] = [];
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of [...listeners]) {
    listener();
  }
}

export function registerActiveSurface(handle: ActiveSurfaceHandle): () => void {
  const index = surfaces.indexOf(handle);
  if (index !== -1) surfaces.splice(index, 1);
  surfaces.push(handle);
  notify();
  return () => unregisterActiveSurface(handle);
}

export function unregisterActiveSurface(handle: ActiveSurfaceHandle): void {
  const index = surfaces.indexOf(handle);
  if (index === -1) return;
  surfaces.splice(index, 1);
  notify();
}

export function getActiveSurface(): ActiveSurfaceHandle | null {
  return surfaces.length > 0 ? surfaces[surfaces.length - 1] : null;
}

export function subscribeActiveSurface(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const PANVAS_AI_ROOT_SELECTOR = '[data-panvas-ai-root], .panvas-ai-root';

function isNodeInsidePanvasAi(node: Node | null | undefined): boolean {
  const el = node instanceof Element ? node : node?.parentElement;
  return Boolean(el?.closest(PANVAS_AI_ROOT_SELECTOR));
}

export function isEventOrSelectionInsideAi(target: EventTarget | null): boolean {
  if (target instanceof Node && isNodeInsidePanvasAi(target)) return true;
  if (typeof window === 'undefined') return false;
  const sel = window.getSelection();
  return Boolean(
    sel
      && !sel.isCollapsed
      && sel.toString().length > 0
      && (isNodeInsidePanvasAi(sel.anchorNode) || isNodeInsidePanvasAi(sel.focusNode)),
  );
}

export async function captureActiveSurfaceSnapshot(
  options?: CaptureActiveSurfaceOptions,
): Promise<ActiveSurfaceSnapshot | null> {
  try {
    return (await getActiveSurface()?.captureSnapshot?.(options)) ?? null;
  } catch {
    return null;
  }
}
