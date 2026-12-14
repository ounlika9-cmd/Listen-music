import fs from 'node:fs/promises';
import path from 'node:path';
import { STORAGE_DIR, ensureStorageDirs } from './config.js';
import { canWriteSupabase, getSupabaseAdminClient, isSupabaseConfigured } from './supabaseClient.js';

const ANALYTICS_BUCKET = 'analytics';
const ANALYTICS_OBJECT = 'visitors.json';
const LOCAL_ANALYTICS_PATH = path.join(STORAGE_DIR, 'analytics.json');
const ONLINE_WINDOW_MS = 5 * 60 * 1000;
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_DAILY_DAYS = 30;
const MAX_VISITORS = 10000;

let writeChain = Promise.resolve();
let bucketEnsured = false;

function withLock(fn) {
  const next = writeChain.then(fn, fn);
  writeChain = next.catch(() => {});
  return next;
}

function emptyStore() {
  return { version: 1, visitors: {}, daily: {} };
}

function getCambodiaDateKey(ts = Date.now()) {
  // UTC+7 (Asia/Phnom_Penh)
  const d = new Date(ts + 7 * 60 * 60 * 1000);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function detectDeviceType(userAgent = '') {
  const ua = String(userAgent || '').toLowerCase();
  if (!ua) return 'other';
  if (/android/.test(ua)) return 'android';
  if (/iphone|ipad|ipod|ios/.test(ua)) return 'ios';
  if (/windows|macintosh|mac os x|linux|cros/.test(ua)) return 'desktop';
  return 'other';
}

export function isLikelyBot(userAgent = '') {
  const ua = String(userAgent || '').toLowerCase();
  if (!ua) return false;
  return /bot|crawler|spider|headless|lighthouse|pingdom|uptime|vercel-screenshot|curl|wget/.test(ua);
}

function sanitizeVisitorId(raw) {
  const clean = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 64);
  return clean.length >= 4 ? clean : '';
}

function sanitizeTrackLabel(title, artist) {
  const t = String(title || '').trim().slice(0, 90);
  const a = String(artist || '').trim().slice(0, 60);
  if (t && a) return `${t} — ${a}`;
  return t || a || '';
}

async function ensureAnalyticsBucket(admin) {
  if (bucketEnsured) return;
  const { data: buckets, error } = await admin.storage.listBuckets();
  if (error) throw new Error(error.message);
  const exists = Array.isArray(buckets) && buckets.some((b) => b.id === ANALYTICS_BUCKET);
  if (!exists) {
    const { error: createErr } = await admin.storage.createBucket(ANALYTICS_BUCKET, {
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

async function readStoreRaw() {
  if (isSupabaseConfigured() && canWriteSupabase()) {
    try {
      const admin = getSupabaseAdminClient();
      await ensureAnalyticsBucket(admin);
      const { data, error } = await admin.storage.from(ANALYTICS_BUCKET).download(ANALYTICS_OBJECT);
      if (error || !data) {
        return emptyStore();
      }
      const text = await data.text();
      const parsed = JSON.parse(text);
      return {
        version: 1,
        visitors: parsed && typeof parsed.visitors === 'object' ? parsed.visitors : {},
        daily: parsed && typeof parsed.daily === 'object' ? parsed.daily : {},
      };
    } catch {
      return emptyStore();
    }
  }

  ensureStorageDirs();
  try {
    const raw = await fs.readFile(LOCAL_ANALYTICS_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    return {
      version: 1,
      visitors: parsed && typeof parsed.visitors === 'object' ? parsed.visitors : {},
      daily: parsed && typeof parsed.daily === 'object' ? parsed.daily : {},
    };
  } catch {
    return emptyStore();
  }
}

async function writeStoreRaw(store) {
  const payload = JSON.stringify(store);

  if (isSupabaseConfigured() && canWriteSupabase()) {
    const admin = getSupabaseAdminClient();
    await ensureAnalyticsBucket(admin);
    const { error } = await admin.storage
      .from(ANALYTICS_BUCKET)
      .upload(ANALYTICS_OBJECT, Buffer.from(payload, 'utf8'), {
        upsert: true,
        contentType: 'application/json',
        cacheControl: '0',
      });
    if (error) throw new Error(error.message);
    return;
  }

  ensureStorageDirs();
  await fs.writeFile(LOCAL_ANALYTICS_PATH, payload, 'utf8');
}

function pruneStore(store) {
  const dailyKeys = Object.keys(store.daily).sort();
  if (dailyKeys.length > MAX_DAILY_DAYS) {
    const removeCount = dailyKeys.length - MAX_DAILY_DAYS;
    for (let i = 0; i < removeCount; i += 1) {
      delete store.daily[dailyKeys[i]];
    }
  }

  const entries = Object.entries(store.visitors);
  if (entries.length > MAX_VISITORS) {
    entries.sort((a, b) => (b[1]?.last || 0) - (a[1]?.last || 0));
    store.visitors = Object.fromEntries(entries.slice(0, MAX_VISITORS));
  }
}

export async function recordVisitorPing({
  visitorId,
  event = 'visit',
  userAgent = '',
  trackTitle = '',
  trackArtist = '',
  now = Date.now(),
}) {
  if (isLikelyBot(userAgent)) {
    return { ok: true, ignored: true };
  }

  const id = sanitizeVisitorId(visitorId);
  if (!id) {
    return { ok: false, error: 'Invalid visitorId' };
  }

  const device = detectDeviceType(userAgent);
  const trackLabel = sanitizeTrackLabel(trackTitle, trackArtist);
  const todayKey = getCambodiaDateKey(now);

  return withLock(async () => {
    const store = await readStoreRaw();
    const prev = store.visitors[id];
    const isNewSession =
      !prev || event === 'visit' || now - (prev.last || 0) > 30 * 60 * 1000;

    const updated = {
      d: device !== 'other' ? device : prev?.d || 'other',
      first: prev?.first || now,
      last: now,
      visits: (prev?.visits || 0) + (isNewSession ? 1 : 0),
      plays: (prev?.plays || 0) + (event === 'play' ? 1 : 0),
      lastTrack: trackLabel || prev?.lastTrack || '',
    };
    store.visitors[id] = updated;

    const dayList = Array.isArray(store.daily[todayKey]) ? store.daily[todayKey] : [];
    if (!dayList.includes(id)) {
      dayList.push(id);
      store.daily[todayKey] = dayList;
    }

    pruneStore(store);
    await writeStoreRaw(store);
    return { ok: true };
  });
}

export async function getAnalyticsSummary(tracks = [], now = Date.now()) {
  const store = await readStoreRaw();
  const entries = Object.entries(store.visitors || {});
  const todayKey = getCambodiaDateKey(now);

  let onlineNow = 0;
  let weekUsers = 0;
  const devices = { android: 0, ios: 0, desktop: 0, other: 0 };

  for (const [, info] of entries) {
    const last = Number(info?.last) || 0;
    if (now - last <= ONLINE_WINDOW_MS) onlineNow += 1;
    if (now - last <= SEVEN_DAYS_MS) weekUsers += 1;
    const d = info?.d;
    if (d === 'android' || d === 'ios' || d === 'desktop') {
      devices[d] += 1;
    } else {
      devices.other += 1;
    }
  }

  const todaySet = new Set(Array.isArray(store.daily[todayKey]) ? store.daily[todayKey] : []);
  const todayUsers = todaySet.size;

  const dailyChart = [];
  for (let offset = 6; offset >= 0; offset -= 1) {
    const ts = now - offset * 24 * 60 * 60 * 1000;
    const key = getCambodiaDateKey(ts);
    const arr = Array.isArray(store.daily[key]) ? store.daily[key] : [];
    dailyChart.push({
      date: key,
      label: key.slice(5), // MM-DD
      count: arr.length,
    });
  }

  const recentVisitors = entries
    .map(([id, info]) => ({
      idShort: id.slice(0, 8),
      device: info?.d || 'other',
      lastSeen: Number(info?.last) || 0,
      online: now - (Number(info?.last) || 0) <= ONLINE_WINDOW_MS,
      visits: Number(info?.visits) || 1,
      plays: Number(info?.plays) || 0,
      lastTrack: info?.lastTrack || '',
    }))
    .sort((a, b) => b.lastSeen - a.lastSeen)
    .slice(0, 15);

  const safeTracks = Array.isArray(tracks) ? tracks : [];
  const totalPlays = safeTracks.reduce((sum, tr) => sum + (Number(tr.playCount) || 0), 0);
  const topTracks = [...safeTracks]
    .filter((tr) => (Number(tr.playCount) || 0) > 0)
    .sort((a, b) => (Number(b.playCount) || 0) - (Number(a.playCount) || 0))
    .slice(0, 10)
    .map((tr) => ({
      id: tr.id,
      title: tr.title,
      artist: tr.artist,
      playCount: Number(tr.playCount) || 0,
      coverUrl: tr.coverUrl || `/api/cover/${encodeURIComponent(tr.id)}`,
    }));

  return {
    onlineNow,
    todayUsers,
    weekUsers,
    totalUsers: entries.length,
    devices,
    dailyChart,
    recentVisitors,
    totalPlays,
    topTracks,
    storageMode: isSupabaseConfigured() && canWriteSupabase() ? 'supabase' : 'local',
    updatedAt: new Date(now).toISOString(),
  };
}
