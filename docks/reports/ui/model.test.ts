import { expect, test } from 'vitest';
import {
  busiest,
  readPeriod,
  rupees,
  soldText,
  sortItems,
  shortSpanText,
  spanProblem,
  spanText,
  toBars,
  toHours,
} from './model';

const NOW = '2027-01-03';
const days = (period: string, now = NOW) => {
  const { fromDay, toDay } = readPeriod(period, now);
  return [fromDay, toDay];
};

test('the address says which days', () => {
  expect(days('today')).toEqual([NOW, NOW]);
  expect(days('yesterday', '2027-01-01')).toEqual(['2026-12-31', '2026-12-31']);
  expect(days('7-days')).toEqual(['2026-12-28', NOW]);
  expect(days('month')).toEqual(['2027-01-01', NOW]);
  expect(days('last-month')).toEqual(['2026-12-01', '2026-12-31']);
  expect(days('last-month', '2028-03-31')).toEqual(['2028-02-01', '2028-02-29']);
  expect(days('2026-04-01_2027-03-31')).toEqual(['2026-04-01', '2027-03-31']);
  for (const wrong of ['', 'x', '2026-02-30_2026-03-01', '2026-03-02_2026-03-01']) {
    expect(readPeriod(wrong, NOW)).toEqual({ preset: 'today', fromDay: NOW, toDay: NOW });
  }
  expect(spanProblem({ fromDay: '2026-01-01', toDay: '2027-01-02' })).toBeDefined();
  expect(spanProblem({ fromDay: '', toDay: NOW })).toBe('Choose both days');
});

test('days are said once', () => {
  const said = (fromDay: string, toDay: string) => spanText({ fromDay, toDay });
  expect(said(NOW, NOW)).toBe('3 January 2027');
  expect(said('2027-01-01', NOW)).toBe('1 to 3 January 2027');
  expect(said('2026-11-30', '2026-12-02')).toBe('30 November to 2 December 2026');
  expect(said('2026-12-28', NOW)).toBe('28 December 2026 to 3 January 2027');
  expect(shortSpanText({ fromDay: '2026-05-28', toDay: NOW })).toBe('28 May 2026 to 3 Jan 2027');
});

test('a day without sales has a bar too, and months take over from days', () => {
  const sales = [
    { day: '2027-01-01', paise: 500 },
    { day: '2027-01-03', paise: 700 },
  ];
  const week = toBars({ fromDay: '2027-01-01', toDay: '2027-01-31' }, sales, NOW);
  expect(week.bars.map((b) => b.value)).toEqual([500, 0, 700]);
  const year = toBars({ fromDay: '2026-12-01', toDay: '2027-01-31' }, sales, '2027-01-31');
  expect(year.by).toBe('month');
  expect(year.bars.map((b) => [b.label, b.value])).toEqual([
    ['Dec 2026', 0],
    ['Jan 2027', 1_200],
  ]);
});

test('hours follow the evening past midnight', () => {
  const hours = [
    { weekday: 5, hour: 22, count: 4 },
    { weekday: 6, hour: 0, count: 2 },
    { weekday: 6, hour: 22, count: 3 },
  ];
  const all = toHours(hours, 0);
  expect(all.map((b) => [b.label, b.value])).toEqual([
    ['10 pm', 7],
    ['11 pm', 0],
    ['12 am', 2],
  ]);
  expect(busiest(all)).toBe('10 pm to 11 pm');
  expect(toHours(hours, 5)).toHaveLength(1);
  expect(toHours(hours, 1)).toEqual([]);
  expect(busiest(toHours([...hours, { weekday: 6, hour: 0, count: 5 }], 0))).toBeUndefined();
});

test('items by number or value. Weights are not compared with plates', () => {
  const item = (name: string, unit: 'piece' | 'gram', quantity: number, amountPaise: number) => ({
    ...{ name, variantName: null, unit, quantity, amountPaise },
  });
  const all = [item('Sweet', 'gram', 1_250, 900), item('Tea', 'piece', 1_200, 100)];
  expect(sortItems(all, 'sold').map((i) => i.name)).toEqual(['Tea', 'Sweet']);
  expect(sortItems(all, 'value').map((i) => i.name)).toEqual(['Sweet', 'Tea']);
  expect(sortItems(all, 'sold').map(soldText)).toEqual(['1,200', '1.25 kg']);
  expect(rupees(-5_000)).toMatch(/^−₹50/);
});
