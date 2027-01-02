import type { Database, TenantSession, Tx } from '@flicker/db';
import { findCustomerByPhone, holdCustomer } from '@flicker/station/customers';
import { codesForPlaces } from '@flicker/station/public';
import { and, desc, eq, gt, isNull, or } from 'drizzle-orm';
import * as t from '../db/schema';
import type { Topic } from '../db/schema';
import { decideAnswer, openUntil, type Done } from './chats';
import { findGuest, type Ask } from './store';

/**
 * Answers by itself what guests often ask. No model and no guessing: it knows the words that the
 * restaurant typed, the address of its public menu and the guest's own page, and nothing else. It
 * always offers a person, and is silent while one is answering.
 */

/** After a person answered, or was asked for, only what is tapped is answered. */
const QUIET_MS = 12 * 3_600_000;
/** Another program at the other end would never stop. */
const MOST_AN_HOUR = 8;
/** A longer text is a question of its own, whatever words are in it. */
const SHORT = 8;

export interface Assistant {
  readonly active: boolean;
  readonly topics: readonly Topic[];
}
export async function newestAssistant({ tx, session }: Ask): Promise<Assistant> {
  const a = t.assistants;
  const [row] = await tx
    .select({ active: a.active, topics: a.topics })
    .from(a)
    .where(eq(a.tenantId, session.tenantId))
    .orderBy(desc(a.createdAt), desc(a.id))
    .limit(1);
  return row ?? { active: false, topics: [] };
}

const wordsOf = (text: string) =>
  text
    .normalize('NFC')
    .toLowerCase()
    .replace(/['’]/g, '')
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter((word) => word !== '');

/** What a short text is plainly about: all words of one title are in it. Two that fit are none. */
export function topicIn(body: string, choices: readonly Choice[]): string | undefined {
  const words = wordsOf(body);
  if (words.length > SHORT) return undefined;
  const fits = choices.filter(({ title }) => {
    const title_ = wordsOf(title);
    return title_.length > 0 && title_.every((word) => words.includes(word));
  });
  return fits.length === 1 ? fits[0]?.key : undefined;
}

export interface Choice {
  readonly key: string;
  readonly title: string;
}
export interface ToSay {
  readonly id: string;
  readonly words: string;
  readonly choices: readonly Choice[];
}
export interface Question {
  readonly phone: string;
  /** WhatsApp's id of what the guest wrote. It is kept already. */
  readonly providerId: string;
  readonly kind: 'text' | 'button' | 'other';
  readonly body?: string | undefined;
  /** What was chosen in a list of ours. */
  readonly tapped?: string | undefined;
}

/**
 * What to say to this, saved as begun. Undefined when the assistant is off or a person should answer.
 * Ask it once for each message: a message that is told again was kept before.
 */
export function assist(
  dataDb: Database,
  session: TenantSession,
  question: Question,
  {
    links,
    hasMenu,
    now = new Date(),
  }: {
    /** The address of the diner app. */
    readonly links: string;
    /** Whether guests can open the menu now. */
    readonly hasMenu: (tx: Tx) => Promise<boolean>;
    readonly now?: Date;
  },
): Promise<ToSay | undefined> {
  return dataDb.withTenant(session, async (tx) => {
    const act = { tx, session, at: now };
    const { tenantId } = session;
    const { phone, kind, body, tapped, providerId } = question;
    if (tapped === undefined && (kind !== 'text' || body === undefined)) return undefined;
    const { active, topics } = await newestAssistant(act);
    if (!active) return undefined;
    const customerId = await findCustomerByPhone(tx, tenantId, phone);
    if (customerId === undefined) return undefined;
    await holdCustomer(tx, tenantId, customerId);
    if ((await openUntil(act, customerId)) === undefined) return undefined;

    const a = t.answers;
    const mine = and(eq(a.tenantId, tenantId), eq(a.customerId, customerId));
    const since = (ms: number) => gt(a.begunAt, new Date(now.getTime() - ms));
    const lately = await tx.$count(a, and(mine, eq(a.byWhom, 'assistant'), since(3_600_000)));
    if (lately >= MOST_AN_HOUR) return undefined;

    const choices: Choice[] = [
      ...((await hasMenu(tx)) ? [{ key: 'menu', title: 'Menu' }] : []),
      ...topics.map(({ id, title }) => ({ key: id, title })),
      { key: 'page', title: 'My gifts and birthday' },
      { key: 'person', title: 'Ask a person' },
    ];
    let topic: string;
    if (tapped === undefined) {
      const isQuiet = or(eq(a.byWhom, 'staff'), eq(a.topic, 'person'));
      if ((await tx.$count(a, and(mine, isQuiet, since(QUIET_MS)))) > 0) return undefined;
      const found = topicIn(body ?? '', choices);
      if (found === undefined) {
        // The list is still there to tap. What they write now is for a person.
        const before = and(mine, eq(a.topic, 'choices'), since(QUIET_MS));
        if ((await tx.$count(a, before)) > 0) return undefined;
      }
      topic = found ?? 'choices';
    } else {
      // Something from an old list may be gone.
      topic = choices.some((c) => c.key === tapped) ? tapped : 'choices';
    }

    const [place] = await codesForPlaces(tx, session, [tenantId]);
    const guest = await findGuest(act, { customerId });
    if (place === undefined || guest === undefined) return undefined;
    const words =
      topic === 'choices'
        ? 'Hello! This is an automatic answer. Choose below, or write your question. We read every message.'
        : topic === 'menu'
          ? `Our menu: ${links}/#/d/menu/view/${place.code}`
          : topic === 'page'
            ? `Your own page with your gifts, your birthday and a place to say how it was: ${links}/api/m/${place.code}-${guest.code}`
            : topic === 'person'
              ? 'Please write your question here. One of us reads it and answers as soon as we can.'
              : `${topics.find((one) => one.id === topic)?.words ?? ''}\n\nAnything else? Just write it here.`;
    const id = crypto.randomUUID();
    await tx.insert(a).values({
      ...{ tenantId, id, customerId, body: words, state: 'open', byWhom: 'assistant', topic },
      begunAt: now,
    });
    if (tapped !== undefined && topic !== 'person') {
      // Answered, so nobody has to read it.
      const r = t.replies;
      await tx
        .update(r)
        .set({ seenAt: now })
        .where(and(eq(r.tenantId, tenantId), eq(r.providerId, providerId), isNull(r.seenAt)));
    }
    return { id, words, choices: topic === 'choices' ? choices : [] };
  });
}

/** What became of what `assist` gave. */
export const noteSaid = (
  dataDb: Database,
  session: TenantSession,
  id: string,
  done: Done,
): Promise<void> => dataDb.withTenant(session, (tx) => decideAnswer({ tx, session }, id, done));
