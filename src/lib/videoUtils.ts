// ============================================
// Panvas — Pure Lecture Video & Timestamp Helpers
// Zero DOM / Dexie dependencies (Node-testable)
// ============================================

export const VIDEO_SOFT_SIZE_WARN_BYTES = 250 * 1024 * 1024; // 250 MiB
export const PLAYBACK_SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5] as const;

const YOUTUBE_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const ALLOWED_YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'youtu.be',
  'www.youtu.be',
  'www.youtube-nocookie.com',
]);

export interface ParsedYouTubeUrl {
  videoId: string;
  startSec?: number;
}

/** Parse YouTube `t` / `start` query parameter (e.g. `90`, `90s`, `1m30s`, `1h2m3s`). */
export function parseYouTubeTimeParam(raw: string | null | undefined): number | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;

  if (/^\d+$/.test(trimmed)) {
    const val = Number(trimmed);
    return Number.isFinite(val) && val >= 0 ? Math.floor(val) : undefined;
  }

  const match = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/i.exec(trimmed);
  if (!match) return undefined;
  const [, hRaw, mRaw, sRaw] = match;
  if (!hRaw && !mRaw && !sRaw) return undefined;

  const hours = hRaw ? Number(hRaw) : 0;
  const minutes = mRaw ? Number(mRaw) : 0;
  const seconds = sRaw ? Number(sRaw) : 0;
  const total = hours * 3600 + minutes * 60 + seconds;
  return Number.isFinite(total) && total >= 0 ? Math.floor(total) : undefined;
}

/**
 * Strictly parses a YouTube URL across watch, short-link, shorts, embed, and live formats.
 * Rejects non-HTTP(S) schemes, non-YouTube domains, and malformed video IDs.
 */
export function parseYouTubeUrl(rawUrl: string): ParsedYouTubeUrl | null {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_YOUTUBE_HOSTS.has(host)) {
    return null;
  }

  const segments = parsed.pathname.split('/').filter(Boolean);
  let candidateId: string | null = null;

  if (host === 'youtu.be' || host === 'www.youtu.be') {
    candidateId = segments[0] ?? null;
  } else if (parsed.pathname === '/watch' || parsed.pathname === '/watch/') {
    candidateId = parsed.searchParams.get('v');
  } else if (
    segments.length >= 2 &&
    (segments[0] === 'shorts' || segments[0] === 'embed' || segments[0] === 'live')
  ) {
    candidateId = segments[1];
  }

  if (!candidateId || !YOUTUBE_ID_RE.test(candidateId)) {
    return null;
  }

  const startSec = parseYouTubeTimeParam(
    parsed.searchParams.get('t') ?? parsed.searchParams.get('start'),
  );

  return startSec !== undefined && startSec > 0
    ? { videoId: candidateId, startSec }
    : { videoId: candidateId };
}

/** Builds a sanitized privacy-enhanced `youtube-nocookie.com` embed URL. */
export function buildSafeYouTubeEmbedUrl(videoId: string, startSec?: number): string {
  if (!YOUTUBE_ID_RE.test(videoId)) {
    throw new Error('Invalid YouTube video ID.');
  }
  const startParam =
    typeof startSec === 'number' && Number.isFinite(startSec) && startSec >= 1
      ? `&start=${Math.floor(startSec)}`
      : '';
  return `https://www.youtube-nocookie.com/embed/${videoId}?enablejsapi=1&rel=0&modestbranding=1${startParam}`;
}

/** Formats seconds into `MM:SS` (< 1 hour) or `H:MM:SS` (>= 1 hour). */
export function formatVideoTimestamp(seconds: number): string {
  const safe = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/** Parses `MM:SS`, `H:MM:SS`, `[MM:SS]`, or `[H:MM:SS]` into integer seconds. */
export function parseVideoTimestamp(token: string): number | null {
  if (typeof token !== 'string') return null;
  const stripped = token.trim().replace(/^\[/, '').replace(/\]$/, '').trim();
  const match = /^(?:(\d+):)?(\d{1,2}):(\d{2})$/.exec(stripped);
  if (!match) return null;

  const [, hRaw, mRaw, sRaw] = match;
  const hours = hRaw ? Number(hRaw) : 0;
  const minutes = Number(mRaw);
  const seconds = Number(sRaw);

  if (seconds >= 60) return null;
  if (hRaw && minutes >= 60) return null;

  const total = hours * 3600 + minutes * 60 + seconds;
  return Number.isFinite(total) ? total : null;
}

/** Formats a timestamp note line for copying or inserting into a notebook page. */
export function formatTimestampNoteLine(timeSec: number, label?: string): string {
  const stamp = `[${formatVideoTimestamp(timeSec)}]`;
  const trimmed = typeof label === 'string' ? label.trim() : '';
  return trimmed ? `${stamp} ${trimmed}` : stamp;
}

/** Clamps playback speed into a safe range. */
export function clampPlaybackRate(rate: number): number {
  if (!Number.isFinite(rate)) return 1;
  return Math.min(2.5, Math.max(0.5, Math.round(rate * 100) / 100));
}
