import { billingCalls, type BillSummary } from '../billing';
import { makeFake, no, yes } from './fake';

/** A pretend Billing. A test puts the bills in. */
export function fakeBilling() {
  const bills = new Map<string, BillSummary>();
  const fake = makeFake(billingCalls, {
    readBill: ({ billId }) => {
      const bill = bills.get(billId);
      return bill === undefined ? no('not_found') : yes(bill);
    },
    readBills: ({ billIds }) => yes({ bills: billIds.flatMap((id) => bills.get(id) ?? []) }),
    isMakingBills: () => yes({ making: true }),
    listOrderBills: ({ orderId }) =>
      yes({ bills: [...bills.values()].filter((b) => !b.isVoid && b.orderIds.includes(orderId)) }),
  });
  return {
    ...fake,
    bills,
    /** Saves a bill, or changes the one that is there. */
    setBill(bill: Partial<BillSummary> & { readonly billId: string }): BillSummary {
      const before = bills.get(bill.billId);
      const totalPaise = bill.totalPaise ?? before?.totalPaise ?? 50_000;
      const saved: BillSummary = {
        number: `A/2627/${String(bills.size + 1).padStart(6, '0')}`,
        label: null,
        issuedAt: '2026-12-28T06:30:00.000Z',
        day: '2026-12-28',
        deviceId: '00000000-0000-4000-8000-000000000001',
        outletId: null,
        orderIds: [],
        orders: [],
        shares: [],
        payablePaise: totalPaise,
        refundedPaise: 0,
        discountPaise: 0,
        isVoid: false,
        replaces: [],
        replacedBy: null,
        ...before,
        ...bill,
        totalPaise,
      };
      bills.set(bill.billId, saved);
      return saved;
    },
  };
}
