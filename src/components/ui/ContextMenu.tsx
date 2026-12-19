// ============================================
// Panvas — Context Menu
// ============================================

import React, { useEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { useLocation } from 'wouter';
import { useShallow } from 'zustand/react/shallow';
import {
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  Columns2,
  Folder,
  FolderInput,
  FolderMinus,
  Layers,
  Pencil,
  Trash2,
  Star,
  StarOff,
  Copy,
  FolderPlus,
  Plus,
  MoveRight,
  FileText,
  FileEdit,
  FileUp,
  Download,
  Presentation,
  Printer,
} from 'lucide-react';
import { dispatchOpenInSplit, type SplitPaneTarget } from '@/lib/splitScreenState';
import { useLayoutStore } from '@/stores/layoutStore';
import { useUIStore, type RenameEntityType } from '@/stores/uiStore';
import { collectFolderContentsToMoveToRoot, useWorkspaceStore } from '@/stores/workspaceStore';
import { MAX_HIERARCHY_DEPTH, getNestingDepth } from '@/lib/hierarchyTree';
import { getProFeaturesExtension, hasProFeature } from '@/lib/proExtensionRegistry';
import { RenameEntityModal } from '@/components/library/RenameEntityModal';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';

const EMPTY_LIST: never[] = [];

export function resolveRenameTargetName(
  type: RenameEntityType,
  id: string,
  state: {
    workspaces: ReadonlyArray<{ id: string; name: string }>;
    folders: ReadonlyArray<{ id: string; name: string }>;
    notebooks: ReadonlyArray<{ id: string; name: string }>;
    notebookSections: ReadonlyArray<{ id: string; name: string }>;
    notebookPages: ReadonlyArray<{ id: string; title: string }>;
    canvasFiles: ReadonlyArray<{ id: string; name: string }>;
  },
  fallbackName?: string | null,
): string {
  if (type === 'workspace') return state.workspaces.find(w => w.id === id)?.name ?? fallbackName ?? '';
  if (type === 'folder') return state.folders.find(f => f.id === id)?.name ?? fallbackName ?? '';
  if (type === 'notebook') return state.notebooks.find(n => n.id === id)?.name ?? fallbackName ?? '';
  if (type === 'section') return state.notebookSections.find(s => s.id === id)?.name ?? fallbackName ?? '';
  if (type === 'page') return state.notebookPages.find(p => p.id === id)?.title ?? fallbackName ?? '';
  if (type === 'canvas') return state.canvasFiles.find(c => c.id === id)?.name ?? fallbackName ?? '';
  return fallbackName ?? '';
}

export function resolvePdfOwnerNotebook<
  TPage extends { id: string; type?: string; notebookId: string },
  TNotebook extends { id: string; name: string; workspaceId: string; folderId: string | null },
>(
  pageId: string,
  pages: ReadonlyArray<TPage>,
  notebooks: ReadonlyArray<TNotebook>,
): TNotebook | null {
  const page = pages.find(p => p.id === pageId);
  if (!page || page.type !== 'pdf') return null;
  return notebooks.find(n => n.id === page.notebookId) ?? null;
}

export function canShowMoveToFolder(
  targetType: RenameEntityType,
  targetPage?: { type?: string } | null,
): boolean {
  if (targetType === 'notebook' || targetType === 'canvas' || targetType === 'document' || targetType === 'presentation') {
    return true;
  }
  return targetType === 'page' && targetPage?.type === 'pdf';
}

export function formatDeleteFolderDescription(itemCount: number): string {
  const base = 'Deleting this folder moves all notebooks and files inside back to the root library. Nothing inside will be destroyed.';
  if (itemCount <= 0) return `${base} This folder is empty.`;
  return `${base} ${itemCount} ${itemCount === 1 ? 'item' : 'items'} will move to the root library.`;
}

function isVisibleTreeRenameTarget(id: string): boolean {
  if (typeof document === 'undefined') return false;
  const escaped = typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
    ? CSS.escape(id)
    : id.replace(/"/g, '\\"');
  const el = document.querySelector(`[data-tree-rename-id="${escaped}"]`);
  if (!(el instanceof HTMLElement)) return false;
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0 && el.offsetParent !== null;
}

function DeleteFolderConfirmHost() {
  const { prompt, closeDeleteFolderPrompt, showToast } = useUIStore(useShallow(state => ({
    prompt: state.deleteFolderPrompt,
    closeDeleteFolderPrompt: state.closeDeleteFolderPrompt,
    showToast: state.showToast,
  })));
  const hasPrompt = Boolean(prompt);
  const { folders, notebooks, canvasFiles, activeWorkspaceId } = useWorkspaceStore(useShallow(state => ({
    folders: hasPrompt ? state.folders : EMPTY_LIST,
    notebooks: hasPrompt ? state.notebooks : EMPTY_LIST,
    canvasFiles: hasPrompt ? state.canvasFiles : EMPTY_LIST,
    activeWorkspaceId: hasPrompt ? state.activeWorkspaceId : null,
  })));
  const [officeCount, setOfficeCount] = useState(0);

  useEffect(() => {
    if (!prompt) {
      setOfficeCount(0);
      return;
    }
    const pro = getProFeaturesExtension();
    const wsId = folders.find(f => f.id === prompt.id)?.workspaceId ?? activeWorkspaceId;
    if (!pro || !wsId) {
      setOfficeCount(0);
      return;
    }
    let active = true;
    void Promise.all([pro.listWordDocs(wsId), pro.listSlideDecks(wsId)])
      .then(([docs, decks]) => {
        if (!active) return;
        const count =
          docs.filter(d => d.folderId === prompt.id && !d.deletedAt).length
          + decks.filter(d => d.folderId === prompt.id && !d.deletedAt).length;
        setOfficeCount(count);
      })
      .catch(() => {
        if (active) setOfficeCount(0);
      });
    return () => { active = false; };
  }, [prompt, folders, activeWorkspaceId]);

  if (!prompt) return null;

  const { childFolders, childNotebooks, childCanvases } = collectFolderContentsToMoveToRoot(prompt.id, {
    folders,
    notebooks,
    canvasFiles,
  });
  const totalCount = childFolders.length + childNotebooks.length + childCanvases.length + officeCount;

  const handleConfirm = async () => {
    const { id, name } = prompt;
    try {
      await useWorkspaceStore.getState().deleteFolderMoveContentsToRoot(id);
      closeDeleteFolderPrompt();
      showToast(
        totalCount > 0
          ? `Deleted folder "${name}". Moved ${totalCount} ${totalCount === 1 ? 'item' : 'items'} to root.`
          : `Deleted empty folder "${name}".`,
        'success',
      );
    } catch (err) {
      console.error('[ContextMenu] Failed to delete folder:', err);
      showToast('Could not delete folder.', 'error');
    }
  };

  return (
    <ConfirmDialog
      open
      tone="neutral"
      title={`Delete folder "${prompt.name}"?`}
      description={formatDeleteFolderDescription(totalCount)}
      confirmLabel="Delete folder & keep items"
      cancelLabel="Cancel"
      onCancel={closeDeleteFolderPrompt}
      onConfirm={handleConfirm}
    />
  );
}

export function ContextMenu() {
  const [location, setLocation] = useLocation();
  const {
    contextMenu,
    closeContextMenu,
    setRenamingId,
    openRenameModal,
    openDeleteFolderPrompt,
    openCreateDialog,
    showToast,
  } = useUIStore(useShallow(state => ({
    contextMenu: state.contextMenu,
    closeContextMenu: state.closeContextMenu,
    setRenamingId: state.setRenamingId,
    openRenameModal: state.openRenameModal,
    openDeleteFolderPrompt: state.openDeleteFolderPrompt,
    openCreateDialog: state.openCreateDialog,
    showToast: state.showToast,
  })));
  const isMenuOpen = contextMenu.isOpen;
  const {
    activeWorkspaceId,
    workspaces,
    folders,
    canvasFiles,
    notebooks,
    notebookSections,
    notebookPages,
    activePageId,
    activeCanvasId,
  } = useWorkspaceStore(useShallow(state => ({
    activeWorkspaceId: isMenuOpen ? state.activeWorkspaceId : null,
    workspaces: isMenuOpen ? state.workspaces : EMPTY_LIST,
    folders: isMenuOpen ? state.folders : EMPTY_LIST,
    canvasFiles: isMenuOpen ? state.canvasFiles : EMPTY_LIST,
    notebooks: isMenuOpen ? state.notebooks : EMPTY_LIST,
    notebookSections: isMenuOpen ? state.notebookSections : EMPTY_LIST,
    notebookPages: isMenuOpen ? state.notebookPages : EMPTY_LIST,
    activePageId: isMenuOpen ? state.activePageId : null,
    activeCanvasId: isMenuOpen ? state.activeCanvasId : null,
  })));
  const [isFolderPickerOpen, setIsFolderPickerOpen] = useState(false);
  const [resolvedOfficeMeta, setResolvedOfficeMeta] = useState<{ title?: string; folderId?: string | null } | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setIsFolderPickerOpen(false);
    setResolvedOfficeMeta(null);
    if (!contextMenu.isOpen || !contextMenu.targetId) return;
    if (contextMenu.targetType !== 'document' && contextMenu.targetType !== 'presentation') return;
    const pro = getProFeaturesExtension();
    if (!pro) return;
    let active = true;
    const load = contextMenu.targetType === 'document'
      ? pro.getWordDocSummary(contextMenu.targetId)
      : pro.getSlideDeckSummary(contextMenu.targetId);
    void load
      .then(summary => {
        if (!active || !summary) return;
        setResolvedOfficeMeta({ title: summary.title, folderId: summary.folderId ?? null });
      })
      .catch(() => {});
    return () => { active = false; };
  }, [contextMenu.isOpen, contextMenu.targetId, contextMenu.targetType]);

  const openTargetInSplit = (target: SplitPaneTarget) => {
    closeContextMenu();
    useLayoutStore.getState().openInSplitPane(target);
    dispatchOpenInSplit(target);
    if (location !== '/app' && (activePageId || activeCanvasId)) {
      setLocation('/app');
    } else if (location !== '/app' && !activePageId && !activeCanvasId) {
      showToast('Open a notebook, PDF, or canvas first to view side-by-side.', 'info');
    }
  };

  useEffect(() => {
    const handleClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        closeContextMenu();
      }
    };
    if (contextMenu.isOpen) {
      document.addEventListener('mousedown', handleClick);
    }
    return () => document.removeEventListener('mousedown', handleClick);
  }, [contextMenu.isOpen, closeContextMenu]);

  useEffect(() => {
    if (!contextMenu.isOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeContextMenu();
    };
    document.addEventListener('keydown', closeOnEscape);
    return () => document.removeEventListener('keydown', closeOnEscape);
  }, [contextMenu.isOpen, closeContextMenu]);

  const {
    deleteWorkspace,
    deleteCanvas,
    deleteNotebook,
    deleteNotebookSection,
    deleteNotebookPage,
    togglePinWorkspace,
    togglePinCanvas,
    togglePinNotebook,
    setActiveWorkspace,
    duplicateCanvas,
    moveNotebook,
    moveCanvas,
  } = useWorkspaceStore.getState();

  const renderOverlays = () => (
    <>
      <RenameEntityModal />
      <DeleteFolderConfirmHost />
    </>
  );

  if (!contextMenu.isOpen || !contextMenu.targetId || !contextMenu.targetType) {
    return renderOverlays();
  }

  const { x, y, targetId, targetType, exportTarget, targetName, targetFolderId } = contextMenu;
  const targetPageForMenu = targetType === 'page' ? notebookPages.find(p => p.id === targetId) : undefined;
  const pdfOwnerNotebook = targetType === 'page' ? resolvePdfOwnerNotebook(targetId, notebookPages, notebooks) : null;

  const activeFolders = folders.filter(f => f.workspaceId === activeWorkspaceId && !f.deletedAt);
  const currentFolderId: string | null =
    targetType === 'notebook'
      ? (notebooks.find(n => n.id === targetId)?.folderId ?? null)
      : targetType === 'canvas'
      ? (canvasFiles.find(c => c.id === targetId)?.folderId ?? null)
      : targetType === 'page' && pdfOwnerNotebook
      ? pdfOwnerNotebook.folderId
      : targetType === 'document' || targetType === 'presentation'
      ? (resolvedOfficeMeta?.folderId ?? targetFolderId ?? null)
      : null;

  const moveTargetToFolder = async (nextFolderId: string | null) => {
    const destLabel = nextFolderId
      ? (activeFolders.find(f => f.id === nextFolderId)?.name ?? 'folder')
      : 'root library';
    closeContextMenu();
    try {
      if (targetType === 'notebook') {
        const nb = notebooks.find(n => n.id === targetId);
        const wsId = nb?.workspaceId ?? activeWorkspaceId;
        if (!wsId) return;
        await moveNotebook(targetId, wsId, nextFolderId, null);
        showToast(`Moved notebook to ${destLabel}.`, 'success');
      } else if (targetType === 'canvas') {
        const canvas = canvasFiles.find(c => c.id === targetId);
        const wsId = canvas?.workspaceId ?? activeWorkspaceId;
        if (!wsId) return;
        await moveCanvas(targetId, wsId, nextFolderId, null, null);
        showToast(`Moved canvas to ${destLabel}.`, 'success');
      } else if (targetType === 'page' && pdfOwnerNotebook) {
        await moveNotebook(pdfOwnerNotebook.id, pdfOwnerNotebook.workspaceId, nextFolderId, null);
        showToast(`Moved owning notebook "${pdfOwnerNotebook.name}" to ${destLabel}.`, 'info');
      } else if (targetType === 'document') {
        await getProFeaturesExtension()?.moveWordDocLocation(targetId, {
          notebookId: null,
          sectionId: null,
          folderId: nextFolderId,
        });
        showToast(`Moved document to ${destLabel}.`, 'success');
      } else if (targetType === 'presentation') {
        await getProFeaturesExtension()?.moveSlideDeckLocation(targetId, {
          notebookId: null,
          sectionId: null,
          folderId: nextFolderId,
        });
        showToast(`Moved slide deck to ${destLabel}.`, 'success');
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not move item.', 'error');
    }
  };

  const menuItems: { label: string; icon: React.ReactNode; action: () => void; danger?: boolean; disabled?: boolean }[] = [];

  if (
    targetType === 'workspace' ||
    targetType === 'folder' ||
    targetType === 'canvas' ||
    targetType === 'notebook' ||
    targetType === 'section' ||
    targetType === 'page' ||
    targetType === 'document' ||
    targetType === 'presentation'
  ) {
    menuItems.push({
      label: 'Rename',
      icon: <Pencil size={13} />,
      action: () => {
        const sidebarOpen = useUIStore.getState().isSidebarOpen;
        closeContextMenu();
        if (sidebarOpen && isVisibleTreeRenameTarget(targetId)) {
          setRenamingId(targetId);
          return;
        }
        const resolvedName = resolveRenameTargetName(
          targetType,
          targetId,
          { workspaces, folders, notebooks, notebookSections, notebookPages, canvasFiles },
          resolvedOfficeMeta?.title ?? targetName,
        );
        openRenameModal({
          id: targetId,
          type: targetType,
          currentName: resolvedName,
        });
      },
    });
  }

  // Favorite / Pin (supported items: workspace, canvas, notebook)
  if (targetType === 'workspace' || targetType === 'canvas' || targetType === 'notebook') {
    const isPinned = targetType === 'workspace'
      ? workspaces.find(w => w.id === targetId)?.isPinned
      : targetType === 'canvas'
      ? canvasFiles.find(c => c.id === targetId)?.isPinned
      : notebooks.find(n => n.id === targetId)?.isPinned;

    menuItems.push({
      label: isPinned ? 'Unfavorite' : 'Favorite',
      icon: isPinned ? <StarOff size={13} /> : <Star size={13} />,
      action: () => {
        if (targetType === 'workspace') void togglePinWorkspace(targetId);
        else if (targetType === 'canvas') void togglePinCanvas(targetId);
        else if (targetType === 'notebook') void togglePinNotebook(targetId);
        closeContextMenu();
      },
    });
  }

  if (targetType === 'workspace' || targetType === 'canvas') {
    menuItems.push({
      label: 'New Notebook',
      icon: <BookOpen size={13} />,
      action: () => { setActiveWorkspace(targetId); openCreateDialog('notebook'); closeContextMenu(); },
    });
  }

  // Add sub-items (for folders and workspaces)
  if (targetType === 'workspace') {
    menuItems.push({
      label: 'New Canvas',
      icon: <Plus size={13} />,
      action: () => {
        setActiveWorkspace(targetId);
        openCreateDialog('canvas');
        closeContextMenu();
      },
    });
    menuItems.push({
      label: 'New Folder',
      icon: <FolderPlus size={13} />,
      action: () => {
        setActiveWorkspace(targetId);
        openCreateDialog('folder');
        closeContextMenu();
      },
    });
    menuItems.push({
      label: 'New Notebook Here',
      icon: <BookOpen size={13} />,
      action: () => { openCreateDialog('notebook', targetId); closeContextMenu(); },
    });
  }

  if (targetType === 'notebook') {
    const nbDepth = getNestingDepth(targetId, notebooks.filter(n => !n.deletedAt), 'notebook');
    const atMaxNbDepth = nbDepth >= MAX_HIERARCHY_DEPTH - 1;
    menuItems.push({
      label: 'New Sub-Notebook',
      icon: <BookOpen size={13} />,
      disabled: atMaxNbDepth,
      action: () => {
        if (atMaxNbDepth) {
          showToast(`Maximum nesting depth (${MAX_HIERARCHY_DEPTH}) reached.`, 'error');
          closeContextMenu();
          return;
        }
        openCreateDialog('notebook', targetId, 'notebook');
        closeContextMenu();
      },
    });
    menuItems.push({
      label: 'New Canvas',
      icon: <Plus size={13} />,
      action: () => { openCreateDialog('canvas', targetId, 'notebook'); closeContextMenu(); },
    });
    menuItems.push({
      label: 'New Section',
      icon: <FolderPlus size={13} />,
      action: () => { openCreateDialog('section', targetId); closeContextMenu(); },
    });
    menuItems.push({
      label: 'Import PDF (.pdf)',
      icon: <FileUp size={13} />,
      action: () => {
        window.dispatchEvent(new CustomEvent('panvas:import-pdf-file', { detail: { notebookId: targetId } }));
        closeContextMenu();
      },
    });
    if (hasProFeature('word') || hasProFeature('slides')) {
      menuItems.push({
        label: 'Import Word / PowerPoint',
        icon: <FileText size={13} />,
        action: () => {
          window.dispatchEvent(new CustomEvent('panvas:import-office-file', { detail: { accept: '.docx,.pptx', notebookId: targetId } }));
          closeContextMenu();
        },
      });
    }
    menuItems.push({
      label: 'Export Notebook to PDF',
      icon: <Download size={13} />,
      action: () => {
        closeContextMenu();
        void import('@/services/pdf/notebookExportCommands')
          .then(({ exportNotebookToPdf }) => exportNotebookToPdf(exportTarget?.type === 'notebook' ? exportTarget : targetId))
          .catch(err => console.error('[ContextMenu] Failed to load PDF export:', err));
      },
    });
    if (hasProFeature('flashcards')) {
      menuItems.push({
        label: 'Add Flashcard',
        icon: <Layers size={13} />,
        action: () => {
          const nb = notebooks.find(n => n.id === targetId);
          closeContextMenu();
          window.dispatchEvent(
            new CustomEvent('panvas:create-flashcard', {
              detail: { notebookId: targetId, deckName: nb?.name },
            }),
          );
        },
      });
    }
    menuItems.push({
      label: 'Print Notebook',
      icon: <Printer size={13} />,
      action: () => {
        closeContextMenu();
        void import('@/services/pdf/notebookExportCommands')
          .then(({ printNotebook }) => printNotebook(exportTarget?.type === 'notebook' ? exportTarget : targetId))
          .catch(err => console.error('[ContextMenu] Failed to load PDF print:', err));
      },
    });
  }

  if (targetType === 'page') {
    const targetPage = notebookPages.find(p => p.id === targetId);
    const targetNotebook = targetPage ? notebooks.find(n => n.id === targetPage.notebookId) : undefined;
    menuItems.push({
      label: 'New Page',
      icon: <FileText size={13} />,
      action: () => {
        if (targetPage?.sectionId) {
          openCreateDialog('page', targetPage.sectionId);
        }
        closeContextMenu();
      },
    });
    menuItems.push({
      label: 'Open in Split View',
      icon: <Columns2 size={13} />,
      action: () => {
        openTargetInSplit({
          kind: targetPage?.type === 'pdf' ? 'pdf' : 'notebook-page',
          id: targetId,
          ...(targetPage?.title ? { title: targetPage.title } : {}),
        });
      },
    });
    if (hasProFeature('flashcards')) {
      menuItems.push({
        label: 'Add Flashcard',
        icon: <Layers size={13} />,
        action: () => {
          closeContextMenu();
          window.dispatchEvent(
            new CustomEvent('panvas:create-flashcard', {
              detail: {
                notebookId: targetPage?.notebookId,
                pageId: targetId,
                deckName: targetNotebook?.name,
              },
            }),
          );
        },
      });
    }
    if (targetPage?.type === 'pdf' && targetPage.pdfDataId && hasProFeature('pdf-convert')) {
      menuItems.push({
        label: 'Convert to Editable Notebook',
        icon: <FileEdit size={13} />,
        action: () => {
          closeContextMenu();
          window.dispatchEvent(
            new CustomEvent('panvas:convert-pdf-to-notebook', {
              detail: {
                pageId: targetPage.id,
                pdfDataId: targetPage.pdfDataId,
                pdfTitle: targetPage.title,
                notebookId: targetPage.notebookId,
              },
            }),
          );
        },
      });
    }
    if (targetPage?.type !== 'pdf' && hasProFeature('word')) {
      menuItems.push({
        label: 'Export Page to Word (.docx)',
        icon: <FileText size={13} />,
        action: () => {
          closeContextMenu();
          window.dispatchEvent(
            new CustomEvent('panvas:export-page-docx', {
              detail: {
                pageId: targetId,
                notebookId: targetPage?.notebookId,
              },
            }),
          );
        },
      });
    }
    menuItems.push({
      label: 'Export Page to PDF',
      icon: <Download size={13} />,
      action: () => {
        closeContextMenu();
        void import('@/services/pdf/notebookExportCommands')
          .then(({ exportPageToPdf }) => exportPageToPdf(exportTarget?.type === 'page' ? exportTarget : targetId))
          .catch(err => console.error('[ContextMenu] Failed to load PDF export:', err));
      },
    });
    menuItems.push({
      label: 'Print Page',
      icon: <Printer size={13} />,
      action: () => {
        closeContextMenu();
        void import('@/services/pdf/notebookExportCommands')
          .then(({ printPage }) => printPage(exportTarget?.type === 'page' ? exportTarget : targetId))
          .catch(err => console.error('[ContextMenu] Failed to load PDF print:', err));
      },
    });
  }

  if (targetType === 'section') {
    const secDepth = getNestingDepth(targetId, notebookSections.filter(s => !s.deletedAt), 'section');
    const atMaxSecDepth = secDepth >= MAX_HIERARCHY_DEPTH - 1;
    menuItems.push({
      label: 'New Sub-Section',
      icon: <FolderPlus size={13} />,
      disabled: atMaxSecDepth,
      action: () => {
        if (atMaxSecDepth) {
          showToast(`Maximum nesting depth (${MAX_HIERARCHY_DEPTH}) reached.`, 'error');
          closeContextMenu();
          return;
        }
        openCreateDialog('section', targetId, 'section');
        closeContextMenu();
      },
    });
    menuItems.push({
      label: 'New Canvas',
      icon: <Plus size={13} />,
      action: () => { openCreateDialog('canvas', targetId, 'section'); closeContextMenu(); },
    });
    const targetSec = notebookSections.find(s => s.id === targetId);
    menuItems.push({
      label: 'New Page',
      icon: <Plus size={13} />,
      action: () => { openCreateDialog('page', targetId); closeContextMenu(); },
    });
    if (hasProFeature('word')) {
      menuItems.push({
        label: 'New Word Doc (.docx)',
        icon: <FileText size={13} />,
        action: () => {
          window.dispatchEvent(new CustomEvent('panvas:new-docx', { detail: { notebookId: targetSec?.notebookId, sectionId: targetId } }));
          closeContextMenu();
        },
      });
    }
    if (hasProFeature('slides')) {
      menuItems.push({
        label: 'New Slide Deck (.pptx)',
        icon: <Presentation size={13} />,
        action: () => {
          window.dispatchEvent(new CustomEvent('panvas:new-pptx', { detail: { notebookId: targetSec?.notebookId, sectionId: targetId } }));
          closeContextMenu();
        },
      });
    }
    menuItems.push({
      label: 'Import PDF (.pdf)',
      icon: <FileUp size={13} />,
      action: () => {
        window.dispatchEvent(new CustomEvent('panvas:import-pdf-file', { detail: { notebookId: targetSec?.notebookId, sectionId: targetId } }));
        closeContextMenu();
      },
    });
    if (hasProFeature('word') || hasProFeature('slides')) {
      menuItems.push({
        label: 'Import Word / PowerPoint',
        icon: <FileUp size={13} />,
        action: () => {
          window.dispatchEvent(new CustomEvent('panvas:import-office-file', { detail: { accept: '.docx,.pptx', notebookId: targetSec?.notebookId, sectionId: targetId } }));
          closeContextMenu();
        },
      });
    }
    menuItems.push({
      label: 'Export Section to PDF',
      icon: <Download size={13} />,
      action: () => {
        closeContextMenu();
        void import('@/services/pdf/notebookExportCommands')
          .then(({ exportSectionToPdf }) => exportSectionToPdf(exportTarget?.type === 'section' ? exportTarget : targetId))
          .catch(err => console.error('[ContextMenu] Failed to load PDF export:', err));
      },
    });
    menuItems.push({
      label: 'Print Section',
      icon: <Printer size={13} />,
      action: () => {
        closeContextMenu();
        void import('@/services/pdf/notebookExportCommands')
          .then(({ printSection }) => printSection(exportTarget?.type === 'section' ? exportTarget : targetId))
          .catch(err => console.error('[ContextMenu] Failed to load PDF print:', err));
      },
    });
  }

  if (targetType === 'folder') {
    menuItems.push({
      label: 'New Canvas Here',
      icon: <Plus size={13} />,
      action: () => { openCreateDialog('canvas', targetId, 'folder'); closeContextMenu(); },
    });
    menuItems.push({
      label: 'New Subfolder',
      icon: <FolderPlus size={13} />,
      action: () => { openCreateDialog('folder', targetId); closeContextMenu(); },
    });
  }

  if (targetType === 'canvas') {
    menuItems.push({
      label: 'Duplicate Canvas',
      icon: <Copy size={13} />,
      action: () => { duplicateCanvas(targetId); closeContextMenu(); },
    });
  }

  if (targetType === 'document' || targetType === 'presentation') {
    menuItems.push({
      label: 'Open in Split View',
      icon: <Columns2 size={13} />,
      action: () => {
        openTargetInSplit({
          kind: targetType === 'document' ? 'word-doc' : 'slide-deck',
          id: targetId,
        });
      },
    });
    menuItems.push({
      label: targetType === 'document' ? 'Export (.docx)' : 'Export (.pptx)',
      icon: <Download size={13} />,
      action: () => {
        closeContextMenu();
        window.dispatchEvent(new CustomEvent('panvas:office-action', { detail: { kind: 'export', docType: targetType, id: targetId } }));
      },
    });
    menuItems.push({
      label: 'Move to Section / Standalone',
      icon: <MoveRight size={13} />,
      action: () => {
        closeContextMenu();
        window.dispatchEvent(new CustomEvent('panvas:office-action', { detail: { kind: 'move', docType: targetType, id: targetId } }));
      },
    });
    menuItems.push({
      label: 'Delete',
      icon: <Trash2 size={13} />,
      danger: true,
      action: () => {
        closeContextMenu();
        window.dispatchEvent(new CustomEvent('panvas:office-action', { detail: { kind: 'delete', docType: targetType, id: targetId } }));
      },
    });
  }

  const showMoveToFolder = canShowMoveToFolder(targetType, targetPageForMenu);

  // Delete
  if (
    targetType === 'workspace' ||
    targetType === 'folder' ||
    targetType === 'canvas' ||
    targetType === 'notebook' ||
    targetType === 'section' ||
    targetType === 'page'
  ) {
    menuItems.push({
      label: targetType === 'folder' ? 'Delete folder' : 'Delete',
      icon: <Trash2 size={13} />,
      danger: true,
      action: () => {
        if (targetType === 'folder') {
          const folderName = folders.find(f => f.id === targetId)?.name ?? targetName ?? 'Folder';
          closeContextMenu();
          openDeleteFolderPrompt({ id: targetId, name: folderName });
          return;
        }
        closeContextMenu();
        const op =
          targetType === 'workspace' ? deleteWorkspace(targetId)
          : targetType === 'canvas' ? deleteCanvas(targetId)
          : targetType === 'notebook' ? deleteNotebook(targetId)
          : targetType === 'section' ? deleteNotebookSection(targetId)
          : deleteNotebookPage(targetId);
        void Promise.resolve(op).catch((err) => {
          console.error(`[ContextMenu] Failed to delete ${targetType}:`, err);
          showToast(`Could not delete ${targetType}.`, 'error');
        });
      },
    });
  }

  const menuWidth = 220;
  const folderExtraRows = showMoveToFolder
    ? (currentFolderId !== null ? 2 : 1) + (isFolderPickerOpen ? Math.min(activeFolders.length, 6) : 0)
    : 0;
  const estimatedHeight = Math.min((menuItems.length + folderExtraRows) * 36 + 12, window.innerHeight - 16);

  return (
    <>
      <motion.div
        ref={ref}
        role="menu"
        aria-label="Item actions"
        initial={{ opacity: 0, scale: 0.96 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ duration: 0.15, ease: 'easeOut' }}
        className="panvas-overlay panvas-menu fixed w-[220px] max-h-[calc(100dvh-16px)] overflow-y-auto overscroll-contain p-1.5"
        style={{
          left: Math.max(8, Math.min(x, window.innerWidth - menuWidth - 8)),
          top: Math.max(8, Math.min(y, window.innerHeight - estimatedHeight - 8)),
        }}
      >
        {menuItems.map((item, i) => (
          <React.Fragment key={item.label + i}>
            {item.danger && showMoveToFolder && (
              <div className="my-1 border-t border-panvas-border-subtle pt-1">
                <button
                  type="button"
                  role="menuitem"
                  aria-expanded={isFolderPickerOpen}
                  onClick={() => setIsFolderPickerOpen(open => !open)}
                  className="panvas-menu-item justify-between transition-[background-color,color,transform] duration-150 ease-out active:scale-[0.98]"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <FolderInput size={13} className="shrink-0" />
                    <span className="truncate">Move to folder…</span>
                  </span>
                  {isFolderPickerOpen ? <ChevronDown size={12} className="shrink-0 text-panvas-text-tertiary" /> : <ChevronRight size={12} className="shrink-0 text-panvas-text-tertiary" />}
                </button>
                {isFolderPickerOpen && (
                  <div className="mt-0.5 max-h-48 space-y-0.5 overflow-y-auto pl-2 pr-0.5" role="group" aria-label="Choose folder">
                    {activeFolders.length === 0 ? (
                      <div className="px-2 py-1.5 text-xs text-panvas-text-tertiary">No folders yet</div>
                    ) : (
                      activeFolders.map(folder => {
                        const isCurrent = folder.id === currentFolderId;
                        return (
                          <button
                            key={folder.id}
                            type="button"
                            role="menuitem"
                            aria-current={isCurrent ? 'true' : undefined}
                            disabled={isCurrent}
                            onClick={() => void moveTargetToFolder(folder.id)}
                            className={`panvas-menu-item justify-between text-xs transition-[background-color,color,transform] duration-150 ease-out active:scale-[0.98] ${
                              isCurrent
                                ? 'bg-panvas-bg-active text-panvas-accent-blue cursor-default'
                                : 'text-panvas-text-secondary hover:text-panvas-text-primary'
                            }`}
                          >
                            <span className="flex min-w-0 items-center gap-2">
                              <Folder size={12} className="shrink-0" />
                              <span className="truncate">{folder.name}</span>
                            </span>
                            {isCurrent && <Check size={12} className="shrink-0" />}
                          </button>
                        );
                      })
                    )}
                  </div>
                )}
                {currentFolderId !== null && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => void moveTargetToFolder(null)}
                    className="panvas-menu-item transition-[background-color,color,transform] duration-150 ease-out active:scale-[0.98]"
                  >
                    <FolderMinus size={13} className="shrink-0" />
                    <span>Remove from folder</span>
                  </button>
                )}
                <div className="my-1 border-t border-panvas-border-subtle" role="separator" />
              </div>
            )}
            <button
              type="button"
              onClick={item.action}
              role="menuitem"
              aria-disabled={item.disabled || undefined}
              title={item.disabled ? `Maximum nesting depth (${MAX_HIERARCHY_DEPTH}) reached` : undefined}
              className={`panvas-menu-item transition-[background-color,color,transform] duration-150 ease-out active:scale-[0.98] ${item.danger
                ? 'text-panvas-accent-rose hover:bg-panvas-accent-rose/10'
                : ''
              } ${item.disabled ? 'opacity-50 cursor-not-allowed' : ''}`}
            >
              {item.icon}
              <span>{item.label}</span>
            </button>
          </React.Fragment>
        ))}
      </motion.div>
      {renderOverlays()}
    </>
  );
}
