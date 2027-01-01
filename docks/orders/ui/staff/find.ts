import type { MenuItem } from './model';

/** How well a name fits what was typed: 0 is best. Undefined: it does not. */
function fit(name: string, wanted: string): number | undefined {
  const lower = name.toLowerCase();
  if (lower.startsWith(wanted)) return 0;
  const words = lower.split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean);
  if (words.some((w) => w.startsWith(wanted))) return 1;
  if (lower.includes(wanted)) return 2;
  // "md" is a masala dosa.
  const initials = words.map((w) => [...w][0]).join('');
  return wanted.length > 1 && initials.startsWith(wanted) ? 3 : undefined;
}

function search(items: readonly MenuItem[], wanted: string): MenuItem[] {
  return items
    .flatMap((item) => {
      const rank = fit(item.name, wanted);
      return rank === undefined ? [] : [{ item, rank: rank + (item.soldOut ? 4 : 0) }];
    })
    .sort((a, b) => a.rank - b.rank)
    .map(({ item }) => item);
}

/**
 * The items that fit, the best first. "3 dosa" is three of them, unless something on the menu has
 * that in its own name, such as 7 Up.
 */
export function findItems(
  items: readonly MenuItem[],
  text: string,
): { found: readonly MenuItem[]; count: number } {
  const wanted = text.trim().toLowerCase();
  if (wanted === '') return { found: items, count: 1 };
  const found = search(items, wanted);
  const many = /^([1-9]\d?)\s*[x×*]?\s+(\S.*)$/.exec(wanted);
  if (found.length > 0 || !many) return { found, count: 1 };
  return { found: search(items, many[2] ?? ''), count: Number(many[1]) };
}
