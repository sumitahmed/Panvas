import React, { Suspense, useEffect, useState } from 'react';
import { useLocation } from 'wouter';
import { useWorkspaceStore } from '@/stores/workspaceStore';
import { useUIStore } from '@/stores/uiStore';
import type { OneNoteImportResult } from '@/services/import/oneNoteTypes';

const LazyImportOneNoteModal = React.lazy(() => import('./ImportOneNoteModal'));

interface OpenOneNoteImportDetail {
  targetNotebookId?: string;
}

/**
 * Lazy host listening for `panvas:open-onenote-import` CustomEvents.
 * Adds 0 B of OneNote modal/WASM code until the user opens the importer.
 */
export function OneNoteImportHost() {
  const [, navigate] = useLocation();
  const [hasOpened, setHasOpened] = useState(false);
  const [isOpen, setIsOpen] = useState(false);
  const [targetNotebookId, setTargetNotebookId] = useState<string | undefined>(undefined);

  useEffect(() => {
    const handleOpen = (event: Event) => {
      const detail = (event as CustomEvent<OpenOneNoteImportDetail | undefined>).detail;
      setTargetNotebookId(detail?.targetNotebookId);
      setHasOpened(true);
      setIsOpen(true);
    };

    window.addEventListener('panvas:open-onenote-import', handleOpen);
    return () => {
      window.removeEventListener('panvas:open-onenote-import', handleOpen);
    };
  }, []);

  if (!hasOpened) return null;

  const handleOpenImportedNotebook = async (result: OneNoteImportResult) => {
    const store = useWorkspaceStore.getState();
    if (store.activeWorkspaceId) {
      await store.loadWorkspaceContents(store.activeWorkspaceId);
    }
    await store.setActiveNotebook(result.notebookId);
    if (result.firstSectionId) {
      await store.setActiveNotebookSection(result.firstSectionId);
    }
    if (result.firstPageId) {
      await store.setActivePage(result.firstPageId);
    }
    navigate('/app');
    useUIStore.getState().showToast(`Opened "${result.notebookName}".`, 'success');
  };

  return (
    <Suspense fallback={null}>
      <LazyImportOneNoteModal
        open={isOpen}
        onClose={() => setIsOpen(false)}
        defaultTargetNotebookId={targetNotebookId}
        onOpenImportedNotebook={handleOpenImportedNotebook}
      />
    </Suspense>
  );
}

export default OneNoteImportHost;
