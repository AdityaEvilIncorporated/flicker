import { randomUUID } from 'node:crypto';
import { data } from '@flicker/db';
import { businessDate } from '@flicker/money';
import { addCustomer, holdCustomer, nameCustomer } from '@flicker/station/customers';
import { can } from '@flicker/station/staff';
import { and, asc, desc, eq, isNotNull, ne, sql } from 'drizzle-orm';
import * as t from '../db/schema';
import type { AddBody, EndBody } from '../offline-bodies';
import { type CancelReason } from '../rules';
import { handedIn } from './cash';
import type { CustomerTyped, DeliveryChange, DeliveryInput } from './input';
import {
  addStep,
  deliveryOf,
  findDelivery,
  linesOf,
  lockDeliveries,
  refuse,
  stepOfChange,
  stepsOf,
  type Act,
  type Delivery,
  type PersonAct,
  type Place,
} from './store';

const d = t.deliveries;

/** The apps that were used here, as they were written first. */
export async function appsOf({ tx, session }: Place): Promise<string[]> {
  const rows = await tx
    .select({ app: sql<string>`(array_agg(${d.app} ORDER BY ${d.createdAt}))[1]` })
    .from(d)
    .where(and(eq(d.tenantId, session.tenantId), isNotNull(d.app)))
    .groupBy(sql`lower(${d.app})`)
    .orderBy(sql`count(*) DESC`, sql`lower(${d.app})`);
  return rows.map((one) => one.app);
}

/** The name as it is written here already. Refuses a number that this app gave another order. */
async function appFor(
  place: Place,
  app: { readonly name: string; readonly number: string } | null,
  deliveryId: string,
): Promise<{ app: string | null; appNumber: string | null }> {
  if (app === null) return { app: null, appNumber: null };
  const { tx, session } = place;
  const [other] = await tx
    .select({ id: d.id })
    .from(d)
    .where(
      and(
        ...[eq(d.tenantId, session.tenantId), sql`lower(${d.app}) = lower(${app.name})`],
        ...[eq(d.appNumber, app.number), ne(d.id, deliveryId)],
      ),
    );
  if (other !== undefined) refuse('number_taken', { deliveryId: other.id });
  const known = (await appsOf(place)).find((one) => one.toLowerCase() === app.name.toLowerCase());
  return { app: known ?? app.name, appNumber: app.number };
}

/** Finds or saves who it is for. They cannot be deleted while an address is written beside them. */
async function customerFor(act: PersonAct, typed: CustomerTyped): Promise<string> {
  const { tx, principal, session } = act;
  const { id, name, phone } = typed;
  const { customer, existing } = await addCustomer(tx, principal, {
    ...{ id, ...(name === undefined ? {} : { name }), ...(phone === undefined ? {} : { phone }) },
  });
  if (existing && customer.name === null && name !== undefined) {
    await nameCustomer(tx, principal, customer.id, name);
  }
  await holdCustomer(tx, session.tenantId, customer.id);
  return customer.id;
}

/** One that staff typed. Sent twice, it is there once. */
export async function addDelivery(
  act: Act | PersonAct,
  input: DeliveryInput | AddBody,
): Promise<{ id: string }> {
  await lockDeliveries(act);
  const { tx, session, changeId: id } = act;
  const { tenantId } = session;
  const earlier = await findDelivery(act, id);
  if (earlier !== undefined) {
    const lines = (await linesOf(act, [id])).get(id) ?? [];
    const same =
      earlier.orderId === null &&
      lines.length === input.lines.length &&
      lines.every((one, n) => {
        const sent = input.lines[n];
        return one.name === sent?.name && one.quantity === sent.count;
      });
    return same ? { id } : refuse('id_used');
  }
  const app = await appFor(act, input.app, id);
  let who: Pick<Delivery, 'customerId' | 'address'> = { customerId: null, address: null };
  if ('customer' in input && input.customer !== null && 'principal' in act) {
    who = { customerId: await customerFor(act, input.customer), address: input.address };
  }
  await tx.insert(d).values({
    ...{ tenantId, id, ...app, ...who, day: businessDate(act.at), takenAt: act.at },
    ...{ totalPaise: input.totalPaise, collectPaise: input.collectPaise },
    ...{ byStaffId: act.staffId, deviceId: act.deviceId, madeOffline: act.offline },
  });
  if (input.lines.length > 0) {
    await tx.insert(t.lines).values(
      input.lines.map(({ name, count }, position) => ({
        ...{ tenantId, id: randomUUID(), deliveryId: id, position, name },
        ...{ unit: 'piece' as const, quantity: count },
      })),
    );
  }
  await act.log({ action: 'delivery.added', recordId: id, amountPaise: input.totalPaise });
  return { id };
}

export async function changeDelivery(
  act: PersonAct,
  id: string,
  change: DeliveryChange,
): Promise<{ id: string }> {
  await lockDeliveries(act);
  const before = await deliveryOf(act, id);
  if (before.stage === 'cancelled') refuse('moved_on', { stage: before.stage });
  // The order has the sum. What is to be collected may still differ, such as with tax on top.
  if (before.orderId !== null && change.totalPaise !== undefined) refuse('in_orders');
  const set: Partial<Delivery> = {};
  if (change.app !== undefined) Object.assign(set, await appFor(act, change.app, id));
  if (change.customer !== undefined) set.customerId = await customerFor(act, change.customer);
  const customerId = set.customerId ?? before.customerId;
  if (change.address !== undefined) {
    if (change.address !== null) {
      if (customerId === null) refuse('customer_needed');
      if (set.customerId === undefined) await holdCustomer(act.tx, before.tenantId, customerId);
    }
    set.address = change.address;
  }
  if (change.totalPaise !== undefined) set.totalPaise = change.totalPaise;
  if (change.collectPaise !== undefined) set.collectPaise = change.collectPaise;
  if (Object.keys(set).length > 0) {
    await act.tx
      .update(d)
      .set(set)
      .where(and(eq(d.tenantId, before.tenantId), eq(d.id, id)));
    await act.log({
      ...{ action: 'delivery.changed', recordId: id },
      details: {
        ...(change.totalPaise === undefined
          ? {}
          : { beforePaise: before.totalPaise, afterPaise: change.totalPaise }),
      },
    });
  }
  return { id };
}

/** A tick on one line. It can be taken off again until the packet has left. */
export async function tickLine(act: Act, lineId: string, packed: boolean) {
  await lockDeliveries(act);
  const l = t.lines;
  const mine = and(eq(l.tenantId, act.session.tenantId), eq(l.id, lineId));
  const [line] = await act.tx.select().from(l).where(mine);
  if (line === undefined || line.cancelledAt !== null) refuse('not_found');
  const { stage, id } = await deliveryOf(act, line.deliveryId);
  if (stage !== 'new' && stage !== 'packed') refuse('moved_on', { stage });
  if ((line.packedAt !== null) !== packed) {
    await act.tx
      .update(l)
      .set({ packedAt: packed ? act.at : null, packedBy: packed ? act.staffId : null })
      .where(mine);
  }
  return { id };
}

async function allTicked(act: Act, id: string): Promise<void> {
  const lines = (await linesOf(act, [id])).get(id) ?? [];
  const left = lines.filter((one) => one.cancelledAt === null && one.packedAt === null);
  if (left.length > 0) refuse('not_ticked', { lineIds: left.map((one) => one.id) });
}

const sameStep = (row: { deliveryId: string; step: string }, id: string, step: string) =>
  row.deliveryId === id && row.step === step ? { id } : refuse('id_used');

export async function packDelivery(act: Act, id: string) {
  await lockDeliveries(act);
  const before = await stepOfChange(act);
  if (before) return sameStep(before, id, 'packed');
  const delivery = await deliveryOf(act, id);
  // Two people packed it together.
  if (delivery.stage === 'packed') return { id };
  await allTicked(act, id);
  await addStep(act, delivery, 'packed');
  return { id };
}

/** Everybody here who may carry something. */
export async function ridersOf({ tx, session }: Place) {
  const s = data.staff;
  const rows = await tx
    .select({ id: s.id, name: s.name, role: s.role })
    .from(s)
    .where(and(eq(s.tenantId, session.tenantId), s.active))
    .orderBy(asc(sql`lower(${s.name})`), asc(s.id));
  return rows.filter((one) => can(one.role, 'deliveries.carry'));
}

/** Gives it to one of ours, or to the app's own rider (null). */
export async function sendDelivery(act: Act, id: string, riderStaffId: string | null) {
  await lockDeliveries(act);
  const before = await stepOfChange(act);
  if (before) return sameStep(before, id, 'sent');
  const delivery = await deliveryOf(act, id);
  await allTicked(act, id);
  if (riderStaffId !== null && !(await ridersOf(act)).some((one) => one.id === riderStaffId)) {
    refuse('no_rider');
  }
  await addStep(act, delivery, 'sent', { riderStaffId });
  // From now on the rider can read the customer's number, so the log says who got it.
  await act.log({
    ...{ action: 'delivery.sent', recordId: id },
    ...(riderStaffId === null ? {} : { details: { rider: riderStaffId } }),
  });
  return { id };
}

/**
 * Delivered, or came back. `only` is the rider who says so: then it has to be their run. Somebody at
 * the counter may say it for them, and the cash is still with the rider.
 */
export async function endRun(act: Act, body: EndBody, only?: string) {
  await lockDeliveries(act);
  const { deliveryId: id, step } = body;
  const before = await stepOfChange(act);
  if (before) return sameStep(before, id, step);
  const delivery = await deliveryOf(act, id);
  const { riderStaffId } = delivery;
  if (only !== undefined && riderStaffId !== only) refuse('not_yours');
  const cashPaise = body.step === 'delivered' ? body.cashPaise : null;
  if (delivery.stage === step) {
    // The counter said the same already. Another sum is for people to look at.
    const last = (await stepsOf(act, id)).at(-1);
    if (last?.cashPaise === cashPaise) return { id };
  }
  if (cashPaise !== null && cashPaise > 0 && riderStaffId === null) refuse('no_rider');
  await addStep(act, delivery, step, {
    riderStaffId,
    ...(body.step === 'delivered' ? { cashPaise } : { reason: body.reason }),
  });
  await act.log({
    ...{ action: `delivery.${step}`, recordId: id },
    ...(cashPaise === null ? {} : { amountPaise: cashPaise }),
  });
  return { id };
}

export async function cancelDelivery(act: Act, id: string, reason: CancelReason) {
  await lockDeliveries(act);
  const before = await stepOfChange(act);
  if (before) return sameStep(before, id, 'cancelled');
  const delivery = await deliveryOf(act, id);
  // Otherwise the kitchen goes on cooking it.
  if (delivery.orderId !== null && (await hasLines(act, id))) refuse('in_orders');
  await addStep(act, delivery, 'cancelled', { reason });
  await act.log({ action: 'delivery.cancelled', recordId: id, details: { reason } });
  return { id };
}
/** An order that came back is past cancelling in Orders, and may be closed here. */
async function hasLines(act: Act, id: string): Promise<boolean> {
  const { stage } = await deliveryOf(act, id);
  if (stage === 'came_back') return false;
  return ((await linesOf(act, [id])).get(id) ?? []).some((one) => one.cancelledAt === null);
}

/** The wrong button was pressed. It is on its way again, and cash that was typed does not count. */
export async function reopenDelivery(act: Act, id: string) {
  await lockDeliveries(act);
  const before = await stepOfChange(act);
  if (before) return sameStep(before, id, 'reopened');
  const delivery = await deliveryOf(act, id);
  const last = (await stepsOf(act, id)).at(-1);
  if (last === undefined) refuse('moved_on', { stage: delivery.stage });
  if (await handedIn(act, last.id)) refuse('cash_handed_in');
  await addStep(act, delivery, 'reopened', {
    ...{ undoes: last.id, riderStaffId: delivery.riderStaffId },
  });
  await act.log({
    ...{ action: 'delivery.reopened', recordId: id },
    ...(last.cashPaise === null ? {} : { amountPaise: last.cashPaise }),
  });
  return { id };
}

/** Where this customer's last delivery went. */
export async function lastAddress(
  { tx, session }: Place,
  customerId: string,
): Promise<string | null> {
  const [row] = await tx
    .select({ address: d.address })
    .from(d)
    .where(
      and(
        ...[eq(d.tenantId, session.tenantId), eq(d.customerId, customerId)],
        isNotNull(d.address),
      ),
    )
    .orderBy(desc(d.takenAt))
    .limit(1);
  return row?.address ?? null;
}
