import path from 'path';
import os from 'node:os';
import { promises as fsPromises, constants as fsConstants } from 'fs';
import { app } from 'electron';
import { writeQueue } from './write-queue.js';
import { generateId } from '../../src/lib/utils/id.js';
import type { BackupAnnotationPayload, BackupImportResult, WorkspaceBackup } from '../../src/services/backup/backupService.js';
import { sha256Bytes } from '../../src/services/cloudsync/hash.js';
import type { CanvasData } from '../../src/types/canvas.js';
import type { SyncEntityKind } from '../../src/services/cloudsync/types.js';
import { parsePdfAnnotationStorageId } from '../../src/lib/pdfAnnotationStorage.js';
import { getDeletedWorkspaceItems } from './workspace-trash.js';
import type { PanvasBootstrapSnapshot } from '../../src/types/bootstrap.js';
import { NativeRemoteRecordApplyError, prepareRemoteWorkspaceRecords, type NativeRemoteRecord } from './workspace-sync-order.js';
import { DEFAULT_PAGE_PROPERTY_SET } from '../../src/types/notebook.js';
import { inspectNativeStorage } from './storage-overview.js';
import type { StorageOverview } from '../../src/types/storageOverview.js';

const SYSTEM_DEFAULT_WORKSPACE_ID = 'ws-system-default-v1';
const SYSTEM_WELCOME_CANVAS_ID = 'canvas-system-welcome-v1';
const SYSTEM_DEFAULT_NOTEBOOK_ID = 'nb-system-default-v1';
const SYSTEM_DEFAULT_SECTION_ID = 'sec-system-default-v1';
const SYSTEM_DEFAULT_PAGE_ID = 'page-system-default-v1';

const SAFE_SYNC_FILE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_STARTUP_WORKSPACES = 2_000;
const MAX_STARTUP_ITEMS = 100_000;
const WORKSPACE_DISCOVERY_CONCURRENCY = 4;
const MAX_RECOVERY_ENTRIES = 512;
const MAX_RECOVERY_DEPTH = 7;
const TRANSIENT_LOCK_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);
const BINARY_READ_CONCURRENCY = 4;

async function mapWithConcurrency<T, R>(items: readonly T[], limit: number, worker: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await worker(items[index]);
    }
  });
  await Promise.all(runners);
  return results;
}

export class WorkspaceService {
  private readonly defaultBaseDir: string;
  private baseDir: string;
  private workspaceRegistry: Map<string, string> = new Map(); // workspaceId -> workspaceDir
  private persistedWorkspaceLocations: Map<string, string> = new Map();
  private assetStorageRoots: string[] = [];
  /**
   * Cloud reconstruction can deliver records in dependency phases, but the
   * native workspace metadata is one read/modify/write JSON document. Keep
   * remote applications for a workspace serialized so concurrent page or
   * notebook writes cannot each start from the same stale metadata snapshot.
   */
  private readonly remoteApplyTails = new Map<string, Promise<void>>();
  private storageRootLoaded = false;
  private storageRootUnavailable = false;
  private ensuredBaseDirPath: string | null = null;
  private workspaceDiscoveryComplete = false;
  private storageOverview: StorageOverview | null = null;
  private storageInspection: Promise<StorageOverview> | null = null;
  private readonly pageIndexCache = new Map<string, Map<string, { notebookId: string; type: string }>>();
  private activeBinaryReads = 0;
  private readonly binaryReadWaiters: Array<() => void> = [];

  private async withBinaryReadSlot<T>(operation: () => Promise<T>): Promise<T> {
    if (this.activeBinaryReads >= BINARY_READ_CONCURRENCY) {
      await new Promise<void>(resolve => this.binaryReadWaiters.push(resolve));
    }
    this.activeBinaryReads += 1;
    try {
      return await operation();
    } finally {
      this.activeBinaryReads -= 1;
      const next = this.binaryReadWaiters.shift();
      if (next) next();
    }
  }

  private normalizeDirKey(workspaceDir: string): string {
    const resolved = path.resolve(workspaceDir);
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  }

  private updatePageIndexCache(workspaceDir: string, ws: any): void {
    const index = new Map<string, { notebookId: string; type: string }>();
    const pages = Array.isArray(ws?.notebookPages) ? ws.notebookPages : [];
    for (const page of pages) {
      if (page && typeof page.id === 'string' && typeof page.notebookId === 'string' && !page.deletedAt) {
        index.set(page.id, { notebookId: page.notebookId, type: typeof page.type === 'string' ? page.type : 'default' });
      }
    }
    this.pageIndexCache.set(this.normalizeDirKey(workspaceDir), index);
  }

  invalidateWorkspaceCache(workspaceDir?: string): void {
    if (workspaceDir) {
      this.pageIndexCache.delete(this.normalizeDirKey(workspaceDir));
    } else {
      this.pageIndexCache.clear();
    }
  }

  /** Fast O(1) page ownership check backed by workspace metadata cache; falls back to disk on miss. */
  async hasWorkspacePage(workspaceDir: string, notebookId: string, pageId: string): Promise<boolean> {
    const parsedAnnotation = parsePdfAnnotationStorageId(pageId);
    const targetPageId = parsedAnnotation ? parsedAnnotation.ownerPageId : pageId;
    const requiresPdf = Boolean(parsedAnnotation);
    const matches = (entry?: { notebookId: string; type: string }) => Boolean(
      entry && entry.notebookId === notebookId && (!requiresPdf || entry.type === 'pdf'),
    );
    const key = this.normalizeDirKey(workspaceDir);
    const cached = this.pageIndexCache.get(key);
    if (cached && matches(cached.get(targetPageId))) {
      return true;
    }
    await this.readWorkspaceJson(workspaceDir);
    const refreshed = this.pageIndexCache.get(key);
    return Boolean(refreshed && matches(refreshed.get(targetPageId)));
  }

  constructor() {
    const profileRoot = process.env.PANVAS_GATE0_PROFILE === '1'
      ? process.env.PANVAS_GATE0_WORKSPACE_ROOT
      : undefined;
    if (profileRoot && !path.isAbsolute(profileRoot)) {
      throw new Error('PANVAS_GATE0_WORKSPACE_ROOT must be absolute.');
    }
    this.defaultBaseDir = profileRoot ? path.resolve(profileRoot) : path.join(app.getPath('documents'), 'Panvas');
    this.baseDir = this.defaultBaseDir;
  }

  private getGlobalSettingsPath(): string {
    return path.join(app.getPath('userData'), 'panvas', 'settings.json');
  }

  private async readGlobalSettings(): Promise<Record<string, unknown>> {
    try {
      const content = await fsPromises.readFile(this.getGlobalSettingsPath(), 'utf8');
      const parsed: unknown = JSON.parse(content);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('invalid');
      return parsed as Record<string, unknown>;
    } catch (error: any) {
      if (error?.code === 'ENOENT') return {};
      throw new Error('Panvas settings are unreadable.');
    }
  }

  private async writeGlobalSettings(settings: Record<string, unknown>): Promise<void> {
    const settingsPath = this.getGlobalSettingsPath();
    await fsPromises.mkdir(path.dirname(settingsPath), { recursive: true });
    await writeQueue.enqueue(settingsPath, JSON.stringify(settings, null, 2));
  }

  private async loadStorageRoot(): Promise<void> {
    if (this.storageRootLoaded) return;
    const settings = await this.readGlobalSettings();
    this.assetStorageRoots = Array.isArray(settings.assetStorageRoots)
      ? [...new Set(settings.assetStorageRoots.filter((value): value is string => typeof value === 'string' && path.isAbsolute(value)).map(value => path.resolve(value)))]
      : [];
    const locations = settings.workspaceLocations;
    if (locations && typeof locations === 'object' && !Array.isArray(locations) && Object.keys(locations).length <= MAX_STARTUP_WORKSPACES) {
      for (const [workspaceId, workspaceDir] of Object.entries(locations)) {
        if (SAFE_SYNC_FILE_ID.test(workspaceId) && typeof workspaceDir === 'string' && path.isAbsolute(workspaceDir)) this.persistedWorkspaceLocations.set(workspaceId, path.resolve(workspaceDir));
      }
    }
    const configured = typeof settings.storageRoot === 'string' ? settings.storageRoot.trim() : '';
    if (!configured) {
      this.baseDir = this.defaultBaseDir;
      this.storageRootLoaded = true;
      return;
    }

    const resolved = path.resolve(configured);
    try {
      const stat = await fsPromises.stat(resolved);
      if (!stat.isDirectory()) throw new Error('not-directory');
      await fsPromises.access(resolved, fsConstants.W_OK);
      this.baseDir = resolved;
    } catch {
      // Never silently rewrite or delete the configured value.  Keep the
      // default root as a safe discovery fallback and expose the condition to
      // the settings UI so the owner can choose a new valid folder.
      this.baseDir = this.defaultBaseDir;
      this.storageRootUnavailable = true;
    }
    this.storageRootLoaded = true;
  }

  async getStorageRootInfo(): Promise<{ path: string; configuredPath: string | null; isDefault: boolean; available: boolean }> {
    await this.loadStorageRoot();
    const settings = await this.readGlobalSettings();
    const configuredPath = typeof settings.storageRoot === 'string' && settings.storageRoot.trim()
      ? path.resolve(settings.storageRoot.trim())
      : null;
    return {
      path: configuredPath ?? this.baseDir,
      configuredPath,
      isDefault: (configuredPath ?? this.baseDir) === this.defaultBaseDir,
      available: !this.storageRootUnavailable,
    };
  }

  async getStorageOverview(refresh = false): Promise<StorageOverview> {
    if (this.storageInspection) return this.storageInspection;
    if (!refresh && this.storageOverview && Date.now() - this.storageOverview.measuredAt < 30_000) return this.storageOverview;
    this.storageInspection = (async () => {
      const root = await this.getStorageRootInfo();
      const result = await inspectNativeStorage({
        root: { ...root, activePath: this.baseDir },
        roots: [...new Set([this.baseDir, this.defaultBaseDir, ...this.assetStorageRoots])],
        registeredDirs: [...new Set([...this.workspaceRegistry.values(), ...this.persistedWorkspaceLocations.values()])],
      });
      this.storageOverview = result;
      return result;
    })().catch(error => { this.storageOverview = null; throw error; }).finally(() => { this.storageInspection = null; });
    return this.storageInspection;
  }

  async assertStorageRootAvailable(): Promise<void> {
    await this.loadStorageRoot();
    if (this.storageRootUnavailable) throw new Error('The configured storage folder is unavailable. Choose a new folder in Settings.');
  }

  async setStorageRoot(candidate: string): Promise<{ path: string; configuredPath: string; isDefault: boolean; available: boolean }> {
    await this.loadStorageRoot();
    if (typeof candidate !== 'string' || !candidate.trim() || !path.isAbsolute(candidate)) {
      throw new Error('Choose a valid absolute folder path.');
    }
    const resolved = path.resolve(candidate.trim());
    let probePath: string | null = null;
    try {
      const stat = await fsPromises.stat(resolved);
      if (!stat.isDirectory()) throw new Error('not-directory');
      await fsPromises.access(resolved, fsConstants.W_OK);
      probePath = path.join(resolved, `.panvas-write-check-${process.pid}-${Date.now()}`);
      const handle = await fsPromises.open(probePath, 'wx');
      await handle.close();
    } catch {
      throw new Error('The selected storage folder is unavailable or not writable.');
    } finally {
      if (probePath) await fsPromises.rm(probePath, { force: true }).catch(() => undefined);
    }

    // Preserve discoverability of every workspace already under the previous
    // root when the default/new-workspace root changes. This records paths
    // only; it never moves or rewrites those workspaces.
    const priorEntries = await fsPromises.readdir(this.baseDir, { withFileTypes: true }).catch(() => [] as import('fs').Dirent[]);
    for (const entry of priorEntries) if (entry.isDirectory()) {
      const priorDir = path.join(this.baseDir, entry.name);
      try {
        const workspace = await this.readWorkspaceJson(priorDir);
        this.persistedWorkspaceLocations.set(workspace.id, priorDir);
        this.workspaceRegistry.set(workspace.id, priorDir);
      } catch { /* ignore non-workspace folders */ }
    }
    const settings = await this.readGlobalSettings();
    const previousRoot = typeof settings.storageRoot === 'string' && path.isAbsolute(settings.storageRoot.trim())
      ? path.resolve(settings.storageRoot.trim()) : this.baseDir;
    const next = {
      ...settings,
      storageRoot: resolved,
      // Retain read access to shared media; changing the root never relocates
      // files. Persist before switching so the list also survives a restart.
      assetStorageRoots: [...new Set([previousRoot, this.baseDir, ...this.assetStorageRoots])],
      workspaceLocations: Object.fromEntries(this.persistedWorkspaceLocations),
    };
    await this.writeGlobalSettings(next);
    this.assetStorageRoots = next.assetStorageRoots;
    this.baseDir = resolved;
    this.ensuredBaseDirPath = null;
    this.storageOverview = null;
    this.storageRootUnavailable = false;
    this.storageRootLoaded = true;
    this.workspaceDiscoveryComplete = false;
    return { path: resolved, configuredPath: resolved, isDefault: resolved === this.defaultBaseDir, available: true };
  }

  getWorkspaceDirById(workspaceId: string): string {
    const dir = this.workspaceRegistry.get(workspaceId);
    if (!dir) throw new Error(`Workspace ${workspaceId} not found in registry`);
    return dir;
  }

  registerWorkspace(workspaceId: string, workspaceDir: string) {
    const resolved = path.resolve(workspaceDir);
    // The workspace.json ID is canonical. Drop stale aliases that point a
    // different ID at the same directory so one filesystem destination never
    // has two owners in the registry.
    for (const [otherId, otherDir] of this.workspaceRegistry) {
      if (otherId !== workspaceId && path.resolve(otherDir) === resolved) this.workspaceRegistry.delete(otherId);
    }
    for (const [otherId, otherDir] of this.persistedWorkspaceLocations) {
      if (otherId !== workspaceId && path.resolve(otherDir) === resolved) this.persistedWorkspaceLocations.delete(otherId);
    }
    this.workspaceRegistry.set(workspaceId, resolved);
    this.persistedWorkspaceLocations.set(workspaceId, resolved);
  }

  /** Resolve an existing workspace by its stored canonical ID, never by name. */
  async findWorkspaceDirByCanonicalId(workspaceId: string): Promise<string | null> {
    if (!SAFE_SYNC_FILE_ID.test(workspaceId)) throw new Error('Invalid workspace identifier.');
    let candidate = this.workspaceRegistry.get(workspaceId);
    if (!candidate && !this.workspaceDiscoveryComplete) {
      await this.discoverWorkspaces();
      candidate = this.workspaceRegistry.get(workspaceId);
    }
    if (!candidate) return null;
    try {
      const workspace = await this.readWorkspaceJson(candidate);
      if (workspace.id === workspaceId) return candidate;
    } catch { /* stale locations are ignored below */ }
    this.workspaceRegistry.delete(workspaceId);
    if (this.persistedWorkspaceLocations.get(workspaceId) === candidate) this.persistedWorkspaceLocations.delete(workspaceId);
    return null;
  }

  /** Best-effort persistence for explicitly opened workspaces. */
  async rememberWorkspaceLocation(workspaceId: string, workspaceDir: string): Promise<void> {
    await this.loadStorageRoot();
    this.registerWorkspace(workspaceId, workspaceDir);
    try {
      const settings = await this.readGlobalSettings();
      await this.writeGlobalSettings({
        ...settings,
        workspaceLocations: Object.fromEntries(this.persistedWorkspaceLocations),
      });
    } catch (error) {
      // The workspace itself is already durable. A registry preference failure
      // must not turn an explicit open/create operation into data loss.
      console.warn('[WorkspaceService] Could not persist workspace location registry.', error instanceof Error ? error.name : 'unknown');
    }
  }

  unregisterWorkspace(workspaceId: string) {
    const dir = this.workspaceRegistry.get(workspaceId);
    if (dir) this.invalidateWorkspaceCache(dir);
    this.workspaceRegistry.delete(workspaceId);
    this.persistedWorkspaceLocations.delete(workspaceId);
  }

  getWorkspaceDirByName(name: string) {
    return path.join(this.baseDir, name);
  }

  /** Enumerate workspace metadata from the configured root and any roots that
   * were explicitly opened/registered earlier in this process.  Registration
   * is intentionally retained when the default-new-workspace root changes: no
   * existing workspace is moved, copied, or deleted by a storage preference.
   */
  async discoverWorkspaces(): Promise<Array<{ workspace: any; workspaceDir: string }>> {
    await this.ensureBaseDir();
    const candidates = new Set<string>([this.baseDir]);
    const collect = async (root: string) => {
      const entries = await fsPromises.readdir(root, { withFileTypes: true }).catch(() => [] as import('fs').Dirent[]);
      for (const entry of entries) if (entry.isDirectory()) candidates.add(path.join(root, entry.name));
    };
    await collect(this.baseDir);
    for (const registered of this.workspaceRegistry.values()) candidates.add(registered);
    for (const persisted of this.persistedWorkspaceLocations.values()) candidates.add(persisted);

    const discovered = await mapWithConcurrency([...candidates], WORKSPACE_DISCOVERY_CONCURRENCY, async workspaceDir => {
      try {
        const workspace = await this.readWorkspaceJson(workspaceDir);
        return { workspace, workspaceDir };
      } catch {
        // Non-workspace folders and unreadable folders are ignored during
        // discovery; an explicit open/chooser operation reports its own
        // sanitized validation error.
        return null;
      }
    });
    const found = new Map<string, { workspace: any; workspaceDir: string }>();
    for (const entry of discovered) {
      if (!entry) continue;
      this.registerWorkspace(entry.workspace.id, entry.workspaceDir);
      found.set(entry.workspace.id, entry);
    }

    if (found.size === 0 && !this.storageRootUnavailable) {
      const settings = await this.readGlobalSettings();
      if (!settings.hasCompletedFirstRunBootstrap) {
        try {
          const initial = await this.provisionInitialDefaultWorkspace();
          found.set(initial.workspace.id, initial);
          await this.writeGlobalSettings({
            ...settings,
            hasCompletedFirstRunBootstrap: true,
          });
        } catch (error) {
          console.warn('[WorkspaceService] Could not provision initial default workspace.', error instanceof Error ? error.name : 'unknown');
        }
      }
    }

    this.workspaceDiscoveryComplete = true;
    return [...found.values()].sort((left, right) => left.workspace.name.localeCompare(right.workspace.name));
  }

  private async provisionInitialDefaultWorkspace(): Promise<{ workspace: any; workspaceDir: string }> {
    const workspaceId = SYSTEM_DEFAULT_WORKSPACE_ID;
    const workspaceName = 'My Workspace';
    const workspaceDir = this.getWorkspaceDirByName(workspaceName);
    const panvasDir = this.getPanvasDir(workspaceDir);
    const canvasId = SYSTEM_WELCOME_CANVAS_ID;
    const notebookId = SYSTEM_DEFAULT_NOTEBOOK_ID;
    const sectionId = SYSTEM_DEFAULT_SECTION_ID;
    const pageId = SYSTEM_DEFAULT_PAGE_ID;
    const now = Date.now();

    const canvasFile = {
      id: canvasId,
      workspaceId,
      folderId: null,
      notebookId: null,
      sectionId: null,
      name: 'Welcome Canvas',
      createdAt: now,
      updatedAt: now,
      lastOpenedAt: now,
      order: 0,
      isPinned: false,
      deletedAt: null,
      isSystem: true,
      systemType: 'welcome',
    };

    const notebook = {
      id: notebookId,
      workspaceId,
      folderId: null,
      name: 'My Notebook',
      createdAt: now,
      updatedAt: now,
      lastOpenedAt: now,
      order: 0,
      isPinned: false,
      defaultPageProperties: { ...DEFAULT_PAGE_PROPERTY_SET },
      deletedAt: null,
    };

    const section = {
      id: sectionId,
      notebookId,
      name: 'Section 1',
      createdAt: now,
      updatedAt: now,
      order: 0,
      deletedAt: null,
    };

    const page = {
      id: pageId,
      notebookId,
      sectionId,
      title: 'Page 1',
      type: 'default',
      createdAt: now,
      updatedAt: now,
      lastOpenedAt: now,
      order: 0,
      pagePropertyOverrides: {},
      deletedAt: null,
    };

    const workspaceObj = {
      id: workspaceId,
      name: workspaceName,
      createdAt: now,
      updatedAt: now,
      isPinned: false,
      syncStatus: 'local',
      userId: null,
      deletedAt: null,
      isSystem: true,
      systemType: 'default',
      version: 1,
      folders: [],
      canvasFiles: [canvasFile],
      notebooks: [notebook],
      notebookSections: [section],
      notebookPages: [page],
    };

    await fsPromises.mkdir(panvasDir, { recursive: true });
    await fsPromises.mkdir(path.join(panvasDir, 'journal'), { recursive: true });
    await fsPromises.mkdir(path.join(panvasDir, 'recovery'), { recursive: true });
    await fsPromises.mkdir(path.join(panvasDir, 'temp'), { recursive: true });
    await fsPromises.mkdir(path.join(panvasDir, 'Plugins'), { recursive: true });

    await fsPromises.mkdir(path.join(workspaceDir, 'Assets', 'images'), { recursive: true });
    await fsPromises.mkdir(path.join(workspaceDir, 'Assets', 'pdfs'), { recursive: true });
    await fsPromises.mkdir(path.join(workspaceDir, 'Assets', 'videos'), { recursive: true });
    await fsPromises.mkdir(path.join(workspaceDir, 'Assets', 'audio'), { recursive: true });
    await fsPromises.mkdir(path.join(workspaceDir, 'Assets', 'attachments'), { recursive: true });

    await fsPromises.mkdir(path.join(workspaceDir, 'Canvas'), { recursive: true });
    await fsPromises.mkdir(path.join(workspaceDir, 'Notebooks', notebookId, 'pages'), { recursive: true });
    await fsPromises.mkdir(path.join(workspaceDir, 'PDF'), { recursive: true });

    await writeQueue.enqueue(path.join(panvasDir, 'system.json'), JSON.stringify({ version: 1, migration_complete: true }, null, 2));
    await writeQueue.enqueue(path.join(panvasDir, 'settings.json'), JSON.stringify({ version: 1 }, null, 2));
    await writeQueue.enqueue(path.join(panvasDir, 'workspace.json'), JSON.stringify(workspaceObj, null, 2));
    await writeQueue.enqueue(this.getWorkspaceRecoveryPath(workspaceDir), JSON.stringify(workspaceObj, null, 2));

    const canvasData = { canvasFileId: canvasId, elements: [], appState: {}, files: {}, customBlocks: [], version: 1, updatedAt: now };
    await writeQueue.enqueue(path.join(workspaceDir, 'Canvas', `${canvasId}.json`), JSON.stringify(canvasData, null, 2));

    await writeQueue.enqueue(path.join(workspaceDir, 'Notebooks', notebookId, 'notebook.json'), JSON.stringify(notebook, null, 2));
    await writeQueue.enqueue(path.join(workspaceDir, 'Notebooks', notebookId, 'pages', `${pageId}.json`), JSON.stringify(page, null, 2));
    await writeQueue.enqueue(path.join(workspaceDir, 'Notebooks', notebookId, 'pages', `${pageId}.content.json`), JSON.stringify({ type: 'doc', content: [] }, null, 2));
    await writeQueue.enqueue(path.join(workspaceDir, 'Notebooks', notebookId, 'pages', `${pageId}.drawing.json`), JSON.stringify({ objects: [], layers: [] }, null, 2));

    this.registerWorkspace(workspaceId, workspaceDir);
    await this.rememberWorkspaceLocation(workspaceId, workspaceDir);
    return { workspace: workspaceObj, workspaceDir };
  }

  /** One bounded metadata pass used by the Electron renderer bootstrap. */
  async getStartupSnapshot(): Promise<PanvasBootstrapSnapshot> {
    const entries = await this.discoverWorkspaces();
    const all = entries.map(entry => entry.workspace);
    if (all.length > MAX_STARTUP_WORKSPACES || all.some(workspace => [
      workspace.folders, workspace.canvasFiles, workspace.notebooks,
      workspace.notebookSections, workspace.notebookPages,
    ].some((items: unknown) => Array.isArray(items) && items.length > MAX_STARTUP_ITEMS))) {
      throw new Error('Workspace metadata exceeds the safe startup limit.');
    }
    const active = all.filter(workspace => !workspace.deletedAt);
    const folders = active.flatMap(workspace => (workspace.folders ?? []).filter((item: any) => !item.deletedAt));
    const canvasFiles = active.flatMap(workspace => (workspace.canvasFiles ?? []).filter((item: any) => !item.deletedAt));
    const notebooks = active.flatMap(workspace => (workspace.notebooks ?? []).filter((item: any) => !item.deletedAt));
    const notebookSections = active.flatMap(workspace => (workspace.notebookSections ?? []).filter((item: any) => !item.deletedAt));
    const notebookPages = active.flatMap(workspace => (workspace.notebookPages ?? []).filter((item: any) => !item.deletedAt));
    if (folders.length + canvasFiles.length + notebooks.length + notebookSections.length + notebookPages.length > MAX_STARTUP_ITEMS) {
      throw new Error('Workspace metadata exceeds the safe startup limit.');
    }
    const trash = all.reduce((result, workspace) => {
      const roots = getDeletedWorkspaceItems({ ...workspace, workspaces: [workspace] });
      result.workspaces.push(...roots.workspaces);
      result.folders.push(...roots.folders);
      result.canvasFiles.push(...roots.canvasFiles);
      result.notebooks.push(...roots.notebooks);
      result.sections.push(...roots.sections);
      result.pages.push(...roots.pages);
      return result;
    }, { workspaces: [], folders: [], canvasFiles: [], notebooks: [], sections: [], pages: [] } as PanvasBootstrapSnapshot['trash']);
    const trashItemCount = trash.workspaces.length + trash.folders.length + trash.canvasFiles.length
      + trash.notebooks.length + trash.sections.length + trash.pages.length;
    if (trashItemCount > MAX_STARTUP_ITEMS) throw new Error('Workspace metadata exceeds the safe startup limit.');
    const recentFiles = [...canvasFiles]
      .sort((left, right) => (right.lastOpenedAt ?? right.updatedAt ?? 0) - (left.lastOpenedAt ?? left.updatedAt ?? 0))
      .slice(0, 8);
    const settings = await this.readGlobalSettings();
    const lightSettings = Object.fromEntries(Object.entries(settings).filter(([key]) => [
      'notebook_paperColor', 'notebook_template', 'notebook_orientation',
      'notebook_pageSize', 'notebook_margins', 'notebook_scrollDirection',
      'notebook_highlightPalette',
    ].includes(key)));
    const configuredStorageRoot = typeof settings.storageRoot === 'string' && settings.storageRoot.trim()
      ? path.resolve(settings.storageRoot.trim())
      : null;
    const defaultWorkspace = active.find(workspace => workspace.systemType === 'default' || workspace.isSystem) ?? active[0] ?? null;

    return {
      storageRoot: configuredStorageRoot ?? this.baseDir,
      defaultWorkspaceId: defaultWorkspace?.id ?? null,
      workspaces: active,
      folders,
      canvasFiles,
      notebooks,
      notebookSections,
      notebookPages,
      recentFiles,
      trash,
      settings: lightSettings,
    };
  }

  // Binary assets (imported PDFs) are keyed only by their generated id, not by
  // workspace: the renderer creates the PDF record before the owning page
  // exists, and the id already encodes uniqueness. The renderer's IndexedDB is
  // origin/profile scoped, so the filesystem below the configured Panvas
  // storage root is the durability boundary for these bytes.
  getPdfStoreDir(): string {
    return path.join(this.baseDir, 'Assets', 'pdf-store');
  }

  getImageStoreDir(): string {
    return path.join(this.baseDir, 'Assets', 'image-store');
  }

  getAudioStoreDir(): string {
    return path.join(this.baseDir, 'Assets', 'audio-store');
  }

  async getBinaryReadDirectories(kind: 'pdf' | 'image' | 'audio'): Promise<string[]> {
    await this.loadStorageRoot();
    // Workspace parents also recover roots registered by versions predating
    // assetStorageRoots. These paths originate from native settings, never IPC.
    return [...new Set([this.baseDir, ...this.assetStorageRoots, this.defaultBaseDir,
      ...[...this.persistedWorkspaceLocations.values()].map(directory => path.dirname(directory)),
    ])].map(root => path.join(root, 'Assets', `${kind}-store`));
  }

  async readBinaryAsset(kind: 'pdf' | 'image' | 'audio', id: string): Promise<{ data: Buffer; fileName: string; mimeType?: string; createdAt: number } | null> {
    if (!SAFE_SYNC_FILE_ID.test(id)) throw new Error('Invalid asset identifier.');
    return this.withBinaryReadSlot(async () => {
      for (const directory of await this.getBinaryReadDirectories(kind)) {
        try {
          const meta = JSON.parse(await fsPromises.readFile(path.join(directory, `${id}.meta.json`), 'utf8'));
          if (!meta || typeof meta !== 'object' || Array.isArray(meta) || meta.id !== undefined && meta.id !== id) throw new Error('Invalid asset metadata.');
          return { fileName: typeof meta.fileName === 'string' ? meta.fileName : id,
            mimeType: typeof meta.mimeType === 'string' ? meta.mimeType : undefined,
            createdAt: Number.isFinite(meta.createdAt) ? Number(meta.createdAt) : 0,
            data: await fsPromises.readFile(path.join(directory, `${id}.bin`)) };
        } catch (error: any) { if (error?.code !== 'ENOENT') throw error; }
      }
      return null;
    });
  }

  async deleteBinaryAsset(kind: 'pdf' | 'image' | 'audio', id: string): Promise<void> {
    if (!SAFE_SYNC_FILE_ID.test(id)) throw new Error('Invalid asset identifier.');
    await this.ensureBaseDir();
    await Promise.all((await this.getBinaryReadDirectories(kind)).flatMap(dir => [
      fsPromises.rm(path.join(dir, `${id}.bin`), { force: true }),
      fsPromises.rm(path.join(dir, `${id}.meta.json`), { force: true }),
    ]));
  }

  /** Background-priority atomic binary write used by off-thread Cloud Sync downloads. */
  async writeBinaryAssetBackground(
    kind: 'pdf' | 'image' | 'audio',
    id: string,
    fileName: string,
    mimeType: string,
    bytes: Uint8Array,
    createdAt: number,
  ): Promise<void> {
    if (!SAFE_SYNC_FILE_ID.test(id)) throw new Error('Invalid asset identifier.');
    await this.ensureBaseDir();
    await this.assertStorageRootAvailable();
    const dir = kind === 'pdf' ? this.getPdfStoreDir() : kind === 'audio' ? this.getAudioStoreDir() : this.getImageStoreDir();
    await fsPromises.mkdir(dir, { recursive: true });
    await writeQueue.enqueue(path.join(dir, `${id}.bin`), bytes, 'background');
    await writeQueue.enqueue(
      path.join(dir, `${id}.meta.json`),
      JSON.stringify({ id, fileName, mimeType, createdAt: Number.isFinite(createdAt) ? createdAt : Date.now() }),
      'background',
    );
  }

  /** Resolves read-only directory context for the isolated Cloud Sync worker. */
  async getSyncWorkerWorkspaceContext(workspaceId: string): Promise<{
    workspaceId: string;
    workspaceDir: string | null;
    isDeletedWorkspace: boolean;
    workspaceSnapshotForDeleted: any | null;
    assetReadDirs: { pdf: string[]; image: string[]; audio: string[] };
  }> {
    if (!SAFE_SYNC_FILE_ID.test(workspaceId)) throw new Error('Invalid workspace identifier.');
    await this.ensureBaseDir();
    const [pdfDirs, imageDirs, audioDirs] = await Promise.all([
      this.getBinaryReadDirectories('pdf'),
      this.getBinaryReadDirectories('image'),
      this.getBinaryReadDirectories('audio'),
    ]);
    const assetReadDirs = { pdf: pdfDirs, image: imageDirs, audio: audioDirs };
    const workspaceDir = await this.findWorkspaceDirByCanonicalId(workspaceId);
    if (workspaceDir) {
      const ws = await this.readWorkspaceJson(workspaceDir);
      if (ws.deletedAt) {
        return {
          workspaceId,
          workspaceDir: null,
          isDeletedWorkspace: true,
          workspaceSnapshotForDeleted: ws,
          assetReadDirs,
        };
      }
      return {
        workspaceId,
        workspaceDir,
        isDeletedWorkspace: false,
        workspaceSnapshotForDeleted: null,
        assetReadDirs,
      };
    }
    const discovered = await this.discoverWorkspaces();
    const match = discovered.find((entry) => entry.workspace?.id === workspaceId);
    if (!match) {
      return {
        workspaceId,
        workspaceDir: null,
        isDeletedWorkspace: false,
        workspaceSnapshotForDeleted: null,
        assetReadDirs,
      };
    }
    if (match.workspace.deletedAt) {
      return {
        workspaceId,
        workspaceDir: null,
        isDeletedWorkspace: true,
        workspaceSnapshotForDeleted: match.workspace,
        assetReadDirs,
      };
    }
    return {
      workspaceId,
      workspaceDir: match.workspaceDir,
      isDeletedWorkspace: false,
      workspaceSnapshotForDeleted: null,
      assetReadDirs,
    };
  }

  private getPanvasDir(workspaceDir: string) {
    return path.join(workspaceDir, '.panvas');
  }

  private getWorkspaceJsonPath(workspaceDir: string) {
    return path.join(this.getPanvasDir(workspaceDir), 'workspace.json');
  }

  private getWorkspaceRecoveryPath(workspaceDir: string) {
    return path.join(this.getPanvasDir(workspaceDir), 'recovery', 'workspace.last-good.json');
  }

  /** Read-only exact-ID recovery discovery for an absent workspace root. */
  async getRecoveryWorkspaceRoot(workspaceId: string): Promise<Record<string, unknown> | null> {
    if (!SAFE_SYNC_FILE_ID.test(workspaceId)) throw new Error('Invalid workspace identifier.');
    await this.loadStorageRoot();
    const candidateFiles = new Set<string>();
    const registered = this.workspaceRegistry.get(workspaceId) ?? this.persistedWorkspaceLocations.get(workspaceId);
    if (registered) {
      candidateFiles.add(this.getWorkspaceRecoveryPath(registered));
      candidateFiles.add(this.getWorkspaceJsonPath(registered));
    }
    const recoveryRoots = new Set([
      path.join(path.dirname(this.baseDir), 'Panvas Recovery Backups'),
      path.join(path.dirname(this.defaultBaseDir), 'Panvas Recovery Backups'),
    ]);
    let visited = 0;
    const visit = async (dir: string, depth: number): Promise<void> => {
      if (depth > MAX_RECOVERY_DEPTH || visited >= MAX_RECOVERY_ENTRIES) return;
      const entries = await fsPromises.readdir(dir, { withFileTypes: true }).catch(() => [] as import('fs').Dirent[]);
      for (const entry of entries) {
        if (visited >= MAX_RECOVERY_ENTRIES) break;
        visited += 1;
        const filePath = path.join(dir, entry.name);
        if (entry.isDirectory()) await visit(filePath, depth + 1);
        else if (entry.isFile() && (entry.name === 'workspace.json' || entry.name === 'workspace.last-good.json')) candidateFiles.add(filePath);
      }
    };
    for (const root of recoveryRoots) await visit(root, 0);
    const matches: Array<{ value: Record<string, unknown>; mtime: number }> = [];
    for (const filePath of candidateFiles) {
      try {
        const stat = await fsPromises.stat(filePath);
        if (!stat.isFile() || stat.size > 2 * 1024 * 1024) continue;
        const value = this.parseWorkspaceJson(await fsPromises.readFile(filePath, 'utf8')) as Record<string, unknown>;
        if (value.id !== workspaceId || typeof value.name !== 'string' || value.deletedAt) continue;
        if (value.userId !== undefined && value.userId !== null && typeof value.userId !== 'string') continue;
        const collections = ['folders', 'canvasFiles', 'notebooks', 'notebookSections', 'notebookPages'] as const;
        if (collections.some(key => !Array.isArray(value[key]) || value[key].length > MAX_STARTUP_ITEMS
          || value[key].some((item: unknown) => !item || typeof item !== 'object' || Array.isArray(item)
            || typeof (item as { id?: unknown }).id !== 'string' || !SAFE_SYNC_FILE_ID.test((item as { id: string }).id)))) continue;
        matches.push({ value, mtime: stat.mtimeMs });
      } catch { /* unrelated or corrupt recovery files are ignored */ }
    }
    matches.sort((left, right) => right.mtime - left.mtime);
    return matches[0]?.value ?? null;
  }

  private normalizeWorkspaceObject(ws: any) {
    if (!ws || typeof ws !== 'object' || Array.isArray(ws) || typeof ws.id !== 'string') {
      throw new Error('Workspace metadata is not a valid object.');
    }
    ws.folders = Array.isArray(ws.folders) ? ws.folders : [];
    ws.canvasFiles = Array.isArray(ws.canvasFiles) ? ws.canvasFiles : [];
    ws.notebooks = Array.isArray(ws.notebooks) ? ws.notebooks : [];
    ws.notebookSections = Array.isArray(ws.notebookSections) ? ws.notebookSections : [];
    ws.notebookPages = Array.isArray(ws.notebookPages) ? ws.notebookPages : [];
    return ws;
  }

  private parseWorkspaceJson(content: string) {
    return this.normalizeWorkspaceObject(JSON.parse(content));
  }

  private async readTextWithLockRetry(filePath: string): Promise<string> {
    let delay = 40;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        return await fsPromises.readFile(filePath, 'utf8');
      } catch (error: any) {
        if (attempt < 3 && typeof error?.code === 'string' && TRANSIENT_LOCK_CODES.has(error.code)) {
          await new Promise(resolve => setTimeout(resolve, delay));
          delay *= 2;
          continue;
        }
        throw error;
      }
    }
    return fsPromises.readFile(filePath, 'utf8');
  }

  async readWorkspaceJson(workspaceDir: string) {
    const workspacePath = this.getWorkspaceJsonPath(workspaceDir);
    try {
      const parsed = this.parseWorkspaceJson(await this.readTextWithLockRetry(workspacePath));
      this.updatePageIndexCache(workspaceDir, parsed);
      return parsed;
    } catch (primaryError: any) {
      const errCode = typeof primaryError?.code === 'string' ? primaryError.code : '';
      const isTransientLock = TRANSIENT_LOCK_CODES.has(errCode);
      const isMissingOrCorrupt = errCode === 'ENOENT'
        || primaryError instanceof SyntaxError
        || (primaryError instanceof Error && primaryError.message.includes('Workspace metadata is not a valid object'));
      try {
        const recoveryContent = await this.readTextWithLockRetry(this.getWorkspaceRecoveryPath(workspaceDir));
        const recovered = this.parseWorkspaceJson(recoveryContent);
        this.updatePageIndexCache(workspaceDir, recovered);
        // Never overwrite workspace.json on a transient OneDrive/AV file lock;
        // only repair workspace.json when it is genuinely missing or corrupt.
        if (isMissingOrCorrupt && !isTransientLock) {
          await writeQueue.enqueue(workspacePath, JSON.stringify(recovered, null, 2));
          console.warn('[WorkspaceService] Restored corrupt workspace metadata from last-good recovery.');
        }
        return recovered;
      } catch (recoveryError) {
        const primaryMessage = primaryError instanceof Error ? primaryError.message : String(primaryError);
        const recoveryMessage = recoveryError instanceof Error ? recoveryError.message : String(recoveryError);
        throw new Error(`Workspace metadata and recovery copy are unreadable: ${workspaceDir} (primary: ${primaryMessage}; recovery: ${recoveryMessage})`);
      }
    }
  }

  async writeWorkspaceJson(workspaceDir: string, data: any, priority: 'foreground' | 'background' = 'foreground') {
    const filePath = this.getWorkspaceJsonPath(workspaceDir);
    const normalized = this.normalizeWorkspaceObject(data);
    const serialized = JSON.stringify(normalized, null, 2);
    await writeQueue.enqueue(filePath, serialized, priority);
    this.updatePageIndexCache(workspaceDir, normalized);
    // Refresh the recovery mirror at background priority so it never doubles
    // foreground fsync latency while keeping last-good recovery durable.
    void writeQueue.enqueue(this.getWorkspaceRecoveryPath(workspaceDir), serialized, 'background').catch((error) => {
      console.warn('[WorkspaceService] Could not refresh last-good recovery.', error instanceof Error ? error.name : 'UnknownError');
    });
  }

  async ensureBaseDir() {
    if (this.ensuredBaseDirPath === this.baseDir && !this.storageRootUnavailable) return;
    await this.loadStorageRoot();
    if (this.storageRootUnavailable) return;
    await fsPromises.mkdir(this.baseDir, { recursive: true });
    this.ensuredBaseDirPath = this.baseDir;
  }

  /**
   * Explicitly reset this Electron device without touching Google Drive or
   * OAuth settings. A dated recovery snapshot is created before local roots
   * and global binary stores are removed. Only directories discovered through
   * a valid workspace.json are eligible; the Panvas root itself is never
   * removed.
   */
  async resetLocalData(): Promise<{ workspaceIds: string[]; recoveryPath: string | null }> {
    await this.ensureBaseDir();
    await writeQueue.flush();
    const entries = (await this.discoverWorkspaces()).filter(entry => (
      SAFE_SYNC_FILE_ID.test(String(entry.workspace.id))
      && path.resolve(entry.workspaceDir) !== path.resolve(this.baseDir)
    ));
    const workspaceIds = [...new Set(entries.map(entry => String(entry.workspace.id)))];
    const recoveryPath = entries.length > 0
      ? path.join(path.dirname(this.baseDir), 'Panvas Recovery Backups', `device-reset-${Date.now()}`)
      : null;
    if (recoveryPath) {
      await fsPromises.mkdir(path.join(recoveryPath, 'workspaces'), { recursive: true });
      for (const entry of entries) {
        await fsPromises.cp(entry.workspaceDir, path.join(recoveryPath, 'workspaces', entry.workspace.id), { recursive: true, errorOnExist: false });
      }
      // Binary stores are device-local and may be referenced by canvas
      // payloads. Snapshot them alongside the workspace roots before removal.
      for (const directory of [this.getPdfStoreDir(), this.getImageStoreDir(), this.getAudioStoreDir()]) {
        if (await fsPromises.stat(directory).then(stat => stat.isDirectory()).catch(() => false)) {
          await fsPromises.cp(directory, path.join(recoveryPath, path.basename(directory)), { recursive: true, errorOnExist: false });
        }
      }
    }
    for (const entry of entries) await fsPromises.rm(entry.workspaceDir, { recursive: true, force: true });
    for (const directory of [this.getPdfStoreDir(), this.getImageStoreDir(), this.getAudioStoreDir()]) {
      await fsPromises.rm(directory, { recursive: true, force: true });
    }
    const settings = await this.readGlobalSettings();
    await this.writeGlobalSettings({ ...settings, workspaceLocations: {} });
    this.workspaceRegistry.clear();
    this.persistedWorkspaceLocations.clear();
    this.pageIndexCache.clear();
    this.workspaceDiscoveryComplete = false;
    this.ensuredBaseDirPath = null;
    this.remoteApplyTails.clear();
    return { workspaceIds, recoveryPath };
  }

  private async readOptionalJson(filePath: string): Promise<unknown | null> {
    try {
      return JSON.parse(await fsPromises.readFile(filePath, 'utf8'));
    } catch (error: any) {
      if (error?.code === 'ENOENT') return null;
      throw new Error(`Backup payload is unreadable: ${filePath}`);
    }
  }

  async exportWorkspaceBackup(workspaceId: string): Promise<WorkspaceBackup> {
    const { buildWorkspaceBackup, serializeWorkspaceBackup } = await import('../../src/services/backup/backupService.js');
    const { collectBackupAssets } = await import('../../src/services/backup/backupAssets.js');
    await writeQueue.flush();
    const workspaceDir = this.getWorkspaceDirById(workspaceId);
    const metadata = await this.readWorkspaceJson(workspaceDir);
    const pages = metadata.notebookPages ?? [];
    const pagePayloads: Record<string, { drawing: unknown; content: unknown }> = {};
    for (const page of pages) {
      if (!SAFE_SYNC_FILE_ID.test(String(page.id)) || !SAFE_SYNC_FILE_ID.test(String(page.notebookId))) {
        throw new Error('Workspace metadata contains invalid page identifiers.');
      }
      const pagesDir = path.join(workspaceDir, 'Notebooks', page.notebookId, 'pages');
      pagePayloads[page.id] = {
        content: await this.readOptionalJson(path.join(pagesDir, `${page.id}.content.json`)),
        drawing: await this.readOptionalJson(path.join(pagesDir, `${page.id}.drawing.json`)),
      };
    }
    const canvasPayloads: Record<string, CanvasData> = {};
    for (const canvas of metadata.canvasFiles ?? []) {
      if (!SAFE_SYNC_FILE_ID.test(String(canvas.id))) throw new Error('Workspace metadata contains invalid canvas identifiers.');
      const payload = await this.readOptionalJson(path.join(workspaceDir, 'Canvas', `${canvas.id}.json`));
      canvasPayloads[canvas.id] = (payload && typeof payload === 'object' ? payload : {
        canvasFileId: canvas.id, elements: [], appState: {}, files: {}, customBlocks: [], version: 1, updatedAt: canvas.updatedAt, userId: canvas.userId ?? null,
      }) as CanvasData;
    }
    const annotationPayloads: Record<string, BackupAnnotationPayload> = {};
    for (const record of await this.listPageDrawingRecords(workspaceId, true, true)) {
      const annotation = parsePdfAnnotationStorageId(record.id);
      if (!annotation) continue;
      const pagesDir = path.join(workspaceDir, 'Notebooks', record.notebookId, 'pages');
      annotationPayloads[record.id] = { ...annotation,
        drawing: await this.readOptionalJson(path.join(pagesDir, `${record.id}.drawing.json`)),
        content: await this.readOptionalJson(path.join(pagesDir, `${record.id}.content.json`)) };
    }
    const source = {
      workspace: metadata,
      folders: metadata.folders ?? [],
      notebooks: metadata.notebooks ?? [],
      sections: metadata.notebookSections ?? [],
      pages,
      canvases: metadata.canvasFiles ?? [],
      pagePayloads,
      canvasPayloads,
      annotationPayloads,
    };
    const assets = await collectBackupAssets(source, async reference => {
      return this.readBinaryAsset(reference.kind, reference.id);
    });
    const backup = buildWorkspaceBackup({ ...source, assets });
    serializeWorkspaceBackup(backup);
    return backup;
  }

  async importWorkspaceBackup(input: unknown): Promise<BackupImportResult> {
    const { validateWorkspaceBackup, serializeWorkspaceBackup, remapWorkspaceBackup } = await import('../../src/services/backup/backupService.js');
    const { verifyBackupAssets } = await import('../../src/services/backup/backupAssets.js');
    const backup = validateWorkspaceBackup(input);
    serializeWorkspaceBackup(backup);
    const verified = await verifyBackupAssets(backup);
    await this.ensureBaseDir();
    await this.assertStorageRootAvailable();
    const baseRoot = path.resolve(this.baseDir);
    const baseName = backup.header.workspaceName.trim().slice(0, 140);
    let workspaceName = `${baseName} (Restored)`;
    let suffix = 2;
    while (true) {
      try {
        await fsPromises.access(path.join(baseRoot, workspaceName));
        workspaceName = `${baseName} (Restored ${suffix++})`;
      } catch {
        break;
      }
    }
    const restored = remapWorkspaceBackup(backup, { idFactory: prefix => generateId(prefix), workspaceName, userId: null, now: Date.now() });
    const workspaceDir = path.join(baseRoot, workspaceName);
    const stagingDir = path.join(baseRoot, `.restore-${restored.workspace.id}`);
    const requireOwnedPath = (target: string) => {
      if (!path.resolve(target).startsWith(baseRoot + path.sep)) throw new Error('Restore target is outside its storage root.');
      return target;
    };
    requireOwnedPath(workspaceDir); requireOwnedPath(stagingDir);
    const createdFiles: string[] = [];
    let ownsStaging = false, ownsWorkspace = false, published = false;
    const bytesByHash = new Map(Object.entries(backup.assets ?? {}).map(([id, asset]) => [asset.sha256, verified.bytes.get(id)!]));
    try {
    await fsPromises.mkdir(stagingDir); ownsStaging = true;
    await fsPromises.mkdir(path.join(stagingDir, 'Notebooks'));
    await fsPromises.mkdir(path.join(stagingDir, 'Canvas'));
    const metadata = {
      ...restored.workspace,
      name: workspaceName,
      version: 1,
      folders: restored.folders,
      canvasFiles: restored.canvases,
      notebooks: restored.notebooks,
      notebookSections: restored.sections,
      notebookPages: restored.pages,
    };
    for (const page of restored.pages) {
      const pagesDir = path.join(stagingDir, 'Notebooks', page.notebookId, 'pages');
      await fsPromises.mkdir(pagesDir, { recursive: true });
      const payload = restored.pagePayloads[page.id];
      if (payload.content !== null && payload.content !== undefined) await writeQueue.enqueue(path.join(pagesDir, `${page.id}.content.json`), JSON.stringify(payload.content, null, 2), 'background');
      if (payload.drawing !== null && payload.drawing !== undefined) await writeQueue.enqueue(path.join(pagesDir, `${page.id}.drawing.json`), JSON.stringify(payload.drawing, null, 2), 'background');
    }
    for (const canvas of restored.canvases) {
      await writeQueue.enqueue(path.join(stagingDir, 'Canvas', `${canvas.id}.json`), JSON.stringify(restored.canvasPayloads[canvas.id], null, 2), 'background');
    }
    for (const [id, annotation] of Object.entries(restored.annotationPayloads ?? {})) {
      const owner = restored.pages.find(page => page.id === annotation.ownerPageId)!;
      const pagesDir = path.join(stagingDir, 'Notebooks', owner.notebookId, 'pages');
      if (annotation.drawing !== null) await writeQueue.enqueue(path.join(pagesDir, `${id}.drawing.json`), JSON.stringify(annotation.drawing), 'background');
      if (annotation.content !== null) await writeQueue.enqueue(path.join(pagesDir, `${id}.content.json`), JSON.stringify(annotation.content), 'background');
    }
    for (const asset of Object.values(restored.assets ?? {})) {
      const directory = path.join(baseRoot, 'Assets', `${asset.kind}-store`);
      await fsPromises.mkdir(directory, { recursive: true });
      const binary = requireOwnedPath(path.join(directory, `${asset.id}.bin`));
      const meta = requireOwnedPath(path.join(directory, `${asset.id}.meta.json`));
      // Reserve with wx: rollback may remove only files created by this restore.
      for (const target of [binary, meta]) { const handle = await fsPromises.open(target, 'wx'); createdFiles.push(target); await handle.close(); }
      await writeQueue.enqueue(binary, bytesByHash.get(asset.sha256)!, 'background');
      if (await sha256Bytes(await fsPromises.readFile(binary)) !== asset.sha256) throw new Error('Restored asset failed its on-disk integrity check.');
      await writeQueue.enqueue(meta, JSON.stringify({ id: asset.id, ownerId: asset.ownerId, fileName: asset.fileName, mimeType: asset.mimeType, createdAt: asset.createdAt }), 'background');
    }
    if (path.resolve(this.baseDir) !== baseRoot) throw new Error('Storage root changed during restore. Retry the import.');
    await fsPromises.mkdir(workspaceDir); ownsWorkspace = true;
    await fsPromises.rename(path.join(stagingDir, 'Notebooks'), path.join(workspaceDir, 'Notebooks'));
    await fsPromises.rename(path.join(stagingDir, 'Canvas'), path.join(workspaceDir, 'Canvas'));
    await fsPromises.mkdir(path.join(workspaceDir, '.panvas', 'recovery'), { recursive: true });
    // workspace.json is the publication point. No discoverable partial workspace.
    await this.writeWorkspaceJson(workspaceDir, metadata);
    published = true;
    this.registerWorkspace(restored.workspace.id, workspaceDir);
    await this.rememberWorkspaceLocation(restored.workspace.id, workspaceDir);
    return { workspaceId: restored.workspace.id, workspaceName, ...(verified.warnings.length ? { warnings: verified.warnings } : {}) };
    } finally {
      if (!published) {
        for (const file of createdFiles) await fsPromises.unlink(requireOwnedPath(file)).catch(error => { if (error?.code !== 'ENOENT') console.warn('[backup] Restore cleanup failed.', error); });
        if (ownsWorkspace) await fsPromises.rm(requireOwnedPath(workspaceDir), { recursive: true, force: true });
      }
      if (ownsStaging) await fsPromises.rm(requireOwnedPath(stagingDir), { recursive: true, force: true }).catch(error => console.warn('[backup] Restore staging cleanup failed.', error));
    }
  }

  /** Enumerates persisted drawing identities without exposing their contents. */
  async listPageDrawingRecords(workspaceId: string, includeContent = false, includeDeleted = false): Promise<Array<{ id: string; notebookId: string; ownerPageId: string }>> {
    const workspaceDir = this.getWorkspaceDirById(workspaceId);
    const metadata = await this.readWorkspaceJson(workspaceDir);
    const activePages = (metadata.notebookPages ?? []).filter((page: any) => (includeDeleted || !page.deletedAt) && SAFE_SYNC_FILE_ID.test(String(page.id)) && SAFE_SYNC_FILE_ID.test(String(page.notebookId)));
    const pagesById = new Map<string, any>(activePages.map((page: any) => [String(page.id), page]));
    const records: Array<{ id: string; notebookId: string; ownerPageId: string }> = [];
    const seen = new Set<string>();

    for (const notebookId of [...new Set<string>(activePages.map((page: any) => String(page.notebookId)))]) {
      const pagesDir = path.join(workspaceDir, 'Notebooks', notebookId, 'pages');
      let entries: import('fs').Dirent[];
      try { entries = await fsPromises.readdir(pagesDir, { withFileTypes: true }); }
      catch (error: any) { if (error?.code === 'ENOENT') continue; throw error; }
      for (const entry of entries) {
        const suffix = entry.name.endsWith('.drawing.json') ? '.drawing.json' : includeContent && entry.name.endsWith('.content.json') ? '.content.json' : null;
        if (!entry.isFile() || !suffix) continue;
        const id = entry.name.slice(0, -suffix.length);
        if (!SAFE_SYNC_FILE_ID.test(id)) continue;
        const annotation = parsePdfAnnotationStorageId(id);
        const ownerPageId = annotation?.ownerPageId ?? id;
        const owner = pagesById.get(ownerPageId) as any;
        if (!owner || owner.notebookId !== notebookId || (annotation && owner.type !== 'pdf')) continue;
        if (!seen.has(id)) records.push({ id, notebookId, ownerPageId });
        seen.add(id);
      }
    }
    return records.sort((a, b) => a.id.localeCompare(b.id));
  }

  /** Fast read-only stat summary for sync change detection (reads zero file payloads). */
  async getWorkspaceEntityStats(workspaceId: string): Promise<Record<string, { mtimeMs: number; size: number }>> {
    const workspaceDir = this.getWorkspaceDirById(workspaceId);
    const metadata = await this.readWorkspaceJson(workspaceDir);
    const stats: Record<string, { mtimeMs: number; size: number }> = {};
    const statFile = async (key: string, filePath: string) => {
      try {
        const s = await fsPromises.stat(filePath);
        if (s.isFile()) stats[key] = { mtimeMs: s.mtimeMs, size: s.size };
      } catch {
        // File absent
      }
    };
    for (const page of metadata.notebookPages ?? []) {
      const id = String(page.id ?? '');
      const notebookId = String(page.notebookId ?? '');
      if (page.deletedAt || !SAFE_SYNC_FILE_ID.test(id) || !SAFE_SYNC_FILE_ID.test(notebookId)) continue;
      const pagesDir = path.join(workspaceDir, 'Notebooks', notebookId, 'pages');
      await statFile(`pageContent:${id}`, path.join(pagesDir, `${id}.content.json`));
      await statFile(`pageDrawing:${id}`, path.join(pagesDir, `${id}.drawing.json`));
    }
    for (const record of await this.listPageDrawingRecords(workspaceId, false, false)) {
      if (record.id === record.ownerPageId) continue;
      const filePath = path.join(workspaceDir, 'Notebooks', record.notebookId, 'pages', `${record.id}.drawing.json`);
      await statFile(`pageDrawing:${record.id}`, filePath);
    }
    for (const canvas of metadata.canvasFiles ?? []) {
      const id = String(canvas.id ?? '');
      if (canvas.deletedAt || !SAFE_SYNC_FILE_ID.test(id)) continue;
      await statFile(`canvasScene:${id}`, path.join(workspaceDir, 'Canvas', `${id}.json`));
    }
    return stats;
  }

  async statBinaryAssets(
    refs: Array<{ kind: 'pdf' | 'image' | 'audio'; id: string }>,
  ): Promise<Record<string, { mtimeMs: number; size: number }>> {
    const out: Record<string, { mtimeMs: number; size: number }> = {};
    const dirCache = new Map<'pdf' | 'image' | 'audio', string[]>();
    for (const ref of refs) {
      if (!['pdf', 'image', 'audio'].includes(ref.kind) || !SAFE_SYNC_FILE_ID.test(ref.id)) continue;
      let dirs = dirCache.get(ref.kind);
      if (!dirs) {
        dirs = await this.getBinaryReadDirectories(ref.kind);
        dirCache.set(ref.kind, dirs);
      }
      for (const directory of dirs) {
        try {
          const [metaStat, binStat] = await Promise.all([
            fsPromises.stat(path.join(directory, `${ref.id}.meta.json`)),
            fsPromises.stat(path.join(directory, `${ref.id}.bin`)),
          ]);
          if (metaStat.isFile() && binStat.isFile()) {
            out[`asset:${ref.id}`] = { mtimeMs: Math.max(metaStat.mtimeMs, binStat.mtimeMs), size: binStat.size };
            break;
          }
        } catch {
          // Try next storage directory
        }
      }
    }
    return out;
  }

  /** Applies a validated cloud record while preserving its stable Panvas ID. */
  async applyRemoteRecord(workspaceId: string, kind: SyncEntityKind, id: string, payload: any, tombstone: boolean, parentId?: string | null): Promise<void> {
    const previous = this.remoteApplyTails.get(workspaceId) ?? Promise.resolve();
    const current = previous
      .catch(() => undefined)
      .then(() => this.applyRemoteRecordUnlocked(workspaceId, kind, id, payload, tombstone, parentId));
    this.remoteApplyTails.set(workspaceId, current);
    try {
      await current;
    } finally {
      if (this.remoteApplyTails.get(workspaceId) === current) this.remoteApplyTails.delete(workspaceId);
    }
  }

  /** Apply one dependency-ordered workspace batch with filesystem rollback. */
  async applyRemoteRecords(workspaceId: string, records: NativeRemoteRecord[]): Promise<void> {
    const previous = this.remoteApplyTails.get(workspaceId) ?? Promise.resolve();
    const current = previous
      .catch(() => undefined)
      .then(() => this.applyRemoteRecordsUnlocked(workspaceId, records));
    this.remoteApplyTails.set(workspaceId, current);
    try { await current; }
    finally { if (this.remoteApplyTails.get(workspaceId) === current) this.remoteApplyTails.delete(workspaceId); }
  }

  private async createDiskRollbackSnapshot(workspaceDir: string): Promise<string> {
    const backupDir = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'panvas-sync-rb-'));
    await fsPromises.cp(workspaceDir, backupDir, { recursive: true });
    return backupDir;
  }

  private async restoreDiskRollbackSnapshot(workspaceDir: string, backupDir: string): Promise<void> {
    await fsPromises.rm(workspaceDir, { recursive: true, force: true });
    await fsPromises.mkdir(workspaceDir, { recursive: true });
    await fsPromises.cp(backupDir, workspaceDir, { recursive: true });
    this.invalidateWorkspaceCache(workspaceDir);
  }

  private async applyRemoteRecordsUnlocked(workspaceId: string, records: NativeRemoteRecord[]): Promise<void> {
    let workspaceDir = await this.findWorkspaceDirByCanonicalId(workspaceId) ?? undefined;
    const ordered = prepareRemoteWorkspaceRecords(workspaceId, records, Boolean(workspaceDir));
    const existed = Boolean(workspaceDir && await fsPromises.stat(workspaceDir).then(stat => stat.isDirectory()).catch(() => false));
    const rollbackDir = existed ? await this.createDiskRollbackSnapshot(workspaceDir!) : null;
    // Batch structural metadata mutations in memory so pulling a 200-page
    // workspace writes workspace.json ONCE instead of 200 atomic rewrites.
    const batchState: { workspaceDir?: string; metadata?: any; dirty: boolean } = { workspaceDir, dirty: false };
    const flushBatchMetadata = async () => {
      if (batchState.dirty && batchState.workspaceDir && batchState.metadata) {
        await this.writeWorkspaceJson(batchState.workspaceDir, batchState.metadata, 'background');
        batchState.dirty = false;
      }
    };
    try {
      for (const record of ordered) {
        try {
          await this.applyRemoteRecordUnlocked(workspaceId, record.kind, record.id, record.payload, record.tombstone, record.parentId, batchState);
        } catch (error) {
          throw new NativeRemoteRecordApplyError(error, record);
        }
      }
      await flushBatchMetadata();
    } catch (error) {
      const currentDir = batchState.workspaceDir ?? workspaceDir ?? this.workspaceRegistry.get(workspaceId);
      if (rollbackDir && currentDir) await this.restoreDiskRollbackSnapshot(currentDir, rollbackDir);
      else if (!existed && currentDir) {
        await fsPromises.rm(currentDir, { recursive: true, force: true });
        this.invalidateWorkspaceCache(currentDir);
        this.workspaceRegistry.delete(workspaceId);
        this.persistedWorkspaceLocations.delete(workspaceId);
      }
      throw error;
    } finally {
      if (rollbackDir) {
        await fsPromises.rm(rollbackDir, { recursive: true, force: true }).catch(() => undefined);
      }
    }
  }

  private async applyRemoteRecordUnlocked(
    workspaceId: string,
    kind: SyncEntityKind,
    id: string,
    payload: any,
    tombstone: boolean,
    parentId?: string | null,
    batchState?: { workspaceDir?: string; metadata?: any; dirty: boolean },
  ): Promise<void> {
    const readMetadata = async (dir: string) => {
      if (batchState && batchState.workspaceDir === dir && batchState.metadata) return batchState.metadata;
      const loaded = await this.readWorkspaceJson(dir);
      if (batchState) { batchState.workspaceDir = dir; batchState.metadata = loaded; }
      return loaded;
    };
    const saveMetadata = async (dir: string, next: any) => {
      if (batchState) {
        batchState.workspaceDir = dir;
        batchState.metadata = next;
        batchState.dirty = true;
        return;
      }
      await this.writeWorkspaceJson(dir, next, 'background');
    };
    let workspaceDir: string;
    try {
      workspaceDir = this.getWorkspaceDirById(workspaceId);
    } catch {
      await this.findWorkspaceDirByCanonicalId(workspaceId);
      try { workspaceDir = this.getWorkspaceDirById(workspaceId); }
      catch {
        // A tombstone against an entity that is already absent is idempotent.
        // Do not invent a workspace root just so reconstruction can delete a
        // child that this device never had.
        if (tombstone) return;
        if (kind !== 'workspace' || tombstone) throw new Error('Remote workspace root record is missing for local reconstruction.');
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('Remote workspace root payload is invalid.');
        if (payload.id !== workspaceId) throw new Error('Remote workspace root identity does not match the manifest workspace.');
        await this.assertStorageRootAvailable();
        const safeBase = String(payload.name || workspaceId).replace(/[\\/:*?"<>|\u0000-\u001F]/g, ' ').trim().slice(0, 120) || workspaceId;
        let directoryName = safeBase;
        let suffix = 2;
        while (true) {
          const candidate = this.getWorkspaceDirByName(directoryName);
          try { await fsPromises.access(candidate); directoryName = `${safeBase} (Cloud ${suffix++})`; } catch { workspaceDir = candidate; break; }
        }
        await Promise.all([
          fsPromises.mkdir(path.join(workspaceDir!, '.panvas', 'recovery'), { recursive: true }),
          fsPromises.mkdir(path.join(workspaceDir!, 'Notebooks'), { recursive: true }),
          fsPromises.mkdir(path.join(workspaceDir!, 'Canvas'), { recursive: true }),
        ]);
        this.registerWorkspace(workspaceId, workspaceDir!);
        await this.rememberWorkspaceLocation(workspaceId, workspaceDir!);
        // The root is committed before descendants, so its canonical
        // relationship arrays are safe to retain. Descendant records then
        // reconcile those arrays in the same serialized transaction instead
        // of forcing a second metadata shape (which made recovery roots hash
        // differently on the next sync).
        const rootPayload = { ...payload, id: workspaceId };
        await this.writeWorkspaceJson(workspaceDir!, rootPayload);
        if (batchState) { batchState.workspaceDir = workspaceDir!; batchState.metadata = rootPayload; batchState.dirty = false; }
      }
    }

    // Tombstones are idempotent. They must not require a live parent: a
    // parent may have been deleted first on another device, and asking for it
    // here used to turn a valid deletion into a local-record-apply failure.
    if (tombstone && (kind === 'pageContent' || kind === 'pageDrawing')) {
      const metadata = await readMetadata(workspaceDir!);
      const pageId = parsePdfAnnotationStorageId(id)?.ownerPageId ?? id;
      const page = (metadata.notebookPages ?? []).find((item: any) => item.id === pageId);
      if (!page || !SAFE_SYNC_FILE_ID.test(String(page.notebookId))) return;
      const suffix = kind === 'pageContent' ? 'content' : 'drawing';
      await fsPromises.rm(path.join(workspaceDir!, 'Notebooks', page.notebookId, 'pages', `${id}.${suffix}.json`), { force: true });
      return;
    }
    if (tombstone && kind === 'canvasScene') {
      if (!SAFE_SYNC_FILE_ID.test(String(id))) return;
      await fsPromises.rm(path.join(workspaceDir!, 'Canvas', `${id}.json`), { force: true });
      return;
    }
    if (tombstone && kind === 'customBlock') {
      const metadata = await readMetadata(workspaceDir!);
      for (const canvas of metadata.canvasFiles ?? []) {
        if (!SAFE_SYNC_FILE_ID.test(String(canvas.id))) continue;
        const canvasPath = path.join(workspaceDir!, 'Canvas', `${canvas.id}.json`);
        try {
          const scene = JSON.parse(await fsPromises.readFile(canvasPath, 'utf8'));
          if (!Array.isArray(scene.customBlocks)) continue;
          const next = scene.customBlocks.filter((item: any) => item?.id !== id);
          if (next.length !== scene.customBlocks.length) {
            scene.customBlocks = next;
            await writeQueue.enqueue(canvasPath, JSON.stringify(scene, null, 2), 'background');
            return;
          }
        } catch (error: any) { if (error?.code !== 'ENOENT') throw error; }
      }
      return;
    }
    if (kind === 'pageContent' || kind === 'pageDrawing') {
      if (!SAFE_SYNC_FILE_ID.test(String(id))) throw new Error('Remote page payload has an invalid page identifier.');
      const metadata = await readMetadata(workspaceDir!);
      const annotation = kind === 'pageDrawing' ? parsePdfAnnotationStorageId(id) : null;
      const ownerPageId = annotation?.ownerPageId ?? id;
      const page = (metadata.notebookPages ?? []).find((item: any) => item.id === ownerPageId);
      if (!page || !SAFE_SYNC_FILE_ID.test(String(page.id)) || !SAFE_SYNC_FILE_ID.test(String(page.notebookId)) || (annotation && page.type !== 'pdf')) {
        throw new Error('Remote page payload has no canonical page metadata.');
      }
      const pagesDir = path.join(workspaceDir!, 'Notebooks', page.notebookId, 'pages');
      await fsPromises.mkdir(pagesDir, { recursive: true });
      const suffix = kind === 'pageContent' ? 'content' : 'drawing';
      await writeQueue.enqueue(path.join(pagesDir, `${id}.${suffix}.json`), JSON.stringify(payload?.data ?? payload, null, 2), 'background');
      return;
    }
    if (kind === 'canvasScene') {
      if (!SAFE_SYNC_FILE_ID.test(String(id))) throw new Error('Remote canvas scene has an invalid canvas identifier.');
      await fsPromises.mkdir(path.join(workspaceDir!, 'Canvas'), { recursive: true });
      const scene = payload && typeof payload === 'object' && !Array.isArray(payload)
        ? { ...payload, canvasFileId: payload.canvasFileId ?? payload.id ?? id }
        : null;
      if (!scene || scene.canvasFileId !== id) throw new Error('Remote canvas scene has an invalid canvas owner.');
      await writeQueue.enqueue(path.join(workspaceDir!, 'Canvas', `${id}.json`), JSON.stringify(scene, null, 2), 'background');
      return;
    }

    const metadata = await readMetadata(workspaceDir!);
    if (kind === 'workspace') {
      const nested = { folders: metadata.folders, canvasFiles: metadata.canvasFiles, notebooks: metadata.notebooks, notebookSections: metadata.notebookSections, notebookPages: metadata.notebookPages };
      await saveMetadata(workspaceDir!, { ...metadata, ...payload, ...nested, id: workspaceId, deletedAt: tombstone ? Date.now() : payload.deletedAt ?? null });
      return;
    }
    const collections: Partial<Record<SyncEntityKind, string>> = { folder: 'folders', notebook: 'notebooks', notebookSection: 'notebookSections', notebookPage: 'notebookPages', canvasFile: 'canvasFiles' };
    const collectionName = collections[kind];
    if (collectionName) {
      const sectionId = payload?.sectionId ?? parentId ?? payload?.notebookId;
      const section = typeof sectionId === 'string' ? (metadata.notebookSections ?? []).find((item: any) => item.id === sectionId) : undefined;
      const notebookId = payload?.notebookId ?? section?.notebookId;
      if (!tombstone && kind === 'notebookPage' && (!payload || typeof payload !== 'object' || Array.isArray(payload)
        || !SAFE_SYNC_FILE_ID.test(String(notebookId)) || !SAFE_SYNC_FILE_ID.test(String(sectionId)))) {
        throw new Error('Remote notebook page has invalid relationship identifiers.');
      }
      if (!tombstone && kind === 'notebookPage' && ((!section && sectionId !== notebookId) || (section && section.notebookId !== notebookId))) {
        throw new Error('Remote notebook page has an unavailable or mismatched section parent.');
      }
      const collection = Array.isArray(metadata[collectionName]) ? metadata[collectionName] : [];
      const index = collection.findIndex((item: any) => item.id === id);
      if (tombstone && index < 0) return;
      const value = tombstone ? { ...(index >= 0 ? collection[index] : payload ?? {}), id, deletedAt: Date.now() } : {
        ...payload,
        id,
        ...(kind === 'notebookPage' ? { notebookId, sectionId } : {}),
      };
      if (index >= 0) collection[index] = value; else collection.push(value);
      metadata[collectionName] = collection;
      await saveMetadata(workspaceDir!, metadata);
      return;
    }
    if (kind === 'customBlock') {
      const canvasId = payload?.canvasFileId ?? payload?.canvasId ?? parentId;
      if (typeof canvasId !== 'string' || !SAFE_SYNC_FILE_ID.test(canvasId)) throw new Error('Remote custom block has an invalid canvas owner.');
      const canvasPath = path.join(workspaceDir!, 'Canvas', `${canvasId}.json`);
      const scene = JSON.parse(await fsPromises.readFile(canvasPath, 'utf8'));
      scene.customBlocks = Array.isArray(scene.customBlocks) ? scene.customBlocks : [];
      const index = scene.customBlocks.findIndex((item: any) => item.id === id);
      if (tombstone) { if (index >= 0) scene.customBlocks.splice(index, 1); }
      else {
        const value = { ...payload, id: payload?.id ?? id, canvasFileId: canvasId };
        if (index >= 0) scene.customBlocks[index] = value; else scene.customBlocks.push(value);
      }
      await writeQueue.enqueue(canvasPath, JSON.stringify(scene, null, 2), 'background');
    }
  }
}

export const workspaceService = new WorkspaceService();
