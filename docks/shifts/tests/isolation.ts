import { randomUUID } from 'node:crypto';
import type { IsolationCases } from '@flicker/db/testing';

const ids = (tenantId: string) => ({ tenant_id: tenantId, id: randomUUID() });
const AT = '2026-12-28T06:30:00Z';
const LATER = '2026-12-28T12:30:00Z';

/** One entry per table. `pnpm check` runs these and fails when a table has none. */
export const isolationCases: IsolationCases = {
  dk_shifts_accounts: {
    row: (tenantId) => ({ ...ids(tenantId), counting_since: AT, read_until: AT }),
    change: { read_until: LATER },
  },
  dk_shifts_shifts: {
    row: (tenantId) => ({
      ...ids(tenantId),
      ...{ device_id: randomUUID(), device_name: 'Counter', opened_by: randomUUID() },
      ...{ opened_at: AT, opening_paise: 500_000, made_offline: false },
      ...{ close_id: randomUUID(), closed_at: LATER, day: '2026-12-28', counted_paise: 490_000 },
      ...{ cash_paise: 0, handed_paise: 0, paid_paise: 0, added_paise: 0, safe_paise: 0 },
      expected_paise: 500_000,
    }),
    change: { reason: 'Wrong change given' },
  },
  dk_shifts_cash: {
    row: (tenantId) => ({
      ...ids(tenantId),
      ...{ kind: 'taken', staff_id: randomUUID(), device_id: randomUUID() },
      ...{ amount_paise: 10_500, at: AT },
    }),
    change: { shift_id: randomUUID() },
  },
  dk_shifts_moves: {
    row: (tenantId) => ({
      ...ids(tenantId),
      ...{ shift_id: randomUUID(), kind: 'paid', amount_paise: 6_000, reason: 'Milk' },
      ...{ at: AT, day: '2026-12-28', made_offline: false },
    }),
    change: { undone_at: LATER },
  },
  dk_shifts_handovers: {
    row: (tenantId) => ({
      ...ids(tenantId),
      ...{ shift_id: randomUUID(), from_staff_id: randomUUID(), at: AT },
      ...{ expected_paise: 120_000, counted_paise: 120_000 },
    }),
    change: { undone_at: LATER },
  },
  dk_shifts_events: {
    row: (tenantId) => ({ ...ids(tenantId), name: 'Dinner', from_at: AT, to_at: LATER }),
    change: { removed_at: LATER },
  },
};
