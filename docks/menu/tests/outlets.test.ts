import { randomUUID } from 'node:crypto';
import { createDockCalls } from '@flicker/dock-sdk';
import { menuCalls, type OutletPrices } from '@flicker/schemas';
import type { Principal } from '@flicker/station/staff';
import { describe, expect, test } from 'vitest';
import { line, menuWorld, NOON, rupees } from './world';

const world = menuWorld();

/** A restaurant with a second outlet, and the calls of the Outlets dock at one of them or at none. */
async function twoOutlets() {
  const shop = await world.restaurant();
  const there = await shop.openOutlet();
  const asking = {
    ...world.dock,
    manifest: { ...world.dock.manifest, id: 'outlets', usesDocks: ['menu'], tables: [] },
    offers: undefined,
  } as unknown as typeof world.dock;
  const { dataDb } = world.get();
  const calls = (outletId: string | undefined, role: 'owner' | 'outlet_manager' = 'owner') => {
    const session = { tenantId: shop.tenantId, ...(outletId === undefined ? {} : { outletId }) };
    const principal: Principal =
      role === 'owner'
        ? { kind: 'owner', tenantId: shop.tenantId, role, userId: shop.userId }
        : {
            ...{ kind: 'staff', tenantId: shop.tenantId, role, name: 'Tied' },
            ...{ staffId: there.manager.staffId, sessionId: randomUUID() },
            device: {
              ...{ tenantId: shop.tenantId, id: there.manager.id, outletId: there.outletId },
              ...{ name: 'Till', billSeries: 'B', idleLockMinutes: 5, kitchenScreen: false },
            },
          };
    return createDockCalls([world.dock, asking]).from('outlets', {
      session,
      states: { menu: 'on', outlets: 'on' },
      caller: { kind: 'staff', principal },
      db: dataDb,
    })('menu', menuCalls);
  };
  const second = shop.as(there.owner);
  const own = (targetId: string, prices: OutletPrices | null, outletId = there.outletId) =>
    calls(outletId).setOutletPrice({ changeId: randomUUID(), targetId, prices });
  const leaveOut = (itemId: string, leftOut = true) =>
    calls(there.outletId).setLeftOut({ changeId: randomUUID(), itemId, leftOut });
  const total = async (at: typeof second, itemId: string, more: object = {}) =>
    (await at.price([line(itemId)], more)).value?.totalPaise;
  return { ...shop, there, second, calls, own, leaveOut, total };
}

describe('an own price', () => {
  test('counts at that outlet only, in every way of selling, until it is taken away', async () => {
    const shop = await twoOutlets();
    const dosa = await shop.addItem({ prices: { ...rupees(10_000), parcelPaise: 11_000 } });
    await shop.own(dosa, { pricePaise: 12_500, parcelPaise: null, deliveryPaise: 13_000 });
    expect(await shop.total(shop.menu, dosa)).toBe(10_000);
    expect(await shop.total(shop.second, dosa)).toBe(12_500);
    // The whole set is the outlet's own: no parcel price means the same as eaten here.
    expect(await shop.total(shop.second, dosa, { channel: 'parcel' })).toBe(12_500);
    expect(await shop.total(shop.second, dosa, { channel: 'delivery' })).toBe(13_000);
    const now = await shop.second.ok('GET', '/now?channel=dine_in');
    expect(now.value.categories[0].items[0].unitPaise).toBe(12_500);
    // The editor shows the price that all outlets share.
    expect((await shop.second.item(dosa)).prices).toMatchObject({ pricePaise: 10_000 });
    // Whoever may not edit sees what the outlet asks.
    expect((await shop.as(shop.there.manager).item(dosa)).prices).toMatchObject({
      pricePaise: 12_500,
    });

    await shop.own(dosa, null);
    expect(await shop.total(shop.second, dosa)).toBe(10_000);
  });

  test('can be that of one size, and of the first outlet', async () => {
    const shop = await twoOutlets();
    const [small, large] = [randomUUID(), randomUUID()];
    const coffee = await shop.addItem({
      prices: null,
      variants: [
        { id: small, name: 'Small', ...rupees(3_000) },
        { id: large, name: 'Large', ...rupees(5_000) },
      ],
    });
    await shop.own(large, rupees(5_500));
    await shop.own(large, rupees(4_500), shop.outletId);
    const ask = async (at: typeof shop.second, variantId: ReturnType<typeof randomUUID>) =>
      (await at.price([line(coffee, { variantId })])).value.totalPaise;
    expect([await ask(shop.menu, small), await ask(shop.menu, large)]).toEqual([3_000, 4_500]);
    expect([await ask(shop.second, small), await ask(shop.second, large)]).toEqual([3_000, 5_500]);
    // A dish with sizes has no price itself, and something unknown has none either.
    expect(await shop.own(coffee, rupees(1))).toMatchObject({ refusal: { reason: 'not_found' } });
    expect(await shop.own(randomUUID(), rupees(1))).toMatchObject({
      refusal: { reason: 'not_found' },
    });
  });

  test('of another restaurant is never reached', async () => {
    const [shop, other] = [await twoOutlets(), await twoOutlets()];
    const dosa = await shop.addItem();
    expect(await other.own(dosa, rupees(1))).toMatchObject({ refusal: { reason: 'not_found' } });
  });
});

describe('a dish left out', () => {
  test('is not on the menu there, nor is a combo with it, and cannot be ordered', async () => {
    const shop = await twoOutlets();
    const [dosa, coffee] = [await shop.addItem(), await shop.addItem()];
    const combo = await shop.addItem({ parts: [{ itemId: dosa, count: 1 }] });
    await shop.leaveOut(dosa);
    const names = async (at: typeof shop.second) =>
      (await at.ok('GET', '/now?channel=dine_in')).value.categories
        .flatMap((c: { items: { itemId: string }[] }) => c.items)
        .map((i: { itemId: string }) => i.itemId);
    expect(await names(shop.second)).toEqual([coffee]);
    expect(await names(shop.menu)).toEqual([dosa, coffee, combo]);
    for (const id of [dosa, combo]) {
      const { refusal } = await shop.second.price([line(id)]);
      expect(refusal.problems).toMatchObject([{ problem: 'not_on_menu' }]);
    }
    const staff = await shop.as(shop.there.manager).menu();
    expect(staff.items.map((i) => i.id)).toEqual([coffee]);
    await shop.leaveOut(dosa, false);
    expect(await names(shop.second)).toEqual([dosa, coffee, combo]);
  });
});

test('sold out at one outlet says nothing about another, and the later tap wins at each', async () => {
  const shop = await twoOutlets();
  const dosa = await shop.addItem();
  const minute = (n: number) => new Date(NOON.getTime() - n * 60_000);
  expect((await shop.second.mark(dosa, true, minute(5))).body).toEqual({
    targetId: dosa,
    soldOut: true,
  });
  expect((await shop.menu.item(dosa)).soldOut).toBe(false);
  expect((await shop.second.item(dosa)).soldOut).toBe(true);
  expect((await shop.second.price([line(dosa)])).refusal.problems[0].problem).toBe('sold_out');
  expect(await shop.total(shop.menu, dosa)).toBe(10_000);
  // An older tap arrives later: it changes nothing.
  expect((await shop.second.mark(dosa, false, minute(9))).body.soldOut).toBe(true);
  await shop.menu.mark(dosa, true, minute(2));
  await shop.second.mark(dosa, false, minute(1));
  expect((await shop.menu.item(dosa)).soldOut).toBe(true);
  expect((await shop.second.item(dosa)).soldOut).toBe(false);
  // Editing the dish touches no mark of either.
  const { version } = await shop.menu.item(dosa);
  await shop.menu.ok('PUT', `/items/${dosa}`, { version, record: shop.input({ name: 'New' }) });
  expect((await shop.menu.item(dosa)).soldOut).toBe(true);
});

describe('a price for all outlets', () => {
  test('shows the own prices first, and replaces only those that were named', async () => {
    const shop = await twoOutlets();
    const third = await shop.openOutlet('Third');
    const dosa = await shop.addItem();
    const all = shop.calls(undefined);
    await shop.own(dosa, rupees(12_000));
    await shop.own(dosa, rupees(13_000), third.outletId);
    const seen = await all.readOwnPrices({ targetId: dosa });
    if (!seen.ok) throw new Error(seen.refusal.reason);
    expect(seen.value.shared).toEqual(rupees(10_000));
    expect(new Set(seen.value.outlets)).toEqual(
      new Set([
        { outletId: shop.there.outletId, own: rupees(12_000) },
        { outletId: third.outletId, own: rupees(13_000) },
      ]),
    );
    const push = (replace: { outletId: string; own: OutletPrices }[], was = 10_000) =>
      all.pushPrice({
        ...{ changeId: randomUUID(), targetId: dosa },
        ...{ was: rupees(was), prices: rupees(11_000), replace },
      });
    // Somebody changed it since: nothing is saved.
    const old = { outletId: third.outletId, own: rupees(12_900) };
    expect(await push([old])).toMatchObject({ refusal: { reason: 'changed_by_someone' } });
    expect(await push([], 9_000)).toMatchObject({ refusal: { reason: 'changed_by_someone' } });
    expect(await shop.total(shop.menu, dosa)).toBe(10_000);

    expect(await push([{ outletId: third.outletId, own: rupees(13_000) }])).toMatchObject({
      value: { replaced: [third.outletId] },
    });
    expect(await shop.total(shop.menu, dosa)).toBe(11_000);
    expect(await shop.total(shop.second, dosa)).toBe(12_000);
    expect(await shop.total(shop.as(third.owner), dosa)).toBe(11_000);
  });

  test('keeps everything else of the dish, and the other sizes', async () => {
    const shop = await twoOutlets();
    const [small, large, cheese] = [randomUUID(), randomUUID(), randomUUID()];
    const id = await shop.addItem({
      description: 'Hot',
      channels: ['dine_in', 'parcel'],
      prices: null,
      variants: [
        { id: small, name: 'Small', ...rupees(3_000) },
        { id: large, name: 'Large', ...rupees(5_000) },
      ],
      groups: [
        {
          ...{ id: randomUUID(), name: 'Extra', min: 0, max: 1 },
          choices: [{ id: cheese, name: 'Cheese', pricePaise: 500 }],
        },
      ],
    });
    const before = await shop.menu.item(id);
    await shop.calls(undefined).pushPrice({
      ...{ changeId: randomUUID(), targetId: large },
      ...{ was: rupees(5_000), prices: rupees(5_600), replace: [] },
    });
    expect(await shop.menu.item(id)).toEqual({
      ...before,
      version: before.version + 1,
      variants: [before.variants[0], { ...before.variants[1], pricePaise: 5_600 }],
    });
  });
});

test('a manager of one outlet sets its prices, and no others', async () => {
  const shop = await twoOutlets();
  const dosa = await shop.addItem();
  const mine = shop.calls(shop.there.outletId, 'outlet_manager');
  const change = { changeId: randomUUID(), targetId: dosa, prices: rupees(12_000) };
  expect((await mine.setOutletPrice(change)).ok).toBe(true);
  expect(await shop.total(shop.as(shop.there.manager), dosa)).toBe(12_000);
  const push = { ...change, changeId: randomUUID(), was: rupees(10_000), replace: [] };
  for (const answer of [await mine.pushPrice(push), await mine.readOwnPrices({ targetId: dosa })]) {
    expect(answer).toMatchObject({ refusal: { reason: 'not_allowed' } });
  }
  const tied = shop.as(shop.there.manager);
  expect((await tied.call('POST', '/categories', { id: randomUUID(), record: {} })).status).toBe(
    403,
  );
  const log = await world.superuser<{ action: string }>(
    `SELECT action FROM activity_log WHERE tenant_id = $1 AND action LIKE 'menu.outlet%'`,
    [shop.tenantId],
  );
  expect(log).toEqual([{ action: 'menu.outlet_price_set' }]);
});

test('each outlet has its own code for the menu, which shows its own prices', async () => {
  const shop = await twoOutlets();
  const dosa = await shop.addItem();
  await shop.own(dosa, rupees(12_000));
  const [first, second, tied] = [
    await shop.menu.ok('POST', '/public-code', {}),
    await shop.second.ok('POST', '/public-code', {}),
    await shop.as(shop.there.manager).ok('POST', '/public-code', {}),
  ];
  expect(second.code).not.toBe(first.code);
  expect(tied.code).toBe(second.code);
  const price = async (code: string) => {
    const res = await world.get().app.request(`/api/public/${code}/docks/menu`);
    expect(res.status).toBe(200);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return ((await res.json()) as any).categories[0].items[0].price;
  };
  expect([await price(first.code), await price(second.code)]).toEqual([10_000, 12_000]);
});
