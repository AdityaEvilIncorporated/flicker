import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { MIGRATIONS, migrate, setup } from '@flicker/db';
import { startCluster, withClient } from '@flicker/db/testing';
import { billingDock, billingSyncKinds } from '@flicker/dock-billing';
import { helloDock } from '@flicker/dock-hello';
import { kitchenConsumer, kitchenDock, kitchenSyncKinds } from '@flicker/dock-kitchen';
import { menuDock, menuSyncKinds } from '@flicker/dock-menu';
import { ordersDock, ordersEventConsumer, ordersSyncKinds } from '@flicker/dock-orders';
import { qrDock, qrEventConsumer, qrSyncKinds } from '@flicker/dock-qr';
import { tablesConsumer, tablesDock, tablesSyncKinds } from '@flicker/dock-tables';
import { createLogger } from '@flicker/station';
import { createTestEmailAdapter } from '@flicker/station/auth';
import { gstinCheckDigit } from '@flicker/station/legal/check';
import { startApi } from '../src/start';

/**
 * The real server for apps/web/e2e/docks, on a throwaway Postgres, with the sample dock and features. The second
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
  ...['orders', 'tables', 'kitchen', 'qr', 'billing'].map((dock) =>
    fileURLToPath(new URL(`../../../docks/${dock}/db/migrations`, import.meta.url)),
  ),
]);

const withCheckDigit = (start: string) => start + gstinCheckDigit(start);

/** `hello` unless the test asks for others, as in `?dock=menu,orders`. */
async function addRestaurant(url?: URL) {
  const asked = url?.searchParams.get('dock')?.split(',') ?? [];
  const docks = asked.filter((d) =>
    ['menu', 'orders', 'tables', 'kitchen', 'qr', 'billing'].includes(d),
  );
  // The floor screens show what each table has ordered.
  if (docks.includes('tables') && !docks.includes('orders')) docks.push('orders');
  if (docks.length === 0) docks.push('hello');
  // QR ordering needs Menu, so it brings it along.
  if (docks.includes('qr') && !docks.includes('menu')) docks.push('menu');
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
    for (const dock of docks) {
      await c.query(
        `INSERT INTO tenant_docks (tenant_id, dock_id, approved, enabled)
         VALUES ($1, $2, true, true)`,
        [tenantId, dock],
      );
    }
    // Bills need the legal details of the restaurant. Made up; the last letter of the GSTIN fits.
    if (docks.includes('billing')) {
      const gstin = url?.searchParams.get('gst') === 'no' ? null : withCheckDigit('08ABCDE1234F1Z');
      await c.query(
        `INSERT INTO tenant_legal (tenant_id, id, legal_name, address, gstin, fssai)
         VALUES ($1, $2, 'Made Up Foods', '1 Test Road, Jaipur 302001', $3, '12345678901234')`,
        [tenantId, randomUUID(), gstin],
      );
    }
    if (url?.searchParams.has('kitchen')) {
      await c.query(
        `INSERT INTO tenant_docks (tenant_id, dock_id, approved, enabled)
         VALUES ($1, 'kitchen', true, true)`,
        [tenantId],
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
  name: 'Public Name',
  logger: createLogger({ write: () => undefined }),
  port: PORT,
  docks: [helloDock, menuDock, ordersDock, tablesDock, kitchenDock, qrDock, billingDock],
  eventConsumers: [ordersEventConsumer, tablesConsumer, kitchenConsumer, qrEventConsumer],
  syncKinds: [
    ...menuSyncKinds,
    ...ordersSyncKinds,
    ...tablesSyncKinds,
    ...kitchenSyncKinds,
    ...qrSyncKinds,
    ...billingSyncKinds,
  ],
});

const answers: Record<string, (url: URL) => Promise<unknown>> = {
  '/restaurant': addRestaurant,
  '/link': linkRestaurant,
  '/otp': async (url) => {
    const text = emailAdapter.lastFor(url.searchParams.get('email') ?? '')?.text ?? '';
    return /\b(\d{6})\b/.exec(text)?.[1] ?? null;
  },
  '/suspend': async (url) => {
    await withClient(cluster.url('postgres', 'control'), (c) =>
      c.query(`UPDATE tenants SET status = $2 WHERE id = $1`, [
        url.searchParams.get('id'),
        url.searchParams.get('on') === 'true' ? 'suspended' : 'active',
      ]),
    );
    return true;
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
  // As the admin panel's switch does it, for one restaurant or, without an id, for all.
  '/ordering': async (url) => {
    const id = url.searchParams.get('id') ?? undefined;
    const at = url.searchParams.get('on') === 'true' ? null : new Date();
    await withClient(cluster.url('postgres', 'control'), (c) =>
      id === undefined
        ? c.query('UPDATE ordering_control SET stopped_at = $1', [at])
        : c.query('UPDATE tenants SET ordering_stopped_at = $1 WHERE id = $2', [at, id]),
    );
    if (id === undefined) api.live.publishAll({ kind: 'switches' });
    else api.live.publish(id, { kind: 'switches' });
    api.live.reloadDiners(id);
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
