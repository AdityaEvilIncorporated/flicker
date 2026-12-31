import {
  billToDoc,
  decodeEscpos,
  documentLines,
  encodeDocument,
  renderEscpos,
} from '@flicker/money/receipt';
import { billSlip, kitchenSlip, type BillSlip, type KitchenSlip } from '@flicker/schemas';
import { describe, expect, test } from 'vitest';
import { losesText, readLogo, slipBytes, slipLines, type AnySlip, type Slip } from '../slips';
import { bill, kitchen } from './samples';

const slip = (content: AnySlip, more: Partial<Slip> = {}): Slip => ({
  content,
  paper: 80,
  copy: false,
  practice: false,
  footer: null,
  ...more,
});
const texts = (content: AnySlip, more: Partial<Slip> = {}) =>
  slipLines(slip(content, more)).map((l) => l.text);
const squeezed = (lines: readonly string[]) => lines.map((l) => l.trim().replace(/\s+/g, ' '));

const long = 'Extraordinarily long name of a dish that never seems to end, with all its trimmings';
const bills: Record<string, BillSlip> = {
  plain: bill(),
  charged: bill({
    serviceCharge: { percent: 5, amountPaise: 3_150, takenOffPaise: 3_308 },
    vat: [{ rate: 10, vatPaise: 1_000 }],
    includedTaxPaise: 1_000,
    changePaise: 3_900,
  }),
  huge: bill({
    lines: [
      {
        name: long,
        variantName: 'Family',
        amount: { unit: 'gram', grams: 12_345 },
        unitPaise: 1_00_00_000_00,
        linePaise: 12_34_50_000_00,
      },
    ],
    totalPaise: 1_000_000_000_000,
  }),
  wordy: bill({
    business: { name: long, address: 'Shop 4\nLake Road\nPune', gstin: null, fssai: null },
    place: { kind: 'table', name: `The ${long}` },
    number: 'ABC7KQ/2627/9999',
    regime: 'composition',
    void: true,
  }),
  business: bill({
    serviceCode: '9963',
    buyer: { name: long, address: 'Floor 2\nHill Road\nPune', gstin: '27ABCDE1234F1Z5' },
  }),
};
const tickets: Record<string, KitchenSlip> = {
  plain: kitchen(),
  cancelled: kitchen({ mark: 'cancelled', reason: 'The guest left' }),
  wordy: kitchen({
    place: { kind: 'order', name: `Parcel ${long}` },
    station: long,
    staffName: null,
    note: `Birthday table.\n${long}`,
    lines: [
      {
        name: long,
        variantName: 'Large',
        choices: [{ name: 'Extra cheese on the side please', count: 1 }],
        amount: { unit: 'gram', grams: 750 },
        note: `No peanuts!\n${long}`,
        heldCourse: null,
      },
    ],
  }),
};

describe('on 80 mm paper', () => {
  test('a bill is exactly what the proven receipt code makes', () => {
    const b = bill({ place: { kind: 'order', name: '12' } });
    const same = billToDoc({
      invoice: b.number,
      status: 'paid',
      table: '#12',
      // Five past midnight in India is the next day.
      date: '30-12-2026',
      time: '00:35',
      restaurant: b.business,
      lines: [
        { name: 'Masala Dosa', variant: 'Large', qty: 2, rate: 15_000, amount: 30_000 },
        {
          name: 'Paneer Tikka with mint chutney and onions',
          variant: null,
          qty: 0.5,
          rate: 80_000,
          amount: 40_000,
        },
      ],
      subtotal: 70_000,
      discount: 7_000,
      discountKind: 'percent',
      discountValue: 10,
      taxes: [{ rate: 5, cgst: 1_575, sgst: 1_575 }],
      roundOff: -50,
      total: 66_100,
      payments: [{ method: 'upi', amount: 66_100 }],
    });
    expect(slipLines(slip(b))).toEqual(documentLines(same));
    expect(slipBytes(slip(b))).toEqual(encodeDocument(same));
  });

  test('and so is a kitchen slip', () => {
    const doc = {
      type: 'kot' as const,
      number: 17,
      table: 'T4',
      date: '30-12-2026',
      time: '00:35',
      staff: 'Ravi',
      station: 'Tandoor',
      lines: [
        { qty: 2, name: 'Masala Dosa', variant: 'Large', addons: ['Cheese x2'], note: 'no onions' },
      ],
    };
    expect(slipLines(slip(kitchen()))).toEqual(documentLines(doc));
    expect(slipLines(slip(kitchen({ mark: 'cancelled', reason: 'Guest left' })))).toEqual(
      documentLines({ ...doc, type: 'cancel', reason: 'Guest left' }),
    );
  });

  test('a tax invoice has its code, and whose business it is for, above the items', () => {
    const buyer = { name: 'Blue Door LLP', address: '4 Hill Road, Pune', gstin: '27ABCDE1234F1Z5' };
    for (const paper of [80, 58] as const) {
      const lines = squeezed(texts(bill({ serviceCode: '9963', buyer }), { paper }));
      const from = lines.indexOf('SAC: 9963');
      expect(lines.slice(from - 1, from + 5)).toEqual([
        '30-12-2026 00:35',
        'SAC: 9963',
        'Billed to: Blue Door LLP',
        '4 Hill Road, Pune',
        'GSTIN: 27ABCDE1234F1Z5',
        '='.repeat(paper === 80 ? 48 : 32),
      ]);
      const without = squeezed(texts(bill({ serviceCode: null, buyer: null }), { paper }));
      expect(without).toEqual(squeezed(texts(bill(), { paper })));
    }
  });

  test('a service charge and a tax in the price get their own lines, in their own place', () => {
    const lines = squeezed(texts(bills['charged'] as BillSlip));
    const from = lines.indexOf('Subtotal 700.00');
    expect(lines.slice(from)).toEqual([
      'Subtotal 700.00',
      'Discount 10% -70.00',
      'Service charge 5% 31.50',
      'CGST 2.5% 15.75',
      'SGST 2.5% 15.75',
      'VAT 10% 10.00',
      'Tax included in price 10.00',
      'Round off -0.50',
      '='.repeat(48),
      'TOTAL Rs. 661.00',
      '='.repeat(48),
      'Service charge removed -33.08',
      'TO PAY Rs. 627.92',
      'Paid by UPI 661.00',
      'Change 39.00',
      '',
      'Thank you. Please visit again.',
    ]);
  });
});

/** Every text on the slip, in the words a person would look for. */
const words = (content: BillSlip | KitchenSlip): string[] =>
  content.lines.flatMap((l) => l.name.split(/\s+/));

describe.each([58, 80] as const)('on %i mm paper', (paper) => {
  const width = paper === 58 ? 32 : 48;
  const all: [string, BillSlip | KitchenSlip][] = [
    ...Object.entries(bills).map(([k, v]) => [`bill ${k}`, v] as [string, BillSlip]),
    ...Object.entries(tickets).map(([k, v]) => [`kitchen ${k}`, v] as [string, KitchenSlip]),
  ];

  test.each(all)('%s: nothing is cut off', (_, content) => {
    expect((content.kind === 'bill' ? billSlip : kitchenSlip).safeParse(content).success).toBe(
      true,
    );
    const lines = slipLines(slip(content, { paper, copy: true, practice: true, footer: long }));
    for (const line of lines) {
      expect(line.text.length, line.text).toBeLessThanOrEqual(width / (line.size ?? 1));
    }
    const printed = squeezed(lines.map((l) => l.text)).join(' ');
    for (const word of words(content)) expect(printed).toContain(word);
    if (content.kind === 'bill') {
      const amount = (paise: number) =>
        (paise / 100).toLocaleString('en-IN', { minimumFractionDigits: 2 });
      expect(printed).toContain(content.number);
      expect(printed).toContain(`TOTAL Rs. ${amount(content.totalPaise)}`);
      for (const l of content.lines) expect(printed).toContain(amount(l.linePaise));
    }
    // What the printer gets is what the preview shows.
    expect(renderEscpos(slipBytes(slip(content, { paper }))).length).toBeGreaterThan(5);
  });

  test('a kitchen slip shows no price, and there is nowhere to put one', () => {
    for (const content of Object.values(tickets)) {
      expect(texts(content, { paper }).join('\n')).not.toMatch(/Rs|\d\.\d\d|TOTAL/);
    }
    const [line] = kitchen().lines;
    for (const price of [{ unitPaise: 1 }, { linePaise: 1 }, { price: 1 }]) {
      expect(kitchenSlip.safeParse({ ...kitchen(), lines: [{ ...line, ...price }] }).success).toBe(
        false,
      );
    }
  });

  test('says at the top what it is', () => {
    expect(squeezed(texts(kitchen(), { paper, practice: true }))[0]).toBe('Practice');
    expect(squeezed(texts(bill(), { paper, copy: true }))[0]).toBe('*** Copy ***');
    expect(squeezed(texts(kitchen({ mark: 'added' }), { paper }))[0]).toBe('*** ADDED ***');
    expect(squeezed(texts(tickets['cancelled'] as KitchenSlip, { paper })).join()).toContain(
      'CANCELLED ITEMS',
    );
    expect(squeezed(texts(bill({ void: true }), { paper }))).toContain('*** VOID ***');
  });

  test('a copy has the same numbers as the first', () => {
    const [first, copy] = [texts(bill(), { paper }), texts(bill(), { paper, copy: true })];
    expect(copy.slice(1)).toEqual(first);
  });

  test('the restaurant’s own words end a bill, and are not on a kitchen slip', () => {
    const footer = 'Follow us\nSee you soon';
    expect(squeezed(texts(bill(), { paper, footer })).slice(-2)).toEqual([
      'Follow us',
      'See you soon',
    ]);
    expect(texts(kitchen(), { paper, footer })).toEqual(texts(kitchen(), { paper }));
  });

  test('a test slip fits', () => {
    const lines = texts(
      { kind: 'test', outlet: 'Main', at: '2026-12-29T19:05:00.000Z' },
      { paper },
    );
    expect(Math.max(...lines.map((l) => l.length))).toBeLessThanOrEqual(width);
    expect(squeezed(lines).join(' ')).toContain('the printer works.');
  });
});

test('says when letters are lost', () => {
  expect(losesText(slip(bill()))).toBe(false);
  expect(losesText(slip(kitchen({ note: 'Crème brûlée – ₹50 “now”' })))).toBe(false);
  expect(losesText(slip(kitchen({ reason: 'गलती' })))).toBe(true);
  // Which station and who sent it are known without the paper, so nobody has to be told.
  expect(losesText(slip(kitchen({ station: 'तंदूर', staffName: 'रवि' })))).toBe(false);
  expect(losesText(slip(bill(), { footer: 'धन्यवाद' }))).toBe(true);
});

describe('the logo', () => {
  const pbm = (width: number, height: number, bytes = (width / 8) * height) =>
    Uint8Array.from([...Buffer.from(`P4\n${width} ${height}\n`), ...Buffer.alloc(bytes, 0xaa)]);

  test('only a black and white picture of a size that fits is taken', () => {
    expect(readLogo(pbm(64, 10))).toMatchObject({ width: 64, height: 10 });
    expect(readLogo(pbm(384, 240))?.rows).toHaveLength(48 * 240);
    for (const bad of [
      pbm(392, 10),
      pbm(64, 241),
      pbm(60, 8, 60),
      pbm(64, 10, 79),
      pbm(64, 10, 81),
      Buffer.from('<svg/>'),
      new Uint8Array(0),
    ]) {
      expect(readLogo(bad)).toBeUndefined();
    }
  });

  test('is printed above a bill, and never on a kitchen slip', () => {
    const logo = readLogo(pbm(64, 10));
    if (logo === undefined) throw new Error('No logo');
    const [plain, withLogo] = [slipBytes(slip(bill())), slipBytes(slip(bill()), logo)];
    // Reset, centred, the picture, left again, and then the bill as it was.
    expect([...withLogo.subarray(0, 13)]).toEqual([
      0x1b, 0x40, 0x1b, 0x61, 1, 0x1d, 0x76, 0x30, 0, 8, 0, 10, 0,
    ]);
    expect(withLogo.subarray(13 + 80 + 3)).toEqual(plain.subarray(2));
    expect(slipBytes(slip(kitchen()), logo)).toEqual(slipBytes(slip(kitchen())));
    expect(decodeEscpos(plain).length).toBeGreaterThan(5);
  });
});

describe('a kitchen slip as Kitchen sends it', () => {
  const [line] = kitchen().lines as [KitchenSlip['lines'][number]];
  const parcel = { place: { kind: 'label' as const, name: 'Parcel A-12' } };
  const said = (content: AnySlip, paper: 58 | 80 = 80) => squeezed(texts(content, { paper }));

  test.each([58, 80] as const)('on %d mm: the label is as people say it', (paper) => {
    const lines = said(kitchen(parcel), paper);
    expect(lines).toContain('Parcel A-12');
    expect(lines.join('\n')).not.toMatch(/table|#Parcel/i);
    expect(lines).toContain('KOT #17');
    // Without a name nobody is made up.
    expect(said(kitchen({ ...parcel, staffName: null }), paper).join()).not.toContain('Staff');
  });

  test.each([58, 80] as const)('on %d mm: what waits is listed apart, by course', (paper) => {
    const lines = said(
      kitchen({
        ...parcel,
        lines: [
          { ...line, name: 'Kulfi', heldCourse: 3 },
          { ...line, name: 'Soup' },
          { ...line, name: 'Meals', heldCourse: 2 },
        ],
      }),
      paper,
    );
    const at = (text: string) => lines.findIndex((l) => l.includes(text));
    const order = ['Soup', 'HOLD COURSE 2', 'Meals', 'HOLD COURSE 3', 'Kulfi'].map(at);
    expect(order).not.toContain(-1);
    expect(order).toEqual(order.toSorted((a, b) => a - b));
    expect(lines.filter((l) => l === 'Do not start yet')).toHaveLength(2);
  });

  test('says hold, start and cancelled in large letters', () => {
    const held = [{ ...line, heldCourse: 2 }];
    expect(said(kitchen({ ...parcel, mark: 'held', lines: held }))).toEqual(
      expect.arrayContaining(['HOLD', 'DO NOT START THESE YET']),
    );
    expect(said(kitchen({ ...parcel, mark: 'released' }))).toContain('START NOW');
    expect(said(kitchen({ ...parcel, mark: 'cancelled', reason: 'Guest left' }))).toEqual(
      expect.arrayContaining(['CANCELLED', 'Reason: Guest left']),
    );
  });

  test.each([58, 80] as const)('on %d mm: a dish it cannot write is never missing', (paper) => {
    const lines = said(
      kitchen({
        lines: [
          { ...line, name: 'मसाला डोसा', variantName: null, choices: [], note: 'मिर्च नहीं' },
          { ...line, name: 'Dosa मसाला', variantName: null, choices: [], note: null },
        ],
      }),
      paper,
    );
    const all = lines.join(' ');
    expect(all).toContain('2 x [NAME NOT PRINTED]');
    expect(all).toContain('2 x Dosa [NAME NOT COMPLETE]');
    expect(all).toContain('Note: [NOT PRINTED]');
    expect(all).toContain('This printer cannot write some of the names above.');
    expect(said(kitchen(), paper).join(' ')).not.toContain('cannot write');
  });
});

test.each([58, 80] as const)('on %d mm: a bill without a table names none', (paper) => {
  const at = (place: BillSlip['place']) => squeezed(texts(bill({ place }), { paper }));
  expect(at(null).join('\n')).not.toMatch(/table|order/i);
  expect(at(null).some((l) => l.startsWith('Invoice: '))).toBe(true);
  expect(at({ kind: 'label', name: 'Parcel 4' }).join('\n')).toContain('Parcel 4');
});
