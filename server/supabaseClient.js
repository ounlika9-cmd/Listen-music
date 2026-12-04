import fs from 'node:fs/promises';
import { createClient } from '@supabase/supabase-js';
import { getSupabaseConfig } from './config.js';
import {
  isExternalStorageConfigured,
  removeFromExternalStorage,
  uploadToExternalStorage,
} from './objectStorage.js';

let cachedReadClient = null;
let cachedAdminClient = null;
let cachedSignature = '';

function resetIfEnvChanged() {
  const cfg = getSupabaseConfig();
  const sig = `${cfg.url}|${cfg.publishableKey}|${cfg.secretKey}`;
  if (sig !== cachedSignature) {
    cachedSignature = sig;
    cachedReadClient = null;
    cachedAdminClient = null;
  }
  return cfg;
}

export function isSupabaseConfigured() {
  const cfg = resetIfEnvChanged();
  return Boolean(cfg.url && (cfg.secretKey || cfg.publishableKey));
}

export function canWriteSupabase() {
  const cfg = resetIfEnvChanged();
  return Boolean(cfg.url && cfg.secretKey);
}

export function getSupabaseReadClient() {
  const cfg = resetIfEnvChanged();
  const key = cfg.secretKey || cfg.publishableKey;
  if (!cfg.url || !key) return null;

  if (!cachedReadClient) {
    cachedReadClient = createClient(cfg.url, key, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }
  return cachedReadClient;
}

export function getSupabaseAdminClient() {
  const cfg = resetIfEnvChanged();
  if (!cfg.url || !cfg.secretKey) {
    const err = new Error(
      'SUPABASE_SECRET_KEY is required on the server to modify Cloud library or upload MP3s.'
    );
    err.status = 503;
    throw err;
  }

  if (!cachedAdminClient) {
    cachedAdminClient = createClient(cfg.url, cfg.secretKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }
  return cachedAdminClient;
}

export function getPublicStorageUrl(storagePath, { downloadFileName } = {}) {
  if (!storagePath) return null;
  if (/^https?:\/\//i.test(storagePath)) {
    return storagePath;
  }
  const cfg = getSupabaseConfig();
  if (!cfg.url) return null;

  const cleanPath = storagePath
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  const baseUrl = `${cfg.url}/storage/v1/object/public/${encodeURIComponent(cfg.bucket)}/${cleanPath}`;

  if (downloadFileName) {
    return `${baseUrl}?download=${encodeURIComponent(downloadFileName)}`;
  }
  return baseUrl;
}

export async function uploadToSupabaseStorage(storagePath, filePathOrBuffer, contentType) {
  if (isExternalStorageConfigured()) {
    return uploadToExternalStorage(storagePath, filePathOrBuffer, contentType);
  }

  const admin = getSupabaseAdminClient();
  const { bucket } = getSupabaseConfig();
  const body = Buffer.isBuffer(filePathOrBuffer)
    ? filePathOrBuffer
    : await fs.readFile(filePathOrBuffer);

  const { error } = await admin.storage.from(bucket).upload(storagePath, body, {
    contentType,
    upsert: true,
    cacheControl: '31536000',
  });

  if (error) {
    throw new Error(`Supabase Storage upload failed: ${error.message}`);
  }
  return storagePath;
}

export async function removeFromSupabaseStorage(paths) {
  const list = (Array.isArray(paths) ? paths : [paths]).filter(Boolean);
  if (list.length === 0) return;

  const externalUrls = list.filter((p) => /^https?:\/\//i.test(p));
  const supabasePaths = list.filter((p) => !/^https?:\/\//i.test(p));

  if (externalUrls.length > 0) {
    await removeFromExternalStorage(externalUrls).catch(() => {});
  }
  if (supabasePaths.length > 0 && canWriteSupabase()) {
    const admin = getSupabaseAdminClient();
    const { bucket } = getSupabaseConfig();
    await admin.storage.from(bucket).remove(supabasePaths).catch(() => {});
  }
}
