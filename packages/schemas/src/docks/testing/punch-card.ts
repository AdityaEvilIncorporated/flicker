import { punchCardCalls } from '../punch-card';
import type { GuestVisit } from '../visits';
import { makeFake, no, yes } from './fake';

/** A pretend punch card. A test puts in whose stamps there are. */
export function fakePunchCard() {
  const stamps = new Map<string, GuestVisit>();
  const fake = makeFake(punchCardCalls, {
    readStamp: ({ stampId }) => {
      const stamp = stamps.get(stampId);
      return stamp === undefined ? no('not_found') : yes(stamp);
    },
  });
  return { ...fake, stamps };
}
