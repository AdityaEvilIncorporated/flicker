import { randomUUID } from 'node:crypto';
import { discoverDockMigrationDirs } from '@flicker/db';
import { testDatabases, withClient } from '@flicker/db/testing';
import {
  createDockCalls,
  defineDock,
  mountDocks,
  oneTransactionAtATime,
  type CallerIdentity,
  type DockState,
} from '@flicker/dock-sdk';
import { printingCalls, type CallInput } from '@flicker/schemas';
import { recordActivity } from '@flicker/station/activity';
import { mountCustomers } from '@flicker/station/customers';
import { mountExport } from '@flicker/station/export';
import { createOfflineService } from '@flicker/station/offline/server';
import { getPrincipal } from '@flicker/station/staff';
import { createTestRestaurants } from '@flicker/station/testing';
import { afterAll, beforeAll, beforeEach, expect } from 'vitest';
import { createPrintingDock, createPrintingSyncKinds, type JobView } from '../api/index';
import { ask } from './samples';

const SECRET = 'unit-test-placeholder-only-value-not-real';
type Ask = CallInput<(typeof printingCalls)['print']>;
type Withdraw = CallInput<(typeof printingCalls)['withdraw']>;
type Answer = {
  ok: boolean;
  value?: { state: string; jobId: string | null; losesText?: boolean };
  refusal?: object;
};

/**
 * A pretend dock that sells: it saves its sale and asks for a slip in one transaction, and goes on
 * whatever the answer is. The activity log stands in for its own table.
 */
const sellingDock = defineDock({
  manifest: {
    id: 'selling',
    number: 9001,
    name: 'Pretend sales',
    screens: [],
    tables: [],
    capabilities: { provides: [], requires: [] },
    requiresDocks: [],
    usesDocks: ['printing'],
    events: { sends: [], consumes: [] },
    settings: {},
    setupQuestions: [],
    offline: { mode: 'none', qrSupported: false },
    behaviour: { alone: 'Sells without paper.', whenOff: 'Sells nothing.' },
  },
  registerRoutes(app, deps) {
    app.post('/sales', async (c) => {
      const input = (await c.req.json()) as Ask;
      const person = getPrincipal(c);
      if (person === undefined) return c.json({}, 401);
      const answer = await deps.dataDb.withTenant(deps.getSession(c), async (tx) => {
        await recordActivity(tx, person, { action: 'selling.sold', recordId: input.thingId });
        return deps.callDock(c, 'printing', printingCalls, tx).print(input);
      });
      return c.json(answer);
    });
    app.post('/withdrawals', async (c) => {
      const input = (await c.req.json()) as Withdraw;
      return c.json(await deps.callDock(c, 'printing', printingCalls).withdraw(input));
    });
    app.get('/reach', async (c) =>
      c.json(await deps.callDock(c, 'printing', printingCalls).readKitchenPrinting({})),
    );
  },
  openItems: async () => [],
});

/** Restaurants with the dock on, on the real routes and database, beside a pretend dock that sells. */
export function printingWorld() {
  const cluster = testDatabases({ extraDataMigrationDirs: discoverDockMigrationDirs() });
  const clock: { now: Date | undefined } = { now: undefined };
  const now = () => clock.now ?? new Date();
  const later = (ms: number) => {
    clock.now = new Date(now().getTime() + ms);
  };
  const dock = createPrintingDock({ now });
  const docks = [dock, sellingDock];
  const linked = createDockCalls(docks);
  const switches = new Map<string, Record<string, DockState>>();
  const readOnlySince = new Map<string, Date>();

  let world: ReturnType<typeof createTestRestaurants>;
  let db: ReturnType<typeof oneTransactionAtATime>;
  beforeAll(() => {
    world = createTestRestaurants(cluster);
    db = oneTransactionAtATime(world.dataDb);
    mountDocks(world.app, docks, {
      controlDb: world.databases.control,
      dataDb: world.dataDb,
      resolveSession: world.staff.resolveTenantSession,
      resolveLockedDevice: world.staff.requireLockedDevice,
    });
    mountCustomers(world.app, world);
    mountExport(world.app, world);
    createOfflineService({
      databases: { control: world.databases.control, data: db },
      auth: { readSession: async () => null, endSession: async () => undefined },
      secret: SECRET,
      kinds: createPrintingSyncKinds({ now }),
      dockStates: async ({ tenantId }) =>
        Object.fromEntries(
          Object.entries(switches.get(tenantId) ?? {}).map(([id, state]) => {
            const since = readOnlySince.get(tenantId);
            const isStopped = id === 'printing' && since !== undefined;
            return [id, isStopped ? { readOnlySince: since } : state === 'on'];
          }),
        ),
    }).mount(world.app);
  });
  beforeEach(() => {
    clock.now = undefined;
  });
  afterAll(async () => {
    await world.close();
  });

  const superuser = <T extends object>(text: string, values: unknown[] = []) =>
    withClient(
      cluster.url('postgres', 'data'),
      async (c) => (await c.query<T & Record<string, unknown>>(text, values)).rows,
    );
  const setSwitch = async (
    tenantId: string,
    dockId: string,
    flags: { approved: boolean; enabled: boolean },
  ) => {
    switches.set(tenantId, {
      ...switches.get(tenantId),
      [dockId]: !flags.approved ? 'unapproved' : flags.enabled ? 'on' : 'off',
    });
    await withClient(cluster.url('postgres', 'control'), (c) =>
      c.query(
        `INSERT INTO tenant_docks (tenant_id, dock_id, approved, enabled)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (tenant_id, dock_id) DO UPDATE SET approved = $3, enabled = $4`,
        [tenantId, dockId, flags.approved, flags.enabled],
      ),
    );
  };

  type Sender = Pick<
    Awaited<ReturnType<ReturnType<typeof createTestRestaurants>['restaurant']>>['owner'],
    'send'
  >;

  /** What one person does with printing. */
  function as(person: Sender) {
    const call = async (method: string, path: string, body?: unknown, recordId?: string) => {
      const res = await person.send(method, `/api/docks/printing${path}`, body, recordId);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return { status: res.status, body: (await res.json()) as any };
    };
    const ok = async (method: string, path: string, body?: unknown, recordId?: string) => {
      const res = await call(method, path, body, recordId);
      expect(res.status, `${method} ${path} ${JSON.stringify(res.body)}`).toBe(200);
      return res.body;
    };
    const refused = async (path: string, body: unknown = {}): Promise<string> => {
      const res = await call('POST', path, body);
      expect(res.status, JSON.stringify(res.body)).toBe(409);
      return res.body.refusal.reason;
    };
    const take = async (printerId: string, takeId: string = randomUUID(), more: object = {}) =>
      (await ok('POST', '/jobs/take', { takeId, printerId, ...more })).taken as {
        job: JobView;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        slip: any;
        logoId: string | null;
        until: string;
      } | null;
    return {
      send: person.send,
      call,
      ok,
      refused,
      take,
      job: async (id: string): Promise<JobView> => (await ok('GET', `/jobs/${id}`)).job,
      jobs: async (show: 'open' | 'all' = 'all'): Promise<JobView[]> =>
        (await ok('GET', `/jobs?show=${show}`)).jobs,
      report: (
        jobId: string,
        takeId: string,
        error?: string,
      ): Promise<{ job: JobView; twice: boolean }> =>
        ok('POST', `/jobs/${jobId}/result`, {
          takeId,
          ...(error === undefined ? { result: 'printed' } : { result: 'failed', error }),
        }),
      /** Sells something in the pretend dock. The answer is what Printing told it. */
      sell: async (input: Ask = ask()): Promise<Answer> => {
        const res = await person.send('POST', '/api/docks/selling/sales', input);
        const body = (await res.json()) as Answer;
        expect(res.status, JSON.stringify(body)).toBe(200);
        return body;
      },
      withdraw: async (input: Withdraw): Promise<unknown> =>
        (await person.send('POST', '/api/docks/selling/withdrawals', input)).json(),
      reach: async (): Promise<unknown> =>
        (await person.send('GET', '/api/docks/selling/reach')).json(),
      printer: async (more: object = {}): Promise<string> => {
        const id = randomUUID();
        const body = { name: `P ${id}`, paperMm: 80, reach: 'usb', purpose: 'both', ...more };
        await ok('POST', '/printers', body, id);
        return id;
      },
    };
  }

  async function restaurant({ bills = 'always', kitchen = 'always' } = {}) {
    const place = await world.restaurant();
    const { tenantId } = place;
    const turn = (dockId: string, enabled: boolean) =>
      setSwitch(tenantId, dockId, { approved: true, enabled });
    /** Printing was not paid for, from now on. */
    const readOnly = async () => {
      const since = new Date();
      readOnlySince.set(tenantId, since);
      switches.set(tenantId, { ...switches.get(tenantId), printing: 'read_only' });
      await withClient(cluster.url('postgres', 'control'), (c) =>
        c.query(
          `UPDATE tenant_docks SET trial_ends_at = $2 WHERE tenant_id = $1 AND dock_id = 'printing'`,
          [tenantId, since],
        ),
      );
    };
    await turn('printing', true);
    await turn('selling', true);
    const owner = as(place.owner);
    const choose = (more: object = {}) =>
      owner.ok('PUT', '/settings', { bills, kitchen, footer: null, ...more });
    await choose();

    const till = async (role: 'owner' | 'manager' | 'waiter' = 'waiter') => {
      const device = await place.till(role, `Till ${randomUUID()}`);
      return { ...as(device), deviceId: device.id };
    };
    /** One more outlet. */
    const second = async () => {
      const { outletId, owner: boss, manager } = await place.openOutlet();
      return { outletId, owner: as(boss), manager: as(manager) };
    };
    /** Somebody whose role is only the kitchen's. */
    const cook = async () => {
      const [staffId, pin] = [randomUUID(), '7302'];
      const must = async (res: Promise<Response>) => {
        const done = await res;
        expect(done.ok, await done.clone().text()).toBe(true);
      };
      await must(
        place.owner.send('POST', '/api/staff', { id: staffId, name: 'Cook', role: 'kitchen', pin }),
      );
      const device = place.byEmail();
      await must(
        device.send('POST', '/api/devices', {
          id: randomUUID(),
          name: `Kitchen ${staffId}`,
          outletId: place.outletId,
        }),
      );
      await must(device.send('POST', '/api/staff-session', { staffId, pin }));
      return as(device);
    };
    const askAs = (caller: CallerIdentity) => (input: Ask) => {
      const session = { tenantId };
      return linked
        .from('selling', {
          session,
          states: switches.get(tenantId) ?? {},
          caller,
          db,
        })('printing', printingCalls)
        .print(input);
    };
    /** What an event handler of the pretend dock asks. */
    const byEvent = askAs({ kind: 'event' });
    const byDiner = askAs({
      kind: 'diner',
      visit: { tenantId } as Extract<CallerIdentity, { kind: 'diner' }>['visit'],
    });
    /** The server's own clockwork. */
    const tick = () =>
      db.withTenant({ tenantId }, async (tx) => {
        await dock.onTick?.({ tx, session: { tenantId }, now: now() });
      });
    /** Without internet: whoever is signed in on this device now saves records with this. */
    const offline = async (at: Pick<Sender, 'send'>) => {
      const started = await at.send('POST', '/api/offline/start', {});
      const { pass } = (await started.json()) as { pass: string };
      const madeAt = new Map<string, string>();
      return async (body: object, id: string = randomUUID(), kind = 'printing.kitchen.printed') => {
        madeAt.set(id, madeAt.get(id) ?? new Date().toISOString());
        const record = { id, kind, madeAt: madeAt.get(id), pass, body: JSON.stringify(body) };
        const res = await at.send('POST', '/api/sync', { tenantId, records: [record] });
        const { results } = (await res.json()) as {
          results: { status: string; reason?: string }[];
        };
        expect(res.status, JSON.stringify(results)).toBe(200);
        const { status, reason } = results[0] ?? {};
        return reason === undefined ? status : `${status}: ${reason}`;
      };
    };
    const customer = async (): Promise<string> => {
      const id = randomUUID();
      const res = await place.owner.send('POST', '/api/customers', { id, name: 'Meera' }, id);
      expect(res.ok, await res.clone().text()).toBe(true);
      return id;
    };
    const deleteCustomer = async (id: string) => {
      const res = await place.owner.send('POST', `/api/customers/${id}/delete`);
      expect(res.status).toBe(200);
    };
    const rows = <T extends object>(table: string) =>
      superuser<T>(`SELECT * FROM dk_printing_${table} WHERE tenant_id = $1`, [tenantId]);
    const activity = async (action: string) =>
      superuser<{ record_id: string; staff_id: string | null; details: object }>(
        `SELECT * FROM activity_log WHERE tenant_id = $1 AND action = $2`,
        [tenantId, action],
      );
    return {
      ...place,
      owner,
      choose,
      turn,
      readOnly,
      till,
      second,
      cook,
      byEvent,
      byDiner,
      tick,
      offline,
      customer,
      deleteCustomer,
      rows,
      activity,
    };
  }

  return { cluster, later, dock, restaurant, superuser, setSwitch, get: () => world };
}
