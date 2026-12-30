import { randomUUID } from 'node:crypto';
import { describe, expect, test, vi } from 'vitest';
import type { ItemInput } from '../api/input';
import { itemRecord } from '../records';
import { menuWorld, NOON, rupees } from './world';

vi.setConfig({ testTimeout: 30_000 });
const world = menuWorld();

const held = (reason: string) => ({ reason });
type Place = Awaited<ReturnType<typeof world.restaurant>>;

const minutes = (n: number) => new Date(NOON.getTime() + n * 60_000);
/** What a device saves when somebody changes an item it shows. */
async function edit(place: Place, id: string, changes: Partial<ItemInput>) {
  const { version, ...item } = await place.menu.item(id);
  const was = itemRecord(item);
  return { id, version, was, record: { ...was, ...changes } };
}
const priced = (place: Place, id: string, paise: number) =>
  edit(place, id, { prices: rupees(paise) });
const priceOf = async (place: Place, id: string) => (await place.menu.item(id)).prices?.pricePaise;
const mark = (targetId: string, soldOut: boolean, markedAt: Date) => ({
  targetId,
  name: 'Dosa',
  soldOut,
  markedAt: markedAt.toISOString(),
});
const activity = (tenantId: string, action: string) =>
  world.superuser<{ staff_id: string; details: { now?: string[] } }>(
    'SELECT * FROM activity_log WHERE tenant_id = $1 AND action = $2 ORDER BY at',
    [tenantId, action],
  );

describe('the menu changed without internet', () => {
  test('a category, an item in it, its new price and its hours arrive in order, each once', async () => {
    const place = await world.restaurant();
    const [categoryId, itemId, timedId] = [randomUUID(), randomUUID(), randomUUID()];
    const record = place.input({ name: 'Idli', categoryId, prices: rupees(5_000) });
    const hours = {
      ...{ name: 'Morning', fromMinute: 420, toMinute: 660 },
      ...{ days: [1, 0], itemIds: [itemId] },
    };
    const dearer = { ...record, prices: rupees(6_000) };
    const records = [
      ['category.add', { record: { name: 'Tiffin' } }, categoryId],
      ['item.add', { record }, itemId],
      ['item.edit', { id: itemId, version: 1, was: record, record: dearer }, randomUUID()],
      ['timed.add', { record: hours }, timedId],
    ] as const;
    for (let i = 0; i < 2; i++) {
      for (const [what, body, id] of records) {
        expect(await place.sync(what, body, { id }), what).toBe('saved');
      }
    }
    const menu = await place.menu.menu();
    expect(menu.categories.map((c) => c.name)).toContain('Tiffin');
    expect(menu.items).toMatchObject([
      { id: itemId, categoryId, version: 2, prices: { pricePaise: 6_000 } },
    ]);
    expect(menu.timedMenus).toMatchObject([{ id: timedId, itemIds: [itemId], version: 1 }]);
    const [logged, ...more] = await activity(place.tenantId, 'menu.price_changed');
    expect(more).toEqual([]);
    expect(logged).toMatchObject({ staff_id: place.people.manager });
    expect(logged?.details.now).toContain(`dine_in:${itemId}:6000`);
  });

  test('a change that reached the route, and only its answer was lost, is not made twice', async () => {
    const place = await world.restaurant();
    const itemId = randomUUID();
    const record = place.input({ name: 'Vada' });
    await place.menu.ok('POST', '/items', { id: itemId, record });
    expect(await place.sync('item.add', { record }, { id: itemId })).toBe('saved');

    const change = await priced(place, itemId, 7_500);
    const id = randomUUID();
    const { version } = change;
    const body = { version, record: change.record };
    expect((await place.menu.call('PUT', `/items/${itemId}`, body, id)).status).toBe(200);
    expect(await place.sync('item.edit', change, { id })).toBe('saved');
    expect(await place.menu.item(itemId)).toMatchObject({ version: 2 });
    // The other way round: the device's record came first, then the slow request.
    const next = await priced(place, itemId, 8_000);
    const other = randomUUID();
    await place.sync('item.edit', next, { id: other });
    const late = { version: next.version, record: next.record };
    const res = await place.menu.call('PUT', `/items/${itemId}`, late, other);
    expect([res.status, res.headers.get('x-idempotent-replay')]).toEqual([200, 'true']);

    const out = mark(itemId, true, NOON);
    const outId = randomUUID();
    await place.menu.mark(itemId, true, NOON, outId);
    expect(await place.sync('stock.mark', out, { id: outId })).toBe('saved');
    // The same id with something else in it is no repeat.
    const mistake = place.sync('item.edit', await priced(place, itemId, 1), { id });
    await expect(mistake).rejects.toMatchObject(held('id_used'));
  });
});

describe('two managers changed the same item without internet', () => {
  test('the second price waits, and accepting puts only that price on the menu', async () => {
    const place = await world.restaurant();
    const id = await place.addItem({ name: 'Dosa', prices: rupees(14_000) });
    const mine = await priced(place, id, 15_000);
    const theirs = {
      ...mine,
      record: { ...mine.was, description: 'Crisp', prices: rupees(16_000) },
    };
    await place.sync('item.edit', theirs);
    await expect(place.sync('item.edit', mine)).rejects.toMatchObject(held('changed_by_someone'));
    expect(await priceOf(place, id)).toBe(16_000);

    await place.sync('item.edit', mine, { accepted: true });
    expect(await place.menu.item(id)).toMatchObject({
      prices: { pricePaise: 15_000 },
      description: 'Crisp',
    });
  });

  test('a second change made on top of a waiting one does not slip through', async () => {
    const place = await world.restaurant();
    const id = await place.addItem({ prices: rupees(14_000) });
    const first = await priced(place, id, 15_000);
    // The device counts on: after its own first change it takes the item for version 2.
    const second = {
      ...{ id, version: 2, was: first.record },
      record: { ...first.record, name: 'Paper dosa' },
    };
    await place.sync('item.edit', await priced(place, id, 16_000));
    expect((await place.menu.item(id)).version).toBe(2);
    for (const body of [first, second]) {
      await expect(place.sync('item.edit', body)).rejects.toMatchObject(held('changed_by_someone'));
    }
    const gone = { id, version: 2, was: first.record };
    await expect(place.sync('item.archive', gone)).rejects.toMatchObject(
      held('changed_by_someone'),
    );
    expect(await priceOf(place, id)).toBe(16_000);
  });

  /** ₹510 by mistake, put right to ₹150, while somebody else set ₹160. */
  async function corrected(place: Place) {
    const id = await place.addItem({ prices: rupees(14_000) });
    const wrong = await priced(place, id, 51_000);
    const right = {
      ...{ id, version: 2, was: wrong.record },
      record: { ...wrong.record, prices: rupees(15_000) },
    };
    await place.sync('item.edit', await priced(place, id, 16_000));
    const first = { id: randomUUID(), madeAt: minutes(1) };
    const second = { id: randomUUID(), madeAt: minutes(2) };
    const send = (accepted = false) => ({
      first: () => place.sync('item.edit', wrong, { ...first, accepted }),
      second: () => place.sync('item.edit', right, { ...second, accepted }),
    });
    return { id, wrong, sent: send(), accept: send(true) };
  }

  test('a corrected price stays corrected, in whatever order a manager accepts', async () => {
    const place = await world.restaurant();
    const { id, sent, accept } = await corrected(place);
    await expect(sent.first()).rejects.toMatchObject(held('changed_by_someone'));
    await expect(sent.second()).rejects.toMatchObject(held('changed_by_someone'));
    // From the top of the list, where the newest is.
    await expect(accept.second()).rejects.toMatchObject(held('earlier_waits'));
    expect(await priceOf(place, id)).toBe(16_000);
    await accept.first();
    await accept.second();
    expect(await priceOf(place, id)).toBe(15_000);
  });

  test('a change does not slip past an earlier one that waits', async () => {
    const place = await world.restaurant();
    const { id, wrong, sent } = await corrected(place);
    await expect(sent.first()).rejects.toMatchObject(held('changed_by_someone'));
    // By chance somebody else sets just what the second change was made from.
    await place.menu.ok('PUT', `/items/${id}`, { version: 2, record: wrong.record });
    await expect(sent.second()).rejects.toMatchObject(held('earlier_waits'));
    const gone = { id, version: 3, was: wrong.record };
    const later = { madeAt: minutes(3) };
    await expect(place.sync('item.archive', gone, later)).rejects.toMatchObject(
      held('earlier_waits'),
    );
    // Another item has nothing to do with it.
    const other = await place.addItem();
    expect(await place.sync('item.edit', await priced(place, other, 9_000), later)).toBe('saved');
  });

  test('an earlier change that arrives after the later one is not put over it', async () => {
    const place = await world.restaurant();
    const { id, sent, accept } = await corrected(place);
    await expect(sent.second()).rejects.toMatchObject(held('changed_by_someone'));
    await accept.second();
    await expect(sent.first()).rejects.toMatchObject(held('changed_by_someone'));
    await expect(accept.first()).rejects.toMatchObject(held('later_saved'));
    expect(await priceOf(place, id)).toBe(15_000);
  });

  test('the same price twice is no conflict, and different sizes keep their own', async () => {
    const place = await world.restaurant();
    const id = await place.addItem({ prices: rupees(14_000) });
    const [one, two] = [await priced(place, id, 15_000), await priced(place, id, 15_000)];
    await place.sync('item.edit', one);
    expect(await place.sync('item.edit', two)).toBe('saved');
    expect((await place.menu.item(id)).version).toBe(2);

    const [small, large] = [randomUUID(), randomUUID()];
    const sizes = (s: number, l: number) => [
      { id: small, name: 'Small', ...rupees(s) },
      { id: large, name: 'Large', ...rupees(l) },
    ];
    const lassi = await place.addItem({ prices: null, variants: sizes(100, 200) });
    const [a, b] = [
      await edit(place, lassi, { variants: sizes(150, 200) }),
      await edit(place, lassi, { variants: sizes(100, 250) }),
    ];
    await place.sync('item.edit', a);
    await expect(place.sync('item.edit', b)).rejects.toMatchObject(held('changed_by_someone'));
    await place.sync('item.edit', b, { accepted: true });
    const prices = (await place.menu.item(lassi)).variants.map((v) => v.pricePaise);
    expect(prices).toEqual([150, 250]);
  });

  test('an item that changed too much, or was archived, is not put back by accepting', async () => {
    const place = await world.restaurant();
    const id = await place.addItem({ prices: rupees(14_000) });
    const mine = await priced(place, id, 15_000);
    const variants = [{ id: randomUUID(), name: 'Half', ...rupees(9_000) }];
    await place.sync('item.edit', await edit(place, id, { prices: null, variants }));
    const accept = () => place.sync('item.edit', mine, { accepted: true });
    await expect(accept()).rejects.toMatchObject(held('does_not_fit'));
    const { version } = await place.menu.item(id);
    await place.menu.ok('POST', `/items/${id}/archive`, { version });
    await expect(accept()).rejects.toMatchObject(held('not_on_menu'));
    // Archived twice is done. An item that never arrived is not the same thing.
    expect(await place.sync('item.archive', { id, version: 1, was: mine.was })).toBe('saved');
    const unknown = { id: randomUUID(), version: 1, was: mine.was };
    await expect(place.sync('item.archive', unknown)).rejects.toMatchObject(held('not_on_menu'));
  });

  test('a name that is taken by now waits, and nothing of it is saved', async () => {
    const place = await world.restaurant();
    await place.addItem({ name: 'Dosa' });
    const id = randomUUID();
    const add = place.sync('item.add', { record: place.input({ name: 'DOSA' }) }, { id });
    await expect(add).rejects.toMatchObject(held('name_taken'));
    expect((await place.menu.menu()).items).toHaveLength(1);
  });
});

test('two devices disagree about sold out: the later tap counts, and both are kept', async () => {
  const place = await world.restaurant();
  const id = await place.addItem();
  const { waiter, manager } = place.people;
  // The later tap arrives first.
  const later = { madeAt: minutes(5), by: manager };
  await place.sync('stock.mark', mark(id, false, minutes(5)), later);
  await place.sync('stock.mark', mark(id, true, minutes(2)), { madeAt: minutes(2), by: waiter });
  expect((await place.menu.item(id)).soldOut).toBe(false);
  await place.sync('stock.mark', mark(id, true, minutes(7)), { madeAt: minutes(7), by: waiter });
  expect((await place.menu.item(id)).soldOut).toBe(true);
  // A device whose clock runs ahead does not win over a later tap.
  await place.sync('stock.mark', mark(id, true, minutes(600)), { madeAt: minutes(8) });
  await place.sync('stock.mark', mark(id, false, minutes(9)), { madeAt: minutes(9) });
  expect((await place.menu.item(id)).soldOut).toBe(false);

  const kept = await world.superuser<{ staff_id: string; sold_out: boolean; applied: boolean }>(
    `SELECT staff_id, sold_out, applied FROM dk_menu_sold_out_marks
      WHERE tenant_id = $1 ORDER BY created_at`,
    [place.tenantId],
  );
  expect(kept.slice(0, 3)).toEqual([
    { staff_id: manager, sold_out: false, applied: true },
    { staff_id: waiter, sold_out: true, applied: false },
    { staff_id: waiter, sold_out: true, applied: true },
  ]);
  expect(kept).toHaveLength(5);
});

test('a record that names another restaurant’s item changes nothing there', async () => {
  const [ours, theirs] = [await world.restaurant(), await world.restaurant()];
  const id = await theirs.addItem({ prices: rupees(14_000) });
  const change = await priced(theirs, id, 1);
  const { was, version } = change;
  const tries: [string, object][] = [
    ['item.edit', change],
    ['item.archive', { id, version, was }],
    ['stock.mark', mark(id, true, NOON)],
    [
      'category.edit',
      { id: theirs.categoryId, version: 1, was: { name: 'Mains' }, record: { name: 'X' } },
    ],
    ['category.archive', { id: theirs.categoryId, version: 1, was: { name: 'Mains' } }],
  ];
  for (const [what, body] of tries) {
    for (const accepted of [false, true]) {
      const tried = ours.sync(what, body, { accepted });
      await expect(tried, what).rejects.toMatchObject(held('not_on_menu'));
    }
  }
  expect(await theirs.menu.item(id)).toMatchObject({
    ...{ version: 1, soldOut: false },
    prices: { pricePaise: 14_000 },
  });
  // The same with an id of their own, as a new item.
  const added = ours.sync('item.add', { record: ours.input({ categoryId: theirs.categoryId }) });
  await expect(added).rejects.toMatchObject(held('no_category'));
});
