import type { Database, TenantSession } from '@flicker/db';
import { findCustomerByPhone, stopMessagesFromGuest } from '@flicker/station/customers';
import { tellScreens } from '@flicker/station/live';
import { and, eq, isNull, lt, or, sql } from 'drizzle-orm';
import { STOP_BUTTON } from '../automatic';
import * as t from '../db/schema';
import { followUpsManifest } from '../manifest';
import { RESULT_DAYS } from '../rules';
import { findGuest, lastMessage, type Act, type Ask, type Message } from './store';

/**
 * What WhatsApp tells about one restaurant's number. The server has checked that it is from WhatsApp,
 * and taken the restaurant from the number. Everything can come twice, late and in any order.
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
  /** With `+`. WhatsApp can leave it out for a guest who goes by a name. */
  readonly phone?: string | undefined;
  /** Which of our messages it answers. */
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
            or(
              eq(m.providerId, providerId),
              and(eq(m.id, messageId), isNull(m.providerId)),
            ),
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

/**
 * Keeps what somebody wrote, and honours a stop in the same step: when it is kept, they are stopped.
 * `unmatched`: they asked to stop and we cannot tell who they are.
 */
export function noteReply(
  dataDb: Database,
  session: TenantSession,
  reply: Reply,
  now = new Date(),
): Promise<'kept' | 'known' | 'unmatched'> {
  return dataDb.withTenant(session, async (tx) => {
    const act = actAt(tx, session, now);
    const { tenantId } = session;
    const message = await messageOf(act, reply.answers);
    const customerId =
      (reply.phone === undefined ? undefined : await findCustomerByPhone(tx, tenantId, reply.phone)) ??
      (message === undefined
        ? undefined
        : (await findGuest(act, { guestId: message.guestId }))?.customerId);
    const body = reply.body?.trim().slice(0, 4096).trim();
    const isStop = body !== undefined && asksToStop(body);
    const id = crypto.randomUUID();
    const added = await tx
      .insert(t.replies)
      .values({
        ...{ tenantId, id, providerId: reply.providerId, kind: reply.kind, isStop },
        customerId: customerId ?? null,
        phone: customerId === undefined ? (reply.phone ?? null) : null,
        messageId: message?.id ?? null,
        body: body === undefined || body === '' ? null : body,
        receivedAt: reply.at,
      })
      .onConflictDoNothing()
      .returning({ id: t.replies.id });
    if (added.length === 0) return 'known';
    if (isStop && customerId !== undefined) await stopCustomer(act, customerId);
    tellScreens(session, followUpsManifest, id);
    return isStop && customerId === undefined && reply.phone === undefined ? 'unmatched' : 'kept';
  });
}

/** Somebody switched these messages off in WhatsApp itself. */
export function noteStop(
  dataDb: Database,
  session: TenantSession,
  phone: string,
  now = new Date(),
): Promise<void> {
  return dataDb.withTenant(session, async (tx) => {
    const customerId = await findCustomerByPhone(tx, session.tenantId, phone);
    if (customerId === undefined) return;
    await stopCustomer(actAt(tx, session, now), customerId);
    tellScreens(session, followUpsManifest, customerId);
  });
}

/** Empties what was written long ago. The server calls it often, and it has little to do. */
export async function forgetOldReplies({ tx, session, at }: Pick<Act, 'tx' | 'session' | 'at'>) {
  const r = t.replies;
  await tx
    .update(r)
    .set({ phone: null, body: null })
    .where(
      and(
        eq(r.tenantId, session.tenantId),
        sql`(${r.body} IS NOT NULL OR ${r.phone} IS NOT NULL)`,
        lt(r.receivedAt, new Date(at.getTime() - REPLY_DAYS * 86_400_000)),
      ),
    );
}
