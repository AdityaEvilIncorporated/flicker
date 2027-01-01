/** What the order screens read from the server, and small sums on it. Nothing here runs there. */
import type { PaidMethod } from '../../offline-bodies';
import { formatPaise, priceForWeight } from '@flicker/money';
import type { OrderLine as SavedLine } from '@flicker/schemas';

export const ORDERS_PATH = '/api/docks/orders';
export const OPEN_PATH = `${ORDERS_PATH}/orders?open=true&limit=200`;
/** QR ordering's own address: it decides what the guests are asked, and who may answer for them. */
export const qrOrderPath = (orderId: string) => `/api/docks/qr/orders/${orderId}`;
export const FLOOR_PATH = '/api/docks/tables';
export const menuPath = (channel: string) => `/api/docks/menu/now?channel=${channel}`;
export const PAD_HREF = '#/d/orders/pad';
export const OPEN_HREF = '#/d/orders/open';
export const orderHref = (orderId: string) => `${OPEN_HREF}/${orderId}`;

export type Stage =
  'draft' | 'waiting' | 'accepted' | 'preparing' | 'ready' | 'served' | 'collected' | 'cancelled';
export type Channel = 'dine_in' | 'parcel' | 'delivery';
export type Amount = { unit: 'piece'; count: number } | { unit: 'gram'; grams: number };

export interface OrderLine {
  lineId: string;
  name: string;
  variantName: string | null;
  choices: { name: string; count: number }[];
  amount: Amount;
  note: string | null;
  linePaise: number;
  cancelled: { at: string; reason: string } | null;
}

/** Dishes that the guests of a QR order have to say yes to. Not on the order until then. */
export interface Question {
  changeId: string;
  lines: Omit<OrderLine, 'cancelled'>[];
  totalPaise: number;
}
export interface Guests {
  /** What is added now waits for them. */
  asks: boolean;
  waiting: Question[];
  /** What they said no to last. */
  declined: Question | null;
}

export const STAGE_WORDS: Record<Stage, string> = {
  draft: 'Held',
  waiting: 'Waiting for payment',
  accepted: 'Sent',
  preparing: 'Preparing',
  ready: 'Ready',
  served: 'Served',
  collected: 'Handed over',
  cancelled: 'Cancelled',
};

export interface Order {
  orderId: string;
  channel: Channel;
  kind: 'table' | 'phone' | 'counter' | Channel;
  place: { kind: 'table' | 'spot'; placeId: string; name: string; sittingId: string } | null;
  stage: Stage;
  token: string | null;
  tokenDoubtful: boolean;
  markedPaid: boolean;
  markedPaidPaise: number;
  /** Not on an order that this device kept before there was such a thing. */
  paidMethods?: readonly PaidMethod[];
  payFirst: boolean;
  note: string | null;
  placedAt: string;
  createdAt: string;
  closedAt: string | null;
  pickupAt: string | null;
  remindAt: string | null;
  customerId: string | null;
  /** To try things out: never a real order. */
  practice: boolean;
  lines: OrderLine[];
  totalPaise: number;
  /** Only of an order that came by QR. An older answer kept on the device has none. */
  guests?: Guests | null;
}

/**
 * What the cook calls out for it, the same as `kitchenLabel` in the schemas, which a test compares.
 * Taken from there, this screen would load all of Zod.
 */
export function cookLabel({
  place,
  token,
  channel,
  practice,
}: Pick<Order, 'place' | 'token' | 'channel' | 'practice'>) {
  if (place !== null) return place.name;
  if (practice) return 'Practice';
  const kind = { dine_in: 'Counter', parcel: 'Parcel', delivery: 'Delivery' }[channel];
  if (token === null) return kind;
  return channel === 'dine_in' ? token : `${kind} ${token}`;
}

export interface MenuItem {
  itemId: string;
  name: string;
  soldBy: 'piece' | 'weight';
  unitPaise: number | null;
  variants: { variantId: string; name: string; unitPaise: number; soldOut: boolean }[];
  groups: {
    groupId: string;
    name: string;
    min: number;
    max: number;
    choices: { choiceId: string; name: string; unitPaise: number; soldOut: boolean }[];
  }[];
  /** What a combo always contains. */
  parts: { itemId: string; categoryId: string; name: string; count: number }[];
  taxClass: string;
  soldOut: boolean;
}
/** An item with where it stands on the menu, which an order line keeps. */
export type Item = MenuItem & { categoryId: string };
export interface MenuCategory {
  categoryId: string;
  name: string;
  items: MenuItem[];
}

/** A line not yet sent. Menu lines carry no price: it is read from the menu as it is now. */
export interface CartLine {
  lineId: string;
  amount: Amount;
  note: string | null;
  menu?: {
    itemId: string;
    variantId: string | null;
    choices: { choiceId: string; count: number }[];
  };
  typed?: { name: string; unitPaise: number };
}

export const rupees = (paise: number) => formatPaise(paise).replace(/\.00$/, '');

export interface Priced {
  line: CartLine;
  name: string;
  detail: string;
  /** Undefined: it cannot be sent as it is, and `problem` says why. */
  paise: number | undefined;
  taxIncluded: boolean;
  problem?: string;
}

export const METHODS = [
  ['cash', 'Cash', 'c'],
  ['upi', 'UPI', 'u'],
  ['card', 'Card', 'd'],
] as const satisfies readonly (readonly [PaidMethod, string, string])[];
/** `Paid, UPI` once staff said how. */
export const paidText = (methods: readonly PaidMethod[] = []) =>
  ['Marked as paid', ...METHODS.flatMap(([key, word]) => (methods.includes(key) ? word : []))].join(
    ', ',
  );

export const amountText = (amount: Amount) =>
  amount.unit === 'piece' ? `${amount.count}×` : `${weightText(amount.grams)}`;
export const weightText = (grams: number) => (grams >= 1000 ? `${grams / 1000} kg` : `${grams} g`);

const priceOf = (unitPaise: number, amount: Amount) =>
  amount.unit === 'piece' ? unitPaise * amount.count : priceForWeight(unitPaise, amount.grams);

/** The same sum the server does. If the two differ, the server saves nothing and says so. */
export function priceLine(line: CartLine, items: ReadonlyMap<string, Item>): Priced {
  if (line.typed) {
    const { name, unitPaise } = line.typed;
    return { line, name, detail: '', paise: priceOf(unitPaise, line.amount), taxIncluded: false };
  }
  const chosen = line.menu;
  const item = chosen && items.get(chosen.itemId);
  const gone = (problem: string, name = item?.name ?? 'Item'): Priced => ({
    line,
    name,
    detail: '',
    paise: undefined,
    taxIncluded: false,
    problem,
  });
  if (!chosen || !item) return gone('No longer on the menu', 'Removed item');
  const variant = item.variants.find((v) => v.variantId === chosen.variantId);
  if (item.variants.length > 0 && !variant) return gone('Choose it again');
  const all = item.groups.flatMap((g) => g.choices);
  const picked = chosen.choices.map((c) => ({
    ...c,
    found: all.find((x) => x.choiceId === c.choiceId),
  }));
  const fits = item.groups.every((g) => {
    const ids = new Set(g.choices.map((c) => c.choiceId));
    const n = picked.reduce((sum, c) => sum + (ids.has(c.choiceId) ? c.count : 0), 0);
    return n >= g.min && n <= g.max;
  });
  if (!fits || picked.some((c) => !c.found)) return gone('Choose it again');
  if (item.soldOut || variant?.soldOut || picked.some((c) => c.found?.soldOut)) {
    return gone('Sold out');
  }
  const unit =
    (variant?.unitPaise ?? item.unitPaise ?? 0) +
    picked.reduce((sum, c) => sum + c.count * (c.found?.unitPaise ?? 0), 0);
  return {
    line,
    name: item.name,
    detail: [variant?.name, ...picked.map((c) => c.found?.name)].filter(Boolean).join(', '),
    paise: priceOf(unit, line.amount),
    taxIncluded: item.taxClass.endsWith('_incl') || item.taxClass === 'exempt',
  };
}

/**
 * The line as the server would save it, for an order that is kept on the device. It has to match
 * Menu's own `priceLine`, or the same order arriving twice looks like two different ones.
 */
export function toSavedLine(line: CartLine, items: ReadonlyMap<string, Item>): SavedLine {
  const { lineId, amount, note } = line;
  const own = { lineId, amount, note, course: null, hold: false };
  if (line.typed) {
    const { name, unitPaise } = line.typed;
    return {
      ...own,
      itemId: null,
      categoryId: null,
      name,
      variantName: null,
      choices: [],
      parts: [],
      unitPaise,
      linePaise: priceOf(unitPaise, amount),
      taxClass: null,
    };
  }
  const item = items.get(line.menu?.itemId ?? '');
  if (!item || priceLine(line, items).paise === undefined) throw new Error('It cannot be sold');
  const variant = item.variants.find((v) => v.variantId === line.menu?.variantId);
  const wanted = new Map(line.menu?.choices.map((c) => [c.choiceId, c.count]));
  // In the order of the menu, whatever was tapped first.
  const choices = item.groups.flatMap((g) =>
    g.choices.flatMap(({ choiceId, name, unitPaise }) => {
      const count = wanted.get(choiceId);
      return count === undefined ? [] : [{ name, count, unitPaise }];
    }),
  );
  const unitPaise =
    (variant?.unitPaise ?? item.unitPaise ?? 0) +
    choices.reduce((sum, c) => sum + c.count * c.unitPaise, 0);
  return {
    ...own,
    itemId: item.itemId,
    categoryId: item.categoryId,
    name: item.name,
    variantName: variant?.name ?? null,
    choices,
    parts: item.parts,
    unitPaise,
    linePaise: priceOf(unitPaise, amount),
    taxClass: item.taxClass,
  };
}

export const totalOf = (lines: readonly Priced[]) =>
  lines.reduce((sum, l) => sum + (l.paise ?? 0), 0);
export const pieces = (lines: readonly { amount: Amount }[]) =>
  lines.reduce((sum, l) => sum + (l.amount.unit === 'piece' ? l.amount.count : 1), 0);
export const itemsText = (n: number) => `${n} ${n === 1 ? 'item' : 'items'}`;

/** There is no bill yet, so a total never pretends to be the final sum. */
export const taxWords = (lines: readonly Priced[]) =>
  lines.length > 0 && lines.every((l) => l.taxIncluded) ? 'tax in price' : 'before tax';

export const lineName = (l: Pick<OrderLine, 'name' | 'variantName'>) =>
  [l.name, l.variantName].filter(Boolean).join(', ');

/** The guests of a QR order have paid it, so nothing more goes on it. */
export const isSettled = (order: Pick<Order, 'guests' | 'markedPaid'>) =>
  order.markedPaid && order.guests?.asks === true;
export const SETTLED = 'The guests have paid this order. Take a new order for the table.';

/** `2× Tea, 1× Vada` */
export const dishesText = (lines: readonly Pick<OrderLine, 'name' | 'variantName' | 'amount'>[]) =>
  lines.map((l) => `${amountText(l.amount)} ${lineName(l)}`).join(', ');

export const FINISHED: ReadonlySet<Stage> = new Set(['served', 'collected', 'cancelled']);
/** The kitchen may have begun, so cancelling needs a manager. */
export const IN_KITCHEN: ReadonlySet<Stage> = new Set(['accepted', 'preparing', 'ready']);

export function orderTitle(o: Order): string {
  if (o.place) return o.place.name;
  if (o.practice) return 'Practice order';
  const other = o.channel === 'delivery' ? 'Delivery' : 'Parcel';
  const kind = o.kind === 'phone' ? 'Phone' : o.kind === 'counter' ? 'Counter' : other;
  return o.token ? `${kind} ${o.token}` : `${kind}, held`;
}

export const clockText = (iso: string) =>
  new Date(iso).toLocaleTimeString('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'Asia/Kolkata',
  });

export function ageText(iso: string, now = Date.now()): string {
  const minutes = Math.max(0, Math.round((now - new Date(iso).getTime()) / 60_000));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? `${hours} h` : `${Math.floor(hours / 24)} days`;
}
