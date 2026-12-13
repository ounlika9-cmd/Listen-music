const DB_NAME = 'sorasound-offline-db';
const DB_VERSION = 1;
const STORE_NAME = 'tracks';
const CACHE_KEY = 'sorasound_cached_library_v1';

const offlineCoverUrlCache = new Map();

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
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
  if (!audioBlob) {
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

  const db = await openDb();
  await new Promise((resolve, reject) => {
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
  });
  db.close();

  if (coverBlob) {
    const prev = offlineCoverUrlCache.get(track.id);
    if (prev) URL.revokeObjectURL(prev);
    offlineCoverUrlCache.set(track.id, URL.createObjectURL(coverBlob));
  }
}

export async function getOfflineTrack(id) {
  const db = await openDb();
  const record = await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).get(id);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
  db.close();
  return record;
}

export async function deleteOfflineTrack(id) {
  const prev = offlineCoverUrlCache.get(id);
  if (prev) {
    URL.revokeObjectURL(prev);
    offlineCoverUrlCache.delete(id);
  }

  const db = await openDb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

export async function getOfflineSummary() {
  const db = await openDb();
  const records = await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
  db.close();

  const ids = new Set();
  const tracksMeta = [];
  let totalBytes = 0;

  for (const r of records) {
    ids.add(r.id);
    totalBytes += r.sizeBytes || 0;
    if (r.trackMeta) tracksMeta.push(r.trackMeta);
    if (r.coverBlob && !offlineCoverUrlCache.has(r.id)) {
      offlineCoverUrlCache.set(r.id, URL.createObjectURL(r.coverBlob));
    }
  }
  return { ids, totalBytes, tracksMeta };
}
