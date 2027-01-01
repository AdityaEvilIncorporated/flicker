import { randomUUID } from 'node:crypto';
import { data, openDatabase, type Database } from '@flicker/db';
import { testDatabases, withClient } from '@flicker/db/testing';
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { createLogger } from '../src/logger';
import {
  createEventDispatcher,
  defineEventConsumer,
  sendEvent,
  type ConsumerState,
  type EventDispatcher,
  type EventDispatcherOptions,
  type EventHandler,
} from './index';

const cluster = testDatabases();
const MARKER = 'FLICKER_MARKER_55120';
const orders = {
  id: 'orders',
  events: { sends: ['orders.order.created', 'orders.order.closed'], consumes: [] },
} as const;
const kitchen = {
  id: 'kitchen',
  events: { sends: [], consumes: ['orders.order.created', 'orders.order.closed'] },
} as const;

let db: Database;
let tenantId: string;
const running: EventDispatcher[] = [];

beforeAll(() => {
  db = openDatabase(cluster.url('flicker_app', 'data'));
});
afterEach(async () => {
  await Promise.all(running.splice(0).map((d) => d.stop()));
});
afterAll(() => db.close());

function send(
  type: 'orders.order.created' | 'orders.order.closed',
  recordId: string = randomUUID(),
  changeId: string = randomUUID(),
) {
  return db.withTenant({ tenantId }, (tx) =>
    sendEvent(tx, { tenantId }, orders, { type, recordId, changeId }),
  );
}

/** A visible effect: an outlet named after the record, with a new id each time. */
const addOutlet: EventHandler = async ({ tx, session, event }) => {
  await tx.insert(data.outlets).values({
    tenantId: session.tenantId,
    id: randomUUID(),
    name: `${event.type} ${event.recordId}`,
    // Not now(): that is when the transaction began, perhaps before it waited for another server.
    createdAt: sql`clock_timestamp()`,
  });
};

async function effects(tenant = tenantId): Promise<string[]> {
  const rows = await db.withTenant({ tenantId: tenant }, (tx) =>
    tx.select({ name: data.outlets.name }).from(data.outlets).orderBy(data.outlets.createdAt),
  );
  return rows.map((r) => r.name);
}

async function statuses(tenant = tenantId): Promise<string[]> {
  const rows = await db.withTenant({ tenantId: tenant }, (tx) =>
    tx.select({ status: data.eventDeliveries.status }).from(data.eventDeliveries),
  );
  return rows.map((r) => r.status).sort();
}

const onlyKitchen = (handler: EventHandler) =>
  defineEventConsumer(kitchen, {
    'orders.order.created': handler,
    'orders.order.closed': handler,
  });

function dispatcher(options: Partial<EventDispatcherOptions> = {}, logs: string[] = []) {
  const tenant = tenantId;
  const made = createEventDispatcher({
    dataDb: db,
    consumers: [onlyKitchen(addOutlet)],
    listTenants: async () => [tenant],
    consumerStates: async () => ({ kitchen: 'ready' }),
    logger: createLogger({ write: (line) => logs.push(line) }),
    sweepMs: 20,
    retryDelayMs: () => 0,
    ...options,
  });
  running.push(made);
  return made;
}

const eventually = (check: () => Promise<void>) => vi.waitFor(check, { timeout: 5_000 });
/** Long enough for several sweeps, to show that nothing more happens. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 200));

describe('sending', () => {
  test('an event is kept only if the change is', async () => {
    tenantId = randomUUID();
    await expect(
      db.withTenant({ tenantId }, async (tx) => {
        await sendEvent(tx, { tenantId }, orders, {
          type: 'orders.order.created',
          recordId: randomUUID(),
          changeId: randomUUID(),
        });
        throw new Error('the change failed');
      }),
    ).rejects.toThrow('the change failed');
    dispatcher().start();
    await settle();
    expect(await effects()).toEqual([]);

    await send('orders.order.created');
    await eventually(async () => expect(await effects()).toHaveLength(1));
  });

  test('the same change sent twice is one event, and another change is a second', async () => {
    tenantId = randomUUID();
    const order = randomUUID();
    const change = randomUUID();
    expect(await send('orders.order.created', order, change)).toEqual({ repeat: false });
    expect(await send('orders.order.created', order, change.toUpperCase())).toEqual({
      repeat: true,
    });
    expect(await send('orders.order.created', order)).toEqual({ repeat: false });
    dispatcher().start();
    await eventually(async () => expect(await effects()).toHaveLength(2));
    // Sent again after it was delivered, as a device that was offline would.
    expect(await send('orders.order.created', order, change)).toEqual({ repeat: true });
    await settle();
    expect(await effects()).toHaveLength(2);
  });

  test('the receiver hears which change it was', async () => {
    const [record, change] = [randomUUID(), randomUUID()];
    const heard: unknown[] = [];
    const handler: EventHandler = async ({ event }) => void heard.push(event);
    dispatcher({ consumers: [onlyKitchen(handler)] }).start();
    await send('orders.order.created', record, change);
    await eventually(async () =>
      expect(heard).toMatchObject([{ recordId: record, changeId: change, madeAt: null }]),
    );
  });

  test('only declared events and ids are accepted', async () => {
    tenantId = randomUUID();
    const ids = { recordId: randomUUID(), changeId: randomUUID() };
    const attempt = (event: { type: string; recordId: string; changeId: string }) =>
      db.withTenant({ tenantId }, (tx) =>
        sendEvent(
          tx,
          { tenantId },
          { ...orders, events: { sends: ['orders.order.created'], consumes: [] } },
          event as never,
        ),
      );
    await expect(attempt({ ...ids, type: 'orders.other' })).rejects.toThrow('does not declare');
    await expect(
      attempt({ ...ids, type: 'orders.order.created', recordId: '+919000012345' }),
    ).rejects.toThrow();
    await expect(attempt({ ...ids, type: 'orders.order.created' })).resolves.toEqual({
      repeat: false,
    });
  });

  test('the tables have no place for personal data', async () => {
    const { rows } = await withClient(cluster.url('postgres', 'data'), (c) =>
      c.query<{ name: string }>(
        `SELECT table_name || '.' || column_name AS name FROM information_schema.columns
          WHERE table_name IN ('events', 'event_deliveries')
            AND data_type NOT IN ('uuid', 'integer', 'timestamp with time zone') ORDER BY 1`,
      ),
    );
    // Each of these takes only short codes: see the checks in the migration.
    expect(rows.map((r) => r.name)).toEqual([
      'event_deliveries.dock_id',
      'event_deliveries.status',
      'events.type',
    ]);
  });
});

describe('consumers', () => {
  test('a dock needs a handler for each event it declares, and no others', () => {
    expect(() => defineEventConsumer(kitchen, {} as never)).toThrow('no handler');
    expect(() => defineEventConsumer(orders, { other: addOutlet } as never)).toThrow('declare');
  });
});

describe('delivery', () => {
  test('several servers at once still give one effect', async () => {
    tenantId = randomUUID();
    const sent = Array.from({ length: 30 }, () => randomUUID());
    for (const order of sent) await send('orders.order.created', order);
    const all = [dispatcher(), dispatcher(), dispatcher()];
    for (const d of all) d.start();
    for (const d of all) d.wake(tenantId);
    await eventually(async () => expect(await statuses()).toEqual(sent.map(() => 'done')));
    await settle();
    expect(await effects()).toEqual(sent.map((id) => `orders.order.created ${id}`));
  });

  test('a failed handler leaves nothing behind, is tried again, and its error is not logged', async () => {
    tenantId = randomUUID();
    const logs: string[] = [];
    let tries = 0;
    const flaky: EventHandler = async (context) => {
      await addOutlet(context);
      if (++tries < 3) throw new Error(MARKER);
    };
    dispatcher({ consumers: [onlyKitchen(flaky)] }, logs).start();
    await send('orders.order.created');
    await eventually(async () => expect(await statuses()).toEqual(['done']));
    expect(tries).toBe(3);
    expect(await effects()).toHaveLength(1);
    expect(logs.filter((l) => l.includes('events.delivery_failed'))).toHaveLength(2);
    expect(logs.join()).toContain('"dockId":"kitchen","eventType":"orders.order.created"');
    expect(logs.join()).not.toContain(MARKER);
  });

  test('a handler that hides a database error is still tried again', async () => {
    tenantId = randomUUID();
    let tries = 0;
    const hiding: EventHandler = async (context) => {
      if (++tries === 1) {
        await context.tx.execute('SELECT 1 / 0').catch(() => undefined);
        return;
      }
      await addOutlet(context);
    };
    dispatcher({ consumers: [onlyKitchen(hiding)] }).start();
    await send('orders.order.created');
    await eventually(async () => expect(await effects()).toHaveLength(1));
    expect(tries).toBe(2);
  });

  test('a retry waits, longer each time', async () => {
    tenantId = randomUUID();
    const asked: number[] = [];
    const broken: EventHandler = async () => {
      throw new Error('broken');
    };
    dispatcher({
      consumers: [onlyKitchen(broken)],
      retryDelayMs: (failures) => {
        asked.push(failures);
        return failures < 3 ? 0 : 60_000;
      },
    }).start();
    await send('orders.order.created');
    await eventually(async () => expect(asked).toEqual([1, 2, 3]));
    await settle();
    expect(asked).toEqual([1, 2, 3]);
    expect(await statuses()).toEqual(['pending']);
  });

  test('events of one record stay in order, and do not hold up other records', async () => {
    tenantId = randomUUID();
    const stuck = randomUUID();
    const other = randomUUID();
    let fixed = false;
    const handler: EventHandler = async (context) => {
      if (!fixed && context.event.recordId === stuck && context.event.type.endsWith('created')) {
        throw new Error('not yet');
      }
      await addOutlet(context);
    };
    await send('orders.order.created', stuck);
    await send('orders.order.closed', stuck);
    await send('orders.order.created', other);
    dispatcher({ consumers: [onlyKitchen(handler)], retryDelayMs: () => 30 }).start();
    await eventually(async () => expect(await effects()).toHaveLength(1));
    await settle();
    expect(await effects()).toEqual([`orders.order.created ${other}`]);
    fixed = true;
    await eventually(async () =>
      expect(await effects()).toEqual([
        `orders.order.created ${other}`,
        `orders.order.created ${stuck}`,
        `orders.order.closed ${stuck}`,
      ]),
    );
  });

  test('one failing dock does not stop another', async () => {
    tenantId = randomUUID();
    const stock = {
      id: 'stock',
      events: { sends: [], consumes: ['orders.order.created'] },
    } as const;
    const broken: EventHandler = async () => {
      throw new Error('broken');
    };
    dispatcher({
      consumers: [
        onlyKitchen(broken),
        defineEventConsumer(stock, { 'orders.order.created': addOutlet }),
      ],
      consumerStates: async () => ({ kitchen: 'ready', stock: 'ready' }),
      retryDelayMs: () => 60_000,
    }).start();
    await send('orders.order.created');
    await eventually(async () => expect(await statuses()).toEqual(['done', 'pending']));
  });

  const stock = { id: 'stock', events: { sends: [], consumes: ['orders.order.created'] } } as const;

  test('a dock that hangs on every event does not hold up another', async () => {
    tenantId = randomUUID();
    let hangs = 0;
    const hanging: EventHandler = async () => {
      hangs++;
      await new Promise(() => undefined);
    };
    const sent = Array.from({ length: 20 }, () => randomUUID());
    for (const id of sent) await send('orders.order.created', id);
    dispatcher({
      consumers: [
        onlyKitchen(hanging),
        defineEventConsumer(stock, { 'orders.order.created': addOutlet }),
      ],
      consumerStates: async () => ({ kitchen: 'ready', stock: 'ready' }),
      handlerTimeoutMs: 200,
      retryDelayMs: (failures) => 200 * 2 ** (failures - 1),
    }).start();
    await eventually(async () => expect(await effects()).toHaveLength(20));
    expect(await effects()).toEqual(sent.map((id) => `orders.order.created ${id}`));
    expect(hangs).toBeLessThanOrEqual(3);
    // Later it is tried again, but less and less often, although 20 events wait for it.
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(hangs).toBeGreaterThan(1);
    expect(hangs).toBeLessThanOrEqual(5);
    await send('orders.order.created');
    await eventually(async () => expect(await effects()).toHaveLength(21));
  });

  test('a dock stuck in a query rests like one that hangs', async () => {
    tenantId = randomUUID();
    let tries = 0;
    const stuck: EventHandler = async ({ tx }) => {
      tries++;
      await tx.execute(sql`SELECT pg_sleep(30)`);
    };
    for (let i = 0; i < 10; i++) await send('orders.order.created');
    dispatcher({
      consumers: [onlyKitchen(stuck)],
      queryTimeoutMs: 50,
      retryDelayMs: () => 60_000,
    }).start();
    await eventually(async () => expect(tries).toBe(1));
    // The other nine are due, but would each hold up everyone else for as long.
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect(tries).toBe(1);
  });

  test('docks take turns, so a slow one with many events does not go first', async () => {
    tenantId = randomUUID();
    const order: string[] = [];
    const note =
      (name: string): EventHandler =>
      async () => {
        order.push(name);
      };
    const closing = {
      id: 'kitchen',
      events: { sends: [], consumes: ['orders.order.closed'] },
    } as const;
    for (let i = 0; i < 4; i++) await send('orders.order.closed');
    for (let i = 0; i < 4; i++) await send('orders.order.created');
    dispatcher({
      consumers: [
        defineEventConsumer(closing, { 'orders.order.closed': note('kitchen') }),
        defineEventConsumer(stock, { 'orders.order.created': note('stock') }),
      ],
      consumerStates: async () => ({ kitchen: 'ready', stock: 'ready' }),
    }).start();
    await eventually(async () => expect(order).toHaveLength(8));
    expect(order.join()).toBe(Array(4).fill('kitchen,stock').join());
  });

  test('switching a dock off also skips what waits for a retry', async () => {
    tenantId = randomUUID();
    let state: ConsumerState = 'ready';
    let tries = 0;
    const broken: EventHandler = async () => {
      tries++;
      throw new Error('broken');
    };
    dispatcher({
      consumers: [onlyKitchen(broken)],
      consumerStates: async () => ({ kitchen: state }),
      retryDelayMs: () => 60_000,
    }).start();
    await send('orders.order.created');
    await eventually(async () => expect(tries).toBe(1));
    await settle();
    expect(await statuses()).toEqual(['pending']);
    state = 'off';
    await eventually(async () => expect(await statuses()).toEqual(['skipped']));
  });

  test('a handler that hangs is stopped and tried again', async () => {
    tenantId = randomUUID();
    let tries = 0;
    const slow: EventHandler = async (context) => {
      if (++tries === 1) await new Promise(() => undefined);
      await addOutlet(context);
    };
    dispatcher({ consumers: [onlyKitchen(slow)], handlerTimeoutMs: 50 }).start();
    await send('orders.order.created');
    await eventually(async () => expect(await effects()).toHaveLength(1));
    expect(tries).toBe(2);
  });

  test('a stopped dock gets its events later, a dock that is off does not', async () => {
    tenantId = randomUUID();
    let state: ConsumerState = 'held';
    dispatcher({ consumerStates: async () => ({ kitchen: state }) }).start();
    const held = randomUUID();
    await send('orders.order.created', held);
    await eventually(async () => expect(await statuses()).toEqual(['pending']));
    await settle();
    expect(await effects()).toEqual([]);
    state = 'ready';
    await eventually(async () => expect(await effects()).toHaveLength(1));

    // Waiting when the restaurant turns the dock off: skipped, not delivered weeks later.
    state = 'held';
    await send('orders.order.created');
    await eventually(async () => expect(await statuses()).toEqual(['done', 'pending']));
    state = 'off';
    await eventually(async () => expect(await statuses()).toEqual(['done', 'skipped']));
    await send('orders.order.created');
    await settle();
    state = 'ready';
    await settle();
    expect(await effects()).toEqual([`orders.order.created ${held}`]);
  });

  test('a restaurant’s events reach only that restaurant', async () => {
    const first = randomUUID();
    const second = randomUUID();
    const seen: string[] = [];
    tenantId = first;
    const order = randomUUID();
    const change = randomUUID();
    await send('orders.order.created', order, change);
    tenantId = second;
    // The same ids in another restaurant are another event.
    expect(await send('orders.order.created', order, change)).toEqual({ repeat: false });
    const noting: EventHandler = async (context) => {
      seen.push(context.session.tenantId);
      await addOutlet(context);
    };
    dispatcher({
      consumers: [onlyKitchen(noting)],
      listTenants: async () => [first, second],
    }).start();
    await eventually(async () => {
      expect(await effects(first)).toHaveLength(1);
      expect(await effects(second)).toHaveLength(1);
    });
    expect(seen.sort()).toEqual([first, second].sort());
  });

  test('wake delivers without waiting for the next sweep', async () => {
    tenantId = randomUUID();
    const d = dispatcher({ sweepMs: 60_000, listTenants: async () => [] });
    d.start();
    await send('orders.order.created');
    await settle();
    expect(await effects()).toEqual([]);
    d.wake(tenantId);
    await eventually(async () => expect(await effects()).toHaveLength(1));
  });

  test('it keeps going after the database or the list of restaurants fails', async () => {
    tenantId = randomUUID();
    const tenant = tenantId;
    const logs: string[] = [];
    let calls = 0;
    dispatcher(
      {
        listTenants: async () => {
          if (++calls === 1) throw new Error(MARKER);
          return [tenant];
        },
        consumerStates: async () => {
          if (calls < 4) throw new Error(MARKER);
          return { kitchen: 'ready' };
        },
      },
      logs,
    ).start();
    await send('orders.order.created');
    await eventually(async () => expect(await effects()).toHaveLength(1));
    expect(logs.some((l) => l.includes('events.dispatch_failed'))).toBe(true);
    expect(logs.join()).not.toContain(MARKER);
  });

  test('stop waits for the delivery in hand and leaves the rest for the next start', async () => {
    tenantId = randomUUID();
    const sent = [randomUUID(), randomUUID(), randomUUID()];
    for (const order of sent) await send('orders.order.created', order);
    let begun: () => void = () => undefined;
    const firstBegun = new Promise<void>((resolve) => (begun = resolve));
    const slow: EventHandler = async (context) => {
      begun();
      await new Promise((resolve) => setTimeout(resolve, 100));
      await addOutlet(context);
    };
    const first = dispatcher({ consumers: [onlyKitchen(slow)] });
    first.start();
    await firstBegun;
    await first.stop();
    expect(await effects()).toEqual([`orders.order.created ${sent[0]}`]);
    first.wake(tenantId);
    await settle();
    expect(await effects()).toHaveLength(1);

    dispatcher().start();
    await eventually(async () =>
      expect(await effects()).toEqual(sent.map((id) => `orders.order.created ${id}`)),
    );
  });
});
