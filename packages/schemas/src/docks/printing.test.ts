import { expect, test } from 'vitest';
import { printingCalls } from './printing';
import { fakePrinting } from './testing';

const uuid = () => crypto.randomUUID();
const print = (more: object = {}) => ({
  changeId: uuid(),
  thingId: uuid(),
  partId: null,
  outletId: null,
  customerId: null,
  practice: false,
  asked: false,
  copy: false,
  madeOffline: false,
  content: {
    kind: 'kitchen' as const,
    mark: 'new' as const,
    number: 1,
    place: { kind: 'table' as const, name: 'T1' },
    station: null,
    sentAt: '2026-12-30T10:00:00.000Z',
    staffName: null,
    lines: [
      {
        name: 'Dosa',
        variantName: null,
        choices: [],
        amount: { unit: 'piece' as const, count: 1 },
        note: null,
      },
    ],
    note: null,
    reason: null,
  },
  ...more,
});

test('a diner cannot ask for paper, and no caller names a restaurant', () => {
  expect(printingCalls.print.callers).toEqual(['staff', 'event']);
  expect(printingCalls.print.input.safeParse(print()).success).toBe(true);
  expect(printingCalls.print.input.safeParse(print({ tenantId: uuid() })).success).toBe(false);
});

test('only what is not wanted has no job', () => {
  const answers = (value: object) =>
    printingCalls.print.answer.safeParse({ ok: true, value }).success;
  expect(answers({ state: 'not_wanted', jobId: null })).toBe(true);
  expect(answers({ state: 'waiting', jobId: uuid() })).toBe(true);
  expect(answers({ state: 'waiting', jobId: null })).toBe(false);
  expect(answers({ state: 'not_wanted', jobId: uuid() })).toBe(false);
});

test('the pretend one keeps one job for each thing', async () => {
  const printing = fakePrinting();
  const slip = print();
  const first = await printing.calls.print(slip);
  expect(await printing.calls.print({ ...slip, changeId: uuid() })).toEqual(first);
  const copy = await printing.calls.print({ ...slip, changeId: uuid(), copy: true });
  expect(copy).not.toEqual(first);
  printing.setWish('never');
  expect(await printing.calls.print(print())).toMatchObject({ value: { state: 'not_wanted' } });
  printing.refuseNext('not_available');
  expect(await printing.calls.print(print())).toMatchObject({ ok: false });
});
