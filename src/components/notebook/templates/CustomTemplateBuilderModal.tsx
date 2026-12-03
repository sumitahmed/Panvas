import React, { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import type { CustomPageTemplateRecord } from '@/types/notebook';
import { createEmptyDrawingData } from '../engine/drawingTypes';
import { saveCustomTemplate, toCustomTemplateId, type CustomTemplateInput } from '@/services/templates/customTemplateService';
import { TemplatePreview } from './TemplatePreview';
import '../../../styles/bookshelf.css';

interface CustomTemplateBuilderModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialRecord?: CustomPageTemplateRecord | null;
  onSaved?: (record: CustomPageTemplateRecord, templateId: `custom:${string}`) => void;
}

const PATTERNS = 'blank,ruled,grid,dotted,columns'.split(',') as CustomPageTemplateRecord['basePattern'][];
const MARGINS = 'No Margin,Narrow,Normal,Wide'.split(',') as CustomPageTemplateRecord['margins'][];
const PAPERS = '#ffffff #F5F5F0 #FFF9C4 #E3F2FD #E8F5E9 #232323'.split(' ');
const LINES = '#cbd5e1 #64748b #93c5fd #86efac #fda4af #c4b5fd'.split(' ');
const INIT: CustomTemplateInput = {
  name: 'Studio Ruled', basePattern: 'ruled', lineSpacing: 28, columns: 2, margins: 'Normal',
  paperColor: '#ffffff', ruleLineColor: '#cbd5e1', showHeaderBand: true, headerLeftPlaceholder: 'TITLE', headerRightPlaceholder: 'DATE',
};

export const CustomTemplateBuilderModal: React.FC<CustomTemplateBuilderModalProps> = ({ isOpen, onClose, initialRecord, onSaved }) => {
  const [draft, setDraft] = useState<CustomTemplateInput>(INIT);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const patch = (next: Partial<CustomTemplateInput>) => setDraft(d => ({ ...d, ...next }));

  useEffect(() => {
    if (!isOpen) return;
    setDraft({ ...INIT, ...initialRecord });
    setError(null);
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [initialRecord, isOpen, onClose]);

  if (!isOpen) return null;

  const previewRecord: CustomPageTemplateRecord = {
    id: initialRecord?.id ?? 'preview', createdAt: initialRecord?.createdAt ?? 0, updatedAt: 0,
    ...draft, name: draft.name.trim() || 'Custom Template',
  };
  const customId = toCustomTemplateId(previewRecord.id);

  const handleSave = async (event: React.FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const saved = await saveCustomTemplate({ ...draft, ...(initialRecord?.id ? { id: initialRecord.id, createdAt: initialRecord.createdAt } : {}) });
      onSaved?.(saved, toCustomTemplateId(saved.id));
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Save failed.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="panvas-layer-modal panvas-modal-wrap" role="presentation">
      <button type="button" className="panvas-dialog-backdrop absolute inset-0" onClick={onClose} aria-label="Close" />
      <form role="dialog" aria-modal="true" aria-labelledby="custom-template-builder-title" onSubmit={e => void handleSave(e)} className="panvas-dialog panvas-cb-dialog">
        <div className="panvas-modal-hdr">
          <h2 id="custom-template-builder-title" className="text-sm font-semibold text-panvas-text-primary">{initialRecord ? 'Edit Custom Template' : 'Create Custom Template'}</h2>
          <button type="button" onClick={onClose} className="panvas-modal-close focus-ring" aria-label="Close"><X size={15} /></button>
        </div>

        <div className="panvas-cb-body">
          <div className="panvas-cb-col1">
            <div className="panvas-cb-preview" style={{ backgroundColor: draft.paperColor }}>
              <TemplatePreview template={customId} properties={{ ...createEmptyDrawingData().properties, paperColor: draft.paperColor, ruleLineColor: draft.ruleLineColor, margins: draft.margins, template: customId }} backgroundColor={draft.paperColor} customTemplate={previewRecord} />
            </div>
            <span className="panvas-cb-name">{previewRecord.name}</span>
          </div>

          <div className="space-y-3.5 text-xs">
            <label className="block"><span className="panvas-cb-lbl">Name</span>
              <input value={draft.name} onChange={e => patch({ name: e.target.value })} maxLength={80} required className="panvas-cb-input focus-ring" />
            </label>

            <div><span className="panvas-cb-lbl">Pattern</span>
              <div className="panvas-cb-chips">
                {PATTERNS.map(id => (
                  <button key={id} type="button" aria-pressed={draft.basePattern === id} onClick={() => patch({ basePattern: id })} className={`panvas-tpl-chip capitalize focus-ring ${draft.basePattern === id ? 'panvas-tpl-chip--active' : ''}`}>{id}</button>
                ))}
              </div>
            </div>

            {draft.basePattern !== 'blank' && (
              <label className="block">
                <span className="panvas-cb-sp"><span>Spacing</span><span className="panvas-cb-px">{draft.lineSpacing}px</span></span>
                <input type="range" min={14} max={48} value={draft.lineSpacing} onChange={e => patch({ lineSpacing: Number(e.target.value) })} className="panvas-cb-rng" />
              </label>
            )}

            {draft.basePattern === 'columns' && (
              <div className="flex gap-1.5">
                {([1, 2, 3] as const).map(col => (
                  <button key={col} type="button" aria-pressed={draft.columns === col} onClick={() => patch({ columns: col })} className={`panvas-tpl-chip flex-1 focus-ring ${draft.columns === col ? 'panvas-tpl-chip--active' : ''}`}>{col} Col</button>
                ))}
              </div>
            )}

            <div className="panvas-cb-row2">
              <label className="block"><span className="panvas-cb-lbl">Margins</span>
                <select value={draft.margins} onChange={e => patch({ margins: e.target.value as CustomPageTemplateRecord['margins'] })} className="panvas-cb-input focus-ring">
                  {MARGINS.map(m => <option key={m} value={m}>{m}</option>)}
                </select>
              </label>
              <label className="panvas-cb-chk">
                <input type="checkbox" checked={draft.showHeaderBand} onChange={e => patch({ showHeaderBand: e.target.checked })} />
                <span className="font-medium text-panvas-text-primary">Header band</span>
              </label>
            </div>

            {draft.showHeaderBand && (
              <div className="panvas-cb-row2">
                {([['headerLeftPlaceholder', 'Left label'], ['headerRightPlaceholder', 'Right label']] as const).map(([k, ph]) => (
                  <input key={k} value={draft[k] ?? ''} onChange={e => patch({ [k]: e.target.value })} placeholder={ph} aria-label={ph} maxLength={60} className="panvas-cb-input focus-ring" />
                ))}
              </div>
            )}

            <div className="panvas-cb-row2">
              {([['Paper', PAPERS, draft.paperColor, 'paperColor'], ['Line', LINES, draft.ruleLineColor, 'ruleLineColor']] as const).map(([lbl, presets, cur, key]) => (
                <div key={key}><span className="panvas-cb-lbl">{lbl}</span>
                  <div className="panvas-cb-chips items-center">
                    {presets.map(hex => <button key={hex} type="button" onClick={() => patch({ [key]: hex })} aria-label={`${lbl} ${hex}`} className={`panvas-cb-swatch ${cur.toLowerCase() === hex.toLowerCase() ? 'panvas-cb-swatch--on' : ''}`} style={{ backgroundColor: hex }} />)}
                    <input type="color" value={cur} onChange={e => patch({ [key]: e.target.value })} aria-label={`Custom ${lbl}`} className="panvas-cb-color" />
                  </div>
                </div>
              ))}
            </div>

            {error && <p role="alert" className="panvas-err-txt">{error}</p>}
          </div>
        </div>

        <div className="panvas-modal-ftr justify-end">
          <button type="button" onClick={onClose} className="panvas-cd-cancel focus-ring">Cancel</button>
          <button type="submit" disabled={saving || !draft.name.trim()} className="panvas-cd-submit focus-ring">{saving ? 'Saving…' : 'Save Template'}</button>
        </div>
      </form>
    </div>
  );
};
