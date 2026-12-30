import { AppError } from '@flicker/station';
import { addCustomer, holdCustomer, nameCustomer } from '@flicker/station/customers';
import { newPublicCode } from '@flicker/station/public';
import type { Principal } from '@flicker/station/staff';
import { and, eq } from 'drizzle-orm';
import * as t from '../db/schema';
import type { CardInput, RulesInput } from './input';
import { findCard, lockCard, refuse, type Act, type Card } from './store';

/** Adds a new set of rules. Those before it stay, and so does every reward earned with them. */
export async function setRules(act: Act, input: RulesInput): Promise<{ repeat: boolean }> {
  const { tx, session, staffId } = act;
  const { tenantId } = session;
  const { id, birthday, ...rest } = input;
  const values = {
    ...rest,
    birthdayReward: birthday?.reward ?? null,
    birthdayDays: birthday?.days ?? null,
  };
  const added = await tx
    .insert(t.rules)
    .values({ tenantId, id, ...values, staffId })
    .onConflictDoNothing()
    .returning({ id: t.rules.id });
  if (added.length === 0) {
    const [first] = await tx
      .select()
      .from(t.rules)
      .where(and(eq(t.rules.tenantId, tenantId), eq(t.rules.id, id)));
    const same = Object.entries(values).every(
      ([key, value]) => first?.[key as keyof typeof values] === value,
    );
    if (!same) refuse('id_used');
    return { repeat: true };
  }
  await act.log({ action: 'stamps.rules_changed', recordId: id });
  return { repeat: false };
}

/**
 * A card for this customer, or the one they have already. A new customer is saved with it, and one
 * whose number is known is used as they are.
 */
export async function addCard(
  act: Act,
  principal: Principal,
  input: CardInput,
): Promise<{ card: Card; existing: boolean; repeat: boolean }> {
  const { tx, session, staffId, deviceId } = act;
  const { tenantId } = session;
  const { id, name, phone } = input;
  let { customerId } = input;
  if (customerId === undefined) {
    const { customer, existing } = await addCustomer(tx, principal, {
      id,
      ...(name !== undefined ? { name } : {}),
      ...(phone !== undefined ? { phone } : {}),
    });
    if (existing && customer.name === null && name !== undefined) {
      await nameCustomer(tx, principal, customer.id, name);
    }
    customerId = customer.id;
  }
  // Deleting them empties the birthday here. Not while it is being written.
  await holdCustomer(tx, tenantId, customerId);
  const [added] = await tx
    .insert(t.cards)
    .values({
      tenantId,
      id,
      customerId,
      code: newPublicCode(),
      birthday: input.birthday,
      staffId,
      deviceId,
    })
    .onConflictDoNothing()
    .returning();
  if (added !== undefined) return { card: added, existing: false, repeat: false };
  const card = await findCard(tx, session, { customerId });
  if (card === undefined) refuse('id_used');
  return { card, existing: card.id !== id, repeat: true };
}

/** Day and month, or nothing. */
export async function setBirthday(
  act: Act,
  cardId: string,
  birthday: string | null,
): Promise<void> {
  const { tx, session } = act;
  const card = await lockCard(act, { cardId });
  if (card.birthday === birthday) return;
  const changed = await tx
    .update(t.cards)
    .set({ birthday })
    .where(and(eq(t.cards.tenantId, session.tenantId), eq(t.cards.id, cardId)))
    .returning({ id: t.cards.id });
  if (changed.length === 0) throw new AppError('NOT_FOUND');
  // Not which day: an entry can never be removed.
  await act.log({ action: 'stamps.birthday_changed', recordId: cardId });
}
