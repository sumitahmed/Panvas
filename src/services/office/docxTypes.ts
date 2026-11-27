// ============================================
// Panvas — Word (.docx) Office Codec & Studio Types
// ============================================

export interface DocxPageMargins {
  topPx: number;
  rightPx: number;
  bottomPx: number;
  leftPx: number;
}

export interface DocxPageSetup {
  /** Logical page width in 96-DPI CSS pixels (A4 portrait = 794, Letter = 816). */
  pageWidthPx: number;
  /** Logical page height in 96-DPI CSS pixels (A4 portrait = 1123, Letter = 1056). */
  pageHeightPx: number;
  orientation: 'portrait' | 'landscape';
  margins: DocxPageMargins;
  /** Native paper sheet color (defaults to crisp `#ffffff`, independent of shell dark/e-ink theme). */
  backgroundColor: string;
}

export const DEFAULT_DOCX_PAGE_SETUP: DocxPageSetup = {
  pageWidthPx: 794,
  pageHeightPx: 1123,
  orientation: 'portrait',
  margins: {
    topPx: 96,
    rightPx: 96,
    bottomPx: 96,
    leftPx: 96,
  },
  backgroundColor: '#ffffff',
};

export interface DocxInkStroke {
  id: string;
  tool: 'pen' | 'highlighter';
  color: string;
  thickness: number;
  opacity: number;
  points: Array<{ x: number; y: number }>;
}

export interface WordDocumentData {
  id: string;
  workspaceId: string;
  folderId: string | null;
  notebookId?: string | null;
  sectionId?: string | null;
  title: string;
  tiptapDoc: Record<string, unknown>;
  pageSetup: DocxPageSetup;
  headerText?: string;
  footerText?: string;
  inkStrokes: DocxInkStroke[];
  createdAt: number;
  updatedAt: number;
  lastOpenedAt?: number;
  isPinned?: boolean;
  deletedAt?: number | null;
}

export interface DocxEmbeddedImage {
  relId: string;
  fileName: string;
  mimeType: string;
  bytes: Uint8Array;
  widthPx?: number;
  heightPx?: number;
  alt?: string;
}

export interface DocxImportResult {
  title: string;
  tiptapDoc: Record<string, unknown>;
  pageSetup: DocxPageSetup;
  headerText?: string;
  footerText?: string;
  images: DocxEmbeddedImage[];
  warnings: string[];
}

export interface DocxExportImageResolver {
  (fileId: string): Promise<{ bytes: Uint8Array; mimeType: string; fileName: string } | null>;
}
