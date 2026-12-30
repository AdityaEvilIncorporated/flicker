import type { DeviceRecord, OpenRecord } from '@flicker/dock-sdk/ui';
import { expect, test } from 'vitest';
import { offlineFree, offlineMerge, offlineMove, offlineSeat } from '../../offline-bodies';
import { kinds } from '../records';
import type { Floor, Sitting, Table } from './model';
import { withDevice } from './unsent';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ref = (n: number) => ({ tableId: id(n), name: `T${n}` });
const table = (n: number, changes: Partial<Table> = {}): Table => ({
  id: id(n),
  name: `T${n}`,
  sectionId: null,
  sectionName: null,
  seats: 4,
  shape: 'square',
  plan: null,
  version: 1,
  state: 'free',
  needsMe: false,
  sittingId: null,
  ...changes,
});
const party = (n: number, at: number[], changes: Partial<Sitting> = {}): Sitting => ({
  sittingId: id(n),
  tables: at.map(ref),
  mergedSittingIds: [],
  startedAt: '2026-12-28T06:00:00.000Z',
  handlerStaffId: null,
  handlerName: null,
  guests: 2,
  bill: 'none',
  issues: [],
  state: 'seated',
  needsMe: false,
  owedPaise: null,
  waitingOrders: 0,
  readyOrders: 0,
  notServed: 0,
  calls: [],
  ...changes,
});
/** Five tables, with these parties. */
const floor = (...sittings: Sitting[]): Floor => ({
  sections: [],
  tables: [1, 2, 3, 4, 5].map((n) => {
    const there = sittings.find((s) => s.tables.some((t) => t.tableId === id(n)));
    return there ? table(n, { sittingId: there.sittingId, state: there.state }) : table(n);
  }),
  sittings,
  unknown: [],
});

let made = 0;
const record = (
  what: string,
  body: unknown,
  { as, ...changes }: Partial<DeviceRecord> & { as?: number } = {},
): DeviceRecord => ({
  id: id(as ?? 500 + (made += 1)),
  kind: `tables.sitting.${what}`,
  body,
  madeAt: '2026-12-28T07:00:00.000Z',
  staffId: id(900),
  state: 'waiting',
  ...changes,
});
const seat = (as: number, at: number, changes: Partial<DeviceRecord> = {}) =>
  record('seat', offlineSeat.parse({ table: ref(at), guests: 3 }), { as, ...changes });
const move = (n: number, from: number[], to: number[]) =>
  record(
    'move',
    offlineMove.parse({
      sittingId: id(n),
      sittings: [id(n)],
      from: from.map(ref),
      to: to.map(ref),
    }),
  );
const merge = (n: number, at: number, into: number, intoAt: number) =>
  record(
    'merge',
    offlineMerge.parse({
      sittingId: id(n),
      into: id(into),
      tables: [ref(at)],
      intoTables: [ref(intoAt)],
    }),
  );
const free = (
  n: number,
  at: number[],
  changes: Partial<DeviceRecord> = {},
  joined: number[] = [],
) =>
  record(
    'free',
    offlineFree.parse({
      sittingId: id(n),
      sittings: [n, ...joined].map(id),
      tables: at.map(ref),
      unservedOk: false,
      paid: false,
    }),
    changes,
  );
const show = (from: Floor, records: DeviceRecord[], open: OpenRecord[] = []) =>
  withDevice(from, { loadedAt: 1_000, records, open });
/** Which party each table has, and whether that is only here. */
const at = (shown: Floor) =>
  shown.tables.map((t) => [
    t.sittingId === null ? 0 : Number(t.sittingId.slice(-12)),
    t.unsent ?? false,
  ]);
const NONE = [0, false];

test('seat, move, join and free, one after the other, before any of it is sent', () => {
  const start = floor(party(20, [2], { owedPaise: 500, state: 'ready' }));
  const steps = [seat(10, 1), move(10, [1], [3]), merge(10, 3, 20, 2), free(20, [2, 3], {}, [10])];
  const upTo = (n: number) => show(start, steps.slice(0, n));
  expect(at(upTo(1))).toEqual([[10, true], [20, false], NONE, NONE, NONE]);
  expect(upTo(1).sittings[1]).toMatchObject({ guests: 3, startedAt: steps[0]?.madeAt });
  expect(at(upTo(2))).toEqual([[0, true], [20, false], [10, true], NONE, NONE]);
  const joined = upTo(3);
  expect(at(joined)).toEqual([[0, true], [20, true], [20, true], NONE, NONE]);
  expect(joined.sittings).toMatchObject([
    { guests: 5, owedPaise: 500, state: 'ready', mergedSittingIds: [id(10)], unsent: true },
  ]);
  expect(at(upTo(4))).toEqual([[0, true], [0, true], [0, true], NONE, NONE]);
  // The server's own answer is never changed.
  expect(at(start)).toEqual([NONE, [20, false], NONE, NONE, NONE]);
  expect(show(start, [])).toBe(start);
});

test('what the server took counts until an answer that has it, and what it holds does not', () => {
  const saved = { state: 'sent', outcome: { status: 'saved' } } as const;
  expect(at(show(floor(), [seat(10, 1, { ...saved, sentAt: 1_000 })]))[0]).toEqual([10, false]);
  expect(at(show(floor(), [seat(10, 1, { ...saved, sentAt: 999 })]))[0]).toEqual(NONE);

  const start = floor(party(10, [1]));
  const body = free(10, [1]).body;
  const held = free(10, [1], {
    state: 'sent',
    sentAt: 2_000,
    outcome: { status: 'held', reason: 'unpaid' },
  });
  const open: OpenRecord = {
    id: held.id,
    kind: held.kind,
    status: 'held',
    reason: 'unpaid',
    staffId: null,
    madeAt: held.madeAt,
    body,
  };
  const shown = show(start, [held], [open]);
  expect(at(shown)[0]).toEqual([10, false]);
  expect(shown.sittings[0]?.notes).toEqual([
    'Freeing the table was not saved: Something is not paid. Mark it paid first, or close the table from the floor.',
  ]);
  // The server does not show its content to everyone: this device has its own copy.
  expect(show(start, [held], [{ ...open, body: undefined }]).sittings[0]?.notes).toHaveLength(1);
});

test('others were seated there meanwhile: one party, and it says so', () => {
  const there = floor(party(20, [1]));
  const waiting = show(there, [seat(10, 1)]);
  expect(at(waiting)[0]).toEqual([20, true]);
  expect(waiting.sittings).toHaveLength(1);
  expect(waiting.sittings[0]?.notes?.[0]).toContain('Someone else seated this table too');
  // Once it is sent, the server's floor names the one that joined.
  const after = floor(party(20, [1], { mergedSittingIds: [id(10)] }));
  const taken = { state: 'sent', sentAt: 5, outcome: { status: 'review' } } as const;
  const { kind, body, madeAt } = seat(10, 1);
  const review = { id: id(10), kind, body, madeAt, staffId: null } as const;
  const shown = show(
    after,
    [seat(10, 1, taken)],
    [{ ...review, status: 'review', reason: 'table_taken' }],
  );
  expect(shown.sittings).toHaveLength(1);
  expect(shown.sittings[0]?.notes).toHaveLength(1);
});

test('a change that no longer fits changes nothing and says so', () => {
  const start = floor(party(10, [1]), party(20, [2]));
  for (const change of [move(10, [1], [2]), move(10, [3], [4]), free(10, [3])]) {
    const shown = show(start, [change]);
    expect(at(shown).map(([n]) => n)).toEqual([10, 20, 0, 0, 0]);
    expect(shown.sittings[0]?.notes?.[0]).toContain('no longer fits');
  }
  // Others were seated there since, and are one party with them on the server.
  const joined = floor(party(10, [1], { mergedSittingIds: [id(30)] }));
  for (const change of [move(10, [1], [2]), free(10, [1])]) {
    const shown = show(joined, [change]);
    expect(at(shown)[0]).toEqual([10, true]);
    expect(shown.sittings[0]?.notes?.[0]).toContain('no longer fits');
  }
  // Already so: somebody else did the same.
  expect(show(start, [move(10, [3], [1])]).sittings[0]?.notes).toBeUndefined();
});

test('a record of another app version, or refused, breaks nothing', () => {
  const start = floor(party(10, [1]));
  const odd = [null, {}, { sittingId: id(10) }, { table: 'T1' }, { sittingId: id(10), tables: [] }];
  for (const body of odd) {
    for (const what of ['seat', 'move', 'merge', 'free', 'later']) {
      expect(at(show(start, [record(what, body)]))[0]).toEqual([10, false]);
    }
  }
  const refused = show(start, [free(10, [1], { state: 'stuck' })]);
  expect(refused.sittings[0]?.notes).toEqual([
    'Freeing the table was not saved: the server refused it.',
  ]);
  expect(show(start, [free(10, [1], { state: 'seen' })])).toBe(start);
});

test('each record says what it is to whoever takes it in', () => {
  const titles = [seat(10, 1), move(10, [1], [2, 3]), merge(10, 1, 20, 2), free(10, [1])].map(
    ({ kind, body }) => {
      const known = kinds.find((k) => k.kind === kind);
      return known?.view(known.body.parse(body)).title;
    },
  );
  expect(titles).toEqual([
    '3 guests at T1',
    'Moved from T1 to T2 + T3',
    'T1 joined T2',
    'Freed T1',
  ]);
});
