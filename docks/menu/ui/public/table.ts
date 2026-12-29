import { plain } from './order';

export const MOST_TABLES = 100;
export const LONGEST_NAME = 24;
/** QR ordering's places may be named at this length, and a name cut short could be another's. */
const LONGEST_PLACE = 120;

/** Cut by whole characters: half an emoji would stop the address being made. */
const short = (text: string, most = LONGEST_NAME) =>
  Array.from(text).slice(0, most).join('').trim();

/** A table's name as it is put in an address and a message. */
export const tableName = (text: string) => short(plain(text), LONGEST_PLACE);

/** "Table 5" stays as it is, and "5" becomes "Table 5". */
export const tableLabel = (name: string) => (/^table\b/i.test(name) ? name : `Table ${name}`);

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

export interface Tables {
  readonly names: string[];
  /** Why some of what was typed has no code. Nothing is left out without saying. */
  readonly problem: string | undefined;
}

/** "1-12" or "A1, A2, Patio": each table once. */
export function tableNames(typed: string): Tables {
  const names = new Set<string>();
  let problem: string | undefined;
  const add = (name: string) => {
    if (names.has(name)) return true;
    if (names.size >= MOST_TABLES) {
      problem = `At most ${MOST_TABLES} tables at a time. Print the rest afterwards.`;
      return false;
    }
    names.add(name);
    return true;
  };
  for (const part of typed.split(',')) {
    const range = /^\s*(\d{1,4})\s*-\s*(\d{1,4})\s*$/.exec(part);
    if (range) {
      const first = Number(range[1]);
      const last = Number(range[2]);
      if (first > last) problem = `Write ${last}-${first} rather than ${first}-${last}.`;
      for (let n = first; n <= last && add(String(n)); n += 1);
    } else {
      const name = plain(part);
      if (Array.from(name).length > LONGEST_NAME) {
        problem = `"${short(name)}..." is too long. Use ${LONGEST_NAME} letters at most.`;
      } else if (name) add(name);
    }
  }
  return { names: [...names], problem };
}
