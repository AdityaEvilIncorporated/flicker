import { randomUUID } from 'node:crypto';
import { data } from '@flicker/db';
import { testDatabases, withClient } from '@flicker/db/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { createTestRestaurants } from '../activity/testing';
import type { Principal } from '../staff/access';
import {
  addCustomer,
  getCustomers,
  mountCustomers,
  setMessageConsent,
  showCustomerPhone,
} from './index';

// PIN checks are slow on purpose.
vi.setConfig({ testTimeout: 30_000 });

const cluster = testDatabases();
let world: ReturnType<typeof createTestRestaurants>;
beforeAll(() => {
  world = createTestRestaurants(cluster);
  mountCustomers(world.app, world);
});
afterAll(() => world.close());

type Sender = { send(method: string, path: string, body?: unknown): Promise<Response> };
type Body = Record<string, unknown> & { id: string; messages: Record<string, unknown> };
const call = async (who: Sender, method: string, path: string, body?: unknown) => {
  const res = await who.send(method, `/api/customers${path}`, body);
  return { status: res.status, body: (await res.json()) as Body };
};
const add = (who: Sender, input: { id?: string; name?: string; phone?: string }) =>
  call(who, 'POST', '', { id: randomUUID(), ...input });
const search = async (who: Sender, body: object = {}) => {
  const res = await call(who, 'POST', '/search', body);
  expect(res.status).toBe(200);
  return res.body as unknown as { customers: Body[]; total: number; next: string | null };
};
const names = async (who: Sender, text: string) =>
  (await search(who, { text })).customers.map((c) => c['name']);
const superuser = (sql: string, values: unknown[] = []) =>
  withClient(
    cluster.url('postgres', 'data'),
    async (c) => (await c.query<Record<string, unknown>>(sql, values)).rows,
  );
const logOf = async (recordId: string) =>
  (
    await superuser(`SELECT action, details FROM activity_log WHERE record_id = $1 ORDER BY at`, [
      recordId,
    ])
  ).map((r) => [r['action'], r['details']]);

let nextPhone = 9_000_010_000;
const newPhone = () => String(nextPhone++);

describe('one record per customer', () => {
  test('the same number is the same customer here, and somebody else at another restaurant', async () => {
    const a = await world.restaurant();
    const b = await world.restaurant();
    const phone = newPhone();
    const first = await add(a.owner, { name: 'Test One', phone });
    expect(first.status).toBe(201);
    expect(first.body).toEqual({
      id: first.body.id,
      name: 'Test One',
      hasPhone: true,
      messages: { agreed: false, since: null, outletId: null },
      existing: false,
    });
    const again = await add(a.owner, { name: 'Other Name', phone: `+91 ${phone}` });
    expect([again.status, again.body.id, again.body['name'], again.body['existing']]).toEqual([
      200,
      first.body.id,
      'Test One',
      true,
    ]);
    const other = await add(b.owner, { name: 'Test One', phone });
    expect([other.status, other.body['existing']]).toEqual([201, false]);
    expect(other.body.id).not.toBe(first.body.id);

    // Restaurant B cannot reach A's customer in any way.
    const { id } = first.body;
    for (const [method, path, body] of [
      ['GET', `/${id}`],
      ['POST', `/${id}/phone`],
      ['PATCH', `/${id}`, { name: 'Changed' }],
      ['POST', `/${id}/consent`, { agreed: true, outletId: b.outletId }],
      ['POST', `/${id}/delete`],
    ] as const) {
      expect((await call(b.owner, method, path, body)).status, `${method} ${path}`).toBe(404);
    }
    expect((await search(b.owner)).customers.map((c) => c.id)).toEqual([other.body.id]);
    expect((await call(a.owner, 'GET', `/${id}`)).body['name']).toBe('Test One');
  });

  test('a request sent twice, or twenty at once, adds one customer', async () => {
    const { owner } = await world.restaurant();
    const id = randomUUID();
    expect((await add(owner, { id, name: 'Test' })).status).toBe(201);
    const repeat = await add(owner, { id, name: 'Test' });
    expect([repeat.status, repeat.body['existing']]).toEqual([200, false]);
    expect(await logOf(id)).toEqual([['customer.added', {}]]);

    const phone = newPhone();
    const all = await Promise.all(
      Array.from({ length: 20 }, () => add(owner, { name: 'Test', phone })),
    );
    expect(new Set(all.map((r) => r.body.id)).size).toBe(1);
    expect(all.filter((r) => r.status === 201)).toHaveLength(1);
    expect((await search(owner)).total).toBe(2);
  });

  test('a number whose customer is deleted at that very moment is free for the next', async () => {
    const { owner, tenantId } = await world.restaurant();
    const phone = newPhone();
    const old = (await add(owner, { name: 'Old', phone })).body.id;
    const id = randomUUID();
    const actor: Principal = { kind: 'owner', tenantId, userId: randomUUID(), role: 'owner' };
    let inserts = 0;
    const result = await world.dataDb.withTenant({ tenantId }, (tx) => {
      /** The first insert meets the old number. The deletion is saved before anyone looks for it. */
      const deletedBetween = new Proxy(tx, {
        get(target, key) {
          if (key !== 'insert') return Reflect.get(target, key, target) as unknown;
          return (table: typeof data.customers) => {
            if (table !== data.customers) return target.insert(table);
            return {
              values: (row: typeof data.customers.$inferInsert) => ({
                onConflictDoNothing: () => ({
                  async returning() {
                    const rows = await target
                      .insert(table)
                      .values(row)
                      .onConflictDoNothing()
                      .returning();
                    if (++inserts === 1) {
                      expect(rows).toEqual([]);
                      expect((await call(owner, 'POST', `/${old}/delete`)).status).toBe(200);
                    }
                    return rows;
                  },
                }),
              }),
            };
          };
        },
      });
      return addCustomer(deletedBetween, actor, { id, name: 'New', phone });
    });
    expect(result).toMatchObject({ added: true, existing: false, customer: { id, name: 'New' } });
    expect(inserts).toBe(2);
    expect(await logOf(id)).toEqual([['customer.added', {}]]);
    expect((await search(owner, { text: phone })).customers.map((c) => c.id)).toEqual([id]);
  });

  test('a number cannot be moved onto another customer, also not at the same moment', async () => {
    const { owner } = await world.restaurant();
    const taken = newPhone();
    const one = (await add(owner, { name: 'One', phone: taken })).body.id;
    const two = (await add(owner, { name: 'Two' })).body.id;
    expect((await call(owner, 'PATCH', `/${two}`, { phone: taken })).status).toBe(409);
    const free = newPhone();
    const race = await Promise.all(
      [one, two].map((id) => call(owner, 'PATCH', `/${id}`, { phone: free })),
    );
    expect(race.map((r) => r.status).sort()).toEqual([200, 409]);
    // Neither a name nor a number would be left.
    expect((await call(owner, 'PATCH', `/${two}`, { name: null, phone: null })).status).toBe(400);
  });

  test('a deletion or a new number waits for a booking that is being saved, and neither fails', async () => {
    const { owner } = await world.restaurant();
    for (const [method, path, body] of [
      ['POST', '/delete', undefined],
      ['PATCH', '', { phone: newPhone() }],
    ] as const) {
      const { id } = (await add(owner, { name: 'Test', phone: newPhone() })).body;
      const status = await withClient(cluster.url('postgres', 'data'), async (c) => {
        await c.query(`SET statement_timeout = '10s'`);
        await c.query('BEGIN');
        // What saving a row about them takes first, and then what `holdCustomer` takes.
        await c.query('SELECT 1 FROM customers WHERE id = $1 FOR KEY SHARE', [id]);
        const change = owner.send(method, `/api/customers/${id}${path}`, body);
        await vi.waitFor(
          async () =>
            expect(
              await superuser(
                `SELECT 1 FROM pg_stat_activity
                  WHERE datname = current_database() AND wait_event_type = 'Lock'`,
              ),
            ).toHaveLength(1),
          { timeout: 5000 },
        );
        await c.query('SELECT 1 FROM customers WHERE id = $1 FOR SHARE', [id]);
        await c.query('COMMIT');
        return (await change).status;
      });
      expect(status, `${method} ${path}`).toBe(200);
    }
  });
});

test('search finds part of a name, only a whole number, and every page', async () => {
  const { owner } = await world.restaurant();
  const phone = newPhone();
  await add(owner, { name: 'Test Person', phone });
  await add(owner, { name: '50%_off' });
  await add(owner, { name: 'Third' });
  expect(await names(owner, 'PERS')).toEqual(['Test Person']);
  expect(await names(owner, `0${phone.slice(0, 5)} ${phone.slice(5)}`)).toEqual(['Test Person']);
  expect(await names(owner, phone.slice(0, 9))).toEqual([]);
  expect(await names(owner, '%')).toEqual(['50%_off']);
  expect(await names(owner, '')).toEqual(['Third', '50%_off', 'Test Person']);

  const first = await search(owner, { limit: 1 });
  expect([first.total, first.customers.map((c) => c['name'])]).toEqual([3, ['Third']]);
  // Deleting the last one seen must not end the list early.
  await call(owner, 'POST', `/${first.next}/delete`);
  const second = await search(owner, { limit: 1, after: first.next });
  expect(second.customers.map((c) => c['name'])).toEqual(['50%_off']);
  const last = await search(owner, { limit: 1, after: second.next });
  expect([last.next, last.customers.map((c) => c['name'])]).toEqual([null, ['Test Person']]);
});

describe('messages', () => {
  test('off at first, on with a date and place, and off again', async () => {
    const { owner, outletId, till } = await world.restaurant();
    const manager = await till('manager');
    const phone = newPhone();
    const { id } = (await add(manager, { name: 'Test', phone })).body;
    const consent = (who: Sender, body: object) => call(who, 'POST', `/${id}/consent`, body);

    const yes = await consent(manager, { agreed: true });
    expect(yes.body.messages).toMatchObject({ agreed: true, outletId });
    expect(Date.now() - Date.parse(String(yes.body.messages['since']))).toBeLessThan(60_000);
    // An owner at home can stop messages, but a yes needs a real place.
    expect((await consent(owner, { agreed: false })).body.messages).toMatchObject({
      agreed: false,
      outletId: null,
    });
    expect((await consent(owner, { agreed: true })).status).toBe(400);
    expect((await consent(owner, { agreed: true, outletId: randomUUID() })).status).toBe(409);
    expect((await consent(owner, { agreed: true, outletId })).status).toBe(200);
    expect((await logOf(id)).map(([action]) => action)).toEqual([
      'customer.added',
      'customer.messages_agreed',
      'customer.messages_stopped',
      'customer.messages_agreed',
    ]);

    // A yes was for the old number.
    const moved = await call(owner, 'PATCH', `/${id}`, { phone: newPhone() });
    expect(moved.body.messages).toMatchObject({ agreed: false });
    expect((await logOf(id)).at(-1)).toEqual([
      'customer.changed',
      { phoneChanged: true, messagesStopped: true },
    ]);
    // Nobody to send to.
    const nameOnly = (await add(owner, { name: 'No number' })).body.id;
    const refused = await call(manager, 'POST', `/${nameOnly}/consent`, { agreed: true });
    expect(refused.status).toBe(400);
  });

  test('an old yes sent again does not undo a newer no', async () => {
    const { tenantId, outletId, till, people } = await world.restaurant();
    const device = await till('manager');
    const actor: Principal = {
      kind: 'staff',
      tenantId,
      role: 'manager',
      staffId: people.manager,
      name: 'x',
      sessionId: randomUUID(),
      device: {
        tenantId,
        id: device.id,
        outletId,
        name: 'x',
        billSeries: 'A',
        idleLockMinutes: 5,
        kitchenScreen: false,
      },
    };
    const customerId = (await add(device, { phone: newPhone() })).body.id;
    const say = (id: string, agreed: boolean) =>
      world.dataDb.withTenant({ tenantId }, (tx) =>
        setMessageConsent(tx, actor, { id, customerId, agreed }),
      );
    const yes = randomUUID();
    expect((await say(yes, true)).messages.agreed).toBe(true);
    expect((await say(randomUUID(), false)).messages.agreed).toBe(false);
    expect((await say(yes, true)).messages.agreed).toBe(false);
    // An id that was used for something else is refused, not quietly dropped.
    await expect(say(yes, false)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await logOf(customerId)).toHaveLength(3);

    // A dock that forgot to check the right is stopped here.
    const cook = { ...actor, role: 'kitchen' } as const;
    await world.dataDb.withTenant({ tenantId }, async (tx) => {
      for (const work of [
        () => addCustomer(tx, cook, { id: randomUUID(), name: 'Test' }),
        () => setMessageConsent(tx, cook, { id: randomUUID(), customerId, agreed: false }),
        () => showCustomerPhone(tx, cook, customerId),
      ]) {
        await expect(work()).rejects.toMatchObject({ code: 'FORBIDDEN' });
      }
    });
  });
});

test('each role does only what it may', async () => {
  const { owner, till, byEmail, outletId } = await world.restaurant();
  const extra = async (role: 'cashier' | 'kitchen', pin: string) => {
    const staffId = randomUUID();
    await owner.send('POST', '/api/staff', { id: staffId, name: `The ${role}`, role, pin });
    const device = byEmail();
    await device.send('POST', '/api/devices', { id: randomUUID(), name: `Till ${role}`, outletId });
    expect((await device.send('POST', '/api/staff-session', { staffId, pin })).status).toBe(201);
    return device;
  };
  const people = {
    owner,
    manager: await till('manager'),
    cashier: await extra('cashier', '8264'),
    waiter: await till('waiter'),
    kitchen: await extra('kitchen', '9143'),
  };
  const phone = newPhone();
  const { id } = (await add(owner, { name: 'Test', phone })).body;
  const asks = {
    search: (who: Sender) => call(who, 'POST', '/search', {}),
    add: (who: Sender) => add(who, { name: 'New' }),
    open: (who: Sender) => call(who, 'GET', `/${id}`),
    consent: (who: Sender) => call(who, 'POST', `/${id}/consent`, { agreed: false }),
    phone: (who: Sender) => call(who, 'POST', `/${id}/phone`),
    change: (who: Sender) => call(who, 'PATCH', `/${id}`, { name: 'Test' }),
    // Each deletes a customer of their own.
    delete: async (who: Sender) =>
      call(who, 'POST', `/${(await add(owner, { name: 'Gone' })).body.id}/delete`),
  };
  const everything = Object.keys(asks);
  const allowed: Record<keyof typeof people, string[]> = {
    owner: everything,
    manager: everything,
    cashier: everything.filter((a) => a !== 'delete'),
    waiter: [],
    kitchen: [],
  };
  for (const [role, who] of Object.entries(people)) {
    for (const [name, ask] of Object.entries(asks)) {
      const ok = allowed[role as keyof typeof people].includes(name);
      const { status } = await ask(who);
      expect(status < 300 ? 'yes' : status, `${role}: ${name}`).toBe(ok ? 'yes' : 403);
    }
  }
  const stranger = { send: (m: string, p: string, b?: unknown) => noCookies(m, p, b) };
  for (const [name, ask] of Object.entries(asks)) {
    if (name === 'delete') continue;
    expect((await ask(stranger)).status, `nobody: ${name}`).toBe(401);
  }

  // Three people looked, and three looks are in the log. No answer but this one has the number.
  expect((await logOf(id)).filter(([a]) => a === 'customer.phone_shown')).toHaveLength(3);
  expect((await call(owner, 'POST', `/${id}/phone`)).body).toEqual({ phone: `+91${phone}` });
  for (const ask of [asks.search, asks.open, asks.consent, asks.change]) {
    expect(JSON.stringify((await ask(owner)).body)).not.toContain(phone);
  }
});
const noCookies = (method: string, path: string, body?: unknown) =>
  Promise.resolve(
    world.app.request(path, {
      method,
      headers: {
        origin: 'https://app.flicker.example.com',
        'x-record-id': (body as { id?: string } | undefined)?.id ?? randomUUID(),
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    }),
  );

test('deleting empties the record, keeps the id and cannot be undone by a repeat', async () => {
  const { owner, tenantId, outletId, userId } = await world.restaurant();
  const phone = newPhone();
  const input = { id: randomUUID(), name: 'Zubeda Testname', phone };
  const { id } = (await add(owner, input)).body;
  const secondAsk = randomUUID();
  for (let sent = 0; sent < 2; sent++) {
    const answer = await add(owner, { ...input, id: secondAsk });
    expect([answer.status, answer.body.id, answer.body['existing']]).toEqual([200, id, true]);
  }
  await call(owner, 'POST', `/${id}/consent`, { agreed: true, outletId });
  await call(owner, 'PATCH', `/${id}`, { name: 'Zubeda Testname b' });
  expect((await call(owner, 'POST', `/${id}/delete`)).status).toBe(200);
  expect((await call(owner, 'POST', `/${id}/delete`)).status).toBe(200);

  // No table of the restaurant has the name or number any more, the activity log included.
  const tables = await superuser(
    `SELECT table_name AS name FROM information_schema.columns
      WHERE table_schema = 'public' AND column_name = 'tenant_id'`,
  );
  expect(tables.length).toBeGreaterThan(5);
  for (const { name } of tables) {
    const [found] = await superuser(
      `SELECT count(*)::int AS n FROM "${String(name)}" AS r
        WHERE r::text ILIKE '%Zubeda%' OR r::text LIKE $1`,
      [`%${phone}%`],
    );
    expect(found, String(name)).toEqual({ n: 0 });
  }
  expect((await logOf(id)).filter(([a]) => a === 'customer.deleted')).toHaveLength(1);
  expect((await call(owner, 'GET', `/${id}`)).status).toBe(404);
  expect((await search(owner)).total).toBe(0);

  // The device sends its first request again: they stay deleted.
  expect((await add(owner, input)).status).toBe(404);
  // The same for a request that was answered with them, under an id of its own.
  expect((await add(owner, { ...input, id: secondAsk })).status).toBe(404);
  expect((await search(owner)).total).toBe(0);
  // They come back in person: a new record, without the old yes.
  const back = await add(owner, { name: 'Test', phone });
  expect(back.status).toBe(201);
  expect(back.body.messages['agreed']).toBe(false);

  // A dock that kept the id still gets an answer.
  const actor: Principal = { kind: 'owner', role: 'owner', tenantId, userId };
  await world.dataDb.withTenant({ tenantId }, async (tx) => {
    const refs = await getCustomers(tx, tenantId, [id, back.body.id, randomUUID()]);
    expect(refs.map((r) => [r.id, r.name, r.deleted]).sort()).toEqual(
      [
        [id, null, true],
        [back.body.id, 'Test', false],
      ].sort(),
    );
    expect(refs.find((r) => r.id === id)?.messages.agreed).toBe(false);
    expect(await showCustomerPhone(tx, actor, back.body.id)).toBe(`+91${phone}`);
    await expect(showCustomerPhone(tx, actor, id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    // Bad input from a dock is stopped before it reaches the database.
    await expect(addCustomer(tx, actor, { id: randomUUID(), phone: '12' })).rejects.toMatchObject({
      name: 'ZodError',
    });
  });
});

test('the app cannot remove a customer row or change an answer about messages', async () => {
  const { owner, tenantId, outletId } = await world.restaurant();
  const { id } = (await add(owner, { phone: newPhone() })).body;
  await call(owner, 'POST', `/${id}/consent`, { agreed: true, outletId });
  const denied = { cause: { code: '42501' } };
  const attempt = (work: Parameters<typeof world.dataDb.withTenant<unknown>>[1]) =>
    world.dataDb.withTenant({ tenantId }, work);
  await expect(
    attempt((tx) => tx.delete(data.customers).where(eq(data.customers.id, id))),
  ).rejects.toMatchObject(denied);
  await expect(
    attempt((tx) => tx.update(data.customerConsents).set({ agreed: false })),
  ).rejects.toMatchObject(denied);
  await expect(attempt((tx) => tx.delete(data.customerConsents))).rejects.toMatchObject(denied);
});

test('a clean-up also clears the number from the index', async () => {
  // Without the setting this fails only on a big table: Postgres skips the index for a few rows.
  const [table] = await superuser(`SELECT reloptions FROM pg_class WHERE relname = 'customers'`);
  expect(table?.['reloptions']).toEqual(
    expect.arrayContaining([
      'vacuum_index_cleanup=on',
      'autovacuum_vacuum_threshold=0',
      'autovacuum_vacuum_scale_factor=0',
    ]),
  );
});
