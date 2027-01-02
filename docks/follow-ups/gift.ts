/** What a restaurant can promise with a message. Shared by the server and the screens. */

interface Terms {
  /** The food has to come to this much. */
  readonly minSpendPaise: number | null;
  /** The last day is so many days after the message. */
  readonly days: number;
}
export type GiftTerms = Terms &
  (
    | { readonly what: 'percent'; readonly percent: number; readonly mostPaise: number | null }
    | { readonly what: 'amount'; readonly paise: number }
    /** Staff put the dish on the bill, and its price comes off. */
    | { readonly what: 'dish'; readonly dish: string; readonly paise: number }
  );
/** What one message said. */
export interface SentGift {
  readonly words: string;
  readonly code: string;
  readonly lastDay: string;
}

const RUPEES = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 });
export const inRupees = (paise: number): string => `₹${RUPEES.format(paise / 100)}`;

/** As the bill prints it. */
export const giftName = (gift: GiftTerms): string =>
  gift.what === 'percent'
    ? `${gift.percent}% off`
    : gift.what === 'amount'
      ? `${inRupees(gift.paise)} off`
      : `Free ${gift.dish}`;

/** As the guest reads it, with everything that it depends on. */
export function giftWords(gift: GiftTerms): string {
  const most =
    gift.what === 'percent' && gift.mostPaise !== null ? `, up to ${inRupees(gift.mostPaise)}` : '';
  const least =
    gift.minSpendPaise === null ? '' : `, on a bill of ${inRupees(gift.minSpendPaise)} or more`;
  return `${giftName(gift)}${most}${least}`;
}

const DAY = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'long', timeZone: 'UTC' });
/** `2027-01-15` as `15 January`. */
export const dayText = (day: string): string => DAY.format(new Date(`${day}T00:00:00Z`));
export const addDays = (day: string, days: number): string =>
  new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

export const giftLine = ({ words, code, lastDay }: SentGift): string =>
  `For you: ${words}. Show the code ${code} by ${dayText(lastDay)}. It works once.`;
