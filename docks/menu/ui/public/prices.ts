import type { PublicItem } from '../../client/public-menu';
import { money } from './order';

/** The price of eating here, or of taking away for what is only sold so. */
export function priceText(item: PublicItem): string {
  const prices = (item.variants.length > 0 ? item.variants : [item]).flatMap((p) => {
    const paise = p.price ?? p.parcel;
    return paise === null ? [] : [paise];
  });
  if (prices.length === 0) return '';
  const low = Math.min(...prices);
  const from = prices.some((p) => p !== low) ? 'From ' : '';
  return `${from}${money(low)}${item.unit === 'weight' ? ' a kg' : ''}`;
}

export const takeawayOnly = (item: PublicItem) =>
  (item.variants.length > 0 ? item.variants : [item]).every((p) => p.price === null);
