import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { cp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DATA_EXCEPTIONS,
  separationProblems,
  startCluster,
  testDatabases,
  type TestCluster,
} from '@flicker/db/testing';
import { generateX25519Identity, identityToRecipient } from 'age-encryption';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { dumpFile, folderTime, outdated, prune, runBackup, type BackupOptions } from './backup';
import { saveDeleted } from './deleted';
import { differences, readFingerprint, sameForm } from './fingerprint';
import { onlyHarmless, withClient } from './postgres';
import { restoreBackup, tryUpdates } from './restore';
import { createBackupRole } from './role';

const DAY = 24 * 60 * 60_000;
const MARKER = 'Marker Name 9417';

describe('which backups are kept', () => {
  const now = Date.parse('2026-12-28T12:00:00Z');
  const name = (time: number) =>
    `${new Date(time).toISOString().slice(0, 19).replaceAll(':', '-')}Z`;

  test('all for a week, then one a day, then none', () => {
    const names = Array.from({ length: 60 * 4 }, (_, i) => name(now - (i * DAY) / 4));
    const gone = new Set(outdated(names, now));
    const kept = names.filter((n) => !gone.has(n)).map((n) => folderTime(n)?.getTime() ?? 0);
    expect(kept.filter((t) => now - t <= 7 * DAY)).toHaveLength(29);
    const older = kept.filter((t) => now - t > 7 * DAY);
    expect(older).toHaveLength(28);
    expect(Math.max(...older.map((t) => now - t))).toBeLessThanOrEqual(35 * DAY);
    // The last of an India day: 18:00 UTC is 23:30 there.
    expect(new Set(older.map((t) => new Date(t).getUTCHours()))).toEqual(new Set([18]));
  });

  test('the newest stays however old it is, and other folders are not touched', () => {
    const [newest, old] = [name(now - 400 * DAY), name(now - 401 * DAY)];
    expect(outdated(['notes', '.copied', newest, old, '2026-01-01'], now)).toEqual([old]);
  });
});

test('only the one harmless complaint of a newer pg_restore is let through', () => {
  const known =
    'pg_restore: error: could not execute query: ERROR:  unrecognized configuration parameter "transaction_timeout"\n' +
    'Command was: SET transaction_timeout = 0;\n';
  const ending = 'pg_restore: warning: errors ignored on restore: 1\n';
  expect(onlyHarmless(known + ending)).toBe(true);
  expect(onlyHarmless(`${known}pg_restore: error: could not execute query: ERROR:  x\n`)).toBe(
    false,
  );
  expect(onlyHarmless(`${known}pg_restore: error: connection lost\n`)).toBe(false);
  expect(onlyHarmless(ending)).toBe(false);
  expect(onlyHarmless('')).toBe(false);
});

describe('a rule that Postgres writes with other brackets after a restore', () => {
  test.each([
    ['((a >= 0) AND (a <= 9)) AND (b > a)', '(a >= 0) AND (a <= 9) AND (b > a)'],
    ['CHECK ((((a) AND (b)) AND (c)))', 'CHECK (((a) AND (b) AND (c)))'],
    ['((a OR b) OR c)', '(a OR b OR c)'],
    ["((a = ') AND (') AND b) AND c", "(a = ') AND (') AND b AND c"],
  ])('%s is the same rule', (before, after) => {
    expect(sameForm(before)).toBe(sameForm(after));
  });

  test.each([
    ['((a OR b) AND c)', '(a OR (b AND c))'],
    ['((a OR b) AND c)', '(a OR b AND c)'],
    ['(NOT (a AND b) AND c)', '(NOT a AND b AND c)'],
    ['((a AND b) AND c)', '((a AND b) AND d)'],
    ['f((a AND b)) AND c', 'f(a AND b) AND c'],
    ["(a = '(b AND c)' AND d)", "(a = 'b AND c' AND d)"],
    ['(a AND b)) x', '(a AND b)) y'],
  ])('%s is not %s', (before, after) => {
    expect(sameForm(before)).not.toBe(sameForm(after));
  });
});

/** GitHub's machines have it. A Mac needs `brew install libpq`; without it these are skipped. */
const hasTools = spawnSync('pg_dump', ['--version']).status === 0;
const needed = process.env['GITHUB_ACTIONS'] === 'true';

describe.skipIf(!hasTools && !needed)('backup and restore', () => {
  const source = testDatabases();
  const folder = mkdtempSync(join(tmpdir(), 'backup-test-'));
  const tenants = [randomUUID(), randomUUID()];
  const owner = randomUUID();
  const superadmin = randomUUID();
  let empty: TestCluster;
  let identity: string;
  let options: BackupOptions;
  let saved: string;

  const admin = (cluster: TestCluster, database: 'control' | 'data', sql: string) =>
    withClient(cluster.url('postgres', database), async (c) => (await c.query(sql)).rows);
  const backupUrl = (database: 'control' | 'data') =>
    source.url('postgres', database).replace('postgres@', 'flicker_backup@');

  beforeAll(async () => {
    empty = await startCluster();
    await createBackupRole(source.url('postgres', 'postgres'));
    await admin(
      source,
      'control',
      `INSERT INTO auth_users (id, email, name) VALUES ('${owner}', 'owner@example.com', 'Owner');
       INSERT INTO auth_sessions (id, user_id, token, expires_at)
         VALUES (gen_random_uuid(), '${owner}', 'made-up', now() + interval '1 day');
       INSERT INTO tenants (id, name) VALUES ('${tenants[0]}', 'One'), ('${tenants[1]}', 'Two');
       INSERT INTO tenant_docks (tenant_id, dock_id) VALUES ('${tenants[0]}', 'hello');
       INSERT INTO tenant_members (tenant_id, user_id) VALUES ('${tenants[0]}', '${owner}');
       INSERT INTO signup_requests (tenant_id, state, contact_name, contact_email)
         VALUES ('${tenants[0]}', 'approved', 'Owner', 'owner@example.com');
       INSERT INTO auth_users (id, email, name, account_kind)
         VALUES ('${superadmin}', 'admin@example.com', 'Admin', 'admin');
       INSERT INTO admin_members (user_id, level) VALUES ('${superadmin}', 'superadmin');
       INSERT INTO price_list (dock_id, price_paise, floor_paise) VALUES ('hello', 200, 100)`,
    );
    for (const tenant of tenants) {
      await admin(
        source,
        'data',
        `INSERT INTO outlets (tenant_id, id, name)
           SELECT '${tenant}', gen_random_uuid(), '${MARKER} ' || n FROM generate_series(1, 300) n`,
      );
    }
    identity = await generateX25519Identity();
    options = {
      urls: { flicker_control: backupUrl('control'), flicker_data: backupUrl('data') },
      recipient: await identityToRecipient(identity),
      directory: join(folder, 'backups'),
    };
    saved = await runBackup(options);
    await saveDeleted({
      url: options.urls.flicker_data,
      recipient: options.recipient,
      directory: lists,
    });
  }, 90_000);
  afterAll(async () => {
    await empty?.stop();
    rmSync(folder, { recursive: true, force: true });
  }, 30_000);

  const lists = join(folder, 'deleted');
  const restore = (from: string, key = identity) =>
    restoreBackup({ url: empty.url('postgres', 'postgres'), identity: key, folder: from, lists });

  test('the login can read everything and change nothing', async () => {
    await withClient(backupUrl('data'), async (c) => {
      expect((await c.query('SELECT 1 FROM outlets')).rowCount).toBe(600);
      await expect(c.query(`UPDATE outlets SET name = 'x'`)).rejects.toMatchObject({
        code: '25006',
      });
      await c.query('SET default_transaction_read_only = off');
      await expect(c.query(`UPDATE outlets SET name = 'x'`)).rejects.toMatchObject({
        code: '42501',
      });
    });
    await withClient(source.url('flicker_app', 'data'), (c) =>
      expect(c.query('SET ROLE flicker_backup')).rejects.toMatchObject({ code: '42501' }),
    );
  });

  test('what is on the disk is encrypted and private', () => {
    expect(readdirSync(options.directory)).toHaveLength(1);
    const files = readdirSync(saved).sort();
    expect(files).toEqual([
      'flicker_control.dump.age',
      'flicker_data.dump.age',
      'manifest.json.age',
    ]);
    for (const file of files) {
      const bytes = readFileSync(join(saved, file));
      expect(bytes.subarray(0, 21).toString()).toBe('age-encryption.org/v1');
      expect(bytes.includes(MARKER)).toBe(false);
      expect(bytes.includes('outlets')).toBe(false);
      expect(statSync(join(saved, file)).mode & 0o077).toBe(0);
    }
  });

  test('a run that fails leaves no backup behind and does not count as one', async () => {
    const directory = join(folder, 'failed');
    const bad = { ...options.urls, flicker_control: source.url('flicker_app', 'control') };
    await expect(runBackup({ ...options, directory, urls: bad })).rejects.toThrow();
    expect(readdirSync(directory)).toEqual([]);
    expect(await prune(directory)).toEqual([]);
  });

  test('a damaged backup or the wrong key changes nothing', async () => {
    const damaged = join(folder, 'damaged');
    await cp(saved, damaged, { recursive: true });
    const path = join(damaged, dumpFile('flicker_data'));
    const bytes = readFileSync(path);
    bytes[bytes.length - 20] = (bytes[bytes.length - 20] ?? 0) ^ 1;
    writeFileSync(path, bytes);
    await expect(restore(damaged)).rejects.toThrow('flicker_data.dump.age is damaged');
    await expect(restore(saved, await generateX25519Identity())).rejects.toThrow();
    const { rows } = await withClient(empty.url('postgres', 'postgres'), (c) =>
      c.query(`SELECT datname FROM pg_database WHERE datname LIKE 'flicker%'`),
    );
    expect(rows).toEqual([]);
  });

  test('comes back the same, works, and is never written over', async () => {
    const report = await restore(saved);
    expect(report.problems).toEqual([]);
    expect(report.rows).toBeGreaterThan(600);
    expect(report.deletedAgain).toBe(0);
    expect(report.updatesTried).toBeGreaterThanOrEqual(3);

    // Sign-ins are left out on purpose, and the person is not.
    expect(await admin(empty, 'control', 'SELECT 1 FROM auth_sessions')).toEqual([]);
    expect(await admin(empty, 'control', 'SELECT email FROM auth_users')).toHaveLength(2);

    // The same check the real databases pass. The backup login is the one known exception.
    const found = await withClient(empty.url('postgres', 'data'), (c) =>
      separationProblems(c, DATA_EXCEPTIONS),
    );
    expect(found).toEqual(['flicker_backup: has too many rights']);

    await expect(restore(saved)).rejects.toThrow('is not empty');
  }, 60_000);

  describe('the answer to a question about a sign-up', () => {
    const missing = 'signup_requests: flicker_auth could not change a row';
    const tryAfter = async (change: string) =>
      withClient(source.url('postgres', 'control'), async (c) => {
        await c.query(change);
        return (await tryUpdates(c)).problems;
      });

    test.each(['new', 'question', 'approved', 'declined'])(
      'a restaurant that is "%s" does not stop a restore, and stays so',
      async (state) => {
        expect(await tryAfter(`UPDATE signup_requests SET state = '${state}'`)).toEqual([]);
        expect(await admin(source, 'control', 'SELECT state FROM signup_requests')).toEqual([
          { state },
        ]);
      },
    );

    test('a rule that is gone or lets a stranger in is found', async () => {
      const { rows } = await withClient(source.url('postgres', 'control'), (c) =>
        c.query<{ using: string; check: string }>(
          `SELECT qual AS using, with_check AS check FROM pg_policies
            WHERE tablename = 'signup_requests' AND policyname = 'auth_answers'`,
        ),
      );
      const rule = rows[0];
      if (rule === undefined) throw new Error('auth_answers is gone');
      const make = (name: string, using: string) =>
        `CREATE POLICY ${name} ON signup_requests FOR UPDATE TO flicker_auth
           USING (${using}) WITH CHECK (${rule.check})`;
      try {
        expect(await tryAfter('DROP POLICY auth_answers ON signup_requests')).toEqual([missing]);
        expect(
          await tryAfter(
            `${make('auth_answers', 'true')};
             CREATE POLICY reads_all ON signup_requests FOR SELECT TO flicker_auth USING (true)`,
          ),
        ).toContain(`signup_requests: flicker_auth changed another restaurant's row`);
      } finally {
        await admin(
          source,
          'control',
          `DROP POLICY IF EXISTS reads_all ON signup_requests;
           DROP POLICY IF EXISTS auth_answers ON signup_requests;
           ${make('auth_answers', rule.using)}`,
        );
      }
      expect(await tryAfter('SELECT 1')).toEqual([]);
    });

    test('a right that is gone is found', async () => {
      await withClient(source.url('postgres', 'control'), async (c) => {
        await c.query('BEGIN');
        const before = await readFingerprint(c);
        await c.query('REVOKE UPDATE (answer) ON public.signup_requests FROM flicker_auth');
        const problems = differences(before, await readFingerprint(c));
        await c.query('ROLLBACK');
        expect(problems.join('\n')).toContain('missing: table public.signup_requests.answer');
      });
    });
  });

  test.each([
    ['a right', 'GRANT DELETE ON staff TO flicker_app', 'added: table public.staff: DELETE'],
    [
      'a column right',
      'REVOKE UPDATE (name) ON staff FROM flicker_app',
      'missing: table public.staff.name',
    ],
    [
      'row rules',
      'ALTER TABLE staff NO FORCE ROW LEVEL SECURITY',
      'missing: table public.staff: kind',
    ],
    [
      'a row rule',
      'DROP POLICY tenant_rows ON staff',
      'missing: row rule public.staff.tenant_rows',
    ],
    [
      'a key',
      'DROP INDEX staff_sessions_open',
      'missing: index CREATE UNIQUE INDEX staff_sessions_open',
    ],
    [
      'a setting',
      `ALTER DATABASE flicker_data SET timezone TO 'Asia/Kolkata'`,
      'missing: setting for this database',
    ],
    ['a role', 'ALTER ROLE flicker_app BYPASSRLS', 'missing: role flicker_app'],
    [
      'a lost row',
      'DELETE FROM outlets WHERE id = (SELECT id FROM outlets LIMIT 1)',
      'public.outlets: 600 rows became 599',
    ],
    [
      'a changed row',
      `UPDATE outlets SET name = 'x' WHERE id = (SELECT id FROM outlets LIMIT 1)`,
      'public.outlets: same number of rows',
    ],
  ])('notices %s', async (_, change, expected) => {
    // Everything here is undone again.
    await withClient(source.url('postgres', 'data'), async (c) => {
      await c.query('BEGIN');
      const before = await readFingerprint(c);
      await c.query(`SET LOCAL search_path = public; ${change}`);
      const problems = differences(before, await readFingerprint(c));
      await c.query('ROLLBACK');
      expect(problems.join('\n')).toContain(expected);
    });
  });
});
