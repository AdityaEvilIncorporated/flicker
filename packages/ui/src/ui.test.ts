import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Chip, STATUSES, type Status } from './Chip';
import { Field } from './Field';
import { pinKey } from './pin';
import { qrPath } from './qr';
import { addToast, type Toast } from './toasts';

describe('PIN keys', () => {
  const type = (keys: string[]) => keys.reduce(pinKey, '');

  it('takes four digits and no more', () => {
    expect(type(['1', '2', '3', '4', '5'])).toBe('1234');
  });
  it('removes one, or clears all', () => {
    expect(type(['1', '2', 'Backspace'])).toBe('1');
    expect(type(['1', '2', 'Delete'])).toBe('');
  });
  it('ignores other keys', () => {
    expect(type(['a', ' ', 'Enter', '12', 'Tab', '7'])).toBe('7');
  });
});

describe('status chips', () => {
  it('always show an icon and a word', () => {
    for (const status of Object.keys(STATUSES) as Status[]) {
      const html = renderToStaticMarkup(h(Chip, { status }));
      expect(html).toContain('<svg');
      expect(html).toContain(STATUSES[status].word);
    }
  });
});

describe('field', () => {
  it('ties the label and the error to the input', () => {
    const html = renderToStaticMarkup(
      h(Field, { id: 'phone', label: 'Phone', error: 'Too short' }),
    );
    expect(html).toContain('for="phone"');
    expect(html).toContain('aria-invalid="true"');
    expect(html).toContain('aria-describedby="phone-error"');
  });
});

describe('QR code', () => {
  it('keeps a quiet zone around the code', () => {
    const { size, path } = qrPath('flicker');
    const points = [...path.matchAll(/M(\d+) (\d+)/g)].flatMap((m) => [Number(m[1]), Number(m[2])]);
    expect(Math.min(...points)).toBe(4);
    expect(Math.max(...points)).toBe(size - 5);
  });
});

describe('toasts', () => {
  it('never pushes out an unread failure', () => {
    const toast = (id: number, failed = false): Toast => ({ id, message: 'x', failed });
    const all = [toast(1, true), toast(2), toast(3), toast(4)].reduce(addToast, []);
    expect(all.map((t) => t.id)).toEqual([1, 3, 4]);
  });
});
