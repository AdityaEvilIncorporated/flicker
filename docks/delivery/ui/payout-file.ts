import { cleanNumber, type Paid } from '../rules';

/** Reads an app's list of orders, from its file or as somebody typed it. */

export interface Cells {
  readonly line: number;
  readonly cells: readonly string[];
}
/** Which column holds what. Below 0: the file does not have it. */
export interface Columns {
  /** The place of the row with the headings. */
  readonly head: number;
  readonly number: number;
  readonly value: number;
  readonly paid: number;
}

// A guess, from common headings. Whoever adds the file sees it and can choose another column.
const HEADS = {
  number: [
    /^order (id|no|number|#)$/,
    /^(order|invoice|bill) ?(id|no|number)\b/,
    /order.*(id|no)\b/,
  ],
  value: [
    /^order (value|total|amount)$/,
    /^(gross|total) (order )?(value|amount|sales|revenue)/,
    /(order|bill|item).*(value|total|subtotal|amount)/,
    /^(amount|total)$/,
  ],
  paid: [/^(net )?(payout|payable|settlement)( amount)?$/, /(payout|settle|net pay|paid to you)/],
} as const;

const plain = (text: string) =>
  text
    .toLowerCase()
    .replaceAll(/\(.*?\)|[._:]/g, ' ')
    .replaceAll(/\s+/g, ' ')
    .trim();

function findColumn(
  cells: readonly string[],
  patterns: readonly RegExp[],
  taken: readonly number[],
) {
  const words = cells.map(plain);
  for (const pattern of patterns) {
    const at = words.findIndex((one, n) => !taken.includes(n) && pattern.test(one));
    if (at >= 0) return at;
  }
  return -1;
}

/** Undefined when no row near the top looks like headings with an order number. */
export function guessColumns(rows: readonly Cells[]): Columns | undefined {
  for (const [head, { cells }] of rows.slice(0, 30).entries()) {
    const number = findColumn(cells, HEADS.number, []);
    if (number < 0) continue;
    const paid = findColumn(cells, HEADS.paid, [number]);
    const value = findColumn(cells, HEADS.value, [number, paid]);
    if (value < 0 && paid < 0) continue;
    return { head, number, value, paid };
  }
  return undefined;
}

/** "₹1,234.50", "-20" or "(20)", in paise. */
export function readSum(text: string): number | undefined {
  const clean = text.replaceAll(/[₹,\s]|rs\.?|inr/gi, '');
  const found = /^(-|\()?(\d{1,7}(?:\.\d+)?)\)?$/.exec(clean);
  if (found?.[2] === undefined) return undefined;
  const paise = Math.round(Number(found[2]) * 100);
  return found[1] === undefined || paise === 0 ? paise : -paise;
}

export interface ReadLines {
  readonly lines: readonly Paid[];
  /** Rows that are no order, such as a total at the end, by their place in the file. */
  readonly unread: readonly number[];
  /** Rows with an order number that came before. */
  readonly twice: readonly number[];
}

function collect(
  rows: readonly { line: number; number: string; value?: number; paid?: number | null }[],
): ReadLines {
  const lines = new Map<string, Paid>();
  const unread: number[] = [];
  const twice: number[] = [];
  for (const { line, number, value, paid = null } of rows) {
    const clean = cleanNumber(number);
    if (clean === '' || clean.length > 40 || value === undefined || value < 0) unread.push(line);
    else if (lines.has(clean)) twice.push(line);
    else lines.set(clean, { number: clean, valuePaise: value, paidPaise: paid });
  }
  return { lines: [...lines.values()], unread, twice };
}

export function readRows(rows: readonly Cells[], columns: Columns): ReadLines {
  const cell = (row: Cells, at: number) => row.cells[at]?.trim() ?? '';
  return collect(
    rows.slice(columns.head + 1).flatMap((row) => {
      if (row.cells.every((one) => one.trim() === '')) return [];
      const value = readSum(cell(row, columns.value));
      return [
        {
          ...{ line: row.line, number: cell(row, columns.number) },
          ...(value === undefined ? {} : { value }),
          paid: readSum(cell(row, columns.paid)) ?? null,
        },
      ];
    }),
  );
}

/** One order on each line: its number, then what the app says it was worth. */
export function readTyped(text: string): ReadLines {
  return collect(
    text.split('\n').flatMap((row, n) => {
      const clean = row.trim();
      if (clean === '') return [];
      const found = /^(.*\S)\s+(\S+)$/.exec(clean);
      const value = readSum(found?.[2] ?? '');
      return [{ line: n + 1, number: found?.[1] ?? '', ...(value === undefined ? {} : { value }) }];
    }),
  );
}
