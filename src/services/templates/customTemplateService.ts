import { useEffect, useState } from 'react';
import type { CustomPageTemplateId, CustomPageTemplateRecord } from '../../types/notebook.ts';
import { generateId } from '../../lib/utils/id.ts';

export type CustomTemplateInput = Omit<CustomPageTemplateRecord, 'id' | 'createdAt' | 'updatedAt'> & { id?: string; createdAt?: number };

const PATTERNS = new Set(['blank', 'ruled', 'grid', 'dotted', 'columns']);
const MARGINS = new Set(['No Margin', 'Narrow', 'Normal', 'Wide']);
const HEX = /^#[0-9a-f]{6}$/i;
const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;

const memory = new Map<string, CustomPageTemplateRecord>();
const listeners = new Set<() => void>();
let hydrated = false;
let hydration: Promise<void> | null = null;
let snapshot: CustomPageTemplateRecord[] = [];

const notify = () => {
  snapshot = [...memory.values()].sort((a, b) => b.updatedAt - a.updatedAt || a.name.localeCompare(b.name));
  for (const fn of listeners) fn();
};

export const isCustomTemplateId = (id: string): id is CustomPageTemplateId => typeof id === 'string' && id.startsWith('custom:') && id.length > 7;
export const extractCustomTemplateId = (id: string) => (id.startsWith('custom:') ? id.slice(7) : id);
export const toCustomTemplateId = (id: string): CustomPageTemplateId => `custom:${extractCustomTemplateId(id)}`;

const fail = (msg: string): never => { throw new Error(msg); };
const hexOr = (v: unknown, d: string) => (typeof v === 'string' && HEX.test(v) ? v : d);
const strOr = (v: unknown) => (typeof v === 'string' ? v.trim().slice(0, 60) || undefined : undefined);

export function validateCustomTemplateRecord(input: unknown): CustomPageTemplateRecord {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('Invalid template.');
  const r = input as Record<string, unknown>;
  const id = extractCustomTemplateId(String(r.id ?? '')).trim();
  if (!SAFE_ID.test(id)) fail('Invalid template id.');
  const name = typeof r.name === 'string' ? r.name.trim() : '';
  if (!name || name.length > 80) fail('Template name must be 1 to 80 characters.');
  const basePattern = r.basePattern as CustomPageTemplateRecord['basePattern'];
  if (!PATTERNS.has(basePattern)) fail('Invalid pattern.');
  const lineSpacing = Number(r.lineSpacing);
  if (!Number.isFinite(lineSpacing) || lineSpacing < 14 || lineSpacing > 48) fail('Spacing must be 14-48.');
  const columns = Number(r.columns);
  if (columns !== 1 && columns !== 2 && columns !== 3) fail('Columns must be 1, 2, or 3.');
  const margins = r.margins as CustomPageTemplateRecord['margins'];
  if (!MARGINS.has(margins)) fail('Invalid margins.');
  const now = Date.now(), hl = strOr(r.headerLeftPlaceholder), hr = strOr(r.headerRightPlaceholder);
  return {
    id, name, basePattern, lineSpacing: Math.round(lineSpacing), columns: columns as 1 | 2 | 3, margins,
    paperColor: hexOr(r.paperColor, '#ffffff'),
    ruleLineColor: hexOr(r.ruleLineColor, '#cbd5e1'),
    showHeaderBand: Boolean(r.showHeaderBand),
    ...(hl ? { headerLeftPlaceholder: hl } : {}),
    ...(hr ? { headerRightPlaceholder: hr } : {}),
    createdAt: typeof r.createdAt === 'number' && Number.isFinite(r.createdAt) ? r.createdAt : now,
    updatedAt: typeof r.updatedAt === 'number' && Number.isFinite(r.updatedAt) ? r.updatedAt : now,
  };
}

const getTable = async () => (typeof indexedDB === 'undefined' ? null : (await import('../../database/schema.ts')).db.customPageTemplates);

async function ensureHydrated() {
  if (hydrated) return;
  if (!hydration) {
    hydration = (async () => {
      try {
        const table = await getTable();
        if (table) {
          for (const row of await table.toArray()) {
            try { const v = validateCustomTemplateRecord(row); memory.set(v.id, v); } catch { /* skip */ }
          }
          notify();
        }
      } catch { /* no IDB */ } finally { hydrated = true; }
    })();
  }
  await hydration;
}

export const getCustomTemplateSync = (id: string) => memory.get(extractCustomTemplateId(id));
export const listCustomTemplatesSync = () => snapshot;

export function useCustomTemplates(): CustomPageTemplateRecord[] {
  const [list, setList] = useState(listCustomTemplatesSync);
  useEffect(() => {
    let on = true;
    const sync = () => { if (on) setList(snapshot); };
    listeners.add(sync);
    void ensureHydrated().then(sync);
    return () => { on = false; listeners.delete(sync); };
  }, []);
  return list;
}

export async function listCustomTemplates() { await ensureHydrated(); return snapshot; }
export async function getCustomTemplate(id: string) { await ensureHydrated(); return getCustomTemplateSync(id); }

export async function saveCustomTemplate(input: CustomTemplateInput) {
  await ensureHydrated();
  const now = Date.now(), existing = input.id ? getCustomTemplateSync(input.id) : undefined;
  const record = validateCustomTemplateRecord({
    ...input,
    id: input.id ? extractCustomTemplateId(input.id) : generateId('tpl'),
    createdAt: existing?.createdAt ?? input.createdAt ?? now,
    updatedAt: now,
  });
  const table = await getTable();
  if (table) await table.put(record);
  memory.set(record.id, record);
  notify();
  return record;
}

export async function renameCustomTemplate(id: string, name: string) {
  await ensureHydrated();
  return saveCustomTemplate({ ...(getCustomTemplateSync(id) ?? fail('Custom template not found.')), name });
}

export async function duplicateCustomTemplate(id: string) {
  await ensureHydrated();
  const existing = getCustomTemplateSync(id) ?? fail('Custom template not found.');
  const base = existing.name.replace(/\s+\(Copy(?:\s+\d+)?\)$/i, '').slice(0, 68);
  const names = new Set(snapshot.map(i => i.name.toLowerCase()));
  let name = `${base} (Copy)`;
  for (let n = 2; names.has(name.toLowerCase()); n++) name = `${base} (Copy ${n})`;
  return saveCustomTemplate({ ...existing, id: undefined, createdAt: undefined, name });
}

export async function deleteCustomTemplate(id: string) {
  await ensureHydrated();
  const key = extractCustomTemplateId(id), table = await getTable();
  if (table) await table.delete(key);
  memory.delete(key);
  notify();
}

export async function importCustomTemplates(records: readonly CustomPageTemplateRecord[]) {
  await ensureHydrated();
  const valid = records.flatMap(r => { try { return [validateCustomTemplateRecord(r)]; } catch { return []; } });
  if (!valid.length) return 0;
  const table = await getTable();
  if (table) await table.bulkPut(valid);
  for (const row of valid) memory.set(row.id, row);
  notify();
  return valid.length;
}

export function resetCustomTemplateMemoryCache() {
  memory.clear(); hydrated = false; hydration = null; notify();
}
