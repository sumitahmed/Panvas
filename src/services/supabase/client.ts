// ============================================
// Panvas — Supabase Client
// ============================================

import { createClient } from '@supabase/supabase-js';
import { CLOUD_SYNC_ENABLED } from '@/config/features';
import { resolveSupabaseConfiguration } from './config';

const configuration = resolveSupabaseConfiguration({
  cloudEnabled: CLOUD_SYNC_ENABLED,
  url: import.meta.env.VITE_SUPABASE_URL || '',
  publishableKey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || '',
  anonKey: import.meta.env.VITE_SUPABASE_ANON_KEY || '',
});

const proHandlesAuthCallbackRoute =
  import.meta.env.VITE_ENABLE_PANVAS_AI === 'true' &&
  typeof window !== 'undefined' &&
  window.location?.pathname === '/auth/callback';

// Local builds never construct a remote client merely because stale credentials
// remain in an environment file. Automatic token refresh is also disabled at
// construction time so an expired browser token cannot block application boot.
// When Panvas Pro is linked and handling `/auth/callback`, disable Core URL detection
// so Core's client never consumes or errors on Pro's `?code=` PKCE parameter.
export const supabase = configuration.enabled
  ? createClient(configuration.url, configuration.anonKey, {
      auth: {
        flowType: 'pkce',
        autoRefreshToken: false,
        persistSession: true,
        detectSessionInUrl: !proHandlesAuthCallbackRoute,
      },
    })
  : null;

export const isSupabaseConfigured = !!supabase;
export const supabaseConfigError = configuration.error;
