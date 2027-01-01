import type { DockManifest } from '@flicker/dock-sdk';

export const billingManifest = {
  id: 'billing',
  number: 3,
  name: 'Billing and GST',
  screens: [],
  tables: [
    'dk_billing_businesses',
    'dk_billing_tax_rules',
    'dk_billing_series',
    'dk_billing_bills',
    'dk_billing_lines',
    'dk_billing_voids',
    'dk_billing_refunds',
    'dk_billing_charge_removals',
    'dk_billing_splits',
    'dk_billing_credit_series',
    'dk_billing_credit_notes',
    'dk_billing_credit_lines',
  ],
  capabilities: {
    provides: ['billing.records'],
    requires: [],
  },
  requiresDocks: [],
  usesDocks: ['orders', 'printing', 'rewards'],
  events: {
    sends: ['billing.bill.issued', 'billing.bill.changed'],
    consumes: [],
  },
  settings: {},
  setupQuestions: [],
  offline: {
    mode: 'queue',
    qrSupported: false,
  },
  behaviour: {
    alone: 'Staff type the items and amounts of a bill.',
    whenOff: 'No bill can be made or changed. Old bills stay readable.',
  },
} as const satisfies DockManifest;
