import { AppError } from '@flicker/station';
import { and, eq, ne } from 'drizzle-orm';
import { businessDate } from '@flicker/money';
import * as t from '../db/schema';
import { addDays, giftName, giftWords, type GiftTerms, type SentGift } from '../gift';
import { isQuiet, OFFER_WORDS } from '../rules';
import { dueFor, type Due } from './due';
import type { MessageInput } from './input';
import {
  lockGuest,
  newestRules,
  personOf,
  refuse,
  type Act,
  type Giving,
  type Guest,
  type Message,
} from './store';

export interface Begun {
  readonly message: Message;
  readonly guest: Guest;
  readonly name: string | null;
  readonly words: string;
  readonly repeat: boolean;
}

async function messageAbout(
  { tx, session }: Act,
  { guestId, kind, about }: Pick<MessageInput, 'guestId' | 'kind' | 'about'>,
): Promise<Message | undefined> {
  const m = t.messages;
  const [row] = await tx
    .select()
    .from(m)
    .where(
      and(
        eq(m.tenantId, session.tenantId),
        ...[eq(m.guestId, guestId), eq(m.kind, kind), eq(m.about, about)],
        ne(m.state, 'cancelled'),
      ),
    );
  return row;
}

async function addMessage(
  act: Act,
  { id, guestId, kind, about }: MessageInput,
  due: Due,
  way: t.Way,
  state: 'open' | 'skipped',
  gift: SentGift | null = null,
): Promise<Message> {
  const { tx, session, at, staffId, deviceId } = act;
  const [added] = await tx
    .insert(t.messages)
    .values({
      ...{ tenantId: session.tenantId, id, guestId, kind, about, way, state, staffId, deviceId },
      ...{ templateId: due.templateId, offerId: kind === 'offer' ? about : null, gift },
      begunAt: at,
      decidedAt: state === 'open' ? null : at,
    })
    .onConflictDoNothing()
    .returning();
  if (added === undefined) refuse('id_used');
  return added;
}

/** The guest's own code, made for this one message and saved with it, or not at all. */
async function giveFor(
  act: Act & Giving,
  messageId: string,
  guest: Guest,
  gift: GiftTerms,
): Promise<SentGift> {
  const lastDay = addDays(businessDate(act.at), gift.days);
  const answer = await act.rewards.giveGift({
    ...{ changeId: messageId, customerId: guest.customerId, name: giftName(gift), lastDay },
    discount:
      gift.what === 'percent'
        ? { type: 'percent', value: gift.percent }
        : { type: 'amount', value: gift.paise },
    mostPaise: gift.what === 'percent' ? gift.mostPaise : null,
    minSpendPaise: gift.minSpendPaise,
  });
  if (!answer.ok) refuse(answer.refusal.reason === 'id_used' ? 'id_used' : 'no_gifts');
  return { words: giftWords(gift), code: answer.value.code, lastDay };
}

/**
 * The one way to begin a message, by hand or by the server. Everything is asked again under the
 * guest's lock: that they agreed and have not stopped, the quiet hours, the limit, and that nobody
 * else began it. From now on it counts as sent, until somebody says that it did not go.
 */
export async function beginMessage(
  act: Act & Giving,
  input: MessageInput,
  way: t.Way,
): Promise<Begun> {
  const { tx, session } = act;
  const guest = await lockGuest(act, { guestId: input.guestId });
  if (guest === undefined) throw new AppError('NOT_FOUND');
  const person = await personOf(act, guest);
  if (!person.messages.agreed) refuse('no_consent');
  const rules = await newestRules(act);
  if (isQuiet(act.at, rules)) refuse('quiet_hours', { fromMinute: rules.fromMinute });
  const earlier = await messageAbout(act, input);
  if (earlier !== undefined) {
    // Opened before, and nobody has said yet whether it went: the same message can be opened again.
    if (earlier.state !== 'open' || earlier.way !== 'tap' || way !== 'tap') {
      refuse('already_done', { state: earlier.state });
    }
    if (earlier.templateId === null) {
      return { message: earlier, guest, name: person.name, words: OFFER_WORDS, repeat: true };
    }
    const m = t.templates;
    const [template] = await tx
      .select()
      .from(m)
      .where(and(eq(m.tenantId, session.tenantId), eq(m.id, earlier.templateId)));
    if (template === undefined) throw new AppError('NOT_FOUND');
    return { message: earlier, guest, name: person.name, words: template.words, repeat: true };
  }
  const due = await dueFor(act, rules, guest.id);
  if (due === undefined || due.kind !== input.kind || due.about !== input.about) refuse('not_due');
  const gift = due.gift === null ? null : await giveFor(act, input.id, guest, due.gift);
  const message = await addMessage(act, input, due, way, 'open', gift);
  return { message, guest, name: person.name, words: due.words, repeat: false };
}

/** Staff decided not to send this one. It does not come back. */
export async function skipMessage(
  act: Act & Giving,
  input: MessageInput,
): Promise<{ repeat: boolean }> {
  const guest = await lockGuest(act, { guestId: input.guestId });
  if (guest === undefined) throw new AppError('NOT_FOUND');
  const earlier = await messageAbout(act, input);
  if (earlier !== undefined) {
    if (earlier.state === 'skipped') return { repeat: true };
    refuse('already_done', { state: earlier.state });
  }
  const due = await dueFor(act, await newestRules(act), guest.id);
  if (due === undefined || due.kind !== input.kind || due.about !== input.about) refuse('not_due');
  await addMessage(act, input, due, 'tap', 'skipped');
  return { repeat: false };
}

/**
 * What became of a message that was begun. What is known already stays. If the guest certainly never
 * got it, the gift in it ends too: otherwise staff could open messages only for their codes.
 */
export async function decideMessage(
  act: Act & Giving,
  messageId: string,
  {
    didNotGo,
    ...done
  }: {
    readonly didNotGo: boolean;
    readonly state: 'sent' | 'cancelled' | 'failed';
    readonly problem?: string;
    readonly providerId?: string;
  },
): Promise<{ message: Message; repeat: boolean }> {
  const { tx, session, at } = act;
  const m = t.messages;
  const mine = and(eq(m.tenantId, session.tenantId), eq(m.id, messageId));
  const [found] = await tx.select().from(m).where(mine).for('update');
  if (found === undefined) throw new AppError('NOT_FOUND');
  if (found.state === done.state) return { message: found, repeat: true };
  if (found.state !== 'open') refuse('already_done', { state: found.state });
  const [message] = await tx
    .update(m)
    .set({ ...done, decidedAt: at })
    .where(mine)
    .returning();
  if (message === undefined) throw new AppError('NOT_FOUND');
  if (didNotGo && message.gift !== null) {
    const { code } = message.gift;
    // While Rewards is off nobody can use it anyway.
    await act.rewards.endGift({ changeId: crypto.randomUUID(), code });
  }
  return { message, repeat: false };
}
