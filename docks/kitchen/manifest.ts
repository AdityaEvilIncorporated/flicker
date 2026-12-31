import type { DockManifest } from '@flicker/dock-sdk';

export const kitchenManifest = {
  id: 'kitchen',
  number: 6,
  name: 'Kitchen',
  screens: [],
  tables: [
    'dk_kitchen_stations',
    'dk_kitchen_routes',
    'dk_kitchen_orders',
    'dk_kitchen_tickets',
    'dk_kitchen_items',
    'dk_kitchen_stopped_lines',
    'dk_kitchen_slips',
    'dk_kitchen_changes',
  ],
  capabilities: {
    provides: ['kitchen.tickets'],
    requires: [],
  },
  requiresDocks: [],
  usesDocks: ['menu', 'orders', 'printing'],
  events: {
    sends: ['kitchen.order.items_changed', 'kitchen.order.ready', 'kitchen.order.recalled'],
    consumes: [
      'orders.order.accepted',
      'orders.order.lines_added',
      'orders.order.line_cancelled',
      'orders.order.cancelled',
      'orders.order.stage_changed',
      'orders.order.moved',
    ],
  },
  settings: {},
  setupQuestions: [],
  offline: {
    mode: 'queue',
    qrSupported: true,
  },
  behaviour: {
    alone: 'Staff type tickets. The kitchen sees them by station and marks each item until served.',
    whenOff: 'No new tickets and no changes. Old tickets stay readable.',
  },
} as const satisfies DockManifest;
