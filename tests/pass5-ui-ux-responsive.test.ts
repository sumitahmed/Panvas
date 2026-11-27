import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';

function read(relativePath: string): Promise<string> {
  return readFile(new URL(relativePath, import.meta.url), 'utf8');
}

test('Bug 1: ContextMenu includes New Page for page targets and clamps menu height to viewport', async () => {
  const source = await read('../src/components/ui/ContextMenu.tsx');

  const pageBranchStart = source.indexOf("if (targetType === 'page')");
  const sectionBranchStart = source.indexOf("if (targetType === 'section')");
  assert.notEqual(pageBranchStart, -1, 'Expected page branch in ContextMenu.tsx');
  assert.notEqual(sectionBranchStart, -1, 'Expected section branch in ContextMenu.tsx');

  const pageBranch = source.slice(pageBranchStart, sectionBranchStart);
  assert.match(pageBranch, /label:\s*'New Page'/);
  assert.match(pageBranch, /openCreateDialog\('page',\s*targetPage\.sectionId\)/);

  assert.match(source, /max-h-\[calc\(100dvh-16px\)\]/);
  assert.match(source, /overflow-y-auto/);
  assert.match(source, /overscroll-contain/);
});

test('Bug 2: TogglePill is left-anchored & overflow-clamped, Pressure Sensitivity is an accessible switch, and DrawingToolPopup uses --panvas-overlay-max-height', async () => {
  const toolbarSource = await read('../src/components/notebook/NotebookFloatingToolbar.tsx');
  const overlaySource = await read('../src/components/ui/OverlayManager.tsx');

  const toggleMatch = toolbarSource.match(/function TogglePill\([\s\S]*?\n\}/);
  assert.ok(toggleMatch, 'Expected TogglePill function in NotebookFloatingToolbar.tsx');
  const toggleFn = toggleMatch[0];
  assert.match(toggleFn, /inline-block/);
  assert.match(toggleFn, /overflow-hidden/);
  assert.match(toggleFn, /left-0\.5|left-0/);
  assert.match(toggleFn, /translate-x-4/);
  assert.match(toggleFn, /translate-x-0/);

  const pressureIdx = toolbarSource.indexOf('Pressure Sensitivity');
  assert.notEqual(pressureIdx, -1);
  const pressureSlice = toolbarSource.slice(pressureIdx, pressureIdx + 600);
  assert.match(pressureSlice, /role="switch"/);
  assert.match(pressureSlice, /aria-label="Pressure Sensitivity"/);
  assert.match(pressureSlice, /aria-checked=\{settings\.pressureSensitivity\}/);
  assert.match(pressureSlice, /text-left/);
  assert.match(pressureSlice, /focus-ring/);

  const drawingPopupIdx = toolbarSource.indexOf('function DrawingToolPopup(');
  assert.notEqual(drawingPopupIdx, -1);
  const drawingPopupSlice = toolbarSource.slice(drawingPopupIdx, drawingPopupIdx + 2000);
  assert.match(drawingPopupSlice, /--panvas-overlay-max-height/);
  assert.match(drawingPopupSlice, /sticky top-0/);
  assert.match(drawingPopupSlice, /min-h-0 flex-1/);

  assert.match(overlaySource, /--panvas-overlay-max-height/);
  assert.match(overlaySource, /min-h-0/);
  assert.match(overlaySource, /minHeight:\s*0|style\.minHeight\s*=\s*'0px'/);
});

test('Bug 3: Exit Fullscreen pills in AppShell and CanvasView respect Windows Electron caption clearance, no-drag, and safe-area insets', async () => {
  const appShellSource = await read('../src/components/layout/AppShell.tsx');
  const canvasViewSource = await read('../src/components/canvas/CanvasView.tsx');

  for (const [name, src] of [
    ['AppShell.tsx', appShellSource],
    ['CanvasView.tsx', canvasViewSource],
  ] as const) {
    assert.match(src, /isElectronOnWindows/, `${name} must detect Windows Electron`);
    assert.match(src, /ELECTRON_CAPTION_SAFE_WIDTH\s*=\s*156/, `${name} must define ELECTRON_CAPTION_SAFE_WIDTH = 156`);
    assert.match(src, /right-\[156px\]\s+top-\[6px\]/, `${name} must clear Windows caption controls`);
    assert.match(src, /WebkitAppRegion:\s*'no-drag'/, `${name} must set WebkitAppRegion: 'no-drag'`);
    assert.match(src, /env\(safe-area-inset-top\)/, `${name} must respect safe-area-inset-top`);
    assert.match(src, /env\(safe-area-inset-right\)/, `${name} must respect safe-area-inset-right`);
    assert.match(src, /max-w-\[calc\(100vw-1\.5rem\)\]/, `${name} must clamp pill max width`);
    assert.match(src, /truncate/, `${name} must truncate long pill labels on small phones`);
  }
});

test('Live visual sweep: AuthGuard Local Mode prompt uses panvas-layer-floating and mobile safe-area clearance', async () => {
  const authSource = await read('../src/components/auth/AuthGuard.tsx');

  assert.doesNotMatch(authSource, /panvas-layer-system/);
  assert.match(authSource, /panvas-local-mode-prompt\s+panvas-layer-floating/);
  assert.match(authSource, /w-\[min\(300px,calc\(100vw-1\.5rem\)\)\]/);
  assert.match(authSource, /env\(safe-area-inset-bottom\)/);
});

test('Cross-device responsive guards in DocxDocumentWorkspace, PptxSlideWorkspace, VideoPlayerHost, and FlashcardsDashboard', async () => {
  const docxSource = await read('../src/components/office/DocxDocumentWorkspace.tsx');
  const pptxSource = await read('../src/components/slides/PptxSlideWorkspace.tsx');
  const videoHostSource = await read('../src/components/video/VideoPlayerHost.tsx');
  const flashcardsSource = await read('../src/components/flashcards/FlashcardsDashboard.tsx');

  assert.match(docxSource, /w-\[min\(18rem,calc\(100vw-1\.5rem\)\)\]/);
  assert.match(docxSource, /max-h-\[calc\(100dvh-6rem\)\]/);
  assert.match(docxSource, /min-w-0\s+flex-1\s+overflow-auto/);

  assert.match(pptxSource, /flex-col\s+md:flex-row/);
  assert.match(pptxSource, /max-h-40\s+md:max-h-none/);
  assert.match(pptxSource, /max-w-\[calc\(100vw-1\.5rem\)\]/);

  assert.match(videoHostSource, /w-\[min\(360px,calc\(100vw-1\.5rem\)\)\]/);
  assert.match(videoHostSource, /max-w-\[calc\(100vw-1\.5rem\)\]/);
  assert.match(videoHostSource, /addEventListener\('resize'/);
  assert.match(videoHostSource, /max-h-\[calc\(100dvh-2rem\)\]\s+overflow-y-auto/);

  assert.match(flashcardsSource, /grid-cols-2\s+gap-3\s+lg:grid-cols-4/);
  assert.match(flashcardsSource, /grid-cols-2\s+gap-2\.5\s+sm:grid-cols-4/);
  assert.match(flashcardsSource, /flex-wrap/);
  assert.match(flashcardsSource, /min-w-0/);
});
