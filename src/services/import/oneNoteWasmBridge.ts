import type {
  OneNoteFileKind,
  OneNoteInputFile,
  OneNoteParsedBundle,
  OneNoteParsedImage,
  OneNoteParsedPage,
  OneNoteParsedSection,
  OneNoteParsedSectionGroup,
  OneNoteParserBackend,
} from './oneNoteTypes.ts';

/** Mixed-endian MS-ONESTORE GUID `{7B5C52E4-D88C-4DA7-AEB1-5378D02996D3}` (.one section). */
export const ONENOTE_SECTION_GUID = new Uint8Array([
  0xe4, 0x52, 0x5c, 0x7b, 0x8c, 0xd8, 0xa7, 0x4d,
  0xae, 0xb1, 0x53, 0x78, 0xd0, 0x29, 0x96, 0xd3,
]);

/** Mixed-endian MS-ONESTORE GUID `{43FF2FA1-EFD9-4C76-9EE2-10EA5722765F}` (.onetoc2 table of contents). */
export const ONENOTE_TOC_GUID = new Uint8Array([
  0xa1, 0x2f, 0xff, 0x43, 0xd9, 0xef, 0x76, 0x4c,
  0x9e, 0xe2, 0x10, 0xea, 0x57, 0x22, 0x76, 0x5f,
]);

/** Mixed-endian MS-ONE encryption GUID `{E4DBFD38-E5C7-408B-A8A1-0E7B421E1F5F}`. */
export const ONENOTE_ENCRYPTED_GUID = new Uint8Array([
  0x38, 0xfd, 0xdb, 0xe4, 0xc7, 0xe5, 0x8b, 0x40,
  0xa8, 0xa1, 0x0e, 0x7b, 0x42, 0x1e, 0x1f, 0x5f,
]);

/** Microsoft Cabinet magic `"MSCF"` (.onepkg package). */
const CAB_MAGIC = new Uint8Array([0x4d, 0x53, 0x43, 0x46]);

export const ONENOTE_ENCRYPTED_ERROR =
  'This OneNote section is password-protected. Unlock and remove the password in Microsoft OneNote before importing.';

function bytesMatchAt(haystack: Uint8Array, offset: number, needle: Uint8Array): boolean {
  if (offset < 0 || offset + needle.length > haystack.length) return false;
  for (let i = 0; i < needle.length; i += 1) {
    if (haystack[offset + i] !== needle[i]) return false;
  }
  return true;
}

function containsBytes(haystack: Uint8Array, needle: Uint8Array, maxScanBytes: number): boolean {
  const limit = Math.min(haystack.length, maxScanBytes) - needle.length;
  for (let offset = 0; offset <= limit; offset += 1) {
    if (bytesMatchAt(haystack, offset, needle)) return true;
  }
  return false;
}

/**
 * Inspect the leading binary signature of a OneNote file without mutating the caller buffer.
 */
export function sniffOneNoteFile(bytes: Uint8Array, _fileName?: string): OneNoteFileKind {
  if (!(bytes instanceof Uint8Array) || bytes.length < 4) return 'unknown';

  if (bytesMatchAt(bytes, 0, CAB_MAGIC)) {
    return 'onepkg';
  }

  if (bytes.length < 16) return 'unknown';

  if (bytesMatchAt(bytes, 0, ONENOTE_ENCRYPTED_GUID)) {
    return 'encrypted';
  }

  if (bytesMatchAt(bytes, 0, ONENOTE_TOC_GUID)) {
    return 'onetoc2';
  }

  if (bytesMatchAt(bytes, 0, ONENOTE_SECTION_GUID)) {
    // Password-protected .one files retain the section header GUID and embed
    // the MS-ONE encryption GUID inside the header/root metadata block.
    if (containsBytes(bytes, ONENOTE_ENCRYPTED_GUID, 4096)) {
      return 'encrypted';
    }
    return 'one';
  }

  return 'unknown';
}

function uint8ArrayToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
  }
  const CHUNK_SIZE = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += CHUNK_SIZE) {
    const slice = bytes.subarray(i, Math.min(i + CHUNK_SIZE, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function base64ToUint8Array(base64: string): Uint8Array {
  if (!base64) return new Uint8Array(0);
  if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
    const buf = Buffer.from(base64, 'base64');
    return new Uint8Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  }
  const binary = atob(base64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

interface RawWasmImage extends Omit<OneNoteParsedImage, 'bytes'> {
  bytesBase64?: string;
  bytes?: number[];
}

interface RawWasmPage extends Omit<OneNoteParsedPage, 'images'> {
  images: RawWasmImage[];
}

interface RawWasmSection extends Omit<OneNoteParsedSection, 'pages'> {
  pages: RawWasmPage[];
}

interface RawWasmSectionGroup {
  name: string;
  sections: RawWasmSection[];
  sectionGroups: RawWasmSectionGroup[];
}

interface RawWasmBundle {
  error?: string;
  notebookName?: string;
  sections?: RawWasmSection[];
  sectionGroups?: RawWasmSectionGroup[];
  warnings?: string[];
}

function hydratePage(raw: RawWasmPage): OneNoteParsedPage {
  return {
    title: raw.title || 'Untitled Page',
    pageLevel: raw.pageLevel,
    width: raw.width,
    height: raw.height,
    pageSizeKind: raw.pageSizeKind,
    orientation: raw.orientation,
    backgroundColor: raw.backgroundColor,
    template: raw.template,
    ruleLineColor: raw.ruleLineColor,
    outlines: Array.isArray(raw.outlines) ? raw.outlines : [],
    strokes: Array.isArray(raw.strokes) ? raw.strokes : [],
    images: Array.isArray(raw.images)
      ? raw.images.map((img) => ({
          x: img.x ?? 0,
          y: img.y ?? 0,
          width: img.width ?? 320,
          height: img.height ?? 240,
          mimeType: img.mimeType || 'image/png',
          fileName: img.fileName || 'onenote-image.png',
          bytes: img.bytesBase64
            ? base64ToUint8Array(img.bytesBase64)
            : new Uint8Array(img.bytes ?? []),
          alt: img.alt,
        }))
      : [],
    warnings: Array.isArray(raw.warnings) ? raw.warnings : [],
  };
}

function hydrateSection(raw: RawWasmSection): OneNoteParsedSection {
  return {
    name: raw.name || 'Imported Section',
    pages: Array.isArray(raw.pages) ? raw.pages.map(hydratePage) : [],
    warnings: Array.isArray(raw.warnings) ? raw.warnings : [],
  };
}

function hydrateSectionGroup(raw: RawWasmSectionGroup): OneNoteParsedSectionGroup {
  return {
    name: raw.name || 'Section Group',
    sections: Array.isArray(raw.sections) ? raw.sections.map(hydrateSection) : [],
    sectionGroups: Array.isArray(raw.sectionGroups)
      ? raw.sectionGroups.map(hydrateSectionGroup)
      : [],
  };
}

export const MAX_ONENOTE_BUNDLE_BYTES = 96 * 1024 * 1024;
export const MAX_ONENOTE_BUNDLE_FILES = 512;

function assertOneNoteBundleLimits(files: readonly OneNoteInputFile[]): void {
  if (files.length > MAX_ONENOTE_BUNDLE_FILES) {
    throw new Error(
      `OneNote import bundle exceeds maximum file count (${MAX_ONENOTE_BUNDLE_FILES}).`,
    );
  }
  let totalInputBytes = 0;
  for (const file of files) {
    totalInputBytes += file.bytes.byteLength;
    if (totalInputBytes > MAX_ONENOTE_BUNDLE_BYTES) {
      throw new Error(
        'OneNote import bundle exceeds maximum supported size (96 MB).',
      );
    }
  }
}

export interface OneNoteWasmExports {
  memory: WebAssembly.Memory;
  alloc: (len: number) => number;
  dealloc: (ptr: number, len: number) => void;
  parse_bundle: (reqPtr: number, reqLen: number) => bigint;
  free_result: (ptr: number, len: number) => void;
}

export function createOneNoteWasmBackendFromInstance(
  exports: OneNoteWasmExports,
): OneNoteParserBackend {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();

  return {
    async parseFiles(files: readonly OneNoteInputFile[], signal?: AbortSignal): Promise<OneNoteParsedBundle> {
      if (signal?.aborted) {
        throw new DOMException('OneNote import cancelled.', 'AbortError');
      }
      assertOneNoteBundleLimits(files);

      const payload = JSON.stringify({
        files: files.map((file) => {
          const safeCopy = file.bytes.slice();
          return {
            path: file.relativePath || file.name,
            bytesBase64: uint8ArrayToBase64(safeCopy),
          };
        }),
      });

      const reqBytes = encoder.encode(payload);
      const reqPtr = exports.alloc(reqBytes.length);
      if (!reqPtr) {
        throw new Error('Failed to allocate WebAssembly memory for OneNote payload.');
      }

      let resPtr = 0;
      let resLen = 0;
      try {
        new Uint8Array(exports.memory.buffer, reqPtr, reqBytes.length).set(reqBytes);
        const packed = exports.parse_bundle(reqPtr, reqBytes.length);
        resPtr = Number((packed >> 32n) & 0xffffffffn);
        resLen = Number(packed & 0xffffffffn);
      } finally {
        exports.dealloc(reqPtr, reqBytes.length);
      }

      if (signal?.aborted) {
        if (resPtr && resLen) exports.free_result(resPtr, resLen);
        throw new DOMException('OneNote import cancelled.', 'AbortError');
      }

      if (!resPtr || !resLen) {
        throw new Error('OneNote WASM parser returned an empty response.');
      }

      let rawText: string;
      try {
        const resBytes = new Uint8Array(exports.memory.buffer, resPtr, resLen).slice();
        rawText = decoder.decode(resBytes);
      } finally {
        exports.free_result(resPtr, resLen);
      }

      const parsed = JSON.parse(rawText) as RawWasmBundle;
      if (parsed.error) {
        throw new Error(parsed.error);
      }

      return {
        notebookName: parsed.notebookName || 'Imported OneNote Notebook',
        sections: Array.isArray(parsed.sections) ? parsed.sections.map(hydrateSection) : [],
        sectionGroups: Array.isArray(parsed.sectionGroups)
          ? parsed.sectionGroups.map(hydrateSectionGroup)
          : [],
        warnings: Array.isArray(parsed.warnings) ? parsed.warnings : [],
      };
    },
  };
}

let cachedWasmModulePromise: Promise<WebAssembly.Module> | null = null;

function resolveWasmUrl(): string {
  const baseUrl =
    typeof import.meta !== 'undefined' && (import.meta as { env?: { BASE_URL?: string } }).env?.BASE_URL
      ? (import.meta as { env?: { BASE_URL?: string } }).env!.BASE_URL!
      : '/';
  const normalizedBase = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
  return `${normalizedBase}wasm/panvas-onenote.wasm`;
}

async function loadOneNoteWasmModule(): Promise<WebAssembly.Module> {
  if (cachedWasmModulePromise) return cachedWasmModulePromise;

  cachedWasmModulePromise = (async () => {
    const wasmUrl = resolveWasmUrl();
    const response = await fetch(wasmUrl);
    if (!response.ok) {
      throw new Error(
        `Unable to load OneNote parser module at ${wasmUrl} (HTTP ${response.status}). Ensure public/wasm/panvas-onenote.wasm is built and packaged.`,
      );
    }
    const bytes = await response.arrayBuffer();
    return WebAssembly.compile(bytes);
  })().catch((err) => {
    cachedWasmModulePromise = null;
    throw err;
  });

  return cachedWasmModulePromise;
}

/**
 * Lazily fetch and compile `public/wasm/panvas-onenote.wasm` on demand,
 * instantiating a fresh `WebAssembly.Instance` per `parseFiles` call so
 * WASM linear memory is eligible for GC once each import completes.
 * Zero bytes are loaded at Panvas startup.
 */
export async function loadOneNoteWasmBackend(): Promise<OneNoteParserBackend> {
  const compiledModule = await loadOneNoteWasmModule();
  return {
    async parseFiles(files: readonly OneNoteInputFile[], signal?: AbortSignal): Promise<OneNoteParsedBundle> {
      if (signal?.aborted) {
        throw new DOMException('OneNote import cancelled.', 'AbortError');
      }
      assertOneNoteBundleLimits(files);
      const instance = await WebAssembly.instantiate(compiledModule, {});
      const exports = instance.exports as unknown as Partial<OneNoteWasmExports>;
      if (
        !exports.memory
        || typeof exports.alloc !== 'function'
        || typeof exports.dealloc !== 'function'
        || typeof exports.parse_bundle !== 'function'
        || typeof exports.free_result !== 'function'
      ) {
        throw new Error('Loaded OneNote WASM module is missing required ABI exports.');
      }
      return createOneNoteWasmBackendFromInstance(exports as OneNoteWasmExports).parseFiles(files, signal);
    },
  };
}

export function resetOneNoteWasmBackendCacheForTests(): void {
  cachedWasmModulePromise = null;
}
