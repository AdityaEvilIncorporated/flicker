import { AppError } from '@flicker/station';
import { addCustomer, setMessageConsent } from '@flicker/station/customers';
import { and, eq } from 'drizzle-orm';
import * as t from '../db/schema';
import { RESULT_DAYS } from '../rules';
import type { UploadRow } from './input';
import { findGuest, joinAndLock, lastMessage, lockGuest, personOf, type PersonAct } from './store';

/** What staff change about a guest. */

export async function setBirthday(
  act: PersonAct,
  guestId: string,
  birthday: string | null,
): Promise<{ repeat: boolean }> {
  const { tx, session } = act;
  const guest = await lockGuest(act, { guestId });
  if (guest === undefined) throw new AppError('NOT_FOUND');
  if (guest.birthday === birthday) return { repeat: true };
  const g = t.guests;
  await tx
    .update(g)
    .set({ birthday })
    .where(and(eq(g.tenantId, session.tenantId), eq(g.id, guestId)));
  await act.log({ action: 'follow_ups.birthday_changed', recordId: guestId });
  return { repeat: false };
}

/** The guest said yes. The base keeps when and where. */
export async function agree(
  act: PersonAct,
  guestId: string,
  { id, outletId }: { readonly id: string; readonly outletId?: string | undefined },
): Promise<void> {
  const guest = await findGuest(act, { guestId });
  if (guest === undefined) throw new AppError('NOT_FOUND');
  const { customerId } = guest;
  await setMessageConsent(act.tx, act.principal, { id, customerId, agreed: true, outletId });
}

/** The guest asked staff to stop, such as by answering STOP. */
export async function stopByStaff(
  act: PersonAct,
  guestId: string,
  id: string,
): Promise<{ repeat: boolean }> {
  const { tx, session, staffId, deviceId } = act;
  const guest = await findGuest(act, { guestId });
  if (guest === undefined) throw new AppError('NOT_FOUND');
  const { customerId } = guest;
  const before = await personOf(act, guest);
  await setMessageConsent(tx, act.principal, { id, customerId, agreed: false });
  if (!before.messages.agreed) return { repeat: true };
  await tx
    .insert(t.stops)
    .values({
      ...{ tenantId: session.tenantId, id, guestId, byWhom: 'staff', staffId, deviceId },
      messageId: await lastMessage(act, guestId, RESULT_DAYS),
      stoppedAt: act.at,
    })
    .onConflictDoNothing();
  return { repeat: false };
}

/**
 * One guest from a file, in a transaction of their own. A yes in the file counts only for somebody who
 * was never asked: whoever said no, here or anywhere in the restaurant, stays stopped.
 */
export async function takeRow(
  act: PersonAct,
  row: UploadRow,
  outletId: string | undefined,
): Promise<'added' | 'known' | 'stopped'> {
  const { tx, principal } = act;
  const { id, name, phone, birthday, agreed, consentId } = row;
  const { customer, existing } = await addCustomer(tx, principal, { id, name, phone });
  const { since, agreed: hasAgreed } = customer.messages;
  if (agreed && since === null) {
    const yes = { id: consentId, customerId: customer.id, agreed: true, outletId };
    await setMessageConsent(tx, principal, yes);
  }
  const guest = await joinAndLock(act, customer.id);
  // What the restaurant wrote down itself is not replaced by a file.
  if (birthday !== undefined && guest.birthday === null) {
    await setBirthday(act, guest.id, birthday);
  }
  if (agreed && since !== null && !hasAgreed) return 'stopped';
  return existing ? 'known' : 'added';
}
