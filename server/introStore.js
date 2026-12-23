import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { AUDIO_DIR, STORAGE_DIR, ensureStorageDirs } from './config.js';
import {
  canWriteSupabase,
  getPublicStorageUrl,
  getSupabaseAdminClient,
  isSupabaseConfigured,
  removeFromSupabaseStorage,
  uploadToSupabaseStorage,
} from './supabaseClient.js';

const INTRO_BUCKET = 'analytics';
const INTRO_CONFIG_OBJECT = 'app-intro-config.json';
const LOCAL_CONFIG_PATH = path.join(STORAGE_DIR, 'app-intro-config.json');
export const MAX_INTRO_BYTES = 4 * 1024 * 1024; // 4 MB (safe for Vercel Serverless & fast playback)

const EXT_TO_MIME = {
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.mp4': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.webm': 'audio/webm',
  '.opus': 'audio/opus',
};

const MIME_TO_EXT = {
  'audio/wav': '.wav',
  'audio/x-wav': '.wav',
  'audio/wave': '.wav',
  'audio/mpeg': '.mp3',
  'audio/mp3': '.mp3',
  'audio/mp4': '.m4a',
  'audio/x-m4a': '.m4a',
  'audio/aac': '.aac',
  'audio/ogg': '.ogg',
  'audio/webm': '.webm',
  'audio/opus': '.opus',
};

let writeChain = Promise.resolve();
let bucketEnsured = false;

function withLock(fn) {
  const next = writeChain.then(fn, fn);
  writeChain = next.catch(() => {});
  return next;
}

function useSupabaseStore() {
  return isSupabaseConfigured() && canWriteSupabase();
}

async function ensureConfigBucket(admin) {
  if (bucketEnsured) return;
  const { data: buckets, error } = await admin.storage.listBuckets();
  if (error) throw new Error(error.message);
  const exists = Array.isArray(buckets) && buckets.some((b) => b.id === INTRO_BUCKET);
  if (!exists) {
    const { error: createErr } = await admin.storage.createBucket(INTRO_BUCKET, {
      public: false,
      fileSizeLimit: 5 * 1024 * 1024,
      allowedMimeTypes: ['application/json'],
    });
    if (createErr && !/already exists/i.test(createErr.message || '')) {
      throw new Error(createErr.message);
    }
  }
  bucketEnsured = true;
}

function defaultConfig() {
  return {
    enabled: false,
    volume: 0.85,
    storagePath: null,
    localFileName: null,
    contentType: 'audio/wav',
    fileName: '',
    sizeBytes: 0,
    updatedAt: null,
  };
}

async function readRawConfig() {
  if (useSupabaseStore()) {
    try {
      const admin = getSupabaseAdminClient();
      await ensureConfigBucket(admin);
      const { data, error } = await admin.storage.from(INTRO_BUCKET).download(INTRO_CONFIG_OBJECT);
      if (error || !data) return defaultConfig();
      const parsed = JSON.parse(await data.text());
      return { ...defaultConfig(), ...(parsed && typeof parsed === 'object' ? parsed : {}) };
    } catch {
      return defaultConfig();
    }
  }

  ensureStorageDirs();
  try {
    const raw = await fs.readFile(LOCAL_CONFIG_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    return { ...defaultConfig(), ...(parsed && typeof parsed === 'object' ? parsed : {}) };
  } catch {
    return defaultConfig();
  }
}

async function writeRawConfig(config) {
  const payload = JSON.stringify(config);
  if (useSupabaseStore()) {
    const admin = getSupabaseAdminClient();
    await ensureConfigBucket(admin);
    const { error } = await admin.storage
      .from(INTRO_BUCKET)
      .upload(INTRO_CONFIG_OBJECT, Buffer.from(payload, 'utf8'), {
        upsert: true,
        contentType: 'application/json',
        cacheControl: '0',
      });
    if (error) throw new Error(error.message);
    return;
  }

  ensureStorageDirs();
  await fs.writeFile(LOCAL_CONFIG_PATH, payload, 'utf8');
}

function clampVolume(val, fallback = 0.85) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0.1, Math.min(1, Math.round(n * 100) / 100));
}

function resolveExtAndMime(originalName = '', mimeType = '') {
  const cleanMime = String(mimeType || '').split(';')[0].trim().toLowerCase();
  const rawExt = path.extname(String(originalName || '')).toLowerCase();
  if (EXT_TO_MIME[rawExt]) {
    return { ext: rawExt, contentType: EXT_TO_MIME[rawExt] };
  }
  if (MIME_TO_EXT[cleanMime]) {
    return { ext: MIME_TO_EXT[cleanMime], contentType: cleanMime === 'audio/mp3' ? 'audio/mpeg' : cleanMime };
  }
  return null;
}

function toPublicConfig(raw) {
  const hasAudio = Boolean(raw.storagePath || raw.localFileName);
  const versionTag = raw.updatedAt ? encodeURIComponent(String(Date.parse(raw.updatedAt) || raw.updatedAt)) : '1';
  let directUrl = null;
  if (raw.storagePath) {
    directUrl = getPublicStorageUrl(raw.storagePath);
  }
  const audioUrl = hasAudio ? `/api/intro/audio?v=${versionTag}` : null;
  return {
    enabled: Boolean(raw.enabled && hasAudio),
    hasAudio,
    audioUrl,
    directUrl,
    contentType: raw.contentType || 'audio/wav',
    volume: clampVolume(raw.volume, 0.85),
    fileName: raw.fileName || '',
    sizeBytes: Number(raw.sizeBytes) || 0,
    updatedAt: raw.updatedAt || null,
  };
}

export function resetIntroCacheForTest() {
  bucketEnsured = false;
}

export async function getIntroConfig() {
  const raw = await readRawConfig();
  return toPublicConfig(raw);
}

export async function getIntroAudioTarget() {
  const raw = await readRawConfig();
  if (raw.storagePath) {
    const directUrl = getPublicStorageUrl(raw.storagePath);
    if (directUrl) {
      return { kind: 'redirect', url: directUrl, contentType: raw.contentType || 'audio/wav' };
    }
  }
  if (raw.localFileName) {
    const safeName = path.basename(raw.localFileName);
    const fullPath = path.join(AUDIO_DIR, safeName);
    try {
      const stat = await fs.stat(fullPath);
      if (stat.isFile()) {
        return {
          kind: 'file',
          filePath: fullPath,
          size: stat.size,
          contentType: raw.contentType || 'audio/wav',
        };
      }
    } catch {
      return null;
    }
  }
  return null;
}

async function cleanupPreviousAudio(prev) {
  if (!prev) return;
  if (prev.storagePath && useSupabaseStore()) {
    await removeFromSupabaseStorage([prev.storagePath]).catch(() => {});
  }
  if (prev.localFileName) {
    const oldPath = path.join(AUDIO_DIR, path.basename(prev.localFileName));
    await fs.unlink(oldPath).catch(() => {});
  }
}

export async function saveIntroAudio({
  buffer,
  originalName = 'intro.wav',
  mimeType = 'audio/wav',
  enabled = true,
  volume,
}) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 64) {
    const err = new Error('Audio file is empty or invalid.');
    err.status = 400;
    throw err;
  }
  if (buffer.length > MAX_INTRO_BYTES) {
    const err = new Error('Intro audio is too large (max 4 MB).');
    err.status = 413;
    throw err;
  }

  const resolved = resolveExtAndMime(originalName, mimeType);
  if (!resolved) {
    const err = new Error('Unsupported audio format. Use WAV, MP3, M4A, AAC, OGG, or WEBM.');
    err.status = 400;
    throw err;
  }

  return withLock(async () => {
    const prev = await readRawConfig();
    const token = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
    const safeFileName = `app-intro-${token}${resolved.ext}`;
    let storagePath = null;
    let localFileName = null;

    ensureStorageDirs();
    const tmpPath = path.join(AUDIO_DIR, safeFileName);
    await fs.writeFile(tmpPath, buffer);

    if (useSupabaseStore()) {
      try {
        storagePath = await uploadToSupabaseStorage(
          `intro/${safeFileName}`,
          tmpPath,
          resolved.contentType
        );
      } finally {
        await fs.unlink(tmpPath).catch(() => {});
      }
    } else {
      localFileName = safeFileName;
    }

    const next = {
      enabled: enabled !== false && enabled !== 'false',
      volume: clampVolume(volume, prev.volume ?? 0.85),
      storagePath,
      localFileName,
      contentType: resolved.contentType,
      fileName: String(originalName || safeFileName).slice(0, 120),
      sizeBytes: buffer.length,
      updatedAt: new Date().toISOString(),
    };

    await writeRawConfig(next);
    await cleanupPreviousAudio(prev);
    return toPublicConfig(next);
  });
}

export async function updateIntroSettings({ enabled, volume } = {}) {
  return withLock(async () => {
    const prev = await readRawConfig();
    if (!prev.storagePath && !prev.localFileName) {
      const err = new Error('No intro sound has been uploaded yet.');
      err.status = 404;
      throw err;
    }
    const next = {
      ...prev,
      ...(typeof enabled === 'boolean' ? { enabled } : {}),
      ...(volume !== undefined ? { volume: clampVolume(volume, prev.volume) } : {}),
      updatedAt: new Date().toISOString(),
    };
    await writeRawConfig(next);
    return toPublicConfig(next);
  });
}

export async function deleteIntroAudio() {
  return withLock(async () => {
    const prev = await readRawConfig();
    await cleanupPreviousAudio(prev);
    const empty = defaultConfig();
    await writeRawConfig(empty);
    return toPublicConfig(empty);
  });
}
