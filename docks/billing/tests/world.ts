import { randomUUID } from 'node:crypto';
import { discoverDockMigrationDirs } from '@flicker/db';
import { testDatabases, withClient } from '@flicker/db/testing';
import {
  createDockCalls,
  defineDock,
  mountDocks,
  oneTransactionAtATime,
  type DockState,
} from '@flicker/dock-sdk';
import { standInDock } from '@flicker/dock-sdk/testing';
import {
  billingCalls,
  ordersCalls,
  printingCalls,
  rewardsCalls,
  type BillSlip,
  type CallInput,
  type DockCallSet,
  type OrderLine,
} from '@flicker/schemas';
import { fakeOrders, fakePrinting, fakeRewards } from '@flicker/schemas/testing';
import { mountExport } from '@flicker/station/export';
import { gstinCheckDigit } from '@flicker/station/legal/check';
import { createOfflineService } from '@flicker/station/offline/server';
import type { ApprovalAction } from '@flicker/station/staff';
import { createTestRestaurants } from '@flicker/station/testing';
import { afterAll, beforeAll, beforeEach, expect } from 'vitest';
import { billingSyncKinds, createBillingDock } from '../api/index';
import type { BillView } from '../api/store';
import { formatNumber, workOut } from '../calc';
import type { BillLine, Business, OfflineBill, TaxRules } from '../offline-bodies';

/** A Monday, 12 noon in India. */
export const NOON = new Date('2026-12-28T06:30:00Z');

// Made up, with a check digit that fits.
export const GSTIN = `08ABCDE1234F1Z${gstinCheckDigit('08ABCDE1234F1Z')}`;
export const LEGAL = {
  legalName: 'Made Up Foods Private Limited',
  address: '1 Test Road, Jaipur 302001',
  gstin: GSTIN as string | null,
  fssai: '12345678901234' as string | null,
};
/** Registered for GST, 5% on what staff type, whole rupees, discounts up to 10% without a PIN. */
export const RULES = {
  regime: 'regular',
  typedTaxClass: 'gst_5',
  roundToRupee: true,
  discountLimitPercent: 10,
  serviceCharge: null as { percent: number; taxClass: string } | null,
};
const ON = { approved: true, enabled: true };

export interface Numbers {
  series: string;
  financialYear: string;
  last: number;
  rules: TaxRules;
  business: Business;
}

/** Restaurants with Billing switched on, on the real routes and database, beside a pretend Orders. */
export function billingWorld() {
  const cluster = testDatabases({ extraDataMigrationDirs: discoverDockMigrationDirs() });
  const clock = { now: NOON };
  const dock = createBillingDock({ now: () => clock.now });
  let [orders, printing, rewards] = [fakeOrders(), fakePrinting(), fakeRewards()];
  /** Always the pretend dock of the test that runs now. */
  const ofNow = <C extends object>(contract: DockCallSet, calls: () => C) =>
    Object.fromEntries(
      Object.keys(contract).map((name) => [
        name,
        (input: never) => (calls() as Record<string, (i: never) => unknown>)[name]?.(input),
      ]),
    ) as unknown as C;
  const docks = [
    dock,
    standInDock({
      ...{ id: 'orders', number: 2, contract: ordersCalls },
      calls: ofNow(ordersCalls, () => orders.calls),
    }),
    standInDock({
      ...{ id: 'printing', number: 7, contract: printingCalls },
      calls: ofNow(printingCalls, () => printing.calls),
    }),
    standInDock({
      ...{ id: 'rewards', number: 16, contract: rewardsCalls },
      calls: ofNow(rewardsCalls, () => rewards.calls),
    }),
  ];
  const linked = createDockCalls(docks);
  /** Another dock that asks Billing. */
  const asker = defineDock({
    ...standInDock({ id: 'caller', number: 90, contract: {}, calls: {} }),
    manifest: {
      ...standInDock({ id: 'caller', number: 90, contract: {}, calls: {} }).manifest,
      usesDocks: ['billing'],
    },
  });
  const switches = new Map<string, Record<string, boolean | { readOnlySince: Date }>>();

  let world: ReturnType<typeof createTestRestaurants>;
  let db: ReturnType<typeof oneTransactionAtATime>;
  beforeAll(() => {
    world = createTestRestaurants(cluster);
    db = oneTransactionAtATime(world.dataDb);
    mountDocks(world.app, docks, {
      controlDb: world.databases.control,
      dataDb: world.dataDb,
      resolveSession: world.staff.resolveTenantSession,
    });
    mountExport(world.app, world);
    createOfflineService({
      databases: { control: world.databases.control, data: db },
      auth: { readSession: async () => null, endSession: async () => undefined },
      secret: 'unit-test-placeholder-only-value-not-real',
      kinds: billingSyncKinds,
      dockStates: async ({ tenantId }) => switches.get(tenantId) ?? {},
      callsFor: (dockId, session, tx, { maker, acceptedBy }) =>
        linked.from(dockId, {
          session,
          states: Object.fromEntries(
            Object.entries(switches.get(session.tenantId) ?? {}).map(([id, on]) => [
              id,
              (typeof on === 'object' ? 'read_only' : on ? 'on' : 'off') as DockState,
            ]),
          ),
          caller: {
            kind: 'staff',
            principal: maker,
            ...(acceptedBy !== undefined ? { acceptedBy } : {}),
          },
          db,
          tx,
        }),
    }).mount(world.app);
  });
  beforeEach(() => {
    [orders, printing, rewards] = [fakeOrders(), fakePrinting(), fakeRewards()];
    clock.now = NOON;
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
      [dockId]: flags.approved && flags.enabled,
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

  type Sender = Awaited<
    ReturnType<ReturnType<typeof createTestRestaurants>['restaurant']>
  >['owner'];

  /** What one person does with bills. */
  function as(person: Sender) {
    const call = async (method: string, path: string, body?: unknown, recordId?: string) => {
      const res = await person.send(method, `/api/docks/billing${path}`, body, recordId);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const json = (await res.json()) as any;
      return { status: res.status, headers: res.headers, body: json };
    };
    const ok = async (path: string, body: object, recordId?: string) => {
      const res = await call('POST', path, body, recordId);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return res.body;
    };
    const refused = async (path: string, body: object, recordId?: string) => {
      const res = await call('POST', path, body, recordId);
      expect(res.status, JSON.stringify(res.body)).toBe(409);
      return res.body.refusal;
    };
    /** What this device remembers, as a browser would. */
    let memory: { series: string; financialYear: string; last: number } | null = null;
    const numbers = async (known: object | null = null, recordId?: string): Promise<Numbers> => {
      const given: Numbers = await ok('/numbers/mine', { known }, recordId);
      const { series, financialYear, last } = given;
      memory = { series, financialYear, last };
      return given;
    };
    const nextNumber = async () => {
      const { series, financialYear, last } = await numbers(memory);
      memory = { series, financialYear, last: last + 1 };
      return { series, financialYear, sequence: last + 1 };
    };
    /** With this device's next number, and the total that the preview shows. */
    const input = async (changes: Record<string, unknown> = {}) => {
      const {
        number,
        totalPaise,
        corrects = null,
        approvalId = null,
        buyer = null,
        id,
        offer,
        ...contents
      } = changes;
      const what = { lines: contents['orderIds'] === undefined ? [typed()] : [], ...contents };
      return {
        id: id ?? randomUUID(),
        ...what,
        ...(offer === undefined ? {} : { offer }),
        approvalId,
        corrects,
        buyer,
        number: number ?? (await nextNumber()),
        totalPaise:
          totalPaise ??
          (
            await ok('/preview', {
              ...what,
              correctsBillId: (corrects as { billId: string } | null)?.billId ?? null,
            })
          ).totalPaise,
      };
    };
    return {
      send: person.send,
      call,
      ok,
      refused,
      numbers,
      nextNumber,
      input,
      issue: async (changes: Record<string, unknown> = {}): Promise<BillView> =>
        (await ok('/bills', await input(changes))).bill,
      change: async (
        bill: { billId: string },
        path: string,
        body: object = {},
        recordId?: string,
      ): Promise<BillView> => (await ok(`/bills/${bill.billId}${path}`, body, recordId)).bill,
      read: async (id: string): Promise<BillView> => {
        const res = await call('GET', `/bills/${id}`);
        expect(res.status, JSON.stringify(res.body)).toBe(200);
        return res.body.bill;
      },
    };
  }
  type Person = ReturnType<typeof as>;

  async function restaurant({
    legal = LEGAL,
    rules = RULES,
  }: { legal?: typeof LEGAL | null; rules?: object | null } = {}) {
    const place = await world.restaurant();
    const { tenantId } = place;
    await setSwitch(tenantId, 'billing', ON);
    await setSwitch(tenantId, 'orders', ON);
    const giveDetails = (details: typeof LEGAL) =>
      withClient(cluster.url('postgres', 'control'), (c) =>
        c.query(
          `INSERT INTO tenant_legal (tenant_id, id, legal_name, address, gstin, fssai)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [
            tenantId,
            randomUUID(),
            details.legalName,
            details.address,
            details.gstin,
            details.fssai,
          ],
        ),
      );
    if (legal !== null) await giveDetails(legal);
    const owner = as(place.owner);
    const setRules = (changes: object = {}) => owner.ok('/tax', { ...RULES, ...changes });
    if (rules !== null) await setRules(rules);

    const pins = {
      cashier: { id: randomUUID(), pin: '8264' },
      kitchen: { id: randomUUID(), pin: '9357' },
    };
    for (const role of ['cashier', 'kitchen'] as const) {
      const added = await place.owner.send('POST', '/api/staff', {
        id: pins[role].id,
        name: `The ${role}`,
        role,
        pin: pins[role].pin,
      });
      expect(added.ok).toBe(true);
    }
    /** A shared device with this person signed in. */
    const till = async (
      role: 'owner' | 'manager' | 'waiter' | 'cashier' | 'kitchen' = 'cashier',
      name?: string,
    ) => {
      const extra = role === 'cashier' || role === 'kitchen';
      const device = await place.till(extra ? 'waiter' : role, name ?? `Till ${randomUUID()}`);
      if (extra) {
        const { id: staffId, pin } = pins[role];
        const res = await device.send('POST', '/api/staff-session', { staffId, pin });
        expect(res.status).toBeLessThan(300);
      }
      return { ...as(device), deviceId: device.id };
    };
    const approve = async (
      at: Pick<Person, 'send'>,
      action: ApprovalAction,
      recordId: string,
      amountPaise: number,
    ): Promise<string> => {
      const id = randomUUID();
      const res = await at.send('POST', '/api/approvals', {
        id,
        staffId: place.people.manager,
        pin: world.pins.manager,
        action,
        recordId,
        amountPaise,
      });
      expect(res.status).toBe(201);
      return id;
    };
    /** Without internet: whoever is signed in on this device now makes records with this. */
    const offline = async (at: Pick<Person, 'send'>) => {
      const { pass } = (await (await at.send('POST', '/api/offline/start', {})).json()) as {
        pass: string;
      };
      return async (kind: string, body: object, changes: object = {}) => {
        const record = {
          id: randomUUID(),
          kind: `billing.${kind}`,
          madeAt: new Date().toISOString(),
          pass,
          body: JSON.stringify(body),
          ...changes,
        };
        const res = await at.send('POST', '/api/sync', { tenantId, records: [record] });
        const { results } = (await res.json()) as {
          results: { id: string; status: string; reason?: string }[];
        };
        expect(res.status, JSON.stringify(results)).toBe(200);
        const { status, reason } = results[0] ?? {};
        return reason === undefined ? status : `${status}: ${reason}`;
      };
    };
    const approvalPass = async (
      at: Pick<Person, 'send'>,
      action: ApprovalAction,
      recordId: string,
    ) => {
      const res = await at.send('POST', '/api/offline/approve', {
        staffId: place.people.manager,
        pin: world.pins.manager,
        action,
        recordId,
      });
      expect(res.status).toBe(200);
      return ((await res.json()) as { pass: string }).pass;
    };
    const decide = async (at: Pick<Person, 'send'>, id: string) => {
      const res = await at.send('POST', `/api/sync/records/${id}/decide`, { decision: 'accept' });
      const { status, reason } = (await res.json()) as { status: string; reason?: string };
      return reason === undefined ? status : `${status}: ${reason}`;
    };
    /** An accepted order. */
    const order = (lines: OrderLine[] = [orderLine()], place: object | null = null) => {
      const orderId = randomUUID();
      const taken = orders.calls.takeOrder({
        changeId: randomUUID(),
        orderId,
        channel: 'dine_in',
        place: place as never,
        note: null,
        lines,
      });
      return Promise.resolve(taken).then((answer) => {
        expect(answer.ok).toBe(true);
        return orderId;
      });
    };
    const log = () =>
      superuser<{
        action: string;
        record_id: string;
        amount_paise: string | null;
        approved_by: string | null;
        details: object;
      }>(
        `SELECT action, record_id, amount_paise, approved_by, details FROM activity_log
          WHERE tenant_id = $1 AND (action LIKE 'bills.%' OR action IN ('discounts.give', 'payments.reverse'))
          ORDER BY at, id`,
        [tenantId],
      );
    const openSecond = async () => {
      const { outletId, owner: there, manager } = await place.openOutlet();
      return { outletId, bills: as(there), manager: as(manager) };
    };
    return {
      ...place,
      openSecond,
      pins,
      bills: owner,
      setRules,
      giveDetails,
      till,
      approve,
      offline,
      approvalPass,
      decide,
      order,
      log,
      turn: (dockId: string, enabled: boolean) =>
        setSwitch(tenantId, dockId, { approved: true, enabled }),
      /** Null: it is paid again. */
      readOnly: async (since: Date | null) => {
        switches.set(tenantId, {
          ...switches.get(tenantId),
          billing: since === null ? true : { readOnlySince: since },
        });
        await withClient(cluster.url('postgres', 'control'), (c) =>
          c.query(
            `UPDATE tenant_docks SET trial_ends_at = $2 WHERE tenant_id = $1 AND dock_id = 'billing'`,
            [tenantId, since],
          ),
        );
      },
    };
  }

  return {
    cluster,
    clock,
    dock,
    restaurant,
    superuser,
    setSwitch,
    get: () => world,
    /** Asks Billing as an event of another dock does. */
    ask: (tenantId: string, billing: DockState = 'on') =>
      createDockCalls([...docks, asker]).from('caller', {
        session: { tenantId },
        states: { caller: 'on', billing },
        caller: { kind: 'event' },
        db,
      })('billing', billingCalls),
    orders: () => orders,
    printing: () => printing,
    rewards: () => rewards,
    /** What Printing was asked to print, in order. Copies too. */
    paper: () =>
      printing.asked
        .filter((a) => a.call === 'print')
        .map((a) => a.input as CallInput<(typeof printingCalls)['print']> & { content: BillSlip }),
  };
}

/** Rs 100, typed by staff. */
export const typed = (name = 'Thali', unitPaise = 10_000, changes: object = {}) => ({
  name,
  unitPaise,
  amount: { unit: 'piece', count: 1 },
  taxClass: null,
  ...changes,
});

/** Rs 100, on an order. */
export const orderLine = (changes: Partial<OrderLine> = {}): OrderLine => ({
  lineId: randomUUID(),
  itemId: null,
  categoryId: null,
  name: 'Thali',
  variantName: null,
  choices: [],
  parts: [],
  amount: { unit: 'piece', count: 1 },
  unitPaise: 10_000,
  linePaise: 10_000,
  taxClass: 'gst_5',
  note: null,
  course: null,
  hold: false,
  ...changes,
});

/** A bill as a device makes it by itself, worked out with the copies it has. */
export function offlineBill(
  numbers: Numbers,
  changes: Partial<OfflineBill> & { sequence?: number } = {},
): OfflineBill {
  const { sequence = numbers.last + 1, ...rest } = changes;
  const lines: BillLine[] = [
    {
      orderId: null,
      lineId: null,
      name: 'Thali',
      variantName: null,
      choices: [],
      amount: { unit: 'piece', count: 1 },
      unitPaise: 10_000,
      linePaise: 10_000,
      taxClass: 'gst_5',
    },
  ];
  const bill = {
    number: { series: numbers.series, financialYear: numbers.financialYear, sequence },
    business: numbers.business,
    rules: numbers.rules,
    label: null,
    lines,
    discount: null,
    serviceCharge: null,
    buyer: null,
    ...rest,
  };
  return {
    ...bill,
    totalPaise:
      changes.totalPaise ?? workOut({ ...bill, serviceCharge: bill.serviceCharge !== null }).total,
  };
}

export const printed = (n: { series: string; financialYear: string }, sequence: number) =>
  formatNumber(n.series, n.financialYear, sequence);
