import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import multer from 'multer';
import QRCode from 'qrcode';
import { AUDIO_DIR, COVERS_DIR, PORT, PUBLIC_DIR, ensureStorageDirs, getLanUrls } from '../config.js';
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
  checkToolStatus,
  fetchVideoInfo,
  normalizeYouTubeUrl,
  probeAudioDuration,
  searchYouTube,
} from '../youtubeService.js';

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

export function createApiRouter() {
  const router = express.Router();

  router.get('/health', async (_req, res) => {
    const tools = await checkToolStatus();
    const lanUrls = getLanUrls(PORT);
    let qrDataUrl = null;
    if (lanUrls[0]) {
      qrDataUrl = await QRCode.toDataURL(lanUrls[0], {
        width: 240,
        margin: 2,
        color: { dark: '#0B0F17', light: '#FFFFFF' },
      }).catch(() => null);
    }

    res.json({
      ok: true,
      port: PORT,
      tools,
      lanUrls,
      qrDataUrl,
    });
  });

  router.get('/tracks', async (_req, res, next) => {
    try {
      const library = await readLibrary();
      res.json(library);
    } catch (err) {
      next(err);
    }
  });

  router.post('/tracks/upload', upload.array('files', 15), async (req, res, next) => {
    try {
      const files = Array.isArray(req.files) ? req.files : [];
      if (files.length === 0) {
        res.status(400).json({ error: 'No audio files provided' });
        return;
      }

      const addedTracks = [];
      for (const file of files) {
        const trackId = path.parse(file.filename).name;
        const rawBase = path.parse(file.originalname || 'Uploaded Audio').name;
        const cleanTitle = decodeOriginalName(rawBase).trim() || 'Uploaded Track';
        const duration = await probeAudioDuration(file.path);

        const track = await addTrack({
          id: trackId,
          title: cleanTitle,
          artist: (req.body?.artist && String(req.body.artist).trim()) || 'Local Audio',
          album: 'Local Library',
          duration,
          bitrate: 0,
          sizeBytes: file.size,
          fileName: file.filename,
          coverFile: null,
          sourceUrl: null,
          videoId: null,
          favorite: false,
          playCount: 0,
          createdAt: new Date().toISOString(),
        });
        addedTracks.push(track);
      }

      res.status(201).json({ tracks: addedTracks });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/tracks/:id', async (req, res, next) => {
    try {
      const updated = await updateTrack(req.params.id, {
        title: req.body?.title,
        artist: req.body?.artist,
        favorite: req.body?.favorite,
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

  router.delete('/tracks/:id', async (req, res, next) => {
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

  router.get('/stream/:id', async (req, res, next) => {
    try {
      const track = await getTrackById(req.params.id);
      if (!track || !track.fileName) {
        res.status(404).json({ error: 'Track not found' });
        return;
      }

      const filePath = path.join(AUDIO_DIR, path.basename(track.fileName));
      if (!fs.existsSync(filePath)) {
        res.status(404).json({ error: 'Audio file missing from disk' });
        return;
      }

      const ext = path.extname(filePath).toLowerCase();
      const contentType = MIME_BY_EXT[ext] || 'audio/mpeg';
      res.setHeader('Content-Type', contentType);
      res.setHeader('Accept-Ranges', 'bytes');

      if (req.query.download === '1') {
        const safeAscii = track.title.replace(/[^\x20-\x7E]/g, '_').replace(/["\\/:*?<>|]/g, '_') || 'track';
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

  router.post('/youtube/info', async (req, res) => {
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

  router.post('/youtube/convert', (req, res) => {
    const { url, title, artist, bitrate } = req.body || {};
    const normalized = normalizeYouTubeUrl(url);
    if (!normalized) {
      res.status(400).json({ error: 'Please provide a valid YouTube video URL.' });
      return;
    }

    const job = jobManager.startJob({
      url: normalized.url,
      title,
      artist,
      bitrate: Number(bitrate) || 192,
    });
    res.status(202).json({ job });
  });

  router.get('/youtube/jobs/:jobId', (req, res) => {
    const job = jobManager.getPublicJob(req.params.jobId);
    if (!job) {
      res.status(404).json({ error: 'Job not found' });
      return;
    }
    res.json({ job });
  });

  router.post('/youtube/jobs/:jobId/cancel', (req, res) => {
    const cancelled = jobManager.cancelJob(req.params.jobId);
    res.json({ cancelled });
  });

  router.get('/youtube/jobs/:jobId/events', (req, res) => {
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

  router.post('/playlists', async (req, res, next) => {
    try {
      const name = String(req.body?.name || '').trim();
      if (!name) {
        res.status(400).json({ error: 'Playlist name is required' });
        return;
      }
      const playlist = await createPlaylist(name);
      res.status(201).json({ playlist });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/playlists/:id', async (req, res, next) => {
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

  router.delete('/playlists/:id', async (req, res, next) => {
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
