// ============================================
// Panvas — PowerPoint (.pptx) Slide Deck Types
// ============================================

export type PptxSlideLayoutPreset = 'blank' | 'title' | 'title-content' | 'two-column';
export type PptxShapeKind = 'rect' | 'roundRect' | 'ellipse' | 'line' | 'arrow' | 'triangle';

export interface PptxTextRun {
  text: string;
  bold?: boolean;
  italic?: boolean;
  color?: string; // '#RRGGBB'
  fontSize?: number; // pt
}

export interface PptxTextParagraph {
  align?: 'left' | 'center' | 'right';
  bullet?: boolean;
  runs: PptxTextRun[];
}

export interface PptxTextElement {
  id: string;
  kind: 'text';
  x: number; // slide logical px (default 960x540 for 16:9, 960x720 for 4:3)
  y: number;
  width: number;
  height: number;
  paragraphs: PptxTextParagraph[];
  fillColor?: string | null;
}

export interface PptxShapeElement {
  id: string;
  kind: 'shape';
  shapeType: PptxShapeKind;
  x: number;
  y: number;
  width: number;
  height: number;
  fillColor: string | null;
  strokeColor: string;
  strokeWidth: number;
  text?: string;
}

export interface PptxImageElement {
  id: string;
  kind: 'image';
  x: number;
  y: number;
  width: number;
  height: number;
  /** Workspace image asset ID (`canvasRepository.storeImage`) OR inline base64 dataUrl during pure Node codec round-trips. */
  fileId?: string;
  mimeType: string;
  dataUrl?: string;
  alt?: string;
}

export type PptxSlideElement = PptxTextElement | PptxShapeElement | PptxImageElement;

export interface PptxInkStroke {
  id: string;
  tool: 'pen' | 'highlighter';
  color: string;
  thickness: number;
  opacity: number;
  points: Array<{ x: number; y: number }>;
}

export interface PptxSlide {
  id: string;
  order: number;
  backgroundColor: string;
  elements: PptxSlideElement[];
  inkStrokes: PptxInkStroke[];
  speakerNotes: string;
}

export interface PptxDeckData {
  id: string;
  workspaceId: string;
  folderId: string | null;
  notebookId?: string | null;
  sectionId?: string | null;
  title: string;
  slideWidth: number;  // default 960 (16:9)
  slideHeight: number; // default 540 (16:9)
  slides: PptxSlide[];
  isPinned?: boolean;
  createdAt: number;
  updatedAt: number;
  lastOpenedAt?: number;
  deletedAt?: number | null;
}
