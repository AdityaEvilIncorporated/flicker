/** What the payment screens read from the server, and small words for it. Nothing here runs there. */
import { businessDate, formatPaise } from '@flicker/money';
import type { DeviceRecord } from '@flicker/dock-sdk/ui';
import type { Method, OfflinePayment } from '../offline-bodies';

export const PAYMENTS_PATH = '/api/docks/payments';
export const TAKE = 'payments.payment.take';

export const METHOD: Readonly<Record<Method, string>> = { cash: 'Cash', upi: 'UPI', card: 'Card' };
export const METHODS = [
  ['cash', 'Cash', 'c'],
  ['upi', 'UPI', 'u'],
  ['card', 'Card', 'd'],
] as const satisfies readonly (readonly [Method, string, string])[];

export interface Payment {
  id: string;
  billId: string;
  method: Method;
  amountPaise: number;
  tenderedPaise: number | null;
  reference: string | null;
  shareIndex: number | null;
  staffId: string;
  at: string;
  reversed: { at: string; reason: string; staffId: string | null } | null;
}
/** A guest paid by UPI from their own phone, or says so. No money is recorded by it. */
export interface Claim {
  readonly id: string;
  /** Where they sit. */
  readonly placeName: string;
  readonly amountPaise: number;
  /** Null while they are in their UPI app. */
  readonly saidAt: string | null;
  /** On a bill: staff wrote down a UPI payment of the same sum since. It may be the same money. */
  readonly maybeTaken?: boolean;
}
export interface BillMoney {
  billId: string | null;
  owedPaise: number;
  paidPaise: number;
  /** Part of what is paid: a customer pays it later. Missing in a copy from before there was any. */
  accountPaise?: number;
  payments: Payment[];
  returns: { id: string; method: Method; amountPaise: number; staffId: string; at: string }[];
  people: Record<string, string>;
  /** Missing in a copy from before there was any. */
  claims?: Claim[];
}

export const rupees = (paise: number) => formatPaise(paise).replace(/\.00$/, '');
const inIndia = { timeZone: 'Asia/Kolkata' } as const;
export const clockText = (at: string) =>
  new Date(at).toLocaleTimeString('en-IN', { ...inIndia, hour: 'numeric', minute: '2-digit' });
export const today = () => businessDate(new Date());
/** Without the year, which nobody says at the counter. */
export const shortNumber = (number: string) => {
  const [series, , sequence = ''] = number.split('/');
  return `${series}-${Number(sequence)}`;
};
export const billHref = (billId: string) => `#/d/billing/bills/${billId}`;

/** What somebody typed, in paise. Undefined when it is no amount. */
export function readRupees(text: string): number | undefined {
  const clean = text.replaceAll(',', '').trim();
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(clean)) return undefined;
  return Math.round(Number(clean) * 100);
}

/** What guests are likely to hand over: the sum, and the next round amounts above it. */
export function likelyCash(paise: number): number[] {
  const up = [5_000, 10_000, 20_000, 50_000].map((note) => Math.ceil(paise / note) * note);
  return [...new Set([paise, ...up])].sort((a, b) => a - b).slice(0, 4);
}

/** What a phone opens when it scans the code: whom to pay, and how much. */
export function upiLink(to: { upiId: string; name: string }, paise: number, number: string) {
  const parts = {
    pa: to.upiId,
    pn: to.name,
    am: (paise / 100).toFixed(2),
    cu: 'INR',
    tn: `Bill ${number}`,
  };
  return `upi://pay?${Object.entries(parts)
    .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
    .join('&')}`;
}

export interface Shown {
  readonly payments: readonly (Payment & { readonly unsent: boolean })[];
  readonly paidPaise: number;
  /** Of it on a customer's account, so nobody gave it yet. */
  readonly accountPaise: number;
  readonly duePaise: number;
  readonly overPaise: number;
}

/**
 * What the server knows together with what this device saved and has not sent. What is to pay comes
 * from the page of the bill, which knows it also without internet.
 */
export function shownMoney(
  billId: string,
  owedPaise: number,
  server: BillMoney | undefined,
  records: readonly Pick<DeviceRecord, 'id' | 'kind' | 'body' | 'madeAt'>[],
): Shown {
  const known = new Set(server?.payments.map((p) => p.id));
  const here = records.flatMap((r) => {
    if (r.kind !== TAKE || known.has(r.id)) return [];
    const body = r.body as OfflinePayment;
    if (body.billId !== billId) return [];
    return [{ ...body, id: r.id, at: r.madeAt, staffId: '', reversed: null, unsent: true }];
  });
  const payments = [...(server?.payments ?? []).map((p) => ({ ...p, unsent: false })), ...here];
  const paidPaise = (server?.paidPaise ?? 0) + here.reduce((sum, p) => sum + p.amountPaise, 0);
  const accountPaise = server?.accountPaise ?? 0;
  const moneyPaise = paidPaise - accountPaise;
  return {
    payments,
    paidPaise,
    accountPaise,
    duePaise: Math.max(0, owedPaise - paidPaise),
    // What is on an account goes down first, so nobody gets money back that they did not give.
    overPaise: Math.max(0, Math.min(moneyPaise - owedPaise, moneyPaise)),
  };
}

/** The parts of a split bill that nobody has paid yet, by their place. */
export function openShares(shares: readonly number[], payments: Shown['payments']) {
  const paid = new Set(payments.filter((p) => p.reversed === null).map((p) => p.shareIndex));
  return shares.flatMap((paise, index) => (paid.has(index) ? [] : [{ index, paise }]));
}
