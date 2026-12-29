import type { CallReason, OrderStage } from '@flicker/schemas';
import type { Bill } from '../db/schema';

export type TileState = 'free' | 'seated' | 'new_order' | 'ready' | 'bill_due' | 'paid' | 'overdue';

/** An open order from Orders, or one that QR ordering keeps itself. */
export interface LiveOrder {
  readonly orderId: string;
  readonly stage: OrderStage;
  readonly markedPaid: boolean;
  readonly totalPaise: number;
}

/** What is known about one party, or about a free table where a diner did something. */
export interface Facts {
  readonly seated: boolean;
  /** Set by hand. */
  readonly bill: Bill;
  /** The mark is from before they joined others, whose orders and payments do not settle it. */
  readonly billKept: boolean;
  /** An order of theirs was paid, though it may no longer be listed as open. */
  readonly paidBefore: boolean;
  readonly orders: readonly LiveOrder[];
  /** Orders from diners that no waiter has accepted yet. */
  readonly waitingOrders: number;
  readonly calls: readonly {
    readonly reason: CallReason;
    readonly openedAt: string;
    readonly takenByStaffId: string | null;
  }[];
  /** Problems nobody has closed yet. */
  readonly issues: readonly { readonly reportedAt: string }[];
}

export interface OverdueAfter {
  readonly callMinutes: number;
  readonly issueMinutes: number;
}

const NOT_ACCEPTED: ReadonlySet<OrderStage> = new Set(['draft', 'waiting', 'cancelled']);
const HANDED_OVER: ReadonlySet<OrderStage> = new Set(['served', 'collected']);

/** Accepted orders count. A draft, or one still waiting for a waiter, does not hold a table. */
export function accepted(orders: readonly LiveOrder[]): LiveOrder[] {
  return orders.filter((o) => !NOT_ACCEPTED.has(o.stage));
}

export function notServed(orders: readonly LiveOrder[]): LiveOrder[] {
  return accepted(orders).filter((o) => !HANDED_OVER.has(o.stage));
}

/**
 * What the party has still to pay, before any tax that comes on top. `paise` is null when only a
 * waiter's own mark says that a bill is due. That mark counts only while no order is known: with
 * orders, they decide. One kept from before a merge counts until a waiter marks the bill again.
 */
export function owes(facts: Pick<Facts, 'bill' | 'billKept' | 'paidBefore' | 'orders'>): {
  readonly paise: number | null;
} | null {
  const orders = accepted(facts.orders);
  const paise = orders.reduce((sum, o) => sum + (o.markedPaid ? 0 : o.totalPaise), 0);
  if (paise > 0) return { paise };
  const markDecides = facts.billKept || (orders.length === 0 && !facts.paidBefore);
  if (facts.bill === 'due' && markDecides) return { paise: null };
  return null;
}

const minutesSince = (then: string, now: Date) => (now.getTime() - Date.parse(then)) / 60_000;

/**
 * The one state a tile shows. When several apply, the first in this order wins: someone was left
 * waiting too long, food is getting cold, an order needs a waiter, a bill is due, all is paid.
 */
export function tileState(facts: Facts, now: Date, after: OverdueAfter): TileState {
  const late =
    facts.calls.some(
      (c) => c.takenByStaffId === null && minutesSince(c.openedAt, now) >= after.callMinutes,
    ) || facts.issues.some((i) => minutesSince(i.reportedAt, now) >= after.issueMinutes);
  if (late) return 'overdue';

  if (facts.orders.some((o) => o.stage === 'ready')) return 'ready';
  if (facts.waitingOrders > 0 || facts.orders.some((o) => o.stage === 'waiting')) {
    return 'new_order';
  }

  const owed = owes(facts);
  const allServed = notServed(facts.orders).length === 0;
  const askedForBill = facts.bill === 'due' || facts.calls.some((c) => c.reason === 'bill');
  if (owed !== null && (askedForBill || allServed)) return 'bill_due';
  if (facts.calls.some((c) => c.reason === 'bill')) return 'bill_due';

  if (!facts.seated) return 'free';
  const paid = facts.bill === 'paid' || facts.paidBefore;
  return paid && owed === null && allServed ? 'paid' : 'seated';
}

const FOR_A_WAITER: ReadonlySet<TileState> = new Set(['overdue', 'ready', 'new_order', 'bill_due']);

/** For the "Needs me" filter: also a call or a problem that is not overdue yet. */
export function needsWaiter(state: TileState, facts: Facts): boolean {
  return (
    FOR_A_WAITER.has(state) ||
    facts.issues.length > 0 ||
    facts.calls.some((c) => c.takenByStaffId === null)
  );
}
