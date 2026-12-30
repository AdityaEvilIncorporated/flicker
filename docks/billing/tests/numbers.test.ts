import { randomUUID } from 'node:crypto';
import { withClient } from '@flicker/db/testing';
import { describe, expect, test, vi } from 'vitest';
import { formatNumber, lastSequence } from '../calc';
import { billingWorld, offlineBill } from './world';

vi.setConfig({ testTimeout: 30_000 });
const world = billingWorld();

const CODED = /^A[0-9A-HJKMNP-TV-Z]{3}$/;

describe('numbers', () => {
  test('are at most 16 characters, for every kind of series up to its last bill', () => {
    for (const series of ['A', 'AB', 'ABC', 'A7KQ', 'AB7KQ', 'ABC7KQ']) {
      const last = lastSequence(series);
      expect(formatNumber(series, '2627', 1).length).toBeLessThanOrEqual(16);
      expect(formatNumber(series, '2627', last).length).toBeLessThanOrEqual(16);
      expect(() => formatNumber(series, '2627', last + 1)).toThrow(RangeError);
    }
    expect(formatNumber('A', '2627', 1)).toBe('A/2627/000001');
    expect(formatNumber('ABC7KQ', '2627', 1)).toBe('ABC7KQ/2627/0001');
  });

  test('each device has its own, and they begin again in April', async () => {
    const shop = await world.restaurant();
    const [one, two] = [await shop.till(), await shop.till()];
    const made = [await one.issue(), await two.issue(), await one.issue(), await two.issue()];
    expect(made.map((b) => b.number)).toEqual([
      'A/2627/000001',
      'B/2627/000001',
      'A/2627/000002',
      'B/2627/000002',
    ]);
    // 31 March, 23:59 in India, and two minutes later.
    world.clock.now = new Date('2027-03-31T18:29:00Z');
    const input = await one.input();
    world.clock.now = new Date('2027-03-31T18:31:00Z');
    expect(await one.refused('/bills', input)).toEqual({
      reason: 'wrong_year',
      financialYear: '2728',
    });
    expect((await one.issue()).number).toBe('A/2728/000001');
  });

  test('a number is never used twice, and never one of another device', async () => {
    const shop = await world.restaurant();
    const [one, two] = [await shop.till(), await shop.till()];
    const bill = await one.issue();
    await two.numbers();
    const number = { series: 'A', financialYear: '2627', sequence: 1 };
    expect(await one.refused('/bills', await one.input({ number }))).toEqual({
      reason: 'number_taken',
      last: 1,
    });
    const theirs = await two.input({ number: { ...number, sequence: 9 } });
    expect(await two.refused('/bills', theirs)).toEqual({ reason: 'wrong_series' });
    // Two tabs of one device count on from the same number at once.
    const inputs = await Promise.all(
      [1, 2].map(() => one.input({ number: { ...number, sequence: 2 } })),
    );
    const answers = await Promise.all(inputs.map((i) => one.call('POST', '/bills', i)));
    expect(answers.map((a) => a.status).sort()).toEqual([200, 409]);
    // A voided bill keeps its number.
    await shop.bills.change(bill, '/void', { reason: 'Wrong' });
    expect((await one.input()).number).toMatchObject({ sequence: 3 });
  });

  test('the device goes on from its own last number, or from the server if that is higher', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    await till.issue();
    const known = (last: number, financialYear = '2627') => ({ series: 'A', financialYear, last });
    expect(await till.numbers(known(7))).toMatchObject({ series: 'A', last: 7 });
    expect(await till.numbers(known(0))).toMatchObject({ series: 'A', last: 1 });
    expect(await till.numbers(known(7, '2526'))).toMatchObject({ last: 1, financialYear: '2627' });
  });

  test('a browser that forgot its numbers gets a new series, once however often it asks', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    await till.issue();
    const id = randomUUID();
    const fresh = await till.numbers(null, id);
    expect(fresh.series).toMatch(CODED);
    expect(fresh.last).toBe(0);
    expect((await till.numbers(null, id)).series).toBe(fresh.series);
    // It forgot again in the same hour.
    const later = await till.numbers();
    expect(later.series).toMatch(CODED);
    expect(later.series).not.toBe(fresh.series);
    const bill = await till.issue({ number: { ...pick(later), sequence: 1 } });
    expect(bill.number).toBe(`${later.series}/2627/000001`);
  });

  test('a clock that ran ahead into the next year does not bring numbers of this year back', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const { series } = await till.numbers();
    // Its bills of this year have not arrived, and it remembers only the later year.
    const id = randomUUID();
    const ahead = { series, financialYear: '2728', last: 3 };
    const next = await till.numbers(ahead, id);
    expect(next).toMatchObject({ financialYear: '2627', last: 0 });
    expect(next.series).toMatch(CODED);
    expect((await till.numbers(ahead, id)).series).toBe(next.series);
  });

  test('a full series is followed by a new one', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const { series } = await till.numbers();
    const last = lastSequence(series);
    await till.issue({ number: { series, financialYear: '2627', sequence: last } });
    const next = await till.numbers({ series, financialYear: '2627', last });
    expect(next.series).toMatch(CODED);
  });

  test('two restaurants have the same numbers and never meet', async () => {
    const [mine, theirs] = [await world.restaurant(), await world.restaurant()];
    expect((await (await mine.till()).issue()).number).toBe('A/2627/000001');
    expect((await (await theirs.till()).issue()).number).toBe('A/2627/000001');
  });
});

// Last: it marks the database as put back from a backup, for good.
describe('after the database was put back from a backup', () => {
  test('no number that is on paper already is given out again', async () => {
    const shop = await world.restaurant();
    const [kept, emptied] = [await shop.till(), await shop.till()];
    const before = await kept.numbers();
    await emptied.numbers();
    // The bills after the backup, and the devices' series, are gone from the server.
    const lost = await withClient(world.cluster.url('postgres', 'data'), async (c) => {
      await c.query('SET session_replication_role = replica');
      const { rowCount } = await c.query('DELETE FROM dk_billing_series WHERE tenant_id = $1', [
        shop.tenantId,
      ]);
      await c.query(
        `CREATE OR REPLACE FUNCTION app.first_database() RETURNS text LANGUAGE sql IMMUTABLE
         RETURN 'another'::text`,
      );
      return rowCount;
    });
    expect(lost).toBe(2);

    // A device that remembers goes on, although the server knows none of its bills.
    const known = { series: before.series, financialYear: '2627', last: 41 };
    expect(await kept.numbers(known)).toMatchObject({ series: 'A', last: 41 });
    const bill = await kept.issue({ number: { ...pick(before), sequence: 42 } });
    expect(bill.number).toBe('A/2627/000042');
    // One that does not remember never begins with its plain letters again.
    expect((await emptied.numbers()).series).toMatch(/^B[0-9A-Z]{3}$/);
    // Nor does a device that is new: its letters may have been those of one the server forgot.
    expect((await (await shop.till()).numbers()).series).toMatch(/^C[0-9A-Z]{3}$/);
  });

  test('a manager can accept details and rules that the server lost', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const manager = await shop.till('manager');
    world.clock.now = new Date();
    const numbers = { ...(await till.numbers()), series: 'A' };
    const lost = {
      ...numbers,
      business: { ...numbers.business, id: randomUUID() },
      rules: { ...numbers.rules, id: randomUUID() },
    };
    const id = randomUUID();
    const send = await shop.offline(till);
    expect(await send('bill.issue', offlineBill(lost), { id })).toBe('held: details_unknown');
    expect(await shop.decide(manager, id)).toBe('review: old_tax_rules');
    expect((await till.read(id)).number).toMatch(/^A\/\d{4}\/000001$/);
    // They are kept for that bill only: new bills go by what the owner set.
    const { rules, business } = await till.numbers();
    expect({ rules, business }).toEqual({ rules: numbers.rules, business: numbers.business });
  });

  test('bills made without internet before it arrive with the number on the paper', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    world.clock.now = new Date();
    const numbers = await till.numbers();
    const send = await shop.offline(till);
    // Its own letters, a series that the server has forgotten.
    const body = offlineBill({ ...numbers, series: 'A' }, { sequence: 17 });
    const id = randomUUID();
    expect(await send('bill.issue', body, { id })).toBe('saved');
    expect((await till.read(id)).number).toMatch(/^A\/\d{4}\/000017$/);
  });
});

const pick = ({ series, financialYear }: { series: string; financialYear: string }) => ({
  series,
  financialYear,
});
