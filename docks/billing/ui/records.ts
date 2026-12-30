import type { QrKind } from '@flicker/station/qr';
import { isAboveLimit, workOut } from '../calc';
import { offlineBill, offlineChargeOff, offlineSplit, type OfflineBill } from '../offline-bodies';
import { lineText, rupees } from './model';
import { REASONS } from './reasons';
import { fromRecord, KIND } from './shown';

/** How the bills that a device saved look in the list of saved records, and passed on by QR. */

const define = <T>(kind: QrKind<T>) => kind as QrKind;

function bigDiscount(body: OfflineBill) {
  if (body.discount === null) return undefined;
  const bill = workOut({ ...body, serviceCharge: body.serviceCharge !== null });
  return isAboveLimit(body.rules, bill)
    ? { action: 'discounts.give', text: `Discount of ${rupees(bill.discount)}` }
    : undefined;
}

export const kinds: readonly QrKind[] = [
  define({
    kind: KIND.issue,
    body: offlineBill,
    view: (body) => {
      const number = fromRecord({ id: '', madeAt: new Date().toISOString(), body })?.number ?? '';
      return {
        title: `Bill ${number}${body.label ? ` for ${body.label}` : ''}`,
        lines: body.lines.map((l) => ({ text: lineText(l), amountPaise: l.linePaise })),
        totalPaise: body.totalPaise,
      };
    },
    approval: (body) => bigDiscount(body),
  }),
  define({
    kind: KIND.split,
    body: offlineSplit,
    view: ({ split, payablePaise }) => {
      const people = split.kind === 'equal' ? split.people : split.people.length;
      return { title: `Bill split between ${people}`, lines: [], totalPaise: payablePaise };
    },
  }),
  define({
    kind: KIND.chargeOff,
    body: offlineChargeOff,
    view: () => ({ title: 'Service charge taken off a bill', lines: [] }),
  }),
];

export const reasons = REASONS;
