import crypto from 'node:crypto';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { IpcMainInvokeEvent } from 'electron';
import type { PanvasAiSidecarInfo } from '../../src/types/electron.js';
import { requireTrustedSender } from './security.js';

const READY_TIMEOUT_MS = 8_000;
const SHUTDOWN_SIGTERM_WAIT_MS = 1_500;
const SHUTDOWN_FORCE_WAIT_MS = 1_500;

const SAFE_CHILD_ENV_KEYS = [
  'PATH',
  'SYSTEMROOT',
  'COMSPEC',
  'WINDIR',
  'HOME',
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
  'TMP',
  'TEMP',
  'TMPDIR',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
] as const;

export interface ResolveSidecarBinaryOptions {
  platform?: NodeJS.Platform;
  env?: Record<string, string | undefined>;
  resourcesPath?: string;
  appPath?: string;
}

export interface SidecarReadyPayload {
  baseUrl: string;
  mode: 'local';
  version: string;
}

interface ElectronAppLike {
  getAppPath(): string;
  getPath(name: 'userData'): string;
}

let activeChild: ChildProcess | null = null;
let cachedInfo: PanvasAiSidecarInfo | null = null;
let startPromise: Promise<PanvasAiSidecarInfo | null> | null = null;
let shutdownPromise: Promise<void> | null = null;

function isSidecarDisabled(env: Record<string, string | undefined>): boolean {
  return env.PANVAS_AI_SIDECAR_DISABLED === '1' || env.VITE_ENABLE_PANVAS_AI === 'false';
}

function isExistingFile(candidate: string): boolean {
  try {
    return existsSync(candidate) && statSync(candidate).isFile();
  } catch {
    return false;
  }
}

function isChildAlive(child: ChildProcess | null): child is ChildProcess {
  return Boolean(child && child.exitCode === null && child.signalCode === null);
}

async function getElectronApp(): Promise<ElectronAppLike | null> {
  try {
    const mod = await import('electron');
    const candidate = mod.app ?? (mod as unknown as { default?: { app?: ElectronAppLike } }).default?.app;
    return candidate && typeof candidate.getAppPath === 'function' && typeof candidate.getPath === 'function'
      ? candidate
      : null;
  } catch {
    return null;
  }
}

/**
 * Resolve the optional local AI sidecar binary path without spawning or throwing.
 * Returns null if sidecar execution is disabled or no binary exists on disk.
 */
export function resolveSidecarBinaryPath(opts: ResolveSidecarBinaryOptions = {}): string | null {
  const env = opts.env ?? process.env;
  if (isSidecarDisabled(env)) {
    return null;
  }

  const platform = opts.platform ?? process.platform;
  const binName = platform === 'win32' ? 'panvas-ai.exe' : 'panvas-ai';

  const overridePath = env.PANVAS_AI_BINARY_PATH?.trim();
  if (overridePath && path.isAbsolute(overridePath) && isExistingFile(overridePath)) {
    return overridePath;
  }

  const resourcesPath = opts.resourcesPath ?? (typeof process.resourcesPath === 'string' ? process.resourcesPath : '');
  if (resourcesPath) {
    const packagedCandidate = path.join(resourcesPath, 'bin', binName);
    if (isExistingFile(packagedCandidate)) {
      return packagedCandidate;
    }
  }

  const appPath = opts.appPath ?? env.APP_ROOT ?? '';
  if (appPath) {
    const appCandidate = path.join(appPath, 'bin', binName);
    if (isExistingFile(appCandidate)) {
      return appCandidate;
    }
  }

  return null;
}

/**
 * Parse a single stdout JSON readiness line from the sidecar process.
 * Accepts only `event === 'ready'` with a valid loopback `http://127.0.0.1:<port>` baseUrl.
 */
export function parseSidecarReadyLine(line: string): SidecarReadyPayload | null {
  const trimmed = line.trim();
  if (!trimmed) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null;
  }

  const record = parsed as Record<string, unknown>;
  if (record.event !== 'ready') return null;
  if (typeof record.baseUrl !== 'string') return null;
  if (record.mode !== undefined && record.mode !== 'local') return null;
  if (record.version !== undefined && typeof record.version !== 'string') return null;

  let url: URL;
  try {
    url = new URL(record.baseUrl);
  } catch {
    return null;
  }

  if (url.protocol !== 'http:') return null;
  if (url.hostname !== '127.0.0.1') return null;
  if (!/^\d+$/.test(url.port)) return null;
  const port = Number(url.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  if (url.username || url.password || url.search || url.hash) return null;
  if (url.pathname !== '/' && url.pathname !== '') return null;

  const version = typeof record.version === 'string' && record.version.trim().length > 0
    ? record.version.trim()
    : '0.0.0';

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    mode: 'local',
    version,
  };
}

/** Build a minimal child environment containing only safe OS baseline keys plus the auth token. */
export function buildSidecarChildEnv(
  token: string,
  sourceEnv: Record<string, string | undefined> = process.env,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    PANVAS_AI_AUTH_TOKEN: token,
  };
  for (const key of SAFE_CHILD_ENV_KEYS) {
    const value = sourceEnv[key];
    if (typeof value === 'string') {
      env[key] = value;
    }
  }
  return env;
}

function waitForExit(child: ChildProcess, timeoutMs: number): Promise<boolean> {
  if (!isChildAlive(child)) return Promise.resolve(true);
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (exited: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.removeListener('exit', onExit);
      resolve(exited);
    };
    const onExit = () => finish(true);
    const timer = setTimeout(() => finish(!isChildAlive(child)), timeoutMs);
    child.once('exit', onExit);
    if (!isChildAlive(child)) finish(true);
  });
}

async function terminateChildProcess(child: ChildProcess | null): Promise<void> {
  if (!isChildAlive(child)) return;

  try {
    child.kill('SIGTERM');
  } catch {
    // Process may have exited between check and signal.
  }

  const exitedGracefully = await waitForExit(child, SHUTDOWN_SIGTERM_WAIT_MS);
  if (exitedGracefully || !isChildAlive(child)) return;

  if (process.platform === 'win32' && typeof child.pid === 'number') {
    await new Promise<void>((resolve) => {
      execFile(
        'taskkill',
        ['/PID', String(child.pid), '/T', '/F'],
        { windowsHide: true, timeout: SHUTDOWN_FORCE_WAIT_MS },
        () => resolve(),
      );
    });
    await waitForExit(child, SHUTDOWN_FORCE_WAIT_MS);
    return;
  }

  try {
    child.kill('SIGKILL');
  } catch {
    // Process already terminated.
  }
  await waitForExit(child, SHUTDOWN_FORCE_WAIT_MS);
}

async function startSidecar(): Promise<PanvasAiSidecarInfo | null> {
  if (isSidecarDisabled(process.env)) {
    return null;
  }

  const electronApp = await getElectronApp();
  const appPath = process.env.APP_ROOT ?? electronApp?.getAppPath();
  const binPath = resolveSidecarBinaryPath({ appPath });
  if (!binPath) {
    return null;
  }

  const userDataDir = electronApp?.getPath('userData') ?? os.tmpdir();
  const dataDir = path.join(userDataDir, 'ai-engine');
  const token = crypto.randomBytes(32).toString('hex');
  const childEnv = buildSidecarChildEnv(token);

  const child = spawn(
    binPath,
    [
      'serve',
      '--mode=local',
      '--addr=127.0.0.1:0',
      '--auth-token-env=PANVAS_AI_AUTH_TOKEN',
      `--data-dir=${dataDir}`,
    ],
    {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      env: childEnv,
    },
  );

  activeChild = child;

  return new Promise<PanvasAiSidecarInfo | null>((resolve, reject) => {
    let settled = false;
    let stdoutBuffer = '';
    let readyTimeout: ReturnType<typeof setTimeout> | null = null;

    const cleanupStartupListeners = () => {
      if (readyTimeout !== null) {
        clearTimeout(readyTimeout);
        readyTimeout = null;
      }
      child.stdout?.removeListener('data', onStdoutData);
      child.removeListener('error', onError);
    };

    const failStartup = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanupStartupListeners();
      if (activeChild === child) {
        activeChild = null;
        cachedInfo = null;
      }
      void terminateChildProcess(child);
      reject(err);
    };

    const onStdoutData = (chunk: Buffer | string) => {
      if (settled) return;
      stdoutBuffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      const lines = stdoutBuffer.split(/\r?\n/);
      stdoutBuffer = lines.pop() ?? '';

      for (const line of lines) {
        const ready = parseSidecarReadyLine(line);
        if (!ready) continue;

        settled = true;
        cleanupStartupListeners();

        // Keep draining stdout/stderr so pipes never backpressure after startup.
        child.stdout?.resume();

        if (activeChild !== child) {
          void terminateChildProcess(child);
          resolve(null);
          return;
        }

        const info: PanvasAiSidecarInfo = {
          baseUrl: ready.baseUrl,
          token,
          mode: 'local',
          version: ready.version,
          source: 'electron-sidecar',
        };
        cachedInfo = info;
        resolve(info);
        return;
      }
    };

    const onError = (err: Error) => {
      failStartup(err);
    };

    // Drain stderr continuously to prevent child process pipe stalls.
    child.stderr?.resume();

    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', onStdoutData);
    child.once('error', onError);

    child.once('exit', (code, signal) => {
      if (activeChild === child) {
        activeChild = null;
        cachedInfo = null;
      }
      if (!settled) {
        failStartup(
          new Error(`AI sidecar exited before becoming ready (code=${String(code)}, signal=${String(signal)}).`),
        );
      }
    });

    readyTimeout = setTimeout(() => {
      failStartup(new Error(`AI sidecar did not become ready within ${READY_TIMEOUT_MS}ms.`));
    }, READY_TIMEOUT_MS);
  });
}

/**
 * Lazily start (or return cached) local AI sidecar connection details.
 * Concurrent calls share one in-flight startup promise.
 */
export async function getAiSidecarInfo(): Promise<PanvasAiSidecarInfo | null> {
  if (isSidecarDisabled(process.env)) {
    return null;
  }

  if (cachedInfo && isChildAlive(activeChild)) {
    return cachedInfo;
  }

  if (startPromise) {
    return startPromise;
  }

  const promise = startSidecar().finally(() => {
    if (startPromise === promise) {
      startPromise = null;
    }
  });
  startPromise = promise;
  return promise;
}

/** Idempotently shut down the active AI sidecar process tree if running. */
export async function shutdownAiSidecar(): Promise<void> {
  if (shutdownPromise) {
    return shutdownPromise;
  }

  const child = activeChild;
  activeChild = null;
  cachedInfo = null;
  startPromise = null;

  const promise = terminateChildProcess(child).finally(() => {
    if (shutdownPromise === promise) {
      shutdownPromise = null;
    }
  });
  shutdownPromise = promise;
  return promise;
}

/** Privileged IPC handler returning sidecar connection details to trusted top-level Panvas renderers only. */
export async function handleAiSidecarGetInfo(event: IpcMainInvokeEvent): Promise<PanvasAiSidecarInfo | null> {
  requireTrustedSender(event);
  return getAiSidecarInfo();
}
