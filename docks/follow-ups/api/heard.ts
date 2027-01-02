import type { Database, TenantSession } from '@flicker/db';
import { AppError } from '@flicker/station';
import {
  addCustomerFromDiner,
  agreeFromGuest,
  findCustomerByPhone,
  holdCustomer,
  saidNoAfter,
  stopMessagesFromGuest,
} from '@flicker/station/customers';
import { tellScreens } from '@flicker/station/live';
import { codesForPlaces } from '@flicker/station/public';
import { and, eq, gt, isNotNull, isNull, lt, or } from 'drizzle-orm';
import { STOP_BUTTON } from '../automatic';
import * as t from '../db/schema';
import { followUpsManifest } from '../manifest';
import { RESULT_DAYS } from '../rules';
import {
  findGuest,
  joinAndLock,
  lastMessage,
  noteVisit,
  type Act,
  type Ask,
  type Message,
} from './store';

/**
 * What WhatsApp tells, for one restaurant. All of them share one number. The server has checked that it
 * is from WhatsApp, and worked out which restaurant it is for (apps/api/src/whatsapp/desk.ts): only one
 * whose chat this guest opened. Everything can come twice, late and in any order.
 */

/** What is answered is emptied after this many days. */
export const REPLY_DAYS = 180;

export interface Report {
  readonly providerId: string;
  /** Ours, if the report brings it back. */
  readonly messageId?: string | undefined;
  readonly state: 'delivered' | 'read' | 'failed';
  readonly at: Date;
  /** For one that failed: a code, never words. */
  readonly problem?: string | undefined;
  /** The guest told WhatsApp that they want none of these. */
  readonly stopped?: boolean | undefined;
}
export interface Reply {
  readonly providerId: string;
  readonly phone: string;
  /** WhatsApp's id of the message of ours that it answers. */
  readonly answers?: string | undefined;
  readonly kind: 'text' | 'button' | 'other';
  readonly body?: string | undefined;
  readonly at: Date;
}

/** Whole answers that ask for no more messages, in small letters and without signs. */
const STOPS = new Set([
  ...['stop', 'unsubscribe', 'opt out', 'optout', 'end', 'quit', 'cancel', 'remove me'],
  ...['band karo', 'band kar do', 'band kare', 'band karen', 'bandh karo', 'roko', 'mat bhejo'],
  ...['message mat bhejo', 'msg mat bhejo', 'mat bhejiye', 'no more messages', 'dont message me'],
  ...['बंद करो', 'बंद करें', 'बंद कर दो', 'बन्द करो', 'रोको', 'रोकें', 'स्टॉप', 'मत भेजो'],
  ...['मैसेज मत भेजो', 'बंद करा', 'थांबवा', 'બંધ કરો', 'বন্ধ করুন', 'বন্ধ করো'],
  ...['நிறுத்து', 'நிறுத்தவும்', 'ఆపండి', 'ఆపు', 'ನಿಲ್ಲಿಸಿ', 'നിർത്തുക', 'ਬੰਦ ਕਰੋ'],
]);
/** In a short answer these are enough, such as "please stop this". Better one stop too many. */
const STOP_WORDS = new Set(['stop', 'unsubscribe', 'स्टॉप']);
const SHORT = 5;

export function asksToStop(body: string): boolean {
  const words = body
    .normalize('NFC')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim();
  if (STOPS.has(words) || words === STOP_BUTTON.toLowerCase()) return true;
  const each = words.split(' ');
  return each.length <= SHORT && each.some((word) => STOP_WORDS.has(word));
}

async function messageOf(
  { tx, session }: Ask,
  providerId: string | undefined,
  messageId?: string,
): Promise<Message | undefined> {
  const m = t.messages;
  if (providerId === undefined) return undefined;
  const [row] = await tx
    .select()
    .from(m)
    .where(
      and(
        ...[eq(m.tenantId, session.tenantId), eq(m.way, 'automatic')],
        messageId === undefined
          ? eq(m.providerId, providerId)
          : // The report can be faster than our own note of WhatsApp's id, and that note can be lost.
            or(eq(m.providerId, providerId), and(eq(m.id, messageId), isNull(m.providerId))),
      ),
    )
    .limit(1);
  return row;
}

/** The guest wants no more. The same answer again changes nothing. */
async function stopCustomer(act: Act, customerId: string): Promise<void> {
  const { tx, session } = act;
  const id = crypto.randomUUID();
  const { stopped } = await stopMessagesFromGuest(tx, session.tenantId, { id, customerId });
  if (!stopped) return;
  const guest = await findGuest(act, { customerId });
  if (guest === undefined) return;
  await tx.insert(t.stops).values({
    ...{ tenantId: session.tenantId, id, guestId: guest.id, byWhom: 'guest' },
    messageId: await lastMessage(act, guest.id, RESULT_DAYS),
    stoppedAt: act.at,
  });
}

const actAt = (tx: Act['tx'], session: TenantSession, at: Date): Act => ({
  ...{ tx, session, at, staffId: null, deviceId: null },
});

/** A start that was told late must not undo a stop after it, also if staff saved a yes since. */
async function stoppedAfter({ tx, session }: Ask, customerId: string, at: Date): Promise<boolean> {
  // WhatsApp tells whole seconds, and its clock is not ours.
  const moment = new Date(at.getTime() + 5_000);
  if (await saidNoAfter(tx, session.tenantId, customerId, moment)) return true;
  // Typed in the chat, it has a time by the same clock.
  const r = t.replies;
  const [stop] = await tx
    .select({ id: r.id })
    .from(r)
    .where(
      and(
        ...[eq(r.tenantId, session.tenantId), eq(r.customerId, customerId), eq(r.isStop, true)],
        gt(r.receivedAt, at),
      ),
    )
    .limit(1);
  return stop !== undefined;
}

/** False when it is about none of our messages, such as one that somebody sent from the app. */
export function noteReport(
  dataDb: Database,
  session: TenantSession,
  report: Report,
  now = new Date(),
): Promise<boolean> {
  return dataDb.withTenant(session, async (tx) => {
    const act = actAt(tx, session, now);
    const message = await messageOf(act, report.providerId, report.messageId);
    if (message === undefined) return false;
    const { at, state, problem } = report;
    const changes =
      state === 'failed'
        ? message.undeliveredAt === null && message.deliveredAt === null
          ? { undeliveredAt: at, undeliveredFor: problem ?? 'unknown' }
          : undefined
        : state === 'read'
          ? { readAt: message.readAt ?? at, deliveredAt: message.deliveredAt ?? at }
          : { deliveredAt: message.deliveredAt ?? at };
    if (changes !== undefined) {
      const m = t.messages;
      await tx
        .update(m)
        .set(changes)
        .where(and(eq(m.tenantId, session.tenantId), eq(m.id, message.id)));
    }
    if (report.stopped === true) {
      const guest = await findGuest(act, { guestId: message.guestId });
      if (guest !== undefined) await stopCustomer(act, guest.customerId);
    }
    tellScreens(session, followUpsManifest, message.guestId);
    return true;
  });
}

/** Which message of this restaurant to this guest has this id, WhatsApp's or ours. */
export function findOwnMessage(
  dataDb: Database,
  session: TenantSession,
  { phone, providerId, messageId }: { phone: string; providerId?: string; messageId?: string },
): Promise<boolean> {
  return dataDb.withTenant(session, async (tx) => {
    const act = { tx, session };
    const m = t.messages;
    const which =
      messageId !== undefined
        ? eq(m.id, messageId)
        : providerId !== undefined
          ? eq(m.providerId, providerId)
          : undefined;
    if (which === undefined) return false;
    const [row] = await tx
      .select({ guestId: m.guestId })
      .from(m)
      .where(and(eq(m.tenantId, session.tenantId), which));
    const customerId = await findCustomerByPhone(tx, session.tenantId, phone);
    if (row === undefined) {
      // Or what staff answered them.
      if (providerId === undefined || customerId === undefined) return false;
      const a = t.answers;
      const mine = and(eq(a.tenantId, session.tenantId), eq(a.providerId, providerId));
      return (await tx.$count(a, and(mine, eq(a.customerId, customerId)))) > 0;
    }
    const guest = await findGuest(act, { guestId: row.guestId });
    return customerId !== undefined && guest?.customerId === customerId;
  });
}

const keep = async (
  act: Act,
  reply: Omit<Reply, 'phone' | 'kind'>,
  kept: { customerId: string; kind: 'start' | Reply['kind']; isStop: boolean },
): Promise<string | undefined> => {
  const { tx, session } = act;
  const id = crypto.randomUUID();
  const added = await tx
    .insert(t.replies)
    .values({
      ...{ tenantId: session.tenantId, id, providerId: reply.providerId, ...kept },
      messageId: (await messageOf(act, reply.answers))?.id ?? null,
      body: reply.body?.trim().slice(0, 4096).trim() || null,
      receivedAt: reply.at,
    })
    .onConflictDoNothing()
    .returning({ id: t.replies.id });
  return added[0]?.id;
};

export interface Opened {
  /** False when it was told before, or they stopped after they had written it. */
  readonly isNew: boolean;
  /** Of the guest's own page. */
  readonly page: string;
}

/**
 * The guest wrote to us with the code from this restaurant's page. That is their yes to its messages,
 * and only to this one's. It also shows that they are there, so it counts as a visit.
 */
export function openChat(
  dataDb: Database,
  session: TenantSession,
  start: Omit<Reply, 'kind'> & { readonly outletId: string | undefined },
  now = new Date(),
): Promise<Opened> {
  return dataDb.withTenant(session, async (tx) => {
    const act = actAt(tx, session, now);
    const { tenantId } = session;
    const { customerId } = await addCustomerFromDiner(tx, tenantId, {
      ...{ id: crypto.randomUUID(), phone: start.phone },
    });
    const guest = await joinAndLock(act, customerId);
    const [place] = await codesForPlaces(tx, session, [tenantId]);
    if (place === undefined) throw new AppError('CONFLICT');
    const page = `${place.code}-${guest.code}`;
    const id = await keep(act, start, { customerId, kind: 'start', isStop: false });
    if (id === undefined) return { isNew: false, page };
    if (await stoppedAfter(act, customerId, start.at)) return { isNew: false, page };
    // Also when staff saved a yes before: this one is the guest's own, from this number.
    await agreeFromGuest(tx, tenantId, { id, customerId, outletId: start.outletId });
    const g = t.guests;
    await tx
      .update(g)
      .set({ chatConsentId: id })
      .where(and(eq(g.tenantId, tenantId), eq(g.id, guest.id)));
    await noteVisit(act, guest, { id, source: 'whatsapp', visitedAt: start.at });
    tellScreens(session, followUpsManifest, guest.id);
    return { isNew: true, page };
  });
}

/** Keeps what the guest wrote to this restaurant. `gone`: it has no such customer any more. */
export function noteReply(
  dataDb: Database,
  session: TenantSession,
  reply: Reply,
  now = new Date(),
): Promise<'kept' | 'known' | 'gone'> {
  return dataDb.withTenant(session, async (tx) => {
    const act = actAt(tx, session, now);
    const customerId = await findCustomerByPhone(tx, session.tenantId, reply.phone);
    if (customerId === undefined) return 'gone';
    await holdCustomer(tx, session.tenantId, customerId);
    const id = await keep(act, reply, { customerId, kind: reply.kind, isStop: false });
    if (id === undefined) return 'known';
    tellScreens(session, followUpsManifest, id);
    return 'kept';
  });
}

/**
 * The guest wants no more messages of this restaurant. With the answer that says so, it is kept, and
 * the same one told again after a new yes changes nothing.
 */
export function noteStop(
  dataDb: Database,
  session: TenantSession,
  { phone, reply }: { readonly phone: string; readonly reply?: Omit<Reply, 'phone'> },
  now = new Date(),
): Promise<void> {
  return dataDb.withTenant(session, async (tx) => {
    const act = actAt(tx, session, now);
    const customerId = await findCustomerByPhone(tx, session.tenantId, phone);
    if (customerId === undefined) return;
    await holdCustomer(tx, session.tenantId, customerId);
    if (reply !== undefined) {
      const id = await keep(act, reply, { customerId, kind: reply.kind, isStop: true });
      if (id === undefined) return;
    }
    await stopCustomer(act, customerId);
    tellScreens(session, followUpsManifest, customerId);
  });
}

/** Empties what was written long ago. The server calls it often, and it has little to do. */
export async function forgetOldReplies({ tx, session, at }: Pick<Act, 'tx' | 'session' | 'at'>) {
  const [r, a] = [t.replies, t.answers];
  const before = new Date(at.getTime() - REPLY_DAYS * 86_400_000);
  await tx
    .update(r)
    .set({ body: null })
    .where(and(eq(r.tenantId, session.tenantId), isNotNull(r.body), lt(r.receivedAt, before)));
  await tx
    .update(a)
    .set({ body: null })
    .where(and(eq(a.tenantId, session.tenantId), isNotNull(a.body), lt(a.begunAt, before)));
}
