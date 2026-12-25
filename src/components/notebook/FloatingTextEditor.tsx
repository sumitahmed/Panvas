import { StaticTextPreview } from './StaticTextPreview';
import { stickyPaperStyle } from './stickyNotes';
import { isHandwritingTextObject, isOneNoteTextObject, textObjectStyle } from './textTypography';
import React, { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import { EditorContent, useEditor, type Editor } from '@tiptap/react';
import { preloadObjectFontStylesheets } from './textFonts';
import { Extension } from '@tiptap/core';
import { Plugin } from '@tiptap/pm/state';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import Placeholder from '@tiptap/extension-placeholder';
import { GripHorizontal, Palette, RotateCw, Shapes, X } from 'lucide-react';
import { SlashMenuExtension } from './SlashMenuExtension';
import slashSuggestion from './slashSuggestion';
import { notebookTipTapExtensions, getNotebookSchema } from './tiptapExtensions';
import { unsupportedNotebookContent, unsupportedContentFallback, usesDocumentationNodes, notebookContentSchemaVersion, NOTEBOOK_RICH_TEXT_SCHEMA_VERSION } from './notebookContentCompatibility';
import type { TextObject } from './engine/drawingTypes';
import type { NotebookEngine } from './engine/NotebookEngine';
import type { PdfPageRotation } from '@/types/notebook';
import { sourceRectToVisual, visualDeltaToSource, type PdfPageDimensions } from './engine/pdfCoordinates.ts';
import {
  getStickyNoteColor,
  getStickyNoteOpacity,
  getStickyNoteShape,
  getShapeBorderRadius,
  hexToRgba,
  isStickyNote,
  isLegacyStickyPlaceholderContent,
  STICKY_NOTE_COLORS,
  STICKY_NOTE_SHAPES,
  type StickyNoteShape,
} from './stickyNotes';
import { gate0Profiler } from '@/dev/gate0Profiler';
import { useFullDarkView } from '@/hooks/useFullDarkView';
import { colorLuminance, fullDarkSurfaceColor } from '@/lib/fullDarkView';
import { useDocumentTextPresentation } from './useDocumentTextPresentation';
import { notebookDocumentViewContent } from './notebookDocumentView';
import { OverlayManager } from '@/components/ui/OverlayManager';
import { STICKY_NOTE_RESIZE_MIN, stickyShapeBounds } from './stickyNotes';
import { documentLayoutHistoryExtension } from './documentLayoutTransition';
import { markTextTypingActivity } from '@/services/cloudsync/drawingActivity';
import { safeReleasePointerCapture, safeSetPointerCapture } from './engine/InputManager';

const STICKY_PALETTE_COLORS = STICKY_NOTE_COLORS.filter((color, index, colors) =>
  colors.findIndex(item => item.value === color.value) === index);

interface FloatingTextEditorProps {
  object: TextObject;
  engine: NotebookEngine;
  scale: number;
  toolMode: string;
  onFocus: (editor: Editor) => void;
  onBlur: () => void;
  onEditMathObject?: (object: TextObject) => void;
  zIndex?: number;
  pageOffset?: { x: number; y: number };
  paperColor?: string;
  /** Optional PDF placement contract. Text coordinates remain source-page coordinates. */
  pdfPlacement?: {
    rotation: PdfPageRotation;
    sourceDimensions: PdfPageDimensions;
    sourceOffset?: { x: number; y: number };
  };
}

function textHistoryVisualSignature(object: TextObject, fallbackHeight: number): string {
  return [
    object.x, object.y, object.width, object.height || fallbackHeight, object.rotation ?? 0,
    getStickyNoteColor(object), getStickyNoteOpacity(object), getStickyNoteShape(object),
  ].join('|');
}

// Only a blank paragraph box is disposable. Structural content conveys intent
// even when it has no text (a divider, empty table, checklist or code block).
function hasMeaningfulContent(node: ProseMirrorNode): boolean {
  if (node.isText) return Boolean(node.text?.trim());
  if (!['doc', 'paragraph', 'hardBreak'].includes(node.type.name)) return true;
  let meaningful = false;
  node.forEach(child => { meaningful ||= hasMeaningfulContent(child); });
  return meaningful;
}

// An older schema may omit stored nodes from its live document. Blur must not
// discard their original payload merely because the editor renders blank.
function hasMeaningfulStoredContent(value: unknown): boolean {
  if (typeof value === 'string') return Boolean(value.trim());
  if (!value || typeof value !== 'object') return false;
  const node = value as { type?: unknown; text?: unknown; content?: unknown };
  if (node.type === 'text') return typeof node.text === 'string' && Boolean(node.text.trim());
  if (typeof node.type === 'string' && !['doc', 'paragraph', 'hardBreak'].includes(node.type)) return true;
  return Array.isArray(node.content) && node.content.some(hasMeaningfulStoredContent);
}

const FloatingTextEditorComponent: React.FC<FloatingTextEditorProps> = ({
  object,
  engine,
  scale,
  toolMode,
  onFocus,
  onBlur,
  onEditMathObject,
  pdfPlacement,
  zIndex,
  pageOffset,
  paperColor,
}) => {
  gate0Profiler.resource('reactRenders.FloatingTextEditor', 1);
  useEffect(() => {
    gate0Profiler.resource('tipTapEditors', 1);
    return () => gate0Profiler.resource('tipTapEditors', -1);
  }, []);
  const selectedElements = engine.selection.getSelectedElements();
  const isSelected = selectedElements.some(el => el.id === object.id);
  const stickyNote = isStickyNote(object);
  const isMathObject = object.metadata?.generatedFrom === 'handwriting-math'
    || (Array.isArray(object.content?.content) && object.content.content.length === 1 && object.content.content[0]?.type === 'blockMath');
  const handwritingText = isHandwritingTextObject(object) && !stickyNote;
  const oneNoteText = isOneNoteTextObject(object) && !stickyNote;
  const [stickyStylePanel, setStickyStylePanel] = useState<'color' | 'shape' | null>(null);
  const minBoxWidth = stickyNote ? STICKY_NOTE_RESIZE_MIN : (isMathObject ? 88 : 160);
  const textWidth = Math.max(minBoxWidth, object.width ?? 0);
  const textMinHeight = stickyNote ? STICKY_NOTE_RESIZE_MIN : (isMathObject ? 44 : 72);
  const containerRef = useRef<HTMLDivElement>(null);
  const fullDarkView = useFullDarkView();
  const paperIsDark = !stickyNote && colorLuminance(fullDarkView ? fullDarkSurfaceColor(paperColor || '#ffffff') : (paperColor || '#ffffff')) < 0.35;
  const surfaceRef = useRef<HTMLDivElement>(null);
  const stickyControlsRef = useRef<HTMLDivElement>(null);
  const gestureCleanup = useRef<(() => void) | null>(null);
  useEffect(() => () => gestureCleanup.current?.(), []);
  const emptyBlurGeneration = useRef(0);
  useEffect(() => () => { emptyBlurGeneration.current += 1; }, []);

  const [pos, setPos] = useState<{ x: number; y: number }>({ x: object.x, y: object.y });
  const [size, setSize] = useState<{ width: number; height: number }>({
    width: textWidth,
    height: object.height || textMinHeight,
  });

  // Sync state if object props change externally
  useEffect(() => {
    setPos({ x: object.x, y: object.y });
  }, [object.x, object.y]);

  useEffect(() => {
    setSize({
      width: Math.max(minBoxWidth, object.width ?? 0),
      height: object.height || textMinHeight,
    });
  }, [object.width, object.height, minBoxWidth, textMinHeight]);

  const authoredContent = useRef<unknown>(null);
  const prepared = useMemo(() => authoredContent.current === object.content
    ? { unsupported: [], content: object.content }
    : { unsupported: unsupportedNotebookContent(object.content, getNotebookSchema()), content: notebookDocumentViewContent(object.content) }, [object.content]);
  const unsupported = prepared.unsupported;
  const protectedContent = unsupported.length > 0 || Number(object.metadata?.richTextSchemaVersion ?? 1) > NOTEBOOK_RICH_TEXT_SCHEMA_VERSION;
  const protectedContentRef = useRef(protectedContent);
  protectedContentRef.current = protectedContent;
  const editor = useEditor({
    extensions: [
      documentLayoutHistoryExtension(engine),
      ...notebookTipTapExtensions,
      Extension.create({
        name: 'notebookContentProtection',
        addProseMirrorPlugins() {
          return [new Plugin({ filterTransaction: transaction => !protectedContentRef.current || !transaction.docChanged })];
        },
      }),
      Placeholder.configure({
        placeholder: stickyNote ? 'Take a note...' : 'Type something...',
        emptyEditorClass: 'is-editor-empty',
        showOnlyWhenEditable: false,
      }),
      SlashMenuExtension.configure({ suggestion: slashSuggestion }),
    ],
    content: protectedContent ? unsupportedContentFallback(object.content, unsupported.length ? unsupported : ['newer schema']) : stickyNote && isLegacyStickyPlaceholderContent(object.content)
      ? { type: 'doc', content: [{ type: 'paragraph', content: [] }] }
      : prepared.content,
    editable: !protectedContent,
    shouldRerenderOnTransaction: false,
    onUpdate: ({ editor }) => {
      if (protectedContent) return;
      markTextTypingActivity();
      const json = editor.getJSON();
      authoredContent.current = json;
      object.content = json;
      const requiredVersion = notebookContentSchemaVersion(json);
      if (requiredVersion === 3 || usesDocumentationNodes(json)) object.metadata = { ...object.metadata, richTextSchemaVersion: requiredVersion };
      engine.texts.updateTextContent(object.id, json);
      engine.input.notifyChange('document-text');
    },
    onFocus: ({ editor: currentEditor }) => {
      emptyBlurGeneration.current += 1;
      engine.texts.setActiveTextId(object.id);
      onFocus(currentEditor);
    },
    onSelectionUpdate: ({ editor: currentEditor }) => {
      engine.texts.setActiveTextId(object.id);
      onFocus(currentEditor);
    },
    onBlur: ({ editor: currentEditor }) => {
      onBlur();
      const generation = ++emptyBlurGeneration.current;
      const pageId = engine.getDrawingOwnership().pageId;
      if (!protectedContent && !stickyNote && !hasMeaningfulContent(currentEditor.state.doc) && !hasMeaningfulStoredContent(object.content)) {
        // Tiptap schedules focus on the next frame. Let it settle before cleanup.
        requestAnimationFrame(() => setTimeout(() => {
          if (generation !== emptyBlurGeneration.current || currentEditor.isDestroyed || currentEditor.isFocused
            || engine.getDrawingOwnership().pageId !== pageId || !engine.texts.isEditable(object)
            || engine.texts.getTexts().find(text => text.id === object.id) !== object
            || hasMeaningfulContent(currentEditor.state.doc) || hasMeaningfulStoredContent(object.content)) return;
          const index = engine.texts.getTexts().indexOf(object);
          const snapshot = structuredClone(object);
          engine.history.push({
            description: 'Remove empty text box',
            execute: () => {
              const selected = engine.selection.getSelectedElements();
              engine.texts.removeText(object.id);
              if (selected.some(element => element.id === object.id)) {
                const remaining = selected.filter(element => element.id !== object.id);
                engine.selection.clearSelection();
                remaining.forEach(element => engine.selection.select(element.id, element.type, true));
              }
              engine.input.notifyChange();
            },
            undo: () => {
              const texts = [...engine.texts.getTexts()];
              texts.splice(index, 0, structuredClone(snapshot));
              engine.texts.setTexts(texts);
              engine.input.notifyChange();
            },
          });
        }, 0));
      }
    },
  });

  useDocumentTextPresentation(containerRef, (fullDarkView || paperIsDark) && Boolean(editor), object.content);
  useEffect(() => {
    preloadObjectFontStylesheets(object.fontFamily, object.content);
  }, [object.fontFamily, object.content]);

  useEffect(() => {
    if (editor) {
      engine.texts.registerEditor(object.id, editor);
      return () => {
        engine.texts.unregisterEditor(object.id);
      };
    }
  }, [editor, engine, object.id]);

  // Listen for the custom event to focus this editor
  useEffect(() => {
    const handleFocus = (e: CustomEvent<{ id?: string }>) => {
      if (e.detail?.id === object.id && editor) {
        editor.commands.focus('end');
      }
    };
    document.addEventListener('panvas:focus-text' as any, handleFocus as any);
    return () => document.removeEventListener('panvas:focus-text' as any, handleFocus as any);
  }, [object.id, editor]);

  // Sync actual content height back to the engine so selection engine draws correct bounds
  const snuggedMathKeyRef = useRef<string | null>(null);
  useEffect(() => {
    const el = containerRef.current;
    // Sticky bounds belong to the resize gesture, not the paragraph's intrinsic height.
    if (!el || stickyNote) return;
    const syncBounds = (measuredHeight: number) => {
      let nextWidth = size.width;
      const mathKey = isMathObject ? String(object.metadata?.latex ?? JSON.stringify(object.content)) : null;
      if (mathKey && snuggedMathKeyRef.current !== mathKey) {
        const katexEl = el.querySelector('.tiptap-mathematics-render .katex') as HTMLElement | null;
        if (katexEl) {
          const rectWidth = katexEl.getBoundingClientRect().width;
          const totalScale = (surfaceRef.current?.getBoundingClientRect().width ?? size.width * scale) / Math.max(1, size.width);
          const formulaWidth = Math.max(katexEl.scrollWidth, totalScale > 0.05 ? rectWidth / totalScale : katexEl.scrollWidth);
          if (formulaWidth > 10) {
            snuggedMathKeyRef.current = mathKey;
            const snugWidth = Math.max(88, Math.ceil(formulaWidth + 28));
            if (Math.abs(snugWidth - size.width) >= 10) {
              const nextX = Math.max(0, Math.round(object.x + (size.width - snugWidth) / 2));
              nextWidth = snugWidth;
              object.x = nextX;
              object.width = snugWidth;
              setPos({ x: nextX, y: object.y });
            }
          }
        }
      }
      const nextHeight = Math.max(textMinHeight, Math.ceil(measuredHeight));
      if (Math.abs((object.height ?? 0) - nextHeight) < 1 && nextWidth === size.width) return;
      object.height = nextHeight;
      engine.texts.updateTextPositionAndBounds(object.id, object.x, object.y, nextWidth, nextHeight);
      if (engine.selection.getSelectedElements().some(element => element.id === object.id)) {
        engine.drawing.scheduleRedraw();
      }
      setSize(prev => (prev.width === nextWidth && prev.height === nextHeight ? prev : { width: nextWidth, height: nextHeight }));
    };
    let rafId: number | null = null;
    let pendingHeight: number | null = null;
    const observer = new ResizeObserver((entries) => {
      if (!entries[0]) return;
      pendingHeight = entries[0].contentRect.height;
      if (rafId !== null) return;
      rafId = requestAnimationFrame(() => {
        rafId = null;
        if (pendingHeight !== null) {
          syncBounds(pendingHeight);
        }
      });
    });
    observer.observe(el);
    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      observer.disconnect();
    };
  }, [engine, object, object.height, object.id, object.metadata?.latex, object.content, object.x, object.y, textMinHeight, size.width, stickyNote, isMathObject, scale]);

  const isHandTool = toolMode === 'hand';
  const isTextTool = toolMode === 'text';

  // Editing is owned by Text mode. Blur synchronously with the rendered tool state so a
  // TipTap editor cannot keep consuming input after Select, Hand, or another tool is chosen.
  // This MUST stay above the `if (!editor) return null` guard further down. It previously
  // sat below it, making it a conditional hook: any render where `editor` was null changed
  // the hook count and React threw "Rendered fewer hooks than during the previous render",
  // tearing down the page subtree. StrictMode and HMR both re-init the editor and arm it.
  // Blur when not in text mode
  useEffect(() => {
    // Tool/ownership changes alter interaction, not document content. TipTap's
    // default update notification would otherwise save every newly mounted page.
    editor?.setEditable(!protectedContent && isTextTool && engine.texts.isEditable(object), false);
    if (!isTextTool && editor && editor.isFocused) {
      editor.commands.blur();
    }
  }, [isTextTool, editor, engine, object, protectedContent]);

  // A newly-created editor is mounted after InputManager's pointer event has completed, so a
  // one-shot document event dispatched during creation can be missed. Selection plus Text
  // mode is durable state; focus from that state after the editor exists.
  useEffect(() => {
    if (!editor || !isTextTool || !isSelected || editor.isFocused) return;
    const frame = requestAnimationFrame(() => {
      if (!editor.isDestroyed) {
        editor.commands.focus('end');
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [editor, isTextTool, isSelected]);

  // Drag & Move Handler
  const handleDragStart = (e: React.PointerEvent) => {
    if (e.button !== 0 || !engine.texts.isEditable(object) || isHandTool) return;
    e.stopPropagation();
    e.preventDefault();

    if (toolMode === 'select' && (e.shiftKey || (isSelected && selectedElements.length > 1))) {
      engine.input.routeOverlayPointerDown(e.nativeEvent);
      return;
    }

    const target = e.currentTarget as HTMLElement;
    safeSetPointerCapture(target, e.pointerId);

    engine.selection.select(object.id, 'text');

    const startClientX = e.clientX;
    const startClientY = e.clientY;
    const startX = object.x;
    const startY = object.y;
    const gestureScale = (surfaceRef.current?.getBoundingClientRect().width ?? size.width * scale) / (pdfPlacement ? sourceRectToVisual({ x: 0, y: 0, width: size.width, height: size.height }, pdfPlacement.sourceDimensions, pdfPlacement.rotation).width : size.width);

    const onPointerMove = (moveEv: PointerEvent) => {
      const visualDelta = {
        x: (moveEv.clientX - startClientX) / gestureScale,
        y: (moveEv.clientY - startClientY) / gestureScale,
      };
      const { x: dx, y: dy } = pdfPlacement
        ? visualDeltaToSource(visualDelta, pdfPlacement.rotation)
        : visualDelta;

      const newX = startX + dx;
      const newY = startY + dy;

      object.x = newX;
      object.y = newY;
      engine.texts.updateTextPositionAndBounds(object.id, newX, newY, object.width ?? size.width, object.height ?? size.height);
      engine.drawing.redraw();
      setPos({ x: newX, y: newY });
    };

    const onPointerUp = () => {
      safeReleasePointerCapture(target, e.pointerId);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);

      const finalX = object.x;
      const finalY = object.y;

      if (Math.abs(finalX - startX) > 1 || Math.abs(finalY - startY) > 1) {
        engine.history.pushExecuted({
          description: stickyNote ? 'Move sticky note' : 'Move text box',
          execute: () => {
            object.x = finalX;
            object.y = finalY;
            engine.texts.updateTextPositionAndBounds(object.id, finalX, finalY, object.width ?? size.width, object.height ?? size.height);
            engine.drawing.redraw();
            setPos({ x: finalX, y: finalY });
          },
          undo: () => {
            object.x = startX;
            object.y = startY;
            engine.texts.updateTextPositionAndBounds(object.id, startX, startY, object.width ?? size.width, object.height ?? size.height);
            engine.drawing.redraw();
            setPos({ x: startX, y: startY });
          },
        });
        engine.input.notifyChange();
      }
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
    gestureCleanup.current = () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
    };
  };

  // 8-Handle DOM Resize Handler
  const handleResizeStart = (handle: 'tl' | 'tc' | 'tr' | 'ml' | 'mr' | 'bl' | 'bc' | 'br', e: React.PointerEvent) => {
    if (e.button !== 0 || !engine.texts.isEditable(object) || isHandTool) return;
    e.stopPropagation();
    e.preventDefault();
    const target = e.currentTarget as HTMLElement;
    safeSetPointerCapture(target, e.pointerId);
    object.metadata = { ...(object.metadata ?? {}), userResized: true };

    const startClientX = e.clientX;
    const startClientY = e.clientY;
    const startX = object.x;
    const startY = object.y;
    const startW = size.width;
    const startH = size.height;
    const gestureScale = (surfaceRef.current?.getBoundingClientRect().width ?? size.width * scale) / (pdfPlacement ? sourceRectToVisual({ x: 0, y: 0, width: size.width, height: size.height }, pdfPlacement.sourceDimensions, pdfPlacement.rotation).width : size.width);
    const minW = stickyNote ? STICKY_NOTE_RESIZE_MIN : 100;
    const minH = textMinHeight;

    const onPointerMove = (moveEv: PointerEvent) => {
      const visualDelta = {
        x: (moveEv.clientX - startClientX) / gestureScale,
        y: (moveEv.clientY - startClientY) / gestureScale,
      };
      const sourceDelta = pdfPlacement
        ? visualDeltaToSource(visualDelta, pdfPlacement.rotation)
        : visualDelta;
      const objectAngle = -((object.rotation ?? 0) * Math.PI / 180);
      const dx = sourceDelta.x * Math.cos(objectAngle) - sourceDelta.y * Math.sin(objectAngle);
      const dy = sourceDelta.x * Math.sin(objectAngle) + sourceDelta.y * Math.cos(objectAngle);

      let newW = startW;
      let newH = startH;
      let newX = startX;
      let newY = startY;

      switch (handle) {
        case 'mr':
          newW = Math.max(minW, startW + dx);
          break;
        case 'ml':
          newW = Math.max(minW, startW - dx);
          newX = startX + (startW - newW);
          break;
        case 'bc':
          newH = Math.max(minH, startH + dy);
          break;
        case 'tc':
          newH = Math.max(minH, startH - dy);
          newY = startY + (startH - newH);
          break;
        case 'br':
          newW = Math.max(minW, startW + dx);
          newH = Math.max(minH, startH + dy);
          break;
        case 'bl':
          newW = Math.max(minW, startW - dx);
          newH = Math.max(minH, startH + dy);
          newX = startX + (startW - newW);
          break;
        case 'tr':
          newW = Math.max(minW, startW + dx);
          newH = Math.max(minH, startH - dy);
          newY = startY + (startH - newH);
          break;
        case 'tl':
          newW = Math.max(minW, startW - dx);
          newH = Math.max(minH, startH - dy);
          newX = startX + (startW - newW);
          newY = startY + (startH - newH);
          break;
      }

      if (stickyNote && ['square', 'circle'].includes(getStickyNoteShape(object))) {
        const edge = Math.abs(newW - startW) >= Math.abs(newH - startH) ? newW : newH;
        newW = newH = Math.max(STICKY_NOTE_RESIZE_MIN, edge);
        newX = handle.includes('l') ? startX + startW - newW
          : handle === 'tc' || handle === 'bc' ? startX + (startW - newW) / 2 : startX;
        newY = handle.startsWith('t') ? startY + startH - newH
          : handle === 'ml' || handle === 'mr' ? startY + (startH - newH) / 2 : startY;
      }

      object.x = newX;
      object.y = newY;
      object.width = newW;
      object.height = newH;

      engine.texts.updateTextPositionAndBounds(object.id, newX, newY, newW, newH);
      engine.drawing.redraw();
      setPos({ x: newX, y: newY });
      setSize({ width: newW, height: newH });
    };

    const onPointerUp = () => {
      safeReleasePointerCapture(target, e.pointerId);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);

      const finalX = object.x;
      const finalY = object.y;
      const finalW = object.width;
      const finalH = object.height || minH;

      if (Math.abs(finalW - startW) > 1 || Math.abs(finalH - startH) > 1 || Math.abs(finalX - startX) > 1 || Math.abs(finalY - startY) > 1) {
        engine.history.pushExecuted({
          description: 'Resize text box',
          execute: () => {
            object.x = finalX;
            object.y = finalY;
            object.width = finalW;
            object.height = finalH;
            engine.texts.updateTextPositionAndBounds(object.id, finalX, finalY, finalW, finalH);
            engine.drawing.redraw();
            setPos({ x: finalX, y: finalY });
            setSize({ width: finalW, height: finalH });
          },
          undo: () => {
            object.x = startX;
            object.y = startY;
            object.width = startW;
            object.height = startH;
            engine.texts.updateTextPositionAndBounds(object.id, startX, startY, startW, startH);
            engine.drawing.redraw();
            setPos({ x: startX, y: startY });
            setSize({ width: startW, height: startH });
          },
        });
        engine.input.notifyChange();
      }
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
    gestureCleanup.current = () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
    };
  };

  const handleRotateStart = (e: React.PointerEvent) => {
    if (e.button !== 0 || !engine.texts.isEditable(object) || isHandTool) return;
    e.preventDefault();
    e.stopPropagation();
    const target = e.currentTarget as HTMLElement;
    safeSetPointerCapture(target, e.pointerId);
    engine.selection.select(object.id, 'text');
    const rect = surfaceRef.current?.getBoundingClientRect();
    if (!rect) return;
    const centerX = rect.left + rect.width / 2;
    const centerY = rect.top + rect.height / 2;
    const initialRotation = object.rotation ?? 0;
    const startAngle = Math.atan2(e.clientY - centerY, e.clientX - centerX);
    const onPointerMove = (moveEvent: PointerEvent) => {
      const delta = (Math.atan2(moveEvent.clientY - centerY, moveEvent.clientX - centerX) - startAngle) * 180 / Math.PI;
      object.rotation = ((initialRotation + delta + 360) % 360);
      engine.drawing.redraw();
      setStickyRevision(revision => revision + 1);
    };
    const onPointerUp = () => {
      safeReleasePointerCapture(target, e.pointerId);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
      const finalRotation = object.rotation ?? 0;
      if (Math.abs(finalRotation - initialRotation) > 0.1) {
        engine.history.pushExecuted({
          description: stickyNote ? 'Rotate sticky note' : 'Rotate text box',
          execute: () => { object.rotation = finalRotation; engine.drawing.redraw(); setStickyRevision(revision => revision + 1); },
          undo: () => { object.rotation = initialRotation; engine.drawing.redraw(); setStickyRevision(revision => revision + 1); },
        });
        engine.input.notifyChange();
      }
    };
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
    gestureCleanup.current = () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
    };
  };

  const isInteractive = editor?.isFocused ?? false;
  const showHandles = !isHandTool && engine.texts.isEditable(object) && (isSelected || isInteractive)
    && (!stickyNote || selectedElements.length <= 1);
  const containsLink = JSON.stringify(object.content).includes('"type":"link"');
  const pastePresentation = object.metadata?.pastePresentation;
  const pastePresentationClass = !stickyNote && pastePresentation === 'sticky-note'
    ? 'panvas-pasted-note'
    : pastePresentation === 'mixed-paste'
      ? 'panvas-mixed-paste'
      : '';
  const [, setStickyRevision] = useState(0);
  useEffect(() => {
    const onStyleChanged = (e: Event) => {
      const id = (e as CustomEvent<{ id?: string }>).detail?.id;
      if (!id || id === object.id) setStickyRevision(r => r + 1);
    };
    document.addEventListener('panvas:text-style-changed', onStyleChanged);
    return () => document.removeEventListener('panvas:text-style-changed', onStyleChanged);
  }, [object.id]);
  const styleGesture = useRef<{ undo?: () => void; execute?: () => void } | null>(null);
  useEffect(() => {
    const handleStickyChanged = (e: Event) => {
      const id = (e as CustomEvent<{ id?: string }>).detail?.id;
      if (id === object.id) {
        setStickyRevision(r => r + 1);
      }
    };
    document.addEventListener('panvas:sticky-note-changed', handleStickyChanged);
    return () => document.removeEventListener('panvas:sticky-note-changed', handleStickyChanged);
  }, [object.id]);

  useEffect(() => engine.selection.subscribe(() => setStickyRevision(r => r + 1)), [engine]);
  const historyVisualSignatureRef = useRef(textHistoryVisualSignature(object, textMinHeight));
  useEffect(() => engine.history.subscribe(() => {
    const current = engine.texts.getTexts().find(text => text.id === object.id);
    if (!current) return;
    const nextHeight = current.height || textMinHeight;
    const signature = textHistoryVisualSignature(current, textMinHeight);
    if (signature === historyVisualSignatureRef.current) return;
    historyVisualSignatureRef.current = signature;
    setPos(previous => previous.x === current.x && previous.y === current.y ? previous : { x: current.x, y: current.y });
    setSize(previous => previous.width === current.width && previous.height === nextHeight ? previous : { width: current.width, height: nextHeight });
    setStickyRevision(r => r + 1);
  }), [engine, object.id, textMinHeight]);

  if (!editor) return <StaticTextPreview object={object} scale={scale} zIndex={zIndex} offset={pageOffset} />;

  const stickyColor = getStickyNoteColor(object);
  const stickyOpacity = getStickyNoteOpacity(object);
  const stickyShape = getStickyNoteShape(object);
  const bgRgba = stickyNote ? hexToRgba(fullDarkView ? fullDarkSurfaceColor(stickyColor, true) : stickyColor, stickyOpacity) : undefined;
  const currentWidth = size.width;
  const currentHeight = size.height;

  const pdfVisualRect = pdfPlacement
    ? sourceRectToVisual(
      { x: pos.x + (pdfPlacement.sourceOffset?.x ?? 0), y: pos.y + (pdfPlacement.sourceOffset?.y ?? 0), width: currentWidth, height: currentHeight },
      pdfPlacement.sourceDimensions,
      pdfPlacement.rotation,
    )
    : null;

  const pdfContentTransform = pdfPlacement
    ? pdfPlacement.rotation === 90
      ? `translateX(${currentHeight}px) rotate(90deg)`
      : pdfPlacement.rotation === 180
        ? `translate(${currentWidth}px, ${currentHeight}px) rotate(180deg)`
        : pdfPlacement.rotation === 270
          ? `translateY(${currentWidth}px) rotate(-90deg)`
          : undefined
    : undefined;

  const handleStickyUpdate = (updates: { color?: string; opacity?: number; shape?: StickyNoteShape }) => {
    if (!stickyNote || !engine.texts.isEditable(object)) return;
    const previousColor = getStickyNoteColor(object);
    const previousOpacity = getStickyNoteOpacity(object);
    const previousShape = getStickyNoteShape(object);
    const previousBounds = { width: object.width, height: object.height || textMinHeight };
    let nextBounds = previousBounds;
    if (updates.shape && updates.shape !== previousShape) {
      nextBounds = stickyShapeBounds(previousBounds, updates.shape);
    }

    const nextColor = updates.color ?? previousColor;
    const nextOpacity = updates.opacity !== undefined ? Math.max(0, Math.min(1, updates.opacity)) : previousOpacity;
    const nextShape = updates.shape ?? previousShape;

    if (nextColor === previousColor && nextOpacity === previousOpacity && nextShape === previousShape) return;

    const apply = (color: string, opacity: number, shape: StickyNoteShape, bounds: typeof previousBounds) => {
      object.metadata = {
        ...(object.metadata ?? {}),
        isStickyNote: true,
        color,
        opacity,
        shape,
      };
      engine.texts.updateTextMetadata(object.id, { isStickyNote: true, color, opacity, shape });
      engine.texts.updateTextBounds(object.id, bounds.width, bounds.height);
      setSize(bounds);
      engine.drawing.redraw();
      engine.input.notifyChange();
      setStickyRevision(r => r + 1);
      document.dispatchEvent(new CustomEvent('panvas:sticky-note-changed', { detail: { id: object.id } }));
    };

    const command = {
      description: 'Update sticky note styling',
      execute: () => apply(nextColor, nextOpacity, nextShape, nextBounds),
      undo: () => apply(previousColor, previousOpacity, previousShape, previousBounds),
    };
    command.execute();
    if (styleGesture.current) {
      styleGesture.current.undo ??= command.undo;
      styleGesture.current.execute = command.execute;
    } else engine.history.pushExecuted(command);
  };

  const hasExplicitBg = /^#[0-9a-f]{6}$/i.test(String(object.metadata?.elementBackground ?? ''));
  return (
    <div
      ref={surfaceRef}
      data-text-object-id={object.id}
      className={`absolute ${pastePresentationClass} ${
        (isSelected || isInteractive) && (!stickyNote || selectedElements.length === 1)
          ? stickyNote
            ? 'ring-1 ring-panvas-accent-blue/70 rounded-md'
            : `border border-panvas-accent-blue/65 rounded-md ${isInteractive && !hasExplicitBg ? 'bg-panvas-bg-elevated/88 backdrop-blur-[2px] shadow-xs' : ''}`
          : (!isHandTool && engine.texts.isEditable(object) && (toolMode === 'select' || toolMode === 'text'))
            ? 'hover:ring-1 hover:ring-panvas-accent-blue/35 hover:rounded-md'
            : ''
      } ${
        isHandTool ? 'pointer-events-none z-0' : 'pointer-events-auto z-20'
      }`}
      style={{
        touchAction: isTextTool ? 'auto' : 'none',
        isolation: 'isolate',
        zIndex,
        ...textObjectStyle(object),
        left: `${(pdfVisualRect?.x ?? pos.x + (pageOffset?.x ?? 0)) * scale}px`,
        top: `${(pdfVisualRect?.y ?? pos.y + (pageOffset?.y ?? 0)) * scale}px`,
        width: `${pdfVisualRect?.width ?? currentWidth}px`,
        minHeight: `${pdfVisualRect?.height ?? textMinHeight}px`,
        ...(pdfVisualRect ? { height: `${pdfVisualRect.height}px` } : currentHeight ? { height: `${Math.max(textMinHeight, currentHeight)}px` } : {}),
        transform: `scale(${scale}) rotate(${object.rotation ?? 0}deg)`,
        transformOrigin: 'center',
        ...(/^#[0-9a-f]{6}$/i.test(String(object.metadata?.elementBackground ?? '')) && !stickyNote
          ? { backgroundColor: String(object.metadata?.elementBackground) }
          : {}),
      }}
      onPointerDown={(e) => {
        // Let ProseMirror own mouse/pen selection. The viewport's pointer-down
        // handler otherwise focuses itself before native text selection starts.
        if (isTextTool && editor.isEditable && e.pointerType !== 'touch' && e.target instanceof Node && editor.view.dom.contains(e.target)) {
          e.stopPropagation();
        }
        if (!pdfPlacement && !isTextTool && !isHandTool) {
          const rect = surfaceRef.current!.getBoundingClientRect();
          const point = { x: object.x + (e.clientX - rect.left) * size.width / rect.width, y: object.y + (e.clientY - rect.top) * size.height / rect.height };
          const hit = engine.selection.hitTest(point.x, point.y);
          if (toolMode !== 'select' || (hit && hit.id !== object.id)) {
            e.preventDefault();
            e.stopPropagation();
            engine.input.routeOverlayPointerDown(e.nativeEvent);
            return;
          }
        }
        if (!isTextTool) {
          handleDragStart(e);
        }
      }}
      onDoubleClick={(e) => {
        const isMathObject = object.metadata?.generatedFrom === 'handwriting-math'
          || (Array.isArray(object.content?.content) && object.content.content.length === 1 && object.content.content[0]?.type === 'blockMath');
        if (isMathObject && onEditMathObject && engine.texts.isEditable(object) && !e.shiftKey && selectedElements.length <= 1) {
          e.stopPropagation();
          onEditMathObject(object);
          return;
        }
        if (!isTextTool && !e.shiftKey && selectedElements.length <= 1) {
          e.stopPropagation();
          engine.tools.setMode('text');
          editor.commands.focus('end');
        }
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          editor.commands.blur();
          engine.tools.setMode('select');
        }
      }}
    >
      {/* Sticky note background shape & opacity container */}
      {stickyNote && (
        <div className="absolute inset-0 -z-10 overflow-visible pointer-events-none">
          {stickyShape === 'star' ? (
            <svg className="w-full h-full drop-shadow-md" viewBox="0 0 100 100" preserveAspectRatio="none">
              <polygon points="50,0 63,38 100,38 69,59 82,100 50,75 18,100 31,59 0,38 37,38" fill={bgRgba} />
            </svg>
          ) : (
            <div
              className="w-full h-full shadow-md transition-colors"
              style={{
                backgroundColor: bgRgba,
                ...stickyPaperStyle(object),
                borderRadius: getShapeBorderRadius(stickyShape),
              }}
            />
          )}
        </div>
      )}

      {/* Top drag grip handle */}
      {showHandles && (
        <div
          className="absolute -top-7 left-1/2 -translate-x-1/2 z-30 flex h-5 w-9 items-center justify-center rounded-full bg-panvas-bg-elevated/90 hover:bg-panvas-bg-elevated shadow-xs border border-panvas-border-subtle cursor-grab active:cursor-grabbing pointer-events-auto transition-opacity select-none touch-none"
          title="Drag to move"
          aria-label="Drag to move"
          onPointerDown={handleDragStart}
        >
          <GripHorizontal size={12} className="text-panvas-text-tertiary" />
        </div>
      )}

      {showHandles && (
        <button
          type="button"
          className="pointer-events-auto absolute -right-8 top-1/2 z-30 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-full border border-panvas-accent-blue bg-panvas-bg-elevated text-panvas-accent-blue shadow-sm cursor-grab active:cursor-grabbing focus-ring"
          aria-label={stickyNote ? 'Rotate sticky note' : 'Rotate text box'}
          title="Rotate"
          onPointerDown={handleRotateStart}
        >
          <RotateCw size={12} />
        </button>
      )}

      {stickyNote && showHandles && (
        <div ref={stickyControlsRef} className="absolute -top-7 left-[calc(50%+26px)] z-30 flex gap-1">
          <button type="button" className="flex h-5 w-5 items-center justify-center rounded-full border border-panvas-border-subtle bg-panvas-bg-elevated/90 text-panvas-text-secondary shadow-xs hover:text-panvas-text-primary focus-ring" title="Sticky note color" aria-label="Sticky note color" aria-expanded={stickyStylePanel === 'color'} onPointerDown={event => { event.preventDefault(); event.stopPropagation(); }} onClick={event => { event.stopPropagation(); setStickyStylePanel(panel => panel === 'color' ? null : 'color'); }}><Palette size={11} /></button>
          <button type="button" className="flex h-5 w-5 items-center justify-center rounded-full border border-panvas-border-subtle bg-panvas-bg-elevated/90 text-panvas-text-secondary shadow-xs hover:text-panvas-text-primary focus-ring" title="Sticky note shape" aria-label="Sticky note shape" aria-expanded={stickyStylePanel === 'shape'} onPointerDown={event => { event.preventDefault(); event.stopPropagation(); }} onClick={event => { event.stopPropagation(); setStickyStylePanel(panel => panel === 'shape' ? null : 'shape'); }}><Shapes size={11} /></button>
        </div>
      )}

      {/* Sticky Note Controls Toolbar */}
      {stickyNote && showHandles && stickyStylePanel && (
        <OverlayManager isOpen onClose={() => setStickyStylePanel(null)} anchorRef={stickyControlsRef} placement="top-end" offset={{ x: 0, y: 8 }}>
        <div
          className={`panvas-floating-surface pointer-events-auto flex gap-1.5 rounded-lg p-2 shadow-lg border border-panvas-border-subtle bg-panvas-bg-elevated text-panvas-text-primary text-xs ${stickyStylePanel === 'color' ? 'w-[176px] flex-wrap' : 'w-max items-center'}`}
          role="toolbar"
          aria-label="Sticky note controls"
          onPointerDown={(e) => {
            e.stopPropagation();
          }}
          onClick={event => event.stopPropagation()}
          onDoubleClick={event => event.stopPropagation()}
        >
          {stickyStylePanel === 'shape' && <div className="relative flex items-center">
            <select
              aria-label="Sticky note shape"
              value={stickyShape}
              onChange={(e) => handleStickyUpdate({ shape: e.target.value as StickyNoteShape })}
              className="h-7 bg-transparent text-2xs font-medium text-panvas-text-primary outline-none cursor-pointer pr-1"
            >
              {STICKY_NOTE_SHAPES.map(s => (
                <option key={s.id} value={s.id} className="bg-panvas-bg-elevated text-panvas-text-primary">
                  {s.label}
                </option>
              ))}
            </select>
          </div>}

          {/* Color Palette (7 preset colors) */}
          {stickyStylePanel === 'color' && <div className="grid w-full grid-cols-4 justify-items-center gap-1">
            {STICKY_PALETTE_COLORS.map(({ name, value }) => (
              <button
                key={`${name}-${value}`}
                type="button"
                aria-label={`${name} sticky note`}
                title={name}
                className="grid h-7 w-7 shrink-0 place-items-center rounded-md cursor-pointer focus-ring"
                onPointerDown={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                }}
                onClick={() => handleStickyUpdate({ color: value })}
              ><span className={`h-[18px] w-[18px] rounded-full border border-black/15 ${stickyColor.toLowerCase() === value.toLowerCase() ? 'ring-2 ring-panvas-accent-blue ring-offset-1 ring-offset-panvas-bg-primary' : ''}`} style={{ backgroundColor: value }} /></button>
            ))}

            {/* Custom Hex Color Picker */}
            <label
              title="Custom color"
              className="relative grid h-7 w-7 shrink-0 place-items-center rounded-md cursor-pointer overflow-hidden"
            >
              <span className="h-[18px] w-[18px] rounded-full border border-black/15" style={{ background: 'conic-gradient(red, yellow, lime, aqua, blue, magenta, red)' }} />
              <input
                type="color"
                aria-label="Custom color picker"
                value={stickyColor.startsWith('#') && stickyColor.length === 7 ? stickyColor : '#fff1a8'}
                onChange={(e) => handleStickyUpdate({ color: e.target.value })}
                className="opacity-0 absolute inset-0 w-full h-full cursor-pointer"
                onPointerDown={(e) => e.stopPropagation()}
              />
            </label>
          </div>}

          {/* Opacity Slider */}
          {stickyStylePanel === 'color' && <div className="flex flex-1 items-center gap-1">
            <input
              type="range"
              min="10"
              max="100"
              aria-label="Sticky note opacity"
              title={`Opacity: ${Math.round(stickyOpacity * 100)}%`}
              value={Math.round(stickyOpacity * 100)}
              onChange={(e) => handleStickyUpdate({ opacity: Number(e.target.value) / 100 })}
              onPointerDown={(e) => {
                e.stopPropagation();
                styleGesture.current = {};
                const finish = () => {
                  const command = styleGesture.current;
                  styleGesture.current = null;
                  if (command?.undo && command.execute) engine.history.pushExecuted({ description: 'Change sticky opacity', undo: command.undo, execute: command.execute });
                  window.removeEventListener('pointerup', finish);
                  window.removeEventListener('pointercancel', finish);
                };
                window.addEventListener('pointerup', finish);
                window.addEventListener('pointercancel', finish);
              }}
              className="w-20 h-1 accent-panvas-accent-blue cursor-pointer"
            />
            <span className="text-2xs text-panvas-text-tertiary tabular-nums w-8 text-right select-none">
              {Math.round(stickyOpacity * 100)}%
            </span>
          </div>}
          <button
            type="button"
            className="ml-auto flex h-7 w-7 items-center justify-center rounded-md text-panvas-text-tertiary hover:bg-panvas-bg-hover hover:text-panvas-text-primary focus-ring"
            aria-label="Close sticky note style"
            title="Close"
            onPointerDown={event => { event.preventDefault(); event.stopPropagation(); }}
            onClick={() => setStickyStylePanel(null)}
          >
            <X size={13} />
          </button>
        </div>
        </OverlayManager>
      )}

      {/* Editor Content */}
      <div
        ref={containerRef}
        data-panvas-dark-paper={paperIsDark ? 'true' : undefined}
        className="panvas-document-text relative min-w-0"
        style={pdfPlacement ? {
          position: 'absolute',
          left: 0,
          top: 0,
          width: `${currentWidth}px`,
          minHeight: `${currentHeight}px`,
          ...(currentHeight ? { height: `${currentHeight}px` } : {}),
          transformOrigin: 'top left',
          ...(pdfContentTransform ? { transform: pdfContentTransform } : {}),
        } : { width: '100%', height: stickyNote ? '100%' : undefined, minHeight: stickyNote ? 0 : `${textMinHeight}px` }}
      >
        <EditorContent
          editor={editor}
          className={`outline-none ${handwritingText ? 'panvas-h2t-text' : oneNoteText ? 'prose prose-neutral max-w-none panvas-onenote-text' : `panvas-floating-text max-w-none ${stickyNote ? 'p-0' : 'px-1.5 py-1'}`}`}
          style={{ wordBreak: 'break-word', whiteSpace: 'pre-wrap', overflowWrap: 'break-word', ...(stickyNote ? { height: '100%', overflow: 'auto', padding: stickyShape === 'star' ? '34% 24% 20%' : ['circle', 'oval'].includes(stickyShape) ? '20% 18%' : '14px 16px' } : {}) }}
        />

        {/* 8-Handle DOM Overlay for direct intuitive resizing */}
        {showHandles && (
          <>
            {/* Corner Handles */}
            <div
              className="pointer-events-auto absolute -top-1.5 -left-1.5 h-2.5 w-2.5 rounded-full border-1.5 border-panvas-accent-blue bg-panvas-bg-elevated shadow-xs transition-transform hover:scale-125 z-30 cursor-nwse-resize"
              onPointerDown={(e) => handleResizeStart('tl', e)}
              data-text-resize-handle="tl"
            />
            <div
              className="pointer-events-auto absolute -top-1.5 -right-1.5 h-2.5 w-2.5 rounded-full border-1.5 border-panvas-accent-blue bg-panvas-bg-elevated shadow-xs transition-transform hover:scale-125 z-30 cursor-nesw-resize"
              onPointerDown={(e) => handleResizeStart('tr', e)}
              data-text-resize-handle="tr"
            />
            <div
              className="pointer-events-auto absolute -bottom-1.5 -left-1.5 h-2.5 w-2.5 rounded-full border-1.5 border-panvas-accent-blue bg-panvas-bg-elevated shadow-xs transition-transform hover:scale-125 z-30 cursor-nesw-resize"
              onPointerDown={(e) => handleResizeStart('bl', e)}
              data-text-resize-handle="bl"
            />
            <div
              className="pointer-events-auto absolute -bottom-1.5 -right-1.5 h-2.5 w-2.5 rounded-full border-1.5 border-panvas-accent-blue bg-panvas-bg-elevated shadow-xs transition-transform hover:scale-125 z-30 cursor-nwse-resize"
              onPointerDown={(e) => handleResizeStart('br', e)}
              data-text-resize-handle="br"
            />

            {/* Edge Handles */}
            <div
              className="pointer-events-auto absolute -top-1.5 left-1/2 h-2.5 w-2.5 -translate-x-1/2 rounded-full border-1.5 border-panvas-accent-blue bg-panvas-bg-elevated shadow-xs transition-transform hover:scale-125 z-30 cursor-ns-resize"
              onPointerDown={(e) => handleResizeStart('tc', e)}
              data-text-resize-handle="tc"
            />
            <div
              className="pointer-events-auto absolute -bottom-1.5 left-1/2 h-2.5 w-2.5 -translate-x-1/2 rounded-full border-1.5 border-panvas-accent-blue bg-panvas-bg-elevated shadow-xs transition-transform hover:scale-125 z-30 cursor-ns-resize"
              onPointerDown={(e) => handleResizeStart('bc', e)}
              data-text-resize-handle="bc"
            />
            <div
              className="pointer-events-auto absolute top-1/2 -left-1.5 h-2.5 w-2.5 -translate-y-1/2 rounded-full border-1.5 border-panvas-accent-blue bg-panvas-bg-elevated shadow-xs transition-transform hover:scale-125 z-30 cursor-ew-resize"
              onPointerDown={(e) => handleResizeStart('ml', e)}
              data-text-resize-handle="ml"
            />
            <div
              className="pointer-events-auto absolute top-1/2 -right-1.5 h-2.5 w-2.5 -translate-y-1/2 rounded-full border-1.5 border-panvas-accent-blue bg-panvas-bg-elevated shadow-xs transition-transform hover:scale-125 z-30 cursor-ew-resize"
              onPointerDown={(e) => handleResizeStart('mr', e)}
              data-text-resize-handle="mr"
            />
          </>
        )}
      </div>
    </div>
  );
};

export const FloatingTextEditor = React.memo(FloatingTextEditorComponent);
FloatingTextEditor.displayName = 'FloatingTextEditor';
