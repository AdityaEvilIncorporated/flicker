import { createHmac } from 'node:crypto';
import { control, type Database, type TenantSession, type Tx } from '@flicker/db';
import {
  asksToStop,
  assist,
  doneOf,
  findOwnMessage,
  noteReply,
  noteSaid,
  noteReport,
  noteStop,
  openChat,
  sendDue,
  startCodeIn,
  TEXT_KEYS,
  type Answered,
  type AnswerGuest,
  type Outbox,
  type WhatsAppFor,
} from '@flicker/dock-follow-ups';
import { menuCalls, rewardsCalls } from '@flicker/schemas';
import { AppError, type SafeLogger } from '@flicker/station';
import type { CallDock } from '@flicker/station/events';
import { and, asc, desc, eq, gt, sql } from 'drizzle-orm';
import { aboutCode, GUEST_STOPPED, MetaError, type Answer, type MetaService } from './meta';
import type { Heard, Incoming } from './messages';

const { tenants, whatsappNumber: w, whatsappChats: h, whatsappCounts: n } = control;

const MINUTE = 60_000;
/** After WhatsApp refused one for a reason that is ours and not the guest's. */
const PAUSE_MS = 60 * MINUTE;
const CHECK_WAITING_MS = 30 * MINUTE;
const CHECK_READY_MS = 24 * 60 * MINUTE;
/** Our answers to one guest in an hour. Another program at the other end would never stop. */
const ANSWERS_AN_HOUR = 8;
/** Meta shows at most three buttons. */
const CHOICES = 3;

/** The first day of the month in India, when the count starts again. */
export const monthOf = (at: Date) =>
  `${new Date(at.getTime() + 330 * MINUTE).toISOString().slice(0, 7)}-01`;

export interface WhatsAppDesk {
  readonly meta: MetaService;
  readonly view: WhatsAppFor;
  /** What staff of one restaurant wrote to a guest. */
  readonly answer: AnswerGuest;
  /** What Meta told us. Safe to do again, and throws when something could not be kept. */
  heard(news: Heard): Promise<void>;
  /** Asks Meta how our number is, when it is time, and sets up what is missing there. */
  check(): Promise<void>;
  whoMaySend(): Promise<string[]>;
  /** Sends what is due for one restaurant. */
  work(tenantId: string, mayGoOn?: () => boolean): Promise<void>;
}

export interface DeskOptions {
  /** `flicker_jobs` on the control database. */
  readonly jobs: Database;
  /** `flicker_app` on the same one, for the name of a restaurant. */
  readonly control: Database;
  readonly dataDb: Database;
  readonly meta: MetaService;
  /** Hides the numbers of guests in the control database. 64 hex letters. */
  readonly guestKey: string;
  /** The diner app's address. */
  readonly links: string;
  /**
   * Undefined when the restaurant has the feature off. Else how the dock asks others, with their
   * switches as they are now. `dataDb` must be one that allows it (`oneTransactionAtATime`).
   */
  readonly dockOf: (tenantId: string) => Promise<((tx: Tx) => CallDock) | undefined>;
  readonly logger: SafeLogger;
  readonly now?: () => Date;
}

const WORDS = {
  nobody:
    'Hello. To get messages from a restaurant here, scan the code at its table or counter and tap "Get messages on WhatsApp".',
  notHere: 'This restaurant does not send messages here now.',
  oldCode: 'This code does not work any more. Please scan the one at the restaurant again.',
  started: (restaurant: string, link: string) =>
    `You will get messages from ${restaurant} here, such as a thank-you or a birthday wish. To end them, answer STOP.\n\nYour page, to add your birthday or say how it was: ${link}`,
  stoppedOne: (restaurant: string) => `You will get no more messages from ${restaurant} here.`,
  stoppedAll:
    'You will get no more messages here, from any restaurant. To hear from one again, scan its code.',
  which: 'Several restaurants write to you here. Which one is this for?',
  chosen: (restaurant: string) =>
    `This is now your chat with ${restaurant}. Please write it again.`,
};
const STOP_ALL = 'stop-all';
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** What a button of ours carries: `stop:<message>`, `to:<restaurant>`. */
function readButton(button: string | undefined): { what: 'stop' | 'to'; id: string } | undefined {
  const [what, id = ''] = (button ?? '').split(':');
  return (what === 'stop' || what === 'to') && UUID.test(id) ? { what, id } : undefined;
}

interface Chat {
  readonly tenantId: string;
  readonly openedAt: Date;
  readonly writtenAt: Date | null;
}

/**
 * One WhatsApp number for all restaurants. Which restaurant a guest's message is for is decided here,
 * among those whose chat that guest has opened, and it is kept only there. So no restaurant ever sees
 * what was written to another, or that a guest writes to others at all.
 */
export function createWhatsAppDesk({
  jobs,
  control: controlDb,
  dataDb,
  meta,
  guestKey,
  links,
  dockOf,
  logger,
  now = () => new Date(),
}: DeskOptions): WhatsAppDesk {
  if (!/^[0-9a-f]{64}$/i.test(guestKey)) throw new Error('The key has the wrong form');
  const key = Buffer.from(guestKey, 'hex');
  const keyed = (what: string) => createHmac('sha256', key).update(what).digest();
  const guestOf = (phone: string) => keyed(`guest:${phone}`).toString('hex');
  const later = (ms: number) => new Date(now().getTime() + ms);
  const inOne = <T>(tenantId: string, work: (tx: Tx) => Promise<T>) =>
    jobs.withTenant({ tenantId }, work);

  // Our number

  const readNumber = async () => {
    const [row] = await jobs.withoutTenant((tx) => tx.select().from(w));
    if (row === undefined) throw new Error('The row for the number is missing');
    if (row.numberId === meta.numberId) return row;
    // Another number was set since. What we know is about the one before.
    return {
      ...{ ...row, phone: null, name: null, problem: null, texts: {}, checkAt: new Date(0) },
      ...{ pausedUntil: null, pausedFor: null },
    };
  };
  const save = (changes: Partial<typeof w.$inferInsert>) =>
    jobs.withoutTenant(async (tx) => {
      await tx
        .update(w)
        .set({ ...changes, updatedAt: now() })
        .where(eq(w.one, true));
    });
  const pause = async (problem: string) => {
    logger.warn('whatsapp.paused');
    await save({ pausedUntil: later(PAUSE_MS), pausedFor: problem });
  };

  async function check(): Promise<void> {
    const before = await readNumber();
    if (before.checkAt > now()) return;
    const isOther = before.numberId !== meta.numberId;
    try {
      const { phone, name, registered } = await meta.number();
      await meta.subscribe();
      if (!registered) {
        // Always the same one, so it never has to be kept.
        const pin = String(keyed('pin').readUInt32BE() % 1_000_000).padStart(6, '0');
        await meta.register(pin);
      }
      const texts = { ...(await meta.texts()) };
      for (const key of TEXT_KEYS) {
        texts[key] ??= await meta.addText(key).catch((err: unknown) => {
          if (err instanceof MetaError && ['text', 'guest'].includes(err.about)) return 'refused';
          throw err;
        });
      }
      const waits = TEXT_KEYS.some((key) => texts[key] !== 'approved');
      const checkAt = later(waits ? CHECK_WAITING_MS : CHECK_READY_MS);
      const { numberId } = meta;
      await save({
        ...{ numberId, phone, name, texts, checkAt, problem: null },
        // A pause for the number before is none for this one.
        ...(isOther ? { pausedUntil: null, pausedFor: null } : {}),
      });
    } catch (err) {
      if (!(err instanceof MetaError)) throw err;
      // No answer says nothing about the number, so what is known stays.
      const problem = err.about === 'account' ? err.problem : 'number';
      await save({
        checkAt: later(CHECK_WAITING_MS),
        ...(err.about === 'unknown' ? {} : { problem }),
      });
      logger.warn('whatsapp.check_failed');
    }
  }

  // One restaurant

  const nameOf = (tenantId: string) =>
    controlDb.withTenant({ tenantId }, async (tx) => {
      const [row] = await tx
        .select({ name: tenants.name, status: tenants.status, limit: tenants.whatsappLimit })
        .from(tenants)
        .where(eq(tenants.id, tenantId));
      return row;
    });

  /** Counts one more in this month, before it leaves. False when the limit is reached. */
  const reserve = (tenantId: string, month: string) =>
    inOne(tenantId, async (tx) => {
      // The row is locked until this is saved, so two at once cannot both take the last one.
      const { rowCount } = await tx.execute(sql`
        INSERT INTO whatsapp_counts AS c (tenant_id, month, sent)
        SELECT t.id, ${month}::date, 1 FROM tenants t
         WHERE t.id = ${tenantId} AND t.whatsapp_limit > 0
        ON CONFLICT (tenant_id, month) DO UPDATE SET sent = c.sent + 1
         WHERE c.sent < (SELECT t.whatsapp_limit FROM tenants t WHERE t.id = ${tenantId})`);
      return rowCount === 1;
    });
  const giveBack = (tenantId: string, month: string) =>
    inOne(tenantId, async (tx) => {
      await tx
        .update(n)
        .set({ sent: sql`greatest(${n.sent} - 1, 0)` })
        .where(and(eq(n.tenantId, tenantId), eq(n.month, month)));
    });

  const view: WhatsAppFor = async (tenantId) => {
    const at = now();
    const number = await readNumber();
    const { limit, sent } = await inOne(tenantId, async (tx) => {
      const [tenant] = await tx
        .select({ limit: tenants.whatsappLimit })
        .from(tenants)
        .where(eq(tenants.id, tenantId));
      const [count] = await tx
        .select({ sent: n.sent })
        .from(n)
        .where(and(eq(n.tenantId, tenantId), eq(n.month, monthOf(at))));
      return { limit: tenant?.limit ?? 0, sent: count?.sent ?? 0 };
    });
    return {
      ...{ phone: number.phone, name: number.name, limit, sent, texts: number.texts },
      stuck: number.problem !== null || (number.pausedUntil !== null && number.pausedUntil > at),
    };
  };

  const answerFrom = async (
    numberId: string,
    tenantId: string,
    phone: string,
    { words, list = [] }: { words: string; list?: Answer['list'] },
  ): Promise<Answered> => {
    const no = (problem: string, mayHaveGone = false) =>
      ({ ok: false, problem, mayHaveGone }) as const;
    const tenant = await nameOf(tenantId);
    if (tenant?.status !== 'active' || tenant.limit === 0) return no('off');
    const month = monthOf(now());
    if (!(await reserve(tenantId, month))) return no('limit');
    try {
      // Others write from the same number, so each answer says whose it is.
      const text = `*${tenant.name.replaceAll('*', '')}*\n${words}`;
      const id = await meta.answer(numberId, phone, { text, list });
      await wrote(tenantId, phone);
      return { ok: true, id };
    } catch (err) {
      if (!(err instanceof MetaError)) throw err;
      if (err.about === 'unknown') return no(err.problem, true);
      await giveBack(tenantId, month);
      return no(err.problem);
    }
  };

  const answer: AnswerGuest = (tenantId, phone, words) =>
    answerFrom(meta.numberId, tenantId, phone, { words });

  // Chats

  /** The newest first. */
  const chatsOf = (phone: string): Promise<Chat[]> =>
    jobs.withoutTenant((tx) =>
      tx
        .select({ tenantId: h.tenantId, openedAt: h.openedAt, writtenAt: h.writtenAt })
        .from(h)
        .where(eq(h.guest, guestOf(phone)))
        .orderBy(desc(h.openedAt), asc(h.tenantId)),
    );
  const open = (tenantId: string, phone: string, at: Date) =>
    inOne(tenantId, async (tx) => {
      await tx
        .insert(h)
        .values({ tenantId, guest: guestOf(phone), openedAt: at })
        .onConflictDoUpdate({
          target: [h.tenantId, h.guest],
          set: { openedAt: sql`greatest(${h.openedAt}, excluded.opened_at)` },
        });
    });
  const wrote = (tenantId: string, phone: string) =>
    inOne(tenantId, async (tx) => {
      await tx
        .update(h)
        .set({ writtenAt: now() })
        .where(and(eq(h.tenantId, tenantId), eq(h.guest, guestOf(phone))));
    });
  const forget = (tenantId: string, phone: string) =>
    inOne(tenantId, async (tx) => {
      await tx.delete(h).where(and(eq(h.tenantId, tenantId), eq(h.guest, guestOf(phone))));
    });

  const answered = new Map<string, number[]>();
  /** What we say by ourselves. It may fail: what the guest asked for is done already. */
  async function say({ phone, numberId }: Incoming, answer: Answer): Promise<void> {
    const at = now().getTime();
    for (const [guest, times] of answered) {
      if ((times.at(-1) ?? 0) < at - 60 * MINUTE) answered.delete(guest);
    }
    const guest = guestOf(phone);
    const before = (answered.get(guest) ?? []).filter((t) => t > at - 60 * MINUTE);
    if (before.length >= ANSWERS_AN_HOUR) return;
    answered.set(guest, [...before, at]);
    try {
      await meta.answer(numberId, phone, answer);
    } catch (err) {
      if (!(err instanceof MetaError)) throw err;
      logger.warn('whatsapp.answer_failed');
    }
  }

  /** The first message, with the code from a restaurant's page. */
  async function begin(message: Incoming, code: string): Promise<void> {
    const { phone, at, providerId, body } = message;
    const place = await dataDb.findPublicPlace(code);
    if (place === undefined) return say(message, { text: WORDS.oldCode });
    const { tenantId, outletId } = place;
    const tenant = await nameOf(tenantId);
    if (
      tenant?.status !== 'active' ||
      tenant.limit === 0 ||
      (await dockOf(tenantId)) === undefined
    ) {
      return say(message, { text: WORDS.notHere });
    }
    await open(tenantId, phone, at);
    const { isNew, page } = await openChat(
      dataDb,
      { tenantId },
      { providerId, phone, body, at, outletId },
      now(),
    );
    // Our answer is a message too, and has its price.
    if (!isNew || !(await reserve(tenantId, monthOf(now())))) return;
    await say(message, { text: WORDS.started(tenant.name, `${links}/api/m/${page}`) });
  }

  async function stopAll(message: Incoming, chats: readonly Chat[]): Promise<void> {
    // Told again later, it is not about a chat that was opened after it.
    for (const { tenantId } of chats.filter((c) => c.openedAt <= message.at)) {
      await noteStop(dataDb, { tenantId }, { phone: message.phone, reply: message }, now());
    }
    await say(message, { text: WORDS.stoppedAll });
  }

  /** Whose message of ours it is, among the restaurants whose chat this guest opened. */
  async function ownerOf(
    phone: string,
    chats: readonly Chat[],
    which: { providerId: string } | { messageId: string },
  ): Promise<string | undefined> {
    for (const { tenantId } of chats) {
      if (await findOwnMessage(dataDb, { tenantId }, { phone, ...which })) return tenantId;
    }
    return undefined;
  }

  /** What the restaurant lets us answer by ourselves. The message is kept already, so staff see it too. */
  async function reply(tenantId: string, message: Incoming, tapped?: string): Promise<void> {
    const tenant = await nameOf(tenantId);
    if (tenant?.status !== 'active' || tenant.limit === 0) return;
    const callsIn = await dockOf(tenantId);
    if (callsIn === undefined) return;
    const session = { tenantId };
    const said = await assist(
      dataDb,
      session,
      { ...message, tapped },
      {
        ...{ links, now: now() },
        hasMenu: async (tx) =>
          (await callsIn(tx)('menu', menuCalls).readMenu({ channel: 'dine_in' })).ok,
      },
    );
    if (said === undefined) return;
    const list = said.choices.map(({ key, title }) => ({ id: `ask:${tenantId}:${key}`, title }));
    // Outside any transaction (L-067).
    const done = await answerFrom(message.numberId, tenantId, message.phone, {
      ...{ words: said.words, list },
    });
    await noteSaid(dataDb, session, said.id, doneOf(done));
  }

  async function take(message: Incoming): Promise<void> {
    const { phone, body, button } = message;
    const code = message.kind === 'text' ? startCodeIn(body ?? '') : undefined;
    if (code !== undefined) return begin(message, code);
    const chats = await chatsOf(phone);
    if (chats.length === 0) return say(message, { text: WORDS.nobody });
    const tapped = readButton(button);

    const [, asked = '', topic] = /^ask:([^:]+):([a-z0-9-]{1,40})$/.exec(button ?? '') ?? [];
    if (topic !== undefined) {
      if (!chats.some((c) => c.tenantId === asked)) return;
      // What they write next is for this one too.
      await open(asked, phone, message.at);
      const kept = await noteReply(dataDb, { tenantId: asked }, message, now());
      if (kept === 'gone') await forget(asked, phone);
      else if (kept === 'kept') await reply(asked, message, topic);
      return;
    }

    if (tapped?.what === 'stop') {
      const tenantId = await ownerOf(phone, chats, { messageId: tapped.id });
      // We cannot tell whose it was, so it is everybody's.
      if (tenantId === undefined) return stopAll(message, chats);
      await noteStop(dataDb, { tenantId }, { phone, reply: message }, now());
      const name = (await nameOf(tenantId))?.name ?? '';
      return say(message, {
        text: WORDS.stoppedOne(name),
        ...(chats.length > 1 ? { buttons: [{ id: STOP_ALL, title: 'Stop all others' }] } : {}),
      });
    }
    if (button === STOP_ALL || (body !== undefined && asksToStop(body))) {
      return stopAll(message, chats);
    }
    if (tapped?.what === 'to') {
      const chosen = chats.find((c) => c.tenantId === tapped.id);
      if (chosen === undefined) return;
      await open(chosen.tenantId, phone, message.at);
      return say(message, { text: WORDS.chosen((await nameOf(chosen.tenantId))?.name ?? '') });
    }

    const answers =
      message.answers === undefined
        ? undefined
        : await ownerOf(phone, chats, { providerId: message.answers });
    const [newest] = chats;
    const tenantId = answers ?? newest?.tenantId;
    if (tenantId === undefined || newest === undefined) return;
    // Another restaurant wrote after this chat was opened, so the guest may mean that one.
    const isUnclear =
      answers === undefined &&
      chats.some(
        (c) =>
          c.tenantId !== newest.tenantId && c.writtenAt !== null && c.writtenAt > newest.openedAt,
      );
    if (isUnclear) {
      // Nobody gets it, and we do not keep it.
      const some = chats.slice(0, CHOICES);
      const buttons = [];
      for (const c of some) {
        const name = (await nameOf(c.tenantId))?.name;
        if (name !== undefined) buttons.push({ id: `to:${c.tenantId}`, title: name });
      }
      return say(message, { text: WORDS.which, buttons });
    }
    const kept = await noteReply(dataDb, { tenantId }, message, now());
    if (kept === 'gone') await forget(tenantId, phone);
    else if (kept === 'kept') await reply(tenantId, message);
  }

  return {
    ...{ meta, view, check, answer },

    async heard({ reports, replies, stops, changed }) {
      let trouble: unknown;
      /** One that cannot be kept must not hold up the others. */
      const each = async <T>(all: readonly T[], work: (one: T) => Promise<unknown>) => {
        for (const one of all) {
          try {
            await work(one);
          } catch (err) {
            // Deleted in the same moment.
            if (err instanceof AppError && err.code === 'NOT_FOUND') continue;
            trouble = err;
          }
        }
      };
      // First whoever wants no more messages.
      const stopEverywhere = async (phone: string) => {
        for (const { tenantId } of await chatsOf(phone)) {
          await noteStop(dataDb, { tenantId }, { phone }, now());
        }
      };
      await each(stops, stopEverywhere);
      await each(replies, take);
      await each(reports, async ({ code, ...one }) => {
        // Ours bring back whose they are. Our answers to guests do not, and nobody waits for those.
        const [tenantId, messageId] = one.messageId?.split(':') ?? [];
        if (tenantId === undefined || messageId === undefined) return;
        const found = code === undefined ? undefined : aboutCode(code);
        const session: TenantSession = { tenantId };
        const known = await noteReport(
          dataDb,
          session,
          {
            ...{ ...one, messageId, stopped: code === GUEST_STOPPED },
            ...(found !== undefined ? { problem: found.problem } : {}),
          },
          now(),
        );
        if (known && found?.about === 'account') await pause(found.problem);
      });
      if (changed) {
        try {
          await save({ checkAt: now() });
        } catch (err) {
          trouble = err;
        }
      }
      if (trouble !== undefined) throw trouble;
    },

    async whoMaySend() {
      const { phone, problem, pausedUntil } = await readNumber();
      if (phone === null || problem !== null) return [];
      if (pausedUntil !== null && pausedUntil > now()) return [];
      const rows = await jobs.withoutTenant((tx) =>
        tx
          .select({ id: tenants.id })
          .from(tenants)
          .where(and(eq(tenants.status, 'active'), gt(tenants.whatsappLimit, 0))),
      );
      return rows.map((one) => one.id);
    },

    async work(tenantId, mayGoOn = () => true) {
      const number = await readNumber();
      // Refused for another restaurant a moment ago.
      if (number.pausedUntil !== null && number.pausedUntil > now()) return;
      const tenant = await nameOf(tenantId);
      if (tenant === undefined || tenant.limit === 0) return;
      const callsIn = await dockOf(tenantId);
      if (callsIn === undefined) return;
      const month = monthOf(now());
      const outbox: Outbox = {
        restaurant: tenant.name,
        texts: TEXT_KEYS.filter((key) => number.texts[key] === 'approved'),
        reserve: () => reserve(tenantId, month),
        giveBack: () => giveBack(tenantId, month),
        async send(message) {
          const answer = await meta.send({ ...message, about: `${tenantId}:${message.id}` });
          if (answer.ok) await wrote(tenantId, message.to);
          return answer;
        },
      };
      const session = { tenantId };
      const result = await sendDue({
        ...{ dataDb, session, outbox, now, mayGoOn },
        rewards: (tx) => callsIn(tx)('rewards', rewardsCalls),
      });
      if (result.account !== undefined) await pause(result.account);
      else if (result.sent > 0 && number.pausedFor !== null) {
        await save({ pausedUntil: null, pausedFor: null });
      }
      if (result.texts.length > 0) {
        const broken = Object.fromEntries(result.texts.map((key) => [key, 'refused' as const]));
        // Asked again later, as WhatsApp can open a text again.
        await save({ texts: { ...number.texts, ...broken }, checkAt: later(PAUSE_MS) });
      }
    },
  };
}
