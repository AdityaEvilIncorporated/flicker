import type { DockManifest } from '@flicker/dock-sdk';

export const stockManifest = {
  id: 'stock',
  number: 10,
  name: 'Stock and recipes',
  screens: [],
  tables: [
    'dk_stock_items',
    'dk_stock_amounts',
    'dk_stock_moves',
    'dk_stock_purchases',
    'dk_stock_purchase_lines',
    'dk_stock_recipes',
    'dk_stock_recipe_parts',
    'dk_stock_order_lines',
  ],
  capabilities: {
    provides: ['stock.records'],
    requires: [],
  },
  requiresDocks: [],
  usesDocks: ['menu', 'orders'],
  events: {
    sends: [],
    consumes: [
      'orders.order.accepted',
      'orders.order.lines_added',
      'orders.order.line_cancelled',
      'orders.order.cancelled',
    ],
  },
  settings: {},
  setupQuestions: [],
  offline: {
    mode: 'queue',
    qrSupported: false,
  },
  behaviour: {
    alone:
      'Purchases, counts and wastage are typed in. Without Menu and Orders nothing is taken out by itself.',
    whenOff: 'Nothing is counted or taken out. The list, purchases and history stay readable.',
  },
} as const satisfies DockManifest;
