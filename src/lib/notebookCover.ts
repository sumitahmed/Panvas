import type { NotebookCover, NotebookCoverCategory, NotebookCoverTemplateId } from '../types/notebook.ts';

export type CoverTitlePlacement = 'top' | 'bottom';

export type CoreClassicMaterial =
  | 'linen-cloth'
  | 'saddle-leather'
  | 'midnight-buckram'
  | 'sage-cloth'
  | 'aubergine-cloth'
  | 'sand-cotton'
  | 'enclosed-graphite'
  | 'enclosed-terracotta'
  | 'kraft-band'
  | 'botanical-mist';

export interface NotebookCoverTemplate {
  id: NotebookCoverTemplateId;
  category: NotebookCoverCategory;
  name: string;
  background: string;
  startColor: string;
  endColor: string;
  spineBg: string;
  spineText: string;
  spineAccentBand: string;
  pageEdgeTone: string;
  ink: string;
  accent: string;
  titlePlacement: CoverTitlePlacement;
  titlePlateBg: string;
  titlePlateText: string;
  titleRuleColor: string;
  subtitleTag?: string;
  material?: CoreClassicMaterial;
  isPro?: boolean;
  packId?: string;
}

export interface CoverCategoryDescriptor {
  id: NotebookCoverCategory;
  label: string;
  isPro?: boolean;
}

export interface ExternalCoverPack {
  packId: string;
  categories: ReadonlyArray<CoverCategoryDescriptor>;
  templates: ReadonlyArray<NotebookCoverTemplate>;
  renderCover: (ctx: CanvasRenderingContext2D, template: NotebookCoverTemplate, width: number, height: number) => void;
}

export const CORE_COVER_CATEGORIES: ReadonlyArray<CoverCategoryDescriptor> = [
  { id: 'classic', label: 'Classic', isPro: false },
];

type ClassicRow = readonly [
  id: NotebookCoverTemplateId, name: string, startColor: string, endColor: string,
  spineBg: string, spineText: string, spineAccentBand: string,
  ink: string, accent: string, titlePlateBg: string, titlePlateText: string,
  subtitleTag: string, material: CoreClassicMaterial, titlePlacement?: CoverTitlePlacement,
];

const CLASSIC_ROWS: readonly ClassicRow[] = [
  ['linen', 'Warm Ecru Linen', '#ECE5D8', '#DDD3C0', '#CFC2AC', '#2A251F', '#9E8D76', '#2A251F', '#8B7963', '#F6F2E9', '#231F1A', 'NO. 01 · LINEN', 'linen-cloth'],
  ['leather', 'Saddle Leather', '#8B4E2F', '#5F311B', '#4A2514', '#F5E4CE', '#C99A63', '#F6E7D4', '#D9AE78', '#3D1E10', '#F7E9D7', 'SADDLE · BOUND', 'saddle-leather'],
  ['midnight', 'Deep Midnight Navy', '#212E42', '#131B29', '#0E1522', '#E7EEF7', '#7E9BC4', '#E9F0F8', '#8EAAD2', '#101826', '#EEF3FA', 'MIDNIGHT · CLOTH', 'midnight-buckram'],
  ['sage', 'Sage Cloth', '#8EA28C', '#6B806A', '#536753', '#F3F7F1', '#D8E3D2', '#F4F7F2', '#DCE6D6', '#F4F3EC', '#222C23', 'ARCHIVE · SAGE', 'sage-cloth'],
  ['plum', 'Aubergine Plum', '#5C3D63', '#3A2440', '#2C1A32', '#F3E7F7', '#C49FD0', '#F4E9F8', '#CCA7D8', '#2A1930', '#F5ECF8', 'FOLIO · PLUM', 'aubergine-cloth'],
  ['sand', 'Warm Sand', '#DDB88A', '#BE915E', '#9B6F41', '#FAF3E7', '#6C3D26', '#2D2116', '#7D4C2D', '#F8F2E6', '#2B2016', 'COTTON · SAND', 'sand-cotton'],
  ['stationery-enclosed-graphite', 'Enclosed Graphite', '#32363C', '#22252A', '#191B1F', '#ECEFF3', '#D9D3C7', '#ECEFF3', '#D9D3C7', '#F3EFE6', '#1E2126', 'EDITION · GRAPHITE', 'enclosed-graphite', 'top'],
  ['stationery-enclosed-terracotta', 'Enclosed Terracotta', '#BE5E3F', '#944128', '#7A331E', '#FAF0E8', '#F2E7DA', '#FAF0E8', '#F2E7DA', '#F7F2E8', '#2B1B15', 'TERRACOTTA · PRESS', 'enclosed-terracotta', 'top'],
  ['stationery-kraft-band', 'Warm Kraft Band', '#CCB08B', '#B4946C', '#94744F', '#231D16', '#292B2E', '#251F18', '#2D3035', '#24262A', '#F4EFE6', 'KRAFT · STUDIO', 'kraft-band'],
  ['stationery-botanical-mist', 'Botanical Mist', '#D5DFD8', '#BAC9BF', '#7C9285', '#F6FAF7', '#43584C', '#24322B', '#465D50', '#F5F7F4', '#1F2D26', 'HERBARIUM · MIST', 'botanical-mist'],
];

export const CORE_CLASSIC_COVERS: ReadonlyArray<NotebookCoverTemplate> = CLASSIC_ROWS.map(
  ([id, name, startColor, endColor, spineBg, spineText, spineAccentBand, ink, accent, titlePlateBg, titlePlateText, subtitleTag, material, titlePlacement = 'bottom']) => ({
    id, category: 'classic', name, background: `linear-gradient(155deg,${startColor} 0%,${endColor} 100%)`,
    startColor, endColor, spineBg, spineText, spineAccentBand, pageEdgeTone: '#F4F0E7', ink, accent,
    titlePlacement, titlePlateBg, titlePlateText,
    titleRuleColor: titlePlateBg.startsWith('#F') ? 'rgba(30,28,24,0.16)' : 'rgba(244,239,230,0.24)',
    subtitleTag, material,
  }),
);

const LEGACY_CLASSIC_ALIASES: Record<string, NotebookCoverTemplateId> = {
  'stationery-enclosed': 'stationery-enclosed-graphite',
  'stationery-layered': 'stationery-enclosed-terracotta',
  'stationery-bw-circles': 'stationery-kraft-band',
  'stationery-botanical': 'stationery-botanical-mist',
};

const externalPacks = new Map<string, ExternalCoverPack>();
const registryListeners = new Set<() => void>();
let registryRevision = 0;

function notifyCoverRegistry(): void {
  registryRevision += 1;
  for (const fn of [...registryListeners]) fn();
}

export const getCoverRegistryRevision = () => registryRevision;

export function subscribeCoverRegistry(listener: () => void): () => void {
  registryListeners.add(listener);
  return () => { registryListeners.delete(listener); };
}

export function registerExternalCoverPacks(packs: ReadonlyArray<ExternalCoverPack>): () => void {
  const ids: string[] = [];
  for (const p of packs) if (p?.packId) { externalPacks.set(p.packId, p); ids.push(p.packId); }
  if (ids.length) notifyCoverRegistry();
  return () => {
    let removed = false;
    for (const id of ids) if (externalPacks.delete(id)) removed = true;
    if (removed) notifyCoverRegistry();
  };
}

export const getRegisteredCoverPacks = (): ReadonlyArray<ExternalCoverPack> => [...externalPacks.values()];

export function renderExternalCover(ctx: CanvasRenderingContext2D, template: NotebookCoverTemplate, w: number, h: number): boolean {
  const direct = template.packId ? externalPacks.get(template.packId) : undefined;
  if (direct) { direct.renderCover(ctx, template, w, h); return true; }
  for (const p of externalPacks.values()) {
    if (p.templates.some(t => t.id === template.id)) { p.renderCover(ctx, template, w, h); return true; }
  }
  return false;
}

export function getAllNotebookCoverCategories(): ReadonlyArray<CoverCategoryDescriptor> {
  const seen = new Set<string>(CORE_COVER_CATEGORIES.map(c => c.id));
  const out: CoverCategoryDescriptor[] = [...CORE_COVER_CATEGORIES];
  for (const p of externalPacks.values()) {
    for (const c of p.categories) if (!seen.has(c.id)) { seen.add(c.id); out.push(c); }
  }
  return out;
}

export function getAllNotebookCoverTemplates(): ReadonlyArray<NotebookCoverTemplate> {
  const out: NotebookCoverTemplate[] = [...CORE_CLASSIC_COVERS];
  const seen = new Set<string>(out.map(t => t.id));
  for (const p of externalPacks.values()) {
    for (const t of p.templates) if (!seen.has(t.id)) { seen.add(t.id); out.push({ ...t, packId: t.packId ?? p.packId }); }
  }
  return out;
}

export const NOTEBOOK_COVER_CATEGORIES = CORE_COVER_CATEGORIES;
export const NOTEBOOK_COVER_TEMPLATES = CORE_CLASSIC_COVERS;

const CORE_TEMPLATE_BY_ID = new Map<string, NotebookCoverTemplate>(CORE_CLASSIC_COVERS.map(t => [t.id, t]));
export const DEFAULT_NOTEBOOK_COVER: NotebookCover = { kind: 'template', id: 'linen' };

export function findNotebookCoverTemplate(id: NotebookCoverTemplateId | string): NotebookCoverTemplate | null {
  const key = LEGACY_CLASSIC_ALIASES[id] ?? id;
  const core = CORE_TEMPLATE_BY_ID.get(key);
  if (core) return core;
  for (const p of externalPacks.values()) {
    const found = p.templates.find(t => t.id === key);
    if (found) return { ...found, packId: found.packId ?? p.packId };
  }
  return null;
}

export const getNotebookCoverTemplate = (id: NotebookCoverTemplateId | string): NotebookCoverTemplate =>
  findNotebookCoverTemplate(id) ?? CORE_CLASSIC_COVERS[0];

export function resolveNotebookCover(cover: NotebookCover | undefined) {
  if (cover?.kind === 'image') {
    let h = 2166136261;
    for (let i = 0; i < cover.dataUrl.length; i += 1) h = Math.imul(h ^ cover.dataUrl.charCodeAt(i), 16777619);
    return { kind: 'image' as const, identity: `image:${(h >>> 0).toString(16)}`, dataUrl: cover.dataUrl, position: cover.position ?? '50% 50%', accent: '#ffffff' };
  }
  const req = cover?.kind === 'template' ? cover.id : 'linen';
  const found = findNotebookCoverTemplate(req);
  const template = found ?? CORE_CLASSIC_COVERS[0];
  return { kind: 'template' as const, identity: `template:${found ? template.id : req}`, template, accent: template.accent, isFallback: !found && req !== 'linen' };
}

export const getNotebookCoverIdentity = (cover: NotebookCover | undefined) => resolveNotebookCover(cover).identity;
