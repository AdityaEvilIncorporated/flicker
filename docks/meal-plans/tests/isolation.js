import { randomUUID } from 'node:crypto';
import { newPublicCode } from '@flicker/station/public';
const ids = (tenantId) => ({ tenant_id: tenantId, id: randomUUID() });
const DAY = '2026-12-28';
const AT = '2026-12-28T06:30:00Z';
const TERMS = { name: 'Monthly lunch', meals: 30, times: ['lunch'], days: 40, price_paise: 300_000 };
/** One entry per table. `pnpm check` runs these and fails when a table has none. */
export const isolationCases = {
    dk_meal_plans_plans: {
        row: (tenantId) => ({ ...ids(tenantId), ...TERMS, active: true }),
        change: { active: false },
    },
    dk_meal_plans_guests: {
        row: (tenantId) => ({ ...ids(tenantId), customer_id: randomUUID(), code: newPublicCode() }),
        change: {},
    },
    dk_meal_plans_passes: {
        row: (tenantId) => ({
            ...{ ...ids(tenantId), ...TERMS, guest_id: randomUUID(), plan_id: randomUUID() },
            ...{ paid_how: 'cash', first_day: DAY, sold_at: AT },
        }),
        change: {},
    },
    dk_meal_plans_meals: {
        row: (tenantId) => ({
            ...{ ...ids(tenantId), guest_id: randomUUID(), pass_id: randomUUID() },
            ...{ day: DAY, time: 'lunch', turn: 1, used_at: AT },
        }),
        change: {},
    },
    dk_meal_plans_taken_back: {
        row: (tenantId) => ({ ...ids(tenantId), reason: 'mistake', at: AT }),
        change: {},
    },
    dk_meal_plans_pauses: {
        row: (tenantId) => ({ ...ids(tenantId), pass_id: randomUUID(), from_day: DAY, at: AT }),
        change: {},
    },
    dk_meal_plans_resumes: {
        row: (tenantId) => ({ ...ids(tenantId), day: DAY, at: AT }),
        change: {},
    },
    dk_meal_plans_ends: {
        row: (tenantId) => ({ ...ids(tenantId), reason: 'other', refund_paise: 0, at: AT }),
        change: {},
    },
    dk_meal_plans_reminders: {
        row: (tenantId) => ({ ...ids(tenantId), pass_id: randomUUID(), at: AT }),
        change: {},
    },
};
