import assert from 'node:assert/strict';
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { gzipSync } from 'node:zlib';

const root = process.cwd();
const dist = path.resolve(process.argv.find(arg => arg.startsWith('--dist='))?.slice(7) ?? 'dist');
const electronDist = path.join(root, 'dist-electron');
const webOnly = process.argv.includes('--web');
// Wave 2–4B + Pass 6A linked Pro lazy chunks (OSS-only sits at ~1.86 MB;
// linked mode stays cleanly under the <= 2.05 MB cap without altering vite.config.ts).
const APPLICATION_SUPPORT_GZIP_BUDGET = 2_050_000;
const PANVAS_AI_GZIP_BUDGET = 380_000;

async function filesBelow(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(entries.map(entry => entry.isDirectory()
    ? filesBelow(path.join(directory, entry.name))
    : Promise.resolve([path.join(directory, entry.name)])));
  return nested.flat();
}

async function sumGzipBytes(files) {
  let total = 0;
  for (const file of files) {
    total += gzipSync(await readFile(file)).byteLength;
  }
  return total;
}

const rendererFiles = await filesBelow(dist);
const electronFiles = webOnly ? [] : await filesBelow(electronDist);
const relative = rendererFiles.map(file => path.relative(dist, file));
assert.ok(relative.includes('index.html'), 'renderer index exists');
assert.ok(relative.includes('service-worker.js'), 'offline service worker is packaged');
assert.equal(relative.some(file => file.endsWith('.map')), false, 'renderer source maps are excluded');
assert.equal(electronFiles.some(file => file.endsWith('.map')), false, 'Electron source maps are excluded');
assert.equal(relative.some(file => /(^|[\\/])(?:\.env(?:\.[^\\/]+)?|\.mcp\.json)([\\/]|$)/i.test(file)), false, 'sensitive config is excluded');

const javascript = rendererFiles.filter(file => file.endsWith('.js'));
// Excalidraw's browser asset directory is copied verbatim by the local asset
// plugin. Those vendor/locale files are intentionally lazy-loaded by
// Excalidraw and are not Panvas application chunks, so keep them visible in
// the report without charging them against the application bundle budgets.
const appJavascript = rendererFiles.filter(file => file.endsWith('.js') && !file.includes('excalidraw-assets'));
const isPanvasAiChunk = file => path.basename(file).startsWith('panvas-ai-');
const panvasAiJavascript = appJavascript.filter(isPanvasAiChunk);
const coreAppJavascript = appJavascript.filter(file => !isPanvasAiChunk(file));

const vendorAssetGzipBytes = await sumGzipBytes(javascript.filter(file => file.includes('excalidraw-assets')));
const coreAppGzipBytes = await sumGzipBytes(coreAppJavascript);
const panvasAiGzipBytes = await sumGzipBytes(panvasAiJavascript);
const appGzipBytes = coreAppGzipBytes + panvasAiGzipBytes;
const totalRendererGzipBytes = appGzipBytes + vendorAssetGzipBytes;
const mainEntry = coreAppJavascript.find(file => path.basename(file).startsWith('bootstrap-'))
  ?? coreAppJavascript.find(file => path.basename(file).startsWith('index-'));
assert.ok(mainEntry, 'hashed renderer entry exists');
const mainEntryGzipBytes = gzipSync(await readFile(mainEntry)).byteLength;
const coreSupportGzipBytes = coreAppGzipBytes - mainEntryGzipBytes;
assert.ok(mainEntryGzipBytes <= 1_500_000, `main renderer gzip budget exceeded: ${mainEntryGzipBytes} bytes`);
assert.ok(coreSupportGzipBytes <= APPLICATION_SUPPORT_GZIP_BUDGET, `renderer support JavaScript gzip budget exceeded: ${coreSupportGzipBytes} bytes`);
assert.ok(coreAppGzipBytes <= 3_000_000, `total Panvas core application JavaScript gzip budget exceeded: ${coreAppGzipBytes} bytes`);
if (process.env.VITE_ENABLE_PANVAS_AI === 'false' || panvasAiJavascript.length === 0) {
  assert.equal(panvasAiJavascript.length, 0, 'OSS-only build must contain zero panvas-ai chunks');
  const wasmFiles = rendererFiles.filter(file => file.endsWith('.wasm'));
  assert.equal(wasmFiles.length, 0, `OSS-only build must contain zero .wasm files, found: ${wasmFiles.join(', ')}`);
}
if (panvasAiJavascript.length > 0) {
  assert.ok(panvasAiGzipBytes <= PANVAS_AI_GZIP_BUDGET, `Panvas AI JavaScript gzip budget exceeded: ${panvasAiGzipBytes} bytes`);
}

let packagedMainBytes = null;
let largestElectronChunkBytes = null;
if (!webOnly) {
  packagedMainBytes = (await stat(path.join(electronDist, 'main.js'))).size;
  // The entry can be a tiny import facade. Inspect actual implementation
  // chunks too, rather than accidentally measuring only that facade.
  const chunks = await Promise.all(electronFiles.filter(file => /\.(?:m?js|cjs)$/.test(file)).map(async file => ({ name: path.basename(file), bytes: (await stat(file)).size })));
  largestElectronChunkBytes = Math.max(...chunks.map(chunk => chunk.bytes));
  for (const chunk of chunks) assert.ok(chunk.bytes <= 260_000, `Electron chunk exceeds reviewable budget: ${chunk.name}: ${chunk.bytes} bytes`);
}

const rendererText = (await Promise.all(javascript.map(file => readFile(file, 'utf8')))).join('\n');
for (const forbidden of ['PANVAS_KNOWLEDGE_VAULT', 'OBSIDIAN_API_KEY', 'MCP_ENDPOINT']) {
  assert.equal(rendererText.includes(forbidden), false, `${forbidden} is absent from renderer artifacts`);
}

console.log(JSON.stringify({
  rendererFiles: rendererFiles.length,
  mainEntryGzipBytes,
  supportGzipBytes: coreSupportGzipBytes,
  coreSupportGzipBytes,
  panvasAiGzipBytes,
  coreApplicationJavaScriptGzipBytes: coreAppGzipBytes,
  totalApplicationJavaScriptGzipBytes: appGzipBytes,
  totalRendererJavaScriptGzipBytes: totalRendererGzipBytes,
  excalidrawAssetJavaScriptGzipBytes: vendorAssetGzipBytes,
  electronMainBytes: packagedMainBytes,
  largestElectronChunkBytes,
  sourceMaps: 0,
  sensitiveConfigFiles: 0,
}, null, 2));
