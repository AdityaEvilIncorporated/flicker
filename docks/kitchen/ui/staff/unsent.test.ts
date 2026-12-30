import type { DeviceRecord, KitchenRecord } from '@flicker/dock-sdk/ui';
import { expect, test } from 'vitest';
import {
  offlineCook,
  offlineCourse,
  offlineServe,
  offlineTicket,
  offlineTold,
} from '../../offline-bodies';
import { kinds } from '../records';
import type { Item, Station, Ticket, TicketPage } from './model';
import { boardWith, GRACE_MS, untoldWith, type OnDevice } from './unsent';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [MAIN, BAR, CHAT] = [id(1), id(2), id(3)];
const station = (changes: Partial<Station> & Pick<Station, 'id' | 'name'>): Station => ({
  targetMinutes: 10,
  screen: true,
  slip: false,
  spoken: false,
  main: false,
  ...changes,
});
const STATIONS = [
  station({ id: MAIN, name: 'Main', main: true }),
  station({ id: BAR, name: 'Bar', targetMinutes: 5 }),
  station({ id: CHAT, name: 'Counter', screen: false, spoken: true }),
];
const AT = '2026-12-28T06:30:00.000Z';
const NOW = Date.parse(AT);

const line = (n: number, name: string, changes: object = {}) => ({
  lineId: id(n),
  itemId: null,
  categoryId: null,
  name,
  variantName: null,
  choices: [],
  parts: [],
  amount: { unit: 'piece' as const, count: 1 },
  note: null,
  course: null,
  hold: false,
  ...changes,
});
const news = (n: number, changes: Partial<KitchenRecord>): KitchenRecord => ({
  recordId: id(n),
  orderId: id(n),
  madeAt: AT,
  received: true,
  state: 'waiting',
  sentAt: undefined,
  ...changes,
});
const order = (n: number, label: string, lines: ReturnType<typeof line>[], changes = {}) =>
  news(n, { label, lines, paid: true, ...changes });
const record = (n: number, kind: string, body: unknown, changes: object = {}): DeviceRecord => ({
  id: id(n),
  kind: `kitchen.${kind}`,
  body,
  madeAt: AT,
  staffId: id(900),
  state: 'waiting',
  ...changes,
});
const cook = (
  n: number,
  orderId: string,
  lines: number[],
  from: Item['state'],
  to: string,
  changes: object = {},
) => {
  const items = lines.map((l) => ({ lineId: id(l), part: 0, from, what: 'It' }));
  const body = { orderId, label: 'T4', items };
  return to === 'served'
    ? record(n, 'items.serve', offlineServe.parse(body), changes)
    : record(n, 'items.cook', offlineCook.parse({ ...body, to }), changes);
};

const page = (tickets: Ticket[] = []): TicketPage => ({
  now: AT,
  tickets,
  total: tickets.length,
  next: null,
  stations: STATIONS.map((s) => ({
    ...s,
    openTickets: tickets.filter((t) => t.stationId === s.id).length,
  })),
});
const here = (changes: Partial<OnDevice> = {}): OnDevice => ({
  loadedAt: NOW - 60_000,
  now: NOW,
  stations: STATIONS,
  routes: new Map(),
  news: [],
  records: [],
  open: [],
  known: new Set(),
  seen: new Set(),
  ...changes,
});
/** A ticket as the server gives it. */
function onServer(n: number, label: string, lines: [number, string][]) {
  const [ticket] = boardWith(
    page(),
    '',
    here({
      news: [
        order(
          n,
          label,
          lines.map(([l, name]) => line(l, name)),
        ),
      ],
    }),
  ).tickets;
  if (!ticket) throw new Error('missing');
  const shown = { ...ticket, ticketId: id(n + 500), number: n };
  const items = ticket.items.map((i) => {
    const item = { ...i, itemId: `s-${i.lineId}` };
    delete item.local;
    return item;
  });
  delete shown.local;
  delete shown.unsent;
  delete shown.notes;
  return { ...shown, items } as Ticket;
}
const names = (p: TicketPage) =>
  p.tickets.map((t) => `${t.label} ${t.mark}: ${t.items.map((i) => `${i.name} ${i.state}`)}`);

test('an order by QR becomes a ticket at each station, also of a combo and by weight', () => {
  const [chai, combo] = [id(70), id(71)];
  const lines = [
    line(11, 'Dosa', { note: 'No onion' }),
    line(12, 'Chai', { itemId: chai, categoryId: id(80) }),
    line(13, 'Thali', {
      itemId: combo,
      amount: { unit: 'piece', count: 2 },
      parts: [
        { itemId: id(72), categoryId: id(81), name: 'Rice', count: 1 },
        { itemId: id(73), categoryId: id(80), name: 'Lassi', count: 2 },
      ],
    }),
    line(14, 'Sweets', { amount: { unit: 'gram', grams: 250 } }),
  ];
  const routes = new Map([[id(80), BAR]]);
  const on = here({ news: [order(5, 'T4', lines, { note: 'Fast' })], routes });
  const board = boardWith(page(), '', on);
  expect(names(board)).toEqual([
    'T4 new: Dosa new,Rice new,Sweets new',
    'T4 new: Chai new,Lassi new',
  ]);
  const [main, bar] = board.tickets;
  expect(main).toMatchObject({ unsent: true, local: true, number: 0, note: 'Fast', notes: [] });
  expect(main?.items[1]).toMatchObject({ part: 1, comboName: 'Thali', quantity: 2 });
  expect(bar?.items[1]).toMatchObject({ part: 2, quantity: 4, dueAt: '2026-12-28T06:35:00.000Z' });
  expect(main?.items[2]).toMatchObject({ unit: 'gram', quantity: 250 });
  expect(board.total).toBe(2);
  expect(board.stations?.map((s) => s.openTickets)).toEqual([1, 1, 0]);
  // A tablet at one station shows only its own.
  expect(names(boardWith(page(), BAR, on))).toEqual(['T4 new: Chai new,Lassi new']);
});

test('added lines, taps, a wrong tap put right, and served', () => {
  const add = news(6, { orderId: id(5), label: 'T4', lines: [line(12, 'Vada')] });
  const orders = [order(5, 'T4', [line(11, 'Idli')]), add];
  const board = (records: DeviceRecord[]) =>
    names(boardWith(page(), '', here({ news: orders, records })));
  expect(board([])).toEqual(['T4 new: Idli new', 'T4 added: Vada new']);
  const taps = [
    cook(20, id(5), [11], 'new', 'preparing'),
    cook(21, id(5), [11], 'preparing', 'ready'),
  ];
  expect(board(taps)[0]).toBe('T4 new: Idli ready');
  const back = cook(22, id(5), [11], 'ready', 'preparing');
  expect(board([...taps, back])[0]).toBe('T4 new: Idli preparing');
  const served = cook(23, id(5), [11], 'preparing', 'served');
  expect(board([...taps, back, served])).toEqual(['T4 added: Vada new']);
});

test('taps on the server’s tickets show until its answer has them', () => {
  const ticket = onServer(5, 'T4', [
    [11, 'Idli'],
    [12, 'Vada'],
  ]);
  const board = (records: DeviceRecord[], changes: Partial<OnDevice> = {}) =>
    boardWith(page([ticket]), '', here({ records, ...changes }));
  const waiting = board([cook(20, id(5), [11], 'new', 'ready')]);
  expect(names(waiting)).toEqual(['T4 new: Idli ready,Vada new']);
  expect(waiting.tickets[0]).toMatchObject({ unsent: true, number: 5 });
  expect(waiting.tickets[0]?.items[0]?.dueAt).toBeNull();
  const sent = cook(20, id(5), [11], 'new', 'ready', { state: 'sent', sentAt: NOW });
  expect(board([sent]).tickets[0]).not.toHaveProperty('unsent');
  expect(names(board([sent]))).toEqual(['T4 new: Idli ready,Vada new']);
  // Asked for after that: the answer is right, whatever it says.
  expect(names(board([sent], { loadedAt: NOW + 1 }))).toEqual(['T4 new: Idli new,Vada new']);
  // Someone else was quicker, and it went further.
  const further = [
    { ...ticket, items: ticket.items.map((i) => ({ ...i, state: 'ready' as const })) },
  ];
  const late = cook(20, id(5), [11], 'new', 'preparing');
  expect(names(boardWith(page(further), '', here({ records: [late] })))).toEqual([
    'T4 new: Idli ready,Vada ready',
  ]);
});

test('a tap that the server holds is not shown as done, and says why', () => {
  const ticket = onServer(5, 'T4', [[11, 'Idli']]);
  const outcome = { status: 'held', reason: 'moved_by_someone' };
  const tap = cook(20, id(5), [11], 'ready', 'new', {
    state: 'sent',
    sentAt: NOW - 90_000,
    outcome,
  });
  const open = [
    {
      id: tap.id,
      kind: tap.kind,
      status: 'held' as const,
      reason: 'moved_by_someone',
      staffId: null,
      madeAt: AT,
      body: tap.body,
    },
  ];
  const [shown] = boardWith(page([ticket]), '', here({ records: [tap], open })).tickets;
  expect(shown?.notes).toEqual([
    'A tap on this device was not saved. Someone else had moved it on meanwhile.',
  ]);
  // A manager decided.
  expect(boardWith(page([ticket]), '', here({ records: [tap] })).tickets[0]).toEqual(ticket);
});

test('one order is one ticket while it goes from the device to the server', () => {
  const lines = [line(11, 'Idli')];
  const sent = (sentAt: number) => order(5, 'T4', lines, { state: 'sent', sentAt });
  const ticket = onServer(5, 'T4', [[11, 'Idli']]);
  // The kitchen on the server hears of it a moment later.
  const loadedAt = NOW;
  expect(names(boardWith(page(), '', here({ news: [sent(NOW - 1_000)], loadedAt })))).toEqual([
    'T4 new: Idli new',
  ]);
  const both = boardWith(page([ticket]), '', here({ news: [sent(NOW - 1_000)], loadedAt }));
  expect(both.tickets).toEqual([ticket]);
  // Served since, so it left the board: it does not come back.
  const known = new Set([id(11)]);
  expect(
    boardWith(page(), '', here({ news: [sent(NOW - 1_000)], loadedAt, known })).tickets,
  ).toEqual([]);
  const old = here({ news: [sent(NOW - GRACE_MS)], loadedAt });
  expect(boardWith(page(), '', old).tickets).toEqual([]);
});

test('an order held by the server, or refused, stays with a word about it', () => {
  const at = (state: KitchenRecord['state']) =>
    boardWith(
      page(),
      '',
      here({ news: [order(5, 'T4', [line(11, 'Idli')], { state, sentAt: NOW - 90_000 })] }),
    ).tickets[0]?.notes;
  expect(at('held')).toEqual(['The server waits for a manager to accept this order.']);
  expect(at('refused')).toEqual(['The server did not take this order. Ask whoever took it.']);
});

test('cancelled by QR: the cook is told to stop, until they have seen it', () => {
  const cancel = (lineIds: string[]) =>
    news(8, { orderId: id(5), cancelled: { lineIds, reason: 'Too slow' } });
  const ticket = onServer(5, 'T4', [
    [11, 'Idli'],
    [12, 'Vada'],
  ]);
  const one = boardWith(page([ticket]), '', here({ news: [cancel([id(11)])] }));
  expect(names(one)).toEqual(['T4 new: Idli cancelled,Vada new', 'T4 cancelled: Idli cancelled']);
  const stop = one.tickets[1];
  expect(stop).toMatchObject({ reason: 'Too slow', local: true, unsent: true });
  // Arrived, and the server's own ticket is not here yet.
  const sent = { ...cancel([id(11)]), state: 'sent' as const, sentAt: NOW };
  const arrived = boardWith(page([ticket]), '', here({ news: [sent] }));
  expect(names(arrived)).toEqual(names(one));
  expect(arrived.tickets.filter((t) => t.unsent)).toEqual([]);
  const all = [cancel([id(11), id(12)])];
  expect(names(boardWith(page([ticket]), '', here({ news: all })))).toEqual([
    'T4 cancelled: Idli cancelled,Vada cancelled',
  ]);
  const seen = new Set([stop?.ticketId ?? '']);
  expect(boardWith(page([ticket]), '', here({ news: all, seen })).tickets).toEqual([]);
  // Of an order that came by QR itself.
  const own = [order(5, 'T4', [line(11, 'Idli')]), cancel([id(11)])];
  expect(names(boardWith(page(), '', here({ news: own })))).toEqual([
    'T4 cancelled: Idli cancelled',
  ]);
});

test('a counter order that may not be paid: on the board only when it was passed on', () => {
  const unpaid = { paid: false };
  const board = (changes: object, more: KitchenRecord[] = []) =>
    boardWith(
      page(),
      '',
      here({ news: [order(5, 'A-7', [line(11, 'Idli')], { ...unpaid, ...changes }), ...more] }),
    ).tickets;
  expect(board({ received: false })).toEqual([]);
  expect(board({})[0]?.notes).toEqual(['Taken at the counter. It may not be paid yet.']);
  // The cook's tap came back by QR, so they have it.
  const own = order(5, 'A-7', [line(11, 'Idli')], { ...unpaid, received: false });
  const tap = cook(20, id(5), [11], 'new', 'ready');
  expect(names(boardWith(page(), '', here({ news: [own], records: [tap] })))).toEqual([
    'A-7 new: Idli ready',
  ]);
  const paid = news(9, { orderId: id(5), paid: true });
  expect(board({ received: false }, [paid])[0]?.notes).toEqual([]);
  // Handed over by the waiter.
  expect(board({}, [news(9, { orderId: id(5), over: true })])).toEqual([]);
});

test('typed tickets, a held course, and what to say aloud', () => {
  const body = (to: object, lines: object[]) => offlineTicket.parse({ to, note: null, lines });
  const typed = (n: number, name: string, changes: object = {}) => ({
    lineId: id(n),
    name,
    amount: { unit: 'piece', count: 1 },
    note: null,
    stationId: null,
    course: null,
    hold: false,
    ...changes,
  });
  const ticket = record(
    30,
    'ticket.add',
    body({ label: 'Counter 3' }, [
      typed(11, 'Kulfi', { course: 2, hold: true }),
      typed(12, 'Chaat', { stationId: CHAT }),
    ]),
  );
  const board = boardWith(page(), '', here({ records: [ticket] }));
  expect(names(board)).toEqual(['Counter 3 new: Kulfi new']);
  expect(board.tickets[0]?.items[0]).toMatchObject({ held: true, dueAt: null });
  expect(board.stations?.map((s) => s.openTickets)).toEqual([1, 0, 1]);
  const start = record(
    31,
    'course.start',
    offlineCourse.parse({ orderId: id(30), label: 'Counter 3', course: 2 }),
  );
  const started = boardWith(page(), '', here({ records: [ticket, start] })).tickets[0]?.items[0];
  expect(started).toMatchObject({ held: false, dueAt: '2026-12-28T06:40:00.000Z' });

  expect(names(untoldWith(page(), here({ records: [ticket] })))).toEqual([
    'Counter 3 new: Chaat new',
  ]);
  const told = record(
    32,
    'order.told',
    offlineTold.parse({ orderId: id(30), label: 'Counter 3', ticketIds: [], lineIds: [id(12)] }),
  );
  expect(untoldWith(page(), here({ records: [ticket, told] })).tickets).toEqual([]);
});

test('a record that cannot be read breaks nothing, and is left out', () => {
  const ticket = onServer(5, 'T4', [[11, 'Idli']]);
  const odd = [
    record(20, 'items.cook', null),
    record(21, 'items.cook', { orderId: id(5) }),
    record(22, 'ticket.add', { lines: 7 }),
    record(23, 'course.start', 'x'),
    record(24, 'later.kind', {}),
  ];
  expect(boardWith(page([ticket]), '', here({ records: odd })).tickets).toEqual([ticket]);
});

test('every kind reads as plain words in the list and by QR', () => {
  const view = (kind: string, body: unknown) => {
    const found = kinds.find((k) => k.kind === kind);
    if (!found) throw new Error(kind);
    return found.view(found.body.parse(body));
  };
  const about = { orderId: id(5), label: 'T4' };
  const items = [{ lineId: id(11), part: 0, from: 'new', what: '2 × Idli' }];
  expect(view('kitchen.items.cook', { ...about, to: 'ready', items })).toEqual({
    title: 'Ready: T4',
    lines: [{ text: '2 × Idli' }],
  });
  expect(view('kitchen.items.serve', { ...about, items }).title).toBe('Served: T4');
  expect(view('kitchen.course.start', { ...about, course: 2 }).title).toBe('Course 2 started: T4');
  expect(view('kitchen.order.told', { ...about, ticketIds: [id(1)], lineIds: [] }).title).toBe(
    'Kitchen told: T4',
  );
  const typed = {
    lineId: id(11),
    name: 'Idli',
    amount: { unit: 'piece', count: 2 },
    note: 'Hot',
    stationId: null,
    course: null,
    hold: false,
  };
  expect(view('kitchen.ticket.add', { to: about, note: 'Fast', lines: [typed] })).toEqual({
    title: 'Added to T4',
    lines: [{ text: '2 × Idli, Hot' }, { text: 'Note: Fast' }],
  });
  expect(kinds).toHaveLength(5);
});
