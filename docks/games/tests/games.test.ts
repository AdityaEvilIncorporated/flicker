import { randomUUID } from 'node:crypto';
import { schemaDrift, withClient } from '@flicker/db/testing';
import { runDockMatrix } from '@flicker/dock-sdk/testing';
import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, test } from 'vitest';
import * as schema from '../db/schema';
import { gamesWorld, REFERRAL, SCRATCH, STREAK } from './world';

const world = gamesWorld();

describe('who may do what', () => {
  test('a cashier serves, a manager sets up the games, a waiter does neither', async () => {
    const shop = await world.restaurant();
    const [cashier, waiter, manager] = [
      await shop.till(),
      await shop.till('waiter'),
      await shop.till('manager'),
    ];
    const game = { id: randomUUID(), gameId: randomUUID(), ...SCRATCH };
    for (const person of [cashier, waiter]) {
      expect((await person.call('POST', '/games', game)).status).toBe(403);
      expect((await person.call('GET', '/games')).status).toBe(403);
    }
    await manager.ok('POST', '/games', game);
    await manager.ok('GET', '/games');
    const bill = { billId: shop.bill(50_000) };
    const customerId = await shop.newGuest();
    for (const [method, path, body] of [
      ['GET', '/ready', undefined],
      ['GET', '/guests', undefined],
      ['POST', '/bills/find', { bill }],
      ['POST', '/cards', { id: randomUUID(), bill }],
      ['POST', '/visits', { id: randomUUID(), customerId, bill }],
      ['POST', '/find', { customerId }],
    ] as const) {
      expect((await waiter.call(method, path, body)).status, path).toBe(403);
      await cashier.ok(method, path, body);
    }
    const [win] = await shop.rows<{ id: string }>('wins');
    const give = `/wins/${win?.id}/give`;
    expect((await waiter.call('POST', give, { id: randomUUID() })).status).toBe(403);
    await cashier.ok('POST', give, { id: randomUUID() });
  });

  test('a cashier who gives out a card is not told what it won', async () => {
    const shop = await world.restaurant();
    await shop.play(SCRATCH);
    const body = { id: randomUUID(), bill: { billId: shop.bill(50_000) } };
    const cashier = await shop.till();
    const answer = JSON.stringify([
      await cashier.ok('POST', '/cards', body),
      await cashier.ok('POST', '/bills/find', { bill: body.bill }),
    ]);
    expect(answer).not.toMatch(/meal|tea|drawn|prize/i);
  });
});

describe('two restaurants', () => {
  test('neither sees nor changes the other', async () => {
    const [shop, other] = [await world.restaurant(), await world.restaurant()];
    await shop.play(SCRATCH);
    await shop.play(REFERRAL);
    await other.play(REFERRAL);
    const guest = await shop.newGuest();
    const billId = shop.bill(50_000);
    const card = await shop.owner.card(billId);
    const { memberId } = await shop.owner.note(guest, billId);
    const prize = await shop.owner.prizeOf(card);
    const { place, guest: code } = await shop.link(guest);
    const [member] = await shop.rows<{ invite_code: string }>('members');
    const [visit] = await shop.rows<{ id: string }>('visits');
    expect((await other.owner.call('GET', `/guests/${memberId}`)).status).toBe(404);
    expect((await other.owner.ok('GET', '/guests')).guests).toEqual([]);
    expect((await other.owner.games()).map((g) => g.kind)).toEqual(['referral']);
    expect(await other.owner.guest(guest)).toBeNull();
    expect(await other.owner.ok('POST', '/find', { card })).toEqual({ guest: null, card: null });
    expect((await other.owner.ok('POST', '/find', { guest: code })).guest).toBeNull();
    for (const [path, body] of [
      [`/guests/${memberId}/link`, {}],
      [`/wins/${prize?.winId}/give`, { id: randomUUID() }],
      [`/visits/${visit?.id}/remove`, { id: randomUUID(), reason: 'mistake' }],
      ['/visits', { id: randomUUID(), customerId: guest, bill: { billId: shop.bill(100) } }],
    ] as const) {
      expect((await other.owner.call('POST', path, body)).status, path).toBe(404);
    }
    const invited = {
      ...{ id: randomUUID(), customerId: await other.newGuest() },
      ...{ bill: { billId: shop.bill(50_000) }, invitedBy: member?.invite_code },
    };
    expect(await other.owner.refused('/visits', invited)).toBe('invite_unknown');
    const theirs = await other.placeCode();
    for (const path of [`cards/${card}`, `guests/${code}`, `invites/${member?.invite_code}`]) {
      expect((await shop.open(place, path)).status, path).toBe(200);
      expect((await shop.open(theirs, path)).status, path).toBe(404);
    }
    expect((await shop.owner.prizeOf(card))?.state).toBe('open');
  });
});

describe('the page of a guest', () => {
  test('has the prizes, the streak and the invitation, and nothing about the person', async () => {
    const shop = await world.restaurant();
    await shop.play(SCRATCH);
    await shop.play({ ...STREAK, every: 'day', times: 2 });
    await shop.play(REFERRAL);
    const guest = await shop.newGuest('Meera');
    const billId = shop.bill(50_000);
    await shop.owner.note(guest, billId);
    const card = await shop.owner.card(billId);
    const link = await shop.link(guest);
    const listed = async () => (await shop.owner.ok('GET', '/guests')).guests;
    expect(await listed()).toMatchObject([{ name: 'Meera', open: 1 }]);
    const read = async () =>
      (await (await shop.open(link.place, `guests/${link.guest}`)).json()) as object;
    const page = await read();
    expect(page).toMatchObject({
      prizes: [],
      cards: [{ code: card, prize: 'A free meal', lastDay: '2027-01-27' }],
      streak: { done: 1, times: 2, every: 'day', prize: 'A free dosa' },
      invite: { forGuest: 'A free thali', forFriend: 'A free lassi', minSpendPaise: null },
    });
    expect(JSON.stringify(page)).not.toMatch(/Meera/);
    expect(JSON.stringify(page)).not.toContain(guest);
    world.clock.now = new Date('2026-12-29T06:30:00Z');
    await shop.owner.note(guest, shop.bill(50_000));
    expect(await read()).toMatchObject({ prizes: [{ name: 'A free dosa', kind: 'streak' }] });
    expect(await listed()).toMatchObject([{ name: 'Meera', open: 2 }]);
    await shop.deleteGuest(guest);
    expect((await shop.open(link.place, `guests/${link.guest}`)).status).toBe(404);
  });
});

describe('a deleted customer', () => {
  test('leaves no name here, and their bills still change', async () => {
    const shop = await world.restaurant();
    await shop.play({ ...STREAK, times: 2, every: 'day' });
    const guest = await shop.newGuest();
    const billId = shop.bill(10_000);
    const { memberId } = await shop.owner.note(guest, billId);
    await shop.deleteGuest(guest);
    expect((await shop.owner.ok('GET', `/guests/${memberId}`)).guest).toMatchObject({
      ...{ name: null, deleted: true },
    });
    const body = { id: randomUUID(), customerId: guest, bill: { billId: shop.bill(100) } };
    expect((await shop.owner.call('POST', '/visits', body)).status).toBe(404);
    await shop.changeBill(billId, { isVoid: true });
  });
});

describe('the records', () => {
  const TABLES = [
    ...['terms', 'members', 'bills', 'visits', 'visit_ends', 'cards'],
    ...['referrals', 'wins', 'win_ends'],
  ];
  test('cannot be changed or deleted, and are all in the download', async () => {
    const shop = await world.restaurant();
    await shop.play(SCRATCH);
    await shop.play(REFERRAL);
    await shop.owner.note(await shop.newGuest(), shop.bill(50_000));
    const [host] = await shop.rows<{ invite_code: string }>('members');
    const billId = shop.bill(50_000);
    await shop.owner.card(billId);
    await shop.owner.note(await shop.newGuest(), billId, { invitedBy: host?.invite_code });
    await shop.changeBill(billId, { isVoid: true });
    for (const table of TABLES) {
      expect((await shop.rows(table)).length, table).toBeGreaterThan(0);
      for (const role of ['flicker_app', 'postgres'] as const) {
        for (const statement of [
          `UPDATE dk_games_${table} SET created_at = now() WHERE tenant_id = $1`,
          `DELETE FROM dk_games_${table} WHERE tenant_id = $1`,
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
      const text = strFromU8(files[`dk_games_${table}.csv`] ?? new Uint8Array());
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
    const saved: string[] = [];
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
      // A change takes the place of the game before, so each one adds a prize to those that were saved.
      probeWrite: async (app, origin, recordId) => {
        const prizes = [...saved, recordId].map((id) => ({
          ...{ id, name: 'A free tea', costPaise: 2_000, chance: 1 },
        }));
        const body = { ...SCRATCH, id: recordId, gameId: shop.tenantId, prizes };
        const res = await app.request('/api/docks/games/games', post(origin, recordId, body));
        if (res.ok) saved.push(recordId);
        return res;
      },
      probeRead: (app) => app.request('/api/docks/games/games', { headers }),
      probeSearch: (app, origin, recordId) => {
        const path = '/api/docks/games/find';
        return app.request(path, post(origin, recordId, { customerId: randomUUID() }));
      },
      readContains: async (res, recordId) => {
        const { games } = (await res.json()) as { games: { prizes: { id: string }[] }[] };
        return games.some((g) => g.prizes.some((prize) => prize.id === recordId));
      },
    });
    expect(problems).toEqual([]);
    const drift = await withClient(world.cluster.url('postgres', 'data'), (c) =>
      schemaDrift(c, [
        ...[schema.terms, schema.members, schema.bills, schema.visits, schema.visitEnds],
        ...[schema.cards, schema.referrals, schema.wins, schema.winEnds],
      ]),
    );
    expect(drift).toEqual([]);
  });

  test('switched off, guests and prizes stay readable and nothing changes', async () => {
    const shop = await world.restaurant();
    await shop.play(SCRATCH);
    const guest = await shop.newGuest();
    const billId = shop.bill(50_000);
    const prize = await shop.owner.prizeOf(await shop.owner.card(billId));
    await shop.owner.note(guest, billId);
    await shop.turn('games', false);
    expect((await shop.owner.guest(guest)).prizes).toHaveLength(1);
    for (const [path, body] of [
      ['/cards', { id: randomUUID(), bill: { billId: shop.bill(50_000) } }],
      [`/wins/${prize?.winId}/give`, { id: randomUUID() }],
    ] as const) {
      expect((await shop.owner.call('POST', path, body)).status).toBe(403);
    }
  });
});
