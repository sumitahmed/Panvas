import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { NotebookEngine } from './engine/NotebookEngine';
import type { ImageObject } from './engine/drawingTypes';
import { imageAssetCache } from './engine/ImageAssetCache';
import { canvasRepository } from '@/repositories/CanvasRepository';
import { FULL_IMAGE_CROP, getImageCrop } from './engine/imageAppearance';
import { safeSetPointerCapture } from './engine/InputManager';

export type CropAspectPreset = 'free' | '1:1' | '4:3' | '16:9';

export interface NormalizedCropRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

type CropHandleId = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';
type DragMode = CropHandleId | 'move';

const ASPECT_PRESETS: ReadonlyArray<{ id: CropAspectPreset; label: string; ratio: number | null }> = [
  { id: 'free', label: 'Free', ratio: null },
  { id: '1:1', label: '1:1', ratio: 1 },
  { id: '4:3', label: '4:3', ratio: 4 / 3 },
  { id: '16:9', label: '16:9', ratio: 16 / 9 },
];

const HANDLE_BASE_DEG: Record<CropHandleId, number> = {
  e: 0,
  w: 0,
  se: 45,
  nw: 45,
  s: 90,
  n: 90,
  sw: 135,
  ne: 135,
};

function rotatedResizeCursor(handle: CropHandleId, angleDeg: number): string {
  const deg = (((HANDLE_BASE_DEG[handle] + angleDeg) % 180) + 180) % 180;
  if (deg < 22.5 || deg >= 157.5) return 'ew-resize';
  if (deg < 67.5) return 'nwse-resize';
  if (deg < 112.5) return 'ns-resize';
  return 'nesw-resize';
}

function clampCropRect(rect: NormalizedCropRect, minW: number, minH: number): NormalizedCropRect {
  const width = Math.max(minW, Math.min(1, rect.width));
  const height = Math.max(minH, Math.min(1, rect.height));
  const x = Math.max(0, Math.min(1 - width, rect.x));
  const y = Math.max(0, Math.min(1 - height, rect.y));
  return { x, y, width, height };
}

function presetCropRect(
  presetRatio: number,
  naturalWidth: number,
  naturalHeight: number,
  minW: number,
  minH: number,
): NormalizedCropRect {
  // Convert target visual pixel ratio to normalized source coordinate ratio.
  const normRatio = presetRatio * (naturalHeight / Math.max(1, naturalWidth));
  let width = 1;
  let height = 1;
  if (normRatio >= 1) {
    width = 1;
    height = 1 / normRatio;
  } else {
    height = 1;
    width = normRatio;
  }
  return clampCropRect(
    { x: (1 - width) / 2, y: (1 - height) / 2, width, height },
    minW,
    minH,
  );
}

function applyHandleDrag(
  mode: DragMode,
  dxNorm: number,
  dyNorm: number,
  start: NormalizedCropRect,
  minW: number,
  minH: number,
  lockedNormRatio: number | null,
): NormalizedCropRect {
  if (mode === 'move') {
    const x = Math.max(0, Math.min(1 - start.width, start.x + dxNorm));
    const y = Math.max(0, Math.min(1 - start.height, start.y + dyNorm));
    return { x, y, width: start.width, height: start.height };
  }

  let left = start.x;
  let right = start.x + start.width;
  let top = start.y;
  let bottom = start.y + start.height;

  const isW = mode.includes('w');
  const isE = mode.includes('e');
  const isN = mode.includes('n');
  const isS = mode.includes('s');

  if (isW) left = Math.max(0, Math.min(right - minW, left + dxNorm));
  if (isE) right = Math.min(1, Math.max(left + minW, right + dxNorm));
  if (isN) top = Math.max(0, Math.min(bottom - minH, top + dyNorm));
  if (isS) bottom = Math.min(1, Math.max(top + minH, bottom + dyNorm));

  if (lockedNormRatio !== null && lockedNormRatio > 0) {
    const isCorner = (isW || isE) && (isN || isS);
    if (isCorner) {
      const anchorX = isW ? start.x + start.width : start.x;
      const anchorY = isN ? start.y + start.height : start.y;
      const maxW = isW ? anchorX : 1 - anchorX;
      const maxH = isN ? anchorY : 1 - anchorY;
      const candW = Math.max(minW, Math.min(maxW, right - left));
      const candH = Math.max(minH, Math.min(maxH, bottom - top));
      let nextW: number;
      let nextH: number;
      if (Math.abs(dxNorm) >= Math.abs(dyNorm)) {
        nextW = candW;
        nextH = nextW / lockedNormRatio;
        if (nextH > maxH) {
          nextH = maxH;
          nextW = nextH * lockedNormRatio;
        }
      } else {
        nextH = candH;
        nextW = nextH * lockedNormRatio;
        if (nextW > maxW) {
          nextW = maxW;
          nextH = nextW / lockedNormRatio;
        }
      }
      nextW = Math.max(minW, Math.min(maxW, nextW));
      nextH = Math.max(minH, Math.min(maxH, nextH));
      left = isW ? anchorX - nextW : anchorX;
      right = isW ? anchorX : anchorX + nextW;
      top = isN ? anchorY - nextH : anchorY;
      bottom = isN ? anchorY : anchorY + nextH;
    } else if (isW || isE) {
      const centerY = start.y + start.height / 2;
      const nextW = right - left;
      let nextH = nextW / lockedNormRatio;
      const maxHalfH = Math.min(centerY, 1 - centerY);
      if (nextH / 2 > maxHalfH) {
        nextH = Math.max(minH, maxHalfH * 2);
        const adjW = nextH * lockedNormRatio;
        if (isW) left = right - adjW;
        else right = left + adjW;
      }
      top = Math.max(0, centerY - nextH / 2);
      bottom = Math.min(1, top + nextH);
    } else if (isN || isS) {
      const centerX = start.x + start.width / 2;
      const nextH = bottom - top;
      let nextW = nextH * lockedNormRatio;
      const maxHalfW = Math.min(centerX, 1 - centerX);
      if (nextW / 2 > maxHalfW) {
        nextW = Math.max(minW, maxHalfW * 2);
        const adjH = nextW / lockedNormRatio;
        if (isN) top = bottom - adjH;
        else bottom = top + adjH;
      }
      left = Math.max(0, centerX - nextW / 2);
      right = Math.min(1, left + nextW);
    }
  }

  return clampCropRect({ x: left, y: top, width: right - left, height: bottom - top }, minW, minH);
}

export function ImageCropEditor({
  image,
  engine,
  onClose,
  angle = 0,
  renderedWidth = 200,
  renderedHeight = 200,
  toolbarPosition,
  onToolbarMeasure,
}: {
  image: ImageObject;
  engine: NotebookEngine;
  onClose: () => void;
  angle?: number;
  renderedWidth?: number;
  renderedHeight?: number;
  toolbarPosition: { left: number; top: number };
  onToolbarMeasure?: (width: number, height: number) => void;
}) {
  const [crop, setCrop] = useState<NormalizedCropRect>(() => {
    const initial = getImageCrop(image);
    return { x: initial.x, y: initial.y, width: initial.width, height: initial.height };
  });
  const [preset, setPreset] = useState<CropAspectPreset>('free');
  const [naturalSize, setNaturalSize] = useState<{ width: number; height: number }>(() => {
    const cachedNat = imageAssetCache.getNaturalSize(image.fileId);
    if (cachedNat && cachedNat.width > 0 && cachedNat.height > 0) return cachedNat;
    return { width: Math.max(1, Math.round(image.width)), height: Math.max(1, Math.round(image.height)) };
  });
  const [sourceDrawable, setSourceDrawable] = useState<CanvasImageSource | null>(() => {
    const hit = imageAssetCache.getBestDrawable(image.fileId, 'original');
    return hit?.drawable ?? null;
  });
  const [fallbackUrl, setFallbackUrl] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [isHoveringHandle, setIsHoveringHandle] = useState(false);

  const surfaceRef = useRef<HTMLDivElement>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const busyRef = useRef(false);
  busyRef.current = busy;
  const activeDragRef = useRef<{
    mode: DragMode;
    startClientX: number;
    startClientY: number;
    startCrop: NormalizedCropRect;
  } | null>(null);

  const sourceReady = Boolean(sourceDrawable || fallbackUrl);
  const minW = Math.min(0.95, Math.max(8 / Math.max(1, naturalSize.width), 4 / Math.max(1, renderedWidth)));
  const minH = Math.min(0.95, Math.max(8 / Math.max(1, naturalSize.height), 4 / Math.max(1, renderedHeight)));

  // Load instant preview from ImageAssetCache first (zero flash on already-decoded images),
  // upgrading to original resolution or falling back to canvasRepository only if needed.
  useEffect(() => {
    let disposed = false;
    let objectUrl: string | undefined;

    const existing = imageAssetCache.getBestDrawable(image.fileId, 'original');
    if (existing?.drawable) {
      setSourceDrawable(existing.drawable);
      const nat = imageAssetCache.getNaturalSize(image.fileId);
      if (nat && nat.width > 0 && nat.height > 0) setNaturalSize(nat);
    }

    void (async () => {
      try {
        const original = await imageAssetCache.ensureOriginalLoaded(image.fileId);
        if (disposed) return;
        if (original) {
          setSourceDrawable(original);
          const nat = imageAssetCache.getNaturalSize(image.fileId);
          const fallbackW = 'naturalWidth' in original && typeof original.naturalWidth === 'number' && original.naturalWidth > 0
            ? original.naturalWidth
            : ('width' in original && typeof original.width === 'number' && original.width > 0 ? original.width : image.width || 1);
          const fallbackH = 'naturalHeight' in original && typeof original.naturalHeight === 'number' && original.naturalHeight > 0
            ? original.naturalHeight
            : ('height' in original && typeof original.height === 'number' && original.height > 0 ? original.height : image.height || 1);
          setNaturalSize(nat && nat.width > 0 && nat.height > 0 ? nat : { width: fallbackW, height: fallbackH });
          return;
        }
        const file = await canvasRepository.getImage(image.fileId);
        if (!file) throw new Error('Image source is unavailable.');
        if (disposed) return;
        objectUrl = URL.createObjectURL(new Blob([file.data], { type: file.mimeType }));
        const decoded = new Image();
        decoded.src = objectUrl;
        await decoded.decode();
        if (disposed) return;
        setFallbackUrl(objectUrl);
        setSourceDrawable(decoded);
        setNaturalSize({ width: decoded.naturalWidth || 1, height: decoded.naturalHeight || 1 });
      } catch (e) {
        if (!disposed && !existing?.drawable) {
          setError(e instanceof Error ? e.message : 'Could not load image.');
        }
      }
    })();

    return () => {
      disposed = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [image.fileId]);

  // Paint drawable onto the lightweight preview canvas (works for both ImageBitmap and HTMLImageElement).
  useLayoutEffect(() => {
    const canvas = previewCanvasRef.current;
    if (!canvas || !sourceDrawable) return;
    const dpr = Math.min(2, typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);
    const pw = Math.max(1, Math.min(2048, Math.round(renderedWidth * dpr)));
    const ph = Math.max(1, Math.min(2048, Math.round(renderedHeight * dpr)));
    canvas.width = pw;
    canvas.height = ph;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, pw, ph);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    try {
      ctx.drawImage(sourceDrawable, 0, 0, pw, ph);
    } catch {
      // Closed bitmap race; next decode updates preview
    }
    return () => {
      canvas.width = 0;
      canvas.height = 0;
    };
  }, [renderedHeight, renderedWidth, sourceDrawable]);

  // Report actual Crop toolbar size to FloatingImageControls for non-overlapping placement.
  useLayoutEffect(() => {
    const el = toolbarRef.current;
    if (!el || !onToolbarMeasure) return;
    const rect = el.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      onToolbarMeasure(rect.width, rect.height);
    }
  }, [crop, onToolbarMeasure, preset, sourceReady]);

  const apply = useCallback(async () => {
    if (!sourceReady || busyRef.current) return;
    setBusy(true);
    setError('');
    try {
      const normalized = clampCropRect(crop, minW, minH);
      if (!engine.selection.cropImage(image.id, normalized)) {
        throw new Error('The image is no longer editable.');
      }
      engine.input.notifyChange();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not crop image.');
    } finally {
      setBusy(false);
    }
  }, [crop, engine, image.id, minH, minW, onClose, sourceReady]);

  // Capture-phase keyboard handler: Enter applies; Escape cancels active drag first, else closes only when !busy.
  useEffect(() => {
    surfaceRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (activeDragRef.current) {
          const rollback = activeDragRef.current.startCrop;
          activeDragRef.current = null;
          setIsDragging(false);
          setCrop(rollback);
          return;
        }
        if (!busyRef.current) onClose();
        return;
      }
      if (event.key === 'Enter' && !event.shiftKey && !event.ctrlKey && !event.metaKey) {
        if (event.target instanceof HTMLButtonElement && event.target.dataset.cropAction === 'cancel') return;
        event.preventDefault();
        event.stopPropagation();
        void apply();
      }
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [apply, onClose]);

  const activePresetRatio = ASPECT_PRESETS.find(p => p.id === preset)?.ratio ?? null;
  const resolveLockedNormRatio = useCallback((shiftKey: boolean, start: NormalizedCropRect): number | null => {
    if (activePresetRatio !== null) {
      return activePresetRatio * (naturalSize.height / Math.max(1, naturalSize.width));
    }
    if (shiftKey && start.height > 0) {
      return start.width / start.height;
    }
    return null;
  }, [activePresetRatio, naturalSize.height, naturalSize.width]);

  const startPointerDrag = (mode: DragMode, event: React.PointerEvent<HTMLElement>) => {
    if (busy || !sourceReady) return;
    event.preventDefault();
    event.stopPropagation();
    safeSetPointerCapture(event.currentTarget, event.pointerId);
    activeDragRef.current = {
      mode,
      startClientX: event.clientX,
      startClientY: event.clientY,
      startCrop: { ...crop },
    };
    setIsDragging(true);
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLElement>) => {
    const drag = activeDragRef.current;
    if (!drag || !surfaceRef.current) return;
    const sw = Math.max(1, surfaceRef.current.offsetWidth);
    const sh = Math.max(1, surfaceRef.current.offsetHeight);
    const rad = (angle * Math.PI) / 180;
    const dx = event.clientX - drag.startClientX;
    const dy = event.clientY - drag.startClientY;
    const localDx = (dx * Math.cos(rad) + dy * Math.sin(rad)) / sw;
    const localDy = (-dx * Math.sin(rad) + dy * Math.cos(rad)) / sh;
    const lockedRatio = drag.mode === 'move' ? null : resolveLockedNormRatio(event.shiftKey, drag.startCrop);
    setCrop(applyHandleDrag(drag.mode, localDx, localDy, drag.startCrop, minW, minH, lockedRatio));
  };

  const endPointerDrag = () => {
    if (!activeDragRef.current) return;
    activeDragRef.current = null;
    setIsDragging(false);
  };

  const nudgeByKeys = (mode: DragMode, event: React.KeyboardEvent) => {
    if (!event.key.startsWith('Arrow')) return;
    event.preventDefault();
    event.stopPropagation();
    const step = event.altKey ? 0.002 : event.shiftKey ? 0.05 : 0.01;
    const dx = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0;
    const dy = event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0;
    const lockedRatio = mode === 'move' ? null : resolveLockedNormRatio(false, crop);
    setCrop(prev => applyHandleDrag(mode, dx, dy, prev, minW, minH, lockedRatio));
  };

  const selectPreset = (nextPreset: CropAspectPreset) => {
    setPreset(nextPreset);
    const item = ASPECT_PRESETS.find(p => p.id === nextPreset);
    if (item?.ratio) {
      setCrop(presetCropRect(item.ratio, naturalSize.width, naturalSize.height, minW, minH));
    }
  };

  const resetCrop = () => {
    setPreset('free');
    setCrop({ ...FULL_IMAGE_CROP });
  };

  const leftPct = crop.x * 100;
  const topPct = crop.y * 100;
  const widthPct = crop.width * 100;
  const heightPct = crop.height * 100;
  const rightPct = Math.max(0, 100 - leftPct - widthPct);
  const bottomPct = Math.max(0, 100 - topPct - heightPct);

  const cropPxW = Math.max(1, Math.round(crop.width * naturalSize.width));
  const cropPxH = Math.max(1, Math.round(crop.height * naturalSize.height));
  const cropPctW = Math.round(crop.width * 100);
  const cropPctH = Math.round(crop.height * 100);
  const showThirdsGrid = isDragging || isHoveringHandle;
  const imageOpacity = Math.max(0, Math.min(1, image.opacity ?? 1));

  const renderHandleVisual = (handle: CropHandleId) => {
    const isCorner = handle.length === 2;
    if (isCorner) {
      const borderClasses =
        handle === 'nw' ? 'border-t-[3px] border-l-[3px] rounded-tl-[3px]'
        : handle === 'ne' ? 'border-t-[3px] border-r-[3px] rounded-tr-[3px]'
        : handle === 'sw' ? 'border-b-[3px] border-l-[3px] rounded-bl-[3px]'
        : 'border-b-[3px] border-r-[3px] rounded-br-[3px]';
      return (
        <span
          aria-hidden="true"
          className={`pointer-events-none block h-4 w-4 border-panvas-accent-blue [.theme-ink_&]:border-panvas-text-primary drop-shadow-[0_0_1px_rgba(0,0,0,0.65)] ${borderClasses}`}
        />
      );
    }
    const isHorizontal = handle === 'n' || handle === 's';
    return (
      <span
        aria-hidden="true"
        className={`pointer-events-none block rounded-full border border-panvas-accent-blue bg-panvas-bg-elevated shadow-sm [.theme-ink_&]:border-panvas-text-primary ${
          isHorizontal ? 'h-[5px] w-6' : 'h-6 w-[5px]'
        }`}
      />
    );
  };

  const handlePositionStyle = (handle: CropHandleId): React.CSSProperties => {
    const cx = handle.includes('w') ? leftPct : handle.includes('e') ? leftPct + widthPct : leftPct + widthPct / 2;
    const cy = handle.includes('n') ? topPct : handle.includes('s') ? topPct + heightPct : topPct + heightPct / 2;
    return {
      left: `${cx}%`,
      top: `${cy}%`,
      cursor: rotatedResizeCursor(handle, angle),
    };
  };

  return (
    <div
      ref={surfaceRef}
      tabIndex={-1}
      className="absolute inset-0 pointer-events-auto select-none"
      role="group"
      aria-label="Crop image"
      onPointerDown={e => e.stopPropagation()}
    >
      {/* Full uncropped source preview with image opacity */}
      <canvas
        ref={previewCanvasRef}
        aria-label="Original image crop preview"
        className="pointer-events-none absolute inset-0 h-full w-full"
        style={{ opacity: imageOpacity }}
      />

      {/* 4 lightweight dim scrim rectangles around the active crop region (no giant boxShadow overdraw) */}
      <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
        <div
          className="absolute left-0 right-0 top-0 bg-[rgb(25_28_29/0.45)] dark:bg-black/58 [.theme-ink_&]:bg-[rgb(43_41_36/0.48)]"
          style={{ height: `${topPct}%` }}
        />
        <div
          className="absolute left-0 right-0 bottom-0 bg-[rgb(25_28_29/0.45)] dark:bg-black/58 [.theme-ink_&]:bg-[rgb(43_41_36/0.48)]"
          style={{ height: `${bottomPct}%` }}
        />
        <div
          className="absolute left-0 bg-[rgb(25_28_29/0.45)] dark:bg-black/58 [.theme-ink_&]:bg-[rgb(43_41_36/0.48)]"
          style={{ top: `${topPct}%`, height: `${heightPct}%`, width: `${leftPct}%` }}
        />
        <div
          className="absolute right-0 bg-[rgb(25_28_29/0.45)] dark:bg-black/58 [.theme-ink_&]:bg-[rgb(43_41_36/0.48)]"
          style={{ top: `${topPct}%`, height: `${heightPct}%`, width: `${rightPct}%` }}
        />
      </div>

      {/* Crisp unclipped crop frame + draggable interior pan target */}
      <div
        role="button"
        tabIndex={0}
        aria-label="Move crop region"
        title="Drag to move crop area · Arrow keys to nudge"
        data-panvas-crop-interior="true"
        className={`absolute border-[1.5px] border-panvas-accent-blue [.theme-ink_&]:border-panvas-text-primary shadow-[0_0_0_1px_rgba(255,255,253,0.85)] dark:shadow-[0_0_0_1px_rgba(0,0,0,0.7)] touch-none focus-ring ${
          isDragging ? 'cursor-grabbing' : 'cursor-grab'
        }`}
        style={{
          left: `${leftPct}%`,
          top: `${topPct}%`,
          width: `${widthPct}%`,
          height: `${heightPct}%`,
        }}
        onPointerDown={e => startPointerDrag('move', e)}
        onPointerMove={handlePointerMove}
        onPointerUp={endPointerDrag}
        onPointerCancel={endPointerDrag}
        onLostPointerCapture={endPointerDrag}
        onKeyDown={e => nudgeByKeys('move', e)}
      >
        {showThirdsGrid && (
          <div className="pointer-events-none absolute inset-0" aria-hidden="true">
            {[1, 2].map(n => (
              <React.Fragment key={n}>
                <div
                  className="absolute inset-y-0 border-l border-white/65 dark:border-white/50 shadow-[0_0_1px_rgba(0,0,0,0.35)]"
                  style={{ left: `${(n * 100) / 3}%` }}
                />
                <div
                  className="absolute inset-x-0 border-t border-white/65 dark:border-white/50 shadow-[0_0_1px_rgba(0,0,0,0.35)]"
                  style={{ top: `${(n * 100) / 3}%` }}
                />
              </React.Fragment>
            ))}
          </div>
        )}
      </div>

      {/* 4 corner L-brackets + 4 edge pill bars with generous hit targets */}
      {(['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as const).map(handle => {
        const isCorner = handle.length === 2;
        const isHorizontal = handle === 'n' || handle === 's';
        const hitSizeClass = isCorner
          ? 'h-7 w-7 [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:w-11'
          : isHorizontal
            ? 'h-6 w-8 [@media(pointer:coarse)]:h-9 [@media(pointer:coarse)]:w-11'
            : 'h-8 w-6 [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:w-9';
        return (
          <button
            key={handle}
            type="button"
            aria-label={`Crop ${handle}`}
            title="Drag to crop · Shift to lock ratio · Arrow keys to adjust"
            disabled={busy || !sourceReady}
            data-panvas-crop-handle={handle}
            className={`absolute z-10 grid place-items-center -translate-x-1/2 -translate-y-1/2 bg-transparent focus-ring touch-none ${hitSizeClass}`}
            style={handlePositionStyle(handle)}
            onPointerEnter={() => setIsHoveringHandle(true)}
            onPointerLeave={() => setIsHoveringHandle(false)}
            onPointerDown={e => startPointerDrag(handle, e)}
            onPointerMove={handlePointerMove}
            onPointerUp={endPointerDrag}
            onPointerCancel={endPointerDrag}
            onLostPointerCapture={endPointerDrag}
            onKeyDown={e => nudgeByKeys(handle, e)}
          >
            {renderHandleVisual(handle)}
          </button>
        );
      })}

      {/* Non-overlapping Crop toolbar with presets, live dimensions readout, Reset, Cancel, Apply */}
      {createPortal(
        <div
          ref={toolbarRef}
          role="toolbar"
          aria-label="Crop mode"
          onPointerDown={e => e.stopPropagation()}
          className="panvas-overlay panvas-floating-surface pointer-events-auto fixed z-[90] flex flex-wrap items-center gap-1.5 rounded-xl border border-panvas-border-subtle bg-panvas-bg-elevated px-2.5 py-1.5 text-xs text-panvas-text-primary shadow-xl"
          style={toolbarPosition}
        >
          <div className="flex items-center gap-0.5 rounded-lg bg-panvas-bg-secondary p-0.5" role="group" aria-label="Crop aspect ratio">
            {ASPECT_PRESETS.map(item => (
              <button
                key={item.id}
                type="button"
                aria-pressed={preset === item.id}
                onClick={() => selectPreset(item.id)}
                className={`rounded-md px-1.5 py-0.5 text-2xs font-medium transition-colors focus-ring ${
                  preset === item.id
                    ? 'bg-panvas-bg-active text-panvas-text-primary ring-1 ring-panvas-border-strong'
                    : 'text-panvas-text-secondary hover:bg-panvas-bg-hover hover:text-panvas-text-primary'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>

          <span
            data-panvas-crop-readout="true"
            className="px-1 text-2xs tabular-nums text-panvas-text-secondary"
          >
            {cropPxW} × {cropPxH} px · {cropPctW}% × {cropPctH}%
          </span>

          <div className="h-4 border-l border-panvas-border-subtle" aria-hidden="true" />

          <button
            type="button"
            disabled={busy}
            onClick={resetCrop}
            className="rounded-md px-2 py-1 text-panvas-text-secondary hover:bg-panvas-bg-hover hover:text-panvas-text-primary disabled:opacity-40 focus-ring"
          >
            Reset
          </button>
          <button
            type="button"
            data-crop-action="cancel"
            disabled={busy}
            onClick={onClose}
            className="rounded-md px-2 py-1 text-panvas-text-secondary hover:bg-panvas-bg-hover hover:text-panvas-text-primary disabled:opacity-40 focus-ring"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={!sourceReady || busy}
            onClick={() => void apply()}
            className="rounded-md bg-panvas-accent-blue px-2.5 py-1 font-medium text-white dark:text-[#191c1d] [.theme-ink_&]:bg-[rgb(var(--text-primary))] [.theme-ink_&]:text-[rgb(var(--bg-elevated))] disabled:opacity-40 focus-ring"
          >
            Apply
          </button>
        </div>,
        document.body,
      )}

      {(!sourceReady || error) && (
        <p
          role={error ? 'alert' : 'status'}
          className="absolute left-2 top-2 rounded-md border border-panvas-border-subtle bg-panvas-bg-elevated px-2.5 py-1.5 text-xs text-panvas-text-primary shadow-md"
        >
          {error || 'Loading image...'}
        </p>
      )}
    </div>
  );
}
