import { parseCsv } from './csv.ts';
import {
  columnName,
  formulaMessage,
  MAX_FILE_BYTES,
  MenuFileError,
  type TableRow,
} from './table.ts';
import { readFirstSheet } from './xlsx.ts';

/** CSV text, or cells pasted from a spreadsheet (tab separated), as non-empty rows. */
export function readCells(text: string): TableRow[] {
  if (text.length > MAX_FILE_BYTES) throw new MenuFileError(FILE_TOO_LARGE);
  if (text.includes('\u0000')) throw new MenuFileError(NOT_TEXT);
  const firstBreak = text.search(/[\r\n]/);
  const sep = text.slice(0, firstBreak < 0 ? text.length : firstBreak).includes('\t') ? '\t' : ',';
  const rows = parseCsv(text, sep);
  for (const { line, cells } of rows) {
    const column = cells.findIndex((c) => c.trimStart().startsWith('='));
    if (column >= 0) throw new MenuFileError(formulaMessage(`${columnName(column)}${line}`));
  }
  return rows;
}

const FILE_TOO_LARGE = `The file is too large. Upload at most ${MAX_FILE_BYTES / 1024 / 1024} MB.`;
const NOT_TEXT = 'This file is not a spreadsheet. Upload an .xlsx or .csv file.';

function decode(bytes: Buffer): string {
  const utf16 =
    bytes[0] === 0xff && bytes[1] === 0xfe
      ? 'utf-16le'
      : bytes[0] === 0xfe && bytes[1] === 0xff
        ? 'utf-16be'
        : null;
  try {
    return new TextDecoder(utf16 ?? 'utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new MenuFileError(
      'Some letters in the file cannot be read. Save it as "CSV UTF-8" or .xlsx and upload again.',
    );
  }
}

/** An uploaded file (.xlsx or .csv) as non-empty rows. Throws `MenuFileError`. */
export function readMenuFile(bytes: Buffer): TableRow[] {
  if (bytes.length > MAX_FILE_BYTES) throw new MenuFileError(FILE_TOO_LARGE);
  // Told apart by content, not by the file's name.
  const head = bytes.length >= 4 ? bytes.readUInt32BE(0) : 0;
  const excel = head === 0x504b0304 || head === 0xd0cf11e0;
  const rows = excel ? readFirstSheet(bytes) : readCells(decode(bytes));
  if (!rows.length) throw new MenuFileError('The file is empty.');
  return rows;
}
