import { kitchenLabel } from '@flicker/schemas';
import type { DeviceRecord, OpenRecord } from '@flicker/dock-sdk/ui';
import { expect, test, vi } from 'vitest';
import { offlineCancel, offlineLines, offlineOrder } from '../../offline-bodies';
import {
  cookLabel,
  isSettled,
  priceLine,
  toSavedLine,
  type CartLine,
  type Item,
  type Order,
} from './model';
import { partiesOf } from './ToBill';
import { nextToken } from './token';
import { partyOnDevice, staysOpen, withDevice, type OnDevice } from './unsent';
import { forKitchen, kinds } from '../records';

function must<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('missing');
  return value;
}
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const orderLine = (changes: object = {}) => ({
  lineId: id(100),
  itemId: null,
  categoryId: null,
  name: 'Tea',
  variantName: null,
  choices: [],
  parts: [],
  amount: { unit: 'piece', count: 1 },
  unitPaise: 5_000,
  linePaise: 5_000,
  taxClass: 'gst_5',
  note: null,
  course: null,
  hold: false,
  ...changes,
});
/** Nobody approves anything on this device. */
const nobody = {
  approvers: () => Promise.resolve([]),
  approve: () => Promise.reject(new Error('Nobody approves')),
};
const cancelled = (changes: object = {}) =>
  offlineCancel.parse({
    orderId: id(1),
    lineIds: [id(100)],
    all: true,
    what: 'Counter A-7: 1× Tea',
    reason: 'Entered by mistake',
    amountPaise: 5_000,
    ...changes,
  });
const RULES = { counterPayFirst: true, kitchenAfterPayment: true };
const body = (changes: object = {}) =>
  offlineOrder.parse({
    channel: 'dine_in',
    phone: null,
    note: null,
    token: { day: '2026-12-28', letter: 'A', number: 7 },
    place: null,
    lines: [orderLine({ lineId: id(100) })],
    ...changes,
  });
const record = (n: number, kind: string, content: unknown, changes: object = {}): DeviceRecord => ({
  id: id(n),
  kind: `orders.order.${kind}`,
  body: content,
  madeAt: `2026-12-28T06:00:${String(n).padStart(2, '0')}Z`,
  staffId: id(900),
  state: 'waiting',
  ...changes,
});
const here = (records: DeviceRecord[], changes: Partial<OnDevice> = {}): OnDevice => ({
  loadedAt: 1_000,
  records,
  open: [],
  rules: RULES,
  ...changes,
});
/** The order of `record(1, 'add', body())`, as the server lists it once it is there. */
const listed = (changes: Partial<Order> = {}): Order => {
  const [order] = withDevice([], here([record(1, 'add', body())]));
  if (!order) throw new Error('missing');
  delete order.where;
  return { ...order, ...changes };
};

test('an order that came by QR takes no more once it is paid, also when only this device knows', () => {
  const guests = { asks: true, waiting: [], declined: null };
  const paid = { orderId: id(1), amountPaise: listed().totalPaise };
  const settled = (order: Order) =>
    withDevice([order], here([record(2, 'mark_paid', paid)])).map(isSettled);
  expect(isSettled(listed({ guests }))).toBe(false);
  expect(settled(listed({ guests }))).toEqual([true]);
  // Any other order, and one while QR ordering is off, takes more.
  expect(settled(listed())).toEqual([false]);
  expect(settled(listed({ guests: { ...guests, asks: false } }))).toEqual([false]);
});

test('dishes for an order that came by QR wait for its guests, on the device too', () => {
  const guests = { asks: true, waiting: [], declined: null };
  const lines = [orderLine({ lineId: id(101) })];
  const asked = offlineLines.parse({ orderId: id(1), lines, guestsDecide: true });
  const add = record(2, 'add_lines', asked);
  const [order] = withDevice([listed({ guests })], here([add]));
  expect(order).toMatchObject({ totalPaise: 5_000, unsent: true });
  expect(order?.lines).toHaveLength(1);
  expect(order?.guests?.waiting).toMatchObject([{ changeId: id(2), totalPaise: 5_000 }]);
  // The server's answer has it by now: still once.
  const [again] = withDevice([must(order)], here([add]));
  expect(again?.guests?.waiting).toHaveLength(1);
  // The cook gets nothing to make, and whoever passes it on reads why.
  expect(must(forKitchen['orders.order.add_lines'])({ id: id(2), body: asked })).toEqual({
    orderId: id(1),
  });
  const kind = must(kinds.find((k) => k.kind === 'orders.order.add_lines'));
  expect(kind.view({ ...asked, label: 'T4' }).title).toBe('Added to T4, if the guests agree');
  // Any other order takes it at once.
  const plain = offlineLines.parse({ orderId: id(1), lines });
  const [direct] = withDevice([listed()], here([record(2, 'add_lines', plain)]));
  expect(direct).toMatchObject({ totalPaise: 10_000 });
});

test('an order on this device is listed once, with its token, until the server lists it', () => {
  const add = record(1, 'add', body());
  const [order, ...more] = withDevice([], here([add]));
  expect(more).toEqual([]);
  expect(order).toMatchObject({
    orderId: id(1),
    kind: 'counter',
    token: 'A-7',
    stage: 'waiting',
    where: 'device',
    unsent: true,
    totalPaise: 5_000,
  });
  // It is on its way: the server lists it, and the device has not heard that it arrived.
  const [arrived, ...rest] = withDevice([listed()], here([add]));
  expect(rest).toEqual([]);
  expect(arrived).toMatchObject({ unsent: false, notes: [] });
  expect(arrived?.where).toBeUndefined();
  // Sent after the list was asked for: still there, and no longer unsent.
  const sent = { state: 'sent', sentAt: 1_001, outcome: { status: 'saved' } };
  expect(withDevice([], here([{ ...add, ...sent } as DeviceRecord]))).toMatchObject([
    { orderId: id(1), unsent: false },
  ]);
  // Sent before: the list is right to leave it out.
  const earlier = { ...add, ...sent, sentAt: 999 } as DeviceRecord;
  expect(withDevice([], here([earlier]))).toEqual([]);
});

test('items, a payment and a status saved here show on the order', () => {
  const more = offlineLines.parse({
    orderId: id(1),
    lines: [orderLine({ lineId: id(101), linePaise: 2_000, unitPaise: 2_000 })],
  });
  const records = [
    record(2, 'mark_paid', { orderId: id(1), amountPaise: 5_000 }),
    record(3, 'add_lines', more),
  ];
  const [paid] = withDevice([listed()], here(records.slice(0, 1)));
  expect(paid).toMatchObject({ markedPaid: true, stage: 'accepted', unsent: true });
  expect(paid?.where).toBeUndefined();
  const [again] = withDevice([listed()], here(records));
  expect(again).toMatchObject({ totalPaise: 7_000, markedPaid: false, markedPaidPaise: 5_000 });
  // The server has the lines already, or was paid by another device: nothing is counted twice.
  const both = listed({ lines: again?.lines ?? [], totalPaise: 7_000, markedPaid: true });
  expect(withDevice([both], here(records))[0]).toMatchObject({
    totalPaise: 7_000,
    markedPaidPaise: 0,
  });

  const done = record(4, 'set_stage', { orderId: id(1), stage: 'collected' });
  const [handed] = withDevice([listed()], here([...records.slice(0, 1), done]));
  expect(handed).toMatchObject({ stage: 'collected', markedPaid: true });
  expect(handed && staysOpen(handed)).toBe(true);
  expect(handed && staysOpen({ ...handed, unsent: false })).toBe(false);
});

test('what was cancelled here is struck out, and the order stays until the server has heard', () => {
  const cancel = record(2, 'cancel', cancelled());
  const [gone] = withDevice([listed()], here([cancel]));
  expect(gone).toMatchObject({ stage: 'cancelled', totalPaise: 0, unsent: true });
  expect(gone?.lines[0]?.cancelled).toEqual({ at: cancel.madeAt, reason: 'Entered by mistake' });
  expect(gone && staysOpen(gone)).toBe(true);
  // The order is on this device only, too.
  const both = withDevice([], here([record(1, 'add', body()), cancel]));
  expect(both).toMatchObject([{ where: 'device', stage: 'cancelled' }]);

  // Items that others added meanwhile are not cancelled with it, and what is left may be paid.
  const second = { ...must(listed().lines[0]), lineId: id(101), linePaise: 2_000 };
  const more = listed({ lines: [...listed().lines, second], totalPaise: 7_000 });
  const [left] = withDevice([{ ...more, markedPaidPaise: 2_000 }], here([cancel]));
  expect(left).toMatchObject({ stage: 'accepted', totalPaise: 2_000, markedPaid: true });
  // The server has it already, or the order went out meanwhile: nothing happens twice.
  const [served] = withDevice([listed({ stage: 'served' })], here([cancel]));
  expect(served).toMatchObject({ stage: 'served', totalPaise: 5_000 });

  const open: OpenRecord = {
    id: id(2),
    kind: 'orders.order.cancel',
    status: 'held',
    reason: 'approval_missing',
    staffId: null,
    madeAt: cancel.madeAt,
    body: cancelled(),
  };
  const [held] = withDevice([listed()], here([], { open: [open] }));
  expect(held?.stage).not.toBe('cancelled');
  expect(held?.notes).toEqual([
    expect.stringMatching(/^What was cancelled is still on it: It needs/),
  ]);
});

test('what the server holds or refused is shown with its reason, and not as an order', () => {
  const held: OpenRecord = {
    id: id(1),
    kind: 'orders.order.add',
    status: 'held',
    reason: 'table_closed',
    staffId: null,
    madeAt: '2026-12-28T06:00:00Z',
    body: body(),
  };
  expect(withDevice([], here([], { open: [held] }))).toMatchObject([
    { where: 'held', unsent: false, notes: ['The table was freed before this arrived.'] },
  ]);
  // The server keeps the content to itself: this device shows its own copy.
  const own = record(1, 'add', body(), { state: 'sent', sentAt: 5, outcome: { status: 'held' } });
  const quiet = { ...held, body: undefined };
  expect(withDevice([], here([own], { open: [quiet] }))).toMatchObject([{ where: 'held' }]);
  expect(withDevice([], here([], { open: [quiet] }))).toEqual([]);

  const payment: OpenRecord = {
    ...held,
    id: id(2),
    kind: 'orders.order.mark_paid',
    status: 'review',
    reason: 'paid_twice',
    body: { orderId: id(1), amountPaise: 5_000 },
  };
  const [order] = withDevice([listed()], here([], { open: [payment] }));
  expect(order?.notes).toEqual(['It was marked as paid twice.']);
  expect(order?.where).toBeUndefined();

  const stuck = record(1, 'add', body(), { state: 'stuck' });
  expect(withDevice([], here([stuck]))).toMatchObject([{ where: 'refused', unsent: false }]);
  expect(withDevice([], here([{ ...stuck, state: 'seen' }]))).toEqual([]);
  // A damaged one draws nothing and breaks nothing.
  expect(withDevice([], here([record(1, 'add', { lines: [{}] }), record(2, 'add', null)]))).toEqual(
    [],
  );
});

test('a second order for a table joins the party of the first', () => {
  const place = { kind: 'table', placeId: id(50), name: 'T1', sittingId: id(60) };
  const orders = withDevice([], here([record(1, 'add', body({ token: null, place }))]));
  expect(partyOnDevice(orders, id(50))).toBe(id(60));
  expect(partyOnDevice(orders, id(51))).toBeUndefined();
});

test('a line is saved as the menu prices it', () => {
  const item: Item = {
    itemId: id(1),
    categoryId: id(2),
    name: 'Lassi',
    soldBy: 'piece',
    unitPaise: null,
    variants: [{ variantId: id(3), name: 'Large', unitPaise: 9_000, soldOut: false }],
    groups: [
      {
        groupId: id(4),
        name: 'Extras',
        min: 1,
        max: 3,
        choices: [
          { choiceId: id(5), name: 'Nuts', unitPaise: 1_000, soldOut: false },
          { choiceId: id(6), name: 'Cream', unitPaise: 500, soldOut: false },
        ],
      },
    ],
    parts: [],
    taxClass: 'gst_5',
    soldOut: false,
  };
  const items = new Map([[item.itemId, item]]);
  const line: CartLine = {
    lineId: id(9),
    amount: { unit: 'piece', count: 2 },
    note: null,
    menu: {
      itemId: item.itemId,
      variantId: id(3),
      choices: [
        { choiceId: id(6), count: 2 },
        { choiceId: id(5), count: 1 },
      ],
    },
  };
  const saved = toSavedLine(line, items);
  expect(saved).toMatchObject({
    categoryId: id(2),
    variantName: 'Large',
    choices: [
      { name: 'Nuts', count: 1, unitPaise: 1_000 },
      { name: 'Cream', count: 2, unitPaise: 500 },
    ],
    unitPaise: 11_000,
    linePaise: 22_000,
    taxClass: 'gst_5',
  });
  expect(priceLine(line, items).paise).toBe(22_000);
  const typed: CartLine = {
    lineId: id(8),
    amount: { unit: 'gram', grams: 250 },
    note: 'Fresh',
    typed: { name: 'Sweet', unitPaise: 90_001 },
  };
  expect(() => body({ lines: [saved, toSavedLine(typed, items)] })).not.toThrow();
  // Too few of what has to be chosen, as after a change of the menu.
  const bare = { ...line, menu: { itemId: item.itemId, variantId: id(3), choices: [] } };
  expect(priceLine(bare, items).paise).toBeUndefined();
  expect(() => toSavedLine(bare, items)).toThrow();
});

test('this device never gives out a token twice', async () => {
  const values = new Map<string, unknown>();
  let records: DeviceRecord[] = [];
  let now = Date.parse('2026-12-28T06:30:00Z');
  const device = {
    ...nobody,
    save: () => Promise.resolve(),
    records: () => Promise.resolve(records),
    change: <T>(name: string, change: (v: T | undefined) => T) => {
      const next = change(values.get(name) as T | undefined);
      values.set(name, next);
      return Promise.resolve(next);
    },
    time: () => Promise.resolve(now),
    online: () => false,
  };
  await expect(nextToken(device)).rejects.toThrow('Connect to the internet once');
  values.set('token', { day: '2026-12-28', letter: 'A', last: 4 });
  expect(await nextToken(device)).toEqual({ day: '2026-12-28', letter: 'A', number: 5 });
  expect((await nextToken(device)).number).toBe(6);
  // The server knows of more, or an order was taken in by QR.
  expect((await nextToken(device, 20)).number).toBe(20);
  const token = { day: '2026-12-28', letter: 'A', number: 31 };
  records = [record(1, 'add', body({ token }))];
  expect((await nextToken(device)).number).toBe(32);
  // The next day starts again.
  now += 24 * 3_600_000;
  expect(await nextToken(device)).toEqual({ day: '2026-12-29', letter: 'A', number: 1 });
});

test('a full device with internet still gets a number that nobody has', async () => {
  const day = '2026-12-28';
  let serverNext = 3;
  let online = true;
  const fetched = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation(() =>
      Promise.resolve(Response.json({ day, letter: 'A', next: serverNext })),
    );
  let records: DeviceRecord[] = [];
  const full = Object.assign(new Error('full'), { code: 'STORAGE_FULL' });
  const device = {
    ...nobody,
    save: () => Promise.reject(full),
    records: () => Promise.resolve(records),
    change: <T>(_: string, change: (v: T | undefined) => T) => {
      change({ day, letter: 'A', last: 4 } as T);
      return Promise.reject(full);
    },
    time: () => Promise.resolve(Date.parse('2026-12-28T06:30:00Z')),
    online: () => online,
  };
  try {
    expect(await nextToken(device)).toEqual({ day, letter: 'A', number: 5 });
    serverNext = 9;
    expect((await nextToken(device)).number).toBe(9);
    records = [record(1, 'add', body({ token: { day, letter: 'A', number: 12 } }))];
    expect((await nextToken(device)).number).toBe(13);
    expect((await nextToken(device, 20)).number).toBe(20);
    // Without internet the order has to be saved here, and cannot be.
    fetched.mockRejectedValue(new TypeError('no connection'));
    await expect(nextToken(device)).rejects.toBe(full);
    online = false;
    await expect(nextToken(device)).rejects.toBe(full);
  } finally {
    fetched.mockRestore();
  }
});

test('every kind that a device saves can be read and passed on', () => {
  const view = (kind: string, content: unknown, docks: Record<string, boolean> = {}) => {
    const found = kinds.find((k) => k.kind === `orders.order.${kind}`);
    if (!found) throw new Error(`No such kind: ${kind}`);
    const parsed = found.body.parse(content);
    return { ...found.view(parsed), needs: found.approval?.(parsed, docks)?.action };
  };
  expect(view('add', body())).toMatchObject({
    title: 'Counter order A-7',
    lines: [{ text: '1× Tea', amountPaise: 5_000 }],
    totalPaise: 5_000,
    needs: undefined,
  });
  const menu = orderLine({ lineId: id(7), itemId: id(8), categoryId: id(9) });
  // A typed price is a manager's to give, but only where there is a menu.
  expect(view('add', body(), { menu: true }).needs).toBe('prices.override');
  expect(view('add', body({ lines: [orderLine(), menu] }), { menu: true }).needs).toBe(
    'prices.override',
  );
  expect(view('add', body({ lines: [menu] }), { menu: true }).needs).toBeUndefined();
  expect(view('cancel', cancelled())).toMatchObject({
    title: 'Order cancelled',
    lines: [
      { text: 'Counter A-7: 1× Tea', amountPaise: 5_000 },
      { text: 'Reason: Entered by mistake' },
    ],
    needs: 'orders.cancel_accepted',
  });
  expect(view('mark_paid', { orderId: id(1), amountPaise: 5_000 })).toMatchObject({
    totalPaise: 5_000,
    needs: 'cash.adjust',
  });
  expect(view('set_stage', { orderId: id(1), stage: 'ready' }).title).toBe('Order: Ready');
});

test('the cook gets what a record means, and calls the order what the server calls it', () => {
  const place = { kind: 'table' as const, placeId: id(50), name: 'T4', sittingId: id(51) };
  for (const at of [null, place]) {
    for (const token of [null, 'A-7']) {
      for (const channel of ['dine_in', 'parcel', 'delivery'] as const) {
        for (const practice of [false, true]) {
          const order = { place: at, token, channel, practice };
          expect(cookLabel(order)).toBe(kitchenLabel(order));
        }
      }
    }
  }
  const news = (kind: string, content: unknown) =>
    forKitchen[`orders.order.${kind}`]?.({ id: id(1), body: content });
  const [line] = body().lines;
  expect(news('add', body())).toMatchObject({ orderId: id(1), label: 'A-7', paid: false });
  expect(news('add', body({ token: null, place }))).toMatchObject({ label: 'T4', paid: true });
  const added = offlineLines.parse({ orderId: id(1), lines: [line], label: 'T4' });
  const cooked = news('add_lines', added);
  expect(cooked).toMatchObject({ orderId: id(1), label: 'T4', lines: [{ name: 'Tea' }] });
  expect(JSON.stringify(cooked)).not.toContain('Paise');
  // Saved by an app from before the label.
  expect(news('add_lines', { orderId: id(1), lines: [line] })).toMatchObject({ label: undefined });
  expect(news('cancel', cancelled({ reason: 'Too slow' }))).toEqual({
    orderId: id(1),
    cancelled: { lineIds: [id(100)], reason: 'Too slow' },
  });
  expect(news('mark_paid', { orderId: id(1), amountPaise: 5_000 })).toMatchObject({ paid: true });
  expect(news('set_stage', { orderId: id(1), stage: 'served' })).toMatchObject({ over: true });
});

test('what is handed over for bills: each party once, oldest first, without what is not to pay', () => {
  const place = { kind: 'table', placeId: id(7), name: 'T-3', sittingId: id(70) } as Order['place'];
  const [one] = withDevice([listed({ place })], here([]));
  const line = one?.lines[0];
  if (!one || !line) throw new Error('missing');
  const gone = { ...line, lineId: id(102), cancelled: { reason: 'Mistake' } } as typeof line;
  const later = { ...one, orderId: id(2), lines: [{ ...line, lineId: id(101) }, gone] };
  const parties = partiesOf([
    { ...one, orderId: id(3), place: null, stage: 'cancelled' },
    { ...one, orderId: id(4), place: null, practice: true },
    { ...one, orderId: id(5), place: null, where: 'held' },
    { ...one, orderId: id(6), place: null, unsent: true },
    later,
    one,
  ]);
  expect(parties).toHaveLength(2);
  expect(parties[0]?.orders).toMatchObject([{ orderId: id(6), unsent: true }]);
  expect(parties[1]?.label).toBe('T-3');
  expect(parties[1]?.orders.map((o) => o.orderId)).toEqual([id(1), id(2)]);
  expect(parties[1]?.orders[1]?.lines).toMatchObject([
    { lineId: id(101), linePaise: 5_000, taxClass: 'gst_5' },
  ]);
});

test('an order at a practice table is practice on the device too', () => {
  const place = { kind: 'table', placeId: id(50), name: 'Practice 1', sittingId: id(51) };
  const shown = (more: object) =>
    withDevice([], here([record(1, 'add', body({ token: null, place, ...more }))]))[0]?.practice;
  expect(shown({ practice: true })).toBe(true);
  expect(shown({})).toBe(false);
  expect(() => body({ practice: true })).toThrow('Only a table is for practice');
});
