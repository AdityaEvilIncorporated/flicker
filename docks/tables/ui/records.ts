import type { QrKind } from '@flicker/station/qr';
import {
  offlineFree,
  offlineMerge,
  offlineMove,
  offlineSeat,
  type TableRef,
} from '../offline-bodies';
import { guestsText } from './floor/model';
import { REASONS } from './floor/reasons';

/** How what a device saved about tables looks in the list of saved records, and passed on by QR. */

const define = <T>(kind: QrKind<T>) => kind as QrKind;
const names = (tables: readonly TableRef[]) => tables.map((t) => t.name).join(' + ');

export const kinds: readonly QrKind[] = [
  define({
    kind: 'tables.sitting.seat',
    body: offlineSeat,
    view: ({ table, guests }) => ({
      title: guests === null ? `Seated at ${table.name}` : `${guestsText(guests)} at ${table.name}`,
      lines: [],
    }),
  }),
  define({
    kind: 'tables.sitting.move',
    body: offlineMove,
    view: ({ from, to }) => ({ title: `Moved from ${names(from)} to ${names(to)}`, lines: [] }),
  }),
  define({
    kind: 'tables.sitting.merge',
    body: offlineMerge,
    view: ({ tables, intoTables }) => ({
      title: `${names(tables)} joined ${names(intoTables)}`,
      lines: [],
    }),
  }),
  define({
    kind: 'tables.sitting.free',
    body: offlineFree,
    view: ({ tables, unservedOk, paid }) => ({
      title: `Freed ${names(tables)}`,
      lines: [
        ...(paid ? [{ text: 'The waiter says the bill was paid' }] : []),
        ...(unservedOk ? [{ text: 'Not everything was served' }] : []),
      ],
    }),
  }),
];

export const reasons = REASONS;
