import type { ActiveSurfaceHandle } from './types';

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
