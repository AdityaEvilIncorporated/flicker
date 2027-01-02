import { ServerError } from '@flicker/dock-sdk/ui';
import type { GuestBill } from '@flicker/schemas';
import { refusalOf } from '../common';
import { rupees } from '../model';

/** What `GET /table` answers to a guest's phone. */
export interface GuestClaim {
  readonly id: string;
  readonly mine: boolean;
  /** Only staff make one `received` or `missing`. */
  readonly state: 'paying' | 'received' | 'missing';
  readonly amountPaise: number;
  readonly shareIndex: number | null;
}
export interface TableBill extends GuestBill {
  readonly paidPaise: number;
  readonly duePaise: number;
  /** Of `duePaise`, what nobody at the table is paying. */
  readonly openPaise: number;
  readonly shares: readonly { readonly index: number; readonly paise: number }[];
  readonly claims: readonly GuestClaim[];
}
export interface GuestTable {
  readonly upiId: string | null;
  readonly bills: readonly TableBill[];
}

const REFUSALS: Readonly<Record<string, string>> = {
  due_changed: 'The bill has just changed. Look at the new amount.',
  not_found: 'This bill was replaced. Look at the new one.',
  others_paying: 'Someone at your table is already paying this.',
  no_upi: 'You cannot pay from here just now. Ask your waiter.',
  too_many: 'Please pay with your waiter.',
};

export function guestProblem(error: unknown): string {
  const reason = refusalOf(error);
  if (reason !== undefined) return REFUSALS[reason] ?? 'That did not work. Ask your waiter.';
  if (error instanceof ServerError && error.status === 0) return 'No internet. Try again.';
  return 'That did not work. Try again, or ask your waiter.';
}

/** The one line that leads to the bill from the menu and the cart. Never says more than staff did. */
export function shortWords({ bills }: GuestTable): string | undefined {
  if (bills.length === 0) return undefined;
  const claims = bills.flatMap((bill) => bill.claims);
  const due = bills.reduce((sum, bill) => sum + bill.duePaise, 0);
  if (due === 0) return 'Your bill, nothing to pay now';
  const paying = claims.filter((claim) => claim.state === 'paying');
  if (paying.some((claim) => claim.mine) || (paying.length > 0 && isAllTaken(bills))) {
    return `Your waiter checks that ${rupees(paying.reduce((sum, c) => sum + c.amountPaise, 0))} came`;
  }
  return `Your bill, ${rupees(due)} to pay`;
}

const isAllTaken = (bills: readonly TableBill[]) => bills.every((bill) => bill.openPaise === 0);
