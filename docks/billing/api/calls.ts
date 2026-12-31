import { answerCalls } from '@flicker/dock-sdk';
import { billingCalls, type BillSummary } from '@flicker/schemas';
import type { TenantSession, Tx } from '@flicker/db';
import { sendEvent } from '@flicker/station/events';
import { and, asc, eq, exists, isNull } from 'drizzle-orm';
import * as t from '../db/schema';
import { billingManifest } from '../manifest';
import { findBill, payablePaise, refundedPaise, type Act, type Bill } from './store';

/** Far more than anybody corrects one bill. It only keeps a wrong link from going round for ever. */
const MAX_CORRECTIONS = 100;

async function toSummary(tx: Tx, session: TenantSession, bill: Bill): Promise<BillSummary> {
  const { row, voided } = bill;
  const replaces: string[] = [];
  let before = row.correctsBillId;
  while (before !== null && replaces.length < MAX_CORRECTIONS) {
    replaces.push(before);
    const [older] = await tx
      .select({ corrects: t.bills.correctsBillId })
      .from(t.bills)
      .where(and(eq(t.bills.tenantId, session.tenantId), eq(t.bills.id, before)));
    before = older?.corrects ?? null;
  }
  return {
    billId: row.id,
    number: row.number,
    label: row.label,
    issuedAt: row.issuedAt.toISOString(),
    day: row.day,
    deviceId: row.deviceId,
    orderIds: [...new Set(bill.lines.flatMap((l) => l.orderId ?? []))],
    totalPaise: row.totalPaise,
    payablePaise: payablePaise(bill),
    refundedPaise: refundedPaise(bill),
    discountPaise: row.discountPaise,
    isVoid: voided !== null,
    replaces,
    replacedBy: voided?.otherBillId ?? null,
  };
}

/** What other docks may ask. */
export const billingOffer = answerCalls(billingCalls)({
  readBill: {
    staff: 'any_role',
    async answer({ tx, session }, { billId }) {
      const bill = await findBill(tx, session, billId);
      if (bill === undefined) return { ok: false, refusal: { reason: 'not_found' } };
      return { ok: true, value: await toSummary(tx, session, bill) };
    },
  },
  listOrderBills: {
    staff: 'any_role',
    async answer({ tx, session }, { orderId }) {
      const { tenantId } = session;
      const rows = await tx
        .select({ id: t.bills.id })
        .from(t.bills)
        .leftJoin(
          t.voids,
          and(eq(t.voids.tenantId, t.bills.tenantId), eq(t.voids.billId, t.bills.id)),
        )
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
                    eq(t.lines.orderId, orderId),
                    eq(t.lines.billId, t.bills.id),
                  ),
                ),
            ),
          ),
        )
        .orderBy(asc(t.bills.issuedAt), asc(t.bills.id));
      const bills: BillSummary[] = [];
      for (const { id } of rows) {
        const bill = await findBill(tx, session, id);
        if (bill !== undefined) bills.push(await toSummary(tx, session, bill));
      }
      return { ok: true, value: { bills } };
    },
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
