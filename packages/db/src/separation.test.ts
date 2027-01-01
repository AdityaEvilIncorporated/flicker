import { randomUUID } from 'node:crypto';
import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { beforeAll, describe, expect, test } from 'vitest';
import * as control from './control';
import * as data from './data';
import {
  DATA_EXCEPTIONS,
  isolationProblems,
  type IsolationCase,
  schemaDrift,
  separationProblems,
  testDatabases,
  withClient,
} from './testing';

const db = testDatabases();
const tenants: [string, string] = [randomUUID(), randomUUID()];
const outlet = (tenantId: string) => ({ tenant_id: tenantId, id: randomUUID(), name: 'Main' });

const CONTROL_EXCEPTIONS = {
  shared: [
    'app.schema_migrations',
    'public.tenants',
    'public.dock_controls',
    'public.ordering_control',
    'public.admin_members',
    'public.admin_log',
    'public.price_list',
    'public.setup_list',
    'public.pay_settings',
    'public.pay_heard',
    // How our own number is at WhatsApp, without anything of a restaurant.
    'public.whatsapp_number',
    'public.site_versions',
    // Messages from the public site. Tested in apps/api/src/enquiries.
    'public.enquiries',
    'public.auth_users',
    'public.auth_sessions',
    'public.auth_accounts',
    'public.auth_verifications',
    'public.auth_two_factors',
  ],
  policies: [
    'public.tenants.app_own_tenant',
    'public.tenants.auth_member_tenants',
    'public.tenants.jobs_list_tenants',
    'public.tenant_members.auth_own_memberships',
    // The admin panel's own role. What it may see is tested in admin.test.ts.
    'public.tenants.admin_tenants',
    'public.tenant_docks.admin_docks',
    'public.tenant_prices.admin_prices',
    'public.tenant_payments.admin_reads',
    // The setup cost (T-098). Tested in admin.test.ts and in apps/api/src/dues.
    'public.tenant_deals.admin_reads',
    'public.tenant_deals.admin_adds',
    'public.tenant_deals.auth_reads_own',
    'public.tenant_legal.admin_adds',
    'public.tenant_setup_prices.admin_reads',
    'public.tenant_setup_prices.admin_adds',
    'public.tenant_setup_prices.auth_reads_own',
    'public.tenant_setup_prices.jobs_reads',
    'public.tenant_setup_starts.admin_reads',
    'public.tenant_setup_starts.admin_adds',
    'public.tenant_payments.admin_adds',
    'public.signup_requests.admin_requests',
    'public.admin_assignments.admin_own',
    'public.admin_log.admin_reads',
    'public.admin_log.admin_adds',
    'public.auth_users.auth_all',
    'public.auth_users.admin_team',
    // Signup, as flicker_auth: the person's own request only. Tested in signup.test.ts.
    'public.tenants.auth_own_signups',
    'public.tenants.auth_signup',
    'public.tenant_members.auth_join_own_signup',
    'public.signup_requests.auth_reads_own',
    'public.signup_requests.auth_asks',
    'public.signup_requests.auth_answers',
    // Legal details: signup's own request, and what a team member sees. Tested in signup.test.ts.
    'public.tenant_legal.auth_reads_own',
    'public.tenant_legal.auth_adds_own',
    'public.tenant_legal.admin_reads',
    // Agreements: the owner's own restaurants, and the team's. Tested in signup.test.ts.
    'public.tenant_agreements.auth_reads_own',
    'public.tenant_agreements.auth_agrees',
    'public.tenant_agreements.admin_reads',
    // The owner's own plan, as flicker_auth, without names and notes. Tested in preparing.test.ts.
    'public.tenant_prices.auth_plan_reads',
    'public.tenant_payments.auth_plan_reads',
    // What is due and what is taken away on a day (T-077). Tested in apps/api/src/dues.
    'public.tenant_dues.admin_dues',
    'public.tenant_planned_removals.admin_removals',
    'public.tenant_planned_removals.auth_plan_reads',
    // Which restaurants a guest wrote to, by a keyed hash. Tested in apps/api/src/whatsapp.
    'public.whatsapp_chats.jobs_find',
    'public.whatsapp_counts.admin_reads',
    'public.tenant_prices.jobs_reads',
    'public.tenant_prices.jobs_removes',
    'public.tenant_payments.jobs_reads',
    'public.signup_requests.jobs_reads',
    'public.tenant_agreements.jobs_reads',
    // Payments through the payment service (T-099). Tested in apps/api/src/pay and admin.test.ts.
    'public.pay_approvals.jobs_find',
    'public.pay_orders.jobs_find',
    'public.pay_refunds.jobs_find',
    'public.pay_approvals.admin_reads',
    'public.pay_orders.admin_reads',
    'public.pay_refunds.admin_reads',
    'public.pay_refunds.admin_asks',
    'public.tenant_payments.jobs_adds',
    'public.tenant_prices.tenant_reads',
    'public.tenant_text_notices.jobs_rows',
    'public.tenant_trial_notices.jobs_rows',
    'public.enquiries.site_adds',
    'public.enquiries.admin_enquiries',
  ],
};

const eventId = randomUUID();
const event = (tenantId: string) => ({
  tenant_id: tenantId,
  id: randomUUID(),
  type: 'orders.order.created',
  record_id: randomUUID(),
  change_id: randomUUID(),
});
let deliveries = 0;

/** Rows that the staff tables point to, made once for each restaurant. */
const deviceId = randomUUID();
const staffIds = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
const [staffId] = staffIds;
const outletId = randomUUID();
const codeId = randomUUID();
const newCode = () => randomUUID().replaceAll('-', '').slice(0, 16);
const customerId = randomUUID();
let made = 0;
const device = (tenantId: string) => ({
  tenant_id: tenantId,
  id: randomUUID(),
  outlet_id: outletId,
  name: randomUUID(),
  bill_series: `Z${'ABCDEFGH'[made++ % 8]}`,
  token_hash: 'x',
});
const person = (tenantId: string) => ({
  tenant_id: tenantId,
  id: randomUUID(),
  name: 'Asha',
  role: 'waiter',
  pin_hash: 'x',
});

beforeAll(() =>
  withClient(db.url('postgres', 'data'), async (c) => {
    for (const t of tenants) {
      await c.query(
        `INSERT INTO events (tenant_id, id, type, record_id, change_id)
         VALUES ($1, $2, 'orders.order.created', $2, $2)`,
        [t, eventId],
      );
      await c.query(`INSERT INTO outlets (tenant_id, id, name) VALUES ($1, $2, 'Main')`, [
        t,
        outletId,
      ]);
      await c.query(
        `INSERT INTO devices (tenant_id, id, outlet_id, name, bill_series, token_hash)
         VALUES ($1, $2, $3, 'Till', 'A', 'x')`,
        [t, deviceId, outletId],
      );
      await c.query(
        `INSERT INTO public_codes (tenant_id, id, place_id, code) VALUES ($1, $2, $2, $3)`,
        [t, codeId, newCode()],
      );
      await c.query(`INSERT INTO customers (tenant_id, id, name) VALUES ($1, $2, 'Test')`, [
        t,
        customerId,
      ]);
      for (const id of staffIds) {
        await c.query(
          `INSERT INTO staff (tenant_id, id, name, role, pin_hash) VALUES ($1, $2, 'Ravi', 'manager', 'x')`,
          [t, id],
        );
      }
    }
  }),
);

describe('the real databases', () => {
  test('every table is separated', async () => {
    const check = (name: 'control' | 'data', exceptions: object) =>
      withClient(db.url('postgres', name), (c) => separationProblems(c, exceptions));
    expect(await check('control', CONTROL_EXCEPTIONS)).toEqual([]);
    expect(await check('data', DATA_EXCEPTIONS)).toEqual([]);
  });

  test('tenants has forced row rules although it has no tenant_id', async () => {
    const { rows } = await withClient(db.url('postgres', 'control'), (c) =>
      c.query(`SELECT relrowsecurity AND relforcerowsecurity AS forced FROM pg_class
                WHERE oid = 'tenants'::regclass`),
    );
    expect(rows).toEqual([{ forced: true }]);
  });

  test('tenant_docks isolates restaurants and blocks self-approval', async () => {
    await withClient(db.url('postgres', 'control'), async (c) => {
      await c.query(
        `INSERT INTO tenants (id, name, status) VALUES ($1, 'A', 'active'), ($2, 'B', 'active')`,
        tenants,
      );
      await c.query(
        `INSERT INTO tenant_docks (tenant_id, dock_id, approved, enabled)
         VALUES ($1, 'hello', true, true), ($2, 'hello', true, true)`,
        tenants,
      );
    });
    await withClient(db.url('flicker_app', 'control'), async (c) => {
      await c.query('BEGIN');
      try {
        await c.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenants[0]]);
        const visible = await c.query<{ tenant_id: string }>(`SELECT tenant_id FROM tenant_docks`);
        expect(visible.rows).toEqual([{ tenant_id: tenants[0] }]);

        const toggleOwn = await c.query(
          `UPDATE tenant_docks SET enabled = false WHERE dock_id = 'hello'`,
        );
        expect(toggleOwn.rowCount).toBe(1);

        const toggleOther = await c.query(
          `UPDATE tenant_docks SET enabled = false WHERE tenant_id = $1`,
          [tenants[1]],
        );
        expect(toggleOther.rowCount).toBe(0);

        await c.query('SAVEPOINT attempt_approve');
        await expect(
          c.query(`UPDATE tenant_docks SET approved = false WHERE dock_id = 'hello'`),
        ).rejects.toMatchObject({ code: '42501' });
        await c.query('ROLLBACK TO SAVEPOINT attempt_approve');

        await c.query('SAVEPOINT attempt_insert');
        await expect(
          c.query(
            `INSERT INTO tenant_docks (tenant_id, dock_id, approved, enabled)
             VALUES ($1, 'other', true, true)`,
            [tenants[0]],
          ),
        ).rejects.toMatchObject({ code: '42501' });
        await c.query('ROLLBACK TO SAVEPOINT attempt_insert');

        await c.query('SAVEPOINT attempt_delete');
        await expect(
          c.query(`DELETE FROM tenant_docks WHERE dock_id = 'hello'`),
        ).rejects.toMatchObject({ code: '42501' });
        await c.query('ROLLBACK TO SAVEPOINT attempt_delete');

        await c.query('SAVEPOINT attempt_move');
        await expect(
          c.query(`UPDATE tenant_docks SET tenant_id = $1 WHERE dock_id = 'hello'`, [tenants[1]]),
        ).rejects.toMatchObject({ code: '42501' });
        await c.query('ROLLBACK TO SAVEPOINT attempt_move');

        await c.query('SAVEPOINT attempt_stop');
        await expect(
          c.query(`INSERT INTO dock_controls (dock_id, emergency_stopped) VALUES ('hello', true)`),
        ).rejects.toMatchObject({ code: '42501' });
        await c.query('ROLLBACK TO SAVEPOINT attempt_stop');

        await c.query('SAVEPOINT attempt_update_stop');
        await expect(
          c.query(`UPDATE dock_controls SET emergency_stopped = true WHERE dock_id = 'hello'`),
        ).rejects.toMatchObject({ code: '42501' });
        await c.query('ROLLBACK TO SAVEPOINT attempt_update_stop');

        await c.query(`SELECT set_config('app.tenant_id', '', true)`);
        const noTenant = await c.query(`SELECT tenant_id FROM tenant_docks`);
        expect(noTenant.rowCount).toBe(0);
      } finally {
        await c.query('ROLLBACK');
      }
    });

    await withClient(db.url('flicker_jobs', 'control'), async (c) => {
      await c.query('BEGIN');
      try {
        const noTenant = await c.query(`SELECT tenant_id FROM tenant_docks`);
        expect(noTenant.rowCount).toBe(0);

        await c.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenants[1]]);
        const visible = await c.query<{ tenant_id: string }>(`SELECT tenant_id FROM tenant_docks`);
        expect(visible.rows).toEqual([{ tenant_id: tenants[1] }]);
      } finally {
        await c.query('ROLLBACK');
      }
    });
  });

  test('legal details of two restaurants stay apart, and none can be changed', async () => {
    const [a, b]: [string, string] = [randomUUID(), randomUUID()];
    await withClient(db.url('postgres', 'control'), (c) =>
      c.query(
        `INSERT INTO tenants (id, name, status) VALUES ($1, 'A', 'active'), ($2, 'B', 'active')`,
        [a, b],
      ),
    );
    const row = (tenantId: string) => ({
      tenant_id: tenantId,
      id: randomUUID(),
      legal_name: 'Sample Foods',
      address: '1 Sample Road',
      gstin: null,
      fssai: '10000000000001',
    });
    const url = db.url('flicker_app', 'control');
    const change = { legal_name: 'New' };
    expect(
      await isolationProblems({ url, table: 'tenant_legal', tenants: [a, b], row, change }),
    ).toEqual([]);
    for (const role of ['flicker_app', 'flicker_auth', 'flicker_admin'] as const) {
      await withClient(db.url(role, 'control'), async (c) => {
        for (const sql of [
          `UPDATE tenant_legal SET legal_name = 'New'`,
          'DELETE FROM tenant_legal',
        ]) {
          await expect(c.query(sql)).rejects.toMatchObject({ code: '42501' });
        }
      });
    }
  });

  /** One entry per table with restaurant data. A new table without one fails below. */
  const cases: Record<string, Pick<IsolationCase, 'row' | 'change'>> = {
    outlets: { row: outlet, change: { name: 'New' } },
    events: { row: event, change: { sorted_at: new Date() } },
    event_deliveries: {
      row: (tenantId) => ({
        tenant_id: tenantId,
        id: randomUUID(),
        event_id: eventId,
        dock_id: `kitchen-${deliveries++}`,
      }),
      change: { failures: 1 },
    },
    devices: { row: device, change: { name: 'New' } },
    device_codes: {
      row: (tenantId) => ({
        tenant_id: tenantId,
        id: randomUUID(),
        token_hash: randomUUID(),
        created_by: randomUUID(),
        name: 'Till',
        outlet_id: outletId,
        expires_at: new Date(),
      }),
      change: { expires_at: new Date(0) },
    },
    staff: { row: person, change: { name: 'New' } },
    staff_sessions: {
      row: (tenantId) => ({
        tenant_id: tenantId,
        id: randomUUID(),
        device_id: deviceId,
        staff_id: staffId,
        token_hash: 'x',
        last_seen_at: new Date(),
        ended_at: new Date(),
      }),
      change: { last_seen_at: new Date() },
    },
    pin_attempts: {
      row: (tenantId) => ({
        tenant_id: tenantId,
        id: randomUUID(),
        device_id: deviceId,
        staff_id: staffIds[made++ % staffIds.length],
      }),
      change: { failed: 1 },
    },
    staff_approvals: {
      row: (tenantId) => ({
        tenant_id: tenantId,
        id: randomUUID(),
        device_id: deviceId,
        requested_by: staffId,
        approved_by: staffId,
        action: 'bills.void',
        record_id: randomUUID(),
        expires_at: new Date(),
      }),
      change: { used_at: new Date() },
    },
    sync_records: {
      row: (tenantId) => ({
        tenant_id: tenantId,
        id: randomUUID(),
        kind: 'orders.order.add',
        device_id: deviceId,
        staff_id: staffId,
        made_at: new Date(),
        received_at: new Date(),
        status: 'held',
        reason: 'pin_changed',
        fingerprint: 'x',
        body: '{}',
      }),
      change: { reason: 'person_left' },
    },
    activity_log: {
      row: (tenantId) => ({
        tenant_id: tenantId,
        id: randomUUID(),
        actor_kind: 'staff',
        staff_id: staffId,
        device_id: deviceId,
        action: 'staff.changed',
      }),
      change: { action: 'staff.added' },
    },
    customers: {
      row: (tenantId) => ({ tenant_id: tenantId, id: randomUUID(), name: 'Test' }),
      change: { name: 'New' },
    },
    customer_repeats: {
      row: (tenantId) => ({ tenant_id: tenantId, id: randomUUID(), customer_id: customerId }),
      change: { customer_id: randomUUID() },
    },
    customer_consents: {
      row: (tenantId) => ({
        tenant_id: tenantId,
        id: randomUUID(),
        customer_id: customerId,
        agreed: true,
        outlet_id: outletId,
      }),
      change: { agreed: false },
    },
    dock_settings: {
      row: (tenantId) => ({ tenant_id: tenantId, id: randomUUID(), dock_id: `d${randomUUID()}` }),
      change: { chosen: { openLate: true } },
    },
    dock_changes: {
      row: (tenantId) => ({
        tenant_id: tenantId,
        id: randomUUID(),
        dock_id: 'kitchen',
        change_id: randomUUID(),
        request: '0'.repeat(64),
        // Only old ones may be deleted.
        created_at: new Date('2020-01-01'),
      }),
      change: { answer: { ok: true } },
    },
    public_codes: {
      row: (tenantId) => ({
        tenant_id: tenantId,
        id: randomUUID(),
        place_id: randomUUID(),
        code: newCode(),
      }),
      change: { retired_at: new Date() },
    },
    diner_visits: {
      row: (tenantId) => ({
        tenant_id: tenantId,
        id: randomUUID(),
        code_id: codeId,
        place_id: randomUUID(),
        token_hash: 'x',
        started_at: new Date(),
        expires_at: new Date(Date.now() + 1000),
      }),
      change: { ended_at: new Date() },
    },
  };
  const tableNames = (name: 'control' | 'data') =>
    withClient(db.url('postgres', name), async (c) => {
      const { rows } = await c.query<{ tablename: string }>(
        `SELECT tablename FROM pg_tables
          WHERE schemaname NOT IN ('pg_catalog', 'information_schema')
            AND schemaname || '.' || tablename <> 'app.schema_migrations' ORDER BY 1`,
      );
      return rows.map((r) => r.tablename);
    });

  test('every restaurant table has an isolation case', async () => {
    expect(Object.keys(cases).sort()).toEqual(await tableNames('data'));
  });

  test.each(Object.entries(cases))('%s of two restaurants stay apart', async (table, c) => {
    const url = db.url('flicker_app', 'data');
    expect(await isolationProblems({ url, table, tenants, ...c })).toEqual([]);
  });

  test.each([
    ['control', control],
    ['data', data],
  ] as const)('Drizzle matches the %s migrations', async (name, module) => {
    const tables: PgTable[] = Object.values(module);
    expect(await withClient(db.url('postgres', name), (c) => schemaDrift(c, tables))).toEqual([]);
    expect(tables.map((t) => getTableConfig(t).name).sort()).toEqual(await tableNames(name));
  });
});

describe('the checks notice mistakes', () => {
  /** Makes a table as the migrations would, runs `work`, and removes it. */
  const withTable = <T>(sql: string, work: () => Promise<T>) =>
    withClient(db.url('flicker_owner', 'data'), async (c) => {
      await c.query(sql);
      try {
        return await work();
      } finally {
        await c.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
        await c.query('GRANT USAGE ON SCHEMA public TO flicker_app, flicker_jobs');
      }
    });
  const problems = () =>
    withClient(db.url('postgres', 'data'), (c) => separationProblems(c, DATA_EXCEPTIONS));
  const COLUMNS = 'tenant_id uuid NOT NULL, id uuid NOT NULL, name text';

  test.each([
    [
      'no row rules',
      `CREATE TABLE t (${COLUMNS}, PRIMARY KEY (tenant_id, id))`,
      ['public.t: row rules are not forced'],
    ],
    [
      'rules not forced on the owner',
      `CREATE TABLE t (${COLUMNS}); SELECT app.protect('t'); ALTER TABLE t NO FORCE ROW LEVEL SECURITY`,
      ['public.t: row rules are not forced'],
    ],
    [
      'forgotten tenant_id',
      'CREATE TABLE t (id uuid PRIMARY KEY)',
      ['public.t: has no tenant_id', 'public.t: row rules are not forced'],
    ],
    [
      'tenant_id may be empty',
      `CREATE TABLE t (tenant_id uuid); SELECT app.protect('t')`,
      ['public.t: tenant_id must be uuid NOT NULL'],
    ],
    [
      'an extra rule that opens the table',
      `CREATE TABLE t (${COLUMNS}); SELECT app.protect('t'); CREATE POLICY extra ON t USING (true)`,
      ['public.t.extra: not the standard row rule'],
    ],
    [
      'a unique key across restaurants',
      `CREATE TABLE t (${COLUMNS}, UNIQUE (name)); SELECT app.protect('t')`,
      ['public.t: unique key without tenant_id: t_name_key'],
    ],
    [
      'tenant_id only stored beside a unique key',
      `CREATE TABLE t (${COLUMNS}, UNIQUE (name) INCLUDE (tenant_id)); SELECT app.protect('t')`,
      ['public.t: unique key without tenant_id: t_name_tenant_id_key'],
    ],
    [
      'a link that ignores the restaurant',
      `CREATE TABLE p (${COLUMNS}, PRIMARY KEY (tenant_id, id)); SELECT app.protect('p');
       CREATE TABLE t (${COLUMNS}, other uuid, FOREIGN KEY (other, id) REFERENCES p); SELECT app.protect('t')`,
      ['public.t: link without tenant_id: t_other_id_fkey'],
    ],
    [
      'a right that skips row rules',
      `CREATE TABLE t (${COLUMNS}); SELECT app.protect('t'); GRANT TRUNCATE ON t TO flicker_app`,
      ['public.t: TRUNCATE given to flicker_app'],
    ],
    [
      'a stored copy',
      `CREATE MATERIALIZED VIEW t AS SELECT gen_random_uuid() AS tenant_id`,
      [
        'public.t: tenant_id must be uuid NOT NULL',
        'public.t: row rules are not forced',
        'public.t: this kind of table cannot have row rules',
      ],
    ],
    [
      'a function with its owner’s rights',
      `CREATE FUNCTION f() RETURNS int LANGUAGE sql SECURITY DEFINER RETURN 1`,
      ["f(): runs with its owner's rights"],
    ],
    [
      'a counter shared by all restaurants',
      `CREATE TABLE t (${COLUMNS}, no int GENERATED ALWAYS AS IDENTITY); SELECT app.protect('t')`,
      ['public.t_no_seq: counter shared by all restaurants'],
    ],
    [
      'rights for everyone on one column, or for an unknown role',
      `CREATE TABLE t (${COLUMNS}); SELECT app.protect('t');
       GRANT SELECT (name) ON t TO PUBLIC; GRANT SELECT ON t TO provider`,
      ['public.t: SELECT given to everyone', 'public.t: SELECT given to provider'],
    ],
    [
      'a function that switches restaurant',
      `CREATE FUNCTION f(x text) RETURNS text LANGUAGE sql RETURN set_config('app.tenant_id', x, true)`,
      ['f(text): may change the restaurant'],
    ],
    [
      'a function that switches restaurant for the whole session',
      `CREATE FUNCTION f() RETURNS void LANGUAGE plpgsql AS 'BEGIN SET SESSION app.tenant_id = ''x''; END'`,
      ['f(): may change the restaurant'],
    ],
  ])('%s', async (_, sql, expected) => {
    expect((await withTable(sql, problems)).sort()).toEqual([...expected].sort());
  });

  test('calling a restaurant table shared does not excuse it', async () => {
    const found = await withTable(`CREATE TABLE t (${COLUMNS})`, () =>
      withClient(db.url('postgres', 'data'), (c) =>
        separationProblems(c, { shared: [...DATA_EXCEPTIONS.shared, 'public.t'] }),
      ),
    );
    expect(found.sort()).toEqual([
      'public.t: listed as shared but has tenant_id',
      'public.t: row rules are not forced',
    ]);
  });

  test('a role that can act as ours is noticed', async () => {
    const admin = (statement: string) =>
      withClient(db.url('postgres', 'data'), (c) => c.query(statement));
    await admin('CREATE ROLE report LOGIN BYPASSRLS; GRANT flicker_app TO report');
    try {
      expect(await problems()).toEqual(['report: can act as flicker_app']);
    } finally {
      await admin('DROP ROLE report');
    }
  });

  test('a changed app.tenant_id() is noticed', async () => {
    const define = (body: string) =>
      withClient(db.url('flicker_owner', 'data'), (c) =>
        c.query(
          `CREATE OR REPLACE FUNCTION app.tenant_id() RETURNS uuid LANGUAGE sql STABLE RETURN ${body}`,
        ),
      );
    await define(`'${tenants[1]}'::uuid`);
    try {
      expect(await problems()).toEqual(['app.tenant_id(): not the known definition']);
    } finally {
      await define(`nullif(current_setting('app.tenant_id', true), '')::uuid`);
    }
    expect(await problems()).toEqual([]);
  });

  test('a table open to everyone fails the two-restaurant test', async () => {
    const found = await withTable(
      `CREATE TABLE t (${COLUMNS}); GRANT ALL ON t TO flicker_app`,
      () =>
        isolationProblems({
          url: db.url('flicker_app', 'data'),
          table: 't',
          tenants,
          row: outlet,
          change: { name: 'New' },
        }),
    );
    expect(found).toEqual([
      't: read their row: expected 0, got 1',
      't: add a row for them: expected 42501, got 1',
      't: change their row: expected 0, got 1',
      't: move own row to them: expected 42501, got 1',
      't: delete their row: expected 0, got 1',
      't: read with no restaurant: expected 0, got 2',
      't: add with no restaurant: expected 42501, got 1',
      't: their row is still there: expected 1, got 0',
    ]);
  });
});
