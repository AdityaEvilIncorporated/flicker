import { expect, test } from 'vitest';
import { addNotes, differenceText, KIND, readRupees, shownHere } from './model';

test('a drawer adds up from its notes and coins', () => {
  expect(addNotes({ 500: '3', 20: '4', coins: '17.50' })).toBe(159_750);
  expect(addNotes({})).toBe(0);
  expect(addNotes({ 500: '-1' })).toBeUndefined();
  expect(addNotes({ coins: 'some' })).toBeUndefined();
  expect([readRupees('1,250.5'), readRupees('0'), readRupees('')]).toEqual([125_050, 0, undefined]);
});

test('a difference is said in words', () => {
  expect([-10_000, 5_050, 0, null].map(differenceText)).toEqual([
    ...['Short by ₹100', 'Over by ₹50.50', 'Nothing missing', 'Not compared'],
  ]);
});

test('what this device saved is laid over what the server knows, once', () => {
  const record = (id: string, kind: string, body: object) => ({
    ...{ id, kind, body, staffId: 'me', madeAt: '2026-12-28T06:30:00Z' },
  });
  const open = record('s1', KIND.open, { openingPaise: 1_000 });
  const move = record('m1', KIND.move, {
    ...{ shiftId: 's1', kind: 'paid', amountPaise: 200, reason: 'Ice' },
  });
  const close = record('c1', KIND.close, { shiftId: 's1', countedPaise: 800, salesPaise: null });
  const nothing = { shift: null, last: null };
  const { shift } = shownHere(nothing, [open, move]);
  expect(shift).toMatchObject({ id: 's1', unsent: true, moves: [{ id: 'm1', unsent: true }] });
  expect(shownHere({ shift, last: null }, [open, move]).shift?.moves).toHaveLength(1);
  expect(shownHere(nothing, [open, move, close])).toMatchObject({
    shift: null,
    closedHere: { paise: 800 },
  });
  // A record about another shift changes nothing.
  expect(shownHere({ shift: null, last: null }, [move])).toEqual({ shift: null, closedHere: null });
});
