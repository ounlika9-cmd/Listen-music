import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import vm from 'node:vm';
import express from 'express';

// Force local storage isolation during automated tests even when .env has Supabase configured
process.env.SORASOUND_DISABLE_ENV = '1';
delete process.env.SUPABASE_URL;
delete process.env.SUPABASE_PUBLISHABLE_KEY;
delete process.env.SUPABASE_SECRET_KEY;
delete process.env.SUPABASE_STORAGE_2_URL;
delete process.env.SUPABASE_STORAGE_2_SECRET_KEY;
delete process.env.SUPABASE_STORAGE_2_BUCKET;
delete process.env.SUPABASE_POOL_SOFT_LIMIT_MB;
delete process.env.APP_PASSCODE;
delete process.env.VERCEL;
delete process.env.CONVERTER_API_URL;
delete process.env.OBJECT_STORAGE_ENDPOINT;
delete process.env.OBJECT_STORAGE_BUCKET;
delete process.env.OBJECT_STORAGE_REGION;
delete process.env.OBJECT_STORAGE_ACCESS_KEY_ID;
delete process.env.OBJECT_STORAGE_SECRET_ACCESS_KEY;
delete process.env.OBJECT_STORAGE_PUBLIC_URL;
delete process.env.OBJECT_STORAGE_CAPACITY_GB;
delete process.env.GEMINI_API_KEY;
delete process.env.GOOGLE_API_KEY;
delete process.env.GEMINI_MODEL;
delete process.env.GEMINI_API_BASE_URL;

const { TEMP_DIR, ensureStorageDirs, getExternalStorageConfig, getSupabaseStoragePools, resolveBinary } =
  await import('../server/config.js');
const { createApp } = await import('../server/index.js');
const {
  extractExternalObjectKey,
  headExternalObject,
  isExternalStorageConfigured,
  removeFromExternalStorage,
  uploadToExternalStorage,
  verifyExternalStorageConnection,
} = await import('../server/objectStorage.js');
const { buildSupabasePublicUrl, getPublicStorageUrl, matchExtraSupabasePoolUrl } = await import(
  '../server/supabaseClient.js'
);
const { extractYouTubeVideoId, normalizeYouTubeUrl } = await import('../server/youtubeService.js');
const { cleanTrackTitleForSearch, extractLyricsFromDescription, sanitizeAiLrcOutput } = await import(
  '../server/lyricsService.js'
);
const {
  interleaveByArtist,
  normalizeArtistKey,
  parseLyrics,
  propagateRepeatedLyricEdits,
  replaceLyricPhrasePreserveTimestamps,
} = await import('../public/js/queueHelpers.js');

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

  // Edit-once auto-propagation across repeated chorus lines (preserving each timestamp)
  const originalLrc = [
    '[01:23.51] សង្សារសុំបែកច្រំបោកក្បាលនឹងគ្រែ',
    '[01:26.54] មានអារម្មណ៍ថាស្វាងដូចជាផឹកកាហ្វេ',
    '[01:34.19] សង្សារសុំបែកច្រំបោកក្បាលនឹងគ្រែ',
    '[02:45.00] សង្សារសុំបែកច្រំបោកក្បាលនឹងគ្រែ',
  ].join('\n');
  const editedOnce = [
    '[01:23.51] សង្សារសុំបែកចង់បោកក្បាលនឹងគ្រែ',
    '[01:26.54] មានអារម្មណ៍ថាស្វាងដូចជាផឹកកាហ្វេ',
    '[01:34.19] សង្សារសុំបែកច្រំបោកក្បាលនឹងគ្រែ',
    '[02:45.00] សង្សារសុំបែកច្រំបោកក្បាលនឹងគ្រែ',
  ].join('\n');
  const propagated = propagateRepeatedLyricEdits(originalLrc, editedOnce);
  assert.equal(propagated.autoFixedCount, 2);
  assert.equal(
    propagated.lyrics,
    [
      '[01:23.51] សង្សារសុំបែកចង់បោកក្បាលនឹងគ្រែ',
      '[01:26.54] មានអារម្មណ៍ថាស្វាងដូចជាផឹកកាហ្វេ',
      '[01:34.19] សង្សារសុំបែកចង់បោកក្បាលនឹងគ្រែ',
      '[02:45.00] សង្សារសុំបែកចង់បោកក្បាលនឹងគ្រែ',
    ].join('\n')
  );

  // Replace-all phrase never alters LRC timestamps
  const replaced = replaceLyricPhrasePreserveTimestamps(originalLrc, 'ច្រំបោក', 'ចង់បោក');
  assert.equal(replaced.replacedCount, 3);
  assert.equal(replaced.lyrics.includes('[01:34.19] សង្សារសុំបែកចង់បោកក្បាលនឹងគ្រែ'), true);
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

test('External S3-compatible (R2/B2) object storage signs PUT/HEAD/DELETE, auto-detects B2 region, and verifies connection', async (t) => {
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
  mockS3.head(/^\/music-bucket\/.+/, (req, res) => {
    const body = stored.get(req.path);
    if (!body) {
      res.status(404).end();
      return;
    }
    res.setHeader('Content-Length', String(body.length));
    res.setHeader('Content-Type', 'audio/mpeg');
    res.status(200).end();
  });
  mockS3.get(/^\/public\/.+/, (req, res) => {
    const keyPath = `/music-bucket${req.path.slice('/public'.length)}`;
    const body = stored.get(keyPath);
    if (!body) {
      res.status(404).end();
      return;
    }
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.status(200).send(body);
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
    delete process.env.OBJECT_STORAGE_CAPACITY_GB;
delete process.env.GEMINI_API_KEY;
delete process.env.GOOGLE_API_KEY;
delete process.env.GEMINI_MODEL;
delete process.env.GEMINI_API_BASE_URL;
    s3Server.close();
    appServer.close();
  });

  const s3Url = `http://127.0.0.1:${s3Server.address().port}`;
  const appUrl = `http://127.0.0.1:${appServer.address().port}`;

  assert.equal(isExternalStorageConfigured(), false);

  // Verify Backblaze B2 region auto-inference & provider label
  process.env.OBJECT_STORAGE_ENDPOINT = 'https://s3.us-west-004.backblazeb2.com/my-music-b2';
  process.env.OBJECT_STORAGE_BUCKET = 'my-music-b2';
  process.env.OBJECT_STORAGE_REGION = 'auto';
  process.env.OBJECT_STORAGE_ACCESS_KEY_ID = 'b2key';
  process.env.OBJECT_STORAGE_SECRET_ACCESS_KEY = 'b2secret';
  process.env.OBJECT_STORAGE_PUBLIC_URL = 'https://f004.backblazeb2.com/file/my-music-b2';
  const b2Cfg = getExternalStorageConfig();
  assert.equal(b2Cfg.endpoint, 'https://s3.us-west-004.backblazeb2.com');
  assert.equal(b2Cfg.region, 'us-west-004');
  assert.equal(b2Cfg.providerLabel, 'Backblaze B2');
  assert.equal(b2Cfg.capacityGb, 10);

  // Switch to local mock S3 server for upload/HEAD/verify/delete assertions
  process.env.OBJECT_STORAGE_ENDPOINT = s3Url;
  process.env.OBJECT_STORAGE_BUCKET = 'music-bucket';
  process.env.OBJECT_STORAGE_REGION = 'auto';
  process.env.OBJECT_STORAGE_ACCESS_KEY_ID = 'testkey';
  process.env.OBJECT_STORAGE_SECRET_ACCESS_KEY = 'testsecret';
  process.env.OBJECT_STORAGE_PUBLIC_URL = `${s3Url}/public`;
  process.env.OBJECT_STORAGE_CAPACITY_GB = '15';

  assert.equal(isExternalStorageConfigured(), true);

  const payload = Buffer.from('FAKE-MP3-DATA');
  const expectedSha256 = crypto.createHash('sha256').update(payload).digest('hex');
  const uploadedUrl = await uploadToExternalStorage('audio/song 1.mp3', payload, 'audio/mpeg');
  assert.equal(uploadedUrl, `${s3Url}/public/audio/song%201.mp3`);
  assert.equal(lastPutHeaders.authorization.startsWith('AWS4-HMAC-SHA256 Credential=testkey/'), true);
  assert.equal(lastPutHeaders['x-amz-content-sha256'], expectedSha256);
  assert.equal(stored.get('/music-bucket/audio/song%201.mp3').toString(), 'FAKE-MP3-DATA');

  const head = await headExternalObject('audio/song 1.mp3');
  assert.equal(head.exists, true);
  assert.equal(head.contentLength, payload.length);

  assert.equal(getPublicStorageUrl(uploadedUrl), uploadedUrl);
  assert.equal(extractExternalObjectKey(uploadedUrl), 'audio/song 1.mp3');

  const verify = await verifyExternalStorageConnection();
  assert.equal(verify.ok, true);
  assert.equal(verify.publicReadOk, true);
  assert.equal(verify.corsOk, true);
  assert.equal(verify.capacityGb, 15);

  const health = await (await fetch(`${appUrl}/api/health`)).json();
  assert.equal(health.cloud.storageProvider, 'external-s3');
  assert.equal(health.cloud.storageCapacityGb, 15);

  await removeFromExternalStorage([uploadedUrl]);
  assert.equal(lastDeletePath, '/music-bucket/audio/song%201.mp3');
  assert.equal(stored.has('/music-bucket/audio/song%201.mp3'), false);
});

test('Multi-Supabase storage pool detects extra projects, matches pool URLs, and reports combined capacity', async (t) => {
  ensureStorageDirs();
  const app = await createApp();
  const appServer = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });

  t.after(() => {
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_PUBLISHABLE_KEY;
    delete process.env.SUPABASE_SECRET_KEY;
    delete process.env.SUPABASE_BUCKET;
    delete process.env.SUPABASE_STORAGE_2_URL;
    delete process.env.SUPABASE_STORAGE_2_SECRET_KEY;
    delete process.env.SUPABASE_STORAGE_2_BUCKET;
    appServer.close();
  });

  process.env.SUPABASE_URL = 'https://proj1.supabase.co';
  process.env.SUPABASE_PUBLISHABLE_KEY = 'pub1';
  process.env.SUPABASE_SECRET_KEY = 'sec1';
  process.env.SUPABASE_BUCKET = 'music';
  process.env.SUPABASE_STORAGE_2_URL = 'https://proj2.supabase.co';
  process.env.SUPABASE_STORAGE_2_SECRET_KEY = 'sec2';
  process.env.SUPABASE_STORAGE_2_BUCKET = 'music';

  const pools = getSupabaseStoragePools();
  assert.equal(pools.length, 2);
  assert.equal(pools[0].isPrimary, true);
  assert.equal(pools[1].index, 2);
  assert.equal(pools[1].url, 'https://proj2.supabase.co');

  const pool2Url = buildSupabasePublicUrl('https://proj2.supabase.co', 'music', 'audio/test 2.m4a');
  assert.equal(pool2Url, 'https://proj2.supabase.co/storage/v1/object/public/music/audio/test%202.m4a');
  const matched = matchExtraSupabasePoolUrl(pool2Url);
  assert.ok(matched);
  assert.equal(matched.pool.index, 2);
  assert.equal(matched.relativePath, 'audio/test 2.m4a');

  const appUrl = `http://127.0.0.1:${appServer.address().port}`;
  const health = await (await fetch(`${appUrl}/api/health`)).json();
  assert.equal(health.cloud.storageProvider, 'supabase');
  assert.equal(health.cloud.storageProviderLabel, 'Supabase ×2');
  assert.equal(health.cloud.storageCapacityGb, 2);
  assert.equal(health.cloud.supabasePoolCount, 2);
  assert.equal(health.cloud.pools.length, 2);
  assert.equal(health.cloud.pools[0].index, 1);
  assert.equal(health.cloud.pools[1].index, 2);
  assert.equal(health.cloud.pools[1].host, 'proj2.supabase.co');
  assert.equal(health.cloud.pools[1].secretKey, undefined);
});

test('Gemini AI lyrics transcribes audio directly to synced LRC and saves to track', async (t) => {
  ensureStorageDirs();

  let receivedMime = null;
  let receivedAudioBytes = 0;
  const mockGemini = express();
  mockGemini.use(express.json({ limit: '5mb' }));
  mockGemini.post(/^\/v1beta\/models\/[^/]+:generateContent$/, (req, res) => {
    const parts = req.body?.contents?.[0]?.parts || [];
    const audioPart = parts.find((p) => p.inline_data);
    receivedMime = audioPart?.inline_data?.mime_type || null;
    receivedAudioBytes = audioPart?.inline_data?.data
      ? Buffer.from(audioPart.inline_data.data, 'base64').length
      : 0;
    res.json({
      candidates: [
        {
          content: {
            parts: [
              {
                text: [
                  '```lrc',
                  '[0:00.5] សួស្តីស្តាប់តន្ត្រី',
                  '[00:01.25] ទំនុកច្រៀងអេអាយសរសេរផ្ទាល់',
                  '[00:02.00] ជួរទីបីរត់តាមភ្លេង',
                  '[09:59.00] Out of range hallucination',
                  '```',
                ].join('\n'),
              },
            ],
          },
        },
      ],
    });
  });

  const geminiServer = await new Promise((resolve) => {
    const s = mockGemini.listen(0, '127.0.0.1', () => resolve(s));
  });
  const app = await createApp();
  const appServer = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });

  const sampleMp3 = path.join(TEMP_DIR, 'sample-ai-lyrics.mp3');
  let createdTrackId = null;

  t.after(async () => {
    delete process.env.GEMINI_API_KEY;
    delete process.env.GEMINI_MODEL;
    delete process.env.GEMINI_API_BASE_URL;
    if (createdTrackId) {
      await fetch(`http://127.0.0.1:${appServer.address().port}/api/tracks/${createdTrackId}`, {
        method: 'DELETE',
      }).catch(() => {});
    }
    await fs.unlink(sampleMp3).catch(() => {});
    geminiServer.close();
    appServer.close();
  });

  const sanitized = sanitizeAiLrcOutput('```lrc\n[0:5.2] Line A\n[00:10] Line B\n[00:15.50] Line C\n```', 60);
  assert.equal(sanitized, '[00:05.20] Line A\n[00:10.00] Line B\n[00:15.50] Line C');

  const geminiUrl = `http://127.0.0.1:${geminiServer.address().port}`;
  const appUrl = `http://127.0.0.1:${appServer.address().port}`;

  process.env.GEMINI_API_KEY = 'test-gemini-key';
  process.env.GEMINI_MODEL = 'gemini-2.5-flash';
  process.env.GEMINI_API_BASE_URL = geminiUrl;

  const health = await (await fetch(`${appUrl}/api/health`)).json();
  assert.equal(health.ai.lyricsEnabled, true);
  assert.equal(health.ai.provider, 'gemini');

  const ffmpeg = resolveBinary('ffmpeg');
  await execFileAsync(ffmpeg, [
    '-y',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:duration=2',
    '-b:a',
    '64k',
    sampleMp3,
  ]);
  const mp3Bytes = await fs.readFile(sampleMp3);
  const form = new FormData();
  form.append('files', new Blob([mp3Bytes], { type: 'audio/mpeg' }), 'AI_Test.mp3');

  const uploadRes = await fetch(`${appUrl}/api/tracks/upload`, { method: 'POST', body: form });
  assert.equal(uploadRes.status, 201);
  const { tracks } = await uploadRes.json();
  createdTrackId = tracks[0].id;

  const aiRes = await fetch(`${appUrl}/api/tracks/${createdTrackId}/lyrics/fetch`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode: 'ai' }),
  });
  assert.equal(aiRes.status, 200);
  const aiData = await aiRes.json();
  assert.equal(aiData.found, true);
  assert.equal(aiData.source, 'gemini_ai');
  assert.equal(aiData.aiGenerated, true);
  assert.equal(receivedMime, 'audio/mpeg');
  assert.equal(receivedAudioBytes, mp3Bytes.length);
  assert.equal(aiData.track.lyrics.includes('[00:00.50] សួស្តីស្តាប់តន្ត្រី'), true);
  assert.equal(aiData.track.lyrics.includes('Out of range hallucination'), false);
});

test('STFT Spectral Karaoke AudioWorklet suppresses off-center vocals, preserves 80 Hz bass, and keeps true stereo', async () => {
  const workletPath = path.resolve('public', 'js', 'karaokeWorklet.js');
  const code = await fs.readFile(workletPath, 'utf8');
  let ProcessorClass = null;
  vm.runInNewContext(code, {
    AudioWorkletProcessor: class {
      constructor() {
        this.port = { onmessage: null, postMessage() {} };
      }
    },
    sampleRate: 44100,
    Float32Array,
    Uint16Array,
    Uint8Array,
    Math,
    registerProcessor(_name, cls) {
      ProcessorClass = cls;
    },
  });
  assert.ok(ProcessorClass, 'KaraokeSpectralProcessor should register');

  const run = (inL, inR, params) => {
    const proc = new ProcessorClass();
    const outL = new Float32Array(inL.length);
    const outR = new Float32Array(inR.length);
    const p = {
      vocalCut: new Float32Array([params.vocalCut]),
      deepCut: new Float32Array([params.deepCut]),
      stereoWidth: new Float32Array([params.stereoWidth ?? 1.15]),
    };
    for (let i = 0; i < inL.length; i += 128) {
      const len = Math.min(128, inL.length - i);
      proc.process(
        [[inL.subarray(i, i + len), inR.subarray(i, i + len)]],
        [[outL.subarray(i, i + len), outR.subarray(i, i + len)]],
        p
      );
    }
    return { outL, outR };
  };
  const rmsDb = (arr, start = 22050) => {
    let s = 0;
    for (let i = start; i < arr.length; i += 1) s += arr[i] * arr[i];
    return 10 * Math.log10(s / (arr.length - start) + 1e-15);
  };

  const sr = 44100;
  const N = sr * 2;
  const inL = new Float32Array(N);
  const inR = new Float32Array(N);

  // 1) Unity bypass check
  for (let i = 0; i < N; i += 1) {
    inL[i] = 0.5 * Math.sin((2 * Math.PI * 440 * i) / sr);
    inR[i] = 0.5 * Math.sin((2 * Math.PI * 660 * i) / sr);
  }
  const bypass = run(inL, inR, { vocalCut: 0, deepCut: 0, stereoWidth: 1 });
  assert.ok(Math.abs(rmsDb(bypass.outL) - rmsDb(inL)) < 0.05, 'Bypass should preserve unity gain');

  // 2) Off-center (-0.6 dB) 1 kHz vocal deep suppression (> 30 dB)
  for (let i = 0; i < N; i += 1) {
    const v = 0.5 * Math.sin((2 * Math.PI * 1000 * i) / sr);
    inL[i] = v * 0.933;
    inR[i] = v;
  }
  const deep = run(inL, inR, { vocalCut: 1.0, deepCut: 1 });
  const vocalReductionDb = rmsDb(inR, 44100) - rmsDb(deep.outR, 44100);
  assert.ok(vocalReductionDb > 30, `Expected >30 dB off-center vocal cut, got ${vocalReductionDb.toFixed(1)} dB`);

  // 3) 80 Hz bass preserved (< 0.1 dB loss)
  for (let i = 0; i < N; i += 1) {
    const b = 0.5 * Math.sin((2 * Math.PI * 80 * i) / sr);
    inL[i] = b;
    inR[i] = b;
  }
  const bassOut = run(inL, inR, { vocalCut: 1.0, deepCut: 1 });
  assert.ok(Math.abs(rmsDb(bassOut.outL) - rmsDb(inL)) < 0.1, '80 Hz bass must stay intact');

  // 4) True stereo separation preserved (left-panned guitar louder in L than R)
  for (let i = 0; i < N; i += 1) {
    const vocal = 0.4 * Math.sin((2 * Math.PI * 900 * i) / sr);
    const guitarL = 0.3 * Math.sin((2 * Math.PI * 1350 * i) / sr);
    inL[i] = vocal + guitarL;
    inR[i] = vocal;
  }
  const stereo = run(inL, inR, { vocalCut: 0.95, deepCut: 0 });
  assert.ok(rmsDb(stereo.outL, 44100) - rmsDb(stereo.outR, 44100) > 5, 'Output must remain true stereo');

  // 5) Panned left guitar + slightly off-center vocal: coherence-gating keeps vocal cut > 25 dB
  const vocalOnlyR = new Float32Array(N);
  for (let i = 0; i < N; i += 1) {
    const vocal = 0.45 * Math.sin((2 * Math.PI * 1000 * i) / sr);
    const guitarL = 0.45 * Math.sin((2 * Math.PI * 1450 * i) / sr);
    inL[i] = vocal * 0.933 + guitarL;
    inR[i] = vocal;
    vocalOnlyR[i] = vocal;
  }
  const gated = run(inL, inR, { vocalCut: 1.0, deepCut: 1 });
  const gatedCutDb = rmsDb(vocalOnlyR, 44100) - rmsDb(gated.outR, 44100);
  assert.ok(gatedCutDb > 25, `Expected >25 dB vocal cut despite loud panned guitar, got ${gatedCutDb.toFixed(1)} dB`);
});

test('App color themes provide 6 validated palettes including Christmas snow with bilingual labels', async () => {
  const { APP_THEMES, DEFAULT_THEME_ID, getThemeById, normalizeThemeId } = await import(
    '../public/js/themes.js'
  );
  const { TRANSLATIONS } = await import('../public/js/i18n.js');

  assert.equal(APP_THEMES.length, 6);
  assert.equal(DEFAULT_THEME_ID, 'christmas');
  assert.equal(APP_THEMES[0].id, 'christmas');
  assert.equal(normalizeThemeId('OCEAN'), 'ocean');
  assert.equal(normalizeThemeId('CHRISTMAS'), 'christmas');
  assert.equal(normalizeThemeId('unknown-theme'), DEFAULT_THEME_ID);
  assert.equal(normalizeThemeId(null), DEFAULT_THEME_ID);
  assert.equal(getThemeById('daylight').mode, 'light');
  assert.equal(getThemeById('christmas').mode, 'light');
  assert.equal(getThemeById('christmas').hasSnow, true);
  assert.equal(getThemeById('christmas').hasChristmasDecor, true);

  const ids = new Set();
  for (const theme of APP_THEMES) {
    assert.ok(!ids.has(theme.id), `Duplicate theme id: ${theme.id}`);
    ids.add(theme.id);
    assert.match(theme.themeColor, /^#[0-9a-f]{6}$/i);
    assert.ok(TRANSLATIONS.km[theme.nameKey], `Missing Khmer name for ${theme.id}`);
    assert.ok(TRANSLATIONS.en[theme.nameKey], `Missing English name for ${theme.id}`);
    assert.ok(TRANSLATIONS.km[theme.descKey], `Missing Khmer desc for ${theme.id}`);
    assert.ok(TRANSLATIONS.en[theme.descKey], `Missing English desc for ${theme.id}`);
  }
});

test('Listener root (/) hides converter UI while /admin serves full Admin Dashboard', async (t) => {
  const { createApp } = await import('../server/index.js');
  const app = await createApp();
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => server.close());

  const base = `http://127.0.0.1:${server.address().port}`;
  const userRes = await fetch(`${base}/`);
  assert.equal(userRes.status, 200);
  const userHtml = await userRes.text();
  assert.ok(!userHtml.includes('id="view-convert"'), 'User view must not render converter section');
  assert.ok(!userHtml.includes('class="bottom-nav"'), 'User view must not render converter bottom nav');

  const adminRes = await fetch(`${base}/admin`);
  assert.equal(adminRes.status, 200);
  const adminHtml = await adminRes.text();
  assert.ok(adminHtml.includes('id="admin-app"'), 'Admin view must render admin shell');
  assert.ok(adminHtml.includes('id="yt-convert-form"'), 'Admin view must include YouTube converter');
  assert.ok(adminHtml.includes('id="admin-upload-form"'), 'Admin view must include MP3 upload');
  assert.ok(adminHtml.includes('id="admin-view-analytics"'), 'Admin view must include user analytics');
});

test('Visitor analytics records unique devices, filters bots, and reports summary', async (t) => {
  const { createApp } = await import('../server/index.js');
  const app = await createApp();
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => server.close());

  const base = `http://127.0.0.1:${server.address().port}`;
  const ping = (visitorId, ua, extra = {}) =>
    fetch(`${base}/api/analytics/ping`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': ua },
      body: JSON.stringify({ visitorId, event: 'visit', ...extra }),
    });

  assert.equal((await ping('user_android_01', 'Mozilla/5.0 (Linux; Android 14)')).status, 200);
  assert.equal((await ping('user_ios_02', 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0)')).status, 200);
  assert.equal((await ping('user_pc_03', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', { event: 'play', trackTitle: 'មាន់ស្រែ', trackArtist: 'រ៉ាប៊ី' })).status, 200);
  // Duplicate visitor should not inflate unique user count
  assert.equal((await ping('user_android_01', 'Mozilla/5.0 (Linux; Android 14)', { event: 'heartbeat' })).status, 200);
  // Bot should be ignored
  const botRes = await (await ping('bot_001', 'Googlebot/2.1')).json();
  assert.equal(botRes.ignored, true);

  const summaryRes = await fetch(`${base}/api/analytics/summary`);
  assert.equal(summaryRes.status, 200);
  const s = await summaryRes.json();
  assert.ok(s.totalUsers >= 3, `Expected >= 3 totalUsers, got ${s.totalUsers}`);
  assert.ok(s.onlineNow >= 3, `Expected >= 3 onlineNow, got ${s.onlineNow}`);
  assert.ok(s.todayUsers >= 3, `Expected >= 3 todayUsers, got ${s.todayUsers}`);
  assert.ok(s.devices.android >= 1);
  assert.ok(s.devices.ios >= 1);
  assert.ok(s.devices.desktop >= 1);
  assert.equal(s.dailyChart.length, 7);
});

test('rankPopularTracks ranks by playCount, boosts favorites, and diversifies unplayed hits', async () => {
  const { rankPopularTracks } = await import('../public/js/queueHelpers.js');
  const sample = [
    { id: '1', title: 'A1', artist: 'Artist A', playCount: 0, favorite: false },
    { id: '2', title: 'A2', artist: 'Artist A', playCount: 0, favorite: false },
    { id: '3', title: 'B1', artist: 'Artist B', playCount: 15, favorite: false },
    { id: '4', title: 'C1', artist: 'Artist C', playCount: 42, favorite: false },
    { id: '5', title: 'D1', artist: 'Artist D', playCount: 0, favorite: true },
    { id: '6', title: 'E1', artist: 'Artist E', playCount: 0, favorite: false },
  ];

  const ranked = rankPopularTracks(sample, 5);
  assert.equal(ranked.length, 5);
  assert.equal(ranked[0].id, '4'); // 42 plays first
  assert.equal(ranked[1].id, '3'); // 15 plays second
  assert.equal(ranked[2].id, '5'); // favorite third
  // Remaining unplayed slots should diversify artists (not two consecutive Artist A)
  assert.notEqual(ranked[3].artist, ranked[4].artist);
});

test('normalizeFilterOrder & reorderFilterItems preserve defaults and move filter chips cleanly', async () => {
  const { normalizeFilterOrder, reorderFilterItems } = await import('../public/js/queueHelpers.js');
  const defaults = ['all', 'popular', 'artists-modern', 'artists-classic', 'playlists-special', 'favorites', 'offline', 'mix-artists'];

  // Unknown & duplicate IDs are removed and missing defaults are appended
  assert.deepEqual(
    normalizeFilterOrder(['playlists-special', 'unknown', 'all', 'all'], defaults),
    ['playlists-special', 'all', 'popular', 'artists-modern', 'artists-classic', 'favorites', 'offline', 'mix-artists']
  );

  // Move playlists-special before artists-modern (insertAfter = false)
  const movedBefore = reorderFilterItems(defaults, 'playlists-special', 'artists-modern', false);
  assert.equal(movedBefore.indexOf('playlists-special'), 2);
  assert.equal(movedBefore.indexOf('artists-modern'), 3);

  // Move popular after favorites (insertAfter = true)
  const movedAfter = reorderFilterItems(defaults, 'popular', 'favorites', true);
  assert.equal(movedAfter.indexOf('popular'), movedAfter.indexOf('favorites') + 1);
  assert.equal(movedAfter.length, defaults.length);
});

test('Auto-playlist router links Khmer New Year & Dance tracks into special + Artist playlists without duplicating track', async () => {
  const { isKhmerNewYearTrack, isKhmerDanceTrack, findAutoTargetPlaylistIds } = await import('../server/autoPlaylistRouter.js');
  const { addTrack, createPlaylist, deletePlaylist, deleteTrack, readLibrary } = await import('../server/libraryStore.js');

  assert.equal(isKhmerNewYearTrack({ title: 'រាំវង់ឆ្នាំថ្មីកម្ពុជា', artist: 'ខេម' }), true);
  assert.equal(isKhmerNewYearTrack({ title: 'សង្ក្រាន្តស្គាល់ស្នេហ៍', artist: 'វណ្ណដា' }), true);
  assert.equal(isKhmerNewYearTrack({ title: 'កន្ទ្រឹមហុយដី', artist: 'ចឺម' }), true);
  assert.equal(isKhmerNewYearTrack({ title: 'បងយំព្រោះអាណិតអូន', artist: 'ខេម' }), false);

  assert.equal(isKhmerDanceTrack({ title: 'បទញ៉ាក់កន្ត្រាក់អារម្មណ៍', artist: 'រ៉ាប៊ី' }), true);
  assert.equal(isKhmerDanceTrack({ title: 'J+O (Remix)', artist: 'វណ្ណដា' }), true);
  assert.equal(isKhmerDanceTrack({ title: 'បាសបុកបឹមបឹម', artist: 'នី រតនា' }), true);
  assert.equal(isKhmerDanceTrack({ title: 'បងយំព្រោះអាណិតអូន', artist: 'ខេម' }), false);

  // Guard against ខេម vs ខេមរៈ សិរីមន្ត collision
  const mockPls = [
    { id: 'pl-ny', name: 'កម្រងបទចូលឆ្នាំ' },
    { id: 'pl-dance', name: 'បទញ៉ាក់' },
    { id: 'pl-khem', name: 'ខេម' },
    { id: 'pl-ksm', name: 'ខេមរៈ សិរីមន្ត' },
  ];
  const idsKsm = findAutoTargetPlaylistIds({ title: 'រាំវង់កម្ពុជា', artist: 'ខេមរៈ សិរីមន្ត' }, mockPls);
  assert.deepEqual(idsKsm.sort(), ['pl-ksm', 'pl-ny']);
  assert.ok(!idsKsm.includes('pl-khem'), 'ខេមរៈ សិរីមន្ត must not falsely match ខេម');

  const idsDance = findAutoTargetPlaylistIds({ title: 'គីឡូធុងបាស់ Remix', artist: 'ខេម' }, mockPls);
  assert.deepEqual(idsDance.sort(), ['pl-dance', 'pl-khem']);

  // End-to-end local store verification: 1 single track record linked to BOTH playlists
  const nyPl = await createPlaylist('កម្រងបទចូលឆ្នាំ');
  const dancePl = await createPlaylist('បទញ៉ាក់');
  const khemPl = await createPlaylist('ខេម');
  const beforeCount = (await readLibrary()).tracks.length;
  const trackNy = await addTrack({
    id: 'test-auto-ny-1',
    title: 'រាំវង់ចូលឆ្នាំភូមិយើង',
    artist: 'ខេម',
    duration: 210,
    bitrate: 64,
    sizeBytes: 1024,
  });
  const trackDance = await addTrack({
    id: 'test-auto-dance-1',
    title: 'បទញ៉ាក់រាំវក់ Club Mix',
    artist: 'ខេម',
    duration: 195,
    bitrate: 64,
    sizeBytes: 1024,
  });

  try {
    const lib = await readLibrary();
    assert.equal(lib.tracks.length, beforeCount + 2, 'Each track must be stored ONCE (never duplicated)');
    const nyAfter = lib.playlists.find((p) => p.id === nyPl.id);
    const danceAfter = lib.playlists.find((p) => p.id === dancePl.id);
    const khemAfter = lib.playlists.find((p) => p.id === khemPl.id);
    assert.ok(nyAfter.trackIds.includes(trackNy.id), 'Should auto-link New Year song into កម្រងបទចូលឆ្នាំ');
    assert.ok(danceAfter.trackIds.includes(trackDance.id), 'Should auto-link Dance song into បទញ៉ាក់');
    assert.ok(khemAfter.trackIds.includes(trackNy.id), 'Should auto-link New Year song into ខេម');
    assert.ok(khemAfter.trackIds.includes(trackDance.id), 'Should auto-link Dance song into ខេម');
  } finally {
    await deleteTrack(trackNy.id);
    await deleteTrack(trackDance.id);
    await deletePlaylist(nyPl.id);
    await deletePlaylist(dancePl.id);
    await deletePlaylist(khemPl.id);
  }
});

test('sortTracksByReleaseYear orders newest years at the top and mixes artists only within the same year', async () => {
  const { sortTracksByReleaseYear, getTrackReleaseMeta } = await import('../public/js/queueHelpers.js');
  assert.deepEqual(getTrackReleaseMeta({ album: '2026-04-12' }), { releaseDate: '2026-04-12', releaseYear: 2026 });
  assert.deepEqual(getTrackReleaseMeta({ album: 'YouTube MP3' }), { releaseDate: '', releaseYear: 0 });

  const tracks = [
    { id: 'old-1', title: 'Old Classic', artist: 'A', album: '1970-01-01', createdAt: '2026-12-14T10:00:00Z' },
    { id: 'y24-1', title: 'Hit 2024', artist: 'B', album: '2024-06-01', createdAt: '2026-12-14T10:00:00Z' },
    { id: 'y26-1', title: 'Early 2026', artist: 'A', album: '2026-01-15', createdAt: '2026-12-14T10:00:00Z' },
    { id: 'y26-2', title: 'Late 2026', artist: 'A', album: '2026-11-20', createdAt: '2026-12-14T10:00:00Z' },
    { id: 'y26-3', title: 'Mid 2026', artist: 'C', album: '2026-07-05', createdAt: '2026-12-14T10:00:00Z' },
    { id: 'y25-1', title: 'Hit 2025', artist: 'D', album: '2025-08-10', createdAt: '2026-12-14T10:00:00Z' },
    { id: 'unk-1', title: 'Unknown Year', artist: 'E', album: 'YouTube MP3', createdAt: '2026-12-14T10:00:00Z' },
  ];

  // Strict chronological mode
  const strict = sortTracksByReleaseYear(tracks, { mixArtists: false });
  assert.deepEqual(strict.map((t) => t.id), ['y26-2', 'y26-3', 'y26-1', 'y25-1', 'y24-1', 'old-1', 'unk-1']);

  // Mix-artists mode: ALL 2026 tracks stay strictly above 2025, 2024, 1970, unknown!
  const mixed = sortTracksByReleaseYear(tracks, { mixArtists: true });
  assert.deepEqual(
    mixed.map((t) => getTrackReleaseMeta(t).releaseYear),
    [2026, 2026, 2026, 2025, 2024, 1970, 0]
  );
  // Within 2026, the two Artist A tracks are separated by Artist C!
  assert.notEqual(mixed[0].artist, mixed[1].artist);
});

test('findNextPlayableIndex & findPrevPlayableIndex skip uncached tracks while offline and honor shuffle/repeat', async () => {
  const { findNextPlayableIndex, findPrevPlayableIndex } = await import('../public/js/queueHelpers.js');
  const queue = [
    { id: 't1', artist: 'A' },
    { id: 't2', artist: 'B' },
    { id: 't3', artist: 'C' },
    { id: 't4', artist: 'A' },
    { id: 't5', artist: 'D' },
  ];
  const offlineIds = new Set(['t1', 't3', 't5']);

  // Offline linear advance skips t2 and t4, wraps on repeat='all'
  assert.equal(findNextPlayableIndex({ queue, currentIndex: 0, isOffline: true, offlineIds, repeat: 'all' }), 2);
  assert.equal(findNextPlayableIndex({ queue, currentIndex: 2, isOffline: true, offlineIds, repeat: 'all' }), 4);
  assert.equal(findNextPlayableIndex({ queue, currentIndex: 4, isOffline: true, offlineIds, repeat: 'all' }), 0);
  assert.equal(findNextPlayableIndex({ queue, currentIndex: 4, isOffline: true, offlineIds, repeat: 'off' }), -1);

  // Offline backward advance skips t4 and t2
  assert.equal(findPrevPlayableIndex({ queue, currentIndex: 4, isOffline: true, offlineIds, repeat: 'all' }), 2);
  assert.equal(findPrevPlayableIndex({ queue, currentIndex: 2, isOffline: true, offlineIds, repeat: 'all' }), 0);
  assert.equal(findPrevPlayableIndex({ queue, currentIndex: 0, isOffline: true, offlineIds, repeat: 'all' }), 4);

  // Offline shuffle only picks from cached tracks and avoids same artist when possible
  const picked = findNextPlayableIndex({
    queue,
    currentIndex: 0,
    shuffle: true,
    isOffline: true,
    offlineIds,
    randomFn: () => 0.9,
  });
  assert.ok(picked === 2 || picked === 4, `Expected offline track index 2 or 4, got ${picked}`);

  // skipIds circuit breaker skips failed tracks
  assert.equal(
    findNextPlayableIndex({
      queue,
      currentIndex: 0,
      isOffline: true,
      offlineIds,
      skipIds: new Set(['t3']),
      repeat: 'all',
    }),
    4
  );
});

test('BackgroundAudioEngine handles offline 10-track queue, lock-screen pause/play, and video interruption recovery', async () => {
  // Minimal browser-like harness for BackgroundAudioEngine
  const prevGlobals = {
    window: globalThis.window,
    document: globalThis.document,
    navigator: globalThis.navigator,
    localStorage: globalThis.localStorage,
    Audio: globalThis.Audio,
    MediaMetadata: globalThis.MediaMetadata,
    indexedDB: globalThis.indexedDB,
    URL: globalThis.URL,
  };

  class MockAudio extends EventTarget {
    constructor() {
      super();
      this._src = '';
      this.preload = '';
      this.playsInline = false;
      this.playbackRate = 1;
      this.paused = true;
      this.ended = false;
      this.muted = false;
      this.volume = 1;
      this.currentTime = 0;
      this.duration = 180;
      this.readyState = 4;
      this.networkState = 1;
      this.error = null;
      this.attrs = {};
      this.playCalls = 0;
      this.failNextPlayOnce = false;
    }
    set src(val) {
      this._src = val;
      this.ended = false;
      this.error = null;
      this.networkState = val ? 1 : 3;
      this.readyState = val ? 4 : 0;
    }
    get src() {
      return this._src;
    }
    setAttribute(k, v) {
      this.attrs[k] = v;
    }
    removeAttribute(k) {
      if (k === 'src') this.src = '';
      delete this.attrs[k];
    }
    load() {
      this.readyState = this._src ? 4 : 0;
    }
    play() {
      this.playCalls += 1;
      if (this.failNextPlayOnce) {
        this.failNextPlayOnce = false;
        this.paused = true;
        return Promise.reject(new Error('Simulated lock-screen stale decoder'));
      }
      this.paused = false;
      this.ended = false;
      this.dispatchEvent(new Event('play'));
      this.dispatchEvent(new Event('playing'));
      return Promise.resolve();
    }
    pause() {
      const wasPlaying = !this.paused;
      this.paused = true;
      if (wasPlaying) {
        this.dispatchEvent(new Event('pause'));
      }
    }
  }

  const offlineBlobs = new Map();
  for (let i = 1; i <= 10; i += 1) {
    if (i === 5) continue; // Track 5 is intentionally NOT cached offline!
    offlineBlobs.set(`tr-${i}`, {
      id: `tr-${i}`,
      audioBlob: new Blob([`fake-mp3-data-${i}`], { type: 'audio/mpeg' }),
      coverBlob: null,
      sizeBytes: 1024,
    });
  }

  const mockIdb = {
    open() {
      const req = {};
      queueMicrotask(() => {
        req.result = {
          objectStoreNames: { contains: () => true },
          transaction: () => ({
            objectStore: () => ({
              get(id) {
                const gReq = {};
                queueMicrotask(() => {
                  gReq.result = offlineBlobs.get(id) || null;
                  gReq.onsuccess?.();
                });
                return gReq;
              },
            }),
          }),
        };
        req.onsuccess?.();
      });
      return req;
    },
  };

  const mediaActions = new Map();
  const audioSession = new EventTarget();
  audioSession.type = 'auto';
  audioSession.state = 'inactive';

  const docTarget = new EventTarget();
  docTarget.hidden = false;
  docTarget.body = { appendChild() {} };
  docTarget.createElement = () => ({
    style: {},
    setAttribute() {},
    appendChild() {},
  });

  const winTarget = new EventTarget();
  winTarget.location = { origin: 'https://lsten-music.vercel.app' };
  winTarget.setTimeout = setTimeout;

  const store = new Map();
  const nav = {
    onLine: false, // Simulate offline phone!
    audioSession,
    mediaSession: {
      playbackState: 'none',
      metadata: null,
      setActionHandler(action, fn) {
        mediaActions.set(action, fn);
      },
      setPositionState() {},
    },
  };

  let blobCounter = 0;
  const revokedUrls = [];
  const origCreateObj = URL.createObjectURL;
  const origRevokeObj = URL.revokeObjectURL;

  globalThis.window = winTarget;
  globalThis.document = docTarget;
  Object.defineProperty(globalThis, 'navigator', { value: nav, configurable: true });
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
  };
  globalThis.Audio = MockAudio;
  globalThis.MediaMetadata = class MediaMetadata {
    constructor(init) {
      Object.assign(this, init);
    }
  };
  globalThis.indexedDB = mockIdb;
  URL.createObjectURL = () => `blob:mock-${++blobCounter}`;
  URL.revokeObjectURL = (u) => revokedUrls.push(u);

  try {
    const { BackgroundAudioEngine } = await import(`../public/js/player.js?test=${Date.now()}`);
    const engine = new BackgroundAudioEngine();
    assert.equal(audioSession.type, 'playback', 'AudioSession type should be configured as playback');

    const queue = Array.from({ length: 10 }, (_, idx) => ({
      id: `tr-${idx + 1}`,
      title: `Song ${idx + 1}`,
      artist: `Artist ${idx + 1}`,
      duration: 180,
      audioUrl: `https://cloud.example/tr-${idx + 1}.mp3`,
    }));
    engine.setOfflineIds(new Set([...offlineBlobs.keys()]));

    // 1) Offline 10-track continuous playback: should play tr-1..tr-4, skip uncached tr-5, and keep going to tr-10!
    await engine.setQueue(queue, 'tr-1');
    assert.equal(engine.currentTrack.id, 'tr-1');
    assert.equal(engine.isPlaying, true);
    assert.ok(engine.mainAudio.src.startsWith('blob:mock-'), 'Track 1 should play from offline blob');

    const playedIds = [engine.currentTrack.id];
    for (let step = 0; step < 8; step += 1) {
      // Allow background pre-stager to prepare next offline blob
      await new Promise((r) => setTimeout(r, 15));
      assert.ok(engine.preloadedNext, `Next offline track should be pre-staged before step ${step + 1} ends`);
      engine.mainAudio.ended = true;
      engine.mainAudio.dispatchEvent(new Event('ended'));
      await new Promise((r) => setTimeout(r, 20));
      playedIds.push(engine.currentTrack.id);
      assert.equal(engine.isPlaying, true, `Should stay playing after advancing to ${engine.currentTrack.id}`);
    }
    assert.deepEqual(
      playedIds,
      ['tr-1', 'tr-2', 'tr-3', 'tr-4', 'tr-6', 'tr-7', 'tr-8', 'tr-9', 'tr-10'],
      'Must advance through all 9 cached offline tracks smoothly and skip uncached tr-5 without stopping'
    );
    assert.ok(revokedUrls.length >= 7, 'Old blob URLs must be revoked to prevent mobile RAM exhaustion');

    // 2) Lock-screen Pause -> Play (including stale decoder recovery + non-toggling MediaSession play)
    docTarget.hidden = true;
    engine.mainAudio.currentTime = 42;
    mediaActions.get('pause')();
    assert.equal(engine.isPlaying, false);
    assert.equal(engine.userPaused, true);
    assert.equal(nav.mediaSession.playbackState, 'paused');

    // Simulate OS reclaiming decoder while paused on lock screen so initial play() rejects once
    engine.mainAudio.failNextPlayOnce = true;
    await mediaActions.get('play')();
    assert.equal(engine.isPlaying, true, 'Lock-screen play must recover and resume playback without opening app');
    assert.equal(nav.mediaSession.playbackState, 'playing');

    // Calling MediaSession 'play' again while already playing must NOT toggle it back to paused!
    await mediaActions.get('play')();
    assert.equal(engine.isPlaying, true, 'Duplicate MediaSession play action must never toggle back to pause');

    // Calling MediaSession 'stop' (OEM lock screens) must pause without losing position
    mediaActions.get('stop')();
    assert.equal(engine.isPlaying, false);
    assert.ok(engine._lastKnownTime >= 40, 'Stop action should preserve playback position for lock-screen resume');
    await mediaActions.get('play')();
    assert.equal(engine.isPlaying, true);

    // 3) External app video interruption -> automatic sound resume
    // Simulate OS involuntarily pausing audio when user watches a video in another app
    engine.mainAudio.paused = true;
    engine.mainAudio.dispatchEvent(new Event('pause'));
    assert.equal(engine.interruptedBySystem, true, 'Involuntary OS pause must flag interruptedBySystem');
    assert.equal(engine.userPaused, false);

    // 3a) iOS AudioSession transitions interrupted -> inactive when external interruption ends -> resumes automatically
    audioSession.state = 'interrupted';
    audioSession.dispatchEvent(new Event('statechange'));
    audioSession.state = 'inactive';
    audioSession.dispatchEvent(new Event('statechange'));
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(engine.isPlaying, true, 'Audio must auto-resume when iOS AudioSession leaves interrupted -> inactive');

    // 3b) iOS AudioSession returns to 'active' -> resumes automatically
    engine.mainAudio.paused = true;
    engine.mainAudio.dispatchEvent(new Event('pause'));
    audioSession.state = 'active';
    audioSession.dispatchEvent(new Event('statechange'));
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(engine.isPlaying, true, 'Audio must auto-resume when AudioSession returns to active');

    // 3b) External video pauses audio again, then user returns to app (visibilitychange -> visible)
    engine.mainAudio.paused = true;
    engine.mainAudio.dispatchEvent(new Event('pause'));
    assert.equal(engine.interruptedBySystem, true);
    docTarget.hidden = false;
    docTarget.dispatchEvent(new Event('visibilitychange'));
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(engine.isPlaying, true, 'Audio must auto-resume when returning to app after external video');

    // 3c) Intentional user pause must NEVER auto-resume on visibilitychange
    engine.pause({ byUser: true });
    assert.equal(engine.userPaused, true);
    assert.equal(engine.interruptedBySystem, false);
    docTarget.hidden = true;
    docTarget.hidden = false;
    docTarget.dispatchEvent(new Event('visibilitychange'));
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(engine.isPlaying, false, 'Intentional user pause must stay paused when returning to foreground');

    // 4) Updating lyrics via AI generation or editor must NEVER interrupt audio, reset MediaMetadata, or reload src
    await engine.play();
    assert.equal(engine.isPlaying, true);
    const prevSrc = engine.mainAudio.src;
    const prevPlayCalls = engine.mainAudio.playCalls;
    const prevMetadata = nav.mediaSession.metadata;
    let queueChangedOnLyricsOnly = false;
    engine.addEventListener('queuechange', () => {
      queueChangedOnLyricsOnly = true;
    });
    engine.syncUpdatedTrack({
      ...engine.currentTrack,
      lyrics: '[00:01.00] ទំនុកច្រៀងថ្មី\n[00:05.00] ជួរទីពីរ',
    });
    assert.equal(engine.currentTrack.lyrics, '[00:01.00] ទំនុកច្រៀងថ្មី\n[00:05.00] ជួរទីពីរ');
    assert.equal(engine.isPlaying, true, 'Song must remain playing after lyrics update');
    assert.equal(engine.mainAudio.src, prevSrc, 'Audio src must remain untouched after lyrics update');
    assert.equal(engine.mainAudio.playCalls, prevPlayCalls, 'Audio must not restart on lyrics update');
    assert.equal(nav.mediaSession.metadata, prevMetadata, 'MediaMetadata must not reset when only lyrics changed');
    assert.equal(queueChangedOnLyricsOnly, false, 'Queue should not rebuild when only lyrics changed');

    // 4b) ensurePlaybackActive recovers involuntary pause without disturbing intentional user pause
    engine.mainAudio.paused = true;
    engine.mainAudio.dispatchEvent(new Event('pause'));
    engine.ensurePlaybackActive();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(engine.isPlaying, true, 'ensurePlaybackActive must resume involuntary pause');

    engine.pause({ byUser: true });
    engine.ensurePlaybackActive();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(engine.isPlaying, false, 'ensurePlaybackActive must never override intentional user pause');

    // 4c) updateOfflineTrackMeta persists lyrics without touching IndexedDB audioBlob or calling fetch
    const { updateOfflineTrackMeta } = await import(`../public/js/offlineStore.js?test=${Date.now()}`);
    updateOfflineTrackMeta({ ...engine.currentTrack, lyrics: '[00:02.00] Offline lyric saved' });
    const rawMeta = store.get('sorasound_offline_meta_v1');
    assert.ok(rawMeta && rawMeta.includes('Offline lyric saved'), 'updateOfflineTrackMeta should persist updated lyrics');
  } finally {
    URL.createObjectURL = origCreateObj;
    URL.revokeObjectURL = origRevokeObj;
    globalThis.window = prevGlobals.window;
    globalThis.document = prevGlobals.document;
    Object.defineProperty(globalThis, 'navigator', { value: prevGlobals.navigator, configurable: true });
    globalThis.localStorage = prevGlobals.localStorage;
    globalThis.Audio = prevGlobals.Audio;
    globalThis.MediaMetadata = prevGlobals.MediaMetadata;
    globalThis.indexedDB = prevGlobals.indexedDB;
  }
});

test('Supabase keepalive pings both PostgREST (Postgres) and Storage API across all pools (including Pool 6) and Vercel schedule handler works', async (t) => {
  const { keepAliveAllSupabasePools, resetPoolKeepaliveState } = await import('../server/supabaseClient.js');
  const { POST: schedulePost } = await import('../api/schedules/supabase-keepalive.js');

  const hits = { pool1Db: 0, pool1Storage: 0, pool6Db: 0, pool6Storage: 0 };

  const mockPool1 = express();
  mockPool1.use(express.json());
  mockPool1.get('/rest/v1/tracks', (_req, res) => {
    hits.pool1Db += 1;
    res.json([]);
  });
  mockPool1.post('/storage/v1/object/list/music', (_req, res) => {
    hits.pool1Storage += 1;
    res.json([]);
  });

  const mockPool6 = express();
  mockPool6.use(express.json());
  mockPool6.get('/rest/v1/', (_req, res) => {
    hits.pool6Db += 1;
    res.json({ swagger: '2.0' });
  });
  mockPool6.post('/storage/v1/object/list/music', (_req, res) => {
    hits.pool6Storage += 1;
    res.json([]);
  });

  const s1 = await new Promise((resolve) => {
    const s = mockPool1.listen(0, '127.0.0.1', () => resolve(s));
  });
  const s6 = await new Promise((resolve) => {
    const s = mockPool6.listen(0, '127.0.0.1', () => resolve(s));
  });
  const app = await createApp();
  const appServer = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });

  t.after(() => {
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_PUBLISHABLE_KEY;
    delete process.env.SUPABASE_SECRET_KEY;
    delete process.env.SUPABASE_BUCKET;
    delete process.env.SUPABASE_STORAGE_6_URL;
    delete process.env.SUPABASE_STORAGE_6_SECRET_KEY;
    delete process.env.SUPABASE_STORAGE_6_BUCKET;
    resetPoolKeepaliveState();
    s1.close();
    s6.close();
    appServer.close();
  });

  process.env.SUPABASE_URL = `http://127.0.0.1:${s1.address().port}`;
  process.env.SUPABASE_PUBLISHABLE_KEY = 'pub1';
  process.env.SUPABASE_SECRET_KEY = 'sec1';
  process.env.SUPABASE_BUCKET = 'music';
  process.env.SUPABASE_STORAGE_6_URL = `http://127.0.0.1:${s6.address().port}`;
  process.env.SUPABASE_STORAGE_6_SECRET_KEY = 'sec6';
  process.env.SUPABASE_STORAGE_6_BUCKET = 'music';
  resetPoolKeepaliveState();

  // 1) GET /api/keepalive pings both Pool 1 and Pool 6 (Postgres + Storage)
  const appUrl = `http://127.0.0.1:${appServer.address().port}`;
  const res = await fetch(`${appUrl}/api/keepalive`);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.ok, true);
  assert.equal(data.total, 2);
  assert.equal(data.alive, 2);
  assert.equal(hits.pool1Db, 1);
  assert.equal(hits.pool1Storage, 1);
  assert.equal(hits.pool6Db, 1);
  assert.equal(hits.pool6Storage, 1);
  assert.equal(data.pools[1].index, 6);
  assert.equal(data.pools[1].dbOk, true);
  assert.equal(data.pools[1].storageOk, true);
  assert.equal(data.pools[1].secretKey, undefined);

  // 2) Health reports keepalive summary
  const health = await (await fetch(`${appUrl}/api/health`)).json();
  assert.equal(health.cloud.keepalive.alive, 2);
  assert.equal(health.cloud.keepalive.total, 2);

  // 3) Private Vercel Schedule handler invokes keepalive cleanly
  const schedPkg = await import('@vercel/schedules');
  const scheduleReq = new Request('https://example.com/api/schedules/supabase-keepalive', {
    method: 'POST',
    headers: {
      [schedPkg.CLOUD_EVENT_ID_HEADER]: 'exec-test-1',
      [schedPkg.CLOUD_EVENT_SPEC_VERSION_HEADER]: '1.0',
      [schedPkg.CLOUD_EVENT_TYPE_HEADER]: schedPkg.SCHEDULE_CLOUD_EVENT_TYPE,
      [schedPkg.CLOUD_EVENT_SOURCE_HEADER]: 'vercel-schedules',
      [schedPkg.SCHEDULE_ID_HEADER]: 'sched-1',
      [schedPkg.SCHEDULE_NAME_HEADER]: 'supabase-keepalive',
      [schedPkg.SCHEDULE_NAMESPACE_HEADER]: 'default',
      [schedPkg.SCHEDULE_SCHEDULED_AT_HEADER]: new Date().toISOString(),
      [schedPkg.SCHEDULE_SOURCE_HEADER]: 'static',
      [schedPkg.SCHEDULE_EXPRESSION_HEADER]: '0 3 * * *',
    },
  });
  const schedRes = await schedulePost(scheduleReq);
  assert.equal(schedRes.status, 200);
  assert.equal(hits.pool1Db, 2);
  assert.equal(hits.pool6Db, 2);
  assert.equal(hits.pool6Storage, 2);

  // 4) Direct helper honors force=true
  const direct = await keepAliveAllSupabasePools({ force: true, timeoutMs: 3000 });
  assert.equal(direct.alive, 2);
});

test('Web Push notifications auto-generate VAPID keys, subscribe devices, notify on new playlists/tracks, broadcast, and prune expired 410 endpoints', async (t) => {
  ensureStorageDirs();
  const { resetPushCacheForTest, setPushSenderForTest } = await import('../server/pushService.js');
  const app = await createApp();
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const delivered = [];
  let failEndpointOnce410 = '';
  setPushSenderForTest(async (sub, payloadStr) => {
    if (failEndpointOnce410 && sub.endpoint === failEndpointOnce410) {
      const err = new Error('Gone');
      err.statusCode = 410;
      throw err;
    }
    delivered.push({ endpoint: sub.endpoint, payload: JSON.parse(payloadStr) });
  });

  const ep1 = `https://push.example.test/sub-${Date.now()}-1`;
  const ep2 = `https://push.example.test/sub-${Date.now()}-2`;
  let createdPlId = null;

  t.after(async () => {
    setPushSenderForTest(null);
    resetPushCacheForTest();
    await fetch(`${baseUrl}/api/push/unsubscribe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ endpoint: ep1 }),
    }).catch(() => {});
    await fetch(`${baseUrl}/api/push/unsubscribe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ endpoint: ep2 }),
    }).catch(() => {});
    if (createdPlId) {
      await fetch(`${baseUrl}/api/playlists/${createdPlId}`, { method: 'DELETE' }).catch(() => {});
    }
    server.close();
  });

  // 1) Public VAPID key is available automatically
  const keyRes = await fetch(`${baseUrl}/api/push/public-key`);
  assert.equal(keyRes.status, 200);
  const keyData = await keyRes.json();
  assert.equal(keyData.enabled, true);
  assert.ok(keyData.publicKey.length > 40);

  // 2) Subscribe 2 devices
  for (const ep of [ep1, ep2]) {
    const subRes = await fetch(`${baseUrl}/api/push/subscribe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        subscription: { endpoint: ep, keys: { p256dh: 'test-p256dh-key', auth: 'test-auth-key' } },
      }),
    });
    assert.equal(subRes.status, 201);
  }

  // 3) Creating a new artist album/playlist automatically pushes notification to all devices
  const plRes = await fetch(`${baseUrl}/api/playlists`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'វណ្ណដា New Album' }),
  });
  assert.equal(plRes.status, 201);
  const plJson = await plRes.json();
  createdPlId = plJson.playlist.id;

  const albumPushes = delivered.filter((d) => d.payload.playlistId === createdPlId);
  assert.equal(albumPushes.length, 2);
  assert.ok(albumPushes[0].payload.title.includes('វណ្ណដា New Album'));
  assert.equal(albumPushes[0].payload.url, `/?playlist=${encodeURIComponent(createdPlId)}`);

  // 4) Manual broadcast prunes expired 410 subscription automatically
  failEndpointOnce410 = ep2;
  const bcRes = await fetch(`${baseUrl}/api/push/broadcast`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: '🎵 បទថ្មី!', body: 'ចុចស្ដាប់ឥឡូវ' }),
  });
  assert.equal(bcRes.status, 200);
  const bcJson = await bcRes.json();
  assert.equal(bcJson.ok, true);
  assert.equal(bcJson.removed, 1);
  assert.ok(bcJson.sent >= 1);

  // 5) Unsubscribe cleans remaining test endpoint
  const unsubRes = await fetch(`${baseUrl}/api/push/unsubscribe`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ endpoint: ep1 }),
  });
  assert.equal(unsubRes.status, 200);
});

test('Newly released tracks stay strictly at the very top, capped at 20 with older overflow moved to their release year', async () => {
  const { MAX_NEW_RELEASES, getNewReleaseIdSet, isRecentlyReleasedTrack, sortTracksByReleaseYear } =
    await import('../public/js/queueHelpers.js');
  const nowMs = Date.parse('2026-12-23T09:00:00Z');
  assert.equal(MAX_NEW_RELEASES, 20);

  const tracks = [
    { id: 'old1', title: 'Old 2026 A1', artist: 'Artist A', releaseDate: '2026-04-10', createdAt: '2026-12-13T10:00:00Z' },
    { id: 'old2', title: 'Old 2026 A2', artist: 'Artist A', releaseDate: '2026-05-12', createdAt: '2026-12-13T10:00:00Z' },
    { id: 'old3', title: 'Old 2026 A3', artist: 'Artist A', releaseDate: '2026-06-15', createdAt: '2026-12-13T10:00:00Z' },
    { id: 'old4', title: 'Old 2026 B1', artist: 'Artist B', releaseDate: '2026-07-01', createdAt: '2026-12-13T10:00:00Z' },
    { id: 'classic', title: 'Classic 2017', artist: 'Artist C', releaseDate: '2017-03-13', createdAt: '2026-12-22T10:00:00Z' },
    { id: 'recent2', title: 'Dec 02 Track', artist: 'Artist D', releaseDate: '2026-12-02', createdAt: '2026-12-14T10:00:00Z' },
    { id: 'brandnew', title: 'ក្បែរ', artist: 'ស៊ូ ស៊ីរីកា', releaseDate: '2026-12-22', createdAt: '2026-12-23T08:43:00Z' },
    { id: 'freshmp3', title: 'Fresh Upload', artist: 'Artist E', releaseDate: '', createdAt: '2026-12-23T08:00:00Z' },
  ];

  assert.equal(isRecentlyReleasedTrack(tracks.find((t) => t.id === 'brandnew'), nowMs), true);
  assert.equal(isRecentlyReleasedTrack(tracks.find((t) => t.id === 'recent2'), nowMs), true);
  assert.equal(isRecentlyReleasedTrack(tracks.find((t) => t.id === 'freshmp3'), nowMs), true);
  assert.equal(isRecentlyReleasedTrack(tracks.find((t) => t.id === 'old1'), nowMs), false);
  assert.equal(isRecentlyReleasedTrack(tracks.find((t) => t.id === 'classic'), nowMs), false);

  const sorted = sortTracksByReleaseYear(tracks, { mixArtists: true, nowMs });
  assert.equal(sorted[0].id, 'brandnew', 'Brand-new release must be #1 at the very top');
  assert.equal(sorted[1].id, 'recent2', 'Second newest dated release must be #2');
  assert.equal(sorted[2].id, 'freshmp3', 'Fresh MP3 upload without old date stays in top new group');
  assert.equal(sorted[3].id, 'old4', 'Within older 2026 tracks, newest date (2026-07-01) still leads');
  assert.equal(sorted[sorted.length - 1].id, 'classic', '2017 classic remains in 2017 section');

  // Verify 20-track cap: when 25 tracks are within the 30-day window (including cross-year overflow),
  // only the 20 newest stay in New Releases and the 5 oldest automatically move to their year buckets.
  const crossYearNow = Date.parse('2027-01-10T12:00:00Z');
  const batch25 = [];
  for (let i = 0; i < 25; i += 1) {
    const dt = new Date(crossYearNow - i * 24 * 60 * 60 * 1000);
    const isoDate = dt.toISOString().slice(0, 10);
    batch25.push({
      id: `n-${i + 1}`,
      title: `Track ${i + 1}`,
      artist: `Artist ${i + 1}`,
      releaseDate: isoDate,
      createdAt: dt.toISOString(),
    });
  }
  const older2026 = {
    id: 'older-2026',
    title: 'Older 2026',
    artist: 'Artist Z',
    releaseDate: '2026-08-15',
    createdAt: '2026-08-16T00:00:00Z',
  };
  const newSet = getNewReleaseIdSet([...batch25, older2026], { nowMs: crossYearNow });
  assert.equal(newSet.size, 20, 'New Releases must be capped strictly at 20 tracks');
  assert.equal(newSet.has('n-1'), true);
  assert.equal(newSet.has('n-20'), true);
  assert.equal(newSet.has('n-21'), false, '21st oldest recent track must overflow out of New Releases');
  assert.equal(newSet.has('n-25'), false, '25th oldest recent track must overflow out of New Releases');

  const sorted25 = sortTracksByReleaseYear([...batch25, older2026], { mixArtists: true, nowMs: crossYearNow });
  assert.equal(sorted25[0].id, 'n-1');
  assert.equal(sorted25[19].id, 'n-20');
  // Overflow tracks n-21..n-25 (Dec 2026) appear right at the top of the 2026 year bucket ahead of older-2026
  assert.equal(sorted25[20].id, 'n-21');
  assert.equal(sorted25[25].id, 'older-2026');
});

test('App Intro Voice API supports upload, audio streaming, enable/volume toggle, and delete', async (t) => {
  const { resetIntroCacheForTest } = await import('../server/introStore.js');
  resetIntroCacheForTest();

  const { createApp } = await import('../server/index.js');
  const app = await createApp();
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    await fetch(`${baseUrl}/api/intro`, { method: 'DELETE' }).catch(() => {});
    server.close();
  });

  // 1) Upload a tiny valid WAV voice sample
  const wavBuf = Buffer.alloc(44 + 200);
  wavBuf.write('RIFF', 0);
  wavBuf.writeUInt32LE(36 + 200, 4);
  wavBuf.write('WAVE', 8);
  wavBuf.write('fmt ', 12);
  wavBuf.writeUInt32LE(16, 16);
  wavBuf.writeUInt16LE(1, 20);
  wavBuf.writeUInt16LE(1, 22);
  wavBuf.writeUInt32LE(22050, 24);
  wavBuf.writeUInt32LE(44100, 28);
  wavBuf.writeUInt16LE(2, 32);
  wavBuf.writeUInt16LE(16, 34);
  wavBuf.write('data', 36);
  wavBuf.writeUInt32LE(200, 40);

  const fd = new FormData();
  fd.append('audio', new Blob([wavBuf], { type: 'audio/wav' }), 'my-voice.wav');
  fd.append('volume', '0.9');

  const uploadRes = await fetch(`${baseUrl}/api/intro`, { method: 'POST', body: fd });
  assert.equal(uploadRes.status, 201);
  const uploadJson = await uploadRes.json();
  assert.equal(uploadJson.intro.enabled, true);
  assert.equal(uploadJson.intro.hasAudio, true);
  assert.equal(uploadJson.intro.volume, 0.9);
  assert.ok(uploadJson.intro.audioUrl.startsWith('/api/intro/audio?v='));

  // 2) GET /api/intro returns saved config
  const getRes = await fetch(`${baseUrl}/api/intro`);
  assert.equal(getRes.status, 200);
  const getJson = await getRes.json();
  assert.equal(getJson.intro.enabled, true);
  assert.equal(getJson.intro.fileName, 'my-voice.wav');

  // 3) GET /api/intro/audio serves audio bytes (and supports Range)
  const audioRes = await fetch(`${baseUrl}${getJson.intro.audioUrl}`);
  assert.equal(audioRes.status, 200);
  const bytes = Buffer.from(await audioRes.arrayBuffer());
  assert.equal(bytes.length, wavBuf.length);

  // 4) PATCH /api/intro toggles enabled & adjusts volume
  const patchRes = await fetch(`${baseUrl}/api/intro`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled: false, volume: 0.65 }),
  });
  assert.equal(patchRes.status, 200);
  const patchJson = await patchRes.json();
  assert.equal(patchJson.intro.enabled, false);
  assert.equal(patchJson.intro.volume, 0.65);

  // 5) DELETE /api/intro cleans up config & audio
  const delRes = await fetch(`${baseUrl}/api/intro`, { method: 'DELETE' });
  assert.equal(delRes.status, 200);
  const delJson = await delRes.json();
  assert.equal(delJson.intro.hasAudio, false);
  assert.equal(delJson.intro.enabled, false);
});

test('Auto-playlist router routes Kantrum tracks into កន្ទ្រឹម and matching artist playlist', async () => {
  const { findAutoTargetPlaylistIds, isKhmerKantrumTrack, isSpecialCollectionPlaylist } =
    await import('../server/autoPlaylistRouter.js');

  const playlists = [
    { id: 'pl-ny', name: 'កម្រងបទចូលឆ្នាំ' },
    { id: 'pl-k', name: 'កន្ទ្រឹម' },
    { id: 'pl-a1', name: 'ខេមរៈ សិរីមន្ត' },
    { id: 'pl-a2', name: 'ព្រាប សុវត្ថិ' },
  ];
  assert.equal(isSpecialCollectionPlaylist(playlists[1]), true);
  assert.equal(isKhmerKantrumTrack({ title: 'កន្ទ្រឹមស្រុកស្រែ', artist: 'ខេមរៈ សិរីមន្ត' }), true);
  assert.equal(isKhmerKantrumTrack({ title: 'កន្រ្ទឹមចូលឆ្នាំ', artist: 'ព្រាប សុវត្ថិ' }), true);
  assert.equal(isKhmerKantrumTrack({ title: 'ស្នេហ៍ក្បែរផ្ទះ', artist: 'វ៉ាន់ នីឡា' }), false);

  const targets = findAutoTargetPlaylistIds(
    { title: 'កន្ទ្រឹមស្រុកស្រែ', artist: 'ខេមរៈ សិរីមន្ត' },
    playlists
  );
  assert.ok(targets.includes('pl-k'), 'Should auto-route into កន្ទ្រឹម');
  assert.ok(targets.includes('pl-a1'), 'Should auto-route into artist playlist');
  assert.ok(!targets.includes('pl-a2'), 'Should not route to unrelated artist');
});

test('Cloud converter detection respects VERCEL + Linux runtime and falls back cleanly on Windows tests', async () => {
  const { isCloudConverterEnabled } = await import('../server/youtubeService.js');
  const prevVercel = process.env.VERCEL;
  const prevDisable = process.env.SORASOUND_DISABLE_CLOUD_CONVERTER;
  try {
    process.env.VERCEL = '1';
    delete process.env.SORASOUND_DISABLE_CLOUD_CONVERTER;
    assert.equal(isCloudConverterEnabled(), process.platform === 'linux');

    process.env.SORASOUND_DISABLE_CLOUD_CONVERTER = '1';
    assert.equal(isCloudConverterEnabled(), false);
  } finally {
    if (prevVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = prevVercel;
    if (prevDisable === undefined) delete process.env.SORASOUND_DISABLE_CLOUD_CONVERTER;
    else process.env.SORASOUND_DISABLE_CLOUD_CONVERTER = prevDisable;
  }
});

test('Studio Instrumental API supports upload, track metadata flags, streaming, and removal', async (t) => {
  const { resetInstrumentalCache } = await import('../server/instrumentalStore.js');
  resetInstrumentalCache();

  const app = await createApp();
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  let createdTrackId = null;

  t.after(async () => {
    if (createdTrackId) {
      await fetch(`${baseUrl}/api/tracks/${encodeURIComponent(createdTrackId)}`, {
        method: 'DELETE',
      }).catch(() => {});
    }
    server.close();
  });

  // 1) Upload main track
  const origBytes = Buffer.from('ID3-ORIGINAL-TRACK-DATA');
  const trackFd = new FormData();
  trackFd.append('files', new Blob([origBytes], { type: 'audio/mpeg' }), 'karaoke-test-song.mp3');
  const upTrackRes = await fetch(`${baseUrl}/api/tracks/upload`, { method: 'POST', body: trackFd });
  assert.equal(upTrackRes.status, 201);
  const upTrackJson = await upTrackRes.json();
  createdTrackId = upTrackJson.tracks[0].id;
  assert.equal(upTrackJson.tracks[0].hasInstrumental, false);
  assert.equal(upTrackJson.tracks[0].instrumentalUrl, null);

  // 2) Upload Studio Instrumental for that track
  const instBytes = Buffer.from('ID3-PURE-STUDIO-INSTRUMENTAL-100');
  const instFd = new FormData();
  instFd.append('file', new Blob([instBytes], { type: 'audio/mpeg' }), 'song-inst.mp3');
  const upInstRes = await fetch(
    `${baseUrl}/api/tracks/${encodeURIComponent(createdTrackId)}/instrumental`,
    { method: 'POST', body: instFd }
  );
  assert.equal(upInstRes.status, 200);
  const upInstJson = await upInstRes.json();
  assert.equal(upInstJson.track.hasInstrumental, true);
  assert.ok(upInstJson.track.instrumentalUrl.includes('?instrumental=1'));

  // 3) Stream instrumental audio and verify exact bytes
  const streamRes = await fetch(`${baseUrl}${upInstJson.track.instrumentalUrl}`);
  assert.equal(streamRes.status, 200);
  const streamedBuf = Buffer.from(await streamRes.arrayBuffer());
  assert.deepEqual(streamedBuf, instBytes);

  // 4) Delete instrumental audio and verify cleanup
  const delInstRes = await fetch(
    `${baseUrl}/api/tracks/${encodeURIComponent(createdTrackId)}/instrumental`,
    { method: 'DELETE' }
  );
  assert.equal(delInstRes.status, 200);
  const delInstJson = await delInstRes.json();
  assert.equal(delInstJson.track.hasInstrumental, false);
  assert.equal(delInstJson.track.instrumentalUrl, null);
});
