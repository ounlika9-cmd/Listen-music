import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { TEMP_DIR, ensureStorageDirs, resolveBinary } from '../server/config.js';
import { createApp } from '../server/index.js';
import { extractYouTubeVideoId, normalizeYouTubeUrl } from '../server/youtubeService.js';

const execFileAsync = promisify(execFile);

test('YouTube URL validation & normalization', () => {
  assert.equal(extractYouTubeVideoId('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(extractYouTubeVideoId('https://youtu.be/dQw4w9WgXcQ?t=12'), 'dQw4w9WgXcQ');
  assert.equal(extractYouTubeVideoId('https://youtube.com/shorts/abcdefghijk'), 'abcdefghijk');
  assert.equal(extractYouTubeVideoId('https://music.youtube.com/watch?v=dQw4w9WgXcQ&list=RD1'), 'dQw4w9WgXcQ');

  assert.deepEqual(normalizeYouTubeUrl('https://youtu.be/dQw4w9WgXcQ?si=123'), {
    videoId: 'dQw4w9WgXcQ',
    url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
  });

  assert.equal(extractYouTubeVideoId('https://evil.com/watch?v=dQw4w9WgXcQ'), null);
  assert.equal(extractYouTubeVideoId('javascript:alert(1)'), null);
  assert.equal(extractYouTubeVideoId('https://www.youtube.com/watch?v=short'), null);
  assert.equal(extractYouTubeVideoId('not a url'), null);
});

test('HTTP API health, upload, range streaming, playlists, and validation', async (t) => {
  ensureStorageDirs();
  const app = await createApp();
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => server.close());

  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  // 1. Health check
  const healthRes = await fetch(`${baseUrl}/api/health`);
  assert.equal(healthRes.status, 200);
  const health = await healthRes.json();
  assert.equal(health.ok, true);
  assert.equal(health.tools.ytdlp.available, true);
  assert.equal(health.tools.ffmpeg.available, true);

  // 2. Generate a valid 1-second test MP3 with FFmpeg & upload it
  const sampleMp3 = path.join(TEMP_DIR, 'sample-test.mp3');
  const ffmpeg = resolveBinary('ffmpeg');
  await execFileAsync(ffmpeg, [
    '-y',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:duration=1',
    '-b:a',
    '128k',
    sampleMp3,
  ]);

  const mp3Bytes = await fs.readFile(sampleMp3);
  const form = new FormData();
  form.append('files', new Blob([mp3Bytes], { type: 'audio/mpeg' }), 'សាកល្បងTest.mp3');

  const uploadRes = await fetch(`${baseUrl}/api/tracks/upload`, {
    method: 'POST',
    body: form,
  });
  assert.equal(uploadRes.status, 201);
  const uploadData = await uploadRes.json();
  assert.equal(uploadData.tracks.length, 1);
  const createdTrack = uploadData.tracks[0];
  assert.ok(createdTrack.id);
  assert.ok(createdTrack.duration >= 1);

  t.after(async () => {
    await fetch(`${baseUrl}/api/tracks/${createdTrack.id}`, { method: 'DELETE' }).catch(() => {});
    await fs.unlink(sampleMp3).catch(() => {});
  });

  // 3. Stream full & HTTP 206 Range request (critical for mobile background/lock-screen seeking)
  const rangeRes = await fetch(`${baseUrl}/api/stream/${createdTrack.id}`, {
    headers: { Range: 'bytes=0-127' },
  });
  assert.equal(rangeRes.status, 206);
  assert.ok(rangeRes.headers.get('content-range')?.startsWith('bytes 0-127/'));
  const chunk = await rangeRes.arrayBuffer();
  assert.equal(chunk.byteLength, 128);

  // 4. Patch track favorite & title
  const patchRes = await fetch(`${baseUrl}/api/tracks/${createdTrack.id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ favorite: true, title: 'Updated Song' }),
  });
  assert.equal(patchRes.status, 200);
  const patched = await patchRes.json();
  assert.equal(patched.track.favorite, true);
  assert.equal(patched.track.title, 'Updated Song');

  // 5. Playlist CRUD
  const plCreate = await fetch(`${baseUrl}/api/playlists`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Night Chill' }),
  });
  assert.equal(plCreate.status, 201);
  const { playlist } = await plCreate.json();

  const plAdd = await fetch(`${baseUrl}/api/playlists/${playlist.id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ addTrackId: createdTrack.id }),
  });
  assert.equal(plAdd.status, 200);
  const plAddedData = await plAdd.json();
  assert.deepEqual(plAddedData.playlist.trackIds, [createdTrack.id]);

  const plDel = await fetch(`${baseUrl}/api/playlists/${playlist.id}`, { method: 'DELETE' });
  assert.equal(plDel.status, 200);

  // 6. Invalid YouTube convert URL returns 400
  const badConvert = await fetch(`${baseUrl}/api/youtube/convert`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: 'https://example.com/not-youtube' }),
  });
  assert.equal(badConvert.status, 400);

  // 7. Delete track
  const delRes = await fetch(`${baseUrl}/api/tracks/${createdTrack.id}`, { method: 'DELETE' });
  assert.equal(delRes.status, 200);
});
