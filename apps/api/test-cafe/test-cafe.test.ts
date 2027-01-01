import { randomUUID } from 'node:crypto';
import { discoverDockMigrationDirs, makeSuperadmin, openDatabase } from '@flicker/db';
import { testDatabases, withClient } from '@flicker/db/testing';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { docks, mayHaveCredit } from '../src/docks';
import { makeTestCafe, TENANT, type Options } from './fill';

// A whole restaurant is made, next to everything else that runs.
vi.setConfig({ testTimeout: 60_000 });

const cluster = testDatabases({ extraDataMigrationDirs: discoverDockMigrationDirs() });
let options: Options;
const opened: { close(): Promise<void> }[] = [];

beforeAll(async () => {
  await makeSuperadmin(cluster.url('flicker_owner', 'control'), {
    email: 'team@example.com',
    name: 'Team',
  });
  const open = (role: Parameters<typeof cluster.url>[0], database: 'control' | 'data') => {
    const db = openDatabase(cluster.url(role, database));
    opened.push(db);
    return db;
  };
  options = {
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
  };
});
afterAll(() => Promise.all(opened.map((db) => db.close())));

const count = (database: 'control' | 'data', table: string) =>
  withClient(cluster.url('postgres', database), async (c) => {
    const { rows } = await c.query<{ n: number; others: number }>(
      `SELECT count(*)::int AS n, count(*) FILTER (WHERE tenant_id <> $1)::int AS others FROM ${table}`,
      [TENANT],
    );
    expect(rows[0]?.others, table).toBe(0);
    return rows[0]?.n;
  });

test('makes one restaurant with every feature, and waits for its owner to agree', async () => {
  expect(await makeTestCafe(options)).toEqual({ kept: [], waitsForYes: true });
  expect(await count('control', 'tenant_docks')).toBe(docks.length);
  expect(await count('control', 'tenant_agreements')).toBe(0);
  expect(await count('data', 'staff')).toBe(5);
  expect(await count('data', 'dk_orders_orders')).toBe(4);
  expect(await count('data', 'dk_billing_bills')).toBe(3);
  expect(await count('data', 'dk_payments_payments')).toBe(2);
  expect(await count('data', 'dk_shifts_shifts')).toBe(1);
  expect(await count('data', 'dk_bar_tabs')).toBe(2);
  expect(await count('data', 'dk_bar_drinks')).toBe(5);
  expect(await count('data', 'dk_staff_entries')).toBe(2);
  expect(await count('data', 'dk_stock_items')).toBe(4);
  expect(await count('data', 'dk_delivery_deliveries')).toBe(3);
  expect(await count('data', 'dk_delivery_payouts')).toBe(1);
  expect(await count('data', 'dk_accounts_entries')).toBe(1);
  expect(await count('data', 'dk_catering_versions')).toBe(1);
  // Paying the bill marks its order.
  expect(await count('data', 'dk_orders_paid_marks')).toBe(2);
  expect(await count('data', 'dk_punch_card_rules')).toBe(1);
  expect(await count('data', 'dk_rewards_credit')).toBe(1);
  expect(await count('data', 'dk_meal_plans_passes')).toBe(1);

  // Nobody agrees for the owner, not even by running it again.
  await expect(makeTestCafe(options)).rejects.toThrow('accept the agreement first');
});

test('run again once the owner agreed, it adds nothing twice', async () => {
  // What a yes leaves behind, without the texts nobody has published here.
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
  expect(await makeTestCafe(options)).toEqual({ kept: [], waitsForYes: false });
  expect(await count('data', 'dk_orders_orders')).toBe(4);
  expect(await count('data', 'dk_billing_bills')).toBe(3);
  expect(await count('data', 'dk_payments_payments')).toBe(2);
  expect(await count('data', 'dk_punch_card_rules')).toBe(1);
  expect(await count('data', 'dk_rewards_credit')).toBe(1);
  expect(await count('data', 'dk_meal_plans_passes')).toBe(1);
  expect(await count('data', 'dk_shifts_shifts')).toBe(1);
  expect(await count('data', 'dk_bar_tabs')).toBe(2);
  expect(await count('data', 'dk_bar_drinks')).toBe(5);
  expect(await count('data', 'dk_staff_entries')).toBe(2);
  expect(await count('data', 'dk_stock_purchases')).toBe(1);
  expect(await count('data', 'dk_delivery_deliveries')).toBe(3);
  expect(await count('data', 'dk_delivery_payouts')).toBe(1);
  expect(await count('data', 'dk_accounts_expenses')).toBe(1);
  expect(await count('data', 'dk_accounts_entries')).toBe(1);
  expect(await count('data', 'dk_catering_versions')).toBe(1);
  expect(await count('data', 'devices')).toBe(1);
});

test('nobody else may sell prepaid credit', () => {
  expect(mayHaveCredit(TENANT)).toBe(true);
  expect(mayHaveCredit(randomUUID())).toBe(false);
});

test('never takes the address of somebody else', async () => {
  await expect(makeTestCafe({ ...options, email: 'team@example.com' })).rejects.toThrow(
    'belongs to somebody else',
  );
});
