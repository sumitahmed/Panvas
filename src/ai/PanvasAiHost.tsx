import { useEffect, useRef } from 'react';
import { settingsRepository } from '@/repositories/SettingsRepository';
import {
  isDrawingRecentlyActive,
  isUserInteracting,
  waitUntilUserIdle,
} from '@/services/cloudsync/drawingActivity';
import { aiTriggerRef } from './activeSurfaceRegistry';
import { loadPanvasAiExtension, usePanvasAiState } from './loader';

const PROMO_DELAY_MS = 3000;

function sleepWithAbort(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(new Error('Aborted'));
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('Aborted'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function PanvasAiHostInner({ hideAppChrome = false }: { hideAppChrome?: boolean }) {
  const { ext, snapshot } = usePanvasAiState();
  const hideChromeRef = useRef(hideAppChrome);
  hideChromeRef.current = hideAppChrome;

  useEffect(() => {
    void loadPanvasAiExtension().catch(() => {});
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;

    void (async () => {
      try {
        await sleepWithAbort(PROMO_DELAY_MS, signal);
        const dismissed = await settingsRepository.get('panvas.ai.promoDismissed').catch(() => null);
        if (dismissed === true || signal.aborted) return;

        while (!signal.aborted && (isUserInteracting() || isDrawingRecentlyActive(PROMO_DELAY_MS))) {
          if (isUserInteracting()) {
            await waitUntilUserIdle(signal);
          } else {
            await sleepWithAbort(550, signal);
          }
        }

        if (signal.aborted || hideChromeRef.current) return;
        const loaded = await loadPanvasAiExtension();
        if (signal.aborted || hideChromeRef.current || !loaded.isAvailable) return;
        loaded.showPromo();
      } catch {
        // Unmounted before promo bootstrap completed.
      }
    })();

    return () => controller.abort();
  }, []);

  if (!ext || !ext.isAvailable) return null;
  if (hideAppChrome && !snapshot.isOpen) return null;

  return <ext.Host hideAppChrome={hideAppChrome} triggerRef={aiTriggerRef} />;
}

export function PanvasAiHost({ hideAppChrome }: { hideAppChrome?: boolean }) {
  if (import.meta.env.VITE_ENABLE_PANVAS_AI !== 'true') return null;
  return <PanvasAiHostInner hideAppChrome={hideAppChrome} />;
}
