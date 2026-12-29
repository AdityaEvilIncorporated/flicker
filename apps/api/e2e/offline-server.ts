import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtempSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MIGRATIONS, migrate, openDatabase, setup } from '@flicker/db';
import { startCluster, withClient } from '@flicker/db/testing';
import { defineDock, type DockManifest } from '@flicker/dock-sdk';
import { createLogger } from '@flicker/station';
import { createTestEmailAdapter } from '@flicker/station/auth';
import { defineSyncKind } from '@flicker/station/offline/server';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { startApi } from '../src/start';

/**
 * The real server for apps/web/e2e/offline.spec.ts, on a throwaway Postgres, with one made-up dock.
 * The second port answers what a person would look up: the code in an email, the saved rows.
 */
const PORT = 3000;
const TEST_PORT = 3001;

const manifest = {
  id: 'shop',
  number: 901,
  name: 'Shop',
  screens: [],
  tables: ['dk_shop_sales'],
  capabilities: { provides: [], requires: [] },
  requiresDocks: [],
  events: { sends: [], consumes: [] },
  settings: {},
  setupQuestions: [],
  offline: { mode: 'full', qrSupported: false },
  behaviour: { alone: 'Works alone.', whenOff: 'Refuses changes.' },
} as const satisfies DockManifest;
const shop = defineDock({ manifest, registerRoutes: () => undefined, openItems: async () => [] });
const sale = defineSyncKind({
  kind: 'shop.sale.add',
  dockId: 'shop',
  permission: 'orders.take',
  body: z.strictObject({ item: z.string().max(60) }),
  async save({ tx, session, record, staffId }, { item }) {
    // No ON CONFLICT: a second arrival of one record would be an error, not a quiet repeat.
    await tx.execute(sql`INSERT INTO dk_shop_sales (tenant_id, id, item, staff_id)
      VALUES (${session.tenantId}, ${record.id}, ${item}, ${staffId})`);
    return undefined;
  },
});

const cluster = await startCluster();
await setup(cluster.url('provider', 'postgres'));
await migrate(cluster.url('flicker_owner', 'control'), MIGRATIONS.control);
await migrate(cluster.url('flicker_owner', 'data'), MIGRATIONS.data);
await withClient(cluster.url('flicker_owner', 'data'), (c) =>
  c.query(`
    CREATE TABLE dk_shop_sales (tenant_id uuid NOT NULL, id uuid NOT NULL, item text NOT NULL,
      staff_id uuid NOT NULL, PRIMARY KEY (tenant_id, id));
    SELECT app.protect('dk_shop_sales');
    GRANT SELECT, INSERT ON dk_shop_sales TO flicker_app;`),
);

async function addRestaurant(email: string) {
  const tenantId = randomUUID();
  const outletId = randomUUID();
  await withClient(cluster.url('postgres', 'control'), async (c) => {
    const userId = randomUUID();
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
    await c.query(
      `INSERT INTO tenant_docks (tenant_id, dock_id, approved, enabled)
       VALUES ($1, 'shop', true, true)`,
      [tenantId],
    );
  });
  await withClient(cluster.url('postgres', 'data'), (c) =>
    c.query(`INSERT INTO outlets (tenant_id, id, name) VALUES ($1, $2, 'Main')`, [
      tenantId,
      outletId,
    ]),
  );
  return { tenantId, outletId, email };
}

/** What the server's backup service would have noted: a good run `hours` ago, and a failed one since. */
const backupStatus = mkdtempSync(join(tmpdir(), 'flicker-status-'));
function noteBackups(hours: number): void {
  const good = Math.floor(Date.now() / 1000) - hours * 3600;
  writeFileSync(join(backupStatus, 'backup'), '');
  utimesSync(join(backupStatus, 'backup'), good, good);
  writeFileSync(join(backupStatus, 'runs'), `${good} ok\n${good + 3600} failed\n`);
}
noteBackups(2);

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
  allowedOrigins: ['http://localhost:4173'],
  allowLoopbackHttp: true,
  emailAdapter,
  logger: createLogger({ write: () => undefined }),
  port: PORT,
  backupStatus,
  docks: [shop],
  syncKinds: [sale],
});

const dataDb = openDatabase(cluster.url('flicker_app', 'data'));
const answers: Record<string, (url: URL) => Promise<unknown>> = {
  '/restaurant': () => addRestaurant(`owner-${randomUUID()}@example.com`),
  '/otp': async (url) => {
    const text = emailAdapter.lastFor(url.searchParams.get('email') ?? '')?.text ?? '';
    return /\b(\d{6})\b/.exec(text)?.[1] ?? null;
  },
  '/backups': async (url) => {
    noteBackups(Number(url.searchParams.get('hours')));
    return true;
  },
  '/sales': async (url) => {
    const tenantId = url.searchParams.get('tenant') ?? '';
    const { rows } = await dataDb.withTenant({ tenantId }, (tx) =>
      tx.execute(sql`SELECT id, item, staff_id FROM dk_shop_sales ORDER BY item`),
    );
    return rows;
  },
};
const lookUp = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const answer = answers[url.pathname];
  if (answer === undefined) return void res.writeHead(404).end();
  answer(url).then(
    (body) => res.end(JSON.stringify(body)),
    () => res.writeHead(500).end(),
  );
});
lookUp.listen(TEST_PORT, '127.0.0.1');

let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  lookUp.close();
  await api.stop();
  await dataDb.close();
  await cluster.stop();
  process.exit(0);
}
process.on('SIGTERM', () => void stop());
process.on('SIGINT', () => void stop());
