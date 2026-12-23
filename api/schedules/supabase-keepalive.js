import { handleSchedule } from '@vercel/schedules';
import { keepAliveAllSupabasePools } from '../../server/supabaseClient.js';

export const POST = handleSchedule(async (metadata) => {
  const summary = await keepAliveAllSupabasePools({
    force: true,
    timeoutMs: 12000,
  });
  console.log(
    `[supabase-keepalive] run=${metadata.executionId} alive=${summary.alive ?? 0}/${summary.total ?? 0}`
  );
});
