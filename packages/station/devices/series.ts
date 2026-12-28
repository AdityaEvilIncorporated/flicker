// No I or O: on a printed bill they look like 1 and 0.
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const MAX_LETTERS = 3;

/** The series of a restaurant's nth device, counting from 0: A to Z, then AA, AB and so on. */
export function billSeries(index: number): string {
  if (!Number.isSafeInteger(index) || index < 0) throw new Error('Invalid device index');
  let rest = index;
  let code = '';
  do {
    code = `${LETTERS[rest % LETTERS.length]}${code}`;
    rest = Math.floor(rest / LETTERS.length) - 1;
  } while (rest >= 0);
  if (code.length > MAX_LETTERS) throw new Error('No bill series left');
  return code;
}

/**
 * A bill number such as `A/2627/000001`. GST allows 16 characters: letters, digits, "-" and "/".
 * `financialYear` is the last two digits of both years, April to March in India.
 */
export function formatBillNumber(series: string, financialYear: string, sequence: number): string {
  if (!/^[A-HJ-NP-Z]{1,3}$/.test(series)) throw new Error('Invalid bill series');
  const [, from, to] = /^(\d{2})(\d{2})$/.exec(financialYear) ?? [];
  if (from === undefined || (Number(from) + 1) % 100 !== Number(to)) {
    throw new Error('Invalid financial year');
  }
  if (!Number.isInteger(sequence) || sequence < 1 || sequence > 9_999_999) {
    throw new Error('Invalid bill sequence');
  }
  return `${series}/${financialYear}/${String(sequence).padStart(6, '0')}`;
}
