import { readTaxClass } from '@flicker/money';
import type { BillChange, ChangeEntry, HourCount, SoldItem } from '@flicker/schemas';

/** What the server answers and the screens and the Excel file show. Only sums, all in whole paise. */

export interface Span {
  readonly fromDay: string;
  readonly toDay: string;
}
type People = Readonly<Record<string, string>>;

/** Adding up what is on the bills: the first five give `totalPaise`. */
export interface BillSums {
  readonly bills: number;
  readonly taxablePaise: number;
  readonly cgstPaise: number;
  readonly sgstPaise: number;
  readonly vatPaise: number;
  readonly roundOffPaise: number;
  readonly totalPaise: number;
  /** Already taken off. */
  readonly discountPaise: number;
  /** Already in it. */
  readonly serviceChargePaise: number;
  /** Given back on these days, also on older bills. */
  readonly refundedPaise: number;
  readonly chargeOffPaise: number;
}
export type BillDay = BillSums & { readonly day: string };

export interface Method {
  readonly method: 'cash' | 'upi' | 'card';
  /** Without what was taken back or given back on these days. */
  readonly paise: number;
}
export interface OrderChannel {
  readonly channel: 'dine_in' | 'parcel' | 'delivery';
  readonly orders: number;
  readonly amountPaise: number;
}
export interface OrderDay {
  readonly day: string;
  readonly orders: number;
  readonly amountPaise: number;
}

/** More days than this, and the drawers are left out: Shifts lists them one by one. */
export const DRAWER_DAYS = 92;
export interface Drawers {
  readonly closed: number;
  /** All differences together: below 0 when cash was missing. */
  readonly differencePaise: number;
  /** Shifts with a difference and no reason. */
  readonly unexplained: number;
  /** Nobody knew what should have been in these. */
  readonly notCompared: number;
  readonly pettyPaise: number;
}

/** Why there may be more than these figures show. */
export interface Missing {
  /** Used on these days, and silent since. They may hold something that was not sent. */
  readonly devices: readonly { readonly name: string; readonly lastSeenAt: string }[];
  /** Records from these days that wait for a manager. */
  readonly held: number;
}

/** A part is null while its feature is off and has nothing from these days. */
export interface Summary extends Span {
  readonly bills: { readonly all: BillSums; readonly days: readonly BillDay[] } | null;
  readonly orders: {
    readonly channels: readonly OrderChannel[];
    readonly days: readonly OrderDay[];
  } | null;
  readonly paid: readonly Method[] | null;
  readonly drawers: Drawers | null;
  /** True for more than `DRAWER_DAYS`, while Shifts is on. */
  readonly drawersLeftOut: boolean;
  readonly missing: Missing;
}

export interface Items extends Span {
  /** `orders`: as ordered, because nothing was billed here. */
  readonly source: 'bills' | 'orders' | null;
  readonly items: readonly SoldItem[];
  /** On the menu now and not sold. Null without a menu. */
  readonly unsold: readonly string[] | null;
  readonly missing: Missing;
}
export interface Hours extends Span {
  readonly source: 'bills' | 'orders' | null;
  readonly hours: readonly HourCount[];
  readonly missing: Missing;
}

interface Amounts {
  readonly taxablePaise: number;
  readonly cgstPaise: number;
  readonly sgstPaise: number;
  readonly vatPaise: number;
}
export interface TaxRate extends Amounts {
  readonly kind: 'gst' | 'vat' | 'none';
  /** In percent. 0 for `none`. */
  readonly rate: number;
}
export interface Taxes {
  /** Bills with GST on them, less the credit notes of these days. */
  readonly rates: readonly TaxRate[];
  readonly all: Amounts;
  /** What credit notes took off. It is already taken off above. */
  readonly credited: Amounts;
  /** Sold on bills without GST, as the restaurant was registered then. Liquor VAT is above. */
  readonly withoutGst: readonly {
    readonly regime: 'composition' | 'unregistered';
    readonly taxablePaise: number;
  }[];
}

export type ChangeKind = BillChange | 'cancelled_item' | 'confirmed_at_table';
export const CHANGE_KINDS = [
  'discount',
  'void',
  'refund',
  'correction',
  'duplicate',
  'service_charge',
  'service_charge_off',
  'cancelled_item',
  'confirmed_at_table',
] as const satisfies readonly ChangeKind[];
export const CHANGE: Readonly<Record<ChangeKind, string>> = {
  discount: 'Discounts',
  void: 'Voided bills',
  refund: 'Refunds',
  correction: 'Corrected bills',
  duplicate: 'Billed twice',
  service_charge: 'Service charge, with the guest’s OK',
  service_charge_off: 'Service charge taken off',
  cancelled_item: 'Dishes cancelled after ordering',
  confirmed_at_table: 'Confirmed at the table',
};
export interface ChangeSum {
  readonly kind: ChangeKind;
  readonly count: number;
  readonly amountPaise: number;
}
export interface TaxPage extends Span {
  readonly taxes: Taxes | null;
  readonly changes: readonly ChangeSum[];
  readonly missing: Missing;
}
export interface Changes {
  readonly changes: readonly ChangeEntry[];
  readonly people: People;
  readonly total: number;
  readonly totalPaise: number;
  readonly next: string | null;
}

const NONE: BillSums = {
  ...{ bills: 0, taxablePaise: 0, cgstPaise: 0, sgstPaise: 0, vatPaise: 0, roundOffPaise: 0 },
  ...{ totalPaise: 0, discountPaise: 0, serviceChargePaise: 0, refundedPaise: 0 },
  chargeOffPaise: 0,
};
export const addBills = (days: readonly BillSums[]): BillSums => {
  const sum = (key: keyof BillSums) => days.reduce((all, day) => all + day[key], 0);
  return Object.fromEntries(
    (Object.keys(NONE) as (keyof BillSums)[]).map((key) => [key, sum(key)]),
  ) as unknown as BillSums;
};
export const keptPaise = (sums: BillSums): number =>
  sums.totalPaise - sums.refundedPaise - sums.chargeOffPaise;

const KEYS = ['taxablePaise', 'cgstPaise', 'sgstPaise', 'vatPaise'] as const;
const NOTHING: Amounts = { taxablePaise: 0, cgstPaise: 0, sgstPaise: 0, vatPaise: 0 };
const plus = (a: Amounts, b: Amounts, sign = 1): Amounts =>
  Object.fromEntries(KEYS.map((key) => [key, a[key] + sign * b[key]])) as unknown as Amounts;

/**
 * Tax by rate, from sums by tax class. Prices with the tax inside and on top of them have classes of
 * their own, and belong to one rate here.
 */
export function toTaxes(
  rows: readonly {
    readonly regime: 'regular' | 'composition' | 'unregistered';
    readonly taxClass: string;
    readonly billed: Amounts;
    readonly credited: Amounts;
  }[],
): Taxes {
  const rates = new Map<string, TaxRate>();
  const without = new Map<'composition' | 'unregistered', number>();
  let credited = NOTHING;
  for (const row of rows) {
    const { regime, taxClass } = row;
    const read = readTaxClass(taxClass);
    if (read === null) throw new Error('A saved bill has a tax that cannot be read');
    const net = plus(row.billed, row.credited, -1);
    if (regime !== 'regular' && read.kind !== 'vat') {
      without.set(regime, (without.get(regime) ?? 0) + net.taxablePaise);
      continue;
    }
    credited = plus(credited, row.credited);
    const rate = read.rateBp / 100;
    const kind = rate === 0 || read.kind === 'exempt' ? 'none' : read.kind;
    const key = `${kind} ${kind === 'none' ? 0 : rate}`;
    const before = rates.get(key) ?? { kind, rate: kind === 'none' ? 0 : rate, ...NOTHING };
    rates.set(key, { kind, rate: before.rate, ...plus(before, net) });
  }
  const order = { gst: 0, vat: 1, none: 2 };
  const sorted = [...rates.values()].sort(
    (a, b) => order[a.kind] - order[b.kind] || a.rate - b.rate,
  );
  return {
    rates: sorted,
    all: sorted.reduce<Amounts>((sum, rate) => plus(sum, rate), NOTHING),
    credited,
    withoutGst: [...without].map(([regime, taxablePaise]) => ({ regime, taxablePaise })),
  };
}

export const rateName = ({ kind, rate }: Pick<TaxRate, 'kind' | 'rate'>): string =>
  kind === 'none' ? 'No tax' : `${kind === 'gst' ? 'GST' : 'VAT'} ${rate}%`;
export const METHOD: Readonly<Record<Method['method'], string>> = {
  cash: 'Cash',
  upi: 'UPI',
  card: 'Card',
};
export const CHANNEL: Readonly<Record<OrderChannel['channel'], string>> = {
  dine_in: 'Eat here',
  parcel: 'Parcel',
  delivery: 'Delivery',
};
export const REGIME = {
  composition: 'Sold under composition, no GST on the bill',
  unregistered: 'Sold without GST registration',
} as const;
