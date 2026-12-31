import { expect, test } from 'vitest';
import {
  computeFullBill,
  creditAmount,
  creditLeft,
  creditParts,
  NOTHING_BACK,
  readTaxClass,
  withTax,
  type CreditAmounts,
  type CreditPart,
  type TaxClass,
} from './index.ts';

const cls = (code: string): TaxClass => {
  const c = readTaxClass(code);
  if (!c) throw new Error(`Bad code ${code}`);
  return c;
};
const CLASSES = ['gst_5', 'gst_18', 'gst_5_incl', 'vat_2000', 'vat_2000_incl', 'exempt', 'gst_0'];
const KEYS = ['taxable', 'cgst', 'sgst', 'vat'] as const;

let seed = 11;
const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;

/** Made-up bills, the same each time, with the service charge as the last part. */
function randomBill(): CreditAmounts & { total: number } {
  const big = [30, 90_000, 5_000_000][next(3)] ?? 30;
  const lines = Array.from({ length: 1 + next(6) }, () => ({
    amount: next(big),
    taxClass: cls(CLASSES[next(CLASSES.length)] ?? ''),
  }));
  const bill = computeFullBill({
    lines,
    discount: next(2) === 0 ? null : { type: 'percent', value: next(100) },
    regime: 'regular',
    serviceCharge: next(2) === 0 ? null : { percent: 1 + next(20), taxClass: cls('gst_18') },
    round: next(3) !== 0,
  });
  const { serviceCharge: c } = bill;
  const charge = c && { taxable: c.amount, cgst: c.cgst, sgst: c.sgst, vat: 0 };
  return {
    parts: [...bill.lines, ...(charge ? [charge] : [])],
    roundOff: bill.roundOff,
    total: bill.total,
  };
}
const totalOf = ({ parts, roundOff }: CreditAmounts) =>
  parts.reduce((sum, p) => sum + withTax(p), 0) + roundOff;
const add = (a: CreditAmounts, b: CreditAmounts): CreditAmounts => ({
  parts: a.parts.map((p, i) => {
    const q = b.parts[i] as CreditPart;
    return Object.fromEntries(KEYS.map((k) => [k, p[k] + q[k]])) as unknown as CreditPart;
  }),
  roundOff: a.roundOff + b.roundOff,
});

test('part refunds are exact, and together they are the bill in every line and every tax', () => {
  for (let i = 0; i < 3_000; i++) {
    const { total, ...bill } = randomBill();
    let given: CreditAmounts = { parts: bill.parts.map(() => NOTHING_BACK), roundOff: 0 };
    for (let left = total, n = 0; left > 0; n++) {
      // Now and then by paise, the hardest to divide.
      const amount = n > 12 ? left : next(4) === 0 ? 1 : 1 + next(left);
      const note = creditAmount(bill, given, amount);
      expect(totalOf(note)).toBe(amount);
      for (const p of note.parts) {
        for (const k of KEYS) expect(p[k]).toBeGreaterThanOrEqual(0);
      }
      given = add(given, note);
      // Never more than the bill, in any line or tax.
      creditLeft(bill, given);
      left -= amount;
    }
    if (total > 0) {
      expect(given.roundOff).toBe(bill.roundOff);
      expect(given.parts).toEqual(bill.parts.map((p) => pick(p)));
    }
  }
});
const pick = ({ taxable, cgst, sgst, vat }: CreditPart): CreditPart => ({
  taxable,
  cgst,
  sgst,
  vat,
});

test('the tax given back is the bill’s rate on what is given back, and both halves are the same', () => {
  const bill = { parts: [{ taxable: 10_000, cgst: 250, sgst: 250, vat: 0 }], roundOff: 0 };
  const none = { parts: [NOTHING_BACK], roundOff: 0 };
  expect(creditAmount(bill, none, 4_000)).toEqual({
    parts: [{ taxable: 3_810, cgst: 95, sgst: 95, vat: 0 }],
    roundOff: 0,
  });
  let given: CreditAmounts = none;
  for (let i = 0; i < 1_500; i++) given = add(given, creditAmount(bill, given, 7));
  expect(given).toEqual(bill);
  given = none;
  for (let i = 0; i < 1_050; i++) {
    const note = creditAmount(bill, given, 10);
    expect(note.parts[0]?.cgst).toBe(note.parts[0]?.sgst);
    given = add(given, note);
    const { taxable, cgst } = given.parts[0] as CreditPart;
    expect(Math.abs(cgst - taxable * 0.025)).toBeLessThanOrEqual(1);
  }
});

test('refunds of named lines are the whole bill too, also when it was rounded down', () => {
  let roundedDown = 0;
  for (let i = 0; i < 3_000; i++) {
    const { total, ...bill } = randomBill();
    let given: CreditAmounts = { parts: bill.parts.map(() => NOTHING_BACK), roundOff: 0 };
    let left = total;
    for (let n = 0; left > 0; n++) {
      // From one line or several, up to all of each.
      const wanted = new Map<number, number>();
      let amount = 0;
      for (const [at, p] of creditLeft(bill, given).parts.entries()) {
        const most = Math.min(withTax(p), left - amount);
        const some = n > 12 || next(3) === 0 ? most : next(most + 1);
        if (some > 0 && (n > 12 || next(2) === 0)) {
          wanted.set(at, some);
          amount += some;
        }
      }
      // Rounded up: these paise are in no line.
      if (n > 12 && amount === 0) break;
      const note = creditParts(bill, given, wanted);
      expect(totalOf(note)).toBe(amount);
      given = add(given, note);
      creditLeft(bill, given);
      left -= amount;
    }
    if (left > 0) given = add(given, creditAmount(bill, given, left));
    if (total === 0) continue;
    if (bill.roundOff < 0) roundedDown++;
    expect(given.roundOff).toBe(bill.roundOff);
    expect(given.parts).toEqual(bill.parts.map((p) => pick(p)));
  }
  expect(roundedDown).toBeGreaterThan(100);
});

test('the last part gives only what the others have no longer', () => {
  const part = (taxable: number) => ({ taxable, cgst: 0, sgst: 0, vat: 0 });
  const bill = { parts: [part(600), part(300), part(100)], roundOff: 0 };
  const none = { parts: bill.parts.map(() => NOTHING_BACK), roundOff: 0 };
  const from = (amount: number) => creditAmount(bill, none, amount, 2).parts.map((p) => p.taxable);
  expect(from(90)).toEqual([60, 30, 0]);
  expect(from(900)).toEqual([600, 300, 0]);
  expect(from(950)).toEqual([600, 300, 50]);
  expect(from(1_000)).toEqual([600, 300, 100]);
});

test('one line made smaller takes nothing from the others', () => {
  const bill = {
    parts: [
      { taxable: 10_000, cgst: 250, sgst: 250, vat: 0 },
      { taxable: 2_000, cgst: 180, sgst: 180, vat: 0 },
    ],
    roundOff: 40,
  };
  const none = { parts: [NOTHING_BACK, NOTHING_BACK], roundOff: 0 };
  const note = creditParts(bill, none, new Map([[1, 1_180]]));
  expect(note).toEqual({
    parts: [NOTHING_BACK, { taxable: 1_000, cgst: 90, sgst: 90, vat: 0 }],
    roundOff: 0,
  });
  expect(() => creditParts(bill, note, new Map([[1, 1_181]]))).toThrow(RangeError);
  // The rest, with the rounding of the bill.
  expect(creditAmount(bill, note, 12_900 - 1_180 + 0)).toEqual(creditLeft(bill, note));
});

test('more than is left, less than nothing and half a paisa are refused', () => {
  const bill = { parts: [{ taxable: 100, cgst: 3, sgst: 3, vat: 0 }], roundOff: -6 };
  const none = { parts: [NOTHING_BACK], roundOff: 0 };
  for (const amount of [101, -1, 0.5]) {
    expect(() => creditAmount(bill, none, amount)).toThrow(RangeError);
  }
  expect(creditAmount(bill, none, 100)).toEqual({ ...bill });
});
