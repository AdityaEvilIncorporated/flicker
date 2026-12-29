import type { Callable, OpenCall, ordersCalls, qrCalls } from '@flicker/schemas';
import { AppError } from '@flicker/station';
import type { Facts, LiveOrder } from './rules';
import type { Party } from './store';

/** Orders and QR ordering, for whoever is asking. */
export interface Others {
  readonly orders: Pick<Callable<typeof ordersCalls>, 'listOpenOrders'>;
  readonly qr: Callable<typeof qrCalls>;
}

type At<T> = T & { readonly sittingId: string | null; readonly placeId: string };

/** What other docks know about parties and tables right now. */
export interface Live {
  readonly orders: readonly At<LiveOrder>[];
  readonly waitingOrders: readonly At<object>[];
  readonly calls: readonly At<OpenCall>[];
  /** Docks that did not say, because this person may not ask them. The floor is then incomplete. */
  readonly unknown: readonly ('orders' | 'qr')[];
}

/** A call takes at most this many ids. */
const IDS_AT_ONCE = 500;

function inParts(ids: readonly string[]): string[][] {
  const parts: string[][] = [];
  for (let i = 0; i < ids.length; i += IDS_AT_ONCE) parts.push(ids.slice(i, i + IDS_AT_ONCE));
  return parts;
}

/**
 * Asks about these sittings, and about diners at these tables who have no sitting yet. A dock that is
 * switched off still answers, so an unpaid order is not forgotten. One that is not there at all has
 * nothing to say.
 */
export async function askOthers(
  { orders, qr }: Others,
  { sittingIds, placeIds }: { sittingIds: readonly string[]; placeIds: readonly string[] },
): Promise<Live> {
  const found = {
    orders: [] as At<LiveOrder>[],
    waitingOrders: [] as At<object>[],
    calls: [] as At<OpenCall>[],
  };
  const unknown = new Set<'orders' | 'qr'>();
  const sittings = inParts(sittingIds);
  const places = inParts(placeIds);

  for (const part of sittings) {
    const answer = await orders.listOpenOrders({ sittingIds: part });
    if (!answer.ok) {
      if (answer.refusal.reason === 'not_allowed') unknown.add('orders');
      break;
    }
    for (const { orderId, stage, markedPaid, totalPaise, place } of answer.value.orders) {
      if (place === null) continue;
      const { sittingId, placeId } = place;
      found.orders.push({ orderId, stage, markedPaid, totalPaise, sittingId, placeId });
    }
  }
  for (let i = 0; i < Math.max(sittings.length, places.length); i++) {
    const answer = await qr.listOpen({ sittingIds: sittings[i] ?? [], placeIds: places[i] ?? [] });
    if (!answer.ok) {
      if (answer.refusal.reason === 'not_allowed') unknown.add('qr');
      break;
    }
    found.orders.push(...answer.value.keptOrders);
    found.waitingOrders.push(...answer.value.waitingOrders);
    found.calls.push(...answer.value.calls);
  }
  return { ...found, unknown: [...unknown] };
}

export const sittingsOf = (party: Party) => [party.sittingId, ...party.mergedSittingIds];
export const tablesOf = (party: Party) => party.tables.map((x) => x.tableId);

/** For a decision about money: refuses rather than decide without knowing. */
export async function askAbout(others: Others, party: Party): Promise<Live> {
  const live = await askOthers(others, {
    sittingIds: sittingsOf(party),
    placeIds: tablesOf(party),
  });
  if (live.unknown.length > 0) throw new AppError('FORBIDDEN');
  return live;
}

function pick(live: Live, mine: (at: At<object>) => boolean) {
  return {
    orders: live.orders.filter(mine),
    waitingOrders: live.waitingOrders.filter(mine).length,
    calls: live.calls.filter(mine),
  };
}

export interface LiveFacts extends Facts {
  readonly calls: readonly OpenCall[];
}

export function factsOfParty(party: Party, live: Live): LiveFacts {
  const sittings = new Set(sittingsOf(party));
  const tables = new Set(tablesOf(party));
  const seated = party.endedAt === null;
  const { bill, billKept, paidBefore, issues } = party;
  return {
    seated,
    bill,
    billKept,
    paidBefore,
    issues: seated ? issues : [],
    ...pick(live, (at) =>
      at.sittingId === null ? tables.has(at.placeId) : sittings.has(at.sittingId),
    ),
  };
}

/** A table without a party, where somebody may have scanned the code and asked for something. */
export function factsOfFreeTable(tableId: string, live: Live): LiveFacts {
  return {
    seated: false,
    bill: 'none',
    billKept: false,
    paidBefore: false,
    issues: [],
    ...pick(live, (at) => at.sittingId === null && at.placeId === tableId),
  };
}
