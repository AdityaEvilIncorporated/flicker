import { expect, test } from 'vitest';
import { barPlace, follow, wayBack, type Trail } from './way-back';

const walk = (...hashes: string[]) =>
  hashes.reduce<Trail | undefined>((trail, hash) => follow(trail, hash), undefined) as Trail;

const TABLE = '#/d/tables/floor/table/1';
const AT_TABLE = ['#/', '#/d/tables/floor', TABLE];
const PAD = '#/d/orders/pad/table/1~2';
const SENT = '#/d/orders/pad/sent/3';
const ORDER = '#/d/orders/open/3';
const BILL = '#/d/billing/list/4';

test.each([
  ['Home has no arrow', ['#/d/menu/items', ''], undefined, undefined],
  ['a screen opened from Home', ['', '#/d/tables/plan'], '#/d/tables/floor', '#/'],
  ['a screen opened from Set up', ['#/setup', '#/d/tables/plan'], '#/d/tables/floor', '#/setup'],
  ['practice, opened from Set up', ['#/setup', '#/d/orders/pad/practice'], undefined, '#/setup'],
  ['staff, opened from Set up', ['#/setup', '#/settings/staff'], '#/settings', '#/setup'],
  ['a page of Settings', ['#/settings', '#/settings/staff'], '#/settings', '#/settings'],
  ['the plan, opened from Home', ['#/', '#/settings/plan'], '#/settings', '#/'],
  ['Set up, opened from Settings', ['#/settings', '#/setup'], undefined, '#/settings'],
  ['a page inside a screen', ['#/', '#/d/menu/items', '#/d/menu/items/i/1'], '#/x', '#/x'],
  [
    'one that says nothing',
    ['#/', '#/d/menu/items', '#/d/menu/items/i/1'],
    undefined,
    '#/d/menu/items',
  ],
  [
    'back out of it',
    ['#/setup', '#/d/menu/items', '#/d/menu/items/i/1', '#/d/menu/items'],
    undefined,
    '#/setup',
  ],
  [
    'one screen from another',
    ['#/', '#/d/tables/floor', '#/d/tables/plan'],
    '#/d/tables/floor',
    '#/d/tables/floor',
  ],
  [
    'a list from another list',
    ['#/', '#/d/orders/open', '#/d/orders/tokens'],
    undefined,
    '#/d/orders/open',
  ],
  [
    'a page of a list that an order led to',
    [...AT_TABLE, ORDER, '#/d/billing/bills', '#/d/billing/bills/4'],
    '#/d/billing/bills',
    '#/d/billing/bills',
  ],
  [
    'that list again',
    [...AT_TABLE, ORDER, '#/d/billing/bills', '#/d/billing/bills/4', '#/d/billing/bills'],
    undefined,
    ORDER,
  ],
  [
    'one with a list of its own above',
    ['#/', '#/d/tables/waitlist', '#/d/tables/bookings'],
    '#/d/tables/floor',
    '#/d/tables/waitlist',
  ],
  [
    'a screen of another feature',
    ['#/settings', '#/d/qr/settings', '#/d/menu/public'],
    undefined,
    '#/d/qr/settings',
  ],
  [
    'the QR reader, from the orders',
    ['#/', '#/d/qr/orders', '#/records/scan'],
    '#/records',
    '#/d/qr/orders',
  ],
  ['the QR reader, from its list', ['#/', '#/records', '#/records/scan'], '#/records', '#/records'],
  ['an order taken at a table', [...AT_TABLE, PAD], '#/', TABLE],
  ['the cart of it', [...AT_TABLE, PAD, `${PAD}/cart`], PAD, PAD],
  ['after it was sent', [...AT_TABLE, PAD, `${PAD}/cart`, SENT], undefined, TABLE],
  ['the order itself', [...AT_TABLE, PAD, SENT, ORDER], '#/d/orders/open', TABLE],
  ['a page inside the order', [...AT_TABLE, ORDER, `${ORDER}/cancel/all`], ORDER, ORDER],
  ['back at the table', [...AT_TABLE, PAD, SENT, TABLE], '#/d/tables/floor', '#/d/tables/floor'],
  ['the list of orders, from the bar', [...AT_TABLE, ORDER, '#/d/orders/open'], undefined, '#/'],
  ['its bill', [...AT_TABLE, ORDER, BILL], '#/d/billing/list', ORDER],
  ['the order again, from its bill', [...AT_TABLE, ORDER, BILL, ORDER], '#/d/orders/open', TABLE],
  ['an address typed in', ['#/d/tables/plan'], '#/d/tables/floor', '#/d/tables/floor'],
  ['one that says nothing', ['#/d/tables/floor'], undefined, '#/'],
])('%s', (_, hashes, says, leads) => {
  expect(wayBack(walk(...hashes), { back: says })).toBe(leads);
});

test('from the bar a screen starts anew', () => {
  const plan = walk('#/setup', '#/d/tables/plan');
  expect(wayBack(follow(plan, '#/d/tables/floor', true), undefined)).toBe('#/setup');
  const open = walk('#/', '#/d/orders/open');
  const tokens = follow(open, '#/d/orders/tokens', true);
  expect(wayBack(tokens, undefined)).toBe('#/');
  expect(barPlace(tokens)).toBe('#/d/orders/tokens');
  // Also when another page had opened the same list before.
  const again = follow(walk('#/', ORDER, '#/d/billing/bills'), '#/d/billing/bills/4');
  expect(wayBack(follow(again, '#/d/billing/bills', true), undefined)).toBe('#/');
  const list = follow(again, '#/d/billing/bills');
  expect(wayBack(list, undefined)).toBe(ORDER);
  expect(wayBack(follow(list, '#/d/orders/pad', true), undefined)).toBe('#/');
});

test('pressing the arrow again and again always ends at Home', () => {
  const all = [
    ...['', '#/setup', '#/settings', '#/settings/staff', '#/records', '#/records/scan'],
    ...['#/d/tables/floor', TABLE, '#/d/tables/waitlist', '#/d/qr/calls', '#/d/qr/orders/3'],
    ...['#/d/qr/orders', PAD, SENT, ORDER, '#/d/orders/open', BILL, '#/d/billing/list'],
  ];
  // The same walks every time.
  let seed = 7;
  const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  for (let i = 0; i < 5_000; i++) {
    let trail: Trail | undefined;
    for (let step = 0; step < 12; step++) {
      trail = follow(trail, all[next(all.length)] ?? '', next(4) === 0);
    }
    let left = 30;
    for (let to = wayBack(trail as Trail, undefined); to !== undefined;) {
      if (typeof to !== 'string' || left-- === 0) throw new Error(`Goes round at ${String(to)}`);
      trail = follow(trail, to);
      to = wayBack(trail, undefined);
    }
    expect(trail?.place).toBe('#/');
  }
});
