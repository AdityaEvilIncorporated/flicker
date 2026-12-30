import { randomUUID } from 'node:crypto';
import type { IsolationCases } from '@flicker/db/testing';
import { newPublicCode } from '@flicker/station/public';

const ids = (tenantId: string) => ({ tenant_id: tenantId, id: randomUUID() });
const now = () => new Date();

/**
 * One entry per table. `pnpm check` runs these and fails when a table has none. Links are checked
 * when a transaction is saved and these never are, so what a row points to need not exist. Rows are
 * only ever added, so most have no change to try.
 */
export const isolationCases: IsolationCases = {
  dk_punch_card_rules: {
    row: (tenantId) => ({
      ...ids(tenantId),
      active: true,
      stamps_needed: 10,
      reward: 'A free coffee',
    }),
    change: {},
  },
  dk_punch_card_cards: {
    row: (tenantId) => ({ ...ids(tenantId), customer_id: randomUUID(), code: newPublicCode() }),
    change: { birthday: '02-29' },
  },
  dk_punch_card_stamps: {
    row: (tenantId) => ({
      ...ids(tenantId),
      card_id: randomUUID(),
      customer_id: randomUUID(),
      order_id: randomUUID(),
      day: '2026-12-28',
      turn: 1,
      made_offline: false,
      given_at: now(),
    }),
    // The text is only ever emptied, with its customer. Here it is empty already.
    change: { reference: null },
  },
  dk_punch_card_rewards: {
    row: (tenantId) => ({
      ...ids(tenantId),
      card_id: randomUUID(),
      kind: 'full_card',
      words: 'A free coffee',
      stamps_used: 2,
      stamp_ids: [randomUUID(), randomUUID()],
      earned_at: now(),
    }),
    change: {},
  },
  dk_punch_card_uses: {
    row: (tenantId) => ({
      ...ids(tenantId),
      card_id: randomUUID(),
      reward_id: randomUUID(),
      confirmed_by: 'staff',
      used_at: now(),
    }),
    change: {},
  },
  dk_punch_card_taken_back: {
    row: (tenantId) => ({
      ...ids(tenantId),
      card_id: randomUUID(),
      stamp_id: randomUUID(),
      reason: 'mistake',
      taken_back_at: now(),
    }),
    change: {},
  },
};
