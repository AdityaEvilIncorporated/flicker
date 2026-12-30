import { callServer, ServerError } from '@flicker/dock-sdk/ui';
import { formatPaise, priceForWeight } from '@flicker/money';
import type { MenuCategory, MenuItem, OrderStage, ItemState } from '@flicker/schemas';
import type { Change, Dispute } from '../changes';

/** What the diner routes of this dock answer. Prices are in paise and come from the server. */
export interface DinerMenu {
  readonly categories: readonly MenuCategory[];
}

export interface Amount {
  readonly unit: 'piece' | 'gram';
  readonly count?: number;
  readonly grams?: number;
}

export interface CartItem {
  readonly lineId: string;
  readonly itemId: string;
  readonly variantId: string | null;
  readonly choices: readonly { readonly choiceId: string; readonly count: number }[];
  readonly amount: Amount;
  readonly note: string | null;
  readonly addedByMe: boolean;
  readonly price: {
    readonly name: string;
    readonly variantName: string | null;
    readonly choices: readonly { readonly name: string; readonly count: number }[];
    readonly linePaise: number;
    readonly taxClass: string;
  } | null;
}

export interface Cart {
  readonly cartId: string | null;
  readonly placeName: string | null;
  readonly version: number;
  readonly items: readonly CartItem[];
  readonly totalPaise: number;
}

export interface OrderLine {
  readonly lineId: string;
  readonly name: string;
  readonly variantName: string | null;
  readonly amount: Amount;
  readonly linePaise: number;
  readonly taxClass: string;
  readonly cancelled: { readonly at: string } | null;
  readonly state: ItemState | null;
}

export interface Order {
  readonly orderId: string;
  readonly status: 'waiting' | 'accepted' | 'rejected' | 'withdrawn';
  readonly stage: OrderStage;
  readonly totalPaise: number;
  readonly rejectReason: string | null;
  readonly sentAt: string;
  readonly lines: readonly OrderLine[];
  /** What staff asked to change, and what was answered. */
  readonly changes: readonly Change[];
  readonly disputes: readonly Dispute[];
}

/** Whether new orders are stopped for now, and how long food takes, if the restaurant says. */
export interface Service {
  /** Our team has turned off ordering in the app. Calls and orders already sent go on. */
  readonly off: boolean;
  readonly paused: boolean;
  readonly waitMinutes: number | null;
}

export const CALL_REASONS = {
  water: 'Water',
  order_help: 'Help with ordering',
  bill: 'The bill',
  clean: 'Clean the table',
  other: 'Something else',
} as const;
export type CallReason = keyof typeof CALL_REASONS;

export interface Call {
  readonly callId: string;
  readonly reason: CallReason;
  readonly note: string | null;
  readonly openedAt: string;
  readonly taken: boolean;
  /** For a taken call: seconds until the same may be asked again. */
  readonly againInSeconds: number | null;
}

/** All of a diner's page that can change, in one answer. */
export interface DinerState {
  /** The code is only to try things out. */
  readonly practice?: boolean;
  readonly cart: Cart;
  readonly orders: readonly Order[];
  readonly service: Service;
  readonly calls: readonly Call[];
}

/** Sent and not yet on the table. */
export const underway = ({ status, stage }: Order) =>
  status === 'waiting' ||
  (status === 'accepted' && !['served', 'collected', 'cancelled'].includes(stage));

/** What the menu says about ordering on WhatsApp. It is asked by address: no dock imports another. */
interface WhatsappOrders {
  readonly whatsapp: string | null;
  readonly orders?: { readonly table: boolean };
}

/** Whether a table's orders can go to WhatsApp here. Without a number there is nowhere to send. */
export async function takesWhatsapp(code: string, signal: AbortSignal): Promise<boolean> {
  const menu = await callServer<WhatsappOrders>(
    `/api/public/${encodeURIComponent(code)}/docks/menu`,
    { signal, quiet: true },
  );
  return menu.whatsapp !== null && menu.orders?.table === true;
}

/** The menu page of this table, where an order can be written for WhatsApp. */
export const tablePage = (code: string, table: string) =>
  `#/d/menu/view/${encodeURIComponent(code)}/t/${encodeURIComponent(table)}`;

export const GRAM_STEP = 250;
export const MAX_PIECES = 50;
export const MAX_GRAMS = 10_000;

/** Rupees without ".00", which a menu does not need. */
export const money = (paise: number) => formatPaise(paise).replace(/\.00$/, '');

export const grams = (g: number) => (g >= 1000 ? `${g / 1000} kg` : `${g} g`);

export const amountText = (a: Amount) =>
  a.unit === 'gram' ? grams(a.grams ?? 0) : `${a.count ?? 1} ×`;

/** Until there is billing, a price says whether tax is in it. */
export function taxWord(classes: readonly string[]): string {
  if (classes.length === 0) return 'before tax';
  const noTax = classes.filter((c) => c === 'exempt').length;
  if (noTax === classes.length) return 'no tax';
  const included = classes.filter((c) => c.endsWith('_incl')).length;
  if (included + noTax === classes.length) return 'tax included';
  return included > 0 ? 'some tax not included' : 'before tax';
}

export function priceText(item: MenuItem): string {
  const prices =
    item.variants.length > 0
      ? item.variants.map((v) => v.unitPaise)
      : item.unitPaise === null
        ? []
        : [item.unitPaise];
  if (prices.length === 0) return '';
  const low = Math.min(...prices);
  const from = prices.some((p) => p !== low) ? 'From ' : '';
  return `${from}${money(low)}${item.soldBy === 'weight' ? ' a kg' : ''}`;
}

/** What the sheet shows before adding. The server works the price out again. */
export function sheetTotal(
  item: MenuItem,
  unitPaise: number,
  extras: number,
  quantity: number,
): number {
  return item.soldBy === 'weight'
    ? priceForWeight(unitPaise, quantity)
    : (unitPaise + extras) * quantity;
}

export const clock = new Intl.DateTimeFormat('en-IN', {
  hour: 'numeric',
  minute: '2-digit',
  timeZone: 'Asia/Kolkata',
});

/** The reason the dock gave for refusing, if it gave one. */
export const reasonOf = (error: unknown): string | undefined =>
  error instanceof ServerError
    ? (error.body as { reason?: string } | undefined)?.reason
    : undefined;

/** Someone answered the same question a moment earlier. */
const DECIDED = {
  agreed: 'Someone at your table has already said OK.',
  declined: 'Someone at your table has already said no.',
  confirmed_at_table: 'Your waiter has already confirmed this with your table.',
  withdrawn: 'Your waiter took this change back.',
  closed: 'This is over. Look at the order again.',
} as const;

export function problemText(error: unknown): string {
  if (!(error instanceof ServerError)) return 'That did not work. Try again.';
  if (error.status === 0) return 'No internet. Try again, or tell your waiter.';
  if (error.code === 'ITEMS_REFUSED') {
    return 'Something here is sold out or has changed. Remove it and choose again.';
  }
  switch (reasonOf(error)) {
    case 'cart_changed':
      return 'The cart changed just now. Check it, then try again.';
    case 'cart_empty':
      return 'The cart is empty. It may already have been sent.';
    case 'cart_full':
      return 'The cart is full. Send it first.';
    case 'waiting_limit_reached':
      return 'Orders are already waiting for your waiter. Please wait for them.';
    case 'already_sent':
      return 'This dish was already sent. Check your orders.';
    case 'call_closed':
      return 'That call is over. Call again if you need to.';
    case 'already_taken':
      return 'Your waiter is already on the way.';
    case 'orders_paused':
      return 'Ordering is paused just now. Call your waiter.';
    case 'ordering_off':
      return 'Ordering here was just turned off, so nothing was sent.';
    case 'already_decided':
      return DECIDED[
        (error.body as { decision?: keyof typeof DECIDED } | undefined)?.decision ?? 'closed'
      ];
    case 'order_closed':
      return 'This order is finished. Ask your waiter.';
    case 'already_accepted':
      return 'Your waiter has already accepted this order.';
  }
  if (error.status === 429) return 'Too many tries. Wait a minute.';
  if (error.status === 403) return 'Ordering from the table is not available. Ask your waiter.';
  return 'That did not work. Try again.';
}

/** The restaurant's look, which belongs to Menu. It is asked by address: no dock imports another. */
export interface Look {
  readonly theme: 'plain' | 'warm' | 'dark';
  readonly logoId: string | null;
  readonly coverId: string | null;
}

const PLAIN: Look = { theme: 'plain', logoId: null, coverId: null };

export const menuPhoto = (code: string, id: string) =>
  `/api/public/${encodeURIComponent(code)}/docks/menu/photos/${id}`;

/** The page works without it, so any trouble gives the plain look. */
export async function askLook(code: string, signal: AbortSignal): Promise<Look> {
  try {
    const res = await fetch(`/api/public/${encodeURIComponent(code)}/docks/menu/look`, { signal });
    if (!res.ok) return PLAIN;
    const look = (await res.json()) as Look;
    return look.theme ? look : PLAIN;
  } catch {
    return PLAIN;
  }
}
