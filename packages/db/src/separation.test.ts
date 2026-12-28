import { randomUUID } from 'node:crypto';
import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, test } from 'vitest';
import * as control from './control';
import * as data from './data';
import {
  isolationProblems,
  schemaDrift,
  separationProblems,
  testDatabases,
  withClient,
} from './testing';

const db = testDatabases();
const tenants: [string, string] = [randomUUID(), randomUUID()];
const outlet = (tenantId: string) => ({ tenant_id: tenantId, id: randomUUID(), name: 'Main' });

const CONTROL_EXCEPTIONS = {
  shared: ['app.schema_migrations', 'public.tenants'],
  policies: [
    'public.tenants.app_own_tenant',
    'public.tenants.auth_member_tenants',
    'public.tenants.jobs_list_tenants',
    'public.tenant_members.auth_own_memberships',
  ],
};
const DATA_EXCEPTIONS = { shared: ['app.schema_migrations'] };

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

  test('outlets of two restaurants stay apart', async () => {
    const url = db.url('flicker_app', 'data');
    expect(
      await isolationProblems({
        url,
        table: 'outlets',
        tenants,
        row: outlet,
        change: { name: 'New' },
      }),
    ).toEqual([]);
  });

  test('Drizzle matches the migrations', async () => {
    const tables = (m: object) => Object.values(m) as PgTable[];
    const drift = (name: 'control' | 'data', m: object) =>
      withClient(db.url('postgres', name), (c) => schemaDrift(c, tables(m)));
    expect(await drift('control', control)).toEqual([]);
    expect(await drift('data', data)).toEqual([]);
    expect(tables(data).map((t) => getTableConfig(t).name)).toContain('outlets');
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
  ])('%s', async (_, sql, expected) => {
    expect((await withTable(sql, problems)).sort()).toEqual([...expected].sort());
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
