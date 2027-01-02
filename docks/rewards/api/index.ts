import {
  asRead,
  defineDock,
  pageInput,
  toPage,
  type DockRouteDeps,
  type PageInput,
} from '@flicker/dock-sdk';
import { billingCalls, ordersCalls, paymentsCalls } from '@flicker/schemas';
import { AppError, readJson, type StationEnv } from '@flicker/station';
import { recordActivity } from '@flicker/station/activity';
import { tellScreens } from '@flicker/station/live';
import { codesForPlaces } from '@flicker/station/public';
import {
  can,
  getPrincipal,
  requirePermission,
  useApproval,
  type ApprovalAction,
  type Principal,
} from '@flicker/station/staff';
import { and, desc, eq, sql } from 'drizzle-orm';
import type { Context, Hono } from 'hono';
import type { Tx } from '@flicker/db';
import * as t from '../db/schema';
import { rewardsManifest } from '../manifest';
import { rewardsOffer } from './calls';
import {
  CREDIT_ACTION,
  creditOnBill,
  holders,
  listCredit,
  payOutCredit,
  sellCredit,
  undoCredit,
  spendCredit,
} from './credit';
import {
  choicesInput,
  endVisitInput,
  findInput,
  id as idText,
  offerInput,
  payOutInput,
  pickInput,
  pointRulesInput,
  sellInput,
  undoInput,
  useCreditInput,
  visitInput,
  type PointRulesInput,
} from './input';
import {
  choicesFor,
  countUses,
  groupOf,
  listOffers,
  makePick,
  orderTimes,
  setOffer,
  shownOffer,
  shownPick,
  takePick,
} from './offers';
import { hasGifts } from './gifts';
import { registerRewardsPublicRoutes } from './public';
import {
  billThatCounts,
  findMember,
  groupIdOf,
  newestRules,
  openUses,
  openVisits,
  Refused,
  refuse,
  shownRules,
  viewMembers,
  type Act,
  type MemberView,
  type PersonAct,
} from './store';
import { noteBill, noteTyped, removeVisit } from './visits';

export { createRewardsConsumer, rewardsConsumer } from './events';
export type { MemberView } from './store';

type Ctx = Context<StationEnv>;

function idParam(c: Ctx): string {
  const parsed = idText.safeParse(c.req.param('id'));
  if (!parsed.success) throw new AppError('INVALID_RECORD_ID');
  return parsed.data;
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

/** Lets through who may take back alone, else spends a manager's PIN given for this one record. */
const approveBy =
  (principal: Principal, act: Act, action: ApprovalAction) =>
  async (
    approvalId: string | null,
    about: { readonly recordId: string; readonly amountPaise?: number },
  ): Promise<string | undefined> => {
    if (can(principal.role, action)) return undefined;
    if (approvalId === null || principal.kind !== 'staff') refuse('needs_approval', { action });
    try {
      const wanted = { approvalId, action, ...about };
      return (await useApproval(act.tx, principal, wanted, act.at)).approvedBy;
    } catch (err) {
      if (err instanceof AppError && err.code === 'APPROVAL_REQUIRED') {
        refuse('needs_approval', { action });
      }
      throw err;
    }
  };

/** Adds a new set of rules. Points that were earned with those before keep their last day. */
async function setRules(act: PersonAct, input: PointRulesInput): Promise<{ repeat: boolean }> {
  const { tx, session, staffId } = act;
  const { id, ends, levels, ...rest } = input;
  const added = await tx
    .insert(t.pointRules)
    .values({
      tenantId: session.tenantId,
      id,
      ...rest,
      ends: ends.kind,
      endMonths: ends.kind === 'months' ? ends.months : null,
      endDate: ends.kind === 'date' ? ends.date : null,
      levels,
      staffId,
    })
    .onConflictDoNothing()
    .returning({ id: t.pointRules.id });
  if (added.length === 0) return { repeat: true };
  await act.log({ action: 'points.rules_changed', recordId: id });
  return { repeat: false };
}

function registerRoutes(
  app: Hono<StationEnv>,
  deps: DockRouteDeps,
  { now, mayHaveCredit }: Required<RewardsOptions>,
): void {
  /** Cashiers, managers and owners: whoever keeps customer records. */
  const mayServe = requirePermission('customers.use');
  const mayManage = requirePermission('docks.manage');

  const othersOf = (c: Ctx, tx: Tx) => ({
    billing: deps.callDock(c, 'billing', billingCalls, tx),
    payments: deps.callDock(c, 'payments', paymentsCalls, tx),
  });

  /** One transaction: saved whole or not at all. A refusal is an answer. */
  async function run<T extends object>(
    c: Ctx,
    work: (act: PersonAct, principal: Principal) => Promise<T>,
  ): Promise<T | Response> {
    const session = deps.getSession(c);
    const principal = principalOf(c);
    try {
      return await deps.dataDb.withTenant(session, (tx) =>
        work(
          {
            tx,
            session,
            at: now(),
            staffId: principal.kind === 'staff' ? principal.staffId : null,
            deviceId: principal.kind === 'staff' ? principal.device.id : null,
            log: (activity, approvedBy) =>
              recordActivity(tx, principal, {
                ...activity,
                ...(approvedBy !== undefined ? { approvedBy } : {}),
              }),
          },
          principal,
        ),
      );
    } catch (err) {
      if (err instanceof Refused) return c.json({ refusal: err.refusal }, 409);
      throw err;
    }
  }
  /** Answers with the body, and tells other screens about the record unless nothing changed. */
  async function change(
    c: Ctx,
    work: (
      act: PersonAct,
      principal: Principal,
    ) => Promise<{ repeat: boolean; record?: string; body: object }>,
  ): Promise<Response> {
    const done = await run(c, work);
    if (done instanceof Response) return done;
    if (done.repeat) c.header('X-Idempotent-Replay', 'true');
    else if (done.record !== undefined) {
      tellScreens(deps.getSession(c), rewardsManifest, done.record);
    }
    return c.json(done.body);
  }

  async function viewOf(act: Act, memberId: string): Promise<MemberView> {
    const member = await findMember(act, { memberId });
    const [view] = member === undefined ? [] : await viewMembers(act, [member], act.at);
    if (view === undefined) throw new AppError('NOT_FOUND');
    return view;
  }

  // What the restaurant offers

  app.get('/points', mayServe, async (c) => {
    const session = deps.getSession(c);
    const rules = await deps.dataDb.withTenant(session, (tx) => newestRules({ tx, session }));
    return c.json({ rules: rules === undefined ? null : shownRules(rules) });
  });

  /** What there is at all, so that a bill shows no button for what the restaurant does not have. */
  app.get('/ready', mayServe, async (c) => {
    const session = deps.getSession(c);
    const ready = await deps.dataDb.withTenant(session, async (tx) => {
      const rules = await newestRules({ tx, session });
      const offers = (await listOffers({ tx, session })).filter((o) => o.terms.active);
      return {
        /** Switched off, earned points can still be used. */
        toUse: rules !== undefined || offers.length > 0 || (await hasGifts({ tx, session }, now())),
        toNote: rules?.active === true || offers.some((o) => o.terms.everyVisits !== null),
        /** Credit can be sold, and somebody has some. */
        toSell: mayHaveCredit(session.tenantId),
        hasCredit: (await holders({ tx, session }, 1)).total > 0,
      };
    });
    return c.json(ready);
  });

  app.post('/points', mayManage, async (c) => {
    const input = await readJson(c, pointRulesInput);
    return change(c, async (act) => {
      const { repeat } = await setRules(act, input);
      const rules = await newestRules(act);
      return { repeat, record: input.id, body: { rules: rules ? shownRules(rules) : null } };
    });
  });

  /** All of them, there can be 200 at most. Only for managers: a code takes money off without a PIN. */
  app.get('/offers', mayManage, async (c) => {
    const session = deps.getSession(c);
    const offers = await deps.dataDb.withTenant(session, async (tx) => {
      const used = await countUses({ tx, session });
      return (await listOffers({ tx, session })).map((o) =>
        shownOffer(o, used.get(o.terms.offerId)?.all ?? 0),
      );
    });
    return c.json({ offers });
  });

  app.post('/offers/:id', mayManage, async (c) => {
    const offerId = idParam(c);
    const input = await readJson(c, offerInput);
    return change(c, async (act) => {
      const { repeat } = await setOffer(act, offerId, input);
      return { repeat, record: offerId, body: { offerId } };
    });
  });

  // Guests

  app.get('/guests', mayServe, async (c) => {
    const { after, limit } = pageOf(c);
    const session = deps.getSession(c);
    const m = t.members;
    const mine = eq(m.tenantId, session.tenantId);
    const page = await deps.dataDb.withTenant(session, async (tx) => {
      const found = await tx
        .select()
        .from(m)
        .where(
          and(
            mine,
            after === undefined
              ? undefined
              : sql`(${m.createdAt}, ${m.id}) < (SELECT p.created_at, p.id FROM dk_rewards_members p
                      WHERE p.tenant_id = ${session.tenantId} AND p.id = ${after})`,
          ),
        )
        .orderBy(desc(m.createdAt), desc(m.id))
        .limit(limit + 1);
      const { rows, next } = toPage(found, limit);
      const guests = await viewMembers({ tx, session }, rows, now());
      return { guests, total: await tx.$count(m, mine), next };
    });
    return c.json(page);
  });

  /** By the code that staff scanned, or by a customer they searched for. Null: nothing noted yet. */
  app.post(
    '/guests/find',
    asRead(mayServe, async (c) => {
      const wanted = await readJson(c, findInput);
      const session = deps.getSession(c);
      const [guest] = await deps.dataDb.withTenant(session, async (tx) => {
        const found = await findMember({ tx, session }, wanted);
        return found === undefined ? [] : viewMembers({ tx, session }, [found], now());
      });
      return c.json({ guest: guest ?? null });
    }),
  );

  app.get('/guests/:id', mayServe, async (c) => {
    const memberId = idParam(c);
    const session = deps.getSession(c);
    const guest = await deps.dataDb.withTenant(session, (tx) =>
      viewOf({ tx, session, at: now(), staffId: null, deviceId: null }, memberId),
    );
    return c.json({ guest });
  });

  /** The two codes in the address of the guest's own page. */
  app.post('/guests/:id/link', mayServe, async (c) => {
    const memberId = idParam(c);
    const session = deps.getSession(c);
    const link = await deps.dataDb.withTenant(session, async (tx) => {
      const member = await findMember({ tx, session }, { memberId });
      if (member === undefined) throw new AppError('NOT_FOUND');
      const [place] = await codesForPlaces(tx, session, [session.tenantId]);
      if (place === undefined) throw new AppError('CONFLICT');
      return { place: place.code, guest: member.code };
    });
    return c.json(link);
  });

  /** Their visits, the newest first, with the points that each brought and used. */
  app.get('/guests/:id/visits', mayServe, async (c) => {
    const memberId = idParam(c);
    const { after, limit } = pageOf(c);
    const session = deps.getSession(c);
    const { tenantId } = session;
    const [v, e] = [t.visits, t.visitEnds];
    const mine = and(eq(v.tenantId, tenantId), eq(v.memberId, memberId));
    const page = await deps.dataDb.withTenant(session, async (tx) => {
      const found = await tx
        .select({
          id: v.id,
          groupId: v.groupId,
          spentPaise: v.spentPaise,
          visitedAt: v.visitedAt,
          ended: e.reason,
          earned: sql<number>`coalesce((SELECT sum(m.points) FROM dk_rewards_moves m
            WHERE m.tenant_id = ${v.tenantId} AND m.visit_id = ${v.id}), 0)::int`,
          used: sql<number>`coalesce((SELECT -sum(m.points) FROM dk_rewards_moves m
            JOIN dk_rewards_uses u ON u.tenant_id = m.tenant_id AND u.id = m.use_id
            WHERE u.tenant_id = ${v.tenantId} AND u.visit_id = ${v.id}), 0)::int`,
        })
        .from(v)
        .leftJoin(e, and(eq(e.tenantId, v.tenantId), eq(e.visitId, v.id)))
        .where(
          and(
            mine,
            after === undefined
              ? undefined
              : sql`(${v.createdAt}, ${v.id}) < (SELECT p.created_at, p.id FROM dk_rewards_visits p
                      WHERE p.tenant_id = ${tenantId} AND p.id = ${after})`,
          ),
        )
        .orderBy(desc(v.createdAt), desc(v.id))
        .limit(limit + 1);
      const { rows, next } = toPage(found, limit);
      return {
        visits: rows.map(({ groupId, visitedAt, ...r }) => ({
          ...r,
          billId: groupId,
          at: visitedAt.toISOString(),
        })),
        total: await tx.$count(v, mine),
        next,
      };
    });
    return c.json(page);
  });

  // Bills

  /** What can be taken off a bill that is not made yet. */
  app.post(
    '/choices',
    asRead(mayServe, async (c) => {
      const input = await readJson(c, choicesInput);
      const done = await run(c, async (act) => {
        const { customerId } = input;
        const member =
          customerId === null ? null : ((await findMember(act, { customerId })) ?? null);
        const { billing } = othersOf(c, act.tx);
        const orders = deps.callDock(c, 'orders', ordersCalls, act.tx);
        const choices = await choicesFor(act, {
          at: act.at,
          subtotalPaise: input.subtotalPaise,
          member,
          orderedAt: await orderTimes(orders, input.orderIds, act.at),
          groupId: await groupOf(billing, input.correctsBillId),
        });
        const [guest] = member === null ? [] : await viewMembers(act, [member], act.at);
        return { guest: guest ?? null, ...choices };
      });
      return done instanceof Response ? done : c.json(done);
    }),
  );

  app.post('/picks', mayServe, async (c) => {
    const input = await readJson(c, pickInput);
    return change(c, async (act) => {
      const { billing } = othersOf(c, act.tx);
      const orders = deps.callDock(c, 'orders', ordersCalls, act.tx);
      const { pick, repeat } = await makePick(act, input, {
        orderedAt: await orderTimes(orders, input.orderIds, act.at),
        groupId: await groupOf(billing, input.correctsBillId),
      });
      // Nobody else sees a choice before the bill is made.
      return { repeat, body: { pick: shownPick(pick) } };
    });
  });

  /** Who is noted on a bill, what it brought them, and what was taken off it. */
  app.get('/bills/:id', mayServe, async (c) => {
    const billId = idParam(c);
    const done = await run(c, async (act) => {
      const others = othersOf(c, act.tx);
      const bill = await billThatCounts(others.billing, billId);
      const groupId = bill === undefined ? billId : groupIdOf(bill.billId, bill.replaces);
      const [visit] = await openVisits(act, { groupId });
      const [use] = await openUses(act, { groupIds: [groupId] });
      const m = t.moves;
      const [sum] =
        visit === undefined
          ? []
          : await act.tx
              .select({ points: sql<number>`coalesce(sum(${m.points}), 0)::int` })
              .from(m)
              .where(and(eq(m.tenantId, act.session.tenantId), eq(m.visitId, visit.id)));
      return {
        visitId: visit?.id ?? null,
        guest: visit === undefined ? null : await viewOf(act, visit.memberId),
        earned: sum?.points ?? 0,
        hasOffer: use !== undefined,
        credit: await creditOnBill(act, others, billId),
      };
    });
    return done instanceof Response ? done : c.json(done);
  });

  app.post('/visits', mayServe, async (c) => {
    const input = await readJson(c, visitInput);
    return change(c, async (act) => {
      const others = othersOf(c, act.tx);
      const done =
        'billId' in input
          ? await noteBill(act, others, input)
          : await noteTyped(act, others, input, (member) =>
              takePick(
                act,
                input.pickId ?? '',
                member,
                { subtotalPaise: input.subtotalPaise, orderIds: [] },
                null,
              ),
            );
      const { memberId, visitId, repeat } = done;
      return { repeat, record: memberId, body: { visitId, guest: await viewOf(act, memberId) } };
    });
  });

  // Prepaid credit

  app.get('/guests/:id/credit', mayServe, async (c) => {
    const memberId = idParam(c);
    const session = deps.getSession(c);
    const page = pageOf(c);
    return c.json(
      await deps.dataDb.withTenant(session, (tx) => listCredit({ tx, session }, memberId, page)),
    );
  });

  type Changed = Awaited<ReturnType<typeof sellCredit>>;
  const creditChange = (
    c: Ctx,
    work: (
      act: PersonAct,
      others: ReturnType<typeof othersOf>,
      approve: ReturnType<typeof approveBy>,
    ) => Promise<Changed>,
  ) =>
    change(c, async (act, principal) => {
      const approve = approveBy(principal, act, CREDIT_ACTION);
      const { memberId, repeat } = await work(act, othersOf(c, act.tx), approve);
      return { repeat, record: memberId, body: { guest: await viewOf(act, memberId) } };
    });

  app.post('/credit', mayServe, async (c) => {
    const { customerId, ...wanted } = await readJson(c, sellInput);
    return creditChange(c, async (act, others) => {
      if (!mayHaveCredit(act.session.tenantId)) refuse('credit_not_here');
      return sellCredit(act, others, customerId, wanted, MOST_CREDIT_PAISE);
    });
  });
  app.post('/guests/:id/credit/use', mayServe, async (c) => {
    const memberId = idParam(c);
    const input = await readJson(c, useCreditInput);
    return creditChange(c, (act, others) => spendCredit(act, others, memberId, input));
  });
  app.post('/guests/:id/credit/pay-out', mayServe, async (c) => {
    const memberId = idParam(c);
    const input = await readJson(c, payOutInput);
    return creditChange(c, (act, others, approve) =>
      payOutCredit(act, others, memberId, input, approve),
    );
  });
  app.post('/credit/:id/undo', mayServe, async (c) => {
    const rowId = idParam(c);
    const input = await readJson(c, undoInput);
    return creditChange(c, (act, others, approve) =>
      undoCredit(act, others, rowId, input, approve),
    );
  });

  app.post('/visits/:id/remove', mayServe, async (c) => {
    const visitId = idParam(c);
    const input = await readJson(c, endVisitInput);
    return change(c, async (act, principal) => {
      const { memberId, repeat } = await removeVisit(
        act,
        visitId,
        input,
        approveBy(principal, act, 'stamps.take_back'),
      );
      return { repeat, record: memberId, body: { guest: await viewOf(act, memberId) } };
    });
  });
}

/** One guest can have this much at once: Rs 20,000. */
const MOST_CREDIT_PAISE = 2_000_000;
/** Turning the dock off names this many guests and counts the rest. */
const HOLDERS_LISTED = 50;

export interface RewardsOptions {
  readonly now?: () => Date;
  /**
   * Which restaurants may sell prepaid credit. Nobody, unless the server says so: a lawyer or a CA has
   * to look at it first (`specs/money.md`). What was sold can always be used and paid out.
   */
  readonly mayHaveCredit?: (tenantId: string) => boolean;
}

export function createRewardsDock({
  now = () => new Date(),
  mayHaveCredit = () => false,
}: RewardsOptions = {}) {
  return defineDock({
    manifest: rewardsManifest,
    offers: rewardsOffer(now),
    registerRoutes: (app, deps) => registerRoutes(app, deps, { now, mayHaveCredit }),
    registerPublicRoutes: (app, deps) => registerRewardsPublicRoutes(app, deps, now),
    whenReadOnly: {
      // It is the guests' money already.
      finishes: [
        'POST /guests/:id/credit/use',
        'POST /guests/:id/credit/pay-out',
        'POST /credit/:id/undo',
      ],
    },
    openAtEveryOutlet: true,
    /** Points wait for as long as the restaurant said. Money that guests paid ahead is owed to them. */
    async openItems({ session, dataDb }) {
      return dataDb.withTenant(session, async (tx) => {
        const { rows, total } = await holders({ tx, session }, HOLDERS_LISTED);
        const items = rows.map(({ memberId, paise }) => ({
          ...{ kind: 'credit', id: memberId },
          label: `A guest has Rs ${(paise / 100).toLocaleString('en-IN')} of prepaid credit`,
        }));
        return { items, total };
      });
    },
  });
}

export const rewardsDock = createRewardsDock();
