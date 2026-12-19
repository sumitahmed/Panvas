// ============================================
// Panvas — Theme resolution helpers
// ============================================
// Single source of truth for appearance values shared by the pre-paint
// bootstrap and the UI store. Themes are applied as document classes, which
// is the repository-native mechanism (`.dark`, `.theme-ink`) that Tailwind's
// class-based dark mode and the CSS token blocks key off.
//
// OSS NOTE: User document colors (paper stationery, stroke inks, highlighters)
// are persisted content and must not be changed by application themes.

import { useSyncExternalStore } from 'react';

export type PanvasTheme = 'light' | 'ink' | 'dark';
export type ResolvedTheme = PanvasTheme;
export type PrintThemeMode = 'follow' | 'light' | 'dark' | 'ink';

export const PANVAS_THEMES: readonly PanvasTheme[] = ['light', 'ink', 'dark'];
export const PRINT_THEME_MODES: readonly PrintThemeMode[] = ['follow', 'light', 'dark', 'ink'];

export const THEME_STORAGE_KEY = 'panvas-theme';
export const FULL_DARK_VIEW_STORAGE_KEY = 'panvas-full-dark-view';
export const PRINT_THEME_MODE_STORAGE_KEY = 'panvas-print-theme-mode';
export const INK_PRESERVE_COLORS_STORAGE_KEY = 'panvas-ink-preserve-colors';

const customizationListeners = new Set<() => void>();
let lastAppliedTheme: PanvasTheme | null = null;

function notifyCustomizationListeners(): void {
  for (const listener of customizationListeners) listener();
}

function subscribeCustomization(listener: () => void): () => void {
  customizationListeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (
      event.key === PRINT_THEME_MODE_STORAGE_KEY
      || event.key === INK_PRESERVE_COLORS_STORAGE_KEY
      || event.key === THEME_STORAGE_KEY
    ) {
      syncCustomizationDom();
      listener();
    }
  };
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('storage', onStorage);
  }
  return () => {
    customizationListeners.delete(listener);
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('storage', onStorage);
    }
  };
}

function currentDocumentTheme(): PanvasTheme {
  if (lastAppliedTheme) return lastAppliedTheme;
  if (typeof document !== 'undefined' && typeof document.documentElement?.classList?.contains === 'function') {
    if (document.documentElement.classList.contains('theme-ink')) return 'ink';
    return document.documentElement.classList.contains('dark') ? 'dark' : 'light';
  }
  return readAndMigrateTheme();
}

export function isPrintThemeMode(value: unknown): value is PrintThemeMode {
  return typeof value === 'string' && (PRINT_THEME_MODES as readonly string[]).includes(value);
}

export function getPrintThemeMode(): PrintThemeMode {
  try {
    const stored = localStorage.getItem(PRINT_THEME_MODE_STORAGE_KEY);
    return isPrintThemeMode(stored) ? stored : 'follow';
  } catch {
    return 'follow';
  }
}

export function getInkPreserveOriginalColors(): boolean {
  try {
    return localStorage.getItem(INK_PRESERVE_COLORS_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

export function resolveEffectivePrintTheme(
  activeTheme: PanvasTheme = currentDocumentTheme(),
  mode: PrintThemeMode = getPrintThemeMode(),
): PanvasTheme {
  if (mode === 'light' || mode === 'dark' || mode === 'ink') return mode;
  return activeTheme;
}

export function applyInkPreserveColorsClass(theme: PanvasTheme, preserve: boolean): void {
  if (typeof document === 'undefined') return;
  const html = document.documentElement;
  html.classList.remove('panvas-ink-preserve-colors');
  if (theme === 'ink' && preserve) {
    html.classList.add('panvas-ink-preserve-colors');
  }
}

export function applyPrintThemeAttribute(effective: PanvasTheme): void {
  if (typeof document === 'undefined') return;
  const html = document.documentElement;
  if (typeof html.setAttribute === 'function') {
    html.setAttribute('data-print-theme', effective);
  }
}

function syncCustomizationDom(theme: PanvasTheme = currentDocumentTheme()): void {
  const preserve = getInkPreserveOriginalColors();
  const effective = resolveEffectivePrintTheme(theme, getPrintThemeMode());
  applyInkPreserveColorsClass(theme, preserve);
  applyPrintThemeAttribute(effective);
}

export function setPrintThemeMode(mode: PrintThemeMode): void {
  const normalized: PrintThemeMode = isPrintThemeMode(mode) ? mode : 'follow';
  try {
    localStorage.setItem(PRINT_THEME_MODE_STORAGE_KEY, normalized);
  } catch {
    /* Restricted storage still updates the active session DOM. */
  }
  applyPrintThemeAttribute(resolveEffectivePrintTheme(currentDocumentTheme(), normalized));
  notifyCustomizationListeners();
}

export function setInkPreserveOriginalColors(enabled: boolean): void {
  const normalized = Boolean(enabled);
  try {
    localStorage.setItem(INK_PRESERVE_COLORS_STORAGE_KEY, normalized ? 'true' : 'false');
  } catch {
    /* Restricted storage still updates the active session DOM. */
  }
  applyInkPreserveColorsClass(currentDocumentTheme(), normalized);
  notifyCustomizationListeners();
}

export function useThemeCustomization() {
  const printThemeMode = useSyncExternalStore(
    subscribeCustomization,
    getPrintThemeMode,
    () => 'follow' as PrintThemeMode,
  );
  const inkPreserveOriginalColors = useSyncExternalStore(
    subscribeCustomization,
    getInkPreserveOriginalColors,
    () => false,
  );
  return {
    printThemeMode,
    setPrintThemeMode,
    inkPreserveOriginalColors,
    setInkPreserveOriginalColors,
  };
}

export function readFullDarkView(): boolean {
  try { return localStorage.getItem(FULL_DARK_VIEW_STORAGE_KEY) === 'true'; }
  catch { return false; }
}

export function applyFullDarkViewClass(theme: PanvasTheme, enabled: boolean): void {
  if (typeof document === 'undefined') return;
  document.documentElement.classList.remove('full-dark-view');
  if (theme === 'dark' && enabled) document.documentElement.classList.add('full-dark-view');
}

export const THEME_CLASSES = ['dark', 'theme-ink'] as const;

const DARK_CLASS = 'dark';
const INK_CLASS = 'theme-ink';

export function isPanvasTheme(value: unknown): value is PanvasTheme {
  return typeof value === 'string' && (PANVAS_THEMES as readonly string[]).includes(value);
}

/** Accept the old E-Ink storage value only at the storage boundary. */
export function resolveTheme(theme: unknown): ResolvedTheme {
  if (isPanvasTheme(theme)) return theme;
  if (theme === 'eink') return 'ink';
  return 'dark';
}

export function themeClassesFor(resolved: ResolvedTheme): string[] {
  switch (resolved) {
    case 'dark': return [DARK_CLASS];
    case 'ink': return [INK_CLASS];
    default: return [];
  }
}

/** Replace the previous theme classes with the ones for `resolved`. */
export function applyThemeClasses(resolved: ResolvedTheme, fullDarkView = readFullDarkView()): void {
  lastAppliedTheme = resolved;
  if (typeof document === 'undefined') return;
  const html = document.documentElement;
  // Remove the retired E-Ink marker too, so an existing session is restored
  // to the original Ink palette immediately.
  html.classList.remove(...THEME_CLASSES, 'theme-eink');
  for (const className of themeClassesFor(resolved)) {
    html.classList.add(className);
  }
  applyFullDarkViewClass(resolved, fullDarkView);
  syncCustomizationDom(resolved);
}

/** Initialize theme classes, ink color preservation, and print theme attribute. */
export function initTheme(): PanvasTheme {
  const theme = readAndMigrateTheme();
  applyThemeClasses(theme);
  return theme;
}

/**
 * Resolve historical choices once and persist the canonical three-mode value.
 * Called by both pre-paint bootstrap and store creation to avoid a theme flash.
 */
export function readAndMigrateTheme(): PanvasTheme {
  let theme: PanvasTheme = 'dark';
  try {
    const stored = localStorage.getItem(THEME_STORAGE_KEY);
    theme = resolveTheme(stored);
    if (stored !== theme) localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch { /* Resolved session appearance also works with restricted storage. */ }
  return theme;
}
