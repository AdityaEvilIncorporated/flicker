import type { PartyToBill } from '@flicker/schemas';

/**
 * What was tapped, for the page that opens next. Only the memory of this page has it: after a reload
 * the server is asked for the orders instead.
 */
let tapped: PartyToBill | undefined;
export const putParty = (party: PartyToBill) => void (tapped = party);

export const takeParty = (orderIds: readonly string[]): PartyToBill | undefined => {
  const same = tapped?.orders.map((o) => o.orderId).join() === orderIds.join();
  return same ? tapped : undefined;
};
