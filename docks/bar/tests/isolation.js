import { randomUUID } from 'node:crypto';
const ids = (tenantId) => ({ tenant_id: tenantId, id: randomUUID() });
const AT = '2026-12-28T14:30:00Z';
/** One entry per table. `pnpm check` runs these and fails when a table has none. */
export const isolationCases = {
    dk_bar_rules: {
        row: (tenantId) => ({
            ...ids(tenantId),
            ...{ legal_age: 21, hours: JSON.stringify(Array(7).fill(null)), tax_inside: false, at: AT },
        }),
        change: {},
    },
    dk_bar_dry_days: {
        row: (tenantId) => ({
            ...ids(tenantId),
            day: new Date(Date.UTC(2027, 0, 1 + Math.floor(Math.random() * 20_000)))
                .toISOString()
                .slice(0, 10),
            name: 'Republic Day',
        }),
        change: { removed_at: AT },
    },
    dk_bar_drinks: {
        row: (tenantId) => ({
            ...ids(tenantId),
            ...{ name: `Rum ${randomUUID()}`, kind: 'spirit', tax_bp: 2000, bottle_ml: 750 },
        }),
        change: { tax_bp: 2500 },
    },
    dk_bar_sizes: {
        row: (tenantId) => ({
            ...ids(tenantId),
            ...{ drink_id: randomUUID(), position: 0, name: 'Peg', ml: 30, price_paise: 18_000 },
        }),
        change: { price_paise: 20_000 },
    },
    dk_bar_tabs: {
        row: (tenantId) => ({
            ...ids(tenantId),
            ...{ label: 'Window seat', age_checked_at: AT, legal_age: 21, opened_at: AT },
        }),
        change: { table_name: 'T4' },
    },
    dk_bar_lines: {
        row: (tenantId) => ({
            ...ids(tenantId),
            ...{ tab_id: randomUUID(), round_id: randomUUID(), position: 0, drink_id: randomUUID() },
            ...{ size_id: randomUUID(), name: 'Rum', size_name: 'Peg', ml: 30, count: 2 },
            ...{ unit_paise: 18_000, tax_class: 'vat_2000', made_offline: false, at: AT },
        }),
        change: { removed_at: AT, removed_reason: 'Wrong drink' },
    },
    dk_bar_bills: {
        row: (tenantId) => {
            const sequence = 1 + Math.floor(Math.random() * 900_000);
            return {
                ...{ ...ids(tenantId), tab_id: randomUUID(), series: 'BAR', financial_year: '2627' },
                ...{ sequence, number: `BAR/2627/${String(sequence).padStart(6, '0')}` },
                ...{ seller: '{}', lines: '[]', taxes: '[]', subtotal_paise: 0, taxable_paise: 0 },
                ...{ tax_paise: 0, round_off_paise: 0, total_paise: 0, issued_at: AT },
            };
        },
        change: { paid_at: AT },
    },
    dk_bar_payments: {
        row: (tenantId) => ({
            ...ids(tenantId),
            ...{ bill_id: randomUUID(), change_id: randomUUID(), kind: 'taken', method: 'cash' },
            ...{ amount_paise: 43_200, at: AT },
        }),
        change: {},
    },
    dk_bar_moves: {
        row: (tenantId) => ({
            ...ids(tenantId),
            ...{ drink_id: randomUUID(), change_id: randomUUID(), kind: 'received', ml: 7_500 },
            ...{ closed_bottles: 10, in_count: false, made_offline: false, at: AT },
        }),
        change: {},
    },
};
