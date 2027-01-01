import type { DockManifest } from '@flicker/dock-sdk';

export const reportsManifest = {
  id: 'reports',
  number: 13,
  name: 'Reports',
  screens: [],
  // It keeps nothing of its own: every figure is added up by the dock that has the records.
  tables: [],
  capabilities: {
    provides: [],
    requires: [],
  },
  requiresDocks: [],
  usesDocks: ['billing', 'orders', 'payments', 'shifts', 'menu', 'qr'],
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
    alone: 'Says which features it can report on. Each one that is on adds its part.',
    whenOff: 'The figures stay readable. No Excel file can be made.',
  },
} as const satisfies DockManifest;
