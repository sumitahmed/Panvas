import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';

function readSource(relativePath: string): Promise<string> {
  return readFile(new URL(relativePath, import.meta.url), 'utf8');
}

test('SplitSecondaryPane uses state callback ref setScrollRoot for IntersectionObserver root', async () => {
  const splitSrc = await readSource('../src/components/workspace/SplitSecondaryPane.tsx');
  assert.match(splitSrc, /const \[scrollRoot,\s*setScrollRoot\]\s*=\s*useState<HTMLDivElement \| null>\(null\)/);
  assert.match(splitSrc, /ref=\{setScrollRoot\}/);
  assert.match(splitSrc, /scrollRoot=\{scrollRoot\}/);
  assert.doesNotMatch(splitSrc, /scrollContainerRef\.current/);
});

test('Vite test servers disable chokidar watch, ws, and hmr so Node exits cleanly without --test-force-exit', async () => {
  const fixedFiles = [
    '../tests/wave3b-pdf-edit-and-convert.test.ts',
    '../tests/notebook-object-runtime.test.ts',
    '../tests/page-properties.test.ts',
    '../tests/library-lifecycle.test.ts',
    '../tests/browser-bootstrap.test.ts',
    '../tests/canvas-persistence.test.ts',
    '../tests/wave2-bookshelf-covers-templates.test.ts',
    '../tests/wave2-pdf-thumbnails-reader.test.ts',
    '../tests/wave3-focus-timer.test.ts',
    '../tests/wave3-pdf-outline-links.test.ts',
    '../tests/writing-tool-icons.test.ts',
  ];

  for (const file of fixedFiles) {
    const src = await readSource(file);
    const serverMatches = [...src.matchAll(/createServer\(/g)];
    assert.ok(serverMatches.length > 0, `${file} should contain createServer`);
    const watchNullMatches = [...src.matchAll(/watch:\s*null,\s*ws:\s*false,\s*hmr:\s*false/g)];
    assert.equal(
      watchNullMatches.length,
      serverMatches.length,
      `${file} has ${serverMatches.length} createServer calls but ${watchNullMatches.length} watch:null/ws:false/hmr:false configs`,
    );
  }
});
