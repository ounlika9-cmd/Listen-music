import fs from 'node:fs/promises';
import path from 'node:path';
import { ROOT_DIR } from '../server/config.js';
import {
  canWriteSupabase,
  getSupabaseAdminClient,
  uploadToSupabaseStorage,
} from '../server/supabaseClient.js';

const LOCAL_STORAGE = path.join(ROOT_DIR, 'storage');
const LOCAL_LIBRARY = path.join(LOCAL_STORAGE, 'library.json');
const LOCAL_AUDIO = path.join(LOCAL_STORAGE, 'audio');
const LOCAL_COVERS = path.join(LOCAL_STORAGE, 'covers');

const MIME_BY_EXT = {
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.flac': 'audio/flac',
  '.aac': 'audio/aac',
  '.webm': 'audio/webm',
  '.opus': 'audio/opus',
};

async function migrate() {
  if (!canWriteSupabase()) {
    console.error('Missing SUPABASE_URL or SUPABASE_SECRET_KEY in .env');
    process.exitCode = 1;
    return;
  }

  const raw = await fs.readFile(LOCAL_LIBRARY, 'utf8');
  const localLib = JSON.parse(raw);
  const tracks = Array.isArray(localLib.tracks) ? localLib.tracks : [];
  const playlists = Array.isArray(localLib.playlists) ? localLib.playlists : [];

  const admin = getSupabaseAdminClient();
  const { data: existingRows, error: listErr } = await admin
    .from('tracks')
    .select('id, audio_path, cover_path');
  if (listErr) throw new Error(listErr.message);

  const existingMap = new Map((existingRows || []).map((r) => [r.id, r]));

  let uploaded = 0;
  let skipped = 0;

  for (const track of tracks) {
    const existing = existingMap.get(track.id);
    if (existing?.audio_path) {
      skipped += 1;
      continue;
    }

    let audioPath = null;
    if (track.fileName) {
      const localAudioPath = path.join(LOCAL_AUDIO, path.basename(track.fileName));
      const ext = path.extname(track.fileName).toLowerCase() || '.mp3';
      const contentType = MIME_BY_EXT[ext] || 'audio/mpeg';
      audioPath = await uploadToSupabaseStorage(
        `audio/${path.basename(track.fileName)}`,
        localAudioPath,
        contentType
      );
    }

    let coverPath = null;
    if (track.coverFile) {
      const localCoverPath = path.join(LOCAL_COVERS, path.basename(track.coverFile));
      const exists = await fs
        .stat(localCoverPath)
        .then((s) => s.isFile())
        .catch(() => false);
      if (exists) {
        coverPath = await uploadToSupabaseStorage(
          `covers/${path.basename(track.coverFile)}`,
          localCoverPath,
          'image/jpeg'
        );
      }
    }

    const { error: upsertErr } = await admin.from('tracks').upsert({
      id: track.id,
      title: track.title,
      artist: track.artist || 'Unknown',
      album: track.album || 'YouTube MP3',
      duration: Math.round(Number(track.duration) || 0),
      bitrate: Math.round(Number(track.bitrate) || 0),
      size_bytes: Number(track.sizeBytes) || 0,
      audio_path: audioPath,
      cover_path: coverPath,
      file_name: track.fileName || null,
      cover_file: track.coverFile || null,
      source_url: track.sourceUrl || null,
      video_id: track.videoId || null,
      favorite: Boolean(track.favorite),
      play_count: Number(track.playCount) || 0,
      created_at: track.createdAt || new Date().toISOString(),
    });
    if (upsertErr) throw new Error(upsertErr.message);

    uploaded += 1;
    console.log(`Uploaded to Supabase: ${track.title}`);
  }

  for (const pl of playlists) {
    const { error: plErr } = await admin.from('playlists').upsert({
      id: pl.id,
      name: pl.name,
      created_at: pl.createdAt || new Date().toISOString(),
    });
    if (plErr) throw new Error(plErr.message);

    const links = (pl.trackIds || []).map((trackId, index) => ({
      playlist_id: pl.id,
      track_id: trackId,
      position: index,
    }));
    if (links.length > 0) {
      const { error: linkErr } = await admin
        .from('playlist_tracks')
        .upsert(links, { onConflict: 'playlist_id,track_id' });
      if (linkErr) throw new Error(linkErr.message);
    }
  }

  console.log(`Migration complete -> Uploaded: ${uploaded}, Skipped: ${skipped}, Playlists: ${playlists.length}`);
}

migrate().catch((err) => {
  console.error('Migration failed:', err);
  process.exitCode = 1;
});
