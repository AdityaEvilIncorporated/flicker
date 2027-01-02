import type { DinerRouteDeps, PublicRouteDeps, PublicRoutes } from '@flicker/dock-sdk';
import { businessDate } from '@flicker/money';
import { AppError, readJson, type StationEnv } from '@flicker/station';
import { stopMessagesFromGuest } from '@flicker/station/customers';
import { tellScreens } from '@flicker/station/live';
import { confirmVisit, PERSONAL } from '@flicker/station/public';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { Hono } from 'hono';
import * as t from '../db/schema';
import { followUpsManifest } from '../manifest';
import { startText } from '../automatic';
import { RESULT_DAYS } from '../rules';
import type { WhatsAppFor } from './index';
import { ownBirthdayInput, feedbackInput, guestCode, stopInput } from './input';
import {
  findGuest,
  lastMessage,
  lockGuest,
  newestRules,
  personOf,
  type Act,
  type Ask,
  type Guest,
} from './store';

const answersOn = async ({ tx, session }: Ask, guest: Guest, day: string) => {
  const f = t.feedback;
  const [row] = await tx
    .select({ id: f.id })
    .from(f)
    .where(and(eq(f.tenantId, session.tenantId), eq(f.guestId, guest.id), eq(f.day, day)));
  return row;
};

/** What they were promised and can still bring. Whether it was used only Rewards knows. */
async function giftsOf({ tx, session }: Ask, guest: Guest, day: string) {
  const m = t.messages;
  const rows = await tx
    .select({ gift: m.gift })
    .from(m)
    .where(
      and(
        ...[eq(m.tenantId, session.tenantId), eq(m.guestId, guest.id)],
        inArray(m.state, ['open', 'sent']),
        sql`${m.gift} ->> 'lastDay' >= ${day}`,
      ),
    )
    .orderBy(desc(m.begunAt), desc(m.id));
  return rows.flatMap((r) => r.gift ?? []);
}

/**
 * A guest's own page, for whoever has the address. That may be a stranger, so it says nothing about
 * the person, and never shows what was written. The review link is the same for everyone: it does not
 * depend on any answer.
 */
export function registerFollowUpsPublicRoutes(
  app: PublicRoutes,
  deps: PublicRouteDeps,
  { now, whatsApp }: { readonly now: () => Date; readonly whatsApp: WhatsAppFor },
): void {
  /** The chat that all restaurants share, for this one. Undefined when nothing goes by itself here. */
  const chatOf = async (c: Parameters<typeof deps.getSession>[0]) => {
    const session = deps.getSession(c);
    const { phone, name, limit } = await whatsApp(session.tenantId);
    if (phone === null || limit === 0 || deps.isReadOnly(c)) return undefined;
    const { way } = await deps.dataDb.withTenant(session, (tx) => newestRules({ tx, session }));
    return way === 'automatic' ? { phone, from: name } : undefined;
  };
  const codeOf = (c: Parameters<typeof deps.getSession>[0]) => c.req.param('code') ?? '';

  /** Whether to offer it. The number is not in the answer: our own link leads to the one of that day. */
  app.get('/chat', async (c) => {
    const chat = await chatOf(c);
    if (chat === undefined) return c.json({ chat: null });
    const link = `/api/public/${encodeURIComponent(codeOf(c))}/docks/follow-ups/chat/open`;
    const { restaurantName } = deps.getPlace(c);
    return c.json({ chat: { link, from: chat.from, restaurant: restaurantName } });
  });

  /**
   * Opens WhatsApp at our number, with a text that names this restaurant. The guest sends it, so we
   * learn nothing before. Printed codes and buttons lead here and never to the number itself.
   */
  app.get('/chat/open', async (c) => {
    c.header('Cache-Control', PERSONAL);
    const chat = await chatOf(c);
    if (chat === undefined) return c.redirect('/');
    const text = startText(deps.getPlace(c).restaurantName, codeOf(c));
    const digits = chat.phone.replace(/\D/g, '');
    return c.redirect(`https://wa.me/${digits}?text=${encodeURIComponent(text)}`);
  });

  app.get('/guests/:guest', async (c) => {
    const code = guestCode.safeParse(c.req.param('guest'));
    if (!code.success) throw new AppError('NOT_FOUND');
    const session = deps.getSession(c);
    const page = await deps.dataDb.withTenant(session, async (tx) => {
      const act = { tx, session };
      const guest = await findGuest(act, { code: code.data });
      if (guest === undefined) return undefined;
      const person = await personOf(act, guest);
      if (person.deleted) return undefined;
      const { reviewUrl } = await newestRules(act);
      return {
        gettingMessages: person.messages.agreed,
        // Only whether it is missing, so that a stranger with the address learns no day.
        mayAddBirthday: person.messages.agreed && guest.birthday === null,
        gifts: await giftsOf(act, guest, businessDate(now())),
        answeredToday: (await answersOn(act, guest, businessDate(now()))) !== undefined,
        reviewUrl,
      };
    });
    if (page === undefined) throw new AppError('NOT_FOUND');
    c.header('Cache-Control', PERSONAL);
    const mayAnswer = !deps.isReadOnly(c);
    return c.json({ restaurant: deps.getPlace(c).restaurantName, mayAnswer, ...page });
  });
}

/** What the guest does on that page. The phone opens a visit first, which also limits how often. */
export function registerFollowUpsDinerRoutes(
  app: Hono<StationEnv>,
  deps: DinerRouteDeps,
  now: () => Date,
): void {
  const actOf = (tx: Act['tx'], session: Act['session']): Act => ({
    ...{ tx, session, at: now(), staffId: null, deviceId: null },
  });

  app.post('/feedback', async (c) => {
    const input = await readJson(c, feedbackInput);
    const session = deps.getSession(c);
    const visit = deps.getVisit(c);
    await deps.dataDb.withTenant(session, async (tx) => {
      await confirmVisit(tx, visit);
      const act = actOf(tx, session);
      const guest = await lockGuest(act, { code: input.guest });
      if (guest === undefined) throw new AppError('NOT_FOUND');
      const day = businessDate(act.at);
      const earlier = await answersOn(act, guest, day);
      if (earlier !== undefined) {
        // One answer a day. The page says thank you either way.
        if (earlier.id === input.id) return;
        throw new AppError('CONFLICT');
      }
      const added = await tx
        .insert(t.feedback)
        .values({
          ...{ tenantId: session.tenantId, id: input.id, guestId: guest.id, day },
          customerId: guest.customerId,
          messageId: await lastMessage(act, guest.id, RESULT_DAYS),
          rating: input.rating,
          comment: input.comment ?? null,
        })
        .onConflictDoNothing()
        .returning({ id: t.feedback.id });
      if (added.length === 0) throw new AppError('CONFLICT');
      tellScreens(session, followUpsManifest, input.id);
    });
    return c.json({ ok: true });
  });

  /** Only while none is known. A wrong one is changed by the staff. */
  app.post('/birthday', async (c) => {
    const input = await readJson(c, ownBirthdayInput);
    const session = deps.getSession(c);
    const visit = deps.getVisit(c);
    await deps.dataDb.withTenant(session, async (tx) => {
      await confirmVisit(tx, visit);
      const act = actOf(tx, session);
      const guest = await lockGuest(act, { code: input.guest });
      if (guest === undefined) throw new AppError('NOT_FOUND');
      if (guest.birthday === input.birthday) return;
      if (guest.birthday !== null) throw new AppError('CONFLICT');
      const g = t.guests;
      await tx
        .update(g)
        .set({ birthday: input.birthday })
        .where(and(eq(g.tenantId, session.tenantId), eq(g.id, guest.id)));
      tellScreens(session, followUpsManifest, guest.id);
    });
    return c.json({ ok: true });
  });

  app.post('/stop', async (c) => {
    const input = await readJson(c, stopInput);
    const session = deps.getSession(c);
    const visit = deps.getVisit(c);
    await deps.dataDb.withTenant(session, async (tx) => {
      await confirmVisit(tx, visit);
      const act = actOf(tx, session);
      const found = await findGuest(act, { code: input.guest });
      if (found === undefined) throw new AppError('NOT_FOUND');
      const { stopped } = await stopMessagesFromGuest(tx, session.tenantId, {
        ...{ id: input.id, customerId: found.customerId },
      });
      if (!stopped) return;
      await tx.insert(t.stops).values({
        ...{ tenantId: session.tenantId, id: input.id, guestId: found.id, byWhom: 'guest' },
        messageId: await lastMessage(act, found.id, RESULT_DAYS),
        stoppedAt: act.at,
      });
      tellScreens(session, followUpsManifest, found.id);
    });
    return c.json({ ok: true });
  });
}
