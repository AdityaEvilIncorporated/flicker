import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createBackupRole,
  differences,
  newKey,
  publicHalf,
  readFingerprint,
  restoreBackup,
  runBackup,
  saveDeleted,
  tryUpdates,
  type Fingerprint,
} from '@flicker/backup/testing';
import { discoverDockMigrationDirs, makeSuperadmin, openDatabase } from '@flicker/db';
import { startCluster, testDatabases, withClient, type TestCluster } from '@flicker/db/testing';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { docks } from '../src/docks';
import { makeTestCafe } from './fill';

vi.setConfig({ testTimeout: 60_000 });

/**
 * The made-up restaurant with every feature, backed up and brought back. The check at the end of a
 * restore must find nothing wrong with a good copy, or nobody could restore the real server.
 *
 * A new feature's tables come into this test by themselves. Give them a row in `fill.ts`: a change
 * is tried only where there is one.
 */

/** Tables that the app may change and that the made-up restaurant leaves empty. Make it shorter. */
const STILL_EMPTY: readonly string[] = [
  'dk_bar_bills',
  'dk_bar_dry_days',
  'dk_catering_answers',
  'dk_follow_ups_answers',
  'dk_follow_ups_feedback',
  'dk_follow_ups_guests',
  'dk_follow_ups_messages',
  'dk_follow_ups_offers',
  'dk_follow_ups_replies',
  'dk_follow_ups_visits',
  'dk_games_members',
  'dk_kitchen_items',
  'dk_kitchen_orders',
  'dk_kitchen_slips',
  'dk_kitchen_tickets',
  'dk_menu_look',
  'dk_menu_outlet_items',
  'dk_orders_watchers',
  'dk_payments_accounts',
  'dk_payments_returns',
  'dk_printing_printers',
  'dk_printing_settings',
  'dk_printing_tries',
  'dk_punch_card_cards',
  'dk_punch_card_stamps',
  'dk_qr_calls',
  'dk_qr_cart_items',
  'dk_qr_carts',
  'dk_qr_disputes',
  'dk_qr_order_changes',
  'dk_qr_order_lines',
  'dk_qr_orders',
  'dk_qr_places',
  'dk_qr_service',
  'dk_qr_sittings',
  'dk_qr_super_waiters',
  'dk_qr_visit_links',
  'dk_rewards_gifts',
  'dk_shifts_events',
  'dk_shifts_handovers',
  'dk_staff_file_names',
  'dk_staff_points',
  'dk_stock_amounts',
  'dk_stock_order_lines',
  'dk_tables_issues',
  'dk_tables_orders',
];
/** They refuse a change that changes nothing, by their own trigger. */
const REFUSES = [
  'dk_accounts_entries',
  'dk_accounts_expenses',
  'dk_catering_versions',
  'dk_staff_tips',
  'dk_stock_purchases',
];
/** Refuses with another code, and only a change of the practice mark, which the check never makes. */
const OTHER_CODE = ['dk_qr_keep_practice'];

/** GitHub's machines have it. A Mac needs version 16 of it on the PATH; without it these are skipped. */
const tool = spawnSync('pg_dump', ['--version'], { encoding: 'utf8' });
const hasTools = tool.status === 0 && Number(/(\d+)/.exec(tool.stdout)?.[1]) >= 16;
const needed = process.env['GITHUB_ACTIONS'] === 'true';

describe.skipIf(!hasTools && !needed)('a restaurant with every feature, restored', () => {
  const source = testDatabases({ extraDataMigrationDirs: discoverDockMigrationDirs() });
  const folder = mkdtempSync(join(tmpdir(), 'restore-test-'));
  let copy: TestCluster;
  let original: Fingerprint;
  let report: Awaited<ReturnType<typeof restoreBackup>>;

  beforeAll(async () => {
    copy = await startCluster();
    await makeSuperadmin(source.url('flicker_owner', 'control'), {
      email: 'team@example.com',
      name: 'Team',
    });
    const databases = {
      control: openDatabase(source.url('flicker_app', 'control')),
      data: openDatabase(source.url('flicker_app', 'data')),
      signup: openDatabase(source.url('flicker_auth', 'control')),
      admin: openDatabase(source.url('flicker_admin', 'control')),
    };
    try {
      await makeTestCafe({
        databases,
        docks,
        secret: 'unit-test-placeholder-only-value-not-real',
        origin: 'https://app.flicker.example.com',
        email: 'owner@example.com',
        pins: { owner: '2580', manager: '8642', cashier: '1593', waiter: '4826', kitchen: '7391' },
      });
    } finally {
      await Promise.all(Object.values(databases).map((db) => db.close()));
    }
    await createBackupRole(source.url('postgres', 'postgres'));
    const as = (database: 'control' | 'data') =>
      source.url('postgres', database).replace('postgres@', 'flicker_backup@');
    const identity = await newKey();
    const recipient = await publicHalf(identity);
    const saved = await runBackup({
      urls: { flicker_control: as('control'), flicker_data: as('data') },
      recipient,
      directory: join(folder, 'backups'),
    });
    const lists = join(folder, 'deleted');
    await saveDeleted({ url: as('data'), recipient, directory: lists });
    original = await fingerprint(source);
    report = await restoreBackup({
      url: copy.url('postgres', 'postgres'),
      identity,
      folder: saved,
      lists,
    });
  }, 180_000);
  afterAll(async () => {
    await copy?.stop();
    rmSync(folder, { recursive: true, force: true });
  }, 30_000);

  const onCopy = <T>(work: Parameters<typeof withClient<T>>[1]) =>
    withClient(copy.url('postgres', 'data'), work);
  const fingerprint = (cluster: { url: TestCluster['url'] }) =>
    withClient(cluster.url('postgres', 'data'), async (c) => {
      await c.query('BEGIN');
      const found = await readFingerprint(c);
      await c.query('ROLLBACK');
      return found;
    });

  test('a good copy passes', () => {
    expect(report.problems).toEqual([]);
    expect(report.rows).toBeGreaterThan(300);
  });

  test('a change is tried in the tables of every feature', async () => {
    const empty = await onCopy(async (c) => {
      const { rows } = await c.query<{ name: string }>(
        `SELECT c.relname AS name FROM pg_class c
          WHERE c.relkind = 'r' AND c.relname LIKE 'dk\\_%' AND c.relname NOT LIKE 'dk\\_hello\\_%'
            AND has_any_column_privilege('flicker_app', c.oid, 'UPDATE') ORDER BY 1`,
      );
      const without: string[] = [];
      for (const { name } of rows) {
        if ((await c.query(`SELECT 1 FROM ${name} LIMIT 1`)).rowCount === 0) without.push(name);
      }
      return without;
    });
    expect(empty).toEqual(STILL_EMPTY);
  });

  test('a trigger that refuses a change says so in the way the restore knows', async () => {
    // Also where there is no row yet, so that the first real one does not stop a restore.
    const others = await onCopy(async (c) => {
      const { rows } = await c.query<{ name: string }>(
        `SELECT DISTINCT p.proname AS name
           FROM pg_trigger g JOIN pg_class c ON c.oid = g.tgrelid JOIN pg_proc p ON p.oid = g.tgfoid
          WHERE NOT g.tgisinternal AND g.tgtype & 16 <> 0
            AND has_any_column_privilege('flicker_app', c.oid, 'UPDATE')
            AND (SELECT count(*) FROM regexp_matches(p.prosrc, 'RAISE EXCEPTION', 'g')) <>
                (SELECT count(*) FROM regexp_matches(
                   p.prosrc, 'ERRCODE = ''insufficient_privilege''', 'g'))`,
      );
      return rows.map((r) => r.name);
    });
    expect(others).toEqual(OTHER_CODE);
  });

  test.each([
    [
      'a missing row',
      'DELETE FROM dk_menu_items WHERE id = (SELECT id FROM dk_menu_items LIMIT 1)',
      /public\.dk_menu_items: \d+ rows became \d+/,
    ],
    [
      'a changed row',
      `UPDATE staff SET name = 'x' WHERE id = (SELECT id FROM staff LIMIT 1)`,
      /public\.staff: same number of rows, different contents/,
    ],
    [
      'a missing check',
      'ALTER TABLE dk_staff_shifts DROP CONSTRAINT dk_staff_shifts_check2',
      /missing: constraint public\.dk_staff_shifts\.dk_staff_shifts_check2/,
    ],
    [
      'a check with another limit',
      `ALTER TABLE dk_staff_shifts DROP CONSTRAINT dk_staff_shifts_check2,
         ADD CONSTRAINT dk_staff_shifts_check2 CHECK (from_minute BETWEEN 0 AND 1439
           AND to_minute > from_minute AND to_minute <= from_minute + 961)`,
      /added: constraint public\.dk_staff_shifts\.dk_staff_shifts_check2/,
    ],
    [
      'a check with OR in place of AND',
      `ALTER TABLE dk_staff_shifts DROP CONSTRAINT dk_staff_shifts_check2,
         ADD CONSTRAINT dk_staff_shifts_check2 CHECK (from_minute BETWEEN 0 AND 1439
           AND (to_minute > from_minute OR to_minute <= from_minute + 960))`,
      /added: constraint public\.dk_staff_shifts\.dk_staff_shifts_check2/,
    ],
    [
      'a lost right',
      'REVOKE UPDATE (note) ON dk_accounts_entries FROM flicker_app',
      /missing: table public\.dk_accounts_entries\.note: UPDATE to flicker_app/,
    ],
  ])('%s is found', async (_, damage, expected) => {
    const problems = await onCopy(async (c) => {
      await c.query('BEGIN');
      await c.query(damage);
      const found = differences(original, await readFingerprint(c));
      await c.query('ROLLBACK');
      return found;
    });
    expect(problems.join('\n')).toMatch(expected);
  });

  describe.each(REFUSES)('%s refuses on purpose', (table) => {
    const guard = () =>
      onCopy(async (c) => {
        // The one that lets most changes through and stops this one, not "never delete".
        const { rows } = await c.query<{ name: string; fn: string }>(
          `SELECT g.tgname AS name, p.proname AS fn FROM pg_trigger g JOIN pg_proc p ON p.oid = g.tgfoid
            WHERE g.tgrelid = $1::regclass AND NOT g.tgisinternal
              AND pg_get_triggerdef(g.oid) LIKE '% BEFORE UPDATE%FOR EACH ROW%'`,
          [table],
        );
        return rows;
      });
    /** Damages the copy for real, because `tryUpdates` works in transactions of its own. */
    const after = (damage: string, repair: string) =>
      onCopy(async (c) => {
        await c.query(damage);
        try {
          return { ...(await tryUpdates(c)), rules: differences(original, await seen(c)) };
        } finally {
          await c.query(repair);
        }
      });
    const seen = async (c: Parameters<typeof readFingerprint>[0]) => {
      await c.query('BEGIN');
      const found = await readFingerprint(c);
      await c.query('ROLLBACK');
      return found;
    };

    test('and a trigger that is gone or switched off is found', async () => {
      const guards = await guard();
      expect(guards.length).toBeGreaterThan(0);
      for (const { name } of guards) {
        const off = await after(
          `ALTER TABLE ${table} DISABLE TRIGGER ${name}`,
          `ALTER TABLE ${table} ENABLE TRIGGER ${name}`,
        );
        expect(off.rules.join('\n')).toContain(`missing: trigger CREATE TRIGGER ${name} `);
        const gone = await onCopy(async (c) => {
          await c.query('BEGIN');
          await c.query(`DROP TRIGGER ${name} ON ${table}`);
          const found = differences(original, await readFingerprint(c));
          await c.query('ROLLBACK');
          return found;
        });
        expect(gone.join('\n')).toContain(`missing: trigger CREATE TRIGGER ${name} `);
      }
    });

    test('but not when a right is what stops it', async () => {
      // Without SELECT on the column the change reads, Postgres refuses before any trigger runs.
      const { problems } = await after(
        `REVOKE SELECT ON ${table} FROM flicker_app;
         GRANT SELECT (tenant_id) ON ${table} TO flicker_app`,
        `REVOKE SELECT (tenant_id) ON ${table} FROM flicker_app;
         GRANT SELECT ON ${table} TO flicker_app`,
      );
      expect(problems).toEqual([`${table}: a change by flicker_app failed with 42501`]);
    });

    test('nor when another restaurant reaches the row', async () => {
      const { problems } = await after(
        `ALTER TABLE ${table} DISABLE ROW LEVEL SECURITY`,
        `ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`,
      );
      expect(problems).toEqual([`${table}: a change by flicker_app failed with 42501`]);
    });
  });

  test('the copy is as good at the end as it was', async () => {
    expect(differences(original, await fingerprint(copy))).toEqual([]);
    expect((await onCopy(tryUpdates)).problems).toEqual([]);
  });
});
