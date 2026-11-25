import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import os from 'node:os';
import path from 'node:path';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { createServer, type ViteDevServer } from 'vite';

type AiSidecarModule = typeof import('../electron/ipc/ai-sidecar.ts');

let server: ViteDevServer;
let aiSidecar: AiSidecarModule;

function rendererEvent(url: string, parent: unknown = null) {
  return { senderFrame: { url, parent } } as unknown as Parameters<AiSidecarModule['handleAiSidecarGetInfo']>[0];
}

before(async () => {
  server = await createServer({
    configFile: false,
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true },
  });
  aiSidecar = await server.ssrLoadModule('/electron/ipc/ai-sidecar.ts') as AiSidecarModule;
});

after(async () => {
  await server?.close();
});

test('parseSidecarReadyLine accepts valid loopback ready JSON and rejects non-loopback or malformed lines', () => {
  assert.deepEqual(
    aiSidecar.parseSidecarReadyLine('{"event":"ready","baseUrl":"http://127.0.0.1:54321","mode":"local","version":"0.2.0"}'),
    { baseUrl: 'http://127.0.0.1:54321', mode: 'local', version: '0.2.0' },
  );

  const rejected = [
    '',
    '   ',
    'not-json',
    '[]',
    '{"event":"starting","baseUrl":"http://127.0.0.1:54321"}',
    '{"event":"ready","baseUrl":"http://localhost:54321","mode":"local"}',
    '{"event":"ready","baseUrl":"http://0.0.0.0:54321","mode":"local"}',
    '{"event":"ready","baseUrl":"http://192.168.1.10:54321","mode":"local"}',
    '{"event":"ready","baseUrl":"https://127.0.0.1:54321","mode":"local"}',
    '{"event":"ready","baseUrl":"http://127.0.0.1","mode":"local"}',
    '{"event":"ready","baseUrl":"http://127.0.0.1:0","mode":"local"}',
    '{"event":"ready","baseUrl":"http://127.0.0.1:70000","mode":"local"}',
    '{"event":"ready","baseUrl":"http://127.0.0.1:54321/api","mode":"local"}',
    '{"event":"ready","baseUrl":"http://user:pass@127.0.0.1:54321","mode":"local"}',
    '{"event":"ready","baseUrl":"http://127.0.0.1:54321","mode":"cloud"}',
  ];

  for (const line of rejected) {
    assert.equal(aiSidecar.parseSidecarReadyLine(line), null, `expected null for: ${line}`);
  }
});

test('resolveSidecarBinaryPath returns null when absent or disabled and resolves in priority order', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'panvas-ai-sidecar-'));
  try {
    const binName = process.platform === 'win32' ? 'panvas-ai.exe' : 'panvas-ai';
    const resourcesDir = path.join(root, 'resources');
    const appDir = path.join(root, 'app');
    const overrideFile = path.join(root, 'custom-panvas-ai.exe');
    const resourcesBin = path.join(resourcesDir, 'bin', binName);
    const appBin = path.join(appDir, 'bin', binName);

    assert.equal(
      aiSidecar.resolveSidecarBinaryPath({ env: {}, resourcesPath: resourcesDir, appPath: appDir }),
      null,
    );

    await mkdir(path.dirname(appBin), { recursive: true });
    await writeFile(appBin, 'app-bin');
    assert.equal(
      aiSidecar.resolveSidecarBinaryPath({ env: {}, resourcesPath: resourcesDir, appPath: appDir }),
      appBin,
    );

    await mkdir(path.dirname(resourcesBin), { recursive: true });
    await writeFile(resourcesBin, 'resources-bin');
    assert.equal(
      aiSidecar.resolveSidecarBinaryPath({ env: {}, resourcesPath: resourcesDir, appPath: appDir }),
      resourcesBin,
    );

    await writeFile(overrideFile, 'override-bin');
    assert.equal(
      aiSidecar.resolveSidecarBinaryPath({
        env: { PANVAS_AI_BINARY_PATH: overrideFile },
        resourcesPath: resourcesDir,
        appPath: appDir,
      }),
      overrideFile,
    );

    // Relative override is ignored and falls back to resourcesBin.
    assert.equal(
      aiSidecar.resolveSidecarBinaryPath({
        env: { PANVAS_AI_BINARY_PATH: 'relative/panvas-ai.exe' },
        resourcesPath: resourcesDir,
        appPath: appDir,
      }),
      resourcesBin,
    );

    // Disabled flags force null even when binaries exist.
    assert.equal(
      aiSidecar.resolveSidecarBinaryPath({
        env: { PANVAS_AI_SIDECAR_DISABLED: '1', PANVAS_AI_BINARY_PATH: overrideFile },
        resourcesPath: resourcesDir,
        appPath: appDir,
      }),
      null,
    );
    assert.equal(
      aiSidecar.resolveSidecarBinaryPath({
        env: { VITE_ENABLE_PANVAS_AI: 'false', PANVAS_AI_BINARY_PATH: overrideFile },
        resourcesPath: resourcesDir,
        appPath: appDir,
      }),
      null,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('buildSidecarChildEnv copies only safe OS baseline keys plus PANVAS_AI_AUTH_TOKEN', () => {
  const env = aiSidecar.buildSidecarChildEnv('secret-token-value', {
    PATH: '/usr/bin',
    HOME: '/home/panvas',
    PANVAS_GOOGLE_CLIENT_SECRET: 'must-not-leak',
    OPENAI_API_KEY: 'must-not-leak',
    UNDEFINED_KEY: undefined,
  });

  assert.deepEqual(env, {
    PATH: '/usr/bin',
    HOME: '/home/panvas',
    PANVAS_AI_AUTH_TOKEN: 'secret-token-value',
  });
});

test('handleAiSidecarGetInfo rejects untrusted senders with Untrusted IPC sender.', async () => {
  await assert.rejects(
    () => aiSidecar.handleAiSidecarGetInfo(rendererEvent('https://evil.test/app')),
    { message: 'Untrusted IPC sender.' },
  );
  await assert.rejects(
    () => aiSidecar.handleAiSidecarGetInfo(rendererEvent(pathToFileURL(path.join(process.cwd(), 'dist', 'index.html')).href, {})),
    { message: 'Untrusted IPC sender.' },
  );
  await assert.rejects(
    () => aiSidecar.handleAiSidecarGetInfo({ senderFrame: null } as unknown as Parameters<AiSidecarModule['handleAiSidecarGetInfo']>[0]),
    { message: 'Untrusted IPC sender.' },
  );

  // Trusted sender returns null silently when sidecar is disabled or absent.
  const prevDisabled = process.env.PANVAS_AI_SIDECAR_DISABLED;
  process.env.PANVAS_AI_SIDECAR_DISABLED = '1';
  try {
    const trustedUrl = pathToFileURL(path.join(process.cwd(), 'dist', 'index.html')).href;
    const result = await aiSidecar.handleAiSidecarGetInfo(rendererEvent(trustedUrl));
    assert.equal(result, null);
  } finally {
    if (prevDisabled === undefined) delete process.env.PANVAS_AI_SIDECAR_DISABLED;
    else process.env.PANVAS_AI_SIDECAR_DISABLED = prevDisabled;
  }
});
