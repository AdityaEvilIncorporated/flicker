import { readAmount, type Unit } from '../rules';
import { nameKey } from './model';

/** Reads a stock list that somebody keeps in Excel. It goes by the headings. */

export interface Cells {
  readonly line: number;
  readonly cells: readonly string[];
}
export interface FileRow {
  readonly id: string;
  readonly line: number;
  readonly name: string;
  readonly unit: Unit | undefined;
  /** As typed, so that it can be corrected. Empty: nobody knows. */
  readonly amount: string;
  readonly low: string;
}

const HEADS = {
  name: /^(stock |raw )?(item|items|material|ingredient|product|name)s?( name)?$/,
  unit: /^(unit|units|uom|unit of measure|measure)$/,
  amount:
    /^((current |opening |closing |available )?(stock|qty|quantity|balance|amount)|in stock|in hand|on hand)( in hand)?$/,
  low: /^(low|low level|low mark|low stock|reorder|reorder level|re-order level|min|minimum|min stock|minimum stock|par level|alert at)$/,
} as const;
type Head = keyof typeof HEADS;

const UNIT_WORDS: readonly (readonly [Unit, RegExp])[] = [
  ['kg', /^(kgs?|kilos?|kilograms?)$/],
  ['g', /^(g|gms?|grams?|gr)$/],
  ['l', /^(l|lt|ltrs?|lit|lits|litres?|liters?)$/],
  ['ml', /^(mls?|millilitres?|milliliters?)$/],
  ['piece', /^(pcs?|pieces?|nos?|numbers?|units?|ea|each)$/],
];
export function readUnit(text: string): Unit | undefined {
  const plain = nameKey(text).replaceAll('.', '');
  return UNIT_WORDS.find(([, word]) => word.test(plain))?.[0];
}

/** "25 kg" in one cell, as people write it. */
function splitAmount(text: string): { number: string; unit: Unit | undefined } {
  const found = /^([\d.,]+)\s*([a-z.]+)$/i.exec(text.trim());
  const unit = found?.[2] === undefined ? undefined : readUnit(found[2]);
  return unit && found?.[1] ? { number: found[1], unit } : { number: text.trim(), unit: undefined };
}

/** Undefined when no line of it names its columns. */
export function readStockFile(rows: readonly Cells[], makeId: () => string): FileRow[] | undefined {
  for (const [at, { cells }] of rows.slice(0, 15).entries()) {
    const heads = new Map<Head, number>();
    for (const [column, cell] of cells.entries()) {
      // "Stock (kg)" is a stock column.
      const text = nameKey(cell.replaceAll(/\(.*?\)/g, ' '));
      for (const head of Object.keys(HEADS) as Head[]) {
        if (!heads.has(head) && HEADS[head].test(text)) {
          heads.set(head, column);
          break;
        }
      }
    }
    if (!heads.has('name') || heads.size < 2) continue;
    const cell = (of: Cells, head: Head) => of.cells[heads.get(head) ?? -1]?.trim() ?? '';
    return rows.slice(at + 1).flatMap((row) => {
      const name = cell(row, 'name').slice(0, 80);
      if (name === '') return [];
      const [amount, low] = [splitAmount(cell(row, 'amount')), splitAmount(cell(row, 'low'))];
      const unit = readUnit(cell(row, 'unit')) ?? amount.unit ?? low.unit;
      return [{ id: makeId(), line: row.line, name, unit, amount: amount.number, low: low.number }];
    });
  }
  return undefined;
}

export type Problem = 'there' | 'twice' | 'no_unit' | 'amount' | 'low';
/** What keeps each row from being added. Nothing wrong: it has no entry. */
export function problemsOf(
  rows: readonly FileRow[],
  there: ReadonlySet<string>,
): Map<string, Problem> {
  const problems = new Map<string, Problem>();
  const seen = new Set<string>();
  const wrong = (text: string, unit: Unit) => text !== '' && readAmount(text, unit) === undefined;
  for (const { id, name, unit, amount, low } of rows) {
    const key = nameKey(name);
    const problem = there.has(key)
      ? 'there'
      : seen.has(key)
        ? 'twice'
        : unit === undefined
          ? 'no_unit'
          : wrong(amount, unit)
            ? 'amount'
            : wrong(low, unit)
              ? 'low'
              : undefined;
    seen.add(key);
    if (problem) problems.set(id, problem);
  }
  return problems;
}
/** Left out without a question, because the item is on the list or comes earlier in the file. */
export const isLeftOut = (problem: Problem | undefined) =>
  problem === 'there' || problem === 'twice';
