import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { NotebookEngine } from './engine/NotebookEngine';
import { resolveImageToolbarPlacement, type ImageToolbarPlacement } from './engine/imageToolbarPlacement';
import { safeSetPointerCapture } from './engine/InputManager';

export const INK_SELECTION_SWATCHES = [
  '#111827',
  '#374151',
  '#dc2626',
  '#ea580c',
  '#ca8a04',
  '#16a34a',
  '#2563eb',
  '#7c3aed',
] as const;

import {
  UNIFIED_STROKE_SIZE_MAX,
  UNIFIED_STROKE_SIZE_MIN,
  UNIFIED_STROKE_SIZE_PRESETS,
  UNIFIED_STROKE_SIZE_STEP,
} from './strokeSizePresets';

export const INK_THICKNESS_PRESETS = UNIFIED_STROKE_SIZE_PRESETS;

interface ToolbarPosition {
  left: number;
  top: number;
  maxWidth: number;
}

export function FloatingInkSelectionToolbar({ engine }: { engine: NotebookEngine }) {
  const [summary, setSummary] = useState(() => engine.selection.getSelectedStrokeStyleSummary());
  const [position, setPosition] = useState<ToolbarPosition | null>(null);
  const [contextMenuOpen, setContextMenuOpen] = useState(false);
  const placementRef = useRef<ImageToolbarPlacement | null>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const colorBatchActiveRef = useRef(false);
  const thicknessBatchActiveRef = useRef(false);

  const commitIfActive = (kind: 'color' | 'thickness') => {
    if (kind === 'color' && !colorBatchActiveRef.current) return;
    if (kind === 'thickness' && !thicknessBatchActiveRef.current) return;
    if (kind === 'color') colorBatchActiveRef.current = false;
    else thicknessBatchActiveRef.current = false;
    const committed = engine.selection.commitStrokeStyleBatch(
      kind === 'color' ? 'Change stroke colour' : 'Change stroke thickness',
    );
    if (committed) {
      engine.input.notifyChange();
    }
    setSummary(engine.selection.getSelectedStrokeStyleSummary());
  };

  useEffect(() => {
    return () => {
      if (colorBatchActiveRef.current || thicknessBatchActiveRef.current) {
        colorBatchActiveRef.current = false;
        thicknessBatchActiveRef.current = false;
        const committed = engine.selection.commitStrokeStyleBatch('Edit stroke style');
        if (committed) engine.input.notifyChange();
      }
    };
  }, [engine]);

  useEffect(() => {
    const syncSummary = () => {
      setSummary(engine.selection.getSelectedStrokeStyleSummary());
    };
    syncSummary();
    const unsubSelection = engine.selection.subscribe(() => {
      placementRef.current = null;
      syncSummary();
    });
    const unsubHistory = engine.history.subscribe(syncSummary);
    return () => {
      unsubSelection();
      unsubHistory();
    };
  }, [engine]);

  useEffect(() => {
    let rafId = 0;
    const syncContextMenu = () => {
      const menuVisible = Boolean(document.querySelector('[data-notebook-context-menu="true"]'));
      setContextMenuOpen(prev => (prev === menuVisible ? prev : menuVisible));
    };

    const computePosition = () => {
      rafId = 0;
      const canvas = engine.drawing.getCanvasElement();
      const box = engine.selection.getSelectedStrokeBoundingBox();
      if (!canvas || !box) {
        setPosition(prev => (prev === null ? prev : null));
        return;
      }
      const rect = canvas.getBoundingClientRect();
      if (!(rect.width > 0 && rect.height > 0 && canvas.clientWidth > 0 && canvas.clientHeight > 0)) {
        return;
      }
      const toScreen = (x: number, y: number) => {
        const p = engine.viewport.pageToCanvas(x, y);
        return {
          x: rect.left + (p.x * rect.width) / canvas.clientWidth,
          y: rect.top + (p.y * rect.height) / canvas.clientHeight,
        };
      };
      const tl = toScreen(box.x, box.y);
      const br = toScreen(box.x + box.width, box.y + box.height);
      const boundTop = Math.min(tl.y, br.y);
      const boundBottom = Math.max(tl.y, br.y);
      const centerX = (tl.x + br.x) / 2;

      const viewportWidth = window.innerWidth;
      const viewportHeight = window.innerHeight;
      const margin = 8;
      const minTop = 76;
      const maxWidth = Math.max(200, viewportWidth - margin * 2);
      const measuredWidth = Math.min(maxWidth, barRef.current?.offsetWidth || (viewportWidth < 600 ? maxWidth : 460));
      const measuredHeight = barRef.current?.offsetHeight || 44;

      const placement = resolveImageToolbarPlacement({
        boundTop,
        boundBottom,
        centerX,
        controlWidth: measuredWidth,
        viewportWidth,
        viewportHeight,
        minTop,
        toolbarHeight: measuredHeight,
        gap: 12,
        current: placementRef.current,
      });
      placementRef.current = placement;

      const rawTop = placement === 'below'
        ? boundBottom + 12
        : placement === 'above'
          ? boundTop - measuredHeight - 12
          : boundBottom + 12;
      const clampedTop = Math.max(
        minTop,
        Math.min(viewportHeight - measuredHeight - margin, rawTop),
      );
      const desiredLeft = centerX - measuredWidth / 2;
      const clampedLeft = Math.max(
        margin,
        Math.min(viewportWidth - measuredWidth - margin, desiredLeft),
      );

      setPosition(prev =>
        prev
        && Math.abs(prev.left - clampedLeft) < 0.5
        && Math.abs(prev.top - clampedTop) < 0.5
        && Math.abs(prev.maxWidth - maxWidth) < 0.5
          ? prev
          : { left: clampedLeft, top: clampedTop, maxWidth },
      );
    };

    const scheduleUpdate = () => {
      if (rafId) return;
      rafId = requestAnimationFrame(computePosition);
    };

    syncContextMenu();
    scheduleUpdate();

    let attachedScroller: HTMLElement | null = null;
    const attachScroller = () => {
      const canvas = engine.drawing.getCanvasElement();
      const next = canvas?.closest<HTMLElement>('.notebook-viewport, [data-panvas-scroll-viewport]') ?? null;
      if (next === attachedScroller) return;
      if (attachedScroller) attachedScroller.removeEventListener('scroll', scheduleUpdate);
      attachedScroller = next;
      if (attachedScroller) attachedScroller.addEventListener('scroll', scheduleUpdate, { passive: true });
    };
    attachScroller();

    const onPointerMove = (e: PointerEvent) => {
      if (e.buttons > 0 && engine.selection.getSelectedStrokeBoundingBox()) {
        scheduleUpdate();
      }
    };
    const onPointerUp = () => {
      if (engine.selection.getSelectedStrokeBoundingBox()) {
        scheduleUpdate();
      }
    };

    const unsubSelection = engine.selection.subscribe(() => {
      attachScroller();
      scheduleUpdate();
    });
    const unsubViewport = engine.viewport.subscribe(scheduleUpdate);
    const unsubHistory = engine.history.subscribe(scheduleUpdate);
    window.addEventListener('resize', scheduleUpdate, { passive: true });
    window.addEventListener('scroll', scheduleUpdate, { passive: true });
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('pointerup', onPointerUp, { passive: true });

    let menuObserver: MutationObserver | null = null;
    if (typeof MutationObserver !== 'undefined' && document.body) {
      menuObserver = new MutationObserver(() => {
        syncContextMenu();
      });
      menuObserver.observe(document.body, { childList: true, subtree: true });
    }

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      unsubSelection();
      unsubViewport();
      unsubHistory();
      if (attachedScroller) attachedScroller.removeEventListener('scroll', scheduleUpdate);
      window.removeEventListener('resize', scheduleUpdate);
      window.removeEventListener('scroll', scheduleUpdate);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      menuObserver?.disconnect();
    };
  }, [engine]);

  if (summary.count === 0 || !position || contextMenuOpen) return null;

  const currentColor = summary.color ?? '#111827';
  const currentThickness = summary.thickness ?? 3;

  const handleSwatchClick = (swatch: string) => {
    const changed = engine.selection.changeColor(swatch);
    if (changed) engine.input.notifyChange();
    setSummary(engine.selection.getSelectedStrokeStyleSummary());
  };

  const handleThicknessPreset = (preset: number) => {
    const changed = engine.selection.changeThickness(preset);
    if (changed) engine.input.notifyChange();
    setSummary(engine.selection.getSelectedStrokeStyleSummary());
  };

  return createPortal(
    <div
      className="pointer-events-none fixed inset-0 z-[75]"
      onPointerDown={event => event.stopPropagation()}
    >
      <div
        ref={barRef}
        role="toolbar"
        aria-label="Selected ink stroke style"
        className="panvas-overlay panvas-floating-surface pointer-events-auto fixed flex flex-wrap items-center gap-1.5 px-2 py-1.5 max-[599px]:justify-center"
        style={{
          left: position.left,
          top: position.top,
          maxWidth: position.maxWidth,
        }}
      >
        <div className="flex items-center gap-1" role="group" aria-label="Stroke colours">
          {INK_SELECTION_SWATCHES.map(swatch => {
            const active = summary.color?.toLowerCase() === swatch.toLowerCase();
            return (
              <button
                key={swatch}
                type="button"
                aria-label={`Stroke colour ${swatch}`}
                aria-pressed={active}
                title={`Stroke colour ${swatch}`}
                onMouseDown={event => event.preventDefault()}
                onClick={() => handleSwatchClick(swatch)}
                className={`panvas-color-swatch relative inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full border transition-transform duration-150 ease-out hover:scale-105 active:scale-[0.97] motion-reduce:transition-none focus-ring ${
                  active
                    ? 'border-panvas-accent-blue ring-2 ring-panvas-accent-blue/40'
                    : 'border-panvas-border-strong'
                }`}
                style={{ backgroundColor: swatch }}
              />
            );
          })}
          <label
            className="relative inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-full border border-panvas-border-default bg-panvas-bg-secondary transition-transform duration-150 ease-out hover:border-panvas-border-strong active:scale-[0.97] focus-within:ring-2 focus-within:ring-panvas-accent-blue/40"
            title="Custom stroke colour"
          >
            <input
              type="color"
              aria-label="Custom stroke colour"
              value={currentColor}
              onPointerDown={() => {
                if (!colorBatchActiveRef.current) {
                  engine.selection.beginStrokeStyleBatch();
                  colorBatchActiveRef.current = true;
                }
              }}
              onChange={event => {
                if (!colorBatchActiveRef.current) {
                  engine.selection.beginStrokeStyleBatch();
                  colorBatchActiveRef.current = true;
                }
                const next = event.target.value;
                engine.selection.previewSelectedStrokeColor(next);
                setSummary(prev => ({ ...prev, color: next }));
              }}
              onBlur={() => commitIfActive('color')}
              onPointerUp={() => commitIfActive('color')}
              className="h-10 w-10 shrink-0 cursor-pointer border-0 bg-transparent p-0"
            />
          </label>
        </div>

        <div className="h-4 w-px bg-panvas-border-subtle max-[599px]:hidden" aria-hidden="true" />

        <div className="flex items-center gap-1" role="group" aria-label="Stroke thickness">
          {INK_THICKNESS_PRESETS.map(preset => {
            const active = summary.thickness !== null && Math.abs(summary.thickness - preset) < 0.05;
            return (
              <button
                key={preset}
                type="button"
                aria-label={`Stroke thickness ${preset}px`}
                aria-pressed={active}
                title={`${preset}px`}
                onMouseDown={event => event.preventDefault()}
                onClick={() => handleThicknessPreset(preset)}
                className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md transition-[background-color,color,transform] duration-150 ease-out active:scale-[0.97] motion-reduce:transition-none focus-ring ${
                  active
                    ? 'bg-panvas-bg-active text-panvas-text-primary ring-1 ring-panvas-border-strong'
                    : 'text-panvas-text-secondary hover:bg-panvas-bg-hover hover:text-panvas-text-primary'
                }`}
              >
                <span
                  aria-hidden="true"
                  className="rounded-full bg-current"
                  style={{
                    width: Math.min(14, Math.max(4, preset * 1.8)),
                    height: Math.min(10, Math.max(2, preset)),
                  }}
                />
              </button>
            );
          })}

          <input
            type="range"
            min={UNIFIED_STROKE_SIZE_MIN}
            max={UNIFIED_STROKE_SIZE_MAX}
            step={UNIFIED_STROKE_SIZE_STEP}
            aria-label="Stroke thickness slider"
            value={Math.max(UNIFIED_STROKE_SIZE_MIN, Math.min(UNIFIED_STROKE_SIZE_MAX, currentThickness))}
            onPointerDown={event => {
              if (!thicknessBatchActiveRef.current) {
                engine.selection.beginStrokeStyleBatch();
                thicknessBatchActiveRef.current = true;
              }
              safeSetPointerCapture(event.currentTarget, event.pointerId);
            }}
            onKeyDown={() => {
              if (!thicknessBatchActiveRef.current) {
                engine.selection.beginStrokeStyleBatch();
                thicknessBatchActiveRef.current = true;
              }
            }}
            onChange={event => {
              const next = Number(event.target.value);
              if (!thicknessBatchActiveRef.current) {
                engine.selection.beginStrokeStyleBatch();
                thicknessBatchActiveRef.current = true;
              }
              engine.selection.previewSelectedStrokeThickness(next);
              setSummary(prev => ({ ...prev, thickness: next }));
            }}
            onPointerUp={() => commitIfActive('thickness')}
            onPointerCancel={() => commitIfActive('thickness')}
            onKeyUp={() => commitIfActive('thickness')}
            onBlur={() => commitIfActive('thickness')}
            className="h-1 w-20 cursor-pointer accent-panvas-accent-blue"
          />
          <span className="w-8 text-right text-2xs tabular-nums text-panvas-text-tertiary">
            {summary.thickness !== null ? `${summary.thickness.toFixed(summary.thickness % 1 ? 1 : 0)}px` : '—'}
          </span>
        </div>
      </div>
    </div>,
    document.body,
  );
}
