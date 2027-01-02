import { businessDate } from '@flicker/money';
import { getCustomers, standingConsents } from '@flicker/station/customers';
import { sql, type SQL } from 'drizzle-orm';
import type { Kind } from '../db/schema';
import { birthdaysOn, LIMIT_DAYS, THANK_YOU_HOURS, WIN_BACK_DAYS } from '../rules';
import { newestRules, newestTemplates, type Act, type Rules, type Template } from './store';

/** Who should hear from the restaurant now. Worked out each time, so a stop or a visit counts at once. */

export interface Due {
  readonly guestId: string;
  readonly customerId: string;
  readonly kind: Kind;
  /** The day of the visit, or the year of the birthday. */
  readonly about: string;
  readonly template: Template;
  /** The yes that they gave by opening the chat. It may not hold any more. */
  readonly chatConsentId: string | null;
}
export type DueFor = Due & { readonly name: string | null };
type Look = Pick<Act, 'tx' | 'session' | 'at'>;

/**
 * At most one for each guest: a birthday before a thank-you before a win-back. Left out are messages
 * that went or were skipped, guests who got one today, and those who got as many as one may get.
 * Whether they agreed is not looked at here.
 */
async function candidates(
  { tx, session, at }: Look,
  rules: Rules,
  templates: readonly Template[],
  { guestId, chatting = false }: { readonly guestId?: string; readonly chatting?: boolean } = {},
): Promise<Due[]> {
  const { tenantId } = session;
  const now = sql`${at.toISOString()}::timestamptz`;
  const today = businessDate(at);
  const kinds = new Map(templates.filter((m) => m.active).map((m) => [m.kind, m]));
  const found: SQL[] = [];
  if (kinds.has('birthday')) {
    found.push(sql`
      SELECT g.id AS guest_id, 'birthday' AS kind, 1 AS turn, ${today.slice(0, 4)}::text AS about,
             ${today}::date::timestamptz AS since
        FROM dk_follow_ups_guests g
       WHERE g.tenant_id = ${tenantId}
         AND g.birthday = ANY(${`{${birthdaysOn(today).join(',')}}`}::text[])`);
  }
  const afterVisit = (kind: Kind, turn: number, wait: SQL, late: SQL) => sql`
      SELECT l.guest_id, ${kind}::text AS kind, ${turn}::int AS turn,
             to_char(l.at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS about, l.at AS since
        FROM last l
       WHERE l.at <= ${now} - ${wait} AND l.at > ${now} - ${wait} - ${late}`;
  const thanks = kinds.get('thank_you');
  if (thanks !== undefined) {
    found.push(
      afterVisit(
        'thank_you',
        2,
        sql`make_interval(hours => ${thanks.afterHours ?? 0}::int)`,
        sql`make_interval(hours => ${THANK_YOU_HOURS}::int)`,
      ),
    );
  }
  const back = kinds.get('win_back');
  if (back !== undefined) {
    found.push(
      afterVisit(
        'win_back',
        3,
        sql`make_interval(days => ${back.afterDays ?? 0}::int)`,
        sql`make_interval(days => ${WIN_BACK_DAYS}::int)`,
      ),
    );
  }
  if (found.length === 0) return [];
  const only = guestId === undefined ? sql`` : sql`AND v.guest_id = ${guestId}`;
  const { rows } = await tx.execute<{
    guest_id: string;
    customer_id: string;
    kind: Kind;
    about: string;
    chat_consent_id: string | null;
  }>(sql`
    WITH last AS (
      SELECT v.guest_id, max(v.visited_at) AS at FROM dk_follow_ups_visits v
       WHERE v.tenant_id = ${tenantId} AND v.ended_at IS NULL ${only}
       GROUP BY v.guest_id
    ), found AS (${sql.join(found, sql` UNION ALL `)}
    ), one AS (
      SELECT DISTINCT ON (f.guest_id) f.* FROM found f
       WHERE NOT EXISTS (
               SELECT 1 FROM dk_follow_ups_messages m
                WHERE m.tenant_id = ${tenantId} AND m.guest_id = f.guest_id
                  AND m.kind = f.kind AND m.about = f.about AND m.state <> 'cancelled')
       ORDER BY f.guest_id, f.turn
    )
    SELECT o.guest_id, g.customer_id, o.kind, o.about, g.chat_consent_id FROM one o
      JOIN dk_follow_ups_guests g ON g.tenant_id = ${tenantId} AND g.id = o.guest_id
      CROSS JOIN LATERAL (
        SELECT count(*) AS n, max(m.begun_at) AS newest FROM dk_follow_ups_messages m
         WHERE m.tenant_id = ${tenantId} AND m.guest_id = o.guest_id
           AND m.state IN ('open', 'sent', 'failed')
           AND m.begun_at > ${now} - make_interval(days => ${LIMIT_DAYS}::int)
      ) had
     WHERE had.n < ${rules.mostMessages}
       AND (had.newest IS NULL
            OR (had.newest AT TIME ZONE 'Asia/Kolkata')::date < ${today}::date)
       ${guestId === undefined ? sql`` : sql`AND o.guest_id = ${guestId}`}
       ${chatting ? sql`AND g.chat_consent_id IS NOT NULL` : sql``}
     ORDER BY o.turn, o.since DESC, o.guest_id`);
  return rows.flatMap((r) => {
    const template = kinds.get(r.kind);
    return template === undefined
      ? []
      : [
          {
            guestId: r.guest_id,
            customerId: r.customer_id,
            kind: r.kind,
            about: r.about,
            template,
            chatConsentId: r.chat_consent_id,
          },
        ];
  });
}

/** Asked for this many customers at a time. */
const STEP = 200;

/** Those who are due and agreed, the most pressing first. `more`: there are others after these. */
export async function listDue(
  look: Look,
  limit: number,
  rules?: Rules,
  /** Only those who opened the restaurant's chat on WhatsApp, and have not stopped since. */
  chatting = false,
): Promise<{ readonly due: DueFor[]; readonly more: boolean }> {
  const { tx, session } = look;
  const all = await candidates(
    look,
    rules ?? (await newestRules(look)),
    await newestTemplates(look),
    { chatting },
  );
  const due: DueFor[] = [];
  for (let from = 0; from < all.length && due.length <= limit; from += STEP) {
    const some = all.slice(from, from + STEP);
    const people = new Map(
      (
        await getCustomers(
          tx,
          session.tenantId,
          some.map((d) => d.customerId),
        )
      ).map((p) => [p.id, p]),
    );
    const open = chatting
      ? await standingConsents(
          tx,
          session.tenantId,
          some.flatMap((d) => d.chatConsentId ?? []),
        )
      : undefined;
    for (const one of some) {
      if (open !== undefined && !open.has(one.chatConsentId ?? '')) continue;
      const person = people.get(one.customerId);
      if (person?.messages.agreed === true) due.push({ ...one, name: person.name });
    }
  }
  return { due: due.slice(0, limit), more: due.length > limit };
}

/** What is due for one guest, if anything. Lock the guest first. */
export async function dueFor(look: Look, rules: Rules, guestId: string): Promise<Due | undefined> {
  const [one] = await candidates(look, rules, await newestTemplates(look), { guestId });
  return one;
}
