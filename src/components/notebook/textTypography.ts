import type { TextObject } from './engine/drawingTypes.ts';
import type { NotebookEngine } from './engine/NotebookEngine';
import type { Editor } from '@tiptap/react';

export const DEFAULT_TEXT_FONT = 'Inter, sans-serif';
export const DEFAULT_TEXT_LINE_HEIGHT = 1.3;
export const DEFAULT_TEXT_PARAGRAPH_SPACING = 0.25;
export const TEXT_LINE_HEIGHT_PRESETS = [1.0, 1.15, 1.3, 1.5, 1.8] as const;

export function clampTextLineHeight(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_TEXT_LINE_HEIGHT;
  return Math.round(Math.min(3.0, Math.max(0.9, value)) * 100) / 100;
}

export function clampTextParagraphSpacing(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_TEXT_PARAGRAPH_SPACING;
  return Math.round(Math.min(2.0, Math.max(0, value)) * 100) / 100;
}

/** Preserve every other mark (especially size) while changing the document face. */
export function withTextFont(content: any, fontFamily: string): any {
  if (!content || typeof content !== 'object') return content;
  const next = { ...content };
  if (content.type === 'text') {
    const marks = (content.marks ?? []).map((mark: any) => ({ ...mark, attrs: { ...mark.attrs } }));
    const style = marks.find((mark: any) => mark.type === 'textStyle');
    if (style) style.attrs.fontFamily = fontFamily;
    else marks.push({ type: 'textStyle', attrs: { fontFamily } });
    next.marks = marks;
  }
  if (Array.isArray(content.content)) next.content = content.content.map((child: any) => withTextFont(child, fontFamily));
  return next;
}

export function isHandwritingTextObject(object: TextObject): boolean {
  return object.metadata?.generatedFrom === 'handwriting-recognition';
}

export function isOneNoteTextObject(object: TextObject): boolean {
  return object.metadata?.importedFrom === 'onenote';
}

function firstTextFont(content: any): string | undefined {
  if (!content || typeof content !== 'object') return undefined;
  const family = content.marks?.find((mark: any) => mark.type === 'textStyle')?.attrs?.fontFamily;
  if (typeof family === 'string') return family;
  for (const child of content.content ?? []) {
    const found = firstTextFont(child);
    if (found) return found;
  }
  return undefined;
}

export function textObjectStyle(object: TextObject): {
  fontFamily: string;
  fontSize?: number;
  lineHeight?: string;
  '--panvas-text-line-height': string;
  '--panvas-text-para-gap': string;
} {
  const lh = clampTextLineHeight(object.lineHeight ?? DEFAULT_TEXT_LINE_HEIGHT);
  const paraGap = clampTextParagraphSpacing(object.paragraphSpacing ?? DEFAULT_TEXT_PARAGRAPH_SPACING);
  const spacingVars = {
    '--panvas-text-line-height': String(lh),
    '--panvas-text-para-gap': `${paraGap}em`,
  };
  if (!isHandwritingTextObject(object)) {
    return {
      fontFamily: object.fontFamily || DEFAULT_TEXT_FONT,
      ...spacingVars,
    };
  }
  const fontSize = object.metadata?.handwritingFontSize;
  const lineHeight = object.metadata?.handwritingLineHeight;
  return {
    fontFamily: object.fontFamily || firstTextFont(object.content) || DEFAULT_TEXT_FONT,
    ...spacingVars,
    ...(Number.isFinite(fontSize) && fontSize > 0 ? { fontSize } : {}),
    ...(Number.isFinite(lineHeight) && lineHeight > 0 ? { lineHeight: `${lineHeight}px` } : {}),
  };
}

/** Update lineHeight / paragraphSpacing on targeted text objects with 1-step Undo/Redo. */
export function applyNotebookTextSpacing(
  engine: NotebookEngine,
  patch: { lineHeight?: number; paragraphSpacing?: number },
  editor?: Editor | null,
): void {
  const selected = new Set(engine.selection.getSelectedElements().filter(item => item.type === 'text').map(item => item.id));
  let targets = engine.texts.getTexts().filter(item => selected.has(item.id) && !item.metadata?.isVoiceNote && engine.texts.isEditable(item));
  if (!targets.length && editor && !editor.isDestroyed) {
    targets = engine.texts.getTexts().filter(item => engine.texts.getEditor(item.id) === editor && !item.metadata?.isVoiceNote);
  }
  if (!targets.length) return;
  const before = targets.map(object => ({
    id: object.id,
    lineHeight: object.lineHeight,
    paragraphSpacing: object.paragraphSpacing,
  }));
  const after = targets.map(object => ({
    id: object.id,
    lineHeight: patch.lineHeight !== undefined ? clampTextLineHeight(patch.lineHeight) : object.lineHeight,
    paragraphSpacing: patch.paragraphSpacing !== undefined ? clampTextParagraphSpacing(patch.paragraphSpacing) : object.paragraphSpacing,
  }));
  const apply = (values: typeof before) => {
    for (const value of values) {
      const object = engine.texts.getTexts().find(item => item.id === value.id);
      if (!object) continue;
      if (value.lineHeight === undefined) delete object.lineHeight;
      else object.lineHeight = value.lineHeight;
      if (value.paragraphSpacing === undefined) delete object.paragraphSpacing;
      else object.paragraphSpacing = value.paragraphSpacing;
      if (typeof document !== 'undefined') {
        document.dispatchEvent(new CustomEvent('panvas:text-style-changed', { detail: { id: object.id } }));
      }
    }
    engine.drawing.redraw();
    engine.input.notifyChange();
  };
  engine.history.push({ description: 'Change text spacing', execute: () => apply(after), undo: () => apply(before) });
}

/** Object selection changes the entire object; a live range changes only that range. */
export function applyNotebookTextFont(engine: NotebookEngine, font: string, editor?: Editor | null): void {
  const family = font || DEFAULT_TEXT_FONT;
  engine.texts.setDefaultFontFamily(family);
  const selected = new Set(engine.selection.getSelectedElements().filter(item => item.type === 'text').map(item => item.id));
  let targets = engine.texts.getTexts().filter(item => selected.has(item.id) && !item.metadata?.isVoiceNote && engine.texts.isEditable(item));
  if (!targets.length && editor?.isFocused && !editor.isDestroyed) {
    targets = engine.texts.getTexts().filter(item => engine.texts.getEditor(item.id) === editor && !item.metadata?.isVoiceNote);
  }
  if (!targets.length) { engine.input.notifyChange(); return; }
  const snapshots = targets.map(object => ({ id: object.id, fontFamily: object.fontFamily, content: structuredClone(object.content) }));
  const after = targets.map(object => ({ id: object.id, fontFamily: family, content: withTextFont(object.content, family) }));
  const apply = (values: typeof snapshots) => {
    for (const value of values) {
      const object = engine.texts.getTexts().find(item => item.id === value.id);
      if (!object) continue;
      object.fontFamily = value.fontFamily;
      object.content = structuredClone(value.content);
      const live = engine.texts.getEditor(value.id);
      if (live && !live.isDestroyed) { live.commands.setContent(object.content, false); live.commands.blur(); }
    }
    engine.input.notifyChange();
  };
  engine.history.push({ description: 'Change text font', execute: () => apply(after), undo: () => apply(snapshots) });
}
