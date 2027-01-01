import type { TenantSession, Tx } from '@flicker/db';
import { businessDate } from '@flicker/money';
import type { PaymentsCalls } from '@flicker/schemas';
import { AppError } from '@flicker/station';
import type { Activity } from '@flicker/station/activity';
import { getCustomers, holdCustomer } from '@flicker/station/customers';
import { and, asc, eq, inArray } from 'drizzle-orm';
import * as t from '../db/schema';
import { paidOf, stateOf, type EventState } from '../rules';

/** Leaves the transaction, so that a refused change keeps nothing. */
export class Refused extends Error {
  constructor(readonly refusal: { readonly reason: string }) {
    super('The change was refused');
  }
}
export function refuse(reason: string): never {
  throw new Refused({ reason });
}

export interface Ask {
  readonly tx: Tx;
  readonly session: TenantSession;
  readonly at: Date;
}
/** One change by somebody who is signed in, in one transaction. */
export interface Act extends Ask {
  /** Null for an owner who signed in by email. */
  readonly staffId: string | null;
  readonly deviceId: string | null;
  /** In the same transaction, so that the drawer and the event never differ. */
  readonly payments: PaymentsCalls;
  readonly log: (activity: Omit<Activity, 'approvedBy'>) => Promise<void>;
}
export type EventRow = typeof t.events.$inferSelect;
export type VersionRow = typeof t.versions.$inferSelect;
export type AnswerRow = typeof t.answers.$inferSelect;
export type PaymentRow = typeof t.payments.$inferSelect;

// What people typed is kept as one text, because deleting a customer empties one column of a table.
interface Words {
  readonly notes: string | null;
  readonly cancelReason: string | null;
}
interface About {
  readonly title: string;
  readonly place: string;
}
interface Said {
  readonly name: string;
  readonly text: string | null;
}
const read = <T>(text: string | null): T | null => (text === null ? null : (JSON.parse(text) as T));
export const wordsOf = (event: EventRow): Words =>
  read<Words>(event.words) ?? { notes: null, cancelReason: null };
export const aboutOf = (version: VersionRow) => read<About>(version.about);
export const saidOf = (answer: AnswerRow) => read<Said>(answer.said);
export const writeWords = (words: Words): string => JSON.stringify(words);
export const writeAbout = ({ title, place }: About): string => JSON.stringify({ title, place });
export const writeSaid = ({ name, text }: Said): string => JSON.stringify({ name, text });

/** An event with everything that belongs to it. */
export interface Whole {
  readonly event: EventRow;
  /** The oldest first. */
  readonly versions: readonly VersionRow[];
  readonly answers: readonly AnswerRow[];
  readonly payments: readonly PaymentRow[];
  /** The newest that the customer agreed to. This is what will happen. */
  readonly agreed: VersionRow | undefined;
  /** The newest that was sent, which is the only one that can be agreed to. */
  readonly sent: VersionRow | undefined;
  readonly newest: VersionRow;
  /** What is shown for the event: what was agreed, else what was sent, else the draft. */
  readonly current: VersionRow;
  readonly state: EventState;
  readonly paidPaise: number;
}

export async function readEvents(
  { tx, session, at }: Ask,
  ids: readonly string[],
): Promise<Whole[]> {
  if (ids.length === 0) return [];
  const { tenantId } = session;
  const all = [...new Set(ids)];
  const [e, v, a, p] = [t.events, t.versions, t.answers, t.payments];
  const events = await tx
    .select()
    .from(e)
    .where(and(eq(e.tenantId, tenantId), inArray(e.id, all)));
  const versions = await tx
    .select()
    .from(v)
    .where(and(eq(v.tenantId, tenantId), inArray(v.eventId, all)))
    .orderBy(asc(v.number));
  const answers = await tx
    .select()
    .from(a)
    .where(and(eq(a.tenantId, tenantId), inArray(a.eventId, all)))
    .orderBy(asc(a.answeredAt), asc(a.createdAt), asc(a.id));
  const payments = await tx
    .select()
    .from(p)
    .where(and(eq(p.tenantId, tenantId), inArray(p.eventId, all)))
    .orderBy(asc(p.createdAt), asc(p.id));
  const today = businessDate(at);
  return events.map((event) => {
    const mine = {
      versions: versions.filter((one) => one.eventId === event.id),
      answers: answers.filter((one) => one.eventId === event.id),
      payments: payments.filter((one) => one.eventId === event.id),
    };
    const has = (kind: AnswerRow['kind'], version: VersionRow) =>
      mine.answers.some((one) => one.kind === kind && one.versionId === version.id);
    const sent = mine.versions.findLast((one) => one.sentAt !== null);
    const agreed = mine.versions.findLast((one) => has('agreed', one));
    const newest = mine.versions.at(-1);
    if (newest === undefined) throw new Error('An event without a version');
    const state = stateOf({
      isCancelled: event.cancelledAt !== null,
      sent: sent && {
        ...{ day: sent.eventDay, validUntil: sent.validUntil },
        ...{ isAgreed: has('agreed', sent), askedChange: has('change', sent) },
      },
      today,
    });
    const current = agreed ?? sent ?? newest;
    return {
      ...{ event, ...mine, agreed, sent, newest, current, state },
      paidPaise: paidOf(mine.payments),
    };
  });
}

export async function readEvent(ask: Ask, eventId: string): Promise<Whole> {
  const [whole] = await readEvents(ask, [eventId]);
  if (whole === undefined) throw new AppError('NOT_FOUND');
  return whole;
}

/**
 * The event, kept from every other change until this one is saved. The customer is held first, so that
 * nothing is written about somebody who is being deleted. `deleted` says that they are already.
 */
export async function lockEvent(
  ask: Ask,
  ref: { readonly id: string } | { readonly code: string },
): Promise<Whole & { readonly deleted: boolean }> {
  const { tx, session } = ask;
  const e = t.events;
  const which = and(
    eq(e.tenantId, session.tenantId),
    'id' in ref ? eq(e.id, ref.id) : eq(e.code, ref.code),
  );
  const [found] = await tx.select({ customerId: e.customerId }).from(e).where(which);
  if (found === undefined) throw new AppError('NOT_FOUND');
  let deleted = false;
  try {
    await holdCustomer(tx, session.tenantId, found.customerId);
  } catch (err) {
    if (!(err instanceof AppError && err.code === 'NOT_FOUND')) throw err;
    deleted = true;
  }
  const [locked] = await tx.select({ id: e.id }).from(e).where(which).for('update');
  if (locked === undefined) throw new AppError('NOT_FOUND');
  return { ...(await readEvent(ask, locked.id)), deleted };
}

/** In a list: no prices of single dishes, no place and nothing the customer wrote. */
export async function viewList(ask: Ask, wholes: readonly Whole[]) {
  const people = await getCustomers(ask.tx, ask.session.tenantId, [
    ...new Set(wholes.map((one) => one.event.customerId)),
  ]);
  const names = new Map(people.map((one) => [one.id, one.name]));
  return [...wholes]
    .sort(
      (a, b) =>
        a.current.eventDay.localeCompare(b.current.eventDay) ||
        a.current.eventMinute - b.current.eventMinute ||
        a.event.id.localeCompare(b.event.id),
    )
    .map((one) => ({
      id: one.event.id,
      title: aboutOf(one.current)?.title ?? null,
      customer: names.get(one.event.customerId) ?? null,
      day: one.current.eventDay,
      minute: one.current.eventMinute,
      guests: one.current.guests,
      state: one.state,
      booked: one.agreed !== undefined && one.event.cancelledAt === null,
      totalPaise: one.current.totalPaise,
      leftPaise: leftOf(one),
    }));
}
export type ListedEvent = Awaited<ReturnType<typeof viewList>>[number];

/** Agreed total less payments. Nothing is owed before the customer agreed, or once it is cancelled. */
export const leftOf = ({ event, agreed, paidPaise }: Whole): number =>
  event.cancelledAt === null && agreed !== undefined ? agreed.totalPaise - paidPaise : 0;

export function viewVersion(version: VersionRow) {
  const about = aboutOf(version);
  return {
    id: version.id,
    number: version.number,
    title: about?.title ?? null,
    place: about?.place ?? null,
    day: version.eventDay,
    minute: version.eventMinute,
    guests: version.guests,
    lines: version.lines,
    terms: version.terms,
    validUntil: version.validUntil,
    taxClass: version.taxClass,
    subtotalPaise: version.subtotalPaise,
    cgstPaise: version.cgstPaise,
    sgstPaise: version.sgstPaise,
    roundOffPaise: version.roundOffPaise,
    totalPaise: version.totalPaise,
  };
}
export type VersionView = ReturnType<typeof viewVersion>;

/** Everything about one event, for whoever may see customers. */
export async function viewEvent(ask: Ask, whole: Whole, sameDay: readonly Whole[]) {
  const { event, versions, answers, payments, agreed } = whole;
  const [person] = await getCustomers(ask.tx, ask.session.tenantId, [event.customerId]);
  const undone = new Map(payments.map((one) => [one.undoesId, one.reason]));
  const words = wordsOf(event);
  return {
    id: event.id,
    customer: {
      id: event.customerId,
      name: person?.name ?? null,
      deleted: person?.deleted ?? true,
      hasPhone: person?.hasPhone ?? false,
    },
    state: whole.state,
    notes: words.notes,
    cancelled:
      event.cancelledAt === null
        ? null
        : { at: event.cancelledAt.toISOString(), reason: words.cancelReason },
    versions: versions.map((one) => ({
      ...viewVersion(one),
      revision: one.revision,
      sentAt: one.sentAt?.toISOString() ?? null,
      answers: answers
        .filter((answer) => answer.versionId === one.id)
        .map((answer) => ({
          id: answer.id,
          kind: answer.kind,
          at: answer.answeredAt.toISOString(),
          name: saidOf(answer)?.name ?? null,
          text: saidOf(answer)?.text ?? null,
        })),
    })),
    agreedId: agreed?.id ?? null,
    sentId: whole.sent?.id ?? null,
    payments: payments
      .filter((one) => one.kind !== 'undo')
      .map((one) => ({
        ...{ id: one.id, kind: one.kind, amountPaise: one.amountPaise, way: one.way, day: one.day },
        undone: undone.get(one.id) ?? null,
      })),
    paidPaise: whole.paidPaise,
    leftPaise: leftOf(whole),
    /** Others on the day of this event. */
    sameDay: await viewList(ask, sameDay),
  };
}
export type EventView = Awaited<ReturnType<typeof viewEvent>>;
export type PaymentView = EventView['payments'][number];

/** For the kitchen and whoever goes there: no price, no customer and no number. */
export const viewSheet = ({ event, current, newest, sent }: Whole) => ({
  id: event.id,
  title: aboutOf(current)?.title ?? null,
  place: aboutOf(current)?.place ?? null,
  day: current.eventDay,
  minute: current.eventMinute,
  guests: current.guests,
  lines: current.lines.map(({ name, note, count }) => ({ name, note, count })),
  notes: wordsOf(event).notes,
  /** A newer version waits for the customer, so this may still change. */
  mayChange: newest.id !== current.id || sent?.id !== current.id,
});
export type Sheet = ReturnType<typeof viewSheet>;
