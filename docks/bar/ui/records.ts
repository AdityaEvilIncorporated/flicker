import type { QrKind } from '@flicker/station/qr';
import { countBody, roundBody } from '../offline-bodies';
import { COUNT_KIND, ROUND_KIND } from './model';

/** How what a device saved looks in the list of saved records. */
const define = <T>(kind: QrKind<T>) => kind as QrKind;

export const kinds: readonly QrKind[] = [
  define({
    kind: ROUND_KIND,
    body: roundBody,
    view: ({ shown }) => ({ title: 'Bar tab', lines: shown ? [{ text: shown }] : [] }),
  }),
  define({
    kind: COUNT_KIND,
    body: countBody,
    view: ({ counts }) => ({
      title: counts.length === 1 ? 'Counted 1 drink' : `Counted ${counts.length} drinks`,
      lines: [],
    }),
  }),
];

export const reasons: Readonly<Record<string, string>> = {
  closed_hours: 'It was poured outside the selling hours.',
  drink_gone: 'A drink on it is not in this restaurant.',
  dry_day: 'It was poured on a dry day.',
  id_used: 'Another record has the same id.',
  not_found: 'Its tab or drink is not in this restaurant.',
  price_changed: 'A price had changed. If you accept it, the price the guest was told counts.',
  rules_not_set: 'The owner has not set the bar’s rules.',
  tab_billed:
    'The tab has its bill already. Make the bill void, or open a new tab for these drinks.',
  tab_closed: 'The tab was paid already. Open a new tab for these drinks.',
  tab_full: 'The tab is full. Open a new one for these drinks.',
};
