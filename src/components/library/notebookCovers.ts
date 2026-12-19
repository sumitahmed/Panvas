import type { CSSProperties } from 'react';
import type { NotebookCover } from '@/types/notebook';
import { deriveSpinePaletteFromColor, isValidHexSpineColor } from '@/lib/coverSpineColor';
import { resolveNotebookCover } from '@/lib/notebookCover';

export {
  CORE_CLASSIC_COVERS,
  CORE_COVER_CATEGORIES,
  DEFAULT_NOTEBOOK_COVER,
  NOTEBOOK_COVER_CATEGORIES,
  NOTEBOOK_COVER_TEMPLATES,
  findNotebookCoverTemplate,
  getAllNotebookCoverCategories,
  getAllNotebookCoverTemplates,
  getCoverRegistryRevision,
  getNotebookCoverIdentity,
  getNotebookCoverTemplate,
  getRegisteredCoverPacks,
  registerExternalCoverPacks,
  renderExternalCover,
  resolveNotebookCover,
  subscribeCoverRegistry,
  type CoverCategoryDescriptor,
  type ExternalCoverPack,
  type NotebookCoverTemplate,
} from '@/lib/notebookCover';

export function getNotebookCoverStyle(cover: NotebookCover | undefined): CSSProperties {
  const resolved = resolveNotebookCover(cover);
  if (resolved.kind === 'image') {
    return {
      backgroundImage: `url(${resolved.dataUrl})`,
      backgroundPosition: resolved.position,
      backgroundSize: 'cover',
      backgroundRepeat: 'no-repeat',
    };
  }
  return { background: resolved.template.background };
}

export function getNotebookCoverAccent(cover: NotebookCover | undefined): string {
  return resolveNotebookCover(cover).accent;
}

export function getNotebookSpineStyle(cover: NotebookCover | undefined) {
  const resolved = resolveNotebookCover(cover);
  if (resolved.kind === 'image') {
    const spineColor = cover?.kind === 'image' && isValidHexSpineColor(cover.spineColor)
      ? cover.spineColor
      : '#24272B';
    return deriveSpinePaletteFromColor(spineColor);
  }
  return {
    background: resolved.template.spineBg,
    ink: resolved.template.spineText,
    accent: resolved.template.accent,
    bandBg: resolved.template.spineAccentBand,
    pageEdgeTone: resolved.template.pageEdgeTone,
  };
}
