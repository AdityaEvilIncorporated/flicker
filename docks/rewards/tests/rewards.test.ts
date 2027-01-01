import { randomUUID } from 'node:crypto';
import { schemaDrift, withClient } from '@flicker/db/testing';
import { runDockMatrix } from '@flicker/dock-sdk/testing';
import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, test } from 'vitest';
import * as schema from '../db/schema';
import { RULES, rewardsWorld } from './world';

const world = rewardsWorld();
const TEN = { discount: { type: 'percent', value: 10 } };

describe('who may do what', () => {
  test('a cashier serves, a manager sets the offers, a waiter does neither', async () => {
    const shop = await world.restaurant();
    const [cashier, waiter, manager] = [
      await shop.till(),
      await shop.till('waiter'),
      await shop.till('manager'),
    ];
    const rules = { id: randomUUID(), ...RULES };
    const offer = { id: randomUUID(), kind: 'automatic', active: true, name: 'Ten', ...TEN };
    const changes = [
      ['/points', rules],
      [`/offers/${randomUUID()}`, offer],
    ] as const;
    for (const [path, body] of changes) {
      expect((await cashier.call('POST', path, body)).status).toBe(403);
      expect((await waiter.call('POST', path, body)).status).toBe(403);
      expect((await manager.call('POST', path, body)).status).toBe(200);
    }
    const visit = { id: randomUUID(), customerId: await shop.newGuest(), billId: shop.bill(100) };
    for (const person of [cashier, waiter]) {
      expect((await person.call('GET', '/offers')).status).toBe(403);
    }
    expect((await manager.call('GET', '/offers')).status).toBe(200);
    for (const [method, path, body] of [
      ['GET', '/guests', undefined],
      ['GET', '/points', undefined],
      ['POST', '/choices', { subtotalPaise: 100 }],
      ['POST', '/visits', visit],
    ] as const) {
      expect((await waiter.call(method, path, body)).status).toBe(403);
      expect((await cashier.call(method, path, body)).status).toBe(200);
    }
  });
});

describe('two restaurants', () => {
  test('neither sees nor changes the other', async () => {
    const [shop, other] = [await world.restaurant(), await world.restaurant()];
    const guest = await shop.newGuest();
    const billId = shop.bill(10_000);
    const { visitId, guest: seen } = await shop.owner.note(guest, billId);
    const offerId = await shop.offer(TEN);
    const { memberId } = seen;
    for (const path of [`/guests/${memberId}`]) {
      expect((await other.owner.call('GET', path)).status).toBe(404);
    }
    expect((await other.owner.ok('GET', `/guests/${memberId}/visits`)).visits).toEqual([]);
    expect((await other.owner.ok('GET', '/guests')).guests).toEqual([]);
    expect((await other.owner.ok('GET', '/offers')).offers).toEqual([]);
    expect(await other.owner.guest(guest)).toBeNull();
    for (const [path, body] of [
      [`/guests/${memberId}/link`, {}],
      [`/visits/${visitId}/remove`, { id: randomUUID(), reason: 'mistake' }],
      ['/visits', { id: randomUUID(), customerId: guest, billId: shop.bill(100) }],
      ['/picks', { id: randomUUID(), subtotalPaise: 100, what: { offerId } }],
      ['/picks', { id: randomUUID(), subtotalPaise: 100, customerId: guest, what: { offerId } }],
    ] as const) {
      expect((await other.owner.call('POST', path, body)).status, path).toBe(404);
    }
    // The same id is a new offer there, and ours stays as it was.
    await other.offer({ discount: { type: 'percent', value: 99 } }, offerId);
    expect((await shop.owner.ok('GET', '/offers')).offers[0].discount.value).toBe(10);
  });
});

describe('the page of a guest', () => {
  test('has the points and offers, and nothing about the person or the coupons', async () => {
    const levels = [{ name: 'Gold', fromPoints: 30, percent: 200 }];
    const ends = { kind: 'months', months: 12 };
    const shop = await world.restaurant({ rules: { levels, ends } });
    const guest = await shop.newGuest('Meera');
    await shop.owner.note(guest, shop.bill(20_000));
    await shop.offer({ ...TEN, name: 'Ten percent off' });
    await shop.offer({ ...TEN, name: 'Secret', kind: 'coupon', code: 'SECRET' });
    await shop.offer({ ...TEN, name: 'Old', active: false });
    const link = await shop.link(guest);
    const res = await shop.open(link.place, link.guest);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toMatch(/no-store/);
    const page = (await res.json()) as { offers: object[] };
    expect(page).toMatchObject({
      ...{ points: 20, pointPaise: 50, level: null, nextLevel: { name: 'Gold', points: 10 } },
      ending: { points: 20, lastDay: '2027-12-28' },
    });
    expect(page.offers).toMatchObject([{ name: 'Ten percent off' }]);
    expect(JSON.stringify(page)).not.toMatch(/Meera|SECRET|Secret/);
    expect(JSON.stringify(page)).not.toContain(guest);
    const other = await world.restaurant();
    await other.owner.note(await other.newGuest(), other.bill(100));
    const [there] = (await other.owner.ok('GET', '/guests')).guests;
    const theirs = await other.link(there.customerId);
    expect((await shop.open(theirs.place, link.guest)).status).toBe(404);
    expect((await shop.open(link.place, 'nope')).status).toBe(404);
    await shop.deleteGuest(guest);
    expect((await shop.open(link.place, link.guest)).status).toBe(404);
  });
});

describe('a deleted customer', () => {
  test('leaves no name here, cannot be noted again, and their bills still change', async () => {
    const shop = await world.restaurant();
    const guest = await shop.newGuest();
    const billId = shop.bill(10_000);
    const { guest: seen } = await shop.owner.note(guest, billId);
    await shop.deleteGuest(guest);
    expect((await shop.owner.ok('GET', `/guests/${seen.memberId}`)).guest).toMatchObject({
      ...{ name: null, deleted: true },
    });
    const body = { id: randomUUID(), customerId: guest, billId: shop.bill(100) };
    expect((await shop.owner.call('POST', '/visits', body)).status).toBe(404);
    await shop.changeBill(billId, { isVoid: true });
  });
});

describe('the records', () => {
  const TABLES = [
    ...['point_rules', 'members', 'visits', 'visit_ends', 'lots', 'moves'],
    ...['offers', 'offer_terms', 'picks', 'uses', 'use_ends'],
  ];
  test('cannot be changed or deleted, and are all in the download', async () => {
    const shop = await world.restaurant();
    const guest = await shop.newGuest();
    const offerId = await shop.offer(TEN);
    const pick = await shop.owner.pick(10_000, { offerId }, { customerId: guest });
    await shop.changeBill(await shop.billWith(pick), { isVoid: true });
    for (const table of TABLES) {
      expect((await shop.rows(table)).length, table).toBeGreaterThan(0);
      for (const role of ['flicker_app', 'postgres'] as const) {
        for (const statement of [
          `UPDATE dk_rewards_${table} SET created_at = now() WHERE tenant_id = $1`,
          `DELETE FROM dk_rewards_${table} WHERE tenant_id = $1`,
        ]) {
          const run = withClient(world.cluster.url(role, 'data'), async (c) => {
            await c.query(`SELECT set_config('app.tenant_id', $1, false)`, [shop.tenantId]);
            return c.query(statement, [shop.tenantId]);
          });
          await expect(run, `${role} ${statement}`).rejects.toMatchObject({ code: '42501' });
        }
      }
    }
    const res = await shop.owner.send('POST', '/api/export', {});
    expect(res.status).toBe(200);
    const files = unzipSync(new Uint8Array(await res.arrayBuffer()));
    for (const table of TABLES) {
      const text = strFromU8(files[`dk_rewards_${table}.csv`] ?? new Uint8Array());
      expect(text.trim().split('\n').length, table).toBeGreaterThan(1);
    }
  });
});

describe('the dock itself', () => {
  test('works in every state of its switch, and its records match the database', async () => {
    const shop = await world.restaurant();
    const headers = { 'x-email-session': shop.ownerKey };
    const post = (origin: string, recordId: string, body: object) => ({
      method: 'POST',
      headers: {
        ...{ ...headers, origin },
        ...{ 'content-type': 'application/json', 'x-record-id': recordId },
      },
      body: JSON.stringify(body),
    });
    const problems = await runDockMatrix({
      dock: world.dock,
      controlDb: world.get().databases.control,
      dataDb: world.get().dataDb,
      tenantId: shop.tenantId,
      hasOpenItems: false,
      resolveSession: async (c) =>
        c.req.header('x-email-session') === undefined
          ? { tenantId: shop.tenantId }
          : world.get().staff.resolveTenantSession(c),
      setDockControl: (dockId, stopped) =>
        withClient(world.cluster.url('postgres', 'control'), async (c) => {
          await c.query(
            `INSERT INTO dock_controls (dock_id, emergency_stopped) VALUES ($1, $2)
             ON CONFLICT (dock_id) DO UPDATE SET emergency_stopped = $2`,
            [dockId, stopped],
          );
        }),
      setTenantDock: world.setSwitch,
      probeWrite: (app, origin, recordId) => {
        const path = `/api/docks/rewards/offers/${recordId}`;
        const body = { id: recordId, kind: 'automatic', active: true, name: 'Ten', ...TEN };
        return app.request(path, post(origin, recordId, body));
      },
      probeRead: (app) => app.request('/api/docks/rewards/offers', { headers }),
      probeSearch: (app, origin, recordId) => {
        const path = '/api/docks/rewards/guests/find';
        return app.request(path, post(origin, recordId, { customerId: randomUUID() }));
      },
      readContains: async (res, recordId) => {
        const { offers } = (await res.json()) as { offers: { offerId: string }[] };
        return offers.some((o) => o.offerId === recordId);
      },
    });
    expect(problems).toEqual([]);
    const drift = await withClient(world.cluster.url('postgres', 'data'), (c) =>
      schemaDrift(c, [
        ...[schema.pointRules, schema.members, schema.visits, schema.visitEnds, schema.lots],
        ...[schema.moves, schema.offers, schema.offerTerms, schema.picks, schema.uses],
        schema.useEnds,
      ]),
    );
    expect(drift).toEqual([]);
  });

  test('switched off, guests stay readable and nothing changes', async () => {
    const shop = await world.restaurant();
    const guest = await shop.newGuest();
    await shop.owner.note(guest, shop.bill(10_000));
    await shop.turn('rewards', false);
    expect((await shop.owner.guest(guest)).points).toBe(10);
    const body = { id: randomUUID(), customerId: guest, billId: shop.bill(100) };
    expect((await shop.owner.call('POST', '/visits', body)).status).toBeGreaterThanOrEqual(400);
  });
});
