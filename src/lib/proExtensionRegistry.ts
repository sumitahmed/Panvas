import { useSyncExternalStore } from 'react';
import type React from 'react';

export type ProFeatureId =
  | 'ai'
  | 'covers'
  | 'onenote'
  | 'word'
  | 'slides'
  | 'pdf-convert'
  | 'flashcards'
  | 'video';

export interface ProOfficeSummary {
  id: string;
  title: string;
  type: 'document' | 'presentation';
  workspaceId: string;
  folderId?: string | null;
  notebookId?: string | null;
  sectionId?: string | null;
  isPinned?: boolean;
  pinned?: boolean;
  tags?: string[];
  slideCount?: number;
  deletedAt?: number | null;
  updatedAt: number;
  createdAt: number;
}

export interface ProSplitPickerItem {
  id: string;
  kind: 'word-doc' | 'slide-deck' | 'video';
  title: string;
  subtitle: string;
}

export interface ProPdfConvertModalProps {
  open: boolean;
  onClose: () => void;
  pdfDataId: string;
  pdfTitle: string;
  totalPages: number;
  sourcePageId?: string;
  sourceNotebookId?: string;
  sourceWorkspaceId?: string;
  onOpenConvertedNotebook: (result: {
    notebookId: string;
    notebookName?: string;
    sectionId: string;
    firstPageId: string;
    pageCount: number;
  }) => void;
}

export interface ProFeaturesExtension {
  features: ReadonlyArray<ProFeatureId>;
  DocxWorkspaceComponent: React.ComponentType<{ docId: string }>;
  PptxWorkspaceComponent: React.ComponentType<{ deckId: string }>;
  FlashcardsDashboardComponent: React.ComponentType;
  VideoLibraryViewComponent: React.ComponentType;
  SplitVideoPlayerComponent: React.ComponentType<{ videoId: string; mode: 'embedded'; onClose?: () => void }>;
  ConvertPdfToNotebookModalComponent: React.ComponentType<ProPdfConvertModalProps>;
  GlobalProHostsComponent: React.ComponentType;
  listWordDocs: (workspaceId?: string) => Promise<ProOfficeSummary[]>;
  listSlideDecks: (workspaceId?: string) => Promise<ProOfficeSummary[]>;
  getWordDocSummary: (id: string) => Promise<ProOfficeSummary | null>;
  getSlideDeckSummary: (id: string) => Promise<ProOfficeSummary | null>;
  subscribeWordDocs: (listener: () => void) => () => void;
  subscribeSlideDecks: (listener: () => void) => () => void;
  renameWordDoc: (id: string, title: string) => Promise<void>;
  renameSlideDeck: (id: string, title: string) => Promise<void>;
  moveWordDocLocation: (id: string, loc: { notebookId: string | null; sectionId: string | null; folderId: string | null }) => Promise<void>;
  moveSlideDeckLocation: (id: string, loc: { notebookId: string | null; sectionId: string | null; folderId: string | null }) => Promise<void>;
  togglePinWordDoc: (id: string) => Promise<void>;
  togglePinSlideDeck: (id: string) => Promise<void>;
  softDeleteWordDoc: (id: string) => Promise<void>;
  exportWordDocById: (id: string) => Promise<void>;
  softDeleteOfficeByHierarchy: (scope: {
    workspaceId: string;
    notebookIds?: string[];
    sectionIds?: string[];
  }) => Promise<void>;
  getDueFlashcardCount: (workspaceId?: string) => Promise<number>;
  subscribeFlashcards: (listener: () => void) => () => void;
  listSplitExternalItems: (workspaceId?: string) => Promise<{
    wordDocs: ProSplitPickerItem[];
    slideDecks: ProSplitPickerItem[];
    videos: ProSplitPickerItem[];
  }>;
}

export interface ProUpgradeRequest {
  feature: ProFeatureId | 'general';
  reason?: string;
  contextLabel?: string;
}

export interface ProAccountExtension {
  AccountPlanSectionComponent: React.ComponentType;
  SidebarAccountChipComponent: React.ComponentType;
  LifecycleHostComponent: React.ComponentType<{ hideAppChrome?: boolean }>;
  openUpgradeModal: (request?: ProUpgradeRequest) => void;
  signOut?: () => Promise<void>;
  handleAuthCallback?: (callbackUrl: string) => Promise<{
    ok: boolean;
    isRecovery?: boolean;
    needsSignIn?: boolean;
    message?: string;
    error?: string;
  }>;
}

let registeredFeatures: ProFeaturesExtension | null = null;
let registeredAccount: ProAccountExtension | null = null;
let registryRevision = 0;
let cachedSnapshot: {
  features: ProFeaturesExtension | null;
  account: ProAccountExtension | null;
  revision: number;
} = {
  features: null,
  account: null,
  revision: 0,
};

const listeners = new Set<() => void>();

function notifyRegistryChanged(): void {
  registryRevision += 1;
  cachedSnapshot = {
    features: registeredFeatures,
    account: registeredAccount,
    revision: registryRevision,
  };
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch {
      // Never break sibling subscribers
    }
  }
}

export function registerProFeaturesExtension(ext: ProFeaturesExtension | null): () => void {
  registeredFeatures = ext;
  notifyRegistryChanged();
  return () => {
    if (registeredFeatures === ext) {
      registeredFeatures = null;
      notifyRegistryChanged();
    }
  };
}

export function getProFeaturesExtension(): ProFeaturesExtension | null {
  return registeredFeatures;
}

export function registerProAccountExtension(ext: ProAccountExtension | null): () => void {
  registeredAccount = ext;
  notifyRegistryChanged();
  return () => {
    if (registeredAccount === ext) {
      registeredAccount = null;
      notifyRegistryChanged();
    }
  };
}

export function getProAccountExtension(): ProAccountExtension | null {
  return registeredAccount;
}

/**
 * Waits up to `timeoutMs` for Panvas Pro's account extension (including `handleAuthCallback`)
 * to register when an isolated route such as `/auth/callback` loads cold.
 */
export function waitForProAccountExtension(
  timeoutMs = 5000,
): Promise<ProAccountExtension | null> {
  if (registeredAccount?.handleAuthCallback) {
    return Promise.resolve(registeredAccount);
  }
  return new Promise((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof globalThis.setTimeout> | null = null;
    let unsubscribe: () => void = () => {};
    const finish = (ext: ProAccountExtension | null) => {
      if (settled) return;
      settled = true;
      if (timer !== null) {
        globalThis.clearTimeout(timer);
      }
      unsubscribe();
      resolve(ext);
    };
    unsubscribe = subscribeProExtensionRegistry(() => {
      if (registeredAccount?.handleAuthCallback) {
        finish(registeredAccount);
      }
    });
    timer = globalThis.setTimeout(
      () => finish(registeredAccount),
      Math.max(0, timeoutMs),
    );
    if (registeredAccount?.handleAuthCallback) {
      finish(registeredAccount);
    }
  });
}

export function hasProFeature(feature: ProFeatureId): boolean {
  return Boolean(registeredFeatures?.features.includes(feature));
}

export function getProExtensionRevision(): number {
  return registryRevision;
}

export function subscribeProExtensionRegistry(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getProExtensionSnapshot() {
  return cachedSnapshot;
}

export function useProExtensionRegistry() {
  return useSyncExternalStore(
    subscribeProExtensionRegistry,
    getProExtensionSnapshot,
    getProExtensionSnapshot,
  );
}
