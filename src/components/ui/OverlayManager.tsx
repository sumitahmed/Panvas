import React, { createContext, useContext, useEffect, useId, useLayoutEffect, useState, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useIsMobileViewport } from '@/hooks/useIsMobileViewport';
import { useIsCompactTouchViewport } from '@/hooks/useIsCompactTouchViewport';

interface OverlayManagerProps {
  children: React.ReactNode;
  isOpen: boolean;
  onClose: () => void;
  onEscape?: () => void;
  initialFocus?: string;
  anchorRef: React.RefObject<HTMLElement | null>;
  anchorRect?: () => DOMRect | null;
  boundaryRect?: () => { top: number; right: number; bottom: number; left: number } | null;
  placement?: 'bottom-start' | 'bottom-end' | 'top-start' | 'top-end';
  offset?: { x: number; y: number };
  asSheet?: boolean;
  sheetTitle?: string;
  exclusiveGroup?: 'documentation';
  zIndex?: number;
}

const ParentOverlayContext = createContext<string | null>(null);

function isInOverlay(target: EventTarget | null, overlayId: string): boolean {
  let overlay = target instanceof Element ? target.closest<HTMLElement>('[data-panvas-overlay-id]') : null;
  while (overlay) {
    if (overlay.dataset.panvasOverlayId === overlayId) return true;
    const parentId = overlay.dataset.panvasOverlayParent;
    overlay = parentId ? document.querySelector<HTMLElement>(`[data-panvas-overlay-id="${CSS.escape(parentId)}"]`) : null;
  }
  return false;
}

export function OverlayManager({ 
  children, 
  isOpen, 
  onClose, 
  onEscape,
  initialFocus,
  anchorRef, 
  anchorRect,
  boundaryRect,
  placement = 'bottom-start',
  offset = { x: 0, y: 4 },
  asSheet = false,
  sheetTitle,
  exclusiveGroup,
  zIndex = 60,
}: OverlayManagerProps) {
  const isPhone = useIsMobileViewport();
  // Landscape phones and small touch tablets read menus as sheets too; wide
  // screens and desktop windows keep the anchored panel.
  const compactTouchViewport = useIsCompactTouchViewport();
  const shouldUseSheet = (isPhone || compactTouchViewport) && asSheet;
  const overlayRef = useRef<HTMLDivElement>(null);
  const overlayId = useId();
  const parentOverlayId = useContext(ParentOverlayContext);
  const [position, setPosition] = useState({ top: -9999, left: -9999, maxWidth: 0, maxHeight: 0 });
  const positioned = position.top !== -9999;
  useEffect(() => {
    if (!isOpen || !positioned || !initialFocus) return;
    const element = overlayRef.current?.querySelector<HTMLElement>(initialFocus) ?? overlayRef.current?.querySelector<HTMLElement>('button,[tabindex="0"]');
    element?.focus({ preventScroll: true });
  }, [isOpen, positioned, initialFocus]);

  useEffect(() => {
    if (!isOpen || !exclusiveGroup) return;
    const closeOther = (event: Event) => { if ((event as CustomEvent).detail !== overlayId) onClose(); };
    document.dispatchEvent(new CustomEvent('panvas:documentation-menu', { detail: overlayId }));
    document.addEventListener('panvas:documentation-menu', closeOther);
    return () => document.removeEventListener('panvas:documentation-menu', closeOther);
  }, [isOpen, exclusiveGroup, overlayId]);

  useLayoutEffect(() => {
    if (!isOpen) return;

    let rafId: number | null = null;
    let lastWrittenMaxWidth = -1;
    let lastWrittenMaxHeight = -1;

    const updatePosition = () => {
      const anchor = anchorRef.current;
      const overlay = overlayRef.current;
      if (!anchor || !overlay) return;
      
      const targetRect = anchorRect?.() ?? anchor.getBoundingClientRect();
      const viewport = window.visualViewport;
      const viewportPadding = 12;
      const safeStyle = getComputedStyle(overlay);
      const safe = (edge: string) => parseFloat(safeStyle.getPropertyValue(`--panvas-overlay-safe-${edge}`)) || 0;
      const boundary = boundaryRect?.();
      const viewportLeft = Math.max(boundary?.left ?? 0, (viewport?.offsetLeft ?? 0) + safe('left')) + viewportPadding;
      const viewportTop = Math.max(boundary?.top ?? 0, (viewport?.offsetTop ?? 0) + safe('top')) + viewportPadding;
      const viewportRight = Math.min(boundary?.right ?? Infinity, (viewport?.offsetLeft ?? 0) + (viewport?.width ?? window.innerWidth) - safe('right')) - viewportPadding;
      let viewportBottom = (viewport?.offsetTop ?? 0) + (viewport?.height ?? window.innerHeight) - safe('bottom') - viewportPadding;
      if (boundary) viewportBottom = Math.min(viewportBottom, boundary.bottom - viewportPadding);
      const dock = document.querySelector<HTMLElement>('.panvas-mobile-tool-dock');
      if (dock && dock.getBoundingClientRect().height > 0) viewportBottom = Math.min(viewportBottom, dock.getBoundingClientRect().top - 8);
      const viewportWidth = viewport?.width ?? window.innerWidth;
      // Sheets span the visual viewport edge to edge; anchored panels clamp
      // beside their trigger.
      const maxWidth = shouldUseSheet ? Math.max(0, viewportWidth) : Math.max(0, viewportRight - viewportLeft);
      if (Math.abs(lastWrittenMaxWidth - maxWidth) >= 0.5) {
        overlay.style.maxWidth = `${maxWidth}px`;
        lastWrittenMaxWidth = maxWidth;
      }
      const overlayRect = overlay.getBoundingClientRect();
      const content = overlay.firstElementChild as HTMLElement | null;
      const naturalHeight = Math.max(overlay.scrollHeight, content ? content.scrollHeight + content.offsetHeight - content.clientHeight : 0);
      const anchorTop = Math.max(viewportTop, Math.min(targetRect.top, viewportBottom));
      const anchorBottom = Math.max(viewportTop, Math.min(targetRect.bottom, viewportBottom));
      const spaceBelow = Math.max(0, viewportBottom - anchorBottom - offset.y);
      const spaceAbove = Math.max(0, anchorTop - offset.y - viewportTop);
      const prefersBottom = placement.startsWith('bottom');
      const shouldOpenBelow = prefersBottom
        ? spaceBelow >= naturalHeight || spaceBelow >= spaceAbove
        : !(spaceAbove >= naturalHeight || spaceAbove > spaceBelow);
      const maxHeight = shouldUseSheet ? Math.max(0, viewportBottom - viewportTop) : shouldOpenBelow ? spaceBelow : spaceAbove;
      // Constrain the rendered panel itself before positioning it. Clamping
      // only the positioning math leaves tall children behind the tool dock.
      if (Math.abs(lastWrittenMaxHeight - maxHeight) >= 0.5 || (!shouldUseSheet && naturalHeight > maxHeight)) {
        overlay.style.minHeight = '0px';
        overlay.style.maxHeight = `${maxHeight}px`;
        overlay.style.setProperty('--panvas-overlay-max-height', `${maxHeight}px`);
        lastWrittenMaxHeight = maxHeight;
      }
      const overlayHeight = overlay.getBoundingClientRect().height;
      const top = shouldUseSheet ? viewportBottom - overlayHeight : shouldOpenBelow ? anchorBottom + offset.y : anchorTop - overlayHeight - offset.y;

      // Horizontal placement
      const preferredLeft = placement.endsWith('start') ? targetRect.left + offset.x : targetRect.right - overlayRect.width + offset.x;
      const left = shouldUseSheet
        ? (viewport?.offsetLeft ?? 0)
        : Math.max(viewportLeft, Math.min(preferredLeft, viewportRight - overlayRect.width));
      setPosition(previous => (
        Math.abs(previous.top - top) < 0.5
        && Math.abs(previous.left - left) < 0.5
        && Math.abs(previous.maxWidth - maxWidth) < 0.5
        && Math.abs(previous.maxHeight - maxHeight) < 0.5
      ) ? previous : { top, left, maxWidth, maxHeight });
    };

    const scheduleUpdate = () => {
      if (rafId !== null) return;
      rafId = requestAnimationFrame(() => {
        rafId = null;
        updatePosition();
      });
    };

    updatePosition();
    const resizeObserver = new ResizeObserver(scheduleUpdate);
    if (overlayRef.current) resizeObserver.observe(overlayRef.current);
    if (anchorRef.current) resizeObserver.observe(anchorRef.current);
    const dock = document.querySelector('.panvas-mobile-tool-dock');
    if (dock) resizeObserver.observe(dock);
    const onScroll = (event: Event) => {
      // Internal menu scrolling must not reposition its own panel.
      if (event.target instanceof Node && overlayRef.current?.contains(event.target)) return;
      scheduleUpdate();
    };
    window.addEventListener('resize', scheduleUpdate, { passive: true });
    window.addEventListener('scroll', onScroll, { capture: true, passive: true });
    window.visualViewport?.addEventListener('resize', scheduleUpdate, { passive: true });
    window.visualViewport?.addEventListener('scroll', scheduleUpdate, { passive: true });
    if (anchorRect) document.addEventListener('selectionchange', scheduleUpdate);

    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      window.removeEventListener('resize', scheduleUpdate);
      window.removeEventListener('scroll', onScroll, true);
      window.visualViewport?.removeEventListener('resize', scheduleUpdate);
      window.visualViewport?.removeEventListener('scroll', scheduleUpdate);
      if (anchorRect) document.removeEventListener('selectionchange', scheduleUpdate);
      resizeObserver.disconnect();
    };
  }, [isOpen, anchorRef, anchorRect, boundaryRect, placement, offset.x, offset.y, shouldUseSheet]);

  useEffect(() => {
    if (!isOpen) return;

    const handleClickOutside = (e: MouseEvent | PointerEvent) => {
      if (
        overlayRef.current &&
        !overlayRef.current.contains(e.target as Node) &&
        !isInOverlay(e.target, overlayId) &&
        anchorRef.current &&
        !anchorRef.current.contains(e.target as Node)
      ) {
        onClose();
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      // Formatting commands return focus to ProseMirror, which prevents the
      // browser's default Escape behavior even when no editor command runs.
      // An owned editor menu must still close; nested menu handlers retain
      // their own consumed Escape events.
      const editorEscape = onEscape && e.target instanceof Element && e.target.closest('.ProseMirror[contenteditable="true"]');
      if (e.key === 'Escape' && (!e.defaultPrevented || editorEscape)) {
        e.preventDefault(); e.stopPropagation();
        onClose();
        onEscape?.();
      }
    };

    document.addEventListener('pointerdown', handleClickOutside);
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handleClickOutside);
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, onClose, onEscape, anchorRef, overlayId]);

  if (!isOpen) return null;

  return createPortal(
    <div
      ref={overlayRef}
      data-panvas-overlay-id={overlayId}
      data-panvas-overlay-parent={parentOverlayId ?? undefined}
      data-overlay-mode={shouldUseSheet ? 'sheet' : 'popover'}
      className={`panvas-overlay panvas-anchored-overlay fixed min-h-0 overflow-auto overscroll-contain ${shouldUseSheet ? 'panvas-mobile-sheet' : ''}`}
      style={{
        top: position.top,
        left: position.left,
        bottom: 'auto',
        minHeight: 0,
        maxWidth: position.top === -9999 ? 'calc(100dvw - 24px)' : position.maxWidth,
        maxHeight: position.top === -9999 ? 'calc(100dvh - 24px)' : position.maxHeight,
        ['--panvas-overlay-max-height' as string]: position.top === -9999 ? 'calc(100dvh - 24px)' : `${position.maxHeight}px`,
        visibility: position.top === -9999 ? 'hidden' : 'visible',
        zIndex,
      }}
    >
      <ParentOverlayContext.Provider value={overlayId}>
        {shouldUseSheet && (
          <div className="panvas-sheet-header flex shrink-0 items-center justify-between gap-2 border-b border-panvas-border-subtle px-3 py-1.5">
            <div className="flex min-w-0 items-center gap-2">
              <span aria-hidden="true" className="h-1 w-9 shrink-0 rounded-full bg-panvas-border-strong/60" />
              {sheetTitle ? <span className="truncate text-xs font-semibold text-panvas-text-secondary">{sheetTitle}</span> : null}
            </div>
            <button type="button" onClick={onClose} className="panvas-sheet-close" aria-label="Close panel">Done</button>
          </div>
        )}
        {children}
      </ParentOverlayContext.Provider>
    </div>,
    document.body
  );
}
