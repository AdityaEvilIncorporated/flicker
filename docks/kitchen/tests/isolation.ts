import { randomUUID } from 'node:crypto';
import type { IsolationCases } from '@flicker/db/testing';

const ids = (tenantId: string) => ({ tenant_id: tenantId, id: randomUUID() });
const now = () => new Date();

/**
 * One entry per table. `pnpm check` runs these and fails when a table has none. Links are checked
 * when a transaction is saved and these never are, so what a row points to need not exist.
 */
export const isolationCases: IsolationCases = {
  dk_kitchen_stations: {
    row: (tenantId) => ({
      ...ids(tenantId),
      name: 'Dosa',
      target_minutes: 15,
      screen: true,
      slip: false,
      spoken: false,
    }),
    change: { name: 'Drinks' },
  },
  dk_kitchen_routes: {
    row: (tenantId) => ({ ...ids(tenantId), kind: 'item', station_id: randomUUID() }),
    change: { station_id: randomUUID() },
  },
  dk_kitchen_orders: {
    row: (tenantId) => ({ ...ids(tenantId), label: 'T4', typed: true }),
    change: { label: 'T5' },
  },
  dk_kitchen_tickets: {
    row: (tenantId) => ({
      ...ids(tenantId),
      order_id: randomUUID(),
      station_id: randomUUID(),
      batch_id: randomUUID(),
      mark: 'new',
      day: '2026-12-28',
      number: 1,
      item_ids: [randomUUID()],
      created_at: now(),
      to_tell: false,
    }),
    change: { done_at: now() },
  },
  dk_kitchen_items: {
    row: (tenantId) => ({
      ...ids(tenantId),
      order_id: randomUUID(),
      line_id: randomUUID(),
      part: 0,
      ticket_id: randomUUID(),
      station_id: randomUUID(),
      name: 'Masala Dosa',
      choices: JSON.stringify([]),
      unit: 'piece',
      quantity: 2,
      held: false,
      start_at: now(),
    }),
    change: { state: 'ready' },
  },
  dk_kitchen_stopped_lines: {
    row: (tenantId) => ({
      ...ids(tenantId),
      order_id: randomUUID(),
      reason: 'Changed their mind',
      created_at: now(),
    }),
    change: {},
  },
  dk_kitchen_slips: {
    row: (tenantId) => ({
      ...ids(tenantId),
      ticket_id: randomUUID(),
      copy: false,
      created_at: now(),
    }),
    change: { printed_at: now() },
  },
  dk_kitchen_changes: {
    row: (tenantId) => ({
      ...ids(tenantId),
      action: 'move_items',
      request_hash: 'x',
      answer: JSON.stringify({}),
    }),
    change: {},
  },
};
