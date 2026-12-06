import React from 'react';
import { useCloudSyncStore } from '@/stores/cloudSyncStore';
import { summarizeCloudFailure } from '@/services/cloudsync/errorSummary';
import type { CloudSyncStatus } from '@/services/cloudsync/types';

export function CloudSyncErrorDetails({
  status,
  className = 'mx-5 mb-5',
}: {
  status: CloudSyncStatus;
  className?: string;
}) {
  const diagnostic = useCloudSyncStore(state => state.lastDiagnostic);
  const summary = summarizeCloudFailure(status, diagnostic);
  if (!summary) return null;

  return (
    <details className={`${className} rounded-lg border border-panvas-border-subtle bg-panvas-bg-secondary/35 px-3 py-2 text-2xs text-panvas-text-tertiary`}>
      <summary className="cursor-pointer select-none font-medium text-panvas-text-secondary hover:text-panvas-text-primary">
        Details
      </summary>
      <div className="mt-2 space-y-1 font-mono text-[11px] leading-4 text-panvas-text-tertiary">
        <div>Code: {summary.code}</div>
        <div>Stage: {summary.stage}</div>
        {summary.httpStatus !== undefined && <div>HTTP: {summary.httpStatus}</div>}
        {summary.detail && <div className="break-words">Info: {summary.detail}</div>}
      </div>
    </details>
  );
}
