import fs, { promises as fsPromises } from 'node:fs';
import path from 'node:path';
import type { BrowserWindow, IpcMainInvokeEvent } from 'electron';

export const ALLOWED_OPEN_EXTENSIONS = new Set([
  '.pdf',
  '.docx',
  '.pptx',
  '.one',
  '.onepkg',
  '.onetoc2',
]);

export const MAX_OPEN_FILE_BYTES = 250 * 1024 * 1024; // 250 MiB

const MIME_BY_EXTENSION: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.one': 'application/msonenote',
  '.onepkg': 'application/msonenote',
  '.onetoc2': 'application/msonenote',
};

export interface ApprovedOpenedFilePayload {
  path: string;
  name: string;
  extension: string;
  mimeType: string;
  size: number;
  bytes: Uint8Array;
}

const approvedFilePaths = new Set<string>();
const pendingFilePaths: string[] = [];

function normalizeCanonicalPath(filePath: string): string {
  const resolved = path.resolve(filePath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

const canonicalApprovedKeys = new Set<string>();

/** Return true if a filename or path has an allowed OS "Open with Panvas" extension. */
export function isSupportedOpenExtension(filePath: string): boolean {
  const ext = path.extname(filePath).toLowerCase();
  return ALLOWED_OPEN_EXTENSIONS.has(ext);
}

/**
 * Parse and syntactically validate a single raw argv / open-file path candidate.
 * Rejects CLI flags, control characters, URL schemes (`panvas://`, `http://`, etc.),
 * and unsupported extensions.
 */
export function normalizeCandidateOpenFilePath(rawArg: unknown): string | null {
  if (typeof rawArg !== 'string') return null;
  let candidate = rawArg.trim();
  if (
    (candidate.startsWith('"') && candidate.endsWith('"'))
    || (candidate.startsWith("'") && candidate.endsWith("'"))
  ) {
    candidate = candidate.slice(1, -1).trim();
  }
  if (!candidate || /[\u0000-\u001f\u007f]/.test(candidate)) return null;
  if (candidate.startsWith('-')) return null;
  // Reject URI schemes such as panvas://, file://, https:// while preserving Windows drive paths (C:\...)
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(candidate) && !/^[a-zA-Z]:[\\/]/.test(candidate)) {
    return null;
  }
  if (!isSupportedOpenExtension(candidate)) return null;
  return path.resolve(candidate);
}

/** Extract unique, syntactically valid supported document paths from a process argv array. */
export function extractSupportedFilePathsFromArgv(argv: readonly string[]): string[] {
  const out: string[] = [];
  const seenKeys = new Set<string>();
  for (const arg of argv) {
    const candidate = normalizeCandidateOpenFilePath(arg);
    if (!candidate) continue;
    const key = normalizeCanonicalPath(candidate);
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    out.push(candidate);
  }
  return out;
}

/** Verify an opened path points to an existing regular file within the 250 MiB ceiling. */
export function validateReadableOpenFilePath(filePath: string): string | null {
  const normalized = normalizeCandidateOpenFilePath(filePath);
  if (!normalized) return null;
  try {
    const stat = fs.statSync(normalized);
    if (!stat.isFile()) return null;
    if (stat.size < 0 || stat.size > MAX_OPEN_FILE_BYTES) return null;
    try {
      const real = fs.realpathSync(normalized);
      return isSupportedOpenExtension(real) ? real : normalized;
    } catch {
      return normalized;
    }
  } catch {
    return null;
  }
}

/**
 * Approve OS-supplied file paths and either dispatch them to a ready renderer window
 * or buffer them for cold-start retrieval via `fileOpen:consumePending`.
 */
export function registerOpenedFilePaths(
  rawPaths: readonly string[],
  targetWindow?: BrowserWindow | null,
  options?: { validateOnDisk?: boolean },
): string[] {
  const validateOnDisk = options?.validateOnDisk ?? true;
  const accepted: string[] = [];

  for (const raw of rawPaths) {
    const validated = validateOnDisk
      ? validateReadableOpenFilePath(raw)
      : normalizeCandidateOpenFilePath(raw);
    if (!validated) continue;

    const key = normalizeCanonicalPath(validated);
    approvedFilePaths.add(validated);
    canonicalApprovedKeys.add(key);
    accepted.push(validated);

    if (!pendingFilePaths.some((p) => normalizeCanonicalPath(p) === key)) {
      pendingFilePaths.push(validated);
    }
  }

  if (
    accepted.length > 0
    && targetWindow
    && !targetWindow.isDestroyed()
    && !targetWindow.webContents.isLoading()
  ) {
    const batch = consumePendingOpenedFiles();
    if (batch.length > 0) {
      targetWindow.webContents.send('fileOpen:opened', batch);
    }
  }

  return accepted;
}

/** Parse process argv (`process.argv` or `second-instance` argv) and register valid file paths. */
export function dispatchOpenedFilesFromArgv(
  argv: readonly string[],
  targetWindow?: BrowserWindow | null,
): string[] {
  const extracted = extractSupportedFilePathsFromArgv(argv);
  if (extracted.length === 0) return [];
  return registerOpenedFilePaths(extracted, targetWindow);
}

/** Return and clear buffered cold-start file paths. Approved paths remain readable once. */
export function consumePendingOpenedFiles(): string[] {
  if (pendingFilePaths.length === 0) return [];
  return pendingFilePaths.splice(0, pendingFilePaths.length);
}

/**
 * Read bytes for a path previously approved by an OS file-open event.
 * Rejects any unapproved path, directory, unsupported extension, or >250 MiB file.
 */
async function validateReadableOpenFilePathAsync(filePath: string): Promise<string | null> {
  const normalized = normalizeCandidateOpenFilePath(filePath);
  if (!normalized) return null;
  try {
    const stat = await fsPromises.stat(normalized);
    if (!stat.isFile()) return null;
    if (stat.size < 0 || stat.size > MAX_OPEN_FILE_BYTES) return null;
    try {
      const real = await fsPromises.realpath(normalized);
      return isSupportedOpenExtension(real) ? real : normalized;
    } catch {
      return normalized;
    }
  } catch {
    return null;
  }
}

export async function readApprovedOpenedFile(rawPath: unknown): Promise<ApprovedOpenedFilePayload> {
  const candidate = normalizeCandidateOpenFilePath(rawPath);
  if (!candidate) {
    throw new Error('Unsupported or invalid file path.');
  }

  const key = normalizeCanonicalPath(candidate);
  if (!approvedFilePaths.has(candidate) && !canonicalApprovedKeys.has(key)) {
    throw new Error('File path is not approved for opening.');
  }

  const resolvedPath = await validateReadableOpenFilePathAsync(candidate);
  if (!resolvedPath) {
    approvedFilePaths.delete(candidate);
    canonicalApprovedKeys.delete(key);
    throw new Error('Opened file could not be read or exceeds the 250 MiB size limit.');
  }

  const stat = await fsPromises.stat(resolvedPath);
  if (!stat.isFile() || stat.size > MAX_OPEN_FILE_BYTES) {
    throw new Error('Opened file is invalid or exceeds the 250 MiB size limit.');
  }

  const data = await fsPromises.readFile(resolvedPath);
  // Consume one-shot read authorization so arbitrary future renderer calls cannot re-read.
  approvedFilePaths.delete(candidate);
  approvedFilePaths.delete(resolvedPath);
  canonicalApprovedKeys.delete(key);
  canonicalApprovedKeys.delete(normalizeCanonicalPath(resolvedPath));

  const extension = path.extname(resolvedPath).toLowerCase();
  return {
    path: resolvedPath,
    name: path.basename(resolvedPath),
    extension,
    mimeType: MIME_BY_EXTENSION[extension] ?? 'application/octet-stream',
    size: stat.size,
    bytes: new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
  };
}

export async function handleFileOpenConsumePending(event: IpcMainInvokeEvent): Promise<string[]> {
  const { requireTrustedSender } = await import('./security.js');
  requireTrustedSender(event);
  return consumePendingOpenedFiles();
}

export async function handleFileOpenReadApproved(
  event: IpcMainInvokeEvent,
  filePath: unknown,
): Promise<ApprovedOpenedFilePayload> {
  const { requireTrustedSender } = await import('./security.js');
  requireTrustedSender(event);
  return readApprovedOpenedFile(filePath);
}

/** Test-only helper to clear approved/pending file queues between assertions. */
export function resetFileOpenStateForTests(): void {
  approvedFilePaths.clear();
  canonicalApprovedKeys.clear();
  pendingFilePaths.length = 0;
}
