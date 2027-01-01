import { AppError } from '@flicker/station';
import { and, eq, ne } from 'drizzle-orm';
import * as t from '../db/schema';
import { isQuiet } from '../rules';
import { dueFor } from './due';
import type { MessageInput } from './input';
import {
  lockGuest,
  newestRules,
  personOf,
  refuse,
  type Act,
  type Guest,
  type Message,
  type Template,
} from './store';

export interface Begun {
  readonly message: Message;
  readonly guest: Guest;
  readonly name: string | null;
  readonly template: Template;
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
  template: Template,
  way: t.Way,
  state: 'open' | 'skipped',
): Promise<Message> {
  const { tx, session, at, staffId, deviceId } = act;
  const [added] = await tx
    .insert(t.messages)
    .values({
      ...{ tenantId: session.tenantId, id, guestId, kind, about, way, state, staffId, deviceId },
      templateId: template.id,
      begunAt: at,
      decidedAt: state === 'open' ? null : at,
    })
    .onConflictDoNothing()
    .returning();
  if (added === undefined) refuse('id_used');
  return added;
}

/**
 * The one way to begin a message, by hand or by the server. Everything is asked again under the
 * guest's lock: that they agreed and have not stopped, the quiet hours, the limit, and that nobody
 * else began it. From now on it counts as sent, until somebody says that it did not go.
 */
export async function beginMessage(act: Act, input: MessageInput, way: t.Way): Promise<Begun> {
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
    const m = t.templates;
    const [template] = await tx
      .select()
      .from(m)
      .where(and(eq(m.tenantId, session.tenantId), eq(m.id, earlier.templateId)));
    if (template === undefined) throw new AppError('NOT_FOUND');
    return { message: earlier, guest, name: person.name, template, repeat: true };
  }
  const due = await dueFor(act, rules, guest.id);
  if (due === undefined || due.kind !== input.kind || due.about !== input.about) refuse('not_due');
  const message = await addMessage(act, input, due.template, way, 'open');
  return { message, guest, name: person.name, template: due.template, repeat: false };
}

/** Staff decided not to send this one. It does not come back. */
export async function skipMessage(act: Act, input: MessageInput): Promise<{ repeat: boolean }> {
  const guest = await lockGuest(act, { guestId: input.guestId });
  if (guest === undefined) throw new AppError('NOT_FOUND');
  const earlier = await messageAbout(act, input);
  if (earlier !== undefined) {
    if (earlier.state === 'skipped') return { repeat: true };
    refuse('already_done', { state: earlier.state });
  }
  const due = await dueFor(act, await newestRules(act), guest.id);
  if (due === undefined || due.kind !== input.kind || due.about !== input.about) refuse('not_due');
  await addMessage(act, input, due.template, 'tap', 'skipped');
  return { repeat: false };
}

/** What became of a message that was begun. What is known already stays. */
export async function decideMessage(
  act: Act,
  messageId: string,
  done: {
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
  return { message, repeat: false };
}
