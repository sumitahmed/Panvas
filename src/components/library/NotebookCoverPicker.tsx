import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Check, ImagePlus, Lock } from 'lucide-react';
import type { NotebookCover, NotebookCoverCategory } from '@/types/notebook';
import { loadPanvasAiExtension, usePanvasAiState } from '@/ai/loader';
import { getProAccountExtension } from '@/lib/proExtensionRegistry';
import {
  DEFAULT_NOTEBOOK_COVER,
  getAllNotebookCoverCategories,
  getAllNotebookCoverTemplates,
  getCoverRegistryRevision,
  getNotebookCoverTemplate,
  getNotebookSpineStyle,
  subscribeCoverRegistry,
  type NotebookCoverTemplate,
} from './notebookCovers';
import { NotebookCoverThumbnail } from './NotebookCoverThumbnail';

interface NotebookCoverPickerProps {
  value: NotebookCover;
  onChange: (cover: NotebookCover) => void;
  title?: string;
}

export function NotebookCoverPicker({ value, onChange, title = 'Notebook cover' }: NotebookCoverPickerProps) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [lockedPreview, setLockedPreview] = useState<NotebookCoverTemplate | null>(null);
  const rev = useSyncExternalStore(subscribeCoverRegistry, getCoverRegistryRevision, getCoverRegistryRevision);
  const { ext, snapshot } = usePanvasAiState();
  const hasPro = snapshot.entitlement !== 'locked';

  useEffect(() => {
    if (import.meta.env.VITE_ENABLE_PANVAS_AI === 'true') void loadPanvasAiExtension();
  }, []);

  const categories = useMemo(() => getAllNotebookCoverCategories(), [rev]);
  const templates = useMemo(() => getAllNotebookCoverTemplates(), [rev]);
  const [cat, setCat] = useState<NotebookCoverCategory>(() =>
    value.kind === 'template' ? getNotebookCoverTemplate(value.id).category : 'classic',
  );

  useEffect(() => {
    if (!categories.some(c => c.id === cat)) setCat('classic');
  }, [cat, categories]);

  const label = title.trim() || 'Notebook';
  const preview: NotebookCover = lockedPreview ? { kind: 'template', id: lockedPreview.id } : value;
  const activeTpl = preview.kind === 'template' ? getNotebookCoverTemplate(preview.id) : null;
  const spine = getNotebookSpineStyle(preview);
  const visible = useMemo(() => templates.filter(i => i.category === cat), [templates, cat]);

  const handleImage = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) { setError('Choose a PNG, JPEG, WebP, or GIF image.'); return; }
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = typeof reader.result === 'string' ? reader.result : '';
      if (!dataUrl || dataUrl.length > 4_800_000) { setError('Cover image must be under 3.5 MB.'); return; }
      setError(null); setLockedPreview(null);
      onChange({ kind: 'image', dataUrl, position: '50% 50%' });
    };
    reader.onerror = () => setError('Cover image could not be read.');
    reader.readAsDataURL(file);
  };

  const handlePick = (tpl: NotebookCoverTemplate) => {
    setError(null);
    if (tpl.isPro && !hasPro) { setLockedPreview(tpl); return; }
    setLockedPreview(null);
    onChange({ kind: 'template', id: tpl.id });
  };

  const handleUnlock = () => {
    const proAccount = getProAccountExtension();
    if (proAccount) {
      proAccount.openUpgradeModal({ feature: 'covers', contextLabel: lockedPreview?.name });
      return;
    }
    if (ext?.isAvailable) ext.open();
    else if (import.meta.env.VITE_ENABLE_PANVAS_AI === 'true') void loadPanvasAiExtension().then(m => { if (m.isAvailable) m.open(); });
  };

  return (
    <section aria-label={title} className="space-y-3">
      <div className="panvas-studio-hero">
        <div className="panvas-studio-hleft">
          <div className="panvas-studio-mock" aria-label={`${label} cover preview`}>
            <span className="panvas-studio-spine" style={{ background: spine.background, color: spine.ink }} aria-hidden="true">
              <span className="panvas-studio-spine-band" style={{ background: spine.bandBg }} />
              <span className="panvas-studio-spine-txt">{label}</span>
            </span>
            <div className="panvas-studio-front">
              <NotebookCoverThumbnail title={label} cover={preview} variant="full" />
            </div>
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <h3 className="panvas-studio-h3">Cover Studio</h3>
              {activeTpl?.isPro && <span className="panvas-studio-pro-pill">Pro</span>}
            </div>
            <p className="panvas-studio-sub">
              {preview.kind === 'image' ? 'Custom cover image active.' : `${activeTpl?.name ?? 'Classic'} · matching spine & grain`}
            </p>
            <div className="panvas-studio-acts">
              <button type="button" onClick={() => fileRef.current?.click()} className="panvas-control panvas-shelf-pill panvas-studio-cbtn focus-ring">
                <ImagePlus size={13} strokeWidth={1.75} /> Custom Image
              </button>
              {value.kind === 'image' && (
                <button type="button" onClick={() => { setLockedPreview(null); onChange(DEFAULT_NOTEBOOK_COVER); }} className="panvas-studio-reset focus-ring">
                  Use template
                </button>
              )}
              <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp,image/gif" onChange={handleImage} className="sr-only" aria-label="Choose custom notebook cover image" />
            </div>
          </div>
        </div>
      </div>

      {lockedPreview && !hasPro && (
        <div className="panvas-studio-unlock-bar" role="status">
          <div className="min-w-0 flex-1">
            <p className="panvas-studio-ut">{lockedPreview.name} is part of Panvas Pro</p>
            <p className="panvas-studio-ud">Unlock 52 generative ASCII, Bayer, Risograph, Cyber, and Subject covers.</p>
          </div>
          <button type="button" onClick={handleUnlock} className="panvas-action-button panvas-action-button--primary panvas-shelf-pill panvas-studio-ubtn focus-ring">
            Unlock Pro
          </button>
        </div>
      )}

      {categories.length > 1 && (
        <div className="panvas-studio-tabs" role="tablist" aria-label="Cover categories">
          {categories.map(c => (
            <button key={c.id} type="button" role="tab" aria-selected={cat === c.id} onClick={() => setCat(c.id)} className={`panvas-studio-tab focus-ring ${cat === c.id ? 'panvas-studio-tab--active' : 'hover:bg-panvas-bg-hover'}`}>
              <span>{c.label}</span>
              {c.isPro && !hasPro && <span className="panvas-studio-tab-pro" aria-label="Pro">Pro</span>}
            </button>
          ))}
        </div>
      )}

      <div className="panvas-studio-grid" role="group" aria-label="Cover templates">
        {visible.map(tpl => {
          const sel = value.kind === 'template' && value.id === tpl.id;
          const locked = Boolean(tpl.isPro && !hasPro);
          return (
            <button key={tpl.id} type="button" onClick={() => handlePick(tpl)} aria-pressed={sel} className={`panvas-studio-tile focus-ring ${sel ? 'panvas-studio-tile--selected' : 'hover:border-panvas-border-strong'}`} title={locked ? `${tpl.name} (Panvas Pro)` : `${tpl.name} cover`}>
              <div className="panvas-studio-tilebox">
                <NotebookCoverThumbnail title={tpl.name} cover={{ kind: 'template', id: tpl.id }} />
                {sel && <span className="panvas-studio-check"><Check size={10} strokeWidth={2.5} /></span>}
                {locked && <span className="panvas-studio-lock" aria-hidden="true"><Lock size={9} strokeWidth={2.2} /></span>}
              </div>
              <span className="panvas-studio-name">{tpl.name}</span>
            </button>
          );
        })}
      </div>

      {error && <p role="alert" className="panvas-err-txt">{error}</p>}
    </section>
  );
}
