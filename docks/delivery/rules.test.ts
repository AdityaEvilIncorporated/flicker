import { expect, test } from 'vitest';
import { cleanNumber, compare, isOpen, mayFollow, toCollect, type Logged } from './rules';

const logged = (number: string, totalPaise: number, more: Partial<Logged> = {}): Logged => ({
  ...{ id: number, number, totalPaise, day: '2026-12-28', stage: 'delivered', ...more },
});
const paid = (number: string, valuePaise: number, paidPaise: number | null = null) => ({
  ...{ number, valuePaise, paidPaise },
});
const DAYS = { fromDay: '2026-12-28', toDay: '2026-12-29' };

test('a payout beside the log shows what is missing, extra and different', () => {
  const result = compare(
    [
      logged('A1', 10_000),
      logged('A2', 20_000),
      logged('A3', 30_000),
      logged('A4', 40_000, { stage: 'cancelled' }),
      logged('A5', 50_000, { stage: 'cancelled' }),
      // Paid on these days although we had it the day before.
      logged('A6', 60_000, { day: '2026-12-27' }),
    ],
    [paid('A1', 10_000), paid('A2', 19_000), paid('A5', 5_000), paid('A6', 60_000), paid('Z9', 1)],
    DAYS,
  );
  expect(result.missing.map((one) => one.number)).toEqual(['A3']);
  expect(result.extra.map((one) => one.number)).toEqual(['Z9']);
  expect(result.different.map((one) => [one.logged.number, one.expectedPaise])).toEqual([
    ['A2', 20_000],
    ['A5', 0],
  ]);
  expect(result).toMatchObject({ same: 2, loggedPaise: 60_000, valuePaise: 94_001 });
  expect(result.paidPaise).toBeNull();
  expect(compare([], [paid('A', 5, 4), paid('B', 5, 3)], DAYS).paidPaise).toBe(7);
});

test('one order number is one text', () => {
  expect(cleanNumber(' # 12ab 7 ')).toBe('12AB7');
  expect(cleanNumber('#')).toBe('');
});

test('only the next steps are allowed, and nothing follows a cancelled one', () => {
  expect(mayFollow('new', 'packed')).toBe(true);
  expect(mayFollow('new', 'sent')).toBe(false);
  expect(mayFollow('packed', 'delivered')).toBe(false);
  expect(mayFollow('sent', 'cancelled')).toBe(false);
  expect(mayFollow('came_back', 'sent')).toBe(true);
  expect(mayFollow('cancelled', 'reopened')).toBe(false);
});

test('nobody waits for an app’s rider', () => {
  expect(isOpen({ stage: 'sent', riderStaffId: 'ravi' })).toBe(true);
  expect(isOpen({ stage: 'sent', riderStaffId: null })).toBe(false);
  expect(isOpen({ stage: 'packed', riderStaffId: null })).toBe(true);
});

test('an order that was paid has nothing to collect', () => {
  const none = { billPaise: null, billedLinesPaise: null };
  const one = { totalPaise: 500, ...none, collectPaise: null, orderPaid: false };
  expect(toCollect(one)).toBe(500);
  const billed = { ...one, billPaise: 525, billedLinesPaise: 500 };
  expect(toCollect(billed)).toBe(525);
  expect(toCollect({ ...billed, collectPaise: 530 })).toBe(530);
  // Dishes that came after the bill, and one that was cancelled after it.
  expect(toCollect({ ...billed, totalPaise: 700 })).toBe(725);
  expect(toCollect({ ...billed, totalPaise: 400 })).toBe(525);
  expect(toCollect({ ...one, collectPaise: 0 })).toBe(0);
  expect(toCollect({ ...one, collectPaise: 525, orderPaid: true })).toBe(0);
});
