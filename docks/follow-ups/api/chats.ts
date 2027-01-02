import { AppError } from '@flicker/station';
import {
  getCustomers,
  holdCustomer,
  phoneForMessage,
  standingConsents,
} from '@flicker/station/customers';
import { and, desc, eq, gte, inArray, isNull, sql } from 'drizzle-orm';
import * as t from '../db/schema';
import type { MessageKind, MessageState } from '../db/schema';
import { ANSWER_HOURS } from '../rules';
import type { AnswerInput } from './input';
import { findGuest, refuse, type Act, type Ask } from './store';

/** What guests wrote to this restaurant on WhatsApp, and what it answered. */

const LISTED = 100;
const SHOWN = 60;
/** More than a person writes. A program that answers a program would never stop. */
const MOST_ANSWERS = 20;
const WINDOW_MS = ANSWER_HOURS * 3_600_000;

export interface Chat {
  readonly customerId: string;
  readonly name: string | null;
  readonly at: string;
  /** Of what the guest wrote last. Null: it was emptied, or was no text. */
  readonly words: string | null;
  readonly isStop: boolean;
  readonly unseen: number;
}

/** Everybody who wrote, the newest first. Opening the chat is no writing. */
export async function listChats({ tx, session }: Ask): Promise<{ chats: Chat[]; more: boolean }> {
  const { rows } = await tx.execute<{
    customer_id: string;
    at: string;
    body: string | null;
    is_stop: boolean;
    unseen: number;
  }>(sql`
    SELECT l.customer_id, to_json(l.received_at) #>> '{}' AS at, l.body, l.is_stop,
           (SELECT count(*) FROM dk_follow_ups_replies u
             WHERE u.tenant_id = l.tenant_id AND u.customer_id = l.customer_id
               AND u.seen_at IS NULL AND u.kind <> 'start' AND NOT u.is_stop)::int AS unseen
      FROM (SELECT DISTINCT ON (r.customer_id) r.* FROM dk_follow_ups_replies r
             WHERE r.tenant_id = ${session.tenantId} AND r.kind <> 'start'
             ORDER BY r.customer_id, r.received_at DESC, r.id DESC) l
     ORDER BY l.received_at DESC, l.id DESC LIMIT ${LISTED + 1}`);
  const some = rows.slice(0, LISTED);
  const people = new Map(
    (
      await getCustomers(
        tx,
        session.tenantId,
        some.map((r) => r.customer_id),
      )
    ).map((p) => [p.id, p]),
  );
  return {
    chats: some.flatMap((r) => {
      const person = people.get(r.customer_id);
      if (person === undefined || person.deleted) return [];
      return [
        {
          ...{ customerId: r.customer_id, name: person.name, at: new Date(r.at).toISOString() },
          ...{ words: r.body, isStop: r.is_stop, unseen: r.unseen },
        },
      ];
    }),
    more: rows.length > LISTED,
  };
}

export type Line = { readonly id: string; readonly at: string } & (
  | {
      readonly from: 'guest';
      readonly kind: 'start' | 'text' | 'button' | 'other';
      readonly words: string | null;
      readonly isStop: boolean;
    }
  | {
      readonly from: 'staff';
      /** The assistant answered, and no person. */
      readonly byItself: boolean;
      readonly words: string | null;
      readonly state: 'open' | 'sent' | 'failed';
    }
  /** One that went by itself. Its words are WhatsApp's approved ones. */
  | { readonly from: 'server'; readonly kind: MessageKind; readonly state: MessageState }
);
export interface ChatView {
  readonly customerId: string;
  readonly guestId: string | null;
  readonly name: string | null;
  readonly lines: readonly Line[];
  /** Until when WhatsApp takes an answer. Null when none can go. */
  readonly until: string | null;
}

/** When the guest wrote last, other than to stop. */
async function lastWrote({ tx, session }: Ask, customerId: string): Promise<Date | undefined> {
  const r = t.replies;
  const [row] = await tx
    .select({ at: r.receivedAt })
    .from(r)
    .where(
      and(...[eq(r.tenantId, session.tenantId), eq(r.customerId, customerId), eq(r.isStop, false)]),
    )
    .orderBy(desc(r.receivedAt))
    .limit(1);
  return row?.at;
}

/**
 * Until when the restaurant may answer: a day after the guest wrote. Not after a stop, and not when the
 * number is another one since: then the yes from their own phone stands no more.
 */
export async function openUntil(
  act: Pick<Act, 'tx' | 'session' | 'at'>,
  customerId: string,
): Promise<{ phone: string; until: Date; wroteAt: Date } | undefined> {
  const wroteAt = await lastWrote(act, customerId);
  if (wroteAt === undefined) return undefined;
  const until = new Date(wroteAt.getTime() + WINDOW_MS);
  if (until <= act.at) return undefined;
  const { tenantId } = act.session;
  const chat = (await findGuest(act, { customerId }))?.chatConsentId ?? null;
  if (chat === null || !(await standingConsents(act.tx, tenantId, [chat])).has(chat)) {
    return undefined;
  }
  const phone = await phoneForMessage(act.tx, tenantId, customerId);
  return phone === null ? undefined : { phone, until, wroteAt };
}

export async function readChat(
  act: Pick<Act, 'tx' | 'session' | 'at'>,
  customerId: string,
): Promise<ChatView> {
  const { tx, session } = act;
  const { tenantId } = session;
  const [person] = await getCustomers(tx, tenantId, [customerId]);
  if (person === undefined || person.deleted) throw new AppError('NOT_FOUND');
  const [r, a, m, g] = [t.replies, t.answers, t.messages, t.guests];
  const heard = await tx
    .select()
    .from(r)
    .where(and(eq(r.tenantId, tenantId), eq(r.customerId, customerId)))
    .orderBy(desc(r.receivedAt), desc(r.createdAt))
    .limit(SHOWN);
  if (heard.length === 0) throw new AppError('NOT_FOUND');
  const answered = await tx
    .select()
    .from(a)
    .where(and(eq(a.tenantId, tenantId), eq(a.customerId, customerId)))
    .orderBy(desc(a.begunAt), desc(a.id))
    .limit(SHOWN);
  const [guest] = await tx
    .select({ id: g.id })
    .from(g)
    .where(and(eq(g.tenantId, tenantId), eq(g.customerId, customerId)));
  const sent =
    guest === undefined
      ? []
      : await tx
          .select({ id: m.id, kind: m.kind, state: m.state, at: m.begunAt })
          .from(m)
          .where(
            and(
              ...[eq(m.tenantId, tenantId), eq(m.guestId, guest.id), eq(m.way, 'automatic')],
              eq(m.state, 'sent'),
            ),
          )
          .orderBy(desc(m.begunAt), desc(m.id))
          .limit(SHOWN);
  const lines: Line[] = [
    ...heard.toReversed().map((one) => ({
      ...{ id: one.id, from: 'guest' as const, at: one.receivedAt.toISOString() },
      ...{ kind: one.kind, words: one.body, isStop: one.isStop },
    })),
    ...answered.toReversed().map((one) => ({
      ...{ id: one.id, from: 'staff' as const, at: one.begunAt.toISOString() },
      ...{ words: one.body, state: one.state, byItself: one.byWhom === 'assistant' },
    })),
    ...sent.toReversed().map((one) => ({
      ...{ id: one.id, from: 'server' as const, at: one.at.toISOString() },
      ...{ kind: one.kind, state: one.state },
    })),
  ]
    // WhatsApp tells whole seconds. Of one second, the guest comes first and the rest stays in order.
    .sort((x, y) => x.at.localeCompare(y.at))
    .slice(-SHOWN);
  return {
    ...{ customerId, guestId: guest?.id ?? null, name: person.name, lines },
    until: (await openUntil(act, customerId))?.until.toISOString() ?? null,
  };
}

/** Somebody has read what this guest wrote, up to the last one that their screen showed. */
export async function seeChat(
  { tx, session, at }: Pick<Act, 'tx' | 'session' | 'at'>,
  customerId: string,
  replyIds: readonly string[],
): Promise<{ repeat: boolean }> {
  const r = t.replies;
  const seen = await tx
    .update(r)
    .set({ seenAt: at })
    .where(
      and(
        ...[eq(r.tenantId, session.tenantId), eq(r.customerId, customerId), isNull(r.seenAt)],
        inArray(r.id, [...replyIds]),
      ),
    )
    .returning({ id: r.id });
  return { repeat: seen.length === 0 };
}

/** Saves an answer as begun, before it leaves. A repeat of the same one is never sent again. */
export async function beginAnswer(
  act: Act,
  customerId: string,
  { id, words }: AnswerInput,
): Promise<{ repeat: true } | { repeat: false; phone: string }> {
  const { tx, session, at, staffId, deviceId } = act;
  const { tenantId } = session;
  const a = t.answers;
  await holdCustomer(tx, tenantId, customerId);
  const [earlier] = await tx
    .select({ customerId: a.customerId })
    .from(a)
    .where(and(eq(a.tenantId, tenantId), eq(a.id, id)));
  if (earlier !== undefined) {
    if (earlier.customerId !== customerId) refuse('id_used');
    return { repeat: true };
  }
  const open = await openUntil(act, customerId);
  if (open === undefined) refuse('chat_closed');
  const since = await tx.$count(
    a,
    and(
      ...[eq(a.tenantId, tenantId), eq(a.customerId, customerId), eq(a.byWhom, 'staff')],
      gte(a.begunAt, open.wroteAt),
    ),
  );
  if (since >= MOST_ANSWERS) refuse('many_answers');
  await tx.insert(a).values({
    ...{ tenantId, id, customerId, body: words, state: 'open', staffId, deviceId, begunAt: at },
  });
  return { repeat: false, phone: open.phone };
}

export interface Done {
  readonly state: 'sent' | 'failed';
  readonly problem?: string;
  readonly providerId?: string;
}
export async function decideAnswer({ tx, session }: Ask, id: string, done: Done): Promise<void> {
  const a = t.answers;
  await tx
    .update(a)
    .set(done)
    .where(and(eq(a.tenantId, session.tenantId), eq(a.id, id), eq(a.state, 'open')));
}
