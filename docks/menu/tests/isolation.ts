import { randomUUID } from 'node:crypto';
import type { IsolationCases } from '@flicker/db/testing';

const ids = (tenantId: string) => ({ tenant_id: tenantId, id: randomUUID() });

/**
 * One entry per table. `pnpm check` runs these and fails when a table has none. Links are checked
 * when a transaction is saved and these never are, so what a row points to need not exist.
 */
export const isolationCases: IsolationCases = {
  dk_menu_categories: {
    row: (tenantId) => ({ ...ids(tenantId), name: 'Starters' }),
    change: { name: 'Snacks' },
  },
  dk_menu_taxes: {
    row: (tenantId) => ({ ...ids(tenantId), name: 'GST 5%', tax_class: 'gst_5' }),
    change: { tax_class: 'gst_18' },
  },
  dk_menu_look: {
    row: (tenantId) => ({
      ...ids(tenantId),
      theme: 'warm',
      show_photos: true,
    }),
    change: { theme: 'dark' },
  },
  dk_menu_photos: {
    row: (tenantId) => ({ ...ids(tenantId), jpeg: Buffer.from([0xff, 0xd8, 0xff, 0xd9]) }),
    change: {},
  },
  dk_menu_items: {
    row: (tenantId) => ({
      ...ids(tenantId),
      category_id: randomUUID(),
      tax_id: randomUUID(),
      name: 'Lemon Rice',
      diet: 'veg',
      sold_by: 'piece',
      price_paise: 9_000,
    }),
    change: { price_paise: 9_500 },
  },
  dk_menu_variants: {
    row: (tenantId) => ({
      ...ids(tenantId),
      item_id: randomUUID(),
      name: 'Large',
      price_paise: 12_000,
    }),
    change: { sold_out: true },
  },
  dk_menu_groups: {
    row: (tenantId) => ({
      ...ids(tenantId),
      item_id: randomUUID(),
      name: 'Extras',
      min_count: 0,
      max_count: 2,
    }),
    change: { max_count: 3 },
  },
  dk_menu_choices: {
    row: (tenantId) => ({
      ...ids(tenantId),
      group_id: randomUUID(),
      name: 'Cheese',
      price_paise: 3_000,
    }),
    change: { sold_out: true },
  },
  dk_menu_combo_parts: {
    row: (tenantId) => ({
      ...ids(tenantId),
      combo_id: randomUUID(),
      item_id: randomUUID(),
      count: 1,
    }),
    change: { count: 2 },
  },
  dk_menu_timed_menus: {
    row: (tenantId) => ({
      ...ids(tenantId),
      name: 'Breakfast',
      from_minute: 420,
      to_minute: 690,
      days: [1, 2, 3],
    }),
    change: { to_minute: 720 },
  },
  dk_menu_timed_items: {
    row: (tenantId) => ({
      ...ids(tenantId),
      timed_menu_id: randomUUID(),
      item_id: randomUUID(),
    }),
    change: {},
  },
  dk_menu_outlet_items: {
    row: (tenantId) => ({
      ...ids(tenantId),
      outlet_id: randomUUID(),
      target_id: randomUUID(),
      price_paise: 9_900,
    }),
    change: { left_out: true },
  },
  dk_menu_sold_out_marks: {
    row: (tenantId) => ({
      ...ids(tenantId),
      item_id: randomUUID(),
      target_id: randomUUID(),
      sold_out: true,
      marked_at: new Date(),
      applied: true,
    }),
    change: {},
  },
  dk_menu_changes: {
    row: (tenantId) => ({
      ...ids(tenantId),
      action: 'add_item',
      request_hash: 'x',
      answer: JSON.stringify({}),
    }),
    change: {},
  },
};
