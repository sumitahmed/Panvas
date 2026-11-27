import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
  PLAYBACK_SPEEDS,
  VIDEO_SOFT_SIZE_WARN_BYTES,
  buildSafeYouTubeEmbedUrl,
  formatTimestampNoteLine,
  formatVideoTimestamp,
  parseVideoTimestamp,
  parseYouTubeUrl,
} from '../src/lib/videoUtils.ts';
import { resetMemoryVideosStore } from '../src/lib/videoDb.ts';
import {
  addTimestampNote,
  createLocalVideo,
  createVideoBackupAdapter,
  createYouTubeVideo,
  deleteTimestampNote,
  deleteVideo,
  ensureVideoBackupRegistered,
  getVideo,
  listTimestamps,
  listVideos,
  renameVideo,
  updateVideoProgress,
} from '../src/services/videoService.ts';
import {
  buildWorkspaceBackup,
  remapWorkspaceBackup,
  serializeWorkspaceBackup,
  type BackupSource,
} from '../src/services/backup/backupService.ts';

test('parseYouTubeUrl handles all 5 URL forms, timestamps, and rejects unsafe URLs', () => {
  assert.deepEqual(
    parseYouTubeUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ'),
    { videoId: 'dQw4w9WgXcQ' },
  );
  assert.deepEqual(
    parseYouTubeUrl('https://youtu.be/dQw4w9WgXcQ?t=90'),
    { videoId: 'dQw4w9WgXcQ', startSec: 90 },
  );
  assert.deepEqual(
    parseYouTubeUrl('https://youtube.com/shorts/AbCdEf12345'),
    { videoId: 'AbCdEf12345' },
  );
  assert.deepEqual(
    parseYouTubeUrl('https://www.youtube.com/embed/dQw4w9WgXcQ?start=1m30s'),
    { videoId: 'dQw4w9WgXcQ', startSec: 90 },
  );
  assert.deepEqual(
    parseYouTubeUrl('https://m.youtube.com/live/dQw4w9WgXcQ?t=1h2m3s'),
    { videoId: 'dQw4w9WgXcQ', startSec: 3723 },
  );

  // Strict security rejections
  assert.equal(parseYouTubeUrl('javascript:alert(1)'), null);
  assert.equal(parseYouTubeUrl('data:text/html,<script>alert(1)</script>'), null);
  assert.equal(parseYouTubeUrl('https://evil.example/watch?v=dQw4w9WgXcQ'), null);
  assert.equal(parseYouTubeUrl('https://www.youtube.com/watch?v=too_short'), null);
  assert.equal(parseYouTubeUrl('not a url'), null);
});

test('buildSafeYouTubeEmbedUrl produces privacy-enhanced youtube-nocookie embed URL', () => {
  const url = buildSafeYouTubeEmbedUrl('dQw4w9WgXcQ', 125.9);
  assert.equal(
    url,
    'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?enablejsapi=1&rel=0&modestbranding=1&start=125',
  );
  assert.throws(() => buildSafeYouTubeEmbedUrl('bad-id'), /Invalid YouTube video ID/);
  assert.ok(PLAYBACK_SPEEDS.includes(1));
  assert.ok(PLAYBACK_SPEEDS.includes(2.5));
});

test('formatVideoTimestamp and parseVideoTimestamp round-trip cleanly', () => {
  assert.equal(formatVideoTimestamp(-5), '00:00');
  assert.equal(formatVideoTimestamp(Number.NaN), '00:00');
  assert.equal(formatVideoTimestamp(5), '00:05');
  assert.equal(formatVideoTimestamp(252), '04:12');
  assert.equal(formatVideoTimestamp(3930), '1:05:30');

  assert.equal(parseVideoTimestamp('04:12'), 252);
  assert.equal(parseVideoTimestamp('[04:12]'), 252);
  assert.equal(parseVideoTimestamp('1:05:30'), 3930);
  assert.equal(parseVideoTimestamp('[1:05:30]'), 3930);
  assert.equal(parseVideoTimestamp('04:75'), null);
  assert.equal(parseVideoTimestamp('abc'), null);

  assert.equal(formatTimestampNoteLine(252, ' Key proof '), '[04:12] Key proof');
  assert.equal(formatTimestampNoteLine(252), '[04:12]');
});

test('videoService manages YouTube, local blob (>250 MB warning), timestamps, and cascade deletes', async () => {
  resetMemoryVideosStore();

  await assert.rejects(
    () => createYouTubeVideo({ workspaceId: 'ws-1', url: 'https://evil.example/watch?v=dQw4w9WgXcQ' }),
    /valid YouTube URL/,
  );

  const yt = await createYouTubeVideo({
    workspaceId: 'ws-1',
    url: 'https://youtu.be/dQw4w9WgXcQ?t=42',
    title: 'Linear Algebra 1',
    notebookId: 'nb-1',
    sectionId: 'sec-1',
  });
  assert.equal(yt.sourceType, 'youtube');
  assert.equal(yt.youtubeId, 'dQw4w9WgXcQ');
  assert.equal(yt.lastPositionSec, 42);

  const smallBlob = new Blob([new Uint8Array([1, 2, 3])], { type: 'video/mp4' });
  const localSmall = await createLocalVideo({
    workspaceId: 'ws-1',
    file: Object.assign(smallBlob, { name: 'lecture-02.mp4' }),
  });
  assert.equal(localSmall.sizeWarning, undefined);
  assert.equal(localSmall.video.title, 'lecture-02');

  const fakeOversizedBlob = {
    size: VIDEO_SOFT_SIZE_WARN_BYTES + 1024,
    type: 'video/webm',
    name: 'huge-lecture.webm',
  } as unknown as Blob & { name: string; type: string; size: number };
  const localLarge = await createLocalVideo({
    workspaceId: 'ws-1',
    file: fakeOversizedBlob,
  });
  assert.ok(localLarge.sizeWarning && localLarge.sizeWarning.includes('MB'));

  const renamed = await renameVideo(yt.id, 'Linear Algebra — Lecture 1');
  assert.equal(renamed.title, 'Linear Algebra — Lecture 1');

  await updateVideoProgress(yt.id, { lastPositionSec: 315, durationSec: 1800, playbackRate: 1.5 });
  const reloaded = await getVideo(yt.id);
  assert.equal(reloaded?.lastPositionSec, 315);
  assert.equal(reloaded?.durationSec, 1800);
  assert.equal(reloaded?.playbackRate, 1.5);

  const ts2 = await addTimestampNote({
    videoId: yt.id,
    workspaceId: 'ws-1',
    timeSec: 180,
    label: 'Theorem 2',
    notebookId: 'nb-1',
    pageId: 'page-1',
  });
  const ts1 = await addTimestampNote({
    videoId: yt.id,
    workspaceId: 'ws-1',
    timeSec: 65,
    label: 'Definition',
    notebookId: 'nb-1',
    pageId: 'page-1',
  });

  const sorted = await listTimestamps(yt.id);
  assert.deepEqual(sorted.map(t => t.id), [ts1.id, ts2.id]);

  await deleteTimestampNote(ts1.id);
  assert.equal((await listTimestamps(yt.id)).length, 1);

  await deleteVideo(yt.id);
  assert.equal(await getVideo(yt.id), undefined);
  assert.equal((await listTimestamps(yt.id)).length, 0);
  assert.equal((await listVideos('ws-1')).length, 2);
});

test('createVideoBackupAdapter strips binary blobs and remaps workspace/notebook/section/page IDs', async () => {
  resetMemoryVideosStore();
  ensureVideoBackupRegistered();
  const adapter = createVideoBackupAdapter();

  const localBlob = new Blob([new Uint8Array([9, 8, 7, 6])], { type: 'video/mp4' });
  const { video: localVid } = await createLocalVideo({
    workspaceId: 'ws-1',
    file: Object.assign(localBlob, { name: 'bio-01.mp4' }),
    notebookId: 'nb-1',
    sectionId: 'sec-1',
  });
  await addTimestampNote({
    videoId: localVid.id,
    workspaceId: 'ws-1',
    timeSec: 120,
    label: 'Cell membrane',
    notebookId: 'nb-1',
    pageId: 'page-1',
  });

  const exported = await adapter.exportForWorkspace('ws-1');
  assert.ok(exported);
  assert.equal(exported.videos.length, 1);
  assert.equal(exported.timestamps.length, 1);
  assert.equal('blob' in (exported.videos[0] as Record<string, unknown>), false);

  const source: BackupSource = {
    workspace: { id: 'ws-1', name: 'Biology', createdAt: 1, updatedAt: 2, isPinned: false, syncStatus: 'local', userId: null, deletedAt: null },
    folders: [],
    notebooks: [{ id: 'nb-1', workspaceId: 'ws-1', folderId: null, name: 'Bio 101', createdAt: 1, updatedAt: 2, order: 0, isExpanded: true, userId: null }],
    sections: [{ id: 'sec-1', notebookId: 'nb-1', name: 'Week 1', createdAt: 1, updatedAt: 2, order: 0, isExpanded: true, userId: null }],
    pages: [{ id: 'page-1', notebookId: 'nb-1', sectionId: 'sec-1', title: 'Notes', createdAt: 1, updatedAt: 2, order: 0, userId: null }],
    canvases: [],
    pagePayloads: { 'page-1': { drawing: {}, content: { type: 'doc', content: [{ type: 'paragraph' }] } } },
    canvasPayloads: {},
    videoLectures: exported,
  };

  const backup = buildWorkspaceBackup(source, 500);
  const serialized = serializeWorkspaceBackup(backup);
  assert.equal(serialized.includes('"blob"'), false);

  let seq = 0;
  const restored = remapWorkspaceBackup(backup, {
    idFactory: (prefix) => `${prefix}-r-${++seq}`,
    now: 999,
  });

  assert.ok(restored.videoLectures);
  const restoredVid = restored.videoLectures.videos[0] as { id: string; workspaceId: string; notebookId?: string | null; sectionId?: string | null; blob?: unknown };
  const restoredTs = restored.videoLectures.timestamps[0] as { id: string; videoId: string; workspaceId: string; notebookId?: string | null; pageId?: string | null };

  assert.notEqual(restoredVid.id, localVid.id);
  assert.equal(restoredVid.workspaceId, restored.workspace.id);
  assert.equal(restoredVid.notebookId, restored.notebooks[0].id);
  assert.equal(restoredVid.sectionId, restored.sections[0].id);
  assert.equal(restoredVid.blob, undefined);

  assert.equal(restoredTs.videoId, restoredVid.id);
  assert.equal(restoredTs.workspaceId, restored.workspace.id);
  assert.equal(restoredTs.notebookId, restored.notebooks[0].id);
  assert.equal(restoredTs.pageId, restored.pages[0].id);
});

test('index.html CSP and integration hubs uphold Wave 4B security and lazy-chunk boundaries', async () => {
  const [html, backupSvc, appTsx, sidebarTsx, libraryTsx] = await Promise.all([
    readFile('index.html', 'utf8'),
    readFile('src/services/backup/backupService.ts', 'utf8'),
    readFile('src/app/App.tsx', 'utf8'),
    readFile('src/components/layout/Sidebar.tsx', 'utf8'),
    readFile('src/components/library/LibraryWorkspace.tsx', 'utf8'),
  ]);

  assert.match(html, /media-src 'self' blob: data:;/);
  assert.match(html, /frame-src https:\/\/accounts\.google\.com\/gsi\/ https:\/\/www\.youtube-nocookie\.com https:\/\/www\.youtube\.com;/);
  assert.doesNotMatch(html, /frame-src[^;]*\*/);

  assert.doesNotMatch(backupSvc, /from\s+['"][^'"]*(?:dexie|flashcardsDb|flashcardsService|videoDb|videoService)/i);
  assert.doesNotMatch(appTsx, /import\s+\{?\s*(?:FlashcardsHost|VideoPlayerHost)\s*\}?\s+from/);
  assert.doesNotMatch(sidebarTsx, /import\s+.*(?:flashcardsService|videoService|Flashcards|VideoLibrary)/);
  assert.doesNotMatch(libraryTsx, /import\s+\{?\s*(?:FlashcardsDashboard|VideoLibraryView)\s*\}?\s+from/);
});
