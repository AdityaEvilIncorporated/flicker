import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync, realpathSync, type Stats } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

export const MIGRATIONS = {
  control: fileURLToPath(new URL('../migrations/control', import.meta.url)),
  data: fileURLToPath(new URL('../migrations/data', import.meta.url)),
};

const REPO_ROOT = fileURLToPath(new URL('../../..', import.meta.url));

function byCodeUnit(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function lstatOrNull(path: string): Stats | null {
  try {
    return lstatSync(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

function isInsideDir(parentReal: string, childReal: string): boolean {
  const rel = relative(parentReal, childReal);
  return rel !== '..' && !rel.startsWith('../') && !rel.startsWith('..\\') && !isAbsolute(rel);
}

/** Finds `docks/<id>/db/migrations` folders in sorted order, rejecting symlinks and escapes. */
export function discoverDockMigrationDirs(root: string = REPO_ROOT): string[] {
  const docksDir = join(root, 'docks');
  const docksStat = lstatOrNull(docksDir);
  if (docksStat === null) return [];
  if (docksStat.isSymbolicLink() || !docksStat.isDirectory()) {
    throw new Error('docks directory must not be a symlink');
  }
  const entries = readdirSync(docksDir, { withFileTypes: true }).sort((a, b) =>
    byCodeUnit(a.name, b.name),
  );
  const dirs: string[] = [];
  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.name === '__fixtures__') continue;
    const dockDir = join(docksDir, entry.name);
    const dockStat = lstatOrNull(dockDir);
    if (dockStat === null) continue;
    if (dockStat.isSymbolicLink()) {
      throw new Error(`Dock directory must not be a symlink: docks/${entry.name}`);
    }
    if (!dockStat.isDirectory()) continue;

    const dbDir = join(dockDir, 'db');
    const dbStat = lstatOrNull(dbDir);
    if (dbStat === null) continue;
    if (dbStat.isSymbolicLink()) {
      throw new Error(`Dock db directory must not be a symlink: docks/${entry.name}/db`);
    }
    if (!dbStat.isDirectory()) continue;

    const migDir = join(dbDir, 'migrations');
    const migStat = lstatOrNull(migDir);
    if (migStat === null) continue;
    if (migStat.isSymbolicLink()) {
      throw new Error(
        `Dock migrations directory must not be a symlink: docks/${entry.name}/db/migrations`,
      );
    }
    if (!migStat.isDirectory()) continue;

    const realDock = realpathSync(dockDir);
    const realMig = realpathSync(migDir);
    if (!isInsideDir(realDock, realMig)) {
      throw new Error(`Dock migrations directory escapes dock: docks/${entry.name}/db/migrations`);
    }
    dirs.push(migDir);
  }
  return dirs;
}

/** Returns base restaurant-data migrations followed by all discovered dock migration folders. */
export function dataMigrationDirs(root: string = REPO_ROOT): string[] {
  return [MIGRATIONS.data, ...discoverDockMigrationDirs(root)];
}

export interface SqlToken {
  readonly kind: 'word' | 'name' | 'string' | 'symbol';
  readonly text: string;
}

const DOLLAR_QUOTE_RE = /\$(?:[a-z_\u0080-\uffff][\w\u0080-\uffff]*)?\$/iy;

/** A quoted string goes on in the next quotes when only a line break and comments lie between. */
const CONTINUED_RE = /(?:[ \t\f\v]|--[^\r\n]*(?=[\r\n]))*[\r\n](?:\s|--[^\r\n]*[\r\n])*'/y;

/** Splits SQL into tokens and drops comments. Text in quotes, `$$` bodies included, is one token. */
export function sqlTokens(sql: string): SqlToken[] {
  const tokens: SqlToken[] = [];
  const endOf = (close: string, from: number) => {
    const at = sql.indexOf(close, from);
    return at === -1 ? sql.length : at + close.length;
  };
  const endOfQuote = (quote: string, from: number, backslash: boolean) => {
    let i = from;
    while (i < sql.length) {
      if (backslash && sql[i] === '\\') i += 2;
      else if (sql[i] !== quote) i += 1;
      else if (sql[i + 1] === quote) i += 2;
      else return i + 1;
    }
    return sql.length;
  };
  let i = 0;
  while (i < sql.length) {
    const rest = sql.slice(i, i + 2);
    const char = sql.charAt(i);
    let end = i + 1;
    if (/\s/.test(char)) {
      i = end;
      continue;
    }
    if (rest.startsWith('--')) {
      while (i < sql.length && !/[\r\n]/.test(sql.charAt(i))) i += 1;
      continue;
    }
    if (rest.startsWith('/*')) {
      // Postgres lets one comment hold another.
      let depth = 1;
      i += 2;
      while (i < sql.length && depth > 0) {
        const pair = sql.slice(i, i + 2);
        if (pair === '/*') depth += 1;
        if (pair === '*/') depth -= 1;
        i += pair === '/*' || pair === '*/' ? 2 : 1;
      }
      continue;
    }
    DOLLAR_QUOTE_RE.lastIndex = i;
    const dollar = DOLLAR_QUOTE_RE.exec(sql)?.[0];
    if (dollar !== undefined) {
      end = endOf(dollar, i + dollar.length);
      tokens.push({ kind: 'string', text: sql.slice(i, end) });
    } else if (char === "'" || /^e'/i.test(rest)) {
      const start = char === "'" ? i + 1 : i + 2;
      end = endOfQuote("'", start, char !== "'");
      for (;;) {
        CONTINUED_RE.lastIndex = end;
        const gap = CONTINUED_RE.exec(sql)?.[0];
        if (gap === undefined) break;
        end = endOfQuote("'", end + gap.length, char !== "'");
      }
      tokens.push({ kind: 'string', text: sql.slice(i, end) });
    } else if (char === '"') {
      end = endOfQuote('"', i + 1, false);
      tokens.push({ kind: 'name', text: sql.slice(i, end) });
    } else if (/[\w\u0080-\uffff]/.test(char)) {
      while (end < sql.length && /[\w$\u0080-\uffff]/.test(sql.charAt(end))) end += 1;
      tokens.push({ kind: 'word', text: sql.slice(i, end).toLowerCase() });
    } else {
      tokens.push({ kind: 'symbol', text: char });
    }
    i = end;
  }
  return tokens;
}

const TRANSACTION_COMMANDS = new Set([
  'abort',
  'begin',
  'commit',
  'end',
  'release',
  'rollback',
  'savepoint',
  'start',
]);

/** Finds a command that would end or split the transaction each migration runs in. */
export function transactionCommand(sql: string): string | undefined {
  let first = true;
  let routine = false;
  // Inside `BEGIN ATOMIC ... END`, the body of a function, semicolons do not end the statement.
  let depth = 0;
  const tokens = sqlTokens(sql);
  for (const [i, { kind, text }] of tokens.entries()) {
    const next = tokens[i + 1]?.text;
    if (depth > 0) {
      if (kind === 'word' && text === 'case') depth += 1;
      if (kind === 'word' && text === 'end') depth -= 1;
      continue;
    }
    if (kind === 'symbol' && text === ';') {
      first = true;
      continue;
    }
    if (first) {
      const start = tokens.slice(i, i + 4).map((t) => t.text);
      routine = /^create (?:or replace )?(?:function|procedure)\b/.test(start.join(' '));
    }
    if (first && kind === 'word') {
      if (TRANSACTION_COMMANDS.has(text)) return text.toUpperCase();
      if (text === 'prepare' && next === 'transaction') return 'PREPARE TRANSACTION';
    }
    if (routine && kind === 'word' && text === 'begin' && next === 'atomic') depth = 1;
    first = false;
  }
  return undefined;
}

/**
 * Reads `0001_name.sql` files in number order. Refuses symlinks, bad names, clashes, and commands
 * such as COMMIT, which would leave half a migration behind when the other half fails.
 */
export function readMigrations(dirs: string | readonly string[]) {
  const list = typeof dirs === 'string' ? [dirs] : dirs;
  const numbers = new Map<string, string>();
  const names = new Set<string>();
  const found: { name: string; sql: string; checksum: string }[] = [];

  for (const dir of list) {
    const dirStat = lstatSync(dir);
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
      throw new Error(`Migration directory must not be a symlink: ${dir}`);
    }
    const realDir = realpathSync(dir);
    const entries = readdirSync(dir).sort(byCodeUnit);
    for (const name of entries) {
      if (name === '.gitkeep') continue;
      const number = /^(\d{4})_[a-z0-9_]+\.sql$/.exec(name)?.[1];
      if (!number) throw new Error(`Not a migration name: ${name}`);
      if (names.has(name)) throw new Error(`Two migrations are named ${name}`);
      const existing = numbers.get(number);
      if (existing !== undefined) {
        throw new Error(`Two migrations are numbered ${number}`);
      }
      const filePath = join(dir, name);
      const fileStat = lstatSync(filePath);
      if (fileStat.isSymbolicLink() || !fileStat.isFile()) {
        throw new Error(`Migration file must be a regular file (not a symlink): ${name}`);
      }
      if (!isInsideDir(realDir, realpathSync(filePath))) {
        throw new Error(`Migration file escapes its directory: ${name}`);
      }
      names.add(name);
      numbers.set(number, name);
      const sql = readFileSync(filePath, 'utf8');
      const command = transactionCommand(sql);
      if (command !== undefined) {
        throw new Error(`Migration ${name} must not use ${command}: it already runs in one step`);
      }
      found.push({ name, sql, checksum: createHash('sha256').update(sql).digest('hex') });
    }
  }

  return found.sort((a, b) => byCodeUnit(a.name, b.name));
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
