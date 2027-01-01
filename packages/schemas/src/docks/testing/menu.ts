import {
  menuCalls,
  type ChosenItem,
  type LineProblem,
  type MenuCategory,
  type MenuItem,
  type OutletPrices,
} from '../menu';
import type { PricedLine } from '../common';
import { makeFake, no, yes } from './fake';

const SOUTH_INDIAN = 'a1000000-0000-4000-8000-000000000001';
const GRILL = 'a1000000-0000-4000-8000-000000000002';

/** Made-up ids for the sample menu. */
export const sample = {
  dosa: 'a2000000-0000-4000-8000-000000000001',
  coffee: 'a2000000-0000-4000-8000-000000000002',
  coffeeSmall: 'a3000000-0000-4000-8000-000000000001',
  coffeeLarge: 'a3000000-0000-4000-8000-000000000002',
  tikka: 'a2000000-0000-4000-8000-000000000003',
  combo: 'a2000000-0000-4000-8000-000000000004',
  extras: 'a4000000-0000-4000-8000-000000000001',
  cheese: 'a5000000-0000-4000-8000-000000000001',
  chutney: 'a5000000-0000-4000-8000-000000000002',
  outlet: 'a6000000-0000-4000-8000-000000000001',
} as const;

/** A piece with extras, one with variants, one sold by weight, and a combo. */
export function sampleMenu(): MenuCategory[] {
  const plain = {
    description: null,
    photoUrl: null,
    diet: 'veg',
    soldBy: 'piece',
    variants: [],
    groups: [],
    parts: [],
    taxClass: 'gst_5',
    soldOut: false,
  } as const;
  return [
    {
      categoryId: SOUTH_INDIAN,
      name: 'South Indian',
      items: [
        {
          ...plain,
          variants: [],
          parts: [],
          itemId: sample.dosa,
          name: 'Masala Dosa',
          unitPaise: 12_000,
          groups: [
            {
              groupId: sample.extras,
              name: 'Extras',
              min: 0,
              max: 2,
              choices: [
                { choiceId: sample.cheese, name: 'Cheese', unitPaise: 3_000, soldOut: false },
                { choiceId: sample.chutney, name: 'Chutney', unitPaise: 0, soldOut: false },
              ],
            },
          ],
        },
        {
          ...plain,
          groups: [],
          parts: [],
          itemId: sample.coffee,
          name: 'Filter Coffee',
          unitPaise: null,
          variants: [
            { variantId: sample.coffeeSmall, name: 'Small', unitPaise: 3_000, soldOut: false },
            { variantId: sample.coffeeLarge, name: 'Large', unitPaise: 5_000, soldOut: false },
          ],
        },
        {
          ...plain,
          variants: [],
          groups: [],
          itemId: sample.combo,
          name: 'Dosa and Coffee',
          unitPaise: 14_000,
          parts: [
            { itemId: sample.dosa, categoryId: SOUTH_INDIAN, name: 'Masala Dosa', count: 1 },
            { itemId: sample.coffee, categoryId: SOUTH_INDIAN, name: 'Filter Coffee', count: 1 },
          ],
        },
      ],
    },
    {
      categoryId: GRILL,
      name: 'Grill',
      items: [
        {
          ...plain,
          variants: [],
          groups: [],
          parts: [],
          itemId: sample.tikka,
          name: 'Paneer Tikka',
          soldBy: 'weight',
          unitPaise: 90_000,
        },
      ],
    },
  ];
}

/** A pretend Menu with the same prices for dine-in, parcel and delivery, and no timed menus. */
export function fakeMenu(categories: MenuCategory[] = sampleMenu()) {
  const marks = new Map<string, number>();
  /** What the one pretend outlet has different. */
  const own = new Map<string, OutletPrices>();
  const leftOut = new Set<string>();
  const same = (paise: number): OutletPrices => ({
    pricePaise: paise,
    parcelPaise: null,
    deliveryPaise: null,
  });
  const pricedParts = (item: MenuItem) =>
    item.unitPaise === null
      ? item.variants.map((v) => ({ targetId: v.variantId, size: v.name, of: v }))
      : [{ targetId: item.itemId, size: null, of: item }];
  const findPriced = (targetId: string) => {
    for (const item of categories.flatMap((c) => c.items)) {
      const part = pricedParts(item).find((p) => p.targetId === targetId);
      if (part !== undefined) return { item, ...part };
    }
    return undefined;
  };

  const find = (itemId: string) => {
    for (const category of categories) {
      const item = category.items.find((i) => i.itemId === itemId);
      if (item) return { item, categoryId: category.categoryId };
    }
    return undefined;
  };

  /** The item itself, or the part of a combo that is out. */
  const soldOutPart = (item: MenuItem) =>
    item.soldOut ? item.itemId : item.parts.find((p) => find(p.itemId)?.item.soldOut)?.itemId;

  const priceOne = (chosen: ChosenItem): PricedLine | LineProblem => {
    const { lineId, amount } = chosen;
    const found = find(chosen.itemId);
    if (!found) return { lineId, problem: 'not_on_menu' };
    const { item, categoryId } = found;
    const bad = { lineId, problem: 'bad_choice' } as const;

    const variant = item.variants.find((v) => v.variantId === chosen.variantId);
    if ((chosen.variantId !== null || item.unitPaise === null) && !variant) return bad;
    if ((item.soldBy === 'piece') !== (amount.unit === 'piece')) return bad;

    const choices: PricedLine['choices'] = [];
    const out = [soldOutPart(item), variant?.soldOut && variant.variantId];
    for (const group of item.groups) {
      let count = 0;
      for (const choice of group.choices) {
        const wanted = chosen.choices.find((c) => c.choiceId === choice.choiceId);
        if (!wanted) continue;
        count += wanted.count;
        out.push(choice.soldOut && choice.choiceId);
        choices.push({ name: choice.name, count: wanted.count, unitPaise: choice.unitPaise });
      }
      if (count < group.min || count > group.max) return bad;
    }
    if (choices.length !== chosen.choices.length) return bad;
    const soldOutId = out.find((v) => typeof v === 'string');
    if (soldOutId) return { lineId, problem: 'sold_out', soldOutId };

    const unitPaise =
      (variant?.unitPaise ?? item.unitPaise ?? 0) +
      choices.reduce((sum, c) => sum + c.count * c.unitPaise, 0);
    return {
      lineId,
      itemId: item.itemId,
      categoryId,
      name: item.name,
      variantName: variant?.name ?? null,
      choices,
      parts: item.parts,
      amount,
      unitPaise,
      linePaise:
        amount.unit === 'piece'
          ? unitPaise * amount.count
          : Math.floor((unitPaise * amount.grams + 500) / 1000),
      taxClass: item.taxClass,
      note: chosen.note,
    };
  };

  const fake = makeFake(menuCalls, {
    readMenu: ({ channel }) =>
      yes({
        channel,
        categories: categories.map((category) => ({
          ...category,
          items: category.items.map((item) => ({
            ...structuredClone(item),
            soldOut: soldOutPart(item) !== undefined,
          })),
        })),
      }),

    priceItems: ({ items, agreed }) => {
      const lines: PricedLine[] = [];
      const problems: LineProblem[] = [];
      for (const chosen of items) {
        const line = priceOne(chosen);
        if ('problem' in line) {
          problems.push(line);
          continue;
        }
        const was = agreed.find((a) => a.lineId === line.lineId) ?? line;
        if (was.linePaise === line.linePaise && was.taxClass === line.taxClass) lines.push(line);
        else {
          problems.push({
            lineId: line.lineId,
            problem: 'price_changed',
            wasPaise: was.linePaise,
            nowPaise: line.linePaise,
            wasTaxClass: was.taxClass,
            nowTaxClass: line.taxClass,
          });
        }
      }
      if (problems.length > 0) {
        return no('items_refused', { problems });
      }
      return yes({ lines, totalPaise: lines.reduce((sum, l) => sum + l.linePaise, 0) });
    },

    markSoldOut: ({ targetId, soldOut, markedAt }) => {
      for (const { items } of categories) {
        for (const item of items) {
          const target =
            item.itemId === targetId
              ? item
              : (item.variants.find((v) => v.variantId === targetId) ??
                item.groups.flatMap((g) => g.choices).find((c) => c.choiceId === targetId));
          if (!target) continue;
          const time = Math.min(Date.parse(markedAt), Date.now());
          if (time >= (marks.get(targetId) ?? 0)) {
            target.soldOut = soldOut;
            marks.set(targetId, time);
          }
          return yes({ targetId, soldOut: target.soldOut });
        }
      }
      return no('not_found');
    },

    readOutletMenu: () =>
      yes({
        categories: categories.map(({ categoryId, name, items }) => ({
          categoryId,
          name,
          items: items.map((item) => ({
            itemId: item.itemId,
            name: item.name,
            diet: item.diet,
            soldBy: item.soldBy,
            channels: ['dine_in', 'parcel', 'delivery'],
            leftOut: leftOut.has(item.itemId),
            prices: pricedParts(item).map(({ targetId, size, of }) => ({
              targetId,
              size,
              shared: same(of.unitPaise ?? 0),
              own: own.get(targetId) ?? null,
            })),
          })),
        })),
      }),

    setOutletPrice: ({ targetId, prices }) => {
      if (findPriced(targetId) === undefined) return no('not_found');
      if (prices === null) own.delete(targetId);
      else own.set(targetId, prices);
      return yes({ targetId, prices });
    },

    setLeftOut: ({ itemId, leftOut: out }) => {
      if (find(itemId) === undefined) return no('not_found');
      if (out) leftOut.add(itemId);
      else leftOut.delete(itemId);
      return yes({ itemId, leftOut: out });
    },

    readOwnPrices: ({ targetId }) => {
      const found = findPriced(targetId);
      if (found === undefined) return no('not_found');
      const there = own.get(targetId);
      return yes({
        itemId: found.item.itemId,
        name: found.item.name,
        size: found.size,
        soldBy: found.item.soldBy,
        shared: same(found.of.unitPaise ?? 0),
        outlets: there === undefined ? [] : [{ outletId: sample.outlet, own: there }],
      });
    },

    pushPrice: ({ targetId, was, prices, replace }) => {
      const found = findPriced(targetId);
      if (found === undefined) return no('not_found');
      if (found.of.unitPaise !== was.pricePaise) return no('changed_by_someone');
      found.of.unitPaise = prices.pricePaise;
      if (replace.length > 0) own.delete(targetId);
      return yes({ targetId, prices, replaced: replace.map((r) => r.outletId) });
    },
  });

  return {
    ...fake,
    /** Changes the menu, as a manager would between two calls. */
    edit(itemId: string, changes: Partial<MenuItem>) {
      const found = find(itemId);
      if (!found) throw new Error('No such item on this menu');
      Object.assign(found.item, changes);
    },
  };
}
