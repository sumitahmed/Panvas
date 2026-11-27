export interface BackupEntityIdMaps {
  notebooks?: ReadonlyMap<string, string>;
  sections?: ReadonlyMap<string, string>;
  pages?: ReadonlyMap<string, string>;
}

export interface SlideDeckBackupAdapter {
  validate: (input: unknown) => unknown[];
  remap: (
    decks: readonly unknown[],
    workspaceIdMap: ReadonlyMap<string, string>,
    idFactory: (prefix: string) => string,
    now: number,
    entityMaps?: BackupEntityIdMaps,
  ) => unknown[];
  exportForWorkspace: (workspaceId: string) => Promise<unknown[]>;
  importForWorkspace: (decks: readonly unknown[]) => Promise<void>;
}

export interface WordDocBackupAdapter {
  validate: (input: unknown) => unknown[];
  remap: (
    docs: readonly unknown[],
    workspaceIdMap: ReadonlyMap<string, string>,
    idFactory: (prefix: string) => string,
    now: number,
    entityMaps?: BackupEntityIdMaps,
  ) => unknown[];
  exportForWorkspace: (workspaceId: string) => Promise<unknown[]>;
  importForWorkspace: (docs: readonly unknown[]) => Promise<void>;
}

export interface FlashcardsBackupAdapter {
  validate: (input: unknown) => { decks: unknown[]; cards: unknown[] };
  remap: (
    payload: { decks: readonly unknown[]; cards: readonly unknown[] },
    workspaceIdMap: ReadonlyMap<string, string>,
    idFactory: (prefix: string) => string,
    now: number,
    entityMaps?: BackupEntityIdMaps,
  ) => { decks: unknown[]; cards: unknown[] };
  exportForWorkspace: (workspaceId: string) => Promise<{ decks: unknown[]; cards: unknown[] } | null>;
  importForWorkspace: (payload: { decks: readonly unknown[]; cards: readonly unknown[] }) => Promise<void>;
}

export interface VideoBackupAdapter {
  validate: (input: unknown) => { videos: unknown[]; timestamps: unknown[] };
  remap: (
    payload: { videos: readonly unknown[]; timestamps: readonly unknown[] },
    workspaceIdMap: ReadonlyMap<string, string>,
    idFactory: (prefix: string) => string,
    now: number,
    entityMaps?: BackupEntityIdMaps,
  ) => { videos: unknown[]; timestamps: unknown[] };
  exportForWorkspace: (workspaceId: string) => Promise<{ videos: unknown[]; timestamps: unknown[] } | null>;
  importForWorkspace: (payload: { videos: readonly unknown[]; timestamps: unknown[] }) => Promise<void>;
}

let slideDeckAdapter: SlideDeckBackupAdapter | null = null;
let wordDocAdapter: WordDocBackupAdapter | null = null;
let flashcardsAdapter: FlashcardsBackupAdapter | null = null;
let videoAdapter: VideoBackupAdapter | null = null;

export function registerSlideDeckBackupAdapter(adapter: SlideDeckBackupAdapter | null): void {
  slideDeckAdapter = adapter;
}

export function getSlideDeckBackupAdapter(): SlideDeckBackupAdapter | null {
  return slideDeckAdapter;
}

export function registerWordDocBackupAdapter(adapter: WordDocBackupAdapter | null): void {
  wordDocAdapter = adapter;
}

export function getWordDocBackupAdapter(): WordDocBackupAdapter | null {
  return wordDocAdapter;
}

export function registerFlashcardsBackupAdapter(adapter: FlashcardsBackupAdapter | null): void {
  flashcardsAdapter = adapter;
}

export function getFlashcardsBackupAdapter(): FlashcardsBackupAdapter | null {
  return flashcardsAdapter;
}

export function registerVideoBackupAdapter(adapter: VideoBackupAdapter | null): void {
  videoAdapter = adapter;
}

export function getVideoBackupAdapter(): VideoBackupAdapter | null {
  return videoAdapter;
}
