/** What the billing screens read from the server, and small words for it. Nothing here runs there. */
import { businessDate, formatPaise } from '@flicker/money';
import type { BillLine, Split } from '../offline-bodies';

export const BILLING_PATH = '/api/docks/billing';
/** The newest bills. Kept on the device, so that the last ones are there without internet. */
export const NEWEST_PATH = `${BILLING_PATH}/bills?limit=50`;
export const BILLS_HREF = '#/d/billing/bills';
export const TAX_HREF = '#/d/billing/tax';
export const billHref = (billId: string) => `${BILLS_HREF}/${billId}`;
export const makeHref = (orderIds: readonly string[], label: string) =>
  `${BILLS_HREF}/make/${orderIds.join(',')}/${encodeURIComponent(label)}`;

export interface Bill {
  billId: string;
  number: string;
  title: string;
  regime: 'regular' | 'composition' | 'unregistered';
  business: {
    name: string;
    legalName: string;
    address: string;
    gstin: string | null;
    fssai: string | null;
  };
  /** On a tax invoice. Not on bills that this device kept from an older app, like the next ones. */
  serviceCode?: string | null;
  buyer?: { name: string; address: string; gstin: string } | null;
  day: string;
  issuedAt: string;
  label: string | null;
  lines: (BillLine & {
    position: number;
    taxablePaise: number;
    cgstPaise: number;
    sgstPaise: number;
    vatPaise: number;
  })[];
  subtotalPaise: number;
  discount: {
    type: 'percent' | 'amount';
    value: number;
    reason: string;
    amountPaise: number;
  } | null;
  serviceCharge: {
    percent: number;
    amountPaise: number;
    taxClass: string;
    cgstPaise: number;
    sgstPaise: number;
    takenOff: { amountPaise: number } | null;
  } | null;
  roundToRupee: boolean;
  roundOffPaise: number;
  totalPaise: number;
  payablePaise: number;
  void: {
    kind: 'void' | 'correction' | 'duplicate';
    reason: string;
    at: string;
    staffId: string | null;
    approvedBy: string | null;
    otherBillId: string | null;
  } | null;
  refunds: { id: string; amountPaise: number; reason: string; at: string }[];
  refundedPaise: number;
  creditNotes?: readonly {
    id: string;
    number: string;
    issuedAt: string;
    reason: string;
    /** Position 0 is the service charge. */
    lines: readonly {
      position: number;
      taxablePaise: number;
      cgstPaise: number;
      sgstPaise: number;
      vatPaise: number;
    }[];
    taxes: readonly { rate: number; taxable: number; cgst: number; sgst: number }[];
    vatTotals: readonly { rate: number; vat: number }[];
    roundOffPaise: number;
    totalPaise: number;
  }[];
  people: Readonly<Record<string, string>>;
  numbers: Readonly<Record<string, string>>;
  split: { kind: Split['kind']; parts: readonly { amountPaise: number }[] } | null;
}

/** ₹515, and ₹12.26 where there are paise. */
export const rupees = (paise: number) => formatPaise(paise).replace(/\.00$/, '');
/** In a column of a bill, always with paise. */
export const exact = (paise: number) =>
  paise < 0 ? `−${formatPaise(-paise)}` : formatPaise(paise);

export const amountText = (amount: BillLine['amount']) => {
  if (amount.unit === 'piece') return `${amount.count}×`;
  return amount.grams >= 1000 ? `${amount.grams / 1000} kg` : `${amount.grams} g`;
};
export const lineText = (l: Pick<BillLine, 'amount' | 'name' | 'variantName'>) =>
  `${amountText(l.amount)} ${[l.name, l.variantName].filter(Boolean).join(', ')}`;
export const pieces = (lines: readonly Pick<BillLine, 'amount'>[]) =>
  lines.reduce((sum, l) => sum + (l.amount.unit === 'piece' ? l.amount.count : 1), 0);
export const itemsText = (n: number) => `${n} ${n === 1 ? 'item' : 'items'}`;

/** Said where a party has more orders than one bill is made for. */
export const leftText = (now: number, left: number) =>
  `This bill is for the first ${now === 1 ? 'order' : `${now} orders`}. ${left} more ${
    left === 1 ? 'needs' : 'need'
  } another bill.`;

/** `000042` of `A/2627/000042`: enough within one device's day. */
export const shortNumber = (number: string) => number.split('/').at(-1) ?? number;

const INDIA = { timeZone: 'Asia/Kolkata' } as const;
export const clockText = (iso: string) =>
  new Date(iso).toLocaleTimeString('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    ...INDIA,
  });
export const dayText = (iso: string) =>
  new Date(iso).toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    ...INDIA,
  });
/** Whether the bill's month is over in India. From then on it is refunded, not voided. */
export const isMonthOver = ({ day }: Pick<Bill, 'day'>) => day.slice(0, 7) !== today().slice(0, 7);
export const today = () => businessDate(new Date());

/** "₹1,200.50" or "1200.5" as paise. Undefined: not an amount. */
export function readRupees(text: string): number | undefined {
  const match = /^(\d{1,8})(?:\.(\d{1,2}))?$/.exec(text.replace(/[₹,\s]/g, ''));
  if (!match) return undefined;
  return Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
}
