// ============================================
// Panvas — Quick Add Flashcard Modal
// Triggered globally via `panvas:create-flashcard` or Dashboard
// ============================================

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Layers, Plus, X } from 'lucide-react';
import type { FlashcardDeck, FlashcardItem } from '@/lib/flashcardsDb';
import {
  createCard,
  createDeck,
  listDecks,
  subscribeFlashcards,
} from '@/services/flashcardsService';
import { useUIStore } from '@/stores/uiStore';
import { useWorkspaceStore } from '@/stores/workspaceStore';

export interface QuickAddFlashcardModalProps {
  isOpen: boolean;
  initialFront?: string;
  initialBack?: string;
  initialDeckName?: string;
  notebookId?: string | null;
  pageId?: string | null;
  onClose: () => void;
  onCreated?: (card: FlashcardItem) => void;
}

const NEW_DECK_OPTION = '__new_deck__';

export function QuickAddFlashcardModal({
  isOpen,
  initialFront = '',
  initialBack = '',
  initialDeckName = '',
  notebookId = null,
  pageId = null,
  onClose,
  onCreated,
}: QuickAddFlashcardModalProps) {
  const activeWorkspaceId = useWorkspaceStore((state) => state.activeWorkspaceId);
  const notebooks = useWorkspaceStore((state) => state.notebooks);
  const activeNotebookId = useWorkspaceStore((state) => state.activeNotebookId);
  const activePageId = useWorkspaceStore((state) => state.activePageId);
  const showToast = useUIStore((state) => state.showToast);

  const effectiveNotebookId = notebookId ?? activeNotebookId ?? null;
  const effectivePageId = pageId ?? activePageId ?? null;

  const workspaceNotebooks = useMemo(
    () =>
      notebooks.filter(
        (nb) => !nb.deletedAt && (!activeWorkspaceId || nb.workspaceId === activeWorkspaceId),
      ),
    [notebooks, activeWorkspaceId],
  );

  const linkedNotebook = useMemo(
    () => workspaceNotebooks.find((nb) => nb.id === effectiveNotebookId) ?? null,
    [workspaceNotebooks, effectiveNotebookId],
  );

  const [decks, setDecks] = useState<FlashcardDeck[]>([]);
  const [selectedDeckId, setSelectedDeckId] = useState<string>(NEW_DECK_OPTION);
  const [newDeckName, setNewDeckName] = useState('');
  const [front, setFront] = useState('');
  const [back, setBack] = useState('');
  const [hint, setHint] = useState('');
  const [tagsInput, setTagsInput] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const frontRef = useRef<HTMLTextAreaElement>(null);
  const backRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    setFront(initialFront);
    setBack(initialBack);
    setHint('');
    setTagsInput('');
    setError(null);
    setNewDeckName(initialDeckName.trim() || linkedNotebook?.name.trim() || 'General Flashcards');

    const load = async () => {
      const wsDecks = activeWorkspaceId ? await listDecks(activeWorkspaceId) : [];
      setDecks(wsDecks);
      if (wsDecks.length === 0) {
        setSelectedDeckId(NEW_DECK_OPTION);
      } else {
        const byName = initialDeckName.trim()
          ? wsDecks.find((d) => d.name.trim().toLocaleLowerCase() === initialDeckName.trim().toLocaleLowerCase())
          : undefined;
        const byNotebook = effectiveNotebookId
          ? wsDecks.find((d) => d.notebookId === effectiveNotebookId)
          : undefined;
        setSelectedDeckId((byName ?? byNotebook ?? wsDecks[0]).id);
      }
    };
    void load();

    const unsub = subscribeFlashcards(() => {
      if (!activeWorkspaceId) return;
      void listDecks(activeWorkspaceId).then(setDecks).catch(() => {});
    });
    return unsub;
  }, [isOpen, activeWorkspaceId, initialFront, initialBack, initialDeckName, effectiveNotebookId, linkedNotebook]);

  useEffect(() => {
    if (!isOpen) return;
    const timer = window.setTimeout(() => {
      if (initialFront.trim()) {
        backRef.current?.focus();
      } else {
        frontRef.current?.focus();
      }
    }, 20);
    return () => window.clearTimeout(timer);
  }, [isOpen, initialFront]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const handleSubmit = async (event?: React.FormEvent) => {
    event?.preventDefault();
    if (saving) return;
    setError(null);

    if (!activeWorkspaceId) {
      setError('Open or create a workspace before adding flashcards.');
      return;
    }
    if (!front.trim()) {
      setError('Enter the question or prompt for the front of the card.');
      return;
    }
    if (!back.trim()) {
      setError('Enter the answer for the back of the card.');
      return;
    }

    setSaving(true);
    try {
      let targetDeck: FlashcardDeck | undefined;
      if (selectedDeckId === NEW_DECK_OPTION) {
        const cleanDeckName = newDeckName.trim();
        if (!cleanDeckName) {
          setError('Enter a name for the new deck.');
          setSaving(false);
          return;
        }
        targetDeck = await createDeck({
          workspaceId: activeWorkspaceId,
          name: cleanDeckName,
          notebookId: effectiveNotebookId,
          subjectName: linkedNotebook?.name,
        });
      } else {
        targetDeck = decks.find((d) => d.id === selectedDeckId);
        if (!targetDeck) {
          setError('Choose a valid deck.');
          setSaving(false);
          return;
        }
      }

      const tags = tagsInput
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean);

      const created = await createCard({
        deckId: targetDeck.id,
        workspaceId: activeWorkspaceId,
        front: front.trim(),
        back: back.trim(),
        hint: hint.trim() || undefined,
        tags: tags.length > 0 ? tags : undefined,
        sourceNotebookId: effectiveNotebookId,
        sourcePageId: effectivePageId,
      });

      showToast(`Flashcard added to ${targetDeck.name}`, 'success');
      onCreated?.(created);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save flashcard.');
    } finally {
      setSaving(false);
    }
  };

  const handleTextareaKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      void handleSubmit();
    }
  };

  return (
    <div className="panvas-layer-modal panvas-modal-wrap" role="presentation">
      <button
        type="button"
        className="panvas-dialog-backdrop absolute inset-0"
        onClick={onClose}
        aria-label="Close add flashcard dialog"
      />
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="quick-add-flashcard-title"
        className="panvas-dialog relative z-10 w-full max-w-lg overflow-y-auto rounded-2xl border border-panvas-border-default bg-panvas-bg-elevated p-5 text-panvas-text-primary"
      >
        <div className="mb-4 flex items-center justify-between gap-2 border-b border-panvas-border-subtle pb-3">
          <div className="flex items-center gap-2">
            <span className="grid h-8 w-8 place-items-center rounded-lg border border-panvas-border-subtle bg-panvas-bg-secondary text-panvas-accent-blue">
              <Layers size={16} aria-hidden="true" />
            </span>
            <div>
              <h2 id="quick-add-flashcard-title" className="text-sm font-semibold text-panvas-text-primary">
                Add Flashcard
              </h2>
              <p className="text-[11px] text-panvas-text-tertiary">
                {linkedNotebook ? `Linked to ${linkedNotebook.name}` : 'Spaced repetition (SM-2)'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-panvas-text-secondary transition-colors hover:bg-panvas-bg-hover hover:text-panvas-text-primary active:scale-[0.97] motion-reduce:active:scale-100 focus-ring"
            aria-label="Close"
          >
            <X size={15} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3.5">
          <div>
            <label htmlFor="quick-fc-deck" className="mb-1 block text-xs font-medium text-panvas-text-secondary">
              Deck
            </label>
            <select
              id="quick-fc-deck"
              value={selectedDeckId}
              onChange={(event) => setSelectedDeckId(event.target.value)}
              className="h-9 w-full rounded-lg border border-panvas-border-default bg-panvas-bg-primary px-2.5 text-xs text-panvas-text-primary focus-ring"
            >
              {decks.map((deck) => (
                <option key={deck.id} value={deck.id}>
                  {deck.name}
                </option>
              ))}
              <option value={NEW_DECK_OPTION}>+ Create new deck…</option>
            </select>
          </div>

          {selectedDeckId === NEW_DECK_OPTION && (
            <div>
              <label htmlFor="quick-fc-new-deck" className="mb-1 block text-xs font-medium text-panvas-text-secondary">
                New Deck Name
              </label>
              <input
                id="quick-fc-new-deck"
                type="text"
                value={newDeckName}
                onChange={(event) => setNewDeckName(event.target.value)}
                placeholder="e.g. Organic Chemistry"
                maxLength={140}
                className="h-9 w-full rounded-lg border border-panvas-border-default bg-panvas-bg-primary px-2.5 text-xs text-panvas-text-primary placeholder:text-panvas-text-tertiary focus-ring"
              />
            </div>
          )}

          <div>
            <label htmlFor="quick-fc-front" className="mb-1 block text-xs font-medium text-panvas-text-secondary">
              Front (Question / Prompt)
            </label>
            <textarea
              ref={frontRef}
              id="quick-fc-front"
              rows={3}
              value={front}
              onChange={(event) => setFront(event.target.value)}
              onKeyDown={handleTextareaKeyDown}
              placeholder="What concept or question do you want to recall?"
              className="w-full resize-y rounded-lg border border-panvas-border-default bg-panvas-bg-primary px-3 py-2 text-xs leading-relaxed text-panvas-text-primary placeholder:text-panvas-text-tertiary focus-ring"
            />
          </div>

          <div>
            <label htmlFor="quick-fc-back" className="mb-1 block text-xs font-medium text-panvas-text-secondary">
              Back (Answer)
            </label>
            <textarea
              ref={backRef}
              id="quick-fc-back"
              rows={3}
              value={back}
              onChange={(event) => setBack(event.target.value)}
              onKeyDown={handleTextareaKeyDown}
              placeholder="Write a clear, concise answer…"
              className="w-full resize-y rounded-lg border border-panvas-border-default bg-panvas-bg-primary px-3 py-2 text-xs leading-relaxed text-panvas-text-primary placeholder:text-panvas-text-tertiary focus-ring"
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="quick-fc-hint" className="mb-1 block text-xs font-medium text-panvas-text-secondary">
                Hint <span className="text-panvas-text-tertiary">(optional)</span>
              </label>
              <input
                id="quick-fc-hint"
                type="text"
                value={hint}
                onChange={(event) => setHint(event.target.value)}
                placeholder="Memory cue…"
                maxLength={1000}
                className="h-9 w-full rounded-lg border border-panvas-border-default bg-panvas-bg-primary px-2.5 text-xs text-panvas-text-primary placeholder:text-panvas-text-tertiary focus-ring"
              />
            </div>
            <div>
              <label htmlFor="quick-fc-tags" className="mb-1 block text-xs font-medium text-panvas-text-secondary">
                Tags <span className="text-panvas-text-tertiary">(comma-separated)</span>
              </label>
              <input
                id="quick-fc-tags"
                type="text"
                value={tagsInput}
                onChange={(event) => setTagsInput(event.target.value)}
                placeholder="exam, chapter-3"
                className="h-9 w-full rounded-lg border border-panvas-border-default bg-panvas-bg-primary px-2.5 text-xs text-panvas-text-primary placeholder:text-panvas-text-tertiary focus-ring"
              />
            </div>
          </div>

          {error && (
            <p role="alert" className="rounded-lg border border-panvas-accent-rose/35 bg-panvas-accent-rose/10 px-3 py-2 text-xs text-panvas-accent-rose">
              {error}
            </p>
          )}

          <div className="flex items-center justify-between gap-2 pt-1">
            <span className="text-[11px] text-panvas-text-tertiary">
              Ctrl/Cmd + Enter to save
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="h-9 rounded-lg border border-panvas-border-default bg-panvas-bg-secondary px-3 text-xs font-medium text-panvas-text-primary transition-colors hover:bg-panvas-bg-hover active:scale-[0.97] motion-reduce:active:scale-100 focus-ring"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-panvas-accent-blue bg-panvas-accent-blue px-3.5 text-xs font-semibold text-white transition-opacity hover:opacity-95 active:scale-[0.97] motion-reduce:active:scale-100 disabled:opacity-50 focus-ring"
              >
                <Plus size={14} aria-hidden="true" />
                {saving ? 'Saving…' : 'Save Card'}
              </button>
            </div>
          </div>
        </form>
      </section>
    </div>
  );
}

export default QuickAddFlashcardModal;
