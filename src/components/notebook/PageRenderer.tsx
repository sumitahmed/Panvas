// ============================================
// Panvas — Notebook Page Renderer
// ============================================

import React, { useEffect, useId, useState } from 'react';
import { Bookmark } from 'lucide-react';
import DOMPurify from 'dompurify';
import { EditorContent, useEditor, type Editor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Underline from '@tiptap/extension-underline';
import Highlight from '@tiptap/extension-highlight';
import { TextStyle } from '@tiptap/extension-text-style';
import Color from '@tiptap/extension-color';
import FontFamily from '@tiptap/extension-font-family';
import { FontSize } from './FontSizeExtension';
import Placeholder from '@tiptap/extension-placeholder';
import { Extension } from '@tiptap/core';
import type { PageProperties } from './engine/drawingTypes';
import type { NotebookEngine } from './engine/NotebookEngine';
import { editableTemplateFields, getTemplateDefinition, type EditableTemplateField } from './templates/TemplateRegistry.tsx';
import { getCustomTemplateSync, isCustomTemplateId, useCustomTemplates } from '@/services/templates/customTemplateService';
import { resolvePageTemplateRenderModel, resolveBasePageDimensions, resolvePageNoteSpace } from '@/lib/pageProperties';
import { useFullDarkView } from '@/hooks/useFullDarkView';
import { fullDarkSurfaceColor, fullDarkRuleLineColor } from '@/lib/fullDarkView';
import { useBookmarkStore } from '@/stores/bookmarkStore';
import '../../styles/bookshelf.css';

export { formatPageIndicator } from './pageIndicator';
export { editableTemplateFields };

export interface PageRendererProps {
  id: string;
  width: number;
  height: number;
  properties: PageProperties;
  className?: string;
  children?: React.ReactNode;
  pageNumberText?: string;
  editable?: boolean;
  onUpdateProperties?: (updates: Partial<PageProperties>) => void;
  renderWindow?: { top: number; height: number };
  logicalBase?: number;
  isBookmarked?: boolean;
  engine?: NotebookEngine;
  onFocusEditor?: (editor: Editor | null) => void;
}

interface TemplateFieldInputProps {
  field: EditableTemplateField;
  template: PageProperties['template'];
  scale: number;
  value: string;
  color: string;
  editable: boolean;
  onChange: (value: string) => void;
  engine?: NotebookEngine;
  onFocusEditor?: (editor: Editor | null) => void;
}

function sanitizeTemplateFieldHtml(value: string): string {
  if (!value) return '';
  if (typeof window === 'undefined' || !DOMPurify.isSupported) return value;
  return DOMPurify.sanitize(value, {
    ALLOWED_TAGS: ['p', 'br', 'strong', 'b', 'em', 'i', 'u', 's', 'del', 'mark', 'span'],
    ALLOWED_ATTR: ['style'],
  });
}

function fieldBoxStyle(field: EditableTemplateField, scale: number, color: string): React.CSSProperties {
  return {
    left: field.x * scale,
    top: field.y * scale,
    width: field.width * scale,
    height: 22 * scale,
    fontSize: (field.fontSize ?? 10) * scale,
    fontWeight: field.weight ?? 600,
    color,
    lineHeight: `${22 * scale}px`,
    textAlign: field.align ?? 'left',
  };
}

const fieldBorder = (plain?: boolean) => (plain ? 'border-b border-transparent' : 'border-b border-current');

function StaticTemplateField({
  field,
  template,
  scale,
  value,
  color,
  onActivate,
}: TemplateFieldInputProps & { onActivate?: () => void }) {
  const sanitized = value ? sanitizeTemplateFieldHtml(value) : '';
  return (
    <div
      key={`${template}-${field.key}`}
      aria-label={`${field.placeholder} template field`}
      onPointerDown={onActivate ? event => event.stopPropagation() : undefined}
      onClick={onActivate ? event => { event.stopPropagation(); onActivate(); } : undefined}
      className={`panvas-colored-content panvas-template-field-editor panvas-tpl-field ${fieldBorder(field.plain)} ${
        onActivate ? 'pointer-events-auto cursor-text hover:border-panvas-accent-blue/60' : 'pointer-events-none select-none'
      }`}
      style={fieldBoxStyle(field, scale, color)}
    >
      {sanitized ? <div className="ProseMirror h-full w-full" dangerouslySetInnerHTML={{ __html: sanitized }} /> : <span style={{ opacity: 0.6 }}>{field.placeholder}</span>}
    </div>
  );
}

function ClientTemplateField({ field, template, scale, value, color, editable, onChange, engine, onFocusEditor, autoFocus }: TemplateFieldInputProps & { autoFocus?: boolean }) {
  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: false,
        blockquote: false,
        codeBlock: false,
        bulletList: false,
        orderedList: false,
        listItem: false,
        horizontalRule: false,
        link: false,
        underline: false,
      }),
      Underline,
      Highlight.configure({ multicolor: true }),
      TextStyle,
      Color,
      FontFamily,
      FontSize,
      Placeholder.configure({
        placeholder: field.placeholder,
        emptyEditorClass: 'is-editor-empty',
        showOnlyWhenEditable: false,
      }),
      Extension.create({
        name: 'templateFieldEnterKey',
        addKeyboardShortcuts() {
          return {
            Enter: () => {
              this.editor.commands.blur();
              return true;
            },
          };
        },
      }),
    ],
    content: value || '',
    editable,
    shouldRerenderOnTransaction: true,
    onCreate: ({ editor: createdEditor }) => {
      if (autoFocus && editable) {
        queueMicrotask(() => {
          if (!createdEditor.isDestroyed) createdEditor.commands.focus('end');
        });
      }
    },
    onUpdate: ({ editor: updatedEditor }) => {
      const text = updatedEditor.getText().trim();
      const html = updatedEditor.getHTML();
      onChange(text === '' ? '' : html);
    },
    onFocus: ({ editor: focusedEditor }) => {
      if (engine && engine.tools.getState().mode !== 'text') {
        engine.tools.setMode('text');
      }
      onFocusEditor?.(focusedEditor);
    },
    onSelectionUpdate: ({ editor: currentEditor }) => {
      onFocusEditor?.(currentEditor);
    },
  });

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    editor.setEditable(editable, false);
  }, [editable, editor]);

  useEffect(() => {
    if (!editor || editor.isDestroyed || !engine) return;
    const registrationKey = `template-field-${field.key}`;
    engine.texts.registerEditor(registrationKey, editor);
    return () => {
      engine.texts.unregisterEditor(registrationKey);
    };
  }, [editor, engine, field.key]);

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    if (editor.isFocused) return;
    const currentHTML = editor.getHTML();
    const currentText = editor.getText().trim();
    const currentNormalized = currentText === '' ? '' : currentHTML;
    const incomingNormalized = (value || '').trim();
    if (incomingNormalized !== currentNormalized && incomingNormalized !== currentText) {
      editor.commands.setContent(value || '', { emitUpdate: false });
    }
  }, [value, editor]);

  return (
    <div
      key={`${template}-${field.key}`}
      aria-label={`${field.placeholder} template field`}
      onPointerDown={event => event.stopPropagation()}
      onClick={event => {
        event.stopPropagation();
        if (editable && editor && !editor.isFocused) editor.commands.focus();
      }}
      className={`panvas-colored-content panvas-template-field-editor panvas-tpl-field ${fieldBorder(field.plain)} focus-within:border-panvas-accent-blue`}
      style={fieldBoxStyle(field, scale, color)}
    >
      <EditorContent editor={editor} className="h-full w-full" />
    </div>
  );
}

function TemplateFieldInput(props: TemplateFieldInputProps) {
  const [activated, setActivated] = useState(false);
  if (typeof window === 'undefined' || !props.editable) {
    return <StaticTemplateField {...props} />;
  }
  if (!activated) {
    return <StaticTemplateField {...props} onActivate={() => setActivated(true)} />;
  }
  return <ClientTemplateField {...props} autoFocus />;
}

interface PageBackgroundProps {
  id: string;
  width: number;
  height: number;
  properties: PageProperties;
  pageNumberText?: string;
  editable: boolean;
  onUpdateProperties?: (updates: Partial<PageProperties>) => void;
  logicalBase: number;
  renderWindow?: { top: number; height: number };
  engine?: NotebookEngine;
  onFocusEditor?: (editor: Editor | null) => void;
  fullDarkView: boolean;
}

const propsEqual = <T extends Record<string, any>>(a: T, b: T, keys: (keyof T)[]) =>
  keys.every(k => a[k] === b[k]) && (a.renderWindow?.top === b.renderWindow?.top && a.renderWindow?.height === b.renderWindow?.height)
  && (a.properties === b.properties || JSON.stringify(a.properties) === JSON.stringify(b.properties));

function computeSheetMetrics(properties: PageProperties, height: number) {
  const baseHeight = resolveBasePageDimensions(properties).height;
  const notes = resolvePageNoteSpace(properties);
  const sheetHeight = baseHeight + notes.top + notes.bottom;
  const paged = properties.layoutMode === 'document' && properties.pageSize !== 'Infinite' && height > sheetHeight + 1;
  const stride = sheetHeight + 32;
  const sheetCount = paged ? Math.max(1, Math.round(((properties.layoutExtent ?? (height - notes.top - notes.bottom)) + notes.top + notes.bottom + 32) / stride)) : 1;
  return { sheetHeight, paged, stride, sheetCount };
}

const PageBackground = React.memo<PageBackgroundProps>(({
  id, width, height, properties, pageNumberText, editable, onUpdateProperties, logicalBase, renderWindow, engine, onFocusEditor, fullDarkView,
}) => {
  const templateResourceScope = useId();
  useCustomTemplates();
  const { template, margins } = properties;
  const customTemplate = isCustomTemplateId(template) ? getCustomTemplateSync(template) : undefined;
  const renderModel = resolvePageTemplateRenderModel(properties);
  const geometry = renderModel;
  const scale = width / geometry.width;
  const source = {
    left: geometry.source.left * scale,
    top: geometry.source.top * scale,
    width: geometry.source.width * scale,
    height: geometry.source.height * scale,
  };

  const marginInset = Math.round((margins === 'Normal' ? 64 : margins === 'Narrow' ? 32 : margins === 'Wide' ? 104 : 0) * scale);
  const effectiveLineColor = fullDarkView ? fullDarkRuleLineColor(renderModel.lineColor) : renderModel.lineColor;
  const templateDef = getTemplateDefinition(template, customTemplate);
  const { sheetHeight, paged, stride, sheetCount: count } = computeSheetMetrics(properties, height);

  let paperFrames: React.ReactNode = null;
  if (paged) {
    const first = Math.max(0, Math.floor(((renderWindow?.top ?? 0) + logicalBase) / stride) - 1);
    const last = Math.min(count - 1, Math.ceil(((renderWindow?.top ?? 0) + logicalBase + (renderWindow?.height ?? height)) / stride));
    paperFrames = Array.from({ length: Math.max(0, last - first + 1) }, (_, offset) => {
      const index = first + offset;
      const subPageText = count > 1 ? `${pageNumberText ? `${pageNumberText} (` : ''}Sheet ${index + 1}/${count}${pageNumberText ? ')' : ''}` : pageNumberText;
      return <div key={index} data-document-sheet={index + 1} className="absolute" style={{ top: index * stride - logicalBase, width, height: sheetHeight, contain: 'layout style' }}>
        <PageRenderer id={`${id}-sheet-${index + 1}`} width={width} height={sheetHeight} properties={{ ...properties, layoutMode: 'freeform', layoutExtent: undefined }} pageNumberText={subPageText} />
      </div>;
    });
  }

  return (
    <div key="paper-background" className="panvas-pr-layer">
      {paged ? paperFrames : <>
      <svg
        className="panvas-colored-content absolute inset-0 pointer-events-none select-none"
        width="100%"
        height={renderWindow?.height ?? height}
        viewBox={`0 0 ${geometry.width} ${renderWindow?.height ?? geometry.height}`}
        style={{ width: '100%', height: renderWindow?.height ?? '100%', top: renderWindow?.top ?? 0 }}
      >
        {templateDef.renderSVG(geometry.width, renderWindow?.height ?? geometry.height, effectiveLineColor, false, templateResourceScope)}
      </svg>

      {editableTemplateFields(template, geometry.source.width, geometry.source.height, customTemplate).map(field => (
        <TemplateFieldInput
          key={`${template}-${field.key}`}
          value={properties.templateFields?.[field.key] ?? ''}
          field={{ ...field, x: field.x + geometry.source.left, y: field.y + geometry.source.top }}
          template={template}
          scale={scale}
          color={effectiveLineColor}
          editable={editable && Boolean(onUpdateProperties)}
          onChange={value => onUpdateProperties?.({ templateFields: { ...(properties.templateFields ?? {}), [field.key]: value } })}
          engine={engine}
          onFocusEditor={onFocusEditor}
        />
      ))}

      {marginInset > 0 && (
        <div
          className="panvas-pr-mgn"
          style={{ left: source.left + marginInset, top: source.top + marginInset, width: Math.max(10, source.width - marginInset * 2), height: Math.max(10, source.height - marginInset * 2) }}
          aria-hidden="true"
        />
      )}

      {(geometry.noteSpace.top || geometry.noteSpace.right || geometry.noteSpace.bottom || geometry.noteSpace.left) > 0 && (
        <div aria-hidden="true" className="panvas-pr-ns" style={{ left: source.left, top: source.top, width: source.width, height: source.height }} />
      )}
      </>}
    </div>
  );
}, (p, n) => propsEqual(p, n, ['id', 'width', 'height', 'fullDarkView', 'editable', 'logicalBase', 'onUpdateProperties', 'engine', 'onFocusEditor', 'pageNumberText']));

const PageRendererComponent: React.FC<PageRendererProps> = ({ id, width, height, properties, className = '', children, pageNumberText, editable = false, onUpdateProperties, renderWindow, logicalBase = 0, isBookmarked: propIsBookmarked, engine, onFocusEditor }) => {
  const fullDarkView = useFullDarkView();
  const renderModel = resolvePageTemplateRenderModel(properties);
  const scale = width / renderModel.width;
  const source = {
    left: renderModel.source.left * scale,
    top: renderModel.source.top * scale,
    width: renderModel.source.width * scale,
    height: renderModel.source.height * scale,
  };

  const isContinuationSheet = id.includes('-sheet-') && !id.endsWith('-sheet-1');
  const baseId = id.includes('-sheet-') ? id.split('-sheet-')[0] : id;

  const isStoreBookmarked = useBookmarkStore(state => {
    if (propIsBookmarked !== undefined || isContinuationSheet) return false;
    return state.bookmarks.some(b => b.pageId === id || b.pageId === baseId || b.id.endsWith(`:${id}`) || b.id.endsWith(`:${baseId}`));
  });

  const isBookmarked = propIsBookmarked ?? isStoreBookmarked;
  const effectiveBgColor = fullDarkView ? fullDarkSurfaceColor(renderModel.paperColor) : renderModel.paperColor;
  const { paged, sheetCount } = computeSheetMetrics(properties, height);

  return (
    <div
      id={`page-${id}`}
      data-page-id={id}
      data-document-sheet-count={properties.layoutMode === 'document' ? sheetCount : undefined}
      className={`panvas-pr-page shadow-2xl ${className}`}
      style={{
        width,
        height,
        backgroundColor: paged ? 'transparent' : effectiveBgColor,
        contain: 'layout style',
        ...(!editable && !id.includes('-sheet-') && properties.pageSize !== 'Infinite' ? { contentVisibility: 'auto' as const, containIntrinsicSize: `${width}px ${height}px` } : {}),
      }}
    >
      <PageBackground
        id={id}
        width={width}
        height={height}
        properties={properties}
        pageNumberText={pageNumberText}
        editable={editable}
        onUpdateProperties={onUpdateProperties}
        logicalBase={logicalBase}
        renderWindow={renderWindow}
        engine={engine}
        onFocusEditor={onFocusEditor}
        fullDarkView={fullDarkView}
      />

      <div key="page-content" className="panvas-pr-layer">{children}</div>

      {isBookmarked && (
        <div data-testid="page-bookmark-marker" aria-label="Bookmarked page marker" className="panvas-pr-rib">
          <div className="panvas-pr-ribin">
            <div className="panvas-pr-tri drop-shadow-xs" />
            <Bookmark size={11} className="panvas-pr-bm" />
          </div>
        </div>
      )}

      {pageNumberText && !paged && properties.pageSize !== 'Infinite' && (
        <div className="panvas-pr-num whitespace-nowrap" style={{ left: Math.max(8, source.left + source.width - 132), top: source.top + source.height - 28, minWidth: 124 }}>
          {pageNumberText}
        </div>
      )}
    </div>
  );
};

export const PageRenderer = React.memo(PageRendererComponent, (p, n) =>
  propsEqual(p, n, ['id', 'width', 'height', 'className', 'pageNumberText', 'editable', 'logicalBase', 'children', 'onUpdateProperties', 'isBookmarked', 'engine', 'onFocusEditor']));
