import type { TenantSession, Tx } from '@flicker/db';
import { getCustomers } from '@flicker/station/customers';
import { and, eq } from 'drizzle-orm';
import * as t from '../db/schema';
import { countStamps, findCard, findRewards, isOpen, newestRules } from './store';

/**
 * A card as its guest sees it. Whoever has its address may be a stranger, so it says nothing about the
 * person: no name, no number, no birthday, not which reward is a birthday treat, and no ids.
 * Undefined when there is none, or its customer was deleted.
 */
export async function readGuestCard(
  tx: Tx,
  session: TenantSession,
  by: { readonly code: string },
  at: Date,
) {
  const found = await findCard(tx, session, by);
  if (found === undefined) return undefined;
  const [person] = await getCustomers(tx, session.tenantId, [found.customerId]);
  const rules = await newestRules(tx, session);
  if (person === undefined || person.deleted || rules === undefined) return undefined;
  const count = (await countStamps(tx, session, [found.id])).get(found.id) ?? 0;
  const open = and(eq(t.rewards.cardId, found.id), isOpen(at));
  const rewards = await findRewards(tx, session, at, open);
  return {
    active: rules.active,
    stamps: Math.max(count, 0),
    stampsNeeded: rules.stampsNeeded,
    reward: rules.reward,
    theme: rules.theme,
    minSpendPaise: rules.minSpendPaise,
    rewards: rewards.map(({ words, lastDay }) => ({ words, lastDay })),
  };
}
export type GuestCard = NonNullable<Awaited<ReturnType<typeof readGuestCard>>>;
