import type { CallAnswer } from '../call';
import { paymentsCalls } from '../payments';
import { makeFake, no, yes } from './fake';

type ListOf<K extends 'listCash' | 'listUnpaid' | 'sumMoves' | 'sumDays'> = Extract<
  CallAnswer<(typeof paymentsCalls)[K]>,
  { ok: true }
>['value'];
type CashMove = ListOf<'listCash'>['moves'][number];

interface PaidBill {
  readonly number: string;
  isVoid: boolean;
  /** After refunds. */
  totalPaise: number;
  paidPaise: number;
  onAccountPaise: number;
}

/** A pretend Payments. A test says which bills are paid, what cash moved, which bills are open and what the sums are. */
export function fakePayments() {
  const paid = new Set<string>();
  const moves: CashMove[] = [];
  /** Cash that is for no bill. Below 0 when it went out. */
  const otherCash: number[] = [];
  const otherCashIds = new Set<string>();
  const open: ListOf<'listUnpaid'>['bills'] = [];
  const sums: ListOf<'sumMoves'>['rows'] = [];
  /** By day, for reports. */
  const days: ListOf<'sumDays'>['rows'] = [];
  /** Bills that it has heard of, by id. */
  const bills = new Map<string, PaidBill>();
  const owed = (bill: PaidBill) => (bill.isVoid ? 0 : bill.totalPaise);
  const due = (bill: PaidBill) => Math.max(0, owed(bill) - bill.paidPaise - bill.onAccountPaise);
  let count = 0;
  const fake = makeFake(paymentsCalls, {
    readPaid: ({ billId }) =>
      yes({ owedPaise: 0, paidPaise: 0, isPaid: paid.has(billId), methods: [] }),
    readAccount: ({ billId }) => {
      const bill = bills.get(billId);
      if (bill === undefined) return no('not_found');
      const { number, isVoid, onAccountPaise } = bill;
      const overPaise = Math.max(0, bill.paidPaise + onAccountPaise - owed(bill));
      return yes({ billId, number, isVoid, onAccountPaise, overPaise, duePaise: due(bill) });
    },
    putOnAccount: ({ billId, amountPaise, duePaise }) => {
      const bill = bills.get(billId);
      if (bill === undefined) return no('not_found');
      if (bill.isVoid) return no('bill_void');
      if (due(bill) !== duePaise) return no('due_changed', { duePaise: due(bill) });
      if (amountPaise > duePaise) return no('more_than_due');
      bill.onAccountPaise += amountPaise;
      return yes({ billId, duePaise: due(bill) });
    },
    takeOffAccount: ({ billId, amountPaise }) => {
      const bill = bills.get(billId);
      if (bill === undefined) return no('not_found');
      if (amountPaise > bill.onAccountPaise) return no('more_than_on_account');
      bill.onAccountPaise -= amountPaise;
      return yes({ billId, duePaise: due(bill) });
    },
    recordCash: ({ changeId, amountPaise, way, undoes }) => {
      if (undoes !== undefined && !otherCashIds.has(undoes)) return yes({});
      otherCashIds.add(changeId);
      otherCash.push(way === 'in' ? amountPaise : -amountPaise);
      return yes({});
    },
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
    paid,
    moves,
    otherCash,
    open,
    sums,
    days,
    bills,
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
