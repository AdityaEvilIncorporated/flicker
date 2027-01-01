import { toPage, type PageInput } from '@flicker/dock-sdk';
import { businessDate } from '@flicker/money';
import { AppError } from '@flicker/station';
import { and, between, desc, eq, isNull, lt, notExists, sql } from 'drizzle-orm';
import * as t from '../db/schema';
import type { Elsewhere, Expense, Outside } from '../figures';
import type { ExpenseInput } from './input';
import { namesOf, refuse, type Act, type Place, type Sources, type Span } from './store';

const e = t.expenses;
const p = t.photos;
/** About 800 receipts at the size phones send. */
export const MAX_PHOTOS_BYTES = 50 * 1024 * 1024;
const UNUSED_PHOTO_HOURS = 24;
const OLDEST_DAYS = 800;

async function find({ tx, session }: Place, id: string) {
  const [found] = await tx
    .select()
    .from(e)
    .where(and(eq(e.tenantId, session.tenantId), eq(e.id, id)));
  return found;
}

export async function addPhoto({ tx, session, changeId }: Act, jpeg: Buffer) {
  const { tenantId } = session;
  const mine = eq(p.tenantId, tenantId);
  const [before] = await tx
    .select({ jpeg: p.jpeg })
    .from(p)
    .where(and(mine, eq(p.id, changeId)));
  if (before !== undefined) {
    if (!before.jpeg.equals(jpeg)) refuse('id_used');
    return { id: changeId };
  }
  await tx.delete(p).where(
    and(
      mine,
      lt(p.createdAt, sql`now() - make_interval(hours => ${UNUSED_PHOTO_HOURS})`),
      notExists(
        tx
          .select({ id: e.id })
          .from(e)
          .where(and(eq(e.tenantId, tenantId), eq(e.photoId, p.id))),
      ),
    ),
  );
  const [used] = await tx
    .select({ bytes: sql<number>`coalesce(sum(octet_length(${p.jpeg})), 0)::float8` })
    .from(p)
    .where(mine);
  if (Number(used?.bytes ?? 0) + jpeg.byteLength > MAX_PHOTOS_BYTES) refuse('no_room_for_photos');
  await tx.insert(p).values({ tenantId, id: changeId, jpeg });
  return { id: changeId };
}

export async function readPhoto({ tx, session }: Place, id: string): Promise<Buffer> {
  const [found] = await tx
    .select({ jpeg: p.jpeg })
    .from(p)
    .where(and(eq(p.tenantId, session.tenantId), eq(p.id, id)));
  if (found === undefined) throw new AppError('NOT_FOUND');
  return found.jpeg;
}

export async function addExpense(act: Act, input: ExpenseInput) {
  const { tx, session, changeId: id, at, staffId } = act;
  const { tenantId } = session;
  const before = await find(act, id);
  if (before !== undefined) {
    const isSame =
      before.day === input.day &&
      before.kind === input.kind &&
      before.amountPaise === input.amountPaise &&
      before.paidBy === input.paidBy &&
      before.note === input.note &&
      before.photoId === input.photoId;
    if (!isSame) refuse('id_used');
    return { id };
  }
  const today = businessDate(at);
  if (input.day > today) refuse('in_future');
  if (Date.parse(input.day) < Date.parse(today) - OLDEST_DAYS * 86_400_000) refuse('too_old');
  if (input.photoId !== null) {
    const [photo] = await tx
      .select({ id: p.id })
      .from(p)
      .where(and(eq(p.tenantId, tenantId), eq(p.id, input.photoId)));
    if (photo === undefined) refuse('no_photo');
  }
  await tx.insert(e).values({ tenantId, id, ...input, byStaffId: staffId });
  await act.log({
    ...{ action: 'accounts.expense_added', recordId: id, amountPaise: input.amountPaise },
  });
  return { id };
}

export async function takeBackExpense(act: Act, id: string, reason: string) {
  const { tx, session, at, staffId } = act;
  const expense = await find(act, id);
  if (expense === undefined) return refuse('not_found');
  if (expense.takenBackAt !== null) {
    // The same again, because the first answer got lost.
    if (expense.takenBackReason !== reason || expense.takenBackBy !== staffId) refuse('taken_back');
    return { id };
  }
  const done = await tx
    .update(e)
    .set({ takenBackAt: at, takenBackBy: staffId, takenBackReason: reason })
    .where(and(eq(e.tenantId, session.tenantId), eq(e.id, id), isNull(e.takenBackAt)))
    .returning({ id: e.id });
  if (done.length === 0) refuse('taken_back');
  await act.log({
    ...{ action: 'accounts.expense_taken_back', recordId: id, amountPaise: expense.amountPaise },
  });
  return { id };
}

const inSpan = ({ session }: Place, { fromDay, toDay }: Span) =>
  and(eq(e.tenantId, session.tenantId), between(e.day, fromDay, toDay));

export async function listExpenses(place: Place, span: Span, { after, limit }: PageInput) {
  const mine = inSpan(place, span);
  let older;
  if (after !== undefined) {
    const last = await find(place, after);
    if (last === undefined) throw new AppError('NOT_FOUND');
    older = sql`(${e.day}, ${e.id}) < (${last.day}::date, ${after}::uuid)`;
  }
  const found = await place.tx
    .select()
    .from(e)
    .where(and(mine, older))
    .orderBy(desc(e.day), desc(e.id))
    .limit(limit + 1);
  const { rows, next } = toPage(found, limit);
  const nameOf = await namesOf(
    place,
    rows.flatMap((one) => [one.byStaffId, one.takenBackBy]),
  );
  const expenses = rows.map((one): Expense => ({
    ...{ id: one.id, day: one.day, kind: one.kind, amountPaise: one.amountPaise },
    ...{ paidBy: one.paidBy, note: one.note, photoId: one.photoId, by: nameOf(one.byStaffId) },
    takenBack:
      one.takenBackReason === null
        ? null
        : { reason: one.takenBackReason, by: nameOf(one.takenBackBy) },
  }));
  return { expenses, total: await place.tx.$count(e, mine), next };
}

/** All that count, for the files. */
export const countedExpenses = (place: Place, span: Span) =>
  place.tx
    .select()
    .from(e)
    .where(and(inSpan(place, span), isNull(e.takenBackAt)))
    .orderBy(e.day, e.id);

export const sumExpenses = (place: Place, span: Span) =>
  place.tx
    .select({
      kind: e.kind,
      paise: sql<number>`sum(${e.amountPaise})::float8`.mapWith(Number),
    })
    .from(e)
    .where(and(inSpan(place, span), isNull(e.takenBackAt)))
    .groupBy(e.kind)
    .orderBy(desc(sql`sum(${e.amountPaise})`));

/**
 * What Shifts and Stock know was spent. It is read there each time and never copied, so each counts
 * once whatever arrives twice, and is gone here when it is taken back there.
 */
export async function spentElsewhere({ shifts, stock }: Sources, span: Span): Promise<Outside> {
  const moves = await shifts.listPettyCash(span);
  const bought = await stock.listPurchases(span);
  return {
    petty: moves.ok
      ? moves.value.moves.flatMap((m): Elsewhere[] =>
          m.kind === 'paid'
            ? [{ id: m.moveId, day: m.day, amountPaise: m.amountPaise, what: m.reason }]
            : [],
        )
      : null,
    purchases: bought.ok
      ? bought.value.purchases.map((one) => ({
          ...{ id: one.purchaseId, day: one.day, amountPaise: one.totalPaise, what: one.supplier },
        }))
      : null,
  };
}
