import { describe, expect, it } from 'vitest';
import { parseCsv } from './csv.ts';

describe('parseCsv', () => {
  it('reads quotes, doubled quotes, line breaks inside fields and a byte order mark', () => {
    expect(parseCsv('\uFEFFa,"b,c","say ""hi""",\r\n"two\nlines",2\rlast')).toEqual([
      ['a', 'b,c', 'say "hi"', ''],
      ['two\nlines', '2'],
      ['last'],
    ]);
  });

  it('keeps a quote in the middle of a field as written', () => {
    expect(parseCsv('12" Pizza,250')).toEqual([['12" Pizza', '250']]);
  });

  it('refuses an unclosed quote', () => {
    expect(() => parseCsv('a,"b\nc,d')).toThrow('never closed');
  });
});
