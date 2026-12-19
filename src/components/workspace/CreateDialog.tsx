import { TEMPLATE_REGISTRY } from '@/components/notebook/templates/TemplateRegistry';
import { TemplatePreview } from '@/components/notebook/templates/TemplatePreview';
import { createEmptyDrawingData, type PageTemplate } from '@/components/notebook/engine/drawingTypes';
import { useNotebookSettingsStore } from '@/stores/notebookSettingsStore';
import { deleteCustomTemplate, toCustomTemplateId, useCustomTemplates } from '@/services/templates/customTemplateService';
// ============================================
// Panvas — Create Dialog
// ============================================

import React, { Suspense, lazy, useState, useRef, useEffect, useLayoutEffect } from 'react';
import { X, FileText, Folder, Briefcase, BookOpen, ListTree, Plus, Trash2 } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useUIStore } from '@/stores/uiStore';
import { useWorkspaceStore } from '@/stores/workspaceStore';
import type { NotebookCover } from '@/types/notebook';
import { DEFAULT_NOTEBOOK_COVER } from '@/components/library/notebookCovers';
import { validateEntityName } from '@/lib/entityName';
import { useLocation } from 'wouter';
import type { NewDocumentPageOptions } from '@/stores/workspaceStore';
import '../../styles/bookshelf.css';

const NotebookCoverPicker = lazy(() =>
  import('@/components/library/NotebookCoverPicker').then(module => ({ default: module.NotebookCoverPicker })),
);
const CustomTemplateBuilderModal = lazy(() =>
  import('@/components/notebook/templates/CustomTemplateBuilderModal').then(module => ({ default: module.CustomTemplateBuilderModal })),
);

export function CreateDialog() {
  const {
    isCreateDialogOpen,
    createDialogType,
    createDialogParentId,
    createDialogParentType,
    createDialogLayoutMode,
    createDialogAfterPageId,
    setDocumentFocusPageId,
    closeCreateDialog,
    showToast,
  } = useUIStore(useShallow(state => ({
    isCreateDialogOpen: state.isCreateDialogOpen,
    createDialogType: state.createDialogType,
    createDialogParentId: state.createDialogParentId,
    createDialogParentType: state.createDialogParentType,
    createDialogLayoutMode: state.createDialogLayoutMode,
    createDialogAfterPageId: state.createDialogAfterPageId,
    setDocumentFocusPageId: state.setDocumentFocusPageId,
    closeCreateDialog: state.closeCreateDialog,
    showToast: state.showToast,
  })));

  const {
    createWorkspace,
    createFolder,
    createNotebook,
    createNotebookSection,
    createNotebookPage,
    createCanvas,
    setActiveCanvas,
    setActivePage,
    reorderPages,
  } = useWorkspaceStore(useShallow(state => ({
    createWorkspace: state.createWorkspace,
    createFolder: state.createFolder,
    createNotebook: state.createNotebook,
    createNotebookSection: state.createNotebookSection,
    createNotebookPage: state.createNotebookPage,
    createCanvas: state.createCanvas,
    setActiveCanvas: state.setActiveCanvas,
    setActivePage: state.setActivePage,
    reorderPages: state.reorderPages,
  })));
  const [name, setName] = useState('');
  const [cover, setCover] = useState<NotebookCover>(DEFAULT_NOTEBOOK_COVER);
  const [template, setTemplate] = useState<PageTemplate>('Blank');
  const [layoutMode, setLayoutMode] = useState<'document' | 'freeform'>('document');
  const [pageSize, setPageSize] = useState<NewDocumentPageOptions['pageSize']>('A4');
  const [isCustomBuilderOpen, setIsCustomBuilderOpen] = useState(false);
  const [confirmDeleteTemplateId, setConfirmDeleteTemplateId] = useState<string | null>(null);
  const customTemplates = useCustomTemplates();
  const [, navigate] = useLocation();
  const inputRef = useRef<HTMLInputElement>(null);

  useLayoutEffect(() => {
    if (isCreateDialogOpen) {
      setName('');
      setTemplate(useNotebookSettingsStore.getState().template);
      setCover({ ...DEFAULT_NOTEBOOK_COVER });
      setLayoutMode(createDialogLayoutMode ?? 'document');
      setPageSize('A4');
      setConfirmDeleteTemplateId(null);
      setTimeout(() => inputRef.current?.focus(), 50);
    }
  }, [isCreateDialogOpen, createDialogLayoutMode]);

  const handleDeleteCustomTemplate = async (rawId: string, templateId: PageTemplate, templateName: string) => {
    try {
      await deleteCustomTemplate(rawId);
      setConfirmDeleteTemplateId(null);
      if (template === templateId) setTemplate('Blank');
      showToast(`Deleted template "${templateName}".`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not delete template.', 'error');
    }
  };

  // Handle Escape key to close dialog
  useEffect(() => {
    if (!isCreateDialogOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeCreateDialog();
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [isCreateDialogOpen, closeCreateDialog]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;

    try {
      // Filesystem-safe names (Windows reserved device names like CON/LPT1,
      // illegal characters) are rejected here with a clean error before any
      // store or repository path runs. Valid names pass through unchanged.
      const entityKindLabel = createDialogType === 'notebook' && createDialogParentType === 'notebook'
        ? 'notebook'
        : createDialogType === 'section' && createDialogParentType === 'section'
          ? 'section'
          : current.title.toLowerCase();
      const validated = validateEntityName(trimmed, entityKindLabel);
      if (createDialogType === 'workspace') {
        await createWorkspace(validated);
      } else if (createDialogType === 'folder') {
        await createFolder(createDialogParentId, validated);
      } else if (createDialogType === 'notebook') {
        if (createDialogParentType === 'notebook' && createDialogParentId) {
          const parentNb = useWorkspaceStore.getState().notebooks.find(n => n.id === createDialogParentId);
          await createNotebook(parentNb?.folderId ?? null, validated, cover, template, createDialogParentId);
        } else {
          await createNotebook(createDialogParentId, validated, cover, template);
        }
      } else if (createDialogType === 'section' && createDialogParentId) {
        if (createDialogParentType === 'section') {
          const parentSection = useWorkspaceStore.getState().notebookSections.find(s => s.id === createDialogParentId);
          if (!parentSection) throw new Error('Parent section not found.');
          await createNotebookSection(parentSection.notebookId, validated, parentSection.id);
        } else {
          await createNotebookSection(createDialogParentId, validated);
        }
      } else if (createDialogType === 'page' && createDialogParentId) {
        const page = await createNotebookPage(createDialogParentId, validated, { layoutMode, pageSize });
        if (createDialogAfterPageId) {
          const ids = useWorkspaceStore.getState().notebookPages.filter(item => !item.deletedAt && item.sectionId === createDialogParentId && item.id !== page.id).sort((a, b) => a.order - b.order).map(item => item.id);
          const previousIndex = ids.indexOf(createDialogAfterPageId);
          ids.splice(previousIndex >= 0 ? previousIndex + 1 : ids.length, 0, page.id);
          await reorderPages(ids);
        }
        if (layoutMode === 'document') setDocumentFocusPageId(page.id);
        setActivePage(page.id);
        navigate('/app');
      } else if (createDialogType === 'canvas') {
        const folderId = (!createDialogParentType || createDialogParentType === 'folder') ? createDialogParentId : null;
        const notebookId = createDialogParentType === 'notebook' ? createDialogParentId : null;
        const sectionId = createDialogParentType === 'section' ? createDialogParentId : null;
        const canvas = await createCanvas(folderId, notebookId, sectionId, validated);
        setActiveCanvas(canvas.id);
      }
      closeCreateDialog();
    } catch (err) {
      console.error('Failed to create:', err);
      const cleanDetail = err instanceof Error && typeof err.message === 'string' && !err.message.includes('\\') && !err.message.includes('/') && err.message.length < 80
        ? `: ${err.message}`
        : '.';
      showToast(`Couldn't create ${current.title.toLowerCase()}${cleanDetail}`, 'error');
    }
  };

  const config = {
    workspace: { icon: <Briefcase size={18} className="text-panvas-accent-violet" />, title: 'New Workspace', description: 'Top-level space for items.', placeholder: 'Workspace name...' },
    folder: { icon: <Folder size={18} className="text-panvas-accent-amber" />, title: 'New Folder', description: 'Organize notebooks & canvases.', placeholder: 'Folder name...' },
    notebook: createDialogParentType === 'notebook'
      ? { icon: <BookOpen size={18} className="text-panvas-accent-blue" />, title: 'New Sub-Notebook', description: 'Nested inside the selected notebook.', placeholder: 'Sub-notebook name...' }
      : { icon: <BookOpen size={18} className="text-panvas-accent-blue" />, title: 'New Notebook', description: 'Pages, sections, handwriting.', placeholder: 'Notebook name...' },
    section: createDialogParentType === 'section'
      ? { icon: <ListTree size={18} className="text-panvas-accent-emerald" />, title: 'New Sub-Section', description: 'Nested section inside the selected section.', placeholder: 'Sub-section name...' }
      : { icon: <ListTree size={18} className="text-panvas-accent-emerald" />, title: 'New Section', description: 'Add a notebook section.', placeholder: 'Section name...' },
    page: { icon: <FileText size={18} className="text-panvas-accent-violet" />, title: 'New Page', description: 'Document sheets or Freeform.', placeholder: 'Page title...' },
    canvas: { icon: <FileText size={18} className="text-panvas-accent-blue" />, title: 'New Canvas', description: 'Infinite visual workspace.', placeholder: 'Canvas name...' },
  };

  const current = createDialogType ? config[createDialogType] : config.canvas;
  if (!isCreateDialogOpen) return null;
  const baseProps = createEmptyDrawingData().properties;

  return (
    <>
      <div className="panvas-layer-modal panvas-modal-wrap max-[599px]:p-2">
        <div className="panvas-dialog-backdrop absolute inset-0" onClick={closeCreateDialog} />
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="create-dialog-title"
          className={`panvas-dialog relative max-h-[calc(100dvh-1rem)] w-full overflow-y-auto p-5 ${createDialogType === 'notebook' ? 'max-w-xl' : 'max-w-sm'}`}
        >
          <button type="button" onClick={closeCreateDialog} className="panvas-modal-close absolute top-3.5 right-3.5 focus-ring" aria-label="Close dialog">
            <X size={15} />
          </button>

          <div className="panvas-cd-hdr">
            <div className="panvas-cd-ic">{current.icon}</div>
            <div><h2 id="create-dialog-title" className="panvas-cd-h2">{current.title}</h2><p className="panvas-cd-desc">{current.description}</p></div>
          </div>

          {/* Form */}
          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <input
                ref={inputRef}
                value={name}
                onChange={e => setName(e.target.value)}
                placeholder={current.placeholder}
                className="panvas-cd-input"
                id="create-dialog-input"
                autoComplete="off"
              />
            </div>
            {createDialogType === 'notebook' && (
              <Suspense fallback={<div className="panvas-lw-cload">Loading Cover Studio…</div>}>
                <NotebookCoverPicker value={cover} onChange={setCover} title={name || 'Notebook'} />
              </Suspense>
            )}
            {createDialogType === 'page' && <div className="panvas-cd-pg">
              <fieldset><legend className="mb-1.5">Writing layout</legend><div className="panvas-cd-g2">
                {(['document', 'freeform'] as const).map(mode => <button key={mode} type="button" aria-pressed={layoutMode === mode} onClick={() => setLayoutMode(mode)} className={`panvas-cd-choice focus-ring ${layoutMode === mode ? 'panvas-cd-choice--active' : ''}`}>
                  <span className="block font-medium">{mode === 'document' ? 'Document' : 'Freeform'}</span><span className="mt-1 block text-2xs text-panvas-text-secondary">{mode === 'document' ? 'Text flows across sheets' : 'Text boxes and handwriting'}</span>
                </button>)}
              </div></fieldset>
              <fieldset><legend className="mb-1.5">Paper size</legend><div className="panvas-cd-szrow">
                {(['A4', 'A3', 'A5', 'Letter', 'Infinite'] as const).map(size => <button key={size} type="button" aria-pressed={pageSize === size} onClick={() => setPageSize(size)} className={`panvas-cd-size focus-ring ${pageSize === size ? 'panvas-cd-size--active' : ''}`}>{size}</button>)}
              </div></fieldset>
              <p className="text-2xs leading-relaxed">{layoutMode === 'freeform' ? 'Place text boxes and handwriting anywhere on the page.' : pageSize === 'Infinite' ? 'One continuous document with a fixed writing width.' : 'Text continues onto the next sheet automatically.'}</p>
            </div>}
            {createDialogType === 'notebook' && <fieldset className="mt-3 min-w-0">
              <div className="mb-2 flex items-center justify-between">
                <legend className="text-xs font-medium text-panvas-text-secondary">Paper for new pages</legend>
                <button type="button" onClick={() => setIsCustomBuilderOpen(true)} className="panvas-cd-add focus-ring"><Plus size={12} /> Create Custom Template</button>
              </div>
              <div className="relative min-w-0">
                <div className="panvas-cd-strip overflow-x-auto">
                  {[
                    ...customTemplates.map(r => ({ id: toCustomTemplateId(r.id) as PageTemplate, name: r.name, title: r.name, bg: r.paperColor, rec: r, props: { ...baseProps, paperColor: r.paperColor, ruleLineColor: r.ruleLineColor, margins: r.margins } })),
                    ...Object.values(TEMPLATE_REGISTRY).map(t => ({ id: t.id, name: t.name, title: t.description, bg: undefined, rec: undefined, props: baseProps })),
                  ].map(item => {
                    const isCustom = Boolean(item.rec);
                    const isConfirming = isCustom && confirmDeleteTemplateId === item.rec!.id;
                    return (
                      <div key={item.id} className="group relative flex-shrink-0">
                        <button
                          type="button"
                          aria-pressed={template === item.id}
                          onClick={() => setTemplate(item.id)}
                          title={item.title}
                          className={`panvas-tpl-strip-card focus-ring ${template === item.id ? 'panvas-tpl-strip-card--active' : 'hover:bg-panvas-bg-hover'}`}
                        >
                          <div className="panvas-cd-thumb" style={item.bg ? { backgroundColor: item.bg } : undefined}>
                            <TemplatePreview template={item.id} properties={item.props} backgroundColor={item.bg} customTemplate={item.rec} />
                          </div>
                          <span className="panvas-cd-cname">{item.name}</span>
                        </button>
                        {isCustom && !isConfirming && (
                          <button
                            type="button"
                            onClick={event => {
                              event.stopPropagation();
                              setConfirmDeleteTemplateId(item.rec!.id);
                            }}
                            aria-label={`Delete template ${item.name}`}
                            title={`Delete template ${item.name}`}
                            className="absolute right-1 top-1 flex h-6 w-6 items-center justify-center rounded-md border border-panvas-border-default bg-panvas-bg-elevated/95 text-panvas-text-secondary opacity-0 shadow-sm transition-[opacity,background-color,color,transform] duration-150 ease-out hover:border-panvas-accent-rose/40 hover:bg-panvas-accent-rose/10 hover:text-panvas-accent-rose focus:opacity-100 group-hover:opacity-100 active:scale-[0.97] max-sm:opacity-100 focus-ring"
                          >
                            <Trash2 size={11} aria-hidden="true" />
                          </button>
                        )}
                        {isConfirming && (
                          <div
                            role="group"
                            aria-label={`Confirm delete ${item.name}`}
                            className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-1 rounded-lg border border-panvas-accent-rose/40 bg-panvas-bg-elevated/95 p-1.5 backdrop-blur-sm"
                          >
                            <span className="text-[10px] font-semibold text-panvas-text-primary">Delete?</span>
                            <div className="flex w-full items-center justify-center gap-1">
                              <button
                                type="button"
                                onClick={() => void handleDeleteCustomTemplate(item.rec!.id, item.id, item.name)}
                                className="min-h-[26px] rounded bg-panvas-accent-rose px-1.5 text-[10px] font-medium text-white transition-[opacity,transform] duration-150 ease-out hover:opacity-90 active:scale-[0.97] focus-ring"
                              >
                                Delete
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteTemplateId(null)}
                                className="min-h-[26px] rounded border border-panvas-border-default bg-panvas-bg-secondary px-1.5 text-[10px] font-medium text-panvas-text-secondary transition-[background-color,color,transform] duration-150 ease-out hover:bg-panvas-bg-hover hover:text-panvas-text-primary active:scale-[0.97] focus-ring"
                              >
                                Cancel
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
                <div aria-hidden="true" className="panvas-cd-fade" />
              </div>
            </fieldset>}

            <div className="panvas-cd-ftr">
              <button type="button" onClick={closeCreateDialog} className="panvas-cd-cancel focus-ring">Cancel</button>
              <button type="submit" disabled={!name.trim()} className="panvas-cd-submit focus-ring">Create</button>
            </div>
          </form>
        </div>
      </div>
      {isCustomBuilderOpen && (
        <Suspense fallback={null}>
          <CustomTemplateBuilderModal
            isOpen={isCustomBuilderOpen}
            onClose={() => setIsCustomBuilderOpen(false)}
            onSaved={(_record, templateId) => setTemplate(templateId)}
          />
        </Suspense>
      )}
    </>
  );
}
