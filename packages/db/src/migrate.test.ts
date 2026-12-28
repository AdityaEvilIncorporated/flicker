import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import {
  discoverDockMigrationDirs,
  MIGRATIONS,
  migrate,
  readMigrations,
  transactionCommand,
} from './migrate';
import { setup } from './setup';
import { testDatabases, withClient } from './testing';

const cluster = testDatabases();
const owner = () => cluster.url('flicker_owner', 'postgres');
let dir: string;
beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), 'mig-'))));
afterEach(async () => {
  rmSync(dir, { recursive: true });
  await withClient(cluster.url('postgres', 'postgres'), (c) =>
    c.query('DROP SCHEMA IF EXISTS app CASCADE; DROP TABLE IF EXISTS one, two, three'),
  );
});
const file = (name: string, sql: string) => writeFileSync(join(dir, name), sql);

// These use the spare `postgres` database, so the owner needs the right to create there.
beforeEach(() =>
  withClient(cluster.url('postgres', 'postgres'), (c) =>
    c.query(
      'GRANT CREATE ON DATABASE postgres TO flicker_owner; GRANT CREATE ON SCHEMA public TO flicker_owner',
    ),
  ),
);

test('running setup and migrations again changes nothing', async () => {
  await setup(cluster.url('provider', 'postgres'));
  expect(await migrate(cluster.url('flicker_owner', 'control'), MIGRATIONS.control)).toEqual([]);
  expect(await migrate(cluster.url('flicker_owner', 'data'), MIGRATIONS.data)).toEqual([]);
});

test('setup may run several times at once, and gives back the right to act as the owner', async () => {
  const url = cluster.url('provider', 'postgres');
  await withClient(url, (c) => c.query('GRANT flicker_owner TO CURRENT_USER WITH SET TRUE'));
  await Promise.all([setup(url), setup(url), setup(url)]);
  await expect(withClient(url, (c) => c.query('SET ROLE flicker_owner'))).rejects.toMatchObject({
    code: '42501',
  });
});

test('setup refuses a database that belongs to someone else', async () => {
  const admin = (statement: string) =>
    withClient(cluster.url('postgres', 'postgres'), (c) => c.query(statement));
  await admin('ALTER DATABASE flicker_control OWNER TO provider');
  await expect(setup(cluster.url('provider', 'postgres'))).rejects.toThrow('someone else');
  await admin('ALTER DATABASE flicker_control OWNER TO flicker_owner');
});

test('setup refuses a role that has too many rights', async () => {
  const admin = (sql: string) =>
    withClient(cluster.url('postgres', 'postgres'), (c) => c.query(sql));
  await admin('ALTER ROLE flicker_jobs BYPASSRLS');
  await expect(setup(cluster.url('provider', 'postgres'))).rejects.toThrow('too many rights');
  await admin('ALTER ROLE flicker_jobs NOBYPASSRLS');
});

test('a superuser may not migrate', async () => {
  await expect(migrate(cluster.url('postgres', 'data'), MIGRATIONS.data)).rejects.toThrow(
    'must not run as a superuser',
  );
});

test('a lower number that arrives later is still applied', async () => {
  file('0020_two.sql', 'CREATE TABLE two ()');
  expect(await migrate(owner(), dir)).toEqual(['0020_two.sql']);
  file('0010_one.sql', 'CREATE TABLE one ()');
  expect(await migrate(owner(), dir)).toEqual(['0010_one.sql']);
});

test('two at once apply each file once', async () => {
  file('0001_one.sql', 'CREATE TABLE one ()');
  const done = await Promise.all([migrate(owner(), dir), migrate(owner(), dir)]);
  expect(done.flat()).toEqual(['0001_one.sql']);
});

test('a failed file leaves nothing behind', async () => {
  file('0001_one.sql', 'CREATE TABLE one (); SELECT 1 / 0');
  await expect(migrate(owner(), dir)).rejects.toThrow('Migration failed: 0001_one.sql');
  file('0001_one.sql', 'CREATE TABLE one ()');
  expect(await migrate(owner(), dir)).toEqual(['0001_one.sql']);
});

test('a changed or missing file stops everything', async () => {
  file('0001_one.sql', 'CREATE TABLE one ()');
  await migrate(owner(), dir);
  file('0001_one.sql', 'CREATE TABLE one (id int)');
  await expect(migrate(owner(), dir)).rejects.toThrow('Changed after it was applied');
  rmSync(join(dir, '0001_one.sql'));
  await expect(migrate(owner(), dir)).rejects.toThrow('Applied but missing');
});

test('names and numbers must be clear', () => {
  file('0001_one.sql', '');
  file('0001_two.sql', '');
  expect(() => readMigrations(dir)).toThrow('Two migrations are numbered 0001');
  rmSync(join(dir, '0001_two.sql'));
  file('two.sql', '');
  expect(() => readMigrations(dir)).toThrow('Not a migration name');
});

test('multi-directory migrations sort by number, ignore .gitkeep, and refuse clashes', async () => {
  const other = join(dir, 'other');
  const base = join(dir, 'base');
  mkdirSync(base);
  mkdirSync(other);
  writeFileSync(join(base, '.gitkeep'), '');
  writeFileSync(join(base, '0002_two.sql'), 'CREATE TABLE two ()');
  writeFileSync(join(other, '0001_one.sql'), 'CREATE TABLE one ()');

  expect(readMigrations([base, other]).map((m) => m.name)).toEqual([
    '0001_one.sql',
    '0002_two.sql',
  ]);
  expect(await migrate(owner(), [base, other])).toEqual(['0001_one.sql', '0002_two.sql']);

  writeFileSync(join(other, '0002_clash.sql'), '');
  expect(() => readMigrations([base, other])).toThrow('Two migrations are numbered 0002');
  rmSync(join(other, '0002_clash.sql'));

  writeFileSync(join(other, '0002_two.sql'), '');
  expect(() => readMigrations([base, other])).toThrow('Two migrations are named 0002_two.sql');
});

test('discoverDockMigrationDirs finds sorted dock migration folders and skips fixtures', () => {
  const alpha = join(dir, 'docks', 'alpha', 'db', 'migrations');
  const beta = join(dir, 'docks', 'beta', 'db', 'migrations');
  const fixture = join(dir, 'docks', '__fixtures__', 'db', 'migrations');
  mkdirSync(alpha, { recursive: true });
  mkdirSync(beta, { recursive: true });
  mkdirSync(fixture, { recursive: true });
  expect(discoverDockMigrationDirs(dir)).toEqual([alpha, beta]);
});

test('rejects symlinked dock migration dirs and symlinked sql files', () => {
  const outside = join(dir, 'outside');
  const dockDb = join(dir, 'docks', 'sym', 'db');
  mkdirSync(outside, { recursive: true });
  mkdirSync(dockDb, { recursive: true });
  symlinkSync(outside, join(dockDb, 'migrations'));
  expect(() => discoverDockMigrationDirs(dir)).toThrow('must not be a symlink');

  const outsideSql = join(outside, '0001_ext.sql');
  writeFileSync(outsideSql, 'SELECT 1');
  const realMig = join(dir, 'real-mig');
  mkdirSync(realMig);
  symlinkSync(outsideSql, join(realMig, '0001_ext.sql'));
  expect(() => readMigrations(realMig)).toThrow('not a symlink');
});

test('a file that would end its own transaction is refused before anything runs', async () => {
  file('0001_one.sql', 'CREATE TABLE one ()');
  file('0002_two.sql', 'CREATE TABLE two (); COMMIT; SELECT 1 / 0');
  await expect(migrate(owner(), dir)).rejects.toThrow('0002_two.sql must not use COMMIT');
  file('0002_two.sql', 'CREATE TABLE two ()');
  expect(await migrate(owner(), dir)).toEqual(['0001_one.sql', '0002_two.sql']);
});

test.each([
  ['commit', 'COMMIT'],
  ['SELECT 1;\n-- note\n/* a /* nested */ note */ Rollback;', 'ROLLBACK'],
  ['BEGIN; SELECT 1', 'BEGIN'],
  ['START TRANSACTION', 'START'],
  ['SELECT 1; END', 'END'],
  ['ABORT', 'ABORT'],
  ['SAVEPOINT a', 'SAVEPOINT'],
  ['RELEASE a', 'RELEASE'],
  [`PREPARE TRANSACTION 'x'`, 'PREPARE TRANSACTION'],
  // Text that seems to hide the command, but does not.
  [`SELECT 'it''s'; COMMIT`, 'COMMIT'],
  [`SELECT '\\'; COMMIT; --'`, 'COMMIT'],
  [`SELECT E'\\''; COMMIT; --'`, 'COMMIT'],
  ['SELECT 1 AS a$b$; COMMIT; SELECT 2 AS c$b$', 'COMMIT'],
  ['SELECT $a$ $$ $a$; COMMIT', 'COMMIT'],
  ['CREATE FUNCTION f() RETURNS int BEGIN ATOMIC SELECT 1; END; COMMIT', 'COMMIT'],
  ['SELECT 1; -- note\rCOMMIT', 'COMMIT'],
  [`SELECT E'a' -- note\n -- more\n '\\''; COMMIT; --'`, 'COMMIT'],
  ['SELECT begin atomic FROM one; COMMIT', 'COMMIT'],
  ['CREATE TABLE two AS SELECT begin atomic FROM one; COMMIT', 'COMMIT'],
])('finds the transaction command in %j', (sql, command) => {
  expect(transactionCommand(sql)).toBe(command);
});

test.each([
  'DO $$ BEGIN PERFORM 1; END $$;',
  'DO $do$ BEGIN PERFORM $$x$$; END $do$;',
  `INSERT INTO one VALUES ('a; COMMIT; b'); -- ; COMMIT;`,
  'SELECT 1 AS "x; COMMIT; y"; /* ; COMMIT; */',
  'PREPARE p AS SELECT 1',
  'CREATE OR REPLACE PROCEDURE f() BEGIN ATOMIC SELECT 1; END',
  `SELECT 'a'\n'; COMMIT; '`,
  'CREATE TABLE one (a int); ALTER TABLE one ADD COLUMN "commit" int',
  'CREATE FUNCTION f(a int) RETURNS int BEGIN ATOMIC SELECT CASE a WHEN 1 THEN 2 END; SELECT 3; END;',
])('allows %j', (sql) => {
  expect(transactionCommand(sql)).toBeUndefined();
});
