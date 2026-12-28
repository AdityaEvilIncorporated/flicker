import { describe, expect, it } from 'vitest';
import {
  checkRows,
  cleanPrice,
  compareMenu,
  guessMapping,
  MenuFileError,
  parseList,
  readCells,
  readMenuFile,
  rowsFromTable,
  SAMPLE_SHEET,
  writeSheet,
  type CurrentItem,
  type DraftRow,
} from './index.ts';

const date = '2026-12-28';
let line = 1;
const row = (o: Partial<DraftRow>): DraftRow => ({
  line: ++line,
  category: 'Mains',
  item: 'Dal',
  variant: '',
  price: '200',
  parcel_price: '',
  delivery_price: '',
  price_per_kg: '',
  unit: '',
  veg: '',
  gst_rate: '5',
  addons: '',
  ...o,
});
const check = (rows: DraftRow[]) => checkRows(rows, { date });
const fromFile = (bytes: Buffer) => {
  const table = readMenuFile(bytes);
  return check(rowsFromTable(table, guessMapping(table[0]?.cells ?? [])));
};
const texts = (r: { issues: { level: string; text: string }[] } | undefined) =>
  r?.issues.map((x) => `${x.level}:${x.text}`);

describe('reading sources', () => {
  it('guesses columns from common header names', () => {
    expect(guessMapping(['Item Name', 'Rate', 'Tax %', 'Section'])).toMatchObject({
      category: 3,
      item: 0,
      variant: null,
      price: 1,
      gst_rate: 2,
    });
    expect(
      guessMapping([
        'Dish',
        'Dine-in Price',
        'Parcel Price (Rs)',
        'Delivery Rate',
        'Price/kg',
        'Veg/Non-Veg',
      ]),
    ).toMatchObject({
      item: 0,
      price: 1,
      parcel_price: 2,
      delivery_price: 3,
      price_per_kg: 4,
      veg: 5,
    });
    expect(guessMapping(['Foo', 'Bar']).item).toBeNull();
  });

  it('does not guess a price column when it could be wrong', () => {
    expect(guessMapping(['Item', 'Half Price', 'Full Price']).price).toBeNull();
    expect(guessMapping(['Item', 'Cost Price']).price).toBeNull();
    expect(guessMapping(['Item Code', 'Item', 'GST Amount']).price).toBeNull();
    expect(guessMapping(['Item', 'Packing Charge', 'Delivery Charge'])).toMatchObject({
      price: null,
      parcel_price: null,
      delivery_price: null,
    });
  });

  it('reads tab-separated cells pasted from a spreadsheet, keeping row numbers', () => {
    const table = readCells(
      'Item Name\tRate\tCategory\nPaneer Tikka\t₹1,250\tStarters\n\t\t\nMasala Chai\t30\tBeverages\n',
    );
    const rows = rowsFromTable(table, guessMapping(table[0]?.cells ?? []));
    expect(rows.map((r) => [r.line, r.category, r.item, r.price])).toEqual([
      [2, 'Starters', 'Paneer Tikka', '₹1,250'],
      [4, 'Beverages', 'Masala Chai', '30'],
    ]);
    expect(cleanPrice('₹1,250')).toBe('1250');
    expect(cleanPrice('1,25,000')).toBe('125000');
    expect(cleanPrice('Rs. 250/-')).toBe('250');
    expect(cleanPrice('1,5')).toBe('1,5');
  });

  it('reads a food-app style list: headings, prices, Half/Full variants', () => {
    const rows = parseList(`Starters
Paneer Butter Masala ₹280
• Hara Bhara Kabab - Rs 210
Dal Makhani (Half ₹150 / Full ₹260)

Beverages:
Lassi (Sweet/Salted) 60/55
Fresh Lime Soda 80.50
Chef's special of the day 2`);
    expect(rows.map((r) => [r.category, r.item, r.variant, r.price])).toEqual([
      ['Starters', 'Paneer Butter Masala', '', '280'],
      ['Starters', 'Hara Bhara Kabab', '', '210'],
      ['Starters', 'Dal Makhani', 'Half', '150'],
      ['Starters', 'Dal Makhani', 'Full', '260'],
      ['Beverages', 'Lassi', 'Sweet', '60'],
      ['Beverages', 'Lassi', 'Salted', '55'],
      ['Beverages', 'Fresh Lime Soda', '', '80.50'],
      ['Beverages', "Chef's special of the day", '', '2'],
    ]);
    expect(parseList('Masala Dosa ₹120')[0]?.category).toBe('Menu');
    expect(
      parseList('Combo 2 Meals\nThali ₹250\nPapad').map((r) => [r.category, r.item, r.price]),
    ).toEqual([
      ['Combo 2 Meals', 'Thali', '250'],
      ['Combo 2 Meals', 'Papad', ''],
    ]);
  });

  it('takes neither of two columns that could be the price', () => {
    for (const header of [
      ['Item', 'Price', 'Price'],
      ['Item', 'MRP', 'Selling Price'],
      ['Item', 'Amount', 'Rate'],
    ]) {
      expect(guessMapping(header).price).toBeNull();
    }
    expect(guessMapping(['Item', 'Price per 100g']).price).toBeNull();
    expect(guessMapping(['Item', 'Rs']).price).toBe(1);
  });

  it('refuses a row with more cells than the header', () => {
    const [bad] = fromFile(Buffer.from('Category,Item,Price\nMains,Dal,1,250\n'));
    expect(bad?.entry).toBeNull();
    expect(bad?.issues[0]?.text).toContain('more cells than the header');
  });

  it('sees a split price even when a blank cell hides it', () => {
    const [bad] = fromFile(Buffer.from('Category,Item,Price,Parcel price\nM,Dal,1,250,\n'));
    expect(bad?.entry).toBeNull();
    const [padded] = fromFile(Buffer.from('Category,Item,Price,\nM,Dal,1,250\n'));
    expect(padded?.entry).toBeNull();
    const [fine] = fromFile(Buffer.from('Category,Item,Price,Parcel price\nM,Dal,250,\n'));
    expect(fine?.entry?.pricePaise).toBe(25000);
  });

  it('does not take a price by weight as the price of one piece', () => {
    expect(guessMapping(['Item', 'Rate per kilo'])).toMatchObject({ price: null, price_per_kg: 1 });
    expect(guessMapping(['Item', 'Price per half kg']).price).toBeNull();
    expect(guessMapping(['Item', 'Price per plate']).price).toBe(1);
  });

  it('never takes the last of two prices on a typed line', () => {
    const lines = [
      'Dal ₹150 ₹260',
      'Dal Half ₹150 Full ₹260',
      'Dal ₹150 (half) ₹260',
      'Dal Rs 150 Rs 260',
      'Dal 150/- 260/-',
      'Dal 150 × 2',
    ];
    for (const text of lines) {
      expect(parseList(text).map((r) => [r.item, r.price])).toEqual([[text, '']]);
    }
    expect(check(parseList('Dal Half 150 Full 260'))[0]?.issues[0]?.level).toBe('warn');
  });

  it('leaves the price empty when a typed line could mean two things', () => {
    const lines = [
      'Tea 10-20',
      'Paneer 250/300',
      'Dal 1,50',
      'Dal 12.345',
      'Combo 1+1',
      'Tea ₹10 - ₹20',
      'Tea 10 to 20',
      'Paneer 150 260',
    ];
    for (const text of lines) {
      expect(parseList(text).map((r) => [r.item, r.price])).toEqual([[text, '']]);
    }
    expect(parseList('Burgers 120\nThali ₹1,250').map((r) => [r.item, r.price])).toEqual([
      ['Burgers', '120'],
      ['Thali', '1250'],
    ]);
    expect(texts(check(parseList('Dal ₹200\nChicken 65'))[1])).toEqual([
      'warn:Check that 65 is the right price. The line has another number or no ₹.',
    ]);
    expect(() => parseList('Dal ₹20\n'.repeat(1001))).toThrow('too many rows');
  });

  it('refuses a date cell, and a veg cell that names something built in', () => {
    const rows = check([row({ item: '(a date)' }), row({ item: 'B', veg: 'constructor' })]);
    expect(rows.map((r) => r.entry)).toEqual([null, null]);
  });

  it('says an empty file is empty, whichever kind it is', () => {
    expect(() => readMenuFile(writeSheet('M', []))).toThrow('The file is empty');
  });

  it('reads CSV files, also UTF-16, and refuses what it cannot read', () => {
    const text = 'Category,Item,Price\nMains,Dal,₹200\n';
    for (const bytes of [Buffer.from(text), Buffer.from(`\uFEFF${text}`, 'utf16le')]) {
      expect(fromFile(bytes)[0]?.entry?.pricePaise).toBe(20000);
    }
    const refuses = (bytes: Buffer, message: string) => {
      expect(() => readMenuFile(bytes)).toThrow(MenuFileError);
      expect(() => readMenuFile(bytes)).toThrow(message);
    };
    refuses(Buffer.from(''), 'empty');
    refuses(Buffer.alloc(3 * 1024 * 1024, 'a'), 'too large');
    refuses(Buffer.from('a,b\u0000c'), 'not a spreadsheet');
    refuses(Buffer.from([0x61, 0xff, 0x62, 0x63, 0x64]), 'cannot be read');
    refuses(Buffer.from('Item,Price\nDal,=100+20'), 'first in cell B2');
    refuses(Buffer.from('a\n'.repeat(1002)), 'too many rows');
    refuses(Buffer.from(`${'a,'.repeat(101)}a`), 'columns');
    refuses(Buffer.from('a'.repeat(3000)), 'far too much text');
  });

  it('reads the sample file', () => {
    const rows = fromFile(writeSheet('Menu', SAMPLE_SHEET));
    expect(rows.flatMap((r) => r.issues)).toEqual([]);
    expect(rows[0]?.entry).toEqual({
      line: 2,
      category: 'Starters',
      item: 'Paneer Tikka',
      variant: 'Half',
      unit: 'each',
      pricePaise: 18000,
      parcelPricePaise: 19000,
      deliveryPricePaise: 21000,
      veg: 'veg',
      gstPercent: 5,
      addons: [],
    });
    expect(rows[2]?.entry?.addons).toEqual([{ name: 'Extra butter', pricePaise: 1500 }]);
    expect(rows[4]?.entry).toMatchObject({ unit: 'kg', pricePaise: 90000 });
  });

  it('turns a 142-row file with 3 bad rows into 139 good rows and 3 clear problems', () => {
    const cells = [['Category', 'Item', 'Price', 'GST %']];
    for (let i = 1; i <= 142; i++) cells.push(['Mains', `Dish ${i}`, String(100 + i), '5']);
    (cells[10] as string[])[2] = '';
    (cells[50] as string[])[2] = 'ask';
    (cells[90] as string[])[1] = '';
    const rows = fromFile(writeSheet('Menu', cells));
    expect(rows.filter((r) => r.entry)).toHaveLength(139);
    expect(rows.flatMap((r) => r.issues.map((x) => [r.line, x.text]))).toEqual([
      [11, 'Add a price.'],
      [51, 'Price: "ask" is not a price. Use a number like 250 or 250.50.'],
      [91, 'Add the item name.'],
    ]);
  });
});

describe('row checks', () => {
  it('refuses duplicates, zero, huge and missing prices', () => {
    line = 1;
    const rows = check([
      row({ item: 'Dal' }),
      row({ item: 'DAL', price: '210' }),
      row({ item: 'Rice', price: '0' }),
      row({ item: 'Thali', price: '150000' }),
      row({ item: 'Naan', variant: 'Butter', price: '' }),
      row({ item: 'Naan', price: '40' }),
      row({ item: 'Roti', price: '12.345' }),
    ]);
    expect(texts(rows[0])).toEqual(['error:Same as row 3. Remove one or change the name.']);
    expect(texts(rows[1])).toEqual(['error:Same as row 2. Remove one or change the name.']);
    expect(texts(rows[2])).toEqual(['error:Price: The price is 0. Type the real price.']);
    expect(texts(rows[3])).toEqual(['error:Price: The price is above ₹1,00,000. Check it.']);
    expect(texts(rows[4])).toEqual(['error:Add a price for Butter.']);
    expect(texts(rows[5])).toEqual([
      'error:Naan also has rows with a variant. Name this one, like Regular.',
    ]);
    expect(rows[6]?.entry).toBeNull();
  });

  it('flags an old 12% rate without changing it', () => {
    const [old] = check([row({ gst_rate: '12' })]);
    expect(old?.entry?.gstPercent).toBe(12);
    expect(texts(old)).toEqual([
      'warn:The 12% GST rate ended in September 2025. Check this item’s rate.',
    ]);
    expect(checkRows([row({ gst_rate: '12' })], { date: '2025-01-01' })[0]?.issues).toEqual([]);
  });

  it('takes a rate the restaurant typed, and refuses nonsense', () => {
    const rows = check([
      row({ item: 'A', gst_rate: '40%' }),
      row({ item: 'B', gst_rate: '0.05' }),
      row({ item: 'C', gst_rate: '99' }),
    ]);
    expect(rows[0]?.entry?.gstPercent).toBe(40);
    expect(rows[0]?.issues[0]?.level).toBe('warn');
    expect(rows[1]?.entry).toBeNull();
    expect(rows[2]?.entry).toBeNull();
  });

  it('fills a blank rate only from the category or the restaurant’s own rate', () => {
    const rows = check([
      row({ item: 'A', gst_rate: '18' }),
      row({ item: 'B', gst_rate: '' }),
      row({ item: 'C', category: 'Bar', gst_rate: '' }),
    ]);
    expect(rows.map((r) => r.entry?.gstPercent)).toEqual([18, 18, null]);
    expect(checkRows([row({ gst_rate: '' })], { date, defaultGst: 5 })[0]?.entry?.gstPercent).toBe(
      5,
    );
    // An ended rate is never copied onto a blank row.
    expect(
      check([row({ item: 'A', gst_rate: '12' }), row({ item: 'B', gst_rate: '' })])[1]?.entry
        ?.gstPercent,
    ).toBeNull();
  });

  it('warns when a price is 10 times the category usual', () => {
    const rows = check([
      row({ item: 'A' }),
      row({ item: 'B', price: '220' }),
      row({ item: 'C', price: '2400' }),
    ]);
    expect(texts(rows[2])).toEqual([
      'warn:Much higher than other items in Mains (usual ₹220). Check for a typo.',
    ]);
  });

  it('reads veg type, weight and add-ons, and refuses unclear ones', () => {
    const rows = check([
      row({ item: 'A', veg: 'Non Veg' }),
      row({ item: 'B', unit: 'per kg' }),
      row({ item: 'C', veg: 'maybe' }),
      row({ item: 'D', unit: 'dozen' }),
      row({ item: 'E', price_per_kg: '500' }),
      row({ item: 'F', addons: 'Raita' }),
    ]);
    expect(rows[0]?.entry?.veg).toBe('non-veg');
    expect(rows[1]?.entry?.unit).toBe('kg');
    expect(rows.slice(2).map((r) => r.entry)).toEqual([null, null, null, null]);
  });
});

describe('compare with the current menu', () => {
  const item = (o: Partial<CurrentItem>): CurrentItem => ({
    category: 'Mains',
    item: 'Dal',
    variant: '',
    unit: 'each',
    pricePaise: 20000,
    parcelPricePaise: null,
    deliveryPricePaise: null,
    ...o,
  });

  it('lists new, price changed, unchanged and not in the file', () => {
    const current = [
      item({ parcelPricePaise: 21000 }),
      item({ item: 'Rice' }),
      item({ item: 'Roti' }),
      item({ item: 'Kheer' }),
    ];
    const out = compareMenu(
      current,
      check([
        row({ item: ' dal ' }),
        row({ item: 'Rice', price: '220' }),
        row({ item: 'Naan', price: '50' }),
        row({ item: 'Kheer', price: 'oops' }),
      ]),
    );
    expect(out.unchanged.map((i) => i.item)).toEqual(['Dal']);
    expect(out.priceChanged.map((c) => [c.current.item, c.next.pricePaise])).toEqual([
      ['Rice', 22000],
    ]);
    expect(out.added.map((i) => i.item)).toEqual(['Naan']);
    // Kheer's row is broken, but it is in the file.
    expect(out.notInFile.map((i) => i.item)).toEqual(['Roti']);
  });
});
