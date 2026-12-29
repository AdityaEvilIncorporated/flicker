import { describe, expect, test } from 'vitest';
import { canCheckIn, clock, dayOf, heldTables, suggestTables } from './model';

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

test('a table booked for soon is not offered to anyone else', () => {
  const now = Date.parse('2027-01-02T19:00:00+05:30');
  const booking = (time: string, table: string, outcome: 'cancelled' | null = null) => ({
    bookedFor: `2027-01-02T${time}:00+05:30`,
    tableIds: [table],
    outcome,
  });
  const held = heldTables(
    [
      booking('19:10', 'T1'),
      booking('18:30', 'T2'),
      booking('22:00', 'T3'),
      booking('19:05', 'T4', 'cancelled'),
    ],
    now,
  );
  expect([...held].sort()).toEqual(['T1', 'T2']);
  const found = suggestTables([party('a', 2)], [table('T1', 2), table('T3', 4)], held);
  expect(found.get('a')?.name).toBe('T3');
});

test('a late booking can still be checked in after midnight, tomorrow lunch cannot yet', () => {
  const now = Date.parse('2027-01-03T00:10:00+05:30');
  expect(canCheckIn('2027-01-02T23:45:00+05:30', now)).toBe(true);
  expect(canCheckIn('2027-01-03T21:00:00+05:30', now)).toBe(true);
  expect(canCheckIn('2027-01-04T13:00:00+05:30', now)).toBe(false);
  expect(canCheckIn('2027-01-01T20:00:00+05:30', now)).toBe(false);
});

test('a booked party that waits is told when its own tables are free, and nobody else is', () => {
  const kept = { guestId: 'kavita', guests: 6, tableIds: ['T1', 'T2'] };
  const held = new Set(['T1', 'T2']);
  const line = [party('walkin', 2), kept];
  const all = suggestTables(line, [table('T1', 2), table('T2', 4)], held);
  expect([...all]).toEqual([['kavita', { ids: ['T1', 'T2'], name: 'T1 + T2' }]]);
  // One of hers is still taken: the other stays kept.
  const half = suggestTables(line, [table('T1', 2), table('T2', 4, 'seated')], held);
  expect([...half]).toEqual([]);
});
