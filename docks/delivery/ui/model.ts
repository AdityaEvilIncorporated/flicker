/** What the delivery screens read from the server, and small words for it. Nothing here runs there. */
import type { DeviceRecord } from '@flicker/dock-sdk/ui';
import { businessDate, formatPaise } from '@flicker/money';
import type { AddBody, EndBody } from '../offline-bodies';
import type { BackReason, CancelReason, Comparison, Stage, Step } from '../rules';

export const DELIVERY_PATH = '/api/docks/delivery';
export const OPEN_PATH = `${DELIVERY_PATH}/open`;
export const RUNS_PATH = `${DELIVERY_PATH}/runs`;
export const BOARD_HREF = '#/d/delivery/board';
export const CASH_HREF = '#/d/delivery/cash';
export const PAYOUTS_HREF = '#/d/delivery/payouts';
export const deliveryHref = (id: string) => `${BOARD_HREF}/one/${id}`;
export const ADD_KIND = 'delivery.add';
export const END_KIND = 'delivery.end';

export interface Line {
  readonly id: string;
  readonly name: string;
  readonly details: string | null;
  readonly unit: 'piece' | 'gram';
  readonly quantity: number;
  readonly isCancelled: boolean;
  readonly isPacked: boolean;
}
/** Money and the customer are only there for who may see them. */
export interface Delivery {
  readonly id: string;
  readonly orderId: string | null;
  readonly orderLabel: string | null;
  readonly app: string | null;
  readonly appNumber: string | null;
  readonly stage: Stage;
  readonly takenAt: string;
  readonly riderStaffId: string | null;
  readonly rider: string | null;
  readonly lines: readonly Line[];
  readonly customer?: {
    readonly id: string;
    readonly name: string | null;
    readonly hasPhone: boolean;
  } | null;
  readonly address?: string | null;
  readonly totalPaise?: number;
  readonly collectPaise?: number;
  readonly orderPaid?: boolean;
  /** Something in it is on no bill yet, so what to collect may still get tax on top. */
  readonly taxMayFollow?: boolean;
}
export interface Deliveries {
  readonly deliveries: readonly Delivery[];
  readonly total: number;
}
export interface Whole extends Delivery {
  readonly steps: readonly {
    readonly id: string;
    readonly step: Step;
    readonly reason: string | null;
    readonly at: string;
    readonly cashPaise: number | null;
    readonly rider: string | null;
    readonly by: string | null;
  }[];
}
export interface Choices {
  readonly apps: readonly string[];
  readonly riders: readonly { readonly id: string; readonly name: string }[];
}

type Called = Pick<Delivery, 'app' | 'appNumber' | 'orderLabel'>;
export interface Run extends Called {
  readonly id: string;
  readonly address: string | null;
  readonly name: string | null;
  readonly phone: string | null;
  readonly collectPaise: number;
  readonly lines: readonly Pick<Line, 'name' | 'unit' | 'quantity'>[];
}
export interface Runs {
  readonly runs: readonly Run[];
  readonly ended: readonly (Called & {
    readonly id: string;
    readonly step: 'delivered' | 'came_back';
    readonly cashPaise: number | null;
    readonly at: string;
  })[];
  readonly heldPaise: number;
}
export type Payout = Comparison & {
  readonly id: string;
  readonly app: string;
  readonly fromDay: string;
  readonly toDay: string;
  readonly addedAt: string;
  readonly isRemoved: boolean;
  readonly by: string | null;
};

/** What staff call it. */
export function titleOf(one: Called & { readonly customer?: Delivery['customer'] }): string {
  if (one.app !== null) return `${one.app} ${one.appNumber ?? ''}`.trim();
  if (one.orderLabel !== null) return `Order ${one.orderLabel}`;
  return one.customer?.name ?? 'Delivery';
}

const waiting = (records: readonly DeviceRecord[] | undefined, kind: string) =>
  (records ?? []).filter((one) => one.state === 'waiting' && one.kind === kind);
export const unsentCount = (records: readonly DeviceRecord[] | undefined) =>
  waiting(records, ADD_KIND).length + waiting(records, END_KIND).length;
/** Typed on this device, and the server has not heard of them yet. */
export const unsentAdds = (records: readonly DeviceRecord[] | undefined) =>
  waiting(records, ADD_KIND).map((one) => ({ id: one.id, ...(one.body as AddBody) }));

/** A run that this device says is over leaves the page at once, with its address and number. */
export function withEnded(data: Runs, records: readonly DeviceRecord[] | undefined): Runs {
  let { runs, ended, heldPaise } = data;
  for (const { body, madeAt } of waiting(records, END_KIND)) {
    const end = body as EndBody;
    const run = runs.find((one) => one.id === end.deliveryId);
    if (run === undefined) continue;
    const cashPaise = end.step === 'delivered' ? end.cashPaise : null;
    runs = runs.filter((one) => one !== run);
    heldPaise += cashPaise ?? 0;
    const { id, app, appNumber, orderLabel } = run;
    ended = [
      { id, app, appNumber, orderLabel, step: end.step, cashPaise, at: madeAt },
      ...ended.filter((one) => one.id !== id),
    ];
  }
  return { runs, ended, heldPaise };
}

export const quantityText = ({ unit, quantity }: Pick<Line, 'unit' | 'quantity'>) =>
  unit === 'piece'
    ? String(quantity)
    : quantity >= 1_000
      ? `${quantity / 1_000} kg`
      : `${quantity} g`;
export const linesText = (lines: readonly Pick<Line, 'name' | 'unit' | 'quantity'>[]) =>
  lines.map((one) => `${quantityText(one)} ${one.name}`).join(', ');

/** "2 Masala Dosa" on a line of its own. Without a number it is one. */
export function readItems(text: string): { name: string; count: number }[] {
  return text.split('\n').flatMap((row) => {
    const clean = row.trim();
    if (clean === '') return [];
    const found = /^(\d{1,3})\s*[x×]?\s+(\S.*)$/i.exec(clean);
    const count = Number(found?.[1] ?? 1);
    return found?.[2] === undefined || count === 0
      ? [{ name: clean.slice(0, 120), count: 1 }]
      : [{ name: found[2].slice(0, 120), count }];
  });
}

export const BACK_WORDS: Readonly<Record<BackReason, string>> = {
  nobody_there: 'Nobody there',
  refused: 'Did not want it',
  wrong_address: 'Wrong address',
  other: 'Something else',
};
export const CANCEL_WORDS: Readonly<Record<CancelReason, string>> = {
  app: 'The app cancelled it',
  guest: 'The guest cancelled it',
  not_available: 'We cannot make it',
  mistake: 'Typed by mistake',
  other: 'Something else',
};
export const reasonWords = (reason: string): string =>
  ({ ...BACK_WORDS, ...CANCEL_WORDS, in_orders: 'Cancelled in Orders' })[reason] ?? '';

export function stageText({ stage, rider }: Pick<Delivery, 'stage' | 'rider'>): string {
  const words: Record<Stage, string> = {
    new: 'To pack',
    packed: 'Packed',
    sent: rider === null ? 'With the app’s rider' : `With ${rider}`,
    delivered: 'Delivered',
    came_back: 'Came back',
    cancelled: 'Cancelled',
  };
  return words[stage];
}

export const rupees = (paise: number) => formatPaise(paise).replace(/\.00$/, '');
/** What somebody typed, in paise. Undefined when it is no amount. */
export function readRupees(text: string): number | undefined {
  const clean = text.replaceAll(/[,₹\s]/g, '');
  return /^\d{1,7}(\.\d{1,2})?$/.test(clean) ? Math.round(Number(clean) * 100) : undefined;
}

const inIndia = { timeZone: 'Asia/Kolkata' } as const;
export const today = () => businessDate(new Date());
export const clockText = (at: string) =>
  new Date(at).toLocaleTimeString('en-IN', { ...inIndia, hour: 'numeric', minute: '2-digit' });
export const dateText = (day: string) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString('en-IN', {
    ...{ timeZone: 'UTC', day: 'numeric', month: 'short' },
    ...(day.slice(0, 4) === today().slice(0, 4) ? {} : { year: 'numeric' }),
  });
export const daysText = (from: string, to: string) =>
  from === to ? dateText(from) : `${dateText(from)} to ${dateText(to)}`;
/** The time, and the day too unless it was today. */
export function whenText(at: string): string {
  const day = businessDate(new Date(at));
  return day === today() ? clockText(at) : `${dateText(day)}, ${clockText(at)}`;
}
