import { expect, test } from 'vitest';
import * as contracts from './index';
import {
  chosenItem,
  DOCK_IDS,
  kitchenCalls,
  menuCalls,
  menuItem,
  orderLine,
  ordersCalls,
  pricedLine,
  qrCalls,
  tablesCalls,
  taxClass,
  toTicketLine,
  type DockCallSet,
} from './index';
import { fakeMenu, sample, sampleMenu } from './testing';

const uuid = () => crypto.randomUUID();
const calls: Record<(typeof DOCK_IDS)[number], DockCallSet> = {
  menu: menuCalls,
  orders: ordersCalls,
  tables: tablesCalls,
  kitchen: kitchenCalls,
  qr: qrCalls,
};
const everyCall = DOCK_IDS.flatMap((dock) =>
  Object.entries(calls[dock]).map(([name, call]) => ({ name: `${dock}.${name}`, call })),
);

const chosen = (more: object = {}) => ({
  lineId: uuid(),
  itemId: sample.dosa,
  variantId: null,
  choices: [],
  amount: { unit: 'piece', count: 2 },
  note: null,
  ...more,
});
const line = (more: object = {}) => ({
  lineId: uuid(),
  itemId: sample.dosa,
  categoryId: uuid(),
  name: 'Masala Dosa',
  variantName: null,
  choices: [{ name: 'Cheese', count: 1, unitPaise: 3_000 }],
  parts: [],
  amount: { unit: 'piece', count: 2 },
  unitPaise: 15_000,
  linePaise: 30_000,
  taxClass: 'gst_5',
  note: null,
  ...more,
});
const ordered = (more: object = {}) => line({ course: null, hold: false, ...more });

test('the five dock ids are fixed', () => {
  expect(DOCK_IDS).toEqual(['menu', 'orders', 'tables', 'kitchen', 'qr']);
});

test.each(everyCall)('$name can be refused, and says so plainly', ({ call }) => {
  const refused = (reason: string) =>
    call.answer.safeParse({ ok: false, refusal: { reason } }).success;
  expect(refused('not_available')).toBe(true);
  expect(refused('not_allowed')).toBe(true);
  expect(refused('id_used')).toBe(call.changes);
  expect(refused('something_else')).toBe(false);
  expect(call.answer.safeParse({ ok: true }).success).toBe(false);
});

test.each(everyCall.filter(({ call }) => call.changes))(
  '$name needs a change id made by the caller',
  ({ call }) => {
    const missing = call.input.safeParse({});
    expect(missing.error?.issues.map((i) => i.path[0])).toContain('changeId');
  },
);

test.each(everyCall)('$name never takes a restaurant from the caller', ({ call }) => {
  const sent = call.input.safeParse({ tenantId: uuid() });
  expect(sent.error?.issues.some((i) => i.code === 'unrecognized_keys')).toBe(true);
});

test('who may call what', () => {
  const mayNotCall = (caller: 'staff' | 'diner' | 'event') =>
    everyCall.filter(({ call }) => !call.callers.includes(caller)).map(({ name }) => name);
  // What a guest's phone shows is about the visit that asks.
  expect(mayNotCall('staff')).toEqual(['qr.readTable']);
  // A diner's phone never leads to these, and an event has nobody to be responsible for them.
  expect(mayNotCall('diner')).toEqual([
    'menu.markSoldOut',
    'menu.readOutletMenu',
    'menu.setOutletPrice',
    'menu.setLeftOut',
    'menu.readOwnPrices',
    'menu.pushPrice',
    'orders.cancelLine',
    'orders.markPaid',
    'orders.undoPaid',
    'orders.isTakingOrders',
    'orders.sumOrderDays',
    'orders.sumOrderItems',
    'orders.sumOrderHours',
    'orders.listCancelledItems',
    'tables.listTables',
    'tables.openSitting',
    'tables.openPractice',
    'kitchen.cancelLines',
    'kitchen.renameOrders',
    'kitchen.holdCourse',
    'kitchen.releaseCourse',
    'qr.readQuestions',
    'qr.askGuests',
    'qr.listOpen',
    'qr.listConfirmedAtTable',
  ]);
  expect(mayNotCall('event')).toEqual([
    'menu.markSoldOut',
    'menu.readOutletMenu',
    'menu.setOutletPrice',
    'menu.setLeftOut',
    'menu.readOwnPrices',
    'menu.pushPrice',
    'orders.cancelLine',
    'orders.listSittingOrders',
    'orders.isTakingOrders',
    'tables.openPractice',
    'kitchen.holdCourse',
    'kitchen.releaseCourse',
    'qr.readQuestions',
    'qr.askGuests',
    'qr.readTable',
  ]);
});

test('when a dock is off, only lookups of existing records answer', () => {
  const answers = everyCall.filter(({ call }) => call.whenOff === 'answers');
  expect(answers.map(({ name }) => name)).toEqual([
    'orders.listOpenOrders',
    'orders.listSittingOrders',
    'orders.readOrder',
    'orders.sumOrderDays',
    'orders.sumOrderItems',
    'orders.sumOrderHours',
    'orders.listCancelledItems',
    'tables.readSitting',
    'kitchen.readItemStates',
    'qr.readQuestions',
    'qr.listOpen',
    'qr.readTable',
    'qr.listPhones',
    'qr.listConfirmedAtTable',
  ]);
});

test('event names start with the dock that sends them and are all different', () => {
  const events = DOCK_IDS.flatMap((dock) => {
    const names: readonly string[] = contracts[`${dock}Events`];
    for (const name of names) expect(name).toMatch(new RegExp(`^${dock}\\.[a-z_]+\\.[a-z_]+$`));
    return names;
  });
  expect(new Set(events).size).toBe(events.length);
});

test('a chosen item cannot carry a price or a name', () => {
  expect(chosenItem.safeParse(chosen()).success).toBe(true);
  for (const extra of [{ unitPaise: 1 }, { linePaise: 1 }, { price: 1 }, { name: 'Free dosa' }]) {
    expect(chosenItem.safeParse(chosen(extra)).success).toBe(false);
  }
  const choices = [{ choiceId: sample.cheese, count: 1, unitPaise: 0 }];
  expect(chosenItem.safeParse(chosen({ choices })).success).toBe(false);
});

test('prices are whole paise and match the amount', () => {
  expect(pricedLine.safeParse(line()).success).toBe(true);
  expect(pricedLine.safeParse(line({ linePaise: 29_999 })).success).toBe(false);
  expect(pricedLine.safeParse(line({ unitPaise: 15_000.5, linePaise: 30_001 })).success).toBe(
    false,
  );
  expect(pricedLine.safeParse(line({ unitPaise: -1, linePaise: -2 })).success).toBe(false);
  // Choices cannot cost more than the unit price they are part of.
  expect(pricedLine.safeParse(line({ unitPaise: 2_000, linePaise: 4_000 })).success).toBe(false);
});

test('by weight, a price is rounded once to the nearest paisa', () => {
  const weighed = (grams: number, linePaise: number) =>
    pricedLine.safeParse(
      line({ choices: [], amount: { unit: 'gram', grams }, unitPaise: 90_001, linePaise }),
    ).success;
  expect(weighed(333, 29_970)).toBe(true); // 29970.333
  expect(weighed(333, 29_971)).toBe(false);
  expect(weighed(333, 29_969)).toBe(false);
  expect(weighed(1_000, 90_001)).toBe(true);
});

test('an order line from the menu keeps its tax class; a typed one may have none', () => {
  expect(orderLine.safeParse(ordered()).success).toBe(true);
  expect(orderLine.safeParse(ordered({ taxClass: null })).success).toBe(false);
  expect(orderLine.safeParse(ordered({ categoryId: null })).success).toBe(false);
  const typed = { itemId: null, categoryId: null, taxClass: null };
  expect(orderLine.safeParse(ordered(typed)).success).toBe(true);
});

test('only a line with a course can be held', () => {
  expect(orderLine.safeParse(ordered({ hold: true })).success).toBe(false);
  expect(orderLine.safeParse(ordered({ hold: true, course: 2 })).success).toBe(true);
});

test('tax classes are the codes the bill engine reads', () => {
  for (const code of ['gst_0', 'gst_5', 'gst_18_incl', 'gst_50', 'vat_2000', 'exempt']) {
    expect(taxClass.safeParse(code).success, code).toBe(true);
  }
  for (const code of ['', 'gst_05', 'gst_51', 'gst_5.5', 'vat_0', 'exempt_incl', '5']) {
    expect(taxClass.safeParse(code).success, code).toBe(false);
  }
});

test('the kitchen gets no prices', () => {
  const ticket = toTicketLine(orderLine.parse(ordered()));
  expect(JSON.stringify(ticket)).not.toMatch(/paise|tax/i);
  expect(ticket.choices).toEqual([{ name: 'Cheese', count: 1 }]);
});

test('an item has its own price or variants, and nothing by weight has paid choices', () => {
  const dosa = sampleMenu()[0]?.items[0];
  expect(menuItem.safeParse(dosa).success).toBe(true);
  expect(menuItem.safeParse({ ...dosa, unitPaise: null }).success).toBe(false);
  expect(menuItem.safeParse({ ...dosa, soldBy: 'weight' }).success).toBe(false);
});

test('a line cannot be in one list twice', async () => {
  const item = chosenItem.parse(chosen());
  const { calls: menu } = fakeMenu();
  await expect(
    menu.priceItems({ channel: 'dine_in', items: [item, item], agreed: [] }),
  ).rejects.toThrow('twice');
});
