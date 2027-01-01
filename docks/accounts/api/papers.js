import { readTaxClass } from '@flicker/money';
const KEYS = ['taxablePaise', 'cgstPaise', 'sgstPaise', 'vatPaise'];
export const NONE = { taxablePaise: 0, cgstPaise: 0, sgstPaise: 0, vatPaise: 0 };
export const plus = (a, b, sign = 1) => Object.fromEntries(KEYS.map((key) => [key, a[key] + sign * b[key]]));
export const isNothing = (a) => KEYS.every((key) => a[key] === 0);
export function rateOf(taxClass) {
    const read = readTaxClass(taxClass);
    if (read === null)
        throw new Error('A saved bill has a tax that cannot be read');
    if (read.kind === 'exempt')
        return { kind: 'exempt', percent: 0 };
    if (read.kind === 'vat')
        return { kind: 'outside', percent: read.rateBp / 100 };
    return read.rateBp === 0
        ? { kind: 'nil', percent: 0 }
        : { kind: 'gst', percent: read.rateBp / 100 };
}
/** Adds up rows that have the same key, in the order of the keys. */
export function addUp(rows, keyOf, amountsOf) {
    const all = new Map();
    for (const row of rows) {
        const key = keyOf(row);
        const name = JSON.stringify(key);
        const before = all.get(name);
        all.set(name, { ...key, sum: plus(before?.sum ?? NONE, amountsOf(row)) });
    }
    return [...all].sort(([a], [b]) => a.localeCompare(b, 'en', { numeric: true })).map(([, v]) => v);
}
export const byRate = (rows) => addUp(rows, (row) => rateOf(row.taxClass), (row) => row);
