import type { PartyToBill } from '@flicker/schemas';

/**
 * What was tapped, for the page that opens next. Only the memory of this page has it: after a reload
 * the server is asked for the orders instead.
 */
export interface Tapped extends PartyToBill {
  /** Orders of the same party that do not fit on this bill. */
  readonly left: number;
}
let tapped: Tapped | undefined;
export const putParty = (party: Tapped) => void (tapped = party);

export const takeParty = (orderIds: readonly string[]): Tapped | undefined => {
  const same = tapped?.orders.map((o) => o.orderId).join() === orderIds.join();
  return same ? tapped : undefined;
};
