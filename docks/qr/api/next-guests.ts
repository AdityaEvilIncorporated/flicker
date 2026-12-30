import { randomUUID } from 'node:crypto';
import type { TenantSession, Tx } from '@flicker/db';
import type { Sitting } from '@flicker/schemas';
import { openVisitsAt } from '@flicker/station/public';
import { and, eq, inArray, isNull, ne } from 'drizzle-orm';
import { dkQrCalls, dkQrCartItems, dkQrCarts, dkQrOrders, dkQrVisitLinks } from '../db/schema';
import { tellPhones } from './phones';

/**
 * A device without internet freed this table some time ago, and the server hears of it only now. In
 * between the next guests may have scanned it, and what they did was put with the party that had
 * already left. Takes it out again: it becomes that of guests nobody has seated yet. Lock the sitting
 * first.
 */
export async function releaseNextGuests(
  tx: Tx,
  session: TenantSession,
  sitting: Sitting,
  endedAt: Date,
): Promise<void> {
  const { tenantId } = session;
  const now = new Date();
  const sittingIds = [sitting.sittingId, ...sitting.mergedSittingIds];
  const l = dkQrVisitLinks;
  for (const { tableId, name } of sitting.tables) {
    const visitIds = await openVisitsAt(tx, session, [tableId], { startedAfter: endedAt });
    if (visitIds.length === 0) continue;

    const o = dkQrOrders;
    await tx
      .update(o)
      .set({ sittingId: null, placeId: tableId, placeName: name, updatedAt: now })
      .where(
        and(
          eq(o.tenantId, tenantId),
          eq(o.status, 'waiting'),
          inArray(o.sittingId, sittingIds),
          inArray(o.sentByVisitId, visitIds),
        ),
      );

    const cartId = await takeDishes(tx, session, sittingIds, visitIds, tableId);

    const c = dkQrCalls;
    const isOpen = and(eq(c.tenantId, tenantId), isNull(c.closedAt));
    const theirs = await tx
      .select({ id: c.id, reason: c.reason })
      .from(c)
      .where(and(isOpen, inArray(c.sittingId, sittingIds), inArray(c.openedByVisitId, visitIds)));
    const already = await tx
      .select({ reason: c.reason })
      .from(c)
      .where(and(isOpen, eq(c.placeId, tableId), isNull(c.sittingId)));
    // One of a kind for a table. A second would ask for the same.
    const reasons = new Set(already.map((call) => call.reason));
    for (const { id, reason } of theirs) {
      if (reasons.has(reason)) continue;
      reasons.add(reason);
      await tx
        .update(c)
        .set({ sittingId: null, placeId: tableId, placeName: name, updatedAt: now })
        .where(and(eq(c.tenantId, tenantId), eq(c.id, id)));
    }

    await tx
      .update(l)
      .set({ sittingId: null, cartId, updatedAt: now })
      .where(
        and(
          eq(l.tenantId, tenantId),
          inArray(l.visitId, visitIds),
          inArray(l.sittingId, sittingIds),
        ),
      );
    await tellPhones(tx, session, sitting.sittingId, { placeIds: [tableId], sittingIds: [] });
  }
}

/** What these phones put in the cart of the party that had left, into a cart of their own. */
async function takeDishes(
  tx: Tx,
  { tenantId }: TenantSession,
  sittingIds: readonly string[],
  visitIds: readonly string[],
  placeId: string,
): Promise<string | null> {
  const c = dkQrCarts;
  const i = dkQrCartItems;
  const isOpen = and(eq(c.tenantId, tenantId), eq(c.status, 'open'));
  const [own] = await tx
    .select({ id: c.id, version: c.version })
    .from(c)
    .where(and(isOpen, eq(c.placeId, placeId), isNull(c.sittingId)))
    .for('update');
  const left = await tx
    .select({ id: c.id })
    .from(c)
    .where(and(isOpen, inArray(c.sittingId, [...sittingIds])))
    .for('update');
  const dishes =
    left.length === 0
      ? []
      : await tx
          .select({ id: i.id })
          .from(i)
          .where(
            and(
              eq(i.tenantId, tenantId),
              inArray(
                i.cartId,
                left.map((cart) => cart.id),
              ),
              inArray(i.addedByVisitId, [...visitIds]),
              ne(i.state, 'sent'),
            ),
          );
  if (dishes.length === 0) return own?.id ?? null;
  const cartId = own?.id ?? randomUUID();
  if (own === undefined) await tx.insert(c).values({ tenantId, id: cartId, placeId });
  await tx
    .update(i)
    .set({ cartId, updatedAt: new Date() })
    .where(
      and(
        eq(i.tenantId, tenantId),
        inArray(
          i.id,
          dishes.map((dish) => dish.id),
        ),
      ),
    );
  // Also a phone that the next party's sitting is known of already.
  await tx
    .update(dkQrVisitLinks)
    .set({ cartId, updatedAt: new Date() })
    .where(
      and(
        eq(dkQrVisitLinks.tenantId, tenantId),
        inArray(dkQrVisitLinks.visitId, [...visitIds]),
        inArray(
          dkQrVisitLinks.cartId,
          left.map((cart) => cart.id),
        ),
      ),
    );
  if (own !== undefined) {
    await tx
      .update(c)
      .set({ version: own.version + 1, updatedAt: new Date() })
      .where(and(eq(c.tenantId, tenantId), eq(c.id, cartId)));
  }
  return cartId;
}
