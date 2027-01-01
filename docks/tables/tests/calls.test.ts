import { randomUUID } from 'node:crypto';
import { answerCalls, defineDock, lockSittings } from '@flicker/dock-sdk';
import { ordersCalls, recordId, tablesCalls, type OrderStage } from '@flicker/schemas';
import { readJson } from '@flicker/station';
import { withClient } from '@flicker/db/testing';
import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { z } from 'zod';
import { tablesWorld } from './world';

vi.setConfig({ testTimeout: 60_000 });

/**
 * As Orders does it: the order is a row in the same database, saved in the transaction that opened or
 * locked the sitting. The stand-in keeps orders in memory, where a race would prove nothing.
 */
const simpleOrders = defineDock({
  manifest: {
    id: 'orders',
    number: 2,
    name: 'Simple orders',
    screens: [],
    tables: [],
    capabilities: { provides: [], requires: [] },
    requiresDocks: [],
    usesDocks: ['tables'],
    events: { sends: [], consumes: [] },
    settings: {},
    setupQuestions: [],
    offline: { mode: 'none', qrSupported: false },
    behaviour: { alone: 'Keeps orders in tests.', whenOff: 'Stops.' },
  },
  registerRoutes(app, deps) {
    /** A diner's order for a sitting that is already there, or a waiter's for a table. */
    app.post('/take', async (c) => {
      const input = await readJson(
        c,
        z.strictObject({
          id: recordId,
          tableId: recordId,
          sittingId: recordId,
          known: z.boolean(),
          stage: z.string(),
        }),
      );
      const session = deps.getSession(c);
      const answer = await deps.dataDb.withTenant(session, async (tx) => {
        const tables = deps.callDock(c, 'tables', tablesCalls, tx);
        const { id, tableId, sittingId } = input;
        let place;
        if (input.known) {
          await lockSittings(tx, session, [sittingId]);
          const read = await tables.readSitting({ by: { kind: 'sitting', sittingId } });
          if (!read.ok || read.value.sitting === null) return 'not_found';
          if (read.value.sitting.endedAt !== null) return 'table_closed';
          place = read.value.sitting.sittingId;
        } else {
          const opened = await tables.openSitting({ changeId: id, sittingId, tableId });
          if (!opened.ok) return opened.refusal.reason;
          place = opened.value.sitting.sittingId;
        }
        await tx.execute(sql`INSERT INTO test_orders VALUES
          (${session.tenantId}, ${id}, ${place}, ${tableId}, ${input.stage})`);
        return place;
      });
      return c.json({ answer });
    });
  },
  openItems: async () => [],
  offers: answerCalls(ordersCalls)({
    takeOrder: { staff: 'orders.take', answer: () => Promise.reject(new Error('Not used')) },
    addLines: { staff: 'orders.take', answer: () => Promise.reject(new Error('Not used')) },
    cancelLine: { staff: 'orders.take', answer: () => Promise.reject(new Error('Not used')) },
    readOrder: { staff: 'orders.take', answer: () => Promise.reject(new Error('Not used')) },
    listSittingOrders: {
      staff: 'orders.take',
      answer: () => Promise.reject(new Error('Not used')),
    },
    markPaid: { staff: 'payments.collect', answer: () => Promise.reject(new Error('Not used')) },
    sumOrderDays: { staff: 'reports.view', answer: () => Promise.reject(new Error('Not used')) },
    sumOrderItems: { staff: 'reports.view', answer: () => Promise.reject(new Error('Not used')) },
    sumOrderHours: { staff: 'reports.view', answer: () => Promise.reject(new Error('Not used')) },
    listCancelledItems: {
      staff: 'reports.view',
      answer: () => Promise.reject(new Error('Not used')),
    },
    undoPaid: { staff: 'payments.collect', answer: () => Promise.reject(new Error('Not used')) },
    isTakingOrders: { staff: 'orders.take', answer: () => Promise.reject(new Error('Not used')) },
    listOpenOrders: {
      staff: 'orders.take',
      async answer({ tx, session }, { sittingIds }) {
        const { rows } = await tx.execute<{
          id: string;
          sitting_id: string;
          table_id: string;
          stage: OrderStage;
        }>(sql`SELECT * FROM test_orders WHERE tenant_id = ${session.tenantId}
                AND sitting_id = ANY (${`{${sittingIds.join(',')}}`}::uuid[])`);
        const line = {
          itemId: null,
          categoryId: null,
          name: 'Dosa',
          variantName: null,
          choices: [],
          parts: [],
          amount: { unit: 'piece' as const, count: 1 },
          unitPaise: 700,
          linePaise: 700,
          taxClass: null,
          note: null,
          course: null,
          hold: false,
          cancelled: null,
        };
        return {
          ok: true,
          value: {
            orders: rows.map((row) => ({
              orderId: row.id,
              channel: 'dine_in' as const,
              place: {
                kind: 'table' as const,
                placeId: row.table_id,
                name: 'T',
                sittingId: row.sitting_id,
              },
              stage: row.stage,
              token: null,
              markedPaid: false,
              note: null,
              placedAt: new Date().toISOString(),
              lines: [{ ...line, lineId: row.id }],
              totalPaise: 700,
            })),
          },
        };
      },
    },
  }),
});

const world = tablesWorld({ ordersDock: simpleOrders });
beforeAll(() =>
  withClient(world.cluster.url('postgres', 'data'), async (c) => {
    await c.query(`CREATE TABLE test_orders (tenant_id uuid, id uuid, sitting_id uuid,
                     table_id uuid, stage text)`);
    await c.query(`GRANT SELECT, INSERT ON test_orders TO flicker_app`);
  }),
);

type Place = Awaited<ReturnType<typeof world.restaurant>>;
async function take(
  place: Place,
  order: { tableId: string; sittingId: string; known: boolean; stage?: OrderStage },
): Promise<string> {
  const id = randomUUID();
  const body = { id, stage: 'accepted', ...order };
  const res = await place.owner.send('POST', '/api/docks/orders/take', body);
  expect(res.status, await res.clone().text()).toBe(200);
  return ((await res.json()) as { answer: string }).answer;
}
const ordersOn = (sittingId: string) =>
  world.superuser(`SELECT id FROM test_orders WHERE sitting_id = $1`, [sittingId]);

describe('a table freed at the moment an order arrives', () => {
  test('the accepted order holds the table, or is refused because the party left', async () => {
    const place = await world.restaurant(['orders']);
    const seen = { held: 0, closed: 0 };
    for (let round = 0; round < 40; round++) {
      const [tableId = ''] = await place.add(`K${round}`);
      const sittingId = await place.owner.seat([tableId]);
      const order = () => take(place, { tableId, sittingId, known: true });
      const leave = () => place.owner.free(sittingId);
      // Either may start first.
      const [answer, freed] =
        round % 2 === 0
          ? await Promise.all([order(), leave()])
          : await Promise.all([leave(), order()]).then(([f, o]) => [o, f] as const);
      const saved = await ordersOn(sittingId);
      if (answer === 'table_closed') {
        seen.closed++;
        expect(freed.status).toBe(200);
        expect(saved).toHaveLength(0);
        expect(await place.owner.state(tableId)).toBe('free');
      } else {
        seen.held++;
        expect(answer).toBe(sittingId);
        expect(freed.body.refusal).toEqual({ reason: 'unpaid', owedPaise: 700 });
        expect(saved).toHaveLength(1);
        expect(await place.owner.state(tableId)).toBe('seated');
      }
    }
    expect(seen.held + seen.closed).toBe(40);
  });

  test('both orders of events happen, each with its one result', async () => {
    const place = await world.restaurant(['orders']);
    const [a = '', b = ''] = await place.add('T1', 'T2');
    const [one, two] = [await place.owner.seat([a]), await place.owner.seat([b])];
    expect(await take(place, { tableId: a, sittingId: one, known: true })).toBe(one);
    expect((await place.owner.free(one)).status).toBe(409);
    expect((await place.owner.free(two)).status).toBe(200);
    expect(await take(place, { tableId: b, sittingId: two, known: true })).toBe('table_closed');
  });

  test('an order for the table itself lands on the party there, or starts a new one', async () => {
    const place = await world.restaurant(['orders']);
    for (let round = 0; round < 30; round++) {
      const [tableId = ''] = await place.add(`O${round}`);
      const old = await place.owner.seat([tableId]);
      const fresh = randomUUID();
      const [answer, freed] = await Promise.all([
        take(place, { tableId, sittingId: fresh, known: false }),
        place.owner.free(old),
      ]);
      expect([old, fresh]).toContain(answer);
      expect(freed.status).toBe(answer === old ? 409 : 200);
      // Never on a party that has left.
      expect((await place.owner.table(tableId)).sittingId).toBe(answer);
      expect(await ordersOn(answer)).toHaveLength(1);
    }
  });

  test('a waiting order does not hold the table', async () => {
    const place = await world.restaurant(['orders']);
    const [tableId = ''] = await place.add('T1');
    const sittingId = await place.owner.seat([tableId]);
    await take(place, { tableId, sittingId, known: true, stage: 'waiting' });
    expect(await place.owner.state(tableId)).toBe('new_order');
    expect((await place.owner.free(sittingId)).status).toBe(200);
  });
});

describe('what other docks may ask', () => {
  test('two first orders at one free table share one sitting', async () => {
    const place = await world.restaurant();
    for (let round = 0; round < 10; round++) {
      const [tableId = ''] = await place.add(`T${round}`);
      const open = () =>
        place.calls().openSitting({ changeId: randomUUID(), sittingId: randomUUID(), tableId });
      const answers = await Promise.all([open(), open(), open()]);
      const sittings = answers.map((a) => (a.ok ? a.value.sitting.sittingId : a.refusal.reason));
      expect(new Set(sittings).size).toBe(1);
      expect((await place.owner.table(tableId)).sittingId).toBe(sittings[0]);
    }
    expect(await place.events('tables.sitting.started')).toHaveLength(10);
  });

  test('openSitting: who may, what it answers, and its refusals', async () => {
    const place = await world.restaurant();
    const [a = '', b = ''] = await place.add('T1', 'T2');
    const ask = { changeId: randomUUID(), sittingId: randomUUID(), tableId: a };
    const visit = place.diner(randomUUID(), a);
    expect(await place.calls(visit).openSitting(ask)).toEqual({
      ok: false,
      refusal: { reason: 'not_allowed' },
    });
    const first = await place.calls(place.waiterCaller).openSitting(ask);
    expect(first).toMatchObject({
      ok: true,
      value: {
        sitting: {
          sittingId: ask.sittingId,
          tables: [{ tableId: a, name: 'T1' }],
          handlerStaffId: place.people.waiter,
          endedAt: null,
        },
      },
    });
    expect(await place.calls(place.waiterCaller).openSitting(ask)).toEqual(first);
    const reused = { ...ask, changeId: randomUUID(), tableId: b };
    expect(await place.calls().openSitting(reused)).toEqual({
      ok: false,
      refusal: { reason: 'id_used' },
    });
    expect(await place.owner.state(b)).toBe('free');
    const nowhere = { ...ask, changeId: randomUUID(), tableId: randomUUID() };
    expect(await place.calls().openSitting(nowhere)).toEqual({
      ok: false,
      refusal: { reason: 'not_found' },
    });
  });

  test('switched off, sittings stay readable and nothing starts', async () => {
    const place = await world.restaurant();
    const [tableId = ''] = await place.add('T1');
    const sittingId = await place.owner.seat([tableId]);
    const off = place.calls({ kind: 'event' }, 'off');
    expect(await off.readSitting({ by: { kind: 'table', tableId } })).toMatchObject({
      ok: true,
      value: { sitting: { sittingId } },
    });
    const refusal = { ok: false, refusal: { reason: 'not_available' } };
    expect(await off.listTables({})).toEqual(refusal);
    const ask = { changeId: randomUUID(), sittingId: randomUUID(), tableId };
    expect(await off.openSitting(ask)).toEqual(refusal);
  });

  test('listTables and readSitting tell free, taken and unknown tables apart', async () => {
    const place = await world.restaurant();
    const [a = '', b = ''] = await place.add('T1', 'T2');
    const sittingId = await place.owner.seat([b]);
    expect(await place.calls().listTables({})).toEqual({
      ok: true,
      value: {
        tables: [
          { tableId: a, name: 'T1', section: null, seats: 4, sittingId: null },
          { tableId: b, name: 'T2', section: null, seats: 4, sittingId },
        ],
      },
    });
    const at = (tableId: string) =>
      place.calls().readSitting({ by: { kind: 'table' as const, tableId } });
    expect(await at(a)).toEqual({ ok: true, value: { sitting: null } });
    expect(await at(randomUUID())).toEqual({ ok: false, refusal: { reason: 'not_found' } });
    // After they left, their sitting still answers.
    await place.owner.free(sittingId);
    const read = await place.calls().readSitting({ by: { kind: 'sitting', sittingId } });
    expect(read).toMatchObject({ ok: true, value: { sitting: { tables: [{ tableId: b }] } } });
    expect(read.ok && read.value.sitting?.endedAt).toBeTruthy();
  });

  test('a party that joins another at that moment is read as the one that goes on', async () => {
    const place = await world.restaurant();
    const [a = '', b = ''] = await place.add('T1', 'T2');
    for (let round = 0; round < 15; round++) {
      const [one, two] = [await place.owner.seat([a]), await place.owner.seat([b])];
      const by = { kind: 'sitting' as const, sittingId: one };
      const [, ...answers] = await Promise.all([
        place.owner.ok('POST', `/sittings/${one}/merge`, { into: two }),
        ...Array.from({ length: 8 }, async (_, i) => {
          await new Promise((resolve) => setTimeout(resolve, i * 2));
          return place.calls().readSitting({ by });
        }),
      ]);
      for (const answer of answers) {
        expect([one, two]).toContain(answer.ok && answer.value.sitting?.sittingId);
      }
      await place.owner.free(two);
    }
  });

  test('a problem reaches the party that goes on, and none that has left', async () => {
    const place = await world.restaurant();
    const [a = '', b = ''] = await place.add('T1', 'T2');
    const [one, two] = [await place.owner.seat([a]), await place.owner.seat([b])];
    await place.owner.ok('POST', `/sittings/${one}/merge`, { into: two });
    const report = (sittingId: string, issueId = randomUUID()) =>
      place.calls(place.diner(randomUUID(), a)).reportIssue({
        changeId: randomUUID(),
        issueId,
        sittingId,
        kind: 'wrong_item',
        orderId: null,
        lineId: null,
        note: 'No onions please',
      });
    const issueId = randomUUID();
    expect(await report(one, issueId)).toEqual({ ok: true, value: { issueId } });
    expect(await report(one, issueId)).toEqual({ ok: false, refusal: { reason: 'id_used' } });
    const { sittings } = await place.owner.floor();
    expect(sittings[0].issues).toMatchObject([{ issueId, kind: 'wrong_item' }]);
    expect(sittings[0].needsMe).toBe(true);
    expect(await place.events('tables.issue.reported')).toEqual([issueId]);
    await place.owner.free(two);
    const { sitting: ended } = await place.owner.ok('GET', `/sittings/${two}`);
    expect(ended.state).toBe('free');
    expect(ended.needsMe).toBe(false);
    expect(await report(one)).toEqual({ ok: false, refusal: { reason: 'table_closed' } });
    expect(await report(randomUUID())).toEqual({ ok: false, refusal: { reason: 'not_found' } });
  });
});

test('an unseated table is named only to its own diner', async () => {
  const one = await world.restaurant();
  const two = await world.restaurant();
  const [a = '', b = ''] = await one.add('T1', 'Secret T2');
  const [x = ''] = await two.add('Other T9');
  const ask = (p: typeof one, placeId: string, tableId: string, visitId?: string) =>
    p
      .calls(p.diner(randomUUID(), placeId))
      .readSitting({ by: { kind: 'table', tableId, ...(visitId && { visitId }) } });
  expect(await ask(one, a, a)).toEqual({ ok: true, value: { sitting: null, tableName: 'T1' } });
  expect(await ask(one, a, b)).toEqual({ ok: true, value: { sitting: null } });
  expect(await ask(one, a, b, randomUUID())).toEqual({ ok: true, value: { sitting: null } });
  expect(await ask(one, a, x)).toEqual({ ok: false, refusal: { reason: 'not_found' } });
  expect(await ask(one, x, x)).toEqual({ ok: false, refusal: { reason: 'not_found' } });
  expect(await one.calls().readSitting({ by: { kind: 'table', tableId: a } })).toEqual({
    ok: true,
    value: { sitting: null },
  });
});
