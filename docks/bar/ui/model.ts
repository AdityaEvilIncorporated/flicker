/** What the bar's screens read from the server, and small words for it. Nothing here runs there. */
import type { DeviceRecord } from '@flicker/dock-sdk/ui';
import { businessDate, formatPaise } from '@flicker/money';
import { taxClassOf, type BilledLine, type TaxRow } from '../calc';
import type { RoundBody } from '../offline-bodies';
import { sellingAt, type DrinkKind, type Hours, type Method, type Selling } from '../rules';

export const BAR_PATH = '/api/docks/bar';
export const NOW_PATH = `${BAR_PATH}/now`;
export const BILLS_PATH = `${BAR_PATH}/bills`;
export const BOTTLES_PATH = `${BAR_PATH}/bottles`;
export const TABS_HREF = '#/d/bar/tabs';
export const BILLS_HREF = '#/d/bar/bills';
export const BOTTLES_HREF = '#/d/bar/bottles';
export const DRINKS_HREF = '#/d/bar/drinks';
export const RULES_HREF = '#/d/bar/rules';
export const tabHref = (id: string) => `${TABS_HREF}/t/${id}`;
export const billHref = (id: string) => `${BILLS_HREF}/b/${id}`;
export const bottleHref = (id: string) => `${BOTTLES_HREF}/b/${id}`;
export const ROUND_KIND = 'bar.round';
export const COUNT_KIND = 'bar.count';

export interface Size {
  readonly id: string;
  readonly name: string;
  readonly ml: number | null;
  readonly pricePaise: number;
}
export interface Drink {
  readonly id: string;
  readonly name: string;
  readonly kind: DrinkKind;
  readonly taxBp: number;
  readonly bottleMl: number | null;
  readonly sizes: readonly Size[];
}
export interface TabLine {
  readonly id: string;
  readonly name: string;
  readonly sizeName: string;
  readonly count: number;
  readonly unitPaise: number;
  readonly taxClass: string;
  readonly at: string;
  readonly by: string | null;
  readonly removed: { readonly reason: string; readonly by: string | null } | null;
  /** Saved on this device, and the server has not heard of it. */
  readonly isUnsent?: boolean;
}
export interface Tab {
  readonly id: string;
  readonly label: string | null;
  readonly tableName: string | null;
  readonly openedAt: string;
  readonly openedBy: string | null;
  readonly age: { readonly at: string; readonly by: string | null; readonly legalAge: number };
  readonly lines: readonly TabLine[];
  readonly bill: {
    readonly id: string;
    readonly number: string;
    readonly totalPaise: number;
  } | null;
}
export interface Rules {
  readonly legalAge: number;
  readonly hours: Hours;
  readonly taxInside: boolean;
  readonly licence: string | null;
}
export interface DryDay {
  readonly id: string;
  readonly day: string;
  readonly name: string;
}
export interface Now {
  readonly rules: Rules | null;
  readonly dryDays: readonly DryDay[];
  readonly drinks: readonly Drink[];
  readonly tabs: readonly Tab[];
  readonly tables: readonly string[];
}
export interface BillRow {
  readonly id: string;
  readonly number: string;
  readonly state: 'to_pay' | 'paid' | 'void';
  readonly totalPaise: number;
  readonly tableName: string | null;
  readonly issuedAt: string;
}
export interface Bill extends BillRow {
  readonly tabId: string;
  readonly seller: {
    readonly name: string;
    readonly legalName: string;
    readonly address: string;
    readonly licence: string | null;
  };
  readonly lines: readonly BilledLine[];
  readonly taxes: readonly TaxRow[];
  readonly subtotalPaise: number;
  readonly taxPaise: number;
  readonly roundOffPaise: number;
  readonly by: string | null;
  readonly paid: readonly { readonly method: Method; readonly amountPaise: number }[];
  readonly void: {
    readonly at: string;
    readonly by: string | null;
    readonly reason: string;
  } | null;
}
export interface Bottle {
  readonly id: string;
  readonly name: string;
  readonly kind: DrinkKind;
  readonly bottleMl: number;
  readonly ml: number;
  readonly closedBottles: number;
  readonly openMl: number;
  readonly isArchived: boolean;
  readonly peg: { readonly name: string; readonly ml: number } | null;
  readonly since: {
    readonly receivedMl: number;
    readonly soldMl: number;
    readonly spilledMl: number;
    readonly openedBottles: number;
  };
  readonly lastCount: {
    readonly at: string;
    readonly countedMl: number;
    readonly differenceMl: number;
  } | null;
}

export const METHOD_NAMES: Readonly<Record<Method, string>> = {
  cash: 'Cash',
  upi: 'UPI',
  card: 'Card',
};
export const KIND_NAMES: Readonly<Record<DrinkKind, string>> = {
  spirit: 'Spirits',
  beer: 'Beer',
  wine: 'Wine',
  other: 'Cocktails and more',
};

export const tabTitle = (tab: Pick<Tab, 'label' | 'tableName'>) =>
  [tab.tableName, tab.label].filter((one) => one !== null).join(', ') || 'Tab';
export const onTab = (tab: Tab) => tab.lines.filter((one) => one.removed === null);

/** The open tabs, with what this device poured and the server has not heard of yet. */
export function withUnsent(now: Now, records: readonly DeviceRecord[]): Tab[] {
  const tabs = new Map(now.tabs.map((one) => [one.id, one]));
  const sizes = new Map(
    now.drinks.flatMap((drink) => drink.sizes.map((size) => [size.id, { drink, size }] as const)),
  );
  for (const { kind, state, body, madeAt } of records) {
    if (state !== 'waiting' || kind !== ROUND_KIND) continue;
    const { tabId, opens, lines } = body as RoundBody;
    const tab =
      tabs.get(tabId) ??
      (opens && {
        ...{ id: tabId, label: opens.label, tableName: opens.tableName, openedAt: madeAt },
        ...{ openedBy: null, lines: [], bill: null },
        age: { at: madeAt, by: null, legalAge: now.rules?.legalAge ?? 0 },
      });
    if (!tab) continue;
    const fresh = lines.filter((one) => !tab.lines.some((line) => line.id === one.id));
    tabs.set(tabId, {
      ...tab,
      lines: [
        ...tab.lines,
        ...fresh.map(({ id, sizeId, count, unitPaise }) => {
          const known = sizes.get(sizeId);
          return {
            ...{ id, count, unitPaise, at: madeAt, by: null, removed: null, isUnsent: true },
            ...{ name: known?.drink.name ?? 'Drink', sizeName: known?.size.name ?? '' },
            taxClass: taxClassOf(known?.drink.taxBp ?? 0, now.rules?.taxInside ?? false),
          };
        }),
      ],
    });
  }
  return [...tabs.values()];
}
export const unsentCount = (records: readonly DeviceRecord[] | undefined) =>
  records?.filter((one) => one.state === 'waiting' && one.kind.startsWith('bar.')).length ?? 0;

/** Whether alcohol may be sold now. Undefined until the owner has set the rules. */
export const sellingNow = (now: Now, at: Date): Selling | undefined =>
  now.rules === null ? undefined : sellingAt(now.rules.hours, now.dryDays, at);

export const nameKey = (text: string) => text.trim().toLowerCase().replaceAll(/\s+/g, ' ');

/** ₹515, and ₹12.26 where there are paise. */
export const rupees = (paise: number) => formatPaise(paise).replace(/\.00$/, '');
/** In a column of a bill, always with paise. */
export const exact = (paise: number) =>
  paise < 0 ? `−${formatPaise(-paise)}` : formatPaise(paise);
/** What somebody typed, in paise. Undefined when it is no amount. */
export function readRupees(text: string): number | undefined {
  const clean = text.replaceAll(',', '').trim();
  return /^\d{1,7}(\.\d{1,2})?$/.test(clean) ? Math.round(Number(clean) * 100) : undefined;
}
export const rupeesTyped = (paise: number) =>
  paise % 100 === 0 ? String(paise / 100) : (paise / 100).toFixed(2);
/** Whole numbers only. Undefined when it is none or too large. */
export const readWhole = (text: string, most: number): number | undefined => {
  const clean = text.replaceAll(',', '').trim();
  return /^\d{1,7}$/.test(clean) && Number(clean) <= most ? Number(clean) : undefined;
};
/** "20" or "12.5", in hundredths of a percent. */
export const readPercent = (text: string): number | undefined => {
  const clean = text.replace('%', '').trim();
  return /^\d{1,2}(\.\d{1,2})?$/.test(clean) ? Math.round(Number(clean) * 100) : undefined;
};

const inIndia = { timeZone: 'Asia/Kolkata' } as const;
export const today = () => businessDate(new Date());
export const clockText = (at: string | Date) =>
  new Date(at).toLocaleTimeString('en-IN', { ...inIndia, hour: 'numeric', minute: '2-digit' });
export const dateText = (day: string) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString('en-IN', {
    ...{ timeZone: 'UTC', day: 'numeric', month: 'short' },
    ...(day.slice(0, 4) === today().slice(0, 4) ? {} : { year: 'numeric' }),
  });
/** The time, and the day too unless it was today. */
export function whenText(at: string): string {
  const day = businessDate(new Date(at));
  return day === today() ? clockText(at) : `${dateText(day)}, ${clockText(at)}`;
}
