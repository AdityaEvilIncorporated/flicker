import type { DockManifest } from '@flicker/dock-sdk';

export const menuManifest = {
  id: 'menu',
  number: 1,
  name: 'Menu',
  screens: [],
  tables: [
    'dk_menu_categories',
    'dk_menu_taxes',
    'dk_menu_photos',
    'dk_menu_items',
    'dk_menu_variants',
    'dk_menu_groups',
    'dk_menu_choices',
    'dk_menu_combo_parts',
    'dk_menu_timed_menus',
    'dk_menu_timed_items',
    'dk_menu_outlet_items',
    'dk_menu_sold_out_marks',
    'dk_menu_changes',
    'dk_menu_look',
  ],
  capabilities: {
    provides: ['menu.prices'],
    requires: [],
  },
  requiresDocks: [],
  events: {
    sends: ['menu.item.changed', 'menu.item.sold_out', 'menu.item.back', 'menu.category.changed'],
    consumes: [],
  },
  settings: {
    whatsappNumber: {
      label: 'WhatsApp number for orders. Empty turns WhatsApp ordering off.',
      type: 'string',
      default: '',
    },
    whatsappTakeaway: { label: 'Takeaway orders on WhatsApp', type: 'boolean', default: true },
    // Kept here too, so that a diner's page asks Orders only where this is on.
    takeawayInApp: { label: 'Takeaway orders in the app', type: 'boolean', default: false },
    whatsappTables: { label: 'Table orders on WhatsApp', type: 'boolean', default: true },
  },
  setupQuestions: [
    {
      key: 'whatsappNumber',
      prompt: 'Which WhatsApp number should orders go to? Leave it empty for no WhatsApp orders.',
      required: false,
    },
  ],
  offline: {
    mode: 'queue',
    qrSupported: true,
  },
  behaviour: {
    alone: 'Keeps the menu with its prices, taxes, hours and sold-out marks, for staff to read.',
    whenOff: 'The menu cannot be changed or sold from. It stays readable for staff.',
  },
} as const satisfies DockManifest;
