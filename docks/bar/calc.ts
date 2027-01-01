import { computeFullBill, readTaxClass } from '@flicker/money';

/** What a tab comes to. The device and the server work it out with the same code. */

export interface Poured {
  readonly name: string;
  readonly sizeName: string;
  readonly count: number;
  readonly unitPaise: number;
  readonly taxClass: string;
}
export interface BilledLine extends Poured {
  readonly amountPaise: number;
}
/** A state tax on alcohol at one rate. */
export interface TaxRow {
  readonly percent: number;
  readonly taxablePaise: number;
  readonly taxPaise: number;
}

/** The class of a drink with this rate. Never one of GST, which does not apply to alcohol. */
export const taxClassOf = (taxBp: number, inside: boolean): string =>
  taxBp === 0 ? 'exempt' : `vat_${taxBp}${inside ? '_incl' : ''}`;

export const isInside = (taxClass: string) => taxClass.endsWith('_incl');

export function billOf(poured: readonly Poured[]) {
  // The same drink at the same price is one line, however often it was ordered.
  const lines = new Map<string, BilledLine>();
  for (const { name, sizeName, count, unitPaise, taxClass } of poured) {
    const key = JSON.stringify([name, sizeName, unitPaise, taxClass]);
    const all = (lines.get(key)?.count ?? 0) + count;
    lines.set(key, {
      ...{ name, sizeName, count: all, unitPaise, taxClass },
      amountPaise: unitPaise * all,
    });
  }
  const billed = [...lines.values()];
  const bill = computeFullBill({
    lines: billed.map((one) => {
      const taxClass = readTaxClass(one.taxClass);
      if (taxClass === null || taxClass.kind === 'gst') throw new RangeError('Not a state tax');
      return { amount: one.amountPaise, taxClass };
    }),
    // Whether the restaurant is registered for GST changes nothing here.
    ...{ discount: null, regime: 'unregistered', serviceCharge: null, round: true },
  });
  const taxes: readonly TaxRow[] = bill.vatTotals.map(({ rate, taxable, vat }) => ({
    ...{ percent: rate, taxablePaise: taxable, taxPaise: vat },
  }));
  return {
    lines: billed,
    taxes,
    subtotalPaise: bill.subtotal,
    taxablePaise: bill.taxable,
    taxPaise: bill.vat,
    roundOffPaise: bill.roundOff,
    totalPaise: bill.total,
  };
}
export type BarBill = ReturnType<typeof billOf>;
