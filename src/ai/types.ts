import type React from 'react';

export type PanvasAiEntitlementState = 'locked' | 'dev_entitled' | 'licensed';
export type PanvasAiPermissionMode = 'read_only' | 'ask_before_edit' | 'turbo';
export type PanvasAiLayoutMode = 'docked' | 'floating';
export type ActiveSurfaceKind = 'notebook' | 'pdf' | 'canvas';

export interface ActiveSurfaceSnapshot {
  kind: ActiveSurfaceKind;
  label: string;
  workspaceId?: string | null;
  notebookId?: string | null;
  sectionId?: string | null;
  pageId?: string | null;
  canvasId?: string | null;
  pageNumber?: number | null;
  totalPages?: number | null;
  textContent: string;
  imageBase64?: string;
  imageMimeType?: 'image/jpeg' | 'image/png' | 'image/webp';
  imageWidth?: number;
  imageHeight?: number;
  summary?: string;
}

export interface CaptureActiveSurfaceOptions {
  includeImage?: boolean;
  maxImageEdgePx?: number;
  maxTextChars?: number;
}

export interface ActiveSurfaceHandle {
  kind: ActiveSurfaceKind;
  workspaceId?: string | null;
  notebookId?: string | null;
  pageId?: string | null;
  canvasId?: string | null;
  title?: string | null;
  getEngine?: () => unknown | null;
  getEditor?: () => unknown | null;
  getPageNumber?: () => number | null;
  getTotalPages?: () => number | null;
  captureSnapshot?: (
    options?: CaptureActiveSurfaceOptions,
  ) => Promise<ActiveSurfaceSnapshot | null>;
}

export interface PanvasAiUiSnapshot {
  isAvailable: boolean;
  isOpen: boolean;
  layoutMode: PanvasAiLayoutMode;
  entitlement: PanvasAiEntitlementState;
  promoVisible: boolean;
}

export interface PanvasAiHostProps {
  hideAppChrome?: boolean;
  triggerRef: React.RefObject<HTMLButtonElement | null>;
}

export interface PanvasAiExtension {
  readonly isAvailable: boolean;
  Host: React.ComponentType<PanvasAiHostProps>;
  open: () => void;
  close: () => void;
  toggle: () => void;
  showPromo: () => void;
  hidePromo: () => void;
  getSnapshot: () => PanvasAiUiSnapshot;
  subscribe: (listener: () => void) => () => void;
}
