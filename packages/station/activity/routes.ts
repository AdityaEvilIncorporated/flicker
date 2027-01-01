import { data, type Database } from '@flicker/db';
import { recordId } from '@flicker/schemas';
import { aliasedTable, and, desc, eq, gte, inArray, isNotNull, like, lt, sql } from 'drizzle-orm';
import type { Hono, MiddlewareHandler } from 'hono';
import { z } from 'zod';
import type { StationEnv } from '../src/app';
import { AppError } from '../src/errors';
import { getPrincipal, sessionOf } from '../staff/access';
import type { ApprovalAction } from '../staff/roles';
import type { StaffService } from '../staff/service';
import { recordActivity } from './record';

const log = data.activityLog;
const PAGE = 50;

const VOIDS: ApprovalAction[] = ['bills.void', 'payments.reverse', 'orders.cancel_accepted'];
const DISCOUNTS: ApprovalAction[] = ['discounts.give', 'prices.override'];

/** The filters on the activity screen. */
const GROUPS = {
  approved: isNotNull(log.approvedBy),
  voids: inArray(log.action, VOIDS),
  discounts: inArray(log.action, DISCOUNTS),
  devices: like(log.action, 'device.%'),
  staff: like(log.action, 'staff.%'),
};

const day = z.iso.date().refine((d) => d >= '2000');
const query = z.strictObject({
  /** Days in India, both included. */
  from: day.optional(),
  to: day.optional(),
  group: z.enum(Object.keys(GROUPS) as [keyof typeof GROUPS]).optional(),
  staffId: recordId.optional(),
  /** The last entry of the page before. */
  after: recordId.optional(),
});

/** Midnight in India, which has no summer time. */
const startOfDay = (date: string) => new Date(`${date}T00:00:00+05:30`);
const DAY_MS = 24 * 60 * 60_000;

export interface ActivityOptions {
  readonly dataDb: Database;
  readonly staff: Pick<StaffService, 'requireStaff'>;
}

/** `GET /api/activity`: the log, newest first. */
export function mountActivity(app: Hono<StationEnv>, { dataDb, staff }: ActivityOptions): void {
  const person = data.staff;
  const approver = aliasedTable(data.staff, 'approver');

  app.get('/api/activity', staff.requireStaff('reports.view'), async (c) => {
    const principal = getPrincipal(c);
    if (principal === undefined) throw new AppError('UNAUTHORIZED');
    const { tenantId } = principal;
    const { from, to, group, staffId, after } = query.parse(c.req.query());

    const rows = await dataDb.withTenant(sessionOf(principal), (tx) =>
      tx
        .select({
          entry: log,
          staffName: person.name,
          approverName: approver.name,
          deviceName: data.devices.name,
        })
        .from(log)
        .leftJoin(person, and(eq(person.tenantId, log.tenantId), eq(person.id, log.staffId)))
        .leftJoin(
          approver,
          and(eq(approver.tenantId, log.tenantId), eq(approver.id, log.approvedBy)),
        )
        .leftJoin(
          data.devices,
          and(eq(data.devices.tenantId, log.tenantId), eq(data.devices.id, log.deviceId)),
        )
        .where(
          and(
            eq(log.tenantId, tenantId),
            from !== undefined ? gte(log.at, startOfDay(from)) : undefined,
            to !== undefined ? lt(log.at, new Date(startOfDay(to).getTime() + DAY_MS)) : undefined,
            group !== undefined ? GROUPS[group] : undefined,
            staffId !== undefined ? eq(log.staffId, staffId) : undefined,
            // Compared inside the database, because a JavaScript date drops the microseconds.
            after !== undefined
              ? sql`(${log.at}, ${log.id}) < (SELECT e.at, e.id FROM activity_log e
                     WHERE e.tenant_id = ${tenantId} AND e.id = ${after})`
              : undefined,
          ),
        )
        .orderBy(desc(log.at), desc(log.id))
        .limit(PAGE + 1),
    );
    const page = rows.slice(0, PAGE);
    return c.json({
      entries: page.map(({ entry, staffName, approverName, deviceName }) => ({
        id: entry.id,
        at: entry.at.toISOString(),
        by: { kind: entry.actorKind, staffId: entry.staffId, name: staffName },
        approvedBy:
          entry.approvedBy !== null ? { staffId: entry.approvedBy, name: approverName } : null,
        device: entry.deviceId !== null ? { id: entry.deviceId, name: deviceName } : null,
        action: entry.action,
        recordId: entry.recordId,
        amountPaise: entry.amountPaise,
        details: entry.details,
      })),
      next: rows.length > PAGE ? (page.at(-1)?.entry.id ?? null) : null,
    });
  });
}

/**
 * For the routes that switch a dock on or off, after `requireStaff`. Switches live in the other
 * database, so one transaction cannot hold both (L-067). The request is therefore logged before
 * the switch and the result after it: a crash in between leaves a request without a result, and
 * never a switch that nobody can explain. Switching again is harmless and logs the result.
 */
export function logDockSwitch(
  dataDb: Database,
  dockIds: readonly string[],
  on: boolean,
): MiddlewareHandler<StationEnv> {
  return async (c, next) => {
    const actor = getPrincipal(c);
    if (actor === undefined) throw new AppError('UNAUTHORIZED');
    const dock = c.req.param('dockId');
    // Only a known dock's id is logged: the address is something a person can type.
    if (dock === undefined || !dockIds.includes(dock)) throw new AppError('NOT_FOUND');
    const save = (action: 'dock.switch_asked' | 'dock.switched') =>
      dataDb.withTenant({ tenantId: actor.tenantId }, (tx) =>
        recordActivity(tx, actor, { action, details: { dock, on } }),
      );
    await save('dock.switch_asked');
    await next();
    if (c.res.ok) await save('dock.switched');
  };
}
