/** What the server answers and the screens show. All amounts are whole paise. Nothing here runs Zod. */

export const EXPENSE_KINDS = [
  'ingredients',
  'salaries',
  'rent',
  'power',
  'supplies',
  'repairs',
  'advertising',
  'fees',
  'other',
] as const;
export type ExpenseKind = (typeof EXPENSE_KINDS)[number];
/** Also the names of the ledgers in Tally. */
export const EXPENSE: Readonly<Record<ExpenseKind, string>> = {
  ingredients: 'Ingredients',
  salaries: 'Salaries',
  rent: 'Rent',
  power: 'Electricity, gas and water',
  supplies: 'Packing and cleaning',
  repairs: 'Repairs',
  advertising: 'Advertising',
  fees: 'Fees and licences',
  other: 'Other expenses',
};

export const PAID_BY = ['cash', 'upi', 'card', 'bank'] as const;
export type PaidBy = (typeof PAID_BY)[number];
export const PAID: Readonly<Record<PaidBy, string>> = {
  cash: 'Cash',
  upi: 'UPI',
  card: 'Card',
  bank: 'Bank transfer',
};

export type EntryKind = 'bill' | 'bill_less' | 'owed' | 'paid' | 'taken_back';

export interface Expense {
  readonly id: string;
  readonly day: string;
  readonly kind: ExpenseKind;
  readonly amountPaise: number;
  readonly paidBy: PaidBy;
  readonly note: string | null;
  readonly photoId: string | null;
  readonly by: string | null;
  readonly takenBack: { readonly reason: string; readonly by: string | null } | null;
}
/** Petty cash from Shifts and purchases from Stock. They stay there and are changed there. */
export interface Elsewhere {
  readonly id: string;
  readonly day: string;
  readonly amountPaise: number;
  readonly what: string;
}

/** A part is null when nobody here can say: its feature is not there. */
export interface Outside {
  readonly petty: readonly Elsewhere[] | null;
  readonly purchases: readonly Elsewhere[] | null;
}

export interface MonthFigures {
  readonly month: string;
  readonly income: {
    readonly bills: number;
    /** Without tax, which was never the restaurant's. With the rounding. */
    readonly salesPaise: number;
    /** Given back in this month, also on older bills, without tax. */
    readonly refundsPaise: number;
    /** Tax on the bills, less what credit notes took off. */
    readonly taxPaise: number;
  } | null;
  readonly expenses: readonly { readonly kind: ExpenseKind; readonly paise: number }[];
  readonly pettyPaise: number | null;
  readonly purchasesPaise: number | null;
  readonly spentPaise: number;
  /** Null without sales to compare with. Below 0 for a loss. */
  readonly profitPaise: number | null;
}

export interface Account {
  readonly customerId: string;
  /** Null once the customer was deleted. */
  readonly name: string | null;
  readonly limitPaise: number;
  /** Below 0 when a bill they had paid for became less. */
  readonly owesPaise: number;
}
export interface Entry {
  readonly id: string;
  readonly kind: EntryKind;
  readonly amountPaise: number;
  readonly billId: string | null;
  readonly billNumber: string | null;
  readonly paidBy: PaidBy | null;
  readonly note: string | null;
  readonly at: string;
  readonly by: string | null;
  readonly approvedBy: string | null;
  readonly isTakenBack: boolean;
}
export interface AccountPage {
  readonly account: Account;
  readonly entries: readonly Entry[];
  readonly total: number;
  readonly next: string | null;
}

export interface BillOnAccount {
  /** The bill that counts, if this one was corrected. */
  readonly billId: string;
  readonly number: string;
  readonly isVoid: boolean;
  readonly duePaise: number;
  readonly on: readonly {
    readonly customerId: string;
    readonly name: string | null;
    readonly paise: number;
  }[];
}

export interface FilesPage {
  readonly month: string;
  /** Why there is no file. */
  readonly gst: 'ready' | 'not_registered' | 'no_bills' | 'no_billing';
  readonly sums: {
    readonly businessBills: number;
    readonly otherBills: number;
    readonly creditNotes: number;
    /** Bills and credit notes under another scheme, such as composition. They are not in the file. */
    readonly leftOut: number;
    readonly taxablePaise: number;
    readonly cgstPaise: number;
    readonly sgstPaise: number;
    /** Liquor, which is not in GST. */
    readonly outsidePaise: number;
  } | null;
}
