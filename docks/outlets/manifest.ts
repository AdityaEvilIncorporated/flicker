import type { DockManifest } from '@flicker/dock-sdk';

export const outletsManifest = {
  id: 'outlets',
  number: 14,
  name: 'Outlets',
  screens: [],
  // The outlets themselves are the base's, because every record names one. Own prices are Menu's.
  tables: [],
  capabilities: {
    provides: [],
    requires: [],
  },
  requiresDocks: [],
  usesDocks: ['menu', 'orders', 'billing'],
  events: {
    sends: [],
    consumes: [],
  },
  settings: {},
  setupQuestions: [],
  offline: {
    mode: 'none',
    qrSupported: false,
  },
  behaviour: {
    alone:
      'Adds, renames and closes outlets. Prices need Menu, and comparing needs Billing or Orders.',
    whenOff:
      'Outlets that are there go on working. None is added or closed, and no price is changed.',
  },
} as const satisfies DockManifest;
