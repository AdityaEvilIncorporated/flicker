import type { Table } from './model';

/** Best first: the name itself, then its number ("4" is T4), then how it begins, then any part. */
export function findTables<T extends Pick<Table, 'name' | 'practice'>>(
  tables: readonly T[],
  text: string,
): T[] {
  const squash = (name: string) => name.toLowerCase().replace(/\s+/g, '');
  const wanted = squash(text);
  if (wanted === '') return [];
  const rank = (table: T) => {
    const name = squash(table.name);
    if (!name.includes(wanted)) return undefined;
    const digits = /\d+$/.exec(name)?.[0].replace(/^0+(?=\d)/, '');
    const own = name === wanted ? 0 : digits === wanted ? 1 : name.startsWith(wanted) ? 2 : 3;
    // A practice table never comes before a real one.
    return table.practice ? own + 4 : own;
  };
  return tables
    .flatMap((table) => {
      const at = rank(table);
      return at === undefined ? [] : [{ table, at }];
    })
    .sort((a, b) => a.at - b.at)
    .map(({ table }) => table);
}
