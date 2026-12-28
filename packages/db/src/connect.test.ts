import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { outlets } from './data';
import { tenantMembers, tenants } from './control';
import { openDatabase, type Database, type Tx } from './connect';
import { ROLES } from './setup';
import { testDatabases, withClient } from './testing';

const cluster = testDatabases();
const a = { tenantId: randomUUID() };
const b = { tenantId: randomUUID() };
const user = { userId: randomUUID() };
let app: Database, jobs: Database, appControl: Database, auth: Database, jobsControl: Database;

beforeAll(async () => {
  // One connection each, so every transaction reuses the one before it.
  const open = (role: keyof typeof ROLES, name: 'control' | 'data') =>
    openDatabase(cluster.url(role, name), { max: 1 });
  app = open('flicker_app', 'data');
  jobs = open('flicker_jobs', 'data');
  appControl = open('flicker_app', 'control');
  auth = open('flicker_auth', 'control');
  jobsControl = open('flicker_jobs', 'control');
  // No role may create restaurants yet, so the superuser makes them up.
  await withClient(cluster.url('postgres', 'control'), async (c) => {
    const otherUserId = randomUUID();
    await c.query(`INSERT INTO tenants (id, name) VALUES ($1, 'A'), ($2, 'B')`, [
      a.tenantId,
      b.tenantId,
    ]);
    await c.query(
      `INSERT INTO auth_users (id, email, email_verified, name)
       VALUES ($1, 'owner-a@example.com', true, 'Owner A'),
              ($2, 'owner-b@example.com', true, 'Owner B')`,
      [user.userId, otherUserId],
    );
    await c.query('INSERT INTO tenant_members (tenant_id, user_id) VALUES ($1, $2), ($3, $4)', [
      a.tenantId,
      user.userId,
      b.tenantId,
      otherUserId,
    ]);
  });
  for (const s of [a, b]) {
    await app.withTenant(s, (tx) =>
      tx.insert(outlets).values({ ...s, id: randomUUID(), name: 'Main' }),
    );
  }
});
afterAll(() => Promise.all([app, jobs, appControl, auth, jobsControl].map((d) => d.close())));

const outletOwners = (tx: Tx) => tx.select({ tenantId: outlets.tenantId }).from(outlets);
/** Drizzle wraps errors; the code is on the cause (L-033). */
const refused = { cause: { code: '42501' } };

describe('transactions', () => {
  test('work beside an inner transaction saves nothing, however it is timed', async () => {
    const s = { tenantId: randomUUID() };
    const add = (tx: Tx, name: string) =>
      tx.insert(outlets).values({ ...s, id: randomUUID(), name });
    const pause = () => new Promise((r) => setTimeout(r, 20));
    const beside = [
      // A query beside one that is undone.
      (tx: Tx) => [
        tx.transaction(async (inner) => {
          await pause();
          await add(inner, 'inner');
          throw new Error('undone');
        }),
        pause().then(() => add(tx, 'outer')),
      ],
      // Two inner ones.
      (tx: Tx) => [
        tx.transaction(async (inner) => {
          await add(inner, 'one');
          await pause();
          throw new Error('undone');
        }),
        tx.transaction((inner) => add(inner, 'two')),
      ],
      // One that is left open inside another.
      (tx: Tx) => [
        tx.transaction(async (inner) => {
          inner.transaction(() => pause()).catch(() => undefined);
          await add(inner, 'outer');
        }),
      ],
    ];
    for (const work of beside) {
      const saved = app.withTenant(s, async (tx) => void (await Promise.allSettled(work(tx))));
      await expect(saved).rejects.toMatchObject({
        cause: { message: expect.stringContaining('beside an inner transaction') },
      });
      expect(await app.withTenant(s, outletOwners)).toEqual([]);
    }
  });

  test('inner transactions one after another, and inside each other, work', async () => {
    const s = { tenantId: randomUUID() };
    const add = (tx: Tx, name: string) =>
      tx.insert(outlets).values({ ...s, id: randomUUID(), name });
    await app.withTenant(s, async (tx) => {
      await tx.transaction(async (inner) => {
        await add(inner, 'kept');
        const undone = inner.transaction(async (deeper) => {
          await add(deeper, 'undone');
          throw new Error('undone');
        });
        await expect(undone).rejects.toThrow('undone');
        await add(inner, 'kept');
      });
      await add(tx, 'kept');
    });
    const rows = await app.withTenant(s, (tx) => tx.select({ name: outlets.name }).from(outlets));
    expect(rows.map((r) => r.name)).toEqual(['kept', 'kept', 'kept']);
  });

  test('a snapshot does not see what is saved meanwhile, and cannot change anything', async () => {
    const other = openDatabase(cluster.url('flicker_app', 'data'), { max: 1 });
    const add = (db: Database) =>
      db.withTenant(a, (tx) =>
        tx.insert(outlets).values({ ...a, id: randomUUID(), name: 'Added meanwhile' }),
      );
    const seen = async (snapshot: boolean) =>
      app.withTenant(
        a,
        async (tx) => {
          const before = (await outletOwners(tx)).length;
          await add(other);
          return (await outletOwners(tx)).length - before;
        },
        { snapshot },
      );
    try {
      expect(await seen(true)).toBe(0);
      expect(await seen(false)).toBe(1);
      await expect(
        app.withTenant(a, (tx) => tx.delete(outlets), { snapshot: true }),
      ).rejects.toMatchObject({ cause: { code: '25006' } });
      // The next transaction on the same connection can change things again.
      await add(app);
    } finally {
      await other.close();
      await withClient(cluster.url('postgres', 'data'), (c) =>
        c.query(`DELETE FROM outlets WHERE name = 'Added meanwhile'`),
      );
    }
  });

  test('each one sees only its own restaurant', async () => {
    expect(await app.withTenant(a, outletOwners)).toEqual([a]);
    expect(await app.withTenant(b, outletOwners)).toEqual([b]);
    expect(await app.withoutTenant(outletOwners)).toEqual([]);
  });

  test('side by side ones do not mix', async () => {
    const many = openDatabase(cluster.url('flicker_app', 'data'), { max: 4 });
    const asked = Array.from({ length: 40 }, (_, i) => (i % 2 ? a : b));
    const seen = await Promise.all(asked.map((s) => many.withTenant(s, outletOwners)));
    await many.close();
    expect(seen).toEqual(asked.map((s) => [s]));
  });

  test('an error undoes everything and the next one still works', async () => {
    const id = randomUUID();
    const failing = app.withTenant(a, async (tx) => {
      await tx.insert(outlets).values({ ...a, id, name: 'Second' });
      throw new Error('stop');
    });
    await expect(failing).rejects.toThrow('stop');
    expect(await app.withTenant(b, outletOwners)).toEqual([b]);
    const left = await app.withTenant(a, (tx) =>
      tx.select().from(outlets).where(eq(outlets.id, id)),
    );
    expect(left).toEqual([]);
  });

  test('an inner transaction keeps the restaurant', async () => {
    const seen = await app.withTenant(a, async (tx) => {
      await tx.transaction((inner) => inner.select().from(outlets));
      return outletOwners(tx);
    });
    expect(seen).toEqual([a]);
  });

  test('one that ended cannot be used again', async () => {
    let kept: Tx | undefined;
    await app.withTenant(a, async (tx) => void (kept = tx));
    await expect(outletOwners(kept as Tx)).rejects.toMatchObject({
      cause: { message: 'This transaction has already ended' },
    });
  });

  test('a failed query that was caught is never reported as saved', async () => {
    const id = randomUUID();
    const add = (tx: Tx, name: string) => tx.insert(outlets).values({ ...a, id, name });
    const saving = app.withTenant(a, async (tx) => {
      await add(tx, 'First');
      await add(tx, 'Same id').catch(() => undefined);
      return 'saved';
    });
    await expect(saving).rejects.toMatchObject({
      cause: { message: 'Nothing was saved, because a query in this transaction failed' },
    });

    // The right way: an inner transaction keeps the rest.
    await app.withTenant(a, async (tx) => {
      await add(tx, 'First');
      await tx.transaction((inner) => add(inner, 'Same id')).catch(() => undefined);
    });
    const kept = await app.withTenant(a, (tx) =>
      tx.delete(outlets).where(eq(outlets.id, id)).returning({ name: outlets.name }),
    );
    expect(kept).toEqual([{ name: 'First' }]);
  });

  test('a connection closed by Postgres fails one call, not the server', async () => {
    const killed = app.withTenant(a, async (tx) => {
      const { rows } = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`);
      await withClient(cluster.url('postgres', 'data'), (c) =>
        c.query('SELECT pg_terminate_backend($1)', [rows[0]?.pid]),
      );
      await new Promise((resolve) => setTimeout(resolve, 100));
      return outletOwners(tx);
    });
    await expect(killed).rejects.toThrow();
    expect(await app.withTenant(a, outletOwners)).toEqual([a]);
  });

  test('a restaurant id must be an id', async () => {
    await expect(app.withTenant({ tenantId: '' }, outletOwners)).rejects.toThrow();
  });
});

describe('roles', () => {
  test('are all limited', async () => {
    const { rows } = await withClient(cluster.url('postgres', 'postgres'), (c) =>
      c.query(`SELECT rolname FROM pg_roles WHERE rolname LIKE 'flicker\\_%'
                 AND NOT (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb) ORDER BY 1`),
    );
    expect(rows.map((r) => r.rolname)).toEqual(Object.keys(ROLES).sort());
  });

  test('the app reads its own restaurant and nothing about members', async () => {
    const seen = await appControl.withTenant(a, (tx) =>
      tx.select({ id: tenants.id }).from(tenants),
    );
    expect(seen).toEqual([{ id: a.tenantId }]);
    await expect(
      appControl.withTenant(a, (tx) => tx.select().from(tenantMembers)),
    ).rejects.toMatchObject(refused);
  });

  test('sign-in sees only what the person belongs to, and no restaurant data', async () => {
    const seen = await auth.withUser(user, async (tx) => ({
      members: await tx.select({ tenantId: tenantMembers.tenantId }).from(tenantMembers),
      names: await tx.select({ name: tenants.name }).from(tenants),
    }));
    expect(seen).toEqual({ members: [a], names: [{ name: 'A' }] });
    expect(await auth.withoutTenant((tx) => tx.select({ id: tenants.id }).from(tenants))).toEqual(
      [],
    );

    await expect(
      withClient(cluster.url('flicker_auth', 'data'), (c) => c.query('SELECT 1')),
    ).rejects.toMatchObject({ code: '42501' });

    for (const role of ['flicker_app', 'flicker_jobs'] as const) {
      await withClient(cluster.url(role, 'control'), async (c) => {
        for (const table of [
          'auth_users',
          'auth_sessions',
          'auth_accounts',
          'auth_verifications',
          'auth_two_factors',
        ]) {
          await expect(
            c.query(`SELECT 1 FROM ${table}`),
            `${role}: ${table}`,
          ).rejects.toMatchObject({ code: '42501' });
        }
      });
    }
  });

  test('jobs list restaurant ids, then enter one at a time and cannot change outlets', async () => {
    const ids = await jobsControl.withoutTenant((tx) =>
      tx.select({ id: tenants.id }).from(tenants),
    );
    expect(ids.map((r) => r.id).sort()).toEqual([a.tenantId, b.tenantId].sort());
    await expect(
      jobsControl.withoutTenant((tx) => tx.select({ name: tenants.name }).from(tenants)),
    ).rejects.toMatchObject(refused);

    expect(await jobs.withoutTenant(outletOwners)).toEqual([]);
    expect(await jobs.withTenant(a, outletOwners)).toEqual([a]);
    await expect(jobs.withTenant(a, (tx) => tx.delete(outlets))).rejects.toMatchObject(refused);
  });

  test('nobody but the owner can change tables or make temporary ones', async () => {
    for (const role of ['flicker_app', 'flicker_jobs'] as const) {
      await withClient(cluster.url(role, 'data'), async (c) => {
        for (const statement of [
          'CREATE TABLE x ()',
          'CREATE TEMP TABLE x ()',
          'ALTER TABLE outlets DISABLE ROW LEVEL SECURITY',
          'SET ROLE flicker_owner',
          'SELECT * FROM app.schema_migrations',
          `SELECT app.protect('outlets')`,
        ]) {
          await expect(c.query(statement), `${role}: ${statement}`).rejects.toMatchObject({
            code: '42501',
          });
        }
      });
    }
  });

  test('the owner of the tables is held by the row rules too', async () => {
    await withClient(cluster.url('flicker_owner', 'data'), async (c) => {
      expect((await c.query('SELECT 1 FROM outlets')).rowCount).toBe(0);
    });
  });
});
