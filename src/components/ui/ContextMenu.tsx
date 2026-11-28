// ============================================
// Panvas — Context Menu
// ============================================

import React, { useEffect, useRef } from 'react';
import { motion } from 'framer-motion';
import { useLocation } from 'wouter';
import {
  BookOpen,
  Columns2,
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
import { useUIStore } from '@/stores/uiStore';
import { useWorkspaceStore } from '@/stores/workspaceStore';
import { MAX_HIERARCHY_DEPTH, getNestingDepth } from '@/lib/hierarchyTree';
import { hasProFeature } from '@/lib/proExtensionRegistry';

export function ContextMenu() {
  const [location, setLocation] = useLocation();
  const { contextMenu, closeContextMenu, setRenamingId, openCreateDialog, showToast } = useUIStore();
  const {
    deleteWorkspace,
    deleteFolder,
    deleteCanvas,
    deleteNotebook,
    deleteNotebookSection,
    deleteNotebookPage,
    togglePinWorkspace,
    togglePinCanvas,
    togglePinNotebook,
    setActiveWorkspace,
    duplicateCanvas,
    workspaces,
    canvasFiles,
    notebooks,
    notebookSections,
    notebookPages,
    activePageId,
    activeCanvasId,
  } = useWorkspaceStore();
  const ref = useRef<HTMLDivElement>(null);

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

  if (!contextMenu.isOpen || !contextMenu.targetId || !contextMenu.targetType) {
    return null;
  }

  const { x, y, targetId, targetType, exportTarget } = contextMenu;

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
      action: () => { setRenamingId(targetId); closeContextMenu(); },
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
      label: 'Delete',
      icon: <Trash2 size={13} />,
      danger: true,
      action: () => {
        closeContextMenu();
        const op =
          targetType === 'workspace' ? deleteWorkspace(targetId)
          : targetType === 'folder' ? deleteFolder(targetId)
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

  const menuWidth = 208;
  const estimatedHeight = Math.min(menuItems.length * 36 + 12, window.innerHeight - 16);

  return (
    <motion.div
      ref={ref}
      role="menu"
      aria-label="Item actions"
      initial={{ opacity: 0, scale: 0.96 }}
      animate={{ opacity: 1, scale: 1 }}
      transition={{ duration: 0.15, ease: 'easeOut' }}
      className="panvas-overlay panvas-menu fixed w-52 max-h-[calc(100dvh-16px)] overflow-y-auto overscroll-contain p-1.5"
      style={{
        left: Math.max(8, Math.min(x, window.innerWidth - menuWidth - 8)),
        top: Math.max(8, Math.min(y, window.innerHeight - estimatedHeight - 8)),
      }}
    >
      {menuItems.map((item, i) => (
        <button
          key={i}
          onClick={item.action}
          role="menuitem"
          aria-disabled={item.disabled || undefined}
          title={item.disabled ? `Maximum nesting depth (${MAX_HIERARCHY_DEPTH}) reached` : undefined}
          className={`panvas-menu-item ${item.danger
                       ? 'text-panvas-accent-rose hover:bg-panvas-accent-rose/10'
                       : ''
                     } ${item.disabled ? 'opacity-50 cursor-not-allowed' : ''}`}
        >
          {item.icon}
          <span>{item.label}</span>
        </button>
      ))}
    </motion.div>
  );
}
