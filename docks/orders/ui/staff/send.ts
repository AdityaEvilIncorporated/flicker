import { callServer, ServerError } from '@flicker/dock-sdk/ui';
import { useToast } from '@flicker/ui';
import { useState } from 'react';
import { myToken, putLines, type TokenNumber } from './cart';
import { problemText, refusalOf, send, useSave, type Refusal } from './common';
import {
  ORDERS_PATH,
  orderHref,
  PAD_HREF,
  priceLine,
  totalOf,
  type CartLine,
  type Order,
} from './model';
import type { PageProps } from './Pad';
import { PREORDERS_HREF } from '../preorders/model';

export interface SendHow {
  draft?: boolean;
  remindAt?: string | null;
  phone?: { customerId: string | null; pickupAt: string | null };
  channel?: 'dine_in' | 'parcel';
  /** A pre-order: back to their list, not to the order. */
  preorder?: boolean;
  /** The money was taken with the order, as in quick sell. */
  paid?: boolean;
}

const toSend = (line: CartLine) => {
  const { lineId, amount, note } = line;
  return line.typed
    ? { lineId, amount, note, typed: { ...line.typed, taxClass: null } }
    : { lineId, amount, note, ...line.menu };
};

const WHY: Record<string, string> = {
  sold_out: 'sold out',
  price_changed: 'the price changed',
  not_on_now: 'not served at this time',
  not_on_menu: 'no longer on the menu',
  bad_choice: 'choose its size or add-ons again',
};

interface Party {
  sitting: { sittingId: string; endedAt: string | null; tables: { tableId: string }[] } | null;
}

/** What of the cart is not on the order that a lost answer left behind. */
function notOn(order: Order, lines: readonly CartLine[]): CartLine[] {
  return lines.flatMap((line) => {
    const saved = order.lines.find((l) => l.lineId === line.lineId);
    if (!saved) return [line];
    if (line.amount.unit !== 'piece' || saved.amount.unit !== 'piece') return [];
    const more = line.amount.count - saved.amount.count;
    return more > 0
      ? [{ ...line, lineId: crypto.randomUUID(), amount: { unit: 'piece', count: more } }]
      : [];
  });
}

/** What the saved order still has although it was taken off the cart, or counted down, since. */
function stillOn(order: Order, lines: readonly CartLine[], tried: readonly string[]): string[] {
  return order.lines.flatMap((saved) => {
    if (saved.cancelled || !tried.includes(saved.lineId)) return [];
    const line = lines.find((l) => l.lineId === saved.lineId);
    const fewer =
      line?.amount.unit === 'piece' &&
      saved.amount.unit === 'piece' &&
      line.amount.count < saved.amount.count;
    return !line || fewer ? [saved.name] : [];
  });
}

/** Sends the cart: a new order, or more lines for one. */
export function useSend({ cart, items, target, who, reloadMenu }: PageProps) {
  const toast = useToast();
  const { run, busy } = useSave();
  /** Why it was not sent. Shown beside the button, not over it. */
  const [problem, setProblem] = useState<string>();

  const readOrder = async (orderId: string) => {
    try {
      const path = `${ORDERS_PATH}/orders/${orderId}`;
      return (await callServer<{ order: Order }>(path)).order;
    } catch (error) {
      if (error instanceof ServerError && error.status === 404) return undefined;
      throw error;
    }
  };

  /**
   * After a send without a clear answer: if it did arrive, shows what was saved and keeps only what
   * is not on it. True when there is nothing more to send now.
   */
  async function settle(): Promise<boolean> {
    const { tried, orderId, lines } = cart.now();
    if (!tried) return false;
    const order = await readOrder(target.kind === 'add' ? target.order.orderId : orderId);
    if (!order || !order.lines.some((l) => tried.includes(l.lineId))) {
      cart.mark(undefined);
      return false;
    }
    const left = notOn(order, lines);
    const added = left.length > 0;
    const extra = stillOn(order, lines, tried);
    const still = extra.length
      ? ` The order still has ${extra.join(', ')}: cancel on the order what is not wanted.`
      : '';
    const say = (what: string) => toast(what + still, { failed: still !== '' });
    if (target.kind === 'add') {
      cart.reset(left);
      say(
        added
          ? 'The first try was saved. What is left here is not on the order yet.'
          : 'It was already saved.',
      );
      if (!added) window.location.hash = orderHref(order.orderId);
      return true;
    }
    cart.reset();
    const held = order.stage === 'draft';
    if (added) {
      putLines(`${who}/add/${order.orderId}`, left);
      say('The first try was saved. The items added since are not on it yet.');
      window.location.hash = `${PAD_HREF}/add/${order.orderId}/cart`;
    } else {
      say(held ? 'It was saved as held, not sent.' : 'It was already saved.');
      window.location.hash =
        held || still ? orderHref(order.orderId) : `${PAD_HREF}/sent/${order.orderId}`;
    }
    return true;
  }

  /** Where the party that this was picked for sits now. */
  async function tableFor(): Promise<{ tableId: string; sittingId: string } | null> {
    if (target.kind !== 'table') return null;
    const { tableId, party } = target;
    if (!party) return { tableId, sittingId: cart.now().sittingId };
    const { sitting } = await callServer<Party>(`/api/docks/tables/sittings/${party}`);
    const [main] = sitting?.tables ?? [];
    if (!sitting || sitting.endedAt !== null || !main) {
      throw new ServerError('FAILED', 409, 'That party has left. Nothing was sent.');
    }
    const still = sitting.tables.some((t) => t.tableId === tableId);
    return { tableId: still ? tableId : main.tableId, sittingId: sitting.sittingId };
  }

  async function post(how: SendHow): Promise<Order> {
    const { orderId, channel, lines: picked } = cart.now();
    const body = {
      lines: picked.map(toSend),
      totalPaise: totalOf(picked.map((l) => priceLine(l, items))),
    };
    const table = await tableFor();
    let token: TokenNumber | null = target.kind !== 'counter' || how.draft ? null : await myToken();
    cart.mark(picked.map((l) => l.lineId));
    if (target.kind === 'add') {
      // This id names the batch: sent again, the lines are added once.
      const path = `/orders/${target.order.orderId}/lines`;
      return (await send(path, { body, recordId: orderId })).order;
    }
    for (let tries = 0; ; tries++) {
      try {
        const { order } = await send('/orders', {
          recordId: orderId,
          body: {
            id: orderId,
            channel: table ? 'dine_in' : (how.channel ?? (how.phone ? 'parcel' : channel)),
            phone: how.phone ?? null,
            note: null,
            table,
            ...body,
            token,
            draft: how.draft ?? false,
            remindAt: how.remindAt ?? null,
          },
        });
        return order;
      } catch (error) {
        // Another tab of this device took the number: go on from the next one.
        const next =
          refusalOf(error)?.reason === 'token_taken' ? refusalOf(error)?.next : undefined;
        if (!token || next === undefined || tries > 3) throw error;
        token = { ...token, number: next };
      }
    }
  }

  const explain = (error: unknown, refusal: Refusal | undefined) => {
    const lines = (refusal?.problems ?? []).map((p) => {
      const line = cart.now().lines.find((l) => l.lineId === p.lineId);
      const name = line ? priceLine(line, items).name : 'An item';
      return `${name}: ${WHY[p.problem] ?? 'cannot be sold now'}`;
    });
    return lines.length > 0 ? `${lines.join('. ')}. Nothing was sent.` : problemText(error);
  };

  function sendOrder(how: SendHow = {}) {
    return run(async () => {
      setProblem(undefined);
      let order: Order;
      cart.lock(true);
      try {
        if (await settle()) return;
        order = await post(how);
      } catch (error) {
        const refusal = refusalOf(error);
        // Refused means nothing was saved, except when the id is in use: then look what has it.
        if (refusal && refusal.reason !== 'id_used') cart.mark(undefined);
        if (refusal?.reason === 'id_used' && (await settle().catch(() => false))) return;
        setProblem(explain(error, refusal));
        if (refusal || (error instanceof ServerError && error.status === 403)) reloadMenu?.();
        return;
      } finally {
        cart.lock(false);
      }
      cart.reset();
      if (how.paid && !order.markedPaid) {
        try {
          await callServer(`${ORDERS_PATH}/orders/${order.orderId}/paid`, {
            method: 'POST',
            body: { totalPaise: order.totalPaise },
          });
        } catch (error) {
          // The order is in. The next page offers to mark it paid.
          toast(problemText(error), { failed: true });
        }
      }
      if (how.preorder) {
        toast('Pre-order saved');
        window.location.hash = PREORDERS_HREF;
      } else if (target.kind === 'add' || how.draft) {
        toast(how.draft ? 'Order held' : 'Added to the order');
        window.location.hash = orderHref(order.orderId);
      } else {
        if (target.kind === 'table' && order.place && order.place.placeId !== target.tableId) {
          toast(`They moved. The order went to ${order.place.name}.`);
        }
        window.location.hash = `${PAD_HREF}/sent/${order.orderId}`;
      }
    });
  }

  return { busy, sendOrder, problem };
}
