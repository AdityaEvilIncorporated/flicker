import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { cp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROLES, setup } from '@flicker/db';
import { startCluster, testDatabases, type TestCluster } from '@flicker/db/testing';
import { mountCustomers } from '@flicker/station/customers';
import { createTestRestaurants } from '@flicker/station/testing';
import { generateX25519Identity, identityToRecipient } from 'age-encryption';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { prune, runBackup, type BackupOptions } from './backup';
import { decrypterFor, encrypterFor } from './crypt';
import { listTime, readDeleted, saveDeleted, type DeletedList } from './deleted';
import { withClient } from './postgres';
import { restoreBackup } from './restore';
import { createBackupRole } from './role';

// PIN checks are slow on purpose, and so is a restore.
vi.setConfig({ testTimeout: 60_000 });

const NAME = 'Marker Person 5520';
const DAY = 24 * 60 * 60_000;

/** The same as for backup.test.ts. */
const hasTools = spawnSync('pg_dump', ['--version']).status === 0;
const needed = process.env['GITHUB_ACTIONS'] === 'true';

describe.skipIf(!hasTools && !needed)('deleted customers', () => {
  const source = testDatabases();
  const folder = mkdtempSync(join(tmpdir(), 'deleted-test-'));
  const lists = join(folder, 'deleted');
  let world: ReturnType<typeof createTestRestaurants>;
  let here: Awaited<ReturnType<typeof world.restaurant>>;
  let other: Awaited<ReturnType<typeof world.restaurant>>;
  let identity: string;
  let options: BackupOptions;
  const clusters: TestCluster[] = [];

  type Shop = typeof here;
  let nextPhone = 9_000_055_000;
  const add = async (shop: Shop, name = NAME) => {
    const id = randomUUID();
    const phone = String(nextPhone++);
    const res = await shop.owner.send('POST', '/api/customers', { id, name, phone });
    expect(res.status).toBe(201);
    return id;
  };
  const remove = async (shop: Shop, id: string) => {
    const res = await shop.owner.send('POST', `/api/customers/${id}/delete`);
    expect(res.status).toBe(200);
  };
  const save = (directory: string, more: { always?: boolean; now?: () => number } = {}) =>
    saveDeleted({
      url: options.urls.flicker_data,
      recipient: options.recipient,
      directory,
      ...more,
    });
  const read = (directory: string, since = '2026-01-01T00:00:00.000Z', key = identity) =>
    readDeleted({ directory, identity: key, since });
  const rows = (cluster: TestCluster, sql: string, values: unknown[] = []) =>
    withClient(
      cluster.url('postgres', 'data'),
      async (c) => (await c.query<Record<string, unknown>>(sql, values)).rows,
    );
  const LOGINS = [...Object.keys(ROLES), 'flicker_backup'];
  /** 'in', or the code of the refusal. */
  const signIn = (cluster: TestCluster, role: string) =>
    withClient(
      cluster
        .url('postgres', /_(admin|auth)$/.test(role) ? 'control' : 'data')
        .replace('postgres@', `${role}@`),
      async (c) => (await c.query('SELECT 1')).rowCount === 1 && 'in',
    ).catch((err: { code?: string }) => err.code);
  /** Those of these customers that the app can still read with a name. */
  const asApp = (cluster: TestCluster, ids: string[]) =>
    withClient(cluster.url('flicker_app', 'data'), async (c) => {
      const found: unknown[] = [];
      for (const { tenantId } of [here, other]) {
        await c.query(`SELECT set_config('app.tenant_id', $1, false)`, [tenantId]);
        const { rows } = await c.query(
          'SELECT id FROM customers WHERE id = ANY ($1) AND name IS NOT NULL',
          [ids],
        );
        found.push(...rows);
      }
      return found;
    });
  const CUSTOMER = 'SELECT to_jsonb(c) AS c FROM customers c WHERE id = $1';

  beforeAll(async () => {
    world = createTestRestaurants(source);
    mountCustomers(world.app, world);
    [here, other] = [await world.restaurant(), await world.restaurant()];
    await createBackupRole(source.url('postgres', 'postgres'));
    const url = (database: 'control' | 'data') =>
      source.url('postgres', database).replace('postgres@', 'flicker_backup@');
    identity = await generateX25519Identity();
    options = {
      urls: { flicker_control: url('control'), flicker_data: url('data') },
      recipient: await identityToRecipient(identity),
      directory: join(folder, 'backups'),
    };
  }, 90_000);
  afterAll(async () => {
    await world?.close();
    await Promise.all(clusters.map((c) => c.stop()));
    rmSync(folder, { recursive: true, force: true });
  }, 30_000);

  test('one deleted after the backup is not in the restored copy, and nobody else is touched', async () => {
    const before = await add(here);
    await remove(here, before);
    const [gone, stays] = [await add(here), await add(here, 'Someone Else')];
    const elsewhere = await add(other);
    const goneToo = await add(other);
    const saved = await runBackup(options);
    const added = await add(here);
    for (const id of [gone, added]) await remove(here, id);
    await remove(other, goneToo);

    const empty = await startCluster();
    clusters.push(empty);
    const restore = () =>
      restoreBackup({ url: empty.url('postgres', 'postgres'), identity, folder: saved, lists });
    const nothingRestored = async () =>
      expect(
        await withClient(
          empty.url('postgres', 'postgres'),
          async (c) =>
            (await c.query(`SELECT 1 FROM pg_database WHERE datname LIKE 'flicker%'`)).rowCount,
        ),
      ).toBe(0);

    // No list, an empty folder, and one that ends before the backup.
    await expect(restore()).rejects.toThrow('The list of deleted customers is not in');
    mkdirSync(lists);
    await expect(restore()).rejects.toThrow('The list of deleted customers is not in');
    await save(lists, { now: () => Date.now() - DAY });
    await expect(restore()).rejects.toThrow('is older than the backup');
    await nothingRestored();

    await save(lists, { always: true });
    // Meanwhile the app keeps trying, and must never read somebody who was deleted.
    let done = false;
    const seen: unknown[] = [];
    let refused = 0;
    const polling = (async () => {
      const locked = `SELECT 1 FROM pg_roles WHERE rolname = 'flicker_app' AND NOT rolcanlogin`;
      const isLocked = () =>
        withClient(
          empty.url('postgres', 'postgres'),
          async (c) => (await c.query(locked)).rowCount === 1,
        );
      while (!done && !(await isLocked()));
      while (!done) {
        try {
          seen.push(...(await asApp(empty, [gone, goneToo])));
        } catch {
          refused += 1;
        }
      }
    })();
    const report = await restore().finally(() => (done = true));
    await polling;
    expect(refused).toBeGreaterThan(0);
    expect(seen).toEqual([]);
    expect(report.problems).toEqual([]);
    expect(report.deletedAgain).toBe(2);
    // Exactly as the app left them, so a new personal field cannot be forgotten here.
    for (const id of [before, gone, goneToo, stays, elsewhere]) {
      expect(await rows(empty, CUSTOMER, [id])).toEqual(await rows(source, CUSTOMER, [id]));
    }
    expect(await rows(empty, CUSTOMER, [added])).toEqual([]);
    expect(await rows(empty, 'SELECT id FROM customers WHERE name = $1', [NAME])).toEqual([
      { id: elsewhere },
    ]);
    // Nor in the old copies of the changed rows, and the log says why they are gone.
    await rows(empty, 'CREATE EXTENSION pgstattuple');
    expect(
      await rows(empty, `SELECT dead_tuple_count::int AS dead FROM pgstattuple('customers')`),
    ).toEqual([{ dead: 0 }]);
    expect(
      await rows(
        empty,
        `SELECT tenant_id, record_id, actor_kind, details FROM activity_log
          WHERE action = 'customer.deleted' AND record_id <> $1 ORDER BY record_id`,
        [before],
      ),
    ).toEqual(
      [
        { tenant_id: here.tenantId, record_id: gone },
        { tenant_id: other.tenantId, record_id: goneToo },
      ]
        .map((r) => ({ ...r, actor_kind: 'platform', details: { afterRestore: true } }))
        .sort((a, b) => (a.record_id < b.record_id ? -1 : 1)),
    );
    for (const role of LOGINS) expect(await signIn(empty, role)).toBe('in');
  });

  test('a restore that breaks off after loading leaves everybody out', async () => {
    const id = await add(here);
    const saved = await runBackup({ ...options, directory: join(folder, 'broken-off') });
    await remove(here, id);
    const directory = join(folder, 'broken-off-lists');
    await save(directory);
    const empty = await startCluster();
    clusters.push(empty);

    // Loads everything, and then says that the second database failed.
    const tools = join(folder, 'tools');
    mkdirSync(tools);
    const real = spawnSync('sh', ['-c', 'command -v pg_restore'], { encoding: 'utf8' });
    await writeFile(
      join(tools, 'pg_restore'),
      `#!/bin/sh
# A newer version ends with 1 over something harmless, so its own answer is passed on.
'${real.stdout.trim()}' "$@"
code=$?
[ -e '${tools}/first' ] && { echo 'pg_restore: error: made up' >&2; exit 1; }
touch '${tools}/first'
exit $code
`,
      { mode: 0o755 },
    );
    vi.stubEnv('PATH', `${tools}:${process.env['PATH']}`);
    try {
      await expect(
        restoreBackup({
          url: empty.url('postgres', 'postgres'),
          identity,
          folder: saved,
          lists: directory,
        }),
      ).rejects.toThrow('made up');
    } finally {
      vi.unstubAllEnvs();
    }
    // The customer is there, so nobody may get in, not even after what an install does first.
    expect(await rows(empty, 'SELECT name FROM customers WHERE id = $1', [id])).toEqual([
      { name: NAME },
    ]);
    for (const role of LOGINS) expect(await signIn(empty, role)).toBe('28000');
    await setup(empty.url('postgres', 'postgres'));
    await createBackupRole(empty.url('postgres', 'postgres'));
    for (const role of LOGINS) expect(await signIn(empty, role)).toBe('28000');
  });

  test('a list holds ids only, is encrypted, and is written again only after a deletion', async () => {
    const directory = join(folder, 'changes');
    const id = await add(here);
    await remove(here, id);
    const first = await save(directory);
    if (first === undefined) throw new Error('No list was written');
    expect(await save(directory)).toBeUndefined();
    expect(await save(directory, { always: true })).toBeDefined();
    await remove(here, await add(here));
    expect(await save(directory)).toBeDefined();
    expect(await save(directory)).toBeUndefined();

    const bytes = readFileSync(first);
    expect(bytes.subarray(0, 21).toString()).toBe('age-encryption.org/v1');
    expect(bytes.includes(id)).toBe(false);
    for (const name of readdirSync(directory)) {
      expect(statSync(join(directory, name)).mode & 0o077).toBe(0);
      expect(readFileSync(join(directory, name)).includes(id)).toBe(false);
    }
    const list = JSON.parse(await decrypterFor(identity).decrypt(bytes, 'text')) as DeletedList;
    expect(Object.keys(list).sort()).toEqual(['customers', 'takenAt', 'version']);
    const uuid = expect.stringMatching(/^[0-9a-f-]{36}$/) as string;
    const time = expect.stringMatching(/^[0-9T:.-]+Z$/) as string;
    for (const customer of list.customers) expect(customer).toEqual([uuid, uuid, time]);
    expect(list.customers.map((c) => c[1])).toContain(id);

    // Somebody took the files away: the fingerprint alone does not count as a list.
    for (const name of readdirSync(directory)) if (listTime(name)) rmSync(join(directory, name));
    expect(await save(directory)).toBeDefined();
  });

  test('every list counts, and one that cannot be read stops it', async () => {
    const directory = join(folder, 'read');
    await save(directory);
    const [real = ''] = readdirSync(directory).filter((name) => listTime(name));
    // From before an earlier restore: the newer list does not know this one.
    const lost = [randomUUID(), randomUUID(), '2026-02-01T00:00:00.000000Z'] as const;
    const put = async (name: string, content: string) =>
      writeFile(join(directory, name), await encrypterFor(options.recipient).encrypt(content));
    const old = '2026-02-01T00-00-00Z-00000000.age';
    await put(
      old,
      JSON.stringify({ version: 1, takenAt: '2026-02-01T00:00:00.000Z', customers: [lost] }),
    );
    const list = await read(directory);
    expect(list.customers).toContainEqual(lost);
    expect(list.customers.length).toBeGreaterThan(1);
    expect(list.takenAt.slice(0, 10)).toBe(real.slice(0, 10));

    await expect(read(directory, undefined, await generateX25519Identity())).rejects.toThrow(
      'cannot be read',
    );
    const broken = async (name: string, content: Uint8Array | string) => {
      const copy = join(folder, randomUUID());
      await cp(directory, copy, { recursive: true });
      await writeFile(join(copy, name), content);
      return read(copy);
    };
    const whole = await readFile(join(directory, real));
    await expect(broken(real, whole.subarray(0, -1))).rejects.toThrow('cannot be read');
    await expect(broken(real, '')).rejects.toThrow('cannot be read');
    await expect(broken('half.age_.gstmp', whole)).rejects.toThrow('does not belong');
    const encrypted = (content: string) => encrypterFor(options.recipient).encrypt(content);
    for (const content of [
      '{}',
      '{"version":2}',
      '{"version":1,"takenAt":"2026-02-01T00:00:00.000Z"}',
      '{"version":1,"takenAt":"2026-02-01T00:00:00.000Z","customers":[["a","b","c"]]}',
    ]) {
      await expect(broken(old, await encrypted(content))).rejects.toThrow('cannot be read');
    }
  });

  test('old lists go like old backups, and the newest stays', async () => {
    const directory = join(folder, 'old');
    const now = Date.now();
    for (const days of [50, 40, 36]) {
      await save(directory, { always: true, now: () => now - days * DAY });
    }
    const left = () => readdirSync(directory).filter((name) => listTime(name));
    expect(await prune(directory, now, listTime)).toHaveLength(2);
    expect(left()).toHaveLength(1);
    await save(directory, { always: true });
    await prune(directory, now, listTime);
    expect(left()).toHaveLength(1);
    expect(await save(directory)).toBeUndefined();
  });
});
