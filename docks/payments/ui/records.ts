import type { QrKind } from '@flicker/station/qr';
import { offlinePayment, type OfflinePayment } from '../offline-bodies';
import { METHOD, TAKE } from './model';

/** How payments that a device saved look in the list of saved records, and passed on by QR. */
const take: QrKind<OfflinePayment> = {
  kind: TAKE,
  body: offlinePayment,
  view: ({ method, amountPaise }) => ({
    title: `Payment, ${METHOD[method]}`,
    lines: [],
    totalPaise: amountPaise,
  }),
};
export const kinds: readonly QrKind[] = [take as QrKind];

export const reasons: Readonly<Record<string, string>> = {
  bill_missing: 'The bill it was paid on has not arrived yet.',
  bill_void: 'It was paid on a bill that is void. Give the money back, or make a new bill.',
  paid_more: 'More was paid than the bill comes to. Two people may have taken the same payment.',
  id_used: 'Another payment has the same id.',
};
