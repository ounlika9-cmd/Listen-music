import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { AUDIO_DIR, COVERS_DIR, LIBRARY_PATH, ensureStorageDirs } from './config.js';
import {
  getPublicStorageUrl,
  getSupabaseAdminClient,
  getSupabaseReadClient,
  isSupabaseConfigured,
  removeFromSupabaseStorage,
} from './supabaseClient.js';
import { findAutoTargetPlaylistIds } from './autoPlaylistRouter.js';
import {
  attachInstrumentalFields,
  deleteTrackInstrumental,
  readInstrumentalMap,
} from './instrumentalStore.js';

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

function parseReleaseMeta(source = {}) {
  const explicitDate = String(source.releaseDate || source.release_date || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(explicitDate)) {
    return { releaseDate: explicitDate, releaseYear: Number(explicitDate.slice(0, 4)) };
  }
  const explicitYear = Number(source.releaseYear || source.release_year);
  if (Number.isInteger(explicitYear) && explicitYear >= 1950 && explicitYear <= 2099) {
    return { releaseDate: `${explicitYear}-01-01`, releaseYear: explicitYear };
  }
  const album = String(source.album || '').trim();
  const fullDateMatch = album.match(/\b((?:19|20)\d{2}-\d{2}-\d{2})\b/);
  if (fullDateMatch) {
    return { releaseDate: fullDateMatch[1], releaseYear: Number(fullDateMatch[1].slice(0, 4)) };
  }
  const yearOnlyMatch = album.match(/^(?:19|20)\d{2}$/);
  if (yearOnlyMatch) {
    const yr = Number(yearOnlyMatch[0]);
    return { releaseDate: `${yr}-01-01`, releaseYear: yr };
  }
  return { releaseDate: null, releaseYear: null };
}

function mapLocalTrack(track) {
  const { releaseDate, releaseYear } = parseReleaseMeta(track);
  return {
    ...track,
    releaseDate,
    releaseYear,
    lyrics: track.lyrics || null,
    hasInstrumental: Boolean(track.hasInstrumental),
    instrumentalUrl: track.instrumentalUrl || null,
    audioUrl: `/api/stream/${encodeURIComponent(track.id)}`,
    coverUrl: `/api/cover/${encodeURIComponent(track.id)}`,
  };
}

function mapDbTrack(row) {
  const { releaseDate, releaseYear } = parseReleaseMeta(row);
  return {
    id: row.id,
    title: row.title,
    artist: row.artist,
    album: row.album,
    releaseDate,
    releaseYear,
    duration: Number(row.duration) || 0,
    bitrate: Number(row.bitrate) || 0,
    sizeBytes: Number(row.size_bytes) || 0,
    audioPath: row.audio_path || null,
    coverPath: row.cover_path || null,
    fileName: row.file_name || null,
    coverFile: row.cover_file || null,
    sourceUrl: row.source_url || null,
    videoId: row.video_id || null,
    favorite: Boolean(row.favorite),
    playCount: Number(row.play_count) || 0,
    lyrics: row.lyrics || null,
    hasInstrumental: false,
    instrumentalUrl: null,
    createdAt: row.created_at,
    audioUrl: row.audio_path
      ? getPublicStorageUrl(row.audio_path)
      : `/api/stream/${encodeURIComponent(row.id)}`,
    coverUrl: row.cover_path
      ? getPublicStorageUrl(row.cover_path)
      : `/api/cover/${encodeURIComponent(row.id)}`,
  };
}

async function fetchAllRows(buildQuery, pageSize = 1000) {
  const all = [];
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await buildQuery(offset, offset + pageSize - 1);
    if (error) throw new Error(error.message);
    if (!Array.isArray(data) || data.length === 0) break;
    all.push(...data);
    if (data.length < pageSize) break;
  }
  return all;
}

export async function readLibrary() {
  if (isSupabaseConfigured()) {
    const client = getSupabaseReadClient();
    const [trackRows, playlistRows, linkRows, instMap] = await Promise.all([
      fetchAllRows((from, to) =>
        client.from('tracks').select('*').order('created_at', { ascending: false }).range(from, to)
      ),
      fetchAllRows((from, to) =>
        client.from('playlists').select('*').order('created_at', { ascending: true }).range(from, to)
      ),
      fetchAllRows((from, to) =>
        client
          .from('playlist_tracks')
          .select('playlist_id, track_id, position, added_at')
          .order('position', { ascending: true })
          .order('added_at', { ascending: true })
          .range(from, to)
      ),
      readInstrumentalMap().catch(() => ({})),
    ]);

    const trackIdsByPlaylist = new Map();
    for (const link of linkRows) {
      const list = trackIdsByPlaylist.get(link.playlist_id) || [];
      list.push(link.track_id);
      trackIdsByPlaylist.set(link.playlist_id, list);
    }

    return {
      tracks: trackRows.map((row) => attachInstrumentalFields(mapDbTrack(row), instMap)),
      playlists: playlistRows.map((pl) => ({
        id: pl.id,
        name: pl.name,
        trackIds: trackIdsByPlaylist.get(pl.id) || [],
        createdAt: pl.created_at,
      })),
    };
  }

  ensureStorageDirs();
  try {
    const [raw, instMap] = await Promise.all([
      fs.readFile(LIBRARY_PATH, 'utf8'),
      readInstrumentalMap().catch(() => ({})),
    ]);
    const parsed = JSON.parse(raw);
    return {
      tracks: (Array.isArray(parsed.tracks) ? parsed.tracks : []).map((tr) =>
        attachInstrumentalFields(mapLocalTrack(tr), instMap)
      ),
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

async function autoLinkTrackInSupabase(savedTrack) {
  try {
    const admin = getSupabaseAdminClient();
    const { data: playlists, error } = await admin.from('playlists').select('id, name');
    if (error || !playlists?.length) return;
    const targetIds = findAutoTargetPlaylistIds(savedTrack, playlists);
    if (targetIds.length === 0) return;

    for (const plId of targetIds) {
      const { data: exists } = await admin
        .from('playlist_tracks')
        .select('track_id')
        .eq('playlist_id', plId)
        .eq('track_id', savedTrack.id)
        .maybeSingle();
      if (exists) continue;

      const { data: links } = await admin
        .from('playlist_tracks')
        .select('position')
        .eq('playlist_id', plId)
        .order('position', { ascending: false })
        .limit(1);
      const nextPos = (links?.[0]?.position ?? -1) + 1;

      await admin
        .from('playlist_tracks')
        .upsert(
          { playlist_id: plId, track_id: savedTrack.id, position: nextPos },
          { onConflict: 'playlist_id,track_id', ignoreDuplicates: true }
        );
    }
  } catch (err) {
    console.warn('Auto playlist link warning:', err?.message || err);
  }
}

export async function addTrack(track) {
  const parsedRelease = parseReleaseMeta(track);
  const albumValue =
    parsedRelease.releaseDate && (!track.album || /^youtube\s*mp3$/i.test(String(track.album).trim()))
      ? parsedRelease.releaseDate
      : track.album || parsedRelease.releaseDate || 'YouTube MP3';

  if (isSupabaseConfigured()) {
    const admin = getSupabaseAdminClient();
    const row = {
      id: track.id || crypto.randomUUID(),
      title: track.title,
      artist: track.artist || 'Unknown',
      album: albumValue,
      duration: Math.round(Number(track.duration) || 0),
      bitrate: Math.round(Number(track.bitrate) || 0),
      size_bytes: Number(track.sizeBytes) || 0,
      audio_path: track.audioPath || null,
      cover_path: track.coverPath || null,
      file_name: track.fileName || null,
      cover_file: track.coverFile || null,
      source_url: track.sourceUrl || null,
      video_id: track.videoId || null,
      favorite: Boolean(track.favorite),
      play_count: Number(track.playCount) || 0,
      lyrics: typeof track.lyrics === 'string' ? track.lyrics : null,
      created_at: track.createdAt || new Date().toISOString(),
    };

    const { data, error } = await admin.from('tracks').upsert(row).select('*').single();
    if (error) throw new Error(error.message);
    const saved = mapDbTrack(data);
    await autoLinkTrackInSupabase(saved);
    return saved;
  }

  return withLock(async () => {
    const lib = await readLibrary();
    const clean = { ...track, album: albumValue };
    delete clean.audioUrl;
    delete clean.coverUrl;
    lib.tracks = lib.tracks.map(({ audioUrl: _a, coverUrl: _c, ...rest }) => rest);
    lib.tracks.unshift(clean);

    // Auto-link single track ID into matching Khmer New Year & artist playlists (zero duplicate tracks)
    const targetIds = findAutoTargetPlaylistIds(clean, lib.playlists);
    for (const plId of targetIds) {
      const pl = lib.playlists.find((p) => p.id === plId);
      if (pl && !pl.trackIds.includes(clean.id)) {
        pl.trackIds.push(clean.id);
      }
    }

    await writeLibraryRaw(lib);
    return mapLocalTrack(clean);
  });
}

export async function getTrackById(id) {
  if (isSupabaseConfigured()) {
    const client = getSupabaseReadClient();
    const [{ data, error }, instMap] = await Promise.all([
      client.from('tracks').select('*').eq('id', id).maybeSingle(),
      readInstrumentalMap().catch(() => ({})),
    ]);
    if (error) throw new Error(error.message);
    return data ? attachInstrumentalFields(mapDbTrack(data), instMap) : null;
  }

  const lib = await readLibrary();
  return lib.tracks.find((t) => t.id === id) || null;
}

export async function updateTrack(id, patch) {
  if (isSupabaseConfigured()) {
    const admin = getSupabaseAdminClient();
    const { data: current, error: readErr } = await admin
      .from('tracks')
      .select('*')
      .eq('id', id)
      .maybeSingle();
    if (readErr) throw new Error(readErr.message);
    if (!current) return null;

    const updates = {};
    if (typeof patch.title === 'string' && patch.title.trim()) {
      updates.title = patch.title.trim();
    }
    if (typeof patch.artist === 'string' && patch.artist.trim()) {
      updates.artist = patch.artist.trim();
    }
    const patchRelease = parseReleaseMeta(patch);
    if (patchRelease.releaseDate) {
      updates.album = patchRelease.releaseDate;
    } else if (typeof patch.album === 'string' && patch.album.trim()) {
      updates.album = patch.album.trim();
    }
    if (typeof patch.favorite === 'boolean') {
      updates.favorite = patch.favorite;
    }
    if (patch.lyrics !== undefined) {
      updates.lyrics = typeof patch.lyrics === 'string' && patch.lyrics.trim() ? patch.lyrics.trim() : null;
    }
    if (patch.incrementPlayCount) {
      updates.play_count = (Number(current.play_count) || 0) + 1;
    }

    if (Object.keys(updates).length === 0) {
      return mapDbTrack(current);
    }

    const { data, error } = await admin
      .from('tracks')
      .update(updates)
      .eq('id', id)
      .select('*')
      .single();
    if (error) throw new Error(error.message);
    const saved = mapDbTrack(data);
    if (updates.title || updates.artist) {
      await autoLinkTrackInSupabase(saved);
    }
    return saved;
  }

  return withLock(async () => {
    const lib = await readLibrary();
    const tracks = lib.tracks.map(({ audioUrl: _a, coverUrl: _c, ...rest }) => rest);
    const index = tracks.findIndex((t) => t.id === id);
    if (index === -1) return null;

    const current = tracks[index];
    const patchReleaseLocal = parseReleaseMeta(patch);
    const updated = {
      ...current,
      ...(typeof patch.title === 'string' && patch.title.trim() ? { title: patch.title.trim() } : {}),
      ...(typeof patch.artist === 'string' && patch.artist.trim() ? { artist: patch.artist.trim() } : {}),
      ...(patchReleaseLocal.releaseDate
        ? { album: patchReleaseLocal.releaseDate, releaseDate: patchReleaseLocal.releaseDate, releaseYear: patchReleaseLocal.releaseYear }
        : typeof patch.album === 'string' && patch.album.trim()
          ? { album: patch.album.trim() }
          : {}),
      ...(typeof patch.favorite === 'boolean' ? { favorite: patch.favorite } : {}),
      ...(patch.lyrics !== undefined
        ? { lyrics: typeof patch.lyrics === 'string' && patch.lyrics.trim() ? patch.lyrics.trim() : null }
        : {}),
      ...(patch.incrementPlayCount ? { playCount: (current.playCount || 0) + 1 } : {}),
    };

    tracks[index] = updated;
    if (patch.title || patch.artist) {
      const targetIds = findAutoTargetPlaylistIds(updated, lib.playlists);
      for (const plId of targetIds) {
        const pl = lib.playlists.find((p) => p.id === plId);
        if (pl && !pl.trackIds.includes(updated.id)) {
          pl.trackIds.push(updated.id);
        }
      }
    }
    await writeLibraryRaw({ tracks, playlists: lib.playlists });
    return mapLocalTrack(updated);
  });
}

export async function deleteTrack(id) {
  if (isSupabaseConfigured()) {
    const admin = getSupabaseAdminClient();
    const { data: current, error: readErr } = await admin
      .from('tracks')
      .select('id, audio_path, cover_path, file_name, cover_file')
      .eq('id', id)
      .maybeSingle();
    if (readErr) throw new Error(readErr.message);
    if (!current) return false;

    const { error: delErr } = await admin.from('tracks').delete().eq('id', id);
    if (delErr) throw new Error(delErr.message);

    await removeFromSupabaseStorage([current.audio_path, current.cover_path]);
    await deleteTrackInstrumental(id).catch(() => {});
    if (current.file_name) {
      await fs.unlink(path.join(AUDIO_DIR, path.basename(current.file_name))).catch(() => {});
    }
    if (current.cover_file) {
      await fs.unlink(path.join(COVERS_DIR, path.basename(current.cover_file))).catch(() => {});
    }
    return true;
  }

  return withLock(async () => {
    const lib = await readLibrary();
    const tracks = lib.tracks.map(({ audioUrl: _a, coverUrl: _c, ...rest }) => rest);
    const index = tracks.findIndex((t) => t.id === id);
    if (index === -1) return false;

    const [removed] = tracks.splice(index, 1);
    for (const playlist of lib.playlists) {
      playlist.trackIds = playlist.trackIds.filter((tid) => tid !== id);
    }
    await writeLibraryRaw({ tracks, playlists: lib.playlists });

    if (removed.fileName) {
      await fs.unlink(path.join(AUDIO_DIR, path.basename(removed.fileName))).catch(() => {});
    }
    if (removed.coverFile) {
      await fs.unlink(path.join(COVERS_DIR, path.basename(removed.coverFile))).catch(() => {});
    }
    await deleteTrackInstrumental(id).catch(() => {});
    return true;
  });
}

export async function createPlaylist(name, id = crypto.randomUUID()) {
  if (isSupabaseConfigured()) {
    const admin = getSupabaseAdminClient();
    const { data, error } = await admin
      .from('playlists')
      .insert({ id, name: name.trim() })
      .select('*')
      .single();
    if (error) throw new Error(error.message);
    return {
      id: data.id,
      name: data.name,
      trackIds: [],
      createdAt: data.created_at,
    };
  }

  return withLock(async () => {
    const lib = await readLibrary();
    const tracks = lib.tracks.map(({ audioUrl: _a, coverUrl: _c, ...rest }) => rest);
    const playlist = {
      id,
      name: name.trim(),
      trackIds: [],
      createdAt: new Date().toISOString(),
    };
    lib.playlists.push(playlist);
    await writeLibraryRaw({ tracks, playlists: lib.playlists });
    return playlist;
  });
}

export async function updatePlaylist(id, { name, addTrackId, removeTrackId }) {
  if (isSupabaseConfigured()) {
    const admin = getSupabaseAdminClient();
    const { data: existing, error: readErr } = await admin
      .from('playlists')
      .select('*')
      .eq('id', id)
      .maybeSingle();
    if (readErr) throw new Error(readErr.message);
    if (!existing) return null;

    if (typeof name === 'string' && name.trim()) {
      const { error } = await admin.from('playlists').update({ name: name.trim() }).eq('id', id);
      if (error) throw new Error(error.message);
    }

    if (addTrackId) {
      const { data: links } = await admin
        .from('playlist_tracks')
        .select('position')
        .eq('playlist_id', id)
        .order('position', { ascending: false })
        .limit(1);
      const nextPos = (links?.[0]?.position ?? -1) + 1;
      const { error } = await admin
        .from('playlist_tracks')
        .upsert(
          { playlist_id: id, track_id: addTrackId, position: nextPos },
          { onConflict: 'playlist_id,track_id', ignoreDuplicates: true }
        );
      if (error) throw new Error(error.message);
    }

    if (removeTrackId) {
      const { error } = await admin
        .from('playlist_tracks')
        .delete()
        .eq('playlist_id', id)
        .eq('track_id', removeTrackId);
      if (error) throw new Error(error.message);
    }

    const lib = await readLibrary();
    return lib.playlists.find((p) => p.id === id) || null;
  }

  return withLock(async () => {
    const lib = await readLibrary();
    const tracks = lib.tracks.map(({ audioUrl: _a, coverUrl: _c, ...rest }) => rest);
    const playlist = lib.playlists.find((p) => p.id === id);
    if (!playlist) return null;

    if (typeof name === 'string' && name.trim()) {
      playlist.name = name.trim();
    }
    if (addTrackId && tracks.some((t) => t.id === addTrackId)) {
      if (!playlist.trackIds.includes(addTrackId)) {
        playlist.trackIds.push(addTrackId);
      }
    }
    if (removeTrackId) {
      playlist.trackIds = playlist.trackIds.filter((tid) => tid !== removeTrackId);
    }

    await writeLibraryRaw({ tracks, playlists: lib.playlists });
    return playlist;
  });
}

export async function deletePlaylist(id) {
  if (isSupabaseConfigured()) {
    const admin = getSupabaseAdminClient();
    const { data, error } = await admin.from('playlists').delete().eq('id', id).select('id');
    if (error) throw new Error(error.message);
    return Array.isArray(data) && data.length > 0;
  }

  return withLock(async () => {
    const lib = await readLibrary();
    const tracks = lib.tracks.map(({ audioUrl: _a, coverUrl: _c, ...rest }) => rest);
    const before = lib.playlists.length;
    lib.playlists = lib.playlists.filter((p) => p.id !== id);
    if (lib.playlists.length === before) return false;
    await writeLibraryRaw({ tracks, playlists: lib.playlists });
    return true;
  });
}
