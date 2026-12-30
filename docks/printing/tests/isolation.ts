import { randomUUID } from 'node:crypto';
import type { IsolationCases } from '@flicker/db/testing';
import { kitchen } from './samples';

const ids = (tenantId: string) => ({ tenant_id: tenantId, id: randomUUID() });

/**
 * One entry per table. `pnpm check` runs these and fails when a table has none. Links are checked when
 * a transaction is saved and these never are, so what a row points to need not exist.
 */
export const isolationCases: IsolationCases = {
  dk_printing_printers: {
    row: (tenantId) => ({
      ...ids(tenantId),
      outlet_id: randomUUID(),
      name: 'Counter',
      paper_mm: 80,
      reach: 'usb',
      purpose: 'both',
    }),
    change: { name: 'Bar' },
  },
  dk_printing_settings: {
    row: (tenantId) => ({ ...ids(tenantId), bills: 'ask', kitchen: 'always' }),
    change: { bills: 'never' },
  },
  dk_printing_jobs: {
    row: (tenantId) => ({
      ...ids(tenantId),
      outlet_id: randomUUID(),
      kind: 'kitchen',
      thing_id: randomUUID(),
      copy: false,
      practice: false,
      content: JSON.stringify(kitchen()),
      state: 'waiting',
      waiting_since: new Date(),
      // Only old ones can be deleted.
      created_at: new Date(Date.now() - 16 * 24 * 60 * 60_000),
    }),
    change: { error: 'no_paper' },
  },
  dk_printing_tries: {
    row: (tenantId) => ({
      ...ids(tenantId),
      job_id: randomUUID(),
      device_id: randomUUID(),
      taken_at: new Date(),
      until: new Date(),
    }),
    change: { until: new Date() },
  },
};
