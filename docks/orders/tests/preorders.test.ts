import { randomUUID } from 'node:crypto';
import { withClient } from '@flicker/db/testing';
import { sample } from '@flicker/schemas/testing';
import { describe, expect, it } from 'vitest';
import { chosen, NOON, ordersWorld } from './world';

const w = ordersWorld();
const ITEM = sample.dosa;

/** A phone that scanned the restaurant's own code. */
async function phoneAt(code: string) {
  const app = w.get().app;
  const origin = 'https://app.flicker.example.com';
  const res = await app.request('/api/visits', {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json', 'x-record-id': randomUUID() },
    body: JSON.stringify({ code }),
  });
  expect(res.status, await res.clone().text()).toBeLessThan(300);
  const { visitId } = (await res.json()) as { visitId: string };
  const cookie = res.headers.get('set-cookie')?.split(';')[0] ?? '';
  return async (method: string, path: string, body?: object) => {
    const answer = await app.request(`/api/visits/${visitId}/docks/orders${path}`, {
      method,
      headers: {
        origin,
        cookie,
        'content-type': 'application/json',
        ...(body ? { 'x-record-id': (body as { id?: string }).id ?? randomUUID() } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { status: answer.status, body: (await answer.json()) as any };
  };
}

async function setup() {
  const place = await w.restaurant(['menu']);
  const links = await place.orders.call('POST', '/links', { orderId: null });
  expect(links.status).toBe(200);
  return { place, code: links.body.code as string };
}

/** A diner's takeaway order of one item, priced by the pretend menu. */
async function order(changes: object = {}) {
  const line = chosen(ITEM);
  const priced = await w.fakes().menu.calls.priceItems({
    channel: 'parcel',
    items: [line],
    agreed: [],
  });
  if (!priced.ok) throw new Error('The sample menu did not price it');
  const totalPaise = priced.value.lines[0]?.linePaise;
  return {
    id: randomUUID(),
    name: 'Asha',
    phone: '9000012345',
    pickupAt: null,
    lines: [line],
    totalPaise,
    ...changes,
  };
}

const appOn = (place: { setting: (s: object) => Promise<unknown> }) =>
  place.setting({ takeawayOrdersOnWhatsapp: false });

describe('takeaway from a phone', () => {
  it('goes to WhatsApp unless the restaurant chose the app', async () => {
    const { place, code } = await setup();
    const asked = await w.get().app.request(`/api/public/${code}/docks/orders/place`);
    expect(await asked.json()).toMatchObject({ app: false });
    const phone = await phoneAt(code);
    const refused = await phone('POST', '/preorders', await order());
    expect(refused).toMatchObject({ status: 409, body: { refusal: { reason: 'app_off' } } });
    expect((await place.orders.call('GET', '/preorders')).body.total).toBe(0);
  });

  it('waits for staff, then goes to the kitchen when sent', async () => {
    const { place, code } = await setup();
    await appOn(place);
    const phone = await phoneAt(code);
    const sent = await order();
    const answer = await phone('POST', '/preorders', sent);
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    expect(answer.body.status).toMatch(/^[0-9a-z]{16}$/);
    // A repeat is the same order with the same code.
    expect((await phone('POST', '/preorders', sent)).body).toEqual(answer.body);

    const listed = await place.orders.call('GET', '/preorders');
    expect(listed.body.preorders).toMatchObject([
      { orderId: sent.id, waiting: true, source: 'diner', customerName: 'Asha', token: null },
    ]);
    expect(await place.events(sent.id)).toEqual([]);

    const status = async () =>
      (await phone('GET', `/status/${answer.body.status}`)).body.order.stage;
    expect(await status()).toBe('requested');
    expect((await place.orders.call('POST', `/preorders/${sent.id}/accept`, {})).status).toBe(200);
    expect(await status()).toBe('scheduled');
    const till = await place.till('waiter');
    await till.ok(`/orders/${sent.id}/place`, { token: await till.token() });
    expect(await status()).toBe('accepted');
    expect(await place.events(sent.id)).toContain('accepted');
    await till.ok(`/orders/${sent.id}/stage`, { stage: 'preparing' });
    const board = await phone('GET', '/board');
    expect(board.body.preparing).toHaveLength(1);
    expect(board.body.ready).toEqual([]);
    await till.ok(`/orders/${sent.id}/stage`, { stage: 'ready' });
    expect((await phone('GET', '/board')).body.ready).toHaveLength(1);
    expect(await status()).toBe('ready');
  });

  it('shows the holder of a code that order alone, with no name or phone', async () => {
    const { place, code } = await setup();
    const line = chosen(ITEM);
    const priced = await w.fakes().menu.calls.priceItems({
      channel: 'dine_in',
      items: [line],
      agreed: [],
    });
    const totalPaise = priced.ok ? priced.value.lines[0]?.linePaise : 0;
    const mine = await (await place.till('waiter')).take({ lines: [line], totalPaise });
    const links = await place.orders.call('POST', '/links', { orderId: mine.orderId });
    const again = await place.orders.call('POST', '/links', { orderId: mine.orderId });
    expect(again.body).toEqual(links.body);
    const phone = await phoneAt(code);
    const seen = await phone('GET', `/status/${links.body.status}`);
    expect(Object.keys(seen.body.order).sort()).toEqual(
      ['lines', 'paid', 'pickupAt', 'stage', 'token', 'totalPaise'].sort(),
    );
    expect((await phone('GET', `/status/${'0'.repeat(16)}`)).status).toBe(404);
    expect((await phone('GET', `/status/${mine.orderId}`)).status).toBe(404);

    // Another restaurant's phone cannot use it.
    const other = await setup();
    const theirs = await phoneAt(other.code);
    expect((await theirs('GET', `/status/${links.body.status}`)).status).toBe(404);
    expect((await theirs('GET', '/board')).body.preparing).toEqual([]);
  });

  it('limits what one number can leave waiting, and checks price and time', async () => {
    const { place, code } = await setup();
    await appOn(place);
    const phone = await phoneAt(code);
    const bad = async (changes: object, reason: string) => {
      const res = await phone('POST', '/preorders', await order(changes));
      expect(res, JSON.stringify(res.body)).toMatchObject({
        status: 409,
        body: { refusal: { reason } },
      });
    };
    await bad({ totalPaise: 1 }, 'total_changed');
    await bad({ pickupAt: new Date(NOON.getTime() - 3_600_000).toISOString() }, 'wrong_time');
    await bad({ pickupAt: new Date(NOON.getTime() + 8 * 86_400_000).toISOString() }, 'wrong_time');
    for (let i = 0; i < 3; i++) {
      expect((await phone('POST', '/preorders', await order())).status).toBe(200);
    }
    await bad({}, 'too_many');
  });

  it('stops when Orders is off', async () => {
    const { place, code } = await setup();
    await appOn(place);
    const phone = await phoneAt(code);
    await place.turn('orders', false);
    expect((await w.get().app.request(`/api/public/${code}/docks/orders/place`)).status).toBe(403);
    expect((await phone('POST', '/preorders', await order())).status).toBe(403);
  });

  it('answers a repeat of an order that arrived, though WhatsApp was chosen since', async () => {
    const { place, code } = await setup();
    await appOn(place);
    const phone = await phoneAt(code);
    const sent = await order();
    const first = await phone('POST', '/preorders', sent);
    await w.superuser(`UPDATE dock_settings SET chosen = '{}' WHERE tenant_id = $1`, [
      place.tenantId,
    ]);
    expect((await phone('POST', '/preorders', sent)).body).toEqual(first.body);
    const next = await phone('POST', '/preorders', await order({ phone: '9000054321' }));
    expect(next).toMatchObject({ status: 409, body: { refusal: { reason: 'app_off' } } });
    const [saved] = await w.superuser<{ n: number }>(
      `SELECT count(*)::int AS n FROM customers WHERE tenant_id = $1`,
      [place.tenantId],
    );
    expect(saved?.n).toBe(1);
  });

  it('is refused while our team has ordering in the app turned off, and staff go on', async () => {
    const { place, code } = await setup();
    await appOn(place);
    const phone = await phoneAt(code);
    const sent = await order();
    const first = await phone('POST', '/preorders', sent);
    expect(first.status).toBe(200);
    const stop = (at: string) =>
      withClient(w.cluster.url('postgres', 'control'), (c) =>
        c.query(`UPDATE tenants SET ordering_stopped_at = ${at} WHERE id = $1`, [place.tenantId]),
      );
    const goesToApp = async () =>
      (
        (await (await w.get().app.request(`/api/public/${code}/docks/orders/place`)).json()) as {
          app: boolean;
        }
      ).app;
    expect(await goesToApp()).toBe(true);
    await stop('now()');
    expect(await goesToApp()).toBe(false);
    const next = () => order({ phone: '9000054321' });
    expect(await phone('POST', '/preorders', await next())).toMatchObject({
      status: 409,
      body: { refusal: { reason: 'app_off' } },
    });
    // The answer to the first may have been lost. Refused now, the meal would be ordered twice.
    expect((await phone('POST', '/preorders', sent)).body).toEqual(first.body);
    expect((await place.orders.call('POST', `/preorders/${sent.id}/accept`, {})).status).toBe(200);
    expect((await phone('GET', `/status/${first.body.status}`)).body.order.stage).toBe('scheduled');
    await stop('NULL');
    expect((await phone('POST', '/preorders', await next())).status).toBe(200);
  });

  it('keeps the name typed, leaves the saved one, and empties it on deletion', async () => {
    const { place, code } = await setup();
    await appOn(place);
    const phone = await phoneAt(code);
    await phone('POST', '/preorders', await order({ name: 'Asha' }));
    const second = await order({ name: 'Ravi' });
    await phone('POST', '/preorders', second);
    const list = async () => (await place.orders.call('GET', '/preorders')).body.preorders;
    expect(await list()).toMatchObject([
      { guestName: 'Asha', customerName: 'Asha' },
      { guestName: 'Ravi', customerName: 'Asha' },
    ]);
    expect((await place.orders.call('GET', `/orders/${second.id}`)).body.guestName).toBe('Ravi');

    const [first] = await list();
    const gone = await place.owner.send('POST', `/api/customers/${first.customerId}/delete`, {});
    expect(gone.status).toBe(200);
    expect(await list()).toMatchObject([{ guestName: null }, { guestName: null }]);
  });

  describe('changed on the phone after an answer was lost', () => {
    const waiting = async (place: Awaited<ReturnType<typeof setup>>['place']) =>
      (await place.orders.call('GET', '/preorders')).body.preorders as { orderId: string }[];
    const isRefused = (res: { status: number; body: unknown }, refusal: object) =>
      expect(res, JSON.stringify(res.body)).toMatchObject({ status: 409, body: { refusal } });

    it('is no second order: the phone is shown the first', async () => {
      const { place, code } = await setup();
      await appOn(place);
      const phone = await phoneAt(code);
      const first = await order();
      const answer = await phone('POST', '/preorders', first);
      const changed = await order({ name: 'Asha K', replaces: [randomUUID(), first.id] });
      isRefused(await phone('POST', '/preorders', changed), {
        reason: 'already_here',
        status: answer.body.status,
      });
      expect(await waiting(place)).toMatchObject([{ orderId: first.id }]);
    });

    it('is the only one when the first try arrives late', async () => {
      const { place, code } = await setup();
      await appOn(place);
      const phone = await phoneAt(code);
      const first = await order();
      const changed = await order({ replaces: [first.id] });
      const answer = await phone('POST', '/preorders', changed);
      expect(answer.status, JSON.stringify(answer.body)).toBe(200);
      isRefused(await phone('POST', '/preorders', first), { reason: 'replaced' });
      expect((await phone('POST', '/preorders', changed)).body).toEqual(answer.body);
      expect(await waiting(place)).toMatchObject([{ orderId: changed.id }]);
    });

    it('is one order when both tries arrive at the same moment', async () => {
      const { place, code } = await setup();
      await appOn(place);
      const phone = await phoneAt(code);
      for (let i = 0; i < 3; i++) {
        const first = await order({ phone: `900001234${i}` });
        const changed = await order({ phone: `900001234${i}`, replaces: [first.id] });
        const both = await Promise.all([
          phone('POST', '/preorders', first),
          phone('POST', '/preorders', changed),
        ]);
        expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
        expect(await waiting(place)).toHaveLength(i + 1);
      }
    });

    it('may be ordered once the restaurant turned the first one down', async () => {
      const { place, code } = await setup();
      await appOn(place);
      const phone = await phoneAt(code);
      const first = await order();
      await phone('POST', '/preorders', first);
      const gone = await place.orders.call('POST', `/orders/${first.id}/cancel`, {
        reason: 'Closed',
        approvalId: null,
      });
      expect(gone.status, JSON.stringify(gone.body)).toBe(200);
      const changed = await order({ replaces: [first.id] });
      expect((await phone('POST', '/preorders', changed)).status).toBe(200);
    });

    it('says nothing of an order of another restaurant, or one that staff took', async () => {
      const { place, code } = await setup();
      await appOn(place);
      const other = await setup();
      await appOn(other.place);
      const theirs = await order();
      await (
        await phoneAt(other.code)
      )('POST', '/preorders', theirs);
      const till = await place.till('waiter');
      const line = chosen(ITEM);
      const priced = await w.fakes().menu.calls.priceItems({
        channel: 'dine_in',
        items: [line],
        agreed: [],
      });
      const totalPaise = priced.ok ? priced.value.lines[0]?.linePaise : 0;
      const staffs = await till.take({ lines: [line], totalPaise });
      const mine = await order({ replaces: [theirs.id, staffs.orderId] });
      expect((await (await phoneAt(code))('POST', '/preorders', mine)).status).toBe(200);
    });
  });
});
