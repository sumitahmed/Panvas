import { sanitizeCloudDiagnostic } from './errors.ts';
import type { CloudSyncStatus } from './types.ts';

export interface PublicCloudErrorSummary {
  code: string;
  stage: string;
  httpStatus?: number;
  detail?: string;
}

export function isCloudSyncFailureStatus(status: CloudSyncStatus): boolean {
  return status === 'error' || status === 'offline' || status === 'rate-limited' || status === 'auth-expired';
}

export function summarizeCloudFailure(
  status: CloudSyncStatus,
  diagnostic: unknown,
): PublicCloudErrorSummary | null {
  if (!isCloudSyncFailureStatus(status) || !diagnostic || typeof diagnostic !== 'object') {
    return null;
  }
  const safe = sanitizeCloudDiagnostic(diagnostic);
  const detail = safe.errorMessage && safe.errorMessage !== safe.reason
    ? safe.errorMessage
    : safe.errorClass && safe.errorClass !== safe.reason
      ? safe.errorClass
      : undefined;
  return {
    code: safe.reason,
    stage: safe.stage,
    ...(safe.status !== undefined ? { httpStatus: safe.status } : {}),
    ...(detail ? { detail } : {}),
  };
}
