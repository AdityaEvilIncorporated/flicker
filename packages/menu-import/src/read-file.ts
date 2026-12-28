import { CsvError, parseCsv } from './csv.ts';
import {
  CELL_TOO_LONG,
  columnName,
  formulaMessage,
  MAX_CELL_CHARS,
  MAX_COLUMNS,
  MAX_FILE_BYTES,
  MAX_ROWS,
  MenuFileError,
  TOO_MANY_COLUMNS,
  TOO_MANY_ROWS,
  type TableRow,
} from './table.ts';
import { readFirstSheet } from './xlsx.ts';

/** CSV text, or cells pasted from a spreadsheet (tab separated), as non-empty rows. */
export function readCells(text: string): TableRow[] {
  if (text.length > MAX_FILE_BYTES) throw new MenuFileError(FILE_TOO_LARGE);
  if (text.includes('\u0000')) throw new MenuFileError(NOT_TEXT);
  const sep = text.split(/\r?\n|\r/, 1)[0]?.includes('\t') ? '\t' : ',';
  let parsed: string[][];
  try {
    parsed = parseCsv(text, sep);
  } catch (err) {
    if (err instanceof CsvError) throw new MenuFileError(err.message);
    throw err;
  }
  const rows: TableRow[] = [];
  parsed.forEach((cells, i) => {
    if (cells.every((c) => !c.trim())) return;
    // Trailing empty columns are common in exports and do not count.
    while (!cells[cells.length - 1]?.trim()) cells.pop();
    if (rows.length > MAX_ROWS) throw new MenuFileError(TOO_MANY_ROWS);
    if (cells.length > MAX_COLUMNS) throw new MenuFileError(TOO_MANY_COLUMNS);
    cells.forEach((c, column) => {
      if (c.length > MAX_CELL_CHARS) throw new MenuFileError(CELL_TOO_LONG);
      if (c.trimStart().startsWith('=')) {
        throw new MenuFileError(formulaMessage(`${columnName(column)}${i + 1}`));
      }
    });
    rows.push({ line: i + 1, cells });
  });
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
  if (head === 0x504b0304 || head === 0xd0cf11e0) return readFirstSheet(bytes);
  const rows = readCells(decode(bytes));
  if (!rows.length) throw new MenuFileError('The file is empty.');
  return rows;
}
