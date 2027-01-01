import { rewardsCalls, type PickedOffer } from '../rewards';
import type { GuestVisit } from '../visits';
import { makeFake, no, yes } from './fake';

/** A pretend Rewards. A test puts in what staff chose. */
export function fakeRewards() {
  const picks = new Map<string, PickedOffer>();
  /** Which bill each pick is on. */
  const used = new Map<string, string>();
  const visits = new Map<string, GuestVisit>();
  const fake = makeFake(rewardsCalls, {
    useOffer: ({ pickId, billId, subtotalPaise, discount }) => {
      const pick = picks.get(pickId);
      if (used.has(pickId)) return no('offer_ended');
      if (
        pick === undefined ||
        pick.subtotalPaise !== subtotalPaise ||
        pick.type !== discount.type ||
        pick.value !== discount.value
      ) {
        return no('offer_changed');
      }
      used.set(pickId, billId);
      return yes({ name: pick.name });
    },
    readVisit: ({ visitId }) => {
      const visit = visits.get(visitId);
      return visit === undefined ? no('not_found') : yes(visit);
    },
  });
  return { ...fake, picks, used, visits };
}
