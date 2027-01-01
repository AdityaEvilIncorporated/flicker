import type { TenantSession, Tx } from '@flicker/db';
import { defineDock, toPage, type DockDefinition, type DockRouteDeps } from '@flicker/dock-sdk';
import { billingCalls, ordersCalls, qrCalls, recordId } from '@flicker/schemas';
import { AppError, readJson, type StationEnv } from '@flicker/station';
import { recordActivity } from '@flicker/station/activity';
import { tellScreens } from '@flicker/station/live';
import { VISIT_HOURS } from '@flicker/station/public';
import {
  can,
  getPrincipal,
  requirePermission,
  useApproval,
  type Principal,
} from '@flicker/station/staff';
import { and, count, desc, eq, getTableColumns, sql, type SQL } from 'drizzle-orm';
import type { Context, Hono } from 'hono';
import type { z } from 'zod';
import * as t from '../db/schema';
import { paymentsManifest } from '../manifest';
import { paymentsOffer } from './calls';
import { isOpen } from './cash';
import { giveBack, reversePayment, takePayment, type Approve, type Done } from './changes';
import { answerClaim, claimsOf, confirmClaim, countSaid, forStaff, listSaid } from './claims';
import { readUpiId, registerGuestRoutes } from './guests';
import {
  answerInput,
  billsInput,
  confirmInput,
  dayInput,
  listInput,
  newPayment,
  returnInput,
  reverseInput,
  settingsInput,
} from './input';
import {
  groupOf,
  moneyOf,
  namesOf,
  Refused,
  refuse,
  toPaymentView,
  viewOf,
  type Act,
  type Group,
  type Money,
} from './store';
import { sumMoves } from './sums';

export { paymentsConsumer } from './events';
export { paymentsSyncKinds } from './offline';
export type { GuestTable } from './guests';
export type { BillMoney, PaymentView } from './store';

/** Turning the dock off names this many bills and counts the rest. */
const OPEN_LISTED = 50;

type Ctx = Context<StationEnv>;

function param(c: Ctx, name: string): string {
  const parsed = recordId.safeParse(c.req.param(name));
  if (!parsed.success) throw new AppError('INVALID_RECORD_ID');
  return parsed.data.toLowerCase();
}
function query<S extends z.ZodType>(c: Ctx, schema: S): z.output<S> {
  const parsed = schema.safeParse(c.req.query());
  if (!parsed.success) throw new AppError('VALIDATION_FAILED');
  return parsed.data;
}
function principalOf(c: Ctx): Principal {
  const principal = getPrincipal(c);
  if (principal === undefined) throw new AppError('UNAUTHORIZED');
  return principal;
}

const approveBy =
  (principal: Principal, act: Act): Approve =>
  async ({ approvalId, ...about }) => {
    if (can(principal.role, about.action)) return undefined;
    const needed = { action: about.action, amountPaise: about.amountPaise };
    if (approvalId === null || principal.kind !== 'staff') refuse('needs_approval', needed);
    try {
      return (await useApproval(act.tx, principal, { approvalId, ...about }, act.at)).approvedBy;
    } catch (err) {
      if (err instanceof AppError && err.code === 'APPROVAL_REQUIRED') {
        refuse('needs_approval', needed);
      }
      throw err;
    }
  };

const dayStart = (day: string) => new Date(`${day}T00:00:00+05:30`);
const nextDay = (day: string) => new Date(dayStart(day).getTime() + 86_400_000);

/** Guests get something back. */
const isOver = sql`${t.bills.paidPaise} > ${t.bills.owedPaise}`;

function registerRoutes(app: Hono<StationEnv>, deps: DockRouteDeps, now: () => Date): void {
  /** Whoever takes money at a table, so waiters too: one bill, never a day. */
  const mayCollect = requirePermission('payments.collect');
  const mayRecord = requirePermission('payments.record');
  /** Where the restaurant's money goes is the owner's alone. */
  const isOwner = requirePermission('subscription.manage');

  const whole = async (tx: Tx, session: TenantSession, group: Group, money: Money) => ({
    ...(await viewOf(tx, session, group, money)),
    claims: forStaff(await claimsOf(tx, session, group.id), money, now()),
  });

  async function change(
    c: Ctx,
    work: (act: Act, principal: Principal) => Promise<Done>,
  ): Promise<Response> {
    const session = deps.getSession(c);
    const principal = principalOf(c);
    const changeId = c.get('recordId');
    if (changeId === undefined) throw new AppError('RECORD_ID_REQUIRED');
    try {
      const { bill, repeat } = await deps.dataDb.withTenant(session, async (tx) => {
        const act: Act = {
          tx,
          session,
          changeId: changeId.toLowerCase(),
          at: now(),
          staffId: principal.kind === 'staff' ? principal.staffId : null,
          deviceId: principal.kind === 'staff' ? principal.device.id : null,
          offline: false,
          billing: deps.callDock(c, 'billing', billingCalls, tx),
          orders: deps.callDock(c, 'orders', ordersCalls, tx),
          qr: deps.callDock(c, 'qr', qrCalls, tx),
          log: (activity, approvedBy) =>
            recordActivity(tx, principal, {
              ...activity,
              ...(approvedBy !== undefined ? { approvedBy } : {}),
            }),
        };
        const { group, money, repeat } = await work(act, principal);
        return { bill: await whole(tx, session, group, money), repeat };
      });
      if (repeat) c.header('X-Idempotent-Replay', 'true');
      else if (bill.billId !== null) tellScreens(session, paymentsManifest, bill.billId);
      return c.json({ bill });
    } catch (err) {
      if (err instanceof Refused) return c.json({ refusal: err.refusal }, 409);
      throw err;
    }
  }

  app.post('/payments', mayCollect, async (c) => {
    const input = await readJson(c, newPayment);
    return change(c, (act) => takePayment(act, input));
  });

  app.post('/payments/:id/reverse', mayCollect, async (c) => {
    const paymentId = param(c, 'id');
    const input = await readJson(c, reverseInput);
    return change(c, (act, principal) =>
      reversePayment(act, { paymentId, ...input }, approveBy(principal, act)),
    );
  });

  /** Guests who said on their phone that they paid by UPI, and wait for somebody to look. */
  app.get('/claims', mayCollect, async (c) => {
    const session = deps.getSession(c);
    return c.json({ claims: await deps.dataDb.withTenant(session, (tx) => listSaid(tx, session)) });
  });

  app.post('/claims/:id/confirm', mayCollect, async (c) => {
    const claimId = param(c, 'id');
    const input = await readJson(c, confirmInput);
    return change(c, (act) => confirmClaim(act, { claimId, ...input }));
  });

  app.post('/claims/:id/answer', mayCollect, async (c) => {
    const claimId = param(c, 'id');
    const input = await readJson(c, answerInput);
    return change(c, (act) => answerClaim(act, { claimId, ...input }));
  });

  app.post('/bills/:id/returns', mayRecord, async (c) => {
    const billId = param(c, 'id');
    const input = await readJson(c, returnInput);
    return change(c, (act) => giveBack(act, { billId, ...input }));
  });

  /** How far one bill is paid. */
  app.get('/bills/:id', mayCollect, async (c) => {
    const session = deps.getSession(c);
    const billId = param(c, 'id');
    try {
      const bill = await deps.dataDb.withTenant(session, async (tx) => {
        const billing = deps.callDock(c, 'billing', billingCalls, tx);
        const group = await groupOf({ billing }, billId);
        if (group.bill === undefined) throw new AppError('NOT_FOUND');
        return whole(tx, session, group, await moneyOf(tx, session, group.id));
      });
      return c.json({ bill });
    } catch (err) {
      if (err instanceof Refused) throw new AppError('NOT_FOUND');
      throw err;
    }
  });

  /** Bills with something open, the newest first. */
  app.get('/bills', mayRecord, async (c) => {
    const session = deps.getSession(c);
    const { show, after, limit } = query(c, billsInput);
    const b = t.bills;
    const mine = and(eq(b.tenantId, session.tenantId), show === 'open' ? isOpen : isOver);
    const answer = await deps.dataDb.withTenant(session, async (tx) => {
      const rows = await tx
        .select()
        .from(b)
        .where(
          and(
            mine,
            after === undefined
              ? undefined
              : sql`(${b.issuedAt}, ${b.id}) < (SELECT x.issued_at, x.id FROM ${b} x
                     WHERE x.tenant_id = ${session.tenantId} AND x.id = ${after})`,
          ),
        )
        .orderBy(desc(b.issuedAt), desc(b.id))
        .limit(limit + 1);
      const [all] = await tx
        .select({
          total: count(),
          paise:
            sql<number>`coalesce(sum(abs(${b.owedPaise} - ${b.paidPaise})), 0)::float8`.mapWith(
              Number,
            ),
        })
        .from(b)
        .where(mine);
      return { rows, total: all?.total ?? 0, totalPaise: all?.paise ?? 0 };
    });
    const { rows, next } = toPage(answer.rows, limit);
    return c.json({
      bills: rows.map((r) => ({
        id: r.id,
        billId: r.billId,
        number: r.number,
        label: r.label,
        issuedAt: r.issuedAt.toISOString(),
        isVoid: r.isVoid,
        owedPaise: r.owedPaise,
        paidPaise: r.paidPaise,
      })),
      total: answer.total,
      totalPaise: answer.totalPaise,
      next,
    });
  });

  /** One day's money, by how it was paid and by who took it. */
  app.get('/day', mayRecord, async (c) => {
    const session = deps.getSession(c);
    const { day } = query(c, dayInput);
    const answer = await deps.dataDb.withTenant(session, async (tx) => {
      const rows = await sumMoves(tx, session, {
        from: dayStart(day),
        to: nextDay(day),
        deviceIds: null,
        staffIds: null,
      });
      return {
        rows: rows.map((r) => ({
          staffId: r.staffId,
          method: r.method,
          takenPaise: r.takenPaise,
          takenCount: r.takenCount,
          reversedPaise: r.reversedPaise,
          reversedCount: r.reversedCount,
          returnedPaise: r.returnedPaise,
        })),
        people: await namesOf(
          tx,
          session,
          rows.map((r) => r.staffId),
        ),
      };
    });
    return c.json(answer);
  });

  app.get('/payments', mayRecord, async (c) => {
    const session = deps.getSession(c);
    const { day, after, limit } = query(c, listInput);
    const { payments: p, reversals: v, bills: b } = t;
    const mine: SQL | undefined = and(
      eq(p.tenantId, session.tenantId),
      day === undefined ? undefined : eq(p.day, day),
    );
    const answer = await deps.dataDb.withTenant(session, async (tx) => {
      const rows = await tx
        .select({
          ...{ payment: getTableColumns(p), reversal: getTableColumns(v) },
          ...{ number: b.number, label: b.label, counts: b.billId },
        })
        .from(p)
        .leftJoin(v, and(eq(v.tenantId, p.tenantId), eq(v.paymentId, p.id)))
        .leftJoin(b, and(eq(b.tenantId, p.tenantId), eq(b.id, p.groupId)))
        .where(
          and(
            mine,
            after === undefined
              ? undefined
              : sql`(${p.takenAt}, ${p.id}) < (SELECT x.taken_at, x.id FROM ${p} x
                     WHERE x.tenant_id = ${session.tenantId} AND x.id = ${after})`,
          ),
        )
        .orderBy(desc(p.takenAt), desc(p.id))
        .limit(limit + 1);
      const [all] = await tx.select({ total: count() }).from(p).where(mine);
      const people = await namesOf(
        tx,
        session,
        rows.map((r) => r.payment.staffId),
      );
      return {
        rows: rows.map((r) => ({ id: r.payment.id, ...r })),
        people,
        total: all?.total ?? 0,
      };
    });
    const { rows, next } = toPage(answer.rows, limit);
    return c.json({
      payments: rows.map(({ payment, reversal, number, label, counts }) => ({
        ...toPaymentView({ ...payment, reversal }),
        // The bill that counts now, and null while its bill has not arrived.
        ...{ number, label, billId: counts ?? payment.billId },
      })),
      people: answer.people,
      total: answer.total,
      next,
    });
  });

  const newestSettings = (c: Ctx) => {
    const session = deps.getSession(c);
    return deps.dataDb.withTenant(session, async (tx) => ({ upiId: await readUpiId(tx, session) }));
  };

  app.get('/settings', mayCollect, async (c) => c.json(await newestSettings(c)));

  app.post('/settings', isOwner, async (c) => {
    const session = deps.getSession(c);
    const principal = principalOf(c);
    const { upiId } = await readJson(c, settingsInput);
    const id = c.get('recordId');
    if (id === undefined) throw new AppError('RECORD_ID_REQUIRED');
    await deps.dataDb.withTenant(session, async (tx) => {
      const saved = await tx
        .insert(t.settings)
        .values({
          tenantId: session.tenantId,
          id: id.toLowerCase(),
          upiId,
          staffId: principal.kind === 'staff' ? principal.staffId : null,
        })
        .onConflictDoNothing()
        .returning({ id: t.settings.id });
      if (saved.length > 0) {
        await recordActivity(tx, principal, {
          action: 'payments.upi_changed',
          recordId: id.toLowerCase(),
          details: { on: upiId !== null },
        });
      }
    });
    tellScreens(session, paymentsManifest, id);
    return c.json(await newestSettings(c));
  });
}

/** Tests give their own clock. */
export function createPaymentsDock({
  now = () => new Date(),
}: { readonly now?: () => Date } = {}): DockDefinition {
  return defineDock({
    manifest: paymentsManifest,
    registerRoutes: (app, deps) => registerRoutes(app, deps, now),
    registerDeviceRoutes: (app, deps) => {
      app.get('/waiting', async (c) => {
        const session = deps.getSession(c);
        // Left from another day, it must not ring all night.
        const since = new Date(now().getTime() - VISIT_HOURS * 3_600_000);
        const said = await deps.dataDb.withTenant(session, (tx) => countSaid(tx, session, since));
        return c.json({ said });
      });
    },
    registerDinerRoutes: (app, deps) => registerGuestRoutes(app, deps, now),
    offers: paymentsOffer,
    whenReadOnly: {
      // Money for a bill that is there. A new bill is Billing's to refuse.
      finishes: [
        'POST /payments',
        'POST /payments/:id/reverse',
        'POST /bills/:id/returns',
        'POST /claims/:id/confirm',
        'POST /claims/:id/answer',
        // A guest who was paying when it became read-only.
        'POST /claims/:id/said',
        'POST /claims/:id/stop',
      ],
    },
    async openItems({ session, dataDb }) {
      const b = t.bills;
      const mine = and(eq(b.tenantId, session.tenantId), isOpen);
      return dataDb.withTenant(session, async (tx) => {
        const rows = await tx
          .select({ id: b.id, number: b.number })
          .from(b)
          .where(mine)
          .orderBy(desc(b.issuedAt), desc(b.id))
          .limit(OPEN_LISTED);
        const [all] = await tx.select({ total: count() }).from(b).where(mine);
        return {
          items: rows.map((r) => ({
            kind: 'bill',
            id: r.id,
            label: `Bill ${r.number} is not paid`,
          })),
          total: all?.total ?? 0,
        };
      });
    },
  });
}

export const paymentsDock = createPaymentsDock();
