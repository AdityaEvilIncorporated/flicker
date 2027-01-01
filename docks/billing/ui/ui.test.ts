import type { DeviceRecord, DockDevice, OpenRecord } from '@flicker/dock-sdk/ui';
import { expect, test } from 'vitest';
import type { BillLine, OfflineBill } from '../offline-bodies';
import { MAX_BILL_LINES, MAX_ORDERS } from '../calc';
import { forOneBill } from './handover';
import { rupees } from './model';
import { nextNumber, type Mine } from './numbers';
import { kinds } from './records';
import {
  billedLines,
  canTakeChargeOff,
  fromRecord,
  KIND,
  partsOf,
  withDevice,
  type KnownLines,
  type News,
  type ShownBill,
} from './shown';
import { taxLines } from '../tax-lines';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const AT = '2026-12-28T06:30:00.000Z';
const LOADED = Date.parse(AT) + 60_000;

const line = (name: string, count: number, unitPaise: number, taxClass = 'gst_5'): BillLine => ({
  orderId: id(50),
  lineId: id(unitPaise),
  name,
  variantName: null,
  choices: [],
  amount: { unit: 'piece', count },
  unitPaise,
  linePaise: count * unitPaise,
  taxClass,
});
const body = (changes: Partial<OfflineBill> = {}): OfflineBill => ({
  number: { series: 'A', financialYear: '2627', sequence: 7 },
  business: {
    id: id(90),
    name: 'Cafe',
    legalName: 'Made Up Foods',
    address: '1 Test Road',
    gstin: '08ABCDE1234F1Z0',
    fssai: '12345678901234',
  },
  rules: {
    id: id(91),
    regime: 'regular',
    typedTaxClass: 'gst_5',
    roundToRupee: true,
    discountLimitPercent: 10,
    serviceCharge: { percent: 5, taxClass: 'gst_5' },
    serviceCode: '9963',
  },
  label: 'Table 4',
  lines: [line('Dosa', 2, 14_000), line('Vada', 1, 7_500), line('Coffee', 3, 4_500)],
  discount: null,
  serviceCharge: null,
  buyer: null,
  totalPaise: 51_500,
  ...changes,
});
const record = (n: number, kind: string, content: unknown, changes: object = {}) =>
  ({ id: id(n), kind, madeAt: AT, body: content, state: 'waiting', ...changes }) as DeviceRecord;
const open = (n: number, kind: string, status: string, reason: string, content: unknown = null) =>
  ({ id: id(n), kind, status, reason, staffId: null, madeAt: AT, body: content }) as OpenRecord;
const made = (changes: Partial<OfflineBill> = {}): ShownBill => {
  const bill = fromRecord({ id: id(1), madeAt: AT, body: body(changes) });
  if (!bill) throw new Error('no bill');
  return bill;
};
const shown = (
  records: DeviceRecord[],
  opened: OpenRecord[] = [],
  bills: ShownBill[] = [],
  news: News[] = [],
): ShownBill[] => withDevice(bills, { loadedAt: LOADED, news, records, open: opened });
/** The billed lines of the one order, which the server was asked about at `LOADED`. */
const billed = (records: DeviceRecord[], news: News[] = [], known = asked()) => [
  ...billedLines([id(50)], { known, news, records }).values(),
];
const asked = (lines: KnownLines['lines'] = [], at = LOADED) =>
  new Map<string, KnownLines>([[id(50), { at, lines }]]);

test('a bill has no service charge unless it was agreed to', () => {
  const plain = made();
  expect(plain).toMatchObject({
    number: 'A/2627/000007',
    totalPaise: 51_500,
    serviceCharge: null,
    day: '2026-12-28',
  });
  const both = made({
    discount: { type: 'percent', value: 10, reason: 'Late' },
    serviceCharge: { agreedAt: AT },
  });
  expect(both.totalPaise).toBe(48_600);
  expect(both.serviceCharge).toMatchObject({ percent: 5, amountPaise: 2_205, takenOff: null });
});

test('a service charge can come off until a refund took a part of it', () => {
  const made = fromRecord({
    id: id(1),
    madeAt: AT,
    body: body({ serviceCharge: { agreedAt: AT } }),
  });
  if (!made) throw new Error('No bill');
  const refunded = (refundedPaise: number, position: number): ShownBill => ({
    ...made,
    refundedPaise,
    creditNotes: [
      {
        ...{ id: id(2), number: 'C-A/2627/000001', issuedAt: AT, reason: 'Cold' },
        lines: [{ position, taxablePaise: 100, cgstPaise: 0, sgstPaise: 0, vatPaise: 0 }],
        ...{ taxes: [], vatTotals: [], roundOffPaise: 0, totalPaise: refundedPaise },
      },
    ],
  });
  expect(made.serviceCode).toBe('9963');
  expect(canTakeChargeOff(made)).toBe(true);
  expect(canTakeChargeOff(refunded(100, 1))).toBe(true);
  expect(canTakeChargeOff(refunded(100, 0))).toBe(false);
  expect(canTakeChargeOff(refunded(made.payablePaise - 100, 1))).toBe(false);
});

test('the rows of a bill add up, and tax inside the prices is apart', () => {
  const bill = made({ serviceCharge: { agreedAt: AT } });
  const { added, included } = taxLines(bill);
  expect(included).toEqual([]);
  expect(added.map((t) => t.name)).toEqual(['CGST 2.5%', 'SGST 2.5%']);
  const tax = added.reduce((sum, t) => sum + t.paise, 0);
  const charge = bill.serviceCharge?.amountPaise ?? 0;
  expect(bill.subtotalPaise + charge + tax + bill.roundOffPaise).toBe(bill.totalPaise);
  expect(taxLines(made({ lines: [line('Cake', 1, 10_500, 'gst_5_incl')] }))).toEqual({
    added: [],
    included: [
      { name: 'CGST 2.5%', paise: 250 },
      { name: 'SGST 2.5%', paise: 250 },
    ],
  });
});

test('shares are exactly the bill, and every item needs somebody', () => {
  const bill = made();
  const sum = (parts: number[] | null) => parts?.reduce((a, b) => a + b, 0);
  expect(partsOf(bill, { kind: 'equal', people: 3 })).toEqual([17_166, 17_166, 17_168]);
  const one = { lines: [{ position: 1, share: 1 }] };
  expect(partsOf(bill, { kind: 'items', people: [one, one] })).toBeNull();
  const rest = {
    lines: [
      { position: 2, share: 1 },
      { position: 3, share: 1 },
    ],
  };
  expect(sum(partsOf(bill, { kind: 'items', people: [one, rest] }))).toBe(bill.payablePaise);
});

test('what is only on this device is shown, once, with what was done to it', () => {
  const charged = body({ serviceCharge: { agreedAt: AT }, totalPaise: 54_000 });
  const records = [
    record(1, KIND.issue, charged),
    record(2, KIND.chargeOff, { billId: id(1) }),
    record(3, KIND.split, {
      billId: id(1),
      payablePaise: 51_500,
      split: { kind: 'equal', people: 2 },
    }),
  ];
  const [bill, ...others] = shown(records);
  expect(others).toEqual([]);
  expect(bill).toMatchObject({ where: 'device', unsent: true, payablePaise: 51_500 });
  expect(bill?.split?.parts).toHaveLength(2);
  expect(billed(records)).toHaveLength(3);

  // Sent before the list was asked for: the list has the last word.
  const sent = { state: 'sent', sentAt: LOADED - 1, outcome: { status: 'saved' } };
  expect(shown([record(1, KIND.issue, body(), sent)])).toEqual([]);
  expect(billed([record(1, KIND.issue, body(), sent)])).toEqual([]);
  // Sent after it: shown from here until the next answer.
  const news = { ...sent, sentAt: LOADED + 1 };
  expect(shown([record(1, KIND.issue, body(), news)])).toMatchObject([{ unsent: false }]);
  expect(shown([record(1, KIND.issue, body(), news)], [], [made()])).toHaveLength(1);
});

test('a bill that waits for a manager or was refused says so', () => {
  const held = { state: 'sent', sentAt: LOADED - 1, outcome: { status: 'held' } };
  const records = [record(1, KIND.issue, body(), held)];
  const waiting = [open(1, KIND.issue, 'held', 'already_billed')];
  const [bill] = shown(records, waiting);
  expect(bill?.where).toBe('held');
  expect(bill?.notes).toHaveLength(1);
  // Nobody should bill the food again meanwhile.
  expect(billed(records)).toHaveLength(3);

  const refused = [record(1, KIND.issue, body(), { state: 'stuck' })];
  expect(shown(refused)).toMatchObject([{ where: 'refused' }]);
  expect(billed(refused)).toEqual([]);
});

test('a bill the server just made or voided counts until it is asked again', () => {
  const voided = (bill: ShownBill): ShownBill => ({
    ...bill,
    void: {
      kind: 'void',
      reason: 'Mistake',
      at: AT,
      staffId: null,
      approvedBy: null,
      otherBillId: null,
    },
  });
  const after = [{ at: LOADED + 1, bill: made() }];
  expect(shown([], [], [], after)).toMatchObject([{ billId: id(1), unsent: false }]);
  expect(billed([], after)).toHaveLength(3);
  // Never asked about the order: what is here has to do.
  expect(billed([], after, new Map())).toHaveLength(3);
  const before = [{ at: LOADED - 1, bill: made() }];
  expect(shown([], [], [], before)).toEqual([]);
  expect(billed([], before)).toEqual([]);

  // Made here, sent, and then voided: free again, whatever this device remembers of it.
  const sent = { state: 'sent', sentAt: LOADED + 1, outcome: { status: 'saved' } };
  const records = [record(1, KIND.issue, body(), sent)];
  const gone = [{ at: LOADED + 2, bill: voided(made()) }];
  const lines = [{ orderId: id(50), lineId: id(14_000), billId: id(1), number: 'A/2627/000007' }];
  expect(billed(records, [], asked(lines))).toHaveLength(3);
  expect(billed(records, gone, asked(lines))).toEqual([]);
  expect(shown(records, [], [made()], gone)).toMatchObject([{ void: { kind: 'void' } }]);
  // Voided on another device, and the server was asked after that.
  expect(billed(records, [], asked([], LOADED + 2))).toEqual([]);
  expect(billed(records, [], new Map())).toHaveLength(3);
});

test('a party with more than fits on one bill is told how much is left', () => {
  const party = (orders: number, lines: number) => ({
    label: 'Table 4',
    orders: Array.from({ length: orders }, (_, i) => ({
      orderId: id(i),
      unsent: false,
      lines: Array.from({ length: lines }, () => ({
        ...line('Dosa', 1, 100),
        choices: [],
        lineId: id(1),
      })),
    })),
  });
  const fits = (orders: number, lines: number, more = 0) => {
    const one = forOneBill(party(orders, lines), more);
    return [one.orders.length, one.left];
  };
  expect(fits(6, 1)).toEqual([6, 0]);
  expect(fits(MAX_ORDERS, 1)).toEqual([MAX_ORDERS, 0]);
  expect(fits(MAX_ORDERS + 3, 1)).toEqual([MAX_ORDERS, 3]);
  expect(fits(7, MAX_BILL_LINES / 5)).toEqual([5, 2]);
  expect(fits(2, 1, 4)).toEqual([2, 4]);
});

test('something from an app of another version breaks nothing', () => {
  expect(fromRecord({ id: id(1), madeAt: AT, body: { new: true } })).toBeUndefined();
  expect(shown([record(1, KIND.issue, null), record(2, KIND.split, null)])).toEqual([]);
});

const till = (last: Record<string, number>, records: DeviceRecord[] = []) => {
  const { rules, business } = body();
  let kept: unknown = { series: 'A', last, rules, business, askId: id(5) } satisfies Mine;
  const device = {
    change: async <T>(_: string, change: (now: T | undefined) => T) =>
      (kept = change(kept as T)) as T,
    records: async () => records,
    time: async () => Date.parse(AT),
  } as unknown as DockDevice;
  return { device, kept: () => kept as Mine };
};

test('no number is given out twice, and each year counts by itself', async () => {
  const one = till({ '2526': 90, '2627': 4 });
  const given = await Promise.all([1, 2, 3].map(() => nextNumber(one.device)));
  expect(given.map((n) => n.sequence).sort()).toEqual([5, 6, 7]);
  expect(one.kept().last).toEqual({ '2526': 90, '2627': 7 });
  expect(await nextNumber(one.device, 12)).toMatchObject({ sequence: 12 });
  // The memory is behind what is saved here, such as after a copy was put back.
  const behind = till({ '2627': 2 }, [record(1, KIND.issue, body())]);
  expect(await nextNumber(behind.device)).toEqual({
    series: 'A',
    financialYear: '2627',
    sequence: 8,
  });
});

test('a bill passed on by QR shows its contents, and asks for a yes above the limit', () => {
  const issue = kinds.find((k) => k.kind === KIND.issue);
  expect(issue?.view(body())).toMatchObject({
    title: 'Bill A/2627/000007 for Table 4',
    totalPaise: 51_500,
  });
  const discount = (value: number) =>
    body({ discount: { type: 'percent', value, reason: 'Late' } });
  expect(issue?.approval?.(discount(10), {})).toBeUndefined();
  expect(issue?.approval?.(discount(11), {})).toEqual({
    action: 'discounts.give',
    text: `Discount of ${rupees(5_390)}`,
  });
});
