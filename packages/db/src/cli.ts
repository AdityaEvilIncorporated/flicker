import { dataMigrationDirs, MIGRATIONS, migrate } from './migrate';
import { setup } from './setup';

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
  } else {
    throw new Error('Use setup or migrate');
  }
} catch (e) {
  const cause = e instanceof Error && e.cause instanceof Error ? ` (${e.cause.message})` : '';
  process.stderr.write(`${e instanceof Error ? e.message : 'Failed'}${cause}\n`);
  process.exitCode = 1;
}
