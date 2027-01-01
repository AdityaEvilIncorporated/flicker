import { randomUUID } from 'node:crypto';
import type { IsolationCases } from '@flicker/db/testing';
import { newPublicCode } from '@flicker/station/public';

const ids = (tenantId: string) => ({ tenant_id: tenantId, id: randomUUID() });

/**
 * One entry per table. `pnpm check` runs these and fails when a table has none. Links are checked
 * when a transaction is saved and these never are, so what a row points to need not exist.
 */
export const isolationCases: IsolationCases = {
  dk_catering_events: {
    row: (tenantId) => ({ ...ids(tenantId), customer_id: randomUUID(), code: newPublicCode() }),
    change: { words: '{}' },
  },
  dk_catering_versions: {
    row: (tenantId) => ({
      ...ids(tenantId),
      ...{ event_id: randomUUID(), customer_id: randomUUID(), number: 1, about: '{}' },
      ...{ event_day: '2027-01-20', event_minute: 780, guests: 80, lines: '[{}]' },
      ...{ valid_until: '2027-01-10', tax_class: 'exempt', subtotal_paise: 100 },
      ...{ taxable_paise: 100, cgst_paise: 0, sgst_paise: 0, round_off_paise: 0 },
      total_paise: 100,
    }),
    change: { guests: 90 },
  },
  dk_catering_answers: {
    row: (tenantId) => ({
      ...ids(tenantId),
      ...{ event_id: randomUUID(), customer_id: randomUUID(), version_id: randomUUID() },
      ...{ kind: 'agreed', said: '{}', answered_at: '2027-01-04T06:30:00Z' },
    }),
    change: { said: null },
  },
  dk_catering_payments: {
    row: (tenantId) => ({
      ...ids(tenantId),
      ...{ event_id: randomUUID(), kind: 'payment', amount_paise: 100, way: 'cash' },
      day: '2027-01-04',
    }),
    change: {},
  },
};
