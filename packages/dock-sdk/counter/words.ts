/** The diner app's address, from the staff app's own. Locally the two are two ports. */
export function dinerAddress(staff: { protocol: string; hostname: string }): string {
  return staff.hostname.startsWith('app.')
    ? `${staff.protocol}//order.${staff.hostname.slice(4)}`
    : staff.hostname.includes('flicker-app')
      ? `${staff.protocol}//${staff.hostname.replace('flicker-app', 'flicker-order')}`
      : `${staff.protocol}//${staff.hostname}:5174`;
}

const whole = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });
const exact = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2 });
/** `₹1,250`, and with paise only when there are any. */
export const rupees = (paise: number): string =>
  `₹${paise % 100 === 0 ? whole.format(paise / 100) : exact.format(paise / 100)}`;

/** Typed rupees as paise. Undefined when it is no amount. */
export function readRupees(text: string): number | undefined {
  const found = /^(\d{1,8})(?:\.(\d{1,2}))?$/.exec(text.replaceAll(/[,\s₹]/g, ''));
  if (!found) return undefined;
  return Number(found[1]) * 100 + Number((found[2] ?? '').padEnd(2, '0'));
}

/** A typed whole number within these limits, or undefined. */
export function wholeNumber(text: string, least: number, most: number): number | undefined {
  const number = /^\d{1,9}$/.test(text.trim()) ? Number(text) : -1;
  return number >= least && number <= most ? number : undefined;
}

const DAY = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
/** `2027-01-14` as `14 Jan 2027`. */
export const dayInWords = (day: string): string => DAY.format(new Date(`${day}T00:00:00`));

/** Opens WhatsApp with this text in it. Whoever opens it presses Send there. */
export const whatsAppLink = (phone: string, text: string): string =>
  `https://wa.me/${phone.replaceAll(/\D/g, '')}?text=${encodeURIComponent(text)}`;
