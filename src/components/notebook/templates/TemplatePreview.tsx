import React, { useId } from 'react';
import type { CustomPageTemplateRecord } from '@/types/notebook';
import type { PageProperties, PageTemplate } from '../engine/drawingTypes';
import { resolveBasePageDimensions, resolveNotebookLineColor } from '@/lib/pageProperties';
import { getCustomTemplateSync, isCustomTemplateId, useCustomTemplates } from '@/services/templates/customTemplateService';
import { editableTemplateFields, getTemplateDefinition } from './TemplateRegistry.tsx';

/**
 * Preview-only visibility boost. Template definitions remain the source of
 * truth for real pages; their deliberately subtle strokes are simply too
 * light at thumbnail size. Cloning the SVG tree keeps the browser preview
 * legible without changing the actual page rendering or export output.
 */
function numericSvgValue(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

export function boostPreviewNode(node: React.ReactNode): React.ReactNode {
  return React.Children.map(node, child => {
    if (!React.isValidElement(child)) return child;
    const props = child.props as {
      children?: React.ReactNode;
      strokeWidth?: unknown;
      strokeOpacity?: unknown;
      opacity?: unknown;
      fillOpacity?: unknown;
      r?: unknown;
      vectorEffect?: unknown;
    };
    const nextProps: Record<string, unknown> = {};
    const strokeWidth = numericSvgValue(props.strokeWidth);
    const strokeOpacity = numericSvgValue(props.strokeOpacity);
    const opacity = numericSvgValue(props.opacity);
    const fillOpacity = numericSvgValue(props.fillOpacity);
    const radius = numericSvgValue(props.r);
    if (strokeWidth !== undefined) {
      nextProps.strokeWidth = Math.max(1.05, strokeWidth);
      nextProps.vectorEffect = 'non-scaling-stroke';
    }
    if (strokeOpacity !== undefined) nextProps.strokeOpacity = Math.max(0.72, strokeOpacity);
    if (opacity !== undefined) nextProps.opacity = Math.max(0.72, opacity);
    if (fillOpacity !== undefined) nextProps.fillOpacity = Math.max(0.22, fillOpacity);
    if (radius !== undefined) nextProps.r = Math.max(5, radius);
    if (props.children) nextProps.children = boostPreviewNode(props.children);
    return React.cloneElement(child, nextProps);
  });
}

export function TemplatePreview({
  template,
  properties,
  backgroundColor,
  customTemplate: explicitCustomTemplate,
}: {
  template: PageTemplate;
  properties: PageProperties;
  backgroundColor?: string;
  customTemplate?: CustomPageTemplateRecord;
}) {
  const templateResourceScope = useId();
  useCustomTemplates();
  const customTemplate = explicitCustomTemplate ?? (isCustomTemplateId(template) ? getCustomTemplateSync(template) : undefined);
  const size = resolveBasePageDimensions(properties);
  const persistedLineColor = resolveNotebookLineColor(properties.ruleLineColor);
  const definition = getTemplateDefinition(template, customTemplate);
  const previewBackground = backgroundColor || (properties.paperColor && properties.paperColor !== 'default' ? properties.paperColor : undefined);
  const previewFields = editableTemplateFields(template, size.width, size.height, customTemplate)
    .filter(field => !field.key.startsWith('hour-'));

  return (
    <svg
      aria-hidden="true"
      data-template-preview={template}
      className="block h-full w-full"
      viewBox={`0 0 ${size.width} ${size.height}`}
      preserveAspectRatio="xMidYMid meet"
      style={{ backgroundColor: previewBackground, shapeRendering: 'geometricPrecision' }}
    >
      <g className="panvas-colored-content">
        {boostPreviewNode(definition.renderSVG(size.width, size.height, persistedLineColor, false, templateResourceScope))}
        {previewFields.map(field => (
          <text
            key={field.key}
            x={field.align === 'center' ? field.x + field.width / 2 : field.x}
            y={field.y + 13}
            textAnchor={field.align === 'center' ? 'middle' : 'start'}
            fill={persistedLineColor}
            fillOpacity={0.78}
            fontSize={Math.max(13, (field.fontSize ?? 10) * 1.4)}
            fontWeight={field.weight ?? 600}
            fontFamily="sans-serif"
          >
            {field.placeholder}
          </text>
        ))}
      </g>
    </svg>
  );
}
