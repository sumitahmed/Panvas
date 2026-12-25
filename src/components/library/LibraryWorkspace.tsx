import React, { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import { Archive, ArrowLeft, BarChart3, BookMarked, BookOpen, BriefcaseBusiness, ChevronDown, Clock3, Cloud, Download, FileEdit, FileSpreadsheet, FileText, Folder, FolderOpen, FolderTree, Grid2X2, Layers, List, MoreVertical, Palette, Plus, Presentation, RotateCcw, Search, Settings, Star, Trash2, Upload, Video, Wrench, X, type LucideIcon } from 'lucide-react';
import { useLocation } from 'wouter';
import { useShallow } from 'zustand/react/shallow';
import { useWorkspaceStore } from '@/stores/workspaceStore';
import { useUIStore } from '@/stores/uiStore';
import { useAuthStore } from '@/stores/authStore';
import { FOLDER_COLOR_PRESETS, type Folder as WorkspaceFolder, type FolderIconId } from '@/types/workspace';
import { exportWorkspaceBackup, importWorkspaceBackup, importWorkspaceBackupFromDialog, serializeWorkspaceBackup, describeBackupError } from '@/services/backup/backupService';
import { MAX_BACKUP_BYTES } from '@/services/backup/backupAssets';
import { FilePreviewCard, LIBRARY_ITEM_DND_MIME, isDraggableLibraryFileType, observeOnce, parseLibraryDragItem, setLibraryDragData, type LibraryFile } from './FilePreviewCards';
import { LibraryBookshelf3D } from './LibraryBookshelf3D';
import { CloudSyncPanel } from './CloudSyncPanel';
import { filterAndSortLibraryFiles, getLibraryTags, projectActiveLibraryFiles, projectChildNotebookFiles, projectLibraryTrashFiles, type LibraryFilter, type LibrarySort, type LibraryView } from './libraryModel';
import { hasProFeature, useProExtensionRegistry, type ProOfficeSummary } from '@/lib/proExtensionRegistry';
import type { Notebook, NotebookCover, PageTemplateId } from '@/types/notebook';
import { DEFAULT_NOTEBOOK_COVER } from './notebookCovers';
import { NotebookCoverThumbnail } from './NotebookCoverThumbnail';
import { usePdfCoverThumbnail } from '@/services/pdf/pdfCoverThumbnail';
import { readLastLibraryView, rememberLibraryView } from '@/services/library/libraryRouteState';
import { useIsMobileViewport } from '@/hooks/useIsMobileViewport';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { getNotebookPosition } from '@/lib/readingPosition';
import { computeDailyGoalProgress, toLocalDateKey } from '@/lib/studyStatsAnalytics';
import { loadStudyDashboardSnapshot, subscribeStudyStats } from '@/services/studyStatsService';
import { deleteCustomTemplate, toCustomTemplateId, useCustomTemplates } from '@/services/templates/customTemplateService';
import { TemplatePreview } from '@/components/notebook/templates/TemplatePreview';
import { createEmptyDrawingData } from '@/components/notebook/engine/drawingTypes';
import '../../styles/bookshelf.css';

const NotebookCoverPicker = lazy(() =>
  import('./NotebookCoverPicker').then(module => ({ default: module.NotebookCoverPicker })),
);
const StudyStatsDashboard = lazy(() => import('./StudyStatsDashboard'));
const LazyPdfStudioModal = lazy(() => import('../pdf/studio/PdfStudioModal'));

const VIEW_MODE_STORAGE_KEY = 'panvas.library.viewMode';
type LibraryViewMode = 'shelf' | 'grid' | 'list';

function readStoredViewMode(): LibraryViewMode {
  try {
    const raw = localStorage?.getItem(VIEW_MODE_STORAGE_KEY);
    if (raw === 'shelf' || raw === 'grid' || raw === 'list') return raw;
  } catch {}
  return 'shelf';
}

const filters: Array<{ id: LibraryFilter; label: string }> = [
  { id: 'all', label: 'All' }, { id: 'notebook', label: 'Notebooks' },
  { id: 'document', label: 'Docs' }, { id: 'canvas', label: 'Canvases' },
  { id: 'pdf', label: 'PDFs' }, { id: 'presentation', label: 'Slides' },
];
const folderIcons: Record<FolderIconId, LucideIcon> = { folder: Folder, book: BookOpen, briefcase: BriefcaseBusiness, archive: Archive };
const folderIconIds: FolderIconId[] = ['folder', 'book', 'briefcase', 'archive'];

const VIEWS: Array<{ id: LibraryView; label: string; icon: LucideIcon; sub: string; sec: string; emptyT: string; emptyD: string }> = [
  { id: 'recent', label: 'Recent', icon: Clock3, sub: 'Recently opened items.', sec: 'Recently opened', emptyT: 'No recent activity', emptyD: 'Opened items will appear here.' },
  { id: 'favorites', label: 'Favorites', icon: Star, sub: 'Starred workspace items.', sec: 'Favorites', emptyT: 'No favorites yet', emptyD: 'Star items to pin them here.' },
  { id: 'library', label: 'Library', icon: FolderOpen, sub: 'Notebooks, canvases, PDFs, folders.', sec: 'All files', emptyT: 'No matching items', emptyD: 'Adjust search, folder, tags, or filters.' },
  { id: 'study', label: 'Study & Stats', icon: BarChart3, sub: 'Focus vs. break analytics, daily subject goals, and study reminders.', sec: 'Study & Stats', emptyT: '', emptyD: '' },
  { id: 'flashcards', label: 'Flashcards', icon: Layers, sub: 'Spaced repetition decks, SM-2 review queues, and source-linked active recall.', sec: 'Flashcards', emptyT: '', emptyD: '' },
  { id: 'videos', label: 'Videos', icon: Video, sub: 'Local lecture recordings and YouTube embeds with timestamped notes.', sec: 'Lecture Videos', emptyT: '', emptyD: '' },
  { id: 'trash', label: 'Trash', icon: Trash2, sub: 'Deleted items ready to restore.', sec: 'Deleted items', emptyT: 'Trash is empty', emptyD: 'Deleted items appear here.' },
  { id: 'cloud', label: 'Cloud Sync', icon: Cloud, sub: '', sec: '', emptyT: '', emptyD: '' },
];

const trashEntityType = (file: LibraryFile): 'workspace' | 'folder' | 'canvas' | 'notebook' | 'section' | 'page' =>
  file.trashKind ?? (file.type === 'canvas' || file.type === 'folder' || file.type === 'section' || file.type === 'workspace' || file.type === 'page' ? file.type : file.type === 'pdf' ? 'page' : 'notebook');

export function LibraryWorkspace() {
  const [, navigate] = useLocation();
  const store = useWorkspaceStore(useShallow(state => ({
    activeWorkspaceId: state.activeWorkspaceId,
    workspaces: state.workspaces,
    folders: state.folders,
    notebooks: state.notebooks,
    notebookSections: state.notebookSections,
    notebookPages: state.notebookPages,
    canvasFiles: state.canvasFiles,
    deletedWorkspaces: state.deletedWorkspaces,
    deletedFolders: state.deletedFolders,
    deletedCanvases: state.deletedCanvases,
    deletedNotebooks: state.deletedNotebooks,
    deletedSections: state.deletedSections,
    deletedPages: state.deletedPages,
    loadWorkspaces: state.loadWorkspaces,
    loadWorkspaceContents: state.loadWorkspaceContents,
    loadTrash: state.loadTrash,
    setActiveWorkspace: state.setActiveWorkspace,
    setActiveCanvas: state.setActiveCanvas,
    setActiveNotebook: state.setActiveNotebook,
    setActiveNotebookSection: state.setActiveNotebookSection,
    setActivePage: state.setActivePage,
    togglePinNotebook: state.togglePinNotebook,
    togglePinCanvas: state.togglePinCanvas,
    restoreItem: state.restoreItem,
    permanentlyDeleteItem: state.permanentlyDeleteItem,
    permanentlyDeleteAllTrash: state.permanentlyDeleteAllTrash,
    updateFolderAppearance: state.updateFolderAppearance,
    moveNotebook: state.moveNotebook,
    moveCanvas: state.moveCanvas,
    moveFolder: state.moveFolder,
  })));
  const { openCreateDialog, openContextMenu, showToast } = useUIStore(useShallow(state => ({
    openCreateDialog: state.openCreateDialog,
    openContextMenu: state.openContextMenu,
    showToast: state.showToast,
  })));
  const customTemplates = useCustomTemplates();
  const [confirmDeleteTemplateId, setConfirmDeleteTemplateId] = useState<string | null>(null);
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);
  const user = useAuthStore(state => state.user);
  const importInputRef = useRef<HTMLInputElement>(null);
  const createMenuRef = useRef<HTMLDivElement>(null);
  const [backupBusy, setBackupBusy] = useState(false);
  const [trashBusy, setTrashBusy] = useState(false);
  const [view, setView] = useState<LibraryView>(() => readLastLibraryView());
  const [filter, setFilter] = useState<LibraryFilter>('all');
  const [query, setQuery] = useState('');
  const [folderId, setFolderId] = useState<string | null>(null);
  const [tag, setTag] = useState<string | null>(null);
  const [sort, setSort] = useState<LibrarySort>('modified-desc');
  const [viewMode, setViewModeState] = useState<LibraryViewMode>(() => readStoredViewMode());
  const setViewMode = (next: LibraryViewMode) => {
    setViewModeState(next);
    try {
      if (typeof localStorage !== 'undefined') localStorage.setItem(VIEW_MODE_STORAGE_KEY, next);
    } catch {
      // Ignore storage errors.
    }
  };
  const isMobileViewport = useIsMobileViewport();
  // Presentation-only fallback: below the phone breakpoint the fixed-width
  // desktop list rows would force horizontal scrolling, so the mobile card
  // grid renders instead while shelf stays interactive across all viewports.
  const effectiveViewMode: LibraryViewMode = viewMode === 'shelf' ? 'shelf' : isMobileViewport ? 'grid' : viewMode;
  const activeViewMode: LibraryViewMode = view === 'trash' && effectiveViewMode === 'shelf' ? 'grid' : effectiveViewMode;
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [customizingFolderId, setCustomizingFolderId] = useState<string | null>(null);
  const [customizingNotebookId, setCustomizingNotebookId] = useState<string | null>(null);
  const [convertingPdf, setConvertingPdf] = useState<{
    pdfDataId: string;
    pdfTitle: string;
    pageId?: string;
    notebookId?: string;
    workspaceId?: string;
  } | null>(null);
  const [pdfStudioOpen, setPdfStudioOpen] = useState(false);
  const [isCreateMenuOpen, setIsCreateMenuOpen] = useState(false);
  const [studyPendingCount, setStudyPendingCount] = useState(0);
  const [flashcardsDueCount, setFlashcardsDueCount] = useState(0);
  const [slideDecks, setSlideDecks] = useState<ProOfficeSummary[]>([]);
  const [wordDocs, setWordDocs] = useState<ProOfficeSummary[]>([]);
  const [parentNotebookId, setParentNotebookId] = useState<string | null>(null);
  const { features: proFeatures } = useProExtensionRegistry();
  const hasProWord = hasProFeature('word');
  const hasProSlides = hasProFeature('slides');
  const hasProOneNote = hasProFeature('onenote');
  const hasProPdfConvert = hasProFeature('pdf-convert');
  const hasProFlashcards = hasProFeature('flashcards');
  const hasProVideo = hasProFeature('video');
  const visibleViews = useMemo(
    () =>
      VIEWS.filter(item => {
        if (item.id === 'flashcards') return hasProFlashcards;
        if (item.id === 'videos') return hasProVideo;
        return true;
      }),
    [hasProFlashcards, hasProVideo],
  );
  const visibleFilters = useMemo(
    () =>
      filters.filter(item => {
        if (item.id === 'document') return hasProWord;
        if (item.id === 'presentation') return hasProSlides;
        return true;
      }),
    [hasProSlides, hasProWord],
  );
  const [confirmDialog, setConfirmDialog] = useState<{
    title: string;
    description: string;
    confirmLabel: string;
    onConfirm: () => Promise<void>;
  } | null>(null);

  useEffect(() => {
    if (store.activeWorkspaceId) void store.loadWorkspaceContents(store.activeWorkspaceId);
    void store.loadTrash();
  }, [store.activeWorkspaceId, store.loadTrash, store.loadWorkspaceContents]);

  useEffect(() => {
    if ((view === 'flashcards' && !hasProFlashcards) || (view === 'videos' && !hasProVideo)) {
      setView('library');
    }
  }, [hasProFlashcards, hasProVideo, view]);

  useEffect(() => {
    if (!proFeatures) {
      setSlideDecks([]);
      setWordDocs([]);
      return;
    }
    let active = true;
    const refreshDecks = () => {
      void proFeatures.listSlideDecks(store.activeWorkspaceId ?? undefined)
        .then(decks => {
          if (active) setSlideDecks(decks);
        })
        .catch(() => {});
    };
    const refreshDocs = () => {
      void proFeatures.listWordDocs(store.activeWorkspaceId ?? undefined)
        .then(docs => {
          if (active) setWordDocs(docs);
        })
        .catch(() => {});
    };
    refreshDecks();
    refreshDocs();
    const unsubDecks = proFeatures.subscribeSlideDecks(refreshDecks);
    const unsubDocs = proFeatures.subscribeWordDocs(refreshDocs);
    return () => {
      active = false;
      unsubDecks();
      unsubDocs();
    };
  }, [proFeatures, store.activeWorkspaceId]);

  useEffect(() => {
    let active = true;
    const refreshPendingStudy = () => {
      void loadStudyDashboardSnapshot()
        .then((snap) => {
          if (!active) return;
          const todayKey = toLocalDateKey();
          const goalSummary = computeDailyGoalProgress(snap.subjectGoals, snap.sessions, todayKey);
          const pendingTodayTasks = snap.studyTasks.filter(
            (t) => !t.completed && (!t.dueDate || t.dueDate <= todayKey),
          ).length;
          setStudyPendingCount(goalSummary.pendingCount + pendingTodayTasks);
        })
        .catch(() => {});
    };
    refreshPendingStudy();
    const unsub = subscribeStudyStats(refreshPendingStudy);
    return () => {
      active = false;
      unsub();
    };
  }, []);

  useEffect(() => {
    if (!proFeatures || !hasProFlashcards) {
      setFlashcardsDueCount(0);
      return;
    }
    let active = true;
    const refreshDue = () => {
      void proFeatures.getDueFlashcardCount(store.activeWorkspaceId ?? undefined)
        .then((count) => {
          if (active) setFlashcardsDueCount(count);
        })
        .catch(() => {});
    };
    refreshDue();
    const unsub = proFeatures.subscribeFlashcards(refreshDue);
    return () => {
      active = false;
      unsub();
    };
  }, [hasProFlashcards, proFeatures, store.activeWorkspaceId]);

  useEffect(() => {
    const handleSetView = (e: Event) => {
      const customEvent = e as CustomEvent<LibraryView>;
      if (customEvent.detail) {
        selectView(customEvent.detail);
      }
    };
    const handleConvertPdf = (e: Event) => {
      const detail = (e as CustomEvent<{ pageId?: string; pdfDataId?: string; pdfTitle?: string; notebookId?: string }>).detail;
      if (!detail?.pdfDataId) return;
      const nb = detail.notebookId ? useWorkspaceStore.getState().notebooks.find(n => n.id === detail.notebookId) : undefined;
      setConvertingPdf({
        pdfDataId: detail.pdfDataId,
        pdfTitle: detail.pdfTitle || 'PDF Document',
        pageId: detail.pageId,
        notebookId: detail.notebookId,
        workspaceId: nb?.workspaceId ?? useWorkspaceStore.getState().activeWorkspaceId ?? undefined,
      });
    };
    window.addEventListener('panvas:set-library-view', handleSetView);
    window.addEventListener('panvas:convert-pdf-to-notebook', handleConvertPdf);
    return () => {
      window.removeEventListener('panvas:set-library-view', handleSetView);
      window.removeEventListener('panvas:convert-pdf-to-notebook', handleConvertPdf);
    };
  }, []);

  useEffect(() => {
    if (!isCreateMenuOpen) return;
    const dismissOnKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setIsCreateMenuOpen(false);
    };
    const dismissOnPointer = (event: PointerEvent) => {
      if (!createMenuRef.current?.contains(event.target as Node)) setIsCreateMenuOpen(false);
    };
    document.addEventListener('keydown', dismissOnKey);
    document.addEventListener('pointerdown', dismissOnPointer);
    return () => {
      document.removeEventListener('keydown', dismissOnKey);
      document.removeEventListener('pointerdown', dismissOnPointer);
    };
  }, [isCreateMenuOpen]);

  const activeWorkspace = store.workspaces.find(item => item.id === store.activeWorkspaceId);
  const liveFolders = store.folders.filter(item => item.workspaceId === store.activeWorkspaceId && !item.deletedAt);

  const openFile = async (file: LibraryFile) => {
    if (file.workspaceId && file.workspaceId !== store.activeWorkspaceId) {
      await store.setActiveWorkspace(file.workspaceId);
    }
    if (file.type === 'presentation') {
      navigate(`/app/slides/${file.id}`);
      return;
    }
    if (file.type === 'document') {
      navigate(`/app/docs/${file.id}`);
      return;
    }
    if (file.type === 'canvas') {
      await store.setActiveCanvas(file.id);
      navigate('/app');
      return;
    }
    if (file.type === 'pdf' || file.type === 'page') {
      const targetPage = store.notebookPages.find(item => item.id === file.id);
      if (targetPage) {
        const section = store.notebookSections.find(s => s.id === targetPage.sectionId);
        const notebook = store.notebooks.find(n => n.id === targetPage.notebookId);
        if (notebook) await store.setActiveNotebook(notebook.id);
        if (section) await store.setActiveNotebookSection(section.id);
        await store.setActivePage(targetPage.id);
        navigate('/app');
        return;
      }
    }
    if (file.type === 'notebook') {
      const notebook = store.notebooks.find(n => n.id === file.id);
      if (!notebook) return;
      const sections = store.notebookSections.filter(s => s.notebookId === notebook.id && !s.deletedAt).sort((a, b) => a.order - b.order);
      const pages = store.notebookPages.filter(p => p.notebookId === notebook.id && !p.deletedAt).sort((a, b) => a.order - b.order);

      if (pages.length > 0) {
        const saved = getNotebookPosition(notebook.id);
        const targetPage = (saved && pages.find(p => p.id === saved.pageId)) || pages[0];
        const section = sections.find(s => s.id === targetPage.sectionId);
        if (section) await store.setActiveNotebookSection(section.id);
        await store.setActivePage(targetPage.id);
      } else if (sections.length > 0) {
        await store.setActiveNotebookSection(sections[0].id);
      } else {
        await store.setActiveNotebook(notebook.id);
      }
      navigate('/app');
      return;
    }
  };

  const toggleFavorite = async (file: LibraryFile) => {
    if (file.type === 'notebook') {
      await store.togglePinNotebook(file.id);
    } else if (file.type === 'canvas') {
      await store.togglePinCanvas(file.id);
    } else if (file.type === 'presentation') {
      await proFeatures?.togglePinSlideDeck(file.id);
    } else if (file.type === 'document') {
      await proFeatures?.togglePinWordDoc(file.id);
    }
  };

  const handleRestore = async (file: LibraryFile) => {
    try {
      await store.restoreItem(file.id, trashEntityType(file));
      showToast(`Restored "${file.title}".`, 'success');
    } catch (error) {
      console.warn('[LibraryWorkspace] Restore failed:', error);
      showToast('Could not restore item.', 'error');
    }
  };

  const runTrashConfirm = (title: string, description: string, confirmLabel: string, label: string, fn: () => Promise<void>) => {
    if (trashBusy) return;
    setConfirmDialog({
      title, description, confirmLabel,
      onConfirm: async () => {
        setTrashBusy(true);
        try { await fn(); }
        catch (err) { console.warn(`[LibraryWorkspace] ${label} failed:`, err); showToast(`Could not ${label}.`, 'error'); }
        finally { setTrashBusy(false); setConfirmDialog(null); }
      },
    });
  };

  const handlePermanentDelete = (file: LibraryFile) =>
    runTrashConfirm('Delete this item permanently?', `“${file.title}” will be permanently deleted.`, 'Delete permanently', 'permanently delete item', async () => {
      await store.permanentlyDeleteItem(file.id, trashEntityType(file));
      showToast(`Deleted "${file.title}" permanently.`, 'success');
    });

  const handleDeleteAllTrash = () => {
    const count = trashFiles.length;
    if (!count) return;
    runTrashConfirm('Empty Trash permanently?', `Permanently delete all ${count} Trash item${count === 1 ? '' : 's'}?`, 'Empty Trash', 'empty Trash', async () => {
      const result = await store.permanentlyDeleteAllTrash();
      showToast(result.failed > 0 ? `${result.deleted} deleted; ${result.failed} failed.` : `Deleted ${result.deleted} item${result.deleted === 1 ? '' : 's'}.`, result.failed > 0 ? 'error' : 'success');
    });
  };

  const handleContextMenu = (event: React.MouseEvent, file: LibraryFile) => {
    event.preventDefault();
    const targetType = file.type === 'presentation'
      ? 'presentation'
      : file.type === 'document'
      ? 'document'
      : trashEntityType(file);
    openContextMenu(event.clientX, event.clientY, file.id, targetType, null, {
      name: file.title,
      folderId: file.folderId,
    });
  };

  const handleFolderContextMenu = (event: React.MouseEvent, folder: WorkspaceFolder) => {
    event.preventDefault();
    event.stopPropagation();
    openContextMenu(event.clientX, event.clientY, folder.id, 'folder', null, {
      name: folder.name,
      folderId: folder.parentId,
    });
  };

  const openFolderActionsMenu = (event: React.MouseEvent<HTMLButtonElement>, folder: WorkspaceFolder) => {
    event.stopPropagation();
    const rect = event.currentTarget.getBoundingClientRect();
    openContextMenu(rect.left, rect.bottom + 4, folder.id, 'folder', null, {
      name: folder.name,
      folderId: folder.parentId,
    });
  };

  const handleDragOverDropZone = (event: React.DragEvent, targetId: string) => {
    const types = Array.from(event.dataTransfer.types ?? []);
    if (!types.includes(LIBRARY_ITEM_DND_MIME) && !types.includes('application/json')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    if (dropTargetId !== targetId) setDropTargetId(targetId);
  };

  const handleDragLeaveDropZone = (event: React.DragEvent, targetId: string) => {
    const next = event.relatedTarget as Node | null;
    if (next && event.currentTarget.contains(next)) return;
    if (dropTargetId === targetId) setDropTargetId(null);
  };

  const handleDropOnFolderTarget = async (event: React.DragEvent, targetFolderId: string | null) => {
    event.preventDefault();
    event.stopPropagation();
    setDropTargetId(null);
    const raw = event.dataTransfer.getData(LIBRARY_ITEM_DND_MIME) || event.dataTransfer.getData('application/json');
    const payload = parseLibraryDragItem(raw);
    const wsId = store.activeWorkspaceId;
    if (!payload || !wsId) return;

    const targetFolderName = targetFolderId
      ? (liveFolders.find(f => f.id === targetFolderId)?.name ?? 'folder')
      : 'root library';

    try {
      if (payload.type === 'notebook') {
        const nb = store.notebooks.find(n => n.id === payload.id);
        if (!nb || nb.folderId === targetFolderId) return;
        await store.moveNotebook(payload.id, nb.workspaceId, targetFolderId, null);
        showToast(`Moved "${nb.name}" to ${targetFolderName}.`, 'success');
      } else if (payload.type === 'canvas') {
        const canvas = store.canvasFiles.find(c => c.id === payload.id);
        if (!canvas || canvas.folderId === targetFolderId) return;
        await store.moveCanvas(payload.id, canvas.workspaceId, targetFolderId, null, null);
        showToast(`Moved "${canvas.name}" to ${targetFolderName}.`, 'success');
      } else if (payload.type === 'document') {
        const doc = wordDocs.find(d => d.id === payload.id);
        if (!proFeatures || (doc && (doc.folderId ?? null) === targetFolderId)) return;
        await proFeatures.moveWordDocLocation(payload.id, { notebookId: null, sectionId: null, folderId: targetFolderId });
        showToast(`Moved "${doc?.title ?? 'document'}" to ${targetFolderName}.`, 'success');
      } else if (payload.type === 'presentation') {
        const deck = slideDecks.find(d => d.id === payload.id);
        if (!proFeatures || (deck && (deck.folderId ?? null) === targetFolderId)) return;
        await proFeatures.moveSlideDeckLocation(payload.id, { notebookId: null, sectionId: null, folderId: targetFolderId });
        showToast(`Moved "${deck?.title ?? 'slide deck'}" to ${targetFolderName}.`, 'success');
      } else if (payload.type === 'pdf') {
        const page = store.notebookPages.find(p => p.id === payload.id);
        const owner = page ? store.notebooks.find(n => n.id === page.notebookId) : undefined;
        if (!owner || owner.folderId === targetFolderId) return;
        await store.moveNotebook(owner.id, owner.workspaceId, targetFolderId, null);
        showToast(`Moved owning notebook "${owner.name}" to ${targetFolderName}.`, 'info');
      } else if (payload.type === 'folder') {
        if (payload.id === targetFolderId) return;
        const dragged = store.folders.find(f => f.id === payload.id);
        if (!dragged || dragged.parentId === targetFolderId) return;
        await store.moveFolder(payload.id, wsId, targetFolderId);
        showToast(`Moved folder "${dragged.name}" to ${targetFolderName}.`, 'success');
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not move item.', 'error');
    }
  };

  const handleDeleteCustomTemplate = async (id: string, templateName: string) => {
    try {
      await deleteCustomTemplate(id);
      setConfirmDeleteTemplateId(null);
      showToast(`Deleted template "${templateName}".`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not delete template.', 'error');
    }
  };

  const liveFiles = useMemo<LibraryFile[]>(() => {
    const projection = {
      activeWorkspaceId: store.activeWorkspaceId,
      notebooks: store.notebooks,
      notebookPages: store.notebookPages,
      canvasFiles: store.canvasFiles,
      slideDecks,
      wordDocs,
    };
    if (parentNotebookId && view === 'library') {
      return projectChildNotebookFiles(parentNotebookId, projection);
    }
    return projectActiveLibraryFiles(projection);
  }, [parentNotebookId, slideDecks, store.activeWorkspaceId, store.canvasFiles, store.notebookPages, store.notebooks, view, wordDocs]);

  const trashFiles = useMemo<LibraryFile[]>(() => projectLibraryTrashFiles({
    activeWorkspaceId: store.activeWorkspaceId,
    workspaces: store.deletedWorkspaces,
    folders: store.deletedFolders,
    canvasFiles: store.deletedCanvases,
    notebooks: store.deletedNotebooks,
    sections: store.deletedSections,
    pages: store.deletedPages,
    activeWorkspaces: store.workspaces,
    activeFolders: store.folders,
    activeNotebooks: store.notebooks,
    activeSections: store.notebookSections,
  }), [store.activeWorkspaceId, store.deletedCanvases, store.deletedFolders, store.deletedNotebooks, store.deletedPages, store.deletedSections, store.deletedWorkspaces, store.folders, store.notebooks, store.notebookSections, store.workspaces]);

  const sourceFiles = view === 'trash' ? trashFiles : liveFiles;
  const queryOptions = { view, filter, folderId, query, tag, sort };
  const visibleFiles = useMemo(() => filterAndSortLibraryFiles(sourceFiles, queryOptions), [filter, folderId, query, sort, sourceFiles, tag, view]);
  const availableTags = useMemo(() => getLibraryTags(filterAndSortLibraryFiles(sourceFiles, { ...queryOptions, tag: null })), [filter, folderId, query, sort, sourceFiles, view]);

  const selectView = (nextView: LibraryView) => {
    setView(nextView);
    rememberLibraryView(nextView);
    setFolderId(null);
    setParentNotebookId(null);
    setTag(null);
    setSelectedId(null);
  };

  const selectFolder = (id: string | null) => {
    setView('library');
    setFolderId(id);
    setParentNotebookId(null);
    setTag(null);
    setSelectedId(null);
  };
  const updateFolderAppearance = (id: string, appearance: Pick<WorkspaceFolder, 'color' | 'icon'>) => {
    void store.updateFolderAppearance(id, appearance);
  };

  const runBackup = async (label: string, fn: () => Promise<void>) => {
    setBackupBusy(true);
    try {
      await fn();
    } catch (error) {
      console.warn(`[LibraryWorkspace] ${label} failed:`, error);
      showToast(describeBackupError(error), 'error');
    } finally {
      setBackupBusy(false);
    }
  };

  const applyRestoredBackup = async (result: { workspaceId: string; workspaceName: string; warnings?: string[] }) => {
    await store.loadWorkspaces();
    store.setActiveWorkspace(result.workspaceId);
    await store.loadWorkspaceContents(result.workspaceId);
    showToast(`Backup restored as “${result.workspaceName}”. ${result.warnings?.join(' ') ?? ''}`, result.warnings?.length ? 'info' : 'success');
  };

  const handleExportBackup = () => {
    if (!store.activeWorkspaceId) return;
    const wsId = store.activeWorkspaceId;
    return runBackup('Backup export', async () => {
      const result = await exportWorkspaceBackup(wsId, user?.id ?? null);
      if (result.canceled) return;
      if (!result.savedPath) {
        const url = URL.createObjectURL(new Blob([serializeWorkspaceBackup(result.backup)], { type: 'application/json' }));
        const a = document.createElement('a');
        a.href = url;
        a.download = `${result.backup.header.workspaceName}.panvas-backup.json`;
        a.click();
        URL.revokeObjectURL(url);
      }
      showToast('Workspace backup exported.', 'success');
    });
  };

  const handleImportBackup = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    return runBackup('Backup import', async () => {
      if (file.size > MAX_BACKUP_BYTES) throw new Error('Backup file exceeds the 100 MiB limit.');
      await applyRestoredBackup(await importWorkspaceBackup(await file.text(), user?.id ?? null));
    });
  };

  const handleImportClick = () => {
    if (!(globalThis as any).panvas?.backup?.importDialog) {
      importInputRef.current?.click();
      return;
    }
    return runBackup('Backup dialog import', async () => {
      const result = await importWorkspaceBackupFromDialog();
      if (!result.canceled) await applyRestoredBackup(result);
    });
  };

  const openNewItem = (type: 'notebook' | 'canvas' | 'folder') => {
    setIsCreateMenuOpen(false);
    openCreateDialog(type);
  };

  const openConvertPdf = (file: LibraryFile) => {
    if (file.type !== 'pdf' || !file.pdfDataId) return;
    const targetPage = store.notebookPages.find(item => item.id === file.id);
    setConvertingPdf({
      pdfDataId: file.pdfDataId,
      pdfTitle: file.title,
      pageId: targetPage?.id ?? file.id,
      notebookId: targetPage?.notebookId,
      workspaceId: file.workspaceId ?? store.activeWorkspaceId ?? undefined,
    });
  };

  const handleDeleteWordDoc = (file: LibraryFile) =>
    runTrashConfirm('Delete Word document?', `“${file.title}” will be removed from this library.`, 'Delete', 'delete Word document', async () => {
      await proFeatures?.softDeleteWordDoc(file.id);
      showToast(`Deleted "${file.title}".`, 'success');
    });

  const handleExportWordDoc = async (file: LibraryFile) => {
    try {
      await proFeatures?.exportWordDocById(file.id);
      showToast(`Exported "${file.title}.docx".`, 'success');
    } catch {
      showToast('Could not export Word document.', 'error');
    }
  };

  const itemProps = (file: LibraryFile) => ({
    file,
    selected: selectedId === file.id,
    onSelect: () => setSelectedId(file.id),
    onTagClick: setTag,
    onOpen: view === 'trash' ? undefined : () => void openFile(file),
    onConvertPdf: view !== 'trash' && file.type === 'pdf' && file.pdfDataId && hasProPdfConvert ? () => openConvertPdf(file) : undefined,
    onExportDocx: view !== 'trash' && file.type === 'document' && hasProWord ? () => void handleExportWordDoc(file) : undefined,
    onDeleteDocx: view !== 'trash' && file.type === 'document' && hasProWord ? () => handleDeleteWordDoc(file) : undefined,
    onContextMenu: (e: React.MouseEvent) => handleContextMenu(e, file),
    onToggleFavorite: () => void toggleFavorite(file),
    onRestore: view === 'trash' ? () => void handleRestore(file) : undefined,
    onPermanentDelete: view === 'trash' ? () => void handlePermanentDelete(file) : undefined,
  });

  const secBtn = 'panvas-action-button panvas-action-button--secondary panvas-lw-btn focus-ring';
  const vm = VIEWS.find(v => v.id === view) ?? VIEWS[2];
  return <main className="panvas-library panvas-lw-main"><div className="panvas-lw-wrap">
    <aside className="panvas-lw-aside" aria-label="Library navigation">
      <div className="panvas-lw-browse-lbl">Browse</div>
      <nav className="panvas-lw-nav" aria-label="Library views">
        {visibleViews.map(item => {
          const isActive = view === item.id && folderId === null;
          const isRootDropTarget = item.id === 'library';
          const isDropActive = isRootDropTarget && dropTargetId === '__root__';
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => selectView(item.id)}
              onDragOver={isRootDropTarget ? event => handleDragOverDropZone(event, '__root__') : undefined}
              onDragLeave={isRootDropTarget ? event => handleDragLeaveDropZone(event, '__root__') : undefined}
              onDrop={isRootDropTarget ? event => void handleDropOnFolderTarget(event, null) : undefined}
              title={isRootDropTarget ? 'All Files (drop items here to move to root library)' : undefined}
              aria-current={isActive ? 'page' : undefined}
              className={`panvas-lib-nav-btn transition-[background-color,color,box-shadow] duration-150 ease-out ${isActive ? 'panvas-lib-nav-btn--active' : ''} ${isDropActive ? 'ring-2 ring-panvas-accent-blue bg-panvas-accent-blue/10' : ''}`}
            >
              <item.icon size={14} className={isActive ? 'text-panvas-text-primary' : 'text-panvas-text-tertiary'} />
              <span className="flex-1 text-left truncate">{isRootDropTarget ? 'All Files' : item.label}</span>
              {item.id === 'study' && studyPendingCount > 0 && (
                <span
                  aria-label={`${studyPendingCount} remaining today`}
                  className="ml-auto rounded-full border border-panvas-accent-blue/30 bg-panvas-accent-blue/10 px-1.5 py-0 font-mono text-[10px] font-medium tabular-nums text-panvas-accent-blue"
                >
                  {studyPendingCount}
                </span>
              )}
              {item.id === 'flashcards' && flashcardsDueCount > 0 && (
                <span
                  aria-label={`${flashcardsDueCount} flashcards due`}
                  className="ml-auto rounded-full border border-panvas-accent-blue/30 bg-panvas-accent-blue/10 px-1.5 py-0 font-mono text-[10px] font-medium tabular-nums text-panvas-accent-blue"
                >
                  {flashcardsDueCount}
                </span>
              )}
            </button>
          );
        })}
      </nav>
      <div className="panvas-lw-browse-lbl mt-8">Folders</div>
      <nav className="panvas-lw-nav" aria-label="Library folders">
        {liveFolders.map(folder => {
          const Icon = folderIcons[folder.icon ?? 'folder'], isFolderActive = view === 'library' && folderId === folder.id;
          const isDropActive = dropTargetId === folder.id;
          return (
            <div
              key={folder.id}
              onContextMenu={event => handleFolderContextMenu(event, folder)}
              onDragOver={event => handleDragOverDropZone(event, folder.id)}
              onDragLeave={event => handleDragLeaveDropZone(event, folder.id)}
              onDrop={event => void handleDropOnFolderTarget(event, folder.id)}
              className={`group relative flex items-center rounded-lg transition-[background-color,box-shadow] duration-150 ease-out ${isDropActive ? 'ring-2 ring-panvas-accent-blue bg-panvas-accent-blue/10' : ''}`}
            >
              <button
                type="button"
                onClick={() => selectFolder(folder.id)}
                aria-current={isFolderActive ? 'page' : undefined}
                className={`panvas-lib-nav-btn flex-1 pr-8 ${isFolderActive ? 'panvas-lib-nav-btn--active' : ''}`}
              >
                <span className="panvas-lw-dot" style={{ backgroundColor: folder.color ?? FOLDER_COLOR_PRESETS[0] }} aria-hidden="true" />
                <Icon size={13} className="flex-shrink-0" /><span className="truncate">{folder.name}</span>
              </button>
              <button
                type="button"
                onClick={event => openFolderActionsMenu(event, folder)}
                aria-label={`More actions for ${folder.name}`}
                title={`More actions for ${folder.name}`}
                className="absolute right-1 flex h-6 w-6 items-center justify-center rounded-md text-panvas-text-tertiary opacity-0 transition-[opacity,background-color,color,transform] duration-150 ease-out hover:bg-panvas-bg-hover hover:text-panvas-text-primary focus:opacity-100 group-hover:opacity-100 active:scale-[0.97] max-sm:opacity-100 focus-ring"
              >
                <MoreVertical size={13} aria-hidden="true" />
              </button>
            </div>
          );
        })}
      </nav>
    </aside>
    <section className="panvas-lw-body">
      {view !== 'cloud' && (
        <header className="panvas-lw-hdr">
          <div>
            <p className="panvas-lw-eyebrow">{folderId ? 'Folder' : activeWorkspace?.name ?? 'Local workspace'}</p>
            <h1 className="panvas-lw-h1">{folderId ? liveFolders.find(item => item.id === folderId)?.name ?? 'Folder' : vm.label}</h1>
            <p className="panvas-lw-sub">{folderId ? 'Items inside this folder.' : vm.sub}</p>
          </div>
          <div className="panvas-lw-acts">
            <input ref={importInputRef} type="file" accept=".panvas-backup.json,.json,.panvas-backup" onChange={handleImportBackup} className="hidden" />
            {view === 'trash' && <button type="button" disabled={trashBusy || !trashFiles.length} onClick={() => void handleDeleteAllTrash()} className={`${secBtn} text-panvas-accent-rose`}><Trash2 size={15} />Empty Trash</button>}
            <button type="button" onClick={() => navigate('/app/settings')} aria-label="Settings" title="Settings" data-testid="home-settings-button" className={secBtn}><Settings size={15} /></button>
            <button type="button" onClick={() => setPdfStudioOpen(true)} className={secBtn}><Wrench size={15} />PDF Tools</button>
            <button type="button" disabled={backupBusy || !store.activeWorkspaceId} onClick={() => void handleExportBackup()} className={secBtn}><Download size={15} />Export Workspace Backup</button>
            <button type="button" disabled={backupBusy} onClick={() => void handleImportClick()} className={secBtn}><Upload size={15} />Restore Workspace Backup</button>
            <div ref={createMenuRef} className="relative">
              <button type="button" onClick={() => setIsCreateMenuOpen(open => !open)} aria-expanded={isCreateMenuOpen} aria-haspopup="menu" className="panvas-action-button panvas-action-button--primary focus-ring"><Plus size={15} />New<ChevronDown size={14} /></button>
              {isCreateMenuOpen && <div role="menu" aria-label="Create new item" className="panvas-overlay panvas-menu panvas-lw-menu">
                {([
                  ['notebook', BookOpen, 'New notebook', 'Pages, sections, handwriting'],
                  ['canvas', BriefcaseBusiness, 'New canvas', 'Infinite visual workspace'],
                  ['folder', Folder, 'New folder', 'Organize notebooks & canvases'],
                ] as const).map(([type, Icon, label, desc]) => (
                  <button key={type} type="button" role="menuitem" aria-label={label} data-create-type={type} onClick={() => openNewItem(type)} className="panvas-menu-item items-start">
                    <span className="panvas-lw-mic"><Icon size={15} /></span>
                    <span className="min-w-0"><span className="panvas-lw-mt">{label}</span><span className="panvas-lw-md">{desc}</span></span>
                  </button>
                ))}
                {hasProWord && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setIsCreateMenuOpen(false);
                      window.dispatchEvent(new CustomEvent('panvas:new-docx', { detail: { folderId, notebookId: parentNotebookId ?? undefined } }));
                    }}
                    className="panvas-menu-item items-start"
                  >
                    <span className="panvas-lw-mic"><FileText size={15} /></span>
                    <span className="min-w-0"><span className="panvas-lw-mt">New Word Doc (.docx)</span><span className="panvas-lw-md">Standalone Word document</span></span>
                  </button>
                )}
                {hasProSlides && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setIsCreateMenuOpen(false);
                      window.dispatchEvent(new CustomEvent('panvas:new-pptx', { detail: { folderId, notebookId: parentNotebookId ?? undefined } }));
                    }}
                    className="panvas-menu-item items-start"
                  >
                    <span className="panvas-lw-mic"><Presentation size={15} /></span>
                    <span className="min-w-0"><span className="panvas-lw-mt">New Slide Deck (.pptx)</span><span className="panvas-lw-md">Slides, shapes, ink &amp; notes</span></span>
                  </button>
                )}
                <div className="my-1 border-t border-panvas-border-subtle" role="separator" />
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setIsCreateMenuOpen(false);
                    window.dispatchEvent(new CustomEvent('panvas:import-pdf-file', { detail: { notebookId: parentNotebookId ?? undefined } }));
                  }}
                  className="panvas-menu-item items-start"
                >
                  <span className="panvas-lw-mic"><Upload size={15} /></span>
                  <span className="min-w-0"><span className="panvas-lw-mt">Import PDF (.pdf)</span><span className="panvas-lw-md">Annotate &amp; edit pages</span></span>
                </button>
                {hasProOneNote && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setIsCreateMenuOpen(false);
                      window.dispatchEvent(new CustomEvent('panvas:open-onenote-import'));
                    }}
                    className="panvas-menu-item items-start"
                  >
                    <span className="panvas-lw-mic"><BookMarked size={15} /></span>
                    <span className="min-w-0"><span className="panvas-lw-mt">Import OneNote (.one, .onepkg)</span><span className="panvas-lw-md">Notebooks, ink &amp; sections</span></span>
                  </button>
                )}
                {(hasProWord || hasProSlides) && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setIsCreateMenuOpen(false);
                      window.dispatchEvent(new CustomEvent('panvas:import-office-file', { detail: { accept: '.docx,.pptx', folderId, notebookId: parentNotebookId ?? undefined } }));
                    }}
                    className="panvas-menu-item items-start"
                  >
                    <span className="panvas-lw-mic"><FileSpreadsheet size={15} /></span>
                    <span className="min-w-0"><span className="panvas-lw-mt">Import Word / PowerPoint</span><span className="panvas-lw-md">.docx &amp; .pptx files</span></span>
                  </button>
                )}
                {(hasProFlashcards || hasProVideo) && <div className="my-1 border-t border-panvas-border-subtle" role="separator" />}
                {hasProFlashcards && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setIsCreateMenuOpen(false);
                      window.dispatchEvent(new CustomEvent('panvas:create-flashcard', { detail: { notebookId: parentNotebookId ?? undefined } }));
                    }}
                    className="panvas-menu-item items-start"
                  >
                    <span className="panvas-lw-mic"><Layers size={15} /></span>
                    <span className="min-w-0"><span className="panvas-lw-mt">New Flashcard</span><span className="panvas-lw-md">Active-recall SM-2 card</span></span>
                  </button>
                )}
                {hasProVideo && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setIsCreateMenuOpen(false);
                      window.dispatchEvent(new CustomEvent('panvas:open-video-player', { detail: { mode: 'add-modal', notebookId: parentNotebookId ?? undefined } }));
                    }}
                    className="panvas-menu-item items-start"
                  >
                    <span className="panvas-lw-mic"><Video size={15} /></span>
                    <span className="min-w-0"><span className="panvas-lw-mt">Add Lecture Video</span><span className="panvas-lw-md">Local video or YouTube</span></span>
                  </button>
                )}
              </div>}
            </div>
          </div>
        </header>
      )}

      {/* Compact Browse switcher for mobile/tablet */}
      <div className="panvas-lw-mobviews flex lg:hidden" aria-label="Library views">
        {visibleViews.map(item => (
          <button
            key={item.id}
            type="button"
            onClick={() => selectView(item.id)}
            aria-current={view === item.id && folderId === null ? 'page' : undefined}
            className={`panvas-lw-chip focus-ring ${view === item.id && folderId === null ? 'panvas-lw-chip--active' : ''}`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {view === 'cloud' ? (
        <div className="mt-2 sm:mt-4">
          <CloudSyncPanel />
        </div>
      ) : view === 'study' ? (
        <Suspense
          fallback={
            <div className="mt-4 rounded-xl border border-panvas-border-subtle bg-panvas-bg-elevated p-6 text-center text-xs text-panvas-text-tertiary">
              Loading Study &amp; Stats…
            </div>
          }
        >
          <StudyStatsDashboard />
        </Suspense>
      ) : view === 'flashcards' && proFeatures ? (
        <proFeatures.FlashcardsDashboardComponent />
      ) : view === 'videos' && proFeatures ? (
        <proFeatures.VideoLibraryViewComponent />
      ) : (
        <>
          <div className="panvas-lw-toolbar">
            <label className="panvas-lw-search">
              <Search size={15} />
              <input value={query} onChange={event => setQuery(event.target.value)} className="panvas-lw-q" placeholder="Search this library" aria-label="Search this library" />
            </label>
            <div className="flex items-center gap-2">
              <label className="sr-only" htmlFor="library-sort">Sort library items</label>
              <select id="library-sort" value={sort} onChange={event => setSort(event.target.value as LibrarySort)} className="panvas-lw-select focus-ring">
                <option value="name-asc">Name (A–Z)</option>
                <option value="modified-desc">Modified (newest)</option>
                <option value="modified-asc">Modified (oldest)</option>
                <option value="type-asc">Type</option>
              </select>
              <div className="panvas-lw-seg" role="group" aria-label="Library view">
                {([
                  ['shelf', 'Bookshelf view', BookMarked],
                  ['grid', 'Grid view', Grid2X2],
                  ['list', 'List view', List],
                ] as const).map(([mode, label, ModeIcon]) => (
                  <button key={mode} type="button" onClick={() => setViewMode(mode)} aria-label={label} aria-pressed={viewMode === mode} className={`panvas-lw-seg-btn ${viewMode === mode ? 'panvas-lw-seg-btn--active' : ''}`}><ModeIcon size={15} /></button>
                ))}
              </div>
              <span className="panvas-lw-count"><Grid2X2 size={14} />{visibleFiles.length} items</span>
            </div>
          </div>

          <div className="panvas-lw-row2">
            {visibleFilters.map(item => <button key={item.id} type="button" onClick={() => { setFilter(item.id); setTag(null); }} className={`panvas-lib-pill ${filter === item.id ? 'panvas-lib-pill--active' : 'hover:bg-panvas-bg-hover'}`}>{item.label}</button>)}
          </div>

          {availableTags.length > 0 && <div className="panvas-lw-tags-row">
            <span className="panvas-lw-tags-lbl">Tags</span>
            {availableTags.map(item => <button key={item} type="button" onClick={() => setTag(current => current?.toLocaleLowerCase() === item.toLocaleLowerCase() ? null : item)} className={`panvas-lib-tag ${tag?.toLocaleLowerCase() === item.toLocaleLowerCase() ? 'panvas-lib-tag--active' : 'hover:bg-panvas-bg-hover'}`}>{item}</button>)}
          </div>}

          {view === 'library' && liveFolders.length > 0 && <LibrarySection title="Folders">
            <div className="panvas-lw-fgrid">
              {liveFolders.map(folder => (
                <FolderShelfCard
                  key={folder.id}
                  folder={folder}
                  count={liveFiles.filter(file => file.folderId === folder.id).length}
                  active={folderId === folder.id}
                  editing={customizingFolderId === folder.id}
                  dropActive={dropTargetId === folder.id}
                  onOpen={() => selectFolder(folder.id)}
                  onToggleEdit={() => setCustomizingFolderId(current => current === folder.id ? null : folder.id)}
                  onAppearance={appearance => updateFolderAppearance(folder.id, appearance)}
                  onContextMenu={event => handleFolderContextMenu(event, folder)}
                  onOpenActions={event => openFolderActionsMenu(event, folder)}
                  onDragOver={event => handleDragOverDropZone(event, folder.id)}
                  onDragLeave={event => handleDragLeaveDropZone(event, folder.id)}
                  onDrop={event => void handleDropOnFolderTarget(event, folder.id)}
                />
              ))}
            </div>
          </LibrarySection>}

          {parentNotebookId && view === 'library' && (() => {
            const parentNb = store.notebooks.find(n => n.id === parentNotebookId);
            return (
              <div className="mb-3 flex items-center gap-2 rounded-xl border border-panvas-border-subtle bg-panvas-bg-elevated px-3 py-2 text-xs">
                <button
                  type="button"
                  onClick={() => setParentNotebookId(parentNb?.parentNotebookId ?? null)}
                  className="inline-flex items-center gap-1 font-medium text-panvas-accent-blue hover:underline focus-ring"
                >
                  <ArrowLeft size={13} />
                  <span>{parentNb?.parentNotebookId ? 'Parent notebook' : 'All library items'}</span>
                </button>
                <span className="text-panvas-text-tertiary">/</span>
                <span className="font-semibold text-panvas-text-primary truncate">{parentNb?.name ?? 'Sub-notebooks'}</span>
              </div>
            );
          })()}

          <LibrarySection title={parentNotebookId ? `Sub-notebooks in ${store.notebooks.find(n => n.id === parentNotebookId)?.name ?? 'notebook'}` : folderId ? `Items in ${liveFolders.find(item => item.id === folderId)?.name ?? 'folder'}` : vm.sec}>
            {visibleFiles.length > 0 ? (
              activeViewMode === 'shelf' ? (
                <LibraryBookshelf3D
                  files={visibleFiles}
                  selectedId={selectedId}
                  onSelect={setSelectedId}
                  onOpen={file => void openFile(file)}
                  onContextMenu={handleContextMenu}
                  onToggleFavorite={file => void toggleFavorite(file)}
                  onCustomizeCover={file => { if (file.type === 'notebook') setCustomizingNotebookId(file.id); }}
                  onConvertPdf={openConvertPdf}
                  onOpenNested={file => setParentNotebookId(file.id)}
                />
              ) : activeViewMode === 'grid' || effectiveViewMode === 'grid' ? (
                <div className="panvas-lw-grid">
                  {visibleFiles.map(file => (
                    <div key={`${file.type}-${file.id}`} className="flex flex-col gap-1">
                      <FilePreviewCard
                        {...itemProps(file)}
                        onCustomizeCover={view !== 'trash' && file.type === 'notebook' ? () => setCustomizingNotebookId(file.id) : undefined}
                      />
                      {view !== 'trash' && file.type === 'notebook' && (file.subNotebookCount ?? 0) > 0 && (
                        <button
                          type="button"
                          onClick={() => setParentNotebookId(file.id)}
                          className="self-start inline-flex items-center gap-1 rounded-full border border-panvas-accent-blue/30 bg-panvas-accent-blue/10 px-2.5 py-0.5 text-[11px] font-medium text-panvas-accent-blue hover:bg-panvas-accent-blue/15 focus-ring"
                        >
                          <FolderTree size={11} />
                          <span>+{file.subNotebookCount} nested</span>
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              ) : (
                <div className="panvas-lw-list-box">
                  <div className="min-w-[780px]">
                    <div className="panvas-list-grid panvas-lw-lhead">
                      <span>Title</span><span>Type</span><span>Folder</span><span>Pages</span><span>Modified</span><span>Actions</span>
                    </div>
                    {visibleFiles.map(file => (
                      <LibraryListRow
                        key={`${file.type}-${file.id}`}
                        folders={liveFolders}
                        onOpenNested={view !== 'trash' && file.type === 'notebook' && (file.subNotebookCount ?? 0) > 0 ? () => setParentNotebookId(file.id) : undefined}
                        {...itemProps(file)}
                      />
                    ))}
                  </div>
                </div>
              )
            ) : (
              <div className="panvas-lw-empty">
                <Archive size={20} className="text-panvas-text-tertiary" />
                <p className="panvas-lw-empty-t">{vm.emptyT}</p>
                <p className="panvas-lw-empty-d">{vm.emptyD}</p>
              </div>
            )}
          </LibrarySection>

          {view === 'library' && folderId === null && !parentNotebookId && customTemplates.length > 0 && (() => {
            const baseProps = createEmptyDrawingData().properties;
            return (
              <LibrarySection title="Custom Templates">
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
                  {customTemplates.map(record => {
                    const tplId = toCustomTemplateId(record.id) as PageTemplateId;
                    const isConfirming = confirmDeleteTemplateId === record.id;
                    const previewProps = {
                      ...baseProps,
                      paperColor: record.paperColor,
                      ruleLineColor: record.ruleLineColor,
                      margins: record.margins,
                    };
                    return (
                      <article
                        key={record.id}
                        className="group relative flex flex-col overflow-hidden rounded-xl border border-panvas-border-subtle bg-panvas-bg-elevated p-2 transition-[border-color,background-color] duration-150 ease-out hover:border-panvas-border-default"
                      >
                        <div
                          className="relative aspect-[3/4] w-full overflow-hidden rounded-lg border border-panvas-border-subtle"
                          style={{ backgroundColor: record.paperColor }}
                        >
                          <TemplatePreview
                            template={tplId}
                            properties={previewProps}
                            backgroundColor={record.paperColor}
                            customTemplate={record}
                          />
                        </div>
                        <div className="mt-2 flex items-center justify-between gap-1.5">
                          <span className="min-w-0 truncate text-xs font-medium text-panvas-text-primary" title={record.name}>
                            {record.name}
                          </span>
                          {!isConfirming && (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteTemplateId(record.id)}
                              aria-label={`Delete template ${record.name}`}
                              title={`Delete template ${record.name}`}
                              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-panvas-text-tertiary opacity-70 transition-[opacity,background-color,color,transform] duration-150 ease-out hover:bg-panvas-accent-rose/10 hover:text-panvas-accent-rose hover:opacity-100 focus:opacity-100 active:scale-[0.97] max-sm:min-h-[36px] max-sm:min-w-[36px] focus-ring"
                            >
                              <Trash2 size={13} aria-hidden="true" />
                            </button>
                          )}
                        </div>
                        {isConfirming && (
                          <div
                            role="group"
                            aria-label={`Confirm delete ${record.name}`}
                            className="mt-1.5 flex items-center justify-end gap-1.5 border-t border-panvas-border-subtle pt-1.5"
                          >
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteTemplateId(null)}
                              className="min-h-[30px] rounded-md border border-panvas-border-default bg-panvas-bg-secondary px-2 text-[11px] font-medium text-panvas-text-secondary transition-[background-color,color,transform] duration-150 ease-out hover:bg-panvas-bg-hover hover:text-panvas-text-primary active:scale-[0.97] focus-ring"
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleDeleteCustomTemplate(record.id, record.name)}
                              className="min-h-[30px] rounded-md bg-panvas-accent-rose px-2 text-[11px] font-medium text-white transition-[opacity,transform] duration-150 ease-out hover:opacity-90 active:scale-[0.97] focus-ring"
                            >
                              Delete
                            </button>
                          </div>
                        )}
                      </article>
                    );
                  })}
                </div>
              </LibrarySection>
            );
          })()}
        </>
      )}
    </section>
    {customizingNotebookId && (() => { const notebook = store.notebooks.find(item => item.id === customizingNotebookId); return notebook ? <NotebookCoverDialog notebook={notebook} onClose={() => setCustomizingNotebookId(null)} /> : null; })()}
    {convertingPdf && proFeatures?.ConvertPdfToNotebookModalComponent && (
      <proFeatures.ConvertPdfToNotebookModalComponent
        open
        onClose={() => setConvertingPdf(null)}
        pdfDataId={convertingPdf.pdfDataId}
        pdfTitle={convertingPdf.pdfTitle}
        totalPages={0}
        sourcePageId={convertingPdf.pageId}
        sourceNotebookId={convertingPdf.notebookId}
        sourceWorkspaceId={convertingPdf.workspaceId}
        onOpenConvertedNotebook={async (res) => {
          if (convertingPdf.workspaceId && convertingPdf.workspaceId !== store.activeWorkspaceId) {
            await store.setActiveWorkspace(convertingPdf.workspaceId);
          }
          if (store.activeWorkspaceId) await store.loadWorkspaceContents(store.activeWorkspaceId);
          await store.setActiveNotebook(res.notebookId);
          await store.setActiveNotebookSection(res.sectionId);
          if (res.firstPageId) await store.setActivePage(res.firstPageId);
          navigate('/app');
          showToast('Opened converted editable notebook.', 'success');
        }}
      />
    )}
    {confirmDialog && (
      <ConfirmDialog
        open
        title={confirmDialog.title}
        description={confirmDialog.description}
        confirmLabel={confirmDialog.confirmLabel}
        onCancel={() => setConfirmDialog(null)}
        onConfirm={confirmDialog.onConfirm}
      />
    )}
    {pdfStudioOpen && (
      <Suspense fallback={null}>
        <LazyPdfStudioModal
          open={pdfStudioOpen}
          onClose={() => setPdfStudioOpen(false)}
          workspaceId={store.activeWorkspaceId}
        />
      </Suspense>
    )}
  </div></main>;
}

function FolderShelfCard({
  folder,
  count,
  active,
  editing,
  dropActive = false,
  onOpen,
  onToggleEdit,
  onAppearance,
  onContextMenu,
  onOpenActions,
  onDragOver,
  onDragLeave,
  onDrop,
}: {
  folder: WorkspaceFolder;
  count: number;
  active: boolean;
  editing: boolean;
  dropActive?: boolean;
  onOpen: () => void;
  onToggleEdit: () => void;
  onAppearance: (appearance: Pick<WorkspaceFolder, 'color' | 'icon'>) => void;
  onContextMenu?: (event: React.MouseEvent) => void;
  onOpenActions?: (event: React.MouseEvent<HTMLButtonElement>) => void;
  onDragOver?: (event: React.DragEvent) => void;
  onDragLeave?: (event: React.DragEvent) => void;
  onDrop?: (event: React.DragEvent) => void;
}) {
  const Icon = folderIcons[folder.icon ?? 'folder'], color = folder.color ?? FOLDER_COLOR_PRESETS[0];
  return (
    <article
      onContextMenu={onContextMenu}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      className={`panvas-lw-folder group transition-[background-color,border-color,box-shadow] duration-150 ease-out ${active ? 'panvas-lw-folder--active' : ''} ${dropActive ? 'ring-2 ring-panvas-accent-blue bg-panvas-accent-blue/10' : ''}`}
    >
      <div className="panvas-lw-fhead">
        <button type="button" onClick={onOpen} className="panvas-lw-fbtn focus-ring">
          <span className="panvas-lw-fbadge" style={{ backgroundColor: color }}><Icon size={18} /></span>
          <h3 className="panvas-lw-fname">{folder.name}</h3>
          <p className="panvas-lw-fcnt">{count} items</p>
        </button>
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={onToggleEdit}
            aria-label={`Customize ${folder.name}`}
            aria-expanded={editing}
            className="panvas-modal-close min-h-[36px] min-w-[36px] sm:min-h-[28px] sm:min-w-[28px] transition-[background-color,color,transform] duration-150 ease-out active:scale-[0.97] focus-ring"
          >
            <Palette size={14} />
          </button>
          {onOpenActions && (
            <button
              type="button"
              onClick={onOpenActions}
              aria-label={`More actions for ${folder.name}`}
              title={`More actions for ${folder.name}`}
              className="panvas-modal-close min-h-[36px] min-w-[36px] sm:min-h-[28px] sm:min-w-[28px] opacity-60 transition-[opacity,background-color,color,transform] duration-150 ease-out hover:opacity-100 focus:opacity-100 group-hover:opacity-100 active:scale-[0.97] max-sm:opacity-100 focus-ring"
            >
              <MoreVertical size={14} aria-hidden="true" />
            </button>
          )}
        </div>
      </div>
      {editing && (
        <div className="panvas-lw-fedit">
          <div className="panvas-lw-fcrow">
            <div className="panvas-lw-fsws">
              {FOLDER_COLOR_PRESETS.map(item => (
                <button key={item} type="button" aria-label={`Color ${item}`} onClick={() => onAppearance({ color: item, icon: folder.icon })} className={`panvas-lw-fswatch ${color === item ? 'panvas-lw-fswatch--on' : ''}`} style={{ backgroundColor: item }} />
              ))}
            </div>
            <input aria-label={`Custom color for ${folder.name}`} type="color" value={color} onChange={event => onAppearance({ color: event.target.value, icon: folder.icon })} className="panvas-cb-color" />
          </div>
          <div className="panvas-lw-ficrow">
            {folderIconIds.map(icon => {
              const Candidate = folderIcons[icon];
              return (
                <button key={icon} type="button" onClick={() => onAppearance({ color, icon })} aria-label={`${icon} icon`} className={`panvas-lw-ficon ${folder.icon === icon ? 'panvas-lw-ficon--active' : ''}`}>
                  <Candidate size={14} />
                </button>
              );
            })}
          </div>
        </div>
      )}
    </article>
  );
}

function LibraryListRowLeadingIcon({ file }: { file: LibraryFile }) {
  const rowRef = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (file.type === 'pdf' && file.pdfDataId) return observeOnce(rowRef.current, () => setVisible(true), '80px');
  }, [file.pdfDataId, file.type]);

  const pdfThumb = usePdfCoverThumbnail(file.type === 'pdf' ? file.pdfDataId : undefined, visible);

  if (file.type === 'notebook') {
    return <NotebookCoverThumbnail title={file.title} cover={file.cover} variant="mini" />;
  }
  if (file.type === 'pdf') {
    return (
      <span ref={rowRef} className="inline-flex shrink-0 items-center justify-center">
        {pdfThumb.status === 'ready' && pdfThumb.dataUrl ? (
          <img src={pdfThumb.dataUrl} alt="" className="panvas-lw-pimg" draggable={false} />
        ) : (
          <FileText size={15} className="flex-shrink-0 text-panvas-text-secondary" />
        )}
      </span>
    );
  }
  const Icon = file.type === 'canvas' ? Grid2X2 : file.type === 'presentation' ? Presentation : file.type === 'document' ? FileText : Folder;
  return <Icon size={15} className="flex-shrink-0 text-panvas-text-secondary" />;
}

function LibraryListRow({
  file, folders, selected = false, onSelect, onTagClick, onOpen, onConvertPdf, onExportDocx, onDeleteDocx, onOpenNested, onContextMenu, onToggleFavorite, onRestore, onPermanentDelete,
}: {
  file: LibraryFile; folders: WorkspaceFolder[]; selected?: boolean; onSelect?: () => void; onTagClick: (tag: string) => void;
  onOpen?: () => void; onConvertPdf?: () => void; onExportDocx?: () => void; onDeleteDocx?: () => void; onOpenNested?: () => void; onContextMenu?: (event: React.MouseEvent) => void; onToggleFavorite?: () => void; onRestore?: () => void; onPermanentDelete?: () => void;
}) {
  const folder = folders.find(item => item.id === file.folderId);
  const isTrash = Boolean(onRestore || onPermanentDelete);
  const canDrag = !isTrash && isDraggableLibraryFileType(file.type);
  const stop = (fn?: () => void) => (e: React.MouseEvent) => { e.stopPropagation(); fn?.(); };

  return (
    <div
      draggable={canDrag}
      onDragStart={canDrag ? event => setLibraryDragData(event, file) : undefined}
      onClick={onSelect}
      onDoubleClick={onOpen}
      onContextMenu={onContextMenu}
      className={`panvas-list-grid panvas-lw-row ${selected ? 'panvas-lw-row--sel' : ''}`}
    >
      <div className="panvas-lw-rlead">
        {!isTrash && onToggleFavorite && (
          <button type="button" onClick={stop(onToggleFavorite)} className={`panvas-lw-fav ${file.isFavorite ? 'panvas-lw-fav--on' : ''}`} aria-label={file.isFavorite ? 'Remove from favorites' : 'Add to favorites'}>
            <Star size={13} className={file.isFavorite ? 'fill-panvas-accent-amber text-panvas-accent-amber' : ''} />
          </button>
        )}
        <div className="min-w-0 flex-1">
          <div className="panvas-lw-rowt"><LibraryListRowLeadingIcon file={file} /><span className="truncate">{file.title}</span></div>
          <div className="panvas-lw-tags">
            {file.tags.slice(0, 2).map(item => <button key={item} type="button" onClick={stop(() => onTagClick(item))} className="panvas-fc-tag panvas-fc-tag-btn focus-ring">{item}</button>)}
            {onOpenNested && (file.subNotebookCount ?? 0) > 0 && (
              <button type="button" onClick={stop(onOpenNested)} className="panvas-fc-tag panvas-fc-tag-btn text-panvas-accent-blue focus-ring">
                +{file.subNotebookCount} nested
              </button>
            )}
          </div>
        </div>
      </div>

      <span className="panvas-lw-cell">{file.type === 'pdf' ? 'PDF' : file.type === 'canvas' ? 'Canvas' : file.type === 'presentation' ? 'Slides' : file.type === 'document' ? 'Word Doc' : file.type[0].toUpperCase() + file.type.slice(1)}</span>
      <span className="panvas-lw-cell">{isTrash && file.originPath ? file.originPath : (folder?.name ?? '—')}</span>
      <span className="panvas-lw-cell">{file.pageCount ?? '—'}</span>
      <span className="panvas-lw-cell">{isTrash ? file.size : file.modified}</span>

      <div className="panvas-lw-racts">
        {isTrash ? (
          <>
            {onRestore && <button type="button" onClick={stop(onRestore)} className="panvas-fc-restore focus-ring"><RotateCcw size={12} />Restore</button>}
            {onPermanentDelete && <button type="button" onClick={stop(onPermanentDelete)} className="panvas-lw-trash-del focus-ring" aria-label={`Delete ${file.title} permanently`}><Trash2 size={12} /></button>}
          </>
        ) : onOpen ? (
          <div className="flex items-center gap-1.5">
            {onConvertPdf && (
              <button
                type="button"
                onClick={stop(onConvertPdf)}
                className="panvas-lw-open-btn focus-ring inline-flex items-center gap-1"
                title="Convert PDF to editable Panvas notebook"
                aria-label={`Convert ${file.title} to editable notebook`}
              >
                <FileEdit size={12} />
                <span>Convert</span>
              </button>
            )}
            {onExportDocx && (
              <button type="button" onClick={stop(onExportDocx)} className="panvas-lw-open-btn focus-ring" title="Export .docx" aria-label={`Export ${file.title} as .docx`}>
                <Download size={12} />
              </button>
            )}
            {onDeleteDocx && (
              <button type="button" onClick={stop(onDeleteDocx)} className="panvas-lw-trash-del focus-ring" title="Delete document" aria-label={`Delete ${file.title}`}>
                <Trash2 size={12} />
              </button>
            )}
            <button type="button" onClick={stop(onOpen)} className="panvas-lw-open-btn focus-ring">Open</button>
          </div>
        ) : <span className="panvas-lw-eyebrow">In trash</span>}
      </div>
    </div>
  );
}

function LibrarySection({ title, children }: { title: string; children: React.ReactNode }) {
  return <section className="panvas-lw-sec"><h2 className="panvas-lw-sech">{title}</h2>{children}</section>;
}

function NotebookCoverDialog({ notebook, onClose }: { notebook: Notebook; onClose: () => void }) {
  const updateNotebookCover = useWorkspaceStore(state => state.updateNotebookCover);
  const showToast = useUIStore(state => state.showToast);
  const [cover, setCover] = useState<NotebookCover>(notebook.cover ?? { ...DEFAULT_NOTEBOOK_COVER });
  const [saving, setSaving] = useState(false);

  const save = async () => {
    setSaving(true);
    try { await updateNotebookCover(notebook.id, cover); showToast('Cover updated.', 'success'); onClose(); }
    catch (err) { showToast(err instanceof Error ? err.message : 'Cover update failed.', 'error'); }
    finally { setSaving(false); }
  };

  return <div className="panvas-layer-modal panvas-modal-wrap" role="presentation">
    <button type="button" className="panvas-dialog-backdrop absolute inset-0" onClick={onClose} aria-label="Close cover editor" />
    <section role="dialog" aria-modal="true" aria-labelledby="notebook-cover-dialog-title" className="panvas-dialog panvas-lw-cdlg">
      <div className="panvas-lw-c-hdr"><div><h2 id="notebook-cover-dialog-title" className="panvas-lw-ch2">Customize cover</h2><p className="panvas-lw-csub">{notebook.name}</p></div><button type="button" onClick={onClose} className="panvas-modal-close focus-ring" aria-label="Close cover editor"><X size={15} /></button></div>
      <Suspense fallback={<div className="panvas-lw-cload">Loading Cover Studio…</div>}>
        <NotebookCoverPicker value={cover} onChange={setCover} title={notebook.name} />
      </Suspense>
      <div className="panvas-lw-c-ftr"><button type="button" onClick={onClose} className="panvas-cd-cancel focus-ring">Cancel</button><button type="button" onClick={() => void save()} disabled={saving} className="panvas-cd-submit focus-ring">{saving ? 'Saving…' : 'Save cover'}</button></div>
    </section>
  </div>;
}
