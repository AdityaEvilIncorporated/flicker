import { randomUUID } from 'node:crypto';
import {
  createDockCalls,
  defineDock,
  oneTransactionAtATime,
  type CallerIdentity,
  type DockState,
} from '@flicker/dock-sdk';
import { menuCalls } from '@flicker/schemas';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { line, menuWorld, NOON, rupees } from './world';

vi.setConfig({ testTimeout: 30_000 });
const world = menuWorld();
afterEach(() => {
  world.clock.now = NOON;
});

const callerDock = defineDock({
  manifest: {
    id: 'caller',
    number: 9998,
    name: 'Caller',
    screens: [],
    tables: [],
    capabilities: { provides: [], requires: [] },
    requiresDocks: [],
    usesDocks: ['menu'],
    events: { sends: [], consumes: [] },
    settings: {},
    setupQuestions: [],
    offline: { mode: 'none', qrSupported: false },
    behaviour: { alone: 'Calls Menu in tests.', whenOff: 'Stops.' },
  },
  registerRoutes: () => undefined,
  openItems: async () => [],
});

const calls = createDockCalls([world.dock, callerDock]);

const staffCaller = (
  place: Awaited<ReturnType<typeof world.restaurant>>,
  role: 'waiter' | 'cashier' | 'manager',
): CallerIdentity => ({
  kind: 'staff',
  principal: {
    kind: 'staff',
    tenantId: place.tenantId,
    role,
    staffId: role === 'cashier' ? randomUUID() : place.people[role],
    name: role,
    sessionId: randomUUID(),
    device: {
      tenantId: place.tenantId,
      id: randomUUID(),
      outletId: place.outletId,
      name: 'Till',
      billSeries: 'A',
      idleLockMinutes: 15,
      kitchenScreen: false,
    },
  },
});

const ownerCaller = (place: Awaited<ReturnType<typeof world.restaurant>>): CallerIdentity => ({
  kind: 'staff',
  principal: {
    kind: 'owner',
    tenantId: place.tenantId,
    role: 'owner',
    userId: place.userId,
  },
});

const dinerCaller = (tenantId: string): CallerIdentity => ({
  kind: 'diner',
  visit: { tenantId, visitId: randomUUID(), placeId: randomUUID() },
});

const menuAs = (tenantId: string, caller: CallerIdentity, menuState: DockState = 'on') =>
  calls.from('caller', {
    session: { tenantId },
    states: { caller: 'on', menu: menuState },
    caller,
    db: world.get().dataDb,
  })('menu', menuCalls);

describe('menu calls between docks (T-031)', () => {
  test('readMenu and priceItems answer staff, diner and event only when Menu is on (D-016)', async () => {
    const place = await world.restaurant();
    const bread = await place.addItem({ name: 'Naan', prices: rupees(4_000) });
    const curry = await place.addItem({ name: 'Dal', prices: rupees(16_000) });
    const combo = await place.addItem({
      name: 'Meal',
      prices: rupees(18_000),
      parts: [
        { itemId: bread, count: 2 },
        { itemId: curry, count: 1 },
      ],
    });
    const chosen = line(combo);

    for (const caller of [
      staffCaller(place, 'cashier'),
      dinerCaller(place.tenantId),
      { kind: 'event' as const },
    ]) {
      const read = await menuAs(place.tenantId, caller).readMenu({ channel: 'dine_in' });
      expect(read.ok).toBe(true);
      if (!read.ok) throw new Error('expected ok');
      const items = read.value.categories.flatMap((c) => c.items);
      expect(items.find((i) => i.itemId === combo)?.soldOut).toBe(false);

      const priced = await menuAs(place.tenantId, caller).priceItems({
        channel: 'dine_in',
        items: [chosen],
        agreed: [],
      });
      expect(priced).toMatchObject({ ok: true, value: { totalPaise: 18_000 } });
    }

    for (const offState of ['off', 'stopped', 'unapproved'] as const) {
      const api = menuAs(place.tenantId, staffCaller(place, 'cashier'), offState);
      expect(await api.readMenu({ channel: 'dine_in' })).toEqual({
        ok: false,
        refusal: { reason: 'not_available' },
      });
      expect(await api.priceItems({ channel: 'dine_in', items: [chosen], agreed: [] })).toEqual({
        ok: false,
        refusal: { reason: 'not_available' },
      });
    }
  });

  test('a combo stops selling when a required part is sold out (D-016)', async () => {
    const place = await world.restaurant();
    const bread = await place.addItem({ name: 'Roti', prices: rupees(3_000) });
    const combo = await place.addItem({
      name: 'Thali',
      prices: rupees(22_000),
      parts: [{ itemId: bread, count: 2 }],
    });
    const waiter = menuAs(place.tenantId, staffCaller(place, 'waiter'));
    const changeId = randomUUID();
    expect(
      await waiter.markSoldOut({
        changeId,
        targetId: bread,
        soldOut: true,
        markedAt: NOON.toISOString(),
      }),
    ).toEqual({ ok: true, value: { targetId: bread, soldOut: true } });

    // Read marks the combo sold out, and pricing refuses it naming the missing part.
    const read = await menuAs(place.tenantId, dinerCaller(place.tenantId)).readMenu({
      channel: 'dine_in',
    });
    expect(read.ok).toBe(true);
    if (!read.ok) throw new Error('expected ok');
    const found = read.value.categories.flatMap((c) => c.items).find((i) => i.itemId === combo);
    expect(found?.soldOut).toBe(true);

    const chosen = line(combo);
    expect(
      await menuAs(place.tenantId, dinerCaller(place.tenantId)).priceItems({
        channel: 'dine_in',
        items: [chosen],
        agreed: [],
      }),
    ).toEqual({
      ok: false,
      refusal: {
        reason: 'items_refused',
        problems: [{ lineId: chosen.lineId, problem: 'sold_out', soldOutId: bread }],
      },
    });
  });

  test('markSoldOut enforces rights, switches, repeat safety, later-wins and not_found', async () => {
    const place = await world.restaurant();
    const id = await place.addItem({ name: 'Chai' });

    // Cashier lacks stock.mark; diners and events may not mark sold out.
    for (const caller of [
      staffCaller(place, 'cashier'),
      dinerCaller(place.tenantId),
      { kind: 'event' as const },
    ]) {
      expect(
        await menuAs(place.tenantId, caller).markSoldOut({
          changeId: randomUUID(),
          targetId: id,
          soldOut: true,
          markedAt: NOON.toISOString(),
        }),
      ).toEqual({ ok: false, refusal: { reason: 'not_allowed' } });
    }

    // Off or stopped refuses writes.
    expect(
      await menuAs(place.tenantId, staffCaller(place, 'waiter'), 'off').markSoldOut({
        changeId: randomUUID(),
        targetId: id,
        soldOut: true,
        markedAt: NOON.toISOString(),
      }),
    ).toEqual({ ok: false, refusal: { reason: 'not_available' } });

    // Repeat with the same changeId runs once; different input returns id_used.
    const waiter = menuAs(place.tenantId, staffCaller(place, 'waiter'));
    const changeId = randomUUID();
    const first = {
      changeId,
      targetId: id,
      soldOut: true,
      markedAt: NOON.toISOString(),
    };
    expect(await waiter.markSoldOut(first)).toEqual({
      ok: true,
      value: { targetId: id, soldOut: true },
    });
    expect(await waiter.markSoldOut(first)).toEqual({
      ok: true,
      value: { targetId: id, soldOut: true },
    });
    expect(await waiter.markSoldOut({ ...first, soldOut: false })).toEqual({
      ok: false,
      refusal: { reason: 'id_used' },
    });
    const marks = await world.superuser<{ id: string }>(
      `SELECT id FROM dk_menu_sold_out_marks WHERE tenant_id = $1 AND target_id = $2`,
      [place.tenantId, id],
    );
    expect(marks).toHaveLength(1);
    expect((await place.menu.item(id)).soldOutBy).toBe(place.people.waiter);

    // An older mark arriving late loses to the newer mark.
    expect(
      await menuAs(place.tenantId, ownerCaller(place)).markSoldOut({
        changeId: randomUUID(),
        targetId: id,
        soldOut: false,
        markedAt: new Date(NOON.getTime() - 60_000).toISOString(),
      }),
    ).toEqual({ ok: true, value: { targetId: id, soldOut: true } });

    // Unknown target returns not_found and is not cached as a saved change.
    const retryId = randomUUID();
    expect(
      await waiter.markSoldOut({
        changeId: retryId,
        targetId: randomUUID(),
        soldOut: false,
        markedAt: NOON.toISOString(),
      }),
    ).toEqual({ ok: false, refusal: { reason: 'not_found' } });
    expect(
      await waiter.markSoldOut({
        changeId: retryId,
        targetId: id,
        soldOut: false,
        markedAt: new Date(NOON.getTime() + 60_000).toISOString(),
      }),
    ).toEqual({ ok: true, value: { targetId: id, soldOut: false } });
    expect((await place.menu.item(id)).soldOutBy).toBe(place.people.waiter);
    // An owner signed in by email leaves staffId null.
    await waiter.markSoldOut({
      changeId: randomUUID(),
      targetId: id,
      soldOut: true,
      markedAt: new Date(NOON.getTime() + 120_000).toISOString(),
    });
    await menuAs(place.tenantId, ownerCaller(place)).markSoldOut({
      changeId: randomUUID(),
      targetId: id,
      soldOut: false,
      markedAt: new Date(NOON.getTime() + 180_000).toISOString(),
    });
    expect((await place.menu.item(id)).soldOutBy).toBeNull();
  });

  test('an id already used on the menu itself is refused in a call, and the other way round', async () => {
    const place = await world.restaurant();
    const targetId = await place.addItem({ name: 'Lassi' });
    const waiter = menuAs(place.tenantId, staffCaller(place, 'waiter'));
    const mark = { targetId, soldOut: true, markedAt: NOON.toISOString() };
    const [own, called] = [randomUUID(), randomUUID()];
    const tap = (id: string) => place.menu.call('POST', '/sold-out', mark, id);
    expect((await tap(own)).status).toBe(200);
    const used = { reason: 'id_used' };
    expect(await waiter.markSoldOut({ changeId: own, ...mark })).toEqual({
      ok: false,
      refusal: used,
    });
    expect(await waiter.markSoldOut({ changeId: called, ...mark })).toMatchObject({ ok: true });
    expect(await tap(called)).toMatchObject({
      status: 409,
      body: { refusal: used },
    });
  });

  test('calls keep two restaurants apart and undo cleanly inside a caller transaction', async () => {
    const [a, b] = [await world.restaurant(), await world.restaurant()];
    const theirs = await b.addItem({ name: 'Their Curry', prices: rupees(15_000) });
    const chosen = line(theirs);

    expect(
      await menuAs(a.tenantId, staffCaller(a, 'waiter')).priceItems({
        channel: 'dine_in',
        items: [chosen],
        agreed: [],
      }),
    ).toEqual({
      ok: false,
      refusal: {
        reason: 'items_refused',
        problems: [{ lineId: chosen.lineId, problem: 'not_on_menu' }],
      },
    });
    expect(
      await menuAs(a.tenantId, staffCaller(a, 'waiter')).markSoldOut({
        changeId: randomUUID(),
        targetId: theirs,
        soldOut: true,
        markedAt: NOON.toISOString(),
      }),
    ).toEqual({ ok: false, refusal: { reason: 'not_found' } });

    const mine = await a.addItem({ name: 'My Soup' });
    await expect(
      oneTransactionAtATime(world.get().dataDb).withTenant({ tenantId: a.tenantId }, async (tx) => {
        const api = calls.from('caller', {
          session: { tenantId: a.tenantId },
          states: { caller: 'on', menu: 'on' },
          caller: staffCaller(a, 'waiter'),
          tx,
        })('menu', menuCalls);
        const res = await api.markSoldOut({
          changeId: randomUUID(),
          targetId: mine,
          soldOut: true,
          markedAt: NOON.toISOString(),
        });
        expect(res.ok).toBe(true);
        throw new Error('caller failed');
      }),
    ).rejects.toThrow('caller failed');
    expect((await a.menu.item(mine)).soldOut).toBe(false);
  });
});
