import { data, type TenantSession, type Tx } from '@flicker/db';
import type { JobState } from '@flicker/schemas';
import { tellScreens } from '@flicker/station/live';
import { can, type Permission, type Principal } from '@flicker/station/staff';
import { and, eq, isNull, sql } from 'drizzle-orm';
import * as t from '../db/schema';
import { printingManifest } from '../manifest';

/** Leaves the transaction, so that a refused change keeps nothing. */
export class Refused extends Error {
  constructor(readonly refusal: Readonly<Record<string, unknown>> & { readonly reason: string }) {
    super('The change was refused');
  }
}
export function refuse(reason: string, details: Readonly<Record<string, unknown>> = {}): never {
  throw new Refused({ reason, ...details });
}

/** Everything is done through its `tx`. */
export interface Work {
  readonly tx: Tx;
  readonly session: TenantSession;
  readonly now: Date;
}

export type Printer = typeof t.printers.$inferSelect;
export type Job = typeof t.jobs.$inferSelect;

export const tell = (session: TenantSession, id: string) =>
  tellScreens(session, printingManifest, id);
export const at = (time: Date) => sql`${time.toISOString()}::timestamptz`;

/**
 * Who may see and print each kind. A bill has prices and what a guest had, so the kitchen sees only
 * its own slips.
 */
const RIGHTS: Readonly<Record<t.JobKind, readonly Permission[]>> = {
  bill: ['payments.collect'],
  kitchen: ['orders.take', 'kitchen.tickets'],
  test: ['orders.take', 'kitchen.tickets'],
};
export const mayPrint = (person: Pick<Principal, 'role'>, kind: t.JobKind): boolean =>
  RIGHTS[kind].some((p) => can(person.role, p));
export const kindsFor = (person: Pick<Principal, 'role'>): t.JobKind[] =>
  (['bill', 'kitchen', 'test'] as const).filter((kind) => mayPrint(person, kind));
export const BILL_RIGHT = RIGHTS.bill;
export const KITCHEN_RIGHT = RIGHTS.kitchen;

const DEFAULTS = { bills: 'ask', kitchen: 'always', footer: null, logoId: null } as const;
export interface Settings {
  readonly bills: t.Wish;
  readonly kitchen: t.Wish;
  readonly footer: string | null;
  /** Fetch the picture again when this is another one. */
  readonly logoId: string | null;
}
export async function readSettings(tx: Tx, { tenantId }: TenantSession): Promise<Settings> {
  const { bills, kitchen, footer, logoId } = t.settings;
  const [row] = await tx
    .select({ bills, kitchen, footer, logoId })
    .from(t.settings)
    .where(eq(t.settings.tenantId, tenantId));
  return row ?? DEFAULTS;
}
export async function saveSettings(
  { tx, session: { tenantId }, now }: Work,
  change: Partial<typeof t.settings.$inferInsert>,
): Promise<void> {
  await tx
    .insert(t.settings)
    .values({ tenantId, id: tenantId, ...DEFAULTS, ...change, updatedAt: now })
    .onConflictDoUpdate({
      target: [t.settings.tenantId, t.settings.id],
      set: { ...change, updatedAt: now },
    });
}

/** A printer in use. */
export async function findPrinter(
  tx: Tx,
  { tenantId }: TenantSession,
  id: string,
): Promise<Printer | undefined> {
  const [printer] = await tx
    .select()
    .from(t.printers)
    .where(
      and(eq(t.printers.tenantId, tenantId), eq(t.printers.id, id), isNull(t.printers.archivedAt)),
    );
  return printer;
}

/** The named outlet, or the one where this happens, or the only one there is. */
export async function findOutlet(
  tx: Tx,
  { tenantId }: TenantSession,
  outletId: string | null,
): Promise<{ readonly id: string; readonly name: string } | undefined> {
  const { outlets } = data;
  const found = await tx
    .select({ id: outlets.id, name: outlets.name })
    .from(outlets)
    .where(
      and(
        eq(outlets.tenantId, tenantId),
        outletId === null
          ? sql`${outlets.id} = coalesce(app.outlet_id(), ${outlets.id})`
          : eq(outlets.id, outletId),
      ),
    )
    .limit(2);
  return found.length === 1 ? found[0] : undefined;
}

export const isJob = ({ tenantId }: TenantSession, id: string) =>
  and(eq(t.jobs.tenantId, tenantId), eq(t.jobs.id, id));

/** Kept from every other change until this one is saved. */
export async function lockJob({ tx, session }: Work, id: string): Promise<Job | undefined> {
  const [job] = await tx.select().from(t.jobs).where(isJob(session, id)).for('update');
  return job;
}

export async function changeJob(
  { tx, session }: Work,
  id: string,
  change: Partial<
    Pick<
      Job,
      | 'state'
      | 'tryId'
      | 'tries'
      | 'error'
      | 'mayHavePrinted'
      | 'waitingSince'
      | 'notBefore'
      | 'finishedAt'
      | 'content'
    >
  >,
): Promise<Job> {
  const [job] = await tx.update(t.jobs).set(change).where(isJob(session, id)).returning();
  if (job === undefined) throw new Error('The job is gone');
  tell(session, id);
  return job;
}

/** What a job is called on a list: the bill's number, or the table or token. */
function labelOf({ content }: Job): string | null {
  if (content === null) return null;
  if (content.kind === 'bill') return content.number;
  return content.kind === 'kitchen' ? content.place.name : 'Test';
}

export function viewJob(job: Job) {
  const { id, kind, thingId, partId, outletId, copy, practice, state, error } = job;
  return {
    id,
    kind,
    thingId,
    partId,
    outletId,
    copy,
    practice,
    label: labelOf(job),
    state: state satisfies JobState,
    error,
    /** Look at the printer before trying again. */
    mayHavePrinted: job.mayHavePrinted,
    /** What is on it is no longer kept, so only whoever made it can print it again. */
    emptied: job.content === null,
    forPrinterId: job.forPrinterId,
    askedBy: { staffId: job.staffId, deviceId: job.deviceId },
    printedOffline: job.printedOffline,
    createdAt: job.createdAt.toISOString(),
    waitingSince: job.waitingSince.toISOString(),
    finishedAt: job.finishedAt?.toISOString() ?? null,
  };
}
export type JobView = ReturnType<typeof viewJob>;
