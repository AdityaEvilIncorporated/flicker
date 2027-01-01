import { randomUUID } from 'node:crypto';
import { channel, type MenuCalls } from '@flicker/schemas';
import { and, asc, eq, inArray } from 'drizzle-orm';
import * as t from '../db/schema';
import { costOf } from '../rules';
import { itemsOf, lastPrices, lockStock, refuse, type Act, type Place } from './store';

const r = t.recipes;
const q = t.recipeParts;
export type Recipe = typeof r.$inferSelect;
export type Part = typeof q.$inferSelect;
type Menu = Pick<MenuCalls, 'readMenu'>;

/** What a recipe is for: a dish, or one variant of it when it has any. */
interface Dish {
  readonly id: string;
  readonly menuItemId: string;
  readonly name: string;
  readonly variantName: string | null;
  readonly soldBy: 'piece' | 'weight';
  readonly pricePaise: number;
}

/** Every dish that is on the menu now, sold in any way. Undefined while Menu does not answer. */
async function dishesOf(menu: Menu): Promise<Map<string, Dish & { category: string }> | undefined> {
  const dishes = new Map<string, Dish & { category: string }>();
  for (const way of channel.options) {
    const answer = await menu.readMenu({ channel: way });
    if (!answer.ok) return undefined;
    for (const { name: category, items } of answer.value.categories) {
      for (const { itemId, name, variants, soldBy, unitPaise } of items) {
        const all = [
          ...(unitPaise === null ? [] : [{ id: itemId, variantName: null, pricePaise: unitPaise }]),
          ...variants.map((v) => ({
            ...{ id: v.variantId, variantName: v.name, pricePaise: v.unitPaise },
          })),
        ];
        for (const one of all) {
          if (dishes.has(one.id)) continue;
          dishes.set(one.id, { ...one, menuItemId: itemId, name, soldBy, category });
        }
      }
    }
  }
  return dishes;
}

export async function partsOf({ tx, session }: Place, recipeIds?: readonly string[]) {
  if (recipeIds?.length === 0) return [];
  return tx
    .select()
    .from(q)
    .where(and(eq(q.tenantId, session.tenantId), recipeIds && inArray(q.recipeId, [...recipeIds])))
    .orderBy(asc(q.position));
}

/** The menu with what each dish uses, and what that costs going by the last purchases. */
export async function listRecipes(place: Place, menu: Menu) {
  const dishes = await dishesOf(menu);
  if (dishes === undefined) return { menuIsOn: false, dishes: [] };
  const parts = Map.groupBy(await partsOf(place), (one) => one.recipeId);
  const prices = await lastPrices(place);
  return {
    menuIsOn: true,
    dishes: [...dishes.values()].map((dish) => {
      const mine = parts.get(dish.id) ?? [];
      const costs = mine.map(({ itemId, amount }) => {
        const paid = prices.get(itemId);
        return paid && costOf(amount, paid);
      });
      return {
        ...dish,
        parts: mine.map(({ itemId, amount }) => ({ itemId, amount })),
        // Half a cost would only mislead.
        costPaise:
          costs.length === 0 || costs.includes(undefined)
            ? null
            : costs.reduce<number>((sum, one) => sum + (one ?? 0), 0),
      };
    }),
  };
}

/** From the next order on. An empty list takes the recipe away. */
export async function saveRecipe(
  act: Act,
  menu: Menu,
  id: string,
  parts: readonly { readonly itemId: string; readonly amount: number }[],
) {
  const dish = (await dishesOf(menu))?.get(id);
  if (dish === undefined) return refuse('dish_gone');
  await lockStock(act);
  const { tx, session, at } = act;
  const { tenantId } = session;
  const items = await itemsOf(
    act,
    parts.map((one) => one.itemId),
  );
  if ([...items.values()].some((one) => one.archivedAt !== null)) refuse('not_found');
  await tx.delete(q).where(and(eq(q.tenantId, tenantId), eq(q.recipeId, id)));
  if (parts.length === 0) {
    await tx.delete(r).where(and(eq(r.tenantId, tenantId), eq(r.id, id)));
  } else {
    const values = { menuItemId: dish.menuItemId, variantName: dish.variantName, updatedAt: at };
    await tx
      .insert(r)
      .values({ tenantId, id, ...values })
      .onConflictDoUpdate({ target: [r.tenantId, r.id], set: values });
    await tx.insert(q).values(
      parts.map(({ itemId, amount }, position) => ({
        ...{ tenantId, id: randomUUID(), recipeId: id, position, itemId, amount },
      })),
    );
  }
  await act.log({ action: 'stock.recipe_saved', recordId: id, details: { count: parts.length } });
  return { id };
}

export const recipesFor = async (
  { tx, session }: Place,
  menuItemIds: readonly string[],
): Promise<Recipe[]> =>
  menuItemIds.length === 0
    ? []
    : tx
        .select()
        .from(r)
        .where(and(eq(r.tenantId, session.tenantId), inArray(r.menuItemId, [...menuItemIds])));

/**
 * An order line names its variant without an id. After a rename no recipe has that name, so Menu is
 * asked which variant it is, and the new name is kept.
 */
export async function recipeOfVariant(
  { tx, session }: Place,
  menu: Menu,
  way: (typeof channel.options)[number],
  recipes: readonly Recipe[],
  menuItemId: string,
  variantName: string,
): Promise<Recipe | undefined> {
  const answer = await menu.readMenu({ channel: way });
  if (!answer.ok) return undefined;
  const dish = answer.value.categories
    .flatMap((one) => one.items)
    .find((one) => one.itemId === menuItemId);
  const variant = dish?.variants.find((one) => one.name === variantName);
  const recipe = recipes.find((one) => one.id === variant?.variantId);
  if (recipe === undefined) return undefined;
  await tx
    .update(r)
    .set({ variantName })
    .where(and(eq(r.tenantId, session.tenantId), eq(r.id, recipe.id)));
  return { ...recipe, variantName };
}
