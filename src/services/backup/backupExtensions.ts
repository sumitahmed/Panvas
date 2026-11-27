export interface BackupEntityIdMaps {
  notebooks?: ReadonlyMap<string, string>;
  sections?: ReadonlyMap<string, string>;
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

let slideDeckAdapter: SlideDeckBackupAdapter | null = null;
let wordDocAdapter: WordDocBackupAdapter | null = null;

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
