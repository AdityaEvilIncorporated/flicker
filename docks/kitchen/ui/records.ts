import type { QrKind, QrView } from '@flicker/station/qr';
import {
  offlineCook,
  offlineCourse,
  offlineServe,
  offlineTicket,
  offlineTold,
  type OfflineCook,
  type OfflineServe,
  type OfflineTicket,
} from '../offline-bodies';
import { REASONS } from './staff/reasons';

/** How what a device saved for the kitchen looks in the list of saved records, and passed on by QR. */

const define = <T>(kind: QrKind<T>) => kind as QrKind;

const DONE: Record<OfflineCook['to'], string> = {
  new: 'Back to new',
  preparing: 'Cooking',
  ready: 'Ready',
};
const itemsView = (title: string, { label, items }: OfflineServe): QrView => ({
  title: `${title}: ${label}`,
  lines: items.map((i) => ({ text: i.what })),
});
const amountText = ({ amount }: OfflineTicket['lines'][number]) =>
  amount.unit === 'piece' ? `${amount.count} ×` : `${amount.grams} g`;

export const kinds: readonly QrKind[] = [
  define({
    kind: 'kitchen.ticket.add',
    body: offlineTicket,
    view: ({ to, note, lines }) => ({
      title: `${'orderId' in to ? 'Added to' : 'Kitchen ticket for'} ${to.label}`,
      lines: [
        ...lines.map((l) => ({
          text: [`${amountText(l)} ${l.name}`, l.note].filter(Boolean).join(', '),
        })),
        ...(note === null ? [] : [{ text: `Note: ${note}` }]),
      ],
    }),
  }),
  define({
    kind: 'kitchen.items.cook',
    body: offlineCook,
    view: ({ to, ...body }) => itemsView(DONE[to], body),
  }),
  define({
    kind: 'kitchen.items.serve',
    body: offlineServe,
    view: (body) => itemsView('Served', body),
  }),
  define({
    kind: 'kitchen.course.start',
    body: offlineCourse,
    view: ({ label, course }) => ({ title: `Course ${course} started: ${label}`, lines: [] }),
  }),
  define({
    kind: 'kitchen.order.told',
    body: offlineTold,
    view: ({ label }) => ({ title: `Kitchen told: ${label}`, lines: [] }),
  }),
];

export const reasons = REASONS;
