import type { TenantSession, Tx } from '@flicker/db';
import type { DinerRouteDeps } from '@flicker/dock-sdk';
import { billingCalls, ordersCalls, qrCalls, recordId, type GuestBill } from '@flicker/schemas';
import { AppError, readJson, type StationEnv } from '@flicker/station';
import { tellScreens } from '@flicker/station/live';
import { confirmVisit, type DinerVisit } from '@flicker/station/public';
import { desc, eq } from 'drizzle-orm';
import type { Context, Hono } from 'hono';
import * as t from '../db/schema';
import { paymentsManifest } from '../manifest';
import { claimsOf, isHolding, isReceived, lockClaim, saveClaim, type Claim } from './claims';
import { claimInput } from './input';
import {
  duePaise,
  groupOf,
  lockGroupOf,
  moneyOf,
  Refused,
  refuse,
  tellTable,
  type Group,
  type Money,
  type Work,
} from './store';

/** Nobody pays one bill more often. Staff would have to answer each of them. */
const MOST_SAID = 10;

export async function readUpiId(tx: Tx, { tenantId }: TenantSession): Promise<string | null> {
  const s = t.settings;
  const [found] = await tx
    .select({ upiId: s.upiId })
    .from(s)
    .where(eq(s.tenantId, tenantId))
    .orderBy(desc(s.createdAt), desc(s.id))
    .limit(1);
  return found?.upiId ?? null;
}

type Ask = Work & { readonly visit: DinerVisit; readonly at: Date };

/** The bills of the party that this phone sits with. QR ordering says which orders are theirs. */
async function theirBills({ qr, billing }: Ask): Promise<{ place: string; bills: GuestBill[] }> {
  const table = await qr.readTable({});
  if (!table.ok) throw new AppError('NOT_FOUND');
  const { placeName: place, orderIds } = table.value;
  if (orderIds.length === 0) return { place, bills: [] };
  const answer = await billing.readGuestBills({ orderIds });
  return { place, bills: answer.ok ? answer.value.bills : [] };
}

/** What is still to pay, less what somebody at the table is paying or said they paid. */
function openOn({ bill }: Group, money: Money, claims: readonly Claim[], at: Date) {
  const holding = claims.filter((claim) => isHolding(claim, at));
  const due = duePaise(bill, money);
  const paid = new Set([
    ...money.payments.filter((p) => p.reversal === null).map((p) => p.shareIndex),
    ...holding.map((claim) => claim.shareIndex),
  ]);
  return {
    duePaise: due,
    openPaise: Math.max(0, due - holding.reduce((sum, claim) => sum + claim.amountPaise, 0)),
    shares: (bill?.shares ?? []).flatMap(({ index, payablePaise }) =>
      paid.has(index) || payablePaise === 0 ? [] : [{ index, paise: payablePaise }],
    ),
  };
}

/** What a phone may know of a claim. Only staff make one `received`. */
function forPhone(claim: Claim, money: Money, { visit, at }: Ask) {
  const mine = claim.visitId === visit.visitId;
  const state =
    claim.closedAt !== null
      ? isReceived(claim, money)
        ? ('received' as const)
        : claim.outcome === 'stopped' || !mine
          ? undefined
          : ('missing' as const)
      : claim.saidAt !== null
        ? ('said' as const)
        : // Their own stays, for when they come back from their UPI app late.
          mine || isHolding(claim, at)
          ? ('paying' as const)
          : undefined;
  return state === undefined
    ? []
    : [{ id: claim.id, mine, state, amountPaise: claim.amountPaise, shareIndex: claim.shareIndex }];
}

async function readTable(ask: Ask) {
  const { tx, session, at } = ask;
  const { bills } = await theirBills(ask);
  const shown = [];
  for (const bill of bills) {
    const group = await groupOf(ask, bill.billId);
    const money = await moneyOf(tx, session, group.id);
    const claims = await claimsOf(tx, session, group.id);
    shown.push({
      ...bill,
      paidPaise: money.paidPaise,
      ...openOn(group, money, claims, at),
      claims: claims.flatMap((claim) => forPhone(claim, money, ask)),
    });
  }
  return { upiId: await readUpiId(tx, session), bills: shown };
}
export type GuestTable = Awaited<ReturnType<typeof readTable>>;

/**
 * A guest's own bill on their own phone, and paying it by UPI straight to the restaurant. Nothing here
 * records a payment: that is for staff, once they see the money.
 */
export function registerGuestRoutes(
  app: Hono<StationEnv>,
  deps: DinerRouteDeps,
  now: () => Date,
): void {
  const within = <T>(c: Context<StationEnv>, work: (ask: Ask) => Promise<T>): Promise<T> => {
    const visit = deps.getVisit(c);
    return deps.dataDb.withTenant(visit, async (tx) => {
      // It may have ended since the request began, as when staff just freed the table.
      await confirmVisit(tx, visit);
      return work({
        ...{ tx, visit, session: visit, at: now() },
        changeId: (c.get('recordId') ?? crypto.randomUUID()).toLowerCase(),
        billing: deps.callDock(c, 'billing', billingCalls, tx),
        orders: deps.callDock(c, 'orders', ordersCalls, tx),
        qr: deps.callDock(c, 'qr', qrCalls, tx),
      });
    });
  };

  const change = async (c: Context<StationEnv>, work: (ask: Ask) => Promise<Group>) => {
    try {
      const table = await within(c, async (ask) => {
        const { bill } = await work(ask);
        if (bill !== undefined) tellScreens(ask.session, paymentsManifest, bill.billId);
        await tellTable(ask, bill);
        return readTable(ask);
      });
      return c.json(table);
    } catch (err) {
      if (err instanceof Refused) return c.json({ refusal: err.refusal }, 409);
      throw err;
    }
  };
  const claimId = (c: Context<StationEnv>) => {
    const parsed = recordId.safeParse(c.req.param('id'));
    if (!parsed.success) throw new AppError('INVALID_RECORD_ID');
    return parsed.data.toLowerCase();
  };

  app.get('/table', async (c) => c.json(await within(c, readTable)));

  /** A guest goes to their UPI app. Others at the table see it, so that it is not paid twice. */
  app.post('/claims', async (c) => {
    const input = await readJson(c, claimInput);
    return change(c, async (ask) => {
      const { tx, session, visit, at, changeId } = ask;
      const billId = input.billId.toLowerCase();
      const { place, bills } = await theirBills(ask);
      if (!bills.some((bill) => bill.billId === billId)) refuse('not_found');
      const group = await lockGroupOf(ask, billId);
      const claims = await claimsOf(tx, session, group.id);
      if (claims.some((claim) => claim.id === changeId && claim.visitId === visit.visitId)) {
        return group;
      }
      if ((await readUpiId(tx, session)) === null) refuse('no_upi');
      const mine = claims.filter((claim) => claim.visitId === visit.visitId);
      if (mine.filter((claim) => claim.saidAt !== null).length >= MOST_SAID) refuse('too_many');
      // Whoever starts again did not pay the first time.
      const before = mine.filter((claim) => claim.closedAt === null && claim.saidAt === null);
      for (const { id } of before) await saveClaim(ask, id, { closedAt: at, outcome: 'stopped' });

      const others = claims.filter((claim) => !before.includes(claim));
      const open = openOn(group, await moneyOf(tx, session, group.id), others, at);
      if (input.duePaise !== open.duePaise) refuse('due_changed');
      const { amountPaise, shareIndex } = input;
      const isShare = open.shares.some((s) => s.index === shareIndex && s.paise === amountPaise);
      if (shareIndex !== null && !isShare) refuse('due_changed');
      if (amountPaise > open.openPaise) refuse('others_paying');
      const saved = await tx
        .insert(t.claims)
        .values({
          ...{ tenantId: session.tenantId, id: changeId, billId, groupId: group.id },
          ...{ visitId: visit.visitId, placeName: place, amountPaise, shareIndex, startedAt: at },
        })
        .onConflictDoNothing({ target: [t.claims.tenantId, t.claims.id] })
        .returning({ id: t.claims.id });
      if (saved.length === 0) refuse('id_used');
      return group;
    });
  });

  /** They say that they paid. Always kept, whatever became of the bill: money may have moved. */
  app.post('/claims/:id/said', async (c) => {
    const id = claimId(c);
    return change(c, async (ask) => {
      const { claim, group } = await lockClaim(ask, id, ask.visit.visitId);
      // Said before, or staff were quicker and answered it while they were still in their UPI app.
      if (claim.saidAt !== null || (claim.closedAt !== null && claim.outcome !== 'stopped')) {
        return group;
      }
      await saveClaim(ask, id, { saidAt: ask.at, closedAt: null, outcome: null });
      return group;
    });
  });

  /** They came back without paying. */
  app.post('/claims/:id/stop', async (c) => {
    const id = claimId(c);
    return change(c, async (ask) => {
      const { claim, group } = await lockClaim(ask, id, ask.visit.visitId);
      if (claim.closedAt !== null) return group;
      if (claim.saidAt !== null) refuse('said_already');
      await saveClaim(ask, id, { closedAt: ask.at, outcome: 'stopped' });
      return group;
    });
  });
}
