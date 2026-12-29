import { randomUUID } from 'node:crypto';
import type { IsolationCases } from '@flicker/db/testing';

const ids = (tenantId: string) => ({ tenant_id: tenantId, id: randomUUID() });

const parentIds = new Map<
  string,
  { cartId: string; orderId: string; placeId: string; visitId: string }
>();
function getParents(tenantId: string) {
  let existing = parentIds.get(tenantId);
  if (existing === undefined) {
    existing = {
      cartId: randomUUID(),
      orderId: randomUUID(),
      placeId: randomUUID(),
      visitId: randomUUID(),
    };
    parentIds.set(tenantId, existing);
  }
  return existing;
}

let sendSeq = 0;

function cartParent(tenantId: string) {
  const p = getParents(tenantId);
  return {
    table: 'dk_qr_carts',
    row: { tenant_id: tenantId, id: p.cartId, place_id: p.placeId, status: 'open', version: 1 },
  };
}

function orderParent(tenantId: string) {
  const p = getParents(tenantId);
  return {
    table: 'dk_qr_orders',
    row: {
      tenant_id: tenantId,
      id: p.orderId,
      place_id: p.placeId,
      place_kind: 'room',
      place_name: 'Room 101',
      place_owner: 'spot',
      sent_by_visit_id: p.visitId,
      channel: 'dine_in',
      status: 'waiting',
      storage: 'waiting',
      stage: 'waiting',
      total_paise: 10000,
    },
  };
}

export const isolationCases: IsolationCases = {
  dk_qr_places: {
    row: (tenantId) => ({
      ...ids(tenantId),
      kind: 'room',
      name: `Room ${randomUUID().slice(0, 8)}`,
    }),
    change: { name: 'Room Updated' },
  },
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
    parents: (tenantId) => [cartParent(tenantId)],
    row: (tenantId) => ({
      ...ids(tenantId),
      visit_id: randomUUID(),
      place_id: getParents(tenantId).placeId,
      cart_id: getParents(tenantId).cartId,
    }),
    change: { sitting_id: randomUUID() },
  },
  dk_qr_cart_items: {
    parents: (tenantId) => [cartParent(tenantId)],
    row: (tenantId) => ({
      ...ids(tenantId),
      cart_id: getParents(tenantId).cartId,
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
    parents: (tenantId) => [orderParent(tenantId)],
    row: (tenantId) => ({
      ...ids(tenantId),
      order_id: getParents(tenantId).orderId,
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
    parents: (tenantId) => [cartParent(tenantId), orderParent(tenantId)],
    row: (tenantId) => ({
      ...ids(tenantId),
      cart_id: getParents(tenantId).cartId,
      cart_version: ++sendSeq,
      order_id: getParents(tenantId).orderId,
    }),
    change: {},
  },
  // Append-only: SELECT and INSERT only.
  dk_qr_order_history: {
    parents: (tenantId) => [orderParent(tenantId)],
    row: (tenantId) => ({
      ...ids(tenantId),
      order_id: getParents(tenantId).orderId,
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
};
