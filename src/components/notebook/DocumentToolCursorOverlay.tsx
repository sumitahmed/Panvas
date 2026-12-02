import React, { useEffect, useRef } from 'react';
import type { ToolState } from './engine/drawingTypes.ts';
import {
  computeCursorTransform,
  isInteractiveUIElement,
  isPointInsideElement,
  resolveToolCursorDescriptor,
  shouldShowPenCursor,
  StylusCursorOverlayController,
  type ToolCursorDescriptor,
} from './documentToolCursor.ts';

export {
  computeCursorTransform,
  isInteractiveUIElement,
  isPointInsideElement,
  shouldShowPenCursor,
  StylusCursorOverlayController,
};

export interface DocumentToolCursorOverlayProps {
  toolState: ToolState;
  containerRef: React.RefObject<HTMLElement | null>;
}

export const DocumentToolCursorOverlay: React.FC<DocumentToolCursorOverlayProps> = ({
  toolState,
  containerRef,
}) => {
  const overlayRef = useRef<HTMLDivElement>(null);
  const descriptor = resolveToolCursorDescriptor(toolState);
  const descriptorRef = useRef<ToolCursorDescriptor | undefined>(descriptor);
  descriptorRef.current = descriptor;

  const controllerRef = useRef<StylusCursorOverlayController | null>(null);
  const pendingTransformRef = useRef<string | null>(null);
  const positionRafRef = useRef<number | null>(null);

  if (!controllerRef.current) {
    const cancelPositionRaf = () => {
      if (positionRafRef.current !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(positionRafRef.current);
      }
      positionRafRef.current = null;
      pendingTransformRef.current = null;
    };
    const flushPosition = () => {
      positionRafRef.current = null;
      const next = pendingTransformRef.current;
      pendingTransformRef.current = null;
      if (next !== null && overlayRef.current) {
        overlayRef.current.style.transform = next;
      }
    };
    controllerRef.current = new StylusCursorOverlayController({
      getDescriptor: () => descriptorRef.current,
      getContainer: () => containerRef.current,
      onVisibilityChange: visible => {
        if (!visible) {
          cancelPositionRaf();
        } else if (pendingTransformRef.current !== null && overlayRef.current) {
          overlayRef.current.style.transform = pendingTransformRef.current;
          cancelPositionRaf();
        }
        if (overlayRef.current) {
          overlayRef.current.style.display = visible ? 'block' : 'none';
        }
      },
      onPositionChange: transform => {
        if (typeof requestAnimationFrame !== 'function') {
          if (overlayRef.current) overlayRef.current.style.transform = transform;
          return;
        }
        pendingTransformRef.current = transform;
        if (positionRafRef.current === null) {
          positionRafRef.current = requestAnimationFrame(flushPosition);
        }
      },
      onStylusActiveChange: active => {
        const container = containerRef.current;
        if (container) {
          if (active) {
            container.classList.add('panvas-stylus-canvas-active');
          } else {
            container.classList.remove('panvas-stylus-canvas-active');
          }
        }
      },
    });
  }

  // If descriptor updates (tool switch, color change), notify controller immediately
  useEffect(() => {
    controllerRef.current?.syncDescriptor(descriptor);
  }, [descriptor]);

  useEffect(() => {
    const controller = controllerRef.current;
    if (!controller) return;

    const onPointerMove = (e: PointerEvent) => controller.handlePointerMove(e);
    const onPointerDown = (e: PointerEvent) => controller.handlePointerDown(e);
    const onPointerUp = (e: PointerEvent) => controller.handlePointerUp(e);
    const onPointerCancel = (e: PointerEvent) => controller.handlePointerCancel(e);
    const onBlur = () => controller.handleBlur();
    const onResize = () => controller.invalidateContainerRect();

    const onContainerEnter = (e: PointerEvent) => controller.handleContainerPointerEnter(e);
    const onContainerLeave = (e: PointerEvent) => controller.handleContainerPointerLeave(e);

    // Attach to window using capture phase to guarantee interception even under pointer capture.
    // Deliberately omit pointerrawupdate: a DOM overlay cannot present faster than vsync,
    // and mutating styles at 240-1000Hz causes style-recalc churn and GPU compositor contention.
    window.addEventListener('pointermove', onPointerMove, { capture: true, passive: true });
    window.addEventListener('pointerdown', onPointerDown, { capture: true, passive: true });
    window.addEventListener('pointerup', onPointerUp, { capture: true, passive: true });
    window.addEventListener('pointercancel', onPointerCancel, { capture: true, passive: true });
    window.addEventListener('blur', onBlur);
    window.addEventListener('resize', onResize, { passive: true });

    const container = containerRef.current;
    if (container) {
      container.addEventListener('pointerenter', onContainerEnter);
      container.addEventListener('pointerleave', onContainerLeave);
      container.addEventListener('scroll', onResize, { passive: true });
    }

    return () => {
      window.removeEventListener('pointermove', onPointerMove, { capture: true });
      window.removeEventListener('pointerdown', onPointerDown, { capture: true });
      window.removeEventListener('pointerup', onPointerUp, { capture: true });
      window.removeEventListener('pointercancel', onPointerCancel, { capture: true });
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('resize', onResize);
      if (container) {
        container.removeEventListener('pointerenter', onContainerEnter);
        container.removeEventListener('pointerleave', onContainerLeave);
        container.removeEventListener('scroll', onResize);
        container.classList.remove('panvas-stylus-canvas-active');
      }
      if (positionRafRef.current !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(positionRafRef.current);
        positionRafRef.current = null;
      }
      pendingTransformRef.current = null;
      controller.destroy();
    };
  }, [containerRef]);

  return (
    <div
      ref={overlayRef}
      data-testid="document-tool-cursor-overlay"
      aria-hidden="true"
      style={{
        position: 'fixed',
        top: 0,
        left: 0,
        pointerEvents: 'none',
        zIndex: 99999,
        display: 'none',
        contain: 'layout style paint',
        willChange: 'transform',
        transform: 'translate3d(-1000px, -1000px, 0)',
        transition: 'none',
      }}
    >
      {descriptor ? (
        <div
          data-testid="document-tool-cursor-svg"
          dangerouslySetInnerHTML={{ __html: descriptor.svg }}
          style={{
            width: descriptor.width,
            height: descriptor.height,
            display: 'block',
            pointerEvents: 'none',
          }}
        />
      ) : null}
    </div>
  );
};
