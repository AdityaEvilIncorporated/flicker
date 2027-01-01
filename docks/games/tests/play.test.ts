import { randomUUID } from 'node:crypto';
import { describe, expect, test } from 'vitest';
import { gamesWorld, REFERRAL, SCRATCH, STREAK } from './world';

const world = gamesWorld();
const day = (d: string) => new Date(`${d}T06:30:00Z`);
const LOSES = 999;
const WINS_TEA = 250;

describe('a scratch card', () => {
  test('one for each paid bill, and asking again draws nothing new', async () => {
    const shop = await world.restaurant();
    await shop.play(SCRATCH);
    const cashier = await shop.till();
    const billId = shop.bill(50_000);
    world.clock.drawn = WINS_TEA;
    const card = await cashier.card(billId);
    world.clock.drawn = 0;
    expect(await cashier.card(billId)).toBe(card);
    expect(await cashier.prizeOf(card)).toMatchObject({
      ...{ name: 'A free tea', lastDay: '2027-01-27', state: 'open', kind: 'scratch' },
    });
    // Ten taps at once, on two tills.
    const other = await shop.till();
    const next = shop.bill(50_000);
    const all = await Promise.all(
      Array.from({ length: 10 }, (_, i) => (i % 2 ? cashier : other).card(next)),
    );
    expect(new Set(all).size).toBe(1);
    expect(await shop.rows('cards')).toHaveLength(2);
    expect(await shop.rows('wins')).toHaveLength(2);
  });

  test('a corrected bill keeps its card, and brings no second one', async () => {
    const shop = await world.restaurant();
    await shop.play(SCRATCH);
    const first = shop.bill(50_000);
    const card = await shop.owner.card(first);
    const second = await shop.correct(first, 40_000);
    expect(await shop.owner.card(second)).toBe(card);
    expect(await shop.owner.prizeOf(card)).toMatchObject({ state: 'open' });
  });

  test('not for a bill that is not paid, void, given back, too small or old', async () => {
    const shop = await world.restaurant();
    await shop.play({ ...SCRATCH, minSpendPaise: 30_000 });
    const no = (bill: object) => shop.owner.refused('/cards', { id: randomUUID(), bill });
    expect(await no({ billId: shop.bill(50_000, { paid: false }) })).toBe('bill_not_paid');
    expect(await no({ billId: shop.bill(50_000, { isVoid: true }) })).toBe('bill_void');
    expect(await no({ billId: shop.bill(50_000, { refundedPaise: 50_000 }) })).toBe('bill_nothing');
    expect(await no({ billId: shop.bill(29_999) })).toBe('spend_too_low');
    expect(await no({ billId: shop.bill(50_000, { day: '2026-12-25' }) })).toBe('bill_old');
    expect(await no({ billId: randomUUID() })).toBe('bill_missing');
    expect(await no({ reference: 'A 12', spentPaise: 50_000 })).toBe('bill_needed');
    expect(await shop.rows('cards')).toEqual([]);
    await shop.owner.card(shop.bill(30_000, { day: '2026-12-26' }));
  });

  test('without Billing the bill is typed, and its number counts once a day', async () => {
    const shop = await world.restaurant({ docks: [] });
    await shop.play(SCRATCH);
    const card = async (reference: string) =>
      (
        await shop.owner.ok('POST', '/cards', {
          ...{ id: randomUUID(), bill: { reference, spentPaise: 50_000 } },
        })
      ).card.code;
    const first = await card('a 12');
    expect(await card('A  12')).toBe(first);
    expect(await card('A 13')).not.toBe(first);
    expect(JSON.stringify(await shop.rows('bills'))).not.toMatch(/A 12/i);
  });

  test('most cards win nothing, and the guest reads the chances', async () => {
    const shop = await world.restaurant();
    await shop.play(SCRATCH);
    world.clock.drawn = LOSES;
    const card = await shop.owner.card(shop.bill(50_000));
    expect(await shop.owner.prizeOf(card)).toBeNull();
    const res = await shop.open(await shop.placeCode(), `cards/${card}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toMatch(/no-store/);
    expect(await res.json()).toMatchObject({
      prize: null,
      chances: [
        { name: 'A free meal', chance: 100, left: true },
        { name: 'A free tea', chance: 200, left: true },
      ],
    });
  });
});

describe('the budget', () => {
  test('holds when many cards are drawn at once', async () => {
    const shop = await world.restaurant();
    // Three meals fit, and then not even a tea.
    await shop.play({ ...SCRATCH, budgetPaise: 91_000 });
    const tills = [await shop.till(), await shop.till()];
    await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        tills[i % 2]?.call('POST', '/cards', {
          ...{ id: randomUUID(), bill: { billId: shop.bill(50_000) } },
        }),
      ),
    );
    const wins = await shop.rows<{ cost_paise: string }>('wins');
    expect(wins).toHaveLength(3);
    const [game] = await shop.owner.games();
    expect(game).toMatchObject({ state: 'used_up', openPaise: 90_000, givenPaise: 0 });
    expect(
      await shop.owner.refused('/cards', { id: randomUUID(), bill: { billId: shop.bill(100) } }),
    ).toBe('game_over');
  });

  test('a prize that is all won wins nothing, and the others go on', async () => {
    const shop = await world.restaurant();
    const [meal, tea] = SCRATCH.prizes;
    const gameId = await shop.play({ ...SCRATCH, prizes: [{ ...meal, most: 1 }, tea] });
    const draw = async () => shop.owner.prizeOf(await shop.owner.card(shop.bill(50_000)));
    expect(await draw()).toMatchObject({ name: 'A free meal' });
    expect(await draw()).toBeNull();
    world.clock.drawn = WINS_TEA;
    expect(await draw()).toMatchObject({ name: 'A free tea' });
    // A change to the game counts on. Beginning it again does not.
    world.clock.drawn = 0;
    await shop.play({ ...SCRATCH, prizes: [{ ...meal, most: 1 }, tea], prizeDays: 10 }, gameId);
    expect(await draw()).toBeNull();
    await shop.play({ ...SCRATCH, prizes: [{ ...meal, most: 1 }, tea] });
    expect(await draw()).toMatchObject({ name: 'A free meal' });
  });

  test('what nobody collected in time is free again', async () => {
    const shop = await world.restaurant();
    await shop.play({ ...SCRATCH, budgetPaise: 32_000, prizeDays: 5 });
    const prize = await shop.owner.prizeOf(await shop.owner.card(shop.bill(50_000)));
    world.clock.now = day('2027-01-02');
    const late = await shop.owner.prizeOf(await shop.owner.card(shop.bill(50_000)));
    expect(late).toBeNull();
    world.clock.now = day('2027-01-03');
    const refused = await shop.owner.refused(`/wins/${prize?.winId}/give`, { id: randomUUID() });
    expect(refused).toBe('prize_ended');
    const again = await shop.owner.prizeOf(await shop.owner.card(shop.bill(50_000)));
    expect(again).toMatchObject({ name: 'A free meal', lastDay: '2027-01-08' });
  });

  test('no prize is worth more than Rs 10,000, and chances fit in 1,000 cards', async () => {
    const shop = await world.restaurant();
    const [meal, tea] = SCRATCH.prizes;
    for (const prizes of [
      [{ ...meal, costPaise: 1_000_001 }],
      [
        { ...meal, chance: 600 },
        { ...tea, chance: 401 },
      ],
      [meal, meal],
      [],
    ]) {
      const body = { id: randomUUID(), gameId: randomUUID(), ...SCRATCH, prizes };
      expect((await shop.owner.call('POST', '/games', body)).status).toBe(400);
    }
  });

  test('nothing is won after the last day, or when the game is off', async () => {
    const shop = await world.restaurant();
    const gameId = await shop.play({ ...SCRATCH, lastDay: '2026-12-28' });
    const body = () => ({ id: randomUUID(), bill: { billId: shop.bill(50_000) } });
    await shop.owner.ok('POST', '/cards', body());
    world.clock.now = day('2026-12-29');
    expect(await shop.owner.refused('/cards', body())).toBe('game_over');
    await shop.play({ ...SCRATCH, active: false }, gameId);
    expect(await shop.owner.refused('/cards', body())).toBe('game_over');
    expect((await shop.owner.games())[0]?.state).toBe('off');
    await shop.play(SCRATCH);
    // The one before cannot come back with what was left of its budget.
    const old = { id: randomUUID(), gameId, ...SCRATCH };
    expect(await shop.owner.refused('/games', old)).toBe('game_changed');
  });
});

describe('handing over', () => {
  test('happens once, also when two tills press at the same time', async () => {
    const shop = await world.restaurant();
    await shop.play(SCRATCH);
    const tills = [await shop.till(), await shop.till()];
    const prize = await shop.owner.prizeOf(await shop.owner.card(shop.bill(50_000)));
    const path = `/wins/${prize?.winId}/give`;
    const all = await Promise.all(
      Array.from({ length: 8 }, (_, i) => tills[i % 2]?.call('POST', path, { id: randomUUID() })),
    );
    expect(all.map((r) => r?.status).sort()).toEqual([200, ...Array(7).fill(409)]);
    // The same tap sent twice is an answer, not a refusal.
    const [end] = await shop.rows<{ id: string }>('win_ends');
    await shop.owner.ok('POST', path, { id: end?.id });
    expect((await shop.owner.games())[0]).toMatchObject({
      ...{ givenCount: 1, openCount: 0, givenPaise: 30_000, openPaise: 0, played: 1 },
    });
  });

  test('not after the bill was voided or given back, but what was given stays', async () => {
    const shop = await world.restaurant();
    await shop.play(SCRATCH);
    for (const change of [{ isVoid: true }, { refundedPaise: 50_000 }]) {
      const billId = shop.bill(50_000);
      const card = await shop.owner.card(billId);
      await shop.changeBill(billId, change);
      const prize = await shop.owner.prizeOf(card);
      expect(prize?.state).toBe('gone');
      const body = { id: randomUUID() };
      expect(await shop.owner.refused(`/wins/${prize?.winId}/give`, body)).toBe('prize_gone');
    }
    const billId = shop.bill(50_000);
    const prize = await shop.owner.prizeOf(await shop.owner.card(billId));
    await shop.owner.give(prize?.winId ?? '');
    await shop.changeBill(billId, { isVoid: true });
    expect((await shop.owner.games())[0]).toMatchObject({ givenCount: 1, openCount: 0 });
  });

  test('not while the news of a voided bill is still on its way', async () => {
    const shop = await world.restaurant();
    await shop.play(SCRATCH);
    const billId = shop.bill(50_000);
    const prize = await shop.owner.prizeOf(await shop.owner.card(billId));
    world.billing().setBill({ billId, isVoid: true });
    const body = { id: randomUUID() };
    expect(await shop.owner.refused(`/wins/${prize?.winId}/give`, body)).toBe('prize_gone');
  });
});

describe('a streak', () => {
  async function weeks(shop: Awaited<ReturnType<typeof world.restaurant>>, days: string[]) {
    const guest = await shop.newGuest();
    const bills: string[] = [];
    for (const d of days) {
      world.clock.now = day(d);
      const billId = shop.bill(50_000);
      bills.push(billId);
      await shop.owner.note(guest, billId);
    }
    return { guest, bills };
  }

  test('three weeks in a row bring one prize, and the next one begins again', async () => {
    const shop = await world.restaurant();
    await shop.play(STREAK);
    const { guest } = await weeks(shop, ['2026-12-28', '2026-12-30', '2027-01-08']);
    expect(await shop.owner.guest(guest)).toMatchObject({
      streak: { done: 2, times: 3, every: 'week', comeBy: '2027-01-17', doneNow: true },
      prizes: [],
    });
    world.clock.now = day('2027-01-11');
    const after = await shop.owner.note(guest, shop.bill(50_000));
    expect(after.prizes).toMatchObject([{ name: 'A free dosa', lastDay: '2027-02-10' }]);
    expect(after.streak).toMatchObject({ done: 0 });
    world.clock.now = day('2027-01-13');
    expect((await shop.owner.note(guest, shop.bill(50_000))).prizes).toHaveLength(1);
    world.clock.now = day('2027-01-18');
    expect((await shop.owner.note(guest, shop.bill(50_000))).streak?.done).toBe(1);
  });

  test('a week without a visit ends it, and a small bill does not count', async () => {
    const shop = await world.restaurant();
    await shop.play({ ...STREAK, minSpendPaise: 20_000 });
    const { guest } = await weeks(shop, ['2026-12-28', '2027-01-04']);
    world.clock.now = day('2027-01-11');
    expect((await shop.owner.note(guest, shop.bill(19_999))).prizes).toEqual([]);
    world.clock.now = day('2027-01-20');
    const now = await shop.owner.note(guest, shop.bill(50_000));
    expect(now).toMatchObject({ prizes: [], streak: { done: 1 } });
  });

  test('a voided bill in the middle takes the prize back, unless it was handed over', async () => {
    const shop = await world.restaurant();
    await shop.play(STREAK);
    const days = ['2026-12-28', '2027-01-04', '2027-01-11'];
    const { guest, bills } = await weeks(shop, days);
    await shop.changeBill(bills[1] ?? '', { isVoid: true });
    expect(await shop.owner.guest(guest)).toMatchObject({ prizes: [{ state: 'gone' }] });
    // Visits of a prize that is gone count again.
    expect((await shop.owner.guest(guest)).streak?.done).toBe(1);

    const other = await weeks(
      shop,
      days.map((d) => d.replace('12-28', '12-29')),
    );
    const [prize] = (await shop.owner.guest(other.guest)).prizes;
    await shop.owner.give(prize?.winId ?? '');
    await shop.changeBill(other.bills[0] ?? '', { isVoid: true });
    expect(await shop.owner.guest(other.guest)).toMatchObject({
      ...{ prizes: [{ state: 'given' }], streak: { done: 0 } },
    });
  });

  test('a second visit of the same week holds it up', async () => {
    const shop = await world.restaurant();
    await shop.play(STREAK);
    const days = ['2026-12-28', '2026-12-29', '2027-01-04', '2027-01-11'];
    const { guest, bills } = await weeks(shop, days);
    await shop.changeBill(bills[0] ?? '', { isVoid: true });
    expect((await shop.owner.guest(guest)).prizes).toMatchObject([{ state: 'open' }]);
  });

  test('visits before the game began bring nothing', async () => {
    const shop = await world.restaurant();
    await shop.play(REFERRAL);
    const { guest } = await weeks(shop, ['2026-12-28', '2027-01-04']);
    world.clock.now = day('2027-01-11');
    await shop.play(STREAK);
    const now = await shop.owner.note(guest, shop.bill(50_000));
    expect(now).toMatchObject({ prizes: [], streak: { done: 1 } });
  });
});

describe('bringing a friend', () => {
  async function host(shop: Awaited<ReturnType<typeof world.restaurant>>) {
    const customerId = await shop.newGuest('Meera');
    await shop.owner.note(customerId, shop.bill(50_000));
    const { place, guest } = await shop.link(customerId);
    const page = (await (await shop.open(place, `guests/${guest}`)).json()) as {
      invite: { code: string };
    };
    return { customerId, place, invitedBy: page.invite.code };
  }

  test('brings both a prize with the friend’s first paid bill', async () => {
    const shop = await world.restaurant();
    await shop.play(REFERRAL);
    const { customerId, invitedBy } = await host(shop);
    const friend = await shop.newGuest('Dev');
    const note = (who: string, billId: string) => ({
      ...{ id: randomUUID(), customerId: who, bill: { billId }, invitedBy },
    });
    const unpaid = shop.bill(50_000, { paid: false });
    expect(await shop.owner.refused('/visits', note(friend, unpaid))).toBe('bill_not_paid');
    const billId = shop.bill(50_000);
    const seen = await shop.owner.note(friend, billId, { invitedBy });
    expect(seen.prizes).toMatchObject([{ name: 'A free lassi', state: 'open' }]);
    expect(await shop.owner.guest(customerId)).toMatchObject({
      ...{ friends: 1, prizes: [{ name: 'A free thali', state: 'open' }] },
    });
    // Nobody is new twice, and nobody brings themselves.
    expect(await shop.owner.refused('/visits', note(friend, shop.bill(50_000)))).toBe('not_new');
    expect(await shop.owner.refused('/visits', note(customerId, shop.bill(50_000)))).toBe(
      'own_invite',
    );
    // A bill that is given back takes both away.
    await shop.changeBill(billId, { refundedPaise: 50_000 });
    for (const who of [friend, customerId]) {
      expect((await shop.owner.guest(who)).prizes).toMatchObject([{ state: 'gone' }]);
    }
    expect((await shop.owner.guest(customerId)).friends).toBe(0);
  });

  test('stops at the most friends, also when they pay at the same moment', async () => {
    const shop = await world.restaurant();
    await shop.play(REFERRAL);
    const { customerId, invitedBy } = await host(shop);
    const friends = await Promise.all(Array.from({ length: 5 }, () => shop.newGuest('Friend')));
    const answers = await Promise.all(
      friends.map((friend) =>
        shop.owner.call('POST', '/visits', {
          ...{ id: randomUUID(), customerId: friend, bill: { billId: shop.bill(50_000) } },
          invitedBy,
        }),
      ),
    );
    expect(answers.map((a) => a.status).sort()).toEqual([200, 200, 409, 409, 409]);
    expect((await shop.owner.guest(customerId)).prizes).toHaveLength(2);
    expect(await shop.rows('visits')).toHaveLength(3);
  });

  test('the invitation opens nothing of who sent it', async () => {
    const shop = await world.restaurant();
    await shop.play(REFERRAL);
    const { customerId, place, invitedBy } = await host(shop);
    const res = await shop.open(place, `invites/${invitedBy}`);
    const text = await res.text();
    expect(JSON.parse(text)).toMatchObject({ offer: { prize: 'A free lassi' } });
    expect(text).not.toMatch(/Meera/);
    expect((await shop.open(place, `guests/${invitedBy}`)).status).toBe(404);
    expect((await shop.owner.ok('POST', '/find', { guest: invitedBy })).guest).toBeNull();
    await shop.deleteGuest(customerId);
    expect((await shop.open(place, `invites/${invitedBy}`)).status).toBe(404);
  });
});

describe('the wrong guest', () => {
  test('is taken off with a manager’s PIN, and the bill goes to the right one', async () => {
    const shop = await world.restaurant();
    await shop.play({ ...STREAK, every: 'day', times: 2 });
    const [wrong, right] = [await shop.newGuest(), await shop.newGuest()];
    await shop.owner.note(wrong, shop.bill(50_000));
    world.clock.now = day('2026-12-29');
    const billId = shop.bill(50_000);
    const cashier = await shop.till();
    expect((await cashier.note(wrong, billId)).prizes).toHaveLength(1);
    const again = { id: randomUUID(), customerId: right, bill: { billId } };
    expect(await cashier.refused('/visits', again)).toBe('other_guest');
    const { visit } = await cashier.ok('POST', '/bills/find', { bill: { billId } });
    const remove = { id: randomUUID(), reason: 'wrong_guest' };
    const path = `/visits/${visit.visitId}/remove`;
    expect(await cashier.refused(path, remove)).toBe('needs_approval');
    const approvalId = await shop.approve(cashier, visit.visitId);
    const { guest } = await cashier.ok('POST', path, { ...remove, approvalId });
    expect(guest.prizes).toMatchObject([{ state: 'gone' }]);
    expect((await cashier.note(right, billId)).streak).toMatchObject({ done: 1 });
  });
});
