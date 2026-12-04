import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import express from 'express';

// Force local storage isolation during automated tests even when .env has Supabase configured
process.env.SORASOUND_DISABLE_ENV = '1';
delete process.env.SUPABASE_URL;
delete process.env.SUPABASE_PUBLISHABLE_KEY;
delete process.env.SUPABASE_SECRET_KEY;
delete process.env.APP_PASSCODE;
delete process.env.VERCEL;
delete process.env.CONVERTER_API_URL;
delete process.env.OBJECT_STORAGE_ENDPOINT;
delete process.env.OBJECT_STORAGE_BUCKET;
delete process.env.OBJECT_STORAGE_REGION;
delete process.env.OBJECT_STORAGE_ACCESS_KEY_ID;
delete process.env.OBJECT_STORAGE_SECRET_ACCESS_KEY;
delete process.env.OBJECT_STORAGE_PUBLIC_URL;

const { TEMP_DIR, ensureStorageDirs, resolveBinary } = await import('../server/config.js');
const { createApp } = await import('../server/index.js');
const {
  extractExternalObjectKey,
  isExternalStorageConfigured,
  removeFromExternalStorage,
  uploadToExternalStorage,
} = await import('../server/objectStorage.js');
const { getPublicStorageUrl } = await import('../server/supabaseClient.js');
const { extractYouTubeVideoId, normalizeYouTubeUrl } = await import('../server/youtubeService.js');
const { cleanTrackTitleForSearch, extractLyricsFromDescription } = await import('../server/lyricsService.js');
const { interleaveByArtist, normalizeArtistKey, parseLyrics } = await import('../public/js/queueHelpers.js');

const execFileAsync = promisify(execFile);

test('YouTube URL validation & normalization', () => {
  assert.equal(extractYouTubeVideoId('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(extractYouTubeVideoId('https://youtu.be/dQw4w9WgXcQ?t=12'), 'dQw4w9WgXcQ');
  assert.equal(extractYouTubeVideoId('https://youtube.com/shorts/abcdefghijk'), 'abcdefghijk');
  assert.equal(
    extractYouTubeVideoId('https://music.youtube.com/watch?v=dQw4w9WgXcQ&list=RD1'),
    'dQw4w9WgXcQ'
  );

  assert.deepEqual(normalizeYouTubeUrl('https://youtu.be/dQw4w9WgXcQ?si=123'), {
    videoId: 'dQw4w9WgXcQ',
    url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
  });

  assert.equal(extractYouTubeVideoId('https://evil.com/watch?v=dQw4w9WgXcQ'), null);
  assert.equal(extractYouTubeVideoId('javascript:alert(1)'), null);
  assert.equal(extractYouTubeVideoId('https://www.youtube.com/watch?v=short'), null);
  assert.equal(extractYouTubeVideoId('not a url'), null);
});

test('Artist interleaving avoids consecutive tracks by the same artist', () => {
  const tracks = [
    ...Array.from({ length: 30 }, (_, i) => ({ id: `sp-${i}`, artist: 'ពេជ្រ សោភា' })),
    ...Array.from({ length: 29 }, (_, i) => ({ id: `sl-${i}`, artist: 'ពេជ្រ សូលីកា' })),
    ...Array.from({ length: 18 }, (_, i) => ({ id: `kn-${i}`, artist: 'ឱក សុគន្ធកញ្ញា' })),
    { id: 'kn-18', artist: 'Aok Sokunkanha - ឱក សុគន្ធកញ្ញា' },
  ];

  const mixed = interleaveByArtist(tracks, 'sp-5');
  assert.equal(mixed.length, tracks.length);
  assert.equal(mixed[0].id, 'sp-5');

  for (let i = 1; i < mixed.length; i += 1) {
    assert.notEqual(
      normalizeArtistKey(mixed[i].artist),
      normalizeArtistKey(mixed[i - 1].artist),
      `Consecutive artist at index ${i}`
    );
  }
});

test('Lyrics parsing and title cleaning', () => {
  assert.equal(cleanTrackTitleForSearch('គ្មានឱកាស (Timeless) | Official MV #RHM'), 'គ្មានឱកាស');
  assert.equal(cleanTrackTitleForSearch('គេជាអ្នកណា (Because of Her) | Official Audio'), 'គេជាអ្នកណា');

  const synced = parseLyrics('[00:10.50] Line one\n[00:20.00] Line two');
  assert.equal(synced.synced, true);
  assert.equal(synced.lines.length, 2);
  assert.equal(synced.lines[0].time, 10.5);

  const plain = parseLyrics('Verse 1\nVerse 2');
  assert.equal(plain.synced, false);
  assert.equal(plain.lines.length, 2);

  const extracted = extractLyricsFromDescription([
    'បទ : យូរដែរហើយ',
    'ច្រៀង : ពេជ្រ សូលីកា',
    'ប្រភព : https://youtu.be/abc',
    ...Array.from({ length: 14 }, (_, i) => `ជួរទំនុកច្រៀងទី ${i + 1}`),
    '• សូមកុំយកវីដេអូទៅផុសបន្ត',
  ].join('\n'));
  assert.ok(extracted);
  assert.equal(extracted.includes('https://'), false);
  assert.equal(extracted.split('\n').length, 14);
});

test('HTTP API health, upload, range streaming, playlists, and passcode protection', async (t) => {
  ensureStorageDirs();
  const app = await createApp();
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => {
    delete process.env.APP_PASSCODE;
    server.close();
  });

  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  // 1. Health check
  const healthRes = await fetch(`${baseUrl}/api/health`);
  assert.equal(healthRes.status, 200);
  const health = await healthRes.json();
  assert.equal(health.ok, true);
  assert.equal(health.cloud.enabled, false);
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
    delete process.env.APP_PASSCODE;
    await fetch(`${baseUrl}/api/tracks/${createdTrack.id}`, { method: 'DELETE' }).catch(() => {});
    await fs.unlink(sampleMp3).catch(() => {});
  });

  // 3. Stream full & HTTP 206 Range request
  const rangeRes = await fetch(`${baseUrl}/api/stream/${createdTrack.id}`, {
    headers: { Range: 'bytes=0-127' },
  });
  assert.equal(rangeRes.status, 206);
  assert.ok(rangeRes.headers.get('content-range')?.startsWith('bytes 0-127/'));
  const chunk = await rangeRes.arrayBuffer();
  assert.equal(chunk.byteLength, 128);

  // 4. Patch track favorite, title, and lyrics
  const patchRes = await fetch(`${baseUrl}/api/tracks/${createdTrack.id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      favorite: true,
      title: 'Updated Song',
      lyrics: '[00:01.00] Test Lyric Line',
    }),
  });
  assert.equal(patchRes.status, 200);
  const patched = await patchRes.json();
  assert.equal(patched.track.favorite, true);
  assert.equal(patched.track.title, 'Updated Song');
  assert.equal(patched.track.lyrics, '[00:01.00] Test Lyric Line');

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

  // 6. Optional APP_PASSCODE enforcement
  process.env.APP_PASSCODE = '2026';
  const blockedDelete = await fetch(`${baseUrl}/api/tracks/${createdTrack.id}`, {
    method: 'DELETE',
  });
  assert.equal(blockedDelete.status, 401);
  const blockedBody = await blockedDelete.json();
  assert.equal(blockedBody.code, 'PASSCODE_REQUIRED');

  const allowedRead = await fetch(`${baseUrl}/api/tracks`);
  assert.equal(allowedRead.status, 200);

  const verifyBad = await fetch(`${baseUrl}/api/auth/verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ passcode: 'wrong' }),
  });
  assert.equal(verifyBad.status, 401);

  const verifyGood = await fetch(`${baseUrl}/api/auth/verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ passcode: '2026' }),
  });
  assert.equal(verifyGood.status, 200);

  // 7. Invalid YouTube convert URL returns 400 with valid passcode
  const badConvert = await fetch(`${baseUrl}/api/youtube/convert`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-app-passcode': '2026' },
    body: JSON.stringify({ url: 'https://example.com/not-youtube' }),
  });
  assert.equal(badConvert.status, 400);

  // 8. Delete track with valid passcode
  const delRes = await fetch(`${baseUrl}/api/tracks/${createdTrack.id}`, {
    method: 'DELETE',
    headers: { 'x-app-passcode': '2026' },
  });
  assert.equal(delRes.status, 200);
});

test('Vercel runtime proxies converter endpoints when CONVERTER_API_URL is configured', async (t) => {
  ensureStorageDirs();

  let receivedConvertHeaders = null;
  let receivedConvertBody = null;
  const mockRemoteApp = express();
  mockRemoteApp.use(express.json());
  mockRemoteApp.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      converterSupported: true,
      tools: { ytdlp: { available: true }, ffmpeg: { available: true } },
    });
  });
  mockRemoteApp.get('/api/youtube/search', (req, res) => {
    res.json({ results: [{ id: 'vid1', title: `Match: ${req.query.q}` }] });
  });
  mockRemoteApp.post('/api/youtube/info', (req, res) => {
    res.json({ info: { url: req.body.url, title: 'Preview Song', artist: 'Artist A', duration: 200 } });
  });
  mockRemoteApp.post('/api/youtube/convert', (req, res) => {
    receivedConvertHeaders = req.headers;
    receivedConvertBody = req.body;
    res.status(202).json({ job: { id: 'job-proxy-1', status: 'queued', percent: 5 } });
  });
  mockRemoteApp.get('/api/youtube/jobs/:jobId', (req, res) => {
    res.json({
      job: {
        id: req.params.jobId,
        status: 'completed',
        stage: 'completed',
        percent: 100,
        track: { id: 'track-proxy-1', title: 'Converted Song', artist: 'Artist A' },
      },
    });
  });
  mockRemoteApp.post('/api/youtube/jobs/:jobId/cancel', (_req, res) => {
    res.json({ cancelled: true });
  });

  const remoteServer = await new Promise((resolve) => {
    const s = mockRemoteApp.listen(0, '127.0.0.1', () => resolve(s));
  });
  const mainApp = await createApp();
  const mainServer = await new Promise((resolve) => {
    const s = mainApp.listen(0, '127.0.0.1', () => resolve(s));
  });

  t.after(() => {
    delete process.env.VERCEL;
    delete process.env.CONVERTER_API_URL;
    delete process.env.APP_PASSCODE;
    remoteServer.close();
    mainServer.close();
  });

  const remoteUrl = `http://127.0.0.1:${remoteServer.address().port}`;
  const mainUrl = `http://127.0.0.1:${mainServer.address().port}`;

  // 1. Without CONVERTER_API_URL on Vercel, returns 501 cleanly
  process.env.VERCEL = '1';
  delete process.env.CONVERTER_API_URL;

  const noProxyHealth = await (await fetch(`${mainUrl}/api/health`)).json();
  assert.equal(noProxyHealth.vercel, true);
  assert.equal(noProxyHealth.converterSupported, false);
  assert.equal(noProxyHealth.converterRemote, false);

  const noProxyConvert = await fetch(`${mainUrl}/api/youtube/convert`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' }),
  });
  assert.equal(noProxyConvert.status, 501);

  // 2. With CONVERTER_API_URL set, health and converter routes proxy to Docker/remote converter
  process.env.CONVERTER_API_URL = remoteUrl;
  process.env.APP_PASSCODE = '9999';

  const proxyHealth = await (await fetch(`${mainUrl}/api/health`)).json();
  assert.equal(proxyHealth.vercel, true);
  assert.equal(proxyHealth.converterRemote, true);
  assert.equal(proxyHealth.converterRemoteReachable, true);
  assert.equal(proxyHealth.converterSupported, true);

  const searchRes = await fetch(`${mainUrl}/api/youtube/search?q=pich`);
  assert.equal(searchRes.status, 200);
  const searchJson = await searchRes.json();
  assert.equal(searchJson.results[0].title, 'Match: pich');

  const infoRes = await fetch(`${mainUrl}/api/youtube/info`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' }),
  });
  assert.equal(infoRes.status, 200);
  const infoJson = await infoRes.json();
  assert.equal(infoJson.info.title, 'Preview Song');

  const convertRes = await fetch(`${mainUrl}/api/youtube/convert`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-app-passcode': '9999' },
    body: JSON.stringify({ url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', bitrate: 192 }),
  });
  assert.equal(convertRes.status, 202);
  const convertJson = await convertRes.json();
  assert.equal(convertJson.job.id, 'job-proxy-1');
  assert.equal(receivedConvertHeaders['x-app-passcode'], '9999');
  assert.equal(receivedConvertHeaders['x-sorasound-proxied'], '1');
  assert.equal(receivedConvertBody.bitrate, 192);

  const jobRes = await fetch(`${mainUrl}/api/youtube/jobs/job-proxy-1`);
  assert.equal(jobRes.status, 200);
  const jobJson = await jobRes.json();
  assert.equal(jobJson.job.status, 'completed');
  assert.equal(jobJson.job.track.id, 'track-proxy-1');

  const cancelRes = await fetch(`${mainUrl}/api/youtube/jobs/job-proxy-1/cancel`, {
    method: 'POST',
    headers: { 'x-app-passcode': '9999' },
  });
  assert.equal(cancelRes.status, 200);
  const cancelJson = await cancelRes.json();
  assert.equal(cancelJson.cancelled, true);
});

test('External S3-compatible (R2/B2) object storage signs PUT/DELETE and integrates with health & URLs', async (t) => {
  ensureStorageDirs();

  const stored = new Map();
  let lastPutHeaders = null;
  let lastDeletePath = null;

  const mockS3 = express();
  mockS3.put(/^\/music-bucket\/.+/, express.raw({ type: '*/*', limit: '5mb' }), (req, res) => {
    lastPutHeaders = req.headers;
    stored.set(req.path, req.body);
    res.status(200).end();
  });
  mockS3.delete(/^\/music-bucket\/.+/, (req, res) => {
    lastDeletePath = req.path;
    stored.delete(req.path);
    res.status(204).end();
  });

  const s3Server = await new Promise((resolve) => {
    const s = mockS3.listen(0, '127.0.0.1', () => resolve(s));
  });
  const app = await createApp();
  const appServer = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });

  t.after(() => {
    delete process.env.OBJECT_STORAGE_ENDPOINT;
    delete process.env.OBJECT_STORAGE_BUCKET;
    delete process.env.OBJECT_STORAGE_REGION;
    delete process.env.OBJECT_STORAGE_ACCESS_KEY_ID;
    delete process.env.OBJECT_STORAGE_SECRET_ACCESS_KEY;
    delete process.env.OBJECT_STORAGE_PUBLIC_URL;
    s3Server.close();
    appServer.close();
  });

  const s3Url = `http://127.0.0.1:${s3Server.address().port}`;
  const appUrl = `http://127.0.0.1:${appServer.address().port}`;

  assert.equal(isExternalStorageConfigured(), false);

  process.env.OBJECT_STORAGE_ENDPOINT = s3Url;
  process.env.OBJECT_STORAGE_BUCKET = 'music-bucket';
  process.env.OBJECT_STORAGE_REGION = 'auto';
  process.env.OBJECT_STORAGE_ACCESS_KEY_ID = 'testkey';
  process.env.OBJECT_STORAGE_SECRET_ACCESS_KEY = 'testsecret';
  process.env.OBJECT_STORAGE_PUBLIC_URL = 'https://cdn.example.com';

  assert.equal(isExternalStorageConfigured(), true);

  const uploadedUrl = await uploadToExternalStorage(
    'audio/song 1.mp3',
    Buffer.from('FAKE-MP3-DATA'),
    'audio/mpeg'
  );
  assert.equal(uploadedUrl, 'https://cdn.example.com/audio/song%201.mp3');
  assert.equal(lastPutHeaders.authorization.startsWith('AWS4-HMAC-SHA256 Credential=testkey/'), true);
  assert.equal(lastPutHeaders['x-amz-content-sha256'], 'UNSIGNED-PAYLOAD');
  assert.equal(stored.get('/music-bucket/audio/song%201.mp3').toString(), 'FAKE-MP3-DATA');

  assert.equal(getPublicStorageUrl(uploadedUrl), uploadedUrl);
  assert.equal(extractExternalObjectKey(uploadedUrl), 'audio/song 1.mp3');

  const health = await (await fetch(`${appUrl}/api/health`)).json();
  assert.equal(health.cloud.storageProvider, 'external-s3');

  await removeFromExternalStorage([uploadedUrl]);
  assert.equal(lastDeletePath, '/music-bucket/audio/song%201.mp3');
  assert.equal(stored.has('/music-bucket/audio/song%201.mp3'), false);
});
