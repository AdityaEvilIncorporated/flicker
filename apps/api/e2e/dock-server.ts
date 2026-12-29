import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { MIGRATIONS, migrate, setup } from '@flicker/db';
import { startCluster, withClient } from '@flicker/db/testing';
import { helloDock } from '@flicker/dock-hello';
import { kitchenConsumer, kitchenDock } from '@flicker/dock-kitchen';
import { menuDock } from '@flicker/dock-menu';
import { ordersDock, ordersEventConsumer } from '@flicker/dock-orders';
import { qrDock, qrEventConsumer } from '@flicker/dock-qr';
import { tablesConsumer, tablesDock } from '@flicker/dock-tables';
import { createLogger } from '@flicker/station';
import { createTestEmailAdapter } from '@flicker/station/auth';
import { startApi } from '../src/start';

/**
 * The real server for apps/web/e2e/docks, on a throwaway Postgres, with the sample dock, Menu and Kitchen. The second
 * port does what a person would do elsewhere: read the code in an email, stop a dock.
 */
const PORT = 3000;
const TEST_PORT = 3001;

const cluster = await startCluster();
await setup(cluster.url('provider', 'postgres'));
await migrate(cluster.url('flicker_owner', 'control'), MIGRATIONS.control);
await migrate(cluster.url('flicker_owner', 'data'), [
  MIGRATIONS.data,
  fileURLToPath(new URL('../../../docks/hello/db/migrations', import.meta.url)),
  fileURLToPath(new URL('../../../docks/menu/db/migrations', import.meta.url)),
  fileURLToPath(new URL('../../../docks/kitchen/db/migrations', import.meta.url)),
  fileURLToPath(new URL('../../../docks/tables/db/migrations', import.meta.url)),
  fileURLToPath(new URL('../../../docks/orders/db/migrations', import.meta.url)),
  fileURLToPath(new URL('../../../docks/qr/db/migrations', import.meta.url)),
]);

/** One dock for each restaurant, `hello` unless the test asks for another. */
async function addRestaurant(url?: URL) {
  const asked = url?.searchParams.get('dock');
  // QR ordering needs Menu, so it brings it along.
  const dock = asked === 'menu' || asked === 'tables' || asked === 'kitchen' ? asked : 'hello';
  // `qr-floor` is QR ordering with Tables, and so with Orders.
  const docks =
    asked === 'qr' ? ['menu', 'qr'] : asked === 'qr-floor' ? ['menu', 'qr', 'tables'] : [dock];
  const [tenantId, outletId, userId] = [randomUUID(), randomUUID(), randomUUID()];
  const email = `owner-${userId}@example.com`;
  await withClient(cluster.url('postgres', 'control'), async (c) => {
    await c.query(`INSERT INTO tenants (id, name, status) VALUES ($1, 'Cafe', 'active')`, [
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
    for (const enabled of docks.includes('tables') ? [...docks, 'orders'] : docks) {
      await c.query(
        `INSERT INTO tenant_docks (tenant_id, dock_id, approved, enabled)
         VALUES ($1, $2, true, true)`,
        [tenantId, enabled],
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

/** Gives an owner a second restaurant. */
async function linkRestaurant(url: URL) {
  const added = await addRestaurant();
  await withClient(cluster.url('postgres', 'control'), (c) =>
    c.query(
      `INSERT INTO tenant_members (tenant_id, user_id)
       SELECT $1, id FROM auth_users WHERE email = $2`,
      [added.tenantId, url.searchParams.get('email')],
    ),
  );
  return { tenantId: added.tenantId };
}

const emailAdapter = createTestEmailAdapter();
const api = await startApi({
  urls: {
    control: cluster.url('flicker_app', 'control'),
    data: cluster.url('flicker_app', 'data'),
    auth: cluster.url('flicker_auth', 'control'),
    jobs: cluster.url('flicker_jobs', 'control'),
  },
  secret: 'unit-test-placeholder-only-value-not-real',
  baseUrl: 'http://localhost:4173',
  allowedOrigins: ['http://localhost:4173', 'http://127.0.0.1:4174'],
  allowLoopbackHttp: true,
  emailAdapter,
  logger: createLogger({ write: () => undefined }),
  port: PORT,
  docks: [helloDock, menuDock, tablesDock, ordersDock, kitchenDock, qrDock],
  eventConsumers: [tablesConsumer, ordersEventConsumer, kitchenConsumer, qrEventConsumer],
});

const answers: Record<string, (url: URL) => Promise<unknown>> = {
  '/restaurant': addRestaurant,
  '/link': linkRestaurant,
  '/otp': async (url) => {
    const text = emailAdapter.lastFor(url.searchParams.get('email') ?? '')?.text ?? '';
    return /\b(\d{6})\b/.exec(text)?.[1] ?? null;
  },
  '/stop': async (url) => {
    await withClient(cluster.url('postgres', 'control'), (c) =>
      c.query(
        `INSERT INTO dock_controls (dock_id, emergency_stopped) VALUES ($2, $1)
         ON CONFLICT (dock_id) DO UPDATE SET emergency_stopped = excluded.emergency_stopped`,
        [url.searchParams.get('on') === 'true', url.searchParams.get('dock') ?? 'hello'],
      ),
    );
    return true;
  },
};
const helper = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const answer = answers[url.pathname];
  if (answer === undefined) return void res.writeHead(404).end();
  answer(url).then(
    (body) => res.end(JSON.stringify(body)),
    () => res.writeHead(500).end(),
  );
});
helper.listen(TEST_PORT, '127.0.0.1');

let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  helper.close();
  await api.stop();
  await cluster.stop();
  process.exit(0);
}
process.on('SIGTERM', () => void stop());
process.on('SIGINT', () => void stop());
