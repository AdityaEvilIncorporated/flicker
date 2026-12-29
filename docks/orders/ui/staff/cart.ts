import { callServer, ServerError } from '@flicker/dock-sdk/ui';
import { useSyncExternalStore } from 'react';
import { ORDERS_PATH, type CartLine, type Channel } from './model';

export interface Cart {
  /** Made with the cart, so that a second send of it can never make a second order. */
  orderId: string;
  /** For a party that nobody has seated yet. Made with the cart, so each party gets its own. */
  sittingId: string;
  channel: Channel;
  lines: CartLine[];
  /** Lines that were sent without a clear answer: they may be on the order already. */
  tried?: string[];
}

/** A pre-order is collected unless someone says otherwise. */
const newCart = (key: string): Cart => ({
  orderId: crypto.randomUUID(),
  sittingId: crypto.randomUUID(),
  channel: key.endsWith('/preorder') ? 'parcel' : 'dine_in',
  lines: [],
});

/** Kept while the app is open, so that a look at another screen does not lose an order. */
const carts = new Map<string, Cart>();
const sending = new Set<string>();
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function read(key: string): Cart {
  let cart = carts.get(key);
  if (!cart) carts.set(key, (cart = newCart(key)));
  return cart;
}

function write(key: string, cart: Cart) {
  carts.set(key, cart);
  changed();
}

/** What was picked for a free table goes to whoever sits there now, if nothing was picked for them. */
export function handOver(from: string, to: string) {
  const picked = carts.get(from);
  if (picked && picked.lines.length > 0 && !carts.get(to)?.lines.length) {
    carts.delete(from);
    carts.set(to, picked);
  }
}

/** Puts lines in another cart, such as the one for adding to an order. */
export function putLines(key: string, lines: CartLine[]) {
  const now = read(key);
  write(key, { ...now, lines: [...now.lines, ...lines] });
}

/** `key` names the restaurant, the person and where the food goes: nobody gets another's cart. */
export function useCart(key: string) {
  const cart = useSyncExternalStore(subscribe, () => read(key));
  const locked = useSyncExternalStore(subscribe, () => sending.has(key));

  /** Nothing changes while it is being sent, or a tap would be lost with the answer. */
  function change(next: (now: Cart) => Cart) {
    if (!sending.has(key)) write(key, next(read(key)));
  }

  return {
    key,
    cart,
    locked,
    /** The cart as it is now, also just after a change. */
    now: () => read(key),
    lock(on: boolean) {
      if (on) sending.add(key);
      else sending.delete(key);
      changed();
    },
    /** For the sending itself, which works while the cart is locked. */
    mark(tried: string[] | undefined) {
      const next = { ...read(key) };
      if (tried) next.tried = tried;
      else delete next.tried;
      write(key, next);
    },
    /** A fresh cart with these lines left to send. Only they keep "parcel": the next order does not. */
    reset(lines: CartLine[] = []) {
      const fresh = newCart(key);
      write(key, { ...fresh, channel: lines.length ? read(key).channel : fresh.channel, lines });
    },
    /** The same plain item again is one more of it, not a second line. */
    add(line: Omit<CartLine, 'lineId'>) {
      change((now) => {
        const same = now.lines.find(
          (l) =>
            l.note === null &&
            line.note === null &&
            l.amount.unit === 'piece' &&
            line.amount.unit === 'piece' &&
            JSON.stringify([l.menu, l.typed]) === JSON.stringify([line.menu, line.typed]),
        );
        const lines = same
          ? now.lines.map((l) =>
              l === same && l.amount.unit === 'piece' && line.amount.unit === 'piece'
                ? {
                    ...l,
                    amount: {
                      unit: 'piece' as const,
                      count: Math.min(999, l.amount.count + line.amount.count),
                    },
                  }
                : l,
            )
          : [...now.lines, { ...line, lineId: crypto.randomUUID() }];
        return { ...now, lines };
      });
    },
    /** A count of nought takes the line off. */
    setCount(lineId: string, count: number) {
      change((now) => ({
        ...now,
        lines:
          count < 1
            ? now.lines.filter((l) => l.lineId !== lineId)
            : now.lines.map((l) =>
                l.lineId === lineId
                  ? { ...l, amount: { unit: 'piece', count: Math.min(999, count) } }
                  : l,
              ),
      }));
    },
    remove(lineId: string) {
      change((now) => ({ ...now, lines: now.lines.filter((l) => l.lineId !== lineId) }));
    },
    setNote(lineId: string, note: string | null) {
      change((now) => ({
        ...now,
        lines: now.lines.map((l) => (l.lineId === lineId ? { ...l, note } : l)),
      }));
    },
    setChannel(channel: Channel) {
      change((now) => ({ ...now, channel }));
    },
  };
}
export type CartControl = ReturnType<typeof useCart>;

export interface TokenNumber {
  day: string;
  letter: string;
  number: number;
}

/**
 * The next token of this shared device, or null for an owner on their own computer, who gets one
 * from the server.
 */
export async function myToken(): Promise<TokenNumber | null> {
  try {
    const { day, letter, next } = await callServer<{ day: string; letter: string; next: number }>(
      `${ORDERS_PATH}/tokens/mine`,
      // Quiet: "this is not a shared device" must not sign the person out.
      { method: 'POST', body: {}, quiet: true },
    );
    return { day, letter, number: next };
  } catch (error) {
    if (error instanceof ServerError && error.code === 'DEVICE_REQUIRED') return null;
    throw error;
  }
}
