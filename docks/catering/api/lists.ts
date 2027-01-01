import { businessDate } from '@flicker/money';
import { and, between, eq, gte, isNull, sql, type SQL } from 'drizzle-orm';
import * as t from '../db/schema';
import { readEvents, type Ask, type Whole } from './store';

const [e, v] = [t.events, t.versions];

/** Events with any version that fits. The caller looks at the version that counts. */
async function eventsWith(ask: Ask, which: SQL | undefined, open: boolean): Promise<Whole[]> {
  const { tenantId } = ask.session;
  const rows = await ask.tx
    .selectDistinct({ id: v.eventId })
    .from(v)
    .innerJoin(e, and(eq(e.tenantId, v.tenantId), eq(e.id, v.eventId)))
    .where(and(eq(v.tenantId, tenantId), which, open ? isNull(e.cancelledAt) : undefined));
  return readEvents(
    ask,
    rows.map((one) => one.id),
  );
}

/** Every event of a month, also cancelled ones. */
export async function eventsOfMonth(ask: Ask, month: string): Promise<Whole[]> {
  const found = await eventsWith(ask, between(v.eventDay, `${month}-01`, lastDayOf(month)), false);
  return found.filter((one) => one.current.eventDay.startsWith(month));
}
export function lastDayOf(month: string): string {
  const [year = 0, number = 1] = month.split('-').map(Number);
  return new Date(Date.UTC(year, number, 0)).toISOString().slice(0, 10);
}

/** What is still on for a day. */
export async function eventsOnDay(ask: Ask, day: string, without?: string): Promise<Whole[]> {
  const found = await eventsWith(ask, eq(v.eventDay, day), true);
  return found.filter((one) => one.current.eventDay === day && one.event.id !== without);
}

/** From today on and not cancelled. */
export async function eventsToCome(ask: Ask): Promise<Whole[]> {
  const today = businessDate(ask.at);
  const found = await eventsWith(ask, gte(v.eventDay, today), true);
  return found.filter((one) => one.current.eventDay >= today);
}

/** Customers who asked for a change that nobody answered yet, whatever the day. */
export async function eventsAsked(ask: Ask): Promise<Whole[]> {
  const a = t.answers;
  const rows = await ask.tx
    .selectDistinct({ id: a.eventId })
    .from(a)
    .innerJoin(e, and(eq(e.tenantId, a.tenantId), eq(e.id, a.eventId)))
    .where(
      and(
        ...[eq(a.tenantId, ask.session.tenantId), eq(a.kind, 'change'), isNull(e.cancelledAt)],
        sql`NOT EXISTS (SELECT 1 FROM dk_catering_versions later
              JOIN dk_catering_versions asked ON asked.tenant_id = later.tenant_id
                AND asked.id = ${a.versionId}
             WHERE later.tenant_id = ${a.tenantId} AND later.event_id = ${a.eventId}
               AND later.sent_at IS NOT NULL AND later.number > asked.number)`,
      ),
    );
  const found = await readEvents(
    ask,
    rows.map((one) => one.id),
  );
  return found.filter((one) => one.state === 'asked');
}
