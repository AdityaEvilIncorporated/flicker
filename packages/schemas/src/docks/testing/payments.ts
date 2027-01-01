import type { CallAnswer } from '../call';
import { paymentsCalls } from '../payments';
import { makeFake, no, yes } from './fake';

type ListOf<K extends 'listCash' | 'listUnpaid' | 'sumMoves' | 'sumDays'> = Extract<
  CallAnswer<(typeof paymentsCalls)[K]>,
  { ok: true }
>['value'];
type CashMove = ListOf<'listCash'>['moves'][number];

/** A pretend Payments. A test says what cash moved, which bills are open and what the sums are. */
export function fakePayments() {
  const moves: CashMove[] = [];
  const open: ListOf<'listUnpaid'>['bills'] = [];
  const sums: ListOf<'sumMoves'>['rows'] = [];
  /** By day, for reports. */
  const days: ListOf<'sumDays'>['rows'] = [];
  let count = 0;
  const fake = makeFake(paymentsCalls, {
    readPaid: () => no('not_found'),
    readAccount: () => no('not_found'),
    putOnAccount: () => no('not_found'),
    takeOffAccount: () => no('not_found'),
    sumMoves: () => yes({ rows: structuredClone(sums) }),
    sumDays: ({ fromDay, toDay }) =>
      yes({ rows: structuredClone(days.filter((d) => d.day >= fromDay && d.day <= toDay)) }),
    isTakingPayments: () => yes({ taking: true }),
    listCash: ({ after, limit }) => {
      const place = (m: Pick<CashMove, 'savedAt' | 'moveId'>) => `${m.savedAt} ${m.moveId}`;
      const from = place({ savedAt: after.savedAt, moveId: after.moveId ?? '' });
      return yes({ moves: structuredClone(moves.filter((m) => place(m) > from).slice(0, limit)) });
    },
    listUnpaid: ({ limit }) =>
      yes({
        bills: structuredClone(open.slice(0, limit)),
        total: open.length,
        totalPaise: open.reduce((sum, b) => sum + b.duePaise, 0),
      }),
  });
  return {
    ...fake,
    moves,
    open,
    sums,
    days,
    /** Cash that the server hears of now, whenever it moved. */
    move(move: Partial<CashMove> & Pick<CashMove, 'moveId' | 'amountPaise' | 'at'>): CashMove {
      count += 1;
      const now = new Date().toISOString().slice(0, -1);
      const saved: CashMove = {
        ...{ kind: 'taken', paymentId: null, staffId: null, deviceId: null },
        // Real ones are to the microsecond, and no two are alike.
        savedAt: `${now}${String(count % 1000).padStart(3, '0')}Z`,
        ...move,
      };
      moves.push(saved);
      return saved;
    },
  };
}
