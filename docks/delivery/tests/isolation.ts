import { randomUUID } from 'node:crypto';
import type { IsolationCases } from '@flicker/db/testing';

const ids = (tenantId: string) => ({ tenant_id: tenantId, id: randomUUID() });
const AT = '2026-12-28T06:30:00Z';
const DAY = '2026-12-28';

/** One entry per table. `pnpm check` runs these and fails when a table has none. */
export const isolationCases: IsolationCases = {
  dk_delivery_deliveries: {
    row: (tenantId) => ({ ...ids(tenantId), total_paise: 25_000, day: DAY, taken_at: AT }),
    change: { collect_paise: 0 },
  },
  dk_delivery_lines: {
    row: (tenantId) => ({
      ...ids(tenantId),
      ...{ delivery_id: randomUUID(), position: 0, name: 'Dosa', unit: 'piece', quantity: 2 },
    }),
    change: { packed_at: AT },
  },
  dk_delivery_steps: {
    row: (tenantId) => ({
      ...ids(tenantId),
      ...{ delivery_id: randomUUID(), step: 'packed', made_offline: false, at: AT },
    }),
    change: {},
  },
  dk_delivery_handovers: {
    row: (tenantId) => ({
      ...ids(tenantId),
      ...{ from_staff_id: randomUUID(), expected_paise: 500, counted_paise: 500, at: AT },
    }),
    change: {},
  },
  dk_delivery_handed: {
    row: (tenantId) => ({ ...ids(tenantId), handover_id: randomUUID() }),
    change: {},
  },
  dk_delivery_payouts: {
    row: (tenantId) => ({ ...ids(tenantId), app: 'Sample App', from_day: DAY, to_day: DAY }),
    change: { removed_at: AT },
  },
  dk_delivery_payout_lines: {
    row: (tenantId) => ({
      ...ids(tenantId),
      ...{ payout_id: randomUUID(), position: 0, app_number: 'A1', value_paise: 25_000 },
    }),
    change: {},
  },
};
