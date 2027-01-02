import { control, data, type Database, type Tx } from '@flicker/db';
import {
  FEATURES,
  featuresNeededBy,
  firstRelease,
  NAMED,
  recordId,
  NOT_STORABLE,
  storable,
  typed,
} from '@flicker/schemas';
import {
  AppError,
  checkDatabases,
  classifyError,
  readJson,
  type SafeLogger,
  type StationEnv,
} from '@flicker/station';
import type { DockDefinition } from '@flicker/dock-sdk';
import { recordActivity, type Activity } from '@flicker/station/activity';
import type { AuthService, EmailAdapter } from '@flicker/station/auth';
import { legalBody, newestLegal, saveLegal } from '@flicker/station/legal';
import type { LiveHub } from '@flicker/station/live';
import { and, asc, desc, eq, gt, inArray, isNull, max, sql } from 'drizzle-orm';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { readBackups } from '../backup-report';
import type { FaultWatch } from '../health';
import { mountEnquiryAdmin } from '../enquiries';
import { newTexts } from '../agreement/texts';
import { mountPayAdmin, type PayDesk } from '../pay';
import { createAdminAccess, type Member } from './access';
import { lockDues, readAccount, setPaidDocks, startAgain } from '../dues';
import { addDays, addMonths, dayInIndia } from './billing';
import { mountMessageLimit, readMessages } from './messages';
import { mountOrderingSwitch, readOrderingStop, stoppedRestaurants } from './ordering';
import { mountSiteEditor } from './site';
import {
  checkSetup,
  dockId,
  MAX_PRICE_PAISE,
  paise,
  plan,
  planChanges,
  totals,
  type CurrentLine,
  type ListPrice,
  type Plan,
} from './plan';

const { tenants, tenantDocks, dockControls, signupRequests, tenantPrices, priceList } = control;
const { setupList, tenantSetupPrices, tenantSetupStarts } = control;
const { tenantPayments, tenantDues, tenantPlannedRemovals, tenantAgreements } = control;
const { tenantDeals } = control;
const { adminLog, adminMembers, adminAssignments, authUsers } = control;

/** How long one reason opens a restaurant's private data. */
export const VISIT_MINUTES = 30;
const DAY_MS = 24 * 60 * 60_000;
/** No payment is from before this, and none pays for more than this far ahead. */
const FIRST_PAYMENT_DAY = '2025-01-01';
const PAID_AHEAD_MONTHS = 60;
/** A superadmin gives more days one step at a time. */
const MORE_DAYS_MAX = 90;
/** How far ahead a feature's last day may be. */
const REMOVAL_DAYS_MAX = 400;
const HISTORY = 100;
const LIST_MAX = 1000;
const OPEN = ['new', 'question'] as const;
const ADVICE = [
  'restaurant.suspend_advised',
  'restaurant.advice_closed',
  'restaurant.suspended',
  'restaurant.restored',
];

const OWNER_NEWS = {
  approved: 'Your restaurant request has been approved',
  declined: 'Your restaurant request has an answer',
  question: 'We have a question about your restaurant request',
  setup: 'We have started your setup',
} as const;

const reason = z.string().trim().min(5).max(500).refine(storable, NOT_STORABLE);
const reasonBody = z.strictObject({ reason });
const limits = {
  level: z.enum(['superadmin', 'admin']),
  mayApprove: z.boolean(),
  mayChangePrices: z.boolean(),
  mayRecordPayments: z.boolean().optional(),
  trialDaysMax: z.int().min(0).max(365),
};
/** Restaurants an admin looks after. */
const someRestaurants = z.array(recordId).max(LIST_MAX);
/** Approving: the plan, and what the owner will read and agree to at their next sign-in. */
const approval = plan.extend({
  agreement: legalBody
    .extend({
      signatory: typed(120, NAMED),
      /** For this restaurant only. */
      notes: typed(2000, NAMED, true).nullable(),
    })
    .optional(),
});
/** A change of an existing restaurant's features. */
const planChange = plan.extend({
  /** How many unfinished things the admin was shown for each feature being removed. */
  openSeen: z.record(z.string().max(63), z.int().min(0)).optional(),
});
const removals = z.strictObject({
  dockIds: z
    .array(dockId)
    .min(1)
    .refine((ids) => new Set(ids).size === ids.length),
  /** The last day on which they work, in India. */
  lastDay: z.iso.date().nullable(),
});
const payment = z
  .strictObject({
    amountPaise: z.int().min(0).max(10_000_000_000),
    paidOn: z.iso.date(),
    reference: z
      .string()
      .max(60)
      .transform((r) => r.replace(/\s/g, '').toUpperCase())
      .pipe(z.string().regex(/^[A-Z0-9-]{4,40}$/)),
    /** The part of it that is for the setup cost. */
    setupPaise: z.int().min(0).max(MAX_PRICE_PAISE).default(0),
    /** Both null: it is for the setup cost alone. */
    from: z.iso.date().nullable(),
    to: z.iso.date().nullable(),
    /** The entry this one replaces. An amount of 0 then cancels it. */
    corrects: recordId.optional(),
    note: reason.optional(),
  })
  .refine((p) =>
    p.from === null || p.to === null
      ? p.from === p.to && p.setupPaise === p.amountPaise
      : (p.setupPaise < p.amountPaise || p.setupPaise === 0) &&
        p.from <= p.to &&
        Date.parse(p.to) - Date.parse(p.from) <= 800 * DAY_MS,
  )
  .refine((p) => p.corrects !== undefined || p.amountPaise > 0)
  .refine((p) => p.corrects === undefined || p.note !== undefined);

export interface AdminOptions {
  readonly databases: {
    /** `flicker_admin` on the control database. */
    readonly admin: Database;
    readonly control: Database;
    readonly data: Database;
  };
  readonly auth: Pick<AuthService, 'readSession'>;
  readonly live: LiveHub;
  readonly faults: FaultWatch | undefined;
  /** Where the server's backups note how they went. Left out, health says nothing about them. */
  readonly backupStatus?: string;
  /** The features the server runs, asked for their unfinished work before one is removed. */
  readonly docks: readonly DockDefinition[];
  readonly logger: SafeLogger;
  /** Payments through the payment service. Left out, the server has no keys for it. */
  readonly pay?: PayDesk | undefined;
  /** Sends the answer to a signup request. */
  readonly mail?: EmailAdapter;
  readonly name?: string;
  readonly now?: () => number;
}

async function findRestaurant(tx: Tx, tenantId: string, lock = false) {
  const query = tx.select().from(tenants).where(eq(tenants.id, tenantId));
  const [found] = lock ? await query.for('no key update') : await query;
  if (found === undefined) throw new AppError('NOT_FOUND');
  return found;
}

/** The newest price of every feature, for one restaurant or for all this person sees. */
function newestPrices(tx: Tx, tenantId?: string) {
  return tx
    .selectDistinctOn([tenantPrices.tenantId, tenantPrices.dockId])
    .from(tenantPrices)
    .where(tenantId !== undefined ? eq(tenantPrices.tenantId, tenantId) : undefined)
    .orderBy(
      tenantPrices.tenantId,
      tenantPrices.dockId,
      desc(tenantPrices.createdAt),
      desc(tenantPrices.id),
    );
}

/** The id of the last change to a restaurant's prices, or null if it has none. */
async function lastPriceChange(tx: Tx, tenantId: string): Promise<string | null> {
  const [last] = await tx
    .select({ id: tenantPrices.id })
    .from(tenantPrices)
    .where(eq(tenantPrices.tenantId, tenantId))
    .orderBy(desc(tenantPrices.createdAt), desc(tenantPrices.id))
    .limit(1);
  return last?.id ?? null;
}

/** The newest setup cost of one restaurant, or null if none was ever set. */
async function newestSetup(tx: Tx, tenantId: string) {
  const s = tenantSetupPrices;
  const [last] = await tx
    .select({ id: s.id, pricePaise: s.pricePaise, since: s.createdAt })
    .from(s)
    .where(eq(s.tenantId, tenantId))
    .orderBy(desc(s.createdAt), desc(s.id))
    .limit(1);
  return last ?? null;
}

async function readSetupList(tx: Tx) {
  const [listed] = await tx
    .select({ pricePaise: setupList.pricePaise, floorPaise: setupList.floorPaise })
    .from(setupList);
  return listed;
}

/** Every feature, also those nobody has set anything for. */
async function readList(tx: Tx): Promise<Map<string, ListPrice>> {
  const rows = new Map((await tx.select().from(priceList)).map((r) => [r.dockId, r]));
  return new Map(
    FEATURES.map(({ dockId: id }) => [
      id,
      rows.get(id) ?? {
        dockId: id,
        pricePaise: null,
        floorPaise: null,
        release: firstRelease(id),
      },
    ]),
  );
}

async function stoppedDocks(tx: Tx): Promise<string[]> {
  const rows = await tx
    .select({ dockId: dockControls.dockId })
    .from(dockControls)
    .where(eq(dockControls.emergencyStopped, true));
  return rows.map((r) => r.dockId);
}

/** Restaurants an admin asked to suspend and nobody has decided on. */
async function openAdvice(tx: Tx, tenantId?: string) {
  const rows = await tx
    .selectDistinctOn([adminLog.restaurantId], {
      restaurantId: adminLog.restaurantId,
      action: adminLog.action,
      note: adminLog.note,
      at: adminLog.at,
      by: authUsers.name,
    })
    .from(adminLog)
    .leftJoin(authUsers, eq(authUsers.id, adminLog.userId))
    .where(
      and(
        inArray(adminLog.action, ADVICE),
        tenantId !== undefined ? eq(adminLog.restaurantId, tenantId) : undefined,
      ),
    )
    .orderBy(adminLog.restaurantId, desc(adminLog.at));
  return rows.filter((r) => r.action === ADVICE[0]);
}

async function takeOn(tx: Tx, member: Member, tenantId: string): Promise<void> {
  // First, because the database hides a decided request from an admin it does not belong to.
  if (member.level === 'superadmin') return;
  await tx
    .insert(adminAssignments)
    .values({ tenantId, userId: member.userId })
    .onConflictDoNothing();
}

/** The features that end on a chosen day, with that day. */
async function plannedRemovals(tx: Tx, tenantId: string): Promise<Map<string, string>> {
  const rows = await tx
    .select({ dockId: tenantPlannedRemovals.dockId, lastDay: tenantPlannedRemovals.lastDay })
    .from(tenantPlannedRemovals)
    .where(eq(tenantPlannedRemovals.tenantId, tenantId));
  return new Map(rows.map((r) => [r.dockId, r.lastDay]));
}

/** Refuses a plan in which a feature would outlive one that it needs. */
function assertRemovals(dockIds: readonly string[], ends: ReadonlyMap<string, string>): void {
  const never = '9999-12-31';
  for (const id of dockIds) {
    for (const need of featuresNeededBy(id)) {
      if ((ends.get(need) ?? never) < (ends.get(id) ?? never)) {
        throw new AppError('VALIDATION_FAILED');
      }
    }
  }
}

/**
 * Writes a restaurant's new prices and opens or closes its features. The caller has locked the
 * restaurant. Default prices are only read, so changing one later changes nothing here.
 */
async function savePlan(
  tx: Tx,
  member: Member,
  tenantId: string,
  wanted: Plan,
  nowMs: number,
  isNew = false,
) {
  await lockDues(tx, tenantId);
  if ((await lastPriceChange(tx, tenantId)) !== wanted.seen) {
    throw new AppError('CHANGED_MEANWHILE');
  }
  const current = await newestPrices(tx, tenantId);
  const tried = await tx
    .selectDistinct({ dockId: tenantPrices.dockId })
    .from(tenantPrices)
    .where(and(eq(tenantPrices.tenantId, tenantId), eq(tenantPrices.kind, 'trial')));
  const changes = planChanges({
    member,
    current,
    triedBefore: new Set(tried.map((t) => t.dockId)),
    list: await readList(tx),
    lines: wanted.lines,
    nowMs,
  });
  const setupWas = await newestSetup(tx, tenantId);
  const setupPaise = wanted.setup?.pricePaise ?? setupWas?.pricePaise ?? 0;
  if (wanted.setup !== undefined && wanted.setup.seen !== (setupWas?.id ?? null)) {
    throw new AppError('CHANGED_MEANWHILE');
  }
  checkSetup({
    member,
    isNew,
    nowPaise: setupWas?.pricePaise ?? 0,
    paidPaise: (await readAccount(tx, tenantId, nowMs)).setup.paidPaise,
    wantedPaise: setupPaise,
    list: await readSetupList(tx),
  });
  const setupChanged = setupPaise !== (setupWas?.pricePaise ?? 0);
  if (changes.length === 0 && !setupChanged) throw new AppError('VALIDATION_FAILED');

  if (setupChanged) {
    await tx.insert(tenantSetupPrices).values({
      tenantId,
      id: crypto.randomUUID(),
      pricePaise: setupPaise,
      setBy: member.userId,
    });
  }
  if (changes.length > 0) {
    await tx.insert(tenantPrices).values(
      changes.map((line) => ({
        ...line,
        tenantId,
        id: crypto.randomUUID(),
        setBy: member.userId,
      })),
    );
  }
  const removed = changes.filter((l) => l.kind === 'removed').map((l) => l.dockId);
  if (removed.length > 0) {
    await tx
      .delete(tenantPlannedRemovals)
      .where(
        and(
          eq(tenantPlannedRemovals.tenantId, tenantId),
          inArray(tenantPlannedRemovals.dockId, removed),
        ),
      );
  }
  // What stays must not need a feature that ends on a day, unless it ends by then too.
  assertRemovals(
    wanted.lines.map((l) => l.dockId),
    await plannedRemovals(tx, tenantId),
  );
  const { paidDocks, due } = await readAccount(tx, tenantId, nowMs);
  await setPaidDocks(tx, tenantId, paidDocks);
  // The setup cost was all that was due, and is no longer asked for.
  if (setupChanged && due === null) await startAgain(tx, tenantId);
  const before = new Map(current.map((l) => [l.dockId, l]));
  for (const line of changes) {
    const given = line.kind !== 'removed';
    // Taken away, it ends as a trial does: past records stay readable, and the restaurant cannot
    // switch it on. The database's own clock, which is the one that decides.
    const trialEndsAt = given ? line.trialEndsAt : sql`now()`;
    const had = (before.get(line.dockId)?.kind ?? 'removed') !== 'removed';
    const updatedAt = new Date(nowMs);
    await tx
      .insert(tenantDocks)
      .values({
        tenantId,
        dockId: line.dockId,
        approved: true,
        enabled: given,
        trialEndsAt,
        updatedAt,
      })
      .onConflictDoUpdate({
        target: [tenantDocks.tenantId, tenantDocks.dockId],
        set: {
          approved: true,
          trialEndsAt,
          updatedAt,
          // A new price leaves a feature on or off as the restaurant has it.
          ...(given && had ? {} : { enabled: given }),
        },
      });
  }
  const after = new Map<
    string,
    Pick<CurrentLine, 'dockId' | 'kind' | 'pricePaise' | 'trialEndsAt'>
  >(before);
  for (const line of changes) after.set(line.dockId, line);
  return {
    docks: changes.map((l) => l.dockId),
    details: {
      lines: changes.map((l) => {
        const old = before.get(l.dockId);
        return {
          dock: l.dockId,
          kind: l.kind,
          paise: l.pricePaise,
          ...(l.trialEndsAt !== null ? { trialEndsAt: l.trialEndsAt.toISOString() } : {}),
          ...(old !== undefined ? { was: { kind: old.kind, paise: old.pricePaise } } : {}),
        };
      }),
      totalPaise: {
        from: totals([...before.values()]).nowPaise,
        to: totals([...after.values()]).nowPaise,
      },
      ...(setupChanged ? { setupPaise: { from: setupWas?.pricePaise ?? 0, to: setupPaise } } : {}),
    },
  };
}

/** `/api/admin/*`: the panel of the people who run Flicker. */
export function mountAdmin(app: Hono<StationEnv>, options: AdminOptions): void {
  const { databases, live, faults, logger, now = Date.now } = options;
  const { signedIn, read, change } = createAdminAccess({
    adminDb: databases.admin,
    auth: options.auth,
    now,
  });
  const restaurantId = (c: Context<StationEnv>) => recordId.parse(c.req.param('id'));

  /** Tells the restaurant in its own activity log. */
  const tellRestaurant = (tenantId: string, activity: Activity) =>
    databases.data.withTenant({ tenantId }, (tx) =>
      recordActivity(tx, { kind: 'platform', tenantId }, activity),
    );
  /**
   * After a change is saved. That log is in the other database, so one transaction cannot hold
   * both (L-067). The panel's own history already has the change, so a failure here is not the
   * end of it.
   */
  async function tellAfterwards(tenantId: string, activity: Activity): Promise<void> {
    try {
      await tellRestaurant(tenantId, activity);
    } catch (err) {
      logger.error('http.error', { errorCode: classifyError(err).code });
    }
  }

  /**
   * Tells the person who asked that there is news. Nothing private is in it: not the restaurant, the
   * question or the reason. A request sent twice by the admin's browser does not get here twice.
   */
  async function writeToOwner(to: string, news: keyof typeof OWNER_NEWS): Promise<void> {
    try {
      const name = options.name ?? 'Flicker';
      await options.mail?.send({
        to,
        subject: `${name}: ${OWNER_NEWS[news]}`,
        text:
          news === 'setup'
            ? `${OWNER_NEWS.setup}. From today the setup cost is refunded only if we cannot finish it. Open ${name} and sign in with this email address to see your plan.`
            : `${OWNER_NEWS[news]}. Open ${name} and sign in with this email address to read it.`,
      });
    } catch {
      // The answer is saved and shows in the app. The mail service's words may name the address.
      logger.error('http.error', { errorCode: 'SERVICE_UNAVAILABLE' });
    }
  }

  app.use('/api/admin/*', signedIn);
  mountSiteEditor(app, { read, change });
  mountEnquiryAdmin(app, { read, change }, now);
  mountPayAdmin(app, { access: { read, change }, desk: options.pay });
  mountMessageLimit(app, { change, tell: tellAfterwards, reason });
  mountOrderingSwitch(app, { change, live, tell: tellAfterwards, reasonBody, now });

  app.get('/api/admin/me', async (c) => c.json(await read(c, 'any', async (_, member) => member)));

  const { backupStatus } = options;
  app.get('/api/admin/home', async (c) =>
    c.json(
      await read(c, 'any', async (tx) => {
        const requests = await tx
          .select({
            id: tenants.id,
            name: tenants.name,
            city: tenants.city,
            state: signupRequests.state,
            createdAt: signupRequests.createdAt,
          })
          .from(signupRequests)
          .innerJoin(tenants, eq(tenants.id, signupRequests.tenantId))
          .where(inArray(signupRequests.state, [...OPEN]))
          .orderBy(asc(signupRequests.createdAt));
        const shown = await tx
          .select({ id: tenants.id, name: tenants.name, status: tenants.status })
          .from(tenants)
          .where(inArray(tenants.status, ['active', 'suspended']));
        const active = new Map(shown.filter((t) => t.status === 'active').map((t) => [t.id, t]));
        const prices = (await newestPrices(tx)).filter((p) => active.has(p.tenantId));
        const soon = now() + 7 * DAY_MS;
        const names = new Map(shown.map((t) => [t.id, t.name]));
        const stopped = await stoppedDocks(tx);
        const dues = await tx
          .select()
          .from(tenantDues)
          .orderBy(asc(tenantDues.dueFrom), asc(tenantDues.tenantId));
        return {
          requests,
          // The database shows none to someone who may not read them.
          messages: await tx.$count(control.enquiries, isNull(control.enquiries.doneAt)),
          unpaid: dues
            .filter((d) => active.has(d.tenantId))
            .map((d) => ({
              restaurantId: d.tenantId,
              name: names.get(d.tenantId) ?? '',
              dueFrom: d.dueFrom,
              readOnlyFrom: d.readOnlyFrom,
            })),
          activeRestaurants: active.size,
          totalPaise: totals(prices).nowPaise,
          suspendAdvice: (await openAdvice(tx)).map((a) => ({
            ...a,
            name: names.get(a.restaurantId ?? '') ?? '',
          })),
          trialsEnding: prices
            .filter((p) => p.trialEndsAt !== null && p.trialEndsAt.getTime() < soon)
            .map((p) => ({
              restaurantId: p.tenantId,
              name: names.get(p.tenantId) ?? '',
              dockId: p.dockId,
              trialEndsAt: p.trialEndsAt,
            }))
            .slice(0, 50),
          stopped,
          ordering: {
            everywhere: await readOrderingStop(tx, null),
            restaurants: await stoppedRestaurants(tx),
          },
          faultsOk: faults?.report().ok ?? true,
          backupsOk: backupStatus === undefined || !(await readBackups(backupStatus, now())).old,
        };
      }),
    ),
  );

  app.get('/api/admin/health', async (c) => {
    await read(c, 'any', async () => undefined);
    const checks = await checkDatabases(
      { control: databases.control, data: databases.data },
      c.get('logger'),
    );
    return c.json({
      databases: checks.checks,
      report: faults?.report() ?? null,
      backups: backupStatus === undefined ? null : await readBackups(backupStatus, now()),
    });
  });

  // Requests

  app.get('/api/admin/requests', async (c) =>
    c.json({
      requests: await read(c, 'approve', (tx) =>
        tx
          .select({
            id: tenants.id,
            name: tenants.name,
            city: tenants.city,
            state: signupRequests.state,
            businessType: signupRequests.businessType,
            dockIds: signupRequests.dockIds,
            answered: sql<boolean>`${signupRequests.answer} IS NOT NULL`,
            createdAt: signupRequests.createdAt,
          })
          .from(signupRequests)
          .innerJoin(tenants, eq(tenants.id, signupRequests.tenantId))
          .where(inArray(signupRequests.state, [...OPEN]))
          .orderBy(asc(signupRequests.createdAt))
          .limit(LIST_MAX),
      ),
    }),
  );

  app.get('/api/admin/requests/:id', async (c) => {
    const id = restaurantId(c);
    return c.json(
      await read(c, 'approve', async (tx) => {
        const restaurant = await findRestaurant(tx, id);
        const [request] = await tx
          .select()
          .from(signupRequests)
          .where(eq(signupRequests.tenantId, id));
        if (request === undefined) throw new AppError('NOT_FOUND');
        return {
          ...request,
          id,
          name: restaurant.name,
          city: restaurant.city,
          legal: await newestLegal(tx, id),
          list: [...(await readList(tx)).values()],
          setupList: (await readSetupList(tx)) ?? null,
          seen: await lastPriceChange(tx, id),
        };
      }),
    );
  });

  /** The open request, locked, so that two admins cannot decide on it at once. */
  async function openRequest(tx: Tx, id: string) {
    const restaurant = await findRestaurant(tx, id, true);
    const [request] = await tx.select().from(signupRequests).where(eq(signupRequests.tenantId, id));
    if (request === undefined) throw new AppError('NOT_FOUND');
    if (request.state === 'approved' || request.state === 'declined') {
      throw new AppError('CHANGED_MEANWHILE');
    }
    return { restaurant, request };
  }

  app.post('/api/admin/requests/:id/approve', async (c) => {
    const id = restaurantId(c);
    const { agreement, ...wanted } = await readJson(c, approval);
    return change(c, 'approve', async (tx, member) => {
      const { request } = await openRequest(tx, id);
      if (wanted.lines.length === 0) throw new AppError('VALIDATION_FAILED');
      await takeOn(tx, member, id);
      const at = new Date(now());
      const { details, docks } = await savePlan(tx, member, id, wanted, at.getTime(), true);
      if (agreement !== undefined) {
        const { signatory, notes, ...legal } = agreement;
        await saveLegal(tx, id, crypto.randomUUID(), legal);
        await tx.insert(tenantDeals).values({
          tenantId: id,
          id: crypto.randomUUID(),
          signatory,
          notes,
          setBy: member.userId,
        });
      }
      await tx.update(tenants).set({ status: 'active', updatedAt: at }).where(eq(tenants.id, id));
      await tx
        .update(signupRequests)
        .set({ state: 'approved', decidedAt: at, updatedAt: at })
        .where(eq(signupRequests.tenantId, id));
      return {
        action: 'request.approved',
        restaurantId: id,
        details,
        after: async () => {
          live.publish(id, { kind: 'switches' });
          await tellAfterwards(id, { action: 'platform.approved', details: { docks } });
          await writeToOwner(request.contactEmail, 'approved');
        },
      };
    });
  });

  app.post('/api/admin/requests/:id/ask', async (c) => {
    const id = restaurantId(c);
    const { question } = await readJson(c, z.strictObject({ question: reason }));
    return change(c, 'approve', async (tx) => {
      const { request } = await openRequest(tx, id);
      await tx
        .update(signupRequests)
        .set({ state: 'question', question, answer: null, updatedAt: new Date(now()) })
        .where(eq(signupRequests.tenantId, id));
      return {
        action: 'request.asked',
        restaurantId: id,
        note: question,
        after: () => writeToOwner(request.contactEmail, 'question'),
      };
    });
  });

  app.post('/api/admin/requests/:id/decline', async (c) => {
    const id = restaurantId(c);
    const body = await readJson(c, reasonBody);
    return change(c, 'approve', async (tx, member) => {
      const { request } = await openRequest(tx, id);
      await takeOn(tx, member, id);
      const at = new Date(now());
      await tx.update(tenants).set({ status: 'closed', updatedAt: at }).where(eq(tenants.id, id));
      await tx
        .update(signupRequests)
        .set({ state: 'declined', declineReason: body.reason, decidedAt: at, updatedAt: at })
        .where(eq(signupRequests.tenantId, id));
      return {
        action: 'request.declined',
        restaurantId: id,
        note: body.reason,
        after: () => writeToOwner(request.contactEmail, 'declined'),
      };
    });
  });

  // Restaurants

  app.get('/api/admin/restaurants', async (c) =>
    c.json(
      await read(c, 'any', async (tx) => {
        const rows = await tx
          .select({
            id: tenants.id,
            name: tenants.name,
            city: tenants.city,
            status: tenants.status,
          })
          .from(tenants)
          .where(inArray(tenants.status, ['active', 'suspended']))
          .orderBy(asc(sql`lower(${tenants.name})`), asc(tenants.id))
          .limit(LIST_MAX + 1);
        const prices = Map.groupBy(await newestPrices(tx), (p) => p.tenantId);
        return {
          restaurants: rows.slice(0, LIST_MAX).map((r) => {
            const lines = prices.get(r.id) ?? [];
            return {
              ...r,
              ...totals(lines),
              onTrial: lines.some((l) => (l.trialEndsAt?.getTime() ?? 0) > now()),
            };
          }),
          more: rows.length > LIST_MAX,
        };
      }),
    ),
  );

  app.get('/api/admin/restaurants/:id', async (c) => {
    const id = restaurantId(c);
    return c.json(
      await read(c, 'any', async (tx) => {
        const restaurant = await findRestaurant(tx, id);
        const lines = await newestPrices(tx, id);
        const switches = await tx
          .select({ dockId: tenantDocks.dockId, enabled: tenantDocks.enabled })
          .from(tenantDocks)
          .where(and(eq(tenantDocks.tenantId, id), eq(tenantDocks.approved, true)));
        const stopped = await stoppedDocks(tx);
        const [advice] = await openAdvice(tx, id);
        const ends = await plannedRemovals(tx, id);
        const setup = await newestSetup(tx, id);
        return {
          id,
          name: restaurant.name,
          city: restaurant.city,
          status: restaurant.status,
          legal: await newestLegal(tx, id),
          createdAt: restaurant.createdAt,
          lines: lines
            .filter((l) => l.kind !== 'removed')
            .map((l) => ({
              dockId: l.dockId,
              kind: l.kind,
              pricePaise: l.pricePaise,
              trialEndsAt: l.trialEndsAt,
              since: l.createdAt,
              on: switches.some((s) => s.dockId === l.dockId && s.enabled),
              lastDay: ends.get(l.dockId) ?? null,
            })),
          ...totals(lines),
          setup: {
            seen: setup?.id ?? null,
            pricePaise: setup?.pricePaise ?? 0,
            paidPaise: (await readAccount(tx, id, now())).setup.paidPaise,
          },
          setupList: (await readSetupList(tx)) ?? null,
          list: [...(await readList(tx)).values()],
          stopped,
          ordering: {
            here: await readOrderingStop(tx, id),
            everywhere: await readOrderingStop(tx, null),
          },
          messages: await readMessages(tx, id, new Date(now())),
          seen: await lastPriceChange(tx, id),
          suspendAdvice: advice ?? null,
        };
      }),
    );
  });

  /**
   * How much is unfinished in each of these features, asked of the feature itself. Null when it
   * cannot be read. A feature the server does not run has nothing to finish. Only numbers, because
   * the items themselves are the restaurant's private data.
   */
  function openWork(tenantId: string, dockIds: readonly string[]) {
    return Promise.all(
      dockIds.map(async (id) => {
        const dock = options.docks.find((d) => d.manifest.id === id);
        if (dock === undefined) return { dockId: id, open: 0 };
        try {
          const found = await dock.openItems({
            session: { tenantId },
            dataDb: databases.data,
            controlDb: databases.control,
          });
          const open = 'items' in found ? Math.max(found.total, found.items.length) : found.length;
          return { dockId: id, open };
        } catch (err) {
          logger.error('http.error', { errorCode: classifyError(err).code });
          return { dockId: id, open: null };
        }
      }),
    );
  }

  /** The restaurant's features, for someone who may remove one. */
  function removable(c: Context<StationEnv>, tenantId: string) {
    return read(c, 'any', async (tx, member) => {
      await findRestaurant(tx, tenantId);
      return {
        may: member.level === 'superadmin' || member.mayChangePrices,
        dockIds: (await newestPrices(tx, tenantId))
          .filter((l) => l.kind !== 'removed')
          .map((l) => l.dockId),
      };
    });
  }

  app.get('/api/admin/restaurants/:id/open-work', async (c) => {
    const id = restaurantId(c);
    const asked = c.req.queries('dock') ?? [];
    const { may, dockIds } = await removable(c, id);
    if (!may) throw new AppError('FORBIDDEN');
    return c.json({
      docks: await openWork(
        id,
        dockIds.filter((d) => asked.includes(d)),
      ),
    });
  });

  app.post('/api/admin/restaurants/:id/plan', async (c) => {
    const id = restaurantId(c);
    const { openSeen = {}, ...wanted } = await readJson(c, planChange);
    // Asked before the change, because no transaction may be held on one database while the other
    // is read (L-067). Something opened in between becomes read-only with the rest.
    const { may, dockIds } = await removable(c, id);
    const removed = dockIds.filter((d) => !wanted.lines.some((l) => l.dockId === d));
    if (may && removed.length > 0) {
      const found = await openWork(id, removed);
      if (found.some((f) => f.open === null)) throw new AppError('OPEN_WORK_UNREADABLE');
      // Refused unless the admin was shown at least as much as there is now.
      if (found.some((f) => (f.open ?? 0) > (openSeen[f.dockId] ?? 0))) {
        throw new AppError('OPEN_WORK');
      }
    }
    return change(c, 'any', async (tx, member) => {
      if (member.level !== 'superadmin' && !member.mayApprove && !member.mayChangePrices) {
        throw new AppError('FORBIDDEN');
      }
      const restaurant = await findRestaurant(tx, id, true);
      // A new restaurant is priced by approving its request.
      if (restaurant.status !== 'active' && restaurant.status !== 'suspended') {
        throw new AppError('NOT_FOUND');
      }
      const { details, docks } = await savePlan(tx, member, id, wanted, now());
      return {
        action: 'plan.changed',
        restaurantId: id,
        details,
        after: () => {
          live.publish(id, { kind: 'switches' });
          return tellAfterwards(id, { action: 'platform.plan_changed', details: { docks } });
        },
      };
    });
  });

  /**
   * Takes features away after a chosen day, or with `lastDay` null keeps them after all. Nothing has
   * to be finished first: the features work until then, and what is open that night can be finished.
   */
  app.post('/api/admin/restaurants/:id/removals', async (c) => {
    const id = restaurantId(c);
    const { dockIds, lastDay } = await readJson(c, removals);
    const today = dayInIndia(now());
    if (lastDay !== null && (lastDay < today || lastDay > addDays(today, REMOVAL_DAYS_MAX))) {
      throw new AppError('VALIDATION_FAILED');
    }
    return change(c, 'any', async (tx, member) => {
      if (member.level !== 'superadmin' && !member.mayChangePrices) throw new AppError('FORBIDDEN');
      const restaurant = await findRestaurant(tx, id, true);
      if (restaurant.status !== 'active' && restaurant.status !== 'suspended') {
        throw new AppError('NOT_FOUND');
      }
      await lockDues(tx, id);
      const has = (await newestPrices(tx, id))
        .filter((l) => l.kind !== 'removed')
        .map((l) => l.dockId);
      if (!dockIds.every((d) => has.includes(d))) throw new AppError('CHANGED_MEANWHILE');
      const r = tenantPlannedRemovals;
      await tx.delete(r).where(and(eq(r.tenantId, id), inArray(r.dockId, dockIds)));
      if (lastDay !== null) {
        await tx
          .insert(r)
          .values(dockIds.map((d) => ({ tenantId: id, dockId: d, lastDay, setBy: member.userId })));
      }
      assertRemovals(has, await plannedRemovals(tx, id));
      const details = { docks: dockIds, ...(lastDay !== null ? { lastDay } : {}) };
      const what = lastDay === null ? 'removal_cancelled' : 'removal_planned';
      return {
        action: `plan.${what}`,
        restaurantId: id,
        details,
        after: () => tellAfterwards(id, { action: `platform.${what}`, details }),
      };
    });
  });

  for (const [path, from, to, action] of [
    ['suspend', 'active', 'suspended', 'restaurant.suspended'],
    ['restore', 'suspended', 'active', 'restaurant.restored'],
  ] as const) {
    app.post(`/api/admin/restaurants/:id/${path}`, async (c) => {
      const id = restaurantId(c);
      const body = await readJson(c, reasonBody);
      return change(c, 'superadmin', async (tx) => {
        const restaurant = await findRestaurant(tx, id, true);
        if (restaurant.status !== from) throw new AppError('CHANGED_MEANWHILE');
        await tx
          .update(tenants)
          .set({ status: to, updatedAt: new Date(now()) })
          .where(eq(tenants.id, id));
        return {
          action,
          restaurantId: id,
          note: body.reason,
          after: () => {
            // Screens that are open now lose their sign-in at once, and diners their visit.
            live.recheck({ tenantId: id });
            live.recheckVisits(id);
            return tellAfterwards(id, { action: `platform.${to === 'active' ? 'restored' : to}` });
          },
        };
      });
    });
  }

  app.post('/api/admin/restaurants/:id/suspend-advice', async (c) => {
    const id = restaurantId(c);
    const body = await readJson(c, reasonBody);
    return change(c, 'any', async (tx) => {
      const restaurant = await findRestaurant(tx, id);
      if (restaurant.status !== 'active') throw new AppError('CHANGED_MEANWHILE');
      return { action: 'restaurant.suspend_advised', restaurantId: id, note: body.reason };
    });
  });

  app.post('/api/admin/restaurants/:id/suspend-advice/close', async (c) => {
    const id = restaurantId(c);
    return change(c, 'superadmin', async (tx) => {
      await findRestaurant(tx, id);
      return { action: 'restaurant.advice_closed', restaurantId: id };
    });
  });

  app.get('/api/admin/restaurants/:id/history', async (c) => {
    const id = restaurantId(c);
    return c.json({
      entries: await read(c, 'any', async (tx) => {
        await findRestaurant(tx, id);
        return tx
          .select({
            id: adminLog.id,
            at: adminLog.at,
            by: authUsers.name,
            action: adminLog.action,
            details: adminLog.details,
            note: adminLog.note,
          })
          .from(adminLog)
          .leftJoin(authUsers, eq(authUsers.id, adminLog.userId))
          .where(eq(adminLog.restaurantId, id))
          .orderBy(desc(adminLog.at), desc(adminLog.id))
          .limit(HISTORY);
      }),
    });
  });

  /** What the owner said yes to, and whether something waits for a yes. Nobody here can add one. */
  app.get('/api/admin/restaurants/:id/agreements', async (c) => {
    const id = restaurantId(c);
    return c.json(
      await read(c, 'any', async (tx) => {
        await findRestaurant(tx, id);
        const a = tenantAgreements;
        const rows = await tx
          .select({
            id: a.id,
            priceId: a.priceId,
            setupId: a.setupId,
            signatory: tenantDeals.signatory,
            notes: tenantDeals.notes,
            acceptedAt: a.createdAt,
            acceptedEmail: a.acceptedEmail,
            features: a.features,
            monthPaise: a.monthPaise,
            afterTrialsPaise: a.afterTrialsPaise,
            setupPaise: a.setupPaise,
            versions: {
              terms: a.termsVersion,
              privacy: a.privacyVersion,
              refunds: a.refundsVersion,
            },
          })
          .from(a)
          .leftJoin(
            tenantDeals,
            and(eq(tenantDeals.tenantId, a.tenantId), eq(tenantDeals.id, a.dealId)),
          )
          .where(eq(a.tenantId, id))
          .orderBy(desc(a.createdAt), desc(a.id));
        const [asked] = await tx
          .select({
            at: signupRequests.agreedAt,
            email: signupRequests.contactEmail,
            terms: signupRequests.termsVersion,
            privacy: signupRequests.privacyVersion,
          })
          .from(signupRequests)
          .where(eq(signupRequests.tenantId, id));
        const newest = await newestPrices(tx, id);
        const [last] = [...newest].sort((x, y) => y.createdAt.getTime() - x.createdAt.getTime());
        const offered = newest.some((l) => l.kind !== 'removed');
        const setup = await newestSetup(tx, id);
        const newPrice = (await lastPriceChange(tx, id)) !== rows[0]?.priceId;
        const newSetup = (setup?.id ?? null) !== (rows[0]?.setupId ?? null);
        const since = [
          ...(newPrice && last !== undefined ? [last.createdAt] : []),
          ...(newSetup && setup !== null ? [setup.since] : []),
        ].sort((x, y) => y.getTime() - x.getTime())[0];
        return {
          /** New texts that the owner has not agreed to. */
          texts: rows[0] && offered ? await newTexts(tx, rows[0].versions) : [],
          waiting:
            offered && since !== undefined
              ? {
                  since,
                  monthPaise: totals(newest).nowPaise,
                  setupPaise: newSetup ? (setup?.pricePaise ?? 0) : null,
                }
              : null,
          entries: rows,
          signup: asked?.at ? asked : null,
        };
      }),
    );
  });

  // Payments recorded by hand

  app.get('/api/admin/restaurants/:id/billing', async (c) => {
    const id = restaurantId(c);
    return c.json(
      await read(c, 'any', async (tx) => {
        await findRestaurant(tx, id);
        const entries = await tx
          .select({
            id: tenantPayments.id,
            amountPaise: tenantPayments.amountPaise,
            paidOn: tenantPayments.paidOn,
            reference: tenantPayments.reference,
            setupPaise: tenantPayments.setupPaise,
            from: tenantPayments.periodFrom,
            to: tenantPayments.periodTo,
            corrects: tenantPayments.corrects,
            note: tenantPayments.note,
            by: authUsers.name,
            at: tenantPayments.createdAt,
          })
          .from(tenantPayments)
          .leftJoin(authUsers, eq(authUsers.id, tenantPayments.recordedBy))
          .where(eq(tenantPayments.tenantId, id))
          .orderBy(desc(tenantPayments.paidOn), desc(tenantPayments.createdAt));
        const replaced = new Set(entries.map((e) => e.corrects));
        const { paidUntil, due, monthPaise, offeredPaise, setup } = await readAccount(
          tx,
          id,
          now(),
        );
        const [count] = await tx.select().from(tenantDues).where(eq(tenantDues.tenantId, id));
        const [start] = await tx
          .select({ at: tenantSetupStarts.startedAt })
          .from(tenantSetupStarts)
          .where(eq(tenantSetupStarts.tenantId, id));
        return {
          paidUntil,
          due,
          // Told by the job, so a restaurant whose payment fell due a moment ago has none yet.
          countdown:
            due === null || count === undefined
              ? null
              : {
                  toldOn: count.noticeOn,
                  readOnlyFrom: count.readOnlyFrom,
                  extraUntil: count.extraUntil,
                },
          /** What the owner agreed to pay. */
          monthPaise,
          /** The newest price, while it waits for the owner's yes. */
          offeredPaise,
          setup: { ...setup, startedAt: start?.at ?? null },
          payments: entries.map((e) => ({ ...e, replaced: replaced.has(e.id) })),
        };
      }),
    );
  });

  app.post('/api/admin/restaurants/:id/payments', async (c) => {
    const id = restaurantId(c);
    const wanted = await readJson(c, payment);
    const today = dayInIndia(now());
    const last = addMonths(today, PAID_AHEAD_MONTHS);
    // A slip in the year would make "paid until" wrong for good, or no date at all.
    const outside = [wanted.paidOn, wanted.from, wanted.to].some(
      (d) => d !== null && (d < FIRST_PAYMENT_DAY || d > last),
    );
    if (outside || wanted.paidOn > today) throw new AppError('VALIDATION_FAILED');
    const same = (e: typeof tenantPayments.$inferSelect) =>
      e.amountPaise === wanted.amountPaise &&
      e.setupPaise === wanted.setupPaise &&
      e.paidOn === wanted.paidOn &&
      e.reference === wanted.reference &&
      e.periodFrom === wanted.from &&
      e.periodTo === wanted.to &&
      (e.note ?? null) === (wanted.note ?? null) &&
      e.corrects === (wanted.corrects ?? null);
    return change(
      c,
      'payments',
      async (tx, member, changeId) => {
        // Locked, so that the same payment sent from two screens is looked for one at a time.
        const restaurant = await findRestaurant(tx, id, true);
        if (restaurant.status !== 'active' && restaurant.status !== 'suspended') {
          throw new AppError('NOT_FOUND');
        }
        await lockDues(tx, id);
        const entries = await tx
          .select()
          .from(tenantPayments)
          .where(eq(tenantPayments.tenantId, id));
        const replaced = new Set(entries.map((e) => e.corrects));
        const counting = (e: (typeof entries)[number]) => e.amountPaise > 0 && !replaced.has(e.id);
        if (wanted.corrects === undefined) {
          const found = entries.find((e) => counting(e) && e.reference === wanted.reference);
          if (found !== undefined) {
            if (same(found)) return undefined;
            throw new AppError('REFERENCE_USED');
          }
        } else {
          const wrong = entries.find((e) => e.id === wanted.corrects);
          if (wrong === undefined) throw new AppError('NOT_FOUND');
          // The money came through the payment service. Only a refund takes it back.
          if (wrong.recordedBy === null) throw new AppError('VALIDATION_FAILED');
          const newer = entries.find((e) => e.corrects === wanted.corrects);
          if (newer !== undefined) {
            if (same(newer)) return undefined;
            throw new AppError('CHANGED_MEANWHILE');
          }
          const taken = entries.some(
            (e) => counting(e) && e.id !== wanted.corrects && e.reference === wanted.reference,
          );
          if (taken && wanted.amountPaise > 0) throw new AppError('REFERENCE_USED');
        }
        const { setup } = await readAccount(tx, id, now());
        const freed = entries.find((e) => e.id === wanted.corrects);
        const open =
          setup.paise - setup.paidPaise + (freed && counting(freed) ? freed.setupPaise : 0);
        // Only what the owner agreed to, and once.
        if (wanted.setupPaise > open) throw new AppError('VALIDATION_FAILED');
        const { from, to, note, corrects, ...rest } = wanted;
        await tx.insert(tenantPayments).values({
          ...rest,
          tenantId: id,
          id: changeId,
          periodFrom: from,
          periodTo: to,
          corrects: corrects ?? null,
          note: note ?? null,
          recordedBy: member.userId,
        });
        await startAgain(tx, id);
        return {
          action: corrects === undefined ? 'payment.recorded' : 'payment.corrected',
          restaurantId: id,
          details: {
            paise: wanted.amountPaise,
            paidOn: wanted.paidOn,
            ...(from !== null ? { from, to } : {}),
            ...(wanted.setupPaise > 0 ? { setupPaise: wanted.setupPaise } : {}),
          },
          ...(note !== undefined ? { note } : {}),
          after: () => live.publish(id, { kind: 'switches' }),
        };
      },
      async (tx, changeId) => {
        const [existing] = await tx
          .select()
          .from(tenantPayments)
          .where(and(eq(tenantPayments.tenantId, id), eq(tenantPayments.id, changeId)));
        if (existing === undefined || !same(existing)) throw new AppError('CONFLICT');
      },
    );
  });

  /** Our team begins the setup that was paid for. From then on its cost is not simply given back. */
  app.post('/api/admin/restaurants/:id/setup-start', async (c) => {
    const id = restaurantId(c);
    return change(c, 'payments', async (tx, member) => {
      const restaurant = await findRestaurant(tx, id, true);
      if (restaurant.status !== 'active') throw new AppError('NOT_FOUND');
      await lockDues(tx, id);
      const { setup } = await readAccount(tx, id, now());
      if (setup.paise === 0 || setup.paidPaise < setup.paise) {
        throw new AppError('CHANGED_MEANWHILE');
      }
      // By hand, because this role may not fill the other column (F-004).
      const made = await tx.execute(sql`
        INSERT INTO tenant_setup_starts (tenant_id, started_by) VALUES (${id}, ${member.userId})
        ON CONFLICT DO NOTHING RETURNING tenant_id`);
      if (made.rows.length === 0) throw new AppError('CHANGED_MEANWHILE');
      const [asked] = await tx
        .select({ email: signupRequests.contactEmail })
        .from(signupRequests)
        .where(eq(signupRequests.tenantId, id));
      return {
        action: 'restaurant.setup_started',
        restaurantId: id,
        after: async () => {
          if (asked !== undefined) await writeToOwner(asked.email, 'setup');
        },
      };
    });
  });

  /** More time to pay, for the whole restaurant. It ends read-only at once if that had begun. */
  app.post('/api/admin/restaurants/:id/more-days', async (c) => {
    const id = restaurantId(c);
    const body = await readJson(c, z.strictObject({ until: z.iso.date(), reason }));
    const today = dayInIndia(now());
    if (body.until < today || body.until > addDays(today, MORE_DAYS_MAX)) {
      throw new AppError('VALIDATION_FAILED');
    }
    return change(c, 'superadmin', async (tx) => {
      await findRestaurant(tx, id, true);
      await lockDues(tx, id);
      const mine = eq(tenantDues.tenantId, id);
      const [had] = await tx.select().from(tenantDues).where(mine);
      // Paid meanwhile, or not looked at yet.
      if (had === undefined) throw new AppError('CHANGED_MEANWHILE');
      // Never fewer days than the restaurant was promised before.
      if (had.extraUntil !== null && had.extraUntil > body.until) {
        throw new AppError('VALIDATION_FAILED');
      }
      await tx
        .update(tenantDues)
        .set({ extraUntil: body.until, updatedAt: new Date(now()) })
        .where(mine);
      return {
        action: 'restaurant.more_days',
        restaurantId: id,
        details: { until: body.until },
        note: body.reason,
        after: () => {
          live.publish(id, { kind: 'switches' });
          return tellAfterwards(id, {
            action: 'platform.more_days',
            details: { until: body.until },
          });
        },
      };
    });
  });

  // Private data: everything a restaurant records itself, which is all of flicker_data.

  app.post('/api/admin/restaurants/:id/visits', async (c) => {
    const id = restaurantId(c);
    const body = await readJson(c, reasonBody);
    await read(c, 'any', (tx) => findRestaurant(tx, id));
    // Before the visit opens, so the restaurant always knows. A visit that then fails to open
    // leaves an entry too many, never one too few.
    await tellRestaurant(id, { action: 'platform.data_viewed' });
    return change(c, 'any', async (tx) => {
      await findRestaurant(tx, id);
      return { action: 'restaurant.viewed', restaurantId: id, note: body.reason };
    });
  });

  app.get('/api/admin/restaurants/:id/private/:visitId', async (c) => {
    const id = restaurantId(c);
    const visitId = recordId.parse(c.req.param('visitId'));
    const openedAt = await read(c, 'any', async (tx, member) => {
      await findRestaurant(tx, id);
      const [visit] = await tx
        .select({ at: adminLog.at })
        .from(adminLog)
        .where(
          and(
            eq(adminLog.id, visitId),
            eq(adminLog.userId, member.userId),
            eq(adminLog.restaurantId, id),
            eq(adminLog.action, 'restaurant.viewed'),
            gt(adminLog.at, new Date(now() - VISIT_MINUTES * 60_000)),
          ),
        );
      return visit?.at;
    });
    if (openedAt === undefined) throw new AppError('FORBIDDEN');

    // A snapshot is read-only: the database itself refuses a change.
    const found = await databases.data.withTenant(
      { tenantId: id },
      async (tx) => {
        const { outlets, devices, staff, staffSessions, activityLog } = data;
        const seen = await tx
          .select({ deviceId: staffSessions.deviceId, at: max(staffSessions.lastSeenAt) })
          .from(staffSessions)
          .where(eq(staffSessions.tenantId, id))
          .groupBy(staffSessions.deviceId);
        const lastSeen = new Map(seen.map((s) => [s.deviceId, s.at]));
        return {
          outlets: await tx
            .select({ id: outlets.id, name: outlets.name })
            .from(outlets)
            .where(eq(outlets.tenantId, id))
            .orderBy(asc(outlets.name)),
          devices: (
            await tx
              .select({ id: devices.id, name: devices.name, createdAt: devices.createdAt })
              .from(devices)
              .where(and(eq(devices.tenantId, id), isNull(devices.revokedAt)))
              .orderBy(asc(devices.name))
          ).map((d) => ({ ...d, lastSeenAt: lastSeen.get(d.id) ?? null })),
          staff: await tx
            .select({ id: staff.id, name: staff.name, role: staff.role, active: staff.active })
            .from(staff)
            .where(eq(staff.tenantId, id))
            .orderBy(desc(staff.active), asc(staff.name)),
          activity: await tx
            .select({
              id: activityLog.id,
              at: activityLog.at,
              kind: activityLog.actorKind,
              name: staff.name,
              action: activityLog.action,
              amountPaise: activityLog.amountPaise,
            })
            .from(activityLog)
            .leftJoin(
              staff,
              and(eq(staff.tenantId, activityLog.tenantId), eq(staff.id, activityLog.staffId)),
            )
            .where(eq(activityLog.tenantId, id))
            .orderBy(desc(activityLog.at), desc(activityLog.id))
            .limit(50),
        };
      },
      { snapshot: true },
    );
    return c.json({ ...found, until: new Date(openedAt.getTime() + VISIT_MINUTES * 60_000) });
  });

  // Default prices, releases and emergency stops

  app.get('/api/admin/prices', async (c) =>
    c.json(
      await read(c, 'any', async (tx) => ({
        list: [...(await readList(tx)).values()],
        setup: (await readSetupList(tx)) ?? null,
        stopped: await stoppedDocks(tx),
      })),
    ),
  );

  // Before the route below, which would take the word for a feature.
  app.post('/api/admin/prices/setup', async (c) => {
    const body = await readJson(
      c,
      z
        .strictObject({ pricePaise: paise, floorPaise: paise })
        .refine((p) => p.floorPaise <= p.pricePaise),
    );
    return change(c, 'superadmin', async (tx) => {
      const was = await readSetupList(tx);
      const updatedAt = new Date(now());
      await tx
        .insert(setupList)
        .values({ ...body, updatedAt })
        .onConflictDoUpdate({ target: setupList.one, set: { ...body, updatedAt } });
      return {
        action: 'price.setup_changed',
        details: { ...body, ...(was !== undefined ? { was } : {}) },
      };
    });
  });

  app.post('/api/admin/prices/:dockId', async (c) => {
    const dock = dockId.parse(c.req.param('dockId'));
    const body = await readJson(
      c,
      z
        .strictObject({
          // 0 would pass for a price that nobody gave.
          pricePaise: paise.min(1).nullable(),
          floorPaise: paise.nullable(),
          release: z.enum(['soon', 'beta', 'live']),
        })
        .refine((p) =>
          p.pricePaise === null || p.floorPaise === null
            ? p.pricePaise === p.floorPaise
            : p.floorPaise <= p.pricePaise,
        ),
    );
    return change(c, 'superadmin', async (tx) => {
      const was = (await readList(tx)).get(dock);
      const updatedAt = new Date(now());
      await tx
        .insert(priceList)
        .values({ dockId: dock, ...body, updatedAt })
        .onConflictDoUpdate({ target: priceList.dockId, set: { ...body, updatedAt } });
      return {
        action: 'price.default_changed',
        details: {
          dock,
          ...body,
          ...(was !== undefined
            ? {
                was: {
                  pricePaise: was.pricePaise,
                  floorPaise: was.floorPaise,
                  release: was.release,
                },
              }
            : {}),
        },
      };
    });
  });

  for (const [path, stopped] of [
    ['stop', true],
    ['start', false],
  ] as const) {
    app.post(`/api/admin/features/:dockId/${path}`, async (c) => {
      const dock = dockId.parse(c.req.param('dockId'));
      const body = await readJson(c, reasonBody);
      return change(c, 'superadmin', async (tx) => {
        const updatedAt = new Date(now());
        await tx
          .insert(dockControls)
          .values({ dockId: dock, emergencyStopped: stopped, updatedAt })
          .onConflictDoUpdate({
            target: dockControls.dockId,
            set: { emergencyStopped: stopped, updatedAt },
          });
        return {
          action: stopped ? 'feature.stopped' : 'feature.started',
          details: { dock },
          note: body.reason,
          after: () => live.publishAll({ kind: 'switches' }),
        };
      });
    });
  }

  // Team

  app.get('/api/admin/team', async (c) =>
    c.json({
      members: await read(c, 'superadmin', async (tx) => {
        const rows = await tx
          .select({
            userId: adminMembers.userId,
            name: authUsers.name,
            email: authUsers.email,
            twoStep: authUsers.twoFactorEnabled,
            level: adminMembers.level,
            active: adminMembers.active,
            mayApprove: adminMembers.mayApprove,
            mayChangePrices: adminMembers.mayChangePrices,
            mayRecordPayments: adminMembers.mayRecordPayments,
            trialDaysMax: adminMembers.trialDaysMax,
            seen: adminMembers.updatedAt,
          })
          .from(adminMembers)
          .innerJoin(authUsers, eq(authUsers.id, adminMembers.userId))
          .orderBy(desc(adminMembers.active), asc(authUsers.name));
        const assigned = Map.groupBy(await tx.select().from(adminAssignments), (a) => a.userId);
        return rows.map((r) => ({
          ...r,
          tenantIds: (assigned.get(r.userId) ?? []).map((a) => a.tenantId),
        }));
      }),
    }),
  );

  async function assign(tx: Tx, userId: string, tenantIds: readonly string[]): Promise<void> {
    if (tenantIds.length === 0) return;
    await tx
      .insert(adminAssignments)
      .values([...new Set(tenantIds)].map((tenantId) => ({ tenantId, userId })))
      .onConflictDoNothing();
  }

  app.post('/api/admin/team', async (c) => {
    const { id, name, email, tenantIds, ...rights } = await readJson(
      c,
      z.strictObject({
        id: recordId,
        name: z.string().trim().min(1).max(60).refine(storable, NOT_STORABLE),
        email: z.string().trim().normalize('NFC').toLowerCase().max(320).pipe(z.email()),
        tenantIds: someRestaurants,
        ...limits,
      }),
    );
    return change(c, 'superadmin', async (tx) => {
      // An address that is in use, by an owner too, is refused as a conflict.
      // Verified, because only a code sent to the address signs in (see superadmin.ts).
      await tx.execute(
        // By hand, because Drizzle names every column and this role may fill only these.
        sql`INSERT INTO auth_users (id, email, email_verified, name, account_kind)
            VALUES (${id}, ${email}, true, ${name}, 'admin')`,
      );
      await tx.insert(adminMembers).values({ userId: id, ...rights });
      await assign(tx, id, tenantIds);
      return {
        action: 'team.added',
        details: { member: id, ...rights, restaurants: tenantIds.length },
      };
    });
  });

  app.post('/api/admin/team/:userId', async (c) => {
    const userId = recordId.parse(c.req.param('userId'));
    const { seen, assigned, unassigned, ...rights } = await readJson(
      c,
      z.strictObject({
        active: z.boolean(),
        ...limits,
        /** Only what changes: the person may have taken on a restaurant in the meantime. */
        assigned: someRestaurants,
        unassigned: someRestaurants,
        /** As the list gave it, so nobody undoes a change they have not seen. */
        seen: z.iso.datetime(),
      }),
    );
    return change(c, 'superadmin', async (tx) => {
      const [was] = await tx.select().from(adminMembers).where(eq(adminMembers.userId, userId));
      if (was === undefined) throw new AppError('NOT_FOUND');
      if (was.updatedAt.getTime() !== Date.parse(seen)) throw new AppError('CHANGED_MEANWHILE');
      const stays = rights.active && rights.level === 'superadmin';
      if (was.level === 'superadmin' && was.active && !stays) {
        const others = await tx
          .select({ id: adminMembers.userId })
          .from(adminMembers)
          .innerJoin(authUsers, eq(authUsers.id, adminMembers.userId))
          .where(
            and(
              eq(adminMembers.level, 'superadmin'),
              eq(adminMembers.active, true),
              eq(authUsers.twoFactorEnabled, true),
              sql`${adminMembers.userId} <> ${userId}`,
            ),
          );
        if (others.length === 0) throw new AppError('LAST_SUPERADMIN');
      }
      await tx
        .update(adminMembers)
        .set({ ...rights, updatedAt: new Date(now()) })
        .where(eq(adminMembers.userId, userId));
      if (unassigned.length > 0) {
        await tx
          .delete(adminAssignments)
          .where(
            and(
              eq(adminAssignments.userId, userId),
              inArray(adminAssignments.tenantId, unassigned),
            ),
          );
      }
      await assign(tx, userId, assigned);
      return {
        action: 'team.changed',
        details: {
          member: userId,
          ...rights,
          restaurantsAdded: assigned.length,
          restaurantsRemoved: unassigned.length,
        },
      };
    });
  });
}
