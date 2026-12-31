/**
 * Forwards wheel events that land on non-scrollable workspace chrome (floating
 * toolbars, top/bottom bars, status bar, margins, overlays) to the active
 * document scroll viewport.
 *
 * Particularly important for stylus barrel buttons mapped to Scroll Up / Scroll
 * Down on Windows: Windows injects WM_MOUSEWHEEL at the last cursor position,
 * which frequently rests over a toolbar or edge after switching tools or
 * lifting the pen. Independent scrollable panels (sidebars, inspectors, modals,
 * AI chat, menus, scrollable text boxes) keep their own native scrolling.
 */

const INDEPENDENT_OVERLAY_SELECTOR = [
  '[role="dialog"]',
  '[aria-modal="true"]',
  '[role="menu"]',
  '[role="listbox"]',
  '[data-panvas-ai-root]',
  '.panvas-ai-root',
  '[data-notebook-context-menu="true"]',
  '[aria-label="Crop mode"]',
].join(', ');

function isIndependentlyScrollable(el: HTMLElement, deltaY: number, deltaX: number): boolean {
  if (el === document.body || el === document.documentElement) return false;
  const style = window.getComputedStyle(el);
  const canScrollY = (style.overflowY === 'auto' || style.overflowY === 'scroll' || style.overflowY === 'overlay')
    && el.scrollHeight > el.clientHeight + 2;
  const canScrollX = (style.overflowX === 'auto' || style.overflowX === 'scroll' || style.overflowX === 'overlay')
    && el.scrollWidth > el.clientWidth + 2;
  if (Math.abs(deltaY) >= Math.abs(deltaX) && canScrollY) return true;
  if (Math.abs(deltaX) > Math.abs(deltaY) && canScrollX) return true;
  return canScrollY || canScrollX;
}

export interface WorkspaceWheelFallbackOptions {
  /** When true, vertical mouse/stylus wheel maps to horizontal page scroll. */
  isHorizontal?: () => boolean;
  /** Optional callback invoked when a wheel event is forwarded (e.g. markNavigationActivity). */
  onForwardedScroll?: () => void;
}

export function shouldForwardWorkspaceWheel(
  target: EventTarget | null,
  scroller: HTMLElement | null,
  deltaY: number,
  deltaX: number,
): boolean {
  if (!scroller) return false;
  if (!(target instanceof Node)) return true;
  if (scroller.contains(target)) return false;

  const startEl = target instanceof HTMLElement ? target : target.parentElement;
  if (!startEl) return true;
  if (startEl.closest(INDEPENDENT_OVERLAY_SELECTOR)) return false;

  let node: HTMLElement | null = startEl;
  while (node && node !== document.body && node !== document.documentElement) {
    if (node === scroller) return false;
    if (isIndependentlyScrollable(node, deltaY, deltaX)) return false;
    node = node.parentElement;
  }
  return true;
}

export function installWorkspaceWheelFallback(
  getScroller: () => HTMLElement | null,
  options: WorkspaceWheelFallbackOptions = {},
): () => void {
  if (typeof window === 'undefined') return () => {};

  const onWindowWheel = (e: WheelEvent) => {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey) return;
    if (e.deltaX === 0 && e.deltaY === 0) return;
    const scroller = getScroller();
    if (!scroller || !scroller.isConnected) return;
    if (!shouldForwardWorkspaceWheel(e.target, scroller, e.deltaY, e.deltaX)) return;

    const horizontal = Boolean(options.isHorizontal?.());
    const scaleY = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? scroller.clientHeight : 1;
    const scaleX = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? scroller.clientWidth : 1;
    const dy = e.deltaY * scaleY;
    const dx = e.deltaX * scaleX;

    if (horizontal && dy !== 0 && Math.abs(dx) < Math.abs(dy)) {
      if (scroller.scrollWidth <= scroller.clientWidth + 1) return;
      e.preventDefault();
      scroller.scrollLeft += dy;
      options.onForwardedScroll?.();
      return;
    }

    const canMoveY = dy !== 0 && scroller.scrollHeight > scroller.clientHeight + 1;
    const canMoveX = dx !== 0 && scroller.scrollWidth > scroller.clientWidth + 1;
    if (!canMoveY && !canMoveX) return;

    e.preventDefault();
    scroller.scrollBy({
      top: canMoveY ? dy : 0,
      left: canMoveX ? dx : 0,
      behavior: 'auto',
    });
    options.onForwardedScroll?.();
  };

  window.addEventListener('wheel', onWindowWheel, { passive: false });
  return () => window.removeEventListener('wheel', onWindowWheel);
}
