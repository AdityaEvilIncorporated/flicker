import type { DockManifest } from '@flicker/dock-sdk';

export const billingManifest = {
  id: 'billing',
  number: 3,
  name: 'Billing and GST',
  screens: [],
  tables: [],
  capabilities: {
    provides: [],
    requires: [],
  },
  requiresDocks: [],
  usesDocks: [],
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
    alone: 'Runs independently without other docks.',
    whenOff: 'New writes return 403; existing records stay readable.',
  },
} as const satisfies DockManifest;
