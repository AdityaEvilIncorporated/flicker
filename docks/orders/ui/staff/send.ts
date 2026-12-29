import { callServer, ServerError } from '@flicker/dock-sdk/ui';
import { useToast } from '@flicker/ui';
import { myToken, type TokenNumber } from './cart';
import { problemText, refusalOf, send, useSave } from './common';
import { ORDERS_PATH, orderHref, PAD_HREF, totalOf, type CartLine, type Order } from './model';
import type { PageProps } from './Pad';

export interface SendHow {
  draft?: boolean;
  remindAt?: string | null;
  phone?: { customerId: string | null; pickupAt: string | null };
  /** The money was taken with the order, as in quick sell. */
  paid?: boolean;
}

const toSend = (line: CartLine) => {
  const { lineId, amount, note } = line;
  return line.typed
    ? { lineId, amount, note, typed: { ...line.typed, taxClass: null } }
    : { lineId, amount, note, ...line.menu };
};

/** Sends the cart: a new order, or more lines for one. */
export function useSend({ cart, lines, target, reloadMenu }: PageProps) {
  const toast = useToast();
  const { run, busy } = useSave();

  async function post(how: SendHow): Promise<Order> {
    const { orderId, channel, lines: picked } = cart.cart;
    const body = { lines: picked.map(toSend), totalPaise: totalOf(lines) };
    if (target.kind === 'add') {
      // This id names the batch: sent again, the lines are added once.
      const { order } = await send(`/orders/${target.order.orderId}/lines`, {
        body,
        recordId: orderId,
      });
      return order;
    }
    const table =
      target.kind === 'table' ? { tableId: target.tableId, sittingId: target.sittingId } : null;
    let token: TokenNumber | null = table || how.draft ? null : await myToken();
    for (let tries = 0; ; tries++) {
      try {
        const { order } = await send('/orders', {
          recordId: orderId,
          body: {
            id: orderId,
            channel: table ? 'dine_in' : how.phone ? 'parcel' : channel,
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

  function sendOrder(how: SendHow = {}) {
    return run(async () => {
      let order: Order;
      try {
        order = await post(how);
      } catch (error) {
        const refusal = refusalOf(error);
        toast(problemText(error), { failed: true });
        // Saved before, perhaps with an answer that got lost: these lines must not go twice.
        if (refusal?.reason === 'id_used') cart.clear();
        if (refusal || (error instanceof ServerError && error.status === 403)) reloadMenu?.();
        return;
      }
      cart.clear();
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
      if (target.kind === 'add' || how.draft) {
        toast(how.draft ? 'Order held' : 'Added to the order');
        window.location.hash = orderHref(order.orderId);
      } else {
        window.location.hash = `${PAD_HREF}/sent/${order.orderId}`;
      }
    });
  }

  return { busy, sendOrder };
}
