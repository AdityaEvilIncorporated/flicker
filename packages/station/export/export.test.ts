import { readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { data, discoverDockMigrationDirs, type Database, type Tx } from '@flicker/db';
import { testDatabases, withClient } from '@flicker/db/testing';
import { getTableConfig } from 'drizzle-orm/pg-core';
import { strFromU8, unzipSync } from 'fflate';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { createTestRestaurants } from '../activity/testing';
import { buildExport, CONTROL_LEFT_OUT, isSecretColumn, LEFT_OUT } from './build';
import { csvCell } from './csv';
import { mountExport } from './index';

vi.setConfig({ testTimeout: 20_000 });

// Every dock's tables too, found by themselves.
const cluster = testDatabases({ extraDataMigrationDirs: discoverDockMigrationDirs() });
let world: ReturnType<typeof createTestRestaurants>;
beforeAll(() => {
  world = createTestRestaurants(cluster);
  mountExport(world.app, world);
});
afterAll(() => world.close());

const superuser = <T extends object>(sql: string, values: unknown[] = []) =>
  withClient(
    cluster.url('postgres', 'data'),
    async (c) => (await c.query<T & Record<string, unknown>>(sql, values)).rows,
  );
const open = (zip: Uint8Array) =>
  Object.fromEntries(
    Object.entries(unzipSync(zip)).map(([name, bytes]) => [name, strFromU8(bytes)]),
  );
const download = async (who: { send(m: string, p: string): Promise<Response> }) => {
  const res = await who.send('POST', '/api/export');
  expect(res.status).toBe(200);
  const bytes = new Uint8Array(await res.arrayBuffer());
  expect(res.headers.get('content-length')).toBe(String(bytes.length));
  return open(bytes);
};
const lines = (file: string | undefined) => (file ?? '').split('\r\n').slice(0, -1);

test('every kind of record is in the download, or left out for a stated reason', async () => {
  const { owner } = await world.restaurant();
  const files = Object.keys(await download(owner));
  // Asked as the superuser, so a table the app may not read is noticed as well.
  const tables = (database: 'control' | 'data') =>
    withClient(cluster.url('postgres', database), async (c) => {
      const { rows } = await c.query<{ name: string }>(
        `SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE c.relkind IN ('r', 'p') AND n.nspname NOT IN ('pg_catalog', 'information_schema')
            AND n.nspname !~ '^pg_' AND n.nspname || '.' || c.relname <> 'app.schema_migrations'`,
      );
      return rows.map((r) => r.name);
    });
  const [control, records] = [await tables('control'), await tables('data')];
  expect(records).toContain('dk_hello_notes');
  const leftOut = [...Object.keys(LEFT_OUT), ...Object.keys(CONTROL_LEFT_OUT)];
  expect([...files, ...leftOut.map((t) => `${t}.csv`)].sort()).toEqual(
    ['READ ME.txt', ...[...control, ...records].map((n) => `${n}.csv`)].sort(),
  );
});

test('row rules are not the only thing that keeps restaurants apart', async () => {
  const [a, b] = [await world.restaurant(), await world.restaurant()];
  await superuser(
    `INSERT INTO dk_hello_notes (tenant_id, id, title)
     VALUES ($1, gen_random_uuid(), 'Mine'), ($2, gen_random_uuid(), 'Theirs')`,
    [a.tenantId, b.tenantId],
  );
  await superuser('ALTER TABLE dk_hello_notes DISABLE ROW LEVEL SECURITY');
  try {
    const notes = (await download(a.owner))['dk_hello_notes.csv'];
    expect(notes).toContain('Mine');
    expect(notes).not.toContain('Theirs');
  } finally {
    await superuser('ALTER TABLE dk_hello_notes ENABLE ROW LEVEL SECURITY');
  }
});

test('every column is there except keys', async () => {
  const { owner } = await world.restaurant();
  const files = await download(owner);
  const missing: string[] = [];
  for (const table of Object.values(data)) {
    const { name, columns } = getTableConfig(table);
    if (Object.hasOwn(LEFT_OUT, name)) continue;
    const header = lines(files[`${name}.csv`])[0]?.replace('\uFEFF', '').split(',');
    missing.push(
      ...columns.filter((c) => !header?.includes(c.name)).map((c) => `${name}.${c.name}`),
    );
  }
  expect(missing.filter((c) => !c.endsWith('.tenant_id')).sort()).toEqual([
    'devices.token_hash',
    'diner_visits.token_hash',
    'staff.pin_hash',
    'staff_sessions.token_hash',
  ]);
  for (const name of ['webhook_secret', 'token', 'password', 'api_token_encrypted']) {
    expect(isSecretColumn(name)).toBe(true);
  }
  expect(isSecretColumn('phone')).toBe(false);
});

test('holds this restaurant’s records as they are, and nothing of another’s', async () => {
  const [a, b] = [await world.restaurant(), await world.restaurant()];
  await superuser(
    `INSERT INTO outlets (tenant_id, id, name, created_at) VALUES
       ($1, gen_random_uuid(), 'पुणे, "Main" road', '2026-01-04T18:30:00Z'),
       ($2, gen_random_uuid(), 'Their secret branch', now())`,
    [a.tenantId, b.tenantId],
  );
  await superuser(
    `INSERT INTO dk_hello_notes (tenant_id, id, title)
     SELECT $1, gen_random_uuid(), 'Note ' || n FROM generate_series(1, 1200) n`,
    [a.tenantId],
  );
  await withClient(cluster.url('postgres', 'control'), (c) =>
    c.query(
      `INSERT INTO tenant_docks (tenant_id, dock_id, approved)
       VALUES ($1, 'my-dock', true), ($2, 'their-dock', true)`,
      [a.tenantId, b.tenantId],
    ),
  );
  const files = await download(a.owner);
  expect(lines(files['tenants.csv'])).toHaveLength(2);
  expect(files['tenants.csv']).toContain('Cafe');
  expect(files['tenant_docks.csv']).toContain('my-dock,t');
  expect(files['tenant_docks.csv']).not.toContain('their-dock');
  expect(lines(files['dk_hello_notes.csv'])).toHaveLength(1201);
  expect(new Set(lines(files['dk_hello_notes.csv'])).size).toBe(1201);
  expect(files['outlets.csv']).toContain('"पुणे, ""Main"" road",2026-01-05 00:00:00+05:30');
  expect(files['staff.csv']).toContain('The owner');
  // The download itself is in the log that it holds.
  expect(files['activity_log.csv']).toContain('export.started');

  const everything = Object.values(files).join('\n');
  expect(everything).not.toContain('Their secret branch');
  for (const id of [b.tenantId, ...Object.values(b.people)]) expect(everything).not.toContain(id);
  const [hashes] = await superuser<{ pin: string; token: string }>(
    `SELECT (SELECT pin_hash FROM staff WHERE id = $1) AS pin`,
    [a.people.owner],
  );
  expect(hashes?.pin.length).toBeGreaterThan(20);
  expect(everything).not.toContain(hashes?.pin);
});

test('shows one moment: what is saved halfway through does not appear', async () => {
  const { tenantId } = await world.restaurant();
  let reads = 0;
  const addHalfway = async () => {
    if (++reads !== 6) return;
    await superuser(
      `INSERT INTO staff (tenant_id, id, name, role, pin_hash)
       VALUES ($1, gen_random_uuid(), 'Came later', 'waiter', 'x')`,
      [tenantId],
    );
    await superuser(
      `INSERT INTO outlets (tenant_id, id, name) VALUES ($1, gen_random_uuid(), 'Came later')`,
      [tenantId],
    );
  };
  const slow = (snapshot: boolean): Database => ({
    ...world.dataDb,
    withTenant: (session, work) =>
      world.dataDb.withTenant(
        session,
        (tx) =>
          work(
            new Proxy(tx, {
              get(target, key) {
                if (key !== 'execute') return Reflect.get(target, key, target) as unknown;
                return async (...args: Parameters<Tx['execute']>) => {
                  await addHalfway();
                  return target.execute(...args);
                };
              },
            }),
          ),
        { snapshot },
      ),
  });
  const build = async (snapshot: boolean) => {
    reads = 0;
    const { file, size } = await buildExport(
      { ...world.databases, data: slow(snapshot) },
      { tenantId },
    );
    try {
      const bytes = new Uint8Array(size);
      await file.read(bytes, 0, size, 0);
      return open(bytes);
    } finally {
      await file.close();
    }
  };
  expect(Object.values(await build(true)).join()).not.toContain('Came later');
  expect(reads).toBeGreaterThan(6);
  // Without the snapshot the same test does find the row, so it can fail.
  expect(Object.values(await build(false)).join()).toContain('Came later');
});

describe('who may download', () => {
  test('owners only, by email or by PIN', async () => {
    const { till, byEmail } = await world.restaurant();
    for (const role of ['manager', 'waiter'] as const) {
      expect((await (await till(role)).send('POST', '/api/export')).status).toBe(403);
    }
    await download(await till('owner'));
    await download(byEmail());
  });

  test('one at a time, and no file is left behind', async () => {
    const [a, b] = [await world.restaurant(), await world.restaurant()];
    const answers = await Promise.all([
      a.owner.send('POST', '/api/export'),
      b.owner.send('POST', '/api/export'),
    ]);
    expect(answers.map((r) => r.status).sort()).toEqual([200, 503]);
    for (const answer of answers) await answer.arrayBuffer();
    await download(b.owner);
    expect(readdirSync(tmpdir()).filter((f) => f.startsWith('export-'))).toEqual([]);
  });
});

test.each([
  ['=HYPERLINK("http://x")', true, `"'=HYPERLINK(""http://x"")"`],
  ['@SUM(A1)', true, `'@SUM(A1)`],
  ['+91 98765 00000', true, '+91 98765 00000'],
  ['-500', false, '-500'],
  ['two\nlines', true, '"two\nlines"'],
  [null, true, ''],
])('the cell %j is safe to open', (value, isText, expected) => {
  expect(csvCell(value, isText)).toBe(expected);
});
