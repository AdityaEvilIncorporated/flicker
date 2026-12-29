import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { StationEnv } from '@flicker/station';
import { Hono } from 'hono';
import { afterAll, beforeEach, expect, test } from 'vitest';
import { mountBackupAlarm } from './backups';

const MINUTE = 60_000;
const NOW = Date.UTC(2030, 0, 1);
const folder = mkdtempSync(join(tmpdir(), 'backup-alarm-'));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const app = new Hono<StationEnv>();
mountBackupAlarm(app, folder, () => NOW);
const alarm = async () => {
  const r = await app.request('/api/health/backups');
  return { status: r.status, body: await r.json() };
};
/** The last good run was this many minutes ago. */
const ran = (name: 'backup' | 'deleted', minutesAgo: number) => {
  const at = new Date(NOW - minutesAgo * MINUTE);
  writeFileSync(join(folder, name), '');
  utimesSync(join(folder, name), at, at);
};
const QUIET = { status: 200, body: { ok: true } };
const RINGS = { status: 503, body: { ok: false } };

beforeEach(() => {
  ran('backup', 0);
  ran('deleted', 0);
});

test('quiet while both ran lately, also after a single failure', async () => {
  expect(await alarm()).toEqual(QUIET);
  ran('backup', 12 * 60 + 30);
  ran('deleted', 11);
  expect(await alarm()).toEqual(QUIET);
});

test('goes off when either has failed several times in a row, and stops by itself', async () => {
  ran('backup', 13 * 60 + 1);
  expect(await alarm()).toEqual(RINGS);
  ran('backup', 1);
  expect(await alarm()).toEqual(QUIET);
  ran('deleted', 21);
  expect(await alarm()).toEqual(RINGS);
});

test('goes off when it cannot tell', async () => {
  rmSync(join(folder, 'deleted'));
  expect(await alarm()).toEqual(RINGS);
  ran('deleted', -60);
  expect(await alarm()).toEqual(RINGS);
});
