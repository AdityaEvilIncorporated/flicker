import { expect, it } from 'vitest';
import { findTables } from './find-table';

const floor = ['T10', 'T1', 'T01', 'Patio 1', 'Window'].map((name) => ({ name }));
const names = (text: string) => findTables(floor, text).map((t) => t.name);

it('opens the table whose number was typed before those that only contain it', () => {
  expect(names('1')).toEqual(['T1', 'T01', 'Patio 1', 'T10']);
  expect(names('10')).toEqual(['T10']);
});
it('puts the exact name first, whatever the capitals and spaces', () => {
  expect(names('t1')).toEqual(['T1', 'T10']);
  expect(names('patio1')).toEqual(['Patio 1']);
});
it('finds nothing for nothing', () => {
  expect(names(' ')).toEqual([]);
  expect(names('9')).toEqual([]);
});
it('leaves practice tables for last', () => {
  const both = [{ name: 'Practice 1', practice: true }, { name: 'T1' }];
  expect(findTables(both, '1').map((t) => t.name)).toEqual(['T1', 'Practice 1']);
});
