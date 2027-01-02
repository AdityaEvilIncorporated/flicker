import type { Database, TenantSession } from '@flicker/db';
import { AppError } from '@flicker/station';
import { phoneForMessage, standingConsents } from '@flicker/station/customers';
import { codesForPlaces } from '@flicker/station/public';
import { and, eq, sql } from 'drizzle-orm';
import * as t from '../db/schema';
import type { Kind } from '../db/schema';
import { AUTOMATIC_TEXTS, filledIn } from '../automatic';
import { isQuiet } from '../rules';
import { listDue } from './due';
import { beginMessage, decideMessage } from './messages';
import { newestRules, Refused, type Act } from './store';

/** The automatic way: the server sends from the number that all restaurants share (apps/api/src/whatsapp). */

export interface AutomaticMessage {
  /** Ours. Reports about the message bring it back. */
  readonly id: string;
  readonly to: string;
  readonly kind: Kind;
  /** Fill the two places in the text. */
  readonly guest: string;
  readonly restaurant: string;
  /** What the button adds to its address: the guest's own page. */
  readonly page: string;
}
export type AutomaticAnswer =
  | { readonly ok: true; readonly id: string }
  | {
      readonly ok: false;
      readonly problem: string;
      /**
       * What was wrong. `account` and `text` are not about the guest, and nothing went: it is tried
       * again once that is mended. `unknown`: it may have gone all the same.
       */
      readonly about: 'account' | 'text' | 'guest' | 'unknown';
    };
/** The shared number, for one restaurant and within its limit. */
export interface Outbox {
  /** The texts that WhatsApp approved. The others are not sent. */
  readonly kinds: readonly Kind[];
  readonly restaurant: string;
  /** Counts one more in this month, before it leaves. False when the limit is reached. */
  reserve(): Promise<boolean>;
  /** It certainly did not go. */
  giveBack(): Promise<void>;
  send(message: AutomaticMessage): Promise<AutomaticAnswer>;
}

export interface SendDueOptions {
  readonly dataDb: Database;
  readonly session: TenantSession;
  readonly outbox: Outbox;
  readonly now?: () => Date;
  /** In one go. */
  readonly most?: number;
  /** Asked before each one, so that a server that stops does not begin another. */
  readonly mayGoOn?: () => boolean;
}
export interface Sent {
  readonly sent: number;
  readonly failed: number;
  /** Why it stopped before the end, or which texts do not work. */
  readonly account?: string;
  readonly texts: readonly Kind[];
}

/** Begun by the server and never decided: it stopped in between. */
const LOST_MINUTES = 10;

/**
 * Sends what is due for one restaurant, to guests who opened its chat. Call it only while the dock is on. Each message is saved as
 * begun before it leaves and is never tried again once it may have gone, so a crash can lose one but
 * never send one twice.
 */
export async function sendDue({
  dataDb,
  session,
  outbox,
  now = () => new Date(),
  most = 50,
  mayGoOn = () => true,
}: SendDueOptions): Promise<Sent> {
  const inOne = <T>(work: (act: Act) => Promise<T>) =>
    dataDb.withTenant(session, (tx) =>
      work({ ...{ tx, session, at: now(), staffId: null, deviceId: null } }),
    );
  const m = t.messages;
  const due = await inOne(async (act) => {
    await act.tx
      .update(m)
      .set({ state: 'failed', problem: 'lost', decidedAt: act.at })
      .where(
        and(
          ...[eq(m.tenantId, session.tenantId), eq(m.state, 'open'), eq(m.way, 'automatic')],
          sql`${m.begunAt} < ${act.at.toISOString()}::timestamptz - make_interval(mins => ${LOST_MINUTES}::int)`,
        ),
      );
    const rules = await newestRules(act);
    if (rules.way !== 'automatic' || isQuiet(act.at, rules)) return [];
    return (await listDue(act, most, rules, true)).due;
  });
  const counts = { sent: 0, failed: 0 };
  const broken = new Set<Kind>();
  for (const { guestId, kind, about } of due) {
    if (!outbox.kinds.includes(kind) || broken.has(kind)) continue;
    if (!mayGoOn() || !(await outbox.reserve())) break;
    const begun = await inOne(async (act) => {
      // Somebody may have changed back to sending by hand meanwhile.
      if ((await newestRules(act)).way !== 'automatic') return undefined;
      const input = { id: crypto.randomUUID(), guestId, kind, about };
      const { message, guest, name } = await beginMessage(act, input, 'automatic');
      const chat = guest.chatConsentId;
      if (chat === null || !(await standingConsents(act.tx, session.tenantId, [chat])).has(chat)) {
        throw new Refused({ reason: 'no_chat' });
      }
      const phone = await phoneForMessage(act.tx, session.tenantId, guest.customerId);
      const [place] = await codesForPlaces(act.tx, session, [session.tenantId]);
      if (phone === null || place === undefined) throw new Refused({ reason: 'no_consent' });
      return { id: message.id, phone, name, page: `${place.code}-${guest.code}` };
    }).catch((err: unknown) => {
      // Stopped, was deleted, came by or got one meanwhile. Nothing was saved.
      if (err instanceof Refused) return undefined;
      if (err instanceof AppError && err.code === 'NOT_FOUND') return undefined;
      throw err;
    });
    if (begun === undefined) {
      await outbox.giveBack();
      continue;
    }
    // Outside any transaction (L-067).
    const answer = await outbox.send({
      ...{ id: begun.id, to: begun.phone, kind, page: begun.page },
      guest: filledIn(begun.name ?? '', 60) || AUTOMATIC_TEXTS[kind].nobody,
      restaurant: filledIn(outbox.restaurant, 100),
    });
    const again = !answer.ok && (answer.about === 'account' || answer.about === 'text');
    await inOne((act) =>
      decideMessage(
        act,
        begun.id,
        answer.ok
          ? { state: 'sent', providerId: answer.id }
          : { state: again ? 'cancelled' : 'failed', problem: answer.problem },
      ),
    );
    if (answer.ok) {
      counts.sent += 1;
      continue;
    }
    if (answer.about !== 'unknown') await outbox.giveBack();
    if (answer.about === 'account') {
      return { ...counts, account: answer.problem, texts: [...broken] };
    }
    if (answer.about === 'text') broken.add(kind);
    else counts.failed += 1;
  }
  return { ...counts, texts: [...broken] };
}
