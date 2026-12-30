import type { SetupStep } from '../signup/api';

export const SETUP_PATH = '/api/signup/setup';

export interface SetupTask {
  readonly href: string;
  readonly title: string;
  readonly detail: string;
  readonly done: boolean;
}
export interface SetupList {
  readonly restaurant: string;
  /** Still waiting for the answer to the request. */
  readonly waiting: boolean;
  readonly tasks: readonly SetupTask[];
  readonly steps: readonly SetupStep[];
}

export const doneText = (tasks: readonly SetupTask[]) =>
  `${tasks.filter((t) => t.done).length} of ${tasks.length} done`;

export const PLAN_PATH = '/api/plan';

export interface Plan {
  readonly restaurant: string;
  readonly features: readonly {
    readonly dockId: string;
    readonly name: string;
    readonly trial: { readonly endsAt: string; readonly over: boolean } | null;
    /** Taken away after this day. */
    readonly lastDay: string | null;
  }[];
  /** What counts now. Null: a price waits and the owner never agreed to any. */
  readonly monthPaise: number | null;
  /** The newest price, while it waits for the owner's yes. */
  readonly offeredPaise: number | null;
  /** Paid once. `offeredPaise` is a new one that waits for the owner's yes. */
  readonly setup: {
    readonly paise: number;
    readonly paidPaise: number;
    readonly offeredPaise: number | null;
  };
  readonly afterTrialPaise: number;
  readonly paidUntil: string | null;
  /** `payBy` is null until the owner was told by email: nothing counts down before that. */
  readonly due: {
    readonly from: string;
    readonly paise: number;
    readonly payBy: string | null;
    readonly readOnly: boolean;
  } | null;
}

/** "12 January 2027", in India. */
export const dayText = (at: string) =>
  new Date(at).toLocaleDateString('en-GB', {
    timeZone: 'Asia/Kolkata',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
