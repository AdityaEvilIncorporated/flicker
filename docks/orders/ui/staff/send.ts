import {
  callServer,
  deviceProblem,
  isNoAnswer,
  ServerError,
  useDevice,
  replaceSteps,
} from '@flicker/dock-sdk/ui';
import { useToast } from '@flicker/ui';
import { useState } from 'react';
import type { OfflineLines, OfflineOrder } from '../../offline-bodies';
import { putLines } from './cart';
import {
  ANSWER_MS,
  problemText,
  refusalOf,
  send,
  useRemember,
  useSave,
  type Refusal,
} from './common';
import {
  cookLabel,
  ORDERS_PATH,
  orderHref,
  PAD_HREF,
  priceLine,
  toSavedLine,
  totalOf,
  type CartLine,
  type Order,
} from './model';
import type { PageProps } from './Pad';
import { PREORDERS_HREF } from '../preorders/model';
import { askToken, dayOn, nextToken, type TokenNumber } from './token';

export interface SendHow {
  draft?: boolean;
  remindAt?: string | null;
  /** `pickup` is what was chosen: the time itself moves on between two tries. */
  phone?: { customerId: string | null; pickupAt: string | null; pickup: string };
  channel?: 'dine_in' | 'parcel';
  /** A pre-order: back to their list, not to the order. */
  preorder?: boolean;
  /** The money was taken with the order, as in quick sell. */
  paid?: boolean;
}

/** One record for the device. The same order as the request that may have reached the server. */
export type ToSave =
  | { kind: 'orders.order.add'; id: string; body: OfflineOrder }
  | { kind: 'orders.order.add_lines'; id: string; body: OfflineLines };

/** The order is on this device, and the server does not have it, or did not say so. */
const HERE = Symbol('saved on this device');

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
  sitting: {
    sittingId: string;
    endedAt: string | null;
    tables: { tableId: string; name: string }[];
  } | null;
}
interface Table {
  tableId: string;
  name: string;
  practice: boolean;
  sittingId: string;
}

/** Neither the server nor this device has it, and the message says why. */
class NotKept extends Error {}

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

/** In place of the pad and its cart, which are empty now. */
const showSent = (orderId: string) =>
  replaceSteps(
    window.location.hash.replace(/\/(cart|quick|phone)$/, ''),
    `${PAD_HREF}/sent/${orderId}`,
  );

/** Sends the cart: a new order, or more lines for one. */
export function useSend({ cart, items, target, who, reloadMenu }: PageProps) {
  const toast = useToast();
  const { run, busy } = useSave();
  const device = useDevice();
  const remember = useRemember();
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
    const { orderId, lines } = cart.now();
    const tried = cart.now().tried?.lineIds;
    if (!tried) return false;
    const read = await readOrder(target.kind === 'add' ? target.order.orderId : orderId);
    // What waits for the guests arrived too, though it is not on the order.
    const asked = (read?.guests?.waiting ?? []).flatMap((q) => q.lines);
    const order = read && {
      ...read,
      lines: [...read.lines, ...asked.map((l) => ({ ...l, cancelled: null }))],
    };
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
    // Told after moving on: a failure goes away when the screen it was told on does.
    const say = (what: string) => toast(what + still, { failed: still !== '' });
    if (target.kind === 'add') {
      cart.reset(left);
      if (!added) window.location.hash = orderHref(order.orderId);
      say(
        added
          ? 'The first try was saved. What is left here is not on the order yet.'
          : 'It was already saved.',
      );
      return true;
    }
    cart.reset();
    const held = order.stage === 'draft';
    if (added) {
      putLines(`${who}/add/${order.orderId}`, left);
      window.location.hash = `${PAD_HREF}/add/${order.orderId}/cart`;
      say('The first try was saved. The items added since are not on it yet.');
    } else {
      window.location.hash =
        held || still ? orderHref(order.orderId) : `${PAD_HREF}/sent/${order.orderId}`;
      say(held ? 'It was saved as held, not sent.' : 'It was already saved.');
    }
    return true;
  }

  /** Where the party that this was picked for sits now. */
  async function tableFor(): Promise<Table | null> {
    if (target.kind !== 'table') return null;
    const { tableId, party, name, practice } = target;
    const here = { tableId, name, practice, sittingId: party ?? cart.now().sittingId };
    if (!party || (device && !device.online())) return here;
    let sitting: Party['sitting'];
    try {
      ({ sitting } = await callServer<Party>(`/api/docks/tables/sittings/${party}`, {
        ...(device ? { timeoutMs: ANSWER_MS } : {}),
      }));
    } catch (error) {
      // No answer: the server finds out where they sit when the order arrives. Not there: they were
      // seated on this device, and the order seats them.
      const unknown = error instanceof ServerError && error.status === 404;
      if (device && (isNoAnswer(error) || unknown)) return here;
      throw error;
    }
    const [main] = sitting?.tables ?? [];
    if (!sitting || sitting.endedAt !== null || !main) {
      throw new ServerError('FAILED', 409, 'That party has left. Nothing was sent.');
    }
    const at = sitting.tables.find((t) => t.tableId === tableId) ?? main;
    return { tableId: at.tableId, name: at.name, practice, sittingId: sitting.sittingId };
  }

  /** The token stays with the cart, so that every try is the same order. */
  async function tokenFor(how: SendHow, atLeast?: number): Promise<TokenNumber | null> {
    if (target.kind !== 'counter' || how.draft) return null;
    if (!device) return askToken();
    const { token } = cart.now();
    if (token && atLeast === undefined && token.day === (await dayOn(device))) return token;
    const next = await nextToken(device, atLeast);
    cart.takeToken(next);
    return next;
  }

  const channelFor = (how: SendHow) =>
    target.kind === 'table'
      ? 'dine_in'
      : (how.channel ?? (how.phone ? 'parcel' : cart.now().channel));

  /** What the cart is as a record of this device. A held or practice order cannot be one. */
  function toSave(
    how: SendHow,
    table: Table | null,
    token: TokenNumber | null,
  ): ToSave | undefined {
    if (how.draft || target.kind === 'practice') return undefined;
    const { orderId: id, lines: picked } = cart.now();
    const lines = picked.map((l) => toSavedLine(l, items));
    // The server checks the price with these. A line has only the names.
    const sizes = picked.flatMap(({ lineId, menu }) =>
      menu && (menu.variantId !== null || menu.choices.length > 0)
        ? [{ lineId, variantId: menu.variantId, choices: menu.choices }]
        : [],
    );
    if (target.kind === 'add') {
      const { orderId } = target.order;
      return {
        kind: 'orders.order.add_lines',
        id,
        body: {
          orderId,
          label: cookLabel(target.order),
          lines,
          picked: sizes,
          guestsDecide: target.order.guests?.asks === true,
        },
      };
    }
    const { customerId, pickupAt } = how.phone ?? {};
    return {
      kind: 'orders.order.add',
      id,
      body: {
        channel: channelFor(how),
        phone: how.phone ? { customerId: customerId ?? null, pickupAt: pickupAt ?? null } : null,
        note: null,
        token,
        place: table && {
          kind: 'table',
          placeId: table.tableId,
          name: table.name,
          sittingId: table.sittingId,
        },
        ...(table?.practice ? { practice: true } : {}),
        lines,
        picked: sizes,
      },
    };
  }

  async function keepHere({ kind, body, id }: ToSave): Promise<typeof HERE> {
    if (!device) throw new Error('This browser keeps no records');
    try {
      await device.save(kind, body, id);
    } catch (error) {
      throw new NotKept(deviceProblem(error));
    }
    return HERE;
  }

  /** Two tries of the same cart are the same order. After any change they are not. */
  const asText = (how: SendHow) => {
    const { lines, channel } = cart.now();
    const { customerId, pickup } = how.phone ?? {};
    return JSON.stringify([lines, channel, how.draft, customerId, pickup]);
  };

  async function post(how: SendHow): Promise<Order | typeof HERE> {
    const { orderId, lines: picked } = cart.now();
    const table = await tableFor();
    let token = await tokenFor(how);
    let save = device && toSave(how, table, token);
    // Items for an order that is on this device wait there with it, or they would arrive first.
    const waits = target.kind === 'add' && target.order.unsent;
    if (save && (waits || !device?.online())) return keepHere(save);

    const body = {
      lines: picked.map(toSend),
      totalPaise: totalOf(picked.map((l) => priceLine(l, items))),
    };
    const limit = device ? { timeoutMs: ANSWER_MS } : {};
    for (let tries = 0; ; tries++) {
      cart.mark({
        lineIds: picked.map((l) => l.lineId),
        as: asText(how),
        ...(save ? { save } : {}),
      });
      try {
        if (target.kind === 'add') {
          // This id names the batch: sent again, the lines are added once.
          const path = `/orders/${target.order.orderId}/lines`;
          return (await send(path, { body, recordId: orderId, ...limit })).order;
        }
        const { order } = await send('/orders', {
          recordId: orderId,
          ...limit,
          body: {
            id: orderId,
            channel: channelFor(how),
            phone: how.phone
              ? { customerId: how.phone.customerId, pickupAt: how.phone.pickupAt }
              : null,
            note: null,
            table: table && { tableId: table.tableId, sittingId: table.sittingId },
            ...body,
            token,
            draft: how.draft ?? false,
            practice: target.kind === 'practice',
            remindAt: how.remindAt ?? null,
          },
        });
        return order;
      } catch (error) {
        // It may have arrived. The device saves the same order under the same id, so that it is
        // there once either way.
        if (save && isNoAnswer(error)) return keepHere(save);
        // Another tab of this device took the number: go on from the next one.
        const next =
          refusalOf(error)?.reason === 'token_taken' ? refusalOf(error)?.next : undefined;
        if (!token || next === undefined || tries > 3) throw error;
        token = device ? await tokenFor(how, next) : { ...token, number: next };
        save = device && toSave(how, table, token);
      }
    }
  }

  /**
   * The money of quick sell. The order is in, so if this fails the next page offers it again. The answer
   * is what went wrong, to be told on that page.
   */
  async function markPaid(
    orderId: string,
    totalPaise: number,
    sent: boolean,
  ): Promise<string | undefined> {
    const id = crypto.randomUUID();
    const here = () =>
      device?.save('orders.order.mark_paid', { orderId, amountPaise: totalPaise }, id);
    try {
      if (!sent) return void (await here());
      const { order } = await send(`/orders/${orderId}/paid`, {
        recordId: id,
        body: { totalPaise },
        ...(device ? { timeoutMs: ANSWER_MS } : {}),
      });
      await remember(order);
    } catch (error) {
      if (!sent) return deviceProblem(error);
      if (!device || !isNoAnswer(error)) return problemText(error);
      try {
        await here();
      } catch (e) {
        return deviceProblem(e);
      }
    }
    return undefined;
  }

  const explain = (error: unknown, refusal: Refusal | undefined) => {
    const lines = (refusal?.problems ?? []).map((p) => {
      const line = cart.now().lines.find((l) => l.lineId === p.lineId);
      const name = line ? priceLine(line, items).name : 'An item';
      return `${name}: ${WHY[p.problem] ?? 'cannot be sold now'}`;
    });
    if (lines.length > 0) return `${lines.join('. ')}. Nothing was sent.`;
    // Not from the server: this device could not keep the token or the order.
    return error instanceof ServerError ? problemText(error) : deviceProblem(error);
  };

  /**
   * What an earlier try without an answer comes to: true when nothing is left to send, `HERE` when
   * this device now has the order.
   */
  async function afterTry(how: SendHow): Promise<boolean | typeof HERE> {
    const { tried } = cart.now();
    if (!tried) return false;
    const same = tried.save !== undefined && tried.as === asText(how) ? tried.save : undefined;
    try {
      if (!device || device.online()) return await settle();
    } catch (error) {
      if (!device || !isNoAnswer(error)) throw error;
    }
    if (same) return keepHere(same);
    throw new NotKept(
      'The first try may have arrived. Connect to the internet to check it, or put the order back as it was.',
    );
  }

  function sendOrder(how: SendHow = {}) {
    return run(async () => {
      setProblem(undefined);
      const totalPaise = totalOf(cart.now().lines.map((l) => priceLine(l, items)));
      const { orderId } = cart.now();
      let order: Order | typeof HERE;
      cart.lock(true);
      try {
        const earlier = await afterTry(how);
        if (earlier === true) return;
        order = earlier === HERE ? HERE : await post(how);
      } catch (error) {
        const refusal = refusalOf(error);
        // Refused means nothing was saved, except when the id is in use: then look what has it.
        if (refusal && refusal.reason !== 'id_used') cart.mark(undefined);
        if (refusal?.reason === 'id_used' && (await settle().catch(() => false))) return;
        setProblem(error instanceof NotKept ? error.message : explain(error, refusal));
        if (refusal || (error instanceof ServerError && error.status === 403)) reloadMenu?.();
        return;
      } finally {
        cart.lock(false);
      }
      cart.reset();
      if (order === HERE) {
        const unpaid = how.paid && (await markPaid(orderId, totalPaise, false));
        if (target.kind === 'add') {
          toast(
            target.order.guests?.asks
              ? 'Saved on this device. The guests are asked when the internet is back.'
              : 'Saved on this device. It is sent when the internet is back.',
          );
          window.location.hash = orderHref(target.order.orderId);
        } else await showSent(orderId);
        if (unpaid) toast(unpaid, { failed: true });
        return;
      }
      await remember(order);
      const unpaid =
        how.paid && !order.markedPaid && (await markPaid(order.orderId, order.totalPaise, true));
      if (how.preorder) {
        toast('Pre-order saved');
        window.location.hash = PREORDERS_HREF;
      } else if (target.kind === 'add' || how.draft) {
        const asked = order.guests?.waiting.some((q) => q.changeId === orderId);
        toast(how.draft ? 'Order held' : asked ? 'Asked the guests' : 'Added to the order');
        window.location.hash = orderHref(order.orderId);
      } else {
        if (target.kind === 'table' && order.place && order.place.placeId !== target.tableId) {
          toast(`They moved. The order went to ${order.place.name}.`);
        }
        await showSent(order.orderId);
      }
      if (unpaid) toast(unpaid, { failed: true });
    });
  }

  return { busy, sendOrder, problem };
}
