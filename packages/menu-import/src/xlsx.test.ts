import { crc32, deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { readFirstSheet, writeSheet } from './xlsx.ts';

/** A zip from parts, deflated. `lie` sets every declared unzipped size to 1. */
function zip(parts: Record<string, string>, { flags = 0, lie = false } = {}): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(parts)) {
    const data = deflateRawSync(Buffer.from(text));
    const nameBuf = Buffer.from(name);
    const size = lie ? 1 : Buffer.byteLength(text);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(flags, 6);
    lh.writeUInt16LE(8, 8);
    const crc = crc32(text) >>> 0;
    lh.writeUInt32LE(data.length, 18);
    lh.writeUInt32LE(size, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(flags, 8);
    ch.writeUInt16LE(8, 10);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(data.length, 20);
    ch.writeUInt32LE(size, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt32LE(offset, 42);
    locals.push(lh, nameBuf, data);
    central.push(ch, nameBuf);
    offset += lh.length + nameBuf.length + data.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(central.length / 2, 8);
  end.writeUInt16LE(central.length / 2, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

const book = (sheet: string, extra: Record<string, string> = {}) => ({
  'xl/workbook.xml': '<workbook><sheets><sheet name="M" r:id="r7"/></sheets></workbook>',
  'xl/_rels/workbook.xml.rels':
    '<Relationships><Relationship Target="worksheets/a.xml" Id="r7"/></Relationships>',
  'xl/worksheets/a.xml': `<worksheet><sheetData>${sheet}</sheetData></worksheet>`,
  ...extra,
});
const read = (parts: Record<string, string>) => readFirstSheet(zip(parts)).map((r) => r.cells);

describe('readFirstSheet', () => {
  it('reads the sample writer’s file back', () => {
    const rows = [
      ['Item', 'Price', 'Category'],
      ['Paneer & Peas <Special>', '250', 'Mains'],
      ['Chai', '30.5', 'Drinks'],
    ];
    expect(readFirstSheet(writeSheet('Menu', rows)).map((r) => r.cells)).toEqual(rows);
  });

  it('reads shared strings, gaps, row numbers and compressed parts', () => {
    const table = readFirstSheet(
      zip(
        book(
          '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="inlineStr"><is><t>C</t></is></c></row>' +
            '<row r="2"><c r="A2" s="0"/></row>' +
            '<row r="5"><c r="B5"><v>249.99999999999997</v></c><c r="C5"><v>12.345</v></c></row>',
          { 'xl/sharedStrings.xml': '<sst><si><r><t>Ite</t></r><r><t>m</t></r></si></sst>' },
        ),
      ),
    );
    expect(table).toEqual([
      { line: 1, cells: ['Item', '', 'C'] },
      // A price with real extra decimals is left alone for the row check to refuse.
      { line: 5, cells: ['', '250', '12.345'] },
    ]);
  });

  it('shows a percentage cell as typed', () => {
    const styles =
      '<styleSheet><numFmts><numFmt numFmtId="170" formatCode="0.0%"/></numFmts>' +
      '<cellXfs><xf numFmtId="0"/><xf numFmtId="9"/><xf numFmtId="170"/></cellXfs></styleSheet>';
    const sheet =
      '<row><c s="1"><v>0.05</v></c><c s="2"><v>0.18</v></c><c s="0"><v>0.05</v></c></row>';
    expect(read(book(sheet, { 'xl/styles.xml': styles }))).toEqual([['5%', '18%', '0.05']]);
  });

  it('refuses formulas and names the cell', () => {
    const sheet =
      '<row r="1"><c r="A1"><v>1</v></c></row><row r="2"><c r="B2"><f>A1*2</f><v>2</v></c></row>';
    expect(() => read(book(sheet))).toThrow('first in cell B2');
  });

  it('does not take a sheet setting for a formula', () => {
    const sheet = '<row><c><v>1</v></c></row>';
    const parts = book(sheet);
    parts['xl/worksheets/a.xml'] += '<extLst><xm:f>Lists!A1:A3</xm:f></extLst>';
    expect(read(parts)).toEqual([['1']]);
  });

  it('refuses a zip bomb even when the declared size lies', () => {
    const bomb = zip(book(' '.repeat(30 * 1024 * 1024)), { lie: true });
    expect(bomb.length).toBeLessThan(100_000);
    expect(() => readFirstSheet(bomb)).toThrow('too large inside');
  });

  it('refuses parts that are only too large together', () => {
    const half = ' '.repeat(5 * 1024 * 1024);
    expect(() => read(book(half, { 'xl/sharedStrings.xml': half }))).toThrow('too large inside');
  });

  it('refuses encrypted and old-style files', () => {
    expect(() => readFirstSheet(zip(book(''), { flags: 1 }))).toThrow('has a password');
    const ole = Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0]), Buffer.alloc(100)]);
    expect(() => readFirstSheet(ole)).toThrow('password-protected or old-style');
  });

  it('refuses broken files with a plain message', () => {
    expect(() => readFirstSheet(Buffer.from('not a zip at all, just some longer text'))).toThrow(
      'This is not an Excel (.xlsx) file.',
    );
    expect(() => readFirstSheet(writeSheet('M', [['a']]).subarray(40))).toThrow('damaged');
    expect(() => read(book('<row><c><v>1</v></c></row><row'))).toThrow('damaged');
    expect(() => read(book('<row><c t="s"><v>9</v></c></row>'))).toThrow('damaged');
    expect(() => read(book('<row><c t="inlineStr"><is><t>&#9999999;</t></is></c></row>'))).toThrow(
      'damaged',
    );
  });

  it('refuses a file with a changed byte', () => {
    const file = writeSheet('M', [['Price'], ['250']]);
    file[file.indexOf('<v>250') + 3] = '9'.charCodeAt(0);
    expect(() => readFirstSheet(file)).toThrow('damaged');
  });

  it('never reads a date cell as a number', () => {
    const styles =
      '<styleSheet><numFmts><numFmt numFmtId="170" formatCode="dd/mm/yyyy"/>' +
      '<numFmt numFmtId="171" formatCode="[$₹-4009] #,##0.00;[Red]\\-0"/></numFmts>' +
      '<cellXfs><xf numFmtId="14"/><xf numFmtId="170"/><xf numFmtId="171"/></cellXfs></styleSheet>';
    const sheet =
      '<row><c s="0"><v>46307</v></c><c s="1"><v>46307</v></c><c t="d"><v>2026-10-12</v></c>' +
      '<c s="2"><v>250</v></c></row>';
    expect(read(book(sheet, { 'xl/styles.xml': styles }))).toEqual([
      ['(a date)', '(a date)', '(a date)', '250'],
    ]);
  });

  it('reads only plain numbers as numbers, and skips a hidden sheet', () => {
    expect(read(book('<row><c><v>0xFA</v></c></row>'))).toEqual([['0xFA']]);
    const parts = book('<row><c><v>2</v></c></row>', {
      'xl/worksheets/old.xml': '<worksheet><row><c><v>1</v></c></row></worksheet>',
    });
    parts['xl/workbook.xml'] =
      '<workbook><sheets><sheet state="hidden" r:id="r1"/><sheet r:id="r7"/></sheets></workbook>';
    parts['xl/_rels/workbook.xml.rels'] =
      '<Relationships><Relationship Target="worksheets/old.xml" Id="r1"/>' +
      '<Relationship Target="worksheets/a.xml" Id="r7"/></Relationships>';
    expect(read(parts)).toEqual([['2']]);
  });

  it('gives up early on very long text and tags', () => {
    const cell = (text: string) => `<row><c t="inlineStr"><is><t>${text}</t></is></c></row>`;
    expect(() => read(book(cell('&lt;'.repeat(1_000_000))))).toThrow('too much text');
    expect(() => read(book(cell('<!--x-->aaaaaaaaaa'.repeat(5000))))).toThrow('too much text');
    const attrs = Array.from({ length: 100_000 }, (_, i) => `a${i}="1"`).join(' ');
    expect(() => read(book(`<row ${attrs}></row>`))).toThrow('damaged');
  });

  it('gets through a file full of unclosed tags quickly', () => {
    const started = Date.now();
    expect(read(book('<row>'.repeat(200_000)))).toEqual([]);
    expect(() => read(book('<row a="'.repeat(100_000)))).toThrow('damaged');
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it('refuses too many rows and columns, and ignores empty formatted cells far away', () => {
    const row = '<row><c t="inlineStr"><is><t>x</t></is></c></row>';
    expect(read(book(row.repeat(1001)))).toHaveLength(1001);
    expect(() => read(book(row.repeat(1002)))).toThrow('too many rows');
    expect(() => read(book('<row r="1"><c r="ZZ1"><v>1</v></c></row>'))).toThrow('columns');
    expect(read(book('<row r="1"><c r="A1"><v>1</v></c><c r="XFD1" s="1"/></row>'))).toEqual([
      ['1'],
    ]);
  });
});
