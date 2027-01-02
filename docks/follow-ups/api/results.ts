import { sql } from 'drizzle-orm';
import { MESSAGE_KINDS, type MessageKind } from '../db/schema';
import { RESULT_DAYS } from '../rules';
import type { Act } from './store';

export interface Result {
  readonly kind: MessageKind;
  readonly sent: number;
  /** Of those messages, after how many the guest was here again on a later day. */
  readonly cameBack: number;
  readonly answered: number;
  readonly stopped: number;
}

/** What came of the messages of the last so many days. It says what followed, not that it was why. */
export async function resultsOf(
  { tx, session, at }: Pick<Act, 'tx' | 'session' | 'at'>,
  days: number,
): Promise<Result[]> {
  const { rows } = await tx.execute<{
    kind: MessageKind;
    sent: number;
    came_back: number;
    answered: number;
    stopped: number;
  }>(sql`
    SELECT m.kind, count(*)::int AS sent,
           count(*) FILTER (WHERE EXISTS (
             SELECT 1 FROM dk_follow_ups_visits v
              WHERE v.tenant_id = m.tenant_id AND v.guest_id = m.guest_id AND v.ended_at IS NULL
                AND v.day > (m.begun_at AT TIME ZONE 'Asia/Kolkata')::date
                AND v.visited_at <= m.begun_at + make_interval(days => ${RESULT_DAYS}::int)
           ))::int AS came_back,
           count(*) FILTER (WHERE EXISTS (
             SELECT 1 FROM dk_follow_ups_feedback f
              WHERE f.tenant_id = m.tenant_id AND f.message_id = m.id))::int AS answered,
           count(*) FILTER (WHERE EXISTS (
             SELECT 1 FROM dk_follow_ups_stops s
              WHERE s.tenant_id = m.tenant_id AND s.message_id = m.id))::int AS stopped
      FROM dk_follow_ups_messages m
     WHERE m.tenant_id = ${session.tenantId} AND (m.state = 'sent' AND m.undelivered_at IS NULL OR m.delivered_at IS NOT NULL)
       AND m.begun_at > ${at.toISOString()}::timestamptz - make_interval(days => ${days}::int)
     GROUP BY m.kind`);
  const found = new Map(rows.map((r) => [r.kind, r]));
  return MESSAGE_KINDS.map((kind) => {
    const row = found.get(kind);
    return {
      kind,
      sent: row?.sent ?? 0,
      cameBack: row?.came_back ?? 0,
      answered: row?.answered ?? 0,
      stopped: row?.stopped ?? 0,
    };
  });
}
