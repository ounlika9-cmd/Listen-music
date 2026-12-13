import { getExternalStorageConfig } from '../server/config.js';
import { verifyExternalStorageConnection } from '../server/objectStorage.js';

async function main() {
  const cfg = getExternalStorageConfig();
  if (!cfg.configured) {
    console.error('❌ External Object Storage (R2/B2) is not configured in .env yet.');
    console.error('Please set these variables in .env:');
    console.error('  OBJECT_STORAGE_ENDPOINT');
    console.error('  OBJECT_STORAGE_BUCKET');
    console.error('  OBJECT_STORAGE_REGION');
    console.error('  OBJECT_STORAGE_ACCESS_KEY_ID');
    console.error('  OBJECT_STORAGE_SECRET_ACCESS_KEY');
    console.error('  OBJECT_STORAGE_PUBLIC_URL');
    process.exitCode = 1;
    return;
  }

  console.log(`Testing ${cfg.providerLabel} connection...`);
  console.log(`  Endpoint : ${cfg.endpoint}`);
  console.log(`  Bucket   : ${cfg.bucket}`);
  console.log(`  Region   : ${cfg.region}`);
  console.log(`  PublicURL: ${cfg.publicUrl}`);
  console.log(`  Capacity : ${cfg.capacityGb} GB`);

  const result = await verifyExternalStorageConnection();
  if (!result.ok) {
    console.error(`❌ Storage test FAILED: ${result.error}`);
    process.exitCode = 1;
    return;
  }

  console.log('✅ Upload (S3 PUT): OK');
  console.log('✅ Public Read (HTTP GET): OK');
  console.log('✅ Cleanup (S3 DELETE): OK');
  if (result.corsOk) {
    console.log('✅ CORS Header (Access-Control-Allow-Origin): OK (Offline & Karaoke direct play ready)');
  } else {
    console.log(
      '⚠️  CORS Header not detected on public URL. Playback & Offline Save still work via server proxy, ' +
        'but enabling CORS (Allow Origin: *, Methods: GET, HEAD) in your bucket makes Offline & Karaoke faster.'
    );
  }
  console.log(`\n🎉 ${result.provider} (${result.capacityGb} GB) is ready! You can now run:`);
  console.log('   npm run migrate:storage -- --dry-run');
  console.log('   npm run migrate:storage -- --delete-supabase');
}

main().catch((err) => {
  console.error('❌ Unexpected error:', err?.message || err);
  process.exitCode = 1;
});
