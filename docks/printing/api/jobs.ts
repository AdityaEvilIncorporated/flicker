import type { SlipContent } from '@flicker/schemas';
import { AppError } from '@flicker/station';
import { holdCustomer } from '@flicker/station/customers';
import { and, asc, eq, inArray, isNotNull, isNull, lte, or, sql } from 'drizzle-orm';
import * as t from '../db/schema';
import type { AnySlip } from '../slips';
import type { ResultInput } from './input';
import {
  at,
  changeJob,
  findOutlet,
  findPrinter,
  lockJob,
  readSettings,
  refuse,
  tell,
  type Job,
  type Work,
} from './store';

/** A device that says nothing for this long has lost the job. It can ask for more time. */
export const HOLD_MS = 2 * 60_000;
/** After this many devices were lost with it, a person has to look. */
export const MOST_TRIES = 5;
/** A slip that has waited longer is no longer printed by itself: the food was served long ago. */
export const STALE_MS = 12 * 60 * 60_000;
/** For a device that worked without internet to say that it printed this already. */
export const OFFLINE_WAIT_MS = 30_000;
/** Finished jobs go after this many days. The database has the same number. */
export const KEPT_DAYS = 15;
const AT_ONCE = 200;

export interface Asker {
  readonly staffId: string | null;
  readonly deviceId: string | null;
}

export interface Ask {
  readonly id: string;
  readonly thingId: string;
  readonly partId: string | null;
  readonly outletId: string | null;
  readonly customerId: string | null;
  readonly practice: boolean;
  readonly asked: boolean;
  readonly copy: boolean;
  readonly madeOffline: boolean;
  readonly content: SlipContent;
}

const sameThing = (tenantId: string, kind: t.JobKind, thingId: string, partId: string | null) =>
  and(
    eq(t.jobs.tenantId, tenantId),
    eq(t.jobs.kind, kind),
    eq(t.jobs.thingId, thingId),
    partId === null ? isNull(t.jobs.partId) : eq(t.jobs.partId, partId),
    eq(t.jobs.copy, false),
  );

/** Until this is saved the customer is not deleted. Asked for before any job is read or made. */
export async function keepCustomer({ tx, session }: Work, customerId: string): Promise<void> {
  try {
    await holdCustomer(tx, session.tenantId, customerId);
  } catch (err) {
    if (err instanceof AppError && err.code === 'NOT_FOUND') refuse('customer_gone');
    throw err;
  }
}

const PRINTED = { state: 'printed', tryId: null, error: null, mayHavePrinted: false } as const;
/** Whether paper came out stays unknown, so `mayHavePrinted` is left as it is. */
const again = (now: Date) =>
  ({
    state: 'waiting',
    tryId: null,
    tries: 0,
    error: null,
    waitingSince: now,
    notBefore: null,
    finishedAt: null,
  }) as const;

/**
 * Makes the job for one slip, or finds the one that is there. Nothing here waits for a printer, or for
 * a device that is printing.
 */
export async function askFor(work: Work, asker: Asker, ask: Ask): Promise<Job | 'not_wanted'> {
  const { tx, session, now } = work;
  const { tenantId } = session;
  const { content, copy, asked } = ask;
  const { kind } = content;
  const mine = sameThing(tenantId, kind, ask.thingId, ask.partId);

  /** Somebody pressed Print on something that was left unprinted. */
  const wake = async (job: Job): Promise<Job> => {
    if (!asked || job.content === null) return job;
    // Pressed here, so it does not wait for a device that was offline.
    const held = job.state === 'waiting' && job.notBefore !== null && !ask.madeOffline;
    if (!held && !['asking', 'failed', 'skipped'].includes(job.state)) return job;
    // It may be on paper already, and then this would be a second one that does not say so.
    if (!held && job.mayHavePrinted) return job;
    const [woken] = await tx
      .update(t.jobs)
      .set(held ? { notBefore: null } : again(now))
      .where(
        and(
          mine,
          held
            ? eq(t.jobs.state, 'waiting')
            : inArray(t.jobs.state, ['asking', 'failed', 'skipped']),
          held ? undefined : eq(t.jobs.mayHavePrinted, false),
          // Emptied at this very moment: then it is over, and the sale goes on.
          isNotNull(t.jobs.content),
        ),
      )
      .returning();
    if (woken !== undefined) tell(session, woken.id);
    return woken ?? job;
  };

  if (!copy) {
    const [there] = await tx.select().from(t.jobs).where(mine);
    if (there !== undefined) return wake(there);
  }
  const settings = await readSettings(tx, session);
  const wish = asked || copy ? 'always' : kind === 'bill' ? settings.bills : settings.kitchen;
  if (wish === 'never') return 'not_wanted';
  const outlet = await findOutlet(tx, session, ask.outletId);
  if (outlet === undefined) refuse('outlet_needed');
  if (ask.customerId !== null) await keepCustomer(work, ask.customerId);
  const [made] = await tx
    .insert(t.jobs)
    .values({
      tenantId,
      id: ask.id,
      outletId: outlet.id,
      kind,
      thingId: ask.thingId,
      partId: ask.partId,
      copy,
      practice: ask.practice,
      content,
      customerId: ask.customerId,
      state: wish === 'ask' ? 'asking' : 'waiting',
      waitingSince: now,
      notBefore: ask.madeOffline && !copy ? new Date(now.getTime() + OFFLINE_WAIT_MS) : null,
      ...asker,
    })
    .onConflictDoNothing()
    .returning();
  if (made !== undefined) {
    tell(session, made.id);
    return made;
  }
  // Another device asked at the same moment, and was first.
  const [first] = copy ? [] : await tx.select().from(t.jobs).where(mine);
  if (first === undefined) refuse('id_used');
  return wake(first);
}

/**
 * What the slip says is no longer right, so it is emptied and never prints. Paper that is out, or may be,
 * stays as it is.
 */
export async function withdraw(
  work: Work,
  thing: { readonly kind: t.JobKind; readonly thingId: string; readonly partId: string | null },
): Promise<{ state: Job['state'] | null; printed: boolean }> {
  const [job] = await work.tx
    .select()
    .from(t.jobs)
    .where(sameThing(work.session.tenantId, thing.kind, thing.thingId, thing.partId))
    .for('update');
  if (job === undefined) return { state: null, printed: false };
  const { state } = job;
  // A device that has it may be printing at this moment.
  if (state === 'printed' || state === 'taken') return { state, printed: true };
  if (job.content !== null) {
    await changeJob(work, job.id, { state: 'skipped', content: null, finishedAt: work.now });
  }
  return { state, printed: job.mayHavePrinted };
}

/** A job that comes from a person here: one more of a slip that is kept, or a test. */
export async function addJob(
  { tx, session, now }: Work,
  asker: Asker,
  job: Pick<
    Job,
    'id' | 'outletId' | 'thingId' | 'partId' | 'copy' | 'practice' | 'forPrinterId' | 'customerId'
  > & {
    readonly content: AnySlip;
  },
): Promise<{ job: Job; repeat: boolean }> {
  const { tenantId } = session;
  const [made] = await tx
    .insert(t.jobs)
    .values({
      tenantId,
      ...job,
      kind: job.content.kind,
      state: 'waiting',
      waitingSince: now,
      ...asker,
    })
    .onConflictDoNothing()
    .returning();
  if (made !== undefined) {
    tell(session, made.id);
    return { job: made, repeat: false };
  }
  const [there] = await tx
    .select()
    .from(t.jobs)
    .where(and(eq(t.jobs.tenantId, tenantId), eq(t.jobs.id, job.id)));
  if (there?.thingId !== job.thingId || there.copy !== job.copy) refuse('id_used');
  return { job: there, repeat: true };
}

/** What a person decides about a job that no device is at. */
export async function decide(work: Work, id: string, to: 'print' | 'skip' | 'retry'): Promise<Job> {
  const job = await lockJob(work, id);
  if (job === undefined) throw new AppError('NOT_FOUND');
  const { state } = job;
  if (state === 'taken') return to === 'skip' ? refuse('being_printed') : job;
  if (to === 'skip') {
    if (state === 'skipped') return job;
    if (state === 'printed') refuse('already_printed');
    return changeJob(work, id, { state: 'skipped', finishedAt: work.now });
  }
  if (state === 'printed') refuse('already_printed');
  if (job.content === null) refuse('no_longer_kept');
  if (state === 'waiting') {
    // Not later than now, also when it waits for a device that was offline.
    return job.notBefore === null ? job : changeJob(work, id, { notBefore: null });
  }
  // A test is for its own printer only.
  if (job.kind === 'test' && job.forPrinterId !== null) {
    const printer = await findPrinter(work.tx, work.session, job.forPrinterId);
    if (printer === undefined) refuse('printer_gone');
  }
  return changeJob(work, id, again(work.now));
}

/**
 * Gives back what a device took and never finished, and stops what has waited too long. A row that
 * somebody is changing right now is left for the next time.
 */
export async function giveBack(work: Work): Promise<void> {
  const { tx, session, now } = work;
  const { tenantId } = session;
  // The try is locked too: a device that just got more time changed only that.
  const { rows: lost } = await tx.execute<{ id: string; try_id: string }>(sql`
    WITH lost AS (
      SELECT j.id, j.try_id FROM dk_printing_jobs j
        JOIN dk_printing_tries r ON r.tenant_id = j.tenant_id AND r.id = j.try_id
       WHERE j.tenant_id = ${tenantId} AND j.state = 'taken' AND r.until <= ${at(now)}
       LIMIT ${AT_ONCE} FOR UPDATE OF j, r SKIP LOCKED)
    UPDATE dk_printing_jobs j
       SET state = CASE WHEN j.tries >= ${MOST_TRIES} OR j.kind = 'test' THEN 'failed'
                        ELSE 'waiting' END,
           error = 'device_gone', may_have_printed = true, try_id = NULL
      FROM lost WHERE j.tenant_id = ${tenantId} AND j.id = lost.id
    RETURNING j.id, lost.try_id`);
  if (lost.length > 0) {
    await tx
      .update(t.tries)
      .set({ result: 'given_back', endedAt: now })
      .where(
        and(
          eq(t.tries.tenantId, tenantId),
          inArray(
            t.tries.id,
            lost.map((l) => l.try_id),
          ),
        ),
      );
  }
  const { rows: stale } = await tx.execute<{ id: string }>(sql`
    UPDATE dk_printing_jobs SET state = 'failed', error = 'too_old'
     WHERE tenant_id = ${tenantId} AND id = ANY (ARRAY(
       SELECT id FROM dk_printing_jobs
        WHERE tenant_id = ${tenantId} AND state = 'waiting'
          AND waiting_since <= ${at(new Date(now.getTime() - STALE_MS))}
        LIMIT ${AT_ONCE} FOR UPDATE SKIP LOCKED))
    RETURNING id`);
  // The wait for an offline device is over. Told, so that a printing device looks again.
  const { rows: ripe } = await tx.execute<{ id: string }>(sql`
    UPDATE dk_printing_jobs SET not_before = NULL
     WHERE tenant_id = ${tenantId} AND id = ANY (ARRAY(
       SELECT id FROM dk_printing_jobs
        WHERE tenant_id = ${tenantId} AND state = 'waiting' AND not_before <= ${at(now)}
        LIMIT ${AT_ONCE} FOR UPDATE SKIP LOCKED))
    RETURNING id`);
  for (const { id } of [...lost, ...stale, ...ripe]) tell(session, id);
}

/** Old jobs go, printed or not. By the database's own clock, which its rule also goes by. */
export async function clearOld({ tx, session: { tenantId } }: Work): Promise<void> {
  const { rows } = await tx.execute<{ id: string }>(sql`
    SELECT id FROM dk_printing_jobs
     WHERE tenant_id = ${tenantId} AND state <> 'taken'
       AND created_at < now() - make_interval(days => ${KEPT_DAYS})
     ORDER BY created_at LIMIT ${AT_ONCE} FOR UPDATE SKIP LOCKED`);
  if (rows.length === 0) return;
  const old = rows.map((r) => r.id);
  await tx.delete(t.tries).where(and(eq(t.tries.tenantId, tenantId), inArray(t.tries.jobId, old)));
  await tx.delete(t.jobs).where(and(eq(t.jobs.tenantId, tenantId), inArray(t.jobs.id, old)));
}

export interface Taker {
  readonly staffId: string;
  readonly deviceId: string;
  readonly outletId: string;
  readonly kinds: readonly t.JobKind[];
}
export interface Taken {
  readonly job: Job;
  readonly printer: typeof t.printers.$inferSelect;
  readonly until: Date;
}

/** Gives one device one job, or nothing when none waits for this printer. */
export async function takeJob(
  work: Work,
  taker: Taker,
  { takeId, printerId, jobId }: { takeId: string; printerId: string; jobId: string | null },
): Promise<Taken | undefined> {
  const { tx, session, now } = work;
  const { tenantId } = session;
  const printer = await findPrinter(tx, session, printerId);
  if (printer === undefined) refuse('printer_gone');
  if (printer.outletId !== taker.outletId) refuse('other_outlet');

  /** The answer to this very request was lost, so the device asks again. */
  const earlier = async (): Promise<Taken | undefined> => {
    const [mine] = await tx
      .select({ row: t.tries, job: t.jobs })
      .from(t.tries)
      .innerJoin(t.jobs, and(eq(t.jobs.tenantId, t.tries.tenantId), eq(t.jobs.id, t.tries.jobId)))
      .where(and(eq(t.tries.tenantId, tenantId), eq(t.tries.id, takeId)));
    if (mine === undefined) return undefined;
    if (mine.row.deviceId !== taker.deviceId || mine.row.printerId !== printerId) refuse('id_used');
    if (mine.job.tryId !== takeId || mine.row.until <= now) refuse('given_back');
    return { job: mine.job, printer, until: mine.row.until };
  };
  const again = await earlier();
  if (again !== undefined) return again;

  await giveBack(work);
  const kinds = taker.kinds.filter(
    (kind) =>
      kind === 'test' ||
      printer.purpose === 'both' ||
      printer.purpose === (kind === 'bill' ? 'bills' : 'kitchen'),
  );
  if (kinds.length === 0) return undefined;
  const [job] = await tx
    .select()
    .from(t.jobs)
    .where(
      and(
        eq(t.jobs.tenantId, tenantId),
        eq(t.jobs.state, 'waiting'),
        eq(t.jobs.outletId, taker.outletId),
        inArray(t.jobs.kind, kinds),
        or(isNull(t.jobs.forPrinterId), eq(t.jobs.forPrinterId, printerId)),
        jobId === null
          ? or(isNull(t.jobs.notBefore), lte(t.jobs.notBefore, now))
          : eq(t.jobs.id, jobId),
      ),
    )
    .orderBy(asc(t.jobs.waitingSince), asc(t.jobs.id))
    .limit(1)
    .for('update', { skipLocked: true });
  if (job === undefined) return undefined;
  const until = new Date(now.getTime() + HOLD_MS);
  const [mine] = await tx
    .insert(t.tries)
    .values({
      tenantId,
      id: takeId,
      jobId: job.id,
      printerId,
      staffId: taker.staffId,
      deviceId: taker.deviceId,
      takenAt: now,
      until,
    })
    .onConflictDoNothing({ target: [t.tries.tenantId, t.tries.id] })
    .returning({ id: t.tries.id });
  // The same request twice at one moment: the other one has it.
  if (mine === undefined) return earlier();
  const taken = await changeJob(work, job.id, {
    state: 'taken',
    tryId: takeId,
    tries: job.tries + 1,
  });
  return { job: taken, printer, until };
}

/** The job and this device's own try at it, both kept from other changes. */
async function lockTry(work: Work, deviceId: string, takeId: string, jobId?: string) {
  const { tx, session } = work;
  const isTry = and(eq(t.tries.tenantId, session.tenantId), eq(t.tries.id, takeId));
  const [found] = await tx.select().from(t.tries).where(isTry);
  if (found?.deviceId !== deviceId || (jobId !== undefined && found.jobId !== jobId))
    return undefined;
  // The job first, as everywhere, so that two requests never wait for each other.
  const job = await lockJob(work, found.jobId);
  const [row] = await tx.select().from(t.tries).where(isTry).for('update');
  return job === undefined || row === undefined ? undefined : { job, row, isTry };
}

/** For a print window that stays open longer. */
export async function renew(
  work: Work,
  deviceId: string,
  jobId: string,
  takeId: string,
): Promise<Date> {
  const found = await lockTry(work, deviceId, takeId, jobId);
  if (found === undefined) throw new AppError('NOT_FOUND');
  if (found.job.tryId !== takeId) refuse('given_back');
  const until = new Date(work.now.getTime() + HOLD_MS);
  await work.tx.update(t.tries).set({ until }).where(found.isTry);
  return until;
}

/**
 * What came of it. Paper that came out stays out: the job is printed, also when the device was thought
 * to be gone and whoever has the job now is still at it. A failure counts only from who has it.
 * `twice` when somebody else had printed it as well. Undefined for a try this device never had.
 */
export async function finish(
  work: Work,
  deviceId: string,
  input: ResultInput & { readonly jobId?: string },
): Promise<{ job: Job; twice: boolean } | undefined> {
  const { tx, now } = work;
  const { takeId } = input;
  const found = await lockTry(work, deviceId, takeId, input.jobId);
  if (found === undefined) return undefined;
  const { job, row, isTry } = found;
  const error = input.result === 'failed' ? input.error : null;
  // Told before. What printed cannot fail afterwards.
  if (row.result === 'printed' || row.result === input.result) {
    return { job, twice: await printedByOthers(work, job, takeId) };
  }
  const current = job.tryId === takeId;
  if (input.result === 'failed' && !current) return { job, twice: false };
  await tx.update(t.tries).set({ result: input.result, error, endedAt: now }).where(isTry);
  if (input.result === 'failed') {
    const mayHavePrinted = job.mayHavePrinted || error === 'no_answer';
    const failed = { state: 'failed', tryId: null, error, mayHavePrinted } as const;
    return { job: await changeJob(work, job.id, failed), twice: false };
  }
  if (job.state === 'printed') return { job, twice: true };
  return { job: await changeJob(work, job.id, { ...PRINTED, finishedAt: now }), twice: false };
}

const printedByOthers = async ({ tx, session }: Work, job: Job, takeId: string) =>
  (await tx.$count(
    t.tries,
    and(
      eq(t.tries.tenantId, session.tenantId),
      eq(t.tries.jobId, job.id),
      eq(t.tries.result, 'printed'),
      sql`${t.tries.id} <> ${takeId}`,
    ),
  )) > 0;

/**
 * A slip that a device printed without internet. If the job is there, it is done now. If not, it is
 * made as printed, so that whoever asks for it later does not get it again.
 */
export async function savePrinted(
  work: Work,
  by: Asker & { readonly deviceId: string },
  slip: {
    readonly id: string;
    readonly kind: SlipContent['kind'];
    readonly outletId: string;
    readonly thingId: string;
    readonly partId: string | null;
    readonly practice: boolean;
    readonly copy: boolean;
    readonly printerId: string | null;
    readonly printedAt: Date;
  },
): Promise<{ twice: boolean }> {
  const { tx, session, now } = work;
  const { tenantId } = session;
  const { kind, thingId, partId, copy, practice, outletId, printedAt } = slip;
  // A try of its own says which device and printer it was. The printer may be gone by now.
  const printer =
    slip.printerId === null ? undefined : await findPrinter(tx, session, slip.printerId);
  const note = (jobId: string) =>
    tx.insert(t.tries).values({
      tenantId,
      id: slip.id,
      jobId,
      printerId: printer?.id ?? null,
      staffId: by.staffId,
      deviceId: by.deviceId,
      takenAt: printedAt,
      until: printedAt,
      result: 'printed',
      endedAt: now,
    });
  const [made] = await tx
    .insert(t.jobs)
    .values({
      tenantId,
      id: slip.id,
      outletId,
      kind,
      thingId,
      partId,
      copy,
      practice,
      state: 'printed',
      waitingSince: printedAt,
      printedOffline: true,
      finishedAt: printedAt,
      ...by,
    })
    .onConflictDoNothing()
    .returning({ id: t.jobs.id });
  if (made !== undefined) {
    await note(made.id);
    tell(session, made.id);
    return { twice: false };
  }
  const [there] = copy
    ? []
    : await tx
        .select()
        .from(t.jobs)
        .where(sameThing(tenantId, kind, thingId, partId))
        .for('update');
  if (there === undefined) refuse('id_used');
  await note(there.id);
  if (there.state === 'printed') return { twice: true };
  await changeJob(work, there.id, { ...PRINTED, finishedAt: now });
  return { twice: false };
}
