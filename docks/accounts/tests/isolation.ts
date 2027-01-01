import { randomUUID } from 'node:crypto';
import type { IsolationCases } from '@flicker/db/testing';

const ids = (tenantId: string) => ({ tenant_id: tenantId, id: randomUUID() });
const AT = { at: '2026-12-28T06:30:00Z', day: '2026-12-28' };

/** One entry per table. `pnpm check` runs these and fails when a table has none. */
export const isolationCases: IsolationCases = {
  dk_accounts_photos: {
    row: (tenantId) => ({ ...ids(tenantId), jpeg: Buffer.from([1]) }),
    change: {},
  },
  dk_accounts_expenses: {
    row: (tenantId) => ({
      ...ids(tenantId),
      ...{ day: AT.day, kind: 'rent', amount_paise: 100, paid_by: 'bank' },
    }),
    change: { taken_back_at: AT.at, taken_back_reason: 'Typed twice' },
  },
  dk_accounts_customers: {
    row: (tenantId) => ({ ...ids(tenantId), limit_paise: 100 }),
    change: { limit_paise: 200 },
  },
  dk_accounts_entries: {
    row: (tenantId) => ({
      ...ids(tenantId),
      ...{ ...AT, customer_id: randomUUID(), kind: 'owed', amount_paise: 100 },
    }),
    // The text is only ever emptied, with its customer. Here it is empty already.
    change: { note: null },
  },
};
