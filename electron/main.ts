// Raise libuv's threadpool before async filesystem/crypto calls initialize so
// OneDrive fsyncs cannot starve concurrent page/image/PDF reads.
if (!process.env.UV_THREADPOOL_SIZE) {
  process.env.UV_THREADPOOL_SIZE = '12';
}

import path from 'path';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'url';
import { app, BrowserWindow, ipcMain, screen, shell, type WebContents } from 'electron';
import { isAudioOnlyMediaCheck, isAudioOnlyMediaRequest, isTrustedRendererUrl } from './security-policy.js';
import { registerDomainHandlers } from './ipc/domain-handlers.js';
import { registerKnowledgeHandlers } from './ipc/knowledge-handlers.js';
import { registerRecognitionHandlers } from './ipc/recognition-handlers.js';
import { registerCloudSyncDiagnosticHandler } from './ipc/cloudsync-diagnostic-handler.js';
import { writeQueue } from './ipc/write-queue.js';
import { GracefulShutdownController } from './graceful-shutdown.js';
import { classifyWriteEntityKind, freezeFlightRecorder, registerFreezeDiagHandler } from './services/freezeFlightRecorder.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// The built directory structure
//
// ├─┬ dist-electron
// │ ├─┬ main.js
// │ └─┬ preload.js
// ├─┬ dist
// │ └── index.html

process.env.APP_ROOT = path.join(__dirname, '..');
// An installed app must always load its packaged renderer. A stale development
// environment must not redirect the privileged shell or widen IPC trust.
if (app.isPackaged) delete process.env.VITE_DEV_SERVER_URL;

// Gate 0 performance runs must never touch the normal Electron profile. This
// switch is development-only, opt-in, and leaves the app id and default path
// unchanged for every ordinary launch.
if (!app.isPackaged && process.env.PANVAS_GATE0_PROFILE === '1') {
  const isolatedUserData = process.env.PANVAS_GATE0_USER_DATA;
  if (!isolatedUserData || !path.isAbsolute(isolatedUserData)) {
    throw new Error('PANVAS_GATE0_USER_DATA must be an absolute disposable path.');
  }
  app.setPath('userData', isolatedUserData);
  const debuggingPort = process.env.PANVAS_GATE0_DEBUG_PORT;
  if (debuggingPort && /^\d{4,5}$/.test(debuggingPort)) {
    app.commandLine.appendSwitch('remote-debugging-port', debuggingPort);
  }
}

export function focusExistingWindow(targetWindow: {
  isMinimized(): boolean;
  restore(): void;
  isVisible(): boolean;
  show(): void;
  focus(): void;
} | null | undefined): void {
  if (!targetWindow) return;
  if (targetWindow.isMinimized()) {
    targetWindow.restore();
  }
  if (!targetWindow.isVisible()) {
    targetWindow.show();
  }
  targetWindow.focus();
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();

export const MAIN_DIST = path.join(process.env.APP_ROOT, 'dist-electron');
export const RENDERER_DIST = path.join(process.env.APP_ROOT, 'dist');
export const VITE_DEV_SERVER_URL = process.env.VITE_DEV_SERVER_URL;

process.env.VITE_PUBLIC = VITE_DEV_SERVER_URL
  ? path.join(process.env.APP_ROOT, 'public')
  : RENDERER_DIST;

// Prefer the packaged multi-resolution ICO, while retaining the existing PNG
// during development and for environments where the build asset is absent.
const packagedIconPath = path.join(process.env.APP_ROOT, 'build', 'icon.ico');
const appIconPath = existsSync(packagedIconPath)
  ? packagedIconPath
  : path.join(process.env.VITE_PUBLIC, 'panvas_logo.png');

let win: BrowserWindow | null;

function isSafeExternalUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function isTrustedAppUrl(url: string): boolean {
  return isTrustedRendererUrl(url, VITE_DEV_SERVER_URL, RENDERER_DIST);
}

function createWindow() {
  // Open at a genuinely desktop-sized fraction of the work area instead of a
  // fixed 1200x800 that reads as a small window on large displays.
  // PANVAS_TEST_WINDOW=WxH lets automated validation launch exact sizes.
  const workArea = screen.getPrimaryDisplay().workArea;
  const testBounds = /^(\d{3,5})x(\d{3,5})$/.exec(process.env.PANVAS_TEST_WINDOW ?? '');
  win = new BrowserWindow({
    width: testBounds ? Number(testBounds[1]) : Math.round(Math.min(workArea.width * 0.82, 1560)),
    height: testBounds ? Number(testBounds[2]) : Math.round(Math.min(workArea.height * 0.88, 980)),
    // Match Panvas's primary surface background so startup/resizes never flash bare white.
    backgroundColor: '#191c1d',
    // Half-window layouts on 1366px laptops and tablet-sized windows must stay
    // usable: below this the responsive toolbar falls into compact mode and the
    // sidebar can no longer be compensated for by the main content area.
    minWidth: 680,
    minHeight: 600,
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: '#00000000', // Transparent overlay so native buttons blend seamlessly with any header theme
      symbolColor: '#ffffff', // corrected to the active theme by the renderer's theme sync
      height: 44,
    },
    autoHideMenuBar: true, // Remove default Electron menu bar
    icon: appIconPath, // Configure the correct Panvas app icon
    webPreferences: {
      preload: path.join(__dirname, 'preload.mjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      devTools: Boolean(VITE_DEV_SERVER_URL),
    },
  });

  // The shell always renders at native Chromium zoom. Chromium persists a
  // per-origin zoom in the profile, so pin it back to 1: a leftover Ctrl+/-
  // setting would otherwise corrupt responsive breakpoints and notebook
  // geometry. Panvas's document zoom is handled by the notebook viewport.
  win.webContents.on('did-finish-load', () => {
    win?.webContents.setZoomFactor(1);
  });
  // And keep it pinned: Ctrl +/- and pinch otherwise persist shell zoom per
  // origin, which the viewport-sensitive layout cannot tolerate.
  win.webContents.on('zoom-changed', (_event, _direction) => {
    win?.webContents.setZoomFactor(1);
  });

  void win.webContents.setVisualZoomLevelLimits(1, 1);
  win.webContents.on('will-attach-webview', (event) => event.preventDefault());
  const isTrustedMainContents = (webContents: WebContents | null): boolean => Boolean(
    webContents && win && webContents.id === win.webContents.id && isTrustedAppUrl(webContents.getURL()),
  );
  win.webContents.session.setPermissionCheckHandler((webContents, permission, _origin, details) => {
    return isTrustedMainContents(webContents)
      && isAudioOnlyMediaCheck(permission, details.mediaType, details.isMainFrame);
  });
  win.webContents.session.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const mediaTypes = 'mediaTypes' in details ? details.mediaTypes : undefined;
    const trustedRequest = isTrustedMainContents(webContents)
      && isTrustedAppUrl(details.requestingUrl)
      && isAudioOnlyMediaRequest(permission, mediaTypes, details.isMainFrame);
    callback(trustedRequest);
  });

  if (VITE_DEV_SERVER_URL) {
    win.loadURL(VITE_DEV_SERVER_URL);
  } else {
    win.loadFile(path.join(RENDERER_DIST, 'index.html'));
  }

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternalUrl(url)) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  win.webContents.on('will-navigate', (event, url) => {
    if (!isTrustedAppUrl(url)) event.preventDefault();
  });

  win.on('enter-full-screen', () => {
    if (win && !win.isDestroyed()) {
      win.webContents.send('window:fullScreenChanged', true);
    }
  });
  win.on('leave-full-screen', () => {
    if (win && !win.isDestroyed()) {
      win.webContents.send('window:fullScreenChanged', false);
    }
  });
  win.webContents.on('render-process-gone', (_event, details) => {
    freezeFlightRecorder.recordProcessEvent('renderer', `gone:${details.reason}:${details.exitCode}`);
  });
  win.on('unresponsive', () => {
    freezeFlightRecorder.recordProcessEvent('renderer', 'unresponsive');
  });
  win.on('responsive', () => {
    freezeFlightRecorder.recordProcessEvent('renderer', 'responsive');
  });
}

if (!gotSingleInstanceLock) {
  app.quit();
} else {
  if (process.defaultApp && process.argv.length >= 2) {
    app.setAsDefaultProtocolClient('panvas', process.execPath, [path.resolve(process.argv[1])]);
  } else {
    app.setAsDefaultProtocolClient('panvas');
  }

  let authProtocolPromise: Promise<typeof import('./ipc/auth-protocol.js')> | null = null;
  const loadAuthProtocol = () => (authProtocolPromise ??= import('./ipc/auth-protocol.js'));
  let fileOpenPromise: Promise<typeof import('./ipc/file-open.js')> | null = null;
  const loadFileOpen = () => (fileOpenPromise ??= import('./ipc/file-open.js'));

  app.on('second-instance', (_event, argv) => {
    focusExistingWindow(win);
    void loadAuthProtocol().then((m) => m.dispatchAuthCallbackFromArgv(argv, win));
    void loadFileOpen().then((m) => m.dispatchOpenedFilesFromArgv(argv, win));
  });

  app.on('open-url', (event, url) => {
    event.preventDefault();
    focusExistingWindow(win);
    void loadAuthProtocol().then((m) => m.dispatchAuthCallbackUrl(url, win));
  });

  app.on('open-file', (event, filePath) => {
    event.preventDefault();
    focusExistingWindow(win);
    void loadFileOpen().then((m) => m.registerOpenedFilePaths([filePath], win));
  });

  let mathOcrPromise: Promise<typeof import('./ipc/math-ocr-handlers.js')> | null = null;
  const loadMathOcr = () => (mathOcrPromise ??= import('./ipc/math-ocr-handlers.js'));
  let aiSidecarPromise: Promise<typeof import('./ipc/ai-sidecar.js')> | null = null;
  const loadAiSidecar = () => (aiSidecarPromise ??= import('./ipc/ai-sidecar.js'));
  let secureStorePromise: Promise<typeof import('./ipc/secure-store.js')> | null = null;
  const loadSecureStore = () => (secureStorePromise ??= import('./ipc/secure-store.js'));
  let discordRpcPromise: Promise<typeof import('./discord-rpc.js')> | null = null;
  const loadDiscordRpc = () => (discordRpcPromise ??= import('./discord-rpc.js'));

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      if (aiSidecarPromise) void aiSidecarPromise.then((m) => m.shutdownAiSidecar());
      app.quit();
      win = null;
    }
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });

  const gracefulShutdown = new GracefulShutdownController({
    begin: () => writeQueue.beginShutdown(),
    flush: async () => {
      await Promise.all([
        writeQueue.flush(),
        aiSidecarPromise ? aiSidecarPromise.then((m) => m.shutdownAiSidecar()) : Promise.resolve(),
      ]);
    },
    quit: () => app.quit(),
    onFailure: (error) => console.error('[Shutdown] Pending writes did not flush cleanly.', error),
    timeoutMs: 15_000,
  });

  let discordRpcDestroyed = false;
  let discordRpcStartTimer: ReturnType<typeof setTimeout> | null = null;
  app.on('before-quit', () => {
    if (discordRpcStartTimer !== null) {
      clearTimeout(discordRpcStartTimer);
      discordRpcStartTimer = null;
    }
    if (!discordRpcDestroyed) {
      discordRpcDestroyed = true;
      if (discordRpcPromise) void discordRpcPromise.then(m => m.destroyDiscordRpc());
    }
  });

  app.on('before-quit', (event) => {
    if (mathOcrPromise) void mathOcrPromise.then(m => m.shutdownMathOcrWorker());
    void import('./ipc/cloudsync-worker-host.js').then(m => m.shutdownCloudSyncWorker()).catch(() => {});
    if (aiSidecarPromise) void aiSidecarPromise.then((m) => m.shutdownAiSidecar());
    void freezeFlightRecorder.flushNow().finally(() => freezeFlightRecorder.dispose());
    gracefulShutdown.handleBeforeQuit(event);
  });

  app.on('child-process-gone', (_event, details) => {
    if (details.type === 'GPU') {
      freezeFlightRecorder.recordProcessEvent('gpu', `gone:${details.reason}:${details.exitCode}`);
    }
  });

  app.whenReady().then(() => {
    freezeFlightRecorder.init(app.getPath('userData'), {
      memSampler: () => {
        const metrics = app.getAppMetrics();
        const mem: { browser?: number; gpu?: number; renderer?: number; syncWorker?: number } = {};
        for (const m of metrics) {
          const mb = Math.round((m.memory.workingSetSize / 1024) * 10) / 10;
          if (m.type === 'Browser') mem.browser = (mem.browser ?? 0) + mb;
          else if (m.type === 'GPU') mem.gpu = (mem.gpu ?? 0) + mb;
          else if (m.type === 'Tab') mem.renderer = (mem.renderer ?? 0) + mb;
          else if (m.serviceName === 'panvas-cloud-sync') mem.syncWorker = mb;
        }
        return mem;
      },
    });
    writeQueue.setSlowWriteObserver((event) => {
      freezeFlightRecorder.recordWriteQueueSlow(event.durMs, {
        entityKind: classifyWriteEntityKind(event.filePath),
        priority: event.priority,
        retries: event.retries,
        errCode: event.errCode,
        fgDepth: event.fgDepth,
        bgDepth: event.bgDepth,
      });
    });
    registerFreezeDiagHandler(ipcMain);
    registerDomainHandlers();
    registerKnowledgeHandlers();
    registerRecognitionHandlers();
    registerCloudSyncDiagnosticHandler(ipcMain);
    ipcMain.handle('mathOcr:getStatus', (e) => loadMathOcr().then(m => m.handleMathOcrGetStatus(e)));
    ipcMain.handle('mathOcr:downloadModel', (e) => loadMathOcr().then(m => m.handleMathOcrDownloadModel(e)));
    ipcMain.handle('mathOcr:recognizeImage', (e, png) => loadMathOcr().then(m => m.handleMathOcrRecognizeImage(e, png)));
    ipcMain.handle('mathOcr:cancel', (e) => loadMathOcr().then(m => m.handleMathOcrCancel(e)));
    ipcMain.handle('mathOcr:removeModel', (e) => loadMathOcr().then(m => m.handleMathOcrRemoveModel(e)));
    ipcMain.handle('aiSidecar:getInfo', (e) => loadAiSidecar().then((m) => m.handleAiSidecarGetInfo(e)));
    ipcMain.handle('secureStore:get', (e, key) => loadSecureStore().then(m => m.handleSecureStoreGet(e, key)));
    ipcMain.handle('secureStore:set', (e, key, value) => loadSecureStore().then(m => m.handleSecureStoreSet(e, key, value)));
    ipcMain.handle('secureStore:delete', (e, key) => loadSecureStore().then(m => m.handleSecureStoreDelete(e, key)));
    ipcMain.handle('auth:consumePendingCallback', (e) => loadAuthProtocol().then((m) => m.handleAuthConsumePendingCallback(e)));
    ipcMain.handle('auth:openExternalUrl', (e, url) => loadAuthProtocol().then((m) => m.handleAuthOpenExternalUrl(e, url)));
    ipcMain.handle('fileOpen:consumePending', (e) => loadFileOpen().then((m) => m.handleFileOpenConsumePending(e)));
    ipcMain.handle('fileOpen:readApprovedFile', (e, filePath) => loadFileOpen().then((m) => m.handleFileOpenReadApproved(e, filePath)));
    void loadAuthProtocol().then((m) => m.dispatchAuthCallbackFromArgv(process.argv, win));
    void loadFileOpen().then((m) => m.dispatchOpenedFilesFromArgv(process.argv, win));
    void import('./ipc/cloudsync-handlers.js').then(({ registerCloudSyncHandlers }) => {
      registerCloudSyncHandlers(ipcMain);
      createWindow();
      discordRpcStartTimer = setTimeout(() => {
        discordRpcStartTimer = null;
        if (!discordRpcDestroyed) {
          void loadDiscordRpc().then(m => m.initDiscordRpc({
            debugLogs: !app.isPackaged,
          }));
        }
      }, 4_000);
      discordRpcStartTimer.unref?.();
    });
  });
}
