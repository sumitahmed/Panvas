import type { Notebook, NotebookSection } from '../types/notebook.ts';

export const MAX_HIERARCHY_DEPTH = 6;

export interface TreeNode<T> {
  item: T;
  depth: number;
  children: TreeNode<T>[];
}

export interface BreadcrumbSegment {
  id: string;
  name: string;
  type: 'workspace' | 'folder' | 'notebook' | 'section' | 'page' | 'canvas' | 'document' | 'presentation';
}

export interface CollapsedBreadcrumbView {
  leading: BreadcrumbSegment[];
  collapsed: BreadcrumbSegment[];
  trailing: BreadcrumbSegment[];
}

interface HierarchyCandidate {
  id: string;
  order?: number;
  createdAt: number;
  deletedAt?: number | null;
  parentNotebookId?: string | null;
  parentSectionId?: string | null;
  workspaceId?: string;
  notebookId?: string;
}

function compareTreeItems(a: { order?: number; createdAt: number }, b: { order?: number; createdAt: number }): number {
  return (a.order ?? 0) - (b.order ?? 0) || a.createdAt - b.createdAt;
}

function buildGenericTree<T extends HierarchyCandidate>(
  items: readonly T[],
  getParentId: (item: T) => string | null | undefined,
  sameScope: (child: T, parent: T) => boolean,
): TreeNode<T>[] {
  const sorted = [...items].sort(compareTreeItems);
  const byId = new Map(sorted.map(item => [item.id, item]));
  const effectiveParent = new Map<string, string | null>();

  for (const item of sorted) {
    const rawParentId = getParentId(item) ?? null;
    if (!rawParentId || rawParentId === item.id) {
      effectiveParent.set(item.id, null);
      continue;
    }
    const parent = byId.get(rawParentId);
    if (!parent || !sameScope(item, parent)) {
      effectiveParent.set(item.id, null);
      continue;
    }
    effectiveParent.set(item.id, rawParentId);
  }

  // Break any remaining pure cycles deterministically so every item stays reachable.
  for (const item of sorted) {
    const visited = new Set<string>();
    let currId: string | null = item.id;
    while (currId) {
      if (visited.has(currId)) {
        effectiveParent.set(currId, null);
        break;
      }
      visited.add(currId);
      currId = effectiveParent.get(currId) ?? null;
    }
  }

  const childrenMap = new Map<string | null, T[]>();
  for (const item of sorted) {
    const parentKey = effectiveParent.get(item.id) ?? null;
    const list = childrenMap.get(parentKey);
    if (list) list.push(item);
    else childrenMap.set(parentKey, [item]);
  }

  const buildNodes = (parentId: string | null, depth: number, pathVisited: Set<string>): TreeNode<T>[] => {
    const siblings = childrenMap.get(parentId) ?? [];
    siblings.sort(compareTreeItems);
    return siblings.map((item) => {
      if (pathVisited.has(item.id)) {
        return { item, depth, children: [] };
      }
      const nextVisited = new Set(pathVisited);
      nextVisited.add(item.id);
      return {
        item,
        depth,
        children: buildNodes(item.id, depth + 1, nextVisited),
      };
    });
  };

  return buildNodes(null, 0, new Set());
}

export function buildNotebookTree(
  notebooks: readonly Notebook[],
  options?: { workspaceId?: string; folderId?: string | null },
): TreeNode<Notebook>[] {
  const filtered = notebooks.filter((notebook) => {
    if (notebook.deletedAt) return false;
    if (options?.workspaceId !== undefined && notebook.workspaceId !== options.workspaceId) return false;
    if (options?.folderId !== undefined && notebook.folderId !== options.folderId) return false;
    return true;
  });

  return buildGenericTree(
    filtered,
    item => item.parentNotebookId,
    (child, parent) => child.workspaceId === parent.workspaceId,
  );
}

export function buildSectionTree(
  sections: readonly NotebookSection[],
  notebookId: string,
): TreeNode<NotebookSection>[] {
  const filtered = sections.filter(section => !section.deletedAt && section.notebookId === notebookId);

  return buildGenericTree(
    filtered,
    item => item.parentSectionId,
    (child, parent) => child.notebookId === parent.notebookId,
  );
}

/** Root-to-target ordered ancestor chain (inclusive of target when includeSelf=true, default true). Cycle-safe. */
export function getNotebookAncestorChain(
  notebookId: string,
  notebooks: readonly Notebook[],
  includeSelf = true,
): Notebook[] {
  const byId = new Map(notebooks.filter(n => !n.deletedAt).map(n => [n.id, n]));
  const start = byId.get(notebookId);
  if (!start) return [];

  const chain: Notebook[] = [];
  const visited = new Set<string>([start.id]);
  if (includeSelf) chain.unshift(start);

  let parentId = start.parentNotebookId ?? null;
  while (parentId && !visited.has(parentId)) {
    visited.add(parentId);
    const parent = byId.get(parentId);
    if (!parent || parent.workspaceId !== start.workspaceId) break;
    chain.unshift(parent);
    parentId = parent.parentNotebookId ?? null;
  }

  return chain;
}

/** Root-to-target ordered ancestor chain within the same notebook (inclusive of target when includeSelf=true, default true). Cycle-safe. */
export function getSectionAncestorChain(
  sectionId: string,
  sections: readonly NotebookSection[],
  includeSelf = true,
): NotebookSection[] {
  const byId = new Map(sections.filter(s => !s.deletedAt).map(s => [s.id, s]));
  const start = byId.get(sectionId);
  if (!start) return [];

  const chain: NotebookSection[] = [];
  const visited = new Set<string>([start.id]);
  if (includeSelf) chain.unshift(start);

  let parentId = start.parentSectionId ?? null;
  while (parentId && !visited.has(parentId)) {
    visited.add(parentId);
    const parent = byId.get(parentId);
    if (!parent || parent.notebookId !== start.notebookId) break;
    chain.unshift(parent);
    parentId = parent.parentSectionId ?? null;
  }

  return chain;
}

/** All strict descendant notebook IDs (excludes rootId itself). Cycle-safe BFS/DFS. */
export function getDescendantNotebookIds(
  rootNotebookId: string,
  notebooks: readonly Notebook[],
): string[] {
  const root = notebooks.find(n => n.id === rootNotebookId);
  const childrenByParent = new Map<string, string[]>();
  for (const nb of notebooks) {
    if (!nb.parentNotebookId) continue;
    if (root && nb.workspaceId !== root.workspaceId) continue;
    const list = childrenByParent.get(nb.parentNotebookId);
    if (list) list.push(nb.id);
    else childrenByParent.set(nb.parentNotebookId, [nb.id]);
  }

  const result: string[] = [];
  const visited = new Set<string>([rootNotebookId]);
  const queue: string[] = [rootNotebookId];

  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const childId of childrenByParent.get(current) ?? []) {
      if (visited.has(childId)) continue;
      visited.add(childId);
      result.push(childId);
      queue.push(childId);
    }
  }

  return result;
}

/** All strict descendant section IDs within the same notebook (excludes rootId itself). Cycle-safe. */
export function getDescendantSectionIds(
  rootSectionId: string,
  sections: readonly NotebookSection[],
): string[] {
  const root = sections.find(s => s.id === rootSectionId);
  const childrenByParent = new Map<string, string[]>();
  for (const sec of sections) {
    if (!sec.parentSectionId) continue;
    if (root && sec.notebookId !== root.notebookId) continue;
    const list = childrenByParent.get(sec.parentSectionId);
    if (list) list.push(sec.id);
    else childrenByParent.set(sec.parentSectionId, [sec.id]);
  }

  const result: string[] = [];
  const visited = new Set<string>([rootSectionId]);
  const queue: string[] = [rootSectionId];

  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const childId of childrenByParent.get(current) ?? []) {
      if (visited.has(childId)) continue;
      visited.add(childId);
      result.push(childId);
      queue.push(childId);
    }
  }

  return result;
}

/** True if reparenting `notebookId` under `candidateParentId` creates a self-parent or ancestor cycle. */
export function wouldCreateNotebookCycle(
  notebookId: string,
  candidateParentId: string | null | undefined,
  notebooks: readonly Notebook[],
): boolean {
  if (!candidateParentId) return false;
  if (candidateParentId === notebookId) return true;

  const byId = new Map(notebooks.map(n => [n.id, n]));
  const visited = new Set<string>();
  let currId: string | null | undefined = candidateParentId;

  while (currId) {
    if (currId === notebookId) return true;
    if (visited.has(currId)) return true;
    visited.add(currId);
    currId = byId.get(currId)?.parentNotebookId ?? null;
  }

  return false;
}

/** True if reparenting `sectionId` under `candidateParentId` creates a self-parent or ancestor cycle. */
export function wouldCreateSectionCycle(
  sectionId: string,
  candidateParentId: string | null | undefined,
  sections: readonly NotebookSection[],
): boolean {
  if (!candidateParentId) return false;
  if (candidateParentId === sectionId) return true;

  const byId = new Map(sections.map(s => [s.id, s]));
  const visited = new Set<string>();
  let currId: string | null | undefined = candidateParentId;

  while (currId) {
    if (currId === sectionId) return true;
    if (visited.has(currId)) return true;
    visited.add(currId);
    currId = byId.get(currId)?.parentSectionId ?? null;
  }

  return false;
}

/** 0-based nesting depth of a notebook or section (0 = root). Clamped/cycle-safe. */
export function getNestingDepth(
  id: string,
  items: readonly { id: string; parentNotebookId?: string | null; parentSectionId?: string | null }[],
  kind: 'notebook' | 'section',
): number {
  const byId = new Map(items.map(item => [item.id, item]));
  const start = byId.get(id);
  if (!start) return 0;

  let depth = 0;
  const visited = new Set<string>([id]);
  let parentId = (kind === 'notebook' ? start.parentNotebookId : start.parentSectionId) ?? null;

  while (parentId && !visited.has(parentId)) {
    const parent = byId.get(parentId);
    if (!parent) break;
    visited.add(parentId);
    depth += 1;
    if (depth >= MAX_HIERARCHY_DEPTH) return MAX_HIERARCHY_DEPTH;
    parentId = (kind === 'notebook' ? parent.parentNotebookId : parent.parentSectionId) ?? null;
  }

  return depth;
}

/** Max depth of subtree rooted at `id` (0 = leaf). Used to verify targetDepth + 1 + subtreeHeight < MAX_HIERARCHY_DEPTH. */
export function getSubtreeHeight(
  id: string,
  items: readonly { id: string; parentNotebookId?: string | null; parentSectionId?: string | null }[],
  kind: 'notebook' | 'section',
): number {
  const childrenByParent = new Map<string, string[]>();
  for (const item of items) {
    const parentId = (kind === 'notebook' ? item.parentNotebookId : item.parentSectionId) ?? null;
    if (!parentId) continue;
    const list = childrenByParent.get(parentId);
    if (list) list.push(item.id);
    else childrenByParent.set(parentId, [item.id]);
  }

  let maxHeight = 0;
  const visited = new Set<string>([id]);
  const queue: Array<{ id: string; height: number }> = [{ id, height: 0 }];

  while (queue.length > 0) {
    const current = queue.shift()!;
    if (current.height > maxHeight) maxHeight = current.height;
    for (const childId of childrenByParent.get(current.id) ?? []) {
      if (visited.has(childId)) continue;
      visited.add(childId);
      queue.push({ id: childId, height: current.height + 1 });
    }
  }

  return maxHeight;
}

/**
 * Collapses long breadcrumb chains cleanly for narrow viewports:
 * When segments.length <= maxVisible (default 4), collapsed is empty.
 * Otherwise keeps first 1 leading + last (maxVisible - 1) trailing, placing middle items in `collapsed`.
 */
export function collapseBreadcrumbSegments(
  segments: readonly BreadcrumbSegment[],
  maxVisible = 4,
): CollapsedBreadcrumbView {
  const limit = Math.max(2, maxVisible);
  if (segments.length <= limit) {
    return {
      leading: [...segments],
      collapsed: [],
      trailing: [],
    };
  }
  const trailingCount = limit - 1;
  return {
    leading: segments.slice(0, 1),
    collapsed: segments.slice(1, segments.length - trailingCount),
    trailing: segments.slice(segments.length - trailingCount),
  };
}

/**
 * Resolve the ancestor breadcrumb chain for a native Word Doc (`/app/docs/:docId`)
 * or Slide Deck (`/app/slides/:deckId`), supporting both section-attached and standalone items.
 */
export function resolveOfficeBreadcrumbs(input: {
  id: string;
  title: string;
  type: 'document' | 'presentation';
  notebookId?: string | null;
  sectionId?: string | null;
  notebooks: readonly Notebook[];
  sections: readonly NotebookSection[];
}): BreadcrumbSegment[] {
  const segments: BreadcrumbSegment[] = [];
  const section = input.sectionId ? input.sections.find(s => s.id === input.sectionId && !s.deletedAt) : undefined;
  const effectiveNotebookId = section?.notebookId ?? input.notebookId ?? null;
  if (effectiveNotebookId) {
    for (const nb of getNotebookAncestorChain(effectiveNotebookId, input.notebooks)) {
      segments.push({ id: nb.id, name: nb.name, type: 'notebook' });
    }
  }
  if (section) {
    for (const sec of getSectionAncestorChain(section.id, input.sections)) {
      segments.push({ id: sec.id, name: sec.name, type: 'section' });
    }
  }
  segments.push({ id: input.id, name: input.title, type: input.type });
  return segments;
}
