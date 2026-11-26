import type React from 'react';
import { Brush, Eraser, Highlighter, Pencil, PenTool } from 'lucide-react';

export type WritingToolIconKind = 'pen' | 'marker' | 'highlighter' | 'pencil' | 'eraser';

export interface WritingToolIconProps {
  tool: WritingToolIconKind;
  size?: number;
  color?: string;
  strokeWidth?: number;
  className?: string;
  active?: boolean;
}

export const WRITING_TOOL_ICON_META: Record<
  WritingToolIconKind,
  {
    label: string;
    silhouette:
      | 'fountain-nib'
      | 'chisel-marker'
      | 'wedge-highlighter'
      | 'graphite-pencil'
      | 'angled-eraser';
  }
> = {
  pen: { label: 'Pen', silhouette: 'fountain-nib' },
  marker: { label: 'Marker', silhouette: 'chisel-marker' },
  highlighter: { label: 'Highlighter', silhouette: 'wedge-highlighter' },
  pencil: { label: 'Pencil', silhouette: 'graphite-pencil' },
  eraser: { label: 'Eraser', silhouette: 'angled-eraser' },
};

type SpecificToolSvgProps = Omit<WritingToolIconProps, 'tool'>;

const DEFAULT_ICON_SIZE = 18;
const DEFAULT_STROKE_WIDTH = 1.75;
const GLYPH_CLASS = 'panvas-tool-glyph';

const TOOL_ICON_COMPONENTS: Record<
  WritingToolIconKind,
  React.ComponentType<React.SVGProps<SVGSVGElement> & { size?: number | string; strokeWidth?: number | string; color?: string }>
> = {
  pen: PenTool,
  marker: Brush,
  highlighter: Highlighter,
  pencil: Pencil,
  eraser: Eraser,
};

function mergeGlyphClassName(className?: string): string {
  if (!className) return GLYPH_CLASS;
  const tokens = className.trim().split(/\s+/).filter(Boolean);
  return tokens.includes(GLYPH_CLASS) ? tokens.join(' ') : `${GLYPH_CLASS} ${tokens.join(' ')}`;
}

function renderWritingToolGlyph(
  tool: WritingToolIconKind,
  {
    size = DEFAULT_ICON_SIZE,
    color,
    strokeWidth = DEFAULT_STROKE_WIDTH,
    className,
    active = false,
  }: SpecificToolSvgProps,
): React.JSX.Element {
  const IconComponent = TOOL_ICON_COMPONENTS[tool];
  const glyph = (
    <IconComponent
      size={size}
      color="currentColor"
      strokeWidth={strokeWidth}
      className={mergeGlyphClassName(className)}
      aria-hidden="true"
      focusable="false"
      data-tool={tool}
      data-silhouette={WRITING_TOOL_ICON_META[tool].silhouette}
      data-active={active ? 'true' : undefined}
    />
  );

  if (color && tool !== 'eraser') {
    return (
      <span className="relative inline-flex flex-col items-center justify-center">
        {glyph}
        <span
          className="panvas-tool-ink-bar mt-0.5 h-[2.5px] w-3.5 rounded-full ring-1 ring-panvas-border-strong/40"
          style={{ backgroundColor: color }}
          aria-hidden="true"
        />
      </span>
    );
  }

  return glyph;
}

/** Precision fountain pen nib using uniform native Lucide geometry. */
export function PenToolSvg(props: SpecificToolSvgProps): React.JSX.Element {
  return renderWritingToolGlyph('pen', props);
}

/** Broad brush-barrel felt marker using uniform native Lucide geometry. */
export function MarkerToolSvg(props: SpecificToolSvgProps): React.JSX.Element {
  return renderWritingToolGlyph('marker', props);
}

/** Angled chisel-wedge highlighter using uniform native Lucide geometry. */
export function HighlighterToolSvg(props: SpecificToolSvgProps): React.JSX.Element {
  return renderWritingToolGlyph('highlighter', props);
}

/** Faceted graphite pencil using uniform native Lucide geometry. */
export function PencilToolSvg(props: SpecificToolSvgProps): React.JSX.Element {
  return renderWritingToolGlyph('pencil', props);
}

/** Angled rubber block eraser using uniform native Lucide geometry. */
export function EraserToolSvg(props: SpecificToolSvgProps): React.JSX.Element {
  return renderWritingToolGlyph('eraser', props);
}

/** Dispatches the native Lucide SVG glyph for a notebook writing or erasing tool. */
export function WritingToolIcon({ tool, ...rest }: WritingToolIconProps): React.JSX.Element {
  switch (tool) {
    case 'pen':
      return <PenToolSvg {...rest} />;
    case 'marker':
      return <MarkerToolSvg {...rest} />;
    case 'highlighter':
      return <HighlighterToolSvg {...rest} />;
    case 'pencil':
      return <PencilToolSvg {...rest} />;
    case 'eraser':
      return <EraserToolSvg {...rest} />;
  }
}
