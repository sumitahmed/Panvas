// Only detached, revision-owned snapshots opt in. Ordinary mutable repository
// callers are always encoded afresh. Weak keys do not retain old page scenes,
// and the small WeakRef ring caps retained JSON strings to avoid heap bloat.
interface WeakRefLike<T extends object> {
  deref(): T | undefined;
}
type WeakRefCtor = new <T extends object>(target: T) => WeakRefLike<T>;

const MAX_CACHED_SNAPSHOT_STRINGS = 4;
const encodedSnapshots = new WeakMap<object, string>();
const recentSnapshotRefs: Array<WeakRefLike<object>> = [];

function createWeakRef(target: object): WeakRefLike<object> | null {
  const Ctor = (globalThis as { WeakRef?: WeakRefCtor }).WeakRef;
  return typeof Ctor === 'function' ? new Ctor(target) : null;
}

export function rememberDrawingSnapshotJson(snapshot: object, json: string): void {
  encodedSnapshots.set(snapshot, json);
  const ref = createWeakRef(snapshot);
  if (ref) {
    for (let i = recentSnapshotRefs.length - 1; i >= 0; i -= 1) {
      const target = recentSnapshotRefs[i].deref();
      if (!target || target === snapshot) recentSnapshotRefs.splice(i, 1);
    }
    recentSnapshotRefs.push(ref);
    while (recentSnapshotRefs.length > MAX_CACHED_SNAPSHOT_STRINGS) {
      const evicted = recentSnapshotRefs.shift()?.deref();
      if (evicted) encodedSnapshots.delete(evicted);
    }
  }
}

export function drawingSnapshotJson(data: unknown): string {
  return data !== null && typeof data === 'object'
    ? encodedSnapshots.get(data) ?? JSON.stringify(data)
    : JSON.stringify(data);
}
