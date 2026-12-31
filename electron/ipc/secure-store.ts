import { promises as fsPromises } from 'node:fs';
import path from 'node:path';
import { app, safeStorage, type IpcMainInvokeEvent } from 'electron';
import { requireTrustedSender } from './security.js';

const VALID_KEY_PATTERN = /^[a-z0-9._-]{1,64}$/i;
const MAX_VALUE_CHARS = 64_000;
const STORE_FILE_NAME = 'panvas-secure-store.json';

interface StoredRecord {
  enc: 'safeStorage' | 'plain';
  payload: string;
}

let cachedMap: Record<string, StoredRecord> | null = null;
let cachedPath: string | null = null;
let opTail: Promise<unknown> = Promise.resolve();

function getStorePath(): string {
  return path.join(app.getPath('userData'), STORE_FILE_NAME);
}

async function readStoreMap(): Promise<Record<string, StoredRecord>> {
  const filePath = getStorePath();
  if (cachedMap !== null && cachedPath === filePath) {
    return cachedMap;
  }
  try {
    const raw = await fsPromises.readFile(filePath, 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    const map = (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
      ? parsed as Record<string, StoredRecord>
      : {};
    cachedMap = map;
    cachedPath = filePath;
    return map;
  } catch {
    cachedMap = {};
    cachedPath = filePath;
    return cachedMap;
  }
}

async function writeStoreMap(map: Record<string, StoredRecord>): Promise<void> {
  const filePath = getStorePath();
  await fsPromises.mkdir(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  try {
    await fsPromises.writeFile(tempPath, JSON.stringify(map), { encoding: 'utf8', mode: 0o600 });
    await fsPromises.rename(tempPath, filePath);
  } finally {
    await fsPromises.rm(tempPath, { force: true }).catch(() => undefined);
  }
  cachedMap = map;
  cachedPath = filePath;
}

function assertValidKey(key: unknown): string {
  if (typeof key !== 'string' || !VALID_KEY_PATTERN.test(key)) {
    throw new Error('Invalid secureStore key.');
  }
  return key;
}

function serialized<T>(fn: () => Promise<T>): Promise<T> {
  const run = opTail.catch(() => undefined).then(fn);
  opTail = run;
  return run;
}

export async function handleSecureStoreGet(event: IpcMainInvokeEvent, key: unknown): Promise<string | null> {
  requireTrustedSender(event);
  const validKey = assertValidKey(key);
  return serialized(async () => {
    const map = await readStoreMap();
    const entry = map[validKey];
    if (!entry || typeof entry.payload !== 'string') return null;
    if (entry.enc === 'safeStorage') {
      if (!safeStorage?.isEncryptionAvailable?.()) return null;
      try {
        return safeStorage.decryptString(Buffer.from(entry.payload, 'base64'));
      } catch {
        return null;
      }
    }
    return entry.payload;
  });
}

export async function handleSecureStoreSet(
  event: IpcMainInvokeEvent,
  key: unknown,
  value: unknown,
): Promise<boolean> {
  requireTrustedSender(event);
  const validKey = assertValidKey(key);
  if (typeof value !== 'string' || value.length > MAX_VALUE_CHARS) {
    throw new Error('Invalid secureStore value.');
  }
  return serialized(async () => {
    const map = { ...(await readStoreMap()) };
    if (safeStorage?.isEncryptionAvailable?.()) {
      const encrypted = safeStorage.encryptString(value);
      map[validKey] = { enc: 'safeStorage', payload: encrypted.toString('base64') };
    } else {
      map[validKey] = { enc: 'plain', payload: value };
    }
    await writeStoreMap(map);
    return true;
  });
}

export async function handleSecureStoreDelete(event: IpcMainInvokeEvent, key: unknown): Promise<boolean> {
  requireTrustedSender(event);
  const validKey = assertValidKey(key);
  return serialized(async () => {
    const map = { ...(await readStoreMap()) };
    if (Object.prototype.hasOwnProperty.call(map, validKey)) {
      delete map[validKey];
      await writeStoreMap(map);
    }
    return true;
  });
}
