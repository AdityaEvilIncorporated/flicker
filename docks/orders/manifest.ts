import type { DockManifest } from '@flicker/dock-sdk';

export const ordersManifest = {
  id: 'orders',
  number: 2,
  name: 'Orders',
  screens: [],
  tables: [
    'dk_orders_letters',
    'dk_orders_orders',
    'dk_orders_lines',
    'dk_orders_cancelled_lines',
    'dk_orders_stages',
    'dk_orders_paid_marks',
    'dk_orders_undone_marks',
    'dk_orders_ended_sittings',
    'dk_orders_watchers',
  ],
  capabilities: {
    provides: ['orders.records'],
    requires: [],
  },
  requiresDocks: [],
  usesDocks: ['menu', 'tables', 'kitchen', 'qr'],
  events: {
    sends: [
      'orders.order.accepted',
      'orders.order.lines_added',
      'orders.order.line_cancelled',
      'orders.order.cancelled',
      'orders.order.stage_changed',
      'orders.order.moved',
      'orders.order.marked_paid',
    ],
    consumes: [
      'tables.sitting.moved',
      'tables.sitting.merged',
      'tables.sitting.ended',
      'qr.sitting.ended',
      // Only to show again what waits for the guests.
      'qr.order.question_changed',
      'kitchen.order.items_changed',
      'kitchen.order.ready',
      'kitchen.order.recalled',
    ],
  },
  settings: {
    takeawayOrdersOnWhatsapp: {
      label: 'Takeaway orders from phones go to WhatsApp',
      type: 'boolean',
      default: true,
    },
    counterPayFirst: {
      label: 'Counter customers pay first',
      type: 'boolean',
      default: true,
    },
    kitchenAfterPayment: {
      label: 'When they pay first, the kitchen starts after payment',
      type: 'boolean',
      default: true,
    },
  },
  setupQuestions: [
    {
      key: 'counterPayFirst',
      prompt: 'Do customers at the counter pay before their food is made?',
      required: false,
    },
  ],
  offline: {
    mode: 'queue',
    qrSupported: true,
  },
  behaviour: {
    alone: 'Counter, parcel and phone orders with a token. Staff type the items and prices.',
    whenOff: 'No order can be taken or changed. Orders already taken stay readable.',
  },
} as const satisfies DockManifest;
