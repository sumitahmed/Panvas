// ============================================
// Panvas — Notebook Tool Properties Panel
// ============================================

import React, { Suspense, lazy, useState, useRef, useEffect, useCallback } from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { ViewportManager } from './engine/ViewportManager';
import {
  type PageOrientationOption,
  type PageSizeOption,
  type PageMarginOption,
  useNotebookSettingsStore
} from '@/stores/notebookSettingsStore';
import type { PageProperties, PageTemplate } from './engine/drawingTypes';
import { Palette, CheckCheck, LayoutGrid, AlertCircle, X, ChevronDown, Plus } from 'lucide-react';
import { TEMPLATE_CATEGORIES, TEMPLATE_REGISTRY, getTemplateDefinition } from './templates/TemplateRegistry.tsx';
import { getCustomTemplateSync, isCustomTemplateId, toCustomTemplateId, useCustomTemplates } from '@/services/templates/customTemplateService';
import { useWorkspaceStore } from '@/stores/workspaceStore';

const TemplateGalleryModal = lazy(() =>
  import('./templates/TemplateGalleryModal').then((module) => ({ default: module.TemplateGalleryModal })),
);
const CustomTemplateBuilderModal = lazy(() =>
  import('./templates/CustomTemplateBuilderModal').then((module) => ({ default: module.CustomTemplateBuilderModal })),
);
import {
  DEFAULT_INSPECTOR_WIDTH,
  MAX_INSPECTOR_WIDTH,
  MIN_INSPECTOR_WIDTH,
  useUIStore,
} from '@/stores/uiStore';
import { PanelResizeHandle } from '@/components/ui/PanelResizeHandle';
import type { NotebookPropertyBatchSnapshot } from '@/types/notebook';
import { getExactSectionNotebookPages } from '@/lib/sectionScope';
import { WorkspaceViewInspector } from '@/components/workspace/WorkspaceViewControls';
import { NoteSpaceControl } from './NoteSpaceControl';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { OverlayManager } from '@/components/ui/OverlayManager';
import { NotebookWritingModeControl } from './NotebookWritingModeControl';
import '../../styles/bookshelf.css';

interface NotebookToolPropertiesPanelProps {
  viewportEngine: ViewportManager;
  zoom: number;
  properties: PageProperties;
  onUpdateProperties: (updates: Partial<PageProperties>) => void;
  onConvertText?: () => void;
  canConvertText?: boolean;
  onApplyPropertiesToAll: (updates: Partial<PageProperties>) => Promise<NotebookPropertyBatchSnapshot>;
  onRestorePropertiesBatch: (snapshot: NotebookPropertyBatchSnapshot) => Promise<void>;
  onApplyNoteSpaceToSection?: (noteSpace: { top: number; right: number; bottom: number; left: number }) => Promise<void> | void;
  /**
   * Optional: called when zoom buttons are clicked with a zoom factor (e.g. 0.9 or 1.1).
   * The caller anchors the zoom around the notebook viewport's own center
   * (container-relative), enabling anchor-based scroll correction.
   */
  onZoom?: (factor: number) => void;
}

function ZoomPercentReadout({ viewportEngine, fallbackZoom }: { viewportEngine: ViewportManager; fallbackZoom: number }) {
  const [scale, setScale] = useState(() => viewportEngine.getState().scale || fallbackZoom);
  useEffect(() => {
    setScale(viewportEngine.getState().scale || fallbackZoom);
    return viewportEngine.subscribe(state => {
      setScale(prev => (prev === state.scale ? prev : state.scale));
    });
  }, [viewportEngine, fallbackZoom]);
  return <span className="text-panvas-text-secondary">{Math.round(scale * 100)}%</span>;
}

const parseSwatches = (s: string) => s.split(',').map(p => { const [label, color] = p.split(':'); return { label, color }; });
const colorSwatches = parseSwatches('White:#ffffff,Cream:#F5F5F0,Yellow:#FFF9C4,Blue:#E3F2FD,Pink:#FCE4EC,Mint:#E8F5E9,Charcoal:#232323');
const lineColorSwatches = parseSwatches('Soft gray:#cbd5e1,Slate:#64748b,Blue:#93c5fd,Cyan:#67e8f9,Green:#86efac,Amber:#fcd34d,Rose:#fda4af,Violet:#c4b5fd');
const pageSizes = 'A3,A4,A5,Letter,Infinite'.split(',') as PageSizeOption[];
const marginsOptions = 'No Margin,Narrow,Normal,Wide'.split(',') as PageMarginOption[];
const Hdr = ({ label, global }: { label: string; global: boolean }) => (
  <div className="panvas-pp-hdr"><span className="font-medium text-panvas-text-primary">{label}</span>{global && <span className="panvas-pp-global">Global</span>}</div>
);

export const NotebookToolPropertiesPanel: React.FC<NotebookToolPropertiesPanelProps> = ({
  viewportEngine,
  zoom,
  properties,
  onUpdateProperties,
  onConvertText,
  canConvertText,
  onApplyPropertiesToAll,
  onRestorePropertiesBatch,
  onApplyNoteSpaceToSection,
  onZoom,
}) => {
  const { activeWorkspaceId, activeNotebookId, activeNotebookSectionId, activePageId, notebookPages } = useWorkspaceStore(useShallow(state => ({
    activeWorkspaceId: state.activeWorkspaceId,
    activeNotebookId: state.activeNotebookId,
    activeNotebookSectionId: state.activeNotebookSectionId,
    activePageId: state.activePageId,
    notebookPages: state.notebookPages,
  })));
  const { showToast, togglePropertiesPanel, inspectorWidth, setInspectorWidth } = useUIStore(useShallow(state => ({
    showToast: state.showToast,
    togglePropertiesPanel: state.togglePropertiesPanel,
    inspectorWidth: state.inspectorWidth,
    setInspectorWidth: state.setInspectorWidth,
  })));
  const asideRef = useRef<HTMLElement>(null);
  const handleInspectorResize = useCallback((nextWidth: number, commit: boolean) => {
    if (asideRef.current) {
      asideRef.current.style.width = `${nextWidth}px`;
    }
    if (commit) setInspectorWidth(nextWidth);
  }, [setInspectorWidth]);

  const customTemplates = useCustomTemplates();
  const [recentColors, setRecentColors] = useState<string[]>([]);
  const [isGalleryOpen, setIsGalleryOpen] = useState(false);
  const [isCustomBuilderOpen, setIsCustomBuilderOpen] = useState(false);
  const [isLineColorOpen, setIsLineColorOpen] = useState(false);
  const lineColorPanelRef = useRef<HTMLDivElement>(null);

  // User-controlled scope toggle: unchecked by default
  const [applyToAllPages, setApplyToAllPages] = useState<boolean>(false);
  const [lastBatch, setLastBatch] = useState<NotebookPropertyBatchSnapshot | null>(null);
  const [isApplying, setIsApplying] = useState(false);
  const [isScopeConfirmationOpen, setIsScopeConfirmationOpen] = useState(false);

  const handleUpdate = (updates: Partial<PageProperties>) => {
    if (applyToAllPages) {
      void executeBatchApply(updates);
    } else {
      onUpdateProperties(updates);
    }
  };

  const addRecentColor = (color: string) => {
    setRecentColors(prev => {
      const next = [color, ...prev.filter(c => c.toLowerCase() !== color.toLowerCase())].slice(0, 6);
      localStorage.setItem('panvas-recent-colors', JSON.stringify(next));
      return next;
    });
  };

  // Color selection
  const handleColorSelect = (color: string) => {
    handleUpdate({ paperColor: color });
  };

  // Template selection
  const handleTemplateSelect = (template: PageTemplate) => {
    handleUpdate({ template });
  };

  const withApplying = async (fn: () => Promise<void>, errMsg: string) => {
    try { setIsApplying(true); await fn(); }
    catch (err) { console.error(errMsg, err); showToast(errMsg, 'error'); }
    finally { setIsApplying(false); }
  };

  // Batch apply properties strictly to pages in the current section/sub-section ONLY.
  const executeBatchApply = (updates: Partial<PageProperties>) => {
    if (!activeWorkspaceId || !activeNotebookId) { showToast('No active notebook selected', 'error'); return; }
    const activePage = activePageId ? notebookPages.find(p => p.id === activePageId && !p.deletedAt) : undefined;
    const targetSectionId = activePage?.sectionId ?? activeNotebookSectionId ?? null;
    if (!targetSectionId) { showToast('No active section selected', 'error'); return; }
    const count = getExactSectionNotebookPages(notebookPages, targetSectionId).length;
    if (!count) { showToast('No eligible pages in this section', 'info'); return; }
    return withApplying(async () => {
      showToast(`Applying changes to ${count} pages in this section...`, 'info');
      setLastBatch(await onApplyPropertiesToAll(updates));
      showToast(`Updated ${count} ${count === 1 ? 'page' : 'pages'} in this section`, 'success');
    }, 'Failed to apply to pages in this section');
  };

  return (
    <>
      {/* The dim layer stays below the notebook's pinned floating header,
          while the properties sheet uses the next deliberate elevation. The
          toolbar and workspace controls stay clickable while the
          drawer is open on sub-xl windows. */}
      <button
        type="button"
        className="panvas-layer-scrim absolute inset-0 bg-black/20 xl:hidden max-[599px]:fixed"
        onClick={togglePropertiesPanel}
        aria-label="Close Page Properties"
      />
      <aside
        ref={asideRef}
        style={{ '--panvas-panel-width': `${inspectorWidth}px` } as React.CSSProperties}
        className="panvas-properties-panel panvas-layer-sheet panvas-pp-aside shadow-2xl max-[599px]:fixed max-[599px]:inset-x-0 max-[599px]:top-auto max-[599px]:bottom-0 max-[599px]:h-auto max-[599px]:max-h-[70vh] max-[599px]:w-full max-[599px]:rounded-t-2xl max-[599px]:border-l-0 max-[599px]:border-t"
      >
        <PanelResizeHandle
          side="left"
          width={inspectorWidth}
          minWidth={MIN_INSPECTOR_WIDTH}
          maxWidth={MAX_INSPECTOR_WIDTH}
          defaultWidth={DEFAULT_INSPECTOR_WIDTH}
          getMaxWidth={() => Math.max(MIN_INSPECTOR_WIDTH, Math.min(MAX_INSPECTOR_WIDTH, Math.floor(window.innerWidth * 0.42)))}
          ariaLabel="Resize page properties panel"
          testId="properties-resize-handle"
          onResize={handleInspectorResize}
          className="max-[599px]:hidden"
        />
        <div className="panvas-pp-top">
          <div className="panvas-pp-title">Page &amp; view</div>
          <button type="button" onClick={togglePropertiesPanel} className="panvas-pp-close hover:bg-panvas-bg-hover hover:text-panvas-text-primary active:scale-[0.97] focus-ring" aria-label="Close Page Properties" title="Close Page Properties"><X size={15} /></button>
        </div>

        <div className="panvas-pp-sec"><WorkspaceViewInspector /></div>
        <div className="panvas-pp-body">
          {/* Zoom */}
          <div>
            <div className="panvas-pp-hdr">
              <span className="font-medium text-panvas-text-primary">Zoom</span>
              <ZoomPercentReadout viewportEngine={viewportEngine} fallbackZoom={zoom} />
            </div>
            <div className="panvas-pp-row2">
              <button onClick={() => onZoom ? onZoom(0.9) : viewportEngine.zoomBy(0.9, window.innerWidth / 2, window.innerHeight / 2)} className="panvas-prop-btn focus-ring">Out</button>
              <button onClick={() => onZoom ? onZoom(1 / (viewportEngine.getState().scale || 1)) : viewportEngine.reset()} className="panvas-prop-btn focus-ring">100%</button>
              <button onClick={() => onZoom ? onZoom(1.1) : viewportEngine.zoomBy(1.1, window.innerWidth / 2, window.innerHeight / 2)} className="panvas-prop-btn focus-ring">In</button>
            </div>
          </div>

          {/* Scope Control Toggle */}
          <div className="panvas-pp-scope">
            <span className="font-medium text-panvas-text-primary text-[11px] ml-1">Apply to all pages in this section</span>
            <button
              type="button"
              role="switch"
              aria-label="Apply to all pages in this section"
              aria-checked={applyToAllPages}
              onClick={() => {
                if (applyToAllPages) {
                  setApplyToAllPages(false);
                  showToast('Page properties will now apply to this page only', 'info');
                  return;
                }
                setIsScopeConfirmationOpen(true);
              }}
              disabled={isApplying}
              className={`panvas-pp-toggle focus-ring ${applyToAllPages ? 'bg-panvas-text-primary' : 'bg-[#e0e0e0] dark:bg-[#444]'}`}
            >
              <span className="panvas-pp-knob shadow" style={{ transform: applyToAllPages ? 'translateX(18px)' : 'translateX(2px)' }} />
            </button>
          </div>
          {lastBatch && (
            <button
              type="button"
              className="panvas-prop-btn w-full focus-ring"
              onClick={() => void withApplying(async () => { await onRestorePropertiesBatch(lastBatch); setLastBatch(null); showToast('Restored previous properties', 'success'); }, 'Failed to restore page properties')}
              disabled={isApplying}
            >
              Undo last Apply to all
            </button>
          )}

          <div>
            <Hdr label="Paper Color" global={applyToAllPages} />
            <div className="panvas-pp-swatches">
              {colorSwatches.map(item => (
                <button key={item.color} onClick={() => handleColorSelect(item.color)} className={`panvas-color-swatch panvas-pp-swatch focus-ring ${properties.paperColor.toLowerCase() === item.color.toLowerCase() ? 'panvas-pp-swatch--active' : ''}`} style={{ backgroundColor: item.color }} title={item.label} aria-label={`Select paper color ${item.label}`} />
              ))}
              <label className="panvas-pp-swatch panvas-pp-pick focus-ring" title="Custom color picker">
                <Palette size={14} className="text-panvas-text-secondary" />
                <input type="color" value={properties.paperColor} onChange={e => handleColorSelect(e.target.value)} onBlur={e => addRecentColor(e.target.value)} className="panvas-pp-cfile" />
              </label>
            </div>

            {recentColors.length > 0 && (
              <div className="panvas-pp-row2 flex-wrap pt-0.5">
                {recentColors.map(color => (
                  <button key={`recent-${color}`} onClick={() => handleColorSelect(color)} className={`panvas-color-swatch panvas-pp-swatch focus-ring ${properties.paperColor.toLowerCase() === color.toLowerCase() ? 'panvas-pp-swatch--active' : ''}`} style={{ backgroundColor: color }} title={color} />
                ))}
              </div>
            )}
          </div>

          {/* Background Format */}
          <div>
            <Hdr label="Background Format" global={applyToAllPages} />

            <div className="panvas-pp-tplrow">
              <select
                value={properties.template}
                onChange={(e) => handleTemplateSelect(e.target.value as PageTemplate)}
                className="panvas-prop-select flex-1 min-w-0 focus-ring"
              >
                {customTemplates.length > 0 && (
                  <optgroup label="My Templates">
                    {customTemplates.map(ct => (
                      <option key={ct.id} value={toCustomTemplateId(ct.id)}>{ct.name}</option>
                    ))}
                  </optgroup>
                )}
                {TEMPLATE_CATEGORIES.map(cat => (
                  <optgroup key={cat.id} label={cat.title}>
                    {cat.templates.map(t => (
                      <option key={t} value={t}>{TEMPLATE_REGISTRY[t]?.name || t}</option>
                    ))}
                  </optgroup>
                ))}
              </select>

              <button type="button" onClick={() => setIsCustomBuilderOpen(true)} className="panvas-prop-icon-btn focus-ring" title="Create custom template" aria-label="Create custom template">
                <Plus size={14} />
              </button>

              <button type="button" onClick={() => setIsGalleryOpen(true)} className="panvas-prop-icon-btn focus-ring" title="Browse template gallery preview" aria-label="Browse template gallery">
                <LayoutGrid size={14} />
              </button>
            </div>

            {getTemplateDefinition(properties.template, isCustomTemplateId(properties.template) ? getCustomTemplateSync(properties.template) : undefined).supportsLineColor && (() => {
              const selectedLineColor = /^#[0-9a-f]{6}$/i.test(properties.ruleLineColor || '')
                ? properties.ruleLineColor!
                : '#e0e0e0';
              return <div ref={lineColorPanelRef} className="relative pt-1">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] text-panvas-text-secondary">Line color</span>
                  <div className="flex items-center gap-1.5">
                    {applyToAllPages && <span className="panvas-pp-global">Global</span>}
                    <button
                      type="button"
                      aria-label="Choose line color"
                      aria-expanded={isLineColorOpen}
                      aria-haspopup="dialog"
                      onClick={() => setIsLineColorOpen(open => !open)}
                      className="panvas-pp-linebtn focus-ring"
                      title="Choose line color"
                    >
                      <span className="panvas-ink-palette panvas-pp-dot shadow-sm" style={{ backgroundColor: selectedLineColor }} />
                      <ChevronDown size={12} className={`transition-transform ${isLineColorOpen ? 'rotate-180' : ''}`} aria-hidden="true" />
                    </button>
                  </div>
                </div>
                <OverlayManager isOpen={isLineColorOpen} onClose={() => setIsLineColorOpen(false)} anchorRef={lineColorPanelRef} placement="bottom-end" asSheet>
                <div role="dialog" aria-label="Line color choices" className="panvas-utility-panel panvas-pp-pop shadow-2xl">
                  <div className="panvas-pp-hdr">
                    <span className="text-[11px] font-medium text-panvas-text-primary">Line color</span>
                    <span className="text-[10px] text-panvas-text-tertiary">Applies instantly</span>
                  </div>
                  <div className="panvas-ink-palette panvas-pp-grid4" role="radiogroup" aria-label="Preset line colors">
                    {lineColorSwatches.map(swatch => <button
                      key={swatch.color}
                      type="button"
                      role="radio"
                      aria-label={swatch.label}
                      aria-checked={selectedLineColor.toLowerCase() === swatch.color.toLowerCase()}
                      onClick={() => { handleUpdate({ ruleLineColor: swatch.color }); setIsLineColorOpen(false); }}
                      className={`panvas-color-swatch panvas-pp-swatch grid place-items-center focus-ring ${selectedLineColor.toLowerCase() === swatch.color.toLowerCase() ? 'panvas-pp-swatch--active' : ''}`}
                      style={{ backgroundColor: swatch.color }}
                    >
                      {selectedLineColor.toLowerCase() === swatch.color.toLowerCase() && <span className="panvas-pp-pip shadow" />}
                    </button>)}
                  </div>
                  <label className="panvas-pp-custom">
                    <span className="flex items-center gap-1.5"><Palette size={12} aria-hidden="true" /> Custom</span>
                    <input
                      type="color"
                      aria-label="Custom line color"
                      value={selectedLineColor}
                      onChange={event => handleUpdate({ ruleLineColor: event.target.value })}
                      className="panvas-ink-palette panvas-pp-cinput"
                    />
                  </label>
                </div>
                </OverlayManager>
              </div>;
            })()}
          </div>

          {/* Orientation */}
          <div>
            <Hdr label="Orientation" global={applyToAllPages} />
            <div className="panvas-pp-row2">
              {(['portrait', 'landscape'] as const).map(orient => (
                <button
                  key={orient}
                  disabled={properties.pageSize === 'Infinite'}
                  onClick={() => handleUpdate({ orientation: orient })}
                  className={`panvas-pp-orient focus-ring ${properties.orientation === orient ? 'panvas-pp-orient--active' : ''}`}
                >
                  {orient === 'portrait' ? 'Portrait' : 'Landscape'}
                </button>
              ))}
            </div>
          </div>

          {/* Page Size */}
          <div>
            <div className="mb-2 font-medium text-panvas-text-primary">Writing Layout</div>
            <NotebookWritingModeControl properties={properties} onChange={onUpdateProperties} onConvert={onConvertText} canConvert={canConvertText} />
            <p className="panvas-pp-help">Document flows across sheets. Freeform keeps movable text boxes and handwriting.</p>
          </div>
          <div>
            <Hdr label="Page Size" global={applyToAllPages} />
            <select
              aria-label="Page Size"
              value={properties.pageSize}
              onChange={(e) => handleUpdate({ pageSize: e.target.value as PageSizeOption })}
              className="panvas-prop-select focus-ring"
            >
              {pageSizes.map(s => <option key={s} value={s}>{s}</option>)}
            </select>
            {properties.pageSize === 'Infinite' && <form className="panvas-pp-jump" onSubmit={event => {
              event.preventDefault();
              const y = Number(new FormData(event.currentTarget).get('logicalY'));
              document.dispatchEvent(new CustomEvent('panvas:go-to-logical-y', { detail: { y } }));
            }}>
              <input name="logicalY" type="number" min="0" aria-label="Vertical position" placeholder="Vertical position (px)" className="panvas-pp-jin" />
              <button type="submit" className="panvas-pp-jgo focus-ring">Go</button>
            </form>}
          </div>

          {/* Margins */}
          <div>
            <Hdr label="Margins" global={applyToAllPages} />
            <select
              value={properties.margins}
              onChange={(e) => handleUpdate({ margins: e.target.value as PageMarginOption })}
              className="panvas-prop-select focus-ring"
            >
              {marginsOptions.map(m => <option key={m} value={m}>{m}</option>)}
            </select>
          </div>
          <NoteSpaceControl properties={properties} onChange={onUpdateProperties} onApplyToSection={onApplyNoteSpaceToSection} />
        </div>
      </aside>

      {/* Visual Template Gallery Modal */}
      {isGalleryOpen && (
        <Suspense fallback={null}>
          <TemplateGalleryModal
            isOpen={isGalleryOpen}
            onClose={() => setIsGalleryOpen(false)}
            currentTemplate={properties.template}
            properties={properties}
            onSelectTemplate={(t) => handleTemplateSelect(t)}
            onApplyToAllPages={(t) => executeBatchApply({ template: t })}
          />
        </Suspense>
      )}

      {isCustomBuilderOpen && (
        <Suspense fallback={null}>
          <CustomTemplateBuilderModal
            isOpen={isCustomBuilderOpen}
            onClose={() => setIsCustomBuilderOpen(false)}
            onSaved={(record, templateId) => {
              handleUpdate({
                template: templateId,
                paperColor: record.paperColor,
                ruleLineColor: record.ruleLineColor,
                margins: record.margins,
              });
            }}
          />
        </Suspense>
      )}

      <ConfirmDialog
        open={isScopeConfirmationOpen}
        title="Apply to all pages in this section?"
        description="Applies paper color, template, line color, orientation, page size, and margins only to pages directly inside this section (sub-sections, other sections, and Research space unaffected)."
        confirmLabel="Apply to this section"
        onCancel={() => setIsScopeConfirmationOpen(false)}
        onConfirm={async () => {
          setIsScopeConfirmationOpen(false);
          setApplyToAllPages(true);
          const applicableUpdates: Partial<PageProperties> = {
            paperColor: properties.paperColor,
            template: properties.template,
            ruleLineColor: properties.ruleLineColor || '#e0e0e0',
            orientation: properties.orientation,
            pageSize: properties.pageSize,
            margins: properties.margins,
          };
          await executeBatchApply(applicableUpdates);
        }}
      />
    </>
  );
};
