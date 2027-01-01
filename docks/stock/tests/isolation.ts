import { randomUUID } from 'node:crypto';
import type { IsolationCases } from '@flicker/db/testing';

const ids = (tenantId: string) => ({ tenant_id: tenantId, id: randomUUID() });
const AT = '2026-12-28T06:30:00Z';

/** One entry per table. `pnpm check` runs these and fails when a table has none. */
export const isolationCases: IsolationCases = {
  dk_stock_items: {
    row: (tenantId) => ({ ...ids(tenantId), name: `Rice ${randomUUID()}`, unit: 'kg' }),
    change: { low: 5_000_000 },
  },
  dk_stock_amounts: {
    row: (tenantId) => ({
      ...ids(tenantId),
      ...{ item_id: randomUUID(), outlet_id: randomUUID(), amount: 2_000 },
    }),
    change: { amount: 3_000 },
  },
  dk_stock_moves: {
    row: (tenantId) => ({
      ...ids(tenantId),
      ...{ item_id: randomUUID(), change_id: randomUUID(), kind: 'wasted', amount: -500 },
      ...{ reason: 'Spoiled', in_count: false, made_offline: false, at: AT },
    }),
    change: {},
  },
  dk_stock_purchases: {
    row: (tenantId) => ({
      ...ids(tenantId),
      ...{ supplier: 'Sample Traders', day: '2026-12-28', total_paise: 150_000, at: AT },
    }),
    change: { taken_back_at: AT, taken_back_reason: 'Typed twice' },
  },
  dk_stock_purchase_lines: {
    row: (tenantId) => ({
      ...ids(tenantId),
      ...{ purchase_id: randomUUID(), position: 0, item_id: randomUUID() },
      ...{ amount: 25_000_000, price_paise: 150_000 },
    }),
    change: {},
  },
  dk_stock_recipes: {
    row: (tenantId) => ({ ...ids(tenantId), menu_item_id: randomUUID(), updated_at: AT }),
    change: { variant_name: 'Half' },
  },
  dk_stock_recipe_parts: {
    row: (tenantId) => ({
      ...ids(tenantId),
      ...{ recipe_id: randomUUID(), position: 0, item_id: randomUUID(), amount: 150_000 },
    }),
    change: {},
  },
  dk_stock_order_lines: {
    row: (tenantId) => ({ ...ids(tenantId), order_id: randomUUID(), seen_at: AT }),
    change: { put_back_at: AT },
  },
};
