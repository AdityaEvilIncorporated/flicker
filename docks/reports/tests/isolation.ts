import type { IsolationCases } from '@flicker/db/testing';

/**
 * Reports has no tables. That two restaurants stay apart is tested where the records are (`sums.test.ts`
 * of Billing and Orders), here for devices and waiting records, and with all real docks in
 * `apps/api/src/reports.test.ts`.
 */
export const isolationCases: IsolationCases = {};
