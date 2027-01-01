import { expect, test } from 'vitest';
import { readItems, withEnded, type Runs } from './model';
import { guessColumns, readRows, readSum, readTyped } from './payout-file';

const cells = (text: string) =>
  text.split('\n').map((line, n) => ({ line: n + 1, cells: line.split(';') }));

test('a file is read by its headings, and what is no order is told', () => {
  const rows = cells(
    [
      'Payout report;;;',
      'S No;Order ID;Order Value (INR);Commission;Net Payout',
      '1;#12ab7;₹1,280.50;300;980.5',
      '2;99;200;50;-10',
      '3;12AB7;5;1;4',
      ';;;;',
      'Total;;1480;;970',
    ].join('\n'),
  );
  const columns = guessColumns(rows);
  expect(columns).toEqual({ head: 1, number: 1, value: 2, paid: 4 });
  if (!columns) return;
  expect(readRows(rows, columns)).toEqual({
    lines: [
      { number: '12AB7', valuePaise: 128_050, paidPaise: 98_050 },
      { number: '99', valuePaise: 20_000, paidPaise: -1_000 },
    ],
    ...{ unread: [7], twice: [5] },
  });
  expect(guessColumns(cells('Dish;Price\nDosa;140'))).toBeUndefined();
});

test('typed lines are a number and a sum', () => {
  expect(readTyped('12ab7 280\n\n# 99  1,200.50\nnothing\n99 5')).toEqual({
    lines: [
      { number: '12AB7', valuePaise: 28_000, paidPaise: null },
      { number: '99', valuePaise: 120_050, paidPaise: null },
    ],
    ...{ unread: [4], twice: [5] },
  });
  expect([readSum('(20)'), readSum('Rs. 5'), readSum('5 pcs')]).toEqual([-2_000, 500, undefined]);
});

test('items are typed one on each line', () => {
  expect(readItems('2 Masala Dosa\n\n3x Vada\nFilter coffee\n7up')).toEqual([
    { name: 'Masala Dosa', count: 2 },
    { name: 'Vada', count: 3 },
    { name: 'Filter coffee', count: 1 },
    { name: '7up', count: 1 },
  ]);
});

test('a run that ended on this device takes its address along', () => {
  const run = {
    ...{ id: 'a', app: null, appNumber: null, orderLabel: 'A-1', collectPaise: 500 },
    ...{ address: '4 Test Lane', name: 'Meera', phone: '+919000012345', lines: [] },
  };
  const data: Runs = { runs: [run], ended: [], heldPaise: 100 };
  const body = { step: 'delivered', deliveryId: 'a', cashPaise: 500 };
  const record = { kind: 'delivery.end', state: 'waiting', body, madeAt: '2026-12-28T06:30:00Z' };
  const after = withEnded(data, [record] as unknown as Parameters<typeof withEnded>[1]);
  expect(after).toMatchObject({ runs: [], heldPaise: 600, ended: [{ id: 'a', cashPaise: 500 }] });
  expect(JSON.stringify(after)).not.toContain('Lane');
});
