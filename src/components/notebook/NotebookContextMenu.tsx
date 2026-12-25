// ============================================
// Panvas — Notebook Canvas Context Menu
// ============================================

import React, { useEffect, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { OverlayManager } from '@/components/ui/OverlayManager';
import type { Editor } from '@tiptap/core';
import { DocumentationControls } from './DocumentationControls';
import { INK_SELECTION_SWATCHES } from './FloatingInkSelectionToolbar';
import type { NotebookEngine } from './engine/NotebookEngine';
import { canUseDocumentLayoutHistory, runDocumentLayoutHistory } from './documentLayoutTransition';
import {
  Undo2,
  Redo2,
  Scissors,
  Copy,
  ClipboardPaste,
  CopyPlus,
  Trash2,
  CheckSquare,
  ChevronUp,
  ChevronDown,
  ChevronsUp,
  ChevronsDown,
  Languages,
  Sigma,
  Image as ImageIcon,
  FileImage,
  Wand2,
} from 'lucide-react';

export interface ContextMenuState {
  isOpen: boolean;
  x: number;
  y: number;
  hasSelection: boolean;
  isTextEditing: boolean;
  canUndo: boolean;
  canRedo: boolean;
  canConvertHandwriting: boolean;
  editor?: Editor | null;
  blockId?: string;
}

export type ContextMenuCommand =
  | 'undo'
  | 'redo'
  | 'cut'
  | 'copy'
  | 'copyPageAsImage'
  | 'copySelectionAsImage'
  | 'paste'
  | 'duplicate'
  | 'delete'
  | 'selectAll'
  | 'bringToFront'
  | 'bringForward'
  | 'sendBackward'
  | 'sendToBack'
  | 'convertHandwriting'
  | 'convertHandwritingMath'
  | 'tidyHandwriting';

export interface NotebookContextMenuProps {
  engine?: NotebookEngine;
  state: ContextMenuState;
  onClose: () => void;
  onCommand: (command: ContextMenuCommand) => void;
}

const MENU_BTN = 'flex w-full items-center justify-between px-2.5 py-1.5 rounded-md transition-colors';
const MENU_BTN_DEFAULT = `${MENU_BTN} text-panvas-text-primary hover:bg-panvas-bg-hover disabled:opacity-40 disabled:pointer-events-none`;
const MENU_BTN_DANGER = `${MENU_BTN} text-red-500 hover:bg-red-500/10`;

function MenuItem({
  icon,
  label,
  shortcut,
  disabled,
  danger,
  onClick,
}: {
  icon: React.ReactNode;
  label: string;
  shortcut?: string;
  disabled?: boolean;
  danger?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      className={danger ? MENU_BTN_DANGER : MENU_BTN_DEFAULT}
    >
      <div className="flex items-center gap-2">
        {icon}
        <span>{label}</span>
      </div>
      {shortcut && (
        <span className={danger ? 'text-[10px] font-mono opacity-70' : 'text-[10px] font-mono text-panvas-text-tertiary'}>
          {shortcut}
        </span>
      )}
    </button>
  );
}

export const NotebookContextMenu: React.FC<NotebookContextMenuProps> = ({
  engine,
  state,
  onClose,
  onCommand,
}) => {
  const menuRef = useRef<HTMLDivElement>(null);
  const anchorRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!state.isOpen) return;
    window.addEventListener('resize', onClose);
    window.addEventListener('blur', onClose);
    return () => {
      window.removeEventListener('resize', onClose);
      window.removeEventListener('blur', onClose);
    };
  }, [state.isOpen, onClose]);

  if (!state.isOpen) return null;

  const editor = state.editor && !state.editor.isDestroyed ? state.editor : null;
  const hasSelectedStrokes = Boolean(engine && engine.selection.hasSelectedStrokes());
  const strokeSummary = hasSelectedStrokes && engine ? engine.selection.getSelectedStrokeStyleSummary() : null;
  const menuWidth = editor ? 310 : 216;
  const handleAction = (cmd: ContextMenuCommand) => {
    onCommand(cmd);
    onClose();
  };

  const handleStrokeColor = (color: string) => {
    if (!engine) return;
    if (engine.selection.changeColor(color)) {
      engine.input.notifyChange();
    }
    onClose();
  };

  const handleStrokeThickness = (thickness: number) => {
    if (!engine) return;
    if (engine.selection.changeThickness(thickness)) {
      engine.input.notifyChange();
    }
    onClose();
  };

  const isMac = typeof navigator !== 'undefined' && /Mac|iPod|iPhone|iPad/.test(navigator.platform);
  const modKey = isMac ? '⌘' : 'Ctrl+';
  const secIcon = 'text-panvas-text-secondary';

  return (
    <><span ref={anchorRef} aria-hidden="true" className="pointer-events-none fixed" style={{ left: state.x, top: state.y }} />
    <OverlayManager isOpen anchorRef={anchorRef} placement="bottom-start" offset={{ x: 0, y: 0 }} exclusiveGroup="documentation" onClose={onClose} onEscape={() => { if (editor && !editor.isDestroyed) editor.view.focus(); }}>
    <AnimatePresence>
      <motion.div
        ref={menuRef}
        initial={{ opacity: 0, scale: 0.95, y: -4 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.95 }}
        transition={{ duration: 0.1, ease: 'easeOut' }}
        className="panvas-overlay min-w-0 rounded-lg border border-panvas-border-default bg-panvas-bg-elevated p-1 shadow-2xl backdrop-blur-md select-none text-xs"
        style={{ width: menuWidth, maxHeight: 'min(400px,var(--panvas-overlay-max-height,calc(100dvh - 24px)))', overflowY: 'auto' }}
        data-notebook-context-menu="true"
        aria-label={editor ? 'Document block menu' : 'Canvas context menu'}
        onContextMenu={(e) => e.preventDefault()}
      >
        {editor ? <>
          <div className="flex gap-1 px-2 py-1">
            {(['undo', 'redo'] as const).map(direction => <button key={direction} type="button" className="rounded px-2 py-1 capitalize hover:bg-panvas-bg-hover" onMouseDown={event => event.preventDefault()} disabled={!editor.can()[direction]() && !(engine && canUseDocumentLayoutHistory(engine, direction, editor))} onClick={() => { if (!editor.chain().focus()[direction]().run() && engine) runDocumentLayoutHistory(engine, direction, editor); onClose(); }}>{direction}</button>)}
            {(['cut', 'copy', 'paste'] as const).map(command => <button key={command} type="button" className="rounded px-2 py-1 capitalize hover:bg-panvas-bg-hover" onMouseDown={event => event.preventDefault()} onClick={() => { editor.commands.focus(); handleAction(command); }}>{command}</button>)}
          </div>
          <DocumentationControls editor={editor} blockId={state.blockId} onDismiss={onClose} />
        </> : <>
          <MenuItem icon={<Undo2 size={13} className={secIcon} />} label="Undo" shortcut={`${modKey}Z`} disabled={!state.canUndo} onClick={() => handleAction('undo')} />
          <MenuItem icon={<Redo2 size={13} className={secIcon} />} label="Redo" shortcut={`${modKey}Y`} disabled={!state.canRedo} onClick={() => handleAction('redo')} />

          <div className="my-1 border-t border-panvas-border-subtle" />

          {(state.hasSelection || state.isTextEditing) && (
            <>
              <MenuItem icon={<Scissors size={13} className={secIcon} />} label="Cut" shortcut={`${modKey}X`} onClick={() => handleAction('cut')} />
              <MenuItem icon={<Copy size={13} className={secIcon} />} label="Copy" shortcut={`${modKey}C`} onClick={() => handleAction('copy')} />
            </>
          )}
          {state.hasSelection && !state.isTextEditing && (
            <MenuItem icon={<FileImage size={13} className={secIcon} />} label="Copy Selection as Image" onClick={() => handleAction('copySelectionAsImage')} />
          )}
          {!state.isTextEditing && (
            <MenuItem icon={<ImageIcon size={13} className={secIcon} />} label="Copy Page as Image" onClick={() => handleAction('copyPageAsImage')} />
          )}
          <MenuItem icon={<ClipboardPaste size={13} className={secIcon} />} label="Paste" shortcut={`${modKey}V`} onClick={() => handleAction('paste')} />
          {state.hasSelection && !state.isTextEditing && (
            <MenuItem icon={<CopyPlus size={13} className={secIcon} />} label="Duplicate" shortcut={`${modKey}D`} onClick={() => handleAction('duplicate')} />
          )}

          {state.canConvertHandwriting && !state.isTextEditing && (
            <>
              <MenuItem icon={<Wand2 size={13} className={secIcon} />} label="Tidy Handwriting" onClick={() => handleAction('tidyHandwriting')} />
              <MenuItem icon={<Languages size={13} className="text-blue-400" />} label="Convert to Text" onClick={() => handleAction('convertHandwriting')} />
              <MenuItem icon={<Sigma size={13} className="text-purple-400" />} label="Convert to Math" onClick={() => handleAction('convertHandwritingMath')} />
            </>
          )}

          {hasSelectedStrokes && !state.isTextEditing && (
            <>
              <div className="my-1 border-t border-panvas-border-subtle" />
              <div className="px-2.5 py-1.5" role="group" aria-label="Stroke Colour">
                <p className="mb-1.5 text-2xs font-medium text-panvas-text-secondary">Stroke Colour</p>
                <div className="flex flex-wrap items-center gap-1.5">
                  {INK_SELECTION_SWATCHES.map(swatch => {
                    const active = strokeSummary?.color?.toLowerCase() === swatch.toLowerCase();
                    return (
                      <button
                        key={swatch}
                        type="button"
                        aria-label={`Set stroke colour ${swatch}`}
                        aria-pressed={active}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => handleStrokeColor(swatch)}
                        className={`h-5 w-5 rounded-full border transition-transform duration-150 ease-out hover:scale-110 active:scale-[0.97] focus-ring ${
                          active
                            ? 'border-panvas-accent-blue ring-2 ring-panvas-accent-blue/40'
                            : 'border-panvas-border-strong'
                        }`}
                        style={{ backgroundColor: swatch }}
                      />
                    );
                  })}
                </div>
              </div>
              <div className="px-2.5 py-1.5" role="group" aria-label="Stroke Size">
                <p className="mb-1.5 text-2xs font-medium text-panvas-text-secondary">Stroke Size</p>
                <div className="grid grid-cols-4 gap-1">
                  {([
                    { label: 'Fine', size: 1.5 },
                    { label: 'Medium', size: 3 },
                    { label: 'Bold', size: 5 },
                    { label: 'Heavy', size: 8 },
                  ] as const).map(preset => {
                    const active = strokeSummary?.thickness !== null
                      && strokeSummary?.thickness !== undefined
                      && Math.abs(strokeSummary.thickness - preset.size) < 0.05;
                    return (
                      <button
                        key={preset.label}
                        type="button"
                        aria-pressed={active}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => handleStrokeThickness(preset.size)}
                        className={`rounded-md border px-1 py-1 text-2xs font-medium transition-colors duration-150 ease-out active:scale-[0.97] focus-ring ${
                          active
                            ? 'border-panvas-accent-blue bg-panvas-bg-active text-panvas-text-primary'
                            : 'border-panvas-border-subtle bg-panvas-bg-secondary text-panvas-text-secondary hover:bg-panvas-bg-hover hover:text-panvas-text-primary'
                        }`}
                      >
                        {preset.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </>
          )}

          {state.hasSelection && !state.isTextEditing && (
            <>
              <div className="my-1 border-t border-panvas-border-subtle" />
              <MenuItem icon={<ChevronsUp size={13} className={secIcon} />} label="Bring to Front" shortcut={`${modKey}Shift+]`} onClick={() => handleAction('bringToFront')} />
              <MenuItem icon={<ChevronUp size={13} className={secIcon} />} label="Bring Forward" shortcut={`${modKey}]`} onClick={() => handleAction('bringForward')} />
              <MenuItem icon={<ChevronDown size={13} className={secIcon} />} label="Send Backward" shortcut={`${modKey}[`} onClick={() => handleAction('sendBackward')} />
              <MenuItem icon={<ChevronsDown size={13} className={secIcon} />} label="Send to Back" shortcut={`${modKey}Shift+[`} onClick={() => handleAction('sendToBack')} />
            </>
          )}

          <div className="my-1 border-t border-panvas-border-subtle" />
          <MenuItem icon={<CheckSquare size={13} className={secIcon} />} label="Select All" shortcut={`${modKey}A`} onClick={() => handleAction('selectAll')} />
          {state.hasSelection && !state.isTextEditing && (
            <MenuItem icon={<Trash2 size={13} className="text-red-500" />} label="Delete" shortcut="Del" danger onClick={() => handleAction('delete')} />
          )}
        </>}
      </motion.div>
    </AnimatePresence></OverlayManager></>
  );
};
