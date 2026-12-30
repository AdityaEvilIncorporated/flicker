import { randomUUID } from 'node:crypto';
import type { BillSlip, KitchenSlip } from '@flicker/schemas';

/** A dinner for two. All names made up. */
export const bill = (more: Partial<BillSlip> = {}): BillSlip => ({
  kind: 'bill',
  business: {
    name: 'Cafe Tamarind',
    address: '12 Lake Road, Pune 411001',
    gstin: '27ABCDE1234F1Z5',
    fssai: '11223344556677',
  },
  regime: 'regular',
  number: 'A/2627/000042',
  issuedAt: '2026-12-29T19:05:00.000Z',
  place: { kind: 'table', name: 'T4' },
  lines: [
    {
      name: 'Masala Dosa',
      variantName: 'Large',
      amount: { unit: 'piece', count: 2 },
      unitPaise: 15_000,
      linePaise: 30_000,
    },
    {
      name: 'Paneer Tikka with mint chutney and onions',
      variantName: null,
      amount: { unit: 'gram', grams: 500 },
      unitPaise: 80_000,
      linePaise: 40_000,
    },
  ],
  subtotalPaise: 70_000,
  discount: { label: 'Discount 10%', amountPaise: 7_000 },
  serviceCharge: null,
  taxes: [{ rate: 5, cgstPaise: 1_575, sgstPaise: 1_575 }],
  vat: [],
  includedTaxPaise: 0,
  roundOffPaise: -50,
  totalPaise: 66_100,
  payments: [{ method: 'UPI', amountPaise: 66_100 }],
  changePaise: 0,
  void: false,
  ...more,
});

export const kitchen = (more: Partial<KitchenSlip> = {}): KitchenSlip => ({
  kind: 'kitchen',
  mark: 'new',
  number: 17,
  place: { kind: 'table', name: 'T4' },
  station: 'Tandoor',
  sentAt: '2026-12-29T19:05:00.000Z',
  staffName: 'Ravi',
  lines: [
    {
      name: 'Masala Dosa',
      variantName: 'Large',
      choices: [{ name: 'Cheese', count: 2 }],
      amount: { unit: 'piece', count: 2 },
      note: 'no onions',
      heldCourse: null,
    },
  ],
  note: null,
  reason: null,
  ...more,
});

/** What another dock asks for. */
export const ask = (content: BillSlip | KitchenSlip = bill(), more: object = {}) => ({
  changeId: randomUUID(),
  thingId: randomUUID(),
  partId: null as string | null,
  outletId: null as string | null,
  customerId: null as string | null,
  practice: false,
  asked: false,
  copy: false,
  madeOffline: false,
  content,
  ...more,
});
