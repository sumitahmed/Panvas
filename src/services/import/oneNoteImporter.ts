import type { PagePropertySet } from '../../types/notebook.ts';
import {
  createDefaultDrawingData,
  DEFAULT_PAGE_LAYER_ID,
  type ImageObject,
  type NotebookObject,
  type Stroke,
  type StrokePoint,
  type TextObject,
} from '../../components/notebook/engine/drawingTypes.ts';
import {
  isHighlighterStyle,
  PANVAS_A4_PORTRAIT,
  resolveSmartInkColor,
  type InkColorMode,
} from '../pdf/pdfToNotebookConverter.ts';
import {
  loadOneNoteWasmBackend,
  ONENOTE_ENCRYPTED_ERROR,
  sniffOneNoteFile,
} from './oneNoteWasmBridge.ts';
import type {
  OneNoteImportOptions,
  OneNoteImportResult,
  OneNoteInputFile,
  OneNoteParsedOutline,
  OneNoteParsedPage,
  OneNoteParsedParagraph,
  OneNoteParsedSection,
  OneNoteParsedSectionGroup,
  OneNoteParsedStroke,
  OneNoteParsedTextRun,
} from './oneNoteTypes.ts';

let oneNoteIdSeq = 0;
function nextOneNoteId(prefix: string): string {
  oneNoteIdSeq += 1;
  return `${prefix}-${Date.now().toString(36)}-${oneNoteIdSeq}-${Math.random().toString(36).slice(2, 6)}`;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException('OneNote import cancelled.', 'AbortError');
  }
}

export function sanitizeOneNoteHref(rawHref: string | undefined | null): string | null {
  if (!rawHref) return null;
  const trimmed = rawHref.trim();
  if (!trimmed || /[\x00-\x1f\x7f]/.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    const proto = parsed.protocol.toLowerCase();
    if (proto === 'https:' || proto === 'http:' || proto === 'mailto:') {
      return trimmed;
    }
    return null;
  } catch {
    return null;
  }
}

export interface CalibrateOneNoteStrokeOptions {
  inkColorMode: InkColorMode;
  paperColor: string;
  recolorHex?: string;
  scale: number;
  offsetX: number;
  offsetY: number;
  layerId: string;
}

/**
 * Convert a parsed OneNote ink stroke into a Panvas Stroke using the exact
 * 1/6 width and 1/0.4 opacity highlighter calibration plus WCAG Auto-Contrast.
 */
export function calibrateOneNoteStroke(
  parsed: OneNoteParsedStroke,
  options: CalibrateOneNoteStrokeOptions,
): Stroke {
  const safeScale = Number.isFinite(options.scale) && options.scale > 0 ? options.scale : 1;
  const rawOpacity = parsed.opacity ?? (parsed.isHighlighter ? 0.36 : 1);
  const rawWidth = Number.isFinite(parsed.width) && parsed.width > 0 ? parsed.width : 2;
  const isHighlighter = parsed.isHighlighter || isHighlighterStyle(parsed.color, rawOpacity, rawWidth);

  const desiredHighlighterPx = Math.max(8, Math.min(34, rawWidth * safeScale));
  const thickness = isHighlighter
    ? Math.max(1.35, Math.min(6, Math.round((desiredHighlighterPx / 6) * 100) / 100))
    : Math.max(0.6, Math.min(18, Math.round(rawWidth * safeScale * 100) / 100));

  const desiredHighlighterAlpha = Math.max(0.28, Math.min(0.45, rawOpacity < 0.78 ? rawOpacity : 0.36));
  const opacity = isHighlighter
    ? Math.max(0.65, Math.min(1, Math.round((desiredHighlighterAlpha / 0.4) * 100) / 100))
    : Math.max(0.05, Math.min(1, Math.round(rawOpacity * 100) / 100));

  const color = resolveSmartInkColor(
    parsed.color,
    options.inkColorMode,
    options.paperColor,
    options.recolorHex,
    isHighlighter,
  );

  const points: StrokePoint[] = parsed.points.map((pt, idx) => ({
    x: Math.round((pt.x * safeScale + options.offsetX) * 100) / 100,
    y: Math.round((pt.y * safeScale + options.offsetY) * 100) / 100,
    pressure: pt.pressure !== undefined && Number.isFinite(pt.pressure)
      ? Math.max(0.05, Math.min(1, pt.pressure))
      : 0.5,
    t: idx * 8,
  }));

  return {
    id: nextOneNoteId('on-stroke'),
    type: 'stroke',
    tool: isHighlighter ? 'highlighter' : 'pen',
    points,
    color,
    thickness,
    opacity: Math.round(opacity * 100) / 100,
    centerline: 'polyline',
    layerId: options.layerId,
    createdAt: Date.now(),
  };
}

const DEFAULT_ONENOTE_OUTLINE_WIDTH = 624;

function ptToOneNotePx(pt?: number): string | null {
  if (typeof pt !== 'number' || !Number.isFinite(pt) || pt <= 0) return null;
  const px = Math.max(10, Math.min(48, Math.round(((pt * 96) / 72) * 10) / 10));
  return `${px}px`;
}

function normalizeOneNoteLineBreaks(text: string): string {
  return text.replace(/\r\n/g, '\n').replace(/[\r\u000b]/g, '\n');
}

function normalizeOneNoteCodeText(text: string): string {
  return normalizeOneNoteLineBreaks(text).replace(/\u00a0/g, ' ');
}

function isBlankOneNoteParagraph(para: OneNoteParsedParagraph): boolean {
  if (para.kind === 'table') {
    return !para.tableRows || para.tableRows.length === 0;
  }
  for (const run of para.runs) {
    if (run.isMath && run.text.trim().length > 0) return false;
    if (run.text.replace(/[\s\u00a0\u200b\ufeff\r\n]+/g, '').length > 0) return false;
  }
  return true;
}

export function hasVisibleOneNoteOutlineContent(outline: OneNoteParsedOutline): boolean {
  return outline.paragraphs.some((para) => !isBlankOneNoteParagraph(para));
}

function isMonospaceCodeParagraph(para: OneNoteParsedParagraph): boolean {
  if (para.kind === 'codeBlock') return true;
  if (para.kind !== 'paragraph' || isBlankOneNoteParagraph(para)) return false;
  let sawCodeToken = false;
  for (const run of para.runs) {
    if (run.isMath || run.href) return false;
    const visible = run.text.replace(/[\s\u00a0\u200b\ufeff\r\n]+/g, '');
    if (!visible) continue;
    if (!run.code) return false;
    sawCodeToken = true;
  }
  return sawCodeToken;
}

function paragraphPlainCodeText(para: OneNoteParsedParagraph): string {
  return normalizeOneNoteCodeText(para.runs.map((r) => r.text).join('')).replace(/\n$/, '');
}

function detectOneNoteCodeLanguage(code: string, hintLine?: string): string {
  const hint = (hintLine ?? '').toLowerCase();
  if (/\bjava\b/.test(hint)) return 'java';
  if (/\bpython\b|\bpy\b/.test(hint)) return 'python';
  if (/\bc\+\+\b|\bcpp\b/.test(hint)) return 'cpp';
  if (/\btypescript\b|\bts\b/.test(hint)) return 'typescript';
  if (/\bjavascript\b|\bjs\b/.test(hint)) return 'javascript';
  if (/\bsql\b/.test(hint)) return 'sql';
  if (/\brust\b/.test(hint)) return 'rust';
  if (/\bgolang\b/.test(hint)) return 'go';

  if (
    /\b(public|private|protected)\s+(static\s+)?(class|int|void|boolean|String|long|double|char|List|Map|Set)\b/.test(code)
    || /\bclass\s+Solution\b/.test(code)
    || /\bSystem\.out\.print/.test(code)
    || /\bInteger\.(MAX_VALUE|MIN_VALUE)\b/.test(code)
    || /\bArrays\.(sort|fill|copyOf)\b/.test(code)
  ) {
    return 'java';
  }
  if (/#include\s*<|\bstd::|\bvector<|\bunordered_map<|\bcout\s*<</.test(code)) return 'cpp';
  if (/^\s*def\s+\w+\s*\(.*\)\s*(->\s*[^:]+)?:/m.test(code) || /\belif\s+[^:]+:/.test(code)) return 'python';
  if (/\binterface\s+\w+\s*\{|\btype\s+\w+\s*=|:\s*(string|number|boolean|void)\b/.test(code)) return 'typescript';
  if (/\b(const|let|var)\s+\w+\s*=|\bfunction\s+\w+\s*\(|=>\s*\{|\bconsole\.log\b/.test(code)) return 'javascript';
  if (/^\s*(SELECT|INSERT|UPDATE|DELETE|CREATE\s+TABLE)\b/im.test(code)) return 'sql';
  if (/\bfunc\s+(\([^)]*\)\s*)?\w+\s*\(|\bpackage\s+main\b/.test(code)) return 'go';
  if (/\bfn\s+\w+\s*\(|\blet\s+mut\s+|\bimpl\s+\w+/.test(code)) return 'rust';
  return 'plaintext';
}

function shouldPromoteToCodeBlock(
  lines: readonly string[],
  isExplicit: boolean,
  hintLine?: string,
): boolean {
  if (isExplicit) return true;
  const codeText = lines.join('\n').replace(/^\n+/, '').replace(/\n+$/, '');
  const nonEmpty = codeText.split('\n').map((l) => l.trim()).filter((l) => l.length > 0);
  if (nonEmpty.length === 0) return false;
  // LeetCode / problem-statement I/O snippets ("Input: ...", "Output: ...", "Explanation: ...")
  // use monospace font in OneNote but belong inline as compact paragraphs, not framed code boxes.
  if (/^(Input|Output|Explanation|Example\s*\d*|Constraints?)\s*:/i.test(nonEmpty[0])) {
    return false;
  }
  if (detectOneNoteCodeLanguage(codeText, hintLine) !== 'plaintext') {
    return true;
  }
  if (nonEmpty.length >= 2 && /[{};]|=>|\b(return|for|while|if|else|switch|try|catch|import|from|def|class|struct|func|fn)\b/.test(codeText)) {
    return true;
  }
  return false;
}

function buildRunTipTapNodes(
  run: OneNoteParsedTextRun,
  stripTrailingNewline = false,
): Array<Record<string, unknown>> {
  if (!run.text) return [];
  if (run.isMath) {
    return [{ type: 'inlineMath', attrs: { latex: run.text } }];
  }

  let normalizedText = normalizeOneNoteLineBreaks(run.text);
  if (stripTrailingNewline && normalizedText.endsWith('\n')) {
    normalizedText = normalizedText.slice(0, -1);
  }
  if (!normalizedText) return [];

  const isWhitespaceOnly = normalizedText.replace(/[\s\u00a0\u200b\ufeff]+/g, '').length === 0;
  const marks: Array<Record<string, unknown>> = [];
  if (run.bold) marks.push({ type: 'bold' });
  if (run.italic) marks.push({ type: 'italic' });
  if (run.underline) marks.push({ type: 'underline' });
  if (run.strikethrough) marks.push({ type: 'strike' });
  if (run.code && !isWhitespaceOnly) marks.push({ type: 'code' });

  const textStyleAttrs: Record<string, string> = {};
  if (run.color) textStyleAttrs.color = run.color;
  const fontSizeCss = ptToOneNotePx(run.fontSize);
  if (fontSizeCss) textStyleAttrs.fontSize = fontSizeCss;
  if (Object.keys(textStyleAttrs).length > 0) {
    marks.push({ type: 'textStyle', attrs: textStyleAttrs });
  }

  if (run.highlight) marks.push({ type: 'highlight', attrs: { color: run.highlight } });

  const safeHref = sanitizeOneNoteHref(run.href);
  if (safeHref) {
    marks.push({
      type: 'link',
      attrs: {
        href: safeHref,
        target: '_blank',
        rel: 'noopener noreferrer',
      },
    });
  }

  if (!normalizedText.includes('\n')) {
    const textNode: Record<string, unknown> = {
      type: 'text',
      text: normalizedText,
    };
    if (marks.length > 0) {
      textNode.marks = marks;
    }
    return [textNode];
  }

  const segments = normalizedText.split('\n');
  const nodes: Array<Record<string, unknown>> = [];
  for (let i = 0; i < segments.length; i += 1) {
    if (segments[i].length > 0) {
      const segNode: Record<string, unknown> = {
        type: 'text',
        text: segments[i],
      };
      if (marks.length > 0) {
        segNode.marks = marks;
      }
      nodes.push(segNode);
    }
    if (i < segments.length - 1) {
      nodes.push({ type: 'hardBreak' });
    }
  }
  return nodes;
}

function buildInlineContent(runs: readonly OneNoteParsedTextRun[]): Array<Record<string, unknown>> {
  const nodes: Array<Record<string, unknown>> = [];
  for (let i = 0; i < runs.length; i += 1) {
    const isLast = i === runs.length - 1;
    nodes.push(...buildRunTipTapNodes(runs[i], isLast));
  }
  return nodes;
}

function normalizeParagraphStream(
  paragraphs: readonly OneNoteParsedParagraph[],
): OneNoteParsedParagraph[] {
  let start = 0;
  let end = paragraphs.length;
  while (start < end && isBlankOneNoteParagraph(paragraphs[start])) start += 1;
  while (end > start && isBlankOneNoteParagraph(paragraphs[end - 1])) end -= 1;

  const out: OneNoteParsedParagraph[] = [];
  let prevBlank = false;
  for (let i = start; i < end; i += 1) {
    const para = paragraphs[i];
    const blank = isBlankOneNoteParagraph(para);
    if (blank) {
      if (!prevBlank) {
        out.push(para);
        prevBlank = true;
      }
      continue;
    }
    prevBlank = false;
    out.push(para);
  }
  return out;
}

function buildBlocksFromOneNoteParagraphs(
  rawParagraphs: readonly OneNoteParsedParagraph[],
): Array<Record<string, unknown>> {
  const paragraphs = normalizeParagraphStream(rawParagraphs);
  const blocks: Array<Record<string, unknown>> = [];
  let activeListType: 'bulletList' | 'orderedList' | null = null;
  let activeListItems: Array<Record<string, unknown>> = [];
  let lastHintText = '';

  const flushList = () => {
    if (activeListType && activeListItems.length > 0) {
      blocks.push({
        type: activeListType,
        content: activeListItems,
      });
    }
    activeListType = null;
    activeListItems = [];
  };

  for (let i = 0; i < paragraphs.length; i += 1) {
    const para = paragraphs[i];

    if (para.kind === 'bulletItem' || para.kind === 'orderedItem') {
      const targetList = para.kind === 'bulletItem' ? 'bulletList' : 'orderedList';
      if (activeListType && activeListType !== targetList) {
        flushList();
      }
      activeListType = targetList;
      const inline = buildInlineContent(para.runs);
      activeListItems.push({
        type: 'listItem',
        content: [
          inline.length > 0
            ? { type: 'paragraph', content: inline }
            : { type: 'paragraph' },
        ],
      });
      continue;
    }

    flushList();

    if (para.kind === 'table' && para.tableRows && para.tableRows.length > 0) {
      const hasHeaderRow = para.tableRows.length > 1;
      const tableRowNodes = para.tableRows.map((row, rowIdx) => ({
        type: 'tableRow',
        content: row.map((cellParagraphs) => {
          const cellBlocks = buildBlocksFromOneNoteParagraphs(cellParagraphs);
          return {
            type: hasHeaderRow && rowIdx === 0 ? 'tableHeader' : 'tableCell',
            content: cellBlocks.length > 0 ? cellBlocks : [{ type: 'paragraph' }],
          };
        }),
      }));
      blocks.push({
        type: 'table',
        content: tableRowNodes,
      });
      continue;
    }

    // Group explicit code blocks OR multi-line / consecutive monospace code paragraphs
    // into a single TipTap codeBlock so syntax tokens are never fragmented into backticks.
    if (isMonospaceCodeParagraph(para)) {
      const firstLineText = paragraphPlainCodeText(para);
      const isExplicit = para.kind === 'codeBlock';
      const hasInternalNewline = firstLineText.includes('\n');
      const nextPara = paragraphs[i + 1];
      const nextAfterBlank = nextPara && isBlankOneNoteParagraph(nextPara) ? paragraphs[i + 2] : undefined;
      const hasAdjacentCode = Boolean(
        (nextPara && isMonospaceCodeParagraph(nextPara))
        || (nextAfterBlank && isMonospaceCodeParagraph(nextAfterBlank)),
      );

      if (isExplicit || hasInternalNewline || hasAdjacentCode) {
        const lines: string[] = [firstLineText];
        let j = i + 1;
        while (j < paragraphs.length) {
          const candidate = paragraphs[j];
          if (isMonospaceCodeParagraph(candidate)) {
            lines.push(paragraphPlainCodeText(candidate));
            j += 1;
            continue;
          }
          if (
            isBlankOneNoteParagraph(candidate)
            && j + 1 < paragraphs.length
            && isMonospaceCodeParagraph(paragraphs[j + 1])
          ) {
            lines.push('');
            j += 1;
            continue;
          }
          break;
        }
        if (shouldPromoteToCodeBlock(lines, isExplicit, lastHintText)) {
          i = j - 1;
          const codeText = lines.join('\n').replace(/^\n+/, '').replace(/\n+$/, '');
          const language = detectOneNoteCodeLanguage(codeText, lastHintText);
          blocks.push({
            type: 'codeBlock',
            attrs: { language },
            content: codeText ? [{ type: 'text', text: codeText }] : [],
          });
          continue;
        }
      }
    }

    if (isBlankOneNoteParagraph(para)) {
      blocks.push({ type: 'paragraph' });
      continue;
    }

    const inline = buildInlineContent(para.runs);
    const plainLine = para.runs.map((r) => r.text).join('').trim();
    if (plainLine) lastHintText = plainLine;

    if (para.kind === 'heading') {
      const level = Math.max(1, Math.min(6, para.headingLevel ?? 1)) as 1 | 2 | 3 | 4 | 5 | 6;
      blocks.push({
        type: 'heading',
        attrs: { level },
        ...(inline.length > 0 ? { content: inline } : {}),
      });
      continue;
    }

    blocks.push(
      inline.length > 0
        ? { type: 'paragraph', content: inline }
        : { type: 'paragraph' },
    );
  }

  flushList();
  return blocks;
}

/**
 * Convert a OneNote text outline into a Panvas-compatible TipTap JSON document.
 */
export function buildTipTapDocFromOneNoteOutline(
  outline: OneNoteParsedOutline,
): Record<string, unknown> {
  const blocks = buildBlocksFromOneNoteParagraphs(outline.paragraphs);
  if (blocks.length === 0) {
    blocks.push({ type: 'paragraph' });
  }
  return {
    type: 'doc',
    content: blocks,
  };
}

/**
 * Estimate rendered CSS pixel height of an imported OneNote text outline under
 * `.panvas-onenote-text` compact typography so Infinite page bounds and text
 * virtualization include the full text/code/table height without truncating
 * or colliding with ink strokes.
 */
export function estimateOneNoteOutlineHeight(outline: OneNoteParsedOutline): number {
  const paragraphs = normalizeParagraphStream(outline.paragraphs);
  if (paragraphs.length === 0) return 0;

  const widthPx = Math.max(180, outline.width || DEFAULT_ONENOTE_OUTLINE_WIDTH);
  let totalHeight = 12;

  for (let i = 0; i < paragraphs.length; i += 1) {
    const para = paragraphs[i];

    if (para.kind === 'table' && para.tableRows && para.tableRows.length > 0) {
      let tableHeight = 12;
      for (const row of para.tableRows) {
        const colCount = Math.max(1, row.length);
        const colWidth = Math.max(60, (widthPx - 12) / colCount);
        let rowLines = 1;
        for (const cell of row) {
          let cellLines = 0;
          for (const cp of cell) {
            const txt = normalizeOneNoteLineBreaks(cp.runs.map((r) => r.text).join('')).trim();
            if (!txt) continue;
            for (const seg of txt.split('\n')) {
              cellLines += Math.max(1, Math.ceil(seg.length / Math.max(8, Math.floor(colWidth / 7.2))));
            }
          }
          rowLines = Math.max(rowLines, cellLines);
        }
        tableHeight += rowLines * 16.5 + 8;
      }
      totalHeight += tableHeight;
      continue;
    }

    if (isMonospaceCodeParagraph(para)) {
      const firstLineText = paragraphPlainCodeText(para);
      const isExplicit = para.kind === 'codeBlock';
      const hasInternalNewline = firstLineText.includes('\n');
      const nextPara = paragraphs[i + 1];
      const nextAfterBlank = nextPara && isBlankOneNoteParagraph(nextPara) ? paragraphs[i + 2] : undefined;
      const hasAdjacentCode = Boolean(
        (nextPara && isMonospaceCodeParagraph(nextPara))
        || (nextAfterBlank && isMonospaceCodeParagraph(nextAfterBlank)),
      );
      if (isExplicit || hasInternalNewline || hasAdjacentCode) {
        const lines: string[] = [firstLineText];
        let j = i + 1;
        while (j < paragraphs.length) {
          const candidate = paragraphs[j];
          if (isMonospaceCodeParagraph(candidate)) {
            lines.push(paragraphPlainCodeText(candidate));
            j += 1;
            continue;
          }
          if (
            isBlankOneNoteParagraph(candidate)
            && j + 1 < paragraphs.length
            && isMonospaceCodeParagraph(paragraphs[j + 1])
          ) {
            lines.push('');
            j += 1;
            continue;
          }
          break;
        }
        if (shouldPromoteToCodeBlock(lines, isExplicit)) {
          i = j - 1;
          const rawLines = lines.join('\n').split('\n');
          const charsPerCodeLine = Math.max(20, Math.floor((widthPx - 24) / 7.3));
          let wrappedLines = 0;
          for (const line of rawLines) {
            wrappedLines += Math.max(1, Math.ceil(line.length / charsPerCodeLine));
          }
          totalHeight += 40 + wrappedLines * 16.6;
          continue;
        }
      }
    }

    if (isBlankOneNoteParagraph(para)) {
      totalHeight += 7;
      continue;
    }

    let maxFontPx = para.kind === 'heading'
      ? (para.headingLevel === 1 ? 24 : para.headingLevel === 2 ? 19 : 16)
      : 14.5;
    for (const run of para.runs) {
      if (typeof run.fontSize === 'number' && Number.isFinite(run.fontSize) && run.fontSize > 0) {
        const px = Math.max(10, Math.min(48, (run.fontSize * 96) / 72));
        if (px > maxFontPx || para.runs.length === 1) {
          maxFontPx = px;
        }
      }
    }
    const isList = para.kind === 'bulletItem' || para.kind === 'orderedItem';
    const text = normalizeOneNoteLineBreaks(para.runs.map((r) => r.text).join('')).replace(/\n$/, '');
    const usableWidth = Math.max(80, widthPx - (isList ? 22 : 4));
    const charsPerLine = Math.max(10, Math.floor(usableWidth / (maxFontPx * 0.54)));
    let lineCount = 0;
    for (const segment of text.split('\n')) {
      lineCount += Math.max(1, Math.ceil(segment.length / charsPerLine));
    }
    const lineHeight = Math.max(para.lineSpacingPx ?? 0, maxFontPx * 1.24);
    const verticalExtra = (para.spaceBeforePx ?? 0) + (para.spaceAfterPx ?? 0) + (para.kind === 'heading' ? 6 : 0);
    totalHeight += lineCount * lineHeight + verticalExtra;
  }

  return Math.ceil(totalHeight);
}

export interface OneNoteImportAdapters {
  createNotebook: (userId: string | null, workspaceId: string, name: string) => Promise<{ id: string; name: string }>;
  getNotebookName?: (notebookId: string) => Promise<string | undefined>;
  createSection: (
    userId: string | null,
    workspaceId: string,
    notebookId: string,
    name: string,
    parentSectionId?: string | null,
  ) => Promise<{ id: string; name: string }>;
  createPage: (
    userId: string | null,
    workspaceId: string,
    notebookId: string,
    sectionId: string,
    title: string,
  ) => Promise<{ id: string; title: string }>;
  storeImage: (
    userId: string | null,
    pageId: string,
    fileName: string,
    mimeType: string,
    data: ArrayBuffer,
    workspaceId: string,
  ) => Promise<{ id: string }>;
  saveDrawingData: (workspaceId: string, notebookId: string, pageId: string, data: unknown) => Promise<void>;
  setPagePropertyOverrides?: (
    workspaceId: string,
    pageId: string,
    overrides: Partial<PagePropertySet>,
  ) => Promise<void>;
  setNotebookPageDefaults?: (
    workspaceId: string,
    notebookId: string,
    defaults: PagePropertySet,
  ) => Promise<void>;
  refreshWorkspace?: (workspaceId: string) => Promise<void>;
}

async function resolveDefaultAdapters(): Promise<OneNoteImportAdapters> {
  const [{ notebookRepository }, { canvasRepository }, { useWorkspaceStore }] = await Promise.all([
    import('../../repositories/NotebookRepository.ts'),
    import('../../repositories/CanvasRepository.ts'),
    import('../../stores/workspaceStore.ts'),
  ]);

  const createSectionFn = notebookRepository.createSection.bind(notebookRepository) as (
    userId: string | null,
    workspaceId: string,
    notebookId: string,
    name: string,
    parentSectionId?: string | null,
  ) => Promise<{ id: string; name: string }>;

  return {
    createNotebook: (userId, workspaceId, name) =>
      notebookRepository.create(userId, workspaceId, null, name),
    getNotebookName: async (notebookId) =>
      useWorkspaceStore.getState().notebooks.find((n) => n.id === notebookId)?.name,
    createSection: createSectionFn,
    createPage: (userId, workspaceId, notebookId, sectionId, title) =>
      notebookRepository.createPage(userId, workspaceId, notebookId, sectionId, title, 'default', undefined, 'custom'),
    storeImage: (userId, pageId, fileName, mimeType, data, workspaceId) =>
      canvasRepository.storeImage(userId, pageId, fileName, mimeType, data, workspaceId),
    saveDrawingData: (workspaceId, notebookId, pageId, data) =>
      notebookRepository.saveDrawingData(workspaceId, notebookId, pageId, data),
    setPagePropertyOverrides: (workspaceId, pageId, overrides) =>
      notebookRepository.setPagePropertyOverrides(workspaceId, pageId, overrides),
    setNotebookPageDefaults: (workspaceId, notebookId, defaults) =>
      notebookRepository.setNotebookPageDefaults(workspaceId, notebookId, defaults),
    refreshWorkspace: (workspaceId) =>
      useWorkspaceStore.getState().loadWorkspaceContents(workspaceId),
  };
}

const FIXED_PAGE_DIMENSIONS: Record<'A3' | 'A4' | 'A5' | 'Letter', { width: number; height: number }> = {
  A3: { width: 1123, height: 1587 },
  A4: { width: 794, height: 1123 },
  A5: { width: 559, height: 794 },
  Letter: { width: 816, height: 1056 },
};

export interface OneNotePageLayoutPlan {
  scale: 1;
  offsetX: number;
  offsetY: number;
  properties: PagePropertySet;
}

/**
 * Compute a unified 1:1 coordinate frame (`scale === 1`) and exact Panvas `PagePropertySet`
 * for an imported OneNote page. Never shrink-fits wide/infinite OneNote pages into A4 and
 * never applies separate normalization to ink vs. images vs. outlines.
 */
export function resolveOneNotePageLayout(
  page: OneNoteParsedPage,
  fallbackPaperColor = '#ffffff',
): OneNotePageLayoutPlan {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const stroke of page.strokes) {
    for (const pt of stroke.points) {
      if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y)) continue;
      if (pt.x < minX) minX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y > maxY) maxY = pt.y;
    }
  }
  for (const outline of page.outlines) {
    if (!hasVisibleOneNoteOutlineContent(outline)) continue;
    const w = Math.max(180, outline.width || DEFAULT_ONENOTE_OUTLINE_WIDTH);
    const h = Math.max(40, estimateOneNoteOutlineHeight(outline));
    if (outline.x < minX) minX = outline.x;
    if (outline.y < minY) minY = outline.y;
    if (outline.x + w > maxX) maxX = outline.x + w;
    if (outline.y + h > maxY) maxY = outline.y + h;
  }
  for (const img of page.images) {
    const w = Math.max(24, img.width || 240);
    const h = Math.max(24, img.height || 180);
    if (img.x < minX) minX = img.x;
    if (img.y < minY) minY = img.y;
    if (img.x + w > maxX) maxX = img.x + w;
    if (img.y + h > maxY) maxY = img.y + h;
  }

  // Only shift by one unified translation if OneNote emitted negative coordinates.
  const offsetX = Number.isFinite(minX) && minX < 0 ? Math.ceil(-minX) + 16 : 0;
  const offsetY = Number.isFinite(minY) && minY < 0 ? Math.ceil(-minY) + 16 : 0;

  const contentRight = Number.isFinite(maxX) ? Math.ceil(maxX + offsetX + 48) : 0;
  const contentBottom = Number.isFinite(maxY) ? Math.ceil(maxY + offsetY + 96) : 0;

  const orientation: 'portrait' | 'landscape' = page.orientation === 'landscape' ? 'landscape' : 'portrait';
  const paperColor = page.backgroundColor || fallbackPaperColor || '#ffffff';
  const template = page.template || 'Blank';
  const ruleLineColor = page.ruleLineColor || '#e0e0e0';

  const fixedKindMap: Record<string, 'A3' | 'A4' | 'A5' | 'Letter'> = {
    a3: 'A3',
    a4: 'A4',
    a5: 'A5',
    letter: 'Letter',
  };
  const requestedFixed = page.pageSizeKind ? fixedKindMap[page.pageSizeKind] : undefined;

  if (requestedFixed) {
    const base = FIXED_PAGE_DIMENSIONS[requestedFixed];
    const pageW = orientation === 'landscape' ? base.height : base.width;
    const pageH = orientation === 'landscape' ? base.width : base.height;

    if (contentRight <= pageW + 32) {
      const extraHeight = Math.max(0, contentBottom - pageH);
      return {
        scale: 1,
        offsetX,
        offsetY,
        properties: {
          paperColor,
          template,
          ruleLineColor,
          orientation,
          pageSize: requestedFixed,
          layoutMode: 'freeform',
          margins: 'No Margin',
          extraHeight,
        },
      };
    }
  }

  // Infinite / Auto / Wide OneNote page — preserve exact 1:1 width & height without shrink-fitting.
  const declaredW = Number.isFinite(page.width) && (page.width ?? 0) > 0 ? Math.ceil(page.width!) : PANVAS_A4_PORTRAIT.width;
  const declaredH = Number.isFinite(page.height) && (page.height ?? 0) > 0 ? Math.ceil(page.height!) : PANVAS_A4_PORTRAIT.height;
  const infiniteWidth = Math.max(PANVAS_A4_PORTRAIT.width, declaredW, contentRight);
  const layoutExtent = Math.max(PANVAS_A4_PORTRAIT.height, declaredH, contentBottom);

  return {
    scale: 1,
    offsetX,
    offsetY,
    properties: {
      paperColor,
      template,
      ruleLineColor,
      orientation,
      pageSize: 'Infinite',
      infiniteWidth,
      layoutExtent,
      layoutMode: 'freeform',
      margins: 'No Margin',
      extraHeight: 0,
    },
  };
}

function countPagesInSectionTree(
  sections: readonly OneNoteParsedSection[],
  groups: readonly OneNoteParsedSectionGroup[],
): number {
  let total = sections.reduce((sum, sec) => sum + Math.max(1, sec.pages.length), 0);
  for (const group of groups) {
    total += countPagesInSectionTree(group.sections, group.sectionGroups);
  }
  return total;
}

/**
 * Import `.one`, `.onetoc2`, and `.onepkg` files into Panvas Notebooks,
 * preserving nested Section Groups via Worker 1's `parentSectionId` tree,
 * calibrated ink/highlighters, TipTap outlines, and embedded images.
 */
export async function importOneNoteFiles(
  options: OneNoteImportOptions & { adapters?: OneNoteImportAdapters },
): Promise<OneNoteImportResult> {
  throwIfAborted(options.signal);
  if (!options.files.length) {
    throw new Error('Select at least one .one, .onetoc2, or .onepkg file to import.');
  }

  const warnings: string[] = [];
  const validFiles: OneNoteInputFile[] = [];

  options.onProgress?.({
    phase: 'sniffing',
    currentItem: 0,
    totalItems: options.files.length,
    label: 'Inspecting OneNote files…',
  });

  for (let i = 0; i < options.files.length; i += 1) {
    throwIfAborted(options.signal);
    const file = options.files[i];
    const kind = sniffOneNoteFile(file.bytes, file.name);
    if (kind === 'encrypted') {
      throw new Error(`${ONENOTE_ENCRYPTED_ERROR} (${file.name})`);
    }
    if (kind === 'unknown') {
      warnings.push(`Skipped unrecognized file "${file.name}".`);
      continue;
    }
    validFiles.push({
      name: file.name,
      relativePath: file.relativePath,
      bytes: file.bytes.slice(),
    });
  }

  if (validFiles.length === 0) {
    throw new Error('No valid Microsoft OneNote files (.one, .onetoc2, or .onepkg) were found.');
  }

  options.onProgress?.({
    phase: 'parsing',
    currentItem: 0,
    totalItems: validFiles.length,
    label: 'Parsing OneNote notebook structure…',
  });

  const backend = options.parserBackend ?? (await loadOneNoteWasmBackend());
  const bundle = await backend.parseFiles(validFiles, options.signal);
  throwIfAborted(options.signal);
  warnings.push(...bundle.warnings);

  const adapters = options.adapters ?? (await resolveDefaultAdapters());
  const paperColor = options.paperColor || '#ffffff';

  let notebookId: string;
  let notebookName: string;

  if (options.destination === 'existing-notebook') {
    if (!options.targetNotebookId) {
      throw new Error('Choose a destination notebook before importing.');
    }
    notebookId = options.targetNotebookId;
    notebookName =
      (await adapters.getNotebookName?.(notebookId))
      || options.newNotebookName?.trim()
      || bundle.notebookName
      || 'Notebook';
  } else {
    notebookName =
      options.newNotebookName?.trim()
      || bundle.notebookName
      || validFiles[0].name.replace(/\.(one|onetoc2|onepkg)$/i, '')
      || 'Imported OneNote';
    const createdNotebook = await adapters.createNotebook(
      options.userId,
      options.workspaceId,
      notebookName,
    );
    notebookId = createdNotebook.id;
    notebookName = createdNotebook.name;
  }

  const totalPagesEstimate = Math.max(1, countPagesInSectionTree(bundle.sections, bundle.sectionGroups));
  let processedPages = 0;
  let firstSectionId = '';
  let firstPageId = '';
  let appliedNotebookDefaults = false;
  let sectionCount = 0;
  let subSectionCount = 0;
  let pageCount = 0;
  let strokeCount = 0;
  let textObjectCount = 0;
  let imageCount = 0;

  const importSection = async (
    parsedSection: OneNoteParsedSection,
    parentSectionId: string | null,
  ) => {
    throwIfAborted(options.signal);
    warnings.push(...parsedSection.warnings);

    const createdSection = await adapters.createSection(
      options.userId,
      options.workspaceId,
      notebookId,
      parsedSection.name || 'Imported Section',
      parentSectionId,
    );
    if (!firstSectionId) firstSectionId = createdSection.id;
    if (parentSectionId) subSectionCount += 1;
    else sectionCount += 1;

    const pagesToImport: OneNoteParsedPage[] = parsedSection.pages.length > 0
      ? parsedSection.pages
      : [{
          title: 'Untitled Page',
          outlines: [],
          strokes: [],
          images: [],
          warnings: [],
        }];

    for (const parsedPage of pagesToImport) {
      throwIfAborted(options.signal);
      warnings.push(...parsedPage.warnings);

      processedPages += 1;
      options.onProgress?.({
        phase: 'importing',
        currentItem: processedPages,
        totalItems: totalPagesEstimate,
        label: `Importing ${parsedSection.name} / ${parsedPage.title || 'Untitled Page'}…`,
      });

      const createdPage = await adapters.createPage(
        options.userId,
        options.workspaceId,
        notebookId,
        createdSection.id,
        parsedPage.title || 'Untitled Page',
      );
      if (!firstPageId) firstPageId = createdPage.id;
      pageCount += 1;

      const layout = resolveOneNotePageLayout(parsedPage, paperColor);
      const drawingData = createDefaultDrawingData(layout.properties);

      if (!appliedNotebookDefaults && options.destination === 'new-notebook') {
        appliedNotebookDefaults = true;
        await adapters.setNotebookPageDefaults?.(options.workspaceId, notebookId, layout.properties);
      }
      await adapters.setPagePropertyOverrides?.(options.workspaceId, createdPage.id, layout.properties);

      const objects: NotebookObject[] = [];

      // 1. Embedded images sit beneath ink annotations.
      for (const img of parsedPage.images) {
        throwIfAborted(options.signal);
        const rawBytes = img.bytes instanceof Uint8Array ? img.bytes : new Uint8Array(img.bytes);
        if (rawBytes.byteLength === 0) continue;
        const stored = await adapters.storeImage(
          options.userId,
          createdPage.id,
          img.fileName || 'onenote-image.png',
          img.mimeType || 'image/png',
          rawBytes.slice().buffer,
          options.workspaceId,
        );
        const imageObj: ImageObject = {
          id: nextOneNoteId('on-img'),
          type: 'image',
          x: Math.round((img.x * layout.scale + layout.offsetX) * 100) / 100,
          y: Math.round((img.y * layout.scale + layout.offsetY) * 100) / 100,
          width: Math.max(24, Math.round(img.width * layout.scale * 100) / 100),
          height: Math.max(24, Math.round(img.height * layout.scale * 100) / 100),
          fileId: stored.id,
          rotation: 0,
          layerId: DEFAULT_PAGE_LAYER_ID,
          createdAt: Date.now(),
        };
        objects.push(imageObj);
        imageCount += 1;
      }

      // 2. Highlighter strokes render beneath pen strokes so ink stays crisp.
      const highlighterStrokes: Stroke[] = [];
      const penStrokes: Stroke[] = [];
      const effectivePaper = parsedPage.backgroundColor || paperColor;

      for (const rawStroke of parsedPage.strokes) {
        if (!rawStroke.points || rawStroke.points.length < 2) continue;
        const calibrated = calibrateOneNoteStroke(rawStroke, {
          inkColorMode: options.inkColorMode,
          paperColor: effectivePaper,
          recolorHex: options.recolorHex,
          scale: layout.scale,
          offsetX: layout.offsetX,
          offsetY: layout.offsetY,
          layerId: DEFAULT_PAGE_LAYER_ID,
        });
        if (calibrated.tool === 'highlighter') {
          highlighterStrokes.push(calibrated);
        } else {
          penStrokes.push(calibrated);
        }
        strokeCount += 1;
      }

      objects.push(...highlighterStrokes, ...penStrokes);

      // 3. Editable TipTap text outlines (skip stray empty OneNote placeholder outlines).
      for (const outline of parsedPage.outlines) {
        if (!hasVisibleOneNoteOutlineContent(outline)) continue;
        const tiptapContent = buildTipTapDocFromOneNoteOutline(outline);
        const estimatedHeight = Math.ceil(estimateOneNoteOutlineHeight(outline) * layout.scale);
        const textObj: TextObject = {
          id: nextOneNoteId('on-text'),
          type: 'text',
          x: Math.round((outline.x * layout.scale + layout.offsetX) * 100) / 100,
          y: Math.round((outline.y * layout.scale + layout.offsetY) * 100) / 100,
          width: Math.max(180, Math.round((outline.width || DEFAULT_ONENOTE_OUTLINE_WIDTH) * layout.scale)),
          content: tiptapContent,
          layerId: DEFAULT_PAGE_LAYER_ID,
          createdAt: Date.now(),
          metadata: {
            richTextSchemaVersion: 3,
            importedFrom: 'onenote',
            ...(estimatedHeight > 0 ? { estimatedHeight } : {}),
          },
        };
        objects.push(textObj);
        textObjectCount += 1;
      }

      drawingData.objects = objects;
      await adapters.saveDrawingData(options.workspaceId, notebookId, createdPage.id, drawingData);
    }
  };

  const importSectionGroup = async (
    group: OneNoteParsedSectionGroup,
    parentSectionId: string | null,
  ) => {
    throwIfAborted(options.signal);
    const groupSection = await adapters.createSection(
      options.userId,
      options.workspaceId,
      notebookId,
      group.name || 'Section Group',
      parentSectionId,
    );
    if (!firstSectionId) firstSectionId = groupSection.id;
    if (parentSectionId) subSectionCount += 1;
    else sectionCount += 1;

    for (const childSection of group.sections) {
      await importSection(childSection, groupSection.id);
    }
    for (const childGroup of group.sectionGroups) {
      await importSectionGroup(childGroup, groupSection.id);
    }
  };

  for (const section of bundle.sections) {
    await importSection(section, null);
  }
  for (const group of bundle.sectionGroups) {
    await importSectionGroup(group, null);
  }

  await adapters.refreshWorkspace?.(options.workspaceId);

  options.onProgress?.({
    phase: 'done',
    currentItem: totalPagesEstimate,
    totalItems: totalPagesEstimate,
    label: 'OneNote import complete',
  });

  return {
    notebookId,
    notebookName,
    firstSectionId,
    firstPageId,
    sectionCount,
    subSectionCount,
    pageCount,
    strokeCount,
    textObjectCount,
    imageCount,
    warnings: Array.from(new Set(warnings)),
  };
}
