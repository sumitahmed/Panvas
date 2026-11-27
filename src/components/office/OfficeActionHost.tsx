// ============================================
// Panvas — Office & PDF Action Host (DOCX, PPTX & PDF Bridge)
// Lazy-mounted in App.tsx; handles global CustomEvents + Move Modal
// ============================================

import React, { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { useLocation } from 'wouter';
import { useWorkspaceStore } from '@/stores/workspaceStore';
import { useAuthStore } from '@/stores/authStore';
import { useUIStore } from '@/stores/uiStore';
import { ensureSlideDeckBackupRegistered } from '@/services/office/slideDeckDb';
import { ensureWordDocBackupRegistered } from '@/services/office/wordDocDb';

interface OfficeTargetScope {
  folderId?: string | null;
  notebookId?: string | null;
  sectionId?: string | null;
}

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

async function resolveOfficeDestination(
  workspaceId: string,
  userId: string | null,
  detail?: OfficeTargetScope,
): Promise<{ folderId: string | null; notebookId: string | null; sectionId: string | null }> {
  const state = useWorkspaceStore.getState();
  if (detail?.sectionId) {
    const sec = state.notebookSections.find(s => s.id === detail.sectionId && !s.deletedAt);
    return {
      folderId: null,
      notebookId: detail.notebookId ?? sec?.notebookId ?? null,
      sectionId: detail.sectionId,
    };
  }
  if (detail?.notebookId) {
    const resolved = await resolveSectionTargetForNotebook(workspaceId, userId, detail.notebookId);
    return { folderId: null, notebookId: resolved.notebookId, sectionId: resolved.sectionId };
  }
  return {
    folderId: detail?.folderId ?? null,
    notebookId: null,
    sectionId: null,
  };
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

  // Only create a "PDFs" notebook if the workspace has zero notebooks
  const createdNb = await state.createNotebook(null, 'PDFs');
  await state.loadWorkspaceContents(workspaceId);
  return resolveSectionTargetForNotebook(workspaceId, userId, createdNb.id);
}

export function OfficeActionHost() {
  const [location, navigate] = useLocation();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const pdfInputRef = useRef<HTMLInputElement>(null);
  const [acceptFilter, setAcceptFilter] = useState('.docx,.pptx');
  const pendingScopeRef = useRef<OfficeTargetScope | undefined>(undefined);
  const pendingPdfScopeRef = useRef<{ notebookId?: string | null; sectionId?: string | null } | undefined>(undefined);
  const [moveTarget, setMoveTarget] = useState<{ id: string; docType: 'document' | 'presentation'; title: string; currentSectionId: string | null } | null>(null);
  const [selectedSectionKey, setSelectedSectionKey] = useState<string>('__standalone__');

  useEffect(() => {
    ensureSlideDeckBackupRegistered();
    ensureWordDocBackupRegistered();
  }, []);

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
    } catch (err: any) {
      console.warn('[OfficeActionHost] PDF import failed:', err);
      const msg = typeof err?.message === 'string' && !err.message.includes('\\') && !err.message.includes('/') && err.message.length < 100
        ? err.message
        : 'Please check that the PDF file is valid and accessible.';
      showToast(`Failed to import PDF: ${msg}`, 'error');
    }
  };

  useEffect(() => {
    const handleNewDocx = async (event: Event) => {
      const detail = (event as CustomEvent<OfficeTargetScope & { title?: string }>).detail;
      const workspaceId = useWorkspaceStore.getState().activeWorkspaceId;
      const userId = useAuthStore.getState().user?.id ?? null;
      const { showToast } = useUIStore.getState();

      if (!workspaceId) {
        showToast('Open or create a workspace first.', 'error');
        return;
      }

      try {
        const dest = await resolveOfficeDestination(workspaceId, userId, detail);
        const [{ createBlankWordDoc }, { saveWordDoc }] = await Promise.all([
          import('@/services/office/docxCodec'),
          import('@/services/office/wordDocDb'),
        ]);
        const doc = createBlankWordDoc({
          workspaceId,
          folderId: dest.folderId,
          notebookId: dest.notebookId,
          sectionId: dest.sectionId,
          title: detail?.title ?? 'Untitled Document',
        });
        await saveWordDoc(doc);
        navigate(`/app/docs/${doc.id}`);
        showToast('Created new Word document.', 'success');
      } catch (err) {
        console.warn('[OfficeActionHost] New Word doc failed:', err);
        showToast(err instanceof Error ? err.message : 'Could not create Word document.', 'error');
      }
    };

    const handleNewPptx = async (event: Event) => {
      const detail = (event as CustomEvent<OfficeTargetScope & { title?: string }>).detail;
      const workspaceId = useWorkspaceStore.getState().activeWorkspaceId;
      const userId = useAuthStore.getState().user?.id ?? null;
      const { showToast } = useUIStore.getState();

      if (!workspaceId) {
        showToast('Open or create a workspace first.', 'error');
        return;
      }

      try {
        const dest = await resolveOfficeDestination(workspaceId, userId, detail);
        const [{ createBlankDeck }, { saveSlideDeck }] = await Promise.all([
          import('@/services/office/pptxCodec'),
          import('@/services/office/slideDeckDb'),
        ]);
        const deck = createBlankDeck({
          workspaceId,
          folderId: dest.folderId,
          notebookId: dest.notebookId,
          sectionId: dest.sectionId,
          title: detail?.title ?? 'Untitled Presentation',
        });
        await saveSlideDeck(deck);
        navigate(`/app/slides/${deck.id}`);
        showToast('Created new presentation.', 'success');
      } catch (err) {
        console.warn('[OfficeActionHost] New Slide deck failed:', err);
        showToast(err instanceof Error ? err.message : 'Could not create presentation.', 'error');
      }
    };

    const handleImportOfficeFile = (event: Event) => {
      const detail = (event as CustomEvent<OfficeTargetScope & { accept?: '.docx' | '.pptx' | '.docx,.pptx' }>).detail;
      setAcceptFilter(detail?.accept ?? '.docx,.pptx');
      pendingScopeRef.current = {
        folderId: detail?.folderId,
        notebookId: detail?.notebookId,
        sectionId: detail?.sectionId,
      };
      window.setTimeout(() => fileInputRef.current?.click(), 0);
    };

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

    const handleExportPageDocx = async (event: Event) => {
      const detail = (event as CustomEvent<{ pageId?: string; notebookId?: string; workspaceId?: string; title?: string }>).detail;
      const store = useWorkspaceStore.getState();
      const { showToast } = useUIStore.getState();
      const pageId = detail?.pageId;
      if (!pageId) return;

      const page = store.notebookPages.find(p => p.id === pageId);
      const notebookId = detail?.notebookId ?? page?.notebookId ?? store.activeNotebookId;
      const notebook = notebookId ? store.notebooks.find(n => n.id === notebookId) : undefined;
      const workspaceId = detail?.workspaceId ?? notebook?.workspaceId ?? store.activeWorkspaceId;

      if (!workspaceId || !notebookId) {
        showToast('Unable to locate the owning notebook for export.', 'error');
        return;
      }

      try {
        showToast('Exporting page to Word (.docx)…', 'info');
        const { exportNotebookPageToDocx } = await import('@/services/office/docxCodec');
        const result = await exportNotebookPageToDocx({
          workspaceId,
          notebookId,
          pageId,
          title: detail?.title ?? page?.title,
          download: true,
        });
        showToast(`Exported "${result.fileName}".`, 'success');
      } catch (err) {
        console.warn('[OfficeActionHost] Export .docx failed:', err);
        showToast(err instanceof Error ? err.message : 'Could not export Word document.', 'error');
      }
    };

    const handleOfficeItemAction = async (event: Event) => {
      const detail = (event as CustomEvent<{
        kind: 'export' | 'move' | 'delete';
        docType: 'document' | 'presentation';
        id: string;
      }>).detail;
      if (!detail?.id) return;
      const { showToast } = useUIStore.getState();

      try {
        if (detail.kind === 'export') {
          if (detail.docType === 'document') {
            const [{ getWordDoc }, { exportWordDocToDocx }, { canvasRepository }] = await Promise.all([
              import('@/services/office/wordDocDb'),
              import('@/services/office/docxCodec'),
              import('@/repositories/CanvasRepository'),
            ]);
            const doc = await getWordDoc(detail.id);
            if (!doc) return;
            const res = await exportWordDocToDocx(doc, {
              download: true,
              resolveImage: async fileId => {
                const img = await canvasRepository.getImage(fileId);
                return img?.data ? { bytes: new Uint8Array(img.data), mimeType: img.mimeType || 'image/png', fileName: img.fileName || `${fileId}.png` } : null;
              },
            });
            showToast(`Exported "${res.fileName}".`, 'success');
          } else {
            const [{ getSlideDeck }, { exportPptxDeck }, { canvasRepository }] = await Promise.all([
              import('@/services/office/slideDeckDb'),
              import('@/services/office/pptxCodec'),
              import('@/repositories/CanvasRepository'),
            ]);
            const deck = await getSlideDeck(detail.id);
            if (!deck) return;
            const bytes = await exportPptxDeck(deck, {
              includeInkOverlay: true,
              resolveImage: async fileId => {
                const img = await canvasRepository.getImage(fileId);
                return img?.data ? { bytes: new Uint8Array(img.data), mimeType: img.mimeType || 'image/png', fileName: img.fileName || `${fileId}.png` } : null;
              },
            });
            const safeBase = (deck.title || 'Presentation').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');
            const fileName = safeBase.toLowerCase().endsWith('.pptx') ? safeBase : `${safeBase}.pptx`;
            const url = URL.createObjectURL(new Blob([bytes.slice()], {
              type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
            }));
            const a = document.createElement('a');
            a.href = url;
            a.download = fileName;
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
            showToast(`Exported "${fileName}".`, 'success');
          }
        } else if (detail.kind === 'move') {
          if (detail.docType === 'document') {
            const { getWordDoc } = await import('@/services/office/wordDocDb');
            const doc = await getWordDoc(detail.id);
            if (!doc) return;
            setSelectedSectionKey(doc.sectionId ?? '__standalone__');
            setMoveTarget({ id: doc.id, docType: 'document', title: doc.title, currentSectionId: doc.sectionId ?? null });
          } else {
            const { getSlideDeck } = await import('@/services/office/slideDeckDb');
            const deck = await getSlideDeck(detail.id);
            if (!deck) return;
            setSelectedSectionKey(deck.sectionId ?? '__standalone__');
            setMoveTarget({ id: deck.id, docType: 'presentation', title: deck.title, currentSectionId: deck.sectionId ?? null });
          }
        } else if (detail.kind === 'delete') {
          if (detail.docType === 'document') {
            const { softDeleteWordDoc } = await import('@/services/office/wordDocDb');
            await softDeleteWordDoc(detail.id);
            if (location === `/app/docs/${detail.id}`) navigate('/app/library');
            showToast('Deleted Word document.', 'success');
          } else {
            const { softDeleteSlideDeck } = await import('@/services/office/slideDeckDb');
            await softDeleteSlideDeck(detail.id);
            if (location === `/app/slides/${detail.id}`) navigate('/app/library');
            showToast('Deleted slide deck.', 'success');
          }
        }
      } catch (err) {
        console.warn('[OfficeActionHost] Item action failed:', err);
        showToast(err instanceof Error ? err.message : 'Action failed.', 'error');
      }
    };

    window.addEventListener('panvas:new-docx', handleNewDocx);
    window.addEventListener('panvas:new-pptx', handleNewPptx);
    window.addEventListener('panvas:import-office-file', handleImportOfficeFile);
    window.addEventListener('panvas:import-pdf-file', handleImportPdfEvent);
    window.addEventListener('panvas:export-page-docx', handleExportPageDocx);
    window.addEventListener('panvas:office-action', handleOfficeItemAction);
    return () => {
      window.removeEventListener('panvas:new-docx', handleNewDocx);
      window.removeEventListener('panvas:new-pptx', handleNewPptx);
      window.removeEventListener('panvas:import-office-file', handleImportOfficeFile);
      window.removeEventListener('panvas:import-pdf-file', handleImportPdfEvent);
      window.removeEventListener('panvas:export-page-docx', handleExportPageDocx);
      window.removeEventListener('panvas:office-action', handleOfficeItemAction);
    };
  }, [location, navigate]);

  const handleFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    const workspaceId = useWorkspaceStore.getState().activeWorkspaceId;
    const userId = useAuthStore.getState().user?.id ?? null;
    const { showToast } = useUIStore.getState();

    if (!workspaceId) {
      showToast('Open or create a workspace before importing.', 'error');
      return;
    }

    const lower = file.name.toLowerCase();
    try {
      const buffer = await file.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      const dest = await resolveOfficeDestination(workspaceId, userId, pendingScopeRef.current);

      if (lower.endsWith('.docx')) {
        showToast(`Importing "${file.name}"…`, 'info');
        const [{ importDocxToWordDoc }, { saveWordDoc }, { canvasRepository }] = await Promise.all([
          import('@/services/office/docxCodec'),
          import('@/services/office/wordDocDb'),
          import('@/repositories/CanvasRepository'),
        ]);
        const docBaseTitle = file.name.replace(/\.docx$/i, '').trim() || 'Imported Document';
        const { doc, warnings } = await importDocxToWordDoc({
          fileName: file.name,
          bytes,
          workspaceId,
          folderId: dest.folderId,
          notebookId: dest.notebookId,
          sectionId: dest.sectionId,
          storeImage: async (imgBytes, mimeType, fileName) => {
            const stored = await canvasRepository.storeImage(
              userId,
              docBaseTitle,
              fileName,
              mimeType,
              imgBytes.slice().buffer,
              workspaceId,
            );
            return stored.id;
          },
        });
        await saveWordDoc(doc);
        navigate(`/app/docs/${doc.id}`);
        showToast(
          warnings.length > 0
            ? `Imported "${doc.title}" (${warnings.length} warning${warnings.length === 1 ? '' : 's'}).`
            : `Imported "${doc.title}".`,
          'success',
        );
      } else if (lower.endsWith('.pptx')) {
        showToast(`Importing "${file.name}"…`, 'info');
        const [{ importPptxFile }, { saveSlideDeck }, { canvasRepository }] = await Promise.all([
          import('@/services/office/pptxCodec'),
          import('@/services/office/slideDeckDb'),
          import('@/repositories/CanvasRepository'),
        ]);
        const deckTitle = file.name.replace(/\.pptx$/i, '').trim() || 'Imported Presentation';
        const { deck, warnings } = await importPptxFile(bytes, {
          workspaceId,
          folderId: dest.folderId,
          notebookId: dest.notebookId,
          sectionId: dest.sectionId,
          title: deckTitle,
          storeImage: async (imgBytes, mimeType, fileName) => {
            const stored = await canvasRepository.storeImage(
              userId,
              deckTitle,
              fileName,
              mimeType,
              imgBytes.slice().buffer,
              workspaceId,
            );
            return stored.id;
          },
        });
        await saveSlideDeck(deck);
        navigate(`/app/slides/${deck.id}`);
        showToast(
          warnings.length > 0
            ? `Imported "${deck.title}" (${deck.slides.length} slides, ${warnings.length} warning${warnings.length === 1 ? '' : 's'}).`
            : `Imported "${deck.title}" (${deck.slides.length} slides).`,
          'success',
        );
      } else {
        showToast('Unsupported file type. Choose a .docx or .pptx file.', 'error');
      }
    } catch (err) {
      console.warn('[OfficeActionHost] Import failed:', err);
      showToast(err instanceof Error ? err.message : 'Could not import Office file.', 'error');
    } finally {
      pendingScopeRef.current = undefined;
    }
  };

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

  const handleConfirmMove = async () => {
    if (!moveTarget) return;
    const state = useWorkspaceStore.getState();
    const { showToast } = useUIStore.getState();
    try {
      const loc = selectedSectionKey === '__standalone__'
        ? { notebookId: null, sectionId: null }
        : (() => {
            const sec = state.notebookSections.find(s => s.id === selectedSectionKey && !s.deletedAt);
            return sec ? { notebookId: sec.notebookId, sectionId: sec.id } : { notebookId: null, sectionId: null };
          })();
      if (moveTarget.docType === 'document') {
        const { moveWordDocLocation } = await import('@/services/office/wordDocDb');
        await moveWordDocLocation(moveTarget.id, loc);
      } else {
        const { moveSlideDeckLocation } = await import('@/services/office/slideDeckDb');
        await moveSlideDeckLocation(moveTarget.id, loc);
      }
      showToast(`Moved "${moveTarget.title}".`, 'success');
      setMoveTarget(null);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not move item.', 'error');
    }
  };

  const wsState = useWorkspaceStore.getState();
  const activeWsNotebooks = wsState.notebooks.filter(n => n.workspaceId === wsState.activeWorkspaceId && !n.deletedAt);

  return (
    <>
      <input
        ref={fileInputRef}
        type="file"
        accept={acceptFilter}
        onChange={e => void handleFileChange(e)}
        className="hidden"
        aria-hidden="true"
        tabIndex={-1}
      />
      <input
        ref={pdfInputRef}
        type="file"
        accept=".pdf,application/pdf"
        onChange={e => void handlePdfInputChange(e)}
        className="hidden"
        aria-hidden="true"
        tabIndex={-1}
      />
      {moveTarget && (
        <div className="panvas-layer-modal panvas-modal-wrap" role="presentation">
          <button
            type="button"
            className="panvas-dialog-backdrop absolute inset-0"
            onClick={() => setMoveTarget(null)}
            aria-label="Close move dialog"
          />
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="office-move-title"
            className="panvas-dialog w-full max-w-sm rounded-2xl border border-panvas-border-default bg-panvas-bg-elevated p-5 shadow-glass-lg"
          >
            <div className="mb-3 flex items-center justify-between gap-2">
              <h2 id="office-move-title" className="text-sm font-semibold text-panvas-text-primary truncate">
                Move “{moveTarget.title}”
              </h2>
              <button
                type="button"
                onClick={() => setMoveTarget(null)}
                className="panvas-modal-close focus-ring"
                aria-label="Close"
              >
                <X size={14} />
              </button>
            </div>
            <label htmlFor="office-move-select" className="mb-1.5 block text-xs text-panvas-text-secondary">
              Destination
            </label>
            <select
              id="office-move-select"
              value={selectedSectionKey}
              onChange={e => setSelectedSectionKey(e.target.value)}
              className="mb-4 h-9 w-full rounded-lg border border-panvas-border-default bg-panvas-bg-secondary px-2.5 text-xs text-panvas-text-primary focus-ring"
            >
              <option value="__standalone__">Standalone (Workspace Library)</option>
              {activeWsNotebooks.map(nb => {
                const secs = wsState.notebookSections.filter(s => s.notebookId === nb.id && !s.deletedAt);
                return secs.map(sec => (
                  <option key={sec.id} value={sec.id}>
                    {nb.name} › {sec.name}
                  </option>
                ));
              })}
            </select>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setMoveTarget(null)}
                className="panvas-cd-cancel focus-ring"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmMove()}
                className="panvas-cd-submit focus-ring"
              >
                Move
              </button>
            </div>
          </section>
        </div>
      )}
    </>
  );
}
