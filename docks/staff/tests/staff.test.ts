import { randomUUID } from 'node:crypto';
import { schemaDrift, withClient } from '@flicker/db/testing';
import { runDockMatrix } from '@flicker/dock-sdk/testing';
import { strFromU8, unzipSync } from 'fflate';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import * as schema from '../db/schema';
import { DAY, NOON, staffWorld } from './world';

vi.setConfig({ testTimeout: 30_000 });
const world = staffWorld();
const { clock } = world;
const MINUTE = 60_000;
/** A time of that Monday in India, or of a later day. */
const at = (time: string, day = DAY) => new Date(`${day}T${time}:00+05:30`);
const iso = (time: string, day = DAY) => at(time, day).toISOString();
const later = (ms: number) => void (clock.now = new Date(clock.now.getTime() + ms));

beforeEach(() => void (clock.now = NOON));

describe('checking in and out', () => {
  test('with the code on the screen, which changes every 30 seconds', async () => {
    const shop = await world.restaurant();
    const [counter, phone] = [await shop.counter('manager'), await shop.till()];
    const code = await shop.codeOn(counter);
    expect(await shop.codeOn(counter)).toBe(code);
    const id = randomUUID();
    const { entry } = await phone.ok('/checks', { action: 'in', code }, id);
    expect(entry).toMatchObject({ id, staffId: phone.staffId, day: DAY, outAt: null });
    // Sent again after no answer: still one.
    expect((await phone.ok('/checks', { action: 'in', code }, id)).entry).toEqual(entry);
    expect(await phone.refused('/checks', { action: 'out', code }, id)).toBe('id_used');
    expect(await phone.refused('/checks', { action: 'in', code })).toBe('already_in');
    expect((await phone.get('/mine')).current).toEqual(entry);

    later(30_000);
    expect(await shop.codeOn(counter)).not.toBe(code);
    later(4 * 60 * MINUTE);
    expect(await phone.refused('/checks', { action: 'out', code })).toBe('code_old');
    const fresh = await shop.codeOn(counter);
    // Time to open the app and enter a PIN, and not more.
    later(89_000);
    const out = await phone.ok('/checks', { action: 'out', code: fresh });
    expect(out.entry).toMatchObject({ id, outAt: clock.now.toISOString() });
    expect(await phone.refused('/checks', { action: 'out', code: fresh })).toBe('not_in');
    expect((await phone.get('/mine')).month.minutes).toBe(241);
  });

  test('a phone alone proves nothing, and neither does a code from elsewhere', async () => {
    const [shop, other] = [await world.restaurant(), await world.restaurant()];
    const phone = await shop.till();
    expect(await phone.refused('/checks', { action: 'in', code: null })).toBe('scan_needed');
    const theirs = await other.codeOn(await other.counter());
    expect(await phone.refused('/checks', { action: 'in', code: theirs })).toBe('code_unknown');
    const ours = await shop.codeOn(await shop.counter('manager'));
    const changed = `${ours.slice(0, 2)}${ours[2] === 'A' ? 'B' : 'A'}${ours.slice(3)}`;
    expect(await phone.refused('/checks', { action: 'in', code: changed })).toBe('code_unknown');
    // A phone never shows the code, and an owner by email is nobody on the staff list.
    expect(await shop.codeOn(phone)).toBeNull();
    expect(await shop.boss.refused('/checks', { action: 'in', code: ours })).toBe('no_person');
    expect(await shop.boss.get('/mine')).toEqual({ person: false });
  });

  test('a PIN is enough at a device that stands there, until that is turned off', async () => {
    const shop = await world.restaurant();
    const counter = await shop.counter();
    expect((await counter.get('/mine')).isPoint).toBe(true);
    await counter.ok('/checks', { action: 'in', code: null });
    await shop.boss.ok(`/points/${counter.deviceId}`, { isOn: false });
    later(MINUTE);
    expect(await counter.refused('/checks', { action: 'out', code: null })).toBe('scan_needed');
    expect(await shop.codeOn(counter)).toBeNull();
  });

  test('the printed code counts for its day, and only if the owner allows it', async () => {
    const shop = await world.restaurant();
    const phone = await shop.till();
    expect((await shop.boss.call('GET', '/printed')).status).toBe(403);
    const allow = (printedCode: boolean) =>
      shop.boss.call('PATCH', '/api/settings/staff', { printedCode });
    expect((await allow(true)).status).toBe(200);
    const { day, codes } = await shop.boss.get('/printed');
    expect(day).toBe(DAY);
    const { code } = codes[0];
    later(5 * 60 * MINUTE);
    await phone.ok('/checks', { action: 'in', code });
    await allow(false);
    expect(await phone.refused('/checks', { action: 'out', code })).toBe('printed_off');
    await allow(true);
    clock.now = at('00:10', '2026-12-29');
    expect(await phone.refused('/checks', { action: 'out', code })).toBe('code_old');
  });

  test('a forgotten check-out stops nobody the next day, and a manager is told', async () => {
    const shop = await world.restaurant();
    const counter = await shop.counter();
    const manager = await shop.till('manager');
    const { entry } = await counter.ok('/checks', { action: 'in', code: null });
    clock.now = at('09:00', '2026-12-29');
    expect(await counter.refused('/checks', { action: 'out', code: null })).toBe('not_in');
    await counter.ok('/checks', { action: 'in', code: null });
    const seen = await manager.get('/here');
    expect(seen.forgot).toMatchObject([{ id: entry.id, staffId: counter.staffId }]);
    expect(seen.here).toHaveLength(1);
  });

  test('without internet it arrives once, and what cannot be so waits', async () => {
    const shop = await world.restaurant();
    clock.now = new Date();
    const [counter, phone] = [await shop.counter(), await shop.till('manager')];
    const code = await shop.codeOn(counter);
    const [tablet, alone] = [await shop.offline(counter), await shop.offline(phone)];
    const [id, began] = [randomUUID(), new Date(Date.now() - 3 * MINUTE)];
    expect(await tablet({ action: 'in', code: null }, id, began)).toBe('saved');
    expect(await tablet({ action: 'in', code: null }, id, began)).toBe('saved');
    expect((await counter.get('/mine')).current).toMatchObject({ id, inAt: began.toISOString() });
    expect(await tablet({ action: 'in', code: null })).toBe('held: already_in');
    expect(await tablet({ action: 'out', code: null })).toBe('saved');
    expect(await tablet({ action: 'out', code: null })).toBe('held: not_in');
    // A phone without internet kept what it scanned.
    expect(await alone({ action: 'in', code: null })).toBe('held: scan_needed');
    expect(await alone({ action: 'in', code })).toBe('saved');
    const rows = await world.superuser(
      `SELECT kind, how, made_offline FROM dk_staff_changes WHERE tenant_id = $1 ORDER BY at`,
      [shop.tenantId],
    );
    expect(rows).toEqual([
      { kind: 'in', how: 'counter', made_offline: true },
      { kind: 'out', how: 'counter', made_offline: true },
      { kind: 'in', how: 'code', made_offline: true },
    ]);
  });

  test('an earlier stay that is heard of later stands beside the one that is open', async () => {
    const shop = await world.restaurant();
    clock.now = new Date();
    const counter = await shop.counter();
    const tablet = await shop.offline(counter);
    await counter.ok('/checks', { action: 'in', code: null });
    const ago = (minutes: number) => new Date(clock.now.getTime() - minutes * MINUTE);
    expect(await tablet({ action: 'in', code: null }, undefined, ago(4))).toBe('saved');
    expect(await tablet({ action: 'out', code: null }, undefined, ago(2))).toBe('saved');
    const { current, month } = await counter.get('/mine');
    expect(current.inAt).toBe(clock.now.toISOString());
    expect(month.minutes).toBe(2);
  });

  test('two taps at one moment make one entry', async () => {
    const shop = await world.restaurant();
    const counter = await shop.counter();
    const answers = await Promise.all(
      [1, 2, 3].map(() => counter.call('POST', '/checks', { action: 'in', code: null })),
    );
    expect(answers.map((a) => a.status).sort()).toEqual([200, 409, 409]);
  });
});

describe('what a manager writes down', () => {
  test('needs a reason, and the first entry stays in the history', async () => {
    const shop = await world.restaurant();
    const [manager, person] = [await shop.till('manager'), await shop.hire('Joseph')];
    const span = { inAt: iso('09:00'), outAt: iso('11:00') };
    const add = { staffId: person, ...span };
    expect((await manager.call('POST', '/entries', { ...add, reason: ' ' })).status).toBe(400);
    const id = randomUUID();
    await manager.ok('/entries', { ...add, reason: 'Forgot' }, id);
    await manager.ok('/entries', { ...add, reason: 'Forgot' }, id);
    const fixed = { inAt: iso('08:30'), outAt: iso('11:30') };
    await manager.ok(`/entries/${id}/fix`, { ...fixed, seen: span, reason: 'Phone problem' });
    // Somebody else still had the old times on the screen.
    const late = { ...span, seen: span, reason: 'Other' };
    expect(await manager.refused(`/entries/${id}/fix`, late)).toBe('changed');
    const { entry, changes } = await manager.get(`/entries/${id}`);
    expect(entry).toMatchObject(fixed);
    expect(changes).toMatchObject([
      { kind: 'added', ...span, reason: 'Forgot', by: manager.staffId },
      { kind: 'fixed', ...fixed, reason: 'Phone problem' },
    ]);
    await manager.ok(`/entries/${id}/remove`, { seen: fixed, reason: 'Wrong person' });
    expect((await manager.get(`/days?day=${DAY}`)).entries).toEqual([]);
    expect((await manager.get(`/entries/${id}`)).changes).toHaveLength(3);
    const log = await world.superuser<{ action: string; details: object }>(
      `SELECT action, details FROM activity_log WHERE tenant_id = $1 AND action LIKE 'attendance.%'
        ORDER BY at`,
      [shop.tenantId],
    );
    expect(log.map((one) => one.action)).toEqual([
      'attendance.added',
      'attendance.fixed',
      'attendance.removed',
    ]);
    // What somebody typed never goes into the log (L-039).
    expect(JSON.stringify(log)).not.toContain('Wrong person');
  });

  test('times that cannot be are refused', async () => {
    const shop = await world.restaurant();
    const [manager, staffId] = [await shop.till('manager'), await shop.hire('Lata')];
    const add = (inAt: string, outAt: string | null, who = staffId) =>
      manager.refused('/entries', { staffId: who, inAt, outAt, reason: 'Forgot' });
    expect(await add(iso('11:00'), iso('10:00'))).toBe('out_before_in');
    expect(await add(iso('11:00'), iso('12:30'))).toBe('in_future');
    expect(await add(iso('09:00', '2026-12-26'), iso('10:00', '2026-12-27'))).toBe('too_long');
    expect(await add(iso('09:00', '2026-12-26'), null)).toBe('needs_out');
    expect(await add(iso('09:00', '2025-01-01'), iso('10:00', '2025-01-01'))).toBe('too_old');
    expect(await add(iso('09:00'), null, randomUUID())).toBe('person_unknown');
    const ok = { staffId, reason: 'Forgot' };
    await manager.ok('/entries', { ...ok, inAt: iso('09:00'), outAt: iso('11:00') });
    for (const [from, to] of [
      ['10:00', '11:30'],
      ['08:00', '09:01'],
      ['08:00', '11:30'],
      ['10:00', null],
      ['09:00', null],
    ] as const) {
      expect(await add(iso(from), to && iso(to)), `${from} ${to}`).toBe('overlaps');
    }
    await manager.ok('/entries', { ...ok, inAt: iso('11:00'), outAt: iso('11:30') });
  });

  test('a file counts once, also when it comes again', async () => {
    const shop = await world.restaurant();
    const [manager, asha, dev] = [
      await shop.till('manager'),
      await shop.hire('Asha'),
      await shop.hire('Dev'),
    ];
    const row = (staffId: string, from: string, to: string | null, day = '2026-12-27') => ({
      ...{ id: randomUUID(), staffId, inAt: iso(from, day), outAt: to && iso(to, day) },
    });
    const rows = [row(asha, '09:01', '17:02'), row(dev, '09:04', null), row(dev, '18:00', '17:00')];
    const names = [{ fileName: 'FP_09', staffId: dev }];
    const sum = await manager.ok('/file', { rows, names });
    expect(sum).toEqual({ added: 2, there: 0, wrong: 1 });
    const again = rows.map((one) => ({ ...one, id: randomUUID() }));
    expect(await manager.ok('/file', { rows: again, names })).toMatchObject({ added: 0, there: 2 });
    expect((await manager.get('/file-names')).names).toEqual(names);
    // What a manager took out does not come back with the file.
    const [first] = rows;
    const seen = { inAt: first?.inAt, outAt: first?.outAt };
    await manager.ok(`/entries/${first?.id}/remove`, { seen, reason: 'Wrong finger' });
    expect(await manager.ok('/file', { rows: again, names })).toMatchObject({ added: 0 });
    const { hours } = await manager.get('/hours?month=2026-12');
    expect(hours).toMatchObject([{ staffId: dev, name: 'Dev', minutes: 0, days: 1, open: 1 }]);
  });
});

describe('the roster', () => {
  test('staff see their own published shifts and no plans', async () => {
    const shop = await world.restaurant();
    const [manager, waiter] = [await shop.till('manager'), await shop.till()];
    const { staffId } = waiter;
    const id = randomUUID();
    const day = '2026-12-29';
    await manager.ok('/roster/shifts', { staffId, day, from: 540, to: 1020 }, id);
    await manager.ok('/roster/shifts', { staffId, day, from: 540, to: 1020 }, id);
    const theirs = async () => (await waiter.get('/mine')).shifts;
    expect(await theirs()).toEqual([]);
    await manager.ok('/roster/publish', { week: DAY });
    expect(await theirs()).toEqual([{ day, from: 540, to: 1020 }]);
    await manager.ok(`/roster/shifts/${id}`, { hours: { from: 600, to: 1080 } });
    expect(await theirs()).toEqual([{ day, from: 540, to: 1020 }]);
    expect((await manager.get(`/roster?week=${DAY}`)).shifts).toEqual([
      { id, staffId, day, hours: { from: 600, to: 1080 }, published: { from: 540, to: 1020 } },
    ]);
    await manager.ok(`/roster/shifts/${id}`, { hours: null });
    await manager.ok('/roster/publish', { week: DAY });
    expect(await theirs()).toEqual([]);
    expect((await manager.get(`/roster?week=${DAY}`)).shifts).toEqual([]);
  });

  test('refuses an overlap and a day that is over, and copies last week once', async () => {
    const shop = await world.restaurant();
    const [manager, staffId] = [await shop.till('manager'), await shop.hire('Meera')];
    const add = (day: string, from: number, to: number) => ({ staffId, day, from, to });
    await manager.ok('/roster/shifts', add(DAY, 660, 900));
    // Two shifts in one day are usual.
    await manager.ok('/roster/shifts', add(DAY, 1080, 1500));
    expect(await manager.refused('/roster/shifts', add(DAY, 840, 1100))).toBe('shifts_overlap');
    const next = add('2026-12-29', 30, 300);
    expect(await manager.refused('/roster/shifts', next)).toBe('shifts_overlap');
    expect(await manager.refused('/roster/shifts', add('2026-12-27', 540, 600))).toBe('day_over');
    expect((await manager.call('POST', '/roster/shifts', add(DAY, 0, 1000))).status).toBe(400);
    expect((await manager.call('GET', '/roster?week=2026-12-29')).status).toBe(400);
    const week = '2027-01-04';
    expect(await manager.ok('/roster/copy', { week })).toEqual({ copied: 2 });
    expect(await manager.ok('/roster/copy', { week })).toEqual({ copied: 0 });
    expect((await manager.get(`/roster?week=${week}`)).shifts).toHaveLength(2);
  });

  test('says who is here, late, still to come and not coming', async () => {
    const shop = await world.restaurant();
    const manager = await shop.till('manager');
    const [late, soon, evening, absent, gone] = await Promise.all(
      ['Late', 'Soon', 'Evening', 'Absent', 'Gone'].map((name) => shop.hire(name)),
    );
    clock.now = at('06:00');
    const counter = await shop.counter();
    for (const [staffId, from, to] of [
      [counter.staffId, 540, 1020],
      [late, 660, 1140],
      [soon, 715, 1140],
      [evening, 1020, 1320],
      [absent, 420, 600],
      [gone, 420, 600],
    ] as const) {
      await manager.ok('/roster/shifts', { staffId, day: DAY, from, to });
    }
    expect((await manager.get('/here')).later).toEqual([]);
    await manager.ok('/roster/publish', { week: DAY });
    clock.now = at('08:50');
    await counter.ok('/checks', { action: 'in', code: null });
    clock.now = NOON;
    const span = { inAt: iso('06:50'), outAt: iso('10:05') };
    await manager.ok('/entries', { staffId: gone, ...span, reason: 'Phone problem' });
    const seen = await manager.get('/here');
    const names = (list: { name: string }[]) => list.map((one) => one.name);
    expect(seen.here).toMatchObject([{ staffId: counter.staffId, inAt: iso('08:50') }]);
    expect(names(seen.late)).toEqual(['Late']);
    expect(names(seen.later)).toEqual(['Soon', 'Evening']);
    expect(names(seen.absent)).toEqual(['Absent']);
    expect(names(seen.left)).toEqual(['Gone']);
  });
});

describe('tips', () => {
  test('are shared by hours or equally, and a new split replaces the old one', async () => {
    const shop = await world.restaurant();
    const [manager, waiter] = [await shop.till('manager'), await shop.till()];
    const dev = await shop.hire('Dev');
    const reason = 'Forgot';
    await manager.ok('/entries', {
      ...{ staffId: waiter.staffId, inAt: iso('08:00'), outAt: iso('10:00'), reason },
    });
    await manager.ok('/entries', { staffId: dev, inAt: iso('08:00'), outAt: iso('09:00'), reason });
    const day = { day: DAY, upiPaise: 200, cashPaise: 101 };
    const shares = (a: number, b: number) => [
      { staffId: waiter.staffId, amountPaise: a },
      { staffId: dev, amountPaise: b },
    ];
    const id = randomUUID();
    const byHours = { ...day, way: 'hours', shares: shares(201, 100), replaces: null };
    const wrong = { ...byHours, shares: shares(151, 150) };
    expect(await manager.refused('/tips', wrong)).toBe('hours_changed');
    await manager.ok('/tips', byHours, id);
    await manager.ok('/tips', byHours, id);
    expect((await waiter.get('/mine')).month.tipsPaise).toBe(201);
    const equal = { ...day, way: 'equal', shares: shares(151, 150) };
    expect(await manager.refused('/tips', { ...equal, replaces: null })).toBe('changed');
    await manager.ok('/tips', { ...equal, replaces: id });
    expect((await waiter.get('/mine')).month.tipsPaise).toBe(151);
    const { tip, people } = await manager.get(`/tips?day=${DAY}`);
    expect(tip).toMatchObject({ way: 'equal', upiPaise: 200, cashPaise: 101 });
    expect(people).toContainEqual({ id: dev, name: 'Dev', minutes: 60, open: 0 });
    const nobody = {
      ...day,
      way: 'hours',
      shares: [{ staffId: manager.staffId, amountPaise: 301 }],
    };
    expect(await manager.refused('/tips', { ...nobody, replaces: null })).toBe('no_hours');

    expect(await shop.ask.listTips({ fromDay: DAY, toDay: DAY })).toMatchObject({
      ok: true,
      value: { tips: [{ day: DAY, upiPaise: 200, cashPaise: 101 }] },
    });
    const hours = await shop.ask.listHours({ fromDay: DAY, toDay: DAY });
    expect(hours).toMatchObject({ ok: true });
    expect(hours.ok && hours.value.hours).toContainEqual({
      ...{ staffId: waiter.staffId, day: DAY, minutes: 120, open: 0 },
    });
  });
});

describe('who may what', () => {
  const READS = ['/here', '/people', `/days?day=${DAY}`, '/hours?month=2026-12', '/file-names'];
  const MORE = [`/roster?week=${DAY}`, `/tips?day=${DAY}`, '/points', '/printed'];

  test('a waiter has their own page only', async () => {
    const shop = await world.restaurant();
    const waiter = await shop.till();
    for (const path of [...READS, ...MORE]) {
      expect((await waiter.call('GET', path)).status, path).toBe(403);
    }
    for (const path of [
      '/entries',
      '/file',
      '/roster/publish',
      '/tips',
      `/points/${randomUUID()}`,
    ]) {
      expect((await waiter.call('POST', path, {})).status, path).toBe(403);
    }
  });

  test('another restaurant sees and changes nothing', async () => {
    const [shop, other] = [await world.restaurant(), await world.restaurant()];
    const counter = await shop.counter();
    const { entry } = await counter.ok('/checks', { action: 'in', code: null });
    const shift = randomUUID();
    const plan = { staffId: counter.staffId, day: DAY, from: 540, to: 1020 };
    await shop.boss.ok('/roster/shifts', plan, shift);
    expect((await other.boss.get('/here')).here).toEqual([]);
    expect((await other.boss.get(`/days?day=${DAY}`)).entries).toEqual([]);
    expect((await other.boss.get(`/roster?week=${DAY}`)).shifts).toEqual([]);
    expect((await other.boss.call('GET', `/entries/${entry.id}`)).status).toBe(404);
    const seen = { inAt: entry.inAt, outAt: null };
    const remove = { seen, reason: 'Mischief' };
    expect(await other.boss.refused(`/entries/${entry.id}/remove`, remove)).toBe('not_found');
    expect(await other.boss.refused(`/roster/shifts/${shift}`, { hours: null })).toBe('not_found');
    expect(await other.boss.refused(`/points/${counter.deviceId}`, { isOn: true })).toBe(
      'not_found',
    );
    expect(await other.boss.refused('/roster/shifts', plan)).toBe('person_unknown');
  });

  test('switched off: old hours are read, and nothing is changed', async () => {
    const shop = await world.restaurant();
    const counter = await shop.counter();
    await counter.ok('/checks', { action: 'in', code: null });
    await shop.turn(false);
    expect((await counter.call('POST', '/checks', { action: 'out', code: null })).status).toBe(403);
    expect((await shop.boss.get(`/days?day=${DAY}`)).entries).toHaveLength(1);
    expect((await counter.send('GET', '/api/locked/device/staff/code')).status).toBe(403);
  });
});

test('works alone, beside another feature, and in every state', async () => {
  const shop = await world.restaurant();
  const staffId = await shop.hire('Asha');
  const problems = await runDockMatrix({
    dock: world.dock,
    controlDb: world.get().databases.control,
    dataDb: world.get().dataDb,
    tenantId: shop.tenantId,
    resolveSession: async (c) => {
      c.req.raw.headers.set('x-email-session', shop.ownerKey);
      return world.get().staff.resolveTenantSession(c);
    },
    setDockControl: (dockId, stopped) =>
      withClient(world.cluster.url('postgres', 'control'), async (c) => {
        await c.query(
          `INSERT INTO dock_controls (dock_id, emergency_stopped) VALUES ($1, $2)
           ON CONFLICT (dock_id) DO UPDATE SET emergency_stopped = $2`,
          [dockId, stopped],
        );
      }),
    setTenantDock: world.setSwitch,
    probeWrite: (app, origin, recordId) => {
      // Each one is a stay of its own, still open.
      later(1_000);
      return app.request('/api/docks/staff/entries', {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json', 'x-record-id': recordId },
        body: JSON.stringify({
          ...{ staffId, inAt: clock.now.toISOString(), outAt: null, reason: 'Forgot' },
        }),
      });
    },
    probeRead: (app) => app.request(`/api/docks/staff/days?day=${DAY}`),
    readContains: async (res, recordId) => (await res.text()).includes(recordId),
  });
  expect(problems).toEqual([]);
});

describe('the records', () => {
  test('cannot be rewritten, and the export leaves the key out', async () => {
    const shop = await world.restaurant();
    const counter = await shop.counter();
    await counter.ok('/checks', { action: 'in', code: null });
    await shop.codeOn(counter);
    const session = { tenantId: shop.tenantId };
    const { dataDb } = world.get();
    for (const change of [
      (tx: Parameters<Parameters<typeof dataDb.withTenant>[1]>[0]) =>
        tx.update(schema.changes).set({ reason: 'x' }),
      (tx: Parameters<Parameters<typeof dataDb.withTenant>[1]>[0]) => tx.delete(schema.entries),
    ]) {
      await expect(dataDb.withTenant(session, change)).rejects.toMatchObject({
        cause: { code: '42501' },
      });
    }
    const res = await shop.owner.send('POST', '/api/export', {});
    const files = unzipSync(new Uint8Array(await res.arrayBuffer()));
    const keys = strFromU8(files['dk_staff_keys.csv'] ?? new Uint8Array());
    expect(Object.keys(files)).toContain('dk_staff_entries.csv');
    expect(keys).not.toContain('code_secret');
  });

  test('match the database', async () => {
    const drift = await withClient(world.cluster.url('postgres', 'data'), (c) =>
      schemaDrift(c, Object.values(schema)),
    );
    expect(drift).toEqual([]);
  });
});

describe('several outlets', () => {
  test('a manager of one sees its hours, roster, tips and devices, and no others', async () => {
    const shop = await world.restaurant();
    const there = await shop.second();
    const counter = await shop.counter();
    const { entry } = await counter.ok('/checks', { action: 'in', code: null });
    const shift = randomUUID();
    const plan = { staffId: counter.staffId, day: DAY, from: 540, to: 1020 };
    await shop.boss.ok('/roster/shifts', plan, shift);
    await shop.boss.ok('/roster/publish', { week: DAY });
    later(60 * MINUTE);
    await counter.ok('/checks', { action: 'out', code: null });
    const tips = { day: DAY, upiPaise: 100, cashPaise: 0, way: 'equal', replaces: null };
    await shop.boss.ok('/tips', {
      ...tips,
      shares: [{ staffId: counter.staffId, amountPaise: 100 }],
    });

    const { manager } = there;
    expect(await manager.get('/here')).toMatchObject({ here: [], left: [], late: [] });
    expect((await manager.get(`/days?day=${DAY}`)).entries).toEqual([]);
    expect((await manager.get(`/hours?month=${DAY.slice(0, 7)}`)).hours).toEqual([]);
    expect((await manager.get(`/roster?week=${DAY}`)).shifts).toEqual([]);
    expect((await manager.get(`/tips?day=${DAY}`)).tip).toBeNull();
    expect((await manager.get('/points')).points.map((p: { id: string }) => p.id)).toEqual([
      manager.deviceId,
    ]);
    expect((await manager.call('GET', `/entries/${entry.id}`)).status).toBe(404);
    const remove = { seen: { inAt: entry.inAt, outAt: null }, reason: 'Mischief' };
    expect(await manager.refused(`/entries/${entry.id}/remove`, remove)).toBe('not_found');
    expect(await manager.refused(`/roster/shifts/${shift}`, { hours: null })).toBe('not_found');
    expect(await manager.refused(`/points/${counter.deviceId}`, { isOn: false })).toBe('not_found');

    // Their own, which the first outlet does not see. Both share tips of the same day.
    const mine = { staffId: manager.staffId, day: DAY, from: 600, to: 900 };
    await manager.ok('/roster/shifts', mine);
    await manager.ok('/tips', {
      ...tips,
      shares: [{ staffId: manager.staffId, amountPaise: 100 }],
    });
    expect((await manager.get(`/roster?week=${DAY}`)).shifts).toHaveLength(1);
    expect((await shop.boss.get(`/roster?week=${DAY}`)).shifts).toHaveLength(1);
    expect(await shop.boss.refused('/roster/shifts', mine)).toBe('person_unknown');
    expect((await shop.boss.get('/people')).people.map((p: { id: string }) => p.id)).not.toContain(
      manager.staffId,
    );
  });

  test('nobody is at two of them at once, and everyone sees all their own hours', async () => {
    const shop = await world.restaurant();
    const there = await shop.second();
    const counter = await shop.counter();
    const phone = await shop.till();
    const { entry } = await counter.ok('/checks', { action: 'in', code: null });
    const plan = { staffId: counter.staffId, day: DAY, from: 540, to: 1020 };
    await shop.boss.ok('/roster/shifts', plan);
    expect(await there.boss.refused('/roster/shifts', plan)).toBe('shifts_overlap');
    const wrong = { staffId: counter.staffId, inAt: entry.inAt, outAt: null, reason: 'Forgot' };
    expect(await there.boss.refused('/entries', wrong)).toBe('overlaps');

    // Out with the code of the other outlet: the hours stay where they began.
    await there.boss.ok(`/points/${there.manager.deviceId}`, { isOn: true });
    later(60 * MINUTE);
    const code = await shop.codeOn(there.manager);
    expect(await phone.refused('/checks', { action: 'in', code })).toBe('already_in');
    await phone.ok('/checks', { action: 'out', code });
    later(MINUTE);
    await phone.ok('/checks', { action: 'in', code: await shop.codeOn(there.manager) });
    expect((await shop.boss.get(`/days?day=${DAY}`)).entries).toHaveLength(1);
    expect((await there.manager.get(`/days?day=${DAY}`)).entries).toHaveLength(1);
    later(30 * MINUTE);
    await phone.ok('/checks', { action: 'out', code: await shop.codeOn(there.manager) });
    expect((await phone.get('/mine')).month.minutes).toBe(90);
  });
});
