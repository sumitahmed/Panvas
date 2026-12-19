import React, { useEffect, useRef, useState } from 'react';
import { Pencil, X } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useUIStore, type RenameEntityType } from '@/stores/uiStore';
import { useWorkspaceStore } from '@/stores/workspaceStore';
import { validateEntityName } from '@/lib/entityName';
import { getProFeaturesExtension } from '@/lib/proExtensionRegistry';

const ENTITY_LABELS: Record<RenameEntityType, string> = {
  workspace: 'Workspace',
  folder: 'Folder',
  notebook: 'Notebook',
  section: 'Section',
  page: 'Page',
  canvas: 'Canvas',
  document: 'Word Document',
  presentation: 'Slide Deck',
};

export function getRenameEntityLabel(type: RenameEntityType): string {
  return ENTITY_LABELS[type];
}

export async function performEntityRename(
  type: RenameEntityType,
  id: string,
  newName: string,
): Promise<string> {
  const label = getRenameEntityLabel(type).toLowerCase();
  const validated = validateEntityName(newName, label);
  const ws = useWorkspaceStore.getState();

  if (type === 'workspace') {
    await ws.renameWorkspace(id, validated);
  } else if (type === 'folder') {
    await ws.renameFolder(id, validated);
  } else if (type === 'notebook') {
    await ws.renameNotebook(id, validated);
  } else if (type === 'section') {
    await ws.renameNotebookSection(id, validated);
  } else if (type === 'page') {
    await ws.renameNotebookPage(id, validated);
  } else if (type === 'canvas') {
    await ws.renameCanvas(id, validated);
  } else if (type === 'document') {
    const pro = getProFeaturesExtension();
    if (!pro) throw new Error('Word document renaming is unavailable.');
    await pro.renameWordDoc(id, validated);
  } else if (type === 'presentation') {
    const pro = getProFeaturesExtension();
    if (!pro) throw new Error('Slide deck renaming is unavailable.');
    await pro.renameSlideDeck(id, validated);
  }

  return validated;
}

export function RenameEntityModal() {
  const { target, closeRenameModal, showToast } = useUIStore(useShallow(state => ({
    target: state.renameModalTarget,
    closeRenameModal: state.closeRenameModal,
    showToast: state.showToast,
  })));
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!target) {
      setError(null);
      setSaving(false);
      return;
    }
    setValue(target.currentName);
    setError(null);
    setSaving(false);
    const frame = requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
    return () => cancelAnimationFrame(frame);
  }, [target]);

  useEffect(() => {
    if (!target) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (!saving) closeRenameModal();
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [target, saving, closeRenameModal]);

  if (!target) return null;

  const entityLabel = getRenameEntityLabel(target.type);
  const trimmed = value.trim();

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (saving) return;

    if (!trimmed) {
      setError(`${entityLabel} name is required.`);
      inputRef.current?.focus();
      return;
    }

    if (trimmed === target.currentName) {
      closeRenameModal();
      return;
    }

    setSaving(true);
    setError(null);
    try {
      const validated = await performEntityRename(target.type, target.id, trimmed);
      closeRenameModal();
      showToast(`Renamed ${entityLabel.toLowerCase()} to "${validated}".`, 'success');
    } catch (err) {
      setError(err instanceof Error ? err.message : `Could not rename ${entityLabel.toLowerCase()}.`);
      setSaving(false);
      inputRef.current?.focus();
    }
  };

  return (
    <div
      className="panvas-layer-modal panvas-modal-wrap max-[599px]:p-3"
      role="presentation"
      onMouseDown={event => {
        if (event.target === event.currentTarget && !saving) closeRenameModal();
      }}
    >
      <div className="panvas-dialog-backdrop absolute inset-0" aria-hidden="true" />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="rename-entity-modal-title"
        className="panvas-dialog relative w-full max-w-sm p-5"
      >
        <button
          type="button"
          onClick={closeRenameModal}
          disabled={saving}
          aria-label="Close rename dialog"
          className="panvas-modal-close absolute right-3.5 top-3.5 min-h-[36px] min-w-[36px] transition-[background-color,color,transform] duration-150 ease-out active:scale-[0.97] focus-ring max-sm:min-h-[44px] max-sm:min-w-[44px] disabled:opacity-50"
        >
          <X size={15} aria-hidden="true" />
        </button>

        <div className="flex items-center gap-3 pr-9">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-panvas-border-subtle bg-panvas-bg-secondary text-panvas-accent-blue">
            <Pencil size={16} aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h2 id="rename-entity-modal-title" className="text-sm font-semibold text-panvas-text-primary">
              Rename {entityLabel}
            </h2>
            <p className="truncate text-xs text-panvas-text-secondary" title={target.currentName}>
              {target.currentName}
            </p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="mt-4 space-y-4">
          <div>
            <label htmlFor="rename-entity-input" className="sr-only">
              New {entityLabel.toLowerCase()} name
            </label>
            <input
              ref={inputRef}
              id="rename-entity-input"
              value={value}
              onChange={event => {
                setValue(event.target.value);
                if (error) setError(null);
              }}
              placeholder={`${entityLabel} name`}
              autoComplete="off"
              aria-invalid={Boolean(error) || undefined}
              aria-describedby={error ? 'rename-entity-error' : undefined}
              className="w-full min-h-[44px] sm:min-h-[38px] rounded-lg border border-panvas-border-default bg-panvas-bg-primary px-3 text-sm text-panvas-text-primary placeholder:text-panvas-text-tertiary transition-[border-color,box-shadow] duration-150 ease-out focus:border-panvas-accent-blue focus:outline-none focus:ring-2 focus:ring-panvas-accent-blue/20"
            />
            {error && (
              <p id="rename-entity-error" role="alert" className="mt-1.5 text-xs text-panvas-accent-rose">
                {error}
              </p>
            )}
          </div>

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={closeRenameModal}
              disabled={saving}
              className="min-h-[44px] sm:min-h-[36px] rounded-lg px-3.5 text-xs font-medium text-panvas-text-secondary transition-[background-color,color,transform] duration-150 ease-out hover:bg-panvas-bg-hover hover:text-panvas-text-primary active:scale-[0.97] focus-ring disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving || !trimmed}
              className="min-h-[44px] sm:min-h-[36px] rounded-lg bg-panvas-accent-blue px-4 text-xs font-medium text-white transition-[opacity,transform] duration-150 ease-out hover:opacity-90 active:scale-[0.97] focus-ring disabled:cursor-not-allowed disabled:opacity-50"
            >
              {saving ? 'Saving…' : 'Save'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
