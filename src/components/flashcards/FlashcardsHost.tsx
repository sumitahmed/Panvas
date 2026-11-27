// ============================================
// Panvas — Global Flashcards Action Host
// Lazy-mounted in App.tsx; registers backup adapter & listens for
// `panvas:create-flashcard` and `panvas:batch-create-flashcards`
// ============================================

import React, { useEffect, useState } from 'react';
import { useLocation } from 'wouter';
import {
  batchCreateFlashcards,
  ensureFlashcardsBackupRegistered,
  type BatchFlashcardDraft,
} from '@/services/flashcardsService';
import { navigateToLibraryView } from '@/services/library/libraryRouteState';
import { useUIStore } from '@/stores/uiStore';
import { useWorkspaceStore } from '@/stores/workspaceStore';
import { QuickAddFlashcardModal } from './QuickAddFlashcardModal';

export interface CreateFlashcardEventDetail {
  front?: string;
  back?: string;
  deckName?: string;
  notebookId?: string;
  pageId?: string;
}

export interface BatchCreateFlashcardsEventDetail {
  deckTitle: string;
  notebookId?: string | null;
  pageId?: string | null;
  cards: BatchFlashcardDraft[];
  openDashboard?: boolean;
  requestId?: string;
}

export interface BatchCreateFlashcardsResultDetail {
  requestId?: string;
  deckId: string;
  createdCount: number;
  error?: string;
}

export function FlashcardsHost() {
  const [, navigate] = useLocation();
  const [draft, setDraft] = useState<CreateFlashcardEventDetail | null>(null);

  useEffect(() => {
    ensureFlashcardsBackupRegistered();
  }, []);

  useEffect(() => {
    const handleCreateFlashcard = (event: Event) => {
      const detail = (event as CustomEvent<CreateFlashcardEventDetail | undefined>).detail;
      setDraft({
        front: typeof detail?.front === 'string' ? detail.front : '',
        back: typeof detail?.back === 'string' ? detail.back : '',
        deckName: typeof detail?.deckName === 'string' ? detail.deckName : '',
        notebookId: typeof detail?.notebookId === 'string' ? detail.notebookId : undefined,
        pageId: typeof detail?.pageId === 'string' ? detail.pageId : undefined,
      });
    };

    const handleBatchCreateFlashcards = (event: Event) => {
      const detail = (event as CustomEvent<BatchCreateFlashcardsEventDetail | undefined>).detail;
      const requestId = typeof detail?.requestId === 'string' ? detail.requestId : undefined;

      const dispatchResult = (result: BatchCreateFlashcardsResultDetail) => {
        window.dispatchEvent(
          new CustomEvent<BatchCreateFlashcardsResultDetail>('panvas:batch-create-flashcards-result', {
            detail: result,
          }),
        );
      };

      const run = async () => {
        const wsState = useWorkspaceStore.getState();
        const linkedNotebook = detail?.notebookId
          ? wsState.notebooks.find((n) => n.id === detail.notebookId)
          : undefined;
        const workspaceId =
          linkedNotebook?.workspaceId ?? wsState.activeWorkspaceId ?? wsState.workspaces[0]?.id ?? '';

        if (!workspaceId) {
          throw new Error('Open or create a workspace before adding flashcards.');
        }

        const outcome = await batchCreateFlashcards({
          workspaceId,
          deckTitle: detail?.deckTitle ?? '',
          notebookId: detail?.notebookId,
          pageId: detail?.pageId,
          cards: Array.isArray(detail?.cards) ? detail.cards : [],
        });

        dispatchResult({
          ...(requestId ? { requestId } : {}),
          deckId: outcome.deck.id,
          createdCount: outcome.createdCount,
        });

        useUIStore
          .getState()
          .showToast(
            `Added ${outcome.createdCount} flashcard${outcome.createdCount === 1 ? '' : 's'} to "${outcome.deck.name}"`,
            'success',
          );

        if (detail?.openDashboard) {
          navigateToLibraryView('flashcards');
          navigate('/app/library');
        }
      };

      void run().catch((err) => {
        const errorMessage = err instanceof Error ? err.message : 'Could not create flashcards.';
        dispatchResult({
          ...(requestId ? { requestId } : {}),
          deckId: '',
          createdCount: 0,
          error: errorMessage,
        });
        useUIStore.getState().showToast(errorMessage, 'error');
      });
    };

    window.addEventListener('panvas:create-flashcard', handleCreateFlashcard);
    window.addEventListener('panvas:batch-create-flashcards', handleBatchCreateFlashcards);
    return () => {
      window.removeEventListener('panvas:create-flashcard', handleCreateFlashcard);
      window.removeEventListener('panvas:batch-create-flashcards', handleBatchCreateFlashcards);
    };
  }, [navigate]);

  return (
    <QuickAddFlashcardModal
      isOpen={draft !== null}
      initialFront={draft?.front}
      initialBack={draft?.back}
      initialDeckName={draft?.deckName}
      notebookId={draft?.notebookId ?? null}
      pageId={draft?.pageId ?? null}
      onClose={() => setDraft(null)}
    />
  );
}

export default FlashcardsHost;
