import { EXPENSE, type Elsewhere, type ExpenseKind, type PaidBy } from '../figures';
import {
  addUp,
  byRate,
  plus,
  rateOf,
  NONE,
  type Amounts,
  type Paper,
  type Papers,
  type Rate,
} from './papers';

/**
 * A month for Tally: sales, credit notes and expenses. Ledgers and vouchers are two files, because
 * Tally imports masters and transactions apart. Each voucher has an id of its own that stays the same,
 * so that the same file again changes the vouchers instead of adding them a second time.
 */

/** Characters that no XML file may hold, also not escaped. */
// eslint-disable-next-line no-control-regex
const NOT_XML = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g;
const ENTITY: Readonly<Record<string, string>> = {
  ...{ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' },
};
/** Typed text becomes text, whatever is in it. */
export const xmlText = (text: string): string =>
  text
    .toWellFormed()
    .replace(NOT_XML, ' ')
    .replace(/[&<>"']/g, (c) => ENTITY[c] ?? '');

interface Ledger {
  readonly name: string;
  /** One of the groups that every company in Tally has. */
  readonly group: string;
  readonly gstin?: string;
}
interface Part {
  readonly ledger: Ledger;
  /** More than 0 is a debit, less is a credit. */
  readonly debitPaise: number;
}
interface Voucher {
  readonly id: string;
  readonly type: 'Sales' | 'Credit Note' | 'Payment';
  readonly day: string;
  readonly number: string;
  readonly party: Ledger;
  readonly about: string;
  readonly parts: readonly Part[];
}

export interface Spent {
  readonly id: string;
  readonly day: string;
  readonly kind: ExpenseKind;
  readonly amountPaise: number;
  readonly paidBy: PaidBy;
  readonly note: string | null;
}

const GUESTS: Ledger = { name: 'Restaurant guests', group: 'Sundry Debtors' };
const CASH: Ledger = { name: 'Cash', group: 'Cash-in-Hand' };
const BANK: Ledger = { name: 'Restaurant bank account', group: 'Bank Accounts' };
const ROUNDING: Ledger = { name: 'Rounding off', group: 'Indirect Expenses' };
const REFUNDS: Ledger = { name: 'Refunds to guests', group: 'Sales Accounts' };
const PETTY: Ledger = { name: 'Petty cash expenses', group: 'Indirect Expenses' };
const tax = (name: string): Ledger => ({ name, group: 'Duties & Taxes' });
const [CGST, SGST, VAT] = [tax('CGST'), tax('SGST'), tax('VAT on liquor')];
const sales = ({ kind, percent }: Rate): Ledger => ({
  name: {
    ...{ gst: `Restaurant sales, GST ${percent}%`, nil: 'Restaurant sales, no tax' },
    ...{ exempt: 'Restaurant sales, no tax', outside: `Liquor sales, VAT ${percent}%` },
  }[kind],
  group: 'Sales Accounts',
});
/** With the GSTIN, because two companies can have one name, and a ledger cannot. */
const buyer = ({ buyerName, gstin }: Paper): Ledger => ({
  ...{ name: `${buyerName} ${gstin}`, group: 'Sundry Debtors', gstin },
});
const spentOn = (kind: ExpenseKind): Ledger => ({
  name: EXPENSE[kind],
  group: kind === 'ingredients' ? 'Direct Expenses' : 'Indirect Expenses',
});

/** What a party owes, against the sales and taxes it is made of. `sign` is -1 for a credit note. */
function sold(
  party: Ledger,
  totalPaise: number,
  roundOffPaise: number,
  rates: readonly (Rate & { readonly sum: Amounts })[],
  sign: 1 | -1,
): Part[] {
  const all = rates.reduce((sum, rate) => plus(sum, rate.sum), NONE);
  const parts: Part[] = [
    { ledger: party, debitPaise: totalPaise },
    ...rates.map((rate) => ({ ledger: sales(rate), debitPaise: -rate.sum.taxablePaise })),
    { ledger: CGST, debitPaise: -all.cgstPaise },
    { ledger: SGST, debitPaise: -all.sgstPaise },
    { ledger: VAT, debitPaise: -all.vatPaise },
    { ledger: ROUNDING, debitPaise: -roundOffPaise },
  ];
  return parts.map((part) => ({ ...part, debitPaise: sign * part.debitPaise }));
}

const many = (count: number, one: string) => `${count} ${count === 1 ? one : `${one}s`}`;

export function makeVouchers(
  papers: Papers,
  spent: readonly Spent[],
  petty: readonly Elsewhere[],
): Voucher[] {
  const ofPaper = (paper: Paper, type: Voucher['type'], id: string, about: string): Voucher => ({
    ...{ id, type, day: paper.day, number: paper.number, party: buyer(paper), about },
    parts: sold(
      buyer(paper),
      paper.totalPaise,
      paper.roundOffPaise,
      byRate(paper.rows),
      type === 'Sales' ? 1 : -1,
    ),
  });
  const ratesOf = (day: string, what: 'billed' | 'credited') =>
    addUp(
      papers.rows.filter((row) => row.day === day),
      (row) => rateOf(row.taxClass),
      (row) => row[what],
    );
  const compact = (day: string) => day.replaceAll('-', '');
  const guests = { party: GUESTS };
  const vouchers: Voucher[] = [
    ...papers.bills.map((b) => ofPaper(b, 'Sales', `bill-${b.billId}`, 'Bill with GSTIN')),
    ...papers.notes.map((n) =>
      ofPaper(n, 'Credit Note', `note-${n.noteId}`, `For bill ${n.billNumber}`),
    ),
    ...papers.days.flatMap((d): Voucher[] => [
      {
        ...{ ...guests, id: `sales-${d.day}`, type: 'Sales', day: d.day },
        ...{ number: `DAY/${compact(d.day)}`, about: `${many(d.bills, 'bill')} of the day` },
        parts: sold(GUESTS, d.totalPaise, d.roundOffPaise, ratesOf(d.day, 'billed'), 1),
      },
      {
        ...{ ...guests, id: `credit-${d.day}`, type: 'Credit Note', day: d.day },
        number: `DAY-C/${compact(d.day)}`,
        about: `${many(d.notes, 'credit note')} of the day`,
        parts: sold(
          GUESTS,
          d.creditedPaise,
          d.creditedRoundOffPaise,
          ratesOf(d.day, 'credited'),
          -1,
        ),
      },
    ]),
    ...papers.refunds.map((r): Voucher => ({
      ...{ ...guests, id: `refund-${r.day}`, type: 'Credit Note', day: r.day },
      ...{ number: `DAY-R/${compact(r.day)}`, about: 'Refunds of the day' },
      parts: [
        { ledger: REFUNDS, debitPaise: r.amountPaise },
        { ledger: GUESTS, debitPaise: -r.amountPaise },
      ],
    })),
    ...spent.map((one): Voucher => {
      const from = one.paidBy === 'cash' ? CASH : BANK;
      return {
        ...{ id: `expense-${one.id}`, type: 'Payment', day: one.day, party: from },
        ...{ number: `E-${one.id.slice(0, 8)}`, about: one.note ?? EXPENSE[one.kind] },
        parts: [
          { ledger: spentOn(one.kind), debitPaise: one.amountPaise },
          { ledger: from, debitPaise: -one.amountPaise },
        ],
      };
    }),
    ...petty.map((one): Voucher => ({
      ...{ id: `petty-${one.id}`, type: 'Payment', day: one.day, party: CASH },
      ...{ number: `P-${one.id.slice(0, 8)}`, about: one.what },
      parts: [
        { ledger: PETTY, debitPaise: one.amountPaise },
        { ledger: CASH, debitPaise: -one.amountPaise },
      ],
    })),
  ];
  return vouchers
    .map((v) => ({ ...v, parts: v.parts.filter((part) => part.debitPaise !== 0) }))
    .filter((v) => v.parts.length > 0)
    .map((v) => {
      // Tally refuses such a voucher, and so the accountant would hear of our mistake and not we.
      if (v.parts.reduce((sum, part) => sum + part.debitPaise, 0) !== 0) {
        throw new Error(`The voucher ${v.id} does not add up`);
      }
      return v;
    });
}

const envelope = (report: 'All Masters' | 'Vouchers', messages: readonly string[]) =>
  `<?xml version="1.0" encoding="UTF-8"?>
<ENVELOPE>
<HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER>
<BODY><IMPORTDATA>
<REQUESTDESC><REPORTNAME>${report}</REPORTNAME></REQUESTDESC>
<REQUESTDATA>
${messages.map((m) => `<TALLYMESSAGE xmlns:UDF="TallyUDF">${m}</TALLYMESSAGE>\n`).join('')}</REQUESTDATA>
</IMPORTDATA></BODY>
</ENVELOPE>
`;
const tag = (name: string, value: string) => `<${name}>${xmlText(value)}</${name}>`;
/** In Tally a debit is below zero. */
const amount = (debitPaise: number) => (-debitPaise / 100).toFixed(2);

/** Every ledger that the vouchers name, each once. `Cash` is in every company already. */
export function ledgersXml(vouchers: readonly Voucher[]): string {
  const used = vouchers.flatMap((v) => [v.party, ...v.parts.map((part) => part.ledger)]);
  const ledgers = new Map(used.map((one) => [one.name, one]));
  ledgers.delete(CASH.name);
  return envelope(
    'All Masters',
    [...ledgers.values()].map(
      (one) =>
        `<LEDGER NAME="${xmlText(one.name)}" ACTION="Create">` +
        `<NAME.LIST>${tag('NAME', one.name)}</NAME.LIST>${tag('PARENT', one.group)}` +
        (one.gstin === undefined ? '' : tag('PARTYGSTIN', one.gstin)) +
        '</LEDGER>',
    ),
  );
}

export function vouchersXml(vouchers: readonly Voucher[]): string {
  return envelope(
    'Vouchers',
    vouchers.map(
      (v) =>
        `<VOUCHER REMOTEID="${xmlText(v.id)}" VCHTYPE="${v.type}" ACTION="Create" ` +
        'OBJVIEW="Accounting Voucher View">' +
        tag('DATE', v.day.replaceAll('-', '')) +
        tag('VOUCHERTYPENAME', v.type) +
        tag('VOUCHERNUMBER', v.number) +
        tag('PARTYLEDGERNAME', v.party.name) +
        tag('NARRATION', v.about) +
        v.parts
          .map(
            ({ ledger, debitPaise }) =>
              `<ALLLEDGERENTRIES.LIST>${tag('LEDGERNAME', ledger.name)}` +
              tag('ISDEEMEDPOSITIVE', debitPaise > 0 ? 'Yes' : 'No') +
              `${tag('AMOUNT', amount(debitPaise))}</ALLLEDGERENTRIES.LIST>`,
          )
          .join('') +
        '</VOUCHER>',
    ),
  );
}
