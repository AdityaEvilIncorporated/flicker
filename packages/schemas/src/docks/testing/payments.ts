import { paymentsCalls } from '../payments';
import { makeFake, yes } from './fake';

/** A pretend Payments. A test says which bills are paid. */
export function fakePayments() {
  const paid = new Set<string>();
  const fake = makeFake(paymentsCalls, {
    readPaid: ({ billId }) => {
      const isPaid = paid.has(billId);
      return yes({ owedPaise: 0, paidPaise: 0, isPaid, methods: [] });
    },
    isTakingPayments: () => yes({ taking: true }),
    sumMoves: () => yes({ rows: [] }),
    sumDays: () => yes({ rows: [] }),
  });
  return { ...fake, paid };
}
