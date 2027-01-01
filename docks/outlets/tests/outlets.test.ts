import { randomUUID } from 'node:crypto';
import { runDockMatrix } from '@flicker/dock-sdk/testing';
import { sample } from '@flicker/schemas/testing';
import { withClient } from '@flicker/db/testing';
import { describe, expect, test } from 'vitest';
import { averagePaise, beside, spanOf, together } from '../figures';
import { outletsDock } from '../api/index';
import { outletsWorld } from './world';

const world = outletsWorld();
const rupees = (pricePaise: number) => ({ pricePaise, parcelPaise: null, deliveryPaise: null });

describe('the outlets', () => {
  test('are added, renamed, closed and opened again by the owner', async () => {
    const { boss, tenantId, outletId } = await world.restaurant();
    expect(await boss.list()).toMatchObject([{ id: outletId, name: 'Main', closedAt: null }]);
    const id = randomUUID();
    await boss.ok('POST', '', { id, name: ' Station Road ' });
    // Sent again, it is there once.
    const twice = await boss.ok('POST', '', { id, name: 'Station Road' });
    expect(twice.outlets.map((x: { name: string }) => x.name)).toEqual(['Main', 'Station Road']);
    expect(await boss.refused('POST', '', { id: randomUUID(), name: 'station road' })).toEqual({
      reason: 'name_taken',
    });
    await boss.ok('PATCH', `/${id}`, { name: 'Lake View' });
    expect(await boss.refused('PATCH', `/${id}`, { name: 'main' })).toEqual({
      reason: 'name_taken',
    });
    await boss.ok('POST', `/${id}/close`, {});
    expect((await boss.list())[1]?.closedAt).not.toBeNull();
    // A closed outlet keeps no name from another, and cannot come back beside it.
    await boss.ok('POST', '', { id: randomUUID(), name: 'Lake View' });
    expect(await boss.refused('POST', `/${id}/reopen`)).toEqual({ reason: 'name_taken' });
    await boss.ok('PATCH', `/${id}`, { name: 'Lake View, old' });
    await boss.ok('POST', `/${id}/reopen`, {});
    expect((await boss.list()).filter((x) => x.closedAt === null)).toHaveLength(3);
    const log = await withClient(world.cluster.url('postgres', 'data'), async (c) =>
      (
        await c.query<{ action: string }>(
          `SELECT action FROM activity_log WHERE tenant_id = $1 AND action LIKE 'outlets.%' ORDER BY created_at, action`,
          [tenantId],
        )
      ).rows.map((r) => r.action),
    );
    expect(log).toEqual([
      ...['outlets.added', 'outlets.renamed', 'outlets.closed', 'outlets.added'],
      ...['outlets.renamed', 'outlets.reopened'],
    ]);
  });

  test('stay open while something is open, a device is there, or there is no other', async () => {
    const { boss, outletId, openOutlet, removeDevices } = await world.restaurant();
    expect(await boss.refused('POST', `/${outletId}/close`)).toEqual({ reason: 'last_open' });
    const there = await openOutlet();
    world.open.set(there.outletId, ['Table 4', 'Token 12']);
    expect(await boss.refused('POST', `/${there.outletId}/close`)).toEqual({
      reason: 'still_open',
      open: [{ dockId: 'orders', name: 'orders', total: 2, items: ['Table 4', 'Token 12'] }],
    });
    world.open.delete(there.outletId);
    expect(await boss.refused('POST', `/${there.outletId}/close`)).toEqual({
      reason: 'devices_there',
      devices: ['Till Second'],
    });
    expect((await boss.list())[1]?.closedAt).toBeNull();
    await removeDevices();
    await boss.ok('POST', `/${there.outletId}/close`, {});
    // The owner can still look at what it had, and adds nothing to it.
    const inIt = there.owner;
    expect((await inIt.send('GET', '/api/devices')).status).toBe(200);
    expect((await inIt.send('POST', '/api/staff', {})).status).toBe(409);
  });

  test('are the owner’s to change, and a manager of one sees only that one', async () => {
    const place = await world.restaurant();
    const there = await place.openOutlet();
    const [manager, tied, waiter] = [
      place.as(await place.till('manager')),
      place.as(there.manager),
      place.as(await place.till('waiter')),
    ];
    expect(await manager.list()).toHaveLength(2);
    expect((await tied.list()).map((x) => x.id)).toEqual([there.outletId]);
    expect((await waiter.call('GET', '')).status).toBe(403);
    for (const who of [manager, tied]) {
      for (const [method, path] of [
        ['POST', ''],
        ['PATCH', `/${there.outletId}`],
        ['POST', `/${there.outletId}/close`],
        ['POST', `/${there.outletId}/reopen`],
      ] as const) {
        const res = await who.call(method, path, { id: randomUUID(), name: 'Mine' });
        expect(res.status, `${method} ${path}`).toBe(403);
      }
    }
  });
});

describe('comparing', () => {
  const DAYS = 'fromDay=2027-01-04&toDay=2027-01-10';

  test('adds up each outlet on its own, and a manager of one sees that one', async () => {
    const place = await world.restaurant();
    const there = await place.openOutlet();
    world.days.set(place.outletId, [
      { day: '2027-01-04', bills: 3, totalPaise: 90_000, orders: 4, amountPaise: 88_000 },
      { day: '2027-01-10', bills: 1, totalPaise: 10_000, orders: 1, amountPaise: 9_000 },
      { day: '2027-01-11', bills: 9, totalPaise: 990_000, orders: 9, amountPaise: 1 },
    ]);
    world.days.set(there.outletId, [
      { day: '2027-01-05', bills: 2, totalPaise: 50_001, orders: 2, amountPaise: 50_000 },
    ]);
    const first = { outletId: place.outletId, name: 'Main', closed: false };
    const second = { outletId: there.outletId, name: 'Second', closed: false };
    const week = await place.boss.ok('GET', `/compare?${DAYS}`);
    expect(week).toEqual({
      ...{ fromDay: '2027-01-04', toDay: '2027-01-10', source: 'bills' },
      outlets: [
        { ...first, salesPaise: 100_000, orders: 5, bills: 4 },
        { ...second, salesPaise: 50_001, orders: 2, bills: 2 },
      ],
    });
    expect(week.outlets.map(averagePaise)).toEqual([25_000, 25_001]);
    expect(together(week.outlets)).toMatchObject({ salesPaise: 150_001, orders: 7, bills: 6 });
    const tied = await place.as(there.manager).ok('GET', `/compare?${DAYS}`);
    expect(tied.outlets).toEqual([week.outlets[1]]);
    expect((await place.boss.call('GET', '/compare?fromDay=x&toDay=y')).status).toBe(400);
  });

  test('goes by orders where nothing is billed, and says when there is nothing to compare', async () => {
    const some = await world.restaurant(['orders']);
    world.days.set(some.outletId, [{ day: '2027-01-04', orders: 2, amountPaise: 30_000 }]);
    const week = await some.boss.ok('GET', `/compare?${DAYS}`);
    expect(week).toMatchObject({
      source: 'orders',
      outlets: [{ salesPaise: 30_000, orders: 2, bills: null }],
    });
    expect(averagePaise(week.outlets[0])).toBe(15_000);
    const none = await world.restaurant([]);
    expect(await none.boss.ok('GET', `/compare?${DAYS}`)).toMatchObject({
      source: null,
      outlets: [{ salesPaise: 0, orders: null, bills: null }],
    });
  });

  test('goes by days, weeks from Monday, and months', () => {
    expect(spanOf('day', '2027-01-06')).toEqual({ fromDay: '2027-01-06', toDay: '2027-01-06' });
    expect(spanOf('week', '2027-01-03')).toEqual({ fromDay: '2026-12-28', toDay: '2027-01-03' });
    expect(spanOf('week', '2027-01-04')).toEqual({ fromDay: '2027-01-04', toDay: '2027-01-10' });
    expect(spanOf('month', '2028-02-10')).toEqual({ fromDay: '2028-02-01', toDay: '2028-02-29' });
    expect(beside('month', '2027-01-31', 1)).toBe('2027-02-01');
    expect(beside('week', '2027-01-04', -1)).toBe('2027-01-03');
    expect(beside('day', '2027-01-01', -1)).toBe('2026-12-31');
  });
});

describe('prices', () => {
  test('of an outlet are set by whoever manages it, and by nobody else', async () => {
    const place = await world.restaurant();
    const there = await place.openOutlet();
    const [tied, waiter] = [place.as(there.manager), place.as(await place.till('waiter'))];
    const price = { targetId: sample.dosa, prices: rupees(13_000) };
    await tied.ok('POST', `/${there.outletId}/price`, price);
    await tied.ok('POST', `/${there.outletId}/left-out`, { itemId: sample.tikka, leftOut: true });
    const { categories } = await tied.ok('GET', `/${there.outletId}/menu`);
    expect(categories[0].items[0].prices[0].own).toEqual(rupees(13_000));
    expect(categories[1].items[0].leftOut).toBe(true);
    for (const who of [tied, waiter]) {
      const at = `/${place.outletId}`;
      expect((await who.call('GET', `${at}/menu`)).status).toBe(403);
      expect((await who.call('POST', `${at}/price`, price)).status).toBe(403);
    }
    // For all outlets it takes somebody who manages all of them.
    expect((await tied.call('GET', `/prices/${sample.dosa}`)).status).toBe(403);
    expect((await tied.call('POST', '/prices', {})).status).toBe(403);

    const other = await world.restaurant();
    expect((await other.boss.call('GET', `/${there.outletId}/menu`)).status).toBe(404);
    expect((await other.boss.call('POST', `/${there.outletId}/price`, price)).status).toBe(404);
  });

  test('need Menu, and say so', async () => {
    const { boss, outletId } = await world.restaurant([]);
    expect(await boss.refused('GET', `/${outletId}/menu`)).toEqual({ reason: 'not_available' });
  });
});

describe('as a dock', () => {
  test('works alone, beside others, unapproved, stopped and switched off', async () => {
    const place = await world.restaurant([]);
    const problems = await runDockMatrix({
      dock: outletsDock,
      controlDb: world.get().databases.control,
      dataDb: world.get().dataDb,
      tenantId: place.tenantId,
      resolveSession: async (c) => {
        c.req.raw.headers.set('x-email-session', place.ownerKey);
        return world.get().staff.resolveTenantSession(c, { acrossOutlets: true });
      },
      setDockControl: (dockId, stopped) =>
        withClient(world.cluster.url('postgres', 'control'), async (c) => {
          await c.query(
            `INSERT INTO dock_controls (dock_id, emergency_stopped) VALUES ($1, $2)
             ON CONFLICT (dock_id) DO UPDATE SET emergency_stopped = $2`,
            [dockId, stopped],
          );
        }),
      setTenantDock: async (tenantId, dockId, flags) => {
        await world.setSwitch(tenantId, dockId, flags);
      },
      hasOpenItems: false,
      probeRead: (app) => app.request('/api/docks/outlets'),
      readContains: async (res, recordId) => (await res.text()).includes(recordId),
      probeWrite: (app, origin, recordId) =>
        app.request('/api/docks/outlets', {
          method: 'POST',
          headers: { origin, 'content-type': 'application/json', 'x-record-id': recordId },
          body: JSON.stringify({ id: recordId, name: `Outlet ${recordId.slice(0, 8)}` }),
        }),
    });
    expect(problems).toEqual([]);
  });

  test('another restaurant never sees or changes an outlet, and it is in the owner’s download', async () => {
    const [mine, other] = [await world.restaurant(), await world.restaurant()];
    expect((await other.boss.list()).map((x) => x.id)).toEqual([other.outletId]);
    for (const [method, path] of [
      ['PATCH', `/${mine.outletId}`],
      ['POST', `/${mine.outletId}/close`],
      ['POST', `/${mine.outletId}/reopen`],
    ] as const) {
      expect((await other.boss.call(method, path, { name: 'Taken' })).status).toBe(404);
    }
    // An outlet of somebody else cannot be chosen to work at either.
    const inside = other.byEmail(randomUUID(), mine.outletId);
    expect((await inside.send('GET', '/api/devices')).status).toBe(404);
  });
});
