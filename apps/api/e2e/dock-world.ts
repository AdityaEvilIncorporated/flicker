import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { MIGRATIONS, migrate, setup } from '@flicker/db';
import { startCluster, withClient } from '@flicker/db/testing';
import { accountsConsumer, accountsDock } from '@flicker/dock-accounts';
import { barDock, barSyncKinds } from '@flicker/dock-bar';
import { billingDock, billingSyncKinds } from '@flicker/dock-billing';
import { cateringDock } from '@flicker/dock-catering';
import { helloDock } from '@flicker/dock-hello';
import { deliveryConsumer, deliveryDock, deliverySyncKinds } from '@flicker/dock-delivery';
import { kitchenConsumer, kitchenDock, kitchenSyncKinds } from '@flicker/dock-kitchen';
import { mealPlansDock } from '@flicker/dock-meal-plans';
import { menuDock, menuSyncKinds } from '@flicker/dock-menu';
import { ordersDock, ordersEventConsumer, ordersSyncKinds } from '@flicker/dock-orders';
import { paymentsConsumer, paymentsDock, paymentsSyncKinds } from '@flicker/dock-payments';
import { printingDock, printingSyncKinds } from '@flicker/dock-printing';
import { createFollowUpsDock, followUpsConsumer } from '@flicker/dock-follow-ups';
import { gamesConsumer, gamesDock } from '@flicker/dock-games';
import { createRewardsDock, rewardsConsumer } from '@flicker/dock-rewards';
import { punchCardDock, punchCardSyncKinds } from '@flicker/dock-punch-card';
import { qrDock, qrEventConsumer, qrSyncKinds } from '@flicker/dock-qr';
import { outletsDock } from '@flicker/dock-outlets';
import { reportsDock } from '@flicker/dock-reports';
import { shiftsDock, shiftsSyncKinds } from '@flicker/dock-shifts';
import { stockConsumer, stockDock, stockSyncKinds } from '@flicker/dock-stock';
import { staffDock, staffSyncKinds } from '@flicker/dock-staff';
import { tablesConsumer, tablesDock, tablesSyncKinds } from '@flicker/dock-tables';
import { createLogger } from '@flicker/station';
import { createTestEmailAdapter } from '@flicker/station/auth';
import { gstinCheckDigit } from '@flicker/station/legal/check';
import { startApi } from '../src/start';
import type { MetaService } from '../src/whatsapp';

/** Nothing may be sent to a guest at night, and the browser tests run at any hour: then it is noon. */
function byDay(): Date {
  const [now, india, hour] = [Date.now(), 330 * 60_000, 60 * 60_000];
  const time = (now + india) % (24 * hour);
  if (time > 9 * hour && time < 20 * hour) return new Date(now);
  // Of the same day, as the browser has the real clock and both must mean the same by "today".
  return new Date(now - time + 12 * hour);
}

/** Stands in for WhatsApp: nothing leaves this process, and whatever is posted counts as from there. */
const pretendMeta: MetaService = {
  businessId: '200000001',
  numberId: '100000001',
  isFromMeta: () => true,
  isOurCheck: () => false,
  number: async () => ({ phone: '+91 90000 99999', name: 'Sample Messages', registered: true }),
  subscribe: async () => undefined,
  register: async () => undefined,
  texts: async () => ({ thank_you: 'approved', win_back: 'approved', birthday: 'waiting' }),
  addText: async () => 'waiting',
  send: async ({ id }) => ({ ok: true, id: `wamid.${id}` }),
  answer: async () => undefined,
};

/** The real server with every dock, on a throwaway Postgres, with its real limits. */
export async function startDockWorld(port: number) {
  const cluster = await startCluster();
  await setup(cluster.url('provider', 'postgres'));
  await migrate(cluster.url('flicker_owner', 'control'), MIGRATIONS.control);
  await migrate(cluster.url('flicker_owner', 'data'), [
    MIGRATIONS.data,
    ...[
      'hello',
      'menu',
      'orders',
      'tables',
      'kitchen',
      'qr',
      'billing',
      'printing',
      'punch-card',
      'meal-plans',
      'rewards',
      'follow-ups',
      'games',
      'payments',
      'shifts',
      'bar',
      'stock',
      'staff',
      'accounts',
      'delivery',
      'catering',
    ].map((dock) =>
      fileURLToPath(new URL(`../../../docks/${dock}/db/migrations`, import.meta.url)),
    ),
  ]);

  /** A restaurant with just these docks on, and the email of its owner. */
  async function addRestaurant(docks: readonly string[]) {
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
      if (docks.includes('billing') || docks.includes('bar')) {
        const start = '08ABCDE1234F1Z';
        await c.query(
          `INSERT INTO tenant_legal (tenant_id, id, legal_name, address, gstin, fssai)
           VALUES ($1, $2, 'Made Up Foods', '1 Test Road, Jaipur 302001', $3, '12345678901234')`,
          [tenantId, randomUUID(), start + gstinCheckDigit(start)],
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
    whatsApp: {
      ...{ meta: pretendMeta, guestKey: '0'.repeat(64), links: 'http://127.0.0.1:4174' },
      now: byDay,
    },
    name: 'Public Name',
    logger: createLogger({ write: () => undefined }),
    port,
    docks: [
      helloDock,
      menuDock,
      ordersDock,
      tablesDock,
      kitchenDock,
      qrDock,
      billingDock,
      printingDock,
      punchCardDock,
      mealPlansDock,
      createRewardsDock({ mayHaveCredit: () => true }),
      createFollowUpsDock({ now: byDay }),
      gamesDock,
      paymentsDock,
      shiftsDock,
      outletsDock,
      barDock,
      reportsDock,
      stockDock,
      staffDock,
      accountsDock,
      deliveryDock,
      cateringDock,
    ],
    eventConsumers: [
      ordersEventConsumer,
      tablesConsumer,
      kitchenConsumer,
      qrEventConsumer,
      paymentsConsumer,
      stockConsumer,
      rewardsConsumer,
      followUpsConsumer,
      gamesConsumer,
      accountsConsumer,
      deliveryConsumer,
    ],
    syncKinds: [
      ...menuSyncKinds,
      ...ordersSyncKinds,
      ...tablesSyncKinds,
      ...kitchenSyncKinds,
      ...qrSyncKinds,
      ...billingSyncKinds,
      ...printingSyncKinds,
      ...punchCardSyncKinds,
      ...paymentsSyncKinds,
      ...shiftsSyncKinds,
      ...barSyncKinds,
      ...stockSyncKinds,
      ...staffSyncKinds,
      ...deliverySyncKinds,
    ],
  });
  return {
    cluster,
    api,
    addRestaurant,
    /** The code in the last email to this person. */
    otp: (email: string) => /\b(\d{6})\b/.exec(emailAdapter.lastFor(email)?.text ?? '')?.[1],
    async stop() {
      await api.stop();
      await cluster.stop();
    },
  };
}
export type DockWorld = Awaited<ReturnType<typeof startDockWorld>>;
