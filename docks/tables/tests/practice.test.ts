import { randomUUID } from 'node:crypto';
import { withClient } from '@flicker/db/testing';
import { describe, expect, test, vi } from 'vitest';
import { tablesWorld } from './world';

/** Tables to try things out at (T-087), beside the real ones and never mixed with them. */
vi.setConfig({ testTimeout: 30_000 });
const world = tablesWorld();
type Place = Awaited<ReturnType<typeof world.restaurant>>;

async function opened(on: Parameters<typeof world.restaurant>[0] = []) {
  const place = await world.restaurant(on);
  const [real = ''] = await place.add('T1');
  const { tables } = await place.owner.ok('POST', '/practice', {});
  const [one = '', two = ''] = tables.map((x: { tableId: string }) => x.tableId);
  return { place, real, one, two };
}

const setupStep = (place: Place) =>
  world
    .get()
    .dataDb.withTenant({ tenantId: place.tenantId }, async (tx) =>
      (
        await world.dock.setup?.steps({ tx, session: { tenantId: place.tenantId }, states: {} })
      )?.find((s) => s.screen === 'floor/practice'),
    );

describe('a practice party', () => {
  test('is seated, moved, joined and freed like a real one, and marked all the way', async () => {
    const { place, real, one, two } = await opened();
    const waiter = await place.till('waiter');
    expect(await waiter.table(one)).toMatchObject({ name: 'Practice 1', practice: true });
    expect(await waiter.table(real)).toMatchObject({ practice: false });
    expect(await setupStep(place)).toMatchObject({ done: false, afterApproval: true });

    const party = await waiter.seat([one], 2);
    const seen = await place.calls().readSitting({ by: { kind: 'sitting', sittingId: party } });
    expect(seen).toMatchObject({ ok: true, value: { sitting: { practice: true } } });
    expect(await setupStep(place)).toMatchObject({ done: true });

    await waiter.ok('POST', `/sittings/${party}/move`, { from: [one], to: [two] });
    expect(await waiter.state(one)).toBe('free');
    expect((await waiter.table(two)).sittingId).toBe(party);
    const other = await waiter.seat([one]);
    await waiter.ok('POST', `/sittings/${other}/merge`, { into: party });
    expect((await waiter.free(party)).status).toBe(200);
    expect([await waiter.state(one), await waiter.state(two)]).toEqual(['free', 'free']);

    const log = await world.superuser<{ action: string }>(
      `SELECT action FROM activity_log WHERE tenant_id = $1 AND action LIKE 'tables.%merged'`,
      [place.tenantId],
    );
    expect(log).toEqual([{ action: 'tables.practice_merged' }]);
  });

  test('never shares a table with real guests', async () => {
    const { place, real, one, two } = await opened();
    const { owner } = place;
    const mixed = { reason: 'practice_apart' };
    expect(
      await owner.refused('POST', '/sittings', {
        ...{ id: randomUUID(), tableIds: [real, one], guests: null },
      }),
    ).toMatchObject(mixed);
    const practice = await owner.seat([one]);
    const guests = await owner.seat([real]);
    const move = (id: string, from: string, to: string) =>
      owner.refused('POST', `/sittings/${id}/move`, { from: [from], to: [to] });
    expect(await move(guests, real, two)).toMatchObject(mixed);
    await owner.free(practice);
    const again = await owner.seat([one]);
    const [free = ''] = await place.add('T2');
    expect(await move(again, one, free)).toMatchObject(mixed);
    for (const [from, into] of [
      [again, guests],
      [guests, again],
    ]) {
      expect(await owner.refused('POST', `/sittings/${from}/merge`, { into })).toMatchObject(mixed);
    }
    expect(await owner.state(real)).not.toBe('free');

    // Nor would the database save it.
    const write = (text: string, values: unknown[]) =>
      withClient(world.cluster.url('flicker_app', 'data'), async (c) => {
        await c.query(`SELECT set_config('app.tenant_id', $1, false)`, [place.tenantId]);
        await c.query(text, values);
      });
    const seats = `INSERT INTO dk_tables_places (tenant_id, id, sitting_id, table_id, position, practice)
                   VALUES ($1, $2, $3, $4, 1, $5)`;
    for (const practiceMark of [true, false]) {
      await expect(
        write(seats, [place.tenantId, randomUUID(), again, free, practiceMark]),
      ).rejects.toMatchObject({ code: '23503' });
    }
    await expect(
      write(`UPDATE dk_tables_sittings SET practice = false WHERE id = $1`, [again]),
    ).rejects.toMatchObject({ code: '23503' });
  });

  test('is never offered to guests who wait', async () => {
    const { place, one } = await opened();
    const guest = randomUUID();
    const body = { id: guest, name: 'Dev', guests: 2 };
    await place.owner.ok('POST', '/guests', body);
    const seat = { id: randomUUID(), tableIds: [one] };
    const refusal = await place.owner.refused('POST', `/guests/${guest}/seat`, seat);
    expect(refusal).toMatchObject({ reason: 'practice_apart' });
    expect(await place.owner.state(one)).toBe('free');
    const booked = await place.owner.refused('POST', '/guests', {
      ...{ id: randomUUID(), name: 'Asha', guests: 2, tableIds: [one] },
      bookedFor: new Date(Date.now() + 86_400_000).toISOString(),
    });
    expect(booked).toEqual({ reason: 'table_gone' });
  });

  test('is told to other docks, before and after a phone is seated', async () => {
    const { place, real, one, two } = await opened(['qr', 'orders']);
    const listed = await place.calls(place.waiterCaller).listTables({});
    expect(listed.ok && listed.value.tables.filter((x) => x.practice).map((x) => x.name)).toEqual([
      'Practice 1',
      'Practice 2',
    ]);
    const visitId = await place.scan(one);
    const asked = { by: { kind: 'table', tableId: one, visitId } } as const;
    const diner = place.calls(place.diner(visitId, one));
    expect(await diner.readSitting(asked)).toEqual({
      ok: true,
      value: { sitting: null, tableName: 'Practice 1', practice: true },
    });
    const party = await place.owner.seat([one]);
    expect(await diner.readSitting(asked)).toMatchObject({
      value: { sitting: { sittingId: party, practice: true } },
    });
    const there = await place
      .calls()
      .readSitting({ by: { kind: 'table', tableId: real, visitId: await place.scan(real) } });
    expect(there).toEqual({ ok: true, value: { sitting: null } });
    // Staff who scan the phone's order hear it too.
    const staff = await place.calls(place.waiterCaller).readSitting({
      by: { kind: 'table', tableId: two },
    });
    expect(staff).toEqual({ ok: true, value: { sitting: null, practice: true } });
  });
});

describe('the practice tables', () => {
  test('are the same two each time, and cannot be changed like a real one', async () => {
    const { place, one, two } = await opened();
    const again = await place.owner.ok('POST', '/practice', {});
    expect(again.tables.map((x: { tableId: string }) => x.tableId)).toEqual([one, two]);
    const { version } = await place.owner.table(one);
    const edit = { name: 'T9', sectionId: null, seats: 4, shape: 'square', version };
    expect((await place.owner.call('PUT', `/tables/${one}`, edit)).status).toBe(404);
    expect((await place.owner.call('POST', `/tables/${one}/archive`, { version })).status).toBe(
      404,
    );
  });

  test('make way for a real table of that name', async () => {
    const place = await world.restaurant();
    await place.add('Practice 1');
    const { tables } = await place.owner.ok('POST', '/practice', {});
    expect(tables.map((x: { name: string }) => x.name)).toEqual(['Practice 2', 'Practice 3']);
  });

  test('two people opening them at once get the same ones', async () => {
    const place = await world.restaurant();
    const all = await Promise.all([1, 2, 3].map(() => place.owner.ok('POST', '/practice', {})));
    expect(new Set(all.map((a) => JSON.stringify(a.tables))).size).toBe(1);
  });

  test('are put away once nobody sits there, and their codes stop', async () => {
    const { place, real, one } = await opened();
    await place.scan(one);
    const party = await place.owner.seat([one]);
    expect(await place.owner.refused('POST', '/practice/end', {})).toMatchObject({
      reason: 'table_occupied',
    });
    await place.owner.free(party);
    await place.owner.ok('POST', '/practice/end', {});
    const { tables } = await place.owner.floor();
    expect(tables.map((x: { id: string }) => x.id)).toEqual([real]);
    const codes = await world.superuser(
      `SELECT id FROM public_codes WHERE tenant_id = $1 AND place_id = $2 AND retired_at IS NULL`,
      [place.tenantId, one],
    );
    expect(codes).toEqual([]);
    // Once more is fine, and the next ones are new.
    await place.owner.ok('POST', '/practice/end', {});
    const next = await place.owner.ok('POST', '/practice', {});
    expect(next.tables[0].tableId).not.toBe(one);
  });

  test('are opened and put away by whoever manages the floor, in their own restaurant only', async () => {
    const { place, one } = await opened();
    const waiter = await place.till('waiter');
    expect((await waiter.call('POST', '/practice', {})).status).toBe(403);
    expect((await waiter.call('POST', '/practice/end', {})).status).toBe(403);
    expect(
      await place.calls(place.waiterCaller).openPractice({ changeId: randomUUID() }),
    ).toMatchObject({ ok: false, refusal: { reason: 'not_allowed' } });

    const other = await world.restaurant();
    expect((await other.owner.floor()).tables).toEqual([]);
    const seat = { id: randomUUID(), tableIds: [one], guests: null };
    expect((await other.owner.call('POST', '/sittings', seat)).status).toBe(404);
    await other.owner.ok('POST', '/practice/end', {});
    expect(await place.owner.table(one)).toMatchObject({ practice: true });
    const theirs = await other.owner.ok('POST', '/practice', {});
    expect(theirs.tables[0].tableId).not.toBe(one);
  });
});
