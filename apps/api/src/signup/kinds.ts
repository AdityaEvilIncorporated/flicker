/** A kind of place only picks features to start with (specs/product.md). All can be changed. */
export const BUSINESS_KINDS = [
  {
    id: 'dining',
    name: 'Table service restaurant',
    hint: 'Order at the table, pay at the end',
    docks: ['menu', 'orders', 'billing', 'payments', 'tables', 'kitchen', 'qr'],
  },
  {
    id: 'cafe',
    name: 'Cafe with self pick-up',
    hint: 'Pay at the counter, then collect by token',
    docks: ['menu', 'orders', 'billing', 'payments', 'kitchen'],
  },
  {
    id: 'mixed',
    name: 'Tables and takeaway',
    hint: 'Table service with a parcel counter',
    docks: ['menu', 'orders', 'billing', 'payments', 'tables', 'kitchen', 'qr'],
  },
  {
    id: 'stall',
    name: 'Quick stall',
    hint: 'Order, pay, call the token',
    docks: ['menu', 'orders', 'payments'],
  },
  {
    id: 'reception',
    name: 'QR orders at reception',
    hint: 'Guests scan, the desk accepts',
    docks: ['menu', 'qr'],
  },
  {
    id: 'menu-only',
    name: 'Menu to scan',
    hint: 'A menu guests read on their phone',
    docks: ['menu'],
  },
  {
    id: 'follow-up',
    name: 'Only bring guests back',
    hint: 'Keep your billing, add punch cards and messages',
    docks: ['punch-card', 'follow-ups'],
  },
  { id: 'other', name: 'Something else', hint: 'Pick the features yourself', docks: [] },
] as const;

export const KIND_IDS = BUSINESS_KINDS.map((k) => k.id) as [string, ...string[]];
