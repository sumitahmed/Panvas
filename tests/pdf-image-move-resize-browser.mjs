// Production Electron E2E test for:
// 1. Moving, resizing (aspect-preserving), rotating, undoing/redoing, and persisting pasted PNG images
//    on a multi-page PDF both WITHOUT Research Space and WITH Research Space (LEFT: 140, RIGHT: 140),
//    including dragging an image into the LEFT Research Space margin area (x < 0) and full restart reload.
// 2. Normal PDF text selection + Copy popover continuing to work outside annotations in Select mode.
// 3. PDF Research Space "Apply to all pages" and live "Apply changes to all pages" sync toggle
//    persisting across Pages 1..3 and surviving full restart reload.
// 4. NoteSpaceControl layout fitting cleanly inside the 272px inspector across Light, .dark, and .theme-ink.
//
// Runs strictly against an isolated temp --user-data-dir and temp workspace root.
// Never touches C:\Users\sksum\OneDrive\Documents\Panvas\.
// Usage: node tests/pdf-image-move-resize-browser.mjs [--shots-dir=<abs-dir>]
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { deflateSync } from 'node:zlib';
import { _electron } from 'playwright';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

const shotsDirArg = process.argv.find(a => a.startsWith('--shots-dir='))?.slice('--shots-dir='.length);
const shotsDir = path.resolve(
  shotsDirArg ?? path.join('artifacts', 'pdf-image-move-resize-shots'),
);
await mkdir(shotsDir, { recursive: true });

const tempRoot = await mkdtemp(path.join(tmpdir(), 'panvas-pdf-img-rspace-'));
const userDataDir = path.join(tempRoot, 'profile');
const workspaceRoot = path.join(tempRoot, 'workspaces');
await mkdir(userDataDir, { recursive: true });
await mkdir(workspaceRoot, { recursive: true });

const PDF_WIDTH_PT = 612;
const PDF_HEIGHT_PT = 792;
const PAGE_COUNT = 3;

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function makeTestPng(width = 240, height = 160) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (width * 4 + 1);
    raw[rowStart] = 0; // filter: None
    for (let x = 0; x < width; x += 1) {
      const i = rowStart + 1 + x * 4;
      const border = x < 6 || x >= width - 6 || y < 6 || y >= height - 6;
      const stripe = ((x + y) >> 4) % 2 === 0;
      if (border) {
        raw[i] = 28; raw[i + 1] = 74; raw[i + 2] = 168; raw[i + 3] = 255;
      } else if (stripe) {
        raw[i] = 232; raw[i + 1] = 92; raw[i + 2] = 74; raw[i + 3] = 255;
      } else {
        raw[i] = 246; raw[i + 1] = 168; raw[i + 2] = 122; raw[i + 3] = 255;
      }
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

async function makeMultiPagePdf() {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const lines = [
    'Page 1 selectable PDF text alpha beta gamma delta',
    'Page 2 selectable PDF text epsilon zeta eta theta',
    'Page 3 selectable PDF text iota kappa lambda mu',
  ];
  for (let i = 0; i < PAGE_COUNT; i += 1) {
    const p = doc.addPage([PDF_WIDTH_PT, PDF_HEIGHT_PT]);
    p.drawText(`Panvas QA PDF - Page ${i + 1}`, {
      x: 56,
      y: PDF_HEIGHT_PT - 72,
      size: 20,
      font: bold,
      color: rgb(0.1, 0.14, 0.2),
    });
    p.drawText(lines[i], {
      x: 56,
      y: PDF_HEIGHT_PT - 118,
      size: 14,
      font,
      color: rgb(0.15, 0.18, 0.24),
    });
    p.drawText('Bottom reference line for selection verification', {
      x: 56,
      y: 120,
      size: 13,
      font,
      color: rgb(0.22, 0.26, 0.32),
    });
  }
  return Buffer.from(await doc.save());
}

const pdfBytes = await makeMultiPagePdf();
const pngBytes = makeTestPng(240, 160);

const errors = [];
let app = null;
let page = null;

function buildEnv() {
  const env = {
    ...process.env,
    PANVAS_GATE0_PROFILE: '1',
    PANVAS_GATE0_USER_DATA: userDataDir,
    PANVAS_GATE0_WORKSPACE_ROOT: workspaceRoot,
    PANVAS_TEST_WINDOW: '1440x900',
  };
  for (const key of ['ELECTRON_RUN_AS_NODE', 'NODE_TEST_CONTEXT', 'NODE_TEST_WORKER_ID', 'VITE_DEV_SERVER_URL']) {
    delete env[key];
  }
  return env;
}

async function waitFrames(count = 8) {
  await page.evaluate(async (n) => {
    for (let i = 0; i < n; i += 1) await new Promise(requestAnimationFrame);
  }, count);
}

async function dismissStartupOverlays() {
  // Pro promo modal mounts asynchronously ~1s after initial shell paint.
  const deadline = Date.now() + 2500;
  while (Date.now() < deadline) {
    let dismissedAny = false;
    for (const label of ["Don't show again", 'Dismiss', 'Continue locally']) {
      const btn = page.getByRole('button', { name: label, exact: true }).first();
      if (await btn.isVisible().catch(() => false)) {
        await btn.click({ force: true }).catch(() => {});
        dismissedAny = true;
        await waitFrames(4);
      }
    }
    const proClose = page.locator('[data-panvas-ai-root] button').filter({ hasText: /Don't show again|Dismiss/i }).first();
    if (await proClose.isVisible().catch(() => false)) {
      await proClose.click({ force: true }).catch(() => {});
      dismissedAny = true;
      await waitFrames(4);
    }
    const aiModal = page.locator('[data-panvas-ai-root].fixed');
    if (await aiModal.isVisible().catch(() => false)) {
      await page.keyboard.press('Escape').catch(() => {});
      dismissedAny = true;
      await waitFrames(4);
    }
    if (!dismissedAny && Date.now() > deadline - 800) break;
    await new Promise(r => setTimeout(r, 150));
  }
}

async function openPdfFromUi() {
  await dismissStartupOverlays();
  const direct = page.getByText('qa-multipage.pdf').first();
  if (!(await direct.isVisible().catch(() => false))) {
    // Expand the first notebook and its first section in the sidebar if collapsed.
    const nbItem = page.locator('aside.panvas-sidebar [data-tree-id]').filter({ hasText: /Notebook/i }).first();
    if (await nbItem.isVisible().catch(() => false)) {
      await nbItem.click();
      await waitFrames(6);
    }
    if (!(await direct.isVisible().catch(() => false))) {
      const secItem = page.locator('aside.panvas-sidebar [data-tree-id]').filter({ hasText: /Section/i }).first();
      if (await secItem.isVisible().catch(() => false)) {
        await secItem.click();
        await waitFrames(6);
      }
    }
    if (!(await direct.isVisible().catch(() => false))) {
      const libBtn = page.locator('aside.panvas-sidebar').getByText('Library', { exact: true }).first();
      if (await libBtn.isVisible().catch(() => false)) {
        await libBtn.click();
        await waitFrames(8);
      }
    }
  }
  await direct.waitFor({ state: 'visible', timeout: 15_000 });
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      await direct.click({ timeout: 3_000 });
      return;
    } catch {
      await dismissStartupOverlays();
    }
  }
  await direct.click();
}

async function launchApp() {
  app = await _electron.launch({ args: [path.resolve('.')], env: buildEnv(), timeout: 45_000 });
  page = await app.firstWindow();
  page.setDefaultTimeout(30_000);
  page.on('pageerror', (err) => errors.push(String(err?.stack ?? err)));
  page.on('console', (msg) => {
    if (msg.type() === 'error') console.error('[renderer console.error]', msg.text());
  });
  await page.waitForFunction(() => Boolean(window.panvas), null, { timeout: 30_000 });
  const actualUserData = await app.evaluate(({ app: electronApp }) => electronApp.getPath('userData'));
  assert.ok(
    path.resolve(actualUserData).startsWith(path.resolve(tempRoot) + path.sep),
    `Electron userData must be inside tempRoot (${actualUserData} vs ${tempRoot})`,
  );
  await page.getByRole('button', { name: 'New item', exact: true }).waitFor({ state: 'visible', timeout: 30_000 });
  await waitFrames(8);
  await dismissStartupOverlays();
  await waitFrames(6);
}

async function closeApp() {
  if (app) {
    const closing = app;
    app = null;
    page = null;
    await closing.close();
  }
}

async function loadDrawing(wsId, nbId, pageId, sourcePage) {
  return page.evaluate(async ({ wsId, nbId, storageId }) => {
    return window.panvas.notebook.loadDrawing(wsId, nbId, storageId);
  }, { wsId, nbId, storageId: `${pageId}_pdf_${sourcePage}` });
}

async function getImages(wsId, nbId, pageId, sourcePage) {
  const drawing = await loadDrawing(wsId, nbId, pageId, sourcePage);
  const objs = Array.isArray(drawing?.objects) ? drawing.objects : [];
  return objs.filter(o => o && o.type === 'image');
}

async function waitForCondition(label, fn, timeoutMs = 10_000, intervalMs = 120) {
  const start = Date.now();
  let lastVal = null;
  while (Date.now() - start < timeoutMs) {
    lastVal = await fn();
    if (lastVal) return lastVal;
    await new Promise(r => setTimeout(r, intervalMs));
  }
  throw new Error(`Timed out waiting for ${label} (last value: ${JSON.stringify(lastVal)})`);
}

async function getActivePageMetrics() {
  return page.evaluate((pdfWidthPt) => {
    const card = document.querySelector('.panvas-pdf-page-card--active');
    const raster = card?.querySelector('.panvas-pdf-raster-wrap');
    const canvas = card?.querySelector('canvas.panvas-pdf-anno-canvas');
    const scroller = document.querySelector('[aria-label="PDF document pages"]');
    if (!card || !raster || !scroller) return null;
    const cardRect = card.getBoundingClientRect();
    const rasterRect = raster.getBoundingClientRect();
    const scrollerRect = scroller.getBoundingClientRect();
    const scale = rasterRect.width / pdfWidthPt;
    return {
      sourcePage: Number(card.getAttribute('data-pdf-source-page')),
      mode: canvas?.getAttribute('data-mode') ?? null,
      scale,
      cardRect: { left: cardRect.left, top: cardRect.top, width: cardRect.width, height: cardRect.height, right: cardRect.right, bottom: cardRect.bottom },
      rasterRect: { left: rasterRect.left, top: rasterRect.top, width: rasterRect.width, height: rasterRect.height, right: rasterRect.right, bottom: rasterRect.bottom },
      scrollerRect: { left: scrollerRect.left, top: scrollerRect.top, width: scrollerRect.width, height: scrollerRect.height, right: scrollerRect.right, bottom: scrollerRect.bottom },
    };
  }, PDF_WIDTH_PT);
}

function pagePointToScreen(metrics, px, py) {
  return {
    x: metrics.rasterRect.left + px * metrics.scale,
    y: metrics.rasterRect.top + py * metrics.scale,
  };
}

function rotatePoint(px, py, cx, cy, rotationDeg) {
  const rad = ((rotationDeg ?? 0) * Math.PI) / 180;
  const dx = px - cx;
  const dy = py - cy;
  return {
    x: cx + dx * Math.cos(rad) - dy * Math.sin(rad),
    y: cy + dx * Math.sin(rad) + dy * Math.cos(rad),
  };
}

async function dragMouse(fromX, fromY, toX, toY, steps = 10) {
  await page.mouse.move(fromX, fromY);
  await page.mouse.down({ button: 'left' });
  for (let i = 1; i <= steps; i += 1) {
    const t = i / steps;
    await page.mouse.move(fromX + (toX - fromX) * t, fromY + (toY - fromY) * t);
    await new Promise(r => setTimeout(r, 16));
  }
  await page.mouse.up({ button: 'left' });
  await waitFrames(8);
}

async function ensurePdfEditSelectMode() {
  const mode = await page.evaluate(() => document.querySelector('canvas.panvas-pdf-anno-canvas')?.getAttribute('data-mode') ?? null);
  if (mode === 'select') return;
  const annotateBtn = page.getByRole('button', { name: /Annotate/i }).first();
  if (await annotateBtn.isVisible().catch(() => false)) {
    const pressed = await annotateBtn.getAttribute('aria-pressed');
    if (pressed === 'false') {
      await annotateBtn.click();
      await waitFrames(6);
    }
  }
  const selectBtn = page.getByRole('button', { name: /^Select \(V\)$|^Select$/i }).first();
  if (await selectBtn.isVisible().catch(() => false)) {
    await selectBtn.click();
    await waitFrames(6);
  }
  await waitForCondition('canvas select mode', async () => {
    const m = await page.evaluate(() => document.querySelector('canvas.panvas-pdf-anno-canvas')?.getAttribute('data-mode') ?? null);
    return m === 'select' ? m : null;
  });
}

async function fitPdfPage() {
  const fitBtn = page.getByRole('button', { name: 'Fit PDF page', exact: true });
  if (await fitBtn.isVisible().catch(() => false)) {
    await fitBtn.click();
    await waitFrames(12);
  }
}

async function scrollActiveCardCentered() {
  await page.evaluate(() => {
    const card = document.querySelector('.panvas-pdf-page-card--active');
    const scroller = document.querySelector('[aria-label="PDF document pages"]');
    if (!card || !scroller) return;
    card.scrollIntoView({ block: 'start', inline: 'center' });
  });
  await waitFrames(10);
}

async function ensureResearchSpaceExpanded() {
  const heading = page.getByRole('button', { name: /Research space/i }).first();
  if (!(await heading.isVisible().catch(() => false))) {
    const openBtn = page.locator('button[aria-label="Open page and view inspector"]:visible').first();
    await openBtn.click();
    await heading.waitFor({ state: 'visible', timeout: 10_000 });
    await waitFrames(8);
  }
  const controls = page.locator('#research-space-controls');
  if (!(await controls.isVisible().catch(() => false))) {
    await heading.click();
    await controls.waitFor({ state: 'visible', timeout: 10_000 });
    await waitFrames(6);
  }
}

async function setResearchSpaceSide(side, value) {
  const input = page.locator(`[data-testid="research-space-input-${side}"]`);
  await input.waitFor({ state: 'visible', timeout: 10_000 });
  await input.fill(String(value));
  await input.press('Enter');
  await waitFrames(8);
}

async function jumpToPage(pageNumber) {
  const jumpInput = page.locator('input[aria-label="Jump to page"]:visible').first();
  if (await jumpInput.isVisible().catch(() => false)) {
    await jumpInput.fill(String(pageNumber));
    await jumpInput.press('Enter');
  } else {
    const current = (await getActivePageMetrics())?.sourcePage ?? 1;
    const btnName = pageNumber > current ? 'Next page' : 'Previous page';
    const steps = Math.abs(pageNumber - current);
    for (let i = 0; i < steps; i += 1) {
      await page.getByRole('button', { name: btnName, exact: true }).click();
      await waitFrames(8);
    }
  }
  await waitForCondition(`active PDF page ${pageNumber}`, async () => {
    const m = await getActivePageMetrics();
    return m?.sourcePage === pageNumber ? m : null;
  }, 15_000);
  await waitFrames(10);
}

async function pastePngAndGetImage(wsId, nbId, pageId, sourcePage, existingIds = new Set()) {
  await page.evaluate(async (bytes) => {
    await window.panvas.clipboard.writeImage(new Uint8Array(bytes));
  }, [...pngBytes]);
  await scrollActiveCardCentered();
  const metrics = await getActivePageMetrics();
  assert.ok(metrics, 'active PDF page metrics available');
  // Click neutral center only if no image already exists so keyboard focus stays in PDF workspace
  await page.mouse.click(metrics.rasterRect.left + metrics.rasterRect.width * 0.5, metrics.rasterRect.top + metrics.rasterRect.height * 0.45);
  await waitFrames(4);
  await page.keyboard.press('Control+v');
  const img = await waitForCondition('pasted image saved', async () => {
    const imgs = await getImages(wsId, nbId, pageId, sourcePage);
    return imgs.find(o => !existingIds.has(o.id)) ?? null;
  }, 15_000);
  await waitFrames(10);
  return img;
}

async function verifyMoveResizeRotateUndoRedo(wsId, nbId, pageId, sourcePage, imgId, label) {
  const before = await waitForCondition(`${label} image lookup`, async () => {
    const imgs = await getImages(wsId, nbId, pageId, sourcePage);
    return imgs.find(o => o.id === imgId) ?? null;
  });
  const metrics0 = await getActivePageMetrics();
  assert.ok(metrics0, `${label} metrics0`);

  // 1) Move by dragging center
  const cx = before.x + before.width / 2;
  const cy = before.y + before.height / 2;
  const centerScreen = pagePointToScreen(metrics0, cx, cy);
  const dragDxScreen = 44;
  const dragDyScreen = 30;
  // Click once to ensure selected
  await page.mouse.click(centerScreen.x, centerScreen.y);
  await waitFrames(6);
  await dragMouse(centerScreen.x, centerScreen.y, centerScreen.x + dragDxScreen, centerScreen.y + dragDyScreen, 12);

  const expectedDx = dragDxScreen / metrics0.scale;
  const expectedDy = dragDyScreen / metrics0.scale;
  const afterMove = await waitForCondition(`${label} image moved`, async () => {
    const imgs = await getImages(wsId, nbId, pageId, sourcePage);
    const cur = imgs.find(o => o.id === imgId);
    if (!cur) return null;
    if (Math.hypot(cur.x - before.x, cur.y - before.y) > 5) return cur;
    return null;
  }, 10_000);
  const actualDx = afterMove.x - before.x;
  const actualDy = afterMove.y - before.y;
  if (Math.abs(actualDx - expectedDx) > 10 || Math.abs(actualDy - expectedDy) > 10) {
    await new Promise(r => setTimeout(r, 2500));
    const settledImgs = await getImages(wsId, nbId, pageId, sourcePage);
    const settled = settledImgs.find(o => o.id === imgId);
    console.error(`[diag] move mismatch: first=(${afterMove.x.toFixed(2)},${afterMove.y.toFixed(2)}) settled=(${settled?.x?.toFixed(2)},${settled?.y?.toFixed(2)}) expected=(${(before.x + expectedDx).toFixed(2)},${(before.y + expectedDy).toFixed(2)})`);
  }
  assert.ok(Math.abs(actualDx - expectedDx) <= 10, `${label} move dx mismatch: actual=${actualDx.toFixed(2)} expected=${expectedDx.toFixed(2)}`);
  assert.ok(Math.abs(actualDy - expectedDy) <= 10, `${label} move dy mismatch: actual=${actualDy.toFixed(2)} expected=${expectedDy.toFixed(2)}`);
  console.log(`PASS [${label}] move: (${before.x.toFixed(1)}, ${before.y.toFixed(1)}) -> (${afterMove.x.toFixed(1)}, ${afterMove.y.toFixed(1)}) [expected delta (${expectedDx.toFixed(1)}, ${expectedDy.toFixed(1)})]`);

  // 2) Resize via bottom-right corner handle (aspect ratio preserved)
  const metrics1 = await getActivePageMetrics();
  const baseRatio = afterMove.width / afterMove.height;
  const m1cx = afterMove.x + afterMove.width / 2;
  const m1cy = afterMove.y + afterMove.height / 2;
  const brPage = rotatePoint(afterMove.x + afterMove.width, afterMove.y + afterMove.height, m1cx, m1cy, afterMove.rotation ?? 0);
  const brScreen = pagePointToScreen(metrics1, brPage.x, brPage.y);
  await dragMouse(brScreen.x, brScreen.y, brScreen.x + 48, brScreen.y + 32, 12);

  const afterResize = await waitForCondition(`${label} image resized`, async () => {
    const imgs = await getImages(wsId, nbId, pageId, sourcePage);
    const cur = imgs.find(o => o.id === imgId);
    if (!cur) return null;
    if (cur.width > afterMove.width + 8 && cur.height > afterMove.height + 5) return cur;
    return null;
  }, 10_000);
  const resizedRatio = afterResize.width / afterResize.height;
  assert.ok(Math.abs(resizedRatio - baseRatio) <= 0.08, `${label} aspect ratio changed: before=${baseRatio.toFixed(3)} after=${resizedRatio.toFixed(3)}`);
  console.log(`PASS [${label}] resize: ${afterMove.width.toFixed(1)}x${afterMove.height.toFixed(1)} -> ${afterResize.width.toFixed(1)}x${afterResize.height.toFixed(1)} (ratio ${baseRatio.toFixed(3)} -> ${resizedRatio.toFixed(3)})`);

  // 3) Rotate via top rotation handle (32 / scale above box top center)
  const metrics2 = await getActivePageMetrics();
  const r2cx = afterResize.x + afterResize.width / 2;
  const r2cy = afterResize.y + afterResize.height / 2;
  const rotHandlePage = rotatePoint(r2cx, afterResize.y - 32 / metrics2.scale, r2cx, r2cy, afterResize.rotation ?? 0);
  const rotHandleScreen = pagePointToScreen(metrics2, rotHandlePage.x, rotHandlePage.y);
  const rotCenterScreen = pagePointToScreen(metrics2, r2cx, r2cy);
  const radius = Math.hypot(rotHandleScreen.x - rotCenterScreen.x, rotHandleScreen.y - rotCenterScreen.y);
  const startAngle = Math.atan2(rotHandleScreen.y - rotCenterScreen.y, rotHandleScreen.x - rotCenterScreen.x);
  const targetAngle = startAngle + (35 * Math.PI) / 180;
  const rotTargetX = rotCenterScreen.x + Math.cos(targetAngle) * radius;
  const rotTargetY = rotCenterScreen.y + Math.sin(targetAngle) * radius;
  await dragMouse(rotHandleScreen.x, rotHandleScreen.y, rotTargetX, rotTargetY, 12);

  const afterRotate = await waitForCondition(`${label} image rotated`, async () => {
    const imgs = await getImages(wsId, nbId, pageId, sourcePage);
    const cur = imgs.find(o => o.id === imgId);
    if (!cur) return null;
    const diff = Math.abs((cur.rotation ?? 0) - (afterResize.rotation ?? 0));
    if (diff > 5 && diff < 355) return cur;
    return null;
  }, 15_000).catch(async (err) => {
    const imgs = await getImages(wsId, nbId, pageId, sourcePage);
    const statusText = await page.evaluate(() => document.body.innerText.slice(-160));
    console.error(`[diag] rotate timeout: before=${afterResize.rotation} imgs=${JSON.stringify(imgs.map(i => ({ id: i.id, x: i.x, y: i.y, w: i.width, h: i.height, rot: i.rotation })))} status=${JSON.stringify(statusText)}`);
    throw err;
  });
  console.log(`PASS [${label}] rotate: ${(afterResize.rotation ?? 0).toFixed(1)} -> ${(afterRotate.rotation ?? 0).toFixed(1)} deg`);

  // 4) Undo & Redo rotation (Ctrl+Z / Ctrl+Y)
  await page.keyboard.press('Control+z');
  const afterUndo = await waitForCondition(`${label} undo rotation`, async () => {
    const imgs = await getImages(wsId, nbId, pageId, sourcePage);
    const cur = imgs.find(o => o.id === imgId);
    if (!cur) return null;
    if (Math.abs((cur.rotation ?? 0) - (afterResize.rotation ?? 0)) <= 2) return cur;
    return null;
  }, 10_000);
  await page.keyboard.press('Control+y');
  const afterRedo = await waitForCondition(`${label} redo rotation`, async () => {
    const imgs = await getImages(wsId, nbId, pageId, sourcePage);
    const cur = imgs.find(o => o.id === imgId);
    if (!cur) return null;
    if (Math.abs((cur.rotation ?? 0) - (afterRotate.rotation ?? 0)) <= 2) return cur;
    return null;
  }, 10_000);
  console.log(`PASS [${label}] undo/redo rotation: ${(afterUndo.rotation ?? 0).toFixed(1)} -> ${(afterRedo.rotation ?? 0).toFixed(1)} deg`);
  return afterRedo;
}

async function checkInspectorThemes(label) {
  const results = [];
  for (const theme of ['light', 'dark', 'ink']) {
    await page.evaluate((t) => {
      localStorage.setItem('panvas-theme', t);
      const root = document.documentElement;
      root.classList.remove('dark', 'theme-ink');
      if (t === 'dark') root.classList.add('dark');
      else if (t === 'ink') root.classList.add('theme-ink');
    }, theme);
    await waitFrames(10);
    await new Promise(r => setTimeout(r, 150));

    const layout = await page.evaluate(() => {
      const panel = document.querySelector('.panvas-view-inspector, .panvas-properties-panel');
      const controls = document.querySelector('#research-space-controls');
      if (!panel || !controls) return null;
      const prevWidth = panel.style.width;
      // Strictly verify NoteSpaceControl fits inside 272px inspector width.
      panel.style.width = '272px';
      const panelRect = panel.getBoundingClientRect();
      const controlsRect = controls.getBoundingClientRect();
      const overflowing = [];
      for (const el of controls.querySelectorAll('button, input, [role="switch"]')) {
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        if (r.right > panelRect.right + 1.5 || r.left < panelRect.left - 1.5) {
          overflowing.push({
            tag: el.tagName,
            testId: el.getAttribute('data-testid'),
            text: (el.textContent ?? '').trim().slice(0, 32),
            left: Math.round(r.left),
            right: Math.round(r.right),
            panelLeft: Math.round(panelRect.left),
            panelRight: Math.round(panelRect.right),
          });
        }
      }
      const res = {
        panelWidth: Math.round(panelRect.width),
        defaultPanelWidth: prevWidth,
        controlsScrollWidth: controls.scrollWidth,
        controlsClientWidth: controls.clientWidth,
        controlsOverflowX: controls.scrollWidth > controls.clientWidth + 1,
        controlsClipped: controlsRect.right > panelRect.right + 1.5,
        overflowing,
      };
      return res;
    });
    assert.ok(layout, `${theme} inspector layout found`);
    assert.equal(layout.panelWidth, 272, `${theme} inspector tested at 272px (got ${layout.panelWidth})`);
    assert.equal(layout.controlsOverflowX, false, `${theme} #research-space-controls horizontal overflow: ${JSON.stringify(layout)}`);
    assert.equal(layout.controlsClipped, false, `${theme} #research-space-controls clipped outside panel: ${JSON.stringify(layout)}`);
    assert.deepEqual(layout.overflowing, [], `${theme} overflowing controls: ${JSON.stringify(layout.overflowing)}`);
    const shotPath = path.join(shotsDir, `pdf-rspace-inspector-${theme}.png`);
    await page.screenshot({ path: shotPath });
    await page.evaluate(() => {
      const panel = document.querySelector('.panvas-view-inspector, .panvas-properties-panel');
      if (panel) panel.style.width = '';
    });
    results.push({ theme, shotPath, ...layout });
    console.log(`PASS [theme:${theme}] NoteSpaceControl fits inside ${layout.panelWidth}px inspector -> ${shotPath}`);
  }
  // Restore light theme for subsequent checks
  await page.evaluate(() => {
    localStorage.setItem('panvas-theme', 'light');
    document.documentElement.classList.remove('dark', 'theme-ink');
  });
  await waitFrames(8);
  return results;
}

const summary = {};

try {
  await launchApp();

  // Bootstrap workspace / notebook / section
  const snap = await page.evaluate(() => window.panvas.bootstrap.getSnapshot());
  let wsId = snap.workspaces?.[0]?.id;
  assert.ok(wsId, 'default workspace exists');
  let notebooks = await page.evaluate((w) => window.panvas.notebook.getAll(w), wsId);
  if (!notebooks.length) {
    const nb = await page.evaluate((w) => window.panvas.notebook.create(w, 'PDF QA Notebook', null), wsId);
    notebooks = [nb];
  }
  const nbId = notebooks[0].id;
  let sections = await page.evaluate((w) => window.panvas.notebookSection.getAll(w), wsId);
  if (!sections.some(s => s.notebookId === nbId)) {
    const sec = await page.evaluate(({ w, n }) => window.panvas.notebookSection.create(w, n, 'PDF QA Section'), { w: wsId, n: nbId });
    sections.push(sec);
  }
  const sectionId = sections.find(s => s.notebookId === nbId).id;

  // Seed our real 3-page selectable PDF via the exact Electron binary + page IPC,
  // PLUS a real stroke on Page 1 (P0 regression check: opening a multi-page PDF
  // must NEVER wipe existing Page 1 drawing data via the loadPages race).
  const seededPdfId = 'qa-multipage-pdf-' + Date.now();
  const seededStrokeId = 'qa-p0-seed-stroke-1';
  const createdPage = await page.evaluate(async ({ w, n, s, pdfId, strokeId, bytes }) => {
    const buf = new Uint8Array(bytes).buffer;
    await window.panvas.binary.storePdf(pdfId, 'qa-multipage.pdf', buf);
    const created = await window.panvas.notebookPage.create(w, n, s, 'qa-multipage.pdf', 'pdf', pdfId, 'custom');
    await window.panvas.notebook.saveDrawing(w, n, `${created.id}_pdf_1`, {
      version: 2,
      properties: { extraTop: 0, extraRight: 0, extraBottom: 0, extraLeft: 0, extraHeight: 0 },
      objects: [{
        id: strokeId,
        type: 'stroke',
        tool: 'pen',
        color: '#2563eb',
        thickness: 2.5,
        opacity: 1,
        points: [
          { x: 90, y: 220, pressure: 0.5, timestamp: 1 },
          { x: 140, y: 235, pressure: 0.5, timestamp: 2 },
          { x: 190, y: 222, pressure: 0.5, timestamp: 3 },
        ],
        createdAt: 1,
      }],
    });
    return created;
  }, { w: wsId, n: nbId, s: sectionId, pdfId: seededPdfId, strokeId: seededStrokeId, bytes: [...pdfBytes] });
  assert.ok(createdPage?.id, 'seeded PDF page created');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'New item', exact: true }).waitFor({ state: 'visible', timeout: 30_000 });
  await waitFrames(8);
  await openPdfFromUi();

  await page.locator('.panvas-pdf-page-card--active').waitFor({ state: 'visible', timeout: 30_000 });
  await page.locator('.panvas-pdf-page-card--active canvas[data-rendered="true"]').waitFor({ state: 'visible', timeout: 30_000 });
  await page.locator('.panvas-pdf-page-card--active .panvas-pdf-text-layer span').first().waitFor({ state: 'visible', timeout: 30_000 });
  await waitFrames(12);

  const pages = await page.evaluate((w) => window.panvas.notebookPage.getAll(w), wsId);
  const pdfPage = pages.find(p => p.type === 'pdf');
  assert.ok(pdfPage, 'imported PDF page record exists');
  const pageId = pdfPage.id;

  // Verify P0 regression: seeded Page 1 stroke survived PDF open + initial settle window
  await new Promise(r => setTimeout(r, 2500));
  const afterOpenDrawing = await loadDrawing(wsId, nbId, pageId, 1);
  assert.ok(
    Array.isArray(afterOpenDrawing?.objects) && afterOpenDrawing.objects.some(o => o?.id === seededStrokeId),
    `P0 regression: seeded stroke ${seededStrokeId} wiped on PDF open!`,
  );
  console.log('PASS [p0-no-wipe] seeded Page 1 stroke survived PDF open + initial settle');
  summary.p0NoWipeOnOpen = 'PASS';

  await ensurePdfEditSelectMode();
  await fitPdfPage();

  // ---- PART 1A: Image move/resize/rotate/undo/redo WITHOUT Research Space ----
  const imgNoRs = await pastePngAndGetImage(wsId, nbId, pageId, 1, new Set());
  await verifyMoveResizeRotateUndoRedo(wsId, nbId, pageId, 1, imgNoRs.id, 'no-rspace');
  // Delete the Part 1A image so Part 1B starts cleanly
  await page.keyboard.press('Delete');
  await waitForCondition('no-rspace image deleted', async () => {
    const imgs = await getImages(wsId, nbId, pageId, 1);
    return imgs.every(o => o.id !== imgNoRs.id);
  }, 10_000);
  summary.noResearchSpace = 'PASS';

  // ---- PART 2A: Expand Research Space, set LEFT:140 RIGHT:140, verify 3-theme inspector fit ----
  await ensureResearchSpaceExpanded();
  await setResearchSpaceSide('left', 140);
  await setResearchSpaceSide('right', 140);
  await waitForCondition('page 1 research space saved (140,140)', async () => {
    const d = await loadDrawing(wsId, nbId, pageId, 1);
    return d?.properties?.extraLeft === 140 && d?.properties?.extraRight === 140 ? d : null;
  }, 10_000);
  await fitPdfPage();
  await scrollActiveCardCentered();
  summary.inspectorThemes = await checkInspectorThemes('pdf-rspace');

  // ---- PART 1B: Image move/resize/rotate/undo/redo WITH LEFT:140 RIGHT:140 ----
  const imgRs = await pastePngAndGetImage(wsId, nbId, pageId, 1, new Set());
  const afterRsOps = await verifyMoveResizeRotateUndoRedo(wsId, nbId, pageId, 1, imgRs.id, 'rspace-140');

  // Drag image into the LEFT Research Space margin area (target x < 0 in source PDF coords!)
  await fitPdfPage();
  await scrollActiveCardCentered();
  const marginMetrics = await getActivePageMetrics();
  assert.ok(marginMetrics.rasterRect.left - marginMetrics.cardRect.left >= 100 * marginMetrics.scale, 'LEFT 140 margin visible in layout');
  const mcx = afterRsOps.x + afterRsOps.width / 2;
  const mcy = afterRsOps.y + afterRsOps.height / 2;
  const startScreen = pagePointToScreen(marginMetrics, mcx, mcy);
  // Target inside left margin: roughly -70pt from source left edge (so left edge of image is definitely < 0)
  const targetPageX = -70;
  const targetScreen = pagePointToScreen(marginMetrics, targetPageX, mcy);
  const clampedTargetX = Math.max(marginMetrics.scrollerRect.left + 12, targetScreen.x);
  await page.mouse.click(startScreen.x, startScreen.y);
  await waitFrames(6);
  await dragMouse(startScreen.x, startScreen.y, clampedTargetX, startScreen.y, 14);

  const afterMarginMove = await waitForCondition('image moved into LEFT research space margin (x < 0)', async () => {
    const imgs = await getImages(wsId, nbId, pageId, 1);
    const cur = imgs.find(o => o.id === imgRs.id);
    if (!cur) return null;
    if (cur.x < -5) return cur;
    return null;
  }, 10_000);
  const marginShotPath = path.join(shotsDir, 'pdf-image-moved-in-margin.png');
  await page.screenshot({ path: marginShotPath });
  console.log(`PASS [rspace-140] moved into LEFT margin: x=${afterMarginMove.x.toFixed(1)}, y=${afterMarginMove.y.toFixed(1)}, w=${afterMarginMove.width.toFixed(1)}, h=${afterMarginMove.height.toFixed(1)}, rot=${(afterMarginMove.rotation ?? 0).toFixed(1)} -> ${marginShotPath}`);

  // Undo/Redo of margin drag
  await page.keyboard.press('Control+z');
  await waitForCondition('undo margin move', async () => {
    const imgs = await getImages(wsId, nbId, pageId, 1);
    const cur = imgs.find(o => o.id === imgRs.id);
    return cur && cur.x > 0 ? cur : null;
  }, 10_000);
  await page.keyboard.press('Control+y');
  await waitForCondition('redo margin move', async () => {
    const imgs = await getImages(wsId, nbId, pageId, 1);
    const cur = imgs.find(o => o.id === imgRs.id);
    return cur && cur.x < -5 ? cur : null;
  }, 10_000);
  console.log('PASS [rspace-140] undo/redo margin move');

  // Verify normal PDF text selection + Copy popover outside the image still works!
  // Scroll the target span clear of the floating top toolbar before dragging.
  const textSpanBox = await page.evaluate(() => {
    const scroller = document.querySelector('[aria-label="PDF document pages"]');
    const spans = [...document.querySelectorAll('.panvas-pdf-page-card--active .panvas-pdf-text-layer span')];
    const target = spans.find(s => (s.textContent ?? '').includes('Bottom reference line'))
      ?? spans.find(s => (s.textContent ?? '').includes('selectable PDF text'));
    if (!target) return null;
    if (scroller) {
      const tr = target.getBoundingClientRect();
      const sr = scroller.getBoundingClientRect();
      if (tr.top < sr.top + 110 || tr.bottom > sr.bottom - 90) {
        scroller.scrollTop = Math.max(0, scroller.scrollTop + (tr.top - (sr.top + sr.height * 0.55)));
      }
    }
    const r = target.getBoundingClientRect();
    return { text: target.textContent, left: r.left, top: r.top, width: r.width, height: r.height };
  });
  await waitFrames(6);
  assert.ok(textSpanBox && textSpanBox.width > 20, `selectable PDF text span found: ${JSON.stringify(textSpanBox)}`);
  // Clear selection by clicking empty PDF bottom-right corner first
  const mText = await getActivePageMetrics();
  await page.mouse.click(mText.rasterRect.right - 20, Math.min(mText.scrollerRect.bottom - 100, mText.rasterRect.bottom - 20));
  await waitFrames(6);
  // Drag across the text span
  await dragMouse(textSpanBox.left + 2, textSpanBox.top + textSpanBox.height / 2, textSpanBox.left + textSpanBox.width - 2, textSpanBox.top + textSpanBox.height / 2, 10);
  const selectedText = await page.evaluate(() => window.getSelection()?.toString() ?? '');
  assert.ok(selectedText.trim().length > 5, `PDF text selection empty after drag (span="${textSpanBox.text}", got="${selectedText}")`);
  const copyBtn = page.locator('[data-testid="pdf-selection-copy-btn"]');
  await copyBtn.waitFor({ state: 'visible', timeout: 8_000 });
  await page.evaluate(() => window.panvas.clipboard.writeText(''));
  await copyBtn.click();
  const copiedText = await waitForCondition('copied PDF text in clipboard', async () => {
    const t = await page.evaluate(() => window.panvas.clipboard.readText());
    return t && t.trim().length > 5 ? t : null;
  }, 6_000);
  assert.ok(copiedText.includes(selectedText.trim().slice(0, 6)), `clipboard mismatch: copied="${copiedText}" selected="${selectedText}"`);
  console.log(`PASS [text-select-copy] selected & copied: "${copiedText.trim()}"`);
  summary.textSelectionCopy = 'PASS';

  // ---- PART 2B: Apply-to-all pages (1 -> 2,3) ----
  const applyAllBtn = page.locator('[data-testid="research-space-apply-all-btn"]');
  await applyAllBtn.waitFor({ state: 'visible', timeout: 10_000 });
  await applyAllBtn.click();
  await waitForCondition('pages 1,2,3 persisted (140,140) after Apply to all', async () => {
    const checks = await Promise.all([1, 2, 3].map(p => loadDrawing(wsId, nbId, pageId, p)));
    return checks.every(d => d?.properties?.extraLeft === 140 && d?.properties?.extraRight === 140) ? checks : null;
  }, 15_000);
  for (const p of [2, 3]) {
    await jumpToPage(p);
    await waitForCondition(`page ${p} inspector shows 140/140`, async () => {
      const l = await page.locator('[data-testid="research-space-input-left"]').inputValue();
      const r = await page.locator('[data-testid="research-space-input-right"]').inputValue();
      return l === '140' && r === '140' ? { l, r } : null;
    }, 8_000);
  }
  console.log('PASS [apply-all] Pages 1, 2, 3 all persisted and show LEFT:140 RIGHT:140');
  summary.applyAll = 'PASS';

  // ---- PART 2C: Live Sync Toggle ON -> update RIGHT to 200 on Page 2 -> Pages 1,2,3 update immediately ----
  await jumpToPage(2);
  const syncToggle = page.locator('[data-testid="research-space-sync-all-toggle"]');
  await syncToggle.waitFor({ state: 'visible', timeout: 10_000 });
  if ((await syncToggle.getAttribute('aria-checked')) !== 'true') {
    await syncToggle.click();
    await waitForCondition('sync toggle checked', async () => (await syncToggle.getAttribute('aria-checked')) === 'true');
  }
  await setResearchSpaceSide('right', 200);
  await waitForCondition('pages 1,2,3 persisted RIGHT:200 with live sync', async () => {
    const checks = await Promise.all([1, 2, 3].map(p => loadDrawing(wsId, nbId, pageId, p)));
    return checks.every(d => d?.properties?.extraLeft === 140 && d?.properties?.extraRight === 200) ? checks : null;
  }, 15_000);
  for (const p of [1, 3]) {
    await jumpToPage(p);
    await waitForCondition(`page ${p} inspector shows RIGHT:200`, async () => {
      const r = await page.locator('[data-testid="research-space-input-right"]').inputValue();
      return r === '200' ? r : null;
    }, 8_000);
  }
  console.log('PASS [live-sync] Pages 1, 2, 3 all immediately show LEFT:140 RIGHT:200');
  summary.liveSync = 'PASS';

  // ---- PART 3: Full Electron Restart Persistence Verification ----
  await closeApp();
  await launchApp();

  // Reopen the imported PDF page
  await openPdfFromUi();
  await page.locator('.panvas-pdf-page-card--active canvas[data-rendered="true"]').waitFor({ state: 'visible', timeout: 30_000 });
  await waitFrames(12);

  // Verify moved/resized/rotated image in LEFT margin survived full restart
  const reloadedImg = await waitForCondition('reloaded image lookup', async () => {
    const imgs = await getImages(wsId, nbId, pageId, 1);
    return imgs.find(o => o.id === imgRs.id) ?? null;
  }, 10_000);
  assert.ok(Math.abs(reloadedImg.x - afterMarginMove.x) <= 1, `reloaded image x mismatch: ${reloadedImg.x} vs ${afterMarginMove.x}`);
  assert.ok(Math.abs(reloadedImg.y - afterMarginMove.y) <= 1, `reloaded image y mismatch: ${reloadedImg.y} vs ${afterMarginMove.y}`);
  assert.ok(Math.abs(reloadedImg.width - afterMarginMove.width) <= 1, `reloaded image w mismatch: ${reloadedImg.width} vs ${afterMarginMove.width}`);
  assert.ok(Math.abs(reloadedImg.height - afterMarginMove.height) <= 1, `reloaded image h mismatch: ${reloadedImg.height} vs ${afterMarginMove.height}`);
  assert.ok(Math.abs((reloadedImg.rotation ?? 0) - (afterMarginMove.rotation ?? 0)) <= 1, `reloaded image rot mismatch: ${reloadedImg.rotation} vs ${afterMarginMove.rotation}`);
  assert.ok(reloadedImg.x < -5, 'reloaded image stayed inside LEFT Research Space margin');
  console.log(`PASS [reload-image] persisted exactly: x=${reloadedImg.x.toFixed(1)} y=${reloadedImg.y.toFixed(1)} w=${reloadedImg.width.toFixed(1)} h=${reloadedImg.height.toFixed(1)} rot=${(reloadedImg.rotation ?? 0).toFixed(1)}`);

  // Verify sync toggle and Pages 1..3 margins (140, 200) survived full restart
  await ensureResearchSpaceExpanded();
  const reloadedSyncState = await page.locator('[data-testid="research-space-sync-all-toggle"]').getAttribute('aria-checked');
  assert.equal(reloadedSyncState, 'true', 'syncResearchSpaceAllPages toggle persisted ON across full restart');
  // Verify P0 regression + Research Space + image persistence across full restart
  const reloadedDraws = await Promise.all([1, 2, 3].map(p => loadDrawing(wsId, nbId, pageId, p)));
  assert.ok(
    Array.isArray(reloadedDraws[0]?.objects) && reloadedDraws[0].objects.some(o => o?.id === seededStrokeId),
    `P0 regression: seeded stroke ${seededStrokeId} missing after full Electron restart!`,
  );
  for (let i = 0; i < 3; i += 1) {
    assert.equal(reloadedDraws[i]?.properties?.extraLeft, 140, `page ${i + 1} extraLeft persisted as 140`);
    assert.equal(reloadedDraws[i]?.properties?.extraRight, 200, `page ${i + 1} extraRight persisted as 200`);
  }
  console.log('PASS [reload-rspace] sync toggle ON, seeded stroke intact, and Pages 1, 2, 3 all persisted LEFT:140 RIGHT:200');
  summary.reloadPersistence = 'PASS';

  assert.deepEqual(errors, [], `unexpected pageerrors: ${errors.join('; ')}`);
  summary.errors = errors.length;
  console.log(`ALL PASS: ${JSON.stringify(summary)}`);
} catch (err) {
  if (page) {
    await page.screenshot({ path: path.join(shotsDir, 'pdf-e2e-failure.png') }).catch(() => {});
  }
  throw err;
} finally {
  await closeApp();
  await rm(tempRoot, { recursive: true, force: true }).catch(() => {});
}
