import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('panvas', {
  clipboard: {
    readText: () => ipcRenderer.invoke('clipboard:readText'),
    writeText: (text: string) => ipcRenderer.invoke('clipboard:writeText', text),
    writeImage: (pngBytes: Uint8Array | ArrayBuffer) => ipcRenderer.invoke('clipboard:writeImage', pngBytes),
    readImage: () => ipcRenderer.invoke('clipboard:readImage'),
    getFingerprint: () => ipcRenderer.invoke('clipboard:getFingerprint'),
  },
  diag: {
    recordStall: (payload: unknown) => ipcRenderer.send('diag:recordStall', payload),
  },
  workspace: {
    create: (name: string) => ipcRenderer.invoke('workspace:create', name),
    openDialog: () => ipcRenderer.invoke('workspace:openDialog'),
    getAll: () => ipcRenderer.invoke('workspace:getAll'),
    getRecoveryWorkspaceRoot: (id: string) => ipcRenderer.invoke('workspace:getRecoveryWorkspaceRoot', id),
    update: (id: string, updates: any) => ipcRenderer.invoke('workspace:update', id, updates),
    reorder: (wsId: string, type: 'folder' | 'notebook' | 'canvas' | 'section' | 'page', itemIds: string[]) => ipcRenderer.invoke('workspace:reorder', wsId, type, itemIds),
  },
  bootstrap: {
    getSnapshot: () => ipcRenderer.invoke('workspace:getStartupSnapshot'),
  },
  storage: {
    getOverview: (refresh = false) => ipcRenderer.invoke('storage:getOverview', refresh),
    getRoot: () => ipcRenderer.invoke('storage:getRoot'),
    setRoot: (folderPath: string) => ipcRenderer.invoke('storage:setRoot', folderPath),
    chooseRoot: () => ipcRenderer.invoke('storage:chooseRoot'),
  },
  appInfo: () => ipcRenderer.invoke('app:getInfo'),
  folder: {
    create: (wsId: string, name: string, parentId: string | null) => ipcRenderer.invoke('folder:create', wsId, name, parentId),
    update: (wsId: string, folderId: string, updates: any) => ipcRenderer.invoke('folder:update', wsId, folderId, updates),
    delete: (wsId: string, folderId: string) => ipcRenderer.invoke('folder:delete', wsId, folderId),
    getAll: (wsId: string) => ipcRenderer.invoke('folder:getAll', wsId),
  },
  canvasFile: {
    create: (wsId: string, name: string, folderId: string | null, notebookId: string | null, sectionId: string | null) => ipcRenderer.invoke('canvasFile:create', wsId, name, folderId, notebookId, sectionId),
    update: (wsId: string, canvasId: string, updates: any) => ipcRenderer.invoke('canvasFile:update', wsId, canvasId, updates),
    delete: (wsId: string, canvasId: string) => ipcRenderer.invoke('canvasFile:delete', wsId, canvasId),
    getAll: (wsId: string) => ipcRenderer.invoke('canvasFile:getAll', wsId),
  },
  canvas: {
    save: (wsId: string, canvasId: string, data: any) => ipcRenderer.invoke('canvas:save', wsId, canvasId, data),
    load: (wsId: string, canvasId: string) => ipcRenderer.invoke('canvas:load', wsId, canvasId),
  },
  library: {
    getAll: (wsId: string) => ipcRenderer.invoke('library:getAll', wsId),
    import: (wsId: string, fileName: string, contents: string) => ipcRenderer.invoke('library:import', wsId, fileName, contents),
    delete: (wsId: string, fileName: string) => ipcRenderer.invoke('library:delete', wsId, fileName),
  },
  notebook: {
    create: (wsId: string, name: string, folderId: string | null, cover?: unknown, parentNotebookId?: string | null) =>
      parentNotebookId !== undefined
        ? ipcRenderer.invoke('notebook:create', wsId, name, folderId, cover ?? null, parentNotebookId)
        : cover !== undefined
          ? ipcRenderer.invoke('notebook:create', wsId, name, folderId, cover)
          : ipcRenderer.invoke('notebook:create', wsId, name, folderId),
    update: (wsId: string, notebookId: string, updates: any) => ipcRenderer.invoke('notebook:update', wsId, notebookId, updates),
    delete: (wsId: string, notebookId: string) => ipcRenderer.invoke('notebook:delete', wsId, notebookId),
    getAll: (wsId: string) => ipcRenderer.invoke('notebook:getAll', wsId),
    savePage: (wsId: string, notebookId: string, pageId: string, data: any) => ipcRenderer.invoke('notebook:savePage', wsId, notebookId, pageId, data),
    loadPage: (wsId: string, notebookId: string, pageId: string) => ipcRenderer.invoke('notebook:loadPage', wsId, notebookId, pageId),
    saveDrawing: (wsId: string, notebookId: string, pageId: string, drawingData: any) => ipcRenderer.invoke('notebook:saveDrawing', wsId, notebookId, pageId, drawingData),
    saveDrawingJson: (wsId: string, notebookId: string, pageId: string, json: string) => ipcRenderer.invoke('notebook:saveDrawing', wsId, notebookId, pageId, json),
    loadDrawingJson: (wsId: string, notebookId: string, pageId: string) => ipcRenderer.invoke('notebook:loadDrawing', wsId, notebookId, pageId, true),
    loadDrawing: (wsId: string, notebookId: string, pageId: string) => ipcRenderer.invoke('notebook:loadDrawing', wsId, notebookId, pageId),
    applyPageDefaults: (wsId: string, notebookId: string, updates: Partial<import('../src/types/notebook').PagePropertySet>) => ipcRenderer.invoke('notebook:applyPageDefaults', wsId, notebookId, updates),
    restorePageDefaults: (wsId: string, snapshot: import('../src/types/notebook').NotebookPropertyBatchSnapshot) => ipcRenderer.invoke('notebook:restorePageDefaults', wsId, snapshot),
  },
  notebookSection: {
    create: (wsId: string, notebookId: string, name: string, parentSectionId?: string | null) =>
      parentSectionId !== undefined
        ? ipcRenderer.invoke('notebookSection:create', wsId, notebookId, name, parentSectionId)
        : ipcRenderer.invoke('notebookSection:create', wsId, notebookId, name),
    update: (wsId: string, sectionId: string, updates: any) => ipcRenderer.invoke('notebookSection:update', wsId, sectionId, updates),
    delete: (wsId: string, sectionId: string) => ipcRenderer.invoke('notebookSection:delete', wsId, sectionId),
    getAll: (wsId: string) => ipcRenderer.invoke('notebookSection:getAll', wsId),
  },
  notebookPage: {
    create: (wsId: string, notebookId: string, sectionId: string, title: string, type: 'default' | 'pdf' = 'default', pdfDataId?: string, titleProvenance?: 'default' | 'custom') => ipcRenderer.invoke('notebookPage:create', wsId, notebookId, sectionId, title, type, pdfDataId, titleProvenance),
    update: (wsId: string, pageId: string, updates: any) => ipcRenderer.invoke('notebookPage:update', wsId, pageId, updates),
    delete: (wsId: string, pageId: string) => ipcRenderer.invoke('notebookPage:delete', wsId, pageId),
    getAll: (wsId: string) => ipcRenderer.invoke('notebookPage:getAll', wsId),
  },
  settings: {
    get: (wsId: string | null, key: string) => ipcRenderer.invoke('settings:get', wsId, key),
    set: (wsId: string | null, key: string, value: any) => ipcRenderer.invoke('settings:set', wsId, key, value),
    setTheme: (theme: string) => ipcRenderer.invoke('theme:set', theme),
  },
  windowControls: {
    setFullScreen: (enabled: boolean) => ipcRenderer.invoke('window:setFullScreen', enabled),
    isFullScreen: () => ipcRenderer.invoke('window:isFullScreen'),
    onFullScreenChange: (listener: (isFullScreen: boolean) => void) => {
      const wrapped = (_event: unknown, isFullScreen: unknown) => {
        if (typeof isFullScreen === 'boolean') listener(isFullScreen);
      };
      ipcRenderer.on('window:fullScreenChanged', wrapped);
      return () => {
        ipcRenderer.removeListener('window:fullScreenChanged', wrapped);
      };
    },
  },
  migration: {
    importWorkspace: (bundle: import('../src/lib/migration-core.js').WorkspaceMigrationBundle) => ipcRenderer.invoke('migration:importWorkspace', bundle),
  },
  binary: {
    storePdf: (id: string, fileName: string, data: ArrayBuffer) => ipcRenderer.invoke('binary:storePdf', id, fileName, data),
    getPdf: (id: string) => ipcRenderer.invoke('binary:getPdf', id) as Promise<{ id: string; fileName: string; createdAt: number; data: ArrayBuffer } | null>,
    storeImage: (id: string, fileName: string, mimeType: string, data: ArrayBuffer) => ipcRenderer.invoke('binary:storeImage', id, fileName, mimeType, data),
    getImage: (id: string) => ipcRenderer.invoke('binary:getImage', id) as Promise<{ id: string; fileName: string; mimeType: string; createdAt: number; data: ArrayBuffer } | null>,
    deleteImage: (id: string) => ipcRenderer.invoke('binary:deleteImage', id),
    storeAudio: (id: string, fileName: string, mimeType: string, data: ArrayBuffer) => ipcRenderer.invoke('binary:storeAudio', id, fileName, mimeType, data),
    getAudio: (id: string) => ipcRenderer.invoke('binary:getAudio', id) as Promise<{ id: string; fileName: string; mimeType: string; createdAt: number; data: ArrayBuffer } | null>,
    deleteAudio: (id: string) => ipcRenderer.invoke('binary:deleteAudio', id),
  },
  trash: {
    getAll: (wsId?: string | null) => ipcRenderer.invoke('trash:getAll', wsId ?? null),
    permanentlyDelete: (workspaceId: string, id: string, kind: 'workspace' | 'folder' | 'canvas' | 'notebook' | 'section' | 'page') => ipcRenderer.invoke('trash:permanentlyDelete', workspaceId, id, kind),
  },
  backup: {
    export: (workspaceId: string) => ipcRenderer.invoke('backup:export', workspaceId),
    import: (backup: import('../src/services/backup/backupService').WorkspaceBackup) => ipcRenderer.invoke('backup:import', backup),
    importDialog: () => ipcRenderer.invoke('backup:importDialog'),
  },
  recognition: {
    recognize: (strokes: import('../src/components/notebook/engine/drawingTypes').Stroke[], options?: import('../src/services/recognition/types').RecognitionOptions) => ipcRenderer.invoke('recognition:recognizeStrokes', strokes, options),
  },
  print: {
    pdf: (bytes: Uint8Array) => ipcRenderer.invoke(
      'print:pdf',
      Uint8Array.from(bytes).buffer,
    ) as Promise<import('../src/services/pdf/nativePrintLifecycle').NativePdfPrintResult>,
  },
  knowledge: {
    search_knowledge: (input: import('../src/types/knowledge').KnowledgeSearchInput) => ipcRenderer.invoke('knowledge:search', input),
    get_note_context: (input: import('../src/types/knowledge').KnowledgeReferenceInput) => ipcRenderer.invoke('knowledge:getNoteContext', input),
    find_related: (input: import('../src/types/knowledge').FindRelatedInput) => ipcRenderer.invoke('knowledge:findRelated', input),
    knowledge_health: () => ipcRenderer.invoke('knowledge:health'),
    get_note_ref: (input: import('../src/types/knowledge').KnowledgeReferenceInput) => ipcRenderer.invoke('knowledge:getNoteRef', input),
  },
  cloudsync: {
    connect: (provider: string) => ipcRenderer.invoke('cloudsync:connect', provider),
    disconnect: (provider: string) => ipcRenderer.invoke('cloudsync:disconnect', provider),
    getConnection: (provider: string) => ipcRenderer.invoke('cloudsync:getConnection', provider),
    resetLocalData: () => ipcRenderer.invoke('cloudsync:resetLocalData'),
    drive: {
      ensureAppRoot: () => ipcRenderer.invoke('cloudsync:drive:ensureAppRoot'),
      listRemoteWorkspaces: () => ipcRenderer.invoke('cloudsync:drive:listRemoteWorkspaces'),
      readManifest: (workspaceId: string) => ipcRenderer.invoke('cloudsync:drive:readManifest', workspaceId),
      writeManifest: (workspaceId: string, manifest: import('../src/services/cloudsync/types').SyncManifestV1, ifMatch: string | null) => ipcRenderer.invoke('cloudsync:drive:writeManifest', workspaceId, manifest, ifMatch),
      getObject: (workspaceId: string, hash: string) => ipcRenderer.invoke('cloudsync:drive:getObject', workspaceId, hash),
      putObjectIfAbsent: (workspaceId: string, upload: import('../src/services/cloudsync/types').ObjectUpload) => ipcRenderer.invoke('cloudsync:drive:putObjectIfAbsent', workspaceId, upload),
      deleteObject: (workspaceId: string, hash: string) => ipcRenderer.invoke('cloudsync:drive:deleteObject', workspaceId, hash),
      moveObject: (workspaceId: string, fromHash: string, toHash: string) => ipcRenderer.invoke('cloudsync:drive:moveObject', workspaceId, fromHash, toHash),
      getMetadata: (workspaceId: string, hash: string) => ipcRenderer.invoke('cloudsync:drive:getMetadata', workspaceId, hash),
      findCandidatePanvasRoots: () => ipcRenderer.invoke('cloudsync:drive:findCandidatePanvasRoots'),
      readRootJson: (name: string) => ipcRenderer.invoke('cloudsync:drive:readRootJson', name),
      readWorkspaceJson: (workspaceId: string, name: string) => ipcRenderer.invoke('cloudsync:drive:readWorkspaceJson', workspaceId, name),
      readCandidateRootJson: (rootFolderId: string, name: string) => ipcRenderer.invoke('cloudsync:drive:readCandidateRootJson', rootFolderId, name),
      readCandidateWorkspaceJson: (rootFolderId: string, workspaceId: string, name: string) => ipcRenderer.invoke('cloudsync:drive:readCandidateWorkspaceJson', rootFolderId, workspaceId, name),
      getCandidateObject: (rootFolderId: string, hash: string) => ipcRenderer.invoke('cloudsync:drive:getCandidateObject', rootFolderId, hash),
    },
    driveV2: {
      readRootJson: (name: string) => ipcRenderer.invoke('cloudsync:driveV2:readRootJson', name),
      writeRootJson: (name: string, value: unknown, ifMatch: string | null) => ipcRenderer.invoke('cloudsync:driveV2:writeRootJson', name, value, ifMatch),
      readWorkspaceJson: (workspaceId: string, name: string) => ipcRenderer.invoke('cloudsync:driveV2:readWorkspaceJson', workspaceId, name),
      writeWorkspaceJson: (workspaceId: string, name: string, value: unknown, ifMatch: string | null) => ipcRenderer.invoke('cloudsync:driveV2:writeWorkspaceJson', workspaceId, name, value, ifMatch),
      getObject: (_workspaceId: string, hash: string) => ipcRenderer.invoke('cloudsync:driveV2:getObject', hash),
      putObjectIfAbsent: (_workspaceId: string, upload: import('../src/services/cloudsync/types').ObjectUpload, options?: { skipExistenceCheck?: boolean }) => ipcRenderer.invoke('cloudsync:driveV2:putObjectIfAbsent', upload, options),
      putLocalObjectIfAbsent: (workspaceId: string, spec: import('./ipc/cloudsync-worker-host').DirectUploadSpec, options?: { skipExistenceCheck?: boolean }) => ipcRenderer.invoke('cloudsync:driveV2:putLocalObjectIfAbsent', workspaceId, spec, options),
      downloadAssetToDisk: (hash: string) => ipcRenderer.invoke('cloudsync:driveV2:downloadAssetToDisk', hash),
      getMetadata: (_workspaceId: string, hash: string) => ipcRenderer.invoke('cloudsync:driveV2:getMetadata', hash),
      getMetadataBatch: (hashes: readonly string[]) => ipcRenderer.invoke('cloudsync:driveV2:getMetadataBatch', hashes),
    },
    worker: {
      scanWorkspace: (
        workspaceId: string,
        extraAssetRefs?: import('./ipc/cloudsync-worker-host').WorkerAssetReference[],
        candidateExtraAssetRefs?: import('./ipc/cloudsync-worker-host').WorkerAssetReference[],
      ) => ipcRenderer.invoke('cloudsync:worker:scanWorkspace', workspaceId, extraAssetRefs, candidateExtraAssetRefs),
    },
    applyRemoteRecord: (workspaceId: string, record: { kind: import('../src/services/cloudsync/types').SyncEntityKind; id: string; parentId?: string | null; payload: unknown; tombstone: boolean }) => ipcRenderer.invoke('cloudsync:applyRemoteRecord', workspaceId, record),
    applyRemoteRecords: (workspaceId: string, records: Array<{ kind: import('../src/services/cloudsync/types').SyncEntityKind; id: string; parentId?: string | null; payload: unknown; tombstone: boolean }>) => ipcRenderer.invoke('cloudsync:applyRemoteRecords', workspaceId, records) as Promise<
      { success: true } | { success: false; errorCode: import('../src/services/cloudsync/errors').CloudErrorCode; diagnostic: import('../src/services/cloudsync/types').SafeCloudDiagnostic }
    >,
    listPageDrawingRecords: (workspaceId: string) => ipcRenderer.invoke('cloudsync:listPageDrawingRecords', workspaceId) as Promise<Array<{ id: string; notebookId: string; ownerPageId: string }>>,
    getWorkspaceEntityStats: (workspaceId: string) => ipcRenderer.invoke('cloudsync:getWorkspaceEntityStats', workspaceId) as Promise<Record<string, { mtimeMs: number; size: number }>>,
    statBinaryAssets: (refs: Array<{ kind: 'pdf' | 'image' | 'audio'; id: string }>) => ipcRenderer.invoke('cloudsync:statBinaryAssets', refs) as Promise<Record<string, { mtimeMs: number; size: number }>>,
    logDiagnostic: (diagnostic: import('../src/services/cloudsync/types').SafeCloudDiagnostic) => ipcRenderer.send('cloudsync:diagnostic', diagnostic),
    onTransferActivity: (listener: (event: import('../src/services/cloudsync/googleDriveProvider').DriveTransferActivity) => void) => {
      const wrapped = (_event: unknown, payload: any) => listener(payload);
      ipcRenderer.on('cloudsync:transferActivity', wrapped);
      return () => { ipcRenderer.removeListener('cloudsync:transferActivity', wrapped); };
    },
    onRateLimit: (listener: () => void) => {
      const wrapped = () => listener();
      ipcRenderer.on('cloudsync:rateLimit', wrapped);
      return () => { ipcRenderer.removeListener('cloudsync:rateLimit', wrapped); };
    },
  },
  mathOcr: {
    getStatus: () => ipcRenderer.invoke('mathOcr:getStatus'),
    downloadModel: () => ipcRenderer.invoke('mathOcr:downloadModel'),
    recognizeImage: (pngBytes: Uint8Array) => ipcRenderer.invoke('mathOcr:recognizeImage', pngBytes),
    cancel: () => ipcRenderer.invoke('mathOcr:cancel'),
    removeModel: () => ipcRenderer.invoke('mathOcr:removeModel'),
    onProgress: (listener: (progress: { phase: string; percent: number; downloadedBytes: number; totalBytes: number; file?: string }) => void) => {
      const wrapped = (_event: unknown, payload: any) => listener(payload);
      ipcRenderer.on('mathOcr:progress', wrapped);
      return () => {
        ipcRenderer.removeListener('mathOcr:progress', wrapped);
      };
    },
  },
  aiSidecar: {
    getInfo: () => ipcRenderer.invoke('aiSidecar:getInfo'),
  },
  secureStore: {
    get: (key: string) => ipcRenderer.invoke('secureStore:get', key),
    set: (key: string, value: string) => ipcRenderer.invoke('secureStore:set', key, value),
    delete: (key: string) => ipcRenderer.invoke('secureStore:delete', key),
  },
  auth: {
    onCallback: (listener: (callbackUrl: string) => void) => {
      const wrapped = (_event: unknown, callbackUrl: unknown) => {
        if (typeof callbackUrl === 'string') {
          listener(callbackUrl);
        }
      };
      ipcRenderer.on('auth:deepLinkCallback', wrapped);
      return () => {
        ipcRenderer.removeListener('auth:deepLinkCallback', wrapped);
      };
    },
    consumePendingCallback: () => ipcRenderer.invoke('auth:consumePendingCallback'),
    openExternalUrl: (url: string) => ipcRenderer.invoke('auth:openExternalUrl', url),
  },
  fileOpen: {
    onFilesOpened: (listener: (filePaths: string[]) => void) => {
      const wrapped = (_event: unknown, filePaths: unknown) => {
        if (Array.isArray(filePaths)) {
          const valid = filePaths.filter((p): p is string => typeof p === 'string' && p.length > 0);
          if (valid.length > 0) listener(valid);
        }
      };
      ipcRenderer.on('fileOpen:opened', wrapped);
      return () => {
        ipcRenderer.removeListener('fileOpen:opened', wrapped);
      };
    },
    consumePending: () => ipcRenderer.invoke('fileOpen:consumePending'),
    readApprovedFile: (filePath: string) => ipcRenderer.invoke('fileOpen:readApprovedFile', filePath),
  },
  rollbackSnapshot: {
    capture: (workspaceId: string, reason: string, deviceMode: string) =>
      ipcRenderer.invoke('rollbackSnapshot:capture', workspaceId, reason, deviceMode),
    list: () => ipcRenderer.invoke('rollbackSnapshot:list'),
    delete: (snapshotId: string) => ipcRenderer.invoke('rollbackSnapshot:delete', snapshotId),
    restore: (snapshotId: string) => ipcRenderer.invoke('rollbackSnapshot:restore', snapshotId),
  },
});
