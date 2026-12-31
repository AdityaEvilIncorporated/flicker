import { formatNumber } from '../calc';

/** The answer of `GET /numbers/used`, and the file made from it. */

export type Why = 'waiting' | 'dismissed' | 'not_used';
export interface Used {
  readonly month: string;
  readonly series: readonly {
    readonly kind: 'bill' | 'credit_note';
    readonly series: string;
    readonly financialYear: string;
    readonly first: string;
    readonly last: string;
    readonly issued: number;
    readonly voided: number;
    readonly missing: readonly {
      readonly from: number;
      readonly to: number;
      readonly reason: Why;
    }[];
  }[];
  readonly apart: readonly {
    readonly series: string;
    readonly financialYear: string;
    readonly sequence: number;
    readonly reason: Why;
  }[];
  readonly wasRestored: boolean;
}

export const WHY: Readonly<Record<Why, string>> = {
  waiting: 'Made without internet, waits for a manager',
  dismissed: 'Made without internet, thrown out by a manager',
  not_used: 'Taken by the device, but no bill was made',
};
export const KINDS = { bill: 'Bills', credit_note: 'Credit notes' } as const;

export interface Gap {
  readonly from: string;
  readonly to: string;
  readonly count: number;
  readonly why: string;
}

type Counted = { readonly series: string; readonly financialYear: string };
const numberOf = ({ series, financialYear }: Counted, sequence: number) =>
  formatNumber(series, financialYear, sequence);

export const gapsOf = (row: Used['series'][number]): Gap[] =>
  row.missing.map(({ from, to, reason }) => ({
    from: numberOf(row, from),
    to: numberOf(row, to),
    count: to - from + 1,
    why: WHY[reason],
  }));

/** Bills that are not saved, with numbers above the last one of their series. */
export const apartOf = ({ apart }: Used): Gap[] =>
  apart.map((n) => {
    const number = numberOf(n, n.sequence);
    return { from: number, to: number, count: 1, why: WHY[n.reason] };
  });

/** The rows of the tax return's list of documents, each followed by what is missing in it. */
export function usedFile(used: Used): string {
  const rows: (string | number)[][] = [['What', 'From', 'To', 'Numbers', 'Void', 'Reason']];
  const add = ({ from, to, count, why }: Gap) => rows.push(['Missing', from, to, count, '', why]);
  for (const s of used.series) {
    rows.push([KINDS[s.kind], s.first, s.last, s.issued, s.voided, '']);
    gapsOf(s).forEach(add);
  }
  apartOf(used).forEach(add);
  return rows
    .map((row) => row.map((v) => (/[",\n]/.test(String(v)) ? `"${v}"` : v)).join(','))
    .join('\r\n');
}

/** This month and the 23 before it, newest first. */
export function lastMonths(today: string): { value: string; label: string }[] {
  const [year = 0, month = 1] = today.split('-').map(Number);
  return Array.from({ length: 24 }, (_, back) => {
    const at = new Date(Date.UTC(year, month - 1 - back, 1));
    return {
      value: at.toISOString().slice(0, 7),
      label: at.toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' }),
    };
  });
}
