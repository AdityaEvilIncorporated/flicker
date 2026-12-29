import { checkRows, guessMapping, rowsFromTable } from '@flicker/menu-import/rows';
import { describe, expect, test } from 'vitest';
import { toImportRows } from '../ui/staff/upload-rows';

const table = [
  ['Category', 'Item', 'Price', 'Veg / non-veg', 'GST %'],
  ['Dosa', 'Plain', '60', 'veg', '5'],
  ['Dosa', 'Masala', '80', '', ''],
  ['Dosa', 'Chicken', '', 'non-veg', '5'],
  ['Sweets', 'Katli', '200', 'egg', ''],
].map((cells, i) => ({ line: i + 1, cells }));

const rows = checkRows(rowsFromTable(table, guessMapping(table[0]?.cells ?? [])), {
  date: '2026-12-29',
});

describe('a file becomes rows for the server', () => {
  test('a row with a mistake is not sent', () => {
    expect(toImportRows(rows).map((r) => r.item)).toEqual(['Plain', 'Masala', 'Katli']);
  });

  test('an empty GST or diet cell is sent empty, whatever the check guessed', () => {
    const masala = toImportRows(rows)[1];
    expect(masala).toMatchObject({ gstPercent: null, diet: null, pricePaise: 8000 });
  });

  test('a rate the person chose goes on that line only', () => {
    const sent = toImportRows(rows, new Map([[5, 18]]));
    expect(sent.map((r) => r.gstPercent)).toEqual([5, null, 18]);
  });
});
