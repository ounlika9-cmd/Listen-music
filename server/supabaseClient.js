import fs from 'node:fs/promises';
import { createClient } from '@supabase/supabase-js';
import {
  getSupabaseConfig,
  getSupabasePoolSoftLimitBytes,
  getSupabaseStoragePools,
} from './config.js';
import {
  isExternalStorageConfigured,
  removeFromExternalStorage,
  uploadToExternalStorage,
} from './objectStorage.js';

let cachedReadClient = null;
let cachedAdminClient = null;
let cachedSignature = '';
const extraPoolClients = new Map();
let poolUsageCache = { ts: 0, byIndex: new Map() };

function getPoolAdminClient(pool) {
  if (pool.isPrimary) {
    return getSupabaseAdminClient();
  }
  if (!pool.url || !pool.secretKey) {
    throw new Error(`SUPABASE_STORAGE_${pool.index}_SECRET_KEY is missing.`);
  }
  const sig = `${pool.url}|${pool.secretKey}`;
  if (!extraPoolClients.has(sig)) {
    extraPoolClients.set(
      sig,
      createClient(pool.url, pool.secretKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      })
    );
  }
  return extraPoolClients.get(sig);
}

export function buildSupabasePublicUrl(baseUrl, bucket, storagePath, { downloadFileName } = {}) {
  const cleanPath = storagePath
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  const fullUrl = `${baseUrl}/storage/v1/object/public/${encodeURIComponent(bucket)}/${cleanPath}`;
  if (downloadFileName) {
    return `${fullUrl}?download=${encodeURIComponent(downloadFileName)}`;
  }
  return fullUrl;
}

export function matchExtraSupabasePoolUrl(storedUrl) {
  if (!storedUrl || !/^https?:\/\//i.test(storedUrl)) return null;
  const pools = getSupabaseStoragePools().filter((p) => !p.isPrimary);
  for (const pool of pools) {
    const prefix = `${pool.url}/storage/v1/object/public/${encodeURIComponent(pool.bucket)}/`;
    if (storedUrl.startsWith(prefix)) {
      const rawRel = storedUrl.slice(prefix.length).split('?')[0];
      const relativePath = rawRel
        .split('/')
        .map((seg) => decodeURIComponent(seg))
        .join('/');
      return { pool, relativePath };
    }
  }
  return null;
}

async function estimatePoolUsageBytes() {
  if (Date.now() - poolUsageCache.ts < 60000 && poolUsageCache.byIndex.size > 0) {
    return poolUsageCache.byIndex;
  }
  const byIndex = new Map();
  const pools = getSupabaseStoragePools();
  for (const p of pools) {
    byIndex.set(p.index, 0);
  }

  try {
    const client = getSupabaseReadClient();
    if (client) {
      const pageSize = 1000;
      for (let offset = 0; ; offset += pageSize) {
        const { data, error } = await client
          .from('tracks')
          .select('audio_path, size_bytes')
          .range(offset, offset + pageSize - 1);
        if (error || !Array.isArray(data) || data.length === 0) break;
        for (const row of data) {
          const bytes = Number(row.size_bytes) || 0;
          const ap = row.audio_path || '';
          if (!ap) continue;
          if (!/^https?:\/\//i.test(ap)) {
            byIndex.set(1, (byIndex.get(1) || 0) + bytes);
          } else {
            const matched = matchExtraSupabasePoolUrl(ap);
            if (matched) {
              const idx = matched.pool.index;
              byIndex.set(idx, (byIndex.get(idx) || 0) + bytes);
            }
          }
        }
        if (data.length < pageSize) break;
      }
    }
  } catch {
    // Fall back to empty estimate
  }

  poolUsageCache = { ts: Date.now(), byIndex };
  return byIndex;
}

export function resetPoolUsageCache() {
  poolUsageCache = { ts: 0, byIndex: new Map() };
}

let lastPoolKeepaliveAt = 0;
let lastKeepaliveSummary = null;
const KEEPALIVE_COOLDOWN_MS = 6 * 60 * 60 * 1000;

export function resetPoolKeepaliveState() {
  lastPoolKeepaliveAt = 0;
  lastKeepaliveSummary = null;
}

export function getLastPoolKeepaliveSummary() {
  return lastKeepaliveSummary;
}

async function pingSingleSupabasePool(pool, timeoutMs) {
  const startedAt = Date.now();
  let host = pool.url;
  try {
    host = new URL(pool.url).host;
  } catch {}

  const cfg = getSupabaseConfig();
  const apiKey = pool.secretKey || (pool.isPrimary ? cfg.publishableKey : '');
  if (!pool.url || !apiKey) {
    return {
      index: pool.index,
      host,
      bucket: pool.bucket,
      ok: false,
      dbOk: false,
      storageOk: false,
      skipped: true,
      ms: Date.now() - startedAt,
    };
  }

  const headers = {
    apikey: apiKey,
    Authorization: `Bearer ${apiKey}`,
    Accept: 'application/json',
  };

  // 1) Direct PostgREST query -> hits PostgreSQL (required to prevent Supabase Free 7-day auto-pause)
  const dbUrl = pool.isPrimary
    ? `${pool.url}/rest/v1/tracks?select=id&limit=1`
    : `${pool.url}/rest/v1/`;
  const dbPing = fetch(dbUrl, {
    method: 'GET',
    headers,
    signal: AbortSignal.timeout(timeoutMs),
  })
    .then((res) => res.ok)
    .catch(() => false);

  // 2) Direct Storage API query (storage.objects list + storage.buckets) -> hits Postgres storage schema (bypasses CDN)
  const storageListUrl = `${pool.url}/storage/v1/object/list/${encodeURIComponent(pool.bucket)}`;
  const storagePing = fetch(storageListUrl, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ prefix: '', limit: 1 }),
    signal: AbortSignal.timeout(timeoutMs),
  })
    .then(async (res) => {
      if (res.ok) return true;
      const bucketRes = await fetch(
        `${pool.url}/storage/v1/bucket/${encodeURIComponent(pool.bucket)}`,
        { method: 'GET', headers, signal: AbortSignal.timeout(timeoutMs) }
      ).catch(() => null);
      return Boolean(bucketRes?.ok);
    })
    .catch(() => false);

  const [dbOk, storageOk] = await Promise.all([dbPing, storagePing]);
  return {
    index: pool.index,
    host,
    bucket: pool.bucket,
    ok: Boolean(dbOk || storageOk),
    dbOk: Boolean(dbOk),
    storageOk: Boolean(storageOk),
    ms: Date.now() - startedAt,
  };
}

/**
 * Actively pings ALL configured Supabase projects (Pool 1..N) against both PostgREST (Postgres)
 * and Storage API in parallel and awaits completion so Vercel Serverless never aborts the requests.
 * Prevents Supabase Free projects from auto-pausing after 7 days of inactivity even when no songs
 * from a specific pool have been streamed recently.
 */
export async function keepAliveAllSupabasePools({
  force = false,
  timeoutMs = 4500,
  cooldownMs = KEEPALIVE_COOLDOWN_MS,
} = {}) {
  if (!force && process.env.SORASOUND_DISABLE_ENV === '1') {
    return { skipped: true, reason: 'disabled', pools: [] };
  }
  const now = Date.now();
  if (!force && lastPoolKeepaliveAt > 0 && now - lastPoolKeepaliveAt < cooldownMs) {
    return {
      skipped: true,
      reason: 'cooldown',
      lastPingAt: lastPoolKeepaliveAt,
      pools: lastKeepaliveSummary?.pools || [],
    };
  }

  const pools = getSupabaseStoragePools().filter((p) => p.url && (p.secretKey || p.isPrimary));
  if (pools.length === 0) {
    return { skipped: true, reason: 'no_pools', pools: [] };
  }

  lastPoolKeepaliveAt = now;
  const results = await Promise.all(pools.map((pool) => pingSingleSupabasePool(pool, timeoutMs)));
  const summary = {
    skipped: false,
    timestamp: new Date().toISOString(),
    total: results.length,
    alive: results.filter((r) => r.ok).length,
    pools: results,
  };
  lastKeepaliveSummary = summary;
  return summary;
}

/**
 * Backwards-compatible throttled keepalive helper invoked from `/api/health`.
 * Returns a Promise so callers can `await` it before closing a serverless response.
 */
export function touchExtraSupabasePools({ force = false, timeoutMs = 4500 } = {}) {
  return keepAliveAllSupabasePools({ force, timeoutMs });
}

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

  return buildSupabasePublicUrl(cfg.url, cfg.bucket, storagePath, { downloadFileName });
}

export async function uploadToSupabaseStorage(
  storagePath,
  filePathOrBuffer,
  contentType,
  { preferredPoolIndex } = {}
) {
  if (isExternalStorageConfigured()) {
    return uploadToExternalStorage(storagePath, filePathOrBuffer, contentType);
  }

  const body = Buffer.isBuffer(filePathOrBuffer)
    ? filePathOrBuffer
    : await fs.readFile(filePathOrBuffer);

  const writablePools = getSupabaseStoragePools().filter((p) => p.url && p.secretKey);
  if (writablePools.length === 0) {
    getSupabaseAdminClient(); // Throws the standard 503 error
  }

  let orderedPools = [...writablePools];
  if (writablePools.length > 1) {
    if (preferredPoolIndex) {
      orderedPools.sort((a, b) =>
        a.index === preferredPoolIndex ? -1 : b.index === preferredPoolIndex ? 1 : a.index - b.index
      );
    } else {
      const usage = await estimatePoolUsageBytes();
      const softLimit = getSupabasePoolSoftLimitBytes();
      const underLimit = writablePools.filter(
        (p) => (usage.get(p.index) || 0) + body.length <= softLimit
      );
      const overLimit = writablePools.filter(
        (p) => (usage.get(p.index) || 0) + body.length > softLimit
      );
      // Prefer pools under the soft limit (in index order), then fall back to the least-used pool
      overLimit.sort((a, b) => (usage.get(a.index) || 0) - (usage.get(b.index) || 0));
      orderedPools = [...underLimit, ...overLimit];
    }
  }

  let lastError = null;
  for (const pool of orderedPools) {
    const client = getPoolAdminClient(pool);
    const { error } = await client.storage.from(pool.bucket).upload(storagePath, body, {
      contentType,
      upsert: true,
      cacheControl: '31536000',
    });

    if (!error) {
      if (poolUsageCache.byIndex.has(pool.index)) {
        poolUsageCache.byIndex.set(
          pool.index,
          (poolUsageCache.byIndex.get(pool.index) || 0) + body.length
        );
      }
      if (pool.isPrimary) {
        return storagePath;
      }
      return buildSupabasePublicUrl(pool.url, pool.bucket, storagePath);
    }
    lastError = error;
  }

  throw new Error(`Supabase Storage upload failed: ${lastError?.message || 'Unknown error'}`);
}

export async function removeFromSupabaseStorage(paths) {
  const list = (Array.isArray(paths) ? paths : [paths]).filter(Boolean);
  if (list.length === 0) return;

  const externalUrls = [];
  const primaryPaths = [];
  const extraPoolRemovals = new Map();

  for (const item of list) {
    if (/^https?:\/\//i.test(item)) {
      const matched = matchExtraSupabasePoolUrl(item);
      if (matched) {
        const entry = extraPoolRemovals.get(matched.pool.index) || {
          pool: matched.pool,
          paths: [],
        };
        entry.paths.push(matched.relativePath);
        extraPoolRemovals.set(matched.pool.index, entry);
      } else {
        externalUrls.push(item);
      }
    } else {
      primaryPaths.push(item);
    }
  }

  if (externalUrls.length > 0) {
    await removeFromExternalStorage(externalUrls).catch(() => {});
  }
  if (primaryPaths.length > 0 && canWriteSupabase()) {
    const admin = getSupabaseAdminClient();
    const { bucket } = getSupabaseConfig();
    await admin.storage.from(bucket).remove(primaryPaths).catch(() => {});
  }
  for (const { pool, paths: poolPaths } of extraPoolRemovals.values()) {
    if (pool.secretKey && poolPaths.length > 0) {
      try {
        const client = getPoolAdminClient(pool);
        await client.storage.from(pool.bucket).remove(poolPaths).catch(() => {});
      } catch {
        // Best-effort cleanup
      }
    }
  }
  resetPoolUsageCache();
}
