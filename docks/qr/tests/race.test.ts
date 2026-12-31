import { randomUUID } from 'node:crypto';
import { withClient } from '@flicker/db/testing';
import {
  answerCalls,
  createDockCalls,
  defineDock,
  lockSittings,
  oneTransactionAtATime,
} from '@flicker/dock-sdk';
import { qrCalls, tablesCalls, tablesEvents } from '@flicker/schemas';
import { sample } from '@flicker/schemas/testing';
import { sql } from 'drizzle-orm';
import { beforeAll, expect, test, vi } from 'vitest';
import { recordVisitLink } from '../api/cart';
import { qrWorld } from './world';

/**
 * D-019 lock-ordering race tests: freeing a sitting vs accepting or auto-accepting an order at the
 * same moment must never deadlock or leave both succeeding inconsistently.
 */
vi.setConfig({ testTimeout: 60_000 });

const TABLE = randomUUID();
const tablesDock = defineDock({
  manifest: {
    id: 'tables',
    number: 5,
    name: 'Tables',
    screens: [],
    tables: [],
    capabilities: { provides: [], requires: [] },
    requiresDocks: [],
    usesDocks: ['qr'],
    events: { sends: [...tablesEvents], consumes: [] },
    settings: {},
    setupQuestions: [],
    offline: { mode: 'none', qrSupported: false },
    behaviour: { alone: 'DB-backed sittings for D-019 race tests.', whenOff: 'None.' },
  },
  registerRoutes: () => undefined,
  openItems: async () => [],
  offers: answerCalls(tablesCalls)({
    listTables: {
      staff: 'orders.take',
      async answer() {
        return {
          ok: true,
          value: {
            tables: [{ tableId: TABLE, name: 'T-Race', section: null, seats: 4, sittingId: null }],
          },
        };
      },
    },
    openSitting: {
      staff: 'orders.take',
      async answer({ tx, session }, { sittingId, tableId }) {
        await lockSittings(tx, session, [sittingId]);
        const at = new Date().toISOString();
        await tx.execute(
          sql`INSERT INTO qr_test_sittings (id, table_id, ended) VALUES (${sittingId}::uuid, ${tableId}::uuid, false) ON CONFLICT (id) DO NOTHING`,
        );
        return {
          ok: true,
          value: {
            sitting: {
              sittingId,
              tables: [{ tableId, name: 'T-Race' }],
              mergedSittingIds: [],
              startedAt: at,
              endedAt: null,
              handlerStaffId: null,
            },
          },
        };
      },
    },
    openPractice: { staff: 'any_role', answer: () => Promise.reject(new Error('Not used')) },
    reportIssue: { staff: 'any_role', answer: () => Promise.reject(new Error('Not used')) },
    readSitting: {
      staff: 'orders.take',
      async answer({ tx }, { by }) {
        const query =
          by.kind === 'sitting'
            ? sql`SELECT id, table_id, ended FROM qr_test_sittings WHERE id = ${by.sittingId}::uuid`
            : sql`SELECT id, table_id, ended FROM qr_test_sittings WHERE table_id = ${by.tableId}::uuid AND ended = false ORDER BY id LIMIT 1`;
        const { rows } = await tx.execute<{ id: string; table_id: string; ended: boolean }>(query);
        const [row] = rows;
        if (row === undefined) {
          return by.kind === 'sitting'
            ? { ok: false, refusal: { reason: 'not_found' } }
            : { ok: true, value: { sitting: null } };
        }
        const at = new Date(0).toISOString();
        return {
          ok: true,
          value: {
            sitting: {
              sittingId: row.id,
              tables: [{ tableId: row.table_id, name: 'T-Race' }],
              mergedSittingIds: [],
              startedAt: at,
              endedAt: row.ended ? at : null,
              handlerStaffId: null,
            },
          },
        };
      },
    },
  }),
});

const world = qrWorld({ tablesDock });

beforeAll(() =>
  withClient(world.cluster.url('postgres', 'data'), (c) =>
    c.query(`CREATE TABLE qr_test_sittings (id uuid PRIMARY KEY, table_id uuid NOT NULL, ended boolean NOT NULL DEFAULT false);
             GRANT SELECT, INSERT, UPDATE ON qr_test_sittings TO flicker_app`),
  ),
);

const dosa = () => ({
  lineId: randomUUID(),
  itemId: sample.dosa,
  variantId: null,
  choices: [],
  amount: { unit: 'piece' as const, count: 1 },
  note: null,
});

async function together<A, B>(round: number, first: () => Promise<A>, second: () => Promise<B>) {
  const later = new Promise((resolve) => setTimeout(resolve, round % 15));
  return Promise.all([later.then(first), second()]);
}

test('local spot free vs accept/auto-accept obeys D-019 without deadlocks', async () => {
  const shop = await world.restaurant(['menu']);
  await shop.setting('acceptMode', 'first_order');
  const waiter = await shop.till('waiter');
  const manager = await shop.till('manager');
  const seen = new Set<string>();

  for (let round = 0; round < 20; round++) {
    const place = await shop.createPlace('room', `Race Room ${round}`);
    const phone = await shop.phone().openVisit(place.code);

    // Seed and accept first order so sitting exists and subsequent sends auto-accept.
    await phone.ok('POST', '/cart/items', { item: dosa() });
    const o1 = randomUUID();
    await phone.ok('POST', '/cart/send', { orderId: o1 });
    await waiter.ok('POST', `/orders/${o1}/accept`, {});
    await waiter.ok('POST', `/orders/${o1}/mark-paid`, {});
    await waiter.ok('PATCH', `/orders/${o1}/stage`, { stage: 'served' });

    // Prepare a second order in the cart.
    await phone.ok('POST', '/cart/items', { item: dosa() });
    const o2 = randomUUID();

    // Without confirm: true, freeing sees o2 and returns 409 open_orders if o2 committed first.
    const [freeRes, sendRes] = await together(
      round,
      () => manager.call('POST', `/places/${place.placeId}/free`, {}),
      () => phone.call('POST', '/cart/send', { orderId: o2 }),
    );

    const freeWon = freeRes.status === 200;
    const sendWon = sendRes.status === 201;
    if (freeWon && !sendWon) {
      expect([401, 409]).toContain(sendRes.status);
      if (sendRes.status === 409) expect(sendRes.body.reason).toBe('table_closed');
      seen.add('free_first');
    } else if (sendWon && freeRes.status === 409) {
      expect(freeRes.body.reason).toBe('open_orders');
      seen.add('order_first_blocked_free');
    } else {
      throw new Error(
        `Unexpected outcome round ${round}: free=${freeRes.status}/${JSON.stringify(freeRes.body)} send=${sendRes.status}/${JSON.stringify(sendRes.body)}`,
      );
    }
  }
  expect(seen.size).toBeGreaterThanOrEqual(1);
});

test('Tables sitting free vs accepting an order refuses ended sitting as table_closed (D-019)', async () => {
  const shop = await world.restaurant(['menu', 'tables']);
  const waiter = await shop.till('waiter');
  const seen = new Set<string>();
  const session = { tenantId: shop.tenantId };
  const calls = createDockCalls(world.docks);
  const db = oneTransactionAtATime(world.db());

  for (let round = 0; round < 20; round++) {
    const sittingId = randomUUID();
    await world.superuser(
      `INSERT INTO qr_test_sittings (id, table_id, ended) VALUES ($1, $2, false)`,
      [sittingId, TABLE],
    );
    const { codes } = await shop.owner.ok('POST', '/places/codes', { placeIds: [TABLE] });
    const phone = await shop.phone().openVisit(codes[0].code);
    await phone.ok('POST', '/cart/items', { item: dosa() });
    const orderId = randomUUID();
    await phone.ok('POST', '/cart/send', { orderId });

    // Free sitting under lockSittings (same contract as real Tables dock) while waiter accepts.
    const freeSitting = () =>
      db.withTenant(session, async (tx) => {
        await lockSittings(tx, session, [sittingId]);
        const open = await calls
          .from('caller', {
            session,
            states: { qr: 'on', caller: 'on' },
            caller: { kind: 'event' },
            tx,
          })('qr', qrCalls)
          .listOpen({ sittingIds: [sittingId], placeIds: [] });
        // Only accepted unpaid kept orders block freeing.
        if (open.ok && open.value.keptOrders.length > 0) return 'kept_open';
        await tx.execute(
          sql`UPDATE qr_test_sittings SET ended = true WHERE id = ${sittingId}::uuid`,
        );
        return 'freed';
      });

    const [freeOut, acceptRes] = await together(round, freeSitting, () =>
      waiter.call('POST', `/orders/${orderId}/accept`, {}),
    );

    if (freeOut === 'freed') {
      expect(acceptRes.status).toBe(409);
      expect(acceptRes.body.reason).toBe('table_closed');
      seen.add('freed_table_closed');
    } else {
      expect(freeOut).toBe('kept_open');
      expect(acceptRes.status).toBe(200);
      seen.add('accepted_kept_open');
    }
    // Reset table between rounds so the next round sees only its own sitting.
    await world.superuser(`UPDATE qr_test_sittings SET ended = true WHERE id = $1`, [sittingId]);
  }
  expect(seen.size).toBeGreaterThanOrEqual(1);
});

test('a diner who says no while staff confirm: one clear answer, and both see the same', async () => {
  const shop = await world.restaurant(['menu']);
  const waiter = await shop.till('waiter');
  const seen = new Set<string>();
  for (let round = 0; round < 20; round++) {
    const place = await shop.createPlace('room', `Change Room ${round}`);
    const phone = await shop.phone().openVisit(place.code);
    const item = dosa();
    await phone.ok('POST', '/cart/items', { item });
    const orderId = randomUUID();
    await phone.ok('POST', '/cart/send', { orderId });
    const id = randomUUID();
    const path = `/orders/${orderId}/changes`;
    await waiter.ok('POST', path, {
      id,
      kind: 'edit',
      items: [{ ...item, amount: { unit: 'piece', count: 2 } }],
    });

    const [no, yes] = await (round % 2 === 0
      ? together(
          round,
          () => phone.call('POST', `${path}/${id}/decline`),
          () => waiter.call('POST', `${path}/${id}/confirm`),
        )
      : together(
          round,
          () => waiter.call('POST', `${path}/${id}/confirm`),
          () => phone.call('POST', `${path}/${id}/decline`),
        ).then(([a, b]) => [b, a] as const));

    expect([no.status, yes.status].sort()).toEqual([200, 409]);
    const confirmed = yes.status === 200;
    const loser = confirmed ? no : yes;
    expect(loser.body).toMatchObject({
      reason: 'already_decided',
      decision: confirmed ? 'confirmed_at_table' : 'declined',
    });
    const { order, history } = await waiter.ok('GET', `/orders/${orderId}`);
    expect(order.lines).toHaveLength(1);
    expect(order.lines[0].amount.count).toBe(confirmed ? 2 : 1);
    expect(order.totalPaise).toBe(order.lines[0].linePaise);
    expect(history).toHaveLength(3);
    const [theirs] = (await phone.ok('GET', '/orders')).orders;
    expect(theirs.totalPaise).toBe(order.totalPaise);
    expect(theirs.changes[0].status).toBe(order.changes[0].status);
    seen.add(confirmed ? 'confirmed' : 'declined');
  }
  expect(seen.size).toBe(2);
});

test('a phone that loads the menu and its table at once is noted once, and never refused', async () => {
  const shop = await world.restaurant(['menu']);
  const { tenantId } = shop;
  // Many tries, because the two have to meet within a fraction of a millisecond.
  for (let round = 0; round < 400; round++) {
    const visit = { tenantId, visitId: randomUUID(), placeId: randomUUID() };
    await Promise.all(
      Array.from({ length: 5 }, () =>
        world.db().withTenant({ tenantId }, (tx) => recordVisitLink(tx, visit, null, null)),
      ),
    );
  }
  const [{ n } = { n: 0 }] = await world.superuser<{ n: number }>(
    'SELECT count(*)::int AS n FROM dk_qr_visit_links WHERE tenant_id = $1',
    [tenantId],
  );
  expect(n).toBe(400);
});
