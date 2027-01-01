import { answerCalls } from '@flicker/dock-sdk';
import { billingCalls, type BillSummary, type GuestBill } from '@flicker/schemas';
import { data, type TenantSession, type Tx } from '@flicker/db';
import { sendEvent } from '@flicker/station/events';
import { and, asc, eq, exists, getTableColumns, inArray, isNull } from 'drizzle-orm';
import * as t from '../db/schema';
import { billingManifest } from '../manifest';
import { taxLines } from '../tax-lines';
import { newestRules } from './setup';
import { payablePaise, refundedPaise, toView, withContents, type Act, type Bill } from './store';

import { readTaxPapers } from './papers';
import {
  listBillChanges,
  sumBillChanges,
  sumBillDays,
  sumBillHours,
  sumBillItems,
  sumTaxes,
} from './sums';

/** Far more than anybody corrects one bill. It only keeps a wrong link from going round for ever. */
const MAX_CORRECTIONS = 100;

/** The bills that this one corrects, the newest first. */
export async function correctedBefore(
  tx: Tx,
  { tenantId }: TenantSession,
  billId: string,
): Promise<string[]> {
  const found: string[] = [];
  let at: string | null = billId;
  while (at !== null && found.length < MAX_CORRECTIONS) {
    const [row]: { corrects: string | null }[] = await tx
      .select({ corrects: t.bills.correctsBillId })
      .from(t.bills)
      .where(and(eq(t.bills.tenantId, tenantId), eq(t.bills.id, at)));
    at = row?.corrects ?? null;
    if (at !== null) found.push(at);
  }
  return found;
}

/** In the order of `ids`. One that is not there is left out. */
async function summaries(
  tx: Tx,
  session: TenantSession,
  ids: readonly string[],
): Promise<BillSummary[]> {
  if (ids.length === 0) return [];
  const { tenantId } = session;
  const rows = await tx
    .select()
    .from(t.bills)
    .where(and(eq(t.bills.tenantId, tenantId), inArray(t.bills.id, [...ids])));
  const found = await withContents(tx, session, rows);
  const d = data.devices;
  const devices =
    rows.length === 0
      ? []
      : await tx
          .select({ id: d.id, outletId: d.outletId })
          .from(d)
          .where(
            and(eq(d.tenantId, tenantId), inArray(d.id, [...new Set(rows.map((r) => r.deviceId))])),
          );
  const all: BillSummary[] = [];
  for (const id of ids) {
    const bill = found.find((b) => b.row.id === id);
    if (bill === undefined) continue;
    const { row, voided, split } = bill;
    const replaces = row.correctsBillId === null ? [] : await correctedBefore(tx, session, row.id);
    const payable = payablePaise(bill);
    all.push({
      billId: row.id,
      number: row.number,
      label: row.label,
      issuedAt: row.issuedAt.toISOString(),
      day: row.day,
      deviceId: row.deviceId,
      outletId: devices.find((one) => one.id === row.deviceId)?.outletId ?? null,
      orderIds: [...new Set(bill.lines.flatMap((l) => l.orderId ?? []))],
      orders: [...Map.groupBy(bill.lines, (l) => l.orderId)].flatMap(([orderId, lines]) =>
        orderId === null
          ? []
          : [{ orderId, linesPaise: lines.reduce((sum, l) => sum + l.amountPaise, 0) }],
      ),
      totalPaise: row.totalPaise,
      payablePaise: payable,
      refundedPaise: refundedPaise(bill),
      discountPaise: row.discountPaise,
      isVoid: voided !== null,
      replaces,
      shares:
        split?.payablePaise === payable
          ? split.parts.map((part, index) => ({ index, payablePaise: part.amountPaise }))
          : [],
      replacedBy: voided?.otherBillId ?? null,
    });
  }
  return all;
}

/** What the guests who pay it may read: not whom it is billed to, and no name of staff. */
function forGuests(bill: Bill): GuestBill {
  const view = toView(bill);
  const { added, included } = taxLines(view);
  return {
    billId: view.billId,
    number: view.number,
    seller: view.business.name,
    issuedAt: view.issuedAt,
    lines: view.lines.map((l) => ({
      name: l.name,
      variantName: l.variantName,
      choices: l.choices.map(({ name, count }) => ({ name, count })),
      amount: l.amount,
      linePaise: l.linePaise,
    })),
    subtotalPaise: view.subtotalPaise,
    discountPaise: view.discount?.amountPaise ?? 0,
    serviceChargePaise: view.serviceCharge?.amountPaise ?? 0,
    chargeOffPaise: view.serviceCharge?.takenOff?.amountPaise ?? 0,
    taxes: [
      ...added.map((tax) => ({ ...tax, included: false })),
      ...included.map((tax) => ({ ...tax, included: true })),
    ],
    roundOffPaise: view.roundOffPaise,
    payablePaise: view.payablePaise,
    refundedPaise: view.refundedPaise,
  };
}

/** The bills that count with a line of one of these orders, the oldest first. */
async function billsOf(tx: Tx, { tenantId }: TenantSession, orderIds: readonly string[]) {
  const rows = await tx
    .select({ bill: getTableColumns(t.bills) })
    .from(t.bills)
    .leftJoin(t.voids, and(eq(t.voids.tenantId, t.bills.tenantId), eq(t.voids.billId, t.bills.id)))
    .where(
      and(
        eq(t.bills.tenantId, tenantId),
        isNull(t.voids.id),
        exists(
          tx
            .select({ id: t.lines.id })
            .from(t.lines)
            .where(
              and(
                eq(t.lines.tenantId, tenantId),
                inArray(t.lines.orderId, [...orderIds]),
                eq(t.lines.billId, t.bills.id),
              ),
            ),
        ),
      ),
    )
    .orderBy(asc(t.bills.issuedAt), asc(t.bills.id));
  return rows.map((r) => r.bill);
}

/** What other docks may ask. */
export const billingOffer = answerCalls(billingCalls)({
  readBill: {
    staff: 'any_role',
    async answer({ tx, session }, { billId }) {
      const [bill] = await summaries(tx, session, [billId]);
      if (bill === undefined) return { ok: false, refusal: { reason: 'not_found' } };
      return { ok: true, value: bill };
    },
  },
  readRegime: {
    staff: 'any_role',
    answer: async ({ tx, session }) => ({
      ok: true,
      value: { regime: (await newestRules(tx, session))?.regime ?? null },
    }),
  },
  readBills: {
    staff: 'any_role',
    answer: async ({ tx, session }, { billIds }) => ({
      ok: true,
      value: { bills: await summaries(tx, session, billIds) },
    }),
  },
  isMakingBills: {
    staff: 'any_role',
    // The base refuses for this dock when it is not on.
    answer: async () => ({ ok: true, value: { making: true } }),
  },
  readGuestBills: {
    async answer({ tx, session }, { orderIds }) {
      const found = await withContents(tx, session, await billsOf(tx, session, orderIds));
      return { ok: true, value: { bills: found.map(forGuests) } };
    },
  },
  listOrderBills: {
    staff: 'any_role',
    async answer({ tx, session }, { orderId }) {
      const rows = await billsOf(tx, session, [orderId]);
      const bills = await summaries(
        tx,
        session,
        rows.map((r) => r.id),
      );
      return { ok: true, value: { bills } };
    },
  },
  sumBillDays: {
    staff: 'reports.view',
    answer: async ({ tx, session }, span) => ({
      ok: true,
      value: { rows: await sumBillDays(tx, session, span) },
    }),
  },
  sumTaxes: {
    staff: 'reports.view',
    answer: async ({ tx, session }, span) => ({
      ok: true,
      value: { rows: await sumTaxes(tx, session, span) },
    }),
  },
  readTaxPapers: {
    staff: 'reports.view',
    answer: async ({ tx, session }, { month }) => ({
      ok: true,
      value: await readTaxPapers(tx, session, month),
    }),
  },
  sumBillItems: {
    staff: 'reports.view',
    answer: async ({ tx, session }, span) => ({
      ok: true,
      value: { items: await sumBillItems(tx, session, span) },
    }),
  },
  sumBillHours: {
    staff: 'reports.view',
    answer: async ({ tx, session }, span) => ({
      ok: true,
      value: { hours: await sumBillHours(tx, session, span) },
    }),
  },
  sumBillChanges: {
    staff: 'reports.view',
    answer: async ({ tx, session }, span) => ({
      ok: true,
      value: { rows: await sumBillChanges(tx, session, span) },
    }),
  },
  listBillChanges: {
    staff: 'reports.view',
    answer: async ({ tx, session }, wanted) => ({
      ok: true,
      value: await listBillChanges(tx, session, wanted),
    }),
  },
});

/** Tells whoever listens, in the transaction of the change and after it. */
export const tellOthers = (
  { tx, session, changeId }: Pick<Act, 'tx' | 'session' | 'changeId'>,
  what: 'issued' | 'changed',
  billId: string,
) =>
  sendEvent(tx, session, billingManifest, {
    type: `billing.bill.${what}`,
    recordId: billId,
    changeId,
  });
