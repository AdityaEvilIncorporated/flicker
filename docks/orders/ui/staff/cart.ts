import { callServer, ServerError } from '@flicker/dock-sdk/ui';
import { useState } from 'react';
import { ORDERS_PATH, type CartLine, type Channel } from './model';

export interface Cart {
  /** Made with the cart, so that a second send of it can never make a second order. */
  orderId: string;
  channel: Channel;
  lines: CartLine[];
}

const newCart = (): Cart => ({ orderId: crypto.randomUUID(), channel: 'dine_in', lines: [] });

/** Kept while the app is open, so that a look at another screen does not lose an order. */
const carts = new Map<string, Cart>();

/** `key` names the restaurant, the person and where the food goes: nobody gets another's cart. */
export function useCart(key: string) {
  const [cart, setCart] = useState(() => carts.get(key) ?? newCart());

  function change(next: (now: Cart) => Cart) {
    const made = next(carts.get(key) ?? cart);
    carts.set(key, made);
    setCart(made);
  }

  return {
    cart,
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
    clear() {
      carts.delete(key);
      setCart(newCart());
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
