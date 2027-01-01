import { rupees } from '@flicker/dock-sdk/counter/words';

/** Words for both the staff's screens and the guest's page. */

export const pointsText = (n: number): string =>
  n === 1 ? '1 point' : `${n.toLocaleString('en-IN')} points`;

export interface OfferWords {
  readonly discount: { readonly type: 'percent' | 'amount'; readonly value: number };
  readonly mostPaise: number | null;
  readonly minSpendPaise: number | null;
  readonly lastDay: string | null;
  readonly everyVisits: number | null;
  readonly hours: {
    readonly days: readonly number[];
    readonly fromMinute: number;
    readonly toMinute: number;
  } | null;
}

/** `10% off, up to ₹100`. */
export function offText({ discount, mostPaise }: Pick<OfferWords, 'discount' | 'mostPaise'>) {
  if (discount.type === 'amount') return `${rupees(discount.value)} off`;
  return `${discount.value}% off${mostPaise === null ? '' : `, up to ${rupees(mostPaise)}`}`;
}

export const WEEK = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;

/** Days in a row get one word: `Mon to Fri`. */
function daysText(days: readonly number[]): string {
  const sorted = [...days].sort((a, b) => a - b);
  const [first = 0, last = 0] = [sorted[0], sorted.at(-1)];
  if (sorted.length === 7) return 'Every day';
  return sorted.length > 2 && last - first === sorted.length - 1
    ? `${WEEK[first]} to ${WEEK[last]}`
    : sorted.map((d) => WEEK[d]).join(', ');
}

/** `3:30 pm`. */
export function minuteText(minute: number): string {
  const [hour, rest] = [Math.floor(minute / 60) % 24, minute % 60];
  const minutes = rest === 0 ? '' : `:${String(rest).padStart(2, '0')}`;
  return `${hour % 12 === 0 ? 12 : hour % 12}${minutes} ${hour < 12 ? 'am' : 'pm'}`;
}

export const hoursText = ({ days, fromMinute, toMinute }: NonNullable<OfferWords['hours']>) =>
  `${daysText(days)}, ${minuteText(fromMinute)} to ${minuteText(toMinute)}`;

const ORDINALS: Readonly<Record<number, string>> = { 1: 'every visit', 2: 'every second visit' };

/** When an offer counts, or undefined when it always does. */
export function whenText(offer: OfferWords): string | undefined {
  const { hours, everyVisits, minSpendPaise } = offer;
  const parts = [
    hours === null ? undefined : hoursText(hours),
    everyVisits === null
      ? undefined
      : `After ${ORDINALS[everyVisits] ?? `every ${everyVisits} visits`}`,
    minSpendPaise === null ? undefined : `On bills from ${rupees(minSpendPaise)}`,
  ].filter((part) => part !== undefined);
  return parts.length === 0
    ? undefined
    : parts.map((p, i) => (i === 0 ? p : p.replace(/^[OA]/, (c) => c.toLowerCase()))).join(', ');
}
