import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

export const MIGRATIONS = {
  control: fileURLToPath(new URL('../migrations/control', import.meta.url)),
  data: fileURLToPath(new URL('../migrations/data', import.meta.url)),
};

/** Reads `0001_name.sql` files in number order and refuses names or numbers that could clash. */
export function readMigrations(dir: string) {
  const files = readdirSync(dir).sort();
  const numbers = new Set<string>();
  return files.map((name) => {
    const number = /^(\d{4})_[a-z0-9_]+\.sql$/.exec(name)?.[1];
    if (!number) throw new Error(`Not a migration name: ${name}`);
    if (numbers.has(number)) throw new Error(`Two migrations are numbered ${number}`);
    numbers.add(number);
    const sql = readFileSync(`${dir}/${name}`, 'utf8');
    return { name, sql, checksum: createHash('sha256').update(sql).digest('hex') };
  });
}

/**
 * Applies what is missing, each file in its own transaction, and returns the names applied.
 * A lower number may arrive after a higher one, because tasks run side by side.
 * Connect as flicker_owner straight to Postgres, not through PgBouncer: it holds a session lock.
 */
export async function migrate(url: string, dir: string): Promise<string[]> {
  const files = readMigrations(dir);
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const { rows } = await client.query<{ unsafe: boolean }>(
      'SELECT rolsuper OR rolbypassrls AS unsafe FROM pg_roles WHERE rolname = current_user',
    );
    if (rows[0]?.unsafe !== false) throw new Error('Migrations must not run as a superuser');

    await client.query(`SELECT pg_advisory_lock(hashtext('flicker migrations'))`);
    await client.query('CREATE SCHEMA IF NOT EXISTS app');
    await client.query(`CREATE TABLE IF NOT EXISTS app.schema_migrations (
      name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`);
    const applied = new Map(
      (
        await client.query<{ name: string; checksum: string }>(
          'SELECT name, checksum FROM app.schema_migrations',
        )
      ).rows.map((r) => [r.name, r.checksum]),
    );
    for (const name of applied.keys()) {
      if (!files.some((f) => f.name === name)) throw new Error(`Applied but missing here: ${name}`);
    }
    for (const f of files) {
      if (applied.has(f.name) && applied.get(f.name) !== f.checksum) {
        throw new Error(`Changed after it was applied: ${f.name}. Add a new migration instead`);
      }
    }

    const done: string[] = [];
    for (const f of files) {
      if (applied.has(f.name)) continue;
      await client.query('BEGIN');
      try {
        await client.query(f.sql);
        await client.query('INSERT INTO app.schema_migrations (name, checksum) VALUES ($1, $2)', [
          f.name,
          f.checksum,
        ]);
        await client.query('COMMIT');
      } catch (cause) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw new Error(`Migration failed: ${f.name}`, { cause });
      }
      done.push(f.name);
    }
    return done;
  } finally {
    await client.end();
  }
}
