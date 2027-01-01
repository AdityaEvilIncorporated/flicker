import type { Database, TenantSession } from '@flicker/db';
import { AppError } from '@flicker/station';
import { phoneForMessage } from '@flicker/station/customers';
import { codesForPlaces } from '@flicker/station/public';
import { and, eq, sql } from 'drizzle-orm';
import * as t from '../db/schema';
import type { Kind } from '../db/schema';
import { isQuiet } from '../rules';
import { listDue } from './due';
import { beginMessage, decideMessage } from './messages';
import { newestRules, Refused, type Act } from './store';

/**
 * The automatic way, over the WhatsApp Business Platform. The server does not run it yet: it needs an
 * account with Meta, which only the owner can open (README, "Automatic").
 */

export interface WhatsAppAccount {
  /** The restaurant's own sending number, as Meta names it. */
  readonly phoneNumberId: string;
  /** The templates Meta approved for that number. A kind without one is not sent. */
  readonly templates: Partial<Record<Kind, { readonly name: string; readonly language: string }>>;
}
export interface WhatsAppMessage {
  readonly phoneNumberId: string;
  readonly to: string;
  readonly template: { readonly name: string; readonly language: string };
  /** Fills the only place in the text. */
  readonly name: string;
  /** What the template's button adds to the diner app's address: the guest's own page. */
  readonly page: string;
}
export type WhatsAppAnswer =
  { readonly ok: true; readonly id: string } | { readonly ok: false; readonly problem: string };
export interface WhatsApp {
  send(message: WhatsAppMessage): Promise<WhatsAppAnswer>;
}

const ANSWER_MS = 10_000;

/** Meta's Cloud API. Nothing that it answers is passed on but its id or a code: errors quote numbers. */
export function createWhatsApp({
  accessToken,
  version,
  fetch: ask = fetch,
}: {
  readonly accessToken: string;
  /** Of Meta's Graph API, such as `v23.0`. */
  readonly version: string;
  readonly fetch?: typeof fetch;
}): WhatsApp {
  return {
    async send({ phoneNumberId, to, template, name, page }) {
      const text = (value: string) => [{ type: 'text', text: value }];
      try {
        const res = await ask(
          `https://graph.facebook.com/${version}/${encodeURIComponent(phoneNumberId)}/messages`,
          {
            method: 'POST',
            headers: {
              authorization: `Bearer ${accessToken}`,
              'content-type': 'application/json',
            },
            body: JSON.stringify({
              messaging_product: 'whatsapp',
              recipient_type: 'individual',
              to: to.replace(/\D/g, ''),
              type: 'template',
              template: {
                name: template.name,
                language: { code: template.language },
                components: [
                  { type: 'body', parameters: text(name) },
                  { type: 'button', sub_type: 'url', index: '0', parameters: text(page) },
                ],
              },
            }),
            signal: AbortSignal.timeout(ANSWER_MS),
          },
        );
        const body = (await res.json().catch(() => undefined)) as
          { messages?: { id?: unknown }[]; error?: { code?: unknown } } | undefined;
        const id = body?.messages?.[0]?.id;
        if (res.ok && typeof id === 'string') return { ok: true, id: id.slice(0, 200) };
        const code = body?.error?.code;
        return {
          ok: false,
          problem: typeof code === 'number' ? `meta_${Math.trunc(code)}` : `http_${res.status}`,
        };
      } catch {
        // It may have gone all the same. It is never sent again.
        return { ok: false, problem: 'no_answer' };
      }
    },
  };
}

export interface SendDueOptions {
  readonly dataDb: Database;
  readonly session: TenantSession;
  readonly account: WhatsAppAccount;
  readonly whatsApp: WhatsApp;
  readonly now?: () => Date;
  /** In one go. */
  readonly most?: number;
}

/** Begun by the server and never decided: it stopped in between. */
const LOST_MINUTES = 10;

/**
 * Sends what is due for one restaurant. Call it only while the dock is on. Each message is saved as
 * begun before it leaves and is never tried again, so a crash can lose one but never send one twice.
 */
export async function sendDue({
  dataDb,
  session,
  account,
  whatsApp,
  now = () => new Date(),
  most = 50,
}: SendDueOptions): Promise<{ readonly sent: number; readonly failed: number }> {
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
    return (await listDue(act, most, rules)).due;
  });
  const counts = { sent: 0, failed: 0 };
  for (const { guestId, kind, about } of due) {
    const template = account.templates[kind];
    if (template === undefined) continue;
    const begun = await inOne(async (act) => {
      // Somebody may have changed back to sending by hand meanwhile.
      if ((await newestRules(act)).way !== 'automatic') return undefined;
      const input = { id: crypto.randomUUID(), guestId, kind, about };
      const { message, guest, name } = await beginMessage(act, input, 'automatic');
      const phone = await phoneForMessage(act.tx, session.tenantId, guest.customerId);
      const [place] = await codesForPlaces(act.tx, session, [session.tenantId]);
      if (phone === null || place === undefined) throw new Refused({ reason: 'no_consent' });
      return { id: message.id, phone, name, page: `${place.code}/${guest.code}` };
    }).catch((err: unknown) => {
      // Stopped, was deleted, came by or got one meanwhile. Nothing was saved.
      if (err instanceof Refused) return undefined;
      if (err instanceof AppError && err.code === 'NOT_FOUND') return undefined;
      throw err;
    });
    if (begun === undefined) continue;
    // Outside any transaction (L-067).
    const answer = await whatsApp.send({
      ...{ phoneNumberId: account.phoneNumberId, to: begun.phone, template, page: begun.page },
      // Meta refuses an empty text.
      name: begun.name ?? 'there',
    });
    await inOne((act) =>
      decideMessage(
        act,
        begun.id,
        answer.ok
          ? { state: 'sent', providerId: answer.id }
          : { state: 'failed', problem: answer.problem },
      ),
    );
    counts[answer.ok ? 'sent' : 'failed'] += 1;
  }
  return counts;
}
