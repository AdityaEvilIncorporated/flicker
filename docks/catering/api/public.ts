import type { DinerRouteDeps, PublicRouteDeps, PublicRoutes } from '@flicker/dock-sdk';
import { businessDate } from '@flicker/money';
import { AppError, readJson, type StationEnv } from '@flicker/station';
import { tellScreens } from '@flicker/station/live';
import { confirmVisit, PERSONAL } from '@flicker/station/public';
import { getCustomers } from '@flicker/station/customers';
import { and, eq } from 'drizzle-orm';
import type { Context, Hono } from 'hono';
import * as t from '../db/schema';
import { cateringManifest } from '../manifest';
import { agreeInput, changeInput, eventCode } from './input';
import {
  leftOf,
  lockEvent,
  readEvent,
  Refused,
  refuse,
  viewVersion,
  writeSaid,
  type Ask,
  type Whole,
} from './store';

/** Enough to say it again in other words, and not enough to fill the list. */
const MOST_CHANGES = 5;

/** What the customer sees. Nothing for staff, nothing of other events, and not their own name. */
function pageOf({ event, sent, agreed, answers, state, paidPaise, ...whole }: Whole) {
  if (sent === undefined) return undefined;
  const when = (kind: 'agreed' | 'change', versionId?: string) =>
    answers
      .findLast((one) => one.kind === kind && one.versionId === versionId)
      ?.answeredAt.toISOString() ?? null;
  return {
    state,
    quote: viewVersion(sent),
    agreed:
      agreed === undefined
        ? null
        : {
            number: agreed.number,
            totalPaise: agreed.totalPaise,
            at: when('agreed', agreed.id),
          },
    askedAt: when('change', sent.id),
    paidPaise,
    leftPaise: leftOf({ event, sent, agreed, answers, state, paidPaise, ...whole }),
  };
}

export function registerCateringPublicRoutes(
  app: PublicRoutes,
  deps: PublicRouteDeps,
  now: () => Date,
): void {
  app.get('/events/:event', async (c) => {
    const code = eventCode.safeParse(c.req.param('event'));
    if (!code.success) throw new AppError('NOT_FOUND');
    const session = deps.getSession(c);
    const page = await deps.dataDb.withTenant(session, async (tx) => {
      const e = t.events;
      const [found] = await tx
        .select({ id: e.id, customerId: e.customerId })
        .from(e)
        .where(and(eq(e.tenantId, session.tenantId), eq(e.code, code.data)));
      if (found === undefined) return undefined;
      const [person] = await getCustomers(tx, session.tenantId, [found.customerId]);
      if (person?.deleted !== false) return undefined;
      return pageOf(await readEvent({ tx, session, at: now() }, found.id));
    });
    if (page === undefined) throw new AppError('NOT_FOUND');
    c.header('Cache-Control', PERSONAL);
    return c.json({
      ...{ restaurant: deps.getPlace(c).restaurantName, mayAnswer: !deps.isReadOnly(c) },
      ...page,
    });
  });
}

/** What the customer answers. Their phone opens a visit first, which also limits how often. */
export function registerCateringDinerRoutes(
  app: Hono<StationEnv>,
  deps: DinerRouteDeps,
  now: () => Date,
): void {
  async function answer(
    c: Context<StationEnv>,
    input: { id: string; event: string; versionId: string; name: string; text: string | null },
    kind: 'agreed' | 'change',
  ): Promise<Response> {
    const session = deps.getSession(c);
    const visit = deps.getVisit(c);
    try {
      await deps.dataDb.withTenant(session, async (tx) => {
        await confirmVisit(tx, visit);
        const ask: Ask = { tx, session, at: now() };
        const whole = await lockEvent(ask, { code: input.event });
        const { event, sent, answers, state, deleted } = whole;
        if (deleted || sent === undefined) throw new AppError('NOT_FOUND');
        const mine = answers.find((one) => one.id === input.id);
        if (mine !== undefined) {
          if (mine.versionId === input.versionId && mine.kind === kind) return;
          throw new AppError('CONFLICT');
        }
        if (state === 'cancelled') refuse('cancelled');
        // Only what is on the page now can be agreed to or talked about.
        if (sent.id !== input.versionId) refuse('newer_version');
        if (state === 'agreed' || state === 'over') refuse('already_agreed');
        if (kind === 'agreed' && sent.validUntil < businessDate(ask.at)) refuse('expired');
        if (
          kind === 'change' &&
          answers.filter((a) => a.versionId === sent.id).length >= MOST_CHANGES
        )
          refuse('asked_enough');
        const added = await tx
          .insert(t.answers)
          .values({
            ...{ tenantId: session.tenantId, id: input.id, eventId: event.id, kind },
            ...{ customerId: event.customerId, versionId: sent.id, answeredAt: ask.at },
            said: writeSaid(input),
          })
          .onConflictDoNothing()
          .returning({ id: t.answers.id });
        if (added.length === 0) throw new AppError('CONFLICT');
        tellScreens(session, cateringManifest, event.id);
      });
    } catch (err) {
      if (err instanceof Refused) return c.json({ refusal: err.refusal }, 409);
      throw err;
    }
    return c.json({ ok: true });
  }

  app.post('/agree', async (c) =>
    answer(c, { ...(await readJson(c, agreeInput)), text: null }, 'agreed'),
  );
  app.post('/change', async (c) => answer(c, await readJson(c, changeInput), 'change'));
}
