import { randomUUID } from 'node:crypto';
import { expect, test, vi } from 'vitest';
import { tablesWorld } from './world';

/**
 * The old app's acceptance tests for tables, on these routes, with the same results (D-018). Where a
 * result differs, a comment says why.
 */
vi.setConfig({ testTimeout: 30_000 });
const world = tablesWorld();

test('a new table gets a code, the same name in any letters is refused, a new name keeps the code', async () => {
  const { owner, add } = await world.restaurant();
  const [id = ''] = await add('Ta1');
  expect(await owner.state(id)).toBe('free');
  const code = async () => (await owner.ok('POST', '/codes', { tableIds: [id] })).codes[0].code;
  const before = await code();
  // Was `DEMO-TA1`. A code that can be guessed from the table's name lets anyone order from home.
  expect(before).toMatch(/^[0-9a-z]{16}$/);

  const twin = { id: randomUUID(), name: 'tA1', sectionId: null, seats: 2 };
  // Was a sentence. Here the reason is a code, and the screen says the words.
  const refusal = await owner.refused('POST', '/tables', { id: randomUUID(), tables: [twin] });
  expect(refusal.reason).toBe('name_taken');

  const edit = { version: 1, name: 'Pa1', sectionId: null, seats: 4, shape: 'square' };
  await owner.ok('PUT', `/tables/${id}`, edit);
  expect((await owner.table(id)).name).toBe('Pa1');
  expect(await code()).toBe(before);
});

test('thirty tables in one go, each with a code of its own', async () => {
  // Was a check of the 30 tables the old demo came with. There is no demo data here.
  const { owner, add } = await world.restaurant();
  const tableIds = await add(...Array.from({ length: 30 }, (_, i) => `T${i + 1}`));
  const { codes } = await owner.ok('POST', '/codes', { tableIds });
  expect(new Set(codes.map((x: { code: string }) => x.code)).size).toBe(30);
  expect((await owner.floor()).tables.map((x: { name: string }) => x.name)).toEqual(
    tableIds.map((_, i) => `T${i + 1}`),
  );
});

test('move and merge', async () => {
  const place = await world.restaurant(['orders']);
  const [a = '', b = '', c = ''] = await place.add('A', 'B', 'C');
  const waiter = await place.till('waiter');
  const tikka = await waiter.seat([a]);
  const first = await world.order(tikka, a);
  await waiter.ok('POST', `/sittings/${tikka}/move`, { from: [a], to: [b] });
  expect(await waiter.state(a)).toBe('free');
  expect(await waiter.state(b)).toBe('seated');
  const ordersAt = async (tableId: string) => {
    const read = await place.calls().readSitting({ by: { kind: 'table', tableId } });
    if (!read.ok || read.value.sitting === null) return [];
    const { sittingId, mergedSittingIds } = read.value.sitting;
    const sittingIds = [sittingId, ...mergedSittingIds];
    const open = await world.orders.calls.listOpenOrders({ sittingIds });
    return open.ok ? open.value.orders.map((o) => o.orderId) : [];
  };
  expect(await ordersAt(b)).toEqual([first]);

  const biryani = await waiter.seat([c]);
  const second = await world.order(biryani, c);
  // They are not at A any more: nothing to move from there.
  const bad = await waiter.call('POST', `/sittings/${tikka}/move`, { from: [a], to: [c] });
  expect(bad.status).toBe(409);
  const taken = await waiter.refused('POST', `/sittings/${biryani}/move`, { from: [c], to: [b] });
  expect(taken).toEqual({ reason: 'table_occupied', tableIds: [b] });

  await waiter.ok('POST', `/sittings/${biryani}/merge`, { into: tikka });
  expect((await ordersAt(b)).sort()).toEqual([first, second].sort());
  // Was free. Merging joins the tables: people still sit at C. To give it back, move the party to B.
  expect((await waiter.table(c)).sittingId).toBe(tikka);
  await waiter.ok('POST', `/sittings/${tikka}/move`, { from: [b, c], to: [b] });
  expect(await waiter.state(c)).toBe('free');
  expect((await ordersAt(b)).sort()).toEqual([first, second].sort());
});
