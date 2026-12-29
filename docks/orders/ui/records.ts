import type { QrKind, QrView } from '@flicker/station/qr';
import {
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
function typedPrice(lines: readonly Line[]) {
  const typed = lines.filter((l) => l.itemId === null);
  if (typed.length === 0 || typed.length === lines.length) return undefined;
  const text = typed.map((l) => `${l.name} ${rupees(l.linePaise)}`).join(', ');
  return { action: 'prices.override', text: `Typed price: ${text}` };
}

function orderTitle({ token, place, phone, channel }: OfflineOrder): string {
  if (place) return `Order for ${place.name}`;
  const kind = phone ? 'Phone' : channel === 'dine_in' ? 'Counter' : 'Parcel';
  return token ? `${kind} order ${token.letter}-${token.number}` : `${kind} order`;
}

export const kinds: readonly QrKind[] = [
  define({
    kind: 'orders.order.add',
    body: offlineOrder,
    view: (order) => ({ title: orderTitle(order), ...linesView(order.lines) }),
    approval: (order) => typedPrice(order.lines),
  }),
  define({
    kind: 'orders.order.add_lines',
    body: offlineLines,
    view: ({ lines }) => ({ title: 'Added to an order', ...linesView(lines) }),
    approval: ({ lines }) => typedPrice(lines),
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
];

export const reasons = REASONS;
