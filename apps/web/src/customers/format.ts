/**
 * Pure formatting, validation, and hash-route helpers for customer screens.
 * Kept free of Node/server imports and Zod so the browser bundle stays small.
 */

export * from './route';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INVISIBLE_OR_SEP = /[\s().\-\p{Cf}\p{Pd}]/gu;
const INDIAN_LOCAL = /^(?:\+91|91|0)?([2-9]\d{9})$/;
const INDIAN_E164 = /^\+91[2-9]\d{9}$/;
const INTL_E164 = /^\+[1-9]\d{7,14}$/;
const NAME_MAX = 120;

export function isRecordId(value: string): boolean {
  return UUID_RE.test(value);
}

/** Matches `@flicker/schemas` `phoneNumber` normalization and validation. */
export function normalizePhone(typed: string): string | null {
  if (typed.length > 40) return null;
  const compact = typed.replace(INVISIBLE_OR_SEP, '');
  const indian = INDIAN_LOCAL.exec(compact)?.[1];
  const e164 = indian !== undefined ? `+91${indian}` : compact;
  if (e164.startsWith('+91')) return INDIAN_E164.test(e164) ? e164 : null;
  return INTL_E164.test(e164) ? e164 : null;
}

/** Formats `+919000012345` as `+91 90000 12345` for readable display. */
export function formatPhone(phone: string): string {
  const indian = /^\+91(\d{5})(\d{5})$/.exec(phone);
  if (indian) return `+91 ${indian[1]} ${indian[2]}`;
  return phone;
}

export function validateCustomerFields(input: {
  readonly name: string;
  readonly phone: string;
  readonly requirePhone?: boolean;
  readonly keepExistingPhone?: boolean;
  readonly clearPhone?: boolean;
  readonly clearName?: boolean;
}): {
  readonly nameError?: string;
  readonly phoneError?: string;
  readonly formError?: string;
  readonly normalizedName?: string;
  readonly normalizedPhone?: string;
} {
  const trimmedName = input.clearName ? '' : input.name.trim();
  const trimmedPhone = input.clearPhone ? '' : input.phone.trim();

  if (trimmedName.length > NAME_MAX) {
    return { nameError: `Name must be ${NAME_MAX} characters or fewer.` };
  }

  let normalizedPhone: string | undefined;
  if (trimmedPhone !== '') {
    const parsed = normalizePhone(trimmedPhone);
    if (parsed === null) {
      return { phoneError: 'Enter a valid 10-digit mobile number or include +country code.' };
    }
    normalizedPhone = parsed;
  } else if (input.requirePhone) {
    return { phoneError: 'Enter a valid phone number.' };
  }

  const willHaveName = trimmedName !== '';
  const willHavePhone =
    normalizedPhone !== undefined || (input.keepExistingPhone === true && !input.clearPhone);

  if (!willHaveName && !willHavePhone) {
    return { formError: 'Keep at least a name or a phone number.' };
  }

  return {
    ...(trimmedName !== '' ? { normalizedName: trimmedName } : {}),
    ...(normalizedPhone !== undefined ? { normalizedPhone } : {}),
  };
}

const indiaDateFormat = new Intl.DateTimeFormat('en-IN', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'Asia/Kolkata',
});

export function formatConsentDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'Unknown time';
  return indiaDateFormat.format(date);
}

export function formatOutletPlace(outletId: string | null): string {
  if (outletId === null) return 'Place not recorded';
  return `Outlet ${outletId.slice(0, 8).toUpperCase()}`;
}

export function customerDisplayName(name: string | null): string {
  return name !== null && name.trim() !== '' ? name : 'Unnamed customer';
}
