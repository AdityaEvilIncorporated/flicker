import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type pg from 'pg';
import { beforeAll, describe, expect, test } from 'vitest';
import { makeSuperadmin } from './superadmin';
import { testDatabases, withClient } from './testing';

const db = testDatabases();
const boss = randomUUID();
const approver = randomUUID();
const helper = randomUUID();
const gone = randomUUID();
const owner = randomUUID();
/** One restaurant is assigned to `helper`, one to nobody, one waits for approval. */
const [assigned, other, waiting] = [randomUUID(), randomUUID(), randomUUID()];

beforeAll(() =>
  withClient(db.url('postgres', 'control'), async (c) => {
    const people: [string, string, object | null][] = [
      [boss, 'admin', { level: 'superadmin', active: true, may_approve: false }],
      [approver, 'admin', { level: 'admin', active: true, may_approve: true }],
      [helper, 'admin', { level: 'admin', active: true, may_approve: false }],
      [gone, 'admin', { level: 'superadmin', active: false, may_approve: true }],
      [owner, 'owner', null],
    ];
    for (const [id, kind, member] of people) {
      await c.query(
        `INSERT INTO auth_users (id, email, name, account_kind, two_factor_enabled)
         VALUES ($1::uuid, $1::text || '@example.com', 'Someone', $2, true)`,
        [id, kind],
      );
      if (member !== null) {
        await c.query(
          `INSERT INTO admin_members (user_id, level, active, may_approve)
           SELECT $1, level, active, may_approve
             FROM jsonb_to_record($2) AS m (level text, active boolean, may_approve boolean)`,
          [id, member],
        );
      }
    }
    for (const [id, status] of [
      [assigned, 'active'],
      [other, 'active'],
      [waiting, 'pending'],
    ]) {
      await c.query(`INSERT INTO tenants (id, name, status) VALUES ($1, 'Cafe', $2)`, [id, status]);
      await c.query(
        `INSERT INTO signup_requests (tenant_id, state, contact_name, contact_email)
         VALUES ($1, $2, 'Asha', 'asha@example.com')`,
        [id, status === 'pending' ? 'new' : 'approved'],
      );
      await c.query(`INSERT INTO tenant_docks (tenant_id, dock_id) VALUES ($1, 'menu')`, [id]);
      await c.query(
        `INSERT INTO tenant_prices (tenant_id, id, dock_id, kind, price_paise, set_by)
         VALUES ($1, gen_random_uuid(), 'menu', 'paid', 100, $2)`,
        [id, boss],
      );
      await c.query(
        `INSERT INTO tenant_deals (tenant_id, id, signatory, set_by)
         VALUES ($1, $2, 'Asha', $3)`,
        [id, randomUUID(), boss],
      );
      await c.query(
        `INSERT INTO tenant_setup_prices (tenant_id, id, price_paise, set_by)
         VALUES ($1, gen_random_uuid(), 100, $2)`,
        [id, boss],
      );
      await c.query(`INSERT INTO tenant_setup_starts (tenant_id, started_by) VALUES ($1, $2)`, [
        id,
        boss,
      ]);
      await c.query(
        `INSERT INTO admin_log (id, user_id, restaurant_id, action)
         VALUES (gen_random_uuid(), $1, $2, 'request.approved')`,
        [boss, id],
      );
    }
    await c.query(`INSERT INTO admin_assignments (tenant_id, user_id) VALUES ($1, $2), ($1, $3)`, [
      assigned,
      helper,
      gone,
    ]);
    await c.query(
      `INSERT INTO price_list (dock_id, price_paise, floor_paise) VALUES ('menu', 200, 100)`,
    );
    await c.query(`INSERT INTO setup_list (price_paise, floor_paise) VALUES (200, 100)`);
  }),
);

/** Runs `work` as this team member and undoes it. */
const as = <T>(userId: string, work: (c: pg.Client) => Promise<T>) =>
  withClient(db.url('flicker_admin', 'control'), async (c) => {
    await c.query('BEGIN');
    await c.query(`SELECT set_config('app.user_id', $1, true)`, [userId]);
    return work(c);
  });
const seen = (userId: string, table: string, column = 'tenant_id') =>
  as(userId, async (c) => {
    const { rows } = await c.query<{ id: string }>(`SELECT ${column} AS id FROM ${table}`);
    return new Set(rows.map((r) => r.id));
  });

describe('what each team member sees', () => {
  const cases: [string, string, string[]][] = [
    ['a superadmin', boss, [assigned, other, waiting]],
    ['an admin who may approve', approver, [waiting]],
    ['an admin with one restaurant', helper, [assigned]],
    ['someone who left', gone, []],
    ['an owner', owner, []],
    ['nobody', '', []],
  ];
  test.each(cases)('%s', async (_, userId, expected) => {
    for (const [table, column] of [
      ['tenants', 'id'],
      ['tenant_docks', 'tenant_id'],
      ['tenant_prices', 'tenant_id'],
      ['tenant_setup_prices', 'tenant_id'],
      ['tenant_setup_starts', 'tenant_id'],
      ['tenant_deals', 'tenant_id'],
      ['signup_requests', 'tenant_id'],
      ['admin_log', 'restaurant_id'],
    ] as const) {
      expect([table, await seen(userId, table, column)]).toEqual([table, new Set(expected)]);
    }
  });

  test('never an owner’s sign-in, and nothing of the sign-in secrets', async () => {
    expect((await seen(boss, 'auth_users', 'id')).has(owner)).toBe(false);
    for (const table of ['auth_sessions', 'auth_two_factors', 'tenant_members']) {
      await expect(seen(boss, table, '*')).rejects.toThrow();
      await expect(as(boss, (c) => c.query(`SELECT 1 FROM ${table}`))).rejects.toMatchObject({
        code: '42501',
      });
    }
  });

  test('the restaurant data is closed to the admin role', async () => {
    await expect(
      withClient(db.url('flicker_admin', 'data'), (c) => c.query('SELECT 1')),
    ).rejects.toMatchObject({ code: '42501' });
  });

  test('the app sees no prices, requests, team or history', async () => {
    // Only that there is a price for this restaurant, so that nothing is used before the yes.
    const asApp = (text: string) =>
      withClient(db.url('flicker_app', 'control'), (c) => c.query(text));
    expect((await asApp('SELECT tenant_id FROM tenant_prices')).rows).toEqual([]);
    for (const column of ['price_paise', 'kind', 'set_by']) {
      await expect(asApp(`SELECT ${column} FROM tenant_prices`)).rejects.toMatchObject({
        code: '42501',
      });
    }
    for (const table of [
      'tenant_setup_prices',
      'tenant_setup_starts',
      'tenant_deals',
      'setup_list',
      'signup_requests',
      'admin_members',
      'admin_log',
    ]) {
      await expect(
        withClient(db.url('flicker_app', 'control'), (c) => c.query(`SELECT 1 FROM ${table}`)),
      ).rejects.toMatchObject({ code: '42501' });
    }
  });
});

describe('what each team member may change', () => {
  const statements: [string, string][] = [
    ['a default price', `UPDATE price_list SET price_paise = 300`],
    ['the default setup cost', `UPDATE setup_list SET price_paise = 300`],
    ['the team', `UPDATE admin_members SET may_change_prices = true WHERE user_id = '${helper}'`],
    [
      'an emergency stop',
      `INSERT INTO dock_controls (dock_id, emergency_stopped) VALUES ('menu', true)`,
    ],
    ['ordering in the app everywhere', `UPDATE ordering_control SET stopped_at = now()`],
    ['someone’s restaurants', `INSERT INTO admin_assignments VALUES ('${other}', app.user_id())`],
    [
      'a sign-in for the team',
      `INSERT INTO auth_users (id, email, name, account_kind)
       VALUES (gen_random_uuid(), 'new@example.com', 'New', 'admin')`,
    ],
  ];
  test.each(statements)('only a superadmin changes %s', async (_, sql) => {
    expect((await as(boss, (c) => c.query(sql))).rowCount).toBe(1);
    for (const userId of [approver, helper, gone, '']) {
      await expect(as(userId, (c) => c.query(sql))).rejects.toThrow();
    }
  });

  test('an admin takes on a restaurant only while its request is open', async () => {
    const take = (userId: string, tenantId: string) =>
      as(userId, (c) =>
        c.query(`INSERT INTO admin_assignments (tenant_id, user_id) VALUES ($1, $2)`, [
          tenantId,
          userId,
        ]),
      );
    expect((await take(approver, waiting)).rowCount).toBe(1);
    await expect(take(approver, other)).rejects.toMatchObject({ code: '42501' });
    await expect(take(helper, waiting)).rejects.toMatchObject({ code: '42501' });
  });

  test('only a superadmin suspends a restaurant or opens it again', async () => {
    const set = (userId: string, id: string, status: string) =>
      as(userId, async (c) => {
        const sql = 'UPDATE tenants SET status = $2 WHERE id = $1';
        return (await c.query(sql, [id, status])).rowCount;
      });
    await expect(set(helper, assigned, 'suspended')).rejects.toThrow('Only a superadmin');
    await expect(set(approver, waiting, 'suspended')).rejects.toThrow('Only a superadmin');
    expect(await set(approver, waiting, 'active')).toBe(1);
    expect(await set(boss, assigned, 'suspended')).toBe(1);
  });

  test('only a superadmin turns ordering in the app off at a restaurant, or on again', async () => {
    const set = (userId: string, value: string) =>
      as(userId, async (c) => {
        const sql = `UPDATE tenants SET ordering_stopped_at = ${value} WHERE id = $1`;
        return (await c.query(sql, [assigned])).rowCount;
      });
    expect(await set(boss, 'now()')).toBe(1);
    // Its own admin sees the restaurant, and is refused. The others do not even find it.
    await expect(set(helper, 'now()')).rejects.toThrow('Only a superadmin');
    for (const userId of [approver, gone, '']) expect(await set(userId, 'now()')).toBe(0);
    await expect(
      withClient(db.url('flicker_app', 'control'), (c) =>
        c.query('UPDATE ordering_control SET stopped_at = NULL'),
      ),
    ).rejects.toMatchObject({ code: '42501' });
  });

  test('restaurants of others stay as they are', async () => {
    const touch = (userId: string) =>
      as(userId, async (c) => (await c.query('UPDATE tenants SET updated_at = now()')).rowCount);
    expect(await touch(helper)).toBe(1);
    expect(await touch(boss)).toBe(3);
  });

  test('not even a superadmin makes an owner’s sign-in', async () => {
    await expect(
      as(boss, (c) =>
        c.query(`INSERT INTO auth_users (id, email, name, account_kind)
                 VALUES (gen_random_uuid(), 'x@example.com', 'New', 'owner')`),
      ),
    ).rejects.toMatchObject({ code: '42501' });
  });

  test('nobody signs a history entry with another name', async () => {
    const add = (name: string) =>
      as(helper, (c) =>
        c.query(
          `INSERT INTO admin_log (id, user_id, action) VALUES (gen_random_uuid(), $1, 'a.b')`,
          [name],
        ),
      );
    expect((await add(helper)).rowCount).toBe(1);
    await expect(add(boss)).rejects.toMatchObject({ code: '42501' });
  });

  test('history, dated prices and team members cannot be removed, not even by the owner of the tables', async () => {
    for (const sql of [
      'DELETE FROM admin_log',
      `UPDATE admin_log SET note = 'x'`,
      'DELETE FROM tenant_prices',
      'UPDATE tenant_prices SET price_paise = 1',
      'DELETE FROM tenant_setup_prices',
      'UPDATE tenant_setup_prices SET price_paise = 1',
      'DELETE FROM tenant_setup_starts',
      'DELETE FROM tenant_deals',
      `UPDATE tenant_deals SET notes = 'x'`,
      'UPDATE tenant_setup_starts SET started_at = now()',
      'DELETE FROM admin_members',
    ]) {
      for (const role of ['flicker_admin', 'flicker_owner'] as const) {
        await expect(
          withClient(db.url(role, 'control'), (c) => c.query(sql)),
        ).rejects.toMatchObject({ code: '42501' });
      }
    }
  });
});

describe('superadmins', () => {
  test('the last one who can sign in stays, also when two leave at once', async () => {
    const second = randomUUID();
    await withClient(db.url('postgres', 'control'), async (c) => {
      await c.query(
        `INSERT INTO auth_users (id, email, name, account_kind)
         VALUES ($1, 'second@example.com', 'Second', 'admin')`,
        [second],
      );
      await c.query(`INSERT INTO admin_members (user_id, level) VALUES ($1, 'superadmin')`, [
        second,
      ]);
    });
    const leave = (userId: string) =>
      withClient(db.url('flicker_admin', 'control'), async (c) => {
        await c.query('BEGIN');
        await c.query(`SELECT set_config('app.user_id', $1, true)`, [userId]);
        await c.query(`UPDATE admin_members SET active = false WHERE user_id = $1`, [userId]);
        await c.query('COMMIT');
      });
    // The second one never set up an authenticator, so cannot take over.
    await expect(leave(boss)).rejects.toMatchObject({ code: '23514' });
    await withClient(db.url('postgres', 'control'), (c) =>
      c.query(`UPDATE auth_users SET two_factor_enabled = true WHERE id = $1`, [second]),
    );
    const results = await Promise.allSettled([leave(boss), leave(second)]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    await withClient(db.url('postgres', 'control'), (c) =>
      c.query(`UPDATE admin_members SET active = true WHERE user_id = $1`, [boss]),
    );
  });

  test('the first one is made on the server, never from an owner’s address', async () => {
    const url = db.url('flicker_owner', 'control');
    await makeSuperadmin(url, { email: ' First@Example.com ', name: 'First' });
    await makeSuperadmin(url, { email: 'first@example.com', name: 'First' });
    const { rows } = await withClient(db.url('postgres', 'control'), (c) =>
      c.query(
        `SELECT m.level, m.active, u.account_kind FROM admin_members m
           JOIN auth_users u ON u.id = m.user_id WHERE u.email = 'first@example.com'`,
      ),
    );
    expect(rows).toEqual([{ level: 'superadmin', active: true, account_kind: 'admin' }]);
    await expect(
      makeSuperadmin(url, { email: `${owner}@example.com`, name: 'Owner' }),
    ).rejects.toThrow('A restaurant owner uses this address');
    await expect(makeSuperadmin(url, { email: 'nobody', name: 'X' })).rejects.toThrow();
  });
});

test('0102 opens the finished features, drops a price of 0 and keeps what was decided', async () => {
  const file = new URL('../migrations/control/0102_price_per_restaurant.sql', import.meta.url);
  const text = readFileSync(file, 'utf8');
  const changes = text.slice(text.indexOf('UPDATE price_list'));
  // As the role that runs the migrations, so that row rules would show.
  const rows = await withClient(db.url('flicker_owner', 'control'), async (c) => {
    await c.query('BEGIN');
    await c.query(`DELETE FROM price_list`);
    await c.query(`INSERT INTO price_list (dock_id, price_paise, floor_paise, release) VALUES
      ('menu', 50000, 30000, 'beta'), ('billing', 0, 0, 'beta'), ('tables', 0, 0, 'soon'),
      ('bar', 0, 0, 'beta'), ('qr', 40000, 0, 'live')`);
    await c.query(changes);
    const found = await c.query(
      `SELECT dock_id AS id, price_paise::int AS price, floor_paise::int AS floor, release
         FROM price_list ORDER BY dock_id`,
    );
    await c.query('ROLLBACK');
    return found.rows;
  });
  expect(rows).toEqual([
    { id: 'bar', price: null, floor: null, release: 'beta' },
    { id: 'billing', price: null, floor: null, release: 'live' },
    { id: 'menu', price: 50000, floor: 30000, release: 'live' },
    { id: 'qr', price: 40000, floor: 0, release: 'live' },
    { id: 'tables', price: null, floor: null, release: 'soon' },
  ]);
});
