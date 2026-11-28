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

/**
 * Core Free handler for `panvas:import-pdf-file` CustomEvents so PDF import stays
 * 100% functional in OSS-only builds without any dependency on Pro Office modules.
 */
export function PdfImportHost(): React.ReactElement {
  const [, navigate] = useLocation();
  const pdfInputRef = useRef<HTMLInputElement>(null);
  const pendingPdfScopeRef = useRef<{ notebookId?: string | null; sectionId?: string | null } | undefined>(undefined);

  const importPdfFileDirect = async (file: File, scope?: { notebookId?: string | null; sectionId?: string | null }) => {
    const state = useWorkspaceStore.getState();
    const workspaceId = state.activeWorkspaceId;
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

  useEffect(() => {
    const handleImportPdfEvent = (event: Event) => {
      const detail = (event as CustomEvent<{ notebookId?: string | null; sectionId?: string | null; file?: File }>).detail;
      if (detail?.file) {
        void importPdfFileDirect(detail.file, detail);
        return;
      }
      pendingPdfScopeRef.current = {
        notebookId: detail?.notebookId,
        sectionId: detail?.sectionId,
      };
      window.setTimeout(() => pdfInputRef.current?.click(), 0);
    };
    window.addEventListener('panvas:import-pdf-file', handleImportPdfEvent);
    return () => {
      window.removeEventListener('panvas:import-pdf-file', handleImportPdfEvent);
    };
  }, [navigate]);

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
