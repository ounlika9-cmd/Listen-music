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

const MAP_BUCKET = 'analytics';
const MAP_OBJECT = 'instrumental-map.json';
const LOCAL_MAP_PATH = path.join(STORAGE_DIR, 'instrumental-map.json');
const CACHE_TTL_MS = 60 * 1000;

const EXT_TO_MIME = {
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.flac': 'audio/flac',
  '.aac': 'audio/aac',
  '.webm': 'audio/webm',
  '.opus': 'audio/opus',
};

let writeChain = Promise.resolve();
let bucketEnsured = false;
let mapCache = { ts: 0, data: null };

function withLock(fn) {
  const next = writeChain.then(fn, fn);
  writeChain = next.catch(() => {});
  return next;
}

function useSupabaseStore() {
  return isSupabaseConfigured() && canWriteSupabase();
}

async function ensureMapBucket(admin) {
  if (bucketEnsured) return;
  const { data: buckets, error } = await admin.storage.listBuckets();
  if (error) throw new Error(error.message);
  const exists = Array.isArray(buckets) && buckets.some((b) => b.id === MAP_BUCKET);
  if (!exists) {
    const { error: createErr } = await admin.storage.createBucket(MAP_BUCKET, {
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

export function resetInstrumentalCache() {
  mapCache = { ts: 0, data: null };
  bucketEnsured = false;
}

export async function readInstrumentalMap({ forceRefresh = false } = {}) {
  if (!forceRefresh && mapCache.data && Date.now() - mapCache.ts < CACHE_TTL_MS) {
    return mapCache.data;
  }

  let parsed = {};
  if (isSupabaseConfigured()) {
    try {
      const admin = canWriteSupabase() ? getSupabaseAdminClient() : null;
      if (admin) {
        await ensureMapBucket(admin);
        const { data, error } = await admin.storage.from(MAP_BUCKET).download(MAP_OBJECT);
        if (!error && data) {
          const json = JSON.parse(await data.text());
          if (json && typeof json === 'object') parsed = json;
        }
      }
    } catch {
      parsed = {};
    }
  } else {
    ensureStorageDirs();
    try {
      const raw = await fs.readFile(LOCAL_MAP_PATH, 'utf8');
      const json = JSON.parse(raw);
      if (json && typeof json === 'object') parsed = json;
    } catch {
      parsed = {};
    }
  }

  mapCache = { ts: Date.now(), data: parsed };
  return parsed;
}

async function writeInstrumentalMap(map) {
  const payload = JSON.stringify(map || {});
  if (useSupabaseStore()) {
    const admin = getSupabaseAdminClient();
    await ensureMapBucket(admin);
    const { error } = await admin.storage
      .from(MAP_BUCKET)
      .upload(MAP_OBJECT, Buffer.from(payload, 'utf8'), {
        upsert: true,
        contentType: 'application/json',
        cacheControl: '0',
      });
    if (error) throw new Error(error.message);
  } else {
    ensureStorageDirs();
    await fs.writeFile(LOCAL_MAP_PATH, payload, 'utf8');
  }
  mapCache = { ts: Date.now(), data: map || {} };
}

export function attachInstrumentalFields(track, map) {
  if (!track) return track;
  const entry = map?.[track.id];
  const hasInstrumental = Boolean(entry && (entry.storagePath || entry.localFileName));
  const versionTag = entry?.updatedAt
    ? encodeURIComponent(String(Date.parse(entry.updatedAt) || entry.updatedAt))
    : '1';
  return {
    ...track,
    hasInstrumental,
    instrumentalUrl: hasInstrumental
      ? `/api/stream/${encodeURIComponent(track.id)}?instrumental=1&v=${versionTag}`
      : null,
  };
}

export async function getInstrumentalEntry(trackId) {
  const map = await readInstrumentalMap();
  return map?.[trackId] || null;
}

export async function saveTrackInstrumental(trackId, file) {
  if (!trackId || !file?.path) {
    throw new Error('Track ID and audio file are required.');
  }

  const ext = path.extname(file.originalname || file.filename || '').toLowerCase();
  const safeExt = EXT_TO_MIME[ext] ? ext : '.mp3';
  const contentType = EXT_TO_MIME[safeExt] || 'audio/mpeg';

  return withLock(async () => {
    const map = { ...(await readInstrumentalMap({ forceRefresh: true })) };
    const prev = map[trackId];

    let storagePath = null;
    let localFileName = null;

    if (useSupabaseStore()) {
      const targetName = `instrumental/${trackId}-${Date.now()}${safeExt}`;
      storagePath = await uploadToSupabaseStorage(targetName, file.path, contentType);
      await fs.unlink(file.path).catch(() => {});
      if (prev?.storagePath && prev.storagePath !== storagePath) {
        await removeFromSupabaseStorage([prev.storagePath]).catch(() => {});
      }
    } else {
      ensureStorageDirs();
      localFileName = `inst_${trackId}_${Date.now()}${safeExt}`;
      const destPath = path.join(AUDIO_DIR, localFileName);
      if (path.resolve(file.path) !== path.resolve(destPath)) {
        await fs.rename(file.path, destPath).catch(async () => {
          await fs.copyFile(file.path, destPath);
          await fs.unlink(file.path).catch(() => {});
        });
      }
      if (prev?.localFileName && prev.localFileName !== localFileName) {
        await fs.unlink(path.join(AUDIO_DIR, path.basename(prev.localFileName))).catch(() => {});
      }
    }

    map[trackId] = {
      storagePath,
      localFileName,
      fileName: file.originalname || `instrumental${safeExt}`,
      contentType,
      sizeBytes: Number(file.size) || 0,
      updatedAt: new Date().toISOString(),
    };

    await writeInstrumentalMap(map);
    return map[trackId];
  });
}

export async function deleteTrackInstrumental(trackId) {
  if (!trackId) return false;
  return withLock(async () => {
    const map = { ...(await readInstrumentalMap({ forceRefresh: true })) };
    const prev = map[trackId];
    if (!prev) return false;

    if (prev.storagePath && useSupabaseStore()) {
      await removeFromSupabaseStorage([prev.storagePath]).catch(() => {});
    }
    if (prev.localFileName) {
      await fs.unlink(path.join(AUDIO_DIR, path.basename(prev.localFileName))).catch(() => {});
    }

    delete map[trackId];
    await writeInstrumentalMap(map);
    return true;
  });
}

export function resolveInstrumentalPublicUrl(entry, { downloadFileName } = {}) {
  if (!entry?.storagePath) return null;
  return getPublicStorageUrl(entry.storagePath, { downloadFileName });
}
