import type { PartyToBill } from '@flicker/schemas';
import { MAX_BILL_LINES, MAX_ORDERS } from '../calc';

/**
 * What was tapped, for the page that opens next. Only the memory of this page has it: after a reload
 * the server is asked for the orders instead.
 */
export interface Tapped extends PartyToBill {
  /** Orders of the same party that do not fit on this bill. */
  readonly left: number;
}
/** The first orders of a party that fit on one bill, and how many are left for another. */
export function forOneBill(party: PartyToBill, more: number): Tapped {
  let lines = 0;
  const end = party.orders.findIndex(
    (o, i) => i >= MAX_ORDERS || (lines += o.lines.length) > MAX_BILL_LINES,
  );
  const orders = end < 0 ? party.orders : party.orders.slice(0, Math.max(end, 1));
  return { ...party, orders, left: party.orders.length - orders.length + more };
}

let tapped: Tapped | undefined;
export const putParty = (party: Tapped) => void (tapped = party);

export const takeParty = (orderIds: readonly string[]): Tapped | undefined => {
  const same = tapped?.orders.map((o) => o.orderId).join() === orderIds.join();
  return same ? tapped : undefined;
};

/** Where a bill was opened from, for who has no list of bills to go back to. */
let from = '#/';
export const putFrom = () => void (from = window.location.hash);
export const cameFrom = () => from;
