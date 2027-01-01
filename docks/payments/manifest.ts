import type { DockManifest } from '@flicker/dock-sdk';

export const paymentsManifest = {
  id: 'payments',
  number: 4,
  name: 'Payments',
  screens: [],
  tables: [
    'dk_payments_payments',
    'dk_payments_reversals',
    'dk_payments_returns',
    'dk_payments_accounts',
    'dk_payments_other_cash',
    'dk_payments_claims',
    'dk_payments_bills',
    'dk_payments_settings',
  ],
  capabilities: {
    provides: ['payments.records'],
    requires: [],
  },
  // What is paid is always a bill. How it got there is Billing's.
  requiresDocks: ['billing'],
  usesDocks: ['orders', 'qr'],
  events: {
    sends: ['payments.bill.paid'],
    consumes: ['billing.bill.issued', 'billing.bill.changed'],
  },
  settings: {},
  setupQuestions: [],
  offline: {
    mode: 'queue',
    qrSupported: false,
  },
  behaviour: {
    alone:
      'Needs Billing. With Orders, a paid bill marks its orders as paid. With QR ordering, guests pay by UPI from their phone.',
    whenOff: 'No payment can be recorded. Old ones stay readable.',
  },
} as const satisfies DockManifest;
