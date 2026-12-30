import type { ChosenItem } from '@flicker/schemas';
import { ServerError } from '@flicker/dock-sdk/ui';
import { fakeMenu, sample, sampleMenu } from '@flicker/schemas/testing';
import { describe, expect, test } from 'vitest';
import type { Cart, CartItem } from './diner/data';
import { addEdit, chosenItems, lateText, withEdits, type Edits } from './diner/offline-cart';
import { priceHere } from './price';
import { kinds, requests } from './records';

const CODE = '0123456789abcdef';
const VISIT = 'b1000000-0000-4000-8000-000000000001';
let made = 0;
const pick = (itemId: string, more: Partial<ChosenItem> = {}): ChosenItem => ({
  lineId: `c1000000-0000-4000-8000-${String(++made).padStart(12, '0')}`,
  itemId,
  variantId: null,
  choices: [],
  amount: { unit: 'piece', count: 1 },
  note: null,
  ...more,
});
const extra = (choiceId: string, count = 1) => ({ choiceId, count });

test('a phone works out the same price, or the same refusal, as Menu', async () => {
  const categories = sampleMenu();
  const out = sampleMenu();
  for (const item of out.flatMap((c) => c.items)) {
    if (item.itemId === sample.combo) item.soldOut = true;
    const [small] = item.variants;
    if (small) small.soldOut = true;
    const [cheese] = item.groups[0]?.choices ?? [];
    if (cheese) cheese.soldOut = true;
  }
  const asked = [
    pick(sample.dosa),
    pick(sample.dosa, { amount: { unit: 'piece', count: 3 }, choices: [extra(sample.cheese)] }),
    pick(sample.dosa, { choices: [extra(sample.cheese, 2)] }),
    pick(sample.dosa, { choices: [extra(sample.cheese, 2), extra(sample.chutney)] }),
    pick(sample.dosa, { amount: { unit: 'gram', grams: 250 } }),
    pick(sample.coffee),
    pick(sample.coffee, { variantId: sample.coffeeSmall }),
    pick(sample.coffee, { variantId: sample.coffeeLarge, choices: [extra(sample.cheese)] }),
    pick(sample.tikka, { amount: { unit: 'gram', grams: 333 } }),
    pick(sample.combo),
    pick(VISIT),
  ];
  for (const menu of [categories, out]) {
    const { priceItems } = fakeMenu(menu).calls;
    for (const item of asked) {
      const answer = await priceItems({ channel: 'dine_in', items: [item], agreed: [] });
      const here = priceHere(menu, item);
      if (answer.ok) {
        const [line] = answer.value.lines;
        expect(here).toMatchObject({
          name: line?.name,
          variantName: line?.variantName,
          linePaise: line?.linePaise,
          taxClass: line?.taxClass,
        });
      } else if (answer.refusal.reason === 'items_refused') {
        expect(here).toMatchObject({ problem: answer.refusal.problems[0]?.problem });
      }
    }
  }
});

describe('the cart without internet', () => {
  const menu = { categories: sampleMenu() };
  const onServer: CartItem = {
    ...pick(sample.dosa, { note: 'No onion' }),
    addedByMe: false,
    price: {
      name: 'Masala Dosa',
      variantName: null,
      choices: [],
      linePaise: 12_000,
      taxClass: 'x',
    },
  };
  const cart: Cart = {
    cartId: VISIT,
    placeName: 'T4',
    version: 3,
    items: [onServer],
    totalPaise: 12_000,
  };
  const path = `/cart/items/${onServer.lineId}`;
  const two = { amount: { unit: 'piece', count: 2 } };

  test('adding, changing and removing show at once, with prices', () => {
    const coffee = pick(sample.coffee, { variantId: sample.coffeeLarge });
    let edits: Edits = addEdit([], cart, '/cart/items', 'POST', { item: coffee });
    edits = addEdit(edits, cart, path, 'PATCH', two);
    let seen = withEdits(cart, edits, menu);
    expect(seen.totalPaise).toBe(29_000);
    expect(chosenItems(seen)).toEqual([{ ...chosenItems(cart)[0], ...two }, coffee]);
    expect(seen.items.map((i) => i.addedByMe)).toEqual([false, true]);

    // One entry for each dish, however often it changes.
    edits = addEdit(edits, seen, `/cart/items/${coffee.lineId}`, 'PATCH', two);
    edits = addEdit(edits, seen, path, 'DELETE', undefined);
    seen = withEdits(cart, edits, menu);
    expect(seen.items.map((i) => i.lineId)).toEqual([coffee.lineId]);
    expect(seen.totalPaise).toBe(10_000);
    expect(edits).toHaveLength(2);
  });

  test('a dish added and removed again is still taken out on the server', () => {
    // The answer to the adding may have been lost, though it arrived.
    const coffee = pick(sample.coffee, { variantId: sample.coffeeLarge });
    const added = addEdit([], cart, '/cart/items', 'POST', { item: coffee });
    const seen = withEdits(cart, added, menu);
    const gone = addEdit(added, seen, `/cart/items/${coffee.lineId}`, 'DELETE', undefined);
    expect(gone).toEqual([{ lineId: coffee.lineId, item: null }]);
  });
});

describe('a waiter’s device reads a code', () => {
  const here = { places: [{ code: CODE, name: 'T4' }], categories: sampleMenu() };
  const make = async (
    items: readonly ChosenItem[],
    { code = CODE, data = here as unknown } = {},
  ) => {
    const [request] = requests;
    if (!request) throw new Error('No request');
    const body = request.body.parse({ code, visitId: VISIT, note: 'Birthday', items });
    return request.toRecord(body, { read: async <A>() => (data ?? undefined) as A | undefined });
  };

  test('names and prices come from this device, and only the names are saved', async () => {
    const items = [
      pick(sample.coffee, { variantId: sample.coffeeSmall }),
      pick(sample.dosa, { choices: [extra(sample.cheese)], note: 'Crisp' }),
    ];
    const record = await make(items);
    expect(record.view).toEqual({
      title: 'Table order, T4',
      lines: [
        { text: '1 × Filter Coffee (Small)', amountPaise: 3_000 },
        { text: '1 × Masala Dosa, Cheese, Crisp', amountPaise: 15_000 },
        { text: 'Note: Birthday' },
      ],
      totalPaise: 18_000,
    });
    const kind = kinds.find((k) => k.kind === record.kind);
    expect(kind?.body.parse(record.body)).toEqual(record.body);
    expect(JSON.stringify(record.body)).not.toContain('aise');
    expect(kind?.view(record.body).totalPaise).toBeUndefined();
    // Another device with other prices saves the very same.
    const dearer = structuredClone(here);
    for (const item of dearer.categories.flatMap((c) => c.items)) item.unitPaise = 99_900;
    expect((await make(items, { data: dearer })).body).toEqual(record.body);
  });

  test('says what is wrong: another restaurant, no menu yet, sold out, gone', async () => {
    await expect(make([pick(sample.dosa)], { code: 'z'.repeat(16) })).rejects.toMatchObject({
      code: 'NOT_THIS_RESTAURANT',
    });
    await expect(make([pick(sample.dosa)], { data: null })).rejects.toMatchObject({
      code: 'NOT_POSSIBLE',
    });
    const out = structuredClone(here);
    for (const item of out.categories.flatMap((c) => c.items)) item.soldOut = true;
    await expect(make([pick(sample.dosa)], { data: out })).rejects.toThrow(
      expect.objectContaining({ text: expect.stringContaining('Masala Dosa') as string }),
    );
    await expect(make([pick(sample.dosa), pick(VISIT)])).rejects.toMatchObject({
      text: expect.stringContaining('Dish 2 of 2') as string,
    });
  });

  test('a code cannot bring its own names or prices', async () => {
    await expect(make([{ ...pick(sample.dosa), linePaise: 1 } as ChosenItem])).rejects.toThrow();
    await expect(make([{ ...pick(sample.dosa), name: 'Free' } as ChosenItem])).rejects.toThrow();
  });
});

test('says so when a change made without internet came too late', () => {
  const dish = pick(sample.dosa);
  const no = (status: number, body: object) => new ServerError('CONFLICT', status, 'No', body);
  const name = () => 'Masala dosa';
  const sent = no(409, { reason: 'already_sent', itemId: sample.dosa });
  expect(lateText(sent, dish, name)).toContain('Masala dosa was ordered before');
  expect(lateText(sent, null, name)).toContain('Masala dosa was ordered before');
  expect(lateText(no(404, {}), dish, name)).toContain('took it out');
  expect(lateText(no(404, {}), null, name)).toBeUndefined();
});
