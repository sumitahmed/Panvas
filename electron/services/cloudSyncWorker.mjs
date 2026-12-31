import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

const SYSTEM_DEFAULT_WORKSPACE_ID = 'ws-system-default-v1';
const SYSTEM_WELCOME_CANVAS_ID = 'canvas-system-welcome-v1';
const SAFE_SYNC_FILE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const SAFE_INLINE_IMAGE_ID = /^[a-zA-Z0-9_-]{1,160}$/;
const PDF_ANNOTATION_STORAGE_PATTERN = /^(.*)_pdf_([1-9][0-9]*)$/;
const ASSET_MAGIC = new TextEncoder().encode('PANVAS-ASSET-1\n');
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

const MAX_JSON_CACHE = 16_000;
const MAX_ASSET_CACHE = 16_000;

const jsonFileCache = new Map();
const assetFileCache = new Map();

function getBoundedCache(cache, key) {
  if (!cache.has(key)) return undefined;
  const value = cache.get(key);
  // Promote hit to MRU so caches > 2,000 files never thrash in FIFO order.
  cache.delete(key);
  cache.set(key, value);
  return value;
}

function setBoundedCache(cache, maxSize, key, value) {
  if (cache.has(key)) cache.delete(key);
  else if (cache.size >= maxSize) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, value);
}

export function clearWorkerCaches() {
  jsonFileCache.clear();
  assetFileCache.clear();
}

export function sha256Bytes(input) {
  return createHash('sha256').update(input).digest('hex');
}

export function canonicalizeJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) {
    const len = value.length;
    if (len === 0) return '[]';
    let out = '[';
    for (let i = 0; i < len; i += 1) {
      if (i > 0) out += ',';
      out += canonicalizeJson(value[i]);
    }
    return out + ']';
  }
  const obj = value;
  if (
    typeof obj.x === 'number' && Number.isFinite(obj.x)
    && typeof obj.y === 'number' && Number.isFinite(obj.y)
    && (obj.pressure === undefined || (typeof obj.pressure === 'number' && Number.isFinite(obj.pressure)))
    && (obj.t === undefined || (typeof obj.t === 'number' && Number.isFinite(obj.t)))
  ) {
    let onlyPointKeys = true;
    for (const k in obj) {
      if (k !== 'x' && k !== 'y' && k !== 'pressure' && k !== 't') {
        onlyPointKeys = false;
        break;
      }
    }
    if (onlyPointKeys) {
      let out = '{';
      let first = true;
      if (obj.pressure !== undefined) { out += '"pressure":' + obj.pressure; first = false; }
      if (obj.t !== undefined) { if (!first) out += ','; out += '"t":' + obj.t; first = false; }
      if (!first) out += ',';
      out += '"x":' + obj.x + ',"y":' + obj.y + '}';
      return out;
    }
  }
  const keys = Object.keys(obj);
  const numKeys = keys.length;
  if (numKeys === 0) return '{}';
  keys.sort();
  let out = '{';
  let first = true;
  for (let i = 0; i < numKeys; i += 1) {
    const k = keys[i];
    const member = obj[k];
    if (member === undefined) continue;
    if (!first) out += ',';
    first = false;
    out += `${JSON.stringify(k)}:${canonicalizeJson(member)}`;
  }
  return out + '}';
}

export function canonicalSyncValue(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  if (!('userId' in value) || value.userId === null) return value;
  return { ...value, userId: null };
}

export function encodeSyncValue(value) {
  return textEncoder.encode(canonicalizeJson(canonicalSyncValue(value)));
}

export function encodeAssetEnvelope(metadata, bytes) {
  const header = textEncoder.encode(JSON.stringify(metadata));
  const result = new Uint8Array(ASSET_MAGIC.length + 4 + header.length + bytes.length);
  result.set(ASSET_MAGIC, 0);
  new DataView(result.buffer).setUint32(ASSET_MAGIC.length, header.length, false);
  result.set(header, ASSET_MAGIC.length + 4);
  result.set(bytes, ASSET_MAGIC.length + 4 + header.length);
  return result;
}

export function decodeAssetEnvelope(value) {
  if (!(value instanceof Uint8Array) || value.length < ASSET_MAGIC.length + 4) return null;
  for (let i = 0; i < ASSET_MAGIC.length; i += 1) {
    if (value[i] !== ASSET_MAGIC[i]) return null;
  }
  const headerLength = new DataView(value.buffer, value.byteOffset, value.byteLength).getUint32(ASSET_MAGIC.length, false);
  const headerStart = ASSET_MAGIC.length + 4;
  if (headerLength < 2 || headerStart + headerLength > value.length) return null;
  try {
    const metadata = JSON.parse(textDecoder.decode(value.subarray(headerStart, headerStart + headerLength)));
    if (!metadata || typeof metadata.id !== 'string' || metadata.id.length === 0 || typeof metadata.ownerId !== 'string' || metadata.ownerId.length === 0 || !['pdf', 'image', 'audio'].includes(metadata.assetKind)) {
      return null;
    }
    return { metadata, bytes: new Uint8Array(value.subarray(headerStart + headerLength)) };
  } catch {
    return null;
  }
}

function isRecord(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

export function semanticSystemBootstrapBytes(entityType, entityId, bytes) {
  if (!((entityType === 'workspace' && entityId === SYSTEM_DEFAULT_WORKSPACE_ID)
    || ((entityType === 'canvasFile' || entityType === 'canvasScene') && entityId === SYSTEM_WELCOME_CANVAS_ID))) {
    return null;
  }
  let value;
  try {
    const parsed = JSON.parse(textDecoder.decode(bytes));
    if (!isRecord(parsed)) return null;
    value = parsed;
  } catch {
    return null;
  }
  const workspaceUntouched = entityType === 'workspace'
    && entityId === SYSTEM_DEFAULT_WORKSPACE_ID
    && value.id === SYSTEM_DEFAULT_WORKSPACE_ID
    && value.name === 'My Workspace'
    && value.isSystem === true
    && value.systemType === 'default'
    && value.isPinned === false
    && value.color == null
    && value.deletedAt == null
    && value.deletedByAncestorId == null;
  const canvasFileUntouched = entityType === 'canvasFile'
    && entityId === SYSTEM_WELCOME_CANVAS_ID
    && value.id === SYSTEM_WELCOME_CANVAS_ID
    && value.workspaceId === SYSTEM_DEFAULT_WORKSPACE_ID
    && value.name === 'Welcome Canvas'
    && value.isSystem === true
    && value.systemType === 'welcome'
    && value.folderId == null
    && value.notebookId == null
    && value.sectionId == null
    && value.order === 0
    && value.isPinned === false
    && value.deletedAt == null
    && value.deletedByAncestorId == null;
  const canvasSceneUntouched = entityType === 'canvasScene'
    && entityId === SYSTEM_WELCOME_CANVAS_ID
    && value.canvasFileId === SYSTEM_WELCOME_CANVAS_ID
    && Array.isArray(value.elements) && value.elements.length === 0
    && isRecord(value.appState) && Object.keys(value.appState).length === 0
    && isRecord(value.files) && Object.keys(value.files).length === 0
    && (value.customBlocks === undefined || (Array.isArray(value.customBlocks) && value.customBlocks.length === 0))
    && value.version === 1;
  if (!workspaceUntouched && !canvasFileUntouched && !canvasSceneUntouched) return null;

  const semantic = { ...value };
  delete semantic.createdAt;
  delete semantic.updatedAt;
  delete semantic.lastOpenedAt;
  delete semantic.syncStatus;
  delete semantic.userId;
  return textEncoder.encode(canonicalizeJson(semantic));
}

export function parsePdfAnnotationStorageId(value) {
  const match = PDF_ANNOTATION_STORAGE_PATTERN.exec(value);
  if (!match || match[1].length === 0) return null;
  const sourcePage = Number(match[2]);
  return Number.isSafeInteger(sourcePage) ? { ownerPageId: match[1], sourcePage } : null;
}

function rememberAsset(target, reference) {
  if (!reference?.id || !reference?.ownerId) return;
  target.set(reference.id, { ...target.get(reference.id), ...reference });
}

function rememberDrawingAssets(target, drawing, ownerId) {
  for (const object of Array.isArray(drawing?.objects) ? drawing.objects : []) {
    if (object?.type === 'image' && typeof object.fileId === 'string') {
      rememberAsset(target, { id: object.fileId, ownerId, kind: 'image' });
    }
    if (object?.type === 'text') {
      const pending = [object.content];
      while (pending.length) {
        const node = pending.pop();
        if (!node || typeof node !== 'object') continue;
        if ((node.type === 'image' || node.type === 'inlineImage') && typeof node.attrs?.fileId === 'string'
          && SAFE_INLINE_IMAGE_ID.test(node.attrs.fileId)) {
          rememberAsset(target, { id: node.attrs.fileId, ownerId, kind: 'image' });
        }
        if (Array.isArray(node.content)) {
          for (const child of node.content) pending.push(child);
        }
      }
    }
  }
  for (const note of Array.isArray(drawing?.audioNotes) ? drawing.audioNotes : []) {
    if (typeof note?.fileId === 'string') {
      rememberAsset(target, {
        id: note.fileId,
        ownerId,
        kind: 'audio',
        fileName: note.fileName,
        mimeType: note.mimeType,
        createdAt: note.createdAt,
      });
    }
  }
}

function rememberCanvasAssets(target, scene, canvasId) {
  for (const block of Array.isArray(scene?.customBlocks) ? scene.customBlocks : []) {
    const metadata = block?.metadata;
    if (block?.type === 'pdf' && typeof metadata?.pdfDataId === 'string') {
      rememberAsset(target, { id: metadata.pdfDataId, ownerId: canvasId, kind: 'pdf', fileName: block.content });
    }
    if (block?.type === 'audio' && typeof metadata?.audioFileId === 'string') {
      rememberAsset(target, { id: metadata.audioFileId, ownerId: canvasId, kind: 'audio', fileName: block.content, mimeType: metadata.mimeType });
    }
  }
}

async function readWorkspaceJsonFromDisk(workspaceDir) {
  const primary = path.join(workspaceDir, '.panvas', 'workspace.json');
  const recovery = path.join(workspaceDir, '.panvas', 'recovery', 'workspace.last-good.json');
  const parse = (raw) => {
    const ws = JSON.parse(raw);
    if (!ws || typeof ws !== 'object' || Array.isArray(ws) || typeof ws.id !== 'string') {
      throw new Error('Workspace metadata is not a valid object.');
    }
    ws.folders = Array.isArray(ws.folders) ? ws.folders : [];
    ws.canvasFiles = Array.isArray(ws.canvasFiles) ? ws.canvasFiles : [];
    ws.notebooks = Array.isArray(ws.notebooks) ? ws.notebooks : [];
    ws.notebookSections = Array.isArray(ws.notebookSections) ? ws.notebookSections : [];
    ws.notebookPages = Array.isArray(ws.notebookPages) ? ws.notebookPages : [];
    return ws;
  };
  try {
    return parse(await fs.readFile(primary, 'utf8'));
  } catch {
    return parse(await fs.readFile(recovery, 'utf8'));
  }
}

async function readOptionalJsonFile(filePath) {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    return JSON.parse(raw);
  } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    throw err;
  }
}

async function statOptionalFile(filePath) {
  try {
    const st = await fs.stat(filePath);
    return st.isFile() ? { mtimeMs: st.mtimeMs, size: st.size } : null;
  } catch {
    return null;
  }
}

function makeInlineScannedEntity(entityType, entityId, workspaceId, parentId, value, deletedAt, specExtra = {}) {
  const tombstone = Boolean(deletedAt);
  if (tombstone) {
    return {
      entityType,
      entityId,
      workspaceId,
      parentId,
      precomputedHash: undefined,
      bootstrapIdentityHash: null,
      byteLength: 0,
      tombstone: true,
      deletedAt: deletedAt ?? null,
    };
  }
  const bytes = encodeSyncValue(value);
  const hash = sha256Bytes(bytes);
  const bootstrap = semanticSystemBootstrapBytes(entityType, entityId, bytes);
  return {
    entityType,
    entityId,
    workspaceId,
    parentId,
    precomputedHash: hash,
    bootstrapIdentityHash: bootstrap ? sha256Bytes(bootstrap) : null,
    byteLength: bytes.byteLength,
    tombstone: false,
    deletedAt: null,
    directUploadSpec: {
      kind: entityType,
      entityId,
      hash,
      sizeBytes: bytes.byteLength,
      ...specExtra,
    },
  };
}

async function resolveAssetFiles(assetReadDirs, kind, id) {
  if (!SAFE_SYNC_FILE_ID.test(id)) return null;
  const dirs = Array.isArray(assetReadDirs?.[kind]) ? assetReadDirs[kind] : [];
  for (const dir of dirs) {
    const metaPath = path.join(dir, `${id}.meta.json`);
    const binPath = path.join(dir, `${id}.bin`);
    try {
      const [metaStat, binStat] = await Promise.all([fs.stat(metaPath), fs.stat(binPath)]);
      if (metaStat.isFile() && binStat.isFile()) {
        return { metaPath, binPath, mtimeMs: Math.max(metaStat.mtimeMs, binStat.mtimeMs), binSize: binStat.size };
      }
    } catch {
      // try next directory
    }
  }
  return null;
}

async function hashAssetEnvelopeStreaming(assetReadDirs, ref) {
  const located = await resolveAssetFiles(assetReadDirs, ref.kind, ref.id);
  if (!located) return null;
  const metaRaw = await fs.readFile(located.metaPath, 'utf8');
  const meta = JSON.parse(metaRaw);
  if (!meta || typeof meta !== 'object' || Array.isArray(meta) || (meta.id !== undefined && meta.id !== ref.id)) {
    return null;
  }
  const mimeType = ref.kind === 'pdf'
    ? 'application/pdf'
    : (typeof meta.mimeType === 'string' && meta.mimeType ? meta.mimeType : (ref.mimeType ?? 'application/octet-stream'));
  const fileName = (typeof meta.fileName === 'string' && meta.fileName) ? meta.fileName : (ref.fileName || ref.id);
  const createdAt = ref.createdAt ?? (Number.isFinite(meta.createdAt) ? Number(meta.createdAt) : 0);
  const headerBytes = textEncoder.encode(JSON.stringify({
    id: ref.id,
    ownerId: ref.ownerId,
    fileName,
    mimeType,
    assetKind: ref.kind,
    createdAt,
    userId: null,
  }));
  const lenPrefix = new Uint8Array(4);
  new DataView(lenPrefix.buffer).setUint32(0, headerBytes.length, false);
  const hasher = createHash('sha256');
  hasher.update(ASSET_MAGIC);
  hasher.update(lenPrefix);
  hasher.update(headerBytes);
  let binBytesTotal = 0;
  await new Promise((resolve, reject) => {
    const stream = createReadStream(located.binPath, { highWaterMark: 256 * 1024 });
    stream.on('data', (chunk) => {
      binBytesTotal += chunk.length;
      hasher.update(chunk);
    });
    stream.on('end', resolve);
    stream.on('error', reject);
  });
  const byteLength = ASSET_MAGIC.length + 4 + headerBytes.length + binBytesTotal;
  return { hash: hasher.digest('hex'), byteLength, located, fileName, mimeType, createdAt };
}

async function buildAssetEnvelopeFromDisk(assetReadDirs, ref) {
  const located = await resolveAssetFiles(assetReadDirs, ref.kind, ref.id);
  if (!located) return null;
  const metaRaw = await fs.readFile(located.metaPath, 'utf8');
  const meta = JSON.parse(metaRaw);
  if (!meta || typeof meta !== 'object' || Array.isArray(meta) || (meta.id !== undefined && meta.id !== ref.id)) {
    return null;
  }
  const binBuf = await fs.readFile(located.binPath);
  const binBytes = new Uint8Array(binBuf.buffer, binBuf.byteOffset, binBuf.byteLength);
  const mimeType = ref.kind === 'pdf'
    ? 'application/pdf'
    : (typeof meta.mimeType === 'string' && meta.mimeType ? meta.mimeType : (ref.mimeType ?? 'application/octet-stream'));
  const fileName = (typeof meta.fileName === 'string' && meta.fileName) ? meta.fileName : (ref.fileName || ref.id);
  const createdAt = ref.createdAt ?? (Number.isFinite(meta.createdAt) ? Number(meta.createdAt) : 0);
  const envelope = encodeAssetEnvelope({
    id: ref.id,
    ownerId: ref.ownerId,
    fileName,
    mimeType,
    assetKind: ref.kind,
    createdAt,
    userId: null,
  }, binBytes);
  return { envelope, located, fileName, mimeType, createdAt };
}

export async function scanWorkspaceOnDisk(ctx) {
  const { workspaceId, workspaceDir, isDeletedWorkspace, workspaceSnapshotForDeleted, assetReadDirs, extraAssetRefs, candidateExtraAssetRefs } = ctx;
  if (isDeletedWorkspace) {
    if (!workspaceSnapshotForDeleted) return [];
    return [makeInlineScannedEntity('workspace', workspaceSnapshotForDeleted.id, workspaceId, null, workspaceSnapshotForDeleted, workspaceSnapshotForDeleted.deletedAt)];
  }
  if (!workspaceDir) return [];

  const workspace = await readWorkspaceJsonFromDisk(workspaceDir);
  const folders = workspace.folders || [];
  const notebooks = workspace.notebooks || [];
  const sections = workspace.notebookSections || [];
  const pages = workspace.notebookPages || [];
  const canvases = workspace.canvasFiles || [];

  const result = [makeInlineScannedEntity('workspace', workspace.id, workspaceId, null, workspace, workspace.deletedAt)];
  for (const item of folders) {
    result.push(makeInlineScannedEntity('folder', item.id, workspaceId, item.parentId ?? workspaceId, item, item.deletedAt));
  }
  for (const item of notebooks) {
    result.push(makeInlineScannedEntity('notebook', item.id, workspaceId, item.folderId ?? workspaceId, item, item.deletedAt));
  }
  for (const item of sections) {
    result.push(makeInlineScannedEntity('notebookSection', item.id, workspaceId, item.notebookId, item, item.deletedAt));
  }

  const referencedAssets = new Map();
  for (const page of pages) {
    if (!page.deletedAt && page.type === 'pdf' && page.pdfDataId) {
      rememberAsset(referencedAssets, { id: page.pdfDataId, ownerId: page.id, kind: 'pdf' });
    }
  }

  // Pages (page metadata + pageContent + pageDrawing) — strictly sequential 1 file at a time
  for (const page of pages) {
    result.push(makeInlineScannedEntity('notebookPage', page.id, workspaceId, page.sectionId ?? page.notebookId, page, page.deletedAt));
    if (page.deletedAt || !SAFE_SYNC_FILE_ID.test(String(page.id)) || !SAFE_SYNC_FILE_ID.test(String(page.notebookId))) continue;
    const pagesDir = path.join(workspaceDir, 'Notebooks', page.notebookId, 'pages');

    // pageContent
    const contentPath = path.join(pagesDir, `${page.id}.content.json`);
    const contentStat = await statOptionalFile(contentPath);
    if (contentStat) {
      const cacheKey = `${workspaceId}:pageContent:${page.id}:${contentPath}`;
      const hit = getBoundedCache(jsonFileCache, cacheKey);
      if (hit && hit.mtimeMs === contentStat.mtimeMs && hit.size === contentStat.size) {
        result.push({ ...hit.entity });
      } else {
        const content = await readOptionalJsonFile(contentPath);
        if (content != null) {
          const entity = makeInlineScannedEntity(
            'pageContent',
            page.id,
            workspaceId,
            page.id,
            { pageId: page.id, workspaceId, notebookId: page.notebookId, data: content, version: 1 },
            null,
            { notebookId: page.notebookId },
          );
          setBoundedCache(jsonFileCache, MAX_JSON_CACHE, cacheKey, { mtimeMs: contentStat.mtimeMs, size: contentStat.size, entity, assetRefs: [] });
          result.push(entity);
        }
      }
    }

    // pageDrawing
    const drawingPath = path.join(pagesDir, `${page.id}.drawing.json`);
    const drawingStat = await statOptionalFile(drawingPath);
    if (drawingStat) {
      const cacheKey = `${workspaceId}:pageDrawing:${page.id}:${drawingPath}`;
      const hit = getBoundedCache(jsonFileCache, cacheKey);
      if (hit && hit.mtimeMs === drawingStat.mtimeMs && hit.size === drawingStat.size) {
        result.push({ ...hit.entity });
        for (const ref of hit.assetRefs) rememberAsset(referencedAssets, ref);
      } else {
        const drawing = await readOptionalJsonFile(drawingPath);
        if (drawing != null) {
          const localRefs = new Map();
          rememberDrawingAssets(localRefs, drawing, page.id);
          const refList = [...localRefs.values()];
          for (const ref of refList) rememberAsset(referencedAssets, ref);
          const entity = makeInlineScannedEntity(
            'pageDrawing',
            page.id,
            workspaceId,
            page.id,
            { pageId: page.id, workspaceId, notebookId: page.notebookId, data: drawing, version: 1 },
            null,
            { notebookId: page.notebookId },
          );
          setBoundedCache(jsonFileCache, MAX_JSON_CACHE, cacheKey, { mtimeMs: drawingStat.mtimeMs, size: drawingStat.size, entity, assetRefs: refList });
          result.push(entity);
        }
      }
    }
  }

  // Virtual PDF annotation drawings (<ownerPageId>_pdf_<n>.drawing.json)
  const activePages = pages.filter((p) => !p.deletedAt && SAFE_SYNC_FILE_ID.test(String(p.id)) && SAFE_SYNC_FILE_ID.test(String(p.notebookId)));
  const pagesById = new Map(activePages.map((p) => [String(p.id), p]));
  const annotationRecords = [];
  const seenAnnotations = new Set();
  for (const notebookId of [...new Set(activePages.map((p) => String(p.notebookId)))]) {
    const pagesDir = path.join(workspaceDir, 'Notebooks', notebookId, 'pages');
    let entries;
    try { entries = await fs.readdir(pagesDir, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.drawing.json')) continue;
      const id = entry.name.slice(0, -'.drawing.json'.length);
      if (!SAFE_SYNC_FILE_ID.test(id)) continue;
      const parsed = parsePdfAnnotationStorageId(id);
      if (!parsed) continue;
      const owner = pagesById.get(parsed.ownerPageId);
      if (!owner || owner.notebookId !== notebookId || owner.type !== 'pdf') continue;
      if (!seenAnnotations.has(id)) {
        seenAnnotations.add(id);
        annotationRecords.push({ id, notebookId, ownerPageId: parsed.ownerPageId });
      }
    }
  }
  annotationRecords.sort((a, b) => a.id.localeCompare(b.id));

  for (const record of annotationRecords) {
    const annPath = path.join(workspaceDir, 'Notebooks', record.notebookId, 'pages', `${record.id}.drawing.json`);
    const annStat = await statOptionalFile(annPath);
    if (!annStat) continue;
    const cacheKey = `${workspaceId}:pageDrawing:${record.id}:${annPath}`;
    const hit = getBoundedCache(jsonFileCache, cacheKey);
    if (hit && hit.mtimeMs === annStat.mtimeMs && hit.size === annStat.size) {
      result.push({ ...hit.entity });
      for (const ref of hit.assetRefs) rememberAsset(referencedAssets, ref);
    } else {
      const drawing = await readOptionalJsonFile(annPath);
      if (drawing == null) continue;
      const localRefs = new Map();
      rememberDrawingAssets(localRefs, drawing, record.ownerPageId);
      const refList = [...localRefs.values()];
      for (const ref of refList) rememberAsset(referencedAssets, ref);
      const entity = makeInlineScannedEntity(
        'pageDrawing',
        record.id,
        workspaceId,
        record.ownerPageId,
        { pageId: record.id, workspaceId, notebookId: record.notebookId, data: drawing, version: 1 },
        null,
        { notebookId: record.notebookId },
      );
      setBoundedCache(jsonFileCache, MAX_JSON_CACHE, cacheKey, { mtimeMs: annStat.mtimeMs, size: annStat.size, entity, assetRefs: refList });
      result.push(entity);
    }
  }

  // Canvas files + scenes + customBlocks
  for (const canvas of canvases) {
    result.push(makeInlineScannedEntity('canvasFile', canvas.id, workspaceId, canvas.folderId ?? canvas.notebookId ?? workspaceId, canvas, canvas.deletedAt));
    if (canvas.deletedAt || !SAFE_SYNC_FILE_ID.test(String(canvas.id))) continue;
    const scenePath = path.join(workspaceDir, 'Canvas', `${canvas.id}.json`);
    const sceneStat = await statOptionalFile(scenePath);
    if (!sceneStat) continue;
    const cacheKey = `${workspaceId}:canvasScene:${canvas.id}:${scenePath}`;
    const hit = getBoundedCache(jsonFileCache, cacheKey);
    if (hit && hit.mtimeMs === sceneStat.mtimeMs && hit.size === sceneStat.size && canvas.id !== SYSTEM_WELCOME_CANVAS_ID) {
      for (const e of hit.entities) result.push({ ...e });
      for (const ref of hit.assetRefs) rememberAsset(referencedAssets, ref);
      continue;
    }
    const scene = await readOptionalJsonFile(scenePath);
    if (scene == null) continue;
    const sceneEntities = [makeInlineScannedEntity('canvasScene', canvas.id, workspaceId, canvas.id, scene, null)];
    for (const block of Array.isArray(scene.customBlocks) ? scene.customBlocks : []) {
      sceneEntities.push(makeInlineScannedEntity(
        'customBlock',
        block.id,
        workspaceId,
        canvas.id,
        { ...block, canvasFileId: canvas.id },
        block.deletedAt,
        { canvasId: canvas.id },
      ));
    }
    const localRefs = new Map();
    rememberCanvasAssets(localRefs, scene, canvas.id);
    const refList = [...localRefs.values()];
    for (const ref of refList) rememberAsset(referencedAssets, ref);
    if (canvas.id !== SYSTEM_WELCOME_CANVAS_ID) {
      setBoundedCache(jsonFileCache, MAX_JSON_CACHE, cacheKey, { mtimeMs: sceneStat.mtimeMs, size: sceneStat.size, entities: sceneEntities, assetRefs: refList });
    }
    result.push(...sceneEntities);
  }

  if (Array.isArray(candidateExtraAssetRefs) && candidateExtraAssetRefs.length > 0) {
    const ownerIds = new Set();
    for (const item of result) {
      if (!item.tombstone && (item.entityType === 'notebookPage' || item.entityType === 'canvasFile' || item.entityType === 'pageDrawing')) {
        ownerIds.add(item.entityId);
      }
    }
    for (const ref of candidateExtraAssetRefs) {
      if (ref && ownerIds.has(ref.ownerId) && !referencedAssets.has(ref.id)) {
        rememberAsset(referencedAssets, ref);
      }
    }
  }

  if (Array.isArray(extraAssetRefs)) {
    for (const ref of extraAssetRefs) rememberAsset(referencedAssets, ref);
  }

  // Binary assets — strictly sequential 1 file at a time, streaming SHA-256 without loading whole .bin into RAM
  for (const ref of referencedAssets.values()) {
    const located = await resolveAssetFiles(assetReadDirs, ref.kind, ref.id);
    if (!located) continue;
    const cacheKey = `${workspaceId}:asset:${ref.id}:${ref.ownerId}:${located.binPath}`;
    const hit = getBoundedCache(assetFileCache, cacheKey);
    if (hit && hit.mtimeMs === located.mtimeMs && hit.binSize === located.binSize) {
      result.push({ ...hit.entity });
      continue;
    }
    const streamed = await hashAssetEnvelopeStreaming(assetReadDirs, ref);
    if (!streamed) continue;
    const { hash, byteLength } = streamed;
    const entity = {
      entityType: 'asset',
      entityId: ref.id,
      workspaceId,
      parentId: ref.ownerId,
      precomputedHash: hash,
      bootstrapIdentityHash: null,
      byteLength,
      tombstone: false,
      deletedAt: null,
      directUploadSpec: {
        kind: 'asset',
        entityId: ref.id,
        assetKind: ref.kind,
        ownerId: ref.ownerId,
        fileName: streamed.fileName,
        mimeType: streamed.mimeType,
        createdAt: streamed.createdAt,
        hash,
        sizeBytes: byteLength,
      },
    };
    setBoundedCache(assetFileCache, MAX_ASSET_CACHE, cacheKey, { mtimeMs: located.mtimeMs, binSize: located.binSize, entity });
    result.push(entity);
  }

  return result;
}

export async function loadCanonicalPayloadOnDisk(ctx, spec) {
  const { workspaceId, workspaceDir, assetReadDirs } = ctx;
  if (!spec || typeof spec !== 'object' || !spec.kind || !spec.entityId) {
    throw new Error('Invalid canonical payload spec.');
  }
  if (spec.kind === 'asset') {
    const built = await buildAssetEnvelopeFromDisk(assetReadDirs, {
      id: spec.entityId,
      ownerId: spec.ownerId,
      kind: spec.assetKind,
      fileName: spec.fileName,
      mimeType: spec.mimeType,
      createdAt: spec.createdAt,
    });
    if (!built) return null;
    const hash = sha256Bytes(built.envelope);
    return { bytes: built.envelope, hash, byteLength: built.envelope.byteLength };
  }

  if (!workspaceDir) return null;

  if (spec.kind === 'pageContent' || spec.kind === 'pageDrawing') {
    if (!SAFE_SYNC_FILE_ID.test(spec.entityId) || !SAFE_SYNC_FILE_ID.test(spec.notebookId || '')) return null;
    const suffix = spec.kind === 'pageContent' ? 'content' : 'drawing';
    const filePath = path.join(workspaceDir, 'Notebooks', spec.notebookId, 'pages', `${spec.entityId}.${suffix}.json`);
    const data = await readOptionalJsonFile(filePath);
    if (data == null) return null;
    const bytes = encodeSyncValue({ pageId: spec.entityId, workspaceId, notebookId: spec.notebookId, data, version: 1 });
    return { bytes, hash: sha256Bytes(bytes), byteLength: bytes.byteLength };
  }

  if (spec.kind === 'canvasScene' || spec.kind === 'customBlock') {
    const canvasId = spec.kind === 'canvasScene' ? spec.entityId : spec.canvasId;
    if (!SAFE_SYNC_FILE_ID.test(canvasId || '')) return null;
    const scene = await readOptionalJsonFile(path.join(workspaceDir, 'Canvas', `${canvasId}.json`));
    if (scene == null) return null;
    if (spec.kind === 'canvasScene') {
      const bytes = encodeSyncValue(scene);
      return { bytes, hash: sha256Bytes(bytes), byteLength: bytes.byteLength };
    }
    const block = (Array.isArray(scene.customBlocks) ? scene.customBlocks : []).find((b) => b?.id === spec.entityId);
    if (!block || block.deletedAt) return null;
    const bytes = encodeSyncValue({ ...block, canvasFileId: canvasId });
    return { bytes, hash: sha256Bytes(bytes), byteLength: bytes.byteLength };
  }

  const workspace = await readWorkspaceJsonFromDisk(workspaceDir);
  let target = null;
  if (spec.kind === 'workspace') target = workspace.id === spec.entityId ? workspace : null;
  else if (spec.kind === 'folder') target = (workspace.folders || []).find((i) => i.id === spec.entityId) ?? null;
  else if (spec.kind === 'notebook') target = (workspace.notebooks || []).find((i) => i.id === spec.entityId) ?? null;
  else if (spec.kind === 'notebookSection') target = (workspace.notebookSections || []).find((i) => i.id === spec.entityId) ?? null;
  else if (spec.kind === 'notebookPage') target = (workspace.notebookPages || []).find((i) => i.id === spec.entityId) ?? null;
  else if (spec.kind === 'canvasFile') target = (workspace.canvasFiles || []).find((i) => i.id === spec.entityId) ?? null;
  if (!target || target.deletedAt) return null;
  const bytes = encodeSyncValue(target);
  return { bytes, hash: sha256Bytes(bytes), byteLength: bytes.byteLength };
}

if (process.parentPort) {
  process.parentPort.on('message', async (event) => {
    const msg = event?.data;
    if (!msg || typeof msg !== 'object' || typeof msg.requestId !== 'number') return;
    const { requestId, action, payload } = msg;
    try {
      let result;
      if (action === 'scanWorkspace') {
        result = await scanWorkspaceOnDisk(payload);
      } else if (action === 'loadCanonicalPayload') {
        result = await loadCanonicalPayloadOnDisk(payload.ctx, payload.spec);
      } else if (action === 'decodeAssetEnvelope') {
        const envelopeBytes = payload.bytes instanceof Uint8Array ? payload.bytes : new Uint8Array(payload.bytes);
        if (typeof payload.expectedHash === 'string' && payload.expectedHash.length === 64) {
          const actualHash = sha256Bytes(envelopeBytes);
          if (actualHash !== payload.expectedHash) {
            throw new Error('Downloaded asset integrity check failed.');
          }
        }
        result = decodeAssetEnvelope(envelopeBytes);
      } else {
        throw new Error(`Unknown Cloud Sync worker action: ${String(action)}`);
      }
      process.parentPort.postMessage({ type: 'response', requestId, ok: true, result });
    } catch (error) {
      process.parentPort.postMessage({
        type: 'response',
        requestId,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });
}
