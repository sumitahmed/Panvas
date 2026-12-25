import type { PdfPageRotation, PdfPageState } from '@/types/notebook';

export type { PdfPageRotation, PdfPageState };

export type PdfPageStateWithSync = PdfPageState & {
  /** When true, Research Space changes on any page sync across all pages of this PDF. */
  syncResearchSpaceAllPages?: boolean;
};

const rotations: PdfPageRotation[] = [0, 90, 180, 270];

export function normalizePdfPageState(state: PdfPageState | undefined, pageCount: number): PdfPageStateWithSync {
  const source = Array.from({ length: Math.max(0, pageCount) }, (_, index) => index + 1);
  const order = state?.pageOrder?.filter(page => source.includes(page)) ?? [];
  for (const page of source) if (!order.includes(page)) order.push(page);
  const nextRotations: Record<number, PdfPageRotation> = {};
  for (const page of source) {
    const rotation = state?.rotations?.[page];
    if (rotations.includes(rotation as PdfPageRotation) && rotation !== 0) nextRotations[page] = rotation as PdfPageRotation;
  }
  const syncResearchSpaceAllPages = (state as PdfPageStateWithSync | undefined)?.syncResearchSpaceAllPages === true;
  return syncResearchSpaceAllPages
    ? { version: 1, pageOrder: order, rotations: nextRotations, syncResearchSpaceAllPages: true }
    : { version: 1, pageOrder: order, rotations: nextRotations };
}
