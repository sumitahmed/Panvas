// ============================================
// Panvas — Auth Callback Handler
// ============================================

import React, { useEffect, useState } from 'react';
import { useLocation } from 'wouter';
import { Loader2, AlertCircle, CheckCircle2 } from 'lucide-react';
import { loadPanvasAiExtension } from '@/ai/loader';
import { authService } from '@/services/auth/AuthService';
import { isSupabaseConfigured } from '@/services/supabase/client';
import {
  getProAccountExtension,
  waitForProAccountExtension,
} from '@/lib/proExtensionRegistry';
import { useAuthStore } from '@/stores/authStore';

interface CallbackOutcome {
  ok: boolean;
  redirectTo?: string;
  needsSignIn?: boolean;
  infoMessage?: string;
  error?: string;
}

const callbackOutcomeCache = new Map<string, Promise<CallbackOutcome>>();

async function resolveProOrCoreCallback(
  callbackUrl: string,
  initCoreAuth: () => Promise<void>,
): Promise<CallbackOutcome> {
  // Cold `/auth/callback` tabs mount outside AppShell, so ensure the linked Pro
  // runtime has loaded and registered `handleAuthCallback` before touching Core auth.
  if (
    import.meta.env.VITE_ENABLE_PANVAS_AI === 'true' &&
    !getProAccountExtension()?.handleAuthCallback
  ) {
    await Promise.allSettled([
      loadPanvasAiExtension(),
      waitForProAccountExtension(5000),
    ]);
  }

  const parsed = new URL(callbackUrl);
  const hashParams =
    parsed.hash && parsed.hash.length > 1
      ? new URLSearchParams(parsed.hash.slice(1))
      : null;
  const queryType = parsed.searchParams.get('type')?.trim().toLowerCase() || '';
  const hashType = hashParams?.get('type')?.trim().toLowerCase() || '';
  const isRecoveryUrl = queryType === 'recovery' || hashType === 'recovery';
  const code = parsed.searchParams.get('code');
  const urlError = parsed.searchParams.get('error') || hashParams?.get('error');
  const urlErrorDescription =
    parsed.searchParams.get('error_description') || hashParams?.get('error_description');

  if (urlError) {
    return {
      ok: false,
      error: urlErrorDescription ? urlErrorDescription.replace(/\+/g, ' ') : urlError,
    };
  }

  const proAccount = getProAccountExtension();
  if (
    proAccount?.handleAuthCallback &&
    (!isSupabaseConfigured || import.meta.env.VITE_ENABLE_PANVAS_AI === 'true')
  ) {
    const proResult = await proAccount.handleAuthCallback(callbackUrl);
    if (proResult.ok) {
      return {
        ok: true,
        redirectTo:
          proResult.isRecovery || isRecoveryUrl
            ? '/app/settings/account?recovery=1'
            : '/app/settings/account',
      };
    }
    if (proResult.needsSignIn) {
      return {
        ok: false,
        needsSignIn: true,
        infoMessage:
          proResult.message ||
          'Your email is confirmed — sign in with your email and password below.',
      };
    }
    return {
      ok: false,
      error: proResult.error || 'Authentication failed during callback processing.',
    };
  }

  const result = code
    ? await authService.exchangeCodeForSession(code)
    : await authService.handleOAuthCallback();

  if (result.error && !result.session) {
    return { ok: false, error: result.error };
  }

  await initCoreAuth();
  return { ok: true, redirectTo: isRecoveryUrl ? '/auth/reset-password' : '/app' };
}

export function AuthCallbackHandler() {
  const [, navigate] = useLocation();
  const { initAuth } = useAuthStore();
  const [error, setError] = useState<string | null>(null);
  const [confirmedNotice, setConfirmedNotice] = useState<string | null>(null);

  useEffect(() => {
    let mounted = true;
    const currentUrl = window.location.href;

    let pending = callbackOutcomeCache.get(currentUrl);
    if (!pending) {
      pending = resolveProOrCoreCallback(currentUrl, initAuth).then((outcome) => {
        if (!outcome.ok) {
          callbackOutcomeCache.delete(currentUrl);
        }
        return outcome;
      });
      callbackOutcomeCache.set(currentUrl, pending);
    }

    pending
      .then((outcome) => {
        if (!mounted) return;
        if (outcome.ok) {
          navigate(outcome.redirectTo || '/app');
          return;
        }
        if (outcome.needsSignIn && outcome.infoMessage) {
          setConfirmedNotice(outcome.infoMessage);
          return;
        }
        setError(outcome.error || 'Authentication failed during callback processing.');
      })
      .catch((err: any) => {
        callbackOutcomeCache.delete(currentUrl);
        if (mounted) {
          setError(err?.message || 'Authentication failed during callback processing.');
        }
      });

    return () => {
      mounted = false;
    };
  }, [initAuth, navigate]);

  const fallbackRoute =
    import.meta.env.VITE_ENABLE_PANVAS_AI === 'true' || !isSupabaseConfigured
      ? '/app/settings/account'
      : '/auth/login';
  const fallbackLabel =
    fallbackRoute === '/app/settings/account'
      ? 'Return to Account & Plan'
      : 'Return to Login';

  if (confirmedNotice) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-panvas-bg-primary p-4">
        <div className="max-w-md w-full rounded-2xl border border-panvas-border-default bg-panvas-bg-elevated p-6 text-center space-y-4 shadow-panvas-subtle">
          <div className="flex justify-center">
            <div className="w-12 h-12 rounded-full bg-panvas-accent-emerald/15 flex items-center justify-center">
              <CheckCircle2 size={24} className="text-panvas-accent-emerald" />
            </div>
          </div>
          <h2 className="text-lg font-semibold text-panvas-text-primary">Email Confirmed</h2>
          <p className="text-sm text-panvas-text-secondary">{confirmedNotice}</p>
          <button
            type="button"
            onClick={() => navigate('/app/settings/account')}
            className="focus-ring inline-flex items-center justify-center px-4 py-2 mt-2 rounded-lg bg-panvas-text-primary text-panvas-bg-primary text-sm font-medium hover:opacity-90 transition-opacity"
          >
            Continue to Account &amp; Plan
          </button>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-panvas-bg-primary p-4">
        <div className="max-w-md w-full rounded-2xl border border-panvas-border-default bg-panvas-bg-elevated p-6 text-center space-y-4 shadow-panvas-subtle">
          <div className="flex justify-center">
            <div className="w-12 h-12 rounded-full bg-panvas-accent-rose/10 flex items-center justify-center">
              <AlertCircle size={24} className="text-panvas-accent-rose" />
            </div>
          </div>
          <h2 className="text-lg font-semibold text-panvas-text-primary">Authentication Failed</h2>
          <p className="text-sm text-panvas-text-secondary">{error}</p>
          <button
            type="button"
            onClick={() => navigate(fallbackRoute)}
            className="focus-ring inline-flex items-center justify-center px-4 py-2 mt-2 rounded-lg bg-panvas-text-primary text-panvas-bg-primary text-sm font-medium hover:opacity-90 transition-opacity"
          >
            {fallbackLabel}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex flex-col items-center justify-center bg-panvas-bg-primary gap-4 p-4">
      <Loader2 size={28} className="text-panvas-text-secondary animate-spin" />
      <p className="text-sm text-panvas-text-secondary">Completing authentication...</p>
    </div>
  );
}
