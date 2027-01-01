import {
  asRead,
  defineDock,
  pageInput,
  toPage,
  type DockRouteDeps,
  type PageInput,
} from '@flicker/dock-sdk';
import { businessDate } from '@flicker/money';
import { paymentsCalls, recordId } from '@flicker/schemas';
import { AppError, readJson, type StationEnv } from '@flicker/station';
import { recordActivity } from '@flicker/station/activity';
import { tellScreens } from '@flicker/station/live';
import { codesForPlaces } from '@flicker/station/public';
import {
  can,
  getPrincipal,
  requirePermission,
  useApproval,
  type Principal,
} from '@flicker/station/staff';
import { and, desc, eq, sql } from 'drizzle-orm';
import type { Context, Hono } from 'hono';
import * as t from '../db/schema';
import { mealPlansManifest } from '../manifest';
import { addDays, LATELY_DAYS, SOON_DAYS, SOON_MEALS, TIMES, type Time } from '../rules';
import {
  addGuest,
  endPlan,
  giveMeal,
  noteReminder,
  pausePlan,
  resumePlan,
  sellPlan,
  setPlan,
  takeMealBack,
  type Saved,
} from './changes';
import {
  backInput,
  endInput,
  findInput,
  guestInput,
  mealInput,
  planInput,
  saleInput,
  stepInput,
} from './input';
import { registerMealPlansPublicRoutes } from './public';
import {
  findGuest,
  findPasses,
  idIn,
  listPlans,
  refuse,
  Refused,
  viewGuests,
  type Act,
  type GuestView,
  type Pass,
  type Place,
} from './store';

export type { GuestView, Pass } from './store';

/** Turning the dock off names this many plans and counts the rest. */
const OPEN_LISTED = 50;
/** More than this nobody reminds in a day. */
const SOON_LISTED = 200;
const CORRECT = 'meals.correct' as const;

type Ctx = Context<StationEnv>;

function idParam(c: Ctx): string {
  const parsed = recordId.safeParse(c.req.param('id'));
  if (!parsed.success) throw new AppError('INVALID_RECORD_ID');
  return parsed.data.toLowerCase();
}
function pageOf(c: Ctx): PageInput {
  const parsed = pageInput.safeParse(c.req.query());
  if (!parsed.success) throw new AppError('VALIDATION_FAILED');
  return parsed.data;
}
function principalOf(c: Ctx): Principal {
  const principal = getPrincipal(c);
  if (principal === undefined) throw new AppError('UNAUTHORIZED');
  return principal;
}

/** Lets through who may correct alone, else spends a manager's PIN given for this one record. */
const approveBy =
  (place: Place, principal: Principal): Act['approve'] =>
  async (approvalId, about, amountPaise) => {
    if (can(principal.role, CORRECT)) return undefined;
    if (approvalId === null || principal.kind !== 'staff') refuse('needs_approval');
    const wanted = {
      approvalId,
      action: CORRECT,
      recordId: about,
      ...(amountPaise === undefined ? {} : { amountPaise }),
    };
    try {
      return (await useApproval(place.tx, principal, wanted, place.at)).approvedBy;
    } catch (err) {
      if (err instanceof AppError && err.code === 'APPROVAL_REQUIRED') refuse('needs_approval');
      throw err;
    }
  };

function registerRoutes(app: Hono<StationEnv>, deps: DockRouteDeps, now: () => Date): void {
  /** Cashiers, managers and owners: whoever keeps customer records. */
  const mayServe = requirePermission('customers.use');
  const mayManage = requirePermission('docks.manage');

  const actOf = (c: Ctx, place: Place, principal: Principal): Act => ({
    ...place,
    staffId: principal.kind === 'staff' ? principal.staffId : null,
    deviceId: principal.kind === 'staff' ? principal.device.id : null,
    payments: deps.callDock(c, 'payments', paymentsCalls, place.tx),
    log: (activity, approvedBy) =>
      recordActivity(place.tx, principal, {
        ...activity,
        ...(approvedBy !== undefined ? { approvedBy } : {}),
      }),
    approve: approveBy(place, principal),
  });
  const read = async <T extends object>(
    c: Ctx,
    work: (place: Place) => Promise<T | undefined>,
  ): Promise<Response> => {
    const session = deps.getSession(c);
    const at = now();
    const found = await deps.dataDb.withTenant(session, (tx) => work({ tx, session, at }));
    if (found === undefined) throw new AppError('NOT_FOUND');
    return c.json(found);
  };
  /** One transaction: saved whole or not at all. A refusal is an answer. */
  async function change(
    c: Ctx,
    record: string,
    work: (act: Act) => Promise<object>,
  ): Promise<Response> {
    const session = deps.getSession(c);
    const principal = principalOf(c);
    const at = now();
    try {
      const body = await deps.dataDb.withTenant(session, (tx) =>
        work(actOf(c, { tx, session, at }, principal)),
      );
      tellScreens(session, mealPlansManifest, record);
      return c.json(body);
    } catch (err) {
      if (err instanceof Refused) return c.json({ refusal: err.refusal }, 409);
      throw err;
    }
  }
  const guestOf = async (place: Place, id: string): Promise<GuestView | undefined> => {
    const guest = await findGuest(place, { id });
    return guest === undefined ? undefined : (await viewGuests(place, [guest]))[0];
  };
  const withGuest = (work: (act: Act) => Promise<Saved>) => async (act: Act) => {
    const { guestId } = await work(act);
    return { guest: await guestOf(act, guestId) };
  };

  // What is on offer

  app.get('/plans', mayServe, (c) => read(c, async (place) => ({ plans: await listPlans(place) })));
  app.post('/plans', mayManage, async (c) => {
    const input = await readJson(c, planInput);
    return change(c, input.id, async (act) => {
      await setPlan(act, input);
      return { plans: await listPlans(act) };
    });
  });

  // Guests and their plans

  app.get('/guests', mayServe, (c) => {
    const { after, limit } = pageOf(c);
    return read(c, async (place) => {
      const g = t.guests;
      const { tenantId } = place.session;
      const mine = eq(g.tenantId, tenantId);
      const found = await place.tx
        .select()
        .from(g)
        .where(
          and(
            mine,
            after === undefined
              ? undefined
              : sql`(${g.createdAt}, ${g.id}) < (SELECT p.created_at, p.id
                  FROM dk_meal_plans_guests p WHERE p.tenant_id = ${tenantId} AND p.id = ${after})`,
          ),
        )
        .orderBy(desc(g.createdAt), desc(g.id))
        .limit(limit + 1);
      const { rows, next } = toPage(found, limit);
      const total = await place.tx.$count(g, mine);
      return { guests: await viewGuests(place, rows), total, next };
    });
  });
  app.post('/guests', mayServe, async (c) => {
    const { id, customerId } = await readJson(c, guestInput);
    return change(c, id, async (act) => {
      const guest = await addGuest(act, id, customerId);
      return { guest: (await viewGuests(act, [guest]))[0] };
    });
  });
  /** By the code that staff scanned, or by a customer they searched for. */
  app.post(
    '/guests/find',
    asRead(mayServe, async (c) => {
      const wanted = await readJson(c, findInput);
      return read(c, async (place) => {
        const guest = await findGuest(place, wanted);
        const [view] = guest === undefined ? [] : await viewGuests(place, [guest]);
        return { guest: view === undefined || view.deleted ? null : view };
      });
    }),
  );
  app.get('/guests/:id', mayServe, (c) => {
    const id = idParam(c);
    return read(c, async (place) => {
      const guest = await guestOf(place, id);
      if (guest === undefined) return undefined;
      const today = businessDate(place.at);
      const { rows } = await place.tx.execute<{ time: Time }>(sql`
        SELECT DISTINCT m.time FROM dk_meal_plans_meals m
         WHERE m.tenant_id = ${place.session.tenantId} AND m.guest_id = ${id} AND m.day = ${today}
           AND NOT EXISTS (SELECT 1 FROM dk_meal_plans_taken_back b
             WHERE b.tenant_id = m.tenant_id AND b.id = m.id)`);
      return { guest, today, hadToday: rows.map((one) => one.time) };
    });
  });
  /** The two codes in the address of the guest's page: the restaurant's own, and the guest's. */
  app.post('/guests/:id/link', mayServe, async (c) => {
    const id = idParam(c);
    return read(c, async (place) => {
      const guest = await findGuest(place, { id });
      if (guest === undefined) return undefined;
      const { tenantId } = place.session;
      const [found] = await codesForPlaces(place.tx, place.session, [tenantId]);
      if (found === undefined) throw new AppError('CONFLICT');
      return { place: found.code, guest: guest.code };
    });
  });
  app.get('/guests/:id/meals', mayServe, (c) => {
    const id = idParam(c);
    const { after, limit } = pageOf(c);
    return read(c, async (place) => {
      const { tx, session } = place;
      const [m, b, p, s] = [t.meals, t.takenBack, t.passes, sql.raw('staff')];
      const mine = and(eq(m.tenantId, session.tenantId), eq(m.guestId, id));
      const found = await tx
        .select({
          ...{ id: m.id, day: m.day, time: m.time, usedAt: m.usedAt, plan: p.name },
          back: b.reason,
          by: sql<
            string | null
          >`(SELECT x.name FROM ${s} x WHERE x.tenant_id = ${m.tenantId} AND x.id = ${m.staffId})`,
        })
        .from(m)
        .innerJoin(p, and(eq(p.tenantId, m.tenantId), eq(p.id, m.passId)))
        .leftJoin(b, and(eq(b.tenantId, m.tenantId), eq(b.id, m.id)))
        .where(
          and(
            mine,
            after === undefined
              ? undefined
              : sql`(${m.createdAt}, ${m.id}) < (SELECT q.created_at, q.id FROM dk_meal_plans_meals q
                  WHERE q.tenant_id = ${session.tenantId} AND q.id = ${after})`,
          ),
        )
        .orderBy(desc(m.createdAt), desc(m.id))
        .limit(limit + 1);
      const { rows, next } = toPage(found, limit);
      return {
        meals: rows.map((one) => ({ ...one, usedAt: one.usedAt.toISOString() })),
        ...{ total: await tx.$count(m, mine), next },
      };
    });
  });

  // Who to remind, and how many ate

  app.get('/soon', mayServe, (c) =>
    read(c, async (place) => {
      const today = businessDate(place.at);
      const [from, to] = [addDays(today, -LATELY_DAYS), addDays(today, SOON_DAYS)];
      // Ending, or ended a few days ago: by its last day, or by its meals.
      const ending = sql`c."endedAt" IS NULL AND NOT c.paused AND c."firstDay" <= ${today}
        AND c."lastDay" >= ${from} AND (c."lastDay" <= ${to} OR c."left" <= ${SOON_MEALS})`;
      const found = await findPasses(place, sql`true`, { having: ending, limit: SOON_LISTED + 1 });
      const guests = new Map<string, GuestView>();
      if (found.length > 0) {
        const g = t.guests;
        const rows = await place.tx
          .select()
          .from(g)
          .where(
            and(
              eq(g.tenantId, place.session.tenantId),
              idIn(sql`${g.id}`, [...new Set(found.map((one) => one.guestId))]),
            ),
          );
        for (const one of await viewGuests(place, rows)) guests.set(one.guestId, one);
      }
      const isEnding = (one: Pass) => found.some((other) => other.id === one.id);
      const seen = new Set<string>();
      const soon = found.slice(0, SOON_LISTED).flatMap((pass) => {
        const guest = guests.get(pass.guestId);
        // Who has another plan to go on with needs no reminder, and nobody needs two.
        if (guest === undefined || guest.deleted || seen.has(pass.guestId)) return [];
        const open = guest.passes.filter((one) =>
          ['running', 'paused', 'waiting'].includes(one.state),
        );
        if (open.some((one) => !isEnding(one))) return [];
        // The one that lasts longest says how urgent it is.
        const last = open.at(-1) ?? pass;
        seen.add(pass.guestId);
        const { guestId, customerId, name, hasPhone, agreed } = guest;
        return [{ guestId, customerId, name, hasPhone, agreed, pass: last }];
      });
      return { soon, more: found.length > SOON_LISTED };
    }),
  );
  app.get('/today', mayServe, (c) =>
    read(c, async (place) => {
      const { rows } = await place.tx.execute<{ time: Time; count: number }>(sql`
        SELECT m.time, count(*)::int AS count FROM dk_meal_plans_meals m
         WHERE m.tenant_id = ${place.session.tenantId} AND m.day = ${businessDate(place.at)}
           AND NOT EXISTS (SELECT 1 FROM dk_meal_plans_taken_back b
             WHERE b.tenant_id = m.tenant_id AND b.id = m.id)
         GROUP BY m.time`);
      return {
        today: TIMES.map((time) => ({
          time,
          count: rows.find((one) => one.time === time)?.count ?? 0,
        })),
      };
    }),
  );

  // Sold, used, paused, ended

  app.post('/passes', mayServe, async (c) => {
    const input = await readJson(c, saleInput);
    return change(
      c,
      input.guestId,
      withGuest((act) => sellPlan(act, input)),
    );
  });
  app.post('/meals', mayServe, async (c) => {
    const input = await readJson(c, mealInput);
    return change(
      c,
      input.guestId,
      withGuest((act) => giveMeal(act, input)),
    );
  });
  app.post('/meals/:id/take-back', mayServe, async (c) => {
    const id = idParam(c);
    const { reason, approvalId } = await readJson(c, backInput);
    return change(
      c,
      id,
      withGuest((act) => takeMealBack(act, id, reason, approvalId)),
    );
  });
  app.post('/passes/:id/pause', mayServe, async (c) => {
    const passId = idParam(c);
    const { id } = await readJson(c, stepInput);
    return change(
      c,
      passId,
      withGuest((act) => pausePlan(act, passId, id)),
    );
  });
  app.post('/passes/:id/resume', mayServe, async (c) => {
    const passId = idParam(c);
    await readJson(c, stepInput);
    return change(
      c,
      passId,
      withGuest((act) => resumePlan(act, passId)),
    );
  });
  app.post('/passes/:id/end', mayServe, async (c) => {
    const passId = idParam(c);
    const input = await readJson(c, endInput);
    return change(
      c,
      passId,
      withGuest((act) => endPlan(act, passId, input)),
    );
  });
  app.post('/passes/:id/reminded', mayServe, async (c) => {
    const passId = idParam(c);
    const { id } = await readJson(c, stepInput);
    return change(
      c,
      passId,
      withGuest((act) => noteReminder(act, passId, id)),
    );
  });
}

/** Tests give their own clock. */
export function createMealPlansDock({
  now = () => new Date(),
}: { readonly now?: () => Date } = {}) {
  return defineDock({
    manifest: mealPlansManifest,
    registerRoutes: (app, deps) => registerRoutes(app, deps, now),
    registerPublicRoutes: (app, deps) => registerMealPlansPublicRoutes(app, deps, now),
    // The guest paid already, so their meals go on. Only nothing new is sold.
    whenReadOnly: {
      finishes: [
        'POST /meals',
        'POST /meals/:id/take-back',
        'POST /passes/:id/pause',
        'POST /passes/:id/resume',
        'POST /passes/:id/end',
      ],
      publicPages: ['GET /guests/:guest'],
    },
    openAtEveryOutlet: true,
    /** Meals that are paid and not eaten. */
    async openItems({ dataDb, session }) {
      const at = now();
      const today = businessDate(at);
      const open = await dataDb.withTenant(session, (tx) =>
        findPasses({ tx, session, at }, sql`e.id IS NULL`, {
          having: sql`c."left" > 0 AND (c.paused OR c."lastDay" >= ${today})`,
        }),
      );
      return {
        items: open.slice(0, OPEN_LISTED).map((one) => ({
          ...{ kind: 'meal_plan', id: one.id },
          label: `${one.name}, ${one.left} of ${one.meals} meals left`,
        })),
        total: open.length,
      };
    },
  });
}

export const mealPlansDock = createMealPlansDock();
