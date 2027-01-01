import { randomUUID } from 'node:crypto';
import { schemaDrift, withClient } from '@flicker/db/testing';
import { runDockMatrix } from '@flicker/dock-sdk/testing';
import type { OrderLine } from '@flicker/schemas';
import { sample, sampleMenu } from '@flicker/schemas/testing';
import { unzipSync } from 'fflate';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import * as schema from '../db/schema';
import { recipeCost } from '../rules';
import { DAY, G, KG, line, NOON, stockWorld } from './world';

vi.setConfig({ testTimeout: 30_000 });
const world = stockWorld();
const { clock, orders, menu } = world;
const MINUTE = 60_000;
const later = (minutes: number) =>
  void (clock.now = new Date(clock.now.getTime() + minutes * MINUTE));
const ago = (minutes: number) => new Date(clock.now.getTime() - minutes * MINUTE);

beforeEach(() => {
  clock.now = NOON;
  orders.setSwitch('on');
  menu.setSwitch('on');
});

const bill = (
  lines: readonly [itemId: string, amount: number, pricePaise: number][],
  day = DAY,
) => ({
  ...{ supplier: 'Sample Traders', billNumber: 'ST-1042', day },
  lines: lines.map(([itemId, amount, pricePaise]) => ({ itemId, amount, pricePaise })),
});

/** Whatever happened, what is shown is the sum of the movements. */
async function addsUp(tenantId: string) {
  const wrong = await world.superuser(
    `SELECT i.name, i.amount, sum(m.amount) FILTER (WHERE NOT m.in_count) AS moved
       FROM dk_stock_items i LEFT JOIN dk_stock_moves m ON m.tenant_id = i.tenant_id AND m.item_id = i.id
      WHERE i.tenant_id = $1 GROUP BY i.id, i.name, i.amount
     HAVING i.amount <> coalesce(sum(m.amount) FILTER (WHERE NOT m.in_count), 0)`,
    [tenantId],
  );
  expect(wrong).toEqual([]);
}

describe('the list', () => {
  test('has each name once, tells what is low, and keeps its kind of unit', async () => {
    const { boss } = await world.restaurant();
    const id = randomUUID();
    const rice = { name: 'Rice', unit: 'kg', low: 5 * KG, amount: 5 * KG };
    await boss.ok('/items', rice, id);
    await boss.ok('/items', rice, id);
    expect(await boss.refused('/items', { ...rice, name: 'rice' })).toBe('name_taken');
    expect(await boss.refused('/items', { ...rice, name: 'Milk' }, id)).toBe('id_used');
    await boss.item('Oil', null, { unit: 'l' });
    const { items } = await boss.get('/items');
    expect(items).toMatchObject([
      { name: 'Oil', amount: 0, isLow: false, countedAt: null },
      { id, name: 'Rice', amount: 5 * KG, isLow: true, countedAt: NOON.toISOString() },
    ]);
    const change = { name: 'Basmati rice', unit: 'g', low: null };
    await boss.ok(`/items/${id}`, change);
    expect(await boss.left(id)).toBe(5 * KG);
    expect(await boss.refused(`/items/${id}`, { ...change, unit: 'l' })).toBe('other_kind');
    expect(await boss.refused(`/items/${id}`, { ...change, name: 'OIL' })).toBe('name_taken');
    await boss.ok(`/items/${id}/archive`, {});
    expect((await boss.get('/items')).items).toHaveLength(1);
    // Its name is free again, and what happened to it stays.
    await boss.item('Basmati rice');
    expect((await boss.get(`/items/${id}`)).moves).toHaveLength(1);
  });

  test('comes from a file, and the same file twice adds nothing', async () => {
    const { boss, owner } = await world.restaurant();
    await boss.item('Ghee', 2 * KG);
    const rows = ['Item,Unit,In stock,Low level', 'Rice,kg,25,10', 'Ghee,kg,4,1'].join('\n');
    const res = await owner.send('POST', '/api/docks/stock/file/read', rows);
    expect(res.status, await res.clone().text()).toBe(200);
    const row = (name: string, amount: number | null) => ({
      ...{ id: randomUUID(), name, unit: 'kg', low: 1 * KG, amount },
    });
    const items = [row('Rice', 25 * KG), row('Ghee', 4 * KG), row('RICE', 1), row('Dal', null)];
    expect(await boss.ok('/file', { items })).toEqual({ added: 2, there: 2 });
    expect(await boss.ok('/file', { items })).toEqual({ added: 0, there: 4 });
    const list = (await boss.get('/items')).items as { name: string; amount: number }[];
    expect(list.map((one) => [one.name, one.amount])).toEqual([
      ['Dal', 0],
      ['Ghee', 2 * KG],
      ['Rice', 25 * KG],
    ]);
  });
});

describe('purchases', () => {
  test('add up, arrive once, and are taken back with a reason', async () => {
    const { boss, tenantId, ask } = await world.restaurant();
    const [rice, ghee] = [await boss.item('Rice', 1 * KG), await boss.item('Ghee')];
    later(1);
    const id = randomUUID();
    const input = bill([
      [rice, 25 * KG, 150_000],
      [ghee, 5 * KG, 300_000],
      [rice, 5 * KG, 32_000],
    ]);
    expect(await boss.ok('/purchases', input, id)).toEqual({ id, countedSince: [] });
    await boss.ok('/purchases', input, id);
    expect(await boss.refused('/purchases', bill([[rice, 1 * KG, 1]]), id)).toBe('id_used');
    expect([await boss.left(rice), await boss.left(ghee)]).toEqual([31 * KG, 5 * KG]);
    const saved = await boss.get(`/purchases/${id}`);
    expect(saved).toMatchObject({ totalPaise: 482_000, isTakenBack: false, takenBack: null });
    expect(saved.lines).toHaveLength(3);
    const days = { fromDay: DAY, toDay: DAY };
    expect(await ask.listPurchases(days)).toMatchObject({
      value: { purchases: [{ purchaseId: id, totalPaise: 482_000 }] },
    });

    expect((await boss.call('POST', `/purchases/${id}/take-back`, { reason: ' ' })).status).toBe(
      400,
    );
    const undo = randomUUID();
    await boss.ok(`/purchases/${id}/take-back`, { reason: 'Typed twice' }, undo);
    await boss.ok(`/purchases/${id}/take-back`, { reason: 'Typed twice' }, undo);
    expect(await boss.refused(`/purchases/${id}/take-back`, { reason: 'Again' })).toBe(
      'taken_back',
    );
    expect([await boss.left(rice), await boss.left(ghee)]).toEqual([1 * KG, 0]);
    expect((await boss.get('/purchases')).purchases).toMatchObject([{ id, isTakenBack: true }]);
    expect(await ask.listPurchases(days)).toEqual({ ok: true, value: { purchases: [] } });
    await addsUp(tenantId);
  });

  test('of an earlier day change nothing that was counted since', async () => {
    const { boss, tenantId } = await world.restaurant();
    const [rice, ghee] = [await boss.item('Rice', 10 * KG), await boss.item('Ghee')];
    const input = bill(
      [
        [rice, 5 * KG, 1],
        [ghee, 5 * KG, 1],
      ],
      '2026-12-27',
    );
    const { id, countedSince } = await boss.ok('/purchases', input);
    expect(countedSince).toEqual(['Rice']);
    expect([await boss.left(rice), await boss.left(ghee)]).toEqual([10 * KG, 5 * KG]);
    await boss.ok(`/purchases/${id}/take-back`, { reason: 'Wrong supplier' });
    expect([await boss.left(rice), await boss.left(ghee)]).toEqual([10 * KG, 0]);
    expect(await boss.refused('/purchases', bill([[rice, 1, 1]], '2026-12-29'))).toBe('in_future');
    expect(await boss.refused('/purchases', bill([[rice, 1, 1]], '2025-01-01'))).toBe('too_old');
    expect(await boss.refused('/purchases', bill([[randomUUID(), 1, 1]]))).toBe('not_found');
    await addsUp(tenantId);
  });

  test('taken back after a count, they leave the count alone', async () => {
    const { boss } = await world.restaurant();
    const rice = await boss.item('Rice');
    const { id } = await boss.ok('/purchases', bill([[rice, 5 * KG, 1]]));
    later(10);
    await boss.ok('/counts', { counts: [{ itemId: rice, amount: 4 * KG }] });
    await boss.ok(`/purchases/${id}/take-back`, { reason: 'Typed twice' });
    expect(await boss.left(rice)).toBe(4 * KG);
  });

  test('come in pages that never stop early without saying so', async () => {
    const { boss } = await world.restaurant();
    const rice = await boss.item('Rice');
    for (const day of ['2026-12-26', '2026-12-28', '2026-12-27']) {
      await boss.ok('/purchases', bill([[rice, 1, 1]], day));
    }
    const first = await boss.get('/purchases?limit=2');
    expect(first).toMatchObject({ total: 3, purchases: [{ day: DAY }, { day: '2026-12-27' }] });
    const rest = await boss.get(`/purchases?limit=2&after=${first.next}`);
    expect(rest).toMatchObject({ next: null, purchases: [{ day: '2026-12-26' }] });
    const one = await boss.get(`/items/${rice}?limit=2`);
    expect(one).toMatchObject({ total: 3, moves: [{ kind: 'bought' }, { kind: 'bought' }] });
    expect((await boss.get(`/items/${rice}?limit=2&after=${one.next}`)).moves).toHaveLength(1);
    expect((await boss.get('/suppliers')).suppliers).toEqual(['Sample Traders']);
  });
});

describe('counts and wastage', () => {
  test('the difference is a movement of its own, and each is saved once', async () => {
    const { boss, tenantId } = await world.restaurant();
    const rice = await boss.item('Rice', 18 * KG);
    later(1);
    const count = { counts: [{ itemId: rice, amount: 17_500 * G }] };
    const id = randomUUID();
    await boss.ok('/counts', count, id);
    await boss.ok('/counts', count, id);
    expect(await boss.refused('/counts', { counts: [{ itemId: rice, amount: 1 }] }, id)).toBe(
      'id_used',
    );
    later(1);
    const waste = { itemId: rice, amount: 500 * G, reason: 'Spoiled' };
    const wasteId = randomUUID();
    await boss.ok('/wasted', waste, wasteId);
    await boss.ok('/wasted', waste, wasteId);
    expect(await boss.refused('/wasted', { ...waste, amount: 1 }, wasteId)).toBe('id_used');
    const { item, moves } = await boss.get(`/items/${rice}`);
    expect(item.amount).toBe(17 * KG);
    expect(moves).toMatchObject([
      { kind: 'wasted', amount: -500 * G, reason: 'Spoiled' },
      { kind: 'counted', amount: -500 * G, counted: 17_500 * G },
      { kind: 'counted', amount: 18 * KG, counted: 18 * KG },
    ]);
    await boss.ok('/purchases', bill([[rice, 10 * KG, 60_000]]));
    expect((await boss.get('/wasted?month=2026-12')).wasted).toEqual([
      ...[{ itemId: rice, name: 'Rice', unit: 'kg', reason: 'Spoiled' }].map((one) => ({
        ...{ ...one, amount: 500 * G, costPaise: 3_000 },
      })),
    ]);
    expect((await boss.get('/wasted?month=2027-01')).wasted).toEqual([]);
    await addsUp(tenantId);
  });

  test('made without internet they arrive once, as of when they were made', async () => {
    const shop = await world.restaurant();
    clock.now = new Date(Date.now() - 60 * MINUTE);
    const rice = await shop.boss.item('Rice', 10 * KG);
    const cook = await shop.cook();
    const send = await shop.offline(cook);
    clock.now = new Date();
    // Somebody threw 1 kg away at the counter after the cook had counted 9.
    await shop.boss.ok('/wasted', { itemId: rice, amount: 1 * KG, reason: 'Spoiled' });
    const [id, body] = [randomUUID(), { counts: [{ itemId: rice, amount: 9 * KG }] }];
    expect(await send('stock.count', body, ago(2), id)).toBe('saved');
    expect(await send('stock.count', body, ago(2), id)).toBe('saved');
    expect(await cook.left(rice)).toBe(8 * KG);
    // From before that count, so the cook had seen that it was gone.
    const waste = { itemId: rice, amount: 2 * KG, reason: 'Burnt' };
    expect(await send('stock.waste', waste, ago(3))).toBe('saved');
    expect(await cook.left(rice)).toBe(8 * KG);
    expect(await send('stock.waste', waste, ago(1))).toBe('saved');
    expect(await cook.left(rice)).toBe(6 * KG);
    // An older count than the newest one is kept and changes nothing.
    expect(await send('stock.count', { counts: [{ itemId: rice, amount: 1 }] }, ago(4))).toBe(
      'saved',
    );
    expect(await cook.left(rice)).toBe(6 * KG);
    const unknown = { counts: [{ itemId: randomUUID(), amount: 1 }] };
    expect(await send('stock.count', unknown, ago(1))).toBe('held: not_found');
    await addsUp(shop.tenantId);
  });

  test('at the same moment, none is lost', async () => {
    const { boss, tenantId } = await world.restaurant();
    const rice = await boss.item('Rice', 10 * KG);
    await Promise.all(
      Array.from({ length: 8 }, () =>
        boss.ok('/wasted', { itemId: rice, amount: 1 * KG, reason: 'Spoiled' }),
      ),
    );
    expect(await boss.left(rice)).toBe(2 * KG);
    await addsUp(tenantId);
  });
});

describe('recipes', () => {
  async function kitchen() {
    const shop = await world.restaurant();
    const [batter, potato] = [
      await shop.boss.item('Dosa batter', 10 * KG),
      await shop.boss.item('Potato', 10 * KG),
    ];
    later(1);
    const recipe = (id: string, parts: readonly [string, number][]) =>
      shop.boss.ok(`/recipes/${id}`, {
        parts: parts.map(([itemId, amount]) => ({ itemId, amount })),
      });
    const left = async () => [await shop.boss.left(batter), await shop.boss.left(potato)];
    return { ...shop, batter, potato, recipe, left };
  }
  async function order(lines: OrderLine[], more: object = {}) {
    const orderId = randomUUID();
    const answer = await orders.calls.takeOrder({
      ...{ changeId: randomUUID(), orderId, channel: 'dine_in', place: null, note: null, lines },
      ...more,
    });
    expect(answer.ok).toBe(true);
    return orderId;
  }
  const cancel = (orderId: string, lineId: string) =>
    orders.calls.cancelLine({
      ...{ changeId: randomUUID(), orderId, lineId, reason: 'Changed', approvalId: randomUUID() },
    });

  test('an order takes out what it uses once, and a cancelled line puts it back once', async () => {
    const shop = await kitchen();
    await shop.recipe(sample.dosa, [
      [shop.batter, 150 * G],
      [shop.potato, 100 * G],
    ]);
    const [two, one] = [line({ amount: { unit: 'piece', count: 2 } }), line()];
    const orderId = await order([two, one]);
    await shop.hear(orderId);
    await shop.hear(orderId);
    expect(await shop.left()).toEqual([9_550 * G, 9_700 * G]);
    const { used, moves } = await shop.boss.get(`/items/${shop.batter}`);
    expect(used).toEqual({ today: 450 * G, week: 450 * G });
    expect(moves).toHaveLength(1);
    // The recipe changes, and what comes back is what was taken.
    await shop.recipe(sample.dosa, [[shop.batter, 200 * G]]);
    await cancel(orderId, two.lineId);
    await shop.hear(orderId);
    await shop.hear(orderId);
    expect(await shop.left()).toEqual([9_850 * G, 9_900 * G]);
    const extra = line();
    await orders.calls.addLines({ changeId: randomUUID(), orderId, lines: [extra] });
    // Read-only: nothing more is taken out, but what is cancelled comes back.
    await cancel(orderId, one.lineId);
    await shop.hear(orderId, { mayBegin: false });
    expect(await shop.left()).toEqual([10 * KG, 10 * KG]);
    await shop.hear(orderId);
    expect(await shop.left()).toEqual([9_800 * G, 10 * KG]);
    await addsUp(shop.tenantId);
  });

  test('two messages about one order at the same moment count once', async () => {
    const shop = await kitchen();
    await shop.recipe(sample.dosa, [[shop.batter, 150 * G]]);
    const orderId = await order([line()]);
    await Promise.all([shop.hear(orderId), shop.hear(orderId), shop.hear(orderId)]);
    expect((await shop.left())[0]).toBe(9_850 * G);
  });

  test('an order from before Stock was switched on takes out only what is added since', async () => {
    const shop = await kitchen();
    await shop.recipe(sample.dosa, [[shop.batter, 100 * G]]);
    const [first, second, early] = [line(), line(), line()];
    const orderId = await order([first, second]);
    await orders.calls.addLines({ changeId: randomUUID(), orderId, lines: [early] });
    // Stock is switched on here, so this is the first that it hears of the order.
    await cancel(orderId, first.lineId);
    await shop.hear(orderId, { type: 'orders.order.line_cancelled' });
    expect((await shop.left())[0]).toBe(10 * KG);
    const [changeId, next] = [randomUUID(), randomUUID()];
    const added = line();
    await orders.calls.addLines({ changeId, orderId, lines: [added] });
    await orders.calls.addLines({ changeId: next, orderId, lines: [line()] });
    await shop.hear(orderId, { type: 'orders.order.lines_added', changeId });
    await shop.hear(orderId, { type: 'orders.order.lines_added', changeId });
    expect((await shop.left())[0]).toBe(9_900 * G);
    await shop.hear(orderId, { type: 'orders.order.lines_added', changeId: next });
    expect((await shop.left())[0]).toBe(9_800 * G);
    await cancel(orderId, second.lineId);
    await cancel(orderId, added.lineId);
    await shop.hear(orderId, { type: 'orders.order.line_cancelled' });
    expect((await shop.left())[0]).toBe(9_900 * G);
    await addsUp(shop.tenantId);
  });

  test('a dish added without internet counts from when it was added', async () => {
    const shop = await kitchen();
    await shop.recipe(sample.dosa, [[shop.batter, 100 * G]]);
    const orderId = await order([line()]);
    await shop.hear(orderId);
    const hearLate = async (madeAt: Date) => {
      const changeId = randomUUID();
      await orders.calls.addLines({ changeId, orderId, lines: [line()] });
      const answer = await orders.calls.readOrder({ orderId });
      if (!answer.ok) throw new Error('No order');
      const lines = answer.value.lines.map((one) =>
        one.added?.with === changeId
          ? { ...one, added: { with: changeId, offline: true, at: madeAt.toISOString() } }
          : one,
      );
      orders.answerNext('readOrder', { ok: true, value: { ...answer.value, lines } });
      await shop.hear(orderId, { type: 'orders.order.lines_added', changeId });
    };
    later(10);
    // Whoever counted had already seen that the first of these was used.
    await shop.boss.ok('/counts', { counts: [{ itemId: shop.batter, amount: 5 * KG }] });
    later(10);
    await hearLate(ago(15));
    expect((await shop.left())[0]).toBe(5 * KG);
    await hearLate(ago(5));
    expect((await shop.left())[0]).toBe(4_900 * G);
    await addsUp(shop.tenantId);
  });

  test('practice, cancelled and typed lines count nowhere, and no recipe reaches back', async () => {
    const shop = await kitchen();
    const before = await order([line()]);
    await shop.hear(before);
    await shop.recipe(sample.dosa, [[shop.batter, 150 * G]]);
    await shop.hear(before);
    await shop.hear(await order([line()], { practice: true }));
    await shop.hear(await order([line({ itemId: null, categoryId: null })]));
    const gone = line();
    const orderId = await order([gone]);
    await cancel(orderId, gone.lineId);
    await shop.hear(orderId);
    expect(await shop.left()).toEqual([10 * KG, 10 * KG]);
  });

  test('variants, combos and weight use their own', async () => {
    const shop = await kitchen();
    await shop.recipe(sample.coffeeLarge, [[shop.batter, 20 * G]]);
    await shop.recipe(sample.dosa, [[shop.potato, 100 * G]]);
    await shop.recipe(sample.tikka, [[shop.batter, 1 * KG]]);
    const coffee = (variantName: string) =>
      line({ itemId: sample.coffee, name: 'Filter Coffee', variantName });
    await shop.hear(await order([coffee('Large'), coffee('Small')]));
    expect(await shop.left()).toEqual([9_980 * G, 10 * KG]);
    await shop.hear(
      await order([line({ itemId: sample.tikka, amount: { unit: 'gram', grams: 250 } })]),
    );
    expect(await shop.left()).toEqual([9_730 * G, 10 * KG]);
    const part = { itemId: sample.dosa, categoryId: randomUUID(), name: 'Masala Dosa', count: 2 };
    const combo = { itemId: sample.combo, parts: [part] };
    await shop.hear(await order([line({ ...combo, amount: { unit: 'piece', count: 3 } })]));
    expect(await shop.left()).toEqual([9_730 * G, 9_400 * G]);
  });

  test('a variant that was renamed on the menu keeps its recipe', async () => {
    const shop = await kitchen();
    await shop.recipe(sample.coffeeLarge, [[shop.batter, 20 * G]]);
    const renamed = sampleMenu().map((category) => ({
      ...category,
      items: category.items.map((one) => ({
        ...one,
        variants: one.variants.map((v) => (v.name === 'Large' ? { ...v, name: 'Big' } : v)),
      })),
    }));
    menu.answerNext('readMenu', { ok: true, value: { channel: 'dine_in', categories: renamed } });
    const big = () => line({ itemId: sample.coffee, name: 'Filter Coffee', variantName: 'Big' });
    await shop.hear(await order([big()]));
    await shop.hear(await order([big()]));
    expect((await shop.left())[0]).toBe(9_960 * G);
  });

  test('low stock never stops a sale, and the cost goes by the last purchase', async () => {
    const shop = await kitchen();
    await shop.recipe(sample.dosa, [[shop.batter, 6 * KG]]);
    await shop.boss.ok('/purchases', bill([[shop.batter, 1 * KG, 1_000]]));
    const { dishes, paid } = (await shop.boss.get('/recipes')) as {
      dishes: { id: string; parts: { itemId: string; amount: number }[]; pricePaise: number }[];
      paid: { itemId: string; amount: number; pricePaise: number }[];
    };
    const dosa = dishes.find((one) => one.id === sample.dosa);
    expect(dosa).toMatchObject({ pricePaise: 12_000 });
    const prices = new Map(paid.map((one) => [one.itemId, one]));
    expect(recipeCost(dosa?.parts ?? [], prices)).toBe(6_000);
    await shop.hear(await order([line(), line()]));
    expect((await shop.left())[0]).toBe(-1 * KG);
    const { items } = await shop.boss.get('/items');
    expect(items[0]).toMatchObject({ name: 'Dosa batter', isLow: true });
    // An item that leaves the list leaves its recipes.
    await shop.boss.ok(`/items/${shop.batter}/archive`, {});
    await shop.hear(await order([line()]));
    expect((await shop.left())[0]).toBe(-1 * KG);
  });

  test('without Menu there is nothing to choose from, and the rest goes on', async () => {
    const shop = await kitchen();
    menu.setSwitch('off');
    expect(await shop.boss.get('/recipes')).toEqual({ menuIsOn: false, dishes: [], paid: [] });
    expect(await shop.boss.refused(`/recipes/${sample.dosa}`, { parts: [] })).toBe('dish_gone');
    await shop.boss.ok('/counts', { counts: [{ itemId: shop.batter, amount: 1 }] });
  });
});

test('a cook counts without seeing a price, and a waiter sees nothing', async () => {
  const shop = await world.restaurant();
  const rice = await shop.boss.item('Rice', 1 * KG);
  const { id } = await shop.boss.ok('/purchases', bill([[rice, 1 * KG, 7_777]]));
  const [cook, waiter] = [await shop.cook(), await shop.till('waiter')];
  await cook.ok('/wasted', { itemId: rice, amount: 1 * G, reason: 'Spilled' });
  for (const path of ['/items', `/items/${rice}`, '/wasted?month=2026-12']) {
    expect(JSON.stringify(await cook.get(path)), path).not.toMatch(/7777|[pP]aise":\d/);
    expect((await waiter.call('GET', path)).status, path).toBe(403);
  }
  for (const path of ['/purchases', `/purchases/${id}`, '/suppliers', '/recipes']) {
    expect((await cook.call('GET', path)).status, path).toBe(403);
  }
  expect((await cook.call('POST', '/items', {})).status).toBe(403);
});

test('two restaurants never meet', async () => {
  const [ours, theirs] = [await world.restaurant(), await world.restaurant()];
  const rice = await theirs.boss.item('Rice', 1 * KG);
  const { id } = await theirs.boss.ok('/purchases', bill([[rice, 1 * KG, 1]]));
  expect((await ours.boss.get('/items')).items).toEqual([]);
  expect((await ours.boss.call('GET', `/items/${rice}`)).status).toBe(404);
  expect((await ours.boss.call('GET', `/purchases/${id}`)).status).toBe(404);
  for (const [path, body] of [
    ['/counts', { counts: [{ itemId: rice, amount: 1 }] }],
    ['/wasted', { itemId: rice, amount: 1, reason: 'x' }],
    ['/purchases', bill([[rice, 1, 1]])],
    [`/items/${rice}/archive`, {}],
    [`/purchases/${id}/take-back`, { reason: 'x' }],
  ] as const) {
    expect(await ours.boss.refused(path, body), path).toBe('not_found');
  }
  expect(await theirs.boss.left(rice)).toBe(2 * KG);
});

test('works alone, beside another feature, and in every state', async () => {
  const shop = await world.restaurant();
  const problems = await runDockMatrix({
    dock: world.dock,
    controlDb: world.get().databases.control,
    dataDb: world.get().dataDb,
    tenantId: shop.tenantId,
    hasOpenItems: false,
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
    probeWrite: (app, origin, recordId) =>
      app.request('/api/docks/stock/items', {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json', 'x-record-id': recordId },
        body: JSON.stringify({ name: recordId, unit: 'kg', low: null, amount: null }),
      }),
    probeRead: (app) => app.request('/api/docks/stock/items'),
    readContains: async (res, recordId) => (await res.text()).includes(recordId),
  });
  expect(problems).toEqual([]);
});

describe('the records', () => {
  test('cannot be rewritten, and are in the export', async () => {
    const shop = await world.restaurant();
    const rice = await shop.boss.item('Rice', 1 * KG);
    await shop.boss.ok('/purchases', bill([[rice, 1 * KG, 1]]));
    const session = { tenantId: shop.tenantId };
    const { dataDb } = world.get();
    type Tx = Parameters<Parameters<typeof dataDb.withTenant>[1]>[0];
    for (const change of [
      (tx: Tx) => tx.update(schema.moves).set({ amount: 1 }),
      (tx: Tx) => tx.delete(schema.moves),
      (tx: Tx) => tx.delete(schema.items),
      (tx: Tx) => tx.update(schema.purchases).set({ totalPaise: 0 }),
      (tx: Tx) => tx.delete(schema.purchases),
    ]) {
      await expect(dataDb.withTenant(session, change)).rejects.toMatchObject({
        cause: { code: '42501' },
      });
    }
    const res = await shop.owner.send('POST', '/api/export', {});
    const files = Object.keys(unzipSync(new Uint8Array(await res.arrayBuffer())));
    for (const table of world.dock.manifest.tables) expect(files).toContain(`${table}.csv`);
  });

  test('match the database', async () => {
    const drift = await withClient(world.cluster.url('postgres', 'data'), (c) =>
      schemaDrift(c, Object.values(schema)),
    );
    expect(drift).toEqual([]);
  });
});
