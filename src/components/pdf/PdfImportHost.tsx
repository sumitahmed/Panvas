import React, { useEffect, useRef } from 'react';
import { useLocation } from 'wouter';
import { useWorkspaceStore } from '@/stores/workspaceStore';
import { useAuthStore } from '@/stores/authStore';
import { useUIStore } from '@/stores/uiStore';

async function resolveSectionTargetForNotebook(
  workspaceId: string,
  userId: string | null,
  notebookId: string,
): Promise<{ notebookId: string; sectionId: string }> {
  const state = useWorkspaceStore.getState();
  if (state.activeNotebookId === notebookId && state.activeNotebookSectionId) {
    const activeSec = state.notebookSections.find(
      s => s.id === state.activeNotebookSectionId && s.notebookId === notebookId && !s.deletedAt,
    );
    if (activeSec) return { notebookId, sectionId: activeSec.id };
  }
  const existing = state.notebookSections
    .filter(s => s.notebookId === notebookId && !s.deletedAt)
    .sort((a, b) => a.order - b.order)[0];
  if (existing) return { notebookId, sectionId: existing.id };

  const { notebookRepository } = await import('@/repositories/NotebookRepository');
  const created = await notebookRepository.createSection(userId, workspaceId, notebookId, 'Section 1');
  await state.loadWorkspaceContents(workspaceId);
  return { notebookId, sectionId: created.id };
}

async function resolvePdfDestination(
  workspaceId: string,
  userId: string | null,
  detail?: { notebookId?: string | null; sectionId?: string | null },
): Promise<{ notebookId: string; sectionId: string }> {
  const state = useWorkspaceStore.getState();
  if (detail?.sectionId) {
    const sec = state.notebookSections.find(s => s.id === detail.sectionId && !s.deletedAt);
    if (sec) return { notebookId: sec.notebookId, sectionId: sec.id };
  }
  if (detail?.notebookId) {
    return resolveSectionTargetForNotebook(workspaceId, userId, detail.notebookId);
  }
  if (state.activeNotebookSectionId) {
    const activeSec = state.notebookSections.find(s => s.id === state.activeNotebookSectionId && !s.deletedAt);
    if (activeSec) return { notebookId: activeSec.notebookId, sectionId: activeSec.id };
  }
  if (state.activeNotebookId) {
    const activeNb = state.notebooks.find(n => n.id === state.activeNotebookId && !n.deletedAt);
    if (activeNb) return resolveSectionTargetForNotebook(workspaceId, userId, activeNb.id);
  }
  const firstNb = state.notebooks
    .filter(n => n.workspaceId === workspaceId && !n.deletedAt)
    .sort((a, b) => a.order - b.order)[0];
  if (firstNb) {
    return resolveSectionTargetForNotebook(workspaceId, userId, firstNb.id);
  }

  const createdNb = await state.createNotebook(null, 'PDFs');
  await state.loadWorkspaceContents(workspaceId);
  return resolveSectionTargetForNotebook(workspaceId, userId, createdNb.id);
}

function waitForActiveWorkspaceId(timeoutMs = 8000): Promise<string | null> {
  const current = useWorkspaceStore.getState().activeWorkspaceId;
  if (current) return Promise.resolve(current);

  return new Promise((resolve) => {
    let settled = false;
    let timer = 0;
    const unsubscribe = useWorkspaceStore.subscribe((state) => {
      if (settled || !state.activeWorkspaceId) return;
      settled = true;
      window.clearTimeout(timer);
      unsubscribe();
      resolve(state.activeWorkspaceId);
    });
    timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      unsubscribe();
      resolve(useWorkspaceStore.getState().activeWorkspaceId);
    }, timeoutMs);
  });
}

async function dispatchWithProHostRetry(createEvent: () => CustomEvent): Promise<boolean> {
  const firstEvent = createEvent();
  window.dispatchEvent(firstEvent);
  if (firstEvent.defaultPrevented) return true;

  if (import.meta.env.VITE_ENABLE_PANVAS_AI !== 'true') {
    return false;
  }

  for (let attempt = 0; attempt < 20; attempt += 1) {
    await new Promise((resolve) => window.setTimeout(resolve, 200));
    const retryEvent = createEvent();
    window.dispatchEvent(retryEvent);
    if (retryEvent.defaultPrevented) return true;
  }
  return false;
}

/**
 * Core Free handler for `panvas:import-pdf-file` CustomEvents and OS "Open with Panvas"
 * launches so PDF import stays 100% functional in OSS-only builds without Pro modules.
 */
export function PdfImportHost(): React.ReactElement {
  const [, navigate] = useLocation();
  const pdfInputRef = useRef<HTMLInputElement>(null);
  const pendingPdfScopeRef = useRef<{ notebookId?: string | null; sectionId?: string | null } | undefined>(undefined);
  const consumedOpenPathsRef = useRef<Set<string>>(new Set());

  const importPdfFileDirect = async (file: File, scope?: { notebookId?: string | null; sectionId?: string | null }) => {
    let workspaceId = useWorkspaceStore.getState().activeWorkspaceId;
    if (!workspaceId) {
      workspaceId = await waitForActiveWorkspaceId();
    }
    const state = useWorkspaceStore.getState();
    const userId = useAuthStore.getState().user?.id ?? null;
    const { showToast } = useUIStore.getState();

    if (!workspaceId) {
      showToast('Open or create a workspace before importing a PDF.', 'error');
      return;
    }

    try {
      showToast(`Importing "${file.name}"…`, 'info');
      const buffer = await file.arrayBuffer();
      const [{ validatePdfImport }, { canvasRepository }, { notebookRepository }] = await Promise.all([
        import('@/services/pdf/validatePdfImport'),
        import('@/repositories/CanvasRepository'),
        import('@/repositories/NotebookRepository'),
      ]);
      await validatePdfImport(buffer);
      const { notebookId, sectionId } = await resolvePdfDestination(workspaceId, userId, scope);
      const pdfData = await canvasRepository.storePdf(userId, 'temp', file.name, buffer);
      const page = await notebookRepository.createPage(
        userId,
        workspaceId,
        notebookId,
        sectionId,
        file.name,
        'pdf',
        pdfData.id,
      );
      await state.loadWorkspaceContents(workspaceId);
      await state.setActiveNotebook(notebookId);
      await state.setActiveNotebookSection(sectionId);
      await state.setActivePage(page.id);
      navigate('/app');
      showToast(`Imported "${file.name}".`, 'success');
    } catch (err: unknown) {
      console.warn('[PdfImportHost] PDF import failed:', err);
      const rawMsg = err instanceof Error ? err.message : '';
      const msg = rawMsg && !rawMsg.includes('\\') && !rawMsg.includes('/') && rawMsg.length < 100
        ? rawMsg
        : 'Please check that the PDF file is valid and accessible.';
      showToast(`Failed to import PDF: ${msg}`, 'error');
    }
  };

  const importPdfFileDirectRef = useRef(importPdfFileDirect);
  importPdfFileDirectRef.current = importPdfFileDirect;

  const processOpenedFilePaths = async (filePaths: readonly string[]) => {
    const fileOpenApi = window.panvas?.fileOpen;
    if (!fileOpenApi) return;

    for (const filePath of filePaths) {
      if (!filePath || consumedOpenPathsRef.current.has(filePath)) continue;
      consumedOpenPathsRef.current.add(filePath);
      window.setTimeout(() => consumedOpenPathsRef.current.delete(filePath), 4000);

      try {
        const payload = await fileOpenApi.readApprovedFile(filePath);
        const copiedBytes = new Uint8Array(payload.bytes.byteLength);
        copiedBytes.set(payload.bytes);
        const openedFile = new File([copiedBytes], payload.name, { type: payload.mimeType });
        await waitForActiveWorkspaceId();

        if (payload.extension === '.pdf') {
          await importPdfFileDirectRef.current(openedFile);
          continue;
        }

        if (payload.extension === '.docx' || payload.extension === '.pptx') {
          const accept = payload.extension;
          const handled = await dispatchWithProHostRetry(
            () =>
              new CustomEvent('panvas:import-office-file', {
                detail: { accept, file: openedFile },
                cancelable: true,
              }),
          );
          if (!handled) {
            useUIStore.getState().showToast('Opening .docx and .pptx files requires Panvas Pro.', 'info');
          }
          continue;
        }

        if (payload.extension === '.one' || payload.extension === '.onepkg' || payload.extension === '.onetoc2') {
          const handled = await dispatchWithProHostRetry(
            () =>
              new CustomEvent('panvas:open-onenote-import', {
                detail: { file: openedFile },
                cancelable: true,
              }),
          );
          if (!handled) {
            useUIStore.getState().showToast('Opening OneNote files requires Panvas Pro.', 'info');
          }
          continue;
        }
      } catch (err) {
        console.warn('[PdfImportHost] Failed to open OS file:', err);
        useUIStore.getState().showToast('Could not open that document in Panvas.', 'error');
      }
    }
  };

  const processOpenedFilePathsRef = useRef(processOpenedFilePaths);
  processOpenedFilePathsRef.current = processOpenedFilePaths;

  useEffect(() => {
    const handleImportPdfEvent = (event: Event) => {
      const detail = (event as CustomEvent<{ notebookId?: string | null; sectionId?: string | null; file?: File }>).detail;
      if (detail?.file) {
        void importPdfFileDirectRef.current(detail.file, detail);
        return;
      }
      pendingPdfScopeRef.current = {
        notebookId: detail?.notebookId,
        sectionId: detail?.sectionId,
      };
      window.setTimeout(() => pdfInputRef.current?.click(), 0);
    };
    window.addEventListener('panvas:import-pdf-file', handleImportPdfEvent);

    const fileOpenApi = window.panvas?.fileOpen;
    const unsubscribeOpen = fileOpenApi?.onFilesOpened((paths) => {
      void processOpenedFilePathsRef.current(paths);
    });
    if (fileOpenApi) {
      void fileOpenApi.consumePending().then((pending) => {
        if (pending.length > 0) {
          void processOpenedFilePathsRef.current(pending);
        }
      });
    }

    return () => {
      window.removeEventListener('panvas:import-pdf-file', handleImportPdfEvent);
      unsubscribeOpen?.();
    };
  }, []);

  const handlePdfInputChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    const scope = pendingPdfScopeRef.current;
    pendingPdfScopeRef.current = undefined;
    if (!file) return;
    if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) {
      useUIStore.getState().showToast('Please select a valid .pdf file.', 'error');
      return;
    }
    await importPdfFileDirect(file, scope);
  };

  return (
    <input
      ref={pdfInputRef}
      type="file"
      accept=".pdf,application/pdf"
      onChange={e => void handlePdfInputChange(e)}
      className="hidden"
      aria-hidden="true"
      tabIndex={-1}
    />
  );
}
