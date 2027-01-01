import type { TenantSession, Tx } from '@flicker/db';
import type { CallAnswer, paymentsCalls } from '@flicker/schemas';
import { and, desc, eq, gt, gte, inArray, isNull, or, sql } from 'drizzle-orm';
import * as t from '../db/schema';
import { inDrawer } from '../offline-bodies';
import { lockAccount, type Shift, type Work } from './store';

/**
 * Where the cash of guests is. Each time it moved is copied from Payments once and put in one place: the
 * drawer of the counter where it was taken, if a shift was open there, or else the person who took it.
 */

type Answer = CallAnswer<(typeof paymentsCalls)['listCash']>;
type CashMove = Extract<Answer, { ok: true }>['value']['moves'][number];

const AT_ONCE = 500;
/** What was being saved when we last looked can turn up this much behind. No change takes as long. */
const LOOK_BACK_MS = 5 * 60_000;

const sum = sql<number>`coalesce(sum(${t.cash.amountPaise}), 0)::float8`.mapWith(Number);
const held = and(isNull(t.cash.shiftId), isNull(t.cash.handoverId));

/** Shifts at these counters that were open at this moment or later, the newest first. */
const shiftsSince = (
  tx: Tx,
  { tenantId }: TenantSession,
  deviceIds: readonly string[],
  since: Date,
) => {
  const s = t.shifts;
  return tx
    .select({
      id: s.id,
      deviceId: s.deviceId,
      openedAt: s.openedAt,
      closedAt: s.closedAt,
    })
    .from(s)
    .where(
      and(
        eq(s.tenantId, tenantId),
        inArray(s.deviceId, [...deviceIds]),
        or(isNull(s.closedAt), gt(s.closedAt, since)),
      ),
    )
    .orderBy(desc(s.openedAt));
};

/**
 * Cash from before the counting began is copied too, and then is nobody's: a counter that was open
 * without internet at that time may still claim it.
 */
async function place({ tx, session }: Work, moves: readonly CashMove[]): Promise<void> {
  const { tenantId } = session;
  const c = t.cash;
  const known = new Set(
    (
      await tx
        .select({ id: c.id })
        .from(c)
        .where(
          and(
            eq(c.tenantId, tenantId),
            inArray(
              c.id,
              moves.map((m) => m.moveId),
            ),
          ),
        )
    ).map((row) => row.id),
  );
  const fresh = moves.filter((m) => !known.has(m.moveId));
  const moved = fresh.filter((m) => m.kind !== 'reversed');
  if (moved.length > 0) {
    const devices = [...new Set(moved.flatMap((m) => m.deviceId ?? []))];
    const oldest = new Date(Math.min(...moved.map((m) => Date.parse(m.at))));
    const shifts = devices.length > 0 ? await shiftsSince(tx, session, devices, oldest) : [];
    await tx.insert(c).values(
      moved.map((m) => {
        const at = new Date(m.at);
        const shift = shifts.find(
          (s) =>
            s.deviceId === m.deviceId &&
            s.openedAt <= at &&
            (s.closedAt === null || at < s.closedAt),
        );
        return {
          tenantId,
          id: m.moveId,
          kind: m.kind,
          staffId: m.staffId,
          deviceId: m.deviceId,
          amountPaise: m.kind === 'taken' ? m.amountPaise : -m.amountPaise,
          at,
          shiftId: shift?.id ?? null,
        };
      }),
    );
  }
  // A payment that was taken back never came in, so it leaves the place where it was counted.
  const reversed = new Map(
    moves.flatMap((m) => (m.kind === 'reversed' && !known.has(m.moveId) ? [[m.paymentId, m]] : [])),
  );
  const paymentIds = [...reversed.keys()].filter((id) => id !== null);
  if (paymentIds.length === 0) return;
  const payments = await tx
    .select()
    .from(c)
    .where(and(eq(c.tenantId, tenantId), inArray(c.id, paymentIds)));
  if (payments.length === 0) return;
  await tx.insert(c).values(
    payments.flatMap((payment) => {
      const move = reversed.get(payment.id);
      if (move === undefined) return [];
      const { staffId, deviceId, shiftId, handoverId } = payment;
      return {
        ...{ tenantId, staffId, deviceId, shiftId, handoverId },
        ...{ id: move.moveId, kind: move.kind, amountPaise: -payment.amountPaise },
        // When that payment was taken, so that the two are never told apart by time.
        at: payment.at,
      };
    }),
  );
}

/**
 * Brings the account up to now. Undefined before the first shift. `knowsSales` is false when nobody
 * records payments here, so that an empty account does not pass for a day without sales.
 */
export async function catchUp(
  work: Work,
): Promise<{ readonly countingSince: Date; readonly knowsSales: boolean } | undefined> {
  const { tx, session, payments } = work;
  const account = await lockAccount(work);
  if (account === undefined) return undefined;
  const { countingSince, readUntil } = account;
  const knowsSales = (await payments.isTakingPayments({})).ok;
  // Dates are exact enough to look back by minutes.
  const back = new Date(Date.parse(readUntil) - LOOK_BACK_MS).toISOString();
  let after: { savedAt: string; moveId: string | null } = { savedAt: back, moveId: null };
  let newest = readUntil;
  for (;;) {
    const answer = await payments.listCash({ after, limit: AT_ONCE });
    // Payments is not there. What came in before is still in the account.
    if (!answer.ok) break;
    const { moves } = answer.value;
    const last = moves.at(-1);
    if (last === undefined) break;
    await place(work, moves);
    after = { savedAt: last.savedAt, moveId: last.moveId };
    if (last.savedAt > newest) newest = last.savedAt;
    if (moves.length < AT_ONCE) break;
  }
  if (newest !== readUntil) {
    await tx
      .update(t.accounts)
      .set({ readUntil: sql`${newest}::timestamptz` })
      .where(eq(t.accounts.tenantId, session.tenantId));
  }
  return { countingSince, knowsSales };
}

/**
 * Cash is counted from this moment, and what moved before is left alone. A shift that was opened without
 * internet is heard of later, so what was saved since then is read as well.
 */
export async function startAccount({ tx, session }: Work, from: Date): Promise<void> {
  const fresh = {
    countingSince: from,
    readUntil: sql`least(${from.toISOString()}::timestamptz, clock_timestamp())`,
  };
  await tx
    .insert(t.accounts)
    .values({ tenantId: session.tenantId, id: sql`app.outlet_key()`, ...fresh })
    .onConflictDoUpdate({ target: [t.accounts.tenantId, t.accounts.id], set: fresh });
}

/** Reads again what was saved since then. What is known already stays where it is. */
export async function readAgain({ tx, session }: Work, from: Date): Promise<void> {
  const a = t.accounts;
  await tx
    .update(a)
    .set({ readUntil: sql`least(${a.readUntil}, ${from.toISOString()}::timestamptz)` })
    .where(eq(a.tenantId, session.tenantId));
}

/** A shift that was opened without internet gets what its counter took before the server knew of it. */
export async function claimForShift(
  { tx, session }: Work,
  shift: Pick<Shift, 'id' | 'deviceId' | 'openedAt'>,
) {
  const c = t.cash;
  await tx
    .update(c)
    .set({ shiftId: shift.id })
    .where(
      and(
        eq(c.tenantId, session.tenantId),
        eq(c.deviceId, shift.deviceId),
        gte(c.at, shift.openedAt),
        held,
      ),
    );
}

export interface Holder {
  readonly staffId: string;
  readonly heldPaise: number;
}

/** Who has guests' cash on them, and how much. */
export async function holders(
  tx: Tx,
  { tenantId }: TenantSession,
  countingSince: Date,
  staffId?: string,
): Promise<Holder[]> {
  const c = t.cash;
  const rows = await tx
    .select({ staffId: c.staffId, heldPaise: sum })
    .from(c)
    .where(
      and(
        eq(c.tenantId, tenantId),
        held,
        gte(c.at, countingSince),
        staffId === undefined ? sql`${c.staffId} IS NOT NULL` : eq(c.staffId, staffId),
      ),
    )
    .groupBy(c.staffId);
  return rows.flatMap((row) =>
    row.staffId === null || row.heldPaise === 0
      ? []
      : [{ staffId: row.staffId, heldPaise: row.heldPaise }],
  );
}

/** Puts all that somebody holds into a handover. */
export async function sweep(
  { tx, session }: Work,
  staffId: string,
  handoverId: string,
  countingSince: Date,
): Promise<void> {
  const c = t.cash;
  await tx
    .update(c)
    .set({ handoverId })
    .where(
      and(eq(c.tenantId, session.tenantId), eq(c.staffId, staffId), held, gte(c.at, countingSince)),
    );
}
export async function unsweep({ tx, session }: Work, handoverId: string): Promise<void> {
  const c = t.cash;
  await tx
    .update(c)
    .set({ handoverId: null })
    .where(and(eq(c.tenantId, session.tenantId), eq(c.handoverId, handoverId)));
}

export interface DrawerSums {
  /** Guests' cash, less what was taken back or given back. */
  readonly cashPaise: number;
  readonly handedPaise: number;
  readonly paidPaise: number;
  readonly addedPaise: number;
  readonly safePaise: number;
}

/** All that went in and out of a drawer, as it is known now. */
export async function drawerSums(
  tx: Tx,
  { tenantId }: TenantSession,
  shiftId: string,
): Promise<DrawerSums> {
  const { cash: c, moves: m, handovers: h } = t;
  const [cash] = await tx
    .select({ paise: sum })
    .from(c)
    .where(and(eq(c.tenantId, tenantId), eq(c.shiftId, shiftId)));
  const [handed] = await tx
    .select({ paise: sql<number>`coalesce(sum(${h.countedPaise}), 0)::float8`.mapWith(Number) })
    .from(h)
    .where(and(eq(h.tenantId, tenantId), eq(h.shiftId, shiftId), isNull(h.undoneAt)));
  const moved = await tx
    .select({ kind: m.kind, paise: sql<number>`sum(${m.amountPaise})::float8`.mapWith(Number) })
    .from(m)
    .where(and(eq(m.tenantId, tenantId), eq(m.shiftId, shiftId), isNull(m.undoneAt)))
    .groupBy(m.kind);
  const of = (kind: string) => moved.find((row) => row.kind === kind)?.paise ?? 0;
  return {
    cashPaise: cash?.paise ?? 0,
    handedPaise: handed?.paise ?? 0,
    paidPaise: of('paid'),
    addedPaise: of('added'),
    safePaise: of('safe'),
  };
}

export const shouldBe = (openingPaise: number, sums: DrawerSums): number =>
  openingPaise +
  sums.cashPaise +
  sums.handedPaise +
  inDrawer({ kind: 'paid', amountPaise: sums.paidPaise }) +
  inDrawer({ kind: 'added', amountPaise: sums.addedPaise }) +
  inDrawer({ kind: 'safe', amountPaise: sums.safePaise });
