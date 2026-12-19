// ============================================
// Panvas — UI Store (Zustand)
// ============================================

import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { NotebookExportCommandTarget, PageExportCommandTarget, SectionExportCommandTarget } from '@/services/pdf/notebookExportTargets';
import {
  applyThemeClasses,
  readAndMigrateTheme,
  resolveTheme,
  THEME_STORAGE_KEY,
  FULL_DARK_VIEW_STORAGE_KEY,
  readFullDarkView,
  applyFullDarkViewClass,
  type PanvasTheme,
  type ResolvedTheme,
} from '@/lib/theme';

type ContextMenuExportTarget = NotebookExportCommandTarget | PageExportCommandTarget | SectionExportCommandTarget;

export type RenameEntityType = 'workspace' | 'folder' | 'notebook' | 'section' | 'page' | 'canvas' | 'document' | 'presentation';

export interface RenameModalTarget {
  id: string;
  type: RenameEntityType;
  currentName: string;
}

export interface DeleteFolderPromptTarget {
  id: string;
  name: string;
}

export interface ContextMenuMeta {
  name?: string;
  folderId?: string | null;
}

/** Stored theme + its resolved value, read once at store creation. */
function readStoredTheme(): { theme: PanvasTheme; resolved: ResolvedTheme } {
  const theme = readAndMigrateTheme();
  return { theme, resolved: theme };
}

const initialTheme = readStoredTheme();

import {
  DEFAULT_INSPECTOR_WIDTH,
  DEFAULT_SIDEBAR_WIDTH,
  MAX_INSPECTOR_WIDTH,
  MAX_SIDEBAR_WIDTH,
  MIN_INSPECTOR_WIDTH,
  MIN_SIDEBAR_WIDTH,
} from '@/lib/panelResize';

export {
  DEFAULT_INSPECTOR_WIDTH,
  DEFAULT_SIDEBAR_WIDTH,
  MAX_INSPECTOR_WIDTH,
  MAX_SIDEBAR_WIDTH,
  MIN_INSPECTOR_WIDTH,
  MIN_SIDEBAR_WIDTH,
};

interface UIState {
  // Sidebar
  isSidebarOpen: boolean;
  sidebarWidth: number;
  toggleSidebar: () => void;
  setSidebarWidth: (width: number) => void;

  // Right inspector (Page & view / Properties)
  inspectorWidth: number;
  setInspectorWidth: (width: number) => void;

  // Command palette
  isCommandPaletteOpen: boolean;
  toggleCommandPalette: () => void;
  openCommandPalette: () => void;
  closeCommandPalette: () => void;

  // Modals
  isCreateDialogOpen: boolean;
  createDialogType: 'workspace' | 'folder' | 'notebook' | 'section' | 'page' | 'canvas' | null;
  createDialogParentId: string | null;
  createDialogParentType: 'folder' | 'notebook' | 'section' | null;
  createDialogLayoutMode: 'document' | 'freeform' | null;
  createDialogAfterPageId: string | null;
  pendingDocumentFocusPageId: string | null;
  setDocumentFocusPageId: (pageId: string | null) => void;
  openCreateDialog: (type: 'workspace' | 'folder' | 'notebook' | 'section' | 'page' | 'canvas', parentId?: string | null, parentType?: 'folder' | 'notebook' | 'section' | null, layoutMode?: 'document' | 'freeform', afterPageId?: string | null) => void;
  closeCreateDialog: () => void;
  inlineCreate: { type: 'page' | 'canvas'; parentId: string | null; parentType: 'folder' | 'notebook' | 'section' | null } | null;
  closeInlineCreate: () => void;

  // Context menu
  contextMenu: {
    isOpen: boolean;
    x: number;
    y: number;
    targetId: string | null;
    targetType: RenameEntityType | null;
    exportTarget: ContextMenuExportTarget | null;
    targetName: string | null;
    targetFolderId: string | null;
  };
  openContextMenu: (
    x: number,
    y: number,
    targetId: string,
    targetType: RenameEntityType,
    exportTarget?: ContextMenuExportTarget | null,
    meta?: ContextMenuMeta | null,
  ) => void;
  closeContextMenu: () => void;

  // Rename
  renamingId: string | null;
  setRenamingId: (id: string | null) => void;
  renameModalTarget: RenameModalTarget | null;
  openRenameModal: (target: RenameModalTarget) => void;
  closeRenameModal: () => void;

  // Safe delete folder confirmation prompt
  deleteFolderPrompt: DeleteFolderPromptTarget | null;
  openDeleteFolderPrompt: (target: DeleteFolderPromptTarget) => void;
  closeDeleteFolderPrompt: () => void;

  // Toast notifications
  toast: { message: string; type: 'info' | 'success' | 'error' } | null;
  showToast: (message: string, type?: 'info' | 'success' | 'error') => void;
  clearToast: () => void;

  // Cloud Sync review deep-link. This is transient UI intent, not persisted
  // user data; it lets the top-bar action focus the review section after the
  // library route mounts.
  cloudSyncReviewRequested: boolean;
  requestCloudSyncReview: () => void;
  clearCloudSyncReviewRequest: () => void;

  // Theme
  theme: PanvasTheme;
  resolvedTheme: ResolvedTheme;
  setTheme: (theme: PanvasTheme) => void;
  fullDarkView: boolean;
  isFullDarkViewChoiceOpen: boolean;
  isPrinting: boolean;
  setFullDarkView: (enabled: boolean) => void;

  // New UI states
  // Deprecated: use layoutStore instead
  // isFullscreen: boolean;
  // toggleFullscreen: () => void;
  isPropertiesPanelOpen: boolean;
  setPropertiesPanelOpen: (open: boolean) => void;
  togglePropertiesPanel: () => void;
  // Wall-clock ms of the last explicit panel toggle. The notebook renderer
  // auto-closes the properties drawer when the notebook area gets too narrow
  // to hold it plus the minimal toolbar; this timestamp gives explicit user
  // opens a grace period so the auto-close never fights the user.
  lastPropertiesPanelToggleAt: number;
  isToolbarExpanded: boolean;
  toggleToolbar: () => void;
}

export const useUIStore = create<UIState>()(
  persist(
    (set, get) => ({
  // Sidebar
  isSidebarOpen: true,
  sidebarWidth: DEFAULT_SIDEBAR_WIDTH,
  toggleSidebar: () => set(s => ({ isSidebarOpen: !s.isSidebarOpen })),
  setSidebarWidth: (width) => set({ sidebarWidth: Math.round(Math.max(MIN_SIDEBAR_WIDTH, Math.min(MAX_SIDEBAR_WIDTH, width))) }),

  // Right inspector
  inspectorWidth: DEFAULT_INSPECTOR_WIDTH,
  setInspectorWidth: (width) => set({ inspectorWidth: Math.round(Math.max(MIN_INSPECTOR_WIDTH, Math.min(MAX_INSPECTOR_WIDTH, width))) }),

  // Command palette
  isCommandPaletteOpen: false,
  toggleCommandPalette: () => set(s => ({ isCommandPaletteOpen: !s.isCommandPaletteOpen })),
  openCommandPalette: () => set({ isCommandPaletteOpen: true }),
  closeCommandPalette: () => set({ isCommandPaletteOpen: false }),

  // Create dialog
  isCreateDialogOpen: false,
  createDialogType: null,
  createDialogParentId: null,
  createDialogParentType: null,
  createDialogLayoutMode: null,
  createDialogAfterPageId: null,
  pendingDocumentFocusPageId: null,
  setDocumentFocusPageId: pageId => set({ pendingDocumentFocusPageId: pageId }),
  inlineCreate: null,
  openCreateDialog: (type, parentId = null, parentType = null, layoutMode, afterPageId = null) => type === 'canvas'
    ? set({ isSidebarOpen: true, isCreateDialogOpen: false, createDialogType: null, createDialogParentId: null, createDialogParentType: null, createDialogLayoutMode: null, createDialogAfterPageId: null, inlineCreate: { type, parentId, parentType } })
    : set({ isCreateDialogOpen: true, createDialogType: type, createDialogParentId: parentId, createDialogParentType: parentType, createDialogLayoutMode: layoutMode ?? (type === 'page' ? 'document' : null), createDialogAfterPageId: afterPageId, inlineCreate: null }),
  closeCreateDialog: () => set({ isCreateDialogOpen: false, createDialogType: null, createDialogParentId: null, createDialogParentType: null, createDialogLayoutMode: null, createDialogAfterPageId: null }),
  closeInlineCreate: () => set({ inlineCreate: null }),

  // Context menu
  contextMenu: {
    isOpen: false,
    x: 0,
    y: 0,
    targetId: null,
    targetType: null,
    exportTarget: null,
    targetName: null,
    targetFolderId: null,
  },
  openContextMenu: (x, y, targetId, targetType, exportTarget = null, meta = null) => set({
    contextMenu: {
      isOpen: true,
      x,
      y,
      targetId,
      targetType,
      exportTarget,
      targetName: meta?.name ?? null,
      targetFolderId: meta?.folderId ?? null,
    },
  }),
  closeContextMenu: () => set({
    contextMenu: {
      isOpen: false,
      x: 0,
      y: 0,
      targetId: null,
      targetType: null,
      exportTarget: null,
      targetName: null,
      targetFolderId: null,
    },
  }),

  // Rename
  renamingId: null,
  setRenamingId: (id) => set({ renamingId: id }),
  renameModalTarget: null,
  openRenameModal: (target) => set({ renameModalTarget: target }),
  closeRenameModal: () => set({ renameModalTarget: null }),

  // Safe delete folder confirmation prompt
  deleteFolderPrompt: null,
  openDeleteFolderPrompt: (target) => set({ deleteFolderPrompt: target }),
  closeDeleteFolderPrompt: () => set({ deleteFolderPrompt: null }),

  // Toast
  toast: null,
  showToast: (message, type = 'info') => {
    set({ toast: { message, type } });
    setTimeout(() => {
      if (get().toast?.message === message) {
        set({ toast: null });
      }
    }, 3000);
  },
  clearToast: () => set({ toast: null }),

  cloudSyncReviewRequested: false,
  requestCloudSyncReview: () => set({ cloudSyncReviewRequested: true }),
  clearCloudSyncReviewRequest: () => set({ cloudSyncReviewRequested: false }),

  // Theme
  theme: initialTheme.theme,
  resolvedTheme: initialTheme.resolved,
  fullDarkView: readFullDarkView(),
  isFullDarkViewChoiceOpen: false,
  isPrinting: false,
  setFullDarkView: (enabled) => {
    try { localStorage.setItem(FULL_DARK_VIEW_STORAGE_KEY, String(enabled)); } catch { /* Session preference still works. */ }
    set({ fullDarkView: enabled, isFullDarkViewChoiceOpen: false });
    applyFullDarkViewClass(get().theme, enabled && !get().isPrinting);
  },
  setTheme: (theme) => {
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // Persisting is best-effort; the session theme still applies.
    }
    const resolvedTheme = resolveTheme(theme);
    const enteringDark = get().theme !== 'dark' && theme === 'dark';
    set({ theme, resolvedTheme, isFullDarkViewChoiceOpen: enteringDark });
    applyThemeClasses(resolvedTheme, get().fullDarkView && !get().isPrinting);

    if (typeof window !== 'undefined' && window.panvas?.settings?.setTheme) {
      window.panvas.settings.setTheme(resolvedTheme);
    }
  },

  // New UI States
  // isFullscreen: false,
  // toggleFullscreen: () => set(s => ({ isFullscreen: !s.isFullscreen })),
  isPropertiesPanelOpen: false,
  lastPropertiesPanelToggleAt: 0,
  setPropertiesPanelOpen: (open) => set({
    isPropertiesPanelOpen: open,
    lastPropertiesPanelToggleAt: Date.now(),
  }),
  togglePropertiesPanel: () => set(s => ({
    isPropertiesPanelOpen: !s.isPropertiesPanelOpen,
    lastPropertiesPanelToggleAt: Date.now(),
  })),
  isToolbarExpanded: true,
  toggleToolbar: () => set(s => ({ isToolbarExpanded: !s.isToolbarExpanded })),
}),
{
  name: 'panvas-ui-store',
  partialize: (state) => ({
    isSidebarOpen: state.isSidebarOpen,
    sidebarWidth: state.sidebarWidth,
    inspectorWidth: state.inspectorWidth,
    isPropertiesPanelOpen: state.isPropertiesPanelOpen,
    isToolbarExpanded: state.isToolbarExpanded,
  }),
}));
