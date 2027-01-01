import { kitchenLabel, toTicketLine, type ForKitchen } from '@flicker/schemas';
import type { QrKind, QrView } from '@flicker/station/qr';
import {
  offlineCancel,
  offlineLines,
  offlineOrder,
  offlinePaid,
  offlineStage,
  type OfflineOrder,
} from '../offline-bodies';
import { amountText, lineName, rupees, STAGE_WORDS } from './staff/model';
import { REASONS } from './staff/reasons';

/** How the orders that a device saved look in the list of saved records, and passed on by QR. */

const define = <T>(kind: QrKind<T>) => kind as QrKind;

type Line = OfflineOrder['lines'][number];
const linesView = (lines: readonly Line[]): Pick<QrView, 'lines' | 'totalPaise'> => ({
  lines: lines.map((l) => ({
    text: [`${amountText(l.amount)} ${lineName(l)}`, ...l.choices.map((c) => c.name), l.note]
      .filter(Boolean)
      .join(', '),
    amountPaise: l.linePaise,
  })),
  totalPaise: lines.reduce((sum, l) => sum + l.linePaise, 0),
});

/** With a menu, a typed price is a manager's to give: the same rule as with internet. */
function typedPrice(lines: readonly Line[], docks: Readonly<Record<string, boolean>>) {
  const typed = lines.filter((l) => l.itemId === null);
  if (typed.length === 0 || docks['menu'] !== true) return undefined;
  const text = typed.map((l) => `${l.name} ${rupees(l.linePaise)}`).join(', ');
  return { action: 'prices.override', text: `Typed price: ${text}` };
}

function orderTitle({ token, place, phone, channel }: OfflineOrder): string {
  if (place) return `Order for ${place.name}`;
  const named = { dine_in: 'Counter', parcel: 'Parcel', delivery: 'Delivery' }[channel];
  const kind = phone ? 'Phone' : named;
  return token ? `${kind} order ${token.letter}-${token.number}` : `${kind} order`;
}

export const kinds: readonly QrKind[] = [
  define({
    kind: 'orders.order.add',
    body: offlineOrder,
    view: (order) => ({ title: orderTitle(order), ...linesView(order.lines) }),
    approval: (order, docks) => typedPrice(order.lines, docks),
  }),
  define({
    kind: 'orders.order.add_lines',
    body: offlineLines,
    view: ({ lines, label, guestsDecide }) => {
      const title = label ? `Added to ${label}` : 'Added to an order';
      return { title: guestsDecide ? `${title}, if the guests agree` : title, ...linesView(lines) };
    },
    approval: ({ lines }, docks) => typedPrice(lines, docks),
  }),
  define({
    kind: 'orders.order.mark_paid',
    body: offlinePaid,
    view: ({ amountPaise }) => ({
      title: 'Order marked as paid',
      lines: [],
      totalPaise: amountPaise,
    }),
    approval: ({ amountPaise }) => ({
      action: 'cash.adjust',
      text: `${rupees(amountPaise)} was taken`,
    }),
  }),
  define({
    kind: 'orders.order.set_stage',
    body: offlineStage,
    view: ({ stage }) => ({ title: `Order: ${STAGE_WORDS[stage]}`, lines: [] }),
  }),
  define({
    kind: 'orders.order.cancel',
    body: offlineCancel,
    view: ({ all, what, reason, amountPaise }) => ({
      title: all ? 'Order cancelled' : 'Item cancelled',
      lines: [{ text: what, amountPaise }, { text: `Reason: ${reason}` }],
    }),
    approval: ({ what, amountPaise }) => ({
      action: 'orders.cancel_accepted',
      text: `Cancel ${rupees(amountPaise)}: ${what}`,
    }),
  }),
];

export const reasons = REASONS;

/** What these records mean for the cook, who may get them by QR before the server has them. */
export const forKitchen: ForKitchen = {
  'orders.order.add': ({ id, body }) => {
    const order = offlineOrder.parse(body);
    const token = order.token && `${order.token.letter}-${order.token.number}`;
    return {
      orderId: id,
      label: kitchenLabel({ ...order, token }),
      note: order.note,
      lines: order.lines.map(toTicketLine),
      // Whether the counter is paid first is a setting that the kitchen does not have.
      paid: order.place !== null || order.phone !== null,
    };
  },
  'orders.order.add_lines': ({ body }) => {
    const { orderId, label, lines, guestsDecide } = offlineLines.parse(body);
    // Not to be made: their guests have not been asked yet.
    if (guestsDecide) return { orderId };
    return { orderId, label: label ?? undefined, lines: lines.map(toTicketLine) };
  },
  'orders.order.cancel': ({ body }) => {
    const { orderId, lineIds, reason } = offlineCancel.parse(body);
    return { orderId, cancelled: { lineIds, reason } };
  },
  'orders.order.mark_paid': ({ body }) => ({
    orderId: offlinePaid.parse(body).orderId,
    paid: true,
  }),
  'orders.order.set_stage': ({ body }) => {
    const { orderId, stage } = offlineStage.parse(body);
    return stage === 'served' || stage === 'collected' ? { orderId, over: true } : { orderId };
  },
};
