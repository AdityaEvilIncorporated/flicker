import { parseTaxClass, type TaxClass } from './carried/core/tax.ts';

/**
 * GST rates offered when a restaurant sets up its taxes, by the India date they start on.
 * To record a rate change, add an entry. Never edit an old one: past bills keep their own rate.
 * These are suggestions, not advice. The restaurant picks its rate and may type another.
 */
export const RESTAURANT_GST_RATES: readonly { from: string; percents: readonly number[] }[] = [
  { from: '2017-07-01', percents: [0, 5, 12, 18] },
  // GST 2.0 ended the 12% slab.
  { from: '2025-09-22', percents: [0, 5, 18] },
];

/** The rates to offer on an India date (YYYY-MM-DD). */
export function gstRatesOn(date: string): readonly number[] {
  const ms = Date.parse(date);
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== date)
    throw new RangeError(`Not a date: ${date}`);
  const entry = RESTAURANT_GST_RATES.findLast((r) => r.from <= date);
  if (!entry) throw new RangeError(`GST did not exist on ${date}`);
  return entry.percents;
}

/**
 * The tax class for a stored code, or null if it is not one. Reads every code the carried engine
 * knows, and GST at any whole percent up to 50, because restaurants can edit their rate.
 */
export function readTaxClass(code: string): TaxClass | null {
  const known = parseTaxClass(code);
  if (known) return known;
  const m = /^gst_([1-9]\d?)(_incl)?$/.exec(code);
  const percent = Number(m?.[1]);
  if (!m || percent > 50) return null;
  return { code, kind: 'gst', rateBp: percent * 100, inclusive: Boolean(m[2]) };
}
