import type { CanvasData } from '@/types/canvas';
import type { Workspace, Folder, CanvasFile } from '@/types/workspace';
import type { CustomPageTemplateRecord, Notebook, NotebookSection, NotebookPage } from '@/types/notebook';
import { pdfAnnotationStorageId } from '../../lib/pdfAnnotationStorage.ts';
import type { StudyBackupPayload } from '../../lib/studyStatsDb.ts';
import { MAX_BACKUP_BYTES, collectBackupAssetReferences, collectBackupBlockIds, isBackupId, remapBackupReferences, validateBackupAssetManifest, type BackupAsset } from './backupAssets.ts';
import { validateCustomTemplateRecord } from '../templates/customTemplateService.ts';
import { validateStudyBackupPayload } from '../../lib/studyStatsAnalytics.ts';
import { wouldCreateNotebookCycle, wouldCreateSectionCycle } from '../../lib/hierarchyTree.ts';
import {
  getFlashcardsBackupAdapter,
  getSlideDeckBackupAdapter,
  getVideoBackupAdapter,
  getWordDocBackupAdapter,
} from './backupExtensions.ts';

export const BACKUP_VERSION = 2 as const;
export const BACKUP_TYPE = 'panvas/workspace-backup' as const;

export interface BackupHeader {
  version: 1 | typeof BACKUP_VERSION;
  type: typeof BACKUP_TYPE;
  exportedAt: number;
  workspaceName: string;
}

export interface BackupPagePayload {
  drawing: unknown;
  content: unknown;
}
export interface BackupAnnotationPayload extends BackupPagePayload { ownerPageId: string; sourcePage: number }

export interface WorkspaceBackup {
  header: BackupHeader;
  workspace: Workspace;
  folders: Folder[];
  notebooks: Notebook[];
  sections: NotebookSection[];
  pages: NotebookPage[];
  canvases: CanvasFile[];
  pagePayloads: Record<string, BackupPagePayload>;
  canvasPayloads: Record<string, CanvasData>;
  assets?: Record<string, BackupAsset>;
  annotationPayloads?: Record<string, BackupAnnotationPayload>;
  customPageTemplates?: CustomPageTemplateRecord[];
  studyData?: StudyBackupPayload;
  slideDecks?: unknown[];
  wordDocs?: unknown[];
  flashcards?: { decks: unknown[]; cards: unknown[] };
  videoLectures?: { videos: unknown[]; timestamps: unknown[] };
}

export interface BackupExportResult {
  backup: WorkspaceBackup;
  savedPath?: string;
  canceled?: boolean;
}

export interface BackupImportResult {
  workspaceId: string;
  workspaceName: string;
  warnings?: string[];
}

export interface BackupSource {
  workspace: Workspace;
  folders: Folder[];
  notebooks: Notebook[];
  sections: NotebookSection[];
  pages: NotebookPage[];
  canvases: CanvasFile[];
  pagePayloads: Record<string, BackupPagePayload>;
  canvasPayloads: Record<string, CanvasData>;
  assets?: Record<string, BackupAsset>;
  annotationPayloads?: Record<string, BackupAnnotationPayload>;
  customPageTemplates?: CustomPageTemplateRecord[];
  studyData?: StudyBackupPayload;
  slideDecks?: unknown[];
  wordDocs?: unknown[];
  flashcards?: { decks: unknown[]; cards: unknown[] };
  videoLectures?: { videos: unknown[]; timestamps: unknown[] };
}

export interface BackupRemapOptions {
  idFactory?: (prefix: string) => string;
  workspaceName?: string;
  userId?: string | null;
  now?: number;
}

const isRecord = (value: unknown): value is Record<string, any> => Boolean(
  value && typeof value === 'object' && !Array.isArray(value),
);

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

function invalid(reason: string): never {
  throw new Error(`Invalid Panvas backup: ${reason}`);
}

function requireEntityCollection(value: unknown, label: string): any[] {
  if (!Array.isArray(value)) invalid(`${label} must be an array`);
  const ids = new Set<string>();
  for (const entity of value) {
    if (!isRecord(entity) || !isBackupId(entity.id)) invalid(`${label} contains an invalid record`);
    if (ids.has(entity.id)) invalid(`${label} contains duplicate id ${entity.id}`);
    ids.add(entity.id);
  }
  return value;
}

function requirePayloadMap(value: unknown, label: string): Record<string, any> {
  if (!isRecord(value)) invalid(`${label} must be an object`);
  for (const [id, payload] of Object.entries(value)) {
    if (!id || !isRecord(payload)) invalid(`${label} contains an invalid payload`);
  }
  return value;
}

function validateWorkspaceName(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !value.trim() || value.length > 160 || /[\\/:*?"<>|\u0000-\u001F]/.test(value)) {
    invalid('header.workspaceName is invalid');
  }
}

/** Validate and normalize a portable backup without touching local storage. */
export function validateWorkspaceBackup(input: unknown): WorkspaceBackup {
  if (!isRecord(input)) invalid('root must be an object');
  const header = input.header;
  if (!isRecord(header) || ![1, BACKUP_VERSION].includes(header.version) || header.type !== BACKUP_TYPE || typeof header.exportedAt !== 'number' || !Number.isFinite(header.exportedAt)) {
    invalid('header is invalid');
  }
  validateWorkspaceName(header.workspaceName);
  if (!isRecord(input.workspace) || !isBackupId(input.workspace.id)) invalid('workspace metadata is invalid');

  const folders = requireEntityCollection(input.folders, 'folders') as Folder[];
  const notebooks = requireEntityCollection(input.notebooks, 'notebooks') as Notebook[];
  const sections = requireEntityCollection(input.sections, 'sections') as NotebookSection[];
  const pages = requireEntityCollection(input.pages, 'pages') as NotebookPage[];
  const canvases = requireEntityCollection(input.canvases, 'canvases') as CanvasFile[];
  const entityIds = [input.workspace.id, ...[folders, notebooks, sections, pages, canvases].flatMap(items => items.map(item => item.id))];
  if (new Set(entityIds).size !== entityIds.length) invalid('entity identifiers collide across collections');
  const pagePayloads = requirePayloadMap(input.pagePayloads, 'pagePayloads') as Record<string, BackupPagePayload>;
  const canvasPayloads = requirePayloadMap(input.canvasPayloads, 'canvasPayloads') as Record<string, CanvasData>;

  const pageIds = new Set(pages.map(page => page.id));
  const folderIds = new Set(folders.map(folder => folder.id));
  const notebookIds = new Set(notebooks.map(notebook => notebook.id));
  const sectionIds = new Set(sections.map(section => section.id));
  if (folders.some(folder => folder.workspaceId !== input.workspace.id || (folder.parentId !== null && !folderIds.has(folder.parentId)))) invalid('folder relationships are invalid');
  for (const notebook of notebooks) {
    if (notebook.workspaceId !== input.workspace.id || (notebook.folderId !== null && !folderIds.has(notebook.folderId))) {
      invalid('notebook relationships are invalid');
    }
    if (notebook.parentNotebookId !== undefined && notebook.parentNotebookId !== null) {
      if (typeof notebook.parentNotebookId !== 'string' || !notebookIds.has(notebook.parentNotebookId)
        || wouldCreateNotebookCycle(notebook.id, notebook.parentNotebookId, notebooks)) {
        invalid('notebook relationships are invalid');
      }
    }
  }
  for (const section of sections) {
    if (!notebookIds.has(section.notebookId)) invalid('section relationships are invalid');
    if (section.parentSectionId !== undefined && section.parentSectionId !== null) {
      if (typeof section.parentSectionId !== 'string' || !sectionIds.has(section.parentSectionId)) {
        invalid('section relationships are invalid');
      }
      const parentSection = sections.find(s => s.id === section.parentSectionId);
      if (!parentSection || parentSection.notebookId !== section.notebookId
        || wouldCreateSectionCycle(section.id, section.parentSectionId, sections)) {
        invalid('section relationships are invalid');
      }
    }
  }
  for (const page of pages) {
    const payload = pagePayloads[page.id];
    if (!payload || !Object.prototype.hasOwnProperty.call(payload, 'drawing') || !Object.prototype.hasOwnProperty.call(payload, 'content')) invalid(`page payload is missing for ${page.id}`);
    if (typeof page.notebookId !== 'string' || !notebookIds.has(page.notebookId) || !sectionIds.has(page.sectionId)
      || sections.find(section => section.id === page.sectionId)?.notebookId !== page.notebookId) invalid(`page ${page.id} relationships are invalid`);
  }
  if (Object.keys(pagePayloads).some(id => !pageIds.has(id))) invalid('pagePayloads contains an unknown page');
  const canvasIds = new Set(canvases.map(canvas => canvas.id));
  if (canvases.some(canvas => canvas.workspaceId !== input.workspace.id || (canvas.folderId !== null && !folderIds.has(canvas.folderId)))) invalid('canvas relationships are invalid');
  if (canvases.some(canvas => (canvas.notebookId != null && !notebookIds.has(canvas.notebookId))
    || (canvas.sectionId != null && (!sectionIds.has(canvas.sectionId) || sections.find(section => section.id === canvas.sectionId)?.notebookId !== canvas.notebookId)))) invalid('canvas notebook relationships are invalid');
  for (const canvas of canvases) {
    const payload = canvasPayloads[canvas.id];
    if (!payload || typeof payload !== 'object' || payload.canvasFileId !== canvas.id) invalid(`canvas payload is missing or mismatched for ${canvas.id}`);
  }
  if (Object.keys(canvasPayloads).some(id => !canvasIds.has(id))) invalid('canvasPayloads contains an unknown canvas');
  const assets = header.version === 2 ? validateBackupAssetManifest(input.assets ?? {}) : {};
  const annotationPayloads = header.version === 2 ? requirePayloadMap(input.annotationPayloads ?? {}, 'annotationPayloads') as Record<string, BackupAnnotationPayload> : {};
  const owners = new Set([...pageIds, ...canvasIds]);
  for (const asset of Object.values(assets)) if (!owners.has(asset.ownerId)) invalid('asset owner is outside the workspace');
  for (const [id, annotation] of Object.entries(annotationPayloads)) {
    if (!pageIds.has(annotation.ownerPageId) || pages.find(page => page.id === annotation.ownerPageId)?.type !== 'pdf'
      || !Number.isSafeInteger(annotation.sourcePage) || annotation.sourcePage < 1
      || id !== pdfAnnotationStorageId(annotation.ownerPageId, annotation.sourcePage)
      || !Object.prototype.hasOwnProperty.call(annotation, 'drawing') || !Object.prototype.hasOwnProperty.call(annotation, 'content')) invalid('PDF annotation ownership is invalid');
  }

  const customPageTemplates = input.customPageTemplates === undefined
    ? undefined
    : (() => {
        if (!Array.isArray(input.customPageTemplates)) invalid('customPageTemplates must be an array');
        const seen = new Set<string>();
        return input.customPageTemplates.map((entry) => {
          let record: CustomPageTemplateRecord;
          try {
            record = validateCustomTemplateRecord(entry);
          } catch (error) {
            invalid(error instanceof Error ? error.message : 'customPageTemplates contains an invalid record');
          }
          if (!isBackupId(record.id) || seen.has(record.id)) invalid(`customPageTemplates contains duplicate or invalid id ${record.id}`);
          seen.add(record.id);
          return record;
        });
      })();

  const studyData = input.studyData === undefined
    ? undefined
    : (() => {
        try {
          return validateStudyBackupPayload(input.studyData);
        } catch (error) {
          invalid(error instanceof Error ? error.message : 'studyData is invalid');
        }
      })();

  const slideDeckAdapter = getSlideDeckBackupAdapter();
  const slideDecks = input.slideDecks === undefined
    ? undefined
    : (() => {
        if (!Array.isArray(input.slideDecks)) invalid('slideDecks must be an array');
        if (slideDeckAdapter) {
          try {
            return slideDeckAdapter.validate(input.slideDecks);
          } catch (error) {
            invalid(error instanceof Error ? error.message : 'slideDecks is invalid');
          }
        }
        for (const deck of input.slideDecks) {
          if (!isRecord(deck)) invalid('slideDecks contains an invalid record');
        }
        return clone(input.slideDecks);
      })();

  const wordDocAdapter = getWordDocBackupAdapter();
  const wordDocs = input.wordDocs === undefined
    ? undefined
    : (() => {
        if (!Array.isArray(input.wordDocs)) invalid('wordDocs must be an array');
        if (wordDocAdapter) {
          try {
            return wordDocAdapter.validate(input.wordDocs);
          } catch (error) {
            invalid(error instanceof Error ? error.message : 'wordDocs is invalid');
          }
        }
        for (const doc of input.wordDocs) {
          if (!isRecord(doc)) invalid('wordDocs contains an invalid record');
        }
        return clone(input.wordDocs);
      })();

  const flashcardsAdapter = getFlashcardsBackupAdapter();
  const flashcards = input.flashcards === undefined
    ? undefined
    : (() => {
        if (!isRecord(input.flashcards) || !Array.isArray(input.flashcards.decks) || !Array.isArray(input.flashcards.cards)) {
          invalid('flashcards must contain decks and cards arrays');
        }
        if (flashcardsAdapter) {
          try {
            return flashcardsAdapter.validate(input.flashcards);
          } catch (error) {
            invalid(error instanceof Error ? error.message : 'flashcards is invalid');
          }
        }
        for (const deck of input.flashcards.decks) {
          if (!isRecord(deck)) invalid('flashcards.decks contains an invalid record');
        }
        for (const card of input.flashcards.cards) {
          if (!isRecord(card)) invalid('flashcards.cards contains an invalid record');
        }
        return clone({ decks: input.flashcards.decks, cards: input.flashcards.cards });
      })();

  const videoAdapter = getVideoBackupAdapter();
  const videoLectures = input.videoLectures === undefined
    ? undefined
    : (() => {
        if (!isRecord(input.videoLectures) || !Array.isArray(input.videoLectures.videos) || !Array.isArray(input.videoLectures.timestamps)) {
          invalid('videoLectures must contain videos and timestamps arrays');
        }
        if (videoAdapter) {
          try {
            return videoAdapter.validate(input.videoLectures);
          } catch (error) {
            invalid(error instanceof Error ? error.message : 'videoLectures is invalid');
          }
        }
        const strippedVideos = input.videoLectures.videos.map((video) => {
          if (!isRecord(video)) invalid('videoLectures.videos contains an invalid record');
          const { blob: _ignored, ...meta } = video;
          return meta;
        });
        for (const ts of input.videoLectures.timestamps) {
          if (!isRecord(ts)) invalid('videoLectures.timestamps contains an invalid record');
        }
        return clone({ videos: strippedVideos, timestamps: input.videoLectures.timestamps });
      })();

  const normalized: WorkspaceBackup = {
    header: {
      version: header.version,
      type: BACKUP_TYPE,
      exportedAt: header.exportedAt,
      workspaceName: header.workspaceName,
    },
    workspace: input.workspace as Workspace,
    folders,
    notebooks,
    sections,
    pages,
    canvases,
    pagePayloads,
    canvasPayloads,
    assets,
    annotationPayloads,
    ...(customPageTemplates ? { customPageTemplates } : {}),
    ...(studyData ? { studyData } : {}),
    ...(slideDecks ? { slideDecks } : {}),
    ...(wordDocs ? { wordDocs } : {}),
    ...(flashcards ? { flashcards } : {}),
    ...(videoLectures ? { videoLectures } : {}),
  };
  return clone(normalized);
}

export function parseWorkspaceBackup(input: string | unknown): WorkspaceBackup {
  if (typeof input === 'string') {
    if (new TextEncoder().encode(input).byteLength > MAX_BACKUP_BYTES) invalid('file exceeds the 100 MiB limit');
    try {
      return validateWorkspaceBackup(JSON.parse(input));
    } catch (error) {
      if (error instanceof SyntaxError) invalid('JSON is malformed');
      throw error;
    }
  }
  return validateWorkspaceBackup(input);
}

export function serializeWorkspaceBackup(input: WorkspaceBackup): string {
  const serialized = JSON.stringify(validateWorkspaceBackup(input));
  if (new TextEncoder().encode(serialized).byteLength > MAX_BACKUP_BYTES) invalid('file exceeds the 100 MiB limit');
  return serialized;
}

export function buildWorkspaceBackup(source: BackupSource, exportedAt = Date.now()): WorkspaceBackup {
  const workspace = { ...source.workspace } as Workspace & Record<string, unknown>;
  for (const key of ['folders', 'notebooks', 'notebookSections', 'notebookPages', 'canvasFiles']) delete workspace[key];
  const backup = {
    header: {
      version: BACKUP_VERSION,
      type: BACKUP_TYPE,
      exportedAt,
      workspaceName: source.workspace.name,
    },
    workspace,
    folders: source.folders,
    notebooks: source.notebooks,
    sections: source.sections,
    pages: source.pages,
    canvases: source.canvases,
    pagePayloads: source.pagePayloads,
    canvasPayloads: source.canvasPayloads,
    assets: source.assets ?? {},
    annotationPayloads: source.annotationPayloads ?? {},
    ...(source.customPageTemplates?.length ? { customPageTemplates: source.customPageTemplates } : {}),
    ...(source.studyData ? { studyData: source.studyData } : {}),
    ...(source.slideDecks?.length ? { slideDecks: source.slideDecks } : {}),
    ...(source.wordDocs?.length ? { wordDocs: source.wordDocs } : {}),
    ...(source.flashcards ? { flashcards: source.flashcards } : {}),
    ...(source.videoLectures ? { videoLectures: source.videoLectures } : {}),
  } satisfies WorkspaceBackup;
  return validateWorkspaceBackup(backup);
}

/** Remap every persisted identifier and relationship for a safe new restore. */
export function remapWorkspaceBackup(input: WorkspaceBackup, options: BackupRemapOptions = {}): WorkspaceBackup {
  const backup = validateWorkspaceBackup(input);
  let sequence = 0;
  const idFactory = options.idFactory ?? ((prefix: string) => `${prefix}-restored-${++sequence}`);
  const workspaceId = idFactory('ws');
  const folderIds = new Map(backup.folders.map(folder => [folder.id, idFactory('folder')]));
  const notebookIds = new Map(backup.notebooks.map(notebook => [notebook.id, idFactory('notebook')]));
  const sectionIds = new Map(backup.sections.map(section => [section.id, idFactory('section')]));
  const pageIds = new Map(backup.pages.map(page => [page.id, idFactory('page')]));
  const canvasIds = new Map(backup.canvases.map(canvas => [canvas.id, idFactory('canvas')]));
  const entities = new Map([[backup.workspace.id, workspaceId], ...folderIds, ...notebookIds, ...sectionIds, ...pageIds, ...canvasIds]);
  const assets = new Map([...new Set([...collectBackupAssetReferences(backup).keys(), ...Object.keys(backup.assets ?? {})])].map(id => [id, idFactory('asset')]));
  const blocks = new Map([...collectBackupBlockIds([backup.pagePayloads, backup.annotationPayloads, backup.canvasPayloads])].map(id => [id, idFactory('block')]));
  const now = options.now ?? Date.now();
  const userId = options.userId === undefined ? backup.workspace.userId ?? null : options.userId;
  const workspace = clone({ ...backup.workspace, id: workspaceId, name: options.workspaceName ?? `${backup.workspace.name} (Restored)`, userId, updatedAt: now, deletedAt: null, syncStatus: 'local', isSystem: false, systemType: undefined });
  const folders = backup.folders.map(folder => ({ ...remapBackupReferences(folder, entities, assets, blocks), id: folderIds.get(folder.id)!, userId }));
  const notebooks = backup.notebooks.map(notebook => ({ ...remapBackupReferences(notebook, entities, assets, blocks), id: notebookIds.get(notebook.id)!, userId }));
  const sections = backup.sections.map(section => ({ ...remapBackupReferences(section, entities, assets, blocks), id: sectionIds.get(section.id)!, userId }));
  const pages = backup.pages.map(page => ({ ...remapBackupReferences(page, entities, assets, blocks), id: pageIds.get(page.id)!, userId }));
  const canvases = backup.canvases.map(canvas => ({ ...remapBackupReferences(canvas, entities, assets, blocks), id: canvasIds.get(canvas.id)!, userId, isSystem: false, systemType: undefined }));
  const pagePayloads: Record<string, BackupPagePayload> = {};
  for (const page of backup.pages) pagePayloads[pageIds.get(page.id)!] = remapBackupReferences(clone(backup.pagePayloads[page.id]), entities, assets, blocks);
  const canvasPayloads: Record<string, CanvasData> = {};
  for (const canvas of backup.canvases) {
    const payload = remapBackupReferences(clone({ ...backup.canvasPayloads[canvas.id], userId, updatedAt: now }), entities, assets, blocks);
    payload.customBlocks = (payload.customBlocks ?? []).map(block => ({ ...block, userId }));
    canvasPayloads[canvasIds.get(canvas.id)!] = payload;
  }
  const annotationPayloads = Object.fromEntries(Object.values(backup.annotationPayloads ?? {}).map(annotation => [
    pdfAnnotationStorageId(pageIds.get(annotation.ownerPageId)!, annotation.sourcePage), remapBackupReferences(annotation, entities, assets, blocks),
  ]));
  const assetManifest = Object.fromEntries(Object.entries(backup.assets ?? {}).map(([id, asset]) => [assets.get(id)!, { ...asset, id: assets.get(id)!, ownerId: entities.get(asset.ownerId)! }]));
  const remappedStudyData = backup.studyData
    ? {
        sessions: backup.studyData.sessions.map((s) => ({
          ...clone(s),
          ...(s.notebookId && notebookIds.has(s.notebookId) ? { notebookId: notebookIds.get(s.notebookId)! } : {}),
        })),
        subjectGoals: backup.studyData.subjectGoals.map((g) => ({
          ...clone(g),
          ...(g.notebookId && notebookIds.has(g.notebookId) ? { notebookId: notebookIds.get(g.notebookId)! } : {}),
        })),
        studyTasks: backup.studyData.studyTasks.map((t) => ({
          ...clone(t),
          ...(t.notebookId && notebookIds.has(t.notebookId) ? { notebookId: notebookIds.get(t.notebookId)! } : {}),
        })),
      }
    : undefined;
  const workspaceIdMap = new Map([[backup.workspace.id, workspaceId]]);
  const entityMaps = { notebooks: notebookIds, sections: sectionIds, pages: pageIds };
  const slideDeckAdapter = getSlideDeckBackupAdapter();
  const remappedSlideDecks = backup.slideDecks
    ? (slideDeckAdapter
        ? slideDeckAdapter.remap(backup.slideDecks, workspaceIdMap, idFactory, now, entityMaps)
        : remapBackupReferences(clone(backup.slideDecks), entities, assets, blocks))
    : undefined;
  const wordDocAdapter = getWordDocBackupAdapter();
  const remappedWordDocs = backup.wordDocs
    ? (wordDocAdapter
        ? wordDocAdapter.remap(backup.wordDocs, workspaceIdMap, idFactory, now, entityMaps)
        : remapBackupReferences(clone(backup.wordDocs), entities, assets, blocks))
    : undefined;
  const flashcardsAdapter = getFlashcardsBackupAdapter();
  const remappedFlashcards = backup.flashcards
    ? (flashcardsAdapter
        ? flashcardsAdapter.remap(backup.flashcards, workspaceIdMap, idFactory, now, entityMaps)
        : remapBackupReferences(clone(backup.flashcards), entities, assets, blocks))
    : undefined;
  const videoAdapter = getVideoBackupAdapter();
  const remappedVideoLectures = backup.videoLectures
    ? (videoAdapter
        ? videoAdapter.remap(backup.videoLectures, workspaceIdMap, idFactory, now, entityMaps)
        : remapBackupReferences(clone(backup.videoLectures), entities, assets, blocks))
    : undefined;
  return validateWorkspaceBackup({ header: { ...backup.header, exportedAt: now, workspaceName: workspace.name }, workspace,
    folders, notebooks, sections, pages, canvases,
    pagePayloads, canvasPayloads, annotationPayloads, assets: assetManifest,
    ...(backup.customPageTemplates ? { customPageTemplates: clone(backup.customPageTemplates) } : {}),
    ...(remappedStudyData ? { studyData: remappedStudyData } : {}),
    ...(remappedSlideDecks ? { slideDecks: remappedSlideDecks } : {}),
    ...(remappedWordDocs ? { wordDocs: remappedWordDocs } : {}),
    ...(remappedFlashcards ? { flashcards: remappedFlashcards } : {}),
    ...(remappedVideoLectures ? { videoLectures: remappedVideoLectures } : {}) });
}

async function exportRawWorkspaceBackup(workspaceId: string, userId: string | null): Promise<BackupExportResult> {
  const runtime = globalThis as any;
  if (runtime.panvas?.backup) return runtime.panvas.backup.export(workspaceId);
  const { collectBrowserWorkspaceBackup } = await import('./backupBrowserStorage');
  const backup = await collectBrowserWorkspaceBackup(workspaceId, userId);
  const { listCustomTemplates } = await import('../templates/customTemplateService');
  const customPageTemplates = await listCustomTemplates();
  if (customPageTemplates.length > 0) backup.customPageTemplates = customPageTemplates;
  const { exportStudyBackupData } = await import('../studyStatsService');
  const studyData = await exportStudyBackupData();
  if (studyData) backup.studyData = studyData;
  return { backup };
}

export async function exportWorkspaceBackup(workspaceId: string, userId: string | null = null): Promise<BackupExportResult> {
  const runtime = globalThis as any;
  const exported = await exportRawWorkspaceBackup(workspaceId, userId);
  if (exported?.backup) {
    if (runtime.panvas?.backup) {
      const { hydrateNotebookParents, hydrateSectionParents } = await import('../storage/hierarchyLinksStore');
      exported.backup.notebooks = await hydrateNotebookParents(exported.backup.notebooks);
      exported.backup.sections = await hydrateSectionParents(exported.backup.sections);
    }
    const slideDeckAdapter = getSlideDeckBackupAdapter();
    if (slideDeckAdapter) {
      const decks = await slideDeckAdapter.exportForWorkspace(workspaceId);
      if (decks.length > 0) exported.backup.slideDecks = decks;
    }
    const wordDocAdapter = getWordDocBackupAdapter();
    if (wordDocAdapter) {
      const docs = await wordDocAdapter.exportForWorkspace(workspaceId);
      if (docs.length > 0) exported.backup.wordDocs = docs;
    }
    const flashcardsAdapter = getFlashcardsBackupAdapter();
    if (flashcardsAdapter) {
      const fc = await flashcardsAdapter.exportForWorkspace(workspaceId);
      if (fc && (fc.decks.length > 0 || fc.cards.length > 0)) exported.backup.flashcards = fc;
    }
    const videoAdapter = getVideoBackupAdapter();
    if (videoAdapter) {
      const vl = await videoAdapter.exportForWorkspace(workspaceId);
      if (vl && (vl.videos.length > 0 || vl.timestamps.length > 0)) exported.backup.videoLectures = vl;
    }
  }
  return exported;
}

export async function importWorkspaceBackup(input: string | WorkspaceBackup, userId: string | null = null): Promise<BackupImportResult> {
  const backup = parseWorkspaceBackup(input);
  const runtime = globalThis as any;
  const result = runtime.panvas?.backup
    ? await runtime.panvas.backup.import(backup)
    : await (await import('./backupBrowserStorage')).restoreBrowserWorkspaceBackup(backup, userId);
  if (runtime.panvas?.backup && result?.workspaceId) {
    const hasNested = backup.notebooks.some(n => n.parentNotebookId) || backup.sections.some(s => s.parentSectionId);
    if (hasNested) {
      const { setNotebookParentLink, setSectionParentLink } = await import('../storage/hierarchyLinksStore');
      const [restoredNbs, restoredSecs] = await Promise.all([
        runtime.panvas.notebook.getAll(result.workspaceId),
        runtime.panvas.notebookSection.getAll(result.workspaceId),
      ]);
      for (const nb of restoredNbs as Notebook[]) {
        if (nb.parentNotebookId) await setNotebookParentLink(nb.id, nb.parentNotebookId);
      }
      for (const sec of restoredSecs as NotebookSection[]) {
        if (sec.parentSectionId) await setSectionParentLink(sec.id, sec.parentSectionId);
      }
    }
  }
  if (backup.customPageTemplates?.length) {
    const { importCustomTemplates } = await import('../templates/customTemplateService');
    await importCustomTemplates(backup.customPageTemplates);
  }
  if (backup.studyData) {
    const { importStudyBackupData } = await import('../studyStatsService');
    await importStudyBackupData(backup.studyData);
  }
  const slideDeckAdapter = getSlideDeckBackupAdapter();
  if (backup.slideDecks?.length && slideDeckAdapter && result?.workspaceId) {
    let seq = 0;
    const remappedDecks = slideDeckAdapter.remap(
      backup.slideDecks,
      new Map([[backup.workspace.id, result.workspaceId]]),
      (prefix) => `${prefix}-${result.workspaceId}-${++seq}`,
      Date.now(),
    );
    await slideDeckAdapter.importForWorkspace(remappedDecks);
  }
  const wordDocAdapter = getWordDocBackupAdapter();
  if (backup.wordDocs?.length && wordDocAdapter && result?.workspaceId) {
    let seq = 0;
    const remappedDocs = wordDocAdapter.remap(
      backup.wordDocs,
      new Map([[backup.workspace.id, result.workspaceId]]),
      (prefix) => `${prefix}-${result.workspaceId}-${++seq}`,
      Date.now(),
    );
    await wordDocAdapter.importForWorkspace(remappedDocs);
  }
  const flashcardsAdapter = getFlashcardsBackupAdapter();
  if (backup.flashcards && flashcardsAdapter && result?.workspaceId) {
    let seq = 0;
    const remappedFlashcards = flashcardsAdapter.remap(
      backup.flashcards,
      new Map([[backup.workspace.id, result.workspaceId]]),
      (prefix) => `${prefix}-${result.workspaceId}-${++seq}`,
      Date.now(),
    );
    await flashcardsAdapter.importForWorkspace(remappedFlashcards);
  }
  const videoAdapter = getVideoBackupAdapter();
  if (backup.videoLectures && videoAdapter && result?.workspaceId) {
    let seq = 0;
    const remappedVideos = videoAdapter.remap(
      backup.videoLectures,
      new Map([[backup.workspace.id, result.workspaceId]]),
      (prefix) => `${prefix}-${result.workspaceId}-${++seq}`,
      Date.now(),
    );
    await videoAdapter.importForWorkspace(remappedVideos);
  }
  return result;
}

export async function importWorkspaceBackupFromDialog(): Promise<(BackupImportResult & { canceled?: false }) | { canceled: true }> {
  const runtime = globalThis as any;
  if (!runtime.panvas?.backup?.importDialog) throw new Error('Native backup import is unavailable.');
  return runtime.panvas.backup.importDialog();
}

export function describeBackupError(error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  const detail = message.match(/(?:Invalid Panvas backup:|Invalid backup asset|Backup asset|Backup is incomplete:|Backup cannot complete:|Backup assets|Backup file|Restored asset|Storage root changed)[^\r\n]{0,220}/)?.[0];
  return detail ?? 'The workspace backup could not be completed. No existing workspace was changed.';
}
