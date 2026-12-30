import type { ChosenItem } from '@flicker/schemas';
import type { ServerError } from '@flicker/dock-sdk/ui';
import { priceHere } from '../price';
import { problemText, reasonOf, type Cart, type CartItem, type DinerMenu } from './data';

/**
 * What a phone did to the cart that the server has not heard of yet, one entry for each dish, in the
 * order it was done. `null` takes the dish out. Sent again later under the same line ids, so nothing
 * is there twice, also when a waiter has read the dishes from a code in between.
 */
export type Edits = readonly { readonly lineId: string; readonly item: ChosenItem | null }[];

export type CartMethod = 'POST' | 'PATCH' | 'DELETE';
const ITEM_PATH = /^\/cart\/items(?:\/([^/]+))?$/;
export const isCartItemPath = (path: string) => ITEM_PATH.test(path);

const chosen = (item: CartItem): ChosenItem => ({
  lineId: item.lineId,
  itemId: item.itemId,
  variantId: item.variantId,
  choices: item.choices.map(({ choiceId, count }) => ({ choiceId, count })),
  amount: item.amount as ChosenItem['amount'],
  note: item.note,
});
export const chosenItems = (cart: Cart): ChosenItem[] => cart.items.map(chosen);

/** Adds a change to those waiting. `cart` is what the person sees, with the earlier ones in it. */
export function addEdit(
  edits: Edits,
  cart: Cart,
  path: string,
  method: CartMethod,
  body: unknown,
): Edits {
  const put = (lineId: string, item: ChosenItem | null) =>
    edits.some((e) => e.lineId === lineId)
      ? edits.map((e) => (e.lineId === lineId ? { lineId, item } : e))
      : [...edits, { lineId, item }];
  if (method === 'POST') {
    const { item } = body as { item: ChosenItem };
    return put(item.lineId, item);
  }
  const lineId = ITEM_PATH.exec(path)?.[1] ?? '';
  if (method === 'DELETE') return put(lineId, null);
  const now = cart.items.find((i) => i.lineId === lineId);
  if (now === undefined) return edits;
  return put(lineId, { ...chosen(now), ...(body as Partial<ChosenItem>) });
}

/** The cart as this phone knows it, priced from the menu it loaded. */
export function withEdits(cart: Cart, edits: Edits, menu: DinerMenu): Cart {
  if (edits.length === 0) return cart;
  const price = (item: ChosenItem) => {
    const priced = priceHere(menu.categories, item);
    return 'problem' in priced ? null : priced;
  };
  const known = new Set(cart.items.map((i) => i.lineId));
  const items = [
    ...cart.items.flatMap((item): CartItem[] => {
      const edit = edits.find((e) => e.lineId === item.lineId);
      if (edit?.item === null) return [];
      if (edit === undefined) return [{ ...item, price: item.price ?? price(chosen(item)) }];
      return [{ ...edit.item, addedByMe: item.addedByMe, price: price(edit.item) }];
    }),
    ...edits.flatMap(({ lineId, item }): CartItem[] =>
      item === null || known.has(lineId) ? [] : [{ ...item, addedByMe: true, price: price(item) }],
    ),
  ];
  const totalPaise = items.reduce((sum, i) => sum + (i.price?.linePaise ?? 0), 0);
  return { ...cart, items, totalPaise };
}

/**
 * What to tell the diner when the server refused a change that was made without internet. Nothing if
 * they have what they wanted: the dish they took out is not there. A dish that was ordered just as
 * they had it is no refusal, so a normal scan stays quiet.
 */
export function lateText(
  error: ServerError,
  item: ChosenItem | null,
  nameOf: (itemId: string) => string,
): string | undefined {
  if (reasonOf(error) === 'already_sent') {
    const itemId = item?.itemId ?? (error.body as { itemId?: string }).itemId;
    const name = itemId === undefined ? 'A dish' : nameOf(itemId);
    return `${name} was ordered before your change arrived. Check your orders, and ask your waiter to change it.`;
  }
  if (error.status !== 404)
    return `${item ? nameOf(item.itemId) : 'A dish'}: ${problemText(error)}`;
  return item === null
    ? undefined
    : `${nameOf(item.itemId)}: someone at your table took it out of the cart.`;
}

const keyOf = (visitId: string) => `flicker.qr.cart.${visitId}`;

/** Kept for this tab, so that a page loaded again still has them. */
export function readEdits(visitId: string): Edits {
  try {
    const kept = JSON.parse(sessionStorage.getItem(keyOf(visitId)) ?? '[]') as unknown;
    return Array.isArray(kept) ? (kept as Edits) : [];
  } catch {
    return [];
  }
}
export function keepEdits(visitId: string, edits: Edits): void {
  try {
    if (edits.length === 0) sessionStorage.removeItem(keyOf(visitId));
    else sessionStorage.setItem(keyOf(visitId), JSON.stringify(edits));
  } catch {
    // Private browsing: they last as long as the page.
  }
}
