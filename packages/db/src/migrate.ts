import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

export const MIGRATIONS = {
  control: fileURLToPath(new URL('../migrations/control', import.meta.url)),
  data: fileURLToPath(new URL('../migrations/data', import.meta.url)),
};

const REPO_ROOT = fileURLToPath(new URL('../../..', import.meta.url));

/** Finds `docks/<id>/db/migrations` folders in sorted order, skipping hidden dirs and fixtures. */
export function discoverDockMigrationDirs(root: string = REPO_ROOT): string[] {
  const docksDir = join(root, 'docks');
  if (!existsSync(docksDir)) return [];
  const entries = readdirSync(docksDir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  const dirs: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.') || entry.name === '__fixtures__') {
      continue;
    }
    const migDir = join(docksDir, entry.name, 'db', 'migrations');
    if (existsSync(migDir) && statSync(migDir).isDirectory()) {
      dirs.push(migDir);
    }
  }
  return dirs;
}

/** Returns base restaurant-data migrations followed by all discovered dock migration folders. */
export function dataMigrationDirs(root: string = REPO_ROOT): string[] {
  return [MIGRATIONS.data, ...discoverDockMigrationDirs(root)];
}

/** Reads `0001_name.sql` files in number order and refuses names or numbers that could clash. */
export function readMigrations(dirs: string | readonly string[]) {
  const list = typeof dirs === 'string' ? [dirs] : dirs;
  const numbers = new Map<string, string>();
  const names = new Set<string>();
  const found: { name: string; sql: string; checksum: string }[] = [];

  for (const dir of list) {
    const entries = readdirSync(dir).sort();
    for (const name of entries) {
      if (name === '.gitkeep') continue;
      const number = /^(\d{4})_[a-z0-9_]+\.sql$/.exec(name)?.[1];
      if (!number) throw new Error(`Not a migration name: ${name}`);
      if (names.has(name)) throw new Error(`Two migrations are named ${name}`);
      const existing = numbers.get(number);
      if (existing !== undefined) {
        throw new Error(`Two migrations are numbered ${number}`);
      }
      names.add(name);
      numbers.set(number, name);
      const sql = readFileSync(join(dir, name), 'utf8');
      found.push({ name, sql, checksum: createHash('sha256').update(sql).digest('hex') });
    }
  }

  return found.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Applies what is missing, each file in its own transaction, and returns the names applied.
 * A lower number may arrive after a higher one, because tasks run side by side.
 * Connect as flicker_owner straight to Postgres, not through PgBouncer: it holds a session lock.
 */
export async function migrate(url: string, dirs: string | readonly string[]): Promise<string[]> {
  const files = readMigrations(dirs);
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
