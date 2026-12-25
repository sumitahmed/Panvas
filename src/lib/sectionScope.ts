import type { NotebookPage } from '@/types/notebook';

/** Filter strictly to live, non-PDF pages whose direct sectionId matches targetSectionId.
 *  Never traverses descendant sub-sections, parents, or sibling sections. */
export function getExactSectionNotebookPages(
  pages: readonly NotebookPage[],
  targetSectionId: string | null | undefined,
): NotebookPage[] {
  if (!targetSectionId) return [];
  return pages.filter(
    page => page.sectionId === targetSectionId && !page.deletedAt && page.type !== 'pdf',
  );
}
