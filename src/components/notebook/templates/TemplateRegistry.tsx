import React from 'react';
import type { BuiltinPageTemplateId, CustomPageTemplateRecord, PageTemplateId } from '../../../types/notebook.ts';
import type { PageTemplate } from '../engine/drawingTypes';
import { marginRuling, MARGIN_RULE_ACCENT, type MarginRulingStyle } from './marginRuling';
import { isCustomTemplateId } from '@/services/templates/customTemplateService';

export type TemplateCategory = 'Basic' | 'Grid' | 'Study' | 'Planning' | 'Special';

export interface TemplateDefinition {
  id: PageTemplate;
  name: string;
  category: TemplateCategory;
  description: string;
  supportsLineColor: boolean;
  renderSVG: (width: number, height: number, lineColor: string, isDark: boolean, resourceScope: string) => React.ReactNode;
}

export interface EditableTemplateField {
  key: string;
  placeholder: string;
  x: number;
  y: number;
  width: number;
  fontSize?: number;
  weight?: number;
  plain?: boolean;
  align?: 'left' | 'center' | 'right';
}

const R = Math.round;
const paintId = (scope: string, name: string) => `panvas-${scope.replace(/[^a-zA-Z0-9_-]/g, '') || 'template'}-${name}`;
const L = (k: React.Key, x1: number, y1: number, x2: number, y2: number, stroke: string, strokeWidth = 0.85, opacity?: number) => (
  <line key={k} x1={x1} y1={y1} x2={x2} y2={y2} stroke={stroke} strokeWidth={strokeWidth} opacity={opacity} />
);
const P = (d: string, stroke: string, strokeWidth = 0.85, opacity?: number) => (
  <path d={d} fill="none" stroke={stroke} strokeWidth={strokeWidth} opacity={opacity} />
);
const F = (d: string, fill: string, fillOpacity = 0.06) => <path d={d} fill={fill} fillOpacity={fillOpacity} />;
const circD = (cx: number, cy: number, r: number) => `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${r * 2} 0a${r} ${r} 0 1 0 -${r * 2} 0`;
const rectD = (x: number, y: number, w: number, h = w) => `M${x} ${y}h${w}v${h}h-${w}z`;
const ruledD = (top: number, limit: number, sp: number, x1 = 28, x2 = 0) => {
  let d = '';
  for (let y = top; y < limit; y += sp) d += `M${x1} ${y}H${x2}`;
  return d;
};

export function renderRuledLines(
  width: number, height: number, color: string, topMargin: number, spacing: number,
  options: { x1?: number; x2?: number; bottomMargin?: number; strokeWidth?: number; opacity?: number } = {},
): React.ReactNode {
  return P(ruledD(topMargin, height - (options.bottomMargin ?? 20), spacing, options.x1 ?? 0, options.x2 ?? width), color, options.strokeWidth ?? 0.9, options.opacity ?? 0.82);
}

const RL = (t: number, sp: number): TemplateDefinition['renderSVG'] => (w, h, c) =>
  renderRuledLines(w, h, c, t, sp, { strokeWidth: 1, opacity: 0.85 });
const MR = (style: MarginRulingStyle): TemplateDefinition['renderSVG'] => (w, h, c) => {
  const r = marginRuling(w, h, style);
  return <g opacity={0.85}>{P(r.horizontal.map(y => `M0 ${y}H${w}`).join(''), c, 1)}{r.margins.map((x, i) => L(x, x, r.top, x, r.bottom, style === 'Double margin ruled' && i === 0 ? MARGIN_RULE_ACCENT : c, 1))}</g>;
};
const C = (fr: readonly number[]): TemplateDefinition['renderSVG'] => (w, h, c) => renderColumnRuling(w, h, c, fr);
const MS = (m: 'music' | 'tab' | 'score'): TemplateDefinition['renderSVG'] => (w, h, c) => renderMusicStaves(w, h, c, m);

function renderColumnRuling(w: number, h: number, color: string, fracs: readonly number[], top = 58, spacing = 28, mx = 28) {
  const gap = 16, usable = w - mx * 2 - gap * (fracs.length - 1);
  let cx = mx, hd = '', vd = '';
  for (let i = 0; i < fracs.length; i++) {
    const x1 = R(cx), x2 = R(cx + usable * fracs[i]);
    cx += usable * fracs[i] + gap;
    hd += ruledD(top, h - 28, spacing, x1, x2);
    if (i < fracs.length - 1) vd += `M${R(x2 + gap / 2)} ${top - 16}V${h - 28}`;
  }
  return <g>{P(hd, color, 0.85, 0.78)}{vd && P(vd, color, 0.75, 0.65)}</g>;
}

const calD = (w: number, h: number, cols = 7, rows = 5, x0 = 28, y0 = 74, outer = true) => {
  const gw = w, gh = h - 102, cw = gw / cols, rh = gh / rows;
  let d = '';
  for (let c = outer ? 0 : 1; c <= (outer ? cols : cols - 1); c++) d += `M${x0 + c * cw} ${y0}V${y0 + gh}`;
  for (let r = outer ? 0 : 1; r <= (outer ? rows : rows - 1); r++) d += `M${x0} ${y0 + r * rh}H${x0 + gw}`;
  return d;
};

function renderPatternBox(scope: string, suffix: string, size: number, w: number, h: number, opacity: number, child: React.ReactNode, x = 0, y = 0) {
  const id = paintId(scope, suffix);
  return <g opacity={opacity}><defs><pattern id={id} width={size} height={size} patternUnits="userSpaceOnUse">{child}</pattern></defs><rect {...(x || y ? { x, y } : {})} width={w} height={h} fill={`url(#${id})`} /></g>;
}

function renderMusicStaves(w: number, h: number, color: string, mode: 'music' | 'tab' | 'score') {
  const count = mode === 'score' ? 5 : mode === 'tab' ? 7 : 8, step = (h - 70) / count, x1 = 30, x2 = w - 30;
  const lines: React.ReactNode[] = [];
  let glyphD = '';
  for (let s = 0; s < count; s++) {
    const y0 = 42 + s * step, barB = mode === 'music' ? y0 + 28 : mode === 'tab' ? y0 + 40 : y0 + 92;
    lines.push(L(`b1-${s}`, x1, y0, x1, barB, color, 1.4), L(`b2-${s}`, x2, y0, x2, barB, color, 1.4));
    if (mode !== 'tab') for (let l = 0; l < 5; l++) lines.push(L(`m-${s}-${l}`, x1, y0 + l * 7, x2, y0 + l * 7, color, 0.9));
    if (mode !== 'music') {
      const ty = mode === 'score' ? y0 + 52 : y0, gx = x1 + 12;
      for (let l = 0; l < 6; l++) lines.push(L(`t-${s}-${l}`, x1, ty + l * 8, x2, ty + l * 8, color, 0.85));
      glyphD += `M${gx - 2.5} ${ty + 6}h5M${gx} ${ty + 6}v7M${gx - 2} ${ty + 23}l2-6 2 6M${gx - 2} ${ty + 29}v7h3a1.5 1.5 0 0 0 0-3.5h-3`;
    }
  }
  return <g opacity={0.88}>{lines}{glyphD && P(glyphD, color, 1.1, 0.7)}</g>;
}

type TplSpec = readonly [BuiltinPageTemplateId, string | 0, TemplateDefinition['renderSVG']];

const GROUPS: readonly (readonly [TemplateCategory, string, readonly TplSpec[]])[] = [
  ['Basic', 'Basic & Writing Papers', [
    ['Blank', 0, () => null],
    ['Ruled', 0, RL(60, 28)],
    ['Narrow ruled', 'Narrow Ruled', RL(50, 20)],
    ['Wide ruled', 'Wide Ruled', RL(64, 36)],
    ['Large ruled with margin', 'Large Ruled with Margin', MR('Large ruled with margin')],
    ['Double margin ruled', 'Double Margin Ruled', MR('Double margin ruled')],
    ['Legal', 'Legal Pad', (w, h, c) => {
      const mx = R(w * 0.145);
      return <g>{P(`M0 62H${w}` + ruledD(90, h - 20, 28, 0, w), c, 0.9, 0.82)}{P(`M${mx} 0V${h}M${mx + 5} 0V${h}`, MARGIN_RULE_ACCENT, 0.9, 0.75)}</g>;
    }],
    ['Single column', 'Single Column', C([1])],
    ['Single column mix', 'Single Column Mix', (w, h, c) => { const sy = R(h * 0.45); return P(`M28 ${sy}H${w - 28}` + ruledD(sy + 28, h - 28, 28, 28, w - 28), c, 0.85, 0.8); }],
    ['Two column', 'Two Column', C([0.5, 0.5])],
    ['Two column left', 'Two Column (Left Narrow)', C([0.3, 0.7])],
    ['Two column right', 'Two Column (Right Narrow)', C([0.7, 0.3])],
    ['Three column', 'Three Column', C([1 / 3, 1 / 3, 1 / 3])],
  ]],
  ['Grid', 'Grid & Dotted', [
    ['Small grid', 'Small Grid', (w, h, color, _d, s) =>
      renderPatternBox(s, 'small-grid', 14, w, h, 0.75, <path d="M 14 0 L 0 0 0 14" fill="none" stroke={color} strokeWidth="0.75" />)],
    ['Large grid', 'Large Grid', (w, h, color, _d, s) =>
      renderPatternBox(s, 'large-grid', 28, w, h, 0.8, <path d="M 28 0 L 0 0 0 28" fill="none" stroke={color} strokeWidth="1" />)],
    ['Dotted', 0, (w, h, color, _d, s) =>
      renderPatternBox(s, 'dotted', 16, w, h, 0.85, <circle cx="8" cy="8" r="1" fill={color} />)],
    ['Engineering', 'Engineering Grid', (w, h, color, _d, s) => {
      const minId = paintId(s, 'engineering-minor'), majId = paintId(s, 'engineering-major');
      return <g opacity={0.85}><defs><pattern id={minId} width="8" height="8" patternUnits="userSpaceOnUse"><path d="M 8 0 L 0 0 0 8" fill="none" stroke={color} strokeWidth="0.4" opacity="0.6" /></pattern><pattern id={majId} width="40" height="40" patternUnits="userSpaceOnUse"><rect width="40" height="40" fill={`url(#${minId})`} /><path d="M 40 0 L 0 0 0 40" fill="none" stroke={color} strokeWidth="1.2" /></pattern></defs><rect width={w} height={h} fill={`url(#${majId})`} /></g>;
    }],
  ]],
  ['Study', 'Study & Learning', [
    ['Cornell', 'Cornell Notes', (w, h, c) => {
      const cw = R(w * 0.28), nh = h - R(h * 0.18);
      return <g>{F(rectD(0, 0, w, 58), c, 0.04)}{L('h', 28, 58, w - 28, 58, c, 1)}{L('v', cw, 58, cw, nh, MARGIN_RULE_ACCENT, 1, 0.7)}{L('b', 28, nh, w - 28, nh, MARGIN_RULE_ACCENT, 1, 0.7)}{P(ruledD(86, nh - 12, 28, cw + 12, w - 28) + ruledD(nh + 36, h - 28, 28, 28, w - 28), c, 0.78, 0.72)}</g>;
    }],
    ['Lecture Notes', 0, (w, h, c) => (
      <g>{F(rectD(28, 18, w - 56, 46), c)}{P(rectD(28, 18, w - 56, 46) + `M${R(w * 0.6)} 18V64M${R(w * 0.35)} 80V${h - 24}` + ruledD(106, h - 24, 28, 28, w - 28), c, 0.78, 0.75)}</g>
    )],
    ['Assignment', 'Assignment Sheet', (w, h, c) => (
      <g>{F(rectD(28, 16, w - 56, 42), c)}{P(rectD(28, 16, w - 56, 42) + `M28 ${R((h - 66) * 0.34 + 66)}H${w - 28}` + ruledD(100, h - 24, 26, 28, w - 28), c, 0.78, 0.75)}</g>
    )],
    ['Checklist', 0, (w, h, c) => {
      let boxes = '';
      for (let y = 58; y < h - 28; y += 32) boxes += rectD(28, y - 13, 13);
      return P(boxes + ruledD(58, h - 28, 32, 52, w - 28), c, 0.85, 0.85);
    }],
  ]],
  ['Planning', 'Productivity & Planning', [
    ['To-do', 'To-Do List', (w, h, c) => {
      let d = `M28 46H${w - 28}` + ruledD(68, h - 28, 30, 68, w - 28);
      for (let y = 68; y < h - 28; y += 30) d += circD(34, y - 7, 5.5) + circD(54, y - 7, 2.5);
      return <g>{F(rectD(28, 16, w - 56, 28), c, 0.05)}{P(d, c, 0.82, 0.82)}</g>;
    }],
    ['Daily planner', 'Daily Planner', (w, h, c) => {
      const sx = R(w * 0.45), hs = (h - 94) / 16;
      let d = `M28 52H${w - 28}M${sx} 62V${h - 28}M${sx + 18} 262H${w - 28}` + ruledD(296, h - 28, 28, sx + 18, w - 28);
      for (let i = 0; i < 16; i++) d += `M74 ${92 + i * hs}H${sx - 16}`;
      for (let i = 0; i < 5; i++) d += rectD(sx + 18, 89 + i * 32, 11) + `M${sx + 36} ${100 + i * 32}H${w - 28}`;
      return <g>{F(rectD(28, 14, w - 56, 32), c, 0.05)}{P(d, c, 0.78, 0.8)}</g>;
    }],
    ['Weekly planner', 'Weekly Planner', (w, h, c) => {
      const rh = (h - 84) / 7;
      let fills = '', d1 = `M28 44H${w - 28}`, d2 = '';
      for (let i = 0; i < 7; i++) { const y = 56 + i * rh; fills += rectD(28, y, w - 56, 22); d1 += `M28 ${y + 22}H${w - 28}`; d2 += `M28 ${y + rh - 8}H${w - 28}`; }
      return <g>{F(fills, c)}{P(d1, c, 0.8, 0.75)}{P(d2, c, 0.5, 0.45)}</g>;
    }],
    ['Weekly planner A', 'Weekly Planner A', (w, h, c) => {
      const mx = R(w / 2), cw = mx - 42, ch = (h - 86) / 4;
      let fills = '', ld = `M28 46H${w - 28}M${mx} 58V${h - 28}`;
      for (let r = 0; r < 4; r++) for (const x of [28, mx + 14]) { fills += rectD(x, 58 + r * ch, cw, 22); ld += `M${x} ${80 + r * ch}H${x + cw}`; }
      return <g>{F(fills, c)}{P(ld, c, 0.75, 0.75)}</g>;
    }],
    ['Weekly planner B', 'Weekly Planner B', (w, h, c) => {
      const gw = w - 56;
      let d = `M28 44H${w - 28}M28 82H${w - 28}`;
      for (let i = 1; i <= 6; i++) d += `M${28 + i * (gw / 7)} 56V${h - 28}`;
      return <g>{F(rectD(28, 56, gw, 26), c)}{P(d, c, 0.75, 0.75)}{P(ruledD(114, h - 28, 32, 28, w - 28), c, 0.5, 0.4)}</g>;
    }],
    ['Monthly planner', 'Monthly Planner', (w, h, c) => <g opacity={0.85}>{F(rectD(28, 50, w - 56, 24), c)}{P(calD(w - 56, h), c, 0.75)}</g>],
    ['Monthly planner B', 'Monthly Planner B', (w, h, c) => {
      const gw = w - 56, gh = h - 102, cw = gw / 7, rh = gh / 5;
      let ticks = '';
      for (let i = 0; i < 35; i++) ticks += `M${28 + (i % 7) * cw + 8} ${74 + Math.floor(i / 7) * rh + 18}h10`;
      return <g opacity={0.85}>{P(`M28 74H${w - 28}` + calD(gw, h, 7, 5, 28, 74, false), c, 0.7)}{P(ticks, c, 0.6, 0.45)}</g>;
    }],
    ['Monthly planner C', 'Monthly Planner C', (w, h, c) => {
      const calW = R((w - 56) * 0.68), sx = 28 + calW + 18, sw = w - 28 - sx;
      let d = calD(calW, h);
      for (let i = 0; i < 6; i++) d += `M${sx} ${122 + i * 28}H${sx + sw}`;
      for (let n = 0; n < 42; n++) d += circD(sx + 12 + (n % 7) * ((sw - 24) / 6), 358 + Math.floor(n / 7) * 28, 4.5);
      return <g opacity={0.85}>{F(rectD(28, 50, calW, 24) + rectD(sx, 74, sw, 22) + rectD(sx, 310, sw, 22), c)}{P(d, c, 0.72)}</g>;
    }],
    ['Accounting', 'Accounting Ledger', (w, h, c) => {
      const l = 28, r = w - 28, tw = r - l, by = h - 42;
      let x = l, d = `M${l} 58H${r}M${l} 86H${r}M${l} ${by}H${r}M${l} ${by + 3}H${r}` + ruledD(112, by - 4, 26, l, r);
      for (const fr of [0.14, 0.42, 0.14, 0.14]) { x += tw * fr; d += `M${R(x)} 58V${by}`; }
      return <g opacity={0.85}>{F(rectD(l, 58, tw, 28), c)}{P(d, c, 0.78)}</g>;
    }],
  ]],
  ['Special', 'Specialty Formats', [
    ['Journal', 0, (w, h, c) => P(`M40 52H${w - 40}` + ruledD(78, h - 30, 30, 40, w - 40), c, 0.9, 0.78)],
    ['Music', 'Music Staff', MS('music')],
    ['Guitar tablature', 0, MS('tab')],
    ['Guitar score', 0, MS('score')],
    ['Calendar', 'Calendar Grid', (w, h, c) => {
      const cw = R(w * 0.72), sx = cw + 10, sw = w - cw - 38;
      return <g opacity={0.85}>{F(rectD(28, 50, cw - 36, 24) + rectD(sx, 74, sw, 24), c)}<rect x={sx} y={74} width={sw} height={h - 102} fill="none" stroke={c} strokeWidth={0.72} />{P(calD(cw - 36, h) + ruledD(126, 74 + h - 102 - 12, 28, sx + 10, sx + sw - 10), c, 0.72)}</g>;
    }],
  ]],
];

export const TEMPLATE_CATEGORIES = GROUPS.map(([id, title, specs]) => ({
  id, title, templates: specs.map(s => s[0]),
}));

export const TEMPLATE_REGISTRY = Object.fromEntries(
  GROUPS.flatMap(([category, _t, specs]) =>
    specs.map(([id, name, renderSVG]) => [
      id, { id, name: name || id, category, description: '', supportsLineColor: id !== 'Blank', renderSVG },
    ]),
  ),
) as Record<BuiltinPageTemplateId, TemplateDefinition>;

export function renderCustomTemplateSVG(record: CustomPageTemplateRecord, w: number, h: number, c: string, scope: string): React.ReactNode {
  const mx = record.margins === 'No Margin' ? 0 : record.margins === 'Narrow' ? 24 : record.margins === 'Wide' ? 56 : 36;
  const top = record.showHeaderBand ? 76 : 48, sp = Math.max(14, Math.min(48, record.lineSpacing || 28));
  const fracs = record.columns === 3 ? [1 / 3, 1 / 3, 1 / 3] : record.columns === 2 ? [0.5, 0.5] : [1];
  const hy = record.showHeaderBand ? 60 : 0, hx = Math.max(16, mx);
  let body: React.ReactNode = null;
  if (record.basePattern === 'ruled') body = renderRuledLines(w, h, c, top, sp, { x1: mx, x2: w - mx, bottomMargin: 24 });
  else if (record.basePattern === 'columns') body = renderColumnRuling(w, h, c, fracs, top, sp, Math.max(20, mx));
  else if (record.basePattern === 'grid') body = renderPatternBox(scope, `cg-${record.id}`, sp, Math.max(20, w - mx * 2), h - hy, 0.8, <path d={`M ${sp} 0 L 0 0 0 ${sp}`} fill="none" stroke={c} strokeWidth="0.85" />, mx, hy);
  else if (record.basePattern === 'dotted') body = renderPatternBox(scope, `cd-${record.id}`, sp, Math.max(20, w - mx * 2), h - hy, 0.85, <circle cx={sp / 2} cy={sp / 2} r="1.05" fill={c} />, mx, hy);
  return <g>{record.showHeaderBand && <>{F(rectD(hx, 14, Math.max(40, w - hx * 2), 36), c)}{L(0, hx, 52, w - hx, 52, c, 0.9)}</>}{body}</g>;
}

export function getTemplateDefinition(template: PageTemplateId, customTemplate?: CustomPageTemplateRecord): TemplateDefinition {
  if (isCustomTemplateId(template)) {
    return customTemplate
      ? { id: template, name: customTemplate.name, category: 'Basic', description: customTemplate.basePattern, supportsLineColor: customTemplate.basePattern !== 'blank', renderSVG: (w, h, c, _d, s) => renderCustomTemplateSVG(customTemplate, w, h, c, s) }
      : { ...TEMPLATE_REGISTRY.Blank, id: template, name: 'Custom' };
  }
  return TEMPLATE_REGISTRY[template as BuiltinPageTemplateId] ?? TEMPLATE_REGISTRY.Blank;
}

type FT = readonly [string, string, number, number, number, number?, number?, boolean?, ('left' | 'center' | 'right')?];
const W_FULL = 'MONDAY TUESDAY WEDNESDAY THURSDAY FRIDAY SATURDAY SUNDAY'.split(' ');
const days = (x0: number, tw: number, y = 52, fs = 9): FT[] => W_FULL.map((d, i) => [`day-${i}`, d.slice(0, 3), x0 + i * (tw / 7) + 2, y, tw / 7 - 4, fs, 700, true, 'center']);

export function editableTemplateFields(template: PageTemplate, w: number, h = 1123, custom?: CustomPageTemplateRecord): EditableTemplateField[] {
  const rows: FT[] = [], W = w - 56, cw = R(w * 0.28), sx = R(w * 0.35), mx = R(w / 2);
  if (isCustomTemplateId(template)) {
    if (!custom?.showHeaderBand) return [];
    const cm = custom.margins === 'No Margin' ? 20 : custom.margins === 'Wide' ? 56 : custom.margins === 'Narrow' ? 24 : 36;
    rows.push(['header-left', custom.headerLeftPlaceholder || 'TITLE', cm + 6, 21, w * 0.56 - cm, 12], ['header-right', custom.headerRightPlaceholder || 'DATE', w * 0.64, 22, w * 0.36 - cm - 6, 10, 600]);
  } else switch (template) {
    case 'Monthly planner': case 'Monthly planner B': rows.push(['month', 'MONTH', 28, 18, W, 14], ...days(28, W)); break;
    case 'Cornell': rows.push(['cues', 'CUES', 28, 28, cw - 36], ['notes', 'NOTES', cw + 12, 28, w - cw - 40], ['summary', 'SUMMARY', 28, h - R(h * 0.18) + 8, W]); break;
    case 'Lecture Notes': rows.push(['course-topic', 'COURSE', 36, 24, w * 0.6 - 52, 10, 600, false], ['date', 'DATE', w * 0.6 + 10, 24, w * 0.4 - 46, 10, 600, false], ['key-concepts', 'CONCEPTS', 28, 82, sx - 36], ['detailed-notes', 'NOTES', sx + 12, 82, w - sx - 40]); break;
    case 'Assignment': rows.push(['assignment-due', 'ASSIGNMENT / DUE', 36, 21, w - 72, 10, 600, false], ['problem-requirements', 'PROBLEM', 28, 76, W], ['work-solution', 'SOLUTION', 28, R((h - 66) * 0.34 + 66) + 8, W]); break;
    case 'To-do': rows.push(['title', 'TO-DO', 32, 19, w - 64, 13]); break;
    case 'Daily planner': {
      const dsx = R(w * 0.45), hs = (h - 94) / 16;
      rows.push(['title', 'DAILY', 34, 18, w - 210, 13], ['date', 'DATE', w - 170, 19, 136, 10, 600, false], ['schedule', 'SCHEDULE', 28, 62, dsx - 44, 9], ['priorities', 'PRIORITIES', dsx + 18, 62, w - dsx - 46, 9], ['notes', 'NOTES', dsx + 18, 268, w - dsx - 46, 9]);
      for (let i = 0; i < 16; i++) rows.push([`hour-${i}`, `${((i + 5) % 12) + 1} ${i + 6 < 12 ? 'AM' : 'PM'}`, 28, 74 + i * hs, 44, 8.5, 600]);
      break;
    }
    case 'Weekly planner': rows.push(['title', 'WEEKLY', 28, 16, W, 13], ...W_FULL.map((d, i): FT => [`day-${i}`, d, 34, 58 + i * ((h - 84) / 7), w - 68, 9])); break;
    case 'Weekly planner A': {
      const colW = mx - 42, ch = (h - 86) / 4;
      rows.push(['title', 'WEEKLY', 28, 18, mx - 28, 13], ['week-of', 'WEEK OF', w - 190, 19, 162, 10, 600, false], ...W_FULL.map((d, i): FT => [`day-${i}`, d, (i < 4 ? 28 : mx + 14) + 6, 60 + (i < 4 ? i : i - 4) * ch, colW - 12, 9]), ['notes', 'NOTES', mx + 20, 60 + 3 * ch, colW - 12, 9]);
      break;
    }
    case 'Weekly planner B': rows.push(['title', 'WEEKLY', 28, 16, W, 13], ...days(28, W, 60)); break;
    case 'Monthly planner C': {
      const calW = R(W * 0.68), msx = 28 + calW + 18, sw = w - 28 - msx;
      rows.push(['month', 'MONTH', 28, 18, calW, 14], ...days(28, calW, 52, 8.5), ['priorities', 'PRIORITIES', msx + 6, 76, sw - 12, 9], ['habits', 'HABITS', msx + 6, 312, sw - 12, 9]);
      break;
    }
    case 'Accounting': {
      let x = 28;
      rows.push(['title', 'LEDGER', 28, 20, w - 220, 13], ['period', 'PERIOD', w - 178, 22, 150, 10, 600, false]);
      for (const [k, lbl, fr] of [['col-date', 'DATE', 0.14], ['col-desc', 'DESC', 0.42], ['col-debit', 'DEBIT', 0.14], ['col-credit', 'CREDIT', 0.14], ['col-balance', 'BAL', 0.16]] as const) {
        rows.push([k, lbl, x + 6, 62, W * fr - 12, 9]); x += W * fr;
      }
      break;
    }
    case 'Journal': rows.push(['date', 'DATE', 40, 20, 160, 10, 600, false], ['mood-weather', 'MOOD', w - 180, 20, 140, 10, 600, false]); break;
    case 'Calendar': {
      const calW = R(w * 0.72);
      rows.push(['title', 'CALENDAR', 28, 18, calW - 36, 13], ...days(28, calW - 36, 52, 8.5), ['goals', 'GOALS', calW + 18, 77, w - calW - 54, 9]);
      break;
    }
  }
  return rows.map(([key, placeholder, x, y, width, fontSize = 10, weight = 700, plain = true, align = 'left']) => ({
    key, placeholder, x, y, width, fontSize, weight, plain, align,
  }));
}
