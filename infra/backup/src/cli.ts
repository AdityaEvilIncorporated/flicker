import { join } from 'node:path';
import { generateX25519Identity, identityToRecipient } from 'age-encryption';
import { prune, runBackup } from './backup';
import { listsFolder, listTime, saveDeleted } from './deleted';
import { checkBackup, restoreBackup } from './restore';
import { createBackupRole } from './role';

/** Addresses and keys come from the environment, because arguments are visible to other programs. */
function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}
/** Where, for whom and from which database the list of deleted customers is made. */
const deletedOptions = () => ({
  url: env('FLICKER_BACKUP_DATA_URL'),
  recipient: env('FLICKER_BACKUP_PUBLIC_KEY'),
  directory: join(env('FLICKER_BACKUP_DIR'), 'deleted'),
});
const say = (text: string) => process.stdout.write(`${text}\n`);

const [command, argument] = process.argv.slice(2);
try {
  if (command === 'key') {
    // The private half goes only into a pipe, never onto a screen.
    if (process.stdout.isTTY) throw new Error('Pipe this into scripts/secret.sh put NAME');
    const identity = await generateX25519Identity();
    process.stderr.write(`Public half: ${await identityToRecipient(identity)}\n`);
    process.stdout.write(identity);
  } else if (command === 'role') {
    await createBackupRole(env('FLICKER_SUPERUSER_URL'));
    say('flicker_backup is ready');
  } else if (command === 'run') {
    const directory = env('FLICKER_BACKUP_DIR');
    const folder = await runBackup({
      urls: {
        flicker_control: env('FLICKER_BACKUP_CONTROL_URL'),
        flicker_data: env('FLICKER_BACKUP_DATA_URL'),
      },
      recipient: env('FLICKER_BACKUP_PUBLIC_KEY'),
      directory,
    });
    say(`Backed up to ${folder}`);
    const gone = await prune(directory);
    if (gone.length > 0) say(`Deleted ${gone.length} old`);
    // After the backup, so that every backup has a list at least as new as itself.
    const lists = deletedOptions();
    await saveDeleted({ ...lists, always: true });
    await prune(lists.directory, Date.now(), listTime);
  } else if (command === 'deleted') {
    if ((await saveDeleted(deletedOptions())) !== undefined) say('Saved who was deleted');
  } else if (command === 'check' && argument) {
    const { manifest, deleted } = await checkBackup({
      identity: env('FLICKER_BACKUP_PRIVATE_KEY'),
      folder: argument,
      lists: listsFolder(argument),
    });
    say(`Backup from ${manifest.takenAt}. Known are deletions until ${deleted.takenAt}`);
  } else if (command === 'restore' && argument) {
    const report = await restoreBackup({
      url: env('FLICKER_RESTORE_URL'),
      identity: env('FLICKER_BACKUP_PRIVATE_KEY'),
      folder: argument,
      lists: listsFolder(argument),
    });
    say(`Backup from ${report.takenAt}: ${report.rows} rows, ${report.updatesTried} changes tried`);
    say(
      `${report.deletedAgain} customers deleted again. Known are deletions until ${report.deletedKnownUntil}`,
    );
    for (const problem of report.problems) say(`Problem: ${problem}`);
    say(report.problems.length === 0 ? 'The copy is good' : 'Do not use this copy');
    if (report.problems.length > 0) process.exitCode = 1;
  } else {
    throw new Error('Use key, role, run, deleted, check FOLDER or restore FOLDER');
  }
} catch (e) {
  const cause = e instanceof Error && e.cause instanceof Error ? ` (${e.cause.message})` : '';
  process.stderr.write(`${e instanceof Error ? e.message : 'Failed'}${cause}\n`);
  process.exitCode = 1;
}
