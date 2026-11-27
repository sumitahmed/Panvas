// ============================================
// Panvas — PowerPoint (.pptx) OOXML Import & Export Codec
// Node + Browser compatible (pure-TS XML + lazy fflate)
// ============================================

import type { DocxExportImageResolver } from './docxTypes.ts';
import type {
  PptxDeckData,
  PptxImageElement,
  PptxInkStroke,
  PptxShapeElement,
  PptxShapeKind,
  PptxSlide,
  PptxSlideElement,
  PptxSlideLayoutPreset,
  PptxTextElement,
  PptxTextParagraph,
  PptxTextRun,
} from './pptxTypes.ts';
import {
  attr,
  createXmlNode,
  decodeUtf8,
  extensionForMimeType,
  findChild,
  findChildren,
  guessMimeTypeFromPath,
  parseXml,
  readZipEntries,
  resolveArchiveRelTarget,
  serializeXml,
  writeZipEntries,
  type XmlNode,
} from './ooxmlZip.ts';

const EMU_PER_PX = 9525;
const DEFAULT_SLIDE_WIDTH = 960;
const DEFAULT_SLIDE_HEIGHT = 540;

let idCounter = 0;
function makeId(prefix: string): string {
  idCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${idCounter.toString(36)}`;
}

function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(b64, 'base64'));
  }
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

function parseDataUrl(dataUrl: string): { mimeType: string; bytes: Uint8Array } | null {
  const match = dataUrl.match(/^data:([^;]+);base64,(.+)$/i);
  if (!match) return null;
  return { mimeType: match[1], bytes: base64ToBytes(match[2]) };
}

function normalizeHex(raw: string | undefined): string | null {
  if (!raw) return null;
  const clean = raw.trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return null;
  return `#${clean.toUpperCase()}`;
}

export function createBlankSlide(preset: PptxSlideLayoutPreset = 'blank', order = 0): PptxSlide {
  const elements: PptxSlideElement[] = [];

  if (preset === 'title') {
    elements.push(
      {
        id: makeId('txt'),
        kind: 'text',
        x: 80,
        y: 165,
        width: 800,
        height: 110,
        paragraphs: [
          {
            align: 'center',
            runs: [{ text: 'Presentation Title', bold: true, fontSize: 38, color: '#111827' }],
          },
        ],
      },
      {
        id: makeId('txt'),
        kind: 'text',
        x: 140,
        y: 285,
        width: 680,
        height: 70,
        paragraphs: [
          {
            align: 'center',
            runs: [{ text: 'Click to add subtitle', fontSize: 18, color: '#4B5563' }],
          },
        ],
      },
    );
  } else if (preset === 'title-content') {
    elements.push(
      {
        id: makeId('txt'),
        kind: 'text',
        x: 56,
        y: 36,
        width: 848,
        height: 68,
        paragraphs: [
          {
            align: 'left',
            runs: [{ text: 'Slide Title', bold: true, fontSize: 28, color: '#111827' }],
          },
        ],
      },
      {
        id: makeId('txt'),
        kind: 'text',
        x: 56,
        y: 120,
        width: 848,
        height: 368,
        paragraphs: [
          { bullet: true, runs: [{ text: 'Key point one', fontSize: 18, color: '#1F2937' }] },
          { bullet: true, runs: [{ text: 'Key point two', fontSize: 18, color: '#1F2937' }] },
        ],
      },
    );
  } else if (preset === 'two-column') {
    elements.push(
      {
        id: makeId('txt'),
        kind: 'text',
        x: 56,
        y: 36,
        width: 848,
        height: 68,
        paragraphs: [
          {
            align: 'left',
            runs: [{ text: 'Comparison Slide', bold: true, fontSize: 28, color: '#111827' }],
          },
        ],
      },
      {
        id: makeId('txt'),
        kind: 'text',
        x: 56,
        y: 120,
        width: 404,
        height: 368,
        paragraphs: [
          { bullet: true, runs: [{ text: 'Left column point', fontSize: 16, color: '#1F2937' }] },
        ],
      },
      {
        id: makeId('txt'),
        kind: 'text',
        x: 500,
        y: 120,
        width: 404,
        height: 368,
        paragraphs: [
          { bullet: true, runs: [{ text: 'Right column point', fontSize: 16, color: '#1F2937' }] },
        ],
      },
    );
  }

  return {
    id: makeId('slide'),
    order,
    backgroundColor: '#FFFFFF',
    elements,
    inkStrokes: [],
    speakerNotes: '',
  };
}

export function createBlankDeck(options: {
  workspaceId: string;
  folderId?: string | null;
  notebookId?: string | null;
  sectionId?: string | null;
  title?: string;
}): PptxDeckData {
  const now = Date.now();
  return {
    id: makeId('deck'),
    workspaceId: options.workspaceId,
    folderId: options.folderId ?? null,
    notebookId: options.notebookId ?? null,
    sectionId: options.sectionId ?? null,
    title: options.title?.trim() || 'Untitled Presentation',
    slideWidth: DEFAULT_SLIDE_WIDTH,
    slideHeight: DEFAULT_SLIDE_HEIGHT,
    slides: [createBlankSlide('title', 0)],
    isPinned: false,
    createdAt: now,
    updatedAt: now,
    lastOpenedAt: now,
    deletedAt: null,
  };
}

interface RelEntry {
  id: string;
  type: string;
  target: string;
}

function parseRels(xmlText: string): Map<string, RelEntry> {
  const map = new Map<string, RelEntry>();
  if (!xmlText.trim()) return map;
  const root = parseXml(xmlText);
  for (const rel of findChildren(root, 'Relationship')) {
    const id = attr(rel, 'Id');
    const target = attr(rel, 'Target');
    if (id && target) {
      map.set(id, { id, type: attr(rel, 'Type') ?? '', target });
    }
  }
  return map;
}

function extractSolidFillHex(node: XmlNode | undefined): string | null {
  if (!node) return null;
  const solidFill = findChild(node, 'solidFill');
  if (!solidFill) return null;
  const srgb = findChild(solidFill, 'srgbClr');
  if (srgb) return normalizeHex(attr(srgb, 'val'));
  return null;
}

function extractParagraphs(txBody: XmlNode | undefined): PptxTextParagraph[] {
  if (!txBody) return [];
  const paragraphs: PptxTextParagraph[] = [];

  for (const pNode of findChildren(txBody, 'p')) {
    const pPr = findChild(pNode, 'pPr');
    const algn = attr(pPr, 'algn');
    const align: PptxTextParagraph['align'] =
      algn === 'ctr' ? 'center' : algn === 'r' ? 'right' : 'left';
    const bullet = Boolean(findChild(pPr, 'buChar') || findChild(pPr, 'buAutoNum')) && !findChild(pPr, 'buNone');

    const runs: PptxTextRun[] = [];
    for (const child of pNode.children) {
      if (child.localName === 'r') {
        const tNode = findChild(child, 't');
        const text = tNode?.text ?? '';
        if (text.length === 0) continue;
        const rPr = findChild(child, 'rPr');
        const szAttr = attr(rPr, 'sz');
        const szVal = szAttr ? Number.parseInt(szAttr, 10) : NaN;
        const color = extractSolidFillHex(rPr) ?? undefined;
        runs.push({
          text,
          bold: attr(rPr, 'b') === '1' || attr(rPr, 'b') === 'true' ? true : undefined,
          italic: attr(rPr, 'i') === '1' || attr(rPr, 'i') === 'true' ? true : undefined,
          color,
          fontSize: Number.isFinite(szVal) && szVal > 0 ? Math.round((szVal / 100) * 10) / 10 : undefined,
        });
      } else if (child.localName === 'br') {
        runs.push({ text: '\n' });
      }
    }

    if (runs.length === 0) {
      runs.push({ text: '' });
    }
    paragraphs.push({ align, bullet: bullet || undefined, runs });
  }

  return paragraphs;
}

function mapPresetToShapeKind(prst: string | undefined): PptxShapeKind {
  switch (prst) {
    case 'roundRect':
      return 'roundRect';
    case 'ellipse':
      return 'ellipse';
    case 'line':
    case 'straightConnector1':
      return 'line';
    case 'rightArrow':
    case 'leftArrow':
    case 'upArrow':
    case 'downArrow':
      return 'arrow';
    case 'triangle':
    case 'rtTriangle':
      return 'triangle';
    default:
      return 'rect';
  }
}

function extractGeometryPx(spPr: XmlNode | undefined, scale: number): { x: number; y: number; width: number; height: number } {
  const xfrm = findChild(spPr, 'xfrm');
  const off = findChild(xfrm, 'off');
  const ext = findChild(xfrm, 'ext');
  const x = Math.round(((Number(attr(off, 'x')) || 0) / EMU_PER_PX) * scale);
  const y = Math.round(((Number(attr(off, 'y')) || 0) / EMU_PER_PX) * scale);
  const width = Math.max(8, Math.round(((Number(attr(ext, 'cx')) || 120 * EMU_PER_PX) / EMU_PER_PX) * scale));
  const height = Math.max(4, Math.round(((Number(attr(ext, 'cy')) || 40 * EMU_PER_PX) / EMU_PER_PX) * scale));
  return { x, y, width, height };
}

export async function importPptxFile(
  bytes: Uint8Array,
  options: {
    workspaceId?: string;
    folderId?: string | null;
    notebookId?: string | null;
    sectionId?: string | null;
    title?: string;
    storeImage?: (bytes: Uint8Array, mimeType: string, fileName: string) => Promise<string>;
  } = {},
): Promise<{ deck: PptxDeckData; warnings: string[] }> {
  const entries = await readZipEntries(bytes);
  const presBytes = entries.get('ppt/presentation.xml');
  if (!presBytes) {
    throw new Error('Invalid .pptx file: ppt/presentation.xml is missing.');
  }

  const presRoot = parseXml(decodeUtf8(presBytes));
  const presRels = parseRels(decodeUtf8(entries.get('ppt/_rels/presentation.xml.rels')));
  const warnings: string[] = [];

  // Determine normalized slide dimensions (slideWidth = 960, preserving aspect ratio)
  const sldSz = findChild(presRoot, 'sldSz');
  const rawCx = Number(attr(sldSz, 'cx'));
  const rawCy = Number(attr(sldSz, 'cy'));
  const rawWidthPx = Number.isFinite(rawCx) && rawCx > 0 ? rawCx / EMU_PER_PX : DEFAULT_SLIDE_WIDTH;
  const rawHeightPx = Number.isFinite(rawCy) && rawCy > 0 ? rawCy / EMU_PER_PX : DEFAULT_SLIDE_HEIGHT;
  const slideWidth = DEFAULT_SLIDE_WIDTH;
  const scale = slideWidth / rawWidthPx;
  const slideHeight = Math.max(240, Math.round(rawHeightPx * scale));

  // Authoritative slide order via p:sldIdLst
  const slidePaths: string[] = [];
  const sldIdLst = findChild(presRoot, 'sldIdLst');
  if (sldIdLst) {
    for (const sldId of findChildren(sldIdLst, 'sldId')) {
      const rId = attr(sldId, 'r:id') ?? attr(sldId, 'id');
      const rel = rId ? presRels.get(rId) : undefined;
      if (rel) {
        slidePaths.push(resolveArchiveRelTarget('ppt', rel.target));
      }
    }
  }
  if (slidePaths.length === 0) {
    const discovered = [...entries.keys()]
      .filter(p => /^ppt\/slides\/slide\d+\.xml$/i.test(p))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    slidePaths.push(...discovered);
  }
  if (slidePaths.length === 0) {
    throw new Error('Invalid .pptx file: no slides found.');
  }

  let title = options.title?.trim() ?? '';
  const coreXml = decodeUtf8(entries.get('docProps/core.xml'));
  if (!title && coreXml) {
    try {
      const coreRoot = parseXml(coreXml);
      const t = findChild(coreRoot, 'title')?.text.trim();
      if (t) title = t;
    } catch {
      // Ignore metadata error
    }
  }

  const slides: PptxSlide[] = [];

  for (let idx = 0; idx < slidePaths.length; idx++) {
    const slidePath = slidePaths[idx];
    const slideBytes = entries.get(slidePath);
    if (!slideBytes) {
      warnings.push(`Missing slide XML "${slidePath}".`);
      continue;
    }

    const slideRoot = parseXml(decodeUtf8(slideBytes));
    const slideBaseName = slidePath.split('/').pop()!;
    const slideDir = slidePath.slice(0, Math.max(0, slidePath.lastIndexOf('/')));
    const slideRelsPath = `${slideDir}/_rels/${slideBaseName}.rels`;
    const slideRels = parseRels(decodeUtf8(entries.get(slideRelsPath)));

    const cSld = findChild(slideRoot, 'cSld');
    const bgNode = findChild(cSld, 'bg');
    const bgPr = findChild(bgNode, 'bgPr');
    const backgroundColor = extractSolidFillHex(bgPr) ?? '#FFFFFF';

    const spTree = findChild(cSld, 'spTree');
    const elements: PptxSlideElement[] = [];

    for (const node of spTree?.children ?? []) {
      if (node.localName === 'sp') {
        const nvSpPr = findChild(node, 'nvSpPr');
        const cNvSpPr = findChild(nvSpPr, 'cNvSpPr');
        const txBoxFlag = attr(cNvSpPr, 'txBox') === '1';
        const spPr = findChild(node, 'spPr');
        const txBody = findChild(node, 'txBody');
        const geom = extractGeometryPx(spPr, scale);
        const prstGeom = findChild(spPr, 'prstGeom');
        const prst = attr(prstGeom, 'prst');
        const fillColor = extractSolidFillHex(spPr);
        const lnNode = findChild(spPr, 'ln');
        const strokeColor = extractSolidFillHex(lnNode);
        const lnW = Number(attr(lnNode, 'w'));
        const strokeWidth = Number.isFinite(lnW) && lnW > 0 ? Math.max(1, Math.round((lnW / EMU_PER_PX) * scale)) : 0;

        const isShape =
          !txBoxFlag &&
          ((prst && prst !== 'rect') || fillColor !== null || strokeWidth > 0);

        if (isShape) {
          const shapeType = mapPresetToShapeKind(prst);
          const paragraphs = extractParagraphs(txBody);
          const plainText = paragraphs.map(p => p.runs.map(r => r.text).join('')).join('\n').trim();
          const shapeEl: PptxShapeElement = {
            id: makeId('shp'),
            kind: 'shape',
            shapeType,
            ...geom,
            fillColor,
            strokeColor: strokeColor ?? '#1E293B',
            strokeWidth: strokeWidth || 2,
            ...(plainText ? { text: plainText } : {}),
          };
          elements.push(shapeEl);
        } else if (txBody) {
          const paragraphs = extractParagraphs(txBody);
          const textEl: PptxTextElement = {
            id: makeId('txt'),
            kind: 'text',
            ...geom,
            paragraphs: paragraphs.length > 0 ? paragraphs : [{ align: 'left', runs: [{ text: '' }] }],
            fillColor,
          };
          elements.push(textEl);
        }
      } else if (node.localName === 'cxnSp') {
        const spPr = findChild(node, 'spPr');
        const geom = extractGeometryPx(spPr, scale);
        const lnNode = findChild(spPr, 'ln');
        const hasArrow = Boolean(findChild(lnNode, 'tailEnd'));
        const strokeColor = extractSolidFillHex(lnNode) ?? '#1E293B';
        const lnW = Number(attr(lnNode, 'w'));
        const strokeWidth = Number.isFinite(lnW) && lnW > 0 ? Math.max(1, Math.round((lnW / EMU_PER_PX) * scale)) : 2;
        elements.push({
          id: makeId('shp'),
          kind: 'shape',
          shapeType: hasArrow ? 'arrow' : 'line',
          ...geom,
          fillColor: null,
          strokeColor,
          strokeWidth,
        });
      } else if (node.localName === 'pic') {
        const nvPicPr = findChild(node, 'nvPicPr');
        const cNvPr = findChild(nvPicPr, 'cNvPr');
        const alt = attr(cNvPr, 'descr') ?? attr(cNvPr, 'title') ?? attr(cNvPr, 'name') ?? '';
        const blipFill = findChild(node, 'blipFill');
        const blip = findChild(blipFill, 'blip');
        const relId = attr(blip, 'r:embed') ?? attr(blip, 'embed');
        const spPr = findChild(node, 'spPr');
        const geom = extractGeometryPx(spPr, scale);

        if (relId) {
          const rel = slideRels.get(relId);
          if (!rel) {
            warnings.push(`Missing slide image relationship "${relId}" on ${slideBaseName}.`);
            continue;
          }
          const mediaPath = resolveArchiveRelTarget(slideDir, rel.target);
          const imgBytes = entries.get(mediaPath);
          if (!imgBytes) {
            warnings.push(`Missing media "${mediaPath}" referenced by ${slideBaseName}.`);
            continue;
          }
          const mimeType = guessMimeTypeFromPath(mediaPath);
          const fileName = mediaPath.split('/').pop() || `${relId}.png`;
          const picEl: PptxImageElement = {
            id: makeId('img'),
            kind: 'image',
            ...geom,
            mimeType,
            alt: alt || fileName,
          };
          if (options.storeImage) {
            picEl.fileId = await options.storeImage(imgBytes.slice(), mimeType, fileName);
          } else {
            picEl.dataUrl = `data:${mimeType};base64,${bytesToBase64(imgBytes)}`;
          }
          elements.push(picEl);
        }
      }
    }

    // Parse speaker notes if present
    let speakerNotes = '';
    for (const rel of slideRels.values()) {
      if (rel.type.toLowerCase().includes('notesslide')) {
        const notesPath = resolveArchiveRelTarget(slideDir, rel.target);
        const notesBytes = entries.get(notesPath);
        if (notesBytes) {
          const notesRoot = parseXml(decodeUtf8(notesBytes));
          const notesCsld = findChild(notesRoot, 'cSld');
          const notesSpTree = findChild(notesCsld, 'spTree');
          const noteLines: string[] = [];
          for (const sp of findChildren(notesSpTree, 'sp')) {
            const nvPr = findChild(findChild(sp, 'nvSpPr'), 'nvPr');
            const ph = findChild(nvPr, 'ph');
            if (attr(ph, 'type') === 'sldNum') continue;
            const txBody = findChild(sp, 'txBody');
            for (const para of extractParagraphs(txBody)) {
              const line = para.runs.map(r => r.text).join('');
              if (line.trim()) noteLines.push(line);
            }
          }
          speakerNotes = noteLines.join('\n');
        }
        break;
      }
    }

    slides.push({
      id: makeId('slide'),
      order: idx,
      backgroundColor,
      elements,
      inkStrokes: [],
      speakerNotes,
    });
  }

  if (slides.length === 0) {
    slides.push(createBlankSlide('blank', 0));
  }

  const now = Date.now();
  return {
    deck: {
      id: makeId('deck'),
      workspaceId: options.workspaceId ?? 'ws-default',
      folderId: options.folderId ?? null,
      notebookId: options.notebookId ?? null,
      sectionId: options.sectionId ?? null,
      title: title || 'Imported Presentation',
      slideWidth,
      slideHeight,
      slides,
      isPinned: false,
      createdAt: now,
      updatedAt: now,
      lastOpenedAt: now,
      deletedAt: null,
    },
    warnings,
  };
}

function buildTextBodyXml(paragraphs: PptxTextParagraph[], defaultColor = '#111827'): XmlNode {
  const pNodes = paragraphs.map(para => {
    const pPrAttrs: Record<string, string> = {};
    if (para.align === 'center') pPrAttrs.algn = 'ctr';
    else if (para.align === 'right') pPrAttrs.algn = 'r';
    else pPrAttrs.algn = 'l';

    const pPrChildren: XmlNode[] = [];
    if (para.bullet) {
      pPrChildren.push(createXmlNode('a:buChar', { char: '•' }));
    } else {
      pPrChildren.push(createXmlNode('a:buNone'));
    }

    const rNodes = (para.runs.length > 0 ? para.runs : [{ text: '' }]).map(run => {
      const rPrAttrs: Record<string, string> = { lang: 'en-US', dirty: '0' };
      if (run.bold) rPrAttrs.b = '1';
      if (run.italic) rPrAttrs.i = '1';
      if (run.fontSize && Number.isFinite(run.fontSize)) {
        rPrAttrs.sz = String(Math.round(run.fontSize * 100));
      }
      const hex = (normalizeHex(run.color) ?? defaultColor).slice(1);
      return createXmlNode('a:r', {}, [
        createXmlNode('a:rPr', rPrAttrs, [
          createXmlNode('a:solidFill', {}, [createXmlNode('a:srgbClr', { val: hex })]),
        ]),
        createXmlNode('a:t', {}, run.text),
      ]);
    });

    return createXmlNode('a:p', {}, [
      createXmlNode('a:pPr', pPrAttrs, pPrChildren),
      ...rNodes,
    ]);
  });

  if (pNodes.length === 0) {
    pNodes.push(createXmlNode('a:p', {}, [createXmlNode('a:endParaRPr', { lang: 'en-US' })]));
  }

  return createXmlNode('p:txBody', {}, [
    createXmlNode('a:bodyPr', { wrap: 'square', rtlCol: '0' }),
    createXmlNode('a:lstStyle'),
    ...pNodes,
  ]);
}

function shapeKindToPreset(kind: PptxShapeKind): string {
  switch (kind) {
    case 'roundRect':
      return 'roundRect';
    case 'ellipse':
      return 'ellipse';
    case 'line':
      return 'line';
    case 'arrow':
      return 'rightArrow';
    case 'triangle':
      return 'triangle';
    default:
      return 'rect';
  }
}

function buildInkStrokeShapeXml(stroke: PptxInkStroke, shapeId: number): XmlNode | null {
  if (!stroke.points.length) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const pt of stroke.points) {
    if (pt.x < minX) minX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y > maxY) maxY = pt.y;
  }
  const wPx = Math.max(1, maxX - minX);
  const hPx = Math.max(1, maxY - minY);
  const pathW = Math.max(1, Math.round(wPx * 10));
  const pathH = Math.max(1, Math.round(hPx * 10));

  const pathCmds: XmlNode[] = [];
  stroke.points.forEach((pt, idx) => {
    const x = String(Math.round(((pt.x - minX) / wPx) * pathW));
    const y = String(Math.round(((pt.y - minY) / hPx) * pathH));
    pathCmds.push(
      createXmlNode(idx === 0 ? 'a:moveTo' : 'a:lnTo', {}, [createXmlNode('a:pt', { x, y })]),
    );
  });
  if (stroke.points.length === 1) {
    pathCmds.push(createXmlNode('a:lnTo', {}, [createXmlNode('a:pt', { x: '1', y: '1' })]));
  }

  const hex = (normalizeHex(stroke.color) ?? '#111827').slice(1);
  const alphaPct = Math.round(Math.max(0.05, Math.min(1, stroke.opacity ?? 1)) * 100_000);
  const lnWidth = Math.max(EMU_PER_PX, Math.round((stroke.thickness || 2) * EMU_PER_PX));

  return createXmlNode('p:sp', {}, [
    createXmlNode('p:nvSpPr', {}, [
      createXmlNode('p:cNvPr', { id: String(shapeId), name: `Ink ${shapeId}` }),
      createXmlNode('p:cNvSpPr'),
      createXmlNode('p:nvPr'),
    ]),
    createXmlNode('p:spPr', {}, [
      createXmlNode('a:xfrm', {}, [
        createXmlNode('a:off', { x: String(Math.round(minX * EMU_PER_PX)), y: String(Math.round(minY * EMU_PER_PX)) }),
        createXmlNode('a:ext', { cx: String(Math.round(wPx * EMU_PER_PX)), cy: String(Math.round(hPx * EMU_PER_PX)) }),
      ]),
      createXmlNode('a:custGeom', {}, [
        createXmlNode('a:avLst'),
        createXmlNode('a:gdLst'),
        createXmlNode('a:ahLst'),
        createXmlNode('a:cxnLst'),
        createXmlNode('a:rect', { l: 'l', t: 't', r: 'r', b: 'b' }),
        createXmlNode('a:pathLst', {}, [
          createXmlNode('a:path', { w: String(pathW), h: String(pathH) }, pathCmds),
        ]),
      ]),
      createXmlNode('a:noFill'),
      createXmlNode('a:ln', { w: String(lnWidth), cap: 'rnd', cmpd: 'sng', algn: 'ctr' }, [
        createXmlNode('a:solidFill', {}, [
          createXmlNode('a:srgbClr', { val: hex }, [
            createXmlNode('a:alpha', { val: String(alphaPct) }),
          ]),
        ]),
        createXmlNode('a:round'),
      ]),
    ]),
  ]);
}

export async function exportPptxDeck(
  deck: PptxDeckData,
  options: {
    resolveImage?: DocxExportImageResolver;
    includeInkOverlay?: boolean;
  } = {},
): Promise<Uint8Array> {
  const orderedSlides = [...deck.slides].sort((a, b) => a.order - b.order);
  const slideWidthEmu = String(Math.round((deck.slideWidth || DEFAULT_SLIDE_WIDTH) * EMU_PER_PX));
  const slideHeightEmu = String(Math.round((deck.slideHeight || DEFAULT_SLIDE_HEIGHT) * EMU_PER_PX));

  const archiveEntries: Record<string, Uint8Array | string> = {};
  const mediaExtensions = new Set<string>();
  const contentTypeOverrides: XmlNode[] = [
    createXmlNode('Override', { PartName: '/ppt/presentation.xml', ContentType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml' }),
    createXmlNode('Override', { PartName: '/ppt/slideMasters/slideMaster1.xml', ContentType: 'application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml' }),
    createXmlNode('Override', { PartName: '/ppt/slideLayouts/slideLayout1.xml', ContentType: 'application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml' }),
    createXmlNode('Override', { PartName: '/ppt/theme/theme1.xml', ContentType: 'application/vnd.openxmlformats-officedocument.theme+xml' }),
    createXmlNode('Override', { PartName: '/docProps/core.xml', ContentType: 'application/vnd.openxmlformats-package.core-properties+xml' }),
  ];

  const presRelNodes: XmlNode[] = [
    createXmlNode('Relationship', {
      Id: 'rId1',
      Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster',
      Target: 'slideMasters/slideMaster1.xml',
    }),
    createXmlNode('Relationship', {
      Id: 'rId2',
      Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme',
      Target: 'theme/theme1.xml',
    }),
  ];
  const sldIdNodes: XmlNode[] = [];
  let nextMediaIdx = 1;
  let nextPresRelIdx = 3;

  for (let sIdx = 0; sIdx < orderedSlides.length; sIdx++) {
    const slide = orderedSlides[sIdx];
    const slideNum = sIdx + 1;
    const presRelId = `rId${nextPresRelIdx++}`;
    presRelNodes.push(
      createXmlNode('Relationship', {
        Id: presRelId,
        Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide',
        Target: `slides/slide${slideNum}.xml`,
      }),
    );
    sldIdNodes.push(createXmlNode('p:sldId', { id: String(256 + sIdx), 'r:id': presRelId }));
    contentTypeOverrides.push(
      createXmlNode('Override', {
        PartName: `/ppt/slides/slide${slideNum}.xml`,
        ContentType: 'application/vnd.openxmlformats-officedocument.presentationml.slide+xml',
      }),
    );

    const slideRelNodes: XmlNode[] = [
      createXmlNode('Relationship', {
        Id: 'rId1',
        Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout',
        Target: '../slideLayouts/slideLayout1.xml',
      }),
    ];
    let nextSlideRelIdx = 2;
    let nextShapeId = 2;
    const spTreeChildren: XmlNode[] = [
      createXmlNode('p:nvGrpSpPr', {}, [
        createXmlNode('p:cNvPr', { id: '1', name: '' }),
        createXmlNode('p:cNvGrpSpPr'),
        createXmlNode('p:nvPr'),
      ]),
      createXmlNode('p:grpSpPr', {}, [
        createXmlNode('a:xfrm', {}, [
          createXmlNode('a:off', { x: '0', y: '0' }),
          createXmlNode('a:ext', { cx: '0', cy: '0' }),
          createXmlNode('a:chOff', { x: '0', y: '0' }),
          createXmlNode('a:chExt', { cx: '0', cy: '0' }),
        ]),
      ]),
    ];

    for (const el of slide.elements) {
      const shapeId = nextShapeId++;
      const xEmu = String(Math.round(el.x * EMU_PER_PX));
      const yEmu = String(Math.round(el.y * EMU_PER_PX));
      const cxEmu = String(Math.max(EMU_PER_PX, Math.round(el.width * EMU_PER_PX)));
      const cyEmu = String(Math.max(EMU_PER_PX, Math.round(el.height * EMU_PER_PX)));

      if (el.kind === 'text') {
        const bgHex = normalizeHex(el.fillColor ?? undefined);
        const spPrChildren: XmlNode[] = [
          createXmlNode('a:xfrm', {}, [
            createXmlNode('a:off', { x: xEmu, y: yEmu }),
            createXmlNode('a:ext', { cx: cxEmu, cy: cyEmu }),
          ]),
          createXmlNode('a:prstGeom', { prst: 'rect' }, [createXmlNode('a:avLst')]),
          bgHex
            ? createXmlNode('a:solidFill', {}, [createXmlNode('a:srgbClr', { val: bgHex.slice(1) })])
            : createXmlNode('a:noFill'),
        ];

        spTreeChildren.push(
          createXmlNode('p:sp', {}, [
            createXmlNode('p:nvSpPr', {}, [
              createXmlNode('p:cNvPr', { id: String(shapeId), name: `TextBox ${shapeId}` }),
              createXmlNode('p:cNvSpPr', { txBox: '1' }),
              createXmlNode('p:nvPr'),
            ]),
            createXmlNode('p:spPr', {}, spPrChildren),
            buildTextBodyXml(el.paragraphs),
          ]),
        );
      } else if (el.kind === 'shape') {
        const fillHex = normalizeHex(el.fillColor ?? undefined);
        const strokeHex = (normalizeHex(el.strokeColor) ?? '#1E293B').slice(1);
        const lnWidth = Math.max(EMU_PER_PX, Math.round((el.strokeWidth || 2) * EMU_PER_PX));
        const spPrChildren: XmlNode[] = [
          createXmlNode('a:xfrm', {}, [
            createXmlNode('a:off', { x: xEmu, y: yEmu }),
            createXmlNode('a:ext', { cx: cxEmu, cy: cyEmu }),
          ]),
          createXmlNode('a:prstGeom', { prst: shapeKindToPreset(el.shapeType) }, [createXmlNode('a:avLst')]),
          fillHex
            ? createXmlNode('a:solidFill', {}, [createXmlNode('a:srgbClr', { val: fillHex.slice(1) })])
            : createXmlNode('a:noFill'),
          createXmlNode('a:ln', { w: String(lnWidth) }, [
            createXmlNode('a:solidFill', {}, [createXmlNode('a:srgbClr', { val: strokeHex })]),
          ]),
        ];

        const spChildren: XmlNode[] = [
          createXmlNode('p:nvSpPr', {}, [
            createXmlNode('p:cNvPr', { id: String(shapeId), name: `Shape ${shapeId}` }),
            createXmlNode('p:cNvSpPr'),
            createXmlNode('p:nvPr'),
          ]),
          createXmlNode('p:spPr', {}, spPrChildren),
        ];
        if (el.text) {
          spChildren.push(buildTextBodyXml([{ align: 'center', runs: [{ text: el.text, fontSize: 16 }] }]));
        }
        spTreeChildren.push(createXmlNode('p:sp', {}, spChildren));
      } else if (el.kind === 'image') {
        let imgBytes: Uint8Array | null = null;
        let mimeType = el.mimeType || 'image/png';
        if (el.dataUrl) {
          const parsed = parseDataUrl(el.dataUrl);
          if (parsed) {
            imgBytes = parsed.bytes;
            mimeType = parsed.mimeType;
          }
        }
        if (!imgBytes && el.fileId && options.resolveImage) {
          const resolved = await options.resolveImage(el.fileId);
          if (resolved?.bytes?.byteLength) {
            imgBytes = resolved.bytes;
            mimeType = resolved.mimeType || mimeType;
          }
        }
        if (!imgBytes) continue;

        const ext = extensionForMimeType(mimeType);
        mediaExtensions.add(ext);
        const mediaName = `image${nextMediaIdx++}.${ext}`;
        archiveEntries[`ppt/media/${mediaName}`] = imgBytes.slice();
        const imgRelId = `rId${nextSlideRelIdx++}`;
        slideRelNodes.push(
          createXmlNode('Relationship', {
            Id: imgRelId,
            Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image',
            Target: `../media/${mediaName}`,
          }),
        );

        spTreeChildren.push(
          createXmlNode('p:pic', {}, [
            createXmlNode('p:nvPicPr', {}, [
              createXmlNode('p:cNvPr', { id: String(shapeId), name: el.alt || mediaName, descr: el.alt || '' }),
              createXmlNode('p:cNvPicPr', {}, [createXmlNode('a:picLocks', { noChangeAspect: '1' })]),
              createXmlNode('p:nvPr'),
            ]),
            createXmlNode('p:blipFill', {}, [
              createXmlNode('a:blip', { 'r:embed': imgRelId }),
              createXmlNode('a:stretch', {}, [createXmlNode('a:fillRect')]),
            ]),
            createXmlNode('p:spPr', {}, [
              createXmlNode('a:xfrm', {}, [
                createXmlNode('a:off', { x: xEmu, y: yEmu }),
                createXmlNode('a:ext', { cx: cxEmu, cy: cyEmu }),
              ]),
              createXmlNode('a:prstGeom', { prst: 'rect' }, [createXmlNode('a:avLst')]),
            ]),
          ]),
        );
      }
    }

    if (options.includeInkOverlay !== false && slide.inkStrokes.length > 0) {
      for (const stroke of slide.inkStrokes) {
        const inkXml = buildInkStrokeShapeXml(stroke, nextShapeId++);
        if (inkXml) spTreeChildren.push(inkXml);
      }
    }

    if (slide.speakerNotes.trim().length > 0) {
      const notesRelId = `rId${nextSlideRelIdx++}`;
      slideRelNodes.push(
        createXmlNode('Relationship', {
          Id: notesRelId,
          Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide',
          Target: `../notesSlides/notesSlide${slideNum}.xml`,
        }),
      );
      contentTypeOverrides.push(
        createXmlNode('Override', {
          PartName: `/ppt/notesSlides/notesSlide${slideNum}.xml`,
          ContentType: 'application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml',
        }),
      );

      const noteParagraphs: PptxTextParagraph[] = slide.speakerNotes
        .split(/\r?\n/)
        .map(line => ({ align: 'left', runs: [{ text: line, fontSize: 12 }] }));

      archiveEntries[`ppt/notesSlides/notesSlide${slideNum}.xml`] = serializeXml(
        createXmlNode(
          'p:notes',
          {
            'xmlns:a': 'http://schemas.openxmlformats.org/drawingml/2006/main',
            'xmlns:r': 'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
            'xmlns:p': 'http://schemas.openxmlformats.org/presentationml/2006/main',
          },
          [
            createXmlNode('p:cSld', {}, [
              createXmlNode('p:spTree', {}, [
                createXmlNode('p:nvGrpSpPr', {}, [
                  createXmlNode('p:cNvPr', { id: '1', name: '' }),
                  createXmlNode('p:cNvGrpSpPr'),
                  createXmlNode('p:nvPr'),
                ]),
                createXmlNode('p:grpSpPr'),
                createXmlNode('p:sp', {}, [
                  createXmlNode('p:nvSpPr', {}, [
                    createXmlNode('p:cNvPr', { id: '2', name: 'Notes Placeholder' }),
                    createXmlNode('p:cNvSpPr', {}, [createXmlNode('a:spLocks', { noGrp: '1' })]),
                    createXmlNode('p:nvPr', {}, [createXmlNode('p:ph', { type: 'body', idx: '1' })]),
                  ]),
                  createXmlNode('p:spPr'),
                  buildTextBodyXml(noteParagraphs),
                ]),
              ]),
            ]),
          ],
        ),
      );

      archiveEntries[`ppt/notesSlides/_rels/notesSlide${slideNum}.xml.rels`] = serializeXml(
        createXmlNode('Relationships', { xmlns: 'http://schemas.openxmlformats.org/package/2006/relationships' }, [
          createXmlNode('Relationship', {
            Id: 'rId1',
            Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide',
            Target: `../slides/slide${slideNum}.xml`,
          }),
        ]),
      );
    }

    const bgHex = (normalizeHex(slide.backgroundColor) ?? '#FFFFFF').slice(1);
    archiveEntries[`ppt/slides/slide${slideNum}.xml`] = serializeXml(
      createXmlNode(
        'p:sld',
        {
          'xmlns:a': 'http://schemas.openxmlformats.org/drawingml/2006/main',
          'xmlns:r': 'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
          'xmlns:p': 'http://schemas.openxmlformats.org/presentationml/2006/main',
        },
        [
          createXmlNode('p:cSld', {}, [
            createXmlNode('p:bg', {}, [
              createXmlNode('p:bgPr', {}, [
                createXmlNode('a:solidFill', {}, [createXmlNode('a:srgbClr', { val: bgHex })]),
                createXmlNode('a:effectLst'),
              ]),
            ]),
            createXmlNode('p:spTree', {}, spTreeChildren),
          ]),
        ],
      ),
    );

    archiveEntries[`ppt/slides/_rels/slide${slideNum}.xml.rels`] = serializeXml(
      createXmlNode('Relationships', { xmlns: 'http://schemas.openxmlformats.org/package/2006/relationships' }, slideRelNodes),
    );
  }

  archiveEntries['ppt/presentation.xml'] = serializeXml(
    createXmlNode(
      'p:presentation',
      {
        'xmlns:a': 'http://schemas.openxmlformats.org/drawingml/2006/main',
        'xmlns:r': 'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
        'xmlns:p': 'http://schemas.openxmlformats.org/presentationml/2006/main',
      },
      [
        createXmlNode('p:sldMasterIdLst', {}, [
          createXmlNode('p:sldMasterId', { id: '2147483648', 'r:id': 'rId1' }),
        ]),
        createXmlNode('p:sldIdLst', {}, sldIdNodes),
        createXmlNode('p:sldSz', { cx: slideWidthEmu, cy: slideHeightEmu }),
        createXmlNode('p:notesSz', { cx: '6858000', cy: '9144000' }),
      ],
    ),
  );

  archiveEntries['ppt/_rels/presentation.xml.rels'] = serializeXml(
    createXmlNode('Relationships', { xmlns: 'http://schemas.openxmlformats.org/package/2006/relationships' }, presRelNodes),
  );

  archiveEntries['ppt/slideMasters/slideMaster1.xml'] = serializeXml(
    createXmlNode(
      'p:sldMaster',
      {
        'xmlns:a': 'http://schemas.openxmlformats.org/drawingml/2006/main',
        'xmlns:r': 'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
        'xmlns:p': 'http://schemas.openxmlformats.org/presentationml/2006/main',
      },
      [
        createXmlNode('p:cSld', {}, [
          createXmlNode('p:bg', {}, [
            createXmlNode('p:bgRef', { idx: '1001' }, [createXmlNode('a:schemeClr', { val: 'bg1' })]),
          ]),
          createXmlNode('p:spTree', {}, [
            createXmlNode('p:nvGrpSpPr', {}, [
              createXmlNode('p:cNvPr', { id: '1', name: '' }),
              createXmlNode('p:cNvGrpSpPr'),
              createXmlNode('p:nvPr'),
            ]),
            createXmlNode('p:grpSpPr'),
          ]),
        ]),
        createXmlNode('p:clrMap', {
          bg1: 'lt1', tx1: 'dk1', bg2: 'lt2', tx2: 'dk2',
          accent1: 'accent1', accent2: 'accent2', accent3: 'accent3', accent4: 'accent4', accent5: 'accent5', accent6: 'accent6',
          hlink: 'hlink', folHlink: 'folHlink',
        }),
        createXmlNode('p:sldLayoutIdLst', {}, [
          createXmlNode('p:sldLayoutId', { id: '2147483649', 'r:id': 'rId1' }),
        ]),
      ],
    ),
  );

  archiveEntries['ppt/slideMasters/_rels/slideMaster1.xml.rels'] = serializeXml(
    createXmlNode('Relationships', { xmlns: 'http://schemas.openxmlformats.org/package/2006/relationships' }, [
      createXmlNode('Relationship', {
        Id: 'rId1',
        Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout',
        Target: '../slideLayouts/slideLayout1.xml',
      }),
      createXmlNode('Relationship', {
        Id: 'rId2',
        Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme',
        Target: '../theme/theme1.xml',
      }),
    ]),
  );

  archiveEntries['ppt/slideLayouts/slideLayout1.xml'] = serializeXml(
    createXmlNode(
      'p:sldLayout',
      {
        'xmlns:a': 'http://schemas.openxmlformats.org/drawingml/2006/main',
        'xmlns:r': 'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
        'xmlns:p': 'http://schemas.openxmlformats.org/presentationml/2006/main',
        type: 'blank',
        preserve: '1',
      },
      [
        createXmlNode('p:cSld', { name: 'Blank' }, [
          createXmlNode('p:spTree', {}, [
            createXmlNode('p:nvGrpSpPr', {}, [
              createXmlNode('p:cNvPr', { id: '1', name: '' }),
              createXmlNode('p:cNvGrpSpPr'),
              createXmlNode('p:nvPr'),
            ]),
            createXmlNode('p:grpSpPr'),
          ]),
        ]),
      ],
    ),
  );

  archiveEntries['ppt/slideLayouts/_rels/slideLayout1.xml.rels'] = serializeXml(
    createXmlNode('Relationships', { xmlns: 'http://schemas.openxmlformats.org/package/2006/relationships' }, [
      createXmlNode('Relationship', {
        Id: 'rId1',
        Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster',
        Target: '../slideMasters/slideMaster1.xml',
      }),
    ]),
  );

  archiveEntries['ppt/theme/theme1.xml'] = serializeXml(
    createXmlNode('a:theme', { 'xmlns:a': 'http://schemas.openxmlformats.org/drawingml/2006/main', name: 'Panvas Theme' }, [
      createXmlNode('a:themeElements', {}, [
        createXmlNode('a:clrScheme', { name: 'Panvas' }, [
          createXmlNode('a:dk1', {}, [createXmlNode('a:srgbClr', { val: '111827' })]),
          createXmlNode('a:lt1', {}, [createXmlNode('a:srgbClr', { val: 'FFFFFF' })]),
          createXmlNode('a:dk2', {}, [createXmlNode('a:srgbClr', { val: '1E293B' })]),
          createXmlNode('a:lt2', {}, [createXmlNode('a:srgbClr', { val: 'F8FAFC' })]),
          createXmlNode('a:accent1', {}, [createXmlNode('a:srgbClr', { val: '2563EB' })]),
          createXmlNode('a:accent2', {}, [createXmlNode('a:srgbClr', { val: '059669' })]),
          createXmlNode('a:accent3', {}, [createXmlNode('a:srgbClr', { val: 'D97706' })]),
          createXmlNode('a:accent4', {}, [createXmlNode('a:srgbClr', { val: 'DC2626' })]),
          createXmlNode('a:accent5', {}, [createXmlNode('a:srgbClr', { val: '7C3AED' })]),
          createXmlNode('a:accent6', {}, [createXmlNode('a:srgbClr', { val: '0891B2' })]),
          createXmlNode('a:hlink', {}, [createXmlNode('a:srgbClr', { val: '2563EB' })]),
          createXmlNode('a:folHlink', {}, [createXmlNode('a:srgbClr', { val: '6D28D9' })]),
        ]),
        createXmlNode('a:fontScheme', { name: 'Panvas' }, [
          createXmlNode('a:majorFont', {}, [createXmlNode('a:latin', { typeface: 'Inter' })]),
          createXmlNode('a:minorFont', {}, [createXmlNode('a:latin', { typeface: 'Inter' })]),
        ]),
        createXmlNode('a:fmtScheme', { name: 'Panvas' }, [
          createXmlNode('a:fillStyleLst', {}, [createXmlNode('a:solidFill', {}, [createXmlNode('a:schemeClr', { val: 'phClr' })])]),
          createXmlNode('a:lnStyleLst', {}, [createXmlNode('a:ln', { w: '9525' }, [createXmlNode('a:solidFill', {}, [createXmlNode('a:schemeClr', { val: 'phClr' })])])]),
          createXmlNode('a:effectStyleLst', {}, [createXmlNode('a:effectStyle', {}, [createXmlNode('a:effectLst')])]),
          createXmlNode('a:bgFillStyleLst', {}, [createXmlNode('a:solidFill', {}, [createXmlNode('a:schemeClr', { val: 'phClr' })])]),
        ]),
      ]),
    ]),
  );

  archiveEntries['_rels/.rels'] = serializeXml(
    createXmlNode('Relationships', { xmlns: 'http://schemas.openxmlformats.org/package/2006/relationships' }, [
      createXmlNode('Relationship', {
        Id: 'rId1',
        Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument',
        Target: 'ppt/presentation.xml',
      }),
      createXmlNode('Relationship', {
        Id: 'rId2',
        Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/metadata/core-properties',
        Target: 'docProps/core.xml',
      }),
    ]),
  );

  archiveEntries['docProps/core.xml'] = serializeXml(
    createXmlNode(
      'cp:coreProperties',
      {
        'xmlns:cp': 'http://schemas.openxmlformats.org/package/2006/metadata/core-properties',
        'xmlns:dc': 'http://purl.org/dc/elements/1.1/',
        'xmlns:dcterms': 'http://purl.org/dc/terms/',
        'xmlns:xsi': 'http://www.w3.org/2001/XMLSchema-instance',
      },
      [
        createXmlNode('dc:title', {}, deck.title || 'Panvas Presentation'),
        createXmlNode('dc:creator', {}, 'Panvas'),
      ],
    ),
  );

  const defaultTypes: XmlNode[] = [
    createXmlNode('Default', { Extension: 'rels', ContentType: 'application/vnd.openxmlformats-package.relationships+xml' }),
    createXmlNode('Default', { Extension: 'xml', ContentType: 'application/xml' }),
  ];
  for (const ext of mediaExtensions) {
    const mime = ext === 'jpeg' ? 'image/jpeg' : `image/${ext}`;
    defaultTypes.push(createXmlNode('Default', { Extension: ext, ContentType: mime }));
  }

  archiveEntries['[Content_Types].xml'] = serializeXml(
    createXmlNode('Types', { xmlns: 'http://schemas.openxmlformats.org/package/2006/content-types' }, [
      ...defaultTypes,
      ...contentTypeOverrides,
    ]),
  );

  return writeZipEntries(archiveEntries);
}
