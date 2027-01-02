import { data, type Tx } from '@flicker/db';
import {
  customerInput,
  displayName,
  phoneNumber,
  recordId,
  type CustomerChange,
  type CustomerInput,
  type CustomerSearch,
} from '@flicker/schemas';
import { and, count, desc, eq, gt, gte, ilike, inArray, isNull, notExists, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { recordActivity } from '../activity/record';
import { AppError } from '../src/errors';
import { confirmActor, type Principal } from '../staff/access';
import { can, type Permission } from '../staff/roles';

type CustomerRow = typeof data.customers.$inferSelect;
const t = data.customers;
const consents = data.customerConsents;
const repeats = data.customerRepeats;

/** What screens and docks get. The phone number is not in it: ask for that by itself. */
export interface Customer {
  readonly id: string;
  /** Null when only a phone number was given. */
  readonly name: string | null;
  readonly hasPhone: boolean;
  readonly messages: {
    readonly agreed: boolean;
    /** When and where they last said yes or no. Null if they were never asked. */
    readonly since: string | null;
    readonly outletId: string | null;
  };
}
/** For a dock's own records. A deleted customer has no name and stays in the list. */
export type CustomerRef = Customer & { readonly deleted: boolean };

/** Whoever writes down who waits at the door adds a name, without getting the list of customers. */
function assertMayAdd(actor: Principal): void {
  if (!can(actor.role, 'waitlist.keep')) assertMay(actor, 'customers.use');
}

/** Docks call these functions without passing the check on an address. */
function assertMay(actor: Principal, permission: Permission): void {
  if (!can(actor.role, permission)) throw new AppError('FORBIDDEN');
}

const isCustomer = (tenantId: string, id: string) => and(eq(t.tenantId, tenantId), eq(t.id, id));

/** Adds each customer's newest answer about messages. */
async function toCustomers(
  tx: Tx,
  tenantId: string,
  rows: readonly CustomerRow[],
): Promise<Customer[]> {
  if (rows.length === 0) return [];
  const answers = await tx
    .selectDistinctOn([consents.customerId])
    .from(consents)
    .where(
      and(
        eq(consents.tenantId, tenantId),
        inArray(
          consents.customerId,
          rows.map((r) => r.id),
        ),
      ),
    )
    .orderBy(consents.customerId, desc(consents.at), desc(consents.id));
  const newest = new Map(answers.map((a) => [a.customerId, a]));
  return rows.map((row) => {
    const answer = newest.get(row.id);
    return {
      id: row.id,
      name: row.name,
      hasPhone: row.phone !== null,
      messages: {
        // Without a number, or once deleted, there is nobody to send to.
        agreed: answer?.agreed === true && row.phone !== null,
        since: answer?.at.toISOString() ?? null,
        outletId: answer?.outletId ?? null,
      },
    };
  });
}

async function toCustomer(tx: Tx, tenantId: string, row: CustomerRow): Promise<Customer> {
  const [customer] = await toCustomers(tx, tenantId, [row]);
  if (customer === undefined) throw new AppError('NOT_FOUND');
  return customer;
}

/**
 * The customer, kept as they are until this transaction ends. Deleted ones are not found. To change or empty the number, take `update` at once: the
 * number is in a unique index, so Postgres wants that lock in the end. Asking for it only then is a
 * deadlock with a dock that is saving a row about them.
 */
async function lockCustomer(
  tx: Tx,
  tenantId: string,
  id: string,
  strength: 'no key update' | 'update' = 'no key update',
): Promise<CustomerRow> {
  const [row] = await tx.select().from(t).where(isCustomer(tenantId, id)).for(strength);
  if (row === undefined || row.deletedAt !== null) throw new AppError('NOT_FOUND');
  return row;
}

/**
 * Changes to who has this number take turns. Otherwise two at once could break the rule of one
 * record per number, and Postgres would write the number into its own log with the error.
 */
async function lockPhone(tx: Tx, tenantId: string, phone: string): Promise<void> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`customer:${tenantId}:${phone}`}, 0))`,
  );
}

async function findByPhone(
  tx: Tx,
  tenantId: string,
  phone: string,
): Promise<CustomerRow | undefined> {
  const [row] = await tx
    .select()
    .from(t)
    .where(and(eq(t.tenantId, tenantId), eq(t.phone, phone)));
  return row;
}

/** Whose number it is here. Nobody, if it was never saved or they were deleted. */
export async function findCustomerByPhone(
  tx: Tx,
  tenantId: string,
  phone: string,
): Promise<string | undefined> {
  return (await findByPhone(tx, tenantId, phone))?.id;
}

/**
 * Customers by id, in no particular order, deleted ones included. Ids this restaurant does not
 * have are left out.
 */
export async function getCustomers(
  tx: Tx,
  tenantId: string,
  ids: readonly string[],
): Promise<CustomerRef[]> {
  if (ids.length === 0) return [];
  const rows = await tx
    .select()
    .from(t)
    .where(and(eq(t.tenantId, tenantId), inArray(t.id, [...ids])));
  const deleted = new Set(rows.filter((r) => r.deletedAt !== null).map((r) => r.id));
  const found = await toCustomers(tx, tenantId, rows);
  return found.map((customer) => ({ ...customer, deleted: deleted.has(customer.id) }));
}

export async function getCustomer(tx: Tx, tenantId: string, id: string): Promise<Customer> {
  const [row] = await tx.select().from(t).where(isCustomer(tenantId, id));
  if (row === undefined || row.deletedAt !== null) throw new AppError('NOT_FOUND');
  return toCustomer(tx, tenantId, row);
}

export async function searchCustomers(
  tx: Tx,
  tenantId: string,
  { text = '', after, limit }: CustomerSearch,
): Promise<{ customers: Customer[]; total: number; next: string | null }> {
  // Only a whole number finds someone. Part of one would let anybody who may search, but may not
  // see numbers, work a number out digit by digit.
  const phone = phoneNumber.safeParse(text);
  const found = and(
    eq(t.tenantId, tenantId),
    isNull(t.deletedAt),
    phone.success
      ? eq(t.phone, phone.data)
      : text !== ''
        ? ilike(t.name, `%${text.replace(/[\\%_]/g, '\\$&')}%`)
        : undefined,
  );
  const [counted] = await tx.select({ total: count() }).from(t).where(found);
  const rows = await tx
    .select()
    .from(t)
    .where(
      and(
        found,
        // Compared inside the database, because a JavaScript date drops the microseconds. The row
        // of a customer deleted meanwhile is still there, so the next page still works.
        after !== undefined
          ? sql`(${t.createdAt}, ${t.id}) < (SELECT p.created_at, p.id FROM customers p
                 WHERE p.tenant_id = ${tenantId} AND p.id = ${after})`
          : undefined,
      ),
    )
    .orderBy(desc(t.createdAt), desc(t.id))
    .limit(limit + 1);
  const customers = await toCustomers(tx, tenantId, rows.slice(0, limit));
  return {
    customers,
    total: counted?.total ?? 0,
    next: rows.length > limit ? (customers.at(-1)?.id ?? null) : null,
  };
}

/**
 * Saves a customer, or finds the one who already has this phone number and leaves them as they
 * are. Always go on with the id in the answer: it may not be the one that was sent.
 */
export async function addCustomer(
  tx: Tx,
  actor: Principal,
  input: CustomerInput,
): Promise<{
  customer: Customer;
  /** False if this request was sent before, or if they were already there. */
  added: boolean;
  /** Someone else's record: they already had this number. */
  existing: boolean;
}> {
  assertMayAdd(actor);
  const { tenantId } = actor;
  // Checked here too, for docks: Postgres would log the values of a row that it refuses.
  const { id, name = null, phone = null } = customerInput.parse(input);
  if (phone !== null) await lockPhone(tx, tenantId, phone);
  // Sent before, and answered with somebody else: the same answer again, or none if they are gone.
  const [repeat] = await tx
    .select({ customerId: repeats.customerId })
    .from(repeats)
    .where(and(eq(repeats.tenantId, tenantId), eq(repeats.id, id)));
  if (repeat !== undefined) {
    const customer = await getCustomer(tx, tenantId, repeat.customerId);
    return { customer, added: false, existing: true };
  }
  const insert = () =>
    tx.insert(t).values({ tenantId, id, name, phone }).onConflictDoNothing().returning();
  let [added] = await insert();
  let found: CustomerRow | undefined;
  if (added === undefined) {
    [found] = await tx.select().from(t).where(isCustomer(tenantId, id));
    if (found === undefined && phone !== null) found = await findByPhone(tx, tenantId, phone);
    // Whoever had the number was deleted just now, so it is free. Nobody else can take it meanwhile.
    if (found === undefined) [added] = await insert();
  }
  const record = added ?? found;
  if (record === undefined) throw new AppError('CONFLICT');
  const replay = added === undefined;
  // A repeat that arrives after they were deleted must not bring them back.
  if (record.deletedAt !== null) throw new AppError('NOT_FOUND');
  if (!replay) await recordActivity(tx, actor, { action: 'customer.added', recordId: id });
  const existing = record.id !== id.toLowerCase();
  if (existing) await tx.insert(repeats).values({ tenantId, id, customerId: record.id });
  return { customer: await toCustomer(tx, tenantId, record), added: !replay, existing };
}

/**
 * For an order from a diner's phone, where nobody is signed in. Finds who has this number, or saves
 * them. Answers only the id, so that a stranger learns nothing about who is on the list.
 */
export async function addCustomerFromDiner(
  tx: Tx,
  tenantId: string,
  input: CustomerInput & { readonly phone: string },
): Promise<{ customerId: string }> {
  const { id, name = null, phone = null } = customerInput.parse(input);
  if (phone === null) throw new AppError('VALIDATION_FAILED');
  await lockPhone(tx, tenantId, phone);
  // Held, so that a name a dock writes about them now is there to be emptied if they are deleted.
  const [known] = await tx
    .select({ id: t.id })
    .from(t)
    .where(and(eq(t.tenantId, tenantId), eq(t.phone, phone)))
    .for('share');
  if (known !== undefined) return { customerId: known.id };
  const [added] = await tx.insert(t).values({ tenantId, id, name, phone }).returning({ id: t.id });
  if (added === undefined) throw new AppError('CONFLICT');
  return { customerId: added.id };
}

/**
 * For a guest who gives only their name on their own phone, where nobody is signed in. Takes no
 * number on purpose: anyone can type somebody else's. The dock makes the id, so that the same request
 * sent again is the same person. One that was deleted meanwhile is not brought back: `holdCustomer`
 * says so.
 */
export async function addNamedGuest(
  tx: Tx,
  tenantId: string,
  input: { readonly id: string; readonly name: string },
): Promise<void> {
  const { id, name = null } = customerInput.parse({ id: input.id, name: input.name });
  await tx.insert(t).values({ tenantId, id, name, phone: null }).onConflictDoNothing();
}

/**
 * Keeps them from being deleted until this transaction ends, so that what a dock writes about them
 * now is there to be emptied. Deleted ones are not found.
 */
export async function holdCustomer(tx: Tx, tenantId: string, id: string): Promise<void> {
  const [row] = await tx.select().from(t).where(isCustomer(tenantId, id)).for('share');
  if (row === undefined || row.deletedAt !== null) throw new AppError('NOT_FOUND');
}

/**
 * Gives a name to a record that has only a number. A name that is there is never replaced: that
 * needs `changeCustomer`, and the right to see the number.
 */
export async function nameCustomer(
  tx: Tx,
  actor: Principal,
  id: string,
  name: string,
): Promise<Customer> {
  assertMayAdd(actor);
  const { tenantId } = actor;
  const row = await lockCustomer(tx, tenantId, id);
  if (row.name !== null) return toCustomer(tx, tenantId, row);
  const [saved] = await tx
    .update(t)
    .set({ name: displayName.parse(name), updatedAt: new Date() })
    .where(isCustomer(tenantId, id))
    .returning();
  if (saved === undefined) throw new AppError('NOT_FOUND');
  await recordActivity(tx, actor, {
    action: 'customer.changed',
    recordId: id,
    details: { nameChanged: true },
  });
  return toCustomer(tx, tenantId, saved);
}

/** Changes the name or number. Someone else having the number is a `CONFLICT`. */
export async function changeCustomer(
  tx: Tx,
  actor: Principal,
  id: string,
  change: CustomerChange,
  changeId: string,
): Promise<Customer> {
  const { tenantId } = actor;
  await confirmActor(tx, actor, 'customers.phone');
  if (change.phone != null) await lockPhone(tx, tenantId, change.phone);
  const strength = change.phone !== undefined ? 'update' : 'no key update';
  const before = await lockCustomer(tx, tenantId, id, strength);
  const name = change.name !== undefined ? change.name : before.name;
  const phone = change.phone !== undefined ? change.phone : before.phone;
  if (name === null && phone === null) throw new AppError('VALIDATION_FAILED');
  const nameChanged = name !== before.name;
  const phoneChanged = phone !== before.phone;
  if (!nameChanged && !phoneChanged) return toCustomer(tx, tenantId, before);
  if (phoneChanged && phone !== null && (await findByPhone(tx, tenantId, phone)) !== undefined) {
    throw new AppError('CONFLICT');
  }
  // They agreed for the old number. Whoever has the new one is asked again.
  const wasAgreed = (await toCustomer(tx, tenantId, before)).messages.agreed;
  const messagesStopped = phoneChanged && wasAgreed;
  if (messagesStopped) {
    const outletId = actor.kind === 'staff' ? actor.device.outletId : null;
    await tx
      .insert(consents)
      .values({ tenantId, id: changeId, customerId: id, agreed: false, outletId });
  }
  const [saved] = await tx
    .update(t)
    .set({ name, phone, updatedAt: new Date() })
    .where(isCustomer(tenantId, id))
    .returning();
  if (saved === undefined) throw new AppError('NOT_FOUND');
  await recordActivity(tx, actor, {
    action: 'customer.changed',
    recordId: id,
    details: {
      ...(nameChanged ? { nameChanged } : {}),
      ...(phoneChanged ? { phoneChanged } : {}),
      ...(messagesStopped ? { messagesStopped } : {}),
    },
  });
  return toCustomer(tx, tenantId, saved);
}

/** The number itself, for one customer at a time. Each look is in the activity log. */
export async function showCustomerPhone(
  tx: Tx,
  actor: Principal,
  id: string,
): Promise<string | null> {
  assertMay(actor, 'customers.phone');
  const [row] = await tx.select().from(t).where(isCustomer(actor.tenantId, id));
  if (row === undefined || row.deletedAt !== null) throw new AppError('NOT_FOUND');
  if (row.phone !== null) {
    await recordActivity(tx, actor, { action: 'customer.phone_shown', recordId: row.id });
  }
  return row.phone;
}

/**
 * Names and numbers of those a rider is on the way to. Give only the customers of runs that are with
 * this very person now, and write in the activity log when a run is given to them.
 */
export async function getCarriedCustomers(
  tx: Tx,
  actor: Principal,
  ids: readonly string[],
): Promise<Map<string, { readonly name: string | null; readonly phone: string | null }>> {
  assertMay(actor, 'deliveries.carry');
  if (ids.length === 0) return new Map();
  const rows = await tx
    .select({ id: t.id, name: t.name, phone: t.phone })
    .from(t)
    .where(and(eq(t.tenantId, actor.tenantId), inArray(t.id, [...ids]), isNull(t.deletedAt)));
  return new Map(rows.map(({ id, name, phone }) => [id, { name, phone }]));
}

/** Records a yes or no to messages, with the time and the place. */
export async function setMessageConsent(
  tx: Tx,
  actor: Principal,
  answer: {
    /** The request's record id. The same answer sent again changes nothing. */
    readonly id: string;
    readonly customerId: string;
    readonly agreed: boolean;
    /** Needed for a yes from an owner signed in by email. A shared device's own place wins. */
    readonly outletId?: string | undefined;
  },
): Promise<Customer> {
  assertMay(actor, 'customers.use');
  const { tenantId } = actor;
  const { agreed } = answer;
  const customerId = recordId.parse(answer.customerId).toLowerCase();
  // One answer at a time for each customer, so that the newest time is the last answer.
  const row = await lockCustomer(tx, tenantId, customerId);
  const outletId = actor.kind === 'staff' ? actor.device.outletId : (answer.outletId ?? null);
  if (agreed && (outletId === null || row.phone === null)) throw new AppError('VALIDATION_FAILED');
  const saved = await tx
    .insert(consents)
    .values({ tenantId, id: answer.id, customerId, agreed, outletId })
    .onConflictDoNothing()
    .returning({ id: consents.id });
  if (saved.length > 0) {
    await recordActivity(tx, actor, {
      action: agreed ? 'customer.messages_agreed' : 'customer.messages_stopped',
      recordId: customerId,
      ...(outletId !== null ? { details: { outletId } } : {}),
    });
  } else {
    // A true repeat says the same. Anything else was not saved, and must not look as if it was.
    const [earlier] = await tx
      .select()
      .from(consents)
      .where(and(eq(consents.tenantId, tenantId), eq(consents.id, answer.id)));
    if (earlier?.customerId !== customerId || earlier.agreed !== agreed) {
      throw new AppError('CONFLICT');
    }
  }
  return toCustomer(tx, tenantId, row);
}

/**
 * A guest stops messages by themselves, on a page that only they have the address of. Nobody is signed
 * in, so there is no entry in the activity log: the answer itself is kept, with its time.
 */
export async function stopMessagesFromGuest(
  tx: Tx,
  tenantId: string,
  answer: { readonly id: string; readonly customerId: string },
): Promise<{ readonly stopped: boolean }> {
  const row = await lockCustomer(tx, tenantId, answer.customerId);
  const { messages } = await toCustomer(tx, tenantId, row);
  // The last answer was no already.
  if (messages.since !== null && !messages.agreed) return { stopped: false };
  const { id, customerId } = answer;
  const saved = await tx
    .insert(consents)
    .values({ tenantId, id, customerId, agreed: false, outletId: null })
    .onConflictDoNothing()
    .returning({ id: consents.id });
  // An id that was used for another answer would otherwise leave the yes in place.
  if (saved.length === 0) throw new AppError('CONFLICT');
  return { stopped: true };
}

/**
 * A guest wrote to the restaurant themselves and asked for its messages, so that the number is theirs
 * and nobody else answers for them. Without a place it is the first outlet's.
 */
export async function agreeFromGuest(
  tx: Tx,
  tenantId: string,
  answer: {
    readonly id: string;
    readonly customerId: string;
    readonly outletId?: string | undefined;
  },
): Promise<void> {
  const { id, customerId } = answer;
  const row = await lockCustomer(tx, tenantId, customerId);
  if (row.phone === null) throw new AppError('VALIDATION_FAILED');
  let { outletId } = answer;
  if (outletId === undefined) {
    const o = data.outlets;
    const [first] = await tx
      .select({ id: o.id })
      .from(o)
      .where(eq(o.tenantId, tenantId))
      .orderBy(o.createdAt, o.id)
      .limit(1);
    outletId = first?.id;
  }
  const saved = await tx
    .insert(consents)
    .values({ tenantId, id, customerId, agreed: true, outletId })
    .onConflictDoNothing()
    .returning({ id: consents.id });
  if (saved.length === 0) throw new AppError('CONFLICT');
}

/** Which of these yeses still hold: nobody said no for that customer since, whoever said yes again. */
export async function standingConsents(
  tx: Tx,
  tenantId: string,
  ids: readonly string[],
): Promise<ReadonlySet<string>> {
  if (ids.length === 0) return new Set();
  const later = alias(consents, 'later');
  const rows = await tx
    .select({ id: consents.id })
    .from(consents)
    .where(
      and(
        ...[eq(consents.tenantId, tenantId), inArray(consents.id, [...ids])],
        eq(consents.agreed, true),
        notExists(
          tx
            .select({ id: later.id })
            .from(later)
            .where(
              and(
                ...[eq(later.tenantId, tenantId), eq(later.customerId, consents.customerId)],
                ...[eq(later.agreed, false), gte(later.at, consents.at)],
              ),
            ),
        ),
      ),
    );
  return new Set(rows.map((r) => r.id));
}

/** Whether they or somebody for them said no after this moment, also if a yes came later. */
export async function saidNoAfter(
  tx: Tx,
  tenantId: string,
  customerId: string,
  moment: Date,
): Promise<boolean> {
  const [no] = await tx
    .select({ id: consents.id })
    .from(consents)
    .where(
      and(
        ...[eq(consents.tenantId, tenantId), eq(consents.customerId, customerId)],
        ...[eq(consents.agreed, false), gt(consents.at, moment)],
      ),
    )
    .limit(1);
  return no !== undefined;
}

/**
 * The number for a message that the server sends by itself, where nobody is signed in. Null unless
 * they have agreed and not stopped since. Never show it to anyone: people use `showCustomerPhone`.
 */
export async function phoneForMessage(
  tx: Tx,
  tenantId: string,
  id: string,
): Promise<string | null> {
  const [row] = await tx.select().from(t).where(isCustomer(tenantId, id));
  if (row === undefined || row.deletedAt !== null) return null;
  return (await toCustomer(tx, tenantId, row)).messages.agreed ? row.phone : null;
}

/** Removes the name and the number for good. The id stays, so bills are not touched. */
export async function deleteCustomer(tx: Tx, actor: Principal, id: string): Promise<void> {
  const { tenantId } = actor;
  await confirmActor(tx, actor, 'customers.delete');
  const [row] = await tx.select().from(t).where(isCustomer(tenantId, id)).for('update'); // Like `lockCustomer`.
  if (row === undefined) throw new AppError('NOT_FOUND');
  if (row.deletedAt !== null) return;
  const at = new Date();
  await tx
    .update(t)
    .set({ name: null, phone: null, updatedAt: at, deletedAt: at })
    .where(isCustomer(tenantId, id));
  await recordActivity(tx, actor, { action: 'customer.deleted', recordId: id });
}
