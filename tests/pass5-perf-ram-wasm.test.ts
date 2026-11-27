import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
  acquireVideoObjectUrl,
  getActiveVideoObjectUrlCount,
  releaseVideoObjectUrl,
} from '../src/lib/videoDb.ts';
import {
  createOneNoteWasmBackendFromInstance,
  loadOneNoteWasmBackend,
  MAX_ONENOTE_BUNDLE_BYTES,
  MAX_ONENOTE_BUNDLE_FILES,
  resetOneNoteWasmBackendCacheForTests,
  type OneNoteWasmExports,
} from '../src/services/import/oneNoteWasmBridge.ts';

function readSource(relativePath: string): Promise<string> {
  return readFile(new URL(relativePath, import.meta.url), 'utf8');
}

test('oneNoteWasmBridge rejects oversized bundles and excessive file counts before allocating WASM memory', async () => {
  let allocCalled = false;
  const mockExports: OneNoteWasmExports = {
    memory: new WebAssembly.Memory({ initial: 1 }),
    alloc: () => {
      allocCalled = true;
      return 1;
    },
    dealloc: () => {},
    parse_bundle: () => 0n,
    free_result: () => {},
  };

  const backend = createOneNoteWasmBackendFromInstance(mockExports);
  const halfPlusOne = new Uint8Array(MAX_ONENOTE_BUNDLE_BYTES / 2 + 1);

  await assert.rejects(
    () =>
      backend.parseFiles([
        { name: 'part-1.one', bytes: halfPlusOne },
        { name: 'part-2.one', bytes: halfPlusOne },
      ]),
    /maximum supported size/i,
  );
  assert.equal(allocCalled, false, 'oversized bundle must be rejected before calling WASM alloc');

  const tooManyFiles = Array.from({ length: MAX_ONENOTE_BUNDLE_FILES + 1 }, (_, i) => ({
    name: `sec-${i}.one`,
    bytes: new Uint8Array(0),
  }));
  await assert.rejects(
    () => backend.parseFiles(tooManyFiles),
    /maximum file count/i,
  );
  assert.equal(allocCalled, false, 'excessive file count must be rejected before calling WASM alloc');
});

test('oneNoteWasmBridge caches compiled WebAssembly.Module and instantiates fresh Instance per parseFiles call', async () => {
  const bridgeSrc = await readSource('../src/services/import/oneNoteWasmBridge.ts');
  assert.match(bridgeSrc, /cachedWasmModulePromise/);
  assert.match(bridgeSrc, /WebAssembly\.compile\(/);
  assert.doesNotMatch(bridgeSrc, /cachedWasmBackendPromise/);

  resetOneNoteWasmBackendCacheForTests();
  const originalFetch = globalThis.fetch;
  const originalCompile = WebAssembly.compile;
  const originalInstantiate = WebAssembly.instantiate;

  let fetchCount = 0;
  let compileCount = 0;
  let instantiateCount = 0;
  const fakeModule = {} as WebAssembly.Module;

  const makeInstance = (): WebAssembly.Instance => {
    const memory = new WebAssembly.Memory({ initial: 1 });
    const responseBytes = new TextEncoder().encode(
      JSON.stringify({ notebookName: 'Mock NB', sections: [], sectionGroups: [], warnings: [] }),
    );
    const exports: OneNoteWasmExports = {
      memory,
      alloc: () => 64,
      dealloc: () => {},
      parse_bundle: () => {
        const resPtr = 4096;
        new Uint8Array(memory.buffer, resPtr, responseBytes.length).set(responseBytes);
        return (BigInt(resPtr) << 32n) | BigInt(responseBytes.length);
      },
      free_result: () => {},
    };
    return { exports } as unknown as WebAssembly.Instance;
  };

  try {
    (globalThis as unknown as { fetch: typeof fetch }).fetch = (async () =>
      ({
        ok: true,
        status: 200,
        arrayBuffer: async () => new ArrayBuffer(8),
      }) as Response) as typeof fetch;
    const origFetchWrapper = globalThis.fetch;
    (globalThis as unknown as { fetch: typeof fetch }).fetch = (async (...args: Parameters<typeof fetch>) => {
      fetchCount += 1;
      return origFetchWrapper(...args);
    }) as typeof fetch;

    WebAssembly.compile = (async () => {
      compileCount += 1;
      return fakeModule;
    }) as typeof WebAssembly.compile;

    WebAssembly.instantiate = (async () => {
      instantiateCount += 1;
      return makeInstance();
    }) as unknown as typeof WebAssembly.instantiate;

    const backend1 = await loadOneNoteWasmBackend();
    const backend2 = await loadOneNoteWasmBackend();
    assert.equal(fetchCount, 1);
    assert.equal(compileCount, 1);
    assert.equal(instantiateCount, 0, 'loading backend should only compile module, not retain an active Instance');

    await backend1.parseFiles([{ name: 'a.one', bytes: new Uint8Array([1, 2, 3]) }]);
    await backend2.parseFiles([{ name: 'b.one', bytes: new Uint8Array([4, 5, 6]) }]);
    assert.equal(compileCount, 1, 'compiled module stays cached');
    assert.equal(instantiateCount, 2, 'each parseFiles call gets a fresh disposable WebAssembly.Instance');
  } finally {
    resetOneNoteWasmBackendCacheForTests();
    (globalThis as unknown as { fetch: typeof fetch }).fetch = originalFetch;
    WebAssembly.compile = originalCompile;
    WebAssembly.instantiate = originalInstantiate;
  }
});

test('LectureVideoPlayer moves Object URL lifecycle into useEffect and preserves local blob identity on progress saves', async () => {
  const playerSrc = await readSource('../src/components/video/LectureVideoPlayer.tsx');
  assert.doesNotMatch(playerSrc, /useMemo\(\(\)\s*=>\s*\{[\s\S]*?acquireVideoObjectUrl/);
  assert.match(playerSrc, /useEffect\(\(\)\s*=>\s*\{[\s\S]*?acquireVideoObjectUrl\([\s\S]*?releaseVideoObjectUrl\(/);
  assert.match(
    playerSrc,
    /subscribeVideos[\s\S]*?prev\.sourceType === 'local-blob'[\s\S]*?rec\.sourceType === 'local-blob'[\s\S]*?prev\.fileName === rec\.fileName[\s\S]*?prev\.fileSizeBytes === rec\.fileSizeBytes[\s\S]*?blob:\s*prev\.blob/,
  );

  // StrictMode double-mount ref-count check on acquireVideoObjectUrl / releaseVideoObjectUrl
  const origCreate = URL.createObjectURL;
  const origRevoke = URL.revokeObjectURL;
  let nextId = 0;
  const revoked: string[] = [];
  URL.createObjectURL = () => `blob:test-${++nextId}`;
  URL.revokeObjectURL = (url: string) => {
    revoked.push(url);
  };
  try {
    const blob = new Blob(['video'], { type: 'video/mp4' });
    const u1 = acquireVideoObjectUrl('vid-strict', blob);
    releaseVideoObjectUrl('vid-strict');
    const u2 = acquireVideoObjectUrl('vid-strict', blob);
    assert.equal(getActiveVideoObjectUrlCount(), 1);
    assert.notEqual(u1, '');
    assert.notEqual(u2, '');
    releaseVideoObjectUrl('vid-strict');
    assert.equal(getActiveVideoObjectUrlCount(), 0);
    assert.equal(revoked.length, 2);
  } finally {
    URL.createObjectURL = origCreate;
    URL.revokeObjectURL = origRevoke;
  }
});

test('SplitSecondaryPane uses state callback ref setScrollRoot for IntersectionObserver root', async () => {
  const splitSrc = await readSource('../src/components/workspace/SplitSecondaryPane.tsx');
  assert.match(splitSrc, /const \[scrollRoot,\s*setScrollRoot\]\s*=\s*useState<HTMLDivElement \| null>\(null\)/);
  assert.match(splitSrc, /ref=\{setScrollRoot\}/);
  assert.match(splitSrc, /scrollRoot=\{scrollRoot\}/);
  assert.doesNotMatch(splitSrc, /scrollContainerRef\.current/);
});

test('Rust OneNote WASM source enforces checked_add overflow guard and bundle/request memory bounds', async () => {
  const rustSrc = await readSource('../tools/onenote-wasm/src/lib.rs');
  assert.match(rustSrc, /const MAX_WASM_REQUEST_BYTES:\s*usize\s*=\s*128 \* 1024 \* 1024/);
  assert.match(rustSrc, /const MAX_DECODED_TOTAL_BYTES:\s*usize\s*=\s*96 \* 1024 \* 1024/);
  assert.match(rustSrc, /const MAX_BUNDLE_FILES:\s*usize\s*=\s*512/);
  assert.match(rustSrc, /data_off\.checked_add\(4\)\.and_then\(\|v\|\s*v\.checked_add\(cb\)\)/);
  assert.match(rustSrc, /total_decoded\.checked_add\(/);
  assert.match(rustSrc, /#\[cfg\(test\)\]\s*mod tests/);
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
