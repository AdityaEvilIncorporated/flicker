/** What the order screens read from the server, and small sums on it. Nothing here runs there. */
import { formatPaise, priceForWeight } from '@flicker/money';

export const ORDERS_PATH = '/api/docks/orders';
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
  payFirst: boolean;
  note: string | null;
  placedAt: string;
  createdAt: string;
  closedAt: string | null;
  pickupAt: string | null;
  remindAt: string | null;
  customerId: string | null;
  lines: OrderLine[];
  totalPaise: number;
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
  taxClass: string;
  soldOut: boolean;
}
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

export const amountText = (amount: Amount) =>
  amount.unit === 'piece' ? `${amount.count}×` : `${weightText(amount.grams)}`;
export const weightText = (grams: number) => (grams >= 1000 ? `${grams / 1000} kg` : `${grams} g`);

const priceOf = (unitPaise: number, amount: Amount) =>
  amount.unit === 'piece' ? unitPaise * amount.count : priceForWeight(unitPaise, amount.grams);

/** The same sum the server does. If the two differ, the server saves nothing and says so. */
export function priceLine(line: CartLine, items: ReadonlyMap<string, MenuItem>): Priced {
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
  if (picked.some((c) => !c.found)) return gone('Choose it again');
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

export const totalOf = (lines: readonly Priced[]) =>
  lines.reduce((sum, l) => sum + (l.paise ?? 0), 0);
export const pieces = (lines: readonly { amount: Amount }[]) =>
  lines.reduce((sum, l) => sum + (l.amount.unit === 'piece' ? l.amount.count : 1), 0);
export const itemsText = (n: number) => `${n} ${n === 1 ? 'item' : 'items'}`;

/** There is no bill yet, so a total never pretends to be the final sum. */
export const taxWords = (lines: readonly Priced[]) =>
  lines.length > 0 && lines.every((l) => l.taxIncluded) ? 'tax in price' : 'before tax';

export const lineName = (l: OrderLine) => [l.name, l.variantName].filter(Boolean).join(', ');

export const FINISHED: ReadonlySet<Stage> = new Set(['served', 'collected', 'cancelled']);
/** The kitchen may have begun, so cancelling needs a manager. */
export const IN_KITCHEN: ReadonlySet<Stage> = new Set(['accepted', 'preparing', 'ready']);

export function orderTitle(o: Order): string {
  if (o.place) return o.place.name;
  const kind = o.kind === 'phone' ? 'Phone' : o.kind === 'counter' ? 'Counter' : 'Parcel';
  return o.token ? `${kind} · ${o.token}` : `${kind} · held`;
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
