import { randomUUID } from 'node:crypto';
import type { IsolationCases } from '@flicker/db/testing';

const ids = (tenantId: string) => ({ tenant_id: tenantId, id: randomUUID() });

/**
 * One entry per table. `pnpm check` runs these and fails when a table has none. Links are checked
 * when a transaction is saved and these never are, so what a row points to need not exist.
 */
export const isolationCases: IsolationCases = {
  dk_tables_sections: {
    row: (tenantId) => ({ ...ids(tenantId), name: `Hall ${randomUUID().slice(0, 8)}` }),
    change: { position: 2 },
  },
  dk_tables_tables: {
    row: (tenantId) => ({ ...ids(tenantId), name: `T ${randomUUID().slice(0, 8)}`, seats: 4 }),
    change: { seats: 6 },
  },
  dk_tables_sittings: {
    row: (tenantId) => ({ ...ids(tenantId), guests: 2 }),
    change: { bill: 'due' },
  },
  dk_tables_places: {
    row: (tenantId) => ({
      ...ids(tenantId),
      sitting_id: randomUUID(),
      table_id: randomUUID(),
      position: 0,
    }),
    change: { position: 1 },
  },
  dk_tables_moved_visits: {
    row: (tenantId) => ({ ...ids(tenantId), sitting_id: randomUUID() }),
    change: {},
  },
  dk_tables_orders: {
    row: (tenantId) => ({ ...ids(tenantId), sitting_id: randomUUID() }),
    change: { paid_at: new Date() },
  },
  dk_tables_issues: {
    row: (tenantId) => ({ ...ids(tenantId), sitting_id: randomUUID(), kind: 'late' }),
    change: { closed_at: new Date() },
  },
  dk_tables_guests: {
    row: (tenantId) => ({
      ...ids(tenantId),
      customer_id: randomUUID(),
      guests: 2,
      arrived_at: new Date(),
    }),
    change: { guests: 3 },
  },
  dk_tables_changes: {
    row: (tenantId) => ({ ...ids(tenantId), request_hash: 'x' }),
    change: { answer: JSON.stringify({}) },
  },
};
