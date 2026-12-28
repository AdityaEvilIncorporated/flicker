import { text } from 'node:stream/consumers';
import { dataMigrationDirs, MIGRATIONS, migrate } from './migrate';
import { setup } from './setup';
import { makeSuperadmin } from './superadmin';

/** Addresses come from the environment, because command arguments are visible to other programs. */
function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

const command = process.argv[2];
try {
  if (command === 'setup') {
    await setup(env('FLICKER_SETUP_URL'));
    process.stdout.write('Roles and databases are ready\n');
  } else if (command === 'migrate') {
    for (const [name, url, dirs] of [
      ['control', env('FLICKER_CONTROL_OWNER_URL'), MIGRATIONS.control],
      ['data', env('FLICKER_DATA_OWNER_URL'), dataMigrationDirs()],
    ] as const) {
      const done = await migrate(url, dirs);
      process.stdout.write(`${name}: ${done.length ? done.join(', ') : 'nothing to apply'}\n`);
    }
  } else if (command === 'superadmin') {
    // From stdin: a line with the email address and one with the name.
    const [email = '', name = ''] = (await text(process.stdin)).split('\n');
    await makeSuperadmin(env('FLICKER_CONTROL_OWNER_URL'), { email, name });
    process.stdout.write('Done. They can sign in to the admin panel with an email code.\n');
  } else {
    throw new Error('Use setup, migrate or superadmin');
  }
} catch (e) {
  const cause = e instanceof Error && e.cause instanceof Error ? ` (${e.cause.message})` : '';
  process.stderr.write(`${e instanceof Error ? e.message : 'Failed'}${cause}\n`);
  process.exitCode = 1;
}
