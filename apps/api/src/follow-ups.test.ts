import { randomUUID } from 'node:crypto';
import { discoverDockMigrationDirs } from '@flicker/db';
import { testDatabases, withClient } from '@flicker/db/testing';
import { followUpsConsumer, followUpsDock } from '@flicker/dock-follow-ups';
import { punchCardDock } from '@flicker/dock-punch-card';
import { rewardsConsumer, rewardsDock } from '@flicker/dock-rewards';
import { mountDocks } from '@flicker/dock-sdk';
import { createLogger } from '@flicker/station';
import { mountCustomers } from '@flicker/station/customers';
import { createTestRestaurants } from '@flicker/station/testing';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { createApiEvents } from './events';

/** The real Rewards, Punch card and Follow-ups together (T-122): a visit noted in one is known in the other. */
vi.setConfig({ testTimeout: 60_000 });

const cluster = testDatabases({ extraDataMigrationDirs: discoverDockMigrationDirs() });
const docks = [rewardsDock, punchCardDock, followUpsDock];
let world: ReturnType<typeof createTestRestaurants>;
const tenants: string[] = [];
let events: ReturnType<typeof createApiEvents>;

beforeAll(() => {
  world = createTestRestaurants(cluster);
  const { control } = world.databases;
  mountDocks(world.app, docks, {
    controlDb: control,
    dataDb: world.dataDb,
    resolveSession: world.staff.resolveTenantSession,
  });
  mountCustomers(world.app, world);
  const nobody = () => undefined;
  events = createApiEvents({
    databases: {
      control,
      data: world.dataDb,
      jobs: { withoutTenant: async () => tenants.map((id) => ({ id })) } as never,
    },
    docks,
    consumers: [rewardsConsumer, followUpsConsumer],
    live: {
      ...{ publish: nobody, publishVisit: nobody, publishPublic: nobody },
      recheckVisits: nobody as never,
    },
    logger: createLogger({ write: nobody }),
    sweepMs: 50,
  });
  events.start();
});
afterAll(async () => {
  await events.stop();
  await world.close();
});

async function restaurant() {
  const place = await world.restaurant();
  tenants.push(place.tenantId);
  for (const { manifest } of docks) {
    await withClient(cluster.url('postgres', 'control'), (c) =>
      c.query(
        `INSERT INTO tenant_docks (tenant_id, dock_id, approved, enabled) VALUES ($1, $2, true, true)`,
        [place.tenantId, manifest.id],
      ),
    );
  }
  const till = await place.till('manager');
  const ok = async (method: string, path: string, body?: object) => {
    const res = await till.send(method, path, body);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const answer = (await res.json()) as any;
    expect(res.status, `${path} ${JSON.stringify(answer)}`).toBeLessThan(300);
    return answer;
  };
  const customerId = randomUUID();
  await ok('POST', '/api/customers', { id: customerId, name: 'Meera' });
  const lastVisit = (known: boolean) =>
    vi.waitFor(
      async () => {
        const at = '/api/docks/follow-ups/guests/find';
        const { guest } = await ok('POST', at, { customerId });
        expect(guest !== null && guest.lastVisitAt !== null).toBe(known);
      },
      { timeout: 15_000 },
    );
  return { ok, customerId, lastVisit };
}

test('a visit noted in Rewards counts, and no more once it is removed', async () => {
  const { ok, customerId, lastVisit } = await restaurant();
  await ok('POST', '/api/docks/rewards/points', {
    ...{ id: randomUUID(), active: true, earnPaise: 1_000, pointPaise: 50 },
    ends: { kind: 'months', months: 12 },
  });
  const id = randomUUID();
  const visit = { id, customerId, reference: 'B-1', subtotalPaise: 50_000 };
  await ok('POST', '/api/docks/rewards/visits', visit);
  await lastVisit(true);
  await ok('POST', `/api/docks/rewards/visits/${id}/remove`, {
    id: randomUUID(),
    reason: 'wrong_guest',
  });
  await lastVisit(false);
});

test('a stamp counts, and no more once it is taken back', async () => {
  const { ok, customerId, lastVisit } = await restaurant();
  const at = '/api/docks/punch-card';
  await ok('POST', `${at}/rules`, {
    ...{ id: randomUUID(), active: true, stampsNeeded: 5, reward: 'A free tea' },
  });
  const { card } = await ok('POST', `${at}/cards`, { id: randomUUID(), customerId });
  const id = randomUUID();
  await ok('POST', `${at}/stamps`, { id, card: { cardId: card.cardId }, reference: 'B-1' });
  await lastVisit(true);
  await ok('POST', `${at}/stamps/${id}/take-back`, { id: randomUUID(), reason: 'wrong_card' });
  await lastVisit(false);
});
