/** A sheet as text cells. `line` is the row number the user sees in their spreadsheet. */
export interface TableRow {
  line: number;
  cells: string[];
  /** CSV only: how many cells the line has, counting blank ones at the end. */
  width?: number;
}

/** A file that cannot be read at all. The message is plain enough to show to the user. */
export class MenuFileError extends Error {}

export const MAX_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_ROWS = 1000;
export const MAX_COLUMNS = 100;
export const MAX_CELL_CHARS = 2000;

/** What a date cell reads as, so that its day number is never taken for a price or a name. */
export const DATE_CELL = '(a date)';

export const TOO_MANY_ROWS = `The file has too many rows. Import at most ${MAX_ROWS} items at a time.`;
export const TOO_MANY_COLUMNS = `The file has more than ${MAX_COLUMNS} columns. Remove the ones that are not part of the menu.`;
export const CELL_TOO_LONG = 'One cell has far too much text. Check the file.';
export const formulaMessage = (cell: string) =>
  `The file has formulas (first in cell ${cell}). Copy the sheet, paste it as values only, and upload again.`;

export function columnName(index: number): string {
  let n = index + 1;
  let out = '';
  while (n > 0) {
    out = String.fromCharCode(65 + ((n - 1) % 26)) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}
