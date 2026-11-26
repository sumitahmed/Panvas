import React, { Suspense, lazy, useEffect, useState } from 'react';
import { X, Check, LayoutGrid, CheckCheck, Plus, Copy, Pencil, Trash2 } from 'lucide-react';
import type { CustomPageTemplateRecord } from '@/types/notebook';
import type { PageTemplate, PageProperties } from '../engine/drawingTypes';
import { TEMPLATE_REGISTRY, TEMPLATE_CATEGORIES, getTemplateDefinition, type TemplateDefinition } from './TemplateRegistry.tsx';
import { TemplatePreview } from './TemplatePreview';
import { resolveNotebookLineColor, resolveNotebookPaperColor } from '@/lib/pageProperties';
import '../../../styles/bookshelf.css';
import {
  deleteCustomTemplate, duplicateCustomTemplate, extractCustomTemplateId,
  isCustomTemplateId, renameCustomTemplate, toCustomTemplateId, useCustomTemplates,
} from '@/services/templates/customTemplateService';

const CustomTemplateBuilderModal = lazy(() =>
  import('./CustomTemplateBuilderModal').then(m => ({ default: m.CustomTemplateBuilderModal })),
);

interface TemplateGalleryModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentTemplate: PageTemplate;
  properties: PageProperties;
  onSelectTemplate: (template: PageTemplate) => void;
  onApplyToAllPages: (template: PageTemplate) => void;
}

export const TemplateGalleryModal: React.FC<TemplateGalleryModalProps> = ({
  isOpen, onClose, currentTemplate, properties, onSelectTemplate, onApplyToAllPages,
}) => {
  const customTemplates = useCustomTemplates();
  const [selectedCategory, setSelectedCategory] = useState('All');
  const [selectedTemplate, setSelectedTemplate] = useState<PageTemplate>(currentTemplate);
  const [applyToAll, setApplyToAll] = useState(false);
  const [builderState, setBuilderState] = useState<{ open: boolean; editing: CustomPageTemplateRecord | null }>({ open: false, editing: null });

  useEffect(() => {
    if (!isOpen) return;
    setSelectedTemplate(currentTemplate);
    setApplyToAll(false);
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !builderState.open) onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [builderState.open, currentTemplate, isOpen, onClose]);

  if (!isOpen) return null;

  const categories = [
    { id: 'All', title: 'All Templates' },
    { id: 'Custom', title: `My Templates (${customTemplates.length})` },
    ...TEMPLATE_CATEGORIES.map(c => ({ id: c.id, title: c.title })),
  ];
  const builtins = Object.values(TEMPLATE_REGISTRY);
  const filteredBuiltins = selectedCategory === 'All' ? builtins : selectedCategory === 'Custom' ? [] : builtins.filter(t => t.category === selectedCategory);
  const showCustom = selectedCategory === 'All' || selectedCategory === 'Custom';
  const previewBg = resolveNotebookPaperColor(properties.paperColor);
  const previewLine = resolveNotebookLineColor(properties.ruleLineColor);

  const renderCardBody = (def: TemplateDefinition, bg: string, props: PageProperties, record?: CustomPageTemplateRecord) => {
    const isSel = selectedTemplate === def.id;
    return (
      <>
        <div className="panvas-tg-thumb" style={{ backgroundColor: bg }}>
          <TemplatePreview template={def.id} properties={props} backgroundColor={bg} customTemplate={record} />
          {isSel && <div className="panvas-tg-check"><Check size={12} strokeWidth={3} /></div>}
        </div>
        <div className="mt-2 min-w-0">
          <div className="panvas-tg-title">{def.name}{!record && currentTemplate === def.id && <span className="ml-1 text-2xs text-panvas-accent-blue">Current</span>}</div>
          <div className="panvas-tg-desc line-clamp-2">{def.description}</div>
        </div>
      </>
    );
  };

  return (
    <div className="panvas-layer-modal panvas-modal-wrap">
      <div className="panvas-dialog-backdrop absolute inset-0" onClick={onClose} />
      <div role="dialog" aria-modal="true" aria-labelledby="template-gallery-title" className="panvas-dialog panvas-tg-dialog max-w-4xl">
        <div className="panvas-modal-hdr">
          <div className="flex items-center gap-2.5">
            <div className="panvas-tg-hdr-ic"><LayoutGrid size={15} /></div>
            <h2 id="template-gallery-title" className="text-sm font-semibold text-panvas-text-primary">Note Style & Templates</h2>
          </div>
          <div className="flex items-center gap-2">
            <button type="button" onClick={() => setBuilderState({ open: true, editing: null })} className="panvas-control panvas-tg-add focus-ring"><Plus size={13} /> Create Custom Template</button>
            <button type="button" onClick={onClose} className="panvas-modal-close focus-ring" aria-label="Close dialog"><X size={15} /></button>
          </div>
        </div>

        <div className="panvas-tg-tabs">
          {categories.map(cat => (
            <button key={cat.id} type="button" aria-pressed={selectedCategory === cat.id} onClick={() => setSelectedCategory(cat.id)} className={`panvas-tg-tab focus-ring ${selectedCategory === cat.id ? 'panvas-tg-tab--active' : ''}`}>{cat.title}</button>
          ))}
        </div>

        <div className="panvas-tg-body space-y-5">
          {showCustom && (
            <div>
              <div className="panvas-tg-sec-hdr">
                <h3 className="text-xs font-semibold text-panvas-text-primary">My Templates</h3>
                <button type="button" onClick={() => setBuilderState({ open: true, editing: null })} className="panvas-tg-new focus-ring">+ New Custom Template</button>
              </div>
              {customTemplates.length > 0 ? (
                <div className="panvas-tg-grid lg:grid-cols-4">
                  {customTemplates.map(record => {
                    const def = getTemplateDefinition(toCustomTemplateId(record.id), record);
                    const isSel = selectedTemplate === def.id;
                    return (
                      <div key={def.id} className={`group panvas-tpl-card ${isSel ? 'panvas-tpl-card--selected' : ''}`}>
                        <button type="button" onClick={() => setSelectedTemplate(def.id)} aria-pressed={isSel} className="text-left focus-ring rounded-lg">
                          {renderCardBody(def, record.paperColor, { ...properties, paperColor: record.paperColor, ruleLineColor: record.ruleLineColor, margins: record.margins }, record)}
                        </button>
                        <div className="panvas-tg-acts">
                          <button type="button" onClick={() => setBuilderState({ open: true, editing: record })} aria-label={`Edit ${record.name}`} className="panvas-tg-act focus-ring"><Pencil size={11} /></button>
                          <button type="button" onClick={async () => { const n = window.prompt('Rename template:', record.name); if (n?.trim() && n.trim() !== record.name) await renameCustomTemplate(record.id, n.trim()); }} aria-label={`Rename ${record.name}`} className="panvas-tg-act px-1.5 text-[10px] focus-ring">Rename</button>
                          <button type="button" onClick={() => void duplicateCustomTemplate(record.id)} aria-label={`Duplicate ${record.name}`} className="panvas-tg-act focus-ring"><Copy size={11} /></button>
                          <button type="button" onClick={async () => { await deleteCustomTemplate(record.id); if (isCustomTemplateId(selectedTemplate) && extractCustomTemplateId(selectedTemplate) === record.id) setSelectedTemplate('Blank'); }} aria-label={`Delete ${record.name}`} className="panvas-tg-act panvas-tg-del focus-ring"><Trash2 size={11} /></button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : selectedCategory === 'Custom' ? <div className="panvas-tg-empty">No custom templates yet.</div> : null}
            </div>
          )}

          {filteredBuiltins.length > 0 && (
            <div className="panvas-tg-grid lg:grid-cols-4">
              {filteredBuiltins.map(tpl => (
                <button type="button" key={tpl.id} onClick={() => setSelectedTemplate(tpl.id)} aria-pressed={selectedTemplate === tpl.id} className={`group panvas-tpl-card focus-ring ${selectedTemplate === tpl.id ? 'panvas-tpl-card--selected' : ''}`}>
                  {renderCardBody(tpl, previewBg, { ...properties, ruleLineColor: previewLine })}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="panvas-modal-ftr flex-col sm:flex-row sm:items-center">
          <label className="panvas-tg-all">
            <input type="checkbox" checked={applyToAll} onChange={e => setApplyToAll(e.target.checked)} className="cursor-pointer" />
            <span className="flex items-center gap-1 font-medium"><CheckCheck size={14} className={applyToAll ? 'text-panvas-accent-blue' : 'text-panvas-text-tertiary'} />All note pages in this notebook (PDF pages excluded)</span>
          </label>
          <div className="flex items-center gap-2 justify-end">
            <button type="button" onClick={onClose} className="panvas-cd-cancel focus-ring">Cancel</button>
            <button type="button" onClick={() => { if (applyToAll) onApplyToAllPages(selectedTemplate); else onSelectTemplate(selectedTemplate); onClose(); }} className="panvas-cd-submit focus-ring">
              {applyToAll ? 'Apply to all note pages' : 'Apply to current page'}
            </button>
          </div>
        </div>
      </div>

      {builderState.open && (
        <Suspense fallback={null}>
          <CustomTemplateBuilderModal isOpen={builderState.open} initialRecord={builderState.editing} onClose={() => setBuilderState({ open: false, editing: null })} onSaved={(_r, tid) => setSelectedTemplate(tid)} />
        </Suspense>
      )}
    </div>
  );
};
