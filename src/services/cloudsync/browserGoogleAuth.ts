import type { ProviderConnectionInfo } from './types.ts';
import { CloudOperationError } from './errors.ts';

const GIS_SRC = 'https://accounts.google.com/gsi/client';
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file email profile openid';
const DEFAULT_WEB_CLIENT_ID = '486992017517-uog6ucb24pkidgp5tcg1icuif4a3sprc.apps.googleusercontent.com';

interface BrowserToken { accessToken: string; expiresAt: number; connection: ProviderConnectionInfo }
let current: BrowserToken | null = null;
let scriptPromise: Promise<void> | null = null;

const BROWSER_CONNECTION_STORAGE_KEY = 'panvas_browser_google_connection';
const BROWSER_TOKEN_SESSION_KEY = 'panvas_browser_google_session_token';

function readSessionToken(): BrowserToken | null {
  try {
    if (typeof sessionStorage === 'undefined') return null;
    const raw = sessionStorage.getItem(BROWSER_TOKEN_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<BrowserToken>;
    if (
      !parsed
      || typeof parsed.accessToken !== 'string'
      || !parsed.accessToken
      || typeof parsed.expiresAt !== 'number'
      || parsed.expiresAt <= Date.now()
      || !parsed.connection
      || typeof parsed.connection.accountIdentifier !== 'string'
      || !parsed.connection.accountIdentifier
    ) {
      sessionStorage.removeItem(BROWSER_TOKEN_SESSION_KEY);
      return null;
    }
    const storedConnection = readStoredConnection();
    if (storedConnection && storedConnection.accountIdentifier !== parsed.connection.accountIdentifier) {
      sessionStorage.removeItem(BROWSER_TOKEN_SESSION_KEY);
      return null;
    }
    return {
      accessToken: parsed.accessToken,
      expiresAt: parsed.expiresAt,
      connection: parsed.connection as ProviderConnectionInfo,
    };
  } catch {
    return null;
  }
}

function writeSessionToken(token: BrowserToken): void {
  try {
    if (typeof sessionStorage === 'undefined') return;
    sessionStorage.setItem(BROWSER_TOKEN_SESSION_KEY, JSON.stringify(token));
  } catch {
    // Session storage may be restricted in private browsing
  }
}

function clearSessionToken(): void {
  try {
    if (typeof sessionStorage === 'undefined') return;
    sessionStorage.removeItem(BROWSER_TOKEN_SESSION_KEY);
  } catch {
    // Session storage unavailable
  }
}

function readStoredConnection(): ProviderConnectionInfo | null {
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(BROWSER_CONNECTION_STORAGE_KEY);
      if (raw) return JSON.parse(raw) as ProviderConnectionInfo;
    }
  } catch {
    // Local storage unavailable or malformed
  }
  return null;
}

function resolveActiveToken(): BrowserToken | null {
  if (current) {
    if (current.expiresAt > Date.now()) return current;
    current = null;
    clearSessionToken();
  }
  const hydrated = readSessionToken();
  if (hydrated) {
    current = hydrated;
    return hydrated;
  }
  return null;
}

export function hasBrowserGoogleToken(): boolean {
  return Boolean(resolveActiveToken());
}

function webClientId(): string {
  try {
    const meta = (typeof import.meta !== 'undefined' && (import.meta as any).env) ? (import.meta as any).env : {} as Record<string, string | undefined>;
    const id = (meta.VITE_PANVAS_GOOGLE_WEB_CLIENT_ID || '').trim();
    if (id) return id;
  } catch {
    // Node test environments without import.meta.env
  }
  if (typeof window !== 'undefined' && !window.panvas) {
    return DEFAULT_WEB_CLIENT_ID;
  }
  return '';
}

export function isBrowserGoogleConfigured(): boolean { return webClientId().length > 0; }

export function preloadGis(): Promise<void> {
  if (typeof document === 'undefined') return Promise.resolve();
  if ((globalThis as any).google?.accounts?.oauth2) return Promise.resolve();
  if (scriptPromise) return scriptPromise;
  scriptPromise = new Promise((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(`script[src="${GIS_SRC}"]`);
    if (existing) {
      if ((globalThis as any).google?.accounts?.oauth2) { resolve(); return; }
      const state = existing.dataset.gisState;
      // Never attach listeners to a previously failed or stale script tag (would deadlock retries).
      if (state === 'error' || state === 'loaded') {
        existing.remove();
      } else {
        const timeoutId = setTimeout(() => {
          existing.dataset.gisState = 'error';
          existing.remove();
          scriptPromise = null;
          reject(new CloudOperationError('connection', { stage: 'gis_load', reason: 'gis_load_timeout', retryable: true }));
        }, 12_000);
        existing.addEventListener('load', () => {
          clearTimeout(timeoutId);
          existing.dataset.gisState = 'loaded';
          resolve();
        }, { once: true });
        existing.addEventListener('error', () => {
          clearTimeout(timeoutId);
          existing.dataset.gisState = 'error';
          existing.remove();
          scriptPromise = null;
          reject(new CloudOperationError('connection', { stage: 'gis_load', reason: 'script_unavailable', retryable: true }));
        }, { once: true });
        return;
      }
    }
    const script = document.createElement('script');
    script.src = GIS_SRC;
    script.async = true;
    script.defer = true;
    script.dataset.gisState = 'loading';
    const timeoutId = setTimeout(() => {
      script.dataset.gisState = 'error';
      script.remove();
      scriptPromise = null;
      reject(new CloudOperationError('connection', { stage: 'gis_load', reason: 'gis_load_timeout', retryable: true }));
    }, 12_000);
    script.addEventListener('load', () => {
      clearTimeout(timeoutId);
      script.dataset.gisState = 'loaded';
      resolve();
    }, { once: true });
    script.addEventListener('error', () => {
      clearTimeout(timeoutId);
      script.dataset.gisState = 'error';
      script.remove();
      scriptPromise = null;
      reject(new CloudOperationError('connection', { stage: 'gis_load', reason: 'script_unavailable', retryable: true }));
    }, { once: true });
    document.head.appendChild(script);
  });
  return scriptPromise;
}

export async function fetchAccount(
  accessToken: string,
  fetchFn: typeof fetch = globalThis.fetch.bind(globalThis),
): Promise<{ id: string; email?: string; name?: string }> {
  try {
    const response = await fetchFn('https://www.googleapis.com/drive/v3/about?fields=user(permissionId,displayName,emailAddress)', {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (response.ok) {
      const value = await response.json();
      const id = value?.user?.permissionId || value?.user?.emailAddress;
      if (id) {
        return { id: String(id), email: value.user?.emailAddress, name: value.user?.displayName };
      }
    }
  } catch {
    // Fall back to OpenID userinfo if Drive about is restricted or unavailable
  }

  try {
    const response = await fetchFn('https://www.googleapis.com/oauth2/v3/userinfo', {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (response.ok) {
      const value = await response.json();
      const id = value?.sub || value?.email;
      if (id) {
        return { id: String(id), email: value.email, name: value.name };
      }
    }
  } catch {
    // Both endpoints failed
  }

  throw new CloudOperationError('connection', { stage: 'account_identity', reason: 'userinfo_unavailable', retryable: true });
}

export function requestBrowserGoogleAccessToken(
  clientId: string,
  oauth2: any = (globalThis as any).google?.accounts?.oauth2,
  options?: { prompt?: string; hint?: string },
): Promise<any> {
  if (!oauth2?.initTokenClient) {
    return Promise.reject(new CloudOperationError('connection', { stage: 'gis_load', reason: 'oauth2_unavailable', retryable: true }));
  }
  return new Promise((resolve, reject) => {
    try {
      const tokenClient = oauth2.initTokenClient({
        client_id: clientId,
        scope: DRIVE_SCOPE,
        ...(options?.hint ? { hint: options.hint } : {}),
        callback: (response: any) => {
          if (response?.access_token) {
            resolve(response);
          } else {
            const rawReason = response?.error || 'token_missing';
            const reason = typeof rawReason === 'string' ? rawReason : 'token_rejected';
            const errorMessage = typeof response?.error_description === 'string'
              ? response.error_description
              : typeof response?.error_subtype === 'string'
                ? response.error_subtype
                : undefined;
            reject(new CloudOperationError('connection', {
              stage: 'gis_token',
              reason,
              errorMessage,
              retryable: reason !== 'access_denied',
            }));
          }
        },
        error_callback: (err: any) => {
          const rawReason = err?.type || err?.error || err?.message || 'popup_failed';
          const reason = typeof rawReason === 'string' ? rawReason : 'popup_failed';
          const errorMessage = typeof err?.message === 'string' && err.message !== rawReason
            ? err.message
            : undefined;
          reject(new CloudOperationError('connection', {
            stage: 'gis_popup',
            reason,
            errorMessage,
            retryable: true,
          }));
        },
      });
      tokenClient.requestAccessToken(options?.prompt ? { prompt: options.prompt } : undefined);
    } catch (err: any) {
      const rawReason = err?.message || err?.name || 'token_request_failed';
      const reason = typeof rawReason === 'string' ? rawReason : 'token_request_failed';
      const errorClass = typeof err?.name === 'string' ? err.name : undefined;
      reject(new CloudOperationError('connection', {
        stage: 'gis_token',
        reason,
        errorClass,
        retryable: true,
      }));
    }
  });
}

export function connectBrowserGoogle(options?: { prompt?: string }): Promise<ProviderConnectionInfo> {
  const clientId = webClientId();
  if (!clientId) {
    return Promise.reject(new CloudOperationError('configuration', { stage: 'configuration', reason: 'missing_web_client_id', retryable: false }));
  }

  // Initiate token request synchronously if GIS is already loaded to preserve
  // transient user activation and prevent browser popup blocking.
  const oauth2 = (globalThis as any).google?.accounts?.oauth2;
  const tokenPromise = oauth2
    ? requestBrowserGoogleAccessToken(clientId, oauth2, { prompt: options?.prompt ?? 'consent select_account' })
    : preloadGis().then(() => requestBrowserGoogleAccessToken(clientId, undefined, { prompt: options?.prompt ?? 'consent select_account' }));

  return tokenPromise.then(async (tokenResponse) => {
    let account;
    try {
      account = await fetchAccount(tokenResponse.access_token);
    } catch (err) {
      if (err instanceof CloudOperationError) throw err;
      throw new CloudOperationError('connection', {
        stage: 'account_identity',
        reason: 'userinfo_fetch_failed',
        errorMessage: err instanceof Error ? err.message : undefined,
        retryable: true,
      });
    }
    const previous = getBrowserGoogleConnection();
    const isSame = previous?.accountIdentifier === account.id;
    const connection: ProviderConnectionInfo = {
      provider: 'googledrive',
      accountIdentifier: account.id,
      displayName: account.name || (isSame ? previous?.displayName : undefined),
      email: account.email || (isSame ? previous?.email : undefined),
      connectedAt: isSame && previous ? previous.connectedAt : Date.now(),
    };
    current = { accessToken: tokenResponse.access_token, expiresAt: Date.now() + Math.max(60, Number(tokenResponse.expires_in ?? 3600) - 60) * 1000, connection };
    writeSessionToken(current);
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(BROWSER_CONNECTION_STORAGE_KEY, JSON.stringify(connection));
      }
    } catch {
      // Local storage may be restricted in private browsing
    }
    return connection;
  });
}

export async function getBrowserGoogleToken(): Promise<string | null> {
  // Keep the non-secret connection identity in localStorage and cache the
  // short-lived token strictly in sessionStorage for same-session reloads.
  const active = resolveActiveToken();
  return active ? active.accessToken : null;
}

/** Re-authorize an access token after Drive rejects it. GIS browser tokens
 * stay out of localStorage, and the established account must not change silently. */
export function refreshBrowserGoogleToken(options?: { propagateErrors?: boolean }): Promise<string | null> {
  const previous = getBrowserGoogleConnection();
  const clientId = webClientId();
  if (!previous || !clientId) return Promise.resolve(null);
  // Initiate GIS synchronously when already loaded so manual Sync now / Resume Sync
  // keeps browser transient user activation and avoids popup blocking.
  const oauth2 = (globalThis as any).google?.accounts?.oauth2;
  const tokenOptions = previous.email ? { hint: previous.email } : undefined;
  const tokenPromise = oauth2
    ? requestBrowserGoogleAccessToken(clientId, oauth2, tokenOptions)
    : preloadGis().then(() => requestBrowserGoogleAccessToken(clientId, undefined, tokenOptions));
  return tokenPromise.then(async tokenResponse => {
    const account = await fetchAccount(tokenResponse.access_token);
    const sameAccount = account.id === previous.accountIdentifier
      || Boolean(previous.email && account.email && previous.email.toLowerCase() === account.email.toLowerCase());
    if (!sameAccount) {
      if (options?.propagateErrors) {
        throw new CloudOperationError('auth-expired', { stage: 'gis_token', reason: 'account_mismatch', retryable: false });
      }
      return null;
    }
    const connection: ProviderConnectionInfo = {
      ...previous,
      accountIdentifier: account.id,
      displayName: account.name ?? previous.displayName,
      email: account.email ?? previous.email,
    };
    current = {
      accessToken: tokenResponse.access_token,
      expiresAt: Date.now() + Math.max(60, Number(tokenResponse.expires_in ?? 3600) - 60) * 1000,
      connection,
    };
    writeSessionToken(current);
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(BROWSER_CONNECTION_STORAGE_KEY, JSON.stringify(connection));
      }
    } catch {
      // Local storage unavailable
    }
    return current.accessToken;
  }).catch(error => {
    if (options?.propagateErrors && error instanceof CloudOperationError) throw error;
    return null;
  });
}

export function getBrowserGoogleConnection(): ProviderConnectionInfo | null {
  if (current?.connection) return current.connection;
  return readStoredConnection();
}

export async function disconnectBrowserGoogle(): Promise<void> {
  const token = current?.accessToken;
  current = null;
  clearSessionToken();
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(BROWSER_CONNECTION_STORAGE_KEY);
    }
  } catch {
    // Local storage unavailable
  }
  if (token && (globalThis as any).google?.accounts?.oauth2?.revoke) {
    await new Promise<void>(resolve => (globalThis as any).google.accounts.oauth2.revoke(token, () => resolve()));
  }
}
