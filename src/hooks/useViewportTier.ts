import { useEffect, useState } from 'react';

export type ViewportTier = 'phone' | 'tablet-portrait' | 'tablet-landscape' | 'desktop';

export const VIEWPORT_TIER_BREAKPOINTS = {
  phoneMax: 639,
  tabletPortraitMax: 1024,
  tabletLandscapeMax: 1280,
} as const;

/**
 * Resolve the 4-tier responsive shell classification from a viewport width:
 * - `phone`: < 640px (e.g. 440x956)
 * - `tablet-portrait`: 640px - 1024px (e.g. 960x1440)
 * - `tablet-landscape`: 1025px - 1280px (e.g. 1032x1376, 1280x800)
 * - `desktop`: > 1280px (e.g. 1492x822)
 */
export function resolveViewportTier(width: number): ViewportTier {
  if (!Number.isFinite(width) || width < 640) return 'phone';
  if (width <= 1024) return 'tablet-portrait';
  if (width <= 1280) return 'tablet-landscape';
  return 'desktop';
}

function readCurrentViewportTier(): ViewportTier {
  if (typeof window === 'undefined') return 'desktop';
  return resolveViewportTier(window.innerWidth);
}

export function useViewportTier(): ViewportTier {
  const [tier, setTier] = useState<ViewportTier>(readCurrentViewportTier);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const syncTier = () => {
      const next = resolveViewportTier(window.innerWidth);
      setTier(prev => (prev === next ? prev : next));
    };
    syncTier();

    if (typeof window.matchMedia !== 'function') {
      window.addEventListener('resize', syncTier, { passive: true });
      return () => window.removeEventListener('resize', syncTier);
    }

    const queries = [
      window.matchMedia(`(max-width: ${VIEWPORT_TIER_BREAKPOINTS.phoneMax}px)`),
      window.matchMedia(`(max-width: ${VIEWPORT_TIER_BREAKPOINTS.tabletPortraitMax}px)`),
      window.matchMedia(`(max-width: ${VIEWPORT_TIER_BREAKPOINTS.tabletLandscapeMax}px)`),
    ];
    for (const query of queries) {
      query.addEventListener('change', syncTier);
    }
    window.addEventListener('resize', syncTier, { passive: true });
    return () => {
      for (const query of queries) {
        query.removeEventListener('change', syncTier);
      }
      window.removeEventListener('resize', syncTier);
    };
  }, []);

  return tier;
}
