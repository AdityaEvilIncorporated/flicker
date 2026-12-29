import { plain } from './order';

const MOST_TABLES = 100;
const LONGEST_NAME = 12;

/** A table's name as it is put in an address and a message. */
export const tableName = (text: string) => plain(text).slice(0, LONGEST_NAME).trim();

/** What follows `view/` in the address: the code, and `t/<name>` when it was printed for a table. */
export function readAddress(rest: string): { code: string; table: string } {
  const [code = '', kind, name = ''] = rest.split('/');
  if (kind !== 't') return { code, table: '' };
  try {
    return { code, table: tableName(decodeURIComponent(name)) };
  } catch {
    return { code, table: '' };
  }
}

/** "1-12" or "A1, A2, Patio": each table once. */
export function tableNames(typed: string): string[] {
  const names = new Set<string>();
  for (const part of typed.split(',')) {
    const range = /^\s*(\d{1,4})\s*-\s*(\d{1,4})\s*$/.exec(part);
    if (range) {
      const last = Number(range[2]);
      for (let n = Number(range[1]); n <= last && names.size < MOST_TABLES; n += 1) {
        names.add(String(n));
      }
    } else if (names.size < MOST_TABLES) {
      const name = tableName(part);
      if (name) names.add(name);
    }
  }
  return [...names];
}
