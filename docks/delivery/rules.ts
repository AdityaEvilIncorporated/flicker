/** What a delivery can do next, and how an app's payout is held against the log. No database here. */

export const STAGES = ['new', 'packed', 'sent', 'delivered', 'came_back', 'cancelled'] as const;
export type Stage = (typeof STAGES)[number];
export const STEPS = ['packed', 'sent', 'delivered', 'came_back', 'cancelled', 'reopened'] as const;
export type Step = (typeof STEPS)[number];

const AFTER: Readonly<Record<Stage, readonly Step[]>> = {
  new: ['packed', 'cancelled'],
  packed: ['sent', 'cancelled'],
  sent: ['delivered', 'came_back'],
  // Somebody pressed the wrong button: it is on its way again.
  delivered: ['reopened'],
  came_back: ['sent', 'cancelled', 'reopened'],
  cancelled: [],
};
export const mayFollow = (stage: Stage, step: Step) => AFTER[stage].includes(step);
/** Where a step leaves it. The database does the same in a trigger. */
export const stageAfter = (step: Step): Stage => (step === 'reopened' ? 'sent' : step);

/** Fixed, because people would write names and addresses into free words, and steps never change. */
export const BACK_REASONS = ['nobody_there', 'refused', 'wrong_address', 'other'] as const;
export const CANCEL_REASONS = ['app', 'guest', 'not_available', 'mistake', 'other'] as const;
export type BackReason = (typeof BACK_REASONS)[number];
export type CancelReason = (typeof CANCEL_REASONS)[number];

/** Nobody of the restaurant is waiting for anything. An app's rider does not tell us more. */
export const isOpen = (one: { readonly stage: Stage; readonly riderStaffId: string | null }) =>
  one.stage === 'new' ||
  one.stage === 'packed' ||
  (one.stage === 'sent' && one.riderStaffId !== null);

type Sums = {
  readonly totalPaise: number;
  readonly billPaise: number | null;
  readonly billedLinesPaise: number | null;
};

/** What the order has that is on no bill yet: all of it, or dishes that came after the bill. */
export const unbilledPaise = (one: Sums) =>
  Math.max(0, one.totalPaise - (one.billedLinesPaise ?? 0));

/**
 * What the guest still has to pay at the door. What somebody typed wins. Otherwise it is what the
 * bills come to and what is on no bill yet, which may still get tax on top.
 */
export const toCollect = (
  one: Sums & { readonly collectPaise: number | null; readonly orderPaid: boolean },
) => (one.orderPaid ? 0 : (one.collectPaise ?? (one.billPaise ?? 0) + unbilledPaise(one)));

/** One order number is one text, however it was typed: `# 12ab 7` is `12AB7`. */
export const cleanNumber = (typed: string) =>
  typed.replaceAll(/\s+/g, '').replace(/^#+/, '').toUpperCase();
export const cleanApp = (typed: string) => typed.trim().replaceAll(/\s+/g, ' ');
export const sameApp = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export const MOST_LINES = 2_000;

export interface Logged {
  readonly id: string;
  readonly number: string;
  readonly day: string;
  readonly totalPaise: number;
  readonly stage: Stage;
}
export interface Paid {
  readonly number: string;
  readonly valuePaise: number;
  readonly paidPaise: number | null;
}
export interface Comparison {
  /** In the log of these days and not in the payout. */
  readonly missing: readonly Logged[];
  /** In the payout and nowhere in the log. */
  readonly extra: readonly Paid[];
  readonly different: readonly {
    readonly logged: Logged;
    readonly paid: Paid;
    /** What should be there. Nothing for an order that was cancelled. */
    readonly expectedPaise: number;
  }[];
  readonly same: number;
  readonly loggedPaise: number;
  readonly valuePaise: number;
  /** What the app says it paid. Null when it does not say so for every order. */
  readonly paidPaise: number | null;
}

/** Sets an app's list beside ours. It only shows: nothing is put right by itself. */
export function compare(
  logged: readonly Logged[],
  paid: readonly Paid[],
  days: { readonly fromDay: string; readonly toDay: string },
): Comparison {
  const ours = new Map(logged.map((one) => [one.number, one]));
  const theirs = new Set(paid.map((one) => one.number));
  const expected = (one: Logged) => (one.stage === 'cancelled' ? 0 : one.totalPaise);
  const inDays = logged.filter((one) => one.day >= days.fromDay && one.day <= days.toDay);
  const extra: Paid[] = [];
  const different: Comparison['different'][number][] = [];
  let same = 0;
  for (const one of paid) {
    // By number alone: an order close to midnight is on another day in their list.
    const mine = ours.get(one.number);
    if (mine === undefined) extra.push(one);
    else if (expected(mine) === one.valuePaise) same += 1;
    else different.push({ logged: mine, paid: one, expectedPaise: expected(mine) });
  }
  const sum = (all: readonly number[]) => all.reduce((a, b) => a + b, 0);
  return {
    missing: inDays.filter((one) => one.stage !== 'cancelled' && !theirs.has(one.number)),
    ...{ extra, different, same },
    loggedPaise: sum(inDays.map(expected)),
    valuePaise: sum(paid.map((one) => one.valuePaise)),
    paidPaise: paid.every((one) => one.paidPaise !== null)
      ? sum(paid.map((one) => one.paidPaise ?? 0))
      : null,
  };
}
