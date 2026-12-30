import type { ChosenItem } from '@flicker/schemas';
import { OfflineError } from '@flicker/station/offline';
import {
  defineQrKind,
  defineQrRequest,
  QrError,
  type QrKind,
  type QrRequest,
  type QrView,
} from '@flicker/station/qr';
import {
  askedOrder,
  REQUEST_KIND,
  SCANNED_KIND,
  scannedOrder,
  type ScannedOrder,
} from '../offline-bodies';
import { priceHere, type NotHere } from './price';
import { amountText, SCAN_PATH, type ScanData } from './staff/model';

/** A diner's order that a waiter reads from a phone without internet. */

const AGAIN = 'Ask the guests to change it, then scan again.';

function problemText({ problem, name }: NotHere, at: number, of: number): string {
  if (name === undefined) return `Dish ${at} of ${of} is not on the menu now. ${AGAIN}`;
  return problem === 'sold_out'
    ? `${name}, or something in it, is sold out. ${AGAIN}`
    : `The choices for ${name} have changed. ${AGAIN}`;
}

const lineText = (item: ChosenItem, name: string, choices: readonly string[] = []) =>
  [`${amountText(item.amount)} ${name}`, ...choices, item.note].filter(Boolean).join(', ');

const title = (placeName: string) => `Table order, ${placeName}`;
/** Below the dishes, because it is about all of them. */
const noteLine = (note: string | null) => (note === null ? [] : [{ text: `Note: ${note}` }]);

const dinerOrder = defineQrRequest({
  kind: REQUEST_KIND,
  body: askedOrder,
  toRecord: async ({ code, visitId, note, items }, { read }) => {
    const here = await read<ScanData>(SCAN_PATH);
    if (here === undefined) {
      throw new QrError(
        'NOT_POSSIBLE',
        'This device has no menu yet. Open QR orders once with the internet on, or take the order by hand.',
      );
    }
    const place = here.places.find((p) => p.code === code);
    if (place === undefined) throw new OfflineError('NOT_THIS_RESTAURANT');

    const lines: QrView['lines'][number][] = [];
    const named: ScannedOrder['items'] = [];
    let totalPaise = 0;
    for (const [n, item] of items.entries()) {
      const priced = priceHere(here.categories, item);
      if ('problem' in priced) {
        throw new QrError('NOT_POSSIBLE', problemText(priced, n + 1, items.length));
      }
      const name = priced.variantName ? `${priced.name} (${priced.variantName})` : priced.name;
      const choices = priced.choices.map((c) => (c.count > 1 ? `${c.count} × ${c.name}` : c.name));
      named.push({ ...item, name });
      lines.push({ text: lineText(item, name, choices), amountPaise: priced.linePaise });
      totalPaise += priced.linePaise;
    }
    const body: ScannedOrder = { code, visitId, note, placeName: place.name, items: named };
    return {
      kind: SCANNED_KIND,
      body,
      view: { title: title(place.name), lines: [...lines, ...noteLine(note)], totalPaise },
    };
  },
});

const scanned = defineQrKind({
  kind: SCANNED_KIND,
  body: scannedOrder,
  view: ({ placeName, items, note }) => ({
    title: title(placeName),
    lines: [...items.map((item) => ({ text: lineText(item, item.name) })), ...noteLine(note)],
  }),
});

export const requests: readonly QrRequest[] = [dinerOrder];
export const kinds: readonly QrKind[] = [scanned];

/** Why the server holds one back, or what to look at in one it took. */
export const reasons: Readonly<Record<string, string>> = {
  qr_code_unknown: 'The code of this table has been replaced since.',
  qr_guests_left: 'The table was freed before this order arrived.',
  qr_items_changed: 'Something in it is sold out or has changed on the menu.',
  qr_menu_off: 'Menu is switched off, so it has no prices.',
  qr_ordering_off:
    'Ordering in the app was off when this was scanned. Some dishes may be ordered already: check with the guests, then take the rest yourself.',
  qr_dishes_differ: 'The guests changed some of these dishes in the app since. Ask them.',
  qr_dishes_left_out: 'Dishes that are not on the menu now were left out. Tell the guests.',
};
