/**
 * A cell that starts like a formula runs as one when the file is opened in Excel, and a diner can
 * choose their own name. Only text columns need this, and plain numbers are left as they are.
 */
function harmless(value: string): string {
  return /^[=+\-@\t\r]/.test(value) && !/^[+-]?[\d ]+$/.test(value) ? `'${value}` : value;
}

export function csvCell(value: string | null, isText: boolean): string {
  if (value === null) return '';
  const safe = isText ? harmless(value) : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

export function csvLine(cells: readonly string[]): string {
  return `${cells.join(',')}\r\n`;
}

/** Tells Excel that the file is UTF-8, so names in Indian scripts are shown correctly. */
export const CSV_START = '\uFEFF';
