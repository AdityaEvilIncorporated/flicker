import { describe, expect, test } from 'vitest';
import {
  messageOf,
  paidOf,
  stateOf,
  taxClassesOn,
  totalsOf,
  type Moved,
  type QuoteLine,
} from './rules';

const line = (more: Partial<QuoteLine>): QuoteLine => ({
  ...{ name: 'Veg thali', note: null, count: null, unitPaise: null },
  ...more,
});

describe('what a quote comes to', () => {
  test('a price for each guest, things by number, and what is included', () => {
    const lines = [
      line({ unitPaise: 45_000 }),
      line({ name: 'Live counter', count: 2, unitPaise: 350_000 }),
      line({ name: 'Gulab jamun' }),
    ];
    expect(totalsOf(lines, 80, 'gst_5')).toEqual({
      ...{ subtotalPaise: 4_300_000, taxablePaise: 4_300_000 },
      ...{ cgstPaise: 107_500, sgstPaise: 107_500, roundOffPaise: 0, totalPaise: 4_515_000 },
    });
  });

  test('tax inside the price, no tax, and the nearest rupee', () => {
    const lines = [line({ unitPaise: 10_033 })];
    expect(totalsOf(lines, 1, 'gst_5_incl')).toEqual({
      ...{ subtotalPaise: 10_033, taxablePaise: 9_555, cgstPaise: 239, sgstPaise: 239 },
      ...{ roundOffPaise: -33, totalPaise: 10_000 },
    });
    expect(totalsOf(lines, 3, 'exempt')).toMatchObject({
      ...{ cgstPaise: 0, sgstPaise: 0, roundOffPaise: 1, totalPaise: 30_100 },
    });
  });

  test('never a state tax, and nothing beyond what can be worked out exactly', () => {
    expect(() => totalsOf([line({ unitPaise: 1 })], 1, 'vat_2000')).toThrow(RangeError);
    expect(totalsOf([line({ unitPaise: 1_000_000_000 })], 101, 'gst_18')).toBeUndefined();
  });

  test('only the rates of the day can be chosen', () => {
    expect(taxClassesOn('2027-01-01')).toEqual([
      ...['exempt', 'gst_5', 'gst_5_incl', 'gst_18', 'gst_18_incl'],
    ]);
  });
});

test('how an event stands', () => {
  const sent = { day: '2027-01-20', validUntil: '2027-01-10', isAgreed: false, askedChange: false };
  const today = '2027-01-10';
  const event = { isCancelled: false, sent, today };
  expect(stateOf({ ...event, sent: undefined })).toBe('draft');
  expect(stateOf(event)).toBe('waiting');
  expect(stateOf({ ...event, today: '2027-01-11' })).toBe('expired');
  expect(stateOf({ ...event, sent: { ...sent, askedChange: true } })).toBe('asked');
  const agreed = { ...sent, isAgreed: true, askedChange: true };
  expect(stateOf({ ...event, sent: agreed, today: '2027-01-20' })).toBe('agreed');
  expect(stateOf({ ...event, sent: agreed, today: '2027-01-21' })).toBe('over');
  expect(stateOf({ ...event, sent: agreed, isCancelled: true })).toBe('cancelled');
});

test('what was paid, without entries that were taken back', () => {
  const move = (
    id: string,
    kind: Moved['kind'],
    amountPaise: number,
    undoesId = null as null | string,
  ) => ({
    ...{ id, kind, amountPaise, undoesId },
  });
  const moves = [move('a', 'payment', 500), move('b', 'payment', 300), move('c', 'refund', 200)];
  expect(paidOf([])).toBe(0);
  expect(paidOf(moves)).toBe(600);
  expect(paidOf([...moves, move('d', 'undo', 300, 'b')])).toBe(300);
  expect(paidOf([...moves, move('d', 'undo', 200, 'c')])).toBe(800);
});

test('the message has the link and no price', () => {
  const about = { restaurant: 'Test Cafe', title: 'Office lunch', page: 'https://x.example/#/q' };
  expect(messageOf({ ...about, name: 'Meera' })).toBe(
    'Hello Meera, here is the quote for Office lunch from Test Cafe. You can agree or ask for a change here: https://x.example/#/q',
  );
  expect(messageOf({ ...about, name: null })).toMatch(/^Hello, here/);
});
