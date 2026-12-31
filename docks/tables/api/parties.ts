import type { TenantSession, Tx } from '@flicker/db';
import { lockSittings } from '@flicker/dock-sdk';
import { AppError } from '@flicker/station';
import { recordActivity, type Activity } from '@flicker/station/activity';
import { sendEvent } from '@flicker/station/events';
import { tellScreens } from '@flicker/station/live';
import { endVisits, openVisitsAt } from '@flicker/station/public';
import { can, useApproval as spendApproval, type Principal } from '@flicker/station/staff';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import * as t from '../db/schema';
import { tablesManifest } from '../manifest';
import { MAX_TABLES_OF_A_PARTY } from '../offline-bodies';
import type { FreeInput } from './input';
import { askAbout, factsOfParty, sittingsOf, tablesOf, type Others } from './live';
import { notServed, owes } from './rules';
import { goesOnAs, loadParties, partyHere, refuse, uuids, type Party } from './store';

// Every change to a party starts under the lock on its sitting (`lockSittings`), which the base also
// makes orders take. Tables are locked after it, always in the order of their ids.

export interface Doing {
  readonly tx: Tx;
  readonly session: TenantSession;
  /** The request's own id. */
  readonly changeId: string;
  /** When it was done, if that was before now: on a device without internet. */
  readonly at?: Date;
}
export interface StaffDoing extends Doing {
  readonly principal: Principal;
}
/** What a device saved without internet. The base checked who made it, and that they may. */
export interface DeviceDoing extends Doing {
  readonly at: Date;
  readonly staffId: string;
  readonly log: (activity: Activity) => Promise<void>;
}
type PartyDoing = StaffDoing | DeviceDoing;

const s = t.sittings;
const p = t.places;
const isOpen = and(isNull(p.leftAt), isNull(p.freedAt));

async function tell(
  { tx, session, changeId }: Doing,
  what: 'started' | 'moved' | 'merged' | 'ended',
  sittingId: string,
): Promise<void> {
  const type = `tables.sitting.${what}` as const;
  await sendEvent(tx, session, tablesManifest, { type, recordId: sittingId, changeId });
  tellScreens(session, tablesManifest, sittingId);
}

/** Who starts to look after a party, if a waiter does it on a device of the restaurant. */
export function waiterOf(principal: Principal): string | null {
  return principal.kind === 'staff' && can(principal.role, 'tables.serve')
    ? principal.staffId
    : null;
}
const handlerOf = (doing: PartyDoing) =>
  'principal' in doing ? waiterOf(doing.principal) : doing.staffId;
function staffIdOf(doing: PartyDoing): string | null {
  if (!('principal' in doing)) return doing.staffId;
  return doing.principal.kind === 'staff' ? doing.principal.staffId : null;
}
/** Nobody may take a practice party in the activity log for real guests. */
function log(
  doing: PartyDoing,
  { practice }: Party,
  what: 'merged' | 'bill_marked' | 'closed_unpaid',
  about: Omit<Activity, 'action'>,
) {
  const activity: Activity = {
    ...about,
    action: practice ? `tables.practice_${what}` : `tables.${what}`,
  };
  return 'principal' in doing
    ? recordActivity(doing.tx, doing.principal, activity)
    : doing.log(activity);
}

/** Never later than now, whatever the clock of the device said. */
const when = ({ at }: Doing) =>
  at === undefined ? sql`now()` : sql`least(now(), ${at.toISOString()}::timestamptz)`;

/**
 * Keeps these tables from being archived until this is saved, and says whether they are for practice.
 * Undefined if one is not in use. Practice tables and real ones are never one party's.
 */
async function holdTables(
  { tx, session }: Doing,
  tableIds: readonly string[],
): Promise<{ readonly practice: boolean } | undefined> {
  const held = await tx
    .select({ practice: t.tables.practice })
    .from(t.tables)
    .where(
      and(
        eq(t.tables.tenantId, session.tenantId),
        inArray(t.tables.id, [...tableIds]),
        isNull(t.tables.archivedAt),
      ),
    )
    .orderBy(asc(t.tables.id))
    .for('share');
  const [first] = held;
  if (first === undefined || held.length !== tableIds.length) return undefined;
  if (held.some((x) => x.practice !== first.practice)) refuse('practice_apart');
  return first;
}

/**
 * Gives these tables to a party. Somebody else doing the same at this moment is waited for, and the
 * database lets only one have each table. Returns the ones that were taken.
 */
async function takeTables(
  { tx, session }: Doing,
  { sittingId, practice }: { readonly sittingId: string; readonly practice: boolean },
  wanted: readonly { readonly tableId: string; readonly position: number }[],
): Promise<string[]> {
  if (wanted.length === 0) return [];
  const { tenantId } = session;
  const inOrder = [...wanted].sort((a, b) => (a.tableId < b.tableId ? -1 : 1));
  const got = await tx
    .insert(p)
    .values(inOrder.map((w) => ({ tenantId, sittingId, practice, ...w })))
    .onConflictDoNothing()
    .returning({ tableId: p.tableId });
  const mine = new Set(got.map((row) => row.tableId));
  return wanted.map((w) => w.tableId).filter((id) => !mine.has(id));
}

async function leaveTables(
  { tx, session }: Doing,
  sittingId: string,
  tableIds: readonly string[],
): Promise<void> {
  if (tableIds.length === 0) return;
  await tx
    .update(p)
    .set({ leftAt: sql`now()` })
    .where(
      and(
        eq(p.tenantId, session.tenantId),
        eq(p.sittingId, sittingId),
        inArray(p.tableId, [...tableIds]),
        isOpen,
      ),
    );
}

async function start(
  doing: Doing,
  sitting: {
    readonly sittingId: string;
    readonly guests: number | null;
    readonly handler: string | null;
    readonly practice: boolean;
  },
): Promise<void> {
  const added = await doing.tx
    .insert(s)
    .values({
      tenantId: doing.session.tenantId,
      id: sitting.sittingId,
      guests: sitting.guests,
      handlerStaffId: sitting.handler,
      practice: sitting.practice,
      startedAt: when(doing),
    })
    .onConflictDoNothing()
    .returning({ id: s.id });
  if (added.length === 0) refuse('id_used');
  await tell(doing, 'started', sitting.sittingId);
}

/** Seats a party. Of two waiters seating two parties at one table, one is told that it is taken. */
export async function seat(
  doing: StaffDoing,
  input: {
    readonly sittingId: string;
    readonly tableIds: readonly string[];
    readonly guests: number | null;
  },
): Promise<void> {
  const { sittingId, tableIds, guests } = input;
  const held = await holdTables(doing, tableIds);
  if (held === undefined) throw new AppError('NOT_FOUND');
  const taken = await takeTables(
    doing,
    { sittingId, ...held },
    tableIds.map((tableId, position) => ({ tableId, position })),
  );
  if (taken.length > 0) refuse('table_occupied', { tableIds: taken });
  await start(doing, { sittingId, guests, handler: handlerOf(doing), ...held });
}

/** The party at a table now. */
export async function partyAt(
  tx: Tx,
  session: TenantSession,
  tableId: string,
): Promise<string | undefined> {
  const [there] = await tx
    .select({ sittingId: p.sittingId })
    .from(p)
    .where(and(eq(p.tenantId, session.tenantId), eq(p.tableId, tableId), isOpen));
  return there?.sittingId;
}

const TRIES = 5;

/**
 * The party at a table, or a new one if it is free. It stays there until whoever asked has saved,
 * because its lock is taken here: a waiter freeing the table then comes second and sees the order.
 */
export async function open(
  doing: Doing,
  input: {
    readonly sittingId: string;
    readonly tableId: string;
    readonly handler: string | null;
    readonly guests?: number | null;
  },
): Promise<Party | undefined> {
  const { tx, session } = doing;
  const { sittingId, tableId, handler, guests = null } = input;
  await lockSittings(tx, session, [sittingId]);
  const held = await holdTables(doing, [tableId]);
  if (held === undefined) return undefined;
  for (let i = 0; i < TRIES; i++) {
    let there = await partyAt(tx, session, tableId);
    if (there === undefined) {
      const taken = await takeTables(doing, { sittingId, ...held }, [{ tableId, position: 0 }]);
      // Someone else was a moment earlier. Look again.
      if (taken.length > 0) continue;
      await start(doing, { sittingId, guests, handler, ...held });
      there = sittingId;
    } else {
      await lockSittings(tx, session, [there]);
      // They may have left, moved or joined others while this waited.
      if ((await partyAt(tx, session, tableId)) !== there) continue;
    }
    return (await loadParties(tx, session, { sittingId: there }))[0];
  }
  throw new AppError('SERVICE_UNAVAILABLE');
}

/**
 * A party that a device seated without internet. If others were seated there meanwhile, it joins them,
 * as an order made offline does, and staff are told to look: `taken`. Its id then stands for theirs,
 * so whatever the device sends after this still finds them.
 */
export async function seatFromDevice(
  doing: DeviceDoing,
  input: {
    readonly sittingId: string;
    readonly tableId: string;
    readonly guests: number | null;
  },
): Promise<{ readonly taken: boolean }> {
  const { tx, session } = doing;
  const { sittingId, tableId, guests } = input;
  // Their first order may have come by another way and seated them already.
  if ((await goesOnAs(tx, session, sittingId)) !== undefined) {
    if (guests !== null) {
      await tx
        .update(s)
        .set({ guests: sql`coalesce(${s.guests}, ${guests})` })
        .where(and(eq(s.tenantId, session.tenantId), eq(s.id, sittingId), isNull(s.endedAt)));
      tellScreens(session, tablesManifest, sittingId);
    }
    return { taken: false };
  }
  const party = await open(doing, { sittingId, tableId, guests, handler: doing.staffId });
  if (party === undefined) refuse('table_not_found');
  if (party.sittingId === sittingId) return { taken: false };
  await tx.insert(s).values({
    tenantId: session.tenantId,
    id: sittingId,
    guests,
    handlerStaffId: doing.staffId,
    startedAt: when(doing),
    endedAt: sql`now()`,
    endedBy: doing.staffId,
    mergedInto: party.sittingId,
    practice: party.practice,
  });
  await tell(doing, 'merged', sittingId);
  tellScreens(session, tablesManifest, party.sittingId);
  return { taken: true };
}

export const sameTables = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((id) => b.includes(id));

/**
 * A party now sits at exactly these tables: another one, one more, or one fewer. Orders and calls
 * follow the sitting. Phones that scanned a table they leave are remembered as theirs.
 */
export async function move(
  doing: PartyDoing,
  sittingId: string,
  { from, to }: { readonly from: readonly string[]; readonly to: readonly string[] },
): Promise<void> {
  const { tx, session } = doing;
  const { tenantId } = session;
  const party = await partyHere(tx, session, sittingId);
  const now = tablesOf(party);
  if (!sameTables(now, from)) refuse('changed_by_someone', { tables: party.tables });
  if (sameTables(now, to) && now[0] === to[0]) refuse('same_table');

  const leaving = now.filter((id) => !to.includes(id));
  const entering = to.filter((id) => !now.includes(id));
  if (entering.length > 0) {
    const held = await holdTables(doing, entering);
    if (held === undefined) throw new AppError('NOT_FOUND');
    if (held.practice !== party.practice) refuse('practice_apart');
  }
  if (leaving.length > 0) {
    const visits = await openVisitsAt(tx, session, leaving);
    if (visits.length > 0) {
      await tx
        .insert(t.movedVisits)
        .values(visits.map((id) => ({ tenantId, id, sittingId })))
        // Those of a party that sat here before and has moved on stay with that party.
        .onConflictDoNothing();
    }
  }
  await leaveTables(doing, sittingId, leaving);
  for (const [position, tableId] of to.entries()) {
    if (entering.includes(tableId)) continue;
    await tx
      .update(p)
      .set({ position })
      .where(
        and(eq(p.tenantId, tenantId), eq(p.sittingId, sittingId), eq(p.tableId, tableId), isOpen),
      );
  }
  const taken = await takeTables(
    doing,
    party,
    to
      .map((tableId, position) => ({ tableId, position }))
      .filter((w) => entering.includes(w.tableId)),
  );
  if (taken.length > 0) refuse('table_occupied', { tableIds: taken });
  await tell(doing, 'moved', sittingId);
}

/** The first party joins the second, which goes on with the tables of both. */
export async function merge(
  doing: PartyDoing,
  others: Others,
  fromId: string,
  intoId: string,
): Promise<void> {
  if (fromId === intoId) refuse('same_table');
  const { tx, session } = doing;
  const { tenantId } = session;
  const from = await partyHere(tx, session, fromId);
  const into = await partyHere(tx, session, intoId);
  if (from.practice !== into.practice) refuse('practice_apart');
  const tables = tablesOf(into).length + tablesOf(from).length;
  const merged = into.mergedSittingIds.length + from.mergedSittingIds.length + 1;
  if (tables > MAX_TABLES_OF_A_PARTY || merged > 100) refuse('party_too_large');
  // Once they are one party, nobody can tell whose orders were paid. So look at each before that.
  let billKept = false;
  for (const party of [into, from]) {
    if (party.bill !== 'due') continue;
    const owed = owes(factsOfParty(party, await askAbout(others, party)));
    billKept ||= party.billKept || (owed !== null && owed.paise === null);
  }

  await leaveTables(doing, fromId, tablesOf(from));
  const taken = await takeTables(
    doing,
    into,
    tablesOf(from).map((tableId, i) => ({ tableId, position: into.tables.length + i })),
  );
  if (taken.length > 0) throw new AppError('SERVICE_UNAVAILABLE');

  await tx
    .update(s)
    .set({
      mergedInto: intoId,
      endedAt: sql`coalesce(${s.endedAt}, now())`,
      endedBy: sql`CASE WHEN ${s.id} = ${fromId} THEN ${staffIdOf(doing)}::uuid ELSE ${s.endedBy} END`,
    })
    .where(and(eq(s.tenantId, tenantId), inArray(s.id, sittingsOf(from))));
  // A bill one of them has still to pay stays due. "Paid" stays only if it is true of both.
  const bills = [into.bill, from.bill];
  const both = bills.every((b) => b === 'paid') ? 'paid' : 'none';
  await tx
    .update(s)
    .set({
      bill: bills.includes('due') ? 'due' : both,
      billKept,
      guests: into.guests !== null && from.guests !== null ? into.guests + from.guests : null,
      handlerStaffId: into.handlerStaffId ?? from.handlerStaffId,
    })
    .where(and(eq(s.tenantId, tenantId), eq(s.id, intoId)));
  await log(doing, into, 'merged', {
    recordId: intoId,
    details: { joined: fromId },
  });
  await tell(doing, 'merged', fromId);
  tellScreens(session, tablesManifest, intoId);
}

/** The waiter takes the party over, whoever had it before. */
export async function handle(doing: StaffDoing, sittingId: string): Promise<void> {
  const { tx, session, principal } = doing;
  if (principal.kind !== 'staff') throw new AppError('DEVICE_REQUIRED');
  await partyHere(tx, session, sittingId);
  await tx
    .update(s)
    .set({ handlerStaffId: principal.staffId })
    .where(and(eq(s.tenantId, session.tenantId), eq(s.id, sittingId)));
  tellScreens(session, tablesManifest, sittingId);
}

export async function setGuests(
  { tx, session }: StaffDoing,
  sittingId: string,
  guests: number | null,
): Promise<void> {
  await partyHere(tx, session, sittingId);
  await tx
    .update(s)
    .set({ guests })
    .where(and(eq(s.tenantId, session.tenantId), eq(s.id, sittingId)));
  tellScreens(session, tablesManifest, sittingId);
}

/**
 * The waiter's own mark: a bill is due, or was paid at the counter. An order that is known and not
 * paid is marked as paid where the order is, so this refuses to say otherwise.
 */
export async function markBill(
  doing: PartyDoing,
  others: Others,
  sittingId: string,
  bill: t.Bill,
): Promise<void> {
  const { tx, session } = doing;
  const party = await partyHere(tx, session, sittingId);
  if (bill === 'paid') {
    const owed = owes({ ...factsOfParty(party, await askAbout(others, party)), bill: 'none' });
    if (owed !== null) refuse('orders_unpaid', { owedPaise: owed.paise });
  }
  if (bill !== party.bill) {
    await tx
      .update(s)
      .set({ bill, billKept: false })
      .where(and(eq(s.tenantId, session.tenantId), eq(s.id, sittingId)));
    await log(doing, party, 'bill_marked', {
      recordId: sittingId,
      details: { was: party.bill, now: bill },
    });
  }
  tellScreens(session, tablesManifest, sittingId);
}

/**
 * Frees the table. The lock on the sitting is held, so an order for it is either saved already and
 * seen here, or comes after this and is refused as `table_closed`.
 */
export async function free(
  doing: PartyDoing,
  others: Others,
  sittingId: string,
  { unservedOk, unpaid }: FreeInput,
): Promise<void> {
  const { tx, session } = doing;
  const { tenantId } = session;
  const party = await partyHere(tx, session, sittingId);
  const facts = factsOfParty(party, await askAbout(others, party));
  const owed = owes(facts);

  let closed = {};
  if (owed !== null) {
    // Closing it unpaid takes a manager's PIN and a reason, so it is never done from a device's record.
    if (unpaid === undefined || !('principal' in doing)) {
      refuse('unpaid', { owedPaise: owed.paise });
    }
    // The manager agreed to another amount than there is now.
    if (unpaid.owedPaise !== owed.paise) refuse('owed_changed', { owedPaise: owed.paise });
    const approvedBy = await approve(doing, sittingId, unpaid.approvalId, owed.paise);
    closed = {
      unpaidReason: unpaid.reason,
      unpaidNote: unpaid.note,
      unpaidPaise: owed.paise,
      approvedBy,
    };
    await log(doing, party, 'closed_unpaid', {
      recordId: sittingId,
      ...(approvedBy !== null ? { approvedBy } : {}),
      ...(owed.paise !== null ? { amountPaise: owed.paise } : {}),
      details: { reason: unpaid.reason, orders: facts.orders.map((o) => o.orderId).slice(0, 20) },
    });
  } else {
    const waiting = notServed(facts.orders).length;
    if (waiting > 0 && !unservedOk) refuse('not_served', { orders: waiting });
  }

  const [ended] = await tx
    .update(s)
    .set({
      endedAt: sql`greatest(${s.startedAt}, ${when(doing)})`,
      endedBy: staffIdOf(doing),
      ...closed,
    })
    .where(and(eq(s.tenantId, tenantId), eq(s.id, sittingId)))
    .returning({ endedAt: s.endedAt });
  await tx
    .update(p)
    .set({ freedAt: sql`now()` })
    .where(and(eq(p.tenantId, tenantId), eq(p.sittingId, sittingId), isOpen));
  // From a device, the table may have been freed a while ago, and the next guests have scanned it.
  await endTheirVisits(doing, party, doing.at === undefined ? undefined : ended?.endedAt);
  await tell(doing, 'ended', sittingId);
}

/**
 * Always a PIN on a device of the restaurant, also when a manager is signed in there. An owner who
 * signed in by email on their own browser has just proved who they are.
 */
async function approve(
  { tx, principal }: StaffDoing,
  sittingId: string,
  approvalId: string | null,
  paise: number | null,
): Promise<string | null> {
  if (principal.kind === 'owner') return null;
  if (approvalId === null) throw new AppError('APPROVAL_REQUIRED');
  const { approvedBy } = await spendApproval(tx, principal, {
    approvalId,
    action: 'tables.close_unpaid',
    recordId: sittingId,
    ...(paise !== null ? { amountPaise: paise } : {}),
  });
  return approvedBy;
}

/** The phones at their tables and those that scanned a table they left, but no other party's. */
async function endTheirVisits(
  { tx, session }: Doing,
  party: Party,
  freedAt?: Date | null,
): Promise<void> {
  const m = t.movedVisits;
  const { tenantId } = session;
  const mine = sittingsOf(party);
  const here = await openVisitsAt(
    tx,
    session,
    tablesOf(party),
    freedAt ? { startedBefore: freedAt } : {},
  );
  const moved = await tx
    .select({ id: m.id, sittingId: m.sittingId })
    .from(m)
    .where(
      and(
        eq(m.tenantId, tenantId),
        sql`(${m.id} = ANY (${uuids(here)}) OR ${m.sittingId} = ANY (${uuids(mine)}))`,
      ),
    );
  const others = new Set(moved.filter((v) => !mine.includes(v.sittingId)).map((v) => v.id));
  const theirs = new Set([
    ...here.filter((id) => !others.has(id)),
    ...moved.filter((v) => mine.includes(v.sittingId)).map((v) => v.id),
  ]);
  if (theirs.size > 0) await endVisits(tx, session, { visitIds: [...theirs] });
}
