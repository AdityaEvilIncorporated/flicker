import { randomUUID } from 'node:crypto';
import type { TicketLine } from '@flicker/schemas';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { kitchenWorld, NOON, priced, typed } from './world';

/** What devices saved without internet, arriving late, twice, or after others were quicker. */
vi.setConfig({ testTimeout: 30_000 });
const world = kitchenWorld();
beforeEach(() => {
  world.clock.now = NOON;
  world.orders.setSwitch('on');
});

const held = (reason: string) => ({ reason });
const at = (minutes: number) => new Date(NOON.getTime() + minutes * 60_000);

type State = 'new' | 'preparing' | 'ready' | 'served';
const cook = (orderId: string, lineIds: string[], from: State, to: State) => ({
  orderId,
  label: 'T4',
  ...(to === 'served' ? {} : { to }),
  items: lineIds.map((lineId) => ({ lineId, part: 0, from, what: '1 × Masala Dosa' })),
});

/** An order in the pretend Orders. The kitchen has not heard of it yet. */
async function takeOrder(lines: ReturnType<typeof priced>[]) {
  const orderId = randomUUID();
  const answer = await world.orders.calls.takeOrder({
    changeId: randomUUID(),
    orderId,
    channel: 'dine_in',
    place: { kind: 'table', placeId: randomUUID(), name: 'T4', sittingId: randomUUID() },
    note: null,
    lines,
  });
  expect(answer.ok).toBe(true);
  return orderId;
}
const cancel = (orderId: string, lineId: string) =>
  world.orders.calls.cancelLine({
    changeId: randomUUID(),
    orderId,
    lineId,
    reason: 'Too slow',
    approvalId: randomUUID(),
  });
const dish = (changes: Partial<TicketLine> = {}) => priced(changes);

describe('one device', () => {
  test('types a ticket, cooks and serves it, and keeps the time it happened', async () => {
    const place = await world.restaurant();
    const id = randomUUID();
    const [idli, vada] = [typed({ name: 'Idli' }), typed({ name: 'Vada' })];
    const ticket = { to: { label: 'T4' }, note: 'Birthday', lines: [idli, vada] };
    world.wait(40);
    expect(await place.sync('ticket.add', ticket, { id, madeAt: at(0) })).toBe('saved');
    expect(await place.kitchen.board()).toMatchObject([
      { orderId: id, label: 'T4', note: 'Birthday', sentAt: at(0).toISOString() },
    ]);
    const more = typed({ name: 'Tea' });
    const add = { to: { orderId: id, label: 'T4' }, note: null, lines: [more] };
    expect(await place.sync('ticket.add', add, { madeAt: at(1) })).toBe('saved');

    const both = [idli.lineId, vada.lineId];
    await place.sync('items.cook', cook(id, both, 'new', 'preparing'), { madeAt: at(2) });
    await place.sync('items.cook', cook(id, both, 'preparing', 'ready'), { madeAt: at(9) });
    const one = await place.kitchen.item('Idli');
    expect(one).toMatchObject({ state: 'ready' });
    const [times] = await world.superuser<{ ready_at: Date }>(
      'SELECT ready_at FROM dk_kitchen_items WHERE tenant_id = $1 AND line_id = $2',
      [place.tenantId, idli.lineId],
    );
    expect(times?.ready_at).toEqual(at(9));
    await place.sync('items.serve', cook(id, [idli.lineId], 'ready', 'served'));
    expect(await place.states(id)).toEqual({
      [idli.lineId]: 'served',
      [vada.lineId]: 'ready',
      [more.lineId]: 'new',
    });
    // The mistake is put right: back from where it was.
    await place.sync('items.cook', cook(id, [vada.lineId], 'ready', 'preparing'));
    expect(await place.states(id)).toMatchObject({ [vada.lineId]: 'preparing' });
  });

  test('a clock that is ahead or behind gives no time that cannot be', async () => {
    const place = await world.restaurant();
    const id = randomUUID();
    const idli = typed({ name: 'Idli' });
    const ticket = { to: { label: 'T4' }, note: null, lines: [idli] };
    await place.sync('ticket.add', ticket, { id, madeAt: at(60) });
    expect((await place.kitchen.board())[0]?.sentAt).toBe(NOON.toISOString());
    // Ready before it was sent: the cook had it by QR, and their clock is slow.
    await place.sync('items.cook', cook(id, [idli.lineId], 'new', 'ready'), { madeAt: at(-30) });
    expect(await place.states(id)).toEqual({ [idli.lineId]: 'ready' });
    await place.sync('items.serve', cook(id, [idli.lineId], 'ready', 'served'));
    // It says nothing about how long cooking takes.
    expect((await place.kitchen.ok('GET', '/done')).today.averageSeconds).toBeNull();
  });

  test('a tap whose answer was lost, then saved on the device, happens once', async () => {
    const place = await world.restaurant();
    const id = randomUUID();
    const idli = typed({ name: 'Idli' });
    const ticket = { to: { label: 'T4' }, note: null, lines: [idli] };
    await place.kitchen.ok('POST', '/tickets', { id, ...ticket });
    expect(await place.sync('ticket.add', ticket, { id })).toBe('saved');
    expect(await place.kitchen.board()).toHaveLength(1);

    const change = randomUUID();
    const item = await place.kitchen.item('Idli');
    expect((await place.kitchen.move('ready', [item], change)).status).toBe(200);
    // The cook took it back since. The late copy must not make it ready again.
    const ready = await place.kitchen.item('Idli');
    expect((await place.kitchen.move('preparing', [ready])).status).toBe(200);
    const late = cook(id, [idli.lineId], 'new', 'ready');
    expect(await place.sync('items.cook', late, { id: change })).toBe('saved');
    expect(await place.states(id)).toEqual({ [idli.lineId]: 'preparing' });
    expect((await place.sent(id)).filter((e) => e === 'ready')).toHaveLength(1);
  });

  test('lets a held course start', async () => {
    const place = await world.restaurant();
    const id = randomUUID();
    const kulfi = typed({ name: 'Kulfi', course: 2, hold: true });
    await place.sync('ticket.add', { to: { label: 'T4' }, note: null, lines: [kulfi] }, { id });
    expect(await place.states(id)).toEqual({ [kulfi.lineId]: 'held' });
    const start = { orderId: id, label: 'T4', course: 2 };
    expect(await place.sync('course.start', start)).toBe('saved');
    expect(await place.sync('course.start', start)).toBe('saved');
    expect(await place.states(id)).toEqual({ [kulfi.lineId]: 'new' });
    const gone = place.sync('course.start', { ...start, course: 3 });
    await expect(gone).rejects.toMatchObject(held('missing_record'));
  });

  test('says that the kitchen was told, and only of what was said', async () => {
    const place = await world.restaurant();
    await place.kitchen.station('Counter', { screen: false, spoken: true });
    const { stations } = await place.kitchen.ok('GET', '/stations');
    const counter = stations.find((s: { name: string }) => s.name === 'Counter').id;
    const id = randomUUID();
    const chai = typed({ name: 'Chai', stationId: counter });
    await place.sync('ticket.add', { to: { label: 'T4' }, note: null, lines: [chai] }, { id });
    const untold = async () => (await place.kitchen.ok('GET', '/to-tell')).tickets;
    expect(await untold()).toHaveLength(1);
    const told = { orderId: id, label: 'T4', ticketIds: [], lineIds: [chai.lineId] };
    expect(await place.sync('order.told', told)).toBe('saved');
    expect(await place.sync('order.told', told)).toBe('saved');
    expect(await untold()).toEqual([]);
    const other = { ...told, lineIds: [randomUUID()] };
    await expect(place.sync('order.told', other)).rejects.toMatchObject(held('missing_record'));
  });
});

describe('an order that came by QR', () => {
  test('while the kitchen is read-only: what it has is finished, and nothing new comes in', async () => {
    const place = await world.restaurant();
    const [known, unknown] = [dish({ name: 'Idli' }), dish({ name: 'Vada' })];
    const open = await takeOrder([known]);
    await place.hear('orders.order.accepted', open);
    const late = { mayBegin: false };
    expect(await place.sync('items.cook', cook(open, [known.lineId], 'new', 'ready'), late)).toBe(
      'saved',
    );
    expect(await place.states(open)).toEqual({ [known.lineId]: 'ready' });

    const fresh = await takeOrder([unknown]);
    const body = cook(fresh, [unknown.lineId], 'new', 'ready');
    const change = { id: randomUUID() };
    await expect(place.sync('items.cook', body, { ...change, ...late })).rejects.toMatchObject(
      held('missing_record'),
    );
    expect(await place.states(fresh)).toEqual({});
    // Paid: the held one can still be taken.
    expect(await place.sync('items.cook', body, { ...change, accepted: true })).toBe('saved');
  });

  test('is ready before Orders’ message arrives: one ticket, ready once', async () => {
    const place = await world.restaurant();
    const lines = [dish({ name: 'Idli' }), dish({ name: 'Vada' })];
    const orderId = await takeOrder(lines);
    const [first, second] = lines.map((l) => l.lineId);
    const body = cook(orderId, [first ?? ''], 'new', 'ready');
    expect(await place.sync('items.cook', body)).toBe('saved');
    await place.hear('orders.order.accepted', orderId);
    await place.hear('orders.order.accepted', orderId);
    expect(await place.states(orderId)).toEqual({ [first ?? '']: 'ready', [second ?? '']: 'new' });
    expect(await place.kitchen.board()).toMatchObject([
      { mark: 'new', label: 'T4', items: [{ name: 'Idli' }, { name: 'Vada' }] },
    ]);
    // From two phones, the cook's and the one it was passed to: another record of the same tap.
    await place.sync('items.cook', cook(orderId, [second ?? ''], 'new', 'ready'));
    await place.sync('items.cook', cook(orderId, [second ?? ''], 'new', 'ready'));
    expect((await place.sent(orderId)).filter((e) => e === 'ready')).toHaveLength(1);
  });

  test('is cooked though it still waits for payment, and then taken as usual', async () => {
    const place = await world.restaurant();
    const lines = [dish({ name: 'Idli' })];
    const orderId = await takeOrder(lines);
    world.orders.setStage(orderId, 'waiting');
    const lineId = lines[0]?.lineId ?? '';
    await place.sync('items.cook', cook(orderId, [lineId], 'new', 'preparing'));
    world.orders.setStage(orderId, 'accepted');
    await place.hear('orders.order.accepted', orderId);
    expect(await place.states(orderId)).toEqual({ [lineId]: 'preparing' });
  });

  test.each(['served', 'collected'] as const)(
    '%s before the kitchen heard of it: each tap is saved, and nothing comes back',
    async (stage) => {
      for (const heard of [false, true]) {
        const place = await world.restaurant();
        const lines = [dish({ name: 'Idli', course: 1 }), dish({ name: 'Vada', course: 2 })];
        const orderId = await takeOrder(lines);
        const [idli, vada] = [lines[0]?.lineId ?? '', lines[1]?.lineId ?? ''];
        world.orders.setStage(orderId, stage);
        if (heard) await place.hear('orders.order.stage_changed', orderId);
        const label = 'T4';
        const told = { orderId, label, ticketIds: [], lineIds: [idli, vada] };
        for (const accepted of [false, true]) {
          const sync = (kind: Parameters<typeof place.sync>[0], body: object) =>
            place.sync(kind, body, { id: randomUUID(), accepted });
          expect(await sync('items.cook', cook(orderId, [idli], 'new', 'preparing'))).toBe('saved');
          expect(await sync('items.cook', cook(orderId, [idli], 'preparing', 'ready'))).toBe(
            'saved',
          );
          expect(await sync('items.serve', cook(orderId, [idli, vada], 'ready', 'served'))).toBe(
            'saved',
          );
          expect(await sync('course.start', { orderId, label, course: 2 })).toBe('saved');
          expect(await sync('order.told', told)).toBe('saved');
          // What Orders does not know of may still be on its way.
          for (const [kind, body] of [
            ['items.cook', cook(orderId, [idli, randomUUID()], 'new', 'ready')],
            ['course.start', { orderId, label, course: 3 }],
            ['order.told', { ...told, lineIds: [idli, randomUUID()] }],
          ] as const) {
            await expect(sync(kind, body)).rejects.toMatchObject(held('missing_record'));
          }
        }
        await place.hear('orders.order.accepted', orderId);
        expect(await place.kitchen.board()).toEqual([]);
        expect((await place.kitchen.ok('GET', '/to-tell')).tickets).toEqual([]);
      }
    },
  );

  test('a course that was cancelled before the kitchen heard of it needs no start', async () => {
    const place = await world.restaurant();
    const lines = [dish({ name: 'Idli' }), dish({ name: 'Kheer', course: 2, hold: true })];
    const orderId = await takeOrder(lines);
    await cancel(orderId, lines[1]?.lineId ?? '');
    const body = { orderId, label: 'T4', course: 2 };
    expect(await place.sync('course.start', body)).toBe('saved');
  });

  test('a combo is ready part by part', async () => {
    const place = await world.restaurant();
    const part = (name: string) => ({
      itemId: randomUUID(),
      categoryId: randomUUID(),
      name,
      count: 1,
    });
    const lines = [dish({ name: 'Thali', parts: [part('Rice'), part('Dal')] })];
    const orderId = await takeOrder(lines);
    const lineId = lines[0]?.lineId ?? '';
    const items = [{ lineId, part: 2, from: 'new', what: '1 × Dal' }];
    await place.sync('items.cook', { orderId, label: 'T4', to: 'ready', items });
    expect((await place.kitchen.item('Dal')).state).toBe('ready');
    expect((await place.kitchen.item('Rice')).state).toBe('new');
  });

  test('that has not arrived is said to be missing, and the tap counts once it has', async () => {
    const place = await world.restaurant();
    const lines = [dish()];
    const id = randomUUID();
    const orderId = randomUUID();
    const body = cook(orderId, [lines[0]?.lineId ?? ''], 'new', 'ready');
    const early = place.sync('items.cook', body, { id });
    await expect(early).rejects.toMatchObject(held('missing_record'));
    const arrived = await takeOrder(lines);
    await expect(place.sync('items.cook', { ...body, orderId: arrived }, { id })).resolves.toBe(
      'saved',
    );
  });
});

describe('others were quicker', () => {
  test('food that nobody wants any more was made: someone is told', async () => {
    const place = await world.restaurant();
    const lines = [dish({ name: 'Idli' }), dish({ name: 'Vada' })];
    const orderId = await takeOrder(lines);
    const [idli, vada] = [lines[0]?.lineId ?? '', lines[1]?.lineId ?? ''];
    await place.hear('orders.order.accepted', orderId);
    await cancel(orderId, idli);
    await place.hear('orders.order.line_cancelled', orderId);
    const both = cook(orderId, [idli, vada], 'new', 'ready');
    expect(await place.sync('items.cook', both)).toBe('cancelled_meanwhile');
    expect(await place.states(orderId)).toEqual({ [idli]: 'cancelled', [vada]: 'ready' });
    // Cancelled before the kitchen ever got it.
    const next = [dish({ name: 'Poha' }), dish({ name: 'Tea' })];
    const other = await takeOrder(next);
    await cancel(other, next[0]?.lineId ?? '');
    const all = next.map((l) => l.lineId);
    expect(await place.sync('items.cook', cook(other, all, 'new', 'ready'))).toBe(
      'cancelled_meanwhile',
    );
  });

  test('cooking never goes back by a late tap, unless it was meant to', async () => {
    const place = await world.restaurant();
    const { orderId, lineIds } = await place.kitchen.type('T4', ['Idli']);
    const id = lineIds[0] ?? '';
    await place.kitchen.move('served', [await place.kitchen.item('Idli')]);
    expect(await place.sync('items.cook', cook(orderId, [id], 'new', 'preparing'))).toBe('saved');
    expect(await place.states(orderId)).toEqual({ [id]: 'served' });

    const back = cook(orderId, [id], 'ready', 'preparing');
    const change = { id: randomUUID() };
    await expect(place.sync('items.cook', back, change)).rejects.toMatchObject(
      held('moved_by_someone'),
    );
    expect(await place.states(orderId)).toEqual({ [id]: 'served' });
    expect(await place.sync('items.cook', back, { ...change, accepted: true })).toBe('saved');
    expect(await place.states(orderId)).toEqual({ [id]: 'preparing' });
  });

  test('"Served" taken back without internet counts from when it was tapped', async () => {
    const place = await world.restaurant();
    const line = dish({ name: 'Idli' });
    const orderId = await takeOrder([line]);
    await place.hear('orders.order.accepted', orderId);
    await place.sync('items.serve', cook(orderId, [line.lineId], 'new', 'served'), {
      madeAt: at(1),
    });
    const back = cook(orderId, [line.lineId], 'served', 'ready');
    const recalls = async () => (await place.sent(orderId)).filter((e) => e === 'recalled');

    // A waiter carried it out after that tap, so a manager has to say.
    world.orders.setStage(orderId, 'served', at(3));
    const late = { id: randomUUID(), madeAt: at(2) };
    await expect(place.sync('items.cook', back, late)).rejects.toMatchObject(
      held('moved_by_someone'),
    );
    expect(await recalls()).toEqual([]);
    world.wait(10);
    expect(await place.sync('items.cook', back, { ...late, accepted: true })).toBe('saved');
    expect(await place.states(orderId)).toEqual({ [line.lineId]: 'ready' });
    expect(await recalls()).toHaveLength(1);
    // What the manager said is newer than the waiter's tap.
    await place.hear('orders.order.stage_changed', orderId);
    expect(await place.states(orderId)).toEqual({ [line.lineId]: 'ready' });

    await place.sync('items.serve', cook(orderId, [line.lineId], 'ready', 'served'));
    world.orders.setStage(orderId, 'served', world.clock.now);
    world.orders.markPaid(orderId);
    world.wait(1);
    expect(await place.sync('items.cook', back)).toBe('order_closed');
    expect(await recalls()).toHaveLength(2);
  });

  test('a station that was removed since: the ticket is made at the main one', async () => {
    const place = await world.restaurant();
    const line = typed({ name: 'Idli', stationId: randomUUID() });
    const ticket = { to: { label: 'T4' }, note: null, lines: [line] };
    expect(await place.sync('ticket.add', ticket)).toBe('saved');
    expect((await place.kitchen.board())[0]).toMatchObject({ stationId: place.tenantId });
  });

  test('more for a practice ticket stays practice, without a number', async () => {
    const place = await world.restaurant();
    const { orderId } = await place.kitchen.type('', ['Tea'], { to: { practice: true } });
    const more = { to: { orderId, label: 'Practice' }, note: null, lines: [typed()] };
    expect(await place.sync('ticket.add', more)).toBe('saved');
    const board = await place.kitchen.board();
    expect(board.map((k) => [k.label, k.number, k.practice])).toEqual([
      ['Practice', 0, true],
      ['Practice', 0, true],
    ]);
  });

  test('more for an order that is not typed here, or not there', async () => {
    const place = await world.restaurant();
    const orderId = await takeOrder([dish()]);
    await place.hear('orders.order.accepted', orderId);
    const more = (id: string) => ({
      to: { orderId: id, label: 'T4' },
      note: null,
      lines: [typed()],
    });
    await expect(place.sync('ticket.add', more(orderId))).rejects.toMatchObject(
      held('not_typed_here'),
    );
    await expect(place.sync('ticket.add', more(randomUUID()))).rejects.toMatchObject(
      held('missing_record'),
    );
  });
});

test('no record reaches another restaurant', async () => {
  const [mine, theirs] = [await world.restaurant(), await world.restaurant()];
  world.orders.setSwitch('off');
  const { orderId, lineIds } = await theirs.kitchen.type('T4', [
    { name: 'Idli', course: 2, hold: true },
  ]);
  const missing = held('missing_record');
  const before = await theirs.kitchen.board();
  const about = { orderId, label: 'T4' };
  const [ticket] = before;
  for (const attempt of [
    () => mine.sync('items.cook', cook(orderId, lineIds, 'new', 'ready')),
    () => mine.sync('items.serve', cook(orderId, lineIds, 'new', 'served')),
    () => mine.sync('course.start', { ...about, course: 2 }),
    () => mine.sync('order.told', { ...about, ticketIds: [], lineIds }),
    () => mine.sync('ticket.add', { to: about, note: null, lines: [typed()] }),
  ]) {
    await expect(attempt()).rejects.toMatchObject(missing);
  }
  // Naming only their ticket finds nothing here, and changes nothing there.
  await mine.sync('order.told', { ...about, ticketIds: [ticket?.ticketId ?? ''], lineIds: [] });
  expect(await theirs.kitchen.board()).toEqual(before);
  expect(await mine.kitchen.board()).toEqual([]);
});
