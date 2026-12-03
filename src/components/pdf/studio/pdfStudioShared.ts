export function yieldToMainThread(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(() => window.setTimeout(resolve, 0));
      return;
    }
    setTimeout(resolve, 0);
  });
}

let workerInitialized = false;

export async function loadBrowserPdfjs() {
  const pdfjs = await import('pdfjs-dist');
  if (typeof window !== 'undefined' && !workerInitialized && !pdfjs.GlobalWorkerOptions.workerSrc) {
    try {
      const m = await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
      if (m?.default) {
        pdfjs.GlobalWorkerOptions.workerSrc = m.default;
      }
      workerInitialized = true;
    } catch {
      // worker URL optional in unit/SSR environments
    }
  }
  return pdfjs;
}

export function triggerBrowserDownload(
  bytes: Uint8Array,
  fileName: string,
  mimeType = 'application/octet-stream',
): void {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  window.setTimeout(() => {
    anchor.remove();
    URL.revokeObjectURL(url);
  }, 1500);
}

/**
 * Parse 1-based PDF page range expressions such as `"1-3, 5, 8-10"`.
 * Empty input returns all pages `[1..totalPages]`.
 */
export function parsePageRanges(spec: string | undefined | null, totalPages: number): number[] {
  if (totalPages < 1) return [];
  const trimmed = (spec ?? '').trim();
  if (!trimmed) {
    return Array.from({ length: totalPages }, (_, i) => i + 1);
  }

  const result: number[] = [];
  const seen = new Set<number>();
  const tokens = trimmed.split(',').map((t) => t.trim()).filter(Boolean);

  for (const token of tokens) {
    const rangeMatch = /^(\d+)\s*-\s*(\d+)$/.exec(token);
    if (rangeMatch) {
      const a = Number.parseInt(rangeMatch[1], 10);
      const b = Number.parseInt(rangeMatch[2], 10);
      const step = a <= b ? 1 : -1;
      for (let p = a; step > 0 ? p <= b : p >= b; p += step) {
        if (p >= 1 && p <= totalPages && !seen.has(p)) {
          seen.add(p);
          result.push(p);
        }
      }
      continue;
    }

    if (/^\d+$/.test(token)) {
      const p = Number.parseInt(token, 10);
      if (p >= 1 && p <= totalPages && !seen.has(p)) {
        seen.add(p);
        result.push(p);
      }
      continue;
    }

    throw new Error(`Invalid page selection "${token}". Use formats like "1-3, 5, 8".`);
  }

  if (result.length === 0) {
    throw new Error(`No valid pages found in "${trimmed}" (document has ${totalPages} page${totalPages === 1 ? '' : 's'}).`);
  }
  return result;
}

export function formatBytesHuman(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * Save PDF bytes either back onto the active workspace PDF (`replace`) or as a
 * brand-new PDF page (`new-page`) in the active workspace/notebook/section.
 */
export async function persistPdfBytesInWorkspace(params: {
  mode: 'replace' | 'new-page';
  bytes: Uint8Array;
  fileName: string;
  userId: string | null;
  workspaceId: string;
  notebookId?: string | null;
  sectionId?: string | null;
  ownerPageId?: string | null;
  pdfDataId?: string | null;
}): Promise<{ pageId?: string; pdfDataId: string }> {
  const { mode, bytes, fileName, userId, workspaceId } = params;
  const [{ canvasRepository }, { notebookRepository }, { useWorkspaceStore }, { evictPdfCoverThumbnail }, { invalidatePdfSearchCache }] = await Promise.all([
    import('@/repositories/CanvasRepository'),
    import('@/repositories/NotebookRepository'),
    import('@/stores/workspaceStore'),
    import('@/services/pdf/pdfCoverThumbnail'),
    import('@/services/search/LocalSearchIndex'),
  ]);

  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;

  if (mode === 'replace') {
    if (!params.pdfDataId) {
      throw new Error('Missing PDF identifier for overwrite.');
    }
    await canvasRepository.savePdf(
      userId,
      params.pdfDataId,
      fileName,
      buffer,
      params.ownerPageId ?? undefined,
      workspaceId,
    );
    await evictPdfCoverThumbnail(params.pdfDataId);
    invalidatePdfSearchCache(params.pdfDataId);
    return { pageId: params.ownerPageId ?? undefined, pdfDataId: params.pdfDataId };
  }

  const wsState = useWorkspaceStore.getState();
  let targetNotebookId = params.notebookId ?? wsState.activeNotebookId ?? null;
  let targetSectionId = params.sectionId ?? wsState.activeNotebookSectionId ?? null;

  if (!targetNotebookId) {
    const firstNb = wsState.notebooks.find((n) => n.workspaceId === workspaceId && !n.deletedAt);
    if (firstNb) {
      targetNotebookId = firstNb.id;
    } else {
      const createdNb = await wsState.createNotebook(null, 'PDFs');
      targetNotebookId = createdNb.id;
    }
  }

  if (!targetSectionId && targetNotebookId) {
    const existingSec = wsState.notebookSections.find(
      (s) => s.notebookId === targetNotebookId && !s.deletedAt,
    );
    if (existingSec) {
      targetSectionId = existingSec.id;
    } else {
      const createdSec = await notebookRepository.createSection(userId, workspaceId, targetNotebookId, 'Section 1');
      targetSectionId = createdSec.id;
    }
  }

  if (!targetNotebookId || !targetSectionId) {
    throw new Error('Could not resolve destination notebook or section.');
  }

  const stored = await canvasRepository.storePdf(userId, 'temp', fileName, buffer, workspaceId);
  const createdPage = await notebookRepository.createPage(
    userId,
    workspaceId,
    targetNotebookId,
    targetSectionId,
    fileName,
    'pdf',
    stored.id,
  );
  await wsState.loadWorkspaceContents(workspaceId);
  await wsState.setActiveNotebook(targetNotebookId);
  await wsState.setActiveNotebookSection(targetSectionId);
  await wsState.setActivePage(createdPage.id);

  return { pageId: createdPage.id, pdfDataId: stored.id };
}
