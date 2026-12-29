import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { MIGRATIONS, migrate, openDatabase, setup } from '@flicker/db';
import { startCluster, withClient } from '@flicker/db/testing';
import { defineDock, type DockManifest } from '@flicker/dock-sdk';
import { createLogger } from '@flicker/station';
import { createTestEmailAdapter } from '@flicker/station/auth';
import { tellScreens, tellVisits } from '@flicker/station/live';
import { codesForPlaces, confirmVisit, endVisits, openVisitsAt } from '@flicker/station/public';
import { startApi, type RunningApi } from '../src/start';

/**
 * Real server + throwaway Postgres for the T-060 Playwright live-updates test (2 staff devices and
 * 3 diner phones). Serves API on 3010 and a tiny test-control helper on 3011 (including /restart).
 */
const PORT = 3010;
const TEST_PORT = 3011;
const ORIGINS = ['http://localhost:4183', 'http://localhost:4184'];

const cluster = await startCluster();
await setup(cluster.url('provider', 'postgres'));
await migrate(cluster.url('flicker_owner', 'control'), MIGRATIONS.control);
await migrate(cluster.url('flicker_owner', 'data'), [MIGRATIONS.data]);

const baseManifest: Omit<DockManifest, 'id' | 'number' | 'name'> = {
  screens: ['board'],
  tables: [],
  capabilities: { provides: [], requires: [] },
  requiresDocks: [],
  events: { sends: [], consumes: [] },
  settings: {},
  setupQuestions: [],
  offline: { mode: 'none', qrSupported: false },
  behaviour: { alone: 'Works alone.', whenOff: 'Refuses changes.' },
};
const ordersManifest = {
  ...baseManifest,
  id: 'live-orders',
  number: 951,
  name: 'Live Orders',
} as const satisfies DockManifest;
const otherManifest = {
  ...baseManifest,
  id: 'live-other',
  number: 952,
  name: 'Live Other',
} as const satisfies DockManifest;

interface StaffItem {
  id: string;
  title: string;
  price: number;
  note: string;
}
interface CartItem {
  id: string;
  name: string;
  price: number;
  note: string;
}

const staffItems = new Map<string, StaffItem[]>();
const carts = new Map<string, { tenantId: string; placeId: string; items: CartItem[] }>();
const otherPings = new Map<string, number>();

const docks = [
  defineDock({
    manifest: ordersManifest,
    registerRoutes(app, deps) {
      app.get('/items', (c) => {
        const session = deps.getSession(c);
        return c.json({ items: staffItems.get(session.tenantId) ?? [] });
      });
      app.post('/items', async (c) => {
        const session = deps.getSession(c);
        const body = (await c.req.json()) as Partial<StaffItem>;
        const item: StaffItem = {
          id: body.id ?? randomUUID(),
          title: body.title ?? 'Item',
          price: body.price ?? 0,
          note: body.note ?? '',
        };
        const list = staffItems.get(session.tenantId) ?? [];
        list.push(item);
        staffItems.set(session.tenantId, list);
        tellScreens(session, ordersManifest, item.id);
        return c.json(item, 201);
      });
      app.post('/places/:placeId/code', async (c) => {
        const session = deps.getSession(c);
        const [code] = await deps.dataDb.withTenant(session, (tx) =>
          codesForPlaces(tx, session, [c.req.param('placeId')]),
        );
        return c.json(code, 201);
      });
      app.post('/places/:placeId/free', async (c) => {
        const session = deps.getSession(c);
        const ended = await deps.dataDb.withTenant(session, (tx) =>
          endVisits(tx, session, { placeId: c.req.param('placeId') }),
        );
        return c.json({ ended });
      });
      app.post('/visits/end', async (c) => {
        const session = deps.getSession(c);
        const body = (await c.req.json()) as { visitIds: string[] };
        const ended = await deps.dataDb.withTenant(session, (tx) =>
          endVisits(tx, session, { visitIds: body.visitIds }),
        );
        return c.json({ ended });
      });
    },
    registerDinerRoutes(app, deps) {
      app.get('/cart', (c) => {
        const visit = deps.getVisit(c);
        const cart = carts.get(visit.placeId);
        if (cart === undefined || cart.tenantId !== visit.tenantId) {
          return c.json({ placeId: visit.placeId, items: [] });
        }
        return c.json({ placeId: visit.placeId, items: cart.items });
      });
      app.post('/cart/add', async (c) => {
        const visit = deps.getVisit(c);
        const body = (await c.req.json()) as Partial<CartItem>;
        const item: CartItem = {
          id: body.id ?? randomUUID(),
          name: body.name ?? 'Dish',
          price: body.price ?? 0,
          note: body.note ?? '',
        };
        const visitIds = await deps.dataDb.withTenant(visit, async (tx) => {
          await confirmVisit(tx, visit);
          return openVisitsAt(tx, visit, [visit.placeId]);
        });
        const cart = carts.get(visit.placeId) ?? {
          tenantId: visit.tenantId,
          placeId: visit.placeId,
          items: [],
        };
        cart.items.push(item);
        carts.set(visit.placeId, cart);
        tellVisits(visit, ordersManifest, visit.placeId, visitIds);
        return c.json({ ok: true, item }, 201);
      });
    },
    openItems: async () => [],
  }),
  defineDock({
    manifest: otherManifest,
    registerRoutes(app, deps) {
      app.get('/ping', (c) => {
        const session = deps.getSession(c);
        return c.json({ count: otherPings.get(session.tenantId) ?? 0 });
      });
      app.post('/ping', (c) => {
        const session = deps.getSession(c);
        const count = (otherPings.get(session.tenantId) ?? 0) + 1;
        otherPings.set(session.tenantId, count);
        tellScreens(session, otherManifest, randomUUID());
        return c.json({ count }, 201);
      });
    },
    openItems: async () => [],
  }),
];

const emailAdapter = createTestEmailAdapter();
let api: RunningApi | undefined;

async function bootApi() {
  api = await startApi({
    urls: {
      control: cluster.url('flicker_app', 'control'),
      data: cluster.url('flicker_app', 'data'),
      auth: cluster.url('flicker_auth', 'control'),
      jobs: cluster.url('flicker_jobs', 'control'),
    },
    secret: 'unit-test-placeholder-only-value-not-real',
    baseUrl: ORIGINS[0] ?? 'http://localhost:4183',
    allowedOrigins: ORIGINS,
    allowLoopbackHttp: true,
    emailAdapter,
    logger: createLogger({ write: () => undefined }),
    port: PORT,
    docks,
  });
}

await bootApi();

async function addRestaurant() {
  const [tenantId, outletId, userId] = [randomUUID(), randomUUID(), randomUUID()];
  const email = `owner-${userId}@example.com`;
  await withClient(cluster.url('postgres', 'control'), async (c) => {
    await c.query(`INSERT INTO tenants (id, name, status) VALUES ($1, 'Live Cafe', 'active')`, [
      tenantId,
    ]);
    await c.query(
      `INSERT INTO auth_users (id, email, email_verified, name) VALUES ($1, $2, true, 'Owner')`,
      [userId, email],
    );
    await c.query(`INSERT INTO tenant_members (tenant_id, user_id) VALUES ($1, $2)`, [
      tenantId,
      userId,
    ]);
    for (const dockId of [ordersManifest.id, otherManifest.id]) {
      await c.query(
        `INSERT INTO tenant_docks (tenant_id, dock_id, approved, enabled)
         VALUES ($1, $2, true, true)`,
        [tenantId, dockId],
      );
    }
  });
  await withClient(cluster.url('postgres', 'data'), (c) =>
    c.query(`INSERT INTO outlets (tenant_id, id, name) VALUES ($1, $2, 'Main')`, [
      tenantId,
      outletId,
    ]),
  );
  return { tenantId, outletId, email };
}

const answers: Record<string, (url: URL) => Promise<unknown>> = {
  '/restaurant': addRestaurant,
  '/otp': async (url) => {
    const text = emailAdapter.lastFor(url.searchParams.get('email') ?? '')?.text ?? '';
    return /\b(\d{6})\b/.exec(text)?.[1] ?? null;
  },
  '/restart': async () => {
    await api?.stop();
    await bootApi();
    return { restarted: true };
  },
  '/seed-item': async (url) => {
    const tenantId = url.searchParams.get('tenantId') ?? '';
    const title = url.searchParams.get('title') ?? 'Gap item';
    const list = staffItems.get(tenantId) ?? [];
    list.push({ id: randomUUID(), title, price: 9900, note: 'secret note' });
    staffItems.set(tenantId, list);
    return { count: list.length };
  },
  '/seed-cart': async (url) => {
    const tenantId = url.searchParams.get('tenantId') ?? '';
    const placeId = url.searchParams.get('placeId') ?? '';
    const name = url.searchParams.get('name') ?? 'Gap dish';
    const cart = carts.get(placeId) ?? { tenantId, placeId, items: [] };
    cart.items.push({ id: randomUUID(), name, price: 12000, note: 'gap note' });
    carts.set(placeId, cart);
    return { count: cart.items.length };
  },
  '/db-check': async () => {
    const db = openDatabase(cluster.url('flicker_app', 'data'), { max: 1 });
    await db.close();
    return { ok: true };
  },
};

const helper = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const answer = answers[url.pathname];
  if (answer === undefined) return void res.writeHead(404).end();
  answer(url).then(
    (body) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body)),
    () => res.writeHead(500).end(),
  );
});
helper.listen(TEST_PORT, '127.0.0.1');

let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  helper.close();
  await api?.stop();
  await cluster.stop();
  process.exit(0);
}
process.on('SIGINT', () => void stop());
process.on('SIGTERM', () => void stop());
