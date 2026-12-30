import type { DockManifest } from '@flicker/dock-sdk';

export const tablesManifest = {
  id: 'tables',
  number: 5,
  name: 'Tables',
  screens: [],
  tables: [
    'dk_tables_sections',
    'dk_tables_tables',
    'dk_tables_sittings',
    'dk_tables_places',
    'dk_tables_moved_visits',
    'dk_tables_orders',
    'dk_tables_issues',
    'dk_tables_guests',
    'dk_tables_changes',
  ],
  capabilities: {
    provides: ['tables.floor'],
    requires: [],
  },
  requiresDocks: [],
  usesDocks: ['orders', 'qr'],
  events: {
    sends: [
      'tables.table.changed',
      'tables.sitting.started',
      'tables.sitting.moved',
      'tables.sitting.merged',
      'tables.sitting.ended',
      'tables.issue.reported',
      'tables.issue.closed',
    ],
    consumes: [
      'orders.order.marked_paid',
      'qr.order.accepted',
      'qr.order.marked_paid',
      // These only make open floor screens look again.
      'orders.order.accepted',
      'orders.order.lines_added',
      'orders.order.line_cancelled',
      'orders.order.cancelled',
      'orders.order.stage_changed',
      'orders.order.moved',
      'qr.order.sent',
      'qr.order.rejected',
      'qr.order.withdrawn',
      'qr.order.stage_changed',
      'qr.call.opened',
      'qr.call.taken',
      'qr.call.closed',
    ],
  },
  settings: {
    callOverdueMinutes: {
      label: 'Minutes until an unanswered call turns the table red',
      type: 'number',
      default: 2,
    },
    issueOverdueMinutes: {
      label: 'Minutes until an open problem turns the table red',
      type: 'number',
      default: 5,
    },
  },
  setupQuestions: [],
  offline: {
    mode: 'queue',
    qrSupported: true,
  },
  behaviour: {
    alone: 'Staff seat, move, join and free parties, and mark the bill due or paid by hand.',
    whenOff: 'Nobody can be seated, moved or freed. The floor and past parties stay readable.',
  },
} as const satisfies DockManifest;
