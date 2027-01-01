import { randomUUID } from 'node:crypto';
import type { IsolationCases } from '@flicker/db/testing';
import { newPublicCode } from '@flicker/station/public';

const ids = (tenantId: string) => ({ tenant_id: tenantId, id: randomUUID() });
const AT = '2026-12-28T06:30:00Z';

/**
 * One entry per table. `pnpm check` runs these and fails when a table has none. Links are checked
 * when a transaction is saved and these never are, so what a row points to need not exist. Rows are
 * only ever added, so there is no change to try, but for the codes of a guest.
 */
export const isolationCases: IsolationCases = {
  dk_games_terms: {
    row: (tenantId) => ({
      ...ids(tenantId),
      ...{ game_id: randomUUID(), first_day: '2026-12-28', kind: 'scratch', active: true },
      prizes: JSON.stringify([
        { id: randomUUID(), name: 'A free tea', costPaise: 2000, chance: 200, most: null },
      ]),
      ...{ budget_paise: 100_000, prize_days: 30 },
    }),
    change: {},
  },
  dk_games_members: {
    row: (tenantId) => ({
      ...ids(tenantId),
      ...{ customer_id: randomUUID(), code: newPublicCode(), invite_code: newPublicCode() },
    }),
    // For a guest whose address somebody else got hold of.
    change: { code: newPublicCode() },
  },
  dk_games_bills: {
    row: (tenantId) => ({
      ...ids(tenantId),
      ...{ group_id: randomUUID(), day: '2026-12-28', spent_paise: 50_000 },
    }),
    change: {},
  },
  dk_games_visits: {
    row: (tenantId) => ({
      ...ids(tenantId),
      ...{ bill_id: randomUUID(), member_id: randomUUID(), turn: 1, visited_at: AT },
    }),
    change: {},
  },
  dk_games_visit_ends: {
    row: (tenantId) => ({
      ...ids(tenantId),
      ...{ visit_id: randomUUID(), reason: 'bill_void', ended_at: AT },
    }),
    change: {},
  },
  dk_games_cards: {
    row: (tenantId) => ({
      ...ids(tenantId),
      ...{ bill_id: randomUUID(), terms_id: randomUUID(), code: newPublicCode() },
      ...{ drawn: 7, played_at: AT },
    }),
    change: {},
  },
  dk_games_referrals: {
    row: (tenantId) => ({
      ...ids(tenantId),
      ...{ game_id: randomUUID(), member_id: randomUUID(), friend_id: randomUUID() },
      visit_id: randomUUID(),
    }),
    change: {},
  },
  dk_games_wins: {
    row: (tenantId) => ({
      ...ids(tenantId),
      ...{ game_id: randomUUID(), terms_id: randomUUID(), kind: 'scratch' },
      ...{ prize_id: randomUUID(), name: 'A free tea', cost_paise: 2000, card_id: randomUUID() },
      ...{ last_day: '2027-01-27', won_at: AT },
    }),
    change: {},
  },
  dk_games_win_ends: {
    row: (tenantId) => ({
      ...ids(tenantId),
      ...{ win_id: randomUUID(), why: 'given', ended_at: AT },
    }),
    change: {},
  },
};
