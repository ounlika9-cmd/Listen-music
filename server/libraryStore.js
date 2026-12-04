import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { AUDIO_DIR, COVERS_DIR, LIBRARY_PATH, ensureStorageDirs } from './config.js';

const DEFAULT_LIBRARY = {
  tracks: [],
  playlists: [],
};

let writeQueue = Promise.resolve();

async function withLock(fn) {
  const next = writeQueue.then(fn, fn);
  writeQueue = next.catch(() => {});
  return next;
}

export async function readLibrary() {
  ensureStorageDirs();
  try {
    const raw = await fs.readFile(LIBRARY_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    return {
      tracks: Array.isArray(parsed.tracks) ? parsed.tracks : [],
      playlists: Array.isArray(parsed.playlists) ? parsed.playlists : [],
    };
  } catch (err) {
    if (err.code === 'ENOENT') {
      await writeLibraryRaw(DEFAULT_LIBRARY);
      return structuredClone(DEFAULT_LIBRARY);
    }
    throw err;
  }
}

async function writeLibraryRaw(data) {
  ensureStorageDirs();
  const tmpPath = `${LIBRARY_PATH}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  await fs.writeFile(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  await fs.rename(tmpPath, LIBRARY_PATH);
}

export async function addTrack(track) {
  return withLock(async () => {
    const lib = await readLibrary();
    lib.tracks.unshift(track);
    await writeLibraryRaw(lib);
    return track;
  });
}

export async function getTrackById(id) {
  const lib = await readLibrary();
  return lib.tracks.find((t) => t.id === id) || null;
}

export async function updateTrack(id, patch) {
  return withLock(async () => {
    const lib = await readLibrary();
    const index = lib.tracks.findIndex((t) => t.id === id);
    if (index === -1) return null;

    const current = lib.tracks[index];
    const updated = {
      ...current,
      ...(typeof patch.title === 'string' && patch.title.trim() ? { title: patch.title.trim() } : {}),
      ...(typeof patch.artist === 'string' && patch.artist.trim() ? { artist: patch.artist.trim() } : {}),
      ...(typeof patch.favorite === 'boolean' ? { favorite: patch.favorite } : {}),
      ...(patch.incrementPlayCount ? { playCount: (current.playCount || 0) + 1 } : {}),
    };

    lib.tracks[index] = updated;
    await writeLibraryRaw(lib);
    return updated;
  });
}

export async function deleteTrack(id) {
  return withLock(async () => {
    const lib = await readLibrary();
    const index = lib.tracks.findIndex((t) => t.id === id);
    if (index === -1) return false;

    const [removed] = lib.tracks.splice(index, 1);
    for (const playlist of lib.playlists) {
      playlist.trackIds = playlist.trackIds.filter((tid) => tid !== id);
    }
    await writeLibraryRaw(lib);

    if (removed.fileName) {
      await fs.unlink(path.join(AUDIO_DIR, path.basename(removed.fileName))).catch(() => {});
    }
    if (removed.coverFile) {
      await fs.unlink(path.join(COVERS_DIR, path.basename(removed.coverFile))).catch(() => {});
    }
    return true;
  });
}

export async function createPlaylist(name) {
  return withLock(async () => {
    const lib = await readLibrary();
    const playlist = {
      id: crypto.randomUUID(),
      name: name.trim(),
      trackIds: [],
      createdAt: new Date().toISOString(),
    };
    lib.playlists.push(playlist);
    await writeLibraryRaw(lib);
    return playlist;
  });
}

export async function updatePlaylist(id, { name, addTrackId, removeTrackId }) {
  return withLock(async () => {
    const lib = await readLibrary();
    const playlist = lib.playlists.find((p) => p.id === id);
    if (!playlist) return null;

    if (typeof name === 'string' && name.trim()) {
      playlist.name = name.trim();
    }
    if (addTrackId && lib.tracks.some((t) => t.id === addTrackId)) {
      if (!playlist.trackIds.includes(addTrackId)) {
        playlist.trackIds.push(addTrackId);
      }
    }
    if (removeTrackId) {
      playlist.trackIds = playlist.trackIds.filter((tid) => tid !== removeTrackId);
    }

    await writeLibraryRaw(lib);
    return playlist;
  });
}

export async function deletePlaylist(id) {
  return withLock(async () => {
    const lib = await readLibrary();
    const before = lib.playlists.length;
    lib.playlists = lib.playlists.filter((p) => p.id !== id);
    if (lib.playlists.length === before) return false;
    await writeLibraryRaw(lib);
    return true;
  });
}
