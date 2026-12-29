import { randomUUID } from 'node:crypto';
import { expect, test, vi } from 'vitest';
import { tablesWorld } from './world';

/**
 * The old app's acceptance tests for tables, on these routes, with the same results (D-018). Where a
 * result differs, a comment says why. The old notice without internet, which stopped all saving, is
 * apps/web/e2e/docks/offline-tables.spec.ts: a device now goes on and sends its changes later.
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

test('a table is taken from the first order until a waiter frees it, and an order that fails takes none', async () => {
  // `occupied` is the party at the table now. Ordering is tested in Orders, tickets in Kitchen.
  const place = await world.restaurant(['orders']);
  const [a = '', b = ''] = await place.add('A', 'B');
  const waiter = await place.till('waiter');
  expect(await waiter.state(a)).toBe('free');
  const party = await waiter.seat([a]);
  const orderId = await world.order(party, a);
  expect(await waiter.state(a)).toBe('seated');
  expect(await waiter.state(b)).toBe('free');

  world.orders.setStage(orderId, 'cancelled');
  // Was free by itself once its last item was cancelled. The guests may still sit there and order
  // something else, so only a waiter frees a table.
  expect(await waiter.state(a)).toBe('seated');
  expect((await waiter.free(party)).status).toBe(200);
  expect(await waiter.state(a)).toBe('free');
});

test('a table with something to pay is kept, and paying lets a waiter free it', async () => {
  // The bill itself, its number, part payments and the lock on a billed order belong to Billing.
  const place = await world.restaurant(['orders']);
  const [a = ''] = await place.add('A');
  const waiter = await place.till('waiter');
  const party = await waiter.seat([a]);
  const orderId = await world.order(party, a, { stage: 'served', paise: 26_300 });
  // Was `billed`.
  expect(await waiter.state(a)).toBe('bill_due');
  expect((await waiter.refused('POST', `/sittings/${party}/free`, {})).reason).toBe('unpaid');

  world.orders.markPaid(orderId);
  await place.deliver('orders.order.marked_paid', orderId);
  // Was free at once. Paid guests may still sit there, so only a waiter frees a table.
  expect(await waiter.state(a)).not.toBe('free');
  expect((await waiter.free(party)).status).toBe(200);
  expect(await waiter.state(a)).toBe('free');
});

test('the owner gets the codes to print, and a waiter does not', async () => {
  // Was one SVG picture for each table. The code is all a sheet needs; the sheet is not built yet.
  const place = await world.restaurant();
  const [a = ''] = await place.add('A');
  expect((await place.owner.ok('POST', '/codes', { tableIds: [a] })).codes).toHaveLength(1);
  const waiter = await place.till('waiter');
  expect((await waiter.call('POST', '/codes', { tableIds: [a] })).status).toBe(403);
});
