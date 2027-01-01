import type { TenantSession, Tx } from '@flicker/db';
import { tellScreens, tellVisits } from '@flicker/station/live';
import { openVisitsAt } from '@flicker/station/public';
import { and, eq, inArray } from 'drizzle-orm';
import { dkQrOrders, dkQrVisitLinks } from '../db/schema';
import { qrManifest } from '../manifest';

/**
 * Tells the diners' phones at these places, and of these parties, to look again. A notice carries
 * only an id, and every answer is filtered for the phone that asks, so telling one too many is safe.
 */
export async function tellPhones(
  tx: Tx,
  session: TenantSession,
  recordId: string,
  at: At,
): Promise<void> {
  tellVisits(session, qrManifest, recordId, await phonesAt(tx, session, at));
}

interface At {
  readonly placeIds?: readonly string[];
  readonly sittingIds?: readonly (string | null)[];
}

/** The visits at these places and of these parties. It can be one too many. */
export async function phonesAt(tx: Tx, session: TenantSession, at: At): Promise<string[]> {
  const visits = new Set(await openVisitsAt(tx, session, at.placeIds ?? []));
  const sittings = (at.sittingIds ?? []).filter((id): id is string => id !== null);
  if (sittings.length > 0) {
    const links = await tx
      .select({ visitId: dkQrVisitLinks.visitId })
      .from(dkQrVisitLinks)
      .where(
        and(
          eq(dkQrVisitLinks.tenantId, session.tenantId),
          inArray(dkQrVisitLinks.sittingId, sittings),
        ),
      );
    for (const link of links) visits.add(link.visitId);
  }
  return [...visits];
}

/** Tells the phones that show this order. False when it is not an order of this dock. */
export async function tellPhonesOfOrder(
  tx: Tx,
  session: TenantSession,
  orderId: string,
): Promise<boolean> {
  const [order] = await tx
    .select({ placeId: dkQrOrders.placeId, sittingId: dkQrOrders.sittingId })
    .from(dkQrOrders)
    .where(and(eq(dkQrOrders.tenantId, session.tenantId), eq(dkQrOrders.id, orderId)));
  if (order === undefined) return false;
  // Keep placeIds because accepting a local spot order creates a sitting without backfilling
  // dkQrVisitLinks for phones whose cart was already emptied on send; notices carry ids only.
  await tellPhones(tx, session, orderId, {
    placeIds: [order.placeId],
    sittingIds: [order.sittingId],
  });
  return true;
}

/** An order changed: the staff's open screens and the party's phones look again. */
export async function orderChanged(tx: Tx, session: TenantSession, orderId: string): Promise<void> {
  tellScreens(session, qrManifest, orderId);
  await tellPhonesOfOrder(tx, session, orderId);
}
