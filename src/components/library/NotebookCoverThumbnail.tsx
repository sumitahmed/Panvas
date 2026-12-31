import React, { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { NotebookCover } from '@/types/notebook';
import { loadPanvasAiExtension } from '@/ai/loader';
import { getCachedCoverArtworkUrl, renderCoverArtworkAsync } from '@/lib/coverCanvasRenderer';
import {
  getCoverRegistryRevision,
  getNotebookCoverIdentity,
  getNotebookCoverStyle,
  getNotebookSpineStyle,
  getRegisteredCoverPacks,
  resolveNotebookCover,
  subscribeCoverRegistry,
} from './notebookCovers';

let proBooted = false;
function bootProCovers(): void {
  if (proBooted || import.meta.env.VITE_ENABLE_PANVAS_AI !== 'true') return;
  proBooted = true;
  if (!getRegisteredCoverPacks().length) void loadPanvasAiExtension();
}

export function NotebookCoverThumbnail({ title, cover, variant = 'shelf' }: {
  title: string; cover?: NotebookCover; variant?: 'shelf' | 'mini' | 'full';
}) {
  const rev = useSyncExternalStore(subscribeCoverRegistry, getCoverRegistryRevision, getCoverRegistryRevision);
  useEffect(bootProCovers, []);

  const resolved = useMemo(() => resolveNotebookCover(cover), [cover, rev]);
  const tpl = resolved.kind === 'template' ? resolved.template : null;
  const tplRev = tpl?.isPro ? rev : 0;
  const cachedArtUrl = tpl ? getCachedCoverArtworkUrl(tpl) : null;
  const [asyncArtUrl, setAsyncArtUrl] = useState<string | null>(cachedArtUrl);

  useEffect(() => {
    if (!tpl) {
      setAsyncArtUrl(null);
      return;
    }
    const hit = getCachedCoverArtworkUrl(tpl);
    if (hit) {
      setAsyncArtUrl(hit);
      return;
    }
    let cancelled = false;
    void renderCoverArtworkAsync(tpl).then((url) => {
      if (!cancelled) setAsyncArtUrl(url);
    });
    return () => { cancelled = true; };
  }, [tpl, tplRev]);

  const artUrl = cachedArtUrl ?? asyncArtUrl;
  const spineStyle = useMemo(
    () => getNotebookSpineStyle(cover),
    [cover, rev, cover?.kind === 'image' ? cover.spineColor : undefined],
  );

  if (variant === 'mini') {
    return (
      <span aria-hidden="true" data-cover-id={getNotebookCoverIdentity(cover)} data-spine-color={spineStyle.background} className="panvas-cover-mini" style={artUrl ? undefined : getNotebookCoverStyle(cover)}>
        {artUrl && <img src={artUrl} alt="" className="panvas-cover-art-img" draggable={false} />}
        <span className="panvas-cover-mini-spine" style={{ background: spineStyle.background }} />
        <span className="panvas-cover-mini-band" style={{ background: spineStyle.bandBg }} />
      </span>
    );
  }

  const full = variant === 'full';
  const top = tpl?.titlePlacement === 'top';

  return (
    <span
      aria-hidden="true"
      data-cover-id={getNotebookCoverIdentity(cover)}
      className={`panvas-cover-card ${full ? 'panvas-cover-card--full' : 'panvas-cover-card--shelf'} ${top ? 'panvas-cover-card--top' : ''}`}
      style={artUrl ? { background: tpl?.startColor } : getNotebookCoverStyle(cover)}
    >
      {artUrl && <img src={artUrl} alt="" className="panvas-cover-art-img" draggable={false} />}
      <span className={full ? 'panvas-cover-crease panvas-cover-crease--full' : 'panvas-cover-crease'} />
      {resolved.kind === 'image' && <span className="panvas-cover-img-scrim" />}
      <span
        className={`panvas-cover-plate ${full ? 'panvas-cover-plate--full' : ''} ${top ? 'panvas-cover-plate--top' : 'panvas-cover-plate--bottom'}`}
        style={tpl ? { backgroundColor: tpl.titlePlateBg, color: tpl.titlePlateText, borderColor: tpl.titleRuleColor } : undefined}
      >
        {full && tpl?.subtitleTag && <span className="panvas-cover-tag panvas-cover-tag--full" style={{ color: tpl.accent }}>{tpl.subtitleTag}</span>}
        <span className={`line-clamp-2 ${full ? 'panvas-cover-title panvas-cover-title--full' : 'panvas-cover-title'}`}>{title}</span>
      </span>
    </span>
  );
}
