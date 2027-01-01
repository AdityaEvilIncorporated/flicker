import type { QrKind } from '@flicker/station/qr';
import { offlineStamp } from '../offline-bodies';
import { REASONS } from './reasons';

/** How the stamps that a device saved look in the list of saved records, and passed on by QR. */
export const kinds: readonly QrKind[] = [
  {
    kind: 'punch-card.stamp.give',
    body: offlineStamp,
    view: (body) => {
      const { reference } = offlineStamp.parse(body);
      const lines = reference === null ? [] : [{ text: `Bill ${reference}` }];
      return { title: 'Punch card stamp', lines };
    },
  },
];

export const reasons = REASONS;
