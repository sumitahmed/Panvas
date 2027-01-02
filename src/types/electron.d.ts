import type { Workspace, Folder, CanvasFile } from '@/types/workspace';
import type { Notebook, NotebookPropertyBatchSnapshot, NotebookSection, NotebookPage, PagePropertySet } from '@/types/notebook';
import type { PanvasKnowledgeAPI } from '@/types/knowledge';
import type { BackupExportResult, BackupImportResult, WorkspaceBackup } from '@/services/backup/backupService';
import type { RecognitionOptions, RecognitionResult } from '@/services/recognition/types';
import type { Stroke } from '@/components/notebook/engine/drawingTypes';
import type { CanvasLibraryRecord } from '@/services/canvas/canvasLibraryModel';
import type { NativePdfPrintResult } from '@/services/pdf/nativePrintLifecycle';
import type { PanvasBootstrapSnapshot } from '@/types/bootstrap';

type CloudDriveResult<T> =
  | { success: true; value: T }
  | { success: false; errorCode: import('@/services/cloudsync/errors').CloudErrorCode; diagnostic: import('@/services/cloudsync/types').SafeCloudDiagnostic };

export interface PanvasAiSidecarInfo {
  baseUrl: string;
  token: string;
  mode: 'local';
  version: string;
  source: 'electron-sidecar';
}

export interface PanvasDomainAPI {
  appInfo: () => Promise<{ version: string; platform: string; electron: string; chromium: string }>;
  clipboard: {
    readText?: () => Promise<string>;
    writeText: (text: string) => Promise<void>;
    writeImage?: (pngBytes: Uint8Array | ArrayBuffer) => Promise<boolean>;
    readImage?: () => Promise<{ mimeType: string; data: ArrayBuffer } | null>;
    getFingerprint?: () => Promise<{
      imageSha256: string | null;
      imageByteLength: number;
      textSha256: string | null;
      htmlSha256: string | null;
      sequenceNumber: number | null;
    }>;
  };
  diag?: {
    recordStall: (payload: {
      durMs: number;
      surface: string;
      syncActive?: boolean;
      syncStage?: string;
      drawingActive?: boolean;
      recentPhases?: string[];
      canvasMB?: number;
      jsHeapMB?: number;
    }) => void;
  };
  bootstrap: {
    getSnapshot: () => Promise<PanvasBootstrapSnapshot>;
  };
  storage: {
    getOverview: (refresh?: boolean) => Promise<import('./storageOverview').StorageOverview>;
    getRoot: () => Promise<{ path: string; configuredPath: string | null; isDefault: boolean; available: boolean }>;
    setRoot: (folderPath: string) => Promise<{ path: string; configuredPath: string; isDefault: boolean; available: boolean }>;
    chooseRoot: () => Promise<{ path: string; configuredPath: string; isDefault: boolean; available: boolean } | null>;
  };
  workspace: {
    create: (name: string) => Promise<Workspace>;
    openDialog: () => Promise<Workspace | null>;
    getAll: () => Promise<Workspace[]>;
    getRecoveryWorkspaceRoot: (id: string) => Promise<Workspace | null>;
    update: (id: string, updates: Partial<Workspace>) => Promise<Workspace>;
    reorder: (wsId: string, type: 'folder' | 'notebook' | 'canvas' | 'section' | 'page', itemIds: string[]) => Promise<boolean>;
  };
  folder: {
    create: (wsId: string, name: string, parentId: string | null) => Promise<Folder>;
    update: (wsId: string, folderId: string, updates: Partial<Folder>) => Promise<Folder>;
    delete: (wsId: string, folderId: string) => Promise<boolean>;
    getAll: (wsId: string) => Promise<Folder[]>;
  };
  canvasFile: {
    create: (wsId: string, name: string, folderId: string | null, notebookId: string | null, sectionId: string | null) => Promise<CanvasFile>;
    update: (wsId: string, canvasId: string, updates: Partial<CanvasFile>) => Promise<CanvasFile>;
    delete: (wsId: string, canvasId: string) => Promise<boolean>;
    getAll: (wsId: string) => Promise<CanvasFile[]>;
  };
  canvas: {
    save: (wsId: string, canvasId: string, data: any) => Promise<void>;
    load: (wsId: string, canvasId: string) => Promise<any>;
  };
  library: {
    getAll: (wsId: string) => Promise<CanvasLibraryRecord[]>;
    import: (wsId: string, fileName: string, contents: string) => Promise<CanvasLibraryRecord>;
    delete: (wsId: string, fileName: string) => Promise<boolean>;
  };
  notebook: {
    create: (wsId: string, name: string, folderId: string | null, cover?: unknown, parentNotebookId?: string | null) => Promise<Notebook>;
    update: (wsId: string, notebookId: string, updates: Partial<Notebook>) => Promise<Notebook>;
    delete: (wsId: string, notebookId: string) => Promise<boolean>;
    getAll: (wsId: string) => Promise<Notebook[]>;
    savePage: (wsId: string, notebookId: string, pageId: string, data: any) => Promise<void>;
    loadPage: (wsId: string, notebookId: string, pageId: string) => Promise<any>;
    saveDrawing: (wsId: string, notebookId: string, pageId: string, drawingData: any) => Promise<void>;
    saveDrawingJson?: (wsId: string, notebookId: string, pageId: string, json: string) => Promise<void>;
    loadDrawingJson?: (wsId: string, notebookId: string, pageId: string) => Promise<string | null>;
    loadDrawing: (wsId: string, notebookId: string, pageId: string) => Promise<any>;
    applyPageDefaults: (wsId: string, notebookId: string, updates: Partial<PagePropertySet>) => Promise<NotebookPropertyBatchSnapshot>;
    restorePageDefaults: (wsId: string, snapshot: NotebookPropertyBatchSnapshot) => Promise<boolean>;
  };
  notebookSection: {
    create: (wsId: string, notebookId: string, name: string, parentSectionId?: string | null) => Promise<NotebookSection>;
    update: (wsId: string, sectionId: string, updates: Partial<NotebookSection>) => Promise<NotebookSection>;
    delete: (wsId: string, sectionId: string) => Promise<boolean>;
    getAll: (wsId: string) => Promise<NotebookSection[]>;
  };
  notebookPage: {
    create: (wsId: string, notebookId: string, sectionId: string, title: string, type?: 'default' | 'pdf', pdfDataId?: string, titleProvenance?: 'default' | 'custom') => Promise<NotebookPage>;
    update: (wsId: string, pageId: string, updates: Partial<NotebookPage>) => Promise<NotebookPage>;
    delete: (wsId: string, pageId: string) => Promise<boolean>;
    getAll: (wsId: string) => Promise<NotebookPage[]>;
  };
  settings: {
    get: (wsId: string | null, key: string) => Promise<any>;
    set: (wsId: string | null, key: string, value: any) => Promise<boolean>;
    setTheme: (theme: string) => Promise<void>;
  };
  migration: {
    importWorkspace: (bundle: import('@/lib/migration-core').WorkspaceMigrationBundle) => Promise<boolean>;
  };
  binary: {
    /** Durably store imported PDF bytes under the workspace asset store. */
    storePdf: (id: string, fileName: string, data: ArrayBuffer) => Promise<boolean>;
    /** Fetch stored PDF bytes; null when the id is unknown to the store. */
    getPdf: (id: string) => Promise<{ id: string; fileName: string; createdAt: number; data: ArrayBuffer } | null>;
    /** Durably store imported image bytes under the workspace asset store. */
    storeImage: (id: string, fileName: string, mimeType: string, data: ArrayBuffer) => Promise<boolean>;
    /** Fetch stored image bytes; null when the id is unknown to the store. */
    getImage: (id: string) => Promise<{ id: string; fileName: string; mimeType: string; createdAt: number; data: ArrayBuffer } | null>;
    deleteImage: (id: string) => Promise<void>;
    storeAudio: (id: string, fileName: string, mimeType: string, data: ArrayBuffer) => Promise<boolean>;
    getAudio: (id: string) => Promise<{ id: string; fileName: string; mimeType: string; createdAt: number; data: ArrayBuffer } | null>;
    deleteAudio: (id: string) => Promise<boolean>;
  };
  trash: {
    /** Soft-deleted workspace children stored in Electron filesystem metadata. */
    getAll: (wsId?: string | null) => Promise<{
      workspaces: Workspace[];
      folders: Folder[];
      canvasFiles: CanvasFile[];
      notebooks: Notebook[];
      sections: NotebookSection[];
      pages: NotebookPage[];
    }>;
    /** Permanently removes one trash root and all of its owned descendants. */
    permanentlyDelete: (workspaceId: string, id: string, kind: 'workspace' | 'folder' | 'canvas' | 'notebook' | 'section' | 'page') => Promise<boolean>;
  };
  backup: {
    export: (workspaceId: string) => Promise<BackupExportResult>;
    import: (backup: WorkspaceBackup) => Promise<BackupImportResult>;
    importDialog: () => Promise<BackupImportResult & { canceled?: false } | { canceled: true }>;
  };
  recognition: {
    recognize: (strokes: Stroke[], options?: RecognitionOptions) => Promise<RecognitionResult>;
  };
  /** Narrow generated-PDF-only native print capability. */
  print: {
    pdf: (bytes: Uint8Array) => Promise<NativePdfPrintResult>;
  };
  knowledge: PanvasKnowledgeAPI;
  cloudsync: {
    connect: (provider: string) => Promise<{ success: boolean; connection?: import('@/services/cloudsync/types').ProviderConnectionInfo; errorCode?: 'configuration' | 'connection'; diagnostic?: import('@/services/cloudsync/types').SafeCloudDiagnostic }>;
    disconnect: (provider: string) => Promise<{ success: boolean }>;
    getConnection: (provider: string) => Promise<import('@/services/cloudsync/types').ProviderConnectionInfo | null>;
    resetLocalData: () => Promise<{ workspaceIds: string[]; recoveryPath: string | null }>;
    drive: {
      ensureAppRoot: () => Promise<CloudDriveResult<string>>;
      listRemoteWorkspaces: () => Promise<CloudDriveResult<import('@/services/cloudsync/types').RemoteWorkspaceSummary[]>>;
      readManifest: (workspaceId: string) => Promise<CloudDriveResult<import('@/services/cloudsync/types').RemoteManifestRead>>;
      writeManifest: (workspaceId: string, manifest: import('@/services/cloudsync/types').SyncManifestV1, ifMatch: string | null) => Promise<CloudDriveResult<{ etag: string }>>;
      getObject: (workspaceId: string, hash: string) => Promise<CloudDriveResult<Uint8Array>>;
      putObjectIfAbsent: (workspaceId: string, upload: import('@/services/cloudsync/types').ObjectUpload, options?: { skipExistenceCheck?: boolean }) => Promise<CloudDriveResult<import('@/services/cloudsync/types').ObjectPutResult>>;
      deleteObject: (workspaceId: string, hash: string) => Promise<CloudDriveResult<boolean>>;
      moveObject: (workspaceId: string, fromHash: string, toHash: string) => Promise<CloudDriveResult<boolean>>;
      getMetadata: (workspaceId: string, hash: string) => Promise<CloudDriveResult<{ size: number } | null>>;
    };
    driveV2: {
      getMetadataBatch: (hashes: readonly string[]) => Promise<CloudDriveResult<Array<{ hash: string; size: number }>>>;
      readRootJson: <T>(name: string) => Promise<CloudDriveResult<{ value: T | null; etag: string | null }>>;
      writeRootJson: (name: string, value: unknown, ifMatch: string | null) => Promise<CloudDriveResult<{ etag: string }>>;
      readWorkspaceJson: <T>(workspaceId: string, name: string) => Promise<CloudDriveResult<{ value: T | null; etag: string | null }>>;
      writeWorkspaceJson: (workspaceId: string, name: string, value: unknown, ifMatch: string | null) => Promise<CloudDriveResult<{ etag: string }>>;
      getObject: (workspaceId: string, hash: string) => Promise<CloudDriveResult<Uint8Array>>;
      putObjectIfAbsent: (workspaceId: string, upload: import('@/services/cloudsync/types').ObjectUpload, options?: { skipExistenceCheck?: boolean }) => Promise<CloudDriveResult<import('@/services/cloudsync/types').ObjectPutResult>>;
      putLocalObjectIfAbsent?: (workspaceId: string, spec: import('@/services/cloudsync/engine').DirectUploadSpec, options?: { skipExistenceCheck?: boolean }) => Promise<CloudDriveResult<import('@/services/cloudsync/types').ObjectPutResult>>;
      downloadAssetToDisk?: (hash: string) => Promise<CloudDriveResult<{ metadata: import('@/services/cloudsync/assetEnvelope').AssetEnvelopeMetadata; byteLength: number }>>;
      getMetadata: (workspaceId: string, hash: string) => Promise<CloudDriveResult<{ size: number } | null>>;
    };
    worker?: {
      scanWorkspace: (
        workspaceId: string,
        extraAssetRefs?: Array<{ id: string; ownerId: string; kind: 'pdf' | 'image' | 'audio'; fileName?: string; mimeType?: string; createdAt?: number; userId?: string | null }>,
        candidateExtraAssetRefs?: Array<{ id: string; ownerId: string; kind: 'pdf' | 'image' | 'audio'; fileName?: string; mimeType?: string; createdAt?: number; userId?: string | null }>,
      ) => Promise<Array<{
        entityType: import('@/services/cloudsync/types').SyncEntityKind;
        entityId: string;
        workspaceId: string;
        parentId: string | null;
        precomputedHash?: string;
        bootstrapIdentityHash?: string | null;
        byteLength: number;
        tombstone: boolean;
        deletedAt: number | null;
        directUploadSpec?: import('@/services/cloudsync/engine').DirectUploadSpec;
      }>>;
    };
    applyRemoteRecord: (workspaceId: string, record: { kind: import('@/services/cloudsync/types').SyncEntityKind; id: string; parentId?: string | null; payload: unknown; tombstone: boolean }) => Promise<boolean>;
    applyRemoteRecords: (workspaceId: string, records: Array<{ kind: import('@/services/cloudsync/types').SyncEntityKind; id: string; parentId?: string | null; payload: unknown; tombstone: boolean }>) => Promise<
      { success: true } | { success: false; errorCode: import('@/services/cloudsync/errors').CloudErrorCode; diagnostic: import('@/services/cloudsync/types').SafeCloudDiagnostic }
    >;
    listPageDrawingRecords: (workspaceId: string) => Promise<Array<{ id: string; notebookId: string; ownerPageId: string }>>;
    getWorkspaceEntityStats?: (workspaceId: string) => Promise<Record<string, { mtimeMs: number; size: number }>>;
    statBinaryAssets?: (refs: Array<{ kind: 'pdf' | 'image' | 'audio'; id: string }>) => Promise<Record<string, { mtimeMs: number; size: number }>>;
    logDiagnostic: (diagnostic: import('@/services/cloudsync/types').SafeCloudDiagnostic) => void;
    onTransferActivity?: (listener: (event: import('@/services/cloudsync/googleDriveProvider').DriveTransferActivity) => void) => () => void;
    onRateLimit?: (listener: () => void) => () => void;
  };
  mathOcr?: {
    getStatus: () => Promise<{
      ready: boolean;
      modelId: string;
      dtype: string;
      approxSizeMb: number;
      license: string;
      cacheBytes: number;
    }>;
    downloadModel: () => Promise<{
      ready: boolean;
      modelId: string;
      dtype: string;
      approxSizeMb: number;
      license: string;
      cacheBytes: number;
    }>;
    recognizeImage: (pngBytes: Uint8Array) => Promise<{
      latex: string;
      rawLatex: string;
      elapsedMs: number;
    }>;
    cancel: () => Promise<{ cancelled: boolean }>;
    removeModel: () => Promise<{
      ready: boolean;
      modelId: string;
      dtype: string;
      approxSizeMb: number;
      license: string;
      cacheBytes: number;
    }>;
    onProgress: (
      listener: (progress: {
        phase: 'downloading' | 'loading' | 'ready';
        percent: number;
        downloadedBytes: number;
        totalBytes: number;
        file?: string;
      }) => void,
    ) => () => void;
  };
  aiSidecar?: {
    getInfo: () => Promise<PanvasAiSidecarInfo | null>;
  };
  secureStore?: {
    get: (key: string) => Promise<string | null>;
    set: (key: string, value: string) => Promise<boolean>;
    delete: (key: string) => Promise<boolean>;
  };
  auth?: {
    onCallback: (listener: (callbackUrl: string) => void) => () => void;
    consumePendingCallback: () => Promise<string | null>;
    openExternalUrl: (url: string) => Promise<boolean>;
  };
  fileOpen?: {
    onFilesOpened: (listener: (filePaths: string[]) => void) => () => void;
    consumePending: () => Promise<string[]>;
    readApprovedFile: (filePath: string) => Promise<{
      path: string;
      name: string;
      extension: string;
      mimeType: string;
      size: number;
      bytes: Uint8Array;
    }>;
  };
  rollbackSnapshot?: {
    capture: (
      workspaceId: string,
      reason: import('@/services/cloudsync/types').CloudSyncRollbackSnapshotReason,
      deviceMode: import('@/services/cloudsync/types').DeviceSyncMode,
    ) => Promise<import('@/services/cloudsync/types').CloudSyncRollbackSnapshotSummary | null>;
    list: () => Promise<import('@/services/cloudsync/types').CloudSyncRollbackSnapshotSummary[]>;
    delete: (snapshotId: string) => Promise<boolean>;
    restore: (snapshotId: string) => Promise<{ workspaceIds: string[]; recordCount: number }>;
  };
  windowControls?: {
    setFullScreen: (enabled: boolean) => Promise<boolean>;
    isFullScreen: () => Promise<boolean>;
    onFullScreenChange: (listener: (isFullScreen: boolean) => void) => () => void;
  };
}

declare global {
  interface Window {
    panvas: PanvasDomainAPI;
    __PANVAS_GATE0_PROFILER__?: {
      enable: () => void;
      disable: () => void;
      reset: () => void;
      report: () => import('@/dev/gate0Profiler').Gate0Report;
    };
  }
}
