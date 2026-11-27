// ============================================
// Panvas — Auth Guard
// ============================================

import React, { useEffect, useState } from 'react';
import { useLocation } from 'wouter';
import { motion, AnimatePresence } from 'framer-motion';
import { Loader2, Cloud, ShieldAlert, X } from 'lucide-react';
import { useAuthStore } from '@/stores/authStore';
import { useCloudSyncStore } from '@/stores/cloudSyncStore';
import { CLOUD_SYNC_ENABLED, CLOUD_SYNC_V2_ENABLED } from '@/config/features';
import { navigateToLibraryView } from '@/services/library/libraryRouteState';

interface AuthGuardProps {
  children: React.ReactNode;
}

export function AuthGuard({ children }: AuthGuardProps) {
  const { isAuthenticated, isLoading } = useAuthStore();
  const googleDriveConnection = useCloudSyncStore(state => state.connectionByProvider.googledrive);
  const [, navigate] = useLocation();
  const [promptDismissed, setPromptDismissed] = useState(() => {
    try { return window.sessionStorage.getItem('panvas.cloudSyncPromptDismissed') === 'true'; } catch { return false; }
  });
  const [showSoftPrompt, setShowSoftPrompt] = useState(false);

  // For Panvas, since it's local-first, we don't *hard block* the /app route.
  // Instead, we just show a soft prompt if they aren't authenticated, letting them know
  // cloud sync is disabled, but allowing them to continue offline.
  useEffect(() => {
    if (!promptDismissed && !isLoading && !isAuthenticated && !googleDriveConnection) {
      // Small delay before showing prompt to not be too aggressive
      const timer = setTimeout(() => setShowSoftPrompt(true), 1500);
      return () => clearTimeout(timer);
    } else {
      setShowSoftPrompt(false);
    }
  }, [isLoading, isAuthenticated, googleDriveConnection, promptDismissed]);

  const dismissPrompt = () => {
    setShowSoftPrompt(false);
    setPromptDismissed(true);
    try { window.sessionStorage.setItem('panvas.cloudSyncPromptDismissed', 'true'); } catch {}
  };
  const openCloudSync = () => {
    dismissPrompt();
    navigateToLibraryView('cloud');
    navigate('/app/library');
  };

  if (isLoading) {
    return (
      <div className="h-screen w-screen flex items-center justify-center bg-panvas-bg-primary">
        <div className="flex flex-col items-center gap-4 animate-fade-in">
          <Loader2 size={24} className="text-panvas-text-secondary animate-spin" />
          <p className="text-sm text-panvas-text-tertiary">Verifying session...</p>
        </div>
      </div>
    );
  }

  return (
    <>
      {children}

      {/* Soft prompt overlay for unauthenticated users in the workspace */}
      <AnimatePresence>
        {showSoftPrompt && (CLOUD_SYNC_V2_ENABLED || CLOUD_SYNC_ENABLED) && !googleDriveConnection && (
          <motion.div
            initial={{ opacity: 0, y: 50, scale: 0.95 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, scale: 0.95 }}
            className="panvas-local-mode-prompt panvas-layer-floating fixed bottom-[calc(4.5rem+env(safe-area-inset-bottom))] right-3 w-[min(300px,calc(100vw-1.5rem))] sm:bottom-16 sm:right-5 rounded-xl glass-panel p-4 shadow-2xl"
          >
            <button
              type="button"
              onClick={dismissPrompt}
              className="absolute top-3 right-3 text-panvas-text-tertiary hover:text-panvas-text-primary transition-colors focus-ring rounded"
              aria-label="Dismiss"
            >
              <X size={14} />
            </button>
            
            <div className="flex items-start gap-3">
              <div className="w-8 h-8 rounded-lg bg-panvas-bg-secondary border border-panvas-border-subtle flex items-center justify-center shrink-0 mt-0.5">
                <ShieldAlert size={16} className="text-panvas-text-secondary" />
              </div>
              <div className="min-w-0 flex-1">
                <h3 className="text-sm font-semibold text-panvas-text-primary">Local Mode Active</h3>
                <p className="text-xs text-panvas-text-secondary mt-1 leading-relaxed">
                  Your data is stored on this device. Cloud sync is {(CLOUD_SYNC_V2_ENABLED || CLOUD_SYNC_ENABLED) ? 'available when you connect Google Drive' : 'disabled in this build'}.
                </p>
                {(CLOUD_SYNC_V2_ENABLED || CLOUD_SYNC_ENABLED) && <div className="mt-3 flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={openCloudSync}
                    className="panvas-action-button panvas-action-button--primary min-h-8 px-3 py-1.5 text-xs focus-ring"
                  >
                    <Cloud size={12} />
                    Connect Google Drive
                  </button>
                  <button
                    type="button"
                    onClick={dismissPrompt}
                    className="panvas-control px-3 py-1.5 text-xs font-medium focus-ring"
                  >
                    Continue locally
                  </button>
                </div>}
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}
