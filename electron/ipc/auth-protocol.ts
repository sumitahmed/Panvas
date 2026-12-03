import type { BrowserWindow, IpcMainInvokeEvent } from 'electron';

const MAX_URL_LENGTH = 4096;
let pendingCallbackUrl: string | null = null;

/** Validate an incoming `panvas://auth/callback?...` desktop OAuth deep link. */
export function isValidPanvasAuthCallbackUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_URL_LENGTH || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    return false;
  }
  try {
    const parsed = new URL(trimmed);
    return (
      parsed.protocol === 'panvas:' &&
      parsed.hostname.toLowerCase() === 'auth' &&
      parsed.pathname === '/callback'
    );
  } catch {
    return false;
  }
}

/** Extract the first valid `panvas://auth/callback` URL from a process argv array. */
export function extractPanvasAuthCallbackFromArgv(
  argv: readonly string[],
): string | null {
  for (const arg of argv) {
    if (typeof arg !== 'string') continue;
    const candidate = arg.trim().replace(/^["']|["']$/g, '');
    if (isValidPanvasAuthCallbackUrl(candidate)) {
      return candidate;
    }
  }
  return null;
}

/** Validate external auth / supporter URLs opened in the system browser (`https:` or `mailto:` only). */
export function isAllowedExternalAuthOrSupportUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_URL_LENGTH) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'mailto:';
  } catch {
    return false;
  }
}

/** Buffer or dispatch a validated `panvas://auth/callback` URL to the active renderer window. */
export function dispatchAuthCallbackUrl(
  rawUrl: unknown,
  targetWindow?: BrowserWindow | null,
): boolean {
  if (!isValidPanvasAuthCallbackUrl(rawUrl)) {
    return false;
  }
  const normalized = rawUrl.trim();
  pendingCallbackUrl = normalized;
  if (
    targetWindow &&
    !targetWindow.isDestroyed() &&
    !targetWindow.webContents.isLoading()
  ) {
    targetWindow.webContents.send('auth:deepLinkCallback', normalized);
  }
  return true;
}

/** Inspect argv (cold launch or Windows/Linux `second-instance`) for a `panvas://auth/callback` deep link. */
export function dispatchAuthCallbackFromArgv(
  argv: readonly string[],
  targetWindow?: BrowserWindow | null,
): boolean {
  const callbackUrl = extractPanvasAuthCallbackFromArgv(argv);
  if (!callbackUrl) return false;
  return dispatchAuthCallbackUrl(callbackUrl, targetWindow);
}

/** Read and clear any buffered cold-launch `panvas://auth/callback` URL. */
export function consumePendingAuthCallback(): string | null {
  const url = pendingCallbackUrl;
  pendingCallbackUrl = null;
  return url;
}

export async function handleAuthConsumePendingCallback(
  event: IpcMainInvokeEvent,
): Promise<string | null> {
  const { requireTrustedSender } = await import('./security.js');
  requireTrustedSender(event);
  return consumePendingAuthCallback();
}

export async function handleAuthOpenExternalUrl(
  event: IpcMainInvokeEvent,
  url: unknown,
): Promise<boolean> {
  const { requireTrustedSender } = await import('./security.js');
  requireTrustedSender(event);
  if (!isAllowedExternalAuthOrSupportUrl(url)) {
    return false;
  }
  const { shell } = await import('electron');
  await shell.openExternal(url.trim());
  return true;
}
