import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { DATABASES, ROLES, setup } from '@flicker/db';
import pg from 'pg';
import { dumpFile, MANIFEST_FILE, type DatabaseName, type Manifest } from './backup';
import { decrypterFor } from './crypt';
import { deleteAgain, readDeleted, type DeletedList } from './deleted';
import { differences, readFingerprint } from './fingerprint';
import { onDatabase, startTool, toolEnv, withClient } from './postgres';
import { BACKUP_ROLE, createBackupRole } from './role';

export interface RestoreOptions {
  /** The superuser on a Postgres server that has no Flicker data. */
  readonly url: string;
  /** The private half of the backup key, from the vault. */
  readonly identity: string;
  /** One backup's folder. */
  readonly folder: string;
  /** The folder with the lists of deleted customers. All it holds are used. */
  readonly lists: string;
}

export interface RestoreReport {
  readonly takenAt: string;
  /** Rows brought back, over all tables. */
  readonly rows: number;
  /** Tables in which a change was tried as the app would make it. */
  readonly updatesTried: number;
  /** Customers deleted after the backup, now deleted again. */
  readonly deletedAgain: number;
  /** When the newest list was made. Whoever was deleted later is back. */
  readonly deletedKnownUntil: string;
  /** Everything that is not as it was. Empty means the copy can be used. */
  readonly problems: readonly string[];
}

async function sha256(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

/** A restore replaces the databases, so it only ever runs where there is nothing to lose. */
async function refuseUnlessEmpty(url: string): Promise<void> {
  const found = await withClient(onDatabase(url, 'postgres'), async (c) => {
    const { rows } = await c.query<{ datname: string }>(
      'SELECT datname FROM pg_database WHERE datname = ANY ($1)',
      [[...DATABASES]],
    );
    return rows.map((r) => r.datname);
  });
  for (const name of found) {
    const tables = await withClient(onDatabase(url, name), async (c) => {
      const { rows } = await c.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname !~ '^pg_'`,
      );
      return rows[0]?.n;
    });
    // Anything but a clear "none" counts as data (L-127).
    if (tables !== 0) throw new Error(`${name} on this server is not empty. Nothing was changed`);
  }
}

async function load(name: DatabaseName, options: RestoreOptions): Promise<void> {
  const { child, done } = startTool(
    'pg_restore',
    // Not --exit-on-error, which would stop at the one error that does not matter (see startTool).
    // Any other error still fails the restore, and the copy is compared with the original after it.
    ['--create', '--clean', '--if-exists', '--no-password', '--dbname=postgres'],
    toolEnv(options.url, 'postgres'),
    'pipe',
  );
  try {
    if (child.stdin === null) throw new Error('pg_restore takes no input');
    const encrypted = Readable.toWeb(
      createReadStream(join(options.folder, dumpFile(name))),
    ) as ReadableStream<Uint8Array>;
    const plain = await decrypterFor(options.identity).decrypt(encrypted);
    child.stdout?.resume();
    const sent = pipeline(
      Readable.fromWeb(plain as Parameters<typeof Readable.fromWeb>[0]),
      child.stdin,
    );
    // When pg_restore stops early, its own message says more than the broken pipe does.
    const [ended, fed] = await Promise.allSettled([done, sent]);
    if (ended.status === 'rejected') throw ended.reason;
    if (fed.status === 'rejected') throw fed.reason;
  } finally {
    child.kill();
  }
}

/**
 * Whether our own logins may sign in. They may not from before the first row is loaded until deleted
 * customers are deleted again. If the restore breaks off anywhere in between, they stay locked out,
 * and `setup` leaves them so: it changes no role that exists.
 */
async function letIn(c: pg.Client, allowed: boolean): Promise<void> {
  const roles = [...Object.keys(ROLES), BACKUP_ROLE].map((r) => pg.escapeIdentifier(r));
  await c.query(roles.map((r) => `ALTER ROLE ${r} ${allowed ? 'LOGIN' : 'NOLOGIN'}`).join('; '));
}

/** The function that refused with RAISE, with its schema. Not for a missing right or a row rule. */
function refusedBy(err: unknown): string | undefined {
  if (!(err instanceof pg.DatabaseError) || err.routine !== 'exec_stmt_raise') return undefined;
  const name = /^PL\/pgSQL function ([\w.]+)\(\) line \d+ at RAISE/.exec(err.where ?? '')?.[1];
  return name === undefined || name.includes('.') ? name : `public.${name}`;
}

/**
 * Changes one row in every table as the app and sign-in do, then undoes it (L-037, L-111). Where a
 * table belongs to restaurants, the same change made as another restaurant must reach nothing. The
 * admin panel's role works for a person instead: it is tried as a superadmin, and as a stranger. So
 * does the answer to a question about a sign-up: only the restaurant's own people may give it, and
 * only while the question is open.
 *
 * Some tables refuse a change that changes nothing, such as an expense that can only be taken back.
 * That counts as tried only when a trigger of that very table says so, for the row's own restaurant:
 * by then the right and the row rule have let the change through. Whether the trigger is the one
 * from before is for the fingerprint to say.
 */
export async function tryUpdates(c: pg.Client): Promise<{ tried: number; problems: string[] }> {
  const { rows: targets } = await c.query<{
    role: string;
    name: string;
    column: string;
    tenant: boolean;
    guards: string[];
  }>(
    `SELECT r.rolname AS role, c.oid::regclass::text AS name, quote_ident(min(a.attname)) AS column,
            EXISTS (SELECT 1 FROM pg_attribute t
                     WHERE t.attrelid = c.oid AND t.attname = 'tenant_id') AS tenant,
            ARRAY(SELECT fn.nspname || '.' || p.proname
                    FROM pg_trigger g JOIN pg_proc p ON p.oid = g.tgfoid
                    JOIN pg_namespace fn ON fn.oid = p.pronamespace
                   WHERE g.tgrelid = c.oid AND NOT g.tgisinternal
                     AND g.tgenabled IN ('O', 'A')) AS guards
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
       JOIN pg_roles r ON r.rolname = ANY ($1)
      WHERE c.relkind = 'r' AND n.nspname = 'public' AND a.attname <> 'tenant_id'
        AND has_column_privilege(r.oid, c.oid, a.attnum, 'UPDATE')
        AND has_any_column_privilege(r.oid, c.oid, 'SELECT')
      GROUP BY r.rolname, c.oid ORDER BY 1, 2`,
    [Object.keys(ROLES).filter((role) => role !== 'flicker_owner')],
  );
  const nobody = '00000000-0000-4000-8000-000000000000';
  // Only the control database has a team, and a new one has nobody in it yet.
  const superadmin = targets.some((t) => t.role === 'flicker_admin')
    ? (
        await c.query<{ id: string }>(
          `SELECT user_id AS id FROM admin_members WHERE active AND level = 'superadmin' LIMIT 1`,
        )
      ).rows[0]?.id
    : undefined;
  const problems: string[] = [];
  let tried = 0;
  for (const { role, name, column, tenant, guards } of targets) {
    let asOwner = false;
    const isAdmin = role === 'flicker_admin';
    const isAnswer = role === 'flicker_auth' && name === 'signup_requests';
    if (isAdmin && superadmin === undefined) continue;
    await c.query('BEGIN');
    try {
      const { rows } = await c.query<{ ctid: string; owner: string }>(
        isAnswer
          ? // Most requests are answered long ago, so one is opened again. Undone with the rest.
            `UPDATE signup_requests r SET state = 'question'
               FROM (SELECT tenant_id, user_id FROM tenant_members
                      WHERE tenant_id IN (SELECT tenant_id FROM signup_requests) LIMIT 1) m
              WHERE r.tenant_id = m.tenant_id
             RETURNING r.ctid::text, m.user_id::text AS owner`
          : `SELECT ctid::text, ${tenant ? 'tenant_id::text' : `''`} AS owner FROM ${name} LIMIT 1`,
      );
      const row = rows[0];
      if (row === undefined) continue;
      await c.query(`SET LOCAL ROLE ${pg.escapeIdentifier(role)}`);
      const change = async (as: string) => {
        await c.query('SELECT set_config($1, $2, true)', [
          isAdmin || isAnswer ? 'app.user_id' : 'app.tenant_id',
          as,
        ]);
        const result = await c.query(
          `UPDATE ${name} SET ${column} = ${column} WHERE ctid = $1::tid`,
          [row.ctid],
        );
        return result.rowCount;
      };
      tried += 1;
      if (tenant && (await change(nobody)) !== 0) {
        problems.push(`${name}: ${role} changed another restaurant's row`);
      }
      asOwner = true;
      if ((await change(isAdmin ? (superadmin ?? nobody) : row.owner)) !== 1)
        problems.push(`${name}: ${role} could not change a row`);
    } catch (err) {
      const code = err instanceof pg.DatabaseError ? err.code : 'unknown';
      if (asOwner && !isAdmin && code === '42501' && guards.includes(refusedBy(err) ?? ''))
        continue;
      problems.push(`${name}: a change by ${role} failed with ${code}`);
    } finally {
      await c.query('ROLLBACK');
    }
  }
  return { tried, problems };
}

/**
 * Everything that can be known about a backup without a database: the key fits, no file is damaged,
 * and the lists of deleted customers can be read and are new enough. Changes nothing.
 */
export async function checkBackup(
  options: Omit<RestoreOptions, 'url'>,
): Promise<{ manifest: Manifest; deleted: DeletedList }> {
  const { folder, identity } = options;
  const manifest = JSON.parse(
    await decrypterFor(identity).decrypt(await readFile(join(folder, MANIFEST_FILE)), 'text'),
  ) as Manifest;
  if (manifest.version !== 1) throw new Error('This backup was made by a newer version');
  for (const name of DATABASES) {
    if ((await sha256(join(folder, dumpFile(name)))) !== manifest.databases[name].sha256) {
      throw new Error(`${dumpFile(name)} is damaged. Nothing was changed`);
    }
  }
  const deleted = await readDeleted({
    directory: options.lists,
    identity,
    since: manifest.takenAt,
  });
  return { manifest, deleted };
}

/**
 * Brings a backup back on an empty server and proves that the copy works: same rows and contents,
 * same rights and settings, and changes go through. This is both the regular test and the real
 * thing. Customers deleted after the backup are deleted again before anyone can use the copy. Without
 * a list that says who they are, it does not start. Roles come back without passwords, so nothing can sign in until the vault's are set.
 */
export async function restoreBackup(options: RestoreOptions): Promise<RestoreReport> {
  const { url } = options;
  await refuseUnlessEmpty(url);
  const { manifest, deleted } = await checkBackup(options);

  // Rights point at roles, so those come first. A dump does not hold them.
  await setup(onDatabase(url, 'postgres'));
  await createBackupRole(onDatabase(url, 'postgres'));
  await withClient(onDatabase(url, 'postgres'), (c) => letIn(c, false));

  const problems: string[] = [];
  let rows = 0;
  let updatesTried = 0;
  let deletedAgain = 0;
  for (const name of DATABASES) {
    await load(name, options);
    await withClient(onDatabase(url, name), async (c) => {
      await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
      // Compared as it will be once open. Nobody else sees this, because it is undone.
      await letIn(c, true);
      const copy = await readFingerprint(c);
      await c.query('ROLLBACK');
      problems.push(
        ...differences(manifest.databases[name].fingerprint, copy).map((p) => `${name}: ${p}`),
      );
      rows += Object.values(copy.rows).reduce((sum, t) => sum + Number(t.count), 0);
      const updates = await tryUpdates(c);
      updatesTried += updates.tried;
      problems.push(...updates.problems.map((p) => `${name}: ${p}`));
      if (name === 'flicker_data') {
        deletedAgain = await deleteAgain(c, deleted);
        // Clears the old copies of those rows out of the table and its indexes.
        await c.query('VACUUM public.customers');
      }
      await c.query('ANALYZE');
    });
  }
  await withClient(onDatabase(url, 'postgres'), (c) => letIn(c, true));
  if (updatesTried === 0) problems.push('No table had a row to try a change on');
  return {
    takenAt: manifest.takenAt,
    rows,
    updatesTried,
    deletedAgain,
    deletedKnownUntil: deleted.takenAt,
    problems,
  };
}
