import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { control, data, type Database } from '@flicker/db';
import type { DockDefinition } from '@flicker/dock-sdk';
import { businessDate } from '@flicker/money';
import { createLogger, type StationEnv } from '@flicker/station';
import { gstinCheckDigit } from '@flicker/station/legal/check';
import type { AuthService, AuthSessionInfo } from '@flicker/station/auth';
import { createStaffService } from '@flicker/station/staff';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import type { Hono } from 'hono';
import { createDinerService } from '@flicker/station/public';
import { createApp } from '../src/app';
import {
  CAFE,
  DRINKS,
  FLOOR,
  MENU,
  NAMES,
  ROLES,
  STATIONS,
  TABS,
  type Dish,
  type Role,
} from './data';

/**
 * Makes one test restaurant, or adds to it what is new. Everything goes through the server's own
 * routes and checks, as the restaurant's owner, so a change that would break it breaks here too.
 * Only the first steps, which our team normally does, are written here.
 *
 * It never agrees to anything for anybody. The price is put in last: until then a restaurant works
 * without an agreement, and from then on its owner has to read and accept it, as every owner does.
 */
export interface Options {
  readonly databases: {
    readonly control: Database;
    readonly data: Database;
    /** `flicker_auth` on the control database. */
    readonly signup: Database;
    readonly admin: Database;
  };
  readonly docks: readonly DockDefinition[];
  /** The server's own, or the PINs would not fit. */
  readonly secret: string;
  readonly origin: string;
  /** Who may sign in as the owner. */
  readonly email: string;
  readonly pins: Readonly<Record<Role, string>>;
  readonly say?: (text: string) => void;
  /** How long the running server has to pass the orders on, for example to the kitchen. */
  readonly waitMs?: number;
}

const hashed = (text: string) => createHash('sha256').update(`test-cafe ${text}`).digest('hex');
/** Always the same id for the same thing, so that running this again adds nothing twice. */
export function idOf(...what: string[]): string {
  const h = hashed(what.join(' / '));
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
export const TENANT = idOf('restaurant');

interface Answer {
  readonly status: number;
  readonly body: Record<string, unknown>;
}

/** Who the owner is, creating them the first time. Never someone who is there for another reason. */
async function ownerId({ databases, email }: Options): Promise<string> {
  const { authUsers, tenantMembers } = control;
  const id = idOf('owner');
  return databases.signup.withUser({ userId: id }, async (tx) => {
    const [known] = await tx.select().from(authUsers).where(eq(authUsers.email, email));
    if (known !== undefined && known.id !== id) {
      throw new Error('This email address already belongs to somebody else. Take another one.');
    }
    if (known === undefined) {
      await tx.insert(authUsers).values({ id, email, emailVerified: true, name: NAMES.owner });
    }
    const mine = await tx.select().from(tenantMembers).where(eq(tenantMembers.userId, id));
    if (mine.length === 0) {
      // By hand, because this role may fill only these columns.
      await tx.execute(
        sql`INSERT INTO tenants (id, name, city, created_by)
            VALUES (${TENANT}, ${CAFE.name}, ${CAFE.city}, ${id})`,
      );
      await tx.execute(
        sql`INSERT INTO tenant_members (tenant_id, user_id) VALUES (${TENANT}, ${id})`,
      );
    }
    return id;
  });
}

/** Any superadmin: the database lets nobody else open a restaurant. */
async function superadmin(admin: Database): Promise<string> {
  const m = control.adminMembers;
  const [first] = await admin.withoutTenant((tx) =>
    tx
      .select({ id: m.userId })
      .from(m)
      .where(and(eq(m.level, 'superadmin'), eq(m.active, true)))
      .orderBy(asc(m.createdAt))
      .limit(1),
  );
  if (first === undefined) throw new Error('There is no superadmin yet (docs/LAUNCH.md, C7)');
  return first.id;
}

/** Every feature on. */
async function open({ databases, docks }: Options, userId: string): Promise<void> {
  const { tenants, tenantDocks, adminLog } = control;
  await databases.admin.withUser({ userId }, async (tx) => {
    const [was] = await tx.select().from(tenants).where(eq(tenants.id, TENANT));
    if (was === undefined) throw new Error('The restaurant is not there');
    if (was.status === 'pending') {
      await tx.update(tenants).set({ status: 'active' }).where(eq(tenants.id, TENANT));
      await tx.insert(adminLog).values({
        id: randomUUID(),
        userId,
        restaurantId: TENANT,
        action: 'restaurant.test_from_server',
      });
    } else if (was.status !== 'active') {
      throw new Error(`The test restaurant is ${was.status}. Open it in the admin panel first.`);
    }
    for (const { manifest } of docks) {
      await tx
        .insert(tenantDocks)
        .values({ tenantId: TENANT, dockId: manifest.id, approved: true, enabled: true })
        .onConflictDoNothing();
    }
  });
}

/** Free, so that nothing ever has to be paid for it. */
async function price({ databases, docks }: Options, userId: string): Promise<boolean> {
  const { tenantPrices } = control;
  return databases.admin.withUser({ userId }, async (tx) => {
    const rows = await tx
      .select({ dockId: tenantPrices.dockId })
      .from(tenantPrices)
      .where(eq(tenantPrices.tenantId, TENANT));
    const has = new Set(rows.map((r) => r.dockId));
    const missing = docks.filter((d) => !has.has(d.manifest.id));
    for (const { manifest } of missing) {
      await tx.insert(tenantPrices).values({
        tenantId: TENANT,
        id: randomUUID(),
        dockId: manifest.id,
        kind: 'free',
        pricePaise: 0,
        setBy: userId,
      });
    }
    return missing.length > 0;
  });
}

/** Waits until the running server has passed on everything that happened here. */
async function passedOn({ databases, waitMs = 0 }: Options): Promise<void> {
  const { events, eventDeliveries } = data;
  const until = Date.now() + waitMs;
  while (waitMs > 0) {
    const waiting = await databases.data.withTenant({ tenantId: TENANT }, async (tx) => [
      ...(await tx
        .select({ id: events.id })
        .from(events)
        .where(and(eq(events.tenantId, TENANT), isNull(events.sortedAt)))
        .limit(1)),
      ...(await tx
        .select({ id: eventDeliveries.id })
        .from(eventDeliveries)
        .where(and(eq(eventDeliveries.tenantId, TENANT), eq(eventDeliveries.status, 'pending')))
        .limit(1)),
    ]);
    if (waiting.length === 0) return;
    if (Date.now() > until) {
      throw new Error('The server has not passed the orders on yet. No price was set. Try again.');
    }
    await sleep(500);
  }
}

async function mustAgreeFirst({ databases }: Options): Promise<boolean> {
  const { tenantPrices, tenantAgreements } = control;
  const userId = idOf('owner');
  return databases.signup.withUser({ userId }, async (tx) => {
    const prices = await tx
      .select({ id: tenantPrices.id })
      .from(tenantPrices)
      .where(eq(tenantPrices.tenantId, TENANT));
    const yeses = await tx
      .select({ id: tenantAgreements.id })
      .from(tenantAgreements)
      .where(eq(tenantAgreements.tenantId, TENANT));
    return prices.length > 0 && yeses.length === 0;
  });
}

/** The server's own routes, called without a network. `cookies`: a till. Without: the owner. */
function caller(app: Hono<StationEnv>, origin: string, cookies?: Map<string, string>) {
  return async (method: string, path: string, body?: object, id?: string): Promise<Answer> => {
    const res = await app.request(path, {
      method,
      headers: {
        Origin: origin,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(method !== 'GET'
          ? { 'X-Record-Id': id ?? (body as { id?: string } | undefined)?.id ?? randomUUID() }
          : {}),
        ...(cookies !== undefined
          ? { Cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join('; ') }
          : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    for (const cookie of cookies === undefined ? [] : res.headers.getSetCookie()) {
      const [pair = ''] = cookie.split(';');
      const at = pair.indexOf('=');
      if (at === pair.length - 1) cookies?.delete(pair.slice(0, at));
      else cookies?.set(pair.slice(0, at), pair.slice(at + 1));
    }
    return {
      status: res.status,
      body: (await res.json().catch(() => ({}))) as Record<string, unknown>,
    };
  };
}
type Call = ReturnType<typeof caller>;

/** What the owner's email sign-in would say. Nothing is signed in: it exists only in this program. */
function ownerOnly(userId: string): Pick<AuthService, 'readSession' | 'endSession'> {
  const session: AuthSessionInfo = {
    sessionId: idOf('session'),
    userId,
    accountKind: 'owner',
    twoFactorEnabled: false,
    twoFactorVerified: false,
    activeTenantId: TENANT,
    createdAt: new Date(),
    sharedDevice: false,
  };
  return {
    // A till has a cookie of its own, and nobody's email sign-in.
    readSession: async (c) =>
      /flicker/i.test(c.req.header('cookie') ?? '') ? null : { ...session },
    endSession: async () => undefined,
  };
}

/** The till that the sample orders come from. It is removed again at the end. */
const TILL = 'Sample orders';

const paise = (rupees: number) => Math.round(rupees * 100);
const itemId = (name: string) => idOf('dish', name);

function dishRecord(categoryName: string, taxId: string, dish: Dish) {
  const { name, price: cost, parcel, pick } = dish;
  const one = (rupees: number) => ({
    pricePaise: paise(rupees),
    parcelPaise: parcel !== undefined ? paise(parcel) : null,
    deliveryPaise: null,
  });
  const parts = new Map<string, number>();
  for (const part of dish.parts ?? []) parts.set(part, (parts.get(part) ?? 0) + 1);
  return {
    categoryId: idOf('category', categoryName),
    taxId,
    photoId: null,
    name,
    description: dish.about ?? null,
    diet: dish.diet ?? 'veg',
    soldBy: dish.weight === true ? 'weight' : 'piece',
    channels: ['dine_in', 'parcel'],
    prices: typeof cost === 'number' ? one(cost) : null,
    variants:
      typeof cost === 'number'
        ? []
        : Object.entries(cost).map(([size, rupees]) => ({
            id: idOf('dish', name, size),
            name: size,
            ...one(rupees),
          })),
    groups:
      pick === undefined
        ? []
        : [
            {
              id: idOf('dish', name, 'pick'),
              name: pick.name,
              min: pick.min,
              max: pick.max,
              choices: Object.entries(pick.from).map(([choice, rupees]) => ({
                id: idOf('dish', name, 'pick', choice),
                name: choice,
                pricePaise: paise(rupees),
              })),
            },
          ],
    parts: [...parts].map(([part, count]) => ({ itemId: itemId(part), count })),
  };
}

interface Wanted {
  readonly dish: string;
  readonly count?: number;
  readonly grams?: number;
  readonly size?: string;
  readonly pick?: string;
  readonly note?: string;
}

export interface Done {
  /** Things that were there already, or that somebody has changed since. They stay as they are. */
  readonly kept: readonly string[];
  /** The owner has to accept the agreement before the restaurant works again. */
  readonly waitsForYes: boolean;
}

export async function makeTestCafe(options: Options): Promise<Done> {
  const { databases, docks, origin, pins, say = () => undefined } = options;
  if (new Set(Object.values(pins)).size < ROLES.length) throw new Error('Two roles share a PIN');
  const userId = await ownerId(options);
  if (await mustAgreeFirst(options)) {
    throw new Error(
      'The owner has to sign in and accept the agreement first. Nothing was changed.',
    );
  }
  const team = await superadmin(databases.admin);
  await open(options, team);
  await databases.data.withTenant({ tenantId: TENANT }, (tx) =>
    tx
      .insert(data.outlets)
      .values({ tenantId: TENANT, id: TENANT, name: 'Main outlet' })
      .onConflictDoNothing(),
  );

  const logger = createLogger({ write: () => undefined });
  const staff = createStaffService({
    databases,
    auth: ownerOnly(userId),
    secret: options.secret,
  });
  const app = createApp({
    databases,
    staff,
    diners: createDinerService({ databases, secret: options.secret }),
    docks,
    allowedOrigins: [origin],
    logger,
    signedInLimit: 100_000,
    rateLimit: { limit: 100_000, windowMs: 60_000 },
  });

  const kept: string[] = [];
  const has = (dock: string) => docks.some((d) => d.manifest.id === dock);
  /** Saves something once. What is there already in another form was changed by hand, and stays. */
  async function save(call: Call, method: string, path: string, body?: object, id?: string) {
    const answer = await call(method, path, body, id);
    if (answer.status === 200 || answer.status === 201) return answer.body;
    // A refusal names its reason. It is not something changed by hand, so it must not go unseen.
    if (answer.status !== 409 || answer.body['refusal'] !== undefined) {
      throw new Error(`${method} ${path}: ${answer.status} ${JSON.stringify(answer.body)}`);
    }
    kept.push(`${method} ${path} ${JSON.stringify(answer.body)}`);
    return undefined;
  }
  const owner = caller(app, origin);

  // The details that every bill shows

  const start = '08ABCDE1234F1Z';
  await save(owner, 'PUT', '/api/legal', {
    ...CAFE.legal,
    // Made up. Only its last letter follows the rule for real ones.
    gstin: start + gstinCheckDigit(start),
  });
  for (const role of ROLES) {
    await save(owner, 'POST', '/api/staff', {
      id: idOf('staff', role),
      name: NAMES[role],
      role,
      pin: pins[role],
    });
  }
  say('Staff of every role');

  if (has('menu')) {
    const add = (what: string, id: string, record: object) =>
      save(owner, 'POST', `/api/docks/menu/${what}`, { id, record });
    const taxId = idOf('tax');
    await add('taxes', taxId, { name: 'GST 5%', taxClass: 'gst_5' });
    for (const [category, dishes] of Object.entries(MENU)) {
      await add('categories', idOf('category', category), { name: category });
      for (const dish of dishes) {
        await add('items', itemId(dish.name), dishRecord(category, taxId, dish));
      }
    }
    await add('timed-menus', idOf('timed menu'), {
      name: 'Lunch only',
      fromMinute: 12 * 60,
      toMinute: 16 * 60,
      days: [1, 2, 3, 4, 5, 6],
      itemIds: [itemId('Lunch thali')],
    });
    await save(owner, 'POST', '/api/docks/menu/public-code', undefined, idOf('public menu'));
    say('Menu');
  }

  if (has('kitchen')) {
    for (const { name, minutes, categories } of STATIONS) {
      const id = idOf('station', name);
      await save(owner, 'POST', '/api/docks/kitchen/stations', {
        id,
        name,
        targetMinutes: minutes,
        screen: true,
        slip: false,
        spoken: false,
      });
      const routes = categories.map((category) => ({
        kind: 'category',
        targetId: idOf('category', category),
        stationId: id,
      }));
      if (has('menu')) {
        await save(owner, 'PUT', '/api/docks/kitchen/routing', { routes }, idOf('routing', name));
      }
    }
    say('Kitchen stations');
  }

  const staffPath = '/api/docks/staff';
  const firstEntry = idOf('entry', 'waiter');
  // The days count from the first run, so they are made once.
  if (has('staff') && (await owner('GET', `${staffPath}/entries/${firstEntry}`)).status === 404) {
    const today = businessDate(new Date());
    const dayAfter = (day: string, days: number) =>
      new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
    const yesterday = dayAfter(today, -1);
    const shares = [];
    for (const role of ['waiter', 'kitchen'] as const) {
      const staffId = idOf('staff', role);
      const shift = { staffId, day: dayAfter(today, 1), from: 17 * 60, to: 23 * 60 };
      await save(owner, 'POST', `${staffPath}/roster/shifts`, shift, idOf('shift plan', role));
      const entry = {
        ...{ staffId, reason: 'Forgot' },
        inAt: new Date(`${yesterday}T11:00:00+05:30`).toISOString(),
        outAt: new Date(`${yesterday}T19:30:00+05:30`).toISOString(),
      };
      await save(owner, 'POST', `${staffPath}/entries`, entry, idOf('entry', role));
      shares.push({ staffId, amountPaise: 30_000 });
    }
    const tips = { upiPaise: 40_000, cashPaise: 20_000, way: 'equal', shares, replaces: null };
    await save(owner, 'POST', `${staffPath}/tips`, { day: yesterday, ...tips }, idOf('tips'));
    const weekday = new Date(`${dayAfter(today, 1)}T00:00:00Z`).getUTCDay();
    const week = dayAfter(today, 1 - ((weekday + 6) % 7));
    await save(owner, 'POST', `${staffPath}/roster/publish`, { week }, idOf('roster'));
    say('Hours, tips and a roster');
  }

  const stockPath = '/api/docks/stock';
  const stockItem = (name: string) => idOf('stock', name);
  // Made once: an owner who tries it out may have renamed or removed something.
  if (
    has('stock') &&
    (await owner('GET', `${stockPath}/items/${stockItem('Paneer')}`)).status === 404
  ) {
    const KG = 1_000_000;
    for (const [name, unit, low, amount] of [
      ['Paneer', 'kg', 2 * KG, null],
      ['Basmati rice', 'kg', 10 * KG, 25 * KG],
      ['Milk', 'l', 5 * KG, 4 * KG],
      ['Eggs', 'piece', 30_000, 60_000],
    ] as const) {
      await save(
        ...([owner, 'POST', `${stockPath}/items`, { name, unit, low, amount }] as const),
        stockItem(name),
      );
    }
    const bought = { itemId: stockItem('Paneer'), amount: 5 * KG, pricePaise: 170_000 };
    const purchase = { supplier: 'Sample Dairy', billNumber: 'SD-204', lines: [bought] };
    const day = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
    await save(owner, 'POST', `${stockPath}/purchases`, { ...purchase, day }, idOf('purchase'));
    if (has('menu')) {
      // Before the orders below, which use it.
      const parts = [{ itemId: stockItem('Paneer'), amount: 200_000 }];
      const dish = idOf('dish', 'Paneer tikka', 'Full');
      await save(owner, 'POST', `${stockPath}/recipes/${dish}`, { parts }, idOf('recipe'));
    }
    say('Stock, a purchase and a recipe');
  }

  const office = idOf('customer', 'office');
  // Made once too: a payment since would make the same sum look like a second one.
  if (
    has('accounts') &&
    (await owner('GET', `/api/docks/accounts/customers/${office}`)).status === 404
  ) {
    const day = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
    const rent = { day, kind: 'rent', amountPaise: 4_500_000, paidBy: 'bank' };
    const expense = { ...rent, note: 'Shop rent', photoId: null };
    await save(owner, 'POST', '/api/docks/accounts/expenses', expense, idOf('expense', 'rent'));
    await save(owner, 'POST', '/api/customers', { id: office, name: 'Sample Office' });
    const account = `/api/docks/accounts/customers/${office}`;
    await save(owner, 'POST', account, { limitPaise: 500_000 }, idOf('limit', 'office'));
    const owed = { amountPaise: 120_000, note: 'Lunches of last month' };
    await save(owner, 'POST', `${account}/owed`, owed, idOf('owed', 'office'));
    say('An expense, and a customer who pays later');
  }

  const tableId = (name: string) => idOf('table', name);
  if (has('tables')) {
    const sections = Object.entries(FLOOR);
    await save(owner, 'POST', '/api/docks/tables/tables', {
      id: idOf('floor'),
      sections: sections.map(([name]) => ({ id: idOf('section', name), name })),
      tables: sections.flatMap(([section, tables]) =>
        Object.entries(tables).map(([name, seats]) => ({
          id: tableId(name),
          name,
          sectionId: idOf('section', section),
          seats,
        })),
      ),
    });
    const tableIds = sections.flatMap(([, tables]) => Object.keys(tables).map(tableId));
    await save(owner, 'POST', '/api/docks/tables/codes', { tableIds }, idOf('table codes'));
    say('Tables with their QR codes');
  }

  if (has('billing')) {
    // The service charge is only offered. Staff add it after the guest agrees.
    await save(
      owner,
      'POST',
      '/api/docks/billing/tax',
      {
        regime: 'regular',
        typedTaxClass: 'gst_5',
        roundToRupee: true,
        discountLimitPercent: 10,
        serviceCharge: { percent: 5, taxClass: 'gst_5' },
      },
      idOf('tax rules'),
    );
  }

  if (has('punch-card')) {
    await save(owner, 'POST', '/api/docks/punch-card/rules', {
      id: idOf('punch card rules'),
      active: true,
      stampsNeeded: 6,
      reward: 'A masala chai',
    });
  }

  if (has('rewards')) {
    await save(owner, 'POST', '/api/docks/rewards/points', {
      ...{ id: idOf('points rules'), active: true, earnPaise: 1_000, pointPaise: 50 },
      ends: { kind: 'months', months: 12 },
      levels: [{ name: 'Gold', fromPoints: 1_000, percent: 150 }],
    });
    const offers: [string, object][] = [
      [
        'Quiet afternoon',
        {
          kind: 'happy_hour',
          discount: { type: 'percent', value: 15 },
          hours: { days: [0, 1, 2, 3, 4], fromMinute: 15 * 60, toMinute: 18 * 60 },
        },
      ],
      [
        'Welcome coupon',
        {
          kind: 'coupon',
          code: 'NAMASTE50',
          discount: { type: 'amount', value: 5_000 },
          minSpendPaise: 30_000,
          guestLimit: 1,
        },
      ],
      [
        'Tenth visit',
        { kind: 'automatic', discount: { type: 'percent', value: 20 }, everyVisits: 10 },
      ],
    ];
    for (const [name, terms] of offers) {
      const body = { id: idOf('offer terms', name), active: true, name, ...terms };
      await save(owner, 'POST', `/api/docks/rewards/offers/${idOf('offer', name)}`, body);
    }
    say('Points, and three offers');

    const guest = idOf('customer', 'credit');
    const sold = {
      id: idOf('credit', 'sold'),
      customerId: guest,
      amountPaise: 100_000,
      method: 'upi',
    };
    if (
      (await owner('GET', '/api/docks/rewards/ready')).body['toSell'] === true &&
      (await owner('GET', `/api/customers/${guest}`)).status === 404
    ) {
      // Without a number, because a made-up one may be a real person's.
      await save(owner, 'POST', '/api/customers', { id: guest, name: 'Sample Guest' });
      await save(owner, 'POST', '/api/docks/rewards/credit', sold);
      say('A guest who paid ahead');
    }
  }

  if (has('follow-ups')) {
    const at = '/api/docks/follow-ups';
    await save(owner, 'POST', `${at}/rules`, {
      ...{ id: idOf('message rules'), way: 'tap', mostMessages: 4 },
      ...{ fromMinute: 9 * 60, toMinute: 21 * 60, reviewUrl: 'https://example.com/review' },
    });
    for (const [kind, words, more] of [
      ['thank_you', 'Hi {name}, thank you for coming to {restaurant}.', { afterHours: 3 }],
      [
        'win_back',
        'Hi {name}, it has been a while. We would love to see you at {restaurant} again.',
        { afterDays: 45 },
      ],
      ['birthday', 'Happy birthday, {name}! Warm wishes from all of us at {restaurant}.', {}],
    ] as const) {
      const body = { id: idOf('message', kind), kind, active: true, words, ...more };
      await save(owner, 'POST', `${at}/templates`, body);
    }
    // No guests: a made-up number may be somebody's, and staff could press Send.
    say('Three messages to guests');
  }

  const eventId = idOf('catering event');
  const catering = '/api/docks/catering';
  if (has('catering') && (await owner('GET', `${catering}/events/${eventId}`)).status === 404) {
    // Without a phone number: a made-up one may be somebody's.
    const customerId = idOf('catering customer');
    await save(owner, 'POST', '/api/customers', { id: customerId, name: 'Sample customer' });
    const inDays = (days: number) =>
      new Date(Date.now() + 330 * 60_000 + days * 86_400_000).toISOString().slice(0, 10);
    const versionId = idOf('catering quote');
    await save(owner, 'POST', `${catering}/events`, {
      ...{ id: eventId, versionId, customerId, title: 'Sample wedding lunch' },
      ...{ place: 'Sample Hall, Test Road', day: inDays(21), minute: 13 * 60, guests: 80 },
      lines: [
        { name: 'Full veg meal', note: null, count: null, unitPaise: 45_000 },
        { name: 'Paneer tikka', note: 'No onion for 10', count: null, unitPaise: null },
        { name: 'Live dosa counter', note: null, count: 2, unitPaise: 350_000 },
      ],
      ...{ terms: 'Half in advance. The rest on the day.', validUntil: inDays(7) },
      taxClass: 'gst_5',
    });
    const seen = { number: 1, revision: 1 };
    await save(owner, 'POST', `${catering}/events/${eventId}/send`, { versionId, seen });
    say('A catering quote that waits for its customer');
  }

  if (has('games')) {
    const prize = (name: string, costPaise: number) => ({
      ...{ id: idOf('game prize', name), name, costPaise },
    });
    const games: [string, object][] = [
      [
        'scratch',
        {
          ...{ budgetPaise: 500_000, prizeDays: 30, minSpendPaise: 20_000 },
          prizes: [
            { ...prize('A free masala chai', 1_500), chance: 200 },
            { ...prize('A free gulab jamun', 3_000), chance: 100 },
            { ...prize('A free thali', 12_000), chance: 10, most: 10 },
          ],
        },
      ],
      [
        'streak',
        {
          ...{ budgetPaise: 300_000, prizeDays: 30, every: 'week', times: 4 },
          prize: prize('A free masala dosa', 6_000),
        },
      ],
      [
        'referral',
        {
          ...{ budgetPaise: 300_000, prizeDays: 30, minSpendPaise: 20_000, mostFriends: 10 },
          guestPrize: prize('A free filter coffee', 2_000),
          friendPrize: prize('A free lassi', 3_000),
        },
      ],
    ];
    for (const [kind, rest] of games) {
      const body = { id: idOf('game terms', kind), gameId: idOf('game', kind), active: true };
      await save(owner, 'POST', '/api/docks/games/games', { ...body, kind, ...rest });
    }
    say('Three games with prizes');
  }

  if (has('meal-plans')) {
    const path = '/api/docks/meal-plans';
    const plan = { id: idOf('meal plan'), name: 'Monthly lunch', meals: 26, times: ['lunch'] };
    const pricePaise = 234_000;
    // Made once: an owner who tries it out may have changed it, or ended the plan of the sample guest.
    const { plans } = (await owner('GET', `${path}/plans`)).body as { plans: { id: string }[] };
    if (!plans.some((one) => one.id === plan.id)) {
      const terms = { ...plan, days: 35, pricePaise, active: true };
      await save(owner, 'POST', `${path}/plans`, terms);
      // Without a number, because a made-up one may be a real person's.
      const customerId = idOf('meal plan customer');
      await save(owner, 'POST', '/api/customers', { id: customerId, name: 'Sample guest' });
      const guestId = idOf('meal plan guest');
      await save(owner, 'POST', `${path}/guests`, { id: guestId, customerId });
      await save(owner, 'POST', `${path}/passes`, {
        ...{ id: idOf('sold meal plan'), guestId, planId: plan.id, pricePaise, paidHow: 'cash' },
        firstDay: new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10),
      });
    }
    say('A meal plan, and a guest who has one');
  }

  if (has('payments')) {
    // Made up, and at a bank that does not exist, so that money can reach nobody.
    const upiId = 'test.cafe@example';
    await save(owner, 'POST', '/api/docks/payments/settings', { upiId }, idOf('UPI ID'));
  }

  if (has('delivery')) {
    const path = '/api/docks/delivery';
    const first = idOf('delivery', 'SAMPLE101');
    // Made once: an owner who tries it out may have cancelled or changed something. Without any
    // customer, because a made-up number may be a real person's.
    if ((await owner('GET', `${path}/deliveries/${first}`)).status === 404) {
      for (const [number, name, totalPaise] of [
        ['SAMPLE101', 'Masala dosa', 24_000],
        ['SAMPLE102', 'Filter coffee', 8_000],
        ['SAMPLE103', 'Paneer tikka', 32_000],
      ] as const) {
        const delivery = {
          ...{ app: { name: 'Sample App', number }, customer: null, address: null },
          ...{ lines: [{ name, count: 2 }], totalPaise, collectPaise: 0 },
        };
        await save(owner, 'POST', `${path}/deliveries`, delivery, idOf('delivery', number));
      }
      const day = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
      // One is missing and one has another sum, so that there is something to see.
      const lines = [
        { number: 'SAMPLE101', valuePaise: 24_000, paidPaise: 18_000 },
        { number: 'SAMPLE102', valuePaise: 7_000, paidPaise: 5_250 },
      ];
      const payout = { app: 'Sample App', fromDay: day, toDay: day, lines };
      await save(owner, 'POST', `${path}/payouts`, payout, idOf('payout'));
    }
    say('Deliveries of a made-up app, and its payout');
  }
  const sizeId = (drink: string, size: string) => idOf('drink', drink, size);
  if (has('bar')) {
    // Made up, like the tax on the drinks. Open all day, so that it can be tried at any hour.
    const allDay = { from: 5 * 60, to: 5 * 60 - 1 };
    await save(
      owner,
      'POST',
      '/api/docks/bar/rules',
      { legalAge: 25, hours: Array(7).fill(allDay), taxInside: false, licence: 'TEST-000' },
      idOf('bar rules'),
    );
    for (const { name, sizes, bottles, ...drink } of DRINKS) {
      const id = idOf('drink', name);
      const body = {
        name,
        ...drink,
        sizes: sizes.map((s) => ({ id: sizeId(name, s.name), ...s })),
      };
      await save(owner, 'POST', `/api/docks/bar/drinks/${id}`, body, idOf('drink saved', name));
      if (bottles === 0) continue;
      const received = { kind: 'received', drinkId: id, bottles };
      await save(owner, 'POST', '/api/docks/bar/bottles', received, idOf('bottles', name));
    }
    say('Bar');
  }

  if (has('orders') && has('menu') && has('tables')) await sampleDay();

  /** A few guests, orders in every state, and bills. From a till, by the people who would do it. */
  async function sampleDay() {
    const seen = await owner('GET', `/api/docks/orders/orders/${idOf('order', 'sweets')}`);
    if (seen.status === 200) return;
    // Left behind if this broke off half way the last time.
    const { devices = [] } = (await save(owner, 'GET', '/api/devices')) as {
      devices?: { id: string; name: string; removedAt: string | null }[];
    };
    for (const old of devices) {
      if (old.name === TILL && old.removedAt === null) {
        await save(owner, 'POST', `/api/devices/${old.id}/remove`);
      }
    }
    const deviceId = randomUUID();
    // The owner sets the till up, and staff use it from then on.
    const desk = caller(app, origin, new Map());
    await save(desk, 'POST', '/api/devices', { id: deviceId, name: TILL, outletId: TENANT });
    try {
      await sampleOrders(desk);
    } finally {
      // Nobody holds this till, so it must not stay signed in.
      await save(owner, 'POST', `/api/devices/${deviceId}/remove`);
    }
  }

  async function sampleOrders(desk: Call) {
    const signIn = (role: Role) =>
      save(desk, 'POST', '/api/staff-session', { staffId: idOf('staff', role), pin: pins[role] });

    const lineOf = (order: string, w: Wanted, n: number) => ({
      lineId: idOf('order', order, 'line', String(n)),
      itemId: itemId(w.dish),
      variantId: w.size !== undefined ? idOf('dish', w.dish, w.size) : null,
      choices:
        w.pick !== undefined ? [{ choiceId: idOf('dish', w.dish, 'pick', w.pick), count: 1 }] : [],
      amount:
        w.grams !== undefined
          ? { unit: 'gram', grams: w.grams }
          : { unit: 'piece', count: w.count ?? 1 },
      note: w.note ?? null,
    });
    /** The server works out the total: the first answer names it, as a screen with old prices hears it. */
    async function order(name: string, table: string | null, wanted: readonly Wanted[]) {
      // Without a table the till gives out the number, as it does without internet.
      const mine =
        table === null
          ? ((await save(desk, 'POST', '/api/docks/orders/tokens/mine')) as {
              day: string;
              letter: string;
              next: number;
            })
          : null;
      const body = (totalPaise: number) => ({
        id: idOf('order', name),
        token: mine !== null ? { day: mine.day, letter: mine.letter, number: mine.next } : null,
        channel: table !== null ? 'dine_in' : 'parcel',
        note: null,
        table:
          table !== null ? { tableId: tableId(table), sittingId: idOf('sitting', table) } : null,
        lines: wanted.map((w, n) => lineOf(name, w, n)),
        totalPaise,
      });
      const path = '/api/docks/orders/orders';
      const asked = await desk('POST', path, body(0));
      const refusal = asked.body['refusal'] as { reason?: string; totalPaise?: number } | undefined;
      if (refusal?.reason !== 'total_changed' || refusal.totalPaise === undefined) {
        throw new Error(`Order ${name}: ${asked.status} ${JSON.stringify(asked.body)}`);
      }
      await save(desk, 'POST', path, body(refusal.totalPaise));
      return {
        id: idOf('order', name),
        totalPaise: refusal.totalPaise,
        label: table ?? `Parcel · ${mine?.letter}-${mine?.next}`,
      };
    }
    const seat = (table: string, guests: number) =>
      save(desk, 'POST', '/api/docks/tables/sittings', {
        id: idOf('sitting', table),
        tableIds: [tableId(table)],
        guests,
      });
    const stage = (name: string, to: string) =>
      save(
        desk,
        'POST',
        `/api/docks/orders/orders/${idOf('order', name)}/stage`,
        { stage: to },
        idOf('order', name, to),
      );

    await signIn('waiter');
    await seat('T1', 2);
    await order('first', 'T1', [
      { dish: 'Paneer tikka', size: 'Full' },
      { dish: 'Butter naan', count: 3, pick: 'Garlic' },
      { dish: 'Lassi', size: 'Large', pick: 'Sweet', count: 2, note: 'Less sugar' },
    ]);
    await seat('T4', 5);
    const party = await order('party', 'T4', [
      { dish: 'Veg biryani', size: 'Full', count: 2 },
      { dish: 'Chicken curry' },
      { dish: 'Tandoori roti', count: 8 },
      { dish: 'Fresh lime soda', count: 5 },
    ]);
    await save(desk, 'POST', '/api/docks/tables/guests', {
      id: idOf('waiting guest'),
      name: 'Waiting Guest',
      guests: 3,
    });
    say('Guests at two tables, one party waiting');

    if (has('bar')) {
      for (const [tableName, drinks] of Object.entries(TABS)) {
        const lines = drinks.map(([drink, size, count]) => ({
          ...{ id: idOf('bar line', tableName, drink), sizeId: sizeId(drink, size), count },
          unitPaise:
            DRINKS.find((d) => d.name === drink)?.sizes.find((s) => s.name === size)?.pricePaise ??
            0,
        }));
        const opens = { label: null, tableName, ageConfirmed: true };
        const round = { tabId: idOf('bar tab', tableName), opens, lines };
        await save(desk, 'POST', '/api/docks/bar/rounds', round, idOf('bar round', tableName));
      }
      say('Two bar tabs');
    }

    await signIn('cashier');
    const shiftId = idOf('shift');
    let drawerPaise = 200_000;
    if (has('shifts')) {
      await save(desk, 'POST', '/api/docks/shifts/shifts', { openingPaise: drawerPaise }, shiftId);
    }
    await save(desk, 'POST', '/api/docks/tables/guests', {
      id: idOf('booking'),
      name: 'Booked Guest',
      guests: 6,
      bookedFor: new Date(Date.now() + 24 * 60 * 60_000).toISOString(),
      tableIds: [tableId('R2')],
    });
    const parcel = await order('parcel', null, [
      { dish: 'Dal makhani' },
      { dish: 'Butter naan', count: 2 },
    ]);
    const sweets = await order('sweets', null, [
      { dish: 'Kaju katli', grams: 250 },
      { dish: 'Masala chai', count: 4 },
    ]);
    if (has('billing')) {
      const mine = await save(desk, 'POST', '/api/docks/billing/numbers/mine', { known: null });
      const numbers = mine as unknown as { series: string; financialYear: string; last: number };
      let sequence = numbers.last;
      const partyBill = idOf('bill', party.id);
      const isNew = (await desk('GET', `/api/docks/billing/bills/${partyBill}`)).status === 404;
      for (const [{ id, label }, more] of [
        [party, {}],
        [parcel, { discount: { type: 'percent', value: 10, reason: 'Regular guest' } }],
        [sweets, {}],
      ] as const) {
        const contents = { orderIds: [id], label, ...more };
        const seenFirst = await save(desk, 'POST', '/api/docks/billing/preview', contents);
        const totalPaise = Number(seenFirst?.['totalPaise']);
        sequence += 1;
        await save(desk, 'POST', '/api/docks/billing/bills', {
          id: idOf('bill', id),
          ...contents,
          number: {
            series: numbers.series,
            financialYear: numbers.financialYear,
            sequence,
          },
          totalPaise,
        });
        // The party is still at its table. With its bill paid, an order is too.
        if (!has('payments') || id === party.id) continue;
        const payment = {
          ...{ billId: idOf('bill', id), method: id === sweets.id ? 'upi' : 'cash' },
          ...{ amountPaise: totalPaise, duePaise: totalPaise, more: false },
          ...{ tenderedPaise: null, reference: null, shareIndex: null },
        };
        await save(desk, 'POST', '/api/docks/payments/payments', payment, idOf('payment', id));
        if (payment.method === 'cash') drawerPaise += totalPaise;
      }
      if (isNew && has('payments') && has('qr')) {
        // A guest of the party looked at the bill, went to pay and came back without. Left like that,
        // so that no till rings for money that never comes.
        const places = { placeIds: [tableId('T4')] };
        const made = await save(owner, 'POST', '/api/docks/qr/places/codes', places);
        const [{ code } = { code: '' }] = made?.['codes'] as { code: string }[];
        const phone = caller(app, origin, new Map());
        const visit = await save(phone, 'POST', '/api/visits', { code });
        const mine = `/api/visits/${String(visit?.['visitId'])}/docks/payments`;
        const table = await save(phone, 'GET', `${mine}/table`);
        const [bill] = table?.['bills'] as { billId: string; duePaise: number }[];
        if (bill === undefined) throw new Error('The guest does not see their bill');
        const { billId, duePaise } = bill;
        const wants = { billId, duePaise, amountPaise: duePaise, shareIndex: null };
        const claimId = idOf('claim');
        await save(phone, 'POST', `${mine}/claims`, wants, claimId);
        await save(phone, 'POST', `${mine}/claims/${claimId}/stop`, {});
        say('A guest who looked at their bill');
      }
    }
    const onBill = has('billing') && has('payments');
    for (const paid of onBill ? [] : [parcel, sweets]) {
      await save(
        desk,
        'POST',
        `/api/docks/orders/orders/${paid.id}/paid`,
        { totalPaise: paid.totalPaise },
        idOf('paid', paid.id),
      );
    }
    for (const to of ['preparing', 'ready', 'collected']) await stage('sweets', to);
    say('Parcels and bills');
    if (has('shifts')) {
      const milk = { kind: 'paid', amountPaise: 12_000, reason: 'Milk', approvalId: null };
      const shift = `/api/docks/shifts/shifts/${shiftId}`;
      await save(desk, 'POST', `${shift}/moves`, milk, idOf('shift', 'milk'));
      // Ten rupees short, so that there is something to explain.
      const counted = { countedPaise: drawerPaise - milk.amountPaise - 1_000, salesPaise: null };
      await save(desk, 'POST', `${shift}/close`, counted, idOf('shift', 'close'));
      say('A closed shift');
    }
  }

  // From the price until the owner's yes every dock counts as off, and what is still on its way to the
  // kitchen then would be dropped.
  await passedOn(options);
  const waitsForYes = await price(options, team);
  return { kept, waitsForYes: waitsForYes && (await mustAgreeFirst(options)) };
}
