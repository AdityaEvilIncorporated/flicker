/** From the person's own file to the rows the server takes. Pure, so that it is tested. */
import type { CheckedRow } from '@flicker/menu-import/rows';
import { nameKey, type Diet } from './model';

/** One row as `POST /import` takes it. */
export interface ImportRow {
  line: number;
  category: string;
  item: string;
  variant: string;
  soldBy: 'piece' | 'weight';
  pricePaise: number;
  parcelPaise: number | null;
  deliveryPaise: number | null;
  diet: Diet | null;
  gstPercent: number | null;
  addons: { name: string; pricePaise: number }[];
}

/** Which item a row or a preview line is about. */
export const itemKey = (category: string, item: string) =>
  `${nameKey(category)}\u0000${nameKey(item)}`;

/**
 * The rows that passed every check. A cell the file leaves empty stays empty, so that it changes
 * nothing: the check's own guess at a GST rate is not sent. `gstFor` holds the rates the person
 * chose for new items, by line.
 */
export function toImportRows(
  rows: readonly CheckedRow[],
  gstFor: ReadonlyMap<number, number> = new Map(),
): ImportRow[] {
  return rows.flatMap(({ entry, gst_rate }) => {
    if (!entry) return [];
    return [
      {
        line: entry.line,
        category: entry.category,
        item: entry.item,
        variant: entry.variant,
        soldBy: entry.unit === 'kg' ? ('weight' as const) : ('piece' as const),
        pricePaise: entry.pricePaise,
        parcelPaise: entry.parcelPricePaise,
        deliveryPaise: entry.deliveryPricePaise,
        diet: entry.veg === 'non-veg' ? ('non_veg' as const) : entry.veg,
        gstPercent: gst_rate.trim() !== '' ? entry.gstPercent : (gstFor.get(entry.line) ?? null),
        addons: entry.addons,
      },
    ];
  });
}

/** Rows that are in the file but will not be saved, so they are not offered for archiving. */
export const leftOutOf = (
  rows: readonly { category: string; item: string; variant: string }[],
): { category: string; item: string; variant: string }[] =>
  rows.map(({ category, item, variant }) => ({ category, item, variant }));
