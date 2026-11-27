// ============================================
// Panvas — Word (.docx) OOXML Import & Export Codec
// Node + Browser compatible (pure-TS XML + lazy fflate)
// ============================================

import {
  DEFAULT_DOCX_PAGE_SETUP,
  type DocxEmbeddedImage,
  type DocxExportImageResolver,
  type DocxImportResult,
  type DocxPageSetup,
  type WordDocumentData,
} from './docxTypes.ts';
import {
  attr,
  collectDescendantText,
  createXmlNode,
  decodeUtf8,
  extensionForMimeType,
  findChild,
  findChildren,
  getZipEntry,
  getZipEntryPath,
  guessMimeTypeFromPath,
  parseXml,
  readZipEntries,
  resolveArchiveRelTarget,
  serializeXml,
  writeZipEntries,
  type XmlNode,
} from './ooxmlZip.ts';

const EMU_PER_PX = 9525;
const TWIPS_PER_PX = 15; // 1 inch = 1440 twips = 96 CSS px

const WORD_HIGHLIGHT_HEX: Record<string, string> = {
  yellow: '#fef08a',
  green: '#bbf7d0',
  cyan: '#a5f3fc',
  magenta: '#f5d0fe',
  blue: '#bfdbfe',
  red: '#fecaca',
  darkBlue: '#93c5fd',
  darkCyan: '#67e8f9',
  darkGreen: '#86efac',
  darkMagenta: '#e879f9',
  darkRed: '#fca5a5',
  darkYellow: '#fde047',
  darkGray: '#d1d5db',
  lightGray: '#e5e7eb',
  black: '#1f2937',
  white: '#ffffff',
};

const MONOSPACE_FONTS = new Set([
  'consolas',
  'courier new',
  'courier',
  'jetbrains mono',
  'fira code',
  'menlo',
  'monaco',
  'source code pro',
  'roboto mono',
  'monospace',
]);

interface DocxRel {
  id: string;
  type: string;
  target: string;
  targetMode?: string;
}

interface DocxStyleInfo {
  id: string;
  name: string;
  basedOn?: string;
  outlineLvl?: number;
  align?: 'left' | 'center' | 'right' | 'justify';
  rPr?: XmlNode;
}

type TipTapMark = { type: string; attrs?: Record<string, unknown> };
type TipTapNode = {
  type: string;
  attrs?: Record<string, unknown>;
  content?: TipTapNode[];
  text?: string;
  marks?: TipTapMark[];
};

let docIdSeq = 0;
function nextWordDocId(prefix: string): string {
  docIdSeq += 1;
  return `${prefix}-${Date.now().toString(36)}-${docIdSeq.toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export function sanitizeOfficeLinkUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || /[\x00-\x1f]/.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:' || parsed.protocol === 'mailto:') {
      return trimmed;
    }
    return null;
  } catch {
    return null;
  }
}

function normalizeHexColor(val: string | undefined): string | null {
  if (!val) return null;
  const clean = val.trim().replace(/^#/, '');
  if (!clean || clean.toLowerCase() === 'auto' || clean.toLowerCase() === 'none') return null;
  if (/^[0-9a-fA-F]{6}$/.test(clean)) return `#${clean.toLowerCase()}`;
  if (/^[0-9a-fA-F]{3}$/.test(clean)) {
    return `#${clean[0]}${clean[0]}${clean[1]}${clean[1]}${clean[2]}${clean[2]}`.toLowerCase();
  }
  return null;
}

function parseRelationships(xmlText: string): Map<string, DocxRel> {
  const map = new Map<string, DocxRel>();
  if (!xmlText.trim()) return map;
  try {
    const root = parseXml(xmlText);
    for (const rel of findChildren(root, 'Relationship')) {
      const id = attr(rel, 'Id');
      const target = attr(rel, 'Target');
      if (!id || !target) continue;
      map.set(id, {
        id,
        type: attr(rel, 'Type') ?? '',
        target,
        targetMode: attr(rel, 'TargetMode'),
      });
    }
  } catch {
    // Tolerate malformed optional relationship parts.
  }
  return map;
}

function mapAlignment(jcVal: string | undefined): 'left' | 'center' | 'right' | 'justify' | undefined {
  if (!jcVal) return undefined;
  const v = jcVal.toLowerCase();
  if (v === 'center') return 'center';
  if (v === 'right' || v === 'end') return 'right';
  if (v === 'both' || v === 'justify') return 'justify';
  if (v === 'left' || v === 'start') return 'left';
  return undefined;
}

function parseStyles(xmlText: string): Map<string, DocxStyleInfo> {
  const map = new Map<string, DocxStyleInfo>();
  if (!xmlText.trim()) return map;
  try {
    const root = parseXml(xmlText);
    for (const style of findChildren(root, 'style')) {
      const id = attr(style, 'w:styleId') ?? attr(style, 'styleId');
      if (!id) continue;
      const nameNode = findChild(style, 'name');
      const basedOnNode = findChild(style, 'basedOn');
      const pPr = findChild(style, 'pPr');
      const outlineNode = findChild(pPr, 'outlineLvl');
      const outlineVal = attr(outlineNode, 'w:val') ?? attr(outlineNode, 'val');
      const outlineLvl = outlineVal !== undefined ? Number.parseInt(outlineVal, 10) : undefined;
      const jcNode = findChild(pPr, 'jc');
      const align = mapAlignment(attr(jcNode, 'w:val') ?? attr(jcNode, 'val'));
      map.set(id, {
        id,
        name: attr(nameNode, 'w:val') ?? attr(nameNode, 'val') ?? id,
        basedOn: attr(basedOnNode, 'w:val') ?? attr(basedOnNode, 'val'),
        outlineLvl: Number.isFinite(outlineLvl) ? outlineLvl : undefined,
        align,
        rPr: findChild(style, 'rPr'),
      });
    }
  } catch {
    // Ignore non-critical styles.xml errors.
  }
  return map;
}

function parseNumbering(xmlText: string): Map<string, 'bullet' | 'ordered'> {
  const numFmtByNumId = new Map<string, 'bullet' | 'ordered'>();
  if (!xmlText.trim()) return numFmtByNumId;
  try {
    const root = parseXml(xmlText);
    const abstractFmts = new Map<string, 'bullet' | 'ordered'>();

    for (const abs of findChildren(root, 'abstractNum')) {
      const absId = attr(abs, 'w:abstractNumId') ?? attr(abs, 'abstractNumId');
      if (!absId) continue;
      const lvl = findChild(abs, 'lvl');
      const numFmtNode = findChild(lvl, 'numFmt');
      const fmt = (attr(numFmtNode, 'w:val') ?? attr(numFmtNode, 'val') ?? '').toLowerCase();
      abstractFmts.set(absId, fmt === 'bullet' ? 'bullet' : 'ordered');
    }

    for (const num of findChildren(root, 'num')) {
      const numId = attr(num, 'w:numId') ?? attr(num, 'numId');
      const absRef = findChild(num, 'abstractNumId');
      const absId = attr(absRef, 'w:val') ?? attr(absRef, 'val');
      if (numId && absId) {
        numFmtByNumId.set(numId, abstractFmts.get(absId) ?? 'bullet');
      }
    }
  } catch {
    // Ignore optional numbering parse failures.
  }
  return numFmtByNumId;
}

function isToggleEnabled(rPr: XmlNode | undefined, localName: string): boolean | undefined {
  const node = findChild(rPr, localName);
  if (!node) return undefined;
  const val = (attr(node, 'w:val') ?? attr(node, 'val') ?? '').toLowerCase();
  return val !== '0' && val !== 'false' && val !== 'off' && val !== 'none';
}

function extractRunMarks(
  rPr: XmlNode | undefined,
  styleRPr: XmlNode | undefined,
  extraLinkHref?: string,
): TipTapMark[] {
  const marks: TipTapMark[] = [];
  const bold = isToggleEnabled(rPr, 'b') ?? isToggleEnabled(styleRPr, 'b') ?? false;
  const italic = isToggleEnabled(rPr, 'i') ?? isToggleEnabled(styleRPr, 'i') ?? false;
  const underline = isToggleEnabled(rPr, 'u') ?? isToggleEnabled(styleRPr, 'u') ?? false;
  const strike =
    (isToggleEnabled(rPr, 'strike') ?? isToggleEnabled(rPr, 'dstrike') ?? isToggleEnabled(styleRPr, 'strike')) || false;

  if (bold) marks.push({ type: 'bold' });
  if (italic) marks.push({ type: 'italic' });
  if (underline) marks.push({ type: 'underline' });
  if (strike) marks.push({ type: 'strike' });

  const rFonts = findChild(rPr, 'rFonts') ?? findChild(styleRPr, 'rFonts');
  const rawFontFamily = (
    attr(rFonts, 'w:ascii') ??
    attr(rFonts, 'w:hAnsi') ??
    attr(rFonts, 'w:cs') ??
    ''
  ).trim();
  const rStyle = findChild(rPr, 'rStyle');
  const rStyleVal = (attr(rStyle, 'w:val') ?? attr(rStyle, 'val') ?? '').toLowerCase();
  const isMono = MONOSPACE_FONTS.has(rawFontFamily.toLowerCase()) || rStyleVal.includes('code');
  if (isMono) {
    marks.push({ type: 'code' });
  }

  const textStyleAttrs: Record<string, string> = {};
  const colorNode = findChild(rPr, 'color') ?? findChild(styleRPr, 'color');
  const hexColor = normalizeHexColor(attr(colorNode, 'w:val') ?? attr(colorNode, 'val'));
  if (hexColor) {
    textStyleAttrs.color = hexColor;
  }

  const szNode = findChild(rPr, 'sz') ?? findChild(styleRPr, 'sz');
  const szRaw = attr(szNode, 'w:val') ?? attr(szNode, 'val');
  if (szRaw) {
    const halfPts = Number.parseFloat(szRaw);
    if (Number.isFinite(halfPts) && halfPts >= 10 && halfPts <= 288) {
      const pt = Math.round((halfPts / 2) * 10) / 10;
      textStyleAttrs.fontSize = `${pt}pt`;
    }
  }

  if (rawFontFamily && !isMono) {
    textStyleAttrs.fontFamily = rawFontFamily;
  }

  if (Object.keys(textStyleAttrs).length > 0) {
    marks.push({ type: 'textStyle', attrs: textStyleAttrs });
  }

  const highlightNode = findChild(rPr, 'highlight');
  const highlightVal = attr(highlightNode, 'w:val') ?? attr(highlightNode, 'val');
  if (highlightVal && highlightVal !== 'none') {
    const mapped = WORD_HIGHLIGHT_HEX[highlightVal] ?? normalizeHexColor(highlightVal);
    if (mapped) {
      marks.push({ type: 'highlight', attrs: { color: mapped } });
    }
  } else {
    const shdNode = findChild(rPr, 'shd');
    const shdHex = normalizeHexColor(attr(shdNode, 'w:fill') ?? attr(shdNode, 'fill'));
    if (shdHex && shdHex !== '#ffffff') {
      marks.push({ type: 'highlight', attrs: { color: shdHex } });
    }
  }

  if (extraLinkHref) {
    marks.push({
      type: 'link',
      attrs: { href: extraLinkHref, target: '_blank', rel: 'noopener noreferrer' },
    });
  }
  return marks;
}

function findDescendantByLocalName(node: XmlNode | undefined, localName: string): XmlNode | undefined {
  if (!node) return undefined;
  for (const child of node.children) {
    if (child.localName === localName) return child;
    const nested = findDescendantByLocalName(child, localName);
    if (nested) return nested;
  }
  return undefined;
}

function findAllDescendantsByLocalName(node: XmlNode | undefined, localName: string, out: XmlNode[] = []): XmlNode[] {
  if (!node) return out;
  for (const child of node.children) {
    if (child.localName === localName) out.push(child);
    findAllDescendantsByLocalName(child, localName, out);
  }
  return out;
}

function resolveHeadingLevel(
  pPr: XmlNode | undefined,
  styles: Map<string, DocxStyleInfo>,
): 1 | 2 | 3 | 4 | 5 | 6 | null {
  const pStyle = findChild(pPr, 'pStyle');
  const styleId = attr(pStyle, 'w:val') ?? attr(pStyle, 'val');
  if (styleId) {
    const info = styles.get(styleId);
    const candidates = [styleId, info?.name ?? '', info?.basedOn ?? ''];
    for (const candidate of candidates) {
      const m = candidate.match(/^(?:Heading|heading)\s*([1-6])$/);
      if (m) return Number.parseInt(m[1], 10) as 1 | 2 | 3 | 4 | 5 | 6;
      if (/^Title$/i.test(candidate)) return 1;
      if (/^Subtitle$/i.test(candidate)) return 2;
    }
    if (info?.outlineLvl !== undefined && info.outlineLvl >= 0 && info.outlineLvl <= 5) {
      return (info.outlineLvl + 1) as 1 | 2 | 3 | 4 | 5 | 6;
    }
  }
  const outlineNode = findChild(pPr, 'outlineLvl');
  const outlineVal = attr(outlineNode, 'w:val') ?? attr(outlineNode, 'val');
  if (outlineVal !== undefined) {
    const lvl = Number.parseInt(outlineVal, 10);
    if (lvl >= 0 && lvl <= 5) return (lvl + 1) as 1 | 2 | 3 | 4 | 5 | 6;
  }
  return null;
}

function twipsToPx(raw: string | undefined, fallback: number, min = 0, max = 3200): number {
  if (!raw) return fallback;
  const val = Number.parseFloat(raw);
  if (!Number.isFinite(val)) return fallback;
  return Math.max(min, Math.min(max, Math.round(val / TWIPS_PER_PX)));
}

function parsePageSetup(
  docRoot: XmlNode,
  body: XmlNode,
  rels: Map<string, DocxRel>,
  entries: ReadonlyMap<string, Uint8Array>,
  docDir: string,
): { pageSetup: DocxPageSetup; headerText?: string; footerText?: string } {
  // Locate sectPr as direct child of w:body or inside final paragraph's w:pPr
  let sectPr = findChild(body, 'sectPr');
  if (!sectPr) {
    const allSectPr = findAllDescendantsByLocalName(body, 'sectPr');
    sectPr = allSectPr[allSectPr.length - 1];
  }

  const pgSz = findChild(sectPr, 'pgSz');
  const pgMar = findChild(sectPr, 'pgMar');
  const rawW = twipsToPx(attr(pgSz, 'w:w') ?? attr(pgSz, 'w'), DEFAULT_DOCX_PAGE_SETUP.pageWidthPx, 360, 2400);
  const rawH = twipsToPx(attr(pgSz, 'w:h') ?? attr(pgSz, 'h'), DEFAULT_DOCX_PAGE_SETUP.pageHeightPx, 360, 3200);
  const rawOrient = (attr(pgSz, 'w:orient') ?? attr(pgSz, 'orient') ?? '').toLowerCase();
  const orientation: 'portrait' | 'landscape' =
    rawOrient === 'landscape' || rawW > rawH ? 'landscape' : 'portrait';

  const bgNode = findChild(docRoot, 'background');
  const bgHex = normalizeHexColor(attr(bgNode, 'w:color') ?? attr(bgNode, 'color'));

  const pageSetup: DocxPageSetup = {
    pageWidthPx: rawW,
    pageHeightPx: rawH,
    orientation,
    margins: {
      topPx: twipsToPx(attr(pgMar, 'w:top') ?? attr(pgMar, 'top'), DEFAULT_DOCX_PAGE_SETUP.margins.topPx, 16, 288),
      rightPx: twipsToPx(attr(pgMar, 'w:right') ?? attr(pgMar, 'right'), DEFAULT_DOCX_PAGE_SETUP.margins.rightPx, 16, 288),
      bottomPx: twipsToPx(attr(pgMar, 'w:bottom') ?? attr(pgMar, 'bottom'), DEFAULT_DOCX_PAGE_SETUP.margins.bottomPx, 16, 288),
      leftPx: twipsToPx(attr(pgMar, 'w:left') ?? attr(pgMar, 'left'), DEFAULT_DOCX_PAGE_SETUP.margins.leftPx, 16, 288),
    },
    backgroundColor: bgHex ?? DEFAULT_DOCX_PAGE_SETUP.backgroundColor,
  };

  const readPartText = (refLocalName: string): string | undefined => {
    const refs = findChildren(sectPr, refLocalName);
    const chosen = refs.find(r => (attr(r, 'w:type') ?? attr(r, 'type') ?? 'default') === 'default') ?? refs[0];
    const rId = attr(chosen, 'r:id') ?? attr(chosen, 'id');
    if (!rId) return undefined;
    const rel = rels.get(rId);
    if (!rel) return undefined;
    const partPath = resolveArchiveRelTarget(docDir, rel.target);
    const partBytes = getZipEntry(entries, partPath);
    if (!partBytes) return undefined;
    try {
      const text = collectDescendantText(parseXml(decodeUtf8(partBytes)), 't').trim();
      return text || undefined;
    } catch {
      return undefined;
    }
  };

  return {
    pageSetup,
    headerText: readPartText('headerReference'),
    footerText: readPartText('footerReference'),
  };
}

function discoverMainDocumentPath(entries: ReadonlyMap<string, Uint8Array>): string | undefined {
  const rootRelsBytes = getZipEntry(entries, '_rels/.rels');
  if (rootRelsBytes) {
    const rootRels = parseRelationships(decodeUtf8(rootRelsBytes));
    for (const rel of rootRels.values()) {
      if (rel.type.toLowerCase().includes('officedocument')) {
        const candidate = resolveArchiveRelTarget('', rel.target);
        const found = getZipEntryPath(entries, candidate);
        if (found) return found;
      }
    }
  }
  return getZipEntryPath(entries, 'word/document.xml');
}

export async function parseDocxArchive(bytes: Uint8Array, fallbackTitle = 'Imported Document'): Promise<DocxImportResult> {
  const entries = await readZipEntries(bytes);
  const mainDocPath = discoverMainDocumentPath(entries);
  const docBytes = mainDocPath ? entries.get(mainDocPath) : undefined;
  if (!mainDocPath || !docBytes) {
    throw new Error('Invalid .docx file: word/document.xml is missing.');
  }

  const slashIdx = mainDocPath.lastIndexOf('/');
  const docDir = slashIdx >= 0 ? mainDocPath.slice(0, slashIdx) : '';
  const docFile = slashIdx >= 0 ? mainDocPath.slice(slashIdx + 1) : mainDocPath;
  const docRelsPath = docDir ? `${docDir}/_rels/${docFile}.rels` : `_rels/${docFile}.rels`;

  const docRoot = parseXml(decodeUtf8(docBytes));
  const body = findChild(docRoot, 'body');
  if (!body) {
    throw new Error('Invalid .docx file: document body is missing.');
  }

  const rels = parseRelationships(decodeUtf8(getZipEntry(entries, docRelsPath)));
  const styles = parseStyles(decodeUtf8(getZipEntry(entries, docDir ? `${docDir}/styles.xml` : 'word/styles.xml')));
  const numbering = parseNumbering(decodeUtf8(getZipEntry(entries, docDir ? `${docDir}/numbering.xml` : 'word/numbering.xml')));
  const { pageSetup, headerText, footerText } = parsePageSetup(docRoot, body, rels, entries, docDir || 'word');

  let docTitle = '';
  const coreXml = decodeUtf8(getZipEntry(entries, 'docProps/core.xml'));
  if (coreXml) {
    try {
      const coreRoot = parseXml(coreXml);
      const titleNode = findChild(coreRoot, 'title');
      if (titleNode?.text.trim()) docTitle = titleNode.text.trim();
    } catch {
      // Ignore non-critical metadata errors.
    }
  }

  const warnings: string[] = [];
  const images: DocxEmbeddedImage[] = [];
  const imageByRelId = new Map<string, DocxEmbeddedImage>();

  const registerImage = (relId: string, widthPx?: number, heightPx?: number, alt?: string): DocxEmbeddedImage | null => {
    const existing = imageByRelId.get(relId);
    if (existing) return existing;
    const rel = rels.get(relId);
    if (!rel) {
      warnings.push(`Missing media relationship for ${relId}.`);
      return null;
    }
    const targetPath = resolveArchiveRelTarget(docDir || 'word', rel.target);
    const mediaBytes = getZipEntry(entries, targetPath);
    if (!mediaBytes) {
      warnings.push(`Embedded image "${targetPath}" was missing in archive.`);
      return null;
    }
    const fileName = targetPath.split('/').pop() || `${relId}.png`;
    const img: DocxEmbeddedImage = {
      relId,
      fileName,
      mimeType: guessMimeTypeFromPath(fileName),
      bytes: mediaBytes.slice(),
      widthPx,
      heightPx,
      alt,
    };
    imageByRelId.set(relId, img);
    images.push(img);
    return img;
  };

  const extractImageFromDrawingOrPict = (container: XmlNode): TipTapNode[] => {
    const found: TipTapNode[] = [];

    // DrawingML (wp:inline / wp:anchor -> a:blip)
    const blips = findAllDescendantsByLocalName(container, 'blip');
    if (blips.length > 0) {
      const extent = findDescendantByLocalName(container, 'extent');
      const cx = Number.parseInt(attr(extent, 'cx') ?? '', 10);
      const cy = Number.parseInt(attr(extent, 'cy') ?? '', 10);
      const widthPx = Number.isFinite(cx) && cx > 0 ? Math.max(24, Math.round(cx / EMU_PER_PX)) : undefined;
      const heightPx = Number.isFinite(cy) && cy > 0 ? Math.max(24, Math.round(cy / EMU_PER_PX)) : undefined;
      const docPr = findDescendantByLocalName(container, 'docPr');
      const alt = attr(docPr, 'descr') ?? attr(docPr, 'name') ?? '';

      for (const blip of blips) {
        const embedId = attr(blip, 'r:embed') ?? attr(blip, 'embed') ?? attr(blip, 'r:link');
        if (!embedId) continue;
        const registered = registerImage(embedId, widthPx, heightPx, alt);
        if (registered) {
          found.push({
            type: 'image',
            attrs: {
              fileId: registered.relId,
              alt: registered.alt || registered.fileName,
              width: registered.widthPx ?? 480,
              height: registered.heightPx ?? 320,
            },
          });
        }
      }
      return found;
    }

    // Legacy VML (w:pict -> v:imagedata)
    const vmlImgs = findAllDescendantsByLocalName(container, 'imagedata');
    for (const vImg of vmlImgs) {
      const relId = attr(vImg, 'r:id') ?? attr(vImg, 'o:relid') ?? attr(vImg, 'id');
      if (!relId) continue;
      const alt = attr(vImg, 'o:title') ?? attr(vImg, 'title') ?? '';
      const registered = registerImage(relId, undefined, undefined, alt);
      if (registered) {
        found.push({
          type: 'image',
          attrs: {
            fileId: registered.relId,
            alt: registered.alt || registered.fileName,
            width: registered.widthPx ?? 480,
            height: registered.heightPx ?? 320,
          },
        });
      }
    }
    return found;
  };

  interface ParsedParagraphResult {
    block: TipTapNode | null;
    listType?: 'bullet' | 'ordered';
    images: TipTapNode[];
    extraBlocks: TipTapNode[];
  }

  const parseParagraph = (pNode: XmlNode): ParsedParagraphResult => {
    const pPr = findChild(pNode, 'pPr');
    const pStyleNode = findChild(pPr, 'pStyle');
    const pStyleId = attr(pStyleNode, 'w:val') ?? attr(pStyleNode, 'val');
    const styleInfo = pStyleId ? styles.get(pStyleId) : undefined;

    const headingLevel = resolveHeadingLevel(pPr, styles);
    const jcNode = findChild(pPr, 'jc');
    const align = mapAlignment(attr(jcNode, 'w:val') ?? attr(jcNode, 'val')) ?? styleInfo?.align;

    const numPr = findChild(pPr, 'numPr');
    const numIdNode = findChild(numPr, 'numId');
    const numId = attr(numIdNode, 'w:val') ?? attr(numIdNode, 'val');
    const listType = numId && numId !== '0' ? (numbering.get(numId) ?? 'bullet') : undefined;

    const inlineNodes: TipTapNode[] = [];
    const blockImages: TipTapNode[] = [];
    const extraBlocks: TipTapNode[] = [];

    const appendTextRun = (text: string, marks: TipTapMark[]) => {
      if (!text) return;
      const node: TipTapNode = { type: 'text', text };
      if (marks.length > 0) node.marks = marks;
      inlineNodes.push(node);
    };

    const processRun = (rNode: XmlNode, linkHref?: string) => {
      const rPr = findChild(rNode, 'rPr');
      const marks = extractRunMarks(rPr, styleInfo?.rPr, linkHref);
      for (const child of rNode.children) {
        if (child.localName === 't') {
          appendTextRun(child.text, marks);
        } else if (child.localName === 'br' || child.localName === 'cr') {
          inlineNodes.push({ type: 'hardBreak' });
        } else if (child.localName === 'tab') {
          appendTextRun('\t', marks);
        } else if (child.localName === 'noBreakHyphen') {
          appendTextRun('-', marks);
        } else if (child.localName === 'drawing' || child.localName === 'pict') {
          blockImages.push(...extractImageFromDrawingOrPict(child));
          // Also recover text inside Word text boxes (wps:txbx / v:textbox -> w:txbxContent)
          const txbxList = findAllDescendantsByLocalName(child, 'txbxContent');
          for (const txbx of txbxList) {
            extraBlocks.push(...extractBlocksFromContainer(txbx));
          }
        } else if (child.localName === 'AlternateContent') {
          processAlternateInline(child, linkHref);
        }
        // Intentionally skip instrText, delText, fldChar, rPr
      }
    };

    const processAlternateInline = (altNode: XmlNode, linkHref?: string) => {
      const choice = findChild(altNode, 'Choice');
      const fallback = findChild(altNode, 'Fallback');
      const beforeInline = inlineNodes.length;
      const beforeImgs = blockImages.length;
      const beforeExtra = extraBlocks.length;
      if (choice) processInlineChildren(choice, linkHref);
      if (
        inlineNodes.length === beforeInline &&
        blockImages.length === beforeImgs &&
        extraBlocks.length === beforeExtra &&
        fallback
      ) {
        processInlineChildren(fallback, linkHref);
      }
    };

    const processInlineChildren = (container: XmlNode, linkHref?: string) => {
      for (const child of container.children) {
        const name = child.localName;
        if (name === 'r') {
          processRun(child, linkHref);
        } else if (name === 'hyperlink') {
          const rId = attr(child, 'r:id') ?? attr(child, 'id');
          const rel = rId ? rels.get(rId) : undefined;
          const safeHref = rel ? sanitizeOfficeLinkUrl(rel.target) : null;
          if (rel && !safeHref) {
            warnings.push(`Blocked unsafe hyperlink target "${rel.target}".`);
          }
          processInlineChildren(child, safeHref ?? linkHref);
        } else if (name === 'sdt') {
          const sdtContent = findChild(child, 'sdtContent');
          if (sdtContent) processInlineChildren(sdtContent, linkHref);
        } else if (
          name === 'sdtContent' ||
          name === 'ins' ||
          name === 'smartTag' ||
          name === 'fldSimple' ||
          name === 'customXml' ||
          name === 'moveTo'
        ) {
          processInlineChildren(child, linkHref);
        } else if (name === 'AlternateContent') {
          processAlternateInline(child, linkHref);
        } else if (name === 'drawing' || name === 'pict') {
          blockImages.push(...extractImageFromDrawingOrPict(child));
          for (const txbx of findAllDescendantsByLocalName(child, 'txbxContent')) {
            extraBlocks.push(...extractBlocksFromContainer(txbx));
          }
        }
        // Skip pPr, del, moveFrom, bookmarkStart, bookmarkEnd, proofErr, permStart, permEnd
      }
    };

    processInlineChildren(pNode);

    const attrs: Record<string, unknown> = {};
    if (align) attrs.textAlign = align;

    let block: TipTapNode | null = null;
    if (headingLevel && !listType) {
      attrs.level = headingLevel;
      block = {
        type: 'heading',
        attrs,
        ...(inlineNodes.length > 0 ? { content: inlineNodes } : {}),
      };
    } else if (inlineNodes.length > 0 || (blockImages.length === 0 && extraBlocks.length === 0)) {
      block = {
        type: 'paragraph',
        ...(Object.keys(attrs).length > 0 ? { attrs } : {}),
        ...(inlineNodes.length > 0 ? { content: inlineNodes } : {}),
      };
    }

    return { block, listType, images: blockImages, extraBlocks };
  };

  const collectTableRows = (node: XmlNode, rowsOut: XmlNode[] = []): XmlNode[] => {
    for (const child of node.children) {
      if (child.localName === 'tr') {
        rowsOut.push(child);
      } else if (child.localName === 'sdt') {
        const content = findChild(child, 'sdtContent');
        if (content) collectTableRows(content, rowsOut);
      } else if (child.localName === 'sdtContent' || child.localName === 'ins' || child.localName === 'customXml') {
        collectTableRows(child, rowsOut);
      }
    }
    return rowsOut;
  };

  const collectTableCells = (rowNode: XmlNode, cellsOut: XmlNode[] = []): XmlNode[] => {
    for (const child of rowNode.children) {
      if (child.localName === 'tc') {
        cellsOut.push(child);
      } else if (child.localName === 'sdt') {
        const content = findChild(child, 'sdtContent');
        if (content) collectTableCells(content, cellsOut);
      } else if (child.localName === 'sdtContent' || child.localName === 'ins' || child.localName === 'customXml') {
        collectTableCells(child, cellsOut);
      }
    }
    return cellsOut;
  };

  const parseTable = (tblNode: XmlNode): TipTapNode | null => {
    const trNodes = collectTableRows(tblNode);
    const rows: TipTapNode[] = [];

    for (let rIdx = 0; rIdx < trNodes.length; rIdx += 1) {
      const tr = trNodes[rIdx];
      const trPr = findChild(tr, 'trPr');
      const isHeaderRow = Boolean(findChild(trPr, 'tblHeader')) || rIdx === 0;
      const cellNodes: TipTapNode[] = [];

      for (const tc of collectTableCells(tr)) {
        const tcPr = findChild(tc, 'tcPr');
        const gridSpan = findChild(tcPr, 'gridSpan');
        const colspan = Number.parseInt(attr(gridSpan, 'w:val') ?? attr(gridSpan, 'val') ?? '1', 10);
        const cellBlocks = extractBlocksFromContainer(tc, true);
        if (cellBlocks.length === 0) cellBlocks.push({ type: 'paragraph' });

        const attrs: Record<string, unknown> = {};
        if (Number.isFinite(colspan) && colspan > 1) attrs.colspan = colspan;

        cellNodes.push({
          type: isHeaderRow && Boolean(findChild(trPr, 'tblHeader')) ? 'tableHeader' : 'tableCell',
          ...(Object.keys(attrs).length > 0 ? { attrs } : {}),
          content: cellBlocks,
        });
      }

      if (cellNodes.length > 0) {
        rows.push({ type: 'tableRow', content: cellNodes });
      }
    }

    if (rows.length === 0) return null;
    return { type: 'table', content: rows };
  };

  const extractBlocksFromContainer = (container: XmlNode, flattenNestedTables = false): TipTapNode[] => {
    const out: TipTapNode[] = [];
    let activeList: { type: 'bullet' | 'ordered'; items: TipTapNode[] } | null = null;

    const flushList = () => {
      if (!activeList) return;
      out.push({
        type: activeList.type === 'ordered' ? 'orderedList' : 'bulletList',
        content: activeList.items,
      });
      activeList = null;
    };

    const walkChildren = (node: XmlNode) => {
      for (const child of node.children) {
        const name = child.localName;
        if (name === 'p') {
          const parsed = parseParagraph(child);
          if (parsed.listType && parsed.block) {
            if (!activeList || activeList.type !== parsed.listType) {
              flushList();
              activeList = { type: parsed.listType, items: [] };
            }
            activeList.items.push({ type: 'listItem', content: [parsed.block] });
          } else {
            flushList();
            if (parsed.block) out.push(parsed.block);
          }
          if (parsed.images.length > 0) {
            flushList();
            out.push(...parsed.images);
          }
          if (parsed.extraBlocks.length > 0) {
            flushList();
            out.push(...parsed.extraBlocks);
          }
        } else if (name === 'tbl') {
          flushList();
          if (flattenNestedTables) {
            for (const tr of collectTableRows(child)) {
              for (const tc of collectTableCells(tr)) {
                out.push(...extractBlocksFromContainer(tc, true));
              }
            }
          } else {
            const tableNode = parseTable(child);
            if (tableNode) out.push(tableNode);
          }
        } else if (name === 'sdt') {
          const sdtContent = findChild(child, 'sdtContent');
          if (sdtContent) walkChildren(sdtContent);
        } else if (
          name === 'sdtContent' ||
          name === 'ins' ||
          name === 'smartTag' ||
          name === 'customXml' ||
          name === 'txbxContent' ||
          name === 'moveTo'
        ) {
          walkChildren(child);
        } else if (name === 'AlternateContent') {
          const choice = findChild(child, 'Choice');
          const fallback = findChild(child, 'Fallback');
          const choiceBlocks = choice ? extractBlocksFromContainer(choice, flattenNestedTables) : [];
          if (choiceBlocks.length > 0) {
            flushList();
            out.push(...choiceBlocks);
          } else if (fallback) {
            const fallbackBlocks = extractBlocksFromContainer(fallback, flattenNestedTables);
            if (fallbackBlocks.length > 0) {
              flushList();
              out.push(...fallbackBlocks);
            }
          }
        } else if (
          name !== 'sectPr' &&
          name !== 'tcPr' &&
          name !== 'tblPr' &&
          name !== 'tblGrid' &&
          name !== 'del' &&
          name !== 'moveFrom' &&
          child.children.length > 0
        ) {
          // Safely recover nested paragraphs/tables inside unexpected OOXML wrappers
          const nestedP = findDescendantByLocalName(child, 'p');
          const nestedTbl = findDescendantByLocalName(child, 'tbl');
          if (nestedP || nestedTbl) {
            walkChildren(child);
          }
        }
      }
    };

    walkChildren(container);
    flushList();
    return out;
  };

  const docContent = extractBlocksFromContainer(body);

  // Trim trailing empty paragraphs if real content exists, keeping at least 1 paragraph
  while (
    docContent.length > 1 &&
    docContent[docContent.length - 1].type === 'paragraph' &&
    (!docContent[docContent.length - 1].content || docContent[docContent.length - 1].content!.length === 0)
  ) {
    docContent.pop();
  }

  // Last-resort text rescue if body had unconventional text nodes
  if (docContent.length === 0) {
    const rawFallback = collectDescendantText(body, 't').trim();
    if (rawFallback) {
      docContent.push({ type: 'paragraph', content: [{ type: 'text', text: rawFallback }] });
    } else {
      docContent.push({ type: 'paragraph' });
    }
  }

  const firstHeading = docContent.find(n => n.type === 'heading');
  const firstHeadingText = firstHeading?.content?.map(c => c.text ?? '').join('').trim() ?? '';
  const title = docTitle || firstHeadingText || fallbackTitle;

  return {
    title,
    tiptapDoc: { type: 'doc', content: docContent },
    pageSetup,
    headerText,
    footerText,
    images,
    warnings,
  };
}

function renderInkStrokesToPngBytes(
  inkStrokes: ReadonlyArray<{ color: string; thickness: number; points: ReadonlyArray<{ x: number; y: number }> }>,
): Uint8Array | null {
  if (typeof document === 'undefined' || inkStrokes.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const stroke of inkStrokes) {
    for (const pt of stroke.points) {
      if (pt.x < minX) minX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y > maxY) maxY = pt.y;
    }
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return null;

  const pad = 20;
  const width = Math.min(1200, Math.max(240, Math.ceil(maxX - minX + pad * 2)));
  const height = Math.min(1600, Math.max(120, Math.ceil(maxY - minY + pad * 2)));
  const scaleX = (width - pad * 2) / Math.max(1, maxX - minX);
  const scaleY = (height - pad * 2) / Math.max(1, maxY - minY);
  const scale = Math.min(1, scaleX, scaleY);

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  try {
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (const stroke of inkStrokes) {
      if (stroke.points.length === 0) continue;
      ctx.strokeStyle = stroke.color || '#111827';
      ctx.lineWidth = Math.max(1, (stroke.thickness || 2) * scale);
      ctx.beginPath();
      stroke.points.forEach((pt, idx) => {
        const x = pad + (pt.x - minX) * scale;
        const y = pad + (pt.y - minY) * scale;
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      if (stroke.points.length === 1) {
        const x = pad + (stroke.points[0].x - minX) * scale;
        const y = pad + (stroke.points[0].y - minY) * scale;
        ctx.lineTo(x + 0.5, y + 0.5);
      }
      ctx.stroke();
    }

    const dataUrl = canvas.toDataURL('image/png');
    const base64 = dataUrl.split(',')[1];
    if (!base64) return null;
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

function nearestWordHighlightName(colorHex: string): string {
  const lower = colorHex.toLowerCase();
  for (const [name, hex] of Object.entries(WORD_HIGHLIGHT_HEX)) {
    if (hex.toLowerCase() === lower) return name;
  }
  return 'yellow';
}

function parseFontSizeToHalfPoints(raw: unknown): string | null {
  if (typeof raw !== 'string' && typeof raw !== 'number') return null;
  const s = String(raw).trim().toLowerCase();
  const num = Number.parseFloat(s);
  if (!Number.isFinite(num) || num <= 0) return null;
  const pt = s.endsWith('px') ? num * 0.75 : num;
  const halfPts = Math.round(Math.max(10, Math.min(288, pt * 2)));
  return String(halfPts);
}

export async function buildDocxArchive(input: {
  title: string;
  tiptapDoc: Record<string, unknown>;
  pageSetup?: Partial<DocxPageSetup>;
  resolveImage?: DocxExportImageResolver;
  inkStrokes?: ReadonlyArray<{ color: string; thickness: number; points: ReadonlyArray<{ x: number; y: number }> }>;
}): Promise<Uint8Array> {
  const pageSetup: DocxPageSetup = {
    pageWidthPx: input.pageSetup?.pageWidthPx ?? DEFAULT_DOCX_PAGE_SETUP.pageWidthPx,
    pageHeightPx: input.pageSetup?.pageHeightPx ?? DEFAULT_DOCX_PAGE_SETUP.pageHeightPx,
    orientation: input.pageSetup?.orientation ?? DEFAULT_DOCX_PAGE_SETUP.orientation,
    margins: {
      topPx: input.pageSetup?.margins?.topPx ?? DEFAULT_DOCX_PAGE_SETUP.margins.topPx,
      rightPx: input.pageSetup?.margins?.rightPx ?? DEFAULT_DOCX_PAGE_SETUP.margins.rightPx,
      bottomPx: input.pageSetup?.margins?.bottomPx ?? DEFAULT_DOCX_PAGE_SETUP.margins.bottomPx,
      leftPx: input.pageSetup?.margins?.leftPx ?? DEFAULT_DOCX_PAGE_SETUP.margins.leftPx,
    },
    backgroundColor: input.pageSetup?.backgroundColor ?? DEFAULT_DOCX_PAGE_SETUP.backgroundColor,
  };

  const relEntries: XmlNode[] = [
    createXmlNode('Relationship', {
      Id: 'rId1',
      Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles',
      Target: 'styles.xml',
    }),
    createXmlNode('Relationship', {
      Id: 'rId2',
      Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering',
      Target: 'numbering.xml',
    }),
  ];
  let nextRelIdx = 3;
  let nextMediaIdx = 1;
  let nextDocPrId = 1;
  const mediaFiles: Record<string, Uint8Array> = {};
  const mediaExtensions = new Set<string>();

  const allocRelId = () => `rId${nextRelIdx++}`;

  const addImageRelationship = (bytes: Uint8Array, mimeType: string): string => {
    const ext = extensionForMimeType(mimeType);
    mediaExtensions.add(ext);
    const fileName = `image${nextMediaIdx++}.${ext}`;
    mediaFiles[`word/media/${fileName}`] = bytes.slice();
    const rId = allocRelId();
    relEntries.push(
      createXmlNode('Relationship', {
        Id: rId,
        Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image',
        Target: `media/${fileName}`,
      }),
    );
    return rId;
  };

  const addHyperlinkRelationship = (href: string): string => {
    const rId = allocRelId();
    relEntries.push(
      createXmlNode('Relationship', {
        Id: rId,
        Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink',
        Target: href,
        TargetMode: 'External',
      }),
    );
    return rId;
  };

  const buildInlineRun = (node: TipTapNode, forceCode = false): XmlNode | null => {
    if (node.type === 'hardBreak') {
      return createXmlNode('w:r', {}, [createXmlNode('w:br')]);
    }
    if (node.type === 'inlineMath') {
      const latex = String((node.attrs as Record<string, unknown> | undefined)?.latex ?? '');
      return createXmlNode('w:r', {}, [
        createXmlNode('w:t', { 'xml:space': 'preserve' }, latex ? `$${latex}$` : ''),
      ]);
    }
    if (node.type !== 'text') return null;

    const text = node.text ?? '';
    const marks = node.marks ?? [];
    const rPrChildren: XmlNode[] = [];
    let linkHref: string | null = null;
    let hasFonts = false;

    for (const mark of marks) {
      if (mark.type === 'bold') rPrChildren.push(createXmlNode('w:b'));
      else if (mark.type === 'italic') rPrChildren.push(createXmlNode('w:i'));
      else if (mark.type === 'underline') rPrChildren.push(createXmlNode('w:u', { 'w:val': 'single' }));
      else if (mark.type === 'strike') rPrChildren.push(createXmlNode('w:strike'));
      else if (mark.type === 'code' || forceCode) {
        hasFonts = true;
        rPrChildren.push(createXmlNode('w:rFonts', { 'w:ascii': 'Consolas', 'w:hAnsi': 'Consolas' }));
      } else if (mark.type === 'textStyle') {
        const color = normalizeHexColor(String(mark.attrs?.color ?? ''));
        if (color) rPrChildren.push(createXmlNode('w:color', { 'w:val': color.slice(1).toUpperCase() }));
        const halfPts = parseFontSizeToHalfPoints(mark.attrs?.fontSize);
        if (halfPts) {
          rPrChildren.push(createXmlNode('w:sz', { 'w:val': halfPts }));
          rPrChildren.push(createXmlNode('w:szCs', { 'w:val': halfPts }));
        }
        const fontFamily = typeof mark.attrs?.fontFamily === 'string' ? mark.attrs.fontFamily.trim() : '';
        if (fontFamily && !hasFonts) {
          hasFonts = true;
          rPrChildren.push(createXmlNode('w:rFonts', { 'w:ascii': fontFamily, 'w:hAnsi': fontFamily }));
        }
      } else if (mark.type === 'highlight') {
        const hex = normalizeHexColor(String(mark.attrs?.color ?? ''));
        if (hex) {
          rPrChildren.push(createXmlNode('w:highlight', { 'w:val': nearestWordHighlightName(hex) }));
          rPrChildren.push(createXmlNode('w:shd', { 'w:val': 'clear', 'w:color': 'auto', 'w:fill': hex.slice(1).toUpperCase() }));
        }
      } else if (mark.type === 'link') {
        linkHref = sanitizeOfficeLinkUrl(String(mark.attrs?.href ?? ''));
      }
    }

    if (forceCode && !hasFonts) {
      rPrChildren.push(createXmlNode('w:rFonts', { 'w:ascii': 'Consolas', 'w:hAnsi': 'Consolas' }));
    }

    if (linkHref && !marks.some(m => m.type === 'textStyle' && m.attrs?.color)) {
      rPrChildren.push(createXmlNode('w:color', { 'w:val': '1D4ED8' }));
      rPrChildren.push(createXmlNode('w:u', { 'w:val': 'single' }));
    }

    const rChildren: XmlNode[] = [];
    if (rPrChildren.length > 0) rChildren.push(createXmlNode('w:rPr', {}, rPrChildren));
    rChildren.push(createXmlNode('w:t', { 'xml:space': 'preserve' }, text));

    const runNode = createXmlNode('w:r', {}, rChildren);
    if (linkHref) {
      const rId = addHyperlinkRelationship(linkHref);
      return createXmlNode('w:hyperlink', { 'r:id': rId, 'w:history': '1' }, [runNode]);
    }
    return runNode;
  };

  const buildInlineNodes = (content: TipTapNode[] | undefined, forceCode = false): XmlNode[] => {
    if (!content) return [];
    const out: XmlNode[] = [];
    for (const child of content) {
      const node = buildInlineRun(child, forceCode);
      if (node) out.push(node);
    }
    return out;
  };

  const buildDrawingParagraph = (relId: string, widthPx: number, heightPx: number, alt: string): XmlNode => {
    const cx = String(Math.max(16, Math.round(widthPx)) * EMU_PER_PX);
    const cy = String(Math.max(16, Math.round(heightPx)) * EMU_PER_PX);
    const docId = String(nextDocPrId++);

    const drawing = createXmlNode('w:drawing', {}, [
      createXmlNode('wp:inline', { distT: '0', distB: '0', distL: '0', distR: '0' }, [
        createXmlNode('wp:extent', { cx, cy }),
        createXmlNode('wp:docPr', { id: docId, name: alt || `Image ${docId}`, descr: alt || '' }),
        createXmlNode('a:graphic', { 'xmlns:a': 'http://schemas.openxmlformats.org/drawingml/2006/main' }, [
          createXmlNode('a:graphicData', { uri: 'http://schemas.openxmlformats.org/drawingml/2006/picture' }, [
            createXmlNode('pic:pic', { 'xmlns:pic': 'http://schemas.openxmlformats.org/drawingml/2006/picture' }, [
              createXmlNode('pic:nvPicPr', {}, [
                createXmlNode('pic:cNvPr', { id: docId, name: alt || `Image ${docId}` }),
                createXmlNode('pic:cNvPicPr'),
              ]),
              createXmlNode('pic:blipFill', {}, [
                createXmlNode('a:blip', { 'r:embed': relId }),
                createXmlNode('a:stretch', {}, [createXmlNode('a:fillRect')]),
              ]),
              createXmlNode('pic:spPr', {}, [
                createXmlNode('a:xfrm', {}, [
                  createXmlNode('a:off', { x: '0', y: '0' }),
                  createXmlNode('a:ext', { cx, cy }),
                ]),
                createXmlNode('a:prstGeom', { prst: 'rect' }, [createXmlNode('a:avLst')]),
              ]),
            ]),
          ]),
        ]),
      ]),
    ]);

    return createXmlNode('w:p', {}, [createXmlNode('w:r', {}, [drawing])]);
  };

  const buildParagraph = (
    paraNode: TipTapNode,
    options: { styleId?: string; numId?: string; ilvl?: number; forceCode?: boolean } = {},
  ): XmlNode => {
    const pPrChildren: XmlNode[] = [];
    if (options.styleId) {
      pPrChildren.push(createXmlNode('w:pStyle', { 'w:val': options.styleId }));
    }
    if (options.numId) {
      pPrChildren.push(
        createXmlNode('w:numPr', {}, [
          createXmlNode('w:ilvl', { 'w:val': String(options.ilvl ?? 0) }),
          createXmlNode('w:numId', { 'w:val': options.numId }),
        ]),
      );
    }
    const textAlign = paraNode.attrs?.textAlign;
    if (typeof textAlign === 'string') {
      const jcVal = textAlign === 'justify' ? 'both' : textAlign;
      if (jcVal === 'left' || jcVal === 'center' || jcVal === 'right' || jcVal === 'both') {
        pPrChildren.push(createXmlNode('w:jc', { 'w:val': jcVal }));
      }
    }

    const children: XmlNode[] = [];
    if (pPrChildren.length > 0) children.push(createXmlNode('w:pPr', {}, pPrChildren));
    children.push(...buildInlineNodes(paraNode.content, options.forceCode));
    return createXmlNode('w:p', {}, children);
  };

  const bodyChildren: XmlNode[] = [];

  const emitBlocks = async (nodes: TipTapNode[] | undefined, listLevel = 0): Promise<void> => {
    if (!nodes) return;
    for (const node of nodes) {
      if (node.type === 'heading') {
        const level = Math.min(6, Math.max(1, Number(node.attrs?.level ?? 1)));
        bodyChildren.push(buildParagraph(node, { styleId: `Heading${level}` }));
      } else if (node.type === 'paragraph') {
        bodyChildren.push(buildParagraph(node));
      } else if (node.type === 'blockquote') {
        for (const inner of node.content ?? []) {
          if (inner.type === 'paragraph') {
            bodyChildren.push(buildParagraph(inner, { styleId: 'Quote' }));
          } else {
            await emitBlocks([inner], listLevel);
          }
        }
      } else if (node.type === 'codeBlock') {
        const rawText = (node.content ?? []).map(c => c.text ?? '').join('');
        const lines = rawText.split('\n');
        for (const line of lines) {
          bodyChildren.push(
            buildParagraph(
              { type: 'paragraph', content: line ? [{ type: 'text', text: line }] : [] },
              { styleId: 'Code', forceCode: true },
            ),
          );
        }
      } else if (node.type === 'bulletList' || node.type === 'orderedList' || node.type === 'taskList') {
        const numId = node.type === 'orderedList' ? '2' : '1';
        for (const listItem of node.content ?? []) {
          const checkedPrefix = node.type === 'taskList'
            ? (listItem.attrs?.checked ? '[x] ' : '[ ] ')
            : '';
          let emittedFirst = false;
          for (const itemChild of listItem.content ?? []) {
            if (itemChild.type === 'paragraph') {
              const content = !emittedFirst && checkedPrefix
                ? [{ type: 'text', text: checkedPrefix }, ...(itemChild.content ?? [])]
                : itemChild.content;
              bodyChildren.push(
                buildParagraph({ ...itemChild, content }, { numId, ilvl: Math.min(8, listLevel) }),
              );
              emittedFirst = true;
            } else if (
              itemChild.type === 'bulletList' ||
              itemChild.type === 'orderedList' ||
              itemChild.type === 'taskList'
            ) {
              await emitBlocks([itemChild], listLevel + 1);
            }
          }
        }
      } else if (node.type === 'table') {
        const trXmlNodes: XmlNode[] = [];
        let maxCols = 1;

        for (const rowNode of node.content ?? []) {
          if (rowNode.type !== 'tableRow') continue;
          const cells = (rowNode.content ?? []).filter(
            c => c.type === 'tableCell' || c.type === 'tableHeader',
          );
          const hasHeader = cells.some(c => c.type === 'tableHeader');
          let rowCols = 0;
          const tcXmlNodes: XmlNode[] = [];

          for (const cell of cells) {
            const colspan = Math.max(1, Number(cell.attrs?.colspan ?? 1));
            rowCols += colspan;
            const tcPrChildren: XmlNode[] = [];
            if (colspan > 1) {
              tcPrChildren.push(createXmlNode('w:gridSpan', { 'w:val': String(colspan) }));
            }
            if (cell.type === 'tableHeader') {
              tcPrChildren.push(createXmlNode('w:shd', { 'w:val': 'clear', 'w:color': 'auto', 'w:fill': 'F3F4F6' }));
            }
            const cellChildren: XmlNode[] = [createXmlNode('w:tcPr', {}, tcPrChildren)];
            for (const cellBlock of cell.content ?? []) {
              if (cellBlock.type === 'paragraph') {
                cellChildren.push(buildParagraph(cellBlock));
              } else if (cellBlock.type === 'heading') {
                const lvl = Math.min(6, Math.max(1, Number(cellBlock.attrs?.level ?? 3)));
                cellChildren.push(buildParagraph(cellBlock, { styleId: `Heading${lvl}` }));
              }
            }
            if (cellChildren.length === 1) cellChildren.push(createXmlNode('w:p'));
            tcXmlNodes.push(createXmlNode('w:tc', {}, cellChildren));
          }

          maxCols = Math.max(maxCols, rowCols);
          const trChildren: XmlNode[] = [];
          if (hasHeader) {
            trChildren.push(createXmlNode('w:trPr', {}, [createXmlNode('w:tblHeader')]));
          }
          trChildren.push(...tcXmlNodes);
          trXmlNodes.push(createXmlNode('w:tr', {}, trChildren));
        }

        const tblGrid = createXmlNode(
          'w:tblGrid',
          {},
          Array.from({ length: maxCols }, () => createXmlNode('w:gridCol', { 'w:w': String(Math.round(9000 / maxCols)) })),
        );
        const tblPr = createXmlNode('w:tblPr', {}, [
          createXmlNode('w:tblW', { 'w:w': '0', 'w:type': 'auto' }),
          createXmlNode('w:tblBorders', {}, [
            createXmlNode('w:top', { 'w:val': 'single', 'w:sz': '4', 'w:space': '0', 'w:color': 'D1D5DB' }),
            createXmlNode('w:left', { 'w:val': 'single', 'w:sz': '4', 'w:space': '0', 'w:color': 'D1D5DB' }),
            createXmlNode('w:bottom', { 'w:val': 'single', 'w:sz': '4', 'w:space': '0', 'w:color': 'D1D5DB' }),
            createXmlNode('w:right', { 'w:val': 'single', 'w:sz': '4', 'w:space': '0', 'w:color': 'D1D5DB' }),
            createXmlNode('w:insideH', { 'w:val': 'single', 'w:sz': '4', 'w:space': '0', 'w:color': 'E5E7EB' }),
            createXmlNode('w:insideV', { 'w:val': 'single', 'w:sz': '4', 'w:space': '0', 'w:color': 'E5E7EB' }),
          ]),
          createXmlNode('w:tblLook', { 'w:val': '04A0', 'w:firstRow': '1', 'w:lastRow': '0', 'w:firstColumn': '1', 'w:lastColumn': '0', 'w:noHBand': '0', 'w:noVBand': '1' }),
        ]);

        bodyChildren.push(createXmlNode('w:tbl', {}, [tblPr, tblGrid, ...trXmlNodes]));
      } else if (node.type === 'image' || node.type === 'inlineImage') {
        const fileId = String(node.attrs?.fileId ?? '');
        if (fileId && input.resolveImage) {
          const resolved = await input.resolveImage(fileId);
          if (resolved?.bytes?.byteLength) {
            const relId = addImageRelationship(resolved.bytes, resolved.mimeType);
            const widthPx = Number(node.attrs?.width) || 480;
            const heightPx = Number(node.attrs?.height) || 320;
            const alt = String(node.attrs?.alt ?? resolved.fileName ?? '');
            bodyChildren.push(buildDrawingParagraph(relId, widthPx, heightPx, alt));
          }
        }
      } else if (node.type === 'horizontalRule') {
        bodyChildren.push(createXmlNode('w:p', {}, [createXmlNode('w:r', {}, [createXmlNode('w:t', {}, '---')])]));
      }
    }
  };

  const docRootContent = Array.isArray((input.tiptapDoc as { content?: unknown }).content)
    ? ((input.tiptapDoc as { content: TipTapNode[] }).content)
    : [];
  await emitBlocks(docRootContent);

  if (input.inkStrokes && input.inkStrokes.length > 0) {
    const inkPng = renderInkStrokesToPngBytes(input.inkStrokes);
    if (inkPng) {
      const relId = addImageRelationship(inkPng, 'image/png');
      bodyChildren.push(buildParagraph({ type: 'paragraph', content: [{ type: 'text', text: 'Handwritten Annotations' }] }, { styleId: 'Heading3' }));
      bodyChildren.push(buildDrawingParagraph(relId, 600, 400, 'Handwritten annotations'));
    }
  }

  if (bodyChildren.length === 0) {
    bodyChildren.push(createXmlNode('w:p'));
  }

  const pgSzAttrs: Record<string, string> = {
    'w:w': String(Math.round(pageSetup.pageWidthPx * TWIPS_PER_PX)),
    'w:h': String(Math.round(pageSetup.pageHeightPx * TWIPS_PER_PX)),
  };
  if (pageSetup.orientation === 'landscape') {
    pgSzAttrs['w:orient'] = 'landscape';
  }

  bodyChildren.push(
    createXmlNode('w:sectPr', {}, [
      createXmlNode('w:pgSz', pgSzAttrs),
      createXmlNode('w:pgMar', {
        'w:top': String(Math.round(pageSetup.margins.topPx * TWIPS_PER_PX)),
        'w:right': String(Math.round(pageSetup.margins.rightPx * TWIPS_PER_PX)),
        'w:bottom': String(Math.round(pageSetup.margins.bottomPx * TWIPS_PER_PX)),
        'w:left': String(Math.round(pageSetup.margins.leftPx * TWIPS_PER_PX)),
        'w:header': '708',
        'w:footer': '708',
        'w:gutter': '0',
      }),
    ]),
  );

  const documentChildren: XmlNode[] = [];
  const bgNormalized = normalizeHexColor(pageSetup.backgroundColor);
  if (bgNormalized && bgNormalized !== '#ffffff') {
    documentChildren.push(createXmlNode('w:background', { 'w:color': bgNormalized.slice(1).toUpperCase() }));
  }
  documentChildren.push(createXmlNode('w:body', {}, bodyChildren));

  const documentXml = serializeXml(
    createXmlNode(
      'w:document',
      {
        'xmlns:w': 'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
        'xmlns:r': 'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
        'xmlns:wp': 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing',
        'xmlns:a': 'http://schemas.openxmlformats.org/drawingml/2006/main',
        'xmlns:pic': 'http://schemas.openxmlformats.org/drawingml/2006/picture',
      },
      documentChildren,
    ),
  );

  const docRelsXml = serializeXml(
    createXmlNode(
      'Relationships',
      { xmlns: 'http://schemas.openxmlformats.org/package/2006/relationships' },
      relEntries,
    ),
  );

  const rootRelsXml = serializeXml(
    createXmlNode('Relationships', { xmlns: 'http://schemas.openxmlformats.org/package/2006/relationships' }, [
      createXmlNode('Relationship', {
        Id: 'rId1',
        Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument',
        Target: 'word/document.xml',
      }),
      createXmlNode('Relationship', {
        Id: 'rId2',
        Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/metadata/core-properties',
        Target: 'docProps/core.xml',
      }),
    ]),
  );

  const contentTypesChildren: XmlNode[] = [
    createXmlNode('Default', { Extension: 'rels', ContentType: 'application/vnd.openxmlformats-package.relationships+xml' }),
    createXmlNode('Default', { Extension: 'xml', ContentType: 'application/xml' }),
  ];
  for (const ext of mediaExtensions) {
    const mime = ext === 'jpeg' ? 'image/jpeg' : `image/${ext}`;
    contentTypesChildren.push(createXmlNode('Default', { Extension: ext, ContentType: mime }));
  }
  contentTypesChildren.push(
    createXmlNode('Override', { PartName: '/word/document.xml', ContentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml' }),
    createXmlNode('Override', { PartName: '/word/styles.xml', ContentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml' }),
    createXmlNode('Override', { PartName: '/word/numbering.xml', ContentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml' }),
    createXmlNode('Override', { PartName: '/docProps/core.xml', ContentType: 'application/vnd.openxmlformats-package.core-properties+xml' }),
  );
  const contentTypesXml = serializeXml(
    createXmlNode('Types', { xmlns: 'http://schemas.openxmlformats.org/package/2006/content-types' }, contentTypesChildren),
  );

  const stylesXml = serializeXml(
    createXmlNode('w:styles', { 'xmlns:w': 'http://schemas.openxmlformats.org/wordprocessingml/2006/main' }, [
      createXmlNode('w:style', { 'w:type': 'paragraph', 'w:default': '1', 'w:styleId': 'Normal' }, [
        createXmlNode('w:name', { 'w:val': 'Normal' }),
        createXmlNode('w:qFormat'),
      ]),
      ...[1, 2, 3, 4, 5, 6].map(level => {
        const halfPts = String(Math.max(22, 44 - (level - 1) * 4));
        return createXmlNode('w:style', { 'w:type': 'paragraph', 'w:styleId': `Heading${level}` }, [
          createXmlNode('w:name', { 'w:val': `Heading ${level}` }),
          createXmlNode('w:basedOn', { 'w:val': 'Normal' }),
          createXmlNode('w:qFormat'),
          createXmlNode('w:pPr', {}, [createXmlNode('w:outlineLvl', { 'w:val': String(level - 1) })]),
          createXmlNode('w:rPr', {}, [
            createXmlNode('w:b'),
            createXmlNode('w:sz', { 'w:val': halfPts }),
            createXmlNode('w:szCs', { 'w:val': halfPts }),
          ]),
        ]);
      }),
      createXmlNode('w:style', { 'w:type': 'paragraph', 'w:styleId': 'Quote' }, [
        createXmlNode('w:name', { 'w:val': 'Quote' }),
        createXmlNode('w:basedOn', { 'w:val': 'Normal' }),
        createXmlNode('w:pPr', {}, [createXmlNode('w:ind', { 'w:left': '720' })]),
        createXmlNode('w:rPr', {}, [createXmlNode('w:i'), createXmlNode('w:color', { 'w:val': '4B5563' })]),
      ]),
      createXmlNode('w:style', { 'w:type': 'paragraph', 'w:styleId': 'Code' }, [
        createXmlNode('w:name', { 'w:val': 'Code' }),
        createXmlNode('w:basedOn', { 'w:val': 'Normal' }),
        createXmlNode('w:rPr', {}, [
          createXmlNode('w:rFonts', { 'w:ascii': 'Consolas', 'w:hAnsi': 'Consolas' }),
          createXmlNode('w:sz', { 'w:val': '20' }),
        ]),
      ]),
    ]),
  );

  const numberingXml = serializeXml(
    createXmlNode('w:numbering', { 'xmlns:w': 'http://schemas.openxmlformats.org/wordprocessingml/2006/main' }, [
      createXmlNode('w:abstractNum', { 'w:abstractNumId': '0' }, [
        createXmlNode('w:lvl', { 'w:ilvl': '0' }, [
          createXmlNode('w:start', { 'w:val': '1' }),
          createXmlNode('w:numFmt', { 'w:val': 'bullet' }),
          createXmlNode('w:lvlText', { 'w:val': '•' }),
          createXmlNode('w:lvlJc', { 'w:val': 'left' }),
          createXmlNode('w:pPr', {}, [createXmlNode('w:ind', { 'w:left': '720', 'w:hanging': '360' })]),
        ]),
      ]),
      createXmlNode('w:abstractNum', { 'w:abstractNumId': '1' }, [
        createXmlNode('w:lvl', { 'w:ilvl': '0' }, [
          createXmlNode('w:start', { 'w:val': '1' }),
          createXmlNode('w:numFmt', { 'w:val': 'decimal' }),
          createXmlNode('w:lvlText', { 'w:val': '%1.' }),
          createXmlNode('w:lvlJc', { 'w:val': 'left' }),
          createXmlNode('w:pPr', {}, [createXmlNode('w:ind', { 'w:left': '720', 'w:hanging': '360' })]),
        ]),
      ]),
      createXmlNode('w:num', { 'w:numId': '1' }, [createXmlNode('w:abstractNumId', { 'w:val': '0' })]),
      createXmlNode('w:num', { 'w:numId': '2' }, [createXmlNode('w:abstractNumId', { 'w:val': '1' })]),
    ]),
  );

  const coreXml = serializeXml(
    createXmlNode(
      'cp:coreProperties',
      {
        'xmlns:cp': 'http://schemas.openxmlformats.org/package/2006/metadata/core-properties',
        'xmlns:dc': 'http://purl.org/dc/elements/1.1/',
        'xmlns:dcterms': 'http://purl.org/dc/terms/',
        'xmlns:xsi': 'http://www.w3.org/2001/XMLSchema-instance',
      },
      [
        createXmlNode('dc:title', {}, input.title || 'Panvas Document'),
        createXmlNode('dc:creator', {}, 'Panvas'),
      ],
    ),
  );

  return writeZipEntries({
    '[Content_Types].xml': contentTypesXml,
    '_rels/.rels': rootRelsXml,
    'docProps/core.xml': coreXml,
    'word/document.xml': documentXml,
    'word/_rels/document.xml.rels': docRelsXml,
    'word/styles.xml': stylesXml,
    'word/numbering.xml': numberingXml,
    ...mediaFiles,
  });
}

function replaceImagePlaceholders(node: TipTapNode, relToFileId: Map<string, string>): void {
  if ((node.type === 'image' || node.type === 'inlineImage') && node.attrs) {
    const relId = String(node.attrs.fileId ?? '');
    const mapped = relToFileId.get(relId);
    if (mapped) node.attrs.fileId = mapped;
  }
  if (Array.isArray(node.content)) {
    for (const child of node.content) replaceImagePlaceholders(child, relToFileId);
  }
}

export function createBlankWordDoc(options: {
  workspaceId: string;
  folderId?: string | null;
  notebookId?: string | null;
  sectionId?: string | null;
  title?: string;
}): WordDocumentData {
  const now = Date.now();
  const title = options.title?.trim() || 'Untitled Document';
  return {
    id: nextWordDocId('doc'),
    workspaceId: options.workspaceId,
    folderId: options.folderId ?? null,
    notebookId: options.notebookId ?? null,
    sectionId: options.sectionId ?? null,
    title,
    tiptapDoc: {
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: title }] },
        { type: 'paragraph' },
      ],
    },
    pageSetup: structuredClone(DEFAULT_DOCX_PAGE_SETUP),
    inkStrokes: [],
    createdAt: now,
    updatedAt: now,
    lastOpenedAt: now,
    isPinned: false,
    deletedAt: null,
  };
}

export async function importDocxToWordDoc(options: {
  fileName: string;
  bytes: Uint8Array;
  workspaceId: string;
  folderId?: string | null;
  notebookId?: string | null;
  sectionId?: string | null;
  storeImage?: (bytes: Uint8Array, mimeType: string, fileName: string) => Promise<string>;
}): Promise<{ doc: WordDocumentData; imageCount: number; warnings: string[] }> {
  const fallbackTitle = options.fileName.replace(/\.docx$/i, '').trim() || 'Imported Document';
  const parsed = await parseDocxArchive(options.bytes, fallbackTitle);

  const relToFileId = new Map<string, string>();
  if (options.storeImage) {
    for (const img of parsed.images) {
      const storedId = await options.storeImage(img.bytes, img.mimeType, img.fileName);
      relToFileId.set(img.relId, storedId);
    }
    replaceImagePlaceholders(parsed.tiptapDoc as unknown as TipTapNode, relToFileId);
  }

  const now = Date.now();
  const doc: WordDocumentData = {
    id: nextWordDocId('doc'),
    workspaceId: options.workspaceId,
    folderId: options.folderId ?? null,
    notebookId: options.notebookId ?? null,
    sectionId: options.sectionId ?? null,
    title: parsed.title,
    tiptapDoc: parsed.tiptapDoc,
    pageSetup: parsed.pageSetup,
    headerText: parsed.headerText,
    footerText: parsed.footerText,
    inkStrokes: [],
    createdAt: now,
    updatedAt: now,
    lastOpenedAt: now,
    isPinned: false,
    deletedAt: null,
  };

  return {
    doc,
    imageCount: parsed.images.length,
    warnings: parsed.warnings,
  };
}

export function triggerDocxDownload(bytes: Uint8Array, title: string): string {
  const safeFileBase = title.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim() || 'Panvas-Document';
  const fileName = safeFileBase.toLowerCase().endsWith('.docx') ? safeFileBase : `${safeFileBase}.docx`;
  if (typeof document !== 'undefined') {
    const blob = new Blob([bytes.slice()], {
      type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return fileName;
}

export async function exportWordDocToDocx(
  doc: WordDocumentData,
  options: { resolveImage?: DocxExportImageResolver; download?: boolean } = {},
): Promise<{ bytes: Uint8Array; fileName: string }> {
  const bytes = await buildDocxArchive({
    title: doc.title,
    tiptapDoc: doc.tiptapDoc,
    pageSetup: doc.pageSetup,
    inkStrokes: doc.inkStrokes,
    resolveImage: options.resolveImage,
  });
  const fileName = options.download !== false
    ? triggerDocxDownload(bytes, doc.title)
    : `${(doc.title.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim() || 'Panvas-Document').replace(/\.docx$/i, '')}.docx`;
  return { bytes, fileName };
}

export async function exportNotebookPageToDocx(options: {
  workspaceId: string;
  notebookId: string;
  pageId: string;
  title?: string;
  download?: boolean;
}): Promise<{ bytes: Uint8Array; fileName: string }> {
  const [{ useWorkspaceStore }, { notebookRepository }, { canvasRepository }] = await Promise.all([
    import('@/stores/workspaceStore'),
    import('@/repositories/NotebookRepository'),
    import('@/repositories/CanvasRepository'),
  ]);

  const state = useWorkspaceStore.getState();
  const page = state.notebookPages.find(p => p.id === options.pageId);
  const title = (options.title ?? page?.title ?? 'Panvas Page').trim() || 'Panvas Page';
  const data = await notebookRepository.loadDrawingData(options.workspaceId, options.notebookId, options.pageId);

  const objects = Array.isArray(data?.objects) ? data.objects : [];
  const bodyObj = objects.find((obj: any) => obj?.type === 'text' && obj?.metadata?.documentRole === 'body');

  let tiptapDoc: Record<string, unknown>;
  if (bodyObj?.content && typeof bodyObj.content === 'object') {
    tiptapDoc = structuredClone(bodyObj.content) as Record<string, unknown>;
  } else {
    const textObjects = objects
      .filter((obj: any) => obj?.type === 'text' && obj?.content)
      .sort((a: any, b: any) => (a.y ?? 0) - (b.y ?? 0) || (a.x ?? 0) - (b.x ?? 0));
    const mergedContent: TipTapNode[] = [];
    for (const obj of textObjects) {
      const inner = Array.isArray(obj.content?.content) ? obj.content.content : [];
      mergedContent.push(...inner);
    }
    tiptapDoc = {
      type: 'doc',
      content: mergedContent.length > 0 ? mergedContent : [{ type: 'paragraph' }],
    };
  }

  const existingImageIds = new Set<string>();
  const collectDocImageIds = (node: any) => {
    if (!node || typeof node !== 'object') return;
    if ((node.type === 'image' || node.type === 'inlineImage') && node.attrs?.fileId) {
      existingImageIds.add(String(node.attrs.fileId));
    }
    if (Array.isArray(node.content)) node.content.forEach(collectDocImageIds);
  };
  collectDocImageIds(tiptapDoc);

  const standaloneImages = objects.filter((obj: any) => obj?.type === 'image' && obj?.fileId && !existingImageIds.has(obj.fileId));
  if (standaloneImages.length > 0 && Array.isArray((tiptapDoc as any).content)) {
    for (const imgObj of standaloneImages) {
      (tiptapDoc as any).content.push({
        type: 'image',
        attrs: {
          fileId: imgObj.fileId,
          width: imgObj.width ?? 480,
          height: imgObj.height ?? 320,
          alt: 'Page image',
        },
      });
    }
  }

  const inkStrokes = objects
    .filter((obj: any) => obj?.type === 'stroke' && Array.isArray(obj?.points) && obj.points.length > 0 && obj.tool !== 'eraser' && obj.tool !== 'laser')
    .map((s: any) => ({
      color: s.color || '#111827',
      thickness: Number(s.thickness) || 2,
      points: s.points.map((pt: any) => ({ x: Number(pt.x) || 0, y: Number(pt.y) || 0 })),
    }));

  const bytes = await buildDocxArchive({
    title,
    tiptapDoc,
    inkStrokes,
    resolveImage: async (fileId: string) => {
      const file = await canvasRepository.getImage(fileId);
      if (!file?.data) return null;
      return {
        bytes: new Uint8Array(file.data),
        mimeType: file.mimeType || 'image/png',
        fileName: file.fileName || `${fileId}.png`,
      };
    },
  });

  const fileName = options.download !== false
    ? triggerDocxDownload(bytes, title)
    : `${(title.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim() || 'Panvas-Page').replace(/\.docx$/i, '')}.docx`;

  return { bytes, fileName };
}
