import { barCalls } from '../bar';
import type { CallAnswer } from '../call';
import { makeFake, yes } from './fake';

type CashMove = Extract<
  CallAnswer<(typeof barCalls)['listCash']>,
  { ok: true }
>['value']['moves'][number];

/** A pretend Bar. A test says what cash moved for alcohol. */
export function fakeBar() {
  const moves: CashMove[] = [];
  const fake = makeFake(barCalls, {
    isTakingPayments: () => yes({ taking: true }),
    listCash: ({ after, limit }) => {
      const place = (m: Pick<CashMove, 'savedAt' | 'moveId'>) => `${m.savedAt} ${m.moveId}`;
      const from = place({ savedAt: after.savedAt, moveId: after.moveId ?? '' });
      return yes({ moves: structuredClone(moves.filter((m) => place(m) > from).slice(0, limit)) });
    },
    sumDays: () => yes({ rows: [] }),
  });
  return { ...fake, moves };
}
