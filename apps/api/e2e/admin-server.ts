import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtempSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { discoverDockMigrationDirs, MIGRATIONS, migrate, setup } from '@flicker/db';
import { startCluster, withClient } from '@flicker/db/testing';
import { billingDock } from '@flicker/dock-billing';
import { kitchenConsumer, kitchenDock } from '@flicker/dock-kitchen';
import { menuDock } from '@flicker/dock-menu';
import { ordersDock, ordersEventConsumer, ordersSyncKinds } from '@flicker/dock-orders';
import { qrDock, qrEventConsumer } from '@flicker/dock-qr';
import { tablesConsumer, tablesDock } from '@flicker/dock-tables';
import { createLogger } from '@flicker/station';
import { createTestEmailAdapter } from '@flicker/station/auth';
import { createRazorpay } from '../src/pay/razorpay';
import { Bank } from '../src/pay/stand-in';
import { startApi } from '../src/start';

/**
 * The real server for apps/admin/e2e, on a throwaway Postgres. The second port does what happens
 * elsewhere: a team member is made on the server, a restaurant signs up, a code is read in an email.
 */
const PORT = 3000;
const TEST_PORT = 3002;
const ORIGIN = 'http://localhost:4175';
/** The staff app, where an owner signs up (apps/web/e2e/signup). */
const WEB_ORIGIN = 'http://localhost:4173';

/** The public site, whose forms land in the panel. */
const SITE_ORIGIN = 'http://localhost:4176';

/** The features themselves too, for the owner who sets them up. The admin tests need none. */
const withDocks = process.env['FLICKER_E2E_DOCKS'] === '1';

const cluster = await startCluster();
await setup(cluster.url('provider', 'postgres'));
await migrate(cluster.url('flicker_owner', 'control'), MIGRATIONS.control);
await migrate(
  cluster.url('flicker_owner', 'data'),
  withDocks ? [MIGRATIONS.data, ...discoverDockMigrationDirs()] : MIGRATIONS.data,
);

const control = (text: string, values: unknown[]) =>
  withClient(cluster.url('postgres', 'control'), (c) => c.query(text, values));
const data = (text: string, values: unknown[]) =>
  withClient(cluster.url('postgres', 'data'), (c) => c.query(text, values));

/** The first superadmin, as the server's own command makes one. */
async function addSuperadmin(url: URL) {
  const id = randomUUID();
  const name = url.searchParams.get('name') ?? 'Superadmin';
  const email = `${id}@example.com`;
  await control(
    `INSERT INTO auth_users (id, email, email_verified, name, account_kind)
     VALUES ($1, $2, true, $3, 'admin')`,
    [id, email, name],
  );
  await control(`INSERT INTO admin_members (user_id, level) VALUES ($1, 'superadmin')`, [id]);
  return { id, email };
}

/** A restaurant that has signed up and waits, with a little data of its own. */
async function addRequest(url: URL) {
  const [id, userId, outletId] = [randomUUID(), randomUUID(), randomUUID()];
  const name = url.searchParams.get('name') ?? 'Cafe';
  const email = `owner-${userId.slice(0, 8)}@example.com`;
  await control(
    `INSERT INTO auth_users (id, email, email_verified, name) VALUES ($1, $2, true, 'Owner')`,
    [userId, email],
  );
  await control(`INSERT INTO tenants (id, name, city, created_by) VALUES ($1, $2, 'Pune', $3)`, [
    id,
    name,
    userId,
  ]);
  await control(`INSERT INTO tenant_members (tenant_id, user_id) VALUES ($1, $2)`, [id, userId]);
  await control(
    `INSERT INTO signup_requests (tenant_id, contact_name, contact_email, dock_ids)
     VALUES ($1, 'Test Owner', $2, $3)`,
    [id, email, (url.searchParams.get('docks') ?? 'menu').split(',')],
  );
  await control(
    `INSERT INTO tenant_legal (tenant_id, id, legal_name, address, fssai)
     VALUES ($1, gen_random_uuid(), 'Sample Foods', '1 Sample Road, Pune 411001', '10000000000001')`,
    [id],
  );
  await data(`INSERT INTO outlets (tenant_id, id, name) VALUES ($1, $2, 'Main outlet')`, [
    id,
    outletId,
  ]);
  await data(
    `INSERT INTO devices (tenant_id, id, outlet_id, name, bill_series, token_hash)
     VALUES ($1, gen_random_uuid(), $2, 'Front till', 'A', 'x')`,
    [id, outletId],
  );
  await data(
    `INSERT INTO staff (tenant_id, id, name, role, pin_hash)
     VALUES ($1, gen_random_uuid(), 'Test Waiter', 'waiter', 'x')`,
    [id],
  );
  return { id, email };
}

const indiaToday = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

/** An open restaurant that pays for these features since 20 days ago, and has not paid yet. */
async function addUnpaid(url: URL) {
  const { id, email } = await addRequest(url);
  const { id: boss } = await addSuperadmin(new URL('http://localhost/?name=Price%20Helper'));
  await control(`UPDATE tenants SET status = 'active' WHERE id = $1`, [id]);
  await control(`UPDATE signup_requests SET state = 'approved' WHERE tenant_id = $1`, [id]);
  await withClient(cluster.url('postgres', 'control'), async (c) => {
    // The database dates a price itself, so an old one needs its triggers off.
    await c.query(`SET session_replication_role = replica`);
    for (const dock of (url.searchParams.get('docks') ?? 'menu').split(',')) {
      await c.query(
        `INSERT INTO tenant_prices (tenant_id, id, dock_id, kind, price_paise, set_by, created_at)
         VALUES ($1, gen_random_uuid(), $2, 'paid', 49900, $3, now() - interval '20 days')`,
        [id, dock, boss],
      );
      await c.query(
        `INSERT INTO tenant_docks (tenant_id, dock_id, approved, enabled)
         VALUES ($1, $2, true, true)`,
        [id, dock],
      );
    }
    // The owner said yes to that price on the same day.
    await c.query(
      `INSERT INTO tenant_agreements (tenant_id, id, accepted_by, accepted_email, price_id, features,
         month_paise, after_trials_paise, terms_version, privacy_version, legal_id, created_at)
       SELECT p.tenant_id, gen_random_uuid(), m.user_id, $2, p.id, '[]', 0, 0,
              coalesce((SELECT max(number) FROM site_versions WHERE page = 'terms'), 1), 1,
              (SELECT id FROM tenant_legal WHERE tenant_id = p.tenant_id), p.created_at
         FROM tenant_prices p JOIN tenant_members m ON m.tenant_id = p.tenant_id
        WHERE p.tenant_id = $1 ORDER BY p.created_at DESC, p.id DESC LIMIT 1`,
      [id, email],
    );
  });
  const { rows } = await withClient(cluster.url('postgres', 'data'), (c) =>
    c.query<{ id: string }>(`SELECT id FROM outlets WHERE tenant_id = $1`, [id]),
  );
  return { tenantId: id, email, outletId: rows[0]?.id };
}

const emailAdapter = createTestEmailAdapter();
/** What the server's backup service would have noted: a good run `hours` ago, and a failed one since. */
const backupStatus = mkdtempSync(join(tmpdir(), 'flicker-status-'));
function noteBackups(hours: number): void {
  const good = Math.floor(Date.now() / 1000) - hours * 3600;
  writeFileSync(join(backupStatus, 'backup'), '');
  utimesSync(join(backupStatus, 'backup'), good, good);
  writeFileSync(join(backupStatus, 'runs'), `${good} ok\n${good + 3600} failed\n`);
}
noteBackups(30);

/** Payments have a clock of their own, which a test can move on. Noon, because it charges by day. */
let later = 0;
const started = Date.now();
const noon = () => new Date(`${indiaToday()}T12:00:00+05:30`).getTime() + (Date.now() - started);
/**
 * It runs on from noon. With Razorpay's test keys it is never behind the real time, which the
 * database puts on a new refund: that would wait until this clock had caught up.
 */
const payNow = () =>
  (process.env['RAZORPAY_KEY_ID'] === undefined ? noon() : Math.max(noon(), Date.now())) + later;
const bank = new Bank(payNow);
// A new refund is due at the database's own time, which after noon is later than the clock above.
await control(`ALTER TABLE pay_refunds ALTER COLUMN check_at SET DEFAULT '-infinity'`, []);

/** scripts/try-pay.sh gives these, to try Razorpay's own test mode. Real keys are refused. */
const keyId = process.env['RAZORPAY_KEY_ID'];
if (keyId !== undefined && !keyId.startsWith('rzp_test_')) throw new Error('Not a test key');
const razorpay =
  keyId === undefined
    ? undefined
    : createRazorpay({
        keyId,
        keySecret: process.env['RAZORPAY_KEY_SECRET'] ?? '',
        // Razorpay cannot reach this computer, so the server asks it instead.
        webhookSecret: randomUUID(),
      });

const api = await startApi({
  urls: {
    control: cluster.url('flicker_app', 'control'),
    data: cluster.url('flicker_app', 'data'),
    auth: cluster.url('flicker_auth', 'control'),
    admin: cluster.url('flicker_admin', 'control'),
    jobs: cluster.url('flicker_jobs', 'control'),
  },
  secret: 'unit-test-placeholder-only-value-not-real',
  baseUrl: ORIGIN,
  allowedOrigins: [ORIGIN, WEB_ORIGIN, SITE_ORIGIN],
  allowLoopbackHttp: true,
  emailAdapter,
  logger: createLogger({ write: () => undefined }),
  port: PORT,
  backupStatus,
  // Looks often, and by a clock at noon, because owners are told in the daytime only.
  dues: { everyMs: 500, now: () => new Date(`${indiaToday()}T12:00:00+05:30`).getTime() },
  pay: {
    service: razorpay ?? bank,
    allowTestKeys: true,
    everyMs: razorpay ? 5_000 : 500,
    now: payNow,
  },
  ...(withDocks
    ? {
        docks: [menuDock, ordersDock, tablesDock, kitchenDock, qrDock, billingDock],
        eventConsumers: [ordersEventConsumer, tablesConsumer, kitchenConsumer, qrEventConsumer],
        syncKinds: ordersSyncKinds,
      }
    : {}),
});

const answers: Record<string, (url: URL) => Promise<unknown>> = {
  '/ready': async () => true,
  '/superadmin': addSuperadmin,
  '/request': addRequest,
  '/unpaid': addUnpaid,
  // As if the owner had been told that many days ago.
  '/told': async (url) => {
    await control(`UPDATE tenant_dues SET notice_on = notice_on - $2::int WHERE tenant_id = $1`, [
      url.searchParams.get('tenant'),
      url.searchParams.get('days'),
    ]);
    return true;
  },
  // The team answers at a moment the test picks, with nobody in the admin panel.
  '/decide': async (url) => {
    const id = url.searchParams.get('id');
    const yes = url.searchParams.get('approve') === 'true';
    await control(
      `INSERT INTO tenant_docks (tenant_id, dock_id, approved, enabled)
       SELECT tenant_id, unnest(dock_ids), true, true FROM signup_requests
        WHERE tenant_id = $1 AND $2`,
      [id, yes],
    );
    if (yes) {
      const { id: boss } = await addSuperadmin(new URL('http://localhost/?name=Price%20Helper'));
      await control(
        `INSERT INTO tenant_prices (tenant_id, id, dock_id, kind, price_paise, set_by)
         SELECT tenant_id, gen_random_uuid(), unnest(dock_ids), 'paid', 49900, $2
           FROM signup_requests WHERE tenant_id = $1`,
        [id, boss],
      );
    }
    await control(
      `UPDATE signup_requests SET state = $2, decided_at = now() WHERE tenant_id = $1`,
      [id, yes ? 'approved' : 'declined'],
    );
    await control(`UPDATE tenants SET status = $2 WHERE id = $1`, [id, yes ? 'active' : 'closed']);
    return true;
  },
  // Another open restaurant of the same owner.
  '/another': async (url) => {
    const id = randomUUID();
    const first = url.searchParams.get('id');
    await control(
      `INSERT INTO tenants (id, name, city, status, created_by)
       SELECT $1, 'Second cafe', 'Pune', 'active', created_by FROM tenants WHERE id = $2`,
      [id, first],
    );
    await control(
      `INSERT INTO tenant_members (tenant_id, user_id)
       SELECT $1, user_id FROM tenant_members WHERE tenant_id = $2`,
      [id, first],
    );
    await control(
      `INSERT INTO tenant_docks (tenant_id, dock_id, approved, enabled)
       SELECT $1, dock_id, approved, enabled FROM tenant_docks WHERE tenant_id = $2`,
      [id, first],
    );
    return { id };
  },
  // Live features without a starting price, as a superadmin sets them.
  '/sale': async (url) => {
    for (const id of (url.searchParams.get('docks') ?? '').split(',')) {
      await control(
        `INSERT INTO price_list (dock_id, price_paise, floor_paise, release)
         VALUES ($1, NULL, NULL, 'live') ON CONFLICT (dock_id) DO NOTHING`,
        [id],
      );
    }
    return true;
  },
  // Somebody pays an order on the payment service's form.
  '/pay': async (url) => {
    const order = url.searchParams.get('order') ?? '';
    const approved = bank.order(order).approval !== undefined;
    bank.pay(order, { tokenId: approved ? bank.token_() : null });
    return true;
  },
  // Days go by for payments, and the bank answers the next charge so.
  '/later': async (url) => {
    bank.onCharge = url.searchParams.get('charge') === 'failed' ? 'failed' : 'captured';
    later += Number(url.searchParams.get('days')) * 24 * 3600 * 1000;
    return true;
  },
  // Every approval is turned off at the bank.
  '/bank-ends': async () => {
    for (const [id, token] of bank.tokens) bank.tokens.set(id, { ...token, status: 'cancelled' });
    return true;
  },
  // Published terms and privacy pages, with made-up placeholder wording (D-017).
  '/legal': async () => {
    const found = await control(
      `SELECT user_id FROM admin_members WHERE level = 'superadmin' LIMIT 1`,
      [],
    );
    const publisher =
      (found.rows[0] as { user_id: string } | undefined)?.user_id ??
      (await addSuperadmin(new URL('http://localhost/?name=Legal%20Helper'))).id;
    for (const page of ['terms', 'privacy']) {
      await control(
        `INSERT INTO site_versions (page, number, body, published_by)
         VALUES ($1, 1, $2, $3) ON CONFLICT (page, number) DO NOTHING`,
        [page, `Placeholder ${page} text for tests.`, publisher],
      );
    }
    return true;
  },
  '/otp': async (url) => {
    // Another email, such as that a payment is due, may have come after the one with the code.
    const to = url.searchParams.get('email');
    const codes = emailAdapter.outbox.flatMap((m) =>
      m.to === to ? (/\b(\d{6})\b/.exec(m.text)?.[1] ?? []) : [],
    );
    return codes.at(-1) ?? null;
  },
};
const helper = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const answer = answers[url.pathname];
  if (answer === undefined) return void res.writeHead(404).end();
  answer(url).then(
    (body) => res.end(JSON.stringify(body)),
    (error: unknown) => {
      process.stderr.write(`${String(error)}\n`);
      res.writeHead(500).end();
    },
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
