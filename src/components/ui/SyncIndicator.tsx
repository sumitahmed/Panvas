// ============================================
// Panvas — Sync Indicator
// Shows current cloud sync state in TopBar
// ============================================

import React from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useCloudSyncStore } from '@/stores/cloudSyncStore';
import { useUIStore } from '@/stores/uiStore';
import { Cloud, CloudOff, RefreshCw, AlertCircle } from 'lucide-react';
import { CLOUD_SYNC_ENABLED, CLOUD_SYNC_V2_ENABLED } from '@/config/features';
import { getCloudSyncPresentation } from '@/services/cloudsync/presentation';

export function SyncIndicator({ onOpenCloudSync }: { onOpenCloudSync?: () => void } = {}) {
  const {
    statusByProvider,
    connectionByProvider,
    deviceSyncMode,
    needsBrowserReauth,
    triggerSync,
    lastError,
    reviewItems,
    workspaceRecoveryIssues,
  } = useCloudSyncStore(
    useShallow(state => ({
      statusByProvider: state.statusByProvider,
      connectionByProvider: state.connectionByProvider,
      deviceSyncMode: state.deviceSyncMode,
      needsBrowserReauth: state.needsBrowserReauth,
      triggerSync: state.triggerSync,
      lastError: state.lastError,
      reviewItems: state.reviewItems,
      workspaceRecoveryIssues: state.workspaceRecoveryIssues,
    })),
  );
  const gdConnection = connectionByProvider.googledrive;
  const gdStatus = statusByProvider.googledrive;
  const isElectron = typeof window !== 'undefined' && Boolean(window.panvas);
  const recoveryOnly = gdStatus === 'synced-review' && workspaceRecoveryIssues.length > 0 && reviewItems.length === 0;
  const showResumeSync = Boolean(gdConnection && gdStatus !== 'disconnected' && !isElectron && needsBrowserReauth && gdStatus !== 'auth-expired');
  const modeSuffix = deviceSyncMode === 'upload-only'
    ? 'Upload-Only'
    : deviceSyncMode === 'download-only'
      ? 'Download-Only'
      : null;

  const presentation = getCloudSyncPresentation({ enabled: CLOUD_SYNC_V2_ENABLED || CLOUD_SYNC_ENABLED, status: gdStatus, connection: gdConnection, lastError, recoveryOnly });

  let icon: React.ReactNode = <Cloud size={13} className="text-panvas-accent-green" aria-hidden="true" />;
  const label = showResumeSync ? 'Resume Sync' : presentation.indicatorLabel;
  const title = showResumeSync
    ? 'Session expired. Click to resume Google Drive sync.'
    : modeSuffix
      ? `${presentation.title} (${modeSuffix})`
      : presentation.title;
  let color = 'text-panvas-text-secondary';
  if (showResumeSync) {
    icon = <RefreshCw size={12} className="text-panvas-accent-amber" aria-hidden="true" />;
    color = 'text-panvas-accent-amber';
  } else if (presentation.kind === 'disconnected') {
    icon = <CloudOff size={13} aria-hidden="true" />;
    color = 'text-panvas-text-tertiary';
  } else if (presentation.kind === 'offline') {
    icon = <CloudOff size={13} aria-hidden="true" />;
    color = 'text-panvas-text-tertiary';
  } else if (presentation.kind === 'busy') {
    icon = <RefreshCw size={12} className="animate-spin will-change-transform text-panvas-accent-blue" aria-hidden="true" />;
    color = 'text-panvas-text-secondary';
  } else if (presentation.kind === 'attention') {
    icon = <AlertCircle size={13} aria-hidden="true" />;
    color = gdStatus === 'account-migration-required' || gdStatus === 'synced-review' ? 'text-panvas-accent-amber' : 'text-panvas-accent-rose';
  }

  const className = `flex items-center gap-1.5 rounded-md px-2 py-1 max-[899px]:h-8 max-[899px]:w-8 max-[899px]:justify-center max-[899px]:px-0 transition-colors duration-150 ease-out active:scale-[0.97] focus-ring ${color} ${onOpenCloudSync || showResumeSync ? 'hover:bg-panvas-bg-hover hover:text-panvas-text-primary' : ''}`;
  const handleClick = () => {
    if (showResumeSync) {
      // Preserve synchronous user gesture for GIS token re-authorization.
      void triggerSync(undefined, { manual: true }).then(() => {
        const latest = useCloudSyncStore.getState();
        const finalStatus = latest.statusByProvider.googledrive;
        if (finalStatus === 'synced') {
          useUIStore.getState().showToast('Up to date', 'success');
        } else if (finalStatus === 'error' || finalStatus === 'auth-expired' || finalStatus === 'offline' || finalStatus === 'rate-limited') {
          if (latest.lastError) {
            useUIStore.getState().showToast(latest.lastError, 'error');
          }
          onOpenCloudSync?.();
        }
      });
      return;
    }
    if (onOpenCloudSync) onOpenCloudSync();
    else void triggerSync();
  };
  return (
    <button
      type="button"
      onClick={handleClick}
      className={className}
      title={title}
      aria-label={showResumeSync ? 'Resume Sync' : onOpenCloudSync ? 'Open Cloud Sync' : label}
    >
      {icon}
      <span className="text-[10px] font-medium tracking-wide whitespace-nowrap max-[899px]:sr-only">{label}</span>
      {modeSuffix && !showResumeSync && gdStatus !== 'disconnected' && (
        <span className="rounded bg-panvas-bg-secondary px-1 py-0.5 text-[9px] font-medium whitespace-nowrap text-panvas-text-tertiary max-[1119px]:hidden">
          {modeSuffix}
        </span>
      )}
    </button>
  );
}
