import { defineConfig, searchForWorkspaceRoot, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import electron from 'vite-plugin-electron/simple';
import path from 'path';
import { appendFileSync, cpSync, createReadStream, existsSync, statSync } from 'node:fs';
import dotenv from 'dotenv';
import { applyDevelopmentBrowserCsp, applyLinkedProPaymentCsp } from './src/config/browserCsp';

const explicitShellEnv = { ...process.env };
dotenv.config();
dotenv.config({ path: path.resolve(__dirname, '.env.local'), override: true });
for (const [key, value] of Object.entries(explicitShellEnv)) {
  if (value !== undefined) {
    process.env[key] = value;
  }
}

function normalizeFsPath(raw: string): string {
  let clean = raw.split('?')[0].replaceAll('\\', '/');
  if (clean.startsWith('/@fs/')) {
    clean = clean.slice(5);
    if (!/^[A-Za-z]:/.test(clean) && !clean.startsWith('/')) clean = '/' + clean;
  }
  return clean;
}

function findPanvasAiRoot(entryFile: string): string {
  const moduleDir = path.dirname(entryFile);
  let cursor = moduleDir;
  for (let depth = 0; depth < 3; depth++) {
    if (
      existsSync(path.join(cursor, 'tsconfig.json')) ||
      existsSync(path.join(cursor, 'package.json')) ||
      existsSync(path.join(cursor, '.git'))
    ) {
      return cursor;
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  return moduleDir;
}

function isPathInsideDir(targetPath: string, rootDir: string): boolean {
  if (!targetPath || targetPath.startsWith('\0')) return false;
  const cleanTarget = normalizeFsPath(targetPath);
  const cleanRoot = normalizeFsPath(path.resolve(rootDir)).replace(/\/?$/, '/');
  if (process.platform === 'win32') {
    return cleanTarget.toLowerCase().startsWith(cleanRoot.toLowerCase());
  }
  return cleanTarget.startsWith(cleanRoot);
}

function resolvePanvasAiPackagesPlugin(aiRoot: string): Plugin {
  const hostPkgPath = path.resolve(__dirname, 'package.json');
  return {
    name: 'panvas-ai-resolve-host-packages',
    enforce: 'pre',
    resolveId(source, importer, options) {
      if (!importer || !isPathInsideDir(importer, aiRoot)) return null;
      if (
        source.startsWith('.') ||
        source.startsWith('/') ||
        source.startsWith('\\') ||
        source.startsWith('\0') ||
        source.startsWith('@/') ||
        /^[A-Za-z]:/.test(source) ||
        /^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(source)
      ) {
        return null;
      }
      return this.resolve(source, hostPkgPath, { ...options, skipSelf: true });
    },
  };
}

// Optional release verification journal, outside the packaged output. It records
// actual rendered modules (including worker/main builds), without source code.
function moduleAuditPlugin(): Plugin {
  return { name: 'panvas-module-audit', apply: 'build', generateBundle: { order: 'post', handler(_options, bundle) {
    const target = process.env.PANVAS_BUNDLE_MODULE_AUDIT;
    if (!target) return;
    const resolved = path.resolve(target), artifacts = path.resolve(__dirname, 'artifacts') + path.sep;
    if (!resolved.startsWith(artifacts)) throw new Error('Bundle audit output must be inside artifacts.');
    const chunks = Object.values(bundle).filter(item => item.type === 'chunk').map(item => ({
      file: item.fileName, imports: item.imports, dynamicImports: item.dynamicImports,
      modules: Object.entries(item.modules).filter(([, value]) => value.renderedLength > 0).map(([id]) => id.replaceAll('\\', '/')),
    }));
    appendFileSync(resolved, JSON.stringify({ chunks }) + '\n');
  } } };
}

/** Vite builds URL workers before Rollup removes disabled development callers.
 * Keep every worker referenced by live output; omit only unreachable worker assets.
 */
function pruneUnreferencedWorkerAssets(): Plugin {
  return {
    name: 'panvas-prune-unreferenced-workers', apply: 'build', enforce: 'post',
    generateBundle: { order: 'post', handler(_options, bundle) {
      const names = Object.keys(bundle);
      const pending = names.filter(name => bundle[name].type === 'chunk' || /\.(?:html|css)$/.test(name));
      const reachable = new Set(pending);
      while (pending.length) {
        const item = bundle[pending.pop()!];
        const text = item.type === 'chunk' ? item.code : typeof item.source === 'string' ? item.source : new TextDecoder().decode(item.source);
        for (const name of names) if (!reachable.has(name) && text.includes(path.posix.basename(name))) {
          reachable.add(name); pending.push(name);
        }
      }
      const omitted = names.filter(name => bundle[name].type === 'asset' && /\.(?:js|wasm)$/.test(name) && !reachable.has(name));
      for (const name of omitted) delete bundle[name];
      if (omitted.length) this.info(`Omitted unreferenced worker assets: ${omitted.join(', ')}`);
    } },
  };
}

const defaultWebClientId = '486992017517-uog6ucb24pkidgp5tcg1icuif4a3sprc.apps.googleusercontent.com';
const googleWebClientId = process.env.VITE_PANVAS_GOOGLE_WEB_CLIENT_ID || defaultWebClientId;
process.env.VITE_PANVAS_GOOGLE_WEB_CLIENT_ID = googleWebClientId;
const googleClientId = process.env.PANVAS_GOOGLE_CLIENT_ID || '';
const googleClientSecret = process.env.PANVAS_GOOGLE_CLIENT_SECRET || process.env.PANVAS_GOOGLE_SECRET || '';

if (process.env.VITE_PANVAS_SYNC_V2 === undefined) {
  process.env.VITE_PANVAS_SYNC_V2 = 'true';
}

const excalidrawAssetsDir = path.resolve(__dirname, 'node_modules/@excalidraw/excalidraw/dist/excalidraw-assets');

function localExcalidrawAssets() {
  return {
    name: 'panvas-local-excalidraw-assets',
    configureServer(server: { middlewares: { use: (route: string, handler: (request: any, response: any, next: () => void) => void) => void } }) {
      // Development Excalidraw requests a separate vendor directory. Serve it
      // with the same bounded local-asset path checks as production assets.
      for (const directory of ['excalidraw-assets', 'excalidraw-assets-dev']) {
      const servedAssetsDir = path.resolve(excalidrawAssetsDir, '..', directory);
      server.middlewares.use(`/${directory}`, (request, response, next) => {
        try {
          const relativePath = decodeURIComponent((request.url ?? '/').split('?')[0]).replace(/^[/\\]+/, '');
          const assetPath = path.resolve(servedAssetsDir, relativePath);
          if (!assetPath.startsWith(`${servedAssetsDir}${path.sep}`) || !existsSync(assetPath) || !statSync(assetPath).isFile()) {
            next();
            return;
          }
          const extension = path.extname(assetPath);
          response.setHeader('Content-Type', extension === '.js' ? 'text/javascript'
            : extension === '.woff2' ? 'font/woff2'
              : extension === '.json' ? 'application/json' : 'application/octet-stream');
          createReadStream(assetPath).pipe(response);
        } catch {
          next();
        }
      });
      }
    },
    writeBundle(outputOptions: { dir?: string }) {
      const outputDir = path.resolve(__dirname, outputOptions.dir ?? 'dist');
      cpSync(excalidrawAssetsDir, path.join(outputDir, 'excalidraw-assets'), { recursive: true });
    },
  };
}

function copyMathOcrWorkerPlugin(): Plugin {
  return {
    name: 'panvas-copy-math-ocr-worker',
    writeBundle(outputOptions) {
      const outDir = path.resolve(__dirname, outputOptions.dir ?? 'dist-electron');
      for (const file of ['mathOcrCore.mjs', 'mathOcrWorker.mjs', 'cloudSyncWorker.mjs']) {
        const src = path.resolve(__dirname, 'electron', 'services', file);
        if (existsSync(src)) {
          cpSync(src, path.join(outDir, file));
        }
      }
    },
  };
}

function cleanElectronRollupOptions() {
  return {
    name: 'panvas-clean-electron-rollup-options',
    configResolved(config: any) {
      if (config.build?.rollupOptions) {
        delete config.build.rollupOptions.platform;
        const outputs = Array.isArray(config.build.rollupOptions.output)
          ? config.build.rollupOptions.output
          : config.build.rollupOptions.output ? [config.build.rollupOptions.output] : [];
        for (const out of outputs) {
          delete out.codeSplitting;
        }
      }
    },
  };
}

const LINKED_AI_CONNECT_SOURCES = ['https:', 'http://localhost:*', 'http://127.0.0.1:*'] as const;

/**
 * Linked Panvas AI builds need browser `connect-src` access for user-configured
 * cloud, LAN, and loopback model providers while keeping checked-in OSS HTML strict.
 */
function applyLinkedPanvasAiConnectSrcCsp(html: string): string {
  let matched = false;
  const updated = html.replace(
    /(<meta\b[^>]*http-equiv=["']Content-Security-Policy["'][^>]*\bconnect-src\s+)([^;"]+)/i,
    (_match, prefix: string, existingSources: string) => {
      matched = true;
      const existingTokens = new Set(existingSources.trim().split(/\s+/));
      const extraTokens = LINKED_AI_CONNECT_SOURCES.filter((token) => !existingTokens.has(token));
      return extraTokens.length > 0
        ? `${prefix}${existingSources.trimEnd()} ${extraTokens.join(' ')}`
        : `${prefix}${existingSources}`;
    },
  );
  if (!matched) {
    throw new Error('Panvas CSP connect-src directive is missing.');
  }
  return updated;
}

export default defineConfig(({ command, mode }) => {
  const aiEnabled = process.env.VITE_ENABLE_PANVAS_AI === 'true';
  const rawAiPath = process.env.PANVAS_AI_MODULE_PATH?.trim() || '';
  const resolvedAiEntry = aiEnabled && rawAiPath ? path.resolve(__dirname, rawAiPath, 'index.ts') : '';
  const hasLinkedPanvasAi = Boolean(resolvedAiEntry && existsSync(resolvedAiEntry));
  const panvasAiRoot = hasLinkedPanvasAi ? findPanvasAiRoot(resolvedAiEntry) : '';

  const isWebOnly =
    mode === 'web' ||
    mode === 'landing' ||
    process.env.PANVAS_DEV_WEB === 'true' ||
    process.env.PANVAS_WEB_BUILD === 'true' ||
    Boolean(process.env.VERCEL) ||
    Boolean(process.env.VERCEL_ENV) ||
    Boolean(process.env.CF_PAGES) ||
    Boolean(process.env.NETLIFY);

  return {
    base: isWebOnly ? '/' : './',
    plugins: [
      ...(hasLinkedPanvasAi ? [resolvePanvasAiPackagesPlugin(panvasAiRoot)] : []),
      react(),
      {
        name: 'panvas-browser-development-csp',
        transformIndexHtml: (html) => {
          const transformed = applyDevelopmentBrowserCsp(html, command === 'serve');
          return hasLinkedPanvasAi
            ? applyLinkedProPaymentCsp(applyLinkedPanvasAiConnectSrcCsp(transformed), true)
            : transformed;
        },
      },
      localExcalidrawAssets(),
      pruneUnreferencedWorkerAssets(),
      moduleAuditPlugin(),
      ...(!isWebOnly
        ? [
            electron({
              main: {
                entry: 'electron/main.ts',
                vite: {
                  plugins: [cleanElectronRollupOptions(), copyMathOcrWorkerPlugin(), moduleAuditPlugin()],
                  build: {
                    emptyOutDir: true,
                    rollupOptions: {
                      external: ['@huggingface/transformers', 'sharp', 'onnxruntime-node'],
                    },
                  },
                  define: {
                    'process.env.PANVAS_GOOGLE_CLIENT_ID': JSON.stringify(googleClientId),
                    'process.env.PANVAS_GOOGLE_CLIENT_SECRET': JSON.stringify(googleClientSecret),
                  },
                },
              },
              preload: {
                input: 'electron/preload.ts',
                vite: {
                  plugins: [cleanElectronRollupOptions(), moduleAuditPlugin()],
                  build: { emptyOutDir: false },
                },
              },
              renderer: {},
            }),
          ]
        : []),
    ],
  resolve: {
    dedupe: ['react', 'react-dom'],
    alias: {
      '@': path.resolve(__dirname, './src'),
      '@panvas/ai-runtime': hasLinkedPanvasAi
        ? resolvedAiEntry
        : path.resolve(__dirname, 'src/ai/noopExtension.ts'),
    },
  },
  worker: {
    // The neural recognition worker uses dynamic imports (transformers.js is
    // only fetched when local recognition is first used), which requires ES
    // module worker output instead of the default IIFE bundle.
    format: 'es',
    plugins: () => [moduleAuditPlugin()],
  },
  define: {
    'process.env': {
      IS_PREACT: 'false',
      NODE_ENV: JSON.stringify(process.env.NODE_ENV || 'development'),
    },
    'import.meta.env.VITE_PANVAS_GOOGLE_WEB_CLIENT_ID': JSON.stringify(googleWebClientId),
    'import.meta.env.VITE_PANVAS_SYNC_V2': JSON.stringify(process.env.VITE_PANVAS_SYNC_V2),
  },
  server: {
    port: 3000,
    open: true,
    allowedHosts: [
    'core-temple-mails-poster.trycloudflare.com',
  ],
    ...(hasLinkedPanvasAi
      ? {
          fs: {
            allow: [searchForWorkspaceRoot(process.cwd()), panvasAiRoot],
          },
        }
      : {}),
    watch: {
      ignored: ['**/src/Background Images/**'],
    },
  },
  preview: {
    port: 3000,
  },
  build: {
    target: 'esnext',
    sourcemap: false,
    // Standard compression passes; keep the existing release budgets intact.
    minify: 'terser',
    terserOptions: { maxWorkers: 2, compress: { passes: 2 } },
    rollupOptions: {
      output: {
        // Keep the shared runtime explicit; let dynamic route imports determine
        // editor ownership instead of hoisting shared utilities into editor chunks.
        manualChunks(id) {
          if (/node_modules[/\\](react|react-dom|scheduler)[/\\]/.test(id)) return 'vendor-react';
        },
        chunkFileNames(chunkInfo) {
          if (hasLinkedPanvasAi) {
            if (chunkInfo.facadeModuleId && isPathInsideDir(chunkInfo.facadeModuleId, panvasAiRoot)) {
              return 'assets/panvas-ai-[hash].js';
            }
            const coreSrcRoot = path.resolve(__dirname, 'src');
            const nonVirtual = chunkInfo.moduleIds.filter(id => !id.startsWith('\0'));
            if (
              nonVirtual.some(id => isPathInsideDir(id, panvasAiRoot))
              && !nonVirtual.some(id => isPathInsideDir(id, coreSrcRoot))
            ) {
              return 'assets/panvas-ai-[hash].js';
            }
          }
          return 'assets/[name]-[hash].js';
        },
      },
    },
  },
};
});
