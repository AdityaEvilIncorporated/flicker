import type { QrKind } from '@flicker/station/qr';
import { offlinePrinted, type OfflinePrinted } from '../offline-bodies';

/** How slips that a device printed look in the list of saved records. */

const define = <T>(kind: QrKind<T>) => kind as QrKind;
const view = (title: string) => (body: OfflinePrinted) => ({
  title: body.practice ? `${title} (practice)` : title,
  lines: [],
});

export const kinds: readonly QrKind[] = [
  define({ kind: 'printing.bill.printed', body: offlinePrinted, view: view('Bill printed') }),
  define({
    kind: 'printing.kitchen.printed',
    body: offlinePrinted,
    view: view('Kitchen slip printed'),
  }),
];

export const reasons = {
  id_used: 'Another slip was saved under the same number.',
};
