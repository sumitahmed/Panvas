import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Columns2,
  Film,
  Link2,
  Pencil,
  PictureInPicture2,
  Plus,
  Search,
  Trash2,
  Upload,
  Video,
  X,
} from 'lucide-react';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import type { LectureVideoRecord, VideoTimestampNote } from '@/lib/videoDb';
import { formatVideoTimestamp } from '@/lib/videoUtils';
import {
  createLocalVideo,
  createYouTubeVideo,
  deleteVideo,
  listTimestampsForWorkspace,
  listVideos,
  renameVideo,
  subscribeVideos,
} from '@/services/videoService';
import { useUIStore } from '@/stores/uiStore';
import { useWorkspaceStore } from '@/stores/workspaceStore';

function formatFileSize(bytes?: number): string {
  if (!bytes || !Number.isFinite(bytes)) return '';
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(0)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function VideoLibraryView(): React.ReactElement {
  const activeWorkspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
  const showToast = useUIStore((s) => s.showToast);

  const [videos, setVideos] = useState<LectureVideoRecord[]>([]);
  const [noteCounts, setNoteCounts] = useState<Map<string, number>>(new Map());
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');

  // Add YouTube form
  const [youtubeUrl, setYoutubeUrl] = useState('');
  const [youtubeTitle, setYoutubeTitle] = useState('');
  const [addingYoutube, setAddingYoutube] = useState(false);
  const [sizeNotice, setSizeNotice] = useState<string | null>(null);

  // Rename & delete state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState('');
  const [confirmDelete, setConfirmDelete] = useState<LectureVideoRecord | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const refresh = useCallback(async () => {
    if (!activeWorkspaceId) {
      setVideos([]);
      setNoteCounts(new Map());
      setLoading(false);
      return;
    }
    const [list, notes] = await Promise.all([
      listVideos(activeWorkspaceId),
      listTimestampsForWorkspace(activeWorkspaceId),
    ]);
    const counts = new Map<string, number>();
    for (const n of notes as VideoTimestampNote[]) {
      counts.set(n.videoId, (counts.get(n.videoId) ?? 0) + 1);
    }
    setVideos(list);
    setNoteCounts(counts);
    setLoading(false);
  }, [activeWorkspaceId]);

  useEffect(() => {
    void refresh();
    return subscribeVideos(() => {
      void refresh();
    });
  }, [refresh]);

  const filteredVideos = useMemo(() => {
    const q = searchQuery.trim().toLocaleLowerCase();
    if (!q) return videos;
    return videos.filter(
      (v) =>
        v.title.toLocaleLowerCase().includes(q) ||
        (v.fileName ?? '').toLocaleLowerCase().includes(q) ||
        (v.youtubeId ?? '').toLocaleLowerCase().includes(q),
    );
  }, [searchQuery, videos]);

  const handleAddYouTube = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeWorkspaceId) {
      showToast('Select a workspace first.', 'info');
      return;
    }
    setAddingYoutube(true);
    try {
      const created = await createYouTubeVideo({
        workspaceId: activeWorkspaceId,
        url: youtubeUrl,
        title: youtubeTitle || undefined,
      });
      setYoutubeUrl('');
      setYoutubeTitle('');
      showToast(`Added "${created.title}".`, 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Invalid YouTube URL.', 'error');
    } finally {
      setAddingYoutube(false);
    }
  };

  const handleUploadLocal = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || !activeWorkspaceId) return;
    try {
      const res = await createLocalVideo({
        workspaceId: activeWorkspaceId,
        file,
      });
      if (res.sizeWarning) {
        setSizeNotice(res.sizeWarning);
      } else {
        setSizeNotice(null);
      }
      showToast(`Added "${res.video.title}".`, 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Could not import local video.', 'error');
    }
  };

  const commitRename = async (videoId: string) => {
    try {
      await renameVideo(videoId, editingTitle);
      setEditingId(null);
      showToast('Video renamed.', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Rename failed.', 'error');
    }
  };

  const openFloating = (video: LectureVideoRecord) => {
    window.dispatchEvent(
      new CustomEvent('panvas:open-video-player', {
        detail: { videoId: video.id, mode: 'floating' },
      }),
    );
  };

  const openInSplit = (video: LectureVideoRecord) => {
    window.dispatchEvent(
      new CustomEvent('panvas:open-in-split', {
        detail: {
          target: { kind: 'video', id: video.id, title: video.title },
        },
      }),
    );
  };

  return (
    <div className="mt-2 space-y-5">
      {/* Add Lecture Bar */}
      <div className="rounded-xl border border-panvas-border-subtle bg-panvas-bg-elevated p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-panvas-text-primary">Add Lecture Video</h2>
            <p className="text-xs text-panvas-text-tertiary">
              Watch local .mp4/.webm recordings or privacy-enhanced YouTube lectures side-by-side with your notes.
            </p>
          </div>
          <div>
            <input
              ref={fileInputRef}
              type="file"
              accept="video/mp4,video/webm,video/ogg"
              onChange={handleUploadLocal}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={!activeWorkspaceId}
              className="inline-flex items-center gap-1.5 rounded-lg border border-panvas-border-default bg-panvas-bg-secondary px-3 py-1.5 text-xs font-medium text-panvas-text-primary hover:bg-panvas-bg-hover focus-ring disabled:opacity-50"
            >
              <Upload size={14} />
              <span>Upload Local Video (.mp4, .webm)</span>
            </button>
          </div>
        </div>

        <form onSubmit={(e) => void handleAddYouTube(e)} className="mt-3 flex flex-wrap items-center gap-2">
          <div className="relative min-w-[220px] flex-1">
            <Link2 size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-panvas-text-tertiary" />
            <input
              type="url"
              value={youtubeUrl}
              onChange={(e) => setYoutubeUrl(e.target.value)}
              placeholder="Paste YouTube lecture URL (youtube.com/watch?v=… or youtu.be/…)"
              aria-label="YouTube lecture URL"
              required
              className="h-9 w-full rounded-lg border border-panvas-border-subtle bg-panvas-bg-secondary pl-8 pr-3 text-xs text-panvas-text-primary placeholder:text-panvas-text-tertiary focus-ring"
            />
          </div>
          <input
            type="text"
            value={youtubeTitle}
            onChange={(e) => setYoutubeTitle(e.target.value)}
            placeholder="Optional lecture title"
            aria-label="Optional lecture title"
            className="h-9 w-full sm:w-52 rounded-lg border border-panvas-border-subtle bg-panvas-bg-secondary px-3 text-xs text-panvas-text-primary placeholder:text-panvas-text-tertiary focus-ring"
          />
          <button
            type="submit"
            disabled={addingYoutube || !activeWorkspaceId || !youtubeUrl.trim()}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-panvas-accent-blue px-3.5 text-xs font-medium text-white hover:opacity-90 focus-ring disabled:opacity-50"
          >
            <Plus size={14} />
            <span>Add YouTube</span>
          </button>
        </form>

        {sizeNotice && (
          <div
            role="status"
            className="mt-3 flex items-center justify-between gap-2 rounded-lg border border-panvas-border-default bg-panvas-bg-secondary px-3 py-2 text-xs text-panvas-text-secondary"
          >
            <span>{sizeNotice}</span>
            <button
              type="button"
              onClick={() => setSizeNotice(null)}
              aria-label="Dismiss storage notice"
              className="rounded p-0.5 text-panvas-text-tertiary hover:text-panvas-text-primary focus-ring"
            >
              <X size={13} />
            </button>
          </div>
        )}
      </div>

      {/* Search & Count */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <label className="relative flex-1 max-w-sm">
          <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-panvas-text-tertiary" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Filter lecture videos…"
            aria-label="Filter lecture videos"
            className="h-8 w-full rounded-lg border border-panvas-border-subtle bg-panvas-bg-elevated pl-8 pr-3 text-xs text-panvas-text-primary placeholder:text-panvas-text-tertiary focus-ring"
          />
        </label>
        <span className="font-mono text-xs tabular-nums text-panvas-text-tertiary">
          {filteredVideos.length} {filteredVideos.length === 1 ? 'lecture' : 'lectures'}
        </span>
      </div>

      {/* Video Grid */}
      {loading ? (
        <div className="rounded-xl border border-panvas-border-subtle bg-panvas-bg-elevated p-8 text-center text-xs text-panvas-text-tertiary">
          Loading lecture videos…
        </div>
      ) : filteredVideos.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-xl border border-panvas-border-subtle bg-panvas-bg-elevated p-10 text-center">
          <Video size={24} className="mb-2 text-panvas-text-tertiary" />
          <p className="text-sm font-medium text-panvas-text-primary">
            {videos.length === 0 ? 'No lecture videos yet' : 'No matching lecture videos'}
          </p>
          <p className="mt-1 max-w-md text-xs text-panvas-text-tertiary">
            Add a YouTube URL or upload a local .mp4/.webm recording above to take timestamped notes in Split View or Floating PiP.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {filteredVideos.map((video) => {
            const notesCount = noteCounts.get(video.id) ?? 0;
            const isEditing = editingId === video.id;
            const sizeText = formatFileSize(video.fileSizeBytes);
            return (
              <article
                key={video.id}
                className="flex flex-col justify-between rounded-xl border border-panvas-border-subtle bg-panvas-bg-elevated p-4 transition-colors hover:border-panvas-border-default"
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1 rounded-full border border-panvas-border-subtle bg-panvas-bg-secondary px-2 py-0.5 text-[10px] font-medium text-panvas-text-secondary">
                      {video.sourceType === 'youtube' ? <Film size={11} /> : <Video size={11} />}
                      <span>{video.sourceType === 'youtube' ? 'YouTube' : 'Local Video'}</span>
                    </span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingId(video.id);
                          setEditingTitle(video.title);
                        }}
                        aria-label={`Rename ${video.title}`}
                        title="Rename"
                        className="inline-flex h-6 w-6 items-center justify-center rounded text-panvas-text-tertiary hover:bg-panvas-bg-hover hover:text-panvas-text-primary focus-ring"
                      >
                        <Pencil size={12} />
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDelete(video)}
                        aria-label={`Delete ${video.title}`}
                        title="Delete"
                        className="inline-flex h-6 w-6 items-center justify-center rounded text-panvas-text-tertiary hover:bg-panvas-bg-hover hover:text-panvas-accent-rose focus-ring"
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  </div>

                  {isEditing ? (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        void commitRename(video.id);
                      }}
                      className="mt-2.5 flex items-center gap-1.5"
                    >
                      <input
                        type="text"
                        value={editingTitle}
                        onChange={(e) => setEditingTitle(e.target.value)}
                        autoFocus
                        aria-label="Edit video title"
                        className="h-7 flex-1 rounded border border-panvas-border-default bg-panvas-bg-secondary px-2 text-xs text-panvas-text-primary focus-ring"
                      />
                      <button
                        type="submit"
                        aria-label="Save video title"
                        className="inline-flex h-7 w-7 items-center justify-center rounded border border-panvas-accent-blue/30 bg-panvas-accent-blue/10 text-panvas-accent-blue hover:bg-panvas-accent-blue/20 focus-ring"
                      >
                        <Check size={12} />
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingId(null)}
                        aria-label="Cancel rename"
                        className="inline-flex h-7 w-7 items-center justify-center rounded border border-panvas-border-subtle bg-panvas-bg-secondary text-panvas-text-secondary hover:bg-panvas-bg-hover focus-ring"
                      >
                        <X size={12} />
                      </button>
                    </form>
                  ) : (
                    <h3 className="mt-2.5 line-clamp-2 text-sm font-semibold text-panvas-text-primary">
                      {video.title}
                    </h3>
                  )}

                  <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-panvas-text-tertiary">
                    <span className="font-mono tabular-nums">
                      {video.lastPositionSec > 0
                        ? `Resume at ${formatVideoTimestamp(video.lastPositionSec)}`
                        : 'Not started'}
                    </span>
                    <span className="font-mono tabular-nums">
                      {notesCount} {notesCount === 1 ? 'note' : 'notes'}
                    </span>
                    {sizeText && <span className="font-mono tabular-nums">{sizeText}</span>}
                  </div>
                </div>

                <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-panvas-border-subtle pt-3">
                  <button
                    type="button"
                    onClick={() => openFloating(video)}
                    className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-panvas-border-default bg-panvas-bg-secondary px-2.5 py-1.5 text-xs font-medium text-panvas-text-primary hover:bg-panvas-bg-hover focus-ring"
                  >
                    <PictureInPicture2 size={13} />
                    <span>Play Floating (PiP)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => openInSplit(video)}
                    className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-panvas-accent-blue/30 bg-panvas-accent-blue/10 px-2.5 py-1.5 text-xs font-medium text-panvas-accent-blue hover:bg-panvas-accent-blue/15 focus-ring"
                  >
                    <Columns2 size={13} />
                    <span>Open in Split View</span>
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {confirmDelete && (
        <ConfirmDialog
          open
          title="Delete lecture video?"
          description={`“${confirmDelete.title}” and its timestamp bookmarks will be removed from this workspace.`}
          confirmLabel="Delete Video"
          onCancel={() => setConfirmDelete(null)}
          onConfirm={async () => {
            await deleteVideo(confirmDelete.id);
            showToast(`Deleted "${confirmDelete.title}".`, 'success');
            setConfirmDelete(null);
          }}
        />
      )}
    </div>
  );
}

export default VideoLibraryView;
