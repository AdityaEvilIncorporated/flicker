import { expect, it } from 'vitest';
import { capOf, isLetter } from './key-names';
import { answersTo, keyName } from './keys';

const press = (key: string, held: Partial<Record<'ctrl' | 'meta' | 'alt' | 'shift', true>> = {}) =>
  keyName({
    key,
    ctrlKey: held.ctrl === true,
    metaKey: held.meta === true,
    altKey: held.alt === true,
    shiftKey: held.shift === true,
  });

it('reads Ctrl or Cmd with Enter as the next step', () => {
  expect(press('Enter', { ctrl: true })).toBe('Control+Enter');
  expect(press('Enter', { meta: true })).toBe('Control+Enter');
});

it('leaves the keys of the browser alone', () => {
  expect(press('p', { ctrl: true })).toBeUndefined();
  expect(press('1', { meta: true })).toBeUndefined();
  expect(press('n', { alt: true })).toBeUndefined();
  for (const key of ['Tab', 'F5', 'ArrowDown', ' ', 'Shift']) expect(press(key)).toBeUndefined();
});

it('takes a letter with Caps Lock, and not with Shift', () => {
  expect(press('N')).toBe('n');
  expect(press('N', { shift: true })).toBeUndefined();
});

it('takes plus with or without Shift', () => {
  expect(press('+', { shift: true })).toBe('Plus');
  expect(press('=')).toBe('Plus');
});

it('finds a key among several, and not inside another', () => {
  expect(answersTo('Enter Control+Enter', 'Control+Enter')).toBe(true);
  expect(answersTo('Control+Enter', 'Enter')).toBe(false);
  expect(answersTo(null, 'n')).toBe(false);
});

it('knows what also writes something', () => {
  expect(['n', '1', '/', 'Plus', 'Backspace'].every(isLetter)).toBe(true);
  expect(['Enter', 'Control+Enter', 'Escape'].some(isLetter)).toBe(false);
});

it('shows the key as it is printed', () => {
  expect(['b', 'Control+Enter', 'Enter Control+Enter', 'Escape'].map(capOf)).toEqual([
    'B',
    'Ctrl ↵',
    '↵',
    'Esc',
  ]);
});
