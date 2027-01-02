import { control, type Database, type Tx } from '@flicker/db';
import { phoneNumber } from '@flicker/schemas';
import { AppError, classifyError, type SafeLogger } from '@flicker/station';
import type { EmailAdapter } from '@flicker/station/auth';
import type { LiveHub } from '@flicker/station/live';
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, lte, ne, or, sql } from 'drizzle-orm';
import { addDays, dayInIndia } from '../admin/billing';
import { lockDues, readAccount, startAgain } from '../dues';
import { highestAmount } from './amounts';
import { PayError, type Payment, type PayService } from './razorpay';
import { autopayEndedMail, orderMail, refundMail, type Mail } from './words';

const { tenants, tenantPayments, signupRequests } = control;
const { paySettings, payHeard, payCustomers } = control;
export const { payApprovals, payOrders, payRefunds } = control;
export type Order = typeof payOrders.$inferSelect;
export type Approval = typeof payApprovals.$inferSelect;
type RefundRow = typeof payRefunds.$inferSelect;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** Growing gaps between two looks at a payment that is still open. After the last: once a day. */
const LOOKS = [2 * MINUTE, 5 * MINUTE, 15 * MINUTE, HOUR, 4 * HOUR, 12 * HOUR];
/** An order nobody paid is not asked for again after this. A message about it still counts. */
const GIVE_UP_MS = 4 * DAY;
/**
 * How long before a charge it is announced. The bank must tell the payer a day before: for UPI the
 * service wants 24 hours, for cards 36 hours and 5 minutes. Both get two hours more.
 */
const NOTICE_MS = { card: 38 * HOUR, upi: 26 * HOUR } as const;
/** A charge is announced this many days before its day. */
const NOTICE_DAYS = 2;
export const TRIES = 3;
/** Days between two tries. All three fit in the 7 days before features become read-only. */
const RETRY_DAYS = 3;
/** Charges and their announcements happen in the daytime only, India time. */
const FIRST_HOUR = 9;
const LAST_HOUR = 21;
const CHARGE_HOUR = 10;
/** The coming month can be paid this many days before it begins. */
const AHEAD_DAYS = 10;
/** Banks take one rupee to confirm a card when nothing is due. It goes back at once. */
const CONFIRM_PAISE = 100;
const DEAD_TOKEN = new Set(['mandate_cancelled', 'mandate_expired', 'invalid_token']);

const at10 = (day: string) => Date.parse(`${day}T${CHARGE_HOUR}:00:00+05:30`);

export interface PayDeskOptions {
  /** The control database as `flicker_jobs`. */
  readonly jobs: Database;
  readonly service: PayService;
  /**
   * Only for a server that is not the real one: made-up money counts there. Without it, test keys are
   * refused, or anyone could pay for their plan with a test card.
   */
  readonly allowTestKeys?: boolean;
  readonly mail: EmailAdapter;
  readonly name: string;
  readonly live: Pick<LiveHub, 'publish'>;
  readonly logger: SafeLogger;
  readonly now?: () => number;
}

/** What the payment page needs to begin. */
export interface Start {
  readonly id: string;
  readonly keyId: string;
  readonly orderId: string;
  readonly customerId: string | null;
  readonly amountPaise: number;
  readonly recurring: boolean;
}

export type PayDesk = ReturnType<typeof createPayDesk>;

/**
 * Everything about payments through the service, for one restaurant at a time. Two rules carry it:
 * what became of a payment is always asked for at the service, whoever says that something happened,
 * and an order is recorded under its own id, so that no payment can count twice.
 */
export function createPayDesk(options: PayDeskOptions) {
  const { jobs, service, mail, name, logger } = options;
  const now = options.now ?? Date.now;
  const { live } = service;
  if (!live && options.allowTestKeys !== true) {
    throw new Error('Test keys for payments on a server that is not for tests');
  }
  const today = () => dayInIndia(now());
  const at = (ms: number) => new Date(ms);
  const as = <T>(tenantId: string, work: (tx: Tx) => Promise<T>) =>
    jobs.withTenant({ tenantId }, work);
  const thisOrder = (o: { tenantId: string; id: string }) =>
    and(eq(payOrders.tenantId, o.tenantId), eq(payOrders.id, o.id));
  const thisApproval = (a: { tenantId: string; id: string }) =>
    and(eq(payApprovals.tenantId, a.tenantId), eq(payApprovals.id, a.id));
  const thisRefund = (r: { tenantId: string; id: string }) =>
    and(eq(payRefunds.tenantId, r.tenantId), eq(payRefunds.id, r.id));

  const isDaytime = () => {
    const hour = new Date(now() + 5.5 * HOUR).getUTCHours();
    return hour >= FIRST_HOUR && hour < LAST_HOUR;
  };

  /** One thing at a time for each restaurant in this process. The database holds across processes. */
  const lines = new Map<string, Promise<unknown>>();
  function inLine<T>(tenantId: string, work: () => Promise<T>): Promise<T> {
    const before = lines.get(tenantId) ?? Promise.resolve();
    const mine = before.then(work, work);
    const settled = mine.catch(() => undefined);
    lines.set(tenantId, settled);
    void settled.then(() => {
      if (lines.get(tenantId) === settled) lines.delete(tenantId);
    });
    return mine;
  }

  async function readSettings(tx: Tx) {
    const [found] = await tx.select().from(paySettings);
    const usable = !live || found?.realCharges === true;
    return {
      /** False: the keys are live and real charges are off. */
      usable,
      card: usable && found?.cardAutopay === true,
      upi: usable && found?.upiAutopay === true,
      once: usable && found?.oneTime === true,
    };
  }

  /** The approval that is charged now, if there is one. */
  async function standing(tx: Tx, tenantId: string): Promise<Approval | undefined> {
    const [found] = await tx
      .select()
      .from(payApprovals)
      .where(
        and(
          eq(payApprovals.tenantId, tenantId),
          eq(payApprovals.live, live),
          inArray(payApprovals.status, ['active', 'paused']),
        ),
      );
    return found;
  }

  async function contact(tx: Tx, tenantId: string) {
    const [found] = await tx
      .select({
        name: signupRequests.contactName,
        email: signupRequests.contactEmail,
        phone: signupRequests.contactPhone,
      })
      .from(signupRequests)
      .where(eq(signupRequests.tenantId, tenantId));
    return found;
  }

  /** The number given at signup, if the service takes it. */
  const phoneOf = (who: Awaited<ReturnType<typeof contact>>) =>
    phoneNumber.safeParse(who?.phone ?? '').data ?? null;

  async function customerOf(tenantId: string): Promise<string | undefined> {
    const c = payCustomers;
    const [found] = await as(tenantId, (tx) =>
      tx
        .select({ id: c.customerId })
        .from(c)
        .where(and(eq(c.tenantId, tenantId), eq(c.live, live))),
    );
    return found?.id;
  }

  async function makeCustomer(tenantId: string, phone: string): Promise<string> {
    const known = await customerOf(tenantId);
    if (known !== undefined) return known;
    const who = await as(tenantId, (tx) => contact(tx, tenantId));
    if (who === undefined) throw new AppError('PAYMENTS_UNAVAILABLE');
    const customerId = await service.createCustomer({ ...who, phone });
    await as(tenantId, (tx) =>
      tx.insert(payCustomers).values({ tenantId, live, customerId }).onConflictDoNothing(),
    );
    return (await customerOf(tenantId)) ?? customerId;
  }

  async function send(tenantId: string, text: Mail): Promise<boolean> {
    const who = await as(tenantId, (tx) => contact(tx, tenantId));
    if (who === undefined) return true;
    try {
      await mail.send({ to: who.email, ...text });
      return true;
    } catch {
      // Tried again at the next look. The mail service's words may name the address.
      logger.error('pay.mail_failed', {});
      return false;
    }
  }

  // What the owner starts

  /** What can be paid now: everything due, or the coming month shortly before it begins. */
  function payable(account: Awaited<ReturnType<typeof readAccount>>) {
    const { next } = account;
    if (next === null) return null;
    if (next.period === null || next.period.from <= addDays(today(), AHEAD_DAYS)) return next;
    return next.setupPaise > 0
      ? { period: null, paise: next.setupPaise, setupPaise: next.setupPaise }
      : null;
  }

  function afterwards(account: Awaited<ReturnType<typeof readAccount>>) {
    const paying = payable(account)?.period;
    const on = paying != null ? addDays(paying.to, 1) : account.next?.period?.from;
    return on === undefined || account.monthPaise === 0 ? null : { paise: account.monthPaise, on };
  }

  const highest = (account: Awaited<ReturnType<typeof readAccount>>) =>
    highestAmount(Math.max(account.monthPaise, account.afterTrialsPaise));

  async function open(
    order: Order,
    approval: Approval | undefined,
    customerId: string | null,
  ): Promise<Start> {
    let { providerId } = order;
    if (providerId === null) {
      const made = await service.createOrder({
        id: order.id,
        amountPaise: order.amountPaise,
        ...(customerId !== null ? { customerId } : {}),
        ...(approval !== undefined
          ? { approval: { method: approval.method, maxPaise: approval.maxPaise } }
          : {}),
      });
      // Of two requests at the same moment the first one's order stays, and both answer with it.
      const [kept] = await as(order.tenantId, (tx) =>
        tx
          .update(payOrders)
          .set({
            providerId: sql`coalesce(${payOrders.providerId}, ${made})`,
            updatedAt: sql`now()`,
          })
          .where(thisOrder(order))
          .returning({ providerId: payOrders.providerId }),
      );
      providerId = kept?.providerId ?? made;
    }
    return {
      id: order.id,
      keyId: service.keyId,
      orderId: providerId,
      customerId,
      amountPaise: order.amountPaise,
      recurring: approval !== undefined,
    };
  }

  /** Two payments for the same thing at once would mean sending one back. */
  async function refuseWhileCharging(tx: Tx, tenantId: string): Promise<void> {
    const [running] = await tx
      .select({ id: payOrders.id })
      .from(payOrders)
      .where(and(eq(payOrders.tenantId, tenantId), eq(payOrders.status, 'charging')));
    if (running !== undefined) throw new AppError('PAYMENT_PENDING');
  }

  function startOnce(tenantId: string, id: string, seenPaise: number): Promise<Start> {
    return inLine(tenantId, async () => {
      const order = await as(tenantId, async (tx) => {
        await lockDues(tx, tenantId);
        const [again] = await tx.select().from(payOrders).where(thisOrder({ tenantId, id }));
        if (again !== undefined) {
          if (again.kind !== 'once' || again.amountPaise !== seenPaise)
            throw new AppError('CONFLICT');
          if (again.status !== 'open') throw new AppError('CHANGED_MEANWHILE');
          return again;
        }
        if (!(await readSettings(tx)).once) throw new AppError('PAYMENTS_UNAVAILABLE');
        await refuseWhileCharging(tx, tenantId);
        const what = payable(await readAccount(tx, tenantId, now()));
        if (what === null || what.paise !== seenPaise) throw new AppError('CHANGED_MEANWHILE');
        return insertOrder(tx, { tenantId, id, kind: 'once', status: 'open', what });
      });
      return open(order, undefined, null);
    });
  }

  async function insertOrder(
    tx: Tx,
    {
      what,
      ...rest
    }: {
      readonly tenantId: string;
      readonly id: string;
      readonly kind: Order['kind'];
      readonly status: Order['status'];
      readonly approvalId?: string;
      readonly chargeAt?: Date;
      readonly attempt?: number;
      readonly what: {
        readonly period: { readonly from: string; readonly to: string } | null;
        readonly paise: number;
        readonly setupPaise: number;
      };
    },
  ): Promise<Order> {
    const [made] = await tx
      .insert(payOrders)
      .values({
        ...rest,
        live,
        amountPaise: what.paise,
        setupPaise: what.setupPaise,
        periodFrom: what.period?.from ?? null,
        periodTo: what.period?.to ?? null,
        checkAt: rest.status === 'open' ? at(now() + (LOOKS[0] ?? 0)) : null,
      })
      .returning();
    if (made === undefined) throw new AppError('INTERNAL_ERROR');
    return made;
  }

  function startApproval(
    tenantId: string,
    id: string,
    method: 'card' | 'upi',
    seen: {
      readonly paise: number;
      readonly maxPaise: number;
      readonly phone?: string | undefined;
    },
  ): Promise<Start> {
    return inLine(tenantId, async () => {
      const check = async (tx: Tx) => {
        const ways = await readSettings(tx);
        if (!(method === 'card' ? ways.card : ways.upi)) {
          throw new AppError('PAYMENTS_UNAVAILABLE');
        }
      };
      const phone =
        seen.phone ??
        (await as(tenantId, async (tx) => {
          await check(tx);
          return phoneOf(await contact(tx, tenantId));
        }));
      if (phone === null) throw new AppError('VALIDATION_FAILED');
      const customerId = await makeCustomer(tenantId, phone);
      const { order, approval } = await as(tenantId, async (tx) => {
        await lockDues(tx, tenantId);
        const [again] = await tx.select().from(payOrders).where(thisOrder({ tenantId, id }));
        if (again !== undefined) {
          const [made] = await tx.select().from(payApprovals).where(thisApproval({ tenantId, id }));
          if (made?.method !== method || made.maxPaise !== seen.maxPaise) {
            throw new AppError('CONFLICT');
          }
          if (again.status !== 'open') throw new AppError('CHANGED_MEANWHILE');
          return { order: again, approval: made };
        }
        await check(tx);
        await refuseWhileCharging(tx, tenantId);
        const account = await readAccount(tx, tenantId, now());
        const maxPaise = highest(account);
        if (!account.agreedOnce || maxPaise === null) throw new AppError('PAYMENTS_UNAVAILABLE');
        const what = payable(account) ?? { period: null, paise: CONFIRM_PAISE, setupPaise: 0 };
        if (maxPaise !== seen.maxPaise || what.paise !== seen.paise) {
          throw new AppError('CHANGED_MEANWHILE');
        }
        const [made] = await tx
          .insert(payApprovals)
          .values({ tenantId, id, live, method, maxPaise, phone })
          .returning();
        if (made === undefined) throw new AppError('INTERNAL_ERROR');
        const order = await insertOrder(tx, {
          tenantId,
          id,
          kind: 'approval',
          status: 'open',
          approvalId: id,
          what,
        });
        return { order, approval: made };
      });
      return open(order, approval, customerId);
    });
  }

  /** From this moment nothing is charged. The service is told right after, again and again if need be. */
  function stopAutopay(tenantId: string): Promise<void> {
    return inLine(tenantId, async () => {
      const ended = await as(tenantId, async (tx) => {
        await lockDues(tx, tenantId);
        const current = await standing(tx, tenantId);
        if (current === undefined) return undefined;
        await refuseWhileCharging(tx, tenantId);
        await endApproval(tx, current, 'owner');
        return current.id;
      });
      if (ended !== undefined) await tidyApproval(tenantId, ended).catch(() => undefined);
    });
  }

  async function endApproval(tx: Tx, a: Approval, endedBy: 'owner' | 'bank' | 'replaced') {
    await tx
      .update(payApprovals)
      .set({
        // What the bank ended is gone at the service too.
        status: endedBy === 'bank' ? 'ended' : 'ending',
        endedBy,
        checkAt: endedBy === 'bank' ? null : at(now()),
        updatedAt: sql`now()`,
      })
      .where(thisApproval(a));
    await tx
      .update(payOrders)
      .set({ status: 'cancelled', checkAt: null, updatedAt: sql`now()` })
      .where(
        and(
          eq(payOrders.tenantId, a.tenantId),
          eq(payOrders.approvalId, a.id),
          eq(payOrders.status, 'waiting'),
        ),
      );
  }

  // What became of it

  /** Asks the service about one order and records what it says. Safe to do at any time, any number of times. */
  async function settle(tenantId: string, id: string): Promise<void> {
    const [order] = await as(tenantId, (tx) =>
      tx
        .select()
        .from(payOrders)
        .where(and(thisOrder({ tenantId, id }), eq(payOrders.live, live))),
    );
    if (order === undefined || order.status === 'paid') return;
    if (order.providerId === null) return later(order);
    const tries = await service.payments(order.providerId);
    const right = tries.filter((p) => p.inRupees && p.amountPaise === order.amountPaise);
    let paid = right.find((p) => p.status === 'captured');
    if (paid === undefined) {
      const held = right.find((p) => p.status === 'authorized');
      if (held !== undefined) {
        // The service takes it by itself in a moment. This is for when it did not.
        try {
          await service.capture(held.id, order.amountPaise);
          paid = { ...held, status: 'captured' };
        } catch {
          return later(order);
        }
      }
    }
    if (paid !== undefined) return recordPaid(order, paid);
    const sentBack = right.find((p) => p.status === 'refunded');
    if (sentBack !== undefined) return recordPaid(order, sentBack);
    if (order.status === 'charging') {
      const running = tries.some((p) => p.status === 'created');
      const failed = tries.find((p) => p.status === 'failed');
      if (failed !== undefined && !running) return recordFailed(order, failed.failure ?? 'error');
      // The charge was asked for and the service knows nothing of it an hour later.
      const silent = now() - order.updatedAt.getTime();
      if (silent > (running ? GIVE_UP_MS : HOUR)) return recordFailed(order, 'no_answer');
    } else if (order.status === 'open') {
      const last = tries.find((p) => p.status === 'failed');
      if (last !== undefined && last.failure !== order.failure) {
        await as(tenantId, (tx) =>
          tx.update(payOrders).set({ failure: last.failure }).where(thisOrder(order)),
        );
      }
    }
    return later(order);
  }

  /** When to look at it again. Not touched: `updatedAt`, which says since when a charge runs. */
  async function later(order: Order): Promise<void> {
    const over = order.status !== 'charging' && now() - order.createdAt.getTime() > GIVE_UP_MS;
    const closed = order.status === 'failed' || order.status === 'cancelled';
    const gap = LOOKS[Math.min(order.checks, LOOKS.length - 1)] ?? DAY;
    await as(order.tenantId, (tx) =>
      tx
        .update(payOrders)
        .set({ checkAt: over || closed ? null : at(now() + gap), checks: order.checks + 1 })
        .where(thisOrder(order)),
    );
  }

  async function recordPaid(order: Order, { id: paymentId, tokenId, status }: Payment) {
    const { tenantId } = order;
    // We send money back only after it is recorded here. So this was done at the service itself,
    // before we looked: it pays for nothing, and nothing is left to send back.
    const sentBack = status === 'refunded';
    const counted = await as(tenantId, async (tx) => {
      await lockDues(tx, tenantId);
      const [fresh] = await tx.select().from(payOrders).where(thisOrder(order)).for('update');
      if (fresh === undefined || fresh.status === 'paid') return undefined;
      const p = tenantPayments;
      const entries = await tx
        .select({
          id: p.id,
          amountPaise: p.amountPaise,
          from: p.periodFrom,
          to: p.periodTo,
          corrects: p.corrects,
        })
        .from(p)
        .where(eq(p.tenantId, tenantId));
      const replaced = new Set(entries.map((e) => e.corrects));
      const { periodFrom: from, periodTo: to } = order;
      const overlaps =
        from !== null &&
        to !== null &&
        entries.some(
          (e) =>
            e.amountPaise > 0 &&
            !replaced.has(e.id) &&
            e.from !== null &&
            e.to !== null &&
            e.from <= to &&
            from <= e.to,
        );
      const { setup } = await readAccount(tx, tenantId, now());
      const openSetup = Math.max(0, setup.paise - setup.paidPaise);
      // What was recorded by hand in the meantime stands, and this money goes back.
      const counts =
        !sentBack &&
        !overlaps &&
        order.setupPaise <= openSetup &&
        (from !== null || order.setupPaise > 0);
      const paidAt = at(now());
      await tx
        .update(payOrders)
        .set({
          status: 'paid',
          paymentId,
          paidAt,
          counted: counts,
          failure: null,
          checkAt: null,
          // Not "You paid twice".
          ...(sentBack ? { told: 'paid' as const } : {}),
          updatedAt: sql`now()`,
        })
        .where(thisOrder(order));
      if (sentBack) {
        await tx.insert(payRefunds).values({
          tenantId,
          id: crypto.randomUUID(),
          orderId: order.id,
          amountPaise: order.amountPaise,
          part: 'all',
          status: 'done',
          checkAt: null,
        });
      } else if (counts) {
        // By hand, because this role may not fill the other columns (F-004).
        await tx.execute(sql`
          INSERT INTO tenant_payments
            (tenant_id, id, amount_paise, setup_paise, paid_on, reference, period_from, period_to)
          VALUES (${tenantId}, ${order.id}, ${order.amountPaise}, ${order.setupPaise}, ${today()},
                  ${paymentId}, ${from}, ${to})`);
        await startAgain(tx, tenantId);
      } else if (order.setupPaise === 0 && from === null) {
        await tx.insert(payRefunds).values({
          tenantId,
          id: crypto.randomUUID(),
          orderId: order.id,
          amountPaise: order.amountPaise,
          part: 'all',
          checkAt: at(now()),
        });
      }
      if (order.kind === 'approval' && order.approvalId !== null) {
        // Without a token yet, it is asked for again.
        await tx
          .update(payApprovals)
          .set({ tokenId, checkAt: at(now()), updatedAt: sql`now()` })
          .where(
            and(thisApproval({ tenantId, id: order.approvalId }), eq(payApprovals.status, 'asked')),
          );
      }
      return counts;
    });
    if (counted === undefined) return;
    if (counted) options.live.publish(tenantId, { kind: 'switches' });
    else logger.warn('pay.not_counted', {});
  }

  async function recordFailed(order: Order, failure: string): Promise<void> {
    await as(order.tenantId, async (tx) => {
      await tx
        .update(payOrders)
        .set({ status: 'failed', failure, checkAt: null, updatedAt: sql`now()` })
        .where(and(thisOrder(order), inArray(payOrders.status, ['waiting', 'charging'])));
      if (order.approvalId !== null && DEAD_TOKEN.has(failure)) {
        await tx
          .update(payApprovals)
          .set({ checkAt: at(now()) })
          .where(thisApproval({ tenantId: order.tenantId, id: order.approvalId }));
      }
    });
  }

  const ended = async (a: Approval): Promise<void> => {
    await as(a.tenantId, (tx) =>
      tx
        .update(payApprovals)
        .set({ status: 'ended', checkAt: null, updatedAt: sql`now()` })
        .where(and(thisApproval(a), eq(payApprovals.status, 'ending'))),
    );
  };

  /** The payment arrived before its token did. An approval without a payment has none. */
  async function lateToken(a: Approval): Promise<string | null> {
    const [order] = await as(a.tenantId, (tx) => tx.select().from(payOrders).where(thisOrder(a)));
    if (order?.status !== 'paid' || order.providerId === null) return null;
    const tries = await service.payments(order.providerId);
    const tokenId = tries.find((p) => p.id === order.paymentId)?.tokenId ?? null;
    const over = now() - a.createdAt.getTime() > 7 * DAY;
    await as(a.tenantId, (tx) =>
      tx
        .update(payApprovals)
        .set(
          tokenId !== null
            ? { tokenId }
            : over
              ? { status: 'failed', checkAt: null }
              : { checkAt: at(now() + 5 * MINUTE) },
        )
        .where(and(thisApproval(a), eq(payApprovals.status, 'asked'))),
    );
    return tokenId;
  }

  /** Brings one approval up to date with the service, and deletes there what has ended here. */
  async function tidyApproval(tenantId: string, id: string): Promise<void> {
    const [a] = await as(tenantId, (tx) =>
      tx
        .select()
        .from(payApprovals)
        .where(and(thisApproval({ tenantId, id }), eq(payApprovals.live, live))),
    );
    if (a === undefined || (a.tokenId === null && a.status !== 'asked')) return;
    const customerId = await customerOf(tenantId);
    if (customerId === undefined) return;
    const tokenId = a.tokenId ?? (await lateToken(a));
    if (tokenId === null) return;
    if (a.status === 'ending') {
      // The same card was approved again and kept its id, here or in another restaurant of the
      // owner. Ending it at the service would end that one too.
      const p = payApprovals;
      const [again] = await jobs.withoutTenant((tx) =>
        tx
          .select({ id: p.id })
          .from(p)
          .where(
            and(
              eq(p.live, live),
              eq(p.tokenId, tokenId),
              ne(p.id, a.id),
              inArray(p.status, ['asked', 'active', 'paused']),
            ),
          )
          .limit(1),
      );
      if (again !== undefined) return ended(a);
      await as(tenantId, (tx) =>
        tx
          .update(payApprovals)
          .set({ checkAt: at(now() + HOUR) })
          .where(thisApproval(a)),
      );
      let refusal: PayError | undefined;
      try {
        await service.endToken(a.method, customerId, tokenId);
        if (a.method === 'card') return ended(a);
      } catch (err) {
        // Refused: it is not there any more, or cannot be ended. Either way we never use it again.
        if (!(err instanceof PayError) || err.kind !== 'refused') throw err;
        if (err.status !== 400 && err.status !== 404) throw err;
        refusal = err;
      }
      const { status } = await service.token(customerId, tokenId).catch((e: unknown) => {
        if (e instanceof PayError && e.kind === 'refused' && [400, 404].includes(e.status ?? 0)) {
          return { status: 'cancelled' };
        }
        throw e;
      });
      if (status === 'cancelled' || status === 'rejected') return ended(a);
      // The bank is still at it: looked at again in an hour.
      if (status !== 'ending' && refusal !== undefined) throw refusal;
      return;
    }
    if (a.status === 'ended' || a.status === 'failed') return;
    const token = await service.token(customerId, tokenId);
    const endedByBank = await as(tenantId, async (tx) => {
      await lockDues(tx, tenantId);
      const [fresh] = await tx.select().from(payApprovals).where(thisApproval(a)).for('update');
      if (fresh?.status !== a.status) return false;
      if (token.status === 'waiting') {
        // Some banks take a day to confirm. Without a yes for a week there will be none.
        const over = a.status === 'asked' && now() - a.createdAt.getTime() > 7 * DAY;
        await tx
          .update(payApprovals)
          .set(over ? { status: 'failed', checkAt: null } : { checkAt: at(now() + HOUR) })
          .where(thisApproval(a));
        return false;
      }
      if (token.status !== 'confirmed' && token.status !== 'paused') {
        if (a.status !== 'asked') {
          await endApproval(tx, a, 'bank');
          return true;
        }
        await tx
          .update(payApprovals)
          .set({ status: 'failed', checkAt: null, updatedAt: sql`now()` })
          .where(thisApproval(a));
        // The payment stays paid. Its order has the approval's id, and keeps why there is no autopay.
        const reason = token.failure ?? token.status;
        await tx.update(payOrders).set({ failure: reason }).where(thisOrder(a));
        logger.warn('pay.approval_refused', { eventType: `${token.status}.${reason}` });
        return false;
      }
      if (a.status === 'asked') {
        // Another card is approved, so the one before is never charged again.
        const before = await standing(tx, tenantId);
        if (before !== undefined) await endApproval(tx, before, 'replaced');
      }
      await tx
        .update(payApprovals)
        .set({
          status: token.status === 'paused' ? 'paused' : 'active',
          last4: token.last4,
          network: token.network,
          checkAt: null,
          updatedAt: sql`now()`,
        })
        .where(thisApproval(a));
      return false;
    });
    if (endedByBank) await send(tenantId, autopayEndedMail(name));
  }

  // The monthly charge

  /** What the next automatic charge takes, or null when there is none to make now. */
  function charge(account: Awaited<ReturnType<typeof readAccount>>, a: Approval) {
    const { next } = account;
    if (next === null || next.period === null) return null;
    if (next.paise <= a.maxPaise) return next;
    // The setup cost is above the limit of the approval. The month is charged, the owner pays the rest.
    const month = next.paise - next.setupPaise;
    return month > 0 && month <= a.maxPaise
      ? { period: next.period, paise: month, setupPaise: 0 }
      : null;
  }

  /** The tries so far for the days that begin then, the newest first. */
  const triesFor = (tx: Tx, tenantId: string, from: string) =>
    tx
      .select()
      .from(payOrders)
      .where(
        and(
          eq(payOrders.tenantId, tenantId),
          eq(payOrders.live, live),
          eq(payOrders.kind, 'monthly'),
          eq(payOrders.periodFrom, from),
          eq(payOrders.status, 'failed'),
        ),
      )
      .orderBy(desc(payOrders.attempt), desc(payOrders.createdAt));

  /** When the next try is, or null after the last. */
  function tryOn(from: string, tries: readonly Order[]): { attempt: number; day: string } | null {
    const [last] = tries;
    if (last === undefined) return { attempt: 1, day: from };
    if (last.attempt >= TRIES) return null;
    return {
      attempt: last.attempt + 1,
      day: addDays(dayInIndia(last.chargeAt ?? last.updatedAt), RETRY_DAYS),
    };
  }

  /** Announces the next charge, two days before it. */
  async function announce(tenantId: string): Promise<void> {
    if (!isDaytime()) return;
    const plan = async (tx: Tx) => {
      const [restaurant] = await tx
        .select({ status: tenants.status })
        .from(tenants)
        .where(eq(tenants.id, tenantId));
      if (restaurant?.status !== 'active' || !(await readSettings(tx)).usable) return undefined;
      const approval = await standing(tx, tenantId);
      if (approval?.status !== 'active' || approval.tokenId === null) return undefined;
      const [busy] = await tx
        .select({ id: payOrders.id })
        .from(payOrders)
        .where(
          and(
            eq(payOrders.tenantId, tenantId),
            eq(payOrders.live, live),
            inArray(payOrders.status, ['waiting', 'charging']),
          ),
        );
      if (busy !== undefined) return undefined;
      // After one that could not be announced, or was not right any more, not at once again.
      const [dropped] = await tx
        .select({ id: payOrders.id })
        .from(payOrders)
        .where(
          and(
            eq(payOrders.tenantId, tenantId),
            eq(payOrders.kind, 'monthly'),
            eq(payOrders.status, 'cancelled'),
            gt(payOrders.updatedAt, at(now() - HOUR)),
          ),
        );
      if (dropped !== undefined) return undefined;
      const what = charge(await readAccount(tx, tenantId, now()), approval);
      if (what?.period == null) return undefined;
      // These days were paid and the money went back. Taking it again by itself would be wrong.
      const [returned] = await tx
        .select({ id: payOrders.id })
        .from(payOrders)
        .where(
          and(
            eq(payOrders.tenantId, tenantId),
            eq(payOrders.live, live),
            eq(payOrders.kind, 'monthly'),
            eq(payOrders.periodFrom, what.period.from),
            eq(payOrders.status, 'paid'),
          ),
        );
      if (returned !== undefined) return undefined;
      const tries = await triesFor(tx, tenantId, what.period.from);
      const next = tryOn(what.period.from, tries);
      if (next === null || addDays(next.day, -NOTICE_DAYS) > today()) return undefined;
      // Never at night: a late announcement moves the charge to the next morning.
      let chargeAt = Math.max(at10(next.day), now() + NOTICE_MS[approval.method]);
      const hour = new Date(chargeAt + 5.5 * HOUR).getUTCHours();
      if (hour >= LAST_HOUR || hour < FIRST_HOUR) {
        const day = dayInIndia(chargeAt);
        chargeAt = at10(hour >= LAST_HOUR ? addDays(day, 1) : day);
      }
      return { approval, tokenId: approval.tokenId, what, attempt: next.attempt, chargeAt };
    };
    const first = await as(tenantId, plan);
    if (first === undefined) return;
    // The bank may have ended it without telling us.
    await tidyApproval(tenantId, first.approval.id);
    const id = crypto.randomUUID();
    const planned = await as(tenantId, async (tx) => {
      await lockDues(tx, tenantId);
      const found = await plan(tx);
      if (found === undefined) return undefined;
      const { approval, what, attempt, chargeAt } = found;
      await insertOrder(tx, {
        tenantId,
        id,
        kind: 'monthly',
        status: 'waiting',
        approvalId: approval.id,
        chargeAt: at(chargeAt),
        attempt,
        what,
      });
      return found;
    });
    if (planned === undefined) return;
    await tellBank({ tenantId, id }, planned.what.paise, planned.tokenId, planned.chargeAt);
  }

  /** The order with the announcement at the service. Without it nothing is charged. */
  async function tellBank(
    order: { tenantId: string; id: string },
    amountPaise: number,
    tokenId: string,
    chargeAt: number,
  ): Promise<void> {
    const { tenantId } = order;
    const customerId = await customerOf(tenantId);
    let providerId: string;
    try {
      providerId = await service.createOrder({
        id: order.id,
        amountPaise,
        ...(customerId !== undefined ? { customerId } : {}),
        notice: { tokenId, chargeAt: at(chargeAt) },
      });
    } catch (err) {
      // Not announced, so not to be charged. A no from the service is a failed try. Without an
      // answer a later look makes a new one.
      const refused = err instanceof PayError && err.kind === 'refused';
      await as(tenantId, (tx) =>
        tx
          .update(payOrders)
          .set({
            status: refused ? 'failed' : 'cancelled',
            failure: refused ? err.code : null,
            updatedAt: at(now()),
          })
          .where(and(thisOrder(order), eq(payOrders.status, 'waiting'))),
      );
      if (refused) return;
      throw err;
    }
    await as(tenantId, (tx) =>
      tx
        .update(payOrders)
        .set({ providerId, updatedAt: sql`now()` })
        .where(thisOrder(order)),
    );
  }

  /** Charges what was announced, if it is still to be paid and the approval still stands. */
  async function chargeNow(tenantId: string, id: string): Promise<void> {
    if (!isDaytime()) return;
    const [order] = await as(tenantId, (tx) =>
      tx
        .select()
        .from(payOrders)
        .where(and(thisOrder({ tenantId, id }), eq(payOrders.live, live))),
    );
    if (order?.status !== 'waiting' || order.approvalId === null) return;
    // An earlier try may have gone through late. Asked before anything more is taken.
    const from = order.periodFrom ?? '';
    for (const earlier of await as(tenantId, (tx) => triesFor(tx, tenantId, from))) {
      await settle(tenantId, earlier.id);
    }
    await tidyApproval(tenantId, order.approvalId);
    const ready = await as(tenantId, async (tx) => {
      await lockDues(tx, tenantId);
      const [fresh] = await tx.select().from(payOrders).where(thisOrder(order)).for('update');
      if (fresh?.status !== 'waiting') return undefined;
      if (fresh.providerId === null) {
        // The server stopped before it was announced.
        if (now() - fresh.createdAt.getTime() > 10 * MINUTE) await cancel(tx, fresh);
        return undefined;
      }
      const approval = await standing(tx, tenantId);
      const [restaurant] = await tx
        .select({ status: tenants.status })
        .from(tenants)
        .where(eq(tenants.id, tenantId));
      const account = await readAccount(tx, tenantId, now());
      const what = approval && charge(account, approval);
      const right =
        restaurant?.status === 'active' &&
        (await readSettings(tx)).usable &&
        approval?.status === 'active' &&
        approval.id === fresh.approvalId &&
        what?.period != null &&
        what.period.from === fresh.periodFrom &&
        // A lower price since then: announced again with the right amount. A higher one waits for
        // the next month.
        what.paise >= fresh.amountPaise &&
        fresh.setupPaise <= what.setupPaise;
      const who = await contact(tx, tenantId);
      if (!right || approval.tokenId === null || who === undefined) {
        await cancel(tx, fresh);
        return undefined;
      }
      // Saved before the money is asked for, so that a crash can never lead to a second charge.
      await tx
        .update(payOrders)
        .set({
          status: 'charging',
          checkAt: at(now() + (LOOKS[0] ?? 0)),
          checks: 0,
          updatedAt: at(now()),
        })
        .where(thisOrder(order));
      return {
        orderId: fresh.providerId,
        tokenId: approval.tokenId,
        method: approval.method,
        phone: approval.phone,
        email: who.email,
      };
    });
    const customerId = await customerOf(tenantId);
    if (ready === undefined || customerId === undefined) return;
    try {
      await service.charge({
        ...ready,
        amountPaise: order.amountPaise,
        customerId,
      });
    } catch (err) {
      if (!(err instanceof PayError)) throw err;
      if (err.kind === 'refused') {
        // It may still have made a payment that failed: the reason there is the better one.
        const tries = await service.payments(ready.orderId);
        if (tries.length === 0) return recordFailed(order, err.code);
      }
    }
    await settle(tenantId, id);
  }

  const cancel = (tx: Tx, order: Order) =>
    tx
      .update(payOrders)
      .set({ status: 'cancelled', checkAt: null, updatedAt: at(now()) })
      .where(thisOrder(order));

  // Money back

  async function moveRefund(tenantId: string, id: string): Promise<void> {
    const found = await as(tenantId, async (tx) => {
      const [refund] = await tx.select().from(payRefunds).where(thisRefund({ tenantId, id }));
      if (refund === undefined) return undefined;
      const [order] = await tx
        .select()
        .from(payOrders)
        .where(thisOrder({ tenantId, id: refund.orderId }));
      return order && { refund, order };
    });
    if (found === undefined) return;
    const { refund, order } = found;
    if (order.live !== live || order.paymentId === null) return;
    if (refund.status === 'done' || refund.status === 'failed') return;
    let answer: { id: string; status: string };
    try {
      answer =
        refund.providerId === null
          ? await service.refund(order.paymentId, refund.amountPaise, refund.id)
          : await service.readRefund(order.paymentId, refund.providerId);
    } catch (err) {
      if (!(err instanceof PayError)) throw err;
      if (err.kind === 'refused' && refund.providerId === null) {
        logger.error('pay.refund_failed', {});
        await saveRefund(refund, { status: 'failed', checkAt: null });
        return;
      }
      const gap = LOOKS[Math.min(refund.checks, LOOKS.length - 1)] ?? DAY;
      await saveRefund(refund, { checkAt: at(now() + gap), checks: refund.checks + 1 });
      return;
    }
    if (answer.status === 'processed') {
      const done = await as(tenantId, async (tx) => {
        await lockDues(tx, tenantId);
        const [fresh] = await tx.select().from(payRefunds).where(thisRefund(refund)).for('update');
        if (fresh === undefined || fresh.status === 'done') return false;
        await tx
          .update(payRefunds)
          .set({ status: 'done', providerId: answer.id, checkAt: null, updatedAt: sql`now()` })
          .where(thisRefund(refund));
        if (order.counted === true) {
          const left = order.amountPaise - refund.amountPaise;
          await tx.execute(sql`
            INSERT INTO tenant_payments
              (tenant_id, id, amount_paise, setup_paise, paid_on, reference, period_from, period_to,
               corrects, note, recorded_by)
            VALUES (${tenantId}, ${refund.id}, ${left}, 0, ${dayInIndia(order.paidAt ?? now())},
                    ${order.paymentId}, ${order.periodFrom}, ${order.periodTo}, ${order.id},
                    ${refund.note ?? 'Sent back'}, ${refund.askedBy})`);
          await startAgain(tx, tenantId);
        }
        return true;
      });
      if (done) {
        options.live.publish(tenantId, { kind: 'switches' });
        if (refund.askedBy !== null) await send(tenantId, refundMail(name, refund.amountPaise));
      }
      return;
    }
    if (answer.status === 'failed') {
      logger.error('pay.refund_failed', {});
      await saveRefund(refund, { status: 'failed', providerId: answer.id, checkAt: null });
      return;
    }
    const gap = LOOKS[Math.min(refund.checks, LOOKS.length - 1)] ?? DAY;
    await saveRefund(refund, {
      status: 'sent',
      providerId: answer.id,
      checkAt: at(now() + gap),
      checks: refund.checks + 1,
    });
  }

  const saveRefund = (refund: RefundRow, set: Partial<RefundRow>) =>
    as(refund.tenantId, (tx) =>
      tx
        .update(payRefunds)
        .set({ ...set, updatedAt: sql`now()` })
        .where(and(thisRefund(refund), ne(payRefunds.status, 'done'))),
    );

  // Everything that waits

  /** Told once for each outcome. If the email does not leave, the next look sends it. */
  async function tell(tenantId: string): Promise<void> {
    const rows = await as(tenantId, (tx) =>
      tx
        .select({ order: payOrders, last4: payApprovals.last4 })
        .from(payOrders)
        .leftJoin(
          payApprovals,
          and(
            eq(payApprovals.tenantId, payOrders.tenantId),
            eq(payApprovals.id, payOrders.approvalId),
          ),
        )
        .where(and(eq(payOrders.tenantId, tenantId), untold))
        .orderBy(asc(payOrders.createdAt)),
    );
    for (const { order, last4 } of rows) {
      if (order.status === 'waiting' && order.providerId === null) continue;
      const nextTry =
        order.status === 'failed' && order.periodFrom !== null
          ? await as(tenantId, async (tx) => {
              const a = await standing(tx, tenantId);
              const next = tryOn(order.periodFrom ?? '', [order]);
              return a?.status === 'active' ? (next?.day ?? null) : null;
            })
          : null;
      const text = orderMail(order, name, { last4, nextTry });
      if (text !== undefined && !(await send(tenantId, text))) return;
      await as(tenantId, (tx) =>
        tx.update(payOrders).set({ told: order.status }).where(thisOrder(order)),
      );
    }
  }
  const untold = and(
    inArray(payOrders.status, ['waiting', 'paid', 'failed']),
    or(isNull(payOrders.told), ne(payOrders.told, payOrders.status)),
  );

  /** Everything that is due for one restaurant now. One thing that fails does not stop the others. */
  function work(tenantId: string): Promise<void> {
    return inLine(tenantId, async () => {
      const due = await as(tenantId, async (tx) => ({
        orders: await tx
          .select({ id: payOrders.id, status: payOrders.status, chargeAt: payOrders.chargeAt })
          .from(payOrders)
          .where(
            and(
              eq(payOrders.tenantId, tenantId),
              eq(payOrders.live, live),
              or(
                lte(payOrders.checkAt, at(now())),
                and(eq(payOrders.status, 'waiting'), lte(payOrders.chargeAt, at(now()))),
              ),
            ),
          ),
        refunds: await tx
          .select({ id: payRefunds.id })
          .from(payRefunds)
          .where(and(eq(payRefunds.tenantId, tenantId), lte(payRefunds.checkAt, at(now())))),
      }));
      const steps: (() => Promise<unknown>)[] = [
        ...due.orders.map((o) => async () => {
          if (o.status !== 'waiting') await settle(tenantId, o.id);
          else if (o.chargeAt !== null && o.chargeAt.getTime() <= now()) {
            await chargeNow(tenantId, o.id);
          }
        }),
        // After the orders, because a paid one brings a new approval.
        async () => {
          const rows = await as(tenantId, (tx) =>
            tx
              .select({ id: payApprovals.id })
              .from(payApprovals)
              .where(
                and(
                  eq(payApprovals.tenantId, tenantId),
                  eq(payApprovals.live, live),
                  lte(payApprovals.checkAt, at(now())),
                ),
              ),
          );
          for (const { id } of rows) await tidyApproval(tenantId, id);
        },
        ...due.refunds.map((r) => () => moveRefund(tenantId, r.id)),
        () => announce(tenantId),
        () => tell(tenantId),
      ];
      for (const step of steps) {
        try {
          await step();
        } catch (err) {
          logger.error('pay.step_failed', {
            errorCode: err instanceof PayError ? 'SERVICE_UNAVAILABLE' : classifyError(err).code,
          });
        }
      }
    });
  }

  /** The restaurants that have something to do now, or an approval that may be charged. */
  function whoHasWork(): Promise<string[]> {
    return jobs.withoutTenant(async (tx) => {
      const soon = at(now());
      const rows = await Promise.resolve([
        ...(await tx
          .selectDistinct({ id: payOrders.tenantId })
          .from(payOrders)
          .where(
            and(
              eq(payOrders.live, live),
              or(
                lte(payOrders.checkAt, soon),
                and(eq(payOrders.status, 'waiting'), lte(payOrders.chargeAt, soon)),
                untold,
              ),
            ),
          )),
        ...(await tx
          .selectDistinct({ id: payApprovals.tenantId })
          .from(payApprovals)
          .where(
            and(
              eq(payApprovals.live, live),
              or(eq(payApprovals.status, 'active'), lte(payApprovals.checkAt, soon)),
            ),
          )),
        ...(await tx
          .selectDistinct({ id: payRefunds.tenantId })
          .from(payRefunds)
          .where(lte(payRefunds.checkAt, soon))),
      ]);
      return [...new Set(rows.map((r) => r.id))];
    });
  }

  /**
   * A message that is really from the service. It only says what to ask about: nothing in it is
   * believed. Messages about payments of others on the same account name no order of ours.
   */
  async function heard(about: {
    readonly orderId?: string | undefined;
    readonly paymentId?: string | undefined;
    readonly tokenId?: string | undefined;
  }): Promise<string[]> {
    const { orderId, paymentId, tokenId } = about;
    const found = await jobs.withoutTenant(async (tx) => {
      await tx
        .insert(payHeard)
        .values({ live, lastAt: at(now()) })
        .onConflictDoUpdate({ target: payHeard.live, set: { lastAt: at(now()) } });
      const mine = { tenantId: payOrders.tenantId, id: payOrders.id };
      const [order] =
        orderId === undefined && paymentId === undefined
          ? []
          : await tx
              .select(mine)
              .from(payOrders)
              .where(
                and(
                  eq(payOrders.live, live),
                  or(
                    orderId !== undefined ? eq(payOrders.providerId, orderId) : undefined,
                    paymentId !== undefined ? eq(payOrders.paymentId, paymentId) : undefined,
                  ),
                ),
              );
      const approvals =
        tokenId === undefined
          ? []
          : await tx
              .select({ tenantId: payApprovals.tenantId, id: payApprovals.id })
              .from(payApprovals)
              .where(and(eq(payApprovals.live, live), eq(payApprovals.tokenId, tokenId)));
      return { order, approvals };
    });
    const { order, approvals } = found;
    if (order !== undefined) {
      await as(order.tenantId, async (tx) => {
        await tx
          .update(payOrders)
          .set({ checkAt: at(now()) })
          .where(and(thisOrder(order), ne(payOrders.status, 'paid')));
        await tx
          .update(payRefunds)
          .set({ checkAt: at(now()) })
          .where(
            and(
              eq(payRefunds.tenantId, order.tenantId),
              eq(payRefunds.orderId, order.id),
              eq(payRefunds.status, 'sent'),
            ),
          );
      });
    }
    for (const approval of approvals) {
      await as(approval.tenantId, (tx) =>
        tx
          .update(payApprovals)
          .set({ checkAt: at(now()) })
          .where(
            and(
              thisApproval(approval),
              inArray(payApprovals.status, ['asked', 'active', 'paused']),
              isNotNull(payApprovals.tokenId),
            ),
          ),
      );
    }
    return [...new Set([...(order ? [order] : []), ...approvals].map((o) => o.tenantId))];
  }

  /** What the owner's pages show. */
  function view(tenantId: string) {
    return as(tenantId, async (tx) => {
      const settings = await readSettings(tx);
      const account = await readAccount(tx, tenantId, now());
      const approval = await standing(tx, tenantId);
      const orders = await tx
        .select()
        .from(payOrders)
        .where(and(eq(payOrders.tenantId, tenantId), eq(payOrders.live, live)))
        .orderBy(desc(payOrders.createdAt))
        .limit(100);
      const refunds = await tx.select().from(payRefunds).where(eq(payRefunds.tenantId, tenantId));
      const cards = await tx
        .select({
          id: payApprovals.id,
          status: payApprovals.status,
          last4: payApprovals.last4,
          network: payApprovals.network,
        })
        .from(payApprovals)
        .where(eq(payApprovals.tenantId, tenantId));
      // What the bank said to the newest approval that was paid for.
      const asked = orders.find((o) => o.kind === 'approval' && o.status === 'paid');
      const answer = cards.find((a) => a.id === asked?.approvalId)?.status;
      const maxPaise = highest(account);
      const next = approval && charge(account, approval);
      const announced = orders.find((o) => o.status === 'waiting' || o.status === 'charging');
      let plannedFor: { paise: number; on: string } | null = null;
      let failed: { paise: number; reason: string | null; tries: string[] } | null = null;
      // Also when more is due by now than was approved: the owner still sees why.
      const from = account.next?.period?.from;
      if (from !== undefined) {
        const tries = await triesFor(tx, tenantId, from);
        const then = next ? tryOn(from, tries) : null;
        // Money that went back is not taken again by itself (`announce`), so the owner pays it.
        const returned = orders.some(
          (o) => o.kind === 'monthly' && o.status === 'paid' && o.periodFrom === from,
        );
        const active = approval?.status === 'active' && !returned;
        const day = then && (then.day > today() ? then.day : today());
        plannedFor = active && next && day !== null ? { paise: next.paise, on: day } : null;
        const [last] = tries;
        if (last !== undefined) {
          failed = {
            paise: last.amountPaise,
            reason: last.failure,
            /** The days of the tries that are left. */
            tries:
              active && then !== null && day !== null
                ? Array.from({ length: TRIES - then.attempt + 1 }, (_, i) =>
                    addDays(day, i * RETRY_DAYS),
                  )
                : [],
          };
        }
      }
      if (announced?.chargeAt != null) {
        plannedFor = { paise: announced.amountPaise, on: dayInIndia(announced.chargeAt) };
      }
      return {
        test: !live,
        ways: {
          card: settings.card && maxPaise !== null,
          upi: settings.upi && maxPaise !== null,
          once: settings.once,
        },
        now: payable(account),
        /** The month after that, or after what is paid already. */
        then: afterwards(account),
        /** What a new approval would be for. Null: the price is too high to be charged by itself. */
        maxPaise,
        /** What the payment page takes with a new approval when nothing is to be paid. It goes back. */
        confirmPaise: CONFIRM_PAISE,
        /** We know no phone number that the service takes, so a new approval must bring one. */
        askPhone: phoneOf(await contact(tx, tenantId)) === null,
        autopay: approval
          ? {
              method: approval.method,
              last4: approval.last4,
              network: approval.network,
              maxPaise: approval.maxPaise,
              paused: approval.status === 'paused',
              /** The month costs more than was approved: nothing is charged by itself. */
              tooLow: account.monthPaise > approval.maxPaise,
            }
          : null,
        /** The newest approval is not autopay yet, or the bank refused it this week. */
        approval:
          asked !== undefined &&
          (answer === 'asked' ||
            (answer === 'failed' && now() - (asked.paidAt ?? asked.updatedAt).getTime() < 7 * DAY))
            ? { id: asked.id, refused: answer === 'failed' }
            : null,
        next: plannedFor,
        failed,
        charging: orders.some((o) => o.status === 'charging'),
        payments: orders
          .filter((o) => o.status === 'paid' || (o.status === 'failed' && o.kind === 'monthly'))
          .filter((o) => o.periodFrom !== null || o.setupPaise > 0)
          .map((o) => {
            const card = cards.find((a) => a.id === o.approvalId);
            const back = refunds.find((r) => r.orderId === o.id && r.status !== 'failed');
            return {
              id: o.id,
              status: o.status,
              paise: o.amountPaise,
              setupPaise: o.setupPaise,
              from: o.periodFrom,
              to: o.periodTo,
              at: (o.paidAt ?? o.updatedAt).toISOString(),
              reference: o.paymentId,
              reason: o.failure,
              counted: o.counted,
              last4: card?.last4 ?? null,
              network: card?.network ?? null,
              refund: back ? { paise: back.amountPaise, done: back.status === 'done' } : null,
            };
          }),
      };
    });
  }

  /** The owner came back from the payment page. */
  async function check(tenantId: string, id: string) {
    await inLine(tenantId, async () => {
      try {
        await settle(tenantId, id);
      } catch (err) {
        // The service does not answer: the page goes on asking, and so does the job.
        if (!(err instanceof PayError)) throw err;
      }
    });
    void work(tenantId).catch(() => undefined);
    const [order] = await as(tenantId, (tx) =>
      tx.select().from(payOrders).where(thisOrder({ tenantId, id })),
    );
    if (order === undefined) throw new AppError('NOT_FOUND');
    return { status: order.status, counted: order.counted, failure: order.failure };
  }

  return {
    live,
    service,
    startOnce,
    startApproval,
    stopAutopay,
    check,
    view,
    heard,
    work,
    whoHasWork,
  };
}
