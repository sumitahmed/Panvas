export const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;
export const MAX_NAME_LENGTH = 160;
export const NOTEBOOK_COVER_TEMPLATE_SLUG = /^[a-z0-9][a-z0-9_-]{0,63}$/;
export const CUSTOM_PAGE_TEMPLATE_ID = /^custom:[A-Za-z0-9_-]{1,128}$/;
export const FOLDER_ICONS = new Set(['folder', 'book', 'briefcase', 'archive']);

export function isValidNotebookCoverTemplateId(value: unknown): value is string {
  return typeof value === 'string' && NOTEBOOK_COVER_TEMPLATE_SLUG.test(value);
}

export function requireId(value: unknown, label: string): asserts value is string {
  if (typeof value !== 'string' || !SAFE_ID.test(value)) throw new Error(`Invalid ${label}.`);
}

export function requireOptionalId(value: unknown, label: string): void {
  if (value !== null && value !== undefined) requireId(value, label);
}

export function requireName(value: unknown, label: string): asserts value is string {
  if (
    typeof value !== 'string'
    || !value.trim()
    || value.length > MAX_NAME_LENGTH
    || /[\\/:*?"<>|\u0000-\u001F]/.test(value)
    || value === '.'
    || value === '..'
  ) {
    throw new Error(`Invalid ${label}.`);
  }
}

export function requirePlainObject(value: unknown, label: string): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) {
    throw new Error(`Invalid ${label}.`);
  }
}

export function requireNotebookCover(value: unknown): void {
  requirePlainObject(value, 'notebook cover');
  if (value.kind === 'template') {
    if (
      !isValidNotebookCoverTemplateId(value.id)
      || Object.keys(value).some(key => !['kind', 'id'].includes(key))
    ) {
      throw new Error('Invalid notebook cover template.');
    }
    return;
  }
  if (value.kind === 'image') {
    if (Object.keys(value).some(key => !['kind', 'dataUrl', 'position', 'spineColor', 'spineColorMode'].includes(key))) {
      throw new Error('Invalid notebook cover.');
    }
    if (
      typeof value.dataUrl !== 'string'
      || value.dataUrl.length > 5_000_000
      || !/^data:image\/(?:png|jpe?g|webp|gif);base64,[a-z0-9+/=]+$/i.test(value.dataUrl)
    ) {
      throw new Error('Invalid notebook cover image.');
    }
    if (value.position !== undefined && (typeof value.position !== 'string' || value.position.length > 80)) {
      throw new Error('Invalid notebook cover position.');
    }
    if (value.spineColor !== undefined && (typeof value.spineColor !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(value.spineColor))) {
      throw new Error('Invalid notebook cover spine color.');
    }
    if (value.spineColorMode !== undefined && value.spineColorMode !== 'auto' && value.spineColorMode !== 'manual') {
      throw new Error('Invalid notebook cover spine color mode.');
    }
    return;
  }
  throw new Error('Invalid notebook cover.');
}

export function isValidPageTemplate(value: unknown, builtinTemplates: ReadonlySet<string>): value is string {
  return typeof value === 'string' && (builtinTemplates.has(value) || CUSTOM_PAGE_TEMPLATE_ID.test(value));
}

export const DEFAULT_PAGE_PROPERTY_FIELDS = new Set([
  'paperColor',
  'template',
  'ruleLineColor',
  'orientation',
  'pageSize',
  'margins',
  'templateFields',
  'extraHeight',
  'extraTop',
  'extraRight',
  'extraBottom',
  'extraLeft',
  'layoutMode',
  'layoutExtent',
  'infiniteWidth',
]);

export function requirePagePropertyPatch(
  value: unknown,
  label: string,
  builtinTemplates: ReadonlySet<string>,
  allowed: ReadonlySet<string> = DEFAULT_PAGE_PROPERTY_FIELDS,
): void {
  requirePlainObject(value, label);
  if (Object.keys(value).some(key => !allowed.has(key))) throw new Error(`Invalid ${label}.`);
  for (const [key, entry] of Object.entries(value)) {
    if ((key === 'paperColor' || key === 'ruleLineColor') && (typeof entry !== 'string' || !/^#[0-9a-f]{6,8}$/i.test(entry))) {
      throw new Error(`Invalid ${key}.`);
    }
    if (key === 'template' && !isValidPageTemplate(entry, builtinTemplates)) {
      throw new Error('Invalid template.');
    }
    if (key === 'orientation' && entry !== 'portrait' && entry !== 'landscape') throw new Error('Invalid orientation.');
    if (key === 'pageSize' && !['A3', 'A4', 'A5', 'Letter', 'Custom', 'Infinite'].includes(String(entry))) {
      throw new Error('Invalid page size.');
    }
    if (key === 'layoutMode' && entry !== 'freeform' && entry !== 'document') throw new Error('Invalid writing layout.');
    if (key === 'layoutExtent' && (typeof entry !== 'number' || !Number.isFinite(entry) || entry < 0)) {
      throw new Error('Invalid layout extent.');
    }
    if (key === 'infiniteWidth' && (typeof entry !== 'number' || !Number.isFinite(entry) || entry <= 0)) {
      throw new Error('Invalid Infinite width.');
    }
    if (key === 'margins' && !['No Margin', 'Normal', 'Narrow', 'Wide'].includes(String(entry))) {
      throw new Error('Invalid margins.');
    }
    if (
      ['extraHeight', 'extraTop', 'extraRight', 'extraBottom', 'extraLeft'].includes(key)
      && (typeof entry !== 'number' || !Number.isFinite(entry) || entry < 0 || entry > 6000)
    ) {
      throw new Error(`Invalid ${key}.`);
    }
    if (key === 'templateFields') {
      requirePlainObject(entry, 'template fields');
      if (
        Object.keys(entry).length > 100
        || Object.entries(entry).some(([field, fieldValue]) => field.length > 100 || typeof fieldValue !== 'string' || fieldValue.length > 10_000)
      ) {
        throw new Error('Invalid template fields.');
      }
    }
  }
}
