import { randomUUID } from 'node:crypto';
import { withClient } from '@flicker/db/testing';
import { answerCalls, defineDock, lockSittings } from '@flicker/dock-sdk';
import { tablesCalls, tablesEvents, type OrderView } from '@flicker/schemas';
import { sql } from 'drizzle-orm';
import { beforeAll, expect, test, vi } from 'vitest';
import { orderLine, ordersWorld, typed } from './world';

/**
 * A party's table is freed at the same moment as an order arrives for it. The pretend Tables keeps
 * its records in memory, where no lock can be tried, so this one keeps its sittings in the database
 * and frees them as D-019 says.
 */
vi.setConfig({ testTimeout: 60_000 });

const TABLE = randomUUID();
const tables = defineDock({
  manifest: {
    id: 'tables',
    number: 5,
    name: 'Tables',
    screens: [],
    tables: [],
    capabilities: { provides: [], requires: [] },
    requiresDocks: [],
    usesDocks: ['orders'],
    events: { sends: [...tablesEvents], consumes: [] },
    settings: {},
    setupQuestions: [],
    offline: { mode: 'none', qrSupported: false },
    behaviour: { alone: 'Sittings for a test.', whenOff: 'None.' },
  },
  registerRoutes: () => undefined,
  openItems: async () => [],
  offers: answerCalls(tablesCalls)({
    listTables: { staff: 'any_role', answer: () => Promise.reject(new Error('Not used')) },
    openSitting: { staff: 'any_role', answer: () => Promise.reject(new Error('Not used')) },
    openPractice: { staff: 'any_role', answer: () => Promise.reject(new Error('Not used')) },
    reportIssue: { staff: 'any_role', answer: () => Promise.reject(new Error('Not used')) },
    readSitting: {
      staff: 'any_role',
      async answer({ tx }, { by }) {
        if (by.kind !== 'sitting') throw new Error('Not used');
        const { rows } = await tx.execute<{ ended: boolean }>(
          sql`SELECT ended FROM test_sittings WHERE id = ${by.sittingId}`,
        );
        const [row] = rows;
        if (row === undefined) return { ok: false, refusal: { reason: 'not_found' } };
        const at = new Date(0).toISOString();
        return {
          ok: true,
          value: {
            sitting: {
              sittingId: by.sittingId,
              tables: [{ tableId: TABLE, name: 'T1' }],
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

const world = ordersWorld({ tables });
beforeAll(() =>
  withClient(world.cluster.url('postgres', 'data'), (c) =>
    c.query(`CREATE TABLE test_sittings (id uuid PRIMARY KEY, ended boolean NOT NULL DEFAULT false);
             GRANT SELECT, UPDATE ON test_sittings TO flicker_app`),
  ),
);
type Shop = Awaited<ReturnType<typeof world.restaurant>>;

const seat = async () => {
  const sittingId = randomUUID();
  await world.superuser(`INSERT INTO test_sittings (id) VALUES ($1)`, [sittingId]);
  return sittingId;
};
/** Frees the table. Something still open needs a manager, who is shown it first. */
const free = (shop: Shop, sittingId: string, manager?: (open: readonly OrderView[]) => void) =>
  world.db().withTenant(shop.session, async (tx) => {
    await lockSittings(tx, shop.session, [sittingId]);
    const open = await shop.ask({ kind: 'event' }, { tx, from: 'tables' }).listOpenOrders({
      sittingIds: [sittingId],
    });
    if (!open.ok) throw new Error('Orders did not answer');
    if (open.value.orders.length > 0 && manager === undefined) return 'kept';
    manager?.(open.value.orders);
    await tx.execute(sql`UPDATE test_sittings SET ended = true WHERE id = ${sittingId}`);
    return 'freed';
  });
const place = (sittingId: string) =>
  ({ kind: 'table', placeId: TABLE, name: 'T1', sittingId }) as const;
const linesOf = async (shop: Shop, sittingId: string) => {
  const [row] = await world.superuser<{ lines: number }>(
    `SELECT count(*)::int AS lines FROM dk_orders_lines l
       JOIN dk_orders_orders o ON o.tenant_id = l.tenant_id AND o.id = l.order_id
      WHERE o.tenant_id = $1 AND o.sitting_id = $2`,
    [shop.tenantId, sittingId],
  );
  return row?.lines;
};
/** Both at nearly the same moment. Freeing has less to do first, so it begins a little later. */
async function together(
  round: number,
  freeing: () => Promise<string>,
  sending: () => Promise<string>,
) {
  const later = new Promise((done) => setTimeout(done, round % 20));
  return Promise.all([later.then(freeing), sending()]);
}

test('an order arrives while the table is freed: one of them, never both', async () => {
  const shop = await world.restaurant();
  const seen = new Set<string>();
  for (let round = 0; round < 60; round++) {
    const sittingId = await seat();
    const [freed, ordered] = await together(
      round,
      () => free(shop, sittingId),
      async () => {
        const taken = await shop.ask({ kind: 'event' }).takeOrder({
          changeId: randomUUID(),
          orderId: randomUUID(),
          channel: 'dine_in',
          place: place(sittingId),
          note: null,
          lines: [orderLine(), orderLine()],
        });
        return taken.ok ? 'taken' : taken.refusal.reason;
      },
    );
    seen.add(`${freed} ${ordered}`);
    expect(await linesOf(shop, sittingId)).toBe(ordered === 'taken' ? 2 : 0);
  }
  expect([...seen].sort()).toEqual(['freed table_closed', 'kept taken']);
});

test('lines arrive while a manager frees the table: they saw every line, or it is refused', async () => {
  const shop = await world.restaurant(['tables']);
  const till = await shop.till();
  const seen = new Set<string>();
  for (let round = 0; round < 40; round++) {
    const sittingId = await seat();
    const orderId = randomUUID();
    await shop.ask().takeOrder({
      changeId: randomUUID(),
      orderId,
      channel: 'dine_in',
      place: place(sittingId),
      note: null,
      lines: [orderLine()],
    });
    let linesSeen = 0;
    const [freed, added] = await together(
      round,
      () =>
        free(shop, sittingId, (orders) => {
          linesSeen = orders.reduce((sum, o) => sum + o.lines.length, 0);
        }),
      async () => {
        const res = await till.call('POST', `/orders/${orderId}/lines`, {
          lines: [typed('Bun', 2_500)],
          totalPaise: 2_500,
        });
        return res.status === 200 ? 'added' : res.body.refusal.reason;
      },
    );
    seen.add(`${freed} ${added}`);
    expect(linesSeen).toBe(added === 'added' ? 2 : 1);
    expect(await linesOf(shop, sittingId)).toBe(linesSeen);
  }
  expect([...seen].sort()).toEqual(['freed added', 'freed table_closed']);
});
