/**
 * Whether a GSTIN or an FSSAI number has the right form. That is all these say: a number of the
 * right form may still belong to someone else, or to nobody. Runs in the browser too.
 */

const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
/** State, PAN, which registration of that PAN, the letter Z, and the check digit. */
const GSTIN_RE = /^(0[1-9]|[12][0-9]|3[0-8]|97)[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const FSSAI_RE = /^[0-9]{14}$/;

/** Without the spaces and dashes people type to read it more easily, and in capitals. */
export const cleanNumber = (typed: string): string => typed.replace(/[\s-]/g, '').toUpperCase();

/** The last character of a GSTIN, worked out from the 14 before it. */
export function gstinCheckDigit(first14: string): string {
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const product = DIGITS.indexOf(first14.charAt(i)) * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(product / 36) + (product % 36);
  }
  return DIGITS.charAt((36 - (sum % 36)) % 36);
}

/** For a number that `cleanNumber` has been through. */
export const isGstin = (gstin: string): boolean =>
  GSTIN_RE.test(gstin) && gstinCheckDigit(gstin) === gstin.charAt(14);
/**
 * A restaurant's own GSTIN, by its length only: the owner of Flicker wants no more than that asked of
 * a restaurant (T-120). A guest's GSTIN goes on their tax claim, so `isGstin` checks that one.
 */
export const looksLikeGstin = (gstin: string): boolean => /^[0-9A-Z]{15}$/.test(gstin);
export const isFssai = (fssai: string): boolean => FSSAI_RE.test(fssai);

/** What a restaurant is legally called and registered as. */
export interface LegalDetails {
  readonly legalName: string;
  readonly address: string;
  /** Null: the restaurant says it is not registered for GST. */
  readonly gstin: string | null;
  /** Null: not given. Many small places have none yet. */
  readonly fssai: string | null;
}
