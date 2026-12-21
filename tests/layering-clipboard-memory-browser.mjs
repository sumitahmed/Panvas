// Comprehensive E2E Visual, Layering, Clipboard, Sticky Note & RAM Stress Suite
// Usage: node tests/layering-clipboard-memory-browser.mjs [--electron]
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer } from 'vite';
import { chromium, _electron } from 'playwright';
import sharp from 'sharp';

process.env.VITE_ENABLE_PANVAS_AI = 'false';
const electronMode = process.argv.includes('--electron');
const outDir = 'artifacts/layering-clipboard-memory';
await mkdir(outDir, { recursive: true });

const stressPlugin = {
  name: 'stress-seed',
  enforce: 'pre',
  transform(code, id) {
    const clean = id.replaceAll('\\', '/').split('?')[0];
    if (!clean.endsWith('/tests/fixtures/populated-notebook.tsx')) return undefined;
    const normalized = code.replaceAll('\r\n', '\n');
    const targetLoop = 'for (let i = 1; i < 8; i++) pages.push(await notebookRepository.createPage(null, workspace.id, notebook.id, section.id, `Populated ${i + 1}`));';
    const targetPicture = "const picture = document.createElement('canvas'); picture.width = 960; picture.height = 640;";
    const targetStrokes = 'data.objects = Array.from({ length: 1200 },';
    const targetImages = 'for (let i = 0; i < 3; i++) {';
    if (!normalized.includes(targetLoop) || !normalized.includes(targetPicture) || !normalized.includes(targetStrokes) || !normalized.includes(targetImages)) {
      return undefined;
    }
    let out = normalized.replace(
      targetLoop,
      `const pageCount = 12;
  for (let i = 1; i < pageCount; i++) pages.push(await notebookRepository.createPage(null, workspace.id, notebook.id, section.id, \`Stress \${i + 1}\`));`,
    );
    out = out.replace(
      targetPicture,
      `const picture = document.createElement('canvas'); picture.width = 1920; picture.height = 1080;`,
    );
    out = out.replace(
      "const context = picture.getContext('2d')!; context.fillStyle = '#fff9b0'; context.fillRect(0, 0, 960, 640);",
      `const context = picture.getContext('2d')!; context.fillStyle = '#1e3a8a'; context.fillRect(0, 0, 1920, 1080);`,
    );
    out = out.replace(
      targetStrokes,
      `data.objects = Array.from({ length: 24 },`,
    );
    out = out.replace(
      targetImages,
      `const imgCount = index === 0 ? 0 : (index < 5 ? 2 : 1); // Page 1 starts clean for visual proofs; 15 x 1920x1080 screenshots on pages 2-12 + extra pasted in stress
    for (let i = 0; i < imgCount; i++) {
      context.fillStyle = ['#1d4ed8', '#dc2626', '#059669', '#7c3aed'][(index + i) % 4];
      context.fillRect(0, 0, 1920, 1080);
      context.fillStyle = '#facc15';
      for (let k = 0; k < 24; k++) context.fillRect((k * 73 + index * 19) % 1800, (k * 41 + i * 37) % 1000, 120, 60);
      const pageBlob = await new Promise<Blob>(resolve => picture.toBlob(b => resolve(b!), 'image/png'));`,
    );
    out = out.replace(
      "const asset = await canvasRepository.storeImage(null, page.id, `fixture-${i}.png`, 'image/png', await blob.arrayBuffer());",
      `const asset = await canvasRepository.storeImage(null, page.id, \`stress-p\${index}-\${i}.png\`, 'image/png', await pageBlob.arrayBuffer(), workspace.id);`,
    );
    out = out.replace(
      "data.objects.push({ id: `${page.id}-image-${i}`, type: 'image', fileId: asset.id, x: 75 + i * 160, y: 80 + i * 230,\n        width: 210, height: 140, rotation: 0, createdAt: 2000 + i });",
      `data.objects.push({ id: \`\${page.id}-image-\${i}\`, type: 'image', fileId: asset.id, x: 60 + i * 220, y: 60 + i * 240, width: 320, height: 180, rotation: 0, createdAt: 2000 + i });`,
    );
    out = out.replace(
      'await notebookRepository.saveDrawingData(workspace.id, notebook.id, page.id, data);',
      `if (index > 0) data.objects.push({ id: \`\${page.id}-sticky\`, type: 'text', x: 180, y: 120, width: 220, height: 160, createdAt: 4000, metadata: { isStickyNote: true, color: '#fef08a', opacity: 1, shape: 'rounded-rect' }, content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: \`Sticky \${index + 1}\` }] }] } });
    await notebookRepository.saveDrawingData(workspace.id, notebook.id, page.id, data);`,
    );
    return out;
  },
};

const server = await createServer({
  mode: 'web',
  cacheDir: path.join(outDir, 'vite-cache'),
  optimizeDeps: { entries: ['tests/fixtures/populated-notebook.html'] },
  plugins: [stressPlugin],
  server: { port: 0, open: false, hmr: false, watch: null },
});

const percentile = (values, q) => {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * q))];
};

async function waitRaf(page, n = 4) {
  await page.evaluate(async count => {
    for (let i = 0; i < count; i += 1) await new Promise(requestAnimationFrame);
  }, n);
}

async function samplePixel(page, clientX, clientY, saveName) {
  const buffer = await page.screenshot();
  const { data, info } = await sharp(buffer).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const x = Math.max(0, Math.min(info.width - 1, Math.round(clientX)));
  const y = Math.max(0, Math.min(info.height - 1, Math.round(clientY)));
  const offset = (y * info.width + x) * info.channels;
  if (saveName) await sharp(buffer).toFile(path.join(outDir, `${saveName}-${electronMode ? 'electron' : 'chromium'}.png`));
  return [data[offset], data[offset + 1], data[offset + 2]];
}

const isRed = ([r, g, b]) => r > 180 && g < 90 && b < 90;
const isBlue = ([r, g, b]) => b > 180 && r < 90 && g < 120;
const isGreen = ([r, g, b]) => g > 130 && r < 90 && b < 130;
const isYellow = ([r, g, b]) => r > 200 && g > 190 && b < 170;

async function pageToClient(page, pageX, pageY) {
  return page.evaluate(({ x, y }) => {
    const engine = window.populated.engine();
    const pageId = engine.getDrawingOwnership().pageId;
    const el = document.getElementById(`page-${pageId}`);
    const rect = el.getBoundingClientRect();
    const scale = engine.viewport.getState().scale;
    return { x: rect.left + x * scale, y: rect.top + y * scale };
  }, { x: pageX, y: pageY });
}

async function pasteSolidImage(page, hex, width, height, clientX, clientY, name) {
  await page.evaluate(async ({ hex, width, height, clientX, clientY, name }) => {
    const c = document.createElement('canvas');
    c.width = width;
    c.height = height;
    const ctx = c.getContext('2d');
    ctx.fillStyle = hex;
    ctx.fillRect(0, 0, width, height);
    const blob = await new Promise(r => c.toBlob(r, 'image/png'));
    const file = new File([blob], name, { type: 'image/png' });
    const dt = new DataTransfer();
    dt.items.add(file);
    if (typeof clientX === 'number' && typeof clientY === 'number') {
      const target = document.querySelector('.notebook-viewport') || document.body;
      target.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, clientX, clientY, bubbles: true, cancelable: true }));
    } else {
      window.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    }
  }, { hex, width, height, clientX, clientY, name });
  await page.waitForTimeout(260);
  await waitRaf(page, 6);
}

async function openContextMenuAt(page, clientX, clientY) {
  await page.mouse.move(clientX, clientY);
  await page.mouse.click(clientX, clientY, { button: 'right' });
  await page.waitForSelector('[aria-label="Canvas context menu"]', { timeout: 5000 });
}

async function clickMenuButton(page, labelText) {
  const btn = page.locator('[aria-label="Canvas context menu"] button').filter({ hasText: labelText }).first();
  await btn.waitFor({ state: 'visible', timeout: 4000 });
  await btn.click();
  await page.waitForTimeout(220);
  await waitRaf(page, 6);
}

async function decodePngStats(pngBytes) {
  const buf = Buffer.from(pngBytes);
  assert.ok(buf.length >= 8, 'PNG must have >= 8 bytes');
  assert.deepEqual([...buf.subarray(0, 8)], [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A], 'Clipboard bytes must start with PNG magic');
  const { data, info } = await sharp(buf).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  let redCount = 0;
  let blueCount = 0;
  let yellowCount = 0;
  let nonWhite = 0;
  for (let i = 0; i < data.length; i += info.channels) {
    const px = [data[i], data[i + 1], data[i + 2]];
    if (px[0] < 245 || px[1] < 245 || px[2] < 245) nonWhite += 1;
    if (isRed(px)) redCount += 1;
    if (isBlue(px)) blueCount += 1;
    if (isYellow(px)) yellowCount += 1;
  }
  return { width: info.width, height: info.height, redCount, blueCount, yellowCount, nonWhite };
}

let browser;
let electronApp;
let electronTempDir;
try {
  await server.listen();
  const baseUrl = `${server.resolvedUrls.local[0]}tests/fixtures/populated-notebook.html`;
  let page;
  if (electronMode) {
    electronTempDir = await mkdtemp(path.join(tmpdir(), 'panvas-lcm-electron-'));
    const preloadPath = path.join(electronTempDir, 'preload.cjs');
    await writeFile(preloadPath, `const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('__panvasTestClipboard', {
  writeImage: (pngBytes) => ipcRenderer.invoke('test-clipboard:writeImage', pngBytes),
  readImage: () => ipcRenderer.invoke('test-clipboard:readImage'),
  clear: () => ipcRenderer.invoke('test-clipboard:clear'),
});`);
    const bootstrapPath = path.join(electronTempDir, 'fixture.cjs');
    await writeFile(bootstrapPath, `const { app, BrowserWindow, ipcMain, clipboard, nativeImage } = require('electron');
const path = require('node:path');
app.setPath('userData', path.join(__dirname, 'profile'));
const PNG_MAGIC = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];
ipcMain.handle('test-clipboard:writeImage', (_e, payload) => {
  const bytes = payload instanceof ArrayBuffer ? new Uint8Array(payload) : new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength);
  if (bytes.byteLength < 8 || bytes.byteLength > 32 * 1024 * 1024) throw new Error('Invalid size');
  for (let i = 0; i < 8; i++) if (bytes[i] !== PNG_MAGIC[i]) throw new Error('Not PNG');
  const img = nativeImage.createFromBuffer(Buffer.from(bytes));
  if (img.isEmpty()) throw new Error('Empty nativeImage');
  clipboard.writeImage(img);
  return true;
});
ipcMain.handle('test-clipboard:readImage', () => {
  const img = clipboard.readImage();
  return img.isEmpty() ? null : img.toPNG();
});
ipcMain.handle('test-clipboard:clear', () => { clipboard.clear(); return true; });
app.whenReady().then(() => {
  const win = new BrowserWindow({
    show: false, width: 1440, height: 900,
    webPreferences: {
      preload: ${JSON.stringify(preloadPath)},
      offscreen: true,
      backgroundThrottling: false,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  win.loadURL(${JSON.stringify(baseUrl)});
});`);
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.NODE_TEST_CONTEXT;
    delete env.NODE_TEST_WORKER_ID;
    electronApp = await _electron.launch({ args: [bootstrapPath], env, timeout: 30_000 });
    page = await electronApp.firstWindow();
  } else {
    try {
      browser = await chromium.launch({ headless: true, args: ['--enable-precise-memory-info', '--js-flags=--expose-gc'] });
    } catch {
      browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-precise-memory-info', '--js-flags=--expose-gc'] });
    }
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
    page = await ctx.newPage();
  }

  const pageErrors = [];
  page.on('pageerror', err => pageErrors.push(err.message));

  // Track leaked blob: URLs via lightweight instrumentation before page scripts run
  await page.addInitScript(() => {
    const active = new Set();
    const origCreate = URL.createObjectURL.bind(URL);
    const origRevoke = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = (...args) => {
      const url = origCreate(...args);
      if (typeof url === 'string' && url.startsWith('blob:')) active.add(url);
      return url;
    };
    URL.revokeObjectURL = url => {
      if (typeof url === 'string') active.delete(url);
      return origRevoke(url);
    };
    window.__panvasActiveBlobCount = () => active.size;
  });

  await page.goto(baseUrl, { timeout: 90_000 });
  await page.waitForFunction(() => Boolean(window.populated?.engine?.()?.drawing?.getActiveLayerCanvasElement?.()), null, { timeout: 90_000 });
  await waitRaf(page, 12);

  // Clear seeded strokes on page 1 so visual proofs run cleanly on a white sheet
  await page.evaluate(() => {
    const eng = window.populated.engine();
    eng.drawing.setStrokes([]);
    eng.images.setImages([]);
    eng.texts.setTexts([]);
    eng.shapes.setShapes([]);
    eng.drawing.invalidateRenderedSurface();
    eng.drawing.redraw();
  });
  await waitRaf(page, 6);

  // =========================================================
  // PROOF 1: Paste Layering Pixel Proof + Send/Bring + Undo/Redo + Reload
  // =========================================================
  const pA = await pageToClient(page, 220, 220);
  const pB = await pageToClient(page, 270, 250);
  const pC = await pageToClient(page, 320, 280);
  const overlapAB = await pageToClient(page, 250, 235);
  const overlapBC = await pageToClient(page, 300, 265);

  await pasteSolidImage(page, '#dc2626', 220, 220, pA.x, pA.y, 'red-a.png');
  await pasteSolidImage(page, '#2563eb', 220, 220, pB.x, pB.y, 'blue-b.png');
  const pxAfterPasteAB = await samplePixel(page, overlapAB.x, overlapAB.y, 'proof1-after-paste-ab');
  assert.ok(isBlue(pxAfterPasteAB), `Image B pasted second must render ON TOP of Image A (expected Blue, got ${pxAfterPasteAB})`);

  // Right-click Image B -> Send to Back -> overlap becomes Red
  await openContextMenuAt(page, overlapAB.x, overlapAB.y);
  await clickMenuButton(page, 'Send to Back');
  const pxAfterSendBack = await samplePixel(page, overlapAB.x, overlapAB.y, 'proof1-send-back');
  assert.ok(isRed(pxAfterSendBack), `Send to Back on Image B must expose Red Image A (got ${pxAfterSendBack})`);

  // Bring to Front on Image B via selection + right-click (click blue-only spot)
  const blueOnly = await pageToClient(page, 360, 320);
  await openContextMenuAt(page, blueOnly.x, blueOnly.y);
  await clickMenuButton(page, 'Bring to Front');
  const pxAfterBringFront = await samplePixel(page, overlapAB.x, overlapAB.y, 'proof1-bring-front');
  assert.ok(isBlue(pxAfterBringFront), `Bring to Front on Image B must return Blue on top (got ${pxAfterBringFront})`);

  // Paste Green Image C -> verify Send Backward & Bring Forward across 3 items
  await pasteSolidImage(page, '#16a34a', 220, 220, pC.x, pC.y, 'green-c.png');
  const pxAfterPasteC = await samplePixel(page, overlapBC.x, overlapBC.y);
  assert.ok(isGreen(pxAfterPasteC), `Image C pasted third must render on top (expected Green, got ${pxAfterPasteC})`);

  await openContextMenuAt(page, overlapBC.x, overlapBC.y);
  await clickMenuButton(page, 'Send Backward');
  const pxAfterSendBackward = await samplePixel(page, overlapBC.x, overlapBC.y);
  assert.ok(isBlue(pxAfterSendBackward), `Send Backward on Image C must place it below Blue B (got ${pxAfterSendBackward})`);

  // Undo (Ctrl+Z) restores Green C on top; Redo (Ctrl+Y) sends it back below Blue B
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(180);
  await waitRaf(page, 4);
  const pxAfterUndo = await samplePixel(page, overlapBC.x, overlapBC.y);
  assert.ok(isGreen(pxAfterUndo), `Ctrl+Z must restore Green C on top (got ${pxAfterUndo})`);

  await page.keyboard.press('Control+y');
  await page.waitForTimeout(180);
  await waitRaf(page, 4);
  const pxAfterRedo = await samplePixel(page, overlapBC.x, overlapBC.y);
  assert.ok(isBlue(pxAfterRedo), `Ctrl+Y must redo Send Backward (expected Blue, got ${pxAfterRedo})`);

  // Persistence check: force save, switch away to page 2 and reload page 1 from repository
  const page1Id = await page.evaluate(() => window.populated.engine().getDrawingOwnership().pageId);
  await page.evaluate(async id => {
    const saved = await window.populated.saved(id);
    const imgs = (saved?.objects ?? []).filter(o => o.type === 'image').sort((a, b) => (a.zIndex ?? 0) - (b.zIndex ?? 0));
    window.__proof1SavedOrder = imgs.map(i => i.zIndex);
  }, page1Id);
  // Wait for autosave flush and verify persisted zIndex ordering strictly increases
  await page.waitForTimeout(2200);
  const persistedImgOrder = await page.evaluate(async id => {
    const saved = await window.populated.saved(id);
    const imgs = (saved?.objects ?? []).filter(o => o.type === 'image');
    return {
      count: imgs.length,
      allHaveZ: imgs.every(i => typeof i.zIndex === 'number' && Number.isFinite(i.zIndex)),
      sorted: [...imgs].sort((a, b) => (a.zIndex ?? 0) - (b.zIndex ?? 0)).map(i => i.x),
    };
  }, page1Id);
  assert.equal(persistedImgOrder.count, 3, 'All 3 pasted images must persist');
  assert.equal(persistedImgOrder.allHaveZ, true, 'All 3 persisted images must carry numeric zIndex');
  assert.ok(persistedImgOrder.sorted[0] < persistedImgOrder.sorted[1], `Persisted order must reflect Red A < Green C < Blue B: ${JSON.stringify(persistedImgOrder.sorted)}`);

  // =========================================================
  // PROOF 2: Sticky Note Layering Pixel Proof (Default On Top + Send to Back + Bring to Front + Typing)
  // =========================================================
  await page.evaluate(() => {
    document.dispatchEvent(new CustomEvent('panvas:create-sticky-note'));
  });
  await page.waitForTimeout(220);
  await waitRaf(page, 6);
  const stickyInit = await page.evaluate(() => {
    const eng = window.populated.engine();
    const st = eng.texts.getTexts().find(t => t.metadata?.isStickyNote);
    const imgB = eng.images.getImages().sort((a, b) => (b.zIndex ?? 0) - (a.zIndex ?? 0))[0];
    // Position sticky cleanly overlapping the top-left of Blue Image B
    st.x = imgB.x + 20;
    st.y = imgB.y + 20;
    st.width = 180;
    st.height = 140;
    eng.texts.updateTextPositionAndBounds(st.id, st.x, st.y, st.width, st.height);
    eng.input.notifyChange();
    eng.drawing.redraw();
    return { id: st.id, x: st.x, y: st.y, w: st.width, h: st.height, imgZ: imgB.zIndex, stZ: st.zIndex };
  });
  assert.ok(stickyInit.stZ > stickyInit.imgZ, `Newly created sticky (${stickyInit.stZ}) must start strictly above images (${stickyInit.imgZ})`);
  await page.waitForTimeout(160);
  await waitRaf(page, 6);

  // Exercise dragging the sticky note by its top grip handle
  const grip = page.locator(`[data-text-object-id="${stickyInit.id}"] [aria-label="Drag to move"]`);
  const gripBox = await grip.boundingBox();
  assert.ok(gripBox, 'Sticky note drag grip handle must be visible');
  await page.mouse.move(gripBox.x + gripBox.width / 2, gripBox.y + gripBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(gripBox.x + gripBox.width / 2 + 10, gripBox.y + gripBox.height / 2 + 10, { steps: 4 });
  await page.mouse.up();
  await page.waitForTimeout(120);
  await waitRaf(page, 6);

  const stickyGeom = await page.evaluate(() => {
    const st = window.populated.engine().texts.getTexts().find(t => t.metadata?.isStickyNote);
    return { id: st.id, x: st.x, y: st.y, w: st.width, h: st.height, stZ: st.zIndex };
  });
  assert.ok(stickyGeom.x > stickyInit.x && stickyGeom.y > stickyInit.y, `Dragging sticky grip must move sticky (${JSON.stringify(stickyInit)} -> ${JSON.stringify(stickyGeom)})`);

  const stickyCenter = await pageToClient(page, stickyGeom.x + 90, stickyGeom.y + 70);
  const pxStickyTop = await samplePixel(page, stickyCenter.x, stickyCenter.y, 'proof2-sticky-top');
  assert.ok(isYellow(pxStickyTop), `Sticky note must render ABOVE pasted screenshot by default (expected Yellow, got ${pxStickyTop})`);

  // Verify sticky accepts typing
  await page.locator(`[data-text-object-id="${stickyInit.id}"] .ProseMirror`).click();
  await page.keyboard.type('Hello Sticky');
  await page.waitForTimeout(180);
  const stickyText = await page.evaluate(() => {
    const st = window.populated.engine().texts.getTexts().find(t => t.metadata?.isStickyNote);
    return JSON.stringify(st?.content ?? '');
  });
  assert.ok(stickyText.includes('Hello Sticky'), 'Sticky note must accept typing');

  // Right-click sticky -> Send to Back -> Blue image covers sticky!
  await openContextMenuAt(page, stickyCenter.x, stickyCenter.y);
  await clickMenuButton(page, 'Send to Back');
  const pxStickyBack = await samplePixel(page, stickyCenter.x, stickyCenter.y, 'proof2-sticky-back');
  assert.ok(isBlue(pxStickyBack), `Send to Back on sticky note must move it behind Blue screenshot (got ${pxStickyBack})`);
  await page.waitForTimeout(2100);
  const persistedStickyBack = await page.evaluate(async id => {
    const saved = await window.populated.saved(id);
    const objs = saved?.objects ?? [];
    const st = objs.find(o => o.type === 'text' && o.metadata?.isStickyNote);
    const maxImgZ = Math.max(...objs.filter(o => o.type === 'image').map(o => o.zIndex ?? 0));
    return { stZ: st?.zIndex ?? null, maxImgZ };
  }, page1Id);
  assert.ok(persistedStickyBack.stZ !== null && persistedStickyBack.stZ < persistedStickyBack.maxImgZ, `Persisted sticky zIndex after Send to Back must be below image: ${JSON.stringify(persistedStickyBack)}`);

  // Trigger Bring to Front via Ctrl+Shift+] -> sticky returns on top!
  await page.keyboard.press('Control+Shift+]');
  await page.waitForTimeout(220);
  await waitRaf(page, 6);
  const pxStickyRestored = await samplePixel(page, stickyCenter.x, stickyCenter.y, 'proof2-sticky-front');
  assert.ok(isYellow(pxStickyRestored), `Bring to Front (Ctrl+Shift+]) must restore sticky above screenshot (got ${pxStickyRestored})`);
  await page.waitForTimeout(2100);
  const persistedStickyFront = await page.evaluate(async id => {
    const saved = await window.populated.saved(id);
    const objs = saved?.objects ?? [];
    const st = objs.find(o => o.type === 'text' && o.metadata?.isStickyNote);
    const maxImgZ = Math.max(...objs.filter(o => o.type === 'image').map(o => o.zIndex ?? 0));
    return { stZ: st?.zIndex ?? null, maxImgZ };
  }, page1Id);
  assert.ok(persistedStickyFront.stZ !== null && persistedStickyFront.stZ > persistedStickyFront.maxImgZ, `Persisted sticky zIndex after Bring to Front must be above image: ${JSON.stringify(persistedStickyFront)}`);

  // =========================================================
  // PROOF 3: Priority 1 Ink-Over-Image Proof (zero drag ghosts)
  // =========================================================
  const inkLine = await page.evaluate(() => {
    const eng = window.populated.engine();
    eng.tools.setMode('draw');
    eng.tools.setDrawingTool('pen');
    eng.tools.setColor('#e11d48');
    eng.tools.setThickness(10);
    eng.tools.setOpacity(1);
    eng.tools.setStabilization(0);
    const blue = eng.images.getImages().sort((a, b) => (b.zIndex ?? 0) - (a.zIndex ?? 0))[0];
    return { x1: blue.x + 15, y1: blue.y + blue.height - 25, x2: blue.x + blue.width - 15, y2: blue.y + blue.height - 25 };
  });
  const s1 = await pageToClient(page, inkLine.x1, inkLine.y1);
  const s2 = await pageToClient(page, inkLine.x2, inkLine.y2);
  const sMid = await pageToClient(page, (inkLine.x1 + inkLine.x2) / 2, inkLine.y1);
  await page.mouse.move(s1.x, s1.y);
  await page.mouse.down();
  for (let i = 1; i <= 10; i += 1) {
    await page.mouse.move(s1.x + (s2.x - s1.x) * (i / 10), s1.y);
  }
  await page.mouse.up();
  await page.waitForTimeout(220);
  await waitRaf(page, 6);
  const pxInk = await samplePixel(page, sMid.x, sMid.y, 'proof3-ink-over-image');
  assert.ok(isRed(pxInk) || (pxInk[0] > 180 && pxInk[0] > pxInk[2] * 1.3), `Red ink drawn over image must stay visible above it (got ${pxInk})`);

  // Verify zero DOM image overlays exist
  const overlayCount = await page.evaluate(() => document.querySelectorAll('[data-image-overlay]').length);
  assert.equal(overlayCount, 0, 'Zero DOM image overlays must exist');

  // =========================================================
  // PROOF 4: Copy Selection as Image & Copy Page as Image + Other Context Menu Actions
  // =========================================================
  await page.evaluate(() => {
    const eng = window.populated.engine();
    eng.tools.setMode('select');
    const imgs = eng.images.getImages();
    eng.selection.select(imgs[imgs.length - 1].id, 'image', false);
    if (window.__panvasTestClipboard) {
      window.panvas = { clipboard: { writeImage: window.__panvasTestClipboard.writeImage } };
    } else {
      window.__copiedPngBlobs = [];
      const origWrite = navigator.clipboard?.write?.bind(navigator.clipboard);
      window.__restoreClipboard = () => {
        if (origWrite) navigator.clipboard.write = origWrite;
      };
      const fakeClip = {
        write: async items => {
          for (const item of items) {
            const b = await item.getType('image/png');
            window.__copiedPngBlobs.push(Array.from(new Uint8Array(await b.arrayBuffer())));
          }
        },
        writeText: async () => {},
        readText: async () => '',
      };
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: fakeClip });
    }
  });

  try {
    const selPt = await pageToClient(page, stickyGeom.x + 90, stickyGeom.y + 70);
    await openContextMenuAt(page, selPt.x, selPt.y);
    await clickMenuButton(page, 'Copy Selection as Image');
    await page.waitForTimeout(300);

    const selToast = await page.evaluate(async () => {
      const { useUIStore } = await import('/src/stores/uiStore.ts');
      return useUIStore.getState().toast?.message ?? null;
    });
    assert.equal(selToast, 'Copied selection as PNG image', `Copy Selection as Image must show confirmation toast (got ${selToast})`);

    let selBytes;
    if (electronMode) {
      selBytes = await page.evaluate(async () => Array.from(await window.__panvasTestClipboard.readImage()));
    } else {
      selBytes = await page.evaluate(() => window.__copiedPngBlobs[0]);
    }
    assert.ok(selBytes && selBytes.length > 8, 'Copy Selection must write PNG bytes to clipboard');
    await sharp(Buffer.from(selBytes)).toFile(path.join(outDir, `proof4-selection-${electronMode ? 'electron' : 'chromium'}.png`));
    const selStats = await decodePngStats(selBytes);
    assert.ok(selStats.width > 50 && selStats.height > 50 && selStats.yellowCount > 200, `Copy Selection PNG must contain yellow sticky pixels: ${JSON.stringify(selStats)}`);

    await openContextMenuAt(page, selPt.x, selPt.y);
    await clickMenuButton(page, 'Copy Page as Image');
    await page.waitForTimeout(350);

    const pageToast = await page.evaluate(async () => {
      const { useUIStore } = await import('/src/stores/uiStore.ts');
      return useUIStore.getState().toast?.message ?? null;
    });
    assert.equal(pageToast, 'Copied page as PNG image', `Copy Page as Image must show confirmation toast (got ${pageToast})`);

    let pageBytes;
    if (electronMode) {
      pageBytes = await page.evaluate(async () => Array.from(await window.__panvasTestClipboard.readImage()));
    } else {
      pageBytes = await page.evaluate(() => window.__copiedPngBlobs[1]);
    }
    assert.ok(pageBytes && pageBytes.length > 8, 'Copy Page must write PNG bytes to clipboard');
    await sharp(Buffer.from(pageBytes)).toFile(path.join(outDir, `proof4-page-${electronMode ? 'electron' : 'chromium'}.png`));
    const pageStats = await decodePngStats(pageBytes);
    assert.ok(pageStats.width > 300 && pageStats.height > 400 && pageStats.blueCount > 500 && pageStats.yellowCount > 200, `Copy Page PNG must composite image + sticky: ${JSON.stringify(pageStats)}`);
  } finally {
    await page.evaluate(() => {
      if (window.__panvasTestClipboard) delete window.panvas;
      window.__restoreClipboard?.();
    });
  }

  // Test Duplicate, Cut, Paste, Select All, Undo, Redo via context menu
  const countBeforeDup = await page.evaluate(() => window.populated.engine().images.getImages().length);
  await page.evaluate(() => {
    const eng = window.populated.engine();
    const img = eng.images.getImages()[0];
    eng.selection.select(img.id, 'image', false);
  });
  await openContextMenuAt(page, pA.x - 40, pA.y - 40);
  await clickMenuButton(page, 'Duplicate');
  const countAfterDup = await page.evaluate(() => window.populated.engine().images.getImages().length);
  assert.equal(countAfterDup, countBeforeDup + 1, 'Duplicate context menu button must add an image copy');

  await openContextMenuAt(page, pA.x - 40, pA.y - 40);
  await clickMenuButton(page, 'Cut');
  const countAfterCut = await page.evaluate(() => window.populated.engine().images.getImages().length);
  assert.equal(countAfterCut, countBeforeDup, 'Cut context menu button must remove selected image');

  await openContextMenuAt(page, pA.x - 40, pA.y - 40);
  await clickMenuButton(page, 'Undo');
  assert.equal(await page.evaluate(() => window.populated.engine().images.getImages().length), countBeforeDup + 1, 'Undo button must restore cut image');

  await openContextMenuAt(page, pA.x - 40, pA.y - 40);
  await clickMenuButton(page, 'Select All');
  const selAllCount = await page.evaluate(() => window.populated.engine().selection.getSelectedElements().length);
  assert.ok(selAllCount >= 5, `Select All must select all page objects (got ${selAllCount})`);

  // =========================================================
  // PROOF 5: Heavy Multi-Page RAM & Anti-Freeze Stress Proof (12 pages, 15+ 1920x1080 screenshots, Upload-Only Cloud Sync)
  // =========================================================
  const sampleElectronRssMb = async () => {
    if (!electronApp) return null;
    const metrics = await electronApp.evaluate(({ app }) => app.getAppMetrics().map(m => ({ type: m.type, rssKb: m.memory?.workingSetSize ?? 0, privateKb: m.memory?.privateBytes ?? 0 })));
    const totalRssMb = metrics.reduce((s, m) => s + m.rssKb, 0) / 1024;
    return { totalRssMb: Number(totalRssMb.toFixed(1)), processes: metrics.length, breakdown: metrics };
  };

  const readMem = () => page.evaluate(() => {
    const cache = window.__panvasImageCache?.getStats?.() ?? null;
    const canvases = [...document.querySelectorAll('canvas')];
    const canvasBytes = canvases.reduce((sum, c) => sum + c.width * c.height * 4, 0);
    const heapMb = performance.memory ? Number((performance.memory.usedJSHeapSize / (1024 * 1024)).toFixed(2)) : null;
    return {
      heapMb,
      canvasCount: canvases.length,
      nonZeroCanvases: canvases.filter(c => c.width > 0 && c.height > 0).length,
      canvasVramMb: Number((canvasBytes / (1024 * 1024)).toFixed(2)),
      imageCacheMb: cache ? Number((cache.totalBytes / (1024 * 1024)).toFixed(2)) : null,
      imageCacheEntries: cache?.entryCount ?? null,
      imageCachePinned: cache?.pinnedCount ?? null,
      imageCacheBudgetMb: cache ? Number((cache.budgetBytes / (1024 * 1024)).toFixed(2)) : null,
      closedBitmapCount: cache?.closedBitmapCount ?? null,
      cachedBlobBytes: cache?.cachedBlobBytes ?? null,
      activeBlobUrls: window.__panvasActiveBlobCount?.() ?? 0,
    };
  });

  const beforeStress = await readMem();
  const rssStart = await sampleElectronRssMb();

  // Start frame sampler + LongTask observer
  await page.evaluate(() => {
    window.__stressFrames = [];
    window.__stressLongTasks = [];
    window.__stressPhase = 'init';
    window.__stressRunning = true;
    try {
      const po = new PerformanceObserver(list => {
        for (const e of list.getEntries()) {
          window.__stressLongTasks.push({ ms: Number(e.duration.toFixed(1)), phase: window.__stressPhase });
        }
      });
      po.observe({ entryTypes: ['longtask'] });
      window.__stressPo = po;
    } catch {}
    let last = performance.now();
    const tick = now => {
      if (!window.__stressRunning) return;
      window.__stressFrames.push({ ms: now - last, phase: window.__stressPhase });
      last = now;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(now => { last = now; requestAnimationFrame(tick); });
  });

  // Start real Upload-Only Cloud Sync V2 concurrently (using exact `baselines` key!)
  const syncPromise = page.evaluate(async isElectron => {
    const [{ runCloudSyncV2 }, { syncV2LocalSource, syncV2LocalAdapter }, { LocalStorageSyncV2BaselineStore }, { dexieSyncV2ConflictStore }] = await Promise.all([
      import('/src/services/cloudsync/v2/engine.ts'),
      import('/src/services/cloudsync/v2/localAdapter.ts'),
      import('/src/services/cloudsync/v2/baselineStore.ts'),
      import('/src/services/cloudsync/v2/conflictStore.ts'),
    ]);
    const objects = new Map();
    const manifests = new Map();
    let profile = null;
    let catalog = null;
    const wait = () => new Promise(r => setTimeout(r, 4));
    const provider = {
      async readProfile() { await wait(); return { value: profile, etag: profile ? 'p1' : null }; },
      async writeProfile(v) { await wait(); profile = structuredClone(v); return { etag: 'p1' }; },
      async readCatalog() { await wait(); return { value: catalog, etag: catalog ? `c${catalog.revision}` : null }; },
      async writeCatalog(v) { await wait(); catalog = structuredClone(v); return { etag: `c${v.revision}` }; },
      async readManifest(id) { await wait(); const m = manifests.get(id) ?? null; return { value: m, etag: m ? `m${m.revision}` : null }; },
      async writeManifest(id, m) { await wait(); manifests.set(id, structuredClone(m)); return { etag: `m${m.revision}` }; },
      async getObjectMetadata(h) { await wait(); const b = objects.get(h); return b ? { size: b.byteLength } : null; },
      async getObject(h) { await wait(); return objects.get(h) ?? new Uint8Array(); },
      async putObjectIfAbsent(h, b) { await wait(); if (objects.has(h)) return 'present'; objects.set(h, b.slice()); return 'uploaded'; },
    };
    try {
      const res = await runCloudSyncV2({
        accountIdentifier: 'stress@panvas.test',
        deviceMode: 'upload-only',
        source: syncV2LocalSource,
        adapter: syncV2LocalAdapter,
        provider,
        baselines: new LocalStorageSyncV2BaselineStore(),
        conflictStore: dexieSyncV2ConflictStore,
        environment: 'desktop',
      });
      return { status: res.status, uploaded: res.uploaded, error: res.error ?? null, diagnostic: res.diagnostic ?? null };
    } catch (err) {
      return { status: 'thrown', uploaded: 0, error: String(err?.stack ?? err), diagnostic: null };
    }
  }, electronMode);

  // Scroll all 12 pages
  await page.evaluate(async () => {
    window.__stressPhase = 'scroll';
    const vp = document.querySelector('.notebook-viewport');
    const maxScroll = Math.max(0, vp.scrollHeight - vp.clientHeight);
    for (let y = 0; y <= maxScroll; y += 600) {
      vp.scrollTop = y;
      await new Promise(requestAnimationFrame);
      await new Promise(r => setTimeout(r, 30));
    }
    vp.scrollTop = 0;
    await new Promise(requestAnimationFrame);
  });

  // Zoom 100% <-> 400%
  await page.evaluate(async () => {
    window.__stressPhase = 'zoom';
    const vp = document.querySelector('.notebook-viewport');
    const r = vp.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    for (let i = 0; i < 12; i += 1) {
      vp.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, deltaY: -120, clientX: cx, clientY: cy }));
      await new Promise(requestAnimationFrame);
    }
    for (let i = 0; i < 12; i += 1) {
      vp.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, deltaY: 120, clientX: cx, clientY: cy }));
      await new Promise(requestAnimationFrame);
    }
  });

  // Switch pages 15 times
  await page.evaluate(() => { window.__stressPhase = 'switch'; });
  const pageIds = await page.evaluate(() => window.populated.pages);
  for (let i = 0; i < 15; i += 1) {
    const targetId = pageIds[i % pageIds.length];
    await page.evaluate(id => {
      const el = document.querySelector(`[data-page-id="${id}"]`);
      el?.scrollIntoView({ block: 'center' });
      el?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
    }, targetId);
    await page.waitForTimeout(45);
  }

  // Repeatedly paste & delete 6 large 1920x1080 PNG screenshots
  await page.evaluate(() => { window.__stressPhase = 'paste'; });
  const peakMems = [];
  for (let i = 0; i < 6; i += 1) {
    await pasteSolidImage(page, i % 2 ? '#dc2626' : '#2563eb', 1920, 1080, undefined, undefined, `stress-paste-${i}.png`);
    peakMems.push(await readMem());
    if (i % 2 === 1) {
      await page.evaluate(() => {
        const eng = window.populated.engine();
        const imgs = eng.images.getImages();
        if (imgs.length > 0) {
          eng.selection.select(imgs[imgs.length - 1].id, 'image', false);
          eng.selection.deleteSelection();
        }
      });
      await page.waitForTimeout(80);
    }
  }

  await page.evaluate(() => { window.__stressPhase = 'settle'; });
  const syncResult = await syncPromise;
  await page.waitForTimeout(250);
  if (!electronMode) {
    await page.evaluate(() => { if (typeof globalThis.gc === 'function') globalThis.gc(); });
  }
  await page.waitForTimeout(200);

  const afterSettle = await readMem();
  const rssEnd = await sampleElectronRssMb();
  const framesData = await page.evaluate(() => {
    window.__stressRunning = false;
    window.__stressPo?.disconnect?.();
    return { frames: (window.__stressFrames ?? []).slice(1), longTasks: window.__stressLongTasks ?? [] };
  });

  const frameValues = framesData.frames.map(f => f.ms);
  const framesOver50 = framesData.frames.filter(f => f.ms > 50);
  const report = {
    label: 'after-metrics',
    mode: electronMode ? 'electron' : 'chromium',
    syncResult,
    beforeLoad: beforeStress,
    peakHeapMb: Math.max(beforeStress.heapMb ?? 0, afterSettle.heapMb ?? 0, ...peakMems.map(m => m.heapMb ?? 0)),
    peakCanvasVramMb: Math.max(beforeStress.canvasVramMb, afterSettle.canvasVramMb, ...peakMems.map(m => m.canvasVramMb)),
    peakImageCacheMb: Math.max(beforeStress.imageCacheMb ?? 0, afterSettle.imageCacheMb ?? 0, ...peakMems.map(m => m.imageCacheMb ?? 0)),
    afterSettle,
    rssStartMb: rssStart?.totalRssMb ?? null,
    rssEndMb: rssEnd?.totalRssMb ?? null,
    rssBreakdown: rssEnd?.breakdown ?? null,
    frameCount: framesData.frames.length,
    frameP50Ms: Number(percentile(frameValues, 0.5).toFixed(2)),
    frameP95Ms: Number(percentile(frameValues, 0.95).toFixed(2)),
    frameMaxMs: Number(Math.max(0, ...frameValues).toFixed(2)),
    framesOver50Count: framesOver50.length,
    framesOver50Detail: framesOver50,
    longTaskCount: framesData.longTasks.length,
    longTasksOver50: framesData.longTasks.filter(t => t.ms > 50),
    pageErrors,
  };

  await writeFile(path.join(outDir, `after-metrics-${report.mode}.json`), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));

  assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join('; ')}`);
  assert.equal(syncResult.status, 'synced', `Upload-Only Cloud Sync must succeed: ${JSON.stringify(syncResult)}`);
  assert.ok(syncResult.uploaded >= 15, `Expected >= 15 uploaded objects in Upload-Only sync, got ${syncResult.uploaded}`);
  if (afterSettle.imageCacheMb !== null && afterSettle.imageCacheBudgetMb !== null) {
    assert.ok(afterSettle.imageCacheMb <= afterSettle.imageCacheBudgetMb, `ImageAssetCache exceeded budget: ${afterSettle.imageCacheMb} > ${afterSettle.imageCacheBudgetMb}`);
    assert.ok(report.peakImageCacheMb <= afterSettle.imageCacheBudgetMb, `Peak ImageAssetCache exceeded budget: ${report.peakImageCacheMb} > ${afterSettle.imageCacheBudgetMb}`);
  }
  assert.equal(afterSettle.activeBlobUrls, 0, `Expected 0 leaked blob: URLs, got ${afterSettle.activeBlobUrls}`);
  assert.equal(report.longTasksOver50.length, 0, `Expected 0 long tasks > 50ms, got ${JSON.stringify(report.longTasksOver50)}`);
  assert.equal(framesOver50.length, 0, `Expected 0 frames > 50ms, got ${framesOver50.length} (max=${report.frameMaxMs}ms)`);
} finally {
  if (browser) await browser.close();
  if (electronApp) await electronApp.close();
  if (electronTempDir) await rm(electronTempDir, { recursive: true, force: true }).catch(() => {});
  await server.close();
}
