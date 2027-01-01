import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { discoverDockMigrationDirs } from '@flicker/db';
import { testDatabases, withClient } from '@flicker/db/testing';
import { mountDocks } from '@flicker/dock-sdk';
import { runDockMatrix, standInDock } from '@flicker/dock-sdk/testing';
import {
  billingCalls,
  menuCalls,
  ordersCalls,
  paymentsCalls,
  qrCalls,
  shiftsCalls,
  type BillChange,
  type Callable,
  type ChangeEntry,
  type DockCallSet,
} from '@flicker/schemas';
import {
  fakeBilling,
  fakeMenu,
  fakeOrders,
  fakePayments,
  fakeQr,
  makeFake,
} from '@flicker/schemas/testing';
import { createTestRestaurants } from '@flicker/station/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { createReportsDock } from '../api/index';

vi.setConfig({ testTimeout: 30_000 });
/** Noon in India. */
const NOON = new Date('2026-12-28T06:30:00Z');
const DAYS = 'fromDay=2026-12-27&toDay=2026-12-28';
const cluster = testDatabases({ extraDataMigrationDirs: discoverDockMigrationDirs() });
const clock = { now: NOON };
const dock = createReportsDock({ now: () => clock.now });
const OTHERS = ['billing', 'orders', 'payments', 'shifts', 'menu', 'qr'] as const;

type Closed = Extract<
  Awaited<ReturnType<Callable<typeof shiftsCalls>['listClosedShifts']>>,
  { ok: true }
>['value']['shifts'][number];
type Petty = Extract<
  Awaited<ReturnType<Callable<typeof shiftsCalls>['listPettyCash']>>,
  { ok: true }
>['value']['moves'][number];

function pretend() {
  const closed: Closed[] = [];
  const petty: Petty[] = [];
  const shifts = makeFake(shiftsCalls, {
    listClosedShifts: () => ({ ok: true as const, value: { shifts: closed } }),
    listPettyCash: () => ({ ok: true as const, value: { moves: petty } }),
  });
  return {
    ...{ billing: fakeBilling(), orders: fakeOrders(), payments: fakePayments() },
    ...{ menu: fakeMenu(), qr: fakeQr(), shifts: { ...shifts, closed, petty } },
  };
}
let fakes = pretend();
/** Always the pretend dock of the test that runs now. */
const ofNow = <S extends DockCallSet>(contract: S, id: (typeof OTHERS)[number]) =>
  Object.fromEntries(
    Object.keys(contract).map((name) => [
      name,
      (input: never) => (fakes[id].calls as Record<string, (i: never) => unknown>)[name]?.(input),
    ]),
  ) as Callable<S>;
const stand = <S extends DockCallSet>(id: (typeof OTHERS)[number], number: number, contract: S) =>
  standInDock({ id, number, contract, calls: ofNow(contract, id) });
const docks = [
  dock,
  stand('billing', 3, billingCalls),
  stand('orders', 2, ordersCalls),
  stand('payments', 4, paymentsCalls),
  stand('shifts', 9, shiftsCalls),
  stand('menu', 1, menuCalls),
  stand('qr', 8, qrCalls),
];

let world: ReturnType<typeof createTestRestaurants>;
beforeAll(() => {
  world = createTestRestaurants(cluster);
  mountDocks(world.app, docks, {
    controlDb: world.databases.control,
    dataDb: world.dataDb,
    resolveSession: world.staff.resolveTenantSession,
  });
});
beforeEach(() => {
  fakes = pretend();
  clock.now = NOON;
});
afterAll(() => world.close());

const inData = (text: string, values: unknown[] = []) =>
  withClient(cluster.url('postgres', 'data'), async (c) => (await c.query(text, values)).rows);
const inControl = (text: string, values: unknown[]) =>
  withClient(cluster.url('postgres', 'control'), (c) => c.query(text, values));
const turn = (tenantId: string, dockId: string, flags = { approved: true, enabled: true }) =>
  inControl(
    `INSERT INTO tenant_docks (tenant_id, dock_id, approved, enabled) VALUES ($1, $2, $3, $4)
     ON CONFLICT (tenant_id, dock_id) DO UPDATE SET approved = $3, enabled = $4`,
    [tenantId, dockId, flags.approved, flags.enabled],
  );

async function restaurant(on: readonly (typeof OTHERS)[number][] = OTHERS) {
  const place = await world.restaurant();
  for (const id of ['reports', ...on]) await turn(place.tenantId, id);
  const get = async (path: string, by = place.owner) => {
    const res = await by.send('GET', `/api/docks/reports${path}`);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { status: res.status, body: (await res.json()) as any };
  };
  const read = async (path: string) => {
    const { status, body } = await get(path);
    expect(status, JSON.stringify(body)).toBe(200);
    return body;
  };
  return { ...place, get, read };
}

const billDay = (day: string, changes: object = {}) => ({
  ...{ day, bills: 2, taxablePaise: 100_000, cgstPaise: 2_500, sgstPaise: 2_500, vatPaise: 0 },
  ...{ roundOffPaise: 0, totalPaise: 105_000, discountPaise: 1_000, serviceChargePaise: 0 },
  ...{ refundedPaise: 0, chargeOffPaise: 0, ...changes },
});
const change = (kind: BillChange, about: string, changes: Partial<ChangeEntry> = {}) => ({
  ...{ kind, id: randomUUID(), title: 'A/2627/000001', about, at: NOON.toISOString() },
  ...{ amountPaise: 5_000, reason: 'Cold food', staffId: null, approvedBy: null, ...changes },
});
const thali = {
  ...{ name: 'Thali', variantName: 'Large', unit: 'piece' as const },
  ...{ quantity: 4, amountPaise: 80_000 },
};

describe('the figures', () => {
  test('the summary puts every feature together', async () => {
    const shop = await restaurant();
    fakes.billing.report.days.push(
      billDay('2026-12-26'),
      billDay('2026-12-27'),
      billDay('2026-12-28', { refundedPaise: 10_000 }),
    );
    fakes.orders.report.days.push(
      { day: '2026-12-27', channel: 'dine_in', orders: 2, amountPaise: 60_000 },
      { day: '2026-12-28', channel: 'dine_in', orders: 1, amountPaise: 20_000 },
      { day: '2026-12-28', channel: 'parcel', orders: 1, amountPaise: 15_000 },
    );
    const moved = { takenCount: 1, reversedCount: 0 };
    fakes.payments.days.push({
      ...{ day: '2026-12-28', method: 'cash', ...moved },
      ...{ takenPaise: 50_000, reversedPaise: 5_000, returnedPaise: 10_000 },
    });
    const shift = {
      ...{ shiftId: randomUUID(), deviceId: randomUUID(), outletId: null, openedBy: randomUUID() },
      ...{ openedAt: NOON.toISOString(), closedAt: NOON.toISOString(), day: '2026-12-28' },
      ...{ closedBy: null, openingPaise: 0, countedPaise: 900, expectedPaise: 1_000 },
      ...{ differencePaise: -100, reason: null },
    };
    fakes.shifts.closed.push(shift, {
      ...{ ...shift, shiftId: randomUUID(), expectedPaise: null, differencePaise: null },
    });
    const milk = {
      ...{ moveId: randomUUID(), shiftId: shift.shiftId, kind: 'paid' as const, reason: 'Milk' },
      ...{ amountPaise: 6_000, staffId: null, at: NOON.toISOString(), day: '2026-12-28' },
      isFinal: true,
    };
    fakes.shifts.petty.push(milk, { ...milk, moveId: randomUUID(), kind: 'safe' });

    const all = await shop.read(`/summary?${DAYS}`);
    expect(all.bills.all).toMatchObject({ bills: 4, totalPaise: 210_000, refundedPaise: 10_000 });
    expect(all.bills.days.map((d: { day: string }) => d.day)).toEqual(['2026-12-27', '2026-12-28']);
    expect(all.orders).toEqual({
      channels: [
        { channel: 'dine_in', orders: 3, amountPaise: 80_000 },
        { channel: 'parcel', orders: 1, amountPaise: 15_000 },
      ],
      days: [
        { day: '2026-12-27', orders: 2, amountPaise: 60_000 },
        { day: '2026-12-28', orders: 2, amountPaise: 35_000 },
      ],
    });
    expect(all.paid).toEqual([
      { method: 'upi', paise: 0 },
      { method: 'cash', paise: 35_000 },
      { method: 'card', paise: 0 },
    ]);
    expect(all.drawers).toEqual({
      ...{ closed: 2, differencePaise: -100, unexplained: 1, notCompared: 1, pettyPaise: 6_000 },
    });
    expect(all.drawersLeftOut).toBe(false);
    // Too many days for the drawers, and it says so. Not when Shifts is off.
    const long = '/summary?fromDay=2026-09-27&toDay=2026-12-28';
    expect(await shop.read(long)).toMatchObject({ drawers: null, drawersLeftOut: true });
    const longest = '/summary?fromDay=2026-09-28&toDay=2026-12-28';
    expect(await shop.read(longest)).toMatchObject({
      ...{ drawers: { closed: 2 }, drawersLeftOut: false },
    });
    await turn(shop.tenantId, 'shifts', { approved: true, enabled: false });
    expect(await shop.read(long)).toMatchObject({ drawersLeftOut: false });
  });

  test('without bills, items come from the orders. Dishes nobody bought are named', async () => {
    const shop = await restaurant();
    fakes.orders.report.items.push({ ...thali, amountPaise: 90_000 });
    fakes.billing.report.items.push(thali);
    expect(await shop.read(`/items?${DAYS}`)).toMatchObject({ source: 'bills', items: [thali] });

    fakes.billing.report.items.length = 0;
    await turn(shop.tenantId, 'billing', { approved: true, enabled: false });
    const ordered = await shop.read(`/items?${DAYS}`);
    expect(ordered).toMatchObject({ source: 'orders', items: [{ amountPaise: 90_000 }] });
    expect(ordered.unsold.length).toBeGreaterThan(0);
    await turn(shop.tenantId, 'menu', { approved: true, enabled: false });
    expect((await shop.read(`/items?${DAYS}`)).unsold).toBeNull();
  });

  test('busy hours go by the orders, or by the bills when none were taken here', async () => {
    const shop = await restaurant();
    fakes.billing.report.hours.push({ weekday: 1, hour: 14, count: 3 });
    expect(await shop.read(`/hours?${DAYS}`)).toMatchObject({
      ...{ source: 'bills', hours: [{ hour: 14, count: 3 }] },
    });
    fakes.orders.report.hours.push({ weekday: 1, hour: 13, count: 5 });
    expect(await shop.read(`/hours?${DAYS}`)).toMatchObject({
      ...{ source: 'orders', hours: [{ hour: 13, count: 5 }] },
    });
  });

  test('tax, and every change with who made it, page by page', async () => {
    const shop = await restaurant();
    const tax = { taxablePaise: 100_000, cgstPaise: 2_500, sgstPaise: 2_500, vatPaise: 0 };
    const none = { taxablePaise: 0, cgstPaise: 0, sgstPaise: 0, vatPaise: 0 };
    fakes.billing.report.taxes.push({
      ...{ regime: 'regular', taxClass: 'gst_5', billed: tax, credited: none },
    });
    const { waiter, manager } = shop.people;
    const who = { staffId: waiter, approvedBy: manager };
    fakes.billing.report.changes.push(
      ...Array.from({ length: 51 }, (_, i) => change('discount', `T${i}`, who)),
      change('service_charge', 'T1'),
    );
    const { kind, ...entry } = change('void', 'Thali');
    expect(kind).toBe('void');
    fakes.orders.report.cancelled.push(entry);
    fakes.qr.confirmed.push({ ...entry, id: randomUUID() });

    const all = await shop.read(`/taxes?${DAYS}`);
    expect(all.taxes.rates).toMatchObject([{ kind: 'gst', rate: 5, taxablePaise: 100_000 }]);
    expect(all.changes).toEqual([
      { kind: 'discount', count: 51, amountPaise: 255_000 },
      { kind: 'void', count: 0, amountPaise: 0 },
      { kind: 'refund', count: 0, amountPaise: 0 },
      { kind: 'service_charge', count: 1, amountPaise: 5_000 },
      { kind: 'cancelled_item', count: 1, amountPaise: 5_000 },
      { kind: 'confirmed_at_table', count: 1, amountPaise: 5_000 },
    ]);
    const first = await shop.read(`/changes/discount?${DAYS}`);
    expect(first.changes).toHaveLength(50);
    expect(Object.keys(first.people).sort()).toEqual([waiter, manager].sort());
    const rest = await shop.read(`/changes/discount?${DAYS}&after=${first.next}`);
    expect(rest).toMatchObject({ changes: [{ about: 'T50' }], total: 51, next: null });
    expect((await shop.read(`/changes/cancelled_item?${DAYS}`)).changes).toHaveLength(1);
    expect((await shop.get(`/changes/anything?${DAYS}`)).status).toBe(404);
  });
});

describe('only what there is', () => {
  test('alone it has nothing to show, and says so without an error', async () => {
    const shop = await restaurant([]);
    for (const id of OTHERS) await turn(shop.tenantId, id, { approved: false, enabled: false });
    fakes.billing.report.days.push(billDay('2026-12-28'));
    expect(await shop.read(`/summary?${DAYS}`)).toMatchObject({
      ...{ bills: null, orders: null, paid: null, drawers: null },
    });
    expect(await shop.read(`/items?${DAYS}`)).toMatchObject({ source: null, unsold: null });
    expect(await shop.read(`/hours?${DAYS}`)).toMatchObject({ source: null });
    expect(await shop.read(`/taxes?${DAYS}`)).toMatchObject({ taxes: null, changes: [] });
  });

  test('a feature that is off is left out, unless it has records of these days', async () => {
    const shop = await restaurant(['billing']);
    for (const id of ['orders', 'payments']) {
      await turn(shop.tenantId, id, { approved: true, enabled: false });
    }
    const empty = await shop.read(`/summary?${DAYS}`);
    expect(empty).toMatchObject({ bills: { days: [], all: { bills: 0 } }, orders: null });
    expect(empty.paid).toBeNull();
    fakes.orders.report.days.push({
      ...{ day: '2026-12-27', channel: 'dine_in', orders: 2, amountPaise: 60_000 },
    });
    expect((await shop.read(`/summary?${DAYS}`)).orders.days).toHaveLength(1);
  });

  test('says what may be missing: a silent device, and records that wait for a manager', async () => {
    const [shop, other] = [await restaurant(), await restaurant()];
    const till = await shop.till('waiter', 'Counter');
    const theirs = await other.till('waiter', 'Not theirs');
    const seen = (at: string) =>
      inData(`UPDATE staff_sessions SET last_seen_at = $2 WHERE device_id = $1`, [till.id, at]);
    const missing = async (days = DAYS) => (await shop.read(`/summary?${days}`)).missing;

    await seen('2026-12-28T06:20:00Z');
    expect(await missing()).toEqual({ devices: [], held: 0 });
    await seen('2026-12-28T06:00:00Z');
    const silent = { name: 'Counter', lastSeenAt: '2026-12-28T06:00:00.000Z' };
    expect(await missing()).toEqual({ devices: [silent], held: 0 });
    // Heard from after that day ended, so that day is whole.
    expect(await missing('fromDay=2026-12-27&toDay=2026-12-27')).toEqual({ devices: [], held: 0 });
    // It was off all day.
    clock.now = new Date('2026-12-29T06:30:00Z');
    expect((await missing('fromDay=2026-12-29&toDay=2026-12-29')).devices).toEqual([]);
    expect((await missing('fromDay=2026-12-28&toDay=2026-12-28')).devices).toEqual([silent]);

    const waiting = (tenantId: string, deviceId: string, kind: string) =>
      inData(
        `INSERT INTO sync_records (tenant_id, id, kind, device_id, made_at, received_at, status, reason, fingerprint, body)
         VALUES ($1, $2, $3, $4, $5, $5, 'held', 'bill_differs', $6, '{}')`,
        [tenantId, randomUUID(), kind, deviceId, NOON.toISOString(), 'f'.repeat(64)],
      );
    await waiting(shop.tenantId, till.id, 'billing.bill.issue');
    await waiting(shop.tenantId, till.id, 'menu.item.sold-out');
    await waiting(other.tenantId, theirs.id, 'billing.bill.issue');
    expect((await missing()).held).toBe(1);
  });
});

describe('who and when', () => {
  test('only owners and managers, and only real spans of days', async () => {
    const shop = await restaurant();
    const people = {
      manager: await shop.till('manager'),
      waiter: await shop.till('waiter'),
    };
    const paths = ['/summary', '/items', '/hours', '/taxes', '/changes/void'];
    for (const path of paths) {
      expect((await shop.get(`${path}?${DAYS}`, people.manager)).status, path).toBe(200);
      expect((await shop.get(`${path}?${DAYS}`, people.waiter)).status, path).toBe(403);
    }
    const excel = await people.waiter.send('POST', '/api/docks/reports/excel', {
      ...{ fromDay: '2026-12-28', toDay: '2026-12-28' },
    });
    expect(excel.status).toBe(403);
    for (const wrong of [
      '',
      'fromDay=2026-12-28',
      'fromDay=2026-12-28&toDay=2026-12-27',
      'fromDay=2026-02-30&toDay=2026-03-01',
      'fromDay=2025-01-01&toDay=2026-12-28',
    ]) {
      expect((await shop.get(`/summary?${wrong}`)).status, wrong).toBe(400);
    }
  });

  test('the Excel file has the same figures, keeps text as text, and is in the activity log', async () => {
    const shop = await restaurant();
    fakes.billing.report.days.push(billDay('2026-12-28', { refundedPaise: 12_345 }));
    fakes.billing.report.items.push({ ...thali, name: '=1+1 & <b>"Thali"</b>\u0007 थाली' });
    fakes.billing.report.changes.push(
      ...Array.from({ length: 501 }, (_, i) => change('refund', `T${i}`)),
    );
    const id = randomUUID();
    const span = { fromDay: '2026-12-28', toDay: '2026-12-28' };
    const res = await shop.owner.send('POST', '/api/docks/reports/excel', span, id);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toContain('report-2026-12-28.xlsx');
    const dir = mkdtempSync(join(tmpdir(), 'report-'));
    let sheets: Record<string, unknown[][]>;
    try {
      const file = join(dir, 'report.xlsx');
      writeFileSync(file, Buffer.from(await res.arrayBuffer()));
      // Another program's reading of the zip and the XML, not ours.
      sheets = JSON.parse(
        execFileSync('python3', [join(import.meta.dirname, 'read-xlsx.py'), file], {
          encoding: 'utf8',
          maxBuffer: 1e8,
        }),
      ) as Record<string, unknown[][]>;
    } finally {
      rmSync(dir, { recursive: true });
    }
    expect(Object.keys(sheets)).toEqual([
      ...['Summary', 'Bills by day', 'Orders by day', 'Items', 'Busy hours', 'Tax', 'Changes'],
    ]);
    expect(sheets['Summary']).toContainEqual(['Total billed', 1050]);
    expect(sheets['Summary']).toContainEqual(['Refunds', -123.45]);
    expect(sheets['Summary']).toContainEqual(['After refunds', 926.55]);
    // 28 December 2026, as Excel counts days.
    expect(sheets['Bills by day']?.[1]?.slice(0, 3)).toEqual([46384, 2, 1000]);
    expect(sheets['Items']?.[1]).toEqual(['=1+1 & <b>"Thali"</b> थाली', 'Large', 4, 'pieces', 800]);
    expect(sheets['Changes']).toHaveLength(502);
    expect(
      await inData(
        `SELECT action, details FROM activity_log WHERE tenant_id = $1 AND record_id = $2`,
        [shop.tenantId, id],
      ),
    ).toEqual([{ action: 'reports.downloaded', details: span }]);
  });

  test('works alone, beside a dock that is off, and in every state', async () => {
    const shop = await restaurant([]);
    // The matrix sends its own requests, so it needs the headers of somebody who is signed in.
    const sent = vi.spyOn(world.app, 'request');
    await shop.get(`/summary?${DAYS}`);
    const signedIn = { ...(sent.mock.calls[0]?.[1]?.headers as Record<string, string>) };
    sent.mockRestore();
    const body = JSON.stringify({ fromDay: '2026-12-28', toDay: '2026-12-28' });
    const problems = await runDockMatrix({
      dock,
      controlDb: world.databases.control,
      dataDb: world.dataDb,
      tenantId: shop.tenantId,
      hasOpenItems: false,
      resolveSession: async (c) =>
        c.req.header('x-email-session') === undefined
          ? { tenantId: shop.tenantId }
          : world.staff.resolveTenantSession(c),
      setDockControl: async (dockId, stopped) => {
        await inControl(
          `INSERT INTO dock_controls (dock_id, emergency_stopped) VALUES ($1, $2)
           ON CONFLICT (dock_id) DO UPDATE SET emergency_stopped = $2`,
          [dockId, stopped],
        );
      },
      setTenantDock: async (tenantId, dockId, flags) => {
        await turn(tenantId, dockId, flags);
      },
      probeWrite: (app, origin, recordId) =>
        app.request('/api/docks/reports/excel', {
          ...{ method: 'POST', body },
          headers: {
            origin,
            'content-type': 'application/json',
            'x-record-id': recordId,
            ...signedIn,
          },
        }),
      probeRead: (app) => app.request(`/api/docks/reports/summary?${DAYS}`, { headers: signedIn }),
      // It keeps no records: that it still answers is all there is to see.
      readContains: async (res) => 'missing' in ((await res.json()) as object),
    });
    expect(problems).toEqual([]);
  });
});
