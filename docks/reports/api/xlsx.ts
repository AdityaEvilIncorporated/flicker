import { crc32, deflateRawSync } from 'node:zlib';

/** Just enough of .xlsx to write: sheets with text, rupees, counts and days. It is a zip of XML. */

export type Cell =
  | string
  | null
  | { readonly paise: number }
  | { readonly count: number }
  /** A day in India, `YYYY-MM-DD`. */
  | { readonly day: string };
export interface Sheet {
  /** At most 31 letters, and no two alike. */
  readonly name: string;
  readonly head: readonly string[];
  readonly rows: readonly (readonly Cell[])[];
  /** Above the head, each in a row of its own. */
  readonly notes?: readonly string[];
}

// What XML cannot hold, such as a bell sign that somebody pasted into a name.
// eslint-disable-next-line no-control-regex
const FORBIDDEN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g;
const MAX_CELL = 32_000;
const esc = (text: string) =>
  text
    .slice(0, MAX_CELL)
    .toWellFormed()
    .replace(FORBIDDEN, '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

/** The places of the styles below, in `cellXfs`. */
const STYLE = { plain: 0, head: 1, rupees: 2, count: 3, day: 4, rupeesHead: 5 } as const;
const STYLES = `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="1"><numFmt numFmtId="164" formatCode="dd\\-mmm\\-yyyy"/></numFmts>
<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>
<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>
<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="6"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="4" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="3" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment horizontal="right"/></xf></cellXfs>
</styleSheet>`;

const columnName = (index: number): string =>
  (index >= 26 ? columnName(Math.floor(index / 26) - 1) : '') +
  String.fromCharCode(65 + (index % 26));
/** Days since the one that Excel calls 0. */
const serial = (day: string) => Date.parse(day) / 86_400_000 + 25_569;

function cellXml(cell: Cell, ref: string, textStyle: number): string {
  if (cell === null || cell === '') return '';
  if (typeof cell === 'string') {
    // Text stays text: a name that begins with = is never worked out as a formula.
    return `<c r="${ref}" t="inlineStr" s="${textStyle}"><is><t xml:space="preserve">${esc(cell)}</t></is></c>`;
  }
  if ('paise' in cell) {
    return `<c r="${ref}" s="${STYLE.rupees}"><v>${(cell.paise / 100).toFixed(2)}</v></c>`;
  }
  if ('day' in cell) return `<c r="${ref}" s="${STYLE.day}"><v>${serial(cell.day)}</v></c>`;
  return `<c r="${ref}" s="${STYLE.count}"><v>${cell.count}</v></c>`;
}

const lengthOf = (cell: Cell | undefined): number =>
  typeof cell === 'string' ? cell.length : cell ? 13 : 0;

function sheetXml({ head, rows, notes = [] }: Sheet): string {
  const isNumber = head.map((_, i) => rows.some((r) => typeof r[i] === 'object' && r[i] !== null));
  const widths = head.map((title, i) =>
    Math.min(60, Math.max(title.length, ...rows.slice(0, 500).map((r) => lengthOf(r[i]))) + 2),
  );
  let at = 0;
  const line = (cells: readonly Cell[], style: (column: number) => number) => {
    at += 1;
    const inside = cells.map((cell, i) => cellXml(cell, `${columnName(i)}${at}`, style(i)));
    return `<row r="${at}">${inside.join('')}</row>`;
  };
  const body = [
    ...notes.map((note) => line([note], () => STYLE.plain)),
    line(head, (i) => (isNumber[i] ? STYLE.rupeesHead : STYLE.head)),
  ];
  const top = at;
  for (const row of rows) body.push(line(row, () => STYLE.plain));
  return `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="${top}" topLeftCell="A${top + 1}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${widths
    .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`)
    .join('')}</cols><sheetData>${body.join('')}</sheetData></worksheet>`;
}

function zip(parts: readonly (readonly [string, string])[]): Buffer {
  const files: Buffer[] = [];
  const list: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of parts) {
    const whole = Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n${text}`);
    const packed = deflateRawSync(whole);
    const path = Buffer.from(name);
    // Version, flags, method, time, day (1 January 1980), check sum and sizes: the same in both places.
    const about = Buffer.alloc(26);
    about.writeUInt16LE(20, 0);
    about.writeUInt16LE(0x0800, 2);
    about.writeUInt16LE(8, 4);
    about.writeUInt16LE(0x21, 8);
    about.writeUInt32LE(crc32(whole), 10);
    about.writeUInt32LE(packed.length, 14);
    about.writeUInt32LE(whole.length, 18);
    about.writeUInt16LE(path.length, 22);
    const file = Buffer.concat([Buffer.from('PK\u0003\u0004'), about, path, packed]);
    const where = Buffer.alloc(14);
    where.writeUInt32LE(offset, 10);
    list.push(Buffer.concat([Buffer.from('PK\u0001\u0002\u0014\u0000'), about, where, path]));
    files.push(file);
    offset += file.length;
  }
  const directory = Buffer.concat(list);
  const end = Buffer.alloc(22);
  end.write('PK\u0005\u0006', 'latin1');
  end.writeUInt16LE(parts.length, 8);
  end.writeUInt16LE(parts.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...files, directory, end]);
}

const TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
const LINK = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PACKAGE = 'http://schemas.openxmlformats.org/package/2006';

export function writeWorkbook(sheets: readonly Sheet[]): Buffer {
  const all = sheets.map((sheet, i) => ({ sheet, id: `rId${i + 1}`, file: `sheet${i + 1}.xml` }));
  const styles = `rId${sheets.length + 1}`;
  return zip([
    [
      '[Content_Types].xml',
      `<Types xmlns="${PACKAGE}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${TYPE}.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${TYPE}.styles+xml"/>${all
        .map(
          ({ file }) =>
            `<Override PartName="/xl/worksheets/${file}" ContentType="${TYPE}.worksheet+xml"/>`,
        )
        .join('')}</Types>`,
    ],
    [
      '_rels/.rels',
      `<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="rId1" Type="${LINK}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    ],
    [
      'xl/workbook.xml',
      `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${LINK}"><sheets>${all
        .map(
          ({ sheet, id }, i) =>
            `<sheet name="${esc(sheet.name)}" sheetId="${i + 1}" r:id="${id}"/>`,
        )
        .join('')}</sheets></workbook>`,
    ],
    [
      'xl/_rels/workbook.xml.rels',
      `<Relationships xmlns="${PACKAGE}/relationships">${all
        .map(
          ({ id, file }) =>
            `<Relationship Id="${id}" Type="${LINK}/worksheet" Target="worksheets/${file}"/>`,
        )
        .join(
          '',
        )}<Relationship Id="${styles}" Type="${LINK}/styles" Target="styles.xml"/></Relationships>`,
    ],
    ['xl/styles.xml', STYLES],
    ...all.map(({ sheet, file }) => [`xl/worksheets/${file}`, sheetXml(sheet)] as const),
  ]);
}
