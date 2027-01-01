import type { DockManifest } from '@flicker/dock-sdk';

export const accountsManifest = {
  id: 'accounts',
  number: 11,
  name: 'Accounts',
  screens: [],
  tables: [
    'dk_accounts_expenses',
    'dk_accounts_photos',
    'dk_accounts_customers',
    'dk_accounts_entries',
  ],
  capabilities: {
    provides: [],
    requires: [],
  },
  requiresDocks: [],
  usesDocks: ['billing', 'payments', 'shifts', 'stock'],
  events: {
    sends: [],
    consumes: ['billing.bill.changed', 'payments.bill.paid'],
  },
  settings: {},
  setupQuestions: [],
  offline: {
    mode: 'none',
    qrSupported: false,
  },
  behaviour: {
    alone:
      'Expenses and what customers owe are typed in. Sales and the files for the accountant need Billing.',
    whenOff: 'Nothing can be added. Expenses, accounts and old months stay readable.',
  },
} as const satisfies DockManifest;
