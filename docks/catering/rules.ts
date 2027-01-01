import { computeFullBill, gstRatesOn, readTaxClass } from '@flicker/money';

/** What a quote comes to and how an event stands. Screens and the server use the same code. */

/** One dish or service. */
export interface QuoteLine {
  readonly name: string;
  readonly note: string | null;
  /** Null: one for every guest. */
  readonly count: number | null;
  /** Null: it is included in another price. */
  readonly unitPaise: number | null;
}
export const NO_TAX = 'exempt';
/** What we know of the restaurant and GST. `unknown`: it has a number, and Billing was told no more. */
export type Tax = 'no_gstin' | 'composition' | 'regular' | 'unknown';
export const mayCharge = (tax: Tax): boolean => tax === 'regular' || tax === 'unknown';

export const MOST_PAISE = 100_000_000_000;

/** The GST classes that can be chosen on this day, on top of the prices or inside them. */
export const taxClassesOn = (day: string): readonly string[] => [
  NO_TAX,
  ...gstRatesOn(day)
    .filter((rate) => rate > 0)
    .flatMap((rate) => [`gst_${rate}`, `gst_${rate}_incl`]),
];

export const amountOf = ({ count, unitPaise }: QuoteLine, guests: number): number =>
  (unitPaise ?? 0) * (count ?? guests);

/** Undefined when it is more than can be worked out exactly, which no event comes near. */
export function totalsOf(lines: readonly QuoteLine[], guests: number, code: string) {
  const taxClass = readTaxClass(code);
  if (taxClass === null || taxClass.kind === 'vat') throw new RangeError('Not a tax for an event');
  const amounts = lines.map((line) => amountOf(line, guests));
  if (amounts.reduce((sum, one) => sum + one, 0) > MOST_PAISE) return undefined;
  const bill = computeFullBill({
    lines: amounts.map((amount) => ({ amount, taxClass })),
    // Whoever charges no GST chooses the class without tax.
    ...{ discount: null, regime: 'regular', serviceCharge: null, round: true },
  });
  return {
    subtotalPaise: bill.subtotal,
    taxablePaise: bill.taxable,
    cgstPaise: bill.cgst,
    sgstPaise: bill.sgst,
    roundOffPaise: bill.roundOff,
    totalPaise: bill.total,
  };
}
export type Totals = NonNullable<ReturnType<typeof totalsOf>>;

/** `waiting`: for the customer. `asked`: the customer wants a change, so it waits for us. */
export type EventState =
  'draft' | 'waiting' | 'asked' | 'expired' | 'agreed' | 'over' | 'cancelled';

export function stateOf(event: {
  readonly isCancelled: boolean;
  /** The newest version that was sent. */
  readonly sent:
    | {
        readonly day: string;
        readonly validUntil: string;
        readonly isAgreed: boolean;
        readonly askedChange: boolean;
      }
    | undefined;
  readonly today: string;
}): EventState {
  const { isCancelled, sent, today } = event;
  if (isCancelled) return 'cancelled';
  if (sent === undefined) return 'draft';
  if (sent.isAgreed) return sent.day < today ? 'over' : 'agreed';
  if (sent.askedChange) return 'asked';
  return sent.validUntil < today ? 'expired' : 'waiting';
}

export interface Moved {
  readonly id: string;
  readonly kind: 'payment' | 'refund' | 'undo';
  readonly amountPaise: number;
  readonly undoesId: string | null;
}
/** What the customer has paid, less what was given back. An entry taken back counts for nothing. */
export function paidOf(moves: readonly Moved[]): number {
  const undone = new Set(moves.map((one) => one.undoesId));
  return moves
    .filter((one) => one.kind !== 'undo' && !undone.has(one.id))
    .reduce((sum, one) => sum + (one.kind === 'payment' ? 1 : -1) * one.amountPaise, 0);
}

/** The address of the customer's page in the diner app. */
export const pageAddress = (app: string, place: string, event: string): string =>
  `${app}/#/d/catering/quote/${place}/${event}`;

/** What staff send with the link. */
export const messageOf = (about: {
  readonly restaurant: string;
  readonly name: string | null;
  readonly title: string;
  readonly page: string;
}): string =>
  `${about.name === null ? 'Hello' : `Hello ${about.name}`}, here is the quote for ${about.title} from ${about.restaurant}. You can agree or ask for a change here: ${about.page}`;
