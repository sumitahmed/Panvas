/** Transient input data only; the persisted StrokePoint schema is unchanged. */
export interface InkSample {
  pointerId: number;
  pointerType: string;
  clientX: number;
  clientY: number;
  pressure: number;
  timeStamp: number;
  source: string;
}

export type InkDispatch = Pick<PointerEvent, 'pointerId' | 'pointerType' | 'clientX' | 'clientY' | 'pressure' | 'timeStamp' | 'type'> & {
  getCoalescedEvents?: () => InkDispatch[];
};

/** Merge both transports by sample identity, retaining late unique history in order. */
export class InkSamples {
  readonly samples: InkSample[] = [];
  private seen = new Set<string>();
  readonly pointerId: number;
  readonly pointerType: string;
  readonly startedAt: number;

  constructor(down: InkDispatch) {
    this.pointerId = down.pointerId;
    this.pointerType = down.pointerType;
    this.startedAt = down.timeStamp;
  }

  owns(event: Pick<InkSample, 'pointerId' | 'pointerType'>): boolean {
    return event.pointerId === this.pointerId && event.pointerType === this.pointerType;
  }

  consume(event: InkDispatch) {
    const result = { added: 0, rebuild: false, coalesced: 0, duplicates: 0, stationaryUp: 0, rejectedOwner: 0, invalid: 0, insertedAt: Infinity, raw: [] as InkSample[] };
    if (!this.owns(event)) { result.rejectedOwner++; return result; }
    const history = event.getCoalescedEvents?.() ?? [];
    const historyLen = history.length;
    result.coalesced = historyLen;

    // Fast path: check if coalesced history + event are strictly increasing in timestamp order
    // and strictly newer than the last accepted sample. Avoids array copy + sort + allocations.
    let lastTs = this.samples.length > 0 ? this.samples[this.samples.length - 1].timeStamp : -Infinity;
    let isStrictlyMonotonic = true;
    for (let i = 0; i < historyLen; i += 1) {
      const ts = history[i].timeStamp;
      if (!(ts > lastTs)) {
        isStrictlyMonotonic = false;
        break;
      }
      lastTs = ts;
    }
    if (isStrictlyMonotonic && !(event.timeStamp > lastTs)) {
      isStrictlyMonotonic = false;
    }

    const totalCandidates = historyLen + 1;
    let sortedCandidates: InkDispatch[] | null = null;
    if (!isStrictlyMonotonic) {
      sortedCandidates = new Array<InkDispatch>(totalCandidates);
      for (let i = 0; i < historyLen; i += 1) sortedCandidates[i] = history[i];
      sortedCandidates[historyLen] = event;
      sortedCandidates.sort((a, b) => a.timeStamp - b.timeStamp);
    }

    for (let i = 0; i < totalCandidates; i += 1) {
      const src = sortedCandidates
        ? sortedCandidates[i]
        : (i < historyLen ? history[i] : event);
      const sample: InkSample = {
        pointerId: src.pointerId,
        pointerType: src.pointerType,
        clientX: src.clientX,
        clientY: src.clientY,
        pressure: src.pressure,
        timeStamp: src.timeStamp,
        source: event.type,
      };
      result.raw.push(sample);
      if (!this.owns(sample)) { result.rejectedOwner++; continue; }
      if (!Number.isFinite(sample.clientX)
        || !Number.isFinite(sample.clientY)
        || !Number.isFinite(sample.pressure)
        || !Number.isFinite(sample.timeStamp)
        || sample.timeStamp < this.startedAt) { result.invalid++; continue; }
      const last = this.samples[this.samples.length - 1];
      if (!isStrictlyMonotonic) {
        const key = `${sample.timeStamp}/${sample.clientX}/${sample.clientY}/${sample.pressure}`;
        if (this.seen.has(key)) { result.duplicates++; continue; }
        if (event.type === 'pointerup' && sample.timeStamp === event.timeStamp
          && last && last.clientX === sample.clientX && last.clientY === sample.clientY) {
          result.stationaryUp++; continue;
        }
        this.seen.add(key);
      } else {
        if (event.type === 'pointerup' && sample.timeStamp === event.timeStamp
          && last && last.clientX === sample.clientX && last.clientY === sample.clientY) {
          result.stationaryUp++; continue;
        }
        this.seen.add(`${sample.timeStamp}/${sample.clientX}/${sample.clientY}/${sample.pressure}`);
      }
      if (!last || sample.timeStamp >= last.timeStamp) this.samples.push(sample);
      else {
        let low = 0, high = this.samples.length;
        while (low < high) {
          const mid = (low + high) >>> 1;
          if (this.samples[mid].timeStamp <= sample.timeStamp) low = mid + 1;
          else high = mid;
        }
        this.samples.splice(low, 0, sample);
        result.rebuild = true;
        result.insertedAt = Math.min(result.insertedAt, low);
      }
      result.added++;
    }
    return result;
  }
}
