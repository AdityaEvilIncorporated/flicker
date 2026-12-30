import { randomUUID } from 'node:crypto';
import { data } from '@flicker/db';
import type { KitchenSlip, PrintingCalls } from '@flicker/schemas';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import * as t from '../db/schema';
import { loadStations, type Station, type Work } from './store';

/**
 * Kitchen's slips go to the Printing dock, if there is one. Whatever it answers, and also when it
 * breaks, the order goes on: a slip that nobody makes is said aloud instead.
 */

/** What was added together, so that a device without internet names the same slip. */
export interface AddedWith {
  /** The change that added the line, under the id its sender made. */
  readonly with: string;
  readonly offline: boolean;
}

type TicketRow = typeof t.tickets.$inferSelect;
type ItemRow = typeof t.items.$inferSelect;
type SlipProblem = NonNullable<TicketRow['slipProblem']>;

/** A name on a slip is at most this long. */
const NAME = 120;
const clip = (text: string) => text.slice(0, NAME).trim();

const toSlipLine = (item: ItemRow): KitchenSlip['lines'][number] => {
  const inBrackets = [item.variantName, item.comboName].filter((v) => v !== null).join(', ');
  return {
    name: item.name,
    variantName: inBrackets === '' ? null : clip(inBrackets),
    choices: item.choices.map(({ name, count }) => ({ name, count })),
    amount:
      item.unit === 'piece'
        ? { unit: 'piece', count: item.quantity }
        : { unit: 'gram', grams: item.quantity },
    note: item.note,
    heldCourse: item.held ? item.course : null,
  };
};

/** Everything on the paper of these tickets, except which of their items. */
async function readTickets({ tx, session }: Work, ticketIds: readonly string[]) {
  const { tenantId } = session;
  const rows = await tx
    .select({
      ticket: t.tickets,
      label: t.orders.label,
      practice: t.orders.practice,
      station: t.stations.name,
      staffName: data.staff.name,
    })
    .from(t.tickets)
    .innerJoin(t.orders, and(eq(t.orders.tenantId, tenantId), eq(t.orders.id, t.tickets.orderId)))
    .innerJoin(
      t.stations,
      and(eq(t.stations.tenantId, tenantId), eq(t.stations.id, t.tickets.stationId)),
    )
    .leftJoin(
      data.staff,
      and(eq(data.staff.tenantId, tenantId), eq(data.staff.id, t.tickets.staffId)),
    )
    .where(and(eq(t.tickets.tenantId, tenantId), inArray(t.tickets.id, [...ticketIds])));
  const itemIds = [...new Set(rows.flatMap((r) => r.ticket.itemIds))];
  const items = new Map<string, ItemRow>();
  // One statement takes a limited number of values.
  for (let i = 0; i < itemIds.length; i += 1000) {
    const found = await tx
      .select()
      .from(t.items)
      .where(and(eq(t.items.tenantId, tenantId), inArray(t.items.id, itemIds.slice(i, i + 1000))));
    for (const item of found) items.set(item.id, item);
  }
  // Which station matters only when there are several.
  const several = (await loadStations(tx, session)).length > 1;
  return rows.map((row) => ({
    ...row,
    station: several ? row.station : null,
    items: row.ticket.itemIds.flatMap((id) => items.get(id) ?? []),
  }));
}
type Read = Awaited<ReturnType<typeof readTickets>>[number];

function toContent(
  { ticket, label, station, staffName }: Read,
  items: readonly ItemRow[],
): KitchenSlip {
  return {
    kind: 'kitchen',
    mark: ticket.mark,
    number: ticket.number,
    place: { kind: 'label', name: label },
    station,
    sentAt: ticket.createdAt.toISOString(),
    staffName,
    lines: items.map(toSlipLine),
    note: ticket.note,
    reason: ticket.reason,
  };
}

type Answer = Awaited<ReturnType<PrintingCalls['print']>>;

/** Printing may break in any way. Its own part of the transaction is undone then, and only that. */
async function ask(work: Work, input: Omit<Parameters<PrintingCalls['print']>[0], 'changeId'>) {
  try {
    return await work.printing.print({ ...input, changeId: randomUUID() });
  } catch {
    return 'broken' as const;
  }
}

/** Undefined when nobody prints here, and also when Printing breaks: the kitchen shows its tickets. */
async function readPrints(
  printing: Pick<PrintingCalls, 'readKitchenPrinting'>,
): Promise<boolean | undefined> {
  try {
    const answer = await printing.readKitchenPrinting({});
    return answer.ok ? answer.value.prints : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whether anything prints the slips of a station that has nothing else on. `off`: there is no Printing
 * here, or it is switched off or broken.
 */
export async function slipsReach(
  printing: Pick<PrintingCalls, 'readKitchenPrinting'>,
  stations: readonly Pick<Station, 'screen' | 'slip' | 'spoken'>[],
): Promise<'printed' | 'no_printer' | 'off'> {
  // Asked only when somebody could be left without word.
  if (!stations.some((s) => s.slip && !s.screen && !s.spoken)) return 'printed';
  const prints = await readPrints(printing);
  if (prints === undefined) return 'off';
  return prints ? 'printed' : 'no_printer';
}

/** The one thing to tell staff about several slips. */
const worst = (answers: readonly (Answer | 'broken')[]): SlipProblem | null => {
  if (answers.some((a) => a === 'broken' || (!a.ok && a.refusal.reason !== 'not_available'))) {
    return 'no_slip';
  }
  return answers.some((a) => a !== 'broken' && a.ok && a.value.jobId !== null && a.value.losesText)
    ? 'names'
    : null;
};

/**
 * Asks for the slips of new tickets, at the stations that have slips on. One order can reach the
 * kitchen in one go although a device made and printed it in two, so lines that were added together
 * are a slip of their own.
 */
export async function printTickets(
  work: Work,
  ticketIds: readonly string[],
  {
    addedWith,
    outletId = null,
  }: {
    /** By line. Left out for what is not about new lines. */
    readonly addedWith?: ReadonlyMap<string, AddedWith>;
    readonly outletId?: string | null;
  } = {},
): Promise<void> {
  const { tx, session, now } = work;
  const { tenantId } = session;
  if (ticketIds.length === 0) return;
  const slips = await tx
    .select({ ticketId: t.slips.ticketId })
    .from(t.slips)
    .where(
      and(
        eq(t.slips.tenantId, tenantId),
        inArray(t.slips.ticketId, [...ticketIds]),
        isNull(t.slips.handedAt),
      ),
    );
  if (slips.length === 0) return;
  for (const read of await readTickets(
    work,
    slips.map((s) => s.ticketId),
  )) {
    const { ticket, practice, items } = read;
    const own: AddedWith = { with: ticket.id, offline: false };
    const parts = Map.groupBy(items, (i) => addedWith?.get(i.lineId)?.with ?? own.with);
    const answers: (Answer | 'broken')[] = [];
    for (const [thingId, together] of parts) {
      const first = together[0];
      const answer = await ask(work, {
        thingId,
        // A ticket's own id is for one station already.
        partId: thingId === own.with ? null : ticket.stationId,
        outletId,
        customerId: null,
        practice,
        asked: false,
        copy: false,
        madeOffline: addedWith?.get(first?.lineId ?? '')?.offline ?? false,
        content: toContent(read, together),
      });
      answers.push(answer);
      // Nobody prints here, so there is no use in asking for the rest.
      if (answer !== 'broken' && !answer.ok && answer.refusal.reason === 'not_available') break;
    }
    const taken = (a: Answer | 'broken') => a !== 'broken' && a.ok && a.value.jobId !== null;
    if (answers.length > 0 && answers.every(taken)) {
      await tx
        .update(t.slips)
        .set({ handedAt: now })
        .where(and(eq(t.slips.tenantId, tenantId), eq(t.slips.ticketId, ticket.id)));
    }
    const slipProblem = worst(answers);
    if (slipProblem !== null) {
      await tx
        .update(t.tickets)
        .set({ toTell: true, slipProblem })
        .where(and(eq(t.tickets.tenantId, tenantId), eq(t.tickets.id, ticket.id)));
    }
  }
}

/** Prints a ticket once more. Answers whether Printing took it, or why it could not. */
export async function printCopy(
  work: Work,
  ticketId: string,
): Promise<'taken' | 'nobody_prints' | { readonly refused: string }> {
  const [read] = await readTickets(work, [ticketId]);
  if (read === undefined) return 'nobody_prints';
  // What was cancelled since must not be made because of a second slip.
  const wanted =
    read.ticket.mark === 'cancelled'
      ? read.items
      : read.items.filter((i) => i.state !== 'cancelled');
  if (wanted.length === 0) {
    const prints = await readPrints(work.printing);
    return prints === undefined ? 'nobody_prints' : { refused: 'all_cancelled' };
  }
  const answer = await ask(work, {
    thingId: ticketId,
    partId: null,
    outletId: null,
    customerId: null,
    practice: read.practice,
    asked: true,
    copy: true,
    madeOffline: false,
    content: toContent(read, wanted),
  });
  if (answer === 'broken') return { refused: 'no_slip' };
  if (answer.ok) return 'taken';
  const { reason } = answer.refusal;
  return reason === 'not_available' ? 'nobody_prints' : { refused: reason };
}
