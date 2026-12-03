import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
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

function getStorePath(): string {
  return path.join(app.getPath('userData'), STORE_FILE_NAME);
}

function readStoreMap(): Record<string, StoredRecord> {
  const filePath = getStorePath();
  if (!existsSync(filePath)) return {};
  try {
    const raw = readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as Record<string, StoredRecord>;
  } catch {
    return {};
  }
}

function writeStoreMap(map: Record<string, StoredRecord>): void {
  const filePath = getStorePath();
  mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp`;
  writeFileSync(tmpPath, JSON.stringify(map), { encoding: 'utf8', mode: 0o600 });
  renameSync(tmpPath, filePath);
}

function assertValidKey(key: unknown): string {
  if (typeof key !== 'string' || !VALID_KEY_PATTERN.test(key)) {
    throw new Error('Invalid secureStore key.');
  }
  return key;
}

export async function handleSecureStoreGet(event: IpcMainInvokeEvent, key: unknown): Promise<string | null> {
  requireTrustedSender(event);
  const validKey = assertValidKey(key);
  const entry = readStoreMap()[validKey];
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
  const map = readStoreMap();
  if (safeStorage?.isEncryptionAvailable?.()) {
    const encrypted = safeStorage.encryptString(value);
    map[validKey] = { enc: 'safeStorage', payload: encrypted.toString('base64') };
  } else {
    map[validKey] = { enc: 'plain', payload: value };
  }
  writeStoreMap(map);
  return true;
}

export async function handleSecureStoreDelete(event: IpcMainInvokeEvent, key: unknown): Promise<boolean> {
  requireTrustedSender(event);
  const validKey = assertValidKey(key);
  const map = readStoreMap();
  if (Object.prototype.hasOwnProperty.call(map, validKey)) {
    delete map[validKey];
    writeStoreMap(map);
  }
  return true;
}
