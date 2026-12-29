import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type pg from 'pg';
import { UNFINISHED } from './backup';
import { decrypterFor, encrypterFor, flush } from './crypt';
import { withClient } from './postgres';

/**
 * Who was deleted, kept outside the database, so that restoring an older backup does not bring them
 * back. Each file is the whole list at one moment: ids only, never a name or number.
 */
export interface DeletedList {
  readonly version: 1;
  readonly takenAt: string;
  /** Restaurant, customer, and when they were deleted. */
  readonly customers: readonly (readonly [tenantId: string, id: string, at: string])[];
}

/** Next to the backup folders, on the server and in the bucket. */
export const listsFolder = (backupFolder: string) => join(dirname(backupFolder), 'deleted');

// The end is random, so that two runs at the same moment never write over each other.
const FILE_RE = /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})Z-[0-9a-f]{8}\.age$/;
/** A fingerprint of the newest list. The server cannot read a list back to see what is in it. */
const LAST = '.last';

/** When a list was made, or undefined if the file is not one of ours. */
export function listTime(name: string): Date | undefined {
  const m = FILE_RE.exec(name);
  return m === null ? undefined : new Date(`${m[1]}T${m[2]}:${m[3]}:${m[4]}Z`);
}

export interface ListOptions {
  /** The restaurants' database, for `flicker_backup`. */
  readonly url: string;
  /** The public half of the backup key. */
  readonly recipient: string;
  readonly directory: string;
  /** Write a list even if nobody was deleted since the last one. */
  readonly always?: boolean;
  readonly now?: () => number;
}

/**
 * Writes the list, encrypted, if it changed since the last one. Returns the new file's path.
 */
export async function saveDeleted(options: ListOptions): Promise<string | undefined> {
  const { url, recipient, directory } = options;
  // Before the database is read: whoever is deleted while it is being read may not be in the list.
  const takenAt = new Date((options.now ?? Date.now)()).toISOString();
  const customers = await withClient(url, async (c) => {
    const { rows } = await c.query<{ tenant: string; id: string; at: string }>(
      `SELECT tenant_id::text AS tenant, id::text AS id,
              to_char(deleted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at
         FROM public.customers WHERE deleted_at IS NOT NULL ORDER BY tenant_id, id`,
    );
    return rows.map((r) => [r.tenant, r.id, r.at] as const);
  });
  const fingerprint = createHash('sha256').update(JSON.stringify(customers)).digest('hex');

  await mkdir(directory, { recursive: true, mode: 0o700 });
  const lastPath = join(directory, LAST);
  if (options.always !== true) {
    const written = (await readdir(directory)).some((name) => listTime(name) !== undefined);
    const last = written ? await readFile(lastPath, 'utf8').catch(() => '') : '';
    if (last === fingerprint) return undefined;
  }

  const list: DeletedList = { version: 1, takenAt, customers };
  const stamp = takenAt.slice(0, 19).replaceAll(':', '-');
  const name = `${stamp}Z-${randomBytes(4).toString('hex')}.age`;
  const unfinished = join(directory, `${UNFINISHED}${name}`);
  try {
    await writeFile(unfinished, await encrypterFor(recipient).encrypt(JSON.stringify(list)), {
      flag: 'wx',
      mode: 0o600,
    });
    await flush(unfinished);
    await rename(unfinished, join(directory, name));
    await flush(directory);
  } catch (err) {
    await rm(unfinished, { force: true });
    throw err;
  }
  // Only once the list is safe. If this is lost, the next run writes the same list again.
  await writeFile(lastPath, fingerprint, { mode: 0o600 });
  return join(directory, name);
}

const ID_RE = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3,6}Z$/;

function parseList(text: string): DeletedList {
  const list = JSON.parse(text) as DeletedList;
  if (list.version !== 1) throw new Error('made by a newer version');
  if (
    !TIME_RE.test(list.takenAt) ||
    !Array.isArray(list.customers) ||
    !list.customers.every(
      (c) => c.length === 3 && ID_RE.test(c[0]) && ID_RE.test(c[1]) && TIME_RE.test(c[2]),
    )
  ) {
    throw new Error('not a list of deleted customers');
  }
  return list;
}

/**
 * Everybody on any of the lists in this folder. Fails unless every list can be read and the newest
 * is at least as new as the backup, because a customer missed here would be back.
 */
export async function readDeleted(options: {
  readonly directory: string;
  readonly identity: string;
  /** When the backup was made. */
  readonly since: string;
}): Promise<DeletedList> {
  const { directory, identity, since } = options;
  const stop = (why: string, cause?: unknown) =>
    new Error(`The list of deleted customers ${why}. Nothing was changed`, { cause });
  let names: string[];
  try {
    names = (await readdir(directory)).filter((name) => !name.startsWith('.')).sort();
  } catch (cause) {
    throw stop(`is not in ${directory}`, cause);
  }
  if (names.length === 0) throw stop(`is not in ${directory}`);
  const customers = new Map<string, DeletedList['customers'][number]>();
  let takenAt = '';
  for (const name of names) {
    // A file with another name may be half of a download.
    if (listTime(name) === undefined) throw stop(`has a file that does not belong: ${name}`);
    let list: DeletedList;
    try {
      const bytes = await readFile(join(directory, name));
      list = parseList(await decrypterFor(identity).decrypt(bytes, 'text'));
    } catch (cause) {
      throw stop(`cannot be read: ${name}`, cause);
    }
    // All of them, not only the newest: after an earlier restore, a newer list may lack somebody
    // whom that older backup did not know.
    for (const customer of list.customers) customers.set(`${customer[0]} ${customer[1]}`, customer);
    if (list.takenAt > takenAt) takenAt = list.takenAt;
  }
  if (takenAt < since) throw stop('is older than the backup');
  return { version: 1, takenAt, customers: [...customers.values()] };
}

/**
 * Deletes them again, as `deleteCustomer` in packages/station/customers does, and returns how many
 * were back. Those the backup does not know are passed over.
 */
export async function deleteAgain(c: pg.Client, list: DeletedList): Promise<number> {
  const { rows } = await c.query<{ n: number }>(
    `WITH gone AS (
       UPDATE public.customers t
          SET name = NULL, phone = NULL, updated_at = l.at, deleted_at = l.at
         FROM unnest($1::uuid[], $2::uuid[], $3::timestamptz[]) AS l (tenant_id, id, at)
        WHERE t.tenant_id = l.tenant_id AND t.id = l.id AND t.deleted_at IS NULL
       RETURNING t.tenant_id, t.id
     ), logged AS (
       -- The entry made when they were deleted is lost with the old database.
       INSERT INTO public.activity_log (tenant_id, actor_kind, action, record_id, details)
       SELECT tenant_id, 'platform', 'customer.deleted', id, '{"afterRestore": true}' FROM gone
     )
     SELECT count(*)::int AS n FROM gone`,
    [
      list.customers.map((d) => d[0]),
      list.customers.map((d) => d[1]),
      list.customers.map((d) => d[2]),
    ],
  );
  const n = rows[0]?.n;
  if (n === undefined) throw new Error('Postgres did not say who was deleted');
  return n;
}
