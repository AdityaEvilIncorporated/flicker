import { control, type Database, type Tx } from '@flicker/db';
import { classifyError, type SafeLogger } from '@flicker/station';
import type { EmailAdapter } from '@flicker/station/auth';
import { recordActivity, type Activity } from '@flicker/station/activity';
import type { LiveHub } from '@flicker/station/live';
import { and, asc, desc, eq, gt, inArray, lt, lte, sql } from 'drizzle-orm';
import { addDays, dayInIndia } from '../admin/billing';
import { GRACE_DAYS, lastDayBefore, lockDues, readAccount } from './account';
import { newTexts, type NewText } from '../agreement/texts';
import { noticeText, textsNotice, trialNotice, type Notice } from './notices';

const {
  tenants,
  tenantDues,
  tenantDocks,
  tenantPlannedRemovals,
  signupRequests,
  tenantAgreements,
  tenantTextNotices,
  tenantTrialNotices,
  tenantPrices,
  payOrders,
} = control;

const EVERY_MS = 5 * 60_000;
/** Emails leave in the daytime only, India time. The first one starts the count, so none is lost. */
const FIRST_HOUR = 9;
const LAST_HOUR = 21;
/** This many days before the last day to pay. */
const REMIND_DAYS = 2;
/** An owner hears this long before a trial ends. */
const TRIAL_NOTICE_MS = 3 * 24 * 60 * 60_000;

export interface DuesJobOptions {
  /** The control database as `flicker_jobs`. */
  readonly jobs: Database;
  /** For the restaurant's own activity log. */
  readonly dataDb: Database;
  /** Without it nobody can be told, and so nothing becomes read-only. */
  readonly mail: EmailAdapter;
  readonly name: string;
  readonly live: Pick<LiveHub, 'publish'>;
  readonly logger: SafeLogger;
  readonly everyMs?: number;
  readonly now?: () => number;
}

export interface DuesJob {
  start(): void;
  /** One look at every restaurant. */
  runOnce(): Promise<void>;
  /** Stops scheduling and waits for the look in hand. */
  stop(): Promise<void>;
}

type Due = typeof tenantDues.$inferSelect;

/**
 * Tells owners what is due, and takes features away on the day that was planned. It never makes
 * anything read-only itself: once the owner was told, the database knows the day. So if this stops,
 * nobody loses anything, and a restaurant that nobody could reach goes on working.
 */
export function createDuesJob(options: DuesJobOptions): DuesJob {
  const { jobs, dataDb, mail, live, logger } = options;
  const now = options.now ?? Date.now;
  const everyMs = options.everyMs ?? EVERY_MS;
  let started = false;
  let stopping = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let current: Promise<void> | undefined;

  /** Features whose last day is over. They end as a trial does: what is open can be finished. */
  async function removePlanned(tx: Tx, tenantId: string): Promise<string[]> {
    const r = tenantPlannedRemovals;
    const over = await tx
      .select()
      .from(r)
      .where(and(eq(r.tenantId, tenantId), lt(r.lastDay, dayInIndia(now()))))
      .orderBy(asc(r.dockId));
    for (const { dockId, setBy } of over) {
      // By hand, because this role may not fill the other columns (F-004). The database dates it to
      // the end of the last day.
      await tx.execute(sql`
        INSERT INTO tenant_prices (tenant_id, id, dock_id, kind, price_paise, set_by)
        VALUES (${tenantId}, ${crypto.randomUUID()}, ${dockId}, 'removed', 0, ${setBy})`);
      await tx
        .update(tenantDocks)
        .set({ trialEndsAt: sql`now()`, updatedAt: sql`now()` })
        .where(and(eq(tenantDocks.tenantId, tenantId), eq(tenantDocks.dockId, dockId)));
      await tx.delete(r).where(and(eq(r.tenantId, tenantId), eq(r.dockId, dockId)));
    }
    return over.map((o) => o.dockId);
  }

  /** Brings the row up to date with what is due now. Undefined when nothing is. */
  async function refresh(tx: Tx, tenantId: string): Promise<Due | undefined> {
    const mine = eq(tenantDues.tenantId, tenantId);
    const { due, paidDocks } = await readAccount(tx, tenantId, now());
    if (due === null) {
      await tx.delete(tenantDues).where(mine);
      return undefined;
    }
    const [had] = await tx.select().from(tenantDues).where(mine);
    if (had === undefined) {
      await tx.execute(sql`
        INSERT INTO tenant_dues (tenant_id, due_from, dock_ids)
        VALUES (${tenantId}, ${due.from}, ${sql.param([...paidDocks])})`);
    } else if (had.dueFrom !== due.from || had.dockIds.join() !== paidDocks.join()) {
      await tx
        .update(tenantDues)
        .set({
          dockIds: [...paidDocks],
          // Something else is due than what the owner was told of.
          ...(had.dueFrom !== due.from ? { dueFrom: due.from, noticeOn: null } : {}),
          updatedAt: sql`now()`,
        })
        .where(mine);
    }
    const [row] = await tx.select().from(tenantDues).where(mine);
    return row;
  }

  /** What the owner should hear now, if anything. */
  function noticeFor(row: Due): Notice | undefined {
    const { dueFrom, noticeOn, readOnlyFrom, remindedFor, toldFor } = row;
    const today = dayInIndia(now());
    if (noticeOn === null || readOnlyFrom === null) {
      const first = [
        addDays(dueFrom, GRACE_DAYS),
        addDays(today, GRACE_DAYS),
        row.extraUntil ?? '',
      ];
      return { kind: 'due', dueFrom, payBy: first.sort().at(-1) ?? '' };
    }
    const isFor = (at: Date | null) => at?.getTime() === readOnlyFrom.getTime();
    if (readOnlyFrom.getTime() <= now()) {
      return isFor(toldFor) ? undefined : { kind: 'read_only', dueFrom };
    }
    const payBy = lastDayBefore(readOnlyFrom);
    if (isFor(remindedFor) || today < addDays(payBy, -REMIND_DAYS)) return undefined;
    return { kind: 'reminder', dueFrom, payBy };
  }

  const isDaytime = () => {
    const hour = Number(
      new Intl.DateTimeFormat('en-GB', {
        hour: '2-digit',
        hourCycle: 'h23',
        timeZone: 'Asia/Kolkata',
      }).format(now()),
    );
    return hour >= FIRST_HOUR && hour < LAST_HOUR;
  };

  const tellRestaurant = (tenantId: string, activity: Activity) =>
    dataDb.withTenant({ tenantId }, (tx) =>
      recordActivity(tx, { kind: 'platform', tenantId }, activity),
    );

  async function lookAt(tenantId: string): Promise<void> {
    const session = { tenantId };
    const mine = eq(tenantDues.tenantId, tenantId);
    const found = await jobs.withTenant(session, async (tx) => {
      await lockDues(tx, tenantId);
      const removed = await removePlanned(tx, tenantId);
      const row = await refresh(tx, tenantId);
      const [asked] = await tx
        .select({ email: signupRequests.contactEmail })
        .from(signupRequests)
        .where(eq(signupRequests.tenantId, tenantId));
      const o = payOrders;
      const [charge] = await tx
        .select({ id: o.id })
        .from(o)
        .where(
          and(
            eq(o.tenantId, tenantId),
            eq(o.attempt, 1),
            inArray(o.status, ['waiting', 'charging']),
          ),
        );
      return { removed, row, email: asked?.email, charging: charge !== undefined };
    });
    if (found.removed.length > 0) {
      live.publish(tenantId, { kind: 'switches' });
      await tellRestaurant(tenantId, {
        action: 'platform.plan_changed',
        details: { docks: found.removed },
      });
    }

    const { row, email } = found;
    // Without a paid feature nothing can become read-only, so there is nothing to warn of.
    if (row === undefined || row.dockIds.length === 0) return;
    const began = row.readOnlyFrom;
    if (
      began !== null &&
      began.getTime() <= now() &&
      row.loggedFor?.getTime() !== began.getTime()
    ) {
      // Screens that are open now learn of it. The server refuses new work without this.
      live.publish(tenantId, { kind: 'switches' });
      await tellRestaurant(tenantId, { action: 'platform.read_only' });
      await jobs.withTenant(session, (tx) =>
        tx
          .update(tenantDues)
          .set({ loggedFor: sql`read_only_from` })
          .where(and(mine, eq(tenantDues.readOnlyFrom, began))),
      );
    }

    const notice = noticeFor(row);
    if (notice === undefined || email === undefined || !isDaytime()) return;
    // The first automatic charge for it is announced or running. Only if it fails is there
    // something to pay.
    if (notice.kind === 'due' && found.charging) return;
    try {
      await mail.send({ to: email, ...noticeText(notice, options.name) });
    } catch {
      // Tried again at the next look. The mail service's words may name the address.
      logger.error('dues.notice_failed', {});
      return;
    }
    await jobs.withTenant(session, async (tx) => {
      await lockDues(tx, tenantId);
      // A payment may have arrived while the email was on its way.
      const latest = await refresh(tx, tenantId);
      if (latest === undefined || latest.dueFrom !== row.dueFrom) return;
      if (notice.kind === 'due') {
        if (latest.noticeOn !== null) return;
        await tx
          .update(tenantDues)
          .set({ noticeOn: dayInIndia(now()), updatedAt: sql`now()` })
          .where(mine);
      } else if (latest.readOnlyFrom?.getTime() === row.readOnlyFrom?.getTime()) {
        await tx
          .update(tenantDues)
          .set(
            notice.kind === 'reminder'
              ? { remindedFor: sql`read_only_from` }
              : { toldFor: sql`read_only_from` },
          )
          .where(mine);
      }
    });
  }

  /** An email about new texts, once for each version, to owners who agreed to the ones before. */
  async function tellOfTexts(tenantId: string): Promise<void> {
    if (!isDaytime()) return;
    const session = { tenantId };
    const found = await jobs.withTenant(session, async (tx) => {
      const a = tenantAgreements;
      const [last] = await tx
        .select({ terms: a.termsVersion, privacy: a.privacyVersion, refunds: a.refundsVersion })
        .from(a)
        .where(eq(a.tenantId, tenantId))
        .orderBy(desc(a.createdAt), desc(a.id))
        .limit(1);
      // Whoever never agreed is shown the newest texts with the price.
      if (last === undefined) return undefined;
      const texts = await newTexts(tx, last);
      if (texts.length === 0) return undefined;
      const n = tenantTextNotices;
      const told = await tx
        .select({ page: n.page, number: n.number })
        .from(n)
        .where(eq(n.tenantId, tenantId));
      const untold = texts.filter(
        (t) => !told.some((s) => s.page === t.page && s.number === t.number),
      );
      const [asked] = await tx
        .select({ email: signupRequests.contactEmail })
        .from(signupRequests)
        .where(eq(signupRequests.tenantId, tenantId));
      return { untold, email: asked?.email };
    });
    if (found?.email === undefined || found.untold.length === 0) return;
    const { untold, email } = found;
    try {
      await mail.send({ to: email, ...textsNotice(untold, options.name) });
    } catch {
      logger.error('dues.notice_failed', {});
      return;
    }
    await jobs.withTenant(session, async (tx) => {
      for (const { page, number } of untold satisfies NewText[]) {
        // By hand, because this role may not fill the other column (F-004).
        await tx.execute(sql`
          INSERT INTO tenant_text_notices (tenant_id, page, number)
          VALUES (${tenantId}, ${page}, ${number}) ON CONFLICT DO NOTHING`);
      }
    });
  }

  /** An email before trials end, one for all that end on the same day. */
  async function tellOfTrials(tenantId: string): Promise<void> {
    if (!isDaytime()) return;
    const session = { tenantId };
    const found = await jobs.withTenant(session, async (tx) => {
      const d = tenantDocks;
      const ending = await tx
        .select({ dockId: d.dockId, endsAt: d.trialEndsAt })
        .from(d)
        .where(
          and(
            eq(d.tenantId, tenantId),
            eq(d.approved, true),
            gt(d.trialEndsAt, new Date(now())),
            lte(d.trialEndsAt, new Date(now() + TRIAL_NOTICE_MS)),
          ),
        )
        .orderBy(asc(d.trialEndsAt));
      if (ending.length === 0) return undefined;
      const n = tenantTrialNotices;
      const told = await tx.select().from(n).where(eq(n.tenantId, tenantId));
      // A feature that has a price since then goes on, or waits for the owner's yes to it.
      const p = tenantPrices;
      const prices = await tx
        .select({ dockId: p.dockId, kind: p.kind })
        .from(p)
        .where(eq(p.tenantId, tenantId))
        .orderBy(asc(p.createdAt), asc(p.id));
      const newest = new Map(prices.map((row) => [row.dockId, row.kind]));
      const untold = ending.flatMap(({ dockId, endsAt }) =>
        endsAt !== null &&
        newest.get(dockId) === 'trial' &&
        !told.some((t) => t.dockId === dockId && t.endsAt.getTime() === endsAt.getTime())
          ? [{ dockId, endsAt }]
          : [],
      );
      const [asked] = await tx
        .select({ email: signupRequests.contactEmail })
        .from(signupRequests)
        .where(eq(signupRequests.tenantId, tenantId));
      return { untold, email: asked?.email };
    });
    if (found?.email === undefined) return;
    const { untold, email } = found;
    for (const day of new Set(untold.map((t) => dayInIndia(t.endsAt)))) {
      try {
        await mail.send({ to: email, ...trialNotice(day, options.name) });
      } catch {
        logger.error('dues.notice_failed', {});
        return;
      }
      await jobs.withTenant(session, async (tx) => {
        for (const { dockId, endsAt } of untold.filter((t) => dayInIndia(t.endsAt) === day)) {
          // By hand, because this role may not fill the other column (F-004).
          await tx.execute(sql`
            INSERT INTO tenant_trial_notices (tenant_id, dock_id, ends_at)
            VALUES (${tenantId}, ${dockId}, ${endsAt.toISOString()}) ON CONFLICT DO NOTHING`);
        }
      });
    }
  }

  async function look(): Promise<void> {
    let ids: readonly string[];
    try {
      const rows = await jobs.withoutTenant((tx) =>
        tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.status, 'active')),
      );
      ids = rows.map((r) => r.id);
    } catch (err) {
      logger.error('dues.look_failed', { errorCode: classifyError(err).code });
      return;
    }
    for (const id of ids) {
      if (stopping) return;
      try {
        await lookAt(id);
        await tellOfTrials(id);
        await tellOfTexts(id);
      } catch (err) {
        // One restaurant's trouble must not keep the others from being told.
        logger.error('dues.look_failed', { errorCode: classifyError(err).code });
      }
    }
  }

  function runOnce(): Promise<void> {
    current ??= look().finally(() => {
      current = undefined;
    });
    return current;
  }

  function schedule(): void {
    if (stopping) return;
    timer = setTimeout(() => void runOnce().finally(schedule), everyMs);
    timer.unref();
  }

  return {
    start() {
      if (started) return;
      started = true;
      // At once, because a restart may have come at midnight.
      void runOnce().finally(schedule);
    },
    runOnce,
    async stop() {
      stopping = true;
      clearTimeout(timer);
      await current;
    },
  };
}
