import { isDeepStrictEqual } from 'node:util';
import { businessDate } from '@flicker/money';
import { AppError } from '@flicker/station';
import { holdCustomer } from '@flicker/station/customers';
import { newPublicCode } from '@flicker/station/public';
import { and, eq } from 'drizzle-orm';
import * as t from '../db/schema';
import { NO_TAX, taxClassesOn, totalsOf, type Tax } from '../rules';
import type { Content, paymentInput, Seen, undoInput } from './input';
import {
  aboutOf,
  leftOf,
  lockEvent,
  refuse,
  wordsOf,
  writeAbout,
  writeWords,
  type Act,
  type Ask,
  type VersionRow,
} from './store';
import type { z } from 'zod';

/** `repeat`: it was saved before, and nothing changed now. */
interface Done {
  readonly repeat: boolean;
}
const SAVED: Done = { repeat: false };
const REPEAT: Done = { repeat: true };

function refuseTax(taxClass: string, tax: Tax): void {
  if (taxClass !== NO_TAX && (tax === 'no_gstin' || tax === 'composition')) refuse(tax);
}
/** The columns of a version, with what it comes to. */
function columnsOf(content: Content, { at }: Ask, tax: Tax) {
  const { title, place, day, minute, guests, lines, terms, validUntil, taxClass } = content;
  if (!taxClassesOn(businessDate(at)).includes(taxClass)) throw new AppError('VALIDATION_FAILED');
  refuseTax(taxClass, tax);
  const totals = totalsOf(lines, guests, taxClass);
  if (totals === undefined) return refuse('too_large');
  if (totals.totalPaise === 0) refuse('no_price');
  return {
    ...{ eventDay: day, eventMinute: minute, guests, terms, validUntil, taxClass },
    lines: lines.map(({ name, note, count, unitPaise }) => ({ name, note, count, unitPaise })),
    about: writeAbout({ title, place }),
    ...totals,
  };
}
type Columns = ReturnType<typeof columnsOf>;
function isSame(row: VersionRow, { about, ...columns }: Columns): boolean {
  return (
    isDeepStrictEqual(aboutOf(row), JSON.parse(about)) &&
    Object.entries(columns).every(([key, value]) =>
      isDeepStrictEqual(row[key as keyof VersionRow], value),
    )
  );
}

export async function addEvent(
  act: Act,
  input: Content & { readonly id: string; readonly versionId: string; readonly customerId: string },
  tax: Tax,
): Promise<Done> {
  const { tx, session, staffId } = act;
  const { tenantId } = session;
  const { id, versionId, customerId, ...content } = input;
  const columns = columnsOf(content, act, tax);
  // Refuses a customer who is deleted, or of another restaurant.
  await holdCustomer(tx, tenantId, customerId);
  const added = await tx
    .insert(t.events)
    .values({ tenantId, id, customerId, code: newPublicCode(), staffId })
    .onConflictDoNothing()
    .returning({ id: t.events.id });
  if (added.length === 0) {
    const { event, versions } = await lockEvent(act, { id });
    const first = versions.find((one) => one.id === versionId);
    if (first === undefined || event.customerId !== customerId) return refuse('id_used');
    return REPEAT;
  }
  await insertVersion(act, {
    ...{ tenantId, id: versionId, eventId: id, customerId, number: 1, staffId, ...columns },
  });
  await act.log({ action: 'catering.event_added', recordId: id });
  return SAVED;
}

async function insertVersion({ tx }: Act, row: typeof t.versions.$inferInsert): Promise<void> {
  const added = await tx
    .insert(t.versions)
    .values(row)
    .onConflictDoNothing()
    .returning({ id: t.versions.id });
  if (added.length === 0) refuse('id_used');
}

const isSeen = (row: VersionRow | undefined, seen: Seen): boolean =>
  (row?.number ?? 0) === seen.number && (row?.revision ?? 0) === seen.revision;

/** Changes what was not sent yet, or begins the next version. */
export async function saveVersion(
  act: Act,
  eventId: string,
  { id, seen, ...content }: Content & { readonly id: string; readonly seen: Seen },
  tax: Tax,
): Promise<Done> {
  const { tx, session, staffId } = act;
  const { tenantId } = session;
  const { event, versions, newest, deleted } = await lockEvent(act, { id: eventId });
  if (deleted) refuse('customer_deleted');
  if (event.cancelledAt !== null) refuse('cancelled');
  const columns = columnsOf(content, act, tax);
  const mine = versions.find((one) => one.id === id);
  if (mine !== undefined && isSame(mine, columns)) return REPEAT;
  if (!isSeen(newest, seen)) refuse('changed_meanwhile');
  if (newest.sentAt === null) {
    if (mine?.id !== newest.id) refuse('changed_meanwhile');
    const v = t.versions;
    await tx
      .update(v)
      .set({ ...columns, staffId, revision: newest.revision + 1 })
      .where(and(eq(v.tenantId, tenantId), eq(v.id, id)));
    return SAVED;
  }
  if (mine !== undefined) refuse('id_used');
  if (isSame(newest, columns)) refuse('nothing_changed');
  await insertVersion(act, {
    ...{ tenantId, id, eventId, customerId: event.customerId, number: newest.number + 1 },
    ...{ staffId, ...columns },
  });
  return SAVED;
}

/** Puts the newest version on the customer's page. From here on it stays as it is. */
export async function sendVersion(
  act: Act,
  eventId: string,
  { versionId, seen }: { readonly versionId: string; readonly seen: Seen },
  tax: Tax,
): Promise<Done> {
  const { tx, session, at, staffId } = act;
  const { event, newest, agreed, deleted } = await lockEvent(act, { id: eventId });
  if (deleted) refuse('customer_deleted');
  if (event.cancelledAt !== null) refuse('cancelled');
  if (newest.id !== versionId || !isSeen(newest, seen)) refuse('changed_meanwhile');
  if (newest.sentAt !== null) return REPEAT;
  const today = businessDate(at);
  if (newest.validUntil < today) refuse('valid_in_past');
  // After the event the number of guests may still be put right, but nobody books yesterday.
  if (newest.eventDay < today && agreed === undefined) refuse('day_in_past');
  // It may have been written before the rates or the restaurant's details changed.
  if (!taxClassesOn(today).includes(newest.taxClass)) refuse('tax_ended');
  refuseTax(newest.taxClass, tax);
  const v = t.versions;
  await tx
    .update(v)
    .set({ sentAt: at, sentBy: staffId })
    .where(and(eq(v.tenantId, session.tenantId), eq(v.id, versionId)));
  await act.log({
    action: 'catering.quote_sent',
    recordId: eventId,
    details: { version: newest.number },
  });
  return SAVED;
}

/** For the kitchen. Not part of what the customer agrees to, so it can change at any time. */
export async function setNotes(act: Act, eventId: string, notes: string | null): Promise<Done> {
  const { event, deleted } = await lockEvent(act, { id: eventId });
  if (deleted) refuse('customer_deleted');
  const words = wordsOf(event);
  if (words.notes === notes) return REPEAT;
  if (event.cancelledAt !== null) refuse('cancelled');
  const e = t.events;
  await act.tx
    .update(e)
    .set({ words: writeWords({ ...words, notes }) })
    .where(and(eq(e.tenantId, act.session.tenantId), eq(e.id, eventId)));
  return SAVED;
}

export async function cancelEvent(act: Act, eventId: string, reason: string): Promise<Done> {
  const { event, deleted } = await lockEvent(act, { id: eventId });
  if (event.cancelledAt !== null) return REPEAT;
  const e = t.events;
  await act.tx
    .update(e)
    .set({
      ...{ cancelledAt: act.at, cancelledBy: act.staffId },
      // Nothing new is written about somebody who was deleted.
      ...(deleted ? {} : { words: writeWords({ ...wordsOf(event), cancelReason: reason }) }),
    })
    .where(and(eq(e.tenantId, act.session.tenantId), eq(e.id, eventId)));
  await act.log({ action: 'catering.event_cancelled', recordId: eventId });
  return SAVED;
}

// Money. Staff took it or gave it back themselves, and write it down here.

/** So that Shifts counts it in the drawer. Without Payments nobody counts one. */
async function tellDrawer(
  { payments }: Act,
  cash: Parameters<Act['payments']['recordCash']>[0],
): Promise<void> {
  const told = await payments.recordCash(cash);
  if (!told.ok && told.refusal.reason !== 'not_available') {
    throw new Error(`Payments did not record cash: ${told.refusal.reason}`);
  }
}

export async function addPayment(
  act: Act,
  eventId: string,
  input: z.output<typeof paymentInput>,
): Promise<Done> {
  const { tx, session, at, staffId, deviceId } = act;
  const { tenantId } = session;
  const whole = await lockEvent(act, { id: eventId });
  const { id, kind, amountPaise, way, day } = input;
  const earlier = whole.payments.find((one) => one.id === id);
  if (earlier !== undefined) {
    const same = { ...earlier, kind, amountPaise, way, day };
    return isDeepStrictEqual(earlier, same) ? REPEAT : refuse('id_used');
  }
  if (day > businessDate(at)) refuse('day_to_come');
  if (kind === 'refund') {
    if (amountPaise > whole.paidPaise) refuse('more_than_paid');
  } else {
    if (whole.event.cancelledAt !== null) refuse('cancelled');
    if (whole.agreed === undefined) refuse('not_agreed');
    if (amountPaise > leftOf(whole)) refuse('more_than_left');
  }
  const added = await tx
    .insert(t.payments)
    .values({ tenantId, eventId, ...input, staffId, deviceId })
    .onConflictDoNothing()
    .returning({ id: t.payments.id });
  if (added.length === 0) refuse('id_used');
  // What moved on an earlier day was in the drawer of that day.
  if (way === 'cash' && day === businessDate(at)) {
    await tellDrawer(act, { changeId: id, amountPaise, way: kind === 'refund' ? 'out' : 'in' });
  }
  await act.log({
    action: kind === 'refund' ? 'catering.money_returned' : 'catering.money_taken',
    recordId: eventId,
    details: { amountPaise, way },
  });
  return SAVED;
}

/** An entry that was wrong. It stays, and counts for nothing. */
export async function undoPayment(
  act: Act,
  eventId: string,
  paymentId: string,
  { id, reason }: z.output<typeof undoInput>,
): Promise<Done> {
  const { tx, session, at, staffId, deviceId } = act;
  const { payments, paidPaise } = await lockEvent(act, { id: eventId });
  const wrong = payments.find((one) => one.id === paymentId && one.kind !== 'undo');
  if (wrong === undefined) throw new AppError('NOT_FOUND');
  if (payments.some((one) => one.undoesId === paymentId)) return REPEAT;
  // Some of it was given back already, so it was there.
  if (wrong.kind === 'payment' && paidPaise < wrong.amountPaise) refuse('returned_already');
  const { amountPaise, way } = wrong;
  const added = await tx
    .insert(t.payments)
    .values({
      ...{ tenantId: session.tenantId, id, eventId, kind: 'undo', amountPaise, way, reason },
      ...{ undoesId: paymentId, day: businessDate(at), staffId, deviceId },
    })
    .onConflictDoNothing()
    .returning({ id: t.payments.id });
  if (added.length === 0) refuse('id_used');
  // Nothing happens if it was never in a drawer.
  if (way === 'cash') {
    const back = wrong.kind === 'refund' ? 'in' : 'out';
    await tellDrawer(act, { changeId: id, amountPaise, way: back, undoes: paymentId });
  }
  await act.log({
    action: 'catering.entry_taken_back',
    recordId: eventId,
    details: { amountPaise, way },
  });
  return SAVED;
}
