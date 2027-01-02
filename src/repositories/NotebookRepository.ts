import * as notebookDB from '@/database/notebookDB';
import Dexie from 'dexie';
import type { Notebook, NotebookPage, NotebookPropertyBatchSnapshot, NotebookSection, PagePropertySet, NotebookCover, PdfPageState } from '@/types/notebook';
import { db } from '@/database/schema';
import { queuePageSearchSave, type PageSearchSaveContext } from '@/services/search/searchIndexEvents';
import { clearAncestorDeletion } from '@/services/library/trashModel';
import { recordLocalChangeDetached } from '@/services/cloudsync/recordLocalChange';
import { parsePdfAnnotationStorageId } from '@/lib/pdfAnnotationStorage';
import { gate0Profiler } from '@/dev/gate0Profiler';
import { saveLargeDrawingOffThread } from '@/services/storage/drawingSaveWorkerClient';
import { drawingSnapshotJson } from '@/services/storage/drawingSnapshotJson';
import {
  backfillLegacyHierarchyLinksToDisk as backfillHierarchyLinksInStore,
  deleteHierarchyLinks,
  hydrateNotebookParents,
  hydrateSectionParents,
  setNotebookParentLink,
  setSectionParentLink,
} from '@/services/storage/hierarchyLinksStore';
import { getDescendantNotebookIds, getDescendantSectionIds } from '@/lib/hierarchyTree';

export async function backfillLegacyHierarchyLinksToDisk(
  rawNotebooks: readonly Notebook[],
  rawSections: readonly NotebookSection[],
  options?: { sectionWorkspaceIds?: ReadonlyMap<string, string> },
): Promise<{ notebooksBackfilled: number; sectionsBackfilled: number }> {
  const api = typeof window !== 'undefined' ? window.panvas : undefined;
  if (!api) return { notebooksBackfilled: 0, sectionsBackfilled: 0 };
  return backfillHierarchyLinksInStore(rawNotebooks, rawSections, {
    api,
    sectionWorkspaceIds: options?.sectionWorkspaceIds,
    onBackfilled: (change) => {
      recordLocalChangeDetached({
        entityType: change.entityType,
        entityId: change.entityId,
        workspaceId: change.workspaceId,
        operation: 'update',
        payload: change.entityType === 'notebook'
          ? { parentNotebookId: change.parentId }
          : { parentSectionId: change.parentId },
      });
    },
  });
}

export class NotebookRepository {
  async getAll(userId: string | null): Promise<Notebook[]> {
    if (typeof window !== 'undefined' && window.panvas) {
      const workspaces = await window.panvas.workspace.getAll();
      let all: Notebook[] = [];
      for (const ws of workspaces.filter((workspace: any) => !workspace.deletedAt)) {
        const items = await window.panvas.notebook.getAll(ws.id);
        all = all.concat(items.filter((n: any) => !n.deletedAt));
      }
      void backfillLegacyHierarchyLinksToDisk(all, []);
      return hydrateNotebookParents(all);
    }
    return notebookDB.getNotebooks(userId);
  }
  
  async getSections(userId: string | null): Promise<NotebookSection[]> {
    if (typeof window !== 'undefined' && window.panvas) {
      const workspaces = await window.panvas.workspace.getAll();
      let all: NotebookSection[] = [];
      const sectionWorkspaceIds = new Map<string, string>();
      for (const ws of workspaces.filter((workspace: any) => !workspace.deletedAt)) {
        const items = await window.panvas.notebookSection.getAll(ws.id);
        const liveItems = items.filter((s: any) => !s.deletedAt);
        for (const item of liveItems) sectionWorkspaceIds.set(item.id, ws.id);
        all = all.concat(liveItems);
      }
      void backfillLegacyHierarchyLinksToDisk([], all, { sectionWorkspaceIds });
      return hydrateSectionParents(all);
    }
    return notebookDB.getSections(userId);
  }
  
  async getPages(userId: string | null): Promise<NotebookPage[]> {
    if (typeof window !== 'undefined' && window.panvas) {
      const workspaces = await window.panvas.workspace.getAll();
      let all: NotebookPage[] = [];
      for (const ws of workspaces.filter((workspace: any) => !workspace.deletedAt)) {
        const items = await window.panvas.notebookPage.getAll(ws.id);
        all = all.concat(items.filter((p: any) => !p.deletedAt));
      }
      return all;
    }
    return notebookDB.getPages(userId);
  }

  async create(
    userId: string | null,
    workspaceId: string,
    folderId: string | null,
    name: string,
    parentNotebookId: string | null = null,
  ): Promise<Notebook> {
    if (typeof window !== 'undefined' && window.panvas) {
      const created = await window.panvas.notebook.create(workspaceId, name, folderId, undefined, parentNotebookId ?? null);
      if (parentNotebookId) {
        await setNotebookParentLink(created.id, parentNotebookId);
      }
      return { ...created, parentNotebookId: parentNotebookId ?? null };
    }
    return notebookDB.createNotebook(userId, workspaceId, folderId, name, parentNotebookId ?? null);
  }
  async createSection(
    userId: string | null,
    workspaceId: string,
    notebookId: string,
    name: string,
    parentSectionId: string | null = null,
  ): Promise<NotebookSection> {
    if (typeof window !== 'undefined' && window.panvas) {
      const created = await window.panvas.notebookSection.create(workspaceId, notebookId, name, parentSectionId ?? null);
      if (parentSectionId) {
        await setSectionParentLink(created.id, parentSectionId);
      }
      return { ...created, parentSectionId: parentSectionId ?? null };
    }
    return notebookDB.createSection(userId, notebookId, name, parentSectionId ?? null);
  }
  async createPage(userId: string | null, workspaceId: string, notebookId: string, sectionId: string, title: string, type: 'default' | 'pdf' = 'default', pdfDataId?: string, titleProvenance?: 'default' | 'custom'): Promise<NotebookPage> {
    if (typeof window !== 'undefined' && window.panvas) {
      if (titleProvenance !== undefined) {
        return window.panvas.notebookPage.create(workspaceId, notebookId, sectionId, title, type, pdfDataId, titleProvenance);
      }
      return window.panvas.notebookPage.create(workspaceId, notebookId, sectionId, title, type, pdfDataId);
    }
    return notebookDB.createPage(userId, notebookId, sectionId, title, type, pdfDataId, titleProvenance);
  }
  
  // Soft-deleted entities are restored by clearing deletedAt. Content and
  // drawing files were never removed, so no further recovery is needed.
  async restoreEntity(workspaceId: string, id: string, kind: 'notebook' | 'section' | 'page'): Promise<void> {
    if (typeof window !== 'undefined' && window.panvas) {
      if (kind === 'notebook') {
        const [activeNbs, trash] = await Promise.all([
          window.panvas.notebook.getAll(workspaceId),
          window.panvas.trash.getAll(workspaceId),
        ]);
        const allNotebooks = await hydrateNotebookParents([...activeNbs, ...(trash.notebooks ?? [])]);
        const target = allNotebooks.find(n => n.id === id);
        const clearOrphanParent = Boolean(target?.parentNotebookId && !allNotebooks.some(n => n.id === target.parentNotebookId));
        if (clearOrphanParent) {
          await setNotebookParentLink(id, null);
        }
        await window.panvas.notebook.update(
          workspaceId,
          id,
          clearOrphanParent ? { deletedAt: null, parentNotebookId: null } : { deletedAt: null },
        );
        const descendantIds = getDescendantNotebookIds(id, allNotebooks);
        for (const descId of descendantIds) {
          const desc = allNotebooks.find(n => n.id === descId);
          if (desc?.deletedAt && (desc.deletedByAncestorId === id || (target?.deletedAt != null && desc.deletedAt === target.deletedAt))) {
            await window.panvas.notebook.update(workspaceId, descId, { deletedAt: null });
          }
        }
      } else if (kind === 'section') {
        const [activeSecs, trash] = await Promise.all([
          window.panvas.notebookSection.getAll(workspaceId),
          window.panvas.trash.getAll(workspaceId),
        ]);
        const allSections = await hydrateSectionParents([...activeSecs, ...(trash.sections ?? [])]);
        const target = allSections.find(s => s.id === id);
        const clearOrphanParent = Boolean(target?.parentSectionId && !allSections.some(s => s.id === target.parentSectionId));
        if (clearOrphanParent) {
          await setSectionParentLink(id, null);
        }
        await window.panvas.notebookSection.update(
          workspaceId,
          id,
          clearOrphanParent ? { deletedAt: null, parentSectionId: null } : { deletedAt: null },
        );
        const descendantIds = getDescendantSectionIds(id, allSections);
        for (const descId of descendantIds) {
          const desc = allSections.find(s => s.id === descId);
          if (desc?.deletedAt && (desc.deletedByAncestorId === id || (target?.deletedAt != null && desc.deletedAt === target.deletedAt))) {
            await window.panvas.notebookSection.update(workspaceId, descId, { deletedAt: null });
          }
        }
      } else {
        await window.panvas.notebookPage.update(workspaceId, id, { deletedAt: null });
      }
      return;
    }
    const { db } = await import('@/database/schema');
    const now = Date.now();
    await db.transaction('rw', [db.notebooks, db.notebookSections, db.notebookPages, db.canvasFiles], async () => {
      if (kind === 'notebook') {
        const notebook = await db.notebooks.get(id);
        if (!notebook) return;
        const notebookDeletedAt = notebook.deletedAt;
        if (notebook.parentNotebookId && !(await db.notebooks.get(notebook.parentNotebookId))) {
          notebook.parentNotebookId = null;
        }
        notebook.deletedAt = null;
        notebook.updatedAt = now;
        delete notebook.deletedByAncestorId;
        await db.notebooks.put(notebook);

        const wsNotebooks = await db.notebooks.where('workspaceId').equals(notebook.workspaceId).toArray();
        const descendantNbIds = getDescendantNotebookIds(id, wsNotebooks);
        for (const descId of descendantNbIds) {
          const desc = wsNotebooks.find(n => n.id === descId);
          if (desc) {
            clearAncestorDeletion(desc, id, now, notebookDeletedAt);
            await db.notebooks.put(desc);
          }
        }
        const allNbIds = new Set([id, ...descendantNbIds]);
        const sections = await db.notebookSections.filter(section => allNbIds.has(section.notebookId)).toArray();
        for (const section of sections) { clearAncestorDeletion(section, id, now, notebookDeletedAt); await db.notebookSections.put(section); }
        const pages = await db.notebookPages.filter(page => allNbIds.has(page.notebookId)).toArray();
        for (const page of pages) { clearAncestorDeletion(page, id, now, notebookDeletedAt); await db.notebookPages.put(page); }
        const canvases = await db.canvasFiles.filter(canvas => canvas.notebookId != null && allNbIds.has(canvas.notebookId)).toArray();
        for (const canvas of canvases) { clearAncestorDeletion(canvas, id, now, notebookDeletedAt); await db.canvasFiles.put(canvas); }
      } else if (kind === 'section') {
        const section = await db.notebookSections.get(id);
        if (!section) return;
        const sectionDeletedAt = section.deletedAt;
        if (section.parentSectionId && !(await db.notebookSections.get(section.parentSectionId))) {
          section.parentSectionId = null;
        }
        section.deletedAt = null;
        section.updatedAt = now;
        delete section.deletedByAncestorId;
        await db.notebookSections.put(section);

        const nbSections = await db.notebookSections.where('notebookId').equals(section.notebookId).toArray();
        const descendantSecIds = getDescendantSectionIds(id, nbSections);
        for (const descId of descendantSecIds) {
          const desc = nbSections.find(s => s.id === descId);
          if (desc) {
            clearAncestorDeletion(desc, id, now, sectionDeletedAt);
            await db.notebookSections.put(desc);
          }
        }
        const allSecIds = new Set([id, ...descendantSecIds]);
        const pages = await db.notebookPages.filter(page => allSecIds.has(page.sectionId)).toArray();
        for (const page of pages) { clearAncestorDeletion(page, id, now, sectionDeletedAt); await db.notebookPages.put(page); }
        const canvases = await db.canvasFiles.filter(canvas => canvas.sectionId != null && allSecIds.has(canvas.sectionId)).toArray();
        for (const canvas of canvases) { clearAncestorDeletion(canvas, id, now, sectionDeletedAt); await db.canvasFiles.put(canvas); }
      } else {
        const page = await db.notebookPages.get(id);
        if (!page) return;
        page.deletedAt = null;
        page.updatedAt = now;
        delete page.deletedByAncestorId;
        await db.notebookPages.put(page);
      }
    });
  }

  async permanentlyDeleteEntity(workspaceId: string, id: string, kind: 'notebook' | 'section' | 'page'): Promise<void> {
    if (typeof window !== 'undefined' && window.panvas) {
      if (kind === 'notebook') {
        const [activeNbs, activeSecs, trash] = await Promise.all([
          window.panvas.notebook.getAll(workspaceId),
          window.panvas.notebookSection.getAll(workspaceId),
          window.panvas.trash.getAll(workspaceId),
        ]);
        const allNotebooks = await hydrateNotebookParents([...activeNbs, ...(trash.notebooks ?? [])]);
        const descendantIds = getDescendantNotebookIds(id, allNotebooks);
        const deletedDescIds = descendantIds.filter(descId => Boolean(allNotebooks.find(n => n.id === descId)?.deletedAt));
        const survivingChildren = allNotebooks.filter(n => !n.deletedAt && n.parentNotebookId === id);
        for (const child of survivingChildren) {
          await setNotebookParentLink(child.id, null);
          await window.panvas.notebook.update(workspaceId, child.id, { parentNotebookId: null });
        }
        for (const descId of [...deletedDescIds].reverse()) {
          try { await window.panvas.trash.permanentlyDelete(workspaceId, descId, 'notebook'); } catch { /* already purged */ }
        }
        await window.panvas.trash.permanentlyDelete(workspaceId, id, 'notebook');
        const purgedNbIds = new Set([id, ...deletedDescIds]);
        const purgedSecIds = [...activeSecs, ...(trash.sections ?? [])].filter(s => purgedNbIds.has(s.notebookId)).map(s => s.id);
        await deleteHierarchyLinks('notebook', [...purgedNbIds]);
        await deleteHierarchyLinks('section', purgedSecIds);
      } else if (kind === 'section') {
        const [activeSecs, trash] = await Promise.all([
          window.panvas.notebookSection.getAll(workspaceId),
          window.panvas.trash.getAll(workspaceId),
        ]);
        const allSections = await hydrateSectionParents([...activeSecs, ...(trash.sections ?? [])]);
        const descendantIds = getDescendantSectionIds(id, allSections);
        const deletedDescIds = descendantIds.filter(descId => Boolean(allSections.find(s => s.id === descId)?.deletedAt));
        const survivingChildren = allSections.filter(s => !s.deletedAt && s.parentSectionId === id);
        for (const child of survivingChildren) {
          await setSectionParentLink(child.id, null);
          await window.panvas.notebookSection.update(workspaceId, child.id, { parentSectionId: null });
        }
        for (const descId of [...deletedDescIds].reverse()) {
          try { await window.panvas.trash.permanentlyDelete(workspaceId, descId, 'section'); } catch { /* already purged */ }
        }
        await window.panvas.trash.permanentlyDelete(workspaceId, id, 'section');
        await deleteHierarchyLinks('section', [id, ...deletedDescIds]);
      } else {
        await window.panvas.trash.permanentlyDelete(workspaceId, id, kind);
      }
      return;
    }
    const { db } = await import('@/database/schema');
    const purgedNotebookIds: string[] = [];
    const purgedSectionIds: string[] = [];
    await db.transaction('rw', [
      db.notebooks, db.notebookSections, db.notebookPages, db.canvasFiles,
      db.canvasData, db.customBlocks, db.pdfFiles, db.imageFiles,
      db.notebookPageContents, db.notebookPageDrawings,
    ], async () => {
      if (kind === 'notebook') {
        const target = await db.notebooks.get(id);
        const wsId = target?.workspaceId ?? workspaceId;
        const wsNotebooks = await db.notebooks.where('workspaceId').equals(wsId).toArray();
        const descendantIds = getDescendantNotebookIds(id, wsNotebooks);
        const deletedDescIds = descendantIds.filter(descId => Boolean(wsNotebooks.find(n => n.id === descId)?.deletedAt));
        for (const nb of wsNotebooks) {
          if (!nb.deletedAt && nb.parentNotebookId === id) {
            await db.notebooks.update(nb.id, { parentNotebookId: null });
          }
        }
        const purgeNbIds = new Set([id, ...deletedDescIds]);
        purgedNotebookIds.push(...purgeNbIds);
        for (const nbId of purgeNbIds) await db.notebooks.delete(nbId);

        const sections = await db.notebookSections.filter(section => purgeNbIds.has(section.notebookId)).toArray();
        for (const section of sections) {
          purgedSectionIds.push(section.id);
          await db.notebookSections.delete(section.id);
        }
        const pages = await db.notebookPages.filter(page => purgeNbIds.has(page.notebookId)).toArray();
        for (const page of pages) {
          await db.notebookPageContents.delete(page.id);
          await db.notebookPageDrawings.delete(page.id);
          await db.notebookPages.delete(page.id);
        }
        const canvases = await db.canvasFiles.filter(canvas => canvas.notebookId != null && purgeNbIds.has(canvas.notebookId)).toArray();
        for (const canvas of canvases) {
          await db.canvasData.delete(canvas.id);
          await db.customBlocks.where('canvasFileId').equals(canvas.id).delete();
          await db.pdfFiles.where('canvasFileId').equals(canvas.id).delete();
          await db.imageFiles.where('canvasFileId').equals(canvas.id).delete();
          await db.canvasFiles.delete(canvas.id);
        }
      } else if (kind === 'section') {
        const target = await db.notebookSections.get(id);
        const nbSections = target
          ? await db.notebookSections.where('notebookId').equals(target.notebookId).toArray()
          : [];
        const descendantIds = getDescendantSectionIds(id, nbSections);
        const deletedDescIds = descendantIds.filter(descId => Boolean(nbSections.find(s => s.id === descId)?.deletedAt));
        for (const sec of nbSections) {
          if (!sec.deletedAt && sec.parentSectionId === id) {
            await db.notebookSections.update(sec.id, { parentSectionId: null });
          }
        }
        const purgeSecIds = new Set([id, ...deletedDescIds]);
        purgedSectionIds.push(...purgeSecIds);
        for (const secId of purgeSecIds) await db.notebookSections.delete(secId);

        const pages = await db.notebookPages.filter(page => purgeSecIds.has(page.sectionId)).toArray();
        for (const page of pages) {
          await db.notebookPageContents.delete(page.id);
          await db.notebookPageDrawings.delete(page.id);
          await db.notebookPages.delete(page.id);
        }
        const canvases = await db.canvasFiles.filter(canvas => canvas.sectionId != null && purgeSecIds.has(canvas.sectionId)).toArray();
        for (const canvas of canvases) {
          await db.canvasData.delete(canvas.id);
          await db.customBlocks.where('canvasFileId').equals(canvas.id).delete();
          await db.pdfFiles.where('canvasFileId').equals(canvas.id).delete();
          await db.imageFiles.where('canvasFileId').equals(canvas.id).delete();
          await db.canvasFiles.delete(canvas.id);
        }
      } else {
        await db.notebookPageContents.delete(id);
        await db.notebookPageDrawings.delete(id);
        await db.notebookPages.delete(id);
      }
    });
    await deleteHierarchyLinks('notebook', purgedNotebookIds);
    await deleteHierarchyLinks('section', purgedSectionIds);
  }

  async savePageData(workspaceId: string, notebookId: string, pageId: string, data: any): Promise<void> {
    if (typeof window !== 'undefined' && window.panvas?.notebook) {
      await window.panvas.notebook.savePage(workspaceId, notebookId, pageId, data);
    } else {
      await notebookDB.savePageData(workspaceId, notebookId, pageId, data);
    }
    recordLocalChangeDetached({ entityType: 'pageContent', entityId: pageId, workspaceId, operation: 'update', payload: data });
    queuePageSearchSave({ workspaceId, notebookId, pageId, kind: 'content', data });
  }

  async loadPageData(workspaceId: string, notebookId: string, pageId: string): Promise<any> {
    if (typeof window !== 'undefined' && window.panvas?.notebook) {
      return window.panvas.notebook.loadPage(workspaceId, notebookId, pageId);
    }
    return notebookDB.loadPageData(workspaceId, notebookId, pageId);
  }

  async saveDrawingData(workspaceId: string, notebookId: string, pageId: string, data: any, searchContext?: PageSearchSaveContext): Promise<void> {
    let effectiveNotebookId = notebookId;
    let effectiveWorkspaceId = workspaceId;
    const canonicalPageId = searchContext?.pdfOwnerPageId || parsePdfAnnotationStorageId(pageId)?.ownerPageId || pageId;
    if (typeof window !== 'undefined') {
      try {
        const { useWorkspaceStore } = await import('@/stores/workspaceStore');
        const state = useWorkspaceStore.getState();
        const foundPage = state.notebookPages?.find(p => p.id === canonicalPageId);
        if (foundPage?.notebookId) {
          effectiveNotebookId = foundPage.notebookId;
          const foundNotebook = state.notebooks?.find(n => n.id === effectiveNotebookId);
          if (foundNotebook?.workspaceId) effectiveWorkspaceId = foundNotebook.workspaceId;
        }
      } catch { /* store fallback */ }
    }
    if (typeof window !== 'undefined' && window.panvas?.notebook) {
      if (window.panvas.notebook.saveDrawingJson) await window.panvas.notebook.saveDrawingJson(effectiveWorkspaceId, effectiveNotebookId, pageId, drawingSnapshotJson(data));
      else await window.panvas.notebook.saveDrawing(effectiveWorkspaceId, effectiveNotebookId, pageId, data);
    } else {
      if (Dexie.currentTransaction || !await saveLargeDrawingOffThread(effectiveWorkspaceId, effectiveNotebookId, pageId, drawingSnapshotJson(data))) {
        await notebookDB.saveDrawingData(effectiveWorkspaceId, effectiveNotebookId, pageId, data);
      }
    }
    recordLocalChangeDetached({ entityType: 'pageDrawing', entityId: pageId, workspaceId: effectiveWorkspaceId, operation: 'update', payload: data });
    queuePageSearchSave({ workspaceId: effectiveWorkspaceId, notebookId: effectiveNotebookId, pageId, kind: 'drawing', data, ...searchContext });
  }

  async loadDrawingData(workspaceId: string, notebookId: string, pageId: string): Promise<any> {
    const startedAt = gate0Profiler.isEnabled() ? performance.now() : 0;
    if (typeof window !== 'undefined' && window.panvas?.notebook) {
      const result = window.panvas.notebook.loadDrawingJson
        ? await window.panvas.notebook.loadDrawingJson(workspaceId, notebookId, pageId).then(json => json === null ? null : JSON.parse(json))
        : await window.panvas.notebook.loadDrawing(workspaceId, notebookId, pageId);
      if (startedAt) gate0Profiler.event('notebook-repository-read', performance.now() - startedAt, { pageId, source: 'electron' });
      return result;
    }
    const result = await notebookDB.loadDrawingData(workspaceId, notebookId, pageId);
    if (startedAt) gate0Profiler.event('notebook-repository-read', performance.now() - startedAt, { pageId, source: 'dexie' });
    return result;
  }

  async setNotebookPageDefaults(workspaceId: string, notebookId: string, updates: PagePropertySet): Promise<void> {
    if (typeof window !== 'undefined' && window.panvas) {
      await window.panvas.notebook.update(workspaceId, notebookId, { defaultPageProperties: updates });
      return;
    }
    return notebookDB.setNotebookPageDefaults(notebookId, updates);
  }

  async setPagePropertyOverrides(workspaceId: string, pageId: string, overrides: Partial<PagePropertySet>): Promise<void> {
    if (typeof window !== 'undefined' && window.panvas) {
      await window.panvas.notebookPage.update(workspaceId, pageId, { pagePropertyOverrides: overrides });
      return;
    }
    return notebookDB.setPagePropertyOverrides(pageId, overrides);
  }

  async setPdfPageState(workspaceId: string, pageId: string, pdfPageState: PdfPageState): Promise<void> {
    if (typeof window !== 'undefined' && window.panvas) {
      await window.panvas.notebookPage.update(workspaceId, pageId, { pdfPageState });
      return;
    }
    return notebookDB.setPdfPageState(pageId, pdfPageState);
  }

  async applyPageDefaults(workspaceId: string, notebookId: string, updates: Partial<PagePropertySet>): Promise<NotebookPropertyBatchSnapshot> {
    if (typeof window !== 'undefined' && window.panvas) {
      return window.panvas.notebook.applyPageDefaults(workspaceId, notebookId, updates);
    }
    return notebookDB.applyPageDefaultsToNotebook(notebookId, updates);
  }

  async restorePageDefaults(workspaceId: string, snapshot: NotebookPropertyBatchSnapshot): Promise<void> {
    if (typeof window !== 'undefined' && window.panvas) {
      await window.panvas.notebook.restorePageDefaults(workspaceId, snapshot);
      return;
    }
    return notebookDB.restorePageDefaultsSnapshot(snapshot);
  }
  
  async toggleExpanded(workspaceId: string, id: string, isExpanded: boolean): Promise<void> { 
    if (typeof window !== 'undefined' && window.panvas) {
      await window.panvas.notebook.update(workspaceId, id, { isExpanded });
      return;
    }
    return notebookDB.toggleNotebookExpanded(id); 
  }

  async togglePin(workspaceId: string, id: string, isPinned: boolean): Promise<void> {
    if (typeof window !== 'undefined' && window.panvas) {
      await window.panvas.notebook.update(workspaceId, id, { isPinned });
      return;
    }
    return notebookDB.toggleNotebookPin(id, isPinned);
  }

  async updateLastOpened(workspaceId: string, id: string, openedAt = Date.now()): Promise<void> {
    if (typeof window !== 'undefined' && window.panvas) {
      await window.panvas.notebook.update(workspaceId, id, { lastOpenedAt: openedAt });
      return;
    }
    return notebookDB.updateNotebookLastOpened(id, openedAt);
  }

  async updatePageLastOpened(workspaceId: string, pageId: string, openedAt = Date.now()): Promise<void> {
    if (typeof window !== 'undefined' && window.panvas) {
      await window.panvas.notebookPage.update(workspaceId, pageId, { lastOpenedAt: openedAt });
      return;
    }
    return notebookDB.updatePageLastOpened(pageId, openedAt);
  }
  
  async toggleSectionExpanded(workspaceId: string, id: string, isExpanded: boolean): Promise<void> { 
    if (typeof window !== 'undefined' && window.panvas) {
      await window.panvas.notebookSection.update(workspaceId, id, { isExpanded });
      return;
    }
    return notebookDB.toggleSectionExpanded(id); 
  }
  
  async rename(workspaceId: string, id: string, name: string): Promise<void> { 
    if (typeof window !== 'undefined' && window.panvas) {
      await window.panvas.notebook.update(workspaceId, id, { name });
      return;
    }
    return notebookDB.renameNotebook(id, name); 
  }

  async updateCover(workspaceId: string, id: string, cover: NotebookCover): Promise<void> {
    if (typeof window !== 'undefined' && window.panvas) {
      await window.panvas.notebook.update(workspaceId, id, { cover });
      return;
    }
    return notebookDB.updateNotebookCover(id, cover);
  }
  
  async renameSection(workspaceId: string, id: string, name: string): Promise<void> { 
    if (typeof window !== 'undefined' && window.panvas) {
      await window.panvas.notebookSection.update(workspaceId, id, { name });
      return;
    }
    return notebookDB.renameSection(id, name); 
  }
  
  async renamePage(workspaceId: string, id: string, title: string, titleProvenance?: 'default' | 'custom'): Promise<void> { 
    if (typeof window !== 'undefined' && window.panvas) {
      await window.panvas.notebookPage.update(workspaceId, id, titleProvenance ? { title, titleProvenance } : { title });
      return;
    }
    return notebookDB.renamePage(id, title, titleProvenance); 
  }
  
  async delete(workspaceId: string, id: string): Promise<void> {
    if (typeof window !== 'undefined' && window.panvas) {
      const notebooks = await hydrateNotebookParents(await window.panvas.notebook.getAll(workspaceId));
      const descendantIds = getDescendantNotebookIds(id, notebooks.filter(n => !n.deletedAt));
      for (const descId of [...descendantIds].reverse()) {
        await window.panvas.notebook.delete(workspaceId, descId);
      }
      await window.panvas.notebook.delete(workspaceId, id);
      return;
    }
    return notebookDB.deleteNotebook(id);
  }
  
  async deleteSection(workspaceId: string, id: string): Promise<void> {
    if (typeof window !== 'undefined' && window.panvas) {
      const sections = await hydrateSectionParents(await window.panvas.notebookSection.getAll(workspaceId));
      const descendantIds = getDescendantSectionIds(id, sections.filter(s => !s.deletedAt));
      for (const descId of [...descendantIds].reverse()) {
        await window.panvas.notebookSection.delete(workspaceId, descId);
      }
      await window.panvas.notebookSection.delete(workspaceId, id);
      return;
    }
    return notebookDB.deleteSection(id);
  }
  
  async deletePage(workspaceId: string, id: string): Promise<void> { 
    if (typeof window !== 'undefined' && window.panvas) {
      await window.panvas.notebookPage.delete(workspaceId, id);
      return;
    }
    return notebookDB.deletePage(id); 
  }
  
  async move(id: string, workspaceId: string, folderId: string | null, parentNotebookId?: string | null): Promise<void> {
    if (typeof window !== 'undefined' && window.panvas) {
      const notebooks = await hydrateNotebookParents(await window.panvas.notebook.getAll(workspaceId));
      const target = notebooks.find(n => n.id === id);
      const nextParentNotebookId = parentNotebookId !== undefined ? (parentNotebookId ?? null) : undefined;
      await window.panvas.notebook.update(workspaceId, id, {
        workspaceId,
        folderId,
        ...(nextParentNotebookId !== undefined ? { parentNotebookId: nextParentNotebookId } : {}),
      });
      if (nextParentNotebookId !== undefined) {
        await setNotebookParentLink(id, nextParentNotebookId);
      }
      if (target && target.folderId !== folderId) {
        const descendantIds = getDescendantNotebookIds(id, notebooks.filter(n => !n.deletedAt));
        for (const descId of descendantIds) {
          await window.panvas.notebook.update(workspaceId, descId, { workspaceId, folderId });
        }
      }
      return;
    }
    return notebookDB.moveNotebook(id, workspaceId, folderId, parentNotebookId);
  }

  async moveSection(id: string, workspaceId: string, notebookId: string, parentSectionId?: string | null): Promise<void> {
    if (typeof window !== 'undefined' && window.panvas) {
      const sections = await hydrateSectionParents(await window.panvas.notebookSection.getAll(workspaceId));
      const target = sections.find(s => s.id === id);
      const nextParentSectionId = parentSectionId !== undefined
        ? (parentSectionId ?? null)
        : (target && target.notebookId !== notebookId ? null : undefined);
      await window.panvas.notebookSection.update(workspaceId, id, {
        notebookId,
        ...(nextParentSectionId !== undefined ? { parentSectionId: nextParentSectionId } : {}),
      });
      if (nextParentSectionId !== undefined) {
        await setSectionParentLink(id, nextParentSectionId);
      }
      if (target && target.notebookId !== notebookId) {
        const descendantIds = getDescendantSectionIds(id, sections.filter(s => !s.deletedAt));
        for (const descId of descendantIds) {
          await window.panvas.notebookSection.update(workspaceId, descId, { notebookId });
        }
      }
      return;
    }
    return notebookDB.moveSection(id, notebookId, parentSectionId);
  }

  async movePage(id: string, workspaceId: string, sectionId: string): Promise<void> {
    if (typeof window !== 'undefined' && window.panvas) {
      await window.panvas.notebookPage.update(workspaceId, id, { sectionId });
      return;
    }
    return notebookDB.movePage(id, sectionId);
  }
}

export const notebookRepository = new NotebookRepository();
