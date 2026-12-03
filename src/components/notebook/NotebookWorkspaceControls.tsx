import React from 'react';
import { PanelLeft, PanelRight, Maximize2 } from 'lucide-react';
import { useLocation } from 'wouter';
import { useShallow } from 'zustand/react/shallow';
import { isAnyWorkspaceFullscreen } from '@/lib/splitScreenState';
import { useUIStore } from '@/stores/uiStore';
import { useLayoutStore } from '@/stores/layoutStore';
import { enterPrimaryWorkspaceFullscreen, exitFullscreenSession } from '@/components/workspace/workspaceFullscreenActions';

export const NotebookWorkspaceControls: React.FC<{ focusOnly?: boolean; embedded?: boolean; showLabel?: boolean }> = ({ focusOnly = false, embedded = false, showLabel = false }) => {
  const [location, setLocation] = useLocation();
  const {
    notebookModeLevel,
    workspaceViewMode,
    toggleNotebookPane,
    isNotebookPaneVisible,
    splitFullscreenSnapshot,
    isBrowserFullscreen,
  } = useLayoutStore(useShallow(state => ({
    notebookModeLevel: state.notebookModeLevel,
    workspaceViewMode: state.workspaceViewMode,
    toggleNotebookPane: state.toggleNotebookPane,
    isNotebookPaneVisible: state.isNotebookPaneVisible,
    splitFullscreenSnapshot: state.splitFullscreenSnapshot,
    isBrowserFullscreen: state.isBrowserFullscreen,
  })));
  const {
    isSidebarOpen,
    toggleSidebar,
    togglePropertiesPanel,
    isPropertiesPanelOpen,
  } = useUIStore(useShallow(state => ({
    isSidebarOpen: state.isSidebarOpen,
    toggleSidebar: state.toggleSidebar,
    togglePropertiesPanel: state.togglePropertiesPanel,
    isPropertiesPanelOpen: state.isPropertiesPanelOpen,
  })));

  const handleToggleLeftPanel = () => {
    if (notebookModeLevel === 0) {
      toggleSidebar();
    } else {
      toggleNotebookPane();
    }
  };

  const isFullscreenActive = isAnyWorkspaceFullscreen({
    notebookModeLevel,
    workspaceViewMode,
    splitFullscreenSnapshot,
    isBrowserFullscreen,
  });

  // While fullscreen is active, AppShell renders the single authoritative top-right
  // Exit Fullscreen pill. Hide duplicate focus/exit controls here so strictly one
  // exit button is visible at any time.
  if (focusOnly && isFullscreenActive) {
    return null;
  }

  const handleToggleFocus = () => {
    if (!isFullscreenActive) {
      enterPrimaryWorkspaceFullscreen(location);
    } else {
      exitFullscreenSession(setLocation);
    }
  };

  const isLeftPanelActive = notebookModeLevel === 0 ? isSidebarOpen : isNotebookPaneVisible;

  return (
    <div className={`relative flex items-center gap-1.5 text-panvas-text-primary select-none ${showLabel ? 'w-full' : 'w-max'} max-[599px]:gap-1 ${embedded ? (showLabel ? '' : 'p-1') : 'panvas-workspace-controls panvas-floating-surface p-1.5 max-[599px]:p-1'}`} role="toolbar" aria-label="Notebook workspace controls">
      {/* Full Page View (shown only outside fullscreen; AppShell owns the single Exit Fullscreen pill) */}
      {!isFullscreenActive && (
        <button
          type="button"
          onClick={handleToggleFocus}
          aria-pressed={false}
          className={`${showLabel ? 'flex min-h-11 w-full items-center gap-3 rounded-lg px-3 text-left text-sm' : 'panvas-icon-control shrink-0'} focus-ring text-panvas-text-secondary hover:text-panvas-text-primary hover:bg-panvas-bg-hover`}
          title="Enter Full Page View"
          aria-label="Enter Full Page View"
        >
          <Maximize2 size={15} />
          {showLabel && <span>Full Page</span>}
        </button>
      )}

      {!focusOnly && <>

      {!isFullscreenActive && <div className="w-px h-4 bg-panvas-border-default mx-1 shrink-0 max-[599px]:mx-0.5"></div>}

      {/* Left Navigation Panel */}
      <button
        type="button"
        onClick={handleToggleLeftPanel}
        aria-pressed={isLeftPanelActive}
        className={`panvas-icon-control shrink-0 focus-ring ${
          isLeftPanelActive 
            ? 'bg-panvas-bg-hover text-panvas-text-primary' 
            : 'text-panvas-text-secondary hover:text-panvas-text-primary hover:bg-panvas-bg-hover'
        }`}
        title={notebookModeLevel === 0 ? (isSidebarOpen ? "Hide Library" : "Show Library") : (isNotebookPaneVisible ? "Hide Notebook Navigator" : "Show Notebook Navigator")}
        aria-label={notebookModeLevel === 0 ? (isSidebarOpen ? "Hide Library" : "Show Library") : (isNotebookPaneVisible ? "Hide Notebook Navigator" : "Show Notebook Navigator")}
      >
        <PanelLeft size={16} />
      </button>

      {/* Page Properties */}
      <button
        type="button"
        onClick={togglePropertiesPanel}
        aria-pressed={isPropertiesPanelOpen}
        className={`panvas-icon-control shrink-0 focus-ring ${
          isPropertiesPanelOpen 
            ? 'bg-panvas-bg-hover text-panvas-text-primary' 
            : 'text-panvas-text-secondary hover:text-panvas-text-primary hover:bg-panvas-bg-hover'
        }`}
        title="Toggle Page Properties"
        aria-label="Open page and view inspector"
      >
        <PanelRight size={16} />
      </button>
      </>}
    </div>
  );
};
