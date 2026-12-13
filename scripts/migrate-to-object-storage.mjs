import path from 'node:path';
import { getExternalStorageConfig, getSupabaseConfig } from '../server/config.js';
import {
  isExternalStorageConfigured,
  uploadToExternalStorage,
  verifyExternalStorageConnection,
} from '../server/objectStorage.js';
import {
  canWriteSupabase,
  getPublicStorageUrl,
  getSupabaseAdminClient,
} from '../server/supabaseClient.js';

const MIME_BY_EXT = {
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.flac': 'audio/flac',
  '.aac': 'audio/aac',
  '.webm': 'audio/webm',
  '.opus': 'audio/opus',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
};

function parseArgs(argv) {
  const flags = {
    dryRun: false,
    deleteSupabase: false,
    limit: Infinity,
    concurrency: 3,
  };

  for (const arg of argv) {
    if (arg === '--dry-run') {
      flags.dryRun = true;
    } else if (arg === '--delete-supabase') {
      flags.deleteSupabase = true;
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

function isSupabaseRelativePath(val) {
  return typeof val === 'string' && val.trim() !== '' && !/^https?:\/\//i.test(val.trim());
}

async function fetchAllTracks(admin) {
  const all = [];
  const pageSize = 1000;
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await admin
      .from('tracks')
      .select('id, title, audio_path, cover_path, size_bytes')
      .order('created_at', { ascending: true })
      .range(offset, offset + pageSize - 1);
    if (error) throw new Error(error.message);
    if (!Array.isArray(data) || data.length === 0) break;
    all.push(...data);
    if (data.length < pageSize) break;
  }
  return all;
}

async function downloadFromSupabase(storagePath) {
  const url = getPublicStorageUrl(storagePath);
  if (!url) throw new Error(`Cannot build public URL for ${storagePath}`);
  const res = await fetch(url, { signal: AbortSignal.timeout(120000) });
  if (!res.ok) {
    throw new Error(`Failed to download ${storagePath} from Supabase (HTTP ${res.status})`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  const contentType =
    res.headers.get('content-type') ||
    MIME_BY_EXT[path.extname(storagePath).toLowerCase()] ||
    'application/octet-stream';
  return { buffer: buf, contentType };
}

async function verifyPublicUrl(url, expectedBytes) {
  const res = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(20000) });
  if (!res.ok) {
    throw new Error(`Verification HEAD failed for ${url} (HTTP ${res.status})`);
  }
  const cl = Number(res.headers.get('content-length'));
  if (Number.isFinite(cl) && cl > 0 && expectedBytes > 0 && cl !== expectedBytes) {
    throw new Error(`Size mismatch for ${url}: expected ${expectedBytes}, got ${cl}`);
  }
}

async function migrateSingleTrack({ track, admin, bucket, deleteSupabase }) {
  const updates = {};
  const oldSupabasePaths = [];
  let bytesMoved = 0;

  if (isSupabaseRelativePath(track.audio_path)) {
    const rel = track.audio_path.trim().replace(/^\/+/, '');
    const { buffer, contentType } = await downloadFromSupabase(rel);
    const newAudioUrl = await uploadToExternalStorage(rel, buffer, contentType);
    await verifyPublicUrl(newAudioUrl, buffer.length);
    updates.audio_path = newAudioUrl;
    oldSupabasePaths.push(rel);
    bytesMoved += buffer.length;
  }

  if (isSupabaseRelativePath(track.cover_path)) {
    const rel = track.cover_path.trim().replace(/^\/+/, '');
    try {
      const { buffer, contentType } = await downloadFromSupabase(rel);
      const newCoverUrl = await uploadToExternalStorage(rel, buffer, contentType);
      await verifyPublicUrl(newCoverUrl, buffer.length);
      updates.cover_path = newCoverUrl;
      oldSupabasePaths.push(rel);
      bytesMoved += buffer.length;
    } catch (coverErr) {
      console.warn(`  ⚠️ Cover skipped for "${track.title}": ${coverErr.message}`);
    }
  }

  if (Object.keys(updates).length === 0) {
    return { skipped: true, bytesMoved: 0 };
  }

  const { error: updateErr } = await admin.from('tracks').update(updates).eq('id', track.id);
  if (updateErr) {
    throw new Error(`DB update failed for ${track.id}: ${updateErr.message}`);
  }

  if (deleteSupabase && oldSupabasePaths.length > 0) {
    const { error: rmErr } = await admin.storage.from(bucket).remove(oldSupabasePaths);
    if (rmErr) {
      console.warn(`  ⚠️ Could not remove old Supabase files for "${track.title}": ${rmErr.message}`);
    }
  }

  return { skipped: false, bytesMoved, cleaned: deleteSupabase ? oldSupabasePaths.length : 0 };
}

async function main() {
  const flags = parseArgs(process.argv.slice(2));

  if (!canWriteSupabase()) {
    console.error('❌ SUPABASE_URL and SUPABASE_SECRET_KEY are required in .env');
    process.exitCode = 1;
    return;
  }
  if (!isExternalStorageConfigured()) {
    console.error('❌ External Object Storage (R2/B2) is not configured in .env.');
    console.error('Run `npm run storage:test` after setting OBJECT_STORAGE_* variables.');
    process.exitCode = 1;
    return;
  }

  const extCfg = getExternalStorageConfig();
  const { bucket } = getSupabaseConfig();
  const admin = getSupabaseAdminClient();

  console.log(`Target Storage : ${extCfg.providerLabel} (${extCfg.bucket} · ${extCfg.capacityGb} GB)`);
  console.log(`Mode           : ${flags.dryRun ? 'DRY RUN (no changes)' : flags.deleteSupabase ? 'MIGRATE + FREE SUPABASE SPACE' : 'MIGRATE (keep Supabase backup)'}`);

  if (!flags.dryRun) {
    console.log('Verifying target bucket connection...');
    const check = await verifyExternalStorageConnection();
    if (!check.ok) {
      console.error(`❌ Target bucket verification failed: ${check.error}`);
      process.exitCode = 1;
      return;
    }
    console.log('✅ Target bucket verified.\n');
  }

  const allTracks = await fetchAllTracks(admin);
  const candidates = allTracks.filter(
    (tr) => isSupabaseRelativePath(tr.audio_path) || isSupabaseRelativePath(tr.cover_path)
  );
  const alreadyExternal = allTracks.length - candidates.length;
  const toProcess = candidates.slice(0, flags.limit);
  const estBytes = toProcess.reduce((sum, tr) => sum + (Number(tr.size_bytes) || 0), 0);

  console.log(`Total tracks in library : ${allTracks.length}`);
  console.log(`Already on R2/B2        : ${alreadyExternal}`);
  console.log(`Waiting in Supabase     : ${candidates.length}`);
  console.log(
    `Selected to migrate     : ${toProcess.length} (~${(estBytes / (1024 * 1024)).toFixed(1)} MB)\n`
  );

  if (toProcess.length === 0) {
    console.log('✅ All tracks are already on External Object Storage!');
    return;
  }

  if (flags.dryRun) {
    console.log('Dry run complete. Run without --dry-run to migrate:');
    console.log('  npm run migrate:storage -- --delete-supabase');
    return;
  }

  let cursor = 0;
  let migrated = 0;
  let failed = 0;
  let totalBytes = 0;

  const worker = async () => {
    while (cursor < toProcess.length) {
      const idx = cursor;
      cursor += 1;
      const track = toProcess[idx];
      const prefix = `[${idx + 1}/${toProcess.length}]`;
      try {
        const res = await migrateSingleTrack({
          track,
          admin,
          bucket,
          deleteSupabase: flags.deleteSupabase,
        });
        if (!res.skipped) {
          migrated += 1;
          totalBytes += res.bytesMoved;
          const mb = (res.bytesMoved / (1024 * 1024)).toFixed(2);
          console.log(`${prefix} ✅ ${track.title} (${mb} MB)${res.cleaned ? ' [freed Supabase]' : ''}`);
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

  console.log('\n--- Migration Summary ---');
  console.log(`Migrated : ${migrated} tracks (${(totalBytes / (1024 * 1024)).toFixed(2)} MB)`);
  console.log(`Failed   : ${failed}`);
  if (!flags.deleteSupabase && migrated > 0) {
    console.log('Note: Old copies remain in Supabase Storage as backup.');
  }
  if (failed > 0) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('❌ Migration failed:', err?.message || err);
  process.exitCode = 1;
});
