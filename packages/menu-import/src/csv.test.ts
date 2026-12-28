import { describe, expect, it } from 'vitest';
import { parseCsv } from './csv.ts';

const cells = (text: string) => parseCsv(text).map((r) => r.cells);

describe('parseCsv', () => {
  it('reads quotes, doubled quotes, line breaks inside fields and a byte order mark', () => {
    expect(cells('\uFEFFa,"b,c","say ""hi""",\r\n"two\nlines",2\rlast')).toEqual([
      ['a', 'b,c', 'say "hi"'],
      ['two\nlines', '2'],
      ['last'],
    ]);
  });

  it('keeps a quote in the middle of a field as written', () => {
    expect(cells('12" Pizza,250')).toEqual([['12" Pizza', '250']]);
  });

  it('skips blank rows but keeps row numbers, and stops at the limits while reading', () => {
    expect(parseCsv('a\n\n,,\nb')).toEqual([
      { line: 1, cells: ['a'], width: 1 },
      { line: 4, cells: ['b'], width: 1 },
    ]);
    expect(parseCsv(`a${'\n'.repeat(2_000_000)}`)).toHaveLength(1);
    expect(parseCsv(`a${','.repeat(2_000_000)}`)[0]?.cells).toEqual(['a']);
    // The unclosed quote at the end is never reached.
    expect(() => parseCsv(`${'a\n'.repeat(1002)}"`)).toThrow('too many rows');
  });

  it('refuses an unclosed quote', () => {
    expect(() => parseCsv('a,"b\nc,d')).toThrow('never closed');
  });
});
