import { expect, test } from 'vitest';
import { checkChoices, checkSetup, choose, isChanged, startChoices } from './plan';
import type { ListPrice, Me } from './types';

const boss: Me = {
  userId: '1',
  name: 'B',
  level: 'superadmin',
  mayApprove: false,
  mayChangePrices: false,
  trialDaysMax: 0,
  mayRecordPayments: false,
};
const clerk: Me = { ...boss, level: 'admin', mayApprove: true, trialDaysMax: 14 };
const list: ListPrice[] = [
  { dockId: 'menu', pricePaise: 50_000, floorPaise: 30_000, release: 'live' },
  { dockId: 'qr', pricePaise: 40_000, floorPaise: 20_000, release: 'live' },
  { dockId: 'orders', pricePaise: 60_000, floorPaise: 60_000, release: 'beta' },
];

test('a request opens with what was asked for, at the set prices, and with what that needs', () => {
  const known = { lines: [], list, asked: ['qr', 'orders', 'kitchen'] };
  const chosen = (me: Me) =>
    Object.entries(startChoices(me, known))
      .filter(([, c]) => c.chosen)
      .map(([id]) => id);
  expect(chosen(clerk)).toEqual(['menu', 'qr']);
  expect(chosen(boss)).toEqual(['menu', 'orders', 'qr']);
  expect(checkChoices(clerk, startChoices(clerk, known), known)).toMatchObject({
    lines: [
      { dockId: 'menu', kind: 'paid', pricePaise: 50_000 },
      { dockId: 'qr', kind: 'paid', pricePaise: 40_000 },
    ],
    errors: {},
    nowPaise: 90_000,
  });
});

test('without a starting price it is typed in, and free is chosen on purpose', () => {
  const none = { pricePaise: null, floorPaise: null, release: 'live' as const };
  const bare = { lines: [], list: [{ dockId: 'menu', ...none }], asked: ['menu'] };
  const start = startChoices(boss, bare);
  const menu = start['menu'];
  if (menu === undefined) throw new Error('No Menu');
  expect(menu).toMatchObject({ chosen: true, price: '' });
  expect(checkChoices(boss, start, bare)).toMatchObject({ lines: [], missing: ['menu'] });
  const typed = (me: Me, price: string) =>
    checkChoices(me, { ...start, menu: { ...menu, price } }, bare);
  expect(typed(boss, '0').errors['menu']).toBe('Choose Free to give it for nothing');
  expect(typed(boss, '350')).toMatchObject({ errors: {}, missing: [], nowPaise: 35_000 });
  for (const price of ['', '350']) {
    expect(typed(clerk, price).errors['menu']).toBe('Only a superadmin sets this price');
  }
  // What a restaurant has already stays as it is.
  const had = { ...bare, lines: [{ dockId: 'menu', kind: 'paid' as const, pricePaise: 0 }] };
  expect(checkChoices(boss, startChoices(boss, had), had)).toMatchObject({ errors: {} });
});

test('QR ordering and Menu go together', () => {
  const known = { lines: [], list, asked: ['qr'] };
  const both = startChoices(clerk, known);
  expect(choose(both, 'menu', false)['qr']?.chosen).toBe(false);
  expect(choose(both, 'qr', false)['menu']?.chosen).toBe(true);
});

test('prices and trials outside the limits are named', () => {
  const known = { lines: [], list, asked: ['menu'] };
  const start = startChoices(clerk, known);
  const check = (me: Me, change: object) => {
    const menu = start['menu'];
    if (menu === undefined) throw new Error('No Menu');
    return checkChoices(me, { ...start, menu: { ...menu, ...change } }, known).errors['menu'];
  };
  expect(check(clerk, { price: '299' })).toBe('Not below ₹300');
  expect(check(boss, { price: '299' })).toBeUndefined();
  expect(check(boss, { price: 'x' })).toBe('Enter a price in rupees');
  expect(check(boss, { price: '-5' })).toBe('Enter a price in rupees');
  expect(check(clerk, { kind: 'trial', days: '15' })).toBe('Enter 1 to 14 days');
  expect(check(clerk, { kind: 'trial', days: '14' })).toBeUndefined();
});

test('a running trial is kept, and saving without a change is noticed', () => {
  const lines = [{ dockId: 'menu', kind: 'trial' as const, pricePaise: 50_000 }];
  const known = { lines, list, asked: [] };
  const checked = checkChoices(clerk, startChoices(clerk, known), known);
  expect(checked).toMatchObject({ errors: {}, nowPaise: 0, afterTrialsPaise: 50_000 });
  expect(isChanged(lines, checked.lines)).toBe(false);
  expect(isChanged(lines, [{ dockId: 'menu', kind: 'trial', pricePaise: 50_000, days: 3 }])).toBe(
    true,
  );
  expect(isChanged(lines, [])).toBe(true);
});

test('the setup cost keeps the same limits as the server', () => {
  const none = { pricePaise: 0, paidPaise: 0 };
  const listed = { pricePaise: 500_000, floorPaise: 200_000 };
  const error = (...of: Parameters<typeof checkSetup>) => checkSetup(...of).error;
  expect(checkSetup(boss, '1', none, null)).toEqual({ pricePaise: 100 });
  expect(error(boss, 'five', none, listed)).toBe('Enter a price in rupees');
  expect(error(clerk, '1999', none, listed)).toBe('Not below ₹2000');
  expect(error(clerk, '2000', none, listed)).toBeUndefined();
  expect(error(clerk, '100', none, null)).toBe('Only a superadmin sets this price');
  expect(error(clerk, '0', none, null)).toBeUndefined();
  // Once paid it is never raised, and never less than what was paid.
  const paid = { pricePaise: 500_000, paidPaise: 300_000 };
  expect(error(boss, '5001', paid, listed)).toBe('Paid already, so not higher');
  expect(error(boss, '2999', paid, listed)).toBe('₹3000 is paid already');
  expect(error(boss, '3000', paid, listed)).toBeUndefined();
});
