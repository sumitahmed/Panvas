export type BuiltinPageTemplateId =
  | 'Blank'
  | 'Ruled' | 'Narrow ruled' | 'Wide ruled'
  | 'Large ruled with margin' | 'Double margin ruled'
  | 'Legal' | 'Single column' | 'Single column mix'
  | 'Two column' | 'Two column left' | 'Two column right' | 'Three column'
  | 'Small grid' | 'Large grid' | 'Dotted' | 'Engineering'
  | 'Cornell' | 'Lecture Notes' | 'Assignment' | 'Checklist'
  | 'To-do' | 'Daily planner' | 'Weekly planner' | 'Weekly planner A' | 'Weekly planner B'
  | 'Monthly planner' | 'Monthly planner B' | 'Monthly planner C' | 'Accounting'
  | 'Journal' | 'Music' | 'Guitar tablature' | 'Guitar score' | 'Calendar';

export type CustomPageTemplateId = `custom:${string}`;
export type PageTemplateId = BuiltinPageTemplateId | CustomPageTemplateId;

export interface CustomPageTemplateRecord {
  id: string;
  name: string;
  basePattern: 'blank' | 'ruled' | 'grid' | 'dotted' | 'columns';
  lineSpacing: number;
  columns: 1 | 2 | 3;
  margins: 'No Margin' | 'Narrow' | 'Normal' | 'Wide';
  paperColor: string;
  ruleLineColor: string;
  showHeaderBand: boolean;
  headerLeftPlaceholder?: string;
  headerRightPlaceholder?: string;
  createdAt: number;
  updatedAt: number;
}

/** Portable document properties. View zoom intentionally lives outside this model. */
export interface PagePropertySet {
  paperColor: string;
  template: PageTemplateId;
  ruleLineColor: string;
  orientation: 'portrait' | 'landscape';
  pageSize: 'A3' | 'A4' | 'A5' | 'Letter' | 'Custom' | 'Infinite';
  /** Absent on legacy pages: positioned freeform content. */
  layoutMode?: 'freeform' | 'document';
  /** Page-owned, finite layout hint. Content is authoritative on reopening. */
  layoutExtent?: number;
  /** Existing-page Infinite conversion retains its source width. New pages use A4. */
  infiniteWidth?: number;
  margins: 'No Margin' | 'Normal' | 'Narrow' | 'Wide';
  /** User-entered values for editable labels supplied by structured paper templates. */
  templateFields?: Record<string, string>;
  /** Additional writable page space in logical page pixels. The source page/PDF is unchanged. */
  extraHeight?: number;
  /** Writable research space surrounding the fixed-size source page. */
  extraTop?: number;
  extraRight?: number;
  extraBottom?: number;
  extraLeft?: number;
}

export const DEFAULT_PAGE_PROPERTY_SET: PagePropertySet = {
  paperColor: '#ffffff',
  template: 'Blank',
  ruleLineColor: '#e0e0e0',
  orientation: 'portrait',
  pageSize: 'A4',
  margins: 'Normal',
  extraHeight: 0,
};

export type CoreNotebookCoverCategory = 'classic';

export type NotebookCoverCategory =
  | CoreNotebookCoverCategory
  | 'ascii'
  | 'mosaic'
  | 'halftone'
  | 'cyber'
  | 'subject'
  | (string & {});

export type CoreNotebookCoverTemplateId =
  | 'linen' | 'leather' | 'midnight' | 'sage' | 'plum' | 'sand'
  | 'stationery-enclosed-graphite' | 'stationery-enclosed-terracotta'
  | 'stationery-kraft-band' | 'stationery-botanical-mist'
  | 'stationery-enclosed' | 'stationery-layered' | 'stationery-bw-circles' | 'stationery-botanical';

export type NotebookCoverTemplateId = CoreNotebookCoverTemplateId | (string & {});

export type NotebookCover =
  | { kind: 'template'; id: NotebookCoverTemplateId }
  | { kind: 'image'; dataUrl: string; position?: string; spineColor?: string; spineColorMode?: 'auto' | 'manual' };

export interface Notebook {
  id: string;
  workspaceId: string;
  folderId: string | null;
  /** Optional parent notebook ID for nested project hierarchy. Null/undefined = root notebook. */
  parentNotebookId?: string | null;
  name: string;
  createdAt: number;
  updatedAt: number;
  lastOpenedAt?: number;
  order: number;
  isExpanded: boolean;
  isPinned?: boolean;
  userId: string | null;
  deletedAt?: number | null;
  /** Set only when an ancestor deletion hid this record from Trash roots. */
  deletedByAncestorId?: string | null;
  /** Defaults inherited by pages that do not override a property. */
  defaultPageProperties?: PagePropertySet;
  /** Optional shelf cover; stored as a template descriptor or bounded data URL. */
  cover?: NotebookCover;
}

export interface NotebookSection {
  id: string;
  notebookId: string;
  /** Optional parent section ID within the same notebook. Null/undefined = root section. */
  parentSectionId?: string | null;
  name: string;
  createdAt: number;
  updatedAt: number;
  order: number;
  isExpanded: boolean;
  userId: string | null;
  deletedAt?: number | null;
  /** Set only when an ancestor deletion hid this record from Trash roots. */
  deletedByAncestorId?: string | null;
}

export interface NotebookPage {
  id: string;
  notebookId: string;
  sectionId: string;
  title: string;
  titleProvenance?: 'default' | 'custom';
  createdAt: number;
  updatedAt: number;
  lastOpenedAt?: number;
  order: number;
  userId: string | null;
  deletedAt?: number | null;
  /** Set only when an ancestor deletion hid this record from Trash roots. */
  deletedByAncestorId?: string | null;
  type?: 'default' | 'pdf';
  pdfDataId?: string;
  /** Non-destructive PDF viewer state. Source-page annotations stay keyed by source page. */
  pdfPageState?: PdfPageState;
  /** Only values that differ from the owning notebook defaults. */
  pagePropertyOverrides?: Partial<PagePropertySet>;
}

export type PdfPageRotation = 0 | 90 | 180 | 270;

export interface PdfPageState {
  version: 1;
  /** Ordered source-page numbers. This never rewrites the original PDF bytes. */
  pageOrder: number[];
  /** Clockwise rotation relative to the source page's intrinsic rotation. */
  rotations: Record<number, PdfPageRotation>;
}

export interface NotebookPropertyBatchSnapshot {
  notebookId: string;
  defaultPageProperties: PagePropertySet;
  pages: Array<{ pageId: string; overrides: Partial<PagePropertySet> }>;
}

/** Browser-local persisted rich page content (Electron stores the same payload in a JSON file). */
export interface NotebookPageContentRecord {
  pageId: string;
  workspaceId: string;
  notebookId: string;
  data: unknown;
  version: 1;
  updatedAt: number;
  userId: string | null;
}

/** Browser-local persisted drawing payload (Electron stores the same payload in a JSON file). */
export interface NotebookPageDrawingRecord {
  pageId: string;
  workspaceId: string;
  notebookId: string;
  data: unknown;
  version: 1;
  updatedAt: number;
  userId: string | null;
}
