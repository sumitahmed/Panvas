import { useEffect, useState } from 'react';
import { noopExtension } from './noopExtension';
import type { PanvasAiExtension, PanvasAiUiSnapshot } from './types';

let loadedExtension: PanvasAiExtension | null = null;
let pendingLoad: Promise<PanvasAiExtension> | null = null;
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of [...listeners]) {
    listener();
  }
}

export function getLoadedPanvasAiExtension(): PanvasAiExtension | null {
  return loadedExtension;
}

export function subscribePanvasAiLoader(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function loadPanvasAiExtension(): Promise<PanvasAiExtension> {
  if (loadedExtension) return Promise.resolve(loadedExtension);
  if (import.meta.env.VITE_ENABLE_PANVAS_AI === 'false') {
    loadedExtension = noopExtension;
    return Promise.resolve(noopExtension);
  }
  if (!pendingLoad) {
    pendingLoad = import('@panvas/ai-runtime')
      .then((mod) => {
        const candidate = mod?.panvasAiExtension ?? mod?.default;
        return candidate && typeof candidate.getSnapshot === 'function' ? candidate : noopExtension;
      })
      .catch(() => noopExtension)
      .then((ext) => {
        loadedExtension = ext;
        pendingLoad = null;
        notify();
        return ext;
      });
  }
  return pendingLoad;
}

export function usePanvasAiState(): { ext: PanvasAiExtension | null; snapshot: PanvasAiUiSnapshot } {
  const [state, setState] = useState<{ ext: PanvasAiExtension | null; snapshot: PanvasAiUiSnapshot }>(() => {
    const current = getLoadedPanvasAiExtension();
    return { ext: current, snapshot: (current ?? noopExtension).getSnapshot() };
  });

  useEffect(() => {
    let subscribedExt: PanvasAiExtension | null = null;
    let unsubExt: (() => void) | null = null;

    const sync = () => {
      const current = getLoadedPanvasAiExtension();
      if (current !== subscribedExt) {
        unsubExt?.();
        subscribedExt = current;
        unsubExt = current ? current.subscribe(sync) : null;
      }
      const nextSnap = (current ?? noopExtension).getSnapshot();
      setState((prev) => (prev.ext === current && prev.snapshot === nextSnap ? prev : { ext: current, snapshot: nextSnap }));
    };

    sync();
    const unsubLoader = subscribePanvasAiLoader(sync);
    return () => {
      unsubLoader();
      unsubExt?.();
    };
  }, []);

  return state;
}
