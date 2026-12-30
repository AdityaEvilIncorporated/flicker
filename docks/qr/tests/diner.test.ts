import { randomUUID } from 'node:crypto';
import { sample } from '@flicker/schemas/testing';
import { withNotices, type VisitNotice } from '@flicker/station/live';
import { describe, expect, test, vi } from 'vitest';
import { qrWorld } from './world';

vi.setConfig({ testTimeout: 60_000 });

const world = qrWorld();

const tikka = (lineId: string, grams = 250, note: string | null = null) => ({
  lineId,
  itemId: sample.tikka,
  variantId: null,
  choices: [],
  amount: { unit: 'gram', grams },
  note,
});

/** Runs a request and says which phones were told to look again. */
async function toldBy(work: () => Promise<unknown>): Promise<Set<string>> {
  const told = new Set<string>();
  await withNotices(work, () => undefined, {
    publishVisit: (notices: readonly VisitNotice[]) => {
      for (const notice of notices) told.add(notice.visitId);
    },
  });
  return told;
}

async function room(on: Parameters<typeof world.restaurant>[0] = ['menu']) {
  const shop = await world.restaurant(on);
  const here = await shop.createPlace('room', 'Room 1');
  const there = await shop.createPlace('room', 'Room 2');
  const open = async (code: string) => {
    const phone = await shop.phone().openVisit(code);
    await phone.ok('GET', '/state');
    return phone;
  };
  return { shop, here, there, open };
}

describe('which phones are told', () => {
  test('a dish tells the phones at that place, not another room or restaurant', async () => {
    const { here, there, open } = await room();
    const other = await room();
    const [first, second] = [await open(here.code), await open(here.code)];
    const neighbour = await open(there.code);
    const stranger = await other.open(other.here.code);

    const told = await toldBy(() => first.ok('POST', '/cart/items', { item: tikka(randomUUID()) }));
    expect(told).toEqual(new Set([first.visitId, second.visitId]));
    expect(told.has(neighbour.visitId) || told.has(stranger.visitId)).toBe(false);
  });

  test('a pause or a new waiting time tells every phone of that restaurant only', async () => {
    const { shop, here, there, open } = await room();
    const other = await room();
    const phones = [await open(here.code), await open(there.code)];
    await other.open(other.here.code);
    const everyone = new Set(phones.map((p) => p.visitId));

    for (const change of [{ paused: true }, { waitMinutes: 20 }, { paused: false }]) {
      expect(await toldBy(() => shop.owner.ok('PUT', '/service', change))).toEqual(everyone);
    }
    expect((await toldBy(() => shop.owner.ok('PUT', '/service', { paused: false }))).size).toBe(0);
  });
});

describe('a dish sent again with the same id', () => {
  test('is a repeat only if nothing about it changed', async () => {
    const { here, open } = await room();
    const phone = await open(here.code);
    const id = randomUUID();
    await phone.ok('POST', '/cart/items', { item: tikka(id) });
    expect((await phone.call('POST', '/cart/items', { item: tikka(id) })).status).toBe(200);
    for (const changed of [tikka(id, 500), tikka(id, 250, 'No onion')]) {
      const answer = await phone.call('POST', '/cart/items', { item: changed });
      expect([answer.status, answer.body.reason]).toEqual([409, 'line_differs']);
    }
  });
});

describe('what Orders holds', () => {
  test("is what the diner sees: staff's added and cancelled dishes, and the total", async () => {
    const { shop, here, open } = await room(['menu', 'orders']);
    const phone = await open(here.code);
    const [kept, dropped] = [randomUUID(), randomUUID()];
    await phone.ok('POST', '/cart/items', { item: tikka(kept) });
    await phone.ok('POST', '/cart/items', { item: tikka(dropped, 500) });
    const orderId = randomUUID();
    await phone.ok('POST', '/cart/send', { orderId });
    await shop.owner.ok('POST', `/orders/${orderId}/accept`, {});
    const before = (await phone.ok('GET', '/state')).orders[0];

    const added = { ...before.lines[0], lineId: randomUUID() };
    const order = await world.orders.calls.readOrder({ orderId });
    if (!order.ok) throw new Error('Orders does not have it');
    const template = order.value.lines.find((l) => l.lineId === kept);
    if (template === undefined) throw new Error('Orders lost a line');
    const line = Object.fromEntries(
      Object.entries(template).filter(([key]) => key !== 'cancelled' && key !== 'added'),
    ) as Omit<typeof template, 'cancelled' | 'added'>;
    await world.orders.calls.addLines({
      changeId: randomUUID(),
      orderId,
      lines: [{ ...line, lineId: added.lineId }],
    });
    await world.orders.calls.cancelLine({
      changeId: randomUUID(),
      orderId,
      lineId: dropped,
      reason: 'Ran out',
      approvalId: randomUUID(),
    });

    const after = (await phone.ok('GET', '/state')).orders[0];
    expect(after.lines).toHaveLength(3);
    expect(
      after.lines.find((l: { lineId: string }) => l.lineId === dropped).cancelled,
    ).not.toBeNull();
    expect(after.totalPaise).toBe(2 * template.linePaise);
    expect((await phone.ok('GET', '/orders')).orders[0].totalPaise).toBe(after.totalPaise);
  });
});
