import { expect, test } from 'vitest';
import type { ChosenItem, OrderLine, OrderPlace, PricedLine } from '../index';
import { toTicketLine } from '../index';
import {
  fakeKitchen,
  fakeMenu,
  fakeOrders,
  fakeQr,
  fakeTables,
  sample,
  sampleTables,
} from './index';

const uuid = () => crypto.randomUUID();
const now = () => new Date().toISOString();

const pick = (itemId: string, more: Partial<ChosenItem> = {}): ChosenItem => ({
  lineId: uuid(),
  itemId,
  variantId: null,
  choices: [],
  amount: { unit: 'piece', count: 1 },
  note: null,
  ...more,
});

/** The value of an answer that must be a yes. */
function got<V>(answer: { ok: true; value: V } | { ok: false; refusal: { reason: string } }): V {
  if (!answer.ok) throw new Error(`Refused: ${answer.refusal.reason}`);
  return answer.value;
}

async function priced(items: ChosenItem[], menu = fakeMenu()): Promise<PricedLine[]> {
  return got(await menu.calls.priceItems({ channel: 'dine_in', items, agreed: [] })).lines;
}
const toOrder = (lines: PricedLine[], more: Partial<OrderLine> = {}): OrderLine[] =>
  lines.map((l) => ({ ...l, course: null, hold: false, ...more }));

test('Menu prices choices, variants and weight', async () => {
  const lines = await priced([
    pick(sample.dosa, {
      amount: { unit: 'piece', count: 2 },
      choices: [{ choiceId: sample.cheese, count: 1 }],
    }),
    pick(sample.coffee, { variantId: sample.coffeeLarge }),
    pick(sample.tikka, { amount: { unit: 'gram', grams: 335 } }),
    pick(sample.combo),
  ]);
  expect(lines.map((l) => l.linePaise)).toEqual([30_000, 5_000, 30_150, 14_000]);
  expect(lines[1]?.variantName).toBe('Large');
  expect(lines[3]?.parts.map((p) => p.name)).toEqual(['Masala Dosa', 'Filter Coffee']);
});

test('Menu refuses a list with every problem at once', async () => {
  const menu = fakeMenu();
  const mark = { changeId: uuid(), targetId: sample.cheese, soldOut: true, markedAt: now() };
  await menu.calls.markSoldOut(mark);
  const items = [
    pick(sample.dosa, { choices: [{ choiceId: sample.cheese, count: 1 }] }),
    pick(sample.coffee),
    pick(uuid()),
    pick(sample.tikka),
    pick(sample.dosa, { choices: [{ choiceId: sample.chutney, count: 3 }] }),
    pick(sample.dosa),
  ];
  const agreed = [{ lineId: items[5]?.lineId ?? '', linePaise: 11_000 }];
  const answer = await menu.calls.priceItems({ channel: 'dine_in', items, agreed });
  expect(answer).toMatchObject({
    ok: false,
    refusal: {
      reason: 'items_refused',
      problems: [
        { problem: 'sold_out', soldOutId: sample.cheese },
        { problem: 'bad_choice' },
        { problem: 'not_on_menu' },
        { problem: 'bad_choice' },
        { problem: 'bad_choice' },
        { problem: 'price_changed', wasPaise: 11_000, nowPaise: 12_000 },
      ],
    },
  });
});

test('the later sold-out mark wins, whatever order they arrive in', async () => {
  const { calls } = fakeMenu();
  const mark = (soldOut: boolean, markedAt: string) =>
    calls.markSoldOut({ changeId: uuid(), targetId: sample.dosa, soldOut, markedAt });
  await mark(false, '2026-01-01T10:05:00Z');
  expect(got(await mark(true, '2026-01-01T10:00:00Z')).soldOut).toBe(false);
  expect(got(await mark(true, '2026-01-01T10:06:00.000Z')).soldOut).toBe(true);
});

test('a later menu change does not reach an order', async () => {
  const menu = fakeMenu();
  const { calls } = fakeOrders();
  const lines = toOrder(await priced([pick(sample.dosa)], menu));
  const orderId = uuid();
  got(
    await calls.takeOrder({
      changeId: uuid(),
      orderId,
      channel: 'parcel',
      place: null,
      note: null,
      lines,
    }),
  );
  menu.edit(sample.dosa, { name: 'New name', unitPaise: 1, taxClass: 'gst_18' });
  const order = got(await calls.readOrder({ orderId }));
  expect(order.lines[0]).toMatchObject({ name: 'Masala Dosa', unitPaise: 12_000 });
  expect(order.lines[0]?.taxClass).toBe('gst_5');
});

test('a repeat has one effect and gets the first answer', async () => {
  const fake = fakeOrders();
  const orderId = uuid();
  const place: OrderPlace = { kind: 'spot', placeId: uuid(), name: 'Room 12', sittingId: uuid() };
  const take = {
    changeId: uuid(),
    orderId,
    channel: 'dine_in' as const,
    place,
    note: null,
    lines: toOrder(await priced([pick(sample.dosa)])),
  };
  const first = await fake.calls.takeOrder(take);
  expect(await fake.calls.takeOrder(take)).toEqual(first);

  const add = {
    changeId: uuid(),
    orderId,
    lines: toOrder(await priced([pick(sample.combo)])),
  };
  await fake.calls.addLines(add);
  await fake.calls.addLines(add);
  const { orders } = got(await fake.calls.listOpenOrders({ sittingIds: [place.sittingId] }));
  expect(orders).toHaveLength(1);
  expect(orders[0]?.lines).toHaveLength(2);
  expect(orders[0]?.totalPaise).toBe(26_000);
  expect(fake.asked).toHaveLength(5);

  const reused = { ...take, note: 'Something else' };
  expect(await fake.calls.takeOrder(reused)).toMatchObject({ refusal: { reason: 'id_used' } });
});

test('a refusal is not kept, so the same change can succeed later', async () => {
  const fake = fakeOrders();
  const orderId = uuid();
  const lines = toOrder(await priced([pick(sample.dosa)]));
  const add = { changeId: uuid(), orderId, lines: toOrder(await priced([pick(sample.combo)])) };
  expect(await fake.calls.addLines(add)).toMatchObject({ refusal: { reason: 'not_found' } });
  await fake.calls.takeOrder({
    changeId: uuid(),
    orderId,
    channel: 'parcel',
    place: null,
    note: null,
    lines,
  });
  expect((await fake.calls.addLines(add)).ok).toBe(true);
});

test('cancelling needs approval, keeps the line and lowers the total', async () => {
  const { calls } = fakeOrders();
  const lines = toOrder(await priced([pick(sample.dosa), pick(sample.combo)]));
  const orderId = uuid();
  const lineId = lines[0]?.lineId ?? '';
  await calls.takeOrder({
    changeId: uuid(),
    orderId,
    channel: 'parcel',
    place: null,
    note: null,
    lines,
  });
  const cancel = { orderId, lineId, reason: 'Wrong dish' };
  expect(await calls.cancelLine({ ...cancel, changeId: uuid(), approvalId: null })).toMatchObject({
    refusal: { reason: 'needs_approval' },
  });
  got(await calls.cancelLine({ ...cancel, changeId: uuid(), approvalId: uuid() }));
  const order = got(await calls.readOrder({ orderId }));
  expect(order.lines[0]?.cancelled?.reason).toBe('Wrong dish');
  expect(order.totalPaise).toBe(14_000);
});

test('two phones opening one table share a sitting, and moving or merging keeps it', async () => {
  const fake = fakeTables();
  const openAt = async (tableId: string) =>
    got(await fake.calls.openSitting({ changeId: uuid(), sittingId: uuid(), tableId })).sitting;
  const first = await openAt(sampleTables.t1);
  expect((await openAt(sampleTables.t1)).sittingId).toBe(first.sittingId);

  const read = async (sittingId: string) =>
    got(await fake.calls.readSitting({ by: { kind: 'sitting', sittingId } })).sitting;
  fake.move(first.sittingId, sampleTables.t2);
  expect((await read(first.sittingId))?.tables[0]?.name).toBe('T2');

  const second = await openAt(sampleTables.t1);
  fake.merge(second.sittingId, first.sittingId);
  expect(await read(second.sittingId)).toMatchObject({
    sittingId: first.sittingId,
    mergedSittingIds: [second.sittingId],
    tables: [{ name: 'T2' }, { name: 'T1' }],
  });

  fake.free(first.sittingId);
  const report = {
    changeId: uuid(),
    issueId: uuid(),
    sittingId: second.sittingId,
    kind: 'late' as const,
    orderId: null,
    lineId: null,
    note: null,
  };
  expect(await fake.calls.reportIssue(report)).toMatchObject({
    refusal: { reason: 'table_closed' },
  });
  const { tables } = got(await fake.calls.listTables({}));
  expect(tables.every((t) => t.sittingId === null)).toBe(true);
});

test('an order cannot join a party that has left', async () => {
  const fake = fakeOrders();
  const sittingId = uuid();
  fake.closeSitting(sittingId);
  const answer = await fake.calls.takeOrder({
    changeId: uuid(),
    orderId: uuid(),
    channel: 'dine_in',
    place: { kind: 'table', placeId: sampleTables.t1, name: 'T1', sittingId },
    note: null,
    lines: toOrder(await priced([pick(sample.dosa)])),
  });
  expect(answer).toMatchObject({ refusal: { reason: 'table_closed' } });
});

test('Kitchen makes a line once, and cannot hold a course it has started', async () => {
  const fake = fakeKitchen();
  const orderId = uuid();
  const lines = toOrder(await priced([pick(sample.dosa)]), { course: 2, hold: true });
  const ticket = { orderId, label: 'T1', note: null, lines: lines.map(toTicketLine) };
  await fake.calls.takeTicket({ ...ticket, changeId: uuid(), ticketId: uuid() });
  await fake.calls.takeTicket({ ...ticket, changeId: uuid(), ticketId: uuid() });
  const states = async () =>
    got(await fake.calls.readItemStates({ orderIds: [orderId, uuid()] })).items;
  expect(await states()).toMatchObject([{ state: 'new', held: true }]);

  got(await fake.calls.releaseCourse({ changeId: uuid(), orderId, course: 2 }));
  expect(await states()).toMatchObject([{ held: false }]);
  fake.setState(lines[0]?.lineId ?? '', 'preparing');
  expect(await fake.calls.holdCourse({ changeId: uuid(), orderId, course: 2 })).toMatchObject({
    refusal: { reason: 'already_started', lineIds: [lines[0]?.lineId] },
  });
});

test('QR ordering finds diners by sitting, and by place only before they have one', async () => {
  const fake = fakeQr();
  const placeId = uuid();
  const sittingId = uuid();
  const waiting = { placeId, sentAt: now(), lineCount: 1, totalPaise: 12_000 };
  fake.open.waitingOrders.push(
    { ...waiting, orderId: uuid(), sittingId },
    { ...waiting, orderId: uuid(), sittingId: null },
  );
  const find = async (sittingIds: string[], placeIds: string[]) =>
    got(await fake.calls.listOpen({ sittingIds, placeIds })).waitingOrders.map((o) => o.sittingId);
  expect(await find([sittingId], [])).toEqual([sittingId]);
  expect(await find([], [placeId])).toEqual([null]);
  expect(await find([uuid()], [uuid()])).toEqual([]);
});

test('a test can switch a dock off or plan one refusal', async () => {
  const menu = fakeMenu();
  menu.setAvailable(false);
  expect(await menu.calls.readMenu({ channel: 'dine_in' })).toEqual({
    ok: false,
    refusal: { reason: 'not_available' },
  });
  menu.setAvailable(true);
  menu.answerNext('readMenu', { ok: false, refusal: { reason: 'not_allowed' } });
  expect((await menu.calls.readMenu({ channel: 'dine_in' })).ok).toBe(false);
  expect((await menu.calls.readMenu({ channel: 'dine_in' })).ok).toBe(true);
});
