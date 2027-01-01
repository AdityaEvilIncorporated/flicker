import { randomUUID } from 'node:crypto';
import { schemaDrift, withClient } from '@flicker/db/testing';
import { runDockMatrix } from '@flicker/dock-sdk/testing';
import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, test, vi } from 'vitest';
import * as schema from '../db/schema';
import { cateringWorld, DAY, NOON, pay, QUOTE, TOTAL } from './world';

vi.setConfig({ testTimeout: 30_000 });
const world = cateringWorld();
const inDays = (days: number) => void (world.clock.now = new Date(NOON.getTime() + days * DAY));

describe('a quote', () => {
  test('is worked out by the server, and can be changed until it is sent', async () => {
    const shop = await world.restaurant();
    const event = await shop.added();
    expect(event).toMatchObject({ state: 'draft', customer: { name: 'Meera' }, leftPaise: 0 });
    expect(event.versions).toMatchObject([
      { number: 1, revision: 1, subtotalPaise: 4_300_000, cgstPaise: 107_500, totalPaise: TOTAL },
    ]);
    const { id, seen } = shop.newestOf(event);
    const body = { id, seen, ...QUOTE, guests: 100 };
    const changed = await shop.manager.ok(`/events/${event.id}/versions`, body);
    expect(changed.versions).toMatchObject([{ number: 1, revision: 2, totalPaise: 5_460_000 }]);
    // The same request again changes nothing, and somebody with the old screen is told.
    await shop.manager.ok(`/events/${event.id}/versions`, body);
    expect(
      await shop.manager.refused(`/events/${event.id}/versions`, { ...body, guests: 90 }),
    ).toBe('changed_meanwhile');
    expect(await shop.rows('versions')).toMatchObject([{ revision: 2, guests: 100 }]);
  });

  test('sent twice under one id is one event', async () => {
    const shop = await world.restaurant();
    const ids = { id: randomUUID(), versionId: randomUUID(), customerId: await shop.customer() };
    await shop.manager.ok('/events', { ...ids, ...QUOTE });
    const again = await shop.manager.call('POST', '/events', { ...ids, ...QUOTE });
    expect(again.headers.get('X-Idempotent-Replay')).toBe('true');
    const other = { ...ids, customerId: await shop.customer('Somebody'), ...QUOTE };
    expect(await shop.manager.refused('/events', other)).toBe('id_used');
    expect(await shop.rows('events')).toHaveLength(1);
  });

  test('has a price, a likely size, and GST only with a GST number', async () => {
    const shop = await world.restaurant();
    const ids = { id: randomUUID(), versionId: randomUUID(), customerId: await shop.customer() };
    const free = [{ name: 'Thali', note: null, count: null, unitPaise: null }];
    const dear = [{ name: 'Gold leaf', note: null, count: 100_000, unitPaise: 1_000_000_000 }];
    const refused = (changes: object) =>
      shop.manager.refused('/events', { ...ids, ...QUOTE, ...changes });
    expect(await refused({ lines: free })).toBe('no_price');
    expect(await refused({ lines: dear })).toBe('too_large');
    for (const taxClass of ['gst_12', 'vat_2000', 'gst_0']) {
      const res = await shop.manager.call('POST', '/events', { ...ids, ...QUOTE, taxClass });
      expect(res.status, taxClass).toBe(400);
    }
    const small = await world.restaurant({ gstin: null });
    expect(await small.manager.get('/form')).toMatchObject({
      ...{ taxClasses: ['exempt'], taxClass: 'exempt', terms: null, dishes: [] },
    });
    const body = { ...ids, customerId: await small.customer(), ...QUOTE };
    expect(await small.manager.refused('/events', body)).toBe('no_gstin');
    await small.manager.ok('/events', { ...body, taxClass: 'exempt' });
  });

  test('the next one begins with the terms and the tax of the last', async () => {
    const shop = await world.restaurant();
    expect(await shop.manager.get('/form')).toMatchObject({ terms: null, taxClass: null });
    await shop.added({ taxClass: 'gst_18_incl' });
    expect(await shop.manager.get('/form')).toMatchObject({
      ...{ terms: 'Half in advance.', taxClass: 'gst_18_incl', today: '2027-01-04' },
    });
  });

  test('is not sent when it has ended, or for a day that is over', async () => {
    const shop = await world.restaurant();
    const ended = shop.newestOf(await shop.added());
    const event = await shop.added({ day: '2027-01-02' });
    const { id: versionId, seen } = shop.newestOf(event);
    expect(await shop.manager.refused(`/events/${event.id}/send`, { versionId, seen })).toBe(
      'day_in_past',
    );
    const [first] = await shop
      .rows<{ event_id: string }>('versions')
      .then((all) => all.filter((one) => one['id'] === ended.id));
    inDays(7);
    const late = { versionId: ended.id, seen: ended.seen };
    expect(await shop.manager.refused(`/events/${first?.event_id}/send`, late)).toBe(
      'valid_in_past',
    );
  });
});

describe('the customer', () => {
  test('sees the newest quote that was sent, and nothing that is for staff', async () => {
    const shop = await world.restaurant();
    const draft = await shop.added();
    expect((await shop.manager.call('POST', `/events/${draft.id}/link`, {})).status).toBe(409);
    await shop.added({ title: 'Somebody else’s party' });
    await shop.manager.ok(`/events/${draft.id}/notes`, { notes: 'Bring the big stove' });
    const event = await shop.send(draft);
    const phone = await shop.phoneOf(event);
    expect(phone.link).toMatchObject({ phone: expect.stringContaining('90000') });
    const { status, body, headers } = await phone.page();
    expect(status).toBe(200);
    expect(headers.get('Cache-Control')).toBe('private, no-store');
    expect(body).toMatchObject({ state: 'waiting', mayAnswer: true, agreed: null, paidPaise: 0 });
    expect(body.quote).toMatchObject({ title: QUOTE.title, totalPaise: TOTAL, terms: QUOTE.terms });
    const text = JSON.stringify(body);
    for (const hidden of ['big stove', 'Somebody', 'Meera', '90000', 'staff', event.id]) {
      expect(text, hidden).not.toContain(hidden);
    }
    const other = await world.restaurant();
    const theirs = await other.phoneOf(await other.send(await other.added()));
    const mixed = `/api/public/${theirs.link.place}/docks/catering/events/${phone.link.event}`;
    expect((await world.get().app.request(mixed)).status).toBe(404);
    expect(
      await theirs.post('/agree', { ...{ event: phone.link.event }, versionId: body.quote.id }),
    ).toBe(404);
  });

  test('agrees once, by name and time, and what they agreed to never changes', async () => {
    const shop = await world.restaurant();
    const event = await shop.send(await shop.added());
    const phone = await shop.phoneOf(event);
    const { id } = shop.newestOf(event);
    const answer = randomUUID();
    expect(await phone.agree(id, answer)).toBe(200);
    expect(await phone.agree(id, answer)).toBe(200);
    expect(await phone.agree(id)).toBe('already_agreed');
    expect(await phone.change(id, 'More sweets')).toBe('already_agreed');
    const { event: now } = await shop.manager.get(`/events/${event.id}`);
    expect(now).toMatchObject({ state: 'agreed', agreedId: id, leftPaise: TOTAL });
    expect(now.versions[0].answers).toEqual([
      { id: answer, kind: 'agreed', at: NOON.toISOString(), name: 'Meera Mehta', text: null },
    ]);
    expect((await phone.page()).body).toMatchObject({
      ...{ state: 'agreed', agreed: { number: 1, totalPaise: TOTAL, at: NOON.toISOString() } },
    });
    for (const change of [`guests = 10`, `total_paise = 1`, `about = '{}'`, `sent_at = now()`]) {
      await expect(
        world.superuser(`UPDATE dk_catering_versions SET ${change} WHERE tenant_id = $1`, [
          shop.tenantId,
        ]),
        change,
      ).rejects.toMatchObject({ code: '42501' });
    }
  });

  test('can agree only to the newest version, and the older agreement counts until then', async () => {
    const shop = await world.restaurant();
    const event = await shop.booked();
    const phone = await shop.phoneOf(event);
    const first = shop.newestOf(event);
    const body = { id: randomUUID(), seen: first.seen, ...QUOTE, guests: 100 };
    const at = `/events/${event.id}/versions`;
    expect(await shop.manager.refused(at, { ...body, guests: 80 })).toBe('nothing_changed');
    const draft = await shop.manager.ok(at, body);
    // Until it is sent, nobody outside knows of it.
    expect(draft).toMatchObject({ state: 'agreed', agreedId: first.id, leftPaise: TOTAL });
    expect((await phone.page()).body.quote.number).toBe(1);
    expect(await phone.agree(body.id)).toBe('newer_version');
    await shop.send(draft);
    const page = (await phone.page()).body;
    expect(page).toMatchObject({ state: 'waiting', quote: { number: 2 }, agreed: { number: 1 } });
    expect(await phone.agree(first.id)).toBe('newer_version');
    expect((await shop.manager.get('/sheets')).sheets).toMatchObject([
      { guests: 80, mayChange: true },
    ]);
    expect(await phone.agree(body.id)).toBe(200);
    expect((await shop.manager.get(`/events/${event.id}`)).event).toMatchObject({
      ...{ state: 'agreed', agreedId: body.id, leftPaise: 5_460_000 },
    });
    expect((await shop.manager.get('/sheets')).sheets).toMatchObject([
      { guests: 100, mayChange: false },
    ]);
  });

  test('asks for a change, which waits for us until a new version is sent', async () => {
    const shop = await world.restaurant();
    const event = await shop.send(await shop.added());
    const phone = await shop.phoneOf(event);
    const { id, seen } = shop.newestOf(event);
    expect(await phone.change(id, 'Paneer instead of kofta')).toBe(200);
    for (let i = 0; i < 4; i += 1) await phone.change(id, `Also ${i}`);
    expect(await phone.change(id, 'And more')).toBe('asked_enough');
    const list = await shop.manager.get('/events?month=2027-03');
    expect(list).toMatchObject({ events: [], asked: [{ id: event.id, state: 'asked' }] });
    const asked = (await shop.manager.get(`/events/${event.id}`)).event;
    expect(asked.versions[0].answers[0]).toMatchObject({ text: 'Paneer instead of kofta' });
    const draft = await shop.manager.ok(`/events/${event.id}/versions`, {
      ...{ id: randomUUID(), seen, ...QUOTE, title: 'Mehta lunch' },
    });
    expect(draft.state).toBe('asked');
    expect((await shop.send(draft)).state).toBe('waiting');
    expect((await shop.manager.get('/events?month=2027-01')).asked).toEqual([]);
  });

  test('cannot agree after the last day, and can on it', async () => {
    const shop = await world.restaurant();
    const event = await shop.send(await shop.added());
    const phone = await shop.phoneOf(event);
    const { id } = shop.newestOf(event);
    world.clock.now = new Date('2027-01-10T18:31:00Z');
    expect((await phone.page()).body.state).toBe('expired');
    expect(await phone.agree(id)).toBe('expired');
    world.clock.now = new Date('2027-01-10T18:29:00Z');
    expect(await phone.agree(id)).toBe(200);
  });
});

describe('money', () => {
  test('an advance, the balance and a mistake', async () => {
    const shop = await world.restaurant();
    const waiting = await shop.send(await shop.added());
    expect(await shop.manager.refused(`/events/${waiting.id}/payments`, pay(100))).toBe(
      'not_agreed',
    );
    const event = await shop.booked();
    const at = `/events/${event.id}/payments`;
    const cashier = await shop.till('cashier');
    const advance = pay(2_000_000);
    await cashier.ok(at, advance);
    expect(await cashier.ok(at, advance)).toMatchObject({
      ...{ paidPaise: 2_000_000, leftPaise: TOTAL - 2_000_000 },
    });
    expect(await cashier.refused(at, { ...advance, amountPaise: 1 })).toBe('id_used');
    expect(await cashier.refused(at, pay(TOTAL))).toBe('more_than_left');
    expect(await cashier.refused(at, pay(1, { day: '2027-01-05' }))).toBe('day_to_come');
    const wrong = pay(15_000, { way: 'cash', day: '2027-01-02' });
    await cashier.ok(at, wrong);
    const undo = { id: randomUUID(), reason: 'wrong_event' };
    expect((await cashier.call('POST', `${at}/${wrong.id}/undo`, undo)).status).toBe(403);
    await shop.manager.ok(`${at}/${wrong.id}/undo`, undo);
    const after = await shop.manager.ok(`${at}/${wrong.id}/undo`, { ...undo, id: randomUUID() });
    expect(after).toMatchObject({ paidPaise: 2_000_000 });
    expect(after.payments).toMatchObject([{ undone: null }, { undone: 'wrong_event' }]);
    expect(await cashier.ok(at, pay(TOTAL - 2_000_000, { way: 'bank' }))).toMatchObject({
      ...{ paidPaise: TOTAL, leftPaise: 0 },
    });
    expect((await (await shop.phoneOf(event)).page()).body).toMatchObject({
      ...{ paidPaise: TOTAL, leftPaise: 0 },
    });
  });

  test('two payments at once never come to more than is left', async () => {
    const shop = await world.restaurant();
    const event = await shop.booked();
    const at = `/events/${event.id}/payments`;
    const sent = await Promise.all([
      shop.manager.call('POST', at, pay(TOTAL)),
      shop.owner.call('POST', at, pay(TOTAL)),
    ]);
    expect(sent.map((one) => one.status).sort()).toEqual([200, 409]);
  });

  test('cancelling needs a reason, says what was paid, and money can go back', async () => {
    const shop = await world.restaurant();
    const event = await shop.booked();
    const at = `/events/${event.id}`;
    const advance = pay(2_000_000, { way: 'cash' });
    await shop.manager.ok(`${at}/payments`, advance);
    expect((await shop.manager.call('POST', `${at}/cancel`, { reason: ' ' })).status).toBe(400);
    const gone = await shop.manager.ok(`${at}/cancel`, { reason: 'The hall is closed' });
    expect(gone).toMatchObject({
      ...{ state: 'cancelled', paidPaise: 2_000_000, leftPaise: 0 },
      cancelled: { reason: 'The hall is closed' },
    });
    expect(await shop.manager.refused(`${at}/payments`, pay(100))).toBe('cancelled');
    expect(await shop.manager.refused(`${at}/notes`, { notes: 'x' })).toBe('cancelled');
    const phone = await shop.phoneOf(event);
    const page = (await phone.page()).body;
    expect(page).toMatchObject({ state: 'cancelled', paidPaise: 2_000_000 });
    expect(JSON.stringify(page)).not.toContain('hall is closed');
    const back = (amountPaise: number) => pay(amountPaise, { kind: 'refund', way: 'cash' });
    const cashier = await shop.till('cashier');
    expect((await cashier.call('POST', `${at}/payments`, back(100))).status).toBe(403);
    expect(await shop.manager.refused(`${at}/payments`, back(2_000_001))).toBe('more_than_paid');
    const refund = back(1_500_000);
    expect(await shop.manager.ok(`${at}/payments`, refund)).toMatchObject({ paidPaise: 500_000 });
    const undo = (id: string) => `${at}/payments/${id}/undo`;
    const why = { id: randomUUID(), reason: 'wrong_amount' };
    expect(await shop.manager.refused(undo(advance.id), why)).toBe('returned_already');
    await shop.manager.ok(undo(refund.id), why);
  });

  test('cash of today is told to Payments for the drawer, and an entry taken back too', async () => {
    const shop = await world.restaurant();
    const at = `/events/${(await shop.booked()).id}`;
    const { otherCash } = world.fakes.payments;
    const seen = otherCash.length;
    const moved = () => otherCash.slice(seen);
    const undo = (id: string) =>
      shop.manager.ok(`${at}/payments/${id}/undo`, { id: randomUUID(), reason: 'wrong_amount' });
    // Payments is off, so there is no drawer, also not for the mistake.
    const early = pay(1_000, { way: 'cash' });
    await shop.manager.ok(`${at}/payments`, early);
    await shop.turnOn('payments');
    await undo(early.id);
    expect(moved()).toEqual([]);

    const cash = pay(90_000, { way: 'cash' });
    await shop.manager.ok(`${at}/payments`, cash);
    await shop.manager.ok(`${at}/payments`, cash);
    await shop.manager.ok(`${at}/payments`, pay(5_000));
    const earlier = pay(7_000, { way: 'cash', day: '2027-01-02' });
    await shop.manager.ok(`${at}/payments`, earlier);
    await undo(earlier.id);
    const back = pay(20_000, { kind: 'refund', way: 'cash' });
    await shop.manager.ok(`${at}/payments`, back);
    await undo(back.id);
    await undo(cash.id);
    expect(moved()).toEqual([90_000, -20_000, 20_000, -90_000]);
  });
});

test('under the composition scheme no GST can be quoted or sent', async () => {
  const shop = await world.restaurant();
  const { report } = world.fakes.billing;
  const draft = await shop.added();
  await shop.turnOn('billing');
  try {
    expect(await shop.manager.get('/form')).toMatchObject({ tax: 'unknown' });
    report.regime = 'regular';
    const form = await shop.manager.get('/form');
    expect(form.tax).toBe('regular');
    expect(form.taxClasses).toContain('gst_5');
    report.regime = 'composition';
    expect(await shop.manager.get('/form')).toMatchObject({
      ...{ tax: 'composition', taxClasses: ['exempt'], taxClass: 'exempt' },
    });
    const { id: versionId, seen } = shop.newestOf(draft);
    const at = `/events/${draft.id}`;
    expect(await shop.manager.refused(`${at}/send`, { versionId, seen })).toBe('composition');
    const change = { id: versionId, seen, ...QUOTE };
    expect(await shop.manager.refused(`${at}/versions`, change)).toBe('composition');
    const mended = await shop.manager.ok(`${at}/versions`, { ...change, taxClass: 'exempt' });
    expect((await shop.send(mended)).state).toBe('waiting');
  } finally {
    report.regime = null;
  }
});

describe('days', () => {
  test('a month, and a warning about another event on the same day', async () => {
    const shop = await world.restaurant();
    const event = await shop.booked();
    const evening = await shop.added({ title: 'Office dinner', minute: 1200 });
    await shop.added({ title: 'Next month', day: '2027-02-01' });
    const gone = await shop.added({ title: 'Called off' });
    await shop.manager.ok(`/events/${gone.id}/cancel`, { reason: 'They changed their mind' });
    const { events } = await shop.manager.get('/events?month=2027-01');
    expect(
      events.map((one: { title: string; state: string }) => [one.title, one.state]).slice(-2),
    ).toContainEqual(['Office dinner', 'draft']);
    expect(events).toHaveLength(3);
    const { event: seen } = await shop.manager.get(`/events/${event.id}`);
    expect(seen.sameDay).toMatchObject([{ id: evening.id, title: 'Office dinner' }]);
    expect((await shop.manager.get('/day?day=2027-01-20')).events).toHaveLength(2);
    // Moved by an agreed version, it is on the new day only.
    const draft = await shop.manager.ok(`/events/${event.id}/versions`, {
      ...{ id: randomUUID(), seen: shop.newestOf(event).seen, ...QUOTE, day: '2027-02-03' },
    });
    const phone = await shop.phoneOf(await shop.send(draft));
    await phone.agree(shop.newestOf(draft).id);
    const titles = async (month: string) =>
      (await shop.manager.get(`/events?month=${month}`)).events.map(
        (one: { title: string }) => one.title,
      );
    expect(await titles('2027-01')).not.toContain(QUOTE.title);
    expect(await titles('2027-02')).toEqual(['Next month', QUOTE.title]);
  });

  test('the sheet has what the kitchen needs and no price, customer or number', async () => {
    const shop = await world.restaurant();
    const event = await shop.booked();
    const draft = await shop.added({ title: 'Not agreed' });
    await shop.manager.ok(`/events/${event.id}/notes`, { notes: 'Bring the big stove' });
    for (const role of ['kitchen', 'waiter', 'cashier'] as const) {
      const person = await shop.till(role);
      const { sheets } = await person.get('/sheets');
      expect(sheets).toHaveLength(1);
      const { sheet } = await person.get(`/sheets/${event.id}`);
      expect(sheet).toEqual(sheets[0]);
      expect(sheet).toMatchObject({
        ...{ title: QUOTE.title, place: QUOTE.place, day: '2027-01-20', minute: 780, guests: 80 },
        ...{ notes: 'Bring the big stove', mayChange: false },
      });
      expect(JSON.stringify(sheet)).not.toMatch(/paise|Meera|90000/i);
      expect((await person.call('GET', `/sheets/${draft.id}`)).status).toBe(404);
    }
    inDays(17);
    expect((await shop.manager.get('/sheets')).sheets).toEqual([]);
    expect((await shop.manager.get(`/events/${event.id}`)).event.state).toBe('over');
  });
});

test('who may do what', async () => {
  const shop = await world.restaurant();
  const event = await shop.booked();
  const { seen, id: versionId } = shop.newestOf(event);
  const at = `/events/${event.id}`;
  const ids = { id: randomUUID(), versionId: randomUUID(), customerId: await shop.customer() };
  const quoting: [string, string, object | undefined][] = [
    ['GET', '/form', undefined],
    ['POST', '/events', { ...ids, ...QUOTE }],
    ['POST', `${at}/versions`, { id: randomUUID(), seen, ...QUOTE, guests: 5 }],
    ['POST', `${at}/send`, { versionId, seen }],
    ['POST', `${at}/notes`, { notes: null }],
    ['POST', `${at}/cancel`, { reason: 'No' }],
    ['POST', `${at}/link`, {}],
  ];
  const seeing: [string, string, object | undefined][] = [
    ['GET', '/events?month=2027-01', undefined],
    ['GET', '/day?day=2027-01-20', undefined],
    ['GET', at, undefined],
    ['POST', `${at}/payments`, pay(100)],
  ];
  for (const role of ['cashier', 'waiter', 'kitchen'] as const) {
    const person = await shop.till(role);
    for (const [method, path, body] of [...quoting, ...(role === 'cashier' ? [] : seeing)]) {
      expect((await person.call(method, path, body)).status, `${role} ${path}`).toBe(403);
    }
    if (role !== 'cashier') continue;
    for (const [method, path, body] of seeing) {
      expect((await person.call(method, path, body)).status, `${role} ${path}`).toBe(200);
    }
  }
});

test('an event belongs to the outlet that cooks for it, and its page opens there', async () => {
  const shop = await world.restaurant();
  const there = await shop.openSecond();
  const ours = await shop.added();
  const theirs = await there.ok('/events', {
    ...{ id: randomUUID(), versionId: randomUUID(), customerId: await shop.customer('Anil') },
    ...{ ...QUOTE, title: 'Office lunch' },
  });
  const listed = async (by: typeof there) =>
    (await by.get('/events?month=2027-01')).events.map((e: { id: string }) => e.id);
  expect(await listed(there)).toEqual([theirs.id]);
  expect(await listed(shop.manager)).toEqual([ours.id]);
  expect((await there.call('GET', `/events/${ours.id}`)).status).toBe(404);
  const [draft] = theirs.versions;
  await there.ok(`/events/${theirs.id}/send`, {
    versionId: draft?.id,
    seen: { number: draft?.number, revision: draft?.revision },
  });
  await shop.send(ours);
  for (const phone of [await shop.phoneOf(theirs, there), await shop.phoneOf(ours)]) {
    expect((await phone.page()).status).toBe(200);
  }
});

test('a deleted customer leaves no name, place or words, and the money stays', async () => {
  const shop = await world.restaurant();
  const event = await shop.booked();
  const phone = await shop.phoneOf(event);
  await shop.manager.ok(`/events/${event.id}/notes`, { notes: 'Ask for Meera at the gate' });
  await shop.manager.ok(`/events/${event.id}/payments`, pay(2_000_000));
  const draft = await shop.added();
  await phone.agree(shop.newestOf(event).id);
  const kept = await shop.booked({ title: 'Another customer' });
  await shop.forget(event.customer.id);
  await shop.forget(draft.customer.id);

  const gone = new Set([event.customer.id, draft.customer.id]);
  for (const [table, column] of [
    ['events', 'words'],
    ['versions', 'about'],
    ['answers', 'said'],
  ] as const) {
    for (const row of await shop.rows<{ customer_id: string }>(table)) {
      if (gone.has(row.customer_id)) expect(row[column as never], table).toBeNull();
    }
  }
  expect((await shop.manager.get(`/events/${kept.id}`)).event.versions[0].title).toBe(
    'Another customer',
  );
  expect((await phone.page()).status).toBe(404);
  expect(await phone.change(shop.newestOf(event).id, 'Hello')).toBe(404);
  const now = (await shop.manager.get(`/events/${event.id}`)).event;
  expect(now).toMatchObject({ customer: { deleted: true, name: null }, paidPaise: 2_000_000 });
  const { seen } = shop.newestOf(event);
  const body = { id: randomUUID(), seen, ...QUOTE, guests: 9 };
  expect(await shop.manager.refused(`/events/${event.id}/versions`, body)).toBe('customer_deleted');
  // It can still be called off and paid back, and nothing new is written about them.
  const off = await shop.manager.ok(`/events/${event.id}/cancel`, { reason: 'Meera left' });
  expect(off).toMatchObject({ state: 'cancelled', cancelled: { reason: null } });
  const refund = pay(2_000_000, { kind: 'refund' });
  expect(await shop.manager.ok(`/events/${event.id}/payments`, refund)).toMatchObject({
    paidPaise: 0,
  });
});

test('read-only: what was agreed is finished, and nobody agrees to anything new', async () => {
  const shop = await world.restaurant();
  const event = await shop.booked();
  const waiting = await shop.send(await shop.added());
  const phone = await shop.phoneOf(waiting);
  await world.endTrial(shop.tenantId);
  await shop.manager.ok(`/events/${event.id}/payments`, pay(100));
  expect((await phone.page()).body).toMatchObject({ mayAnswer: false, state: 'waiting' });
  expect(await phone.agree(shop.newestOf(waiting).id)).toBe(403);
  const ids = { id: randomUUID(), versionId: randomUUID(), customerId: event.customer.id };
  expect((await shop.manager.call('POST', '/events', { ...ids, ...QUOTE })).status).toBe(403);
});

describe('the dock itself', () => {
  test('works alone, beside another feature, and in every state', async () => {
    const shop = await world.restaurant();
    const customerId = await shop.customer();
    const headers = { 'x-email-session': shop.ownerKey };
    const problems = await runDockMatrix({
      dock: world.dock,
      controlDb: world.get().databases.control,
      dataDb: world.get().dataDb,
      tenantId: shop.tenantId,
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
      probeWrite: (app, origin, id) =>
        app.request('/api/docks/catering/events', {
          method: 'POST',
          headers: {
            ...{ ...headers, origin, 'content-type': 'application/json', 'x-record-id': id },
          },
          body: JSON.stringify({ id, versionId: randomUUID(), customerId, ...QUOTE }),
        }),
      probeRead: (app) => app.request('/api/docks/catering/events?month=2027-01', { headers }),
      readContains: async (res, id) => (await res.text()).includes(id),
    });
    expect(problems).toEqual([]);
  });

  test('its records match the database, are in the export, and cannot be rewritten', async () => {
    const shop = await world.restaurant();
    const event = await shop.booked();
    await shop.manager.ok(`/events/${event.id}/payments`, pay(100));
    const tables = ['events', 'versions', 'answers', 'payments'] as const;
    const drift = await withClient(world.cluster.url('postgres', 'data'), (c) =>
      schemaDrift(
        c,
        tables.map((table) => schema[table]),
      ),
    );
    expect(drift).toEqual([]);
    const res = await shop.owner.send('POST', '/api/export', {});
    expect(res.status).toBe(200);
    const files = unzipSync(new Uint8Array(await res.arrayBuffer()));
    for (const table of tables) {
      const text = strFromU8(files[`dk_catering_${table}.csv`] ?? new Uint8Array());
      expect(text.trim().split('\n').length, table).toBeGreaterThan(1);
      await expect(
        world.superuser(`DELETE FROM dk_catering_${table} WHERE tenant_id = $1`, [shop.tenantId]),
      ).rejects.toMatchObject({ code: '42501' });
    }
    await expect(
      world.superuser(`UPDATE dk_catering_payments SET amount_paise = 1 WHERE tenant_id = $1`, [
        shop.tenantId,
      ]),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      world.superuser(`UPDATE dk_catering_answers SET said = '{}' WHERE tenant_id = $1`, [
        shop.tenantId,
      ]),
    ).rejects.toMatchObject({ code: '42501' });
  });
});
