import { randomUUID } from 'node:crypto';
import type { IsolationCases } from '@flicker/db/testing';

const ids = (tenantId: string) => ({ tenant_id: tenantId, id: randomUUID() });
const AT = '2026-12-28T06:30:00Z';
const LATER = '2026-12-28T12:30:00Z';
const DAY = '2026-12-28';
let days = 0;
/** One restaurant has one split a day, and the check adds more than one row for each. */
const nextDay = () => new Date(Date.UTC(2026, 0, 1 + days++)).toISOString().slice(0, 10);

/** One entry per table. `pnpm check` runs these and fails when a table has none. */
export const isolationCases: IsolationCases = {
  dk_staff_entries: {
    row: (tenantId) => ({ ...ids(tenantId), staff_id: randomUUID(), day: DAY, in_at: AT }),
    change: { out_at: LATER },
  },
  dk_staff_changes: {
    row: (tenantId) => ({
      ...ids(tenantId),
      ...{ entry_id: randomUUID(), kind: 'in', how: 'code', in_at: AT, at: AT },
      ...{ by_staff_id: randomUUID(), made_offline: false },
    }),
    change: {},
  },
  dk_staff_keys: {
    row: (tenantId) => ({ ...ids(tenantId), code_secret: 'x'.repeat(43) }),
    change: {},
  },
  dk_staff_points: {
    row: (tenantId) => ({ ...ids(tenantId), is_on: true, changed_at: AT }),
    change: { is_on: false },
  },
  dk_staff_shifts: {
    row: (tenantId) => ({
      ...ids(tenantId),
      ...{ staff_id: randomUUID(), day: DAY, from_minute: 540, to_minute: 1020 },
    }),
    change: { to_minute: 1080 },
  },
  dk_staff_tips: {
    row: (tenantId) => ({
      ...ids(tenantId),
      ...{ day: nextDay(), upi_paise: 150_000, cash_paise: 90_000, way: 'equal', at: AT },
    }),
    change: { replaced_at: LATER },
  },
  dk_staff_tip_shares: {
    row: (tenantId) => ({
      ...ids(tenantId),
      ...{ tip_id: randomUUID(), staff_id: randomUUID(), minutes: 480, amount_paise: 40_000 },
    }),
    change: {},
  },
  dk_staff_file_names: {
    row: (tenantId) => ({ ...ids(tenantId), file_name: randomUUID(), staff_id: randomUUID() }),
    change: { staff_id: randomUUID() },
  },
};
