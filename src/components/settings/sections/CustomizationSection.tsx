import React, { useEffect, useState } from 'react';
import {
  ArrowDownToLine,
  ArrowLeftRight,
  ArrowUpFromLine,
  History,
  Moon,
  PenTool,
  Printer,
  RotateCcw,
  Sun,
  Trash2,
  type LucideIcon,
} from 'lucide-react';
import {
  useThemeCustomization,
  type PrintThemeMode,
} from '@/lib/theme';
import { useUIStore } from '@/stores/uiStore';
import {
  useCloudSyncStore,
  type CloudSyncRollbackSnapshotSummary,
  type DeviceSyncMode,
} from '@/stores/cloudSyncStore';

const PRINT_THEME_OPTIONS: ReadonlyArray<{
  id: PrintThemeMode;
  label: string;
  description: string;
  icon: LucideIcon;
}> = [
  {
    id: 'follow',
    label: 'Follow current theme',
    description: 'Use the active workspace appearance when printing or exporting.',
    icon: Printer,
  },
  {
    id: 'light',
    label: 'Always Light (White)',
    description: 'Crisp white paper with original ink and text colours.',
    icon: Sun,
  },
  {
    id: 'dark',
    label: 'Always Dark',
    description: 'Graphite paper with high-contrast ink and rule lines.',
    icon: Moon,
  },
  {
    id: 'ink',
    label: 'Always Ink',
    description: 'Warm toned paper with softer ink saturation.',
    icon: PenTool,
  },
];

const SYNC_MODE_OPTIONS: ReadonlyArray<{
  id: DeviceSyncMode;
  label: string;
  description: string;
  icon: LucideIcon;
}> = [
  {
    id: 'two-way',
    label: 'Two-Way',
    description: 'Upload local edits and download changes from Google Drive. Best for most devices.',
    icon: ArrowLeftRight,
  },
  {
    id: 'upload-only',
    label: 'Upload-Only',
    description: 'Publish edits from this device without overwriting local notebooks from cloud changes.',
    icon: ArrowUpFromLine,
  },
  {
    id: 'download-only',
    label: 'Download-Only',
    description: 'Keep this device as a reader or mirror that pulls updates from your primary desktop.',
    icon: ArrowDownToLine,
  },
];

const SNAPSHOT_REASON_LABELS: Record<CloudSyncRollbackSnapshotSummary['reason'], string> = {
  'download-only-overwrite': 'Before download overwrite',
  'upload-only-push': 'Before upload push',
  'sync-merge': 'Before sync merge',
  'conflict-resolve': 'Before conflict resolution',
};

function formatSnapshotTimestamp(timestamp: number): string {
  try {
    return new Intl.DateTimeFormat(undefined, {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(new Date(timestamp));
  } catch {
    return new Date(timestamp).toLocaleString();
  }
}

export function CustomizationSection() {
  const { theme } = useUIStore();
  const {
    printThemeMode,
    setPrintThemeMode,
    inkPreserveOriginalColors,
    setInkPreserveOriginalColors,
  } = useThemeCustomization();

  const deviceSyncMode = useCloudSyncStore(state => state.deviceSyncMode);
  const needsBrowserReauth = useCloudSyncStore(state => state.needsBrowserReauth);
  const rollbackSnapshots = useCloudSyncStore(state => state.rollbackSnapshots);
  const isRestoringSnapshot = useCloudSyncStore(state => state.isRestoringSnapshot);
  const setDeviceSyncMode = useCloudSyncStore(state => state.setDeviceSyncMode);
  const loadRollbackSnapshots = useCloudSyncStore(state => state.loadRollbackSnapshots);
  const restoreRollbackSnapshot = useCloudSyncStore(state => state.restoreRollbackSnapshot);
  const deleteRollbackSnapshot = useCloudSyncStore(state => state.deleteRollbackSnapshot);

  const [confirmSnapshotId, setConfirmSnapshotId] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  useEffect(() => {
    void loadRollbackSnapshots();
  }, [loadRollbackSnapshots]);

  const handleRestoreSnapshot = async (snapshot: CloudSyncRollbackSnapshotSummary) => {
    setStatusMessage(null);
    const ok = await restoreRollbackSnapshot(snapshot.id);
    setConfirmSnapshotId(null);
    setStatusMessage(
      ok
        ? `Restored snapshot from ${formatSnapshotTimestamp(snapshot.createdAt)}.`
        : 'Could not restore the selected snapshot.',
    );
  };

  const handleDeleteSnapshot = async (snapshotId: string) => {
    setStatusMessage(null);
    if (confirmSnapshotId === snapshotId) setConfirmSnapshotId(null);
    await deleteRollbackSnapshot(snapshotId);
  };

  return (
    <div className="flex flex-col gap-8">
      <div>
        <h2 className="text-xl font-semibold tracking-tight text-panvas-text-primary">Customization</h2>
        <p className="mt-1 text-sm text-panvas-text-secondary">
          Configure print output, Ink colour fidelity, and device-level Cloud Sync behaviour.
        </p>
      </div>

      {/* Print Output Theme */}
      <section className="flex flex-col gap-3" aria-labelledby="customization-print-heading">
        <div>
          <h3 id="customization-print-heading" className="text-sm font-medium tracking-tight text-panvas-text-primary">
            Print Output Theme
          </h3>
          <p className="mt-0.5 text-xs text-panvas-text-secondary">
            Choose the paper and ink theme used when printing pages or exporting notebooks to PDF.
          </p>
        </div>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2" role="radiogroup" aria-labelledby="customization-print-heading">
          {PRINT_THEME_OPTIONS.map(option => {
            const Icon = option.icon;
            const active = printThemeMode === option.id;
            return (
              <button
                key={option.id}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => setPrintThemeMode(option.id)}
                className={`flex min-h-[40px] items-start gap-3 rounded-xl border p-3 text-left transition-[background-color,border-color,color,transform] duration-150 ease-out active:scale-[0.97] motion-reduce:transition-none focus-ring ${
                  active
                    ? 'border-panvas-accent-violet bg-panvas-bg-secondary text-panvas-text-primary shadow-[0_0_0_1px_rgba(var(--accent-violet),0.18)]'
                    : 'border-panvas-border-subtle bg-panvas-bg-primary text-panvas-text-secondary hover:border-panvas-border-strong hover:bg-panvas-bg-hover'
                }`}
              >
                <span
                  className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border ${
                    active
                      ? 'border-panvas-accent-violet/40 bg-panvas-bg-elevated text-panvas-accent-violet'
                      : 'border-panvas-border-subtle bg-panvas-bg-secondary text-panvas-text-tertiary'
                  }`}
                >
                  <Icon size={16} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium text-panvas-text-primary">{option.label}</span>
                  <span className="mt-0.5 block text-xs text-panvas-text-secondary">{option.description}</span>
                </span>
              </button>
            );
          })}
        </div>
      </section>

      <div className="border-t border-panvas-border-subtle" />

      {/* Ink / Brown Theme Colour Preservation */}
      <section className="flex flex-col gap-3" aria-labelledby="customization-ink-heading">
        <div>
          <h3 id="customization-ink-heading" className="text-sm font-medium tracking-tight text-panvas-text-primary">
            Ink / Brown Theme Colours
          </h3>
          <p className="mt-0.5 text-xs text-panvas-text-secondary">
            Keep the warm Ink workspace chrome while displaying original page paper, highlighter, and ink colours.
          </p>
        </div>

        <button
          type="button"
          role="switch"
          aria-checked={inkPreserveOriginalColors}
          onClick={() => setInkPreserveOriginalColors(!inkPreserveOriginalColors)}
          className="flex min-h-[40px] w-full items-center justify-between gap-4 rounded-xl border border-panvas-border-subtle bg-panvas-bg-primary px-3.5 py-3 text-left transition-[background-color,border-color,transform] duration-150 ease-out hover:border-panvas-border-strong hover:bg-panvas-bg-hover active:scale-[0.97] motion-reduce:transition-none focus-ring"
        >
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-medium text-panvas-text-primary">
              Preserve original page and ink colours
            </span>
            <span className="mt-0.5 block text-xs text-panvas-text-secondary">
              {theme === 'ink'
                ? 'Active now in Ink theme. Saturation toning is turned off on canvas content and Follow-theme prints.'
                : 'Applies automatically whenever the Ink theme is selected.'}
            </span>
          </span>
          <span
            aria-hidden="true"
            className={`relative inline-block h-5 w-9 shrink-0 overflow-hidden rounded-full transition-colors duration-150 ease-out motion-reduce:transition-none ${
              inkPreserveOriginalColors ? 'bg-panvas-accent-violet' : 'bg-panvas-bg-active border border-panvas-border-default'
            }`}
          >
            <span
              className={`absolute left-0.5 top-0.5 h-4 w-4 rounded-full bg-panvas-bg-elevated shadow-sm transition-transform duration-150 ease-out motion-reduce:transition-none ${
                inkPreserveOriginalColors ? 'translate-x-4' : 'translate-x-0'
              }`}
            />
          </span>
        </button>
      </section>

      <div className="border-t border-panvas-border-subtle" />

      {/* Cloud Sync — This Device */}
      <section className="flex flex-col gap-4" aria-labelledby="customization-sync-heading">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 id="customization-sync-heading" className="text-sm font-medium tracking-tight text-panvas-text-primary">
                Cloud Sync
              </h3>
              <span className="rounded-full border border-panvas-border-default bg-panvas-bg-secondary px-2 py-0.5 text-2xs font-medium text-panvas-text-secondary">
                This device only
              </span>
            </div>
            <p className="mt-0.5 text-xs text-panvas-text-secondary">
              Control how this device exchanges notebooks with Google Drive. Other devices keep their own mode.
            </p>
          </div>
        </div>

        {needsBrowserReauth && (
          <div className="rounded-xl border border-panvas-border-default bg-panvas-bg-secondary px-3.5 py-2.5 text-xs text-panvas-text-primary" role="status">
            Google Drive authorization has expired on this browser. Reconnect in Account settings before syncing.
          </div>
        )}

        <div
          className="grid grid-cols-1 gap-1.5 rounded-xl border border-panvas-border-subtle bg-panvas-bg-secondary/70 p-1.5 sm:grid-cols-3"
          role="radiogroup"
          aria-label="Cloud Sync mode for this device"
        >
          {SYNC_MODE_OPTIONS.map(option => {
            const Icon = option.icon;
            const active = deviceSyncMode === option.id;
            return (
              <button
                key={option.id}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => setDeviceSyncMode(option.id)}
                className={`flex min-h-[40px] items-center justify-center gap-2 rounded-lg px-3 py-2 text-xs font-medium transition-[background-color,border-color,color,transform] duration-150 ease-out active:scale-[0.97] motion-reduce:transition-none focus-ring ${
                  active
                    ? 'border border-panvas-border-default bg-panvas-bg-elevated text-panvas-text-primary shadow-sm'
                    : 'border border-transparent text-panvas-text-secondary hover:bg-panvas-bg-hover hover:text-panvas-text-primary'
                }`}
              >
                <Icon size={14} className={active ? 'text-panvas-accent-violet' : 'text-panvas-text-tertiary'} />
                <span>{option.label}</span>
              </button>
            );
          })}
        </div>

        <p className="text-xs text-panvas-text-secondary">
          {SYNC_MODE_OPTIONS.find(option => option.id === deviceSyncMode)?.description}
        </p>

        {/* Restore Previous Sync Snapshot */}
        <div className="mt-1 flex flex-col gap-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <History size={15} className="text-panvas-text-tertiary" aria-hidden="true" />
              <h4 className="text-sm font-medium tracking-tight text-panvas-text-primary">
                Restore Previous Sync Snapshot
              </h4>
            </div>
            <button
              type="button"
              onClick={() => void loadRollbackSnapshots()}
              className="rounded-md px-2 py-1 text-2xs font-medium text-panvas-text-secondary transition-colors duration-150 ease-out hover:bg-panvas-bg-hover hover:text-panvas-text-primary active:scale-[0.97] focus-ring"
            >
              Refresh
            </button>
          </div>

          {statusMessage && (
            <p className="rounded-lg border border-panvas-border-subtle bg-panvas-bg-secondary px-3 py-2 text-xs text-panvas-text-primary" role="status">
              {statusMessage}
            </p>
          )}

          {rollbackSnapshots.length === 0 ? (
            <div className="panvas-empty-state px-4 py-5 text-center text-xs text-panvas-text-secondary">
              No local rollback snapshots yet. Panvas captures a safety snapshot automatically before sync merges or overwrites.
            </div>
          ) : (
            <ul className="flex flex-col gap-2">
              {rollbackSnapshots.map(snapshot => {
                const confirming = confirmSnapshotId === snapshot.id;
                const modeLabel = SYNC_MODE_OPTIONS.find(option => option.id === snapshot.deviceMode)?.label ?? snapshot.deviceMode;
                const workspaceSummary = snapshot.workspaceNames.length > 0
                  ? snapshot.workspaceNames.join(', ')
                  : `${snapshot.workspaceIds.length} workspace${snapshot.workspaceIds.length === 1 ? '' : 's'}`;

                return (
                  <li
                    key={snapshot.id}
                    className="flex flex-col gap-2.5 rounded-xl border border-panvas-border-subtle bg-panvas-bg-primary p-3 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-medium text-panvas-text-primary">
                          {formatSnapshotTimestamp(snapshot.createdAt)}
                        </span>
                        <span className="rounded-md border border-panvas-border-subtle bg-panvas-bg-secondary px-1.5 py-0.5 text-2xs font-medium text-panvas-text-secondary">
                          {modeLabel}
                        </span>
                      </div>
                      <p className="mt-0.5 text-xs text-panvas-text-secondary">
                        {SNAPSHOT_REASON_LABELS[snapshot.reason]} · {snapshot.recordCount} record{snapshot.recordCount === 1 ? '' : 's'} · {workspaceSummary}
                      </p>
                      {snapshot.summary && (
                        <p className="mt-0.5 text-xs text-panvas-text-tertiary">{snapshot.summary}</p>
                      )}
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      {confirming ? (
                        <>
                          <button
                            type="button"
                            disabled={isRestoringSnapshot}
                            onClick={() => void handleRestoreSnapshot(snapshot)}
                            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-panvas-text-primary px-3 py-1.5 text-xs font-medium text-panvas-bg-primary transition-[opacity,transform] duration-150 ease-out hover:opacity-90 active:scale-[0.97] disabled:opacity-50 focus-ring"
                          >
                            <RotateCcw size={13} />
                            {isRestoringSnapshot ? 'Restoring...' : 'Confirm'}
                          </button>
                          <button
                            type="button"
                            disabled={isRestoringSnapshot}
                            onClick={() => setConfirmSnapshotId(null)}
                            className="inline-flex min-h-[36px] items-center rounded-lg border border-panvas-border-default bg-panvas-bg-secondary px-2.5 py-1.5 text-xs font-medium text-panvas-text-secondary transition-colors duration-150 ease-out hover:bg-panvas-bg-hover hover:text-panvas-text-primary active:scale-[0.97] focus-ring"
                          >
                            Cancel
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            disabled={isRestoringSnapshot}
                            onClick={() => setConfirmSnapshotId(snapshot.id)}
                            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-panvas-border-default bg-panvas-bg-secondary px-3 py-1.5 text-xs font-medium text-panvas-text-primary transition-[background-color,border-color,transform] duration-150 ease-out hover:border-panvas-border-strong hover:bg-panvas-bg-hover active:scale-[0.97] disabled:opacity-50 focus-ring"
                          >
                            <RotateCcw size={13} />
                            Restore
                          </button>
                          <button
                            type="button"
                            disabled={isRestoringSnapshot}
                            onClick={() => void handleDeleteSnapshot(snapshot.id)}
                            aria-label="Delete rollback snapshot"
                            title="Delete snapshot"
                            className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-transparent text-panvas-text-tertiary transition-colors duration-150 ease-out hover:border-panvas-border-subtle hover:bg-panvas-bg-hover hover:text-panvas-accent-rose active:scale-[0.97] disabled:opacity-50 focus-ring"
                          >
                            <Trash2 size={14} />
                          </button>
                        </>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </section>
    </div>
  );
}

export default CustomizationSection;
