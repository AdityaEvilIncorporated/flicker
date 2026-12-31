import { randomUUID } from 'node:crypto';
import type { IsolationCases } from '@flicker/db/testing';

const ids = (tenantId: string) => ({ tenant_id: tenantId, id: randomUUID() });

let sendSeq = 0;

/** Links are checked when a transaction is saved and these never are, so what a row points to need not exist. */
export const isolationCases: IsolationCases = {
  dk_qr_places: {
    row: (tenantId) => ({
      ...ids(tenantId),
      kind: 'room',
      name: `Room ${randomUUID().slice(0, 8)}`,
    }),
    change: { name: 'Room Updated' },
  },
  // Append-only: SELECT and INSERT only.
  dk_qr_practice_places: { row: ids, change: {} },
  dk_qr_sittings: {
    row: (tenantId) => ({
      ...ids(tenantId),
      owner_kind: 'spot',
      place_id: randomUUID(),
      place_name: 'Garden 1',
    }),
    change: { place_name: 'Garden 2' },
  },
  dk_qr_carts: {
    row: (tenantId) => ({
      ...ids(tenantId),
      place_id: randomUUID(),
      status: 'open',
      version: 1,
    }),
    change: { version: 2 },
  },
  dk_qr_visit_links: {
    row: (tenantId) => ({
      ...ids(tenantId),
      visit_id: randomUUID(),
      place_id: randomUUID(),
      cart_id: randomUUID(),
    }),
    change: { sitting_id: randomUUID() },
  },
  dk_qr_cart_items: {
    row: (tenantId) => ({
      ...ids(tenantId),
      cart_id: randomUUID(),
      item_id: randomUUID(),
      choices: '[]',
      amount: JSON.stringify({ unit: 'piece', count: 1 }),
      added_by_visit_id: randomUUID(),
      state: 'active',
    }),
    change: { note: 'No onions' },
  },
  dk_qr_orders: {
    row: (tenantId) => ({
      ...ids(tenantId),
      place_id: randomUUID(),
      place_kind: 'outdoor',
      place_name: 'Lawn 1',
      place_owner: 'spot',
      sent_by_visit_id: randomUUID(),
      channel: 'dine_in',
      status: 'waiting',
      storage: 'waiting',
      stage: 'waiting',
      total_paise: 15000,
    }),
    change: { note: 'Less spicy' },
  },
  dk_qr_order_lines: {
    row: (tenantId) => ({
      ...ids(tenantId),
      order_id: randomUUID(),
      item_id: randomUUID(),
      category_id: randomUUID(),
      name: 'Masala Dosa',
      chosen_choices: '[]',
      priced_choices: '[]',
      parts: '[]',
      amount: JSON.stringify({ unit: 'piece', count: 1 }),
      unit_paise: 10000,
      line_paise: 10000,
      tax_class: 'gst_5',
    }),
    change: { note: 'Crispy' },
  },
  // Append-only: SELECT and INSERT only.
  dk_qr_send_requests: {
    row: (tenantId) => ({
      ...ids(tenantId),
      cart_id: randomUUID(),
      cart_version: ++sendSeq,
      order_id: randomUUID(),
    }),
    change: {},
  },
  // Append-only: SELECT and INSERT only.
  dk_qr_order_history: {
    row: (tenantId) => ({
      ...ids(tenantId),
      order_id: randomUUID(),
      action: 'sent',
      actor_kind: 'diner',
      actor_id: randomUUID(),
      snapshot: JSON.stringify({ status: 'waiting' }),
    }),
    change: {},
  },
  dk_qr_super_waiters: {
    row: (tenantId) => ({
      ...ids(tenantId),
      staff_id: randomUUID(),
      active: true,
    }),
    change: { active: false },
  },
  dk_qr_calls: {
    row: (tenantId) => ({
      ...ids(tenantId),
      place_id: randomUUID(),
      place_kind: 'table',
      place_name: 'Table 1',
      place_owner: 'table',
      reason: 'water',
      opened_at: new Date().toISOString(),
      opened_by_visit_id: randomUUID(),
    }),
    change: { note: 'Cold water' },
  },
  dk_qr_service: {
    row: (tenantId) => ids(tenantId),
    change: { paused: true },
  },
  dk_qr_order_changes: {
    row: (tenantId) => ({
      ...ids(tenantId),
      order_id: randomUUID(),
      kind: 'edit',
      lines: '[]',
      total_paise: 12000,
      proposed_by_kind: 'staff',
      proposed_by_staff_id: randomUUID(),
    }),
    change: { reason: 'Coffee is finished' },
  },
  dk_qr_disputes: {
    row: (tenantId) => ({
      ...ids(tenantId),
      order_id: randomUUID(),
      line_id: randomUUID(),
      line_name: 'Masala Dosa',
      opened_by_visit_id: randomUUID(),
    }),
    change: { closed_at: new Date().toISOString() },
  },
};
