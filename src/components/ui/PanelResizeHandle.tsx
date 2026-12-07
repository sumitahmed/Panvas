// ============================================
// Panvas — Accessible Pointer-Capture Panel Resize Handle
// ============================================

import React, { useRef, useState } from 'react';
import { clampPanelWidth } from '@/lib/panelResize';

export { clampPanelWidth };

export interface PanelResizeHandleProps {
  /** Which edge of its panel this handle sits on.
   *  - `'right'`: dragging right increases width (left sidebars).
   *  - `'left'`: dragging left increases width (right inspectors).
   */
  side: 'left' | 'right';
  /** Current committed width in pixels. */
  width: number;
  minWidth: number;
  maxWidth: number;
  /** Default width restored on double-click or Enter. */
  defaultWidth: number;
  ariaLabel: string;
  /** Called on every animation frame during drag (`commit: false`) and once on release (`commit: true`). */
  onResize: (nextWidth: number, commit: boolean) => void;
  /** Optional dynamic viewport-aware upper bound calculated on drag start / move. */
  getMaxWidth?: () => number;
  className?: string;
  testId?: string;
}

export function PanelResizeHandle({
  side,
  width,
  minWidth,
  maxWidth,
  defaultWidth,
  ariaLabel,
  onResize,
  getMaxWidth,
  className = '',
  testId,
}: PanelResizeHandleProps) {
  const [isDragging, setIsDragging] = useState(false);
  const rafRef = useRef<number | null>(null);

  const resolveMax = () => {
    const dynamicMax = getMaxWidth ? getMaxWidth() : maxWidth;
    return Math.max(minWidth, Math.min(maxWidth, dynamicMax));
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button > 0) return;
    event.preventDefault();
    event.stopPropagation();

    const handleEl = event.currentTarget;
    const startX = event.clientX;
    const startWidth = clampPanelWidth(width, minWidth, resolveMax());
    let latestWidth = startWidth;
    let finished = false;

    setIsDragging(true);
    document.documentElement.dataset.panvasPanelResizing = 'true';
    try {
      handleEl.setPointerCapture(event.pointerId);
    } catch {
      // Ignore pointer capture errors on synthetic events.
    }

    const flush = () => {
      rafRef.current = null;
      handleEl.setAttribute('aria-valuenow', String(latestWidth));
      onResize(latestWidth, false);
    };

    const onMove = (moveEvent: PointerEvent) => {
      const delta = side === 'right'
        ? moveEvent.clientX - startX
        : startX - moveEvent.clientX;
      latestWidth = clampPanelWidth(startWidth + delta, minWidth, resolveMax());
      if (rafRef.current === null) {
        rafRef.current = window.requestAnimationFrame(flush);
      }
    };

    const finish = () => {
      if (finished) return;
      finished = true;
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      try {
        if (handleEl.hasPointerCapture(event.pointerId)) {
          handleEl.releasePointerCapture(event.pointerId);
        }
      } catch {
        // Ignore release errors.
      }
      delete document.documentElement.dataset.panvasPanelResizing;
      setIsDragging(false);
      onResize(latestWidth, true);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', finish, { once: true });
    window.addEventListener('pointercancel', finish, { once: true });
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 32 : 16;
    const effectiveMax = resolveMax();
    let next: number | null = null;
    if (event.key === 'ArrowRight') {
      next = side === 'right' ? width + step : width - step;
    } else if (event.key === 'ArrowLeft') {
      next = side === 'right' ? width - step : width + step;
    } else if (event.key === 'Home') {
      next = minWidth;
    } else if (event.key === 'End') {
      next = effectiveMax;
    } else if (event.key === 'Enter') {
      next = defaultWidth;
    }
    if (next === null) return;
    event.preventDefault();
    onResize(clampPanelWidth(next, minWidth, effectiveMax), true);
  };

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label={ariaLabel}
      aria-valuemin={minWidth}
      aria-valuemax={maxWidth}
      aria-valuenow={Math.round(width)}
      data-testid={testId}
      data-resize-side={side}
      data-resizing={isDragging ? 'true' : 'false'}
      title="Drag to resize · Double-click to reset"
      onPointerDown={handlePointerDown}
      onDoubleClick={() => onResize(clampPanelWidth(defaultWidth, minWidth, resolveMax()), true)}
      onKeyDown={handleKeyDown}
      className={`panvas-panel-resizer panvas-panel-resizer--${side} ${isDragging ? 'panvas-panel-resizer--active' : ''} ${className}`}
    />
  );
}
