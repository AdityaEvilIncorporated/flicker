import { randomUUID } from 'node:crypto';
import { schemaDrift, withClient } from '@flicker/db/testing';
import { runDockMatrix } from '@flicker/dock-sdk/testing';
import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, test, vi } from 'vitest';
import { HOLD_MS, MOST_TRIES, OFFLINE_WAIT_MS, STALE_MS } from '../api/jobs';
import * as schema from '../db/schema';
import { slipLines } from '../slips';
import { ask, bill, kitchen } from './samples';
import { printingWorld } from './world';

vi.setConfig({ testTimeout: 30_000 });
const world = printingWorld();
const id = () => randomUUID();
const jobOf = (answer: { value?: { jobId: string | null } }): string => {
  const jobId = answer.value?.jobId;
  if (typeof jobId !== 'string') throw new Error(`No job: ${JSON.stringify(answer)}`);
  return jobId;
};
const deny = { code: '42501' };
/** Until so many connections stand before a lock that another one has. */
const waitingForLock = (count: number) =>
  vi.waitFor(
    async () => {
      const [row] = await world.superuser<{ n: number }>(
        `SELECT count(*)::int AS n FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'`,
      );
      expect(row?.n).toBe(count);
    },
    { timeout: 10_000, interval: 20 },
  );

describe('printers and choices', () => {
  test('a printer has a paper width, a way to reach it and a purpose', async () => {
    const shop = await world.restaurant();
    const printerId = await shop.owner.printer({ name: 'Counter', paperMm: 58, purpose: 'bills' });
    const body = { name: 'counter', paperMm: 80, reach: 'system', purpose: 'both' };
    expect(await shop.owner.refused('/printers', body)).toBe('name_taken');
    expect((await shop.owner.call('POST', '/printers', { ...body, paperMm: 76 })).status).toBe(400);
    // The Print Helper is not there yet.
    expect((await shop.owner.call('POST', '/printers', { ...body, reach: 'helper' })).status).toBe(
      400,
    );
    const { printers } = await shop.owner.ok('PATCH', `/printers/${printerId}`, { name: 'Front' });
    expect(printers).toEqual([
      {
        id: printerId,
        outletId: shop.outletId,
        name: 'Front',
        paperMm: 58,
        reach: 'usb',
        purpose: 'bills',
      },
    ]);
    // Sent again, it is there once.
    await shop.owner.ok('POST', '/printers', { ...body, name: 'Again' }, printerId);
    expect(await shop.rows('printers')).toHaveLength(1);
    const twice = id();
    const bar = { ...body, name: 'Bar' };
    await Promise.all([1, 2].map(() => shop.owner.ok('POST', '/printers', bar, twice)));
    await shop.owner.ok('POST', `/printers/${twice}/archive`);
    const waiter = await shop.till();
    expect((await waiter.call('POST', '/printers', body)).status).toBe(403);
    expect((await waiter.call('PUT', '/settings', {})).status).toBe(403);
    expect((await shop.owner.ok('POST', `/printers/${printerId}/archive`)).printers).toEqual([]);
  });

  test('there is room for 50 printers, and for 500 with the removed ones, also at one moment', async () => {
    const shop = await world.restaurant();
    const fill = (count: number, gone: boolean) =>
      world.superuser(
        `INSERT INTO dk_printing_printers
           (tenant_id, id, outlet_id, name, paper_mm, reach, purpose, archived_at)
         SELECT $1, gen_random_uuid(), $2, 'Old ' || $4::boolean::text || n, 80, 'usb', 'both',
                CASE WHEN $4::boolean THEN now() END
           FROM generate_series(1, $3::int) n`,
        [shop.tenantId, shop.outletId, count, gone],
      );
    /** Two at one moment, and the reasons of those that were refused. */
    const two = async () => {
      const answers = await Promise.all(
        ['One', 'Two'].map((name) =>
          shop.owner.call('POST', '/printers', {
            ...{ name: `${name} ${id()}`, paperMm: 80, reach: 'usb', purpose: 'both' },
          }),
        ),
      );
      return answers.map((a) => a.body.refusal?.reason ?? 'added').sort();
    };
    await fill(49, false);
    expect(await two()).toEqual(['added', 'too_many_printers']);
    await world.superuser(
      `UPDATE dk_printing_printers SET archived_at = now() WHERE tenant_id = $1`,
      [shop.tenantId],
    );
    await fill(449, true);
    expect(await two()).toEqual(['added', 'too_many_printers']);
    // Another restaurant has its own room.
    await (await world.restaurant()).owner.printer();
  });

  test('a locked device hears how many slips wait at its outlet, and nothing else', async () => {
    const [shop, other] = [await world.restaurant({ bills: 'always' }), await world.restaurant()];
    const till = await shop.till();
    const elsewhere = await other.till();
    const look = async (at: typeof till, path = 'waiting') => {
      const res = await at.send('GET', `/api/locked/device/printing/${path}`);
      return { status: res.status, body: (await res.json()) as object };
    };
    await till.sell();
    await till.sell(ask(bill()));
    expect((await till.send('POST', '/api/staff-session/lock', {})).status).toBe(200);
    expect((await till.call('GET', '/jobs')).status).toBe(401);
    expect(await look(till)).toEqual({ status: 200, body: { waiting: 2 } });
    expect(await look(elsewhere)).toEqual({ status: 200, body: { waiting: 0 } });
    for (const path of ['jobs', 'printers', 'settings']) {
      expect((await look(till, path)).status).toBe(404);
    }
    // An owner's own computer is no device of the restaurant.
    expect((await shop.owner.send('GET', '/api/locked/device/printing/waiting')).status).toBe(401);
    // Slips of another outlet are not counted here.
    const second = id();
    await world.superuser(`INSERT INTO outlets (tenant_id, id, name) VALUES ($1, $2, 'Second')`, [
      shop.tenantId,
      second,
    ]);
    await world.superuser(`UPDATE dk_printing_jobs SET outlet_id = $2 WHERE tenant_id = $1`, [
      shop.tenantId,
      second,
    ]);
    expect((await look(till)).body).toEqual({ waiting: 0 });
    await shop.turn('printing', false);
    expect((await look(till)).status).toBe(403);
  });

  test('bills are asked about and kitchen slips always print, until the restaurant says so', async () => {
    const shop = await world.restaurant();
    await world.superuser(`DELETE FROM dk_printing_settings WHERE tenant_id = $1`, [shop.tenantId]);
    const till = await shop.till();
    expect((await till.ok('GET', '/settings')).settings).toEqual({
      bills: 'ask',
      kitchen: 'always',
      footer: null,
      logoId: null,
    });
    expect((await till.sell()).value?.state).toBe('asking');
    expect((await till.sell(ask(kitchen()))).value?.state).toBe('waiting');
  });

  test('always, ask and never', async () => {
    const shop = await world.restaurant({ bills: 'ask', kitchen: 'never' });
    const [till, printerId] = [await shop.till(), await shop.owner.printer()];
    const jobId = jobOf(await till.sell());
    expect(await till.take(printerId)).toBeNull();
    await till.ok('POST', `/jobs/${jobId}/print`);
    expect((await till.take(printerId))?.job.id).toBe(jobId);

    const no = jobOf(await till.sell());
    expect((await till.ok('POST', `/jobs/${no}/skip`)).job.state).toBe('skipped');
    expect(await till.take(printerId)).toBeNull();

    // Never, unless a person presses Print.
    const slip = ask(kitchen());
    expect((await till.sell(slip)).value).toEqual({
      state: 'not_wanted',
      jobId: null,
      losesText: false,
    });
    const pressed = { ...slip, changeId: id(), asked: true };
    expect((await till.sell(pressed)).value?.state).toBe('waiting');
    // Pressed on something that was skipped, it prints after all.
    const bills = ask();
    const second = jobOf(await till.sell(bills));
    await till.ok('POST', `/jobs/${second}/skip`);
    const after = await till.sell({ ...bills, changeId: id(), asked: true });
    expect(after.value).toEqual({ state: 'waiting', jobId: second, losesText: false });
  });

  test('a logo and a footer go with a slip', async () => {
    const shop = await world.restaurant();
    const [till, printerId] = [await shop.till(), await shop.owner.printer({ paperMm: 58 })];
    await shop.choose({ footer: 'See you soon' });
    const pbm = Buffer.concat([Buffer.from('P4\n16 2\n'), Buffer.alloc(4, 0xff)]).toString(
      'base64',
    );
    const { settings } = await shop.owner.ok('PUT', '/logo', { pbm });
    // Changing something else leaves it.
    await shop.choose({ footer: 'See you soon' });
    await till.sell();
    const taken = await till.take(printerId);
    expect(taken).toMatchObject({
      logoId: settings.logoId,
      slip: { footer: 'See you soon', paper: 58 },
    });
    expect(slipLines(taken?.slip).at(-1)?.text.trim()).toBe('See you soon');
    expect(await till.ok('GET', '/logo')).toEqual({ pbm });
    const wrong = Buffer.from('<svg/>').toString('base64');
    expect((await shop.owner.call('PUT', '/logo', { pbm: wrong })).status).toBe(400);
    expect((await shop.owner.ok('PUT', '/logo', { pbm: null })).settings.logoId).toBeNull();
  });
});

describe('one job for each slip', () => {
  test('also when two devices ask at the same moment', async () => {
    const shop = await world.restaurant();
    const tills = [await shop.till(), await shop.till()];
    for (let round = 0; round < 5; round++) {
      const slip = ask();
      const answers = await Promise.all(
        [0, 1, 0, 1].map((i) => tills[i]?.sell({ ...slip, changeId: id() })),
      );
      expect(new Set(answers.map((a) => a?.value?.jobId)).size).toBe(1);
    }
    expect(await shop.rows('jobs')).toHaveLength(5);
  });

  test('the parts of a ticket are slips of their own', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const slip = ask(kitchen());
    const [a, b] = [id(), id()];
    const jobs = [];
    for (const partId of [a, b, a, null, null]) {
      jobs.push(jobOf(await till.sell({ ...slip, changeId: id(), partId })));
    }
    expect(jobs[2]).toBe(jobs[0]);
    expect(jobs[4]).toBe(jobs[3]);
    expect(new Set(jobs).size).toBe(3);
  });

  test('one device gets it, also when many ask at once', async () => {
    const shop = await world.restaurant();
    const printerId = await shop.owner.printer();
    const tills = [await shop.till(), await shop.till(), await shop.till()];
    for (let i = 0; i < 4; i++) await tills[0]?.sell();
    const taken = await Promise.all(
      Array.from({ length: 9 }, (_, i) => tills[i % 3]?.take(printerId)),
    );
    const got = taken.flatMap((x) => (x ? [x.job.id] : []));
    // One that looked while the others were choosing may have found none: it looks again.
    for (let more = await tills[0]?.take(printerId); more; more = await tills[0]?.take(printerId)) {
      got.push(more.job.id);
    }
    expect(got).toHaveLength(4);
    expect(new Set(got).size).toBe(4);
  });

  test('a device that asks again with the same id gets the same job', async () => {
    const shop = await world.restaurant();
    const [till, other, printerId] = [
      await shop.till(),
      await shop.till(),
      await shop.owner.printer(),
    ];
    await till.sell();
    await till.sell();
    const takeId = id();
    const both = await Promise.all([till.take(printerId, takeId), till.take(printerId, takeId)]);
    const again = await till.take(printerId, takeId);
    expect(again).not.toBeNull();
    for (const answer of both) if (answer) expect(answer.job.id).toBe(again?.job.id);
    expect(await shop.rows('tries')).toHaveLength(1);
    expect(await other.refused('/jobs/take', { takeId, printerId })).toBe('id_used');
  });

  test('a printer gets only what it is for, at its own outlet', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const forBills = await shop.owner.printer({ purpose: 'bills' });
    const forKitchen = await shop.owner.printer({ purpose: 'kitchen' });
    const slip = jobOf(await till.sell(ask(kitchen())));
    const paper = jobOf(await till.sell());
    expect((await till.take(forBills))?.job.id).toBe(paper);
    expect(await till.take(forBills)).toBeNull();
    expect((await till.take(forKitchen))?.job.id).toBe(slip);

    const there = await shop.second();
    const away = await there.manager.printer();
    // The list and the queue of an outlet hold its own only.
    expect(await till.refused('/jobs/take', { takeId: id(), printerId: away })).toBe(
      'printer_gone',
    );
    const slipThere = jobOf(await there.owner.sell(ask(kitchen())));
    expect(await till.take(forKitchen)).toBeNull();
    expect((await there.manager.take(away))?.job.id).toBe(slipThere);
    // An event from before outlets has none, so with two it must say which.
    expect(await shop.byEvent(ask(kitchen()))).toMatchObject({
      refusal: { reason: 'outlet_needed' },
    });
  });
});

describe('when printing goes wrong', () => {
  test('a device that disappears gives its job back', async () => {
    const shop = await world.restaurant();
    const [gone, other, printerId] = [
      await shop.till(),
      await shop.till(),
      await shop.owner.printer(),
    ];
    const jobId = jobOf(await gone.sell());
    const takeId = id();
    await gone.take(printerId, takeId);
    world.later(HOLD_MS - 1000);
    await shop.tick();
    expect((await other.job(jobId)).state).toBe('taken');
    world.later(2000);
    await shop.tick();
    expect(await other.job(jobId)).toMatchObject({
      state: 'waiting',
      error: 'device_gone',
      mayHavePrinted: true,
    });
    expect((await other.take(printerId))?.job.id).toBe(jobId);
    expect(await gone.refused(`/jobs/${jobId}/renew`, { takeId })).toBe('given_back');
    // It does not get in the way of whoever has the job now.
    await gone.report(jobId, takeId, 'no_paper');
    expect((await other.job(jobId)).state).toBe('taken');
  });

  test('also without the clockwork, and a print window that stays open can ask for time', async () => {
    const shop = await world.restaurant();
    const [till, other, printerId] = [
      await shop.till(),
      await shop.till(),
      await shop.owner.printer(),
    ];
    const jobId = jobOf(await till.sell());
    const takeId = id();
    await till.take(printerId, takeId);
    world.later(HOLD_MS - 1000);
    await till.ok('POST', `/jobs/${jobId}/renew`, { takeId });
    world.later(HOLD_MS - 1000);
    expect(await other.take(printerId)).toBeNull();
    world.later(2000);
    expect((await other.take(printerId))?.job.id).toBe(jobId);
  });

  test('a device that came back after its paper was out ends the job', async () => {
    const shop = await world.restaurant();
    const [till, other, printerId] = [
      await shop.till(),
      await shop.till(),
      await shop.owner.printer(),
    ];
    const jobId = jobOf(await till.sell());
    const [first, second] = [id(), id()];
    await till.take(printerId, first);
    world.later(HOLD_MS + 1);
    await shop.tick();
    expect((await till.report(jobId, first)).job.state).toBe('printed');
    expect(await other.take(printerId)).toBeNull();

    // Two slips came out: whoever is second is told.
    const twice = jobOf(await till.sell());
    await till.take(printerId, id());
    world.later(HOLD_MS + 1);
    await other.take(printerId, second);
    const [lost] = await world.superuser<{ id: string }>(
      `SELECT id FROM dk_printing_tries WHERE job_id = $1 AND result = 'given_back'`,
      [twice],
    );
    expect(await till.report(twice, lost?.id ?? '')).toMatchObject({ twice: false });
    expect(await other.report(twice, second)).toMatchObject({
      twice: true,
      job: { state: 'printed' },
    });
  });

  test('a slip nobody manages to print waits for a person in the end', async () => {
    const shop = await world.restaurant();
    const [till, printerId] = [await shop.till(), await shop.owner.printer()];
    const jobId = jobOf(await till.sell());
    for (let i = 0; i < MOST_TRIES; i++) {
      expect((await till.take(printerId))?.job.id).toBe(jobId);
      world.later(HOLD_MS + 1);
    }
    expect(await till.take(printerId)).toBeNull();
    expect((await till.job(jobId)).state).toBe('failed');
  });

  test('what failed can be tried again, and what printed cannot', async () => {
    const shop = await world.restaurant();
    const [till, printerId] = [await shop.till(), await shop.owner.printer()];
    const jobId = jobOf(await till.sell());
    const first = id();
    await till.take(printerId, first);
    expect((await till.report(jobId, first, 'no_paper')).job).toMatchObject({
      state: 'failed',
      error: 'no_paper',
      mayHavePrinted: false,
    });
    expect(await till.take(printerId)).toBeNull();
    await till.ok('POST', `/jobs/${jobId}/retry`);
    // The old report, sent again, changes nothing.
    await till.report(jobId, first, 'no_paper');
    const second = id();
    expect((await till.take(printerId, second))?.job.id).toBe(jobId);
    expect(await till.refused(`/jobs/${jobId}/skip`)).toBe('being_printed');
    await till.report(jobId, second);
    // The printer answered. No second slip, whatever arrives now.
    expect((await till.report(jobId, second, 'other')).job.state).toBe('printed');
    expect((await till.report(jobId, second)).twice).toBe(false);
    for (const path of ['retry', 'print', 'skip']) {
      expect(await till.refused(`/jobs/${jobId}/${path}`)).toBe('already_printed');
    }
    const [row] = await shop.rows<{ thing_id: string }>('jobs');
    const same = await till.sell(ask(bill(), { thingId: row?.thing_id, asked: true }));
    expect(same.value).toEqual({ state: 'printed', jobId, losesText: false });
    expect(await till.take(printerId)).toBeNull();
    // Another device cannot speak for this one.
    const other = await shop.till();
    const body = { takeId: second, result: 'printed' };
    expect((await other.call('POST', `/jobs/${jobId}/result`, body)).status).toBe(404);
  });

  test('that it may have printed is said until it is printed', async () => {
    const shop = await world.restaurant();
    const [till, other, printerId] = [
      await shop.till(),
      await shop.till(),
      await shop.owner.printer(),
    ];
    const jobId = jobOf(await till.sell());
    await till.take(printerId);
    world.later(HOLD_MS + 1);
    const second = id();
    await other.take(printerId, second);
    // The first may have printed, whatever the second says of its own printer.
    expect((await other.report(jobId, second, 'no_paper')).job).toMatchObject({
      state: 'failed',
      error: 'no_paper',
      mayHavePrinted: true,
    });
    await till.ok('POST', `/jobs/${jobId}/retry`);
    world.later(STALE_MS + 1);
    await shop.tick();
    expect(await till.job(jobId)).toMatchObject({ error: 'too_old', mayHavePrinted: true });
    await till.ok('POST', `/jobs/${jobId}/retry`);
    const third = id();
    await till.take(printerId, third);
    expect((await till.report(jobId, third)).job).toMatchObject({
      state: 'printed',
      mayHavePrinted: false,
    });

    const silent = jobOf(await till.sell());
    for (const error of ['no_answer', 'no_paper']) {
      const takeId = id();
      await till.take(printerId, takeId);
      expect((await till.report(silent, takeId, error)).job.mayHavePrinted).toBe(true);
      await till.ok('POST', `/jobs/${silent}/retry`);
    }
  });

  test('a device that gets more time at the last moment keeps its job', async () => {
    const shop = await world.restaurant();
    const [till, printerId] = [await shop.till(), await shop.owner.printer()];
    const jobId = jobOf(await till.sell());
    await till.take(printerId);
    world.later(HOLD_MS + 1);
    // The clean-up reads the tries and is held there, before it locks anything.
    await world.superuser(`CREATE FUNCTION public.test_pause() RETURNS boolean LANGUAGE plpgsql AS
      $$ BEGIN PERFORM pg_advisory_xact_lock_shared(91091); RETURN true; END $$`);
    await world.superuser(`CREATE POLICY test_pause ON dk_printing_tries AS RESTRICTIVE
      FOR SELECT USING (public.test_pause())`);
    try {
      await withClient(world.cluster.url('postgres', 'data'), async (c) => {
        await c.query('SELECT pg_advisory_lock(91091)');
        const tick = shop.tick();
        await waitingForLock(1);
        await c.query(
          `UPDATE dk_printing_tries SET until = until + interval '2 minutes' WHERE job_id = $1`,
          [jobId],
        );
        await c.query('SELECT pg_advisory_unlock(91091)');
        await tick;
      });
    } finally {
      await world.superuser(`DROP POLICY test_pause ON dk_printing_tries`);
      await world.superuser(`DROP FUNCTION public.test_pause()`);
    }
    expect((await till.job(jobId)).state).toBe('taken');
    world.later(HOLD_MS);
    await shop.tick();
    expect((await till.job(jobId)).state).toBe('waiting');
  });

  test('a slip that somebody is changing does not hold up the others', async () => {
    const shop = await world.restaurant();
    const [till, printerId] = [await shop.till(), await shop.owner.printer()];
    const offline = () => ask(kitchen(), { madeOffline: true });
    const busy = jobOf(await till.sell(offline()));
    const free = jobOf(await till.sell(offline()));
    world.later(OFFLINE_WAIT_MS + 1);
    await withClient(world.cluster.url('postgres', 'data'), async (c) => {
      await c.query('BEGIN');
      await c.query('SELECT 1 FROM dk_printing_jobs WHERE id = $1 FOR UPDATE', [busy]);
      expect((await till.take(printerId))?.job.id).toBe(free);
      await shop.tick();
      await c.query('ROLLBACK');
    });
    expect((await till.take(printerId))?.job.id).toBe(busy);
  });

  test('a slip from yesterday does not come out by itself', async () => {
    const shop = await world.restaurant();
    const [till, printerId] = [await shop.till(), await shop.owner.printer()];
    const jobId = jobOf(await till.sell(ask(kitchen())));
    world.later(STALE_MS + 1);
    await shop.tick();
    expect(await till.job(jobId)).toMatchObject({ state: 'failed', error: 'too_old' });
    await till.ok('POST', `/jobs/${jobId}/retry`);
    expect((await till.take(printerId))?.job.id).toBe(jobId);
  });

  test('a sale is saved whatever becomes of its slip', async () => {
    const shop = await world.restaurant();
    const [till, printerId] = [await shop.till(), await shop.owner.printer()];
    // While a device holds a job and its row is locked, a sale goes on.
    const jobId = jobOf(await till.sell());
    await till.take(printerId);
    await withClient(world.cluster.url('postgres', 'data'), async (c) => {
      await c.query('BEGIN');
      await c.query('SELECT 1 FROM dk_printing_jobs WHERE id = $1 FOR UPDATE', [jobId]);
      await c.query('SELECT 1 FROM dk_printing_tries WHERE job_id = $1 FOR UPDATE', [jobId]);
      expect((await till.sell()).ok).toBe(true);
      await shop.tick();
      await c.query('ROLLBACK');
    });
    // Refused, off and never approved: sold all the same.
    expect((await till.sell(ask(bill(), { outletId: id() }))).refusal).toEqual({
      reason: 'outlet_needed',
    });
    expect((await till.sell(ask(bill(), { customerId: id() }))).refusal).toEqual({
      reason: 'customer_gone',
    });
    await shop.turn('printing', false);
    expect((await till.sell()).refusal).toEqual({ reason: 'not_available' });
    await world.setSwitch(shop.tenantId, 'printing', { approved: false, enabled: false });
    expect((await till.sell()).refusal).toEqual({ reason: 'not_available' });
    expect(await shop.activity('selling.sold')).toHaveLength(6);
  });
});

describe('copies', () => {
  test('a copy is a new job, says so, keeps the numbers, and it is kept who asked', async () => {
    const shop = await world.restaurant();
    const [till, printerId] = [await shop.till('manager'), await shop.owner.printer()];
    const slip = ask();
    const jobId = jobOf(await till.sell(slip));
    const takeId = id();
    const first = await till.take(printerId, takeId);
    await till.report(jobId, takeId);
    const copyId = id();
    for (let i = 0; i < 2; i++) await till.ok('POST', `/jobs/${jobId}/copy`, {}, copyId);
    const copy = await till.take(printerId);
    expect(copy?.job).toMatchObject({ id: copyId, copy: true, label: 'A/2627/000042' });
    expect(copy?.job.askedBy).toEqual({ staffId: shop.people.manager, deviceId: till.deviceId });
    expect(copy?.slip.content).toEqual(first?.slip.content);
    expect(slipLines(copy?.slip)[0]?.text.trim()).toBe('*** Copy ***');
    expect(await till.take(printerId)).toBeNull();

    // The dock that made the bill can ask too, also when the job is gone.
    const byDock = await till.sell({ ...slip, changeId: id(), copy: true });
    expect(byDock.value?.state).toBe('waiting');
    expect((await till.take(printerId))?.slip.copy).toBe(true);
    const asked = await shop.activity('printing.copy_asked');
    expect(asked.map((a) => [a.record_id, a.staff_id])).toEqual([
      [slip.thingId, shop.people.manager],
      [slip.thingId, shop.people.manager],
    ]);
    // Nobody would be there to answer for it.
    expect(await shop.byEvent({ ...slip, changeId: id(), copy: true })).toMatchObject({
      refusal: { reason: 'not_allowed' },
    });
  });

  test('can go to another printer', async () => {
    const shop = await world.restaurant();
    const [till, one, two] = [
      await shop.till(),
      await shop.owner.printer(),
      await shop.owner.printer(),
    ];
    const jobId = jobOf(await till.sell());
    const takeId = id();
    await till.take(one, takeId);
    await till.report(jobId, takeId);
    await till.ok('POST', `/jobs/${jobId}/copy`, { printerId: two });
    expect(await till.take(one)).toBeNull();
    // Gone before it printed: then any will do.
    await shop.owner.ok('POST', `/printers/${two}/archive`);
    expect((await till.take(one))?.job.copy).toBe(true);
  });

  test('nothing can change what is on a slip', async () => {
    const shop = await world.restaurant();
    const jobId = jobOf(await (await shop.till()).sell());
    const change = (text: string) =>
      withClient(world.cluster.url('flicker_app', 'data'), async (c) => {
        await c.query(`SELECT set_config('app.tenant_id', $1, false)`, [shop.tenantId]);
        await c.query(text, [jobId]);
      });
    await expect(
      change(`UPDATE dk_printing_jobs SET content = content || '{"number":"B/1"}' WHERE id = $1`),
    ).rejects.toMatchObject(deny);
    await expect(change(`DELETE FROM dk_printing_jobs WHERE id = $1`)).rejects.toMatchObject(deny);
    await change(`UPDATE dk_printing_jobs SET error = 'other' WHERE id = $1`);
  });
});

test('a practice order says so', async () => {
  const shop = await world.restaurant();
  const [till, printerId] = [await shop.till(), await shop.owner.printer()];
  await shop.byEvent(ask(kitchen(), { practice: true }));
  const taken = await till.take(printerId);
  expect(taken?.job.practice).toBe(true);
  expect(slipLines(taken?.slip)[0]?.text.trim()).toBe('Practice');
});

test('the kitchen sees its own slips and no bill', async () => {
  const shop = await world.restaurant();
  const [till, cook, printerId] = [
    await shop.till(),
    await shop.cook(),
    await shop.owner.printer(),
  ];
  const paper = jobOf(await till.sell());
  const slip = jobOf(await till.sell(ask(kitchen())));
  expect((await cook.jobs()).map((j) => j.id)).toEqual([slip]);
  for (const path of ['', '/skip', '/copy']) {
    const res = await cook.call(
      path === '' ? 'GET' : 'POST',
      `/jobs/${paper}${path}`,
      path ? {} : undefined,
    );
    expect(res.status).toBe(404);
  }
  expect((await cook.take(printerId))?.job.id).toBe(slip);
  expect(await cook.take(printerId)).toBeNull();
  expect((await cook.sell()).refusal).toEqual({ reason: 'not_allowed' });
  // At home, an owner sees everything and prints nothing.
  expect(await shop.owner.jobs()).toHaveLength(2);
  const body = { takeId: id(), printerId };
  expect((await shop.owner.call('POST', '/jobs/take', body)).status).toBe(403);
});

describe('what is kept', () => {
  test('deleting a customer empties their slips, and one that waits does not print', async () => {
    const shop = await world.restaurant();
    const [till, printerId] = [await shop.till(), await shop.owner.printer()];
    const [customerId, stays] = [await shop.customer(), await shop.customer()];
    const theirs = kitchen({ note: 'For Meera, table by the window' });
    const jobs: string[] = [];
    for (const who of [customerId, customerId, customerId, stays]) {
      jobs.push(jobOf(await till.sell(ask(theirs, { customerId: who }))));
    }
    const [done, taken] = [id(), id()];
    await till.take(printerId, done);
    await till.report(jobs[0] ?? '', done);
    await till.take(printerId, taken);
    await shop.deleteCustomer(customerId);

    const rows = await shop.rows<{ id: string; content: unknown; state: string }>('jobs');
    const now = (i: number) => rows.find((r) => r.id === jobs[i]);
    expect(now(0)).toMatchObject({ state: 'printed', content: null });
    expect(now(1)).toMatchObject({ state: 'skipped', content: null });
    expect(now(2)).toMatchObject({ state: 'skipped', content: null });
    expect(now(3)).toMatchObject({ state: 'waiting', content: { note: theirs.note } });
    // The device that had it still reports, and nothing more can be printed of it.
    await till.report(jobs[1] ?? '', taken);
    expect(await till.refused(`/jobs/${jobs[0]}/copy`)).toBe('no_longer_kept');
    expect(await till.refused(`/jobs/${jobs[2]}/retry`)).toBe('no_longer_kept');
    expect((await till.take(printerId))?.job.id).toBe(jobs[3]);
    expect((await till.sell(ask(theirs, { customerId }))).refusal).toEqual({
      reason: 'customer_gone',
    });
  });

  test('old jobs are cleared away, and one in a printer’s hands is not', async () => {
    const shop = await world.restaurant();
    const [till, printerId] = [await shop.till(), await shop.owner.printer()];
    const [done, held, fresh] = [
      jobOf(await till.sell()),
      jobOf(await till.sell()),
      jobOf(await till.sell()),
    ];
    const takeId = id();
    await till.take(printerId, takeId);
    await till.report(done, takeId);
    await till.take(printerId);
    await world.superuser(
      `UPDATE dk_printing_jobs SET created_at = now() - interval '16 days' WHERE id = ANY ($1)`,
      [[done, held]],
    );
    await shop.tick();
    expect((await shop.rows<{ id: string }>('jobs')).map((r) => r.id).sort()).toEqual(
      [held, fresh].sort(),
    );
    expect(await shop.rows('tries')).toHaveLength(1);
  });

  test('is in the owner’s download', async () => {
    const shop = await world.restaurant();
    const [till, printerId] = [await shop.till(), await shop.owner.printer({ name: 'Counter' })];
    await till.sell();
    const takeId = id();
    await till.take(printerId, takeId);
    const pbm = Buffer.concat([Buffer.from('P4\n8 1\n'), Buffer.from([0xaa])]);
    await shop.owner.ok('PUT', '/logo', { pbm: pbm.toString('base64') });
    const res = await shop.owner.send('POST', '/api/export', {});
    const files = unzipSync(new Uint8Array(await res.arrayBuffer()));
    const file = (name: string) => strFromU8(files[`dk_printing_${name}.csv`] ?? new Uint8Array());
    expect(file('printers')).toContain('Counter');
    expect(file('settings')).toContain('always');
    expect(file('jobs')).toContain('A/2627/000042');
    expect(file('tries')).toContain(takeId);
    expect(Buffer.from(files[`settings/${shop.tenantId}.pbm`] ?? [])).toEqual(pbm);
  });
});

test('a customer who is being deleted does not come back', async () => {
  const shop = await world.restaurant();
  const till = await shop.till();
  const note = 'For Meera';
  for (const again of ['copy', 'print'] as const) {
    const customerId = await shop.customer();
    const slip = ask(kitchen({ note }), { customerId });
    const jobId = jobOf(await till.sell(slip));
    if (again === 'print') await till.ok('POST', `/jobs/${jobId}/skip`);
    await withClient(world.cluster.url('postgres', 'data'), async (c) => {
      await c.query('BEGIN');
      await c.query('SELECT 1 FROM dk_printing_jobs WHERE id = $1 FOR UPDATE', [jobId]);
      // The deletion has the customer and waits for the slip. Then somebody presses the button.
      const deletion = shop.deleteCustomer(customerId);
      await waitingForLock(1);
      const pressed =
        again === 'copy'
          ? till.refused(`/jobs/${jobId}/copy`)
          : till.sell({ ...slip, changeId: id(), asked: true });
      await waitingForLock(2);
      await c.query('ROLLBACK');
      await deletion;
      // The sale is saved, and the slip is over.
      if (again === 'copy') expect(await pressed).toBe('customer_gone');
      else expect(await pressed).toMatchObject({ ok: true, value: { state: 'skipped', jobId } });
    });
  }
  const rows = await shop.rows<{ content: unknown; state: string }>('jobs');
  expect(rows.map((r) => [r.state, r.content])).toEqual([
    ['skipped', null],
    ['skipped', null],
  ]);
});

test('a device sees and changes the jobs of its own outlet only', async () => {
  const shop = await world.restaurant();
  const [till, printerId] = [await shop.till('manager'), await shop.owner.printer()];
  const there = await shop.second();
  const away = jobOf(await there.owner.sell(ask(kitchen())));
  expect((await till.call('GET', `/jobs/${away}`)).status).toBe(404);
  for (const path of ['print', 'skip', 'retry', 'copy']) {
    expect((await till.call('POST', `/jobs/${away}/${path}`, {})).status, path).toBe(404);
  }
  expect((await there.owner.job(away)).state).toBe('waiting');
  expect((await there.manager.job(away)).state).toBe('waiting');
  // An owner who chose no outlet is at the first.
  expect((await shop.owner.call('GET', `/jobs/${away}`)).status).toBe(404);
  // Nobody can ask for paper at another outlet.
  expect(
    (
      await till.send(
        'POST',
        '/api/docks/selling/sales',
        ask(kitchen(), { outletId: there.outletId }),
      )
    ).status,
  ).toBe(403);
  expect(await till.take(printerId)).toBeNull();
  expect(await shop.rows('jobs')).toHaveLength(1);
});

describe('as a dock', () => {
  test('works alone, beside others, unapproved, stopped and switched off', async () => {
    const shop = await world.restaurant();
    const printerId = await shop.owner.printer();
    const problems = await runDockMatrix({
      dock: world.dock,
      controlDb: world.get().databases.control,
      dataDb: world.get().dataDb,
      tenantId: shop.tenantId,
      resolveSession: async (c) => {
        c.req.raw.headers.set('x-email-session', shop.ownerKey);
        return world.get().staff.resolveTenantSession(c);
      },
      setDockControl: (dockId, stopped) =>
        withClient(world.cluster.url('postgres', 'control'), async (c) => {
          await c.query(
            `INSERT INTO dock_controls (dock_id, emergency_stopped) VALUES ($1, $2)
             ON CONFLICT (dock_id) DO UPDATE SET emergency_stopped = $2`,
            [dockId, stopped],
          );
        }),
      setTenantDock: world.setSwitch,
      probeWrite: (app, origin, recordId) =>
        app.request(`/api/docks/printing/printers/${printerId}/test`, {
          method: 'POST',
          headers: { origin, 'content-type': 'application/json', 'x-record-id': recordId },
          body: '{}',
        }),
      probeRead: (app) => app.request('/api/docks/printing/jobs?show=all'),
      readContains: async (res, recordId) => (await res.text()).includes(recordId),
    });
    expect(problems).toEqual([]);
  });

  test('a test print comes out of its own printer', async () => {
    const shop = await world.restaurant();
    const [till, one, two] = [
      await shop.till(),
      await shop.owner.printer(),
      await shop.owner.printer({ purpose: 'bills' }),
    ];
    const { job } = await till.ok('POST', `/printers/${two}/test`);
    expect(await till.take(one)).toBeNull();
    const taken = await till.take(two);
    expect(taken?.job.id).toBe(job.id);
    expect(taken?.slip.content).toMatchObject({ kind: 'test', outlet: 'Main' });
  });

  test('a test whose device disappeared is over, also when its printer is gone', async () => {
    const shop = await world.restaurant();
    const [till, printerId] = [await shop.till(), await shop.owner.printer()];
    const { job } = await till.ok('POST', `/printers/${printerId}/test`);
    await till.take(printerId);
    await shop.owner.ok('POST', `/printers/${printerId}/archive`);
    world.later(HOLD_MS + 1);
    await shop.tick();
    expect((await till.job(job.id)).state).toBe('failed');
    expect(await till.refused(`/jobs/${job.id}/retry`)).toBe('printer_gone');
  });

  test('its tables are as the code thinks', async () => {
    const { printers, settings, jobs, tries } = schema;
    const drift = await withClient(world.cluster.url('postgres', 'data'), (c) =>
      schemaDrift(c, [printers, settings, jobs, tries]),
    );
    expect(drift).toEqual([]);
  });

  test('two restaurants never meet', async () => {
    const [a, b] = [await world.restaurant(), await world.restaurant()];
    const [mine, theirs] = [await a.till('manager'), await b.till('manager')];
    const printerId = await b.owner.printer({ name: 'Their printer' });
    const own = await a.owner.printer();
    const slip = ask();
    const jobId = jobOf(await theirs.sell(slip));
    const customerId = await b.customer();

    expect(await mine.jobs()).toEqual([]);
    expect(JSON.stringify(await mine.ok('GET', '/printers'))).not.toContain('Their');
    expect(await mine.take(own)).toBeNull();
    expect(await mine.refused('/jobs/take', { takeId: id(), printerId })).toBe('printer_gone');
    for (const [method, path, body] of [
      ['GET', `/jobs/${jobId}`, undefined],
      ['POST', `/jobs/${jobId}/print`, {}],
      ['POST', `/jobs/${jobId}/skip`, {}],
      ['POST', `/jobs/${jobId}/copy`, {}],
      ['PATCH', `/printers/${printerId}`, { name: 'Taken' }],
      ['POST', `/printers/${printerId}/test`, {}],
    ] as const) {
      expect((await mine.call(method, path, body)).status, path).toBe(404);
    }
    const takeId = id();
    await theirs.take(printerId, takeId);
    const report = { takeId, result: 'printed' };
    expect((await mine.call('POST', `/jobs/${jobId}/result`, report)).status).toBe(404);
    expect((await mine.sell(ask(bill(), { outletId: b.outletId }))).refusal).toEqual({
      reason: 'outlet_needed',
    });
    expect((await mine.sell(ask(bill(), { customerId }))).refusal).toEqual({
      reason: 'customer_gone',
    });
    // The same bill id somewhere else is another bill.
    expect(jobOf(await mine.sell({ ...slip, changeId: id() }))).not.toBe(jobId);
    expect((await theirs.job(jobId)).state).toBe('taken');
  });
});

test('a slip of an order made without internet waits a little', async () => {
  const shop = await world.restaurant();
  const [till, printerId] = [await shop.till(), await shop.owner.printer()];
  const jobId = jobOf(await till.sell(ask(kitchen(), { madeOffline: true })));
  expect(await till.take(printerId)).toBeNull();
  world.later(OFFLINE_WAIT_MS + 1);
  await shop.tick();
  expect((await till.take(printerId))?.job.id).toBe(jobId);
  // Pressing Print ends the wait.
  const slip = ask(kitchen(), { madeOffline: true });
  const pressed = jobOf(await till.sell(slip));
  await till.sell({ ...slip, changeId: id(), madeOffline: false, asked: true });
  expect((await till.take(printerId))?.job.id).toBe(pressed);
});

describe('a slip that is no longer right', () => {
  const thing = (slip: { thingId: string; content: { kind: string } }) => ({
    ...{ changeId: id(), kind: slip.content.kind as 'bill', thingId: slip.thingId, partId: null },
  });
  test('never comes out once it is withdrawn, also when somebody tries again', async () => {
    const shop = await world.restaurant();
    const [till, printerId] = [await shop.till(), await shop.owner.printer()];
    const slip = ask();
    const jobId = jobOf(await till.sell(slip));
    const there = { state: 'waiting', printed: false };
    expect(await till.withdraw(thing(slip))).toEqual({ ok: true, value: there });
    expect(await till.take(printerId)).toBeNull();
    expect(await till.refused(`/jobs/${jobId}/retry`)).toBe('no_longer_kept');
    const again = await till.sell({ ...slip, changeId: id(), asked: true });
    expect(again.value?.state).toBe('skipped');
    expect(await till.withdraw(thing(slip))).toMatchObject({ value: { state: 'skipped' } });
    expect(await till.withdraw(thing(ask()))).toEqual({
      ok: true,
      value: { state: null, printed: false },
    });
  });

  test('that is out, or may be, stays, and more of it is a copy', async () => {
    const shop = await world.restaurant();
    const [till, printerId] = [await shop.till(), await shop.owner.printer()];
    const slip = ask();
    const jobId = jobOf(await till.sell(slip));
    const takeId = id();
    await till.take(printerId, takeId);
    expect(await till.withdraw(thing(slip))).toMatchObject({
      value: { state: 'taken', printed: true },
    });
    // The device went silent: nobody knows, and the old words do not come out again.
    world.later(3 * 60_000);
    await shop.tick();
    expect(await till.withdraw(thing(slip))).toMatchObject({
      value: { state: 'waiting', printed: true },
    });
    expect(await till.take(printerId)).toBeNull();
    expect((await till.job(jobId)).state).toBe('skipped');
  });

  test('of another restaurant is not found', async () => {
    const [a, b] = [await world.restaurant(), await world.restaurant()];
    const slip = ask();
    const theirs = await b.till();
    const jobId = jobOf(await theirs.sell(slip));
    const mine = await a.till();
    expect(await mine.withdraw(thing(slip))).toMatchObject({ value: { state: null } });
    expect((await theirs.job(jobId)).state).toBe('waiting');
  });
});

test('Print on what may have come out leaves it, and a clear failure prints', async () => {
  const shop = await world.restaurant();
  const [till, printerId] = [await shop.till(), await shop.owner.printer()];
  for (const [error, state] of [
    ['no_paper', 'waiting'],
    ['no_answer', 'failed'],
  ] as const) {
    const slip = ask();
    const jobId = jobOf(await till.sell(slip));
    const takeId = id();
    await till.take(printerId, takeId);
    await till.report(jobId, takeId, error);
    const pressed = await till.sell({ ...slip, changeId: id(), asked: true });
    expect(pressed.value).toMatchObject({ jobId, state });
    if (state === 'waiting') await till.take(printerId);
  }
  // Somebody who looked at the printer can still say so.
  const [open] = (await till.jobs('open')).filter((j) => j.state === 'failed');
  expect((await till.ok('POST', `/jobs/${open?.id}/retry`)).job.state).toBe('waiting');
});

describe('what a diner sends', () => {
  test('gives a kitchen slip by itself, and never a bill, a copy or what the restaurant refused', async () => {
    const shop = await world.restaurant();
    const no = { ok: false, refusal: { reason: 'not_allowed' } };
    expect(await shop.byDiner(ask(kitchen()))).toMatchObject({ value: { state: 'waiting' } });
    expect(await shop.byDiner(ask())).toEqual(no);
    expect(await shop.byDiner(ask(kitchen(), { asked: true }))).toEqual(no);
    expect(await shop.byDiner(ask(kitchen(), { copy: true }))).toEqual(no);
    expect(await shop.rows('jobs')).toHaveLength(1);
  });
});

test('says what a printer cannot write, also in a copy', async () => {
  const shop = await world.restaurant();
  const till = await shop.till();
  const [line] = kitchen().lines;
  if (line === undefined) throw new Error('No line');
  const slip = ask(kitchen({ lines: [{ ...line, name: 'मसाला डोसा' }] }));
  for (const more of [{}, { copy: true }]) {
    const answer = await till.sell({ ...slip, changeId: id(), ...more });
    expect(answer.value).toMatchObject({ state: 'waiting', losesText: true });
  }
});

test('kitchen slips come out only with a printer for them, at this outlet, if they are wanted', async () => {
  const shop = await world.restaurant();
  const till = await shop.till();
  const reach = async (at: { reach: () => Promise<unknown> } = till) => at.reach();
  const prints = (yes: boolean) => ({ ok: true, value: { prints: yes } });
  await shop.owner.printer({ purpose: 'bills' });
  const there = await shop.second();
  await there.owner.printer({ purpose: 'kitchen' });
  const other = await world.restaurant();
  await other.owner.printer();
  expect(await reach()).toEqual(prints(false));
  expect(await reach(shop.owner)).toEqual(prints(false));
  expect(await reach(there.owner)).toEqual(prints(true));
  const printerId = await shop.owner.printer({ purpose: 'kitchen', outletId: shop.outletId });
  expect(await reach()).toEqual(prints(true));
  await shop.choose({ kitchen: 'never' });
  expect(await reach()).toEqual(prints(false));
  await shop.choose({ kitchen: 'ask' });
  expect(await reach()).toEqual(prints(true));
  await shop.owner.ok('POST', `/printers/${printerId}/archive`);
  expect(await reach()).toEqual(prints(false));
});
