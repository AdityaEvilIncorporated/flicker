import { createServer } from 'node:http';
import { withClient } from '@flicker/db/testing';
import { startDockWorld } from './dock-world';

/**
 * The real server for apps/web/e2e/docks, on a throwaway Postgres, with the sample dock and features. The second
 * port does what a person would do elsewhere: read the code in an email, stop a dock.
 */
const PORT = 3000;
const TEST_PORT = 3001;

const world = await startDockWorld(PORT);
const { cluster, api } = world;

/** `hello` unless the test asks for others, as in `?dock=menu,orders`. With `&only` just those are on. */
async function addRestaurant(url?: URL) {
  const asked = url?.searchParams.get('dock')?.split(',') ?? [];
  const docks = new Set(
    asked.filter((d) =>
      [
        'menu',
        'orders',
        'tables',
        'kitchen',
        'qr',
        'billing',
        'printing',
        'payments',
        'punch-card',
        'meal-plans',
        'shifts',
        'outlets',
        'bar',
        'reports',
        'stock',
        'rewards',
        'staff',
        'follow-ups',
        'catering',
        'games',
        'accounts',
        'delivery',
      ].includes(d),
    ),
  );
  // The floor screens show what each table has ordered.
  if (docks.has('tables') && url?.searchParams.has('only') !== true) docks.add('orders');
  if (docks.size === 0) docks.add('hello');
  // QR ordering needs Menu, so it brings it along.
  if (docks.has('qr')) docks.add('menu');
  if (url?.searchParams.has('kitchen')) docks.add('kitchen');
  return world.addRestaurant([...docks]);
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

const answers: Record<string, (url: URL) => Promise<unknown>> = {
  '/restaurant': addRestaurant,
  '/link': linkRestaurant,
  '/otp': async (url) => world.otp(url.searchParams.get('email') ?? '') ?? null,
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
  /** The trial of one feature is over: it is read-only from now on. */
  '/read-only': async (url) => {
    const id = url.searchParams.get('id') ?? '';
    await withClient(cluster.url('postgres', 'control'), (c) =>
      c.query(
        `UPDATE tenant_docks SET trial_ends_at = now() WHERE tenant_id = $1 AND dock_id = $2`,
        [id, url.searchParams.get('dock')],
      ),
    );
    api.live.publish(id, { kind: 'switches' });
    return true;
  },
  /** Lets messages go out by themselves for a restaurant, as a superadmin does. */
  '/messages': async (url) => {
    await withClient(cluster.url('postgres', 'control'), (c) =>
      c.query(`UPDATE tenants SET whatsapp_limit = $2 WHERE id = $1`, [
        url.searchParams.get('id'),
        Number(url.searchParams.get('limit')),
      ]),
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
  await world.stop();
  process.exit(0);
}
process.on('SIGTERM', () => void stop());
process.on('SIGINT', () => void stop());
