import type { TenantSession, Tx } from '@flicker/db';
import { lockSittings } from '@flicker/dock-sdk';
import {
  MAX_LINES,
  type CallInput,
  type Channel,
  type OrderLine,
  type OrderPlace,
  type OrderStage,
  type qrCalls,
  type QrCalls,
  type TablesCalls,
} from '@flicker/schemas';
import type { Activity } from '@flicker/station/activity';
import { sendEvent } from '@flicker/station/events';
import { tellScreens } from '@flicker/station/live';
import { AppError } from '@flicker/station';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import * as t from '../db/schema';
import type { PaidMethod } from '../offline-bodies';
import { ordersManifest } from '../manifest';
import type { OfflineCancel } from '../offline-bodies';
import { amountPaise } from './input';
import { claimNumber, keepNumber } from './numbers';
import {
  areSameLines,
  FINISHED,
  fromDevice,
  IN_KITCHEN,
  isPaid,
  isSameLine,
  mayStep,
  paidPaise,
  type SentLine,
  type TokenNumber,
} from './rules';
import { tellDiners } from './watch';
import { findOrder, hasEnded, isOpen, lockOrder, refuse, type Order } from './store';

type EventType = (typeof ordersManifest)['events']['sends'][number];

/** One change to one order, whoever asked for it and however it arrived. */
export interface Act {
  readonly tx: Tx;
  readonly session: TenantSession;
  /** The same one when it is sent again. */
  readonly changeId: string;
  /** When the person did it. Offline that was earlier than now. */
  readonly at: Date;
  readonly source: t.OrderSource;
  readonly staffId: string | null;
  readonly deviceId: string | null;
  readonly offline: boolean;
  /** Left out when Tables cannot be asked. */
  readonly tables?: Pick<TablesCalls, 'readSitting' | 'openSitting'>;
  /**
   * Set when staff do it here. An order that came by QR takes no dish before its guests say yes. Left
   * out when QR ordering itself brings what they said yes to.
   */
  readonly guests?: Pick<QrCalls, 'readQuestions' | 'askGuests'>;
  /** Off, no phone can answer, so nobody is asked. */
  readonly qrIsOn?: boolean;
  /** Adds to the activity log for the person. There is none for diners and events. */
  readonly log: (activity: Omit<Activity, 'approvedBy'>, approvedBy?: string) => Promise<void>;
}

/** Says who allowed it, refuses with `needs_approval`, or answers undefined if nobody else had to. */
export type Approve = (about: {
  readonly recordId: string;
  readonly amountPaise: number;
}) => Promise<string | undefined>;

/** Nobody may take a practice order in the activity log for real money. */
const logged = ({ row }: Order, what: 'line_cancelled' | 'cancelled' | 'marked_paid') =>
  row.practice ? (`orders.practice_${what}` as const) : (`orders.${what}` as const);

const by = ({ staffId, deviceId }: Act) => ({ staffId, deviceId });

const tell = (act: Act, order: Order, type: EventType) =>
  sendEvent(act.tx, act.session, ordersManifest, {
    type,
    recordId: order.row.id,
    changeId: act.changeId,
  });

/**
 * `left`: they are gone, and a manager lets it be saved all the same. `practice`: whether
 * Tables says that the party is there to try things out. Missing when Tables could not say.
 */
export type PlaceNow = OrderPlace & { readonly left?: true; readonly practice?: boolean };

/**
 * Where the party is now, or a refusal if it has left. Call it before locking any order: whoever
 * frees a table holds the sitting while asking about its orders (D-019).
 */
export async function confirmPlace(
  act: Act,
  place: OrderPlace,
  { allowClosedTable = false }: { readonly allowClosedTable?: boolean } = {},
): Promise<PlaceNow> {
  const { tx, session, tables } = act;
  // A manager accepts what was ordered before the party left.
  const mayHaveLeft = act.offline && allowClosedTable;
  let { sittingId } = place;
  // After a merge the answer names another sitting, which may be merged or freed just now too.
  for (let round = 0; round < 5; round++) {
    await lockSittings(tx, session, [sittingId]);
    if (place.kind === 'table' && tables !== undefined) {
      const answer = await tables.readSitting({ by: { kind: 'sitting', sittingId } });
      if (answer.ok) {
        const { sitting } = answer.value;
        const practice = sitting === null ? {} : { practice: sitting.practice === true };
        if (sitting === null || sitting.endedAt !== null) {
          if (!mayHaveLeft) refuse('table_closed');
          return { ...place, sittingId: sitting?.sittingId ?? sittingId, left: true, ...practice };
        }
        if (sitting.sittingId !== sittingId) {
          sittingId = sitting.sittingId;
          continue;
        }
        const [main] = sitting.tables;
        if (main === undefined) refuse('table_closed');
        return { kind: 'table', placeId: main.tableId, name: main.name, sittingId, ...practice };
      }
      const { reason } = answer.refusal;
      if (reason === 'not_allowed') throw new AppError('FORBIDDEN');
      if (reason === 'not_found') {
        if (!mayHaveLeft) refuse('table_closed');
        return { ...place, sittingId, left: true };
      }
      // Tables is not approved any more. What it said before is all there is.
    }
    if (await hasEnded(tx, session, sittingId)) {
      if (!mayHaveLeft) refuse('table_closed');
      return { ...place, sittingId, left: true };
    }
    return { ...place, sittingId };
  }
  throw new AppError('SERVICE_UNAVAILABLE');
}

async function saveLines(
  act: Act,
  orderId: string,
  addedWith: string,
  from: number,
  added: readonly OrderLine[],
): Promise<void> {
  const { tx, session, at } = act;
  const saved = await tx
    .insert(t.lines)
    .values(
      added.map((line, i) => ({
        tenantId: session.tenantId,
        id: line.lineId,
        orderId,
        position: from + i + 1,
        addedWith,
        itemId: line.itemId,
        categoryId: line.categoryId,
        name: line.name,
        variantName: line.variantName,
        choices: line.choices,
        parts: line.parts,
        unit: line.amount.unit,
        quantity: line.amount.unit === 'piece' ? line.amount.count : line.amount.grams,
        unitPaise: line.unitPaise,
        linePaise: line.linePaise,
        taxClass: line.taxClass,
        note: line.note,
        course: line.course,
        hold: line.hold,
        ...by(act),
        addedAt: at,
        madeOffline: act.offline,
      })),
    )
    .onConflictDoNothing()
    .returning({ id: t.lines.id });
  // A line belongs to one order for ever.
  if (saved.length !== added.length) refuse('id_used');
}

async function reach(act: Act, order: Order, stage: OrderStage, id?: string): Promise<void> {
  const { tx, session } = act;
  await tx
    .update(t.orders)
    .set({ stage })
    .where(and(eq(t.orders.tenantId, session.tenantId), eq(t.orders.id, order.row.id)));
  await addStage(act, order.row.id, stage, id);
}

const addStage = (act: Act, orderId: string, stage: OrderStage, id?: string) =>
  act.tx.insert(t.stages).values({
    tenantId: act.session.tenantId,
    ...(id === undefined ? {} : { id }),
    orderId,
    stage,
    ...by(act),
    reachedAt: act.at,
  });

/** After any change: closes the order if nothing is left to do, and tells docks and screens. */
async function finish(
  act: Act,
  before: Order | undefined,
  id: string,
  { reopens = false }: { readonly reopens?: boolean } = {},
): Promise<Order> {
  const { tx, session } = act;
  const order = await findOrder(tx, session, id);
  if (order === undefined) throw new Error('The order that was just saved is not there');
  if (!amountPaise.safeParse(order.totalPaise).success) refuse('total_too_large');
  const { stage, closedAt } = order.row;
  const wasDraft = before?.row.stage === 'draft';
  if (
    stage !== 'draft' &&
    // Nothing is left to pay for, whatever was paid before.
    stage !== 'cancelled' &&
    isPaid(order) &&
    (before === undefined || wasDraft || !isPaid(before))
  ) {
    await tell(act, order, 'orders.order.marked_paid');
  }
  const closes = closedAt === null && !isOpen(order);
  const opens = closedAt !== null && reopens && isOpen(order);
  const [row = order.row] = await tx
    .update(t.orders)
    .set({
      updatedAt: sql`now()`,
      ...(closes ? { closedAt: sql`now()` } : opens ? { closedAt: null } : {}),
    })
    .where(and(eq(t.orders.tenantId, session.tenantId), eq(t.orders.id, id)))
    .returning();
  tellScreens(session, ordersManifest, id);
  await tellDiners(tx, session, id);
  return { ...order, row };
}

export interface SentOrder {
  readonly orderId: string;
  readonly channel: Channel;
  readonly place: Pick<OrderPlace, 'kind'> | null;
  readonly phone: { readonly customerId: string | null; readonly pickupAt: string | null } | null;
  readonly note: string | null;
  readonly draft: boolean;
  /** From this dock's own screens, or from a practice code. For a table, Tables decides if it can. */
  readonly practice?: boolean;
  readonly lines: readonly SentLine[];
}

export interface Beginning extends SentOrder {
  readonly place: PlaceNow | null;
  readonly lines: readonly OrderLine[];
  readonly remindAt: string | null;
  readonly token: TokenNumber | null;
  /** Someone has already accepted it, or it was already made, so it does not wait for payment. */
  readonly accepted: boolean;
  /** When the guest sent it, if that was earlier. A later time than now is not used. */
  readonly begunAt?: Date | null;
}
export interface PayRules {
  readonly counterPayFirst: boolean;
  readonly kitchenAfterPayment: boolean;
}

const samePhone = (sent: SentOrder['phone'], row: Order['row']): boolean => {
  if (sent === null) return !row.phoned && row.customerId === null && row.pickupAt === null;
  const samePickup =
    sent.pickupAt === null
      ? row.pickupAt === null
      : row.pickupAt !== null && new Date(sent.pickupAt).getTime() === row.pickupAt.getTime();
  return row.phoned && row.customerId === sent.customerId && samePickup;
};

async function startedAsDraft(
  { tx, session }: Pick<Act, 'tx' | 'session'>,
  orderId: string,
): Promise<boolean> {
  const [row] = await tx
    .select({ id: t.stages.id })
    .from(t.stages)
    .where(
      and(
        eq(t.stages.tenantId, session.tenantId),
        eq(t.stages.orderId, orderId),
        eq(t.stages.stage, 'draft'),
      ),
    )
    .limit(1);
  return row !== undefined;
}

const asSaved = ({ offline }: Pick<Act, 'offline'>, lines: readonly SentLine[]) =>
  offline ? lines.map(fromDevice) : lines;

/**
 * The order that is already there, if the same one was sent before, by this device or another. An
 * order id that was used for something else is refused.
 */
export async function findSent(
  act: Pick<Act, 'tx' | 'session' | 'offline'>,
  sent: SentOrder,
): Promise<Order | undefined> {
  const order = await findOrder(act.tx, act.session, sent.orderId);
  if (order === undefined) return undefined;
  const { row } = order;
  const wasDraft = row.stage === 'draft' || (await startedAsDraft(act, sent.orderId));
  if (
    wasDraft !== sent.draft ||
    row.channel !== sent.channel ||
    (sent.place === null && row.practice !== (sent.practice ?? false)) ||
    row.note !== sent.note ||
    // Not which table: the party may have moved since, or sat there under another sitting.
    sent.place?.kind !== order.place?.kind ||
    !samePhone(sent.phone, row) ||
    !areSameLines(asSaved(act, sent.lines), order.firstLines)
  ) {
    refuse('id_used');
  }
  return order;
}

/** Whoever begins an order under one of these ids takes turns. In one order, so nobody waits in a ring. */
export async function lockOrderIds(
  tx: Tx,
  { tenantId }: TenantSession,
  ids: readonly string[],
): Promise<void> {
  for (const id of [...new Set(ids)].sort()) {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${`order:${tenantId}:${id}`}, 0))`,
    );
  }
}

/**
 * Whether a customer pays before the food is made. Never at a table, on the phone or for a delivery,
 * which may be paid at the door.
 */
function paysFirst(
  order: { atTable: boolean; phoned: boolean; channel: Channel },
  rules: PayRules,
): boolean {
  if (order.channel === 'delivery') return false;
  return rules.counterPayFirst && !order.atTable && !order.phoned;
}

/** Call `confirmPlace` first if it has a place. */
export async function beginOrder(
  act: Act,
  start: Beginning,
  rules: PayRules,
): Promise<{ order: Order; repeat: boolean; tokenDoubtful: boolean }> {
  const { tx, session, at } = act;
  const { place, phone, draft } = start;
  // The table decides, whatever the sender says: a practice party's food is never counted, and what a
  // real party eats always is. The sender is asked only when Tables does not know the party any more.
  const practice = place?.practice ?? start.practice === true;
  // The same order may come from two sides at once. The second waits here and finds the first.
  await lockOrderIds(tx, session, [start.orderId]);
  const earlier = await findSent(act, start);
  if (earlier !== undefined) return { order: earlier, repeat: true, tokenDoubtful: false };

  const payFirst =
    !draft &&
    !start.accepted &&
    paysFirst({ atTable: place !== null, phoned: phone !== null, channel: start.channel }, rules);
  const stage = draft ? 'draft' : payFirst && rules.kitchenAfterPayment ? 'waiting' : 'accepted';

  let number: TokenNumber | null = null;
  let doubtful = false;
  if (!draft && place === null && !practice) {
    if (act.offline) {
      number = start.token;
      if (number !== null) ({ doubtful } = await keepNumber(tx, session, number));
    } else {
      // Only this dock's own screens know the numbers of their device.
      const deviceId = start.accepted ? null : act.deviceId;
      number = await claimNumber(tx, session, start.token, { deviceId, at });
    }
  }
  await tx.insert(t.orders).values({
    tenantId: session.tenantId,
    id: start.orderId,
    channel: start.channel,
    phoned: phone !== null,
    customerId: phone?.customerId ?? null,
    pickupAt: phone?.pickupAt != null ? new Date(phone.pickupAt) : null,
    remindAt: start.remindAt !== null ? new Date(start.remindAt) : null,
    placeKind: place?.kind ?? null,
    placeId: place?.placeId ?? null,
    placeName: place?.name ?? null,
    sittingId: place?.sittingId ?? null,
    staysOpen: place?.left === true,
    note: start.note,
    stage,
    payFirst,
    ...numberColumns(number),
    numberDoubtful: doubtful,
    source: act.source,
    madeOffline: act.offline,
    practice,
    ...by(act),
    placedAt: at,
    begunAt: start.begunAt ?? null,
  });
  await saveLines(act, start.orderId, start.orderId, 0, start.lines);
  await addStage(act, start.orderId, stage);
  const order = await finish(act, undefined, start.orderId);
  if (stage === 'accepted') await tell(act, order, 'orders.order.accepted');
  return { order, repeat: false, tokenDoubtful: doubtful };
}

const numberColumns = (n: TokenNumber | null) => ({
  numberDay: n?.day ?? null,
  numberLetter: n?.letter ?? null,
  number: n?.number ?? null,
});

/** Sends a held order. The prices stay as they were when it was taken. */
export async function placeDraft(
  act: Act,
  orderId: string,
  token: TokenNumber | null,
  rules: PayRules,
): Promise<{ order: Order; repeat: boolean }> {
  const { tx, session, at } = act;
  // First, so that a repeat is a yes even when the table is free by now.
  const seen = await findOrder(tx, session, orderId);
  if (seen === undefined) refuse('not_found');
  if (seen.row.stage === 'cancelled') refuse('order_closed');
  if (seen.row.stage !== 'draft') return { order: seen, repeat: true };

  const place = await placeNow(act, orderId);
  const order = await lockOrder(tx, session, orderId);
  const { row } = order;
  if (row.stage === 'cancelled') refuse('order_closed');
  if (row.stage !== 'draft') return { order, repeat: true };
  if (place !== null && token !== null) refuse('no_token_at_table');

  await savePlace(act, order, place);
  const payFirst = paysFirst(
    { atTable: place !== null, phoned: row.phoned, channel: row.channel },
    rules,
  );
  const number =
    place === null ? await claimNumber(tx, session, token, { deviceId: act.deviceId, at }) : null;
  await tx
    .update(t.orders)
    .set({ payFirst, ...numberColumns(number), placedAt: at })
    .where(and(eq(t.orders.tenantId, session.tenantId), eq(t.orders.id, orderId)));
  const stage = payFirst && rules.kitchenAfterPayment && !isPaid(order) ? 'waiting' : 'accepted';
  await reach(act, order, stage);
  const placed = await finish(act, order, orderId);
  if (stage === 'accepted') await tell(act, placed, 'orders.order.accepted');
  return { order: placed, repeat: false };
}

/** Locks the order's sitting and says where the party is. Null when it has no table. */
async function placeNow(
  act: Act,
  orderId: string,
  options: { readonly allowClosedTable?: boolean } = {},
): Promise<PlaceNow | null> {
  const order = await findOrder(act.tx, act.session, orderId);
  if (order === undefined) refuse('not_found');
  // Nothing will be saved on it, so whether the table is free by now does not matter.
  if (order.place === null || FINISHED.has(order.row.stage)) return order.place;
  return confirmPlace(act, order.place, options);
}

/** The party moved, and the message about it has not arrived here yet. */
async function savePlace(act: Act, order: Order, place: OrderPlace | null): Promise<boolean> {
  if (place === null || order.place === null) return false;
  if (
    order.place.placeId === place.placeId &&
    order.place.sittingId === place.sittingId &&
    order.place.name === place.name
  ) {
    return false;
  }
  await act.tx
    .update(t.orders)
    .set({ placeId: place.placeId, placeName: place.name, sittingId: place.sittingId })
    .where(and(eq(t.orders.tenantId, act.session.tenantId), eq(t.orders.id, order.row.id)));
  if (order.row.stage !== 'draft') await tell(act, order, 'orders.order.moved');
  return true;
}

/**
 * Locks every sitting of a party that was joined, in one call. QR ordering and the guests' phones lock
 * the same ones in the same order, so nobody waits in a ring (D-019).
 */
async function lockParty({ tx, session, tables }: Act, place: OrderPlace | null): Promise<void> {
  if (place?.kind !== 'table' || tables === undefined) return;
  const { sittingId } = place;
  const answer = await tables.readSitting({ by: { kind: 'sitting', sittingId } });
  // What a refusal means is up to `confirmPlace`, which asks again under the lock.
  const sitting = answer.ok ? answer.value.sitting : null;
  if (sitting === null) return;
  await lockSittings(tx, session, [sittingId, sitting.sittingId, ...sitting.mergedSittingIds]);
}

/** What was chosen of an item with sizes or extras, by id. */
export type Picked = CallInput<typeof qrCalls.askGuests>['picked'];

/**
 * An order that came by QR: its guests are asked, and nothing goes on it now. Answers undefined when
 * nobody has to be asked. The sitting is locked, so two copies of one change take turns here.
 */
async function askGuests(
  act: Act,
  order: Order,
  sent: readonly SentLine[],
  makeLines: () => Promise<readonly OrderLine[]>,
  { picked, accepted }: { readonly picked: Picked; readonly accepted: boolean },
): Promise<{ repeat: boolean } | undefined> {
  const { guests, changeId } = act;
  const orderId = order.row.id;
  // Whoever ordered by QR sits somewhere.
  if (guests === undefined || order.place === null) return undefined;
  const read = await guests.readQuestions({ orderIds: [orderId] });
  const questions = read.ok ? read.value.orders[0]?.questions : undefined;
  if (questions === undefined) return undefined;

  // Sent before, by this device or another, whatever they said to it since.
  const ids = new Set(sent.map((l) => l.lineId));
  const earlier = questions.find((q) => q.lines.some((l) => ids.has(l.lineId)));
  if (earlier !== undefined) {
    const same = sent.every((s) => earlier.lines.some((l) => isSameLine(s, l)));
    if (!same) refuse('id_used');
    return { repeat: true };
  }
  if (questions.some((q) => q.changeId === changeId) || changeId === orderId) refuse('id_used');
  if (FINISHED.has(order.row.stage)) refuse('order_closed');
  const waiting = questions.flatMap((q) => (q.status === 'waiting' ? q.lines : []));
  if (order.lines.length + waiting.length + sent.length > MAX_LINES) refuse('order_full');
  if (isPaid(order)) {
    // Made without internet, and a manager let it through: the food may be eaten by now.
    if (accepted || act.qrIsOn !== true) return undefined;
    // Theirs is settled. What they want now is another order.
    refuse('order_paid');
  }

  const lines = await makeLines();
  const asked = await guests.askGuests({ changeId, orderId, lines: [...lines], picked });
  if (asked.ok) {
    // QR ordering has its record locked now. If the order was paid or finished until here, it may have
    // heard so before there was a question to close. From here on it hears so after this is saved.
    const now = await findOrder(act.tx, act.session, orderId);
    if (now === undefined) refuse('not_found');
    if (FINISHED.has(now.row.stage)) refuse('order_closed');
    if (isPaid(now)) refuse('order_paid');
    tellScreens(act.session, ordersManifest, orderId);
    return { repeat: false };
  }
  const { reason } = asked.refusal;
  if (reason === 'not_allowed') throw new AppError('FORBIDDEN');
  // Switched off: no phone can answer, so staff add it as they do everywhere else.
  if (reason === 'not_available' || reason === 'not_found') return undefined;
  refuse(reason);
}

/**
 * Adds lines and changes none. `makeLines` works out the prices, and is not asked when the same
 * lines are already there.
 */
export async function addLines(
  act: Act,
  orderId: string,
  sent: readonly SentLine[],
  makeLines: (order: Order) => Promise<readonly OrderLine[]>,
  {
    accepted = false,
    picked = [],
  }: {
    /** Made without internet, and a manager let it through. */
    readonly accepted?: boolean;
    readonly picked?: Picked;
  } = {},
): Promise<{ order: Order; repeat: boolean }> {
  const { tx, session } = act;
  const asked = asSaved(act, sent);
  const already = async (order: Order): Promise<boolean> => {
    const known = asked.map((s) => order.lines.find((l) => l.lineId === s.lineId));
    if (known.every((l) => l === undefined)) return false;
    if (!asked.every((s, i) => known[i] !== undefined && isSameLine(s, known[i])))
      refuse('id_used');
    return true;
  };
  // First, so that a repeat is a yes even when the table is free by now.
  const seen = await findOrder(tx, session, orderId);
  if (seen === undefined) refuse('not_found');
  if (await already(seen)) return { order: seen, repeat: true };

  if (act.guests !== undefined) await lockParty(act, seen.place);
  const place = await placeNow(act, orderId, { allowClosedTable: accepted });
  // Guests who left cannot answer: a manager did, by accepting it.
  if (place?.left !== true) {
    // Read again now that the sitting is locked. The order itself is not locked yet, because QR
    // ordering locks its own record of it first, and then this one.
    const current = await findOrder(tx, session, orderId);
    if (current === undefined) refuse('not_found');
    if (await already(current)) return { order: current, repeat: true };
    const waits = await askGuests(act, current, asked, () => makeLines(current), {
      picked,
      accepted,
    });
    if (waits !== undefined) return { order: current, ...waits };
  }
  const order = await lockOrder(tx, session, orderId);
  if (await already(order)) return { order, repeat: true };
  const { stage } = order.row;
  if (FINISHED.has(stage)) refuse('order_closed');
  if (order.lines.length + sent.length > MAX_LINES) refuse('order_full');
  // The lines an order began with are known by its own id.
  if (act.changeId === orderId) refuse('id_used');

  await savePlace(act, order, place);
  if (place?.left === true) {
    await tx
      .update(t.orders)
      .set({ staysOpen: true })
      .where(and(eq(t.orders.tenantId, session.tenantId), eq(t.orders.id, orderId)));
  }
  await saveLines(act, orderId, act.changeId, order.lines.length, await makeLines(order));
  // The new lines still have to be made, so the whole order is not ready.
  if (stage === 'ready') await reach(act, order, 'preparing');
  // Lines that a manager accepts after the party left still have to be paid, so staff must see them.
  const now = await finish(act, order, orderId, { reopens: true });
  // Before it is accepted no other dock has it. They then get all of it.
  if (IN_KITCHEN.has(stage)) await tell(act, now, 'orders.order.lines_added');
  if (stage === 'ready') await tell(act, now, 'orders.order.stage_changed');
  return { order: now, repeat: false };
}

async function cancel(
  act: Act,
  order: Order,
  lineIds: readonly string[],
  reason: string,
  approvedBy: string | undefined,
): Promise<Order> {
  const { tx, session, at } = act;
  await tx.insert(t.cancelledLines).values(
    lineIds.map((lineId) => ({
      tenantId: session.tenantId,
      orderId: order.row.id,
      lineId,
      reason,
      ...by(act),
      approvedBy: approvedBy ?? null,
      cancelledAt: at,
    })),
  );
  const nothingLeft = order.lines.every((l) => l.cancelled !== null || lineIds.includes(l.lineId));
  const remainingPaise = order.lines.reduce(
    (sum, l) => sum + (l.cancelled === null && !lineIds.includes(l.lineId) ? l.linePaise : 0),
    0,
  );
  const accepts =
    order.row.stage === 'waiting' &&
    !nothingLeft &&
    isPaid({ totalPaise: remainingPaise, marks: order.marks });
  if (nothingLeft) await reach(act, order, 'cancelled');
  else if (accepts) await reach(act, order, 'accepted');
  const now = await finish(act, order, order.row.id);
  if (IN_KITCHEN.has(order.row.stage)) {
    await tell(act, now, 'orders.order.line_cancelled');
    if (nothingLeft) await tell(act, now, 'orders.order.cancelled');
  } else if (accepts) {
    await tell(act, now, 'orders.order.accepted');
  }
  return now;
}

/** Adds a record that this line is not wanted. The last one takes the order with it. */
export async function cancelLine(
  act: Act,
  { orderId, lineId, reason }: { orderId: string; lineId: string; reason: string },
  approve: Approve,
): Promise<{ order: Order; repeat: boolean }> {
  const order = await lockOrder(act.tx, act.session, orderId);
  const line = order.lines.find((l) => l.lineId === lineId);
  if (line === undefined) refuse('not_found');
  if (line.cancelled !== null) return { order, repeat: true };
  const { stage } = order.row;
  if (FINISHED.has(stage)) refuse('order_closed');
  const { linePaise } = line;
  const approvedBy = IN_KITCHEN.has(stage)
    ? await approve({ recordId: lineId, amountPaise: linePaise })
    : undefined;
  const now = await cancel(act, order, [lineId], reason, approvedBy);
  if (stage !== 'draft') {
    await act.log(
      {
        action: logged(order, 'line_cancelled'),
        recordId: orderId,
        amountPaise: linePaise,
        details: { line: lineId, stage },
      },
      approvedBy,
    );
  }
  return { order: now, repeat: false };
}

/** Cancels every line that is left, with one reason and one approval for the whole amount. */
export async function cancelOrder(
  act: Act,
  { orderId, reason }: { orderId: string; reason: string },
  approve: Approve,
): Promise<{ order: Order; repeat: boolean }> {
  const order = await lockOrder(act.tx, act.session, orderId);
  const { stage } = order.row;
  if (stage === 'cancelled') return { order, repeat: true };
  if (FINISHED.has(stage)) refuse('order_closed');
  const { totalPaise } = order;
  const approvedBy = IN_KITCHEN.has(stage)
    ? await approve({ recordId: orderId, amountPaise: totalPaise })
    : undefined;
  const left = order.lines.filter((l) => l.cancelled === null).map((l) => l.lineId);
  const now = await cancel(act, order, left, reason, approvedBy);
  if (stage !== 'draft') {
    await act.log(
      {
        action: logged(order, 'cancelled'),
        recordId: orderId,
        amountPaise: totalPaise,
        details: { lines: left.length, stage },
      },
      approvedBy,
    );
  }
  return { order: now, repeat: false };
}

/**
 * Cancels the lines that a device named while it had no internet. What others added since stays, and
 * `review` says so when the whole order was meant.
 */
export async function cancelSeen(
  act: Act,
  { orderId, lineIds, all, reason, amountPaise: seenPaise }: OfflineCancel,
  approve: Approve,
): Promise<{ review?: string }> {
  const order = await lockOrder(act.tx, act.session, orderId);
  const named = order.lines.filter((l) => lineIds.includes(l.lineId));
  if (named.length !== lineIds.length) refuse('not_found');
  const wanted = order.lines.some((l) => l.cancelled === null && !lineIds.includes(l.lineId));
  const review = all && wanted ? { review: 'cancelled_partly' } : {};
  // The amount is what a manager allowed, so it has to be true. Lines never change their price.
  if (named.reduce((sum, l) => sum + l.linePaise, 0) !== seenPaise) refuse('total_changed');
  const left = named.filter((l) => l.cancelled === null);
  if (left.length === 0) return review;
  const { stage } = order.row;
  if (FINISHED.has(stage)) refuse('order_closed');
  const approvedBy = IN_KITCHEN.has(stage)
    ? await approve({ recordId: act.changeId, amountPaise: seenPaise })
    : undefined;
  const ids = left.map((l) => l.lineId);
  await cancel(act, order, ids, reason, approvedBy);
  if (stage !== 'draft') {
    const [line] = ids;
    const one = !all && ids.length === 1 && line !== undefined;
    await act.log(
      {
        action: logged(order, one ? 'line_cancelled' : 'cancelled'),
        recordId: orderId,
        amountPaise: left.reduce((sum, l) => sum + l.linePaise, 0),
        details: { ...(one ? { line } : { lines: ids.length }), stage },
      },
      approvedBy,
    );
  }
  return review;
}

/**
 * Staff say that the customer paid at the counter. `seenPaise` is the amount on their screen, which
 * is what they took. A paid order that waited for it is accepted.
 *
 * Offline, money that was really taken is always kept, and `review` says what staff should look at.
 */
export async function markPaid(
  act: Act,
  { orderId, seenPaise, method }: { orderId: string; seenPaise: number; method?: PaidMethod },
): Promise<{ order: Order; repeat: boolean; review?: string }> {
  const { tx, session } = act;
  const order = await lockOrder(tx, session, orderId);
  const { stage } = order.row;
  const existingIndex = order.marks.findIndex((m) => m.id === act.changeId);
  if (existingIndex !== -1) {
    const existing = order.marks[existingIndex];
    const priorPaise = order.marks
      .slice(0, existingIndex)
      .reduce((sum, m) => sum + m.amountPaise, 0);
    const matches =
      existing !== undefined &&
      (existing.amountPaise === seenPaise ||
        (!act.offline && priorPaise + existing.amountPaise === seenPaise));
    if (!matches) refuse('id_used');
    return { order, repeat: true };
  }
  const due = order.totalPaise - paidPaise(order);
  let review: string | undefined;
  if (isPaid(order)) review = 'paid_twice';
  else if (stage === 'cancelled') review = 'paid_cancelled';
  else if (act.offline ? seenPaise !== due : seenPaise !== order.totalPaise)
    review = 'other_amount';
  if (!act.offline) {
    if (stage === 'draft') refuse('not_placed');
    if (review === 'paid_twice') return { order, repeat: true };
    if (review === 'paid_cancelled') refuse('order_closed');
    if (review === 'other_amount') refuse('total_changed', { totalPaise: order.totalPaise });
  }
  const amount = act.offline ? seenPaise : due;
  const { order: now } = await addMark(act, order, amount, method);
  return { order: now, repeat: false, ...(review !== undefined ? { review } : {}) };
}

/** Money for an order. One that waited for it is accepted once it is all there. */
async function addMark(
  act: Act,
  order: Order,
  amount: number,
  method: PaidMethod | undefined,
): Promise<{ order: Order }> {
  const { tx, session, at } = act;
  const { id: orderId, stage } = order.row;
  const saved = await tx
    .insert(t.paidMarks)
    .values({
      tenantId: session.tenantId,
      id: act.changeId,
      orderId,
      amountPaise: amount,
      method: method ?? null,
      ...by(act),
      markedAt: at,
    })
    .onConflictDoNothing()
    .returning({ id: t.paidMarks.id });
  if (saved.length === 0) refuse('id_used');
  await act.log({
    action: logged(order, 'marked_paid'),
    recordId: orderId,
    amountPaise: amount,
    ...(method === undefined ? {} : { details: { method } }),
  });
  const settled = isPaid({
    totalPaise: order.totalPaise,
    marks: [...order.marks, { amountPaise: amount }],
  });
  const accepts = stage === 'waiting' && settled;
  if (accepts) await reach(act, order, 'accepted');
  const now = await finish(act, order, orderId);
  if (accepts) await tell(act, now, 'orders.order.accepted');
  return { order: now };
}

/** A bill with some or all of this order was paid. Only what is not marked yet is marked. */
export async function markPartPaid(
  act: Act,
  {
    orderId,
    amountPaise,
    method,
  }: { orderId: string; amountPaise: number; method: PaidMethod | null },
): Promise<{ order: Order; repeat: boolean }> {
  const order = await lockOrder(act.tx, act.session, orderId);
  const amount = Math.min(amountPaise, order.totalPaise - paidPaise(order));
  const { stage } = order.row;
  if (amount <= 0 || stage === 'cancelled' || stage === 'draft') return { order, repeat: true };
  const { order: now } = await addMark(act, order, amount, method ?? undefined);
  return { order: now, repeat: false };
}

/**
 * The bill is open again. Payments keeps who took the payment back and why. An order that was handed
 * over is listed again, also when its party left, because somebody has to be paid for it.
 */
export async function undoMarks(
  act: Act,
  { orderId, markIds }: { orderId: string; markIds: readonly string[] },
): Promise<Order> {
  const { tx, session, at } = act;
  const order = await lockOrder(tx, session, orderId);
  const counted = order.marks.filter((m) => markIds.includes(m.id));
  if (counted.length === 0) return order;
  await tx.insert(t.undoneMarks).values(
    counted.map((m) => ({
      tenantId: session.tenantId,
      id: crypto.randomUUID(),
      orderId,
      markId: m.id,
      ...by(act),
      undoneAt: at,
    })),
  );
  return finish(act, order, orderId, { reopens: true });
}

/**
 * One payment for several orders of a table: all are marked, or none. Each keeps its own mark, entry
 * and rules, so one that somebody else marked meanwhile is not counted again.
 */
export async function markPaidTogether(
  act: Act,
  {
    orders,
    method,
  }: {
    orders: readonly { orderId: string; markId: string; totalPaise: number }[];
    method: PaidMethod;
  },
): Promise<{ orders: Order[]; repeat: boolean }> {
  // All locks first and always in this order, so that two tills cannot wait for each other.
  const inTurn = orders
    .map((o) => ({ ...o, orderId: o.orderId.toLowerCase() }))
    .sort((a, b) => (a.orderId < b.orderId ? -1 : 1));
  for (const { orderId } of inTurn) await lockOrder(act.tx, act.session, orderId);
  const done = [];
  for (const { orderId, markId, totalPaise } of inTurn) {
    done.push(
      await markPaid(
        { ...act, changeId: markId.toLowerCase() },
        { orderId, seenPaise: totalPaise, method },
      ),
    );
  }
  return { orders: done.map((d) => d.order), repeat: done.every((d) => d.repeat) };
}

/**
 * Staff tap the next stage. The tap is remembered by its id, also when the order was there already:
 * a copy of it that arrives later, after the order was moved back, changes nothing.
 */
export async function setStage(
  act: Act,
  { orderId, stage }: { orderId: string; stage: OrderStage },
): Promise<{ order: Order; repeat: boolean }> {
  const order = await lockOrder(act.tx, act.session, orderId);
  const { row } = order;
  const [earlier] = await act.tx
    .select({ orderId: t.stages.orderId, stage: t.stages.stage })
    .from(t.stages)
    .where(and(eq(t.stages.tenantId, act.session.tenantId), eq(t.stages.id, act.changeId)));
  if (earlier !== undefined) {
    if (earlier.orderId !== orderId || earlier.stage !== stage) refuse('id_used');
    return { order, repeat: true };
  }
  if (row.stage === stage) {
    await addStage(act, orderId, stage, act.changeId);
    return { order, repeat: true };
  }
  if (row.stage === 'waiting' && stage === 'accepted') refuse('not_paid');
  if (!mayStep(row.stage, stage, order.place !== null)) refuse('wrong_step', { stage: row.stage });
  if (FINISHED.has(stage) && row.payFirst && !isPaid(order)) refuse('not_paid');
  await reach(act, order, stage, act.changeId);
  const now = await finish(act, order, orderId);
  await tell(act, now, 'orders.order.stage_changed');
  return { order: now, repeat: false };
}

/** The kitchen's own progress. It never moves an order that is not being made. */
export async function followKitchen(act: Act, order: Order, stage: OrderStage): Promise<void> {
  if (!IN_KITCHEN.has(order.row.stage) || order.row.stage === stage) return;
  await reach(act, order, stage);
  const now = await finish(act, order, order.row.id);
  await tell(act, now, 'orders.order.stage_changed');
}

/**
 * A cook took back what was called served at `act.at`, so the order goes on. Not if somebody handed it
 * over after that, and never once it is closed: it was paid, or the party has left.
 */
export async function followRecall(
  act: Act,
  order: Order,
  stage: OrderStage | undefined,
): Promise<void> {
  const { row, handedOverAt } = order;
  if (stage === undefined || handedOverAt === null || row.closedAt !== null) return;
  if (handedOverAt > act.at) return;
  await reach(act, order, stage);
  const now = await finish(act, order, row.id);
  await tell(act, now, 'orders.order.stage_changed');
}

/** Everything still open at this sitting goes with the party. */
export async function movePlace(act: Act, sittingId: string, place: OrderPlace): Promise<void> {
  const { tx, session } = act;
  const rows = await tx
    .select({ id: t.orders.id })
    .from(t.orders)
    .where(
      and(
        eq(t.orders.tenantId, session.tenantId),
        eq(t.orders.sittingId, sittingId),
        isNull(t.orders.closedAt),
      ),
    )
    .orderBy(t.orders.id);
  for (const { id } of rows) {
    const order = await lockOrder(tx, session, id);
    if (order.place?.sittingId !== sittingId) continue;
    if (await savePlace(act, order, place)) tellScreens(session, ordersManifest, id);
  }
}

/**
 * The party has left, so nothing more can be added. Whoever closed the table has dealt with what was
 * open, with a manager if it was unpaid: those orders leave the open list as they are.
 */
export async function endSittings(act: Act, ids: readonly string[]): Promise<void> {
  const { tx, session } = act;
  const { tenantId } = session;
  // An order that is being saved for this party right now is then seen here, or sees this.
  await lockSittings(tx, session, ids);
  await tx
    .insert(t.endedSittings)
    .values(ids.map((id) => ({ tenantId, id })))
    .onConflictDoNothing();
  const closed = await tx
    .update(t.orders)
    .set({ closedAt: sql`now()`, updatedAt: sql`now()` })
    .where(
      and(
        eq(t.orders.tenantId, tenantId),
        inArray(t.orders.sittingId, ids),
        isNull(t.orders.closedAt),
        // Accepted after they had left, so whoever closed the table never saw it.
        eq(t.orders.staysOpen, false),
      ),
    )
    .returning({ id: t.orders.id });
  for (const { id } of closed) tellScreens(session, ordersManifest, id);
}
