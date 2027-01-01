import type { MonthFigures } from '../figures';
import { spentElsewhere, sumExpenses } from './expenses';
import { spanOf, type Sources } from './store';

const add = <T>(all: readonly T[], of: (one: T) => number) =>
  all.reduce((n, one) => n + of(one), 0);

/**
 * What is left of a month, roughly. Sales are what the bills say without their tax, which is never the
 * restaurant's. What was given back counts in the month it was given back.
 */
export async function readMonth(from: Sources, month: string): Promise<MonthFigures> {
  const span = spanOf(month);
  const days = await from.billing.sumBillDays(span);
  const taxes = await from.billing.sumTaxes(span);
  const expenses = await sumExpenses(from, span);
  const { petty, purchases } = await spentElsewhere(from, span);

  let income: MonthFigures['income'] = null;
  if (days.ok && taxes.ok) {
    const { rows } = days.value;
    const billedTax = add(rows, (d) => d.cgstPaise + d.sgstPaise + d.vatPaise);
    const creditedTax = add(
      taxes.value.rows,
      ({ credited: c }) => c.cgstPaise + c.sgstPaise + c.vatPaise,
    );
    income = {
      bills: add(rows, (d) => d.bills),
      salesPaise: add(rows, (d) => d.totalPaise) - billedTax,
      refundsPaise: add(rows, (d) => d.refundedPaise + d.chargeOffPaise) - creditedTax,
      taxPaise: billedTax - creditedTax,
    };
  }
  const pettyPaise = petty && add(petty, (one) => one.amountPaise);
  const purchasesPaise = purchases && add(purchases, (one) => one.amountPaise);
  const spentPaise = add(expenses, (one) => one.paise) + (pettyPaise ?? 0) + (purchasesPaise ?? 0);
  return {
    ...{ month, income, expenses, pettyPaise, purchasesPaise, spentPaise },
    profitPaise: income && income.salesPaise - income.refundsPaise - spentPaise,
  };
}
