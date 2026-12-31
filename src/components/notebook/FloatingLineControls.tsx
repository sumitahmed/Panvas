import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import type { NotebookEngine } from './engine/NotebookEngine';
import type { Shape } from './engine/drawingTypes';
import { buildLineStyleGeometry, LINE_STYLES } from './engine/lineStyleGeometry';

export function FloatingLineControls({ engine, shape }: { engine: NotebookEngine; shape: Shape }) {
  const [position, setPosition] = useState<{ left: number; top: number; style: string }>();

  useEffect(() => {
    let rafId = 0;
    const compute = () => {
      rafId = 0;
      const canvas = engine.drawing.getCanvasElement();
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      if (!(rect.width > 0 && rect.height > 0 && canvas.clientWidth > 0 && canvas.clientHeight > 0)) return;
      const liveShape = engine.shapes.getShapes().find(s => s.id === shape.id) ?? shape;
      const bounds = buildLineStyleGeometry(liveShape).bounds;
      const p = engine.viewport.pageToCanvas(bounds.x + bounds.width / 2, bounds.y);
      const scaleX = rect.width / canvas.clientWidth;
      const scaleY = rect.height / canvas.clientHeight;
      const next = {
        left: Math.max(8, Math.min(window.innerWidth - 260, rect.left + p.x * scaleX - 126)),
        top: Math.max(8, Math.min(window.innerHeight - 48, rect.top + p.y * scaleY - 46)),
        style: liveShape.lineStyle ?? 'solid',
      };
      setPosition(previous => (
        previous
        && Math.abs(previous.left - next.left) < 0.5
        && Math.abs(previous.top - next.top) < 0.5
        && previous.style === next.style
          ? previous
          : next
      ));
    };

    const schedule = () => {
      if (rafId) return;
      rafId = requestAnimationFrame(compute);
    };

    schedule();
    const canvas = engine.drawing.getCanvasElement();
    const scroller = canvas?.closest<HTMLElement>('.notebook-viewport, [data-panvas-scroll-viewport]') ?? null;
    const onPointerMove = (e: PointerEvent) => { if (e.buttons > 0) schedule(); };
    const unsubSel = engine.selection.subscribe(schedule);
    const unsubVp = engine.viewport.subscribe(schedule);
    const unsubHist = engine.history.subscribe(schedule);
    scroller?.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule, { passive: true });
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('pointerup', schedule, { passive: true });

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      unsubSel();
      unsubVp();
      unsubHist();
      scroller?.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', schedule);
    };
  }, [engine, shape]);

  if (!position) return null;
  return createPortal(<div role="toolbar" aria-label="Line style" onPointerDown={e => e.stopPropagation()} className="panvas-overlay panvas-floating-surface fixed z-[80] flex items-center gap-1 rounded-lg border border-panvas-border-subtle bg-panvas-bg-elevated p-1 shadow-lg" style={{ left: position.left, top: position.top }}>
    {LINE_STYLES.map(style => {
      const g = buildLineStyleGeometry({ ...shape, x: 4, y: 12, width: 28, height: 0, rotation: 0, strokeWidth: 1.5, shapeType: 'line', lineStyle: style });
      return <button key={style} type="button" title={style} aria-label={`${style} line`} aria-pressed={position.style === style} onClick={() => engine.selection.changeLineStyle(style)} className={`h-8 w-9 rounded-md focus-ring ${position.style === style ? 'bg-panvas-bg-active text-panvas-accent-blue' : 'text-panvas-text-secondary hover:bg-panvas-bg-hover'}`}>
        <svg viewBox="0 0 36 24" aria-hidden="true"><g fill="none" stroke="currentColor" strokeWidth="1.5">{g.paths.map((path, i) => <polyline key={i} points={path.map(p => `${p.x},${p.y}`).join(' ')} />)}{g.dots.map((p, i) => <circle key={i} cx={p.x} cy={p.y} r={g.radius} fill="currentColor" />)}</g></svg>
      </button>;
    })}
  </div>, document.body);
}
