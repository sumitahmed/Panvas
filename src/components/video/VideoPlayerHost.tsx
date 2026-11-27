import React, { useEffect, useRef, useState } from 'react';
import {
  Columns2,
  GripHorizontal,
  Link2,
  Maximize2,
  Minimize2,
  Upload,
  Video,
  X,
} from 'lucide-react';
import { LectureVideoPlayer } from './LectureVideoPlayer';
import {
  createLocalVideo,
  createYouTubeVideo,
  ensureVideoBackupRegistered,
  getVideo,
} from '@/services/videoService';
import { useUIStore } from '@/stores/uiStore';
import { useWorkspaceStore } from '@/stores/workspaceStore';

interface OpenVideoPlayerDetail {
  videoId?: string;
  mode?: 'floating' | 'add-modal';
  notebookId?: string;
  sectionId?: string;
}

interface SeekVideoTimestampDetail {
  videoId?: string;
  timeSec: number;
}

interface InsertTimestampNoteDetail {
  videoId: string;
  videoTitle: string;
  timeSec: number;
  formatted: string;
  label?: string;
}

export function VideoPlayerHost(): React.ReactElement | null {
  const showToast = useUIStore((s) => s.showToast);

  const [floatingVideoId, setFloatingVideoId] = useState<string | null>(null);
  const [floatingTitle, setFloatingTitle] = useState<string>('Lecture Video');
  const [minimized, setMinimized] = useState(false);
  const [offset, setOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 });

  // Add Lecture Modal state
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [addScope, setAddScope] = useState<{ notebookId?: string; sectionId?: string }>({});
  const [youtubeUrl, setYoutubeUrl] = useState('');
  const [youtubeTitle, setYoutubeTitle] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const dragRef = useRef<{
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  } | null>(null);

  useEffect(() => {
    ensureVideoBackupRegistered();
  }, []);

  useEffect(() => {
    if (!floatingVideoId) return;
    let cancelled = false;
    void getVideo(floatingVideoId).then((rec) => {
      if (!cancelled && rec) setFloatingTitle(rec.title);
    });
    return () => {
      cancelled = true;
    };
  }, [floatingVideoId]);

  useEffect(() => {
    const onOpenPlayer = (event: Event) => {
      const detail = (event as CustomEvent<OpenVideoPlayerDetail>).detail ?? {};
      if (detail.mode === 'add-modal' || !detail.videoId) {
        setAddScope({ notebookId: detail.notebookId, sectionId: detail.sectionId });
        setAddModalOpen(true);
        return;
      }
      setFloatingVideoId(detail.videoId);
      setMinimized(false);
    };

    const onSeekTimestamp = (event: Event) => {
      const detail = (event as CustomEvent<SeekVideoTimestampDetail>).detail;
      if (!detail || typeof detail.timeSec !== 'number') return;
      if (!detail.videoId) return;
      // If an embedded or floating player for this video is already mounted, it handles the event directly.
      const mounted = document.querySelector(`[data-panvas-video-id="${CSS.escape(detail.videoId)}"]`);
      if (mounted) return;
      setFloatingVideoId(detail.videoId);
      setMinimized(false);
      window.setTimeout(() => {
        window.dispatchEvent(
          new CustomEvent('panvas:seek-video-timestamp', {
            detail: { videoId: detail.videoId, timeSec: detail.timeSec },
          }),
        );
      }, 120);
    };

    const onInsertTimestampNote = (event: Event) => {
      const detail = (event as CustomEvent<InsertTimestampNoteDetail>).detail;
      if (!detail?.formatted) return;
      const active = document.activeElement as HTMLElement | null;
      if (
        active &&
        (active.isContentEditable ||
          active.closest('.ProseMirror') ||
          active instanceof HTMLTextAreaElement ||
          active instanceof HTMLInputElement)
      ) {
        try {
          if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) {
            const start = active.selectionStart ?? active.value.length;
            const end = active.selectionEnd ?? active.value.length;
            const next = `${active.value.slice(0, start)}${detail.formatted} ${active.value.slice(end)}`;
            active.value = next;
            active.dispatchEvent(new Event('input', { bubbles: true }));
          } else {
            document.execCommand('insertText', false, `${detail.formatted} `);
          }
        } catch {
          // Clipboard already contains the formatted timestamp from LectureVideoPlayer
        }
      }
    };

    window.addEventListener('panvas:open-video-player', onOpenPlayer);
    window.addEventListener('panvas:seek-video-timestamp', onSeekTimestamp);
    window.addEventListener('panvas:insert-timestamp-note', onInsertTimestampNote);
    return () => {
      window.removeEventListener('panvas:open-video-player', onOpenPlayer);
      window.removeEventListener('panvas:seek-video-timestamp', onSeekTimestamp);
      window.removeEventListener('panvas:insert-timestamp-note', onInsertTimestampNote);
    };
  }, []);

  const clampOffset = (next: { x: number; y: number }): { x: number; y: number } => {
    if (typeof window === 'undefined') return next;
    const minX = Math.min(0, -(window.innerWidth - 220));
    const minY = Math.min(0, -(window.innerHeight - 160));
    return {
      x: Math.min(16, Math.max(minX, next.x)),
      y: Math.min(16, Math.max(minY, next.y)),
    };
  };

  useEffect(() => {
    if (!floatingVideoId) return;
    const handleResize = () => {
      setOffset((prev) => clampOffset(prev));
    };
    handleResize();
    window.addEventListener('resize', handleResize, { passive: true });
    return () => window.removeEventListener('resize', handleResize);
  }, [floatingVideoId]);

  const beginDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button')) return;
    e.preventDefault();
    const target = e.currentTarget;
    try {
      target.setPointerCapture?.(e.pointerId);
    } catch {
      // Ignore synthetic pointer errors
    }
    dragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      origX: offset.x,
      origY: offset.y,
    };

    const onMove = (moveEvent: PointerEvent) => {
      if (!dragRef.current) return;
      const dx = moveEvent.clientX - dragRef.current.startX;
      const dy = moveEvent.clientY - dragRef.current.startY;
      setOffset(
        clampOffset({
          x: dragRef.current.origX + dx,
          y: dragRef.current.origY + dy,
        }),
      );
    };

    const onUp = () => {
      dragRef.current = null;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const dockToSplit = (videoId: string) => {
    window.dispatchEvent(
      new CustomEvent('panvas:open-in-split', {
        detail: {
          target: { kind: 'video', id: videoId, title: floatingTitle },
        },
      }),
    );
    setFloatingVideoId(null);
  };

  const handleAddYouTubeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const wsId = useWorkspaceStore.getState().activeWorkspaceId;
    if (!wsId) {
      showToast('Select a workspace first.', 'info');
      return;
    }
    setSubmitting(true);
    try {
      const created = await createYouTubeVideo({
        workspaceId: wsId,
        url: youtubeUrl,
        title: youtubeTitle || undefined,
        notebookId: addScope.notebookId ?? null,
        sectionId: addScope.sectionId ?? null,
      });
      setYoutubeUrl('');
      setYoutubeTitle('');
      setAddModalOpen(false);
      setFloatingVideoId(created.id);
      setMinimized(false);
      showToast(`Added "${created.title}".`, 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Invalid YouTube URL.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleLocalFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    const wsId = useWorkspaceStore.getState().activeWorkspaceId;
    if (!file || !wsId) return;
    try {
      const res = await createLocalVideo({
        workspaceId: wsId,
        file,
        notebookId: addScope.notebookId ?? null,
        sectionId: addScope.sectionId ?? null,
      });
      setAddModalOpen(false);
      setFloatingVideoId(res.video.id);
      setMinimized(false);
      showToast(res.sizeWarning ? res.sizeWarning : `Added "${res.video.title}".`, res.sizeWarning ? 'info' : 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Could not load video.', 'error');
    }
  };

  return (
    <>
      {addModalOpen && (
        <div className="panvas-layer-modal panvas-modal-wrap" role="presentation">
          <button
            type="button"
            className="panvas-dialog-backdrop absolute inset-0"
            onClick={() => setAddModalOpen(false)}
            aria-label="Close add lecture video modal"
          />
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="add-video-dialog-title"
            className="panvas-dialog relative z-10 w-full max-w-md max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain rounded-2xl border border-panvas-border-default bg-panvas-bg-elevated p-5 shadow-2xl"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 id="add-video-dialog-title" className="text-base font-semibold text-panvas-text-primary">
                  Add Lecture Video
                </h2>
                <p className="mt-0.5 text-xs text-panvas-text-tertiary">
                  Import a local .mp4/.webm recording or link a YouTube lecture.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setAddModalOpen(false)}
                aria-label="Close dialog"
                className="panvas-modal-close focus-ring"
              >
                <X size={15} />
              </button>
            </div>

            <form onSubmit={(e) => void handleAddYouTubeSubmit(e)} className="mt-4 space-y-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-panvas-text-secondary" htmlFor="host-yt-url">
                  YouTube URL
                </label>
                <div className="relative">
                  <Link2 size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-panvas-text-tertiary" />
                  <input
                    id="host-yt-url"
                    type="url"
                    value={youtubeUrl}
                    onChange={(e) => setYoutubeUrl(e.target.value)}
                    placeholder="https://www.youtube.com/watch?v=..."
                    required
                    className="h-9 w-full rounded-lg border border-panvas-border-subtle bg-panvas-bg-secondary pl-8 pr-3 text-xs text-panvas-text-primary placeholder:text-panvas-text-tertiary focus-ring"
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-panvas-text-secondary" htmlFor="host-yt-title">
                  Title (optional)
                </label>
                <input
                  id="host-yt-title"
                  type="text"
                  value={youtubeTitle}
                  onChange={(e) => setYoutubeTitle(e.target.value)}
                  placeholder="e.g. Lecture 4 — Eigenvalues"
                  className="h-9 w-full rounded-lg border border-panvas-border-subtle bg-panvas-bg-secondary px-3 text-xs text-panvas-text-primary placeholder:text-panvas-text-tertiary focus-ring"
                />
              </div>
              <button
                type="submit"
                disabled={submitting || !youtubeUrl.trim()}
                className="w-full rounded-lg bg-panvas-accent-blue py-2 text-xs font-medium text-white hover:opacity-90 focus-ring disabled:opacity-50"
              >
                {submitting ? 'Adding…' : 'Open YouTube Lecture'}
              </button>
            </form>

            <div className="my-4 flex items-center gap-2 text-[11px] text-panvas-text-tertiary">
              <span className="h-px flex-1 bg-panvas-border-subtle" />
              <span>or</span>
              <span className="h-px flex-1 bg-panvas-border-subtle" />
            </div>

            <input
              ref={fileInputRef}
              type="file"
              accept="video/mp4,video/webm,video/ogg"
              onChange={handleLocalFileChange}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="flex w-full items-center justify-center gap-2 rounded-lg border border-panvas-border-default bg-panvas-bg-secondary py-2 text-xs font-medium text-panvas-text-primary hover:bg-panvas-bg-hover focus-ring"
            >
              <Upload size={14} />
              <span>Choose Local Video File (.mp4, .webm)</span>
            </button>
          </section>
        </div>
      )}

      {floatingVideoId && (
        <aside
          aria-label="Floating lecture video player"
          style={{ transform: `translate3d(${offset.x}px, ${offset.y}px, 0)` }}
          className={`pointer-events-auto fixed bottom-4 right-3 sm:right-4 z-40 flex flex-col overflow-hidden rounded-xl border border-panvas-border-default bg-panvas-bg-elevated shadow-2xl ${
            minimized
              ? 'w-72 max-w-[calc(100vw-1.5rem)]'
              : 'w-[min(360px,calc(100vw-1.5rem))] max-h-[min(520px,calc(100dvh-5rem))]'
          }`}
        >
          <div
            onPointerDown={beginDrag}
            className="flex h-9 cursor-grab select-none items-center justify-between gap-2 border-b border-panvas-border-subtle bg-panvas-bg-secondary px-2.5 active:cursor-grabbing"
          >
            <div className="flex min-w-0 items-center gap-1.5">
              <GripHorizontal size={13} className="flex-shrink-0 text-panvas-text-tertiary" />
              <Video size={13} className="flex-shrink-0 text-panvas-accent-blue" />
              <span className="truncate text-xs font-medium text-panvas-text-primary">
                {floatingTitle}
              </span>
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => dockToSplit(floatingVideoId)}
                aria-label="Dock video to Split View"
                title="Dock to Split View"
                className="inline-flex h-6 w-6 items-center justify-center rounded text-panvas-text-secondary hover:bg-panvas-bg-hover hover:text-panvas-text-primary focus-ring"
              >
                <Columns2 size={12} />
              </button>
              <button
                type="button"
                onClick={() => setMinimized((m) => !m)}
                aria-label={minimized ? 'Expand mini-player' : 'Minimize mini-player'}
                title={minimized ? 'Expand' : 'Minimize'}
                className="inline-flex h-6 w-6 items-center justify-center rounded text-panvas-text-secondary hover:bg-panvas-bg-hover hover:text-panvas-text-primary focus-ring"
              >
                {minimized ? <Maximize2 size={12} /> : <Minimize2 size={12} />}
              </button>
              <button
                type="button"
                onClick={() => setFloatingVideoId(null)}
                aria-label="Close floating player"
                title="Close"
                className="inline-flex h-6 w-6 items-center justify-center rounded text-panvas-text-secondary hover:bg-panvas-bg-hover hover:text-panvas-accent-rose focus-ring"
              >
                <X size={12} />
              </button>
            </div>
          </div>

          {!minimized && (
            <div className="min-h-0 flex-1 overflow-hidden">
              <LectureVideoPlayer
                videoId={floatingVideoId}
                mode="floating"
                onClose={() => setFloatingVideoId(null)}
                onRequestSplit={dockToSplit}
              />
            </div>
          )}
        </aside>
      )}
    </>
  );
}

export default VideoPlayerHost;
