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

describe('a number that is already saved', () => {
  test('gives a record without a name the typed one, and keeps a name that is there', async () => {
    const place = await world.restaurant();
    const id = randomUUID();
    await world.superuser(`INSERT INTO customers (tenant_id, id, phone) VALUES ($1, $2, $3)`, [
      place.tenantId,
      id,
      '+919000012347',
    ]);
    const body = { id: randomUUID(), name: 'Gita', phone: '9000012347', guests: 2 };
    await place.owner.ok('POST', '/guests', body);
    await place.owner.ok('POST', '/guests', { ...body, id: randomUUID(), name: 'Other' });
    const { waiting } = await list(place.owner);
    expect(waiting.map((w: any) => [w.name, w.deleted])).toEqual([
      ['Gita', false],
      ['Gita', false],
    ]);
  });
});

describe('deleting a customer', () => {
  /** A waiting entry, a cancelled booking and a seated one, each with a note about one person. */
  async function booked(place: Place) {
    const [t1 = ''] = await place.add('T1');
    const phone = '9000012348';
    const more = { name: 'Meera', phone, note: 'Allergic to nuts' };
    const booking = { ...more, bookedFor: '2027-01-02T20:00:00+05:30' };
    const first = await add(place.owner, more);
    const cancelled = await add(place.owner, booking);
    await place.owner.ok('POST', `/guests/${cancelled}/close`, { as: 'cancelled' });
    expect((await seatIt(place.owner, await add(place.owner, booking), [t1])).status).toBe(200);
    return first;
  }
  const notes = async (place: Place) =>
    (
      await world.superuser<{ note: string | null }>(
        `SELECT note FROM dk_tables_guests WHERE tenant_id = $1`,
        [place.tenantId],
      )
    ).map((r) => r.note);

  test('empties the notes on their entries, and nobody else’s', async () => {
    const [a, b] = [await world.restaurant(), await world.restaurant()];
    const customer = await booked(a);
    await booked(b);
    expect((await a.owner.send('POST', `/api/customers/${customer}/delete`)).status).toBe(200);
    expect(await notes(a)).toEqual([null, null, null]);
    expect(await notes(b)).toEqual(Array(3).fill('Allergic to nuts'));
  });

  test('at the same moment as a booking leaves no note behind', async () => {
    const place = await world.restaurant();
    const phone = '9000012349';
    for (let i = 0; i < 6; i++) {
      const customer = await add(place.owner, { phone: `${phone.slice(0, -1)}${i}` });
      const [, booking] = await Promise.all([
        place.owner.send('POST', `/api/customers/${customer}/delete`),
        place.owner.call('POST', '/guests', {
          id: randomUUID(),
          name: 'Dev',
          phone: `${phone.slice(0, -1)}${i}`,
          guests: 2,
          note: 'Allergic to nuts',
        }),
      ]);
      // Saved before the deletion and emptied by it, refused, or saved after it as a new person.
      expect([200, 404]).toContain(booking.status);
    }
    const left = await world.superuser(
      `SELECT g.id FROM dk_tables_guests g JOIN customers c
         ON c.tenant_id = g.tenant_id AND c.id = g.customer_id
        WHERE g.tenant_id = $1 AND c.deleted_at IS NOT NULL AND g.note IS NOT NULL`,
      [place.tenantId],
    );
    expect(left).toEqual([]);
  });
});

describe('after midnight', () => {
  test('today also lists last night’s open booking, and it can be seated', async () => {
    const place = await world.restaurant();
    const [t1 = ''] = await place.add('T1');
    world.clock.now = new Date('2027-01-03T00:10:00+05:30');
    const guest = await add(place.owner, { bookedFor: '2027-01-02T23:45:00+05:30' });
    const today = await list(place.owner);
    expect(today.day).toBe('2027-01-03');
    expect(today.bookings.map((b: any) => b.guestId)).toEqual([guest]);
    expect(today.upcoming.map((b: any) => b.guestId)).toEqual([guest]);
    expect((await seatIt(place.owner, guest, [t1])).status).toBe(200);
    expect((await list(place.owner)).bookings).toEqual([]);
    world.clock.now = undefined;
  });
});

describe('text the database cannot hold', () => {
  test('is turned away as a bad request', async () => {
    const place = await world.restaurant();
    const [t1 = ''] = await place.add('T1');
    const sitting = await place.owner.seat([t1]);
    const body = { id: randomUUID(), name: 'Dev', guests: 2 };
    for (const [method, path, sent] of [
      ['POST', '/guests', { ...body, note: 'a\0b' }],
      ['POST', '/guests', { ...body, bookedFor: '0001-01-01T10:00:00Z' }],
      ['POST', '/guests', { ...body, bookedFor: '9999-12-31T23:00:00Z' }],
      ['GET', '/guests?day=0001-01-01', undefined],
      ['POST', `/sittings/${sitting}/issues`, { id: randomUUID(), kind: 'late', note: 'a\0b' }],
    ] as const) {
      const res = await place.owner.call(method, path, sent);
      expect([400, 422], `${path} ${JSON.stringify(sent)}`).toContain(res.status);
    }
  });
});

describe('reservations', () => {
  test('are listed by the day in India, can miss, come late and be seated', async () => {
    const place = await world.restaurant();
    const [t1 = ''] = await place.add('T1');
    const manager = await place.till('manager');
    // 00:30 on the 3rd in India is still the 2nd in UTC.
    const late = await add(manager, { bookedFor: '2027-01-03T00:30:00+05:30' });
    const dinner = await add(manager, {
      bookedFor: '2027-01-02T20:00:00+05:30',
      tableIds: [t1],
      note: 'Window side',
    });

    const second = await list(manager, '2027-01-02');
    expect(second.bookings.map((b: any) => b.guestId)).toEqual([dinner]);
    expect(second.bookings[0]).toMatchObject({ tableIds: [t1], note: 'Window side' });
    expect(second.waiting).toEqual([]);
    expect((await list(manager, '2027-01-03')).bookings.map((b: any) => b.guestId)).toEqual([late]);

    await manager.ok('POST', `/guests/${dinner}/close`, { as: 'no_show' });
    expect((await list(manager, '2027-01-02')).bookings[0].outcome).toBe('no_show');
    // They turn up after all, wait, and sit down.
    await manager.ok('POST', `/guests/${dinner}/arrive`);
    expect((await list(manager)).waiting.map((w: any) => w.guestId)).toEqual([dinner]);
    expect((await seatIt(manager, dinner, [t1])).status).toBe(200);
    expect((await list(manager, '2027-01-02')).bookings[0].outcome).toBe('seated');
  });

  test('are not for a waiter, who has the waitlist and sees which tables to keep back', async () => {
    const place = await world.restaurant();
    const [t1 = ''] = await place.add('T1');
    const waiter = await place.till('waiter');
    const soon = new Date(Date.now() + 3_600_000).toISOString();
    const booked = await add(place.owner, {
      name: 'Meera',
      phone: '9000012347',
      bookedFor: soon,
      tableIds: [t1],
      note: 'Birthday',
    });
    const status = async (method: string, path: string, body?: object) =>
      (await waiter.call(method, path, body)).status;

    const seen = await list(waiter);
    expect(seen.bookings).toEqual([]);
    expect(seen.upcoming).toMatchObject([{ guestId: booked, tableIds: [t1], hasPhone: false }]);
    expect(JSON.stringify(seen)).not.toMatch(/Meera|Birthday/);
    // Not a date written out: on that very day it would be today, which a waiter may see.
    const later = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
    expect(await status('GET', `/guests?day=${later}`)).toBe(403);
    const another = { id: randomUUID(), name: 'Dev', guests: 2, bookedFor: soon };
    expect(await status('POST', '/guests', another)).toBe(403);
    expect(await status('POST', `/guests/${booked}/arrive`)).toBe(403);
    for (const as of ['no_show', 'cancelled']) {
      expect(await status('POST', `/guests/${booked}/close`, { as })).toBe(403);
    }

    const walkIn = await add(waiter);
    expect(await status('POST', `/guests/${walkIn}/close`, { as: 'left' })).toBe(200);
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
