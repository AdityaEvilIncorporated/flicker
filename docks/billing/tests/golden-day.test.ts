import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { withClient } from '@flicker/db/testing';
import { billToDoc, documentLines, encodeDocument, type BillLike } from '@flicker/money/receipt';
import { describe, expect, test, vi } from 'vitest';
import type { BillView } from '../api/store';
import { billingWorld, LEGAL, orderLine, RULES } from './world';

vi.setConfig({ testTimeout: 60_000 });
const world = billingWorld();

/**
 * The golden trading day: what the old app billed, printed and reported on one day, recorded there
 * and copied here unchanged. The same day through this dock has to give the same money, taxes and
 * paper. Payments and the reports themselves come from other docks, so those are taken from the
 * record, and the day is added up here.
 */
const file = readFileSync(new URL('./__golden__/tax-day.json', import.meta.url));
const golden = JSON.parse(file.toString()) as {
  bills: GoldenBill[];
  previews: Record<string, unknown>[];
  receipts: string[];
  printed: string[][];
  daily: {
    days: Record<string, unknown>[];
    topItems: { name: string; quantity: number; amount: number }[];
    taxTotals: object[];
  };
  summary: { voids: object };
};
interface GoldenBill extends BillLike {
  issuedAt: string;
  businessDate: string;
  taxable: number;
  cgst: number;
  sgst: number;
  refunded: number;
  voidReason: string | null;
  taxes: { rate: number; taxable: number; cgst: number; sgst: number }[];
  lines: (BillLike['lines'][number] & { gstRate: number })[];
  refunds: { amount: number; reason: string }[];
}
const sum = <T>(all: readonly T[], of: (one: T) => number) => all.reduce((n, x) => n + of(x), 0);

/** Our bill in the shape of the old app, with the names that the record has. */
function asBefore(bill: BillView, was: GoldenBill): BillLike {
  const india = new Date(Date.parse(bill.issuedAt) + 330 * 60_000).toISOString();
  return {
    invoice: bill.number.replace(/^A\//, 'GOLD/'),
    status: bill.void === null ? was.status : 'void',
    table: bill.label ?? '',
    date: india.slice(0, 10).split('-').reverse().join('-'),
    time: india.slice(11, 16),
    restaurant: {
      name: bill.business.name,
      address: bill.business.address,
      gstin: bill.business.gstin === LEGAL.gstin ? was.restaurant.gstin : '',
      fssai: bill.business.fssai === LEGAL.fssai ? was.restaurant.fssai : '',
    },
    lines: bill.lines.map((l) => ({
      name: l.name,
      variant: l.variantName,
      qty: l.amount.unit === 'piece' ? l.amount.count : 0,
      rate: l.unitPaise,
      amount: l.linePaise,
    })),
    subtotal: bill.subtotalPaise,
    discount: bill.discount?.amountPaise ?? 0,
    discountKind: bill.discount?.type ?? null,
    discountValue: bill.discount?.value ?? null,
    taxes: bill.taxes,
    taxRegime: bill.regime,
    vatTotals: bill.vatTotals,
    roundOff: bill.roundOffPaise,
    total: bill.totalPaise,
    payments: was.payments,
  };
}

describe('the golden trading day', () => {
  test('the record is the original', () => {
    expect(createHash('sha256').update(file).digest('hex')).toBe(
      '39d393d99a7f391a46a9fd86c1034d3c90a3f0e0a6ec68df22f2fb6574a9e8a9',
    );
  });

  test('gives the same bills, paper and day through this dock', async () => {
    const shop = await world.restaurant({
      legal: { ...LEGAL, address: '9 Civil Lines, Jaipur 302006' },
      rules: { ...RULES, discountLimitPercent: 100 },
    });
    await withClient(world.cluster.url('postgres', 'control'), (c) =>
      c.query(`UPDATE tenants SET name = 'Golden Thali House' WHERE id = $1`, [shop.tenantId]),
    );
    const till = await shop.till('manager');
    expect(golden.bills).toHaveLength(6);

    const made: BillView[] = [];
    for (const [i, was] of golden.bills.entries()) {
      world.clock.now = new Date(was.issuedAt);
      const orderId = await shop.order(
        was.lines.map((l) =>
          orderLine({
            name: l.name,
            amount: { unit: 'piece', count: l.qty },
            unitPaise: l.rate,
            linePaise: l.amount,
            taxClass: `gst_${l.gstRate}`,
          }),
        ),
      );
      const discount =
        was.discountKind === null
          ? null
          : { type: was.discountKind, value: was.discountValue, reason: 'As on the day' };
      const bill = await till.issue({ orderIds: [orderId], label: was.table, discount });
      const preview = golden.previews[i];
      expect({
        subtotal: bill.subtotalPaise,
        discount: bill.discount?.amountPaise ?? 0,
        taxable: bill.taxablePaise,
        cgst: bill.cgstPaise,
        sgst: bill.sgstPaise,
        roundOff: bill.roundOffPaise,
        total: bill.totalPaise,
        taxes: bill.taxes,
        lines: bill.lines.map((l) => ({
          name: l.name,
          variant: l.variantName,
          qty: l.amount.unit === 'piece' ? l.amount.count : 0,
          rate: l.unitPaise,
          amount: l.linePaise,
          gstRate: Number(l.taxClass.replace('gst_', '')),
          discount: l.discountPaise,
          taxable: l.taxablePaise,
        })),
      }).toEqual(preview);
      expect(bill.day).toBe(was.businessDate);
      // The paper as it was when the bill was made: nothing paid yet.
      const paper = billToDoc({ ...asBefore(bill, was), status: 'unpaid', payments: [] });
      expect(documentLines(paper).map((l) => ('text' in l ? l.text : l))).toEqual(
        golden.printed[i],
      );
      made.push(bill);
    }

    world.clock.now = new Date('2026-09-17T10:30:00Z');
    for (const [i, was] of golden.bills.entries()) {
      const bill = made[i] as BillView;
      if (was.voidReason !== null) await till.change(bill, '/void', { reason: was.voidReason });
      for (const { amount: amountPaise, reason } of was.refunds) {
        await till.change(bill, '/refunds', { amountPaise, reason });
      }
      made[i] = await till.read(bill.billId);
      expect(made[i]).toMatchObject({
        refundedPaise: was.refunded,
        void: was.voidReason === null ? null : { reason: was.voidReason },
      });
      const paper = encodeDocument(billToDoc(asBefore(made[i], was)));
      expect(createHash('sha256').update(paper).digest('hex')).toBe(golden.receipts[i]);
    }

    // The day, as a report adds it up: without void bills, less refunds.
    const { bills } = (await till.call('GET', '/bills?day=2026-09-17')).body as {
      bills: BillView[];
    };
    expect(bills).toHaveLength(6);
    const counted = bills.filter((b) => b.void === null);
    const total = sum(counted, (b) => b.totalPaise);
    const refunds = sum(counted, (b) => b.refundedPaise);
    expect(golden.daily.days).toEqual([
      {
        date: '2026-09-17',
        bills: counted.length,
        subtotal: sum(counted, (b) => b.subtotalPaise),
        discount: sum(counted, (b) => b.discount?.amountPaise ?? 0),
        taxable: sum(counted, (b) => b.taxablePaise),
        cgst: sum(counted, (b) => b.cgstPaise),
        sgst: sum(counted, (b) => b.sgstPaise),
        roundOff: sum(counted, (b) => b.roundOffPaise),
        total,
        refunds,
        net: total - refunds,
      },
    ]);
    const rates = Map.groupBy(
      counted.flatMap((b) => b.taxes),
      (t) => t.rate,
    );
    expect(golden.daily.taxTotals).toEqual(
      [...rates]
        .sort(([a], [b]) => a - b)
        .map(([rate, rows]) => ({
          rate,
          taxable: sum(rows, (t) => t.taxable),
          cgst: sum(rows, (t) => t.cgst),
          sgst: sum(rows, (t) => t.sgst),
        })),
    );
    const items = Map.groupBy(
      counted.flatMap((b) => b.lines),
      (l) => l.name,
    );
    for (const { name, quantity, amount } of golden.daily.topItems) {
      const lines = items.get(name) ?? [];
      expect(sum(lines, (l) => (l.amount.unit === 'piece' ? l.amount.count : 0))).toBe(quantity);
      expect(sum(lines, (l) => l.taxablePaise)).toBe(amount);
    }
    const voids = bills.filter((b) => b.void !== null);
    expect(golden.summary.voids).toEqual({
      count: voids.length,
      amount: sum(voids, (b) => b.totalPaise),
    });
  });
});
