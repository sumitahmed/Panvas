import { getPencilRenderPoint } from '../../components/notebook/engine/strokeGeometry.ts';
import {
  BlendMode,
  PDFName,
  PDFNumber,
  PDFOperator,
  clipEvenOdd,
  closePath,
  endPath,
  fill,
  lineTo,
  moveTo,
  popGraphicsState,
  pushGraphicsState,
  rgb,
  setFillingColor,
  setGraphicsState,
  setLineCap,
  setLineJoin,
  setLineWidth,
  setStrokingColor,
  stroke as strokeOp,
  type PDFDocument,
  type PDFPage,
} from 'pdf-lib';
import type { Stroke } from '../../components/notebook/engine/drawingTypes.ts';
import { buildInkFamilyGeometry } from '../../components/notebook/engine/inkFamilyGeometry.ts';
import { buildStrokePatternGeometry } from '../../components/notebook/engine/strokePatternGeometry.ts';
import { PenGeometry } from '../../components/notebook/engine/penGeometry.ts';

const OPS_CHUNK_SIZE = 256;
const KAPPA = 0.5522847498307936;
const extGStateCache = new WeakMap<PDFDocument, Map<string, PDFName>>();

/** Push PDF operators in fixed-size chunks so pdf-lib never hits V8's argument stack limit. */
function pushOperatorsChunked(page: PDFPage, ops: PDFOperator[]): void {
  for (let i = 0; i < ops.length; i += OPS_CHUNK_SIZE) {
    const end = Math.min(ops.length, i + OPS_CHUNK_SIZE);
    page.pushOperators(...ops.slice(i, end));
  }
}

function getOrCreateExtGState(page: PDFPage, opacity: number, blendMode: BlendMode): PDFName {
  const doc = page.doc;
  let map = extGStateCache.get(doc);
  if (!map) {
    map = new Map<string, PDFName>();
    extGStateCache.set(doc, map);
  }
  const alphaKey = Math.max(0, Math.min(1, opacity)).toFixed(3);
  const key = `${alphaKey}|${blendMode}`;
  let name = map.get(key);
  if (!name) {
    const dict = doc.context.obj({
      Type: 'ExtGState',
      ca: PDFNumber.of(Number(alphaKey)),
      CA: PDFNumber.of(Number(alphaKey)),
      BM: PDFName.of(blendMode),
    });
    const ref = doc.context.register(dict);
    name = PDFName.of(`PanvasGS_${map.size + 1}`);
    const resources = page.node.normalizedEntries();
    resources.ExtGState.set(name, ref);
    map.set(key, name);
  } else {
    // Ensure every page referencing the cached ExtGState registers its name in page resources.
    const resources = page.node.normalizedEntries();
    if (!resources.ExtGState.get(name)) {
      const ref = doc.context.register(
        doc.context.obj({
          Type: 'ExtGState',
          ca: PDFNumber.of(Number(alphaKey)),
          CA: PDFNumber.of(Number(alphaKey)),
          BM: PDFName.of(blendMode),
        }),
      );
      resources.ExtGState.set(name, ref);
    }
  }
  return name;
}

function appendDisk(ops: PDFOperator[], cx: number, cy: number, rx: number, ry: number): void {
  const ox = rx * KAPPA;
  const oy = ry * KAPPA;
  ops.push(moveTo(cx + rx, cy));
  const c = (x1: number, y1: number, x2: number, y2: number, x: number, y: number) =>
    PDFOperator.of('c' as never, [
      PDFNumber.of(x1), PDFNumber.of(y1),
      PDFNumber.of(x2), PDFNumber.of(y2),
      PDFNumber.of(x), PDFNumber.of(y),
    ]);
  ops.push(
    c(cx + rx, cy + oy, cx + ox, cy + ry, cx, cy + ry),
    c(cx - ox, cy + ry, cx - rx, cy + oy, cx - rx, cy),
    c(cx - rx, cy - oy, cx - ox, cy - ry, cx, cy - ry),
    c(cx + ox, cy - ry, cx + rx, cy - oy, cx + rx, cy),
    closePath(),
  );
}

function appendQuad(ops: PDFOperator[], ax: number, ay: number, bx: number, by: number, cx: number, cy: number): void {
  const cp1x = ax + (2 / 3) * (bx - ax);
  const cp1y = ay + (2 / 3) * (by - ay);
  const cp2x = cx + (2 / 3) * (bx - cx);
  const cp2y = cy + (2 / 3) * (by - cy);
  ops.push(
    PDFOperator.of('c' as never, [
      PDFNumber.of(cp1x), PDFNumber.of(cp1y),
      PDFNumber.of(cp2x), PDFNumber.of(cp2y),
      PDFNumber.of(cx), PDFNumber.of(cy),
    ]),
  );
}

const r2 = (n: number): number => Math.round(n * 100) / 100;

function appendPolyline(ops: PDFOperator[], pts: ReadonlyArray<{ x: number; y: number }>, sx: number, sy: number, h: number): void {
  if (!pts.length) return;
  ops.push(moveTo(r2(pts[0].x * sx), r2(h - pts[0].y * sy)));
  for (let i = 1; i < pts.length; i += 1) {
    ops.push(lineTo(r2(pts[i].x * sx), r2(h - pts[i].y * sy)));
  }
}

export function drawPdfStroke(page: PDFPage, stroke: Stroke, sx = 1, sy = 1) {
  if (!stroke.points.length) return;
  const hex = /^#[\da-f]{6}$/i.test(stroke.color) ? stroke.color.slice(1) : '20242a';
  const color = rgb(parseInt(hex.slice(0, 2), 16) / 255, parseInt(hex.slice(2, 4), 16) / 255, parseInt(hex.slice(4, 6), 16) / 255);
  const h = page.getHeight();
  const alpha = Math.max(0, Math.min(1, stroke.opacity));
  const ops: PDFOperator[] = [pushGraphicsState()];

  if (stroke.inkClip && stroke.points[0]) {
    const origin = stroke.points[0];
    for (const polygon of stroke.inkClip) {
      for (const ring of polygon) {
        if (!ring.length) continue;
        ops.push(moveTo((ring[0][0] + origin.x) * sx, h - (ring[0][1] + origin.y) * sy));
        for (let i = 1; i < ring.length; i += 1) {
          ops.push(lineTo((ring[i][0] + origin.x) * sx, h - (ring[i][1] + origin.y) * sy));
        }
        ops.push(closePath());
      }
    }
    ops.push(clipEvenOdd(), endPath());
  }

  const blendMode = stroke.tool === 'highlighter' ? BlendMode.Multiply : BlendMode.Normal;
  const avgScale = (sx + sy) / 2;
  if (stroke.centerline === 'polyline' && stroke.tool === 'pen' && (stroke.pattern ?? 'solid') === 'solid' && !stroke.inkFamily) {
    // Emit crisp rounded-cap/join stroked vector paths (10-30x smaller & faster
    // than 4-bezier filled disks at every sample point), merging adjacent
    // constant-width spans into a single polyline subpath.
    if (alpha < 1) ops.push(setGraphicsState(getOrCreateExtGState(page, alpha, BlendMode.Normal)));
    ops.push(setStrokingColor(color), setLineCap(1), setLineJoin(1));
    if (stroke.points.length === 1) {
      const p = stroke.points[0];
      const w = r2(Math.max(0.5, stroke.thickness * p.pressure * 2) * avgScale);
      const x = r2(p.x * sx);
      const y = r2(h - p.y * sy);
      ops.push(setLineWidth(w), moveTo(x, y), lineTo(x, y), strokeOp());
    } else {
      let curW = r2(Math.max(0.5, stroke.thickness * stroke.points[1].pressure * 2) * avgScale);
      ops.push(setLineWidth(curW), moveTo(r2(stroke.points[0].x * sx), r2(h - stroke.points[0].y * sy)));
      for (let i = 1; i < stroke.points.length; i += 1) {
        const pt = stroke.points[i];
        const nextW = r2(Math.max(0.5, stroke.thickness * pt.pressure * 2) * avgScale);
        const px = r2(pt.x * sx);
        const py = r2(h - pt.y * sy);
        if (Math.abs(nextW - curW) > 0.12) {
          ops.push(strokeOp(), setLineWidth(nextW), moveTo(r2(stroke.points[i - 1].x * sx), r2(h - stroke.points[i - 1].y * sy)));
          curW = nextW;
        }
        ops.push(lineTo(px, py));
      }
      ops.push(strokeOp());
    }
  } else if (stroke.centerline === 'polyline' && stroke.tool === 'pen' && (stroke.pattern ?? 'solid') === 'solid') {
    if (alpha < 1) ops.push(setGraphicsState(getOrCreateExtGState(page, alpha, BlendMode.Normal)));
    ops.push(setFillingColor(color));
    const geometry = new PenGeometry();
    geometry.update(stroke.points);
    geometry.trace({
      moveTo: (x, y) => { ops.push(moveTo(r2(x * sx), r2(h - y * sy))); },
      lineTo: (x, y) => { ops.push(lineTo(r2(x * sx), r2(h - y * sy))); },
      closePath: () => { ops.push(closePath()); },
      rect: (x, y, w, rectH) => {
        const x0 = r2(x * sx);
        const y0 = r2(h - y * sy);
        const x1 = r2((x + w) * sx);
        const y1 = r2(h - (y + rectH) * sy);
        ops.push(moveTo(x0, y0), lineTo(x1, y0), lineTo(x1, y1), lineTo(x0, y1), closePath());
      },
      arc: (cx, cy, radius) => {
        appendDisk(ops, r2(cx * sx), r2(h - cy * sy), r2(radius * sx), r2(radius * sy));
      },
    }, stroke);
    ops.push(fill());
  } else if (stroke.inkFamily) {
    if (alpha < 1) ops.push(setGraphicsState(getOrCreateExtGState(page, alpha, BlendMode.Normal)));
    ops.push(setFillingColor(color));
    const polygons = buildInkFamilyGeometry(stroke);
    for (const poly of polygons) {
      if (poly.length < 3) continue;
      ops.push(moveTo(poly[0].x * sx, h - poly[0].y * sy));
      for (let i = 1; i < poly.length; i += 1) {
        ops.push(lineTo(poly[i].x * sx, h - poly[i].y * sy));
      }
      ops.push(closePath());
    }
    ops.push(fill());
  } else {
    const pattern = stroke.pattern ?? 'solid';
    const geometry = pattern === 'solid' ? { dots: [], dashes: [stroke.points] } : buildStrokePatternGeometry(stroke.points, pattern, stroke.thickness);
    const width = (pressure: number) =>
      (stroke.tool === 'highlighter'
        ? Math.max(8, stroke.thickness * 6)
        : stroke.tool === 'marker'
          ? Math.max(4, stroke.thickness * 3)
          : Math.max(0.5, stroke.thickness * pressure * (stroke.tool === 'pencil' ? 1.5 : 2))) * avgScale;
    const effOpacity = alpha * (stroke.tool === 'highlighter' ? 0.4 : stroke.tool === 'pencil' ? 0.75 : 1);
    if (effOpacity < 1 || blendMode !== BlendMode.Normal) {
      ops.push(setGraphicsState(getOrCreateExtGState(page, effOpacity, blendMode)));
    }
    ops.push(
      setStrokingColor(color),
      setFillingColor(color),
      setLineJoin(stroke.tool === 'marker' && pattern === 'solid' ? 2 : 1),
    );
    if (geometry.dots.length > 0) {
      for (const dot of geometry.dots) {
        const r = width(dot.pressure) / 2;
        appendDisk(ops, dot.x * sx, h - dot.y * sy, r, r);
      }
      ops.push(fill());
    }
    if (pattern !== 'solid') {
      ops.push(setLineCap(1));
      for (const dash of geometry.dashes) {
        if (!dash.length) continue;
        let pSum = 0;
        for (let i = 0; i < dash.length; i += 1) pSum += dash[i].pressure;
        ops.push(setLineWidth(width(pSum / dash.length)));
        appendPolyline(ops, dash, sx, sy, h);
        ops.push(strokeOp());
      }
    } else if (stroke.tool === 'pen') {
      ops.push(setLineCap(1));
      for (let i = 1; i < stroke.points.length; i += 1) {
        const a = stroke.points[i - 1];
        const b = stroke.points[i];
        const next = stroke.points[i + 1];
        ops.push(setLineWidth(width(b.pressure)), moveTo(a.x * sx, h - a.y * sy));
        if (next) {
          appendQuad(ops, a.x * sx, h - a.y * sy, b.x * sx, h - b.y * sy, ((b.x + next.x) / 2) * sx, h - ((b.y + next.y) / 2) * sy);
        } else {
          ops.push(lineTo(b.x * sx, h - b.y * sy));
        }
        ops.push(strokeOp());
      }
    } else if (stroke.tool === 'pencil') {
      ops.push(setLineCap(1));
      const lastP = stroke.points[stroke.points.length - 1]?.pressure ?? 0.5;
      ops.push(setLineWidth(Math.max(0.3, stroke.thickness * lastP * 0.75) * avgScale));
      for (let pass = 0; pass < 2; pass += 1) {
        const first = getPencilRenderPoint(stroke.points[0], pass);
        ops.push(moveTo(first.x * sx, h - first.y * sy));
        for (let i = 1; i < stroke.points.length; i += 1) {
          const p = getPencilRenderPoint(stroke.points[i], pass);
          ops.push(lineTo(p.x * sx, h - p.y * sy));
        }
        ops.push(strokeOp());
      }
    } else if (stroke.points.length > 1) {
      ops.push(setLineCap(stroke.tool === 'highlighter' ? 2 : 0), setLineWidth(width(1)));
      appendPolyline(ops, stroke.points, sx, sy, h);
      ops.push(strokeOp());
    }
  }

  ops.push(popGraphicsState());
  pushOperatorsChunked(page, ops);
}
