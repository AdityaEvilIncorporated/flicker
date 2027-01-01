import { expect, test } from 'vitest';
import { problemsOf, readStockFile, readUnit } from './file';

const cells = (text: string) =>
  text.split('\n').map((line, n) => ({ line: n + 1, cells: line.split(',') }));
const read = (text: string) => {
  let n = 0;
  return readStockFile(cells(text), () => `row ${(n += 1)}`);
};

test('a list is read by its headings, wherever they are', () => {
  const rows = read(
    'My cafe\nS No,Item Name,UOM,Stock (today),Reorder Level\n1,Rice,KGS,25,10\n2,,,,',
  );
  expect(rows).toEqual([
    { id: 'row 1', line: 3, name: 'Rice', unit: 'kg', amount: '25', low: '10' },
  ]);
  expect(read('Dosa,140\nIdli,60')).toBeUndefined();
  expect(read('Item,Price\nDosa,140')).toBeUndefined();
});

test('the unit may stand beside the amount', () => {
  expect(read('Item,Qty\nMilk,12 Ltr\nEggs,30 nos.\nSalt,some')).toMatchObject([
    { name: 'Milk', unit: 'l', amount: '12' },
    { name: 'Eggs', unit: 'piece', amount: '30' },
    { name: 'Salt', unit: undefined, amount: 'some' },
  ]);
  expect(readUnit('bag')).toBeUndefined();
});

test('each row says what is wrong with it', () => {
  const rows =
    read(
      'Item,Unit,Stock,Low\nRice,kg,1,1\nrice ,kg,1,1\nGhee,,1,1\nOil,l,twelve,1\nDal,kg,,x\nTea,g,,',
    ) ?? [];
  const problems = problemsOf(rows, new Set(['tea']));
  expect(rows.map((one) => problems.get(one.id))).toEqual([
    ...[undefined, 'twice', 'no_unit', 'amount', 'low', 'there'],
  ]);
});
