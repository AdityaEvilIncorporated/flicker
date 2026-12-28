import { randomUUID } from 'node:crypto';
import {
  MAX_CHOICES,
  MAX_GROUPS,
  MAX_SIZES,
  nameKey,
  type ImportInput,
  type ImportRow,
  type PriceSet,
} from './input';
import { combosWith, toDraft, type ItemDraft } from './items';
import type { Item, Menu } from './store';

/** What keeps a row from being saved. With any of these, nothing of the file is. */
export type ImportProblem = {
  readonly line: number;
  readonly problem:
    /** The same item and size is there twice. */
    | 'repeated'
    /** Rows of one item do not agree on how it is sold, its diet, its tax or an add-on's price. */
    | 'rows_disagree'
    /** The item has sizes, in the file or on the menu, and this row does not name one. */
    | 'needs_size'
    /** A new item without a diet or tax, and the person did not choose one for all. */
    | 'no_diet'
    | 'no_tax'
    /** Two taxes on the menu have this rate, with and without the tax in the price. */
    | 'unclear_tax'
    /** An item sold by weight cannot have add-ons that cost extra. */
    | 'paid_addon_by_weight'
    /** Two items on the menu have this name, so the row could mean either. */
    | 'two_on_menu'
    | 'is_combo'
    /** A combo contains it, so it cannot become an item sold by weight. */
    | 'used_in_combo'
    | 'too_many_sizes_or_addons';
};

/** One row of "check what will change". A tax is its class code, such as `gst_5`. */
export interface ImportLine {
  readonly itemId: string;
  readonly variantId: string | null;
  readonly category: string;
  readonly item: string;
  readonly variant: string;
}
interface Facts extends PriceSet {
  readonly soldBy: Item['soldBy'];
  readonly diet: Item['diet'];
  readonly taxClass: string;
}
export interface ImportPlan {
  readonly problems: readonly ImportProblem[];
  readonly newCategories: readonly { readonly id: string; readonly name: string }[];
  readonly newTaxes: readonly { readonly id: string; readonly taxClass: string }[];
  /** New items, and new sizes of an item that is there: its `itemId` is then on the menu already. */
  readonly added: readonly (ImportLine & { readonly now: Facts })[];
  readonly changed: readonly (ImportLine & { readonly was: Facts; readonly now: Facts })[];
  /** Items whose one price goes away, because the file gives them sizes. */
  readonly replaced: readonly (ImportLine & { readonly was: PriceSet })[];
  /** Items whose add-ons change, in each group that has the name. Those are not in `changed` unless a price does too. */
  readonly addons: readonly {
    readonly itemId: string;
    readonly item: string;
    readonly group: string;
    readonly name: string;
    readonly wasPaise: number | null;
    readonly nowPaise: number;
  }[];
  readonly unchanged: number;
  /** On the menu but not in the file. Combos never are: a file cannot hold one. */
  readonly notInFile: readonly (ImportLine & PriceSet)[];
  /** The items to save, whole. */
  readonly drafts: readonly ItemDraft[];
}

const ADDONS = 'Add-ons';
const keyOf = (...names: string[]) => names.map(nameKey).join('\u0000');

/** A row's prices. What the file leaves blank stays as it is. */
function pricesOf(row: ImportRow, now?: PriceSet): PriceSet {
  return {
    pricePaise: row.pricePaise,
    parcelPaise: row.parcelPaise ?? now?.parcelPaise ?? null,
    deliveryPaise: row.deliveryPaise ?? now?.deliveryPaise ?? null,
  };
}

/** The one value the rows give, null when none does, or undefined when they disagree. */
function agreed<T>(values: readonly (T | null)[]): T | null | undefined {
  const given = new Set(values.filter((v) => v !== null));
  return given.size > 1 ? undefined : ([...given][0] ?? null);
}

/**
 * Works out what a file would do to the menu. The preview and the saving both use this, so what the
 * person sees is what happens. New ids are made here and differ each time.
 */
export function planImport(
  menu: Menu,
  { rows, defaults }: ImportInput,
  leftOut: readonly { category: string; item: string; variant: string }[] = [],
): ImportPlan {
  const problems: ImportProblem[] = [];
  const newCategories = new Map<string, { id: string; name: string }>();
  const newTaxes = new Map<string, { id: string; taxClass: string }>();
  const added: (ImportLine & { now: Facts })[] = [];
  const changed: (ImportLine & { was: Facts; now: Facts })[] = [];
  const replaced: ImportPlan['replaced'][number][] = [];
  const addons: ImportPlan['addons'][number][] = [];
  const drafts: ItemDraft[] = [];
  let unchanged = 0;

  const categoryIds = new Map(menu.categories.map((c) => [nameKey(c.name), c.id]));
  const categoryNames = new Map(menu.categories.map((c) => [c.id, c.name]));
  const taxClasses = new Map(menu.taxes.map((x) => [x.id, x.taxClass]));
  const onMenu = new Map<string, Item[]>();
  for (const item of menu.items) {
    const key = keyOf(categoryNames.get(item.categoryId) ?? '', item.name);
    onMenu.set(key, [...(onMenu.get(key) ?? []), item]);
  }

  const files = new Map<string, ImportRow[]>();
  for (const row of rows) {
    const key = keyOf(row.category, row.item);
    const list = files.get(key);
    if (list === undefined) files.set(key, [row]);
    else list.push(row);
  }

  /** The tax with this rate, a new one, or undefined when it could be two. */
  const taxFor = (percent: number, item: Item | undefined): string | undefined => {
    const code = `gst_${percent}`;
    const same = menu.taxes.filter((x) => x.taxClass === code || x.taxClass === `${code}_incl`);
    const chosen =
      same.find((x) => x.id === item?.taxId) ?? same.find((x) => x.id === defaults.taxId);
    if (chosen !== undefined) return chosen.id;
    if (same.length > 1) {
      // Two taxes of one class charge the same. One with the tax in the price does not.
      if (new Set(same.map((x) => x.taxClass)).size > 1) return undefined;
    }
    if (same[0] !== undefined) return same[0].id;
    const made = newTaxes.get(code) ?? { id: randomUUID(), taxClass: code };
    newTaxes.set(code, made);
    taxClasses.set(made.id, code);
    return made.id;
  };

  for (const [key, own] of files) {
    const first = own[0];
    if (first === undefined) continue;
    const before = problems.length;
    const problem = (kind: ImportProblem['problem'], at: readonly ImportRow[] = own) =>
      problems.push(...at.map(({ line }) => ({ line, problem: kind })));

    const found = onMenu.get(key) ?? [];
    const item = found[0];
    if (found.length > 1) problem('two_on_menu');
    if (item !== undefined && item.parts.length > 0) problem('is_combo');

    const bySize = new Map<string, ImportRow[]>();
    for (const row of own) {
      const size = nameKey(row.variant);
      const same = bySize.get(size);
      if (same === undefined) bySize.set(size, [row]);
      else same.push(row);
    }
    // Said before anything else is worked out, or one file could keep the server busy for long.
    if (bySize.size > MAX_SIZES) {
      problem('too_many_sizes_or_addons');
      continue;
    }
    for (const same of bySize.values()) if (same.length > 1) problem('repeated', same);
    const sized = bySize.size > 1 || !bySize.has('');
    if ((sized || (item !== undefined && item.variants.length > 0)) && bySize.has('')) {
      problem('needs_size', bySize.get(''));
    }

    const soldBy = agreed(own.map((r) => r.soldBy));
    const givenDiet = agreed(own.map((r) => r.diet));
    const percent = agreed(own.map((r) => r.gstPercent));
    if (soldBy === undefined || givenDiet === undefined || percent === undefined) {
      problem('rows_disagree');
    }
    const diet = givenDiet ?? item?.diet ?? defaults.diet;
    if (diet === null && givenDiet !== undefined) problem('no_diet');
    const taxId =
      percent === null || percent === undefined
        ? (item?.taxId ?? defaults.taxId)
        : taxFor(percent, item);
    if (percent === undefined) {
      // The rows disagree, which is said above.
    } else if (taxId === undefined) problem('unclear_tax');
    else if (taxId === null || !taxClasses.has(taxId)) problem('no_tax');

    const extras = new Map<string, { name: string; pricePaise: number }>();
    for (const row of own) {
      let differs = false;
      for (const addon of row.addons) {
        const name = nameKey(addon.name);
        const known = extras.get(name);
        if (known !== undefined && known.pricePaise !== addon.pricePaise) differs = true;
        extras.set(name, addon);
      }
      if (differs) problem('rows_disagree', [row]);
    }

    let categoryId = categoryIds.get(nameKey(first.category));
    if (categoryId === undefined) {
      categoryId = randomUUID();
      categoryIds.set(nameKey(first.category), categoryId);
      newCategories.set(categoryId, { id: categoryId, name: first.category });
    }
    if (problems.length > before || !soldBy || !diet || !taxId) continue;

    const saved = item === undefined ? undefined : toDraft(item);
    const variants = [...(saved?.variants ?? [])];
    const lines: { row: ImportRow; variantId: string | null; was: PriceSet | null }[] = [];
    for (const row of own) {
      if (!sized) {
        lines.push({ row, variantId: null, was: saved?.prices ?? null });
        continue;
      }
      const at = variants.findIndex((v) => nameKey(v.name) === nameKey(row.variant));
      const was = variants[at];
      const next = {
        id: was?.id ?? randomUUID(),
        name: was?.name ?? row.variant,
        ...pricesOf(row, was),
      };
      if (was === undefined) variants.push(next);
      else variants[at] = next;
      lines.push({
        row,
        variantId: next.id,
        was: was ?? null,
      });
    }

    const groups = (saved?.groups ?? []).map((g) => ({ ...g, choices: [...g.choices] }));
    const id = item?.id ?? randomUUID();
    const changedAddons: ImportPlan['addons'][number][] = [];
    const placesOf = new Map<string, { group: (typeof groups)[number]; at: number }[]>();
    for (const group of groups) {
      for (const [at, { name }] of group.choices.entries()) {
        const places = placesOf.get(nameKey(name));
        if (places === undefined) placesOf.set(nameKey(name), [{ group, at }]);
        else places.push({ group, at });
      }
    }
    const said = { itemId: id, item: item?.name ?? first.item };
    for (const [key, extra] of extras) {
      const { pricePaise: nowPaise } = extra;
      const places = placesOf.get(key) ?? [];
      // The file does not name a group, so its price is for all that have this add-on.
      for (const { group, at } of places) {
        const was = group.choices[at];
        if (was === undefined || was.pricePaise === nowPaise) continue;
        changedAddons.push({
          ...said,
          group: group.name,
          name: was.name,
          wasPaise: was.pricePaise,
          nowPaise,
        });
        group.choices[at] = { ...was, pricePaise: nowPaise };
      }
      if (places.length > 0) continue;
      const choice = { id: randomUUID(), ...extra };
      const existing = groups.find((g) => nameKey(g.name) === nameKey(ADDONS));
      changedAddons.push({
        ...said,
        group: existing?.name ?? ADDONS,
        name: extra.name,
        wasPaise: null,
        nowPaise,
      });
      if (existing === undefined) {
        groups.push({ id: randomUUID(), name: ADDONS, min: 0, max: 1, choices: [choice] });
      } else {
        existing.choices.push(choice);
        // One more to pick from, so one more may be picked.
        existing.max = Math.min(50, existing.max + 1);
      }
    }
    if (
      variants.length > MAX_SIZES ||
      groups.length > MAX_GROUPS ||
      groups.some((g) => g.choices.length > MAX_CHOICES)
    ) {
      problem('too_many_sizes_or_addons');
      continue;
    }
    if (soldBy === 'weight' && groups.some((g) => g.choices.some((c) => c.pricePaise > 0))) {
      problem('paid_addon_by_weight');
      continue;
    }
    if (soldBy === 'weight' && combosWith(menu, id).length > 0) {
      problem('used_in_combo');
      continue;
    }

    const draft: ItemDraft = {
      photoId: null,
      description: null,
      channels: ['dine_in', 'parcel', 'delivery'],
      parts: [],
      ...saved,
      id,
      categoryId,
      taxId,
      name: item?.name ?? first.item,
      diet,
      soldBy,
      prices: sized ? null : pricesOf(first, saved?.prices ?? undefined),
      variants,
      groups,
    };
    const nowClass = taxClasses.get(taxId) ?? '';
    const facts = { soldBy, diet, taxClass: nowClass };
    const wasFacts = item && {
      soldBy: item.soldBy,
      diet: item.diet,
      taxClass: taxClasses.get(item.taxId) ?? '',
    };
    let touched = item === undefined || changedAddons.length > 0;
    for (const { row, variantId, was } of lines) {
      const line = {
        itemId: id,
        variantId,
        category: categoryNames.get(categoryId) ?? first.category,
        item: draft.name,
        variant: variants.find((v) => v.id === variantId)?.name ?? '',
      };
      const now = { ...pricesOf(row, was ?? undefined), ...facts };
      if (was === null || wasFacts === undefined) {
        added.push({ ...line, now });
        touched = true;
        continue;
      }
      const old: Facts = {
        pricePaise: was.pricePaise,
        parcelPaise: was.parcelPaise,
        deliveryPaise: was.deliveryPaise,
        ...wasFacts,
      };
      if (
        old.pricePaise === now.pricePaise &&
        old.parcelPaise === now.parcelPaise &&
        old.deliveryPaise === now.deliveryPaise &&
        old.soldBy === now.soldBy &&
        old.diet === now.diet &&
        old.taxClass === now.taxClass
      ) {
        unchanged += 1;
      } else {
        changed.push({ ...line, was: old, now });
        touched = true;
      }
    }
    if (sized && saved?.prices) {
      const category = categoryNames.get(categoryId) ?? first.category;
      replaced.push({ ...said, category, variantId: null, variant: '', was: saved.prices });
    }
    addons.push(...changedAddons);
    if (touched) drafts.push(draft);
  }

  const inFile = new Set([...rows, ...leftOut].map((r) => keyOf(r.category, r.item)));
  const sizesInFile = new Set(
    [...rows, ...leftOut].map((r) => keyOf(r.category, r.item, r.variant)),
  );
  const notInFile: (ImportLine & PriceSet)[] = [];
  for (const item of menu.items) {
    if (item.archived || item.parts.length > 0) continue;
    const category = categoryNames.get(item.categoryId) ?? '';
    const line = { itemId: item.id, category, item: item.name };
    if (!inFile.has(keyOf(category, item.name))) {
      const from = item.prices ?? item.variants[0];
      if (from === undefined) continue;
      const { pricePaise, parcelPaise, deliveryPaise } = from;
      notInFile.push({
        ...line,
        variantId: null,
        variant: '',
        pricePaise,
        parcelPaise,
        deliveryPaise,
      });
      continue;
    }
    for (const v of item.variants) {
      if (sizesInFile.has(keyOf(category, item.name, v.name))) continue;
      const { pricePaise, parcelPaise, deliveryPaise } = v;
      notInFile.push({
        ...line,
        variantId: v.id,
        variant: v.name,
        pricePaise,
        parcelPaise,
        deliveryPaise,
      });
    }
  }

  const used = new Set(drafts.map((d) => d.categoryId));
  return {
    problems,
    newCategories: [...newCategories.values()].filter((c) => used.has(c.id)),
    newTaxes: [...newTaxes.values()].filter((x) => drafts.some((d) => d.taxId === x.id)),
    added,
    changed,
    replaced,
    addons,
    unchanged,
    notInFile,
    drafts,
  };
}
