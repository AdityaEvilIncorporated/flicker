import { useServer } from '@flicker/dock-sdk/ui';
import { rupees } from '../rupees';
import { dayText } from '../setup/data';

export const PAY_PATH = '/api/pay';
export const PAY_HASH = '#/settings/plan/pay';

export interface Amount {
  /** Null: for the setup alone. */
  readonly period: { readonly from: string; readonly to: string } | null;
  readonly paise: number;
  readonly setupPaise: number;
}
export interface PaidRow {
  readonly id: string;
  readonly status: 'paid' | 'failed';
  readonly paise: number;
  readonly setupPaise: number;
  readonly from: string | null;
  readonly to: string | null;
  readonly at: string;
  readonly reference: string | null;
  readonly reason: string | null;
  /** False: it was paid already, so it goes back. */
  readonly counted: boolean | null;
  readonly last4: string | null;
  readonly network: string | null;
  readonly refund: { readonly paise: number; readonly done: boolean } | null;
}
/** `GET /api/pay`. */
export interface Pay {
  readonly test: boolean;
  readonly ways: { readonly card: boolean; readonly upi: boolean; readonly once: boolean };
  readonly now: Amount | null;
  readonly then: { readonly paise: number; readonly on: string } | null;
  /** What a new approval would be for. Null: the price is too high to be charged by itself. */
  readonly maxPaise: number | null;
  readonly confirmPaise: number;
  readonly askPhone: boolean;
  readonly autopay: {
    readonly method: 'card' | 'upi';
    readonly last4: string | null;
    readonly network: string | null;
    readonly maxPaise: number;
    readonly paused: boolean;
    readonly tooLow: boolean;
  } | null;
  /** The newest approval, when the bank has not confirmed it or has refused it. */
  readonly approval: { readonly id: string; readonly refused: boolean } | null;
  readonly next: { readonly paise: number; readonly on: string } | null;
  readonly failed: {
    readonly paise: number;
    readonly reason: string | null;
    /** The days of the tries that are left. */
    readonly tries: readonly string[];
  } | null;
  readonly charging: boolean;
  readonly payments: readonly PaidRow[];
}

/** How a new autopay can be approved here. */
export const autopayWays = ({ ways }: Pick<Pay, 'ways'>) =>
  (['card', 'upi'] as const).filter((way) => ways[way]);

/**
 * Autopay takes all that is to be paid now by itself, so the owner has nothing to do. A setup cost
 * alone is due now, and autopay comes only with the next month.
 */
export const isCovered = ({ now, next, autopay }: Pay) =>
  autopay !== null &&
  !autopay.paused &&
  next !== null &&
  (now === null || (now.period !== null && next.paise >= now.paise));

/** Online payment. `none`: this server has no payment service, so all is as before. */
export function usePay() {
  const { data, error, reload } = useServer<Pay>(PAY_PATH);
  return { pay: data, none: error?.status === 404, error, reload };
}

/**
 * What follows a yes to a price. A price above the limit of the autopay needs a new approval, and
 * after the first yes comes how to pay, when that is possible here.
 */
export function useAfterYes(
  offer: { readonly monthPaise: number; readonly was: object | null } | null | undefined,
): { readonly submit: string; readonly hash?: string } {
  const { pay } = usePay();
  if (!pay || !offer) return { submit: 'Agree' };
  const { autopay, ways } = pay;
  if (autopay !== null) {
    return offer.monthPaise > autopay.maxPaise
      ? {
          submit: `Agree and approve ${autopay.method === 'upi' ? 'autopay' : 'card'}`,
          hash: `${PAY_HASH}/${autopay.method}`,
        }
      : { submit: 'Agree' };
  }
  const possible = ways.once || ways.card || ways.upi;
  return { submit: 'Agree', ...(offer.was === null && possible ? { hash: PAY_HASH } : {}) };
}

const REASONS: Readonly<Record<string, string>> = {
  insufficient_funds: 'There was not enough balance.',
  card_declined: 'The bank declined the card.',
  payment_declined: 'The bank declined the payment.',
  card_expired: 'The card has expired.',
  mandate_expired: 'The approval has expired.',
  mandate_cancelled: 'The approval was turned off at the bank.',
  mandate_paused: 'The approval is paused at the bank.',
  payment_cancelled: 'It was cancelled.',
};
export const reasonText = (reason: string | null) =>
  REASONS[reason ?? ''] ?? 'The bank gave no clear reason.';

export const cardText = ({ last4, network }: Pick<PaidRow, 'last4' | 'network'>) =>
  last4 === null ? undefined : `${network ?? 'Card'} ending ${last4}`;

export const accountText = (autopay: NonNullable<Pay['autopay']>) =>
  cardText(autopay) ?? (autopay.method === 'upi' ? 'UPI' : 'Card');

/** "Setup and 5 January 2027 to 4 February 2027". */
export const forText = (p: Pick<PaidRow, 'setupPaise' | 'from' | 'to'>) =>
  [p.setupPaise > 0 && 'Setup', p.from && p.to && `${dayText(p.from)} to ${dayText(p.to)}`]
    .filter(Boolean)
    .join(' and ');

export const stateText = (p: PaidRow) => {
  if (p.status === 'failed') return 'Failed';
  if (p.refund !== null) {
    const what = p.refund.paise === p.paise ? '' : `${rupees(p.refund.paise)} `;
    return `${what}${p.refund.done ? 'sent' : 'going'} back`.replace(/^./, (c) => c.toUpperCase());
  }
  return p.counted === false ? 'Paid twice' : 'Paid';
};
/** The newest approval that is not autopay. */
export const approvalText = ({ refused }: NonNullable<Pay['approval']>) =>
  refused
    ? 'Your bank did not accept it for monthly payments. Try another card or account.'
    : 'Your bank has not confirmed it yet. This can take a day. Please do not do it again.';

/** "5 February 2027 and 8 February 2027". */
export const daysText = (days: readonly string[]) => days.map(dayText).join(' and ');
