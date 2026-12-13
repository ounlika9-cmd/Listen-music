import { readLibrary, updateTrack } from '../server/libraryStore.js';
import { generateLyricsWithAi, isAiLyricsConfigured } from '../server/lyricsService.js';

function parseArgs(argv) {
  const flags = {
    playlist: '',
    limit: Infinity,
    force: false,
    delayMs: 4500,
    dryRun: false,
  };

  for (const arg of argv) {
    if (arg === '--dry-run') {
      flags.dryRun = true;
    } else if (arg === '--force') {
      flags.force = true;
    } else if (arg.startsWith('--playlist=')) {
      flags.playlist = arg.slice('--playlist='.length).trim();
    } else if (arg.startsWith('--limit=')) {
      const n = Number(arg.slice('--limit='.length));
      if (Number.isFinite(n) && n > 0) flags.limit = Math.floor(n);
    } else if (arg.startsWith('--delay=')) {
      const ms = Number(arg.slice('--delay='.length));
      if (Number.isFinite(ms) && ms >= 0) flags.delayMs = Math.floor(ms);
    }
  }
  return flags;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main() {
  const flags = parseArgs(process.argv.slice(2));
  if (!isAiLyricsConfigured()) {
    console.error('❌ GEMINI_API_KEY is missing in .env');
    console.error('Get a free key at https://aistudio.google.com/apikey and add GEMINI_API_KEY=... to .env');
    process.exitCode = 1;
    return;
  }

  const lib = await readLibrary();
  let tracks = lib.tracks;

  if (flags.playlist) {
    const pl = lib.playlists.find(
      (p) => p.name.toLowerCase() === flags.playlist.toLowerCase() || p.name.includes(flags.playlist)
    );
    if (!pl) {
      console.error(`❌ Playlist "${flags.playlist}" not found.`);
      process.exitCode = 1;
      return;
    }
    const idSet = new Set(pl.trackIds);
    tracks = tracks.filter((t) => idSet.has(t.id));
    console.log(`Playlist filter: "${pl.name}" (${tracks.length} tracks)`);
  }

  const pending = tracks
    .filter((t) => {
      if (flags.force) return true;
      return !t.lyrics || !/\[\d{1,2}:\d{2}/.test(t.lyrics);
    })
    .slice(0, flags.limit);

  console.log(`Tracks needing AI synced lyrics: ${pending.length}`);
  if (flags.dryRun || pending.length === 0) {
    return;
  }

  let ok = 0;
  let failed = 0;

  for (let i = 0; i < pending.length; i += 1) {
    const track = pending[i];
    const tag = `[${i + 1}/${pending.length}]`;
    try {
      const { lyrics, model } = await generateLyricsWithAi(track, {
        existingLyrics: track.lyrics || '',
      });
      await updateTrack(track.id, { lyrics });
      ok += 1;
      const lineCount = lyrics.split('\n').length;
      console.log(`${tag} ✅ ${track.title} (${lineCount} lines · ${model})`);
    } catch (err) {
      failed += 1;
      console.error(`${tag} ❌ ${track.title}: ${err?.message || err}`);
    }

    if (i < pending.length - 1 && flags.delayMs > 0) {
      await sleep(flags.delayMs);
    }
  }

  console.log(`\nDone -> Generated: ${ok}, Failed: ${failed}`);
  if (failed > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error('❌ Batch AI lyrics failed:', err?.message || err);
  process.exitCode = 1;
});
