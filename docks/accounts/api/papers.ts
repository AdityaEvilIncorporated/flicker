import { readTaxClass } from '@flicker/money';
import type { BillingCalls } from '@flicker/schemas';

/** What both files are made from, by rate instead of by tax class. */
export type Papers = Extract<
  Awaited<ReturnType<BillingCalls['readTaxPapers']>>,
  { ok: true }
>['value'];
export type Paper = Papers['bills'][number] | Papers['notes'][number];

export interface Amounts {
  readonly taxablePaise: number;
  readonly cgstPaise: number;
  readonly sgstPaise: number;
  readonly vatPaise: number;
}
const KEYS = ['taxablePaise', 'cgstPaise', 'sgstPaise', 'vatPaise'] as const;
export const NONE: Amounts = { taxablePaise: 0, cgstPaise: 0, sgstPaise: 0, vatPaise: 0 };
export const plus = (a: Amounts, b: Amounts, sign: 1 | -1 = 1): Amounts =>
  Object.fromEntries(KEYS.map((key) => [key, a[key] + sign * b[key]])) as unknown as Amounts;
export const isNothing = (a: Amounts): boolean => KEYS.every((key) => a[key] === 0);

/** `outside`: liquor, which has VAT and is not in GST at all. */
export interface Rate {
  readonly kind: 'gst' | 'nil' | 'exempt' | 'outside';
  /** In percent. */
  readonly percent: number;
}
export function rateOf(taxClass: string): Rate {
  const read = readTaxClass(taxClass);
  if (read === null) throw new Error('A saved bill has a tax that cannot be read');
  if (read.kind === 'exempt') return { kind: 'exempt', percent: 0 };
  if (read.kind === 'vat') return { kind: 'outside', percent: read.rateBp / 100 };
  return read.rateBp === 0
    ? { kind: 'nil', percent: 0 }
    : { kind: 'gst', percent: read.rateBp / 100 };
}

/** Adds up rows that have the same key, in the order of the keys. */
export function addUp<R, K extends object>(
  rows: readonly R[],
  keyOf: (row: R) => K,
  amountsOf: (row: R) => Amounts,
): (K & { readonly sum: Amounts })[] {
  const all = new Map<string, K & { sum: Amounts }>();
  for (const row of rows) {
    const key = keyOf(row);
    const name = JSON.stringify(key);
    const before = all.get(name);
    all.set(name, { ...key, sum: plus(before?.sum ?? NONE, amountsOf(row)) });
  }
  return [...all].sort(([a], [b]) => a.localeCompare(b, 'en', { numeric: true })).map(([, v]) => v);
}
export const byRate = (rows: Paper['rows']) =>
  addUp(
    rows,
    (row) => rateOf(row.taxClass),
    (row) => row,
  );
