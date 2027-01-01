import { data, type TenantSession, type Tx } from '@flicker/db';
import type {
  BillingCalls,
  ChangeEntry,
  ChangeList,
  MenuCalls,
  OrdersCalls,
  PaymentsCalls,
  QrCalls,
  ShiftsCalls,
} from '@flicker/schemas';
import { and, eq, inArray } from 'drizzle-orm';
import {
  addBills,
  CHANGE_KINDS,
  toTaxes,
  type Changes,
  type ChangeKind,
  type ChangeSum,
  type Drawers,
  type Hours,
  type Items,
  type Method,
  type OrderChannel,
  type OrderDay,
  type Span,
  type Summary,
  type TaxPage,
} from '../figures';
import { findMissing } from './missing';

/** The docks that have the records. Each may be off or not there, and then its part is missing. */
export interface Sources {
  readonly tx: Tx;
  readonly session: TenantSession;
  readonly now: Date;
  readonly isOn: (dockId: string) => boolean;
  readonly billing: BillingCalls;
  readonly orders: OrdersCalls;
  readonly payments: PaymentsCalls;
  readonly shifts: ShiftsCalls;
  readonly menu: MenuCalls;
  readonly qr: QrCalls;
}

/** More days than this, and the drawers are left out: Shifts lists them one by one. */
const DRAWER_DAYS = 92;
const lengthOf = ({ fromDay, toDay }: Span) =>
  (Date.parse(toDay) - Date.parse(fromDay)) / 86_400_000 + 1;

/** Only features that are on are shown, or those that were on then and have records of these days. */
function shown<T>(from: Sources, dockId: string, rows: readonly T[] | null): readonly T[] | null {
  return rows !== null && (rows.length > 0 || from.isOn(dockId)) ? rows : null;
}

async function paidOf(from: Sources, span: Span): Promise<readonly Method[] | null> {
  const answer = await from.payments.sumDays(span);
  const rows = shown(from, 'payments', answer.ok ? answer.value.rows : null);
  return (
    rows &&
    (['upi', 'cash', 'card'] as const).map((method) => ({
      method,
      paise: rows
        .filter((row) => row.method === method)
        .reduce((sum, r) => sum + r.takenPaise - r.reversedPaise - r.returnedPaise, 0),
    }))
  );
}

async function drawersOf(from: Sources, span: Span): Promise<Drawers | null> {
  if (lengthOf(span) > DRAWER_DAYS) return null;
  const closed = await from.shifts.listClosedShifts(span);
  const petty = await from.shifts.listPettyCash(span);
  if (!closed.ok || !petty.ok) return null;
  const { shifts } = closed.value;
  const paid = petty.value.moves.filter((move) => move.kind === 'paid');
  // A drawer that is still open has nothing to tell yet.
  if (shifts.length === 0 && paid.length === 0) return null;
  return {
    closed: shifts.length,
    differencePaise: shifts.reduce((sum, s) => sum + (s.differencePaise ?? 0), 0),
    unexplained: shifts.filter((s) => (s.differencePaise ?? 0) !== 0 && s.reason === null).length,
    notCompared: shifts.filter((s) => s.differencePaise === null).length,
    pettyPaise: paid.reduce((sum, move) => sum + move.amountPaise, 0),
  };
}

async function ordersOf(from: Sources, span: Span): Promise<Summary['orders']> {
  const answer = await from.orders.sumOrderDays(span);
  const rows = shown(from, 'orders', answer.ok ? answer.value.rows : null);
  if (rows === null) return null;
  const add = (all: typeof rows) => ({
    orders: all.reduce((sum, r) => sum + r.orders, 0),
    amountPaise: all.reduce((sum, r) => sum + r.amountPaise, 0),
  });
  const channels = (['dine_in', 'parcel', 'delivery'] as const).flatMap(
    (channel): OrderChannel[] => {
      const mine = rows.filter((row) => row.channel === channel);
      return mine.length === 0 ? [] : [{ channel, ...add(mine) }];
    },
  );
  const days = [...Map.groupBy(rows, (row) => row.day)].map(([day, all]): OrderDay => ({
    day,
    ...add(all),
  }));
  return { channels, days };
}

export async function readSummary(from: Sources, span: Span): Promise<Summary> {
  const answer = await from.billing.sumBillDays(span);
  const days = shown(from, 'billing', answer.ok ? answer.value.rows : null);
  return {
    ...span,
    bills: days && { all: addBills(days), days },
    orders: await ordersOf(from, span),
    paid: await paidOf(from, span),
    drawers: await drawersOf(from, span),
    missing: await findMissing(from.tx, from.session, span, from.now),
  };
}

/** What was billed or, in a restaurant that makes no bills here, what was ordered. */
async function billsOrOrders<T>(
  from: Sources,
  bills: () => Promise<readonly T[] | null>,
  orders: () => Promise<readonly T[] | null>,
): Promise<{ readonly source: 'bills' | 'orders' | null; readonly rows: readonly T[] }> {
  const billed = shown(from, 'billing', await bills());
  if (billed !== null) return { source: 'bills', rows: billed };
  const ordered = shown(from, 'orders', await orders());
  return ordered === null ? { source: null, rows: [] } : { source: 'orders', rows: ordered };
}

export async function readItems(from: Sources, span: Span): Promise<Items> {
  const { source, rows } = await billsOrOrders(
    from,
    async () => {
      const answer = await from.billing.sumBillItems(span);
      return answer.ok ? answer.value.items : null;
    },
    async () => {
      const answer = await from.orders.sumOrderItems(span);
      return answer.ok ? answer.value.items : null;
    },
  );
  const menu = await from.menu.readMenu({ channel: 'dine_in' });
  const sold = new Set(rows.map((item) => item.name));
  const names = menu.ok ? menu.value.categories.flatMap((c) => c.items.map((i) => i.name)) : [];
  return {
    ...span,
    ...{ source, items: rows },
    unsold: menu.ok && source !== null ? [...new Set(names)].filter((n) => !sold.has(n)) : null,
    missing: await findMissing(from.tx, from.session, span, from.now),
  };
}

/** By when people ordered, if orders are taken here. A bill comes an hour after the rush. */
export async function readHours(from: Sources, span: Span): Promise<Hours> {
  const ordered = await from.orders.sumOrderHours(span);
  const orders = shown(from, 'orders', ordered.ok ? ordered.value.hours : null);
  const billed = await from.billing.sumBillHours(span);
  const bills = shown(from, 'billing', billed.ok ? billed.value.hours : null);
  const useOrders = orders !== null && (orders.length > 0 || bills === null || bills.length === 0);
  return {
    ...span,
    source: useOrders ? 'orders' : bills === null ? null : 'bills',
    hours: (useOrders ? orders : bills) ?? [],
    missing: await findMissing(from.tx, from.session, span, from.now),
  };
}

const NEVER = { changes: [], total: 0, totalPaise: 0 } satisfies ChangeList;

/** One kind, the newest first. Null while its dock is not there. */
async function listOf(
  from: Sources,
  wanted: { span: Span; kind: ChangeKind; after: string | null; limit: number },
): Promise<ChangeList | null> {
  const { kind, ...page } = wanted;
  const answer =
    kind === 'cancelled_item'
      ? await from.orders.listCancelledItems(page)
      : kind === 'confirmed_at_table'
        ? await from.qr.listConfirmedAtTable(page)
        : await from.billing.listBillChanges({ ...page, kind });
  return answer.ok ? answer.value : null;
}

/** Discounts, voids and refunds are there also when there were none. The rest only if there are some. */
const ALWAYS: readonly ChangeKind[] = ['discount', 'void', 'refund'];

export async function sumChanges(from: Sources, span: Span): Promise<ChangeSum[]> {
  const answer = await from.billing.sumBillChanges(span);
  const billed = answer.ok ? answer.value.rows : [];
  const isBilling = answer.ok && (billed.length > 0 || from.isOn('billing'));
  const sums: ChangeSum[] = [];
  for (const kind of CHANGE_KINDS) {
    if (kind === 'cancelled_item' || kind === 'confirmed_at_table') {
      const list = (await listOf(from, { span, kind, after: null, limit: 1 })) ?? NEVER;
      if (list.total > 0) sums.push({ kind, count: list.total, amountPaise: list.totalPaise });
      continue;
    }
    const found = billed.find((row) => row.kind === kind);
    if (found !== undefined) sums.push(found);
    else if (isBilling && ALWAYS.includes(kind)) sums.push({ kind, count: 0, amountPaise: 0 });
  }
  return sums;
}

export async function readTaxes(from: Sources, span: Span): Promise<TaxPage> {
  const answer = await from.billing.sumTaxes(span);
  const rows = shown(from, 'billing', answer.ok ? answer.value.rows : null);
  return {
    ...span,
    taxes: rows && toTaxes(rows),
    changes: await sumChanges(from, span),
    missing: await findMissing(from.tx, from.session, span, from.now),
  };
}

async function namesOf(
  { tx, session: { tenantId } }: Sources,
  entries: readonly ChangeEntry[],
): Promise<Record<string, string>> {
  const ids = [...new Set(entries.flatMap((e) => [e.staffId, e.approvedBy]))].flatMap(
    (i) => i ?? [],
  );
  if (ids.length === 0) return {};
  const s = data.staff;
  const people = await tx
    .select({ id: s.id, name: s.name })
    .from(s)
    .where(and(eq(s.tenantId, tenantId), inArray(s.id, ids)));
  return Object.fromEntries(people.map((p) => [p.id, p.name]));
}

export async function readChanges(
  from: Sources,
  wanted: { span: Span; kind: ChangeKind; after: string | null; limit: number },
): Promise<Changes> {
  const { changes, total, totalPaise } = (await listOf(from, wanted)) ?? NEVER;
  const last = changes.at(-1);
  return {
    ...{ changes, total, totalPaise, people: await namesOf(from, changes) },
    // One empty page too many when the last one was just full.
    next: changes.length === wanted.limit && last !== undefined ? last.id : null,
  };
}
