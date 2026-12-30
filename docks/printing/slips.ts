import {
  billTitle,
  businessDate,
  COMPOSITION_NOTE,
  formatPrintRupees,
  type TaxRegime,
} from '@flicker/money';
import {
  COLS,
  documentLines,
  encodeLines,
  toPrintable,
  type BillDoc,
  type CancelDoc,
  type KotDoc,
  type PrintLine,
} from '@flicker/money/receipt';
import type { BillSlip, KitchenSlip, SlipContent } from '@flicker/schemas';

/**
 * How slips look, on the server and on a device without internet, so nothing here may need either.
 *
 * On 80 mm paper a slip is what `@flicker/money/receipt` makes, unchanged, with lines added for what it
 * does not know. That code is always 48 letters wide and cuts what does not fit. So 58 mm paper, and a
 * slip of which anything would be cut, have a layout of their own here with the same facts.
 */

export type Paper = 58 | 80;
/** Letters on one line. */
const WIDTH: Readonly<Record<Paper, number>> = { 58: 32, 80: COLS };

/** A slip to try a printer with. */
export interface TestSlip {
  readonly kind: 'test';
  readonly outlet: string;
  readonly at: string;
}
export type AnySlip = SlipContent | TestSlip;

export interface Slip {
  readonly content: AnySlip;
  readonly paper: Paper;
  readonly copy: boolean;
  readonly practice: boolean;
  /** The restaurant's own words, at the end of a bill. */
  readonly footer: string | null;
}

const T = (text: string, more: Omit<PrintLine, 'text'> = {}): PrintLine => ({ text, ...more });
const BIG = { bold: true, size: 2 } as const;
const money = (paise: number) => formatPrintRupees(paise).replace('Rs. ', '');
const percent = (rate: number) => String(Number(rate.toFixed(3)));
/** On one line. The receipt code would join the words around a line break. */
const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

/** Words on as many lines as they need. */
function wrap(text: string, width: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (let word of toPrintable(oneLine(text)).split(' ').filter(Boolean)) {
    if (line !== '' && line.length + 1 + word.length > width) {
      lines.push(line);
      line = '';
    }
    while (word.length > width) {
      lines.push(word.slice(0, width));
      word = word.slice(width);
    }
    if (word !== '') line = line === '' ? word : `${line} ${word}`;
  }
  return line === '' ? lines : [...lines, line];
}
const centred = (text: string, width: number, more?: Omit<PrintLine, 'text'>) =>
  wrap(text, width).map((l) => T(' '.repeat(Math.floor((width - l.length) / 2)) + l, more));

/** Two texts at the two edges, on two lines when one is too short. Neither is ever cut. */
function edges(left: string, right: string, width: number, more?: Omit<PrintLine, 'text'>) {
  const [l, r] = [toPrintable(left), toPrintable(right)];
  if (l.length + 1 + r.length <= width) return [T(l + r.padStart(width - l.length), more)];
  return [
    ...wrap(l, width).map((x) => T(x, more)),
    ...wrap(r, width).map((x) => T(x.padStart(width), more)),
  ];
}

/** Day and time in India, as on every bill. */
function indiaTime(iso: string): { date: string; time: string } {
  const at = new Date(iso);
  const time = at.toLocaleTimeString('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
  });
  return { date: businessDate(at).split('-').reverse().join('-'), time };
}

const placeText = ({ kind, name }: BillSlip['place']) =>
  kind === 'table' ? `Table ${toPrintable(name)}` : `Order ${toPrintable(name)}`;
/** The receipt code tells an order from a table by its `#`. */
const placeLabel = ({ kind, name }: BillSlip['place']) =>
  kind === 'table' ? name : `#${name.replace(/^#+/, '')}`;

/** Pieces, or kilograms, without rounding: 1250 g is 1.25. */
const quantity = (amount: BillSlip['lines'][number]['amount']) =>
  amount.unit === 'piece' ? amount.count : amount.grams / 1000;
const quantityText = (amount: BillSlip['lines'][number]['amount']) =>
  amount.unit === 'piece' ? String(amount.count) : `${amount.grams / 1000} kg`;

/** Lines that only some bills have, for both layouts. */
function chargeLines({ serviceCharge }: BillSlip, width: number): PrintLine[] {
  if (serviceCharge === null) return [];
  const { percent: rate, amountPaise } = serviceCharge;
  return edges(`Service charge ${rate}%`, money(amountPaise), width);
}
const includedLines = ({ includedTaxPaise }: BillSlip, width: number): PrintLine[] =>
  includedTaxPaise === 0 ? [] : edges('Tax included in price', money(includedTaxPaise), width);
function toPayLines({ serviceCharge, totalPaise }: BillSlip, width: number): PrintLine[] {
  const off = serviceCharge?.takenOffPaise ?? null;
  if (off === null) return [];
  return [
    ...edges('Service charge removed', `-${money(off)}`, width),
    ...edges('TO PAY', formatPrintRupees(totalPaise - off), width, { bold: true }),
  ];
}

/** What the receipt code would cut off, and with it part of a number or an amount. */
const fitsColumns = (bill: BillSlip) =>
  !(bill.place.kind === 'table' && bill.place.name.startsWith('#')) &&
  toPrintable(bill.business.name).length <= COLS &&
  `Invoice: ${bill.number} ${placeText(bill.place)}`.length <= COLS &&
  bill.lines.every(
    (l) =>
      String(quantity(l.amount)).length <= 4 &&
      money(l.unitPaise).length <= 9 &&
      money(l.linePaise).length <= 11,
  );

function wideBill(bill: BillSlip): PrintLine[] {
  const { discount, taxes, vat, payments } = bill;
  const doc: BillDoc = {
    type: 'bill',
    restaurant: {
      name: bill.business.name,
      address: oneLine(bill.business.address),
      gstin: bill.business.gstin,
      fssai: bill.business.fssai,
    },
    regime: bill.regime,
    invoiceNumber: bill.number,
    ...indiaTime(bill.issuedAt),
    table: placeLabel(bill.place),
    lines: bill.lines.map((l) => ({
      name: l.name,
      variant: l.variantName,
      qty: quantity(l.amount),
      rate: l.unitPaise,
      amount: l.linePaise,
    })),
    subtotal: bill.subtotalPaise,
    discount: discount?.amountPaise ?? 0,
    ...(discount !== null ? { discountLabel: discount.label } : {}),
    taxes: taxes.map((t) => ({ rate: t.rate, cgst: t.cgstPaise, sgst: t.sgstPaise })),
    vatTaxes: vat.map((v) => ({ rate: v.rate, vat: v.vatPaise })),
    roundOff: bill.roundOffPaise,
    total: bill.totalPaise,
    payments: payments.map((p) => ({ method: p.method, amount: p.amountPaise })),
    change: bill.changePaise,
    void: bill.void,
  };
  const lines = documentLines(doc);
  // Counted from the end, where every line is known. A dish may be called anything.
  const thanks = 2;
  const paid = payments.length + (bill.changePaise === 0 ? 0 : 1);
  const afterTotal = lines.length - thanks - paid;
  const afterTaxes = afterTotal - 3 - (bill.roundOffPaise === 0 ? 0 : 1);
  const beforeTaxes = afterTaxes - vat.length - 2 * taxes.length;
  return [
    ...lines.slice(0, beforeTaxes),
    ...chargeLines(bill, COLS),
    ...lines.slice(beforeTaxes, afterTaxes),
    ...includedLines(bill, COLS),
    ...lines.slice(afterTaxes, afterTotal),
    ...toPayLines(bill, COLS),
    ...lines.slice(afterTotal),
  ];
}

function narrowBill(bill: BillSlip, width: number): PrintLine[] {
  const { business, discount } = bill;
  const regime: TaxRegime = bill.regime;
  const { date, time } = indiaTime(bill.issuedAt);
  const [rule, double] = [T('-'.repeat(width)), T('='.repeat(width))];
  const row = (left: string, paise: number) => edges(left, money(paise), width);
  return [
    ...centred(business.name, width, { bold: true }),
    ...centred(business.address, width),
    ...(business.gstin !== null && regime !== 'unregistered'
      ? centred(`GSTIN: ${business.gstin}`, width)
      : []),
    ...(business.fssai !== null ? centred(`FSSAI: ${business.fssai}`, width) : []),
    ...centred(billTitle(regime, business.gstin), width, { bold: true }),
    ...(regime === 'composition' ? centred(COMPOSITION_NOTE, width) : []),
    ...(bill.void ? centred('*** VOID ***', width, { bold: true }) : []),
    rule,
    ...wrap(`Invoice: ${bill.number}`, width).map((l) => T(l)),
    ...wrap(placeText(bill.place), width).map((l) => T(l)),
    ...edges(date, time, width),
    double,
    ...bill.lines.flatMap((l) => [
      ...wrap(l.variantName === null ? l.name : `${l.name} (${l.variantName})`, width).map((x) =>
        T(x),
      ),
      ...edges(`  ${quantityText(l.amount)} x ${money(l.unitPaise)}`, money(l.linePaise), width),
    ]),
    rule,
    ...row('Subtotal', bill.subtotalPaise),
    ...(discount !== null && discount.amountPaise !== 0
      ? edges(discount.label, `-${money(discount.amountPaise)}`, width)
      : []),
    ...chargeLines(bill, width),
    ...bill.taxes.flatMap((t) => [
      ...row(`CGST ${percent(t.rate / 2)}%`, t.cgstPaise),
      ...row(`SGST ${percent(t.rate / 2)}%`, t.sgstPaise),
    ]),
    ...bill.vat.flatMap((v) => row(`VAT ${percent(v.rate)}%`, v.vatPaise)),
    ...includedLines(bill, width),
    ...(bill.roundOffPaise !== 0 ? row('Round off', bill.roundOffPaise) : []),
    double,
    ...edges('TOTAL', formatPrintRupees(bill.totalPaise), width, { bold: true }),
    double,
    ...toPayLines(bill, width),
    ...bill.payments.flatMap((p) => row(`Paid by ${p.method}`, p.amountPaise)),
    ...(bill.changePaise !== 0 ? row('Change', bill.changePaise) : []),
    T(''),
    ...centred('Thank you. Please visit again.', width),
  ];
}

/** Weight goes with the name: `1 x Paneer (500 g)`. */
function dish(line: KitchenSlip['lines'][number]) {
  const { amount } = line;
  const inBrackets = [
    ...(line.variantName !== null ? [line.variantName] : []),
    ...(amount.unit === 'gram' ? [`${amount.grams} g`] : []),
  ];
  return {
    qty: amount.unit === 'piece' ? amount.count : 1,
    name: line.name,
    variant: inBrackets.length > 0 ? inBrackets.join(', ') : null,
    addons: line.choices.map((c) => (c.count > 1 ? `${c.name} x${c.count}` : c.name)),
    note: line.note === null ? null : oneLine(line.note),
  };
}

const orderNote = ({ note }: KitchenSlip, width: number) =>
  note === null ? [] : wrap(`Order note: ${note}`, width).map((l) => T(l, { bold: true }));

function wideKitchen(slip: KitchenSlip): PrintLine[] {
  const doc: KotDoc | CancelDoc = {
    type: 'kot',
    number: slip.number,
    table: placeLabel(slip.place),
    ...indiaTime(slip.sentAt),
    staff: slip.staffName ?? '-',
    station: slip.station,
    lines: slip.lines.map(dish),
  };
  const lines = documentLines(
    slip.mark === 'cancelled' ? { ...doc, type: 'cancel', reason: slip.reason ?? '-' } : doc,
  );
  if (lines.some((l) => toPrintable(l.text).length > COLS / (l.size ?? 1))) {
    return narrowKitchen(slip, COLS);
  }
  // The note comes right after the dishes, before the last rule.
  const end = lines.findLastIndex((l) => l.text === '-'.repeat(COLS));
  return [...lines.slice(0, end), ...orderNote(slip, COLS), ...lines.slice(end)];
}

function narrowKitchen(slip: KitchenSlip, width: number): PrintLine[] {
  const { date, time } = indiaTime(slip.sentAt);
  const rule = T('-'.repeat(width));
  const cancelled = slip.mark === 'cancelled';
  return [
    ...(cancelled ? centred('CANCELLED', width / 2, BIG) : []),
    ...centred(cancelled ? 'CANCELLED ITEMS' : 'KITCHEN TICKET', width),
    T('='.repeat(width)),
    ...wrap(
      placeText(slip.place).replace(/^\w+/, (w) => w.toUpperCase()),
      width / 2,
    ).map((l) => T(l, BIG)),
    T(`KOT #${slip.number}`, { bold: true }),
    ...edges(date, time, width),
    ...wrap(`Staff: ${slip.staffName ?? '-'}`, width).map((l) => T(l)),
    ...(slip.station !== null
      ? wrap(`Station: ${slip.station}`, width).map((l) => T(l, { bold: true }))
      : []),
    rule,
    ...slip.lines.flatMap((line) => {
      const { qty, name, variant, addons, note } = dish(line);
      const whole = `${name}${variant === null ? '' : ` (${variant})`}${
        addons.length > 0 ? ` + ${addons.join(', ')}` : ''
      }`;
      return [
        ...wrap(`${qty} x ${whole}`, width - 2).map((l, i) =>
          T(i === 0 ? l : `  ${l}`, { bold: true }),
        ),
        ...(note === null ? [] : wrap(`Note: ${note}`, width - 2).map((l) => T(`  ${l}`))),
      ];
    }),
    ...orderNote(slip, width),
    rule,
    ...(cancelled
      ? wrap(`Reason: ${slip.reason ?? '-'}`, width).map((l) => T(l, { bold: true }))
      : []),
  ];
}

function testLines({ outlet, at }: TestSlip, width: number): PrintLine[] {
  const { date, time } = indiaTime(at);
  const lines = documentLines({ type: 'test', outlet, date, time });
  if (width === COLS) return lines;
  return lines.flatMap(({ text, ...more }) => {
    if (/^-+$/.test(text)) return [T('-'.repeat(width))];
    return centred(text, more.size === 2 ? width / 2 : width, more);
  });
}

/** The lines of a slip, ready for a printer, a print window or a preview. */
export function slipLines({ content, paper, copy, practice, footer }: Slip): PrintLine[] {
  const width = WIDTH[paper];
  const top = [
    ...(practice ? centred('Practice', width / 2, BIG) : []),
    ...(copy ? centred('*** Copy ***', width, { bold: true }) : []),
  ];
  if (content.kind === 'test') return [...top, ...testLines(content, width)];
  if (content.kind === 'kitchen') {
    const added = content.mark === 'added' ? centred('*** ADDED ***', width, { bold: true }) : [];
    const body = paper === 80 ? wideKitchen(content) : narrowKitchen(content, width);
    return [...top, ...added, ...body];
  }
  const body =
    paper === 80 && fitsColumns(content) ? wideBill(content) : narrowBill(content, width);
  const words = (footer ?? '').split('\n').flatMap((l) => centred(l, width));
  return [...top, ...body, ...words];
}

/**
 * True when the slip has letters that these printers do not know, such as Hindi. They are left out, so
 * a dish may have no name on the paper: print it as a picture, or tell the person.
 */
export function losesText({ content, footer }: Slip): boolean {
  const lost = (value: unknown): boolean => {
    if (typeof value === 'string') return /(?![ -~])[\p{L}\p{N}]/u.test(value.normalize('NFKD'));
    return typeof value === 'object' && value !== null && Object.values(value).some(lost);
  };
  return lost(content) || lost(footer);
}

/** A logo: black and white, as a PBM picture (P4), which is what printers take. */
export interface Logo {
  readonly width: number;
  readonly height: number;
  readonly rows: Uint8Array;
}
/** Fits both papers. */
export const MAX_LOGO_WIDTH = 384;
export const MAX_LOGO_HEIGHT = 240;

/** Reads a PBM picture with nothing in it but its size and its dots. Undefined if it is anything else. */
export function readLogo(pbm: Uint8Array): Logo | undefined {
  const head = /^P4\n([1-9]\d{0,3}) ([1-9]\d{0,3})\n/.exec(
    String.fromCharCode(...pbm.subarray(0, 16)),
  );
  if (head === null) return undefined;
  const [width, height] = [Number(head[1]), Number(head[2])];
  const rows = pbm.subarray(head[0].length);
  if (width > MAX_LOGO_WIDTH || height > MAX_LOGO_HEIGHT || width % 8 !== 0) return undefined;
  return rows.length === (width / 8) * height ? { width, height, rows } : undefined;
}

/** What a thermal printer is sent (ESC/POS), for USB, Bluetooth and the Print Helper. */
export function slipBytes(slip: Slip, logo?: Logo): Uint8Array {
  const text = encodeLines(slipLines(slip));
  if (logo === undefined || slip.content.kind !== 'bill') return text;
  const across = logo.width / 8;
  const picture = [
    ...[0x1b, 0x61, 1], // centred
    ...[0x1d, 0x76, 0x30, 0, across, 0, logo.height & 0xff, logo.height >> 8],
    ...logo.rows,
    ...[0x1b, 0x61, 0], // left again
  ];
  // After the first command, which resets the printer.
  return Uint8Array.from([...text.subarray(0, 2), ...picture, ...text.subarray(2)]);
}
