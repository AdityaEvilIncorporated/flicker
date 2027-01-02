import { randomUUID } from 'node:crypto';
import type { TenantSession, Tx } from '@flicker/db';
import {
  lockSittings,
  type DockRouteDeps,
  type PublicRoutes,
  type PublicRouteDeps,
} from '@flicker/dock-sdk';
import {
  isOpenOrder,
  menuCalls,
  ordersCalls,
  recordId,
  tablesCalls,
  type Sitting,
} from '@flicker/schemas';
import { AppError, insertIdempotent, readJson, type StationEnv } from '@flicker/station';
import { recordActivity } from '@flicker/station/activity';
import { sendEvent, type CallDock } from '@flicker/station/events';
import {
  codesForPlaces,
  codesInUse,
  endVisits,
  openVisitsAt,
  replaceCode,
  retireCode,
  VISIT_HOURS,
  type DinerVisit,
} from '@flicker/station/public';
import { requirePermission, useApproval } from '@flicker/station/staff';
import { tellScreens } from '@flicker/station/live';
import { readSettings } from '@flicker/station/settings';
import { and, asc, eq, gt, inArray, isNull, notInArray, or, sql } from 'drizzle-orm';
import type { Hono } from 'hono';
import { z } from 'zod';
import {
  dkQrCalls,
  dkQrCartItems,
  dkQrCarts,
  dkQrOrders,
  dkQrPlaces,
  dkQrPracticePlaces,
  dkQrSittings,
  dkQrVisitLinks,
  type QrPlaceKind,
  type QrPlaceOwner,
} from '../db/schema';
import { qrManifest } from '../manifest';
import {
  actorKindOf,
  actorStaffIdOf,
  appendHistory,
  conflictWithReason,
  DockConflictError,
  loadOrderLines,
  logged,
  noRepeats,
  qrId as idSchema,
  qrName as nameSchema,
  requireActor,
  RetryLockError,
  runWithLockRetry,
  tellOrder,
  uniqueIds,
  uuids,
} from './common';
import { callsOf, closeCalls, closeLeftCalls, loadOpenCalls, moveCalls } from './calls/store';
import { closeWaitingChanges } from './changes/store';
import { releaseNextGuests } from './next-guests';
import { orderChanged } from './phones';

export interface ResolvedPlace {
  /** Where they sit now. After a move that is not the place they scanned. */
  readonly placeId: string;
  /** The party left the table this phone scanned. */
  readonly moved: boolean;
  readonly kind: QrPlaceKind;
  readonly owner: QrPlaceOwner;
  readonly name: string;
  readonly section: string | null;
  readonly sittingId: string | null;
  readonly mergedSittingIds: readonly string[];
  readonly sittingEnded: boolean;
  /** The code is only for trying things out: nothing here is made, charged or counted. */
  readonly practice: boolean;
}

export const MAX_PLACES = 500;
/** With removed ones, which stay for ever because old orders name them. */
export const MOST_PLACES_KEPT = 5000;

const createPlaceBody = z.strictObject({
  id: recordId,
  kind: z.enum(['table', 'room', 'outdoor']),
  name: nameSchema,
  section: nameSchema.nullable().optional(),
});

const updatePlaceBody = z.strictObject({
  name: nameSchema.optional(),
  section: nameSchema.nullable().optional(),
});

const archiveBody = z.strictObject({
  confirm: z.boolean().optional(),
});

const codesBody = z.strictObject({
  placeIds: z
    .array(idSchema)
    .min(1)
    .max(200)
    .refine(
      noRepeats((v: string) => v),
      'The same place id is there twice',
    ),
});

const replaceCodeBody = z.strictObject({
  codeId: idSchema,
});

const practiceBody = z.strictObject({ tableId: idSchema.optional() });

const freePlaceBody = z.strictObject({
  confirm: z.boolean().optional(),
  approvalId: idSchema.nullable().optional(),
});

export function serializeLocalPlace(row: typeof dkQrPlaces.$inferSelect) {
  return {
    placeId: row.id,
    kind: row.kind,
    owner: 'spot' as const,
    name: row.name,
    section: row.section,
    active: row.active,
    sittingId: row.sittingId,
    sittingStartedAt: row.sittingStartedAt?.toISOString() ?? null,
    practice: row.practice,
    source: 'local' as const,
  };
}

export async function findLocalPlace(
  tx: Tx,
  session: TenantSession,
  placeId: string,
  options: { readonly lock?: boolean; readonly includeArchived?: boolean } = {},
) {
  const base = tx
    .select()
    .from(dkQrPlaces)
    .where(
      and(
        eq(dkQrPlaces.tenantId, session.tenantId),
        eq(dkQrPlaces.id, placeId),
        options.includeArchived === true ? undefined : eq(dkQrPlaces.active, true),
      ),
    );
  const rows = options.lock === true ? await base.for('update') : await base;
  return rows[0];
}

/**
 * Locks the local place's sitting BEFORE locking the place row (D-019). If another transaction
 * started or ended a sitting between the unlocked read and acquiring locks, retries cleanly.
 */
export async function lockLocalPlaceWithSitting(
  tx: Tx,
  session: TenantSession,
  placeId: string,
  options: { readonly includeArchived?: boolean } = {},
) {
  const unlocked = await findLocalPlace(tx, session, placeId, {
    includeArchived: options.includeArchived === true,
  });
  if (unlocked?.sittingId != null) {
    await lockSittings(tx, session, [unlocked.sittingId]);
  }
  const locked = await findLocalPlace(tx, session, placeId, {
    lock: true,
    includeArchived: options.includeArchived === true,
  });
  if ((locked?.sittingId ?? null) !== (unlocked?.sittingId ?? null)) {
    throw new RetryLockError();
  }
  return locked;
}

export async function upsertSittingMirror(
  tx: Tx,
  session: TenantSession,
  input: {
    readonly sittingId: string;
    readonly ownerKind: QrPlaceOwner;
    readonly placeId: string;
    readonly placeName: string;
    readonly startedAt?: Date;
    readonly endedAt?: Date | null;
    readonly mergedIntoSittingId?: string | null;
  },
): Promise<void> {
  await tx
    .insert(dkQrSittings)
    .values({
      tenantId: session.tenantId,
      id: input.sittingId,
      ownerKind: input.ownerKind,
      placeId: input.placeId,
      placeName: input.placeName,
      startedAt: input.startedAt ?? new Date(),
      endedAt: input.endedAt ?? null,
      mergedIntoSittingId: input.mergedIntoSittingId ?? null,
    })
    .onConflictDoUpdate({
      target: [dkQrSittings.tenantId, dkQrSittings.id],
      set: {
        placeId: input.placeId,
        placeName: input.placeName,
        ...(input.endedAt !== undefined && input.endedAt !== null
          ? {
              endedAt: sql`COALESCE(${dkQrSittings.endedAt}, ${input.endedAt.toISOString()}::timestamptz)`,
            }
          : {}),
        ...(input.mergedIntoSittingId !== undefined
          ? { mergedIntoSittingId: input.mergedIntoSittingId }
          : {}),
        updatedAt: new Date(),
      },
    });
}

/** The table of a party that something belongs to: the one it came from, or their main one. */
export const tableOf = (sitting: Sitting, tableId: string) =>
  sitting.tables.find((t) => t.tableId === tableId) ?? sitting.tables[0];

/**
 * Whether the phone that sent this has left: its table was freed, its code replaced, or its visit ran
 * out. What it sent before it had a sitting must not reach the next guests.
 */
export async function senderHasLeft(
  tx: Tx,
  session: TenantSession,
  order: Pick<typeof dkQrOrders.$inferSelect, 'placeId' | 'sentByVisitId' | 'sentAt'>,
): Promise<boolean> {
  if (Date.now() - order.sentAt.getTime() > VISIT_HOURS * 3_600_000) return true;
  return !(await openVisitsAt(tx, session, [order.placeId])).includes(order.sentByVisitId);
}

/** The same rule for a list: what phones that are still here sent from this place without a sitting. */
export async function unseatedAt(tx: Tx, session: TenantSession, placeId: string) {
  return and(
    eq(dkQrOrders.placeId, placeId),
    isNull(dkQrOrders.sittingId),
    inArray(dkQrOrders.sentByVisitId, await openVisitsAt(tx, session, [placeId])),
    gt(dkQrOrders.sentAt, new Date(Date.now() - VISIT_HOURS * 3_600_000)),
  );
}

/**
 * Gives a party's sitting to what its phones sent before a waiter seated them, so that it follows them
 * when they move. Tables says whose each phone is: by the time this runs they may have moved on, and
 * other guests may sit at the table they scanned. Lock the sitting first.
 */
export async function attachUnseated(
  tx: Tx,
  session: TenantSession,
  callDock: CallDock,
  sitting: Sitting,
  changeId: string,
  now: Date = new Date(),
): Promise<void> {
  const tables = callDock('tables', tablesCalls);
  const partyOf = async (visitId: string, tableId: string) => {
    const answer = await tables.readSitting({ by: { kind: 'table', tableId, visitId } });
    if (answer.ok) return answer.value.sitting?.sittingId;
    if (answer.refusal.reason === 'not_found') return undefined;
    throw new Error(`Tables did not say whose phone it is: ${answer.refusal.reason}`);
  };

  // One that is locked is being accepted, withdrawn or edited right now. Accepting asks Tables itself.
  const orders = await tx
    .select()
    .from(dkQrOrders)
    .where(
      and(
        eq(dkQrOrders.tenantId, session.tenantId),
        eq(dkQrOrders.status, 'waiting'),
        eq(dkQrOrders.placeOwner, 'table'),
        isNull(dkQrOrders.sittingId),
      ),
    )
    .orderBy(asc(dkQrOrders.sentAt), asc(dkQrOrders.id))
    .for('update', { skipLocked: true });
  for (const order of orders) {
    if (await senderHasLeft(tx, session, order)) continue;
    if ((await partyOf(order.sentByVisitId, order.placeId)) !== sitting.sittingId) continue;
    const table = tableOf(sitting, order.placeId);
    const [updated] = await tx
      .update(dkQrOrders)
      .set({
        sittingId: sitting.sittingId,
        ...(table !== undefined ? { placeId: table.tableId, placeName: table.name } : {}),
        updatedAt: new Date(),
      })
      .where(and(eq(dkQrOrders.tenantId, session.tenantId), eq(dkQrOrders.id, order.id)))
      .returning();
    if (updated === undefined) continue;
    await appendHistory(tx, session, {
      orderId: order.id,
      action: 'seated',
      actorKind: 'system',
      actorId: changeId,
      order: updated,
    });
    await orderChanged(tx, session, order.id);
  }

  const unseatedCalls = await loadOpenCalls(tx, session, isNull(dkQrCalls.sittingId));
  const theirCalls = [];
  for (const call of unseatedCalls) {
    if (call.placeOwner !== 'table') continue;
    if (!(await openVisitsAt(tx, session, [call.placeId])).includes(call.openedByVisitId)) continue;
    if ((await partyOf(call.openedByVisitId, call.placeId)) !== sitting.sittingId) continue;
    theirCalls.push(call);
  }
  await moveCalls(
    tx,
    session,
    theirCalls,
    {
      sittingId: sitting.sittingId,
      placeOf: (call) => {
        const table = tableOf(sitting, call.placeId);
        return table && { placeId: table.tableId, placeName: table.name };
      },
    },
    changeId,
    now,
  );

  await attachUnseatedDishes(tx, session, sitting, partyOf);
}

/**
 * The dishes that a party's phones put in carts before they had a sitting. They may be in several
 * carts, at tables they have left since, and beside those of the next guests. So each dish goes with
 * the phone that added it.
 */
async function attachUnseatedDishes(
  tx: Tx,
  session: TenantSession,
  sitting: Sitting,
  partyOf: (visitId: string, tableId: string) => Promise<string | undefined>,
): Promise<void> {
  const c = dkQrCarts;
  const i = dkQrCartItems;
  const { tenantId } = session;
  const { sittingId } = sitting;
  const active = and(eq(i.tenantId, tenantId), eq(i.state, 'active'));
  const isUnseated = and(eq(c.tenantId, tenantId), eq(c.status, 'open'), isNull(c.sittingId));

  const phones = await tx
    .selectDistinct({ cartId: c.id, placeId: c.placeId, visitId: i.addedByVisitId })
    .from(c)
    .innerJoin(i, and(active, eq(i.cartId, c.id)))
    .leftJoin(dkQrPlaces, and(eq(dkQrPlaces.tenantId, tenantId), eq(dkQrPlaces.id, c.placeId)))
    .where(and(isUnseated, isNull(dkQrPlaces.id)))
    .orderBy(asc(c.id), asc(i.addedByVisitId));
  const theirs = new Map<string, string[]>();
  for (const { cartId, placeId, visitId } of phones) {
    if (!(await openVisitsAt(tx, session, [placeId])).includes(visitId)) continue;
    if ((await partyOf(visitId, placeId)) !== sittingId) continue;
    theirs.set(cartId, [...(theirs.get(cartId) ?? []), visitId]);
  }

  for (const [cartId, visitIds] of theirs) {
    const [cart] = await tx
      .select()
      .from(c)
      .where(and(isUnseated, eq(c.id, cartId)))
      .for('update');
    if (cart === undefined) continue;
    const [others] = await tx
      .select({ id: i.id })
      .from(i)
      .where(and(active, eq(i.cartId, cartId), notInArray(i.addedByVisitId, visitIds)))
      .limit(1);
    const joined = await moveDishes(
      tx,
      session,
      cart,
      { sittingId, placeId: tableOf(sitting, cart.placeId)?.tableId ?? cart.placeId },
      others === undefined ? 'all' : visitIds,
    );
    await tx
      .update(dkQrVisitLinks)
      .set({ sittingId, cartId: joined, updatedAt: new Date() })
      .where(
        and(
          eq(dkQrVisitLinks.tenantId, tenantId),
          inArray(dkQrVisitLinks.visitId, visitIds),
          eq(dkQrVisitLinks.cartId, cartId),
        ),
      );
  }
}

/** Puts what is in a cart, or what these phones added to it, into a party's one cart. */
export async function moveDishes(
  tx: Tx,
  session: TenantSession,
  from: typeof dkQrCarts.$inferSelect,
  to: { readonly sittingId: string; readonly placeId: string },
  whose: 'all' | readonly string[],
): Promise<string> {
  const c = dkQrCarts;
  const { tenantId } = session;
  const now = new Date();
  const one = (id: string) => and(eq(c.tenantId, tenantId), eq(c.id, id));
  const [found] = await tx
    .select()
    .from(c)
    .where(and(eq(c.tenantId, tenantId), eq(c.sittingId, to.sittingId), eq(c.status, 'open')))
    .for('update');
  if (found === undefined && whose === 'all') {
    await tx
      .update(c)
      .set({ ...to, version: from.version + 1, updatedAt: now })
      .where(one(from.id));
    return from.id;
  }
  const target = found ?? { id: randomUUID(), version: 1 };
  if (found === undefined) await tx.insert(c).values({ tenantId, id: target.id, ...to });
  await tx
    .update(dkQrCartItems)
    .set({ cartId: target.id, updatedAt: now })
    .where(
      and(
        eq(dkQrCartItems.tenantId, tenantId),
        eq(dkQrCartItems.cartId, from.id),
        eq(dkQrCartItems.state, 'active'),
        whose === 'all' ? undefined : inArray(dkQrCartItems.addedByVisitId, [...whose]),
      ),
    );
  await tx
    .update(c)
    .set({
      ...(whose === 'all' ? { status: 'closed' as const } : {}),
      version: from.version + 1,
      updatedAt: now,
    })
    .where(one(from.id));
  await tx
    .update(c)
    .set({ version: target.version + 1, updatedAt: now })
    .where(one(target.id));
  return target.id;
}

/**
 * Shows the orders of a party that moved at the table where they sit now. Lock the sitting first.
 * Answers with the accepted orders that are kept here, not in Orders, and have another table now.
 */
export async function followMovedParty(
  tx: Tx,
  session: TenantSession,
  sitting: Sitting,
): Promise<{ readonly label: string; readonly orderIds: readonly string[] } | undefined> {
  const main = sitting.tables[0];
  if (main === undefined) return undefined;
  const moved = await tx
    .update(dkQrOrders)
    .set({ placeId: main.tableId, placeName: main.name, updatedAt: new Date() })
    .where(
      and(
        eq(dkQrOrders.tenantId, session.tenantId),
        inArray(dkQrOrders.sittingId, [sitting.sittingId, ...sitting.mergedSittingIds]),
        inArray(dkQrOrders.status, ['waiting', 'accepted']),
        sql`${dkQrOrders.placeId} <> ALL (${uuids(sitting.tables.map((t) => t.tableId))})`,
      ),
    )
    .returning({ id: dkQrOrders.id, status: dkQrOrders.status, storage: dkQrOrders.storage });
  for (const { id } of moved) await orderChanged(tx, session, id);

  const movedCalls = await tx
    .update(dkQrCalls)
    .set({ placeId: main.tableId, placeName: main.name, updatedAt: new Date() })
    .where(
      and(
        eq(dkQrCalls.tenantId, session.tenantId),
        inArray(dkQrCalls.sittingId, [sitting.sittingId, ...sitting.mergedSittingIds]),
        isNull(dkQrCalls.closedAt),
        sql`${dkQrCalls.placeId} <> ALL (${uuids(sitting.tables.map((t) => t.tableId))})`,
      ),
    )
    .returning({ id: dkQrCalls.id });
  for (const { id } of movedCalls) tellScreens(session, qrManifest, id);
  const kept = moved.filter((o) => o.status === 'accepted' && o.storage !== 'orders_dock');
  return { label: main.name, orderIds: kept.map((o) => o.id) };
}

/**
 * Resolves a place for a diner route. Local places (rooms, outdoor spots, and tables when Tables
 * is off) live in `dk_qr_places`; otherwise Tables owns the place and its sitting.
 */
export async function resolvePlaceForDiner(
  tx: Tx,
  visit: DinerVisit,
  callDock: CallDock,
  options: { readonly lockLocal?: boolean } = {},
): Promise<ResolvedPlace> {
  const { placeId, visitId } = visit;
  const local = await findLocalPlace(tx, visit, placeId, { lock: options.lockLocal === true });
  if (local !== undefined) {
    return {
      placeId: local.id,
      moved: false,
      kind: local.kind,
      owner: 'spot',
      name: local.name,
      section: local.section,
      sittingId: local.sittingId,
      mergedSittingIds: [],
      sittingEnded: false,
      practice: local.practice,
    };
  }
  const tables = callDock('tables', tablesCalls);
  const answer = await tables.readSitting({ by: { kind: 'table', tableId: placeId, visitId } });
  if (!answer.ok) {
    throw new AppError('NOT_FOUND');
  }
  const sitting: Sitting | null = answer.value.sitting;
  const tableEntry = sitting === null ? undefined : tableOf(sitting, placeId);
  return {
    placeId: tableEntry?.tableId ?? placeId,
    moved: tableEntry !== undefined && tableEntry.tableId !== placeId,
    kind: 'table',
    owner: 'table',
    // Before the party is seated there is no sitting to name the table.
    name: tableEntry?.name ?? answer.value.tableName ?? 'Table',
    section: null,
    sittingId: sitting?.sittingId ?? null,
    mergedSittingIds: sitting?.mergedSittingIds ?? [],
    sittingEnded: sitting !== null && sitting.endedAt !== null,
    practice: (sitting ?? answer.value).practice === true,
  };
}

/** When a sitting ended, as Tables or QR holds it. Null while it is open. */
export async function sittingEndedAt(
  tx: Tx,
  session: TenantSession,
  callDock: CallDock,
  sittingId: string,
  ownerKind: QrPlaceOwner,
): Promise<Date | null> {
  const [mirror] = await tx
    .select({ endedAt: dkQrSittings.endedAt, mergedInto: dkQrSittings.mergedIntoSittingId })
    .from(dkQrSittings)
    .where(and(eq(dkQrSittings.tenantId, session.tenantId), eq(dkQrSittings.id, sittingId)));
  if (mirror !== undefined && mirror.endedAt !== null && mirror.mergedInto === null) {
    return mirror.endedAt;
  }
  if (ownerKind === 'table') {
    const tables = callDock('tables', tablesCalls);
    const answer = await tables.readSitting({ by: { kind: 'sitting', sittingId } });
    if (answer.ok && answer.value.sitting !== null) {
      const { endedAt } = answer.value.sitting;
      return endedAt === null ? null : new Date(endedAt);
    }
  }
  if (mirror !== undefined && mirror.mergedInto !== null) {
    return sittingEndedAt(tx, session, callDock, mirror.mergedInto, ownerKind);
  }
  return null;
}
export const isSittingEnded = async (...args: Parameters<typeof sittingEndedAt>) =>
  (await sittingEndedAt(...args)) !== null;

/** Ensures an existing QR-owned place has an open sitting id, creating one on first accept. */
export async function ensureSpotSitting(
  tx: Tx,
  session: TenantSession,
  place: typeof dkQrPlaces.$inferSelect,
  proposedSittingId: string,
): Promise<string> {
  if (place.sittingId !== null) return place.sittingId;
  const startedAt = new Date();
  await upsertSittingMirror(tx, session, {
    sittingId: proposedSittingId,
    ownerKind: 'spot',
    placeId: place.id,
    placeName: place.name,
    startedAt,
  });
  await tx
    .update(dkQrPlaces)
    .set({ sittingId: proposedSittingId, sittingStartedAt: startedAt, updatedAt: startedAt })
    .where(and(eq(dkQrPlaces.tenantId, session.tenantId), eq(dkQrPlaces.id, place.id)));
  return proposedSittingId;
}

/** Calls made at a room or spot before its first order was accepted belong to its new sitting. */
export async function attachOpenCalls(
  tx: Tx,
  session: TenantSession,
  placeId: string,
  sittingId: string,
  changeId: string,
): Promise<void> {
  // One whose phone has gone is an earlier guest's.
  await closeLeftCalls(tx, session, changeId, new Date());
  const calls = await loadOpenCalls(
    tx,
    session,
    and(isNull(dkQrCalls.sittingId), eq(dkQrCalls.placeId, placeId)),
  );
  await moveCalls(
    tx,
    session,
    calls,
    { sittingId, placeOf: () => undefined },
    changeId,
    new Date(),
  );
}

/** The cart people here filled before their first order was accepted belongs to their new sitting. */
export async function attachOpenCart(
  tx: Tx,
  session: TenantSession,
  placeId: string,
  sittingId: string,
): Promise<void> {
  const now = new Date();
  const [existingForSitting] = await tx
    .select({ id: dkQrCarts.id })
    .from(dkQrCarts)
    .where(
      and(
        eq(dkQrCarts.tenantId, session.tenantId),
        eq(dkQrCarts.sittingId, sittingId),
        eq(dkQrCarts.status, 'open'),
      ),
    );
  if (existingForSitting === undefined) {
    await tx
      .update(dkQrCarts)
      .set({ sittingId, updatedAt: now })
      .where(
        and(
          eq(dkQrCarts.tenantId, session.tenantId),
          eq(dkQrCarts.placeId, placeId),
          eq(dkQrCarts.status, 'open'),
          isNull(dkQrCarts.sittingId),
        ),
      );
  }
}

/** What waits here, and what this party ordered. Not what an earlier party left unpaid. */
const ofThisParty = (place: typeof dkQrPlaces.$inferSelect) =>
  or(
    and(eq(dkQrOrders.placeId, place.id), eq(dkQrOrders.status, 'waiting')),
    place.sittingId !== null ? eq(dkQrOrders.sittingId, place.sittingId) : undefined,
  );

/** Nobody is left to answer what staff asked about an accepted order either. */
async function closeChangesOfSittings(
  tx: Tx,
  session: TenantSession,
  sittingIds: readonly string[],
): Promise<void> {
  const orders = await tx
    .select({ id: dkQrOrders.id })
    .from(dkQrOrders)
    .where(
      and(
        eq(dkQrOrders.tenantId, session.tenantId),
        inArray(dkQrOrders.sittingId, [...sittingIds]),
      ),
    );
  await closeWaitingChanges(
    tx,
    session,
    orders.map((o) => o.id),
  );
}

/** Closes a QR-owned place's sitting, carts, waiting orders, and all active visits there. */
async function freeLocalPlace(
  tx: Tx,
  session: TenantSession,
  place: typeof dkQrPlaces.$inferSelect,
  actor: { readonly kind: 'staff' | 'owner'; readonly staffId: string | null },
  changeId: string,
): Promise<{ endedSittingId: string | null; endedVisits: number; rejectedWaiting: number }> {
  const now = new Date();
  const endedSittingId = place.sittingId;

  if (endedSittingId !== null) {
    await tx
      .update(dkQrSittings)
      .set({ endedAt: now, endedByStaffId: actor.staffId, updatedAt: now })
      .where(
        and(
          eq(dkQrSittings.tenantId, session.tenantId),
          eq(dkQrSittings.id, endedSittingId),
          isNull(dkQrSittings.endedAt),
        ),
      );
    await tx
      .update(dkQrPlaces)
      .set({ sittingId: null, sittingStartedAt: null, updatedAt: now })
      .where(and(eq(dkQrPlaces.tenantId, session.tenantId), eq(dkQrPlaces.id, place.id)));
  }

  // Close open carts belonging to this place or its ended sitting.
  await tx
    .update(dkQrCarts)
    .set({ status: 'closed', updatedAt: now })
    .where(
      and(
        eq(dkQrCarts.tenantId, session.tenantId),
        eq(dkQrCarts.status, 'open'),
        endedSittingId !== null
          ? sql`(${dkQrCarts.placeId} = ${place.id}::uuid OR ${dkQrCarts.sittingId} = ${endedSittingId}::uuid)`
          : eq(dkQrCarts.placeId, place.id),
      ),
    );

  // Reject any waiting orders left at this place so they cannot be accepted onto a freed table.
  const waiting = await tx
    .select()
    .from(dkQrOrders)
    .where(
      and(
        eq(dkQrOrders.tenantId, session.tenantId),
        eq(dkQrOrders.status, 'waiting'),
        endedSittingId !== null
          ? sql`(${dkQrOrders.placeId} = ${place.id}::uuid OR ${dkQrOrders.sittingId} = ${endedSittingId}::uuid)`
          : eq(dkQrOrders.placeId, place.id),
      ),
    )
    .for('update');

  for (const order of waiting) {
    const [updated] = await tx
      .update(dkQrOrders)
      .set({
        status: 'rejected',
        storage: 'closed',
        stage: 'cancelled',
        rejectReason: 'table_freed',
        decidedByKind: actor.kind,
        decidedByStaffId: actor.staffId,
        rejectedAt: now,
        updatedAt: now,
      })
      .where(and(eq(dkQrOrders.tenantId, session.tenantId), eq(dkQrOrders.id, order.id)))
      .returning();
    if (updated !== undefined) {
      const lines = await loadOrderLines(tx, session, order.id);
      await appendHistory(tx, session, {
        orderId: order.id,
        action: 'rejected',
        actorKind: actor.kind,
        actorId: actor.staffId,
        reason: 'table_freed',
        order: updated,
        lines,
      });
      await tellOrder(tx, session, 'qr.order.rejected', order.id, changeId);
    }
  }

  await closeWaitingChanges(
    tx,
    session,
    waiting.map((o) => o.id),
  );
  if (endedSittingId !== null) await closeChangesOfSittings(tx, session, [endedSittingId]);

  const endedVisits = await endVisits(tx, session, { placeId: place.id });

  await closeCalls(
    tx,
    session,
    callsOf(endedSittingId !== null ? [endedSittingId] : [], [place.id]),
    'left',
    changeId,
  );

  if (endedSittingId !== null) {
    await sendEvent(tx, session, qrManifest, {
      type: 'qr.sitting.ended',
      recordId: endedSittingId,
      changeId,
    });
  }

  return { endedSittingId, endedVisits, rejectedWaiting: waiting.length };
}

/** Rejects waiting orders and closes carts tied to an ended Tables sitting without deleting history. */
export async function closeTableSittingRecords(
  tx: Tx,
  session: TenantSession,
  sitting: Sitting,
  changeId: string,
): Promise<{ endedVisits: number; rejectedWaiting: number }> {
  const endedAt = sitting.endedAt !== null ? new Date(sitting.endedAt) : new Date();
  const tableIds = sitting.tables.map((t) => t.tableId);
  const allSittingIds = [sitting.sittingId, ...sitting.mergedSittingIds];

  await upsertSittingMirror(tx, session, {
    sittingId: sitting.sittingId,
    ownerKind: 'table',
    placeId: sitting.tables[0]?.tableId ?? sitting.sittingId,
    placeName: sitting.tables[0]?.name ?? 'Table',
    startedAt: new Date(sitting.startedAt),
    endedAt,
  });

  if (sitting.mergedSittingIds.length > 0) {
    await tx
      .update(dkQrSittings)
      .set({
        endedAt: sql`COALESCE(${dkQrSittings.endedAt}, ${endedAt.toISOString()}::timestamptz)`,
        mergedIntoSittingId: sitting.sittingId,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(dkQrSittings.tenantId, session.tenantId),
          inArray(dkQrSittings.id, sitting.mergedSittingIds),
        ),
      );
  }

  await releaseNextGuests(tx, session, sitting, endedAt);
  await closeCalls(tx, session, callsOf(allSittingIds, []), 'left', changeId);
  await closeLeftCalls(tx, session, changeId, new Date());

  // What had no sitting yet is known by its phone: freeing the table ended their visits, and only theirs.
  const unseated = await tx
    .select()
    .from(dkQrOrders)
    .where(
      and(
        eq(dkQrOrders.tenantId, session.tenantId),
        eq(dkQrOrders.status, 'waiting'),
        eq(dkQrOrders.placeOwner, 'table'),
        isNull(dkQrOrders.sittingId),
      ),
    );
  const left: string[] = [];
  for (const order of unseated) {
    if (await senderHasLeft(tx, session, order)) left.push(order.id);
  }
  const stillHere = await openVisitsAt(tx, session, tableIds);

  await tx
    .update(dkQrCarts)
    .set({ status: 'closed', updatedAt: new Date() })
    .where(
      and(
        eq(dkQrCarts.tenantId, session.tenantId),
        eq(dkQrCarts.status, 'open'),
        sql`(${dkQrCarts.sittingId} = ANY (${uuids(allSittingIds)})
          OR (${dkQrCarts.sittingId} IS NULL AND ${dkQrCarts.placeId} = ANY (${uuids(tableIds)})
            AND NOT EXISTS (SELECT 1 FROM ${dkQrVisitLinks}
              WHERE ${dkQrVisitLinks.tenantId} = ${session.tenantId}
                AND ${dkQrVisitLinks.cartId} = ${dkQrCarts.id}
                AND ${dkQrVisitLinks.visitId} = ANY (${uuids(stillHere)}))
            AND NOT EXISTS (SELECT 1 FROM ${dkQrCartItems}
              WHERE ${dkQrCartItems.tenantId} = ${session.tenantId}
                AND ${dkQrCartItems.cartId} = ${dkQrCarts.id}
                AND ${dkQrCartItems.state} = 'active'
                AND ${dkQrCartItems.addedByVisitId} = ANY (${uuids(stillHere)}))))`,
      ),
    );

  const waiting = await tx
    .select()
    .from(dkQrOrders)
    .where(
      and(
        eq(dkQrOrders.tenantId, session.tenantId),
        eq(dkQrOrders.status, 'waiting'),
        sql`(${dkQrOrders.sittingId} = ANY (${uuids(allSittingIds)}) OR ${dkQrOrders.id} = ANY (${uuids(left)}))`,
      ),
    )
    .for('update');

  for (const order of waiting) {
    const [updated] = await tx
      .update(dkQrOrders)
      .set({
        status: 'rejected',
        storage: 'closed',
        stage: 'cancelled',
        rejectReason: 'table_freed',
        decidedByKind: 'system',
        decidedByStaffId: null,
        rejectedAt: endedAt,
        updatedAt: new Date(),
      })
      .where(and(eq(dkQrOrders.tenantId, session.tenantId), eq(dkQrOrders.id, order.id)))
      .returning();
    if (updated !== undefined) {
      const lines = await loadOrderLines(tx, session, order.id);
      await appendHistory(tx, session, {
        orderId: order.id,
        action: 'rejected',
        actorKind: 'system',
        actorId: null,
        reason: 'table_freed',
        order: updated,
        lines,
      });
      await tellOrder(tx, session, 'qr.order.rejected', order.id, changeId);
    }
  }

  await closeWaitingChanges(
    tx,
    session,
    waiting.map((o) => o.id),
  );
  await closeChangesOfSittings(tx, session, allSittingIds);

  // Safety net: ensure any visits linked to these sittings are ended too.
  const linkedVisits = await tx
    .select({ visitId: dkQrVisitLinks.visitId })
    .from(dkQrVisitLinks)
    .where(
      and(
        eq(dkQrVisitLinks.tenantId, session.tenantId),
        inArray(dkQrVisitLinks.sittingId, allSittingIds),
      ),
    );
  const linkedVisitIds = uniqueIds(linkedVisits.map((v) => v.visitId));
  const endedVisits =
    linkedVisitIds.length > 0 ? await endVisits(tx, session, { visitIds: linkedVisitIds }) : 0;

  return { endedVisits, rejectedWaiting: waiting.length };
}

/** Moves waiting/kept orders, visit links, and open cart from a merged sitting into the surviving one. */
export async function mergeTableSittingRecords(
  tx: Tx,
  session: TenantSession,
  oldSittingId: string,
  target: Sitting,
  now: Date = new Date(),
): Promise<void> {
  if (oldSittingId === target.sittingId) return;
  const targetPlace = target.tables[0];

  await upsertSittingMirror(tx, session, {
    sittingId: target.sittingId,
    ownerKind: 'table',
    placeId: targetPlace?.tableId ?? target.sittingId,
    placeName: targetPlace?.name ?? 'Table',
    startedAt: new Date(target.startedAt),
    endedAt: target.endedAt !== null ? new Date(target.endedAt) : null,
  });

  await tx
    .insert(dkQrSittings)
    .values({
      tenantId: session.tenantId,
      id: oldSittingId,
      ownerKind: 'table',
      placeId: targetPlace?.tableId ?? target.sittingId,
      placeName: targetPlace?.name ?? 'Table',
      startedAt: new Date(target.startedAt),
      endedAt: now,
      mergedIntoSittingId: target.sittingId,
    })
    .onConflictDoUpdate({
      target: [dkQrSittings.tenantId, dkQrSittings.id],
      set: {
        endedAt: sql`COALESCE(${dkQrSittings.endedAt}, ${now.toISOString()}::timestamptz)`,
        mergedIntoSittingId: target.sittingId,
        updatedAt: now,
      },
    });

  // Move waiting and kept orders to the surviving sitting, preserving history.
  const ordersToMove = await tx
    .select()
    .from(dkQrOrders)
    .where(
      and(
        eq(dkQrOrders.tenantId, session.tenantId),
        eq(dkQrOrders.sittingId, oldSittingId),
        inArray(dkQrOrders.status, ['waiting', 'accepted']),
      ),
    )
    .for('update');

  for (const order of ordersToMove) {
    const table = tableOf(target, order.placeId);
    const [updated] = await tx
      .update(dkQrOrders)
      .set({
        sittingId: target.sittingId,
        placeId: table?.tableId ?? order.placeId,
        placeName: table?.name ?? order.placeName,
        updatedAt: now,
      })
      .where(and(eq(dkQrOrders.tenantId, session.tenantId), eq(dkQrOrders.id, order.id)))
      .returning();
    if (updated !== undefined) {
      const lines = await loadOrderLines(tx, session, order.id);
      await appendHistory(tx, session, {
        orderId: order.id,
        action: 'sitting_merged',
        actorKind: 'system',
        actorId: null,
        reason: null,
        order: updated,
        lines,
      });
      await orderChanged(tx, session, order.id);
    }
  }

  await moveCalls(
    tx,
    session,
    await loadOpenCalls(tx, session, eq(dkQrCalls.sittingId, oldSittingId)),
    {
      sittingId: target.sittingId,
      placeOf: (call) => {
        const table = tableOf(target, call.placeId);
        return table && { placeId: table.tableId, placeName: table.name };
      },
    },
    randomUUID(),
    now,
  );

  const [oldCart] = await tx
    .select()
    .from(dkQrCarts)
    .where(
      and(
        eq(dkQrCarts.tenantId, session.tenantId),
        eq(dkQrCarts.sittingId, oldSittingId),
        eq(dkQrCarts.status, 'open'),
      ),
    )
    .for('update');
  const joinedCartId =
    oldCart === undefined
      ? null
      : await moveDishes(
          tx,
          session,
          oldCart,
          {
            sittingId: target.sittingId,
            placeId: tableOf(target, oldCart.placeId)?.tableId ?? oldCart.placeId,
          },
          'all',
        );

  await tx
    .update(dkQrVisitLinks)
    .set({
      sittingId: target.sittingId,
      ...(joinedCartId !== null ? { cartId: joinedCartId } : {}),
      updatedAt: now,
    })
    .where(
      and(
        eq(dkQrVisitLinks.tenantId, session.tenantId),
        eq(dkQrVisitLinks.sittingId, oldSittingId),
      ),
    );
}

/** So that these codes are not counted as printed for guests. */
async function keepAsPractice(
  tx: Tx,
  { tenantId }: TenantSession,
  ids: readonly string[],
): Promise<void> {
  if (ids.length === 0) return;
  await tx
    .insert(dkQrPracticePlaces)
    .values(ids.map((id) => ({ tenantId, id })))
    .onConflictDoNothing();
}

/** One for each restaurant, which the database sees to. */
async function ownPracticePlace(tx: Tx, { tenantId }: TenantSession) {
  await tx
    .insert(dkQrPlaces)
    .values({ tenantId, id: randomUUID(), kind: 'table', name: 'Practice', practice: true })
    .onConflictDoNothing();
  const [place] = await tx
    .select({ placeId: dkQrPlaces.id, name: dkQrPlaces.name })
    .from(dkQrPlaces)
    .where(
      and(
        eq(dkQrPlaces.tenantId, tenantId),
        eq(dkQrPlaces.practice, true),
        eq(dkQrPlaces.active, true),
      ),
    );
  if (place === undefined) throw new AppError('CONFLICT');
  return { ...place, source: 'local' as const };
}

export function registerPlacePublicRoutes(app: PublicRoutes, deps: PublicRouteDeps): void {
  app.get('/place', async (c) => {
    const session = deps.getSession(c);
    const openPlace = deps.getPlace(c);
    // Our team has turned off ordering in the app. Calls and the menu go on here.
    const off = deps.isOrderingStopped(c);
    // Not paid for: only a guest with an order here may go on.
    const readOnly = deps.isReadOnly(c);
    const docks = deps.guestDocks(c);
    // The menu's own code is for the whole restaurant, so nobody would know which table calls.
    const calls =
      !readOnly && openPlace.placeId !== session.tenantId && openPlace.placeId !== session.outletId;
    const { local, whatsapp } = await deps.dataDb.withTenant(session, async (tx) => ({
      local: await findLocalPlace(tx, session, openPlace.placeId),
      whatsapp: (await readSettings(tx, session, qrManifest)).tableOrdersOnWhatsapp,
    }));
    if (local !== undefined) {
      return c.json({
        placeId: local.id,
        kind: local.kind,
        name: local.name,
        section: local.section,
        restaurantName: openPlace.restaurantName,
        practice: local.practice,
        whatsapp,
        calls,
        off,
        readOnly,
        docks,
      });
    }
    return c.json({
      placeId: openPlace.placeId,
      kind: 'table' as const,
      name: null,
      section: null,
      restaurantName: openPlace.restaurantName,
      whatsapp,
      calls,
      off,
      readOnly,
      docks,
    });
  });
}

export function registerPlaceRoutes(app: Hono<StationEnv>, deps: DockRouteDeps): void {
  app.get('/places', requirePermission('orders.take'), async (c) => {
    const session = deps.getSession(c);
    const includeArchived = c.req.query('includeArchived') === 'true';
    const tables = deps.callDock(c, 'tables', tablesCalls);
    const tablesAnswer = await tables.listTables({});
    const tablesOn = tablesAnswer.ok;

    const localRows = await deps.dataDb.withTenant(session, (tx) =>
      tx
        .select()
        .from(dkQrPlaces)
        .where(
          and(
            eq(dkQrPlaces.tenantId, session.tenantId),
            includeArchived ? undefined : eq(dkQrPlaces.active, true),
          ),
        )
        .orderBy(asc(dkQrPlaces.kind), asc(dkQrPlaces.name), asc(dkQrPlaces.id)),
    );

    const localPlaces = localRows
      .filter(
        (row) => includeArchived || !tablesOn || row.kind !== 'table' || row.sittingId !== null,
      )
      .map(serializeLocalPlace);

    const externalTables = tablesOn
      ? tablesAnswer.value.tables.map((t) => ({
          placeId: t.tableId,
          kind: 'table' as const,
          owner: 'table' as const,
          name: t.name,
          section: t.section,
          seats: t.seats,
          active: true,
          sittingId: t.sittingId,
          practice: t.practice === true,
          source: 'tables' as const,
        }))
      : [];

    return c.json({
      tablesSource: tablesOn ? ('tables_dock' as const) : ('local' as const),
      places: [...externalTables, ...localPlaces],
    });
  });

  /**
   * What a device keeps, to read a diner's order from its phone without internet: which code is which
   * place, and the menu. The same menu is for adding a dish to an order.
   */
  app.get('/scan', requirePermission('orders.take'), async (c) => {
    const session = deps.getSession(c);
    const tables = await deps.callDock(c, 'tables', tablesCalls).listTables({});
    const menu = await deps.callDock(c, 'menu', menuCalls).readMenu({ channel: 'dine_in' });
    if (!menu.ok) throw new AppError('SERVICE_UNAVAILABLE');
    const { codes, spots } = await deps.dataDb.withTenant(session, async (tx) => ({
      codes: await codesInUse(tx, session),
      spots: await tx
        .select({ id: dkQrPlaces.id, name: dkQrPlaces.name })
        .from(dkQrPlaces)
        .where(and(eq(dkQrPlaces.tenantId, session.tenantId), eq(dkQrPlaces.active, true))),
    }));
    const names = new Map([
      ...(tables.ok ? tables.value.tables.map((t) => [t.tableId, t.name] as const) : []),
      ...spots.map((s) => [s.id, s.name] as const),
    ]);
    return c.json({
      places: codes.flatMap(({ placeId, code }) => {
        const name = names.get(placeId);
        return name === undefined ? [] : [{ code, name }];
      }),
      categories: menu.value.categories,
    });
  });

  app.post('/places', requirePermission('tables.manage'), async (c) => {
    const actor = requireActor(c);
    const session = deps.getSession(c);
    const input = await readJson(c, createPlaceBody);

    if (input.kind === 'table') {
      const tablesAnswer = await deps.callDock(c, 'tables', tablesCalls).listTables({});
      if (tablesAnswer.ok) {
        return conflictWithReason(
          c,
          'tables_dock_active',
          'Tables are managed in the Tables dock while it is on',
        );
      }
    }

    const saving = deps.dataDb.withTenant(session, async (tx) => {
      // New places take turns, or many sent together would each find room.
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${`qr-places:${session.tenantId}`}, 0))`,
      );
      const { record, replay } = await insertIdempotent({
        insert: () =>
          tx
            .insert(dkQrPlaces)
            .values({
              tenantId: session.tenantId,
              id: input.id,
              kind: input.kind,
              name: input.name,
              section: input.section ?? null,
            })
            .onConflictDoNothing()
            .returning(),
        find: async () => {
          const rows = await tx
            .select()
            .from(dkQrPlaces)
            .where(and(eq(dkQrPlaces.tenantId, session.tenantId), eq(dkQrPlaces.id, input.id)));
          return rows[0];
        },
      });
      if (!replay) {
        // After adding, so that sending it again still gets the first answer. Refusing undoes it.
        const ours = eq(dkQrPlaces.tenantId, session.tenantId);
        if ((await tx.$count(dkQrPlaces, and(ours, eq(dkQrPlaces.active, true)))) > MAX_PLACES) {
          throw new DockConflictError('places_full', 'There is no room for more places', {
            most: MAX_PLACES,
          });
        }
        if ((await tx.$count(dkQrPlaces, ours)) > MOST_PLACES_KEPT) {
          throw new DockConflictError('archive_full', 'Too many places were removed to add more', {
            most: MOST_PLACES_KEPT,
          });
        }
      }
      const [code] = await codesForPlaces(tx, session, [record.id]);
      if (!replay) {
        await recordActivity(tx, actor, {
          action: 'qr.place_created',
          recordId: record.id,
          details: { kind: record.kind },
        });
      }
      return { record, replay, code };
    });
    const result = await saving.catch((err: unknown) => {
      if (!(err instanceof DockConflictError)) throw err;
      return conflictWithReason(c, err.reason, err.publicMessage, err.extra);
    });
    if (result instanceof Response) return result;

    if (result.replay) c.header('X-Idempotent-Replay', 'true');
    return c.json(
      { place: serializeLocalPlace(result.record), code: result.code },
      result.replay ? 200 : 201,
    );
  });

  app.patch('/places/:placeId', requirePermission('tables.manage'), async (c) => {
    const actor = requireActor(c);
    const session = deps.getSession(c);
    const placeId = recordId.safeParse(c.req.param('placeId'));
    if (!placeId.success) throw new AppError('INVALID_RECORD_ID');
    const input = await readJson(c, updatePlaceBody);
    if (input.name === undefined && input.section === undefined) {
      throw new AppError('VALIDATION_FAILED');
    }

    const updated = await deps.dataDb.withTenant(session, async (tx) => {
      const existing = await findLocalPlace(tx, session, placeId.data, { lock: true });
      if (existing === undefined) return undefined;
      // Its name is what tells everyone that it is not a real one.
      if (existing.practice) throw new AppError('CONFLICT');
      const [row] = await tx
        .update(dkQrPlaces)
        .set({
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.section !== undefined ? { section: input.section } : {}),
          updatedAt: new Date(),
        })
        .where(and(eq(dkQrPlaces.tenantId, session.tenantId), eq(dkQrPlaces.id, placeId.data)))
        .returning();
      if (row !== undefined) {
        await recordActivity(tx, actor, { action: 'qr.place_updated', recordId: row.id });
      }
      return row;
    });
    if (updated === undefined) throw new AppError('NOT_FOUND');
    return c.json({ place: serializeLocalPlace(updated) });
  });

  app.post('/places/codes', requirePermission('tables.manage'), async (c) => {
    const session = deps.getSession(c);
    const input = await readJson(c, codesBody);
    const tablesAnswer = await deps.callDock(c, 'tables', tablesCalls).listTables({});
    const tables = tablesAnswer.ok ? tablesAnswer.value.tables : [];
    const externalTableIds = new Set(tables.map((t) => t.tableId));

    const codes = await deps.dataDb.withTenant(session, async (tx) => {
      const localRows = await tx
        .select({ id: dkQrPlaces.id, practice: dkQrPlaces.practice })
        .from(dkQrPlaces)
        .where(
          and(
            eq(dkQrPlaces.tenantId, session.tenantId),
            eq(dkQrPlaces.active, true),
            inArray(dkQrPlaces.id, input.placeIds),
          ),
        );
      const validIds = new Set([...localRows.map((r) => r.id), ...externalTableIds]);
      for (const pid of input.placeIds) {
        if (!validIds.has(pid)) throw new AppError('NOT_FOUND');
      }
      await keepAsPractice(tx, session, [
        ...localRows.filter((r) => r.practice).map((r) => r.id),
        ...tables.filter((t) => t.practice === true).map((t) => t.tableId),
      ]);
      return codesForPlaces(tx, session, input.placeIds);
    });
    return c.json({ codes });
  });

  /**
   * The code to practise an order with: of the first practice table where Tables is on, else of a
   * place of our own. `tableId` asks for that practice table's. The same one each time, until somebody puts it away.
   */
  app.post('/practice', requirePermission('tables.manage'), async (c) => {
    const session = deps.getSession(c);
    const changeId = c.get('recordId') ?? randomUUID();
    const { tableId } = await readJson(c, practiceBody);
    const answer = await deps.dataDb.withTenant(session, async (tx) => {
      const opened = await deps.callDock(c, 'tables', tablesCalls, tx).openPractice({ changeId });
      if (!opened.ok && opened.refusal.reason === 'not_allowed') throw new AppError('FORBIDDEN');
      const tables = opened.ok ? opened.value.tables : [];
      const table = tables.find((t) => t.tableId === tableId) ?? tables[0];
      const place =
        table !== undefined
          ? { placeId: table.tableId, name: table.name, source: 'tables' as const }
          : await ownPracticePlace(tx, session);
      await keepAsPractice(tx, session, [place.placeId]);
      const [code] = await codesForPlaces(tx, session, [place.placeId]);
      const { tableOrdersOnWhatsapp } = await readSettings(tx, session, qrManifest);
      return { place, code, whatsapp: tableOrdersOnWhatsapp };
    });
    return c.json(answer);
  });

  app.post('/places/:placeId/code/replace', requirePermission('tables.manage'), async (c) => {
    const actor = requireActor(c);
    const session = deps.getSession(c);
    const placeId = recordId.safeParse(c.req.param('placeId'));
    if (!placeId.success) throw new AppError('INVALID_RECORD_ID');
    const input = await readJson(c, replaceCodeBody);

    try {
      const code = await runWithLockRetry(() =>
        deps.dataDb.withTenant(session, async (tx) => {
          const local = await lockLocalPlaceWithSitting(tx, session, placeId.data);
          if (local === undefined) {
            const first = await deps
              .callDock(c, 'tables', tablesCalls, tx)
              .readSitting({ by: { kind: 'table', tableId: placeId.data } });
            if (!first.ok) throw new AppError('NOT_FOUND');
            const firstSitting = first.value.sitting;
            if (firstSitting !== null) {
              await lockSittings(tx, session, [
                firstSitting.sittingId,
                ...firstSitting.mergedSittingIds,
              ]);
              const again = await deps
                .callDock(c, 'tables', tablesCalls, tx)
                .readSitting({ by: { kind: 'table', tableId: placeId.data } });
              if (!again.ok) throw new AppError('NOT_FOUND');
              if ((again.value.sitting?.sittingId ?? null) !== firstSitting.sittingId) {
                throw new RetryLockError();
              }
            }
          }
          return replaceCode(tx, actor, { placeId: placeId.data, codeId: input.codeId });
        }),
      );
      return c.json({ code });
    } catch (err) {
      if (err instanceof DockConflictError) {
        return conflictWithReason(c, err.reason, err.publicMessage, err.extra);
      }
      throw err;
    }
  });

  app.post('/places/:placeId/archive', requirePermission('tables.manage'), async (c) => {
    const actor = requireActor(c);
    const session = deps.getSession(c);
    const placeId = recordId.safeParse(c.req.param('placeId'));
    if (!placeId.success) throw new AppError('INVALID_RECORD_ID');
    const input = await readJson(c, archiveBody);
    const changeId = c.get('recordId') ?? randomUUID();

    try {
      const result = await runWithLockRetry(() =>
        deps.dataDb.withTenant(session, async (tx) => {
          const place = await lockLocalPlaceWithSitting(tx, session, placeId.data, {
            includeArchived: true,
          });
          if (place === undefined) throw new AppError('NOT_FOUND');
          if (!place.active) {
            return { place, alreadyArchived: true };
          }
          const openWaitingOrKept = await tx
            .select({
              id: dkQrOrders.id,
              status: dkQrOrders.status,
              stage: dkQrOrders.stage,
              markedPaid: dkQrOrders.markedPaid,
              storage: dkQrOrders.storage,
            })
            .from(dkQrOrders)
            .where(
              and(
                eq(dkQrOrders.tenantId, session.tenantId),
                inArray(dkQrOrders.status, ['waiting', 'accepted']),
                ofThisParty(place),
              ),
            );
          const openLocalCount = openWaitingOrKept.filter(
            (o) =>
              o.status === 'waiting' ||
              (o.storage === 'kept' && isOpenOrder({ stage: o.stage, markedPaid: o.markedPaid })),
          ).length;
          let openOrdersDockCount = 0;
          if (place.sittingId !== null) {
            const ordersAnswer = await deps
              .callDock(c, 'orders', ordersCalls, tx)
              .listOpenOrders({ sittingIds: [place.sittingId] });
            if (ordersAnswer.ok) openOrdersDockCount = ordersAnswer.value.orders.length;
          }
          const openCount = openLocalCount + openOrdersDockCount;
          const unpaid = openWaitingOrKept.some(
            (o) => o.storage === 'kept' && !o.markedPaid && o.stage !== 'cancelled',
          );
          if (openOrdersDockCount > 0 || (place.sittingId !== null && unpaid)) {
            // Freeing asks for a manager's PIN when food is unpaid. This is no way around it.
            throw new DockConflictError('free_first', 'Free this place first', {
              openOrders: openCount,
              sittingId: place.sittingId,
            });
          }
          if ((place.sittingId !== null || openCount > 0) && input.confirm !== true) {
            throw new DockConflictError(
              'place_has_open_work',
              'This place still has an open visit or order',
              { openOrders: openCount, sittingId: place.sittingId },
            );
          }
          await freeLocalPlace(
            tx,
            session,
            place,
            { kind: actorKindOf(actor), staffId: actorStaffIdOf(actor) },
            changeId,
          );
          await retireCode(tx, actor, place.id);
          const [archived] = await tx
            .update(dkQrPlaces)
            .set({ active: false, sittingId: null, sittingStartedAt: null, updatedAt: new Date() })
            .where(and(eq(dkQrPlaces.tenantId, session.tenantId), eq(dkQrPlaces.id, place.id)))
            .returning();
          if (archived !== undefined) {
            await recordActivity(tx, actor, { action: 'qr.place_archived', recordId: archived.id });
          }
          return { place: archived ?? place, alreadyArchived: false };
        }),
      );
      return c.json({
        place: serializeLocalPlace(result.place),
        alreadyArchived: result.alreadyArchived,
      });
    } catch (err) {
      if (err instanceof DockConflictError) {
        return conflictWithReason(c, err.reason, err.publicMessage, err.extra);
      }
      throw err;
    }
  });

  app.post('/places/:placeId/free', requirePermission('tables.serve'), async (c) => {
    const actor = requireActor(c);
    const session = deps.getSession(c);
    const placeId = recordId.safeParse(c.req.param('placeId'));
    if (!placeId.success) throw new AppError('INVALID_RECORD_ID');
    const input = await readJson(c, freePlaceBody);
    const changeId = c.get('recordId') ?? randomUUID();

    try {
      const outcome = await runWithLockRetry(() =>
        deps.dataDb.withTenant(session, async (tx) => {
          const place = await lockLocalPlaceWithSitting(tx, session, placeId.data);
          if (place === undefined) {
            const tablesAnswer = await deps
              .callDock(c, 'tables', tablesCalls, tx)
              .readSitting({ by: { kind: 'table', tableId: placeId.data } });
            if (tablesAnswer.ok) {
              throw new DockConflictError(
                'tables_dock_active',
                'Free this table from the Tables dock',
              );
            }
            throw new AppError('NOT_FOUND');
          }

          const localOrders = await tx
            .select({
              id: dkQrOrders.id,
              status: dkQrOrders.status,
              storage: dkQrOrders.storage,
              stage: dkQrOrders.stage,
              markedPaid: dkQrOrders.markedPaid,
              totalPaise: dkQrOrders.totalPaise,
            })
            .from(dkQrOrders)
            .where(
              and(
                eq(dkQrOrders.tenantId, session.tenantId),
                inArray(dkQrOrders.status, ['waiting', 'accepted']),
                ofThisParty(place),
              ),
            );
          const waitingCount = localOrders.filter((o) => o.status === 'waiting').length;
          const unpaidKept = localOrders.filter(
            (o) =>
              o.status === 'accepted' &&
              o.storage === 'kept' &&
              isOpenOrder({ stage: o.stage, markedPaid: o.markedPaid }) &&
              !o.markedPaid,
          );

          let unpaidOrdersDock: readonly { readonly totalPaise: number }[] = [];
          if (place.sittingId !== null) {
            const ordersAnswer = await deps
              .callDock(c, 'orders', ordersCalls, tx)
              .listOpenOrders({ sittingIds: [place.sittingId] });
            if (ordersAnswer.ok) {
              unpaidOrdersDock = ordersAnswer.value.orders.filter(
                (o) => o.stage !== 'draft' && o.stage !== 'waiting' && !o.markedPaid,
              );
            }
          }
          const unpaidCount = unpaidKept.length + unpaidOrdersDock.length;
          const unpaidPaise =
            unpaidKept.reduce((sum, o) => sum + o.totalPaise, 0) +
            unpaidOrdersDock.reduce((sum, o) => sum + o.totalPaise, 0);
          const totalOpen = waitingCount + unpaidCount;

          let approvedBy: string | undefined;
          if (totalOpen > 0 && input.confirm !== true) {
            throw new DockConflictError(
              'open_orders',
              'This place still has open or unpaid orders',
              {
                openOrders: totalOpen,
                waitingOrders: waitingCount,
                unpaidOrders: unpaidCount,
                unpaidPaise,
              },
            );
          }
          // Only accepted unpaid orders require a manager's approval (waiting orders are rejected on free).
          // On a device of the restaurant that is always a PIN, also for a manager, as in Tables.
          if (unpaidCount > 0 && actor.kind === 'staff') {
            if (input.approvalId === undefined || input.approvalId === null) {
              throw new AppError('APPROVAL_REQUIRED');
            }
            const approval = await useApproval(tx, actor, {
              approvalId: input.approvalId,
              action: 'tables.close_unpaid',
              recordId: place.id,
              amountPaise: unpaidPaise,
            });
            approvedBy = approval.approvedBy;
          }

          const freed = await freeLocalPlace(
            tx,
            session,
            place,
            { kind: actorKindOf(actor), staffId: actorStaffIdOf(actor) },
            changeId,
          );
          await recordActivity(tx, actor, {
            action: logged(place, 'place_freed'),
            recordId: place.id,
            ...(approvedBy !== undefined ? { approvedBy } : {}),
            ...(unpaidPaise > 0 ? { amountPaise: unpaidPaise } : {}),
            details: {
              endedVisits: freed.endedVisits,
              rejectedWaiting: freed.rejectedWaiting,
              ...(freed.endedSittingId !== null ? { sittingId: freed.endedSittingId } : {}),
            },
          });
          return freed;
        }),
      );

      return c.json({ freed: true, ...outcome });
    } catch (err) {
      if (err instanceof DockConflictError) {
        return conflictWithReason(c, err.reason, err.publicMessage, err.extra);
      }
      throw err;
    }
  });
}
