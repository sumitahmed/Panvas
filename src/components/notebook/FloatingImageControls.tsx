import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Crop, RotateCcw, RotateCw, SlidersHorizontal, X, Image as ImageIcon } from 'lucide-react';
import type { ImageObject } from './engine/drawingTypes';
import type { NotebookEngine } from './engine/NotebookEngine';
import { FULL_IMAGE_CROP, recropImageGeometry } from './engine/imageAppearance';
import { ImageCropEditor } from './ImageCropEditor';
import { resolveImageToolbarPlacement, type ImageToolbarPlacement } from './engine/imageToolbarPlacement';
import { safeSetPointerCapture } from './engine/InputManager';

interface ViewportClipRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface ImageControlPosition {
  x: number;
  y: number;
  width: number;
  height: number;
  angle: number;
  top: number;
  left: number;
  cropToolbarTop: number;
  cropToolbarLeft: number;
  opacity: number;
  clipRect: ViewportClipRect;
}

export function FloatingImageControls({ image, engine }: { image: ImageObject; engine: NotebookEngine }) {
  const [panel, setPanel] = useState<'crop' | 'opacity' | null>(null);
  const [position, setPosition] = useState<ImageControlPosition>();
  const [cropToolbarSize, setCropToolbarSize] = useState<{ width: number; height: number }>({ width: 460, height: 44 });
  const cropButton = useRef<HTMLButtonElement>(null);
  const opacityStart = useRef<number>();
  const placementRef = useRef<ImageToolbarPlacement | null>(null);
  const closeCrop = useCallback(() => {
    setPanel(null);
    requestAnimationFrame(() => cropButton.current?.focus());
  }, []);

  useEffect(() => {
    placementRef.current = null;
  }, [image.id, panel]);

  useEffect(() => {
    const isCropping = panel === 'crop';
    engine.selection.setSelectionControlsVisible(!isCropping);
    engine.images.setHiddenForCrop(isCropping ? image.id : null);
    engine.drawing.redraw();
    return () => {
      engine.selection.setSelectionControlsVisible(true);
      engine.images.setHiddenForCrop(null);
      engine.drawing.redraw();
    };
  }, [engine, image.id, panel]);

  const handleCropToolbarMeasure = useCallback((width: number, height: number) => {
    if (!(width > 0 && height > 0)) return;
    setCropToolbarSize(prev => (
      Math.abs(prev.width - width) < 1 && Math.abs(prev.height - height) < 1
        ? prev
        : { width, height }
    ));
  }, []);

  useEffect(() => {
    let frame = 0;
    let disposed = false;
    const update = () => {
      frame = 0;
      if (disposed) return;
      const canvas = engine.drawing.getCanvasElement();
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      if (!(rect.width > 0 && rect.height > 0 && canvas.clientWidth > 0 && canvas.clientHeight > 0)) return;

      const scroller = canvas.closest<HTMLElement>('.notebook-viewport, [data-panvas-scroll-viewport]') ?? null;
      const scrollerRect = scroller ? scroller.getBoundingClientRect() : {
        left: 0,
        top: 0,
        right: window.innerWidth,
        bottom: window.innerHeight,
        width: window.innerWidth,
        height: window.innerHeight,
      };
      const clipRect: ViewportClipRect = {
        left: Math.max(0, scrollerRect.left),
        top: Math.max(0, scrollerRect.top),
        width: Math.max(1, Math.min(window.innerWidth, scrollerRect.right) - Math.max(0, scrollerRect.left)),
        height: Math.max(1, Math.min(window.innerHeight, scrollerRect.bottom) - Math.max(0, scrollerRect.top)),
      };

      const point = (x: number, y: number) => {
        const p = engine.viewport.pageToCanvas(x, y);
        return {
          x: rect.left + (p.x * rect.width) / canvas.clientWidth,
          y: rect.top + (p.y * rect.height) / canvas.clientHeight,
        };
      };

      // Always anchor crop directly in-place on the uncropped image rect (zero detach/ghost).
      const display = panel === 'crop' ? { ...image, ...recropImageGeometry(image, FULL_IMAGE_CROP) } : image;
      const center = point(display.x + display.width / 2, display.y + display.height / 2);
      const radians = ((display.rotation || 0) * Math.PI) / 180;
      const right = point(
        display.x + display.width / 2 + Math.cos(radians) * (display.width / 2),
        display.y + display.height / 2 + Math.sin(radians) * (display.width / 2),
      );
      const bottom = point(
        display.x + display.width / 2 - Math.sin(radians) * (display.height / 2),
        display.y + display.height / 2 + Math.cos(radians) * (display.height / 2),
      );
      const width = Math.hypot(right.x - center.x, right.y - center.y) * 2;
      const height = Math.hypot(bottom.x - center.x, bottom.y - center.y) * 2;
      const angle = (Math.atan2(right.y - center.y, right.x - center.x) * 180) / Math.PI;
      const angleRadians = (angle * Math.PI) / 180;
      const boundWidth = Math.abs(Math.cos(angleRadians)) * width + Math.abs(Math.sin(angleRadians)) * height;
      const boundHeight = Math.abs(Math.sin(angleRadians)) * width + Math.abs(Math.cos(angleRadians)) * height;

      const boundTop = center.y - boundHeight / 2;
      const boundBottom = center.y + boundHeight / 2;

      // Standard image controls placement (preserving existing sticky & rotation-handle avoidance).
      const controlWidth = panel === 'opacity' ? 252 : 238;
      const placement = resolveImageToolbarPlacement({
        boundTop,
        boundBottom,
        centerX: center.x,
        controlWidth,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        current: placementRef.current,
      });
      placementRef.current = placement;
      const rawTop = placement === 'below' ? boundBottom + 10 : placement === 'above' ? boundTop - 48 : center.y - 20;
      const top = rawTop < 76 && boundBottom + 58 < window.innerHeight ? boundBottom + 10 : rawTop;
      const aboveLeft = center.x + 24 + controlWidth <= window.innerWidth - 8
        ? center.x + 24
        : center.x - controlWidth - 24;
      const desiredLeft = placement === 'below' ? center.x - controlWidth / 2 : aboveLeft;

      // Crop toolbar placement: Below -> Above -> Pinned bottom-center inside scrollerRect (never 'side' over image).
      const headerBottom = Math.max(clipRect.top + 8, 76);
      const footerTop = Math.min(clipRect.top + clipRect.height - 8, window.innerHeight - 12);
      const visTop = Math.max(boundTop, clipRect.top);
      const visBottom = Math.min(boundBottom, clipRect.top + clipRect.height);
      const cropW = Math.min(cropToolbarSize.width, Math.max(220, clipRect.width - 16));
      const cropH = cropToolbarSize.height;
      let cropToolbarTop: number;
      if (visBottom + 12 + cropH <= footerTop) {
        cropToolbarTop = visBottom + 12;
      } else if (visTop - 12 - cropH >= headerBottom) {
        cropToolbarTop = visTop - 12 - cropH;
      } else {
        cropToolbarTop = Math.max(headerBottom, footerTop - cropH);
      }
      const cropToolbarLeft = Math.max(
        Math.max(8, clipRect.left + 8),
        Math.min(
          Math.min(window.innerWidth - cropW - 8, clipRect.left + clipRect.width - cropW - 8),
          center.x - cropW / 2,
        ),
      );

      const next: ImageControlPosition = {
        x: center.x - width / 2,
        y: center.y - height / 2,
        width,
        height,
        angle,
        top: Math.max(76, Math.min(window.innerHeight - 48, top)),
        left: Math.max(8, Math.min(window.innerWidth - controlWidth - 8, desiredLeft)),
        cropToolbarTop,
        cropToolbarLeft,
        opacity: image.opacity ?? 1,
        clipRect,
      };
      setPosition(previous => (
        previous
        && Math.abs(previous.x - next.x) < 0.25
        && Math.abs(previous.y - next.y) < 0.25
        && Math.abs(previous.width - next.width) < 0.25
        && Math.abs(previous.height - next.height) < 0.25
        && Math.abs(previous.angle - next.angle) < 0.1
        && Math.abs(previous.top - next.top) < 0.25
        && Math.abs(previous.left - next.left) < 0.25
        && Math.abs(previous.cropToolbarTop - next.cropToolbarTop) < 0.25
        && Math.abs(previous.cropToolbarLeft - next.cropToolbarLeft) < 0.25
        && previous.opacity === next.opacity
        && Math.abs(previous.clipRect.left - next.clipRect.left) < 0.5
        && Math.abs(previous.clipRect.top - next.clipRect.top) < 0.5
        && Math.abs(previous.clipRect.width - next.clipRect.width) < 0.5
        && Math.abs(previous.clipRect.height - next.clipRect.height) < 0.5
          ? previous
          : next
      ));
    };

    const scheduleUpdate = () => {
      if (disposed || frame) return;
      frame = requestAnimationFrame(update);
    };
    const onPointerMove = (event: PointerEvent) => {
      if (event.buttons > 0) scheduleUpdate();
    };

    const scroller = engine.drawing.getCanvasElement()?.closest<HTMLElement>('.notebook-viewport, [data-panvas-scroll-viewport]') ?? null;
    const resizeObserver = typeof ResizeObserver !== 'undefined' && scroller
      ? new ResizeObserver(scheduleUpdate)
      : null;
    if (resizeObserver && scroller) resizeObserver.observe(scroller);

    const unsubViewport = engine.viewport.subscribe(scheduleUpdate);
    const unsubSelection = engine.selection.subscribe(scheduleUpdate);
    const unsubMutation = engine.onSceneMutation(scheduleUpdate);
    window.addEventListener('resize', scheduleUpdate, { passive: true });
    window.addEventListener('scroll', scheduleUpdate, { passive: true });
    scroller?.addEventListener('scroll', scheduleUpdate, { passive: true });
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('pointerup', scheduleUpdate, { passive: true });
    update();
    return () => {
      disposed = true;
      if (frame) cancelAnimationFrame(frame);
      resizeObserver?.disconnect();
      unsubViewport();
      unsubSelection();
      unsubMutation();
      window.removeEventListener('resize', scheduleUpdate);
      window.removeEventListener('scroll', scheduleUpdate);
      scroller?.removeEventListener('scroll', scheduleUpdate);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', scheduleUpdate);
    };
  }, [cropToolbarSize.height, cropToolbarSize.width, engine, image, panel]);

  const notify = useCallback(() => {
    engine.drawing.redraw();
    engine.input.notifyChange();
  }, [engine]);
  const rotate = (degrees: number) => { engine.selection.rotateSelection(degrees); notify(); };
  const finishOpacity = useCallback(() => {
    const before = opacityStart.current;
    opacityStart.current = undefined;
    const after = image.opacity ?? 1;
    if (before === undefined || before === after) return;
    const apply = (opacity: number) => {
      const current = engine.images.getImages().find(item => item.id === image.id);
      if (current) current.opacity = opacity;
      notify();
    };
    engine.history.pushExecuted({ description: 'Change image opacity', execute: () => apply(after), undo: () => apply(before) });
    notify();
  }, [engine, image, notify]);

  // Only handle Escape for opacity panel here; ImageCropEditor owns Escape during Crop mode.
  useEffect(() => {
    if (panel !== 'opacity') return undefined;
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        finishOpacity();
        setPanel(null);
      }
    };
    document.addEventListener('keydown', escape);
    return () => document.removeEventListener('keydown', escape);
  }, [finishOpacity, panel]);

  if (!position) return null;
  const iconButton = 'flex h-8 items-center justify-center gap-1.5 rounded-md px-2 text-panvas-text-secondary transition-colors hover:bg-panvas-bg-hover hover:text-panvas-text-primary focus-ring';
  const iconOnlyButton = 'grid h-8 w-8 place-items-center rounded-md text-panvas-text-secondary transition-colors hover:bg-panvas-bg-hover hover:text-panvas-text-primary focus-ring';

  return createPortal(<div className="pointer-events-none fixed inset-0 z-[80]" onPointerDown={event => event.stopPropagation()}>
    {panel !== 'crop' && <div role="toolbar" aria-label="Image controls" className="panvas-overlay panvas-floating-surface pointer-events-auto fixed flex h-10 items-center gap-0.5 rounded-xl border border-panvas-border-subtle bg-panvas-bg-elevated px-1.5 shadow-xl" style={{ left: position.left, top: position.top }}>
      {panel === 'opacity' ? <>
        <SlidersHorizontal size={14} className="mx-1 text-panvas-text-tertiary" aria-hidden="true" />
        <span className="text-2xs font-medium text-panvas-text-secondary">Opacity</span>
        <input type="range" min="0" max="100" aria-label="Image opacity amount" title={`Opacity: ${Math.round(position.opacity * 100)}%`} value={Math.round(position.opacity * 100)} className="h-1 w-28 accent-panvas-accent-blue cursor-pointer"
          onPointerDown={event => { opacityStart.current = image.opacity ?? 1; safeSetPointerCapture(event.currentTarget, event.pointerId); }}
          onKeyDown={() => { opacityStart.current ??= image.opacity ?? 1; }} onKeyUp={finishOpacity} onBlur={finishOpacity}
          onChange={event => {
            const nextOpacity = Number(event.target.value) / 100;
            opacityStart.current ??= image.opacity ?? 1;
            image.opacity = nextOpacity;
            setPosition(prev => (prev ? { ...prev, opacity: nextOpacity } : prev));
            engine.drawing.redraw();
          }}
          onPointerUp={finishOpacity} onPointerCancel={finishOpacity} />
        <span className="w-8 text-right text-2xs tabular-nums text-panvas-text-tertiary">{Math.round(position.opacity * 100)}%</span>
        <button type="button" className={iconOnlyButton} aria-label="Close image opacity" title="Close" onClick={() => { finishOpacity(); setPanel(null); }}><X size={14} /></button>
      </> : <>
        <span className="grid h-7 w-7 place-items-center rounded-md bg-panvas-bg-secondary text-panvas-text-tertiary" aria-hidden="true"><ImageIcon size={14} /></span>
        <button ref={cropButton} type="button" className={iconButton} aria-label="Crop image" title="Crop" onClick={() => setPanel('crop')}><Crop size={14} /><span className="text-2xs font-medium">Crop</span></button>
        <button type="button" className={iconButton} aria-label="Rotate image left 90 degrees" title="Rotate left 90°" onClick={() => rotate(-90)}><RotateCcw size={14} /></button>
        <button type="button" className={iconButton} aria-label="Rotate image right 90 degrees" title="Rotate right 90°" onClick={() => rotate(90)}><RotateCw size={14} /></button>
        <div className="mx-0.5 h-4 border-l border-panvas-border-subtle" />
        <button type="button" className={iconButton} aria-label="Image opacity" title={`Opacity: ${Math.round(position.opacity * 100)}%`} aria-expanded={false} onClick={() => setPanel('opacity')}><SlidersHorizontal size={14} /><span className="text-2xs font-medium">{Math.round(position.opacity * 100)}%</span></button>
      </>}
    </div>}
    {panel === 'crop' && (
      <div
        data-panvas-crop-clip-host="true"
        className="pointer-events-none fixed overflow-hidden"
        style={{
          left: position.clipRect.left,
          top: position.clipRect.top,
          width: position.clipRect.width,
          height: position.clipRect.height,
        }}
      >
        <div
          className="absolute pointer-events-auto"
          style={{
            left: position.x - position.clipRect.left,
            top: position.y - position.clipRect.top,
            width: position.width,
            height: position.height,
            transform: `rotate(${position.angle}deg)`,
            transformOrigin: 'center center',
          }}
        >
          <ImageCropEditor
            image={image}
            engine={engine}
            angle={position.angle}
            renderedWidth={position.width}
            renderedHeight={position.height}
            toolbarPosition={{ left: position.cropToolbarLeft, top: position.cropToolbarTop }}
            onToolbarMeasure={handleCropToolbarMeasure}
            onClose={closeCrop}
          />
        </div>
      </div>
    )}
  </div>, document.body);
}
