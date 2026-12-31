import { reasonText, type DeviceRecord, type OpenRecord } from '@flicker/dock-sdk/ui';
import { billTitle, businessDate } from '@flicker/money';
import { formatNumber, splitByItem, splitByPerson, withoutCharge, workOut } from '../calc';
import type { OfflineBill, Split } from '../offline-bodies';
import type { Bill } from './model';
import { REASONS } from './reasons';

/** A bill as the server gave it in the answer to a change, and when. */
export interface News {
  readonly at: number;
  readonly bill: Bill;
}

/** Bills as the server gave them, with what this device saved since. Pure, so it is tested alone. */

export interface ShownBill extends Bill {
  /** For a bill the server does not have: only on this device, held for a manager, or refused. */
  where?: 'device' | 'held' | 'refused';
  /** Something about it is on this device only. */
  unsent: boolean;
  notes: string[];
}

export const KIND = {
  issue: 'billing.bill.issue',
  split: 'billing.bill.split',
  chargeOff: 'billing.charge.off',
} as const;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const isBill = (body: unknown): body is OfflineBill =>
  isObject(body) &&
  isObject(body['number']) &&
  isObject(body['rules']) &&
  Array.isArray(body['lines']);

/** The bill on the paper, as the server will show it. Undefined: made by an older or newer app. */
export function fromRecord(record: {
  id: string;
  madeAt: string;
  body: unknown;
}): ShownBill | undefined {
  const { id, madeAt, body } = record;
  if (!isBill(body)) return undefined;
  try {
    const { rules, business, number, discount } = body;
    const bill = workOut({ ...body, serviceCharge: body.serviceCharge !== null });
    const title = billTitle(rules.regime, business.gstin);
    return {
      billId: id,
      number: formatNumber(number.series, number.financialYear, number.sequence),
      title,
      serviceCode:
        title === 'TAX INVOICE' ? ((rules.serviceCode as string | undefined) ?? '9963') : null,
      regime: rules.regime,
      business,
      buyer: body.buyer ?? null,
      day: businessDate(new Date(madeAt)),
      issuedAt: madeAt,
      label: body.label,
      lines: body.lines.map((l, i) => {
        const taxed = bill.lines[i];
        return {
          ...l,
          position: i + 1,
          taxablePaise: taxed?.taxable ?? 0,
          cgstPaise: taxed?.cgst ?? 0,
          sgstPaise: taxed?.sgst ?? 0,
          vatPaise: taxed?.vat ?? 0,
        };
      }),
      subtotalPaise: bill.subtotal,
      discount: discount && { ...discount, amountPaise: bill.discount },
      serviceCharge: bill.serviceCharge && {
        percent: bill.serviceCharge.percent,
        amountPaise: bill.serviceCharge.amount,
        taxClass: bill.serviceCharge.taxClass,
        cgstPaise: bill.serviceCharge.cgst,
        sgstPaise: bill.serviceCharge.sgst,
        takenOff: null,
      },
      roundToRupee: rules.roundToRupee,
      roundOffPaise: bill.roundOff,
      totalPaise: bill.total,
      payablePaise: bill.total,
      void: null,
      refunds: [],
      refundedPaise: 0,
      people: {},
      numbers: {},
      split: null,
      unsent: false,
      notes: [],
    };
  } catch {
    return undefined;
  }
}

/** Whether the charge can come off: no refund took a part of it, and it is not more than is left. */
export function canTakeChargeOff(bill: Bill): boolean {
  const { serviceCharge: charge, creditNotes = [] } = bill;
  if (charge === null || charge.takenOff !== null || bill.void !== null) return false;
  if (creditNotes.some((n) => n.lines.some((l) => l.position === 0))) return false;
  return chargeOf(bill, charge) <= bill.payablePaise - bill.refundedPaise;
}

/** What the bill becomes less by without it. */
const chargeOf = (bill: Bill, charge: NonNullable<Bill['serviceCharge']>): number =>
  withoutCharge({
    ...bill,
    charge: { taxable: charge.amountPaise, cgst: charge.cgstPaise, sgst: charge.sgstPaise },
  }).amountPaise;

/** The bill without its service charge, as the server works it out. */
function takeOff(bill: ShownBill): ShownBill {
  const { serviceCharge: charge } = bill;
  if (charge === null || charge.takenOff !== null || bill.void !== null) return bill;
  const amountPaise = chargeOf(bill, charge);
  return {
    ...bill,
    serviceCharge: { ...charge, takenOff: { amountPaise } },
    payablePaise: bill.totalPaise - amountPaise,
    // It was for another amount.
    split: null,
  };
}

/** Who pays how much. Null: an item is nobody's. */
export function partsOf(bill: Pick<Bill, 'payablePaise' | 'lines'>, split: Split): number[] | null {
  if (split.kind === 'equal') return splitByPerson(bill.payablePaise, split.people);
  const lines = bill.lines.map((l) => ({
    position: l.position,
    paise: l.taxablePaise + l.cgstPaise + l.sgstPaise + l.vatPaise,
  }));
  return splitByItem(bill.payablePaise, lines, split.people);
}

function apply(bill: ShownBill, kind: string, body: Record<string, unknown>): ShownBill {
  if (kind === KIND.chargeOff) return takeOff(bill);
  const split = body['split'] as Split;
  if (kind !== KIND.split || body['payablePaise'] !== bill.payablePaise) return bill;
  const parts = partsOf(bill, split);
  return parts === null
    ? bill
    : {
        ...bill,
        split: { kind: split.kind, parts: parts.map((amountPaise) => ({ amountPaise })) },
      };
}

const WHAT: Record<string, string> = {
  [KIND.split]: 'The split was not saved',
  [KIND.chargeOff]: 'The service charge is still on it',
};

/** Whether the server took it after the answer on the screen was asked for. */
const isNews = ({ sentAt, outcome }: DeviceRecord, loadedAt: number | undefined) =>
  (outcome?.status === 'saved' || outcome?.status === 'review') &&
  loadedAt !== undefined &&
  sentAt !== undefined &&
  sentAt >= loadedAt;

export function withDevice(
  bills: readonly Bill[],
  {
    loadedAt,
    news,
    records,
    open,
  }: {
    loadedAt: number | undefined;
    news: readonly News[];
    records: readonly DeviceRecord[];
    open: readonly OpenRecord[];
  },
): ShownBill[] {
  const shown = new Map<string, ShownBill>(
    bills.map((b) => [b.billId, { ...b, unsent: false, notes: [] }]),
  );
  for (const { at, bill } of news) {
    if (at >= (loadedAt ?? 0)) shown.set(bill.billId, { ...bill, unsent: false, notes: [] });
  }
  for (const record of open) {
    if (record.kind !== KIND.issue || record.status !== 'held' || shown.has(record.id)) continue;
    const own = records.find((r) => r.id === record.id);
    const bill = fromRecord(isBill(record.body) || !own ? record : own);
    if (bill) shown.set(record.id, { ...bill, where: 'held' });
  }
  for (const record of records) {
    const { id, kind, body, state } = record;
    if (state === 'seen' || (state === 'sent' && !isNews(record, loadedAt))) continue;
    if (kind === KIND.issue) {
      if (shown.has(id)) continue;
      const bill = fromRecord(record);
      if (!bill) continue;
      if (state === 'stuck') {
        const notes = ['The server refused it. It is only here.'];
        shown.set(id, { ...bill, where: 'refused', notes });
      } else shown.set(id, state === 'waiting' ? { ...bill, where: 'device', unsent: true } : bill);
      continue;
    }
    const about = isObject(body) ? shown.get(String(body['billId'])) : undefined;
    if (!about || !isObject(body)) continue;
    if (state === 'stuck') {
      const note = `${WHAT[kind] ?? ''}: the server refused it.`;
      shown.set(about.billId, { ...about, notes: [...about.notes, note] });
    } else {
      const next = apply(about, kind, body);
      shown.set(about.billId, state === 'waiting' ? { ...next, unsent: true } : next);
    }
  }
  for (const { id, kind, body, status, reason } of open) {
    const billId = kind === KIND.issue ? id : isObject(body) ? String(body['billId']) : '';
    const bill = shown.get(billId);
    // What happened to a bill that is void says so itself.
    if (!bill || (kind === KIND.issue && bill.void !== null)) continue;
    const why = reasonText(reason, REASONS);
    const what = status === 'held' ? WHAT[kind] : undefined;
    shown.set(billId, { ...bill, notes: [...bill.notes, what ? `${what}: ${why}` : why] });
  }
  return [...shown.values()].sort((a, b) => b.issuedAt.localeCompare(a.issuedAt));
}

export interface Billed {
  readonly orderId: string | null;
  readonly lineId: string | null;
  readonly billId: string;
  readonly number: string;
}

/** What the server said about the lines of one order, and when it was asked. */
export interface KnownLines {
  readonly at: number;
  readonly lines: readonly Billed[];
}

/**
 * The billed lines of these orders: what the server said last, with what this device did since. An
 * order that the server was never asked about has only what is on this device.
 */
export function billedLines(
  orderIds: readonly string[],
  {
    known,
    news,
    records,
  }: {
    known: ReadonlyMap<string, KnownLines>;
    news: readonly News[];
    records: readonly DeviceRecord[];
  },
): Map<string, Billed> {
  const wanted = new Set(orderIds);
  const askedAt = (orderId: string) => known.get(orderId)?.at ?? 0;
  const billed = new Map<string, Billed>();
  const add = (
    bill: Pick<Billed, 'billId' | 'number'>,
    lines: OfflineBill['lines'],
    at?: number,
  ) => {
    for (const { orderId, lineId } of lines) {
      if (orderId === null || lineId === null || !wanted.has(orderId)) continue;
      if (at !== undefined && at < askedAt(orderId)) continue;
      billed.set(lineId, { orderId, lineId, billId: bill.billId, number: bill.number });
    }
  };

  // A bill that is void stays void, whoever said so.
  const gone = new Set(news.flatMap(({ bill }) => (bill.void === null ? [] : [bill.billId])));
  for (const orderId of wanted) {
    for (const line of known.get(orderId)?.lines ?? []) {
      if (line.lineId !== null && !gone.has(line.billId)) billed.set(line.lineId, line);
    }
  }
  for (const { at, bill } of news) if (!gone.has(bill.billId)) add(bill, bill.lines, at);
  for (const { id, kind, state, body, outcome, sentAt } of records) {
    if (kind !== KIND.issue || !isBill(body) || gone.has(id)) continue;
    if (state === 'stuck' || state === 'seen') continue;
    const { series, financialYear, sequence } = body.number;
    const bill = { billId: id, number: formatNumber(series, financialYear, sequence) };
    // Held: a manager decides, and until then nobody should bill it again.
    if (state === 'waiting' || outcome?.status === 'held') add(bill, body.lines);
    else if (outcome?.status === 'saved' || outcome?.status === 'review') {
      add(bill, body.lines, sentAt ?? 0);
    }
  }
  return billed;
}
