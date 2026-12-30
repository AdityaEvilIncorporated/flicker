import { randomUUID } from 'node:crypto';
import { describe, expect, test, vi } from 'vitest';
import { HOLD_MS } from '../api/jobs';
import { ask, bill, kitchen } from './samples';
import { printingWorld } from './world';

vi.setConfig({ testTimeout: 30_000 });
const world = printingWorld();
const id = () => randomUUID();

describe('a slip that was printed without internet', () => {
  test('arrives as printed, once, and does not come out again', async () => {
    const shop = await world.restaurant();
    const [till, other, printerId] = [
      await shop.till(),
      await shop.till(),
      await shop.owner.printer(),
    ];
    const send = await shop.offline(till);
    const slip = ask(kitchen(), { madeOffline: true });
    const [record, body] = [id(), { thingId: slip.thingId, printerId }];
    expect(await send(body, record)).toBe('saved');
    expect(await send(body, record)).toBe('saved');
    expect(await other.jobs()).toMatchObject([
      { id: record, state: 'printed', printedOffline: true, askedBy: { deviceId: till.deviceId } },
    ]);
    expect(await shop.rows('tries')).toMatchObject([{ printer_id: printerId, result: 'printed' }]);
    // The order arrives after it, and its dock asks for the slip.
    expect((await shop.byEvent(slip)).ok).toBe(true);
    expect((await other.sell({ ...slip, changeId: id(), asked: true })).value).toEqual({
      state: 'printed',
      jobId: record,
      losesText: false,
    });
    expect(await other.take(printerId)).toBeNull();
    expect(await shop.rows('jobs')).toHaveLength(1);
  });

  test('ends the job that was made when the order came first', async () => {
    const shop = await world.restaurant({ kitchen: 'ask' });
    const [till, printerId] = [await shop.till(), await shop.owner.printer()];
    const send = await shop.offline(till);
    for (const madeOffline of [true, false]) {
      const slip = ask(kitchen(), { madeOffline });
      const { value } = await till.sell(slip);
      expect(await send({ thingId: slip.thingId, printerId })).toBe('saved');
      expect((await till.job(value?.jobId ?? '')).state).toBe('printed');
    }
    expect(await till.jobs('open')).toEqual([]);
  });

  test('staff look when it came out in two places', async () => {
    const shop = await world.restaurant();
    const [till, other, printerId] = [
      await shop.till(),
      await shop.till(),
      await shop.owner.printer(),
    ];
    const send = await shop.offline(till);
    const slip = ask(kitchen());
    const { value } = await other.sell(slip);
    const takeId = id();
    await other.take(printerId, takeId);
    await other.report(value?.jobId ?? '', takeId);
    expect(await send({ thingId: slip.thingId, printerId })).toBe('review: printed_twice');
  });

  test('a device that lost the internet while printing says so later', async () => {
    const shop = await world.restaurant();
    const [till, other, printerId] = [
      await shop.till(),
      await shop.till(),
      await shop.owner.printer(),
    ];
    const send = await shop.offline(till);
    const slip = ask();
    const { value } = await till.sell(slip);
    const takeId = id();
    await till.take(printerId, takeId);
    world.later(HOLD_MS + 1);
    await shop.tick();
    const body = { thingId: slip.thingId, printerId, takeId };
    expect(await send(body, id(), 'printing.bill.printed')).toBe('saved');
    expect((await other.job(value?.jobId ?? '')).state).toBe('printed');
    expect(await other.take(printerId)).toBeNull();
    expect(await shop.rows('jobs')).toHaveLength(1);
  });

  test('a copy made there is one of its own, and it is kept who asked', async () => {
    const shop = await world.restaurant();
    const [till, printerId] = [await shop.till(), await shop.owner.printer()];
    const send = await shop.offline(till);
    const slip = ask(bill());
    await till.sell(slip);
    const body = { thingId: slip.thingId, printerId, copy: true };
    expect(await send(body, id(), 'printing.bill.printed')).toBe('saved');
    expect((await till.jobs()).map((j) => [j.copy, j.state]).sort()).toEqual([
      [false, 'waiting'],
      [true, 'printed'],
    ]);
    expect(await shop.activity('printing.copy_asked')).toMatchObject([
      { record_id: slip.thingId, staff_id: shop.people.waiter },
    ]);
  });

  test('is saved also when its printer is gone, and never holds what was on it', async () => {
    const shop = await world.restaurant({ kitchen: 'never' });
    const [till, printerId] = [await shop.till(), await shop.owner.printer()];
    const send = await shop.offline(till);
    await shop.owner.ok('POST', `/printers/${printerId}/archive`);
    expect(await send({ thingId: id(), printerId })).toBe('saved');
    expect(await shop.rows('jobs')).toMatchObject([{ content: null, state: 'printed' }]);
    expect(await send({ thingId: id(), content: kitchen() })).toMatch(/^held/);
    await shop.turn('printing', false);
    expect(await send({ thingId: id() })).toBe('held: dock_off');
  });

  test('read-only: what was asked for still prints, and nothing else', async () => {
    const shop = await world.restaurant();
    const [till, printerId] = [await shop.till(), await shop.owner.printer()];
    const send = await shop.offline(till);
    const slip = ask(kitchen());
    const jobId = (await till.sell(slip)).value?.jobId ?? '';
    await shop.readOnly();
    expect((await till.sell(ask(kitchen()))).ok).toBe(false);
    const takeId = id();
    expect((await till.take(printerId, takeId))?.job.id).toBe(jobId);
    expect((await till.report(jobId, takeId)).job.state).toBe('printed');
    expect((await till.call('POST', `/jobs/${jobId}/copy`, {})).status).toBe(403);
    // The paper is out already.
    expect(await send({ thingId: id(), printerId })).toBe('saved');
    expect(await shop.rows('jobs')).toHaveLength(2);
  });
});
