import { randomUUID } from 'node:crypto';
import { testDatabases, withClient } from '@flicker/db/testing';
import { defineDock, type DockManifest } from '@flicker/dock-sdk';
import { AppError, createLogger } from '@flicker/station';
import { createTestEmailAdapter } from '@flicker/station/auth';
import { defineEventConsumer, sendEvent, type EventConsumer } from '@flicker/station/events';
import { sql } from 'drizzle-orm';
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { startApi, type RunningApi, type StartOptions } from './start';

const cluster = testDatabases();
const ORIGIN = 'https://app.flicker.example.com';
const TENANT_A = '11111111-1111-4111-8111-111111111111';
const TENANT_B = '22222222-2222-4222-8222-222222222222';

const OWNERS = [
  [TENANT_A, 'owner-a@example.com'],
  [TENANT_B, 'owner-b@example.com'],
] as const;

/** Two made-up docks. Neither knows the other: they share only the name of an event. */
const common: Omit<DockManifest, 'id' | 'number' | 'name' | 'tables' | 'events'> = {
  screens: [],
  capabilities: { provides: [], requires: [] },
  requiresDocks: [],
  settings: {},
  setupQuestions: [],
  offline: { mode: 'none', qrSupported: false },
  behaviour: { alone: 'Works alone.', whenOff: 'Refuses changes.' },
};
const orderManifest = {
  ...common,
  id: 'test-orders',
  number: 901,
  name: 'Test Orders',
  tables: ['dk_test_orders_orders'],
  events: { sends: ['test-orders.order.created'], consumes: [] },
} as const satisfies DockManifest;
const ticketManifest = {
  ...common,
  id: 'test-tickets',
  number: 902,
  name: 'Test Tickets',
  tables: ['dk_test_tickets_tickets'],
  events: { sends: [], consumes: ['test-orders.order.created'] },
} as const satisfies DockManifest;

const orderDock = defineDock({
  manifest: orderManifest,
  registerRoutes(app, deps) {
    app.post('/orders', async (c) => {
      const session = deps.getSession(c);
      const id = c.get('recordId');
      if (id === undefined) throw new AppError('RECORD_ID_REQUIRED');
      await deps.dataDb.withTenant(session, async (tx) => {
        await tx.execute(
          sql`INSERT INTO dk_test_orders_orders (tenant_id, id) VALUES (${session.tenantId}, ${id})
              ON CONFLICT DO NOTHING`,
        );
        await sendEvent(tx, session, orderManifest, {
          type: 'test-orders.order.created',
          recordId: id,
          changeId: id,
        });
      });
      return c.json({ id }, 201);
    });
  },
  openItems: async () => [],
});
const ticketDock = defineDock({
  manifest: ticketManifest,
  registerRoutes(app, deps) {
    app.get('/tickets', async (c) => {
      const { rows } = await deps.dataDb.withTenant(deps.getSession(c), (tx) =>
        tx.execute<{ order_id: string }>(sql`SELECT order_id FROM dk_test_tickets_tickets`),
      );
      return c.json({ orders: rows.map((r) => r.order_id) });
    });
  },
  openItems: async () => [],
});
/** Its table has no unique order, so handling an event twice would show as two tickets. */
const tickets = defineEventConsumer(ticketManifest, {
  'test-orders.order.created': async ({ tx, session, event, mayBegin }) => {
    if (!mayBegin) return;
    await tx.execute(
      sql`INSERT INTO dk_test_tickets_tickets (tenant_id, id, order_id)
          VALUES (${session.tenantId}, ${randomUUID()}, ${event.recordId})`,
    );
  },
});
const brokenTickets = defineEventConsumer(ticketManifest, {
  'test-orders.order.created': async () => {
    throw new Error('broken');
  },
});

const emailAdapter = createTestEmailAdapter();
let api: RunningApi | undefined;

async function start(
  consumer: EventConsumer = tickets,
  eventTiming: StartOptions['eventTiming'] = { sweepMs: 50, retryDelayMs: () => 50 },
): Promise<void> {
  api = await startApi({
    urls: {
      control: cluster.url('flicker_app', 'control'),
      data: cluster.url('flicker_app', 'data'),
      auth: cluster.url('flicker_auth', 'control'),
      jobs: cluster.url('flicker_jobs', 'control'),
    },
    secret: 'unit-test-placeholder-only-value-not-real',
    baseUrl: ORIGIN,
    allowedOrigins: [ORIGIN],
    emailAdapter,
    logger: createLogger({ write: () => undefined }),
    port: 0,
    docks: [orderDock, ticketDock],
    eventConsumers: [consumer],
    eventTiming,
  });
}

/** The cookies of each restaurant's owner. */
const signedIn = new Map<string, string>();
const headers = (tenantId: string) => ({ origin: ORIGIN, cookie: signedIn.get(tenantId) ?? '' });

/** The real sign-in: a code by email, then the restaurant. */
async function signIn(tenantId: string, email: string): Promise<void> {
  const jar = new Map<string, string>();
  const post = async (path: string, body: Record<string, string>) => {
    const res = await fetch(`http://127.0.0.1:${api?.port}/api/auth/${path}`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        'content-type': 'application/json',
        cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '),
      },
      body: JSON.stringify(body),
    });
    expect(res.status).toBe(200);
    for (const header of res.headers.getSetCookie()) {
      const [, name = '', value = ''] = /^([^=]+)=([^;]*)/.exec(header) ?? [];
      jar.set(name, value);
    }
  };
  await post('email-otp/send', { email });
  const otp = await vi.waitFor(() => {
    const code = /\b(\d{6})\b/.exec(emailAdapter.lastFor(email)?.text ?? '')?.[1];
    if (code === undefined) throw new Error('No code yet');
    return code;
  });
  await post('email-otp/verify', { email, otp });
  await post('select-tenant', { tenantId });
  signedIn.set(tenantId, [...jar].map(([k, v]) => `${k}=${v}`).join('; '));
}

async function order(tenantId: string, id: string = randomUUID()): Promise<string> {
  const res = await fetch(`http://127.0.0.1:${api?.port}/api/docks/test-orders/orders`, {
    method: 'POST',
    headers: { ...headers(tenantId), 'x-record-id': id },
  });
  expect(res.status).toBe(201);
  return id;
}

async function ticketsOf(tenantId: string): Promise<string[]> {
  const res = await fetch(`http://127.0.0.1:${api?.port}/api/docks/test-tickets/tickets`, {
    headers: headers(tenantId),
  });
  expect(res.status).toBe(200);
  return ((await res.json()) as { orders: string[] }).orders;
}

const switchTickets = (enabled: boolean, stopped = false) =>
  withClient(cluster.url('postgres', 'control'), async (c) => {
    await c.query(`UPDATE tenant_docks SET enabled = $1 WHERE dock_id = 'test-tickets'`, [enabled]);
    await c.query(
      `UPDATE dock_controls SET emergency_stopped = $1 WHERE dock_id = 'test-tickets'`,
      [stopped],
    );
  });

const eventually = (check: () => Promise<void>) => vi.waitFor(check, { timeout: 5_000 });
const settle = () => new Promise((resolve) => setTimeout(resolve, 300));

beforeAll(async () => {
  await withClient(cluster.url('postgres', 'control'), async (c) => {
    await c.query(
      `INSERT INTO tenants (id, name, status) VALUES ($1, 'Cafe A', 'active'), ($2, 'Cafe B', 'active')`,
      [TENANT_A, TENANT_B],
    );
    for (const [tenantId, email] of OWNERS) {
      const { rows } = await c.query<{ id: string }>(
        `INSERT INTO auth_users (id, email, email_verified, name)
         VALUES (gen_random_uuid(), $1, true, 'Owner') RETURNING id`,
        [email],
      );
      await c.query(`INSERT INTO tenant_members (tenant_id, user_id) VALUES ($1, $2)`, [
        tenantId,
        rows[0]?.id,
      ]);
    }
    for (const dock of ['test-orders', 'test-tickets']) {
      await c.query(`INSERT INTO dock_controls (dock_id) VALUES ($1)`, [dock]);
      await c.query(
        `INSERT INTO tenant_docks (tenant_id, dock_id, approved, enabled)
         VALUES ($1, $3, true, true), ($2, $3, true, true)`,
        [TENANT_A, TENANT_B, dock],
      );
    }
  });
  await withClient(cluster.url('flicker_owner', 'data'), (c) =>
    c.query(`
      CREATE TABLE dk_test_orders_orders (
        tenant_id uuid NOT NULL, id uuid NOT NULL, PRIMARY KEY (tenant_id, id));
      SELECT app.protect('dk_test_orders_orders');
      GRANT SELECT, INSERT ON dk_test_orders_orders TO flicker_app;
      CREATE TABLE dk_test_tickets_tickets (
        tenant_id uuid NOT NULL, id uuid NOT NULL, order_id uuid NOT NULL,
        PRIMARY KEY (tenant_id, id));
      SELECT app.protect('dk_test_tickets_tickets');
      GRANT SELECT, INSERT ON dk_test_tickets_tickets TO flicker_app;`),
  );
  await start();
  for (const [tenantId, email] of OWNERS) await signIn(tenantId, email);
  await api?.stop();
});

afterEach(async () => {
  await api?.stop();
  api = undefined;
  await switchTickets(true);
});

describe('messages between docks on the running server', () => {
  test('an order from one dock becomes a ticket in another, for that restaurant only', async () => {
    // No sweep finds it in this time, so the request itself must have woken the dispatcher.
    await start(tickets, { sweepMs: 60_000 });
    const id = await order(TENANT_A);
    await eventually(async () => expect(await ticketsOf(TENANT_A)).toEqual([id]));
    expect(await ticketsOf(TENANT_B)).toEqual([]);
  });

  test('the same order sent again, before and after a restart, is one ticket', async () => {
    await start();
    const id = randomUUID();
    await Promise.all([order(TENANT_B, id), order(TENANT_B, id), order(TENANT_B, id)]);
    await eventually(async () => expect(await ticketsOf(TENANT_B)).toEqual([id]));
    await order(TENANT_B, id);
    expect(await api?.stop()).toBe(true);
    await start();
    await order(TENANT_B, id);
    await settle();
    expect(await ticketsOf(TENANT_B)).toEqual([id]);
  });

  test('what a failing dock could not take arrives after a restart', async () => {
    await start(brokenTickets);
    const before = await ticketsOf(TENANT_A);
    const id = await order(TENANT_A);
    await settle();
    expect(await ticketsOf(TENANT_A)).toEqual(before);
    expect(await api?.stop()).toBe(true);

    await start();
    await eventually(async () =>
      expect((await ticketsOf(TENANT_A)).sort()).toEqual([...before, id].sort()),
    );
  });

  test('orders work while the other dock is off or stopped; only a stop keeps messages', async () => {
    await start();
    const before = await ticketsOf(TENANT_A);
    await switchTickets(false);
    await order(TENANT_A);
    await settle();
    await switchTickets(true, true);
    const kept = await order(TENANT_A);
    await settle();
    expect(await ticketsOf(TENANT_A)).toEqual(before);
    await switchTickets(true);
    await eventually(async () =>
      expect((await ticketsOf(TENANT_A)).sort()).toEqual([...before, kept].sort()),
    );
    await settle();
    expect(await ticketsOf(TENANT_A)).toHaveLength(before.length + 1);
  });

  test('a read-only dock begins nothing new, but takes what was sent before', async () => {
    await start();
    const before = await ticketsOf(TENANT_A);
    const readOnly = (since: string | null) =>
      withClient(cluster.url('postgres', 'control'), (c) =>
        c.query(
          `UPDATE tenant_docks SET trial_ends_at = $1 WHERE dock_id = 'test-tickets' AND tenant_id = $2`,
          [since, TENANT_A],
        ),
      );
    // Stopped, so the message waits until after the dock became read-only.
    await switchTickets(true, true);
    const early = await order(TENANT_A);
    await settle();
    const since = new Date();
    await readOnly(since.toISOString());
    // Made without internet before that moment, and arrived after it.
    const offline = await order(TENANT_A);
    await withClient(cluster.url('postgres', 'data'), async (c) => {
      await c.query(`SET session_replication_role = replica`);
      await c.query(
        `INSERT INTO sync_records (tenant_id, id, kind, device_id, made_at, received_at, status, fingerprint)
         VALUES ($1, $2, 'test-orders.order.add', gen_random_uuid(), $3, now(), 'saved', 'test')`,
        [TENANT_A, offline, new Date(since.getTime() - 60_000)],
      );
    });
    const [late, elsewhere] = [await order(TENANT_A), await order(TENANT_B)];
    await switchTickets(true);
    await eventually(async () => expect(await ticketsOf(TENANT_B)).toContain(elsewhere));
    await eventually(async () =>
      expect(await ticketsOf(TENANT_A)).toEqual(expect.arrayContaining([early, offline])),
    );
    await settle();
    expect(await ticketsOf(TENANT_A)).not.toContain(late);
    expect(await ticketsOf(TENANT_A)).toHaveLength(before.length + 2);
    await readOnly(null);
  });

  test('a dock that listens without a handler stops the server from starting', async () => {
    const options = { sweepMs: 50 };
    await expect(start({ dockId: 'test-tickets', handlers: new Map() }, options)).rejects.toThrow(
      'has no handler',
    );
    await expect(start({ dockId: 'elsewhere', handlers: new Map() }, options)).rejects.toThrow();
  });
});
