/** Addresses and small words for the screens. Nothing here runs on the server. */
import { businessDate, formatPaise } from '@flicker/money';

export const ACCOUNTS_PATH = '/api/docks/accounts';
const HREF = '#/d/accounts';
export const monthHref = (month: string) => `${HREF}/month/${month}`;
export const filesHref = (month: string) => `${HREF}/month/${month}/files`;
export const expensesHref = (month: string) => `${HREF}/expenses/${month}`;
export const NEW_EXPENSE_HREF = `${HREF}/expenses/new`;
export const CUSTOMERS_HREF = `${HREF}/customers`;
export const NEW_CUSTOMER_HREF = `${CUSTOMERS_HREF}/new`;
export const customerHref = (id: string) => `${CUSTOMERS_HREF}/c/${id}`;
export const billHref = (billId: string) => `#/d/billing/bills/${billId}`;

export const rupees = (paise: number) => formatPaise(paise).replace(/\.00$/, '');
/** What somebody typed, in paise. Undefined when it is no amount. */
export function readRupees(text: string): number | undefined {
  const clean = text.replaceAll(',', '').trim();
  return /^\d{1,7}(\.\d{1,2})?$/.test(clean) ? Math.round(Number(clean) * 100) : undefined;
}

export const today = () => businessDate(new Date());
export const thisMonth = () => today().slice(0, 7);
/** The month in an address, or this one. None that is still to come. */
export const readMonth = (text: string | undefined) =>
  /^20\d\d-(0[1-9]|1[0-2])$/.test(text ?? '') && (text as string) <= thisMonth()
    ? (text as string)
    : thisMonth();
export function monthBeside(month: string, by: 1 | -1): string {
  const [year = 0, number = 0] = month.split('-').map(Number);
  return new Date(Date.UTC(year, number - 1 + by, 1)).toISOString().slice(0, 7);
}
export const monthText = (month: string) =>
  new Date(`${month}-01T00:00:00Z`).toLocaleDateString('en-IN', {
    ...{ timeZone: 'UTC', month: 'long', year: 'numeric' },
  });

export const dateText = (day: string) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString('en-IN', {
    ...{ timeZone: 'UTC', day: 'numeric', month: 'short' },
    ...(day.slice(0, 4) === today().slice(0, 4) ? {} : { year: 'numeric' }),
  });
export const dayText = (day: string) => (day === today() ? 'Today' : dateText(day));
export function whenText(at: string): string {
  const time = new Date(at).toLocaleTimeString('en-IN', {
    ...{ timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' },
  });
  const day = businessDate(new Date(at));
  return day === today() ? time : `${dateText(day)}, ${time}`;
}
export const counted = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;
