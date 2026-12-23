import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import * as webpushMod from 'web-push';
const webpush = webpushMod.default || webpushMod;
import { STORAGE_DIR, ensureStorageDirs } from './config.js';
import { detectDeviceType } from './analyticsStore.js';
import { canWriteSupabase, getSupabaseAdminClient, isSupabaseConfigured } from './supabaseClient.js';

const PUSH_BUCKET = 'analytics';
const SUBS_OBJECT = 'push-subscriptions.json';
const VAPID_OBJECT = 'vapid-keys.json';
const LOCAL_SUBS_PATH = path.join(STORAGE_DIR, 'push-subscriptions.json');
const LOCAL_VAPID_PATH = path.join(STORAGE_DIR, 'vapid-keys.json');
const MAX_SUBSCRIPTIONS = 10000;
const DEFAULT_VAPID_SUBJECT = 'mailto:admin@sorasound.app';

let writeChain = Promise.resolve();
let bucketEnsured = false;
let cachedVapid = null;
let customSenderForTest = null;

function withLock(fn) {
  const next = writeChain.then(fn, fn);
  writeChain = next.catch(() => {});
  return next;
}

function hashEndpoint(endpoint) {
  return crypto.createHash('sha256').update(String(endpoint)).digest('hex').slice(0, 24);
}

function useSupabaseStore() {
  return isSupabaseConfigured() && canWriteSupabase();
}

async function ensurePushBucket(admin) {
  if (bucketEnsured) return;
  const { data: buckets, error } = await admin.storage.listBuckets();
  if (error) throw new Error(error.message);
  const exists = Array.isArray(buckets) && buckets.some((b) => b.id === PUSH_BUCKET);
  if (!exists) {
    const { error: createErr } = await admin.storage.createBucket(PUSH_BUCKET, {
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

async function readJsonObject(objectName, localPath, fallback) {
  if (useSupabaseStore()) {
    try {
      const admin = getSupabaseAdminClient();
      await ensurePushBucket(admin);
      const { data, error } = await admin.storage.from(PUSH_BUCKET).download(objectName);
      if (error || !data) return fallback;
      const parsed = JSON.parse(await data.text());
      return parsed && typeof parsed === 'object' ? parsed : fallback;
    } catch {
      return fallback;
    }
  }

  ensureStorageDirs();
  try {
    const raw = await fs.readFile(localPath, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch {
    return fallback;
  }
}

async function writeJsonObject(objectName, localPath, data) {
  const payload = JSON.stringify(data);
  if (useSupabaseStore()) {
    const admin = getSupabaseAdminClient();
    await ensurePushBucket(admin);
    const { error } = await admin.storage
      .from(PUSH_BUCKET)
      .upload(objectName, Buffer.from(payload, 'utf8'), {
        upsert: true,
        contentType: 'application/json',
        cacheControl: '0',
      });
    if (error) throw new Error(error.message);
    return;
  }

  ensureStorageDirs();
  await fs.writeFile(localPath, payload, 'utf8');
}

export function resetPushCacheForTest() {
  cachedVapid = null;
  bucketEnsured = false;
}

export function setPushSenderForTest(fn) {
  customSenderForTest = typeof fn === 'function' ? fn : null;
}

export async function getOrCreateVapidKeys() {
  const envPub = (process.env.VAPID_PUBLIC_KEY || '').trim();
  const envPriv = (process.env.VAPID_PRIVATE_KEY || '').trim();
  const envSub = (process.env.VAPID_SUBJECT || DEFAULT_VAPID_SUBJECT).trim() || DEFAULT_VAPID_SUBJECT;
  if (envPub && envPriv) {
    return { publicKey: envPub, privateKey: envPriv, subject: envSub };
  }

  const modeSig = useSupabaseStore() ? `sb:${process.env.SUPABASE_URL}` : `local:${STORAGE_DIR}`;
  if (cachedVapid && cachedVapid.modeSig === modeSig) {
    return cachedVapid.keys;
  }

  return withLock(async () => {
    if (cachedVapid && cachedVapid.modeSig === modeSig) {
      return cachedVapid.keys;
    }
    const existing = await readJsonObject(VAPID_OBJECT, LOCAL_VAPID_PATH, null);
    if (existing?.publicKey && existing?.privateKey) {
      const keys = {
        publicKey: String(existing.publicKey).trim(),
        privateKey: String(existing.privateKey).trim(),
        subject: String(existing.subject || envSub).trim() || DEFAULT_VAPID_SUBJECT,
      };
      cachedVapid = { modeSig, keys };
      return keys;
    }

    const generated = webpush.generateVAPIDKeys();
    const keys = {
      publicKey: generated.publicKey,
      privateKey: generated.privateKey,
      subject: envSub,
      createdAt: new Date().toISOString(),
    };
    await writeJsonObject(VAPID_OBJECT, LOCAL_VAPID_PATH, keys);
    cachedVapid = { modeSig, keys };
    return keys;
  });
}

async function readSubscriptionsStore() {
  const raw = await readJsonObject(SUBS_OBJECT, LOCAL_SUBS_PATH, null);
  return {
    version: 1,
    items: raw && typeof raw.items === 'object' && raw.items !== null ? raw.items : {},
  };
}

export function validatePushSubscription(sub) {
  if (!sub || typeof sub !== 'object') return null;
  const endpoint = String(sub.endpoint || '').trim();
  const p256dh = String(sub.keys?.p256dh || '').trim();
  const auth = String(sub.keys?.auth || '').trim();
  if (!endpoint || !p256dh || !auth) return null;
  try {
    const parsed = new URL(endpoint);
    if (parsed.protocol !== 'https:' && parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') {
      return null;
    }
  } catch {
    return null;
  }
  return {
    endpoint,
    keys: { p256dh, auth },
  };
}

export async function getPushPublicStatus() {
  try {
    const [vapid, store] = await Promise.all([getOrCreateVapidKeys(), readSubscriptionsStore()]);
    return {
      enabled: Boolean(vapid?.publicKey && vapid?.privateKey),
      publicKey: vapid?.publicKey || '',
      subscriberCount: Object.keys(store.items || {}).length,
    };
  } catch {
    return {
      enabled: false,
      publicKey: '',
      subscriberCount: 0,
    };
  }
}

export async function savePushSubscription(subscription, { userAgent = '' } = {}) {
  const valid = validatePushSubscription(subscription);
  if (!valid) {
    const err = new Error('Invalid push subscription payload.');
    err.status = 400;
    throw err;
  }

  return withLock(async () => {
    const store = await readSubscriptionsStore();
    const id = hashEndpoint(valid.endpoint);
    const now = Date.now();
    const prev = store.items[id];

    store.items[id] = {
      endpoint: valid.endpoint,
      keys: valid.keys,
      device: detectDeviceType(userAgent),
      createdAt: prev?.createdAt || now,
      updatedAt: now,
    };

    const entries = Object.entries(store.items);
    if (entries.length > MAX_SUBSCRIPTIONS) {
      entries.sort((a, b) => (b[1]?.updatedAt || 0) - (a[1]?.updatedAt || 0));
      store.items = Object.fromEntries(entries.slice(0, MAX_SUBSCRIPTIONS));
    }

    await writeJsonObject(SUBS_OBJECT, LOCAL_SUBS_PATH, store);
    return { ok: true, subscriberCount: Object.keys(store.items).length };
  });
}

export async function removePushSubscription(endpoint) {
  const clean = String(endpoint || '').trim();
  if (!clean) return { ok: true, removed: false };

  return withLock(async () => {
    const store = await readSubscriptionsStore();
    const id = hashEndpoint(clean);
    if (!store.items[id]) {
      return { ok: true, removed: false, subscriberCount: Object.keys(store.items).length };
    }
    delete store.items[id];
    await writeJsonObject(SUBS_OBJECT, LOCAL_SUBS_PATH, store);
    return { ok: true, removed: true, subscriberCount: Object.keys(store.items).length };
  });
}

export async function sendPushToAll(payload, { timeoutMs = 8000 } = {}) {
  if (process.env.SORASOUND_DISABLE_PUSH === '1') {
    return { sent: 0, failed: 0, removed: 0, total: 0, skipped: true };
  }

  const [vapid, store] = await Promise.all([getOrCreateVapidKeys(), readSubscriptionsStore()]);
  const entries = Object.entries(store.items || {});
  if (!vapid?.publicKey || !vapid?.privateKey || entries.length === 0) {
    return { sent: 0, failed: 0, removed: 0, total: entries.length };
  }

  const serialized = JSON.stringify({
    title: String(payload?.title || 'ស្តាប់តន្ត្រី').slice(0, 120),
    body: String(payload?.body || '').slice(0, 220),
    icon: payload?.icon || '/icons/icon-192.png',
    badge: payload?.badge || '/icons/icon-192.png',
    ...(payload?.image ? { image: payload.image } : {}),
    tag: String(payload?.tag || 'sorasound-update').slice(0, 64),
    url: payload?.url || '/',
    ...(payload?.trackId ? { trackId: payload.trackId } : {}),
    ...(payload?.playlistId ? { playlistId: payload.playlistId } : {}),
    ts: Date.now(),
  });

  const options = {
    TTL: 86400,
    urgency: 'high',
    timeout: timeoutMs,
    vapidDetails: {
      subject: vapid.subject,
      publicKey: vapid.publicKey,
      privateKey: vapid.privateKey,
    },
  };

  let sent = 0;
  let failed = 0;
  const expiredIds = [];
  const CONCURRENCY = 12;
  let cursor = 0;

  const worker = async () => {
    while (cursor < entries.length) {
      const [id, record] = entries[cursor];
      cursor += 1;
      const sub = { endpoint: record.endpoint, keys: record.keys };
      try {
        if (customSenderForTest) {
          await customSenderForTest(sub, serialized, options);
        } else {
          await webpush.sendNotification(sub, serialized, options);
        }
        sent += 1;
      } catch (err) {
        failed += 1;
        const statusCode = Number(err?.statusCode || err?.status);
        if (statusCode === 404 || statusCode === 410) {
          expiredIds.push(id);
        }
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, entries.length) }, () => worker()));

  if (expiredIds.length > 0) {
    await withLock(async () => {
      const latest = await readSubscriptionsStore();
      for (const id of expiredIds) {
        delete latest.items[id];
      }
      await writeJsonObject(SUBS_OBJECT, LOCAL_SUBS_PATH, latest);
    }).catch(() => {});
  }

  return { sent, failed, removed: expiredIds.length, total: entries.length };
}

export async function notifyNewTracks(tracks, { playlistName = '' } = {}) {
  const list = (Array.isArray(tracks) ? tracks : [tracks]).filter(Boolean);
  if (list.length === 0) return { sent: 0, failed: 0, removed: 0, total: 0 };

  if (list.length === 1) {
    const tr = list[0];
    const artist = String(tr.artist || 'ស្តាប់តន្ត្រី').trim();
    const albumSuffix = playlistName ? ` · 📂 ${playlistName}` : '';
    const coverImg = tr.coverUrl && /^https?:\/\//i.test(tr.coverUrl) ? tr.coverUrl : undefined;
    return sendPushToAll({
      title: `🎵 បទចម្រៀងថ្មី៖ ${tr.title || 'New Track'}`,
      body: `🎤 ${artist}${albumSuffix} — ចុចដើម្បីស្ដាប់ឥឡូវ!`,
      image: coverImg,
      tag: `new-track-${tr.id}`,
      url: `/?play=${encodeURIComponent(tr.id)}`,
      trackId: tr.id,
    });
  }

  const uniqueArtists = [...new Set(list.map((t) => String(t.artist || '').trim()).filter(Boolean))];
  const artistText =
    uniqueArtists.length > 0
      ? uniqueArtists.slice(0, 3).join(', ') + (uniqueArtists.length > 3 ? '...' : '')
      : 'ស្តាប់តន្ត្រី';
  const first = list[0];
  const coverImg = first.coverUrl && /^https?:\/\//i.test(first.coverUrl) ? first.coverUrl : undefined;

  return sendPushToAll({
    title: `🎵 បទចម្រៀងថ្មី ${list.length} បទ!`,
    body: `🎤 ${artistText}${playlistName ? ` · 📂 ${playlistName}` : ''} — ${first.title}...`,
    image: coverImg,
    tag: `new-tracks-${Date.now()}`,
    url: `/?play=${encodeURIComponent(first.id)}`,
    trackId: first.id,
  });
}

export async function notifyNewPlaylist(playlist) {
  if (!playlist?.id || !playlist?.name) return { sent: 0, failed: 0, removed: 0, total: 0 };
  return sendPushToAll({
    title: `💿 អាល់ប៊ុម / តារាចម្រៀងថ្មី៖ ${playlist.name}`,
    body: `មានកម្រងបទចម្រៀងថ្មីរបស់ ${playlist.name} ហើយ — ចុចដើម្បីស្ដាប់ឥឡូវ!`,
    tag: `new-playlist-${playlist.id}`,
    url: `/?playlist=${encodeURIComponent(playlist.id)}`,
    playlistId: playlist.id,
  });
}
