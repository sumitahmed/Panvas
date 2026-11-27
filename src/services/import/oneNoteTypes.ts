import type { InkColorMode } from '../pdf/pdfToNotebookConverter.ts';

export type OneNoteFileKind = 'one' | 'onetoc2' | 'onepkg' | 'encrypted' | 'unknown';

export interface OneNoteInputFile {
  name: string;
  /** Relative path when imported from a folder (e.g. "DSA/Linked List.one"). */
  relativePath?: string;
  bytes: Uint8Array;
}

export interface OneNoteParsedTextRun {
  text: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strikethrough?: boolean;
  code?: boolean;
  color?: string;
  highlight?: string;
  fontSize?: number;
  href?: string;
  isMath?: boolean;
}

export interface OneNoteParsedParagraph {
  kind: 'heading' | 'paragraph' | 'bulletItem' | 'orderedItem' | 'codeBlock' | 'table';
  headingLevel?: 1 | 2 | 3 | 4 | 5 | 6;
  indentLevel?: number;
  lineSpacingPx?: number;
  spaceBeforePx?: number;
  spaceAfterPx?: number;
  runs: OneNoteParsedTextRun[];
  tableRows?: OneNoteParsedParagraph[][][];
}

export interface OneNoteParsedOutline {
  x: number;
  y: number;
  width: number;
  paragraphs: OneNoteParsedParagraph[];
}

export interface OneNoteParsedStroke {
  points: Array<{ x: number; y: number; pressure?: number }>;
  color: string;
  /** Width in logical CSS px before Panvas highlighter calibration. */
  width: number;
  opacity?: number;
  isHighlighter: boolean;
}

export interface OneNoteParsedImage {
  x: number;
  y: number;
  width: number;
  height: number;
  mimeType: string;
  fileName: string;
  bytes: Uint8Array;
  alt?: string;
}

export interface OneNoteParsedPage {
  title: string;
  pageLevel?: number;
  width?: number;
  height?: number;
  pageSizeKind?: 'auto' | 'a4' | 'letter' | 'a3' | 'a5' | 'custom';
  orientation?: 'portrait' | 'landscape';
  backgroundColor?: string;
  template?: 'Blank' | 'Ruled' | 'Narrow ruled' | 'Wide ruled' | 'Small grid' | 'Large grid';
  ruleLineColor?: string;
  outlines: OneNoteParsedOutline[];
  strokes: OneNoteParsedStroke[];
  images: OneNoteParsedImage[];
  warnings: string[];
}

export interface OneNoteParsedSection {
  name: string;
  pages: OneNoteParsedPage[];
  warnings: string[];
}

export interface OneNoteParsedSectionGroup {
  name: string;
  sections: OneNoteParsedSection[];
  sectionGroups: OneNoteParsedSectionGroup[];
}

export interface OneNoteParsedBundle {
  notebookName: string;
  sections: OneNoteParsedSection[];
  sectionGroups: OneNoteParsedSectionGroup[];
  warnings: string[];
}

export interface OneNoteParserBackend {
  parseFiles(files: readonly OneNoteInputFile[], signal?: AbortSignal): Promise<OneNoteParsedBundle>;
}

export interface OneNoteImportOptions {
  files: readonly OneNoteInputFile[];
  workspaceId: string;
  userId: string | null;
  destination: 'new-notebook' | 'existing-notebook';
  newNotebookName?: string;
  targetNotebookId?: string;
  inkColorMode: InkColorMode;
  recolorHex?: string;
  paperColor?: string;
  signal?: AbortSignal;
  onProgress?: (progress: OneNoteImportProgress) => void;
  parserBackend?: OneNoteParserBackend;
}

export interface OneNoteImportProgress {
  phase: 'sniffing' | 'parsing' | 'importing' | 'done';
  currentItem: number;
  totalItems: number;
  label: string;
}

export interface OneNoteImportResult {
  notebookId: string;
  notebookName: string;
  firstSectionId: string;
  firstPageId: string;
  sectionCount: number;
  subSectionCount: number;
  pageCount: number;
  strokeCount: number;
  textObjectCount: number;
  imageCount: number;
  warnings: string[];
}
