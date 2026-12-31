import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ChevronRight,
  Minus,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  PenTool,
  Search,
  Square,
  Sun,
  X,
} from 'lucide-react';
import { useLocation } from 'wouter';
import { getProFeaturesExtension, useProExtensionRegistry } from '@/lib/proExtensionRegistry';
import { useUIStore } from '@/stores/uiStore';
import { useWorkspaceStore } from '@/stores/workspaceStore';
import { useAuthStore } from '@/stores/authStore';
import { useShallow } from 'zustand/react/shallow';
import { UserAvatar } from '@/components/ui/UserAvatar';
import { SyncIndicator } from '@/components/ui/SyncIndicator';
import { FocusTimerControl } from './FocusTimerControl';
import { navigateToLibraryView } from '@/services/library/libraryRouteState';
import { PANVAS_LOGO_SRC } from '@/lib/brand';
import {
  collapseBreadcrumbSegments,
  getNotebookAncestorChain,
  getSectionAncestorChain,
  resolveOfficeBreadcrumbs,
  type BreadcrumbSegment,
} from '@/lib/hierarchyTree';

const noDragStyle = { WebkitAppRegion: 'no-drag' } as React.CSSProperties;
const isElectronShell = typeof window !== 'undefined' && Boolean(window.panvas);
const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPod|iPad/i.test(navigator.userAgent || navigator.platform);
const isElectronOnWindows = isElectronShell && !isMac;
const ELECTRON_CAPTION_SAFE_WIDTH = 144;

const TopBarBreadcrumbs = React.memo(function TopBarBreadcrumbs({ navigate }: { navigate: (to: string) => void }) {
  const [location] = useLocation();
  const {
    activeCanvasId, activePageId, activeNotebookId, activeNotebookSectionId, activeWorkspaceId,
    canvasFiles, workspaces, folders, notebooks, notebookSections, notebookPages,
  } = useWorkspaceStore(useShallow(state => ({
    activeCanvasId: state.activeCanvasId,
    activePageId: state.activePageId,
    activeNotebookId: state.activeNotebookId,
    activeNotebookSectionId: state.activeNotebookSectionId,
    activeWorkspaceId: state.activeWorkspaceId,
    canvasFiles: state.canvasFiles,
    workspaces: state.workspaces,
    folders: state.folders,
    notebooks: state.notebooks,
    notebookSections: state.notebookSections,
    notebookPages: state.notebookPages,
  })));
  const { setActiveCanvas, setActivePage, setActiveNotebook, setActiveNotebookSection } = useWorkspaceStore.getState();
  const [isOverflowOpen, setIsOverflowOpen] = useState(false);
  const [overflowPos, setOverflowPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const overflowRef = useRef<HTMLDivElement>(null);
  const overflowMenuRef = useRef<HTMLDivElement>(null);
  const [activeOfficeItem, setActiveOfficeItem] = useState<{
    id: string;
    title: string;
    type: 'document' | 'presentation';
    workspaceId: string;
    notebookId?: string | null;
    sectionId?: string | null;
  } | null>(null);

  const officeRouteMatch = React.useMemo(() => {
    const docMatch = location.match(/^\/app\/docs\/([^/?#]+)/);
    if (docMatch) return { type: 'document' as const, id: decodeURIComponent(docMatch[1]) };
    const slideMatch = location.match(/^\/app\/slides\/([^/?#]+)/);
    if (slideMatch) return { type: 'presentation' as const, id: decodeURIComponent(slideMatch[1]) };
    return null;
  }, [location]);

  const { features: proFeatures } = useProExtensionRegistry();

  useEffect(() => {
    if (!officeRouteMatch || !proFeatures) {
      setActiveOfficeItem(null);
      return;
    }
    let active = true;
    let unsub: (() => void) | null = null;
    if (officeRouteMatch.type === 'document') {
      const load = () => {
        void proFeatures.getWordDocSummary(officeRouteMatch.id).then(doc => {
          if (!active) return;
          setActiveOfficeItem(doc ? {
            id: doc.id,
            title: doc.title,
            type: 'document',
            workspaceId: doc.workspaceId,
            notebookId: doc.notebookId,
            sectionId: doc.sectionId,
          } : null);
        }).catch(() => {});
      };
      load();
      unsub = proFeatures.subscribeWordDocs(load);
    } else {
      const load = () => {
        void proFeatures.getSlideDeckSummary(officeRouteMatch.id).then(deck => {
          if (!active) return;
          setActiveOfficeItem(deck ? {
            id: deck.id,
            title: deck.title,
            type: 'presentation',
            workspaceId: deck.workspaceId,
            notebookId: deck.notebookId,
            sectionId: deck.sectionId,
          } : null);
        }).catch(() => {});
      };
      load();
      unsub = proFeatures.subscribeSlideDecks(load);
    }
    return () => {
      active = false;
      unsub?.();
    };
  }, [officeRouteMatch, proFeatures]);

  useEffect(() => {
    if (!isOverflowOpen) return;
    const handleOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (
        overflowRef.current && !overflowRef.current.contains(target)
        && (!overflowMenuRef.current || !overflowMenuRef.current.contains(target))
      ) {
        setIsOverflowOpen(false);
      }
    };
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setIsOverflowOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [isOverflowOpen]);

  const activeCanvas = canvasFiles.find(canvas => canvas.id === activeCanvasId);
  let currentWorkspace = workspaces.find(workspace => workspace.id === (activeOfficeItem?.workspaceId ?? activeCanvas?.workspaceId ?? activeWorkspaceId));

  const breadcrumbs: BreadcrumbSegment[] = [];

  const pushFolderChain = (startFolderId: string | null | undefined) => {
    const folderSegments: BreadcrumbSegment[] = [];
    const visited = new Set<string>();
    let currentFolderId = startFolderId ?? null;
    while (currentFolderId && !visited.has(currentFolderId)) {
      visited.add(currentFolderId);
      const folder = folders.find(f => f.id === currentFolderId);
      if (!folder) break;
      folderSegments.unshift({ id: folder.id, name: folder.name, type: 'folder' });
      currentFolderId = folder.parentId;
    }
    breadcrumbs.push(...folderSegments);
  };

  if (officeRouteMatch) {
    if (activeOfficeItem) {
      const resolved = resolveOfficeBreadcrumbs({
        id: activeOfficeItem.id,
        title: activeOfficeItem.title,
        type: activeOfficeItem.type,
        notebookId: activeOfficeItem.notebookId,
        sectionId: activeOfficeItem.sectionId,
        notebooks,
        sections: notebookSections,
      });
      const rootNb = resolved.find(s => s.type === 'notebook');
      if (rootNb) {
        const nbRec = notebooks.find(n => n.id === rootNb.id);
        if (nbRec) pushFolderChain(nbRec.folderId);
      }
      breadcrumbs.push(...resolved);
    }
  } else if (activePageId) {
    const page = notebookPages.find(p => p.id === activePageId);
    if (page) {
      const section = notebookSections.find(s => s.id === page.sectionId);
      const notebook = section ? notebooks.find(n => n.id === section.notebookId) : notebooks.find(n => n.id === page.notebookId);
      if (notebook) {
        if (!currentWorkspace) currentWorkspace = workspaces.find(w => w.id === notebook.workspaceId);
        const nbChain = getNotebookAncestorChain(notebook.id, notebooks);
        pushFolderChain((nbChain[0] ?? notebook).folderId);
        for (const nb of nbChain) {
          breadcrumbs.push({ id: nb.id, name: nb.name, type: 'notebook' });
        }
      }
      if (section) {
        const secChain = getSectionAncestorChain(section.id, notebookSections);
        for (const sec of secChain) {
          breadcrumbs.push({ id: sec.id, name: sec.name, type: 'section' });
        }
      }
      breadcrumbs.push({ id: page.id, name: page.title, type: 'page' });
    }
  } else if (activeCanvasId) {
    if (activeCanvas) {
      pushFolderChain(activeCanvas.folderId);
      if (activeCanvas.notebookId) {
        const nbChain = getNotebookAncestorChain(activeCanvas.notebookId, notebooks);
        for (const nb of nbChain) breadcrumbs.push({ id: nb.id, name: nb.name, type: 'notebook' });
      }
      if (activeCanvas.sectionId) {
        const secChain = getSectionAncestorChain(activeCanvas.sectionId, notebookSections);
        for (const sec of secChain) breadcrumbs.push({ id: sec.id, name: sec.name, type: 'section' });
      }
      breadcrumbs.push({ id: activeCanvas.id, name: activeCanvas.name, type: 'canvas' });
    }
  } else if (activeNotebookSectionId || activeNotebookId) {
    const section = activeNotebookSectionId ? notebookSections.find(s => s.id === activeNotebookSectionId) : undefined;
    const notebook = section
      ? notebooks.find(n => n.id === section.notebookId)
      : activeNotebookId ? notebooks.find(n => n.id === activeNotebookId) : undefined;
    if (notebook) {
      if (!currentWorkspace) currentWorkspace = workspaces.find(w => w.id === notebook.workspaceId);
      const nbChain = getNotebookAncestorChain(notebook.id, notebooks);
      pushFolderChain((nbChain[0] ?? notebook).folderId);
      for (const nb of nbChain) breadcrumbs.push({ id: nb.id, name: nb.name, type: 'notebook' });
    }
    if (section) {
      const secChain = getSectionAncestorChain(section.id, notebookSections);
      for (const sec of secChain) breadcrumbs.push({ id: sec.id, name: sec.name, type: 'section' });
    }
  }

  const handleSegmentClick = (crumb: BreadcrumbSegment) => {
    setIsOverflowOpen(false);
    if (crumb.type === 'document' || crumb.type === 'presentation') return;
    if (crumb.type === 'page') setActivePage(crumb.id);
    else if (crumb.type === 'section') void setActiveNotebookSection(crumb.id);
    else if (crumb.type === 'notebook') void setActiveNotebook(crumb.id);
    else if (crumb.type === 'canvas') setActiveCanvas(crumb.id);
    navigate('/app');
  };

  const { leading, collapsed, trailing } = collapseBreadcrumbSegments(breadcrumbs, 4);

  const renderCrumb = (crumb: BreadcrumbSegment, isLast: boolean, responsiveClass = 'inline-flex') => (
    <React.Fragment key={crumb.id}>
      <ChevronRight size={13} className="flex-shrink-0 text-panvas-text-tertiary" />
      <button
        type="button"
        onClick={() => handleSegmentClick(crumb)}
        className={`${responsiveClass} min-w-0 max-w-28 xl:max-w-44 truncate rounded px-1 py-0.5 text-left transition-colors duration-150 ${isLast ? 'font-medium text-panvas-text-primary cursor-default' : 'hover:text-panvas-text-primary active:scale-[0.98] focus-ring'}`}
        style={noDragStyle}
        title={crumb.name}
      >
        {crumb.name}
      </button>
    </React.Fragment>
  );

  const currentLeafCrumb = breadcrumbs[breadcrumbs.length - 1];

  return (
    <>
      {currentLeafCrumb && (
        <span
          className="hidden md:inline-flex lg:hidden items-center gap-1 min-w-0 max-w-[11rem] text-xs text-panvas-text-primary font-medium truncate"
          title={currentLeafCrumb.name}
        >
          <ChevronRight size={13} className="flex-shrink-0 text-panvas-text-tertiary" />
          <span className="truncate">{currentLeafCrumb.name}</span>
        </span>
      )}
      <nav aria-label="Breadcrumb" className="min-w-0 items-center gap-1.5 text-xs text-panvas-text-secondary hidden lg:flex">
      <ChevronRight size={13} className={`${breadcrumbs.length > 0 ? 'hidden xl:block ' : ''}flex-shrink-0 text-panvas-text-tertiary`} />
      <button
        type="button"
        onClick={() => {
          setActiveCanvas(null);
          setActivePage(null);
          setActiveNotebook(null);
          navigateToLibraryView('library');
          navigate('/app/library');
        }}
        className={`${breadcrumbs.length > 0 ? 'hidden xl:inline-flex ' : 'inline-flex '}min-w-0 max-w-28 xl:max-w-36 truncate rounded px-1 py-0.5 hover:text-panvas-text-primary focus-ring`}
        style={noDragStyle}
      >
        {currentWorkspace?.name ?? 'Library'}
      </button>
      {leading.map((crumb, index) => renderCrumb(crumb, collapsed.length === 0 && trailing.length === 0 && index === leading.length - 1, leading.length > 1 && index === 0 ? 'hidden xl:inline-flex' : 'inline-flex'))}
      {collapsed.length > 0 && (
        <div ref={overflowRef} className="relative flex items-center gap-1.5" style={noDragStyle}>
          <ChevronRight size={13} className="flex-shrink-0 text-panvas-text-tertiary" />
          <button
            type="button"
            aria-label="Show full path"
            aria-expanded={isOverflowOpen}
            onClick={() => {
              if (!isOverflowOpen && overflowRef.current) {
                const rect = overflowRef.current.getBoundingClientRect();
                setOverflowPos({
                  top: rect.bottom + 6,
                  left: Math.max(8, Math.min(rect.left, window.innerWidth - 240)),
                });
              }
              setIsOverflowOpen(open => !open);
            }}
            className="inline-flex h-5 min-w-[22px] items-center justify-center rounded px-1 text-panvas-text-secondary hover:bg-panvas-bg-hover hover:text-panvas-text-primary active:scale-[0.98] transition-colors duration-150 focus-ring"
          >
            …
          </button>
          {isOverflowOpen && typeof document !== 'undefined' && createPortal(
            <div
              ref={overflowMenuRef}
              role="menu"
              aria-label="Breadcrumb ancestors"
              style={{ top: overflowPos.top, left: overflowPos.left }}
              className="panvas-overlay panvas-menu fixed min-w-[12rem] max-w-[16rem] border border-panvas-border-default bg-panvas-bg-elevated p-1 shadow-lg"
            >
              {collapsed.map((crumb) => (
                <button
                  key={crumb.id}
                  type="button"
                  role="menuitem"
                  onClick={() => handleSegmentClick(crumb)}
                  className="panvas-menu-item w-full truncate text-left text-xs text-panvas-text-secondary hover:bg-panvas-bg-hover hover:text-panvas-text-primary"
                  title={crumb.name}
                >
                  <span className="truncate">{crumb.name}</span>
                </button>
              ))}
            </div>,
            document.body,
          )}
        </div>
      )}
      {trailing.map((crumb, index) => renderCrumb(crumb, index === trailing.length - 1))}
    </nav>
    </>
  );
});

export function TopBar() {
  const [, navigate] = useLocation();
  const { isSidebarOpen, toggleSidebar, openCommandPalette, theme, setTheme, requestCloudSyncReview } = useUIStore(useShallow(state => ({
    isSidebarOpen: state.isSidebarOpen,
    toggleSidebar: state.toggleSidebar,
    openCommandPalette: state.openCommandPalette,
    theme: state.theme,
    setTheme: state.setTheme,
    requestCloudSyncReview: state.requestCloudSyncReview,
  })));
  const { account: proAccount } = useProExtensionRegistry();
  const { isAuthenticated, user, signOut } = useAuthStore(useShallow(state => ({
    isAuthenticated: state.isAuthenticated,
    user: state.user,
    signOut: state.signOut,
  })));
  const [isAuthMenuOpen, setIsAuthMenuOpen] = useState(false);
  const [authMenuPos, setAuthMenuPos] = useState<{ top: number; right: number }>({ top: 48, right: 12 });
  const authMenuRef = useRef<HTMLDivElement>(null);
  const authButtonRef = useRef<HTMLButtonElement>(null);
  const authDropdownRef = useRef<HTMLDivElement>(null);

  // Keep the native overlay symbols contrasting with the active theme; the
  // handler also mirrors the theme into main-process settings.
  useEffect(() => {
    window.panvas?.settings.setTheme(theme).catch(() => {});
  }, [theme]);

  useEffect(() => {
    if (!isAuthMenuOpen) return;

    const updateMenuPosition = () => {
      const rect = authButtonRef.current?.getBoundingClientRect();
      if (!rect) return;
      const right = Math.max(8, Math.min(window.innerWidth - 236, window.innerWidth - rect.right));
      const top = Math.min(window.innerHeight - 16, rect.bottom + 6);
      setAuthMenuPos({ top, right });
    };

    updateMenuPosition();

    function handleClickOutside(event: MouseEvent) {
      const target = event.target as Node;
      const insideTrigger = authMenuRef.current?.contains(target);
      const insideDropdown = authDropdownRef.current?.contains(target);
      if (!insideTrigger && !insideDropdown) {
        setIsAuthMenuOpen(false);
      }
    }

    function handleEscape(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setIsAuthMenuOpen(false);
      }
    }

    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleEscape);
    window.addEventListener('resize', updateMenuPosition);
    window.addEventListener('scroll', updateMenuPosition, true);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleEscape);
      window.removeEventListener('resize', updateMenuPosition);
      window.removeEventListener('scroll', updateMenuPosition, true);
    };
  }, [isAuthMenuOpen]);

  // Public cycle matches Appearance; legacy choices migrate before first paint.
  const THEME_CYCLE = ['light', 'ink', 'dark'] as const;
  const ThemeIcon = theme === 'dark' ? Moon : theme === 'ink' ? PenTool : Sun;

  const nextThemeInCycle = () => {
    const index = THEME_CYCLE.indexOf(theme as typeof THEME_CYCLE[number]);
    return THEME_CYCLE[(index + 1) % THEME_CYCLE.length];
  };

  const cycleTheme = () => {
    setTheme(nextThemeInCycle());
  };

  const handleSignOut = async () => {
    setIsAuthMenuOpen(false);
    await Promise.all([signOut(), proAccount?.signOut?.()]);
    navigate('/');
  };

  const openCloudSync = () => {
    setIsAuthMenuOpen(false);
    requestCloudSyncReview();
    navigateToLibraryView('cloud');
    navigate('/app/library');
  };

  return (
    <header
      className="panvas-topbar panvas-layer-toolbar flex-shrink-0 relative grid grid-cols-[minmax(0,1fr)_auto_minmax(max-content,1fr)] w-full max-w-full overflow-hidden items-center gap-2 px-2.5 sm:px-3 bg-panvas-bg-primary text-panvas-text-primary border-b border-panvas-border-subtle select-none h-11"
      style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
    >
      {/* LEFT ZONE: Sidebar toggle, Logo, Breadcrumbs. Container stays draggable; only leaf controls are no-drag. */}
      <div className="flex min-w-0 items-center gap-2 overflow-hidden">
        <IconButton
          label={isSidebarOpen ? 'Hide library' : 'Show library'}
          onClick={toggleSidebar}
        >
          {isSidebarOpen ? <PanelLeftClose size={17} /> : <PanelLeftOpen size={17} />}
        </IconButton>

        <button
          onClick={() => {
            useWorkspaceStore.getState().setActiveCanvas(null);
            navigateToLibraryView('library');
            navigate('/app/library');
          }}
          className="flex items-center gap-2 rounded-md px-1 py-1 text-left hover:bg-panvas-bg-hover focus-ring flex-shrink-0"
          style={noDragStyle}
          aria-label="Open Panvas library"
        >
          <img src={PANVAS_LOGO_SRC} alt="" className="h-6 w-6 rounded-md" />
          <span className="hidden text-sm font-semibold tracking-tight sm:inline">Panvas</span>
        </button>

        <TopBarBreadcrumbs navigate={navigate} />
      </div>

      {/* CENTER ZONE: Search Panvas. Shrinks responsively without colliding with right controls. */}
      <div className="flex min-w-0 items-center justify-center w-[clamp(112px,22vw,360px)] max-[599px]:w-auto">
        <button
          onClick={openCommandPalette}
          aria-label="Search Panvas"
          title="Search Panvas (Ctrl K)"
          className="flex h-8 sm:h-9 w-full min-w-0 items-center gap-2 rounded-lg border border-panvas-border-default bg-panvas-bg-secondary px-2.5 sm:px-3 text-xs text-panvas-text-tertiary shadow-sm transition-[background-color,border-color,transform] duration-150 ease-out hover:bg-panvas-bg-hover hover:border-panvas-border-strong active:scale-[0.98] focus-ring max-[599px]:h-8 max-[599px]:w-9 max-[599px]:justify-center max-[599px]:px-0"
          style={noDragStyle}
        >
          <Search size={14} className="flex-shrink-0" />
          <span className="flex-1 text-left truncate max-[599px]:hidden">Search Panvas</span>
          <kbd className="hidden md:inline-block shrink-0 rounded border border-panvas-border-subtle bg-panvas-bg-primary px-1.5 py-0.5 font-mono text-[10px] text-panvas-text-tertiary">Ctrl K</kbd>
        </button>
      </div>

      {/* RIGHT ZONE: App controls + Native Caption Safe Spacer. Empty right-zone whitespace remains draggable. */}
      <div className="flex items-center justify-end gap-1.5">
        <div className="flex flex-shrink-0 items-center" style={noDragStyle}>
          <FocusTimerControl />
        </div>

        <div className="flex flex-shrink-0 items-center" style={noDragStyle}>
          <SyncIndicator onOpenCloudSync={openCloudSync} />
        </div>

        <IconButton label={`Switch to ${nextThemeInCycle()} theme`} onClick={cycleTheme}>
          <ThemeIcon size={16} />
        </IconButton>

        {isAuthenticated && <div className="relative ml-0.5 flex-shrink-0" ref={authMenuRef} style={noDragStyle}>
          <button
            ref={authButtonRef}
            type="button"
            onClick={() => setIsAuthMenuOpen(open => !open)}
            className="rounded-full focus-ring flex items-center justify-center"
            aria-label="Open account menu"
            aria-expanded={isAuthMenuOpen}
            aria-haspopup="menu"
          >
            <UserAvatar size="sm" />
          </button>

          {isAuthMenuOpen && isAuthenticated && typeof document !== 'undefined' && createPortal(
            <div
              ref={authDropdownRef}
              role="menu"
              aria-label="Account menu"
              data-testid="topbar-account-dropdown"
              style={{ top: authMenuPos.top, right: authMenuPos.right }}
              className="panvas-overlay panvas-layer-floating fixed z-[10060] w-60 max-w-[calc(100vw-1rem)] rounded-xl border border-panvas-border-default bg-panvas-bg-elevated p-1.5 text-panvas-text-primary shadow-floating"
            >
              <div className="mb-1 flex items-center gap-2.5 border-b border-panvas-border-subtle px-2.5 py-2">
                <UserAvatar size="md" />
                <div className="min-w-0 flex-1">
                  {(user?.user_metadata?.full_name || user?.user_metadata?.name) && (
                    <div className="truncate text-xs font-semibold text-panvas-text-primary">
                      {user?.user_metadata?.full_name || user?.user_metadata?.name}
                    </div>
                  )}
                  <div className="truncate text-[11px] text-panvas-text-secondary">
                    {user?.email || 'Signed in'}
                  </div>
                </div>
              </div>
              <AccountMenuItem onClick={() => { setIsAuthMenuOpen(false); navigate('/app/settings/account'); }}>Account &amp; Plan</AccountMenuItem>
              <AccountMenuItem onClick={() => { setIsAuthMenuOpen(false); navigate('/app/settings/appearance'); }}>Settings</AccountMenuItem>
              <div className="my-1 h-px bg-panvas-border-subtle" />
              <AccountMenuItem danger onClick={handleSignOut}>Sign out</AccountMenuItem>
            </div>,
            document.body,
          )}
        </div>}

        {/* Native window caption reserved safe area for Electron on Windows */}
        {isElectronOnWindows && (
          <div
            className="panvas-caption-safe-region flex-shrink-0 pointer-events-none"
            style={{ width: ELECTRON_CAPTION_SAFE_WIDTH, minWidth: ELECTRON_CAPTION_SAFE_WIDTH }}
            aria-hidden="true"
          />
        )}
      </div>
    </header>
  );
}

function IconButton({ children, label, onClick }: { children: React.ReactNode; label: string; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-md text-panvas-text-secondary transition-[background-color,color,transform] duration-150 ease-out hover:bg-panvas-bg-hover hover:text-panvas-text-primary active:bg-panvas-bg-active active:scale-[0.96] focus-ring"
      style={noDragStyle}
      aria-label={label}
      title={label}
    >
      {children}
    </button>
  );
}

function AccountMenuItem({ children, danger = false, onClick }: { children: React.ReactNode; danger?: boolean; onClick: () => void }) {
  return <button onClick={onClick} className={`w-full rounded-md px-2.5 py-2 text-left text-sm transition-colors focus-ring ${danger ? 'text-panvas-accent-rose hover:bg-panvas-bg-hover' : 'text-panvas-text-secondary hover:bg-panvas-bg-hover hover:text-panvas-text-primary'}`}>{children}</button>;
}

// No custom window controls rendered here since we rely on titleBarOverlay
