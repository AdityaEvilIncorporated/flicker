import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, open, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { DATABASES } from '@flicker/db';
import { Encrypter } from 'age-encryption';
import pg from 'pg';
import { readFingerprint, type Fingerprint } from './fingerprint';
import { startTool, toolEnv } from './postgres';

export type DatabaseName = (typeof DATABASES)[number];

/**
 * Tables saved without their rows, each with the reason. A restore checks that they are empty
 * (L-056).
 */
export const LEFT_OUT: Readonly<Record<DatabaseName, Readonly<Record<string, string>>>> = {
  flicker_control: {
    'public.auth_sessions': 'A restore must not bring back a sign-in that has since ended.',
    'public.auth_verifications': 'Sign-in codes that ran out minutes after the backup.',
  },
  // Staff sign-ins stay: they are how a device that was used is told from a new one, and setting
  // up a used device again would put two tills in one bill series.
  flicker_data: {},
};

export interface Manifest {
  readonly version: 1;
  readonly takenAt: string;
  readonly databases: Readonly<
    Record<DatabaseName, { readonly sha256: string; readonly fingerprint: Fingerprint }>
  >;
}

export const MANIFEST_FILE = 'manifest.json.age';
export const dumpFile = (name: DatabaseName) => `${name}.dump.age`;

const FOLDER_RE = /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})Z$/;
const UNFINISHED = '.unfinished-';

/** When a backup folder was made, or undefined if it is not one of ours. */
export function folderTime(name: string): Date | undefined {
  const m = FOLDER_RE.exec(name);
  return m === null ? undefined : new Date(`${m[1]}T${m[2]}:${m[3]}:${m[4]}Z`);
}

export interface BackupOptions {
  /** Addresses for `flicker_backup`, straight to Postgres and not through PgBouncer. */
  readonly urls: Readonly<Record<DatabaseName, string>>;
  /** The public half of the backup key. The server never holds the half that can read a backup. */
  readonly recipient: string;
  readonly directory: string;
  readonly now?: () => number;
}

function encrypterFor(recipient: string): Encrypter {
  const encrypter = new Encrypter();
  encrypter.addRecipient(recipient);
  return encrypter;
}

/** Forces a file or folder onto the disk, so that a power cut cannot leave an empty backup. */
async function flush(path: string): Promise<void> {
  const handle = await open(path, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/** Dumps one database, encrypted on the way, so that nothing readable touches the disk. */
async function dump(
  name: DatabaseName,
  url: string,
  snapshot: string,
  recipient: string,
  path: string,
): Promise<string> {
  const { child, done } = startTool(
    'pg_dump',
    [
      '--format=custom',
      '--no-password',
      '--lock-wait-timeout=30s',
      `--snapshot=${snapshot}`,
      ...Object.keys(LEFT_OUT[name]).map((table) => `--exclude-table-data=${table}`),
    ],
    toolEnv(url),
    'ignore',
  );
  try {
    if (child.stdout === null) throw new Error('pg_dump gave no output');
    const plain = Readable.toWeb(child.stdout as Readable) as ReadableStream<Uint8Array>;
    const encrypted = await encrypterFor(recipient).encrypt(plain);
    const hash = createHash('sha256');
    const hashing = new Transform({
      transform(chunk: Buffer, _, next) {
        hash.update(chunk);
        next(null, chunk);
      },
    });
    await pipeline(
      Readable.fromWeb(encrypted as Parameters<typeof Readable.fromWeb>[0]),
      hashing,
      createWriteStream(path, { flags: 'wx', mode: 0o600 }),
    );
    // A dump that broke off also ends the stream, so only its exit code says that it is whole.
    await done;
    await flush(path);
    return hash.digest('hex');
  } finally {
    child.kill();
  }
}

/**
 * Saves both databases as they were at one moment each, encrypted, in a new folder named after the
 * time. The folder gets its name only when everything in it is complete. Returns its path.
 */
export async function runBackup(options: BackupOptions): Promise<string> {
  const { urls, recipient, directory } = options;
  const takenAt = new Date((options.now ?? Date.now)());
  const name = `${takenAt.toISOString().slice(0, 19).replaceAll(':', '-')}Z`;
  const unfinished = join(directory, `${UNFINISHED}${name}`);
  const finished = join(directory, name);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await mkdir(unfinished, { mode: 0o700 });

  const clients: pg.Client[] = [];
  try {
    /** Holds one moment of a database open, for the dump and the fingerprint to share. */
    const hold = async (database: DatabaseName) => {
      const client = new pg.Client({ connectionString: urls[database] });
      client.on('error', () => undefined);
      await client.connect();
      clients.push(client);
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const { rows } = await client.query<{ id: string }>('SELECT pg_export_snapshot() AS id');
      const snapshot = rows[0]?.id;
      if (snapshot === undefined) throw new Error('Postgres gave no snapshot');
      return { client, snapshot };
    };
    // Restaurant data first. A restaurant is made in the control database before it can record
    // anything, so every row in the data then has its restaurant in the backup.
    const held = {
      flicker_data: await hold('flicker_data'),
      flicker_control: await hold('flicker_control'),
    };

    const save = async (database: DatabaseName) => {
      const { client, snapshot } = held[database];
      const fingerprint = await readFingerprint(client, Object.keys(LEFT_OUT[database]));
      const path = join(unfinished, dumpFile(database));
      return {
        sha256: await dump(database, urls[database], snapshot, recipient, path),
        fingerprint,
      };
    };
    const manifest: Manifest = {
      version: 1,
      takenAt: takenAt.toISOString(),
      databases: {
        flicker_data: await save('flicker_data'),
        flicker_control: await save('flicker_control'),
      },
    };
    const manifestPath = join(unfinished, MANIFEST_FILE);
    await writeFile(manifestPath, await encrypterFor(recipient).encrypt(JSON.stringify(manifest)), {
      flag: 'wx',
      mode: 0o600,
    });
    await flush(manifestPath);
    await flush(unfinished);
    await rename(unfinished, finished);
    await flush(directory);
    return finished;
  } catch (err) {
    await rm(unfinished, { recursive: true, force: true });
    throw err;
  } finally {
    await Promise.allSettled(clients.map((client) => client.end()));
  }
}

const DAY_MS = 24 * 60 * 60_000;
export const KEEP_ALL_DAYS = 7;
export const KEEP_DAILY_DAYS = 35;

/**
 * Which backups to delete: all are kept for a week, then the last of each day in India until five
 * weeks. The newest is always kept, however old it is.
 */
export function outdated(names: readonly string[], now: number): string[] {
  const found = names
    .flatMap((name) => {
      const time = folderTime(name)?.getTime();
      return time === undefined ? [] : [{ name, time }];
    })
    .sort((a, b) => b.time - a.time);
  const daysSeen = new Set<string>();
  return found
    .filter(({ time }, i) => {
      const day = new Date(time + 5.5 * 60 * 60_000).toISOString().slice(0, 10);
      const lastOfDay = !daysSeen.has(day);
      daysSeen.add(day);
      const age = now - time;
      if (i === 0 || age <= KEEP_ALL_DAYS * DAY_MS) return false;
      return !(lastOfDay && age <= KEEP_DAILY_DAYS * DAY_MS);
    })
    .map(({ name }) => name);
}

/** Deletes outdated backups, and what a run that was cut off left behind. Run after a good backup. */
export async function prune(directory: string, now = Date.now()): Promise<string[]> {
  const names = await readdir(directory);
  const cutOff = names.filter((name) => {
    const time = name.startsWith(UNFINISHED)
      ? folderTime(name.slice(UNFINISHED.length))?.getTime()
      : undefined;
    return time !== undefined && now - time > DAY_MS;
  });
  const gone = [...outdated(names, now), ...cutOff];
  for (const name of gone) await rm(join(directory, name), { recursive: true });
  return gone;
}
