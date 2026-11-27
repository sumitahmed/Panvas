import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookmarkPlus,
  Columns2,
  Copy,
  Pause,
  PictureInPicture2,
  Play,
  RotateCcw,
  RotateCw,
  Trash2,
  Upload,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  acquireVideoObjectUrl,
  releaseVideoObjectUrl,
  type LectureVideoRecord,
  type VideoTimestampNote,
} from '@/lib/videoDb';
import {
  PLAYBACK_SPEEDS,
  buildSafeYouTubeEmbedUrl,
  clampPlaybackRate,
  formatTimestampNoteLine,
  formatVideoTimestamp,
  parseVideoTimestamp,
} from '@/lib/videoUtils';
import {
  addTimestampNote,
  deleteTimestampNote,
  getVideo,
  listTimestamps,
  relinkLocalVideoBlob,
  subscribeVideos,
  updateVideoProgress,
} from '@/services/videoService';
import { useUIStore } from '@/stores/uiStore';
import { useWorkspaceStore } from '@/stores/workspaceStore';

export interface LectureVideoPlayerProps {
  videoId: string;
  mode: 'embedded' | 'floating';
  onClose?: () => void;
  onRequestSplit?: (videoId: string) => void;
}

const PROGRESS_DEBOUNCE_MS = 2000;
const UI_TICK_THROTTLE_MS = 250;

export function LectureVideoPlayer({
  videoId,
  mode,
  onClose,
  onRequestSplit,
}: LectureVideoPlayerProps): React.ReactElement {
  const showToast = useUIStore((s) => s.showToast);
  const [video, setVideo] = useState<LectureVideoRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [timestamps, setTimestamps] = useState<VideoTimestampNote[]>([]);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTimeSec, setCurrentTimeSec] = useState(0);
  const [durationSec, setDurationSec] = useState(0);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [isMuted, setIsMuted] = useState(false);
  const [isNativePip, setIsNativePip] = useState(false);
  const [noteLabel, setNoteLabel] = useState('');
  const [manualTimeInput, setManualTimeInput] = useState('');

  const videoElRef = useRef<HTMLVideoElement | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const relinkInputRef = useRef<HTMLInputElement | null>(null);

  const initialSeekDoneRef = useRef(false);
  const initialStartSecRef = useRef<number | undefined>(undefined);
  const lastUiTickMsRef = useRef(0);
  const progressTimerRef = useRef<number | null>(null);
  const pendingProgressRef = useRef<{
    videoId: string;
    lastPositionSec: number;
    durationSec?: number;
    playbackRate: number;
  } | null>(null);
  const currentTimeRef = useRef(0);
  const durationRef = useRef(0);
  const playbackRateRef = useRef(1);

  currentTimeRef.current = currentTimeSec;
  durationRef.current = durationSec;
  playbackRateRef.current = playbackRate;

  const flushProgress = useCallback(() => {
    if (progressTimerRef.current !== null) {
      window.clearTimeout(progressTimerRef.current);
      progressTimerRef.current = null;
    }
    const pending = pendingProgressRef.current;
    if (!pending) return;
    pendingProgressRef.current = null;
    void updateVideoProgress(pending.videoId, {
      lastPositionSec: pending.lastPositionSec,
      durationSec: pending.durationSec,
      playbackRate: pending.playbackRate,
    });
  }, []);

  const scheduleProgressSave = useCallback(
    (nextPos: number, nextDuration?: number, nextRate?: number) => {
      pendingProgressRef.current = {
        videoId,
        lastPositionSec: Math.max(0, nextPos),
        durationSec: nextDuration && nextDuration > 0 ? nextDuration : durationRef.current || undefined,
        playbackRate: nextRate ?? playbackRateRef.current,
      };
      if (progressTimerRef.current !== null) {
        window.clearTimeout(progressTimerRef.current);
      }
      progressTimerRef.current = window.setTimeout(() => {
        flushProgress();
      }, PROGRESS_DEBOUNCE_MS);
    },
    [flushProgress, videoId],
  );

  useEffect(() => {
    let cancelled = false;
    initialSeekDoneRef.current = false;
    initialStartSecRef.current = undefined;
    setLoading(true);

    const load = async () => {
      const [rec, notes] = await Promise.all([getVideo(videoId), listTimestamps(videoId)]);
      if (cancelled) return;
      setVideo(rec ?? null);
      setTimestamps(notes);
      if (rec) {
        initialStartSecRef.current = rec.lastPositionSec;
        setCurrentTimeSec(rec.lastPositionSec || 0);
        setDurationSec(rec.durationSec || 0);
        setPlaybackRate(clampPlaybackRate(rec.playbackRate || 1));
      }
      setLoading(false);
    };

    void load();
    const unsub = subscribeVideos(() => {
      void Promise.all([getVideo(videoId), listTimestamps(videoId)]).then(([rec, notes]) => {
        if (cancelled) return;
        if (rec) {
          setVideo((prev) => {
            if (
              prev &&
              prev.id === rec.id &&
              prev.sourceType === 'local-blob' &&
              rec.sourceType === 'local-blob' &&
              prev.fileName === rec.fileName &&
              prev.fileSizeBytes === rec.fileSizeBytes &&
              prev.blob
            ) {
              return { ...rec, blob: prev.blob };
            }
            return rec;
          });
        }
        setTimestamps(notes);
      });
    });

    return () => {
      cancelled = true;
      unsub();
      flushProgress();
    };
  }, [flushProgress, videoId]);

  // Ref-counted Object URL lifecycle for local blob playback
  const [localObjectUrl, setLocalObjectUrl] = useState('');
  const videoBlob = video?.sourceType === 'local-blob' ? video.blob : undefined;

  useEffect(() => {
    if (!video?.id || !videoBlob) {
      setLocalObjectUrl('');
      return;
    }
    const activeVideoId = video.id;
    const url = acquireVideoObjectUrl(activeVideoId, videoBlob);
    setLocalObjectUrl(url);
    return () => {
      releaseVideoObjectUrl(activeVideoId);
    };
  }, [video?.id, videoBlob]);

  // Send YouTube IFrame API command
  const sendYouTubeCommand = useCallback((func: string, args: unknown[] = []) => {
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    try {
      win.postMessage(JSON.stringify({ event: 'command', func, args }), '*');
    } catch {
      // Ignore cross-origin postMessage errors
    }
  }, []);

  const seekToTime = useCallback(
    (targetSec: number) => {
      const clamped = Math.max(0, Number.isFinite(targetSec) ? targetSec : 0);
      setCurrentTimeSec(clamped);
      if (video?.sourceType === 'local-blob' && videoElRef.current) {
        const maxDur = Number.isFinite(videoElRef.current.duration)
          ? videoElRef.current.duration
          : clamped;
        const bounded = Math.min(clamped, maxDur || clamped);
        videoElRef.current.currentTime = bounded;
        setCurrentTimeSec(bounded);
        scheduleProgressSave(bounded);
      } else if (video?.sourceType === 'youtube') {
        sendYouTubeCommand('seekTo', [clamped, true]);
        scheduleProgressSave(clamped);
      }
    },
    [scheduleProgressSave, sendYouTubeCommand, video?.sourceType],
  );

  // Listen for global timestamp seek events
  useEffect(() => {
    const handleSeekEvent = (event: Event) => {
      const detail = (event as CustomEvent<{ videoId?: string; timeSec: number }>).detail;
      if (!detail || typeof detail.timeSec !== 'number') return;
      if (detail.videoId && detail.videoId !== videoId) return;
      seekToTime(detail.timeSec);
    };
    window.addEventListener('panvas:seek-video-timestamp', handleSeekEvent);
    return () => window.removeEventListener('panvas:seek-video-timestamp', handleSeekEvent);
  }, [seekToTime, videoId]);

  // Listen for YouTube postMessage time updates when available
  useEffect(() => {
    if (video?.sourceType !== 'youtube') return;
    const handleMessage = (event: MessageEvent) => {
      if (
        event.origin !== 'https://www.youtube-nocookie.com' &&
        event.origin !== 'https://www.youtube.com'
      ) {
        return;
      }
      let payload: unknown = event.data;
      if (typeof payload === 'string') {
        try {
          payload = JSON.parse(payload);
        } catch {
          return;
        }
      }
      if (!payload || typeof payload !== 'object') return;
      const info = (payload as { info?: { currentTime?: unknown; duration?: unknown; playerState?: unknown } }).info;
      if (!info) return;

      const nowMs = performance.now();
      if (typeof info.currentTime === 'number' && Number.isFinite(info.currentTime)) {
        if (nowMs - lastUiTickMsRef.current >= UI_TICK_THROTTLE_MS) {
          lastUiTickMsRef.current = nowMs;
          setCurrentTimeSec(info.currentTime);
        }
        scheduleProgressSave(
          info.currentTime,
          typeof info.duration === 'number' ? info.duration : undefined,
        );
      }
      if (typeof info.duration === 'number' && Number.isFinite(info.duration) && info.duration > 0) {
        setDurationSec(info.duration);
      }
      if (typeof info.playerState === 'number') {
        setIsPlaying(info.playerState === 1);
        if (info.playerState === 2 || info.playerState === 0) {
          flushProgress();
        }
      }
    };
    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [flushProgress, scheduleProgressSave, video?.sourceType]);

  // Fallback elapsed clock for YouTube when iframe infoDelivery isn't firing
  useEffect(() => {
    if (video?.sourceType !== 'youtube' || !isPlaying) return;
    const interval = window.setInterval(() => {
      setCurrentTimeSec((prev) => {
        const next = prev + playbackRateRef.current;
        scheduleProgressSave(next);
        return next;
      });
    }, 1000);
    return () => window.clearInterval(interval);
  }, [isPlaying, scheduleProgressSave, video?.sourceType]);

  // Track native Picture-in-Picture state
  useEffect(() => {
    const el = videoElRef.current;
    if (!el) return;
    const onEnter = () => setIsNativePip(true);
    const onLeave = () => setIsNativePip(false);
    el.addEventListener('enterpictureinpicture', onEnter);
    el.addEventListener('leavepictureinpicture', onLeave);
    return () => {
      el.removeEventListener('enterpictureinpicture', onEnter);
      el.removeEventListener('leavepictureinpicture', onLeave);
    };
  }, [localObjectUrl]);

  const togglePlayPause = () => {
    if (!video) return;
    if (video.sourceType === 'local-blob' && videoElRef.current) {
      if (videoElRef.current.paused) {
        void videoElRef.current.play();
      } else {
        videoElRef.current.pause();
      }
    } else if (video.sourceType === 'youtube') {
      if (isPlaying) {
        sendYouTubeCommand('pauseVideo');
        setIsPlaying(false);
        flushProgress();
      } else {
        sendYouTubeCommand('playVideo');
        setIsPlaying(true);
      }
    }
  };

  const handleSpeedChange = (nextRate: number) => {
    const clamped = clampPlaybackRate(nextRate);
    setPlaybackRate(clamped);
    if (videoElRef.current) {
      videoElRef.current.playbackRate = clamped;
    }
    if (video?.sourceType === 'youtube') {
      sendYouTubeCommand('setPlaybackRate', [clamped]);
    }
    void updateVideoProgress(videoId, { playbackRate: clamped });
  };

  const handleToggleNativePip = async () => {
    if (!video) return;
    if (video.sourceType === 'youtube') {
      if (mode === 'embedded') {
        window.dispatchEvent(
          new CustomEvent('panvas:open-video-player', {
            detail: { videoId: video.id, mode: 'floating' },
          }),
        );
      } else if (onRequestSplit) {
        onRequestSplit(video.id);
      }
      return;
    }

    const el = videoElRef.current;
    if (!el) return;
    const doc = document as Document & {
      pictureInPictureEnabled?: boolean;
      pictureInPictureElement?: Element | null;
      exitPictureInPicture?: () => Promise<void>;
    };
    const pipEl = el as HTMLVideoElement & {
      requestPictureInPicture?: () => Promise<unknown>;
    };

    if (!('pictureInPictureEnabled' in document) || !doc.pictureInPictureEnabled || !pipEl.requestPictureInPicture) {
      // Fall back to floating mini-player when browser disables native PiP
      if (mode === 'embedded') {
        window.dispatchEvent(
          new CustomEvent('panvas:open-video-player', {
            detail: { videoId: video.id, mode: 'floating' },
          }),
        );
      }
      return;
    }

    try {
      if (doc.pictureInPictureElement === el && doc.exitPictureInPicture) {
        await doc.exitPictureInPicture();
      } else {
        await pipEl.requestPictureInPicture();
      }
    } catch {
      showToast('Picture-in-Picture requires active video metadata.', 'info');
    }
  };

  const resolveStampSeconds = (): number => {
    const manual = parseVideoTimestamp(manualTimeInput);
    if (manual !== null) return manual;
    return Math.max(0, Math.floor(currentTimeRef.current));
  };

  const emitInsertTimestamp = async (timeSec: number, label?: string) => {
    if (!video) return;
    const formatted = formatTimestampNoteLine(timeSec, label);
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(formatted);
      }
    } catch {
      // Clipboard may be unavailable; event still fires
    }
    window.dispatchEvent(
      new CustomEvent('panvas:insert-timestamp-note', {
        detail: {
          videoId: video.id,
          videoTitle: video.title,
          timeSec,
          formatted,
          label: label?.trim() || undefined,
        },
      }),
    );
    showToast(`Copied & inserted ${formatted}`, 'success');
  };

  const handleAddStamp = async (andInsert: boolean) => {
    if (!video) return;
    const timeSec = resolveStampSeconds();
    const wsState = useWorkspaceStore.getState();
    const label = noteLabel.trim() || `Timestamp ${formatVideoTimestamp(timeSec)}`;
    const saved = await addTimestampNote({
      videoId: video.id,
      workspaceId: video.workspaceId,
      timeSec,
      label,
      notebookId: wsState.activeNotebookId ?? video.notebookId ?? null,
      pageId: wsState.activePageId ?? null,
    });
    setNoteLabel('');
    setManualTimeInput('');
    if (andInsert) {
      await emitInsertTimestamp(saved.timeSec, saved.label);
    } else {
      showToast(`Stamped [${formatVideoTimestamp(saved.timeSec)}]`, 'success');
    }
  };

  const handleRelinkFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || !video) return;
    try {
      const updated = await relinkLocalVideoBlob(video.id, file);
      setVideo(updated);
      showToast('Local video relinked.', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Could not relink video.', 'error');
    }
  };

  const youtubeEmbedUrl = useMemo(() => {
    if (!video || video.sourceType !== 'youtube' || !video.youtubeId) return '';
    return buildSafeYouTubeEmbedUrl(video.youtubeId, initialStartSecRef.current);
  }, [video?.id, video?.sourceType, video?.youtubeId]);

  if (loading) {
    return (
      <div className="flex h-full min-h-[200px] items-center justify-center rounded-xl border border-panvas-border-subtle bg-panvas-bg-elevated p-4 text-xs text-panvas-text-tertiary">
        Loading lecture video…
      </div>
    );
  }

  if (!video) {
    return (
      <div className="flex h-full min-h-[200px] flex-col items-center justify-center gap-2 rounded-xl border border-panvas-border-subtle bg-panvas-bg-elevated p-4 text-center">
        <p className="text-sm font-medium text-panvas-text-primary">Lecture video not found</p>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-panvas-border-default bg-panvas-bg-secondary px-3 py-1.5 text-xs font-medium text-panvas-text-primary hover:bg-panvas-bg-hover focus-ring"
          >
            Close
          </button>
        )}
      </div>
    );
  }

  const isCompact = mode === 'floating';

  return (
    <div data-panvas-video-id={videoId} className="flex h-full flex-col overflow-hidden bg-panvas-bg-primary text-panvas-text-primary">
      {/* Video Surface */}
      <div className="relative flex-shrink-0 bg-black/95">
        {video.sourceType === 'youtube' && youtubeEmbedUrl ? (
          <div className="aspect-video w-full">
            <iframe
              ref={iframeRef}
              src={youtubeEmbedUrl}
              title={video.title}
              className="h-full w-full border-0"
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
              allowFullScreen
              onLoad={() => {
                try {
                  iframeRef.current?.contentWindow?.postMessage(
                    JSON.stringify({ event: 'listening', id: video.id }),
                    '*',
                  );
                } catch {
                  // Ignore
                }
              }}
            />
          </div>
        ) : localObjectUrl ? (
          <div className="aspect-video w-full">
            <video
              ref={videoElRef}
              src={localObjectUrl}
              className="h-full w-full object-contain"
              playsInline
              muted={isMuted}
              onClick={togglePlayPause}
              onLoadedMetadata={(e) => {
                const el = e.currentTarget;
                if (Number.isFinite(el.duration) && el.duration > 0) {
                  setDurationSec(el.duration);
                }
                el.playbackRate = playbackRateRef.current;
                if (!initialSeekDoneRef.current && video.lastPositionSec > 0) {
                  initialSeekDoneRef.current = true;
                  const target = Number.isFinite(el.duration)
                    ? Math.min(video.lastPositionSec, Math.max(0, el.duration - 0.5))
                    : video.lastPositionSec;
                  el.currentTime = target;
                  setCurrentTimeSec(target);
                }
              }}
              onPlay={() => setIsPlaying(true)}
              onPause={(e) => {
                setIsPlaying(false);
                const t = e.currentTarget.currentTime;
                setCurrentTimeSec(t);
                pendingProgressRef.current = {
                  videoId: video.id,
                  lastPositionSec: t,
                  durationSec: Number.isFinite(e.currentTarget.duration) ? e.currentTarget.duration : undefined,
                  playbackRate: playbackRateRef.current,
                };
                flushProgress();
              }}
              onTimeUpdate={(e) => {
                const el = e.currentTarget;
                const nowMs = performance.now();
                if (nowMs - lastUiTickMsRef.current >= UI_TICK_THROTTLE_MS) {
                  lastUiTickMsRef.current = nowMs;
                  setCurrentTimeSec(el.currentTime);
                }
                scheduleProgressSave(
                  el.currentTime,
                  Number.isFinite(el.duration) ? el.duration : undefined,
                );
              }}
            />
          </div>
        ) : (
          <div className="flex aspect-video w-full flex-col items-center justify-center gap-2 bg-panvas-bg-secondary p-4 text-center">
            <p className="text-xs font-medium text-panvas-text-primary">
              Local video file not linked on this device
            </p>
            <p className="max-w-xs text-[11px] text-panvas-text-tertiary">
              Workspace backups preserve metadata and timestamp notes. Relink{' '}
              <span className="font-mono">{video.fileName ?? 'your video file'}</span> to resume playback.
            </p>
            <input
              ref={relinkInputRef}
              type="file"
              accept="video/mp4,video/webm,video/ogg"
              onChange={handleRelinkFile}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => relinkInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-panvas-border-default bg-panvas-bg-elevated px-3 py-1.5 text-xs font-medium text-panvas-text-primary hover:bg-panvas-bg-hover focus-ring"
            >
              <Upload size={13} />
              <span>Relink local file</span>
            </button>
          </div>
        )}
      </div>

      {/* Controls Bar */}
      <div className="flex flex-col gap-2 border-b border-panvas-border-subtle bg-panvas-bg-elevated px-3 py-2">
        {video.sourceType === 'local-blob' && localObjectUrl && (
          <input
            type="range"
            aria-label="Seek video timeline"
            min={0}
            max={Math.max(1, durationSec || 1)}
            step={0.5}
            value={Math.min(currentTimeSec, Math.max(1, durationSec || 1))}
            onChange={(e) => seekToTime(Number(e.target.value))}
            className="h-1.5 w-full cursor-pointer accent-panvas-accent-blue"
          />
        )}

        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={togglePlayPause}
              aria-label={isPlaying ? 'Pause video' : 'Play video'}
              title={isPlaying ? 'Pause' : 'Play'}
              className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-panvas-border-subtle bg-panvas-bg-secondary text-panvas-text-primary hover:bg-panvas-bg-hover focus-ring"
            >
              {isPlaying ? <Pause size={13} /> : <Play size={13} />}
            </button>
            <button
              type="button"
              onClick={() => seekToTime(currentTimeRef.current - 10)}
              aria-label="Rewind 10 seconds"
              title="-10s"
              className="inline-flex h-7 items-center gap-0.5 rounded-md border border-panvas-border-subtle bg-panvas-bg-secondary px-1.5 text-[11px] font-medium text-panvas-text-secondary hover:bg-panvas-bg-hover focus-ring"
            >
              <RotateCcw size={12} />
              <span>10</span>
            </button>
            <button
              type="button"
              onClick={() => seekToTime(currentTimeRef.current + 10)}
              aria-label="Forward 10 seconds"
              title="+10s"
              className="inline-flex h-7 items-center gap-0.5 rounded-md border border-panvas-border-subtle bg-panvas-bg-secondary px-1.5 text-[11px] font-medium text-panvas-text-secondary hover:bg-panvas-bg-hover focus-ring"
            >
              <span>10</span>
              <RotateCw size={12} />
            </button>

            <span className="ml-1 font-mono text-[11px] tabular-nums text-panvas-text-secondary">
              {formatVideoTimestamp(currentTimeSec)}
              {durationSec > 0 ? ` / ${formatVideoTimestamp(durationSec)}` : ''}
            </span>
          </div>

          <div className="flex items-center gap-1">
            {video.sourceType === 'local-blob' && (
              <button
                type="button"
                onClick={() => {
                  const next = !isMuted;
                  setIsMuted(next);
                  if (videoElRef.current) videoElRef.current.muted = next;
                }}
                aria-label={isMuted ? 'Unmute video' : 'Mute video'}
                title={isMuted ? 'Unmute' : 'Mute'}
                className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-panvas-border-subtle bg-panvas-bg-secondary text-panvas-text-secondary hover:bg-panvas-bg-hover focus-ring"
              >
                {isMuted ? <VolumeX size={13} /> : <Volume2 size={13} />}
              </button>
            )}

            <label className="sr-only" htmlFor={`video-speed-${video.id}`}>
              Playback speed
            </label>
            <select
              id={`video-speed-${video.id}`}
              value={playbackRate}
              onChange={(e) => handleSpeedChange(Number(e.target.value))}
              aria-label="Playback speed"
              className="h-7 rounded-md border border-panvas-border-subtle bg-panvas-bg-secondary px-1.5 font-mono text-[11px] tabular-nums text-panvas-text-primary focus-ring"
            >
              {PLAYBACK_SPEEDS.map((speed) => (
                <option key={speed} value={speed}>
                  {speed}×
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={() => void handleToggleNativePip()}
              aria-label={
                video.sourceType === 'youtube'
                  ? mode === 'embedded'
                    ? 'Open floating mini-player'
                    : 'Dock to Split View'
                  : isNativePip
                    ? 'Exit Picture-in-Picture'
                    : 'Picture-in-Picture'
              }
              title={
                video.sourceType === 'youtube'
                  ? mode === 'embedded'
                    ? 'Float mini-player'
                    : 'Dock to Split View'
                  : 'Picture-in-Picture'
              }
              className={`inline-flex h-7 w-7 items-center justify-center rounded-md border focus-ring ${
                isNativePip
                  ? 'border-panvas-accent-blue/40 bg-panvas-accent-blue/10 text-panvas-accent-blue'
                  : 'border-panvas-border-subtle bg-panvas-bg-secondary text-panvas-text-secondary hover:bg-panvas-bg-hover'
              }`}
            >
              <PictureInPicture2 size={13} />
            </button>

            {mode === 'floating' && onRequestSplit && (
              <button
                type="button"
                onClick={() => onRequestSplit(video.id)}
                aria-label="Dock video to Split View"
                title="Dock to Split View"
                className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-panvas-border-subtle bg-panvas-bg-secondary text-panvas-text-secondary hover:bg-panvas-bg-hover focus-ring"
              >
                <Columns2 size={13} />
              </button>
            )}

            {mode === 'embedded' && onClose && (
              <button
                type="button"
                onClick={onClose}
                aria-label="Close video player"
                title="Close"
                className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-panvas-border-subtle bg-panvas-bg-secondary text-panvas-text-secondary hover:bg-panvas-bg-hover focus-ring"
              >
                <X size={13} />
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Timestamp Notes Drawer */}
      <div className="flex min-h-0 flex-1 flex-col bg-panvas-bg-primary">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleAddStamp(false);
          }}
          className="flex flex-wrap items-center gap-1.5 border-b border-panvas-border-subtle px-3 py-2"
        >
          {video.sourceType === 'youtube' && (
            <input
              type="text"
              value={manualTimeInput}
              onChange={(e) => setManualTimeInput(e.target.value)}
              placeholder={formatVideoTimestamp(currentTimeSec)}
              aria-label="Override timestamp (MM:SS)"
              title="Optional MM:SS timestamp"
              className="h-7 w-16 rounded-md border border-panvas-border-subtle bg-panvas-bg-secondary px-1.5 font-mono text-[11px] tabular-nums text-panvas-text-primary placeholder:text-panvas-text-tertiary focus-ring"
            />
          )}
          <input
            type="text"
            value={noteLabel}
            onChange={(e) => setNoteLabel(e.target.value)}
            placeholder="Add lecture note at current time…"
            aria-label="Timestamp note label"
            className="h-7 min-w-[120px] flex-1 rounded-md border border-panvas-border-subtle bg-panvas-bg-secondary px-2 text-xs text-panvas-text-primary placeholder:text-panvas-text-tertiary focus-ring"
          />
          <button
            type="submit"
            className="inline-flex h-7 items-center gap-1 rounded-md border border-panvas-border-default bg-panvas-bg-secondary px-2 text-[11px] font-medium text-panvas-text-primary hover:bg-panvas-bg-hover focus-ring"
          >
            <BookmarkPlus size={12} />
            <span className="font-mono tabular-nums">
              + Stamp [{formatVideoTimestamp(resolveStampSeconds())}]
            </span>
          </button>
          <button
            type="button"
            onClick={() => void handleAddStamp(true)}
            title="Save timestamp and copy/insert into active note"
            className="inline-flex h-7 items-center gap-1 rounded-md border border-panvas-accent-blue/30 bg-panvas-accent-blue/10 px-2 text-[11px] font-medium text-panvas-accent-blue hover:bg-panvas-accent-blue/15 focus-ring"
          >
            <Copy size={11} />
            <span>{isCompact ? 'Insert' : 'Insert into Note'}</span>
          </button>
        </form>

        <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2">
          {timestamps.length === 0 ? (
            <p className="py-3 text-center text-[11px] text-panvas-text-tertiary">
              No timestamp bookmarks yet. Click <span className="font-medium">+ Stamp</span> while watching to jump back anytime.
            </p>
          ) : (
            <ul className="space-y-1.5" aria-label="Video timestamp notes">
              {timestamps.map((note) => (
                <li
                  key={note.id}
                  className="group flex items-center gap-2 rounded-lg border border-panvas-border-subtle bg-panvas-bg-elevated px-2.5 py-1.5 text-xs"
                >
                  <button
                    type="button"
                    onClick={() => seekToTime(note.timeSec)}
                    className="flex-shrink-0 rounded border border-panvas-accent-blue/30 bg-panvas-accent-blue/10 px-1.5 py-0.5 font-mono text-[11px] font-medium tabular-nums text-panvas-accent-blue hover:bg-panvas-accent-blue/20 focus-ring"
                    title={`Seek to ${formatVideoTimestamp(note.timeSec)}`}
                  >
                    [{formatVideoTimestamp(note.timeSec)}]
                  </button>
                  <button
                    type="button"
                    onClick={() => seekToTime(note.timeSec)}
                    className="min-w-0 flex-1 truncate text-left text-xs text-panvas-text-primary hover:underline focus-ring"
                  >
                    {note.label}
                  </button>
                  <button
                    type="button"
                    onClick={() => void emitInsertTimestamp(note.timeSec, note.label)}
                    aria-label={`Copy or insert ${formatVideoTimestamp(note.timeSec)} note`}
                    title="Copy & insert into note"
                    className="inline-flex h-6 w-6 items-center justify-center rounded text-panvas-text-tertiary hover:bg-panvas-bg-hover hover:text-panvas-text-primary focus-ring"
                  >
                    <Copy size={11} />
                  </button>
                  <button
                    type="button"
                    onClick={() => void deleteTimestampNote(note.id)}
                    aria-label="Delete timestamp note"
                    title="Delete timestamp"
                    className="inline-flex h-6 w-6 items-center justify-center rounded text-panvas-text-tertiary hover:bg-panvas-bg-hover hover:text-panvas-accent-rose focus-ring"
                  >
                    <Trash2 size={11} />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}

export default LectureVideoPlayer;
