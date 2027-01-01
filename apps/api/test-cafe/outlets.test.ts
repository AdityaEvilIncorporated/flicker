import { randomUUID } from 'node:crypto';
import { discoverDockMigrationDirs, makeSuperadmin, openDatabase } from '@flicker/db';
import { testDatabases, withClient } from '@flicker/db/testing';
import { mountDocks } from '@flicker/dock-sdk';
import { createTestRestaurants } from '@flicker/station/testing';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { docks } from '../src/docks';
import { makeTestCafe, TENANT } from './fill';

/**
 * The test restaurant has records of every feature, all at its first outlet. Here it opens a second
 * one, with a manager who belongs to it, and that manager must find none of them (T-130).
 */
vi.setConfig({ testTimeout: 100_000, hookTimeout: 100_000 });

const cluster = testDatabases({ extraDataMigrationDirs: discoverDockMigrationDirs() });
let world: ReturnType<typeof createTestRestaurants>;
const opened: { close(): Promise<void> }[] = [];

const query = <T extends object>(text: string, values: unknown[] = []) =>
  withClient(
    cluster.url('postgres', 'data'),
    async (c) => (await c.query<T & Record<string, unknown>>(text, values)).rows,
  );

beforeAll(async () => {
  await makeSuperadmin(cluster.url('flicker_owner', 'control'), {
    ...{ email: 'team@example.com', name: 'Team' },
  });
  const open = (role: Parameters<typeof cluster.url>[0], database: 'control' | 'data') => {
    const db = openDatabase(cluster.url(role, database));
    opened.push(db);
    return db;
  };
  await makeTestCafe({
    databases: {
      control: open('flicker_app', 'control'),
      data: open('flicker_app', 'data'),
      signup: open('flicker_auth', 'control'),
      admin: open('flicker_admin', 'control'),
    },
    docks,
    secret: 'unit-test-placeholder-only-value-not-real',
    origin: 'https://app.flicker.example.com',
    email: 'owner@example.com',
    pins: { owner: '2580', manager: '8642', cashier: '1593', waiter: '4826', kitchen: '7391' },
  });
  // What its owner's yes would do.
  await withClient(cluster.url('postgres', 'control'), async (c) => {
    await c.query("SET session_replication_role = 'replica'");
    await c.query(
      `INSERT INTO tenant_agreements (tenant_id, id, accepted_by, accepted_email, price_id, features,
         month_paise, after_trials_paise, terms_version, privacy_version, legal_id)
       SELECT $1, gen_random_uuid(), m.user_id, 'owner@example.com', gen_random_uuid(), '[]', 0, 0, 1, 1,
              gen_random_uuid() FROM tenant_members m WHERE m.tenant_id = $1`,
      [TENANT],
    );
  });
  world = createTestRestaurants(cluster);
  mountDocks(world.app, docks, {
    controlDb: world.databases.control,
    dataDb: world.dataDb,
    resolveSession: world.staff.resolveTenantSession,
  });
});
afterAll(async () => {
  await world.close();
  await Promise.all(opened.map((db) => db.close()));
});

/**
 * All outlets share these, or they are parts of a record that carries the outlet and are only read
 * through it. A new table is either kept to its outlet (`app.keep_to_outlet`) or somebody decides to
 * put it here.
 */
const SHARED = new Set([
  ...['customers', 'devices', 'dock_settings', 'outlets', 'staff'],
  // One account, card and list of messages for each customer, wherever they eat.
  ...['accounts_customers', 'accounts_entries'].map((t) => `dk_${t}`),
]);
const sharedOr = (table: string) =>
  SHARED.has(table) ||
  /^dk_(follow_ups|games|punch_card|rewards|meal_plans|menu|hello)_/.test(table);

interface Table {
  readonly table: string;
  readonly kept: boolean;
}
const tables = () =>
  query<Table>(
    `SELECT c.relname AS table,
            EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid AND p.polname = 'outlet_rows'
                    AND NOT p.polpermissive) AS kept
     FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind = 'r'
       AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'tenant_id')
     ORDER BY 1`,
  );

test('a manager of another outlet finds no record of this one, at any address', async () => {
  const [first] = await query<{ id: string }>(
    'SELECT id FROM outlets WHERE tenant_id = $1 ORDER BY created_at, id LIMIT 1',
    [TENANT],
  );
  const place = await world.restaurant({ tenantId: TENANT, outletId: first?.id ?? '' });
  // Cash in a drawer has the id of what it was for, and all outlets share the meal plans that were sold.
  const plans = await query<{ id: string }>(
    'SELECT id::text FROM dk_meal_plans_passes WHERE tenant_id = $1',
    [TENANT],
  );
  const sold = new Set(plans.map((p) => p.id));
  const ours = new Map<string, string[]>();
  for (const { table, kept } of await tables()) {
    if (!kept) continue;
    const [has] = await query<{ id: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = $1::regclass AND attname = 'id') AS id`,
      [table],
    );
    if (has?.id !== true) continue;
    const rows = await query<{ id: string }>(`SELECT id::text FROM ${table} WHERE tenant_id = $1`, [
      TENANT,
    ]);
    // A row with the id of the restaurant is its settings, and not a record.
    const ids = rows
      .map((r) => r.id)
      .filter((id) => id !== TENANT && id !== first?.id)
      .filter((id) => !(/_cash$/.test(table) && sold.has(id)));
    if (ids.length > 0) ours.set(table, ids);
  }
  // Else this test proves little.
  expect([...ours.keys()].filter((t) => t.startsWith('dk_')).length).toBeGreaterThan(20);

  const there = await place.openOutlet();
  const day = new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);
  const monday = new Date(Date.parse(day));
  monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
  const queries = [
    '',
    `?day=${day}`,
    `?month=${day.slice(0, 7)}`,
    `?week=${monday.toISOString().slice(0, 10)}`,
    `?fromDay=${day}&toDay=${day}`,
  ];
  const addresses = new Set<string>();
  for (const { method, path } of world.app.routes) {
    const dock = /^\/api\/docks\/([a-z-]+)\//.exec(`${path}/`)?.[1];
    if (method !== 'GET' || dock === undefined || path.includes('*')) continue;
    if (!/:\w+/.test(path)) {
      for (const text of queries) addresses.add(path + text);
      continue;
    }
    const prefix = `dk_${dock.replaceAll('-', '_')}_`;
    for (const [table, ids] of ours) {
      if (!table.startsWith(prefix) && !/orders_orders|billing_bills$|tables_/.test(table))
        continue;
      for (const id of ids.slice(0, 2)) addresses.add(path.replaceAll(/:\w+/g, id));
    }
  }
  const all = [...ours].flatMap(([table, ids]) => ids.map((id) => [id, table] as const));
  let answered = 0;
  const look = async (who: { send: typeof place.owner.send }) => {
    const seen: string[] = [];
    for (const address of addresses) {
      const res = await who.send('GET', address);
      const text = await res.text();
      if (res.status >= 500) seen.push(`${address} answers ${res.status}`);
      if (res.status !== 200) continue;
      answered += 1;
      // An address may say back the id it was asked for.
      const found = all.find(([id]) => !address.includes(id) && text.includes(id));
      if (found) seen.push(`${address} shows one of ${found[1]}`);
    }
    return seen;
  };
  expect(await look(there.manager)).toEqual([]);
  expect(answered).toBeGreaterThan(50);
  expect((await look(place.owner)).length).toBeGreaterThan(20);
});

test('meals and credit that guests paid ahead do not keep an outlet from closing', async () => {
  const [first] = await query<{ id: string }>(
    'SELECT id FROM outlets WHERE tenant_id = $1 ORDER BY created_at, id LIMIT 1',
    [TENANT],
  );
  const { owner } = await world.restaurant({ tenantId: TENANT, outletId: first?.id ?? '' });
  const id = randomUUID();
  expect((await owner.send('POST', '/api/docks/outlets', { id, name: 'By the lake' })).status).toBe(
    200,
  );
  const answer = await owner.send('POST', `/api/docks/outlets/${id}/close`, {});
  expect(await answer.json()).not.toHaveProperty('refusal');
  expect(answer.status).toBe(200);
});

test('every table is kept to its outlet, or somebody decided that it is not', async () => {
  const undecided = (await tables())
    .filter(({ table, kept }) => !kept && !sharedOr(table))
    .map(({ table }) => table);
  expect(undecided).toMatchInlineSnapshot(`
    [
      "customer_consents",
      "customer_repeats",
      "device_codes",
      "diner_visits",
      "dk_billing_businesses",
      "dk_billing_credit_lines",
      "dk_billing_credit_series",
      "dk_billing_lines",
      "dk_billing_series",
      "dk_billing_tax_rules",
      "dk_kitchen_changes",
      "dk_kitchen_routes",
      "dk_kitchen_stations",
      "dk_kitchen_stopped_lines",
      "dk_orders_cancelled_lines",
      "dk_orders_ended_sittings",
      "dk_orders_letters",
      "dk_orders_lines",
      "dk_orders_paid_marks",
      "dk_orders_stages",
      "dk_orders_undone_marks",
      "dk_orders_watchers",
      "dk_payments_accounts",
      "dk_payments_settings",
      "dk_printing_settings",
      "dk_qr_cart_items",
      "dk_qr_carts",
      "dk_qr_order_history",
      "dk_qr_order_lines",
      "dk_qr_practice_places",
      "dk_qr_send_requests",
      "dk_qr_super_waiters",
      "dk_qr_visit_links",
      "dk_staff_file_names",
      "dk_staff_keys",
      "dk_staff_points",
      "dk_stock_items",
      "dk_stock_order_lines",
      "dk_stock_purchase_lines",
      "dk_stock_recipe_parts",
      "dk_stock_recipes",
      "dk_tables_changes",
      "dk_tables_moved_visits",
      "dk_tables_orders",
      "dk_tables_places",
      "dock_changes",
      "event_deliveries",
      "events",
      "pin_attempts",
      "staff_approvals",
      "staff_sessions",
    ]
  `);
});
