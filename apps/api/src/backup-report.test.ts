import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { testDatabases } from '@flicker/db/testing';
import { createTestRestaurants } from '@flicker/station/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { mountBackupReport, readBackups } from './backup-report';

// PIN checks are slow on purpose.
vi.setConfig({ testTimeout: 20_000 });

const HOUR = 60 * 60_000;
const NOW = Date.UTC(2030, 0, 1);
const folder = mkdtempSync(join(tmpdir(), 'backup-report-'));
const runsFile = join(folder, 'runs');
const note = fileURLToPath(new URL('../../../infra/server/note-backup.mjs', import.meta.url));

/** As `setup.sh` leaves them: no good run, nothing noted. */
function fresh() {
  writeFileSync(join(folder, 'backup'), '');
  utimesSync(join(folder, 'backup'), 0, 0);
  writeFileSync(runsFile, '');
}
const good = (hoursAgo: number) => {
  const at = new Date(NOW - hoursAgo * HOUR);
  utimesSync(join(folder, 'backup'), at, at);
};
const line = (hoursAgo: number, result: 'ok' | 'failed') =>
  `${(NOW - hoursAgo * HOUR) / 1000} ${result}\n`;
const iso = (hoursAgo: number) => new Date(NOW - hoursAgo * HOUR).toISOString();

beforeEach(fresh);
afterAll(() => rmSync(folder, { recursive: true, force: true }));

describe('what is told', () => {
  test('no run yet', async () => {
    expect(await readBackups(folder, NOW)).toEqual({ lastGood: null, old: true, runs: [] });
  });

  test('a failed run after a good one', async () => {
    good(7);
    writeFileSync(runsFile, line(7, 'ok') + line(1, 'failed'));
    expect(await readBackups(folder, NOW)).toEqual({
      lastGood: iso(7),
      old: false,
      runs: [
        { at: iso(1), ok: false },
        { at: iso(7), ok: true },
      ],
    });
  });

  test('older than a day', async () => {
    good(23);
    expect((await readBackups(folder, NOW)).old).toBe(false);
    good(25);
    expect(await readBackups(folder, NOW)).toMatchObject({ lastGood: iso(25), old: true });
  });

  test('the last five only, and nothing that is not a time and a result', async () => {
    const many = [9, 8, 7, 6, 5, 4, 3].map((h) => line(h, 'ok')).join('');
    writeFileSync(runsFile, `${many}/var/lib/secret failed\n123 ok extra\n${line(-2, 'ok')}17`);
    const { runs } = await readBackups(folder, NOW);
    expect(runs.map((r) => r.at)).toEqual([3, 4, 5, 6, 7].map(iso));
  });

  test('a time in the future, or no files at all, counts as no good backup', async () => {
    good(-2);
    expect(await readBackups(folder, NOW)).toMatchObject({ lastGood: null, old: true });
    expect(await readBackups(join(folder, 'gone'), NOW)).toEqual({
      lastGood: null,
      old: true,
      runs: [],
    });
  });
});

describe('what the service notes after a run', () => {
  const run = (result: string) =>
    spawnSync(process.execPath, [note], {
      env: { ...process.env, FLICKER_BACKUP_RUNS: runsFile, SERVICE_RESULT: result },
      encoding: 'utf8',
    });

  test('success and every kind of failure, the last ten kept', async () => {
    for (let n = 0; n < 11; n += 1) expect(run('exit-code').status).toBe(0);
    run('success');
    run('timeout');
    const lines = readFileSync(runsFile, 'utf8').trim().split('\n');
    expect(lines).toHaveLength(10);
    expect(lines.slice(-2).map((l) => l.split(' ')[1])).toEqual(['ok', 'failed']);
    expect((await readBackups(folder, Date.now())).runs[1]?.ok).toBe(true);
  });

  test('the service runs it however the run ended', () => {
    const unit = readFileSync(
      new URL('../../../infra/server/systemd/flicker-backup.service', import.meta.url),
      'utf8',
    );
    expect(unit).toContain(
      'ExecStopPost=-/opt/flicker/node/bin/node infra/server/note-backup.mjs\n',
    );
  });
});

describe('who may see it', () => {
  const cluster = testDatabases();
  let world: ReturnType<typeof createTestRestaurants>;
  beforeAll(() => {
    world = createTestRestaurants(cluster);
    mountBackupReport(world.app, { staff: world.staff, directory: folder, now: () => NOW });
  });
  afterAll(() => world.close());

  test('the owner, on a till or by email, and the same for every restaurant', async () => {
    good(2);
    writeFileSync(runsFile, line(2, 'ok'));
    const expected = { lastGood: iso(2), old: false, runs: [{ at: iso(2), ok: true }] };
    for (const restaurant of [await world.restaurant(), await world.restaurant()]) {
      for (const who of [restaurant.owner, await restaurant.till('owner')]) {
        const res = await who.send('GET', '/api/backups');
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual(expected);
      }
    }
  });

  test('not a manager, a waiter or a stranger', async () => {
    const { till } = await world.restaurant();
    for (const role of ['manager', 'waiter'] as const) {
      const res = await (await till(role)).send('GET', '/api/backups');
      expect(res.status).toBe(403);
    }
    expect((await world.app.request('/api/backups')).status).toBe(401);
  });
});
