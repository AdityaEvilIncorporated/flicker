/**
 * Minimal RFC 4180 CSV reader: quoted fields, doubled quotes, CRLF, LF or CR line ends.
 * `sep` is ',' or a tab for pasted cells. A quote opens a quoted field only at its start,
 * so `12" Pizza` is read as written. Blank rows are skipped and every limit is applied while
 * reading, so a huge file is given up on early.
 */
import {
  CELL_TOO_LONG,
  MAX_CELL_CHARS,
  MAX_COLUMNS,
  MAX_ROWS,
  MenuFileError,
  TOO_MANY_COLUMNS,
  TOO_MANY_ROWS,
  type TableRow,
} from './table.ts';

export function parseCsv(text: string, sep = ','): TableRow[] {
  const rows: TableRow[] = [];
  let cells: string[] = [];
  let field = '';
  let column = 0;
  let line = 1;
  let quoted = false;
  let i = 0;
  if (text.charCodeAt(0) === 0xfeff) i = 1; // byte order mark from spreadsheet exports

  const add = (ch: string) => {
    field += ch;
    if (field.length > MAX_CELL_CHARS) throw new MenuFileError(CELL_TOO_LONG);
  };
  const endField = () => {
    if (field.trim()) {
      if (column >= MAX_COLUMNS) throw new MenuFileError(TOO_MANY_COLUMNS);
      while (cells.length < column) cells.push('');
      cells[column] = field;
    }
    field = '';
    column++;
  };
  // Empty cells are only kept when something follows them in the row.
  const endRow = () => {
    endField();
    if (cells.length) {
      // The header row does not count towards the limit.
      if (rows.length > MAX_ROWS) throw new MenuFileError(TOO_MANY_ROWS);
      rows.push({ line, cells, width: column });
      cells = [];
    }
    column = 0;
    line++;
  };

  for (; i < text.length; i++) {
    const ch = text[i] as string;
    if (quoted) {
      if (ch !== '"') add(ch);
      else if (text[i + 1] === '"') {
        add('"');
        i++;
      } else quoted = false;
    } else if (ch === '"' && field === '') quoted = true;
    else if (ch === sep) endField();
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      endRow();
    } else add(ch);
  }
  if (quoted) throw new MenuFileError('A quote (") is opened but never closed. Check the file.');
  endRow();
  return rows;
}
