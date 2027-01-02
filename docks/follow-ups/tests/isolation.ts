import { randomUUID } from 'node:crypto';
import type { IsolationCases } from '@flicker/db/testing';
import { newPublicCode } from '@flicker/station/public';

const ids = (tenantId: string) => ({ tenant_id: tenantId, id: randomUUID() });
const AT = '2026-12-28T06:30:00Z';
const GIFT = { what: 'amount', paise: 5000, minSpendPaise: null, days: 14 };

/**
 * One entry per table. `pnpm check` runs these and fails when a table has none. Links are checked
 * when a transaction is saved and these never are, so what a row points to need not exist.
 */
export const isolationCases: IsolationCases = {
  dk_follow_ups_rules: {
    row: (tenantId) => ({
      ...ids(tenantId),
      ...{ way: 'tap', most_messages: 4, from_minute: 540, to_minute: 1260 },
    }),
    change: {},
  },
  dk_follow_ups_templates: {
    row: (tenantId) => ({
      ...ids(tenantId),
      ...{ kind: 'birthday', active: true, words: 'Happy birthday' },
    }),
    change: {},
  },
  dk_follow_ups_guests: {
    row: (tenantId) => ({ ...ids(tenantId), customer_id: randomUUID(), code: newPublicCode() }),
    change: { birthday: '05-14' },
  },
  dk_follow_ups_visits: {
    row: (tenantId) => ({
      ...ids(tenantId),
      ...{ guest_id: randomUUID(), source: 'staff', day: '2026-12-28', visited_at: AT },
    }),
    change: { ended_at: AT },
  },
  dk_follow_ups_messages: {
    row: (tenantId) => ({
      ...ids(tenantId),
      ...{ guest_id: randomUUID(), kind: 'birthday', about: '2026', template_id: randomUUID() },
      ...{ way: 'tap', state: 'open', begun_at: AT },
    }),
    // The harness changes one column. What was decided needs its time too, so this is the one left.
    change: { provider_id: 'made-up' },
  },
  dk_follow_ups_offers: {
    row: (tenantId) => ({
      ...ids(tenantId),
      ...{ audience: 'all', gift: GIFT, begun_at: AT },
    }),
    change: { stopped_at: AT },
  },
  dk_follow_ups_offer_guests: {
    row: (tenantId) => ({ ...ids(tenantId), offer_id: randomUUID(), guest_id: randomUUID() }),
    change: {},
  },
  dk_follow_ups_feedback: {
    row: (tenantId) => ({
      ...ids(tenantId),
      ...{ guest_id: randomUUID(), customer_id: randomUUID(), day: '2026-12-28', rating: 4 },
    }),
    change: { seen_at: AT },
  },
  dk_follow_ups_stops: {
    row: (tenantId) => ({
      ...ids(tenantId),
      ...{ guest_id: randomUUID(), by_whom: 'guest', stopped_at: AT },
    }),
    change: {},
  },
  dk_follow_ups_replies: {
    row: (tenantId) => ({
      ...ids(tenantId),
      ...{ customer_id: randomUUID(), provider_id: `wamid.${randomUUID()}`, kind: 'text' },
      ...{ body: 'Made up', is_stop: false, received_at: AT },
    }),
    change: { body: null },
  },
  dk_follow_ups_assistants: {
    row: (tenantId) => ({ ...ids(tenantId), active: true, topics: '[]' }),
    change: {},
  },
  dk_follow_ups_answers: {
    row: (tenantId) => ({
      ...ids(tenantId),
      ...{ customer_id: randomUUID(), body: 'Made up', state: 'open', begun_at: AT },
    }),
    change: { body: null },
  },
};
