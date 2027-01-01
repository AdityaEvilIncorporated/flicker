import { randomInt } from 'node:crypto';
import {
  asRead,
  defineDock,
  pageInput,
  toPage,
  type DockRouteDeps,
  type PageInput,
} from '@flicker/dock-sdk';
import { businessDate } from '@flicker/money';
import { billingCalls, paymentsCalls } from '@flicker/schemas';
import { AppError, readJson, type StationEnv } from '@flicker/station';
import { recordActivity } from '@flicker/station/activity';
import { getCustomers } from '@flicker/station/customers';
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
import type { Tx } from '@flicker/db';
import * as t from '../db/schema';
import { gamesManifest } from '../manifest';
import { DRAWS } from '../rules';
import { newestTerms, runningGames, setGame, shownGames, spendIsEnough } from './games';
import {
  cardInput,
  endVisitInput,
  findBillInput,
  findInput,
  gameInput,
  giveInput,
  id as idText,
  visitInput,
  type BillRef,
} from './input';
import { cardOfBill, findBill, giveWin, noteGuest, playable, playCard, removeVisit } from './play';
import { registerGamesPublicRoutes } from './public';
import {
  billThatCounts,
  findMember,
  findWins,
  groupIdOf,
  lock,
  openVisits,
  Refused,
  refuse,
  type Act,
  type Ask,
  type Others,
  type PersonAct,
} from './store';
import { viewMember, viewWin, type MemberView, type WinView } from './views';

export { createGamesConsumer, gamesConsumer } from './events';
export type { GameState, ShownGame } from './games';
export type { MemberView, StreakView, WinView } from './views';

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
  (principal: Principal, act: Act) =>
  async (approvalId: string | null, about: string): Promise<string | undefined> => {
    const action = 'stamps.take_back';
    if (can(principal.role, action)) return undefined;
    if (approvalId === null || principal.kind !== 'staff') refuse('needs_approval', { action });
    try {
      const wanted = { approvalId, action, recordId: about } as const;
      return (await useApproval(act.tx, principal, wanted, act.at)).approvedBy;
    } catch (err) {
      if (err instanceof AppError && err.code === 'APPROVAL_REQUIRED') {
        refuse('needs_approval', { action });
      }
      throw err;
    }
  };

/** What can be done for a bill, and what was done. */
export interface BillView {
  /** Why nothing new can be played for it, or null. */
  readonly problem: string | null;
  readonly card: { readonly place: string; readonly code: string } | null;
  readonly visit: { readonly visitId: string; readonly guest: MemberView } | null;
  /** The games that run now, and whether the bill is large enough. */
  readonly games: readonly {
    readonly kind: t.Kind;
    readonly fits: boolean;
    readonly minSpendPaise: number | null;
  }[];
}

/** A number from 0 to 999 that nobody can foresee. */
const fairDraw = () => randomInt(DRAWS);

export interface GamesOptions {
  readonly now?: () => Date;
  readonly draw?: () => number;
}

function registerRoutes(
  app: Hono<StationEnv>,
  deps: DockRouteDeps,
  { now, draw }: Required<GamesOptions>,
): void {
  /** Cashiers, managers and owners: whoever keeps customer records. */
  const mayServe = requirePermission('customers.use');
  const mayManage = requirePermission('docks.manage');

  const othersOf = (c: Ctx, tx: Tx): Others => ({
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
    ) => Promise<{ repeat: boolean; record: string; body: object }>,
  ): Promise<Response> {
    const done = await run(c, work);
    if (done instanceof Response) return done;
    if (done.repeat) c.header('X-Idempotent-Replay', 'true');
    else tellScreens(deps.getSession(c), gamesManifest, done.record);
    return c.json(done.body);
  }

  async function placeOf({ tx, session }: Ask): Promise<string> {
    const [place] = await codesForPlaces(tx, session, [session.tenantId]);
    if (place === undefined) throw new AppError('CONFLICT');
    return place.code;
  }

  async function viewOf(act: Act, memberId: string): Promise<MemberView> {
    const member = await findMember(act, { memberId });
    if (member === undefined) throw new AppError('NOT_FOUND');
    return viewMember(act, member, await runningGames(act, act.at), act.at);
  }

  async function viewBill(act: Act, others: Others, ref: BillRef): Promise<BillView> {
    let problem: string | null = null;
    let about;
    try {
      about = await playable(act, others, ref);
    } catch (err) {
      if (!(err instanceof Refused)) throw err;
      problem = err.refusal.reason;
      if ('billId' in ref && problem !== 'bills_unavailable') {
        // Too old or void now, but it may have been played for before.
        const bill = await billThatCounts(others.billing, ref.billId);
        if (bill !== undefined) {
          const groupId = groupIdOf(bill.billId, bill.replaces);
          about = { groupId, referenceMark: null, day: bill.day, spentPaise: 0 };
        }
      }
    }
    const bill = about === undefined ? undefined : await findBill(act, about);
    const card = bill === undefined ? undefined : await cardOfBill(act, bill.id);
    const [visit] = bill === undefined ? [] : await openVisits(act, { billId: bill.id });
    const spent = bill?.spentPaise ?? about?.spentPaise ?? 0;
    return {
      problem,
      card: card === undefined ? null : { place: await placeOf(act), code: card.code },
      visit:
        visit === undefined
          ? null
          : { visitId: visit.id, guest: await viewOf(act, visit.memberId) },
      games: [...(await runningGames(act, act.at)).values()].map(({ terms }) => ({
        kind: terms.kind,
        fits: spendIsEnough(terms, spent),
        minSpendPaise: terms.minSpendPaise,
      })),
    };
  }

  // How the games are set up

  /** What runs now, so that a bill shows nothing for a game that the restaurant does not play. */
  app.get('/ready', mayServe, async (c) => {
    const session = deps.getSession(c);
    const ready = await deps.dataDb.withTenant(session, async (tx) => ({
      setUp: (await newestTerms({ tx, session })).size > 0,
      running: [...(await runningGames({ tx, session }, now())).keys()],
    }));
    return c.json(ready);
  });

  app.get('/games', mayManage, async (c) => {
    const session = deps.getSession(c);
    const games = await deps.dataDb.withTenant(session, (tx) => shownGames({ tx, session }, now()));
    return c.json({ games });
  });

  app.post('/games', mayManage, async (c) => {
    const input = await readJson(c, gameInput);
    return change(c, async (act) => {
      const { repeat } = await setGame(act, input, () => lock(act, `game:${input.kind}`));
      return { repeat, record: input.id, body: { games: await shownGames(act, act.at) } };
    });
  });

  // Bills

  app.post(
    '/bills/find',
    asRead(mayServe, async (c) => {
      const { bill } = await readJson(c, findBillInput);
      const done = await run(c, (act) => viewBill(act, othersOf(c, act.tx), bill));
      return done instanceof Response ? done : c.json(done);
    }),
  );

  /** The scratch card of a bill. It does not say what it won: the guest sees that first. */
  app.post('/cards', mayServe, async (c) => {
    const input = await readJson(c, cardInput);
    return change(c, async (act) => {
      const { card, repeat } = await playCard(act, othersOf(c, act.tx), input, draw);
      const body = { card: { place: await placeOf(act), code: card.code } };
      return { repeat, record: card.id, body };
    });
  });

  app.post('/visits', mayServe, async (c) => {
    const input = await readJson(c, visitInput);
    return change(c, async (act) => {
      const { memberId, repeat } = await noteGuest(act, othersOf(c, act.tx), input);
      return { repeat, record: memberId, body: { guest: await viewOf(act, memberId) } };
    });
  });

  app.post('/visits/:id/remove', mayServe, async (c) => {
    const visitId = idParam(c);
    const input = await readJson(c, endVisitInput);
    return change(c, async (act, principal) => {
      const { memberId, repeat } = await removeVisit(
        act,
        visitId,
        input,
        approveBy(principal, act),
      );
      return { repeat, record: memberId, body: { guest: await viewOf(act, memberId) } };
    });
  });

  // Guests and prizes

  /** The newest first, with how many prizes each can collect. */
  app.get('/guests', mayServe, async (c) => {
    const { after, limit } = pageOf(c);
    const session = deps.getSession(c);
    const { tenantId } = session;
    const m = t.members;
    const mine = eq(m.tenantId, tenantId);
    const today = businessDate(now());
    const page = await deps.dataDb.withTenant(session, async (tx) => {
      const found = await tx
        .select({
          id: m.id,
          customerId: m.customerId,
          // Named in full: in a query of one table Drizzle writes its columns without the table.
          open: sql<number>`(SELECT count(*)::int FROM dk_games_wins w
            WHERE w.tenant_id = dk_games_members.tenant_id AND w.last_day >= ${today}::date
              AND (w.member_id = dk_games_members.id OR w.card_id IN (
                SELECT k.id FROM dk_games_cards k
                  JOIN dk_games_visits v ON v.tenant_id = k.tenant_id AND v.bill_id = k.bill_id
                 WHERE v.tenant_id = dk_games_members.tenant_id
                   AND v.member_id = dk_games_members.id
                   AND NOT EXISTS (SELECT 1 FROM dk_games_visit_ends x
                                    WHERE x.tenant_id = v.tenant_id AND x.visit_id = v.id)))
              AND NOT EXISTS (SELECT 1 FROM dk_games_win_ends e
                               WHERE e.tenant_id = w.tenant_id AND e.win_id = w.id))`,
        })
        .from(m)
        .where(
          and(
            mine,
            after === undefined
              ? undefined
              : sql`(${m.createdAt}, ${m.id}) < (SELECT p.created_at, p.id FROM dk_games_members p
                      WHERE p.tenant_id = ${tenantId} AND p.id = ${after})`,
          ),
        )
        .orderBy(desc(m.createdAt), desc(m.id))
        .limit(limit + 1);
      const { rows, next } = toPage(found, limit);
      const people = new Map(
        (
          await getCustomers(
            tx,
            tenantId,
            rows.map((r) => r.customerId),
          )
        ).map((p) => [p.id, p]),
      );
      return {
        guests: rows.map((r) => ({
          memberId: r.id,
          name: people.get(r.customerId)?.name ?? null,
          deleted: people.get(r.customerId)?.deleted ?? true,
          open: r.open,
        })),
        total: await tx.$count(m, mine),
        next,
      };
    });
    return c.json(page);
  });

  /** By a code that staff scanned, or by a customer they searched for. Null: nothing noted yet. */
  app.post(
    '/find',
    asRead(mayServe, async (c) => {
      const wanted = await readJson(c, findInput);
      const session = deps.getSession(c);
      const at = now();
      const found = await deps.dataDb.withTenant(
        session,
        async (
          tx,
        ): Promise<{ guest: MemberView | null; card: { prize: WinView | null } | null }> => {
          const act = { tx, session };
          if ('card' in wanted) {
            const k = t.cards;
            const [card] = await tx
              .select({ id: k.id })
              .from(k)
              .where(and(eq(k.tenantId, session.tenantId), eq(k.code, wanted.card)));
            if (card === undefined) return { guest: null, card: null };
            const [win] = await findWins(act, eq(t.wins.cardId, card.id));
            return { guest: null, card: { prize: win === undefined ? null : viewWin(win, at) } };
          }
          const member = await findMember(act, 'guest' in wanted ? { code: wanted.guest } : wanted);
          if (member === undefined) return { guest: null, card: null };
          const games = await runningGames(act, at);
          return { guest: await viewMember(act, member, games, at), card: null };
        },
      );
      return c.json(found);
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
      return { place: await placeOf({ tx, session }), guest: member.code };
    });
    return c.json(link);
  });

  app.post('/wins/:id/give', mayServe, async (c) => {
    const winId = idParam(c);
    const { id } = await readJson(c, giveInput);
    return change(c, async (act) => {
      const { repeat } = await giveWin(act, othersOf(c, act.tx), winId, id);
      const [win] = await findWins(act, eq(t.wins.id, winId));
      const prize = win === undefined ? null : viewWin(win, act.at);
      return { repeat, record: winId, body: { prize } };
    });
  });
}

export function createGamesDock({ now = () => new Date(), draw = fairDraw }: GamesOptions = {}) {
  return defineDock({
    manifest: gamesManifest,
    registerRoutes: (app, deps) => registerRoutes(app, deps, { now, draw }),
    registerPublicRoutes: (app, deps) => registerGamesPublicRoutes(app, deps, now),
    // Guests keep what they won when the restaurant stops paying for the feature.
    whenReadOnly: {
      finishes: ['POST /wins/:id/give'],
      publicPages: ['GET /cards/:card', 'GET /guests/:guest'],
    },
    /** Nothing here is unfinished work: a prize waits until its last day. */
    openItems: async () => [],
  });
}

export const gamesDock = createGamesDock();
