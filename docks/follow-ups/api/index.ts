import {
  asRead,
  defineDock,
  pageInput,
  toPage,
  type DockRouteDeps,
  type PageInput,
} from '@flicker/dock-sdk';
import { rewardsCalls } from '@flicker/schemas';
import { AppError, readJson, type StationEnv } from '@flicker/station';
import { recordActivity } from '@flicker/station/activity';
import { getCustomers, showCustomerPhone } from '@flicker/station/customers';
import { tellScreens } from '@flicker/station/live';
import { codesForPlaces } from '@flicker/station/public';
import { getPrincipal, requirePermission, type Principal } from '@flicker/station/staff';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import * as t from '../db/schema';
import { followUpsManifest } from '../manifest';
import type { TextKey } from '../automatic';
import { isQuiet } from '../rules';
import { newestAssistant } from './assistant';
import { beginAnswer, decideAnswer, listChats, readChat, seeChat, type Done } from './chats';
import { listDue } from './due';
import { forgetOldReplies } from './heard';
import { agree, setBirthday, stopByStaff, takeRow } from './guests';
import {
  agreeInput,
  answerInput,
  assistantInput,
  birthdayInput,
  doneInput,
  guestInput,
  id as idText,
  messageInput,
  offerInput,
  rulesInput,
  seenInput,
  stopByStaffInput,
  templateInput,
  uploadInput,
  visitInput,
} from './input';
import { beginMessage, decideMessage, skipMessage } from './messages';
import { beginOffer, listOffers, planOffers, stopOffer, type Room } from './offers';
import { registerFollowUpsDinerRoutes, registerFollowUpsPublicRoutes } from './public';
import { resultsOf } from './results';
import {
  findGuest,
  joinAndLock,
  newestRules,
  newestTemplates,
  noteVisit,
  Refused,
  refuse,
  viewGuests,
  type Act,
  type Giving,
  type GuestView,
  type PersonAct,
} from './store';

export { assist, noteSaid } from './assistant';
export { createFollowUpsConsumer, followUpsConsumer } from './events';
export {
  asksToStop,
  findOwnMessage,
  noteReply,
  noteReport,
  noteStop,
  openChat,
  type Reply,
  type Report,
} from './heard';
export { startCodeIn, startText } from '../automatic';
export {
  sendDue,
  type AutomaticAnswer,
  type AutomaticMessage,
  type Outbox,
  type SendDueOptions,
} from './sender';
export {
  AUTOMATIC_FOOTER,
  AUTOMATIC_LANGUAGE,
  AUTOMATIC_TEXTS,
  STOP_BUTTON,
  TEXT_KEYS,
  type TextKey,
} from '../automatic';
export { KINDS, type Kind } from '../db/schema';
export type { Result } from './results';
export type { GuestView, Rules } from './store';

type Ctx = Context<StationEnv>;
/** The list of who to write to. Nobody sends more in one go. */
const DUE_LISTED = 50;
/** Opened and never decided. Older ones are left alone: nobody remembers. */
const OPEN_DAYS = 3;

function idParam(c: Ctx): string {
  const parsed = idText.safeParse(c.req.param('id'));
  if (!parsed.success) throw new AppError('INVALID_RECORD_ID');
  return parsed.data;
}
function queryOf<S extends z.ZodType>(c: Ctx, schema: S): z.output<S> {
  const parsed = schema.safeParse(c.req.query());
  if (!parsed.success) throw new AppError('VALIDATION_FAILED');
  return parsed.data;
}
const pageOf = (c: Ctx): PageInput => queryOf(c, pageInput);
const daysQuery = z.strictObject({ days: z.enum(['30', '90', '365']).default('30') });

function principalOf(c: Ctx): Principal {
  const principal = getPrincipal(c);
  if (principal === undefined) throw new AppError('UNAUTHORIZED');
  return principal;
}

/** The WhatsApp number that writes for every restaurant, as it is for one of them. */
export interface WhatsAppView {
  /** The number as guests see it. Null while the server has none that works. */
  readonly phone: string | null;
  /** The name that guests see. */
  readonly name: string | null;
  /** The most messages for this restaurant in this calendar month. 0: none goes by itself. */
  readonly limit: number;
  readonly sent: number;
  /** Something is wrong at WhatsApp, so nothing goes now. */
  readonly stuck: boolean;
  readonly texts: Readonly<Partial<Record<TextKey, 'waiting' | 'approved' | 'refused'>>>;
}
/** The server's side of it is in apps/api/src/whatsapp. */
export type WhatsAppFor = (tenantId: string) => Promise<WhatsAppView>;
const NO_WHATSAPP: WhatsAppFor = async () => ({
  ...{ phone: null, name: null, limit: 0, sent: 0, stuck: false, texts: {} },
});

/** Sends what staff wrote to one guest, from the shared number and with the restaurant's name. */
export type AnswerGuest = (tenantId: string, phone: string, words: string) => Promise<Answered>;
export type Answered =
  | { readonly ok: true; readonly id: string }
  /** `limit`: none is left this month. `unknown`: it may have gone all the same. */
  | { readonly ok: false; readonly problem: string; readonly mayHaveGone: boolean };
/** What to keep of it. */
export const doneOf = (answered: Answered): Done =>
  answered.ok
    ? { state: 'sent', providerId: answered.id }
    : { state: 'failed', problem: answered.mayHaveGone ? 'unknown' : answered.problem };
const NO_ANSWERS: AnswerGuest = async () => ({ ok: false, problem: 'off', mayHaveGone: false });

export interface FollowUpsOptions {
  /** Left out, no guest can be answered. */
  readonly answer?: AnswerGuest;
  readonly now?: () => Date;
  /** Left out, nothing can be made automatic. */
  readonly whatsApp?: WhatsAppFor;
}
type Settled = Required<FollowUpsOptions>;
const isConnected = ({ phone, limit }: WhatsAppView) => phone !== null && limit > 0;

function registerRoutes(
  app: Hono<StationEnv>,
  deps: DockRouteDeps,
  { now, whatsApp, answer }: Settled,
): void {
  /** Cashiers, managers and owners: whoever keeps customer records and may see a number. */
  const mayServe = requirePermission('customers.phone');
  const mayManage = requirePermission('docks.manage');

  /** One transaction: saved whole or not at all. */
  const inOne = <T>(c: Ctx, work: (act: PersonAct) => Promise<T>): Promise<T> => {
    const session = deps.getSession(c);
    const principal = principalOf(c);
    return deps.dataDb.withTenant(session, (tx) =>
      work({
        ...{ tx, session, principal, at: now() },
        staffId: principal.kind === 'staff' ? principal.staffId : null,
        deviceId: principal.kind === 'staff' ? principal.device.id : null,
        rewards: deps.callDock(c, 'rewards', rewardsCalls, tx),
        log: (activity) => recordActivity(tx, principal, activity),
      }),
    );
  };
  const look = <T>(
    c: Ctx,
    work: (act: Pick<Act, 'tx' | 'session' | 'at'> & Giving) => Promise<T>,
  ) => {
    const session = deps.getSession(c);
    return deps.dataDb.withTenant(session, (tx) =>
      work({ tx, session, at: now(), rewards: deps.callDock(c, 'rewards', rewardsCalls, tx) }),
    );
  };
  /** Answers with the body, and tells other screens about the record unless nothing changed. */
  async function change(
    c: Ctx,
    work: (act: PersonAct) => Promise<{ repeat: boolean; record: string; body: object }>,
  ): Promise<Response> {
    try {
      const { repeat, record, body } = await inOne(c, work);
      if (repeat) c.header('X-Idempotent-Replay', 'true');
      else tellScreens(deps.getSession(c), followUpsManifest, record);
      return c.json(body);
    } catch (err) {
      if (err instanceof Refused) return c.json({ refusal: err.refusal }, 409);
      throw err;
    }
  }
  async function viewOf(act: Pick<Act, 'tx' | 'session'>, guestId: string): Promise<GuestView> {
    const guest = await findGuest(act, { guestId });
    const [view] = guest === undefined ? [] : await viewGuests(act, [guest]);
    if (view === undefined) throw new AppError('NOT_FOUND');
    return view;
  }

  // How and what

  app.get('/rules', mayServe, async (c) => {
    const view = await whatsApp(deps.getSession(c).tenantId);
    return c.json(
      await look(c, async (act) => ({
        ...{ rules: await newestRules(act), whatsApp: view },
        /** Rewards is on, so a message can bring a gift. */
        canGive: (await act.rewards.canGive({})).ok,
      })),
    );
  });

  app.post('/rules', mayManage, async (c) => {
    const input = await readJson(c, rulesInput);
    // Asked before the transaction begins (L-067).
    const connected = isConnected(await whatsApp(deps.getSession(c).tenantId));
    return change(c, async (act) => {
      if (input.way === 'automatic' && !connected) refuse('not_connected');
      const { tx, session, staffId } = act;
      const added = await tx
        .insert(t.rules)
        .values({ tenantId: session.tenantId, staffId, ...input })
        .onConflictDoNothing()
        .returning({ id: t.rules.id });
      if (added.length > 0) {
        await act.log({ action: 'follow_ups.rules_changed', recordId: input.id });
      }
      const body = { rules: await newestRules(act) };
      return { repeat: added.length === 0, record: input.id, body };
    });
  });

  const shownTemplates = async (act: Pick<Act, 'tx' | 'session'>) =>
    (await newestTemplates(act)).map(({ kind, active, words, afterHours, afterDays, gift }) => ({
      ...{ kind, active, words, afterHours, afterDays, gift },
    }));

  app.get('/templates', mayServe, async (c) =>
    c.json({ templates: await look(c, (act) => shownTemplates(act)) }),
  );

  app.post('/templates', mayManage, async (c) => {
    const input = await readJson(c, templateInput);
    return change(c, async (act) => {
      const { tx, session, staffId } = act;
      const added = await tx
        .insert(t.templates)
        .values({ tenantId: session.tenantId, staffId, ...input })
        .onConflictDoNothing()
        .returning({ id: t.templates.id });
      if (added.length > 0) {
        const { kind, active, gift } = input;
        await act.log({
          action: 'follow_ups.message_changed',
          recordId: input.id,
          details: { kind, active: active ? 1 : 0, gift: gift === null ? 0 : 1 },
        });
      }
      const body = { templates: await shownTemplates(act) };
      return { repeat: added.length === 0, record: input.id, body };
    });
  });

  // Messages

  /** Who to write to now, and those that were opened and not decided. Without any number. */
  app.get('/queue', mayServe, async (c) =>
    c.json(
      await look(c, async (act) => {
        const { tx, session, at } = act;
        const rules = await newestRules(act);
        const { due, more } = await listDue(act, DUE_LISTED, rules);
        const [m, g] = [t.messages, t.guests];
        const open = await tx
          .select({
            ...{ messageId: m.id, guestId: m.guestId, kind: m.kind, about: m.about },
            ...{ customerId: g.customerId, begunAt: m.begunAt },
          })
          .from(m)
          .innerJoin(g, and(eq(g.tenantId, m.tenantId), eq(g.id, m.guestId)))
          .where(
            and(
              ...[eq(m.tenantId, session.tenantId), eq(m.state, 'open'), eq(m.way, 'tap')],
              sql`${m.begunAt} > ${at.toISOString()}::timestamptz - make_interval(days => ${OPEN_DAYS}::int)`,
            ),
          )
          .orderBy(desc(m.begunAt), desc(m.id))
          .limit(DUE_LISTED);
        const people = new Map(
          (
            await getCustomers(tx, session.tenantId, [...new Set(open.map((o) => o.customerId))])
          ).map((p) => [p.id, p]),
        );
        const active =
          due.some((one) => one.kind === 'offer') ||
          (await newestTemplates(act)).some((one) => one.active);
        return {
          way: rules.way,
          quiet: isQuiet(at, rules),
          fromMinute: rules.fromMinute,
          /** Nothing is switched on yet, so nobody will ever be listed. */
          active,
          due: due.map(({ guestId, kind, about, name }) => ({ guestId, kind, about, name })),
          more,
          open: open.map(({ customerId, begunAt, ...o }) => ({
            ...o,
            name: people.get(customerId)?.name ?? null,
            begunAt: begunAt.toISOString(),
          })),
        };
      }),
    ),
  );

  /** Opens one in WhatsApp. The only answer with a number in it, and that is in the activity log. */
  app.post('/messages', mayServe, async (c) => {
    const input = await readJson(c, messageInput);
    return change(c, async (act) => {
      const { message, guest, name, words, repeat } = await beginMessage(act, input, 'tap');
      const phone = await showCustomerPhone(act.tx, act.principal, guest.customerId);
      const [place] = await codesForPlaces(act.tx, act.session, [act.session.tenantId]);
      if (phone === null || place === undefined) throw new AppError('CONFLICT');
      return {
        repeat,
        record: guest.id,
        body: {
          ...{ messageId: message.id, phone, name, words, gift: message.gift },
          link: { place: place.code, guest: guest.code },
        },
      };
    });
  });

  app.post('/messages/skip', mayServe, async (c) => {
    const input = await readJson(c, messageInput);
    return change(c, async (act) => {
      const { repeat } = await skipMessage(act, input);
      return { repeat, record: input.guestId, body: { ok: true } };
    });
  });

  /** Whether it went. Only whoever pressed Send can know. */
  app.post('/messages/:id/done', mayServe, async (c) => {
    const messageId = idParam(c);
    const { sent } = await readJson(c, doneInput);
    return change(c, async (act) => {
      const state = sent ? 'sent' : 'cancelled';
      const { message, repeat } = await decideMessage(act, messageId, {
        ...{ state, didNotGo: !sent },
      });
      if (!repeat && sent) {
        await act.log({
          action: 'follow_ups.message_sent',
          recordId: messageId,
          details: { guest: message.guestId, kind: message.kind },
        });
      }
      return { repeat, record: message.guestId, body: { state } };
    });
  });

  // What is answered by itself

  app.get('/assistant', mayServe, async (c) =>
    c.json({ assistant: await look(c, (act) => newestAssistant(act)) }),
  );

  app.post('/assistant', mayManage, async (c) => {
    const input = await readJson(c, assistantInput);
    return change(c, async (act) => {
      const { tx, session, staffId } = act;
      const added = await tx
        .insert(t.assistants)
        .values({ tenantId: session.tenantId, staffId, ...input })
        .onConflictDoNothing()
        .returning({ id: t.assistants.id });
      if (added.length > 0) {
        await act.log({
          action: 'follow_ups.assistant_changed',
          recordId: input.id,
          details: { active: input.active ? 1 : 0, questions: input.topics.length },
        });
      }
      const body = { assistant: await newestAssistant(act) };
      return { repeat: added.length === 0, record: input.id, body };
    });
  });

  // What guests wrote

  app.get('/chats', mayServe, async (c) => c.json(await look(c, (act) => listChats(act))));

  app.get('/chats/:id', mayServe, async (c) => {
    const customerId = idParam(c);
    return c.json(await look(c, (act) => readChat(act, customerId)));
  });

  app.post('/chats/:id/seen', mayServe, async (c) => {
    const customerId = idParam(c);
    const { replies } = await readJson(c, seenInput);
    return change(c, async (act) => {
      const { repeat } = await seeChat(act, customerId, replies);
      return { repeat, record: customerId, body: { ok: true } };
    });
  });

  /** Saved first, then sent, and then what became of it: nothing is sent inside a transaction (L-067). */
  app.post('/chats/:id/answers', mayServe, async (c) => {
    const customerId = idParam(c);
    const input = await readJson(c, answerInput);
    const begun = await inOne(c, (act) => beginAnswer(act, customerId, input)).catch(
      (err: unknown) => {
        if (err instanceof Refused) return err;
        throw err;
      },
    );
    if (begun instanceof Refused) return c.json({ refusal: begun.refusal }, 409);
    if (!begun.repeat) {
      const { tenantId } = deps.getSession(c);
      const done = await answer(tenantId, begun.phone, input.words);
      await look(c, (act) => decideAnswer(act, input.id, doneOf(done)));
      tellScreens(deps.getSession(c), followUpsManifest, customerId);
    } else c.header('X-Idempotent-Replay', 'true');
    return c.json(await look(c, (act) => readChat(act, customerId)));
  });

  // Offers to many

  /** Asked before the transaction begins (L-067). */
  const roomOf = async (c: Ctx): Promise<Room> => {
    const view = await whatsApp(deps.getSession(c).tenantId);
    return {
      ...{ connected: isConnected(view), approved: view.texts.offer === 'approved' },
      left: Math.max(view.limit - view.sent, 0),
    };
  };

  app.get('/offers', mayManage, async (c) => {
    const room = await roomOf(c);
    return c.json(
      await look(c, async (act) => ({
        ...{ plan: await planOffers(act, room), offers: await listOffers(act) },
      })),
    );
  });

  app.post('/offers', mayManage, async (c) => {
    const input = await readJson(c, offerInput);
    const room = await roomOf(c);
    return change(c, async (act) => {
      const { repeat } = await beginOffer(act, input, room);
      return { repeat, record: input.id, body: { offers: await listOffers(act) } };
    });
  });

  app.post('/offers/:id/stop', mayManage, async (c) => {
    const offerId = idParam(c);
    return change(c, async (act) => {
      const { repeat } = await stopOffer(act, offerId);
      return { repeat, record: offerId, body: { offers: await listOffers(act) } };
    });
  });

  // Guests

  app.get('/guests', mayServe, async (c) => {
    const { after, limit } = pageOf(c);
    return c.json(
      await look(c, async (act) => {
        const { tenantId } = act.session;
        const g = t.guests;
        const mine = eq(g.tenantId, tenantId);
        const found = await act.tx
          .select()
          .from(g)
          .where(
            and(
              mine,
              after === undefined
                ? undefined
                : sql`(${g.createdAt}, ${g.id}) < (SELECT p.created_at, p.id FROM dk_follow_ups_guests p
                        WHERE p.tenant_id = ${tenantId} AND p.id = ${after})`,
            ),
          )
          .orderBy(desc(g.createdAt), desc(g.id))
          .limit(limit + 1);
        const { rows, next } = toPage(found, limit);
        return { guests: await viewGuests(act, rows), total: await act.tx.$count(g, mine), next };
      }),
    );
  });

  app.post('/guests', mayServe, async (c) => {
    const { customerId } = await readJson(c, guestInput);
    return change(c, async (act) => {
      const before = await findGuest(act, { customerId });
      const guest = await joinAndLock(act, customerId);
      const body = { guest: await viewOf(act, guest.id) };
      return { repeat: before !== undefined, record: guest.id, body };
    });
  });

  app.post(
    '/guests/find',
    asRead(mayServe, async (c) => {
      const { customerId } = await readJson(c, guestInput);
      const guest = await look(c, async (act) => {
        const found = await findGuest(act, { customerId });
        return found === undefined ? null : viewOf(act, found.id);
      });
      return c.json({ guest });
    }),
  );

  /** One guest, with their last messages and answers. Answers only for managers. */
  app.get('/guests/:id', mayServe, async (c) => {
    const guestId = idParam(c);
    return c.json(
      await look(c, async (act) => {
        const m = t.messages;
        const messages = await act.tx
          .select({ id: m.id, kind: m.kind, state: m.state, at: m.begunAt })
          .from(m)
          .where(
            and(
              ...[eq(m.tenantId, act.session.tenantId), eq(m.guestId, guestId)],
              inArray(m.state, ['open', 'sent', 'failed', 'skipped']),
            ),
          )
          .orderBy(desc(m.begunAt), desc(m.id))
          .limit(20);
        return {
          guest: await viewOf(act, guestId),
          messages: messages.map((one) => ({ ...one, at: one.at.toISOString() })),
        };
      }),
    );
  });

  /** They were here today. For a restaurant that uses neither points nor punch cards. */
  app.post('/visits', mayServe, async (c) => {
    const { id, customerId } = await readJson(c, visitInput);
    return change(c, async (act) => {
      const guest = await joinAndLock(act, customerId);
      const visit = { id, source: 'staff', visitedAt: act.at } as const;
      const { repeat } = await noteVisit(act, guest, visit);
      if (!repeat) {
        await act.log({
          action: 'follow_ups.visit_noted',
          recordId: id,
          details: { guest: guest.id },
        });
      }
      return { repeat, record: guest.id, body: { guest: await viewOf(act, guest.id) } };
    });
  });

  app.post('/guests/:id/birthday', mayServe, async (c) => {
    const guestId = idParam(c);
    const { birthday } = await readJson(c, birthdayInput);
    return change(c, async (act) => {
      const { repeat } = await setBirthday(act, guestId, birthday);
      return { repeat, record: guestId, body: { guest: await viewOf(act, guestId) } };
    });
  });

  app.post('/guests/:id/agree', mayServe, async (c) => {
    const guestId = idParam(c);
    const input = await readJson(c, agreeInput);
    return change(c, async (act) => {
      await agree(act, guestId, input);
      return { repeat: false, record: guestId, body: { guest: await viewOf(act, guestId) } };
    });
  });

  app.post('/guests/:id/stop', mayServe, async (c) => {
    const guestId = idParam(c);
    const { id } = await readJson(c, stopByStaffInput);
    return change(c, async (act) => {
      const { repeat } = await stopByStaff(act, guestId, id);
      return { repeat, record: guestId, body: { guest: await viewOf(act, guestId) } };
    });
  });

  /** The two codes in the address of the guest's own page. */
  app.post('/guests/:id/link', mayServe, async (c) => {
    const guestId = idParam(c);
    const link = await look(c, async ({ tx, session }) => {
      const guest = await findGuest({ tx, session }, { guestId });
      if (guest === undefined) throw new AppError('NOT_FOUND');
      const [place] = await codesForPlaces(tx, session, [session.tenantId]);
      if (place === undefined) throw new AppError('CONFLICT');
      return { place: place.code, guest: guest.code };
    });
    return c.json(link);
  });

  /** Who stopped here, the newest first. Somebody who agreed again since is left out. */
  app.get('/stopped', mayServe, async (c) => {
    const { after, limit } = pageOf(c);
    return c.json(
      await look(c, async (act) => {
        const { tenantId } = act.session;
        const { rows: found } = await act.tx.execute<{
          id: string;
          guest_id: string;
          by_whom: 'guest' | 'staff';
          at: string;
        }>(sql`
          SELECT s.id, s.guest_id, s.by_whom, to_json(s.stopped_at) #>> '{}' AS at
            FROM dk_follow_ups_stops s
           WHERE s.tenant_id = ${tenantId}
             AND NOT EXISTS (SELECT 1 FROM dk_follow_ups_stops n
                              WHERE n.tenant_id = s.tenant_id AND n.guest_id = s.guest_id
                                AND (n.created_at, n.id) > (s.created_at, s.id))
             ${
               after === undefined
                 ? sql``
                 : sql`AND (s.created_at, s.id) < (SELECT p.created_at, p.id FROM dk_follow_ups_stops p
                        WHERE p.tenant_id = ${tenantId} AND p.id = ${after})`
             }
           ORDER BY s.created_at DESC, s.id DESC LIMIT ${limit + 1}`);
        const { rows, next } = toPage(found, limit);
        const guests =
          rows.length === 0
            ? []
            : await act.tx
                .select()
                .from(t.guests)
                .where(
                  and(
                    eq(t.guests.tenantId, tenantId),
                    inArray(
                      t.guests.id,
                      rows.map((r) => r.guest_id),
                    ),
                  ),
                );
        const views = new Map((await viewGuests(act, guests)).map((g) => [g.guestId, g]));
        return {
          stopped: rows.flatMap((r) => {
            const guest = views.get(r.guest_id);
            return guest === undefined || guest.deleted || guest.messages === 'yes'
              ? []
              : [
                  {
                    ...{ guestId: r.guest_id, name: guest.name, by: r.by_whom },
                    at: new Date(r.at).toISOString(),
                  },
                ];
          }),
          next,
        };
      }),
    );
  });

  /** Guests from a file, each saved by itself, so that one wrong row does not undo the others. */
  app.post('/upload', mayManage, async (c) => {
    const { rows, outletId } = await readJson(c, uploadInput);
    const counts = { added: 0, known: 0, stopped: 0, failed: 0 };
    for (const row of rows) {
      try {
        counts[await inOne(c, (act) => takeRow(act, row, outletId))] += 1;
      } catch (err) {
        // Deleted since it was first sent, or an id that stands for somebody else. Trouble with the
        // server is not about this row: the whole part is sent again, which is safe.
        if (!(err instanceof AppError) || !['NOT_FOUND', 'CONFLICT'].includes(err.code)) throw err;
        counts.failed += 1;
      }
    }
    tellScreens(deps.getSession(c), followUpsManifest, rows[0]?.id ?? '');
    return c.json(counts);
  });

  // What guests said, and what came of it

  app.get('/feedback', mayManage, async (c) => {
    const { after, limit } = pageOf(c);
    return c.json(
      await look(c, async (act) => {
        const { tenantId } = act.session;
        const f = t.feedback;
        const mine = eq(f.tenantId, tenantId);
        const found = await act.tx
          .select()
          .from(f)
          .where(
            and(
              mine,
              after === undefined
                ? undefined
                : sql`(${f.createdAt}, ${f.id}) < (SELECT p.created_at, p.id FROM dk_follow_ups_feedback p
                        WHERE p.tenant_id = ${tenantId} AND p.id = ${after})`,
            ),
          )
          .orderBy(desc(f.createdAt), desc(f.id))
          .limit(limit + 1);
        const { rows, next } = toPage(found, limit);
        const people = new Map(
          (await getCustomers(act.tx, tenantId, [...new Set(rows.map((r) => r.customerId))])).map(
            (p) => [p.id, p],
          ),
        );
        const byRating = await act.tx
          .select({ rating: f.rating, n: sql<number>`count(*)::int` })
          .from(f)
          .where(mine)
          .groupBy(f.rating);
        return {
          feedback: rows.map((r) => ({
            ...{ id: r.id, guestId: r.guestId, rating: r.rating, comment: r.comment },
            name: people.get(r.customerId)?.name ?? null,
            at: r.createdAt.toISOString(),
            seen: r.seenAt !== null,
          })),
          /** How many gave 1, 2, 3, 4 and 5. */
          ratings: [1, 2, 3, 4, 5].map((n) => byRating.find((b) => b.rating === n)?.n ?? 0),
          unseen: await act.tx.$count(f, and(mine, isNull(f.seenAt))),
          next,
        };
      }),
    );
  });

  app.post('/feedback/:id/seen', mayManage, async (c) => {
    const feedbackId = idParam(c);
    return change(c, async (act) => {
      const f = t.feedback;
      const mine = and(eq(f.tenantId, act.session.tenantId), eq(f.id, feedbackId));
      const [found] = await act.tx.select({ seenAt: f.seenAt }).from(f).where(mine);
      if (found === undefined) throw new AppError('NOT_FOUND');
      if (found.seenAt === null) {
        await act.tx
          .update(f)
          .set({ seenAt: act.at, seenBy: act.staffId })
          .where(and(mine, isNull(f.seenAt)));
      }
      return { repeat: found.seenAt !== null, record: feedbackId, body: { ok: true } };
    });
  });

  app.get('/results', mayManage, async (c) => {
    const { days } = queryOf(c, daysQuery);
    return c.json({ results: await look(c, (act) => resultsOf(act, Number(days))) });
  });
}

export function createFollowUpsDock({
  now = () => new Date(),
  whatsApp = NO_WHATSAPP,
  answer = NO_ANSWERS,
}: FollowUpsOptions = {}) {
  return defineDock({
    manifest: followUpsManifest,
    registerRoutes: (app, deps) => registerRoutes(app, deps, { now, whatsApp, answer }),
    registerPublicRoutes: (app, deps) =>
      registerFollowUpsPublicRoutes(app, deps, { now, whatsApp }),
    registerDinerRoutes: (app, deps) => registerFollowUpsDinerRoutes(app, deps, now),
    onTick: ({ tx, session, now: at }) => forgetOldReplies({ tx, session, at }),
    /** A message that is due is not open work: switched off, it is simply not sent. */
    openItems: async () => [],
    // Whoever wants no more messages can always say so, and what was opened can be decided.
    whenReadOnly: {
      finishes: ['POST /stop', 'POST /guests/:id/stop', 'POST /messages/:id/done'],
      publicPages: ['GET /guests/:guest'],
    },
  });
}

export const followUpsDock = createFollowUpsDock();
