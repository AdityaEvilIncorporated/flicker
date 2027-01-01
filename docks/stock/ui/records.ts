import type { QrKind } from '@flicker/station/qr';
import { countBody, wasteBody } from '../offline-bodies';
import { COUNT_KIND, WASTE_KIND } from './model';

/** How what a device saved looks in the list of saved records. */
const define = <T>(kind: QrKind<T>) => kind as QrKind;

export const kinds: readonly QrKind[] = [
  define({
    kind: COUNT_KIND,
    body: countBody,
    view: ({ counts }) => ({
      title: counts.length === 1 ? 'Counted 1 item' : `Counted ${counts.length} items`,
      lines: [],
    }),
  }),
  define({
    kind: WASTE_KIND,
    body: wasteBody,
    view: ({ shown, reason }) => ({
      title: `Wastage: ${shown ?? 'one item'}`,
      lines: [{ text: reason }],
    }),
  }),
];

export const reasons: Readonly<Record<string, string>> = {
  id_used: 'Another record has the same id.',
  not_found: 'An item in it is not in this restaurant.',
};
