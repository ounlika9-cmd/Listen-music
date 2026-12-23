const DB_NAME = 'sorasound-offline-db';
const DB_VERSION = 1;
const STORE_NAME = 'tracks';
const CACHE_KEY = 'sorasound_cached_library_v1';
const OFFLINE_META_KEY = 'sorasound_offline_meta_v1';

const offlineCoverUrlCache = new Map();
let sharedDbPromise = null;

function openDbFresh() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onclose = () => {
        sharedDbPromise = null;
      };
      db.onversionchange = () => {
        try {
          db.close();
        } catch {
          // Ignore close error
        }
        sharedDbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      sharedDbPromise = null;
      reject(req.error);
    };
  });
}

function getDb() {
  if (!sharedDbPromise) {
    sharedDbPromise = openDbFresh().catch((err) => {
      sharedDbPromise = null;
      throw err;
    });
  }
  return sharedDbPromise;
}

/**
 * Runs an IndexedDB operation against the persistent connection and automatically
 * reconnects once if mobile WebKit/Chrome closed the connection while backgrounded.
 */
async function withDb(operation) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const db = await getDb();
      return await operation(db);
    } catch (err) {
      sharedDbPromise = null;
      if (attempt === 1) throw err;
    }
  }
  return null;
}

export async function requestPersistentStorage() {
  try {
    if (navigator.storage?.persist) {
      await navigator.storage.persist();
    }
  } catch {
    // Ignore unsupported storage persist prompts
  }
}

export function saveLibraryCache(tracks, playlists) {
  try {
    localStorage.setItem(
      CACHE_KEY,
      JSON.stringify({
        tracks: Array.isArray(tracks) ? tracks : [],
        playlists: Array.isArray(playlists) ? playlists : [],
        updatedAt: Date.now(),
      })
    );
  } catch {
    // Ignore localStorage quota errors
  }
}

export function loadLibraryCache() {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return { tracks: [], playlists: [] };
    const parsed = JSON.parse(raw);
    return {
      tracks: Array.isArray(parsed.tracks) ? parsed.tracks : [],
      playlists: Array.isArray(parsed.playlists) ? parsed.playlists : [],
    };
  } catch {
    return { tracks: [], playlists: [] };
  }
}

function loadOfflineMetaOverrides() {
  try {
    const raw = localStorage.getItem(OFFLINE_META_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function saveOfflineMetaOverrides(map) {
  try {
    localStorage.setItem(OFFLINE_META_KEY, JSON.stringify(map || {}));
  } catch {
    // Ignore localStorage quota errors
  }
}

/**
 * Updates cached offline metadata (such as lyrics, title, artist, favorite) WITHOUT
 * re-downloading audio or calling IndexedDB `put()` on the `tracks` store.
 * Overwriting an IndexedDB record whose `audioBlob` is actively playing via a `blob:` URL
 * can unlink/invalidate the underlying blob file in Safari/WebKit and silence playback.
 */
export function updateOfflineTrackMeta(track) {
  if (!track?.id) return;
  const overrides = loadOfflineMetaOverrides();
  overrides[track.id] = {
    ...(overrides[track.id] || {}),
    id: track.id,
    title: track.title,
    artist: track.artist,
    album: track.album,
    duration: track.duration,
    bitrate: track.bitrate,
    sizeBytes: track.sizeBytes,
    favorite: Boolean(track.favorite),
    lyrics: track.lyrics || null,
    createdAt: track.createdAt,
  };
  saveOfflineMetaOverrides(overrides);
}

export function getCachedOfflineCoverUrl(id) {
  return offlineCoverUrlCache.get(id) || null;
}

async function fetchBlobWithFallback(primaryUrl, fallbackUrl) {
  if (primaryUrl) {
    try {
      const res = await fetch(primaryUrl);
      if (res.ok) {
        return await res.blob();
      }
    } catch {
      // Fall back to same-origin proxy when cross-origin bucket lacks CORS headers
    }
  }
  if (fallbackUrl && fallbackUrl !== primaryUrl) {
    const fallbackRes = await fetch(fallbackUrl);
    if (fallbackRes.ok) {
      return await fallbackRes.blob();
    }
  }
  return null;
}

export async function saveTrackOffline(track) {
  const proxyAudioUrl = `/api/stream/${encodeURIComponent(track.id)}?proxy=1`;
  const audioSrc = track.audioUrl || proxyAudioUrl;
  const audioBlob = await fetchBlobWithFallback(audioSrc, proxyAudioUrl);
  if (!audioBlob || audioBlob.size === 0) {
    throw new Error('Failed to download audio for offline playback');
  }

  let coverBlob = null;
  try {
    const proxyCoverUrl = `/api/cover/${encodeURIComponent(track.id)}?proxy=1`;
    const coverSrc = track.coverUrl || proxyCoverUrl;
    coverBlob = await fetchBlobWithFallback(coverSrc, proxyCoverUrl);
  } catch {
    coverBlob = null;
  }

  await withDb(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).put({
          id: track.id,
          trackMeta: {
            id: track.id,
            title: track.title,
            artist: track.artist,
            album: track.album,
            duration: track.duration,
            bitrate: track.bitrate,
            sizeBytes: track.sizeBytes,
            favorite: Boolean(track.favorite),
            lyrics: track.lyrics || null,
            createdAt: track.createdAt,
          },
          audioBlob,
          coverBlob,
          sizeBytes: audioBlob.size + (coverBlob?.size || 0),
          savedAt: Date.now(),
        });
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('IndexedDB write aborted'));
      })
  );

  if (coverBlob) {
    const prev = offlineCoverUrlCache.get(track.id);
    if (prev) URL.revokeObjectURL(prev);
    offlineCoverUrlCache.set(track.id, URL.createObjectURL(coverBlob));
  }
}

export async function getOfflineTrack(id) {
  if (!id) return null;
  const record = await withDb(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const req = tx.objectStore(STORE_NAME).get(id);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error);
        tx.onabort = () => reject(tx.error || new Error('IndexedDB read aborted'));
      })
  );
  if (!record || !record.audioBlob || record.audioBlob.size === 0) {
    return null;
  }
  return record;
}

export async function deleteOfflineTrack(id) {
  const prev = offlineCoverUrlCache.get(id);
  if (prev) {
    URL.revokeObjectURL(prev);
    offlineCoverUrlCache.delete(id);
  }

  const overrides = loadOfflineMetaOverrides();
  if (overrides[id]) {
    delete overrides[id];
    saveOfflineMetaOverrides(overrides);
  }

  await withDb(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).delete(id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('IndexedDB delete aborted'));
      })
  );
}

/**
 * Streams through IndexedDB using a cursor (1 record at a time) instead of `getAll()`
 * so large offline libraries (hundreds of MB of MP3 blobs) never spike mobile RAM.
 */
export async function getOfflineSummary() {
  const ids = new Set();
  const tracksMeta = [];
  const metaOverrides = loadOfflineMetaOverrides();
  let totalBytes = 0;

  await withDb(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const req = tx.objectStore(STORE_NAME).openCursor();
        req.onsuccess = () => {
          const cursor = req.result;
          if (!cursor) {
            resolve();
            return;
          }
          const r = cursor.value;
          if (r && r.id && r.audioBlob && r.audioBlob.size > 0) {
            ids.add(r.id);
            totalBytes += r.sizeBytes || r.audioBlob.size || 0;
            if (r.trackMeta) {
              const override = metaOverrides[r.id];
              tracksMeta.push(override ? { ...r.trackMeta, ...override } : r.trackMeta);
            }
            if (r.coverBlob && !offlineCoverUrlCache.has(r.id)) {
              offlineCoverUrlCache.set(r.id, URL.createObjectURL(r.coverBlob));
            }
          }
          cursor.continue();
        };
        req.onerror = () => reject(req.error);
        tx.onabort = () => reject(tx.error || new Error('IndexedDB cursor aborted'));
      })
  );

  return { ids, totalBytes, tracksMeta };
}
