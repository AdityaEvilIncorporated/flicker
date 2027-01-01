import {
  asRead,
  defineDock,
  pageInput,
  toPage,
  type DockRouteDeps,
  type PageInput,
} from '@flicker/dock-sdk';
import { billingCalls, ordersCalls, recordId, tablesCalls } from '@flicker/schemas';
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
import { and, count, desc, eq, sql } from 'drizzle-orm';
import type { Context, Hono } from 'hono';
import * as t from '../db/schema';
import { punchCardManifest } from '../manifest';
import { stampInput } from '../offline-bodies';
import { punchCardOffer } from './calls';
import { addCard, setBirthday, setRules } from './cards';
import {
  birthdayInput,
  cardInput,
  claimInput,
  findInput,
  rulesInput,
  takeBackInput,
  treatInput,
  useInput,
} from './input';
import { registerPunchCardPublicRoutes } from './public';
import { noPasses, type WalletPasses } from './wallet/passes';
import {
  claimReward,
  giveBirthdayTreat,
  giveStamp,
  takeBack,
  useReward,
  whyTakenBack,
  type Approve,
} from './stamps';
import {
  findCard,
  findRewards,
  isOpen,
  newestRules,
  Refused,
  refuse,
  shownRules,
  viewCards,
  type Act,
  type CardView,
} from './store';

export { createPunchCardSyncKinds, punchCardSyncKinds } from './offline';
export type { CardView, Reward, RewardState } from './store';
export { createGoogleWallet, type PassKind, type Wallet } from './wallet/google';
export { standInWallet } from './wallet/stand-in';
export { createWalletPasses, type WalletPasses } from './wallet/passes';

/** Turning the dock off names this many rewards and counts the rest. */
const OPEN_LISTED = 50;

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

/** Lets through who may take back alone, else spends a manager's PIN given for this one record. */
const approveBy =
  (principal: Principal, act: Act): Approve =>
  async (approvalId, about) => {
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

function registerRoutes(
  app: Hono<StationEnv>,
  deps: DockRouteDeps,
  now: () => Date,
  passes: WalletPasses,
): void {
  passes.connect(deps.dataDb);
  /** Cashiers, managers and owners: whoever keeps customer records. */
  const mayStamp = requirePermission('customers.use');
  const mayManage = requirePermission('docks.manage');

  /** One transaction: saved whole or not at all. A refusal is an answer. */
  async function change<T extends { readonly repeat: boolean }>(
    c: Ctx,
    work: (act: Act, principal: Principal) => Promise<T>,
    /** What other screens look at again. */
    changed: (result: T) => string | undefined,
    answer: (act: Act, result: T) => Promise<object>,
  ): Promise<Response> {
    const session = deps.getSession(c);
    const principal = principalOf(c);
    const at = now();
    try {
      const { result, body } = await deps.dataDb.withTenant(session, async (tx) => {
        const act: Act = {
          tx,
          session,
          at,
          now: at,
          offline: false,
          staffId: principal.kind === 'staff' ? principal.staffId : null,
          deviceId: principal.kind === 'staff' ? principal.device.id : null,
          log: (activity, approvedBy) =>
            recordActivity(tx, principal, {
              ...activity,
              ...(approvedBy !== undefined ? { approvedBy } : {}),
            }),
        };
        const result = await work(act, principal);
        return { result, body: await answer(act, result) };
      });
      const record = changed(result);
      if (result.repeat) c.header('X-Idempotent-Replay', 'true');
      else if (record !== undefined) {
        tellScreens(session, punchCardManifest, record);
        // Nothing happens when it is not a card's id.
        passes.changed(session, record);
      }
      return c.json(body);
    } catch (err) {
      if (err instanceof Refused) return c.json({ refusal: err.refusal }, 409);
      throw err;
    }
  }

  async function viewOf({ tx, session, now: at }: Act, cardId: string): Promise<CardView> {
    const card = await findCard(tx, session, { cardId });
    const [view] = card === undefined ? [] : await viewCards(tx, session, [card], at);
    if (view === undefined) throw new Error('The card is not there');
    return view;
  }
  const cardOf = (result: { readonly cardId: string }) => result.cardId;
  const withCard = async (act: Act, result: { readonly cardId: string }) => ({
    card: await viewOf(act, result.cardId),
  });

  // What the restaurant offers

  app.get('/rules', mayStamp, async (c) => {
    const session = deps.getSession(c);
    const rules = await deps.dataDb.withTenant(session, (tx) => newestRules(tx, session));
    return c.json({ rules: rules === undefined ? null : shownRules(rules) });
  });

  app.post('/rules', mayManage, async (c) => {
    const input = await readJson(c, rulesInput);
    return change(
      c,
      (act: Act) => setRules(act, input),
      () => input.id,
      async ({ tx, session }) => {
        const rules = await newestRules(tx, session);
        return { rules: rules === undefined ? null : shownRules(rules) };
      },
    );
  });

  // Cards

  app.get('/cards', mayStamp, async (c) => {
    const { after, limit } = pageOf(c);
    const session = deps.getSession(c);
    const mine = eq(t.cards.tenantId, session.tenantId);
    const page = await deps.dataDb.withTenant(session, async (tx) => {
      const found = await tx
        .select()
        .from(t.cards)
        .where(
          and(
            mine,
            after === undefined
              ? undefined
              : sql`(${t.cards.createdAt}, ${t.cards.id}) < (SELECT p.created_at, p.id
                      FROM dk_punch_card_cards p
                     WHERE p.tenant_id = ${session.tenantId} AND p.id = ${after})`,
          ),
        )
        .orderBy(desc(t.cards.createdAt), desc(t.cards.id))
        .limit(limit + 1);
      const { rows, next } = toPage(found, limit);
      const total = await tx.$count(t.cards, mine);
      return { cards: await viewCards(tx, session, rows, now()), total, next };
    });
    return c.json(page);
  });

  app.post('/cards', mayStamp, async (c) => {
    const input = await readJson(c, cardInput);
    return change(
      c,
      async (act: Act, principal: Principal) => {
        const { card, ...rest } = await addCard(act, principal, input);
        return { cardId: card.id, ...rest };
      },
      cardOf,
      async (act, result) => ({ ...(await withCard(act, result)), existing: result.existing }),
    );
  });

  /** By the code that staff scanned, or by a customer they searched for. */
  app.post(
    '/cards/find',
    asRead(mayStamp, async (c) => {
      const wanted = await readJson(c, findInput);
      const session = deps.getSession(c);
      const card = await deps.dataDb.withTenant(session, async (tx) => {
        const found = await findCard(tx, session, wanted);
        return found === undefined ? [] : viewCards(tx, session, [found], now());
      });
      return c.json({ card: card[0] ?? null });
    }),
  );

  app.get('/cards/:id', mayStamp, async (c) => {
    const cardId = idParam(c);
    const session = deps.getSession(c);
    const [card] = await deps.dataDb.withTenant(session, async (tx) => {
      const found = await findCard(tx, session, { cardId });
      return found === undefined ? [] : viewCards(tx, session, [found], now());
    });
    if (card === undefined) throw new AppError('NOT_FOUND');
    return c.json({ card });
  });

  app.put('/cards/:id/birthday', mayStamp, async (c) => {
    const cardId = idParam(c);
    const { birthday } = await readJson(c, birthdayInput);
    return change(
      c,
      async (act: Act) => {
        await setBirthday(act, cardId, birthday);
        return { cardId, repeat: false };
      },
      cardOf,
      withCard,
    );
  });

  /** The two codes in the address of the diner's card: the restaurant's own, and the card's. */
  app.post('/cards/:id/link', mayStamp, async (c) => {
    const cardId = idParam(c);
    const session = deps.getSession(c);
    const link = await deps.dataDb.withTenant(session, async (tx) => {
      const card = await findCard(tx, session, { cardId });
      if (card === undefined) throw new AppError('NOT_FOUND');
      const [place] = await codesForPlaces(tx, session, [session.tenantId]);
      if (place === undefined) throw new AppError('CONFLICT');
      return { place: place.code, card: card.code };
    });
    return c.json(link);
  });

  app.get('/cards/:id/stamps', mayStamp, async (c) => {
    const cardId = idParam(c);
    const { after, limit } = pageOf(c);
    const session = deps.getSession(c);
    const s = t.stamps;
    const mine = and(eq(s.tenantId, session.tenantId), eq(s.cardId, cardId));
    const page = await deps.dataDb.withTenant(session, async (tx) => {
      const found = await tx
        .select()
        .from(s)
        .where(
          and(
            mine,
            after === undefined
              ? undefined
              : sql`(${s.createdAt}, ${s.id}) < (SELECT p.created_at, p.id
                      FROM dk_punch_card_stamps p
                     WHERE p.tenant_id = ${session.tenantId} AND p.id = ${after})`,
          ),
        )
        .orderBy(desc(s.createdAt), desc(s.id))
        .limit(limit + 1);
      const { rows, next } = toPage(found, limit);
      const why = await whyTakenBack(
        { tx, session },
        rows.map((r) => r.id),
      );
      return {
        stamps: rows.map((r) => ({
          id: r.id,
          billId: r.billId,
          orderId: r.orderId,
          reference: r.reference,
          spentPaise: r.spentPaise,
          givenAt: r.givenAt.toISOString(),
          staffId: r.staffId,
          madeOffline: r.madeOffline,
          takenBack: why.get(r.id) ?? null,
        })),
        total: await tx.$count(s, mine),
        next,
      };
    });
    return c.json(page);
  });

  app.get('/cards/:id/rewards', mayStamp, async (c) => {
    const cardId = idParam(c);
    const { after, limit } = pageOf(c);
    const session = deps.getSession(c);
    const r = t.rewards;
    const mine = eq(r.cardId, cardId);
    const page = await deps.dataDb.withTenant(session, async (tx) => {
      const later =
        after === undefined
          ? undefined
          : sql`(${r.createdAt}, ${r.id}) < (SELECT p.created_at, p.id FROM dk_punch_card_rewards p
                  WHERE p.tenant_id = ${session.tenantId} AND p.id = ${after})`;
      const found = await findRewards(tx, session, now(), and(mine, later), limit + 1);
      const { rows, next } = toPage(found, limit);
      const total = await tx.$count(r, and(eq(r.tenantId, session.tenantId), mine));
      return { rewards: rows, total, next };
    });
    return c.json(page);
  });

  // Stamps and rewards

  app.post('/stamps', mayStamp, async (c) => {
    const { id, ...input } = await readJson(c, stampInput);
    return change(
      c,
      (act: Act) => {
        const others = {
          orders: deps.callDock(c, 'orders', ordersCalls, act.tx),
          billing: deps.callDock(c, 'billing', billingCalls, act.tx),
          tables: deps.callDock(c, 'tables', tablesCalls, act.tx),
        };
        return giveStamp(act, id, input, { ...others, accepted: false });
      },
      cardOf,
      async (act, result) => ({ ...(await withCard(act, result)), earned: result.earned }),
    );
  });

  app.post('/cards/:id/birthday-treat', mayStamp, async (c) => {
    const cardId = idParam(c);
    const { id } = await readJson(c, treatInput);
    return change(
      c,
      async (act: Act) => ({ cardId, ...(await giveBirthdayTreat(act, cardId, id)) }),
      cardOf,
      withCard,
    );
  });

  /** For a card that is full already, such as after the restaurant asked for fewer stamps. */
  app.post('/cards/:id/claim', mayStamp, async (c) => {
    const cardId = idParam(c);
    await readJson(c, claimInput);
    return change(c, (act: Act) => claimReward(act, cardId), cardOf, withCard);
  });

  app.post('/rewards/:id/use', mayStamp, async (c) => {
    const rewardId = idParam(c);
    const { id } = await readJson(c, useInput);
    return change(c, (act: Act) => useReward(act, rewardId, id), cardOf, withCard);
  });

  for (const what of ['stamp', 'reward'] as const) {
    app.post(`/${what}s/:id/take-back`, mayStamp, async (c) => {
      const about = idParam(c);
      const input = await readJson(c, takeBackInput);
      return change(
        c,
        (act: Act, principal: Principal) =>
          takeBack(act, what, about, input, approveBy(principal, act)),
        cardOf,
        withCard,
      );
    });
  }
}

export interface PunchCardOptions {
  readonly now?: () => Date;
  /** Guests' cards in Google Wallet. Give `createPunchCardSyncKinds` the same. */
  readonly passes?: WalletPasses;
}

export function createPunchCardDock({
  now = () => new Date(),
  passes = noPasses,
}: PunchCardOptions = {}) {
  return defineDock({
    manifest: punchCardManifest,
    offers: punchCardOffer,
    registerRoutes: (app, deps) => registerRoutes(app, deps, now, passes),
    registerPublicRoutes: (app, deps) => registerPunchCardPublicRoutes(app, deps, now, passes),
    openAtEveryOutlet: true,
    /** Rewards that guests have earned and not used yet. */
    async openItems({ dataDb, session }) {
      const at = now();
      return dataDb.withTenant(session, async (tx) => {
        const rewards = await findRewards(tx, session, at, isOpen(at), OPEN_LISTED);
        const [all] = await tx
          .select({ total: count() })
          .from(t.rewards)
          .where(and(eq(t.rewards.tenantId, session.tenantId), isOpen(at)));
        return {
          items: rewards.map((r) => ({ kind: 'reward', id: r.id, label: r.words })),
          total: all?.total ?? 0,
        };
      });
    },
  });
}

export const punchCardDock = createPunchCardDock();
