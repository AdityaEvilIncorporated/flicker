import {
  CHANGE,
  CHANNEL,
  DRAWER_DAYS,
  keptPaise,
  METHOD,
  rateName,
  REGIME,
  type Changes,
  type ChangeKind,
  type Hours,
  type Items,
  type Summary,
  type TaxPage,
} from '../figures';
import { writeWorkbook, type Cell, type Sheet } from './xlsx';

/** The same figures as on the screens, one sheet for each part that there is. */
export interface Everything {
  readonly summary: Summary;
  readonly items: Items;
  readonly hours: Hours;
  readonly tax: TaxPage;
  readonly changes: readonly {
    readonly kind: ChangeKind;
    readonly list: Changes;
  }[];
}

const inIndia = (at: string) =>
  new Date(at).toLocaleString('en-IN', {
    ...{ timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' },
    ...{ hour: '2-digit', minute: '2-digit' },
  });
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;
const paise = (amount: number): Cell => ({ paise: amount });

function missingNotes({ missing }: Summary): string[] {
  const notes = missing.devices.map(
    ({ name, lastSeenAt }) =>
      `Not complete: ${name} was last heard from on ${inIndia(lastSeenAt)}. It may hold more.`,
  );
  const { held } = missing;
  if (held > 0) notes.push(`Not complete: ${held} saved without internet wait for a manager.`);
  return notes;
}

function summarySheet(summary: Summary): Sheet {
  const { fromDay, toDay, bills, orders, paid, drawers } = summary;
  const rows: Cell[][] = [];
  if (bills) {
    const { all } = bills;
    rows.push(
      ['Bills', { count: all.bills }],
      ['Sales before tax', paise(all.taxablePaise)],
      ['CGST', paise(all.cgstPaise)],
      ['SGST', paise(all.sgstPaise)],
      ['VAT', paise(all.vatPaise)],
      ['Rounding', paise(all.roundOffPaise)],
      ['Total billed', paise(all.totalPaise)],
      ['Refunds', paise(-all.refundedPaise)],
      ['Service charge taken off', paise(-all.chargeOffPaise)],
      ['After refunds', paise(keptPaise(all))],
      ['Discounts, already taken off above', paise(all.discountPaise)],
      ['Service charge, already in the sales', paise(all.serviceChargePaise)],
    );
  }
  for (const { method, paise: amount } of paid ?? []) {
    rows.push([
      `Paid by ${method === 'upi' ? 'UPI' : METHOD[method].toLowerCase()}`,
      paise(amount),
    ]);
  }
  for (const { channel, orders: count, amountPaise } of orders?.channels ?? []) {
    rows.push(
      [`Orders: ${CHANNEL[channel]}`, { count }],
      [`As ordered: ${CHANNEL[channel]}`, paise(amountPaise)],
    );
  }
  if (drawers) {
    rows.push(
      ['Shifts closed', { count: drawers.closed }],
      ['Cash over or short', paise(drawers.differencePaise)],
      ['Petty cash paid out', paise(drawers.pettyPaise)],
    );
  }
  const notes = [`From ${fromDay} to ${toDay}, days in India, in rupees`, ...missingNotes(summary)];
  if (summary.drawersLeftOut) {
    notes.push(`Cash drawers are left out: they are added up for at most ${DRAWER_DAYS} days.`);
  }
  return { name: 'Summary', head: ['What', 'Amount'], rows, notes };
}

function daySheets({ bills, orders }: Summary): Sheet[] {
  const sheets: Sheet[] = [];
  if (bills) {
    sheets.push({
      name: 'Bills by day',
      head: [
        ...['Day', 'Bills', 'Sales before tax', 'CGST', 'SGST', 'VAT', 'Rounding', 'Total billed'],
        ...['Discounts', 'Service charge', 'Refunds', 'Service charge taken off'],
      ],
      rows: bills.days.map((d) => [
        { day: d.day },
        { count: d.bills },
        ...[d.taxablePaise, d.cgstPaise, d.sgstPaise, d.vatPaise, d.roundOffPaise].map(paise),
        ...[d.totalPaise, d.discountPaise, d.serviceChargePaise].map(paise),
        ...[d.refundedPaise, d.chargeOffPaise].map(paise),
      ]),
    });
  }
  if (orders) {
    sheets.push({
      name: 'Orders by day',
      head: ['Day', 'Orders', 'As ordered'],
      rows: orders.days.map((d) => [{ day: d.day }, { count: d.orders }, paise(d.amountPaise)]),
    });
  }
  return sheets;
}

function taxSheet({ taxes }: TaxPage): Sheet[] {
  if (taxes === null) return [];
  const row = (name: string, a: typeof taxes.all): Cell[] => [
    name,
    ...[a.taxablePaise, a.cgstPaise, a.sgstPaise, a.vatPaise].map(paise),
  ];
  return [
    {
      name: 'Tax',
      head: ['Rate', 'Sales before tax', 'CGST', 'SGST', 'VAT'],
      rows: [
        ...taxes.rates.map((rate) => row(rateName(rate), rate)),
        row('Together', taxes.all),
        ...taxes.withoutGst.map(({ regime, taxablePaise }): Cell[] => [
          REGIME[regime],
          paise(taxablePaise),
        ]),
        row('Taken off by credit notes, already above', taxes.credited),
      ],
    },
  ];
}

export function makeWorkbook({ summary, items, hours, tax, changes }: Everything): Buffer {
  const sheets: Sheet[] = [summarySheet(summary), ...daySheets(summary)];
  if (items.source !== null) {
    sheets.push({
      name: 'Items',
      head: [
        ...['Item', 'Size', 'Sold', 'Unit'],
        items.source === 'bills' ? 'Sales before tax' : 'As ordered',
      ],
      rows: items.items.map((i) => [
        ...[i.name, i.variantName],
        { count: i.quantity },
        ...[i.unit === 'piece' ? 'pieces' : 'grams', paise(i.amountPaise)],
      ]),
    });
  }
  if (hours.source !== null) {
    sheets.push({
      name: 'Busy hours',
      head: ['Weekday', 'Hour', hours.source === 'bills' ? 'Bills' : 'Orders'],
      rows: hours.hours.map(({ weekday, hour, count }) => [
        WEEKDAYS[weekday - 1] ?? '',
        `${String(hour).padStart(2, '0')}:00`,
        { count },
      ]),
    });
  }
  sheets.push(...taxSheet(tax));
  const name = (people: Changes['people'], id: string | null) =>
    id === null ? null : (people[id] ?? null);
  const cut = changes.filter(({ list }) => list.next !== null);
  sheets.push({
    name: 'Changes',
    notes: cut.map(
      ({ kind, list }) =>
        `${CHANGE[kind]}: only the newest ${list.changes.length} of ${list.total} are here.`,
    ),
    head: ['What', 'When', 'Bill or order', 'About', 'Amount', 'Reason', 'By', 'Allowed by'],
    rows: changes.flatMap(({ kind, list }) =>
      list.changes.map((c) => [
        ...[CHANGE[kind], inIndia(c.at), c.title, c.about, paise(c.amountPaise), c.reason],
        c.staffId === null ? 'Owner' : name(list.people, c.staffId),
        name(list.people, c.approvedBy),
      ]),
    ),
  });
  return writeWorkbook(sheets);
}
