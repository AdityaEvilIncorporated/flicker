/**
 * The server on this computer with an empty throwaway database, for the preview sites. Everything
 * in it is gone when it stops, so use made-up data only.
 *   pnpm --filter @flicker/api exec tsx ../../scripts/release/preview-api.mjs
 * Needs FLICKER_ALLOWED_ORIGINS, BREVO_API_KEY, BREVO_SENDER_EMAIL and BREVO_SENDER_NAME. The
 * first address in FLICKER_ALLOWED_ORIGINS is the one people sign in on.
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dataMigrationDirs, migrate, MIGRATIONS } from '../../packages/db/src/migrate.ts';
import { setup } from '../../packages/db/src/setup.ts';
import { startCluster } from '../../packages/db/src/testing/cluster.ts';
import { assemble } from './pack.mjs';

const origins = process.env.FLICKER_ALLOWED_ORIGINS;
if (!origins) throw new Error('FLICKER_ALLOWED_ORIGINS is not set');

const out = fileURLToPath(new URL('../../tmp/release/preview', import.meta.url));
await assemble(out);
const db = await startCluster();
let server;
const stop = async () => {
  server?.kill('SIGTERM');
  await db.stop();
};
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => void stop());

try {
  await setup(db.url('provider', 'postgres'));
  await migrate(db.url('flicker_owner', 'control'), MIGRATIONS.control);
  await migrate(db.url('flicker_owner', 'data'), dataMigrationDirs(out));
  // The same bundle and the same strict settings as on the real server.
  server = spawn(process.execPath, [`${out}/apps/api/src/server.mjs`], {
    stdio: ['ignore', 'inherit', 'inherit'],
    env: {
      ...process.env,
      NODE_ENV: 'production',
      FLICKER_CONTROL_URL: db.url('flicker_app', 'control'),
      FLICKER_DATA_URL: db.url('flicker_app', 'data'),
      FLICKER_AUTH_URL: db.url('flicker_auth', 'control'),
      FLICKER_ADMIN_URL: db.url('flicker_admin', 'control'),
      FLICKER_JOBS_URL: db.url('flicker_jobs', 'control'),
      FLICKER_JOBS_DATA_URL: db.url('flicker_jobs', 'data'),
      FLICKER_AUTH_SECRET: randomBytes(32).toString('hex'),
      FLICKER_AUTH_BASE_URL: origins.split(',')[0].trim(),
    },
  });
  server.once('exit', (code) => {
    process.exitCode = code ?? 0;
    void db.stop();
  });
} catch (e) {
  await stop();
  throw e;
}
