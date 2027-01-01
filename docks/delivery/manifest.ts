import type { DockManifest } from '@flicker/dock-sdk';

export const deliveryManifest = {
  id: 'delivery',
  number: 19,
  name: 'Delivery',
  screens: [],
  tables: [
    'dk_delivery_deliveries',
    'dk_delivery_lines',
    'dk_delivery_steps',
    'dk_delivery_handovers',
    'dk_delivery_handed',
    'dk_delivery_payouts',
    'dk_delivery_payout_lines',
  ],
  capabilities: {
    provides: [],
    requires: [],
  },
  requiresDocks: [],
  usesDocks: ['orders', 'billing'],
  events: {
    sends: [],
    consumes: [
      'orders.order.accepted',
      'orders.order.lines_added',
      'orders.order.line_cancelled',
      'orders.order.cancelled',
      'orders.order.marked_paid',
      'billing.bill.issued',
      'billing.bill.changed',
    ],
  },
  settings: {},
  setupQuestions: [],
  offline: {
    mode: 'queue',
    qrSupported: false,
  },
  behaviour: {
    alone: 'Deliveries are typed in, also those that come through an app.',
    whenOff: 'Nothing new goes out. Old deliveries, cash and payouts stay readable.',
  },
} as const satisfies DockManifest;
