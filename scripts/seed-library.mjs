import fs from 'node:fs/promises';
import path from 'node:path';
import { ROOT_DIR } from '../server/config.js';
import {
  addTrack,
  createPlaylist,
  readLibrary,
  updatePlaylist,
} from '../server/libraryStore.js';
import { convertYouTubeToMp3 } from '../server/youtubeService.js';

const SEED_PATH = path.join(ROOT_DIR, 'seed-playlist.json');

async function seedLibrary() {
  const raw = await fs.readFile(SEED_PATH, 'utf8');
  const seed = JSON.parse(raw);
  const seedTracks = Array.isArray(seed.tracks) ? seed.tracks : [];
  const seedPlaylists = Array.isArray(seed.playlists) ? seed.playlists : [];

  const lib = await readLibrary();
  const existingVideoIds = new Set(lib.tracks.map((t) => t.videoId).filter(Boolean));
  const pending = seedTracks.filter((t) => t.videoId && !existingVideoIds.has(t.videoId));

  let addedCount = 0;
  let failedCount = 0;
  const skippedCount = seedTracks.length - pending.length;

  console.log(
    `Seed tracks: ${seedTracks.length} | Already present: ${skippedCount} | To download: ${pending.length}`
  );

  for (let i = 0; i < pending.length; i += 3) {
    const batch = pending.slice(i, i + 3);
    await Promise.all(
      batch.map(async (item) => {
        try {
          const track = await convertYouTubeToMp3({
            url: item.url || `https://www.youtube.com/watch?v=${item.videoId}`,
            title: item.title,
            artist: item.artist,
            bitrate: item.bitrate || 192,
          });
          await addTrack(track);
          addedCount += 1;
          console.log(`Added: ${track.title}`);
        } catch (err) {
          failedCount += 1;
          console.error(`Failed (${item.title || item.videoId}): ${err.message}`);
        }
      })
    );
  }

  const updatedLib = await readLibrary();
  const trackByVideoId = new Map(
    updatedLib.tracks.filter((t) => t.videoId).map((t) => [t.videoId, t.id])
  );

  for (const plDef of seedPlaylists) {
    if (!plDef?.name) continue;
    let playlist = updatedLib.playlists.find((p) => p.name === plDef.name);
    if (!playlist) {
      playlist = await createPlaylist(plDef.name);
    }

    for (const vid of plDef.videoIds || []) {
      const trackId = trackByVideoId.get(vid);
      if (trackId && !playlist.trackIds.includes(trackId)) {
        playlist = await updatePlaylist(playlist.id, { addTrackId: trackId });
      }
    }
  }

  console.log(`Seed complete -> Added: ${addedCount}, Skipped: ${skippedCount}, Failed: ${failedCount}`);
}

seedLibrary().catch((err) => {
  console.error('Seed failed:', err);
  process.exitCode = 1;
});
