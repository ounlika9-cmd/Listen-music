import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import {
  AUDIO_DIR,
  COVERS_DIR,
  ensureStorageDirs,
  isVercelRuntime,
  resolveBinary,
} from './config.js';
import {
  canWriteSupabase,
  getSupabaseAdminClient,
  isSupabaseConfigured,
  uploadToSupabaseStorage,
} from './supabaseClient.js';

const execFileAsync = promisify(execFile);
const CLOUD_BIN_DIR = path.join(os.tmpdir(), 'sorasound-bin');
const CLOUD_YTDLP_PATH = path.join(CLOUD_BIN_DIR, 'yt-dlp');
const CLOUD_FFMPEG_PATH = path.join(CLOUD_BIN_DIR, 'ffmpeg');
const CLOUD_COOKIES_PATH = path.join(CLOUD_BIN_DIR, 'yt-cookies.txt');
const COOKIES_BUCKET = 'analytics';
const COOKIES_OBJECT = 'yt-cookies.json';

let ytdlpDownloadPromise = null;
let ffmpegDownloadPromise = null;
let writtenCookiesSig = '';
let cachedCloudCookiesCheckedAt = 0;

export function isCloudConverterEnabled() {
  if (process.env.SORASOUND_DISABLE_CLOUD_CONVERTER === '1') return false;
  return isVercelRuntime() && process.platform === 'linux';
}

async function downloadFileBuffer(url, timeoutMs = 45000) {
  const res = await fetch(url, {
    redirect: 'follow',
    signal: AbortSignal.timeout(timeoutMs),
    headers: { 'User-Agent': 'SoraSound/1.0' },
  });
  if (!res.ok) {
    throw new Error(`Failed to download ${url} (HTTP ${res.status})`);
  }
  return Buffer.from(await res.arrayBuffer());
}

async function ensureCloudYtDlp() {
  if (fsSync.existsSync(CLOUD_YTDLP_PATH)) return CLOUD_YTDLP_PATH;
  if (ytdlpDownloadPromise) return ytdlpDownloadPromise;

  ytdlpDownloadPromise = (async () => {
    await fs.mkdir(CLOUD_BIN_DIR, { recursive: true });
    const binName = process.arch === 'arm64' ? 'yt-dlp_linux_aarch64' : 'yt-dlp_linux';
    const url = `https://github.com/yt-dlp/yt-dlp/releases/latest/download/${binName}`;
    const buf = await downloadFileBuffer(url, 60000);
    const tmp = `${CLOUD_YTDLP_PATH}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    await fs.writeFile(tmp, buf);
    await fs.chmod(tmp, 0o755);
    await fs.rename(tmp, CLOUD_YTDLP_PATH);
    return CLOUD_YTDLP_PATH;
  })().finally(() => {
    ytdlpDownloadPromise = null;
  });

  return ytdlpDownloadPromise;
}

async function ensureCloudFfmpeg() {
  if (fsSync.existsSync(CLOUD_FFMPEG_PATH)) return CLOUD_FFMPEG_PATH;
  if (ffmpegDownloadPromise) return ffmpegDownloadPromise;

  ffmpegDownloadPromise = (async () => {
    await fs.mkdir(CLOUD_BIN_DIR, { recursive: true });
    const archTag = process.arch === 'arm64' ? 'arm64' : 'x64';
    const url = `https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1/ffmpeg-linux-${archTag}.gz`;
    const gz = await downloadFileBuffer(url, 60000);
    const raw = zlib.gunzipSync(gz);
    const tmp = `${CLOUD_FFMPEG_PATH}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    await fs.writeFile(tmp, raw);
    await fs.chmod(tmp, 0o755);
    await fs.rename(tmp, CLOUD_FFMPEG_PATH);
    return CLOUD_FFMPEG_PATH;
  })().finally(() => {
    ffmpegDownloadPromise = null;
  });

  return ffmpegDownloadPromise;
}

async function ensureCookiesFile({ forceRefresh = false } = {}) {
  const b64 = String(process.env.YTDLP_COOKIES_B64 || '').trim();
  if (b64) {
    if (!forceRefresh && writtenCookiesSig === `env:${b64}` && fsSync.existsSync(CLOUD_COOKIES_PATH)) {
      return CLOUD_COOKIES_PATH;
    }
    await fs.mkdir(CLOUD_BIN_DIR, { recursive: true });
    const text = Buffer.from(b64, 'base64').toString('utf8');
    await fs.writeFile(CLOUD_COOKIES_PATH, text, { encoding: 'utf8', mode: 0o600 });
    writtenCookiesSig = `env:${b64}`;
    return CLOUD_COOKIES_PATH;
  }

  if (isSupabaseConfigured() && canWriteSupabase()) {
    const freshEnough =
      !forceRefresh &&
      Date.now() - cachedCloudCookiesCheckedAt < 60000 &&
      (writtenCookiesSig === 'sb:none' || fsSync.existsSync(CLOUD_COOKIES_PATH));
    if (freshEnough) {
      return writtenCookiesSig === 'sb:none' ? null : CLOUD_COOKIES_PATH;
    }
    try {
      const admin = getSupabaseAdminClient();
      const { data, error } = await admin.storage.from(COOKIES_BUCKET).download(COOKIES_OBJECT);
      cachedCloudCookiesCheckedAt = Date.now();
      if (error || !data) {
        writtenCookiesSig = 'sb:none';
        await fs.unlink(CLOUD_COOKIES_PATH).catch(() => {});
        return null;
      }
      const rawText = await data.text();
      let text = '';
      try {
        const parsed = JSON.parse(rawText);
        text = typeof parsed?.cookies === 'string' ? parsed.cookies : '';
      } catch {
        text = rawText;
      }
      if (!text.trim()) {
        writtenCookiesSig = 'sb:none';
        return null;
      }
      await fs.mkdir(CLOUD_BIN_DIR, { recursive: true });
      await fs.writeFile(CLOUD_COOKIES_PATH, `${text.trim()}\n`, { encoding: 'utf8', mode: 0o600 });
      writtenCookiesSig = `sb:${text.length}`;
      return CLOUD_COOKIES_PATH;
    } catch {
      return fsSync.existsSync(CLOUD_COOKIES_PATH) ? CLOUD_COOKIES_PATH : null;
    }
  }

  return fsSync.existsSync(CLOUD_COOKIES_PATH) ? CLOUD_COOKIES_PATH : null;
}

export async function getYouTubeCookiesStatus() {
  if (String(process.env.YTDLP_COOKIES_B64 || '').trim()) {
    return { configured: true, source: 'env' };
  }
  const file = await ensureCookiesFile({ forceRefresh: true }).catch(() => null);
  return { configured: Boolean(file), source: file ? 'supabase' : 'none' };
}

export async function saveYouTubeCookiesText(rawText) {
  const clean = String(rawText || '').trim();
  if (clean.length < 20 || (!clean.includes('youtube.com') && !clean.includes('\t'))) {
    const err = new Error('Invalid cookies.txt format. Please export Netscape YouTube cookies.txt.');
    err.status = 400;
    throw err;
  }
  if (isSupabaseConfigured() && canWriteSupabase()) {
    const admin = getSupabaseAdminClient();
    const payload = JSON.stringify({ cookies: `${clean}\n`, updatedAt: new Date().toISOString() });
    const { error } = await admin.storage
      .from(COOKIES_BUCKET)
      .upload(COOKIES_OBJECT, Buffer.from(payload, 'utf8'), {
        upsert: true,
        contentType: 'application/json',
        cacheControl: '0',
      });
    if (error) throw new Error(error.message);
  }
  await fs.mkdir(CLOUD_BIN_DIR, { recursive: true });
  await fs.writeFile(CLOUD_COOKIES_PATH, `${clean}\n`, { encoding: 'utf8', mode: 0o600 });
  writtenCookiesSig = `sb:${clean.length}`;
  cachedCloudCookiesCheckedAt = Date.now();
  return { configured: true, source: isSupabaseConfigured() ? 'supabase' : 'local' };
}

export async function deleteYouTubeCookies() {
  if (isSupabaseConfigured() && canWriteSupabase()) {
    const admin = getSupabaseAdminClient();
    await admin.storage.from(COOKIES_BUCKET).remove([COOKIES_OBJECT]).catch(() => {});
  }
  await fs.unlink(CLOUD_COOKIES_PATH).catch(() => {});
  writtenCookiesSig = 'sb:none';
  cachedCloudCookiesCheckedAt = Date.now();
  return { configured: false, source: 'none' };
}

export async function ensureConverterBinaries({ needFfmpeg = true } = {}) {
  await ensureCookiesFile().catch(() => null);
  if (!isCloudConverterEnabled()) {
    return getToolPaths();
  }
  const tasks = [ensureCloudYtDlp()];
  if (needFfmpeg) tasks.push(ensureCloudFfmpeg());
  await Promise.all(tasks);
  return getToolPaths();
}

const ALLOWED_YT_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtu.be',
  'www.youtu.be',
]);

const VIDEO_ID_RE = /^[a-zA-Z0-9_-]{11}$/;
const TOOL_STATUS_TTL_MS = 5 * 60 * 1000;
const VIDEO_INFO_TTL_MS = 15 * 60 * 1000;
const SEARCH_CACHE_TTL_MS = 5 * 60 * 1000;

let cachedToolStatus = null;
const videoInfoCache = new Map();
const searchCache = new Map();

function readTtlCache(map, key, ttlMs) {
  const hit = map.get(key);
  if (!hit) return null;
  if (Date.now() - hit.ts > ttlMs) {
    map.delete(key);
    return null;
  }
  return hit.value;
}

function writeTtlCache(map, key, value, maxSize = 80) {
  if (map.size >= maxSize) {
    const oldestKey = map.keys().next().value;
    if (oldestKey !== undefined) map.delete(oldestKey);
  }
  map.set(key, { ts: Date.now(), value });
}

export function extractYouTubeVideoId(rawUrl) {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_YT_HOSTS.has(host)) {
    return null;
  }

  if (host === 'youtu.be' || host === 'www.youtu.be') {
    const candidate = parsed.pathname.split('/').filter(Boolean)[0];
    return candidate && VIDEO_ID_RE.test(candidate) ? candidate : null;
  }

  const vParam = parsed.searchParams.get('v');
  if (vParam && VIDEO_ID_RE.test(vParam)) {
    return vParam;
  }

  const segments = parsed.pathname.split('/').filter(Boolean);
  if (segments.length >= 2 && ['shorts', 'live', 'embed', 'v'].includes(segments[0])) {
    if (VIDEO_ID_RE.test(segments[1])) {
      return segments[1];
    }
  }

  return null;
}

export function normalizeYouTubeUrl(rawUrl) {
  const videoId = extractYouTubeVideoId(rawUrl);
  if (!videoId) return null;
  return {
    videoId,
    url: `https://www.youtube.com/watch?v=${videoId}`,
  };
}

export function getToolPaths() {
  const ytdlp = fsSync.existsSync(CLOUD_YTDLP_PATH) ? CLOUD_YTDLP_PATH : resolveBinary('yt-dlp');
  const ffmpeg = fsSync.existsSync(CLOUD_FFMPEG_PATH) ? CLOUD_FFMPEG_PATH : resolveBinary('ffmpeg');
  const ffprobe = resolveBinary('ffprobe');
  return { ytdlp, ffmpeg, ffprobe };
}

export async function checkToolStatus() {
  if (isVercelRuntime()) {
    const cloudReady = isCloudConverterEnabled();
    return {
      ytdlp: cloudReady
        ? { available: true, path: CLOUD_YTDLP_PATH, version: 'Cloud 24/7 (auto)' }
        : { available: false, path: 'yt-dlp', error: 'Unavailable on Vercel serverless' },
      ffmpeg: cloudReady
        ? { available: true, path: CLOUD_FFMPEG_PATH, version: 'Cloud 24/7 (auto)' }
        : { available: false, path: 'ffmpeg', error: 'Unavailable on Vercel serverless' },
      ffprobe: { available: false, path: 'ffprobe', error: 'Uses ffmpeg duration parser on Vercel' },
      node: { available: true, version: process.version, path: process.execPath },
    };
  }

  if (cachedToolStatus && Date.now() - cachedToolStatus.ts < TOOL_STATUS_TTL_MS) {
    return cachedToolStatus.value;
  }

  const { ytdlp, ffmpeg, ffprobe } = getToolPaths();

  const checkOne = async (bin, args) => {
    try {
      const { stdout } = await execFileAsync(bin, args, { timeout: 8000 });
      const firstLine = stdout.split(/\r?\n/)[0]?.trim() || 'available';
      return { available: true, path: bin, version: firstLine };
    } catch (err) {
      return { available: false, path: bin, error: err.message };
    }
  };

  const [ytdlpStatus, ffmpegStatus, ffprobeStatus] = await Promise.all([
    checkOne(ytdlp, ['--version']),
    checkOne(ffmpeg, ['-version']),
    checkOne(ffprobe, ['-version']),
  ]);

  const status = {
    ytdlp: ytdlpStatus,
    ffmpeg: ffmpegStatus,
    ffprobe: ffprobeStatus,
    node: { available: true, version: process.version, path: process.execPath },
  };
  if (ytdlpStatus.available && ffmpegStatus.available) {
    cachedToolStatus = { ts: Date.now(), value: status };
  }
  return status;
}

function buildBaseYtDlpArgs() {
  const { ffmpeg } = getToolPaths();
  const args = [
    '--no-warnings',
    '--no-playlist',
    '--js-runtimes',
    `node:${process.execPath}`,
  ];
  if (path.isAbsolute(ffmpeg)) {
    args.push('--ffmpeg-location', path.dirname(ffmpeg));
  }
  if (fsSync.existsSync(CLOUD_COOKIES_PATH)) {
    args.push('--cookies', CLOUD_COOKIES_PATH);
  }
  return args;
}

function formatYtUploadDate(rawDate, fallbackYear) {
  const s = String(rawDate || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  if (/^\d{8}$/.test(s)) return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
  const yr = Number(fallbackYear);
  if (Number.isInteger(yr) && yr >= 1950 && yr <= 2099) return `${yr}-01-01`;
  return null;
}

export async function fetchYouTubePublishDate(videoId) {
  if (!videoId) return null;
  // Fast lightweight Innertube JSON player microformat lookup
  try {
    const c1 = new AbortController();
    const t1 = setTimeout(() => c1.abort(), 7000);
    const r1 = await fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
      method: 'POST',
      signal: c1.signal,
      headers: {
        'Content-Type': 'application/json',
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      },
      body: JSON.stringify({
        videoId,
        context: { client: { clientName: 'WEB', clientVersion: '2.20260101.00.00' } },
      }),
    });
    clearTimeout(t1);
    if (r1.ok) {
      const j = await r1.json();
      const raw =
        j?.microformat?.playerMicroformatRenderer?.publishDate ||
        j?.microformat?.playerMicroformatRenderer?.uploadDate ||
        '';
      const dm = String(raw).match(/^(\d{4}-\d{2}-\d{2})/);
      if (dm) return dm[1];
    }
  } catch {}

  // Fallback: watch-page HTML meta tag
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const res = await fetch(`https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`, {
      signal: controller.signal,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        'Accept-Language': 'en-US,en;q=0.9',
      },
    });
    clearTimeout(timer);
    if (!res.ok) return null;
    const html = await res.text();
    const m =
      html.match(/itemprop="datePublished"\s+content="(\d{4}-\d{2}-\d{2})/) ||
      html.match(/"publishDate":"(\d{4}-\d{2}-\d{2})/) ||
      html.match(/"uploadDate":"(\d{4}-\d{2}-\d{2})/);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

export async function fetchVideoInfo(rawUrl) {
  const normalized = normalizeYouTubeUrl(rawUrl);
  if (!normalized) {
    throw new Error('Invalid YouTube URL');
  }

  const cached = readTtlCache(videoInfoCache, normalized.videoId, VIDEO_INFO_TTL_MS);
  if (cached) {
    return cached;
  }

  const { ytdlp } = await ensureConverterBinaries({ needFfmpeg: false });
  const args = [
    ...buildBaseYtDlpArgs(),
    '--dump-single-json',
    '--skip-download',
    normalized.url,
  ];

  let info;
  try {
    const { stdout } = await execFileAsync(ytdlp, args, {
      timeout: 30000,
      maxBuffer: 10 * 1024 * 1024,
    });
    info = JSON.parse(stdout);
  } catch (ytErr) {
    // Graceful fallback to YouTube oEmbed for preview metadata when datacenter IP needs cookies
    try {
      const oeRes = await fetch(
        `https://www.youtube.com/oembed?url=${encodeURIComponent(normalized.url)}&format=json`,
        { signal: AbortSignal.timeout(8000) }
      );
      if (oeRes.ok) {
        const oe = await oeRes.json();
        const releaseDate = await fetchYouTubePublishDate(normalized.videoId).catch(() => null);
        const formattedFallback = {
          videoId: normalized.videoId,
          url: normalized.url,
          title: oe.title || 'Untitled Track',
          artist: oe.author_name || 'YouTube Audio',
          duration: 0,
          thumbnail: oe.thumbnail_url || `https://i.ytimg.com/vi/${normalized.videoId}/hqdefault.jpg`,
          channel: oe.author_name || '',
          releaseDate,
          releaseYear: releaseDate ? Number(releaseDate.slice(0, 4)) : null,
        };
        writeTtlCache(videoInfoCache, normalized.videoId, formattedFallback);
        return formattedFallback;
      }
    } catch {}
    throw ytErr;
  }
  const releaseDate =
    formatYtUploadDate(info.release_date || info.upload_date, info.release_year) || null;
  const formatted = {
    videoId: info.id || normalized.videoId,
    url: normalized.url,
    title: info.title || 'Untitled Track',
    artist: info.artist || info.uploader || info.channel || 'YouTube Audio',
    duration: Math.round(Number(info.duration) || 0),
    thumbnail: info.thumbnail || `https://i.ytimg.com/vi/${normalized.videoId}/hqdefault.jpg`,
    channel: info.channel || info.uploader || '',
    releaseDate,
    releaseYear: releaseDate ? Number(releaseDate.slice(0, 4)) : null,
  };
  writeTtlCache(videoInfoCache, normalized.videoId, formatted);
  return formatted;
}

export async function searchYouTube(query, limit = 6) {
  const cleanQuery = typeof query === 'string' ? query.trim() : '';
  if (!cleanQuery) {
    return [];
  }

  const boundedLimit = Math.max(1, Math.min(12, Number(limit) || 6));
  const cacheKey = `${boundedLimit}:${cleanQuery.toLowerCase()}`;
  const cached = readTtlCache(searchCache, cacheKey, SEARCH_CACHE_TTL_MS);
  if (cached) {
    return cached;
  }

  const { ytdlp } = await ensureConverterBinaries({ needFfmpeg: false });
  const args = [
    '--no-warnings',
    '--flat-playlist',
    '--dump-single-json',
    '--js-runtimes',
    `node:${process.execPath}`,
    ...(fsSync.existsSync(CLOUD_COOKIES_PATH) ? ['--cookies', CLOUD_COOKIES_PATH] : []),
    `ytsearch${Math.min(18, boundedLimit + 4)}:${cleanQuery}`,
  ];

  const { stdout } = await execFileAsync(ytdlp, args, {
    timeout: 30000,
    maxBuffer: 10 * 1024 * 1024,
  });

  const parsed = JSON.parse(stdout);
  const entries = Array.isArray(parsed.entries) ? parsed.entries : [];

  const results = entries
    .filter((entry) => entry && entry.id && VIDEO_ID_RE.test(entry.id))
    .slice(0, boundedLimit)
    .map((entry) => {
      const item = {
        videoId: entry.id,
        url: `https://www.youtube.com/watch?v=${entry.id}`,
        title: entry.title || 'Untitled',
        artist: entry.channel || entry.uploader || 'YouTube',
        duration: Math.round(Number(entry.duration) || 0),
        thumbnail:
          entry.thumbnails?.[entry.thumbnails.length - 1]?.url ||
          `https://i.ytimg.com/vi/${entry.id}/hqdefault.jpg`,
      };
      writeTtlCache(videoInfoCache, entry.id, { ...item, channel: item.artist });
      return item;
    });

  writeTtlCache(searchCache, cacheKey, results, 50);
  return results;
}

export async function probeAudioDuration(filePath) {
  const { ffprobe, ffmpeg } = getToolPaths();
  try {
    const { stdout } = await execFileAsync(
      ffprobe,
      [
        '-v',
        'error',
        '-show_entries',
        'format=duration',
        '-of',
        'default=noprint_wrappers=1:nokey=1',
        filePath,
      ],
      { timeout: 10000 }
    );
    const val = Number(stdout.trim());
    if (Number.isFinite(val) && val > 0) return Math.round(val);
  } catch {
    // Fall back to parsing duration via ffmpeg stderr (used on Vercel where ffprobe is omitted)
  }

  try {
    await execFileAsync(ffmpeg, ['-i', filePath], { timeout: 10000 });
  } catch (err) {
    const stderr = String(err?.stderr || '');
    const m = stderr.match(/Duration:\s*(\d{2}):(\d{2}):(\d{2}(?:\.\d+)?)/);
    if (m) {
      const secs = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
      if (Number.isFinite(secs) && secs > 0) return Math.round(secs);
    }
  }
  return 0;
}

export async function convertYouTubeToMp3({
  url,
  title,
  artist,
  duration = 0,
  thumbnail = '',
  releaseDate: inputReleaseDate = null,
  bitrate = 64,
  onProgress = () => {},
  signal,
}) {
  ensureStorageDirs();
  const normalized = normalizeYouTubeUrl(url);
  if (!normalized) {
    throw new Error('Invalid YouTube URL');
  }

  const allowedBitrates = new Set([48, 64, 96, 128, 192, 256, 320]);
  const targetBitrate = allowedBitrates.has(Number(bitrate)) ? Number(bitrate) : 64;
  const useM4a = targetBitrate <= 64;
  const outputExt = useM4a ? '.m4a' : '.mp3';
  const outputMime = useM4a ? 'audio/mp4' : 'audio/mpeg';

  const cleanTitle = typeof title === 'string' ? title.trim() : '';
  const cleanArtist = typeof artist === 'string' ? artist.trim() : '';

  let info;
  if (cleanTitle && cleanArtist) {
    info = {
      videoId: normalized.videoId,
      url: normalized.url,
      title: cleanTitle,
      artist: cleanArtist,
      duration: Math.round(Number(duration) || 0),
      thumbnail: thumbnail || `https://i.ytimg.com/vi/${normalized.videoId}/hqdefault.jpg`,
      releaseDate: formatYtUploadDate(inputReleaseDate) || null,
    };
  } else {
    onProgress({ stage: 'fetching_info', percent: 5, message: 'Fetching video metadata...' });
    info = await fetchVideoInfo(normalized.url);
  }

  const trackId = crypto.randomUUID();
  const outputTemplate = useM4a
    ? path.join(AUDIO_DIR, `${trackId}.raw.%(ext)s`)
    : path.join(AUDIO_DIR, `${trackId}.%(ext)s`);
  const finalAudioPath = path.join(AUDIO_DIR, `${trackId}${outputExt}`);
  const finalCoverPath = path.join(COVERS_DIR, `${trackId}.jpg`);

  const finalTitle = cleanTitle || info.title;
  const finalArtist = cleanArtist || info.artist;

  onProgress({ stage: 'queued', percent: 3, message: 'Preparing cloud converter...' });
  const { ytdlp } = await ensureConverterBinaries({ needFfmpeg: true });
  const args = useM4a
    ? [
        ...buildBaseYtDlpArgs(),
        '-f',
        'bestaudio[ext=m4a]/bestaudio/best',
        '--newline',
        '--progress',
        '-o',
        outputTemplate,
        normalized.url,
      ]
    : [
        ...buildBaseYtDlpArgs(),
        '-f',
        'bestaudio[ext=m4a]/bestaudio/best',
        '-x',
        '--audio-format',
        'mp3',
        '--audio-quality',
        `${targetBitrate}K`,
        '--add-metadata',
        '--newline',
        '--progress',
        '-o',
        outputTemplate,
        normalized.url,
      ];

  onProgress({ stage: 'downloading', percent: 10, message: 'Starting audio download...' });

  // Download cover thumbnail concurrently while audio downloads & converts
  const coverPromise = downloadCoverFallback(
    info.thumbnail || `https://i.ytimg.com/vi/${normalized.videoId}/hqdefault.jpg`,
    finalCoverPath
  );

  let keepFinalAudio = false;
  try {
    await runSpawnWithProgress(ytdlp, args, {
      signal,
      onLine: (line) => {
        const downloadMatch = line.match(/\[download\]\s+(\d+(?:\.\d+)?)%/);
        if (downloadMatch) {
          const pct = Number(downloadMatch[1]);
          const mapped = Math.min(78, Math.round(10 + pct * 0.68));
          onProgress({
            stage: 'downloading',
            percent: mapped,
            message: `Downloading audio (${pct.toFixed(1)}%)`,
          });
          return;
        }

        if (line.includes('[ExtractAudio]')) {
          onProgress({
            stage: 'converting',
            percent: 84,
            message: 'Converting audio to MP3...',
          });
          return;
        }

        if (line.includes('[Metadata]')) {
          onProgress({
            stage: 'tagging',
            percent: 93,
            message: 'Saving tags...',
          });
        }
      },
    });

    if (useM4a) {
      const dirEntries = await fs.readdir(AUDIO_DIR).catch(() => []);
      const rawEntry = dirEntries.find((name) => name.startsWith(`${trackId}.raw.`));
      if (!rawEntry) {
        throw new Error('Downloaded audio file was not created by yt-dlp');
      }
      const rawPath = path.join(AUDIO_DIR, rawEntry);
      onProgress({
        stage: 'converting',
        percent: 84,
        message: `Compressing to M4A/AAC (${targetBitrate} kbps)...`,
      });
      await transcodeToM4aAac(rawPath, finalAudioPath, {
        bitrate: targetBitrate,
        title: sanitizeMetadataValue(finalTitle),
        artist: sanitizeMetadataValue(finalArtist),
      });
      await fs.unlink(rawPath).catch(() => {});
    } else {
      // Ensure the MP3 exists
      const initialStat = await fs.stat(finalAudioPath).catch(() => null);
      if (!initialStat || !initialStat.isFile()) {
        throw new Error('MP3 output file was not created by FFmpeg/yt-dlp');
      }

      await applyId3Metadata(finalAudioPath, {
        title: sanitizeMetadataValue(finalTitle),
        artist: sanitizeMetadataValue(finalArtist),
      });
    }

    const coverSaved = await coverPromise;
    const coverFile = coverSaved ? `${trackId}.jpg` : null;
    const resolvedReleaseDate =
      formatYtUploadDate(info.releaseDate || inputReleaseDate) ||
      (await fetchYouTubePublishDate(info.videoId)) ||
      null;
    const resolvedReleaseYear = resolvedReleaseDate ? Number(resolvedReleaseDate.slice(0, 4)) : null;

    const audioStat = await fs.stat(finalAudioPath);
    const measuredDuration = info.duration > 0 ? info.duration : await probeAudioDuration(finalAudioPath);

    let audioPath = null;
    let coverPath = null;
    let storedFileName = `${trackId}${outputExt}`;
    let storedCoverFile = coverFile;

    if (canWriteSupabase()) {
      onProgress({ stage: 'uploading', percent: 96, message: 'Uploading audio to Cloud Storage...' });
      audioPath = await uploadToSupabaseStorage(
        `audio/${trackId}${outputExt}`,
        finalAudioPath,
        outputMime
      );
      if (coverFile) {
        coverPath = await uploadToSupabaseStorage(`covers/${trackId}.jpg`, finalCoverPath, 'image/jpeg');
        await fs.unlink(finalCoverPath).catch(() => {});
      }
      storedFileName = null;
      storedCoverFile = null;
      keepFinalAudio = false;
    } else {
      keepFinalAudio = true;
    }

    onProgress({ stage: 'completed', percent: 100, message: 'Ready to play!' });

    return {
      id: trackId,
      title: finalTitle,
      artist: finalArtist,
      album: resolvedReleaseDate || 'YouTube MP3',
      releaseDate: resolvedReleaseDate,
      releaseYear: resolvedReleaseYear,
      duration: measuredDuration,
      bitrate: targetBitrate,
      sizeBytes: audioStat.size,
      audioPath,
      coverPath,
      fileName: storedFileName,
      coverFile: storedCoverFile,
      sourceUrl: normalized.url,
      videoId: info.videoId,
      favorite: false,
      playCount: 0,
      createdAt: new Date().toISOString(),
    };
  } finally {
    await cleanupTempTrackFiles(trackId, keepFinalAudio, `${trackId}${outputExt}`);
  }
}

export async function transcodeToM4aAac(inputPath, outputPath, { bitrate = 64, title = '', artist = '' } = {}) {
  const { ffmpeg } = getToolPaths();
  const args = [
    '-y',
    '-i',
    inputPath,
    '-vn',
    '-c:a',
    'aac',
    '-b:a',
    `${bitrate}k`,
    '-movflags',
    '+faststart',
  ];
  if (title) {
    args.push('-metadata', `title=${title}`);
  }
  if (artist) {
    args.push('-metadata', `artist=${artist}`);
  }
  args.push('-metadata', 'album=SoraSound', outputPath);
  await execFileAsync(ffmpeg, args, { timeout: 120000 });
}

async function applyId3Metadata(mp3Path, { title, artist }) {
  const { ffmpeg } = getToolPaths();
  const tmpOut = `${mp3Path}.tagged.mp3`;
  try {
    await execFileAsync(
      ffmpeg,
      [
        '-y',
        '-i',
        mp3Path,
        '-map',
        '0',
        '-c',
        'copy',
        '-id3v2_version',
        '3',
        '-metadata',
        `title=${title}`,
        '-metadata',
        `artist=${artist}`,
        '-metadata',
        'album=YouTube MP3',
        tmpOut,
      ],
      { timeout: 15000 }
    );
    await fs.rename(tmpOut, mp3Path);
  } catch {
    await fs.unlink(tmpOut).catch(() => {});
  }
}

async function cleanupTempTrackFiles(trackId, keepFinalAudio, finalName = `${trackId}.mp3`) {
  const dirEntries = await fs.readdir(AUDIO_DIR).catch(() => []);
  for (const name of dirEntries) {
    if (!name.startsWith(trackId)) continue;
    if (keepFinalAudio && name === finalName) continue;
    await fs.unlink(path.join(AUDIO_DIR, name)).catch(() => {});
  }
}

function sanitizeMetadataValue(val) {
  return String(val || '')
    .replace(/[\r\n]/g, ' ')
    .trim()
    .slice(0, 180);
}

async function downloadCoverFallback(url, destPath) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return false;
    const buffer = Buffer.from(await res.arrayBuffer());
    if (buffer.length < 100) return false;
    await fs.writeFile(destPath, buffer);
    return true;
  } catch {
    return false;
  }
}

function runSpawnWithProgress(bin, args, { onLine, signal }) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { windowsHide: true });
    let stderrChunks = '';
    let buffer = '';

    const abortHandler = () => {
      child.kill();
      reject(new Error('Conversion cancelled'));
    };

    if (signal) {
      if (signal.aborted) {
        child.kill();
        reject(new Error('Conversion cancelled'));
        return;
      }
      signal.addEventListener('abort', abortHandler, { once: true });
    }

    const handleText = (chunk) => {
      buffer += chunk.toString('utf8');
      const lines = buffer.split(/\r?\n|\r/);
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (line.trim()) onLine(line.trim());
      }
    };

    child.stdout.on('data', handleText);
    child.stderr.on('data', (chunk) => {
      stderrChunks += chunk.toString('utf8');
      handleText(chunk);
    });

    child.on('error', (err) => {
      if (signal) signal.removeEventListener('abort', abortHandler);
      reject(err);
    });

    child.on('close', (code) => {
      if (signal) signal.removeEventListener('abort', abortHandler);
      if (buffer.trim()) onLine(buffer.trim());
      if (code === 0) {
        resolve();
      } else {
        const lastErrorLine =
          stderrChunks
            .split(/\r?\n/)
            .map((s) => s.trim())
            .filter(Boolean)
            .slice(-3)
            .join(' | ') || `yt-dlp exited with code ${code}`;
        reject(new Error(lastErrorLine));
      }
    });
  });
}
