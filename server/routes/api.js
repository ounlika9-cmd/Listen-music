import crypto from 'node:crypto';
import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import express from 'express';
import multer from 'multer';
import QRCode from 'qrcode';
import {
  AUDIO_DIR,
  COVERS_DIR,
  PORT,
  PUBLIC_DIR,
  ensureStorageDirs,
  getAppPasscode,
  getConverterApiUrl,
  getExternalStorageConfig,
  getGeminiConfig,
  getLanUrls,
  getSupabasePoolSoftLimitBytes,
  getSupabaseStoragePools,
  isVercelRuntime,
} from '../config.js';
import { jobManager } from '../jobManager.js';
import {
  addTrack,
  createPlaylist,
  deletePlaylist,
  deleteTrack,
  getTrackById,
  readLibrary,
  updatePlaylist,
  updateTrack,
} from '../libraryStore.js';
import {
  canWriteSupabase,
  getLastPoolKeepaliveSummary,
  getPublicStorageUrl,
  isSupabaseConfigured,
  keepAliveAllSupabasePools,
  touchExtraSupabasePools,
  uploadToSupabaseStorage,
} from '../supabaseClient.js';
import {
  checkToolStatus,
  convertYouTubeToMp3,
  deleteYouTubeCookies,
  fetchVideoInfo,
  getYouTubeCookiesStatus,
  isCloudConverterEnabled,
  normalizeYouTubeUrl,
  probeAudioDuration,
  saveYouTubeCookiesText,
  searchYouTube,
} from '../youtubeService.js';
import { findLyricsForTrack } from '../lyricsService.js';
import { getAnalyticsSummary, recordVisitorPing } from '../analyticsStore.js';
import {
  getPushPublicStatus,
  notifyNewPlaylist,
  notifyNewTracks,
  removePushSubscription,
  savePushSubscription,
  sendPushToAll,
} from '../pushService.js';
import {
  MAX_INTRO_BYTES,
  deleteIntroAudio,
  getIntroAudioTarget,
  getIntroConfig,
  saveIntroAudio,
  updateIntroSettings,
} from '../introStore.js';
import {
  deleteTrackInstrumental,
  getInstrumentalEntry,
  resolveInstrumentalPublicUrl,
  saveTrackInstrumental,
} from '../instrumentalStore.js';

const ALLOWED_AUDIO_EXTS = new Set(['.mp3', '.m4a', '.wav', '.ogg', '.flac', '.aac', '.webm', '.opus']);

const MIME_BY_EXT = {
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.flac': 'audio/flac',
  '.aac': 'audio/aac',
  '.webm': 'audio/webm',
  '.opus': 'audio/opus',
};

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    ensureStorageDirs();
    cb(null, AUDIO_DIR);
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const safeExt = ALLOWED_AUDIO_EXTS.has(ext) ? ext : '.mp3';
    cb(null, `${crypto.randomUUID()}${safeExt}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 150 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (ALLOWED_AUDIO_EXTS.has(ext) || file.mimetype.startsWith('audio/')) {
      cb(null, true);
    } else {
      cb(new Error('Unsupported audio format. Please upload MP3, M4A, WAV, OGG, FLAC, or AAC.'));
    }
  },
});

const introUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_INTRO_BYTES },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (
      ALLOWED_AUDIO_EXTS.has(ext) ||
      ext === '.mp4' ||
      String(file.mimetype || '').startsWith('audio/')
    ) {
      cb(null, true);
    } else {
      cb(new Error('Unsupported intro audio format. Please use WAV, MP3, M4A, AAC, OGG, or WEBM.'));
    }
  },
});

function timingSafeMatch(input, expected) {
  if (!expected) return true;
  if (typeof input !== 'string' || !input) return false;
  const h1 = crypto.createHash('sha256').update(input).digest();
  const h2 = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(h1, h2);
}

function isWriteAuthorized(req) {
  const expected = getAppPasscode();
  if (!expected) return true;
  const candidate = req.get('x-app-passcode') || '';
  return timingSafeMatch(candidate, expected);
}

function requireWritePasscode(req, res, next) {
  if (isWriteAuthorized(req)) {
    next();
    return;
  }
  res.status(401).json({
    code: 'PASSCODE_REQUIRED',
    error: 'Passcode required to modify library.',
  });
}

function getProxyConverterBase(req) {
  if (!isVercelRuntime()) return '';
  if (req?.headers?.['x-sorasound-proxied'] === '1') return '';
  return getConverterApiUrl();
}

function buildRemoteHeaders(req, includeJson = false) {
  const headers = {
    Accept: 'application/json',
    'x-sorasound-proxied': '1',
  };
  if (includeJson) {
    headers['Content-Type'] = 'application/json';
  }
  const passcode = req?.headers?.['x-app-passcode'];
  if (typeof passcode === 'string' && passcode) {
    headers['x-app-passcode'] = passcode;
  }
  return headers;
}

async function proxyConverterJson(
  req,
  res,
  remotePath,
  { method = 'GET', body, timeoutMs = 30000, allowCloudFallback = false } = {}
) {
  const baseUrl = getProxyConverterBase(req);
  if (!baseUrl) return false;

  const effectiveTimeout = allowCloudFallback && isCloudConverterEnabled()
    ? Math.min(timeoutMs, 6000)
    : timeoutMs;

  try {
    const upstream = await fetch(`${baseUrl}${remotePath}`, {
      method,
      headers: buildRemoteHeaders(req, body !== undefined),
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(effectiveTimeout),
    });
    if (allowCloudFallback && isCloudConverterEnabled() && upstream.status >= 502) {
      return false;
    }
    const text = await upstream.text();
    let payload = {};
    if (text) {
      try {
        payload = JSON.parse(text);
      } catch {
        payload = { error: text };
      }
    }
    res.status(upstream.status).json(payload);
    return true;
  } catch (err) {
    if (allowCloudFallback && isCloudConverterEnabled()) {
      return false;
    }
    res.status(502).json({
      error: err?.name === 'TimeoutError'
        ? 'Remote converter server timed out. Please try again in a moment.'
        : 'Remote converter server is unreachable.',
    });
    return true;
  }
}

export function createApiRouter() {
  const router = express.Router();

  router.get('/auth/status', (req, res) => {
    const passcodeRequired = Boolean(getAppPasscode());
    res.json({
      passcodeRequired,
      unlocked: !passcodeRequired || isWriteAuthorized(req),
    });
  });

  router.post('/auth/verify', (req, res) => {
    const expected = getAppPasscode();
    if (!expected) {
      res.json({ ok: true, passcodeRequired: false });
      return;
    }
    const candidate = String(req.body?.passcode || '');
    if (!timingSafeMatch(candidate, expected)) {
      res.status(401).json({ ok: false, error: 'Incorrect passcode' });
      return;
    }
    res.json({ ok: true, passcodeRequired: true });
  });

  router.post('/analytics/ping', async (req, res) => {
    try {
      const result = await recordVisitorPing({
        visitorId: req.body?.visitorId,
        event: req.body?.event,
        trackTitle: req.body?.trackTitle,
        trackArtist: req.body?.trackArtist,
        userAgent: req.get('user-agent') || '',
      });
      res.status(result.ok ? 200 : 400).json(result);
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message || 'Analytics ping failed' });
    }
  });

  router.get('/analytics/summary', requireWritePasscode, async (_req, res, next) => {
    try {
      const library = await readLibrary();
      const summary = await getAnalyticsSummary(library.tracks);
      res.json(summary);
    } catch (err) {
      next(err);
    }
  });

  router.get('/health', async (req, res) => {
    const vercel = isVercelRuntime();
    const proxyBase = getProxyConverterBase(req);
    const localTools = await checkToolStatus();
    let tools = localTools;
    let converterCloudBuiltIn = vercel && isCloudConverterEnabled();
    let converterSupported =
      (!vercel && localTools.ytdlp.available && localTools.ffmpeg.available) || converterCloudBuiltIn;
    let converterRemote = false;
    let converterRemoteReachable = false;

    if (proxyBase) {
      converterRemote = true;
      try {
        const upstream = await fetch(`${proxyBase}/api/health`, {
          headers: buildRemoteHeaders(req),
          signal: AbortSignal.timeout(3500),
        });
        if (upstream.ok) {
          const remote = await upstream.json().catch(() => null);
          if (remote?.tools) {
            tools = remote.tools;
          }
          converterRemoteReachable = true;
          converterCloudBuiltIn = false;
          converterSupported = Boolean(
            remote?.converterSupported ?? (tools.ytdlp?.available && tools.ffmpeg?.available)
          );
        }
      } catch {
        converterRemoteReachable = false;
      }
    }

    const lanUrls = vercel ? [] : getLanUrls(PORT);
    let qrDataUrl = null;
    if (lanUrls[0]) {
      qrDataUrl = await QRCode.toDataURL(lanUrls[0], {
        width: 240,
        margin: 2,
        color: { dark: '#0B0F17', light: '#FFFFFF' },
      }).catch(() => null);
    }

    const externalStorage = getExternalStorageConfig();
    const gemini = getGeminiConfig();
    const supabaseConfigured = isSupabaseConfigured();
    if (supabaseConfigured && !externalStorage.configured) {
      // Await the throttled keepalive (runs at most once per 6h) so Vercel Serverless
      // finishes pinging Pools 1..N before freezing the function container.
      await touchExtraSupabasePools({ timeoutMs: 4000 }).catch(() => {});
    }
    const configuredPools = supabaseConfigured
      ? getSupabaseStoragePools().map((p) => {
          let host = p.url;
          try {
            host = new URL(p.url).host;
          } catch {}
          return {
            index: p.index,
            host,
            bucket: p.bucket,
            capacityMb: 1024,
            softLimitMb: Math.round(getSupabasePoolSoftLimitBytes() / (1024 * 1024)),
            writable: Boolean(p.secretKey),
          };
        })
      : [];
    const supabasePoolCount = supabaseConfigured ? Math.max(1, configuredPools.length) : 0;
    const storageProvider = externalStorage.configured
      ? 'external-s3'
      : supabaseConfigured
      ? 'supabase'
      : 'local';
    const storageProviderLabel = externalStorage.configured
      ? externalStorage.providerLabel
      : supabaseConfigured
      ? supabasePoolCount > 1
        ? `Supabase ×${supabasePoolCount}`
        : 'Supabase'
      : 'Local';
    const storageCapacityGb = externalStorage.configured
      ? externalStorage.capacityGb
      : supabaseConfigured
      ? supabasePoolCount
      : null;

    const pushStatus = await getPushPublicStatus().catch(() => ({
      enabled: false,
      publicKey: '',
      subscriberCount: 0,
    }));

    res.json({
      ok: true,
      port: PORT,
      vercel,
      converterSupported,
      converterCloudBuiltIn,
      converterRemote,
      converterRemoteReachable,
      passcodeRequired: Boolean(getAppPasscode()),
      cloud: {
        enabled: supabaseConfigured,
        writable: canWriteSupabase(),
        provider: supabaseConfigured ? 'supabase' : 'local',
        storageProvider,
        storageProviderLabel,
        storageCapacityGb,
        supabasePoolCount,
        pools: configuredPools,
        keepalive: getLastPoolKeepaliveSummary()
          ? {
              lastPingAt: getLastPoolKeepaliveSummary().timestamp,
              alive: getLastPoolKeepaliveSummary().alive,
              total: getLastPoolKeepaliveSummary().total,
            }
          : null,
      },
      push: {
        enabled: pushStatus.enabled,
        subscriberCount: pushStatus.subscriberCount,
      },
      ai: {
        lyricsEnabled: gemini.configured,
        provider: 'gemini',
        model: gemini.model,
      },
      tools,
      lanUrls,
      qrDataUrl,
    });
  });

  router.get('/push/public-key', async (_req, res, next) => {
    try {
      const status = await getPushPublicStatus();
      res.json(status);
    } catch (err) {
      next(err);
    }
  });

  router.get('/intro', async (_req, res, next) => {
    try {
      const intro = await getIntroConfig();
      res.json({ intro });
    } catch (err) {
      next(err);
    }
  });

  router.get('/intro/audio', async (req, res, next) => {
    try {
      const target = await getIntroAudioTarget();
      if (!target) {
        res.status(404).json({ error: 'Intro sound not configured' });
        return;
      }
      if (target.kind === 'redirect') {
        res.setHeader('Cache-Control', 'public, max-age=300');
        res.redirect(302, target.url);
        return;
      }
      const range = req.headers.range;
      const total = target.size;
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Content-Type', target.contentType || 'audio/wav');
      res.setHeader('Cache-Control', 'public, max-age=300');
      if (range) {
        const match = /^bytes=(\d*)-(\d*)$/.exec(range);
        if (match) {
          const start = match[1] ? Number(match[1]) : 0;
          const end = match[2] ? Math.min(Number(match[2]), total - 1) : total - 1;
          if (start <= end && start < total) {
            res.status(206);
            res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
            res.setHeader('Content-Length', String(end - start + 1));
            fs.createReadStream(target.filePath, { start, end }).pipe(res);
            return;
          }
        }
      }
      res.setHeader('Content-Length', String(total));
      fs.createReadStream(target.filePath).pipe(res);
    } catch (err) {
      next(err);
    }
  });

  router.post('/intro', requireWritePasscode, introUpload.single('audio'), async (req, res, next) => {
    try {
      if (!req.file?.buffer) {
        res.status(400).json({ error: 'Please record or choose an audio file.' });
        return;
      }
      const intro = await saveIntroAudio({
        buffer: req.file.buffer,
        originalName: decodeOriginalName(req.file.originalname || 'intro.wav'),
        mimeType: req.file.mimetype || 'audio/wav',
        enabled: req.body?.enabled,
        volume: req.body?.volume,
      });
      res.status(201).json({ intro });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/intro', requireWritePasscode, async (req, res, next) => {
    try {
      const intro = await updateIntroSettings({
        enabled: typeof req.body?.enabled === 'boolean' ? req.body.enabled : undefined,
        volume: req.body?.volume,
      });
      res.json({ intro });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/intro', requireWritePasscode, async (_req, res, next) => {
    try {
      const intro = await deleteIntroAudio();
      res.json({ intro });
    } catch (err) {
      next(err);
    }
  });

  router.post('/push/subscribe', async (req, res, next) => {
    try {
      const subscription = req.body?.subscription || req.body;
      const result = await savePushSubscription(subscription, {
        userAgent: req.get('user-agent') || '',
      });
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/push/unsubscribe', async (req, res, next) => {
    try {
      const endpoint = req.body?.endpoint || '';
      const result = await removePushSubscription(endpoint);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/push/broadcast', requireWritePasscode, async (req, res, next) => {
    try {
      const title = String(req.body?.title || '').trim();
      const body = String(req.body?.body || '').trim();
      if (!title && !body) {
        res.status(400).json({ error: 'Notification title or message is required.' });
        return;
      }
      const playlistId = req.body?.playlistId ? String(req.body.playlistId).trim() : '';
      const trackId = req.body?.trackId ? String(req.body.trackId).trim() : '';
      const url =
        String(req.body?.url || '').trim() ||
        (trackId
          ? `/?play=${encodeURIComponent(trackId)}`
          : playlistId
            ? `/?playlist=${encodeURIComponent(playlistId)}`
            : '/');
      const result = await sendPushToAll({
        title: title || '🎵 ស្តាប់តន្ត្រី',
        body: body || 'មានបទចម្រៀងថ្មី — ចុចដើម្បីស្ដាប់ឥឡូវ!',
        image: req.body?.image || undefined,
        url,
        ...(trackId ? { trackId } : {}),
        ...(playlistId ? { playlistId } : {}),
        tag: req.body?.tag || `broadcast-${Date.now()}`,
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      next(err);
    }
  });

  const handleKeepalive = async (req, res, next) => {
    try {
      const cronSecret = (process.env.CRON_SECRET || '').trim();
      const authHeader = req.get('authorization') || '';
      const hasValidCronSecret = Boolean(
        cronSecret && timingSafeMatch(authHeader, `Bearer ${cronSecret}`)
      );
      const hasWriteAuth = Boolean(getAppPasscode()) && isWriteAuthorized(req);
      const isForced = hasValidCronSecret || hasWriteAuth || !getAppPasscode();

      const summary = await keepAliveAllSupabasePools({
        force: isForced,
        timeoutMs: 12000,
        cooldownMs: 10 * 60 * 1000,
      });
      res.json({ ok: true, ...summary });
    } catch (err) {
      next(err);
    }
  };

  router.get('/keepalive', handleKeepalive);
  router.post('/keepalive', handleKeepalive);

  router.get('/tracks', async (_req, res, next) => {
    try {
      const library = await readLibrary();
      res.json(library);
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/tracks/upload',
    requireWritePasscode,
    upload.array('files', 15),
    async (req, res, next) => {
      try {
        const files = Array.isArray(req.files) ? req.files : [];
        if (files.length === 0) {
          res.status(400).json({ error: 'No audio files provided' });
          return;
        }

        const cloudMode = isSupabaseConfigured();
        const addedTracks = [];
        for (const file of files) {
          const trackId = path.parse(file.filename).name;
          const ext = path.extname(file.filename).toLowerCase() || '.mp3';
          const rawBase = path.parse(file.originalname || 'Uploaded Audio').name;
          const cleanTitle = decodeOriginalName(rawBase).trim() || 'Uploaded Track';
          const duration = await probeAudioDuration(file.path);

          let audioPath = null;
          let storedFileName = file.filename;

          if (cloudMode) {
            const contentType = MIME_BY_EXT[ext] || 'audio/mpeg';
            audioPath = await uploadToSupabaseStorage(`audio/${file.filename}`, file.path, contentType);
            storedFileName = null;
            await fsPromises.unlink(file.path).catch(() => {});
          }

          const track = await addTrack({
            id: trackId,
            title: cleanTitle,
            artist: (req.body?.artist && String(req.body.artist).trim()) || 'Local Audio',
            album: 'Local Library',
            duration,
            bitrate: 0,
            sizeBytes: file.size,
            audioPath,
            coverPath: null,
            fileName: storedFileName,
            coverFile: null,
            sourceUrl: null,
            videoId: null,
            favorite: false,
            playCount: 0,
            createdAt: new Date().toISOString(),
          });
          addedTracks.push(track);
        }

        if (addedTracks.length > 0 && req.body?.notify !== 'false') {
          await notifyNewTracks(addedTracks).catch(() => {});
        }

        res.status(201).json({ tracks: addedTracks });
      } catch (err) {
        next(err);
      }
    }
  );

  router.patch('/tracks/:id', async (req, res, next) => {
    try {
      const bodyKeys = Object.keys(req.body || {});
      const isPlayCountOnly =
        bodyKeys.length > 0 && bodyKeys.every((k) => k === 'incrementPlayCount');
      if (!isPlayCountOnly && !isWriteAuthorized(req)) {
        res.status(401).json({
          code: 'PASSCODE_REQUIRED',
          error: 'Passcode required to edit track.',
        });
        return;
      }

      if (isPlayCountOnly && isSupabaseConfigured() && !canWriteSupabase()) {
        res.json({ skipped: true });
        return;
      }

      const updated = await updateTrack(req.params.id, {
        title: req.body?.title,
        artist: req.body?.artist,
        favorite: req.body?.favorite,
        lyrics: req.body?.lyrics,
        incrementPlayCount: Boolean(req.body?.incrementPlayCount),
      });
      if (!updated) {
        res.status(404).json({ error: 'Track not found' });
        return;
      }
      res.json({ track: updated });
    } catch (err) {
      next(err);
    }
  });

  async function handleLyricsGeneration(req, res, next, forcedMode = null) {
    try {
      const track = await getTrackById(req.params.id);
      if (!track) {
        res.status(404).json({ error: 'Track not found' });
        return;
      }
      const mode = forcedMode || (req.body?.mode === 'ai' ? 'ai' : 'auto');
      const { lyrics, source, model } = await findLyricsForTrack(track, { mode });
      if (!lyrics) {
        res.json({ found: false, track, source: null });
        return;
      }
      const updated = await updateTrack(track.id, { lyrics });
      res.json({
        found: true,
        track: updated,
        source,
        model: model || null,
        aiGenerated: source === 'gemini_ai',
      });
    } catch (err) {
      if (err?.code === 'AI_NOT_CONFIGURED') {
        res.status(503).json({ code: err.code, error: err.message });
        return;
      }
      next(err);
    }
  }

  router.post('/tracks/:id/lyrics/fetch', requireWritePasscode, (req, res, next) =>
    handleLyricsGeneration(req, res, next, null)
  );

  router.post('/tracks/:id/lyrics/ai', requireWritePasscode, (req, res, next) =>
    handleLyricsGeneration(req, res, next, 'ai')
  );

  router.delete('/tracks/:id', requireWritePasscode, async (req, res, next) => {
    try {
      const deleted = await deleteTrack(req.params.id);
      if (!deleted) {
        res.status(404).json({ error: 'Track not found' });
        return;
      }
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/tracks/:id/instrumental',
    requireWritePasscode,
    upload.single('file'),
    async (req, res, next) => {
      try {
        const track = await getTrackById(req.params.id);
        if (!track) {
          if (req.file?.path) await fsPromises.unlink(req.file.path).catch(() => {});
          res.status(404).json({ error: 'Track not found' });
          return;
        }
        if (!req.file) {
          res.status(400).json({ error: 'No instrumental audio file provided' });
          return;
        }
        await saveTrackInstrumental(track.id, req.file);
        const updated = await getTrackById(track.id);
        res.json({ track: updated });
      } catch (err) {
        if (req.file?.path) await fsPromises.unlink(req.file.path).catch(() => {});
        next(err);
      }
    }
  );

  router.delete('/tracks/:id/instrumental', requireWritePasscode, async (req, res, next) => {
    try {
      const track = await getTrackById(req.params.id);
      if (!track) {
        res.status(404).json({ error: 'Track not found' });
        return;
      }
      await deleteTrackInstrumental(track.id);
      const updated = await getTrackById(track.id);
      res.json({ track: updated });
    } catch (err) {
      next(err);
    }
  });

  router.get('/stream/:id', async (req, res, next) => {
    try {
      const track = await getTrackById(req.params.id);
      if (!track) {
        res.status(404).json({ error: 'Track not found' });
        return;
      }

      const isKaraoke = req.query.karaoke === '1';
      if (isKaraoke) {
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges');
      }

      let activeAudioPath = track.audioPath;
      let activeFileName = track.fileName;
      let instEntry = null;
      if (req.query.instrumental === '1') {
        instEntry = await getInstrumentalEntry(track.id);
        if (!instEntry) {
          res.status(404).json({ error: 'Instrumental track not found' });
          return;
        }
        activeAudioPath = instEntry.storagePath || null;
        activeFileName = instEntry.localFileName || null;
      }

      if (activeAudioPath) {
        const ext = path.extname(activeAudioPath.split('?')[0]).toLowerCase() || '.mp3';
        const downloadName =
          req.query.download === '1'
            ? `${track.title || 'track'}${instEntry ? ' (Instrumental)' : ''}${ext}`
            : undefined;
        const publicUrl = instEntry
          ? resolveInstrumentalPublicUrl(instEntry, { downloadFileName: downloadName })
          : getPublicStorageUrl(activeAudioPath, { downloadFileName: downloadName });
        if (publicUrl) {
          const shouldProxy =
            req.query.proxy === '1' ||
            isKaraoke ||
            (Boolean(downloadName) && /^https?:\/\//i.test(activeAudioPath));
          if (shouldProxy) {
            const upstreamHeaders = {};
            if (req.headers.range) {
              upstreamHeaders.Range = req.headers.range;
            }
            const upstream = await fetch(publicUrl, {
              headers: upstreamHeaders,
              signal: AbortSignal.timeout(45000),
            });
            if (upstream.ok) {
              res.status(upstream.status);
              res.setHeader('Content-Type', upstream.headers.get('content-type') || MIME_BY_EXT[ext] || 'audio/mpeg');
              res.setHeader('Accept-Ranges', upstream.headers.get('accept-ranges') || 'bytes');
              const contentRange = upstream.headers.get('content-range');
              if (contentRange) res.setHeader('Content-Range', contentRange);
              const len = upstream.headers.get('content-length');
              if (len) res.setHeader('Content-Length', len);
              if (downloadName) {
                const safeAscii =
                  track.title.replace(/[^\x20-\x7E]/g, '_').replace(/["\\/:*?<>|]/g, '_') || 'track';
                const utf8Name = encodeURIComponent(`${track.title || 'track'}${ext}`);
                res.setHeader(
                  'Content-Disposition',
                  `attachment; filename="${safeAscii}${ext}"; filename*=UTF-8''${utf8Name}`
                );
              }
              if (upstream.body && typeof Readable.fromWeb === 'function') {
                const nodeStream = Readable.fromWeb(upstream.body);
                res.on('close', () => {
                  if (!res.writableEnded) nodeStream.destroy();
                });
                nodeStream.on('error', () => {
                  if (!res.headersSent) res.status(502).end();
                  else res.end();
                });
                nodeStream.pipe(res);
                return;
              }
              const buf = Buffer.from(await upstream.arrayBuffer());
              res.end(buf);
              return;
            }
          }
          res.redirect(302, publicUrl);
          return;
        }
      }

      if (!activeFileName) {
        res.status(404).json({ error: 'Audio file missing' });
        return;
      }

      const filePath = path.join(AUDIO_DIR, path.basename(activeFileName));
      if (!fs.existsSync(filePath)) {
        res.status(404).json({ error: 'Audio file missing from disk' });
        return;
      }

      const ext = path.extname(filePath).toLowerCase();
      const contentType = MIME_BY_EXT[ext] || 'audio/mpeg';
      res.setHeader('Content-Type', contentType);
      res.setHeader('Accept-Ranges', 'bytes');

      if (req.query.download === '1') {
        const safeAscii =
          track.title.replace(/[^\x20-\x7E]/g, '_').replace(/["\\/:*?<>|]/g, '_') || 'track';
        const utf8Name = encodeURIComponent(`${track.title}${ext}`);
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="${safeAscii}${ext}"; filename*=UTF-8''${utf8Name}`
        );
      }

      res.sendFile(filePath);
    } catch (err) {
      next(err);
    }
  });

  router.get('/cover/:id', async (req, res, next) => {
    try {
      const track = await getTrackById(req.params.id);
      if (track?.coverPath) {
        const publicUrl = getPublicStorageUrl(track.coverPath);
        if (publicUrl) {
          if (req.query.proxy === '1') {
            const upstream = await fetch(publicUrl, { signal: AbortSignal.timeout(15000) }).catch(
              () => null
            );
            if (upstream?.ok) {
              res.setHeader('Content-Type', upstream.headers.get('content-type') || 'image/jpeg');
              res.setHeader('Cache-Control', 'public, max-age=604800');
              const buf = Buffer.from(await upstream.arrayBuffer());
              res.end(buf);
              return;
            }
          }
          res.redirect(302, publicUrl);
          return;
        }
      }

      if (track?.coverFile) {
        const coverPath = path.join(COVERS_DIR, path.basename(track.coverFile));
        if (fs.existsSync(coverPath)) {
          res.setHeader('Cache-Control', 'public, max-age=604800');
          res.sendFile(coverPath);
          return;
        }
      }

      const fallbackPng = path.join(PUBLIC_DIR, 'icons', 'icon-512.png');
      if (fs.existsSync(fallbackPng)) {
        res.setHeader('Cache-Control', 'public, max-age=86400');
        res.sendFile(fallbackPng);
        return;
      }

      res.status(404).end();
    } catch (err) {
      next(err);
    }
  });

  router.get('/youtube/cookies/status', requireWritePasscode, async (_req, res, next) => {
    try {
      const status = await getYouTubeCookiesStatus();
      res.json(status);
    } catch (err) {
      next(err);
    }
  });

  router.post('/youtube/cookies', requireWritePasscode, async (req, res, next) => {
    try {
      const status = await saveYouTubeCookiesText(req.body?.cookies || '');
      res.status(201).json(status);
    } catch (err) {
      next(err);
    }
  });

  router.delete('/youtube/cookies', requireWritePasscode, async (_req, res, next) => {
    try {
      const status = await deleteYouTubeCookies();
      res.json(status);
    } catch (err) {
      next(err);
    }
  });

  router.post('/youtube/info', async (req, res) => {
    if (
      await proxyConverterJson(req, res, '/api/youtube/info', {
        method: 'POST',
        body: req.body || {},
        timeoutMs: 25000,
        allowCloudFallback: true,
      })
    ) {
      return;
    }

    if (isVercelRuntime() && !isCloudConverterEnabled()) {
      res.status(501).json({
        error: 'YouTube converter requires CONVERTER_API_URL (Docker/Render) or local PC server.',
      });
      return;
    }

    const url = req.body?.url;
    if (!normalizeYouTubeUrl(url)) {
      res.status(400).json({ error: 'Please provide a valid YouTube video URL.' });
      return;
    }

    try {
      const info = await fetchVideoInfo(url);
      res.json({ info });
    } catch (err) {
      res.status(422).json({ error: err.message || 'Could not fetch YouTube video info.' });
    }
  });

  router.get('/youtube/search', async (req, res) => {
    const q = String(req.query.q || '').trim();
    if (
      await proxyConverterJson(req, res, `/api/youtube/search?q=${encodeURIComponent(q)}`, {
        method: 'GET',
        timeoutMs: 20000,
        allowCloudFallback: true,
      })
    ) {
      return;
    }

    if (isVercelRuntime() && !isCloudConverterEnabled()) {
      res.status(501).json({
        error: 'YouTube search requires CONVERTER_API_URL (Docker/Render) or local PC server.',
      });
      return;
    }

    if (!q) {
      res.json({ results: [] });
      return;
    }
    try {
      const results = await searchYouTube(q, 8);
      res.json({ results });
    } catch (err) {
      res.status(422).json({ error: err.message || 'YouTube search failed.' });
    }
  });

  router.post('/youtube/convert', requireWritePasscode, async (req, res) => {
    if (
      await proxyConverterJson(req, res, '/api/youtube/convert', {
        method: 'POST',
        body: req.body || {},
        timeoutMs: 25000,
        allowCloudFallback: true,
      })
    ) {
      return;
    }

    const { url, title, artist, duration, thumbnail, bitrate, playlistId } = req.body || {};
    const normalized = normalizeYouTubeUrl(url);
    if (!normalized) {
      res.status(400).json({ error: 'Please provide a valid YouTube video URL.' });
      return;
    }

    if (isVercelRuntime()) {
      if (!isCloudConverterEnabled()) {
        res.status(501).json({
          error: 'YouTube converter requires CONVERTER_API_URL (Docker/Render/Cloudflare Tunnel) or PC server.',
        });
        return;
      }

      // Stateless inline conversion on Vercel Cloud (works 24/7 even when PC is turned off)
      const jobId = crypto.randomUUID();
      try {
        const track = await convertYouTubeToMp3({
          url: normalized.url,
          title,
          artist,
          duration,
          thumbnail,
          bitrate: Number(bitrate) || 64,
        });
        const saved = await addTrack(track);
        let linkedPlaylistName = '';
        if (playlistId) {
          const pl = await updatePlaylist(String(playlistId), { addTrackId: saved.id }).catch(() => null);
          linkedPlaylistName = pl?.name || '';
        }
        await notifyNewTracks([saved], { playlistName: linkedPlaylistName }).catch(() => {});
        res.status(200).json({
          job: {
            id: jobId,
            url: normalized.url,
            status: 'completed',
            stage: 'completed',
            percent: 100,
            message: 'Conversion completed',
            track: saved,
            error: null,
            createdAt: new Date().toISOString(),
          },
        });
      } catch (err) {
        const rawMsg = err?.message || 'Cloud conversion failed.';
        const needsCookies = /sign in to confirm|not a bot|cookies/i.test(rawMsg);
        const msg = needsCookies
          ? 'YouTube ទាមទារភ្ជាប់គណនី (cookies.txt) នៅលើ Cloud Server — សូមចូល Admin → ស្ថានភាព & Cloud → ភ្ជាប់ YouTube cookies.txt ម្តង ដើម្បី Convert ២៤/៧ ដោយមិនបាច់បើកកុំព្យូទ័រ!'
          : rawMsg;
        res.status(422).json({
          error: msg,
          job: {
            id: jobId,
            url: normalized.url,
            status: 'failed',
            stage: 'failed',
            percent: 0,
            message: msg,
            track: null,
            error: msg,
            createdAt: new Date().toISOString(),
          },
        });
      }
      return;
    }

    const job = jobManager.startJob({
      url: normalized.url,
      title,
      artist,
      duration,
      thumbnail,
      bitrate: Number(bitrate) || 64,
    });
    res.status(202).json({ job });
  });

  router.get('/youtube/jobs/:jobId', async (req, res) => {
    if (
      await proxyConverterJson(
        req,
        res,
        `/api/youtube/jobs/${encodeURIComponent(req.params.jobId)}`,
        { method: 'GET', timeoutMs: 15000 }
      )
    ) {
      return;
    }

    if (isVercelRuntime()) {
      res.status(501).json({ error: 'Converter proxy is not configured on Vercel.' });
      return;
    }

    const job = jobManager.getPublicJob(req.params.jobId);
    if (!job) {
      res.status(404).json({ error: 'Job not found' });
      return;
    }
    res.json({ job });
  });

  router.post('/youtube/jobs/:jobId/cancel', requireWritePasscode, async (req, res) => {
    if (
      await proxyConverterJson(
        req,
        res,
        `/api/youtube/jobs/${encodeURIComponent(req.params.jobId)}/cancel`,
        { method: 'POST', body: {}, timeoutMs: 15000 }
      )
    ) {
      return;
    }

    if (isVercelRuntime()) {
      res.status(501).json({ error: 'Converter proxy is not configured on Vercel.' });
      return;
    }

    const cancelled = jobManager.cancelJob(req.params.jobId);
    res.json({ cancelled });
  });

  router.get('/youtube/jobs/:jobId/events', async (req, res) => {
    const proxyBase = getProxyConverterBase(req);
    if (proxyBase) {
      const controller = new AbortController();
      req.on('close', () => controller.abort());
      try {
        const upstream = await fetch(
          `${proxyBase}/api/youtube/jobs/${encodeURIComponent(req.params.jobId)}/events`,
          {
            headers: {
              Accept: 'text/event-stream',
              'x-sorasound-proxied': '1',
            },
            signal: controller.signal,
          }
        );
        if (!upstream.ok || !upstream.body) {
          res.status(upstream.status).end();
          return;
        }
        res.setHeader('Content-Type', 'text/event-stream');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Connection', 'keep-alive');
        res.flushHeaders?.();

        const reader = upstream.body.getReader();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          res.write(Buffer.from(value));
        }
        res.end();
      } catch {
        if (!res.writableEnded) {
          res.end();
        }
      }
      return;
    }

    const job = jobManager.getPublicJob(req.params.jobId);
    if (!job) {
      res.status(404).json({ error: 'Job not found' });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const sendEvent = (payload) => {
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    };

    sendEvent(job);

    if (job.status === 'completed' || job.status === 'failed') {
      res.end();
      return;
    }

    const unsubscribe = jobManager.subscribe(job.id, (updated) => {
      sendEvent(updated);
      if (updated.status === 'completed' || updated.status === 'failed') {
        unsubscribe();
        res.end();
      }
    });

    req.on('close', () => {
      unsubscribe();
    });
  });

  router.post('/playlists', requireWritePasscode, async (req, res, next) => {
    try {
      const name = String(req.body?.name || '').trim();
      if (!name) {
        res.status(400).json({ error: 'Playlist name is required' });
        return;
      }
      const playlist = await createPlaylist(name);
      if (req.body?.notify !== false) {
        await notifyNewPlaylist(playlist).catch(() => {});
      }
      res.status(201).json({ playlist });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/playlists/:id', requireWritePasscode, async (req, res, next) => {
    try {
      const playlist = await updatePlaylist(req.params.id, {
        name: req.body?.name,
        addTrackId: req.body?.addTrackId,
        removeTrackId: req.body?.removeTrackId,
      });
      if (!playlist) {
        res.status(404).json({ error: 'Playlist not found' });
        return;
      }
      res.json({ playlist });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/playlists/:id', requireWritePasscode, async (req, res, next) => {
    try {
      const ok = await deletePlaylist(req.params.id);
      if (!ok) {
        res.status(404).json({ error: 'Playlist not found' });
        return;
      }
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

function decodeOriginalName(name) {
  if (/[^\x00-\x7F]/.test(name)) {
    return name;
  }
  try {
    const decoded = Buffer.from(name, 'latin1').toString('utf8');
    return decoded.includes('\uFFFD') ? name : decoded;
  } catch {
    return name;
  }
}
