import { describe, expect, test } from 'vitest';
import { parseSiteText } from './site';

describe('site text', () => {
  test('reads headings, lists, paragraphs and links', () => {
    const text =
      '## Who we are\nMade-up Foods,\n1 Sample Road.\n\n- one\n- two at https://example.test/a.\nWrite to help@example.test';
    expect(parseSiteText(text)).toEqual([
      { type: 'heading', text: 'Who we are' },
      { type: 'text', parts: ['Made-up Foods, 1 Sample Road.'] },
      {
        type: 'list',
        items: [
          ['one'],
          ['two at ', { href: 'https://example.test/a', text: 'https://example.test/a' }, '.'],
        ],
      },
      {
        type: 'text',
        parts: ['Write to ', { href: 'mailto:help@example.test', text: 'help@example.test' }],
      },
    ]);
  });

  test('links only to web and email addresses, and keeps markup as words', () => {
    const [block] = parseSiteText('<a href="javascript:alert(1)">x</a> data:text/html,y');
    expect(block).toEqual({
      type: 'text',
      parts: ['<a href="javascript:alert(1)">x</a> data:text/html,y'],
    });
  });

  test('stays quick on a long line that is nearly an address', () => {
    const started = performance.now();
    parseSiteText(`${'a.'.repeat(10_000)}@`);
    parseSiteText(`a@${'a.'.repeat(10_000)}`);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});
