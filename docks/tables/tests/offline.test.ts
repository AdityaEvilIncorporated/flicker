import { randomUUID } from 'node:crypto';
import { describe, expect, test, vi } from 'vitest';
import { tablesWorld } from './world';

/** What devices saved without internet, arriving late, twice, or after others were quicker. */
vi.setConfig({ testTimeout: 30_000 });
const world = tablesWorld();

const held = (reason: string) => ({ reason });

async function floor(...names: string[]) {
  const place = await world.restaurant(['orders']);
  const ids = await place.add(...names);
  const waiter = await place.till('waiter');
  const refs = names.map((name, i) => ({ tableId: ids[i] ?? '', name }));
  const at = (name: string) => {
    const found = refs.find((r) => r.name === name);
    if (found === undefined) throw new Error(`No table ${name}`);
    return found;
  };
  const free = (sittingId: string, tables: string[], more: object = {}) => ({
    sittingId,
    sittings: [sittingId],
    tables: tables.map(at),
    unservedOk: false,
    paid: false,
    ...more,
  });
  const move = (sittingId: string, from: string[], to: string[]) => ({
    sittingId,
    sittings: [sittingId],
    from: from.map(at),
    to: to.map(at),
  });
  const merge = (sittingId: string, from: string, into: string, to: string) => ({
    sittingId,
    into,
    tables: [at(from)],
    intoTables: [at(to)],
  });
  const seat = async (name: string, guests: number | null = null) => {
    const id = randomUUID();
    const answer = await place.sync('seat', { table: at(name), guests }, { id });
    return { id, answer };
  };
  const partyAt = async (name: string) => (await waiter.table(at(name).tableId)).sittingId;
  const party = async (id: string) => (await waiter.ok('GET', `/sittings/${id}`)).sitting;
  return { place, waiter, at, free, move, merge, seat, partyAt, party };
}

describe('one device', () => {
  test('seats, moves, joins and frees, and keeps the time it happened', async () => {
    const f = await floor('T1', 'T2', 'T3');
    const madeAt = new Date(Date.now() - 40 * 60_000);
    const id = randomUUID();
    const seat = { table: f.at('T1'), guests: 3 };
    expect(await f.place.sync('seat', seat, { id, madeAt })).toBe('saved');
    expect(await f.party(id)).toMatchObject({
      guests: 3,
      startedAt: madeAt.toISOString(),
      handlerStaffId: f.place.people.waiter,
    });
    expect(await f.place.sync('move', f.move(id, ['T1'], ['T2']))).toBe('saved');
    expect(await f.partyAt('T1')).toBeNull();
    const other = await f.seat('T3', 2);
    expect(await f.place.sync('merge', f.merge(other.id, 'T3', id, 'T2'))).toBe('saved');
    expect(await f.partyAt('T3')).toBe(id);
    expect(await f.party(id)).toMatchObject({ guests: 5 });
    expect(await f.place.sync('free', f.free(id, ['T2', 'T3'], { sittings: [id, other.id] }))).toBe(
      'saved',
    );
    expect([await f.partyAt('T2'), await f.partyAt('T3')]).toEqual([null, null]);
    expect(await f.place.events('tables.sitting.started')).toEqual([id, other.id]);
    expect(await f.place.events('tables.sitting.ended')).toEqual([id]);
  });

  test('a clock that is ahead gives no time that has not come yet', async () => {
    const f = await floor('T1');
    const id = randomUUID();
    const madeAt = new Date(Date.now() + 9 * 60_000);
    await f.place.sync('seat', { table: f.at('T1'), guests: null }, { id, madeAt });
    expect(Date.parse((await f.party(id)).startedAt)).toBeLessThanOrEqual(Date.now());
    // Freed by a clock that is behind: not before they came.
    const early = new Date(Date.now() - 60 * 60_000);
    await f.place.sync('free', f.free(id, ['T1']), { madeAt: early });
    const { startedAt, endedAt } = await f.party(id);
    expect(Date.parse(endedAt)).toBeGreaterThanOrEqual(Date.parse(startedAt));
  });

  test('a change whose answer was lost, then saved on the device, happens once', async () => {
    const f = await floor('T1', 'T2', 'T3');
    const { waiter } = f;
    const id = randomUUID();
    const table = f.at('T1').tableId;
    await waiter.ok('POST', '/sittings', { id, tableIds: [table], guests: 2 });
    expect(await f.place.sync('seat', { table: f.at('T1'), guests: 2 }, { id })).toBe('saved');

    const moved = randomUUID();
    const body = { from: [table], to: [f.at('T2').tableId] };
    await waiter.ok('POST', `/sittings/${id}/move`, body, moved);
    // They went back since. The late copy must not move them again.
    await waiter.ok('POST', `/sittings/${id}/move`, { from: body.to, to: body.from });
    expect(await f.place.sync('move', f.move(id, ['T1'], ['T2']), { id: moved })).toBe('saved');
    expect(await f.partyAt('T1')).toBe(id);

    const other = await waiter.seat([f.at('T3').tableId], 4);
    const joined = randomUUID();
    await waiter.ok('POST', `/sittings/${other}/merge`, { into: id }, joined);
    const merge = f.merge(other, 'T3', id, 'T1');
    expect(await f.place.sync('merge', merge, { id: joined })).toBe('saved');
    expect(await f.party(id)).toMatchObject({ guests: 6 });

    const freed = randomUUID();
    await waiter.ok('POST', `/sittings/${id}/free`, {}, freed);
    const next = await waiter.seat([table]);
    expect(await f.place.sync('free', f.free(id, ['T1', 'T3']), { id: freed })).toBe('saved');
    expect(await f.partyAt('T1')).toBe(next);
    expect(await f.place.events('tables.sitting.ended')).toEqual([id]);
  });

  test('the device was quicker than a request that got stuck: the request gets the same answer', async () => {
    const f = await floor('T1', 'T2');
    const { id } = await f.seat('T1', 2);
    const change = randomUUID();
    await f.place.sync('move', f.move(id, ['T1'], ['T2']), { id: change });
    const body = { from: [f.at('T1').tableId], to: [f.at('T2').tableId] };
    const late = await f.waiter.call('POST', `/sittings/${id}/move`, body, change);
    expect(late.status).toBe(200);
    expect(late.headers.get('x-idempotent-replay')).toBe('true');
    expect(late.body.sitting.tables).toEqual([f.at('T2')]);
    const seated = { id, tableIds: body.from, guests: 2 };
    expect((await f.waiter.call('POST', '/sittings', seated)).status).toBe(200);
  });
});

describe('two devices', () => {
  test('both freed and seated the same table: one party there, and staff are told', async () => {
    const f = await floor('T4');
    const before = await f.waiter.seat([f.at('T4').tableId]);
    expect(await f.place.sync('free', f.free(before, ['T4']))).toBe('saved');
    const first = await f.seat('T4', 2);
    // The other device did the same, and did not know.
    expect(await f.place.sync('free', f.free(before, ['T4']))).toBe('saved');
    expect(await f.partyAt('T4')).toBe(first.id);
    const second = await f.seat('T4', 4);
    expect(second.answer).toBe('table_taken');
    expect(await f.partyAt('T4')).toBe(first.id);
    expect(await f.place.events('tables.sitting.ended')).toEqual([before]);

    // What the second device sends next about its party finds the one it joined.
    const party = await f.party(second.id);
    expect(party).toMatchObject({ sittingId: first.id, mergedSittingIds: [second.id], guests: 2 });
    await world.order(second.id, f.at('T4').tableId, { paise: 9_000 });
    expect(await f.party(first.id)).toMatchObject({ owedPaise: 9_000 });
    // It cannot send the others away.
    const free = f.place.sync('free', f.free(second.id, ['T4']));
    await expect(free).rejects.toMatchObject(held('joined_another'));
  });

  test('at the same moment, one party is there and the other joined it', async () => {
    const f = await floor('T1');
    const both = await Promise.all([f.seat('T1'), f.seat('T1'), f.seat('T1')]);
    expect(both.map((b) => b.answer).sort()).toEqual(['saved', 'table_taken', 'table_taken']);
    const there = await f.partyAt('T1');
    expect((await f.party(there)).mergedSittingIds).toHaveLength(2);
  });

  test('moved elsewhere meanwhile: a manager decides, and the same move twice is fine', async () => {
    const f = await floor('T1', 'T2', 'T3');
    const { id } = await f.seat('T1');
    expect(await f.place.sync('move', f.move(id, ['T1'], ['T2']))).toBe('saved');
    expect(await f.place.sync('move', f.move(id, ['T1'], ['T2']))).toBe('saved');
    const late = f.move(id, ['T1'], ['T3']);
    const change = { id: randomUUID() };
    await expect(f.place.sync('move', late, change)).rejects.toMatchObject(
      held('changed_by_someone'),
    );
    expect(await f.partyAt('T2')).toBe(id);
    expect(await f.place.sync('move', late, { ...change, accepted: true })).toBe('saved');
    expect(await f.partyAt('T3')).toBe(id);
    expect(await f.partyAt('T2')).toBeNull();

    const other = await f.seat('T1');
    const onto = f.place.sync('move', f.move(other.id, ['T1'], ['T3']));
    await expect(onto).rejects.toMatchObject(held('table_occupied'));
    expect(await f.partyAt('T1')).toBe(other.id);
  });

  test('joined on both, each the other way round, is one party', async () => {
    const f = await floor('T1', 'T2', 'T3');
    const [a, b, c] = [await f.seat('T1', 2), await f.seat('T2', 3), await f.seat('T3', 1)];
    expect(await f.place.sync('merge', f.merge(a.id, 'T1', b.id, 'T2'))).toBe('saved');
    expect(await f.place.sync('merge', f.merge(b.id, 'T2', a.id, 'T1'))).toBe('saved');
    expect(await f.party(a.id)).toMatchObject({ sittingId: b.id, guests: 5 });
    const third = f.place.sync('merge', f.merge(a.id, 'T1', c.id, 'T3'));
    await expect(third).rejects.toMatchObject(held('joined_another'));
  });

  test('freed late: phones that scanned the table since are the next guests, and stay', async () => {
    const f = await floor('T1');
    const { id } = await f.seat('T1');
    const { tableId } = f.at('T1');
    const before = await f.place.scan(tableId);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const madeAt = new Date();
    await new Promise((resolve) => setTimeout(resolve, 20));
    const since = await f.place.scan(tableId);
    expect((await f.place.visitsOpen()).sort()).toEqual([before, since].sort());
    expect(await f.place.sync('free', f.free(id, ['T1']), { madeAt })).toBe('saved');
    expect(await f.place.visitsOpen()).toEqual([since]);
    // With internet there is no "since": everybody there has left.
    const next = await f.waiter.seat([tableId]);
    expect((await f.waiter.free(next)).status).toBe(200);
    expect(await f.place.visitsOpen()).toEqual([]);
  });

  test('freed after others moved them: the empty table may not mean that they left', async () => {
    const f = await floor('T1', 'T2');
    const { id } = await f.seat('T1');
    await f.waiter.ok('POST', `/sittings/${id}/move`, {
      from: [f.at('T1').tableId],
      to: [f.at('T2').tableId],
    });
    const free = f.free(id, ['T1']);
    await expect(f.place.sync('free', free)).rejects.toMatchObject(held('changed_by_someone'));
    expect(await f.partyAt('T2')).toBe(id);
    expect(await f.place.sync('free', free, { accepted: true })).toBe('saved');
    expect(await f.partyAt('T2')).toBeNull();
  });

  test('a record that came before the one it belongs to says what is missing', async () => {
    const f = await floor('T1', 'T2');
    const id = randomUUID();
    const missing = held('missing_record');
    await expect(f.place.sync('move', f.move(id, ['T1'], ['T2']))).rejects.toMatchObject(missing);
    await expect(f.place.sync('free', f.free(id, ['T1']))).rejects.toMatchObject(missing);
    const there = await f.seat('T2');
    const merge = f.merge(id, 'T1', there.id, 'T2');
    await expect(f.place.sync('merge', merge)).rejects.toMatchObject(missing);
  });

  test('their order came first and seated them: the count is added, and nothing is twice', async () => {
    const f = await floor('T1');
    const id = randomUUID();
    const tableId = f.at('T1').tableId;
    const opened = await f.place
      .calls(f.place.waiterCaller)
      .openSitting({ changeId: randomUUID(), sittingId: id, tableId });
    expect(opened.ok).toBe(true);
    expect(await f.place.sync('seat', { table: f.at('T1'), guests: 4 }, { id })).toBe('saved');
    expect(await f.party(id)).toMatchObject({ guests: 4, tables: [f.at('T1')] });
    expect(await f.place.events('tables.sitting.started')).toEqual([id]);
  });

  test('a table that is no longer there', async () => {
    const f = await floor('T1');
    await f.place.owner.ok('POST', `/tables/${f.at('T1').tableId}/archive`, { version: 1 });
    const seat = f.place.sync('seat', { table: f.at('T1'), guests: null });
    await expect(seat).rejects.toMatchObject(held('table_not_found'));
  });
});

describe('others are seated at a table that could not be freed yet', () => {
  /** The party of before owes something, so its table stays, and the next one there joins it. */
  async function heldFree() {
    const f = await floor('T1', 'T2');
    const before = await f.waiter.seat([f.at('T1').tableId]);
    const orderId = await world.order(before, f.at('T1').tableId, { stage: 'served' });
    const change = { id: randomUUID() };
    const free = f.free(before, ['T1']);
    await expect(f.place.sync('free', free, change)).rejects.toMatchObject(held('unpaid'));
    const next = await f.seat('T1', 2);
    expect(next.answer).toBe('table_taken');
    const stay = async () => {
      expect(await f.partyAt('T1')).toBe(before);
      expect(await f.party(next.id)).toMatchObject({ sittingId: before, endedAt: null });
      expect(await f.place.events('tables.sitting.ended')).toEqual([]);
    };
    return { ...f, before, orderId, change, freed: free, next, stay };
  }
  const others = held('others_joined');

  test('paid, then a manager accepts: they stay', async () => {
    const f = await heldFree();
    world.orders.markPaid(f.orderId);
    const accepted = f.place.sync('free', f.freed, { ...f.change, accepted: true });
    await expect(accepted).rejects.toMatchObject(others);
    await f.stay();
    // Once they have left too, whoever sees both frees the table.
    expect((await f.waiter.free(f.before)).status).toBe(200);
    expect(await f.place.sync('free', f.freed, { ...f.change, accepted: true })).toBe('saved');
  });

  test('another device freed the party of before as well, and comes back after they paid', async () => {
    const f = await heldFree();
    world.orders.markPaid(f.orderId);
    await expect(f.place.sync('free', f.freed)).rejects.toMatchObject(others);
    await f.stay();
    // A device that showed both means both.
    const both = f.free(f.before, ['T1'], { sittings: [f.before, f.next.id] });
    expect(await f.place.sync('free', both)).toBe('saved');
  });

  test('a late move of the party of before leaves them where they sit, accepted or not', async () => {
    const f = await heldFree();
    const move = f.move(f.before, ['T1'], ['T2']);
    for (const accepted of [false, true]) {
      const late = f.place.sync('move', move, { ...f.change, id: randomUUID(), accepted });
      await expect(late).rejects.toMatchObject(others);
    }
    await f.stay();
    expect(await f.partyAt('T2')).toBeNull();
  });
});

describe('money', () => {
  test('nothing unpaid is freed by a late record, also not when a manager accepts it', async () => {
    const f = await floor('T1');
    const { id } = await f.seat('T1');
    const orderId = await world.order(id, f.at('T1').tableId, { stage: 'served' });
    const free = f.free(id, ['T1'], { paid: true });
    const change = { id: randomUUID() };
    for (const accepted of [false, true]) {
      await expect(f.place.sync('free', free, { ...change, accepted })).rejects.toMatchObject(
        held('unpaid'),
      );
    }
    expect(await f.partyAt('T1')).toBe(id);
    world.orders.markPaid(orderId);
    expect(await f.place.sync('free', free, { ...change, accepted: true })).toBe('saved');
    expect(await f.partyAt('T1')).toBeNull();
  });

  test('paid but not served: a manager is asked, unless the waiter knew', async () => {
    const f = await floor('T1', 'T2');
    for (const name of ['T1', 'T2']) {
      const { id } = await f.seat(name);
      const orderId = await world.order(id, f.at(name).tableId);
      world.orders.markPaid(orderId);
      if (name === 'T1') {
        const free = f.free(id, [name]);
        await expect(f.place.sync('free', free)).rejects.toMatchObject(held('not_served'));
        expect(await f.place.sync('free', free, { accepted: true })).toBe('saved');
      } else {
        const knew = f.free(id, [name], { unservedOk: true });
        expect(await f.place.sync('free', knew)).toBe('saved');
      }
    }
  });

  test('a bill marked by hand is settled by the waiter who says it was paid', async () => {
    const f = await floor('T1');
    const { id } = await f.seat('T1');
    await f.waiter.ok('PUT', `/sittings/${id}/bill`, { bill: 'due' });
    await expect(f.place.sync('free', f.free(id, ['T1']))).rejects.toMatchObject(held('unpaid'));
    expect(await f.place.sync('free', f.free(id, ['T1'], { paid: true }))).toBe('saved');
    expect(await f.party(id)).toMatchObject({ bill: 'paid' });
  });
});

test('no record reaches another restaurant', async () => {
  const [mine, theirs] = [await floor('T1', 'T2'), await floor('T1', 'T2')];
  const party = await theirs.seat('T1');
  const missing = held('missing_record');
  const [t1, t2] = [theirs.at('T1'), theirs.at('T2')];
  const move = { sittingId: party.id, sittings: [party.id], from: [t1], to: [t2] };
  await expect(mine.place.sync('move', move)).rejects.toMatchObject(missing);
  const free = {
    sittingId: party.id,
    sittings: [party.id],
    tables: [t1],
    unservedOk: true,
    paid: true,
  };
  await expect(mine.place.sync('free', free)).rejects.toMatchObject(missing);
  const own = await mine.seat('T1');
  const merge = { sittingId: party.id, into: own.id, tables: [t1], intoTables: [t1] };
  await expect(mine.place.sync('merge', merge)).rejects.toMatchObject(missing);
  const seat = mine.place.sync('seat', { table: t2, guests: null });
  await expect(seat).rejects.toMatchObject(held('table_not_found'));
  expect(await theirs.partyAt('T1')).toBe(party.id);
  // The same records do work at home.
  expect(await theirs.place.sync('move', move)).toBe('saved');
});
