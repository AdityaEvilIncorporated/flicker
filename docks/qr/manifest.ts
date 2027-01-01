import type { DockManifest } from '@flicker/dock-sdk';

export const qrManifest = {
  id: 'qr',
  number: 8,
  name: 'QR Ordering',
  screens: [
    'qr_orders',
    'qr_places',
    'qr_diner_menu',
    'qr_shared_cart',
    'qr_waiting_for_staff',
    'qr_order_status',
  ],
  tables: [
    'dk_qr_places',
    'dk_qr_practice_places',
    'dk_qr_sittings',
    'dk_qr_visit_links',
    'dk_qr_carts',
    'dk_qr_cart_items',
    'dk_qr_orders',
    'dk_qr_order_lines',
    'dk_qr_send_requests',
    'dk_qr_order_history',
    'dk_qr_super_waiters',
    'dk_qr_calls',
    'dk_qr_service',
    'dk_qr_order_changes',
    'dk_qr_disputes',
  ],
  capabilities: {
    provides: ['qr.ordering'],
    requires: [],
  },
  requiresDocks: ['menu'],
  usesDocks: ['tables', 'orders', 'kitchen', 'payments'],
  events: {
    sends: [
      'qr.order.sent',
      'qr.order.accepted',
      'qr.order.rejected',
      'qr.order.withdrawn',
      'qr.order.stage_changed',
      'qr.order.marked_paid',
      'qr.order.question_changed',
      'qr.call.opened',
      'qr.call.taken',
      'qr.call.closed',
      'qr.sitting.ended',
    ],
    consumes: [
      'tables.sitting.started',
      'tables.sitting.moved',
      'tables.sitting.merged',
      'tables.sitting.ended',
      // Only to tell the diners' phones to look again.
      'orders.order.lines_added',
      'orders.order.line_cancelled',
      'orders.order.cancelled',
      'orders.order.stage_changed',
      'orders.order.marked_paid',
      'kitchen.order.items_changed',
      'kitchen.order.ready',
      'kitchen.order.recalled',
      'menu.item.changed',
      'menu.item.sold_out',
      'menu.item.back',
      'menu.category.changed',
    ],
  },
  settings: {
    tableOrdersOnWhatsapp: {
      label: 'Table orders go to WhatsApp instead of the app',
      type: 'boolean',
      default: false,
    },
    acceptMode: {
      label: 'Orders staff must accept (every_order or first_order)',
      type: 'string',
      default: 'every_order',
    },
    approverMode: {
      label:
        'Who may accept orders (any_waiter, super_waiters, reception_or_manager, manager_only)',
      type: 'string',
      default: 'any_waiter',
    },
    maxWaitingPerPlace: {
      label: 'Maximum waiting orders per place',
      type: 'number',
      default: 5,
    },
  },
  setupQuestions: [
    {
      key: 'acceptMode',
      prompt: 'Should staff accept every QR order or only the first order of a visit?',
      required: false,
      choices: [
        { value: 'every_order', label: 'Every order' },
        { value: 'first_order', label: 'First order of each visit' },
      ],
    },
    {
      key: 'approverMode',
      prompt: 'Who should accept incoming QR orders?',
      required: false,
      choices: [
        { value: 'any_waiter', label: 'Any waiter' },
        { value: 'super_waiters', label: 'Chosen waiters' },
        { value: 'reception_or_manager', label: 'Reception or manager' },
        { value: 'manager_only', label: 'Manager only' },
      ],
    },
    {
      key: 'maxWaitingPerPlace',
      prompt: 'How many orders may wait for staff at one place at the same time?',
      required: false,
    },
  ],
  offline: {
    mode: 'queue',
    qrSupported: true,
  },
  behaviour: {
    alone:
      'Manages table, room and outdoor QR places, shared carts and orders. Requires Menu for items and prices, and keeps its own places and accepted orders when Tables or Orders are off.',
    whenOff:
      'Blocks new places, cart changes, sends, accepts and waiter calls; existing orders, history and open-order lookups stay readable.',
  },
} as const satisfies DockManifest;
