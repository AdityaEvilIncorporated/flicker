import { randomUUID } from 'node:crypto';
import type { IsolationCases } from '@flicker/db/testing';
import { newPublicCode } from '@flicker/station/public';

const ids = (tenantId: string) => ({ tenant_id: tenantId, id: randomUUID() });
/** A code is there once in a restaurant. */
let made = 0;
const AT = '2026-12-28T06:30:00Z';

/**
 * One entry per table. `pnpm check` runs these and fails when a table has none. Links are checked
 * when a transaction is saved and these never are, so what a row points to need not exist. Rows are
 * only ever added, so there is no change to try, but for the code of a guest's page.
 */
export const isolationCases: IsolationCases = {
  dk_rewards_point_rules: {
    row: (tenantId) => ({
      ...ids(tenantId),
      ...{ active: true, earn_paise: 1000, point_paise: 50, least_points: 1, most_percent: 100 },
      ends: 'never',
    }),
    change: {},
  },
  dk_rewards_members: {
    row: (tenantId) => ({ ...ids(tenantId), customer_id: randomUUID(), code: newPublicCode() }),
    // For a guest whose address somebody else got hold of.
    change: { code: newPublicCode() },
  },
  dk_rewards_visits: {
    row: (tenantId) => ({
      ...ids(tenantId),
      ...{ member_id: randomUUID(), group_id: randomUUID(), day: '2026-12-28', turn: 1 },
      visited_at: AT,
    }),
    change: {},
  },
  dk_rewards_visit_ends: {
    row: (tenantId) => ({
      ...ids(tenantId),
      ...{ visit_id: randomUUID(), reason: 'bill_void', ended_at: AT },
    }),
    change: {},
  },
  dk_rewards_lots: {
    row: (tenantId) => ({
      ...ids(tenantId),
      ...{ member_id: randomUUID(), visit_id: randomUUID(), earn_paise: 1000, percent: 100 },
      earned_at: AT,
    }),
    change: {},
  },
  dk_rewards_moves: {
    row: (tenantId) => ({
      ...ids(tenantId),
      ...{ member_id: randomUUID(), lot_id: randomUUID(), visit_id: randomUUID() },
      ...{ why: 'earned', points: 10, moved_at: AT },
    }),
    change: {},
  },
  dk_rewards_offers: {
    row: (tenantId) => ({ ...ids(tenantId), kind: 'coupon', code: `OFFER${(made += 1)}` }),
    change: {},
  },
  dk_rewards_offer_terms: {
    row: (tenantId) => ({
      ...ids(tenantId),
      ...{ offer_id: randomUUID(), active: true, name: 'Lunch offer' },
      ...{ discount_kind: 'percent', discount_value: 10 },
    }),
    change: {},
  },
  dk_rewards_gifts: {
    row: (tenantId) => ({
      ...ids(tenantId),
      ...{ member_id: randomUUID(), code: `GIFT${100 + (made += 1)}`, name: '20% off' },
      ...{ discount_kind: 'percent', discount_value: 20 },
      ...{ last_day: '2027-01-15', given_at: AT },
    }),
    change: { ended_at: AT },
  },
  dk_rewards_picks: {
    row: (tenantId) => ({
      ...ids(tenantId),
      ...{ offer_id: randomUUID(), terms_id: randomUUID(), name: 'Lunch offer' },
      ...{ subtotal_paise: 50_000, order_ids: [], discount_kind: 'percent', discount_value: 10 },
      ...{ amount_paise: 5000, picked_at: AT },
    }),
    change: {},
  },
  dk_rewards_uses: {
    row: (tenantId) => ({
      ...ids(tenantId),
      ...{ offer_id: randomUUID(), bill_id: randomUUID(), group_id: randomUUID() },
      ...{ amount_paise: 5000, used_at: AT },
    }),
    change: {},
  },
  dk_rewards_credit: {
    row: (tenantId) => ({
      ...ids(tenantId),
      ...{ member_id: randomUUID(), why: 'sold', amount_paise: 50_000, method: 'cash' },
      moved_at: AT,
    }),
    change: {},
  },
  dk_rewards_use_ends: {
    row: (tenantId) => ({ ...ids(tenantId), use_id: randomUUID(), ended_at: AT }),
    change: {},
  },
};
