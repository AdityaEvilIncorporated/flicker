import { randomUUID } from 'node:crypto';
import { describe, expect, test, vi } from 'vitest';
import { tablesWorld } from './world';

vi.setConfig({ testTimeout: 30_000 });
const world = tablesWorld();

type Place = Awaited<ReturnType<typeof world.restaurant>>;
type Person = Place['owner'];

/** Adds a party to the waitlist, or a reservation when `bookedFor` is given. All names made up. */
async function add(person: Person, more: Record<string, unknown> = {}): Promise<string> {
  const id = randomUUID();
  await person.ok('POST', '/guests', { id, name: 'Dev', guests: 2, ...more });
  return id;
}
/* eslint-disable @typescript-eslint/no-explicit-any */
const list = async (person: Person, day?: string): Promise<any> =>
  person.ok('GET', day === undefined ? '/guests' : `/guests?day=${day}`);
const seatIt = (person: Person, guestId: string, tableIds: string[]) =>
  person.call('POST', `/guests/${guestId}/seat`, { id: randomUUID(), tableIds });

describe('the waitlist', () => {
  test('keeps parties in the order they came, and holds no name or number itself', async () => {
    const place = await world.restaurant();
    const waiter = await place.till('waiter');
    const first = await add(waiter, { name: 'Meera', phone: '9000012345', guests: 4 });
    const second = await add(waiter, { name: 'Ravi' });

    const { waiting } = await list(waiter);
    expect(waiting.map((w: any) => [w.guestId, w.name, w.hasPhone, w.guests])).toEqual([
      [first, 'Meera', true, 4],
      [second, 'Ravi', false, 2],
    ]);
    expect(JSON.stringify(waiting)).not.toContain('9000012345');

    const kept = JSON.stringify([
      await world.superuser(`SELECT * FROM dk_tables_guests WHERE tenant_id = $1`, [
        place.tenantId,
      ]),
      await world.superuser(`SELECT * FROM dk_tables_changes WHERE tenant_id = $1`, [
        place.tenantId,
      ]),
    ]);
    expect(kept).not.toContain('Meera');
    expect(kept).not.toContain('9000012345');

    // Deleting the customer removes the name here too.
    await world.superuser(
      `UPDATE customers SET name = NULL, phone = NULL, deleted_at = now()
        WHERE tenant_id = $1 AND id = $2`,
      [place.tenantId, first],
    );
    expect((await list(waiter)).waiting[0]).toMatchObject({ name: null, hasPhone: false });
  });

  test('saves a repeat once, and uses the record that already has the number', async () => {
    const place = await world.restaurant();
    const body = { id: randomUUID(), name: 'Meera', phone: '9000012346', guests: 2 };
    await place.owner.ok('POST', '/guests', body);
    await place.owner.ok('POST', '/guests', body);
    const again = await place.owner.ok('POST', '/guests', {
      ...body,
      id: randomUUID(),
      name: 'M',
    });
    expect(again).toMatchObject({ existing: true, customerId: body.id });
    const { waiting } = await list(place.owner);
    expect(waiting.map((w: any) => w.name)).toEqual(['Meera', 'Meera']);
  });

  test('seats a party, once', async () => {
    const place = await world.restaurant();
    const [t1 = '', t2 = ''] = await place.add('T1', 'T2');
    const waiter = await place.till('waiter');
    const guest = await add(waiter, { guests: 3 });

    expect((await seatIt(waiter, guest, [t1])).status).toBe(200);
    expect((await list(waiter)).waiting).toEqual([]);
    const floor = await waiter.floor();
    expect(floor.sittings).toMatchObject([{ guests: 3, tables: [{ tableId: t1 }] }]);
    expect((await seatIt(waiter, guest, [t2])).body.refusal).toEqual({ reason: 'already_dealt' });
    expect(await waiter.state(t2)).toBe('free');
  });

  test('two staff seating two parties at one table: one wins, the other is told', async () => {
    const place = await world.restaurant();
    const [t1 = ''] = await place.add('T1');
    const [waiter, manager] = [await place.till('waiter'), await place.till('manager')];
    const a = await add(waiter);
    const b = await add(waiter);

    const answers = await Promise.all([seatIt(waiter, a, [t1]), seatIt(manager, b, [t1])]);
    expect(answers.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(answers.find((r) => r.status === 409)?.body.refusal).toMatchObject({
      reason: 'table_occupied',
    });
    // The other party still waits.
    expect((await list(waiter)).waiting).toHaveLength(1);
    expect((await waiter.floor()).sittings).toHaveLength(1);
  });

  test('two staff seating one party at two tables: it sits once', async () => {
    const place = await world.restaurant();
    const [t1 = '', t2 = ''] = await place.add('T1', 'T2');
    const [waiter, manager] = [await place.till('waiter'), await place.till('manager')];
    const guest = await add(waiter);
    const answers = await Promise.all([seatIt(waiter, guest, [t1]), seatIt(manager, guest, [t2])]);
    expect(answers.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await waiter.floor()).sittings).toHaveLength(1);
  });

  test('a party that leaves is off the list', async () => {
    const place = await world.restaurant();
    const guest = await add(place.owner);
    const refusal = await place.owner.refused('POST', `/guests/${guest}/close`, { as: 'no_show' });
    expect(refusal).toEqual({ reason: 'already_dealt' });
    await place.owner.ok('POST', `/guests/${guest}/close`, { as: 'left' });
    expect((await list(place.owner)).waiting).toEqual([]);
  });
});

describe('reservations', () => {
  test('are listed by the day in India, can miss, come late and be seated', async () => {
    const place = await world.restaurant();
    const [t1 = ''] = await place.add('T1');
    const waiter = await place.till('waiter');
    // 00:30 on the 3rd in India is still the 2nd in UTC.
    const late = await add(waiter, { bookedFor: '2027-01-03T00:30:00+05:30' });
    const dinner = await add(waiter, {
      bookedFor: '2027-01-02T20:00:00+05:30',
      tableIds: [t1],
      note: 'Window side',
    });

    const second = await list(waiter, '2027-01-02');
    expect(second.bookings.map((b: any) => b.guestId)).toEqual([dinner]);
    expect(second.bookings[0]).toMatchObject({ tableIds: [t1], note: 'Window side' });
    expect(second.waiting).toEqual([]);
    expect((await list(waiter, '2027-01-03')).bookings.map((b: any) => b.guestId)).toEqual([late]);

    await waiter.ok('POST', `/guests/${dinner}/close`, { as: 'no_show' });
    expect((await list(waiter, '2027-01-02')).bookings[0].outcome).toBe('no_show');
    // They turn up after all, wait, and sit down.
    await waiter.ok('POST', `/guests/${dinner}/arrive`);
    expect((await list(waiter)).waiting.map((w: any) => w.guestId)).toEqual([dinner]);
    expect((await seatIt(waiter, dinner, [t1])).status).toBe(200);
    expect((await list(waiter, '2027-01-02')).bookings[0].outcome).toBe('seated');
  });

  test('need tables that exist, and another restaurant sees and changes nothing', async () => {
    const [a, b] = [await world.restaurant(), await world.restaurant()];
    const [theirs = ''] = await b.add('T1');
    const [mine = ''] = await a.add('T1');
    expect(
      await a.owner.refused('POST', '/guests', {
        id: randomUUID(),
        name: 'Dev',
        guests: 2,
        tableIds: [theirs],
      }),
    ).toEqual({ reason: 'table_gone' });

    const booked = '2027-01-02T20:00:00+05:30';
    const guest = await add(a.owner, { bookedFor: booked });
    expect((await list(b.owner, '2027-01-02')).bookings).toEqual([]);
    for (const [path, body] of [
      [`/guests/${guest}/arrive`, undefined],
      [`/guests/${guest}/close`, { as: 'cancelled' }],
      [`/guests/${guest}/seat`, { id: randomUUID(), tableIds: [theirs] }],
    ] as const) {
      expect(await b.owner.refused('POST', path, body), path).toEqual({ reason: 'not_found' });
    }
    expect((await seatIt(a.owner, guest, [theirs])).status).toBe(404);
    expect((await seatIt(a.owner, guest, [mine])).status).toBe(200);
  });
});

describe('problems at a table', () => {
  test('are reported, listed with their table and closed once', async () => {
    const place = await world.restaurant();
    const [t4 = ''] = await place.add('T4');
    const waiter = await place.till('waiter');
    const sitting = await waiter.seat([t4]);
    const id = randomUUID();
    const body = { id, kind: 'wrong_item', note: 'No chutney' };
    await waiter.ok('POST', `/sittings/${sitting}/issues`, body);
    await waiter.ok('POST', `/sittings/${sitting}/issues`, body);
    expect(await place.events('tables.issue.reported')).toEqual([id]);

    expect((await waiter.ok('GET', '/issues')).issues).toMatchObject([
      { issueId: id, tables: 'T4', here: true, note: 'No chutney', reportedByName: 'The waiter' },
    ]);

    // It stays for the manager after the table is freed, until somebody closes it.
    expect((await waiter.free(sitting)).status).toBe(200);
    expect((await waiter.ok('GET', '/issues')).issues).toMatchObject([{ here: false }]);
    expect(
      await waiter.refused('POST', `/sittings/${sitting}/issues`, { ...body, id: randomUUID() }),
    ).toEqual({ reason: 'table_closed' });

    await waiter.ok('POST', `/issues/${id}/close`);
    await waiter.ok('POST', `/issues/${id}/close`);
    expect((await waiter.ok('GET', '/issues')).issues).toEqual([]);
    expect(await place.events('tables.issue.closed')).toEqual([id]);
  });

  test('of one restaurant cannot be seen or closed by another', async () => {
    const [a, b] = [await world.restaurant(), await world.restaurant()];
    const [t1 = ''] = await a.add('T1');
    const sitting = await a.owner.seat([t1]);
    const id = randomUUID();
    await a.owner.ok('POST', `/sittings/${sitting}/issues`, { id, kind: 'late' });
    expect((await b.owner.ok('GET', '/issues')).issues).toEqual([]);
    expect((await b.owner.call('POST', `/issues/${id}/close`)).status).toBe(404);
    expect(
      (await b.owner.call('POST', `/sittings/${sitting}/issues`, { id, kind: 'late' })).status,
    ).toBe(409);
    expect((await a.owner.ok('GET', '/issues')).issues).toHaveLength(1);
  });
});
