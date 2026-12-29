/**
 * Just enough of .xlsx for menu import: read the first sheet's cells as text, and write a
 * one-sheet file. An .xlsx file is a zip of XML parts. Everything here treats the file as
 * hostile: sizes are capped while unzipping and the XML is read in one pass.
 */
import { crc32, inflateRawSync } from 'node:zlib';
import {
  CELL_TOO_LONG,
  columnName,
  DATE_CELL,
  formulaMessage,
  MAX_CELL_CHARS,
  MAX_COLUMNS,
  MAX_ROWS,
  MenuFileError,
  TOO_MANY_COLUMNS,
  TOO_MANY_ROWS,
  type TableRow,
} from './table.ts';

/** All unzipped parts together. A 1,000 row menu needs well under 1 MB. */
const MAX_UNZIPPED = 8 * 1024 * 1024;
const MAX_ENTRIES = 500;
/** One tag with its attributes, and the text between two tags, before anything is decoded. */
const MAX_TAG = 16_000;
const MAX_TEXT = 20_000;

const DAMAGED = 'The Excel file is damaged. Open it, save it again and upload the new copy.';
const NOT_XLSX = 'This is not an Excel (.xlsx) file.';
const TOO_BIG =
  'The Excel file is too large inside. Copy the menu into a new sheet and upload that.';
const LOCKED = 'The Excel file has a password. Remove the password, save it and upload again.';
const damaged = () => new MenuFileError(DAMAGED);

interface Entry {
  method: number;
  flags: number;
  crc: number;
  size: number;
  local: number;
}

function zipEntries(buf: Buffer): Map<string, Entry> {
  // End of central directory: last 22+ bytes, signature 0x06054b50.
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new MenuFileError(NOT_XLSX);
  const count = buf.readUInt16LE(eocd + 10);
  if (count > MAX_ENTRIES) throw new MenuFileError(TOO_BIG);
  let p = buf.readUInt32LE(eocd + 16);
  const entries = new Map<string, Entry>();
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw damaged();
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    const size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + commentLen;
    if (entries.has(name)) throw damaged();
    entries.set(name, { method, flags, crc, size, local });
  }
  return entries;
}

/** Reads parts on demand, against one shared size budget. */
function zipReader(buf: Buffer) {
  const entries = zipEntries(buf);
  let left = MAX_UNZIPPED;
  return (name: string): string | undefined => {
    const e = entries.get(name);
    if (!e) return undefined;
    if (e.flags & 1) throw new MenuFileError(LOCKED);
    const start = e.local + 30 + buf.readUInt16LE(e.local + 26) + buf.readUInt16LE(e.local + 28);
    if (start + e.size > buf.length) throw damaged();
    const data = buf.subarray(start, start + e.size);
    let out: Buffer;
    if (e.method === 0) out = data;
    else if (e.method === 8) {
      try {
        // The sizes written in a zip can lie, so the limit is on what really comes out.
        out = inflateRawSync(data, { maxOutputLength: left + 1 });
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        throw code === 'ERR_BUFFER_TOO_LARGE' ? new MenuFileError(TOO_BIG) : damaged();
      }
    } else throw damaged();
    if (out.length > left) throw new MenuFileError(TOO_BIG);
    // A changed byte must not turn one price into another.
    if (crc32(out) >>> 0 !== e.crc) throw damaged();
    left -= out.length;
    return out.toString('utf8');
  };
}

const unescape = (s: string) =>
  s.replace(/&(lt|gt|amp|quot|apos|#\d{1,7}|#x[0-9a-f]{1,6});/gi, (_, e: string) => {
    if (e === 'lt') return '<';
    if (e === 'gt') return '>';
    if (e === 'amp') return '&';
    if (e === 'quot') return '"';
    if (e === 'apos') return "'";
    const hex = e[1] === 'x' || e[1] === 'X';
    return String.fromCodePoint(hex ? parseInt(e.slice(2), 16) : Number(e.slice(1)));
  });

interface Tag {
  name: string;
  attrs: Record<string, string>;
  open: boolean;
  close: boolean;
}

const TAG = /<(\/?)([A-Za-z_][\w.:-]*)((?:\s+[\w.:-]+\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>/y;
const ATTR = /([\w.:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

/**
 * Walks the XML once, calling back for every tag with the text before it. A regex that
 * searches for closing tags takes forever on a broken file; this does not.
 */
function walk(xml: string, visit: (tag: Tag, textBefore: string) => void): void {
  let text = '';
  let i = 0;
  const keep = (more: string) => {
    if (text.length + more.length > MAX_TEXT) throw new MenuFileError(CELL_TOO_LONG);
    text += more;
  };
  const skipTo = (end: string) => {
    const at = xml.indexOf(end, i);
    if (at < 0) throw damaged();
    const from = i;
    i = at + end.length;
    return xml.slice(from, at);
  };
  while (i < xml.length) {
    const lt = xml.indexOf('<', i);
    if (lt < 0) break;
    if (lt - i > MAX_TEXT) throw new MenuFileError(CELL_TOO_LONG);
    keep(unescape(xml.slice(i, lt)));
    i = lt;
    if (xml.startsWith('<?', i)) skipTo('?>');
    else if (xml.startsWith('<!--', i)) skipTo('-->');
    else if (xml.startsWith('<![CDATA[', i)) {
      i += 9;
      keep(skipTo(']]>'));
    } else {
      TAG.lastIndex = 0;
      const m = TAG.exec(xml.slice(i, i + MAX_TAG));
      if (!m) throw damaged();
      i += TAG.lastIndex;
      const attrs: Record<string, string> = {};
      for (const a of (m[3] ?? '').matchAll(ATTR)) {
        // Keeps the prefix: a sheet's `r:id` is not its `id`.
        attrs[a[1] as string] = unescape(a[2] ?? a[3] ?? '');
      }
      const name = (m[2] as string).replace(/^.*:/, '');
      visit({ name, attrs, open: !m[1], close: Boolean(m[1]) || Boolean(m[4]) }, text);
      text = '';
    }
  }
}

function sheetPath(part: (name: string) => string | undefined): string {
  const book = part('xl/workbook.xml');
  if (book === undefined) throw new MenuFileError(NOT_XLSX);
  let rid: string | undefined;
  walk(book, (t) => {
    // A hidden sheet is not what the user sees as their menu.
    const hidden = /hidden/i.test(t.attrs['state'] ?? '');
    if (t.open && t.name === 'sheet' && !hidden) rid ??= t.attrs['r:id'];
  });
  let target: string | undefined;
  walk(part('xl/_rels/workbook.xml.rels') ?? '', (t) => {
    if (t.open && t.name === 'Relationship' && t.attrs['Id'] === rid) target = t.attrs['Target'];
  });
  if (!target) return 'xl/worksheets/sheet1.xml';
  return target.startsWith('/') ? target.slice(1) : `xl/${target}`;
}

/** Number formats that Excel builds in for dates and times. */
const builtInDate = (id: number) =>
  (id >= 14 && id <= 22) || (id >= 27 && id <= 36) || (id >= 45 && id <= 58);

/**
 * The style numbers that show a number as a percentage (so that 0.05 reads as the typed "5%")
 * or as a date.
 */
function cellStyles(xml: string): { percent: Set<number>; date: Set<number> } {
  const percentFormats = new Set([9, 10]);
  const dateFormats = new Set<number>();
  const percent = new Set<number>();
  const date = new Set<number>();
  let inCellXfs = false;
  let index = 0;
  walk(xml, (t) => {
    if (t.name === 'numFmt' && t.open) {
      // Quoted, escaped and bracketed parts are printed text, colours or currency signs.
      const code = (t.attrs['formatCode'] ?? '').replace(/"[^"]*"|\\.|[_*].|\[[^\]]*\]/g, '');
      const id = Number(t.attrs['numFmtId']);
      if (code.includes('%')) percentFormats.add(id);
      else if (/[dmyhs]/i.test(code.replace(/general/gi, ''))) dateFormats.add(id);
    } else if (t.name === 'cellXfs') inCellXfs = !t.close;
    else if (t.name === 'xf' && t.open && inCellXfs) {
      const id = Number(t.attrs['numFmtId']);
      if (percentFormats.has(id)) percent.add(index);
      else if (dateFormats.has(id) || builtInDate(id)) date.add(index);
      index++;
    }
  });
  return { percent, date };
}

function sharedStrings(xml: string): string[] {
  const out: string[] = [];
  let current = '';
  let phonetic = false;
  walk(xml, (t, before) => {
    if (t.name === 'rPh') phonetic = !t.close;
    else if (t.name === 't' && !t.open && !phonetic) {
      current += before;
      if (current.length > MAX_TEXT) throw new MenuFileError(CELL_TOO_LONG);
    } else if (t.name === 'si') {
      if (t.open) current = '';
      if (t.close) out.push(current);
    }
  });
  return out;
}

const columnIndex = (letters: string) =>
  [...letters].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;

function numberText(v: string, percent: boolean): string {
  const n = Number(v);
  // Only the ways a spreadsheet writes a number: `0xFA` is not 250.
  if (!/^-?(\d+(\.\d*)?|\.\d+)(e[+-]?\d+)?$/i.test(v) || !Number.isFinite(n)) return v;
  if (percent) return `${Number((n * 100).toFixed(6))}%`;
  // Spreadsheet floats like 249.99999999999997 back to what was typed. Real extra decimals stay,
  // so the price check can refuse them instead of rounding someone's price.
  const cents = Math.round(n * 100) / 100;
  return Math.abs(n - cents) < 1e-9 ? String(cents) : v;
}

function readSheet(buf: Buffer): TableRow[] {
  const part = zipReader(buf);
  const path = sheetPath(part);
  const sheet = part(path);
  if (sheet === undefined) throw new MenuFileError('The first sheet of the Excel file is empty.');
  const shared = sharedStrings(part('xl/sharedStrings.xml') ?? '');
  const styles = cellStyles(part('xl/styles.xml') ?? '');

  const rows: TableRow[] = [];
  let line = 0;
  let cells: string[] = [];
  let column = 0;
  let cell: { type: string; style: number; value: string; inline: string } | null = null;
  let phonetic = false;
  walk(sheet, (t, before) => {
    // Only inside a cell: the sheet's own settings also use tags called `f`.
    if (t.name === 'f' && cell) {
      throw new MenuFileError(formulaMessage(`${columnName(column)}${line}`));
    } else if (t.name === 'row') {
      if (t.open) {
        line = Number(t.attrs['r']) || line + 1;
        cells = [];
        column = -1;
      }
      if (t.close && cells.some((c) => c?.trim())) {
        // The header row does not count towards the limit.
        if (rows.length > MAX_ROWS) throw new MenuFileError(TOO_MANY_ROWS);
        rows.push({ line, cells: Array.from(cells, (c) => c ?? '') });
      }
    } else if (t.name === 'c') {
      if (t.open) {
        const letters = /^[A-Z]{1,3}(?=\d)/.exec(t.attrs['r'] ?? '')?.[0];
        column = letters ? columnIndex(letters) : column + 1;
        cell = {
          type: t.attrs['t'] ?? 'n',
          style: Number(t.attrs['s'] ?? 0),
          value: '',
          inline: '',
        };
      }
      if (t.close && cell) {
        let value: string;
        if (cell.type === 's') {
          const s = shared[Number(cell.value)];
          if (cell.value && s === undefined) throw damaged();
          value = s ?? '';
        } else if (cell.type === 'inlineStr') value = cell.inline;
        else if (cell.type === 'b') value = cell.value === '1' ? 'TRUE' : 'FALSE';
        else if (cell.type === 'd') value = cell.value && DATE_CELL;
        else if (cell.type === 'n' && cell.value && styles.date.has(cell.style)) value = DATE_CELL;
        else if (cell.type === 'n') value = numberText(cell.value, styles.percent.has(cell.style));
        else value = cell.value;
        // Empty formatted cells far to the right are common and ignored.
        // A cell of only spaces counts as empty, wherever it is.
        if (value.trim() !== '') {
          if (column >= MAX_COLUMNS) throw new MenuFileError(TOO_MANY_COLUMNS);
          if (value.length > MAX_CELL_CHARS) throw new MenuFileError(CELL_TOO_LONG);
          cells[column] = value;
        }
        cell = null;
      }
    } else if (cell && !t.open) {
      if (t.name === 'v') cell.value = before;
      else if (t.name === 't' && !phonetic) {
        cell.inline += before;
        if (cell.inline.length > MAX_TEXT) throw new MenuFileError(CELL_TOO_LONG);
      }
    }
    if (t.name === 'rPh') phonetic = !t.close;
  });
  return rows;
}

/** The first sheet's non-empty rows as text cells. */
export function readFirstSheet(buf: Buffer): TableRow[] {
  // Password-protected workbooks and old .xls files are both this other container.
  if (buf.length >= 4 && buf.readUInt32BE(0) === 0xd0cf11e0) {
    throw new MenuFileError(
      'This is a password-protected or old-style (.xls) Excel file. Save it as .xlsx without a password.',
    );
  }
  try {
    return readSheet(buf);
  } catch (err) {
    if (err instanceof MenuFileError) throw err;
    throw damaged(); // Offsets or character codes that point nowhere.
  }
}

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const PACKAGE = 'http://schemas.openxmlformats.org/package/2006';
const DOC = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const SHEET_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml';

/** A one-sheet .xlsx with text cells (numbers below the header stay numbers). Never writes formulas. */
export function writeSheet(name: string, rows: string[][]): Buffer {
  const sheetRows = rows
    .map((r, ri) => {
      const cells = r.map((v, ci) => {
        const ref = `${columnName(ci)}${ri + 1}`;
        return ri > 0 && /^\d+(\.\d+)?$/.test(v)
          ? `<c r="${ref}"><v>${v}</v></c>`
          : `<c r="${ref}" t="inlineStr"><is><t>${esc(v)}</t></is></c>`;
      });
      return `<row r="${ri + 1}">${cells.join('')}</row>`;
    })
    .join('');
  return zipStored([
    [
      '[Content_Types].xml',
      `${XML}<Types xmlns="${PACKAGE}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${SHEET_TYPE}.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${SHEET_TYPE}.worksheet+xml"/></Types>`,
    ],
    [
      '_rels/.rels',
      `${XML}<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="rId1" Type="${DOC}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    ],
    [
      'xl/workbook.xml',
      `${XML}<workbook xmlns="${MAIN}" xmlns:r="${DOC}"><sheets><sheet name="${esc(name)}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    ],
    [
      'xl/_rels/workbook.xml.rels',
      `${XML}<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="rId1" Type="${DOC}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    ],
    [
      'xl/worksheets/sheet1.xml',
      `${XML}<worksheet xmlns="${MAIN}"><sheetData>${sheetRows}</sheetData></worksheet>`,
    ],
  ]);
}

/** A zip with stored (uncompressed) entries. */
function zipStored(parts: [string, string][]): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of parts) {
    const data = Buffer.from(text, 'utf8');
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = crc32(data) >>> 0;
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(data.length, 18);
    lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(data.length, 20);
    ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt32LE(offset, 42);
    locals.push(lh, nameBuf, data);
    central.push(ch, nameBuf);
    offset += lh.length + nameBuf.length + data.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(parts.length, 8);
  end.writeUInt16LE(parts.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}
