import { expect, test } from 'vitest';
import type { Bill } from './model';
import { forPieces, refundableLines, refundOf } from './refund';
import { apartOf, lastMonths, usedFile, type Used } from './used-list';

type Note = NonNullable<Bill['creditNotes']>[number];

const line = (position: number, count: number, taxablePaise: number, gst: number) =>
  ({
    position,
    amount: { unit: 'piece', count },
    taxablePaise,
    cgstPaise: gst,
    sgstPaise: gst,
    vatPaise: 0,
  }) as Bill['lines'][number];
const note = (position: number, paise: number): Note => ({
  id: String(paise),
  number: 'C-A/2627/000001',
  issuedAt: '2026-12-31T06:00:00.000Z',
  reason: 'Cold',
  lines: [{ position, taxablePaise: paise, cgstPaise: 0, sgstPaise: 0, vatPaise: 0 }],
  taxes: [],
  vatTotals: [],
  roundOffPaise: 0,
  totalPaise: paise,
});
/** Two dosas for ₹294 and three coffees for ₹100, with tax. It was rounded up by ₹0.40. */
const bill = (creditNotes: Note[] = [], refundedPaise = 0) => ({
  lines: [line(1, 2, 28_000, 700), line(2, 3, 9_600, 200)],
  creditNotes,
  serviceCharge: null,
  payablePaise: 39_440,
  refundedPaise,
});
const charge = {
  ...{ percent: 5, taxClass: 'gst_5', takenOff: null },
  ...{ amountPaise: 1_000, cgstPaise: 25, sgstPaise: 25 },
};
const rowOf = (b: ReturnType<typeof bill>, position: number) => {
  const row = refundableLines(b).find((r) => r.position === position);
  if (!row) throw new Error('No such line');
  return row;
};

test('pieces that go back one by one come to exactly the line', () => {
  const notes: Note[] = [];
  const back: number[] = [];
  for (let row = rowOf(bill(), 2); row.most > 0; row = rowOf(bill(notes), 2)) {
    const paise = forPieces(row, 1);
    back.push(paise);
    notes.push(note(2, paise));
  }
  expect(back).toEqual([3_333, 3_333, 3_334]);
});

test('what is left of a piece can still go back', () => {
  const row = rowOf(bill([note(1, 20_000)]), 1);
  expect(row).toMatchObject({ leftPaise: 9_400, most: 1 });
  expect(forPieces(row, 1)).toBe(9_400);
});

test('chosen items name their lines, and all of them are the whole bill with its rounding', () => {
  expect(refundOf(bill(), new Map())).toEqual({ amountPaise: 0, lines: [] });
  expect(refundOf(bill(), new Map([[1, 1]]))).toEqual({
    amountPaise: 14_700,
    lines: [{ position: 1, amountPaise: 14_700 }],
  });
  const all = new Map([
    [1, 2],
    [2, 3],
  ]);
  expect(refundOf(bill(), all)).toEqual({ amountPaise: 39_440, lines: null });
  // The first line is gone already, so the second one is the rest.
  const rest = bill([note(1, 29_400)], 29_400);
  expect(refundOf(rest, new Map([[2, 3]]))).toEqual({ amountPaise: 10_040, lines: null });
  // A service charge that is still on the bill does not go back with the food.
  expect(refundOf({ ...bill(), serviceCharge: charge }, all).lines).toHaveLength(2);
});

test('all items are the rest of the bill once refunds used up its service charge', () => {
  // Rounded down by ₹0.40, and the whole charge of ₹10.50 went back.
  const charged = {
    ...bill([note(0, 1_050)], 1_050),
    serviceCharge: charge,
    payablePaise: 40_410,
  };
  const all = new Map([
    [1, 2],
    [2, 3],
  ]);
  expect(refundOf(charged, all)).toEqual({ amountPaise: 39_360, lines: null });
});

test('every piece can be chosen, also when there are many that cost little', () => {
  const cheap = { ...bill(), lines: [line(1, 120, 12_000, 300)] };
  const [row] = refundableLines(cheap);
  expect(row).toMatchObject({ wholePaise: 12_600, of: 120, most: 120 });
  expect(row && forPieces(row, 119)).toBe(12_495);
  const [rest] = refundableLines({ ...cheap, creditNotes: [note(1, 105)] });
  expect(rest?.most).toBe(119);
});

test('the file for the accountant has each series and a reason for each gap', () => {
  const used: Used = {
    month: '2026-12',
    series: [
      {
        kind: 'bill',
        series: 'A',
        financialYear: '2627',
        first: 'A/2627/000001',
        last: 'A/2627/000009',
        issued: 6,
        voided: 1,
        missing: [
          { from: 3, to: 4, reason: 'not_used' },
          { from: 7, to: 7, reason: 'waiting' },
        ],
      },
    ],
    apart: [{ series: 'B', financialYear: '2627', sequence: 5, reason: 'dismissed' }],
    wasRestored: false,
  };
  expect(usedFile(used).split('\r\n')).toEqual([
    'What,From,To,Numbers,Void,Reason',
    'Bills,A/2627/000001,A/2627/000009,6,1,',
    'Missing,A/2627/000003,A/2627/000004,2,,"Taken by the device, but no bill was made"',
    'Missing,A/2627/000007,A/2627/000007,1,,"Made without internet, waits for a manager"',
    'Missing,B/2627/000005,B/2627/000005,1,,"Made without internet, thrown out by a manager"',
  ]);
  expect(apartOf(used)).toHaveLength(1);
});

test('the months go back two years', () => {
  const months = lastMonths('2027-01-31');
  expect(months.slice(0, 2)).toEqual([
    { value: '2027-01', label: 'January 2027' },
    { value: '2026-12', label: 'December 2026' },
  ]);
  expect(months.at(-1)?.value).toBe('2025-02');
});
