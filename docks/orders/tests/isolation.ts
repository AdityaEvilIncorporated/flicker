import { randomUUID } from 'node:crypto';
import type { IsolationCases } from '@flicker/db/testing';

const ids = (tenantId: string) => ({ tenant_id: tenantId, id: randomUUID() });
const NOON = '2026-12-28T06:30:00Z';
// Never the same twice, as a restaurant's letters must differ. Random ones sometimes were not.
let made = 0;
const letter = () => {
  const n = made++;
  return [n >> 6, n >> 3, n].map((part) => 'ABCDEFGH'[part & 7]).join('');
};

/**
 * One entry per table. `pnpm check` runs these and fails when a table has none. Links are checked
 * when a transaction is saved and these never are, so what a row points to need not exist.
 */
export const isolationCases: IsolationCases = {
  dk_orders_letters: {
    row: (tenantId) => ({ ...ids(tenantId), letter: letter() }),
    change: { chosen_at: NOON },
  },
  dk_orders_orders: {
    row: (tenantId) => ({
      ...ids(tenantId),
      channel: 'dine_in',
      stage: 'accepted',
      source: 'staff',
      placed_at: NOON,
    }),
    change: { stage: 'ready' },
  },
  // Only ever added, so there is no change to try.
  dk_orders_lines: {
    row: (tenantId) => ({
      ...ids(tenantId),
      order_id: randomUUID(),
      position: 1,
      added_with: randomUUID(),
      name: 'Tea',
      unit: 'piece',
      quantity: 2,
      unit_paise: 1_000,
      line_paise: 2_000,
      added_at: NOON,
    }),
    change: {},
  },
  dk_orders_cancelled_lines: {
    row: (tenantId) => ({
      ...ids(tenantId),
      order_id: randomUUID(),
      line_id: randomUUID(),
      reason: 'Changed their mind',
      cancelled_at: NOON,
    }),
    change: {},
  },
  dk_orders_stages: {
    row: (tenantId) => ({
      ...ids(tenantId),
      order_id: randomUUID(),
      stage: 'ready',
      reached_at: NOON,
    }),
    change: {},
  },
  dk_orders_paid_marks: {
    row: (tenantId) => ({
      ...ids(tenantId),
      order_id: randomUUID(),
      amount_paise: 2_000,
      marked_at: NOON,
    }),
    change: {},
  },
  dk_orders_undone_marks: {
    row: (tenantId) => ({
      ...ids(tenantId),
      order_id: randomUUID(),
      mark_id: randomUUID(),
      undone_at: NOON,
    }),
    change: {},
  },
  dk_orders_ended_sittings: {
    row: (tenantId) => ids(tenantId),
    change: {},
  },
  dk_orders_watchers: {
    row: (tenantId) => ({ ...ids(tenantId), visit_id: randomUUID() }),
    change: { created_at: NOON },
  },
};
