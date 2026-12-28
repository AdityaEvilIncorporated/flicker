/** What a new file would change in the current menu. Nothing is changed here. */
import { rowKey, type CheckedRow, type MenuEntry } from './menu-rows.ts';

export type CurrentItem = Pick<
  MenuEntry,
  | 'category'
  | 'item'
  | 'variant'
  | 'unit'
  | 'pricePaise'
  | 'parcelPricePaise'
  | 'deliveryPricePaise'
>;

export interface Comparison<T extends CurrentItem> {
  added: MenuEntry[];
  priceChanged: { current: T; next: MenuEntry }[];
  unchanged: T[];
  notInFile: T[];
}

/**
 * Rows match on category, item and variant, ignoring case and extra spaces. A parcel or delivery
 * price the file leaves blank is not a change. An item whose row has a problem is in the file, so
 * it is never reported as missing.
 */
export function compareMenu<T extends CurrentItem>(
  current: T[],
  rows: CheckedRow[],
): Comparison<T> {
  const byKey = new Map(current.map((c) => [rowKey(c), c]));
  const out: Comparison<T> = { added: [], priceChanged: [], unchanged: [], notInFile: [] };
  const inFile = new Set<string>();
  for (const row of rows) {
    const id = rowKey(row);
    inFile.add(id);
    const next = row.entry;
    if (!next) continue;
    const now = byKey.get(id);
    if (!now) out.added.push(next);
    else if (
      now.unit !== next.unit ||
      now.pricePaise !== next.pricePaise ||
      (next.parcelPricePaise !== null && next.parcelPricePaise !== now.parcelPricePaise) ||
      (next.deliveryPricePaise !== null && next.deliveryPricePaise !== now.deliveryPricePaise)
    ) {
      out.priceChanged.push({ current: now, next });
    } else out.unchanged.push(now);
  }
  out.notInFile = current.filter((c) => !inFile.has(rowKey(c)));
  return out;
}
