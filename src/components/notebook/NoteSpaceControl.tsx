import React, { useEffect, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import type { PagePropertySet } from '@/types/notebook';
import { resolvePageNoteSpace } from '@/lib/pageProperties';

const DEFAULT_STEP = 140;
const MIN_STEP = 1;
const MAX_STEP = 2000;
const MAX_SPACE = 6000;
const sides = [
  ['Top', 'extraTop'],
  ['Right', 'extraRight'],
  ['Bottom', 'extraBottom'],
  ['Left', 'extraLeft'],
] as const;

export interface NoteSpaceControlProps {
  properties: Partial<PagePropertySet>;
  onChange: (updates: Partial<PagePropertySet>) => void;
  onApplyToSection?: (noteSpace: ReturnType<typeof resolvePageNoteSpace>) => Promise<void> | void;
  applyAllLabel?: string;
  onApplyToAllPages?: (noteSpace: ReturnType<typeof resolvePageNoteSpace>) => Promise<void> | void;
  syncAllPages?: boolean;
  onToggleSyncAllPages?: (enabled: boolean) => void;
  totalPages?: number;
}

export function NoteSpaceControl({
  properties,
  onChange,
  onApplyToSection,
  applyAllLabel,
  onApplyToAllPages,
  syncAllPages = false,
  onToggleSyncAllPages,
  totalPages,
}: NoteSpaceControlProps) {
  const noteSpace = resolvePageNoteSpace(properties);
  const [expanded, setExpanded] = useState(false);
  const [stepAmount, setStepAmount] = useState(DEFAULT_STEP);
  const [stepDraft, setStepDraft] = useState(String(DEFAULT_STEP));
  const [applying, setApplying] = useState(false);

  const commitStep = () => {
    const parsed = Math.round(Number(stepDraft.trim()));
    const next = Number.isFinite(parsed) ? Math.max(MIN_STEP, Math.min(MAX_STEP, parsed)) : stepAmount;
    setStepAmount(next);
    setStepDraft(String(next));
  };

  const updateSide = (key: typeof sides[number][1], value: number) => onChange({
    [key]: Math.max(0, Math.min(MAX_SPACE, Math.round(value))),
    ...(key === 'extraBottom' ? { extraHeight: 0 } : {}),
  });
  const hasSpace = Object.values(noteSpace).some(value => value > 0);
  const roundedTotalPages = typeof totalPages === 'number' && Number.isFinite(totalPages) ? Math.round(totalPages) : 0;
  const sectionApplyLabel = applyAllLabel ?? 'Apply to all pages in this section';
  const pdfApplyAllLabel = applyAllLabel
    ?? (roundedTotalPages > 1 && roundedTotalPages <= 9999 ? `Apply to all ${roundedTotalPages} pages` : 'Apply to all pages');

  return (
    <section className="rounded-xl border border-panvas-border-subtle bg-panvas-bg-secondary/45" aria-labelledby="note-space-heading">
      <button type="button" aria-expanded={expanded} aria-controls="research-space-controls" onClick={() => setExpanded(value => !value)} className="flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2.5 text-left hover:bg-panvas-bg-hover focus-ring">
        <span className="min-w-0">
          <span id="note-space-heading" className="block font-medium text-panvas-text-primary">Research space</span>
          <span className="mt-0.5 block truncate text-2xs text-panvas-text-tertiary">{hasSpace ? `${Math.round(noteSpace.top + noteSpace.right + noteSpace.bottom + noteSpace.left)} px added` : 'Add room around this page'}</span>
        </span>
        <ChevronDown size={15} className={`shrink-0 text-panvas-text-tertiary transition-transform ${expanded ? 'rotate-180' : ''}`} />
      </button>

      {expanded && <div id="research-space-controls" className="border-t border-panvas-border-subtle p-3 pt-2.5">
        {hasSpace && <div className="mb-2 flex justify-end"><button type="button" onClick={() => onChange({ extraTop: 0, extraRight: 0, extraBottom: 0, extraLeft: 0, extraHeight: 0 })} className="rounded px-1.5 py-1 text-2xs text-panvas-text-secondary hover:bg-panvas-bg-hover focus-ring">Reset all</button></div>}
        <div className="flex flex-col gap-2 rounded-lg border border-panvas-border-subtle bg-panvas-bg-primary p-2.5">
          <div className="flex justify-center"><SpaceMap noteSpace={noteSpace} /></div>
          <div className="grid min-w-0 grid-cols-2 gap-1.5" aria-label="Research space directions">
            {sides.filter(([label]) => properties.pageSize !== 'Infinite' || label === 'Top' || label === 'Bottom').map(([label, key]) => {
              const value = noteSpace[label.toLowerCase() as keyof typeof noteSpace];
              return (
                <SideButton
                  key={key}
                  label={label}
                  value={value}
                  onCommit={(next) => updateSide(key, next)}
                  onDecrease={() => updateSide(key, value - stepAmount)}
                  onIncrease={() => updateSide(key, value + stepAmount)}
                />
              );
            })}
          </div>
        </div>
        <div className="mt-2 flex items-center gap-1.5">
          <label className="flex shrink-0 items-center gap-1 rounded-md border border-panvas-border-default bg-panvas-bg-primary px-1.5 py-1 text-[10px] text-panvas-text-tertiary">
            <span>Step</span>
            <input
              type="number"
              inputMode="numeric"
              min={MIN_STEP}
              max={MAX_STEP}
              aria-label="Research space step pixels"
              data-testid="research-space-step-input"
              value={stepDraft}
              onChange={(e) => setStepDraft(e.target.value)}
              onBlur={commitStep}
              onKeyDown={(e) => {
                if (e.key === 'Enter') { commitStep(); e.currentTarget.blur(); }
                else if (e.key === 'Escape') { setStepDraft(String(stepAmount)); e.currentTarget.blur(); }
              }}
              className="w-11 bg-transparent text-right text-[11px] font-medium tabular-nums text-panvas-text-primary [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none focus:outline-none"
            />
            <span>px</span>
          </label>
          <button
            type="button"
            data-testid="research-space-add-around-btn"
            onClick={() => onChange({
              extraTop: Math.min(MAX_SPACE, noteSpace.top + stepAmount),
              extraRight: properties.pageSize === 'Infinite' ? noteSpace.right : Math.min(MAX_SPACE, noteSpace.right + stepAmount),
              extraBottom: Math.min(MAX_SPACE, noteSpace.bottom + stepAmount),
              extraLeft: properties.pageSize === 'Infinite' ? noteSpace.left : Math.min(MAX_SPACE, noteSpace.left + stepAmount),
              extraHeight: 0,
            })}
            className="min-w-0 flex-1 rounded-md border border-panvas-border-default bg-panvas-bg-primary px-2 py-1.5 text-xs font-medium text-panvas-text-primary hover:bg-panvas-bg-hover focus-ring"
          >
            Add {stepAmount} px around page
          </button>
        </div>
        {onApplyToSection && (
          <button
            type="button"
            data-testid="research-space-apply-section-btn"
            disabled={applying}
            onClick={async () => {
              setApplying(true);
              try { await onApplyToSection(noteSpace); }
              finally { setApplying(false); }
            }}
            className="mt-2 w-full rounded-md border border-panvas-border-default bg-panvas-bg-primary px-2 py-1.5 text-center text-xs font-medium leading-snug text-panvas-text-primary hover:bg-panvas-bg-hover disabled:opacity-50 focus-ring"
          >
            {sectionApplyLabel}
          </button>
        )}
        {onApplyToAllPages && (
          <button
            type="button"
            data-testid="research-space-apply-all-btn"
            disabled={applying}
            onClick={async () => {
              setApplying(true);
              try { await onApplyToAllPages(noteSpace); }
              finally { setApplying(false); }
            }}
            className="mt-2 w-full rounded-md border border-panvas-border-default bg-panvas-bg-primary px-2 py-1.5 text-center text-xs font-medium leading-snug text-panvas-text-primary hover:bg-panvas-bg-hover disabled:opacity-50 focus-ring"
          >
            {pdfApplyAllLabel}
          </button>
        )}
        {onToggleSyncAllPages && (
          <button
            type="button"
            role="switch"
            aria-checked={syncAllPages}
            data-testid="research-space-sync-all-toggle"
            onClick={() => onToggleSyncAllPages(!syncAllPages)}
            className="mt-1.5 flex w-full items-center justify-between gap-2 rounded-md border border-panvas-border-subtle bg-panvas-bg-primary px-2 py-1.5 text-left hover:bg-panvas-bg-hover focus-ring"
          >
            <span className="min-w-0 flex-1 text-[11px] font-medium leading-tight text-panvas-text-primary">
              Apply changes to all pages
            </span>
            <span
              aria-hidden="true"
              className={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full border transition-colors ${
                syncAllPages
                  ? 'border-panvas-text-primary bg-panvas-text-primary'
                  : 'border-panvas-border-default bg-panvas-bg-active'
              }`}
            >
              <span
                className={`block h-3 w-3 rounded-full shadow-sm transition-transform ${
                  syncAllPages
                    ? 'translate-x-3 bg-panvas-bg-elevated dark:bg-panvas-bg-primary'
                    : 'translate-x-0.5 bg-panvas-bg-elevated dark:bg-panvas-text-secondary'
                }`}
              />
            </span>
          </button>
        )}
      </div>}
    </section>
  );
}

function SideButton({ label, value, onCommit, onDecrease, onIncrease }: {
  label: string;
  value: number;
  onCommit: (next: number) => void;
  onDecrease: () => void;
  onIncrease: () => void;
}) {
  const [draft, setDraft] = useState(String(Math.round(value)));
  useEffect(() => {
    setDraft(String(Math.round(value)));
  }, [value]);

  const commit = () => {
    const parsed = Math.round(Number(draft.trim()));
    if (!Number.isFinite(parsed)) {
      setDraft(String(Math.round(value)));
      return;
    }
    const clamped = Math.max(0, Math.min(MAX_SPACE, parsed));
    setDraft(String(clamped));
    if (clamped !== Math.round(value)) onCommit(clamped);
  };

  return <div className="min-w-0 rounded-md border border-panvas-border-subtle bg-panvas-bg-secondary/60 p-1">
    <div className="mb-0.5 truncate px-1 text-[9px] font-semibold uppercase tracking-wide text-panvas-text-tertiary">{label}</div>
    <div className="flex items-center justify-between gap-0.5">
      <button type="button" onClick={onDecrease} disabled={value <= 0} className="grid h-6 w-5 shrink-0 place-items-center rounded text-sm text-panvas-text-secondary hover:bg-panvas-bg-hover focus-ring disabled:opacity-25" aria-label={`Remove ${label.toLowerCase()} research space`}>−</button>
      <input
        type="number"
        inputMode="numeric"
        min={0}
        max={MAX_SPACE}
        aria-label={`${label} research space pixels`}
        data-testid={`research-space-input-${label.toLowerCase()}`}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') { commit(); e.currentTarget.blur(); }
          else if (e.key === 'Escape') { setDraft(String(Math.round(value))); e.currentTarget.blur(); }
        }}
        className="w-12 min-w-0 flex-1 bg-transparent text-center text-[11px] font-medium tabular-nums text-panvas-text-primary [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none focus:rounded focus:bg-panvas-bg-primary focus:outline-none focus:ring-1 focus:ring-panvas-accent-blue"
      />
      <button type="button" onClick={onIncrease} className="grid h-6 w-5 shrink-0 place-items-center rounded text-sm text-panvas-text-secondary hover:bg-panvas-bg-hover focus-ring" aria-label={`Add ${label.toLowerCase()} research space`}>+</button>
    </div>
  </div>;
}

function SpaceMap({ noteSpace }: { noteSpace: ReturnType<typeof resolvePageNoteSpace> }) {
  const active = (value: number) => value > 0 ? 'bg-panvas-accent-blue/20' : 'bg-panvas-bg-secondary';
  return <div className="grid h-[82px] w-[70px] shrink-0 grid-cols-[10px_1fr_10px] grid-rows-[10px_1fr_10px] gap-0.5 rounded-lg border border-panvas-border-subtle bg-panvas-bg-secondary p-1.5" aria-hidden="true">
    <div className={`col-start-2 ${active(noteSpace.top)} rounded-sm`} />
    <div className={`row-start-2 ${active(noteSpace.left)} rounded-sm`} />
    <div className="col-start-2 row-start-2 rounded border border-panvas-border-strong bg-panvas-bg-primary shadow-sm" />
    <div className={`col-start-3 row-start-2 ${active(noteSpace.right)} rounded-sm`} />
    <div className={`col-start-2 row-start-3 ${active(noteSpace.bottom)} rounded-sm`} />
  </div>;
}
