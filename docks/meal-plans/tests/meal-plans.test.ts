import { randomUUID } from 'node:crypto';
import { schemaDrift, withClient } from '@flicker/db/testing';
import { runDockMatrix } from '@flicker/dock-sdk/testing';
import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, test, vi } from 'vitest';
import * as schema from '../db/schema';
import { LUNCH, mealPlansWorld, PLAN, TODAY } from './world';

vi.setConfig({ testTimeout: 30_000 });
const world = mealPlansWorld();
const { clock, later } = world;
const id = () => randomUUID();
const statuses = (answers: readonly { status: number }[]) => answers.map((a) => a.status).sort();

describe('what is on offer', () => {
  test('a change touches nobody who paid, and nothing is sold at an old price', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const plan = await shop.plan({ times: ['dinner', 'lunch', 'lunch'] });
    expect((await till.get('/plans')).plans[0].times).toEqual(['lunch', 'dinner']);
    const { guestId } = await shop.newGuest();
    await till.ok('/passes', shop.sale(guestId, plan));
    const dearer = { ...plan, pricePaise: 350_000, meals: 20 };
    await shop.owner.ok('/plans', dearer);
    expect(await till.refused('/passes', shop.sale(guestId, plan))).toBe('price_changed');
    expect((await till.guest(guestId)).passes).toMatchObject([{ meals: 30, pricePaise: 300_000 }]);
    await shop.owner.ok('/plans', { ...dearer, active: false });
    expect(await till.refused('/passes', shop.sale(guestId, dearer))).toBe('not_on_offer');
  });

  test('only a manager or the owner sets it, and nonsense is turned away', async () => {
    const shop = await world.restaurant();
    const body = { id: id(), ...PLAN };
    expect((await (await shop.till('cashier')).call('POST', '/plans', body)).status).toBe(403);
    await (await shop.till('manager')).ok('/plans', body);
    for (const wrong of [
      ...[{ meals: 0 }, { meals: 1.5 }, { times: [] }, { times: ['tea'] }, { days: 0 }],
      ...[{ pricePaise: 0 }, { name: ' ' }, { days: 367 }],
    ]) {
      const res = await shop.owner.call('POST', '/plans', { ...body, id: id(), ...wrong });
      expect(res.status, JSON.stringify(wrong)).toBe(400);
    }
  });
});

describe('who may', () => {
  test('sell and use meals: who keeps the customer list. Not waiters or the kitchen', async () => {
    const shop = await world.restaurant();
    const { guestId, passId } = await shop.sold();
    for (const role of ['waiter', 'kitchen'] as const) {
      const person = await shop.till(role);
      for (const path of ['/plans', '/guests', `/guests/${guestId}`, '/soon', '/today']) {
        expect((await person.call('GET', path)).status, `${role} ${path}`).toBe(403);
      }
      for (const [path, body] of [
        ['/meals', person.mealBody(guestId)],
        [`/passes/${passId}/pause`, { id: id() }],
        ['/guests/find', { customerId: id() }],
      ] as const) {
        expect((await person.call('POST', path, body)).status, `${role} ${path}`).toBe(403);
      }
    }
    expect((await world.get().app.request('/api/docks/meal-plans/guests')).status).toBe(401);
  });
});

describe('a plan that was paid', () => {
  test('sent twice is one, and keeps who sold it and how it was paid', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const plan = await shop.plan();
    const { guestId } = await shop.newGuest();
    const sale = shop.sale(guestId, plan, { paidHow: 'cash' });
    const answers = await Promise.all([1, 2, 3].map(() => till.call('POST', '/passes', sale)));
    expect(statuses(answers)).toEqual([200, 200, 200]);
    expect(await till.refused('/passes', { ...sale, paidHow: 'upi' })).toBe('id_used');
    expect(await shop.rows('passes')).toMatchObject([
      { paid_how: 'cash', staff_id: expect.any(String), device_id: expect.any(String) },
    ]);
    const [pass] = (await till.guest(guestId)).passes;
    expect(pass).toMatchObject({ left: 30, lastDay: '2027-01-26', state: 'running' });
  });

  test('can begin later, and not in the past', async () => {
    const shop = await world.restaurant();
    const plan = await shop.plan();
    const { guestId } = await shop.newGuest();
    const sale = (firstDay: string) => shop.sale(guestId, plan, { firstDay });
    expect(await shop.owner.refused('/passes', sale('2026-12-27'))).toBe('wrong_day');
    expect(await shop.owner.refused('/passes', sale('2027-02-27'))).toBe('wrong_day');
    await shop.owner.ok('/passes', sale('2026-12-30'));
    expect(await shop.owner.refused('/meals', shop.owner.mealBody(guestId))).toBe('waiting');
    later(2);
    await shop.owner.meal(guestId);
  });

  test('one customer has one page, also when two devices make it at once', async () => {
    const shop = await world.restaurant();
    const { customerId, guestId } = await shop.newGuest();
    const again = await Promise.all(
      [1, 2, 3].map(() => shop.owner.ok('/guests', { id: id(), customerId })),
    );
    expect(again.map((one) => one.guest.guestId)).toEqual([guestId, guestId, guestId]);
  });
});

describe('using a meal', () => {
  test('meals left are the sum of the records', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const { guestId } = await shop.sold({ meals: 2 });
    expect((await till.meal(guestId)).guest.passes[0]?.left).toBe(1);
    expect((await till.get(`/guests/${guestId}`)).hadToday).toEqual(['lunch']);
    expect((await till.meal(guestId, { time: 'dinner' })).guest.passes[0]).toMatchObject({
      ...{ left: 0, state: 'used_up' },
    });
    later(1);
    expect(await till.refused('/meals', till.mealBody(guestId))).toBe('used_up');
    expect(await shop.rows('meals')).toHaveLength(2);
  });

  test('the same request twice is one meal. Its id for something else is refused', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const { guestId } = await shop.sold();
    const body = till.mealBody(guestId);
    const answers = await Promise.all([1, 2, 3].map(() => till.call('POST', '/meals', body)));
    expect(statuses(answers)).toEqual([200, 200, 200]);
    expect(await till.refused('/meals', { ...body, time: 'dinner' })).toBe('id_used');
    expect(await shop.rows('meals')).toHaveLength(1);
  });

  test('two devices at the same moment use one, also the very last one', async () => {
    const shop = await world.restaurant();
    const tills = [await shop.till(), await shop.till('manager')];
    const { guestId } = await shop.sold();
    const answers = await Promise.all(
      [...tills, ...tills].map((one) => one.call('POST', '/meals', one.mealBody(guestId))),
    );
    expect(statuses(answers)).toEqual([200, 409, 409, 409]);
    const last = await shop.sold({ meals: 1 });
    const times = ['lunch', 'dinner', 'lunch', 'dinner'];
    const race = await Promise.all(
      times.map((time) =>
        shop.owner.call('POST', '/meals', shop.owner.mealBody(last.guestId, { time })),
      ),
    );
    expect(statuses(race)).toEqual([200, 409, 409, 409]);
    expect((await shop.owner.guest(last.guestId)).passes[0]?.left).toBe(0);
  });

  test('a second one at the same time of day needs a manager, for that one meal', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const { guestId } = await shop.sold();
    await till.meal(guestId);
    const body = till.mealBody(guestId);
    expect(await till.refused('/meals', body)).toBe('had_already');
    const other = await shop.approve(till, id());
    expect(await till.refused('/meals', { ...body, approvalId: other })).toBe('needs_approval');
    const approvalId = await shop.approve(till, body.id);
    const { guest } = await till.ok('/meals', { ...body, approvalId });
    expect(guest.passes[0].left).toBe(28);
    expect((await till.ok('/meals', { ...body, approvalId })).guest.passes[0].left).toBe(28);
    const more = till.mealBody(guestId, { approvalId });
    expect(await till.refused('/meals', more)).toBe('needs_approval');
    const agreed = (await shop.rows<{ approved_by: string | null }>('meals')).map(
      (one) => one.approved_by,
    );
    expect(agreed).toContain(shop.people.manager);
    // A manager is asked too, but needs no PIN.
    const again = shop.owner.mealBody(guestId);
    expect(await shop.owner.refused('/meals', again)).toBe('had_already');
    await shop.owner.ok('/meals', { ...again, approvalId: id() });
  });

  test('not at another time of day, and not after the last day in India', async () => {
    const shop = await world.restaurant();
    const { guestId } = await shop.sold({ times: ['lunch'], days: 2 });
    const { owner } = shop;
    expect(await owner.refused('/meals', owner.mealBody(guestId, { time: 'dinner' }))).toBe(
      'wrong_time',
    );
    // 23:59 in India on the last day, then midnight.
    clock.now = new Date('2026-12-29T18:29:00Z');
    await owner.meal(guestId);
    clock.now = new Date('2026-12-29T18:30:00Z');
    expect(await owner.refused('/meals', owner.mealBody(guestId))).toBe('over');
  });

  test('comes from the plan that ends first', async () => {
    const shop = await world.restaurant();
    const { guestId, passId } = await shop.sold({ days: 20 });
    const short = shop.sale(guestId, await shop.plan({ days: 5 }));
    await shop.owner.ok('/passes', short);
    await shop.owner.meal(guestId);
    const left = (await shop.owner.guest(guestId)).passes.map((one) => [one.id, one.left]);
    expect(left).toEqual([
      [short.id, 29],
      [passId, 30],
    ]);
  });
});

describe('taking a meal back', () => {
  test('needs a reason and a manager, once, and the meal is left again', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const { guestId } = await shop.sold();
    const meal = await till.meal(guestId);
    const path = `/meals/${meal.id}/take-back`;
    expect((await till.call('POST', path, {})).status).toBe(400);
    expect(await till.refused(path, { reason: 'mistake' })).toBe('needs_approval');
    const approvalId = await shop.approve(till, meal.id);
    const body = { reason: 'mistake', approvalId };
    expect((await till.ok(path, body)).guest.passes[0].left).toBe(30);
    expect((await till.ok(path, body)).guest.passes[0].left).toBe(30);
    expect((await till.get(`/guests/${guestId}`)).hadToday).toEqual([]);
    // The right one can now be had without asking anybody.
    expect((await till.meal(guestId)).guest.passes[0]?.left).toBe(29);
    const { meals, total } = await till.get(`/guests/${guestId}/meals`);
    expect(total).toBe(2);
    expect(meals.map((one: { back: string | null }) => one.back)).toEqual([null, 'mistake']);
    expect(meals[0]).toMatchObject({ by: 'The cashier', plan: 'Monthly lunch', time: 'lunch' });
  });
});

describe('a pause', () => {
  test('moves the last day by the days that were paused, and no meal is used meanwhile', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const { guestId, passId } = await shop.sold({ days: 10 });
    const lastDay = async () => (await till.guest(guestId)).passes[0]?.lastDay;
    expect(await lastDay()).toBe('2027-01-06');
    const pause = { id: id() };
    await till.ok(`/passes/${passId}/pause`, pause);
    await till.ok(`/passes/${passId}/pause`, { id: id() });
    expect(await till.refused('/meals', till.mealBody(guestId))).toBe('paused');
    later(5);
    expect((await till.guest(guestId)).passes[0]).toMatchObject({
      ...{ state: 'paused', pausedFrom: TODAY, lastDay: '2027-01-11' },
    });
    // Longer than the plan would have lasted.
    later(40);
    expect(await till.refused('/meals', till.mealBody(guestId))).toBe('paused');
    await till.ok(`/passes/${passId}/resume`, { id: id() });
    await till.ok(`/passes/${passId}/resume`, { id: id() });
    expect(await lastDay()).toBe('2027-02-15');
    await till.meal(guestId);
    // The old request again pauses nothing.
    expect((await till.ok(`/passes/${passId}/pause`, pause)).guest.passes[0].state).toBe('running');
    expect(await shop.rows('pauses')).toHaveLength(1);
    expect(await shop.rows('resumes')).toHaveLength(1);
  });

  test('wins no day when a meal was had that day, or when it ends the same day', async () => {
    const shop = await world.restaurant();
    const { owner } = shop;
    const { guestId, passId } = await shop.sold({ days: 10 });
    await owner.meal(guestId);
    for (let i = 0; i < 2; i += 1) {
      await owner.ok(`/passes/${passId}/pause`, { id: id() });
      await owner.ok(`/passes/${passId}/resume`, { id: id() });
    }
    expect((await owner.guest(guestId)).passes[0]?.lastDay).toBe('2027-01-06');
    await owner.ok(`/passes/${passId}/pause`, { id: id() });
    later(3);
    await owner.ok(`/passes/${passId}/resume`, { id: id() });
    expect((await owner.guest(guestId)).passes[0]?.lastDay).toBe('2027-01-08');
  });

  test('is only for a plan that runs', async () => {
    const shop = await world.restaurant();
    const { passId } = await shop.sold({ days: 1 });
    later(1);
    expect(await shop.owner.refused(`/passes/${passId}/pause`, { id: id() })).toBe('over');
  });
});

describe('an early end', () => {
  test('is a record with a reason, a sum and the PIN for that very sum', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const { guestId, passId } = await shop.sold();
    const { id: mealId } = await till.meal(guestId);
    const path = `/passes/${passId}/end`;
    const end = { reason: 'moved_away', refundPaise: 290_000, refundHow: 'cash' };
    expect(await till.refused(path, end)).toBe('needs_approval');
    const approvalId = await shop.approve(till, passId, 100_000);
    expect(await till.refused(path, { ...end, approvalId })).toBe('needs_approval');
    const right = await shop.approve(till, passId, 290_000);
    const { guest } = await till.ok(path, { ...end, approvalId: right });
    expect(guest.passes[0]).toMatchObject({ state: 'ended', end });
    await till.ok(path, { ...end, approvalId: right });
    expect(await till.refused(path, { ...end, refundPaise: 1 })).toBe('ended');
    expect(await till.refused('/meals', till.mealBody(guestId, { time: 'dinner' }))).toBe('ended');
    expect(await shop.owner.refused(`/meals/${mealId}/take-back`, { reason: 'mistake' })).toBe(
      'ended',
    );
    expect(await shop.rows('ends')).toMatchObject([
      { refund_paise: '290000', approved_by: shop.people.manager },
    ]);
  });

  test('gives back no more than was paid, and says how', async () => {
    const shop = await world.restaurant();
    const { passId } = await shop.sold();
    const path = `/passes/${passId}/end`;
    const end = (refundPaise: number, refundHow: string | null = 'upi') => ({
      ...{ reason: 'guest_asked', refundPaise, refundHow },
    });
    expect(await shop.owner.refused(path, end(300_001))).toBe('too_much');
    expect((await shop.owner.call('POST', path, end(100, null))).status).toBe(400);
    expect((await shop.owner.call('POST', path, end(0))).status).toBe(400);
    await shop.owner.ok(path, end(0, null));
  });

  test('cash goes in and out of the drawer, once, and nothing else does', async () => {
    const shop = await world.restaurant();
    const payments = (enabled: boolean) =>
      world.setSwitch(shop.tenantId, 'payments', { approved: true, enabled });
    // Without Payments nobody counts a drawer, and the sale goes on.
    await shop.sold({}, undefined, { paidHow: 'cash' });
    expect(world.otherCash).toEqual([]);
    await payments(true);
    const { guestId, planId } = await shop.sold();
    expect(world.otherCash).toEqual([]);
    const sale = shop.sale(guestId, { id: planId, pricePaise: 300_000 }, { paidHow: 'cash' });
    const till = await shop.till();
    await till.ok('/passes', sale);
    await till.ok('/passes', sale);
    expect(world.otherCash).toEqual([300_000]);
    const end = { reason: 'guest_asked', refundPaise: 120_000, refundHow: 'cash' };
    const path = `/passes/${sale.id}/end`;
    expect(await till.refused(path, end)).toBe('needs_approval');
    const approvalId = await shop.approve(till, sale.id, 120_000);
    await till.ok(path, { ...end, approvalId });
    await till.ok(path, { ...end, approvalId });
    expect(world.otherCash).toEqual([300_000, -120_000]);
    expect(world.undone).toEqual([]);
  });

  test('a cash sale that was a mistake is undone in the drawer, if all of it goes back', async () => {
    const shop = await world.restaurant();
    await world.setSwitch(shop.tenantId, 'payments', { approved: true, enabled: true });
    const end = (refundPaise: number) => ({
      ...{ reason: 'sold_by_mistake', refundPaise, refundHow: 'cash' },
    });
    const sell = (paidHow: string) => shop.sold({}, undefined, { paidHow });
    const [whole, part, upi] = [await sell('cash'), await sell('cash'), await sell('upi')];
    await shop.owner.ok(`/passes/${whole.passId}/end`, end(300_000));
    await shop.owner.ok(`/passes/${part.passId}/end`, end(200_000));
    await shop.owner.ok(`/passes/${upi.passId}/end`, end(300_000));
    expect(world.otherCash).toEqual([300_000, 300_000, -300_000, -200_000, -300_000]);
    expect(world.undone).toEqual([whole.passId]);
  });

  test('at the same moment as a meal: both are kept, or the meal is refused', async () => {
    const shop = await world.restaurant();
    const { guestId, passId } = await shop.sold();
    const end = { reason: 'other', refundPaise: 0 };
    const [ended, meal] = await Promise.all([
      shop.owner.call('POST', `/passes/${passId}/end`, end),
      shop.owner.call('POST', '/meals', shop.owner.mealBody(guestId)),
    ]);
    expect(ended.status).toBe(200);
    expect(await shop.rows('meals')).toHaveLength(meal.status === 200 ? 1 : 0);
  });
});

describe('who to remind', () => {
  test('whose plan ends soon or has few meals, once each, and not who has another', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const names = async () =>
      (await till.get('/soon')).soon.map((one: { name: string }) => one.name);
    await shop.sold({ days: 40 }, { name: 'Plenty' });
    const few = await shop.sold({ meals: 3 }, { name: 'Few meals' });
    await shop.sold({ days: 4 }, { name: 'Few days' });
    await shop.sold({ days: 5 }, { name: 'Five days' });
    const paused = await shop.sold({ days: 2 }, { name: 'Away' });
    await till.ok(`/passes/${paused.passId}/pause`, { id: id() });
    const ended = await shop.sold({ days: 2 }, { name: 'Gone' });
    await shop.owner.ok(`/passes/${ended.passId}/end`, { reason: 'other', refundPaise: 0 });
    expect((await names()).sort()).toEqual(['Few days', 'Few meals']);
    // With the next plan paid, there is nothing to remind them of.
    const next = shop.sale(few.guestId, await shop.plan(), { firstDay: '2027-01-27' });
    await till.ok('/passes', next);
    expect(await names()).toEqual(['Few days']);
    later(10);
    expect((await names()).sort()).toEqual(['Few days', 'Five days']);
    later(12);
    expect(await names()).toEqual([]);
  });

  test('a reminder that was opened is noted, and the day shows', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const { passId, customerId } = await shop.sold({ days: 2 }, { phone: '9000012349' });
    const [one] = (await till.get('/soon')).soon;
    expect(one).toMatchObject({ hasPhone: true, agreed: false, pass: { remindedAt: null } });
    expect(JSON.stringify(one)).not.toContain('9000012349');
    const yes = await till.send('POST', `/api/customers/${customerId}/consent`, { agreed: true });
    expect(yes.status).toBeLessThan(300);
    await till.ok(`/passes/${passId}/reminded`, { id: id() });
    const [now] = (await till.get('/soon')).soon;
    expect(now).toMatchObject({ agreed: true, pass: { remindedAt: LUNCH.toISOString() } });
  });

  test('counts the meals of today', async () => {
    const shop = await world.restaurant();
    for (let i = 0; i < 2; i += 1) await shop.owner.meal((await shop.sold()).guestId);
    const { today } = await shop.owner.get('/today');
    expect(today.map((one: { count: number }) => one.count)).toEqual([0, 2, 0]);
  });
});

describe('the guest’s page', () => {
  test('opens by its code, and tells a stranger nothing about them', async () => {
    const shop = await world.restaurant();
    const person = { name: 'Meera', phone: '9000012346' };
    const { guestId, customerId, passId } = await shop.sold({}, person);
    const link = await shop.owner.ok(`/guests/${guestId}/link`, {});
    expect(link.guest).toMatch(/^[0-9a-hjkmnp-tv-z]{16}$/);
    const res = await shop.open(link.place, link.guest);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({
      restaurant: 'Cafe',
      plans: [
        {
          ...{ name: 'Monthly lunch', meals: 30, left: 30, times: ['lunch', 'dinner'] },
          ...{ firstDay: TODAY, lastDay: '2027-01-26', state: 'running' },
        },
      ],
    });
    for (const secret of ['Meera', '9000012346', guestId, customerId, passId, '300000']) {
      expect(text).not.toContain(secret);
    }
    const found = await shop.owner.ok('/guests/find', { code: link.guest });
    expect(found.guest.guestId).toBe(guestId);
    const other = await world.restaurant();
    const theirs = await other.owner.ok(`/guests/${(await other.sold()).guestId}/link`, {});
    for (const [place, guest] of [
      [link.place, '0000000000000000'],
      [link.place, guestId],
      [link.place, theirs.guest],
      [theirs.place, link.guest],
    ]) {
      expect((await shop.open(place, guest)).status).toBe(404);
    }
    await shop.turn(false);
    expect((await shop.open(link.place, link.guest)).status).toBe(403);
  });

  test('closes with a deleted customer. Their plan can only be ended', async () => {
    const shop = await world.restaurant();
    const { guestId, customerId, passId } = await shop.sold({}, { name: 'Meera' });
    const link = await shop.owner.ok(`/guests/${guestId}/link`, {});
    await shop.deleteCustomer(customerId);
    expect((await shop.open(link.place, link.guest)).status).toBe(404);
    expect((await shop.owner.ok('/guests/find', { code: link.guest })).guest).toBeNull();
    expect(await shop.owner.guest(guestId)).toMatchObject({ name: null, deleted: true });
    const meal = await shop.owner.call('POST', '/meals', shop.owner.mealBody(guestId));
    expect(meal.status).toBe(404);
    expect((await shop.owner.get('/soon')).soon).toEqual([]);
    await shop.owner.ok(`/passes/${passId}/end`, { reason: 'other', refundPaise: 0 });
  });
});

describe('the dock itself', () => {
  test('its records cannot be changed or deleted, by the app or by the owner of the tables', async () => {
    const shop = await world.restaurant();
    const { owner } = shop;
    const { guestId, passId } = await shop.sold();
    const meal = await owner.meal(guestId);
    await owner.ok(`/meals/${meal.id}/take-back`, { reason: 'mistake' });
    await owner.ok(`/passes/${passId}/pause`, { id: id() });
    await owner.ok(`/passes/${passId}/resume`, { id: id() });
    await owner.ok(`/passes/${passId}/reminded`, { id: id() });
    await owner.ok(`/passes/${passId}/end`, { reason: 'other', refundPaise: 0 });
    const tables = ['guests', 'passes', 'meals', 'taken_back', 'pauses', 'resumes', 'ends'];
    for (const role of ['flicker_app', 'postgres'] as const) {
      for (const table of [...tables, 'reminders', 'plans']) {
        const statements = [
          `DELETE FROM dk_meal_plans_${table} WHERE tenant_id = $1`,
          ...(table === 'plans'
            ? []
            : [`UPDATE dk_meal_plans_${table} SET id = id WHERE tenant_id = $1`]),
        ];
        for (const statement of statements) {
          const run = withClient(world.cluster.url(role, 'data'), async (c) => {
            await c.query(`SELECT set_config('app.tenant_id', $1, false)`, [shop.tenantId]);
            return c.query(statement, [shop.tenantId]);
          });
          await expect(run, `${role} ${statement}`).rejects.toMatchObject({ code: '42501' });
        }
      }
    }
  });

  test('works in every state of its switch, and its records match the database', async () => {
    const shop = await world.restaurant();
    await shop.sold();
    const { customerId } = await shop.newGuest();
    void customerId;
    const person = id();
    await world.superuser(`INSERT INTO customers (tenant_id, id, name) VALUES ($1, $2, 'Dev')`, [
      ...[shop.tenantId, person],
    ]);
    const headers = { 'x-email-session': shop.ownerKey };
    const sending = (origin: string, recordId: string) => ({
      ...{ ...headers, origin, 'content-type': 'application/json', 'x-record-id': recordId },
    });
    const problems = await runDockMatrix({
      dock: world.dock,
      controlDb: world.get().databases.control,
      dataDb: world.get().dataDb,
      tenantId: shop.tenantId,
      resolveSession: async (c) =>
        c.req.header('x-email-session') === undefined
          ? { tenantId: shop.tenantId }
          : world.get().staff.resolveTenantSession(c),
      setDockControl: async (dockId, stopped) => {
        await world.control(
          `INSERT INTO dock_controls (dock_id, emergency_stopped) VALUES ($1, $2)
           ON CONFLICT (dock_id) DO UPDATE SET emergency_stopped = $2`,
          [dockId, stopped],
        );
      },
      setTenantDock: world.setSwitch,
      probeWrite: (app, origin, recordId) =>
        app.request('/api/docks/meal-plans/plans', {
          method: 'POST',
          headers: sending(origin, recordId),
          body: JSON.stringify({ id: recordId, ...PLAN }),
        }),
      probeRead: (app) => app.request('/api/docks/meal-plans/plans', { headers }),
      probeSearch: (app, origin, recordId) =>
        app.request('/api/docks/meal-plans/guests/find', {
          method: 'POST',
          headers: sending(origin, recordId),
          body: JSON.stringify({ customerId: person }),
        }),
      readContains: async (res, recordId) =>
        ((await res.json()) as { plans: { id: string }[] }).plans.some((p) => p.id === recordId),
    });
    expect(problems).toEqual([]);
    const drift = await withClient(world.cluster.url('postgres', 'data'), (c) =>
      schemaDrift(c, [
        ...[schema.plans, schema.guests, schema.passes, schema.meals, schema.takenBack],
        ...[schema.pauses, schema.resumes, schema.ends, schema.reminders],
      ]),
    );
    expect(drift).toEqual([]);
  });

  test('read-only, what was paid is still served, and nothing new is sold', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const { guestId, passId, planId } = await shop.sold();
    await world.control(
      `UPDATE tenant_docks SET trial_ends_at = now() - interval '1 day' WHERE tenant_id = $1`,
      [shop.tenantId],
    );
    await till.meal(guestId);
    await till.ok(`/passes/${passId}/pause`, { id: id() });
    await till.ok(`/passes/${passId}/resume`, { id: id() });
    const sale = shop.sale(guestId, { id: planId, pricePaise: 300_000 });
    expect((await till.call('POST', '/passes', sale)).status).toBe(403);
    expect((await shop.owner.call('POST', '/plans', { id: id(), ...PLAN })).status).toBe(403);
    const link = await till.call('GET', `/guests/${guestId}`);
    expect(link.status).toBe(200);
  });

  test('switched off it names the meals that are paid, and then only shows them', async () => {
    const shop = await world.restaurant();
    const { guestId, passId } = await shop.sold();
    const off = await shop.owner.send('POST', '/api/docks/meal-plans/disable', {});
    expect(off.status).toBe(409);
    expect(await off.json()).toMatchObject({
      openItemsTotal: 1,
      openItems: [{ id: passId, label: 'Monthly lunch, 30 of 30 meals left' }],
    });
    await shop.turn(false);
    expect((await shop.owner.guest(guestId)).passes).toHaveLength(1);
    for (const [path, body] of [
      ['/meals', shop.owner.mealBody(guestId)],
      [`/passes/${passId}/pause`, { id: id() }],
      ['/plans', { id: id(), ...PLAN }],
    ] as const) {
      expect((await shop.owner.call('POST', path, body)).status, path).toBe(403);
    }
  });

  test('another restaurant sees and changes nothing', async () => {
    const [a, b] = [await world.restaurant(), await world.restaurant()];
    const { guestId, customerId, passId, planId } = await a.sold({ days: 2 });
    const meal = await a.owner.meal(guestId);
    expect(await b.owner.get('/guests')).toMatchObject({ guests: [], total: 0 });
    expect((await b.owner.get('/plans')).plans).toEqual([]);
    expect((await b.owner.get('/soon')).soon).toEqual([]);
    expect((await b.owner.get(`/guests/${guestId}/meals`)).total).toBe(0);
    expect((await b.owner.call('GET', `/guests/${guestId}`)).status).toBe(404);
    expect((await b.owner.ok('/guests/find', { customerId })).guest).toBeNull();
    const own = await b.newGuest();
    const sale = b.sale(own.guestId, { id: planId, pricePaise: 300_000 });
    expect(await b.owner.refused('/passes', sale)).toBe('not_on_offer');
    expect(await b.owner.refused(`/meals/${meal.id}/take-back`, { reason: 'mistake' })).toBe(
      'not_found',
    );
    for (const [path, body] of [
      ['/guests', { id: id(), customerId }],
      ['/meals', b.owner.mealBody(guestId)],
      [`/guests/${guestId}/link`, {}],
      [`/passes/${passId}/pause`, { id: id() }],
      [`/passes/${passId}/resume`, { id: id() }],
      [`/passes/${passId}/reminded`, { id: id() }],
      [`/passes/${passId}/end`, { reason: 'other', refundPaise: 0 }],
    ] as const) {
      expect((await b.owner.call('POST', path, body)).status, path).toBe(404);
    }
    expect((await a.owner.guest(guestId)).passes).toMatchObject([{ left: 29, state: 'running' }]);
  });

  test("the owner's download has all of it", async () => {
    const shop = await world.restaurant();
    const { guestId, passId } = await shop.sold();
    const meal = await shop.owner.meal(guestId);
    await shop.owner.ok(`/meals/${meal.id}/take-back`, { reason: 'not_eaten' });
    await shop.owner.ok(`/passes/${passId}/end`, { reason: 'moved_away', refundPaise: 0 });
    const res = await shop.owner.send('POST', '/api/export', {});
    const files = unzipSync(new Uint8Array(await res.arrayBuffer()));
    const file = (name: string) =>
      strFromU8(files[`dk_meal_plans_${name}.csv`] ?? new Uint8Array());
    expect(file('plans')).toContain('Monthly lunch');
    expect(file('passes')).toContain('upi');
    expect(file('meals')).toContain(meal.id);
    expect(file('taken_back')).toContain('not_eaten');
    expect(file('ends')).toContain('moved_away');
  });
});
