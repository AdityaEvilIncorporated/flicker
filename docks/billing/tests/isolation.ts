import { randomUUID } from 'node:crypto';
import type { IsolationCases } from '@flicker/db/testing';

const ids = (tenantId: string) => ({ tenant_id: tenantId, id: randomUUID() });
const NOON = '2026-12-28T06:30:00Z';
let made = 0;

/**
 * One entry per table. `pnpm check` runs these and fails when a table has none. Links are checked
 * when a transaction is saved and these never are, so what a row points to need not exist. Rows are
 * only ever added, so there is no change to try.
 */
export const isolationCases: IsolationCases = {
  dk_billing_businesses: {
    row: (tenantId) => ({
      ...ids(tenantId),
      name: 'Cafe',
      legal_name: 'Made Up Foods',
      address: '1 Test Road',
      fssai: '12345678901234',
    }),
    change: {},
  },
  dk_billing_tax_rules: {
    row: (tenantId) => ({
      ...ids(tenantId),
      regime: 'regular',
      typed_tax_class: 'gst_5',
      round_to_rupee: true,
      discount_limit_percent: 10,
    }),
    change: {},
  },
  dk_billing_series: {
    row: (tenantId) => ({
      ...ids(tenantId),
      device_id: randomUUID(),
      series: `A${String(100 + made++)}`,
    }),
    change: {},
  },
  dk_billing_bills: {
    row: (tenantId) => {
      const sequence = 1 + made++;
      return {
        ...ids(tenantId),
        series: 'A',
        financial_year: '2627',
        sequence,
        number: `A/2627/${String(sequence).padStart(6, '0')}`,
        business_id: randomUUID(),
        rules_id: randomUUID(),
        regime: 'regular',
        day: '2026-12-28',
        line_count: 1,
        subtotal_paise: 10_000,
        discount_paise: 0,
        taxable_paise: 10_000,
        cgst_paise: 250,
        sgst_paise: 250,
        vat_paise: 0,
        round_to_rupee: true,
        round_off_paise: 0,
        total_paise: 10_500,
        staff_id: randomUUID(),
        device_id: randomUUID(),
        issued_at: NOON,
      };
    },
    change: {},
  },
  dk_billing_lines: {
    row: (tenantId) => ({
      ...ids(tenantId),
      bill_id: randomUUID(),
      position: 1,
      line_count: 1,
      name: 'Thali',
      unit: 'piece',
      quantity: 1,
      unit_paise: 10_000,
      amount_paise: 10_000,
      tax_class: 'gst_5',
      discount_paise: 0,
      taxable_paise: 10_000,
      cgst_paise: 250,
      sgst_paise: 250,
      vat_paise: 0,
    }),
    change: {},
  },
  dk_billing_voids: {
    row: (tenantId) => ({
      ...ids(tenantId),
      bill_id: randomUUID(),
      kind: 'void',
      reason: 'Wrong table',
      voided_at: NOON,
    }),
    change: {},
  },
  dk_billing_refunds: {
    row: (tenantId) => ({
      ...ids(tenantId),
      bill_id: randomUUID(),
      amount_paise: 100,
      reason: 'Cold food',
      refunded_at: NOON,
    }),
    change: {},
  },
  dk_billing_charge_removals: {
    row: (tenantId) => ({
      ...ids(tenantId),
      bill_id: randomUUID(),
      amount_paise: 105,
      taxable_paise: 100,
      cgst_paise: 3,
      sgst_paise: 3,
      round_off_paise: -1,
      removed_at: NOON,
    }),
    change: {},
  },
  dk_billing_credit_series: {
    row: (tenantId) => ({ ...ids(tenantId), series: `C-A${String(100 + made++)}` }),
    change: {},
  },
  dk_billing_credit_notes: {
    row: (tenantId) => {
      const sequence = 1 + made++;
      return {
        ...ids(tenantId),
        bill_id: randomUUID(),
        refund_id: randomUUID(),
        series: 'C-A',
        financial_year: '2627',
        sequence,
        number: `C-A/2627/${String(sequence).padStart(6, '0')}`,
        day: '2026-12-28',
        taxable_paise: 100,
        cgst_paise: 3,
        sgst_paise: 3,
        vat_paise: 0,
        round_off_paise: 0,
        total_paise: 106,
        issued_at: NOON,
      };
    },
    change: {},
  },
  dk_billing_credit_lines: {
    row: (tenantId) => ({
      ...ids(tenantId),
      note_id: randomUUID(),
      position: 1,
      taxable_paise: 100,
      cgst_paise: 3,
      sgst_paise: 3,
      vat_paise: 0,
    }),
    change: {},
  },
  dk_billing_splits: {
    row: (tenantId) => ({
      ...ids(tenantId),
      bill_id: randomUUID(),
      kind: 'equal',
      payable_paise: 100,
      parts: JSON.stringify([{ amountPaise: 50 }, { amountPaise: 50 }]),
      split_at: NOON,
    }),
    change: {},
  },
};
