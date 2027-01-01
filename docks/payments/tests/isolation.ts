import { randomUUID } from 'node:crypto';
import type { IsolationCases } from '@flicker/db/testing';

const ids = (tenantId: string) => ({ tenant_id: tenantId, id: randomUUID() });
const AT = { at: '2026-12-28T06:30:00Z', day: '2026-12-28' };

/** One entry per table. `pnpm check` runs these and fails when a table has none. */
export const isolationCases: IsolationCases = {
  dk_payments_bills: {
    row: (tenantId) => ({
      ...ids(tenantId),
      ...{ bill_id: randomUUID(), number: 'A/2627/000001', day: AT.day, issued_at: AT.at },
      ...{ is_void: false, owed_paise: 10_500, paid_paise: 0 },
    }),
    change: { paid_paise: 500 },
  },
  dk_payments_payments: {
    row: (tenantId) => ({
      ...ids(tenantId),
      ...{ bill_id: randomUUID(), group_id: randomUUID(), method: 'cash', amount_paise: 10_500 },
      ...{ staff_id: randomUUID(), device_id: randomUUID(), made_offline: false },
      ...{ taken_at: AT.at, day: AT.day },
    }),
    change: { group_id: randomUUID() },
  },
  dk_payments_reversals: {
    row: (tenantId) => ({
      ...ids(tenantId),
      ...{ payment_id: randomUUID(), reason: 'Wrong amount', reversed_at: AT.at, day: AT.day },
    }),
    change: {},
  },
  dk_payments_returns: {
    row: (tenantId) => ({
      ...ids(tenantId),
      ...{ bill_id: randomUUID(), group_id: randomUUID(), method: 'cash', amount_paise: 100 },
      ...{ staff_id: randomUUID(), device_id: randomUUID(), returned_at: AT.at, day: AT.day },
    }),
    change: { group_id: randomUUID() },
  },
  dk_payments_accounts: {
    row: (tenantId) => ({
      ...ids(tenantId),
      ...{ bill_id: randomUUID(), group_id: randomUUID(), amount_paise: 100, at: AT.at },
    }),
    change: { group_id: randomUUID() },
  },
  dk_payments_other_cash: {
    row: (tenantId) => ({ ...ids(tenantId), amount_paise: 100, at: AT.at }),
    change: {},
  },
  dk_payments_claims: {
    row: (tenantId) => ({
      ...ids(tenantId),
      ...{ bill_id: randomUUID(), group_id: randomUUID(), visit_id: randomUUID() },
      ...{ place_name: 'Table 1', amount_paise: 100, started_at: AT.at },
    }),
    change: { said_at: AT.at },
  },
  dk_payments_settings: {
    row: (tenantId) => ({ ...ids(tenantId), upi_id: 'cafe@okbank' }),
    change: {},
  },
};
