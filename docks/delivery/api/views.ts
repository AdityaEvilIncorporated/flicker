import { businessDate } from '@flicker/money';
import type { PageInput } from '@flicker/dock-sdk';
import { toPage } from '@flicker/dock-sdk';
import { getCarriedCustomers, getCustomers } from '@flicker/station/customers';
import { can, type Principal } from '@flicker/station/staff';
import { and, asc, eq, gte, inArray, isNotNull, or, sql, desc } from 'drizzle-orm';
import * as t from '../db/schema';
import { isOpen, toCollect, unbilledPaise } from '../rules';
import { heldBy } from './cash';
import {
  findDelivery,
  linesOf,
  namesOf,
  stepsOf,
  type Delivery,
  type Line,
  type Place,
} from './store';

const d = t.deliveries;

const lineView = (one: Line) => ({
  ...{ id: one.id, name: one.name, details: one.details, unit: one.unit, quantity: one.quantity },
  ...{ isCancelled: one.cancelledAt !== null, isPacked: one.packedAt !== null },
});

/** Who packs sees what goes in and what it is called. No customer and no money. */
function packView(one: Delivery, lines: readonly Line[], names: ReadonlyMap<string, string>) {
  return {
    ...{ id: one.id, orderId: one.orderId, orderLabel: one.orderLabel },
    ...{ app: one.app, appNumber: one.appNumber, stage: one.stage },
    ...{ takenAt: one.takenAt.toISOString(), day: one.day },
    riderStaffId: one.riderStaffId,
    rider: names.get(one.riderStaffId ?? '') ?? null,
    lines: lines.map(lineView),
  };
}

async function views(place: Place, principal: Principal, rows: readonly Delivery[]) {
  const lines = await linesOf(
    place,
    rows.map((one) => one.id),
  );
  const names = await namesOf(
    place,
    rows.map((one) => one.riderStaffId),
  );
  const all = rows.map((one) => ({
    row: one,
    view: packView(one, lines.get(one.id) ?? [], names),
  }));
  if (!can(principal.role, 'deliveries.manage')) return all.map((one) => one.view);
  const people = await getCustomers(
    place.tx,
    place.session.tenantId,
    rows.flatMap((one) => one.customerId ?? []),
  );
  const who = new Map(people.map((one) => [one.id, one]));
  return all.map(({ row, view }) => {
    const customer = who.get(row.customerId ?? '');
    return {
      ...view,
      customer:
        customer === undefined || customer.deleted
          ? null
          : { id: customer.id, name: customer.name, hasPhone: customer.hasPhone },
      ...{ address: row.address, totalPaise: row.totalPaise, orderPaid: row.orderPaid },
      collectPaise: toCollect(row),
      taxMayFollow:
        row.orderId !== null &&
        row.collectPaise === null &&
        !row.orderPaid &&
        unbilledPaise(row) > 0,
    };
  });
}

/** What somebody here still has to do, the oldest first, and what came back today. */
export async function readOpen(place: Place, principal: Principal, now: Date) {
  const { tx, session } = place;
  const open = or(
    inArray(d.stage, ['new', 'packed']),
    and(eq(d.stage, 'sent'), isNotNull(d.riderStaffId)),
    and(eq(d.stage, 'came_back'), gte(d.day, businessDate(new Date(now.getTime() - 86_400_000)))),
  );
  const mine = and(eq(d.tenantId, session.tenantId), open);
  const rows = await tx.select().from(d).where(mine).orderBy(asc(d.takenAt), asc(d.id)).limit(200);
  return { deliveries: await views(place, principal, rows), total: await tx.$count(d, mine) };
}

/** The whole log, the newest first. */
export async function readLog(place: Place, principal: Principal, { after, limit }: PageInput) {
  const { tx, session } = place;
  const ours = eq(d.tenantId, session.tenantId);
  const older =
    after === undefined
      ? undefined
      : sql`(${d.takenAt}, ${d.id}) < (SELECT p.taken_at, p.id FROM dk_delivery_deliveries p
             WHERE p.tenant_id = ${session.tenantId} AND p.id = ${after})`;
  const found = await tx
    .select()
    .from(d)
    .where(and(ours, older))
    .orderBy(desc(d.takenAt), desc(d.id))
    .limit(limit + 1);
  const { rows, next } = toPage(found, limit);
  return {
    deliveries: await views(place, principal, rows),
    ...{ total: await tx.$count(d, ours), next },
  };
}

/** One with everything that happened to it. */
export async function readDelivery(place: Place, principal: Principal, id: string) {
  const row = await findDelivery(place, id);
  if (row === undefined) return undefined;
  const [view] = await views(place, principal, [row]);
  const steps = await stepsOf(place, id);
  const names = await namesOf(
    place,
    steps.flatMap((one) => [one.byStaffId, one.riderStaffId]),
  );
  const money = can(principal.role, 'deliveries.manage');
  return {
    ...view,
    steps: steps.map((one) => ({
      ...{ id: one.id, step: one.step, reason: one.reason, at: one.at.toISOString() },
      cashPaise: money ? one.cashPaise : null,
      rider: names.get(one.riderStaffId ?? '') ?? null,
      by: names.get(one.byStaffId ?? '') ?? null,
    })),
  };
}

/**
 * The runs that are with this rider now, with where to go and whom to call. Of a run that ended only
 * what it was called and what they took is left, so that nobody keeps a list of addresses.
 */
export async function readRuns(place: Place, principal: Principal, now: Date) {
  const { tx, session } = place;
  if (principal.kind !== 'staff') return { runs: [], ended: [], heldPaise: 0 };
  const me = principal.staffId;
  const mine = and(eq(d.tenantId, session.tenantId), eq(d.riderStaffId, me));
  const rows = await tx
    .select()
    .from(d)
    .where(and(mine, eq(d.stage, 'sent')))
    .orderBy(asc(d.takenAt), asc(d.id));
  const lines = await linesOf(
    place,
    rows.map((one) => one.id),
  );
  const people = await getCarriedCustomers(
    tx,
    principal,
    rows.flatMap((one) => one.customerId ?? []),
  );
  const s = t.steps;
  const midnight = new Date(`${businessDate(now)}T00:00:00+05:30`);
  const ended = await tx
    .selectDistinctOn([s.deliveryId], {
      ...{ id: d.id, app: d.app, appNumber: d.appNumber, orderLabel: d.orderLabel },
      ...{ step: s.step, cashPaise: s.cashPaise, at: s.at },
    })
    .from(s)
    .innerJoin(d, and(eq(d.tenantId, s.tenantId), eq(d.id, s.deliveryId)))
    .where(
      and(
        ...[eq(s.tenantId, session.tenantId), eq(s.riderStaffId, me), gte(s.at, midnight)],
        ...[inArray(s.step, ['delivered', 'came_back']), eq(d.stage, s.step)],
      ),
    )
    .orderBy(s.deliveryId, desc(s.createdAt));
  return {
    runs: rows.map((one) => ({
      ...{ id: one.id, app: one.app, appNumber: one.appNumber, orderLabel: one.orderLabel },
      ...{ address: one.address, collectPaise: toCollect(one) },
      name: people.get(one.customerId ?? '')?.name ?? null,
      phone: people.get(one.customerId ?? '')?.phone ?? null,
      lines: (lines.get(one.id) ?? [])
        .filter((line) => line.cancelledAt === null)
        .map(({ name, unit, quantity }) => ({ name, unit, quantity })),
    })),
    ended: ended
      .sort((a, b) => b.at.getTime() - a.at.getTime())
      .map((one) => ({ ...one, at: one.at.toISOString() })),
    heldPaise: await heldBy(place, me),
  };
}

/** For the question before the feature is switched off. */
export async function openDeliveries({ tx, session }: Place) {
  const mine = and(
    eq(d.tenantId, session.tenantId),
    or(inArray(d.stage, ['new', 'packed']), and(eq(d.stage, 'sent'), isNotNull(d.riderStaffId))),
  );
  const rows = await tx.select().from(d).where(mine).orderBy(desc(d.takenAt)).limit(50);
  return { rows: rows.filter(isOpen), total: await tx.$count(d, mine) };
}
