import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { data, discoverDockMigrationDirs } from '@flicker/db';
import {
  isolationProblems,
  DATA_EXCEPTIONS,
  separationProblems,
  testDatabases,
  withClient,
} from '@flicker/db/testing';
import { getTableConfig } from 'drizzle-orm/pg-core';
import { beforeAll, describe, expect, test } from 'vitest';
import { lintDocks } from '../manifest-lint/lint.mjs';
import { dockTableProblems } from './separation.mjs';

// Every dock is found by itself: a dock's author cannot leave it out of these checks.
const db = testDatabases({ extraDataMigrationDirs: discoverDockMigrationDirs() });
const tenants = [randomUUID(), randomUUID()];
const base = Object.values(data).map((t) => `public.${getTableConfig(t).name}`);
const docks = [];

beforeAll(async () => {
  for (const { id, tables } of lintDocks().docks) {
    const file = fileURLToPath(new URL(`../../docks/${id}/tests/isolation.ts`, import.meta.url));
    const cases = existsSync(file) ? (await import(pathToFileURL(file).href)).isolationCases : {};
    docks.push({ id, tables, cases });
  }
  // Reading every dock takes close to the usual 10 seconds when all tests run at once.
}, 30_000);

describe('all docks together', () => {
  test('every table has forced row rules and the right grants', async () => {
    const found = await withClient(db.url('postgres', 'data'), (c) =>
      separationProblems(c, DATA_EXCEPTIONS),
    );
    expect(found).toEqual([]);
  });

  test('every table is in its manifest and has an isolation case', async () => {
    const { rows } = await withClient(db.url('postgres', 'data'), (c) =>
      c.query(`SELECT schemaname || '.' || tablename AS name FROM pg_tables
                WHERE schemaname NOT IN ('pg_catalog', 'information_schema')
                  AND schemaname || '.' || tablename <> 'app.schema_migrations'`),
    );
    expect(dockTableProblems({ actual: rows.map((r) => r.name), base, docks })).toEqual([]);
  });

  test('two restaurants stay apart in every table', async () => {
    const url = db.url('flicker_app', 'data');
    const found = [];
    for (const { cases } of docks) {
      for (const [table, c] of Object.entries(cases)) {
        found.push(...(await isolationProblems({ url, table, tenants, ...c })));
      }
    }
    expect(found).toEqual([]);
  });
});

test('forgotten tables and cases are noticed', () => {
  const problems = dockTableProblems({
    actual: ['public.outlets', 'public.dk_a_kept', 'public.dk_a_leaky', 'other.hidden'],
    base: ['public.outlets'],
    docks: [
      { id: 'a', tables: ['dk_a_kept', 'dk_a_gone'], cases: { dk_a_gone: {}, dk_a_extra: {} } },
    ],
  });
  expect(problems).toEqual([
    'dk_a_kept: has no isolation case in docks/a/tests/isolation.ts',
    'dk_a_gone: in the manifest of "a" but no migration creates it',
    'dk_a_extra: has an isolation case but is not in the manifest of "a"',
    "public.dk_a_leaky: not in any dock's manifest",
    "other.hidden: not in any dock's manifest",
  ]);
});
