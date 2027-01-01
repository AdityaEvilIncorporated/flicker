import { billingCalls, type BillChange, type BillSummary } from '../billing';
import type { CallAnswer } from '../call';
import type { ChangeEntry, HourCount, SoldItem } from '../sums';
import { makeFake, no, pageOfChanges, yes } from './fake';

type RowsOf<K extends 'sumBillDays' | 'sumTaxes'> = Extract<
  CallAnswer<(typeof billingCalls)[K]>,
  { ok: true }
>['value']['rows'];

type Papers = Extract<CallAnswer<(typeof billingCalls)['readTaxPapers']>, { ok: true }>['value'];

/** A pretend Billing. A test puts the bills in. */
export function fakeBilling() {
  const bills = new Map<string, BillSummary>();
  /** What it adds up for reports. Only the days look at what was asked. */
  const report = {
    regime: null as 'regular' | 'composition' | 'unregistered' | null,
    days: [] as RowsOf<'sumBillDays'>,
    taxes: [] as RowsOf<'sumTaxes'>,
    papers: undefined as Papers | undefined,
    items: [] as SoldItem[],
    hours: [] as HourCount[],
    changes: [] as (ChangeEntry & { kind: BillChange })[],
  };
  const fake = makeFake(billingCalls, {
    sumBillDays: ({ fromDay, toDay }) =>
      yes({ rows: report.days.filter((d) => d.day >= fromDay && d.day <= toDay) }),
    sumTaxes: () => yes({ rows: report.taxes }),
    readTaxPapers: () =>
      yes(report.papers ?? { bills: [], notes: [], days: [], rows: [], refunds: [], numbers: [] }),
    sumBillItems: () => yes({ items: report.items }),
    sumBillHours: () => yes({ hours: report.hours }),
    sumBillChanges: () =>
      yes({
        rows: [...Map.groupBy(report.changes, (c) => c.kind)].map(([kind, all]) => ({
          kind,
          count: all.length,
          amountPaise: all.reduce((sum, c) => sum + c.amountPaise, 0),
        })),
      }),
    listBillChanges: ({ kind, after, limit }) =>
      yes(
        pageOfChanges(
          report.changes.flatMap(({ kind: its, ...entry }) => (its === kind ? [entry] : [])),
          after,
          limit,
        ),
      ),
    readBill: ({ billId }) => {
      const bill = bills.get(billId);
      return bill === undefined ? no('not_found') : yes(bill);
    },
    readGuestBills: ({ orderIds }) =>
      yes({
        bills: [...bills.values()]
          .filter((b) => !b.isVoid && b.orderIds.some((id) => orderIds.includes(id)))
          .map((b) => ({
            ...{ billId: b.billId, number: b.number, seller: 'Cafe', issuedAt: b.issuedAt },
            ...{ lines: [], subtotalPaise: b.totalPaise, discountPaise: 0, serviceChargePaise: 0 },
            ...{ chargeOffPaise: 0, taxes: [], roundOffPaise: 0 },
            ...{ payablePaise: b.payablePaise, refundedPaise: b.refundedPaise },
          })),
      }),
    readRegime: () => yes({ regime: report.regime }),
    readBills: ({ billIds }) => yes({ bills: billIds.flatMap((id) => bills.get(id) ?? []) }),
    isMakingBills: () => yes({ making: true }),
    listOrderBills: ({ orderId }) =>
      yes({ bills: [...bills.values()].filter((b) => !b.isVoid && b.orderIds.includes(orderId)) }),
  });
  return {
    ...fake,
    bills,
    report,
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
