import { priceForWeight } from '@flicker/money';
import type { ChosenItem, MenuCategory } from '@flicker/schemas';

/** What a chosen dish costs by the menu that this phone or till has. The server has the last word. */
export interface PricedHere {
  readonly name: string;
  readonly variantName: string | null;
  readonly choices: readonly { readonly name: string; readonly count: number }[];
  readonly linePaise: number;
  readonly taxClass: string;
}
export interface NotHere {
  readonly problem: 'not_on_menu' | 'sold_out' | 'bad_choice';
  /** Missing when the dish is not on this menu at all. */
  readonly name?: string;
}

/** The rules are those of the server's own pricing, so that both say the same. */
export function priceHere(
  categories: readonly MenuCategory[],
  chosen: ChosenItem,
): PricedHere | NotHere {
  const item = categories.flatMap((c) => c.items).find((i) => i.itemId === chosen.itemId);
  if (item === undefined) return { problem: 'not_on_menu' };
  const { name, taxClass } = item;
  const bad: NotHere = { problem: 'bad_choice', name };
  const { amount } = chosen;
  if ((item.soldBy === 'piece') !== (amount.unit === 'piece')) return bad;
  const variant = item.variants.find((v) => v.variantId === chosen.variantId);
  if (chosen.variantId !== null && variant === undefined) return bad;
  const base = variant?.unitPaise ?? item.unitPaise;
  if (base === null) return bad;

  const wanted = new Map(chosen.choices.map((c) => [c.choiceId, c.count]));
  const choices: { name: string; count: number }[] = [];
  let soldOut = item.soldOut || variant?.soldOut === true;
  let unitPaise = base;
  for (const group of item.groups) {
    let picked = 0;
    for (const choice of group.choices) {
      const count = wanted.get(choice.choiceId);
      if (count === undefined) continue;
      wanted.delete(choice.choiceId);
      picked += count;
      soldOut ||= choice.soldOut;
      unitPaise += count * choice.unitPaise;
      choices.push({ name: choice.name, count });
    }
    if (picked < group.min || picked > group.max) return bad;
  }
  if (wanted.size > 0) return bad;
  if (soldOut) return { problem: 'sold_out', name };
  return {
    name,
    variantName: variant?.name ?? null,
    choices,
    linePaise:
      amount.unit === 'piece' ? unitPaise * amount.count : priceForWeight(unitPaise, amount.grams),
    taxClass,
  };
}
