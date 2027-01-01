import { ServerError } from '@flicker/dock-sdk/ui';
import type { GuestBill } from '@flicker/schemas';
import { refusalOf } from '../common';
import { rupees } from '../model';

/** What `GET /table` answers to a guest's phone. */
export interface GuestClaim {
  readonly id: string;
  readonly mine: boolean;
  /** `said` is what a guest says. Only `received` was seen by staff. */
  readonly state: 'paying' | 'said' | 'received' | 'missing';
  readonly amountPaise: number;
  readonly shareIndex: number | null;
}
export interface TableBill extends GuestBill {
  readonly paidPaise: number;
  readonly duePaise: number;
  /** Of `duePaise`, what nobody at the table is paying or said they paid. */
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
  const mine = claims.find((claim) => claim.mine && claim.state === 'paying');
  if (mine) return `Did you pay ${rupees(mine.amountPaise)}?`;
  const due = bills.reduce((sum, bill) => sum + bill.duePaise, 0);
  if (due === 0) return 'Your bill, nothing to pay now';
  const said = claims.filter((claim) => claim.state === 'said');
  if (said.length > 0 && bills.every((bill) => bill.openPaise === 0)) {
    return `Your waiter checks that ${rupees(said.reduce((sum, c) => sum + c.amountPaise, 0))} came`;
  }
  return `Your bill, ${rupees(due)} to pay`;
}
