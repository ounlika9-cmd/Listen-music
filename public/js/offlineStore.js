const DB_NAME = 'sorasound-offline-db';
const DB_VERSION = 1;
const STORE_NAME = 'tracks';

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

export async function saveTrackOffline(track) {
  const audioSrc = track.audioUrl || `/api/stream/${encodeURIComponent(track.id)}`;
  const audioRes = await fetch(audioSrc);
  if (!audioRes.ok) {
    throw new Error('Failed to download audio for offline playback');
  }
  const audioBlob = await audioRes.blob();

  let coverBlob = null;
  try {
    const coverSrc = track.coverUrl || `/api/cover/${encodeURIComponent(track.id)}`;
    const coverRes = await fetch(coverSrc);
    if (coverRes.ok) {
      coverBlob = await coverRes.blob();
    }
  } catch {
    coverBlob = null;
  }

  const db = await openDb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put({
      id: track.id,
      audioBlob,
      coverBlob,
      sizeBytes: audioBlob.size + (coverBlob?.size || 0),
      savedAt: Date.now(),
    });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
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
  let totalBytes = 0;
  for (const r of records) {
    ids.add(r.id);
    totalBytes += r.sizeBytes || 0;
  }
  return { ids, totalBytes };
}
