import { describe, expect, test } from 'vitest';
import { clock, dayOf, suggestTables } from './model';

const table = (name: string, seats: number, state: 'free' | 'seated' = 'free') => ({
  id: name,
  name,
  seats,
  state,
});
const party = (guestId: string, guests: number) => ({ guestId, guests });

describe('who could sit where', () => {
  test('goes down the line, smallest table that holds them, one party a table', () => {
    const found = suggestTables(
      [party('a', 2), party('b', 2), party('c', 9), party('d', 2)],
      [table('T1', 6), table('T2', 2), table('T3', 4, 'seated')],
    );
    expect([...found].map(([id, t]) => [id, t.name])).toEqual([
      ['a', 'T2'],
      ['b', 'T1'],
    ]);
  });
});

test('times and days are India time', () => {
  expect(clock('2027-01-02T19:00:00Z')).toBe('00:30');
  expect(dayOf(Date.parse('2027-01-02T19:00:00Z'))).toBe('2027-01-03');
});
