import fs from 'node:fs/promises';
import path from 'node:path';
import { TEMP_DIR, ensureStorageDirs } from '../server/config.js';
import {
  canWriteSupabase,
  getPublicStorageUrl,
  getSupabaseAdminClient,
  removeFromSupabaseStorage,
  uploadToSupabaseStorage,
} from '../server/supabaseClient.js';
import { probeAudioDuration, transcodeToM4aAac } from '../server/youtubeService.js';

function parseArgs(argv) {
  const flags = {
    dryRun: false,
    bitrate: 64,
    limit: Infinity,
    concurrency: 4,
  };

  for (const arg of argv) {
    if (arg === '--dry-run') {
      flags.dryRun = true;
    } else if (arg.startsWith('--bitrate=')) {
      const br = Number(arg.slice('--bitrate='.length));
      if ([48, 56, 64, 96].includes(br)) flags.bitrate = br;
    } else if (arg.startsWith('--limit=')) {
      const n = Number(arg.slice('--limit='.length));
      if (Number.isFinite(n) && n > 0) flags.limit = Math.floor(n);
    } else if (arg.startsWith('--concurrency=')) {
      const n = Number(arg.slice('--concurrency='.length));
      if (Number.isFinite(n) && n >= 1) flags.concurrency = Math.min(8, Math.floor(n));
    }
  }
  return flags;
}

async function fetchAllTracks(admin) {
  const all = [];
  const pageSize = 1000;
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await admin
      .from('tracks')
      .select('id, title, artist, audio_path, size_bytes, bitrate')
      .order('created_at', { ascending: true })
      .range(offset, offset + pageSize - 1);
    if (error) throw new Error(error.message);
    if (!Array.isArray(data) || data.length === 0) break;
    all.push(...data);
    if (data.length < pageSize) break;
  }
  return all;
}

function needsCompression(track, targetBitrate) {
  if (!track.audio_path) return false;
  const cleanUrl = track.audio_path.split('?')[0].toLowerCase();
  const isM4a = cleanUrl.endsWith('.m4a');
  const currentBitrate = Number(track.bitrate) || 0;
  if (isM4a && currentBitrate > 0 && currentBitrate <= targetBitrate) {
    return false;
  }
  return true;
}

async function verifyUploadedUrl(url, expectedBytes) {
  const res = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(20000) });
  if (!res.ok) {
    throw new Error(`HEAD verification failed (HTTP ${res.status})`);
  }
  const cl = Number(res.headers.get('content-length'));
  if (Number.isFinite(cl) && cl > 0 && expectedBytes > 0 && cl !== expectedBytes) {
    throw new Error(`Byte size mismatch: expected ${expectedBytes}, got ${cl}`);
  }
}

async function compressSingleTrack({ track, admin, targetBitrate }) {
  const sourceUrl = getPublicStorageUrl(track.audio_path);
  if (!sourceUrl) {
    throw new Error('Missing audio URL');
  }

  const sourceExt = path.extname(track.audio_path.split('?')[0]).toLowerCase() || '.mp3';
  const inPath = path.join(TEMP_DIR, `cmp_${track.id}.in${sourceExt}`);
  const outPath = path.join(TEMP_DIR, `cmp_${track.id}.out.m4a`);

  try {
    const res = await fetch(sourceUrl, { signal: AbortSignal.timeout(120000) });
    if (!res.ok) {
      throw new Error(`Download failed (HTTP ${res.status})`);
    }
    const origBuf = Buffer.from(await res.arrayBuffer());
    const origSize = origBuf.length;
    await fs.writeFile(inPath, origBuf);

    await transcodeToM4aAac(inPath, outPath, {
      bitrate: targetBitrate,
      title: String(track.title || '').slice(0, 180),
      artist: String(track.artist || '').slice(0, 180),
    });

    const outStat = await fs.stat(outPath);
    if (!outStat.isFile() || outStat.size < 4096) {
      throw new Error('Compressed M4A file is invalid or too small');
    }
    const dur = await probeAudioDuration(outPath);
    if (dur <= 0) {
      throw new Error('FFprobe could not read compressed M4A duration');
    }

    if (outStat.size >= origSize) {
      return { skipped: true, origSize, newSize: origSize, reason: 'already optimal size' };
    }

    const storageKey = `audio/${track.id}.m4a`;
    const newAudioPath = await uploadToSupabaseStorage(storageKey, outPath, 'audio/mp4');
    const newPublicUrl = getPublicStorageUrl(newAudioPath);
    await verifyUploadedUrl(newPublicUrl, outStat.size);

    const { error: updateErr } = await admin
      .from('tracks')
      .update({
        audio_path: newAudioPath,
        size_bytes: outStat.size,
        bitrate: targetBitrate,
      })
      .eq('id', track.id);

    if (updateErr) {
      throw new Error(`DB update failed: ${updateErr.message}`);
    }

    // Delete old audio file only if the storage path changed
    if (track.audio_path && track.audio_path !== newAudioPath) {
      await removeFromSupabaseStorage([track.audio_path]).catch(() => {});
    }

    return { skipped: false, origSize, newSize: outStat.size };
  } finally {
    await fs.unlink(inPath).catch(() => {});
    await fs.unlink(outPath).catch(() => {});
  }
}

async function main() {
  const flags = parseArgs(process.argv.slice(2));
  ensureStorageDirs();

  if (!canWriteSupabase()) {
    console.error('❌ SUPABASE_URL and SUPABASE_SECRET_KEY are required in .env');
    process.exitCode = 1;
    return;
  }

  const admin = getSupabaseAdminClient();
  const allTracks = await fetchAllTracks(admin);
  const candidates = allTracks.filter((tr) => needsCompression(tr, flags.bitrate));
  const toProcess = candidates.slice(0, flags.limit);
  const totalBefore = toProcess.reduce((sum, tr) => sum + (Number(tr.size_bytes) || 0), 0);

  console.log(`Target format  : M4A (AAC-LC) @ ${flags.bitrate} kbps (+faststart)`);
  console.log(`Total tracks   : ${allTracks.length}`);
  console.log(`Already M4A    : ${allTracks.length - candidates.length}`);
  console.log(
    `To compress    : ${toProcess.length} (~${(totalBefore / 1048576).toFixed(1)} MB) [concurrency=${flags.concurrency}]`
  );

  if (toProcess.length === 0) {
    console.log('✅ All tracks are already compressed to M4A!');
    return;
  }

  if (flags.dryRun) {
    console.log('Dry run complete. Run without --dry-run to start compression.');
    return;
  }

  let cursor = 0;
  let compressed = 0;
  let skipped = 0;
  let failed = 0;
  let bytesBefore = 0;
  let bytesAfter = 0;

  const worker = async () => {
    while (cursor < toProcess.length) {
      const idx = cursor;
      cursor += 1;
      const track = toProcess[idx];
      const prefix = `[${idx + 1}/${toProcess.length}]`;
      try {
        const res = await compressSingleTrack({
          track,
          admin,
          targetBitrate: flags.bitrate,
        });
        bytesBefore += res.origSize;
        bytesAfter += res.newSize;
        if (res.skipped) {
          skipped += 1;
          console.log(`${prefix} ⏭️ ${track.title} (${res.reason})`);
        } else {
          compressed += 1;
          const oldMb = (res.origSize / 1048576).toFixed(2);
          const newMb = (res.newSize / 1048576).toFixed(2);
          const pct = ((1 - res.newSize / res.origSize) * 100).toFixed(0);
          console.log(`${prefix} ✅ ${track.title}: ${oldMb} MB → ${newMb} MB (-${pct}%)`);
        }
      } catch (err) {
        failed += 1;
        console.error(`${prefix} ❌ ${track.title}: ${err?.message || err}`);
      }
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(flags.concurrency, toProcess.length) }, () => worker())
  );

  const savedMb = ((bytesBefore - bytesAfter) / 1048576).toFixed(2);
  console.log('\n--- Compression Summary ---');
  console.log(`Compressed : ${compressed} tracks`);
  console.log(`Skipped    : ${skipped}`);
  console.log(`Failed     : ${failed}`);
  console.log(
    `Size       : ${(bytesBefore / 1048576).toFixed(2)} MB → ${(bytesAfter / 1048576).toFixed(2)} MB (Saved ${savedMb} MB)`
  );
  if (failed > 0) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('❌ Compression failed:', err?.message || err);
  process.exitCode = 1;
});
